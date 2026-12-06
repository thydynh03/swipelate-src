// Swipelate YouTube Extension — Flashcards Store, SM-2, Canonical Sync & Desktop Export.
((root) => {
  "use strict";

  const MAX_SYNC_BATCH = 200;
  const MAX_ACTIVE_CARDS = 5000;
  const DAY_MS = 86_400_000;
  const TOMBSTONE_TTL_MS = 90 * DAY_MS;
  const DEFAULT_API_BASE = "https://quick-translate-stats.request-desk.workers.dev";
  const SCOPE_META_KEY = "swipelate_vocab_meta_v1";
  const GUEST_STORE_KEY = "swipelate_vocab_store_guest";
  const USER_STORE_PREFIX = "swipelate_vocab_store_user_";

  const SYNC_STATUS = {
    LOCAL_ONLY: "local_only",
    PENDING_SYNC: "pending_sync",
    SYNCED: "synced",
    SYNC_ERROR: "sync_error",
    AUTH_REQUIRED: "auth_required",
    RATE_LIMITED: "rate_limited",
  };

  function round1(n) {
    return Math.round(n * 10) / 10;
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  /**
   * Canonical flashcard key matching `src-tauri/src/vocab.rs::card_key`
   * and `server/src/vocab.js::cardKey`: `${to.trim().toLowerCase()}|${front.trim().toLowerCase()}`.
   */
  function normalizeCardKey(to, front) {
    return `${String(to ?? "").trim().toLowerCase()}|${String(front ?? "").trim().toLowerCase()}`;
  }

  function cardKey(front, to) {
    return normalizeCardKey(to, front);
  }

  function normalizeSrs(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rawIvl = raw.ivl !== undefined ? raw.ivl : raw.interval;
    const reps = Math.max(0, Math.trunc(Number(raw.reps) || 0));
    const ivl = Math.max(0, round1(Number(rawIvl) || 0));
    const ease = Math.max(1.3, Math.min(5.0, round2(Number(raw.ease) || 2.5)));
    const due = Math.max(0, Math.trunc(Number(raw.due) || 0));
    const lapses = Math.max(0, Math.trunc(Number(raw.lapses) || 0));
    const last_reviewed_at = Math.max(0, Math.trunc(Number(raw.last_reviewed_at) || 0));
    return { algo: "sm2", reps, ivl, ease, due, lapses, last_reviewed_at };
  }

  /** Canonical SM-2 step matching `docs/flashcard-spec.md` and `shared/flashcard-vectors.json`. */
  function sm2Next(srs, grade, now = Date.now()) {
    const cur = normalizeSrs(srs);
    const reps = cur ? cur.reps : 0;
    let ivl = cur ? cur.ivl : 0;
    let ease = cur ? cur.ease : 2.5;
    const lapses = cur ? cur.lapses : 0;

    if (grade === 0) {
      return {
        algo: "sm2",
        reps: 0,
        ivl: 0,
        ease: round2(Math.max(1.3, ease - 0.2)),
        due: now + 60_000,
        lapses: lapses + 1,
        last_reviewed_at: now,
      };
    }

    let nextIvl = ivl;
    if (grade === 1) {
      nextIvl = round1(Math.max(1.0, ivl * 1.2));
      ease = round2(Math.max(1.3, ease - 0.15));
    } else if (grade === 2) {
      nextIvl = reps === 0 ? 1.0 : reps === 1 ? 3.0 : round1(ivl * ease);
      ease = round2(ease);
    } else {
      nextIvl = reps === 0 ? 4.0 : round1(Math.max(ivl * ease * 1.3, 4.0));
      ease = round2(Math.min(5.0, ease + 0.15));
    }

    return {
      algo: "sm2",
      reps: reps + 1,
      ivl: nextIvl,
      ease,
      due: now + Math.round(nextIvl * DAY_MS),
      lapses,
      last_reviewed_at: now,
    };
  }

  function mergeSrs(a, b) {
    const sa = normalizeSrs(a);
    const sb = normalizeSrs(b);
    if (!sa) return sb;
    if (!sb) return sa;
    if (sb.last_reviewed_at !== sa.last_reviewed_at) {
      return sb.last_reviewed_at > sa.last_reviewed_at ? sb : sa;
    }
    if (sb.reps !== sa.reps) {
      return sb.reps > sa.reps ? sb : sa;
    }
    return sb.lapses > sa.lapses ? sb : sa;
  }

  function mergeCard(local, remote) {
    const remoteWinsText =
      remote.updated_at > local.updated_at ||
      (remote.updated_at === local.updated_at &&
        remote.deleted_at != null &&
        (local.deleted_at == null || remote.deleted_at > local.deleted_at));

    const winner = remoteWinsText ? remote : local;
    const created_at =
      local.created_at > 0 && remote.created_at > 0
        ? Math.min(local.created_at, remote.created_at)
        : local.created_at || remote.created_at;

    return {
      key: normalizeCardKey(winner.to, winner.front),
      front: winner.front,
      back: winner.back,
      detail: winner.detail ?? "",
      from: winner.from ?? "",
      to: winner.to ?? "",
      created_at,
      updated_at: Math.max(local.updated_at, remote.updated_at),
      deleted_at: winner.deleted_at ?? null,
      srs: mergeSrs(local.srs, remote.srs),
      dirty: Boolean(local.dirty && !remoteWinsText),
    };
  }

  function buildYoutubeTimestampUrl(videoId, timestampSec, fallbackUrl) {
    const sec =
      timestampSec !== undefined && timestampSec !== null && Number.isFinite(Number(timestampSec)) && Number(timestampSec) >= 0
        ? Math.floor(Number(timestampSec))
        : null;
    if (typeof videoId === "string" && /^[A-Za-z0-9_-]{6,32}$/.test(videoId.trim())) {
      const base = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId.trim())}`;
      return sec !== null ? `${base}&t=${sec}s` : base;
    }
    if (typeof fallbackUrl === "string" && fallbackUrl.trim()) {
      try {
        const parsed = new URL(fallbackUrl.trim());
        if (parsed.hostname.endsWith("youtube.com") || parsed.hostname === "youtu.be") {
          const v = parsed.searchParams.get("v");
          if (v) {
            const base = `https://www.youtube.com/watch?v=${encodeURIComponent(v)}`;
            return sec !== null ? `${base}&t=${sec}s` : base;
          }
        }
      } catch {}
    }
    return "";
  }

  function composeCardDetail(input) {
    if (!input || typeof input !== "object") return "";
    const parts = [];
    if (typeof input.detail === "string" && input.detail.trim()) {
      parts.push(input.detail.trim());
    }
    if (typeof input.sentence === "string" && input.sentence.trim()) {
      const line = `Context: ${input.sentence.trim()}`;
      if (!parts.some((p) => p.includes(input.sentence.trim()))) {
        parts.push(line);
      }
    }
    const ytUrl = buildYoutubeTimestampUrl(input.videoId, input.timestampSec, input.videoUrl);
    if (ytUrl && !parts.some((p) => p.includes(ytUrl))) {
      parts.push(`Source: ${ytUrl}`);
    }
    return parts.join("\n").slice(0, 4000);
  }

  function normalizeCardRecord(raw, now = Date.now()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const front = String(raw.front ?? "").trim();
    if (!front || front.length > 1000) return null;
    const to = String(raw.to ?? "").trim().slice(0, 16);
    const from = String(raw.from ?? "").trim().slice(0, 16);
    const back = String(raw.back ?? "").slice(0, 2000);
    const detail = String(raw.detail ?? "").slice(0, 4000);
    const key = normalizeCardKey(to, front);
    if (key.length > 1024) return null;

    const legacyMs = Number.isFinite(Number(raw.at)) && Number(raw.at) > 0 ? Math.trunc(Number(raw.at)) * 1000 : 0;
    const created_at =
      Number.isFinite(Number(raw.created_at)) && Number(raw.created_at) > 0
        ? Math.trunc(Number(raw.created_at))
        : legacyMs || now;
    const updated_at =
      Number.isFinite(Number(raw.updated_at)) && Number(raw.updated_at) > 0
        ? Math.trunc(Number(raw.updated_at))
        : created_at;
    const deleted_at =
      raw.deleted_at != null && Number.isFinite(Number(raw.deleted_at)) && Number(raw.deleted_at) > 0
        ? Math.trunc(Number(raw.deleted_at))
        : null;

    return {
      key,
      front,
      back,
      detail,
      from,
      to,
      created_at,
      updated_at,
      deleted_at,
      srs: normalizeSrs(raw.srs),
      dirty: Boolean(raw.dirty),
    };
  }

  function sanitizeScopeId(accountId) {
    if (typeof accountId !== "string") return "";
    const trimmed = accountId.trim().toLowerCase();
    if (!trimmed) return "";
    return trimmed.replace(/[^a-z0-9._@-]/g, "_").slice(0, 128);
  }

  function getScopeStorageKey(scope) {
    const clean = sanitizeScopeId(scope);
    if (!clean || clean === "guest") return GUEST_STORE_KEY;
    return `${USER_STORE_PREFIX}${clean}`;
  }

  function createDefaultStorageAdapter(chromeStorage) {
    const area = chromeStorage && chromeStorage.local ? chromeStorage.local : null;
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
                const err = root.chrome && root.chrome.runtime && root.chrome.runtime.lastError;
                if (err) reject(new Error(err.message || String(err)));
                else resolve(items ? items[key] : undefined);
              });
            } catch (e) {
              reject(e);
            }
          });
        },
        async set(key, value) {
          return new Promise((resolve, reject) => {
            try {
              if (area.set.length <= 1) {
                const res = area.set({ [key]: value });
                if (res && typeof res.then === "function") {
                  res.then(resolve, reject);
                  return;
                }
              }
              area.set({ [key]: value }, () => {
                const err = root.chrome && root.chrome.runtime && root.chrome.runtime.lastError;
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
        return mem.has(key) ? JSON.parse(JSON.stringify(mem.get(key))) : undefined;
      },
      async set(key, value) {
        mem.set(key, JSON.parse(JSON.stringify(value)));
      },
    };
  }

  function blankStoreState() {
    return {
      cards: {},
      stats: {},
      prefs: { new_per_day: 20, reverse: false, updated_at: 0 },
      lastSyncAt: 0,
      lastSyncSinceKey: null,
      syncStatus: SYNC_STATUS.LOCAL_ONLY,
      lastSyncError: "",
      blockedUntil: 0,
    };
  }

  function parseRetryAfterSeconds(res, data) {
    if (res && res.headers && typeof res.headers.get === "function") {
      const hdr = res.headers.get("retry-after");
      if (hdr) {
        const secs = Number(hdr);
        if (Number.isFinite(secs) && secs > 0) return Math.ceil(secs);
        const dt = Date.parse(hdr);
        if (!Number.isNaN(dt)) return Math.max(1, Math.ceil((dt - Date.now()) / 1000));
      }
    }
    if (data && Number.isFinite(Number(data.retry_after)) && Number(data.retry_after) > 0) {
      return Math.ceil(Number(data.retry_after));
    }
    return 60;
  }

  class VocabStore {
    constructor(options) {
      const opts = options || {};
      this.storage = opts.storage || createDefaultStorageAdapter(root.chrome && root.chrome.storage);
      this.nowFn = typeof opts.now === "function" ? opts.now : () => Date.now();
      this.scope = sanitizeScopeId(opts.scope) || "guest";
      this.state = blankStoreState();
      this.meta = { activeScope: this.scope, guestDecisions: {} };
      this._undoStack = new Map();
      this._listeners = new Set();
      this._loaded = false;
    }

    onChange(fn) {
      if (typeof fn !== "function") return () => {};
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    }

    _emit() {
      const snap = this.getSummary();
      for (const fn of this._listeners) {
        try {
          fn(snap);
        } catch {}
      }
    }

    _normalizeStoreState(raw) {
      const base = blankStoreState();
      if (!raw || typeof raw !== "object") return base;
      const cards = {};
      if (raw.cards && typeof raw.cards === "object") {
        const list = Array.isArray(raw.cards) ? raw.cards : Object.values(raw.cards);
        for (const item of list) {
          const norm = normalizeCardRecord(item, this.nowFn());
          if (!norm) continue;
          const prev = cards[norm.key];
          cards[norm.key] = prev ? mergeCard(prev, norm) : norm;
        }
      }
      base.cards = cards;
      base.stats = raw.stats && typeof raw.stats === "object" ? { ...raw.stats } : {};
      base.prefs =
        raw.prefs && typeof raw.prefs === "object"
          ? {
              new_per_day: Number(raw.prefs.new_per_day) || 20,
              reverse: Boolean(raw.prefs.reverse),
              updated_at: Number(raw.prefs.updated_at) || 0,
            }
          : base.prefs;
      base.lastSyncAt = Number(raw.lastSyncAt) || 0;
      base.lastSyncSinceKey = typeof raw.lastSyncSinceKey === "string" ? raw.lastSyncSinceKey : null;
      base.syncStatus = Object.values(SYNC_STATUS).includes(raw.syncStatus) ? raw.syncStatus : SYNC_STATUS.LOCAL_ONLY;
      base.lastSyncError = typeof raw.lastSyncError === "string" ? raw.lastSyncError : "";
      base.blockedUntil = Number(raw.blockedUntil) || 0;
      return base;
    }

    async load(scopeOverride) {
      const rawMeta = await this.storage.get(SCOPE_META_KEY).catch(() => null);
      if (rawMeta && typeof rawMeta === "object") {
        this.meta = {
          activeScope: sanitizeScopeId(rawMeta.activeScope) || "guest",
          guestDecisions:
            rawMeta.guestDecisions && typeof rawMeta.guestDecisions === "object" ? { ...rawMeta.guestDecisions } : {},
        };
      }
      if (scopeOverride !== undefined) {
        this.scope = sanitizeScopeId(scopeOverride) || "guest";
        this.meta.activeScope = this.scope;
      } else {
        this.scope = this.meta.activeScope || "guest";
      }

      const rawStore = await this.storage.get(getScopeStorageKey(this.scope)).catch(() => null);
      this.state = this._normalizeStoreState(rawStore);
      this._loaded = true;
      this._emit();
      return this.state;
    }

    async _persist() {
      this.meta.activeScope = this.scope;
      await this.storage.set(SCOPE_META_KEY, this.meta);
      await this.storage.set(getScopeStorageKey(this.scope), this.state);
    }

    async setScope(accountIdentifier) {
      const nextScope = sanitizeScopeId(accountIdentifier) || "guest";
      if (this._loaded && nextScope === this.scope) return this.state;
      this.scope = nextScope;
      this.meta.activeScope = nextScope;
      this._undoStack.clear();
      const rawStore = await this.storage.get(getScopeStorageKey(this.scope)).catch(() => null);
      this.state = this._normalizeStoreState(rawStore);
      this._loaded = true;
      await this.storage.set(SCOPE_META_KEY, this.meta);
      this._emit();
      return this.state;
    }

    getActiveCards() {
      return Object.values(this.state.cards)
        .filter((c) => c.deleted_at == null)
        .sort((a, b) => b.created_at - a.created_at);
    }

    getAllCardsIncludingTombstones() {
      return Object.values(this.state.cards);
    }

    getActiveCount() {
      let count = 0;
      for (const c of Object.values(this.state.cards)) {
        if (c.deleted_at == null) count += 1;
      }
      return count;
    }

    getPendingDirtyCount() {
      let count = 0;
      for (const c of Object.values(this.state.cards)) {
        if (c.dirty) count += 1;
      }
      return count;
    }

    getDirtyCards() {
      return Object.values(this.state.cards).filter((c) => c.dirty);
    }

    getCard(to, front) {
      const key = normalizeCardKey(to, front);
      return this.state.cards[key] || null;
    }

    hasCard(to, front) {
      const c = this.getCard(to, front);
      return Boolean(c && c.deleted_at == null);
    }

    getSummary() {
      const activeCount = this.getActiveCount();
      const pendingDirty = this.getPendingDirtyCount();
      return {
        scope: this.scope,
        activeCount,
        maxCards: MAX_ACTIVE_CARDS,
        pendingDirty,
        lastSyncAt: this.state.lastSyncAt,
        syncStatus:
          this.state.syncStatus === SYNC_STATUS.SYNCED && pendingDirty > 0
            ? SYNC_STATUS.PENDING_SYNC
            : this.state.syncStatus,
        lastSyncError: this.state.lastSyncError,
        blockedUntil: this.state.blockedUntil,
      };
    }

    async saveCard(input, options) {
      const opts = options || {};
      const now = Number.isFinite(opts.now) ? opts.now : this.nowFn();
      const front = String((input && input.front) ?? "").trim();
      if (!front) {
        const err = new Error("Word/front text is required");
        err.code = "EMPTY_FRONT";
        throw err;
      }
      const to = String((input && input.to) ?? "vi").trim().slice(0, 16) || "vi";
      const from = String((input && input.from) ?? "en").trim().slice(0, 16);
      const back = String((input && input.back) ?? "").trim().slice(0, 2000);
      const detail = composeCardDetail(input);
      const key = normalizeCardKey(to, front);
      const existing = this.state.cards[key] || null;

      if (existing && existing.deleted_at == null) {
        if (!opts.allowUpdate) {
          return {
            status: "already_saved",
            alreadySaved: true,
            card: { ...existing },
          };
        }
        this._undoStack.set(key, {
          key,
          previousCard: { ...existing, srs: existing.srs ? { ...existing.srs } : null },
          createdFresh: false,
        });
        const updated = {
          ...existing,
          front,
          back: back !== "" || opts.allowEmptyBack ? back : existing.back,
          detail: detail || existing.detail,
          from: from || existing.from,
          to,
          updated_at: now,
          deleted_at: null,
          srs: existing.srs ? { ...existing.srs } : null, // Never reset SRS on meaning edit
          dirty: true,
        };
        this.state.cards[key] = updated;
        this.state.syncStatus = SYNC_STATUS.PENDING_SYNC;
        await this._persist();
        this._emit();
        return { status: "updated", alreadySaved: false, card: { ...updated } };
      }

      if (this.getActiveCount() >= MAX_ACTIVE_CARDS) {
        const err = new Error(`Maximum ${MAX_ACTIVE_CARDS} active cards reached`);
        err.code = "LIMIT_REACHED";
        err.max = MAX_ACTIVE_CARDS;
        throw err;
      }

      this._undoStack.set(key, {
        key,
        previousCard: existing ? { ...existing, srs: existing.srs ? { ...existing.srs } : null } : null,
        createdFresh: !existing,
      });

      const created_at =
        existing && existing.created_at > 0
          ? existing.created_at
          : Number.isFinite(Number(input && input.created_at)) && Number(input.created_at) > 0
            ? Math.trunc(Number(input.created_at))
            : now;

      const card = {
        key,
        front,
        back,
        detail,
        from,
        to,
        created_at,
        updated_at: now,
        deleted_at: null,
        srs: existing ? existing.srs : normalizeSrs(input && input.srs),
        dirty: true,
      };
      this.state.cards[key] = card;
      this.state.syncStatus = SYNC_STATUS.PENDING_SYNC;
      await this._persist();
      this._emit();
      return {
        status: existing ? "revived" : "saved",
        alreadySaved: false,
        card: { ...card },
      };
    }

    async updateCardMeaning(key, newBack, options) {
      const opts = options || {};
      const now = Number.isFinite(opts.now) ? opts.now : this.nowFn();
      const existing = this.state.cards[key];
      if (!existing || existing.deleted_at != null) {
        return null;
      }
      const updated = {
        ...existing,
        back: String(newBack ?? "").trim().slice(0, 2000),
        updated_at: now,
        dirty: true,
      };
      this.state.cards[key] = updated;
      this.state.syncStatus = SYNC_STATUS.PENDING_SYNC;
      await this._persist();
      this._emit();
      return { ...updated };
    }

    async removeCard(key, options) {
      const opts = options || {};
      const now = Number.isFinite(opts.now) ? opts.now : this.nowFn();
      const existing = this.state.cards[key];
      if (!existing || existing.deleted_at != null) return false;
      this.state.cards[key] = {
        ...existing,
        deleted_at: now,
        updated_at: now,
        dirty: true,
      };
      this.state.syncStatus = SYNC_STATUS.PENDING_SYNC;
      await this._persist();
      this._emit();
      return true;
    }

    async undoSave(key, options) {
      const opts = options || {};
      const now = Number.isFinite(opts.now) ? opts.now : this.nowFn();
      const entry = this._undoStack.get(key);
      if (!entry) {
        return await this.removeCard(key, opts);
      }
      this._undoStack.delete(key);

      if (entry.previousCard) {
        this.state.cards[key] = {
          ...entry.previousCard,
          updated_at: Math.max(now, entry.previousCard.updated_at || 0),
          dirty: true,
        };
      } else {
        const current = this.state.cards[key];
        if (current) {
          this.state.cards[key] = {
            ...current,
            deleted_at: now,
            updated_at: now,
            dirty: true,
          };
        }
      }
      this.state.syncStatus = SYNC_STATUS.PENDING_SYNC;
      await this._persist();
      this._emit();
      return true;
    }

    pruneOldTombstones(now = this.nowFn()) {
      let pruned = 0;
      for (const [k, card] of Object.entries(this.state.cards)) {
        if (card.deleted_at != null && !card.dirty && now - card.deleted_at >= TOMBSTONE_TTL_MS) {
          delete this.state.cards[k];
          pruned += 1;
        }
      }
      return pruned;
    }

    /**
     * Exports active cards in Desktop `vocab.json` / `vocab_import_cards` format
     * (also directly importable by `website/assets/learn.js`).
     */
    exportDesktopJson() {
      return this.getActiveCards().map((c) => ({
        at: Math.floor((c.created_at || 0) / 1000),
        key: c.key,
        front: c.front,
        back: c.back,
        detail: c.detail || "",
        from: c.from || "",
        to: c.to || "",
        created_at: c.created_at,
        updated_at: c.updated_at,
        deleted_at: null,
        srs: c.srs ? { ...c.srs } : null,
      }));
    }

    exportDesktopJsonString(pretty = true) {
      return JSON.stringify(this.exportDesktopJson(), null, pretty ? 2 : 0);
    }

    async getGuestMigrationStatus(accountIdentifier) {
      const cleanAccount = sanitizeScopeId(accountIdentifier);
      if (!cleanAccount || cleanAccount === "guest") {
        return { hasGuestCards: false, guestCount: 0, decision: null };
      }
      const decision = (this.meta.guestDecisions && this.meta.guestDecisions[cleanAccount]) || null;
      const guestRaw = await this.storage.get(GUEST_STORE_KEY).catch(() => null);
      const guestState = this._normalizeStoreState(guestRaw);
      const guestCount = Object.values(guestState.cards).filter((c) => c.deleted_at == null).length;
      return {
        hasGuestCards: guestCount > 0 && !decision,
        guestCount,
        decision,
      };
    }

    async mergeGuestIntoAccount(accountIdentifier) {
      const cleanAccount = sanitizeScopeId(accountIdentifier);
      if (!cleanAccount || cleanAccount === "guest") return { mergedCount: 0 };

      await this.setScope(cleanAccount);
      const guestRaw = await this.storage.get(GUEST_STORE_KEY).catch(() => null);
      const guestState = this._normalizeStoreState(guestRaw);
      const guestActive = Object.values(guestState.cards).filter((c) => c.deleted_at == null);
      let activeCount = this.getActiveCount();
      let mergedCount = 0;
      const now = this.nowFn();

      for (const gCard of guestActive) {
        const local = this.state.cards[gCard.key];
        if (!local || local.deleted_at != null) {
          if (activeCount >= MAX_ACTIVE_CARDS) break;
          activeCount += 1;
        }
        const incoming = { ...gCard, dirty: true };
        if (local) {
          const merged = mergeCard(local, incoming);
          merged.dirty = true;
          merged.updated_at = Math.max(merged.updated_at, now);
          this.state.cards[gCard.key] = merged;
        } else {
          this.state.cards[gCard.key] = incoming;
        }
        mergedCount += 1;
      }

      // Clear merged guest cards so they won't re-trigger prompts or linger orphaned.
      await this.storage.set(GUEST_STORE_KEY, blankStoreState());
      this.meta.guestDecisions[cleanAccount] = "merged";
      if (mergedCount > 0) {
        this.state.syncStatus = SYNC_STATUS.PENDING_SYNC;
      }
      await this._persist();
      this._emit();
      return { mergedCount };
    }

    async keepGuestSeparate(accountIdentifier) {
      const cleanAccount = sanitizeScopeId(accountIdentifier);
      if (!cleanAccount || cleanAccount === "guest") return;
      this.meta.guestDecisions[cleanAccount] = "kept";
      await this.storage.set(SCOPE_META_KEY, this.meta);
      this._emit();
    }

    async applySyncBatchResult({ sentSnapshots, remoteCards, remoteStats, remotePrefs, syncedAt, sinceKey }) {
      // Clear dirty ONLY for sent cards that were not mutated locally while sync was in-flight.
      if (sentSnapshots && typeof sentSnapshots.entries === "function") {
        for (const [key, sentUpdatedAt] of sentSnapshots.entries()) {
          const cur = this.state.cards[key];
          if (cur && cur.updated_at <= sentUpdatedAt) {
            cur.dirty = false;
          }
        }
      }

      let activeCount = this.getActiveCount();
      for (const rawRemote of remoteCards || []) {
        const remote = normalizeCardRecord({ ...rawRemote, dirty: false }, syncedAt);
        if (!remote) continue;
        const local = this.state.cards[remote.key];
        if (local) {
          const wasActive = local.deleted_at == null;
          const merged = mergeCard(local, remote);
          const isActive = merged.deleted_at == null;
          if (!wasActive && isActive && activeCount >= MAX_ACTIVE_CARDS) {
            continue;
          }
          if (!wasActive && isActive) activeCount += 1;
          else if (wasActive && !isActive) activeCount = Math.max(0, activeCount - 1);
          this.state.cards[remote.key] = merged;
        } else {
          if (remote.deleted_at == null) {
            if (activeCount >= MAX_ACTIVE_CARDS) continue;
            activeCount += 1;
          }
          this.state.cards[remote.key] = { ...remote, dirty: false };
        }
      }

      if (Array.isArray(remoteStats)) {
        for (const st of remoteStats) {
          if (!st || !st.day) continue;
          const prev = this.state.stats[st.day] || {};
          const reviewed = Math.max(prev.reviewed || 0, Number(st.reviewed) || 0);
          this.state.stats[st.day] = {
            day: st.day,
            reviewed,
            correct: Math.min(reviewed, Math.max(prev.correct || 0, Number(st.correct) || 0)),
            new_learned: Math.max(prev.new_learned || 0, Number(st.new_learned) || 0),
            updated_at: Math.max(prev.updated_at || 0, Number(st.updated_at) || syncedAt),
          };
        }
      }

      if (remotePrefs && typeof remotePrefs === "object") {
        const remoteAt = Number(remotePrefs.updated_at) || 0;
        if (remoteAt > (this.state.prefs.updated_at || 0)) {
          this.state.prefs = {
            new_per_day: Number(remotePrefs.new_per_day) || 20,
            reverse: Boolean(remotePrefs.reverse),
            updated_at: remoteAt,
          };
        }
      }

      this.state.lastSyncAt = syncedAt;
      this.state.lastSyncSinceKey = sinceKey || null;
      this.state.syncStatus = this.getPendingDirtyCount() > 0 ? SYNC_STATUS.PENDING_SYNC : SYNC_STATUS.SYNCED;
      this.state.lastSyncError = "";
      this.state.blockedUntil = 0;
      this.pruneOldTombstones(syncedAt);
      await this._persist();
      this._emit();
    }

    async markSyncError(status, message, blockedUntil = 0) {
      this.state.syncStatus = status;
      this.state.lastSyncError = String(message || "");
      if (blockedUntil > 0) {
        this.state.blockedUntil = blockedUntil;
      }
      await this._persist();
      this._emit();
    }
  }

  class VocabSyncClient {
    constructor(options) {
      const opts = options || {};
      this.apiBase = String(opts.apiBase || DEFAULT_API_BASE).replace(/\/+$/, "");
      this.fetchFn =
        typeof opts.fetchFn === "function"
          ? opts.fetchFn
          : typeof root.fetch === "function"
            ? root.fetch.bind(root)
            : null;
      this.nowFn = typeof opts.now === "function" ? opts.now : () => Date.now();
      this.maxPages = Number.isFinite(opts.maxPages) ? Math.max(1, opts.maxPages) : 100;
    }

    _serializeCardForWire(c) {
      // Never include local-only `dirty` flag in server sync payloads.
      return {
        key: c.key || normalizeCardKey(c.to, c.front),
        front: c.front,
        back: c.back,
        detail: c.detail || "",
        from: c.from || "",
        to: c.to || "",
        created_at: c.created_at,
        updated_at: c.updated_at,
        deleted_at: c.deleted_at ?? null,
        srs: c.srs ? normalizeSrs(c.srs) : null,
      };
    }

    async sync(store, options) {
      const opts = options || {};
      const token = String(opts.token || "").trim();
      const now = this.nowFn();

      if (!token) {
        await store.markSyncError(SYNC_STATUS.AUTH_REQUIRED, "Authentication required");
        return { ok: false, status: 401, authRequired: true, error: "Authentication required" };
      }

      if (store.state.blockedUntil && store.state.blockedUntil > now) {
        const retryAfterSeconds = Math.max(1, Math.ceil((store.state.blockedUntil - now) / 1000));
        return {
          ok: false,
          status: 429,
          rateLimited: true,
          retryAfterSeconds,
          retryAt: store.state.blockedUntil,
          error: `Rate limited; retry after ${retryAfterSeconds}s`,
        };
      }

      if (!this.fetchFn) {
        await store.markSyncError(SYNC_STATUS.SYNC_ERROR, "Fetch unavailable");
        return { ok: false, status: 0, error: "Fetch unavailable" };
      }

      const dirtyCards = store.getDirtyCards();
      const chunks = [];
      for (let i = 0; i < dirtyCards.length; i += MAX_SYNC_BATCH) {
        chunks.push(dirtyCards.slice(i, i + MAX_SYNC_BATCH));
      }
      if (chunks.length === 0) chunks.push([]);

      const statsList = Object.values(store.state.stats || {})
        .filter((s) => (s.updated_at || 0) >= (store.state.lastSyncAt || 0) || !store.state.lastSyncAt)
        .slice(-90)
        .map((s) => ({
          day: s.day,
          reviewed: s.reviewed || 0,
          correct: s.correct || 0,
          new_learned: s.new_learned || 0,
          updated_at: s.updated_at || now,
        }));

      let since = store.state.lastSyncAt || 0;
      let sinceKey = store.state.lastSyncSinceKey || null;
      let chunkIdx = 0;
      let page = 0;
      let totalPushed = 0;
      let totalPulled = 0;
      let serverNow = now;

      const sentSnapshots = new Map();
      const allRemoteCards = [];
      const allRemoteStats = [];
      let latestRemotePrefs = null;

      while (page < this.maxPages) {
        page += 1;
        const batch = chunkIdx < chunks.length ? chunks[chunkIdx] : [];
        const isFirst = page === 1;

        for (const c of batch) {
          sentSnapshots.set(c.key, c.updated_at);
        }

        const payload = {
          since,
          ...(sinceKey ? { since_key: sinceKey } : {}),
          cards: batch.map((c) => this._serializeCardForWire(c)),
          stats: isFirst ? statsList : [],
        };
        if (isFirst && store.state.prefs && store.state.prefs.updated_at > 0) {
          payload.prefs = store.state.prefs;
        }

        let res;
        let data = {};
        try {
          res = await this.fetchFn(`${this.apiBase}/v1/vocab/sync`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(payload),
          });
          data = await res.json().catch(() => ({}));
        } catch (err) {
          const msg = err && err.message ? err.message : "Network error";
          await store.markSyncError(SYNC_STATUS.SYNC_ERROR, msg);
          return { ok: false, status: 0, error: msg };
        }

        if (res.status === 401) {
          const msg = data.error || "Session expired";
          await store.markSyncError(SYNC_STATUS.AUTH_REQUIRED, msg);
          return { ok: false, status: 401, authRequired: true, error: msg };
        }

        if (res.status === 429) {
          const retryAfterSeconds = parseRetryAfterSeconds(res, data);
          const retryAt = this.nowFn() + retryAfterSeconds * 1000;
          const msg = data.error || `Too many requests; retry after ${retryAfterSeconds}s`;
          await store.markSyncError(SYNC_STATUS.RATE_LIMITED, msg, retryAt);
          return {
            ok: false,
            status: 429,
            rateLimited: true,
            retryAfterSeconds,
            retryAt,
            error: msg,
          };
        }

        if (!res.ok) {
          const msg = data.error || `HTTP ${res.status}`;
          await store.markSyncError(SYNC_STATUS.SYNC_ERROR, msg);
          return { ok: false, status: res.status, error: msg };
        }

        totalPushed += batch.length;
        chunkIdx += 1;
        serverNow = Number(data.server_now) || serverNow;

        const remotePage = Array.isArray(data.cards) ? data.cards : [];
        totalPulled += remotePage.length;
        allRemoteCards.push(...remotePage);
        if (Array.isArray(data.stats)) {
          allRemoteStats.push(...data.stats);
        }
        if (data.prefs && typeof data.prefs === "object") {
          latestRemotePrefs = data.prefs;
        }

        if (data.has_more === true && remotePage.length > 0) {
          const last = remotePage[remotePage.length - 1];
          const nextSince = Number(last.updated_at) || since;
          const nextSinceKey = last.key || normalizeCardKey(last.to, last.front);
          if (nextSince === since && nextSinceKey === sinceKey && chunkIdx >= chunks.length) {
            break;
          }
          since = nextSince;
          sinceKey = nextSinceKey;
          continue;
        }

        if (chunkIdx < chunks.length) {
          since = serverNow;
          sinceKey = null;
          continue;
        }

        sinceKey = null;
        break;
      }

      await store.applySyncBatchResult({
        sentSnapshots,
        remoteCards: allRemoteCards,
        remoteStats: allRemoteStats,
        remotePrefs: latestRemotePrefs,
        syncedAt: serverNow,
        sinceKey: null,
      });

      return {
        ok: true,
        status: 200,
        pushed: totalPushed,
        pulled: totalPulled,
        syncedAt: serverNow,
        pages: page,
      };
    }
  }

  const api = {
    MAX_SYNC_BATCH,
    MAX_ACTIVE_CARDS,
    DAY_MS,
    TOMBSTONE_TTL_MS,
    DEFAULT_API_BASE,
    SYNC_STATUS,
    GUEST_STORE_KEY,
    USER_STORE_PREFIX,
    normalizeCardKey,
    cardKey,
    normalizeSrs,
    sm2Next,
    mergeSrs,
    mergeCard,
    buildYoutubeTimestampUrl,
    composeCardDetail,
    normalizeCardRecord,
    getScopeStorageKey,
    VocabStore,
    VocabSyncClient,
  };

  root.SwipelateExt = root.SwipelateExt || {};
  root.SwipelateExt.vocab = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
