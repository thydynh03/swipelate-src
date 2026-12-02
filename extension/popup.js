(() => {
  const STORAGE_KEY = "swipelate_yt_config";
  const DEFAULTS = { enabled: true, target: "vi", bilingual: false };

  const enabledEl = document.getElementById("enabled");
  const targetEl = document.getElementById("target");
  const bilingualEl = document.getElementById("bilingual");

  let userInteracted = false;

  function apply(raw) {
    if (userInteracted) return;
    const cfg = { ...DEFAULTS, ...(raw || {}) };
    enabledEl.checked = cfg.enabled !== false;
    targetEl.value = cfg.target || DEFAULTS.target;
    bilingualEl.checked = Boolean(cfg.bilingual);
  }

  function save() {
    userInteracted = true;
    const next = {
      enabled: enabledEl.checked,
      target: targetEl.value || DEFAULTS.target,
      bilingual: bilingualEl.checked,
    };
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ [STORAGE_KEY]: next });
    }
  }

  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(STORAGE_KEY, (items) => apply(items && items[STORAGE_KEY]));
  } else {
    apply(DEFAULTS);
  }

  enabledEl.addEventListener("change", save);
  targetEl.addEventListener("change", save);
  bilingualEl.addEventListener("change", save);
})();
