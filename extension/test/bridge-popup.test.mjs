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

const POPUP_HTML = readExtFile("popup.html");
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
  popup: readExtFile("popup.js"),
};

function createVirtualTimers() {
  let now = 2_000_000;
  let nextId = 1;
  const timers = new Map();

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
  };
}

function createChromeStorageHarness(options = {}) {
  const localData = new Map();
  const syncData = new Map();
  const changeListeners = new Set();
  const errors = {
    localSetError: options.localSetError || null,
    syncSetError: options.syncSetError || null,
  };
  let runtimeLastErrorRef = null;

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
        const errMsg = areaName === "local" ? errors.localSetError : errors.syncSetError;
        if (errMsg) {
          if (typeof cb === "function") {
            if (runtimeLastErrorRef) runtimeLastErrorRef(new Error(errMsg));
            try {
              cb();
            } finally {
              if (runtimeLastErrorRef) runtimeLastErrorRef(null);
            }
            return undefined;
          }
          return Promise.reject(new Error(errMsg));
        }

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
    errors,
    bindLastError(setter) {
      runtimeLastErrorRef = setter;
    },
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

async function createFullExtensionHarness(options = {}) {
  const EXTENSION_ID = "swipelate-test-ext-id";
  const timers = createVirtualTimers();
  const storage = createChromeStorageHarness(options.storageErrors);

  if (options.initialStorage) {
    for (const [k, v] of Object.entries(options.initialStorage)) {
      storage.localData.set(k, JSON.parse(JSON.stringify(v)));
    }
  }
  if (options.initialSyncStorage) {
    for (const [k, v] of Object.entries(options.initialSyncStorage)) {
      storage.syncData.set(k, JSON.parse(JSON.stringify(v)));
    }
  }

  const runtimeListeners = new Set();
  const tabListeners = new Map(); // tabId -> Set<listener>
  const tabsRegistry = new Map(); // tabId -> { id, url, active }
  let swLastError = null;
  storage.bindLastError((err) => {
    swLastError = err;
  });

  const swChrome = {
    runtime: {
      id: EXTENSION_ID,
      get lastError() {
        return swLastError;
      },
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
    fetch: options.bgFetch || (async () => ({ ok: false, status: 503, json: async () => ({}) })),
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
  swCtx.__worldRoot = vm.runInContext("globalThis", swCtx);
  swCtx.self = swCtx.__worldRoot;
  for (const name of ["i18n", "settings", "vocab", "desktop", "background"]) {
    vm.runInContext(SCRIPTS[name], swCtx, { filename: `${name}.js` });
  }

  let delayPopupInitMs = Number(options.delayPopupInitMs) || 0;
  let forceRuntimeErrorOnWrite = options.forceRuntimeErrorOnWrite || null;

  function makeRuntimeSender(sender, setLastErrorFn) {
    return (msg, cb) => {
      const dispatch = () => {
        if (
          forceRuntimeErrorOnWrite &&
          (msg.type === "SETTINGS_UPDATE" || msg.type === "TAB_STATE_SET")
        ) {
          setLastErrorFn({ message: forceRuntimeErrorOnWrite });
          try {
            if (typeof cb === "function") cb(undefined);
          } finally {
            setLastErrorFn(null);
          }
          return;
        }
        const runListeners = () => {
          for (const listener of runtimeListeners) {
            listener(JSON.parse(JSON.stringify(msg)), sender, (resp) => {
              if (typeof cb === "function") cb(resp);
            });
          }
        };
        if (msg.type === "POPUP_INIT" && delayPopupInitMs > 0) {
          timers.setTimeout(runListeners, delayPopupInitMs);
        } else {
          runListeners();
        }
      };
      queueMicrotask(dispatch);
    };
  }

  const mountedTabs = [];
  const mountedPopups = [];

  async function mountYouTubeTab(tabOpts = {}) {
    const tabId = tabOpts.tabId !== undefined ? tabOpts.tabId : 1;
    const url = tabOpts.url || "https://www.youtube.com/watch?v=AAA";
    const active = tabOpts.active !== false;
    tabsRegistry.set(tabId, { id: tabId, url, active });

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
    Object.defineProperty(videoEl, "readyState", { value: 4, configurable: true });
    Object.defineProperty(videoEl, "currentTime", { value: 0.5, writable: true, configurable: true });
    Object.defineProperty(videoEl, "paused", { value: false, writable: true, configurable: true });
    Object.defineProperty(videoEl, "ended", { value: false, writable: true, configurable: true });
    Object.defineProperty(videoEl, "playbackRate", { value: 1, writable: true, configurable: true });

    let tracks = Array.isArray(tabOpts.tracks) ? tabOpts.tracks : [];
    playerEl.getVideoData = () => ({
      video_id: new URLSearchParams(dom.window.location.search).get("v") || "",
    });
    playerEl.getPlayerResponse = () => ({
      videoDetails: { videoId: new URLSearchParams(dom.window.location.search).get("v") || "" },
      captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } },
    });

    const fetches = [];
    const fetchHandler =
      tabOpts.fetchHandler ||
      (async (reqUrl) => {
        const parsed = new URL(reqUrl, "https://www.youtube.com");
        const tlang = parsed.searchParams.get("tlang");
        const text = tlang === "ja" ? "こんにちは" : tlang === "vi" ? "Xin chào" : "Hello";
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 5000, segs: [{ utf8: text }] }] }),
        };
      });

    async function mockFetch(input, init) {
      const reqUrl = typeof input === "string" ? input : input.href ?? input.url;
      fetches.push(reqUrl);
      return fetchHandler(reqUrl, init);
    }

    const thisTabListeners = new Set();
    tabListeners.set(tabId, thisTabListeners);
    let isoLastError = null;

    const isolatedChrome = {
      runtime: {
        id: EXTENSION_ID,
        get lastError() {
          return isoLastError;
        },
        sendMessage: makeRuntimeSender({ id: EXTENSION_ID, tab: { id: tabId } }, (e) => {
          isoLastError = e;
        }),
        onMessage: {
          addListener(fn) {
            thisTabListeners.add(fn);
          },
        },
      },
      storage,
      i18n: {
        getUILanguage: () => tabOpts.uiLanguage || options.uiLanguage || "vi",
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
      open() {}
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

    for (const name of ["captions", "timeline", "shorts", "embed", "main"]) {
      vm.runInContext(SCRIPTS[name], mainCtx, { filename: `${name}.js` });
    }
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

    const tabObj = {
      tabId,
      dom,
      mainCtx,
      isolatedCtx,
      fetches,
      setTracks: (t) => {
        tracks = t;
      },
      dispose() {
        if (isolatedCtx.SwipelateExt?.activeBridge) {
          isolatedCtx.SwipelateExt.activeBridge.dispose();
        }
      },
    };
    mountedTabs.push(tabObj);
    return tabObj;
  }

  async function mountPopup(popupOpts = {}) {
    const popupDom = new JSDOM(POPUP_HTML, {
      url: `chrome-extension://${EXTENSION_ID}/popup.html`,
      runScripts: "outside-only",
    });
    let popupLastError = null;
    const openedUrls = [];

    const popupChrome = {
      runtime: {
        id: EXTENSION_ID,
        get lastError() {
          return popupLastError;
        },
        getManifest: () => ({ version: "0.2.0" }),
        getURL: (p) => `chrome-extension://${EXTENSION_ID}/${p}`,
        sendMessage: makeRuntimeSender({ id: EXTENSION_ID }, (e) => {
          popupLastError = e;
        }),
      },
      storage,
      i18n: {
        getUILanguage: () => popupOpts.uiLanguage || options.uiLanguage || "vi",
      },
      tabs: {
        query(q, cb) {
          const all = Array.from(tabsRegistry.values());
          const active = all.filter((t) => t.active);
          queueMicrotask(() => cb(active.length ? active : all.slice(0, 1)));
        },
        sendMessage(tabId, msg, cb) {
          const listeners = tabListeners.get(tabId);
          queueMicrotask(() => {
            if (!listeners || listeners.size === 0) {
              popupLastError = { message: "Receiving end does not exist" };
              try {
                if (typeof cb === "function") cb(undefined);
              } finally {
                popupLastError = null;
              }
              return;
            }
            for (const fn of listeners) {
              fn(JSON.parse(JSON.stringify(msg)), { id: EXTENSION_ID }, (resp) => {
                if (typeof cb === "function") cb(resp);
              });
            }
          });
        },
        create(createProps) {
          openedUrls.push(createProps.url);
        },
      },
    };

    const popupCtx = makeWorldContext(popupDom, timers, {
      chrome: popupChrome,
      open: (u) => openedUrls.push(u),
    });

    for (const name of ["i18n", "settings", "layout", "desktop", "popup"]) {
      vm.runInContext(SCRIPTS[name], popupCtx, { filename: `${name}.js` });
    }

    await timers.flushMicrotasks();

    const popupObj = {
      dom: popupDom,
      ctx: popupCtx,
      controller: popupCtx.SwipelateExt.popup,
      openedUrls,
    };
    mountedPopups.push(popupObj);
    return popupObj;
  }

  return {
    EXTENSION_ID,
    timers,
    storage,
    swCtx,
    runtimeListeners,
    setDelayPopupInitMs: (ms) => {
      delayPopupInitMs = ms;
    },
    setForceRuntimeErrorOnWrite: (err) => {
      forceRuntimeErrorOnWrite = err;
    },
    mountYouTubeTab,
    mountPopup,
    disposeAll() {
      for (const t of mountedTabs) t.dispose();
    },
  };
}

