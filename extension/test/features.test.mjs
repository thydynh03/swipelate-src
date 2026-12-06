import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_DIR = path.resolve(__dirname, "..");
const ROOT_DIR = path.resolve(EXT_DIR, "..");

await import("../i18n.js");
await import("../settings.js");
await import("../captions.js");
await import("../timeline.js");
await import("../layout.js");
await import("../players/shorts.js");
await import("../players/embed.js");
await import("../transport.js");
await import("../desktop.js");
await import("../vocab.js");
await import("../background.js");
await import("../dictionary.js");
await import("../account.js");
await import("../learning.js");
await import("../shortcuts.js");

const layoutMod = globalThis.SwipelateExt.layout;
const shortsMod = globalThis.SwipelateExt.shorts;
const embedMod = globalThis.SwipelateExt.embed;
const transportMod = globalThis.SwipelateExt.transport;
const desktopMod = globalThis.SwipelateExt.desktop;
const backgroundMod = globalThis.SwipelateExt.background;
const dictionaryMod = globalThis.SwipelateExt.dictionary;
const vocabMod = globalThis.SwipelateExt.vocab;
const accountMod = globalThis.SwipelateExt.account;
const timelineMod = globalThis.SwipelateExt.timeline;
const learningMod = globalThis.SwipelateExt.learning;
const shortcutsMod = globalThis.SwipelateExt.shortcuts;

const vectors = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, "shared", "flashcard-vectors.json"), "utf8")
);

function createMockChromeStorage() {
  const localMap = new Map();
  const syncMap = new Map();
  let accessLevelCalls = [];

  const makeArea = (map, withAccessLevel = false) => ({
    ...(withAccessLevel
      ? {
          setAccessLevel(opts) {
            accessLevelCalls.push(opts);
            return Promise.resolve();
          },
        }
      : {}),
    get(keys, cb) {
      const out = {};
      if (keys == null) {
        for (const [k, v] of map.entries()) out[k] = structuredClone(v);
      } else if (typeof keys === "string") {
        if (map.has(keys)) out[keys] = structuredClone(map.get(keys));
      } else if (Array.isArray(keys)) {
        for (const k of keys) {
          if (map.has(k)) out[k] = structuredClone(map.get(k));
        }
      } else if (typeof keys === "object") {
        for (const k of Object.keys(keys)) {
          out[k] = map.has(k) ? structuredClone(map.get(k)) : keys[k];
        }
      }
      if (typeof cb === "function") {
        cb(out);
        return;
      }
      return Promise.resolve(out);
    },
    set(obj, cb) {
      for (const [k, v] of Object.entries(obj || {})) {
        map.set(k, structuredClone(v));
      }
      if (typeof cb === "function") {
        cb();
        return;
      }
      return Promise.resolve();
    },
    remove(keys, cb) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) map.delete(k);
      if (typeof cb === "function") {
        cb();
        return;
      }
      return Promise.resolve();
    },
  });

  return {
    localMap,
    syncMap,
    accessLevelCalls,
    storage: {
      local: makeArea(localMap, true),
      sync: makeArea(syncMap, false),
    },
  };
}

function createMockVideo(overrides = {}) {
  const listeners = new Map();
  const video = {
    paused: false,
    ended: false,
    currentTime: 0,
    playbackRate: 1,
    pauseCalls: 0,
    playCalls: 0,
    ...overrides,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatch(type) {
      if (!listeners.has(type)) return;
      for (const fn of Array.from(listeners.get(type))) fn({ type, target: video });
    },
    pause() {
      video.paused = true;
      video.pauseCalls += 1;
      video.dispatch("pause");
    },
    play() {
      video.paused = false;
      video.playCalls += 1;
      video.dispatch("play");
      return Promise.resolve();
    },
    seekTo(sec) {
      video.currentTime = sec;
      video.dispatch("seeking");
      video.dispatch("seeked");
    },
  };
  return video;
}

// ============================================================================
// #254: Layout, Drag, CC Restore & Contrast
// ============================================================================

test("#254 display modes (bilingual, translated, original) & cannot hide both lines while active", () => {
  let layout = layoutMod.createDefaultLayout();
  assert.equal(layout.displayMode, "translated");
  assert.equal(layout.showOriginal, false);
  assert.equal(layout.showTranslated, true);

  layout = layoutMod.setDisplayMode(layout, "bilingual");
  assert.equal(layout.displayMode, "bilingual");
  assert.equal(layout.showOriginal, true);
  assert.equal(layout.showTranslated, true);

  layout = layoutMod.setDisplayMode(layout, "original");
  assert.equal(layout.displayMode, "original");
  assert.equal(layout.showOriginal, true);
  assert.equal(layout.showTranslated, false);

  // Cannot hide the last visible line ("original" when only original is shown)
  const blockedOrig = layoutMod.trySetLineVisibility(layout, "original", false);
  assert.equal(blockedOrig.blocked, true);
  assert.equal(blockedOrig.reason, "cannot_hide_last_line");
  assert.equal(blockedOrig.layout.showOriginal, true);

  // Switch to translated-only and block hiding translated
  layout = layoutMod.setDisplayMode(layout, "translated");
  const blockedTrans = layoutMod.trySetLineVisibility(layout, "translated", false);
  assert.equal(blockedTrans.blocked, true);
  assert.equal(blockedTrans.reason, "cannot_hide_last_line");
  assert.equal(blockedTrans.layout.showTranslated, true);

  // Direct normalizeLayout with both false still keeps one line visible
  const normalized = layoutMod.normalizeLayout({ showOriginal: false, showTranslated: false });
  assert.ok(normalized.showOriginal || normalized.showTranslated);
});

test("#254 drag starts only on drag handle (not text selection), clamps inside bounds, supports keyboard arrows & reset", () => {
  const dom = new JSDOM(`
    <div id="player">
      <div id="overlay">
        <div id="box">
          <div id="handle" tabindex="0"><span id="handle-icon">::</span></div>
          <div id="sub-text">Selectable subtitle text</div>
        </div>
      </div>
    </div>
  `);
  const { window } = dom;
  const doc = window.document;
  const player = doc.getElementById("player");
  const overlay = doc.getElementById("overlay");
  const box = doc.getElementById("box");
  const handle = doc.getElementById("handle");
  const handleIcon = doc.getElementById("handle-icon");
  const subText = doc.getElementById("sub-text");

  player.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500 });
  box.getBoundingClientRect = () => ({ left: 400, top: 400, right: 600, bottom: 460, width: 200, height: 60 });

  let committed = [];
  const ctrl = layoutMod.createDragController({
    doc,
    containerEl: player,
    overlayEl: overlay,
    boxEl: box,
    handleEl: handle,
    playerType: "standard",
    safeBounds: { left: 10, top: 10, right: 10, bottom: 20 },
    onCommit: (pos) => committed.push(pos),
  });

  // 1) Pointerdown on subtitle text does NOT start drag (preserves text selection)
  subText.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 450, clientY: 430 }));
  assert.equal(ctrl.isDragging(), false);

  // 2) Pointerdown on handle (or icon inside handle) starts drag and clamps inside bounds
  handleIcon.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 500, clientY: 430 }));
  assert.equal(ctrl.isDragging(), true);

  // Drag far beyond top-left (-2000px, -2000px) -> must clamp to safe bounds
  window.dispatchEvent(new window.PointerEvent("pointermove", { pointerId: 1, clientX: -1500, clientY: -1500 }));
  const clampedMin = ctrl.getPosition();
  // minX = 10 + 200/2 = 110 -> 11%, minY = 10 + 60/2 = 40 -> 8%
  assert.equal(clampedMin.xPct, 11);
  assert.equal(clampedMin.yPct, 8);
  assert.equal(overlay.style.getPropertyValue("--sw-x-pct"), "11%");
  assert.equal(overlay.style.getPropertyValue("--sw-y-pct"), "8%");

  // Drag far beyond bottom-right (+2000px, +2000px) -> must clamp to max bounds
  window.dispatchEvent(new window.PointerEvent("pointermove", { pointerId: 1, clientX: 2500, clientY: 2500 }));
  const clampedMax = ctrl.getPosition();
  // maxX = 1000 - 10 - 100 = 890 -> 89%, maxY = 500 - 20 - 30 = 450 -> 90%
  assert.equal(clampedMax.xPct, 89);
  assert.equal(clampedMax.yPct, 90);

  window.dispatchEvent(new window.PointerEvent("pointerup", { pointerId: 1 }));
  assert.equal(ctrl.isDragging(), false);
  assert.equal(committed.length, 1);

  // 3) Keyboard arrows on handle move position; arrows on text do not
  subText.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  assert.equal(ctrl.getPosition().xPct, 89);

  handle.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  assert.equal(ctrl.getPosition().xPct, 87);
  handle.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowUp", shiftKey: true, bubbles: true }));
  assert.equal(ctrl.getPosition().yPct, 82);

  // 4) Reset restores default standard position (50%, 86%)
  const defaults = layoutMod.resetToDefaults();
  assert.deepEqual(defaults.positions.standard, { xPct: 50, yPct: 86 });
  assert.deepEqual(defaults.positions.shorts, { xPct: 42, yPct: 72 });
  const resetOnlyPos = layoutMod.resetPosition({ positions: { standard: clampedMax, shorts: { xPct: 20, yPct: 30 } } }, "standard");
  assert.deepEqual(resetOnlyPos.positions.standard, { xPct: 50, yPct: 86 });
  assert.deepEqual(resetOnlyPos.positions.shorts, { xPct: 20, yPct: 30 });

  ctrl.destroy();
});

