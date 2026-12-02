import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { database } from "./database.mjs";
import worker from "../src/index.js";

const config = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
// Read the string assignments used by these config sections; Wrangler itself
// validates the complete TOML in test/run.sh. No duplicate env fixture to drift.
const assignments = text => Object.fromEntries(
  [...text.matchAll(/^(\w+)\s*=\s*"([^"\r\n]*)"\s*$/gm)].map(([, key, value]) => [key, value]),
);
const vars = assignments(config.split("[vars]")[1].split(/^\[/m)[0]);
const request = (path, body, ip = "192.0.2.100") => new Request("https://worker.example" + path, {
  method: body === undefined ? "GET" : "POST",
  headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

test("production rollout retains the desktop entrypoint and isolates mobile counters", () => {
  const root = assignments(config.split(/^\[/m)[0]);
  assert.equal(root.name, "quick-translate-stats");
  assert.equal(root.main, "src/index.js");
  assert.deepEqual(config.split("[[d1_databases]]").slice(1).map(section =>
    assignments(section.split(/^\[/m)[0])), [
    { binding: "DB", database_name: "quick-translate-stats", database_id: "87374570-04a7-4637-89c7-80f5255c3014" },
    { binding: "MOBILE_DB", database_name: "swipelate-mobile-beta", database_id: "eb845a8b-e49e-4045-afd9-849a13b76141" },
  ]);
  assert.equal(vars.MOBILE_API, "on");
  assert.equal(vars.MOBILE_POLISH, "off");
  assert.equal(vars.MOBILE_TRANSLATION_PROVIDER, "desktop-google");
  assert.equal(vars.MOBILE_TRANSLATION_DAILY_CHARS, "20000");
  assert.match(config, /name = "MOBILE_TRANSLATION_LIMITER"[\s\S]*?limit = 30\s+period = 60/);
});

test("production vars enable keyless translation with only mobile-beta.sql and enforce the global cap", async t => {
  const { sqlite, DB } = database("../mobile-beta.sql");
  t.after(() => sqlite.close());
  // Reapplying the documented migration must preserve existing counters.
  sqlite.exec("INSERT INTO mobile_translation_usage VALUES ('2000-01-01', 'total', 7)");
  sqlite.exec(readFileSync(new URL("../mobile-beta.sql", import.meta.url), "utf8"));
  assert.equal(sqlite.prepare("SELECT chars FROM mobile_translation_usage WHERE day = '2000-01-01'").get().chars, 7);
  const forbiddenDB = {
    prepare() { assert.fail("translation must not touch account/desktop DB"); },
    batch() { assert.fail("translation must not touch account/desktop DB"); },
  };
  const keys = [];
  const env = { ...vars, DB: forbiddenDB, MOBILE_DB: DB,
    MOBILE_TRANSLATION_LIMITER: { async limit({ key }) { keys.push(key); return { success: true }; } },
  };
  const upstream = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url.hostname, "clients5.google.com");
    assert.equal(init.headers["x-goog-api-key"], undefined);
    return Response.json([["Xin chào", "en"]]);
  });
  const languages = await worker.fetch(request("/v1/mobile/languages"), env);
  assert.equal(languages.status, 200);
  assert.ok((await languages.json()).languages.some(item => item.language === "vi"));
  assert.equal(upstream.mock.callCount(), 0);
  for (let index = 0; index < 4; index++) {
    const result = await worker.fetch(request("/v1/mobile/translate", {
      items: ["a".repeat(5000)], source: "en", target: "vi",
    }, `192.0.2.${index + 1}`), env);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).translations[0].text, "Xin chào");
  }
  const over = await worker.fetch(request("/v1/mobile/translate", {
    items: ["a"], source: "en", target: "vi",
  }, "192.0.2.99"), env);
  assert.equal(over.status, 429);
  assert.equal(upstream.mock.callCount(), 4);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(sqlite.prepare("SELECT chars FROM mobile_translation_usage WHERE day = ? AND bucket = 'total'").get(today).chars, 20000);
  assert.equal(sqlite.prepare("SELECT SUM(chars) AS n FROM mobile_translation_usage WHERE day = ? AND bucket != 'total'").get(today).n, 20000);
  assert.deepEqual(keys, ["192.0.2.100", "192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4", "192.0.2.99"]);
});

test("production polish stays off and rollback closes all mobile routes before dependencies", async t => {
  const forbidden = new Proxy({}, { get() { assert.fail("disabled route accessed a binding"); } });
  const upstream = t.mock.method(globalThis, "fetch", () => assert.fail("disabled route called upstream"));
  const env = { ...vars, DB: forbidden, MOBILE_DB: forbidden,
    MOBILE_TRANSLATION_LIMITER: forbidden, POLISH_LIMITER: forbidden,
  };
  for (const method of ["POST", "OPTIONS", "HEAD"]) {
    assert.equal((await worker.fetch(new Request("https://worker.example/v1/mobile/polish", { method }), env)).status, 404);
  }
  for (const path of ["languages", "translate", "polish"]) {
    for (const method of ["GET", "POST", "OPTIONS", "HEAD"]) {
      assert.equal((await worker.fetch(new Request(`https://worker.example/v1/mobile/${path}`, { method }),
        { ...env, MOBILE_API: "off" })).status, 404);
    }
  }
  assert.equal(upstream.mock.callCount(), 0);
});