// ============================================================================
// 1. #238: Popup early interaction race & write failure error handling
// ============================================================================
test("#238: delayed POPUP_INIT preserves untouched saved fields (enabled: false, target: ja) even on early interaction, and shows error on write failure", async () => {
  const harness = await createFullExtensionHarness({
    delayPopupInitMs: 250,
    initialStorage: {
      swipelate_yt_config: {
        schemaVersion: 2,
        target: "ja",
        bilingual: false,
        autoEnable: true,
        onboardingDone: true,
      },
      swipelate_ext_tab_states: {
        1: { enabled: false },
      },
    },
  });

  try {
    await harness.mountYouTubeTab({ tabId: 1, url: "https://www.youtube.com/watch?v=AAA" });
    const popup = await harness.mountPopup();
    const doc = popup.dom.window.document;

    // Before hydration finishes: controls are disabled, and even programmatic early events cannot clobber saved state
    assert.equal(popup.controller.isHydrated(), false);
    const targetSel = doc.getElementById("target-lang");
    const modeSel = doc.getElementById("display-mode");
    const tabEnabledCb = doc.getElementById("tab-enabled");
    assert.equal(targetSel.disabled, true);
    assert.equal(modeSel.disabled, true);
    assert.equal(tabEnabledCb.disabled, true);

    // Simulate early user interactions before POPUP_INIT callback returns
    modeSel.value = "bilingual";
    modeSel.dispatchEvent(new popup.dom.window.Event("change"));
    tabEnabledCb.checked = true;
    tabEnabledCb.dispatchEvent(new popup.dom.window.Event("change"));
    await harness.timers.flushMicrotasks();

    // Advance past delayed POPUP_INIT (250ms)
    await harness.timers.advanceBy(300);
    await popup.controller.ready;

    assert.equal(popup.controller.isHydrated(), true);
    assert.equal(targetSel.disabled, false);
    assert.equal(targetSel.value, "ja", "saved target 'ja' preserved");
    assert.equal(tabEnabledCb.checked, false, "saved enabled: false preserved");
    assert.equal(modeSel.value, "translated", "saved bilingual: false preserved");
    assert.equal(harness.storage.localData.get("swipelate_yt_config").target, "ja");
    assert.equal(harness.storage.localData.get("swipelate_ext_tab_states")["1"].enabled, false);

    // Write failure via storage.local.set shows error banner and does NOT display fake success
    harness.storage.errors.localSetError = "storage_write_failed";
    targetSel.value = "ko";
    targetSel.dispatchEvent(new popup.dom.window.Event("change"));
    await harness.timers.flushMicrotasks();

    const errBanner = doc.getElementById("popup-error");
    const syncBadge = doc.getElementById("sync-status-badge");
    assert.equal(errBanner.hidden, false, "error banner shown on storage write failure");
    assert.match(errBanner.textContent, /storage_write_failed/);
    assert.equal(syncBadge.className, "badge badge--err");
    assert.notEqual(syncBadge.textContent, "Đã gửi tới đồng bộ");

    // Runtime lastError on TAB_STATE_SET also shows error and keeps tabEnabled false
    harness.storage.errors.localSetError = null;
    harness.setForceRuntimeErrorOnWrite("runtime_write_denied");
    tabEnabledCb.checked = true;
    tabEnabledCb.dispatchEvent(new popup.dom.window.Event("change"));
    await harness.timers.flushMicrotasks();

    assert.equal(errBanner.hidden, false);
    assert.match(errBanner.textContent, /runtime_write_denied/);
    assert.equal(tabEnabledCb.checked, false, "tabEnabled reverts when write fails");
  } finally {
    harness.disposeAll();
  }
});

