import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../src/index.js";
import beta from "../src/mobile-beta.js";
import { sha256 } from "../src/util.js";

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const prepare = (sql, args = []) => {
    // SQLite's Node API treats numbered placeholders as named bindings.
    const numbers = [...new Set(sql.match(/\?\d+/g) ?? [])];
    const params = numbers.length ? [Object.fromEntries(numbers.map(name => [name, args[Number(name.slice(1)) - 1]]))] : args;
    const stmt = sqlite.prepare(sql);
    return {
      bind: (...values) => prepare(sql, values),
      first: async () => stmt.get(...params),
      all: async () => ({ results: stmt.all(...params) }),
      run: async () => ({ meta: stmt.run(...params) }),
    };
  };
  return { sqlite, DB: { prepare, batch: statements => Promise.all(statements.map(async stmt => {
    try { return { results: (await stmt.all()).results }; }
    catch { return stmt.run(); }
  })) } };
}

const request = (path, body, token) => new Request("https://worker.example" + path, {
  method: "POST",
  headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.4",
    ...(token ? { Authorization: "Bearer " + token } : {}) },
  body: JSON.stringify(body),
});

test("mobile translation groups by direction, respects daily cap and stores only counts", async t => {
  const { sqlite, DB } = database();
  const production = database();
  const env = { DB: production.DB, MOBILE_DB: DB, GOOGLE_TRANSLATION_KEY: "test-key", MOBILE_TRANSLATION_DAILY_CHARS: "40" };
  const fetchMock = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers["x-goog-api-key"], "test-key");
    const input = JSON.parse(init.body);
    if (url.pathname.endsWith("/detect")) {
      return Response.json({ data: { detections: input.q.map(text => [{ language: text === "Xin chào" ? "vi" : "en" }]) } });
    }
    assert.equal(input.format, "text");
    return Response.json({ data: { translations: input.q.map(() => ({ translatedText: input.target === "en" ? "Hello" : "Xin chào" })) } });
  });
  const path = "/v1/mobile/translate";
  const body = { items: ["Hi", "Xin chào", "Hello"] };
  const first = await beta.fetch(request(path, body), env);
  assert.equal(first.status, 200);
  assert.deepEqual((await first.json()).translations, [
    {text:"Xin chào", source:"en", target:"vi"},
    {text:"Hello", source:"vi", target:"en"},
    {text:"Xin chào", source:"en", target:"vi"},
  ]);
  assert.equal(fetchMock.mock.callCount(), 3);
  const second = await worker.fetch(request(path, body), env);
  assert.equal(second.status, 429);
  assert.equal(fetchMock.mock.callCount(), 3);
  assert.deepEqual(sqlite.prepare("SELECT chars FROM mobile_translation_usage WHERE bucket = 'total'").get().chars, 30);
  assert.equal((await beta.fetch(request(path, { items: ["  "] }), env)).status, 400);
  assert.equal(production.sqlite.prepare("SELECT COUNT(*) AS count FROM mobile_translation_usage").get().count, 0);
  assert.equal((await beta.fetch(new Request("https://worker.example/admin/overview"), env)).status, 404);
});

test("mobile Trau chuốt uses existing Pro session and meters usage without saving body", async t => {
  const { sqlite, DB } = database();
  const now = Date.now();
  const token = "a".repeat(43);
  sqlite.prepare("INSERT INTO users(email, plan, pro_until, created_at) VALUES (?, ?, ?, ?)")
    .run("shop@example.test", "pro", now + 86400000, now);
  sqlite.prepare("INSERT INTO sessions(token_hash, user_id, device, created_at, last_seen) VALUES (?, 1, ?, ?, ?)")
    .run(await sha256(token), "iPhone", now, now);
  t.mock.method(globalThis, "fetch", async () => Response.json({
    content: [{ type: "text", text: '{"text":"Your order #197 ships on December 3.","warning":""}' }],
    usage: { input_tokens: 19, output_tokens: 11 },
  }));
  const env = { DB, ANTHROPIC_KEY: "test" };
  const response = await worker.fetch(request("/v1/mobile/polish",
    { text: "Đơn #197 gửi ngày 3/12.", tone: "polite", lang: "en" }, token), env);
  assert.equal(response.status, 200);
  assert.match((await response.json()).text, /#197.*December 3/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM polish_logs").get().count, 0);
  assert.ok(sqlite.prepare("SELECT COUNT(*) AS count FROM usage").get().count > 0);
  const desktop = await worker.fetch(request("/polish", { text: "Hello" }, token), env);
  assert.equal(desktop.status, 200);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM polish_logs").get().count, 1);
});


test("keyless beta uses the desktop fallback and keeps automatic directions", async t => {
  const { DB } = database();
  const env = { DB, MOBILE_TRANSLATION_PROVIDER: "desktop-google", MOBILE_TRANSLATION_DAILY_CHARS: "200" };
  const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url.hostname, "clients5.google.com");
    const text = init.body.get("q");
    const source = url.searchParams.get("sl");
    const target = url.searchParams.get("tl");
    assert.equal(init.headers["x-goog-api-key"], undefined);
    if (text === "Hello") return Response.json([["Xin chào", "en"]]);
    if (source === "auto") return Response.json([["Xin chào", "vi"]]);
    assert.equal(target, "en");
    return Response.json(["Hello"]);
  });
  const path = "/v1/mobile/translate";
  const url = "https://worker.example/v1/mobile/languages";
  const languages = await beta.fetch(new Request(url), env);
  assert.equal(languages.status, 200);
  assert.ok((await languages.json()).languages.some(entry => entry.language === "vi"));
  const result = await beta.fetch(request(path, { items: ["Hello", "Xin chào"] }), env);
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).translations, [
    {text: "Xin chào", source: "en", target: "vi"},
    {text: "Hello", source: "vi", target: "en"},
  ]);
  assert.equal(mock.mock.callCount(), 3);
});
