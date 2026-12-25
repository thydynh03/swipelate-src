// Swipelate YouTube Extension — Interactive Subtitle Word Tokenizer, Lookup & Dictionary Card.
((root) => {
  "use strict";

  const DEFAULT_HOVER_DELAY_MS = 350;
  const MAX_CACHE_ENTRIES = 500;
  const FREE_DICT_ENDPOINT = "https://api.dictionaryapi.dev/api/v2/entries/en/";
  const VIEWPORT_PADDING = 8;
  const ANCHOR_GAP = 8;

  const FALLBACK_STRINGS = {
    vi: {
      "dictionary.title": "Tra từ nhanh",
      "dictionary.loading": "Đang tra từ…",
      "dictionary.phonetic": "Phiên âm",
      "dictionary.noDefinition": "Chưa tìm thấy mục từ điển cho từ này.",
      "dictionary.translationLabel": "Bản dịch",
      "dictionary.fallbackTranslationNote": "Không có mục từ điển cho ngôn ngữ/từ này — đang hiển thị bản dịch.",
      "dictionary.openCambridge": "Mở Cambridge",
      "dictionary.openOxford": "Mở Oxford",
      "dictionary.saveWord": "Lưu thẻ từ",
      "dictionary.savedWord": "Đã lưu",
      "dictionary.alreadySaved": "Đã lưu trong từ vựng",
      "dictionary.undoSave": "Hoàn tác",
      "dictionary.speak": "Phát âm",
      "dictionary.contextSentence": "Câu ngữ cảnh",
      "dictionary.meaningPlaceholder": "Sửa nghĩa ngắn khi lưu…",
      "dictionary.close": "Đóng",
      "dictionary.lookupError": "Không tra được từ lúc này.",
    },
    en: {
      "dictionary.title": "Quick dictionary",
      "dictionary.loading": "Looking up word…",
      "dictionary.phonetic": "Phonetics",
      "dictionary.noDefinition": "No dictionary entry found for this word.",
      "dictionary.translationLabel": "Translation",
      "dictionary.fallbackTranslationNote": "No dictionary entry available for this word/language — showing translation.",
      "dictionary.openCambridge": "Open Cambridge",
      "dictionary.openOxford": "Open Oxford",
      "dictionary.saveWord": "Save flashcard",
      "dictionary.savedWord": "Saved",
      "dictionary.alreadySaved": "Already saved",
      "dictionary.undoSave": "Undo",
      "dictionary.speak": "Pronounce",
      "dictionary.contextSentence": "Context sentence",
      "dictionary.meaningPlaceholder": "Edit short meaning to save…",
      "dictionary.close": "Close",
      "dictionary.lookupError": "Could not look up word right now.",
    },
  };

  function resolveUiLocale(lang) {
    const i18n = root.SwipelateExt && root.SwipelateExt.i18n;
    if (i18n && typeof i18n.normalizeUiLocale === "function") {
      return i18n.normalizeUiLocale(lang);
    }
    if (typeof lang === "string" && lang.trim().toLowerCase().startsWith("vi")) return "vi";
    return "en";
  }

  function tr(uiLocale, key, vars) {
    const loc = resolveUiLocale(uiLocale);
    const i18n = root.SwipelateExt && root.SwipelateExt.i18n;
    if (i18n && typeof i18n.t === "function") {
      const val = i18n.t(loc, key, vars);
      if (val !== key) return val;
    }
    const table = FALLBACK_STRINGS[loc] || FALLBACK_STRINGS.en;
    let raw = table[key] || FALLBACK_STRINGS.en[key] || key;
    if (vars && typeof vars === "object") {
      raw = String(raw).replace(/\{\{?([a-zA-Z0-9_.-]+)\}?\}/g, (m, k) =>
        Object.prototype.hasOwnProperty.call(vars, k) && vars[k] != null ? String(vars[k]) : m
      );
    }
    return raw;
  }

  function normalizeLangBase(lang) {
    if (typeof lang !== "string") return "";
    return lang.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  }

  function normalizeCacheKey(lang, word) {
    return `${String(lang || "en").trim().toLowerCase()}|${String(word || "").trim().toLowerCase()}`;
  }

  const LEADING_PUNCT_RE = /^[^\p{L}\p{M}\p{N}]+/u;
  const TRAILING_PUNCT_RE = /[^\p{L}\p{M}\p{N}]+$/u;
  const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}]/u;
  const LATIN_WORD_RE = /^\p{Script=Latin}[\p{L}\p{M}'’]*$/u;
  const REGEX_TOKEN_RE =
    /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*)|([^\p{L}\p{M}\p{N}]+|['’]+)/gu;

  function pushCleanWordSegment(out, segment) {
    if (!segment) return;
    const leadMatch = segment.match(LEADING_PUNCT_RE);
    const lead = leadMatch ? leadMatch[0] : "";
    let rest = lead ? segment.slice(lead.length) : segment;

    const trailMatch = rest.match(TRAILING_PUNCT_RE);
    const trail = trailMatch ? trailMatch[0] : "";
    if (trail) rest = rest.slice(0, rest.length - trail.length);

    if (lead) out.push({ text: lead, word: "", isWord: false });
    if (rest && WORD_CHAR_RE.test(rest)) {
      out.push({ text: rest, word: rest, isWord: true });
    } else if (rest) {
      out.push({ text: rest, word: "", isWord: false });
    }
    if (trail) out.push({ text: trail, word: "", isWord: false });
  }

  function mergeSplitContractions(tokens) {
    const merged = [];
    for (let i = 0; i < tokens.length; i++) {
      const cur = tokens[i];
      if (
        cur.isWord &&
        i + 2 < tokens.length &&
        !tokens[i + 1].isWord &&
        (tokens[i + 1].text === "'" || tokens[i + 1].text === "’") &&
        tokens[i + 2].isWord &&
        LATIN_WORD_RE.test(cur.text) &&
        LATIN_WORD_RE.test(tokens[i + 2].text)
      ) {
        const combined = cur.text + tokens[i + 1].text + tokens[i + 2].text;
        merged.push({ text: combined, word: combined, isWord: true });
        i += 2;
        continue;
      }
      merged.push(cur);
    }
    return merged;
  }

  /**
   * Splits subtitle cue text into word and non-word tokens while keeping
   * contractions (e.g. "don't"), accented characters, and CJK segments intact,
   * and separating surrounding punctuation cleanly.
   */
  function tokenizeCueText(text, lang, options) {
    if (typeof text !== "string" || !text) return [];
    const opts = options || {};
    const useSegmenter = opts.useSegmenter !== false && typeof Intl !== "undefined" && typeof Intl.Segmenter === "function";
    const locale = typeof lang === "string" && lang.trim() ? lang.trim() : "en";

    if (useSegmenter) {
      try {
        const segmenter = new Intl.Segmenter(locale, { granularity: "word" });
        const rawTokens = [];
        for (const seg of segmenter.segment(text)) {
          if (seg.isWordLike) {
            pushCleanWordSegment(rawTokens, seg.segment);
          } else {
            rawTokens.push({ text: seg.segment, word: "", isWord: false });
          }
        }
        return mergeSplitContractions(rawTokens);
      } catch {
        // Fall through to Unicode regex fallback for unsupported locale tags.
      }
    }

    const fallbackTokens = [];
    let match;
    REGEX_TOKEN_RE.lastIndex = 0;
    while ((match = REGEX_TOKEN_RE.exec(text)) !== null) {
      if (match[1]) {
        fallbackTokens.push({ text: match[1], word: match[1], isWord: true });
      } else if (match[2]) {
        fallbackTokens.push({ text: match[2], word: "", isWord: false });
      }
    }
    return fallbackTokens;
  }

  function sanitizeAudioUrl(rawUrl) {
    if (typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed) return "";
    const normalized = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
    try {
      const parsed = new URL(normalized);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.toString();
      }
    } catch {}
    return "";
  }

  /**
   * Parses a Free Dictionary API (`api.dictionaryapi.dev`) JSON payload.
   * Mirrors `src-tauri/src/engine/dictionary.rs::parse`.
   */
  function parseFreeDictionaryResponse(json) {
    if (!Array.isArray(json) || json.length === 0) return null;
    const entry = json[0];
    if (!entry || typeof entry !== "object") return null;

    let phonetic = typeof entry.phonetic === "string" ? entry.phonetic.trim() : "";
    let audioUrl = "";
    if (Array.isArray(entry.phonetics)) {
      for (const p of entry.phonetics) {
        if (!p || typeof p !== "object") continue;
        if (!phonetic && typeof p.text === "string" && p.text.trim()) {
          phonetic = p.text.trim();
        }
        if (!audioUrl && typeof p.audio === "string") {
          const safe = sanitizeAudioUrl(p.audio);
          if (safe) audioUrl = safe;
        }
      }
    }

    const definitions = [];
    if (Array.isArray(entry.meanings)) {
      for (const meaning of entry.meanings) {
        if (!meaning || typeof meaning !== "object") continue;
        const pos = typeof meaning.partOfSpeech === "string" ? meaning.partOfSpeech.trim() : "";
        const rawDefs = Array.isArray(meaning.definitions) ? meaning.definitions : [];
        const terms = [];
        for (const d of rawDefs) {
          if (d && typeof d.definition === "string" && d.definition.trim()) {
            terms.push({
              definition: d.definition.trim(),
              example: typeof d.example === "string" ? d.example.trim() : "",
            });
          }
          if (terms.length >= 2) break;
        }
        if (terms.length > 0) {
          definitions.push({ pos, terms });
        }
        if (definitions.length >= 4) break;
      }
    }

    if (definitions.length === 0 && !phonetic && !audioUrl) return null;
    return {
      word: typeof entry.word === "string" ? entry.word.trim() : "",
      phonetic,
      audioUrl,
      definitions,
    };
  }

  function buildDictionaryLinks(word, sourceLang, targetLang) {
    const clean = String(word || "").trim().toLowerCase();
    const encoded = encodeURIComponent(clean);
    const srcBase = normalizeLangBase(sourceLang) || "en";
    const tgtBase = normalizeLangBase(targetLang) || "vi";

    const cambridge =
      srcBase === "en"
        ? `https://dictionary.cambridge.org/dictionary/${tgtBase === "vi" ? "english-vietnamese" : "english"}/${encoded}`
        : `https://dictionary.cambridge.org/search/direct/?datasetsearch=english&q=${encoded}`;

    const oxford =
      srcBase === "en"
        ? `https://www.oxfordlearnersdictionaries.com/definition/english/${encoded}`
        : `https://www.oxfordlearnersdictionaries.com/search/english/?q=${encoded}`;

    return { cambridge, oxford };
  }

  /**
   * Computes viewport-clamped floating card coordinates so the card never
   * overflows at 200% zoom or on small embedded players.
   */
  function computeCardPosition(anchorRect, cardSize, viewportSize, options) {
    const opts = options || {};
    const padding = Number.isFinite(opts.padding) ? opts.padding : VIEWPORT_PADDING;
    const gap = Number.isFinite(opts.gap) ? opts.gap : ANCHOR_GAP;

    const vw = Math.max(120, Number(viewportSize && viewportSize.width) || 360);
    const vh = Math.max(120, Number(viewportSize && viewportSize.height) || 240);
    const cw = Math.min(Number(cardSize && cardSize.width) || 320, vw - padding * 2);
    const ch = Math.min(Number(cardSize && cardSize.height) || 220, vh - padding * 2);

    const aLeft = Number(anchorRect && anchorRect.left) || 0;
    const aRight = Number(anchorRect && anchorRect.right) || aLeft;
    const aTop = Number(anchorRect && anchorRect.top) || 0;
    const aBottom = Number(anchorRect && anchorRect.bottom) || aTop;

    const centerX = (aLeft + aRight) / 2;
    const rawLeft = centerX - cw / 2;
    const maxLeft = Math.max(padding, vw - cw - padding);
    const left = Math.min(maxLeft, Math.max(padding, rawLeft));

    // Prefer placing above the subtitle word; flip below if insufficient space.
    const aboveTop = aTop - ch - gap;
    const belowTop = aBottom + gap;
    let rawTop = aboveTop;
    if (aboveTop < padding && belowTop + ch <= vh - padding) {
      rawTop = belowTop;
    } else if (aboveTop < padding && vh - aBottom > aTop) {
      rawTop = belowTop;
    }
    const maxTop = Math.max(padding, vh - ch - padding);
    const top = Math.min(maxTop, Math.max(padding, rawTop));

    return { left: Math.round(left), top: Math.round(top) };
  }

  function clearChildren(el) {
    if (!el) return;
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function formatSummaryDetail(entry, contextSentence, videoUrl) {
    const lines = [];
    if (entry && entry.phonetic) {
      lines.push(entry.phonetic);
    }
    if (entry && Array.isArray(entry.definitions)) {
      for (const def of entry.definitions) {
        const prefix = def.pos ? `${def.pos}: ` : "";
        const joined = (def.terms || []).map((t) => t.definition).filter(Boolean).join("; ");
        if (joined) lines.push(`${prefix}${joined}`);
      }
    }
    if (contextSentence) {
      lines.push(`Context: ${String(contextSentence).trim()}`);
    }
    if (videoUrl) {
      lines.push(`Source: ${String(videoUrl).trim()}`);
    }
    return lines.join("\n").slice(0, 4000);
  }

  function buildTimestampedYoutubeUrl(videoId, timestampSec, fallbackHref) {
    const cleanSec = Number.isFinite(Number(timestampSec)) && Number(timestampSec) >= 0 ? Math.floor(Number(timestampSec)) : null;
    if (typeof videoId === "string" && /^[A-Za-z0-9_-]{6,32}$/.test(videoId.trim())) {
      const base = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId.trim())}`;
      return cleanSec !== null ? `${base}&t=${cleanSec}s` : base;
    }
    if (typeof fallbackHref === "string" && fallbackHref) {
      try {
        const parsed = new URL(fallbackHref);
        if (parsed.hostname.endsWith("youtube.com") || parsed.hostname === "youtu.be") {
          const v = parsed.searchParams.get("v");
          if (v) {
            const base = `https://www.youtube.com/watch?v=${encodeURIComponent(v)}`;
            return cleanSec !== null ? `${base}&t=${cleanSec}s` : base;
          }
        }
      } catch {}
    }
    return "";
  }

  class DictionaryController {
    constructor(options) {
      const opts = options || {};
      this.doc = opts.document || root.document;
      this.win = opts.window || root;
      this.uiLocale = resolveUiLocale(opts.uiLocale || "en");
      this.hoverLookup = Boolean(opts.hoverLookup);
      this.hoverDelayMs = Number.isFinite(opts.hoverDelayMs) ? Math.max(0, opts.hoverDelayMs) : DEFAULT_HOVER_DELAY_MS;
      this.pauseOnLookup = opts.pauseOnLookup !== undefined ? Boolean(opts.pauseOnLookup) : true;
      this.maxCacheEntries = Number.isFinite(opts.maxCacheEntries) ? Math.max(10, opts.maxCacheEntries) : MAX_CACHE_ENTRIES;

      this.fetchFn =
        typeof opts.fetchFn === "function"
          ? opts.fetchFn
          : typeof root.fetch === "function"
            ? root.fetch.bind(root)
            : null;
      this.lookupWordAdapter = typeof opts.lookupWord === "function" ? opts.lookupWord : null;
      this.translateWordAdapter = typeof opts.translateWord === "function" ? opts.translateWord : null;
      this.sendMessageFn =
        typeof opts.sendMessage === "function"
          ? opts.sendMessage
          : root.chrome && root.chrome.runtime && typeof root.chrome.runtime.sendMessage === "function"
            ? (msg) =>
                new Promise((resolve, reject) => {
                  try {
                    root.chrome.runtime.sendMessage(msg, (resp) => {
                      const err = root.chrome && root.chrome.runtime && root.chrome.runtime.lastError;
                      if (err) reject(new Error(err.message || String(err)));
                      else resolve(resp);
                    });
                  } catch (e) {
                    reject(e);
                  }
                })
            : null;

      this.vocabStore = opts.vocabStore || (root.SwipelateExt && root.SwipelateExt.vocab) || null;
      this.onSaveCard = typeof opts.onSaveCard === "function" ? opts.onSaveCard : null;
      this.onUndoSave = typeof opts.onUndoSave === "function" ? opts.onUndoSave : null;
      this.hasSavedCard = typeof opts.hasSavedCard === "function" ? opts.hasSavedCard : null;
      this.getVideoContext = typeof opts.getVideoContext === "function" ? opts.getVideoContext : null;
      this.onStateChange = typeof opts.onStateChange === "function" ? opts.onStateChange : null;

      this.video = opts.video || null;
      this.theme = opts.theme === "light" ? "light" : "dark";

      this._cache = new Map();
      this._requestSeq = 0;
      this._hoverTimer = null;
      this._pendingHoverEl = null;
      this._cardEl = null;
      this._mountHost = opts.mountHost || null;
      this._activeTriggerEl = null;
      this._activeCueContainer = null;
      this._wordButtons = [];
      this._activeWordIdx = 0;
      this._isOpen = false;
      this._currentState = null;

      // Auto-pause ownership state.
      this.pauseOwner = null;
      this._userToggledPlayback = false;
      this._programmaticMediaOp = false;
      this._boundOnPlay = () => {
        if (this._programmaticMediaOp) return;
        if (this._isOpen) {
          this.pauseOwner = null;
          this._userToggledPlayback = true;
        }
      };
      this._boundOnPause = () => {
        if (this._programmaticMediaOp) return;
        if (this._isOpen) {
          this.pauseOwner = null;
          this._userToggledPlayback = true;
        }
      };
      this._boundDocKeydown = (e) => {
        if (this._isOpen && e.key === "Escape") {
          e.preventDefault();
          if (typeof e.stopPropagation === "function") e.stopPropagation();
          this.close({ restoreFocus: true });
        }
      };

      if (this.video) {
        this.attachVideo(this.video);
      }
      if (this.doc && typeof this.doc.addEventListener === "function") {
        this.doc.addEventListener("keydown", this._boundDocKeydown, true);
      }
    }

    configure(patch) {
      if (!patch || typeof patch !== "object") return;
      if (patch.uiLocale !== undefined) this.uiLocale = resolveUiLocale(patch.uiLocale);
      if (patch.hoverLookup !== undefined) {
        this.hoverLookup = Boolean(patch.hoverLookup);
        if (!this.hoverLookup) this.cancelPendingHover();
      }
      if (Number.isFinite(patch.hoverDelayMs)) this.hoverDelayMs = Math.max(0, patch.hoverDelayMs);
      if (patch.pauseOnLookup !== undefined) this.pauseOnLookup = Boolean(patch.pauseOnLookup);
      if (patch.theme === "light" || patch.theme === "dark") {
        this.theme = patch.theme;
        if (this._cardEl) this._cardEl.setAttribute("data-theme", this.theme);
      }
      if (patch.video !== undefined) this.attachVideo(patch.video);
    }

    attachVideo(video) {
      if (this.video && typeof this.video.removeEventListener === "function") {
        this.video.removeEventListener("play", this._boundOnPlay);
        this.video.removeEventListener("pause", this._boundOnPause);
      }
      this.video = video || null;
      if (this.video && typeof this.video.addEventListener === "function") {
        this.video.addEventListener("play", this._boundOnPlay);
        this.video.addEventListener("pause", this._boundOnPause);
      }
    }

    cancelPendingHover() {
      if (this._hoverTimer !== null) {
        clearTimeout(this._hoverTimer);
        this._hoverTimer = null;
      }
      this._pendingHoverEl = null;
    }

    _acquirePauseOwnership() {
      if (!this.pauseOnLookup || !this.video) return;
      if (this.pauseOwner === "dictionary") return;
      if (!this.video.paused && !this.video.ended && typeof this.video.pause === "function") {
        this._userToggledPlayback = false;
        this.pauseOwner = "dictionary";
        this._programmaticMediaOp = true;
        try {
          this.video.pause();
        } finally {
          this._programmaticMediaOp = false;
        }
      } else {
        this.pauseOwner = null;
      }
    }

    _releasePauseOwnership() {
      const shouldResume =
        this.pauseOwner === "dictionary" &&
        !this._userToggledPlayback &&
        this.video &&
        this.video.paused &&
        !this.video.ended &&
        typeof this.video.play === "function";

      this.pauseOwner = null;
      this._userToggledPlayback = false;

      if (shouldResume) {
        this._programmaticMediaOp = true;
        try {
          const maybePromise = this.video.play();
          if (maybePromise && typeof maybePromise.catch === "function") {
            maybePromise.catch(() => {});
          }
        } finally {
          this._programmaticMediaOp = false;
        }
      }
    }

    _getCache(cacheKey) {
      if (!this._cache.has(cacheKey)) return undefined;
      const val = this._cache.get(cacheKey);
      this._cache.delete(cacheKey);
      this._cache.set(cacheKey, val);
      return val;
    }

    _setCache(cacheKey, val) {
      if (this._cache.has(cacheKey)) {
        this._cache.delete(cacheKey);
      } else if (this._cache.size >= this.maxCacheEntries) {
        const oldestKey = this._cache.keys().next().value;
        this._cache.delete(oldestKey);
      }
      this._cache.set(cacheKey, val);
    }

    async _fetchDictionaryEntry(word, sourceLang) {
      const baseLang = normalizeLangBase(sourceLang) || "en";
      const key = normalizeCacheKey(baseLang, word);
      const cached = this._getCache(key);
      if (cached !== undefined) {
        return cached;
      }

      let result = null;
      if (this.lookupWordAdapter) {
        result = await this.lookupWordAdapter(word, baseLang);
      } else if (baseLang === "en") {
        if (this.sendMessageFn) {
          try {
            const bridged = await this.sendMessageFn({
              type: "SWIPELATE_DICT_LOOKUP",
              word: word.trim(),
              lang: baseLang,
            });
            if (bridged && bridged.entry) {
              result = bridged.entry;
            } else if (Array.isArray(bridged)) {
              result = parseFreeDictionaryResponse(bridged);
            }
          } catch {
            // Fall through to direct fetch when background worker does not handle lookup.
          }
        }
        if (!result && this.fetchFn) {
          const url = FREE_DICT_ENDPOINT + encodeURIComponent(word.trim().toLowerCase());
          const res = await this.fetchFn(url);
          if (res && res.ok) {
            const data = await res.json();
            result = parseFreeDictionaryResponse(data);
          }
        }
      }

      const normalized = result
        ? {
            word: result.word || word,
            phonetic: result.phonetic || "",
            audioUrl: sanitizeAudioUrl(result.audioUrl || ""),
            definitions: Array.isArray(result.definitions) ? result.definitions : [],
          }
        : null;

      this._setCache(key, normalized);
      return normalized;
    }

    async _translateWord(word, sourceLang, targetLang, contextSentence) {
      const cleanWord = String(word || "").trim();
      if (!cleanWord) return "";
      const from = normalizeLangBase(sourceLang) || "auto";
      const to = String(targetLang || "vi").trim() || "vi";

      if (this.translateWordAdapter) {
        const out = await this.translateWordAdapter(cleanWord, {
          from,
          to,
          contextSentence: contextSentence || "",
        });
        return typeof out === "string" ? out.trim() : out && typeof out.text === "string" ? out.text.trim() : "";
      }

      if (this.sendMessageFn) {
        try {
          const resp = await this.sendMessageFn({
            type: "SWIPELATE_DICT_TRANSLATE",
            word: cleanWord,
            from,
            to,
            contextSentence: contextSentence || "",
          });
          if (resp && typeof resp.translation === "string") {
            return resp.translation.trim();
          }
          if (resp && typeof resp.text === "string") {
            return resp.text.trim();
          }
        } catch {}
      }

      return "";
    }

    /**
     * Renders interactive clickable words into `container` using ONLY
     * `document.createElement`, `document.createTextNode`, and `textContent`.
     * Uses roving `tabindex` so only one word sits in the page's Tab order.
     */
    renderInteractiveCue(container, cueText, options) {
      if (!container || !this.doc) return [];
      const opts = options || {};
      const sourceLang = opts.sourceLang || "en";
      const targetLang = opts.targetLang || "vi";
      const contextSentence = opts.contextSentence !== undefined ? opts.contextSentence : cueText;

      this.cancelPendingHover();
      clearChildren(container);
      container.classList.add("sw-dict-cue");
      this._activeCueContainer = container;
      this._wordButtons = [];
      this._activeWordIdx = 0;

      const tokens = tokenizeCueText(cueText, sourceLang, opts);
      let wordIndex = 0;

      for (const token of tokens) {
        if (!token.isWord) {
          container.appendChild(this.doc.createTextNode(token.text));
          continue;
        }

        const idx = wordIndex++;
        const btn = this.doc.createElement("button");
        btn.type = "button";
        btn.className = "sw-dict-word";
        btn.textContent = token.text;
        btn.setAttribute("data-word", token.word);
        btn.setAttribute("data-word-index", String(idx));
        btn.tabIndex = idx === 0 ? 0 : -1;

        const openPayload = () => ({
          word: token.word,
          sourceLang,
          targetLang,
          contextSentence,
          triggerEl: btn,
          anchorRect: typeof btn.getBoundingClientRect === "function" ? btn.getBoundingClientRect() : null,
        });

        btn.addEventListener("click", (e) => {
          e.preventDefault();
          if (typeof e.stopPropagation === "function") e.stopPropagation();
          this.cancelPendingHover();
          this._setRovingFocusIndex(idx, false);
          this.openWord(openPayload());
        });

        btn.addEventListener("mouseenter", () => {
          if (!this.hoverLookup) return;
          this.cancelPendingHover();
          this._pendingHoverEl = btn;
          this._hoverTimer = setTimeout(() => {
            this._hoverTimer = null;
            if (this._pendingHoverEl !== btn) return;
            this._pendingHoverEl = null;
            this._setRovingFocusIndex(idx, false);
            this.openWord(openPayload());
          }, this.hoverDelayMs);
        });

        btn.addEventListener("mouseleave", () => {
          if (this._pendingHoverEl === btn) {
            this.cancelPendingHover();
          }
        });

        btn.addEventListener("keydown", (e) => {
          if (e.key === "ArrowRight") {
            e.preventDefault();
            if (typeof e.stopPropagation === "function") e.stopPropagation();
            this._setRovingFocusIndex(Math.min(this._wordButtons.length - 1, idx + 1), true);
          } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            if (typeof e.stopPropagation === "function") e.stopPropagation();
            this._setRovingFocusIndex(Math.max(0, idx - 1), true);
          } else if (e.key === "Home") {
            e.preventDefault();
            if (typeof e.stopPropagation === "function") e.stopPropagation();
            this._setRovingFocusIndex(0, true);
          } else if (e.key === "End") {
            e.preventDefault();
            if (typeof e.stopPropagation === "function") e.stopPropagation();
            this._setRovingFocusIndex(Math.max(0, this._wordButtons.length - 1), true);
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (typeof e.stopPropagation === "function") e.stopPropagation();
            this.cancelPendingHover();
            this._setRovingFocusIndex(idx, false);
            this.openWord(openPayload());
          } else if (e.key === "Escape" && this._isOpen) {
            e.preventDefault();
            if (typeof e.stopPropagation === "function") e.stopPropagation();
            this.close({ restoreFocus: true });
          }
        });

        this._wordButtons.push(btn);
        container.appendChild(btn);
      }

      return this._wordButtons;
    }

    _setRovingFocusIndex(nextIdx, focusElement) {
      if (this._wordButtons.length === 0) return;
      const clamped = Math.max(0, Math.min(this._wordButtons.length - 1, nextIdx));
      this._activeWordIdx = clamped;
      for (let i = 0; i < this._wordButtons.length; i++) {
        this._wordButtons[i].tabIndex = i === clamped ? 0 : -1;
      }
      if (focusElement && typeof this._wordButtons[clamped].focus === "function") {
        this._wordButtons[clamped].focus();
      }
    }

    _ensureCardElement() {
      if (this._cardEl && this._cardEl.isConnected) return this._cardEl;
      if (!this.doc) return null;

      const card = this.doc.createElement("section");
      card.className = "sw-dict-card";
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-modal", "false");
      card.setAttribute("aria-label", tr(this.uiLocale, "dictionary.title"));
      card.setAttribute("data-theme", this.theme);
      card.hidden = true;

      // Prevent YouTube global shortcuts from firing while interacting inside the card.
      card.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          if (typeof e.stopPropagation === "function") e.stopPropagation();
          this.close({ restoreFocus: true });
          return;
        }
        if (typeof e.stopPropagation === "function") e.stopPropagation();
      });

      this._cardEl = card;
      this._attachCard();
      return card;
    }

    // Only descendants of the fullscreen element are painted while the player is fullscreen.
    _attachCard() {
      const card = this._cardEl;
      if (!card) return;
      const fs = this.doc.fullscreenElement || this.doc.webkitFullscreenElement || null;
      const fsHost = fs && String(fs.tagName || "").toUpperCase() !== "VIDEO" ? fs : null;
      const host = fsHost || this._mountHost || this.doc.body || this.doc.documentElement;
      if (host && card.parentNode !== host) host.appendChild(card);
    }

    _positionCard(anchorRect) {
      const card = this._cardEl;
      if (!card) return;
      this._attachCard();
      const vw = Number(this.win && this.win.innerWidth) || 360;
      const vh = Number(this.win && this.win.innerHeight) || 240;
      const rect = typeof card.getBoundingClientRect === "function" ? card.getBoundingClientRect() : { width: 320, height: 220 };
      const cardSize = {
        width: rect.width || 320,
        height: rect.height || 220,
      };
      const pos = computeCardPosition(anchorRect || { left: 16, right: 80, top: vh - 80, bottom: vh - 50 }, cardSize, {
        width: vw,
        height: vh,
      });
      card.style.left = `${pos.left}px`;
      card.style.top = `${pos.top}px`;
    }

    async _checkSaved(word, targetLang) {
      if (this.hasSavedCard) {
        try {
          return Boolean(await this.hasSavedCard(word, targetLang));
        } catch {
          return false;
        }
      }
      if (this.vocabStore && typeof this.vocabStore.hasCard === "function") {
        try {
          return Boolean(await this.vocabStore.hasCard(targetLang, word));
        } catch {
          return false;
        }
      }
      return false;
    }

    async _saveToVocab(state, editedBack) {
      const videoCtx = this.getVideoContext ? this.getVideoContext() : {};
      const videoUrl = buildTimestampedYoutubeUrl(
        videoCtx && videoCtx.videoId,
        videoCtx && videoCtx.currentTimeSec,
        this.win && this.win.location ? this.win.location.href : ""
      );
      const detail = formatSummaryDetail(state.entry, state.contextSentence, videoUrl);
      const payload = {
        front: state.word,
        back: String(editedBack ?? state.translation ?? "").trim(),
        detail,
        from: normalizeLangBase(state.sourceLang) || "en",
        to: state.targetLang || "vi",
      };

      if (this.onSaveCard) {
        return await this.onSaveCard(payload);
      }
      if (this.vocabStore && typeof this.vocabStore.saveCard === "function") {
        return await this.vocabStore.saveCard(payload, { allowUpdate: Boolean(state.saved) });
      }
      return { status: "saved", card: payload };
    }

    async _undoSaved(state, saveResult) {
      if (this.onUndoSave) {
        return await this.onUndoSave(state, saveResult);
      }
      if (this.vocabStore && typeof this.vocabStore.undoSave === "function") {
        const key =
          (saveResult && saveResult.card && saveResult.card.key) ||
          (this.vocabStore.normalizeCardKey
            ? this.vocabStore.normalizeCardKey(state.targetLang || "vi", state.word)
            : `${String(state.targetLang || "vi").toLowerCase()}|${state.word.toLowerCase()}`);
        return await this.vocabStore.undoSave(key);
      }
      return null;
    }

    _renderCard(state) {
      const card = this._ensureCardElement();
      if (!card || !this.doc) return;
      clearChildren(card);
      card.setAttribute("data-theme", this.theme);
      card.hidden = false;

      // Header
      const header = this.doc.createElement("div");
      header.className = "sw-dict-header";

      const headMain = this.doc.createElement("div");
      headMain.className = "sw-dict-head-main";

      const wordRow = this.doc.createElement("div");
      wordRow.className = "sw-dict-word-row";

      const title = this.doc.createElement("h2");
      title.className = "sw-dict-headword";
      title.textContent = state.entry && state.entry.word ? state.entry.word : state.word;
      wordRow.appendChild(title);

      if (state.entry && state.entry.phonetic) {
        const phonetic = this.doc.createElement("span");
        phonetic.className = "sw-dict-phonetic";
        phonetic.textContent = state.entry.phonetic;
        wordRow.appendChild(phonetic);
      }
      headMain.appendChild(wordRow);
      header.appendChild(headMain);

      const headerActions = this.doc.createElement("div");
      headerActions.className = "sw-dict-header-actions";

      if (state.entry && state.entry.audioUrl) {
        const audioBtn = this.doc.createElement("button");
        audioBtn.type = "button";
        audioBtn.className = "sw-dict-icon-btn sw-dict-audio-btn";
        audioBtn.textContent = tr(this.uiLocale, "dictionary.speak");
        audioBtn.setAttribute("aria-label", tr(this.uiLocale, "dictionary.speak"));
        audioBtn.addEventListener("click", () => {
          try {
            const AudioCtor = this.win && this.win.Audio ? this.win.Audio : typeof Audio !== "undefined" ? Audio : null;
            if (!AudioCtor) return;
            const audio = new AudioCtor(state.entry.audioUrl);
            const p = audio.play();
            if (p && typeof p.catch === "function") p.catch(() => {});
          } catch {}
        });
        headerActions.appendChild(audioBtn);
      }

      const closeBtn = this.doc.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "sw-dict-icon-btn sw-dict-close-btn";
      closeBtn.textContent = "✕";
      closeBtn.setAttribute("aria-label", tr(this.uiLocale, "dictionary.close"));
      closeBtn.addEventListener("click", () => this.close({ restoreFocus: true }));
      headerActions.appendChild(closeBtn);

      header.appendChild(headerActions);
      card.appendChild(header);

      if (state.loading) {
        const loadingEl = this.doc.createElement("div");
        loadingEl.className = "sw-dict-status";
        loadingEl.textContent = tr(this.uiLocale, "dictionary.loading");
        card.appendChild(loadingEl);
      }

      // Translation / fallback section
      const hasDefinitions = Boolean(state.entry && Array.isArray(state.entry.definitions) && state.entry.definitions.length > 0);
      if (state.translation || (!state.loading && !hasDefinitions)) {
        const transBox = this.doc.createElement("div");
        transBox.className = "sw-dict-trans-box";

        const labelRow = this.doc.createElement("div");
        labelRow.className = "sw-dict-trans-label-row";
        const badge = this.doc.createElement("span");
        badge.className = "sw-dict-badge";
        badge.textContent = tr(this.uiLocale, "dictionary.translationLabel");
        labelRow.appendChild(badge);
        transBox.appendChild(labelRow);

        const transText = this.doc.createElement("div");
        transText.className = "sw-dict-trans-text";
        transText.textContent = state.translation || tr(this.uiLocale, "dictionary.noDefinition");
        transBox.appendChild(transText);

        if (!state.loading && !hasDefinitions) {
          const note = this.doc.createElement("div");
          note.className = "sw-dict-fallback-note";
          note.textContent = tr(this.uiLocale, "dictionary.fallbackTranslationNote");
          transBox.appendChild(note);
        }
        card.appendChild(transBox);
      }

      // Dictionary meanings
      if (hasDefinitions) {
        const meaningsEl = this.doc.createElement("div");
        meaningsEl.className = "sw-dict-meanings";
        for (const meaning of state.entry.definitions) {
          const block = this.doc.createElement("div");
          block.className = "sw-dict-meaning";

          if (meaning.pos) {
            const pos = this.doc.createElement("span");
            pos.className = "sw-dict-pos";
            pos.textContent = meaning.pos;
            block.appendChild(pos);
          }

          const list = this.doc.createElement("ul");
          list.className = "sw-dict-def-list";
          for (const term of meaning.terms || []) {
            const li = this.doc.createElement("li");
            li.className = "sw-dict-def-item";
            li.textContent = term.definition;
            if (term.example) {
              const ex = this.doc.createElement("p");
              ex.className = "sw-dict-example";
              ex.textContent = term.example;
              li.appendChild(ex);
            }
            list.appendChild(li);
          }
          block.appendChild(list);
          meaningsEl.appendChild(block);
        }
        card.appendChild(meaningsEl);
      }

      if (state.contextSentence) {
        const ctxEl = this.doc.createElement("div");
        ctxEl.className = "sw-dict-context";
        ctxEl.textContent = state.contextSentence;
        card.appendChild(ctxEl);
      }

      // Save flashcard controls
      const saveRow = this.doc.createElement("div");
      saveRow.className = "sw-dict-save-row";

      const meaningInput = this.doc.createElement("input");
      meaningInput.type = "text";
      meaningInput.className = "sw-dict-meaning-input";
      meaningInput.placeholder = tr(this.uiLocale, "dictionary.meaningPlaceholder");
      meaningInput.value = state.editedBack !== undefined ? state.editedBack : state.translation || "";
      meaningInput.addEventListener("input", () => {
        state.editedBack = meaningInput.value;
      });
      saveRow.appendChild(meaningInput);

      const actions = this.doc.createElement("div");
      actions.className = "sw-dict-actions";

      const saveBtn = this.doc.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = `sw-dict-btn ${state.saved ? "sw-dict-btn--saved" : "sw-dict-btn--primary"}`;
      saveBtn.textContent = state.saved
        ? tr(this.uiLocale, "dictionary.savedWord")
        : tr(this.uiLocale, "dictionary.saveWord");

      const feedback = this.doc.createElement("span");
      feedback.className = "sw-dict-feedback";
      if (state.feedback) feedback.textContent = state.feedback;

      const undoBtn = this.doc.createElement("button");
      undoBtn.type = "button";
      undoBtn.className = "sw-dict-btn sw-dict-undo-btn";
      undoBtn.textContent = tr(this.uiLocale, "dictionary.undoSave");
      undoBtn.hidden = !state.canUndo;

      saveBtn.addEventListener("click", async () => {
        saveBtn.disabled = true;
        try {
          const res = await this._saveToVocab(state, meaningInput.value);
          state.lastSaveResult = res;
          if (res && res.alreadySaved) {
            state.saved = true;
            state.canUndo = false;
            state.feedback = tr(this.uiLocale, "dictionary.alreadySaved");
          } else {
            state.saved = true;
            state.canUndo = true;
            state.feedback = tr(this.uiLocale, "dictionary.savedWord");
          }
          saveBtn.className = "sw-dict-btn sw-dict-btn--saved";
          saveBtn.textContent = tr(this.uiLocale, "dictionary.savedWord");
          undoBtn.hidden = !state.canUndo;
          feedback.textContent = state.feedback;
        } catch (err) {
          feedback.textContent = err && err.message ? err.message : tr(this.uiLocale, "dictionary.lookupError");
        } finally {
          saveBtn.disabled = false;
        }
      });

      undoBtn.addEventListener("click", async () => {
        undoBtn.disabled = true;
        try {
          await this._undoSaved(state, state.lastSaveResult);
          state.saved = false;
          state.canUndo = false;
          state.feedback = "";
          saveBtn.className = "sw-dict-btn sw-dict-btn--primary";
          saveBtn.textContent = tr(this.uiLocale, "dictionary.saveWord");
          undoBtn.hidden = true;
          feedback.textContent = "";
        } finally {
          undoBtn.disabled = false;
        }
      });

      actions.appendChild(saveBtn);
      actions.appendChild(undoBtn);
      actions.appendChild(feedback);
      saveRow.appendChild(actions);
      card.appendChild(saveRow);

      // External Cambridge & Oxford links
      const links = buildDictionaryLinks(state.word, state.sourceLang, state.targetLang);
      const linksEl = this.doc.createElement("div");
      linksEl.className = "sw-dict-links";

      const camLink = this.doc.createElement("a");
      camLink.className = "sw-dict-ext-link";
      camLink.href = links.cambridge;
      camLink.target = "_blank";
      camLink.rel = "noopener noreferrer";
      camLink.textContent = tr(this.uiLocale, "dictionary.openCambridge");
      linksEl.appendChild(camLink);

      const oxLink = this.doc.createElement("a");
      oxLink.className = "sw-dict-ext-link";
      oxLink.href = links.oxford;
      oxLink.target = "_blank";
      oxLink.rel = "noopener noreferrer";
      oxLink.textContent = tr(this.uiLocale, "dictionary.openOxford");
      linksEl.appendChild(oxLink);

      card.appendChild(linksEl);
      this._positionCard(state.anchorRect);
    }

    async openWord(params) {
      const p = params || {};
      const word = String(p.word || "").trim();
      if (!word) return null;

      const sourceLang = p.sourceLang || "en";
      const targetLang = p.targetLang || "vi";
      const contextSentence = p.contextSentence || "";

      const reqId = ++this._requestSeq;
      this._isOpen = true;
      if (this._activeTriggerEl && this._activeTriggerEl.classList) {
        this._activeTriggerEl.classList.remove("sw-dict-word--active");
      }
      this._activeTriggerEl = p.triggerEl || null;
      if (this._activeTriggerEl && this._activeTriggerEl.classList) {
        this._activeTriggerEl.classList.add("sw-dict-word--active");
      }

      this._acquirePauseOwnership();

      const state = {
        word,
        sourceLang,
        targetLang,
        contextSentence,
        anchorRect: p.anchorRect || (p.triggerEl && p.triggerEl.getBoundingClientRect ? p.triggerEl.getBoundingClientRect() : null),
        loading: true,
        entry: null,
        translation: "",
        editedBack: undefined,
        saved: false,
        canUndo: false,
        feedback: "",
        lastSaveResult: null,
      };
      this._currentState = state;
      this._renderCard(state);
      if (this.onStateChange) this.onStateChange({ open: true, state });

      const [entrySettled, transSettled, savedSettled] = await Promise.allSettled([
        this._fetchDictionaryEntry(word, sourceLang),
        this._translateWord(word, sourceLang, targetLang, contextSentence),
        this._checkSaved(word, targetLang),
      ]);

      // Monotonic request guard: discard stale late responses.
      if (reqId !== this._requestSeq || !this._isOpen) {
        return null;
      }

      state.loading = false;
      state.entry = entrySettled.status === "fulfilled" ? entrySettled.value : null;
      state.translation = transSettled.status === "fulfilled" ? transSettled.value || "" : "";
      if (state.editedBack === undefined && state.translation) {
        state.editedBack = state.translation;
      }
      state.saved = savedSettled.status === "fulfilled" ? Boolean(savedSettled.value) : false;

      this._renderCard(state);
      if (this.onStateChange) this.onStateChange({ open: true, state });
      return state;
    }

    close(options) {
      const opts = options || {};
      this.cancelPendingHover();
      this._requestSeq += 1;
      const wasOpen = this._isOpen;
      this._isOpen = false;
      this._currentState = null;

      if (this._cardEl) {
        this._cardEl.hidden = true;
      }

      const trigger = this._activeTriggerEl;
      if (trigger && trigger.classList) {
        trigger.classList.remove("sw-dict-word--active");
      }
      this._activeTriggerEl = null;

      this._releasePauseOwnership();

      if (opts.restoreFocus && trigger && trigger.isConnected && typeof trigger.focus === "function") {
        trigger.focus();
      }
      if (wasOpen && this.onStateChange) {
        this.onStateChange({ open: false, state: null });
      }
    }

    destroy() {
      this.close({ restoreFocus: false });
      this.attachVideo(null);
      if (this.doc && typeof this.doc.removeEventListener === "function") {
        this.doc.removeEventListener("keydown", this._boundDocKeydown, true);
      }
      if (this._cardEl && this._cardEl.parentNode) {
        this._cardEl.parentNode.removeChild(this._cardEl);
      }
      this._cardEl = null;
      this._wordButtons = [];
      this._cache.clear();
    }
  }

  const api = {
    DEFAULT_HOVER_DELAY_MS,
    MAX_CACHE_ENTRIES,
    FREE_DICT_ENDPOINT,
    normalizeCacheKey,
    tokenizeCueText,
    parseFreeDictionaryResponse,
    buildDictionaryLinks,
    buildTimestampedYoutubeUrl,
    computeCardPosition,
    DictionaryController,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.dictionary = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
