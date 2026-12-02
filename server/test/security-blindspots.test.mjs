import assert from "node:assert/strict";
import { test } from "node:test";
import { database } from "./database.mjs";
import worker from "../src/index.js";
import { sign } from "../src/billing.js";
import { dailySender, sha256 } from "../src/util.js";

const jsonReq = (path, body, headers = {}) =>
  new Request(`https://worker.test${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function seedUser(sqlite, { id, email, proUntil = 0, trial = 30, token }) {
  const now = Date.now();
  sqlite.prepare("INSERT INTO users(id,email,plan,pro_until,trial_left,created_at) VALUES(?,?,?,?,?,?)")
    .run(id, email, proUntil > now ? "pro" : "free", proUntil, trial, now);
  sqlite.prepare("INSERT INTO sessions VALUES(?,?,'test',?,?)")
    .run(await sha256(token), id, now, now);
}

test("dailySender isolates salts across DB and MOBILE_DB in the same isolate", async () => {
  const main = database();
  const mobile = database("../mobile-beta.sql");
  const day = "2026-12-02";
  const a = await dailySender(main.DB, day, "203.0.113.5");
  const b = await dailySender(mobile.DB, day, "203.0.113.5");
  assert.notEqual(a, b);
  assert.equal(await dailySender(main.DB, day, "203.0.113.5"), a);
  assert.equal(await dailySender(mobile.DB, day, "203.0.113.5"), b);
});

test("concurrent /polish requests obey Grace and Pro daily caps atomically", async t => {
  const { sqlite, DB } = database();
  const now = Date.now();
  const graceToken = "grace-race-session-token-123456";
  const proToken = "pro-race-session-token-12345678";
  // User 1: in 3-day grace period, already at 18/20 daily calls.
  await seedUser(sqlite, { id: 1, email: "grace@example.test", proUntil: now - 86400000, trial: 0, token: graceToken });
  // User 2: active Pro, already at 198/200 daily calls.
  await seedUser(sqlite, { id: 2, email: "pro@example.test", proUntil: now + 10 * 86400000, trial: 0, token: proToken });
  const today = new Date(now).toISOString().slice(0, 10);
  const currentMonth = today.slice(0, 7);
  sqlite.prepare("INSERT INTO usage(user_id,month,calls) VALUES(1,?,18),(2,?,198)").run(currentMonth, currentMonth);
  sqlite.prepare("INSERT INTO usage_daily(user_id,day,calls) VALUES(1,?,18),(2,?,198)").run(today, today);
  sqlite.exec("UPDATE features SET pro_only=1 WHERE name='polish'");

  let claudeCalls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    claudeCalls += 1;
    return Response.json({
      content: [{ type: "text", text: JSON.stringify({ text: "Polished.", changes: [], warning: "" }) }],
      usage: { input_tokens: 100, output_tokens: 20 },
    });
  });

  const env = { DB, ANTHROPIC_KEY: "test-key" };
  const graceRes = await Promise.all(
    Array.from({ length: 6 }, () =>
      worker.fetch(jsonReq("/polish", { text: "Hello", tone: "fix" }, { authorization: `Bearer ${graceToken}` }), env)),
  );
  assert.equal(graceRes.filter(r => r.status === 200).length, 2);
  assert.equal(graceRes.filter(r => r.status === 402).length, 4);
  assert.equal(sqlite.prepare("SELECT calls FROM usage_daily WHERE user_id=1").get().calls, 20);

  const proRes = await Promise.all(
    Array.from({ length: 6 }, () =>
      worker.fetch(jsonReq("/polish", { text: "Hello", tone: "fix" }, { authorization: `Bearer ${proToken}` }), env)),
  );
  assert.equal(proRes.filter(r => r.status === 200).length, 2);
  assert.equal(proRes.filter(r => r.status === 429).length, 4);
  assert.equal(sqlite.prepare("SELECT calls FROM usage_daily WHERE user_id=2").get().calls, 200);
  assert.equal(claudeCalls, 4);
});

test("POLISH_PAUSED=1 refuses /polish with 503 before spending trial or calling Anthropic", async t => {
  const { sqlite, DB } = database();
  const token = "paused-polish-session-token-123";
  await seedUser(sqlite, { id: 10, email: "pause@example.test", trial: 15, token });
  sqlite.exec("UPDATE features SET pro_only=1 WHERE name='polish'");
  let fetched = false;
  t.mock.method(globalThis, "fetch", async () => { fetched = true; return Response.json({}); });

  const res = await worker.fetch(
    jsonReq("/polish", { text: "Test paused", tone: "fix" }, { authorization: `Bearer ${token}` }),
    { DB, ANTHROPIC_KEY: "test-key", POLISH_PAUSED: "1" },
  );
  assert.equal(res.status, 503);
  assert.equal(fetched, false);
  assert.equal(sqlite.prepare("SELECT trial_left FROM users WHERE id=10").get().trial_left, 15);
});

test("PayOS webhook ignores NaN/string/missing amounts and rejects bad signatures", async () => {
  const { sqlite, DB } = database();
  sqlite.exec("INSERT INTO users(id,email,created_at) VALUES(1,'pay@example.test',1)");
  sqlite.exec("INSERT INTO payments(user_id,provider,provider_ref,plan,amount,currency,status,created_at) VALUES(1,'payos','777','month',39000,'VND','pending',1)");
  const env = { DB, PAYOS_CHECKSUM_KEY: "secret-key" };

  for (const bad of [{ orderCode: 777, amount: "abc", code: "00" }, { orderCode: 777, code: "00" }, { orderCode: 777, amount: null, code: "00" }]) {
    const res = await worker.fetch(jsonReq("/billing/webhook", { code: "00", success: true, data: bad, signature: await sign("secret-key", bad) }), env);
    assert.equal(res.status, 200);
  }
  const badSig = await worker.fetch(jsonReq("/billing/webhook", { code: "00", success: true, data: { orderCode: 777, amount: 39000, code: "00" }, signature: "0".repeat(64) }), env);
  assert.equal(badSig.status, 401);
  assert.equal(sqlite.prepare("SELECT status FROM payments WHERE provider_ref='777'").get().status, "pending");
  assert.equal(sqlite.prepare("SELECT pro_until FROM users WHERE id=1").get().pro_until, 0);
});

test("/auth/verify enforces IP rate limits and /redeem rolls back partial DB failures", async () => {
  const { sqlite, DB } = database();
  const blocked = await worker.fetch(
    jsonReq("/auth/verify", { email: "a@example.test", code: "123456" }, { "cf-connecting-ip": "198.51.100.220" }),
    { DB, AUTH_LIMITER: { limit: async () => ({ success: false }) } },
  );
  assert.equal(blocked.status, 429);

  const token = "redeem-rollback-session-token-1";
  await seedUser(sqlite, { id: 21, email: "r@example.test", token });
  sqlite.exec("CREATE TRIGGER abort_redemption BEFORE UPDATE ON promo_codes BEGIN SELECT RAISE(ABORT,'simulated failure'); END");
  const failed = await worker.fetch(
    jsonReq("/redeem", { code: "swipelate2026" }, { authorization: `Bearer ${token}`, "cf-connecting-ip": "198.51.100.221" }),
    { DB },
  );
  assert.equal(failed.status, 500);
  assert.equal(sqlite.prepare("SELECT pro_until FROM users WHERE id=21").get().pro_until, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM redemptions").get().n, 0);
  assert.equal(sqlite.prepare("SELECT used FROM promo_codes WHERE code='swipelate2026'").get().used, 0);
});

test("admin routes handle float limits, enforce auth and expose no-store headers", async () => {
  const { sqlite, DB } = database();
  const now = Date.now(), adminToken = "blindspot-admin-session-token-1";
  sqlite.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(await sha256(adminToken), now, now + 60000);
  const auth = { authorization: `Bearer ${adminToken}` };

  for (const path of ["/admin/overview", "/admin/promos", "/admin/users", "/admin/features", "/admin/visitors?limit=5.7", "/admin/polish-logs?limit=5.7", "/admin/contact?limit=5.7"]) {
    assert.equal((await worker.fetch(jsonReq(path), { DB })).status, 401);
    const ok = await worker.fetch(jsonReq(path, undefined, auth), { DB });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store");
  }
});
