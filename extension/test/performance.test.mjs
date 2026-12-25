import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_DIR = path.resolve(__dirname, "..");

await import("../i18n.js");
await import("../timeline.js");
await import("../transcript.js");

const timelineMod = globalThis.SwipelateExt.timeline;
const transcriptMod = globalThis.SwipelateExt.transcript;

const { CueTimeline, FrameScheduler, BoundedByteCache, MAX_CACHE_BYTES } = timelineMod;
const { TranscriptPanel, searchRows, alignCues } = transcriptMod;

function makeCues(count, durationMs = 180) {
  const cues = new Array(count);
  for (let i = 0; i < count; i++) {
    const start = i * durationMs;
    const end = start + Math.max(50, durationMs - 20);
    cues[i] = {
      id: `cue-${i}`,
      start,
      end,
      text: `Sentence number ${i} at ${start}ms`,
    };
  }
  return cues;
}

function makeTranscriptRows(count) {
  const rows = new Array(count);
  for (let i = 0; i < count; i++) {
    const start = i * 500;
    const end = start + 450;
    rows[i] = {
      id: `row-${i}`,
      start,
      end,
      originalText: i === 2499 ? "Learning Vietnamese language today" : `Original line ${i} sample text`,
      translatedText:
        i === 2499
          ? "Học tiếng Việt rất thú vị"
          : `Bản dịch dòng thứ ${i} nội dung mẫu`,
    };
  }
  return rows;
}

function p95(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[idx];
}

function createListenerSpyTarget(initial = {}) {
  const listeners = new Map();
  return {
    ...initial,
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn, opts) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatch(type, extra = {}) {
      if (!listeners.has(type)) return;
      for (const fn of Array.from(listeners.get(type))) {
        fn({ type, target: this, ...extra });
      }
    },
    listenerCount(type) {
      if (type) return listeners.has(type) ? listeners.get(type).size : 0;
      let total = 0;
      for (const set of listeners.values()) total += set.size;
      return total;
    },
  };
}

// ============================================================================
// #259: CueTimeline, FrameScheduler & BoundedByteCache
// ============================================================================

test("#259 CueTimeline 10,000-cue (30m) sequential & random cueAt p95 < 4ms", () => {
  // 10,000 cues * 180ms = 1,800,000ms (30 minutes)
  const cues = makeCues(10000, 180);
  const timeline = new CueTimeline(cues);
  assert.equal(timeline.length, 10000);

  // Warmup JIT
  for (let i = 0; i < 100; i++) {
    timeline.cueAt(i * 180 + 10);
  }

  // 1,000 sequential lookups
  const seqTimes = [];
  for (let i = 0; i < 1000; i++) {
    const t = i * 1800 + 50;
    const expectedIdx = Math.floor(t / 180);
    const t0 = performance.now();
    const cue = timeline.cueAt(t);
    const t1 = performance.now();
    seqTimes.push(t1 - t0);
    assert.equal(cue && cue.id, `cue-${expectedIdx}`);
  }

  // 1,000 deterministic pseudo-random seeks
  let seed = 1337;
  const randTimes = [];
  for (let i = 0; i < 1000; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const idx = seed % 10000;
    const t = idx * 180 + 25;
    const t0 = performance.now();
    const cue = timeline.cueAt(t);
    const t1 = performance.now();
    randTimes.push(t1 - t0);
    assert.equal(cue && cue.id, `cue-${idx}`);
  }

  const seqP95 = p95(seqTimes);
  const randP95 = p95(randTimes);
  assert.ok(seqP95 < 4, `Sequential cueAt p95 ${seqP95.toFixed(4)}ms >= 4ms`);
  assert.ok(randP95 < 4, `Random cueAt p95 ${randP95.toFixed(4)}ms >= 4ms`);
});

