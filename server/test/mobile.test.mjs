import assert from "node:assert/strict";
import { database } from "./database.mjs";
import { test } from "node:test";
import worker from "../src/index.js";
import beta from "../src/mobile-beta.js";
import { sha256 } from "../src/util.js";


const request = (path, body, token, ip = "192.0.2.4") => new Request("https://worker.example" + path, {
  method: "POST",
  headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip,
    ...(token ? { Authorization: "Bearer " + token } : {}) },
  body: JSON.stringify(body),
});

test("mobile translation groups by direction, respects daily cap and stores only counts", async t => {
  const { sqlite, DB } = database();
  const production = database();
  const env = { DB: production.DB, MOBILE_DB: DB, GOOGLE_TRANSLATION_KEY: "test-key",
    MOBILE_TRANSLATION_DAILY_CHARS: "40", MOBILE_TRANSLATION_PER_NETWORK_CHARS: "30", MOBILE_API: "on" };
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
  assert.equal((await second.json()).code, "mobile_network_quota");
  assert.equal(fetchMock.mock.callCount(), 3);

  const otherNetwork = "192.0.2.5";
  const globalLimit = await worker.fetch(request(path, body, undefined, otherNetwork), env);
  assert.equal(globalLimit.status, 429);
  assert.equal((await globalLimit.json()).code, "mobile_global_quota");
  assert.equal(fetchMock.mock.callCount(), 3);
  const smaller = await worker.fetch(request(path, { items: ["Hello"] }, undefined, otherNetwork), env);
  assert.equal(smaller.status, 200);
  assert.equal(sqlite.prepare("SELECT chars FROM mobile_translation_usage WHERE bucket = 'total'").get().chars, 40);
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
  const env = { DB, ANTHROPIC_KEY: "test", MOBILE_API: "on", MOBILE_POLISH: "on" };
  const response = await worker.fetch(request("/v1/mobile/polish",
    { text: "Đơn #197 gửi ngày 3/12.", tone: "polite", lang: "en" }, token), env);
  assert.equal(response.status, 200);
  assert.match((await response.json()).text, /#197.*December 3/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM polish_logs").get().count, 1);
  assert.ok(sqlite.prepare("SELECT COUNT(*) AS count FROM usage").get().count > 0);
  const desktop = await worker.fetch(request("/polish", { text: "Hello" }, token), env);
  assert.equal(desktop.status, 200);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM polish_logs").get().count, 2);
  assert.ok(sqlite.prepare("SELECT * FROM polish_logs").all().every(row =>
    row.input === "" && row.source === "" && row.output === "" && row.tone === "" && row.lang === ""));
});


test("keyless beta uses the desktop fallback and keeps automatic directions", async t => {
  const { DB } = database();
  const env = { DB, MOBILE_TRANSLATION_PROVIDER: "desktop-google", MOBILE_TRANSLATION_DAILY_CHARS: "200", MOBILE_API: "on" };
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

test("MOBILE_API is off by default across methods and path variants without touching D1 or AI", async t => {
  let dbTouches = 0;
  let limiterTouches = 0;
  const untouchedDB = {
    prepare() { dbTouches++; throw new Error("D1 must not be touched when mobile switch is off"); },
    batch() { dbTouches++; throw new Error("D1 batch must not be touched when mobile switch is off"); },
  };
  const untouchedLimiter = {
    limit() { limiterTouches++; throw new Error("Limiter must not be touched when mobile switch is off"); },
  };
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("AI/Translation fetch must not be called when mobile switch is off");
  });

  const baseEnv = {
    DB: untouchedDB,
    MOBILE_DB: untouchedDB,
    MOBILE_TRANSLATION_LIMITER: untouchedLimiter,
    POLISH_LIMITER: untouchedLimiter,
    ANTHROPIC_KEY: "test-key",
    GOOGLE_TRANSLATION_KEY: "test-key",
    MOBILE_TRANSLATION_DAILY_CHARS: "5000",
  };

  const unknownRes = await worker.fetch(new Request("https://worker.example/definitely-unknown"), baseEnv);
  const unknownStatus = unknownRes.status;
  const unknownBody = await unknownRes.text();
  const unknownType = unknownRes.headers.get("content-type");
  assert.equal(unknownStatus, 404);

  const offValues = [undefined, "", "off", "0", "false", "1", "true", "ON"];
  const methods = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];
  const paths = [
    "/v1/mobile",
    "/v1/mobile/",
    "/v1/mobile/languages",
    "/v1/mobile/languages/",
    "/v1/mobile/translate",
    "/v1/mobile/translate/",
    "/v1/mobile/polish",
    "/v1/mobile/polish/",
    "/V1/Mobile/Translate",
    "/v1/MOBILE/POLISH/",
    "/v1/mobile%2ftranslate",
    "/v1/mobile%2Fpolish",
    "/v1/mobile/%70olish",
    "/v1/%6dobile/languages",
    "/v1/mobile%252fpolish",
    "/v1/mobile%5cpolish",
    "/v1/./mobile//translate/",
    "/v1/mobile/x/../polish",
  ];

  for (const val of offValues) {
    const env = val === undefined ? { ...baseEnv } : { ...baseEnv, MOBILE_API: val };
    for (const path of paths) {
      for (const method of methods) {
        const hasBody = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
        const res = await worker.fetch(new Request("https://worker.example" + path, {
          method,
          headers: { Authorization: "Bearer " + "a".repeat(43), "Content-Type": "application/json" },
          ...(hasBody ? { body: JSON.stringify({ items: ["Hi"], text: "Hi" }) } : {}),
        }), env);
        assert.equal(res.status, unknownStatus, `${method} ${path} with MOBILE_API=${String(val)}`);
        assert.equal(await res.text(), unknownBody);
        assert.equal(res.headers.get("content-type"), unknownType);
      }
    }
    // Mobile beta entrypoint also gates /v1/mobile/* via index.js when MOBILE_API is off.
    for (const path of ["/v1/mobile/languages", "/v1/mobile/translate", "/v1/mobile/polish"]) {
      for (const method of ["GET", "POST", "HEAD", "OPTIONS"]) {
        const res = await beta.fetch(new Request("https://worker.example" + path, { method }), env);
        assert.equal(res.status, 404, `beta ${method} ${path} with MOBILE_API=${String(val)}`);
      }
    }
  }

  // Even with MOBILE_POLISH="on", MOBILE_API off keeps /v1/mobile/polish off.
  const polishOnlyEnv = { ...baseEnv, MOBILE_API: "off", MOBILE_POLISH: "on" };
  for (const method of ["POST", "OPTIONS", "HEAD"]) {
    const res = await worker.fetch(new Request("https://worker.example/v1/mobile/polish", { method }), polishOnlyEnv);
    assert.equal(res.status, 404);
  }

  assert.equal(dbTouches, 0);
  assert.equal(limiterTouches, 0);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("MOBILE_POLISH defaults off while MOBILE_API is on and gates variants without touching D1 or AI", async t => {
  const { sqlite, DB } = database();
  const now = Date.now();
  const token = "b".repeat(43);
  sqlite.prepare("INSERT INTO users(email, plan, pro_until, created_at) VALUES (?, ?, ?, ?)")
    .run("mobile-switch@example.test", "pro", now + 86400000, now);
  sqlite.prepare("INSERT INTO sessions(token_hash, user_id, device, created_at, last_seen) VALUES (?, 1, ?, ?, ?)")
    .run(await sha256(token), "Phone", now, now);

  let polishDbTouches = 0;
  let polishFetchCalls = 0;
  const guardedDB = {
    ...DB,
    prepare(sql) {
      if (sql.includes("sessions") || sql.includes("polish_logs") || sql.includes("usage") || sql.includes("features")) {
        polishDbTouches++;
      }
      return DB.prepare(sql);
    },
  };
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).includes("anthropic")) {
      polishFetchCalls++;
      return Response.json({
        content: [{ type: "text", text: '{"text":"Polished.","warning":""}' }],
        usage: { input_tokens: 5, output_tokens: 5 },
      });
    }
    return Response.json([["Xin chào", "en"]]);
  });

  const apiOnlyEnv = {
    DB: guardedDB,
    ANTHROPIC_KEY: "test-key",
    MOBILE_API: "on",
    MOBILE_TRANSLATION_PROVIDER: "desktop-google",
    MOBILE_TRANSLATION_DAILY_CHARS: "200",
  };

  // Translation & languages work with MOBILE_API="on", including OPTIONS preflight.
  assert.equal((await worker.fetch(new Request("https://worker.example/v1/mobile/languages"), apiOnlyEnv)).status, 200);
  assert.equal((await worker.fetch(new Request("https://worker.example/v1/mobile/translate", { method: "OPTIONS" }), apiOnlyEnv)).status, 200);
  assert.equal((await worker.fetch(request("/v1/mobile/translate", { items: ["Hello"] }), apiOnlyEnv)).status, 200);

  polishDbTouches = 0;
  polishFetchCalls = 0;

  // /v1/mobile/polish and its variants remain 404 while MOBILE_POLISH is off, touching neither DB nor AI.
  const polishVariants = [
    "/v1/mobile/polish",
    "/v1/mobile/polish/",
    "/V1/Mobile/Polish",
    "/v1/mobile%2fpolish",
    "/v1/mobile/%70olish",
    "/v1/mobile%252fpolish",
    "/v1/./mobile//polish/",
  ];
  for (const polishFlag of [undefined, "off", "1", "ON"]) {
    const env = polishFlag === undefined ? apiOnlyEnv : { ...apiOnlyEnv, MOBILE_POLISH: polishFlag };
    for (const path of polishVariants) {
      for (const method of ["POST", "OPTIONS", "HEAD"]) {
        const res = await worker.fetch(new Request("https://worker.example" + path, {
          method,
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          ...(method === "POST" ? { body: JSON.stringify({ text: "Hello", tone: "fix" }) } : {}),
        }), env);
        assert.equal(res.status, 404, `${method} ${path} with MOBILE_POLISH=${String(polishFlag)}`);
      }
    }
  }
  assert.equal(polishDbTouches, 0);
  assert.equal(polishFetchCalls, 0);

  // Turning both switches "on" enables /v1/mobile/polish and its CORS preflight.
  const bothOnEnv = { ...apiOnlyEnv, MOBILE_POLISH: "on" };
  assert.equal((await worker.fetch(new Request("https://worker.example/v1/mobile/polish", { method: "OPTIONS" }), bothOnEnv)).status, 200);
  const ok = await worker.fetch(request("/v1/mobile/polish", { text: "Hello", tone: "fix" }, token), bothOnEnv);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).text, "Polished.");
  assert.equal(polishFetchCalls, 1);
});

