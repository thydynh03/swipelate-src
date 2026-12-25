import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_DIR = path.resolve(__dirname, "..");

function readExtFile(relPath) {
  return fs.readFileSync(path.join(EXT_DIR, relPath), "utf8");
}

const SCRIPTS = {
  i18n: readExtFile("i18n.js"),
  settings: readExtFile("settings.js"),
  captions: readExtFile("captions.js"),
  timeline: readExtFile("timeline.js"),
  layout: readExtFile("layout.js"),
  dictionary: readExtFile("dictionary.js"),
  vocab: readExtFile("vocab.js"),
  transcript: readExtFile("transcript.js"),
  shortcuts: readExtFile("shortcuts.js"),
  learning: readExtFile("learning.js"),
  transport: readExtFile("transport.js"),
  desktop: readExtFile("desktop.js"),
  shorts: readExtFile("players/shorts.js"),
  embed: readExtFile("players/embed.js"),
  main: readExtFile("main.js"),
  bridge: readExtFile("bridge.js"),
  background: readExtFile("background.js"),
};

function createVirtualTimers() {
  let now = 1_000_000;
  let nextId = 1;
  const timers = new Map(); // id -> { id, fn, dueAt, intervalMs, active }

  function setTimeoutFn(fn, ms = 0, ...args) {
    const delay = Math.max(0, Number(ms) || 0);
    const id = nextId++;
    timers.set(id, { id, fn: () => fn(...args), dueAt: now + delay, intervalMs: null, active: true });
    return id;
  }

  function clearTimeoutFn(id) {
    const entry = timers.get(id);
    if (entry) entry.active = false;
    timers.delete(id);
  }

  function setIntervalFn(fn, ms = 0, ...args) {
    const intervalMs = Math.max(1, Number(ms) || 1);
    const id = nextId++;
    timers.set(id, { id, fn: () => fn(...args), dueAt: now + intervalMs, intervalMs, active: true });
    return id;
  }

  function clearIntervalFn(id) {
    clearTimeoutFn(id);
  }

  async function flushMicrotasks(rounds = 80) {
    for (let i = 0; i < rounds; i++) {
      await Promise.resolve();
    }
  }

  async function advanceBy(ms) {
    const target = now + Math.max(0, Number(ms) || 0);
    await flushMicrotasks();
    while (true) {
      let nextEntry = null;
      for (const entry of timers.values()) {
        if (!entry.active) continue;
        if (entry.dueAt <= target && (!nextEntry || entry.dueAt < nextEntry.dueAt)) {
          nextEntry = entry;
        }
      }
      if (!nextEntry) break;
      now = nextEntry.dueAt;
      if (nextEntry.intervalMs !== null) {
        nextEntry.dueAt = now + nextEntry.intervalMs;
      } else {
        timers.delete(nextEntry.id);
        nextEntry.active = false;
      }
      nextEntry.fn();
      await flushMicrotasks();
    }
    now = target;
    await flushMicrotasks();
  }

  return {
    now: () => now,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    setInterval: setIntervalFn,
    clearInterval: clearIntervalFn,
    flushMicrotasks,
    advanceBy,
    pendingTimers: () => Array.from(timers.values()).filter((t) => t.active),
  };
}