test("#254 hideNativeCaptions scopes ONLY to active player when ready and restores on disable", () => {
  const dom = new JSDOM(`
    <div id="p1" class="html5-video-player">
      <button class="ytp-subtitles-button" aria-pressed="false"></button>
    </div>
    <div id="p2" class="html5-video-player">
      <button class="ytp-subtitles-button" aria-pressed="false"></button>
    </div>
  `);
  const { document } = dom.window;
  const p1 = document.getElementById("p1");
  const p2 = document.getElementById("p2");
  const btn1 = p1.querySelector(".ytp-subtitles-button");
  const btn2 = p2.querySelector(".ytp-subtitles-button");

  for (const b of [btn1, btn2]) {
    b.addEventListener("click", () => {
      b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") === "true" ? "false" : "true");
    });
  }

  // Not ready -> must NOT hide native captions
  assert.equal(layoutMod.hideNativeCaptions(p1, false), false);
  assert.equal(p1.classList.contains(layoutMod.NATIVE_CC_HIDE_CLASS), false);

  // Request CC toggle programmatically, then hide when ready
  assert.equal(layoutMod.requestNativeCaptionsToggle(p1, btn1), true);
  assert.equal(btn1.getAttribute("aria-pressed"), "true");
  assert.equal(layoutMod.hideNativeCaptions(p1, true), true);
  assert.equal(p1.classList.contains(layoutMod.NATIVE_CC_HIDE_CLASS), true);
  assert.equal(p2.classList.contains(layoutMod.NATIVE_CC_HIDE_CLASS), false);
  assert.equal(document.documentElement.classList.contains(layoutMod.NATIVE_CC_HIDE_CLASS), false);

  // Restore on disable -> removes class AND restores user's original false state
  assert.equal(layoutMod.restoreNativeCaptions(p1), true);
  assert.equal(p1.classList.contains(layoutMod.NATIVE_CC_HIDE_CLASS), false);
  assert.equal(btn1.getAttribute("aria-pressed"), "false");

  // If user manually toggled CC while active, restoreNativeCaptions does NOT override user's choice
  layoutMod.requestNativeCaptionsToggle(p2, btn2);
  layoutMod.hideNativeCaptions(p2, true);
  btn2.click(); // user turns CC off manually
  btn2.click(); // user turns CC back on manually
  layoutMod.restoreNativeCaptions(p2);
  assert.equal(p2.classList.contains(layoutMod.NATIVE_CC_HIDE_CLASS), false);
  assert.equal(btn2.getAttribute("aria-pressed"), "true");
});

test("#254 WCAG contrast checker flags low contrast and accepts high contrast", () => {
  assert.equal(layoutMod.hasLowContrast("#777777", "#888888"), true);
  assert.equal(layoutMod.hasLowContrast("#ffffff", "#080808"), false);

  const lowLayout = layoutMod.createDefaultLayout({
    displayMode: "bilingual",
    originalColor: "#555555",
    translatedColor: "#666666",
    bgColor: "#444444",
    bgOpacity: 100,
  });
  const badRes = layoutMod.evaluateLayoutContrast(lowLayout);
  assert.equal(badRes.ok, false);
  assert.equal(badRes.warnings.length, 2);
  assert.equal(badRes.warnings[0].code, "LOW_CONTRAST_ORIGINAL");
  assert.equal(badRes.warnings[1].code, "LOW_CONTRAST_TRANSLATED");

  const dom = new JSDOM(`<div id="preview"></div>`);
  const preview = layoutMod.renderPreview(dom.window.document.getElementById("preview"), lowLayout, { locale: "en" });
  assert.equal(preview.contrast.ok, false);
  const warnEl = dom.window.document.querySelector(".sw-contrast-warning");
  assert.ok(warnEl && warnEl.hidden === false);
  assert.match(warnEl.textContent, /Low contrast/i);

  const goodRes = layoutMod.evaluateLayoutContrast(layoutMod.createDefaultLayout({ displayMode: "bilingual", bgOpacity: 95 }));
  assert.equal(goodRes.ok, true);
  assert.equal(goodRes.warnings.length, 0);
});

// ============================================================================
// #263: YouTube Shorts Adapter
// ============================================================================