test("#259 CueTimeline 100 rapid seeks + A -> B -> A shows zero stale cues", () => {
  const cuesA = makeCues(200, 500).map((c) => ({ ...c, id: `A-${c.id}`, text: `VideoA ${c.id}` }));
  const cuesB = makeCues(150, 700).map((c) => ({ ...c, id: `B-${c.id}`, text: `VideoB ${c.id}` }));

  const tl = new CueTimeline(cuesA);

  // 100 rapid seeks on Video A
  for (let i = 0; i < 100; i++) {
    const idx = (i * 73) % cuesA.length;
    const t = cuesA[idx].start + 100;
    const hit = tl.cueAt(t);
    assert.equal(hit && hit.id, cuesA[idx].id);
  }

  // Switch A -> B
  tl.setCues(cuesB);
  for (let i = 0; i < 50; i++) {
    const idx = (i * 37) % cuesB.length;
    const hit = tl.cueAt(cuesB[idx].start + 100);
    assert.ok(hit && hit.id.startsWith("B-"), "Must never return Video A cue after switching to B");
    assert.equal(hit.id, cuesB[idx].id);
  }
  // Timestamp beyond B's range must not return stale A cue
  assert.equal(tl.cueAt(200 * 700 + 1000), null);

  // Clear before returning to A
  tl.clear();
  assert.equal(tl.cueAt(1000), null);
  assert.deepEqual(tl.cuesAt(1000), []);

  // Switch B -> A
  tl.setCues(cuesA);
  for (let i = 0; i < 100; i++) {
    const idx = (i * 53) % cuesA.length;
    const hit = tl.cueAt(cuesA[idx].start + 100);
    assert.ok(hit && hit.id.startsWith("A-"), "Must never return Video B cue after switching back to A");
    assert.equal(hit.id, cuesA[idx].id);
  }
});

test("#259 BoundedByteCache enforces 20 MB cap with LRU eviction and never caches tokenized URLs", () => {
  assert.equal(MAX_CACHE_BYTES, 20 * 1024 * 1024);
  const cache = new BoundedByteCache();

  // Reject tokenized timedtext URLs as keys and strip nested tokenized URLs
  assert.equal(
    cache.set("https://www.youtube.com/api/timedtext?v=abc&pot=secret123", { text: "hi" }),
    false
  );
  assert.equal(cache.size, 0);

  assert.equal(
    cache.set("video:safe", {
      url: "https://www.youtube.com/api/timedtext?v=abc&sig=secret",
      cues: ["hello"],
    }),
    true
  );
  assert.equal(cache.get("video:safe").url, undefined);
  assert.deepEqual(cache.get("video:safe").cues, ["hello"]);
  cache.clear();

  // Fill past 20 MB (~25 x 1 MB entries = 25 MB)
  const chunk = "x".repeat(1024 * 1024); // ~1 MB UTF-8
  for (let i = 0; i < 25; i++) {
    if (i === 5) {
      // Touch entry 0 so it becomes MRU and survives longer than 1..4
      cache.get("item-0");
    }
    const ok = cache.set(`item-${i}`, chunk);
    assert.equal(ok, true);
    assert.ok(cache.totalBytes <= MAX_CACHE_BYTES, `Cache exceeded 20MB: ${cache.totalBytes}`);
  }

  const stats = cache.stats();
  assert.ok(stats.totalBytes <= MAX_CACHE_BYTES);
  assert.ok(stats.evictions > 0, "Expected LRU evictions when exceeding 20 MB");
  assert.equal(cache.has("item-1"), false, "Oldest LRU entries should be evicted");
  assert.equal(cache.has("item-24"), true, "Most recent entry should remain cached");

  // Oversized single entry > 20 MB is rejected without corrupting cache
  const beforeSize = cache.size;
  assert.equal(cache.set("too-big", "y".repeat(MAX_CACHE_BYTES + 1024)), false);
  assert.equal(cache.size, beforeSize);
});

