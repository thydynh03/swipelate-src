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
  assert.equal(calls[0].options.redirect, "manual");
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

test("production latest URL routes without a token and returns stable despite newer prereleases", async t => {
  const { calls } = setup(t, url => {
    if (url === root + "/latest") return Response.json(fixture("v0.1.42"));
    assert.equal(url, root + "/tags/v0.1.43");
    return Response.json({ ...fixture("v0.1.43"), prerelease: true });
  });
  for (const [query, tag, prerelease] of [
    ["tag=latest", "v0.1.42", false],
    ["tag=v0.1.43", "v0.1.43", true],
    ["ignored=1&tag=%6Catest", "v0.1.42", false],
  ]) {
    const response = await worker.fetch(new Request(
      "https://quick-translate-stats.request-desk.workers.dev/update/release?" + query,
    ), {});
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.tag_name, tag);
    assert.equal(data.prerelease, prerelease);
  }
  assert.equal(calls.length, 2);
  for (const { options } of calls) {
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.headers["User-Agent"], "Swipelate-updater");
    assert.equal(options.headers.Accept, "application/vnd.github+json");
    assert.equal(options.headers["X-GitHub-Api-Version"], "2022-11-28");
  }
});

test("invalid or ambiguous tags and other methods never reach GitHub", async t => {
  const { calls, puts } = setup(t);
  for (const query of ["", "tag=", "tag=stable", "tag=../latest", "tag=v01.2.3", "tag=v1.2.3-beta.01", "tag=v1.2.3%2Bbuild", "tag=latest&tag=v1.2.3", "tag=" + "v".repeat(101)]) {
    assert.equal((await call(query)).status, 400, query);
  }
  assert.equal((await call("tag=latest", {}, "POST")).status, 404);
  assert.equal(calls.length, 0); assert.equal(puts.length, 0);
});

for (const status of [401, 403, 429, 500]) test(`GitHub ${status} is logged, sanitized and never cached`, async t => {
  const { puts, calls } = setup(t, () => new Response("upstream secret", { status }));
  const log = t.mock.method(console, "log", () => {});
  const response = await call();
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok(!(await response.text()).includes("upstream secret"));
  await call(); assert.equal(calls.length, 2); assert.equal(puts.length, 0);
  assert.deepEqual(log.mock.calls.map(c => c.arguments), Array(2).fill(["GitHub release HTTP error:", status]));
});

test("GitHub 404 is logged and negatively cached by tag for five minutes", async t => {
  let published = false;
  const { puts, calls, advance } = setup(t, () => published
    ? Response.json(fixture("v9.9.9"))
    : new Response("upstream secret", { status: 404 }));
  const log = t.mock.method(console, "log", () => {});
  for (const query of ["tag=v9.9.9", "ignored=cache-buster&tag=v9.9.9"]) {
    const response = await call(query);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "public, max-age=300");
    assert.deepEqual(await response.json(), { error: "Release not found" });
  }
  assert.equal(calls.length, 1); assert.equal(puts.length, 1);
  assert.deepEqual(log.mock.calls[0].arguments, ["GitHub release HTTP error:", 404]);
  await call("tag=v9.9.8");
  assert.equal(calls.length, 2);
  published = true;
  advance(299);
  assert.equal((await call("tag=v9.9.9")).status, 404);
  assert.equal(calls.length, 2);
  advance(1);
  assert.equal((await call("tag=v9.9.9")).status, 200);
  assert.equal(calls.length, 3);
});

test("latest GitHub 404 stays distinct from a router miss", async t => {
  setup(t, () => new Response(null, { status: 404 }));
  const response = await call();
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Release not found" });
  const missing = await worker.fetch(new Request("https://worker.test/no-such-route"), {});
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "not found" });
});

test("drafts are negatively cached without exposing private metadata", async t => {
  const { calls, puts } = setup(t, () => Response.json({ ...fixture(), draft: true, body: "private notes" }));
  for (let i = 0; i < 2; i++) {
    const response = await call("tag=v0.1.43");
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "Release not found" });
  }
  assert.equal(calls.length, 1); assert.equal(puts.length, 1);
});

for (const [name, answer, expected] of [
  ["network error", () => { throw Error("token must not leak"); }, 502],
  ["invalid JSON", () => new Response("invalid JSON"), 502],
  ["null", () => Response.json(null), 502],
  ["missing assets", () => Response.json({ ...fixture(), assets: null }), 502],
  ["tag mismatch", () => Response.json(fixture("v0.1.42")), 502],
  ["latest prerelease", () => Response.json({ ...fixture(), prerelease: true }), 502],
]) test(`${name} is never cached`, async t => {
  const { puts } = setup(t, answer);
  assert.equal((await call(name === "latest prerelease" ? "tag=latest" : "tag=v0.1.43")).status, expected);
  assert.equal(puts.length, 0);
});

test("cache failure does not break a valid release response", async t => {
  setup(t);
  t.mock.method(globalThis.caches.default, "match", async () => { throw Error("cache down"); });
  t.mock.method(globalThis.caches.default, "put", async () => { throw Error("cache down"); });
  assert.equal((await call()).status, 200);
});
