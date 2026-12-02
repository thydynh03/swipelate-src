import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";
import { sha256 } from "../src/util.js";

const token = "store-admin-session-for-tests";
const config = { STORE_TENANT_ID: "tenant-test", STORE_CLIENT_ID: "client-test",
  STORE_CLIENT_SECRET: "secret +&= never expose", STORE_APP_ID: "9NWX2CTRQ2RX" };
const now = Date.parse("2026-12-02T23:59:59Z");
async function setup(t) {
  t.mock.method(Date, "now", () => now);
  const hash = await sha256(token);
  const DB = { prepare: () => ({ bind: value => ({ first: async () => value === hash ? { expires_at: now + 100000000 } : null }) }) };
  const entries = new Map();
  let matches = 0;
  const cache = {
    match: async key => {
      matches++;
      const item = entries.get(key.url);
      return item && item.until > Date.now() ? item.response.clone() : undefined;
    },
    put: async (key, response) => {
      assert.equal(response.headers.get("cache-control"), "public, max-age=21600");
      entries.set(key.url, { response: response.clone(), until: Date.now() + 21600000 });
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { default: cache } });
  t.after(() => descriptor ? Object.defineProperty(globalThis, "caches", descriptor) : delete globalThis.caches);
  const call = (extra = {}, auth = token) => worker.fetch(new Request("https://worker.test/admin/store-stats", {
    headers: auth ? { authorization: `Bearer ${auth}` } : {},
  }), { DB, ...config, ...extra });
  return { call, cache, entries, matches: () => matches };
}
const row = (date, acquisitionQuantity) => ({ date, acquisitionQuantity, applicationId: config.STORE_APP_ID });
function upstream(t, handler) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("login.microsoftonline.com")) return Response.json({ access_token: "private-access-token" });
    return Response.json(handler(new URL(url)));
  });
  return calls;
}

test("Store route requires a valid admin before configuration/cache/fetch", async t => {
  const x = await setup(t);
  const calls = upstream(t, () => ({ Value: [] }));
  for (const auth of [null, "wrong-admin-token-123456789"]) {
    assert.equal((await x.call({}, auth)).status, 401);
  }
  assert.equal(x.matches(), 0);
  assert.equal(calls.length, 0);
});

test("every missing or blank Store variable returns configured:false without fetching or caching", async t => {
  const x = await setup(t);
  const calls = upstream(t, () => ({ Value: [] }));
  for (const key of Object.keys(config)) for (const value of [undefined, "", "  "]) {
    const response = await x.call({ [key]: value });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { configured: false });
  }
  assert.equal(calls.length, 0);
  assert.equal(x.matches(), 0);
});

test("credentials, UTC ranges, monthly totals, daily merging and zero-filled dates", async t => {
  const x = await setup(t);
  const calls = upstream(t, url => ({ Value: url.searchParams.get("aggregationLevel") === "month"
    ? [row("2025-01-01", 90), row("2026-12-01", 10)]
    : [row("2026-11-03", 2), row("2026-12-02", 3), row("2026-12-02", 4)] }));
  const response = await x.call();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const data = await response.json();
  assert.equal(data.total, 100);
  assert.equal(data.last30, 9);
  assert.equal(data.daily.length, 30);
  assert.deepEqual(data.daily[0], { date: "2026-11-03", count: 2 });
  assert.deepEqual(data.daily[1], { date: "2026-11-04", count: 0 });
  assert.deepEqual(data.daily.at(-1), { date: "2026-12-02", count: 7 });
  assert.equal(calls[0].url, "https://login.microsoftonline.com/tenant-test/oauth2/token");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(calls[0].options.body)), {
    grant_type: "client_credentials", client_id: config.STORE_CLIENT_ID,
    client_secret: config.STORE_CLIENT_SECRET, resource: "https://manage.devcenter.microsoft.com",
  });
  for (const call of calls.slice(1)) {
    const url = new URL(call.url);
    assert.equal(url.pathname, "/v1.0/my/analytics/appacquisitions");
    assert.equal(url.searchParams.get("applicationId"), config.STORE_APP_ID);
    assert.equal(url.searchParams.get("endDate"), "2026-12-02");
    assert.equal(url.searchParams.get("startDate"), url.searchParams.get("aggregationLevel") === "day" ? "2026-11-03" : "2025-01-01");
    assert.equal(call.options.headers.Authorization, "Bearer private-access-token");
    assert.equal(call.options.redirect, "manual");
  }
  assert.equal(x.entries.size, 1);
  for (const [key, entry] of x.entries) {
    const stored = key + await entry.response.text();
    for (const secret of [...Object.values(config), "private-access-token"]) assert.ok(!stored.includes(secret));
  }
});

