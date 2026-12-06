import assert from "node:assert/strict";
import { test } from "node:test";
import { database } from "./database.mjs";
import { redeem, start, verify } from "../src/account.js";
import { login } from "../src/admin.js";
import { checkout } from "../src/billing.js";
import beta from "../src/mobile-beta.js";
import worker from "../src/index.js";
import { minuteCounter, sha256 } from "../src/util.js";

const email = "auth@example.test";
const request = (body, ip = "192.0.2.1") => new Request("https://local.test/auth/verify", {
  method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip }, body: JSON.stringify(body),
});
async function seed(sqlite, attempts = 0) {
  const now = Date.now();
  sqlite.prepare("INSERT OR REPLACE INTO otps VALUES (?, ?, ?, ?, ?)")
    .run(email, await sha256(`${email}:123456`), now + 600000, attempts, now);
}

test("four platforms keep their sessions until a fifth device signs out the oldest", async () => {
  const { sqlite, DB } = database();
  const env = { DB };
  const devices = ["Windows", "macOS", "Android", "PWA", "iOS"];
  const tokens = [];
  for (const [index, device] of devices.entries()) {
    await seed(sqlite);
    const response = await verify(request({ email, code: "123456", device }, `192.0.2.${70 + index}`), env);
    assert.equal(response.status, 200);
    const session = await response.json();
    assert.equal(session.signed_out, index === 4 ? 1 : 0);
    tokens.push(session.token);
    sqlite.prepare("UPDATE sessions SET last_seen = ?, created_at = ? WHERE token_hash = ?")
      .run(Date.now() - 50_000 + index, Date.now() - 50_000 + index, await sha256(session.token));
  }
  for (const [index, token] of tokens.entries()) {
    const response = await worker.fetch(new Request("https://local.test/me", {
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    assert.equal(response.status, index === 0 ? 401 : 200);
    if (index > 0) assert.equal((await response.json()).max_devices, 4);
  }
});

test("account preferences are private, limited to explicit settings, and patch across platforms", async () => {
  const { sqlite, DB } = database();
  const now = Date.now();
  const desktop = "desktop-device-token-00000000";
  const mobile = "mobile-device-token-000000000";
  const other = "other-account-token-000000000";
  sqlite.prepare("INSERT INTO users (id,email,created_at) VALUES (1,?,?),(2,?,?)")
    .run("owner@example.test", now, "other@example.test", now);
  const insert = sqlite.prepare("INSERT INTO sessions VALUES(?,?,?, ?, ?)");
  insert.run(await sha256(desktop), 1, "Windows", now, now);
  insert.run(await sha256(mobile), 1, "Android", now, now);
  insert.run(await sha256(other), 2, "Windows", now, now);

  const call = (token, body, entry = worker) => entry.fetch(new Request("https://local.test/v1/account/preferences", {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), { DB });

  assert.equal((await call(null)).status, 401);
  assert.equal((await call(desktop, { target_language: "en", history: ["private"] })).status, 400);
  assert.equal((await call(desktop, { target_language: "auto" })).status, 400);
  assert.equal((await call(desktop, { target_language: "en", excluded_apps: ["paint.exe"] })).status, 200);
  assert.equal((await call(mobile, { target_language: "vi" }, beta)).status, 200);
  const shared = await call(desktop);
  assert.equal(shared.headers.get("cache-control"), "no-store");
  assert.deepEqual(await shared.json(), { target_language: "vi", excluded_apps: ["paint.exe"] });
  assert.deepEqual(await (await call(other)).json(), { target_language: null, excluded_apps: null });
  assert.equal((await call(desktop, { excluded_apps: [] })).status, 200);
  assert.deepEqual(await (await call(mobile)).json(), { target_language: "vi", excluded_apps: [] });
});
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

for (const [name, handler, ip] of [
  ["desktop", verify, "192.0.2.11"],
  ["mobile", (req, env) => beta.fetch(req, env), "192.0.2.12"],
]) {
  test(`${name}: 20 parallel wrong OTPs compare at most five times`, async t => {
    const { sqlite, DB } = database();
    await seed(sqlite);
    const count = comparisons(t, value => value === `${email}:000000`);
    const responses = await Promise.all(Array.from({ length: 20 }, () => handler(request({ email, code: "000000" }, ip), { DB })));
    assert.equal(count(), 5);
    assert.ok(responses.every(r => [400, 429].includes(r.status)));
    assert.equal(sqlite.prepare("SELECT attempts FROM otps").get().attempts, 5);
    assert.equal((await handler(request({ email, code: "123456" }, ip), { DB })).status, 429);
  });
}

test("OTP success cannot reopen the last slot or issue duplicate sessions", async t => {
  const { sqlite, DB } = database();
  await seed(sqlite, 4);
  const count = comparisons(t, value => value.startsWith(`${email}:`));
  const responses = await Promise.all(Array.from({ length: 20 }, () => verify(request({ email, code: "123456" }, "192.0.2.13"), { DB })));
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
  const raced = verify(request({ email, code: "000000" }, "192.0.2.14"), { DB: staleDB });
  await ready;
  assert.equal((await verify(request({ email, code: "123456" }, "192.0.2.14"), { DB })).status, 200);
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
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM otps").get().n, 0);
});

for (const existing of [false, true]) {
  test(`parallel OTP starts send once and refund the loser (${existing ? "resend" : "first code"})`, async t => {
    const { sqlite, DB } = database();
    const address = `parallel-${existing}@example.test`;
    const now = Date.now();
    t.mock.method(Date, "now", () => now);
    if (existing) {
      sqlite.prepare("INSERT INTO otps VALUES (?, ?, ?, ?, ?)")
        .run(address, "old-hash", now + 600000, 4, now - 60000);
    }
    const sent = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.equal(url, "https://api.resend.com/emails");
      sent.push(JSON.parse(options.body));
      return new Response("{}", { status: 200 });
    });
    const env = { DB, OTP_DAILY_CAP: "10", RESEND_KEY: "test", MAIL_PROVIDER: "resend" };
    const responses = await Promise.all([
      start(request({ email: address }, "192.0.2.232"), env),
      start(request({ email: ` ${address.toUpperCase()} ` }, "192.0.2.233"), env),
    ]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 429]);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].to, [address]);
    const code = sent[0].subject.match(/\d{6}/)[0];
    const saved = sqlite.prepare("SELECT * FROM otps WHERE email = ?").get(address);
    assert.equal(saved.code_hash, await sha256(`${address}:${code}`));
    assert.equal(saved.sent_at, now);
    assert.equal(saved.attempts, 0);
    assert.equal(sqlite.prepare("SELECT count FROM otp_daily").get().count, 1);

    // A denied resend must not erase accumulated verification attempts.
    sqlite.prepare("UPDATE otps SET attempts = 3 WHERE email = ?").run(address);
    assert.equal((await start(request({ email: address }, "192.0.2.234"), env)).status, 429);
    assert.equal(sqlite.prepare("SELECT attempts FROM otps WHERE email = ?").get(address).attempts, 3);
    assert.equal(sent.length, 1);
    assert.equal(sqlite.prepare("SELECT count FROM otp_daily").get().count, 1);
  });
}

