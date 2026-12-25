// Swipelate YouTube Extension — Subtitle Layout, Contrast Guard, Drag Handle & Scoped CC Hiding.
((root) => {
  "use strict";

  const DISPLAY_MODES = {
    BILINGUAL: "bilingual",
    TRANSLATED: "translated",
    ORIGINAL: "original",
  };

  const LINE_ORDERS = {
    ORIGINAL_FIRST: "original_first",
    TRANSLATED_FIRST: "translated_first",
  };

  const ANCHORS = {
    BOTTOM: "bottom",
    TOP: "top",
  };

  const PLAYER_TYPES = {
    STANDARD: "standard",
    SHORTS: "shorts",
  };

  const FONT_SIZE_MIN = 14;
  const FONT_SIZE_MAX = 48;
  const WCAG_TEXT_MIN_RATIO = 4.5;
  const WCAG_CONTROL_MIN_RATIO = 3.0;
  const NATIVE_CC_HIDE_CLASS = "sw-hide-native-cc";

  const DEFAULT_POSITIONS = {
    standard: { xPct: 50, yPct: 86 },
    shorts: { xPct: 42, yPct: 72 },
  };

  const DEFAULT_LAYOUT = {
    displayMode: DISPLAY_MODES.TRANSLATED,
    showOriginal: false,
    showTranslated: true,
    lineOrder: LINE_ORDERS.ORIGINAL_FIRST,
    anchor: ANCHORS.BOTTOM,
    originalFontSize: 18,
    translatedFontSize: 22,
    fontWeight: 500,
    originalColor: "#ffffff",
    translatedColor: "#ffe27a",
    bgColor: "#080808",
    bgOpacity: 80,
    maxWidthPct: 82,
    lineHeight: 1.35,
    lineGap: 4,
    borderRadius: 8,
    textShadow: true,
    dragEnabled: true,
    lockPosition: false,
    positions: {
      standard: { ...DEFAULT_POSITIONS.standard },
      shorts: { ...DEFAULT_POSITIONS.shorts },
    },
  };

  function clamp(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function cloneLayout(layout) {
    return {
      ...layout,
      positions: {
        standard: { ...(layout.positions && layout.positions.standard ? layout.positions.standard : DEFAULT_POSITIONS.standard) },
        shorts: { ...(layout.positions && layout.positions.shorts ? layout.positions.shorts : DEFAULT_POSITIONS.shorts) },
      },
    };
  }

  function normalizePlayerType(playerType) {
    return playerType === PLAYER_TYPES.SHORTS ? PLAYER_TYPES.SHORTS : PLAYER_TYPES.STANDARD;
  }

  function defaultPositionFor(playerType, anchor) {
    const pt = normalizePlayerType(playerType);
    const base = DEFAULT_POSITIONS[pt];
    if (anchor === ANCHORS.TOP) {
      return { xPct: base.xPct, yPct: pt === PLAYER_TYPES.SHORTS ? 16 : 12 };
    }
    return { ...base };
  }

  function deriveDisplayMode(showOriginal, showTranslated) {
    if (showOriginal && showTranslated) return DISPLAY_MODES.BILINGUAL;
    if (showOriginal && !showTranslated) return DISPLAY_MODES.ORIGINAL;
    return DISPLAY_MODES.TRANSLATED;
  }

  function modeToFlags(mode) {
    if (mode === DISPLAY_MODES.BILINGUAL) return { showOriginal: true, showTranslated: true };
    if (mode === DISPLAY_MODES.ORIGINAL) return { showOriginal: true, showTranslated: false };
    return { showOriginal: false, showTranslated: true };
  }

  function normalizePosition(rawPos, fallbackPos) {
    const p = rawPos && typeof rawPos === "object" ? rawPos : {};
    const fb = fallbackPos || DEFAULT_POSITIONS.standard;
    return {
      xPct: round2(clamp(p.xPct, 0, 100, fb.xPct)),
      yPct: round2(clamp(p.yPct, 0, 100, fb.yPct)),
    };
  }

  function normalizeColorString(val, fallback) {
    if (typeof val !== "string") return fallback;
    const trimmed = val.trim();
    return trimmed || fallback;
  }

  function normalizeLayout(raw, prevLayout) {
    const r = raw && typeof raw === "object" ? raw : {};
    const prev = prevLayout && typeof prevLayout === "object" ? prevLayout : DEFAULT_LAYOUT;

    const anchor = r.anchor === ANCHORS.TOP ? ANCHORS.TOP : r.anchor === ANCHORS.BOTTOM ? ANCHORS.BOTTOM : (prev.anchor === ANCHORS.TOP ? ANCHORS.TOP : ANCHORS.BOTTOM);

    let lineOrder = DEFAULT_LAYOUT.lineOrder;
    if (r.lineOrder === LINE_ORDERS.TRANSLATED_FIRST || r.lineOrder === LINE_ORDERS.ORIGINAL_FIRST) {
      lineOrder = r.lineOrder;
    } else if (r.origPosition === "below") {
      lineOrder = LINE_ORDERS.TRANSLATED_FIRST;
    } else if (r.origPosition === "above") {
      lineOrder = LINE_ORDERS.ORIGINAL_FIRST;
    } else if (prev.lineOrder === LINE_ORDERS.TRANSLATED_FIRST || prev.lineOrder === LINE_ORDERS.ORIGINAL_FIRST) {
      lineOrder = prev.lineOrder;
    }

    const hasExplicitLineToggles = r.showOriginal !== undefined || r.showTranslated !== undefined;
    const rawMode =
      r.displayMode === DISPLAY_MODES.BILINGUAL ||
      r.displayMode === DISPLAY_MODES.TRANSLATED ||
      r.displayMode === DISPLAY_MODES.ORIGINAL
        ? r.displayMode
        : r.mode === DISPLAY_MODES.BILINGUAL ||
            r.mode === DISPLAY_MODES.TRANSLATED ||
            r.mode === DISPLAY_MODES.ORIGINAL
          ? r.mode
          : null;

    let showOriginal;
    let showTranslated;

    if (hasExplicitLineToggles) {
      showOriginal = r.showOriginal !== undefined ? Boolean(r.showOriginal) : Boolean(prev.showOriginal);
      showTranslated = r.showTranslated !== undefined ? Boolean(r.showTranslated) : Boolean(prev.showTranslated);
      // Guard: never allow both lines to be hidden simultaneously.
      if (!showOriginal && !showTranslated) {
        if (prev.showTranslated && !prev.showOriginal) {
          showTranslated = true;
        } else if (prev.showOriginal && !prev.showTranslated) {
          showOriginal = true;
        } else {
          showTranslated = true;
        }
      }
    } else if (rawMode) {
      const flags = modeToFlags(rawMode);
      showOriginal = flags.showOriginal;
      showTranslated = flags.showTranslated;
    } else if (typeof r.bilingual === "boolean") {
      showOriginal = r.bilingual;
      showTranslated = true;
    } else {
      showOriginal = Boolean(prev.showOriginal);
      showTranslated = prev.showTranslated !== undefined ? Boolean(prev.showTranslated) : true;
      if (!showOriginal && !showTranslated) showTranslated = true;
    }

    const displayMode = deriveDisplayMode(showOriginal, showTranslated);

    const baseFontSize = r.fontSize !== undefined ? clamp(r.fontSize, FONT_SIZE_MIN, FONT_SIZE_MAX, DEFAULT_LAYOUT.translatedFontSize) : null;
    const translatedFontSize = Math.round(
      clamp(
        r.translatedFontSize !== undefined ? r.translatedFontSize : baseFontSize !== null ? baseFontSize : prev.translatedFontSize,
        FONT_SIZE_MIN,
        FONT_SIZE_MAX,
        DEFAULT_LAYOUT.translatedFontSize
      )
    );
    const originalFontSize = Math.round(
      clamp(
        r.originalFontSize !== undefined
          ? r.originalFontSize
          : baseFontSize !== null
            ? Math.max(FONT_SIZE_MIN, Math.round(baseFontSize * 0.82))
            : prev.originalFontSize,
        FONT_SIZE_MIN,
        FONT_SIZE_MAX,
        DEFAULT_LAYOUT.originalFontSize
      )
    );

    let bgOpacity = prev.bgOpacity !== undefined ? prev.bgOpacity : DEFAULT_LAYOUT.bgOpacity;
    if (r.bgOpacityPct !== undefined) {
      bgOpacity = clamp(r.bgOpacityPct, 0, 100, DEFAULT_LAYOUT.bgOpacity);
    } else if (r.bgOpacity !== undefined) {
      const num = Number(r.bgOpacity);
      if (Number.isFinite(num)) {
        // Support 0..100 percentage directly; if caller passes unit-interval flag, scale in fromSettingsStyle.
        bgOpacity = clamp(num, 0, 100, DEFAULT_LAYOUT.bgOpacity);
      }
    }

    const rawPositions = r.positions && typeof r.positions === "object" ? r.positions : {};
    const prevPositions = prev.positions && typeof prev.positions === "object" ? prev.positions : DEFAULT_POSITIONS;

    return {
      displayMode,
      showOriginal,
      showTranslated,
      lineOrder,
      anchor,
      originalFontSize,
      translatedFontSize,
      fontWeight: Math.round(clamp(r.fontWeight, 300, 800, prev.fontWeight || DEFAULT_LAYOUT.fontWeight)),
      originalColor: normalizeColorString(r.originalColor !== undefined ? r.originalColor : r.origColor, prev.originalColor || DEFAULT_LAYOUT.originalColor),
      translatedColor: normalizeColorString(r.translatedColor !== undefined ? r.translatedColor : r.transColor, prev.translatedColor || DEFAULT_LAYOUT.translatedColor),
      bgColor: normalizeColorString(r.bgColor, prev.bgColor || DEFAULT_LAYOUT.bgColor),
      bgOpacity: round2(bgOpacity),
      maxWidthPct: round2(clamp(r.maxWidthPct, 30, 100, prev.maxWidthPct || DEFAULT_LAYOUT.maxWidthPct)),
      lineHeight: round2(clamp(r.lineHeight, 1.0, 2.2, prev.lineHeight || DEFAULT_LAYOUT.lineHeight)),
      lineGap: Math.round(clamp(r.lineGap, 0, 24, prev.lineGap !== undefined ? prev.lineGap : DEFAULT_LAYOUT.lineGap)),
      borderRadius: Math.round(clamp(r.borderRadius, 0, 24, prev.borderRadius !== undefined ? prev.borderRadius : DEFAULT_LAYOUT.borderRadius)),
      textShadow: r.textShadow !== undefined ? Boolean(r.textShadow) : (prev.textShadow !== undefined ? Boolean(prev.textShadow) : DEFAULT_LAYOUT.textShadow),
      dragEnabled: r.dragEnabled !== undefined ? Boolean(r.dragEnabled) : (prev.dragEnabled !== undefined ? Boolean(prev.dragEnabled) : DEFAULT_LAYOUT.dragEnabled),
      lockPosition: r.lockPosition !== undefined ? Boolean(r.lockPosition) : Boolean(prev.lockPosition),
      positions: {
        standard: normalizePosition(rawPositions.standard, prevPositions.standard || DEFAULT_POSITIONS.standard),
        shorts: normalizePosition(rawPositions.shorts, prevPositions.shorts || DEFAULT_POSITIONS.shorts),
      },
    };
  }

  function createDefaultLayout(overrides) {
    const base = cloneLayout(DEFAULT_LAYOUT);
    return overrides ? normalizeLayout(overrides, base) : base;
  }

  function fromSettingsStyle(style, bilingual) {
    const s = style && typeof style === "object" ? style : {};
    const bgOpacity =
      s.bgOpacity !== undefined && Number.isFinite(Number(s.bgOpacity))
        ? Number(s.bgOpacity) <= 1
          ? Number(s.bgOpacity) * 100
          : Number(s.bgOpacity)
        : DEFAULT_LAYOUT.bgOpacity;

    return normalizeLayout({
      displayMode: bilingual ? DISPLAY_MODES.BILINGUAL : DISPLAY_MODES.TRANSLATED,
      fontSize: s.fontSize,
      fontWeight: s.fontWeight,
      originalColor: s.origColor,
      translatedColor: s.transColor,
      bgColor: s.bgColor,
      bgOpacityPct: bgOpacity,
      borderRadius: s.borderRadius,
      textShadow: s.textShadow,
      lineGap: s.lineGap,
      origPosition: s.origPosition,
      dragEnabled: s.dragEnabled,
      lockPosition: s.lockPosition,
    });
  }

  function toSettingsStyle(layout) {
    const l = normalizeLayout(layout);
    return {
      fontSize: l.translatedFontSize,
      fontWeight: l.fontWeight,
      transColor: l.translatedColor,
      origColor: l.originalColor,
      bgColor: l.bgColor,
      bgOpacity: round2(l.bgOpacity / 100),
      borderRadius: l.borderRadius,
      textShadow: l.textShadow,
      lineGap: l.lineGap,
      origPosition: l.lineOrder === LINE_ORDERS.TRANSLATED_FIRST ? "below" : "above",
      dragEnabled: l.dragEnabled,
      lockPosition: l.lockPosition,
    };
  }

  function setDisplayMode(layout, mode) {
    const current = normalizeLayout(layout);
    const validMode =
      mode === DISPLAY_MODES.BILINGUAL || mode === DISPLAY_MODES.ORIGINAL || mode === DISPLAY_MODES.TRANSLATED
        ? mode
        : DISPLAY_MODES.TRANSLATED;
    const flags = modeToFlags(validMode);
    return normalizeLayout({ ...current, displayMode: validMode, ...flags }, current);
  }

  function canHideLine(layout, line) {
    const current = normalizeLayout(layout);
    if (line === "original") return Boolean(current.showTranslated);
    if (line === "translated") return Boolean(current.showOriginal);
    return false;
  }

  function trySetLineVisibility(layout, line, visible) {
    const current = normalizeLayout(layout);
    const nextVal = Boolean(visible);
    if (line !== "original" && line !== "translated") {
      return { layout: current, blocked: false, reason: null };
    }

    if (!nextVal && !canHideLine(current, line)) {
      return {
        layout: current,
        blocked: true,
        reason: "cannot_hide_last_line",
      };
    }

    const patch =
      line === "original"
        ? { showOriginal: nextVal, showTranslated: current.showTranslated }
        : { showOriginal: current.showOriginal, showTranslated: nextVal };

    return {
      layout: normalizeLayout({ ...current, ...patch }, current),
      blocked: false,
      reason: null,
    };
  }

  function setLineVisibility(layout, line, visible) {
    return trySetLineVisibility(layout, line, visible).layout;
  }

  function toggleLine(layout, line) {
    const current = normalizeLayout(layout);
    const currentlyShown = line === "original" ? current.showOriginal : current.showTranslated;
    return trySetLineVisibility(current, line, !currentlyShown);
  }

  function setAnchor(layout, anchor) {
    const current = normalizeLayout(layout);
    const nextAnchor = anchor === ANCHORS.TOP ? ANCHORS.TOP : ANCHORS.BOTTOM;
    if (nextAnchor === current.anchor) return current;
    return normalizeLayout(
      {
        ...current,
        anchor: nextAnchor,
        positions: {
          standard: defaultPositionFor(PLAYER_TYPES.STANDARD, nextAnchor),
          shorts: defaultPositionFor(PLAYER_TYPES.SHORTS, nextAnchor),
        },
      },
      current
    );
  }

  function getPosition(layout, playerType) {
    const current = normalizeLayout(layout);
    const pt = normalizePlayerType(playerType);
    return { ...current.positions[pt] };
  }

  function setPosition(layout, playerType, coords) {
    const current = normalizeLayout(layout);
    const pt = normalizePlayerType(playerType);
    const nextPos = normalizePosition(coords, current.positions[pt]);
    return normalizeLayout(
      {
        ...current,
        positions: {
          ...current.positions,
          [pt]: nextPos,
        },
      },
      current
    );
  }

  function resetPosition(layout, playerType) {
    const current = normalizeLayout(layout);
    if (!playerType) {
      return normalizeLayout(
        {
          ...current,
          positions: {
            standard: defaultPositionFor(PLAYER_TYPES.STANDARD, current.anchor),
            shorts: defaultPositionFor(PLAYER_TYPES.SHORTS, current.anchor),
          },
        },
        current
      );
    }
    const pt = normalizePlayerType(playerType);
    return normalizeLayout(
      {
        ...current,
        positions: {
          ...current.positions,
          [pt]: defaultPositionFor(pt, current.anchor),
        },
      },
      current
    );
  }

  function resetToDefaults(overrides) {
    return createDefaultLayout(overrides);
  }

  // --- Color parsing & WCAG contrast calculation ---

  function parseColor(input) {
    if (input && typeof input === "object" && Number.isFinite(input.r) && Number.isFinite(input.g) && Number.isFinite(input.b)) {
      return {
        r: clamp(input.r, 0, 255, 0),
        g: clamp(input.g, 0, 255, 0),
        b: clamp(input.b, 0, 255, 0),
        a: input.a !== undefined ? clamp(input.a, 0, 1, 1) : 1,
      };
    }
    if (typeof input !== "string") return null;
    const str = input.trim().toLowerCase();
    if (!str) return null;
    if (str === "white") return { r: 255, g: 255, b: 255, a: 1 };
    if (str === "black") return { r: 0, g: 0, b: 0, a: 1 };
    if (str === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

    if (str[0] === "#") {
      const hex = str.slice(1);
      if (hex.length === 3 || hex.length === 4) {
        const r = parseInt(hex[0] + hex[0], 16);
        const g = parseInt(hex[1] + hex[1], 16);
        const b = parseInt(hex[2] + hex[2], 16);
        const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
        if ([r, g, b, a].some(Number.isNaN)) return null;
        return { r, g, b, a };
      }
      if (hex.length === 6 || hex.length === 8) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
        if ([r, g, b, a].some(Number.isNaN)) return null;
        return { r, g, b, a };
      }
      return null;
    }

    const rgbMatch = str.match(/^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+%?))?\s*\)$/);
    if (rgbMatch) {
      const r = clamp(rgbMatch[1], 0, 255, NaN);
      const g = clamp(rgbMatch[2], 0, 255, NaN);
      const b = clamp(rgbMatch[3], 0, 255, NaN);
      let a = 1;
      if (rgbMatch[4] !== undefined) {
        a = rgbMatch[4].endsWith("%") ? clamp(parseFloat(rgbMatch[4]) / 100, 0, 1, 1) : clamp(rgbMatch[4], 0, 1, 1);
      }
      if ([r, g, b, a].some(Number.isNaN)) return null;
      return { r, g, b, a };
    }

    return null;
  }

  function compositeOver(fg, bg) {
    const a = fg.a !== undefined ? fg.a : 1;
    const inv = 1 - a;
    return {
      r: fg.r * a + bg.r * inv,
      g: fg.g * a + bg.g * inv,
      b: fg.b * a + bg.b * inv,
      a: 1,
    };
  }

  function linearizeChannel(channel255) {
    const c = channel255 / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function relativeLuminance(rgb) {
    const r = linearizeChannel(rgb.r);
    const g = linearizeChannel(rgb.g);
    const b = linearizeChannel(rgb.b);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrastRatio(fgInput, bgInput, options) {
    const fg = parseColor(fgInput);
    const bgRaw = parseColor(bgInput);
    if (!fg || !bgRaw) return null;

    const opts = options || {};
    const backdrop = parseColor(opts.backdrop || "#000000") || { r: 0, g: 0, b: 0, a: 1 };
    const effectiveBgAlpha =
      opts.bgOpacity !== undefined
        ? clamp(Number(opts.bgOpacity) > 1 ? Number(opts.bgOpacity) / 100 : Number(opts.bgOpacity), 0, 1, bgRaw.a)
        : bgRaw.a;
    const bg = effectiveBgAlpha < 1 ? compositeOver({ ...bgRaw, a: effectiveBgAlpha }, backdrop) : { ...bgRaw, a: 1 };
    const effectiveFg = fg.a < 1 ? compositeOver(fg, bg) : fg;

    const l1 = relativeLuminance(effectiveFg);
    const l2 = relativeLuminance(bg);
    const bright = Math.max(l1, l2);
    const dark = Math.min(l1, l2);
    return (bright + 0.05) / (dark + 0.05);
  }

  function hasLowContrast(fgInput, bgInput, options) {
    const opts = options || {};
    const minRatio = Number.isFinite(Number(opts.minRatio))
      ? Number(opts.minRatio)
      : opts.level === "control" || opts.level === "ui" || opts.level === "large"
        ? WCAG_CONTROL_MIN_RATIO
        : WCAG_TEXT_MIN_RATIO;
    const ratio = contrastRatio(fgInput, bgInput, opts);
    if (ratio === null) return true;
    return ratio < minRatio;
  }

  function effectiveContrastForBg(fgColor, bgColor, bgOpacityPct) {
    const opacity = clamp(bgOpacityPct, 0, 100, 80) / 100;
    const onDark = contrastRatio(fgColor, bgColor, { bgOpacity: opacity, backdrop: "#000000" });
    if (opacity >= 0.99) return onDark;
    const onLight = contrastRatio(fgColor, bgColor, { bgOpacity: opacity, backdrop: "#ffffff" });
    if (onDark === null || onLight === null) return null;
    // The video can be any shade in between; one of them may match the text exactly.
    const fg = parseColor(fgColor);
    const bg = parseColor(bgColor);
    const text = relativeLuminance(fg);
    const darkest = relativeLuminance(compositeOver({ ...bg, a: opacity }, { r: 0, g: 0, b: 0, a: 1 }));
    const lightest = relativeLuminance(compositeOver({ ...bg, a: opacity }, { r: 255, g: 255, b: 255, a: 1 }));
    if (text >= darkest && text <= lightest) return 1;
    return Math.min(onDark, onLight);
  }

  function evaluateLayoutContrast(layout) {
    const l = normalizeLayout(layout);
    const warnings = [];

    const origRatio = effectiveContrastForBg(l.originalColor, l.bgColor, l.bgOpacity);
    const transRatio = effectiveContrastForBg(l.translatedColor, l.bgColor, l.bgOpacity);

    if (l.showOriginal && (origRatio === null || origRatio < WCAG_TEXT_MIN_RATIO)) {
      warnings.push({
        target: "original",
        ratio: origRatio !== null ? round2(origRatio) : 0,
        minRatio: WCAG_TEXT_MIN_RATIO,
        code: "LOW_CONTRAST_ORIGINAL",
      });
    }

    if (l.showTranslated && (transRatio === null || transRatio < WCAG_TEXT_MIN_RATIO)) {
      warnings.push({
        target: "translated",
        ratio: transRatio !== null ? round2(transRatio) : 0,
        minRatio: WCAG_TEXT_MIN_RATIO,
        code: "LOW_CONTRAST_TRANSLATED",
      });
    }

    return {
      ok: warnings.length === 0,
      warnings,
      originalRatio: origRatio !== null ? round2(origRatio) : null,
      translatedRatio: transRatio !== null ? round2(transRatio) : null,
    };
  }

  // --- Styling & DOM live preview helpers ---

  function toRgbaCss(colorStr, opacityPct) {
    const parsed = parseColor(colorStr);
    if (!parsed) return "rgba(8, 8, 8, 0.8)";
    const a = opacityPct !== undefined ? clamp(opacityPct, 0, 100, 80) / 100 : parsed.a;
    return `rgba(${Math.round(parsed.r)}, ${Math.round(parsed.g)}, ${Math.round(parsed.b)}, ${round2(a)})`;
  }

  function applyLayoutStyles(overlayEl, layout, options) {
    if (!overlayEl || !overlayEl.style) return;
    const opts = options || {};
    const l = normalizeLayout(layout);
    const pt = normalizePlayerType(opts.playerType);
    const pos = getPosition(l, pt);

    const style = overlayEl.style;
    style.setProperty("--sw-orig-size", `${l.originalFontSize}px`);
    style.setProperty("--sw-trans-size", `${l.translatedFontSize}px`);
    style.setProperty("--sw-orig-color", l.originalColor);
    style.setProperty("--sw-trans-color", l.translatedColor);
    style.setProperty("--sw-bg-color", toRgbaCss(l.bgColor, l.bgOpacity));
    style.setProperty("--sw-max-width", `${l.maxWidthPct}%`);
    style.setProperty("--sw-line-height", String(l.lineHeight));
    style.setProperty("--sw-line-gap", `${l.lineGap}px`);
    style.setProperty("--sw-radius", `${l.borderRadius}px`);
    style.setProperty("--sw-font-weight", String(l.fontWeight));
    style.setProperty(
      "--sw-text-shadow",
      l.textShadow ? "0 1px 3px rgba(0, 0, 0, 0.9), 0 0 8px rgba(0, 0, 0, 0.65)" : "none"
    );
    style.setProperty("--sw-x-pct", `${pos.xPct}%`);
    style.setProperty("--sw-y-pct", `${pos.yPct}%`);

    overlayEl.setAttribute("data-mode", l.displayMode);
    overlayEl.setAttribute("data-order", l.lineOrder);
    overlayEl.setAttribute("data-anchor", l.anchor);
    overlayEl.setAttribute("data-player-type", pt);

    if (overlayEl.classList) {
      overlayEl.classList.toggle("sw-shorts", pt === PLAYER_TYPES.SHORTS);
    }

    const boxEl = opts.boxEl || (overlayEl.querySelector ? overlayEl.querySelector(".sw-subtitle-box") : null);
    if (boxEl && boxEl.classList) {
      boxEl.classList.toggle("sw-drag-disabled", !l.dragEnabled);
      boxEl.classList.toggle("sw-position-locked", l.lockPosition);
    }

    const origEl = opts.origEl || (overlayEl.querySelector ? overlayEl.querySelector(".sw-sub-orig") : null);
    if (origEl) {
      origEl.hidden = !l.showOriginal;
      origEl.style.display = l.showOriginal ? "" : "none";
    }

    const transEl = opts.transEl || (overlayEl.querySelector ? overlayEl.querySelector(".sw-sub-trans") : null);
    if (transEl) {
      transEl.hidden = !l.showTranslated;
      transEl.style.display = l.showTranslated ? "" : "none";
    }
  }

  function translateMessage(locale, key, fallbackVi, fallbackEn) {
    const i18n = root.SwipelateExt && root.SwipelateExt.i18n;
    if (i18n && typeof i18n.t === "function") {
      const translated = i18n.t(locale, key);
      if (translated && translated !== key) return translated;
    }
    return String(locale || "").toLowerCase().startsWith("vi") ? fallbackVi : fallbackEn;
  }

  function renderPreview(containerEl, layout, options) {
    if (!containerEl || !containerEl.ownerDocument) return null;
    const doc = containerEl.ownerDocument;
    const opts = options || {};
    const locale = opts.locale || "en";
    const l = normalizeLayout(layout);

    let stageEl = containerEl.querySelector(".sw-preview-stage");
    if (!stageEl) {
      stageEl = doc.createElement("div");
      stageEl.className = "sw-preview-stage";
      containerEl.appendChild(stageEl);
    }

    let overlayEl = stageEl.querySelector(".sw-subtitle-overlay");
    if (!overlayEl) {
      overlayEl = doc.createElement("div");
      overlayEl.className = "sw-subtitle-overlay";
      const boxEl = doc.createElement("div");
      boxEl.className = "sw-subtitle-box";
      const origEl = doc.createElement("div");
      origEl.className = "sw-sub-line sw-sub-orig";
      const transEl = doc.createElement("div");
      transEl.className = "sw-sub-line sw-sub-trans";
      boxEl.appendChild(origEl);
      boxEl.appendChild(transEl);
      overlayEl.appendChild(boxEl);
      stageEl.appendChild(overlayEl);
    }

    const origEl = overlayEl.querySelector(".sw-sub-orig");
    const transEl = overlayEl.querySelector(".sw-sub-trans");
    origEl.textContent = opts.origText || translateMessage(locale, "style.previewOrig", "The quick brown fox jumps over the lazy dog.", "The quick brown fox jumps over the lazy dog.");
    transEl.textContent = opts.transText || translateMessage(locale, "style.previewTrans", "Con cáo nâu nhanh nhẹn nhảy qua chú chó lười.", "A quick brown fox jumps over the lazy dog.");

    applyLayoutStyles(overlayEl, l, {
      playerType: opts.playerType || PLAYER_TYPES.STANDARD,
      origEl,
      transEl,
    });

    // Center preview box vertically when previewing inside compact stage unless overridden
    if (!opts.preservePosition) {
      overlayEl.style.setProperty("--sw-x-pct", "50%");
      overlayEl.style.setProperty("--sw-y-pct", "50%");
    }

    const contrast = evaluateLayoutContrast(l);
    let warnEl = containerEl.querySelector(".sw-contrast-warning");
    if (!contrast.ok) {
      if (!warnEl) {
        warnEl = doc.createElement("div");
        warnEl.className = "sw-contrast-warning";
        warnEl.setAttribute("role", "status");
        containerEl.appendChild(warnEl);
      }
      const lowest = contrast.warnings.reduce((min, w) => (w.ratio < min ? w.ratio : min), Infinity);
      warnEl.hidden = false;
      warnEl.textContent = translateMessage(
        locale,
        "style.lowContrastWarning",
        `Độ tương phản thấp (${lowest}:1, khuyến nghị ≥ 4.5:1) — hãy tăng độ mờ nền hoặc chọn màu chữ rõ hơn.`,
        `Low contrast (${lowest}:1, recommended ≥ 4.5:1) — increase background opacity or choose higher-contrast text colors.`
      );
    } else if (warnEl) {
      warnEl.hidden = true;
      warnEl.textContent = "";
    }

    return { stageEl, overlayEl, contrast };
  }

  // --- Drag handle controller & coordinate clamping ---

  function resolveContainerMetrics(containerEl, boxEl, safeBounds) {
    const cRect = containerEl && typeof containerEl.getBoundingClientRect === "function"
      ? containerEl.getBoundingClientRect()
      : { left: 0, top: 0, width: 640, height: 360 };
    const bRect = boxEl && typeof boxEl.getBoundingClientRect === "function"
      ? boxEl.getBoundingClientRect()
      : { width: 0, height: 0 };

    const containerWidth = cRect.width > 0 ? cRect.width : (containerEl && containerEl.clientWidth) || 640;
    const containerHeight = cRect.height > 0 ? cRect.height : (containerEl && containerEl.clientHeight) || 360;
    const boxWidth = bRect.width > 0 ? bRect.width : (boxEl && boxEl.offsetWidth) || 0;
    const boxHeight = bRect.height > 0 ? bRect.height : (boxEl && boxEl.offsetHeight) || 0;

    const sb = safeBounds && typeof safeBounds === "object" ? safeBounds : {};
    const insetLeft = clamp(sb.left, 0, containerWidth / 2, 0);
    const insetTop = clamp(sb.top, 0, containerHeight / 2, 0);
    const insetRight = clamp(sb.right, 0, containerWidth / 2, 0);
    const insetBottom = clamp(sb.bottom, 0, containerHeight / 2, 0);

    const halfW = Math.min(boxWidth / 2, Math.max(0, (containerWidth - insetLeft - insetRight) / 2));
    const halfH = Math.min(boxHeight / 2, Math.max(0, (containerHeight - insetTop - insetBottom) / 2));

    const minX = insetLeft + halfW;
    const maxX = Math.max(minX, containerWidth - insetRight - halfW);
    const minY = insetTop + halfH;
    const maxY = Math.max(minY, containerHeight - insetBottom - halfH);

    return {
      left: cRect.left || 0,
      top: cRect.top || 0,
      containerWidth,
      containerHeight,
      minXPct: (minX / containerWidth) * 100,
      maxXPct: (maxX / containerWidth) * 100,
      minYPct: (minY / containerHeight) * 100,
      maxYPct: (maxY / containerHeight) * 100,
    };
  }

  function clampPositionToBounds(coords, metrics) {
    const xMin = metrics && Number.isFinite(metrics.minXPct) ? metrics.minXPct : 0;
    const xMax = metrics && Number.isFinite(metrics.maxXPct) ? metrics.maxXPct : 100;
    const yMin = metrics && Number.isFinite(metrics.minYPct) ? metrics.minYPct : 0;
    const yMax = metrics && Number.isFinite(metrics.maxYPct) ? metrics.maxYPct : 100;
    return {
      xPct: round2(clamp(coords && coords.xPct, xMin, xMax, (xMin + xMax) / 2)),
      yPct: round2(clamp(coords && coords.yPct, yMin, yMax, (yMin + yMax) / 2)),
    };
  }

  function isFromHandle(target, handleEl) {
    if (!target || !handleEl) return false;
    if (target === handleEl) return true;
    return typeof handleEl.contains === "function" && handleEl.contains(target);
  }

  function createDragController(options) {
    const opts = options || {};
    const boxEl = opts.boxEl || null;
    const handleEl = opts.handleEl || null;
    const containerEl = opts.containerEl || (boxEl && boxEl.parentElement) || null;
    const overlayEl = opts.overlayEl || containerEl;
    const doc = opts.doc || (handleEl && handleEl.ownerDocument) || root.document || null;
    const win = (doc && doc.defaultView) || root;

    let layout = normalizeLayout(opts.layout);
    let playerType = normalizePlayerType(opts.playerType);
    const getBounds = typeof opts.getBounds === "function" ? opts.getBounds : null;
    const onPositionChange = typeof opts.onPositionChange === "function" ? opts.onPositionChange : null;
    const onCommit = typeof opts.onCommit === "function" ? opts.onCommit : null;
    const stepPct = Number.isFinite(opts.stepPct) ? opts.stepPct : 2;
    const shiftStepPct = Number.isFinite(opts.shiftStepPct) ? opts.shiftStepPct : 8;

    let dragging = false;
    let activePointerId = null;
    let startClientX = 0;
    let startClientY = 0;
    let startPos = getPosition(layout, playerType);
    let currentPos = { ...startPos };
    let startMetrics = null;

    function getMetrics() {
      const safeBounds = getBounds ? getBounds(containerEl, boxEl) : opts.safeBounds;
      return resolveContainerMetrics(containerEl, boxEl, safeBounds);
    }

    function applyPos(pos) {
      currentPos = pos;
      layout = setPosition(layout, playerType, pos);
      if (overlayEl && overlayEl.style) {
        overlayEl.style.setProperty("--sw-x-pct", `${pos.xPct}%`);
        overlayEl.style.setProperty("--sw-y-pct", `${pos.yPct}%`);
      }
      if (handleEl) {
        handleEl.setAttribute("aria-valuetext", `${Math.round(pos.xPct)}%, ${Math.round(pos.yPct)}%`);
      }
    }

    function onPointerDown(event) {
      if (!layout.dragEnabled || layout.lockPosition) return;
      if (event.button !== undefined && event.button !== 0) return;
      // CRITICAL: Dragging ONLY starts from the explicit drag handle, never subtitle text/words.
      if (!isFromHandle(event.target, handleEl)) return;

      event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();

      dragging = true;
      activePointerId = event.pointerId !== undefined ? event.pointerId : null;
      startClientX = Number(event.clientX) || 0;
      startClientY = Number(event.clientY) || 0;
      startPos = getPosition(layout, playerType);
      startMetrics = getMetrics();

      if (boxEl && boxEl.classList) boxEl.classList.add("sw-dragging");
      if (handleEl && activePointerId !== null && typeof handleEl.setPointerCapture === "function") {
        try {
          handleEl.setPointerCapture(activePointerId);
        } catch {}
      }
    }

    function onPointerMove(event) {
      if (!dragging) return;
      if (activePointerId !== null && event.pointerId !== undefined && event.pointerId !== activePointerId) return;

      const metrics = startMetrics || getMetrics();
      const dx = (Number(event.clientX) || 0) - startClientX;
      const dy = (Number(event.clientY) || 0) - startClientY;
      const dxPct = (dx / metrics.containerWidth) * 100;
      const dyPct = (dy / metrics.containerHeight) * 100;

      const clamped = clampPositionToBounds(
        {
          xPct: startPos.xPct + dxPct,
          yPct: startPos.yPct + dyPct,
        },
        metrics
      );

      applyPos(clamped);
      if (onPositionChange) onPositionChange({ ...clamped }, playerType, layout);
    }

    function finishDrag(event) {
      if (!dragging) return;
      if (activePointerId !== null && event && event.pointerId !== undefined && event.pointerId !== activePointerId) return;
      dragging = false;
      if (boxEl && boxEl.classList) boxEl.classList.remove("sw-dragging");
      if (handleEl && activePointerId !== null && typeof handleEl.releasePointerCapture === "function") {
        try {
          handleEl.releasePointerCapture(activePointerId);
        } catch {}
      }
      activePointerId = null;
      startMetrics = null;
      if (onCommit) onCommit({ ...currentPos }, playerType, layout);
    }

    function onKeyDown(event) {
      if (!layout.dragEnabled || layout.lockPosition) return;
      if (!isFromHandle(event.target, handleEl)) return;

      const delta = event.shiftKey ? shiftStepPct : stepPct;
      let dx = 0;
      let dy = 0;
      if (event.key === "ArrowLeft") dx = -delta;
      else if (event.key === "ArrowRight") dx = delta;
      else if (event.key === "ArrowUp") dy = -delta;
      else if (event.key === "ArrowDown") dy = delta;
      else return;

      event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();

      const metrics = getMetrics();
      const base = getPosition(layout, playerType);
      const next = clampPositionToBounds(
        {
          xPct: base.xPct + dx,
          yPct: base.yPct + dy,
        },
        metrics
      );

      applyPos(next);
      if (onPositionChange) onPositionChange({ ...next }, playerType, layout);
      if (onCommit) onCommit({ ...next }, playerType, layout);
    }

    if (handleEl && typeof handleEl.addEventListener === "function") {
      handleEl.addEventListener("pointerdown", onPointerDown);
      handleEl.addEventListener("mousedown", onPointerDown);
      handleEl.addEventListener("keydown", onKeyDown);
    }
    if (win && typeof win.addEventListener === "function") {
      win.addEventListener("pointermove", onPointerMove);
      win.addEventListener("pointerup", finishDrag);
      win.addEventListener("pointercancel", finishDrag);
      win.addEventListener("mousemove", onPointerMove);
      win.addEventListener("mouseup", finishDrag);
    }

    return {
      isDragging() {
        return dragging;
      },
      getPosition() {
        return getPosition(layout, playerType);
      },
      updateLayout(nextLayout, nextPlayerType) {
        layout = normalizeLayout(nextLayout, layout);
        if (nextPlayerType) playerType = normalizePlayerType(nextPlayerType);
        currentPos = getPosition(layout, playerType);
      },
      nudge(dxPct, dyPct) {
        if (!layout.dragEnabled || layout.lockPosition) return getPosition(layout, playerType);
        const metrics = getMetrics();
        const base = getPosition(layout, playerType);
        const next = clampPositionToBounds({ xPct: base.xPct + dxPct, yPct: base.yPct + dyPct }, metrics);
        applyPos(next);
        if (onPositionChange) onPositionChange({ ...next }, playerType, layout);
        if (onCommit) onCommit({ ...next }, playerType, layout);
        return next;
      },
      destroy() {
        dragging = false;
        activePointerId = null;
        if (handleEl && typeof handleEl.removeEventListener === "function") {
          handleEl.removeEventListener("pointerdown", onPointerDown);
          handleEl.removeEventListener("mousedown", onPointerDown);
          handleEl.removeEventListener("keydown", onKeyDown);
        }
        if (win && typeof win.removeEventListener === "function") {
          win.removeEventListener("pointermove", onPointerMove);
          win.removeEventListener("pointerup", finishDrag);
          win.removeEventListener("pointercancel", finishDrag);
          win.removeEventListener("mousemove", onPointerMove);
          win.removeEventListener("mouseup", finishDrag);
        }
      },
    };
  }

  // --- Scoped native YouTube CC hiding ---

  const nativeCcStates = typeof WeakMap !== "undefined" ? new WeakMap() : null;
  const fallbackCcStates = new Map();

  function getCcState(playerEl) {
    if (!playerEl || typeof playerEl !== "object") return null;
    if (nativeCcStates) {
      let st = nativeCcStates.get(playerEl);
      if (!st) {
        st = {
          hidden: false,
          originalPressed: null,
          weEnabledCC: false,
          userModifiedCC: false,
          programmaticClickDepth: 0,
          ccButton: null,
          onButtonClick: null,
        };
        nativeCcStates.set(playerEl, st);
      }
      return st;
    }
    let st = fallbackCcStates.get(playerEl);
    if (!st) {
      st = {
        hidden: false,
        originalPressed: null,
        weEnabledCC: false,
        userModifiedCC: false,
        programmaticClickDepth: 0,
        ccButton: null,
        onButtonClick: null,
      };
      fallbackCcStates.set(playerEl, st);
    }
    return st;
  }

  function findCCButton(playerEl) {
    if (!playerEl || typeof playerEl.querySelector !== "function") return null;
    return playerEl.querySelector(".ytp-subtitles-button");
  }

  function readPressed(btn) {
    if (!btn || typeof btn.getAttribute !== "function") return null;
    const val = btn.getAttribute("aria-pressed");
    if (val === "true") return true;
    if (val === "false") return false;
    return null;
  }

  function ensureCCButtonTracked(playerEl, explicitButton) {
    const st = getCcState(playerEl);
    if (!st) return null;
    const btn = explicitButton || st.ccButton || findCCButton(playerEl);
    if (!btn) return st;

    if (st.originalPressed === null) {
      st.originalPressed = readPressed(btn);
    }

    if (st.ccButton !== btn) {
      if (st.ccButton && st.onButtonClick && typeof st.ccButton.removeEventListener === "function") {
        st.ccButton.removeEventListener("click", st.onButtonClick);
      }
      st.ccButton = btn;
      st.onButtonClick = () => {
        if (st.programmaticClickDepth > 0) return;
        st.userModifiedCC = true;
        st.weEnabledCC = false;
      };
      if (typeof btn.addEventListener === "function") {
        btn.addEventListener("click", st.onButtonClick);
      }
    }
    return st;
  }

  function clickButtonProgrammatically(st, btn) {
    if (!btn || typeof btn.click !== "function") return false;
    st.programmaticClickDepth += 1;
    try {
      btn.click();
    } finally {
      st.programmaticClickDepth = Math.max(0, st.programmaticClickDepth - 1);
    }
    return true;
  }

  /**
   * Programmatically ensures native YouTube CC is turned on so YouTube fetches
   * `/api/timedtext`, while remembering the user's original toggle state.
   */
  function requestNativeCaptionsToggle(playerEl, ccButton) {
    const st = ensureCCButtonTracked(playerEl, ccButton);
    if (!st || !st.ccButton) return false;
    const currentlyPressed = readPressed(st.ccButton);
    if (currentlyPressed === false) {
      st.originalPressed = false;
      st.userModifiedCC = false;
      st.weEnabledCC = true;
      clickButtonProgrammatically(st, st.ccButton);
      return true;
    }
    return false;
  }

  /**
   * Hides native YouTube captions ONLY on `playerEl` (never global page CSS)
   * and ONLY after the replacement Swipelate overlay is ready.
   */
  function hideNativeCaptions(playerEl, ready, options) {
    if (!playerEl || !playerEl.classList) return false;
    const opts = options || {};
    const st = ensureCCButtonTracked(playerEl, opts.ccButton);

    if (ready !== true) {
      playerEl.classList.remove(NATIVE_CC_HIDE_CLASS);
      if (st) st.hidden = false;
      return false;
    }

    playerEl.classList.add(NATIVE_CC_HIDE_CLASS);
    if (st) st.hidden = true;
    return true;
  }

  /**
   * Restores native CC visibility on `playerEl` and restores the user's
   * original CC toggle state if Swipelate had turned it on and the user did
   * not manually change CC afterwards.
   */
  function restoreNativeCaptions(playerEl, options) {
    if (!playerEl || !playerEl.classList) return false;
    const opts = options || {};
    playerEl.classList.remove(NATIVE_CC_HIDE_CLASS);

    const st = ensureCCButtonTracked(playerEl, opts.ccButton);
    if (!st) return true;
    st.hidden = false;

    if (st.weEnabledCC && !st.userModifiedCC && st.originalPressed === false && st.ccButton) {
      if (readPressed(st.ccButton) === true) {
        clickButtonProgrammatically(st, st.ccButton);
      }
      st.weEnabledCC = false;
    }

    if (opts.dispose && st.ccButton && st.onButtonClick && typeof st.ccButton.removeEventListener === "function") {
      st.ccButton.removeEventListener("click", st.onButtonClick);
      st.ccButton = null;
      st.onButtonClick = null;
    }

    return true;
  }

  const api = {
    DISPLAY_MODES,
    LINE_ORDERS,
    ANCHORS,
    PLAYER_TYPES,
    FONT_SIZE_MIN,
    FONT_SIZE_MAX,
    WCAG_TEXT_MIN_RATIO,
    WCAG_CONTROL_MIN_RATIO,
    NATIVE_CC_HIDE_CLASS,
    DEFAULT_POSITIONS,
    DEFAULT_LAYOUT,
    createDefaultLayout,
    normalizeLayout,
    fromSettingsStyle,
    toSettingsStyle,
    setDisplayMode,
    canHideLine,
    trySetLineVisibility,
    setLineVisibility,
    toggleLine,
    setAnchor,
    getPosition,
    setPosition,
    resetPosition,
    resetToDefaults,
    parseColor,
    contrastRatio,
    hasLowContrast,
    evaluateLayoutContrast,
    applyLayoutStyles,
    renderPreview,
    resolveContainerMetrics,
    clampPositionToBounds,
    createDragController,
    requestNativeCaptionsToggle,
    hideNativeCaptions,
    restoreNativeCaptions,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.layout = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
