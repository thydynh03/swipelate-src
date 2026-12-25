// Swipelate YouTube Extension — Captions Engine, Language Normalization & State Machine.
((root) => {
  "use strict";

  const SWIPELATE_MARK = "qt_translated";
  const DEFAULT_REQUEST_TIMEOUT_MS = 10000;
  const DEFAULT_MAX_RETRIES = 2;
  const DEFAULT_BASE_RETRY_DELAY_MS = 600;

  const EPHEMERAL_URL_PARAMS = new Set([
    "pot",
    "potc",
    "signature",
    "sig",
    "s",
    "expire",
    "key",
    "xosf",
    "sparams",
    "lsig",
    "ip",
    "ipbits",
    "mt",
    "mv",
    "mvi",
    "pl",
    "id",
    "o",
    "fmt",
    SWIPELATE_MARK,
  ]);

  const STATUS = {
    IDLE: "idle",
    LOADING: "loading",
    RETRYING: "retrying",
    READY: "ready",
    SAME_LANGUAGE: "same_language",
    NO_TRACKS: "no_tracks",
    EMPTY: "empty",
    EXPIRED: "expired",
    RATE_LIMITED: "rate_limited",
    NETWORK_ERROR: "network_error",
    DISABLED: "disabled",
  };

  const CHINESE_SIMPLIFIED_REGIONS = new Set(["cn", "sg", "hans"]);
  const CHINESE_TRADITIONAL_REGIONS = new Set(["tw", "hk", "mo", "hant"]);

  /**
   * Normalizes BCP-47 language codes while preserving Chinese script subtags:
   * - zh-CN, zh-SG, zh-Hans-* -> zh-Hans
   * - zh-TW, zh-HK, zh-MO, zh-Hant-* -> zh-Hant
   * - zh -> zh (unspecified; mapped to zh-Hans only during comparison)
   */
  function normalizeLang(code) {
    if (typeof code !== "string") return "";
    const cleaned = code.trim().replace(/_/g, "-");
    if (!cleaned) return "";

    const parts = cleaned.split("-").filter(Boolean);
    if (parts.length === 0) return "";

    const primary = parts[0].toLowerCase();
    if (primary === "zh") {
      for (let i = 1; i < parts.length; i++) {
        const sub = parts[i].toLowerCase();
        if (sub === "hans" || CHINESE_SIMPLIFIED_REGIONS.has(sub)) return "zh-Hans";
        if (sub === "hant" || CHINESE_TRADITIONAL_REGIONS.has(sub)) return "zh-Hant";
      }
      return "zh";
    }

    const normalizedParts = [primary];
    for (let i = 1; i < parts.length; i++) {
      const sub = parts[i];
      if (/^[a-zA-Z]{4}$/.test(sub)) {
        normalizedParts.push(sub[0].toUpperCase() + sub.slice(1).toLowerCase());
      } else if (/^[a-zA-Z]{2}$/.test(sub)) {
        normalizedParts.push(sub.toUpperCase());
      } else {
        normalizedParts.push(sub.toLowerCase());
      }
    }
    return normalizedParts.join("-");
  }

  function extractScriptSubtag(normCode) {
    const parts = String(normCode || "").split("-");
    for (let i = 1; i < parts.length; i++) {
      if (/^[A-Z][a-z]{3}$/.test(parts[i])) return parts[i];
    }
    return "";
  }

  function parseTimedtextUrl(rawUrl, baseOrigin) {
    if (!rawUrl) return null;
    try {
      const origin = baseOrigin || (root.location && root.location.origin) || "https://www.youtube.com";
      return rawUrl instanceof URL ? new URL(rawUrl.href) : new URL(String(rawUrl), origin);
    } catch {
      return null;
    }
  }

  function extractUrlTarget(url) {
    const parsed = parseTimedtextUrl(url);
    if (!parsed) return "";
    return normalizeLang(parsed.searchParams.get("tlang") || "");
  }

  function stripEphemeralParams(url) {
    const parsed = parseTimedtextUrl(url);
    if (!parsed) return "";
    for (const param of Array.from(parsed.searchParams.keys())) {
      if (EPHEMERAL_URL_PARAMS.has(param.toLowerCase())) {
        parsed.searchParams.delete(param);
      }
    }
    parsed.searchParams.sort();
    return parsed.toString();
  }

  /**
   * Determines whether source captions (accounting for any existing `tlang` param
   * on the timedtext URL) are already in the reader's `targetLang`.
   * Keeps `zh-Hans != zh-Hant` so Simplified <-> Traditional still translates,
   * while mapping unspecified `zh` -> `zh-Hans` only during comparison.
   */
  function isSameLanguage(sourceLang, targetLang, existingTlang) {
    const effective = normalizeLang(existingTlang || sourceLang || "");
    const target = normalizeLang(targetLang || "");
    if (!effective || !target) return false;

    const cmpSource = effective === "zh" ? "zh-Hans" : effective;
    const cmpTarget = target === "zh" ? "zh-Hans" : target;

    const srcPrimary = cmpSource.split("-")[0].toLowerCase();
    const tgtPrimary = cmpTarget.split("-")[0].toLowerCase();
    if (srcPrimary !== tgtPrimary) return false;

    const srcScript = extractScriptSubtag(cmpSource);
    const tgtScript = extractScriptSubtag(cmpTarget);
    if (srcScript || tgtScript) {
      return (srcScript || "") === (tgtScript || "");
    }

    return true;
  }

  function normalizeKind(kind, vssId) {
    const k = typeof kind === "string" ? kind.trim().toLowerCase() : "";
    if (k === "asr") return "asr";
    if (typeof vssId === "string" && vssId.trim().startsWith("a.")) return "asr";
    return "manual";
  }

  /**
   * Builds a deterministic track identity key excluding ephemeral auth/session
   * parameters (`pot`, `signature`, `sig`, `expire`, `key`, `xosf`, etc.).
   */
  function buildTrackKey(trackInfo) {
    let info = trackInfo && typeof trackInfo === "object" ? trackInfo : {};
    const urlObj =
      typeof trackInfo === "string"
        ? parseTimedtextUrl(trackInfo)
        : info.url || info.baseUrl
          ? parseTimedtextUrl(info.url || info.baseUrl)
          : null;

    const params = urlObj ? urlObj.searchParams : null;
    const vssId = String(info.vssId !== undefined ? info.vssId : (params && params.get("vssId")) || "").trim();
    const lang = normalizeLang(
      info.lang !== undefined
        ? info.lang
        : info.languageCode !== undefined
          ? info.languageCode
          : (params && params.get("lang")) || ""
    );
    const name = String(info.name !== undefined ? info.name : (params && params.get("name")) || "").trim();
    const kind = normalizeKind(
      info.kind !== undefined ? info.kind : (params && params.get("kind")) || "",
      vssId
    );
    const tlang = normalizeLang(
      info.tlang !== undefined ? info.tlang : (params && params.get("tlang")) || ""
    );
    const audioTrackId = String(
      info.audioTrackId !== undefined
        ? info.audioTrackId
        : (params && (params.get("audioTrackId") || params.get("at"))) || ""
    ).trim();

    return [
      `lang=${lang}`,
      `kind=${kind}`,
      `name=${name}`,
      `tlang=${tlang}`,
      `vssId=${vssId}`,
      `audioTrackId=${audioTrackId}`,
    ].join("|");
  }

  function formatTrackLabel(track, uiLocale) {
    if (!track || typeof track !== "object") return "";
    const loc = typeof uiLocale === "string" && uiLocale.toLowerCase().startsWith("vi") ? "vi" : "en";
    const autoLabel = loc === "vi" ? "Tự động" : "Auto";
    const langCode = normalizeLang(track.languageCode || track.lang || "");
    const rawName =
      (track.name && typeof track.name === "object" ? track.name.simpleText : track.name) ||
      track.displayName ||
      langCode ||
      (loc === "vi" ? "Không rõ" : "Unknown");
    const baseLabel = String(rawName).trim();
    const isAsr = normalizeKind(track.kind, track.vssId) === "asr";

    if (!isAsr) return baseLabel;
    if (baseLabel.toLowerCase().includes(autoLabel.toLowerCase())) return baseLabel;
    return `${baseLabel} (${autoLabel})`;
  }

  function scoreTrackMatch(track, preferredNorm) {
    const trackLang = normalizeLang(track.languageCode || track.lang || "");
    if (!trackLang) return -1;

    const isManual = normalizeKind(track.kind, track.vssId) === "manual";
    const manualBonus = isManual ? 1000 : 0;
    const defaultBonus = track.isDefault ? 50 : 0;

    if (!preferredNorm) {
      return manualBonus + defaultBonus;
    }

    const cmpTrack = trackLang === "zh" ? "zh-Hans" : trackLang;
    const cmpPref = preferredNorm === "zh" ? "zh-Hans" : preferredNorm;
    if (cmpTrack === cmpPref) {
      return 10000 + manualBonus + defaultBonus;
    }

    const trackPrimary = cmpTrack.split("-")[0];
    const prefPrimary = cmpPref.split("-")[0];
    if (trackPrimary !== prefPrimary) {
      return -1;
    }

    // For Chinese or scripted languages, avoid matching incompatible scripts (zh-Hans != zh-Hant).
    const tScript = extractScriptSubtag(cmpTrack);
    const pScript = extractScriptSubtag(cmpPref);
    if (tScript && pScript && tScript !== pScript) {
      return -1;
    }

    return 5000 + manualBonus + defaultBonus;
  }

  /**
   * Selects the best caption track for `preferredLang`.
   * - Prioritizes manual creator track over ASR for the chosen language.
   * - Never silently switches to an unrelated language when `preferredLang` is given.
   */
  function selectBestTrack(tracks, preferredLang, options) {
    if (!Array.isArray(tracks) || tracks.length === 0) return null;
    const opts = options || {};
    const uiLocale = opts.uiLocale || "en";
    const prefNorm = preferredLang && preferredLang !== "auto" ? normalizeLang(preferredLang) : "";

    let best = null;
    let bestScore = -1;

    for (const track of tracks) {
      if (!track || typeof track !== "object") continue;
      const score = scoreTrackMatch(track, prefNorm);
      if (score < 0) continue;
      if (score > bestScore) {
        bestScore = score;
        best = track;
      }
    }

    if (!best) return null;

    const lang = normalizeLang(best.languageCode || best.lang || "");
    const kind = normalizeKind(best.kind, best.vssId);
    const trackKey = buildTrackKey({
      lang,
      kind,
      name: (best.name && typeof best.name === "object" ? best.name.simpleText : best.name) || "",
      vssId: best.vssId || "",
      audioTrackId: best.audioTrackId || "",
      url: best.baseUrl || best.url || "",
    });

    return {
      ...best,
      lang,
      kind,
      isAsr: kind === "asr",
      trackKey,
      label: formatTrackLabel(best, uiLocale),
    };
  }

  function parseJson3Cues(data, meta) {
    const info = meta && typeof meta === "object" ? meta : {};
    const videoId = String(info.videoId || "");
    const trackKey = String(info.trackKey || "");
    const events = data && Array.isArray(data.events) ? data.events : [];
    const cues = [];

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || !Array.isArray(ev.segs)) continue;
      const start = Number(ev.tStartMs);
      const dur = Number(ev.dDurationMs);
      if (!Number.isFinite(start) || !Number.isFinite(dur) || dur <= 0) continue;
      const text = ev.segs
        .map((s) => (s && typeof s.utf8 === "string" ? s.utf8 : ""))
        .join("")
        .replace(/\s+/g, " ")
        .trim();
      if (!text) continue;

      const end = start + dur;
      cues.push({
        id: `${videoId}:${trackKey}:${cues.length}:${start}-${end}`,
        start,
        end,
        text,
        trackKey,
        videoId,
      });
    }

    cues.sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));
    return cues;
  }

  function buildTimedtextFetchUrl(baseUrl, targetLang) {
    const parsed = parseTimedtextUrl(baseUrl);
    if (!parsed) return null;
    parsed.searchParams.set("fmt", "json3");
    if (targetLang) {
      parsed.searchParams.set("tlang", targetLang);
    } else {
      parsed.searchParams.delete("tlang");
    }
    parsed.searchParams.set(SWIPELATE_MARK, "1");
    return parsed.toString();
  }

  class CaptionFetchError extends Error {
    constructor(code, message, status) {
      super(message || code);
      this.name = "CaptionFetchError";
      this.code = code;
      this.status = status || 0;
    }
  }

  class CaptionLoader {
    constructor(options) {
      const opts = options || {};
      this.fetchFn =
        typeof opts.fetchFn === "function"
          ? opts.fetchFn
          : typeof root.fetch === "function"
            ? root.fetch.bind(root)
            : null;
      this.timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : DEFAULT_REQUEST_TIMEOUT_MS;
      this.maxRetries = Number.isFinite(opts.maxRetries) ? opts.maxRetries : DEFAULT_MAX_RETRIES;
      this.baseRetryDelayMs = Number.isFinite(opts.baseRetryDelayMs)
        ? opts.baseRetryDelayMs
        : DEFAULT_BASE_RETRY_DELAY_MS;
      this.onRefreshTimedtext = typeof opts.onRefreshTimedtext === "function" ? opts.onRefreshTimedtext : null;

      this.generation = 0;
      this.configVersion = 0;
      this.enabled = opts.enabled !== false;
      this.videoId = "";
      this.activeTrackKey = "";
      this.status = this.enabled ? STATUS.IDLE : STATUS.DISABLED;
      this.errorCode = null;
      this.noticeCode = null;
      this.translatedCues = [];
      this.originalCues = [];
      this.retryAttempt = 0;

      this._controllers = new Set();
      this._retryTimers = new Set();
      this._listeners = new Set();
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
        generation: this.generation,
        configVersion: this.configVersion,
        enabled: this.enabled,
        videoId: this.videoId,
        trackKey: this.activeTrackKey,
        status: this.status,
        errorCode: this.errorCode,
        noticeCode: this.noticeCode,
        retryAttempt: this.retryAttempt,
        translatedCues: this.translatedCues,
        originalCues: this.originalCues,
      };
    }

    isCurrent(videoId, generation, trackKey, configVersion) {
      return (
        this.enabled &&
        this.generation === generation &&
        this.videoId === videoId &&
        this.activeTrackKey === trackKey &&
        this.configVersion === configVersion
      );
    }

    _abortAllInFlight() {
      for (const ctrl of this._controllers) {
        try {
          ctrl.abort();
        } catch {}
      }
      this._controllers.clear();
      for (const entry of this._retryTimers) {
        clearTimeout(entry.timer);
        if (typeof entry.resolve === "function") entry.resolve(false);
      }
      this._retryTimers.clear();
    }

    cancelAll(nextStatus) {
      this.generation += 1;
      this._abortAllInFlight();
      this.retryAttempt = 0;
      this.status = nextStatus || (this.enabled ? STATUS.IDLE : STATUS.DISABLED);
      this._emit();
    }

    navigate(videoId) {
      this.generation += 1;
      this._abortAllInFlight();
      this.videoId = String(videoId || "");
      this.activeTrackKey = "";
      this.translatedCues = [];
      this.originalCues = [];
      this.errorCode = null;
      this.noticeCode = null;
      this.retryAttempt = 0;
      this.status = this.enabled ? STATUS.IDLE : STATUS.DISABLED;
      this._emit();
    }

    bumpConfigVersion() {
      this.configVersion += 1;
      this.generation += 1;
      this._abortAllInFlight();
      this.retryAttempt = 0;
      return this.configVersion;
    }

    setEnabled(enabled) {
      const next = Boolean(enabled);
      if (next === this.enabled) return;
      this.enabled = next;
      this.generation += 1;
      this._abortAllInFlight();
      this.retryAttempt = 0;
      if (!next) {
        this.translatedCues = [];
        this.originalCues = [];
        this.errorCode = null;
        this.noticeCode = null;
        this.status = STATUS.DISABLED;
      } else {
        this.status = STATUS.IDLE;
      }
      this._emit();
    }

    async _fetchTrackJson3(url, context) {
      if (!this.fetchFn) {
        throw new CaptionFetchError(STATUS.NETWORK_ERROR, "Fetch unavailable", 0);
      }
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      if (ctrl) this._controllers.add(ctrl);

      let timeoutId = null;
      let timedOut = false;
      if (ctrl && this.timeoutMs > 0) {
        timeoutId = setTimeout(() => {
          timedOut = true;
          try {
            ctrl.abort();
          } catch {}
        }, this.timeoutMs);
      }

      try {
        const res = await this.fetchFn(url, ctrl ? { signal: ctrl.signal } : undefined);
        if (!this.isCurrent(context.videoId, context.generation, context.trackKey, context.configVersion)) {
          throw new CaptionFetchError("aborted", "Stale request", 0);
        }

        if (res && typeof res.status === "number" && res.status >= 400) {
          if (res.status === 403) throw new CaptionFetchError(STATUS.EXPIRED, "Token expired", 403);
          if (res.status === 429) throw new CaptionFetchError(STATUS.RATE_LIMITED, "Rate limited", 429);
          throw new CaptionFetchError(STATUS.NETWORK_ERROR, `HTTP ${res.status}`, res.status);
        }

        let payload = null;
        if (res && typeof res.text === "function") {
          const text = await res.text();
          if (!text || !text.trim()) {
            throw new CaptionFetchError(STATUS.EMPTY, "Empty subtitle response", 200);
          }
          try {
            payload = JSON.parse(text);
          } catch {
            throw new CaptionFetchError("parse_error", "Invalid JSON3 payload", 200);
          }
        } else if (res && typeof res.json === "function") {
          payload = await res.json();
        }

        const cues = parseJson3Cues(payload, {
          videoId: context.videoId,
          trackKey: context.trackKey,
        });
        if (cues.length === 0) {
          throw new CaptionFetchError(STATUS.EMPTY, "No cues in subtitle response", 200);
        }
        return cues;
      } catch (err) {
        if (err instanceof CaptionFetchError) throw err;
        if (timedOut) throw new CaptionFetchError(STATUS.NETWORK_ERROR, "Request timed out", 0);
        if (err && err.name === "AbortError") {
          throw new CaptionFetchError("aborted", "Request aborted", 0);
        }
        throw new CaptionFetchError(STATUS.NETWORK_ERROR, err && err.message ? err.message : "Network error", 0);
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        if (ctrl) this._controllers.delete(ctrl);
      }
    }

    _scheduleRetry(attempt, context) {
      return new Promise((resolve) => {
        const delay = this.baseRetryDelayMs * Math.pow(2, attempt);
        const entry = {
          timer: null,
          resolve,
        };
        entry.timer = setTimeout(() => {
          this._retryTimers.delete(entry);
          if (!this.isCurrent(context.videoId, context.generation, context.trackKey, context.configVersion)) {
            resolve(false);
            return;
          }
          resolve(true);
        }, delay);
        this._retryTimers.add(entry);
      });
    }

    async _fetchWithBoundedRetries(buildUrlFn, context, isTranslated) {
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        if (!this.isCurrent(context.videoId, context.generation, context.trackKey, context.configVersion)) {
          return { aborted: true, cues: null };
        }
        const url = buildUrlFn();
        if (!url) return { error: new CaptionFetchError(STATUS.NO_TRACKS, "Missing track URL", 0), cues: null };

        try {
          const cues = await this._fetchTrackJson3(url, context);
          return { cues, error: null };
        } catch (err) {
          if (!this.isCurrent(context.videoId, context.generation, context.trackKey, context.configVersion)) {
            return { aborted: true, cues: null };
          }
          if (err.code === "aborted") return { aborted: true, cues: null };

          if (err.code === STATUS.EXPIRED && this.onRefreshTimedtext && attempt < this.maxRetries) {
            if (isTranslated) {
              this.status = STATUS.EXPIRED;
              this.errorCode = STATUS.EXPIRED;
              this._emit();
            }
            const refreshed = await Promise.resolve(
              this.onRefreshTimedtext({
                videoId: context.videoId,
                trackKey: context.trackKey,
                generation: context.generation,
              })
            ).catch(() => null);
            if (!this.isCurrent(context.videoId, context.generation, context.trackKey, context.configVersion)) {
              return { aborted: true, cues: null };
            }
            if (refreshed) {
              context.baseUrl = refreshed;
              this.retryAttempt = attempt + 1;
              continue;
            }
            return { error: err, cues: null };
          }

          const retryable = err.code === STATUS.NETWORK_ERROR || err.code === STATUS.EMPTY;
          if (!retryable || attempt >= this.maxRetries) {
            return { error: err, cues: null };
          }

          if (isTranslated) {
            this.retryAttempt = attempt + 1;
            this.status = STATUS.RETRYING;
            this.errorCode = err.code;
            this._emit();
          }

          const shouldContinue = await this._scheduleRetry(attempt, context);
          if (!shouldContinue || !this.isCurrent(context.videoId, context.generation, context.trackKey, context.configVersion)) {
            return { aborted: true, cues: null };
          }
        }
      }
      return { error: new CaptionFetchError(STATUS.NETWORK_ERROR, "Retries exhausted", 0), cues: null };
    }

    /**
     * Loads captions for the active `(videoId, track, targetLang)`.
     * Fetches translated and original tracks independently so a slow/hanging
     * original fetch never blocks ready translated cues.
     */
    async load(params) {
      const p = params || {};
      if (!this.enabled) {
        this.status = STATUS.DISABLED;
        this._emit();
        return this.getState();
      }

      const videoId = String(p.videoId || this.videoId || "");
      const targetLang = normalizeLang(p.targetLang || "vi");
      const bilingual = Boolean(p.bilingual);
      const tracks = Array.isArray(p.tracks) ? p.tracks : null;
      let track = p.track || null;
      if (!track && tracks) {
        track = selectBestTrack(tracks, p.preferredSourceLang || "", { uiLocale: p.uiLocale });
      }

      const baseUrl = p.url || (track && (track.baseUrl || track.url)) || "";
      const sourceLang = normalizeLang(
        p.sourceLang || (track && (track.lang || track.languageCode)) || (parseTimedtextUrl(baseUrl)?.searchParams.get("lang")) || ""
      );
      const existingTlang = extractUrlTarget(baseUrl);
      const trackKey =
        (track && track.trackKey) ||
        p.trackKey ||
        buildTrackKey({
          lang: sourceLang,
          kind: track && track.kind,
          name: track && track.name,
          vssId: track && track.vssId,
          audioTrackId: track && track.audioTrackId,
          url: baseUrl,
        });

      this.generation += 1;
      this._abortAllInFlight();
      this.videoId = videoId;
      this.activeTrackKey = trackKey;
      this.errorCode = null;
      this.noticeCode = null;
      this.retryAttempt = 0;

      if ((tracks && tracks.length === 0) || !baseUrl) {
        this.translatedCues = [];
        this.originalCues = [];
        this.status = STATUS.NO_TRACKS;
        this.errorCode = STATUS.NO_TRACKS;
        this._emit();
        return this.getState();
      }

      const context = {
        videoId,
        generation: this.generation,
        trackKey,
        configVersion: this.configVersion,
        baseUrl,
      };

      // Same language: keep original subtitles visible with notice; skip translated fetch.
      if (isSameLanguage(sourceLang, targetLang, existingTlang)) {
        this.translatedCues = [];
        this.originalCues = [];
        this.status = STATUS.SAME_LANGUAGE;
        this.noticeCode = STATUS.SAME_LANGUAGE;
        this._emit();

        if (p.fetchOriginalOnSameLanguage !== false) {
          const origResult = await this._fetchWithBoundedRetries(
            () => buildTimedtextFetchUrl(context.baseUrl, ""),
            context,
            false
          );
          if (this.isCurrent(context.videoId, context.generation, context.trackKey, context.configVersion)) {
            if (origResult.cues) {
              this.originalCues = origResult.cues;
            }
            this._emit();
          }
        }
        return this.getState();
      }

      this.translatedCues = [];
      this.originalCues = [];
      this.status = STATUS.LOADING;
      this._emit();

      // Launch translated and original fetches independently!
      const transPromise = this._fetchWithBoundedRetries(
        () => buildTimedtextFetchUrl(context.baseUrl, targetLang),
        context,
        true
      ).then((res) => {
        if (!this.isCurrent(context.videoId, context.generation, context.trackKey, context.configVersion)) {
          return res;
        }
        if (res.aborted) return res;
        if (res.cues) {
          this.translatedCues = res.cues;
          this.status = STATUS.READY;
          this.errorCode = null;
          this._emit();
        } else if (res.error) {
          this.status = res.error.code || STATUS.NETWORK_ERROR;
          this.errorCode = res.error.code || STATUS.NETWORK_ERROR;
          this._emit();
        }
        return res;
      });

      const origPromise = bilingual
        ? this._fetchWithBoundedRetries(
            () => buildTimedtextFetchUrl(context.baseUrl, ""),
            context,
            false
          ).then((res) => {
            if (!this.isCurrent(context.videoId, context.generation, context.trackKey, context.configVersion)) {
              return res;
            }
            if (!res.aborted && res.cues) {
              this.originalCues = res.cues;
              this._emit();
            }
            return res;
          })
        : Promise.resolve(null);

      // Await translation readiness first so slow/hanging original fetch never blocks translated cues!
      await transPromise;
      if (p.waitForOriginal) {
        await origPromise;
      } else {
        origPromise.catch(() => {});
      }

      return this.getState();
    }
  }

  const api = {
    SWIPELATE_MARK,
    STATUS,
    EPHEMERAL_URL_PARAMS,
    normalizeLang,
    extractUrlTarget,
    stripEphemeralParams,
    isSameLanguage,
    buildTrackKey,
    formatTrackLabel,
    selectBestTrack,
    parseJson3Cues,
    buildTimedtextFetchUrl,
    CaptionFetchError,
    CaptionLoader,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.captions = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
