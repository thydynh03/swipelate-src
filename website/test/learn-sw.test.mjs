import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");

test("every page uses the release cache version for shared CSS and i18n", () => {
  const version = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
  for (const page of readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".html"))) {
    if (!page.startsWith("google")) {
      assert.match(read(page), /assets\/site\.css\?v=/, page);
      assert.match(read(page), /assets\/theme-i18n\.js\?v=/, page);
    }
    for (const match of read(page).matchAll(/assets\/(?:site\.css|theme-i18n\.js)\?v=([^"']+)/g)) {
      assert.equal(match[1], version, page);
    }
  }
});

test("learn service worker precaches exact versioned HTML assets and purges stale caches", async () => {
  const swSource = read("learn-sw.js");
  const cacheMatch = swSource.match(/const\s+CACHE\s*=\s*["']([^"']+)["']/);
  assert.ok(cacheMatch, "learn-sw.js must declare CACHE");
  const expectedCache = cacheMatch[1];
  assert.match(expectedCache, /^qt-learn-v\d+$/, "CACHE must use versioned qt-learn-vN format");

  const handlers = {};
  const stored = new Map();
  const deleted = [];
  let cacheName;
  const caches = {
    open: async (name) => {
      cacheName = name;
      return {
        addAll: async (files) => {
          for (const file of files) {
            assert.ok(existsSync(new URL(file.split("?")[0], root)), `missing file: ${file}`);
            stored.set(new URL(file, "https://example.com/").href, { file });
          }
        },
      };
    },
    keys: async () => ["qt-learn-v1", "qt-learn-v2", expectedCache, "unrelated"],
    delete: async (name) => deleted.push(name),
    match: async (request, options) => {
      for (const [key, value] of stored) {
        if (options?.ignoreSearch ? key.split("?")[0] === request.url.split("?")[0] : key === request.url) {
          return value;
        }
      }
      return undefined;
    },
  };

  vm.runInNewContext(swSource, {
    self: {
      addEventListener: (n, fn) => {
        handlers[n] = fn;
      },
      skipWaiting() {},
      clients: { claim() {} },
    },
    caches,
    URL,
    location: { origin: "https://example.com" },
    fetch: async () => {
      throw new Error("offline");
    },
  });

  let pending;
  handlers.install({ waitUntil: (p) => (pending = p) });
  await pending;
  assert.equal(cacheName, expectedCache);

  handlers.activate({ waitUntil: (p) => (pending = p) });
  await pending;
  assert.ok(!deleted.includes(expectedCache), "must keep current cache");
  assert.ok(!deleted.includes("unrelated"), "must keep unrelated caches");
  assert.ok(deleted.includes("qt-learn-v1"), "must delete qt-learn-v1");
  assert.ok(deleted.includes("qt-learn-v2"), "must delete qt-learn-v2");

  // Every asset referenced in learn.html must be precached with its EXACT query version string!
  const assets = [...read("learn.html").matchAll(/(?:src|href)="(assets\/[^"?]+(?:\?[^" ]+)?)"/g)].map((m) => m[1]);
  assert.ok(assets.some((a) => a.startsWith("assets/theme-i18n.js?v=")));
  assert.ok(assets.some((a) => a.startsWith("assets/learn.js?v=")));
  assert.ok(assets.some((a) => a.startsWith("assets/learn.css?v=")));
  for (const asset of assets) {
    const exactUrl = new URL(asset, "https://example.com/").href;
    assert.ok(stored.has(exactUrl), `learn-sw.js FILES must precache exact versioned asset: ${asset}`);
    pending = undefined;
    handlers.fetch({
      request: { method: "GET", url: exactUrl },
      respondWith: (p) => (pending = p),
    });
    assert.ok(pending, asset);
    assert.ok(await pending, asset);
  }
});