// ============================================================================
// 2. #241 & #242: Security boundary & real popup<->bg<->bridge<->main sync
// ============================================================================
test("#241 & #242: forged MAIN postMessage cannot mutate storage/sync, invalid origins/senders rejected, and popup<->bridge<->main sync works end-to-end", async () => {
  const harness = await createFullExtensionHarness({
    initialStorage: {
      swipelate_yt_config: {
        schemaVersion: 2,
        target: "vi",
        bilingual: false,
        onboardingDone: true,
      },
    },
  });

  try {
    const tab1 = await harness.mountYouTubeTab({ tabId: 1, url: "https://www.youtube.com/watch?v=AAA", active: true });
    const tab2 = await harness.mountYouTubeTab({ tabId: 2, url: "https://www.youtube.com/watch?v=BBB", active: false });
    const popup = await harness.mountPopup();
    await popup.controller.ready;

    // 1. Forged postMessage commands from MAIN world / page script MUST NOT mutate chrome.storage or sync
    for (const forgedType of ["SWIPELATE_YT_CONFIG_SAVE", "SETTINGS_UPDATE", "CONFIG_SET"]) {
      tab1.mainCtx.postMessage(
        { type: forgedType, patch: { target: "ru", enabled: false }, config: { target: "ru", enabled: false } },
        "https://www.youtube.com"
      );
    }
    // Cross-origin & wrong-source forged messages rejected
    tab1.isolatedCtx.dispatchEvent(
      new tab1.dom.window.MessageEvent("message", {
        origin: "https://evil.example",
        source: tab1.isolatedCtx.__worldRoot,
        data: { type: "SWIPELATE_YT_STATUS", status: "no_tracks" },
      })
    );
    tab1.isolatedCtx.dispatchEvent(
      new tab1.dom.window.MessageEvent("message", {
        origin: "https://www.youtube.com",
        source: { forgedWindow: true },
        data: { type: "SWIPELATE_YT_CUES", translatedCues: [{ start: 0, end: 5000, text: "HACKED" }], originalCues: [] },
      })
    );
    await harness.timers.flushMicrotasks();

    assert.equal(harness.storage.localData.get("swipelate_yt_config").target, "vi");
    assert.equal(harness.storage.syncData.get("swipelate_yt_sync_v2"), undefined);
    assert.equal(tab2.isolatedCtx.document.querySelector(".sw-ctrl-btn").getAttribute("aria-pressed"), "true");

    // Foreign extension sender rejected by background.js
    const foreignRes = await new Promise((resolve) => {
      for (const listener of harness.runtimeListeners) {
        listener({ type: "SETTINGS_UPDATE", patch: { target: "ru" } }, { id: "evil-extension-id" }, resolve);
      }
    });
    assert.equal(foreignRes.ok, false);
    assert.equal(foreignRes.error, "forbidden_sender");
    assert.equal(harness.storage.localData.get("swipelate_yt_config").target, "vi");

    // 2. Real flow: popup -> background/storage -> bridge -> main
    await tab1.mainCtx.fetch("https://www.youtube.com/api/timedtext?v=AAA&lang=en");
    await harness.timers.flushMicrotasks();
    const box1 = tab1.dom.window.document.querySelector(".sw-subtitle-box");
    assert.equal(box1.querySelector(".sw-sub-trans").textContent, "Xin chào");

    const pDoc = popup.dom.window.document;
    const targetSel = pDoc.getElementById("target-lang");
    targetSel.value = "ja";
    targetSel.dispatchEvent(new popup.dom.window.Event("change"));
    await harness.timers.flushMicrotasks();

    const modeSel = pDoc.getElementById("display-mode");
    modeSel.value = "bilingual";
    modeSel.dispatchEvent(new popup.dom.window.Event("change"));
    await harness.timers.flushMicrotasks();

    assert.equal(tab1.fetches.some((u) => u.includes("tlang=ja")), true);
    assert.equal(box1.querySelector(".sw-sub-orig").textContent, "Hello");
    assert.equal(box1.querySelector(".sw-sub-trans").textContent, "こんにちは");
    assert.equal(harness.storage.syncData.get("swipelate_yt_sync_v2").target, "ja");

    // 3. Real flow: isolated player button (#sw-yt-toggle) -> background/storage -> popup sync
    const toggleBtn1 = tab1.dom.window.document.getElementById("sw-yt-toggle");
    assert.equal(toggleBtn1.getAttribute("aria-pressed"), "true");
    toggleBtn1.click();
    await harness.timers.flushMicrotasks();

    assert.equal(toggleBtn1.getAttribute("aria-pressed"), "false");
    assert.equal(box1.hidden, true);
    assert.equal(pDoc.getElementById("tab-enabled").checked, false, "popup synced off from player toggle");
    assert.match(pDoc.getElementById("video-status-badge").textContent, /tắt ở tab này|disabled on this tab/i);

    // Tab 2 remains enabled (per-tab isolation)
    const toggleBtn2 = tab2.dom.window.document.getElementById("sw-yt-toggle");
    assert.equal(toggleBtn2.getAttribute("aria-pressed"), "true");
  } finally {
    harness.disposeAll();
  }
});

