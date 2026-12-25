// Swipelate YouTube Extension — YouTube Shorts Player Adapter.
((root) => {
  "use strict";

  const DEFAULT_SHORTS_POSITION = { xPct: 42, yPct: 72 };
  const SHORTS_PATH_RE = /^\/shorts\/([A-Za-z0-9_-]{4,})(?:\/|$|\?)/;

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function isShortsPath(urlOrLoc) {
    try {
      const parsed =
        typeof urlOrLoc === "string"
          ? new URL(urlOrLoc, "https://www.youtube.com")
          : urlOrLoc && urlOrLoc.pathname !== undefined
            ? urlOrLoc
            : root.location;
      if (!parsed || typeof parsed.pathname !== "string") return false;
      return parsed.pathname === "/shorts" || parsed.pathname.startsWith("/shorts/");
    } catch {
      return false;
    }
  }

  function extractVideoIdFromUrl(urlString) {
    if (!urlString) return "";
    try {
      const parsed = new URL(String(urlString), "https://www.youtube.com");
      const m = parsed.pathname.match(SHORTS_PATH_RE);
      if (m && m[1]) return m[1];
      const v = parsed.searchParams.get("v");
      if (v && /^[A-Za-z0-9_-]{4,}$/.test(v)) return v;
    } catch {}
    return "";
  }

  function extractVideoIdFromRenderer(renderer) {
    if (!renderer || typeof renderer.getAttribute !== "function") return "";
    const attrId =
      renderer.getAttribute("video-id") ||
      (renderer.dataset && renderer.dataset.videoId) ||
      "";
    if (attrId && /^[A-Za-z0-9_-]{4,}$/.test(attrId)) return attrId;

    if (typeof renderer.querySelector === "function") {
      const link = renderer.querySelector('a[href*="/shorts/"], a[href*="watch?v="]');
      if (link && typeof link.getAttribute === "function") {
        const fromHref = extractVideoIdFromUrl(link.getAttribute("href"));
        if (fromHref) return fromHref;
      }
      const player = renderer.querySelector("#shorts-player, .html5-video-player");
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

  function isElementInViewport(el, win, minVisibleRatio) {
    if (!el || typeof el.getBoundingClientRect !== "function") return false;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    const viewW = (win && win.innerWidth) || 1280;
    const viewH = (win && win.innerHeight) || 720;
    const visibleW = Math.max(0, Math.min(rect.right, viewW) - Math.max(rect.left, 0));
    const visibleH = Math.max(0, Math.min(rect.bottom, viewH) - Math.max(rect.top, 0));
    const ratio = (visibleW * visibleH) / (rect.width * rect.height);
    return ratio >= (Number.isFinite(minVisibleRatio) ? minVisibleRatio : 0.45);
  }

  function isRendererActive(renderer, win, intersectionRatioMap) {
    if (!renderer) return false;
    if (typeof renderer.hasAttribute === "function" && renderer.hasAttribute("is-active")) {
      const val = renderer.getAttribute("is-active");
      if (val === "false") return false;
      // If bounding box is explicitly off-screen (e.g. non-zero height and out of viewport), reject.
      if (typeof renderer.getBoundingClientRect === "function") {
        const rect = renderer.getBoundingClientRect();
        if (rect.height > 0 && rect.width > 0 && !isElementInViewport(renderer, win, 0.25)) {
          return false;
        }
      }
      return true;
    }

    if (intersectionRatioMap && intersectionRatioMap.has(renderer)) {
      const ratio = intersectionRatioMap.get(renderer);
      if (ratio < 0.5) return false;
    }

    const video = typeof renderer.querySelector === "function" ? renderer.querySelector("video") : null;
    const isPlaying = Boolean(video && !video.paused && !video.ended);
    const inView = isElementInViewport(renderer, win, 0.5);
    return isPlaying && inView;
  }

  class ShortsAdapter {
    constructor(options) {
      const opts = options || {};
      this.doc = opts.document || root.document || null;
      this.win = opts.window || (this.doc && this.doc.defaultView) || root;
      this.captionLoader = opts.captionLoader || null;
      this.layoutApi = opts.layoutApi || (root.SwipelateExt && root.SwipelateExt.layout) || null;

      this.onCloseDictionary = typeof opts.onCloseDictionary === "function" ? opts.onCloseDictionary : null;
      this.onCloseTranscript = typeof opts.onCloseTranscript === "function" ? opts.onCloseTranscript : null;
      this.onStopLoop = typeof opts.onStopLoop === "function" ? opts.onStopLoop : null;
      this.onAbortLookup = typeof opts.onAbortLookup === "function" ? opts.onAbortLookup : null;

      this.activeVideoId = "";
      this.activeRenderer = null;
      this.activeController = null;
      this.position = { ...DEFAULT_SHORTS_POSITION };

      this._shortChangedListeners = new Set();
      this._cleanupListeners = new Set();
      this._intersectionRatios = new WeakMap();
      this._mutationObserver = null;
      this._intersectionObserver = null;
      this._disposed = false;
      this._observing = false;

      this._onEvaluate = () => this.evaluateActiveShort();
      this._onNavigateStart = () => {
        this._abortSession("navigate_start", this.activeVideoId);
        // Forget the Short, or returning to the same one would not start a new session.
        this.activeVideoId = "";
        this.activeRenderer = null;
      };
      this._onPlayCapture = (ev) => {
        const target = ev && ev.target;
        if (target && target.tagName === "VIDEO") {
          this.evaluateActiveShort();
        }
      };
    }

    isShortsPage() {
      const loc = (this.win && this.win.location) || root.location;
      if (isShortsPath(loc)) return true;
      // The DOM can keep an old active reel during navigation; trust the address when there is one.
      if (loc && typeof loc.pathname === "string" && loc.pathname) return false;
      if (this.doc && typeof this.doc.querySelector === "function") {
        return Boolean(this.doc.querySelector("ytd-reel-video-renderer[is-active]"));
      }
      return false;
    }

    findActiveRenderer() {
      if (!this.doc || typeof this.doc.querySelectorAll !== "function") return null;

      // Primary: explicit active Shorts renderer
      const activeMarked = this.doc.querySelectorAll("ytd-reel-video-renderer[is-active]");
      for (const el of activeMarked) {
        if (isRendererActive(el, this.win, this._intersectionRatios)) {
          return el;
        }
      }

      // Secondary: only inside /shorts/:id, check visible + playing <video> renderer
      if (!isShortsPath((this.win && this.win.location) || root.location)) {
        return null;
      }

      const renderers = this.doc.querySelectorAll("ytd-reel-video-renderer");
      for (const el of renderers) {
        if (isRendererActive(el, this.win, this._intersectionRatios)) {
          return el;
        }
      }

      // Fallback: standalone playing <video> on /shorts/:id when reel renderer wrapper isn't present
      if (renderers.length === 0) {
        const videos = this.doc.querySelectorAll("video");
        for (const video of videos) {
          if (!video.paused && !video.ended && isElementInViewport(video, this.win, 0.45)) {
            return video.closest ? video.closest("#shorts-player, .html5-video-player") || video.parentElement || video : video.parentElement || video;
          }
        }
      }

      return null;
    }

    extractVideoId(renderer) {
      const targetRenderer = renderer || this.findActiveRenderer();
      if (targetRenderer) {
        // Never treat an explicitly inactive preloaded renderer as active Short
        if (
          targetRenderer.tagName &&
          targetRenderer.tagName.toLowerCase() === "ytd-reel-video-renderer" &&
          !isRendererActive(targetRenderer, this.win, this._intersectionRatios)
        ) {
          return "";
        }
        const fromRenderer = extractVideoIdFromRenderer(targetRenderer);
        if (fromRenderer) return fromRenderer;
      }

      const loc = (this.win && this.win.location) || root.location;
      if (isShortsPath(loc)) {
        const fromUrl = extractVideoIdFromUrl(loc.href || loc.pathname);
        if (fromUrl) return fromUrl;
      }
      return "";
    }

    getActiveContext() {
      const renderer = this.findActiveRenderer();
      const videoId = this.extractVideoId(renderer);
      const video =
        renderer && typeof renderer.querySelector === "function"
          ? renderer.querySelector("video")
          : renderer && renderer.tagName === "VIDEO"
            ? renderer
            : null;
      const player =
        renderer && typeof renderer.querySelector === "function"
          ? renderer.querySelector("#shorts-player, .html5-video-player") || renderer
          : renderer;
      return {
        isShorts: this.isShortsPage(),
        videoId,
        renderer,
        video,
        player,
        safeBounds: this.getSafeBounds(renderer || player),
      };
    }

    /**
     * Computes vertical-safe bounds inside the Shorts viewport/container,
     * avoiding the right-side action buttons (`#actions`) and bottom metadata area.
     */
    getSafeBounds(rendererOrEl) {
      const el = rendererOrEl || this.activeRenderer || this.findActiveRenderer();
      const cRect =
        el && typeof el.getBoundingClientRect === "function"
          ? el.getBoundingClientRect()
          : { left: 0, top: 0, right: 405, bottom: 720, width: 405, height: 720 };

      const width = cRect.width > 0 ? cRect.width : (el && el.clientWidth) || 405;
      const height = cRect.height > 0 ? cRect.height : (el && el.clientHeight) || 720;

      let rightInset = Math.round(Math.max(68, width * 0.17));
      let bottomInset = Math.round(Math.max(108, height * 0.22));
      const topInset = Math.round(Math.max(44, height * 0.08));
      const leftInset = 12;

      if (el && typeof el.querySelector === "function") {
        const actionsEl = el.querySelector(
          "#actions, ytd-reel-player-overlay-renderer #actions, .action-container"
        );
        if (actionsEl && typeof actionsEl.getBoundingClientRect === "function") {
          const aRect = actionsEl.getBoundingClientRect();
          if (aRect.width > 0 && aRect.height > 0 && cRect.right > 0) {
            const measuredRight = cRect.right - aRect.left + 8;
            if (measuredRight > 0 && measuredRight < width * 0.45) {
              rightInset = Math.max(rightInset, Math.round(measuredRight));
            }
          }
        }

        const metaEl = el.querySelector(
          "#overlay, ytd-reel-player-header-renderer, .metadata-container, #reel-player-header-container"
        );
        if (metaEl && typeof metaEl.getBoundingClientRect === "function") {
          const mRect = metaEl.getBoundingClientRect();
          if (mRect.width > 0 && mRect.height > 0 && cRect.bottom > 0) {
            const measuredBottom = cRect.bottom - mRect.top + 8;
            if (measuredBottom > 0 && measuredBottom < height * 0.5) {
              bottomInset = Math.max(bottomInset, Math.round(measuredBottom));
            }
          }
        }
      }

      const safeWidth = Math.max(120, width - leftInset - rightInset);
      const safeHeight = Math.max(120, height - topInset - bottomInset);

      const xMinPct = round2((leftInset / width) * 100);
      const xMaxPct = round2(((width - rightInset) / width) * 100);
      const yMinPct = round2((topInset / height) * 100);
      const yMaxPct = round2(((height - bottomInset) / height) * 100);

      return {
        containerWidth: width,
        containerHeight: height,
        left: leftInset,
        top: topInset,
        right: rightInset,
        bottom: bottomInset,
        safeWidth,
        safeHeight,
        xMinPct,
        xMaxPct,
        yMinPct,
        yMaxPct,
        defaultPosition: {
          xPct: round2(clamp(DEFAULT_SHORTS_POSITION.xPct, xMinPct, xMaxPct)),
          yPct: round2(clamp(DEFAULT_SHORTS_POSITION.yPct, yMinPct, yMaxPct)),
        },
      };
    }

    getPosition(layout) {
      const bounds = this.getSafeBounds();
      const raw =
        layout && this.layoutApi
          ? this.layoutApi.getPosition(layout, "shorts")
          : this.position;
      return {
        xPct: round2(clamp(raw.xPct, bounds.xMinPct, bounds.xMaxPct)),
        yPct: round2(clamp(raw.yPct, bounds.yMinPct, bounds.yMaxPct)),
      };
    }

    setPosition(coords, layout) {
      const bounds = this.getSafeBounds();
      const next = {
        xPct: round2(clamp(coords && coords.xPct, bounds.xMinPct, bounds.xMaxPct)),
        yPct: round2(clamp(coords && coords.yPct, bounds.yMinPct, bounds.yMaxPct)),
      };
      this.position = next;
      if (layout && this.layoutApi) {
        return {
          position: next,
          layout: this.layoutApi.setPosition(layout, "shorts", next),
        };
      }
      return { position: next, layout: null };
    }

    resetPosition(layout) {
      const bounds = this.getSafeBounds();
      this.position = { ...bounds.defaultPosition };
      if (layout && this.layoutApi) {
        return {
          position: { ...this.position },
          layout: this.layoutApi.resetPosition(layout, "shorts"),
        };
      }
      return { position: { ...this.position }, layout: null };
    }

    /**
     * Ensures timedtext requests from preloaded inactive Shorts are ignored.
     */
    shouldHandleTimedtext(urlString, sourceRenderer) {
      if (!this.isShortsPage()) return false;
      if (sourceRenderer && !isRendererActive(sourceRenderer, this.win, this._intersectionRatios)) {
        return false;
      }
      const activeId = this.activeVideoId || this.extractVideoId();
      if (!activeId) return false;
      if (urlString) {
        const urlVideoId = extractVideoIdFromUrl(urlString);
        if (urlVideoId && urlVideoId !== activeId) {
          return false;
        }
      }
      return true;
    }

    onShortChanged(callback) {
      if (typeof callback !== "function") return () => {};
      this._shortChangedListeners.add(callback);
      return () => this._shortChangedListeners.delete(callback);
    }

    onCleanup(callback) {
      if (typeof callback !== "function") return () => {};
      this._cleanupListeners.add(callback);
      return () => this._cleanupListeners.delete(callback);
    }

    _abortSession(reason, prevVideoId) {
      if (this.activeController) {
        try {
          this.activeController.abort();
        } catch {}
        this.activeController = null;
      }
      if (this.captionLoader) {
        try {
          if (typeof this.captionLoader.cancelAll === "function") {
            this.captionLoader.cancelAll();
          }
        } catch {}
      }
      if (this.onAbortLookup) {
        try {
          this.onAbortLookup(prevVideoId, reason);
        } catch {}
      }
      if (this.onCloseDictionary) {
        try {
          this.onCloseDictionary(prevVideoId, reason);
        } catch {}
      }
      if (this.onCloseTranscript) {
        try {
          this.onCloseTranscript(prevVideoId, reason);
        } catch {}
      }
      if (this.onStopLoop) {
        try {
          this.onStopLoop(prevVideoId, reason);
        } catch {}
      }
      for (const fn of this._cleanupListeners) {
        try {
          fn({ reason, prevVideoId });
        } catch {}
      }
    }

    evaluateActiveShort() {
      if (this._disposed) return null;
      const ctx = this.getActiveContext();

      // If no active Short or renderer is only preloaded/inactive, do not trigger anything.
      if (!ctx.isShorts || !ctx.videoId || (ctx.renderer && ctx.renderer.tagName && ctx.renderer.tagName.toLowerCase() === "ytd-reel-video-renderer" && !isRendererActive(ctx.renderer, this.win, this._intersectionRatios))) {
        if (this.activeVideoId) {
          const prev = this.activeVideoId;
          this.activeVideoId = "";
          this.activeRenderer = null;
          this._abortSession("left_shorts", prev);
        }
        return null;
      }

      if (ctx.videoId === this.activeVideoId && ctx.renderer === this.activeRenderer) {
        return ctx;
      }

      const prevVideoId = this.activeVideoId;
      if (prevVideoId || this.activeController) {
        this._abortSession("short_changed", prevVideoId);
      }

      this.activeVideoId = ctx.videoId;
      this.activeRenderer = ctx.renderer;
      this.activeController = typeof AbortController !== "undefined" ? new AbortController() : null;

      if (this.captionLoader && typeof this.captionLoader.navigate === "function") {
        try {
          this.captionLoader.navigate(ctx.videoId);
        } catch {}
      }

      const payload = {
        ...ctx,
        prevVideoId,
        signal: this.activeController ? this.activeController.signal : null,
      };

      for (const fn of this._shortChangedListeners) {
        try {
          fn(payload);
        } catch {}
      }

      return payload;
    }

    _observeRenderers() {
      if (!this._intersectionObserver || !this.doc || typeof this.doc.querySelectorAll !== "function") return;
      const renderers = this.doc.querySelectorAll("ytd-reel-video-renderer");
      for (const el of renderers) {
        this._intersectionObserver.observe(el);
      }
    }

    observe() {
      if (this._disposed || this._observing) return;
      this._observing = true;

      if (this.doc && typeof this.doc.addEventListener === "function") {
        this.doc.addEventListener("yt-navigate-start", this._onNavigateStart);
        this.doc.addEventListener("yt-navigate-finish", this._onEvaluate);
        this.doc.addEventListener("play", this._onPlayCapture, true);
      }
      if (this.win && typeof this.win.addEventListener === "function") {
        this.win.addEventListener("popstate", this._onEvaluate);
        this.win.addEventListener("scroll", this._onEvaluate, true);
      }

      if (typeof IntersectionObserver !== "undefined") {
        this._intersectionObserver = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              this._intersectionRatios.set(entry.target, entry.isIntersecting ? entry.intersectionRatio : 0);
            }
            this.evaluateActiveShort();
          },
          { threshold: [0, 0.25, 0.5, 0.75] }
        );
        this._observeRenderers();
      }

      if (typeof MutationObserver !== "undefined" && this.doc && this.doc.body) {
        this._mutationObserver = new MutationObserver((mutations) => {
          let relevant = false;
          for (const m of mutations) {
            if (m.type === "attributes" && m.attributeName === "is-active") {
              relevant = true;
              break;
            }
            if (m.type === "childList" && (m.addedNodes.length > 0 || m.removedNodes.length > 0)) {
              relevant = true;
              break;
            }
          }
          if (relevant) {
            this._observeRenderers();
            this.evaluateActiveShort();
          }
        });
        this._mutationObserver.observe(this.doc.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["is-active"],
        });
      }

      this.evaluateActiveShort();
    }

    dispose() {
      if (this._disposed) return;
      this._disposed = true;
      this._observing = false;

      if (this.activeVideoId || this.activeController) {
        this._abortSession("dispose", this.activeVideoId);
      }
      this.activeVideoId = "";
      this.activeRenderer = null;

      if (this._mutationObserver) {
        this._mutationObserver.disconnect();
        this._mutationObserver = null;
      }
      if (this._intersectionObserver) {
        this._intersectionObserver.disconnect();
        this._intersectionObserver = null;
      }
      if (this.doc && typeof this.doc.removeEventListener === "function") {
        this.doc.removeEventListener("yt-navigate-start", this._onNavigateStart);
        this.doc.removeEventListener("yt-navigate-finish", this._onEvaluate);
        this.doc.removeEventListener("play", this._onPlayCapture, true);
      }
      if (this.win && typeof this.win.removeEventListener === "function") {
        this.win.removeEventListener("popstate", this._onEvaluate);
        this.win.removeEventListener("scroll", this._onEvaluate, true);
      }

      this._shortChangedListeners.clear();
      this._cleanupListeners.clear();
    }
  }

  const api = {
    DEFAULT_SHORTS_POSITION,
    isShortsPath,
    extractVideoIdFromUrl,
    extractVideoIdFromRenderer,
    isRendererActive,
    ShortsAdapter,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.shorts = api;
  root.SwipelateExt.players = root.SwipelateExt.players || {};
  root.SwipelateExt.players.shorts = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
