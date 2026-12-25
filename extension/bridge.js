// Swipelate for YouTube — ISOLATED World Trusted UI Owner, Bridge & Security Boundary.
// Strictly ignores any privileged config/vocab/auth write messages from MAIN world (window.postMessage).
((root) => {
  "use strict";

  const ext = root.SwipelateExt || {};
  const i18nMod = ext.i18n || null;
  const settingsMod = ext.settings || null;
  const captionsMod = ext.captions || null;
  const timelineMod = ext.timeline || null;
  const layoutMod = ext.layout || null;
  const dictMod = ext.dictionary || null;
  const vocabMod = ext.vocab || null;
  const transcriptMod = ext.transcript || null;
  const shortcutsMod = ext.shortcuts || null;
  const learningMod = ext.learning || null;
  const transportMod = ext.transport || null;
  const shortsMod = ext.shorts || null;
  const embedMod = ext.embed || null;

  const STORAGE_KEY = (settingsMod && settingsMod.STORAGE_KEY) || "swipelate_yt_config";
  const EXTRA_PREFS_KEY = "swipelate_yt_extra_prefs";
  const TAB_STATES_KEY = "swipelate_ext_tab_states";
  const AUTH_ME_KEY = "swipelate_ext_auth_me";

  const TARGET_LANGUAGES = [
    "vi",
    "en",
    "ja",
    "ko",
    "zh-Hans",
    "zh-Hant",
    "fr",
    "de",
    "es",
    "ru",
    "th",
  ];

  // --- Helpers & i18n ---
  function getUiLocale(cfg) {
    if (cfg && (cfg.uiLocale === "vi" || cfg.uiLocale === "en")) {
      return cfg.uiLocale;
    }
    if (i18nMod && typeof i18nMod.detectUiLocale === "function") {
      return i18nMod.detectUiLocale();
    }
    return "vi";
  }

  function t(locale, key, vars, fallback) {
    if (i18nMod && typeof i18nMod.t === "function") {
      const res = i18nMod.t(locale, key, vars);
      if (res && res !== key) return res;
    }
    return fallback !== undefined ? fallback : key;
  }

  function sendBgMessage(msg) {
    const ch = root.chrome;
    if (!ch || !ch.runtime || typeof ch.runtime.sendMessage !== "function") {
      return Promise.resolve({ unsupported: true });
    }
    return new Promise((resolve) => {
      try {
        ch.runtime.sendMessage(msg, (resp) => {
          const err = ch.runtime.lastError;
          if (err) {
            resolve({ ok: false, error: err.message || String(err) });
          } else {
            resolve(resp || { ok: false, error: "empty_response" });
          }
        });
      } catch (err) {
        resolve({ ok: false, error: (err && err.message) || "runtime_error" });
      }
    });
  }

  function readLocalStorageFallback(keys) {
    const area = root.chrome && root.chrome.storage && root.chrome.storage.local;
    if (!area || typeof area.get !== "function") return Promise.resolve({});
    return new Promise((resolve) => {
      try {
        area.get(keys, (items) => resolve(items || {}));
      } catch {
        resolve({});
      }
    });
  }

  function writeLocalStorageFallback(obj) {
    const area = root.chrome && root.chrome.storage && root.chrome.storage.local;
    if (!area || typeof area.set !== "function") return Promise.resolve();
    return new Promise((resolve) => {
      try {
        area.set(obj, () => resolve());
      } catch {
        resolve();
      }
    });
  }

  function sanitizeConfig(raw) {
    const base = settingsMod && settingsMod.normalizeSettings ? settingsMod.normalizeSettings(raw || {}) : {
      schemaVersion: 2,
      uiLocale: "auto",
      autoEnable: true,
      target: "vi",
      bilingual: false,
      activePresetId: "watch",
      customPresets: [],
      style: {
        fontSize: 22,
        fontWeight: 500,
        transColor: "#ffe27a",
        origColor: "rgba(255,255,255,0.92)",
        bgColor: "#080808",
        bgOpacity: 0.8,
        borderRadius: 6,
        textShadow: true,
        lineGap: 4,
        origPosition: "above",
        dragEnabled: true,
        lockPosition: false,
      },
      learning: {
        blurTranslation: false,
        pauseOnHover: false,
        autoPauseCue: false,
        wordClickLookup: false,
        playbackRate: 1,
        shortcuts: {},
      },
      onboardingDone: false,
      syncEnabled: true,
    };
    const r = raw && typeof raw === "object" ? raw : {};
    return {
      ...base,
      enabled: typeof r.enabled === "boolean" ? r.enabled : base.autoEnable !== false,
      sourceLang: typeof r.sourceLang === "string" && r.sourceLang.trim() ? r.sourceLang.trim() : "auto",
      translationRoute:
        r.translationRoute === "desktop" || r.translationRoute === "swipelate_server"
          ? r.translationRoute
          : "youtube_timedtext",
      allowOnlineFallback: Boolean(r.allowOnlineFallback),
      proCycleEnabled: Boolean(r.proCycleEnabled),
      proCycle: r.proCycle && typeof r.proCycle === "object" ? { ...r.proCycle } : null,
      layout: r.layout && typeof r.layout === "object" ? { ...r.layout } : null,
    };
  }

  // --- Scoped UI Styles (Controls, Popover, Onboarding, Status Pill, Learning Bar) ---
  function injectBridgeStyles(doc) {
    if (!doc || doc.getElementById("sw-bridge-ui-css")) return;
    const style = doc.createElement("style");
    style.id = "sw-bridge-ui-css";
    style.textContent = `
      .sw-ctrl-btn {
        display: inline-flex !important;
        align-items: center;
        justify-content: center;
        width: auto !important;
        min-width: 32px;
        padding: 0 7px !important;
        font-family: "YouTube Noto", Roboto, Arial, sans-serif;
        font-size: 12px;
        font-weight: 700;
        vertical-align: top;
        color: #f3f4f6;
        opacity: 0.92;
        gap: 4px;
      }
      .sw-ctrl-btn[aria-pressed="true"] {
        color: #ffe27a;
      }
      .sw-ctrl-btn:focus-visible,
      .sw-ui-btn:focus-visible,
      .sw-ui-select:focus-visible {
        outline: 2px solid #ffe27a !important;
        outline-offset: 2px;
      }
      .sw-ui-layer {
        position: absolute;
        inset: 0;
        pointer-events: none;
        z-index: 66;
        font-family: "YouTube Noto", Roboto, Arial, sans-serif;
      }
      .sw-status-pill {
        position: absolute;
        top: 12px;
        left: 12px;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        max-width: min(420px, calc(100% - 24px));
        padding: 6px 10px;
        border-radius: 999px;
        background: rgba(16, 18, 26, 0.9);
        color: #f9fafb;
        border: 1px solid rgba(255, 255, 255, 0.16);
        font-size: 12px;
        line-height: 1.35;
        pointer-events: auto;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
      }
      .sw-status-pill[hidden] { display: none !important; }
      .sw-status-pill[data-tone="warn"] { border-color: #facc15; color: #fef08a; }
      .sw-status-pill[data-tone="error"] { border-color: #f87171; color: #fecaca; }
      .sw-status-pill[data-tone="ready"] { border-color: #34d399; color: #a7f3d0; }
      .sw-ui-btn {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.22);
        background: rgba(255, 255, 255, 0.1);
        color: #ffffff;
        border-radius: 6px;
        padding: 3px 8px;
        font: inherit;
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .sw-ui-btn:hover { background: rgba(255, 255, 255, 0.2); }
      .sw-ui-btn--primary {
        background: #c03546;
        border-color: transparent;
        color: #ffffff;
      }
      .sw-ui-btn--primary:hover { background: #a82b3b; }
      .sw-ui-btn[aria-pressed="true"] {
        background: #ffe27a;
        color: #111827;
        border-color: transparent;
      }
      .sw-quick-menu {
        position: absolute;
        right: 12px;
        bottom: 54px;
        width: min(320px, calc(100% - 24px));
        max-height: calc(100% - 70px);
        overflow-y: auto;
        padding: 12px;
        border-radius: 12px;
        background: rgba(18, 20, 28, 0.96);
        color: #f3f4f6;
        border: 1px solid rgba(255, 255, 255, 0.16);
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
        pointer-events: auto;
        font-size: 12.5px;
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .sw-quick-menu[hidden] { display: none !important; }
      .sw-qm-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-weight: 700;
        font-size: 13px;
      }
      .sw-qm-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .sw-qm-check {
        display: flex;
        align-items: center;
        gap: 7px;
        cursor: pointer;
      }
      .sw-ui-select {
        max-width: 170px;
        padding: 4px 6px;
        border-radius: 6px;
        border: 1px solid rgba(255, 255, 255, 0.2);
        background: #1f2433;
        color: #f9fafb;
        font: inherit;
        font-size: 12px;
      }
      .sw-qm-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        padding-top: 6px;
        border-top: 1px solid rgba(255, 255, 255, 0.12);
      }
      .sw-onboarding-card {
        position: absolute;
        right: 12px;
        bottom: 58px;
        width: min(330px, calc(100% - 24px));
        padding: 12px 14px;
        border-radius: 12px;
        background: rgba(18, 20, 28, 0.96);
        color: #f9fafb;
        border: 1px solid rgba(255, 226, 122, 0.45);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.52);
        pointer-events: auto;
        display: flex;
        flex-direction: column;
        gap: 8px;
        font-size: 12.5px;
      }
      .sw-onboarding-card[hidden] { display: none !important; }
      .sw-learning-bar {
        position: absolute;
        left: 12px;
        bottom: 54px;
        display: inline-flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 4px;
        padding: 4px 6px;
        border-radius: 999px;
        background: rgba(18, 20, 28, 0.88);
        border: 1px solid rgba(255, 255, 255, 0.16);
        pointer-events: auto;
      }
      .sw-learning-bar[hidden] { display: none !important; }
      .sw-transcript-host {
        position: relative;
        z-index: 64;
      }
      @media (prefers-reduced-motion: reduce) {
        .sw-ctrl-btn, .sw-ui-btn { transition: none !important; }
      }
    `;
    (doc.head || doc.documentElement).appendChild(style);
  }

  // --- Main Bridge Controller ---
  function createBridgeController() {
    const doc = root.document;
    let config = sanitizeConfig({});
    let tabEnabled = true;
    let currentVideoId = "";
    let mainFrameId = "";
    let captionStatus = "idle";
    let captionErrorCode = null;
    let captionNoticeCode = null;
    let captionRetryAttempt = 0;
    let sourceLang = "";
    let availableTracks = [];
    let activeTrackKey = "";
    let currentTimeMs = 0;
    let isPlaying = false;
    let isAd = false;
    let rawOriginalCues = [];
    let rawTranslatedCues = [];
    let fallbackTranslations = new Map();
    let lastRenderedKey = "";
    let gearOpen = false;
    let transcriptOpen = false;
    let statusHideTimer = null;
    let hoverPausedByUs = false;
    let observer = null;
    let disposed = false;

    const translatedTimeline = timelineMod && timelineMod.CueTimeline ? new timelineMod.CueTimeline() : null;
    const originalTimeline = timelineMod && timelineMod.CueTimeline ? new timelineMod.CueTimeline() : null;

    const playerAdapter =
      embedMod && embedMod.PlayerAdapter
        ? new embedMod.PlayerAdapter({ document: doc, window: root })
        : null;
    const shortsAdapter =
      shortsMod && shortsMod.ShortsAdapter
        ? new shortsMod.ShortsAdapter({ document: doc, window: root })
        : null;

    const vocabStore =
      vocabMod && vocabMod.VocabStore
        ? new vocabMod.VocabStore({
            storage: createVocabStorageAdapter(),
            scope: "guest",
          })
        : null;

    const transport =
      transportMod && transportMod.TranslationTransport
        ? new transportMod.TranslationTransport({
            locale: getUiLocale(config),
            preferredRoute: config.translationRoute,
            allowOnlineFallback: config.allowOnlineFallback,
          })
        : null;

    let learningCtrl = null;
    if (learningMod && learningMod.LearningController && timelineMod && timelineMod.CueTimeline) {
      learningCtrl = new learningMod.LearningController({
        timeline: new timelineMod.CueTimeline(),
        document: doc,
      });
    }

    let dictCtrl = null;
    if (dictMod && dictMod.DictionaryController) {
      dictCtrl = new dictMod.DictionaryController({
        document: doc,
        window: root,
        uiLocale: getUiLocale(config),
        vocabStore,
        getVideoContext: () => ({
          videoId: currentVideoId,
          currentTimeSec: Math.floor(currentTimeMs / 1000),
        }),
      });
    }

    let transcriptPanel = null;
    let dragCtrl = null;
    let shortcutMgr = null;

    // DOM elements
    let playerEl = null;
    let overlayEl = null;
    let boxEl = null;
    let boxResizeObserver = null;
    let dragHandleEl = null;
    let origEl = null;
    let transEl = null;
    let uiLayerEl = null;
    let statusPillEl = null;
    let quickMenuEl = null;
    let onboardingEl = null;
    let learningBarEl = null;
    let toggleBtnEl = null;
    let gearBtnEl = null;
    let transcriptBtnEl = null;

    function createVocabStorageAdapter() {
      const area = root.chrome && root.chrome.storage && root.chrome.storage.local;
      if (!area) return undefined;
      return {
        async get(key) {
          const items = await readLocalStorageFallback(key);
          return items ? items[key] : undefined;
        },
        async set(key, value) {
          await writeLocalStorageFallback({ [key]: value });
        },
      };
    }

    function getEffectiveEnabled() {
      return Boolean(tabEnabled);
    }

    function getEffectiveLayout() {
      const baseLayout =
        layoutMod && typeof layoutMod.fromSettingsStyle === "function"
          ? layoutMod.fromSettingsStyle(config.style, config.bilingual)
          : {
              displayMode: config.bilingual ? "bilingual" : "translated",
              showOriginal: Boolean(config.bilingual),
              showTranslated: true,
              lineOrder: config.style && config.style.origPosition === "below" ? "translated_first" : "original_first",
              anchor: "bottom",
              originalFontSize: 18,
              translatedFontSize: 22,
            };
      if (layoutMod && typeof layoutMod.normalizeLayout === "function" && config.layout) {
        return layoutMod.normalizeLayout({ ...baseLayout, ...config.layout, displayMode: config.layout.displayMode || baseLayout.displayMode }, baseLayout);
      }
      return baseLayout;
    }

    function getPlayerType() {
      if (shortsAdapter && shortsAdapter.isShortsPage()) return "shorts";
      if (playerAdapter) return playerAdapter.getPlayerType();
      return "standard";
    }

    function findActivePlayerElement() {
      if (shortsAdapter && shortsAdapter.isShortsPage()) {
        const ctx = shortsAdapter.getActiveContext();
        if (ctx && ctx.player) return ctx.player;
      }
      if (playerAdapter) {
        const p = playerAdapter.findPlayerElement();
        if (p) return p;
      }
      return doc ? doc.querySelector("#movie_player, #shorts-player, .html5-video-player") : null;
    }

    function findActiveVideoElement() {
      const p = findActivePlayerElement();
      if (p && typeof p.querySelector === "function") {
        const v = p.querySelector("video");
        if (v) return v;
      }
      return doc ? doc.querySelector("#movie_player video, video") : null;
    }

    // --- Trusted Messaging & Storage Writes ---
    function postToMain(type, payload) {
      try {
        const origin = (root.location && root.location.origin) || "*";
        if (!origin || origin === "null") return;
        root.postMessage(
          {
            type,
            ...(mainFrameId ? { frameId: mainFrameId } : {}),
            ...(payload || {}),
          },
          origin
        );
      } catch {}
    }

    function pushConfigToMain() {
      const layout = getEffectiveLayout();
      const needOriginal =
        Boolean(config.bilingual) ||
        Boolean(layout.showOriginal) ||
        config.translationRoute === "desktop" ||
        config.translationRoute === "swipelate_server" ||
        Boolean(config.allowOnlineFallback);
      postToMain("SWIPELATE_YT_CONFIG", {
        config: {
          enabled: getEffectiveEnabled(),
          target: config.target,
          bilingual: needOriginal,
          needOriginal,
          sourceLang: config.sourceLang || "auto",
        },
      });
    }

    async function saveSettingsPatch(patch) {
      const res = await sendBgMessage({ type: "SETTINGS_UPDATE", patch });
      if (res && res.unsupported) {
        const next = settingsMod && settingsMod.applyPatchWithRevs
          ? settingsMod.applyPatchWithRevs(config, patch)
          : { ...config, ...patch };
        config = sanitizeConfig({ ...config, ...next, enabled: tabEnabled });
        const { enabled: _tabOnly, ...persisted } = config;
        await writeLocalStorageFallback({ [STORAGE_KEY]: { ...next, ...persisted } });
        onConfigUpdated();
        return { ok: true, config };
      }
      if (res && res.ok && res.config) {
        config = sanitizeConfig(res.config);
        if (typeof res.config.enabled === "boolean") {
          tabEnabled = res.config.enabled;
        }
        onConfigUpdated();
      }
      return res;
    }

    async function saveTabEnabled(nextEnabled) {
      const previous = tabEnabled;
      const apply = (value) => {
        tabEnabled = Boolean(value);
        updatePlayerButtons();
        pushConfigToMain();
        renderCurrentSubtitle();
        syncNativeCaptionVisibility();
      };
      apply(nextEnabled);

      const res = await sendBgMessage({ type: "TAB_STATE_SET", state: { enabled: tabEnabled } });
      if (res && res.unsupported) {
        // Fallback when no background script in standalone unit tests
        onConfigUpdated();
      } else if (res && res.ok === false) {
        apply(previous);
      }
      return res;
    }

    // --- UI Construction ---
    function ensureOverlayDom() {
      const p = findActivePlayerElement();
      if (!p || !doc) return false;
      injectBridgeStyles(doc);

      if (playerEl && playerEl !== p && layoutMod) {
        layoutMod.restoreNativeCaptions(playerEl);
      }
      playerEl = p;

      if (!overlayEl || !overlayEl.isConnected || (overlayEl.parentNode !== playerEl && !doc.fullscreenElement)) {
        if (!overlayEl) {
          overlayEl = doc.createElement("div");
          overlayEl.className = "sw-subtitle-overlay";

          boxEl = doc.createElement("div");
          boxEl.className = "sw-subtitle-box";

          dragHandleEl = doc.createElement("button");
          dragHandleEl.type = "button";
          dragHandleEl.className = "sw-drag-handle";
          dragHandleEl.textContent = "⋮⋮";
          dragHandleEl.setAttribute("role", "slider");
          dragHandleEl.setAttribute("aria-label", t(getUiLocale(config), "player.dragHint", null, "Drag to reposition subtitles"));

          origEl = doc.createElement("div");
          origEl.className = "sw-sub-line sw-sub-orig";

          transEl = doc.createElement("div");
          transEl.className = "sw-sub-line sw-sub-trans";

          boxEl.appendChild(dragHandleEl);
          boxEl.appendChild(origEl);
          boxEl.appendChild(transEl);
          overlayEl.appendChild(boxEl);
          if (typeof root.ResizeObserver === "function") {
            boxResizeObserver = new root.ResizeObserver(() => {
              if (!boxEl || !overlayEl) return;
              overlayEl.style.setProperty("--sw-half-h", `${Math.ceil(boxEl.offsetHeight / 2) + 4}px`);
            });
            boxResizeObserver.observe(boxEl);
          }

          boxEl.addEventListener("mouseenter", () => {
            if (!config.learning || !config.learning.pauseOnHover) return;
            const v = findActiveVideoElement();
            if (v && !v.paused && !v.ended && typeof v.pause === "function") {
              hoverPausedByUs = true;
              v.pause();
            }
          });
          boxEl.addEventListener("mouseleave", () => {
            if (!hoverPausedByUs) return;
            hoverPausedByUs = false;
            const v = findActiveVideoElement();
            if (v && v.paused && !v.ended && typeof v.play === "function") {
              Promise.resolve(v.play()).catch(() => {});
            }
          });
        }
        playerEl.appendChild(overlayEl);
      }

      if (!uiLayerEl || !uiLayerEl.isConnected) {
        if (!uiLayerEl) {
          uiLayerEl = doc.createElement("div");
          uiLayerEl.className = "sw-ui-layer";

          statusPillEl = doc.createElement("div");
          statusPillEl.className = "sw-status-pill";
          statusPillEl.setAttribute("role", "status");
          statusPillEl.setAttribute("aria-live", "polite");
          statusPillEl.hidden = true;

          quickMenuEl = doc.createElement("div");
          quickMenuEl.className = "sw-quick-menu";
          quickMenuEl.setAttribute("role", "dialog");
          quickMenuEl.setAttribute("aria-label", t(getUiLocale(config), "popup.openSettings", null, "Settings"));
          quickMenuEl.hidden = true;
          quickMenuEl.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              closeQuickMenu(true);
            } else {
              e.stopPropagation();
            }
          });

          onboardingEl = doc.createElement("div");
          onboardingEl.className = "sw-onboarding-card";
          onboardingEl.setAttribute("role", "dialog");
          onboardingEl.setAttribute("aria-label", t(getUiLocale(config), "onboarding.title", null, "Welcome"));
          onboardingEl.hidden = true;

          learningBarEl = doc.createElement("div");
          learningBarEl.className = "sw-learning-bar";
          learningBarEl.hidden = true;

          uiLayerEl.appendChild(statusPillEl);
          uiLayerEl.appendChild(quickMenuEl);
          uiLayerEl.appendChild(onboardingEl);
          uiLayerEl.appendChild(learningBarEl);
        }
        playerEl.appendChild(uiLayerEl);
      }

      if (playerAdapter) {
        playerAdapter.attachOverlay(overlayEl, playerEl, uiLayerEl);
      }

      if (layoutMod && typeof layoutMod.createDragController === "function" && !dragCtrl) {
        dragCtrl = layoutMod.createDragController({
          boxEl,
          handleEl: dragHandleEl,
          containerEl: overlayEl,
          overlayEl,
          layout: getEffectiveLayout(),
          playerType: getPlayerType(),
          getBounds: () => {
            if (getPlayerType() === "shorts" && shortsAdapter) {
              return shortsAdapter.getSafeBounds(playerEl);
            }
            return { left: 8, top: 8, right: 8, bottom: 44 };
          },
          onCommit: (pos, pType) => {
            const currentL = getEffectiveLayout();
            const nextPositions = {
              ...(currentL.positions || {}),
              [pType]: pos,
            };
            saveSettingsPatch({ layout: { ...currentL, positions: nextPositions } });
          },
        });
      }

      applyOverlayLayout();
      ensurePlayerButtons();
      renderOnboardingIfNeeded();
      renderLearningBar();
      return true;
    }

    function applyOverlayLayout() {
      if (!overlayEl || !layoutMod || typeof layoutMod.applyLayoutStyles !== "function") return;
      const layout = getEffectiveLayout();
      const playerType = getPlayerType();
      layoutMod.applyLayoutStyles(overlayEl, layout, {
        playerType,
        boxEl,
        origEl,
        transEl,
      });
      if (dragCtrl) {
        dragCtrl.updateLayout(layout, playerType);
      }
      if (dragHandleEl) {
        dragHandleEl.setAttribute(
          "aria-label",
          t(getUiLocale(config), "player.dragHint", null, "Drag to reposition subtitles")
        );
      }
    }

    function ensurePlayerButtons() {
      if (!doc) return;
      const controls =
        (playerEl && playerEl.querySelector && playerEl.querySelector(".ytp-right-controls")) ||
        doc.querySelector(".ytp-right-controls");
      if (!controls) return;

      if (!toggleBtnEl || !toggleBtnEl.isConnected) {
        toggleBtnEl = doc.getElementById("sw-yt-toggle");
        if (!toggleBtnEl) {
          toggleBtnEl = doc.createElement("button");
          toggleBtnEl.id = "sw-yt-toggle";
          toggleBtnEl.type = "button";
          toggleBtnEl.className = "ytp-button sw-ctrl-btn";
          toggleBtnEl.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            saveTabEnabled(!getEffectiveEnabled());
          });
        }
      }

      if (!gearBtnEl || !gearBtnEl.isConnected) {
        gearBtnEl = doc.getElementById("sw-yt-gear");
        if (!gearBtnEl) {
          gearBtnEl = doc.createElement("button");
          gearBtnEl.id = "sw-yt-gear";
          gearBtnEl.type = "button";
          gearBtnEl.className = "ytp-button sw-ctrl-btn";
          gearBtnEl.textContent = "⚙";
          gearBtnEl.setAttribute("aria-haspopup", "dialog");
          gearBtnEl.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (gearOpen) closeQuickMenu(false);
            else openQuickMenu();
          });
        }
      }

      if (!transcriptBtnEl || !transcriptBtnEl.isConnected) {
        transcriptBtnEl = doc.getElementById("sw-yt-transcript");
        if (!transcriptBtnEl) {
          transcriptBtnEl = doc.createElement("button");
          transcriptBtnEl.id = "sw-yt-transcript";
          transcriptBtnEl.type = "button";
          transcriptBtnEl.className = "ytp-button sw-ctrl-btn";
          transcriptBtnEl.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleTranscript();
          });
        }
      }

      const anchor = controls.querySelector(".ytp-subtitles-button");
      const mountBtns = [toggleBtnEl, gearBtnEl, transcriptBtnEl];
      for (const b of mountBtns) {
        if (b.parentNode !== controls) {
          if (anchor && anchor.parentNode === controls) controls.insertBefore(b, anchor);
          else controls.prepend(b);
        }
      }

      updatePlayerButtons();
    }

    function updatePlayerButtons() {
      const loc = getUiLocale(config);
      const enabled = getEffectiveEnabled();
      const layout = getEffectiveLayout();
      const langUpper = (config.target || "vi").toUpperCase();

      if (toggleBtnEl) {
        toggleBtnEl.textContent = enabled
          ? layout.displayMode === "bilingual"
            ? `${langUpper}+`
            : langUpper
          : "SW:OFF";
        const titleKey = !enabled
          ? "player.toggleOffTitle"
          : layout.displayMode === "bilingual"
            ? "player.toggleBilingualTitle"
            : "player.toggleSingleTitle";
        const title = t(loc, titleKey, { lang: langUpper }, langUpper);
        toggleBtnEl.title = title;
        toggleBtnEl.setAttribute("aria-label", title);
        toggleBtnEl.setAttribute("aria-pressed", String(enabled));
      }

      if (gearBtnEl) {
        const label = t(loc, "popup.openSettings", null, "Settings");
        gearBtnEl.title = label;
        gearBtnEl.setAttribute("aria-label", label);
        gearBtnEl.setAttribute("aria-expanded", String(gearOpen));
      }

      if (transcriptBtnEl) {
        const label = loc === "vi" ? "Lời thoại" : "Transcript";
        transcriptBtnEl.textContent = loc === "vi" ? "Lời thoại" : "Script";
        transcriptBtnEl.title = label;
        transcriptBtnEl.setAttribute("aria-label", label);
        transcriptBtnEl.setAttribute("aria-pressed", String(transcriptOpen));
        transcriptBtnEl.setAttribute("aria-expanded", String(transcriptOpen));
      }
    }

    // --- Unified Status Indicator ---
    function renderStatusPill() {
      if (!statusPillEl || !doc) return;
      if (statusHideTimer) {
        clearTimeout(statusHideTimer);
        statusHideTimer = null;
      }

      const loc = getUiLocale(config);
      const transportStatus = transport ? transport.getStatus() : null;
      const fallbackNotice = transportStatus && transportStatus.fallbackNotice;
      const transportErr = transportStatus && transportStatus.errorState;

      let icon = "";
      let message = "";
      let tone = "info";
      let showRetry = false;
      let showRetryDesktop = false;
      let autoHide = false;

      if (!getEffectiveEnabled()) {
        statusPillEl.hidden = true;
        return;
      }

      if (fallbackNotice && fallbackNotice.active) {
        icon = "⚠";
        message = fallbackNotice.message;
        tone = "warn";
        showRetryDesktop = Boolean(fallbackNotice.showRetryDesktop);
      } else if (transportErr) {
        icon = "!";
        tone = "error";
        if (transportErr.code === "quota_exceeded") {
          message = t(loc, "errors.quotaExceeded");
        } else if (transportErr.code === "rate_limited") {
          message = t(loc, "errors.rateLimited");
        } else if (transportErr.code === "unauthorized") {
          message = loc === "vi" ? "Cần đăng nhập để dùng dịch dự phòng." : "Sign in required for fallback server.";
        } else {
          message = t(loc, "errors.serverUnavailable");
        }
        showRetryDesktop = config.translationRoute === "desktop";
      } else if (captionStatus === "loading") {
        icon = "⏳";
        message = t(loc, "player.statusLoading");
      } else if (captionStatus === "retrying") {
        icon = "↻";
        tone = "warn";
        message = t(loc, "player.statusRetrying", { attempt: captionRetryAttempt || 1, max: 2 });
      } else if (captionStatus === "expired") {
        icon = "↻";
        tone = "warn";
        message = t(loc, "errors.expired");
      } else if (captionStatus === "same_language") {
        icon = "ℹ";
        tone = "info";
        message = t(loc, "errors.sameLanguage", {
          source: sourceLang || "?",
          target: config.target,
        });
      } else if (captionStatus === "no_tracks") {
        icon = "—";
        tone = "warn";
        message = t(loc, "errors.noTracks");
      } else if (captionStatus === "rate_limited") {
        icon = "!";
        tone = "error";
        message = t(loc, "errors.rateLimited");
        showRetry = true;
      } else if (
        captionStatus === "network_error" ||
        captionStatus === "empty" ||
        captionStatus === "parse_error"
      ) {
        icon = "!";
        tone = "error";
        message = t(
          loc,
          captionStatus === "empty" ? "errors.emptyCues" : "errors.networkError"
        );
        showRetry = true;
      } else if (captionStatus === "ready") {
        icon = "✓";
        tone = "ready";
        message = t(loc, "player.statusReady");
        autoHide = true;
      }

      if (!message) {
        statusPillEl.hidden = true;
        return;
      }

      statusPillEl.textContent = "";
      statusPillEl.setAttribute("data-tone", tone);
      statusPillEl.hidden = false;

      const iconSpan = doc.createElement("span");
      iconSpan.setAttribute("aria-hidden", "true");
      iconSpan.textContent = icon;
      const textSpan = doc.createElement("span");
      textSpan.textContent = message;
      statusPillEl.appendChild(iconSpan);
      statusPillEl.appendChild(textSpan);

      if (showRetry) {
        const retryBtn = doc.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "sw-ui-btn";
        retryBtn.textContent = t(loc, "common.retry", null, "Retry");
        retryBtn.addEventListener("click", () => postToMain("SWIPELATE_YT_RETRY"));
        statusPillEl.appendChild(retryBtn);
      }

      if (showRetryDesktop && transport) {
        const retryDeskBtn = doc.createElement("button");
        retryDeskBtn.type = "button";
        retryDeskBtn.className = "sw-ui-btn";
        retryDeskBtn.textContent = loc === "vi" ? "Thử lại Desktop" : "Retry Desktop";
        retryDeskBtn.addEventListener("click", () => {
          transport.retryDesktop();
          maybeTriggerTransportFallback(true);
        });
        statusPillEl.appendChild(retryDeskBtn);
      }

      if (autoHide) {
        statusHideTimer = setTimeout(() => {
          statusHideTimer = null;
          if (statusPillEl && captionStatus === "ready") {
            statusPillEl.hidden = true;
          }
        }, 2500);
      }
    }

    // --- Onboarding Tooltip ---
    function renderOnboardingIfNeeded() {
      if (!onboardingEl || !doc) return;
      if (config.onboardingDone || !getEffectiveEnabled()) {
        onboardingEl.hidden = true;
        return;
      }
      const loc = getUiLocale(config);
      onboardingEl.hidden = false;
      // Keep the existing buttons: rebuilding on every status update would swallow a click.
      if (onboardingEl.childNodes.length > 0 && onboardingEl.dataset.locale === loc) return;
      onboardingEl.dataset.locale = loc;
      onboardingEl.textContent = "";

      const title = doc.createElement("strong");
      title.textContent = t(loc, "onboarding.title");
      const desc = doc.createElement("div");
      desc.textContent = t(loc, "onboarding.step1Body");

      const btns = doc.createElement("div");
      btns.className = "sw-qm-actions";

      const watchBtn = doc.createElement("button");
      watchBtn.type = "button";
      watchBtn.className = "sw-ui-btn sw-ui-btn--primary";
      watchBtn.textContent = t(loc, "presets.watchName", null, "Xem hiểu");
      watchBtn.addEventListener("click", () => {
        const presetPatch =
          settingsMod && settingsMod.applyPreset
            ? settingsMod.applyPreset(config, "watch")
            : { activePresetId: "watch", bilingual: false };
        saveSettingsPatch({
          activePresetId: "watch",
          bilingual: presetPatch.bilingual,
          learning: presetPatch.learning,
          onboardingDone: true,
        });
      });

      const studyBtn = doc.createElement("button");
      studyBtn.type = "button";
      studyBtn.className = "sw-ui-btn";
      studyBtn.textContent = t(loc, "presets.studyName", null, "Học ngoại ngữ");
      studyBtn.addEventListener("click", () => {
        const presetPatch =
          settingsMod && settingsMod.applyPreset
            ? settingsMod.applyPreset(config, "study")
            : { activePresetId: "study", bilingual: true };
        saveSettingsPatch({
          activePresetId: "study",
          bilingual: presetPatch.bilingual,
          learning: presetPatch.learning,
          onboardingDone: true,
        });
      });

      const skipBtn = doc.createElement("button");
      skipBtn.type = "button";
      skipBtn.className = "sw-ui-btn";
      skipBtn.textContent = t(loc, "common.skip", null, "Skip");
      skipBtn.addEventListener("click", () => {
        saveSettingsPatch({ onboardingDone: true });
      });

      btns.appendChild(watchBtn);
      btns.appendChild(studyBtn);
      btns.appendChild(skipBtn);
      onboardingEl.appendChild(title);
      onboardingEl.appendChild(desc);
      onboardingEl.appendChild(btns);
    }

    // --- Quick Settings Menu (Gear Button) ---
    function openQuickMenu() {
      gearOpen = true;
      renderQuickMenu();
      updatePlayerButtons();
      if (quickMenuEl) {
        const firstInput = quickMenuEl.querySelector("select, input, button");
        if (firstInput && typeof firstInput.focus === "function") firstInput.focus();
      }
    }

    function closeQuickMenu(restoreFocus) {
      gearOpen = false;
      if (quickMenuEl) quickMenuEl.hidden = true;
      updatePlayerButtons();
      if (restoreFocus && gearBtnEl && typeof gearBtnEl.focus === "function") {
        gearBtnEl.focus();
      }
    }

    function renderQuickMenu() {
      if (!quickMenuEl || !doc) return;
      if (!gearOpen) {
        quickMenuEl.hidden = true;
        return;
      }

      const loc = getUiLocale(config);
      const layout = getEffectiveLayout();
      quickMenuEl.textContent = "";
      quickMenuEl.hidden = false;

      // Header
      const header = doc.createElement("div");
      header.className = "sw-qm-header";
      const hTitle = doc.createElement("span");
      hTitle.textContent = t(loc, "popup.title", null, "Swipelate");
      const closeBtn = doc.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "sw-ui-btn";
      closeBtn.textContent = "✕";
      closeBtn.setAttribute("aria-label", t(loc, "common.close", null, "Close"));
      closeBtn.addEventListener("click", () => closeQuickMenu(true));
      header.appendChild(hTitle);
      header.appendChild(closeBtn);
      quickMenuEl.appendChild(header);

      // Display Mode
      const modeRow = doc.createElement("label");
      modeRow.className = "sw-qm-row";
      const modeLbl = doc.createElement("span");
      modeLbl.textContent = loc === "vi" ? "Chế độ hiển thị" : "Display mode";
      const modeSel = doc.createElement("select");
      modeSel.className = "sw-ui-select";
      for (const opt of [
        { val: "translated", text: loc === "vi" ? "Chỉ bản dịch" : "Translated only" },
        { val: "bilingual", text: t(loc, "popup.bilingual", null, "Bilingual") },
        { val: "original", text: loc === "vi" ? "Chỉ phụ đề gốc" : "Original only" },
      ]) {
        const o = doc.createElement("option");
        o.value = opt.val;
        o.textContent = opt.text;
        if (layout.displayMode === opt.val) o.selected = true;
        modeSel.appendChild(o);
      }
      modeSel.addEventListener("change", () => {
        const nextLayout =
          layoutMod && layoutMod.setDisplayMode
            ? layoutMod.setDisplayMode(layout, modeSel.value)
            : { ...layout, displayMode: modeSel.value };
        saveSettingsPatch({
          bilingual: modeSel.value === "bilingual",
          layout: nextLayout,
        });
      });
      modeRow.appendChild(modeLbl);
      modeRow.appendChild(modeSel);
      quickMenuEl.appendChild(modeRow);

      // Target language
      const tgtRow = doc.createElement("label");
      tgtRow.className = "sw-qm-row";
      const tgtLbl = doc.createElement("span");
      tgtLbl.textContent = t(loc, "popup.targetLang", null, "Target language");
      const tgtSel = doc.createElement("select");
      tgtSel.className = "sw-ui-select";
      for (const code of TARGET_LANGUAGES) {
        const o = doc.createElement("option");
        o.value = code;
        o.textContent = `${t(loc, `languages.${code}`, null, code)} (${code})`;
        if (config.target === code) o.selected = true;
        tgtSel.appendChild(o);
      }
      tgtSel.addEventListener("change", () => {
        saveSettingsPatch({ target: tgtSel.value });
      });
      tgtRow.appendChild(tgtLbl);
      tgtRow.appendChild(tgtSel);
      quickMenuEl.appendChild(tgtRow);

      // Source caption track selector
      if (availableTracks.length > 0) {
        const trkRow = doc.createElement("label");
        trkRow.className = "sw-qm-row";
        const trkLbl = doc.createElement("span");
        trkLbl.textContent = t(loc, "player.trackLabel", null, "Source track");
        const trkSel = doc.createElement("select");
        trkSel.className = "sw-ui-select";
        for (const trk of availableTracks) {
          const o = doc.createElement("option");
          o.value = trk.trackKey;
          o.textContent = trk.label || trk.name || trk.lang;
          if (trk.trackKey === activeTrackKey) o.selected = true;
          trkSel.appendChild(o);
        }
        trkSel.addEventListener("change", () => {
          activeTrackKey = trkSel.value;
          rawOriginalCues = [];
          rawTranslatedCues = [];
          fallbackTranslations.clear();
          if (translatedTimeline) translatedTimeline.clear();
          if (originalTimeline) originalTimeline.clear();
          renderCurrentSubtitle();
          syncTranscriptData();
          syncNativeCaptionVisibility();
          postToMain("SWIPELATE_YT_SELECT_TRACK", { trackKey: trkSel.value });
        });
        trkRow.appendChild(trkLbl);
        trkRow.appendChild(trkSel);
        quickMenuEl.appendChild(trkRow);
      }

      // Learning checkboxes
      const learning = config.learning || {};
      const checks = [
        {
          key: "blurTranslation",
          label: t(loc, "learning.blurTranslation", null, "Blur translation"),
          checked: Boolean(learning.blurTranslation),
          onChange: (val) => saveSettingsPatch({ learning: { ...learning, blurTranslation: val } }),
        },
        {
          key: "wordClickLookup",
          label: t(loc, "learning.wordClickLookup", null, "Click words for dictionary"),
          checked: Boolean(learning.wordClickLookup),
          onChange: (val) => saveSettingsPatch({ learning: { ...learning, wordClickLookup: val } }),
        },
        {
          key: "autoPauseCue",
          label: t(loc, "learning.autoPauseCue", null, "Auto-pause after cue"),
          checked: Boolean(learning.autoPauseCue),
          onChange: (val) => saveSettingsPatch({ learning: { ...learning, autoPauseCue: val } }),
        },
        {
          key: "pauseOnHover",
          label: t(loc, "learning.pauseOnHover", null, "Pause on hover"),
          checked: Boolean(learning.pauseOnHover),
          onChange: (val) => saveSettingsPatch({ learning: { ...learning, pauseOnHover: val } }),
        },
        {
          key: "lockPosition",
          label: t(loc, "style.lockPosition", null, "Lock position"),
          checked: Boolean(layout.lockPosition),
          onChange: (val) =>
            saveSettingsPatch({
              style: { ...config.style, lockPosition: val },
              layout: { ...layout, lockPosition: val },
            }),
        },
      ];

      for (const item of checks) {
        const lbl = doc.createElement("label");
        lbl.className = "sw-qm-check";
        const cb = doc.createElement("input");
        cb.type = "checkbox";
        cb.checked = item.checked;
        cb.addEventListener("change", () => item.onChange(cb.checked));
        const span = doc.createElement("span");
        span.textContent = item.label;
        lbl.appendChild(cb);
        lbl.appendChild(span);
        quickMenuEl.appendChild(lbl);
      }

      // Footer actions
      const actions = doc.createElement("div");
      actions.className = "sw-qm-actions";

      const resetPosBtn = doc.createElement("button");
      resetPosBtn.type = "button";
      resetPosBtn.className = "sw-ui-btn";
      resetPosBtn.textContent = t(loc, "style.resetPosition", null, "Reset position");
      resetPosBtn.addEventListener("click", () => {
        const nextL =
          layoutMod && layoutMod.resetPosition ? layoutMod.resetPosition(layout) : layout;
        saveSettingsPatch({ layout: nextL });
      });

      const trBtn = doc.createElement("button");
      trBtn.type = "button";
      trBtn.className = "sw-ui-btn";
      trBtn.textContent = t(loc, "popup.openTranscript", null, "Transcript");
      trBtn.addEventListener("click", () => {
        closeQuickMenu(false);
        toggleTranscript(true);
      });

      const tourBtn = doc.createElement("button");
      tourBtn.type = "button";
      tourBtn.className = "sw-ui-btn";
      tourBtn.textContent = t(loc, "onboarding.replayTour", null, "Replay tour");
      tourBtn.addEventListener("click", () => {
        closeQuickMenu(false);
        saveSettingsPatch({ onboardingDone: false });
      });

      actions.appendChild(resetPosBtn);
      actions.appendChild(trBtn);
      actions.appendChild(tourBtn);
      quickMenuEl.appendChild(actions);
    }

    // --- Learning Mini-Bar & Shortcuts ---
    function renderLearningBar() {
      if (!learningBarEl || !doc || !learningCtrl) return;
      const st = learningCtrl.getState();
      const showBar =
        getEffectiveEnabled() &&
        (config.activePresetId === "study" ||
          st.pauseAtEnd ||
          st.loopCue ||
          (config.learning && config.learning.blurTranslation) ||
          st.effectiveCycle.active);

      if (!showBar) {
        learningBarEl.hidden = true;
        return;
      }

      const loc = getUiLocale(config);
      learningBarEl.textContent = "";
      learningBarEl.hidden = false;

      const makeBtn = (label, pressed, onClick) => {
        const b = doc.createElement("button");
        b.type = "button";
        b.className = "sw-ui-btn";
        b.textContent = label;
        if (pressed !== null) b.setAttribute("aria-pressed", String(Boolean(pressed)));
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          onClick();
        });
        return b;
      };

      learningBarEl.appendChild(
        makeBtn("⏮", null, () => {
          const cue = learningCtrl.prevCue();
          if (cue) postToMain("SWIPELATE_YT_SEEK", { timeMs: cue.start, play: false });
        })
      );
      learningBarEl.appendChild(
        makeBtn("↺", null, () => {
          const cue = learningCtrl.replayCue();
          if (cue) postToMain("SWIPELATE_YT_SEEK", { timeMs: cue.start, play: true });
        })
      );
      learningBarEl.appendChild(
        makeBtn("⏭", null, () => {
          const cue = learningCtrl.nextCue();
          if (cue) postToMain("SWIPELATE_YT_SEEK", { timeMs: cue.start, play: false });
        })
      );
      learningBarEl.appendChild(
        makeBtn(
          loc === "vi" ? "Dừng/câu" : "Pause/cue",
          st.pauseAtEnd,
          () => {
            const next = learningCtrl.togglePauseAtEnd().pauseAtEnd;
            saveSettingsPatch({ learning: { ...(config.learning || {}), autoPauseCue: next } });
          }
        )
      );
      learningBarEl.appendChild(
        makeBtn(
          loc === "vi" ? "Lặp" : "Loop",
          st.loopCue,
          () => {
            learningCtrl.toggleLoopCue();
            renderLearningBar();
          }
        )
      );
      learningBarEl.appendChild(
        makeBtn(
          loc === "vi" ? "Mờ dịch" : "Blur",
          Boolean(config.learning && config.learning.blurTranslation),
          () => {
            const next = !(config.learning && config.learning.blurTranslation);
            saveSettingsPatch({ learning: { ...(config.learning || {}), blurTranslation: next } });
          }
        )
      );
    }

    function setupShortcuts() {
      if (!shortcutsMod || !shortcutsMod.ShortcutManager) return;
      if (shortcutMgr) shortcutMgr.destroy();
      const custom = (config.learning && config.learning.shortcuts) || {};
      shortcutMgr = new shortcutsMod.ShortcutManager({
        target: doc,
        bindings: custom,
        handlers: {
          toggleSubtitles: () => saveTabEnabled(!getEffectiveEnabled()),
          prevCue: () => {
            if (!learningCtrl) return;
            const cue = learningCtrl.prevCue();
            if (cue) postToMain("SWIPELATE_YT_SEEK", { timeMs: cue.start, play: false });
          },
          replayCue: () => {
            if (!learningCtrl) return;
            const cue = learningCtrl.replayCue();
            if (cue) postToMain("SWIPELATE_YT_SEEK", { timeMs: cue.start, play: true });
          },
          pauseAtEnd: () => {
            if (!learningCtrl) return;
            const next = learningCtrl.togglePauseAtEnd().pauseAtEnd;
            saveSettingsPatch({ learning: { ...(config.learning || {}), autoPauseCue: next } });
          },
        },
      });
    }

    // --- Interactive Transcript ---
    function getTranscriptMountTarget() {
      if (!doc) return { container: null, placement: "overlay", compact: true };
      const fs = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
      const isShorts = getPlayerType() === "shorts";
      const size = playerAdapter ? playerAdapter.getSizeInfo() : { isCompact: false };
      if (!fs && !isShorts && !size.isCompact) {
        const side = doc.querySelector("#secondary-inner, #secondary");
        if (side) return { container: side, placement: "side", compact: false };
      }
      return {
        container: playerEl || doc.body,
        placement: "overlay",
        compact: Boolean(size.isCompact || isShorts),
      };
    }

    function toggleTranscript(forceState) {
      const next = typeof forceState === "boolean" ? forceState : !transcriptOpen;
      transcriptOpen = next;
      updatePlayerButtons();

      if (!next) {
        if (transcriptPanel) {
          transcriptPanel.destroy();
          transcriptPanel = null;
        }
        return;
      }

      if (!transcriptMod || !transcriptMod.TranscriptPanel) return;
      const mount = getTranscriptMountTarget();
      if (!mount.container) return;

      if (!transcriptPanel) {
        const layout = getEffectiveLayout();
        transcriptPanel = new transcriptMod.TranscriptPanel({
          document: doc,
          locale: getUiLocale(config),
          placement: mount.placement,
          compact: mount.compact,
          video: findActiveVideoElement(),
          showOriginal: layout.showOriginal || rawOriginalCues.length > 0,
          showTranslation: layout.showTranslated || rawTranslatedCues.length > 0,
          onSeek: (startMs) => {
            postToMain("SWIPELATE_YT_SEEK", { timeMs: startMs, play: false });
          },
          onClose: () => {
            toggleTranscript(false);
            if (transcriptBtnEl && typeof transcriptBtnEl.focus === "function") {
              transcriptBtnEl.focus();
            }
          },
          onDownload: (extName, content) => {
            try {
              const blob = new root.Blob([content], { type: "text/plain;charset=utf-8" });
              const url = root.URL.createObjectURL(blob);
              const a = doc.createElement("a");
              a.href = url;
              a.download = `swipelate-${currentVideoId || "transcript"}.${extName}`;
              a.click();
              setTimeout(() => root.URL.revokeObjectURL(url), 1000);
            } catch {}
          },
        });
      }

      if (mount.placement === "side" && mount.container.firstChild) {
        mount.container.insertBefore(transcriptPanel.el, mount.container.firstChild);
      } else {
        mount.container.appendChild(transcriptPanel.el);
      }
      syncTranscriptData();
    }

    function syncTranscriptData() {
      if (!transcriptPanel) return;
      transcriptPanel.setCues(rawOriginalCues, getEffectiveTranslatedCues(), {
        isPartial: captionStatus === "loading" || captionStatus === "retrying",
      });
      transcriptPanel.setCurrentTime(currentTimeMs);
    }

    // --- Fallback Translation via transport.js ---
    function getEffectiveTranslatedCues() {
      if (rawTranslatedCues.length > 0 && config.translationRoute === "youtube_timedtext") {
        return rawTranslatedCues;
      }
      if (fallbackTranslations.size > 0 && rawOriginalCues.length > 0) {
        return rawOriginalCues
          .map((c) => {
            const text = fallbackTranslations.get(c.id);
            return text ? { ...c, text } : null;
          })
          .filter(Boolean);
      }
      return rawTranslatedCues;
    }

    async function maybeTriggerTransportFallback(forceRun) {
      if (!transport || !getEffectiveEnabled() || rawOriginalCues.length === 0) return;

      const route = config.translationRoute || "youtube_timedtext";
      const ytFailed =
        captionStatus === "empty" ||
        captionStatus === "rate_limited" ||
        captionStatus === "network_error";

      let effectiveRoute = route;
      if (route === "youtube_timedtext") {
        if (!ytFailed || !config.allowOnlineFallback) return;
        effectiveRoute = "swipelate_server";
      } else if (route === "swipelate_server" && !config.allowOnlineFallback && !forceRun) {
        return;
      }

      transport.setPreferences({
        locale: getUiLocale(config),
        preferredRoute: effectiveRoute,
        allowOnlineFallback: Boolean(config.allowOnlineFallback),
      });

      const res = await transport.translateWindowed({
        cues: rawOriginalCues,
        currentTimeMs,
        alreadyTranslated: fallbackTranslations,
        target: config.target,
        source: sourceLang || "auto",
        route: effectiveRoute,
        allowOnlineFallback: Boolean(config.allowOnlineFallback),
        onBatch: (items) => {
          for (const it of items) {
            if (it && it.id !== undefined && typeof it.translated === "string") {
              fallbackTranslations.set(it.id, it.translated);
            }
          }
          if (translatedTimeline) {
            translatedTimeline.setCues(getEffectiveTranslatedCues());
          }
          renderCurrentSubtitle();
          syncTranscriptData();
          syncNativeCaptionVisibility();
        },
      });

      if (res && !res.ok && !res.aborted) {
        renderStatusPill();
      } else {
        renderStatusPill();
      }
    }

    // --- Subtitle Rendering & Scoped Native CC Hiding ---
    function syncNativeCaptionVisibility() {
      if (!layoutMod || !playerEl) return;
      const layout = getEffectiveLayout();
      const hasTranslated = getEffectiveTranslatedCues().length > 0;
      const hasOriginal = rawOriginalCues.length > 0;
      const readyToReplace =
        getEffectiveEnabled() &&
        captionStatus !== "same_language" &&
        captionStatus !== "no_tracks" &&
        ((layout.showTranslated && hasTranslated) || (layout.showOriginal && hasOriginal));

      if (readyToReplace) {
        layoutMod.hideNativeCaptions(playerEl, true);
      } else {
        layoutMod.restoreNativeCaptions(playerEl);
      }
    }

    function renderCurrentSubtitle() {
      if (!overlayEl || !boxEl || !origEl || !transEl) return;
      const enabled = getEffectiveEnabled();
      if (!enabled || isAd) {
        boxEl.hidden = true;
        lastRenderedKey = "";
        return;
      }

      const layout = getEffectiveLayout();
      const transCue = translatedTimeline ? translatedTimeline.cueAt(currentTimeMs) : null;
      const origCue = originalTimeline ? originalTimeline.cueAt(currentTimeMs) : null;

      const transText = layout.showTranslated && transCue ? transCue.text : "";
      const origText = layout.showOriginal && origCue ? origCue.text : "";

      const blurActive = Boolean(
        (config.learning && config.learning.blurTranslation) ||
          (learningCtrl && learningCtrl.shouldHideTranslation())
      );
      transEl.classList.toggle("sw-blurred", blurActive);

      const renderKey = `${origText}\n${transText}\n${layout.showOriginal ? 1 : 0}\n${layout.showTranslated ? 1 : 0}\n${config.learning && config.learning.wordClickLookup ? 1 : 0}`;
      if (renderKey === lastRenderedKey && !boxEl.hidden) {
        return;
      }
      lastRenderedKey = renderKey;

      if (!origText && !transText) {
        boxEl.hidden = true;
        return;
      }

      if (layout.showOriginal && origText) {
        if (dictCtrl && config.learning && config.learning.wordClickLookup) {
          dictCtrl.attachVideo(findActiveVideoElement());
          dictCtrl.configure({
            uiLocale: getUiLocale(config),
            hoverLookup: true,
            pauseOnLookup: Boolean(config.learning.pauseOnHover),
          });
          dictCtrl.renderInteractiveCue(origEl, origText, {
            sourceLang: sourceLang || "en",
            targetLang: config.target,
            contextSentence: origText,
          });
        } else {
          origEl.textContent = origText;
        }
        origEl.hidden = false;
        origEl.style.display = "";
      } else {
        origEl.textContent = "";
        origEl.hidden = true;
        origEl.style.display = "none";
      }

      if (layout.showTranslated && transText) {
        transEl.textContent = transText;
        transEl.hidden = false;
        transEl.style.display = "";
      } else {
        transEl.textContent = "";
        transEl.hidden = true;
        transEl.style.display = "none";
      }

      boxEl.hidden = false;
    }

    // --- Event Handling ---
    function onConfigUpdated() {
      const loc = getUiLocale(config);
      if (dictCtrl) dictCtrl.configure({ uiLocale: loc });
      if (learningCtrl) {
        learningCtrl.setPauseAtEnd(Boolean(config.learning && config.learning.autoPauseCue));
        learningCtrl.setProCycleConfig(Boolean(config.proCycleEnabled), config.proCycle || undefined);
      }
      if (transport) {
        transport.setPreferences({
          locale: loc,
          preferredRoute: config.translationRoute,
          allowOnlineFallback: Boolean(config.allowOnlineFallback),
        });
      }
      setupShortcuts();
      ensureOverlayDom();
      applyOverlayLayout();
      updatePlayerButtons();
      renderQuickMenu();
      renderOnboardingIfNeeded();
      renderLearningBar();
      renderStatusPill();
      pushConfigToMain();
      renderCurrentSubtitle();
      syncNativeCaptionVisibility();
    }

    async function hydrateFromTrustedStorage() {
      const res = await sendBgMessage({ type: "CONFIG_GET" });
      if (res && res.ok && res.config) {
        config = sanitizeConfig(res.config);
        if (typeof res.config.enabled === "boolean") tabEnabled = res.config.enabled;
      } else {
        const items = await readLocalStorageFallback([STORAGE_KEY, EXTRA_PREFS_KEY, AUTH_ME_KEY]);
        const merged = {
          ...(items[STORAGE_KEY] || {}),
          ...(items[EXTRA_PREFS_KEY] || {}),
        };
        config = sanitizeConfig(merged);
        tabEnabled = config.autoEnable !== false;
      }

      const authRes = await sendBgMessage({ type: "SWIPELATE_AUTH_GET_STATE" });
      if (authRes && authRes.ok && authRes.signedIn) {
        if (vocabStore) await vocabStore.load(authRes.userId || authRes.email || "guest");
        if (learningCtrl && authRes.profile) {
          learningCtrl.setEntitlement(authRes.profile);
        }
      } else if (vocabStore) {
        await vocabStore.load("guest");
      }

      const meRes = await sendBgMessage({ type: "AUTH_ME" });
      if (meRes && meRes.ok && meRes.me && learningCtrl) {
        learningCtrl.setEntitlement(meRes.me, meRes.cachedAt);
      }

      onConfigUpdated();
      postToMain("SWIPELATE_YT_BRIDGE_READY");
    }

    // Listen to read-only events from MAIN world (NEVER accept SWIPELATE_YT_CONFIG_SAVE!).
    function handleWindowMessage(event) {
      if (disposed || event.source !== root) return;
      const origin = (root.location && root.location.origin) || "";
      if (origin && event.origin !== origin) return;
      const data = event.data;
      if (!data || typeof data !== "object" || typeof data.type !== "string") return;

      // Explicit security boundary: reject any write command from MAIN world.
      if (
        data.type === "SWIPELATE_YT_CONFIG_SAVE" ||
        data.type === "SETTINGS_UPDATE" ||
        data.type === "CONFIG_SET"
      ) {
        return;
      }

      if (data.frameId) {
        if (!mainFrameId) mainFrameId = data.frameId;
        else if (data.frameId !== mainFrameId) return;
      }

      switch (data.type) {
        case "SWIPELATE_YT_MAIN_READY":
          pushConfigToMain();
          postToMain("SWIPELATE_YT_BRIDGE_READY");
          break;

        case "SWIPELATE_YT_TRACKS":
          availableTracks = Array.isArray(data.tracks) ? data.tracks : [];
          if (data.activeTrackKey) activeTrackKey = data.activeTrackKey;
          if (gearOpen) renderQuickMenu();
          break;

        case "SWIPELATE_YT_STATUS":
          if (data.videoId && data.videoId !== currentVideoId) {
            currentVideoId = data.videoId;
            rawOriginalCues = [];
            rawTranslatedCues = [];
            fallbackTranslations.clear();
            if (translatedTimeline) translatedTimeline.clear();
            if (originalTimeline) originalTimeline.clear();
            if (learningCtrl) learningCtrl.setCues([]);
            if (transcriptPanel) transcriptPanel.clear();
            if (transport) transport.navigate();
            if (dictCtrl) dictCtrl.close({ restoreFocus: false });
          }
          captionStatus = data.status || "idle";
          captionErrorCode = data.errorCode || null;
          captionNoticeCode = data.noticeCode || null;
          captionRetryAttempt = Number(data.retryAttempt) || 0;
          if (data.sourceLang) sourceLang = data.sourceLang;
          if (data.trackKey && activeTrackKey && data.trackKey !== activeTrackKey) {
            // A different track is loading: never keep showing the previous track's lines.
            rawOriginalCues = [];
            rawTranslatedCues = [];
            fallbackTranslations.clear();
            if (translatedTimeline) translatedTimeline.clear();
            if (originalTimeline) originalTimeline.clear();
            if (learningCtrl) learningCtrl.setCues([]);
          }
          if (data.trackKey) activeTrackKey = data.trackKey;
          ensureOverlayDom();
          renderCurrentSubtitle();
          renderStatusPill();
          syncNativeCaptionVisibility();
          if (
            captionStatus === "empty" ||
            captionStatus === "rate_limited" ||
            captionStatus === "network_error"
          ) {
            maybeTriggerTransportFallback(false);
          }
          break;

        case "SWIPELATE_YT_CUES":
          if (data.videoId && data.videoId !== currentVideoId) {
            currentVideoId = data.videoId;
            fallbackTranslations.clear();
          }
          if (data.sourceLang) sourceLang = data.sourceLang;
          if (data.trackKey) activeTrackKey = data.trackKey;
          rawTranslatedCues = Array.isArray(data.translatedCues) ? data.translatedCues : [];
          rawOriginalCues = Array.isArray(data.originalCues) ? data.originalCues : [];
          if (translatedTimeline) translatedTimeline.setCues(getEffectiveTranslatedCues());
          if (originalTimeline) originalTimeline.setCues(rawOriginalCues);
          if (learningCtrl) {
            learningCtrl.attachVideo(findActiveVideoElement());
            learningCtrl.setCues(rawOriginalCues.length ? rawOriginalCues : rawTranslatedCues);
          }
          ensureOverlayDom();
          renderCurrentSubtitle();
          syncTranscriptData();
          syncNativeCaptionVisibility();
          if (
            rawOriginalCues.length > 0 &&
            (config.translationRoute === "desktop" || config.translationRoute === "swipelate_server")
          ) {
            maybeTriggerTransportFallback(false);
          }
          break;

        case "SWIPELATE_YT_TIME":
          currentTimeMs = Number.isFinite(Number(data.timeMs)) ? Number(data.timeMs) : 0;
          isPlaying = !data.paused;
          isAd = Boolean(data.isAd);
          if (learningCtrl) {
            learningCtrl.attachVideo(findActiveVideoElement());
            learningCtrl.setAdPlaying(isAd);
            if (isPlaying && !isAd) {
              learningCtrl.onTick(currentTimeMs);
            }
          }
          renderCurrentSubtitle();
          if (transcriptPanel && transcriptOpen) {
            transcriptPanel.setCurrentTime(currentTimeMs);
          }
          break;

        default:
          break;
      }
    }

    root.addEventListener("message", handleWindowMessage);

    // Storage sync listener (live updates from popup.js or other tabs)
    if (root.chrome && root.chrome.storage && root.chrome.storage.onChanged) {
      root.chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local") return;
        if (changes[STORAGE_KEY] || changes[EXTRA_PREFS_KEY] || changes[TAB_STATES_KEY]) {
          hydrateFromTrustedStorage();
        }
        if (changes[AUTH_ME_KEY] && changes[AUTH_ME_KEY].newValue && learningCtrl) {
          const val = changes[AUTH_ME_KEY].newValue;
          learningCtrl.setEntitlement(val.data || val, val.cachedAt);
        }
      });
    }

    // Popup live query / action handler
    if (root.chrome && root.chrome.runtime && root.chrome.runtime.onMessage) {
      root.chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || typeof msg !== "object") return false;
        if (msg.type === "SWIPELATE_TAB_QUERY_STATUS") {
          sendResponse({
            ok: true,
            videoId: currentVideoId,
            enabled: getEffectiveEnabled(),
            status: captionStatus,
            errorCode: captionErrorCode,
            noticeCode: captionNoticeCode,
            sourceLang,
            activeTrackKey,
            tracks: availableTracks,
          });
          return true;
        }
        if (msg.type === "SWIPELATE_TAB_COMMAND") {
          if (msg.command === "retry") {
            postToMain("SWIPELATE_YT_RETRY");
          } else if (msg.command === "selectTrack" && typeof msg.trackKey === "string") {
            activeTrackKey = msg.trackKey;
            rawOriginalCues = [];
            rawTranslatedCues = [];
            fallbackTranslations.clear();
            if (translatedTimeline) translatedTimeline.clear();
            if (originalTimeline) originalTimeline.clear();
            renderCurrentSubtitle();
            syncTranscriptData();
            syncNativeCaptionVisibility();
            postToMain("SWIPELATE_YT_SELECT_TRACK", { trackKey: msg.trackKey });
          } else if (msg.command === "openTranscript") {
            toggleTranscript(true);
          } else if (msg.command === "resetPosition") {
            const layout = getEffectiveLayout();
            const nextL =
              layoutMod && layoutMod.resetPosition ? layoutMod.resetPosition(layout) : layout;
            saveSettingsPatch({ layout: nextL });
          }
          sendResponse({ ok: true });
          return true;
        }
        return false;
      });
    }

    // Embed restriction fallback check & DOM mount observer
    function init() {
      if (playerAdapter && !playerAdapter.canAccessFrame() && doc && doc.body) {
        playerAdapter.renderFallbackBanner(doc.body, null, getUiLocale(config));
        return;
      }

      hydrateFromTrustedStorage();

      if (doc && typeof doc.addEventListener === "function") {
        doc.addEventListener("yt-navigate-finish", () => {
          lastRenderedKey = "";
          rawOriginalCues = [];
          rawTranslatedCues = [];
          fallbackTranslations.clear();
          if (translatedTimeline) translatedTimeline.clear();
          if (originalTimeline) originalTimeline.clear();
          if (learningCtrl) learningCtrl.setCues([]);
          if (transcriptPanel) transcriptPanel.clear();
          if (dictCtrl) dictCtrl.close({ restoreFocus: false });
          renderCurrentSubtitle();
          ensureOverlayDom();
          postToMain("SWIPELATE_YT_BRIDGE_READY");
        });
      }

      if (typeof MutationObserver !== "undefined" && doc && doc.documentElement) {
        let mountCheckScheduled = false;
        observer = new MutationObserver(() => {
          if (mountCheckScheduled || disposed) return;
          mountCheckScheduled = true;
          Promise.resolve().then(() => {
            mountCheckScheduled = false;
            if (disposed) return;
            const p = findActivePlayerElement();
            if (p && (!overlayEl || !overlayEl.isConnected || !toggleBtnEl || !toggleBtnEl.isConnected)) {
              ensureOverlayDom();
            }
          });
        });
        observer.observe(doc.documentElement, { childList: true, subtree: true });
      }
    }

    if (doc && doc.readyState === "loading") {
      doc.addEventListener("DOMContentLoaded", init, { once: true });
    } else {
      init();
    }

    return {
      dispose() {
        disposed = true;
        if (boxResizeObserver) boxResizeObserver.disconnect();
        root.removeEventListener("message", handleWindowMessage);
        if (observer) observer.disconnect();
        if (dragCtrl) dragCtrl.destroy();
        if (shortcutMgr) shortcutMgr.destroy();
        if (learningCtrl) learningCtrl.destroy();
        if (dictCtrl) dictCtrl.destroy();
        if (transcriptPanel) transcriptPanel.destroy();
        if (playerAdapter) playerAdapter.dispose();
        if (shortsAdapter) shortsAdapter.dispose();
        if (playerEl && layoutMod) layoutMod.restoreNativeCaptions(playerEl);
      },
    };
  }

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.bridge = { createBridgeController };
  root.SwipelateExt.activeBridge = createBridgeController();
})(typeof globalThis !== "undefined" ? globalThis : this);
