// Swipelate YouTube Extension — CueTimeline, FrameScheduler & BoundedByteCache.
((root) => {
  "use strict";

  const MAX_CACHE_BYTES = 20 * 1024 * 1024; // 20 MB hard cap
  const TOKENIZED_TIMEDTEXT_RE = /\/api\/timedtext\b/i;
  const TOKEN_PARAM_RE = /[?&](pot|potc|signature|sig|s|expire|xosf|lsig|sparams)=/i;

  function isTokenizedTimedtextUrl(str) {
    if (typeof str !== "string") return false;
    return TOKENIZED_TIMEDTEXT_RE.test(str) && TOKEN_PARAM_RE.test(str);
  }

  function stripTokenizedUrlsFromValue(val) {
    if (val === null || val === undefined) return val;
    if (typeof val === "string") {
      return isTokenizedTimedtextUrl(val) ? undefined : val;
    }
    if (Array.isArray(val)) {
      const out = [];
      for (let i = 0; i < val.length; i++) {
        const cleaned = stripTokenizedUrlsFromValue(val[i]);
        if (cleaned !== undefined) out.push(cleaned);
      }
      return out;
    }
    if (typeof val === "object") {
      if (val instanceof Uint8Array || val instanceof ArrayBuffer) return val;
      const out = {};
      for (const k of Object.keys(val)) {
        const cleaned = stripTokenizedUrlsFromValue(val[k]);
        if (cleaned !== undefined) out[k] = cleaned;
      }
      return out;
    }
    return val;
  }

  function utf8ByteLength(str) {
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(str).length;
    }
    if (typeof Buffer !== "undefined" && typeof Buffer.byteLength === "function") {
      return Buffer.byteLength(str, "utf8");
    }
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  function estimateByteSize(value) {
    if (value === null || value === undefined) return 0;
    if (typeof value === "string") return utf8ByteLength(value);
    if (value instanceof ArrayBuffer) return value.byteLength;
    if (ArrayBuffer.isView(value)) return value.byteLength;
    if (typeof value === "number" || typeof value === "boolean") return 8;
    try {
      return utf8ByteLength(JSON.stringify(value));
    } catch {
      return 64;
    }
  }

  /**
   * Sorted cue timeline supporting O(1) sequential playback via forward cursor,
   * O(log n) seeking via binary search, and exact overlapping-cue lookups.
   */
  class CueTimeline {
    constructor(cues) {
      this._cues = [];
      this._maxEnd = [];
      this._cursor = 0;
      this._lastTime = -Infinity;
      this.setCues(cues || []);
    }

    get length() {
      return this._cues.length;
    }

    get cues() {
      return this._cues;
    }

    setCues(cues) {
      const list = Array.isArray(cues)
        ? cues
            .filter((c) => c && Number.isFinite(Number(c.start)) && Number.isFinite(Number(c.end)) && Number(c.end) > Number(c.start))
            .map((c) => ({
              ...c,
              start: Number(c.start),
              end: Number(c.end),
            }))
        : [];

      list.sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));
      this._cues = list;
      this._maxEnd = new Array(list.length);
      let runningMax = -Infinity;
      for (let i = 0; i < list.length; i++) {
        if (list[i].end > runningMax) runningMax = list[i].end;
        this._maxEnd[i] = runningMax;
      }
      this._cursor = 0;
      this._lastTime = -Infinity;
    }

    clear() {
      this._cues = [];
      this._maxEnd = [];
      this._cursor = 0;
      this._lastTime = -Infinity;
    }

    _upperBound(time) {
      const cues = this._cues;
      const n = cues.length;
      if (n === 0) return 0;

      // O(1) sequential forward cursor fast path.
      if (time >= this._lastTime && this._cursor <= n) {
        let idx = this._cursor;
        if (idx > 0 && cues[idx - 1].start > time) {
          idx = 0;
        }
        // Only advance linearly if within a small sequential window; otherwise binary search.
        let steps = 0;
        while (idx < n && cues[idx].start <= time && steps < 8) {
          idx += 1;
          steps += 1;
        }
        if (idx === n || cues[idx].start > time) {
          this._cursor = idx;
          this._lastTime = time;
          return idx;
        }
      }

      // O(log n) binary search for seeks or large jumps.
      let lo = 0;
      let hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cues[mid].start <= time) lo = mid + 1;
        else hi = mid;
      }
      this._cursor = lo;
      this._lastTime = time;
      return lo;
    }

    /**
     * Returns all active cues at `time` (start <= time < end) in chronological order.
     */
    cuesAt(time) {
      if (!Number.isFinite(time) || time < 0 || this._cues.length === 0) return [];
      const hi = this._upperBound(time);
      if (hi === 0) return [];

      const active = [];
      for (let i = hi - 1; i >= 0; i--) {
        if (this._maxEnd[i] <= time) break;
        if (this._cues[i].end > time) {
          active.push(this._cues[i]);
        }
      }
      if (active.length > 1) active.reverse();
      return active;
    }

    /**
     * Returns the latest started active cue at `time`, or null when none is active.
     */
    cueAt(time) {
      if (!Number.isFinite(time) || time < 0 || this._cues.length === 0) return null;
      const hi = this._upperBound(time);
      for (let i = hi - 1; i >= 0; i--) {
        if (this._maxEnd[i] <= time) break;
        if (this._cues[i].end > time) {
          return this._cues[i];
        }
      }
      return null;
    }

    textAt(time, separator) {
      const matches = this.cuesAt(time);
      if (matches.length === 0) return "";
      if (separator === undefined) return matches[matches.length - 1].text || "";
      return matches.map((c) => c.text).filter(Boolean).join(separator);
    }

    prevCueBefore(time) {
      if (!Number.isFinite(time) || this._cues.length === 0) return null;
      const hi = this._upperBound(time);
      for (let i = hi - 1; i >= 0; i--) {
        if (this._cues[i].start < time - 150) return this._cues[i];
      }
      return this._cues[0] || null;
    }

    nextCueAfter(time) {
      if (!Number.isFinite(time) || this._cues.length === 0) return null;
      const hi = this._upperBound(time);
      return hi < this._cues.length ? this._cues[hi] : null;
    }
  }

  /**
   * Video-frame scheduler using requestVideoFrameCallback (or requestAnimationFrame
   * fallback). Halts completely when paused, hidden, or disabled, and syncs
   * immediately on resume, visibilitychange, and seeked.
   */
  class FrameScheduler {
    constructor(options) {
      const opts = options || {};
      this.doc = opts.document || root.document || null;
      this.onTick = typeof opts.onTick === "function" ? opts.onTick : () => {};
      this.enabled = opts.enabled !== false;
      this.useVideoFrameCallback = opts.useVideoFrameCallback !== false;
      this.video = null;
      this.started = false;

      this._rafId = null;
      this._rvfcId = null;
      this._rvfcVideo = null;
      this._fallbackTimerId = null;
      this._boundDocHidden = null;

      this._onPlay = () => this._handleResume("play");
      this._onPause = () => this.halt();
      this._onEnded = () => this.halt();
      this._onSeeked = () => this._handleSeeked();
      this._onVisibility = () => this._handleVisibilityChange();

      if (this.doc && typeof this.doc.addEventListener === "function") {
        this.doc.addEventListener("visibilitychange", this._onVisibility);
      }
      if (opts.video) {
        this.attachVideo(opts.video);
      }
    }

    isHidden() {
      if (!this.doc) return false;
      return Boolean(this.doc.hidden || this.doc.visibilityState === "hidden");
    }

    isActive() {
      return Boolean(
        this.started &&
          this.enabled &&
          this.video &&
          !this.video.paused &&
          !this.video.ended &&
          !this.isHidden()
      );
    }

    attachVideo(video) {
      if (this.video === video) return;
      this._detachVideoListeners();
      this.halt();
      this.video = video || null;
      if (this.video && typeof this.video.addEventListener === "function") {
        this.video.addEventListener("play", this._onPlay);
        this.video.addEventListener("playing", this._onPlay);
        this.video.addEventListener("pause", this._onPause);
        this.video.addEventListener("ended", this._onEnded);
        this.video.addEventListener("seeked", this._onSeeked);
      }
      if (this.started) {
        this._syncAndMaybeSchedule("attach");
      }
    }

    _detachVideoListeners() {
      if (!this.video || typeof this.video.removeEventListener !== "function") return;
      this.video.removeEventListener("play", this._onPlay);
      this.video.removeEventListener("playing", this._onPlay);
      this.video.removeEventListener("pause", this._onPause);
      this.video.removeEventListener("ended", this._onEnded);
      this.video.removeEventListener("seeked", this._onSeeked);
    }

    start() {
      this.started = true;
      this._syncAndMaybeSchedule("start");
    }

    stop() {
      this.started = false;
      this.halt();
    }

    setEnabled(enabled) {
      const next = Boolean(enabled);
      if (next === this.enabled) return;
      this.enabled = next;
      if (!next) {
        this.halt();
        this._emitTick("disabled");
      } else if (this.started) {
        this._syncAndMaybeSchedule("enabled");
      }
    }

    halt() {
      if (this._rafId !== null && typeof root.cancelAnimationFrame === "function") {
        root.cancelAnimationFrame(this._rafId);
      }
      this._rafId = null;

      if (this._fallbackTimerId !== null) {
        clearTimeout(this._fallbackTimerId);
        this._fallbackTimerId = null;
      }

      if (
        this._rvfcId !== null &&
        this._rvfcVideo &&
        typeof this._rvfcVideo.cancelVideoFrameCallback === "function"
      ) {
        this._rvfcVideo.cancelVideoFrameCallback(this._rvfcId);
      }
      this._rvfcId = null;
      this._rvfcVideo = null;
    }

    _emitTick(reason) {
      const timeMs = this.video && Number.isFinite(this.video.currentTime) ? this.video.currentTime * 1000 : -1;
      try {
        this.onTick(timeMs, reason);
      } catch {}
    }

    _handleResume(reason) {
      if (!this.started) return;
      this._syncAndMaybeSchedule(reason);
    }

    _handleSeeked() {
      if (!this.started || !this.enabled || this.isHidden()) return;
      this._emitTick("seeked");
      if (this.isActive() && this._rafId === null && this._rvfcId === null && this._fallbackTimerId === null) {
        this._scheduleNext();
      }
    }

    _handleVisibilityChange() {
      if (this.isHidden()) {
        this.halt();
        return;
      }
      if (this.started && this.enabled) {
        this._syncAndMaybeSchedule("visibilitychange");
      }
    }

    _syncAndMaybeSchedule(reason) {
      if (!this.enabled || this.isHidden()) {
        this.halt();
        return;
      }
      this._emitTick(reason);
      if (!this.isActive()) {
        this.halt();
        return;
      }
      if (this._rafId === null && this._rvfcId === null && this._fallbackTimerId === null) {
        this._scheduleNext();
      }
    }

    _scheduleNext() {
      if (!this.isActive()) {
        this.halt();
        return;
      }
      const v = this.video;
      if (
        this.useVideoFrameCallback &&
        v &&
        typeof v.requestVideoFrameCallback === "function"
      ) {
        this._rvfcVideo = v;
        this._rvfcId = v.requestVideoFrameCallback(() => {
          this._rvfcId = null;
          this._rvfcVideo = null;
          if (!this.isActive()) {
            this.halt();
            return;
          }
          this._emitTick("frame");
          this._scheduleNext();
        });
        return;
      }

      if (typeof root.requestAnimationFrame === "function") {
        this._rafId = root.requestAnimationFrame(() => {
          this._rafId = null;
          if (!this.isActive()) {
            this.halt();
            return;
          }
          this._emitTick("frame");
          this._scheduleNext();
        });
        return;
      }

      // Headless fallback if neither rVFC nor rAF exists.
      this._fallbackTimerId = setTimeout(() => {
        this._fallbackTimerId = null;
        if (!this.isActive()) return;
        this._emitTick("frame");
        this._scheduleNext();
      }, 16);
    }

    destroy() {
      this.stop();
      this._detachVideoListeners();
      if (this.doc && typeof this.doc.removeEventListener === "function") {
        this.doc.removeEventListener("visibilitychange", this._onVisibility);
      }
      this.video = null;
    }
  }

  /**
   * In-memory LRU cache strictly capped at 20 MB (`MAX_CACHE_BYTES`).
   * Deterministic eviction order and zero persistence of tokenized timedtext URLs.
   */
  class BoundedByteCache {
    constructor(options) {
      const opts = options || {};
      const requested = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : MAX_CACHE_BYTES;
      this.maxBytes = Math.min(requested, MAX_CACHE_BYTES);
      this._entries = new Map();
      this._totalBytes = 0;
      this._evictions = 0;
    }

    get size() {
      return this._entries.size;
    }

    get totalBytes() {
      return this._totalBytes;
    }

    has(key) {
      if (typeof key !== "string" || isTokenizedTimedtextUrl(key)) return false;
      return this._entries.has(key);
    }

    get(key) {
      if (typeof key !== "string" || isTokenizedTimedtextUrl(key)) return undefined;
      const entry = this._entries.get(key);
      if (!entry) return undefined;
      // Refresh LRU position (move to MRU end).
      this._entries.delete(key);
      this._entries.set(key, entry);
      return entry.value;
    }

    set(key, value) {
      if (typeof key !== "string" || !key) return false;
      // Never store entries keyed by a tokenized timedtext URL.
      if (isTokenizedTimedtextUrl(key)) return false;

      const sanitizedValue = stripTokenizedUrlsFromValue(value);
      const bytes = estimateByteSize(sanitizedValue);
      if (bytes > this.maxBytes) return false;

      if (this._entries.has(key)) {
        const existing = this._entries.get(key);
        this._totalBytes -= existing.bytes;
        this._entries.delete(key);
      }

      while (this._totalBytes + bytes > this.maxBytes && this._entries.size > 0) {
        const oldestKey = this._entries.keys().next().value;
        const oldest = this._entries.get(oldestKey);
        this._entries.delete(oldestKey);
        this._totalBytes -= oldest.bytes;
        this._evictions += 1;
      }

      this._entries.set(key, { value: sanitizedValue, bytes });
      this._totalBytes += bytes;
      return true;
    }

    delete(key) {
      const entry = this._entries.get(key);
      if (!entry) return false;
      this._entries.delete(key);
      this._totalBytes -= entry.bytes;
      return true;
    }

    clear() {
      this._entries.clear();
      this._totalBytes = 0;
    }

    keys() {
      return Array.from(this._entries.keys());
    }

    stats() {
      return {
        size: this._entries.size,
        totalBytes: this._totalBytes,
        maxBytes: this.maxBytes,
        evictions: this._evictions,
      };
    }
  }

  const api = {
    MAX_CACHE_BYTES,
    isTokenizedTimedtextUrl,
    estimateByteSize,
    CueTimeline,
    FrameScheduler,
    BoundedByteCache,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.timeline = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