// ============================================================================
// 3. #253: Onboarding <= 3 actions, no repeat, toggle On/Off, no duplicate buttons, no_tracks never "Ready"
// ============================================================================
test("#253: onboarding completes in <= 3 actions without repeating, #sw-yt-toggle toggles On/Off without duplicates, no_tracks never shows Ready", async () => {
  const harness = await createFullExtensionHarness({
    initialStorage: {
      swipelate_yt_config: {
        schemaVersion: 2,
        target: "vi",
        bilingual: false,
        onboardingDone: false,
      },
    },
  });

  try {
    const tab1 = await harness.mountYouTubeTab({ tabId: 1, url: "https://www.youtube.com/watch?v=NO_CC", tracks: [] });
    const doc = tab1.dom.window.document;

    // 1. First-run onboarding appears
    const onboarding = doc.querySelector(".sw-onboarding-card");
    assert.ok(onboarding);
    assert.equal(onboarding.hidden, false);

    // Action 1: Pick "Xem hiểu" / "Học ngoại ngữ"
    const studyBtn = Array.from(onboarding.querySelectorAll("button")).find((b) => /học ngoại ngữ|language study/i.test(b.textContent));
    assert.ok(studyBtn);
    studyBtn.click();
    await harness.timers.flushMicrotasks();
    assert.equal(onboarding.hidden, true);
    assert.equal(harness.storage.localData.get("swipelate_yt_config").onboardingDone, true);

    // Action 2: Pick target language via gear quick menu
    doc.getElementById("sw-yt-gear").click();
    const targetSel = doc.querySelectorAll(".sw-quick-menu select")[1];
    targetSel.value = "en";
    targetSel.dispatchEvent(new tab1.dom.window.Event("change"));
    await harness.timers.flushMicrotasks();

    // Action 3: Toggle #sw-yt-toggle Off then On (<= 3 actions total for preset + target + enable!)
    const toggleBtn = doc.getElementById("sw-yt-toggle");
    const bilingualBefore = harness.storage.localData.get("swipelate_yt_config").bilingual;
    toggleBtn.click();
    await harness.timers.flushMicrotasks();
    assert.equal(toggleBtn.getAttribute("aria-pressed"), "false");
    toggleBtn.click();
    await harness.timers.flushMicrotasks();
    assert.equal(toggleBtn.getAttribute("aria-pressed"), "true");
    assert.equal(
      harness.storage.localData.get("swipelate_yt_config").bilingual,
      bilingualBefore,
      "#sw-yt-toggle toggles only On/Off (no 3-way bilingual cycle)"
    );

    // 10 rapid toggles produce zero duplicate buttons
    for (let i = 0; i < 10; i++) {
      toggleBtn.click();
    }
    await harness.timers.flushMicrotasks();
    assert.equal(doc.querySelectorAll("#sw-yt-toggle").length, 1);
    assert.equal(doc.querySelectorAll("#sw-yt-gear").length, 1);
    assert.equal(doc.querySelectorAll("#sw-yt-transcript").length, 1);

    // Advance past 600ms trackPollTimer so video without captions emits no_tracks
    await harness.timers.advanceBy(700);
    // Ensure enabled back on
    if (toggleBtn.getAttribute("aria-pressed") === "false") {
      toggleBtn.click();
      await harness.timers.flushMicrotasks();
    }
    // Re-navigate to NO_CC video (or initial load) and verify no_tracks status pill never shows Ready
    tab1.dom.window.document.dispatchEvent(new tab1.dom.window.Event("yt-navigate-start"));
    tab1.dom.reconfigure({ url: "https://www.youtube.com/watch?v=NO_CC_2" });
    tab1.dom.window.document.dispatchEvent(new tab1.dom.window.Event("yt-navigate-finish"));
    await harness.timers.advanceBy(700);

    const statusPill = doc.querySelector(".sw-status-pill");
    assert.equal(statusPill.hidden, false);
    assert.doesNotMatch(statusPill.textContent, /sẵn sàng|ready/i);

    const popup = await harness.mountPopup();
    await popup.controller.ready;
    const badgeText = popup.dom.window.document.getElementById("video-status-badge").textContent;
    assert.doesNotMatch(badgeText, /sẵn sàng|ready/i);

    // Reloading (fresh tab/bridge) does NOT repeat onboarding
    const tabReloaded = await harness.mountYouTubeTab({ tabId: 2, url: "https://www.youtube.com/watch?v=AAA" });
    assert.equal(tabReloaded.dom.window.document.querySelector(".sw-onboarding-card").hidden, true);
  } finally {
    harness.disposeAll();
  }
});

