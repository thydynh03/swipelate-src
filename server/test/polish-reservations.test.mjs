import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { database } from "./database.mjs";
import { polish } from "../src/polish.js";
import { DAILY_LIMIT, GRACE_DAILY, MONTHLY_LIMIT, day, month } from "../src/quota.js";
import { sha256 } from "../src/util.js";

let sequence = 2000;
async function fixture(t, kind) {
  const { sqlite, DB } = database();
  const id = ++sequence, now = Date.UTC(2026, 11, 2) + id * 60001;
  t.mock.method(Date, "now", () => now); // Also expire the feature cache between cases.
  const token = `reservation-session-${id}`;
  sqlite.prepare("INSERT INTO users(id,email,created_at,pro_until) VALUES(?,?,?,?)")
    .run(id, `${id}@example.test`, now, kind === "pro" ? now + 86400000 : kind === "grace" ? now - 1000 : 0);
  sqlite.prepare("INSERT INTO sessions VALUES(?,?,?,?,?)").run(await sha256(token), id, "test", now, now);
  sqlite.prepare("UPDATE features SET pro_only=? WHERE name='polish'").run(kind === "open" ? 0 : 1);
  sqlite.prepare("INSERT INTO usage(user_id,month) VALUES(?,?)").run(id, month(now));
  sqlite.prepare("INSERT INTO usage_daily(user_id,day) VALUES(?,?)").run(id, day(now));
  const env = { DB, ANTHROPIC_KEY: "test" };
  const request = (text = "Hello") => new Request("https://test.local/polish", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "accept-language": "en" },
    body: JSON.stringify({ text }),
  });
  return { sqlite, env, request, now };
}

for (const kind of ["pro", "grace", "open"]) {
  for (const limit of ["day", "month", "cost", "weighted"]) {
    test(`${kind}: ten simultaneous requests share the last ${limit} allowance`, async t => {
      const { sqlite, env, request } = await fixture(t, kind);
      const dailyLimit = kind === "grace" ? GRACE_DAILY : DAILY_LIMIT;
      const weight = limit === "weighted" ? 2 : 1;
      if (limit === "day" || limit === "weighted") sqlite.prepare("UPDATE usage_daily SET calls=?").run(dailyLimit - weight);
      if (limit === "month") sqlite.prepare("UPDATE usage SET calls=?").run(MONTHLY_LIMIT - 1);
      // One conservative hold fits; two do not. Actual mock cost stays below it.
      if (limit === "cost") env.COST_CAP_USD = "0.002";
      const beforeMonth = sqlite.prepare("SELECT calls FROM usage").get().calls;
      const beforeDay = sqlite.prepare("SELECT calls FROM usage_daily").get().calls;
      const gate = Promise.withResolvers();
      let calls = 0, refused = 0;
      t.mock.method(globalThis, "fetch", async (_url, init) => {
        calls++;
        assert.equal(calls, 1, "only the holder may reach Claude while it is pending");
        assert.ok(init.signal instanceof AbortSignal);
        const usage = sqlite.prepare("SELECT * FROM usage").get();
        assert.equal(usage.calls, beforeMonth + weight);
        assert.equal(usage.input_tokens, 0);
        assert.ok(usage.reserved_cost > 0);
        await gate.promise;
        return Response.json({ content: [{ type: "text", text: '{"text":"Hello","warning":""}' }],
          usage: { input_tokens: 10, output_tokens: 5 } });
      });
      const responses = await Promise.all(Array.from({ length: 10 }, async () => {
        const response = await polish(request(weight === 2 ? "a".repeat(401) : "Hello"), env);
        if (response.status !== 200 && ++refused === 9) gate.resolve();
        return response;
      }));
      assert.equal(calls, 1);
      assert.equal(responses.filter(r => r.status === 200).length, 1);
      const status = (limit === "day" || limit === "weighted") && kind !== "grace" ? 429 : 402;
      assert.equal(responses.filter(r => r.status === status).length, 9);
      const usage = sqlite.prepare("SELECT * FROM usage").get();
      assert.equal(usage.calls, beforeMonth + weight);
      assert.equal(usage.reserved_cost, 0);
      assert.equal(usage.input_tokens, 10);
      assert.equal(usage.output_tokens, 5);
      assert.equal(sqlite.prepare("SELECT calls FROM usage_daily").get().calls, beforeDay + weight);
      assert.equal(sqlite.prepare("SELECT trial_left FROM users").get().trial_left, 30);
    });
  }

  for (const failure of ["http", "timeout", "invalid"]) {
    test(`${kind}: ${failure} failure refunds both counters and cost, permitting retry`, async t => {
      const { sqlite, env, request } = await fixture(t, kind);
      const limit = kind === "grace" ? GRACE_DAILY : DAILY_LIMIT;
      sqlite.prepare("UPDATE usage_daily SET calls=?").run(limit - 1);
      sqlite.prepare("UPDATE usage SET calls=?").run(MONTHLY_LIMIT - 1);
      let fail = true;
      t.mock.method(globalThis, "fetch", async () => {
        if (fail) {
          if (failure === "timeout") throw new DOMException("timed out", "TimeoutError");
          return new Response("invalid", { status: failure === "http" ? 503 : 200 });
        }
        return Response.json({ content: [{ type: "text", text: '{"text":"Hello"}' }], usage: { input_tokens: 2, output_tokens: 3 } });
      });
      assert.equal((await polish(request(), env)).status, failure === "invalid" ? 502 : 503);
      assert.equal(sqlite.prepare("SELECT calls FROM usage").get().calls, MONTHLY_LIMIT - 1);
      assert.equal(sqlite.prepare("SELECT calls FROM usage_daily").get().calls, limit - 1);
      assert.equal(sqlite.prepare("SELECT reserved_cost FROM usage").get().reserved_cost, 0);
      assert.equal(sqlite.prepare("SELECT input_tokens + output_tokens AS n FROM usage").get().n, 0);
      fail = false;
      assert.equal((await polish(request(), env)).status, 200);
      assert.equal(sqlite.prepare("SELECT calls FROM usage").get().calls, MONTHLY_LIMIT);
    });
  }
}

test("reservation transaction rolls back the monthly hold if daily update fails", async t => {
  const { sqlite, env, request } = await fixture(t, "pro");
  sqlite.exec("CREATE TRIGGER fail_daily BEFORE UPDATE ON usage_daily BEGIN SELECT RAISE(ABORT,'test'); END");
  const mock = t.mock.method(globalThis, "fetch", async () => { throw new Error("must not call Claude"); });
  await assert.rejects(polish(request(), env));
  assert.equal(sqlite.prepare("SELECT calls + reserved_cost AS n FROM usage").get().n, 0);
  assert.equal(mock.mock.callCount(), 0);
});

test("additive reservation migration preserves existing usage", () => {
  const { sqlite } = database();
  sqlite.exec("ALTER TABLE usage DROP COLUMN reserved_cost");
  sqlite.exec("INSERT INTO usage VALUES(1,'2026-12',3,40,20)");
  sqlite.exec(readFileSync(new URL("../polish-reservations.sql", import.meta.url), "utf8"));
  assert.deepEqual({ ...sqlite.prepare("SELECT * FROM usage").get() },
    { user_id: 1, month: "2026-12", calls: 3, input_tokens: 40, output_tokens: 20, reserved_cost: 0 });
});