for (const mobileApi of ["off", "on"]) {
test(`desktop, web, shared, and admin routes are unaffected with MOBILE_API=${mobileApi}`, async t => {
  const { sqlite, DB } = database();
  const now = Date.now();
  const token = "c".repeat(43);
  sqlite.prepare("INSERT INTO users(email, plan, pro_until, created_at) VALUES (?, ?, ?, ?)")
    .run("desktop@example.test", "pro", now + 86400000, now);
  sqlite.prepare("INSERT INTO sessions(token_hash, user_id, device, created_at, last_seen) VALUES (?, 1, ?, ?, ?)")
    .run(await sha256(token), "Windows", now, now);

  t.mock.method(globalThis, "fetch", async () => Response.json({
    content: [{ type: "text", text: '{"text":"Desktop ok.","warning":""}' }],
    usage: { input_tokens: 4, output_tokens: 4 },
  }));

  const env = { DB, ANTHROPIC_KEY: "test", MAIL_PROVIDER: "log", MOBILE_API: mobileApi, MOBILE_POLISH: "off",
    MOBILE_DB: { prepare() { assert.fail("desktop route touched MOBILE_DB"); }, batch() { assert.fail("desktop route touched MOBILE_DB"); } },
  };

  assert.equal((await worker.fetch(new Request("https://worker.example/polish", { method: "OPTIONS" }), env)).status, 200);
  const desktopPolish = await worker.fetch(request("/polish", { text: "Hello" }, token), env);
  assert.equal(desktopPolish.status, 200);
  assert.equal((await desktopPolish.json()).text, "Desktop ok.");

  assert.equal((await worker.fetch(new Request("https://worker.example/features"), env)).status, 200);
  assert.equal((await worker.fetch(new Request("https://worker.example/me", { headers: { Authorization: "Bearer " + token } }), env)).status, 200);
  assert.equal((await beta.fetch(new Request("https://worker.example/me", { headers: { Authorization: "Bearer " + token } }), env)).status, 200);
  assert.equal((await worker.fetch(new Request("https://worker.example/admin/overview"), env)).status, 401);
  assert.equal((await worker.fetch(new Request("https://worker.example/unknown-route", { method: "OPTIONS" }), env)).status, 200);
  assert.equal((await worker.fetch(new Request("https://worker.example/unknown-route"), env)).status, 404);
});
}
