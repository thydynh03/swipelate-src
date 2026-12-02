import assert from "node:assert/strict";
import { test } from "node:test";
import { database } from "./database.mjs";
import { start, verify } from "../src/account.js";
import { login } from "../src/admin.js";
import beta from "../src/mobile-beta.js";
import { sha256 } from "../src/util.js";

const email = "auth@example.test";
const request = (body, ip = "192.0.2.1") => new Request("https://local.test/auth/verify", {
  method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip }, body: JSON.stringify(body),
});
async function seed(sqlite, attempts = 0) {
  const now = Date.now();
  sqlite.prepare("INSERT OR REPLACE INTO otps VALUES (?, ?, ?, ?, ?)")
    .run(email, await sha256(`${email}:123456`), now + 600000, attempts, now);
}
// Hashing the supplied guess is immediately followed by comparison; blocked
// requests must never reach either. Count only guesses, not token/secret hashes.
function comparisons(t, matches) {
  let count = 0;
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  t.mock.method(crypto.subtle, "digest", (algorithm, bytes) => {
    if (matches(new TextDecoder().decode(bytes))) count++;
    return digest(algorithm, bytes);
  });
  return () => count;
}

for (const [name, handler] of [["desktop", verify], ["mobile", (req, env) => beta.fetch(req, env)]]) {
  test(`${name}: 20 parallel wrong OTPs compare at most five times`, async t => {
    const { sqlite, DB } = database();
    await seed(sqlite);
    const count = comparisons(t, value => value === `${email}:000000`);
    const responses = await Promise.all(Array.from({ length: 20 }, () => handler(request({ email, code: "000000" }), { DB })));
    assert.equal(count(), 5);
    assert.ok(responses.every(r => [400, 429].includes(r.status)));
    assert.equal(sqlite.prepare("SELECT attempts FROM otps").get().attempts, 5);
    assert.equal((await handler(request({ email, code: "123456" }), { DB })).status, 429);
  });
}

test("OTP success cannot reopen the last slot or issue duplicate sessions", async t => {
  const { sqlite, DB } = database();
  await seed(sqlite, 4);
  const count = comparisons(t, value => value.startsWith(`${email}:`));
  const responses = await Promise.all(Array.from({ length: 20 }, () => verify(request({ email, code: "123456" }), { DB })));
  assert.equal(count(), 1);
  assert.equal(responses.filter(r => r.status === 200).length, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 1);
});

test("OTP reader paused before reservation cannot guess after successful consumption", async t => {
  const { sqlite, DB } = database();
  await seed(sqlite);
  let resume, read;
  const paused = new Promise(resolve => { resume = resolve; });
  const ready = new Promise(resolve => { read = resolve; });
  let intercept = true;
  const staleDB = { ...DB, prepare(sql) {
    const statement = DB.prepare(sql);
    if (!sql.startsWith("SELECT * FROM otps") || !intercept) return statement;
    intercept = false;
    return { bind(...args) {
      return { async first() {
        const row = await statement.bind(...args).first();
        read();
        await paused;
        return row;
      } };
    } };
  } };
  const count = comparisons(t, value => value === `${email}:000000`);
  const raced = verify(request({ email, code: "000000" }), { DB: staleDB });
  await ready;
  assert.equal((await verify(request({ email, code: "123456" }), { DB })).status, 200);
  resume();
  assert.equal((await raced).status, 429);
  assert.equal(count(), 0);
});

for (const global of [false, true]) {
  test(`admin: 20 parallel wrong PINs obey ${global ? "global" : "network"} budget`, async t => {
    const { sqlite, DB } = database();
    // Leave three global slots to prove the global limit also rejects races.
    if (global) sqlite.prepare("INSERT INTO admin_failures VALUES ('*', 17, ?)").run(Date.now());
    const count = comparisons(t, value => value === "wrong-pin");
    const responses = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      login(request({ pin: "wrong-pin" }, global ? `192.0.2.${i + 1}` : undefined), { DB, ADMIN_PIN: "secret" })));
    const limit = global ? 3 : 5;
    assert.equal(count(), limit);
    assert.equal(responses.filter(r => r.status === 401).length, limit);
    assert.equal(responses.filter(r => r.status === 429).length, 20 - limit);
    assert.equal(sqlite.prepare("SELECT count FROM admin_failures WHERE network = '*'").get().count, global ? 20 : 5);
  });
}

test("admin success retains network and global reservations during raced guesses", async t => {
  const { sqlite, DB } = database();
  const now = Date.now();
  sqlite.prepare("INSERT INTO admin_failures VALUES ('net:192.0.2.1', 4, ?), ('*', 19, ?)").run(now, now);
  const env = { DB, ADMIN_PIN: "secret" };
  const count = comparisons(t, value => value === "wrong-pin");
  const responses = await Promise.all([
    login(request({ pin: "secret" }), env),
    ...Array.from({ length: 20 }, () => login(request({ pin: "wrong-pin" }), env)),
  ]);
  assert.equal(responses[0].status, 200);
  assert.equal(count(), 0);
  assert.equal((await login(request({ pin: "wrong-pin" }), env)).status, 429);
  assert.equal((await login(request({ pin: "wrong-pin" }, "192.0.2.99"), env)).status, 429);
  assert.equal(count(), 0);
});

test("admin expired windows reset atomically", async t => {
  const { sqlite, DB } = database();
  const old = Date.now() - 3600001;
  sqlite.prepare("INSERT INTO admin_failures VALUES ('net:192.0.2.1', 5, ?), ('*', 20, ?)").run(old, old);
  const count = comparisons(t, value => value === "wrong-pin");
  await Promise.all(Array.from({ length: 20 }, () => login(request({ pin: "wrong-pin" }), { DB, ADMIN_PIN: "secret" })));
  assert.equal(count(), 5);
});

test("failed OTP delivery refunds the daily reservation", async t => {
  const { sqlite, DB } = database();
  sqlite.exec("CREATE TABLE IF NOT EXISTS otp_daily(day TEXT PRIMARY KEY, count INTEGER NOT NULL)");
  t.mock.method(globalThis, "fetch", async () => new Response("failed", { status: 500 }));
  t.mock.method(console, "log", () => {});
  const response = await start(request({email: "refund@example.test"}, "192.0.2.231"), { DB, OTP_DAILY_CAP: "1", RESEND_KEY: "test", MAIL_PROVIDER: "resend" });
  assert.equal(response.status, 502);
  assert.equal(sqlite.prepare("SELECT count FROM otp_daily").get().count, 0);
});
