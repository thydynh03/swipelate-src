// Two-way Flashcard sync (POST /v1/vocab/sync) & 30-day study stats (GET /v1/vocab/stats).
// Protected by Swipelate account session token + VOCAB_LIMITER (30 req/min/user).
// Never logs card content.

import { sessionUser } from "./account.js";
import { limited, minuteCounter, noStoreJson, readJson } from "./util.js";

export const MAX_SYNC_BATCH = 200;
export const MAX_ACTIVE_CARDS = 5000;
export const MASTERED_IVL_DAYS = 21;
const MAX_BODY_BYTES = 512 * 1024;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const perUser = minuteCounter(30);

export function cardKey(front, to) {
  return `${String(to ?? "").trim().toLowerCase()}|${String(front ?? "").trim().toLowerCase()}`;
}

export function normalizeSrs(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const reps = Math.max(0, Math.trunc(Number(raw.reps) || 0));
  const ivl = Math.max(0, Math.round((Number(raw.ivl) || 0) * 10) / 10);
  const ease = Math.max(1.3, Math.min(5.0, Math.round((Number(raw.ease) || 2.5) * 100) / 100));
  const due = Math.max(0, Math.trunc(Number(raw.due) || 0));
  const lapses = Math.max(0, Math.trunc(Number(raw.lapses) || 0));
  const last_reviewed_at = Math.max(0, Math.trunc(Number(raw.last_reviewed_at) || 0));
  return { algo: "sm2", reps, ivl, ease, due, lapses, last_reviewed_at };
}

export function mergeSrs(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  if (b.last_reviewed_at !== a.last_reviewed_at) {
    return b.last_reviewed_at > a.last_reviewed_at ? b : a;
  }
  if (b.reps !== a.reps) {
    return b.reps > a.reps ? b : a;
  }
  return b.lapses > a.lapses ? b : a;
}

export function mergeCard(local, remote) {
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
    key: winner.key || cardKey(winner.front, winner.to),
    front: winner.front,
    back: winner.back,
    detail: winner.detail,
    from: winner.from,
    to: winner.to,
    created_at,
    updated_at: Math.max(local.updated_at, remote.updated_at),
    deleted_at: winner.deleted_at ?? null,
    srs: mergeSrs(local.srs, remote.srs),
  };
}

function parseIncomingCard(raw, now) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const front = String(raw.front ?? "").trim();
  if (!front || front.length > 1000) return null;
  const to = String(raw.to ?? "").trim().slice(0, 16);
  const from = String(raw.from ?? "").trim().slice(0, 16);
  const back = String(raw.back ?? "").slice(0, 2000);
  const detail = String(raw.detail ?? "").slice(0, 4000);
  const key = cardKey(front, to);
  if (key.length > 1024) return null;

  const created_at = Number.isFinite(Number(raw.created_at)) && Number(raw.created_at) > 0
    ? Math.trunc(Number(raw.created_at))
    : now;
  const updated_at = Number.isFinite(Number(raw.updated_at)) && Number(raw.updated_at) > 0
    ? Math.trunc(Number(raw.updated_at))
    : now;
  const deleted_at =
    raw.deleted_at != null && Number.isFinite(Number(raw.deleted_at)) && Number(raw.deleted_at) > 0
      ? Math.trunc(Number(raw.deleted_at))
      : null;
  const srs = raw.srs ? normalizeSrs(raw.srs) : null;
  return { key, front, back, detail, from, to, created_at, updated_at, deleted_at, srs };
}

function rowToCard(row) {
  let srs = null;
  if (row.srs_json) {
    try {
      srs = normalizeSrs(JSON.parse(row.srs_json));
    } catch {
      srs = null;
    }
  }
  return {
    key: row.card_key,
    front: row.front,
    back: row.back,
    detail: row.detail ?? "",
    from: row.from_lang ?? "",
    to: row.to_lang ?? "",
    created_at: Number(row.created_at) || 0,
    updated_at: Number(row.updated_at) || 0,
    deleted_at: row.deleted_at == null ? null : Number(row.deleted_at),
    srs,
  };
}