test("late failed OTP delivery cannot delete a newer code and refunds its original UTC day", async t => {
  const { sqlite, DB } = database();
  const address = "late-mail@example.test";
  let now = Date.parse("2026-12-05T23:59:30Z");
  t.mock.method(Date, "now", () => now);
  // Even a repeated random code must not allow an old failure to delete the new OTP.
  t.mock.method(crypto, "getRandomValues", values => values.fill(123456));
  t.mock.method(console, "log", () => {});
  let releaseOld, reachedMail;
  const waiting = new Promise(resolve => { reachedMail = resolve; });
  const oldDelivery = new Promise(resolve => { releaseOld = resolve; });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++calls === 1) {
      reachedMail();
      return oldDelivery;
    }
    return new Response("{}", { status: 200 });
  });
  const env = { DB, OTP_DAILY_CAP: "10", RESEND_KEY: "test", MAIL_PROVIDER: "resend" };
  const old = start(request({ email: address }, "192.0.2.235"), env);
  await waiting;
  try {
    now += 60000;
    assert.equal((await start(request({ email: address }, "192.0.2.236"), env)).status, 200);
    const newer = sqlite.prepare("SELECT * FROM otps WHERE email = ?").get(address);
    releaseOld(new Response("failed", { status: 500 }));
    assert.equal((await old).status, 502);
    assert.deepEqual(sqlite.prepare("SELECT * FROM otps WHERE email = ?").get(address), newer);
    assert.equal(sqlite.prepare("SELECT count FROM otp_daily WHERE day = '2026-12-05'").get().count, 0);
    assert.equal(sqlite.prepare("SELECT count FROM otp_daily WHERE day = '2026-12-06'").get().count, 1);
    assert.equal(calls, 2);
  } finally {
    releaseOld(new Response("failed", { status: 500 }));
    await old;
  }
});

