// Swipelate for YouTube: shows translated (or bilingual) subtitles for the
// playing video in the chosen target language, fetched once per video.
//
// YouTube only hands out subtitles to its own player (the address carries a
// token), so this script watches the player's subtitle request and asks for
// the same file again, translated (and optionally original for bilingual mode).
(() => {
  const DEFAULT_CONFIG = { enabled: true, target: "vi", bilingual: false };
  const STORAGE_KEY = "qt_yt_config";
  const LEGACY_LANG_KEY = "qt_yt_lang";
  const MARK = "qt_translated";
  const MSG_TO_MAIN = "SWIPELATE_YT_CONFIG";
  const MSG_FROM_MAIN = "SWIPELATE_YT_CONFIG_SAVE";
  const nativeFetch = window.fetch;

  function sanitizeConfig(raw) {
    const cfg = raw && typeof raw === "object" ? raw : {};
    const target = typeof cfg.target === "string" && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(cfg.target)
      ? cfg.target
      : DEFAULT_CONFIG.target;
    return {
      enabled: cfg.enabled !== false,
      target,
      bilingual: Boolean(cfg.bilingual),
    };
  }

  function loadLocalConfig() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return sanitizeConfig(JSON.parse(saved));
      const legacyLang = localStorage.getItem(LEGACY_LANG_KEY);
      if (legacyLang) return sanitizeConfig({ target: legacyLang });
    } catch {}
    return { ...DEFAULT_CONFIG };
  }

  function persistLocalConfig(cfg) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {}
  }

  let config = loadLocalConfig();

  /** Subtitle lines of the current video: { start, end, text } in milliseconds. */
  let translatedCues = [];
  let originalCues = [];
  let loadedFor = "";
  let lastAddress = "";
  let box = null;
  let origEl = null;
  let transEl = null;
  let shownKey = "";
  let asked = "";
  let reopenTimer = null;

  function parseSubtitlesUrl(raw) {
    if (!raw) return null;
    try {
      const url = new URL(String(raw), location.origin);
      if (url.origin !== location.origin) return null;
      if (url.pathname !== "/api/timedtext") return null;
      if (url.searchParams.has(MARK)) return null;
      return url;
    } catch {
      return null;
    }
  }

  const isSubtitles = (url) => parseSubtitlesUrl(url) !== null;

  function parseJson3(data) {
    return (data && Array.isArray(data.events) ? data.events : [])
      .filter((event) => event.segs && event.dDurationMs)
      .map((event) => ({
        start: event.tStartMs,
        end: event.tStartMs + event.dDurationMs,
        text: event.segs.map((seg) => seg.utf8).join("").replace(/\s+/g, " ").trim(),
      }))
      .filter((cue) => cue.text);
  }

  async function load(address, force = false) {
    const url = parseSubtitlesUrl(address);
    if (!url) return;
    lastAddress = url.href;
    if (!config.enabled) return;

    const target = config.target;
    const bilingual = config.bilingual;
    const from = url.searchParams.get("lang") || "";
    const key = `${url.searchParams.get("v")}|${from}|${url.searchParams.get("kind") || ""}|${target}|${bilingual ? 1 : 0}`;
    if (!force && key === loadedFor) return;
    loadedFor = key;
    translatedCues = [];
    originalCues = [];

    // Already in the reader's language: YouTube's own subtitles are enough.
    if (from.split("-")[0].toLowerCase() === target.split("-")[0].toLowerCase()) {
      hideBox();
      return;
    }

    const transUrl = new URL(url.href);
    transUrl.searchParams.set("fmt", "json3");
    transUrl.searchParams.set("tlang", target);
    transUrl.searchParams.set(MARK, "1");

    const tasks = [nativeFetch(transUrl).then((r) => r.json())];
    if (bilingual) {
      const origUrl = new URL(url.href);
      origUrl.searchParams.set("fmt", "json3");
      origUrl.searchParams.delete("tlang");
      origUrl.searchParams.set(MARK, "1");
      tasks.push(nativeFetch(origUrl).then((r) => r.json()).catch(() => null));
    }

    try {
      const [transData, origData] = await Promise.all(tasks);
      if (loadedFor !== key) return;
      translatedCues = parseJson3(transData);
      originalCues = bilingual && origData ? parseJson3(origData) : [];
      // Nothing yet (automatic subtitles still being made): let a later request try again.
      if (translatedCues.length === 0) loadedFor = "";
    } catch {
      if (loadedFor === key) loadedFor = "";
    }
  }

  // The player asks through XMLHttpRequest today; fetch is watched as well.
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (isSubtitles(url)) load(url);
    return open.call(this, method, url, ...rest);
  };
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input && input.url;
    if (url && isSubtitles(url)) load(url);
    return nativeFetch.call(this, input, init);
  };

  function ensureBox(player) {
    if (box && box.isConnected) return box;
    box = document.createElement("div");
    box.id = "qt-subtitle";
    box.style.cssText =
      "position:absolute;left:50%;bottom:14%;transform:translateX(-50%);z-index:60;max-width:82%;" +
      "padding:.2em .6em;border-radius:.3em;background:rgba(8,8,8,.8);" +
      "font:500 clamp(15px,2.3vw,32px)/1.35 'YouTube Noto',Roboto,Arial,sans-serif;text-align:center;" +
      "pointer-events:none;white-space:pre-wrap;display:none";

    origEl = document.createElement("div");
    origEl.className = "qt-sub-orig";
    origEl.style.cssText = "color:rgba(255,255,255,.92);font-size:0.82em;margin-bottom:0.15em;display:none";

    transEl = document.createElement("div");
    transEl.className = "qt-sub-trans";
    transEl.style.cssText = "color:#ffe27a";

    box.appendChild(origEl);
    box.appendChild(transEl);
    player.appendChild(box);
    return box;
  }

  function hideBox() {
    shownKey = "";
    if (origEl) {
      origEl.textContent = "";
      origEl.style.display = "none";
    }
    if (transEl) {
      transEl.textContent = "";
    }
    if (box) {
      box.style.display = "none";
    }
  }

  function cueAt(list, now) {
    let text = "";
    for (const cue of list) {
      if (cue.start > now) break;
      if (now < cue.end) text = cue.text;
    }
    return text;
  }

  function ensurePlayerButton() {
    const controls = document.querySelector(".ytp-right-controls");
    if (!controls) return;
    let btn = document.getElementById("qt-yt-toggle");
    if (!btn) {
      btn = document.createElement("button");
      btn.id = "qt-yt-toggle";
      btn.type = "button";
      btn.className = "ytp-button";
      btn.style.cssText =
        "width:auto;padding:0 6px;font-size:12px;font-weight:700;vertical-align:top;opacity:0.9;";
      btn.addEventListener("click", () => {
        // Click cycles: bilingual off -> bilingual on -> disabled -> enabled.
        const next = !config.enabled
          ? { ...config, enabled: true, bilingual: false }
          : !config.bilingual
            ? { ...config, bilingual: true }
            : { ...config, enabled: false, bilingual: false };
        applyConfig(next, true);
      });
      const cc = controls.querySelector(".ytp-subtitles-button");
      if (cc && cc.parentNode === controls) controls.insertBefore(btn, cc);
      else controls.prepend(btn);
    }
    const label = !config.enabled
      ? "SW:OFF"
      : config.bilingual
        ? `${config.target.toUpperCase()}+`
        : config.target.toUpperCase();
    btn.textContent = label;
    btn.title = !config.enabled
      ? "Swipelate subtitles: Off (click to enable)"
      : config.bilingual
        ? `Swipelate bilingual (${config.target.toUpperCase()})`
        : `Swipelate subtitles (${config.target.toUpperCase()})`;
    btn.setAttribute("aria-pressed", String(config.enabled));
    btn.style.color = config.enabled ? "#ffe27a" : "#aaa";
  }

  function applyConfig(raw, broadcastBack = false) {
    const next = sanitizeConfig(raw);
    const changed =
      next.enabled !== config.enabled ||
      next.target !== config.target ||
      next.bilingual !== config.bilingual;
    config = next;
    persistLocalConfig(config);
    ensurePlayerButton();
    if (broadcastBack) {
      window.postMessage({ type: MSG_FROM_MAIN, config }, location.origin);
    }
    if (!changed) return;
    if (!config.enabled) {
      translatedCues = [];
      originalCues = [];
      loadedFor = "";
      hideBox();
      return;
    }
    shownKey = "";
    if (lastAddress) {
      load(lastAddress, true);
    } else {
      asked = "";
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (!event.data || event.data.type !== MSG_TO_MAIN) return;
    applyConfig(event.data.config, false);
  });

  function tick() {
    ensurePlayerButton();
    if (!config.enabled) {
      if (box && box.style.display !== "none") hideBox();
      return;
    }
    const player = document.querySelector("#movie_player");
    const video = player && player.querySelector("video");
    if (!video) return;
    // During an advert the clock is the advert's, not the video's.
    const now = document.querySelector(".ad-showing") ? -1 : video.currentTime * 1000;
    const trans = cueAt(translatedCues, now);
    const orig = config.bilingual ? cueAt(originalCues, now) : "";
    const key = `${orig}\n${trans}`;
    if (key === shownKey && box && box.isConnected) return;
    shownKey = key;
    const target = ensureBox(player);
    if (!trans && !orig) {
      target.style.display = "none";
      return;
    }
    origEl.textContent = orig;
    origEl.style.display = orig && orig !== trans ? "block" : "none";
    transEl.textContent = trans;
    target.style.display = "block";
  }
  setInterval(tick, 100);

  // The player only asks for subtitles when they are switched on: switch them
  // on once per video, so the translation can be fetched.
  function requestCaptions() {
    if (!config.enabled) return;
    const id = new URLSearchParams(location.search).get("v");
    if (!id || id === asked || location.pathname !== "/watch") return;
    const button = document.querySelector(".ytp-subtitles-button");
    const video = document.querySelector("#movie_player video");
    if (!button || !video || video.readyState < 2 || document.querySelector(".ad-showing")) return;
    asked = id;
    if (button.getAttribute("aria-pressed") !== "true") {
      button.click();
    } else if (!loadedFor.startsWith(`${id}|`)) {
      // Already on before this script could watch: ask the player to load them again.
      button.click();
      if (reopenTimer) clearTimeout(reopenTimer);
      reopenTimer = setTimeout(() => {
        reopenTimer = null;
        if (config.enabled && new URLSearchParams(location.search).get("v") === id) {
          button.click();
        }
      }, 400);
    }
  }
  setInterval(requestCaptions, 1000);

  // Moving to another video (or home and back to the same video) inside YouTube's SPA.
  function resetNavigation() {
    translatedCues = [];
    originalCues = [];
    loadedFor = "";
    lastAddress = "";
    asked = "";
    if (reopenTimer) {
      clearTimeout(reopenTimer);
      reopenTimer = null;
    }
    hideBox();
  }
  document.addEventListener("yt-navigate-start", resetNavigation);
})();
