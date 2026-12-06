import assert from "node:assert/strict";
import { test } from "node:test";
import { database } from "./database.mjs";
import worker from "../src/index.js";
import { sha256 } from "../src/util.js";
import { MAX_CHARACTERS, MAX_ITEMS } from "../src/extension.js";

const call = (body, env, { token, ip = "198.51.100.10" } = {}) =>
  worker.fetch(
    new Request("https://worker.example/v1/extension/translate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": ip,
        ...(token !== undefined ? { authorization: token } : {}),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    env,
  );

async function seedUser(sqlite, { id, email, proUntil = 0, token, lastSeen = Date.now() }) {
  const now = Date.now();
  sqlite
    .prepare("INSERT INTO users(id, email, plan, pro_until, trial_left, created_at) VALUES (?, ?, ?, ?, 0, ?)")
    .run(id, email, proUntil > now ? "pro" : "free", proUntil, now);
  sqlite
    .prepare("INSERT INTO sessions(token_hash, user_id, device, created_at, last_seen) VALUES (?, ?, 'ext', ?, ?)")
    .run(await sha256(token), id, now, lastSeen);
}

test("batch translation returns matching ids, swipelate_server provider, and quota metadata", async (t) => {
  const { DB } = database();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url.hostname, "clients5.google.com");
    assert.equal(url.searchParams.get("tl"), "vi");
    assert.equal(url.searchParams.get("sl"), "en");
    const q = init.body.get("q");
    return Response.json([[`vi:${q}`, "en"]]);
  });

  const env = { DB, EXTENSION_FREE_DAILY_CHARS: "500" };
  const res = await call(
    {
      target: "vi",
      source: "en",
      items: [
        { id: 0, text: "Hello" },
        { id: "cue-2", text: "World!" },
      ],
    },
    env,
  );

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.provider, "swipelate_server");
  assert.deepEqual(data.items, [
    { id: 0, translated: "vi:Hello" },
    { id: "cue-2", translated: "vi:World!" },
  ]);
  assert.equal(data.limit, 500);
  assert.equal(data.remaining, 500 - 11);
  assert.ok(!Number.isNaN(Date.parse(data.reset_at)));
});

test("rejects >20 items, >5000 total characters, and invalid payloads with HTTP 400", async (t) => {
  const { DB } = database();
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Upstream must not be called on 400 validation errors");
  });
  const env = { DB };

  // > 20 items
  const tooManyItems = Array.from({ length: MAX_ITEMS + 1 }, (_, i) => ({ id: i, text: "hi" }));
  assert.equal((await call({ target: "vi", items: tooManyItems }, env)).status, 400);

  // > 5,000 total characters across valid item count
  const tooManyChars = [
    { id: "1", text: "a".repeat(2500) },
    { id: "2", text: "b".repeat(MAX_CHARACTERS - 2500 + 1) },
  ];
  assert.equal((await call({ target: "vi", items: tooManyChars }, env)).status, 400);

  // Exactly 20 items and 5,000 total characters is accepted
  fetchMock.mock.mockImplementation(async (_url, init) => Response.json([[`ok:${init.body.get("q").length}`, "en"]]));
  const exactItems = Array.from({ length: MAX_ITEMS }, (_, i) => ({
    id: `c-${i}`,
    text: "a".repeat(MAX_CHARACTERS / MAX_ITEMS),
  }));
  const okRes = await call({ target: "vi", items: exactItems }, env);
  assert.equal(okRes.status, 200);
  assert.equal((await okRes.json()).items.length, MAX_ITEMS);

  // Other invalid payloads -> 400
  const invalidBodies = [
    "{bad json",
    { target: "vi", items: [] },
    { target: "", items: [{ id: 1, text: "hi" }] },
    { target: "auto", items: [{ id: 1, text: "hi" }] },
    { target: "vi", source: "bad language!", items: [{ id: 1, text: "hi" }] },
    { target: "vi", items: [{ id: "", text: "hi" }] },
    { target: "vi", items: [{ id: 1, text: "   " }] },
  ];
  for (const bad of invalidBodies) {
    const res = await call(bad, env);
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.ok, false);
  }
});