test("OTP claim database failure refunds quota without sending email", async t => {
  const { sqlite, DB } = database();
  t.mock.method(globalThis, "fetch", () => assert.fail("must not send without an OTP claim"));
  const brokenDB = { ...DB, prepare(sql) {
    if (sql.startsWith("INSERT INTO otps")) throw new Error("database unavailable");
    return DB.prepare(sql);
  } };
  await assert.rejects(start(request({ email: "claim-failure@example.test" }, "192.0.2.237"), {
    DB: brokenDB, OTP_DAILY_CAP: "10", RESEND_KEY: "test", MAIL_PROVIDER: "resend",
  }), /database unavailable/);
  assert.equal(sqlite.prepare("SELECT count FROM otp_daily").get().count, 0);
});

test("verify enforces IP rate limit and AUTH_LIMITER before querying D1", async () => {
  let dbTouched = false;
  const neverDB = { prepare() { dbTouched = true; throw new Error("should not query D1"); } };
  const seen = [];
  const denied = await verify(request({ email, code: "123456" }, "192.0.2.240"), {
    DB: neverDB,
    AUTH_LIMITER: { limit: async ({ key }) => { seen.push(key); return { success: false }; } },
  });
  assert.equal(denied.status, 429);
  assert.equal(dbTouched, false);
  assert.deepEqual(seen, ["verify:192.0.2.240"]);

  const { DB } = database();
  for (let i = 0; i < 5; i++) {
    assert.equal((await verify(request({ email, code: "123456" }, "192.0.2.241"), { DB })).status, 400);
  }
  assert.equal((await verify(request({ email, code: "123456" }, "192.0.2.241"), { DB: neverDB })).status, 429);
  assert.equal(dbTouched, false);
});

