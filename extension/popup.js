// Swipelate for YouTube — Popup Controller (Hydration-Safe, Field-Merged, VI/EN).
((root) => {
  "use strict";

  const ext = root.SwipelateExt || {};
  const i18nMod = ext.i18n || (typeof require === "function" ? require("./i18n.js") : null);
  const settingsMod = ext.settings || (typeof require === "function" ? require("./settings.js") : null);
  const layoutMod = ext.layout || (typeof require === "function" ? require("./layout.js") : null);

  const TARGET_LANGUAGES = [
    "vi",
    "en",
    "ja",
    "ko",
    "zh-Hans",
    "zh-Hant",
    "fr",
    "de",
    "es",
    "ru",
    "th",
  ];

  const POPUP_STRINGS = {
    vi: {
      "popup.openAccount": "Tài khoản & Thẻ",
      "popup.displayMode": "Chế độ hiển thị",
      "popup.modeBilingual": "Song ngữ",
      "popup.modeTranslated": "Chỉ bản dịch",
      "popup.modeOriginal": "Chỉ phụ đề gốc",
      "popup.showOriginal": "Hiện dòng gốc",
      "popup.showTranslated": "Hiện dòng dịch",
      "popup.lineOrder": "Thứ tự dòng",
      "popup.anchor": "Vị trí neo",
      "popup.anchorBottom": "Dưới",
      "popup.anchorTop": "Trên",
      "popup.origFontSize": "Cỡ chữ gốc",
      "popup.transFontSize": "Cỡ chữ dịch",
      "popup.providerSection": "Nguồn dịch & Dự phòng",
      "popup.providerLabel": "Nguồn dịch",
      "popup.providerYoutube": "YouTube trực tiếp",
      "popup.providerDesktop": "Swipelate Desktop (tuỳ chọn)",
      "popup.providerServer": "Máy chủ Swipelate",
      "popup.allowFallback": "Cho phép dịch dự phòng trực tuyến khi lỗi",
      "popup.quotaGuest": "Đăng nhập tài khoản để xem và dùng hạn mức máy chủ.",
      "popup.desktopSection": "Kết nối ứng dụng",
      "popup.desktopPair": "Ghép nối",
      "popup.desktopUnpair": "Ngắt kết nối",
      "popup.desktopCodePlaceholder": "Mã 6 số",
      "popup.desktopState.unpaired": "Chưa ghép nối",
      "popup.desktopState.paired": "Đã kết nối",
      "popup.desktopState.not_running": "Chưa chạy",
      "popup.desktopState.update_required": "Cần cập nhật ứng dụng",
      "popup.desktopState.unreachable": "Bị chặn mạng cục bộ",
      "popup.desktopState.unsupported_os": "Chỉ hỗ trợ Windows",
      "popup.desktopHint.unpaired": "Mở Swipelate trên Windows → Cài đặt → Kết nối trình duyệt để lấy mã 6 số.",
      "popup.desktopHint.paired": "Đã kết nối Swipelate Desktop để dịch cục bộ.",
      "popup.desktopHint.not_running": "Hãy mở ứng dụng Swipelate Desktop rồi bấm Thử lại.",
      "popup.desktopHint.update_required": "Phiên bản Swipelate Desktop quá cũ, vui lòng cập nhật.",
      "popup.desktopHint.unreachable": "Trình duyệt chưa cấp quyền truy cập mạng cục bộ (127.0.0.1).",
      "popup.desktopHint.unsupported_os": "Cầu nối Desktop hiện chỉ hỗ trợ trên Windows.",
      "popup.sourceAuto": "Tự động theo video",
      "popup.syncLocal": "Đã lưu trên máy",
      "popup.syncSent": "Đã gửi tới đồng bộ",
      "popup.syncFailed": "Lỗi đồng bộ",
      "popup.saveError": "Không lưu được thay đổi: {message}",
      "popup.desktopCodeLabel": "Mã ghép nối",
      "popup.pairInvalidCode": "Vui lòng nhập mã ghép nối gồm 6 chữ số.",
      "popup.statusNoVideo": "Đang chờ video YouTube",
    },
    en: {
      "popup.openAccount": "Account & Cards",
      "popup.displayMode": "Display mode",
      "popup.modeBilingual": "Bilingual",
      "popup.modeTranslated": "Translated only",
      "popup.modeOriginal": "Original only",
      "popup.showOriginal": "Show original line",
      "popup.showTranslated": "Show translated line",
      "popup.lineOrder": "Line order",
      "popup.anchor": "Anchor",
      "popup.anchorBottom": "Bottom",
      "popup.anchorTop": "Top",
      "popup.origFontSize": "Original font size",
      "popup.transFontSize": "Translation font size",
      "popup.providerSection": "Translation provider & Fallback",
      "popup.providerLabel": "Provider",
      "popup.providerYoutube": "YouTube direct",
      "popup.providerDesktop": "Swipelate Desktop (optional)",
      "popup.providerServer": "Swipelate Server",
      "popup.allowFallback": "Allow online fallback when unavailable",
      "popup.quotaGuest": "Sign in to view and use server translation quota.",
      "popup.desktopSection": "Desktop App",
      "popup.desktopPair": "Pair",
      "popup.desktopUnpair": "Disconnect",
      "popup.desktopCodePlaceholder": "6-digit code",
      "popup.desktopState.unpaired": "Unpaired",
      "popup.desktopState.paired": "Paired",
      "popup.desktopState.not_running": "Not running",
      "popup.desktopState.update_required": "Update required",
      "popup.desktopState.unreachable": "Local access blocked",
      "popup.desktopState.unsupported_os": "Windows only",
      "popup.desktopHint.unpaired": "Open Swipelate Desktop → Settings → Browser Bridge to get a 6-digit code.",
      "popup.desktopHint.paired": "Connected to Swipelate Desktop for local translation.",
      "popup.desktopHint.not_running": "Start Swipelate Desktop and click Retry.",
      "popup.desktopHint.update_required": "Please update Swipelate Desktop to the minimum supported version.",
      "popup.desktopHint.unreachable": "Browser blocked local loopback permission (127.0.0.1).",
      "popup.desktopHint.unsupported_os": "Desktop bridge is currently available on Windows only.",
      "popup.sourceAuto": "Auto (video default)",
      "popup.syncLocal": "Saved locally",
      "popup.syncSent": "Sent to sync",
      "popup.syncFailed": "Sync error",
      "popup.saveError": "Failed to save change: {message}",
      "popup.desktopCodeLabel": "Pairing code",
      "popup.pairInvalidCode": "Please enter a valid 6-digit pairing code.",
      "popup.statusNoVideo": "Waiting for YouTube video",
    },
  };

  function resolveLocale(cfg) {
    if (cfg && (cfg.uiLocale === "vi" || cfg.uiLocale === "en")) return cfg.uiLocale;
    if (i18nMod && typeof i18nMod.detectUiLocale === "function") return i18nMod.detectUiLocale();
    return "vi";
  }

  function tr(loc, key, vars) {
    const lang = loc === "en" ? "en" : "vi";
    if (i18nMod && typeof i18nMod.t === "function") {
      const fromCat = i18nMod.t(lang, key, vars);
      if (fromCat && fromCat !== key) return fromCat;
    }
    const table = POPUP_STRINGS[lang] || POPUP_STRINGS.en;
    let raw = table[key] || POPUP_STRINGS.en[key] || key;
    if (vars && typeof vars === "object") {
      raw = String(raw).replace(/\{\{?([a-zA-Z0-9_.-]+)\}?\}/g, (m, k) =>
        Object.prototype.hasOwnProperty.call(vars, k) && vars[k] != null ? String(vars[k]) : m
      );
    }
    return raw;
  }

  function createPopupController(options) {
    const opts = options || {};
    const doc = opts.document || root.document;
    const chromeApi = opts.chrome !== undefined ? opts.chrome : root.chrome || null;

    let hydrated = false;
    let activeTabId = null;
    let activeTabIsYouTube = false;
    let config = settingsMod && settingsMod.createDefaultSettings ? settingsMod.createDefaultSettings() : {
      uiLocale: "auto",
      autoEnable: true,
      target: "vi",
      bilingual: false,
      activePresetId: "watch",
      customPresets: [],
      style: { fontSize: 22, bgOpacity: 0.8, origPosition: "above" },
      learning: {},
      onboardingDone: false,
      syncEnabled: true,
    };
    let tabEnabled = true;
    let authState = { signedIn: false, email: "", profile: null };
    let desktopStatus = { state: "unpaired" };
    let liveTabStatus = { status: "idle", tracks: [], activeTrackKey: "" };
    let syncBadgeMode = "local"; // local | sent | error
    let errorBannerMsg = "";

    const $ = (id) => (doc ? doc.getElementById(id) : null);

    function sendRuntime(msg) {
      if (typeof opts.sendMessage === "function") {
        return opts.sendMessage(msg);
      }
      if (!chromeApi || !chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== "function") {
        return Promise.resolve({ unsupported: true });
      }
      return new Promise((resolve) => {
        try {
          chromeApi.runtime.sendMessage(msg, (resp) => {
            const err = chromeApi.runtime.lastError;
            if (err) resolve({ ok: false, error: err.message || String(err) });
            else resolve(resp || { ok: false, error: "empty_response" });
          });
        } catch (err) {
          resolve({ ok: false, error: (err && err.message) || "runtime_error" });
        }
      });
    }

    async function queryActiveTab() {
      if (!chromeApi || !chromeApi.tabs || typeof chromeApi.tabs.query !== "function") {
        return null;
      }
      return new Promise((resolve) => {
        try {
          chromeApi.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tab = Array.isArray(tabs) && tabs[0] ? tabs[0] : null;
            resolve(tab);
          });
        } catch {
          resolve(null);
        }
      });
    }

    async function queryTabLiveStatus(tabId) {
      if (!tabId || !chromeApi || !chromeApi.tabs || typeof chromeApi.tabs.sendMessage !== "function") {
        return null;
      }
      return new Promise((resolve) => {
        try {
          chromeApi.tabs.sendMessage(tabId, { type: "SWIPELATE_TAB_QUERY_STATUS" }, (resp) => {
            const err = chromeApi.runtime && chromeApi.runtime.lastError;
            if (err || !resp || !resp.ok) resolve(null);
            else resolve(resp);
          });
        } catch {
          resolve(null);
        }
      });
    }

    async function sendTabCommand(command, extra) {
      if (!activeTabId || !chromeApi || !chromeApi.tabs || typeof chromeApi.tabs.sendMessage !== "function") {
        return;
      }
      try {
        chromeApi.tabs.sendMessage(activeTabId, { type: "SWIPELATE_TAB_COMMAND", command, ...(extra || {}) }, () => {
          void (chromeApi.runtime && chromeApi.runtime.lastError);
        });
      } catch {}
    }

    function getEffectiveLayout() {
      const base =
        layoutMod && layoutMod.fromSettingsStyle
          ? layoutMod.fromSettingsStyle(config.style, config.bilingual)
          : {
              displayMode: config.bilingual ? "bilingual" : "translated",
              showOriginal: Boolean(config.bilingual),
              showTranslated: true,
              lineOrder: "original_first",
              anchor: "bottom",
              originalFontSize: 18,
              translatedFontSize: 22,
              bgOpacity: 80,
            };
      if (layoutMod && layoutMod.normalizeLayout && config.layout) {
        return layoutMod.normalizeLayout({ ...base, ...config.layout }, base);
      }
      return base;
    }

    function setControlsDisabled(disabled) {
      const ids = [
        "tab-enabled",
        "auto-enable",
        "preset-select",
        "target-lang",
        "source-track",
        "display-mode",
        "show-original",
        "show-translated",
        "line-order",
        "anchor-select",
        "orig-font-size",
        "trans-font-size",
        "bg-opacity",
        "reset-style-btn",
        "reset-pos-btn",
        "translation-route",
        "allow-online-fallback",
        "desktop-pair-code",
        "desktop-pair-btn",
        "desktop-open-btn",
        "desktop-retry-btn",
        "desktop-unpair-btn",
        "sync-enabled",
        "replay-onboarding-btn",
      ];
      for (const id of ids) {
        const el = $(id);
        if (el) el.disabled = Boolean(disabled);
      }
    }

    function showError(msg) {
      errorBannerMsg = msg || "";
      const errEl = $("popup-error");
      if (!errEl) return;
      if (!errorBannerMsg) {
        errEl.hidden = true;
        errEl.textContent = "";
      } else {
        errEl.hidden = false;
        errEl.textContent = errorBannerMsg;
      }
    }

    function updateSyncBadgeFromResponse(res) {
      if (!res || !res.ok) {
        syncBadgeMode = "error";
      } else if (res.syncWarning) {
        syncBadgeMode = "error";
      } else if (config.syncEnabled !== false) {
        syncBadgeMode = "sent";
      } else {
        syncBadgeMode = "local";
      }
    }

    async function persistPatch(patch) {
      if (!hydrated) return;
      showError("");
      const res = await sendRuntime({
        type: "SETTINGS_UPDATE",
        tabId: activeTabId,
        patch,
      });

      if (res && res.unsupported) {
        const area = chromeApi && chromeApi.storage && chromeApi.storage.local;
        if (area && typeof area.set === "function") {
          const next = settingsMod && settingsMod.applyPatchWithRevs
            ? settingsMod.applyPatchWithRevs(config, patch)
            : { ...config, ...patch };
          try {
            await new Promise((resolve, reject) => {
              area.set({ swipelate_yt_config: next }, () => {
                const err = chromeApi.runtime && chromeApi.runtime.lastError;
                if (err) reject(new Error(err.message || String(err)));
                else resolve();
              });
            });
            config = { ...config, ...next };
            syncBadgeMode = "local";
          } catch (err) {
            syncBadgeMode = "error";
            showError(tr(resolveLocale(config), "popup.saveError", { message: err.message || String(err) }));
          }
          render();
          return;
        }
      }

      if (!res || !res.ok) {
        syncBadgeMode = "error";
        showError(
          tr(resolveLocale(config), "popup.saveError", {
            message: (res && res.error) || "storage_error",
          })
        );
        render();
        return;
      }

      if (res.config) {
        config = { ...config, ...res.config };
        if (typeof res.config.enabled === "boolean") {
          tabEnabled = res.config.enabled;
        }
      }
      updateSyncBadgeFromResponse(res);
      render();
    }

    async function persistTabEnabled(nextEnabled) {
      if (!hydrated) return;
      showError("");
      const res = await sendRuntime({
        type: "TAB_STATE_SET",
        tabId: activeTabId,
        state: { enabled: Boolean(nextEnabled) },
      });

      if (!res || (!res.ok && !res.unsupported)) {
        showError(
          tr(resolveLocale(config), "popup.saveError", {
            message: (res && res.error) || "tab_state_error",
          })
        );
        render();
        return;
      }

      tabEnabled = Boolean(nextEnabled);
      render();
    }

    function render() {
      if (!doc) return;
      const loc = resolveLocale(config);
      doc.documentElement.lang = loc;
      const layout = getEffectiveLayout();

      const setText = (id, text) => {
        const el = $(id);
        if (el) el.textContent = text;
      };

      setText("popup-title", tr(loc, "popup.title"));
      setText("open-account-btn", tr(loc, "popup.openAccount"));
      setText("sec-main-title", tr(loc, "popup.statusLabel"));
      setText("lbl-tab-enabled", tr(loc, "popup.tabEnabled"));
      setText("lbl-auto-enable", tr(loc, "popup.autoEnable"));
      setText("lbl-preset", tr(loc, "popup.preset"));
      setText("lbl-target", tr(loc, "popup.targetLang"));
      setText("lbl-source-track", tr(loc, "player.trackLabel"));

      const viBtn = $("ui-lang-vi");
      const enBtn = $("ui-lang-en");
      if (viBtn) viBtn.setAttribute("aria-pressed", loc === "vi" ? "true" : "false");
      if (enBtn) enBtn.setAttribute("aria-pressed", loc === "en" ? "true" : "false");

      // Status badge
      const statusBadge = $("video-status-badge");
      const retryRow = $("status-retry-row");
      const statusDetail = $("video-status-detail");
      const retryVideoBtn = $("retry-video-btn");
      if (retryVideoBtn) retryVideoBtn.textContent = tr(loc, "common.retry");

      if (statusBadge) {
        let sText = tr(loc, "popup.statusReady");
        let sClass = "badge";
        let showRetry = false;
        let detail = "";

        if (!hydrated) {
          sText = tr(loc, "common.loading");
        } else if (!activeTabIsYouTube) {
          sText = tr(loc, "popup.statusNoVideo");
        } else if (!tabEnabled) {
          sText = tr(loc, "popup.statusDisabled");
        } else if (liveTabStatus.status === "loading" || liveTabStatus.status === "retrying") {
          sText = tr(loc, "player.statusLoading");
          sClass = "badge badge--warn";
        } else if (liveTabStatus.status === "ready") {
          sText = tr(loc, "player.statusReady");
          sClass = "badge badge--ok";
        } else if (liveTabStatus.status === "same_language") {
          sText = tr(loc, "popup.statusReady");
          detail = tr(loc, "errors.sameLanguage", {
            source: liveTabStatus.sourceLang || "?",
            target: config.target,
          });
        } else if (liveTabStatus.status === "no_tracks") {
          sText = tr(loc, "errors.noTracks");
          sClass = "badge badge--warn";
        } else if (
          liveTabStatus.status === "rate_limited" ||
          liveTabStatus.status === "network_error" ||
          liveTabStatus.status === "empty" ||
          liveTabStatus.status === "parse_error" ||
          liveTabStatus.status === "expired"
        ) {
          sText = tr(
            loc,
            liveTabStatus.status === "rate_limited"
              ? "errors.rateLimited"
              : liveTabStatus.status === "empty"
                ? "errors.emptyCues"
                : liveTabStatus.status === "expired"
                  ? "errors.expired"
                  : "errors.networkError"
          );
          sClass = "badge badge--err";
          showRetry = true;
        }
        statusBadge.textContent = sText;
        statusBadge.className = sClass;
        if (retryRow) retryRow.hidden = !showRetry && !detail;
        if (statusDetail) statusDetail.textContent = detail;
        if (retryVideoBtn) retryVideoBtn.hidden = !showRetry;
      }

      // Checkboxes & selects
      const tabCb = $("tab-enabled");
      if (tabCb) tabCb.checked = Boolean(tabEnabled);

      const autoCb = $("auto-enable");
      if (autoCb) autoCb.checked = config.autoEnable !== false;

      // Presets
      const presetSel = $("preset-select");
      if (presetSel) {
        presetSel.textContent = "";
        const presets = [
          { id: "watch", label: tr(loc, "presets.watchName") },
          { id: "study", label: tr(loc, "presets.studyName") },
        ];
        if (Array.isArray(config.customPresets)) {
          for (const cp of config.customPresets) {
            if (cp && cp.id && cp.name) {
              presets.push({ id: cp.id, label: `${cp.name} (${tr(loc, "common.proBadge")})` });
            }
          }
        }
        for (const p of presets) {
          const opt = doc.createElement("option");
          opt.value = p.id;
          opt.textContent = p.label;
          if (config.activePresetId === p.id) opt.selected = true;
          presetSel.appendChild(opt);
        }
      }

      // Target languages
      const targetSel = $("target-lang");
      if (targetSel) {
        targetSel.textContent = "";
        for (const code of TARGET_LANGUAGES) {
          const opt = doc.createElement("option");
          opt.value = code;
          opt.textContent = `${tr(loc, `languages.${code}`)} (${code})`;
          if (config.target === code) opt.selected = true;
          targetSel.appendChild(opt);
        }
      }

      // Source track selector
      const sourceSel = $("source-track");
      if (sourceSel) {
        sourceSel.textContent = "";
        const autoOpt = doc.createElement("option");
        autoOpt.value = "auto";
        autoOpt.textContent = tr(loc, "popup.sourceAuto");
        sourceSel.appendChild(autoOpt);
        const tracks = Array.isArray(liveTabStatus.tracks) ? liveTabStatus.tracks : [];
        for (const trk of tracks) {
          const opt = doc.createElement("option");
          opt.value = trk.trackKey;
          opt.textContent = trk.label || trk.name || trk.lang;
          if (liveTabStatus.activeTrackKey === trk.trackKey) opt.selected = true;
          sourceSel.appendChild(opt);
        }
      }

      // Style section
      setText("sec-style-summary", tr(loc, "style.sectionTitle"));
      setText("lbl-display-mode", tr(loc, "popup.displayMode"));
      setText("lbl-show-original", tr(loc, "popup.showOriginal"));
      setText("lbl-show-translated", tr(loc, "popup.showTranslated"));
      setText("lbl-line-order", tr(loc, "popup.lineOrder"));
      setText("lbl-anchor", tr(loc, "popup.anchor"));
      setText("lbl-orig-size", `${tr(loc, "popup.origFontSize")} (${layout.originalFontSize}px)`);
      setText("lbl-trans-size", `${tr(loc, "popup.transFontSize")} (${layout.translatedFontSize}px)`);
      setText("lbl-bg-opacity", `${tr(loc, "style.bgOpacity")} (${Math.round(layout.bgOpacity)}%)`);
      setText("reset-style-btn", tr(loc, "style.resetStyle"));
      setText("reset-pos-btn", tr(loc, "style.resetPosition"));

      const modeSel = $("display-mode");
      if (modeSel) {
        modeSel.textContent = "";
        for (const m of [
          { id: "bilingual", label: tr(loc, "popup.modeBilingual") },
          { id: "translated", label: tr(loc, "popup.modeTranslated") },
          { id: "original", label: tr(loc, "popup.modeOriginal") },
        ]) {
          const opt = doc.createElement("option");
          opt.value = m.id;
          opt.textContent = m.label;
          if (layout.displayMode === m.id) opt.selected = true;
          modeSel.appendChild(opt);
        }
      }

      const showOrigCb = $("show-original");
      if (showOrigCb) showOrigCb.checked = Boolean(layout.showOriginal);
      const showTransCb = $("show-translated");
      if (showTransCb) showTransCb.checked = Boolean(layout.showTranslated);

      const orderSel = $("line-order");
      if (orderSel) {
        orderSel.textContent = "";
        for (const o of [
          { id: "original_first", label: tr(loc, "style.origAbove") },
          { id: "translated_first", label: tr(loc, "style.origBelow") },
        ]) {
          const opt = doc.createElement("option");
          opt.value = o.id;
          opt.textContent = o.label;
          if (layout.lineOrder === o.id) opt.selected = true;
          orderSel.appendChild(opt);
        }
      }

      const anchorSel = $("anchor-select");
      if (anchorSel) {
        anchorSel.textContent = "";
        for (const a of [
          { id: "bottom", label: tr(loc, "popup.anchorBottom") },
          { id: "top", label: tr(loc, "popup.anchorTop") },
        ]) {
          const opt = doc.createElement("option");
          opt.value = a.id;
          opt.textContent = a.label;
          if (layout.anchor === a.id) opt.selected = true;
          anchorSel.appendChild(opt);
        }
      }

      const origSizeInput = $("orig-font-size");
      if (origSizeInput) origSizeInput.value = String(layout.originalFontSize);
      const transSizeInput = $("trans-font-size");
      if (transSizeInput) transSizeInput.value = String(layout.translatedFontSize);
      const bgOpacityInput = $("bg-opacity");
      if (bgOpacityInput) bgOpacityInput.value = String(Math.round(layout.bgOpacity));

      const previewHost = $("style-preview-host");
      if (previewHost && layoutMod && typeof layoutMod.renderPreview === "function") {
        layoutMod.renderPreview(previewHost, layout, { locale: loc });
      }

      // Provider & Fallback
      setText("sec-provider-summary", tr(loc, "popup.providerSection"));
      setText("lbl-route", tr(loc, "popup.providerLabel"));
      setText("lbl-allow-fallback", tr(loc, "popup.allowFallback"));

      const routeSel = $("translation-route");
      if (routeSel) {
        routeSel.textContent = "";
        for (const r of [
          { id: "youtube_timedtext", label: tr(loc, "popup.providerYoutube") },
          { id: "desktop", label: tr(loc, "popup.providerDesktop") },
          { id: "swipelate_server", label: tr(loc, "popup.providerServer") },
        ]) {
          const opt = doc.createElement("option");
          opt.value = r.id;
          opt.textContent = r.label;
          if ((config.translationRoute || "youtube_timedtext") === r.id) opt.selected = true;
          routeSel.appendChild(opt);
        }
      }

      const allowFbCb = $("allow-online-fallback");
      if (allowFbCb) allowFbCb.checked = Boolean(config.allowOnlineFallback);

      const quotaEl = $("server-quota-text");
      if (quotaEl) {
        if (authState.signedIn && authState.profile) {
          const prof = authState.profile;
          if (prof.plan === "pro") {
            quotaEl.textContent = tr(loc, "server.quotaRemaining", {
              remaining: prof.remaining ?? 0,
              limit: prof.monthly_limit ?? 0,
            });
          } else {
            quotaEl.textContent = tr(loc, "server.quotaRemaining", {
              remaining: prof.trial_left ?? prof.remaining ?? 0,
              limit: prof.trial_limit ?? prof.monthly_limit ?? 20,
            });
          }
        } else {
          quotaEl.textContent = tr(loc, "popup.quotaGuest");
        }
      }

      // Desktop Connection
      setText("sec-desktop-title", tr(loc, "popup.desktopSection"));
      const dState = (desktopStatus && desktopStatus.state) || "unpaired";
      const dBadge = $("desktop-status-badge");
      if (dBadge) {
        dBadge.textContent = tr(loc, `popup.desktopState.${dState}`);
        dBadge.className =
          dState === "paired"
            ? "badge badge--ok"
            : dState === "unsupported_os" || dState === "unpaired"
              ? "badge"
              : "badge badge--warn";
      }
      setText("desktop-hint", tr(loc, `popup.desktopHint.${dState}`));
      const pairCodeInput = $("desktop-pair-code");
      if (pairCodeInput) {
        pairCodeInput.placeholder = tr(loc, "popup.desktopCodePlaceholder");
        pairCodeInput.setAttribute("aria-label", tr(loc, "popup.desktopCodeLabel"));
      }
      setText("desktop-pair-btn", tr(loc, "popup.desktopPair"));
      setText("desktop-open-btn", tr(loc, "bridge.openDesktopApp"));
      setText("desktop-retry-btn", tr(loc, "common.retry"));
      setText("desktop-unpair-btn", tr(loc, "popup.desktopUnpair"));

      const pairRow = $("desktop-pair-row");
      if (pairRow) pairRow.hidden = dState === "paired" || dState === "unsupported_os";
      const unpairBtn = $("desktop-unpair-btn");
      if (unpairBtn) unpairBtn.hidden = dState !== "paired";

      // Sync & Onboarding
      setText("sec-sync-title", tr(loc, "sync.title"));
      setText("lbl-sync-enabled", tr(loc, "sync.enableSync"));
      setText("replay-onboarding-btn", tr(loc, "onboarding.replayTour"));

      const syncCb = $("sync-enabled");
      if (syncCb) syncCb.checked = config.syncEnabled !== false;

      const syncBadge = $("sync-status-badge");
      if (syncBadge) {
        if (syncBadgeMode === "error") {
          syncBadge.textContent = tr(loc, "popup.syncFailed");
          syncBadge.className = "badge badge--err";
        } else if (syncBadgeMode === "sent" && config.syncEnabled !== false) {
          syncBadge.textContent = tr(loc, "popup.syncSent");
          syncBadge.className = "badge badge--ok";
        } else {
          syncBadge.textContent = tr(loc, "popup.syncLocal");
          syncBadge.className = "badge";
        }
      }

      // Footer
      const manifestVer =
        chromeApi && chromeApi.runtime && typeof chromeApi.runtime.getManifest === "function"
          ? chromeApi.runtime.getManifest().version
          : "0.2.0";
      setText("footer-version", tr(loc, "popup.footerVersion", { version: manifestVer }));
      setText("footer-hint", tr(loc, "popup.hintLiveApply"));
    }

    function bindEvents() {
      if (!doc) return;

      const on = (id, ev, handler) => {
        const el = $(id);
        if (el) el.addEventListener(ev, handler);
      };

      on("ui-lang-vi", "click", () => persistPatch({ uiLocale: "vi" }));
      on("ui-lang-en", "click", () => persistPatch({ uiLocale: "en" }));

      on("open-account-btn", "click", () => {
        const url =
          chromeApi && chromeApi.runtime && typeof chromeApi.runtime.getURL === "function"
            ? chromeApi.runtime.getURL("account.html")
            : "account.html";
        if (chromeApi && chromeApi.tabs && typeof chromeApi.tabs.create === "function") {
          chromeApi.tabs.create({ url });
        } else if (typeof root.open === "function") {
          root.open(url, "_blank", "noopener,noreferrer");
        }
      });

      on("tab-enabled", "change", (e) => persistTabEnabled(e.target.checked));
      on("auto-enable", "change", (e) => persistPatch({ autoEnable: e.target.checked }));
      on("retry-video-btn", "click", () => sendTabCommand("retry"));

      on("preset-select", "change", (e) => {
        const presetId = e.target.value;
        const isPro = Boolean(authState && authState.profile && authState.profile.plan === "pro");
        try {
          if (settingsMod && typeof settingsMod.applyPreset === "function") {
            const next = settingsMod.applyPreset(config, presetId, { isPro });
            persistPatch({
              activePresetId: next.activePresetId,
              bilingual: next.bilingual,
              learning: next.learning,
              style: next.style,
              target: next.target,
              layout: {
                ...getEffectiveLayout(),
                displayMode: next.bilingual ? "bilingual" : "translated",
                showOriginal: next.bilingual,
                showTranslated: true,
              },
            });
            return;
          }
        } catch (err) {
          showError(err && err.message ? err.message : tr(resolveLocale(config), "account.proFeatureNotice"));
          render();
          return;
        }
        persistPatch({ activePresetId: presetId, bilingual: presetId === "study" });
      });

      on("target-lang", "change", (e) => persistPatch({ target: e.target.value }));

      on("source-track", "change", (e) => {
        const val = e.target.value;
        if (val === "auto") {
          persistPatch({ sourceLang: "auto" });
        } else {
          liveTabStatus.activeTrackKey = val;
          sendTabCommand("selectTrack", { trackKey: val });
        }
      });

      on("display-mode", "change", (e) => {
        const mode = e.target.value;
        const layout = getEffectiveLayout();
        const nextL =
          layoutMod && layoutMod.setDisplayMode
            ? layoutMod.setDisplayMode(layout, mode)
            : { ...layout, displayMode: mode, showOriginal: mode !== "translated", showTranslated: mode !== "original" };
        persistPatch({
          bilingual: mode === "bilingual",
          layout: nextL,
        });
      });

      on("show-original", "change", (e) => {
        const layout = getEffectiveLayout();
        if (layoutMod && layoutMod.trySetLineVisibility) {
          const res = layoutMod.trySetLineVisibility(layout, "original", e.target.checked);
          if (res.blocked) {
            e.target.checked = true;
            return;
          }
          persistPatch({
            bilingual: res.layout.displayMode === "bilingual",
            layout: res.layout,
          });
        }
      });

      on("show-translated", "change", (e) => {
        const layout = getEffectiveLayout();
        if (layoutMod && layoutMod.trySetLineVisibility) {
          const res = layoutMod.trySetLineVisibility(layout, "translated", e.target.checked);
          if (res.blocked) {
            e.target.checked = true;
            return;
          }
          persistPatch({
            bilingual: res.layout.displayMode === "bilingual",
            layout: res.layout,
          });
        }
      });

      on("line-order", "change", (e) => {
        const order = e.target.value;
        const layout = getEffectiveLayout();
        persistPatch({
          style: { ...config.style, origPosition: order === "translated_first" ? "below" : "above" },
          layout: { ...layout, lineOrder: order },
        });
      });

      on("anchor-select", "change", (e) => {
        const layout = getEffectiveLayout();
        const nextL = layoutMod && layoutMod.setAnchor ? layoutMod.setAnchor(layout, e.target.value) : { ...layout, anchor: e.target.value };
        persistPatch({ layout: nextL });
      });

      on("orig-font-size", "change", (e) => {
        const layout = getEffectiveLayout();
        const val = Number(e.target.value);
        persistPatch({ layout: { ...layout, originalFontSize: val } });
      });

      on("trans-font-size", "change", (e) => {
        const layout = getEffectiveLayout();
        const val = Number(e.target.value);
        persistPatch({
          style: { ...config.style, fontSize: val },
          layout: { ...layout, translatedFontSize: val },
        });
      });

      on("bg-opacity", "change", (e) => {
        const layout = getEffectiveLayout();
        const pct = Number(e.target.value);
        persistPatch({
          style: { ...config.style, bgOpacity: pct / 100 },
          layout: { ...layout, bgOpacity: pct },
        });
      });

      on("reset-style-btn", "click", () => {
        const defStyle = settingsMod && settingsMod.DEFAULT_STYLE ? { ...settingsMod.DEFAULT_STYLE } : {};
        const defLayout = layoutMod && layoutMod.resetToDefaults ? layoutMod.resetToDefaults() : {};
        persistPatch({
          bilingual: false,
          style: defStyle,
          layout: defLayout,
        });
      });

      on("reset-pos-btn", "click", () => {
        const layout = getEffectiveLayout();
        const nextL = layoutMod && layoutMod.resetPosition ? layoutMod.resetPosition(layout) : layout;
        persistPatch({ layout: nextL });
      });

      on("translation-route", "change", (e) => persistPatch({ translationRoute: e.target.value }));
      on("allow-online-fallback", "change", (e) => persistPatch({ allowOnlineFallback: e.target.checked }));

      on("desktop-pair-btn", "click", async () => {
        const codeEl = $("desktop-pair-code");
        const code = codeEl ? codeEl.value.trim() : "";
        if (!/^\d{6}$/.test(code)) {
          showError(tr(resolveLocale(config), "popup.pairInvalidCode"));
          return;
        }
        showError("");
        const res = await sendRuntime({ type: "DESKTOP_PAIR", code });
        if (res && res.ok) {
          desktopStatus = { ...desktopStatus, state: res.state || "paired", version: res.version, platform: res.platform };
          if (codeEl) codeEl.value = "";
        } else {
          desktopStatus = { ...desktopStatus, state: (res && res.state) || "unpaired", lastError: res && res.error };
          showError((res && res.error) || tr(resolveLocale(config), "bridge.syncFailed"));
        }
        render();
      });

      on("desktop-open-btn", "click", () => sendRuntime({ type: "DESKTOP_OPEN" }));
      on("desktop-retry-btn", "click", async () => {
        const res = await sendRuntime({ type: "DESKTOP_HEALTH", ignoreMissingPermission: true });
        if (res && res.ok && res.status) desktopStatus = res.status;
        render();
      });
      on("desktop-unpair-btn", "click", async () => {
        const res = await sendRuntime({ type: "DESKTOP_UNPAIR" });
        if (res && res.ok) desktopStatus = { state: "unpaired" };
        render();
      });

      on("sync-enabled", "change", (e) => persistPatch({ syncEnabled: e.target.checked }));
      on("replay-onboarding-btn", "click", () => persistPatch({ onboardingDone: false }));
    }

    async function hydrate() {
      setControlsDisabled(true);
      render();

      const tab = await queryActiveTab();
      activeTabId = tab && tab.id !== undefined ? tab.id : null;
      const tabUrl = (tab && tab.url) || "";
      activeTabIsYouTube = /^https:\/\/(www\.youtube\.com|www\.youtube-nocookie\.com)\//i.test(tabUrl);

      const [initRes, liveStatus] = await Promise.all([
        sendRuntime({ type: "POPUP_INIT", tabId: activeTabId }),
        // tab.url is hidden without the tabs permission; only our content script answers this.
        queryTabLiveStatus(activeTabId),
      ]);
      if (liveStatus) activeTabIsYouTube = true;

      if (initRes && initRes.ok) {
        if (initRes.config) config = { ...config, ...initRes.config };
        if (typeof initRes.config?.enabled === "boolean") tabEnabled = initRes.config.enabled;
        if (initRes.authState) authState = initRes.authState;
        if (initRes.desktopStatus) desktopStatus = initRes.desktopStatus;
      } else if (initRes && initRes.unsupported && chromeApi && chromeApi.storage && chromeApi.storage.local) {
        const items = await new Promise((resolve) => {
          chromeApi.storage.local.get(["swipelate_yt_config", "swipelate_yt_extra_prefs"], (res) => resolve(res || {}));
        });
        const merged = { ...(items.swipelate_yt_config || {}), ...(items.swipelate_yt_extra_prefs || {}) };
        config = { ...config, ...merged };
        tabEnabled = config.autoEnable !== false;
      }

      if (liveStatus && liveStatus.ok) {
        liveTabStatus = liveStatus;
        if (typeof liveStatus.enabled === "boolean") tabEnabled = liveStatus.enabled;
      }

      hydrated = true;
      setControlsDisabled(false);
      render();
    }

    if (chromeApi && chromeApi.storage && chromeApi.storage.onChanged) {
      chromeApi.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !hydrated) return;
        if (changes.swipelate_yt_config && changes.swipelate_yt_config.newValue) {
          config = { ...config, ...changes.swipelate_yt_config.newValue };
        }
        if (changes.swipelate_yt_extra_prefs && changes.swipelate_yt_extra_prefs.newValue) {
          config = { ...config, ...changes.swipelate_yt_extra_prefs.newValue };
        }
        if (changes.swipelate_ext_tab_states && activeTabId !== null) {
          const all = changes.swipelate_ext_tab_states.newValue || {};
          const entry = all[String(activeTabId)];
          if (entry && typeof entry.enabled === "boolean") {
            tabEnabled = entry.enabled;
          }
        }
        render();
      });
    }

    bindEvents();
    const readyPromise = hydrate();

    return {
      ready: readyPromise,
      isHydrated: () => hydrated,
      getState: () => ({ config, tabEnabled, authState, desktopStatus, liveTabStatus }),
      render,
    };
  }

  if (root.document && root.document.getElementById("target-lang")) {
    const start = () => {
      root.SwipelateExt = root.SwipelateExt || {};
      root.SwipelateExt.popup = createPopupController();
    };
    if (root.document.readyState === "loading") {
      root.document.addEventListener("DOMContentLoaded", start, { once: true });
    } else {
      start();
    }
  }

  const api = { createPopupController };
  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.popupApi = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