test("returns 401 on invalid, malformed, or expired Bearer token", async (t) => {
  const { sqlite, DB } = database();
  const expiredToken = "expired-extension-session-token-123456";
  await seedUser(sqlite, {
    id: 1,
    email: "expired@example.test",
    proUntil: Date.now() + 86400000,
    token: expiredToken,
    lastSeen: Date.now() - 91 * 86400000,
  });
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Upstream must not be called on 401");
  });

  const env = { DB };
  const payload = { target: "vi", items: [{ id: "1", text: "Hello" }] };
  for (const header of [
    "Bearer short",
    "Bearer nonexistent-extension-token-000000000",
    `Bearer ${expiredToken}`,
    "Basic dXNlcjpwYXNz",
    "Bearer ",
  ]) {
    const res = await call(payload, env, { token: header });
    assert.equal(res.status, 401, `expected 401 for ${header}`);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error, "unauthorized");
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("enforces Free vs Pro quota limits and returns 429 with retry_after and reset_at", async (t) => {
  const { sqlite, DB } = database();
  const now = Date.now();
  const proToken = "pro-extension-session-token-1234567890";
  const expiredProToken = "free-extension-session-token-123456789";
  await seedUser(sqlite, {
    id: 10,
    email: "pro@example.test",
    proUntil: now + 86400000,
    token: proToken,
  });
  await seedUser(sqlite, {
    id: 11,
    email: "former-pro@example.test",
    proUntil: now - 1000,
    token: expiredProToken,
  });

  t.mock.method(globalThis, "fetch", async (_url, init) => Response.json([[`vi:${init.body.get("q")}`, "en"]]));

  const env = {
    DB,
    EXTENSION_FREE_DAILY_CHARS: "10",
    EXTENSION_PRO_DAILY_CHARS: "50",
  };
  const sharedIp = "203.0.113.42";

  // Anonymous Free user uses 7 of 10 chars
  const freeOk = await call({ target: "vi", items: [{ id: 1, text: "1234567" }] }, env, { ip: sharedIp });
  assert.equal(freeOk.status, 200);
  assert.equal((await freeOk.json()).remaining, 3);

  // Anonymous Free user exceeds 10 chars -> 429 with retry_after & reset_at
  const freeBlocked = await call({ target: "vi", items: [{ id: 2, text: "1234" }] }, env, { ip: sharedIp });
  assert.equal(freeBlocked.status, 429);
  assert.ok(Number(freeBlocked.headers.get("retry-after")) >= 1);
  const freeBlockedBody = await freeBlocked.json();
  assert.equal(freeBlockedBody.ok, false);
  assert.equal(freeBlockedBody.error, "quota_exceeded");
  assert.ok(Number.isInteger(freeBlockedBody.retry_after) && freeBlockedBody.retry_after >= 1);
  assert.ok(!Number.isNaN(Date.parse(freeBlockedBody.reset_at)));
  assert.equal(freeBlockedBody.remaining, 3);
  assert.equal(freeBlockedBody.limit, 10);

  // Different IP gets its own Free quota (daily-salted IP hash)
  const otherIpOk = await call({ target: "vi", items: [{ id: 1, text: "1234567890" }] }, env, { ip: "203.0.113.43" });
  assert.equal(otherIpOk.status, 200);
  assert.equal((await otherIpOk.json()).remaining, 0);

  // Pro user on the SAME exhausted IP gets the higher Pro quota (50 chars)
  const proOk = await call(
    { target: "vi", items: [{ id: "p1", text: "a".repeat(25) }] },
    env,
    { token: `Bearer ${proToken}`, ip: sharedIp },
  );
  assert.equal(proOk.status, 200);
  const proData = await proOk.json();
  assert.equal(proData.limit, 50);
  assert.equal(proData.remaining, 25);

  const proBlocked = await call(
    { target: "vi", items: [{ id: "p2", text: "b".repeat(26) }] },
    env,
    { token: `Bearer ${proToken}`, ip: sharedIp },
  );
  assert.equal(proBlocked.status, 429);
  const proBlockedBody = await proBlocked.json();
  assert.equal(proBlockedBody.limit, 50);
  assert.equal(proBlockedBody.remaining, 25);
  assert.ok(proBlockedBody.retry_after >= 1);
  assert.ok(!Number.isNaN(Date.parse(proBlockedBody.reset_at)));

  // Expired Pro account falls back to Free limit
  const expiredProRes = await call(
    { target: "vi", items: [{ id: "e1", text: "c".repeat(11) }] },
    env,
    { token: `Bearer ${expiredProToken}`, ip: sharedIp },
  );
  assert.equal(expiredProRes.status, 429);
  assert.equal((await expiredProRes.json()).limit, 10);

  // Per-minute limiter also returns 429 with retry_after and reset_at
  const rateLimited = await call(
    { target: "vi", items: [{ id: "rl", text: "hi" }] },
    { ...env, EXTENSION_LIMITER: { limit: async () => ({ success: false }) } },
    { ip: "203.0.113.99" },
  );
  assert.equal(rateLimited.status, 429);
  const rlBody = await rateLimited.json();
  assert.equal(rlBody.ok, false);
  assert.equal(rlBody.error, "rate_limited");
  assert.ok(rlBody.retry_after >= 1);
  assert.ok(!Number.isNaN(Date.parse(rlBody.reset_at)));
});

