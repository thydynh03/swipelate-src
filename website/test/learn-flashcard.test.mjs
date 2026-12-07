import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const WEB = dirname(dirname(fileURLToPath(import.meta.url)));
const ROOT = dirname(WEB);
const VECTORS = JSON.parse(readFileSync(join(ROOT, "shared", "flashcard-vectors.json"), "utf8"));
const LEARN_HTML = readFileSync(join(WEB, "learn.html"), "utf8");
const LEARN_JS = readFileSync(join(WEB, "assets", "learn.js"), "utf8");

function bootLearn({ hash = "", fetchImpl = null, preStorage = {} } = {}) {
  const dom = new JSDOM(LEARN_HTML, {
    url: `https://swipelate.com/learn.html${hash}`,
    runScripts: "outside-only",
  });
  const { window } = dom;
  for (const [k, v] of Object.entries(preStorage)) {
    window.localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  window.QT_STATS_URL = "https://api.test";
  window.Blob = Blob;
  window.Response = Response;
  window.DecompressionStream = DecompressionStream;
  window.CompressionStream = CompressionStream;
  if (fetchImpl) window.fetch = fetchImpl;
  window.confirm = () => true;
  window.eval(LEARN_JS);
  return dom;
}

async function packRows(rows) {
  const stream = new Blob([JSON.stringify([1, rows])]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

test("learn.js SM-2, card keys, and merge rules match shared/flashcard-vectors.json", () => {
  const dom = bootLearn();
  const api = dom.window.__SwipelateLearn;
  assert.ok(api, "learn.js exposes __SwipelateLearn");

  for (const v of VECTORS.keys) {
    assert.equal(api.keyOf({ front: v.front, to: v.to }), v.expected);
  }
  for (const v of VECTORS.sm2) {
    assert.deepEqual(JSON.parse(JSON.stringify(api.next(v.srs, v.grade, v.now))), v.expected, v.name);
  }
  for (const v of VECTORS.merge) {
    const merged = JSON.parse(JSON.stringify(api.mergeCard(v.local, v.remote)));
    assert.equal(merged.key, v.expected.key, v.name);
    assert.equal(merged.back, v.expected.back, v.name);
    assert.equal(merged.detail, v.expected.detail, v.name);
    assert.equal(merged.created_at, v.expected.created_at, v.name);
    assert.equal(merged.updated_at, v.expected.updated_at, v.name);
    assert.equal(merged.deleted_at, v.expected.deleted_at, v.name);
    assert.deepEqual(merged.srs, v.expected.srs, v.name);
  }

  // Fisher-Yates shuffle preserves elements and does not mutate original array
  const src = [1, 2, 3, 4, 5, 6, 7, 8];
  const out = api.shuffle(src);
  assert.deepEqual(src, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual([...out].sort((a, b) => a - b), src);

  dom.window.close();
});

test("learn.html keeps #import keyboard-focusable (.sr-only, not hidden) and paginates >300 cards", () => {
  const dom = bootLearn();
  const doc = dom.window.document;
  const input = doc.getElementById("import");
  assert.ok(input);
  assert.equal(input.hidden, false, "#import must NOT use hidden attribute");
  assert.ok(input.classList.contains("sr-only"), "#import must use .sr-only class for Tab focus");

  const api = dom.window.__SwipelateLearn;
  const rows = Array.from({ length: 350 }, (_, i) => [`word-${i}`, `nghia-${i}`, "", "en", "vi"]);
  api.merge(rows);
  api.home();

  assert.equal(doc.querySelectorAll("#list li").length, 60, "initial page renders 60 cards");
  const moreBtn = doc.getElementById("list-more");
  assert.equal(doc.getElementById("list-more-wrap").hidden, false);

  // Click Load more until all 350 cards are displayed (no 300-card truncation!)
  for (let i = 0; i < 6; i++) {
    if (!doc.getElementById("list-more-wrap").hidden) moreBtn.click();
  }
  assert.equal(doc.querySelectorAll("#list li").length, 350, "all 350 cards reachable via pagination");
  assert.equal(doc.getElementById("list-more-wrap").hidden, true);

  dom.window.close();
});

test("corrupted #d= hash is preserved on error while valid #d= clears hash after unpack", async () => {
  const waitUntil = async (fn, timeoutMs = 2000) => {
    const start = Date.now();
    while (!fn() && Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 15));
    }
  };

  const badDom = bootLearn({ hash: "#d=not_valid_deflate_payload" });
  await waitUntil(() => badDom.window.document.getElementById("toast").hidden === false);
  assert.equal(badDom.window.location.hash, "#d=not_valid_deflate_payload", "corrupted hash must not be wiped");
  assert.equal(badDom.window.document.getElementById("toast").hidden, false);
  badDom.window.close();

  const packed = await packRows([["hello", "xin chào", "", "en", "vi"]]);
  const goodDom = bootLearn({ hash: `#d=${packed}` });
  await waitUntil(() => goodDom.window.location.hash === "" && goodDom.window.document.getElementById("s-total").textContent === "1");
  assert.equal(goodDom.window.location.hash, "", "valid hash cleared after successful unpack");
  assert.equal(goodDom.window.document.getElementById("s-total").textContent, "1");
  goodDom.window.close();
});

test("2-way sync with /v1/vocab/sync merges remote cards & stats and renders 30-day SVG chart", async () => {
  const requests = [];
  const todayStr = new Date().toLocaleDateString("sv");
  const prevDay = new Date(Date.parse(`${todayStr}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);

  const dom = bootLearn({
    preStorage: {
      "qt-sync-auth": { token: "tok-web-sync-session-00000000000000", email: "user@example.test" },
    },
    fetchImpl: async (url, init) => {
      requests.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          server_time: Date.now(),
          accepted: 1,
          has_more: false,
          cards: [
            {
              key: "vi|mastered",
              front: "mastered",
              back: "đã thuộc",
              detail: "",
              from: "en",
              to: "vi",
              created_at: 1700000000000,
              updated_at: Date.now(),
              deleted_at: null,
              srs: { algo: "sm2", reps: 6, ivl: 25, ease: 2.6, due: Date.now() + 864000000, lapses: 0, last_reviewed_at: Date.now() },
            },
          ],
          stats: [
            { day: prevDay, reviewed: 6, correct: 5, new_learned: 2 },
            { day: todayStr, reviewed: 4, correct: 4, new_learned: 1 },
          ],
        }),
      };
    },
  });

  const api = dom.window.__SwipelateLearn;
  api.merge([["local", "cục bộ", "", "en", "vi"]]);
  const res = await api.syncNow();
  assert.ok(res);
  assert.equal(res.pulled, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.test/v1/vocab/sync");
  assert.equal(requests[0].body.cards.length, 1);

  const doc = dom.window.document;
  assert.equal(doc.getElementById("s-total").textContent, "2");
  assert.equal(doc.querySelectorAll("#stats-chart rect").length, 30, "30-day SVG chart renders 30 bars");
  assert.equal(doc.getElementById("st-today").textContent, "4");
  assert.match(doc.getElementById("st-retention").textContent, /90%/);
  assert.equal(doc.getElementById("st-mastered").textContent, "0 / 1");

  // Midnight boundary: next day before studying still carries over the 2-day streak!
  const tomorrow = new Date(Date.parse(`${todayStr}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const nextMorning = api.computeStats30d(tomorrow);
  assert.equal(nextMorning.streak_current, 2);

  dom.window.close();
});

const account = (name) => ({ token: `token-for-${name}-000000000000000000`, email: `${name}@example.test` });
const response = (data = {}) => ({ ok: true, status: 200, json: async () => ({ server_now: 1000, cards: [], stats: [], has_more: false, ...data }) });
function changeAccount(window, auth) {
  if (auth) window.localStorage.setItem("qt-sync-auth", JSON.stringify(auth));
  else window.localStorage.removeItem("qt-sync-auth");
  window.dispatchEvent(new window.StorageEvent("storage", { key: "qt-sync-auth" }));
}

test("account decks isolate cards, tombstones, stats and checkpoints across A/logout/B/A", async () => {
  const requests = [];
  const dom = bootLearn({ preStorage: { "qt-sync-auth": account("a") }, fetchImpl: async (url, init) => {
    if (url.endsWith("/sync")) requests.push(JSON.parse(init.body));
    return response();
  } });
  const { window } = dom;
  const api = window.__SwipelateLearn;
  api.merge([["private-a", "A", "", "en", "vi"]]);
  api.getDb().tombstones["vi|deleted-a"] = 100;
  api.getDb().stats["2026-12-06"] = { day: "2026-12-06", reviewed: 3, updated_at: 100 };
  await api.syncNow();
  await window.document.getElementById("sync-logout").onclick();
  changeAccount(window, account("b"));
  assert.equal(Object.keys(api.getDb().cards).length, 0);
  assert.equal(window.document.getElementById("s-total").textContent, "0");
  assert.equal(Object.keys(api.getDb().tombstones).length, 0);
  await api.syncNow();
  assert.deepEqual(requests[1].cards, []);
  assert.deepEqual(requests[1].stats, []);
  assert.equal(requests[1].since, 0);
  changeAccount(window, account("a"));
  assert.equal(api.getDb().cards["vi|private-a"].back, "A");
  assert.equal(api.getDb().lastSyncAt, 1000);
  assert.equal(api.getDb().stats["2026-12-06"].reviewed, 3);
  assert.equal(api.getDb().tombstones["vi|deleted-a"], 100);
  dom.window.close();
});

test("late sync responses, including 401, cannot write or sign out a different session", async () => {
  for (const status of [200, 401]) {
    let resolve;
    const dom = bootLearn({ preStorage: { "qt-sync-auth": account("a") }, fetchImpl: () => new Promise(r => { resolve = r; }) });
    const api = dom.window.__SwipelateLearn;
    api.merge([["private-a", "A", "", "en", "vi"]]);
    const pending = api.syncNow();
    changeAccount(dom.window, account("b"));
    resolve({ ...response({ cards: [{ front: "remote-a", back: "secret", to: "vi", updated_at: 99 }] }), status });
    assert.equal(await pending, null);
    assert.equal(Object.keys(api.getDb().cards).length, 0);
    assert.equal(api.getDb().lastSyncAt, 0);
    assert.equal(JSON.parse(dom.window.localStorage.getItem("qt-sync-auth")).email, account("b").email);
    changeAccount(dom.window, account("a"));
    assert.equal(api.getDb().cards["vi|private-a"].dirty, true);
    dom.window.close();
  }
});

test("unowned legacy deck stays local and is never automatically uploaded on sign-in", async () => {
  const requests = [];
  const dom = bootLearn({ preStorage: { "qt-deck-v1": { cards: { "vi|legacy": { front: "legacy", back: "private", to: "vi" } } } }, fetchImpl: async (_url, init) => {
    requests.push(JSON.parse(init.body)); return response();
  } });
  changeAccount(dom.window, account("b"));
  await dom.window.__SwipelateLearn.syncNow();
  assert.deepEqual(requests[0].cards, []);
  changeAccount(dom.window, null);
  assert.equal(dom.window.__SwipelateLearn.getDb().cards["vi|legacy"].back, "private");
  dom.window.close();
});

for (const count of [201, 401]) {
  test(`sync reads all ${count} equal-timestamp cards using the server composite cursor`, async () => {
    const cards = Array.from({ length: count }, (_, i) => ({ key: `vi|word-${String(i).padStart(4, "0")}`, front: `word-${String(i).padStart(4, "0")}`, back: "value", to: "vi", created_at: 900, updated_at: 1000, deleted_at: i === count - 1 ? 1000 : null }));
    const requests = [];
    const dom = bootLearn({ preStorage: { "qt-sync-auth": account("a") }, fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body); requests.push(body);
      const delta = cards.filter(c => c.updated_at > body.since || (c.updated_at === body.since && body.since_key != null && c.key > body.since_key));
      return response({ server_now: 2000, cards: delta.slice(0, 200), has_more: delta.length > 200 });
    } });
    const api = dom.window.__SwipelateLearn;
    assert.equal((await api.syncNow()).pulled, count);
    assert.equal(Object.keys(api.getDb().cards).length, count);
    assert.equal(api.getDb().tombstones[cards.at(-1).key], 1000);
    assert.equal(requests[1].since, 1000);
    assert.equal(requests[1].since_key, cards[199].key);
    assert.equal(api.getDb().lastSyncAt, 2000);
    assert.equal((await api.syncNow()).pulled, 0);
    assert.equal(requests.length, Math.ceil(count / 200) + 1);
    dom.window.close();
  });
}

test("pagination safety limit and stalled cursor never commit a successful checkpoint", async () => {
  for (const stalled of [true, false]) {
    let requests = 0;
    const dom = bootLearn({ preStorage: { "qt-sync-auth": account("a") }, fetchImpl: async () => {
      requests++;
      return response({ cards: [{ key: "vi|remote", front: "remote", back: "value", to: "vi", updated_at: stalled ? 100 : requests }], has_more: true });
    } });
    const api = dom.window.__SwipelateLearn;
    assert.equal(await api.syncNow(), null);
    assert.equal(api.getDb().lastSyncAt, 0);
    assert.equal(requests, stalled ? 2 : 40);
    dom.window.close();
  }
});

test("slow sync preserves added, edited, deleted and reviewed cards and blocks overlap", async () => {
  let release;
  const requests = [];
  const dom = bootLearn({ preStorage: { "qt-sync-auth": account("a") }, fetchImpl: async (_url, init) => {
    const body = JSON.parse(init.body); requests.push(body);
    if (requests.length === 1) return new Promise(resolve => { release = () => resolve(response({ server_now: Date.now() + 100, cards: body.cards.map(c => ({ ...c, updated_at: Date.now() + 100 })) })); });
    return response();
  } });
  const api = dom.window.__SwipelateLearn;
  const doc = dom.window.document;
  api.merge([["review", "old", "", "en", "vi"], ["edit", "old", "", "en", "vi"], ["delete", "old", "", "en", "vi"], ["unchanged", "old", "", "en", "vi"]]);
  const pending = api.syncNow();
  assert.equal(await api.syncNow(), null);
  assert.equal(requests.length, 1);
  await api.importFile({ text: async () => JSON.stringify([{ front: "new", back: "new", to: "vi" }]) });
  api.merge([["edit", "changed", "", "en", "vi"]]);
  [...doc.querySelectorAll('#list li')].find(li => li.querySelector('p').textContent === 'delete').querySelector('button').click();
  doc.getElementById("start-study").click();
  doc.getElementById("g2").click();
  const reviewed = JSON.parse(JSON.stringify(api.getDb().cards["vi|review"].srs));
  assert.ok(reviewed);
  release();
  assert.ok(await pending);
  for (const key of ["new", "edit", "delete", "review"]) assert.equal(api.getDb().cards[`vi|${key}`].dirty, true, key);
  assert.equal(api.getDb().cards["vi|edit"].back, "changed");
  assert.ok(api.getDb().cards["vi|delete"].deleted_at);
  assert.deepEqual(JSON.parse(JSON.stringify(api.getDb().cards["vi|review"].srs)), reviewed);
  assert.equal(api.getDb().cards["vi|unchanged"].dirty, false);
  await api.syncNow();
  assert.deepEqual(requests[1].cards.map(c => c.key).sort(), ["vi|delete", "vi|edit", "vi|new", "vi|review"]);
  assert.deepEqual(requests[1].cards.find(c => c.key === "vi|review").srs, reviewed);
  dom.window.close();
});

test("failed batches retain dirty cards and release the sync lock for retry", async () => {
  let fail = true;
  const dom = bootLearn({ preStorage: { "qt-sync-auth": account("a") }, fetchImpl: async () => {
    if (fail) throw new Error("offline");
    return response();
  } });
  const api = dom.window.__SwipelateLearn;
  api.merge([["retry", "value", "", "en", "vi"]]);
  assert.equal(await api.syncNow(), null);
  assert.equal(api.getDb().cards["vi|retry"].dirty, true);
  fail = false;
  assert.ok(await api.syncNow());
  assert.equal(api.getDb().cards["vi|retry"].dirty, false);
  dom.window.close();
});

test("sync batches count and UTF-8 bytes including stats and preferences", async () => {
  const requests = [];
  const dom = bootLearn({ preStorage: { "qt-sync-auth": account("a") }, fetchImpl: async (_url, init) => {
    assert.ok(Buffer.byteLength(init.body, "utf8") <= 512 * 1024);
    const body = JSON.parse(init.body); requests.push(body);
    assert.ok(body.cards.length <= 200);
    return response({ server_now: 2000 });
  } });
  const api = dom.window.__SwipelateLearn;
  api.merge(Array.from({ length: 200 }, (_, i) => [`word-${i}`, "\u6f22".repeat(1000), "", "en", "vi"]));
  api.getDb().stats["2026-12-06"] = { day: "2026-12-06", reviewed: 4, updated_at: 1000 };
  dom.window.document.getElementById("reverse").click();
  assert.equal((await api.syncNow()).pushed, 200);
  assert.ok(requests.length > 1);
  assert.equal(requests[0].stats.length, 1);
  assert.equal(requests[0].prefs.reverse, true);
  assert.equal(new Set(requests.flatMap(r => r.cards.map(c => c.key))).size, 200);
  assert.ok(Object.values(api.getDb().cards).every(c => !c.dirty));
  dom.window.close();
});

test("a failed byte-limited batch keeps unsent cards dirty and persists successful acknowledgements", async () => {
  const requests = [];
  const dom = bootLearn({ preStorage: { "qt-sync-auth": account("a") }, fetchImpl: async (_url, init) => {
    requests.push(JSON.parse(init.body));
    if (requests.length === 2) throw new Error("offline");
    return response();
  } });
  const api = dom.window.__SwipelateLearn;
  api.merge(Array.from({ length: 400 }, (_, i) => [`word-${i}`, "\u6f22".repeat(1000), "", "en", "vi"]));
  assert.equal(await api.syncNow(), null);
  const accepted = new Set(requests[0].cards.map(c => c.key));
  const saved = JSON.parse(dom.window.localStorage.getItem("qt-deck-v1:account:a%40example.test"));
  for (const [key, card] of Object.entries(saved.cards)) assert.equal(card.dirty, !accepted.has(key));
  assert.equal(saved.lastSyncAt, 0);
  dom.window.close();
});

test("one oversized card stays dirty while valid cards continue syncing", async () => {
  const sent = [];
  const dom = bootLearn({ preStorage: { "qt-sync-auth": account("a") }, fetchImpl: async (_url, init) => {
    assert.ok(Buffer.byteLength(init.body) <= 512 * 1024);
    sent.push(...JSON.parse(init.body).cards); return response();
  } });
  const api = dom.window.__SwipelateLearn;
  api.merge([["oversized", "x".repeat(512 * 1024), "", "en", "vi"], ["valid", "ok", "", "en", "vi"]]);
  assert.equal(await api.syncNow(), null);
  assert.deepEqual(sent.map(c => c.key), ["vi|valid"]);
  assert.equal(api.getDb().cards["vi|oversized"].dirty, true);
  assert.equal(api.getDb().cards["vi|valid"].dirty, false);
  api.merge([["oversized", "shortened", "", "en", "vi"]]);
  assert.ok(await api.syncNow());
  assert.equal(api.getDb().cards["vi|oversized"].dirty, false);
  dom.window.close();
});
