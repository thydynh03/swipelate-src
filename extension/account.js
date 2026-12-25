// Swipelate YouTube Extension — Trusted Account, OTP Auth, Plan Inspection, Sync & Backup Page.
((root) => {
  "use strict";

  const AUTH_LOCAL_STORAGE_KEY = "swipelate_auth_session";
  const DEFAULT_API_BASE = "https://api.swipelate.com";
  const PRICING_URL = "https://swipelate.com/pricing.html";

  const i18nMod =
    (root.SwipelateExt && root.SwipelateExt.i18n) ||
    (typeof require === "function" ? require("./i18n.js") : null);
  const vocabMod =
    (root.SwipelateExt && root.SwipelateExt.vocab) ||
    (typeof require === "function" ? require("./vocab.js") : null);

  const EXTRA_STRINGS = {
    vi: {
      "account.subtitle": "Đăng nhập bằng mã email để đồng bộ từ vựng & hạn mức Pro",
      "account.authHeading": "Đăng nhập bằng Email",
      "account.authIntro": "Nhập email để nhận mã 6 số, không cần mật khẩu.",
      "account.changeEmail": "Đổi email",
      "account.profileHeading": "Thông tin tài khoản",
      "account.planStatusLabel": "Trạng thái gói",
      "account.quotaLabel": "Hạn mức còn lại",
      "account.quotaTrial": "{count} lượt dùng thử",
      "account.quotaPro": "{remaining}/{limit} lượt tháng · {daily} hôm nay",
      "account.graceUntil": "Ân hạn đến {date}",
      "account.refreshMe": "Làm mới trạng thái",
      "account.signedOutDevices": "Tài khoản giới hạn tối đa 4 thiết bị: đã tự động đăng xuất {count} thiết bị cũ nhất.",
      "account.sessionExpired": "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại (thẻ lưu trên máy vẫn được giữ nguyên).",
      "account.signedOutOk": "Đã đăng xuất.",
      "account.emailInvalid": "Vui lòng nhập địa chỉ email hợp lệ.",
      "account.codeInvalid": "Vui lòng nhập mã xác nhận 6 số.",
      "account.guestHeading": "Phát hiện thẻ từ vựng trên máy",
      "account.guestPrompt": "Bạn có {count} thẻ từ đã lưu trước khi đăng nhập. Bạn muốn gộp vào tài khoản {email} không?",
      "account.guestMergeBtn": "Gộp vào tài khoản",
      "account.guestKeepBtn": "Giữ riêng trên máy",
      "account.guestMergedDone": "Đã gộp {count} thẻ vào tài khoản.",
      "account.guestKeptDone": "Đã giữ riêng thẻ khách trên máy.",
      "account.vocabHeading": "Từ vựng & Đồng bộ",
      "account.vocabCountLabel": "Thẻ đang lưu",
      "account.vocabPendingLabel": "Chờ đồng bộ",
      "account.syncLocalSaved": "Đã lưu trên máy",
      "account.syncPending": "Đang chờ đồng bộ…",
      "account.syncSynced": "Đã đồng bộ",
      "account.syncSyncing": "Đang đồng bộ…",
      "account.syncAuthRequired": "Cần đăng nhập lại",
      "account.syncRateLimited": "Tạm giới hạn ({seconds}s)",
      "account.syncError": "Lỗi đồng bộ (đã giữ trên máy)",
      "account.syncResult": "Đã đồng bộ: đẩy {pushed}, nhận {pulled} thẻ.",
      "account.syncLastAt": "Đồng bộ lần cuối lúc {time}",
      "account.syncNeedLogin": "Đăng nhập để đồng bộ từ vựng lên đám mây. Dữ liệu hiện vẫn an toàn trên máy.",
      "account.exportSuccess": "Đã xuất {count} thẻ ra tệp JSON tương thích Desktop.",
    },
    en: {
      "account.subtitle": "Sign in with email code to sync flashcards & Pro quota",
      "account.authHeading": "Sign in with Email",
      "account.authIntro": "Enter your email to receive a 6-digit code, no password needed.",
      "account.changeEmail": "Change email",
      "account.profileHeading": "Account details",
      "account.planStatusLabel": "Plan status",
      "account.quotaLabel": "Remaining quota",
      "account.quotaTrial": "{count} trial uses left",
      "account.quotaPro": "{remaining}/{limit} monthly · {daily} today",
      "account.graceUntil": "Grace period until {date}",
      "account.refreshMe": "Refresh status",
      "account.signedOutDevices": "Up to 4 active devices are allowed: {count} oldest session(s) were automatically signed out.",
      "account.sessionExpired": "Session expired. Please sign in again (your local flashcards are safely preserved).",
      "account.signedOutOk": "Signed out.",
      "account.emailInvalid": "Please enter a valid email address.",
      "account.codeInvalid": "Please enter the 6-digit verification code.",
      "account.guestHeading": "Local flashcards found",
      "account.guestPrompt": "You have {count} flashcards saved before signing in. Merge them into {email}?",
      "account.guestMergeBtn": "Merge into account",
      "account.guestKeepBtn": "Keep separate locally",
      "account.guestMergedDone": "Merged {count} flashcards into your account.",
      "account.guestKeptDone": "Kept guest flashcards separate locally.",
      "account.vocabHeading": "Vocabulary & Sync",
      "account.vocabCountLabel": "Saved cards",
      "account.vocabPendingLabel": "Pending sync",
      "account.syncLocalSaved": "Saved locally",
      "account.syncPending": "Pending sync…",
      "account.syncSynced": "Synced",
      "account.syncSyncing": "Syncing…",
      "account.syncAuthRequired": "Sign in required",
      "account.syncRateLimited": "Rate limited ({seconds}s)",
      "account.syncError": "Sync error (kept locally)",
      "account.syncResult": "Synced: {pushed} pushed, {pulled} pulled.",
      "account.syncLastAt": "Last synced at {time}",
      "account.syncNeedLogin": "Sign in to sync your flashcards across devices. Local cards stay safe offline.",
      "account.exportSuccess": "Exported {count} flashcards as Desktop-compatible JSON.",
    },
  };

  function normalizeLocale(lang) {
    if (i18nMod && typeof i18nMod.normalizeUiLocale === "function") {
      return i18nMod.normalizeUiLocale(lang);
    }
    return typeof lang === "string" && lang.trim().toLowerCase().startsWith("vi") ? "vi" : "en";
  }

  function tr(lang, key, vars) {
    const loc = normalizeLocale(lang);
    if (i18nMod && typeof i18nMod.t === "function") {
      const fromCatalog = i18nMod.t(loc, key, vars);
      if (fromCatalog !== key) return fromCatalog;
    }
    const table = EXTRA_STRINGS[loc] || EXTRA_STRINGS.en;
    let template = table[key] || EXTRA_STRINGS.en[key] || key;
    if (vars && typeof vars === "object") {
      template = String(template).replace(/\{\{?([a-zA-Z0-9_.-]+)\}?\}/g, (m, name) =>
        Object.prototype.hasOwnProperty.call(vars, name) && vars[name] != null ? String(vars[name]) : m
      );
    }
    return template;
  }

  function formatDate(isoStr, lang) {
    if (!isoStr) return "—";
    const ms = Date.parse(isoStr);
    if (Number.isNaN(ms)) return String(isoStr);
    const loc = normalizeLocale(lang) === "vi" ? "vi-VN" : "en-US";
    try {
      return new Date(ms).toLocaleDateString(loc, { year: "numeric", month: "short", day: "numeric" });
    } catch {
      return isoStr.slice(0, 10);
    }
  }

  function formatTime(ms, lang) {
    if (!ms) return "";
    const loc = normalizeLocale(lang) === "vi" ? "vi-VN" : "en-US";
    try {
      return new Date(ms).toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  function isNoReceiverError(err) {
    const msg = String((err && err.message) || err || "");
    return /Receiving end does not exist|Could not establish connection|runtime\.sendMessage unavailable/i.test(msg);
  }

  function createDefaultChromeMessenger(chromeObj) {
    const runtime = chromeObj && chromeObj.runtime;
    if (!runtime || typeof runtime.sendMessage !== "function") {
      return null;
    }
    return (message) =>
      new Promise((resolve, reject) => {
        try {
          runtime.sendMessage(message, (response) => {
            const err = runtime.lastError;
            if (err) reject(new Error(err.message || String(err)));
            else resolve(response);
          });
        } catch (e) {
          reject(e);
        }
      });
  }

  function createLocalStorageHelper(chromeObj) {
    const area = chromeObj && chromeObj.storage && chromeObj.storage.local;
    if (area && typeof area.get === "function" && typeof area.set === "function") {
      return {
        async get(key) {
          return new Promise((resolve, reject) => {
            try {
              if (area.get.length <= 1) {
                const res = area.get(key);
                if (res && typeof res.then === "function") {
                  res.then((items) => resolve(items ? items[key] : undefined), reject);
                  return;
                }
              }
              area.get(key, (items) => {
                const err = chromeObj.runtime && chromeObj.runtime.lastError;
                if (err) reject(new Error(err.message || String(err)));
                else resolve(items ? items[key] : undefined);
              });
            } catch (e) {
              reject(e);
            }
          });
        },
        async set(key, val) {
          return new Promise((resolve, reject) => {
            try {
              if (area.set.length <= 1) {
                const res = area.set({ [key]: val });
                if (res && typeof res.then === "function") {
                  res.then(resolve, reject);
                  return;
                }
              }
              area.set({ [key]: val }, () => {
                const err = chromeObj.runtime && chromeObj.runtime.lastError;
                if (err) reject(new Error(err.message || String(err)));
                else resolve();
              });
            } catch (e) {
              reject(e);
            }
          });
        },
      };
    }

    const mem = new Map();
    return {
      async get(key) {
        return mem.get(key);
      },
      async set(key, val) {
        mem.set(key, val);
      },
    };
  }

  class AccountController {
    constructor(options) {
      const opts = options || {};
      this.doc = opts.document || root.document;
      this.win = opts.window || root;
      this.chromeObj = opts.chrome || root.chrome || null;
      this.apiBase = String(opts.apiBase || DEFAULT_API_BASE).replace(/\/+$/, "");
      this.fetchFn =
        typeof opts.fetchFn === "function"
          ? opts.fetchFn
          : typeof root.fetch === "function"
            ? root.fetch.bind(root)
            : null;
      this.sendMessage =
        typeof opts.sendMessage === "function"
          ? opts.sendMessage
          : createDefaultChromeMessenger(this.chromeObj);
      this.localStore = opts.localStorageAdapter || createLocalStorageHelper(this.chromeObj);
      this.vocabStore =
        opts.vocabStore ||
        (vocabMod && new vocabMod.VocabStore({ storage: opts.vocabStorage })) ||
        null;
      this.syncClient =
        opts.syncClient ||
        (vocabMod && new vocabMod.VocabSyncClient({ apiBase: this.apiBase, fetchFn: this.fetchFn })) ||
        null;

      this._hasExplicitLocale = Boolean(opts.uiLocale);
      this.uiLocale = normalizeLocale(
        opts.uiLocale || (i18nMod && typeof i18nMod.detectUiLocale === "function" ? i18nMod.detectUiLocale() : "vi")
      );
      this.pendingEmail = "";
      this.session = {
        signedIn: false,
        email: "",
        userId: "",
        token: "",
        profile: null,
        signedOutDevices: 0,
      };
      this.syncing = false;
      this.guestMigration = { hasGuestCards: false, guestCount: 0 };
      this._els = {};
    }

    async _sendBgOrFallback(message, fallbackFn) {
      if (this.sendMessage) {
        try {
          const resp = await this.sendMessage(message);
          if (resp && resp.unsupported !== true) {
            return resp;
          }
        } catch (err) {
          if (!isNoReceiverError(err)) {
            return { ok: false, error: err && err.message ? err.message : String(err) };
          }
        }
      }
      return await fallbackFn();
    }

    async _readLocalSession() {
      const raw = await this.localStore.get(AUTH_LOCAL_STORAGE_KEY).catch(() => null);
      if (raw && typeof raw === "object" && typeof raw.token === "string" && raw.token) {
        return raw;
      }
      return null;
    }

    async _writeLocalSession(sessionObj) {
      // Strictly trusted chrome.storage.local ONLY — never chrome.storage.sync or postMessage.
      await this.localStore.set(AUTH_LOCAL_STORAGE_KEY, sessionObj || null);
    }

    async _directApi(path, init = {}) {
      if (!this.fetchFn) return { ok: false, status: 0, error: "Fetch unavailable" };
      const headers = {
        "accept-language": this.uiLocale,
        ...(init.headers || {}),
      };
      try {
        const res = await this.fetchFn(`${this.apiBase}${path}`, { ...init, headers });
        const data = await res.json().catch(() => ({}));
        return { ok: res.ok, status: res.status, headers: res.headers, data };
      } catch (err) {
        return { ok: false, status: 0, error: err && err.message ? err.message : "Network error", data: {} };
      }
    }

    async getAuthState() {
      return await this._sendBgOrFallback(
        { type: "SWIPELATE_AUTH_GET_STATE" },
        async () => {
          const local = await this._readLocalSession();
          if (!local) {
            return { ok: true, signedIn: false, email: "", profile: null };
          }
          return {
            ok: true,
            signedIn: true,
            email: local.email || "",
            userId: local.userId || local.email || "",
            token: local.token,
            profile: local.profile || null,
          };
        }
      );
    }

    async startOtp(email) {
      const cleanEmail = String(email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return { ok: false, status: 400, error: tr(this.uiLocale, "account.emailInvalid") };
      }
      const res = await this._sendBgOrFallback(
        { type: "SWIPELATE_AUTH_START", email: cleanEmail },
        async () => {
          const r = await this._directApi("/auth/start", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email: cleanEmail }),
          });
          if (!r.ok) {
            return { ok: false, status: r.status, error: (r.data && r.data.error) || r.error || `HTTP ${r.status}` };
          }
          return { ok: true };
        }
      );
      if (res && res.ok) {
        this.pendingEmail = cleanEmail;
      }
      return res;
    }

    async verifyOtp(email, code) {
      const cleanEmail = String(email || this.pendingEmail || "").trim().toLowerCase();
      const cleanCode = String(code || "").trim();
      if (!/^\d{6}$/.test(cleanCode)) {
        return { ok: false, status: 400, error: tr(this.uiLocale, "account.codeInvalid") };
      }
      const device = `Extension (${(this.win && this.win.navigator && this.win.navigator.platform) || "Browser"})`.slice(0, 80);

      const res = await this._sendBgOrFallback(
        { type: "SWIPELATE_AUTH_VERIFY", email: cleanEmail, code: cleanCode, device },
        async () => {
          const r = await this._directApi("/auth/verify", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email: cleanEmail, code: cleanCode, device }),
          });
          if (!r.ok || !r.data || !r.data.token) {
            return { ok: false, status: r.status, error: (r.data && r.data.error) || r.error || `HTTP ${r.status}` };
          }
          await this._writeLocalSession({
            token: r.data.token,
            email: cleanEmail,
            userId: cleanEmail,
            profile: null,
          });
          return {
            ok: true,
            email: cleanEmail,
            token: r.data.token,
            signed_out: Number(r.data.signed_out) || 0,
          };
        }
      );

      if (res && res.ok) {
        this.session = {
          signedIn: true,
          email: res.email || cleanEmail,
          userId: res.userId || res.email || cleanEmail,
          token: res.token || "",
          profile: res.profile || null,
          signedOutDevices: Number(res.signed_out) || 0,
        };
        this.pendingEmail = "";
        if (this.vocabStore) {
          await this.vocabStore.setScope(this.session.userId || this.session.email);
          this.guestMigration = await this.vocabStore.getGuestMigrationStatus(this.session.userId || this.session.email);
        }
        await this.refreshMe();
      }
      return res;
    }

    async refreshMe() {
      if (!this.session.signedIn) return { ok: false, status: 401 };
      const res = await this._sendBgOrFallback(
        { type: "SWIPELATE_AUTH_ME" },
        async () => {
          const local = await this._readLocalSession();
          const token = this.session.token || (local && local.token) || "";
          if (!token) return { ok: false, status: 401, error: "Not signed in" };
          const r = await this._directApi("/me", {
            method: "GET",
            headers: { authorization: `Bearer ${token}` },
          });
          if (r.status === 401) {
            await this._writeLocalSession(null);
            return { ok: false, status: 401, error: (r.data && r.data.error) || "Session expired" };
          }
          if (!r.ok) {
            return { ok: false, status: r.status, error: (r.data && r.data.error) || r.error || `HTTP ${r.status}` };
          }
          await this._writeLocalSession({
            token,
            email: (r.data && r.data.email) || this.session.email,
            userId: (r.data && r.data.email) || this.session.userId || this.session.email,
            profile: r.data,
          });
          return { ok: true, profile: r.data };
        }
      );

      if (res && res.status === 401) {
        this.session.signedIn = false;
        this.session.token = "";
        this.session.profile = null;
        if (this.vocabStore) {
          await this.vocabStore.markSyncError(vocabMod.SYNC_STATUS.AUTH_REQUIRED, tr(this.uiLocale, "account.sessionExpired"));
        }
        return res;
      }

      if (res && res.ok && res.profile) {
        this.session.profile = res.profile;
        if (res.profile.email) {
          this.session.email = res.profile.email;
        }
      }
      return res;
    }

    async logout() {
      await this._sendBgOrFallback(
        { type: "SWIPELATE_AUTH_LOGOUT" },
        async () => {
          const local = await this._readLocalSession();
          const token = this.session.token || (local && local.token) || "";
          if (token) {
            await this._directApi("/auth/logout", {
              method: "POST",
              headers: { authorization: `Bearer ${token}` },
            }).catch(() => {});
          }
          await this._writeLocalSession(null);
          return { ok: true };
        }
      );

      this.session = {
        signedIn: false,
        email: "",
        userId: "",
        token: "",
        profile: null,
        signedOutDevices: 0,
      };
      this.guestMigration = { hasGuestCards: false, guestCount: 0 };
      if (this.vocabStore) {
        await this.vocabStore.setScope("guest");
      }
      return { ok: true };
    }

    async syncVocab() {
      if (!this.vocabStore) return { ok: false, error: "Vocab store unavailable" };
      if (!this.session.signedIn) {
        return { ok: false, status: 401, authRequired: true, error: tr(this.uiLocale, "account.syncNeedLogin") };
      }

      this.syncing = true;
      this.render();

      try {
        const scope = this.session.userId || this.session.email;
        const bgRes = await this._sendBgOrFallback(
          { type: "SWIPELATE_VOCAB_SYNC", scope },
          async () => ({ unsupported: true })
        );

        let result;
        if (bgRes && bgRes.unsupported !== true) {
          result = bgRes;
          await this.vocabStore.load(scope);
        } else if (this.syncClient) {
          const local = await this._readLocalSession();
          const token = this.session.token || (local && local.token) || "";
          result = await this.syncClient.sync(this.vocabStore, { token });
        } else {
          result = { ok: false, error: "Sync client unavailable" };
        }

        if (result && result.status === 401) {
          this.session.signedIn = false;
          this.session.token = "";
          await this._writeLocalSession(null);
        }
        return result;
      } finally {
        this.syncing = false;
        this.render();
      }
    }

    async mergeGuestCards() {
      if (!this.vocabStore || !this.session.signedIn) return { mergedCount: 0 };
      const res = await this.vocabStore.mergeGuestIntoAccount(this.session.userId || this.session.email);
      this.guestMigration = { hasGuestCards: false, guestCount: 0 };
      this.render();
      return res;
    }

    async keepGuestSeparate() {
      if (!this.vocabStore || !this.session.signedIn) return;
      await this.vocabStore.keepGuestSeparate(this.session.userId || this.session.email);
      this.guestMigration = { hasGuestCards: false, guestCount: 0 };
      this.render();
    }

    exportJson() {
      if (!this.vocabStore) return "";
      const jsonText = this.vocabStore.exportDesktopJsonString(true);
      const count = this.vocabStore.getActiveCount();
      if (this.doc && typeof this.win.Blob === "function" && this.win.URL && typeof this.win.URL.createObjectURL === "function") {
        const blob = new this.win.Blob([jsonText], { type: "application/json" });
        const url = this.win.URL.createObjectURL(blob);
        const a = this.doc.createElement("a");
        const day = new Date().toISOString().slice(0, 10);
        a.href = url;
        a.download = `swipelate-vocab-${day}.json`;
        a.click();
        setTimeout(() => this.win.URL.revokeObjectURL(url), 1000);
      }
      this.setAlert(tr(this.uiLocale, "account.exportSuccess", { count }), "info");
      return jsonText;
    }

    setAlert(message, tone = "info") {
      const el = this._els.globalAlert;
      if (!el) return;
      if (!message) {
        el.hidden = true;
        el.textContent = "";
        return;
      }
      el.hidden = false;
      el.textContent = message;
      el.className = `banner ${tone === "err" ? "banner--err" : tone === "warn" ? "banner--warn" : "banner--info"}`;
    }

    setUiLocale(lang) {
      this.uiLocale = normalizeLocale(lang);
      if (this.doc && this.doc.documentElement) {
        this.doc.documentElement.lang = this.uiLocale;
      }
      this.render();
      return this._saveUiLocale(this.uiLocale);
    }

    async _saveUiLocale(uiLocale) {
      try {
        if (this.sendMessage) {
          const res = await this.sendMessage({ type: "SETTINGS_UPDATE", patch: { uiLocale } });
          if (res && res.ok) return;
        }
      } catch {}
      try {
        const cfg = (await this.localStore.get("swipelate_yt_config")) || {};
        await this.localStore.set("swipelate_yt_config", { ...cfg, uiLocale });
      } catch {}
    }

    bindDom() {
      if (!this.doc) return;
      const $ = (id) => this.doc.getElementById(id);
      this._els = {
        pageTitle: $("page-title"),
        pageSubtitle: $("page-subtitle"),
        langVi: $("lang-vi"),
        langEn: $("lang-en"),
        globalAlert: $("global-alert"),
        authCard: $("auth-card"),
        authHeading: $("auth-heading"),
        authIntro: $("auth-intro"),
        emailLabel: $("email-label"),
        emailInput: $("email-input"),
        sendCodeBtn: $("send-code-btn"),
        otpStartForm: $("otp-start-form"),
        otpVerifyForm: $("otp-verify-form"),
        codeLabel: $("code-label"),
        codeInput: $("code-input"),
        verifyCodeBtn: $("verify-code-btn"),
        changeEmailBtn: $("change-email-btn"),
        profileCard: $("profile-card"),
        profileHeading: $("profile-heading"),
        profileEmail: $("profile-email"),
        planBadge: $("plan-badge"),
        sessionLimitBanner: $("session-limit-banner"),
        planStatusLabel: $("plan-status-label"),
        planStatusValue: $("plan-status-value"),
        quotaLabel: $("quota-label"),
        quotaValue: $("quota-value"),
        upgradeLink: $("upgrade-link"),
        refreshMeBtn: $("refresh-me-btn"),
        logoutBtn: $("logout-btn"),
        guestMergeCard: $("guest-merge-card"),
        guestMergeHeading: $("guest-merge-heading"),
        guestMergeDesc: $("guest-merge-desc"),
        mergeGuestBtn: $("merge-guest-btn"),
        keepGuestBtn: $("keep-guest-btn"),
        vocabCard: $("vocab-card"),
        vocabHeading: $("vocab-heading"),
        syncStatusBadge: $("sync-status-badge"),
        vocabCountLabel: $("vocab-count-label"),
        vocabCountValue: $("vocab-count-value"),
        vocabPendingLabel: $("vocab-pending-label"),
        vocabPendingValue: $("vocab-pending-value"),
        syncDetailHint: $("sync-detail-hint"),
        syncNowBtn: $("sync-now-btn"),
        exportJsonBtn: $("export-json-btn"),
      };

      const { els } = { els: this._els };

      if (els.langVi) els.langVi.addEventListener("click", () => this.setUiLocale("vi"));
      if (els.langEn) els.langEn.addEventListener("click", () => this.setUiLocale("en"));

      if (els.otpStartForm) {
        els.otpStartForm.addEventListener("submit", async (e) => {
          e.preventDefault();
          const email = els.emailInput ? els.emailInput.value : "";
          if (els.sendCodeBtn) els.sendCodeBtn.disabled = true;
          this.setAlert("", "info");
          try {
            const res = await this.startOtp(email);
            if (!res || !res.ok) {
              this.setAlert((res && res.error) || tr(this.uiLocale, "account.emailInvalid"), "err");
              return;
            }
            if (els.otpVerifyForm) els.otpVerifyForm.hidden = false;
            if (els.otpStartForm) els.otpStartForm.hidden = true;
            this.setAlert(tr(this.uiLocale, "account.codeSent", { email: this.pendingEmail }), "info");
            if (els.codeInput) els.codeInput.focus();
          } finally {
            if (els.sendCodeBtn) els.sendCodeBtn.disabled = false;
          }
        });
      }

      if (els.changeEmailBtn) {
        els.changeEmailBtn.addEventListener("click", () => {
          this.pendingEmail = "";
          if (els.otpVerifyForm) els.otpVerifyForm.hidden = true;
          if (els.otpStartForm) els.otpStartForm.hidden = false;
          if (els.codeInput) els.codeInput.value = "";
          if (els.emailInput) els.emailInput.focus();
        });
      }

      if (els.otpVerifyForm) {
        els.otpVerifyForm.addEventListener("submit", async (e) => {
          e.preventDefault();
          const email = this.pendingEmail || (els.emailInput ? els.emailInput.value : "");
          const code = els.codeInput ? els.codeInput.value : "";
          if (els.verifyCodeBtn) els.verifyCodeBtn.disabled = true;
          this.setAlert("", "info");
          try {
            const res = await this.verifyOtp(email, code);
            if (!res || !res.ok) {
              this.setAlert((res && res.error) || tr(this.uiLocale, "account.codeInvalid"), "err");
              return;
            }
            if (els.codeInput) els.codeInput.value = "";
            if (els.otpVerifyForm) els.otpVerifyForm.hidden = true;
            if (els.otpStartForm) els.otpStartForm.hidden = false;
            this.render();
          } finally {
            if (els.verifyCodeBtn) els.verifyCodeBtn.disabled = false;
          }
        });
      }

      if (els.refreshMeBtn) {
        els.refreshMeBtn.addEventListener("click", async () => {
          els.refreshMeBtn.disabled = true;
          try {
            const res = await this.refreshMe();
            if (res && res.status === 401) {
              this.setAlert(tr(this.uiLocale, "account.sessionExpired"), "warn");
            } else if (res && !res.ok) {
              this.setAlert(res.error || "Error", "err");
            }
            this.render();
          } finally {
            els.refreshMeBtn.disabled = false;
          }
        });
      }

      if (els.logoutBtn) {
        els.logoutBtn.addEventListener("click", async () => {
          els.logoutBtn.disabled = true;
          try {
            await this.logout();
            this.setAlert(tr(this.uiLocale, "account.signedOutOk"), "info");
            this.render();
          } finally {
            els.logoutBtn.disabled = false;
          }
        });
      }

      if (els.mergeGuestBtn) {
        els.mergeGuestBtn.addEventListener("click", async () => {
          els.mergeGuestBtn.disabled = true;
          try {
            const res = await this.mergeGuestCards();
            this.setAlert(tr(this.uiLocale, "account.guestMergedDone", { count: res.mergedCount || 0 }), "info");
            if (this.session.signedIn) {
              await this.syncVocab();
            }
          } finally {
            els.mergeGuestBtn.disabled = false;
          }
        });
      }

      if (els.keepGuestBtn) {
        els.keepGuestBtn.addEventListener("click", async () => {
          await this.keepGuestSeparate();
          this.setAlert(tr(this.uiLocale, "account.guestKeptDone"), "info");
        });
      }

      if (els.syncNowBtn) {
        els.syncNowBtn.addEventListener("click", async () => {
          const res = await this.syncVocab();
          if (!res) return;
          if (res.authRequired || res.status === 401) {
            this.setAlert(tr(this.uiLocale, "account.sessionExpired"), "warn");
          } else if (res.rateLimited || res.status === 429) {
            this.setAlert(
              tr(this.uiLocale, "account.syncRateLimited", { seconds: res.retryAfterSeconds || 60 }),
              "warn"
            );
          } else if (!res.ok) {
            this.setAlert(res.error || tr(this.uiLocale, "account.syncError"), "err");
          } else {
            this.setAlert(
              tr(this.uiLocale, "account.syncResult", { pushed: res.pushed || 0, pulled: res.pulled || 0 }),
              "info"
            );
          }
          this.render();
        });
      }

      if (els.exportJsonBtn) {
        els.exportJsonBtn.addEventListener("click", () => {
          this.exportJson();
        });
      }
    }

    render() {
      const els = this._els;
      if (!els || !els.authCard) return;
      const loc = this.uiLocale;

      if (this.doc) this.doc.title = tr(loc, "account.title");
      if (els.pageTitle) els.pageTitle.textContent = tr(loc, "account.title");
      if (els.pageSubtitle) els.pageSubtitle.textContent = tr(loc, "account.subtitle");
      if (els.langVi) els.langVi.setAttribute("aria-pressed", loc === "vi" ? "true" : "false");
      if (els.langEn) els.langEn.setAttribute("aria-pressed", loc === "en" ? "true" : "false");

      if (els.authHeading) els.authHeading.textContent = tr(loc, "account.authHeading");
      if (els.authIntro) els.authIntro.textContent = tr(loc, "account.authIntro");
      if (els.emailLabel) els.emailLabel.textContent = tr(loc, "account.emailLabel");
      if (els.emailInput) els.emailInput.placeholder = tr(loc, "account.emailPlaceholder");
      if (els.sendCodeBtn) els.sendCodeBtn.textContent = tr(loc, "account.sendCode");
      if (els.codeLabel) els.codeLabel.textContent = tr(loc, "account.codeLabel");
      if (els.verifyCodeBtn) els.verifyCodeBtn.textContent = tr(loc, "account.verifyCode");
      if (els.changeEmailBtn) els.changeEmailBtn.textContent = tr(loc, "account.changeEmail");

      const signedIn = Boolean(this.session.signedIn);
      els.authCard.hidden = signedIn;
      if (els.profileCard) els.profileCard.hidden = !signedIn;

      if (signedIn) {
        const profile = this.session.profile || {};
        const isPro = profile.plan === "pro";
        if (els.profileHeading) els.profileHeading.textContent = tr(loc, "account.profileHeading");
        if (els.profileEmail) els.profileEmail.textContent = profile.email || this.session.email || "";
        if (els.planBadge) {
          els.planBadge.textContent = tr(loc, isPro ? "account.planPro" : "account.planFree");
          els.planBadge.className = `badge ${isPro ? "badge--pro" : ""}`;
        }
        if (els.planStatusLabel) els.planStatusLabel.textContent = tr(loc, "account.planStatusLabel");
        if (els.planStatusValue) {
          if (isPro && profile.pro_until) {
            els.planStatusValue.textContent = tr(loc, "account.proUntil", { date: formatDate(profile.pro_until, loc) });
          } else if (profile.grace_until) {
            els.planStatusValue.textContent = tr(loc, "account.graceUntil", { date: formatDate(profile.grace_until, loc) });
          } else {
            els.planStatusValue.textContent = tr(loc, isPro ? "account.planPro" : "account.planFree");
          }
        }
        if (els.quotaLabel) els.quotaLabel.textContent = tr(loc, "account.quotaLabel");
        if (els.quotaValue) {
          if (isPro) {
            els.quotaValue.textContent = tr(loc, "account.quotaPro", {
              remaining: profile.remaining ?? 0,
              limit: profile.monthly_limit ?? 0,
              daily: profile.daily_left ?? 0,
            });
          } else {
            els.quotaValue.textContent = tr(loc, "account.quotaTrial", {
              count: profile.trial_left ?? profile.remaining ?? 0,
            });
          }
        }
        if (els.upgradeLink) {
          els.upgradeLink.href = PRICING_URL;
          els.upgradeLink.textContent = tr(loc, "account.upgradeCta");
          els.upgradeLink.hidden = isPro;
        }
        if (els.refreshMeBtn) els.refreshMeBtn.textContent = tr(loc, "account.refreshMe");
        if (els.logoutBtn) els.logoutBtn.textContent = tr(loc, "account.signOut");

        if (els.sessionLimitBanner) {
          if (this.session.signedOutDevices > 0) {
            els.sessionLimitBanner.hidden = false;
            els.sessionLimitBanner.textContent = tr(loc, "account.signedOutDevices", {
              count: this.session.signedOutDevices,
            });
          } else {
            els.sessionLimitBanner.hidden = true;
            els.sessionLimitBanner.textContent = "";
          }
        }
      }

      if (els.guestMergeCard) {
        const showMerge = signedIn && Boolean(this.guestMigration && this.guestMigration.hasGuestCards);
        els.guestMergeCard.hidden = !showMerge;
        if (showMerge) {
          if (els.guestMergeHeading) els.guestMergeHeading.textContent = tr(loc, "account.guestHeading");
          if (els.guestMergeDesc) {
            els.guestMergeDesc.textContent = tr(loc, "account.guestPrompt", {
              count: this.guestMigration.guestCount,
              email: this.session.email,
            });
          }
          if (els.mergeGuestBtn) els.mergeGuestBtn.textContent = tr(loc, "account.guestMergeBtn");
          if (els.keepGuestBtn) els.keepGuestBtn.textContent = tr(loc, "account.guestKeepBtn");
        }
      }

      const summary = this.vocabStore
        ? this.vocabStore.getSummary()
        : { activeCount: 0, maxCards: 5000, pendingDirty: 0, lastSyncAt: 0, syncStatus: "local_only", blockedUntil: 0 };

      if (els.vocabHeading) els.vocabHeading.textContent = tr(loc, "account.vocabHeading");
      if (els.vocabCountLabel) els.vocabCountLabel.textContent = tr(loc, "account.vocabCountLabel");
      if (els.vocabCountValue) els.vocabCountValue.textContent = `${summary.activeCount} / ${summary.maxCards}`;
      if (els.vocabPendingLabel) els.vocabPendingLabel.textContent = tr(loc, "account.vocabPendingLabel");
      if (els.vocabPendingValue) els.vocabPendingValue.textContent = String(summary.pendingDirty);

      if (els.syncStatusBadge) {
        let badgeText = tr(loc, "account.syncLocalSaved");
        let badgeClass = "badge";
        if (this.syncing) {
          badgeText = tr(loc, "account.syncSyncing");
          badgeClass = "badge badge--warn";
        } else if (summary.syncStatus === "sync_error") {
          badgeText = tr(loc, "account.syncError");
          badgeClass = "badge badge--err";
        } else if (summary.syncStatus === "auth_required") {
          badgeText = tr(loc, "account.syncAuthRequired");
          badgeClass = "badge badge--warn";
        } else if (summary.syncStatus === "rate_limited") {
          const secs = Math.max(1, Math.ceil(((summary.blockedUntil || 0) - Date.now()) / 1000));
          badgeText = tr(loc, "account.syncRateLimited", { seconds: secs });
          badgeClass = "badge badge--warn";
        } else if (signedIn && summary.syncStatus === "synced" && summary.pendingDirty === 0) {
          badgeText = tr(loc, "account.syncSynced");
          badgeClass = "badge badge--ok";
        } else if (signedIn && summary.pendingDirty > 0) {
          badgeText = tr(loc, "account.syncPending");
          badgeClass = "badge badge--warn";
        }
        els.syncStatusBadge.textContent = badgeText;
        els.syncStatusBadge.className = badgeClass;
      }

      if (els.syncDetailHint) {
        if (!signedIn) {
          els.syncDetailHint.textContent = tr(loc, "account.syncNeedLogin");
        } else if (summary.lastSyncAt > 0) {
          els.syncDetailHint.textContent = tr(loc, "account.syncLastAt", {
            time: formatTime(summary.lastSyncAt, loc),
          });
        } else {
          els.syncDetailHint.textContent = tr(loc, "account.syncLocalSaved");
        }
      }

      if (els.syncNowBtn) {
        els.syncNowBtn.textContent = tr(loc, "sync.syncNow");
        els.syncNowBtn.disabled = this.syncing || !signedIn;
      }
      if (els.exportJsonBtn) {
        els.exportJsonBtn.textContent = tr(loc, "vocab.exportJson");
      }
    }

    async init() {
      if (!this._hasExplicitLocale) {
        const cfg = await this.localStore.get("swipelate_yt_config").catch(() => null);
        if (cfg && (cfg.uiLocale === "vi" || cfg.uiLocale === "en")) {
          this.uiLocale = cfg.uiLocale;
        }
      }
      if (this.doc && this.doc.documentElement) {
        this.doc.documentElement.lang = this.uiLocale;
      }
      this.bindDom();
      const state = await this.getAuthState();
      if (state && state.signedIn) {
        this.session = {
          signedIn: true,
          email: state.email || "",
          userId: state.userId || state.email || "",
          token: state.token || "",
          profile: state.profile || null,
          signedOutDevices: 0,
        };
        if (this.vocabStore) {
          await this.vocabStore.load(this.session.userId || this.session.email);
          this.guestMigration = await this.vocabStore.getGuestMigrationStatus(this.session.userId || this.session.email);
        }
        await this.refreshMe();
      } else if (this.vocabStore) {
        await this.vocabStore.load("guest");
      }
      this.render();
      return this;
    }
  }

  if (root.document && typeof root.document.addEventListener === "function") {
    const startPage = () => {
      if (!root.document.getElementById("auth-card")) return;
      const ctrl = new AccountController();
      root.SwipelateExt.accountController = ctrl;
      ctrl.init().catch(() => {});
    };
    if (root.document.readyState === "loading") {
      root.document.addEventListener("DOMContentLoaded", startPage, { once: true });
    } else {
      startPage();
    }
  }

  const api = {
    AUTH_LOCAL_STORAGE_KEY,
    DEFAULT_API_BASE,
    PRICING_URL,
    AccountController,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.account = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
