// Swipelate YouTube Extension — Interactive Virtualized Transcript & Time Alignment.
((root) => {
  "use strict";

  const MAX_RENDERED_ROWS = 150;
  const DEFAULT_ROW_HEIGHT = 64;
  const DEFAULT_OVERSCAN = 8;
  const DEFAULT_SEARCH_DEBOUNCE_MS = 150;

  function normalizeCueList(cues) {
    if (!Array.isArray(cues)) return [];
    const out = [];
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      if (!c || typeof c !== "object") continue;
      const start = Number(c.start);
      const end = Number(c.end);
      const text = typeof c.text === "string" ? c.text.trim() : "";
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !text) continue;
      out.push({
        id: c.id !== undefined && c.id !== null ? String(c.id) : `cue:${i}:${start}-${end}`,
        start,
        end,
        text,
      });
    }
    out.sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));
    return out;
  }

  /**
   * Aligns original and translated cues using time-interval overlap (never blind index zipping).
   * Each translated cue is matched to the original cue with the largest interval overlap.
   * Unmatched translated cues (falling purely in original gaps) are preserved in chronological order.
   */
  function alignCues(originalCues, translatedCues) {
    const orig = normalizeCueList(originalCues);
    const trans = normalizeCueList(translatedCues);

    if (orig.length === 0 && trans.length === 0) return [];

    if (orig.length === 0) {
      return trans.map((t, idx) => ({
        id: `aligned:t:${idx}:${t.start}-${t.end}`,
        start: t.start,
        end: t.end,
        originalText: "",
        translatedText: t.text,
        originalCueId: null,
        translatedCueIds: [t.id],
      }));
    }

    if (trans.length === 0) {
      return orig.map((o, idx) => ({
        id: `aligned:o:${idx}:${o.start}-${o.end}`,
        start: o.start,
        end: o.end,
        originalText: o.text,
        translatedText: "",
        originalCueId: o.id,
        translatedCueIds: [],
      }));
    }

    const assignedTrans = new Array(orig.length);
    for (let i = 0; i < orig.length; i++) assignedTrans[i] = [];
    const unmatchedTrans = [];

    let origStartIdx = 0;
    for (let j = 0; j < trans.length; j++) {
      const t = trans[j];
      while (origStartIdx < orig.length && orig[origStartIdx].end <= t.start) {
        origStartIdx += 1;
      }

      let bestIdx = -1;
      let bestOverlap = 0;
      for (let i = origStartIdx; i < orig.length && orig[i].start < t.end; i++) {
        const o = orig[i];
        const overlap = Math.min(o.end, t.end) - Math.max(o.start, t.start);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestIdx = i;
        }
      }

      if (bestIdx !== -1) {
        assignedTrans[bestIdx].push(t);
      } else {
        unmatchedTrans.push(t);
      }
    }

    const rows = [];
    for (let i = 0; i < orig.length; i++) {
      const o = orig[i];
      const matched = assignedTrans[i];
      rows.push({
        id: `aligned:${o.id}`,
        start: o.start,
        end: o.end,
        originalText: o.text,
        translatedText: matched.map((m) => m.text).join(" "),
        originalCueId: o.id,
        translatedCueIds: matched.map((m) => m.id),
      });
    }

    for (let j = 0; j < unmatchedTrans.length; j++) {
      const t = unmatchedTrans[j];
      rows.push({
        id: `aligned:gap:${t.id}`,
        start: t.start,
        end: t.end,
        originalText: "",
        translatedText: t.text,
        originalCueId: null,
        translatedCueIds: [t.id],
      });
    }

    rows.sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));
    return rows;
  }

  function stripVietnameseDiacritics(str) {
    if (typeof str !== "string") return "";
    return str
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\u0111/g, "d")
      .replace(/\u0110/g, "D");
  }

  function normalizeSearchText(str, diacriticInsensitive) {
    const base = typeof str === "string" ? str : "";
    const normalized = diacriticInsensitive ? stripVietnameseDiacritics(base) : base;
    return normalized.toLowerCase();
  }

  function searchRows(rows, query, options) {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const qRaw = typeof query === "string" ? query.trim() : "";
    if (!qRaw) return [];
    const opts = options || {};
    const diacriticInsensitive = opts.diacriticInsensitive !== false;
    const includeOriginal = opts.includeOriginal !== false;
    const includeTranslation = opts.includeTranslation !== false;

    const q = normalizeSearchText(qRaw, diacriticInsensitive);
    if (!q) return [];

    const matches = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const origMatch =
        includeOriginal &&
        row.originalText &&
        normalizeSearchText(row.originalText, diacriticInsensitive).includes(q);
      const transMatch =
        includeTranslation &&
        row.translatedText &&
        normalizeSearchText(row.translatedText, diacriticInsensitive).includes(q);
      if (origMatch || transMatch) {
        matches.push(i);
      }
    }
    return matches;
  }

  function formatTimestamp(ms) {
    const safeMs = Math.max(0, Math.floor(Number(ms) || 0));
    const totalSec = Math.floor(safeMs / 1000);
    const hours = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return hours > 0 ? `${hours}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  }

  function formatSrtTime(ms, decimalSep) {
    const safeMs = Math.max(0, Math.floor(Number(ms) || 0));
    const millis = safeMs % 1000;
    const totalSec = Math.floor(safeMs / 1000);
    const hours = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const p2 = (n) => String(n).padStart(2, "0");
    const p3 = (n) => String(n).padStart(3, "0");
    return `${p2(hours)}:${p2(mins)}:${p2(secs)}${decimalSep}${p3(millis)}`;
  }

  function formatRowTextLines(row, opts) {
    const o = opts || {};
    const showOrig = o.showOriginal !== false;
    const showTrans = o.showTranslation !== false;
    const lines = [];
    if (showOrig && row.originalText) lines.push(row.originalText);
    if (showTrans && row.translatedText) lines.push(row.translatedText);
    if (lines.length === 0) {
      if (row.translatedText) lines.push(row.translatedText);
      else if (row.originalText) lines.push(row.originalText);
    }
    return lines.join("\n");
  }

  function exportSrt(rows, opts) {
    if (!Array.isArray(rows) || rows.length === 0) return "";
    const blocks = [];
    let index = 1;
    for (const row of rows) {
      const body = formatRowTextLines(row, opts);
      if (!body) continue;
      blocks.push(`${index}\n${formatSrtTime(row.start, ",")} --> ${formatSrtTime(row.end, ",")}\n${body}`);
      index += 1;
    }
    return blocks.join("\n\n") + (blocks.length ? "\n" : "");
  }

  function exportVtt(rows, opts) {
    if (!Array.isArray(rows) || rows.length === 0) return "WEBVTT\n\n";
    const blocks = ["WEBVTT"];
    for (const row of rows) {
      const body = formatRowTextLines(row, opts);
      if (!body) continue;
      blocks.push(`${formatSrtTime(row.start, ".")} --> ${formatSrtTime(row.end, ".")}\n${body}`);
    }
    return blocks.join("\n\n") + "\n";
  }

  function exportTxt(rows, opts) {
    if (!Array.isArray(rows) || rows.length === 0) return "";
    const lines = [];
    for (const row of rows) {
      const body = formatRowTextLines(row, opts);
      if (!body) continue;
      lines.push(`[${formatTimestamp(row.start)}] ${body.replace(/\n/g, " | ")}`);
    }
    return lines.join("\n") + (lines.length ? "\n" : "");
  }

  /**
   * Computes the virtualized slice [startIndex, endIndex) strictly bounded to <= MAX_RENDERED_ROWS.
   */
  function computeVisibleRange(totalRows, scrollTop, viewportHeight, rowHeight, overscan) {
    const count = Math.max(0, Math.floor(totalRows || 0));
    if (count === 0) return { startIndex: 0, endIndex: 0, offsetY: 0 };

    const safeRowH = Math.max(16, Number(rowHeight) || DEFAULT_ROW_HEIGHT);
    const safeViewportH = Math.max(safeRowH, Number(viewportHeight) || safeRowH * 6);
    const safeScrollTop = Math.max(0, Number(scrollTop) || 0);
    const safeOverscan = Math.max(0, Math.floor(overscan !== undefined ? overscan : DEFAULT_OVERSCAN));

    const firstVisible = Math.floor(safeScrollTop / safeRowH);
    const visibleCount = Math.max(1, Math.ceil(safeViewportH / safeRowH));

    let startIndex = Math.max(0, firstVisible - safeOverscan);
    let endIndex = Math.min(count, firstVisible + visibleCount + safeOverscan);

    if (endIndex - startIndex > MAX_RENDERED_ROWS) {
      const maxEnd = Math.min(count, firstVisible + Math.min(visibleCount, MAX_RENDERED_ROWS));
      const extra = Math.max(0, MAX_RENDERED_ROWS - (maxEnd - firstVisible));
      const before = Math.min(safeOverscan, Math.floor(extra / 2));
      startIndex = Math.max(0, firstVisible - before);
      endIndex = Math.min(count, startIndex + MAX_RENDERED_ROWS);
      if (endIndex - startIndex > MAX_RENDERED_ROWS) {
        endIndex = startIndex + MAX_RENDERED_ROWS;
      }
    }

    return {
      startIndex,
      endIndex,
      offsetY: startIndex * safeRowH,
    };
  }

  function findRowIndexAtTime(rows, timeMs) {
    if (!Array.isArray(rows) || rows.length === 0 || !Number.isFinite(timeMs) || timeMs < 0) return -1;
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].start <= timeMs) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo - 1; i >= 0; i--) {
      if (rows[i].end > timeMs) return i;
      if (timeMs - rows[i].end > 60000) break;
    }
    return -1;
  }

  function getLabel(locale, key, vars, fallback) {
    const i18n = root.SwipelateExt && root.SwipelateExt.i18n;
    if (i18n && typeof i18n.t === "function") {
      const res = i18n.t(locale, key, vars);
      if (res && res !== key) return res;
    }
    return fallback;
  }

  function buildHighlightedFragment(doc, text, query, diacriticInsensitive) {
    const frag = doc.createDocumentFragment();
    const raw = typeof text === "string" ? text : "";
    const qRaw = typeof query === "string" ? query.trim() : "";
    if (!raw || !qRaw) {
      frag.appendChild(doc.createTextNode(raw));
      return frag;
    }

    const qNorm = normalizeSearchText(qRaw, diacriticInsensitive);
    if (!qNorm) {
      frag.appendChild(doc.createTextNode(raw));
      return frag;
    }

    // Build mapping from normalized char indices back to original string indices.
    let normStr = "";
    const origStarts = [];
    const origEnds = [];
    const chars = Array.from(raw);
    let cursor = 0;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const nextCursor = cursor + ch.length;
      const mapped = normalizeSearchText(ch, diacriticInsensitive);
      for (let k = 0; k < mapped.length; k++) {
        normStr += mapped[k];
        origStarts.push(cursor);
        origEnds.push(nextCursor);
      }
      cursor = nextCursor;
    }

    let pos = 0;
    let rawCursor = 0;
    let foundAny = false;
    while (pos <= normStr.length - qNorm.length) {
      const hit = normStr.indexOf(qNorm, pos);
      if (hit === -1) break;
      foundAny = true;
      const matchStart = origStarts[hit];
      const matchEnd = origEnds[hit + qNorm.length - 1];
      if (matchStart > rawCursor) {
        frag.appendChild(doc.createTextNode(raw.slice(rawCursor, matchStart)));
      }
      const mark = doc.createElement("mark");
      mark.className = "sw-tr-mark";
      mark.textContent = raw.slice(matchStart, matchEnd);
      frag.appendChild(mark);
      rawCursor = matchEnd;
      pos = hit + qNorm.length;
    }

    if (!foundAny) {
      frag.appendChild(doc.createTextNode(raw));
    } else if (rawCursor < raw.length) {
      frag.appendChild(doc.createTextNode(raw.slice(rawCursor)));
    }
    return frag;
  }

  class TranscriptPanel {
    constructor(options) {
      const opts = options || {};
      this.doc = opts.document || root.document;
      this.locale = opts.locale === "en" ? "en" : "vi";
      this.placement = opts.placement === "overlay" ? "overlay" : "side";
      this.compact = Boolean(opts.compact);
      this.theme = opts.theme === "light" ? "light" : "dark";
      this.rowHeight = Math.max(24, Number(opts.rowHeight) || DEFAULT_ROW_HEIGHT);
      this.overscan = Math.max(0, Number(opts.overscan !== undefined ? opts.overscan : DEFAULT_OVERSCAN));
      this.searchDebounceMs = Number.isFinite(opts.searchDebounceMs)
        ? opts.searchDebounceMs
        : DEFAULT_SEARCH_DEBOUNCE_MS;

      this.video = opts.video || null;
      this.onSeek = typeof opts.onSeek === "function" ? opts.onSeek : null;
      this.onClose = typeof opts.onClose === "function" ? opts.onClose : null;
      this.onCopy = typeof opts.onCopy === "function" ? opts.onCopy : null;
      this.onDownload = typeof opts.onDownload === "function" ? opts.onDownload : null;

      this.rows = [];
      this.activeIndex = -1;
      this.showOriginal = opts.showOriginal !== false;
      this.showTranslation = opts.showTranslation !== false;
      this.diacriticInsensitive = opts.diacriticInsensitive !== false;
      this.isPartial = Boolean(opts.isPartial);
      this.autoScrollEnabled = true;
      this.userScrolledAway = false;

      this.searchQuery = "";
      this.searchMatches = [];
      this.activeMatchPos = -1;

      this._searchTimer = null;
      this._programmaticScroll = false;
      this._renderedSlice = { startIndex: 0, endIndex: 0 };

      this._buildDom();
      if (opts.rows) this.setRows(opts.rows, { isPartial: this.isPartial });
      if (opts.container && typeof opts.container.appendChild === "function") {
        opts.container.appendChild(this.el);
      }
    }

    _t(key, vars, fallback) {
      return getLabel(this.locale, key, vars, fallback);
    }

    _buildDom() {
      const doc = this.doc;
      const el = doc.createElement("aside");
      el.className = "sw-tr-panel";
      el.setAttribute("role", "region");
      el.setAttribute("aria-label", this._t("transcript.title", null, "Interactive Transcript"));
      el.dataset.placement = this.placement;
      el.dataset.compact = String(this.compact);
      el.dataset.theme = this.theme;

      // Header
      const header = doc.createElement("div");
      header.className = "sw-tr-header";
      const titleWrap = doc.createElement("div");
      titleWrap.className = "sw-tr-title-wrap";
      const title = doc.createElement("h2");
      title.className = "sw-tr-title";
      title.textContent = this._t("transcript.title", null, "Interactive Transcript");
      const countEl = doc.createElement("span");
      countEl.className = "sw-tr-count";
      titleWrap.appendChild(title);
      titleWrap.appendChild(countEl);

      const headerActions = doc.createElement("div");
      headerActions.className = "sw-tr-header-actions";
      const closeBtn = doc.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "sw-tr-btn sw-tr-close-btn";
      closeBtn.textContent = "×";
      closeBtn.setAttribute("aria-label", this._t("common.close", null, "Close"));
      closeBtn.addEventListener("click", () => {
        if (this.onClose) this.onClose();
      });
      headerActions.appendChild(closeBtn);
      header.appendChild(titleWrap);
      header.appendChild(headerActions);

      // Search bar
      const searchBar = doc.createElement("div");
      searchBar.className = "sw-tr-search-bar";
      const searchRow = doc.createElement("div");
      searchRow.className = "sw-tr-search-row";
      const searchInput = doc.createElement("input");
      searchInput.type = "search";
      searchInput.className = "sw-tr-search-input";
      searchInput.placeholder = this._t("transcript.searchPlaceholder", null, "Search transcript…");
      searchInput.setAttribute("aria-label", this._t("common.search", null, "Search"));

      const diacriticBtn = doc.createElement("button");
      diacriticBtn.type = "button";
      diacriticBtn.className = "sw-tr-btn sw-tr-diacritic-btn";
      diacriticBtn.textContent = "a=á";
      diacriticBtn.title = this.locale === "vi" ? "Bỏ qua dấu tiếng Việt khi tìm" : "Ignore Vietnamese diacritics";
      diacriticBtn.setAttribute("aria-pressed", String(this.diacriticInsensitive));

      searchRow.appendChild(searchInput);
      searchRow.appendChild(diacriticBtn);

      const searchMeta = doc.createElement("div");
      searchMeta.className = "sw-tr-search-meta";
      const matchCountEl = doc.createElement("span");
      matchCountEl.className = "sw-tr-match-count";
      const searchNav = doc.createElement("div");
      searchNav.className = "sw-tr-search-nav";
      const prevMatchBtn = doc.createElement("button");
      prevMatchBtn.type = "button";
      prevMatchBtn.className = "sw-tr-btn sw-tr-prev-match";
      prevMatchBtn.textContent = "▲";
      prevMatchBtn.setAttribute("aria-label", this._t("common.back", null, "Previous"));
      prevMatchBtn.disabled = true;
      const nextMatchBtn = doc.createElement("button");
      nextMatchBtn.type = "button";
      nextMatchBtn.className = "sw-tr-btn sw-tr-next-match";
      nextMatchBtn.textContent = "▼";
      nextMatchBtn.setAttribute("aria-label", this._t("common.next", null, "Next"));
      nextMatchBtn.disabled = true;

      searchNav.appendChild(prevMatchBtn);
      searchNav.appendChild(nextMatchBtn);
      searchMeta.appendChild(matchCountEl);
      searchMeta.appendChild(searchNav);

      searchBar.appendChild(searchRow);
      searchBar.appendChild(searchMeta);

      // Scope notice (shown when transcript is incomplete)
      const scopeNotice = doc.createElement("div");
      scopeNotice.className = "sw-tr-scope-notice";
      scopeNotice.textContent =
        this.locale === "vi"
          ? "Tìm trong phần đã tải (bản chép lời chưa tải hết toàn bộ video)."
          : "Searching loaded portion (transcript is partially loaded).";
      scopeNotice.hidden = !this.isPartial;

      // Virtualized viewport
      const viewport = doc.createElement("div");
      viewport.className = "sw-tr-viewport";
      const spacer = doc.createElement("div");
      spacer.className = "sw-tr-spacer";
      const list = doc.createElement("div");
      list.className = "sw-tr-list";
      const emptyEl = doc.createElement("div");
      emptyEl.className = "sw-tr-empty";
      emptyEl.textContent = this._t("transcript.empty", null, "No transcript data loaded.");
      spacer.appendChild(list);
      viewport.appendChild(spacer);
      viewport.appendChild(emptyEl);

      // Jump to current button
      const jumpBtn = doc.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "sw-tr-btn sw-tr-jump-btn";
      jumpBtn.textContent = this.locale === "vi" ? "Về câu đang phát" : "Jump to current";
      jumpBtn.hidden = true;

      // Footer
      const footer = doc.createElement("div");
      footer.className = "sw-tr-footer";
      const copyBtn = doc.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "sw-tr-btn sw-tr-copy-btn";
      copyBtn.textContent = this._t("transcript.copyAll", null, "Copy all");

      const exportGroup = doc.createElement("div");
      exportGroup.className = "sw-tr-export-group";
      const srtBtn = doc.createElement("button");
      srtBtn.type = "button";
      srtBtn.className = "sw-tr-btn sw-tr-export-srt";
      srtBtn.textContent = ".srt";
      const vttBtn = doc.createElement("button");
      vttBtn.type = "button";
      vttBtn.className = "sw-tr-btn sw-tr-export-vtt";
      vttBtn.textContent = ".vtt";
      const txtBtn = doc.createElement("button");
      txtBtn.type = "button";
      txtBtn.className = "sw-tr-btn sw-tr-export-txt";
      txtBtn.textContent = ".txt";

      exportGroup.appendChild(srtBtn);
      exportGroup.appendChild(vttBtn);
      exportGroup.appendChild(txtBtn);
      footer.appendChild(copyBtn);
      footer.appendChild(exportGroup);

      el.appendChild(header);
      el.appendChild(searchBar);
      el.appendChild(scopeNotice);
      el.appendChild(viewport);
      el.appendChild(jumpBtn);
      el.appendChild(footer);

      // Event wiring
      searchInput.addEventListener("input", () => {
        this._scheduleSearch(searchInput.value);
      });
      diacriticBtn.addEventListener("click", () => {
        this.diacriticInsensitive = !this.diacriticInsensitive;
        diacriticBtn.setAttribute("aria-pressed", String(this.diacriticInsensitive));
        this.runSearchNow(this.searchQuery);
      });
      prevMatchBtn.addEventListener("click", () => this.prevMatch());
      nextMatchBtn.addEventListener("click", () => this.nextMatch());

      viewport.addEventListener("wheel", () => this._markUserScrolledAway(), { passive: true });
      viewport.addEventListener("touchmove", () => this._markUserScrolledAway(), { passive: true });
      viewport.addEventListener("scroll", () => {
        if (!this._programmaticScroll && this.activeIndex >= 0) {
          if (!this._isIndexInViewport(this.activeIndex)) {
            this._markUserScrolledAway();
          }
        }
        this._renderVirtualSlice();
      });

      jumpBtn.addEventListener("click", () => this.jumpToCurrent());

      copyBtn.addEventListener("click", () => {
        const text = exportTxt(this.rows, {
          showOriginal: this.showOriginal,
          showTranslation: this.showTranslation,
        });
        if (this.onCopy) {
          this.onCopy(text);
        } else if (root.navigator && root.navigator.clipboard && typeof root.navigator.clipboard.writeText === "function") {
          root.navigator.clipboard.writeText(text).catch(() => {});
        }
      });

      const handleDownload = (ext) => {
        const content =
          ext === "srt"
            ? exportSrt(this.rows, { showOriginal: this.showOriginal, showTranslation: this.showTranslation })
            : ext === "vtt"
              ? exportVtt(this.rows, { showOriginal: this.showOriginal, showTranslation: this.showTranslation })
              : exportTxt(this.rows, { showOriginal: this.showOriginal, showTranslation: this.showTranslation });
        if (this.onDownload) this.onDownload(ext, content);
      };
      srtBtn.addEventListener("click", () => handleDownload("srt"));
      vttBtn.addEventListener("click", () => handleDownload("vtt"));
      txtBtn.addEventListener("click", () => handleDownload("txt"));

      this.el = el;
      this.refs = {
        title,
        countEl,
        searchInput,
        diacriticBtn,
        matchCountEl,
        prevMatchBtn,
        nextMatchBtn,
        scopeNotice,
        viewport,
        spacer,
        list,
        emptyEl,
        jumpBtn,
        copyBtn,
      };
    }

    setPlacement(placement, compact) {
      this.placement = placement === "overlay" ? "overlay" : "side";
      if (compact !== undefined) this.compact = Boolean(compact);
      this.el.dataset.placement = this.placement;
      this.el.dataset.compact = String(this.compact);
      this._renderVirtualSlice();
    }

    setTheme(theme) {
      this.theme = theme === "light" ? "light" : "dark";
      this.el.dataset.theme = this.theme;
    }

    setPartial(isPartial) {
      this.isPartial = Boolean(isPartial);
      this.refs.scopeNotice.hidden = !this.isPartial;
    }

    setCues(originalCues, translatedCues, opts) {
      const aligned = alignCues(originalCues, translatedCues);
      this.setRows(aligned, opts);
      return aligned;
    }

    clear(opts) {
      if (this._searchTimer) {
        clearTimeout(this._searchTimer);
        this._searchTimer = null;
      }
      this.searchQuery = "";
      this.searchMatches = [];
      this.activeMatchPos = -1;
      this.activeIndex = -1;
      this.userScrolledAway = false;
      this.autoScrollEnabled = true;
      if (this.refs.searchInput) this.refs.searchInput.value = "";
      if (this.refs.jumpBtn) this.refs.jumpBtn.hidden = true;
      if (this.refs.matchCountEl) this.refs.matchCountEl.textContent = "";
      if (this.refs.prevMatchBtn) this.refs.prevMatchBtn.disabled = true;
      if (this.refs.nextMatchBtn) this.refs.nextMatchBtn.disabled = true;
      this.setRows([], opts);
    }

    setRows(rows, opts) {
      this.rows = Array.isArray(rows) ? rows.slice() : [];
      if (opts && opts.isPartial !== undefined) {
        this.setPartial(opts.isPartial);
      }
      this.refs.countEl.textContent = this._t(
        "transcript.cueCount",
        { count: this.rows.length },
        `${this.rows.length} cues`
      );
      this.refs.emptyEl.hidden = this.rows.length > 0;
      this.refs.spacer.style.height = `${this.rows.length * this.rowHeight}px`;
      if (this.searchQuery) {
        this.runSearchNow(this.searchQuery);
      } else {
        this._renderVirtualSlice();
      }
    }

    setCurrentTime(timeMs) {
      const idx = findRowIndexAtTime(this.rows, timeMs);
      if (idx === this.activeIndex) return;
      this.activeIndex = idx;
      if (idx >= 0 && this.autoScrollEnabled && !this.userScrolledAway) {
        this._scrollToRow(idx, true);
      } else if (idx >= 0 && this.userScrolledAway) {
        this.refs.jumpBtn.hidden = false;
      }
      this._renderVirtualSlice();
    }

    seekToRow(index) {
      if (index < 0 || index >= this.rows.length) return;
      const row = this.rows[index];
      const targetSec = Math.max(0, row.start / 1000);
      if (this.video) {
        const wasPaused = Boolean(this.video.paused);
        this.video.currentTime = targetSec;
        if (wasPaused && !this.video.paused && typeof this.video.pause === "function") {
          this.video.pause();
        }
      }
      if (this.onSeek) {
        this.onSeek(row.start, row, index);
      }
      this.activeIndex = index;
      this._renderVirtualSlice();
    }

    jumpToCurrent() {
      this.userScrolledAway = false;
      this.autoScrollEnabled = true;
      this.refs.jumpBtn.hidden = true;
      if (this.activeIndex >= 0) {
        this._scrollToRow(this.activeIndex, true);
      }
      this._renderVirtualSlice();
    }

    _markUserScrolledAway() {
      if (!this.userScrolledAway) {
        this.userScrolledAway = true;
        this.autoScrollEnabled = false;
        if (this.activeIndex >= 0) {
          this.refs.jumpBtn.hidden = false;
        }
      }
    }

    _isIndexInViewport(index) {
      const vp = this.refs.viewport;
      const top = index * this.rowHeight;
      const bottom = top + this.rowHeight;
      const vpH = vp.clientHeight || this.rowHeight * 6;
      return bottom >= vp.scrollTop && top <= vp.scrollTop + vpH;
    }

    _scrollToRow(index, center) {
      if (index < 0 || index >= this.rows.length) return;
      const vp = this.refs.viewport;
      const vpH = vp.clientHeight || this.rowHeight * 6;
      const rowTop = index * this.rowHeight;
      const targetTop = center
        ? Math.max(0, rowTop - Math.max(0, (vpH - this.rowHeight) / 2))
        : rowTop;

      this._programmaticScroll = true;
      vp.scrollTop = targetTop;
      this._renderVirtualSlice();
      this._programmaticScroll = false;
    }

    _scheduleSearch(query) {
      if (this._searchTimer) clearTimeout(this._searchTimer);
      if (this.searchDebounceMs <= 0) {
        this.runSearchNow(query);
        return;
      }
      this._searchTimer = setTimeout(() => {
        this._searchTimer = null;
        this.runSearchNow(query);
      }, this.searchDebounceMs);
    }

    runSearchNow(query) {
      if (this._searchTimer) {
        clearTimeout(this._searchTimer);
        this._searchTimer = null;
      }
      this.searchQuery = typeof query === "string" ? query : "";
      const trimmed = this.searchQuery.trim();
      if (!trimmed) {
        this.searchMatches = [];
        this.activeMatchPos = -1;
        this.refs.matchCountEl.textContent = "";
        this.refs.prevMatchBtn.disabled = true;
        this.refs.nextMatchBtn.disabled = true;
        this._renderVirtualSlice();
        return [];
      }

      this.searchMatches = searchRows(this.rows, trimmed, {
        diacriticInsensitive: this.diacriticInsensitive,
        includeOriginal: this.showOriginal,
        includeTranslation: this.showTranslation,
      });
      this.activeMatchPos = this.searchMatches.length > 0 ? 0 : -1;
      this._updateSearchUi();
      if (this.activeMatchPos >= 0) {
        this._markUserScrolledAway();
        this._scrollToRow(this.searchMatches[this.activeMatchPos], true);
      } else {
        this._renderVirtualSlice();
      }
      return this.searchMatches;
    }

    nextMatch() {
      if (this.searchMatches.length === 0) return -1;
      this.activeMatchPos = (this.activeMatchPos + 1) % this.searchMatches.length;
      this._updateSearchUi();
      this._markUserScrolledAway();
      const rowIdx = this.searchMatches[this.activeMatchPos];
      this._scrollToRow(rowIdx, true);
      return rowIdx;
    }

    prevMatch() {
      if (this.searchMatches.length === 0) return -1;
      this.activeMatchPos =
        (this.activeMatchPos - 1 + this.searchMatches.length) % this.searchMatches.length;
      this._updateSearchUi();
      this._markUserScrolledAway();
      const rowIdx = this.searchMatches[this.activeMatchPos];
      this._scrollToRow(rowIdx, true);
      return rowIdx;
    }

    _updateSearchUi() {
      const total = this.searchMatches.length;
      const cur = total > 0 && this.activeMatchPos >= 0 ? this.activeMatchPos + 1 : 0;
      this.refs.matchCountEl.textContent = `${cur} / ${total}`;
      this.refs.prevMatchBtn.disabled = total === 0;
      this.refs.nextMatchBtn.disabled = total === 0;
    }

    _renderVirtualSlice() {
      const vp = this.refs.viewport;
      const vpHeight = vp.clientHeight || this.rowHeight * 6;
      const range = computeVisibleRange(
        this.rows.length,
        vp.scrollTop || 0,
        vpHeight,
        this.rowHeight,
        this.overscan
      );
      this._renderedSlice = range;

      const list = this.refs.list;
      list.style.transform = `translateY(${range.offsetY}px)`;
      list.textContent = "";

      const doc = this.doc;
      const frag = doc.createDocumentFragment();
      const activeMatchRow =
        this.activeMatchPos >= 0 ? this.searchMatches[this.activeMatchPos] : -1;

      for (let i = range.startIndex; i < range.endIndex; i++) {
        const row = this.rows[i];
        const rowEl = doc.createElement("div");
        rowEl.className = "sw-tr-row";
        rowEl.dataset.index = String(i);
        rowEl.style.height = `${this.rowHeight}px`;

        if (i === this.activeIndex) {
          rowEl.classList.add("sw-tr-row-active");
          rowEl.setAttribute("aria-current", "true");
        }
        if (i === activeMatchRow) {
          rowEl.classList.add("sw-tr-row-match-active");
        }

        const timeBtn = doc.createElement("button");
        timeBtn.type = "button";
        timeBtn.className = "sw-tr-time";
        timeBtn.textContent = formatTimestamp(row.start);
        timeBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this.seekToRow(i);
        });

        const textsEl = doc.createElement("div");
        textsEl.className = "sw-tr-texts";

        if (this.showOriginal && row.originalText) {
          const origEl = doc.createElement("div");
          origEl.className = "sw-tr-orig";
          origEl.appendChild(
            buildHighlightedFragment(doc, row.originalText, this.searchQuery, this.diacriticInsensitive)
          );
          textsEl.appendChild(origEl);
        }

        if (this.showTranslation && row.translatedText) {
          const transEl = doc.createElement("div");
          transEl.className = "sw-tr-trans";
          transEl.appendChild(
            buildHighlightedFragment(doc, row.translatedText, this.searchQuery, this.diacriticInsensitive)
          );
          textsEl.appendChild(transEl);
        }

        rowEl.appendChild(timeBtn);
        rowEl.appendChild(textsEl);
        rowEl.addEventListener("click", () => this.seekToRow(i));
        frag.appendChild(rowEl);
      }

      list.appendChild(frag);
    }

    getRenderedRowCount() {
      return this.refs.list.children.length;
    }

    destroy() {
      if (this._searchTimer) {
        clearTimeout(this._searchTimer);
        this._searchTimer = null;
      }
      if (this.el && this.el.parentNode) {
        this.el.parentNode.removeChild(this.el);
      }
    }
  }

  const api = {
    MAX_RENDERED_ROWS,
    DEFAULT_ROW_HEIGHT,
    DEFAULT_SEARCH_DEBOUNCE_MS,
    alignCues,
    stripVietnameseDiacritics,
    searchRows,
    formatTimestamp,
    exportSrt,
    exportVtt,
    exportTxt,
    computeVisibleRange,
    findRowIndexAtTime,
    TranscriptPanel,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.transcript = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