function parseIncomingStat(raw, now) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const day = String(raw.day ?? "").trim();
  if (!DAY_RE.test(day)) return null;
  const reviewed = Math.max(0, Math.min(100000, Math.trunc(Number(raw.reviewed) || 0)));
  const correct = Math.max(0, Math.min(reviewed, Math.trunc(Number(raw.correct) || 0)));
  const new_learned = Math.max(0, Math.min(100000, Math.trunc(Number(raw.new_learned) || 0)));
  const updated_at = Number.isFinite(Number(raw.updated_at)) && Number(raw.updated_at) > 0
    ? Math.trunc(Number(raw.updated_at))
    : now;
  return { day, reviewed, correct, new_learned, updated_at };
}

function parseIncomingPrefs(raw, now) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const new_per_day = Math.max(1, Math.min(200, Math.trunc(Number(raw.new_per_day) || 20)));
  const reverse = raw.reverse ? 1 : 0;
  const updated_at = Number.isFinite(Number(raw.updated_at)) && Number(raw.updated_at) > 0
    ? Math.trunc(Number(raw.updated_at))
    : now;
  return { new_per_day, reverse, updated_at };
}

function dayStringUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function isValidDay(dayStr) {
  if (typeof dayStr !== "string" || !DAY_RE.test(dayStr)) return false;
  const ms = Date.parse(`${dayStr}T00:00:00Z`);
  return !Number.isNaN(ms) && dayStringUtc(ms) === dayStr;
}

function prevDay(dayStr) {
  const ms = Date.parse(`${dayStr}T00:00:00Z`);
  return Number.isNaN(ms) ? "" : dayStringUtc(ms - DAY_MS);
}

export function computeStatsSummary(cards, statRows, now = Date.now(), todayOverride = null) {
  const today = isValidDay(todayOverride) ? todayOverride : dayStringUtc(now);
  let total = 0;
  let new_count = 0;
  let due_count = 0;
  let learning_count = 0;
  let mastered_count = 0;

  for (const card of cards) {
    if (card.deleted_at != null) continue;
    total++;
    if (!card.srs) {
      new_count++;
    } else {
      if (card.srs.due <= now) due_count++;
      if (card.srs.ivl >= MASTERED_IVL_DAYS) mastered_count++;
      else learning_count++;
    }
  }

  const byDay = new Map();
  for (const row of statRows) {
    if (!DAY_RE.test(row.day)) continue;
    byDay.set(row.day, {
      day: row.day,
      reviewed: Number(row.reviewed) || 0,
      correct: Number(row.correct) || 0,
      new_learned: Number(row.new_learned) || 0,
    });
  }

  // Active study days: at least 1 review recorded.
  const studiedDays = [...byDay.values()]
    .filter((d) => d.reviewed > 0)
    .map((d) => d.day)
    .sort();
  const studiedSet = new Set(studiedDays);

  // Current streak: count consecutive days ending today (or yesterday if nothing studied yet today).
  let streak_current = 0;
  let cursor = studiedSet.has(today) ? today : prevDay(today);
  while (cursor && studiedSet.has(cursor)) {
    streak_current++;
    cursor = prevDay(cursor);
  }

  // Longest streak across all recorded days.
  let streak_longest = 0;
  let run = 0;
  let expected = "";
  for (const day of studiedDays) {
    if (day === expected) {
      run++;
    } else {
      run = 1;
    }
    if (run > streak_longest) streak_longest = run;
    const ms = Date.parse(`${day}T00:00:00Z`);
    expected = Number.isNaN(ms) ? "" : dayStringUtc(ms + DAY_MS);
  }

  // 30-day history ending on `today` (oldest -> newest).
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  const history = [];
  let rev7 = 0, cor7 = 0, rev30 = 0, cor30 = 0;
  for (let i = 29; i >= 0; i--) {
    const d = dayStringUtc(todayMs - i * DAY_MS);
    const entry = byDay.get(d) ?? { day: d, reviewed: 0, correct: 0, new_learned: 0 };
    history.push(entry);
    rev30 += entry.reviewed;
    cor30 += entry.correct;
    if (i < 7) {
      rev7 += entry.reviewed;
      cor7 += entry.correct;
    }
  }

  const todayEntry = byDay.get(today) ?? { day: today, reviewed: 0, correct: 0, new_learned: 0 };
  return {
    total,
    new_count,
    due_count,
    learning_count,
    mastered_count,
    streak_current,
    streak_longest,
    retention_7d: rev7 > 0 ? Math.round((cor7 / rev7) * 100) : null,
    retention_30d: rev30 > 0 ? Math.round((cor30 / rev30) * 100) : null,
    today: todayEntry,
    history,
  };
}

