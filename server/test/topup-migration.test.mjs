import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { database } from "./database.mjs";
import { webhook, sign } from "../src/billing.js";
import { quota } from "../src/quota.js";

// D1 prepares lazily: missing tables can fail inside the transactional batch.
function lazyDB(db) {
  const prepare = (sql, args = []) => ({
    sql, args,
    bind: (...values) => prepare(sql, values),
    first: () => db.prepare(sql).bind(...args).first(),
    run: () => db.prepare(sql).bind(...args).run(),
  });
  return { prepare, batch: statements => db.batch(statements.map(({ sql, args }) => ({
    execute: () => db.prepare(sql).bind(...args).execute(),
  }))) };
}

function setup(t, active) {
  const { sqlite, DB: db } = database();
  const DB = lazyDB(db);
  let now = Date.UTC(2026, 0, 31);
  t.mock.method(Date, "now", () => now);
  sqlite.exec("DROP TABLE topup_credits");
  sqlite.prepare("INSERT INTO users(id,email,created_at,pro_until) VALUES(1,'migration@example.test',0,?)")
    .run(active ? now + 86400000 : now - 86400000);
  const user = () => sqlite.prepare("SELECT * FROM users WHERE id=1").get();
  const order = (ref, plan = "topup", status = "pending") => sqlite.prepare(
    "INSERT INTO payments(user_id,provider,provider_ref,plan,amount,status,created_at) VALUES(1,'payos',?,?,15000,?,0)",
  ).run(String(ref), plan, status);
  const callback = async ref => {
    const data = { orderCode: ref, amount: 15000, code: "00" };
    return webhook(new Request("https://test.local/billing/webhook", {
      method: "POST", body: JSON.stringify({ code: "00", data, signature: await sign("test", data) }),
    }), { DB, PAYOS_CHECKSUM_KEY: "test" });
  };
  return { sqlite, DB, user, order, callback, advance(value) { now = value; } };
}

test("missing topup table preserves quota and settles active top-ups once", async t => {
  const { sqlite, DB, user, order, callback, advance } = setup(t, true);
  order(1);
  sqlite.exec("INSERT INTO usage(user_id,month,calls,input_tokens,output_tokens) VALUES(1,'2026-01',27,100,50); INSERT INTO usage_daily VALUES(1,'2026-01-31',9)");
  const before = await quota({ DB }, user());
  assert.equal(before.kind, "pro");
  assert.equal(before.extra, 0);
  assert.equal(before.month_used, 27);
  assert.equal(before.day_used, 9);
  assert.equal((await callback(1)).status, 200);
  const paidAt = sqlite.prepare("SELECT paid_at FROM payments").get().paid_at;
  assert.equal(paidAt, Date.now());
  assert.equal((await quota({ DB }, user())).extra, 1000);
  sqlite.exec(readFileSync(new URL("../topup-credits.sql", import.meta.url), "utf8"));
  assert.equal((await quota({ DB }, user())).extra, 1000);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM topup_credits").get().n, 0);
  advance(Date.UTC(2026, 1, 1));
  assert.equal((await callback(1)).status, 200);
  assert.equal(sqlite.prepare("SELECT paid_at FROM payments").get().paid_at, paidAt);
  assert.equal((await quota({ DB }, user())).extra, 0);
});

test("inactive top-ups settled before migration survive renewal without a webhook retry", async t => {
  const { sqlite, DB, user, order, callback, advance } = setup(t, false);
  order(2, "topup", "failed");
  assert.equal((await callback(2)).status, 200);
  assert.equal((await callback(2)).status, 200);
  const payment = sqlite.prepare("SELECT * FROM payments").get();
  assert.equal(payment.status, "paid");
  assert.equal(payment.paid_at, null);
  assert.equal((await quota({ DB }, user())).extra, 0);
  sqlite.exec(readFileSync(new URL("../topup-credits.sql", import.meta.url), "utf8"));
  assert.equal((await quota({ DB }, user())).extra, 0);
  assert.equal(sqlite.prepare("SELECT month FROM topup_credits").get().month, null);
  advance(Date.UTC(2026, 2, 1));
  sqlite.prepare("UPDATE users SET pro_until=?").run(Date.now() + 40 * 86400000);
  assert.equal((await quota({ DB }, user())).extra, 1000);
  assert.equal((await quota({ DB }, user())).extra, 1000);
  assert.equal((await callback(2)).status, 200);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM topup_credits").get().n, 1);
  advance(Date.UTC(2026, 3, 1));
  assert.equal((await quota({ DB }, user())).extra, 0);
});

test("subscription payments still extend once without the top-up migration", async t => {
  const { sqlite, user, order, callback } = setup(t, false);
  order(3, "month");
  assert.equal((await callback(3)).status, 200);
  const until = user().pro_until;
  assert.ok(until > Date.now());
  assert.equal((await callback(3)).status, 200);
  assert.equal(user().pro_until, until);
  assert.equal(sqlite.prepare("SELECT status FROM payments").get().status, "paid");
});

test("deferred payment is recovered when migration happens after renewal", async t => {
  const { sqlite, DB, user, order, callback, advance } = setup(t, false);
  order(5);
  assert.equal((await callback(5)).status, 200);
  advance(Date.UTC(2026, 2, 1));
  sqlite.prepare("UPDATE users SET pro_until=?").run(Date.now() + 86400000);
  assert.equal((await quota({ DB }, user())).extra, 0);
  sqlite.exec(readFileSync(new URL("../topup-credits.sql", import.meta.url), "utf8"));
  assert.equal((await quota({ DB }, user())).extra, 1000);
  assert.equal(sqlite.prepare("SELECT month FROM topup_credits").get().month, "2026-03");
});

test("quota and webhook propagate failures other than missing tables", async t => {
  const { DB, user, order } = setup(t, true);
  const broken = { ...DB, prepare(sql) {
    if (sql.includes("topup_credits")) throw new Error("database unavailable");
    return DB.prepare(sql);
  } };
  await assert.rejects(quota({ DB: broken }, user()), /database unavailable/);
  order(4);
  const data = { orderCode: 4, amount: 15000, code: "00" };
  await assert.rejects(webhook(new Request("https://test.local/", { method: "POST",
    body: JSON.stringify({ code: "00", data, signature: await sign("test", data) }),
  }), { DB: broken, PAYOS_CHECKSUM_KEY: "test" }), /database unavailable/);
});