// ============================================================================
// 4. #262: VI/EN locale key parity, zero mixed labels, UI locale independent of target
// ============================================================================
test("#262: VI/EN catalogs & _locales have 100% key parity, zero mixed labels, and uiLocale switch never changes target", async () => {
  const viJson = JSON.parse(readExtFile("locales/vi.json"));
  const enJson = JSON.parse(readExtFile("locales/en.json"));
  const viKeys = Object.keys(viJson).sort();
  const enKeys = Object.keys(enJson).sort();
  assert.deepEqual(viKeys, enKeys, "locales/vi.json and locales/en.json have identical key sets");
  for (const k of viKeys) {
    assert.ok(typeof viJson[k] === "string" && viJson[k].trim().length > 0, `vi.json key ${k} non-empty`);
    assert.ok(typeof enJson[k] === "string" && enJson[k].trim().length > 0, `en.json key ${k} non-empty`);
  }

  const msgVi = JSON.parse(readExtFile("_locales/vi/messages.json"));
  const msgEn = JSON.parse(readExtFile("_locales/en/messages.json"));
  assert.deepEqual(Object.keys(msgVi).sort(), Object.keys(msgEn).sort(), "_locales vi/en messages.json keys match");

  // Also verify i18n.js embedded catalogs match canonical JSON files
  const i18nCtx = vm.createContext({ console, Object, Array, String, RegExp, Math, JSON, Error });
  vm.runInContext(SCRIPTS.i18n, i18nCtx, { filename: "i18n.js" });
  const i18nMod = i18nCtx.SwipelateExt.i18n;
  assert.deepEqual(Object.keys(i18nMod.getLocaleCatalog("vi")).sort(), viKeys);
  assert.deepEqual(Object.keys(i18nMod.getLocaleCatalog("en")).sort(), enKeys);

  // Mount full popup + bridge in VI, switch to EN, verify zero mixed labels and target preserved
  const harness = await createFullExtensionHarness({
    initialStorage: {
      swipelate_yt_config: {
        schemaVersion: 2,
        uiLocale: "vi",
        target: "ja",
        bilingual: true,
        onboardingDone: true,
      },
    },
  });

  try {
    const tab = await harness.mountYouTubeTab({ tabId: 1, url: "https://www.youtube.com/watch?v=AAA" });
    const popup = await harness.mountPopup();
    await popup.controller.ready;
    const pDoc = popup.dom.window.document;

    // Open all details so all labels are visible in popup
    pDoc.getElementById("style-details").open = true;
    pDoc.getElementById("provider-details").open = true;

    const viText = pDoc.body.textContent;
    assert.match(viText, /Ngôn ngữ đích/);
    assert.match(viText, /Chế độ hiển thị/);
    assert.doesNotMatch(viText, /Target language|Display mode|Watch & understand|Language study/);

    // Switch UI locale to EN -> target MUST stay "ja"
    pDoc.getElementById("ui-lang-en").click();
    await harness.timers.flushMicrotasks();

    assert.equal(pDoc.documentElement.lang, "en");
    assert.equal(pDoc.getElementById("target-lang").value, "ja", "switching UI locale does NOT alter subtitle target");
    assert.equal(harness.storage.localData.get("swipelate_yt_config").target, "ja");

    const enText = pDoc.body.textContent;
    assert.match(enText, /Target language/);
    assert.match(enText, /Display mode/);
    assert.match(enText, /Watch & understand/);
    // Zero Vietnamese diacritics in EN popup UI (language switch buttons are "VI" / "EN")
    assert.doesNotMatch(enText, /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i);

    // Check bridge quick menu + player buttons in EN mode (excluding hidden elements)
    tab.dom.window.document.getElementById("sw-yt-gear").click();
    const visibleUiTexts = Array.from(tab.dom.window.document.querySelector(".sw-ui-layer").children)
      .filter((el) => !el.hidden)
      .map((el) => el.textContent);
    const playerUiText =
      visibleUiTexts.join(" ") +
      " " +
      tab.dom.window.document.getElementById("sw-yt-transcript").textContent;
    assert.match(playerUiText, /Display mode/);
    assert.doesNotMatch(playerUiText, /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i);

    // Check onboarding card in EN mode as well (with onboardingDone: false)
    pDoc.getElementById("replay-onboarding-btn").click();
    await harness.timers.flushMicrotasks();
    const onboardingCard = tab.dom.window.document.querySelector(".sw-onboarding-card");
    assert.equal(onboardingCard.hidden, false);
    assert.match(onboardingCard.textContent, /Welcome to Swipelate/);
    assert.match(onboardingCard.textContent, /Watch & understand/);
    assert.doesNotMatch(onboardingCard.textContent, /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i);
  } finally {
    harness.disposeAll();
  }
});

