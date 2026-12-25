// Swipelate YouTube Extension — Versioned Settings, Presets, Migration & Sync.
((root) => {
  "use strict";

  const SCHEMA_VERSION = 2;
  const STORAGE_KEY = "swipelate_yt_config";
  // Early defaults that clashed with the page's own keys; treat them as "not customised".
  const LEGACY_SHORTCUTS = {
    toggleSubtitles: "Alt+S",
    prevCue: "ArrowLeft",
    nextCue: "ArrowRight",
    replayCue: "R",
    saveWord: "S",
    openTranscript: "T",
    loopCue: "L",
  };
  const SYNC_STORAGE_KEY = "swipelate_yt_sync_v2";
  const LEGACY_LOCAL_CONFIG_KEY = "qt_yt_config";
  const LEGACY_LOCAL_LANG_KEY = "qt_yt_lang";
  const DEFAULT_DEBOUNCE_MS = 500;
  const SYNC_QUOTA_BYTES = 102400;
  const SYNC_QUOTA_BYTES_PER_ITEM = 8192;

  const SYNC_STATUS = {
    LOCAL_ONLY: "local_only",
    PENDING_SYNC: "pending_sync",
    SYNCED: "synced",
    SYNC_ERROR: "sync_error",
  };

  const BUILTIN_PRESETS = {
    watch: {
      id: "watch",
      builtin: true,
      names: { vi: "Xem hiểu", en: "Watch & understand" },
      patch: {
        bilingual: false,
        learning: {
          blurTranslation: false,
          pauseOnHover: false,
          autoPauseCue: false,
          wordClickLookup: false,
        },
      },
    },
    study: {
      id: "study",
      builtin: true,
      names: { vi: "Học ngoại ngữ", en: "Language study" },
      patch: {
        bilingual: true,
        learning: {
          blurTranslation: true,
          pauseOnHover: false,
          autoPauseCue: false,
          wordClickLookup: true,
        },
      },
    },
  };

  const DEFAULT_STYLE = {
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
    offsetX: 0,
    offsetY: 0,
  };

  const DEFAULT_LEARNING = {
    blurTranslation: false,
    pauseOnHover: false,
    autoPauseCue: false,
    wordClickLookup: false,
    playbackRate: 1,
    shortcuts: {
      toggleSubtitles: "Alt+Shift+S",
      toggleBilingual: "Alt+B",
      toggleBlur: "Alt+H",
      prevCue: "Alt+Shift+Left",
      nextCue: "Alt+Shift+Right",
      replayCue: "Alt+Shift+R",
      saveWord: "Alt+Shift+W",
      openTranscript: "Alt+Shift+T",
      loopCue: "Alt+Shift+L",
    },
  };

  const SYNCABLE_KEYS = [
    "schemaVersion",
    "uiLocale",
    "autoEnable",
    "target",
    "bilingual",
    "activePresetId",
    "customPresets",
    "style",
    "learning",
    "onboardingDone",
    "syncEnabled",
    "fieldRevs",
  ];

  const FORBIDDEN_SYNC_KEYS = new Set([
    "token",
    "tokens",
    "accountToken",
    "authToken",
    "accessToken",
    "refreshToken",
    "sessionToken",
    "apiKey",
    "secret",
    "vocab",
    "vocabCards",
    "flashcards",
    "cards",
    "transcript",
    "transcripts",
    "cues",
    "translatedCues",
    "originalCues",
    "timedtextUrl",
    "timedtextUrls",
    "lastAddress",
    "trackUrl",
    "baseUrl",
    "enabled",
    "tabEnabled",
    "tabState",
    "tabStates",
    "tabs",
    "videoId",
    "currentVideoId",
    "syncStatus",
    "lastSyncError",
    "lastSyncedAt",
    "migratedLegacy",
    "reopenTimer",
  ]);

  function cloneJson(val) {
    if (val === null || typeof val !== "object") return val;
    if (Array.isArray(val)) return val.map(cloneJson);
    const out = {};
    for (const k of Object.keys(val)) {
      out[k] = cloneJson(val[k]);
    }
    return out;
  }

  function isValidLangTag(lang) {
    return typeof lang === "string" && /^[a-zA-Z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(lang.trim());
  }

  function clampNumber(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function createDeviceId() {
    try {
      if (root.crypto && typeof root.crypto.randomUUID === "function") {
        return root.crypto.randomUUID();
      }
    } catch {}
    return "dev-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now().toString(36);
  }

  function createDefaultSettings(overrides) {
    const base = {
      schemaVersion: SCHEMA_VERSION,
      uiLocale: "auto",
      autoEnable: true,
      target: "vi",
      bilingual: false,
      activePresetId: "watch",
      customPresets: [],
      style: { ...DEFAULT_STYLE },
      learning: {
        ...DEFAULT_LEARNING,
        shortcuts: { ...DEFAULT_LEARNING.shortcuts },
      },
      onboardingDone: false,
      syncEnabled: true,
      migratedLegacy: false,
      deviceId: createDeviceId(),
      fieldRevs: {},
    };
    if (!overrides || typeof overrides !== "object") return base;
    return normalizeSettings({ ...base, ...overrides });
  }

  function sanitizeStyle(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    return {
      fontSize: clampNumber(s.fontSize, 12, 48, DEFAULT_STYLE.fontSize),
      fontWeight: clampNumber(s.fontWeight, 300, 800, DEFAULT_STYLE.fontWeight),
      transColor: typeof s.transColor === "string" && s.transColor.trim() ? s.transColor.trim() : DEFAULT_STYLE.transColor,
      origColor: typeof s.origColor === "string" && s.origColor.trim() ? s.origColor.trim() : DEFAULT_STYLE.origColor,
      bgColor: typeof s.bgColor === "string" && s.bgColor.trim() ? s.bgColor.trim() : DEFAULT_STYLE.bgColor,
      bgOpacity: clampNumber(s.bgOpacity, 0, 1, DEFAULT_STYLE.bgOpacity),
      borderRadius: clampNumber(s.borderRadius, 0, 24, DEFAULT_STYLE.borderRadius),
      textShadow: s.textShadow !== undefined ? Boolean(s.textShadow) : DEFAULT_STYLE.textShadow,
      lineGap: clampNumber(s.lineGap, 0, 24, DEFAULT_STYLE.lineGap),
      origPosition: s.origPosition === "below" ? "below" : "above",
      dragEnabled: s.dragEnabled !== undefined ? Boolean(s.dragEnabled) : DEFAULT_STYLE.dragEnabled,
      lockPosition: Boolean(s.lockPosition),
      offsetX: clampNumber(s.offsetX, -2000, 2000, 0),
      offsetY: clampNumber(s.offsetY, -2000, 2000, 0),
    };
  }

  function sanitizeLearning(raw) {
    const l = raw && typeof raw === "object" ? raw : {};
    const rawShortcuts = l.shortcuts && typeof l.shortcuts === "object" ? l.shortcuts : {};
    const shortcuts = {};
    for (const k of Object.keys(DEFAULT_LEARNING.shortcuts)) {
      const val = rawShortcuts[k];
      shortcuts[k] = typeof val === "string" && val.trim() && val.trim() !== LEGACY_SHORTCUTS[k] ? val.trim() : DEFAULT_LEARNING.shortcuts[k];
    }
    return {
      blurTranslation: Boolean(l.blurTranslation),
      pauseOnHover: Boolean(l.pauseOnHover),
      autoPauseCue: Boolean(l.autoPauseCue),
      wordClickLookup: Boolean(l.wordClickLookup),
      playbackRate: clampNumber(l.playbackRate, 0.25, 4, 1),
      shortcuts,
    };
  }

  function sanitizeCustomPreset(item) {
    if (!item || typeof item !== "object") return null;
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
    const name = typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 64) : "";
    if (!id || !name || id === "watch" || id === "study") return null;
    const cfg = item.config && typeof item.config === "object" ? item.config : {};
    return {
      id,
      name,
      createdAt: Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : Date.now(),
      updatedAt: Number.isFinite(Number(item.updatedAt)) ? Number(item.updatedAt) : Date.now(),
      config: {
        target: isValidLangTag(cfg.target) ? cfg.target.trim() : "vi",
        bilingual: Boolean(cfg.bilingual),
        style: sanitizeStyle(cfg.style),
        learning: sanitizeLearning(cfg.learning),
      },
    };
  }

  function sanitizeFieldRevs(raw) {
    if (!raw || typeof raw !== "object") return {};
    const out = {};
    for (const field of Object.keys(raw)) {
      if (!SYNCABLE_KEYS.includes(field) || field === "fieldRevs" || field === "schemaVersion") continue;
      const entry = raw[field];
      if (!entry || typeof entry !== "object") continue;
      out[field] = {
        rev: clampNumber(entry.rev, 0, Number.MAX_SAFE_INTEGER, 0),
        ts: clampNumber(entry.ts, 0, Number.MAX_SAFE_INTEGER, 0),
        node: typeof entry.node === "string" ? entry.node.slice(0, 64) : "",
      };
    }
    return out;
  }

  function normalizeSettings(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const customPresets = Array.isArray(r.customPresets)
      ? r.customPresets.map(sanitizeCustomPreset).filter(Boolean)
      : [];

    const validIds = new Set(["watch", "study", ...customPresets.map((p) => p.id)]);
    const activePresetId =
      typeof r.activePresetId === "string" && validIds.has(r.activePresetId) ? r.activePresetId : "watch";

    let uiLocale = "auto";
    if (r.uiLocale === "vi" || r.uiLocale === "en" || r.uiLocale === "auto") {
      uiLocale = r.uiLocale;
    }

    const autoEnable =
      typeof r.autoEnable === "boolean"
        ? r.autoEnable
        : typeof r.enabled === "boolean"
          ? r.enabled
          : true;

    return {
      schemaVersion: SCHEMA_VERSION,
      uiLocale,
      autoEnable,
      target: isValidLangTag(r.target) ? r.target.trim() : "vi",
      bilingual: Boolean(r.bilingual),
      activePresetId,
      customPresets,
      style: sanitizeStyle(r.style),
      learning: sanitizeLearning(r.learning),
      onboardingDone: Boolean(r.onboardingDone),
      syncEnabled: r.syncEnabled !== undefined ? Boolean(r.syncEnabled) : true,
      migratedLegacy: Boolean(r.migratedLegacy),
      deviceId: typeof r.deviceId === "string" && r.deviceId.trim() ? r.deviceId.trim() : createDeviceId(),
      fieldRevs: sanitizeFieldRevs(r.fieldRevs),
    };
  }

  function containsForbiddenSyncValue(val) {
    if (typeof val !== "string") return false;
    return (
      /\/api\/timedtext/i.test(val) ||
      /[?&](pot|signature|sig|expire|xosf)=/i.test(val)
    );
  }

  function deepStripForbidden(obj) {
    if (obj === null || typeof obj !== "object") {
      return containsForbiddenSyncValue(obj) ? undefined : obj;
    }
    if (Array.isArray(obj)) {
      return obj.map(deepStripForbidden).filter((v) => v !== undefined);
    }
    const out = {};
    for (const key of Object.keys(obj)) {
      if (FORBIDDEN_SYNC_KEYS.has(key)) continue;
      const cleaned = deepStripForbidden(obj[key]);
      if (cleaned !== undefined) out[key] = cleaned;
    }
    return out;
  }

  /**
   * Strictly strips tokens, vocab cards, transcript, timedtext URLs,
   * and ephemeral per-tab state before writing to chrome.storage.sync.
   */
  function sanitizeForSync(settings) {
    const normalized = normalizeSettings(settings);
    const out = {};
    for (const key of SYNCABLE_KEYS) {
      if (Object.prototype.hasOwnProperty.call(normalized, key)) {
        out[key] = deepStripForbidden(cloneJson(normalized[key]));
      }
    }
    return out;
  }

  /**
   * One-time migration from v1 extension storage (`swipelate_yt_config`)
   * and legacy page `localStorage` (`qt_yt_config`, `qt_yt_lang`).
   * Never overwrites already-migrated v2 settings with page `localStorage`.
   */
  function migrateSettings(rawExtensionStorage, rawLegacyLocalStorage) {
    // Already v2 (or explicitly migrated): never let page localStorage overwrite.
    if (
      rawExtensionStorage &&
      typeof rawExtensionStorage === "object" &&
      (Number(rawExtensionStorage.schemaVersion) >= SCHEMA_VERSION || rawExtensionStorage.migratedLegacy === true)
    ) {
      return {
        settings: normalizeSettings({ ...rawExtensionStorage, migratedLegacy: true }),
        migrated: false,
        source: "existing_v2",
      };
    }

    // V1 extension storage exists (`swipelate_yt_config` without schemaVersion).
    if (rawExtensionStorage && typeof rawExtensionStorage === "object") {
      const migrated = normalizeSettings({
        ...rawExtensionStorage,
        schemaVersion: SCHEMA_VERSION,
        autoEnable: rawExtensionStorage.enabled !== undefined ? rawExtensionStorage.enabled !== false : true,
        migratedLegacy: true,
      });
      return {
        settings: migrated,
        migrated: true,
        source: "extension_v1",
      };
    }

    // Legacy page localStorage (`qt_yt_config` / `qt_yt_lang`) only when extension storage is empty.
    const legacy = rawLegacyLocalStorage && typeof rawLegacyLocalStorage === "object" ? rawLegacyLocalStorage : {};
    let legacyParsed = null;
    if (legacy.config && typeof legacy.config === "object") {
      legacyParsed = legacy.config;
    } else if (typeof legacy.config === "string" && legacy.config.trim()) {
      try {
        legacyParsed = JSON.parse(legacy.config);
      } catch {
        legacyParsed = null;
      }
    }

    if (legacyParsed || (typeof legacy.lang === "string" && isValidLangTag(legacy.lang))) {
      const target =
        (legacyParsed && isValidLangTag(legacyParsed.target) && legacyParsed.target) ||
        (isValidLangTag(legacy.lang) && legacy.lang) ||
        "vi";
      const migrated = normalizeSettings({
        schemaVersion: SCHEMA_VERSION,
        autoEnable: legacyParsed && legacyParsed.enabled !== undefined ? legacyParsed.enabled !== false : true,
        target,
        bilingual: Boolean(legacyParsed && legacyParsed.bilingual),
        migratedLegacy: true,
      });
      return {
        settings: migrated,
        migrated: true,
        source: legacyParsed ? "localStorage_config" : "localStorage_lang",
      };
    }

    // Fresh install defaults.
    return {
      settings: createDefaultSettings({ migratedLegacy: true }),
      migrated: true,
      source: "defaults",
    };
  }

  function readLegacyFromPageStorage(storageObj) {
    const store = storageObj || (function () {
      try {
        return root.localStorage;
      } catch {
        return null;
      }
    })();
    if (!store || typeof store.getItem !== "function") return null;
    try {
      const config = store.getItem(LEGACY_LOCAL_CONFIG_KEY);
      const lang = store.getItem(LEGACY_LOCAL_LANG_KEY);
      if (!config && !lang) return null;
      return { config, lang };
    } catch {
      return null;
    }
  }

  /**
   * Compare two per-field revision entries deterministically:
   * 1) Higher timestamp `ts` wins
   * 2) Higher revision `rev` wins
   * 3) Lexicographically higher `node` (deviceId) wins as deterministic tie-breaker
   * Returns >0 if A wins, <0 if B wins, 0 if identical metadata.
   */
  function compareFieldMeta(metaA, metaB) {
    const a = metaA || { rev: 0, ts: 0, node: "" };
    const b = metaB || { rev: 0, ts: 0, node: "" };
    if (a.ts !== b.ts) return a.ts > b.ts ? 1 : -1;
    if (a.rev !== b.rev) return a.rev > b.rev ? 1 : -1;
    if (a.node !== b.node) return String(a.node) > String(b.node) ? 1 : -1;
    return 0;
  }

  function mergeSyncedSettings(localRaw, remoteRaw) {
    const local = normalizeSettings(localRaw);
    const remote = sanitizeForSync(remoteRaw);
    const merged = normalizeSettings(local);
    const trackedFields = SYNCABLE_KEYS.filter((k) => k !== "schemaVersion" && k !== "fieldRevs");

    for (const field of trackedFields) {
      if (!Object.prototype.hasOwnProperty.call(remote, field)) continue;
      const localMeta = local.fieldRevs[field] || { rev: 0, ts: 0, node: local.deviceId || "" };
      const remoteMeta = (remote.fieldRevs && remote.fieldRevs[field]) || { rev: 0, ts: 0, node: "" };
      const cmp = compareFieldMeta(remoteMeta, localMeta);
      if (cmp > 0) {
        merged[field] = cloneJson(remote[field]);
        merged.fieldRevs[field] = { ...remoteMeta };
      } else if (cmp === 0) {
        // Deterministic value-level tie-breaker when timestamps/revs/nodes match.
        const localStr = JSON.stringify(local[field]);
        const remoteStr = JSON.stringify(remote[field]);
        if (remoteStr !== localStr && remoteStr > localStr) {
          merged[field] = cloneJson(remote[field]);
        }
      }
    }

    return normalizeSettings(merged);
  }

  function applyPatchWithRevs(settings, patch, opts) {
    const current = normalizeSettings(settings);
    const now = opts && Number.isFinite(opts.now) ? opts.now : Date.now();
    const node = (opts && opts.node) || current.deviceId || "local";
    const next = cloneJson(current);
    const nextRevs = { ...current.fieldRevs };

    const safePatch = patch && typeof patch === "object" ? patch : {};
    for (const key of Object.keys(safePatch)) {
      if (key === "fieldRevs" || key === "schemaVersion" || FORBIDDEN_SYNC_KEYS.has(key)) continue;
      if (key === "style" && safePatch.style && typeof safePatch.style === "object") {
        next.style = sanitizeStyle({ ...current.style, ...safePatch.style });
      } else if (key === "learning" && safePatch.learning && typeof safePatch.learning === "object") {
        next.learning = sanitizeLearning({
          ...current.learning,
          ...safePatch.learning,
          shortcuts: {
            ...current.learning.shortcuts,
            ...(safePatch.learning.shortcuts || {}),
          },
        });
      } else {
        next[key] = cloneJson(safePatch[key]);
      }

      if (SYNCABLE_KEYS.includes(key)) {
        const prevRev = (nextRevs[key] && nextRevs[key].rev) || 0;
        nextRevs[key] = { rev: prevRev + 1, ts: now, node };
      }
    }
    next.fieldRevs = nextRevs;
    return normalizeSettings(next);
  }

  function applyPreset(settings, presetId, opts) {
    const options = opts || {};
    const isPro = Boolean(options.isPro);
    const current = normalizeSettings(settings);

    if (BUILTIN_PRESETS[presetId]) {
      const preset = BUILTIN_PRESETS[presetId];
      return applyPatchWithRevs(
        current,
        {
          activePresetId: preset.id,
          bilingual: preset.patch.bilingual,
          learning: preset.patch.learning,
        },
        options
      );
    }

    const custom = current.customPresets.find((p) => p.id === presetId);
    if (!custom) {
      throw new Error(`Unknown preset: ${presetId}`);
    }
    if (!isPro) {
      const err = new Error("Custom presets require Swipelate Pro");
      err.code = "PRO_REQUIRED";
      throw err;
    }

    return applyPatchWithRevs(
      current,
      {
        activePresetId: custom.id,
        target: custom.config.target,
        bilingual: custom.config.bilingual,
        style: custom.config.style,
        learning: custom.config.learning,
      },
      options
    );
  }

  function createCustomPreset(settings, name, opts) {
    const options = opts || {};
    if (!options.isPro) {
      const err = new Error("Custom presets require Swipelate Pro");
      err.code = "PRO_REQUIRED";
      throw err;
    }
    const cleanName = typeof name === "string" ? name.trim().slice(0, 64) : "";
    if (!cleanName) {
      const err = new Error("Preset name is required");
      err.code = "INVALID_NAME";
      throw err;
    }
    const current = normalizeSettings(settings);
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const id =
      (options.id && String(options.id).trim()) ||
      "custom-" + now.toString(36) + "-" + Math.random().toString(36).slice(2, 6);

    const newPreset = {
      id,
      name: cleanName,
      createdAt: now,
      updatedAt: now,
      config: {
        target: current.target,
        bilingual: current.bilingual,
        style: cloneJson(current.style),
        learning: cloneJson(current.learning),
      },
    };

    const nextPresets = [...current.customPresets, newPreset];
    return applyPatchWithRevs(
      current,
      {
        customPresets: nextPresets,
        activePresetId: id,
      },
      options
    );
  }

  function exportCustomPreset(settings, presetId) {
    const current = normalizeSettings(settings);
    const preset = current.customPresets.find((p) => p.id === presetId);
    if (!preset) return null;
    return JSON.stringify(
      {
        schemaVersion: SCHEMA_VERSION,
        preset: cloneJson(preset),
      },
      null,
      2
    );
  }

  function resolvePresetForTier(settings, isPro) {
    const current = normalizeSettings(settings);
    const isCustom = !BUILTIN_PRESETS[current.activePresetId];
    const hasCustom = current.customPresets.length > 0;
    if (!isPro && isCustom) {
      return {
        effectivePresetId: "watch",
        downgraded: true,
        preservedCustomPresets: cloneJson(current.customPresets),
      };
    }
    return {
      effectivePresetId: current.activePresetId,
      downgraded: !isPro && hasCustom,
      preservedCustomPresets: cloneJson(current.customPresets),
    };
  }

  function resolveEffectiveConfig(settings, tabEnabledOverride) {
    const normalized = normalizeSettings(settings);
    const enabled = typeof tabEnabledOverride === "boolean" ? tabEnabledOverride : normalized.autoEnable;
    return {
      ...normalized,
      enabled,
    };
  }

  function isQuotaExceededError(err) {
    if (!err) return false;
    const msg = String(err.message || err || "");
    return /QUOTA_BYTES|QUOTA_BYTES_PER_ITEM|QuotaExceeded/i.test(msg);
  }

  class SettingsStore {
    constructor(options) {
      const opts = options || {};
      this.storage = opts.storage || (root.chrome && root.chrome.storage) || null;
      this.pageStorage = opts.pageStorage || null;
      this.debounceMs = Number.isFinite(opts.debounceMs) ? opts.debounceMs : DEFAULT_DEBOUNCE_MS;
      this.nowFn = typeof opts.now === "function" ? opts.now : () => Date.now();
      this.settings = createDefaultSettings();
      this.tabStates = new Map();
      this.syncStatus = SYNC_STATUS.LOCAL_ONLY;
      this.lastSyncError = null;
      this.lastSyncedAt = null;
      this._syncTimer = null;
      this._listeners = new Set();
      this._pendingFlushResolvers = [];
    }

    onChange(fn) {
      if (typeof fn !== "function") return () => {};
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    }

    _emit() {
      const snapshot = this.getState();
      for (const fn of this._listeners) {
        try {
          fn(snapshot);
        } catch {}
      }
    }

    getState() {
      return {
        settings: cloneJson(this.settings),
        syncStatus: this.syncStatus,
        lastSyncError: this.lastSyncError,
        lastSyncedAt: this.lastSyncedAt,
      };
    }

    getTabEnabled(tabId) {
      if (tabId !== undefined && tabId !== null && this.tabStates.has(tabId)) {
        return Boolean(this.tabStates.get(tabId).enabled);
      }
      return this.settings.autoEnable;
    }

    setTabEnabled(tabId, enabled, meta) {
      if (tabId === undefined || tabId === null) return this.getTabEnabled(tabId);
      const prev = this.tabStates.get(tabId) || {};
      const nextState = {
        ...prev,
        ...(meta && typeof meta === "object" ? meta : {}),
        enabled: Boolean(enabled),
        updatedAt: this.nowFn(),
      };
      this.tabStates.set(tabId, nextState);
      this._emit();
      return nextState.enabled;
    }

    clearTabState(tabId) {
      this.tabStates.delete(tabId);
    }

    getEffectiveConfig(tabId) {
      const override =
        tabId !== undefined && tabId !== null && this.tabStates.has(tabId)
          ? this.tabStates.get(tabId).enabled
          : undefined;
      return resolveEffectiveConfig(this.settings, override);
    }

    async _storageGet(area, key) {
      const areaObj = this.storage && this.storage[area];
      if (!areaObj || typeof areaObj.get !== "function") return undefined;
      return new Promise((resolve, reject) => {
        try {
          if (areaObj.get.length <= 1) {
            const res = areaObj.get(key);
            if (res && typeof res.then === "function") {
              res.then((items) => resolve(items && items[key]), reject);
              return;
            }
          }
          areaObj.get(key, (items) => {
            const err = root.chrome && root.chrome.runtime && root.chrome.runtime.lastError;
            if (err) reject(new Error(err.message || String(err)));
            else resolve(items && items[key]);
          });
        } catch (err) {
          reject(err);
        }
      });
    }

    async _storageSet(area, obj) {
      const areaObj = this.storage && this.storage[area];
      if (!areaObj || typeof areaObj.set !== "function") return;
      return new Promise((resolve, reject) => {
        try {
          if (areaObj.set.length <= 1) {
            const res = areaObj.set(obj);
            if (res && typeof res.then === "function") {
              res.then(resolve, reject);
              return;
            }
          }
          areaObj.set(obj, () => {
            const err = root.chrome && root.chrome.runtime && root.chrome.runtime.lastError;
            if (err) reject(new Error(err.message || String(err)));
            else resolve();
          });
        } catch (err) {
          reject(err);
        }
      });
    }

    async load() {
      let localRaw;
      try {
        localRaw = await this._storageGet("local", STORAGE_KEY);
      } catch {
        localRaw = undefined;
      }

      const legacyRaw = readLegacyFromPageStorage(this.pageStorage);
      const migrated = migrateSettings(localRaw, legacyRaw);
      this.settings = migrated.settings;

      if (migrated.migrated) {
        try {
          await this._storageSet("local", { [STORAGE_KEY]: this.settings });
        } catch {}
      }

      if (!this.settings.syncEnabled || !this.storage || !this.storage.sync) {
        this.syncStatus = SYNC_STATUS.LOCAL_ONLY;
        this._emit();
        return this.getState();
      }

      try {
        const remoteRaw = await this._storageGet("sync", SYNC_STORAGE_KEY);
        if (remoteRaw && typeof remoteRaw === "object") {
          const merged = mergeSyncedSettings(this.settings, remoteRaw);
          this.settings = merged;
          await this._storageSet("local", { [STORAGE_KEY]: this.settings });
        }
        this.syncStatus = SYNC_STATUS.SYNCED;
        this.lastSyncError = null;
      } catch (err) {
        this.syncStatus = SYNC_STATUS.SYNC_ERROR;
        this.lastSyncError = isQuotaExceededError(err) ? "QUOTA_BYTES" : String(err && err.message ? err.message : err);
      }

      this._emit();
      return this.getState();
    }

    async update(patch) {
      this.settings = applyPatchWithRevs(this.settings, patch, {
        now: this.nowFn(),
        node: this.settings.deviceId,
      });

      // Local-first write immediately.
      try {
        await this._storageSet("local", { [STORAGE_KEY]: this.settings });
      } catch {}

      if (!this.settings.syncEnabled || !this.storage || !this.storage.sync) {
        this._cancelPendingSync();
        this.syncStatus = SYNC_STATUS.LOCAL_ONLY;
        this.lastSyncError = null;
        this._emit();
        return this.getState();
      }

      this.syncStatus = SYNC_STATUS.PENDING_SYNC;
      this._emit();
      this._scheduleSync();
      return this.getState();
    }

    _cancelPendingSync() {
      if (this._syncTimer) {
        clearTimeout(this._syncTimer);
        this._syncTimer = null;
      }
      const resolvers = this._pendingFlushResolvers.splice(0);
      for (const r of resolvers) r(this.getState());
    }

    _scheduleSync() {
      if (this._syncTimer) clearTimeout(this._syncTimer);
      this._syncTimer = setTimeout(() => {
        this._syncTimer = null;
        this.flushSync();
      }, this.debounceMs);
    }

    waitForSync() {
      if (this.syncStatus !== SYNC_STATUS.PENDING_SYNC && !this._syncTimer) {
        return Promise.resolve(this.getState());
      }
      return new Promise((resolve) => {
        this._pendingFlushResolvers.push(resolve);
      });
    }

    async flushSync() {
      if (this._syncTimer) {
        clearTimeout(this._syncTimer);
        this._syncTimer = null;
      }

      const finish = () => {
        this._emit();
        const resolvers = this._pendingFlushResolvers.splice(0);
        const state = this.getState();
        for (const r of resolvers) r(state);
        return state;
      };

      if (!this.settings.syncEnabled || !this.storage || !this.storage.sync) {
        this.syncStatus = SYNC_STATUS.LOCAL_ONLY;
        this.lastSyncError = null;
        return finish();
      }

      const payload = sanitizeForSync(this.settings);
      const serialized = JSON.stringify(payload);
      if (serialized.length > SYNC_QUOTA_BYTES_PER_ITEM || serialized.length > SYNC_QUOTA_BYTES) {
        this.syncStatus = SYNC_STATUS.SYNC_ERROR;
        this.lastSyncError = "QUOTA_BYTES";
        return finish();
      }

      try {
        await this._storageSet("sync", { [SYNC_STORAGE_KEY]: payload });
        this.syncStatus = SYNC_STATUS.SYNCED;
        this.lastSyncError = null;
        this.lastSyncedAt = this.nowFn();
      } catch (err) {
        this.syncStatus = SYNC_STATUS.SYNC_ERROR;
        this.lastSyncError = isQuotaExceededError(err) ? "QUOTA_BYTES" : String(err && err.message ? err.message : err);
      }

      return finish();
    }

    dispose() {
      this._cancelPendingSync();
      this._listeners.clear();
    }
  }

  const api = {
    SCHEMA_VERSION,
    STORAGE_KEY,
    SYNC_STORAGE_KEY,
    LEGACY_LOCAL_CONFIG_KEY,
    LEGACY_LOCAL_LANG_KEY,
    DEFAULT_DEBOUNCE_MS,
    SYNC_QUOTA_BYTES,
    SYNC_QUOTA_BYTES_PER_ITEM,
    SYNC_STATUS,
    BUILTIN_PRESETS,
    DEFAULT_STYLE,
    DEFAULT_LEARNING,
    createDefaultSettings,
    normalizeSettings,
    sanitizeForSync,
    migrateSettings,
    compareFieldMeta,
    mergeSyncedSettings,
    applyPatchWithRevs,
    applyPreset,
    createCustomPreset,
    exportCustomPreset,
    resolvePresetForTier,
    resolveEffectiveConfig,
    SettingsStore,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.settings = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
