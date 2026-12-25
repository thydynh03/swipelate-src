// Swipelate YouTube Extension — Unified Player & Embed Adapter (/watch, /shorts, /embed, youtube-nocookie).
((root) => {
  "use strict";

  const ALLOWED_TIMEDTEXT_ORIGINS = new Set([
    "https://www.youtube.com",
    "https://www.youtube-nocookie.com",
  ]);

  const PLAYER_KINDS = {
    WATCH: "watch",
    SHORTS: "shorts",
    EMBED: "embed",
    UNKNOWN: "unknown",
  };

  const COMPACT_WIDTH_THRESHOLD = 420;
  const COMPACT_HEIGHT_THRESHOLD = 260;

  let frameCounter = 0;

  function generateFrameId() {
    frameCounter += 1;
    try {
      if (root.crypto && typeof root.crypto.randomUUID === "function") {
        return `sw-frame-${root.crypto.randomUUID()}`;
      }
    } catch {}
    return `sw-frame-${Date.now().toString(36)}-${frameCounter}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function safeParseUrl(urlString, baseOrigin) {
    if (!urlString && urlString !== "") return null;
    try {
      const origin = baseOrigin || (root.location && root.location.origin) || "https://www.youtube.com";
      return urlString instanceof URL ? new URL(urlString.href) : new URL(String(urlString), origin);
    } catch {
      return null;
    }
  }

  /**
   * Strict origin allowlist for timedtext requests:
   * ONLY https://www.youtube.com and https://www.youtube-nocookie.com are permitted.
   */
  function isAllowedTimedtextUrl(urlString, baseOrigin) {
    if (!urlString) return false;
    const parsed = safeParseUrl(urlString, baseOrigin);
    if (!parsed) return false;
    if (parsed.protocol !== "https:") return false;
    if (!ALLOWED_TIMEDTEXT_ORIGINS.has(parsed.origin)) return false;
    if (parsed.pathname !== "/api/timedtext") return false;
    return true;
  }

  function detectPlayerKind(urlString, baseOrigin) {
    const parsed = safeParseUrl(urlString || (root.location && root.location.href), baseOrigin);
    if (!parsed) return PLAYER_KINDS.UNKNOWN;
    if (!ALLOWED_TIMEDTEXT_ORIGINS.has(parsed.origin)) return PLAYER_KINDS.UNKNOWN;

    const path = parsed.pathname || "";
    if (path.startsWith("/embed/")) return PLAYER_KINDS.EMBED;
    if (path === "/shorts" || path.startsWith("/shorts/")) return PLAYER_KINDS.SHORTS;
    if (path === "/watch" || path.startsWith("/live/")) return PLAYER_KINDS.WATCH;
    return PLAYER_KINDS.UNKNOWN;
  }

  function extractVideoId(urlString, doc, baseOrigin) {
    const parsed = safeParseUrl(urlString || (root.location && root.location.href), baseOrigin);
    if (parsed) {
      const v = parsed.searchParams.get("v");
      if (v && /^[A-Za-z0-9_-]{4,}$/.test(v)) return v;

      const embedMatch = parsed.pathname.match(/^\/embed\/([A-Za-z0-9_-]{4,})(?:\/|$)/);
      if (embedMatch && embedMatch[1]) return embedMatch[1];

      const shortsMatch = parsed.pathname.match(/^\/shorts\/([A-Za-z0-9_-]{4,})(?:\/|$)/);
      if (shortsMatch && shortsMatch[1]) return shortsMatch[1];

      const liveMatch = parsed.pathname.match(/^\/live\/([A-Za-z0-9_-]{4,})(?:\/|$)/);
      if (liveMatch && liveMatch[1]) return liveMatch[1];
    }

    if (doc && typeof doc.querySelector === "function") {
      const shortsAdapterApi = root.SwipelateExt && root.SwipelateExt.shorts;
      if (shortsAdapterApi && typeof shortsAdapterApi.extractVideoIdFromRenderer === "function") {
        const activeReel = doc.querySelector("ytd-reel-video-renderer[is-active]");
        if (activeReel) {
          const reelId = shortsAdapterApi.extractVideoIdFromRenderer(activeReel);
          if (reelId) return reelId;
        }
      }
      const player = doc.querySelector("#movie_player, .html5-video-player");
      if (player && typeof player.getVideoData === "function") {
        try {
          const data = player.getVideoData();
          if (data && typeof data.video_id === "string" && data.video_id) {
            return data.video_id;
          }
        } catch {}
      }
    }

    return "";
  }

  function buildWatchUrl(videoId) {
    if (videoId && /^[A-Za-z0-9_-]{4,}$/.test(videoId)) {
      return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    }
    return "https://www.youtube.com";
  }

  function isCompactDimensions(width, height) {
    return (
      (Number.isFinite(width) && width > 0 && width < COMPACT_WIDTH_THRESHOLD) ||
      (Number.isFinite(height) && height > 0 && height < COMPACT_HEIGHT_THRESHOLD)
    );
  }

  class PlayerAdapter {
    constructor(options) {
      const opts = options || {};
      this.doc = opts.document || root.document || null;
      this.win = opts.window || (this.doc && this.doc.defaultView) || root;
      this.frameId = typeof opts.frameId === "string" && opts.frameId.trim() ? opts.frameId.trim() : generateFrameId();

      this.playerEl = opts.playerEl || null;
      this.overlayEl = opts.overlayEl || null;
      this.controlsEl = opts.controlsEl || null;

      this._originalOverlayParent = null;
      this._originalOverlayNextSibling = null;
      this._originalControlsParent = null;
      this._originalControlsNextSibling = null;
      this._isFullscreenAnchored = false;

      this._scopedState = new Map();
      this._resizeListeners = new Set();
      this._fullscreenListeners = new Set();
      this._resizeObserver = null;
      this._lastSize = { width: 0, height: 0, isCompact: false };
      this._disposed = false;

      this._onFullscreenChange = () => this._handleFullscreenChange();
      this._onWindowResize = () => this.measureAndApplyCompact();

      this._initObservers();
    }

    _getLocationHref() {
      try {
        return (this.win && this.win.location && this.win.location.href) || "";
      } catch {
        return "";
      }
    }

    _getLocationOrigin() {
      try {
        return (this.win && this.win.location && this.win.location.origin) || "";
      } catch {
        return "";
      }
    }

    getPlayerKind() {
      return detectPlayerKind(this._getLocationHref(), this._getLocationOrigin());
    }

    getPlayerType() {
      return this.getPlayerKind() === PLAYER_KINDS.SHORTS ? "shorts" : "standard";
    }

    getVideoId() {
      return extractVideoId(this._getLocationHref(), this.doc, this._getLocationOrigin());
    }

    findPlayerElement() {
      if (this.playerEl && this.playerEl.isConnected !== false) return this.playerEl;
      if (!this.doc || typeof this.doc.querySelector !== "function") return null;

      const kind = this.getPlayerKind();
      if (kind === PLAYER_KINDS.SHORTS) {
        const activeReel = this.doc.querySelector("ytd-reel-video-renderer[is-active]");
        if (activeReel) {
          return activeReel.querySelector("#shorts-player, .html5-video-player") || activeReel;
        }
      }

      return this.doc.querySelector("#movie_player, .html5-video-player");
    }

    isAllowedTimedtextUrl(urlString) {
      return isAllowedTimedtextUrl(urlString, this._getLocationOrigin() || "https://www.youtube.com");
    }

    /**
     * Returns an isolated per-frame + per-video context so two embeds on the
     * same host page never share cues, temporary state, or configs.
     */
    getFrameContext() {
      const href = this._getLocationHref();
      const origin = this._getLocationOrigin();
      const playerKind = detectPlayerKind(href, origin);
      const videoId = this.getVideoId();
      const isEmbed = playerKind === PLAYER_KINDS.EMBED;
      const isNoCookie = origin === "https://www.youtube-nocookie.com";
      const scopeKey = `${this.frameId}:${videoId || "none"}`;

      return {
        frameId: this.frameId,
        videoId,
        playerKind,
        playerType: playerKind === PLAYER_KINDS.SHORTS ? "shorts" : "standard",
        origin,
        isEmbed,
        isNoCookie,
        scopeKey,
      };
    }

    setScopedState(key, value) {
      const { scopeKey } = this.getFrameContext();
      this._scopedState.set(`${scopeKey}:${key}`, value);
    }

    getScopedState(key) {
      const { scopeKey } = this.getFrameContext();
      return this._scopedState.get(`${scopeKey}:${key}`);
    }

    clearScopedState(videoIdOverride) {
      const prefix =
        videoIdOverride !== undefined
          ? `${this.frameId}:${videoIdOverride}:`
          : `${this.frameId}:`;
      for (const k of Array.from(this._scopedState.keys())) {
        if (k.startsWith(prefix)) {
          this._scopedState.delete(k);
        }
      }
    }

    /**
     * Checks whether the current frame or target iframe is accessible (not
     * blocked by cross-origin restrictions, opaque sandbox origin, or player error).
     */
    canAccessFrame(target) {
      // Case 1: Caller passes an iframe element from a host page to inspect
      if (target && target.tagName && String(target.tagName).toUpperCase() === "IFRAME") {
        const sandbox = typeof target.getAttribute === "function" ? target.getAttribute("sandbox") : null;
        if (typeof sandbox === "string" && sandbox.trim()) {
          const tokens = new Set(sandbox.trim().split(/\s+/));
          if (!tokens.has("allow-scripts") || !tokens.has("allow-same-origin")) {
            return false;
          }
        }
        try {
          const cWin = target.contentWindow;
          const cDoc = target.contentDocument;
          if (!cWin || !cDoc) return false;
          // Reading location.origin / documentElement throws SecurityError if cross-origin
          void cWin.location.href;
          void cDoc.documentElement;
          return true;
        } catch {
          return false;
        }
      }

      // Case 2: Inspecting current execution frame
      try {
        const origin = this._getLocationOrigin();
        if (!origin || origin === "null") return false;
        if (!this.doc || !this.doc.documentElement) return false;
        if (typeof this.doc.querySelector === "function") {
          const errorScreen = this.doc.querySelector(".ytp-error, #error-screen:not([hidden])");
          if (errorScreen) return false;
        }
        return true;
      } catch {
        return false;
      }
    }

    getFallbackInfo(target, locale) {
      let videoId = this.getVideoId();
      if (!videoId && target && typeof target.getAttribute === "function") {
        videoId = extractVideoId(target.getAttribute("src"), null);
      }
      const accessible = this.canAccessFrame(target);
      let reason = null;
      if (!accessible) {
        if (target && target.tagName && String(target.tagName).toUpperCase() === "IFRAME") {
          reason = "cross_origin_or_sandboxed_iframe";
        } else if (this._getLocationOrigin() === "null" || !this._getLocationOrigin()) {
          reason = "sandboxed_opaque_origin";
        } else if (this.doc && typeof this.doc.querySelector === "function" && this.doc.querySelector(".ytp-error, #error-screen:not([hidden])")) {
          reason = "embed_playback_restricted";
        } else {
          reason = "frame_inaccessible";
        }
      }

      const watchUrl = buildWatchUrl(videoId);
      const isVi = String(locale || "").toLowerCase().startsWith("vi");
      const label = isVi ? "Mở trên YouTube" : "Open on YouTube";
      const message = accessible
        ? ""
        : isVi
          ? "Trình phát nhúng bị hạn chế quyền truy cập. Bạn có thể mở video trực tiếp trên YouTube để dùng phụ đề Swipelate."
          : "This embedded player is restricted. Open the video directly on YouTube to use Swipelate subtitles.";

      return {
        accessible,
        blocked: !accessible,
        reason,
        videoId,
        watchUrl,
        label,
        message,
      };
    }

    renderFallbackBanner(containerEl, target, locale) {
      if (!containerEl || !containerEl.ownerDocument) return null;
      const doc = containerEl.ownerDocument;
      const info = this.getFallbackInfo(target, locale);
      if (info.accessible) return null;

      let banner = containerEl.querySelector(".sw-embed-fallback");
      if (!banner) {
        banner = doc.createElement("div");
        banner.className = "sw-embed-fallback";
        banner.setAttribute("role", "status");
        const textSpan = doc.createElement("span");
        textSpan.className = "sw-embed-fallback-msg";
        const link = doc.createElement("a");
        link.className = "sw-embed-fallback-link";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        banner.appendChild(textSpan);
        banner.appendChild(link);
        containerEl.appendChild(banner);
      }

      const textSpan = banner.querySelector(".sw-embed-fallback-msg");
      const link = banner.querySelector(".sw-embed-fallback-link");
      if (textSpan) textSpan.textContent = info.message;
      if (link) {
        link.href = info.watchUrl;
        link.textContent = info.label;
      }
      return banner;
    }

    attachOverlay(overlayEl, playerEl, controlsEl) {
      // While fullscreen, the current parents are the fullscreen element, not the ones to restore.
      const keepOverlayParent = this._isFullscreenAnchored && overlayEl && overlayEl === this.overlayEl;
      const keepControlsParent = this._isFullscreenAnchored && controlsEl && controlsEl === this.controlsEl;
      this.overlayEl = overlayEl || null;
      this.playerEl = playerEl || this.findPlayerElement();
      this.controlsEl = controlsEl || null;

      if (!keepOverlayParent && this.overlayEl && this.overlayEl.parentNode) {
        this._originalOverlayParent = this.overlayEl.parentNode;
        this._originalOverlayNextSibling = this.overlayEl.nextSibling;
      }
      if (!keepControlsParent && this.controlsEl && this.controlsEl.parentNode) {
        this._originalControlsParent = this.controlsEl.parentNode;
        this._originalControlsNextSibling = this.controlsEl.nextSibling;
      }

      this._observeResizeTarget();
      this.measureAndApplyCompact();
      this._handleFullscreenChange();
    }

    _getFullscreenElement() {
      if (!this.doc) return null;
      return this.doc.fullscreenElement || this.doc.webkitFullscreenElement || null;
    }

    _handleFullscreenChange() {
      if (this._disposed) return;
      const fsEl = this._getFullscreenElement();
      const player = this.findPlayerElement();
      const activeEl = this.doc && this.doc.activeElement;
      const shouldRestoreFocus =
        activeEl &&
        activeEl !== this.doc.body &&
        ((this.overlayEl && this.overlayEl.contains(activeEl)) ||
          (this.controlsEl && this.controlsEl.contains(activeEl)));

      if (fsEl) {
        if (this.overlayEl && !fsEl.contains(this.overlayEl)) {
          if (!this._originalOverlayParent && this.overlayEl.parentNode) {
            this._originalOverlayParent = this.overlayEl.parentNode;
            this._originalOverlayNextSibling = this.overlayEl.nextSibling;
          }
          fsEl.appendChild(this.overlayEl);
        }
        if (this.controlsEl && !fsEl.contains(this.controlsEl)) {
          if (!this._originalControlsParent && this.controlsEl.parentNode) {
            this._originalControlsParent = this.controlsEl.parentNode;
            this._originalControlsNextSibling = this.controlsEl.nextSibling;
          }
          fsEl.appendChild(this.controlsEl);
        }
        this._isFullscreenAnchored = true;
      } else if (this._isFullscreenAnchored) {
        const restoreParent = this._originalOverlayParent || player;
        if (this.overlayEl && restoreParent && this.overlayEl.parentNode !== restoreParent) {
          if (this._originalOverlayNextSibling && this._originalOverlayNextSibling.parentNode === restoreParent) {
            restoreParent.insertBefore(this.overlayEl, this._originalOverlayNextSibling);
          } else {
            restoreParent.appendChild(this.overlayEl);
          }
        }
        if (this.controlsEl && this._originalControlsParent && this.controlsEl.parentNode !== this._originalControlsParent) {
          if (this._originalControlsNextSibling && this._originalControlsNextSibling.parentNode === this._originalControlsParent) {
            this._originalControlsParent.insertBefore(this.controlsEl, this._originalControlsNextSibling);
          } else {
            this._originalControlsParent.appendChild(this.controlsEl);
          }
        }
        this._isFullscreenAnchored = false;
      }

      if (shouldRestoreFocus && activeEl.isConnected && typeof activeEl.focus === "function") {
        try {
          activeEl.focus({ preventScroll: true });
        } catch {
          try {
            activeEl.focus();
          } catch {}
        }
      }

      this.measureAndApplyCompact();

      const mountTarget = fsEl || player || null;
      for (const fn of this._fullscreenListeners) {
        try {
          fn(Boolean(fsEl), mountTarget);
        } catch {}
      }
    }

    measureAndApplyCompact(explicitRect) {
      const target = this._getFullscreenElement() || this.findPlayerElement() || (this.doc && this.doc.documentElement);
      let width = 0;
      let height = 0;

      if (explicitRect && Number.isFinite(explicitRect.width) && Number.isFinite(explicitRect.height)) {
        width = explicitRect.width;
        height = explicitRect.height;
      } else if (target) {
        const rect = typeof target.getBoundingClientRect === "function" ? target.getBoundingClientRect() : null;
        width = (rect && rect.width > 0 ? rect.width : target.clientWidth) || (this.win && this.win.innerWidth) || 0;
        height = (rect && rect.height > 0 ? rect.height : target.clientHeight) || (this.win && this.win.innerHeight) || 0;
      }

      const isCompact = isCompactDimensions(width, height);
      this._lastSize = { width, height, isCompact };

      if (this.overlayEl) {
        if (this.overlayEl.classList) {
          this.overlayEl.classList.toggle("sw-compact", isCompact);
        }
        if (typeof this.overlayEl.setAttribute === "function") {
          this.overlayEl.setAttribute("data-sw-compact", String(isCompact));
        }
      }

      for (const fn of this._resizeListeners) {
        try {
          fn({ ...this._lastSize });
        } catch {}
      }

      return { ...this._lastSize };
    }

    getSizeInfo() {
      return { ...this._lastSize };
    }

    onResize(callback) {
      if (typeof callback !== "function") return () => {};
      this._resizeListeners.add(callback);
      return () => this._resizeListeners.delete(callback);
    }

    onFullscreenChange(callback) {
      if (typeof callback !== "function") return () => {};
      this._fullscreenListeners.add(callback);
      return () => this._fullscreenListeners.delete(callback);
    }

    _observeResizeTarget() {
      if (this._resizeObserver) {
        this._resizeObserver.disconnect();
      }
      const ResizeObs = (this.win && this.win.ResizeObserver) || root.ResizeObserver;
      const target = this.findPlayerElement() || (this.doc && this.doc.documentElement);
      if (typeof ResizeObs === "function" && target) {
        this._resizeObserver = new ResizeObs((entries) => {
          const entry = entries && entries[0];
          const rect = entry && entry.contentRect;
          this.measureAndApplyCompact(rect);
        });
        try {
          this._resizeObserver.observe(target);
        } catch {}
      }
    }

    _initObservers() {
      if (this.doc && typeof this.doc.addEventListener === "function") {
        this.doc.addEventListener("fullscreenchange", this._onFullscreenChange);
        this.doc.addEventListener("webkitfullscreenchange", this._onFullscreenChange);
      }
      if (this.win && typeof this.win.addEventListener === "function") {
        this.win.addEventListener("resize", this._onWindowResize);
      }
      this._observeResizeTarget();
    }

    dispose() {
      if (this._disposed) return;
      this._disposed = true;

      if (this._resizeObserver) {
        this._resizeObserver.disconnect();
        this._resizeObserver = null;
      }
      if (this.doc && typeof this.doc.removeEventListener === "function") {
        this.doc.removeEventListener("fullscreenchange", this._onFullscreenChange);
        this.doc.removeEventListener("webkitfullscreenchange", this._onFullscreenChange);
      }
      if (this.win && typeof this.win.removeEventListener === "function") {
        this.win.removeEventListener("resize", this._onWindowResize);
      }

      this._resizeListeners.clear();
      this._fullscreenListeners.clear();
      this._scopedState.clear();
    }
  }

  // Frozen: page scripts share this world and must not swap the validator or widen the allowlist.
  const api = Object.freeze({
    ALLOWED_TIMEDTEXT_ORIGINS: Object.freeze([...ALLOWED_TIMEDTEXT_ORIGINS]),
    PLAYER_KINDS,
    COMPACT_WIDTH_THRESHOLD,
    COMPACT_HEIGHT_THRESHOLD,
    isAllowedTimedtextUrl,
    detectPlayerKind,
    extractVideoId,
    buildWatchUrl,
    isCompactDimensions,
    PlayerAdapter,
  });

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.embed = api;
  root.SwipelateExt.players = root.SwipelateExt.players || {};
  root.SwipelateExt.players.embed = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
