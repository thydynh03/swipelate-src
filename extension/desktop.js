// Swipelate YouTube Extension — Optional Desktop Loopback Bridge Client (127.0.0.1:43123).
((root) => {
  "use strict";

  const DESKTOP_BASE_URL = "http://127.0.0.1:43123";
  const DESKTOP_PERMISSION_ORIGIN = "http://127.0.0.1:43123/*";
  const MIN_DESKTOP_VERSION = "0.1.44";
  const REQUEST_TIMEOUT_MS = 1500;
  const MAX_BATCH_ITEMS = 20;
  const MAX_BATCH_CHARS = 5000;
  const DEEP_LINK_URL = "swipelate://open";

  const DESKTOP_STATES = Object.freeze({
    UNPAIRED: "unpaired",
    PAIRED: "paired",
    NOT_RUNNING: "not_running",
    UPDATE_REQUIRED: "update_required",
    UNREACHABLE: "unreachable",
    UNSUPPORTED_OS: "unsupported_os",
  });

  function parseSemver(versionStr) {
    if (typeof versionStr !== "string") return null;
    const match = versionStr.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  }

  function compareVersions(a, b) {
    const va = parseSemver(a);
    const vb = parseSemver(b);
    if (!va || !vb) return 0;
    for (let i = 0; i < 3; i++) {
      if (va[i] !== vb[i]) return va[i] > vb[i] ? 1 : -1;
    }
    return 0;
  }

  function isVersionSupported(version) {
    if (!parseSemver(version)) return false;
    return compareVersions(version, MIN_DESKTOP_VERSION) >= 0;
  }

  function isMacPlatformString(val) {
    if (typeof val !== "string") return false;
    const low = val.trim().toLowerCase();
    return low === "mac" || low === "macos" || low === "darwin" || low.includes("macintel") || low.includes("mac");
  }

  async function detectHostOs(chromeApi) {
    const ch = chromeApi !== undefined ? chromeApi : root.chrome;
    try {
      if (ch && ch.runtime && typeof ch.runtime.getPlatformInfo === "function") {
        const info = await new Promise((resolve) => {
          if (ch.runtime.getPlatformInfo.length === 0) {
            Promise.resolve(ch.runtime.getPlatformInfo()).then(resolve, () => resolve(null));
          } else {
            ch.runtime.getPlatformInfo((res) => resolve(res || null));
          }
        });
        if (info && info.os) return String(info.os).toLowerCase();
      }
    } catch {}
    try {
      if (root.navigator) {
        if (root.navigator.userAgentData && root.navigator.userAgentData.platform) {
          return String(root.navigator.userAgentData.platform).toLowerCase();
        }
        if (root.navigator.platform) {
          return String(root.navigator.platform).toLowerCase();
        }
      }
    } catch {}
    return "unknown";
  }

  function countChars(str) {
    return Array.from(String(str || "")).length;
  }

  function validateTranslatePayload(payload) {
    if (!payload || typeof payload !== "object") return { ok: false, error: "invalid_request" };
    const target = typeof payload.target === "string" ? payload.target.trim() : "";
    if (!target || target === "auto") return { ok: false, error: "invalid_target" };
    if (!Array.isArray(payload.items) || payload.items.length === 0 || payload.items.length > MAX_BATCH_ITEMS) {
      return { ok: false, error: "invalid_items_count" };
    }
    let totalChars = 0;
    for (const item of payload.items) {
      if (!item || typeof item !== "object") return { ok: false, error: "invalid_item" };
      if (typeof item.text !== "string" || !item.text.trim()) return { ok: false, error: "empty_item_text" };
      totalChars += countChars(item.text);
      if (totalChars > MAX_BATCH_CHARS) return { ok: false, error: "max_chars_exceeded" };
    }
    return { ok: true, totalChars };
  }

  class DesktopBridgeClient {
    constructor(options) {
      const opts = options || {};
      this.baseUrl = typeof opts.baseUrl === "string" && opts.baseUrl ? opts.baseUrl.replace(/\/+$/, "") : DESKTOP_BASE_URL;
      this.timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : REQUEST_TIMEOUT_MS;
      this.fetchFn =
        typeof opts.fetchFn === "function"
          ? opts.fetchFn
          : typeof root.fetch === "function"
            ? root.fetch.bind(root)
            : null;
      this.chromeApi = opts.chrome !== undefined ? opts.chrome : root.chrome || null;
      this.permissionsApi = opts.permissionsApi || (this.chromeApi && this.chromeApi.permissions) || null;
      this.openDeepLinkFn = typeof opts.openDeepLink === "function" ? opts.openDeepLink : null;
      this.getToken = typeof opts.getToken === "function" ? opts.getToken : async () => this._token;
      this.setToken =
        typeof opts.setToken === "function"
          ? opts.setToken
          : async (t) => {
              this._token = t || null;
            };

      this._token = typeof opts.token === "string" && opts.token ? opts.token : null;
      this.state = DESKTOP_STATES.UNPAIRED;
      this.version = null;
      this.platform = null;
      this.lastError = null;
      this.permissionGranted = null;
      this._listeners = new Set();
    }

    onChange(fn) {
      if (typeof fn !== "function") return () => {};
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    }

    _emit() {
      const snap = this.getStatus();
      for (const fn of this._listeners) {
        try {
          fn(snap);
        } catch {}
      }
    }

    getStatus() {
      return {
        state: this.state,
        version: this.version,
        platform: this.platform,
        lastError: this.lastError,
        permissionGranted: this.permissionGranted,
        minVersion: MIN_DESKTOP_VERSION,
      };
    }

    async _callPermission(method) {
      const api = this.permissionsApi;
      if (!api || typeof api[method] !== "function") {
        // Outside browser permissions API (e.g. direct unit tests), treat as granted unless mocked.
        return true;
      }
      const query = { origins: [DESKTOP_PERMISSION_ORIGIN] };
      return new Promise((resolve) => {
        try {
          if (api[method].length <= 1) {
            const res = api[method](query);
            if (res && typeof res.then === "function") {
              res.then((granted) => resolve(Boolean(granted)), () => resolve(false));
              return;
            }
          }
          api[method](query, (granted) => resolve(Boolean(granted)));
        } catch {
          resolve(false);
        }
      });
    }

    async hasHostPermission() {
      const granted = await this._callPermission("contains");
      this.permissionGranted = granted;
      return granted;
    }

    async requestHostPermission() {
      const granted = await this._callPermission("request");
      this.permissionGranted = granted;
      return granted;
    }

    async checkLocalNetworkAccess() {
      const hasPerm = await this.hasHostPermission();
      if (!hasPerm) {
        return { capable: false, reason: "host_permission_not_granted" };
      }
      if (!this.fetchFn) {
        return { capable: false, reason: "fetch_unavailable" };
      }
      try {
        if (root.navigator && root.navigator.permissions && typeof root.navigator.permissions.query === "function") {
          const status = await root.navigator.permissions.query({ name: "local-network-access" }).catch(() => null);
          if (status && status.state === "denied") {
            return { capable: false, reason: "local_network_access_denied" };
          }
        }
      } catch {}
      return { capable: true, reason: null };
    }

    async _fetchWithTimeout(path, init, callerSignal) {
      if (!this.fetchFn) {
        return { ok: false, networkError: true, error: "fetch_unavailable", timedOut: false };
      }
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      let timedOut = false;
      let callerAborted = false;

      const onCallerAbort = () => {
        callerAborted = true;
        if (ctrl) {
          try {
            ctrl.abort();
          } catch {}
        }
      };
      if (callerSignal) {
        if (callerSignal.aborted) {
          return { ok: false, aborted: true, timedOut: false };
        }
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }

      const timer = setTimeout(() => {
        timedOut = true;
        if (ctrl) {
          try {
            ctrl.abort();
          } catch {}
        }
      }, this.timeoutMs);

      try {
        const res = await this.fetchFn(`${this.baseUrl}${path}`, {
          ...(init || {}),
          ...(ctrl ? { signal: ctrl.signal } : {}),
        });
        let data = null;
        try {
          if (res && typeof res.json === "function") {
            data = await res.json();
          }
        } catch {
          data = null;
        }
        return {
          ok: Boolean(res && res.ok),
          status: res && typeof res.status === "number" ? res.status : 0,
          data,
          timedOut: false,
          aborted: false,
          networkError: false,
        };
      } catch (err) {
        if (callerAborted) {
          return { ok: false, aborted: true, timedOut: false };
        }
        const msg = err && err.message ? String(err.message) : "network_error";
        const isSecurityBlock = err && (err.name === "SecurityError" || /blocked|permission|private network|local network/i.test(msg));
        return {
          ok: false,
          status: 0,
          data: null,
          timedOut,
          aborted: false,
          networkError: true,
          securityBlocked: Boolean(isSecurityBlock),
          error: timedOut ? "timeout" : msg,
        };
      } finally {
        clearTimeout(timer);
        if (callerSignal) {
          callerSignal.removeEventListener("abort", onCallerAbort);
        }
      }
    }

    async _classifyFailure(res) {
      if (res.securityBlocked) {
        this.state = DESKTOP_STATES.UNREACHABLE;
        this.lastError = "local_network_blocked";
        return this.state;
      }
      const os = await detectHostOs(this.chromeApi);
      if (isMacPlatformString(os)) {
        this.state = DESKTOP_STATES.UNSUPPORTED_OS;
        this.platform = "macos";
        this.lastError = "unsupported_os";
        return this.state;
      }
      this.state = DESKTOP_STATES.NOT_RUNNING;
      this.lastError = res.timedOut ? "timeout" : res.error || "not_running";
      return this.state;
    }

    async checkHealth(options) {
      const opts = options || {};
      const lna = await this.checkLocalNetworkAccess();
      if (!lna.capable && lna.reason === "local_network_access_denied") {
        this.state = DESKTOP_STATES.UNREACHABLE;
        this.lastError = lna.reason;
        this._emit();
        return this.getStatus();
      }
      if (!lna.capable && lna.reason === "host_permission_not_granted" && !opts.ignoreMissingPermission) {
        const os = await detectHostOs(this.chromeApi);
        this.state = isMacPlatformString(os) ? DESKTOP_STATES.UNSUPPORTED_OS : DESKTOP_STATES.UNPAIRED;
        this.lastError = lna.reason;
        this._emit();
        return this.getStatus();
      }

      const res = await this._fetchWithTimeout("/health", { method: "GET" });
      if (res.networkError || !res.ok || !res.data || res.data.ok !== true) {
        await this._classifyFailure(res);
        this._emit();
        return this.getStatus();
      }

      const data = res.data;
      this.version = typeof data.version === "string" ? data.version : null;
      this.platform = typeof data.platform === "string" ? data.platform : null;
      this.lastError = null;

      if (isMacPlatformString(this.platform)) {
        this.state = DESKTOP_STATES.UNSUPPORTED_OS;
        this._emit();
        return this.getStatus();
      }

      if (!isVersionSupported(this.version)) {
        this.state = DESKTOP_STATES.UPDATE_REQUIRED;
        this._emit();
        return this.getStatus();
      }

      const localToken = await this.getToken();
      if (localToken && data.paired) {
        this.state = DESKTOP_STATES.PAIRED;
      } else {
        if (localToken && data.paired === false) {
          await this.setToken(null);
        }
        this.state = DESKTOP_STATES.UNPAIRED;
      }
      this._emit();
      return this.getStatus();
    }

    async pair(code) {
      const cleanCode = typeof code === "string" ? code.trim() : String(code || "").trim();
      if (!/^\d{6}$/.test(cleanCode)) {
        return {
          ok: false,
          state: this.state,
          error: "invalid_code_format",
        };
      }

      const granted = await this.requestHostPermission();
      if (!granted) {
        this.state = DESKTOP_STATES.UNREACHABLE;
        this.lastError = "permission_denied";
        this._emit();
        return {
          ok: false,
          state: DESKTOP_STATES.UNREACHABLE,
          error: "permission_denied",
        };
      }

      const res = await this._fetchWithTimeout("/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: cleanCode }),
      });

      if (res.networkError) {
        const nextState = await this._classifyFailure(res);
        this._emit();
        return { ok: false, state: nextState, error: this.lastError };
      }

      if (!res.ok || !res.data || !res.data.ok) {
        const errCode =
          res.status === 401
            ? "expired_or_invalid_code"
            : res.status === 403
              ? "pairing_forbidden"
              : (res.data && res.data.error) || "invalid_code";
        this.state = DESKTOP_STATES.UNPAIRED;
        this.lastError = errCode;
        this._emit();
        return { ok: false, state: DESKTOP_STATES.UNPAIRED, status: res.status, error: errCode };
      }

      this.version = typeof res.data.version === "string" ? res.data.version : null;
      this.platform = typeof res.data.platform === "string" ? res.data.platform : null;

      if (isMacPlatformString(this.platform)) {
        this.state = DESKTOP_STATES.UNSUPPORTED_OS;
        this._emit();
        return { ok: false, state: DESKTOP_STATES.UNSUPPORTED_OS, error: "unsupported_os" };
      }

      if (!isVersionSupported(this.version)) {
        this.state = DESKTOP_STATES.UPDATE_REQUIRED;
        this._emit();
        return {
          ok: false,
          state: DESKTOP_STATES.UPDATE_REQUIRED,
          version: this.version,
          minVersion: MIN_DESKTOP_VERSION,
          error: "update_required",
        };
      }

      const token = typeof res.data.token === "string" ? res.data.token : "";
      if (!token) {
        this.state = DESKTOP_STATES.UNPAIRED;
        this._emit();
        return { ok: false, state: DESKTOP_STATES.UNPAIRED, error: "missing_token" };
      }

      await this.setToken(token);
      this.state = DESKTOP_STATES.PAIRED;
      this.lastError = null;
      this._emit();
      return {
        ok: true,
        state: DESKTOP_STATES.PAIRED,
        version: this.version,
        platform: this.platform,
      };
    }

    async unpair() {
      const token = await this.getToken();
      if (token) {
        await this._fetchWithTimeout("/unpair", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => {});
      }
      await this.setToken(null);
      this.state = DESKTOP_STATES.UNPAIRED;
      this.lastError = null;
      this._emit();
      return { ok: true, state: DESKTOP_STATES.UNPAIRED };
    }

    async translateBatch(params) {
      const p = params || {};
      const check = validateTranslatePayload(p);
      if (!check.ok) {
        return { ok: false, state: this.state, status: 400, error: check.error };
      }

      const token = await this.getToken();
      if (!token) {
        this.state = DESKTOP_STATES.UNPAIRED;
        this._emit();
        return { ok: false, state: DESKTOP_STATES.UNPAIRED, status: 401, error: "not_paired" };
      }

      const hasPerm = await this.hasHostPermission();
      if (!hasPerm) {
        this.state = DESKTOP_STATES.UNREACHABLE;
        this.lastError = "permission_denied";
        this._emit();
        return { ok: false, state: DESKTOP_STATES.UNREACHABLE, status: 0, error: "permission_denied" };
      }

      const body = {
        target: p.target.trim(),
        ...(p.source && p.source !== "auto" ? { source: p.source.trim() } : {}),
        items: p.items.map((it) => ({ id: it.id, text: it.text })),
      };

      const res = await this._fetchWithTimeout(
        "/translate",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(body),
        },
        p.signal
      );

      if (res.aborted) {
        return { ok: false, aborted: true, state: this.state, error: "aborted" };
      }

      if (res.networkError) {
        const nextState = await this._classifyFailure(res);
        this._emit();
        return { ok: false, state: nextState, status: 0, error: this.lastError };
      }

      if (res.status === 401 || res.status === 403) {
        await this.setToken(null);
        this.state = DESKTOP_STATES.UNPAIRED;
        this.lastError = "token_revoked";
        this._emit();
        return { ok: false, state: DESKTOP_STATES.UNPAIRED, status: res.status, error: "token_revoked" };
      }

      if (!res.ok || !res.data || !res.data.ok || !Array.isArray(res.data.items)) {
        return {
          ok: false,
          state: this.state,
          status: res.status,
          error: (res.data && res.data.error) || "desktop_translate_failed",
        };
      }

      this.state = DESKTOP_STATES.PAIRED;
      this.lastError = null;
      return {
        ok: true,
        provider: "desktop",
        engine: res.data.engine || "desktop",
        items: res.data.items,
      };
    }

    async retry() {
      return this.checkHealth({ ignoreMissingPermission: true });
    }

    /**
     * Explicit user-triggered action to launch Swipelate Desktop via deep link.
     * Never auto-invoked per video and never treated as proof that Desktop is running.
     */
    async openSwipelateApp() {
      if (this.openDeepLinkFn) {
        await Promise.resolve(this.openDeepLinkFn(DEEP_LINK_URL));
        return { launched: true, verifiedRunning: false };
      }
      try {
        if (this.chromeApi && this.chromeApi.tabs && typeof this.chromeApi.tabs.create === "function") {
          this.chromeApi.tabs.create({ url: DEEP_LINK_URL, active: false });
          return { launched: true, verifiedRunning: false };
        }
      } catch {}
      try {
        if (root.location && typeof root.location.assign === "function") {
          root.location.assign(DEEP_LINK_URL);
          return { launched: true, verifiedRunning: false };
        }
      } catch {}
      return { launched: false, verifiedRunning: false };
    }
  }

  const api = {
    DESKTOP_BASE_URL,
    DESKTOP_PERMISSION_ORIGIN,
    MIN_DESKTOP_VERSION,
    REQUEST_TIMEOUT_MS,
    MAX_BATCH_ITEMS,
    MAX_BATCH_CHARS,
    DEEP_LINK_URL,
    DESKTOP_STATES,
    parseSemver,
    compareVersions,
    isVersionSupported,
    validateTranslatePayload,
    DesktopBridgeClient,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.desktop = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