// Keep text LWW, independent SRS ordering, tombstone ties and capacity checks
// inside the same statement. No pre-write snapshot or process-local mutex.
function atomicCardMerge(db, userId, cards, now) {
  const fields = ["front", "back", "detail", "from_lang", "to_lang"];
  const textWins = `(e.card_key IS NULL OR i.updated_at > e.updated_at OR
    (i.updated_at = e.updated_at AND i.deleted_at IS NOT NULL AND
     (e.deleted_at IS NULL OR i.deleted_at > e.deleted_at)))`;
  const reviewOrder = alias => ["last_reviewed_at", "reps", "lapses"]
    .map(field => `COALESCE(json_extract(${alias}.srs_json, '$.${field}'), 0)`).join(", ");
  const srsWins = `i.srs_json IS NOT NULL AND (e.srs_json IS NULL OR
    (${reviewOrder("i")}) > (${reviewOrder("e")}))`;
  const changed = [...fields, "deleted_at", "srs_json"]
    .map(field => `m.${field} IS NOT e.${field}`).join(" OR ");
  return db.prepare(`
    WITH incoming AS (
      SELECT json_extract(value, '$.key') AS card_key,
        json_extract(value, '$.front') AS front,
        json_extract(value, '$.back') AS back,
        json_extract(value, '$.detail') AS detail,
        json_extract(value, '$.from') AS from_lang,
        json_extract(value, '$.to') AS to_lang,
        json_extract(value, '$.srs') AS srs_json,
        json_extract(value, '$.created_at') AS created_at,
        json_extract(value, '$.updated_at') AS updated_at,
        json_extract(value, '$.deleted_at') AS deleted_at
      FROM json_each(?2)
    ), merged AS (
      SELECT i.card_key,
        ${fields.map(field => `CASE WHEN ${textWins} THEN i.${field} ELSE e.${field} END AS ${field}`).join(", ")},
        CASE WHEN ${textWins} THEN i.deleted_at ELSE e.deleted_at END AS deleted_at,
        CASE WHEN ${srsWins} THEN i.srs_json ELSE e.srs_json END AS srs_json,
        CASE WHEN e.created_at > 0 THEN MIN(e.created_at, i.created_at) ELSE i.created_at END AS created_at,
        MAX(COALESCE(e.updated_at, 0), i.updated_at) AS updated_at,
        (e.card_key IS NOT NULL AND e.deleted_at IS NULL) AS was_active
      FROM incoming i LEFT JOIN vocab_cards e ON e.user_id = ?1 AND e.card_key = i.card_key
    ), capacity AS (
      SELECT (SELECT COUNT(*) FROM vocab_cards WHERE user_id = ?1 AND deleted_at IS NULL)
        + COALESCE(SUM((deleted_at IS NULL) - was_active), 0) AS total FROM merged
    )
    INSERT INTO vocab_cards (user_id, card_key, front, back, detail, from_lang, to_lang, srs_json, created_at, updated_at, deleted_at)
    SELECT ?1, m.card_key, m.front, m.back, m.detail, m.from_lang, m.to_lang, m.srs_json,
      m.created_at, CASE WHEN e.card_key IS NULL OR ${changed} THEN MAX(m.updated_at, ?3) ELSE m.updated_at END, m.deleted_at
    FROM merged m LEFT JOIN vocab_cards e ON e.user_id = ?1 AND e.card_key = m.card_key
    WHERE (SELECT total FROM capacity) <= ?4
    ON CONFLICT (user_id, card_key) DO UPDATE SET
      front = excluded.front, back = excluded.back, detail = excluded.detail,
      from_lang = excluded.from_lang, to_lang = excluded.to_lang, srs_json = excluded.srs_json,
      created_at = excluded.created_at, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
    RETURNING card_key
  `).bind(userId, JSON.stringify(cards), now, MAX_ACTIVE_CARDS).all();
}

