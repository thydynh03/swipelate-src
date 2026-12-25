// Swipelate YouTube Extension — MV3 Service Worker & Trusted State Coordinator.
((root) => {
  "use strict";

  const DEFAULT_WORKER_BASE = "https://api.swipelate.com";
  const FREE_DICT_BASE = "https://api.dictionaryapi.dev/api/v2/entries/en";
  const PRO_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  const NETWORK_TIMEOUT_MS = 9000;

  const TRUSTED_KEYS = Object.freeze({
    CONFIG: "swipelate_yt_config",
    EXTRA_PREFS: "swipelate_yt_extra_prefs",
    AUTH_TOKEN: "swipelate_ext_auth_token",
    AUTH_EMAIL: "swipelate_ext_auth_email",
    AUTH_ME_CACHE: "swipelate_ext_auth_me",
    DESKTOP_TOKEN: "swipelate_ext_desktop_token",
    WORKER_BASE: "swipelate_ext_worker_base",
    TAB_STATES: "swipelate_ext_tab_states",
  });

  const EXTRA_PREF_KEYS = new Set([
    "sourceLang",
    "translationRoute",
    "allowOnlineFallback",
    "layout",
    "proCycleEnabled",
    "proCycle",
  ]);

  const STRIPPED_TOKEN_FIELDS = new Set([
    "token",
    "tokens",
    "authToken",
    "accountToken",
    "accessToken",
    "refreshToken",
    "sessionToken",
    "desktopToken",
    "pairingToken",
    "apiKey",
    "secret",
  ]);

  // Attempt to load sibling modules when running inside an MV3 Service Worker.
  if (
    typeof root.importScripts === "function" &&
    (!root.SwipelateExt || !root.SwipelateExt.desktop || !root.SwipelateExt.vocab)
  ) {
    try {
      root.importScripts("i18n.js", "settings.js", "vocab.js", "desktop.js");
    } catch {}
  }

  function resolveSettingsMod(injected) {
    if (injected) return injected;
    if (root.SwipelateExt && root.SwipelateExt.settings) return root.SwipelateExt.settings;
    if (typeof require === "function") {
      try {
        const mod = require("./settings.js");
        if (mod && mod.normalizeSettings) return mod;
        if (root.SwipelateExt && root.SwipelateExt.settings) return root.SwipelateExt.settings;
      } catch {}
    }
    return null;
  }

  function resolveDesktopMod(injected) {
    if (injected) return injected;
    if (root.SwipelateExt && root.SwipelateExt.desktop) return root.SwipelateExt.desktop;
    if (typeof require === "function") {
      try {
        const mod = require("./desktop.js");
        if (mod && mod.DesktopBridgeClient) return mod;
        if (root.SwipelateExt && root.SwipelateExt.desktop) return root.SwipelateExt.desktop;
      } catch {}
    }
    return null;
  }

  function resolveVocabMod(injected) {
    if (injected) return injected;
    if (root.SwipelateExt && root.SwipelateExt.vocab) return root.SwipelateExt.vocab;
    if (typeof require === "function") {
      try {
        const mod = require("./vocab.js");
        if (mod && mod.VocabStore && mod.VocabSyncClient) return mod;
        if (root.SwipelateExt && root.SwipelateExt.vocab) return root.SwipelateExt.vocab;
      } catch {}
    }
    return null;
  }

  function stripSensitiveFields(val) {
    if (val === null || typeof val !== "object") return val;
    if (Array.isArray(val)) return val.map(stripSensitiveFields);
    const out = {};
    for (const k of Object.keys(val)) {
      if (STRIPPED_TOKEN_FIELDS.has(k)) continue;
      out[k] = stripSensitiveFields(val[k]);
    }
    return out;
  }

  function sanitizeWorkerBase(raw) {
    if (typeof raw !== "string" || !raw.trim()) return DEFAULT_WORKER_BASE;
    try {
      const u = new URL(raw.trim());
      if (u.protocol === "https:") return u.origin + u.pathname.replace(/\/+$/, "");
      if (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) {
        return u.origin + u.pathname.replace(/\/+$/, "");
      }
    } catch {}
    return DEFAULT_WORKER_BASE;
  }

  function sanitizeExtraPrefs(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const route =
      r.translationRoute === "desktop" || r.translationRoute === "swipelate_server"
        ? r.translationRoute
        : "youtube_timedtext";
    const sourceLang = typeof r.sourceLang === "string" && r.sourceLang.trim() ? r.sourceLang.trim() : "auto";
    const out = {
      sourceLang,
      translationRoute: route,
      allowOnlineFallback: Boolean(r.allowOnlineFallback),
      proCycleEnabled: Boolean(r.proCycleEnabled),
    };
    if (r.proCycle && typeof r.proCycle === "object") {
      out.proCycle = stripSensitiveFields(r.proCycle);
    }
    if (r.layout && typeof r.layout === "object") {
      out.layout = stripSensitiveFields(r.layout);
    }
    return out;
  }

  function applyTrustedStorageAccessLevel(storageLocal) {
    try {
      if (storageLocal && typeof storageLocal.setAccessLevel === "function") {
        const maybePromise = storageLocal.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
        if (maybePromise && typeof maybePromise.catch === "function") {
          maybePromise.catch(() => {});
        }
        return true;
      }
    } catch {}
    return false;
  }

  function storageGet(storageArea, keys) {
    if (!storageArea || typeof storageArea.get !== "function") return Promise.resolve({});
    return new Promise((resolve, reject) => {
      try {
        if (storageArea.get.length <= 1) {
          const res = storageArea.get(keys);
          if (res && typeof res.then === "function") {
            res.then((items) => resolve(items || {}), reject);
            return;
          }
        }
        storageArea.get(keys, (items) => {
          const err = root.chrome && root.chrome.runtime && root.chrome.runtime.lastError;
          if (err) reject(new Error(err.message || String(err)));
          else resolve(items || {});
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  function storageSet(storageArea, obj) {
    if (!storageArea || typeof storageArea.set !== "function") return Promise.resolve();
    return new Promise((resolve, reject) => {
      try {
        if (storageArea.set.length <= 1) {
          const res = storageArea.set(obj);
          if (res && typeof res.then === "function") {
            res.then(resolve, reject);
            return;
          }
        }
        storageArea.set(obj, () => {
          const err = root.chrome && root.chrome.runtime && root.chrome.runtime.lastError;
          if (err) reject(new Error(err.message || String(err)));
          else resolve();
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  function storageRemove(storageArea, keys) {
    if (!storageArea || typeof storageArea.remove !== "function") return Promise.resolve();
    return new Promise((resolve, reject) => {
      try {
        if (storageArea.remove.length <= 1) {
          const res = storageArea.remove(keys);
          if (res && typeof res.then === "function") {
            res.then(resolve, reject);
            return;
          }
        }
        storageArea.remove(keys, () => {
          const err = root.chrome && root.chrome.runtime && root.chrome.runtime.lastError;
          if (err) reject(new Error(err.message || String(err)));
          else resolve();
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  async function fetchJsonWithTimeout(fetchFn, url, init, timeoutMs) {
    if (!fetchFn) {
      return { ok: false, status: 503, networkError: true, data: { error: "fetch_unavailable" } };
    }
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (ctrl) {
        try {
          ctrl.abort();
        } catch {}
      }
    }, timeoutMs || NETWORK_TIMEOUT_MS);

    try {
      const res = await fetchFn(url, {
        ...(init || {}),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      let data = null;
      try {
        if (res && typeof res.json === "function") data = await res.json();
      } catch {
        data = null;
      }
      return {
        ok: Boolean(res && res.ok),
        status: res && typeof res.status === "number" ? res.status : 0,
        data,
        networkError: false,
        timedOut: false,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        data: null,
        networkError: true,
        timedOut,
        error: timedOut ? "timeout" : (err && err.message) || "network_error",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function createBackgroundHandler(options) {
    const opts = options || {};
    const chromeApi = opts.chrome !== undefined ? opts.chrome : root.chrome || null;
    const storage = opts.storage || (chromeApi && chromeApi.storage) || null;
    const localArea = storage && storage.local ? storage.local : null;
    const syncArea = storage && storage.sync ? storage.sync : null;
    const fetchFn =
      typeof opts.fetchFn === "function"
        ? opts.fetchFn
        : typeof root.fetch === "function"
          ? root.fetch.bind(root)
          : null;
    const nowFn = typeof opts.now === "function" ? opts.now : () => Date.now();
    const settingsMod = resolveSettingsMod(opts.settingsMod);
    const desktopMod = resolveDesktopMod(opts.desktopMod);
    const vocabMod = resolveVocabMod(opts.vocabMod);

    applyTrustedStorageAccessLevel(localArea);

    async function getTrustedValue(key) {
      const items = await storageGet(localArea, key);
      return items ? items[key] : undefined;
    }

    async function setTrustedValue(key, value) {
      if (value === undefined || value === null || value === "") {
        await storageRemove(localArea, key);
      } else {
        await storageSet(localArea, { [key]: value });
      }
    }

    async function getWorkerBase() {
      if (opts.workerBase) return sanitizeWorkerBase(opts.workerBase);
      const raw = await getTrustedValue(TRUSTED_KEYS.WORKER_BASE);
      return sanitizeWorkerBase(raw);
    }

    function createDesktopClient() {
      if (opts.desktopClient) return opts.desktopClient;
      if (!desktopMod || !desktopMod.DesktopBridgeClient) return null;
      return new desktopMod.DesktopBridgeClient({
        fetchFn,
        chrome: chromeApi,
        permissionsApi: opts.permissionsApi,
        openDeepLink: opts.openDeepLink,
        getToken: () => getTrustedValue(TRUSTED_KEYS.DESKTOP_TOKEN),
        setToken: (tok) => setTrustedValue(TRUSTED_KEYS.DESKTOP_TOKEN, tok),
      });
    }

    function createVocabStorageAdapter() {
      if (opts.vocabStorage) return opts.vocabStorage;
      if (localArea) {
        return {
          async get(key) {
            const items = await storageGet(localArea, key);
            return items ? items[key] : undefined;
          },
          async set(key, value) {
            await storageSet(localArea, { [key]: value });
          },
        };
      }
      return undefined;
    }

    // Settings and tab-state writes are read-modify-write, so run them one at a time.
    let mutationTail = Promise.resolve();
    function serialize(fn) {
      return (...args) => {
        const run = mutationTail.then(() => fn(...args));
        mutationTail = run.catch(() => {});
        return run;
      };
    }

    // Merge settings synced from the user's other browsers, once per worker start and after each remote change.
    let syncedOnce = null;
    let mergeTail = Promise.resolve();
    function mergeRemoteOnce() {
      if (!syncedOnce) {
        // One merge at a time, so an older one can never finish last.
        syncedOnce = mergeTail = mergeTail.then(mergeRemoteSettings).catch(() => {
          syncedOnce = null;
        });
      }
      return syncedOnce;
    }

    // Another browser changed the synced settings: merge again on the next read.
    if (syncArea && syncArea.onChanged && typeof syncArea.onChanged.addListener === "function") {
      syncArea.onChanged.addListener(() => {
        syncedOnce = null;
      });
    }

    async function mergeRemoteSettings() {
      if (!syncArea || !settingsMod || typeof settingsMod.mergeSyncedSettings !== "function") return;
      const items = await storageGet(localArea, TRUSTED_KEYS.CONFIG);
      const local = (items && items[TRUSTED_KEYS.CONFIG]) || {};
      if (local.syncEnabled === false) return;
      const syncKey = settingsMod.SYNC_STORAGE_KEY || "swipelate_yt_sync_v2";
      const remoteItems = await storageGet(syncArea, syncKey);
      const remote = remoteItems && remoteItems[syncKey];
      if (!remote || typeof remote !== "object") return;
      const merged = stripSensitiveFields(settingsMod.mergeSyncedSettings(local, remote));
      if (JSON.stringify(merged) === JSON.stringify(local)) return;
      await storageSet(localArea, { [TRUSTED_KEYS.CONFIG]: merged });
    }

    async function loadSafeConfig(tabId) {
      await mergeRemoteOnce();
      const items = await storageGet(localArea, [
        TRUSTED_KEYS.CONFIG,
        TRUSTED_KEYS.EXTRA_PREFS,
        TRUSTED_KEYS.TAB_STATES,
      ]);
      const rawCfg = items[TRUSTED_KEYS.CONFIG];
      const extraPrefs = sanitizeExtraPrefs(items[TRUSTED_KEYS.EXTRA_PREFS]);
      const tabStates =
        items[TRUSTED_KEYS.TAB_STATES] && typeof items[TRUSTED_KEYS.TAB_STATES] === "object"
          ? items[TRUSTED_KEYS.TAB_STATES]
          : {};

      let normalized;
      if (settingsMod && typeof settingsMod.normalizeSettings === "function") {
        normalized = settingsMod.normalizeSettings(rawCfg || {});
      } else {
        normalized = stripSensitiveFields(
          rawCfg && typeof rawCfg === "object"
            ? rawCfg
            : { target: "vi", bilingual: false, autoEnable: true }
        );
      }

      const safeConfig = stripSensitiveFields(normalized);
      const tabKey = tabId !== undefined && tabId !== null ? String(tabId) : null;
      const tabState = tabKey && tabStates[tabKey] ? stripSensitiveFields(tabStates[tabKey]) : null;
      const tabEnabled =
        tabState && typeof tabState.enabled === "boolean"
          ? tabState.enabled
          : safeConfig.autoEnable !== false;

      return {
        ok: true,
        config: {
          ...safeConfig,
          ...extraPrefs,
          enabled: tabEnabled,
        },
        tabState,
      };
    }

    const updateSettings = serialize(async (patch, tabId) => {
      await mergeRemoteOnce();
      const cleanPatch = stripSensitiveFields(patch && typeof patch === "object" ? patch : {});
      const items = await storageGet(localArea, [TRUSTED_KEYS.CONFIG, TRUSTED_KEYS.EXTRA_PREFS]);
      const currentRaw = items[TRUSTED_KEYS.CONFIG];
      const currentExtra = sanitizeExtraPrefs(items[TRUSTED_KEYS.EXTRA_PREFS]);

      const settingsPatch = {};
      const extraPatch = {};
      for (const k of Object.keys(cleanPatch)) {
        if (EXTRA_PREF_KEYS.has(k)) {
          extraPatch[k] = cleanPatch[k];
        } else {
          settingsPatch[k] = cleanPatch[k];
        }
      }

      let nextConfig;
      if (settingsMod && typeof settingsMod.applyPatchWithRevs === "function") {
        nextConfig = settingsMod.applyPatchWithRevs(currentRaw || {}, settingsPatch, { now: nowFn() });
      } else {
        nextConfig = { ...(currentRaw && typeof currentRaw === "object" ? currentRaw : {}), ...settingsPatch };
      }
      nextConfig = stripSensitiveFields(nextConfig);

      const nextExtra = sanitizeExtraPrefs({
        ...currentExtra,
        ...extraPatch,
        ...(extraPatch.layout && currentExtra.layout
          ? { layout: { ...currentExtra.layout, ...extraPatch.layout } }
          : {}),
        ...(extraPatch.proCycle && currentExtra.proCycle
          ? { proCycle: { ...currentExtra.proCycle, ...extraPatch.proCycle } }
          : {}),
      });

      const writes = { [TRUSTED_KEYS.CONFIG]: nextConfig };
      if (Object.keys(extraPatch).length > 0 || items[TRUSTED_KEYS.EXTRA_PREFS]) {
        writes[TRUSTED_KEYS.EXTRA_PREFS] = nextExtra;
      }

      try {
        await storageSet(localArea, writes);
      } catch (err) {
        return {
          ok: false,
          error: (err && err.message) || "storage_write_failed",
        };
      }

      let syncWarning = null;
      if (syncArea && nextConfig.syncEnabled !== false) {
        try {
          const syncPayload =
            settingsMod && typeof settingsMod.sanitizeForSync === "function"
              ? settingsMod.sanitizeForSync(nextConfig)
              : stripSensitiveFields(nextConfig);
          const syncKey = (settingsMod && settingsMod.SYNC_STORAGE_KEY) || "swipelate_yt_sync_v2";
          await storageSet(syncArea, { [syncKey]: syncPayload });
        } catch (err) {
          syncWarning = (err && err.message) || "sync_failed";
        }
      }

      const loaded = await loadSafeConfig(tabId);
      return syncWarning ? { ...loaded, syncWarning } : loaded;
    });

    async function getTabState(tabId) {
      if (tabId === undefined || tabId === null) {
        return { ok: true, tabId: null, state: null };
      }
      const all = (await getTrustedValue(TRUSTED_KEYS.TAB_STATES)) || {};
      const entry = all[String(tabId)] ? stripSensitiveFields(all[String(tabId)]) : null;
      return { ok: true, tabId, state: entry };
    }

    const setTabState = serialize(async (tabId, patch) => {
      if (tabId === undefined || tabId === null) {
        return { ok: false, error: "missing_tab_id" };
      }
      const all = { ...((await getTrustedValue(TRUSTED_KEYS.TAB_STATES)) || {}) };
      const key = String(tabId);
      const prev = all[key] && typeof all[key] === "object" ? all[key] : {};
      const next = {
        ...prev,
        ...stripSensitiveFields(patch && typeof patch === "object" ? patch : {}),
        updatedAt: nowFn(),
      };
      all[key] = next;
      try {
        await storageSet(localArea, { [TRUSTED_KEYS.TAB_STATES]: all });
      } catch (err) {
        return { ok: false, error: (err && err.message) || "storage_write_failed" };
      }
      return { ok: true, tabId, state: next };
    });

    const clearTabState = serialize(async (tabId) => {
      if (tabId === undefined || tabId === null) return;
      const all = await getTrustedValue(TRUSTED_KEYS.TAB_STATES);
      if (!all || typeof all !== "object") return;
      const key = String(tabId);
      if (!Object.prototype.hasOwnProperty.call(all, key)) return;
      const next = { ...all };
      delete next[key];
      await storageSet(localArea, { [TRUSTED_KEYS.TAB_STATES]: next });
    });

    async function callServerTranslate(msg) {
      const workerBase = await getWorkerBase();
      const authToken = await getTrustedValue(TRUSTED_KEYS.AUTH_TOKEN);
      const headers = { "Content-Type": "application/json" };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;

      const body = {
        target: msg.target,
        ...(msg.source && msg.source !== "auto" ? { source: msg.source } : {}),
        items: msg.items,
      };

      const res = await fetchJsonWithTimeout(fetchFn, `${workerBase}/v1/extension/translate`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });

      if (res.networkError) {
        return {
          ok: false,
          status: 503,
          provider: "swipelate_server",
          error: "upstream_unavailable",
          retry_after: 60,
        };
      }

      if (res.status === 401) {
        await setTrustedValue(TRUSTED_KEYS.AUTH_TOKEN, null);
        await setTrustedValue(TRUSTED_KEYS.AUTH_ME_CACHE, null);
        await setTrustedValue(TRUSTED_KEYS.AUTH_EMAIL, null);
        return {
          ok: false,
          status: 401,
          provider: "swipelate_server",
          error: (res.data && res.data.error) || "unauthorized",
          message: (res.data && res.data.message) || "Invalid or expired session token.",
        };
      }

      if (!res.ok || !res.data || !res.data.ok) {
        const errData = res.data || {};
        return {
          ok: false,
          status: res.status || 503,
          provider: "swipelate_server",
          error: errData.error || (res.status === 429 ? "rate_limited" : "upstream_unavailable"),
          retry_after: errData.retry_after,
          reset_at: errData.reset_at,
          remaining: errData.remaining,
          limit: errData.limit,
          message: errData.message,
        };
      }

      return {
        ok: true,
        provider: res.data.provider || "swipelate_server",
        items: res.data.items || [],
        remaining: res.data.remaining,
        limit: res.data.limit,
        reset_at: res.data.reset_at,
      };
    }

    async function handleTranslateBatch(msg) {
      const route = msg.route || "swipelate_server";
      const allowOnlineFallback = Boolean(msg.allowOnlineFallback);

      if (route === "desktop") {
        const client = createDesktopClient();
        const dRes = client
          ? await client.translateBatch({
              target: msg.target,
              source: msg.source,
              items: msg.items,
            })
          : { ok: false, state: "not_running", error: "desktop_client_unavailable" };

        if (dRes && dRes.ok) {
          return {
            ok: true,
            provider: "desktop",
            engine: dRes.engine || "desktop",
            items: dRes.items,
            fallbackUsed: false,
          };
        }

        if (!allowOnlineFallback) {
          return {
            ok: false,
            provider: "desktop",
            state: dRes && dRes.state ? dRes.state : "not_running",
            status: (dRes && dRes.status) || 503,
            error: (dRes && dRes.error) || "desktop_unavailable",
            showRetryDesktop: true,
          };
        }

        const sRes = await callServerTranslate(msg);
        return {
          ...sRes,
          fallbackUsed: true,
          desktopState: dRes && dRes.state ? dRes.state : "not_running",
        };
      }

      return callServerTranslate(msg);
    }

    async function handleDictLookup(msg) {
      const rawWord = typeof msg.word === "string" ? msg.word.trim() : "";
      const cleanWord = rawWord.replace(/^[^\p{L}\p{N}'’-]+|[^\p{L}\p{N}'’-]+$/gu, "");
      if (!cleanWord) {
        return { ok: false, error: "empty_word" };
      }

      const dictRes = await fetchJsonWithTimeout(
        fetchFn,
        `${FREE_DICT_BASE}/${encodeURIComponent(cleanWord.toLowerCase())}`,
        { method: "GET" },
        5000
      );

      let phonetic = "";
      let audio = "";
      const meanings = [];

      if (dictRes.ok && Array.isArray(dictRes.data) && dictRes.data.length > 0) {
        const entry = dictRes.data[0];
        phonetic = entry.phonetic || "";
        if (Array.isArray(entry.phonetics)) {
          for (const ph of entry.phonetics) {
            if (!phonetic && ph && ph.text) phonetic = ph.text;
            if (!audio && ph && ph.audio) audio = ph.audio;
          }
        }
        if (Array.isArray(entry.meanings)) {
          for (const m of entry.meanings.slice(0, 4)) {
            meanings.push({
              partOfSpeech: m.partOfSpeech || "",
              definitions: Array.isArray(m.definitions)
                ? m.definitions.slice(0, 3).map((d) => ({
                    definition: d.definition || "",
                    example: d.example || "",
                  }))
                : [],
            });
          }
        }
      }

      let translation = "";
      let translationProvider = null;
      const target = typeof msg.target === "string" ? msg.target.trim() : "";
      if (target && target !== "en" && msg.translateWord !== false) {
        const trRes = await handleTranslateBatch({
          target,
          source: msg.source || "en",
          items: [{ id: "word", text: cleanWord }],
          route: msg.route || "swipelate_server",
          allowOnlineFallback: msg.allowOnlineFallback !== false,
        }).catch(() => null);
        if (trRes && trRes.ok && Array.isArray(trRes.items) && trRes.items[0]) {
          translation = trRes.items[0].translated || "";
          translationProvider = trRes.provider || null;
        }
      }

      return {
        ok: true,
        word: cleanWord,
        phonetic,
        audio,
        meanings,
        translation,
        translationProvider,
        foundDefinition: meanings.length > 0,
      };
    }

    async function handleSwipelateDictLookup(msg) {
      const res = await handleDictLookup(msg);
      if (!res || !res.ok) return res;
      const definitions = Array.isArray(res.meanings)
        ? res.meanings
            .map((m) => ({
              pos: m.partOfSpeech || m.pos || "",
              terms: Array.isArray(m.definitions)
                ? m.definitions
                    .slice(0, 2)
                    .map((d) => ({
                      definition: d.definition || "",
                      example: d.example || "",
                    }))
                    .filter((t) => t.definition)
                : [],
            }))
            .filter((d) => d.terms.length > 0)
        : [];
      return {
        ok: true,
        entry: {
          word: res.word,
          phonetic: res.phonetic || "",
          audioUrl: res.audio || "",
          definitions,
        },
        foundDefinition: definitions.length > 0,
      };
    }

    async function handleSwipelateDictTranslate(msg) {
      const cleanWord = typeof msg.word === "string" ? msg.word.trim() : "";
      if (!cleanWord) {
        return { ok: false, error: "empty_word" };
      }
      const target = (typeof msg.to === "string" && msg.to.trim()) || (typeof msg.target === "string" && msg.target.trim()) || "vi";
      const source = (typeof msg.from === "string" && msg.from.trim()) || (typeof msg.source === "string" && msg.source.trim()) || "auto";
      const trRes = await handleTranslateBatch({
        target,
        source,
        items: [{ id: "word", text: cleanWord }],
        route: msg.route || "swipelate_server",
        allowOnlineFallback: msg.allowOnlineFallback !== undefined ? Boolean(msg.allowOnlineFallback) : true,
      });
      if (!trRes || !trRes.ok) {
        return {
          ok: false,
          status: (trRes && trRes.status) || 503,
          provider: (trRes && trRes.provider) || "swipelate_server",
          error: (trRes && trRes.error) || "translate_failed",
        };
      }
      const first = Array.isArray(trRes.items) && trRes.items[0] ? trRes.items[0] : null;
      const translation = first ? first.translated || first.text || "" : "";
      return {
        ok: true,
        translation,
        provider: trRes.provider || "swipelate_server",
      };
    }

    async function getAuthState() {
      const items = await storageGet(localArea, [
        TRUSTED_KEYS.AUTH_TOKEN,
        TRUSTED_KEYS.AUTH_EMAIL,
        TRUSTED_KEYS.AUTH_ME_CACHE,
      ]);
      const token = items[TRUSTED_KEYS.AUTH_TOKEN];
      const cached = items[TRUSTED_KEYS.AUTH_ME_CACHE];
      const cachedProfile =
        cached && cached.data && typeof cached.data === "object"
          ? stripSensitiveFields(cached.data)
          : null;
      const email =
        (cachedProfile && cachedProfile.email) ||
        (typeof items[TRUSTED_KEYS.AUTH_EMAIL] === "string" ? items[TRUSTED_KEYS.AUTH_EMAIL] : "") ||
        "";
      const signedIn = Boolean(token);
      return stripSensitiveFields({
        ok: true,
        signedIn,
        email: signedIn ? email : "",
        userId: signedIn ? email : "",
        profile: signedIn ? cachedProfile : null,
      });
    }

    async function handleAuthStart(msg) {
      const workerBase = await getWorkerBase();
      const email = typeof msg.email === "string" ? msg.email.trim().toLowerCase() : "";
      if (!email) return { ok: false, status: 400, error: "email_required" };
      const res = await fetchJsonWithTimeout(fetchFn, `${workerBase}/auth/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (res.networkError) return { ok: false, status: 503, error: "network_error" };
      if (!res.ok) return { ok: false, status: res.status, error: (res.data && res.data.error) || "auth_start_failed" };
      return { ok: true };
    }

    async function handleAuthVerify(msg) {
      const workerBase = await getWorkerBase();
      const email = typeof msg.email === "string" ? msg.email.trim().toLowerCase() : "";
      const code = typeof msg.code === "string" ? msg.code.trim() : "";
      const device = typeof msg.device === "string" ? msg.device.trim().slice(0, 80) : "Swipelate Extension";

      const res = await fetchJsonWithTimeout(fetchFn, `${workerBase}/auth/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code, device }),
      });

      if (res.networkError) return { ok: false, status: 503, error: "network_error" };
      if (!res.ok || !res.data || !res.data.token) {
        return { ok: false, status: res.status || 400, error: (res.data && res.data.error) || "auth_verify_failed" };
      }

      // Store token strictly in trusted local storage; NEVER return it to caller.
      await setTrustedValue(TRUSTED_KEYS.AUTH_TOKEN, res.data.token);
      if (email) {
        await setTrustedValue(TRUSTED_KEYS.AUTH_EMAIL, email);
      }
      const meRes = await handleAuthMe();
      const profile = meRes && meRes.ok ? meRes.me : null;
      const resolvedEmail = (profile && profile.email) || email;
      const signedOut = Number(res.data.signed_out) || 0;
      return stripSensitiveFields({
        ok: true,
        signedIn: true,
        email: resolvedEmail,
        userId: resolvedEmail,
        signedOutDevices: signedOut,
        signed_out: signedOut,
        me: profile,
        profile,
      });
    }

    async function handleAuthMe() {
      const authToken = await getTrustedValue(TRUSTED_KEYS.AUTH_TOKEN);
      const storedEmail = (await getTrustedValue(TRUSTED_KEYS.AUTH_EMAIL)) || "";
      const cached = await getTrustedValue(TRUSTED_KEYS.AUTH_ME_CACHE);
      const now = nowFn();

      if (!authToken) {
        return {
          ok: true,
          signedIn: false,
          email: "",
          userId: "",
          me: { plan: "free" },
          profile: null,
          fromCache: false,
        };
      }

      const workerBase = await getWorkerBase();
      const res = await fetchJsonWithTimeout(fetchFn, `${workerBase}/me`, {
        method: "GET",
        headers: { Authorization: `Bearer ${authToken}` },
      });

      if (res.status === 401) {
        await setTrustedValue(TRUSTED_KEYS.AUTH_TOKEN, null);
        await setTrustedValue(TRUSTED_KEYS.AUTH_ME_CACHE, null);
        await setTrustedValue(TRUSTED_KEYS.AUTH_EMAIL, null);
        return {
          ok: false,
          status: 401,
          signedIn: false,
          email: "",
          userId: "",
          me: { plan: "free" },
          profile: null,
          error: "unauthorized",
        };
      }

      if (res.ok && res.data) {
        const cleanMe = stripSensitiveFields(res.data);
        const resolvedEmail = cleanMe.email || storedEmail || "";
        if (resolvedEmail && resolvedEmail !== storedEmail) {
          await setTrustedValue(TRUSTED_KEYS.AUTH_EMAIL, resolvedEmail);
        }
        await setTrustedValue(TRUSTED_KEYS.AUTH_ME_CACHE, { data: cleanMe, cachedAt: now });
        return {
          ok: true,
          signedIn: true,
          email: resolvedEmail,
          userId: resolvedEmail,
          me: cleanMe,
          profile: cleanMe,
          cachedAt: now,
          fromCache: false,
        };
      }

      // Offline / transient network failure: honor 24h Pro offline cache
      if (cached && cached.data && cached.cachedAt && now - cached.cachedAt <= PRO_CACHE_TTL_MS) {
        const cleanCached = stripSensitiveFields(cached.data);
        const resolvedEmail = cleanCached.email || storedEmail || "";
        return {
          ok: true,
          signedIn: true,
          email: resolvedEmail,
          userId: resolvedEmail,
          me: cleanCached,
          profile: cleanCached,
          cachedAt: cached.cachedAt,
          fromCache: true,
        };
      }

      const degradedMe = { plan: "free", ...(storedEmail ? { email: storedEmail } : {}) };
      return {
        ok: true,
        signedIn: true,
        email: storedEmail,
        userId: storedEmail,
        me: degradedMe,
        profile: degradedMe,
        fromCache: false,
        degraded: true,
      };
    }

    async function handleAuthLogout() {
      const authToken = await getTrustedValue(TRUSTED_KEYS.AUTH_TOKEN);
      if (authToken) {
        const workerBase = await getWorkerBase();
        await fetchJsonWithTimeout(fetchFn, `${workerBase}/auth/logout`, {
          method: "POST",
          headers: { Authorization: `Bearer ${authToken}` },
        }).catch(() => {});
      }
      await setTrustedValue(TRUSTED_KEYS.AUTH_TOKEN, null);
      await setTrustedValue(TRUSTED_KEYS.AUTH_ME_CACHE, null);
      await setTrustedValue(TRUSTED_KEYS.AUTH_EMAIL, null);
      return { ok: true, signedIn: false, email: "", userId: "", profile: null };
    }

    async function handleVocabSync(msg) {
      const authToken = await getTrustedValue(TRUSTED_KEYS.AUTH_TOKEN);
      if (!authToken) {
        return { ok: false, status: 401, error: "unauthorized" };
      }
      const workerBase = await getWorkerBase();
      const payload = {
        since: msg.since || 0,
        ...(msg.since_key ? { since_key: msg.since_key } : {}),
        cards: Array.isArray(msg.cards) ? msg.cards : [],
        stats: Array.isArray(msg.stats) ? msg.stats : [],
        ...(msg.prefs ? { prefs: msg.prefs } : {}),
      };

      const res = await fetchJsonWithTimeout(fetchFn, `${workerBase}/v1/vocab/sync`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(payload),
      });

      if (res.status === 401) {
        await setTrustedValue(TRUSTED_KEYS.AUTH_TOKEN, null);
        await setTrustedValue(TRUSTED_KEYS.AUTH_ME_CACHE, null);
        await setTrustedValue(TRUSTED_KEYS.AUTH_EMAIL, null);
        return { ok: false, status: 401, error: "unauthorized" };
      }
      if (res.networkError) {
        return { ok: false, status: 503, error: "network_error" };
      }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status || 500,
          error: (res.data && res.data.error) || "vocab_sync_failed",
          retryAfterSeconds: res.data && res.data.retry_after ? Number(res.data.retry_after) : undefined,
        };
      }
      return { ok: true, ...stripSensitiveFields(res.data) };
    }

    async function handleSwipelateVocabSync(msg) {
      if (Array.isArray(msg.cards)) {
        return handleVocabSync(msg);
      }

      if (!vocabMod || !vocabMod.VocabStore || !vocabMod.VocabSyncClient) {
        return { ok: false, status: 500, error: "vocab_module_unavailable" };
      }

      const authToken = await getTrustedValue(TRUSTED_KEYS.AUTH_TOKEN);
      const storedEmail = (await getTrustedValue(TRUSTED_KEYS.AUTH_EMAIL)) || "";
      const scope = msg.scope || storedEmail || "guest";
      const store = new vocabMod.VocabStore({
        storage: createVocabStorageAdapter(),
        scope,
        now: nowFn,
      });
      await store.load(scope);

      if (!authToken) {
        await store.markSyncError(vocabMod.SYNC_STATUS.AUTH_REQUIRED, "Authentication required");
        return { ok: false, status: 401, authRequired: true, error: "unauthorized" };
      }

      const workerBase = await getWorkerBase();
      const client = new vocabMod.VocabSyncClient({
        apiBase: workerBase,
        fetchFn,
        now: nowFn,
      });
      const result = await client.sync(store, { token: authToken });
      if (result && result.status === 401) {
        await setTrustedValue(TRUSTED_KEYS.AUTH_TOKEN, null);
        await setTrustedValue(TRUSTED_KEYS.AUTH_ME_CACHE, null);
        await setTrustedValue(TRUSTED_KEYS.AUTH_EMAIL, null);
      }
      return stripSensitiveFields(result);
    }

    async function handlePopupInit(msg, tabId) {
      const cfgPromise = loadSafeConfig(tabId);
      const authPromise = getAuthState();
      const desktopPromise = (async () => {
        const client = createDesktopClient();
        if (client && typeof client.checkHealth === "function" && !msg.skipDesktopHealth) {
          try {
            const st = await client.checkHealth({
              ignoreMissingPermission: Boolean(msg.ignoreMissingPermission),
            });
            return stripSensitiveFields(st);
          } catch {}
        }
        const tok = await getTrustedValue(TRUSTED_KEYS.DESKTOP_TOKEN);
        return {
          state: tok ? "paired" : "unpaired",
          version: null,
          platform: null,
          lastError: null,
          permissionGranted: null,
        };
      })();

      const [cfgRes, authState, desktopStatus] = await Promise.all([
        cfgPromise,
        authPromise,
        desktopPromise,
      ]);

      return stripSensitiveFields({
        ok: true,
        config: cfgRes.config,
        tabState: cfgRes.tabState,
        authState,
        desktopStatus,
      });
    }

    async function handleMessage(msg, sender) {
      if (!msg || typeof msg !== "object" || typeof msg.type !== "string") {
        return { ok: false, error: "invalid_message" };
      }
      if (
        chromeApi &&
        chromeApi.runtime &&
        chromeApi.runtime.id &&
        sender &&
        sender.id &&
        sender.id !== chromeApi.runtime.id
      ) {
        return { ok: false, error: "forbidden_sender" };
      }

      const senderTabId = sender && sender.tab ? sender.tab.id : undefined;
      const tabId = msg.tabId !== undefined ? msg.tabId : senderTabId;

      switch (msg.type) {
        case "POPUP_INIT":
          return handlePopupInit(msg, tabId);

        case "CONFIG_GET":
        case "GET_SAFE_CONFIG":
          return loadSafeConfig(tabId);

        case "SETTINGS_UPDATE":
        case "CONFIG_SET":
          return updateSettings(msg.patch || msg.config || {}, tabId);

        case "TAB_STATE_GET":
          return getTabState(tabId);

        case "TAB_STATE_SET":
          return setTabState(tabId, msg.state || msg.patch || {});

        case "TRANSLATE_BATCH":
          return handleTranslateBatch(msg);

        case "DESKTOP_HEALTH": {
          const client = createDesktopClient();
          if (!client) return { ok: false, error: "desktop_client_unavailable" };
          const status = await client.checkHealth({ ignoreMissingPermission: Boolean(msg.ignoreMissingPermission) });
          return { ok: true, status: stripSensitiveFields(status) };
        }

        case "DESKTOP_PAIR": {
          const client = createDesktopClient();
          if (!client) return { ok: false, error: "desktop_client_unavailable" };
          return stripSensitiveFields(await client.pair(msg.code));
        }

        case "DESKTOP_UNPAIR": {
          const client = createDesktopClient();
          if (!client) return { ok: false, error: "desktop_client_unavailable" };
          return stripSensitiveFields(await client.unpair());
        }

        case "DESKTOP_OPEN": {
          const client = createDesktopClient();
          if (!client) return { ok: false, error: "desktop_client_unavailable" };
          return client.openSwipelateApp();
        }

        case "DICT_LOOKUP":
          return handleDictLookup(msg);

        case "SWIPELATE_DICT_LOOKUP":
          return handleSwipelateDictLookup(msg);

        case "SWIPELATE_DICT_TRANSLATE":
          return handleSwipelateDictTranslate(msg);

        case "SWIPELATE_AUTH_GET_STATE":
          return getAuthState();

        case "AUTH_START":
        case "SWIPELATE_AUTH_START":
          return stripSensitiveFields(await handleAuthStart(msg));

        case "AUTH_VERIFY":
        case "SWIPELATE_AUTH_VERIFY":
          return stripSensitiveFields(await handleAuthVerify(msg));

        case "AUTH_ME":
        case "SWIPELATE_AUTH_ME":
          return stripSensitiveFields(await handleAuthMe());

        case "AUTH_LOGOUT":
        case "SWIPELATE_AUTH_LOGOUT":
          return stripSensitiveFields(await handleAuthLogout());

        case "VOCAB_SYNC":
          return handleVocabSync(msg);

        case "SWIPELATE_VOCAB_SYNC":
          return handleSwipelateVocabSync(msg);

        default:
          return { ok: false, error: `unknown_message_type:${msg.type}` };
      }
    }

    function registerListeners() {
      if (!chromeApi || !chromeApi.runtime || !chromeApi.runtime.onMessage) return false;
      chromeApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
        Promise.resolve(handleMessage(message, sender))
          .then((res) => sendResponse(res))
          .catch((err) => sendResponse({ ok: false, error: (err && err.message) || "internal_error" }));
        return true;
      });

      if (chromeApi.tabs && chromeApi.tabs.onRemoved && typeof chromeApi.tabs.onRemoved.addListener === "function") {
        chromeApi.tabs.onRemoved.addListener((tabId) => {
          clearTabState(tabId).catch(() => {});
        });
      }
      return true;
    }

    return {
      handleMessage,
      loadSafeConfig,
      updateSettings,
      getTabState,
      setTabState,
      clearTabState,
      getAuthState,
      registerListeners,
    };
  }

  // Auto-bootstrap when running as an extension service worker.
  let activeHandler = null;
  if (
    typeof root.chrome !== "undefined" &&
    root.chrome &&
    root.chrome.runtime &&
    root.chrome.runtime.onMessage &&
    typeof module === "undefined"
  ) {
    activeHandler = createBackgroundHandler();
    activeHandler.registerListeners();
  }

  const api = {
    DEFAULT_WORKER_BASE,
    FREE_DICT_BASE,
    PRO_CACHE_TTL_MS,
    TRUSTED_KEYS,
    applyTrustedStorageAccessLevel,
    stripSensitiveFields,
    sanitizeWorkerBase,
    createBackgroundHandler,
    getActiveHandler: () => activeHandler,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.background = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