test("cache lasts six hours, stays admin-only, and isolates tenant/client/app", async t => {
  const x = await setup(t);
  const calls = upstream(t, () => ({ Value: [] }));
  await x.call();
  await x.call();
  assert.equal(calls.length, 3);
  assert.equal((await x.call({}, null)).status, 401);
  assert.deepEqual(await (await x.call({ STORE_CLIENT_SECRET: "" })).json(), { configured: false });
  for (const key of ["STORE_TENANT_ID", "STORE_CLIENT_ID", "STORE_APP_ID"]) await x.call({ [key]: "different" });
  assert.equal(calls.length, 12);
  t.mock.method(Date, "now", () => now + 21600000);
  await x.call();
  assert.equal(calls.length, 15);
});

test("paginates both aggregates without trusting next-link hosts", async t => {
  const x = await setup(t);
  const calls = upstream(t, url => ({ Value: [row("2026-12-01", 2)],
    ...(url.searchParams.get("skip") === "0" ? { "@nextLink": "https://evil.test/steal" } : {}) }));
  const data = await (await x.call()).json();
  assert.equal(data.total, 4);
  assert.equal(data.last30, 4);
  assert.equal(calls.length, 5);
  assert.ok(calls.every(call => !call.url.includes("evil.test")));
  assert.equal(calls.filter(call => call.url.includes("skip=1")).length, 2);
});

test("upstream failures/malformed data never leak or cache errors; retry recovers", async t => {
  const x = await setup(t);
  const logs = [];
  t.mock.method(console, "log", (...args) => logs.push(args));
  for (const mode of ["token-http", "token-missing", "analytics-http", "json", "rows", "quantity", "empty-page", "network"]) {
    t.mock.method(globalThis, "fetch", async url => {
      const auth = String(url).includes("login.microsoftonline.com");
      if (mode === "network") throw new Error(config.STORE_CLIENT_SECRET);
      if ((auth && mode === "token-http") || (!auth && mode === "analytics-http")) return new Response(config.STORE_CLIENT_SECRET, { status: 403 });
      if (auth) return Response.json(mode === "token-missing" ? {} : { access_token: "private-access-token" });
      if (mode === "json") return new Response("not-json " + config.STORE_CLIENT_SECRET);
      if (mode === "quantity") return Response.json({ Value: [row("2026-12-02", -1)] });
      if (mode === "empty-page") return Response.json({ Value: [], "@nextLink": "next" });
      return Response.json({ unexpected: config.STORE_CLIENT_SECRET });
    });
    const response = await x.call();
    assert.equal(response.status, 502, mode);
    assert.deepEqual(await response.json(), { configured: true, error: "Store analytics unavailable" });
  }
  assert.equal(x.entries.size, 0);
  assert.deepEqual(logs, []);
  upstream(t, () => ({ Value: [] }));
  assert.equal((await x.call()).status, 200);
});

test("cache failures still return fresh Store analytics", async t => {
  const x = await setup(t);
  t.mock.method(x.cache, "match", async () => { throw new Error("cache down"); });
  t.mock.method(x.cache, "put", async () => { throw new Error("cache down"); });
  upstream(t, () => ({ Value: [] }));
  const data = await (await x.call()).json();
  assert.equal(data.total, 0);
  assert.equal(data.last30, 0);
  assert.equal(data.daily.length, 30);
});
