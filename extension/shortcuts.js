// Swipelate YouTube Extension — Keyboard Shortcuts, Editable Guard & Conflict Detection.
((root) => {
  "use strict";

  const DEFAULT_SHORTCUTS = Object.freeze({
    toggleSubtitles: "Alt+Shift+S",
    prevCue: "Alt+Shift+Left",
    replayCue: "Alt+Shift+R",
    pauseAtEnd: "Alt+Shift+P",
  });

  // Unmodified keys owned by the YouTube player that Swipelate must never hijack.
  const RESERVED_YOUTUBE_KEYS = new Set([
    "Space",
    "J",
    "K",
    "L",
    "C",
    "F",
    "M",
    "T",
    "N",
    "P",
    "I",
    "Left",
    "Right",
    "Up",
    "Down",
    "Home",
    "End",
    "0",
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "9",
    ",",
    ".",
    "<",
    ">",
    "/",
    "?",
  ]);

  const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Meta"];

  const KEY_ALIASES = {
    arrowleft: "Left",
    left: "Left",
    arrowright: "Right",
    right: "Right",
    arrowup: "Up",
    up: "Up",
    arrowdown: "Down",
    down: "Down",
    " ": "Space",
    space: "Space",
    spacebar: "Space",
    escape: "Esc",
    esc: "Esc",
    enter: "Enter",
    return: "Enter",
    backspace: "Backspace",
    delete: "Delete",
    del: "Delete",
    home: "Home",
    end: "End",
    pageup: "PageUp",
    pagedown: "PageDown",
    tab: "Tab",
  };

  function normalizeKeyToken(rawKey) {
    if (typeof rawKey !== "string") return "";
    if (rawKey === " ") return "Space";
    const trimmed = rawKey.trim();
    if (!trimmed) return "";
    const lower = trimmed.toLowerCase();
    if (KEY_ALIASES[lower]) return KEY_ALIASES[lower];
    if (/^f([1-9]|1[0-2])$/i.test(trimmed)) return trimmed.toUpperCase();
    if (trimmed.length === 1) {
      return /^[a-z]$/i.test(trimmed) ? trimmed.toUpperCase() : trimmed;
    }
    return trimmed[0].toUpperCase() + trimmed.slice(1);
  }

  function normalizeShortcut(combo) {
    if (typeof combo !== "string") return "";
    const parts = combo
      .split("+")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0) return "";

    const mods = new Set();
    let mainKey = "";

    for (const part of parts) {
      const low = part.toLowerCase();
      if (low === "ctrl" || low === "control") mods.add("Ctrl");
      else if (low === "alt" || low === "option") mods.add("Alt");
      else if (low === "shift") mods.add("Shift");
      else if (low === "meta" || low === "cmd" || low === "command" || low === "super" || low === "win") {
        mods.add("Meta");
      } else {
        if (mainKey) return "";
        mainKey = normalizeKeyToken(part);
      }
    }

    if (!mainKey) return "";
    const orderedMods = MODIFIER_ORDER.filter((m) => mods.has(m));
    return [...orderedMods, mainKey].join("+");
  }

  function eventToShortcut(event) {
    if (!event) return "";
    const rawKey = typeof event.key === "string" ? event.key : "";
    let key = normalizeKeyToken(rawKey);
    // Fallback to physical code when Alt/Shift modifies character output (e.g., macOS Option keys)
    if (
      (!key || key === "Unidentified" || key === "Dead") &&
      typeof event.code === "string" &&
      event.code
    ) {
      if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
      else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
      else if (KEY_ALIASES[event.code.toLowerCase()]) key = KEY_ALIASES[event.code.toLowerCase()];
    } else if (
      (event.altKey || event.ctrlKey || event.metaKey) &&
      typeof event.code === "string" &&
      /^Key[A-Z]$/.test(event.code)
    ) {
      key = event.code.slice(3);
    } else if (
      (event.altKey || event.ctrlKey || event.metaKey) &&
      typeof event.code === "string" &&
      /^Digit[0-9]$/.test(event.code)
    ) {
      key = event.code.slice(5);
    }

    if (!key || key === "Control" || key === "Alt" || key === "Shift" || key === "Meta") {
      return "";
    }

    const parts = [];
    if (event.ctrlKey) parts.push("Ctrl");
    if (event.altKey) parts.push("Alt");
    if (event.shiftKey) parts.push("Shift");
    if (event.metaKey) parts.push("Meta");
    parts.push(key);
    return parts.join("+");
  }

  function isReservedYouTubeKey(comboOrEvent) {
    const normalized =
      typeof comboOrEvent === "string"
        ? normalizeShortcut(comboOrEvent)
        : eventToShortcut(comboOrEvent);
    if (!normalized) return false;
    // Unmodified key (no Ctrl/Alt/Meta/Shift) matching YouTube's built-in shortcuts.
    return !normalized.includes("+") && RESERVED_YOUTUBE_KEYS.has(normalized);
  }

  function isNonEditableIsland(node) {
    return Boolean(
      node &&
        typeof node.getAttribute === "function" &&
        String(node.getAttribute("contenteditable")).toLowerCase() === "false"
    );
  }

  function isNodeEditable(node) {
    if (!node || typeof node !== "object") return false;
    const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      return true;
    }
    if (node.isContentEditable === true) return true;

    if (typeof node.getAttribute === "function") {
      const ce = node.getAttribute("contenteditable");
      if (ce !== null) return String(ce).toLowerCase() !== "false";
      const role = node.getAttribute("role");
      if (role && String(role).toLowerCase() === "textbox") return true;
    }

    if (typeof node.closest === "function") {
      try {
        // The nearest contenteditable decides: "false" makes an island inside an editor.
        const nearest = node.closest("input, textarea, select, [contenteditable], [role='textbox']");
        if (nearest) return !isNonEditableIsland(nearest);
      } catch {}
    }

    return false;
  }

  /**
   * Returns true when keyboard events belong to text input / IME composition
   * so Swipelate shortcuts never interfere with typing or YouTube search/comments.
   */
  function isEditableTarget(el, event) {
    if (event) {
      if (event.isComposing === true || event.keyCode === 229) return true;
      if (typeof event.composedPath === "function") {
        try {
          const path = event.composedPath();
          if (Array.isArray(path)) {
            for (let i = 0; i < path.length; i++) {
              if (isNodeEditable(path[i])) return true;
              if (isNonEditableIsland(path[i])) return false;
            }
          }
        } catch {}
      }
      if (!el && event.target) {
        return isNodeEditable(event.target);
      }
    }
    return isNodeEditable(el);
  }

  function detectConflicts(bindings) {
    const map = bindings && typeof bindings === "object" ? bindings : {};
    const seen = new Map();
    const conflicts = [];

    for (const action of Object.keys(map)) {
      const raw = map[action];
      if (!raw || typeof raw !== "string" || !raw.trim()) continue;
      const combo = normalizeShortcut(raw);
      if (!combo) {
        conflicts.push({ action, combo: String(raw), reason: "invalid_shortcut" });
        continue;
      }
      if (isReservedYouTubeKey(combo)) {
        conflicts.push({ action, combo, reason: "reserved_youtube_key" });
        continue;
      }
      if (seen.has(combo)) {
        conflicts.push({
          action,
          otherAction: seen.get(combo),
          combo,
          reason: "duplicate_binding",
        });
      } else {
        seen.set(combo, action);
      }
    }

    return {
      valid: conflicts.length === 0,
      conflicts,
    };
  }

  function mergeBindings(customBindings) {
    const out = { ...DEFAULT_SHORTCUTS };
    if (!customBindings || typeof customBindings !== "object") return out;
    for (const action of Object.keys(customBindings)) {
      const raw = customBindings[action];
      if (typeof raw !== "string" || !raw.trim()) continue;
      const norm = normalizeShortcut(raw);
      if (norm && !isReservedYouTubeKey(norm)) {
        out[action] = norm;
      }
    }
    return out;
  }

  class ShortcutManager {
    constructor(options) {
      const opts = options || {};
      this.target = opts.target || root.document || null;
      this.enabled = opts.enabled !== false;
      this.bindings = mergeBindings(opts.bindings);
      this.handlers = new Map();
      this._comboToAction = new Map();
      this._attached = false;

      if (opts.handlers && typeof opts.handlers === "object") {
        for (const k of Object.keys(opts.handlers)) {
          if (typeof opts.handlers[k] === "function") {
            this.handlers.set(k, opts.handlers[k]);
          }
        }
      }

      this._rebuildLookup();
      this._onKeyDown = (event) => this.handleKeyDown(event);
      if (opts.autoAttach !== false && this.target) {
        this.attach();
      }
    }

    _rebuildLookup() {
      this._comboToAction.clear();
      for (const action of Object.keys(this.bindings)) {
        const norm = normalizeShortcut(this.bindings[action]);
        if (!norm || isReservedYouTubeKey(norm)) continue;
        if (!this._comboToAction.has(norm)) {
          this._comboToAction.set(norm, action);
        }
      }
    }

    setEnabled(enabled) {
      this.enabled = Boolean(enabled);
    }

    onAction(action, handler) {
      if (typeof action !== "string" || typeof handler !== "function") return () => {};
      this.handlers.set(action, handler);
      return () => {
        if (this.handlers.get(action) === handler) {
          this.handlers.delete(action);
        }
      };
    }

    updateBindings(nextBindings) {
      // Check against the defaults too: they stay active for actions that were not customised.
      const custom = Object.fromEntries(
        Object.entries(nextBindings || {}).filter(([, v]) => typeof v === "string" && v.trim())
      );
      const check = detectConflicts({ ...DEFAULT_SHORTCUTS, ...custom });
      this.bindings = mergeBindings(nextBindings);
      this._rebuildLookup();
      return {
        bindings: { ...this.bindings },
        ...check,
      };
    }

    attach() {
      if (this._attached || !this.target || typeof this.target.addEventListener !== "function") return;
      this.target.addEventListener("keydown", this._onKeyDown, false);
      this._attached = true;
    }

    detach() {
      if (!this._attached || !this.target || typeof this.target.removeEventListener !== "function") return;
      this.target.removeEventListener("keydown", this._onKeyDown, false);
      this._attached = false;
    }

    handleKeyDown(event) {
      if (!this.enabled || !event) return false;
      if (isEditableTarget(event.target, event)) return false;

      const combo = eventToShortcut(event);
      if (!combo || isReservedYouTubeKey(combo)) return false;

      const action = this._comboToAction.get(combo);
      if (!action) return false;

      const handler = this.handlers.get(action);
      if (!handler) return false;

      if (typeof event.preventDefault === "function") event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();

      try {
        handler(event, action, combo);
      } catch {}
      return true;
    }

    destroy() {
      this.detach();
      this.handlers.clear();
    }
  }

  const api = {
    DEFAULT_SHORTCUTS,
    RESERVED_YOUTUBE_KEYS,
    normalizeShortcut,
    eventToShortcut,
    isReservedYouTubeKey,
    isEditableTarget,
    detectConflicts,
    mergeBindings,
    ShortcutManager,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.shortcuts = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