test("#259 FrameScheduler performs zero ticks when paused, hidden, or disabled and cleans up listeners", () => {
  const doc = createListenerSpyTarget({ hidden: false, visibilityState: "visible" });
  const video1 = createListenerSpyTarget({ paused: true, ended: false, currentTime: 0 });
  const video2 = createListenerSpyTarget({ paused: false, ended: false, currentTime: 5 });

  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const rafQueue = new Map();
  let nextRafId = 1;
  let rafCalls = 0;
  let cancelRafCalls = 0;

  globalThis.requestAnimationFrame = (fn) => {
    rafCalls += 1;
    const id = nextRafId++;
    rafQueue.set(id, fn);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    cancelRafCalls += 1;
    rafQueue.delete(id);
  };

  try {
    const ticks = [];
    const scheduler = new FrameScheduler({
      document: doc,
      video: video1,
      useVideoFrameCallback: false,
      onTick: (ms, reason) => ticks.push({ ms, reason }),
    });

    assert.equal(doc.listenerCount("visibilitychange"), 1);
    assert.ok(video1.listenerCount() > 0);

    // 1) Paused: start() emits initial sync only, schedules ZERO frame ticks
    scheduler.start();
    assert.equal(rafQueue.size, 0, "Must not schedule rAF when video is paused");
    assert.equal(rafCalls, 0);

    // 2) Play -> schedules frame tick
    video1.paused = false;
    video1.currentTime = 1.25;
    video1.dispatch("play");
    assert.equal(rafQueue.size, 1);

    // Run 1 frame tick
    const [id1, fn1] = rafQueue.entries().next().value;
    rafQueue.delete(id1);
    fn1();
    assert.ok(ticks.some((t) => t.reason === "frame"));
    assert.equal(rafQueue.size, 1);

    // 3) Pause -> halts immediately, zero frame ticks afterwards
    const tickCountAtPause = ticks.length;
    video1.paused = true;
    video1.dispatch("pause");
    assert.equal(rafQueue.size, 0);
    assert.ok(cancelRafCalls >= 1);
    assert.equal(ticks.length, tickCountAtPause);

    // 4) Resume then hide tab (visibilitychange) -> halts, zero ticks while hidden
    video1.paused = false;
    video1.dispatch("play");
    assert.equal(rafQueue.size, 1);
    doc.hidden = true;
    doc.visibilityState = "hidden";
    doc.dispatch("visibilitychange");
    assert.equal(rafQueue.size, 0);
    const tickCountWhileHidden = ticks.length;
    video1.dispatch("seeked");
    assert.equal(ticks.length, tickCountWhileHidden, "No ticks while hidden");

    // Visible again -> resumes
    doc.hidden = false;
    doc.visibilityState = "visible";
    doc.dispatch("visibilitychange");
    assert.equal(rafQueue.size, 1);

    // 5) Disabled -> halts, zero frame ticks while disabled
    scheduler.setEnabled(false);
    assert.equal(rafQueue.size, 0);
    const tickCountDisabled = ticks.length;
    video1.dispatch("play");
    video1.dispatch("seeked");
    assert.equal(ticks.length, tickCountDisabled, "No ticks while disabled");
    assert.equal(rafQueue.size, 0);

    // 6) Player change cleans up old video listeners; destroy cleans up everything
    scheduler.setEnabled(true);
    scheduler.attachVideo(video2);
    assert.equal(video1.listenerCount(), 0, "Old video listeners must be detached on player change");
    assert.ok(video2.listenerCount() > 0);
    assert.equal(rafQueue.size, 1);

    scheduler.destroy();
    assert.equal(video2.listenerCount(), 0, "All video listeners must be detached on destroy");
    assert.equal(doc.listenerCount("visibilitychange"), 0, "visibilitychange must be detached on destroy");
    assert.equal(rafQueue.size, 0, "Pending rAF must be cancelled on destroy");
  } finally {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }
});

// ============================================================================
// #260: Virtualized TranscriptPanel & Diacritic-Insensitive Search
// ============================================================================