test("#263 Shorts switching across 20 simulated Shorts aborts stale requests, keeps <=1 active, ignores preloaded, computes safe bounds & preserves watch config", () => {
  const dom = new JSDOM(`<div id="shorts-container"></div>`, {
    url: "https://www.youtube.com/shorts/SHORT_0000",
  });
  const { window } = dom;
  const doc = window.document;
  const container = doc.getElementById("shorts-container");

  // Create 20 simulated Short renderers plus an offscreen preloaded inactive renderer
  const renderers = [];
  for (let i = 0; i < 20; i++) {
    const id = `SHORT_${String(i).padStart(4, "0")}`;
    const r = doc.createElement("ytd-reel-video-renderer");
    r.setAttribute("video-id", id);
    const player = doc.createElement("div");
    player.id = "shorts-player";
    const video = doc.createElement("video");
    const actions = doc.createElement("div");
    actions.id = "actions";
    actions.getBoundingClientRect = () => ({ left: 325, top: 200, right: 395, bottom: 560, width: 70, height: 360 });
    const overlayMeta = doc.createElement("div");
    overlayMeta.id = "overlay";
    overlayMeta.getBoundingClientRect = () => ({ left: 12, top: 570, right: 320, bottom: 710, width: 308, height: 140 });

    r.appendChild(player);
    r.appendChild(video);
    r.appendChild(actions);
    r.appendChild(overlayMeta);
    r.getBoundingClientRect = () => ({ left: 0, top: 0, right: 405, bottom: 720, width: 405, height: 720 });
    container.appendChild(r);
    renderers.push(r);
  }

  const preloaded = doc.createElement("ytd-reel-video-renderer");
  preloaded.setAttribute("video-id", "PRELOAD_9999");
  preloaded.getBoundingClientRect = () => ({ left: 0, top: 1400, right: 405, bottom: 2120, width: 405, height: 720 });
  container.appendChild(preloaded);

  let cancelAllCalls = 0;
  let abortLookupCalls = 0;
  let closeDictCalls = 0;
  let closeTrCalls = 0;
  let stopLoopCalls = 0;
  const signals = [];
  const activatedIds = [];

  const adapter = new shortsMod.ShortsAdapter({
    document: doc,
    window,
    layoutApi: layoutMod,
    captionLoader: {
      cancelAll() {
        cancelAllCalls += 1;
      },
      navigate() {},
    },
    onAbortLookup: () => { abortLookupCalls += 1; },
    onCloseDictionary: () => { closeDictCalls += 1; },
    onCloseTranscript: () => { closeTrCalls += 1; },
    onStopLoop: () => { stopLoopCalls += 1; },
  });

  adapter.onShortChanged((payload) => {
    signals.push(payload.signal);
    activatedIds.push(payload.videoId);
  });

  // Preloaded inactive Short must be ignored (even before any Short is marked active)
  assert.equal(adapter.extractVideoId(preloaded), "");
  assert.equal(adapter.shouldHandleTimedtext("https://www.youtube.com/api/timedtext?v=PRELOAD_9999", preloaded), false);
  dom.reconfigure({ url: "https://www.youtube.com/shorts" });
  assert.equal(adapter.evaluateActiveShort(), null);
  dom.reconfigure({ url: "https://www.youtube.com/shorts/SHORT_0000" });

  // Switch across all 20 Shorts sequentially
  for (let i = 0; i < 20; i++) {
    for (let j = 0; j < 20; j++) {
      if (j === i) renderers[j].setAttribute("is-active", "");
      else renderers[j].removeAttribute("is-active");
    }
    const res = adapter.evaluateActiveShort();
    assert.ok(res);
    assert.equal(res.videoId, `SHORT_${String(i).padStart(4, "0")}`);
    assert.equal(doc.querySelectorAll("ytd-reel-video-renderer[is-active]").length, 1);

    // Every previous AbortSignal must be aborted, only latest active
    for (let k = 0; k < i; k++) {
      assert.equal(signals[k].aborted, true, `Signal ${k} must be aborted after switching to Short ${i}`);
    }
    assert.equal(signals[i].aborted, false);
  }

  assert.equal(activatedIds.length, 20);
  assert.equal(cancelAllCalls, 19);
  assert.equal(abortLookupCalls, 19);
  assert.equal(closeDictCalls, 19);
  assert.equal(closeTrCalls, 19);
  assert.equal(stopLoopCalls, 19);

  // Preloaded Short timedtext request while Short 19 is active must still be rejected
  assert.equal(adapter.shouldHandleTimedtext("https://www.youtube.com/api/timedtext?v=PRELOAD_9999", preloaded), false);
  assert.equal(adapter.shouldHandleTimedtext("https://www.youtube.com/api/timedtext?v=SHORT_0019", renderers[19]), true);

  // Vertical safe bounds avoid right #actions (left=325 -> rightInset >= 88) & bottom #overlay (top=570 -> bottomInset >= 158)
  const bounds = adapter.getSafeBounds(renderers[19]);
  assert.ok(bounds.right >= 88, `Expected right inset >= 88, got ${bounds.right}`);
  assert.ok(bounds.bottom >= 158, `Expected bottom inset >= 158, got ${bounds.bottom}`);
  assert.ok(bounds.xMaxPct < 80);
  assert.ok(bounds.yMaxPct < 80);

  // Preserves standard watch config when moving Shorts position & returning from /shorts to /watch
  let sharedLayout = layoutMod.createDefaultLayout({
    displayMode: "bilingual",
    translatedFontSize: 26,
  });
  sharedLayout = layoutMod.setPosition(sharedLayout, "standard", { xPct: 52, yPct: 84 });
  const movedShorts = adapter.setPosition({ xPct: 99, yPct: 99 }, sharedLayout);
  sharedLayout = movedShorts.layout;
  assert.ok(movedShorts.position.xPct <= bounds.xMaxPct);
  assert.ok(movedShorts.position.yPct <= bounds.yMaxPct);
  assert.deepEqual(layoutMod.getPosition(sharedLayout, "standard"), { xPct: 52, yPct: 84 });
  assert.equal(sharedLayout.displayMode, "bilingual");
  assert.equal(sharedLayout.translatedFontSize, 26);

  // Returning to /watch aborts Shorts session without touching standard config
  renderers[19].removeAttribute("is-active");
  dom.reconfigure({ url: "https://www.youtube.com/watch?v=WATCH_1234" });
  assert.equal(adapter.isShortsPage(), false);
  assert.equal(adapter.evaluateActiveShort(), null);
  assert.equal(signals[19].aborted, true);
  assert.deepEqual(layoutMod.getPosition(sharedLayout, "standard"), { xPct: 52, yPct: 84 });

  adapter.dispose();
});

// ============================================================================
// #264: Embed, Concurrent Frames, Fullscreen Re-Anchoring & Compact Mode
// ============================================================================

test("#264 Embed timedtext origin allowlist, two concurrent frame isolation, compact mode & blocked fallback", () => {
  // Timedtext origin allowlist
  assert.equal(embedMod.isAllowedTimedtextUrl("https://www.youtube.com/api/timedtext?v=abc123&lang=en"), true);
  assert.equal(embedMod.isAllowedTimedtextUrl("https://www.youtube-nocookie.com/api/timedtext?v=abc123&lang=en"), true);
  assert.equal(embedMod.isAllowedTimedtextUrl("https://evil.example/api/timedtext?v=abc123&lang=en"), false);
  assert.equal(embedMod.isAllowedTimedtextUrl("https://www.youtube.com.evil.example/api/timedtext?v=abc123"), false);
  assert.equal(embedMod.isAllowedTimedtextUrl("http://www.youtube.com/api/timedtext?v=abc123"), false);
  assert.equal(embedMod.isAllowedTimedtextUrl("https://www.youtube.com/watch?v=abc123"), false);

  // Two concurrent embed frames have completely isolated state
  const domA = new JSDOM(`<div id="movie_player"></div>`, { url: "https://www.youtube.com/embed/VID_FRAME_A" });
  const domB = new JSDOM(`<div id="movie_player"></div>`, { url: "https://www.youtube-nocookie.com/embed/VID_FRAME_B" });

  const adapterA = new embedMod.PlayerAdapter({ document: domA.window.document, window: domA.window });
  const adapterB = new embedMod.PlayerAdapter({ document: domB.window.document, window: domB.window });

  assert.equal(adapterA.getFrameContext().isEmbed, true);
  assert.equal(adapterA.getFrameContext().isNoCookie, false);
  assert.equal(adapterB.getFrameContext().isEmbed, true);
  assert.equal(adapterB.getFrameContext().isNoCookie, true);
  assert.notEqual(adapterA.frameId, adapterB.frameId);

  adapterA.setScopedState("cues", ["A1", "A2"]);
  adapterB.setScopedState("cues", ["B1"]);
  assert.deepEqual(adapterA.getScopedState("cues"), ["A1", "A2"]);
  assert.deepEqual(adapterB.getScopedState("cues"), ["B1"]);
  adapterA.clearScopedState();
  assert.equal(adapterA.getScopedState("cues"), undefined);
  assert.deepEqual(adapterB.getScopedState("cues"), ["B1"]);

  // Compact mode on narrow frame
  const overlayA = domA.window.document.createElement("div");
  const playerA = domA.window.document.getElementById("movie_player");
  playerA.appendChild(overlayA);
  adapterA.attachOverlay(overlayA, playerA, null);

  const compactInfo = adapterA.measureAndApplyCompact({ width: 320, height: 220 });
  assert.equal(compactInfo.isCompact, true);
  assert.equal(overlayA.classList.contains("sw-compact"), true);
  assert.equal(overlayA.getAttribute("data-sw-compact"), "true");

  const normalInfo = adapterA.measureAndApplyCompact({ width: 800, height: 450 });
  assert.equal(normalInfo.isCompact, false);
  assert.equal(overlayA.classList.contains("sw-compact"), false);

  // Blocked iframe on third-party host page shows "Open on YouTube" fallback banner
  const hostDom = new JSDOM(`
    <div id="host">
      <iframe id="blocked-frame" src="https://www.youtube.com/embed/BLOCKED_123" sandbox="allow-scripts"></iframe>
    </div>
  `, { url: "https://blog.example.com/article" });
  const hostDoc = hostDom.window.document;
  const hostAdapter = new embedMod.PlayerAdapter({ document: hostDoc, window: hostDom.window });
  const iframe = hostDoc.getElementById("blocked-frame");
  assert.equal(hostAdapter.canAccessFrame(iframe), false);
  const banner = hostAdapter.renderFallbackBanner(hostDoc.getElementById("host"), iframe, "en");
  assert.ok(banner);
  const link = banner.querySelector(".sw-embed-fallback-link");
  assert.ok(link);
  assert.equal(link.textContent, "Open on YouTube");
  assert.equal(link.getAttribute("href"), "https://www.youtube.com/watch?v=BLOCKED_123");
  hostAdapter.dispose();

  adapterA.dispose();
  adapterB.dispose();
});