test("redeem and checkout enforce AUTH_LIMITER by both user and IP", async () => {
  const { sqlite, DB } = database();
  const now = Date.now(), token = "limiter-session-token-1234567890";
  sqlite.prepare("INSERT INTO users(id,email,created_at) VALUES(501,'lim@example.test',?)").run(now);
  sqlite.prepare("INSERT INTO sessions VALUES(?,501,'test',?,?)").run(await sha256(token), now, now);

  const authReq = (path, body, ip) => new Request(`https://local.test${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "CF-Connecting-IP": ip },
    body: JSON.stringify(body),
  });

  const redeemKeys = [];
  const redeemDeniedUser = await redeem(authReq("/redeem", { code: "swipelate2026" }, "192.0.2.242"), {
    DB,
    AUTH_LIMITER: { limit: async ({ key }) => { redeemKeys.push(key); return { success: !key.includes("user:501") }; } },
  });
  assert.equal(redeemDeniedUser.status, 429);
  assert.deepEqual(redeemKeys, ["redeem:user:501"]);

  const redeemIpKeys = [];
  const redeemDeniedIp = await redeem(authReq("/redeem", { code: "swipelate2026" }, "192.0.2.243"), {
    DB,
    AUTH_LIMITER: { limit: async ({ key }) => { redeemIpKeys.push(key); return { success: !key.includes("ip:192.0.2.243") }; } },
  });
  assert.equal(redeemDeniedIp.status, 429);
  assert.deepEqual(redeemIpKeys, ["redeem:user:501", "redeem:ip:192.0.2.243"]);

  const payEnv = { DB, PAYOS_CLIENT_ID: "c", PAYOS_API_KEY: "k", PAYOS_CHECKSUM_KEY: "s" };
  const checkoutUserKeys = [];
  const checkoutDeniedUser = await checkout(authReq("/billing/checkout", { plan: "month" }, "192.0.2.244"), {
    ...payEnv,
    AUTH_LIMITER: { limit: async ({ key }) => { checkoutUserKeys.push(key); return { success: !key.includes("user:501") }; } },
  });
  assert.equal(checkoutDeniedUser.status, 429);
  assert.deepEqual(checkoutUserKeys, ["checkout:user:501"]);

  const checkoutIpKeys = [];
  const checkoutDeniedIp = await checkout(authReq("/billing/checkout", { plan: "month" }, "192.0.2.245"), {
    ...payEnv,
    AUTH_LIMITER: { limit: async ({ key }) => { checkoutIpKeys.push(key); return { success: !key.includes("ip:192.0.2.245") }; } },
  });
  assert.equal(checkoutDeniedIp.status, 429);
  assert.deepEqual(checkoutIpKeys, ["checkout:user:501", "checkout:ip:192.0.2.245"]);
});

test("minuteCounter evicts oldest entry at 5000 cap instead of clearing active limits", () => {
  const limit = minuteCounter(2);
  const now = 1_000_000;
  for (let i = 0; i < 4999; i++) assert.equal(limit(`filler-${i}`, now), false);
  // Active limited key inserted near the end must remain blocked after cap eviction.
  assert.equal(limit("attacker", now), false);
  assert.equal(limit("attacker", now), false);
  assert.equal(limit("attacker", now), true);
  // Trigger eviction of oldest key ("filler-0"), not full clear.
  assert.equal(limit("new-5001", now), false);
  assert.equal(limit("attacker", now), true);
  // Oldest key was evicted so its counter reset.
  assert.equal(limit("filler-0", now), false);
});

test("OTP_DAILY_CAP returns the same 429 for existing and new emails without leaking existence", async () => {
  const { sqlite, DB } = database();
  const today = new Date().toISOString().slice(0, 10);
  sqlite.prepare("INSERT INTO users(id,email,created_at) VALUES(1,'exists@example.test',1)").run();
  sqlite.prepare("INSERT INTO otp_daily(day,count) VALUES(?, 1)").run(today);

  const env = { DB, OTP_DAILY_CAP: "1", MAIL_PROVIDER: "log" };
  const rExisting = await start(request({ email: "exists@example.test" }, "192.0.2.246"), env);
  const rNew = await start(request({ email: "brandnew@example.test" }, "192.0.2.247"), env);
  assert.equal(rExisting.status, 429);
  assert.equal(rNew.status, 429);
  assert.deepEqual(await rExisting.json(), await rNew.json());
});

test("new Gmail account still receives trial while alias does not, and new account increments trial_networks once", async () => {
  const { sqlite, DB } = database();
  const now = Date.now();
  const seedOtp = async (addr, code) => {
    sqlite.prepare("INSERT OR REPLACE INTO otps VALUES (?, ?, ?, 0, ?)")
      .run(addr, await sha256(`${addr}:${code}`), now + 600000, now);
  };
  await seedOtp("alice.smith@gmail.com", "111111");
  const r1 = await verify(request({ email: "alice.smith@gmail.com", code: "111111" }, "192.0.2.248"), { DB });
  assert.equal(r1.status, 200);
  assert.equal(sqlite.prepare("SELECT trial_left FROM users WHERE email='alice.smith@gmail.com'").get().trial_left, 30);
  assert.equal(sqlite.prepare("SELECT SUM(count) AS n FROM trial_networks").get().n, 1);

  // Alias of the same Gmail gets 0 trial.
  await seedOtp("alicesmith+promo@googlemail.com", "222222");
  const r2 = await verify(request({ email: "alicesmith+promo@googlemail.com", code: "222222" }, "192.0.2.249"), { DB });
  assert.equal(r2.status, 200);
  assert.equal(sqlite.prepare("SELECT trial_left FROM users WHERE email='alicesmith+promo@googlemail.com'").get().trial_left, 0);

  // Second sign-in for existing account never touches trial_networks.
  await seedOtp("alice.smith@gmail.com", "333333");
  const r3 = await verify(request({ email: "alice.smith@gmail.com", code: "333333" }, "192.0.2.250"), { DB });
  assert.equal(r3.status, 200);
  assert.equal(sqlite.prepare("SELECT SUM(count) AS n FROM trial_networks").get().n, 1);
});
