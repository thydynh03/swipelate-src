// Swipelate for YouTube — MAIN World Read-Only Timedtext Interceptor & Player Timeline Reader.
// Strictly read-only: NEVER writes chrome.storage or localStorage and NEVER emits config-save commands.
((root) => {
  "use strict";

  const captionsMod = (root.SwipelateExt && root.SwipelateExt.captions) || null;
  const timelineMod = (root.SwipelateExt && root.SwipelateExt.timeline) || null;
  const shortsMod = (root.SwipelateExt && root.SwipelateExt.shorts) || null;
  const embedMod = (root.SwipelateExt && root.SwipelateExt.embed) || null;

  const SWIPELATE_MARK = (captionsMod && captionsMod.SWIPELATE_MARK) || "qt_translated";
  const STATUS = (captionsMod && captionsMod.STATUS) || {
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

  const ALLOWED_ORIGINS = new Set([
    "https://www.youtube.com",
    "https://www.youtube-nocookie.com",
  ]);

  const nativeFetch = typeof root.fetch === "function" ? root.fetch.bind(root) : null;
  const nativeXhrOpen =
    typeof root.XMLHttpRequest !== "undefined" &&
    root.XMLHttpRequest.prototype &&
    typeof root.XMLHttpRequest.prototype.open === "function"
      ? root.XMLHttpRequest.prototype.open
      : null;

  // --- Safe fallbacks if loaded standalone ---
  function fallbackNormalizeLang(code) {
    if (typeof code !== "string") return "";
    const parts = code.trim().replace(/_/g, "-").split("-").filter(Boolean);
    if (!parts.length) return "";
    const primary = parts[0].toLowerCase();
    if (primary === "zh") {
      for (let i = 1; i < parts.length; i++) {
        const sub = parts[i].toLowerCase();
        if (sub === "hans" || sub === "cn" || sub === "sg") return "zh-Hans";
        if (sub === "hant" || sub === "tw" || sub === "hk" || sub === "mo") return "zh-Hant";
      }
      return "zh";
    }
    return parts
      .map((p, idx) =>
        idx === 0
          ? p.toLowerCase()
          : /^[a-zA-Z]{4}$/.test(p)
            ? p[0].toUpperCase() + p.slice(1).toLowerCase()
            : /^[a-zA-Z]{2}$/.test(p)
              ? p.toUpperCase()
              : p.toLowerCase()
      )
      .join("-");
  }

  const normalizeLang = (captionsMod && captionsMod.normalizeLang) || fallbackNormalizeLang;
  const buildTrackKey =
    (captionsMod && captionsMod.buildTrackKey) ||
    ((info) => {
      const o = info || {};
      return `lang=${normalizeLang(o.lang || o.languageCode || "")}|kind=${o.kind || "manual"}|name=${o.name || ""}|tlang=${normalizeLang(o.tlang || "")}`;
    });
  const selectBestTrack =
    (captionsMod && captionsMod.selectBestTrack) ||
    ((tracks) => (Array.isArray(tracks) && tracks[0] ? tracks[0] : null));
  const parseJson3Cues =
    (captionsMod && captionsMod.parseJson3Cues) ||
    ((data, meta) => {
      const events = data && Array.isArray(data.events) ? data.events : [];
      return events
        .filter((ev) => ev && Array.isArray(ev.segs) && Number(ev.dDurationMs) > 0)
        .map((ev, i) => ({
          id: `${(meta && meta.videoId) || ""}:${i}:${ev.tStartMs}`,
          start: Number(ev.tStartMs),
          end: Number(ev.tStartMs) + Number(ev.dDurationMs),
          text: ev.segs.map((s) => (s && s.utf8) || "").join("").replace(/\s+/g, " ").trim(),
        }))
        .filter((c) => c.text);
    });

  function isAllowedTimedtextUrl(rawUrl) {
    if (!rawUrl) return false;
    try {
      const origin = (root.location && root.location.origin) || "https://www.youtube.com";
      const parsed = rawUrl instanceof URL ? new URL(rawUrl.href) : new URL(String(rawUrl), origin);
      if (parsed.searchParams.has(SWIPELATE_MARK)) return false;
      if (embedMod && typeof embedMod.isAllowedTimedtextUrl === "function") {
        return embedMod.isAllowedTimedtextUrl(parsed.href, origin);
      }
      return (
        parsed.protocol === "https:" &&
        ALLOWED_ORIGINS.has(parsed.origin) &&
        parsed.pathname === "/api/timedtext"
      );
    } catch {
      return false;
    }
  }

  function sanitizeIncomingConfig(raw) {
    const cfg = raw && typeof raw === "object" ? raw : {};
    const target =
      typeof cfg.target === "string" && /^[a-zA-Z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(cfg.target.trim())
        ? normalizeLang(cfg.target.trim()) || "vi"
        : "vi";
    const needOriginal =
      cfg.needOriginal !== undefined
        ? Boolean(cfg.needOriginal)
        : cfg.showOriginal !== undefined
          ? Boolean(cfg.showOriginal)
          : Boolean(cfg.bilingual);
    return {
      enabled: cfg.enabled !== false,
      target,
      bilingual: Boolean(cfg.bilingual) || needOriginal,
      sourceLang: typeof cfg.sourceLang === "string" && cfg.sourceLang.trim() ? cfg.sourceLang.trim() : "auto",
    };
  }

  // --- Adapters & Core State ---
  const playerAdapter =
    embedMod && embedMod.PlayerAdapter
      ? new embedMod.PlayerAdapter({ document: root.document, window: root })
      : null;

  const frameId = playerAdapter
    ? playerAdapter.frameId
    : `sw-main-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

  const cueCache =
    timelineMod && timelineMod.BoundedByteCache
      ? new timelineMod.BoundedByteCache()
      : new Map();

  const translatedTimeline =
    timelineMod && timelineMod.CueTimeline ? new timelineMod.CueTimeline() : null;
  const originalTimeline =
    timelineMod && timelineMod.CueTimeline ? new timelineMod.CueTimeline() : null;

  let config = {
    enabled: true,
    target: "vi",
    bilingual: false,
    sourceLang: "auto",
  };

  let currentVideoId = "";
  let cachedPlayerEl = null;
  let cachedVideoEl = null;
  let discoveredTracks = [];
  let selectedTrackKey = "";
  let askedVideoId = "";
  let reopenTimer = null;
  let trackPollTimer = null;
  let refreshWaiters = [];
  const tokenizedUrlsByKey = new Map(); // `${videoId}|${trackKey}` -> tokenizedUrl
  const latestUrlByVideo = new Map(); // videoId -> { url, trackKey, lang }

  function postToBridge(type, payload) {
    try {
      const origin = (root.location && root.location.origin) || "*";
      if (!origin || origin === "null") return;
      root.postMessage(
        {
          type,
          frameId,
          videoId: currentVideoId || resolveCurrentVideoId(),
          ...(payload || {}),
        },
        origin
      );
    } catch {}
  }

  function isAdPlaying() {
    const player = getPlayerEl();
    if (player && player.classList && player.classList.contains("ad-showing")) return true;
    return Boolean(root.document && root.document.querySelector(".ad-showing"));
  }

  function getPlayerEl() {
    if (cachedPlayerEl && cachedPlayerEl.isConnected) return cachedPlayerEl;
    if (shortsAdapter && shortsAdapter.isShortsPage()) {
      const ctx = shortsAdapter.getActiveContext();
      if (ctx && ctx.player) {
        cachedPlayerEl = ctx.player;
        return cachedPlayerEl;
      }
    }
    if (playerAdapter) {
      cachedPlayerEl = playerAdapter.findPlayerElement();
      if (cachedPlayerEl) return cachedPlayerEl;
    }
    if (root.document) {
      cachedPlayerEl = root.document.querySelector("#movie_player, #shorts-player, .html5-video-player");
    }
    return cachedPlayerEl;
  }

  function getVideoEl() {
    if (cachedVideoEl && cachedVideoEl.isConnected) return cachedVideoEl;
    const player = getPlayerEl();
    if (player && typeof player.querySelector === "function") {
      cachedVideoEl = player.querySelector("video");
      if (cachedVideoEl) return cachedVideoEl;
    }
    if (root.document) {
      cachedVideoEl = root.document.querySelector("#movie_player video, video");
    }
    return cachedVideoEl;
  }

  function resolveCurrentVideoId() {
    if (shortsAdapter && shortsAdapter.isShortsPage()) {
      const sId = shortsAdapter.activeVideoId || shortsAdapter.extractVideoId();
      if (sId) return sId;
    }
    if (playerAdapter) {
      const pId = playerAdapter.getVideoId();
      if (pId) return pId;
    }
    const player = getPlayerEl();
    if (player && typeof player.getVideoData === "function") {
      try {
        const d = player.getVideoData();
        if (d && typeof d.video_id === "string" && d.video_id) return d.video_id;
      } catch {}
    }
    try {
      const loc = root.location;
      if (loc) {
        const v = new URLSearchParams(loc.search || "").get("v");
        if (v) return v;
      }
    } catch {}
    return "";
  }

  function extractTracksFromPlayer(videoId) {
    const player = getPlayerEl();
    if (!player) return [];
    const targetVid = videoId || resolveCurrentVideoId();
    const out = [];
    const seen = new Set();

    const addTrack = (raw) => {
      if (!raw || typeof raw !== "object") return;
      const lang = normalizeLang(raw.languageCode || raw.lang || "");
      const name =
        (raw.name && typeof raw.name === "object" ? raw.name.simpleText || raw.name.runs?.map((r) => r.text).join("") : raw.name) ||
        raw.displayName ||
        lang ||
        "";
      const vssId = String(raw.vssId || raw.vss_id || "");
      const kind = raw.kind === "asr" || vssId.startsWith("a.") ? "asr" : "manual";
      const trackKey = buildTrackKey({
        lang,
        kind,
        name,
        vssId,
        audioTrackId: raw.audioTrackId || "",
        url: raw.baseUrl || raw.url || "",
      });
      if (seen.has(trackKey)) return;
      seen.add(trackKey);
      out.push({
        trackKey,
        lang,
        languageCode: raw.languageCode || lang,
        name,
        kind,
        vssId,
        isAsr: kind === "asr",
        isDefault: Boolean(raw.isDefault),
        baseUrl: raw.baseUrl || raw.url || "",
        label:
          captionsMod && typeof captionsMod.formatTrackLabel === "function"
            ? captionsMod.formatTrackLabel({ languageCode: lang, name, kind, vssId }, root.document?.documentElement?.lang || "vi")
            : name || lang,
      });
    };

    try {
      if (typeof player.getPlayerResponse === "function") {
        const resp = player.getPlayerResponse();
        const respVid = resp && resp.videoDetails && resp.videoDetails.videoId;
        if (resp && (!respVid || !targetVid || respVid === targetVid)) {
          const tracks =
            resp.captions &&
            resp.captions.playerCaptionsTracklistRenderer &&
            Array.isArray(resp.captions.playerCaptionsTracklistRenderer.captionTracks)
              ? resp.captions.playerCaptionsTracklistRenderer.captionTracks
              : [];
          for (const t of tracks) addTrack(t);
        }
      }
    } catch {}

    try {
      if (out.length === 0 && typeof player.getOption === "function") {
        const list = player.getOption("captions", "tracklist");
        if (Array.isArray(list)) {
          for (const t of list) addTrack(t);
        }
      }
    } catch {}

    return out;
  }

  function refreshDiscoveredTracks(videoId) {
    const vid = videoId || currentVideoId || resolveCurrentVideoId();
    if (!vid) return [];
    const tracks = extractTracksFromPlayer(vid);
    if (tracks.length > 0) {
      discoveredTracks = tracks;
      postToBridge("SWIPELATE_YT_TRACKS", {
        videoId: vid,
        tracks: tracks.map(({ baseUrl, ...rest }) => rest),
        activeTrackKey: selectedTrackKey || (captionLoader ? captionLoader.activeTrackKey : ""),
      });
    }
    return tracks;
  }

  // --- CaptionLoader Setup ---
  function resolveRefreshedUrl({ videoId, trackKey }) {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        refreshWaiters = refreshWaiters.filter((w) => w !== waiter);
        resolve(null);
      }, 2500);
      const waiter = {
        videoId,
        trackKey,
        resolve: (url) => {
          clearTimeout(timeout);
          resolve(url);
        },
      };
      refreshWaiters.push(waiter);
      triggerPlayerCaptionFetch(videoId, trackKey, true);
    });
  }

  const captionLoader =
    captionsMod && captionsMod.CaptionLoader
      ? new captionsMod.CaptionLoader({
          fetchFn: nativeFetch,
          onRefreshTimedtext: resolveRefreshedUrl,
        })
      : null;

  const shortsAdapter =
    shortsMod && shortsMod.ShortsAdapter
      ? new shortsMod.ShortsAdapter({
          document: root.document,
          window: root,
          captionLoader,
        })
      : null;

  function emitLoaderState(state) {
    if (!state) return;
    const vid = state.videoId || currentVideoId;
    if (translatedTimeline) translatedTimeline.setCues(state.translatedCues || []);
    if (originalTimeline) originalTimeline.setCues(state.originalCues || []);

    const selectedTrack = discoveredTracks.find((t) => t.trackKey === state.trackKey) || null;
    postToBridge("SWIPELATE_YT_STATUS", {
      videoId: vid,
      generation: state.generation,
      status: state.status,
      errorCode: state.errorCode,
      noticeCode: state.noticeCode,
      retryAttempt: state.retryAttempt || 0,
      trackKey: state.trackKey || "",
      sourceLang: (selectedTrack && selectedTrack.lang) || "",
      targetLang: config.target,
    });

    if (
      state.status === STATUS.READY ||
      state.status === STATUS.SAME_LANGUAGE ||
      (state.translatedCues && state.translatedCues.length > 0) ||
      (state.originalCues && state.originalCues.length > 0)
    ) {
      if (state.trackKey && state.status === STATUS.READY && state.translatedCues.length > 0) {
        const cacheKey = `${vid}|${state.trackKey}|${config.target}`;
        cueCache.set(cacheKey, {
          translatedCues: state.translatedCues,
          originalCues: state.originalCues,
          trackKey: state.trackKey,
          sourceLang: (selectedTrack && selectedTrack.lang) || "",
        });
      }
      postToBridge("SWIPELATE_YT_CUES", {
        videoId: vid,
        generation: state.generation,
        trackKey: state.trackKey || "",
        sourceLang: (selectedTrack && selectedTrack.lang) || "",
        targetLang: config.target,
        translatedCues: state.translatedCues || [],
        originalCues: state.originalCues || [],
      });
    } else if (state.status === STATUS.DISABLED || state.status === STATUS.IDLE) {
      postToBridge("SWIPELATE_YT_CUES", {
        videoId: vid,
        generation: state.generation,
        trackKey: "",
        sourceLang: "",
        targetLang: config.target,
        translatedCues: [],
        originalCues: [],
      });
    }
  }

  if (captionLoader) {
    captionLoader.onChange(emitLoaderState);
  }

  // --- FrameScheduler & Playback Time Reader ---
  let lastEmittedTimeMs = -Infinity;
  let lastEmittedPaused = null;

  function emitPlaybackTime(timeMs, reason) {
    const video = getVideoEl();
    const paused = video ? Boolean(video.paused) : true;
    const isAd = isAdPlaying();
    const safeTimeMs = isAd ? -1 : Number.isFinite(timeMs) && timeMs >= 0 ? Math.round(timeMs) : 0;
    const playbackRate = video && Number.isFinite(video.playbackRate) ? video.playbackRate : 1;

    if (
      reason === "frame" &&
      paused === lastEmittedPaused &&
      Math.abs(safeTimeMs - lastEmittedTimeMs) < 35
    ) {
      return;
    }
    lastEmittedTimeMs = safeTimeMs;
    lastEmittedPaused = paused;

    postToBridge("SWIPELATE_YT_TIME", {
      timeMs: safeTimeMs,
      paused,
      isAd,
      playbackRate,
      reason: reason || "tick",
    });
  }

  const frameScheduler =
    timelineMod && timelineMod.FrameScheduler
      ? new timelineMod.FrameScheduler({
          document: root.document,
          enabled: config.enabled,
          onTick: emitPlaybackTime,
        })
      : null;

  let trackedVideoNode = null;
  function bindVideoPauseSync(video) {
    if (trackedVideoNode === video) return;
    if (trackedVideoNode && typeof trackedVideoNode.removeEventListener === "function") {
      trackedVideoNode.removeEventListener("pause", onVideoPauseOrEnd);
      trackedVideoNode.removeEventListener("ended", onVideoPauseOrEnd);
      trackedVideoNode.removeEventListener("ratechange", onVideoRateChange);
      trackedVideoNode.removeEventListener("loadeddata", onVideoLoadedData);
    }
    trackedVideoNode = video || null;
    if (trackedVideoNode && typeof trackedVideoNode.addEventListener === "function") {
      trackedVideoNode.addEventListener("pause", onVideoPauseOrEnd);
      trackedVideoNode.addEventListener("ended", onVideoPauseOrEnd);
      trackedVideoNode.addEventListener("ratechange", onVideoRateChange);
      trackedVideoNode.addEventListener("loadeddata", onVideoLoadedData);
    }
    if (frameScheduler) {
      frameScheduler.attachVideo(trackedVideoNode);
      if (config.enabled) frameScheduler.start();
    }
  }

  function onVideoPauseOrEnd() {
    const v = getVideoEl();
    emitPlaybackTime(v ? v.currentTime * 1000 : 0, "pause");
  }

  function onVideoRateChange() {
    const v = getVideoEl();
    emitPlaybackTime(v ? v.currentTime * 1000 : 0, "ratechange");
  }

  function onVideoLoadedData() {
    const vid = resolveCurrentVideoId();
    if (vid && vid !== currentVideoId) {
      handleVideoNavigation(vid);
    } else if (vid) {
      refreshDiscoveredTracks(vid);
      maybeRequestCaptionsOnce(vid);
    }
  }

  // --- Caption Loading & Track Switching ---
  function getTrackForLoad(videoId) {
    const tracks = discoveredTracks.length ? discoveredTracks : refreshDiscoveredTracks(videoId);
    if (selectedTrackKey) {
      const explicit = tracks.find((t) => t.trackKey === selectedTrackKey);
      if (explicit) return explicit;
    }
    if (config.sourceLang && config.sourceLang !== "auto") {
      const matched = selectBestTrack(tracks, config.sourceLang);
      if (matched) return matched;
    }
    return selectBestTrack(tracks, "");
  }

  function loadCaptionsForUrl(rawUrl, options) {
    const opts = options || {};
    if (!isAllowedTimedtextUrl(rawUrl)) return;
    if (shortsAdapter && shortsAdapter.isShortsPage() && !shortsAdapter.shouldHandleTimedtext(rawUrl)) {
      return;
    }

    const origin = (root.location && root.location.origin) || "https://www.youtube.com";
    const parsed = new URL(String(rawUrl), origin);
    const urlVid = parsed.searchParams.get("v") || "";
    const activeVid = currentVideoId || resolveCurrentVideoId();
    const videoId = urlVid || activeVid;
    if (!videoId) return;
    if (activeVid && urlVid && urlVid !== activeVid) return;

    currentVideoId = videoId;
    const lang = normalizeLang(parsed.searchParams.get("lang") || "");
    const kind = parsed.searchParams.get("kind") === "asr" ? "asr" : "manual";
    const name = parsed.searchParams.get("name") || "";
    const vssId = parsed.searchParams.get("vssId") || "";
    const audioTrackId = parsed.searchParams.get("audioTrackId") || parsed.searchParams.get("at") || "";
    refreshDiscoveredTracks(videoId);
    // YouTube usually omits name/vssId from timedtext URLs; map them back to the player's own track
    // so the key matches the one the user picked.
    const sameTrack = (Array.isArray(discoveredTracks) ? discoveredTracks : []).filter(
      (t) =>
        normalizeLang(t.lang || t.languageCode || "") === lang &&
        (t.kind === "asr" ? "asr" : "manual") === kind &&
        (!name || !t.name || t.name === name) &&
        (!vssId || !t.vssId || t.vssId === vssId) &&
        (!audioTrackId || !t.audioTrackId || t.audioTrackId === audioTrackId)
    );
    const trackKey =
      sameTrack.length === 1 && sameTrack[0].trackKey
        ? sameTrack[0].trackKey
        : buildTrackKey({ lang, kind, name, vssId, audioTrackId, url: parsed.href });

    tokenizedUrlsByKey.set(`${videoId}|${trackKey}`, parsed.href);
    latestUrlByVideo.set(videoId, { url: parsed.href, trackKey, lang });

    // Resolve any pending 403 refresh waiters first.
    if (refreshWaiters.length > 0) {
      const matching = refreshWaiters.filter((w) => w.videoId === videoId);
      if (matching.length > 0) {
        refreshWaiters = refreshWaiters.filter((w) => w.videoId !== videoId);
        for (const w of matching) w.resolve(parsed.href);
        return;
      }
    }

    if (!config.enabled) return;

    // If user explicitly chose a different track, ignore mismatched auto-captured tracks unless forcing.
    if (selectedTrackKey && trackKey !== selectedTrackKey && !opts.ignoreSelectedTrack) {
      const selectedHasUrl = tokenizedUrlsByKey.has(`${videoId}|${selectedTrackKey}`);
      if (selectedHasUrl) return;
    }

    const cacheKey = `${videoId}|${trackKey}|${config.target}`;
    const cached = !opts.force ? cueCache.get(cacheKey) : undefined;
    if (
      cached &&
      Array.isArray(cached.translatedCues) &&
      cached.translatedCues.length > 0 &&
      (!config.bilingual || (Array.isArray(cached.originalCues) && cached.originalCues.length > 0))
    ) {
      if (translatedTimeline) translatedTimeline.setCues(cached.translatedCues);
      if (originalTimeline) originalTimeline.setCues(cached.originalCues || []);
      postToBridge("SWIPELATE_YT_STATUS", {
        videoId,
        status: STATUS.READY,
        errorCode: null,
        noticeCode: null,
        trackKey,
        sourceLang: cached.sourceLang || lang,
        targetLang: config.target,
      });
      postToBridge("SWIPELATE_YT_CUES", {
        videoId,
        trackKey,
        sourceLang: cached.sourceLang || lang,
        targetLang: config.target,
        translatedCues: cached.translatedCues,
        originalCues: cached.originalCues || [],
      });
      return;
    }

    if (captionLoader) {
      captionLoader.load({
        videoId,
        url: parsed.href,
        trackKey,
        sourceLang: lang,
        targetLang: config.target,
        bilingual: config.bilingual,
      });
    }
  }

  function reloadCurrentVideo(force) {
    if (!config.enabled) return;
    const vid = currentVideoId || resolveCurrentVideoId();
    if (!vid) return;
    currentVideoId = vid;

    const chosenTrack = getTrackForLoad(vid);
    const chosenKey = (chosenTrack && chosenTrack.trackKey) || selectedTrackKey || "";
    const tokUrl =
      (chosenKey && tokenizedUrlsByKey.get(`${vid}|${chosenKey}`)) ||
      (latestUrlByVideo.get(vid) && latestUrlByVideo.get(vid).url) ||
      "";

    if (tokUrl && (!chosenKey || !selectedTrackKey || tokenizedUrlsByKey.has(`${vid}|${chosenKey}`))) {
      loadCaptionsForUrl(tokUrl, { force: Boolean(force), ignoreSelectedTrack: !selectedTrackKey });
      return;
    }

    if (chosenTrack && chosenTrack.baseUrl && captionLoader) {
      captionLoader.load({
        videoId: vid,
        track: chosenTrack,
        targetLang: config.target,
        bilingual: config.bilingual,
      });
      return;
    }

    triggerPlayerCaptionFetch(vid, chosenKey, true);
  }

  function triggerPlayerCaptionFetch(videoId, trackKey, forceReopen) {
    if (!config.enabled || !videoId) return;
    const player = getPlayerEl();
    if (!player) return;

    const tracks = discoveredTracks.length ? discoveredTracks : refreshDiscoveredTracks(videoId);
    const track = trackKey
      ? tracks.find((t) => t.trackKey === trackKey)
      : getTrackForLoad(videoId);

    if (track && typeof player.setOption === "function") {
      try {
        player.setOption("captions", "track", {
          languageCode: track.languageCode || track.lang,
          ...(track.vssId ? { vss_id: track.vssId } : {}),
        });
      } catch {}
    }

    if (isAdPlaying()) return;
    const doc = root.document;
    const btn =
      (player.querySelector && player.querySelector(".ytp-subtitles-button")) ||
      (doc && doc.querySelector(".ytp-subtitles-button"));
    if (!btn) return;

    const pressed = btn.getAttribute("aria-pressed");
    if (pressed === "false") {
      btn.click();
    } else if (forceReopen && pressed === "true") {
      btn.click();
      if (reopenTimer) clearTimeout(reopenTimer);
      reopenTimer = setTimeout(() => {
        reopenTimer = null;
        if (config.enabled && resolveCurrentVideoId() === videoId) {
          btn.click();
        }
      }, 350);
    }
  }

  function maybeRequestCaptionsOnce(videoId) {
    if (!config.enabled || !videoId || videoId === askedVideoId) return;
    const player = getPlayerEl();
    const video = getVideoEl();
    if (!player || !video || isAdPlaying()) return;
    const btn =
      (player.querySelector && player.querySelector(".ytp-subtitles-button")) ||
      (root.document && root.document.querySelector(".ytp-subtitles-button"));
    if (!btn) return;

    askedVideoId = videoId;
    if (latestUrlByVideo.has(videoId)) return;
    triggerPlayerCaptionFetch(videoId, selectedTrackKey, true);
  }

  // --- Timedtext Interceptors (XHR + fetch) ---
  if (nativeXhrOpen) {
    root.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      if (url && isAllowedTimedtextUrl(url)) {
        loadCaptionsForUrl(url);
      }
      return nativeXhrOpen.call(this, method, url, ...rest);
    };
  }

  if (nativeFetch) {
    root.fetch = function (input, init) {
      const url = typeof input === "string" ? input : input && (input.url || input.href);
      if (url && isAllowedTimedtextUrl(url)) {
        loadCaptionsForUrl(url);
      }
      return nativeFetch(input, init);
    };
  }

  // --- Navigation & Lifecycle ---
  function clearPendingTimers() {
    if (reopenTimer) {
      clearTimeout(reopenTimer);
      reopenTimer = null;
    }
    if (trackPollTimer) {
      clearTimeout(trackPollTimer);
      trackPollTimer = null;
    }
    if (refreshWaiters.length > 0) {
      const pending = refreshWaiters.splice(0);
      for (const w of pending) w.resolve(null);
    }
  }

  function handleNavigateStart() {
    clearPendingTimers();
    currentVideoId = "";
    discoveredTracks = [];
    selectedTrackKey = "";
    askedVideoId = "";
    tokenizedUrlsByKey.clear();
    latestUrlByVideo.clear();
    if (translatedTimeline) translatedTimeline.clear();
    if (originalTimeline) originalTimeline.clear();
    if (captionLoader) captionLoader.navigate("");
    if (frameScheduler) frameScheduler.halt();
    postToBridge("SWIPELATE_YT_TRACKS", { videoId: "", tracks: [], activeTrackKey: "" });
  }

  function handleVideoNavigation(nextVideoId) {
    const vid = nextVideoId || resolveCurrentVideoId();
    if (!vid || vid === currentVideoId) return;

    clearPendingTimers();
    currentVideoId = vid;
    discoveredTracks = [];
    selectedTrackKey = "";
    askedVideoId = "";
    cachedPlayerEl = null;
    cachedVideoEl = null;

    if (translatedTimeline) translatedTimeline.clear();
    if (originalTimeline) originalTimeline.clear();
    if (captionLoader) captionLoader.navigate(vid);
    if (playerAdapter) playerAdapter.clearScopedState();

    bindVideoPauseSync(getVideoEl());
    const tracks = refreshDiscoveredTracks(vid);
    if (tracks.length === 0) {
      // Bounded retries: the player may mount seconds after document_start (never infinite polling).
      const retryDelays = [600, 1000, 2000, 3000, 5000];
      let attempt = 0;
      const pollTracks = () => {
        trackPollTimer = null;
        if (resolveCurrentVideoId() !== vid) return;
        bindVideoPauseSync(getVideoEl());
        const retryTracks = refreshDiscoveredTracks(vid);
        attempt += 1;
        if (retryTracks.length === 0 && attempt < retryDelays.length && !latestUrlByVideo.has(vid)) {
          trackPollTimer = setTimeout(pollTracks, retryDelays[attempt]);
        }
        if (attempt > 1 && retryTracks.length === 0) return;
        if (retryTracks.length === 0 && config.enabled && !latestUrlByVideo.has(vid)) {
          postToBridge("SWIPELATE_YT_STATUS", {
            videoId: vid,
            status: STATUS.NO_TRACKS,
            errorCode: STATUS.NO_TRACKS,
            noticeCode: null,
            trackKey: "",
            sourceLang: "",
            targetLang: config.target,
          });
        } else if (config.enabled) {
          maybeRequestCaptionsOnce(vid);
        }
      };
      trackPollTimer = setTimeout(pollTracks, retryDelays[0]);
    } else if (config.enabled) {
      maybeRequestCaptionsOnce(vid);
    }
  }

  if (shortsAdapter) {
    shortsAdapter.onShortChanged((payload) => {
      if (payload && payload.videoId) {
        handleVideoNavigation(payload.videoId);
      }
    });
    shortsAdapter.onCleanup(() => {
      clearPendingTimers();
      if (translatedTimeline) translatedTimeline.clear();
      if (originalTimeline) originalTimeline.clear();
    });
    shortsAdapter.observe();
  }

  if (root.document && typeof root.document.addEventListener === "function") {
    root.document.addEventListener("yt-navigate-start", handleNavigateStart);
    root.document.addEventListener("yt-navigate-finish", () => {
      handleVideoNavigation(resolveCurrentVideoId());
    });
    root.document.addEventListener("yt-page-data-updated", () => {
      const vid = resolveCurrentVideoId();
      if (vid && vid !== currentVideoId) {
        handleVideoNavigation(vid);
      } else if (vid) {
        refreshDiscoveredTracks(vid);
      }
    });
  }

  // --- One-Way Commands from ISOLATED Bridge ---
  function applyBridgeConfig(rawCfg) {
    const next = sanitizeIncomingConfig(rawCfg);
    const enabledChanged = next.enabled !== config.enabled;
    const targetChanged = next.target !== config.target;
    const bilingualChanged = next.bilingual !== config.bilingual;
    const sourceChanged = next.sourceLang !== config.sourceLang;
    config = next;

    if (captionLoader && (enabledChanged || targetChanged || sourceChanged)) {
      captionLoader.bumpConfigVersion();
    }

    if (enabledChanged && captionLoader) {
      captionLoader.setEnabled(next.enabled);
    }
    if (frameScheduler) {
      frameScheduler.setEnabled(next.enabled);
    }

    if (!next.enabled) {
      clearPendingTimers();
      if (translatedTimeline) translatedTimeline.clear();
      if (originalTimeline) originalTimeline.clear();
      return;
    }

    bindVideoPauseSync(getVideoEl());
    const vid = currentVideoId || resolveCurrentVideoId();
    if (vid && vid !== currentVideoId) {
      handleVideoNavigation(vid);
    } else if (enabledChanged || targetChanged || bilingualChanged || sourceChanged) {
      if (sourceChanged) {
        selectedTrackKey = "";
      }
      reloadCurrentVideo(targetChanged || sourceChanged || bilingualChanged);
    }
  }

  root.addEventListener("message", (event) => {
    if (event.source !== root) return;
    const origin = (root.location && root.location.origin) || "";
    if (origin && event.origin !== origin) return;
    const data = event.data;
    if (!data || typeof data !== "object" || typeof data.type !== "string") return;
    if (data.frameId && data.frameId !== frameId) return;

    switch (data.type) {
      case "SWIPELATE_YT_CONFIG":
        applyBridgeConfig(data.config);
        break;

      case "SWIPELATE_YT_SELECT_TRACK": {
        const vid = currentVideoId || resolveCurrentVideoId();
        selectedTrackKey = typeof data.trackKey === "string" ? data.trackKey : "";
        if (translatedTimeline) translatedTimeline.clear();
        if (originalTimeline) originalTimeline.clear();
        if (captionLoader) captionLoader.cancelAll(STATUS.LOADING);
        const tokUrl = selectedTrackKey ? tokenizedUrlsByKey.get(`${vid}|${selectedTrackKey}`) : "";
        if (tokUrl) {
          loadCaptionsForUrl(tokUrl, { force: true });
        } else {
          triggerPlayerCaptionFetch(vid, selectedTrackKey, true);
        }
        break;
      }

      case "SWIPELATE_YT_RETRY":
        reloadCurrentVideo(true);
        break;

      case "SWIPELATE_YT_SEEK": {
        const video = getVideoEl();
        if (video && Number.isFinite(Number(data.timeMs))) {
          video.currentTime = Math.max(0, Number(data.timeMs) / 1000);
          if (data.play && video.paused && typeof video.play === "function") {
            Promise.resolve(video.play()).catch(() => {});
          } else if (data.play === false && !video.paused && typeof video.pause === "function") {
            video.pause();
          }
          emitPlaybackTime(video.currentTime * 1000, "seek");
        }
        break;
      }

      case "SWIPELATE_YT_REQUEST_CC": {
        const vid = currentVideoId || resolveCurrentVideoId();
        if (config.enabled && vid) {
          triggerPlayerCaptionFetch(vid, selectedTrackKey, Boolean(data.force));
        }
        break;
      }

      case "SWIPELATE_YT_BRIDGE_READY": {
        const vid = currentVideoId || resolveCurrentVideoId();
        if (vid) {
          refreshDiscoveredTracks(vid);
          if (captionLoader) emitLoaderState(captionLoader.getState());
          const v = getVideoEl();
          if (v) emitPlaybackTime(v.currentTime * 1000, "bridge_ready");
        }
        break;
      }

      default:
        break;
    }
  });

  // Initial attach & ready signal
  const initVideo = () => {
    const vid = resolveCurrentVideoId();
    if (vid) handleVideoNavigation(vid);
    bindVideoPauseSync(getVideoEl());
    postToBridge("SWIPELATE_YT_MAIN_READY", {
      playerKind: playerAdapter ? playerAdapter.getPlayerKind() : "watch",
    });
  };

  if (root.document && root.document.readyState === "loading") {
    root.document.addEventListener("DOMContentLoaded", initVideo, { once: true });
  } else {
    initVideo();
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
