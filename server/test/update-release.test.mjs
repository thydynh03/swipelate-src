import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";

// Node has no Worker Cache API; install a restorable test placeholder.
globalThis.caches ??= undefined;

const root = "https://api.github.com/repos/thydynh03/swipelate/releases";
const fixture = (tag = "v0.1.43") => ({
  tag_name: tag, name: "Release", body: "Notes", prerelease: tag.includes("-beta."), draft: false,
  html_url: "https://github.com/thydynh03/swipelate/releases/tag/" + tag,
  published_at: "2026-12-02T00:00:00Z", author: { login: "private metadata" },
  assets: [{ name: "SHA256SUMS.txt", browser_download_url: "https://github.com/download/sums", size: 123, uploader: "hidden" }],
});
const call = (query = "tag=latest", env = {}, method = "GET") => worker.fetch(new Request("https://worker.test/update/release?" + query, { method }), env);
function setup(t, answer = () => Response.json(fixture())) {
  const entries = new Map(), calls = [], puts = [];
  let now = 0;
  t.mock.property(globalThis, "caches", { default: {
    async match(key) {
      const entry = entries.get(key.url);
      return entry && now < entry.until ? entry.response.clone() : undefined;
    },
    async put(key, response) {
      puts.push(key);
      const ttl = Number(response.headers.get("cache-control").match(/max-age=(\d+)/)[1]);
      entries.set(key.url, { response: response.clone(), until: now + ttl });
    },
  } });
  t.mock.method(globalThis, "fetch", async (url, options) => { calls.push({ url, options }); return answer(url); });
  return { calls, puts, advance: seconds => { now += seconds; } };
}

test("public release uses server token, projects metadata and caches for five minutes", async t => {
  const { calls, puts, advance } = setup(t);
  const response = await call("tag=latest", { GITHUB_RELEASE_TOKEN: "server-only-token" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  const data = await response.json(), original = fixture();
  delete original.author; delete original.draft; delete original.assets[0].uploader;
  assert.deepEqual(data, original);
  assert.ok(!JSON.stringify(data).includes("server-only-token"));
  assert.equal(calls[0].url, root + "/latest");
  assert.equal(calls[0].options.headers.Authorization, "Bearer server-only-token");
  assert.ok(calls[0].options.headers["User-Agent"]);
  assert.equal(calls[0].options.redirect, "error");
  await call("ignored=cache-buster&tag=latest");
  assert.equal(calls.length, 1);
  assert.equal(puts[0].url, "https://worker.test/update/release?tag=latest");
  assert.equal([...puts[0].headers].length, 0);
  advance(299); await call(); assert.equal(calls.length, 1);
  advance(2); await call(); assert.equal(calls.length, 2);
});

test("exact stable and beta tags are isolated and work without a token", async t => {
  const { calls } = setup(t, url => Response.json(fixture(url.split("/").at(-1))));
  for (const tag of ["v0.1.42", "v0.1.44-beta.2"]) {
    const response = await call("tag=" + tag);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).tag_name, tag);
    assert.equal(calls.at(-1).url, root + "/tags/" + tag);
    assert.equal(calls.at(-1).options.headers.Authorization, undefined);
  }
  assert.equal(calls.length, 2);
});

test("invalid or ambiguous tags and other methods never reach GitHub", async t => {
  const { calls, puts } = setup(t);
  for (const query of ["", "tag=", "tag=stable", "tag=../latest", "tag=v01.2.3", "tag=v1.2.3-beta.01", "tag=v1.2.3%2Bbuild", "tag=latest&tag=v1.2.3", "tag=" + "v".repeat(101)]) {
    assert.equal((await call(query)).status, 400, query);
  }
  assert.equal((await call("tag=latest", {}, "POST")).status, 404);
  assert.equal(calls.length, 0); assert.equal(puts.length, 0);
});

for (const status of [404, 403, 429, 500]) test(`GitHub ${status} is sanitized and never cached`, async t => {
  const { puts, calls } = setup(t, () => new Response("upstream secret", { status }));
  const response = await call();
  assert.equal(response.status, status === 404 ? 404 : 502);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok(!(await response.text()).includes("upstream secret"));
  await call(); assert.equal(calls.length, 2); assert.equal(puts.length, 0);
});

for (const [name, answer, expected] of [
  ["network error", () => { throw Error("token must not leak"); }, 502],
  ["invalid JSON", () => new Response("invalid JSON"), 502],
  ["null", () => Response.json(null), 502],
  ["missing assets", () => Response.json({ ...fixture(), assets: null }), 502],
  ["tag mismatch", () => Response.json(fixture("v0.1.42")), 502],
  ["draft", () => Response.json({ ...fixture(), draft: true }), 404],
]) test(`${name} is never cached`, async t => {
  const { puts } = setup(t, answer);
  assert.equal((await call("tag=v0.1.43")).status, expected);
  assert.equal(puts.length, 0);
});

test("cache failure does not break a valid release response", async t => {
  setup(t);
  t.mock.method(globalThis.caches.default, "match", async () => { throw Error("cache down"); });
  t.mock.method(globalThis.caches.default, "put", async () => { throw Error("cache down"); });
  assert.equal((await call()).status, 200);
});
