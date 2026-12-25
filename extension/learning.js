// Swipelate YouTube Extension — LearningController State Machine (Free + Pro Cycle).
((root) => {
  "use strict";

  const PRO_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours offline cache
  const ALLOWED_REPEAT_COUNTS = new Set([2, 3, 5]);
  const MAX_PAUSE_BETWEEN_MS = 3000;

  const PAUSE_OWNER = Object.freeze({
    NONE: "none",
    USER: "user",
    LEARNING: "learning",
  });

  function clampPauseBetween(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(MAX_PAUSE_BETWEEN_MS, Math.round(n));
  }

  function sanitizeProCycleConfig(raw) {
    const cfg = raw && typeof raw === "object" ? raw : {};
    const rep = Number(cfg.repeatCount);
    return {
      repeatCount: ALLOWED_REPEAT_COUNTS.has(rep) ? rep : 2,
      pauseBetweenMs: clampPauseBetween(cfg.pauseBetweenMs),
      hideTranslationUntilLast: Boolean(cfg.hideTranslationUntilLast),
      autoAdvance: Boolean(cfg.autoAdvance),
    };
  }

  function resolveTimelineCtor(injected) {
    if (injected) return injected;
    if (root.SwipelateExt && root.SwipelateExt.timeline && root.SwipelateExt.timeline.CueTimeline) {
      return root.SwipelateExt.timeline.CueTimeline;
    }
    if (typeof require === "function") {
      try {
        const mod = require("./timeline.js");
        if (mod && mod.CueTimeline) return mod.CueTimeline;
        if (root.SwipelateExt && root.SwipelateExt.timeline && root.SwipelateExt.timeline.CueTimeline) {
          return root.SwipelateExt.timeline.CueTimeline;
        }
      } catch {}
    }
    return null;
  }

  class LearningController {
    constructor(options) {
      const opts = options || {};
      this.nowFn = typeof opts.now === "function" ? opts.now : () => Date.now();
      this.setTimeoutFn = typeof opts.setTimeout === "function" ? opts.setTimeout : setTimeout;
      this.clearTimeoutFn = typeof opts.clearTimeout === "function" ? opts.clearTimeout : clearTimeout;

      const CueTimelineCtor = resolveTimelineCtor(opts.CueTimeline);
      this.timeline = opts.timeline || (CueTimelineCtor ? new CueTimelineCtor(opts.cues || []) : null);
      if (!this.timeline) {
        throw new Error("LearningController requires a CueTimeline instance");
      }

      this.enabled = opts.enabled !== false;
      this.pauseAtEnd = Boolean(opts.pauseAtEnd);
      this.loopCue = Boolean(opts.loopCue);
      this.isAdPlaying = Boolean(opts.isAdPlaying);
      this.proCycleEnabled = Boolean(opts.proCycleEnabled);
      this.proCycle = sanitizeProCycleConfig(opts.proCycle);

      this.pauseOwner = PAUSE_OWNER.NONE;
      this.activeCueId = null;
      this.pausedCueId = null;
      this.cycleCueId = null;
      this.cycleIteration = 1;

      this._trackedCue = null;
      this._pauseBetweenTimer = null;
      this._pendingSeekSec = null;
      this._video = null;
      this._doc = opts.document !== undefined ? opts.document : typeof root.document !== "undefined" ? root.document : null;
      this._listeners = new Set();

      this._entitlement = {
        plan: "free",
        proUntilMs: 0,
        cachedAt: 0,
      };
      if (opts.entitlement) {
        this.setEntitlement(opts.entitlement, opts.entitlement.cachedAt);
      }

      this._onPlay = () => this._handleVideoPlay();
      this._onPause = () => this._handleVideoPause();
      this._onSeeking = () => this.onSeeking();
      this._onEnded = () => this.onEnded();
      this._onKeyDown = (event) => {
        if (event && event.key === "Escape" && this.loopCue) {
          this.setLoopCue(false);
        }
      };

      if (this._doc && typeof this._doc.addEventListener === "function") {
        this._doc.addEventListener("keydown", this._onKeyDown);
      }

      if (opts.video) {
        this.attachVideo(opts.video);
      }
    }

    onChange(fn) {
      if (typeof fn !== "function") return () => {};
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    }

    _emit() {
      const state = this.getState();
      for (const fn of this._listeners) {
        try {
          fn(state);
        } catch {}
      }
    }

    setCues(cues) {
      this._clearPauseBetweenTimer();
      this.timeline.setCues(cues || []);
      this._trackedCue = null;
      this.activeCueId = null;
      this.pausedCueId = null;
      this.cycleCueId = null;
      this.cycleIteration = 1;
      this._emit();
    }

    attachVideo(video) {
      if (this._video === video) return;
      this._detachVideo();
      this._video = video || null;
      if (this._video && typeof this._video.addEventListener === "function") {
        this._video.addEventListener("play", this._onPlay);
        this._video.addEventListener("pause", this._onPause);
        this._video.addEventListener("seeking", this._onSeeking);
        this._video.addEventListener("ended", this._onEnded);
      }
    }

    _detachVideo() {
      if (!this._video || typeof this._video.removeEventListener !== "function") return;
      this._video.removeEventListener("play", this._onPlay);
      this._video.removeEventListener("pause", this._onPause);
      this._video.removeEventListener("seeking", this._onSeeking);
      this._video.removeEventListener("ended", this._onEnded);
    }

    /**
     * Updates Pro entitlement from `/me` or 24h offline cache.
     * Never interrupts active playback when downgrading.
     */
    setEntitlement(meData, cachedAtOverride) {
      const now = this.nowFn();
      if (!meData || typeof meData !== "object") {
        this._entitlement = { plan: "free", proUntilMs: 0, cachedAt: now };
        this._emit();
        return this.getState();
      }
      const plan = meData.plan === "pro" ? "pro" : "free";
      let proUntilMs = 0;
      if (typeof meData.pro_until === "string" && meData.pro_until.trim()) {
        const parsed = Date.parse(meData.pro_until);
        if (Number.isFinite(parsed)) proUntilMs = parsed;
      } else if (Number.isFinite(Number(meData.proUntilMs))) {
        proUntilMs = Number(meData.proUntilMs);
      }
      const cachedAt = Number.isFinite(Number(cachedAtOverride)) ? Number(cachedAtOverride) : now;
      this._entitlement = { plan, proUntilMs, cachedAt };
      this._emit();
      return this.getState();
    }

    isProEffective(nowOverride) {
      const now = Number.isFinite(nowOverride) ? nowOverride : this.nowFn();
      if (this._entitlement.plan !== "pro") return false;
      if (!this._entitlement.cachedAt || now - this._entitlement.cachedAt > PRO_CACHE_TTL_MS) {
        return false;
      }
      if (this._entitlement.proUntilMs > 0 && now > this._entitlement.proUntilMs) {
        return false;
      }
      return true;
    }

    getEffectiveCycleConfig() {
      if (!this.enabled || !this.proCycleEnabled || !this.isProEffective()) {
        return {
          active: false,
          repeatCount: 1,
          pauseBetweenMs: 0,
          hideTranslationUntilLast: false,
          autoAdvance: false,
        };
      }
      return {
        active: true,
        ...this.proCycle,
      };
    }

    shouldHideTranslation() {
      const cycle = this.getEffectiveCycleConfig();
      if (!cycle.active || !cycle.hideTranslationUntilLast) return false;
      return this.cycleIteration < cycle.repeatCount;
    }

    getState() {
      return {
        enabled: this.enabled,
        pauseOwner: this.pauseOwner,
        activeCueId: this.activeCueId,
        pausedCueId: this.pausedCueId,
        pauseAtEnd: this.pauseAtEnd,
        loopCue: this.loopCue,
        isAdPlaying: this.isAdPlaying,
        isProEffective: this.isProEffective(),
        proCycleEnabled: this.proCycleEnabled,
        proCycle: { ...this.proCycle },
        effectiveCycle: this.getEffectiveCycleConfig(),
        cycleCueId: this.cycleCueId,
        cycleIteration: this.cycleIteration,
        translationHidden: this.shouldHideTranslation(),
      };
    }

    setEnabled(enabled) {
      const next = Boolean(enabled);
      if (next === this.enabled) return this.getState();
      this.enabled = next;
      if (!next) {
        this._clearPauseBetweenTimer();
        this.pauseOwner = PAUSE_OWNER.NONE;
        this.pausedCueId = null;
        this._trackedCue = null;
        this.cycleCueId = null;
        this.cycleIteration = 1;
      }
      this._emit();
      return this.getState();
    }

    disable() {
      return this.setEnabled(false);
    }

    setPauseAtEnd(enabled) {
      this.pauseAtEnd = Boolean(enabled);
      if (!this.pauseAtEnd) {
        this.pausedCueId = null;
        if (this.pauseOwner === PAUSE_OWNER.LEARNING) {
          this.pauseOwner = PAUSE_OWNER.NONE;
        }
      }
      this._emit();
      return this.getState();
    }

    togglePauseAtEnd() {
      return this.setPauseAtEnd(!this.pauseAtEnd);
    }

    setLoopCue(enabled) {
      this.loopCue = Boolean(enabled);
      this._emit();
      return this.getState();
    }

    toggleLoopCue() {
      return this.setLoopCue(!this.loopCue);
    }

    setProCycleConfig(enabled, config) {
      if (enabled !== undefined) this.proCycleEnabled = Boolean(enabled);
      if (config && typeof config === "object") {
        this.proCycle = sanitizeProCycleConfig({ ...this.proCycle, ...config });
      }
      this._emit();
      return this.getState();
    }

    setAdPlaying(isAd) {
      const next = Boolean(isAd);
      if (next === this.isAdPlaying) return;
      this.isAdPlaying = next;
      if (next) {
        this._clearPauseBetweenTimer();
        this.pauseOwner = PAUSE_OWNER.NONE;
        this.loopCue = false;
      }
      this._emit();
    }

    _clearPauseBetweenTimer() {
      if (this._pauseBetweenTimer !== null) {
        this.clearTimeoutFn(this._pauseBetweenTimer);
        this._pauseBetweenTimer = null;
      }
    }

    _getCurrentTimeMs() {
      if (!this._video || !Number.isFinite(this._video.currentTime)) return 0;
      return Math.max(0, this._video.currentTime * 1000);
    }

    _getPlaybackRate() {
      const r = this._video && Number(this._video.playbackRate);
      return Number.isFinite(r) && r > 0 ? r : 1;
    }

    _seekToMs(ms, opts) {
      if (!this._video) return;
      const targetSec = Math.max(0, Number(ms || 0) / 1000);
      // Browsers dispatch `seeking` asynchronously, so remember the target until that event arrives.
      this._pendingSeekSec = targetSec;
      this._video.currentTime = targetSec;
      if (opts && opts.play && this._video.paused && typeof this._video.play === "function") {
        this.pauseOwner = PAUSE_OWNER.NONE;
        Promise.resolve(this._video.play()).catch(() => {});
      }
    }

    _pauseByLearning() {
      if (!this._video || typeof this._video.pause !== "function") return;
      this.pauseOwner = PAUSE_OWNER.LEARNING;
      this._video.pause();
    }

    _handleVideoPlay() {
      this._clearPauseBetweenTimer();
      this.pauseOwner = PAUSE_OWNER.NONE;
      this._emit();
    }

    _handleVideoPause() {
      if (this.pauseOwner !== PAUSE_OWNER.LEARNING) {
        this.pauseOwner = PAUSE_OWNER.USER;
        this._clearPauseBetweenTimer();
      }
      this._emit();
    }

    onSeeking(timeMsOverride) {
      const pendingSec = this._pendingSeekSec;
      this._pendingSeekSec = null;
      if (
        pendingSec !== null &&
        !Number.isFinite(timeMsOverride) &&
        Math.abs(this._getCurrentTimeMs() - pendingSec * 1000) <= 250
      ) {
        // Our own replay/prev/next seek: state was already set by the caller.
        return;
      }
      this._clearPauseBetweenTimer();
      if (this.loopCue) {
        this.loopCue = false;
      }
      const timeMs = Number.isFinite(timeMsOverride) ? timeMsOverride : this._getCurrentTimeMs();
      const cue = this.timeline.cueAt(timeMs);
      this._trackedCue = cue;
      this.activeCueId = cue ? cue.id : null;

      if (!cue || cue.id !== this.pausedCueId) {
        this.pausedCueId = null;
      }
      if (!cue || cue.id !== this.cycleCueId) {
        this.cycleCueId = cue ? cue.id : null;
        this.cycleIteration = 1;
      }
      if (this.pauseOwner === PAUSE_OWNER.LEARNING) {
        this.pauseOwner = PAUSE_OWNER.NONE;
      }
      this._emit();
    }

    onEnded() {
      this._clearPauseBetweenTimer();
      this.pauseOwner = PAUSE_OWNER.NONE;
      this._trackedCue = null;
      this.activeCueId = null;
      this._emit();
    }

    prevCue() {
      if (!this.enabled || this.isAdPlaying) return null;
      this._clearPauseBetweenTimer();
      const cues = this.timeline.cues;
      if (!cues || cues.length === 0) return null;

      const timeMs = this._getCurrentTimeMs();
      const active = this.timeline.cueAt(timeMs);
      let target = null;
      if (active) {
        const idx = cues.indexOf(active);
        target = cues[Math.max(0, idx - 1)];
      } else {
        target = this.timeline.prevCueBefore(timeMs);
      }
      if (!target) return null;

      this.pausedCueId = null;
      this._trackedCue = target;
      this.activeCueId = target.id;
      this.cycleCueId = target.id;
      this.cycleIteration = 1;
      this._seekToMs(target.start, { play: false });
      this._emit();
      return target;
    }

    replayCue() {
      if (!this.enabled || this.isAdPlaying) return null;
      this._clearPauseBetweenTimer();
      const cues = this.timeline.cues;
      if (!cues || cues.length === 0) return null;

      const timeMs = this._getCurrentTimeMs();
      const active = this.timeline.cueAt(timeMs);
      const target = active || this.timeline.prevCueBefore(timeMs) || cues[0];
      if (!target) return null;

      this.pausedCueId = null;
      this._trackedCue = target;
      this.activeCueId = target.id;
      this.cycleCueId = target.id;
      this.cycleIteration = 1;
      this._seekToMs(target.start, { play: true });
      this._emit();
      return target;
    }

    nextCue() {
      if (!this.enabled || this.isAdPlaying) return null;
      this._clearPauseBetweenTimer();
      const cues = this.timeline.cues;
      if (!cues || cues.length === 0) return null;

      const timeMs = this._getCurrentTimeMs();
      const active = this.timeline.cueAt(timeMs);
      let target = null;
      if (active) {
        const idx = cues.indexOf(active);
        target = idx >= 0 && idx + 1 < cues.length ? cues[idx + 1] : null;
      } else {
        target = this.timeline.nextCueAfter(timeMs);
      }
      if (!target) return null;

      this.pausedCueId = null;
      this._trackedCue = target;
      this.activeCueId = target.id;
      this.cycleCueId = target.id;
      this.cycleIteration = 1;
      this._seekToMs(target.start, { play: false });
      this._emit();
      return target;
    }

    /**
     * Evaluates playback progress on each frame/tick (or explicit `timeMs`).
     */
    onTick(timeMsOverride) {
      const timeMs = Number.isFinite(timeMsOverride) ? timeMsOverride : this._getCurrentTimeMs();

      if (!this.enabled || this.isAdPlaying || !this._video || this._video.ended) {
        const cue = this.timeline.cueAt(timeMs);
        this.activeCueId = cue ? cue.id : null;
        return this.getState();
      }

      const activeCue = this.timeline.cueAt(timeMs);
      const rate = this._getPlaybackRate();
      // Account for higher playback speeds (e.g. 2x) frame jitter near cue end.
      const endToleranceMs = Math.min(80, Math.max(20, Math.round(30 * rate)));

      if (this._trackedCue) {
        const prev = this._trackedCue;
        const reachedEnd =
          timeMs >= prev.end - endToleranceMs ||
          (activeCue && activeCue.id !== prev.id && timeMs >= prev.end - endToleranceMs);

        if (reachedEnd && !this._video.paused && this._pauseBetweenTimer === null) {
          // 1) Free loop mode
          if (this.loopCue) {
            this._seekToMs(prev.start, { play: true });
            this._emit();
            return this.getState();
          }

          // 2) Pro advanced repeat cycle (degrades cleanly when Pro expired/unavailable)
          const cycle = this.getEffectiveCycleConfig();
          if (cycle.active) {
            if (this.cycleCueId !== prev.id) {
              this.cycleCueId = prev.id;
              this.cycleIteration = 1;
            }
            if (this.cycleIteration < cycle.repeatCount) {
              this.cycleIteration += 1;
              if (cycle.pauseBetweenMs > 0) {
                this._pauseByLearning();
                this._seekToMs(prev.start, { play: false });
                this._pauseBetweenTimer = this.setTimeoutFn(() => {
                  this._pauseBetweenTimer = null;
                  if (this.enabled && !this.isAdPlaying && this._video && !this._video.ended) {
                    this.pauseOwner = PAUSE_OWNER.NONE;
                    Promise.resolve(this._video.play()).catch(() => {});
                    this._emit();
                  }
                }, cycle.pauseBetweenMs);
              } else {
                this._seekToMs(prev.start, { play: true });
              }
              this._emit();
              return this.getState();
            }

            // Completed final repeat of this cue
            if (!cycle.autoAdvance && this.pausedCueId !== prev.id) {
              this.pausedCueId = prev.id;
              this._pauseByLearning();
              this._emit();
              return this.getState();
            }
          }

          // 3) Free auto-pause at cue end — fires ONCE per cue
          if (this.pauseAtEnd && this.pausedCueId !== prev.id) {
            this.pausedCueId = prev.id;
            this._pauseByLearning();
            this._emit();
            return this.getState();
          }
        }
      }

      if (activeCue) {
        if (!this._trackedCue || this._trackedCue.id !== activeCue.id) {
          this._trackedCue = activeCue;
          this.activeCueId = activeCue.id;
          if (this.cycleCueId !== activeCue.id) {
            this.cycleCueId = activeCue.id;
            this.cycleIteration = 1;
          }
          if (this.pausedCueId && this.pausedCueId !== activeCue.id) {
            this.pausedCueId = null;
          }
          this._emit();
        }
      } else if (this.activeCueId !== null) {
        this.activeCueId = null;
        if (this._trackedCue && timeMs >= this._trackedCue.end) {
          this._trackedCue = null;
        }
        this._emit();
      }

      return this.getState();
    }

    destroy() {
      this._clearPauseBetweenTimer();
      this._detachVideo();
      if (this._doc && typeof this._doc.removeEventListener === "function") {
        this._doc.removeEventListener("keydown", this._onKeyDown);
      }
      this._listeners.clear();
      this._video = null;
    }
  }

  const api = {
    PRO_CACHE_TTL_MS,
    ALLOWED_REPEAT_COUNTS,
    MAX_PAUSE_BETWEEN_MS,
    PAUSE_OWNER,
    sanitizeProCycleConfig,
    LearningController,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.learning = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