test("#264 Fullscreen re-anchoring preserves DOM anchoring, scoped state, and focus across 10 cycles", () => {
  const dom = new JSDOM(`
    <div id="player" class="html5-video-player">
      <div id="overlay">Sub</div>
      <div id="controls"><button id="ctrl-btn" type="button">CC</button></div>
    </div>
    <div id="fs-root"></div>
  `, { url: "https://www.youtube.com/embed/FS_VID_1" });
  const { window } = dom;
  const doc = window.document;
  const player = doc.getElementById("player");
  const overlay = doc.getElementById("overlay");
  const controls = doc.getElementById("controls");
  const ctrlBtn = doc.getElementById("ctrl-btn");
  const fsRoot = doc.getElementById("fs-root");

  let currentFs = null;
  Object.defineProperty(doc, "fullscreenElement", {
    configurable: true,
    get: () => currentFs,
  });

  const adapter = new embedMod.PlayerAdapter({ document: doc, window });
  adapter.attachOverlay(overlay, player, controls);
  adapter.setScopedState("session", { cueIndex: 7 });

  ctrlBtn.focus();
  assert.equal(doc.activeElement, ctrlBtn);

  for (let i = 0; i < 10; i++) {
    // Enter fullscreen
    currentFs = fsRoot;
    doc.dispatchEvent(new window.Event("fullscreenchange"));
    assert.equal(fsRoot.contains(overlay), true, `Cycle ${i} enter: overlay in fsRoot`);
    assert.equal(fsRoot.contains(controls), true, `Cycle ${i} enter: controls in fsRoot`);
    assert.deepEqual(adapter.getScopedState("session"), { cueIndex: 7 });
    assert.equal(doc.activeElement, ctrlBtn, `Cycle ${i} enter: focus must stay on ctrlBtn`);

    // Exit fullscreen
    currentFs = null;
    doc.dispatchEvent(new window.Event("fullscreenchange"));
    assert.equal(player.contains(overlay), true, `Cycle ${i} exit: overlay restored to player`);
    assert.equal(player.contains(controls), true, `Cycle ${i} exit: controls restored to player`);
    assert.deepEqual(adapter.getScopedState("session"), { cueIndex: 7 });
    assert.equal(doc.activeElement, ctrlBtn, `Cycle ${i} exit: focus must stay on ctrlBtn`);
  }

  adapter.dispose();
});

// ============================================================================
// #256 & #266: Server Fallback, Error Cooldowns, Worker Restart & Desktop Bridge
// ============================================================================

test("#256 & #266 server fallback requires explicit allowOnlineFallback consent and handles 1.5s desktop timeout + 401/429/503 cooldowns", async () => {
  let serverCalls = 0;
  let nowMs = 1_000_000;

  // 1) Opt-out (default): desktop fails -> NEVER calls server
  const transportNoConsent = new transportMod.TranslationTransport({
    locale: "en",
    preferredRoute: transportMod.ROUTES.DESKTOP,
    allowOnlineFallback: false,
    now: () => nowMs,
    desktopTranslate: async () => ({ ok: false, state: "not_running", error: "timeout" }),
    serverTranslate: async () => {
      serverCalls += 1;
      return { ok: true, items: [{ id: "1", translated: "Xin chào" }] };
    },
  });

  const deniedRes = await transportNoConsent.translateBatch({
    target: "vi",
    items: [{ id: "1", text: "Hello" }],
  });
  assert.equal(deniedRes.ok, false);
  assert.equal(deniedRes.fallbackBlockedByPolicy, true);
  assert.equal(deniedRes.showRetryDesktop, true);
  assert.equal(serverCalls, 0, "Must NEVER send captions to server without allowOnlineFallback consent");

  // 2) Opt-in: real 1.5s DesktopBridgeClient timeout triggers fallback + non-blocking notice + Retry Desktop
  const desktopClient = new desktopMod.DesktopBridgeClient({
    token: "tok_desktop_123",
    timeoutMs: 40, // verify default constant is 1500ms separately below
    permissionsApi: { contains: async () => true, request: async () => true },
    fetchFn: (url, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });
  assert.equal(desktopMod.REQUEST_TIMEOUT_MS, 1500);

  const transportWithConsent = new transportMod.TranslationTransport({
    locale: "en",
    preferredRoute: transportMod.ROUTES.DESKTOP,
    allowOnlineFallback: true,
    now: () => nowMs,
    desktopTranslate: (args) => desktopClient.translateBatch({ target: args.target, items: args.items, signal: args.signal }),
    serverTranslate: async () => {
      serverCalls += 1;
      return { ok: true, items: [{ id: "1", translated: "Xin chào" }], remaining: 99, limit: 100 };
    },
  });

  const fallbackRes = await transportWithConsent.translateBatch({
    target: "vi",
    items: [{ id: "1", text: "Hello" }],
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.fallbackUsed, true);
  assert.equal(desktopClient.state, "not_running");
  assert.equal(desktopClient.lastError, "timeout");
  assert.equal(serverCalls, 1);
  assert.equal(transportWithConsent.getStatus().fallbackNotice.active, true);
  assert.equal(transportWithConsent.getStatus().fallbackNotice.showRetryDesktop, true);

  await transportWithConsent.retryDesktop();
  assert.equal(transportWithConsent.getStatus().fallbackNotice, null);
  assert.equal(transportWithConsent.getStatus().preferredRoute, transportMod.ROUTES.DESKTOP);

  // 3) Distinct 401 / 429 / 503 states without spamming
  let nextStatus = 401;
  let errorServerCalls = 0;
  const errTransport = new transportMod.TranslationTransport({
    preferredRoute: transportMod.ROUTES.SERVER,
    now: () => nowMs,
    serverTranslate: async () => {
      errorServerCalls += 1;
      if (nextStatus === 401) return { ok: false, status: 401, error: "unauthorized" };
      if (nextStatus === 429) return { ok: false, status: 429, error: "quota_exceeded", retry_after: 30, remaining: 0, limit: 50 };
      return { ok: false, status: 503, error: "upstream_unavailable", retry_after: 20 };
    },
  });

  await errTransport.translateBatch({ target: "vi", items: [{ id: "1", text: "Hi" }] });
  assert.equal(errTransport.getStatus().errorState.status, 401);
  assert.equal(errTransport.getStatus().errorState.code, "unauthorized");

  nextStatus = 429;
  await errTransport.translateBatch({ target: "vi", items: [{ id: "1", text: "Hi" }] });
  assert.equal(errTransport.getStatus().errorState.status, 429);
  assert.equal(errTransport.getStatus().errorState.code, "quota_exceeded");
  const callsAfter429 = errorServerCalls;
  const blocked429 = await errTransport.translateBatch({ target: "vi", items: [{ id: "1", text: "Hi" }] });
  assert.equal(blocked429.cooldownActive, true);
  assert.equal(errorServerCalls, callsAfter429, "429 cooldown must prevent request spamming");

  nowMs += 31_000;
  nextStatus = 503;
  await errTransport.translateBatch({ target: "vi", items: [{ id: "1", text: "Hi" }] });
  assert.equal(errTransport.getStatus().errorState.status, 503);
  assert.equal(errTransport.getStatus().errorState.code, "upstream_unavailable");
  const callsAfter503 = errorServerCalls;
  const blocked503 = await errTransport.translateBatch({ target: "vi", items: [{ id: "1", text: "Hi" }] });
  assert.equal(blocked503.cooldownActive, true);
  assert.equal(errorServerCalls, callsAfter503, "503 cooldown must prevent request spamming");
});

test("#256 & #266 MV3 background worker restart reloads persisted state and keeps tokens out of responses", async () => {
  const { storage, localMap, syncMap } = createMockChromeStorage();
  const mockFetch = async (url, init) => {
    if (String(url).endsWith("/pair")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, version: "0.1.44", platform: "windows", token: "SECRET_DESKTOP_TOK" }),
      };
    }
    if (String(url).endsWith("/health")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, version: "0.1.44", platform: "windows", paired: true }),
      };
    }
    if (String(url).endsWith("/auth/verify")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, token: "SECRET_ACCOUNT_JWT", signed_out: 0 }),
      };
    }
    if (String(url).endsWith("/me")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ email: "user@example.com", plan: "pro", remaining: 100 }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  // Worker lifecycle 1
  const worker1 = backgroundMod.createBackgroundHandler({
    storage,
    fetchFn: mockFetch,
    permissionsApi: { contains: async () => true, request: async () => true },
  });

  await worker1.handleMessage({
    type: "SETTINGS_UPDATE",
    tabId: 42,
    patch: { target: "ja", bilingual: true, allowOnlineFallback: true },
  });
  await worker1.handleMessage({ type: "TAB_STATE_SET", tabId: 42, state: { enabled: false } });
  const pairRes = await worker1.handleMessage({ type: "DESKTOP_PAIR", code: "123456" });
  const authRes = await worker1.handleMessage({ type: "AUTH_VERIFY", email: "user@example.com", code: "654321" });

  // Tokens stored ONLY in trusted local storage, NEVER in sync or returned to callers
  assert.equal(localMap.get(backgroundMod.TRUSTED_KEYS.DESKTOP_TOKEN), "SECRET_DESKTOP_TOK");
  assert.equal(localMap.get(backgroundMod.TRUSTED_KEYS.AUTH_TOKEN), "SECRET_ACCOUNT_JWT");
  assert.equal(JSON.stringify(pairRes).includes("SECRET_DESKTOP_TOK"), false);
  assert.equal(JSON.stringify(authRes).includes("SECRET_ACCOUNT_JWT"), false);
  assert.equal(JSON.stringify(Array.from(syncMap.entries())).includes("SECRET_"), false);

  // Worker lifecycle 2 (simulated service worker termination + restart on same chrome.storage)
  const worker2 = backgroundMod.createBackgroundHandler({
    storage,
    fetchFn: mockFetch,
    permissionsApi: { contains: async () => true, request: async () => true },
  });

  const initRes = await worker2.handleMessage({ type: "POPUP_INIT", tabId: 42 });
  assert.equal(initRes.ok, true);
  assert.equal(initRes.config.target, "ja");
  assert.equal(initRes.config.bilingual, true);
  assert.equal(initRes.config.allowOnlineFallback, true);
  assert.equal(initRes.config.enabled, false);
  assert.equal(initRes.authState.signedIn, true);
  assert.equal(initRes.authState.email, "user@example.com");
  assert.equal(initRes.desktopStatus.state, "paired");
  assert.equal(JSON.stringify(initRes).includes("SECRET_"), false);
});

