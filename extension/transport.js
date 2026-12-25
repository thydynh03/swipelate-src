// Swipelate YouTube Extension — Windowed Translation Transport & Fallback Policy.
((root) => {
  "use strict";

  const MAX_BATCH_ITEMS = 20;
  const MAX_BATCH_CHARS = 5000;

  const PROVIDERS = Object.freeze({
    YOUTUBE_TIMEDTEXT: "youtube_timedtext",
    DESKTOP: "desktop",
    SWIPELATE_SERVER: "swipelate_server",
  });

  const ROUTES = Object.freeze({
    AUTO: "auto",
    YOUTUBE: "youtube_timedtext",
    DESKTOP: "desktop",
    SERVER: "swipelate_server",
  });

  function countChars(str) {
    return Array.from(String(str || "")).length;
  }

  /**
   * Orders untranslated cues prioritizing the window around `currentTimeMs`:
   * 1) Active / upcoming cues starting at or after `currentTimeMs`
   * 2) Earlier cues closest to `currentTimeMs` (descending proximity)
   */
  function prioritizeCuesAroundTime(cues, currentTimeMs, alreadyTranslated) {
    if (!Array.isArray(cues) || cues.length === 0) return [];
    const nowMs = Number.isFinite(currentTimeMs) ? currentTimeMs : 0;
    const translatedSet =
      alreadyTranslated instanceof Set
        ? alreadyTranslated
        : alreadyTranslated instanceof Map
          ? new Set(alreadyTranslated.keys())
          : new Set();

    const pending = [];
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      if (!c || typeof c !== "object") continue;
      const id = c.id !== undefined && c.id !== null ? String(c.id) : `${i}:${c.start}-${c.end}`;
      const text = typeof c.text === "string" ? c.text.trim() : "";
      if (!text || translatedSet.has(id)) continue;
      pending.push({ id, start: Number(c.start) || 0, end: Number(c.end) || 0, text });
    }

    if (pending.length === 0) return [];
    pending.sort((a, b) => a.start - b.start);

    let splitIdx = pending.length;
    for (let i = 0; i < pending.length; i++) {
      if (pending[i].end > nowMs) {
        splitIdx = i;
        break;
      }
    }

    const forward = pending.slice(splitIdx);
    const backward = pending.slice(0, splitIdx).reverse();
    return forward.concat(backward);
  }

  /**
   * Splits prioritized cues into batches strictly bounded by maxItems (<= 20)
   * and maxChars (<= 5000).
   */
  function chunkBatches(cues, maxItems, maxChars) {
    if (!Array.isArray(cues) || cues.length === 0) return [];
    const itemCap = Math.min(MAX_BATCH_ITEMS, Math.max(1, Math.floor(maxItems || MAX_BATCH_ITEMS)));
    const charCap = Math.min(MAX_BATCH_CHARS, Math.max(1, Math.floor(maxChars || MAX_BATCH_CHARS)));

    const batches = [];
    let current = [];
    let currentChars = 0;

    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      if (!cue || typeof cue.text !== "string") continue;
      let text = cue.text.trim();
      if (!text) continue;
      let chars = countChars(text);
      if (chars > charCap) {
        text = Array.from(text).slice(0, charCap).join("");
        chars = charCap;
      }

      if (
        current.length >= itemCap ||
        (current.length > 0 && currentChars + chars > charCap)
      ) {
        batches.push(current);
        current = [];
        currentChars = 0;
      }

      current.push({
        id: cue.id !== undefined && cue.id !== null ? cue.id : String(i),
        text,
      });
      currentChars += chars;
    }

    if (current.length > 0) {
      batches.push(current);
    }
    return batches;
  }

  function getFallbackBannerMessage(locale) {
    return locale === "en"
      ? "Desktop disconnected · Using online fallback"
      : "Desktop chưa kết nối · Đang dùng trực tuyến";
  }

  class TranslationTransport {
    constructor(options) {
      const opts = options || {};
      this.locale = opts.locale === "en" ? "en" : "vi";
      this.preferredRoute = opts.preferredRoute || ROUTES.YOUTUBE;
      this.allowOnlineFallback = Boolean(opts.allowOnlineFallback);
      this.nowFn = typeof opts.now === "function" ? opts.now : () => Date.now();

      // Injected executor functions or background message bridge
      this.desktopTranslateFn = typeof opts.desktopTranslate === "function" ? opts.desktopTranslate : null;
      this.serverTranslateFn = typeof opts.serverTranslate === "function" ? opts.serverTranslate : null;
      this.sendMessageFn = typeof opts.sendMessage === "function" ? opts.sendMessage : null;

      this.generation = 0;
      this._controllers = new Set();

      this.provider = PROVIDERS.YOUTUBE_TIMEDTEXT;
      this.engine = null;
      this.quota = {
        remaining: null,
        limit: null,
        resetAt: null,
      };
      this.cooldownUntil = 0;
      this.errorState = null;
      this.fallbackNotice = null;
      this._listeners = new Set();
    }

    onChange(fn) {
      if (typeof fn !== "function") return () => {};
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    }

    _emit() {
      const snap = this.getStatus();
      for (const fn of this._listeners) {
        try {
          fn(snap);
        } catch {}
      }
    }

    getStatus() {
      return {
        generation: this.generation,
        preferredRoute: this.preferredRoute,
        allowOnlineFallback: this.allowOnlineFallback,
        provider: this.provider,
        engine: this.engine,
        quota: { ...this.quota },
        cooldownUntil: this.cooldownUntil,
        errorState: this.errorState ? { ...this.errorState } : null,
        fallbackNotice: this.fallbackNotice ? { ...this.fallbackNotice } : null,
      };
    }

    setPreferences(prefs) {
      const p = prefs && typeof prefs === "object" ? prefs : {};
      if (p.locale === "vi" || p.locale === "en") this.locale = p.locale;
      if (p.preferredRoute) this.preferredRoute = p.preferredRoute;
      if (p.allowOnlineFallback !== undefined) this.allowOnlineFallback = Boolean(p.allowOnlineFallback);
      this._emit();
    }

    abortAll() {
      this.generation += 1;
      for (const ctrl of this._controllers) {
        try {
          ctrl.abort();
        } catch {}
      }
      this._controllers.clear();
    }

    navigate() {
      this.abortAll();
      this.errorState = null;
      this.fallbackNotice = null;
      this.cooldownUntil = 0;
      this._emit();
    }

    onSeek() {
      this.abortAll();
      this._emit();
    }

    async retryDesktop() {
      this.cooldownUntil = 0;
      this.errorState = null;
      this.fallbackNotice = null;
      this.preferredRoute = ROUTES.DESKTOP;
      this._emit();
    }

    async _invokeViaRuntime(payload) {
      if (this.sendMessageFn) {
        return this.sendMessageFn({ type: "TRANSLATE_BATCH", ...payload });
      }
      if (root.chrome && root.chrome.runtime && typeof root.chrome.runtime.sendMessage === "function") {
        return new Promise((resolve) => {
          root.chrome.runtime.sendMessage({ type: "TRANSLATE_BATCH", ...payload }, (res) => {
            const err = root.chrome.runtime.lastError;
            if (err) {
              resolve({ ok: false, status: 503, error: err.message || "runtime_error" });
            } else {
              resolve(res || { ok: false, status: 503, error: "empty_response" });
            }
          });
        });
      }
      return { ok: false, status: 503, error: "no_transport_available" };
    }

    _recordErrorResponse(res, fallbackProvider) {
      const status = Number(res && res.status) || 0;
      const code = (res && res.error) || "upstream_unavailable";
      const now = this.nowFn();

      if (res && res.remaining !== undefined) this.quota.remaining = res.remaining;
      if (res && res.limit !== undefined) this.quota.limit = res.limit;
      if (res && res.reset_at) this.quota.resetAt = res.reset_at;

      if (status === 401) {
        this.errorState = {
          status: 401,
          code: "unauthorized",
          message: res.message || "Sign in required",
          autoPurchase: false,
        };
      } else if (status === 429) {
        const retryAfterSec = Number(res && res.retry_after) || 60;
        this.cooldownUntil = now + retryAfterSec * 1000;
        this.errorState = {
          status: 429,
          code: code === "quota_exceeded" ? "quota_exceeded" : "rate_limited",
          retryAfter: retryAfterSec,
          resetAt: res.reset_at || null,
          remaining: res.remaining !== undefined ? res.remaining : this.quota.remaining,
          limit: res.limit !== undefined ? res.limit : this.quota.limit,
          autoPurchase: false,
        };
      } else if (status === 503) {
        const retryAfterSec = Number(res && res.retry_after) || 60;
        this.cooldownUntil = now + retryAfterSec * 1000;
        this.errorState = {
          status: 503,
          code: "upstream_unavailable",
          retryAfter: retryAfterSec,
          autoPurchase: false,
        };
      } else {
        this.errorState = {
          status,
          code,
          state: res && res.state ? res.state : null,
          autoPurchase: false,
        };
      }

      if (fallbackProvider) {
        this.provider = fallbackProvider;
      }
      this._emit();
    }

    async translateBatch(params) {
      const p = params || {};
      const route = p.route || this.preferredRoute || ROUTES.SERVER;
      const allowFallback = p.allowOnlineFallback !== undefined ? Boolean(p.allowOnlineFallback) : this.allowOnlineFallback;
      const now = this.nowFn();

      if (this.cooldownUntil > now && route !== ROUTES.DESKTOP) {
        return {
          ok: false,
          status: (this.errorState && this.errorState.status) || 429,
          error: (this.errorState && this.errorState.code) || "rate_limited",
          cooldownActive: true,
          reset_at: this.quota.resetAt,
          remaining: this.quota.remaining,
        };
      }

      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      if (ctrl) this._controllers.add(ctrl);
      const myGen = this.generation;

      try {
        if (!this.desktopTranslateFn && !this.serverTranslateFn) {
          const res = await this._invokeViaRuntime({
            target: p.target,
            source: p.source,
            items: p.items,
            route,
            allowOnlineFallback: allowFallback,
          });
          if (myGen !== this.generation || (ctrl && ctrl.signal.aborted)) {
            return { ok: false, aborted: true, error: "aborted" };
          }
          if (res && res.ok) {
            this.provider = res.provider || route;
            this.engine = res.engine || null;
            this.errorState = null;
            if (res.remaining !== undefined) this.quota.remaining = res.remaining;
            if (res.limit !== undefined) this.quota.limit = res.limit;
            if (res.reset_at) this.quota.resetAt = res.reset_at;
            if (res.fallbackUsed) {
              this.fallbackNotice = {
                active: true,
                message: getFallbackBannerMessage(this.locale),
                showRetryDesktop: true,
              };
            } else {
              this.fallbackNotice = null;
            }
            this._emit();
            return res;
          }
          this._recordErrorResponse(res || {});
          return res;
        }

        // Direct injected executors (for browser or unit testing)
        if (route === ROUTES.DESKTOP) {
          const dRes = await this.desktopTranslateFn({
            target: p.target,
            source: p.source,
            items: p.items,
            signal: ctrl ? ctrl.signal : undefined,
          });
          if (myGen !== this.generation || (ctrl && ctrl.signal.aborted)) {
            return { ok: false, aborted: true, error: "aborted" };
          }
          if (dRes && dRes.ok) {
            this.provider = PROVIDERS.DESKTOP;
            this.engine = dRes.engine || "desktop";
            this.errorState = null;
            this.fallbackNotice = null;
            this._emit();
            return dRes;
          }

          // Desktop failed / timed out / disconnected.
          if (!allowFallback || !this.serverTranslateFn) {
            this.fallbackNotice = {
              active: false,
              message: getFallbackBannerMessage(this.locale).split(" · ")[0],
              showRetryDesktop: true,
            };
            this._recordErrorResponse(dRes || { status: 503, error: "desktop_unavailable" }, PROVIDERS.DESKTOP);
            return {
              ok: false,
              provider: PROVIDERS.DESKTOP,
              state: dRes && dRes.state ? dRes.state : "not_running",
              error: (dRes && dRes.error) || "desktop_unavailable",
              showRetryDesktop: true,
              fallbackBlockedByPolicy: !allowFallback,
            };
          }

          // User explicitly opted into online fallback
          const sRes = await this.serverTranslateFn({
            target: p.target,
            source: p.source,
            items: p.items,
            signal: ctrl ? ctrl.signal : undefined,
          });
          if (myGen !== this.generation || (ctrl && ctrl.signal.aborted)) {
            return { ok: false, aborted: true, error: "aborted" };
          }
          if (sRes && sRes.ok) {
            this.provider = PROVIDERS.SWIPELATE_SERVER;
            this.engine = null;
            this.errorState = null;
            if (sRes.remaining !== undefined) this.quota.remaining = sRes.remaining;
            if (sRes.limit !== undefined) this.quota.limit = sRes.limit;
            if (sRes.reset_at) this.quota.resetAt = sRes.reset_at;
            this.fallbackNotice = {
              active: true,
              message: getFallbackBannerMessage(this.locale),
              showRetryDesktop: true,
            };
            this._emit();
            return { ...sRes, fallbackUsed: true, fallbackNotice: { ...this.fallbackNotice } };
          }
          this._recordErrorResponse(sRes || {}, PROVIDERS.SWIPELATE_SERVER);
          return sRes;
        }

        // Server route
        const sRes = await this.serverTranslateFn({
          target: p.target,
          source: p.source,
          items: p.items,
          signal: ctrl ? ctrl.signal : undefined,
        });
        if (myGen !== this.generation || (ctrl && ctrl.signal.aborted)) {
          return { ok: false, aborted: true, error: "aborted" };
        }
        if (sRes && sRes.ok) {
          this.provider = PROVIDERS.SWIPELATE_SERVER;
          this.engine = null;
          this.errorState = null;
          this.fallbackNotice = null;
          if (sRes.remaining !== undefined) this.quota.remaining = sRes.remaining;
          if (sRes.limit !== undefined) this.quota.limit = sRes.limit;
          if (sRes.reset_at) this.quota.resetAt = sRes.reset_at;
          this._emit();
          return sRes;
        }
        this._recordErrorResponse(sRes || {}, PROVIDERS.SWIPELATE_SERVER);
        return sRes;
      } finally {
        if (ctrl) this._controllers.delete(ctrl);
      }
    }

    /**
     * Translates cues in priority order around `currentTimeMs` using <=20 items / <=5000 chars batches.
     * Stops cleanly on generation change (seek/navigation) or non-retryable 401/429/503 errors.
     */
    async translateWindowed(params) {
      const p = params || {};
      const cues = Array.isArray(p.cues) ? p.cues : [];
      const currentTimeMs = Number.isFinite(p.currentTimeMs) ? p.currentTimeMs : 0;
      const alreadyTranslated = p.alreadyTranslated || new Set();
      const onBatch = typeof p.onBatch === "function" ? p.onBatch : null;

      const prioritized = prioritizeCuesAroundTime(cues, currentTimeMs, alreadyTranslated);
      const batches = chunkBatches(prioritized, p.maxItems, p.maxChars);
      const myGen = this.generation;
      const translatedItems = [];

      for (let i = 0; i < batches.length; i++) {
        if (myGen !== this.generation) {
          return { ok: false, aborted: true, translatedItems };
        }
        const res = await this.translateBatch({
          target: p.target,
          source: p.source,
          items: batches[i],
          route: p.route,
          allowOnlineFallback: p.allowOnlineFallback,
        });
        if (myGen !== this.generation || (res && res.aborted)) {
          return { ok: false, aborted: true, translatedItems };
        }
        if (!res || !res.ok) {
          return {
            ok: false,
            error: res && res.error,
            status: res && res.status,
            translatedItems,
            statusSnapshot: this.getStatus(),
          };
        }
        if (Array.isArray(res.items)) {
          for (const item of res.items) translatedItems.push(item);
          if (onBatch) {
            try {
              onBatch(res.items, res);
            } catch {}
          }
        }
      }

      return {
        ok: true,
        translatedItems,
        statusSnapshot: this.getStatus(),
      };
    }
  }

  const api = {
    MAX_BATCH_ITEMS,
    MAX_BATCH_CHARS,
    PROVIDERS,
    ROUTES,
    prioritizeCuesAroundTime,
    chunkBatches,
    getFallbackBannerMessage,
    TranslationTransport,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.transport = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