test("#260 TranscriptPanel virtualizes 5,000 cues (<= 150 DOM rows at all scroll positions) & searches < 200ms with diacritic folding", () => {
  const dom = new JSDOM(`<div id="host"></div>`, { url: "https://www.youtube.com/watch?v=VID1" });
  const { window } = dom;
  const rows = makeTranscriptRows(5000);

  const panel = new TranscriptPanel({
    document: window.document,
    container: window.document.getElementById("host"),
    rowHeight: 64,
    overscan: 8,
    searchDebounceMs: 0,
    diacriticInsensitive: true,
  });

  // Mock viewport clientHeight (600px standard, then extreme 20,000px to test hard <= 150 cap)
  Object.defineProperty(panel.refs.viewport, "clientHeight", { value: 600, configurable: true });
  panel.setRows(rows);

  const scrollPositions = [0, 64 * 500, 64 * 2500, 64 * 4980];
  for (const pos of scrollPositions) {
    panel.refs.viewport.scrollTop = pos;
    panel.refs.viewport.dispatchEvent(new window.Event("scroll"));
    const rendered = panel.getRenderedRowCount();
    assert.ok(rendered > 0 && rendered <= 150, `Expected 1..150 rendered rows at scrollTop=${pos}, got ${rendered}`);
  }

  // Even with huge viewport height, hard cap <= 150 DOM rows holds
  Object.defineProperty(panel.refs.viewport, "clientHeight", { value: 30000, configurable: true });
  panel.refs.viewport.scrollTop = 64 * 1000;
  panel.refs.viewport.dispatchEvent(new window.Event("scroll"));
  assert.ok(panel.getRenderedRowCount() <= 150, `Expected <= 150 rows even with huge viewport, got ${panel.getRenderedRowCount()}`);
  Object.defineProperty(panel.refs.viewport, "clientHeight", { value: 600, configurable: true });

  // Search "tieng Viet" finds "tiếng Việt" in < 200ms
  const t0 = performance.now();
  const matches = panel.runSearchNow("tieng Viet");
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 200, `Search took ${elapsed.toFixed(2)}ms (>= 200ms)`);
  assert.deepEqual(matches, [2499]);
  assert.equal(panel.refs.matchCountEl.textContent, "1 / 1");
  assert.ok(panel.refs.list.querySelector("mark.sw-tr-mark"), "Match text should be highlighted");

  // Also test strict mode when diacriticInsensitive is turned off
  const exactMiss = searchRows(rows, "tieng Viet", { diacriticInsensitive: false });
  assert.deepEqual(exactMiss, []);

  panel.destroy();
});

test("#260 TranscriptPanel click-to-seek preserves play/pause state & manual scroll suppresses auto-scroll until Jump to current", () => {
  const dom = new JSDOM(`<div id="host"></div>`, { url: "https://www.youtube.com/watch?v=VID1" });
  const { window } = dom;
  const rows = makeTranscriptRows(200);
  const video = {
    paused: true,
    currentTime: 0,
    pauseCalls: 0,
    playCalls: 0,
    pause() {
      this.paused = true;
      this.pauseCalls += 1;
    },
    play() {
      this.paused = false;
      this.playCalls += 1;
    },
  };

  const panel = new TranscriptPanel({
    document: window.document,
    container: window.document.getElementById("host"),
    video,
    rowHeight: 64,
    overscan: 4,
    searchDebounceMs: 0,
  });
  Object.defineProperty(panel.refs.viewport, "clientHeight", { value: 320, configurable: true });
  panel.setRows(rows);

  // Click-to-seek while paused preserves paused=true
  const firstRowTimeBtn = panel.refs.list.querySelector('.sw-tr-row[data-index="5"] .sw-tr-time');
  assert.ok(firstRowTimeBtn);
  firstRowTimeBtn.click();
  assert.equal(video.currentTime, rows[5].start / 1000);
  assert.equal(video.paused, true);
  assert.equal(video.playCalls, 0);

  // Click-to-seek while playing preserves paused=false
  video.paused = false;
  const row2Btn = panel.refs.list.querySelector('.sw-tr-row[data-index="2"] .sw-tr-time');
  row2Btn.click();
  assert.equal(video.currentTime, rows[2].start / 1000);
  assert.equal(video.paused, false);
  assert.equal(video.pauseCalls, 0);

  // Active playback auto-scrolls while user has not scrolled away
  panel.setCurrentTime(rows[50].start + 100);
  assert.equal(panel.activeIndex, 50);
  const autoScrolledTop = panel.refs.viewport.scrollTop;
  assert.ok(autoScrolledTop > 0);
  assert.equal(panel.refs.jumpBtn.hidden, true);

  // Manual wheel scroll away suppresses auto-scroll and reveals "Jump to current"
  panel.refs.viewport.dispatchEvent(new window.WheelEvent("wheel", { deltaY: -200 }));
  panel.refs.viewport.scrollTop = 100;
  assert.equal(panel.userScrolledAway, true);
  assert.equal(panel.refs.jumpBtn.hidden, false);

  panel.setCurrentTime(rows[120].start + 100);
  assert.equal(panel.activeIndex, 120);
  assert.equal(panel.refs.viewport.scrollTop, 100, "Auto-scroll must stay suppressed after manual scroll");
  assert.equal(panel.refs.jumpBtn.hidden, false);

  // Clicking "Jump to current" re-enables auto-scroll & scrolls to current row
  panel.refs.jumpBtn.click();
  assert.equal(panel.userScrolledAway, false);
  assert.equal(panel.autoScrollEnabled, true);
  assert.equal(panel.refs.jumpBtn.hidden, true);
  assert.ok(panel.refs.viewport.scrollTop > 1000, "Jump to current must scroll to active row 120");

  panel.destroy();
});