// ============================================================================
// 5. #265: Migration, per-field revision merge, quota/sync-disabled fallback, forbidden sync fields, tab isolation
// ============================================================================
test("#265: migration preserves target without localStorage overwrite, field-rev merge avoids clobbering, quota/sync-disabled falls back to local, and sensitive/tab fields never sync", async () => {
  // 5. SettingsStore migration + QUOTA_BYTES + syncEnabled:false fallback directly
  let storeLastError = null;
  const storeStorage = createChromeStorageHarness({ syncSetError: "QUOTA_BYTES" });
  storeStorage.bindLastError((err) => {
    storeLastError = err;
  });
  const settingsCtx = vm.createContext({
    chrome: { runtime: { get lastError() { return storeLastError; } } },
    console,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Math,
    Date,
    JSON,
    Error,
    Map,
    Set,
    Promise,
    setTimeout,
    clearTimeout,
    crypto: globalThis.crypto,
  });
  vm.runInContext(SCRIPTS.settings, settingsCtx, { filename: "settings.js" });
  const settingsMod = settingsCtx.SwipelateExt.settings;

  // 1a. Legacy v1 extension storage (`swipelate_yt_config` without schemaVersion)
  const v1Mig = settingsMod.migrateSettings(
    { target: "ja", enabled: false, bilingual: true },
    { config: JSON.stringify({ target: "fr", enabled: true }) }
  );
  assert.equal(v1Mig.migrated, true);
  assert.equal(v1Mig.settings.schemaVersion, 2);
  assert.equal(v1Mig.settings.target, "ja");
  assert.equal(v1Mig.settings.autoEnable, false);
  assert.equal(v1Mig.settings.bilingual, true);
  assert.equal(v1Mig.settings.migratedLegacy, true);

  // 1b. Legacy page localStorage (`qt_yt_config` / `qt_yt_lang`) migrates once when extension storage is empty
  const legacyPageMig = settingsMod.migrateSettings(undefined, {
    config: JSON.stringify({ target: "ko", enabled: true, bilingual: true }),
    lang: "ko",
  });
  assert.equal(legacyPageMig.migrated, true);
  assert.equal(legacyPageMig.settings.schemaVersion, 2);
  assert.equal(legacyPageMig.settings.target, "ko");
  assert.equal(legacyPageMig.settings.bilingual, true);

  // 1c. Page localStorage CANNOT overwrite already-migrated v2 settings
  const v2Protected = settingsMod.migrateSettings(
    { schemaVersion: 2, target: "ja", migratedLegacy: true },
    { config: JSON.stringify({ target: "es", bilingual: true }), lang: "es" }
  );
  assert.equal(v2Protected.migrated, false);
  assert.equal(v2Protected.settings.target, "ja");
  assert.equal(v2Protected.settings.bilingual, false);

  // 2. Per-field revision merge across two profiles without clobbering unrelated fields
  const base = settingsMod.createDefaultSettings({ target: "vi", bilingual: false, deviceId: "dev-base" });
  const profileA = settingsMod.applyPatchWithRevs(base, { target: "ja" }, { now: 1000, node: "dev-A" });
  const profileB = settingsMod.applyPatchWithRevs(base, { bilingual: true }, { now: 1100, node: "dev-B" });
  const merged = settingsMod.mergeSyncedSettings(profileA, profileB);
  assert.equal(merged.target, "ja", "Profile A's target edit preserved");
  assert.equal(merged.bilingual, true, "Profile B's bilingual edit preserved");

  // 3. Forbidden fields (tokens, transcript, cues, timedtext URLs, per-tab enabled) NEVER appear in sanitizeForSync / storage.sync
  const dirty = {
    ...merged,
    token: "secret-tok",
    authToken: "secret-auth",
    transcript: [{ text: "private" }],
    cues: [{ start: 0, end: 1000, text: "private cue" }],
    timedtextUrl: "https://www.youtube.com/api/timedtext?v=AAA&pot=secret",
    enabled: false,
    tabStates: { 1: { enabled: false } },
    style: { ...merged.style, bgColor: "https://www.youtube.com/api/timedtext?v=AAA&sig=abc" },
  };
  const sanitized = settingsMod.sanitizeForSync(dirty);
  assert.equal("token" in sanitized, false);
  assert.equal("authToken" in sanitized, false);
  assert.equal("transcript" in sanitized, false);
  assert.equal("cues" in sanitized, false);
  assert.equal("timedtextUrl" in sanitized, false);
  assert.equal("enabled" in sanitized, false);
  assert.equal("tabStates" in sanitized, false);
  assert.equal("bgColor" in sanitized.style, false);

  // 4. SettingsStore + background.js QUOTA_BYTES & syncEnabled:false fall back safely to local storage
  const quotaHarness = await createFullExtensionHarness({
    storageErrors: { syncSetError: "QUOTA_BYTES quota exceeded" },
    initialStorage: {
      swipelate_yt_config: { schemaVersion: 2, target: "vi", syncEnabled: true, onboardingDone: true },
    },
  });
  try {
    await quotaHarness.mountYouTubeTab({ tabId: 1 });
    await quotaHarness.mountYouTubeTab({ tabId: 2, active: false });
    const popup = await quotaHarness.mountPopup();
    await popup.controller.ready;

    const pDoc = popup.dom.window.document;
    pDoc.getElementById("target-lang").value = "fr";
    pDoc.getElementById("target-lang").dispatchEvent(new popup.dom.window.Event("change"));
    await quotaHarness.timers.flushMicrotasks();

    // Local saved despite sync QUOTA_BYTES; error badge shown, sync storage untouched
    assert.equal(quotaHarness.storage.localData.get("swipelate_yt_config").target, "fr");
    assert.equal(quotaHarness.storage.syncData.get("swipelate_yt_sync_v2"), undefined);
    assert.equal(pDoc.getElementById("sync-status-badge").className, "badge badge--err");

    // Disable sync -> falls back to local cleanly without sync writes
    quotaHarness.storage.errors.syncSetError = null;
    pDoc.getElementById("sync-enabled").click();
    await quotaHarness.timers.flushMicrotasks();
    assert.equal(quotaHarness.storage.localData.get("swipelate_yt_config").syncEnabled, false);
    assert.equal(quotaHarness.storage.syncData.get("swipelate_yt_sync_v2"), undefined);
    assert.equal(pDoc.getElementById("sync-status-badge").textContent, "Đã lưu trên máy");

    // Per-tab enabled isolation: Tab 1 disabled, Tab 2 stays enabled, neither leaks to storage.sync
    pDoc.getElementById("tab-enabled").click();
    await quotaHarness.timers.flushMicrotasks();
    const tab1Cfg = await quotaHarness.swCtx.SwipelateExt.background.getActiveHandler().loadSafeConfig(1);
    const tab2Cfg = await quotaHarness.swCtx.SwipelateExt.background.getActiveHandler().loadSafeConfig(2);
    assert.equal(tab1Cfg.config.enabled, false);
    assert.equal(tab2Cfg.config.enabled, true);
    assert.equal(quotaHarness.storage.syncData.get("swipelate_yt_sync_v2"), undefined);
  } finally {
    quotaHarness.disposeAll();
  }

  // 5. SettingsStore migration + QUOTA_BYTES + syncEnabled:false fallback directly
  const fakePageStorage = {
    getItem(k) {
      if (k === "qt_yt_config") return JSON.stringify({ target: "es", bilingual: true });
      return null;
    },
  };
  const store = new settingsMod.SettingsStore({
    storage: storeStorage,
    pageStorage: fakePageStorage,
    debounceMs: 10,
  });
  const loaded = await store.load();
  assert.equal(loaded.settings.schemaVersion, 2);
  assert.equal(loaded.settings.target, "es");
  await store.update({ target: "de" });
  const flushed = await store.flushSync();
  assert.equal(flushed.syncStatus, settingsMod.SYNC_STATUS.SYNC_ERROR);
  assert.equal(flushed.lastSyncError, "QUOTA_BYTES");
  assert.equal(storeStorage.localData.get("swipelate_yt_config").target, "de");
  assert.equal(storeStorage.syncData.get("swipelate_yt_sync_v2"), undefined);

  await store.update({ syncEnabled: false });
  const localOnly = await store.flushSync();
  assert.equal(localOnly.syncStatus, settingsMod.SYNC_STATUS.LOCAL_ONLY);
  store.dispose();
});