async function checkLimit(env, userId) {
  const key = `vocab:${userId}`;
  if (perUser(key, Date.now())) return true;
  return limited(env.VOCAB_LIMITER, key);
}

export async function sync(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return noStoreJson({ error: "Cần đăng nhập tài khoản Swipelate" }, 401);
  if (await checkLimit(env, user.id)) {
    return noStoreJson({ error: "Quá nhiều yêu cầu đồng bộ, thử lại sau một phút" }, 429);
  }

  const body = await readJson(request, MAX_BODY_BYTES);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return noStoreJson({ error: "Dữ liệu đồng bộ không hợp lệ" }, 400);
  }

  const now = Date.now();
  const since = Number.isFinite(Number(body.since)) && Number(body.since) >= 0 ? Math.trunc(Number(body.since)) : 0;
  const sinceKey = typeof body.since_key === "string" && body.since_key.length <= 1024 ? body.since_key : null;
  const rawCards = body.cards == null ? [] : body.cards;
  const rawStats = body.stats == null ? [] : body.stats;
  if (!Array.isArray(rawCards) || !Array.isArray(rawStats)) {
    return noStoreJson({ error: "Danh sách thẻ hoặc thống kê không hợp lệ" }, 400);
  }
  if (rawCards.length > MAX_SYNC_BATCH) {
    return noStoreJson({ error: `Mỗi lần đồng bộ chỉ gửi tối đa ${MAX_SYNC_BATCH} thẻ` }, 400);
  }
  if (rawStats.length > 90) {
    return noStoreJson({ error: "Mỗi lần đồng bộ chỉ gửi tối đa 90 ngày thống kê" }, 400);
  }

  // Deduplicate incoming batch using canonical merge rules.
  const incomingMap = new Map();
  for (const item of rawCards) {
    const parsed = parseIncomingCard(item, now);
    if (!parsed) return noStoreJson({ error: "Thẻ từ vựng không hợp lệ" }, 400);
    const prev = incomingMap.get(parsed.key);
    incomingMap.set(parsed.key, prev ? mergeCard(prev, parsed) : parsed);
  }

  const incomingStats = [];
  for (const item of rawStats) {
    const parsed = parseIncomingStat(item, now);
    if (!parsed) return noStoreJson({ error: "Dữ liệu thống kê ngày không hợp lệ" }, 400);
    incomingStats.push(parsed);
  }
  const incomingPrefs = body.prefs != null ? parseIncomingPrefs(body.prefs, now) : null;

  // The entire batch is merged and admitted in one SQLite write statement.
  // Its reads see the state at write time, including concurrent sync commits.
  if (incomingMap.size) {
    const result = await atomicCardMerge(env.DB, user.id, [...incomingMap.values()], now);
    if ((result.results ?? []).length !== incomingMap.size) {
      return noStoreJson({ error: `Vượt quá giới hạn tối đa ${MAX_ACTIVE_CARDS} thẻ đang hoạt động` }, 400);
    }
  }

  const stmts = [];
  for (const s of incomingStats) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO vocab_stats (user_id, day, reviewed, correct, new_learned, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, day) DO UPDATE SET
           reviewed = MAX(vocab_stats.reviewed, excluded.reviewed),
           correct = MIN(MAX(vocab_stats.reviewed, excluded.reviewed), MAX(vocab_stats.correct, excluded.correct)),
           new_learned = MAX(vocab_stats.new_learned, excluded.new_learned),
           updated_at = MAX(vocab_stats.updated_at, excluded.updated_at)`,
      ).bind(user.id, s.day, s.reviewed, s.correct, s.new_learned, Math.max(s.updated_at, now)),
    );
  }

  if (incomingPrefs) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO vocab_prefs (user_id, new_per_day, reverse, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET
           new_per_day = CASE WHEN excluded.updated_at >= vocab_prefs.updated_at THEN excluded.new_per_day ELSE vocab_prefs.new_per_day END,
           reverse = CASE WHEN excluded.updated_at >= vocab_prefs.updated_at THEN excluded.reverse ELSE vocab_prefs.reverse END,
           updated_at = MAX(vocab_prefs.updated_at, excluded.updated_at)`,
      ).bind(user.id, incomingPrefs.new_per_day, incomingPrefs.reverse, incomingPrefs.updated_at),
    );
  }

  if (stmts.length > 0) {
    await env.DB.batch(stmts);
  }

  const [deltaCards, deltaStats, prefsRow] = await env.DB.batch([
    env.DB.prepare(
      `SELECT card_key, front, back, detail, from_lang, to_lang, srs_json, created_at, updated_at, deleted_at
       FROM vocab_cards
       WHERE user_id = ?1 AND (updated_at > ?2 OR (updated_at = ?2 AND card_key > ?3))
       ORDER BY updated_at ASC, card_key ASC
       LIMIT ?4`,
    ).bind(user.id, since, sinceKey, MAX_SYNC_BATCH + 1),
    env.DB.prepare(
      `SELECT day, reviewed, correct, new_learned, updated_at
       FROM vocab_stats
       WHERE user_id = ? AND updated_at > ?
       ORDER BY day ASC`,
    ).bind(user.id, since),
    env.DB.prepare("SELECT new_per_day, reverse, updated_at FROM vocab_prefs WHERE user_id = ?").bind(user.id),
  ]);

  const rawDelta = deltaCards.results ?? [];
  const has_more = rawDelta.length > MAX_SYNC_BATCH;
  const page = rawDelta.slice(0, MAX_SYNC_BATCH).map(rowToCard);
  const prefs = prefsRow.results?.[0]
    ? {
        new_per_day: Number(prefsRow.results[0].new_per_day) || 20,
        reverse: Boolean(prefsRow.results[0].reverse),
        updated_at: Number(prefsRow.results[0].updated_at) || 0,
      }
    : { new_per_day: 20, reverse: false, updated_at: 0 };

  return noStoreJson({
    server_now: now,
    cards: page,
    stats: (deltaStats.results ?? []).map((r) => ({
      day: r.day,
      reviewed: Number(r.reviewed) || 0,
      correct: Number(r.correct) || 0,
      new_learned: Number(r.new_learned) || 0,
      updated_at: Number(r.updated_at) || 0,
    })),
    prefs,
    has_more,
  });
}

export async function stats(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return noStoreJson({ error: "Cần đăng nhập tài khoản Swipelate" }, 401);
  if (await checkLimit(env, user.id)) {
    return noStoreJson({ error: "Quá nhiều yêu cầu, thử lại sau một phút" }, 429);
  }

  const url = new URL(request.url);
  const todayParam = url.searchParams.get("today");
  const now = Date.now();

  const [cardsRes, statsRes] = await env.DB.batch([
    env.DB.prepare(
      "SELECT card_key, front, back, detail, from_lang, to_lang, srs_json, created_at, updated_at, deleted_at FROM vocab_cards WHERE user_id = ? AND deleted_at IS NULL",
    ).bind(user.id),
    env.DB.prepare("SELECT day, reviewed, correct, new_learned FROM vocab_stats WHERE user_id = ? ORDER BY day ASC").bind(
      user.id,
    ),
  ]);

  const cards = (cardsRes.results ?? []).map(rowToCard);
  const summary = computeStatsSummary(cards, statsRes.results ?? [], now, todayParam);
  return noStoreJson(summary);
}
