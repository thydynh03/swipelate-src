// Isolated-world bridge syncing chrome.storage.local <-> MAIN world main.js.
(() => {
  const STORAGE_KEY = "swipelate_yt_config";
  const MSG_TO_MAIN = "SWIPELATE_YT_CONFIG";
  const MSG_FROM_MAIN = "SWIPELATE_YT_CONFIG_SAVE";
  const DEFAULTS = { enabled: true, target: "vi", bilingual: false };

  function sanitize(raw) {
    const cfg = raw && typeof raw === "object" ? raw : {};
    const target = typeof cfg.target === "string" && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(cfg.target)
      ? cfg.target
      : DEFAULTS.target;
    return {
      enabled: cfg.enabled !== false,
      target,
      bilingual: Boolean(cfg.bilingual),
    };
  }

  function push(cfg) {
    window.postMessage({ type: MSG_TO_MAIN, config: sanitize(cfg) }, location.origin);
  }

  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(STORAGE_KEY, (items) => {
      if (items && items[STORAGE_KEY]) push(items[STORAGE_KEY]);
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[STORAGE_KEY]) {
        push(changes[STORAGE_KEY].newValue);
      }
    });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (!event.data || event.data.type !== MSG_FROM_MAIN) return;
    const next = sanitize(event.data.config);
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ [STORAGE_KEY]: next });
    }
  });
})();