test("returns 503 with retry_after on upstream failures and refunds reserved quota", async (t) => {
  for (const upstreamStatus of [429, 302, 503]) {
    const { DB } = database();
    t.mock.method(globalThis, "fetch", async () => new Response("", { status: upstreamStatus }));
    const env = { DB, EXTENSION_FREE_DAILY_CHARS: "10" };
    const failRes = await call({ target: "vi", items: [{ id: 1, text: "Hello!" }] }, env);
    assert.equal(failRes.status, 503);
    assert.ok(Number(failRes.headers.get("retry-after")) >= 1);
    const failBody = await failRes.json();
    assert.equal(failBody.ok, false);
    assert.equal(failBody.error, "upstream_unavailable");
    assert.ok(Number.isInteger(failBody.retry_after) && failBody.retry_after >= 1);

    // Quota was refunded, so a subsequent 10-char request succeeds once upstream recovers
    t.mock.method(globalThis, "fetch", async () => Response.json([["Xin chao!!", "en"]]));
    const recovered = await call({ target: "vi", items: [{ id: 2, text: "0123456789" }] }, env);
    assert.equal(recovered.status, 200);
    assert.equal((await recovered.json()).remaining, 0);
  }
});

test("is independent of MOBILE_API=off and never touches MOBILE_DB", async (t) => {
  const { DB } = database();
  const forbiddenMobileDb = {
    prepare() {
      assert.fail("extension route must not touch MOBILE_DB");
    },
    batch() {
      assert.fail("extension route must not touch MOBILE_DB");
    },
  };
  t.mock.method(globalThis, "fetch", async () => Response.json([["Xin chào", "en"]]));

  const res = await call(
    { target: "vi", items: [{ id: "1", text: "Hello" }] },
    { DB, MOBILE_DB: forbiddenMobileDb, MOBILE_API: "off", MOBILE_POLISH: "off" },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.provider, "swipelate_server");
  assert.deepEqual(body.items, [{ id: "1", translated: "Xin chào" }]);
});

test("never stores subtitle text in D1 or logs it via console.log", async (t) => {
  const { sqlite, DB } = database();
  const secretSubtitle = "CONFIDENTIAL_SUBTITLE_LINE_98765";
  const secretTranslated = "SECRET_TRANSLATED_LINE_54321";

  const logs = [];
  t.mock.method(console, "log", (...args) => logs.push(args.join(" ")));

  const boundParams = [];
  const observedDB = {
    prepare(sql) {
      const stmt = DB.prepare(sql);
      return {
        ...stmt,
        bind(...values) {
          boundParams.push(...values);
          return stmt.bind(...values);
        },
      };
    },
    batch(statements) {
      return DB.batch(statements);
    },
  };

  // 1. Success path
  t.mock.method(globalThis, "fetch", async () => Response.json([[secretTranslated, "en"]]));
  const okRes = await call({ target: "vi", items: [{ id: "sub-1", text: secretSubtitle }] }, { DB: observedDB });
  assert.equal(okRes.status, 200);

  // 2. Upstream error path echoing subtitle text
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: `echo ${secretSubtitle} ${secretTranslated}` }, { status: 500 }),
  );
  const errRes = await call({ target: "vi", items: [{ id: "sub-2", text: secretSubtitle }] }, { DB: observedDB });
  assert.equal(errRes.status, 503);

  const serializedBindings = JSON.stringify(boundParams);
  const serializedLogs = logs.join("\n");
  const usageRows = JSON.stringify(sqlite.prepare("SELECT * FROM extension_usage").all());
  const saltRows = JSON.stringify(sqlite.prepare("SELECT * FROM salts").all());

  for (const needle of [secretSubtitle, secretTranslated]) {
    assert.ok(!serializedBindings.includes(needle), "subtitle text must never enter D1 bindings");
    assert.ok(!serializedLogs.includes(needle), "subtitle text must never appear in console.log");
    assert.ok(!usageRows.includes(needle), "subtitle text must never be stored in extension_usage");
    assert.ok(!saltRows.includes(needle), "subtitle text must never be stored in salts");
  }
});
