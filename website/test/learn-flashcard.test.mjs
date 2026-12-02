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