test("#260 Switching video clears old search and transcript in bridge + TranscriptPanel", async () => {
  const dom = new JSDOM(
    `<!DOCTYPE html><html><body>
      <div id="movie_player"><video></video><div class="ytp-right-controls"></div></div>
      <div id="secondary-inner"></div>
    </body></html>`,
    { url: "https://www.youtube.com/watch?v=VIDEO_A", runScripts: "outside-only" }
  );
  const { window } = dom;

  const store = {
    swipelate_yt_config: { uiLocale: "en", target: "vi", bilingual: true, autoEnable: true },
  };
  window.chrome = {
    runtime: {
      sendMessage(msg, cb) {
        if (msg && msg.type === "GET_SAFE_CONFIG") {
          cb({ ok: true, config: { ...store.swipelate_yt_config, enabled: true } });
        } else if (msg && msg.type === "SWIPELATE_AUTH_GET_STATE") {
          cb({ ok: true, signedIn: false });
        } else if (msg && msg.type === "AUTH_ME") {
          cb({ ok: true, me: { plan: "free" } });
        } else {
          cb({ ok: true });
        }
      },
      onMessage: { addListener() {} },
    },
    storage: {
      local: {
        get(keys, cb) {
          cb(store);
        },
        set(obj, cb) {
          Object.assign(store, obj);
          if (cb) cb();
        },
      },
      onChanged: { addListener() {} },
    },
  };

  const isolatedScripts = [
    "i18n.js",
    "settings.js",
    "captions.js",
    "timeline.js",
    "layout.js",
    "dictionary.js",
    "vocab.js",
    "transcript.js",
    "shortcuts.js",
    "learning.js",
    "transport.js",
    "desktop.js",
    "players/shorts.js",
    "players/embed.js",
    "bridge.js",
  ];
  for (const file of isolatedScripts) {
    window.eval(fs.readFileSync(path.join(EXT_DIR, file), "utf8"));
  }
  await new Promise((r) => setTimeout(r, 20));

  // Load Video A cues
  window.dispatchEvent(
    new window.MessageEvent("message", {
      source: window,
      origin: "https://www.youtube.com",
      data: {
        type: "SWIPELATE_YT_CUES",
        videoId: "VIDEO_A",
        sourceLang: "en",
        targetLang: "vi",
        originalCues: [{ id: "a1", start: 0, end: 2000, text: "Alpha unique keyword" }],
        translatedCues: [{ id: "a1t", start: 0, end: 2000, text: "Bản dịch Alpha" }],
      },
    })
  );

  // Open TranscriptPanel via player transcript button
  const trToggleBtn = window.document.querySelector("#sw-yt-transcript");
  assert.ok(trToggleBtn, "Transcript toggle button should exist");
  trToggleBtn.click();

  const searchInput = window.document.querySelector(".sw-tr-search-input");
  assert.ok(searchInput, "Transcript search input should be mounted");
  searchInput.value = "Alpha";
  searchInput.dispatchEvent(new window.Event("input"));
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(window.document.querySelector(".sw-tr-match-count").textContent, "1 / 1");
  assert.equal(window.document.querySelectorAll(".sw-tr-row").length, 1);

  // Switch to Video B (which has no tracks yet / different videoId)
  window.dispatchEvent(
    new window.MessageEvent("message", {
      source: window,
      origin: "https://www.youtube.com",
      data: {
        type: "SWIPELATE_YT_STATUS",
        videoId: "VIDEO_B",
        status: "no_tracks",
      },
    })
  );

  assert.equal(searchInput.value, "", "Switching video must clear old search input");
  assert.equal(window.document.querySelector(".sw-tr-match-count").textContent, "", "Switching video must clear old match count");
  assert.equal(window.document.querySelectorAll(".sw-tr-row").length, 0, "Switching video must clear old transcript rows");

  window.SwipelateExt.activeBridge.dispose();
});