function createChromeStorageHarness() {
  const localData = new Map();
  const syncData = new Map();
  const changeListeners = new Set();

  function clone(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  function makeArea(storeMap, areaName) {
    return {
      get(keys, cb) {
        const result = {};
        if (keys === null || keys === undefined) {
          for (const [k, v] of storeMap.entries()) result[k] = clone(v);
        } else if (typeof keys === "string") {
          if (storeMap.has(keys)) result[keys] = clone(storeMap.get(keys));
        } else if (Array.isArray(keys)) {
          for (const k of keys) {
            if (storeMap.has(k)) result[k] = clone(storeMap.get(k));
          }
        } else if (typeof keys === "object") {
          for (const k of Object.keys(keys)) {
            result[k] = storeMap.has(k) ? clone(storeMap.get(k)) : clone(keys[k]);
          }
        }
        if (typeof cb === "function") {
          cb(result);
          return undefined;
        }
        return Promise.resolve(result);
      },
      set(items, cb) {
        const changes = {};
        for (const k of Object.keys(items || {})) {
          const oldValue = storeMap.has(k) ? clone(storeMap.get(k)) : undefined;
          const newValue = clone(items[k]);
          storeMap.set(k, newValue);
          changes[k] = { oldValue, newValue };
        }
        for (const fn of changeListeners) {
          try {
            fn(clone(changes), areaName);
          } catch {}
        }
        if (typeof cb === "function") {
          cb();
          return undefined;
        }
        return Promise.resolve();
      },
      remove(keys, cb) {
        const keyList = Array.isArray(keys) ? keys : [keys];
        const changes = {};
        for (const k of keyList) {
          if (storeMap.has(k)) {
            changes[k] = { oldValue: clone(storeMap.get(k)), newValue: undefined };
            storeMap.delete(k);
          }
        }
        if (Object.keys(changes).length > 0) {
          for (const fn of changeListeners) {
            try {
              fn(clone(changes), areaName);
            } catch {}
          }
        }
        if (typeof cb === "function") {
          cb();
          return undefined;
        }
        return Promise.resolve();
      },
    };
  }

  return {
    localData,
    syncData,
    local: makeArea(localData, "local"),
    sync: makeArea(syncData, "sync"),
    onChanged: {
      addListener(fn) {
        changeListeners.add(fn);
      },
      removeListener(fn) {
        changeListeners.delete(fn);
      },
    },
  };
}

function makeWorldContext(dom, timers, extraGlobals = {}) {
  const listeners = new Map();
  const ctx = {
    document: dom.window.document,
    navigator: dom.window.navigator,
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal,
    TextEncoder,
    TextDecoder,
    Blob: dom.window.Blob,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    MessageEvent: dom.window.MessageEvent,
    KeyboardEvent: dom.window.KeyboardEvent,
    MutationObserver: dom.window.MutationObserver,
    ResizeObserver: dom.window.ResizeObserver,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLSelectElement: dom.window.HTMLSelectElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    requestAnimationFrame: (fn) => timers.setTimeout(() => fn(timers.now()), 16),
    cancelAnimationFrame: (id) => timers.clearTimeout(id),
    console,
    Promise,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Array,
    Object,
    JSON,
    Math,
    Date,
    RegExp,
    Number,
    String,
    Boolean,
    Error,
    TypeError,
    Symbol,
    Uint8Array,
    ArrayBuffer,
    Intl,
    crypto: globalThis.crypto,
    ...extraGlobals,
  };

  Object.defineProperty(ctx, "location", {
    get: () => dom.window.location,
    enumerable: true,
    configurable: true,
  });

  ctx.addEventListener = (type, fn, options) => {
    if (typeof fn !== "function") return;
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
    if (type !== "message") {
      dom.window.addEventListener(type, fn, options);
    }
  };

  ctx.removeEventListener = (type, fn, options) => {
    const set = listeners.get(type);
    if (set) set.delete(fn);
    if (type !== "message") {
      dom.window.removeEventListener(type, fn, options);
    }
  };

  ctx.dispatchEvent = (event) => {
    if (event && event.type === "message") {
      const set = listeners.get("message");
      if (set) {
        for (const fn of Array.from(set)) {
          fn(event);
        }
      }
      return true;
    }
    return dom.window.dispatchEvent(event);
  };

  const ctxObj = vm.createContext(ctx);
  const worldRoot = vm.runInContext("globalThis", ctxObj);
  ctxObj.window = worldRoot;
  ctxObj.self = worldRoot;
  ctxObj.__worldRoot = worldRoot;
  return ctxObj;
}

async function mountTwoWorldYouTube(options = {}) {
  const url = options.url || "https://www.youtube.com/watch?v=AAA";
  const timers = createVirtualTimers();
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div id="movie_player" class="html5-video-player">
        <video></video>
        <div class="ytp-caption-window-container"></div>
        <div class="ytp-right-controls">
          <button class="ytp-subtitles-button" aria-pressed="false"></button>
        </div>
      </div>
      <div id="secondary"><div id="secondary-inner"></div></div>
    </body></html>`,
    { url, runScripts: "outside-only" }
  );

  const playerEl = dom.window.document.getElementById("movie_player");
  const videoEl = playerEl.querySelector("video");
  const subtitlesBtn = playerEl.querySelector(".ytp-subtitles-button");

  Object.defineProperty(videoEl, "readyState", { value: 4, configurable: true });
  Object.defineProperty(videoEl, "currentTime", { value: 0.5, writable: true, configurable: true });
  Object.defineProperty(videoEl, "paused", { value: false, writable: true, configurable: true });
  Object.defineProperty(videoEl, "ended", { value: false, writable: true, configurable: true });
  Object.defineProperty(videoEl, "playbackRate", { value: 1, writable: true, configurable: true });
  videoEl.pause = () => {
    videoEl.paused = true;
  };
  videoEl.play = async () => {
    videoEl.paused = false;
  };

  let playerTracks = Array.isArray(options.initialTracks) ? options.initialTracks : [];
  let selectedPlayerTrack = null;
  let subtitleClicks = 0;

  playerEl.getVideoData = () => {
    const v = new URLSearchParams(dom.window.location.search).get("v") || "";
    return { video_id: v };
  };
  playerEl.getPlayerResponse = () => {
    const v = new URLSearchParams(dom.window.location.search).get("v") || "";
    return {
      videoDetails: { videoId: v },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: playerTracks,
        },
      },
    };
  };
  playerEl.getOption = (mod, key) => {
    if (mod === "captions" && key === "tracklist") return playerTracks;
    return null;
  };
  playerEl.setOption = (mod, key, val) => {
    if (mod === "captions" && key === "track") {
      selectedPlayerTrack = val;
    }
  };

  const fetches = [];
  const fetchHandler =
    typeof options.fetchHandler === "function"
      ? options.fetchHandler
      : async (reqUrl) => {
          const parsed = new URL(reqUrl, "https://www.youtube.com");
          const tlang = parsed.searchParams.get("tlang");
          const text =
            tlang === "ja"
              ? "こんにちは"
              : tlang === "vi"
                ? "Xin chào"
                : tlang === "zh-Hant"
                  ? "你好繁體"
                  : tlang === "zh-Hans"
                    ? "你好简体"
                    : "Hello";
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                events: [{ tStartMs: 0, dDurationMs: 5000, segs: [{ utf8: text }] }],
              }),
          };
        };

  async function mockFetch(input, init) {
    const reqUrl = typeof input === "string" ? input : input.href ?? input.url;
    fetches.push(reqUrl);
    return fetchHandler(reqUrl, init);
  }

  subtitlesBtn.addEventListener("click", () => {
    subtitleClicks += 1;
    const nextPressed = subtitlesBtn.getAttribute("aria-pressed") === "true" ? "false" : "true";
    subtitlesBtn.setAttribute("aria-pressed", nextPressed);
    if (typeof options.onSubtitleButtonClick === "function") {
      options.onSubtitleButtonClick({
        pressed: nextPressed === "true",
        selectedPlayerTrack,
        clicks: subtitleClicks,
        videoId: new URLSearchParams(dom.window.location.search).get("v") || "",
        fetch: (u) => mainCtx.fetch(u),
      });
    }
  });

  // Shared chrome.storage + real background.js MV3 service worker
  const storage = createChromeStorageHarness();
  if (options.initialStorage) {
    for (const [k, v] of Object.entries(options.initialStorage)) {
      storage.localData.set(k, JSON.parse(JSON.stringify(v)));
    }
  }

  const runtimeListeners = new Set();
  const EXTENSION_ID = "swipelate-test-ext-id";
  const swChrome = {
    runtime: {
      id: EXTENSION_ID,
      lastError: null,
      onMessage: {
        addListener(fn) {
          runtimeListeners.add(fn);
        },
      },
    },
    storage,
    tabs: {
      onRemoved: { addListener() {} },
    },
  };

  const swCtx = vm.createContext({
    chrome: swChrome,
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    AbortController,
    URL,
    URLSearchParams,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    console,
    Promise,
    Map,
    Set,
    Array,
    Object,
    JSON,
    Math,
    Date,
    RegExp,
    Number,
    String,
    Boolean,
    Error,
    crypto: globalThis.crypto,
  });
  swCtx.globalThis = swCtx;
  swCtx.self = swCtx;
  for (const name of ["i18n", "settings", "vocab", "desktop", "background"]) {
    vm.runInContext(SCRIPTS[name], swCtx, { filename: `${name}.js` });
  }

  function sendMessageFrom(sender) {
    return (msg, cb) => {
      const dispatch = () => {
        for (const listener of runtimeListeners) {
          listener(JSON.parse(JSON.stringify(msg)), sender, (resp) => {
            if (typeof cb === "function") cb(resp);
          });
        }
      };
      queueMicrotask(dispatch);
    };
  }

  const isolatedChrome = {
    runtime: {
      id: EXTENSION_ID,
      lastError: null,
      sendMessage: sendMessageFrom({ id: EXTENSION_ID, tab: { id: 1 } }),
      onMessage: { addListener() {} },
    },
    storage,
    i18n: {
      getUILanguage: () => options.uiLanguage || "vi",
    },
  };

  let mainCtx = null;
  let isolatedCtx = null;

  function broadcastPostMessage(data, targetOrigin) {
    const currentOrigin = dom.window.location.origin;
    if (targetOrigin && targetOrigin !== "*" && targetOrigin !== currentOrigin) return;
    const cloned = data === undefined ? undefined : JSON.parse(JSON.stringify(data));
    queueMicrotask(() => {
      if (mainCtx) {
        mainCtx.dispatchEvent(
          new dom.window.MessageEvent("message", {
            data: cloned,
            origin: currentOrigin,
            source: mainCtx.__worldRoot,
          })
        );
      }
      if (isolatedCtx) {
        isolatedCtx.dispatchEvent(
          new dom.window.MessageEvent("message", {
            data: cloned,
            origin: currentOrigin,
            source: isolatedCtx.__worldRoot,
          })
        );
      }
    });
  }

  class TestXHR {
    open(method, reqUrl) {
      this._method = method;
      this._url = reqUrl;
    }
    send() {}
  }

  mainCtx = makeWorldContext(dom, timers, {
    fetch: mockFetch,
    XMLHttpRequest: TestXHR,
    postMessage: broadcastPostMessage,
  });

  isolatedCtx = makeWorldContext(dom, timers, {
    chrome: isolatedChrome,
    postMessage: broadcastPostMessage,
  });

  // Load MAIN world scripts in manifest order
  for (const name of ["captions", "timeline", "shorts", "embed", "main"]) {
    vm.runInContext(SCRIPTS[name], mainCtx, { filename: `${name}.js` });
  }

  // Load ISOLATED world scripts in manifest order
  for (const name of [
    "i18n",
    "settings",
    "captions",
    "timeline",
    "layout",
    "dictionary",
    "vocab",
    "transcript",
    "shortcuts",
    "learning",
    "transport",
    "desktop",
    "shorts",
    "embed",
    "bridge",
  ]) {
    vm.runInContext(SCRIPTS[name], isolatedCtx, { filename: `${name}.js` });
  }

  await timers.flushMicrotasks();

  return {
    dom,
    timers,
    storage,
    mainCtx,
    isolatedCtx,
    swCtx,
    fetches,
    playerEl,
    videoEl,
    subtitlesBtn,
    getSubtitleClicks: () => subtitleClicks,
    getSelectedPlayerTrack: () => selectedPlayerTrack,
    setPlayerTracks: (tracks) => {
      playerTracks = tracks;
    },
    navigate(nextUrl, nextTracks) {
      dom.window.document.dispatchEvent(new dom.window.Event("yt-navigate-start"));
      if (nextTracks !== undefined) playerTracks = nextTracks;
      dom.reconfigure({ url: nextUrl });
      dom.window.document.dispatchEvent(new dom.window.Event("yt-navigate-finish"));
    },
    dispose() {
      if (isolatedCtx.SwipelateExt?.activeBridge) {
        isolatedCtx.SwipelateExt.activeBridge.dispose();
      }
    },
  };
}

function makeJson3Response(text, startMs = 0, durMs = 5000) {
  return {
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        events: [{ tStartMs: startMs, dDurationMs: durMs, segs: [{ utf8: text }] }],
      }),
  };
}

// ============================================================================
// 1. Origin & URL allowlist
// ============================================================================
test("ignores cross-origin, non-/api/timedtext, and already-marked URLs", async () => {
  const env = await mountTwoWorldYouTube();
  try {
    const initialCount = env.fetches.length;

    await env.mainCtx.fetch("https://evil.example/api/timedtext?v=AAA&lang=en");
    await env.mainCtx.fetch("https://www.youtube.com/other/api/timedtext?v=AAA&lang=en");
    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en&qt_translated=1");
    await env.timers.flushMicrotasks();

    assert.equal(env.fetches.length - initialCount, 3);
    assert.equal(
      env.fetches.filter((u) => u.includes("tlang=vi") && u.includes("qt_translated=1")).length,
      0
    );

    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
    await env.timers.flushMicrotasks();
    assert.equal(
      env.fetches.some((u) => u.includes("tlang=vi") && u.includes("qt_translated=1")),
      true
    );
  } finally {
    env.dispose();
  }
});

// ============================================================================
// 2. #235: zh-Hans <-> zh-Hant & same-language with existing tlang
// ============================================================================
test("#235: zh-Hans <-> zh-Hant translates in both directions and renders cues", async () => {
  const env = await mountTwoWorldYouTube({
    initialStorage: {
      swipelate_yt_config: { schemaVersion: 2, target: "zh-Hant", onboardingDone: true },
    },
  });
  try {
    // zh-Hans -> zh-Hant
    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=zh-Hans");
    await env.timers.flushMicrotasks();

    assert.equal(
      env.fetches.some((u) => u.includes("tlang=zh-Hant") && u.includes("qt_translated=1")),
      true
    );
    const box = env.dom.window.document.querySelector(".sw-subtitle-box");
    assert.ok(box);
    assert.equal(box.hidden, false);
    assert.equal(box.querySelector(".sw-sub-trans").textContent, "你好繁體");

    // Switch live to target zh-Hans and load zh-Hant source
    await env.storage.local.set({
      swipelate_yt_config: { schemaVersion: 2, target: "zh-Hans", onboardingDone: true },
    });
    await env.timers.flushMicrotasks();

    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=zh-Hant");
    await env.timers.flushMicrotasks();

    assert.equal(
      env.fetches.some((u) => u.includes("tlang=zh-Hans") && u.includes("qt_translated=1")),
      true
    );
    assert.equal(box.querySelector(".sw-sub-trans").textContent, "你好简体");
  } finally {
    env.dispose();
  }
});

test("#235: equivalent source/target (vi->vi, zh-CN->zh-Hans, existing tlang) skips translated fetch", async () => {
  const env = await mountTwoWorldYouTube({
    initialStorage: {
      swipelate_yt_config: { schemaVersion: 2, target: "vi", onboardingDone: true },
    },
  });
  try {
    // vi -> vi
    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=vi");
    await env.timers.flushMicrotasks();
    assert.equal(env.fetches.some((u) => u.includes("tlang=vi")), false);
    const pill = env.dom.window.document.querySelector(".sw-status-pill");
    assert.equal(pill.hidden, false);
    assert.match(pill.textContent, /vi/);

    // Existing tlang=vi on URL when target=vi -> same_language
    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en&tlang=vi");
    await env.timers.flushMicrotasks();
    assert.equal(
      env.fetches.filter((u) => u.includes("qt_translated=1") && u.includes("tlang=vi")).length,
      0
    );

    // zh-CN -> zh-Hans -> same_language
    await env.storage.local.set({
      swipelate_yt_config: { schemaVersion: 2, target: "zh-Hans", onboardingDone: true },
    });
    await env.timers.flushMicrotasks();
    const before = env.fetches.length;
    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=zh-CN");
    await env.timers.flushMicrotasks();
    const newFetches = env.fetches.slice(before);
    assert.equal(newFetches.some((u) => u.includes("tlang=zh-Hans")), false);
    assert.equal(newFetches.some((u) => u.includes("qt_translated=1") && !u.includes("tlang=")), true);

    // Existing tlang=zh-CN with target=zh-Hant -> MUST translate to zh-Hant
    await env.storage.local.set({
      swipelate_yt_config: { schemaVersion: 2, target: "zh-Hant", onboardingDone: true },
    });
    await env.timers.flushMicrotasks();
    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en&tlang=zh-CN");
    await env.timers.flushMicrotasks();
    assert.equal(
      env.fetches.some((u) => u.includes("tlang=zh-Hant") && u.includes("qt_translated=1")),
      true
    );
  } finally {
    env.dispose();
  }
});

// ============================================================================
// 3. #236: SPA navigation stale requests & A -> B -> A reload
// ============================================================================
test("#236: SPA navigation ignores stale AAA requests, hides captions on BBB without CC, and reloads A on A->B->A", async () => {
  let resolveSlowAAA = null;
  let aaaFetchCount = 0;
  const env = await mountTwoWorldYouTube({
    url: "https://www.youtube.com/watch?v=AAA",
    initialTracks: [{ languageCode: "en", name: { simpleText: "English" }, baseUrl: "https://www.youtube.com/api/timedtext?v=AAA&lang=en" }],
    initialStorage: {
      swipelate_yt_config: { schemaVersion: 2, target: "vi", onboardingDone: true },
    },
    onSubtitleButtonClick: ({ videoId, fetch }) => {
      if (videoId === "AAA") {
        fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
      }
    },
    fetchHandler: async (reqUrl) => {
      if (reqUrl.includes("v=AAA") && reqUrl.includes("qt_translated=1")) {
        aaaFetchCount += 1;
        if (aaaFetchCount === 1) {
          return new Promise((resolve) => {
            resolveSlowAAA = resolve;
          });
        }
        return makeJson3Response("Phụ đề video A");
      }
      return makeJson3Response("OK");
    },
  });

  try {
    // 1. initVideo() already clicked captions button and started in-flight AAA fetch
    assert.ok(resolveSlowAAA, "AAA translated request is in-flight");

    // 2. Navigate AAA -> BBB (video BBB has no CC)
    env.navigate("https://www.youtube.com/watch?v=BBB", []);
    await env.timers.flushMicrotasks();

    // Late resolution of AAA in-flight request must be ignored
    resolveSlowAAA(makeJson3Response("Phụ đề CŨ của A"));
    await env.timers.flushMicrotasks();

    // Late interception of a stale v=AAA URL while on BBB must also be ignored
    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
    await env.timers.flushMicrotasks();

    // Advance past 600ms trackPollTimer on BBB -> no_tracks, box stays hidden
    await env.timers.advanceBy(650);

    const box = env.dom.window.document.querySelector(".sw-subtitle-box");
    const pill = env.dom.window.document.querySelector(".sw-status-pill");
    assert.equal(box.hidden, true, "BBB without CC never shows AAA captions");
    assert.equal(box.querySelector(".sw-sub-trans").textContent, "");
    assert.match(pill.textContent, /không có phụ đề/i);

    // 3. Return A -> B -> A: reloading AAA must trigger player request & render A cleanly
    const clicksBefore = env.getSubtitleClicks();
    env.navigate("https://www.youtube.com/watch?v=AAA", [
      { languageCode: "en", name: { simpleText: "English" }, baseUrl: "https://www.youtube.com/api/timedtext?v=AAA&lang=en" },
    ]);
    await env.timers.advanceBy(400);

    assert.ok(env.getSubtitleClicks() > clicksBefore, "Returning to A requests captions again");
    assert.equal(box.hidden, false);
    assert.equal(box.querySelector(".sw-sub-trans").textContent, "Phụ đề video A");
  } finally {
    env.dispose();
  }
});

// ============================================================================
// 4. #237 & #255: Error recovery, retries, cancellation & track selection
// ============================================================================
test("#237 & #255: transient network/500/200-empty retries with bounded backoff (max 2) and recovers", async () => {
  for (const mode of ["network", "500", "empty"]) {
    let attempts = 0;
    const env = await mountTwoWorldYouTube({
      initialStorage: {
        swipelate_yt_config: { schemaVersion: 2, target: "vi", onboardingDone: true },
      },
      fetchHandler: async (reqUrl) => {
        if (!reqUrl.includes("qt_translated=1")) return makeJson3Response("Original");
        attempts += 1;
        if (attempts <= 2) {
          if (mode === "network") throw new Error("ECONNRESET");
          if (mode === "500") return { ok: false, status: 500, text: async () => "err" };
          return { ok: true, status: 200, text: async () => "" };
        }
        return makeJson3Response(`Recovered-${mode}`);
      },
    });

    try {
      await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
      await env.timers.flushMicrotasks();
      assert.equal(attempts, 1);

      const pill = env.dom.window.document.querySelector(".sw-status-pill");
      assert.match(pill.textContent, /1\/2/);

      // Backoff 1: 600ms
      await env.timers.advanceBy(600);
      assert.equal(attempts, 2);
      assert.match(pill.textContent, /2\/2/);

      // Backoff 2: 1200ms -> attempt 3 succeeds
      await env.timers.advanceBy(1200);
      assert.equal(attempts, 3);

      const box = env.dom.window.document.querySelector(".sw-subtitle-box");
      assert.equal(box.hidden, false);
      assert.equal(box.querySelector(".sw-sub-trans").textContent, `Recovered-${mode}`);
    } finally {
      env.dispose();
    }
  }
});

test("#237: persistent 500/429/403/malformed-JSON/no-tracks produce distinct terminal states without infinite loops", async () => {
  // Persistent 500 -> stops after 3 attempts (network_error)
  {
    let attempts = 0;
    const env = await mountTwoWorldYouTube({
      initialStorage: { swipelate_yt_config: { schemaVersion: 2, target: "vi", onboardingDone: true } },
      fetchHandler: async (u) => {
        if (u.includes("qt_translated=1")) {
          attempts += 1;
          return { ok: false, status: 500, text: async () => "fail" };
        }
        return makeJson3Response("Orig");
      },
    });
    try {
      await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
      await env.timers.advanceBy(10000);
      assert.equal(attempts, 3);
      assert.match(env.dom.window.document.querySelector(".sw-status-pill").textContent, /kết nối|network/i);
    } finally {
      env.dispose();
    }
  }

  // Persistent 429 -> rate_limited immediately (1 attempt, no retry loop)
  {
    let attempts = 0;
    const env = await mountTwoWorldYouTube({
      initialStorage: { swipelate_yt_config: { schemaVersion: 2, target: "vi", onboardingDone: true } },
      fetchHandler: async (u) => {
        if (u.includes("qt_translated=1")) {
          attempts += 1;
          return { ok: false, status: 429, text: async () => "" };
        }
        return makeJson3Response("Orig");
      },
    });
    try {
      await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
      await env.timers.advanceBy(10000);
      assert.equal(attempts, 1);
      assert.match(env.dom.window.document.querySelector(".sw-status-pill").textContent, /429/);
    } finally {
      env.dispose();
    }
  }

  // 403 expired -> triggers fresh player request via .ytp-subtitles-button and recovers when fresh token works
  {
    let translatedAttempts = 0;
    let refreshRequests = 0;
    const env = await mountTwoWorldYouTube({
      initialStorage: { swipelate_yt_config: { schemaVersion: 2, target: "vi", onboardingDone: true } },
      onSubtitleButtonClick: ({ pressed, fetch }) => {
        if (pressed) {
          refreshRequests += 1;
          fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en&pot=freshToken2");
        }
      },
      fetchHandler: async (u) => {
        if (!u.includes("qt_translated=1")) return makeJson3Response("Orig");
        translatedAttempts += 1;
        if (u.includes("pot=expiredToken1")) {
          return { ok: false, status: 403, text: async () => "expired" };
        }
        return makeJson3Response("Mới sau khi làm mới");
      },
    });
    try {
      env.subtitlesBtn.setAttribute("aria-pressed", "true");
      await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en&pot=expiredToken1");
      await env.timers.flushMicrotasks();
      assert.match(env.dom.window.document.querySelector(".sw-status-pill").textContent, /hết hạn|expired/i);
      // Reopen timer in triggerPlayerCaptionFetch is 350ms
      await env.timers.advanceBy(400);
      assert.equal(refreshRequests, 1);
      assert.equal(translatedAttempts, 2);
      assert.equal(
        env.dom.window.document.querySelector(".sw-subtitle-box .sw-sub-trans").textContent,
        "Mới sau khi làm mới"
      );
    } finally {
      env.dispose();
    }
  }

  // Malformed JSON -> parse_error distinct state in CaptionLoader without retry loop
  {
    let attempts = 0;
    const statuses = [];
    const env = await mountTwoWorldYouTube({
      initialStorage: { swipelate_yt_config: { schemaVersion: 2, target: "vi", onboardingDone: true } },
      fetchHandler: async (u) => {
        if (u.includes("qt_translated=1")) {
          attempts += 1;
          return { ok: true, status: 200, text: async () => "{bad-json" };
        }
        return makeJson3Response("Orig");
      },
    });
    try {
      env.isolatedCtx.addEventListener("message", (ev) => {
        if (ev.data?.type === "SWIPELATE_YT_STATUS") statuses.push(ev.data.status);
      });
      await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
      await env.timers.advanceBy(10000);
      assert.equal(attempts, 1);
      assert.equal(statuses.at(-1), "parse_error");
    } finally {
      env.dispose();
    }
  }
});

test("#237: turning extension off or navigating cancels pending retries immediately and never flips enabled back to true", async () => {
  let attempts = 0;
  const env = await mountTwoWorldYouTube({
    initialStorage: { swipelate_yt_config: { schemaVersion: 2, target: "vi", onboardingDone: true } },
    fetchHandler: async (u) => {
      if (u.includes("qt_translated=1")) {
        attempts += 1;
        throw new Error("temporary");
      }
      return makeJson3Response("Orig");
    },
  });

  try {
    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
    await env.timers.flushMicrotasks();
    assert.equal(attempts, 1);
    assert.ok(env.timers.pendingTimers().length > 0, "retry timer is pending");

    // Turn off via #sw-yt-toggle
    const toggleBtn = env.dom.window.document.getElementById("sw-yt-toggle");
    toggleBtn.click();
    await env.timers.advanceBy(10000);

    assert.equal(attempts, 1, "pending retry was cancelled immediately");
    assert.equal(toggleBtn.getAttribute("aria-pressed"), "false");
    const tabStates = env.storage.localData.get("swipelate_ext_tab_states");
    assert.equal(tabStates["1"].enabled, false, "enabled never flips back to true");
  } finally {
    env.dispose();
  }
});

test("#255: manual track prioritized over ASR, ASR labeled clearly, same_language preserves native CC", async () => {
  const env = await mountTwoWorldYouTube({
    initialStorage: { swipelate_yt_config: { schemaVersion: 2, target: "vi", onboardingDone: true } },
  });
  try {
    const { selectBestTrack, formatTrackLabel } = env.mainCtx.SwipelateExt.captions;
    const tracks = [
      { languageCode: "en", kind: "asr", vssId: "a.en", name: { simpleText: "English (auto-generated)" }, baseUrl: "https://www.youtube.com/api/timedtext?v=AAA&lang=en&kind=asr" },
      { languageCode: "en", vssId: ".en", name: { simpleText: "English" }, baseUrl: "https://www.youtube.com/api/timedtext?v=AAA&lang=en" },
    ];
    const best = selectBestTrack(tracks, "en", { uiLocale: "vi" });
    assert.equal(best.kind, "manual");
    assert.equal(best.isAsr, false);

    const asrLabelVi = formatTrackLabel({ languageCode: "ja", kind: "asr", name: "Japanese" }, "vi");
    const asrLabelEn = formatTrackLabel({ languageCode: "ja", kind: "asr", name: "Japanese" }, "en");
    assert.match(asrLabelVi, /Tự động/);
    assert.match(asrLabelEn, /Auto/);

    // same_language keeps native captions visible (does NOT add sw-hide-native-cc)
    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=vi");
    await env.timers.flushMicrotasks();
    assert.equal(env.playerEl.classList.contains("sw-hide-native-cc"), false);
    assert.equal(env.dom.window.document.querySelector(".sw-status-pill").hidden, false);
  } finally {
    env.dispose();
  }
});

// ============================================================================
// 5. #239: Same-language different track cache invalidation & ephemeral params
// ============================================================================
test("#239: switching same-language tracks invalidates old cues, ignores late response, and ignores ephemeral params in cache key", async (t) => {
  let resolveTrack1 = null;
  let track2Fetches = 0;
  let track1Fetches = 0;

  const track1Url = "https://www.youtube.com/api/timedtext?v=AAA&lang=en&name=Main&pot=tokenA1&signature=sigA1&expire=111";
  const track1RotatedUrl = "https://www.youtube.com/api/timedtext?v=AAA&lang=en&name=Main&pot=tokenA2&signature=sigA2&expire=222";
  const track2Url = "https://www.youtube.com/api/timedtext?v=AAA&lang=en&name=Commentary&audioTrackId=alt1&pot=tokenB1";

  const env = await mountTwoWorldYouTube({
    initialStorage: { swipelate_yt_config: { schemaVersion: 2, target: "vi", onboardingDone: true } },
    initialTracks: [
      { languageCode: "en", name: { simpleText: "Main" }, vssId: ".en", baseUrl: track1Url },
      { languageCode: "en", name: { simpleText: "Commentary" }, vssId: ".en.commentary", audioTrackId: "alt1", baseUrl: track2Url },
    ],
    onSubtitleButtonClick: ({ selectedPlayerTrack, fetch }) => {
      if (selectedPlayerTrack && selectedPlayerTrack.vss_id === ".en.commentary") {
        fetch(track2Url);
      }
    },
    fetchHandler: async (u) => {
      if (!u.includes("qt_translated=1")) return makeJson3Response("Orig");
      if (u.includes("name=Commentary")) {
        track2Fetches += 1;
        return makeJson3Response("Bình luận track 2", 0, 8000);
      }
      track1Fetches += 1;
      if (track1Fetches === 1) {
        return makeJson3Response("Track 1 chính", 0, 5000);
      }
      // Second load of Track 1 hangs so we can test late resolution after switching to Track 2
      return new Promise((resolve) => {
        resolveTrack1 = resolve;
      });
    },
  });

  try {
    // Load Track 1 initially
    await env.mainCtx.fetch(track1Url);
    await env.timers.flushMicrotasks();
    assert.equal(track1Fetches, 1);

    const box = env.dom.window.document.querySelector(".sw-subtitle-box");
    assert.equal(box.querySelector(".sw-sub-trans").textContent, "Track 1 chính");

    // Re-fetch Track 1 with rotated ephemeral params (pot/signature/expire) -> cache hit, no extra fetch!
    await env.mainCtx.fetch(track1RotatedUrl);
    await env.timers.flushMicrotasks();
    assert.equal(track1Fetches, 1, "ephemeral auth params do not break cache key matching");

    // Force a fresh pending fetch for Track 1 (by switching target to ja) then immediately switch to Track 2 via quick menu
    await env.storage.local.set({
      swipelate_yt_config: { schemaVersion: 2, target: "ja", onboardingDone: true },
    });
    await env.timers.flushMicrotasks();
    assert.equal(track1Fetches, 2);
    assert.ok(resolveTrack1, "Track 1 request is in-flight");

    // Open gear quick menu and switch to Track 2
    env.dom.window.document.getElementById("sw-yt-gear").click();
    const trkSel = env.dom.window.document.querySelector(".sw-quick-menu select:nth-of-type(3)") ||
      Array.from(env.dom.window.document.querySelectorAll(".sw-quick-menu select")).at(-1);
    assert.ok(trkSel && trkSel.options.length === 2);
    trkSel.value = trkSel.options[1].value;
    trkSel.dispatchEvent(new env.dom.window.Event("change"));

    await t.test("invalidates old Track 1 subtitle box immediately on track switch", () => {
      assert.equal(box.hidden, true, "old Track 1 cues invalidated on track switch");
    });

    await env.timers.flushMicrotasks();

    await t.test("fetches Track 2 and ignores late response from Track 1", async () => {
      await env.timers.advanceBy(400);
      assert.equal(track2Fetches, 1);
      assert.equal(box.hidden, false);
      assert.equal(box.querySelector(".sw-sub-trans").textContent, "Bình luận track 2");

      // Late response from Track 1 arrives -> MUST be ignored!
      resolveTrack1(makeJson3Response("LATE TRACK 1 STALE"));
      await env.timers.flushMicrotasks();
      assert.equal(box.querySelector(".sw-sub-trans").textContent, "Bình luận track 2");
    });
  } finally {
    env.dispose();
  }
});

// ============================================================================
// 6. #240: Slow/hanging original captions do not block translated cues
// ============================================================================
test("#240: bilingual mode renders translated cues immediately even when original hangs, then populates original when it resolves", async (t) => {
  let resolveOriginal = null;
  const env = await mountTwoWorldYouTube({
    initialStorage: {
      swipelate_yt_config: { schemaVersion: 2, target: "vi", bilingual: true, onboardingDone: true },
    },
    fetchHandler: async (u) => {
      const parsed = new URL(u, "https://www.youtube.com");
      if (parsed.searchParams.has("qt_translated") && parsed.searchParams.has("tlang")) {
        return makeJson3Response("Dịch ngay lập tức");
      }
      if (parsed.searchParams.has("qt_translated")) {
        return new Promise((resolve) => {
          resolveOriginal = resolve;
        });
      }
      return makeJson3Response("Ignored raw");
    },
  });

  try {
    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
    await env.timers.flushMicrotasks();

    assert.ok(resolveOriginal, "original request is still hanging");
    const box = env.dom.window.document.querySelector(".sw-subtitle-box");
    assert.equal(box.hidden, false);
    assert.equal(box.querySelector(".sw-sub-trans").textContent, "Dịch ngay lập tức");

    await t.test("does not duplicate translated cue into .sw-sub-orig while original is pending", () => {
      assert.equal(box.querySelector(".sw-sub-orig").hidden, true);
    });

    await t.test("populates original cleanly when original request later resolves", async () => {
      resolveOriginal(makeJson3Response("Original finally arrived"));
      await env.timers.flushMicrotasks();
      assert.equal(box.querySelector(".sw-sub-orig").hidden, false);
      assert.equal(box.querySelector(".sw-sub-orig").textContent, "Original finally arrived");
      assert.equal(box.querySelector(".sw-sub-trans").textContent, "Dịch ngay lập tức");
    });
  } finally {
    env.dispose();
  }
});

// ============================================================================
// 7. Live target + bilingual switch without page reload
// ============================================================================
test("switches target language and bilingual mode live without page reload", async () => {
  const env = await mountTwoWorldYouTube({
    url: "https://www.youtube.com/watch?v=BBB",
    initialStorage: {
      swipelate_yt_config: { schemaVersion: 2, target: "vi", bilingual: false, onboardingDone: true },
    },
  });

  try {
    await env.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=BBB&lang=en");
    await env.timers.flushMicrotasks();

    const box = env.dom.window.document.querySelector(".sw-subtitle-box");
    assert.equal(box.hidden, false);
    assert.equal(box.querySelector(".sw-sub-trans").textContent, "Xin chào");
    assert.equal(box.querySelector(".sw-sub-orig").hidden, true);

    await env.storage.local.set({
      swipelate_yt_config: { schemaVersion: 2, target: "ja", bilingual: true, onboardingDone: true },
    });
    await env.timers.flushMicrotasks();

    assert.equal(env.fetches.some((u) => u.includes("tlang=ja")), true);
    assert.equal(box.querySelector(".sw-sub-orig").hidden, false);
    assert.equal(box.querySelector(".sw-sub-orig").textContent, "Hello");
    assert.equal(box.querySelector(".sw-sub-trans").textContent, "こんにちは");

    // Disable hides box immediately
    env.dom.window.document.getElementById("sw-yt-toggle").click();
    await env.timers.flushMicrotasks();
    assert.equal(box.hidden, true);
  } finally {
    env.dispose();
  }
});
