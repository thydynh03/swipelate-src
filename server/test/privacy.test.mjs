import assert from "node:assert/strict";
import { test } from "node:test";
import { database } from "./database.mjs";
import worker from "../src/index.js";
import { listPolishLogs } from "../src/admin.js";
import { cleanupPolishLogs, logDays } from "../src/retention.js";
import { sha256 } from "../src/util.js";

const DAY = 86400000;
const content = { text: "private user input", source: "private original context", previous: "private previous output" };
const output = "private AI output";
async function account(sqlite) {
  const token = "privacy-test-session-token";
  const now = Date.now();
  sqlite.prepare("INSERT INTO users(email, created_at) VALUES ('privacy@example.test', ?)").run(now);
  sqlite.prepare("INSERT INTO sessions VALUES (?, 1, '', ?, ?)").run(await sha256(token), now, now);
  return token;
}
function request(path, token) {
  return new Request(`https://local.test${path}`, { method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(content) });
}

test("desktop and mobile persist only metadata, including provider error paths", async t => {
  const { sqlite, DB } = database();
  const token = await account(sqlite);
  const logs = [];
  t.mock.method(console, "log", (...args) => logs.push(args.join(" ")));
  let fail = false;
  t.mock.method(globalThis, "fetch", async () => fail
    ? Response.json({ error: { message: Object.values(content).join(" ") + output } }, { status: 500 })
    : Response.json({ content: [{ type: "text", text: JSON.stringify({ text: output }) }], usage: { input_tokens: 13, output_tokens: 7 } }));
  const bound = [];
  const observedDB = { ...DB, prepare(sql) {
    const stmt = DB.prepare(sql);
    return { ...stmt, bind(...values) { bound.push(...values); return stmt.bind(...values); } };
  } };
  const mobileEnv = { DB: observedDB, ANTHROPIC_KEY: "test", MOBILE_API: "on", MOBILE_POLISH: "on" };
  for (const path of ["/polish", "/v1/mobile/polish"]) {
    const response = await worker.fetch(request(path, token), path.startsWith("/v1/mobile/") ? mobileEnv : { DB: observedDB, ANTHROPIC_KEY: "test" });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).text, output);
  }
  fail = true;
  for (const path of ["/polish", "/v1/mobile/polish"]) {
    assert.equal((await worker.fetch(request(path, token), path.startsWith("/v1/mobile/") ? mobileEnv : { DB: observedDB, ANTHROPIC_KEY: "test" })).status, 503);
  }
  const rows = sqlite.prepare("SELECT * FROM polish_logs").all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.input === "" && row.source === "" && row.output === "" && row.input_tokens === 13 && row.output_tokens === 7));
  assert.equal(sqlite.prepare("SELECT calls FROM usage").get().calls, 2);
  for (const secret of [...Object.values(content), output]) {
    assert.ok(!JSON.stringify(bound).includes(secret), "no user content in any D1 bindings");
    assert.ok(!logs.join(" ").includes(secret), "no provider-echoed content in logs");
  }
});

test("cleanup is deterministic, bounded, indexed and runs on the daily schedule only", async t => {
  const { sqlite, DB } = database();
  const now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  await account(sqlite);
  const insert = sqlite.prepare("INSERT INTO polish_logs(user_id, at, tone, lang, input, output) VALUES (1, ?, 'fix', 'en', 'legacy private content', 'legacy output')");
  for (let i = 0; i < 205; i++) insert.run(now - 3 * DAY - 1);
  insert.run(now - 3 * DAY); // Exactly on the boundary is still retained.
  insert.run(now);
  const env = { DB, LOG_DAYS: "3" };
  const count = () => sqlite.prepare("SELECT COUNT(*) AS n FROM polish_logs").get().n;
  assert.equal((await worker.fetch(request("/polish", "invalid"), env)).status, 401);
  assert.equal(count(), 207);
  await worker.scheduled({}, env);
  assert.equal(count(), 2);
  const plan = sqlite.prepare("EXPLAIN QUERY PLAN SELECT id FROM polish_logs WHERE at < ? ORDER BY at, id LIMIT 100").all(now);
  assert.match(JSON.stringify(plan), /polish_logs_at/);
  // Retained legacy rows are never returned or searched by their contents.
  const response = await listPolishLogs(new Request("https://local.test/admin/polish-logs"), env);
  const body = await response.json();
  assert.equal(body.logs.length, 2);
  assert.deepEqual(Object.keys(body.logs[0]).sort(), ["at", "email", "id", "input_tokens", "output_tokens"]);
  const search = await listPolishLogs(new Request("https://local.test/admin/polish-logs?q=legacy"), env);
  assert.equal((await search.json()).logs.length, 0);
  const email = await listPolishLogs(new Request("https://local.test/admin/polish-logs?q=privacy%40example.test"), env);
  assert.equal((await email.json()).logs.length, 2);
  for (const value of [undefined, "NaN", "Infinity", "-1", "0"]) assert.equal(logDays({ LOG_DAYS: value }), 7);
});

test("retention failures cannot affect requests or CORS preflight", async t => {
  t.mock.method(console, "log", () => {});
  const env = { DB: { prepare() { throw new Error("private database failure"); } } };
  await worker.scheduled({}, env);
  const response = await worker.fetch(new Request("https://local.test/", {method:"OPTIONS"}), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal((await worker.fetch(new Request("https://local.test/missing"), env)).status, 404);
});
test("retention removes more than the former 10000-row ceiling", async () => {
  const { sqlite, DB } = database();
  await account(sqlite);
  sqlite.exec("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<10001) INSERT INTO polish_logs(user_id,at,tone,lang,input,output) SELECT 1,1,'fix','en','','' FROM n");
  await cleanupPolishLogs({ DB });
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM polish_logs").get().n, 0);
});

 test("scheduled visitor cleanup runs without new pings", async () => {
  const { sqlite, DB } = database();
  sqlite.exec("INSERT INTO visitors(day,kind,id,at) VALUES ('old','app','old',1),('today','app','new',9999999999999)");
  await worker.scheduled({}, { DB });
  assert.deepEqual(sqlite.prepare("SELECT id FROM visitors").all().map(x => x.id), ["new"]);
});

test("mobile cleanup prunes old and empty buckets in the separate database", async () => {
  const primary = database(), mobile = database();
  mobile.sqlite.exec("INSERT INTO mobile_translation_usage VALUES ('2000-01-01','old',5),('9999-01-01','empty',0),('9999-01-01','active',5)");
  await worker.scheduled({}, { DB: primary.DB, MOBILE_DB: mobile.DB });
  assert.deepEqual(mobile.sqlite.prepare("SELECT bucket FROM mobile_translation_usage").all().map(x => x.bucket), ["active"]);
});