test("#266 DesktopBridgeClient handles all states (unpaired, paired, not_running, update_required, unreachable, unsupported_os), unpair, revoke & openSwipelateApp", async () => {
  let tokenStore = null;
  let permGranted = false;
  let hostOs = "win";
  let nextHealth = { ok: true, status: 200, data: { ok: true, version: "0.1.44", platform: "windows", paired: false } };
  let nextPair = { ok: true, status: 200, data: { ok: true, version: "0.1.44", platform: "windows", token: "dtok" } };
  let nextTranslate = { ok: true, status: 200, data: { ok: true, engine: "google", items: [{ id: "1", translated: "Chào" }] } };
  let deepLinksOpened = [];

  const client = new desktopMod.DesktopBridgeClient({
    chrome: { runtime: { getPlatformInfo: (cb) => cb({ os: hostOs }) } },
    permissionsApi: {
      contains: async () => permGranted,
      request: async () => permGranted,
    },
    getToken: async () => tokenStore,
    setToken: async (t) => { tokenStore = t || null; },
    openDeepLink: (url) => { deepLinksOpened.push(url); },
    fetchFn: async (url) => {
      if (url.endsWith("/health")) {
        if (nextHealth instanceof Error) throw nextHealth;
        return { ok: nextHealth.ok, status: nextHealth.status, json: async () => nextHealth.data };
      }
      if (url.endsWith("/pair")) {
        if (nextPair instanceof Error) throw nextPair;
        return { ok: nextPair.ok, status: nextPair.status, json: async () => nextPair.data };
      }
      if (url.endsWith("/translate")) {
        if (nextTranslate instanceof Error) throw nextTranslate;
        return { ok: nextTranslate.ok, status: nextTranslate.status, json: async () => nextTranslate.data };
      }
      if (url.endsWith("/unpair")) {
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });

  // Unpaired without permission -> unpaired
  assert.equal((await client.checkHealth()).state, "unpaired");

  // Denied permission on pair -> unreachable
  const deniedPair = await client.pair("123456");
  assert.equal(deniedPair.ok, false);
  assert.equal(deniedPair.state, "unreachable");

  // Grant permission + pair -> paired
  permGranted = true;
  const okPair = await client.pair("123456");
  assert.equal(okPair.ok, true);
  assert.equal(okPair.state, "paired");
  assert.equal(tokenStore, "dtok");

  nextHealth = { ok: true, status: 200, data: { ok: true, version: "0.1.44", platform: "windows", paired: true } };
  assert.equal((await client.checkHealth()).state, "paired");

  // Update required (< 0.1.44)
  nextHealth = { ok: true, status: 200, data: { ok: true, version: "0.1.40", platform: "windows", paired: true } };
  assert.equal((await client.checkHealth()).state, "update_required");

  // Not running (ECONNREFUSED)
  nextHealth = new Error("Failed to fetch");
  assert.equal((await client.checkHealth()).state, "not_running");

  // Unsupported OS (macOS)
  hostOs = "mac";
  assert.equal((await client.checkHealth()).state, "unsupported_os");
  hostOs = "win";

  // Token revoked (401 during translateBatch) -> clears token & enters unpaired
  nextTranslate = { ok: false, status: 401, data: { error: "unauthorized" } };
  const revoked = await client.translateBatch({ target: "vi", items: [{ id: "1", text: "Hello" }] });
  assert.equal(revoked.ok, false);
  assert.equal(revoked.state, "unpaired");
  assert.equal(revoked.error, "token_revoked");
  assert.equal(tokenStore, null);

  // Pair then explicit unpair
  await client.pair("654321");
  assert.equal(tokenStore, "dtok");
  await client.unpair();
  assert.equal(client.state, "unpaired");
  assert.equal(tokenStore, null);

  // openSwipelateApp never claims running proof
  const launchRes = await client.openSwipelateApp();
  assert.equal(launchRes.launched, true);
  assert.equal(launchRes.verifiedRunning, false);
  assert.deepEqual(deepLinksOpened, ["swipelate://open"]);
});

// ============================================================================
// #257: Dictionary Tokenizer, Debounced Hover, Stale Guard, XSS Safety, Pause & Esc
// ============================================================================

test("#257 tokenizeCueText handles contractions, accented Vietnamese, CJK & punctuation", () => {
  for (const useSegmenter of [true, false]) {
    const enTokens = dictionaryMod.tokenizeCueText("Wait, I don't know!", "en", { useSegmenter });
    const enWords = enTokens.filter((t) => t.isWord).map((t) => t.word);
    assert.ok(enWords.includes("don't"), `Expected "don't" intact (useSegmenter=${useSegmenter}): ${JSON.stringify(enWords)}`);
    assert.deepEqual(enWords, ["Wait", "I", "don't", "know"]);

    const viTokens = dictionaryMod.tokenizeCueText("Xin chào tiếng Việt!", "vi", { useSegmenter });
    const viWords = viTokens.filter((t) => t.isWord).map((t) => t.word);
    assert.deepEqual(viWords, ["Xin", "chào", "tiếng", "Việt"]);

    const cjkTokens = dictionaryMod.tokenizeCueText("日本語テスト。", "ja", { useSegmenter });
    const cjkWords = cjkTokens.filter((t) => t.isWord).map((t) => t.word);
    assert.ok(cjkWords.length >= 1);
    assert.equal(cjkTokens.some((t) => !t.isWord && t.text === "。"), true);
  }
});

test("#257 20 rapid hovers debounce to 1 lookup, stale response discarded, XSS textContent-safe, pauseOwner & Esc focus restore", async () => {
  const dom = new JSDOM(`<!DOCTYPE html><html><body><div id="cue"></div></body></html>`);
  const { window } = dom;
  const doc = window.document;
  const cueEl = doc.getElementById("cue");
  const video = createMockVideo({ paused: false });

  let lookupCalls = [];
  const pendingResolvers = new Map();

  const dict = new dictionaryMod.DictionaryController({
    document: doc,
    window,
    video,
    hoverLookup: true,
    hoverDelayMs: 60, // short enough for fast test, tests exact debounce semantics
    lookupWord: (word) => {
      lookupCalls.push(word);
      return new Promise((resolve) => {
        pendingResolvers.set(word, resolve);
      });
    },
    translateWord: async (word) => `tr(${word})`,
  });

  // Render 20 words + XSS payload word
  const twentyWords = Array.from({ length: 20 }, (_, i) => `word${i}`).join(" ");
  const buttons = dict.renderInteractiveCue(cueEl, twentyWords, { sourceLang: "en", targetLang: "vi" });
  assert.equal(buttons.length, 20);

  // Rapidly hover over all 20 words without waiting for debounce
  for (let i = 0; i < 20; i++) {
    buttons[i].dispatchEvent(new window.MouseEvent("mouseenter"));
  }
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(lookupCalls.length, 1, `Expected 1 debounced lookup for 20 rapid hovers, got ${lookupCalls.length}`);
  assert.equal(lookupCalls[0], "word19");
  pendingResolvers.get("word19")({ word: "word19", definitions: [{ pos: "noun", terms: [{ definition: "d19" }] }] });
  await new Promise((r) => setTimeout(r, 10));

  // Verify default hover delay is 350ms
  assert.equal(dictionaryMod.DEFAULT_HOVER_DELAY_MS, 350);

  // Stale response guard: open word0 (slow), then open word1 (fast) before word0 resolves
  lookupCalls = [];
  pendingResolvers.clear();
  const p0 = dict.openWord({ word: "word0", triggerEl: buttons[0] });
  const p1 = dict.openWord({ word: "word1", triggerEl: buttons[1] });
  pendingResolvers.get("word1")({ word: "word1", definitions: [{ pos: "noun", terms: [{ definition: "newest" }] }] });
  await p1;
  pendingResolvers.get("word0")({ word: "word0", definitions: [{ pos: "noun", terms: [{ definition: "STALE_0" }] }] });
  await p0;
  assert.equal(dict._cardEl.querySelector(".sw-dict-headword").textContent, "word1");
  assert.equal(dict._cardEl.textContent.includes("STALE_0"), false);

  // Esc closes card and restores focus to trigger button, resuming video owned by dictionary
  assert.equal(video.paused, true);
  assert.equal(dict.pauseOwner, "dictionary");
  buttons[1].focus();
  doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(dict._cardEl.hidden, true);
  assert.equal(doc.activeElement, buttons[1], "Esc must restore focus to word trigger");
  assert.equal(video.paused, false, "Closing dictionary should resume video when dictionary owned pause");

  // pauseOwner must NOT resume if user manually toggled playback while card was open
  video.paused = false;
  const pPlay = dict.openWord({ word: "word2", triggerEl: buttons[2] });
  pendingResolvers.get("word2")({ word: "word2", definitions: [] });
  await pPlay;
  assert.equal(video.paused, true);
  assert.equal(dict.pauseOwner, "dictionary");
  video.play(); // user manually hits play
  video.pause(); // then user manually pauses
  assert.equal(dict.pauseOwner, null);
  dict.close({ restoreFocus: false });
  assert.equal(video.paused, true, "Must not auto-resume after user toggled play/pause");

  // XSS safety: raw HTML strings rendered solely via textContent (no <img> or <script> created)
  const xssStr = `<img src=x onerror=alert(1)><script>window.__xss=true</script>`;
  const xssButtons = dict.renderInteractiveCue(cueEl, xssStr, { sourceLang: "en", targetLang: "vi" });
  assert.equal(cueEl.querySelectorAll("img, script").length, 0);
  const pXss = dict.openWord({
    word: xssStr,
    contextSentence: xssStr,
    triggerEl: xssButtons[0],
  });
  pendingResolvers.get(xssStr)({
    word: xssStr,
    phonetic: xssStr,
    definitions: [{ pos: "noun", terms: [{ definition: xssStr, example: xssStr }] }],
  });
  await pXss;
  assert.equal(dict._cardEl.querySelectorAll("img, script").length, 0);
  assert.equal(window.__xss, undefined);

  dict.destroy();
});

// ============================================================================
// #258: VocabStore, SM-2 Vectors, Paginated Sync & Account Isolation
// ============================================================================

test("#258 shared/flashcard-vectors.json keys, SM-2 & merge vectors match vocab.js", () => {
  for (const k of vectors.keys) {
    assert.equal(vocabMod.cardKey(k.front, k.to), k.expected);
    assert.equal(vocabMod.normalizeCardKey(k.to, k.front), k.expected);
  }
  for (const s of vectors.sm2) {
    assert.deepEqual(vocabMod.sm2Next(s.srs, s.grade, s.now), s.expected, s.name);
  }
  for (const m of vectors.merge) {
    const actual = vocabMod.mergeCard(m.local, m.remote);
    const { dirty: _dirty, ...comparable } = actual;
    assert.deepEqual(comparable, m.expected, m.name);
  }
});

test("#258 offline save -> restart -> online sync, duplicate preserves SRS, undo/tombstone, 450-card pagination, 401/429 & account switch guest prompt", async () => {
  const { storage, localMap, syncMap } = createMockChromeStorage();
  const storageAdapter = {
    async get(key) {
      const res = await storage.local.get(key);
      return res[key];
    },
    async set(key, value) {
      await storage.local.set({ [key]: value });
    },
  };

  // 1) Offline save -> restart -> sync produces 1 card matching canonical to|front key
  const storeOffline = new vocabMod.VocabStore({ storage: storageAdapter, scope: "alice@example.com", now: () => 1000 });
  await storeOffline.load("alice@example.com");
  const saved = await storeOffline.saveCard({
    front: "  Café ",
    back: "quán cà phê",
    from: "en",
    to: " VI ",
    srs: { reps: 2, ivl: 3, ease: 2.5, due: 5000, lapses: 0, last_reviewed_at: 2000 },
  });
  assert.equal(saved.card.key, "vi|café");

  // Duplicate save preserves SRS (both reject-duplicate and allowUpdate)
  const dup = await storeOffline.saveCard({ front: "café", to: "vi", back: "other" });
  assert.equal(dup.alreadySaved, true);
  assert.equal(dup.card.srs.reps, 2);
  const updated = await storeOffline.saveCard({ front: "café", to: "vi", back: "cà phê" }, { allowUpdate: true });
  assert.equal(updated.status, "updated");
  assert.equal(updated.card.srs.reps, 2);
  assert.equal(updated.card.srs.ivl, 3);

  // Restart store from persistent storage
  const storeRestarted = new vocabMod.VocabStore({ storage: storageAdapter, scope: "alice@example.com", now: () => 2000 });
  await storeRestarted.load("alice@example.com");
  assert.equal(storeRestarted.getActiveCount(), 1);
  assert.equal(storeRestarted.getPendingDirtyCount(), 1);

  const pushedBatches = [];
  const syncClient = new vocabMod.VocabSyncClient({
    apiBase: "https://api.example.test",
    now: () => 3000,
    fetchFn: async (_url, init) => {
      const body = JSON.parse(init.body);
      pushedBatches.push(body);
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        json: async () => ({ server_now: 3000, cards: [], has_more: false }),
      };
    },
  });
  const syncRes = await syncClient.sync(storeRestarted, { token: "tok_alice" });
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.pushed, 1);
  assert.equal(pushedBatches[0].cards[0].key, "vi|café");
  assert.equal(storeRestarted.getPendingDirtyCount(), 0);

  // 2) Undo & delete create tombstone
  const tempRes = await storeRestarted.saveCard({ front: "temp", back: "tạm", to: "vi" }, { now: 4000 });
  assert.equal(storeRestarted.hasCard("vi", "temp"), true);
  await storeRestarted.undoSave(tempRes.card.key, { now: 4100 });
  assert.equal(storeRestarted.hasCard("vi", "temp"), false);
  assert.ok(storeRestarted.getCard("vi", "temp").deleted_at > 0);

  await storeRestarted.removeCard("vi|café", { now: 4200 });
  assert.equal(storeRestarted.hasCard("vi", "café"), false);
  assert.equal(storeRestarted.getCard("vi", "café").deleted_at, 4200);

  // 3) 450-card paginated sync drains all pages (since, since_key, has_more)
  const remote450 = Array.from({ length: 450 }, (_, i) => ({
    key: `vi|w${String(i).padStart(3, "0")}`,
    front: `w${String(i).padStart(3, "0")}`,
    back: `nghĩa ${i}`,
    from: "en",
    to: "vi",
    created_at: 10000 + i,
    updated_at: 10000 + i,
    deleted_at: null,
    srs: null,
  }));
  const pageRequests = [];
  const paginatedClient = new vocabMod.VocabSyncClient({
    apiBase: "https://api.example.test",
    now: () => 50000,
    fetchFn: async (_url, init) => {
      const body = JSON.parse(init.body);
      pageRequests.push({ since: body.since, since_key: body.since_key || null });
      let start = 0;
      if (body.since_key) {
        const idx = remote450.findIndex((c) => c.key === body.since_key);
        start = idx >= 0 ? idx + 1 : 0;
      }
      const slice = remote450.slice(start, start + 200);
      const has_more = start + slice.length < remote450.length;
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        json: async () => ({ server_now: 50000, cards: slice, has_more }),
      };
    },
  });
  const pagedRes = await paginatedClient.sync(storeRestarted, { token: "tok_alice" });
  assert.equal(pagedRes.ok, true);
  assert.equal(pagedRes.pulled, 450);
  assert.equal(pagedRes.pages, 3);
  assert.equal(pageRequests[1].since_key, "vi|w199");
  assert.equal(pageRequests[2].since_key, "vi|w399");
  assert.equal(storeRestarted.getActiveCount(), 450);

  // 4) 401 preserves dirty queue & sets auth_required; 429 backs off
  await storeRestarted.saveCard({ front: "queuedWord", back: "từ chờ", to: "vi" }, { now: 60000 });
  let auth401Client = new vocabMod.VocabSyncClient({
    apiBase: "https://api.example.test",
    now: () => 60000,
    fetchFn: async () => ({ ok: false, status: 401, headers: new Map(), json: async () => ({ error: "expired" }) }),
  });
  const r401 = await auth401Client.sync(storeRestarted, { token: "bad" });
  assert.equal(r401.status, 401);
  assert.equal(r401.authRequired, true);
  assert.equal(storeRestarted.getSummary().syncStatus, "auth_required");
  assert.ok(storeRestarted.getPendingDirtyCount() >= 1, "401 must keep dirty queue intact");

  let rateFetchCount = 0;
  let rateNow = 70000;
  const r429Client = new vocabMod.VocabSyncClient({
    apiBase: "https://api.example.test",
    now: () => rateNow,
    fetchFn: async () => {
      rateFetchCount += 1;
      return {
        ok: false,
        status: 429,
        headers: new Map([["retry-after", "45"]]),
        json: async () => ({ error: "rate_limited" }),
      };
    },
  });
  const r429 = await r429Client.sync(storeRestarted, { token: "tok" });
  assert.equal(r429.status, 429);
  assert.equal(r429.retryAfterSeconds, 45);
  assert.equal(storeRestarted.getSummary().syncStatus, "rate_limited");
  const r429Second = await r429Client.sync(storeRestarted, { token: "tok" });
  assert.equal(r429Second.status, 429);
  assert.equal(rateFetchCount, 1, "429 backoff must block immediate retry");

  // 5) Account switch isolates stores, prompts before merging guest cards, and stores token ONLY in chrome.storage.local
  const guestStore = new vocabMod.VocabStore({ storage: storageAdapter, scope: "guest", now: () => 80000 });
  await guestStore.load("guest");
  await guestStore.saveCard({ front: "guestWord", back: "từ khách", to: "vi" });

  const accountDom = new JSDOM(`
    <div id="global-alert"></div>
    <section id="auth-card"></section>
    <section id="profile-card" hidden></section>
    <section id="guest-merge-card" hidden>
      <h2 id="guest-merge-heading"></h2>
      <p id="guest-merge-desc"></p>
      <button id="merge-guest-btn"></button>
      <button id="keep-guest-btn"></button>
    </section>
  `);
  const acctCtrl = new accountMod.AccountController({
    document: accountDom.window.document,
    window: accountDom.window,
    chrome: { storage: storage },
    vocabStore: guestStore,
    fetchFn: async (url) => {
      if (url.endsWith("/auth/verify")) {
        return { ok: true, status: 200, json: async () => ({ token: "SECRET_BOB_TOKEN", signed_out: 0 }) };
      }
      if (url.endsWith("/me")) {
        return { ok: true, status: 200, json: async () => ({ email: "bob@example.com", plan: "free" }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });
  acctCtrl.bindDom();
  const verifyRes = await acctCtrl.verifyOtp("bob@example.com", "123456");
  assert.equal(verifyRes.ok, true);
  acctCtrl.render();

  // Guest card isolated from bob, and guest merge card prompt is shown
  assert.equal(guestStore.hasCard("vi", "guestWord"), false);
  assert.equal(acctCtrl.guestMigration.hasGuestCards, true);
  assert.equal(accountDom.window.document.getElementById("guest-merge-card").hidden, false);

  // Token is ONLY in chrome.storage.local, NEVER in sync
  assert.equal(localMap.get(accountMod.AUTH_LOCAL_STORAGE_KEY).token, "SECRET_BOB_TOKEN");
  assert.equal(syncMap.size, 0);

  // Merging moves guest cards into Bob's store
  const merged = await acctCtrl.mergeGuestCards();
  assert.equal(merged.mergedCount, 1);
  assert.equal(guestStore.hasCard("vi", "guestWord"), true);
});

// ============================================================================
// #261: LearningController State Machine & ShortcutManager
// ============================================================================

test("#261 LearningController at 0.5x, 1x, 2x pauses once per cue (Space advances cleanly), loops within <=150ms, handles gaps/overlaps without negative seeks, & degrades Pro->Free", () => {
  const cues = [
    { id: "c1", start: 1000, end: 3000, text: "Cue 1" },
    // overlap with c3 and gap before c4
    { id: "c2", start: 3500, end: 5500, text: "Cue 2" },
    { id: "c3", start: 5000, end: 7000, text: "Cue 3" },
    { id: "c4", start: 9000, end: 11000, text: "Cue 4" },
  ];

  // Test pauseAtEnd once-per-cue at 0.5x, 1x, 2x playbackRate
  for (const rate of [0.5, 1, 2]) {
    const video = createMockVideo({ paused: false, playbackRate: rate });
    const ctrl = new learningMod.LearningController({
      video,
      cues,
      pauseAtEnd: true,
    });

    // Inside cue 1
    ctrl.onTick(1500);
    assert.equal(video.paused, false);
    assert.equal(ctrl.activeCueId, "c1");

    // Approach cue 1 end (within tolerance) -> pauses ONCE
    ctrl.onTick(2985);
    assert.equal(video.paused, true, `Must pause at cue end for rate=${rate}`);
    assert.equal(video.pauseCalls, 1);
    assert.equal(ctrl.pauseOwner, learningMod.PAUSE_OWNER.LEARNING);
    assert.equal(ctrl.pausedCueId, "c1");

    // Simulate Space key advancing cleanly (play)
    video.play();
    assert.equal(ctrl.pauseOwner, learningMod.PAUSE_OWNER.NONE);

    // Subsequent tick near cue 1 end must NOT re-pause on the same cue
    ctrl.onTick(2995);
    assert.equal(video.paused, false);
    assert.equal(video.pauseCalls, 1);

    // Move to gap (3200ms) -> no negative seek, clears activeCueId
    ctrl.onTick(3200);
    assert.ok(video.currentTime >= 0);

    // Cue 2 pauses once at end
    ctrl.onTick(3800);
    ctrl.onTick(5485);
    assert.equal(video.pauseCalls, 2);

    ctrl.destroy();
  }

  // Loop stays within cue bounds (<= 150ms tolerance) and never produces negative seeks
  const loopVideo = createMockVideo({ paused: false, currentTime: 0.2 });
  const loopCtrl = new learningMod.LearningController({
    video: loopVideo,
    cues: [{ id: "c0", start: 0, end: 1200, text: "Start" }, ...cues],
    loopCue: true,
  });

  // Gap / start edge prevCue never goes negative
  loopCtrl.prevCue();
  assert.ok(loopVideo.currentTime >= 0);

  // Move into cue c1 [1000, 3000], enable loop, then tick to cue end -> loops back within <=150ms of c1.start (1000)
  loopCtrl.onSeeking(1500);
  loopCtrl.setLoopCue(true);
  loopCtrl.onTick(1500); // cue c1 [1000, 3000]
  loopCtrl.onTick(2975); // triggers loop back to c1.start = 1000
  const seekedMs = loopVideo.currentTime * 1000;
  assert.ok(Math.abs(seekedMs - 1000) <= 150, `Loop seek ${seekedMs}ms outside 150ms tolerance of 1000ms`);

  // Pro repeat cycle degrades cleanly to Free on expiry / offline > 24h
  let nowMs = 1_000_000;
  const proVideo = createMockVideo({ paused: false });
  const proCtrl = new learningMod.LearningController({
    video: proVideo,
    cues,
    proCycleEnabled: true,
    proCycle: { repeatCount: 3, pauseBetweenMs: 0, hideTranslationUntilLast: true },
    now: () => nowMs,
    entitlement: { plan: "pro", proUntilMs: nowMs + 10_000 },
  });
  assert.equal(proCtrl.isProEffective(), true);
  assert.equal(proCtrl.getEffectiveCycleConfig().active, true);
  assert.equal(proCtrl.shouldHideTranslation(), true);

  // Expire proUntilMs -> degrades to Free without throwing
  nowMs += 20_000;
  assert.equal(proCtrl.isProEffective(), false);
  assert.equal(proCtrl.getEffectiveCycleConfig().active, false);
  assert.equal(proCtrl.shouldHideTranslation(), false);

  // Valid proUntilMs but offline cache > 24h -> degrades to Free
  const freshNow = 2_000_000;
  proCtrl.setEntitlement({ plan: "pro", proUntilMs: freshNow + 30 * 86_400_000 }, freshNow);
  nowMs = freshNow + learningMod.PRO_CACHE_TTL_MS + 1;
  assert.equal(proCtrl.isProEffective(), false);
  assert.equal(proCtrl.getEffectiveCycleConfig().active, false);

  loopCtrl.destroy();
  proCtrl.destroy();
});

test("#261 manual seek, ad, and Esc cancel loop", () => {
  const dom = new JSDOM(`<div></div>`);
  const { window } = dom;
  const cues = [
    { id: "c1", start: 1000, end: 3000, text: "One" },
    { id: "c2", start: 4000, end: 6000, text: "Two" },
  ];

  // 1) Manual seek cancels loop
  const v1 = createMockVideo({ paused: false, currentTime: 1.5 });
  const c1 = new learningMod.LearningController({ video: v1, cues, loopCue: true });
  c1.onTick(1500);
  v1.seekTo(4.5); // user manually seeks
  assert.equal(c1.loopCue, false, "Manual seek must cancel loop");
  c1.destroy();

  // 2) Ad cancels loop
  const v2 = createMockVideo({ paused: false, currentTime: 1.5 });
  const c2 = new learningMod.LearningController({ video: v2, cues, loopCue: true });
  c2.onTick(1500);
  c2.setAdPlaying(true);
  assert.equal(c2.loopCue, false, "Ad playback must cancel loop");
  c2.destroy();

  // 3) Esc cancels loop
  const v3 = createMockVideo({ paused: false, currentTime: 1.5 });
  const c3 = new learningMod.LearningController({ video: v3, cues, loopCue: true, document: window.document });
  c3.onTick(1500);
  window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(c3.loopCue, false, "Escape key must cancel loop");
  c3.destroy();
});

test("#261 ShortcutManager & isEditableTarget block input, textarea, contenteditable, isComposing & YouTube reserved keys", () => {
  const dom = new JSDOM(`
    <input id="inp" type="text" />
    <textarea id="ta"></textarea>
    <div id="ce" contenteditable="true"><span id="ce-child">hi</span></div>
    <div id="player" tabindex="0"></div>
  `);
  const { window } = dom;
  const doc = window.document;
  const inp = doc.getElementById("inp");
  const ta = doc.getElementById("ta");
  const ce = doc.getElementById("ce");
  const ceChild = doc.getElementById("ce-child");
  const player = doc.getElementById("player");

  assert.equal(shortcutsMod.isEditableTarget(inp), true);
  assert.equal(shortcutsMod.isEditableTarget(ta), true);
  assert.equal(shortcutsMod.isEditableTarget(ce), true);
  assert.equal(shortcutsMod.isEditableTarget(ceChild), true);
  assert.equal(shortcutsMod.isEditableTarget(player, { isComposing: true }), true);
  assert.equal(shortcutsMod.isEditableTarget(player, { keyCode: 229 }), true);
  assert.equal(shortcutsMod.isEditableTarget(player, { isComposing: false }), false);

  for (const ytKey of ["Space", "J", "K", "L", "C", { key: " " }, "j", "k", "l", "c"]) {
    assert.equal(shortcutsMod.isReservedYouTubeKey(ytKey), true, `${JSON.stringify(ytKey)} must be reserved YouTube key`);
  }

  let triggered = 0;
  const mgr = new shortcutsMod.ShortcutManager({
    target: doc,
    handlers: {
      toggleSubtitles: () => { triggered += 1; },
      replayCue: () => { triggered += 1; },
    },
  });

  // Conflict detector rejects YouTube reserved keys
  const conflicts = mgr.updateBindings({ toggleSubtitles: "Space", replayCue: "K" });
  assert.equal(conflicts.valid, false);
  assert.equal(conflicts.conflicts.some((c) => c.reason === "reserved_youtube_key"), true);

  // Shortcut inside input/textarea/contenteditable/composing must NOT fire
  for (const target of [inp, ta, ceChild]) {
    target.dispatchEvent(new window.KeyboardEvent("keydown", { key: "S", altKey: true, shiftKey: true, bubbles: true }));
  }
  player.dispatchEvent(new window.KeyboardEvent("keydown", { key: "S", altKey: true, shiftKey: true, isComposing: true, bubbles: true }));
  assert.equal(triggered, 0);

  // Unmodified YouTube keys Space/J/K/L/C must NOT be hijacked
  for (const key of [" ", "j", "k", "l", "c"]) {
    const handled = mgr.handleKeyDown(new window.KeyboardEvent("keydown", { key, bubbles: true }));
    assert.equal(handled, false);
  }
  assert.equal(triggered, 0);

  // Valid modified shortcut on non-editable player fires cleanly
  player.dispatchEvent(new window.KeyboardEvent("keydown", { key: "S", altKey: true, shiftKey: true, bubbles: true }));
  assert.equal(triggered, 1);

  mgr.destroy();
});
