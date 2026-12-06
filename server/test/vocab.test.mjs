import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { database } from "./database.mjs";
import worker from "../src/index.js";
import { sha256 } from "../src/util.js";
import { cardKey, computeStatsSummary, MAX_ACTIVE_CARDS, MAX_SYNC_BATCH, mergeCard } from "../src/vocab.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VECTORS = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "..", "shared", "flashcard-vectors.json"), "utf8"),
);

async function setupUser(id = 1, token = `tok-vocab-session-${id}-00000000000000`) {
  const { sqlite, DB } = database();
  const now = Date.now();
  sqlite
    .prepare("INSERT INTO users(id,email,plan,pro_until,trial_left,created_at) VALUES(?,?,?,?,?,?)")
    .run(id, `u${id}@example.test`, "free", 0, 30, now);
  sqlite
    .prepare("INSERT INTO sessions VALUES(?,?,'test',?,?)")
    .run(await sha256(token), id, now, now);
  return { sqlite, DB, token };
}

function call(env, method, route, token, body) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return worker.fetch(
    new Request(`https://worker.test${route}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env,
  );
}

test("server vocab helpers match shared flashcard-vectors.json", () => {
  for (const v of VECTORS.keys) {
    assert.equal(cardKey(v.front, v.to), v.expected);
  }
  for (const v of VECTORS.merge) {
    assert.deepEqual(mergeCard(v.local, v.remote), v.expected, v.name);
  }
});

test("rejects unauthenticated requests and enforces Cache-Control: no-store", async () => {
  const { DB } = await setupUser(10);
  const r1 = await call({ DB }, "POST", "/v1/vocab/sync", null, { since: 0, cards: [] });
  assert.equal(r1.status, 401);
  assert.equal(r1.headers.get("cache-control"), "no-store");

  const r2 = await call({ DB }, "GET", "/v1/vocab/stats", null);
  assert.equal(r2.status, 401);
  assert.equal(r2.headers.get("cache-control"), "no-store");
});

test("vocabulary cursor can resume a page of cards sharing an update timestamp", async () => {
  const { sqlite, DB, token } = await setupUser(31);
  const stamp = Date.now();
  const insert = sqlite.prepare(
    "INSERT INTO vocab_cards (user_id,card_key,front,back,to_lang,created_at,updated_at) VALUES (31,?,?,?,'vi',?,?)",
  );
  for (let index = 0; index <= MAX_SYNC_BATCH; index++) {
    const word = `card-${String(index).padStart(3, "0")}`;
    insert.run(`vi|${word}`, word, "Bản dịch", stamp, stamp);
  }
  const sync = body => call({ DB }, "POST", "/v1/vocab/sync", token, body).then(response => response.json());
  const first = await sync({ since: 0 });
  assert.equal(first.has_more, true);
  const last = first.cards.at(-1);
  const second = await sync({ since: last.updated_at, since_key: last.key });
  assert.equal(second.has_more, false);
  assert.deepEqual(second.cards.map(card => card.key), ["vi|card-200"]);
  assert.deepEqual((await sync({ since: last.updated_at })).cards, []);
});

test("two-way /v1/vocab/sync merges new cards, LWW text, newer SRS, soft-deletes, stats, and prefs", async () => {
  const { DB, token } = await setupUser(11);
  const env = { DB };
  const t0 = Date.now() - 50_000;

  // Client A pushes initial card + stats + prefs
  const pushA = await call(env, "POST", "/v1/vocab/sync", token, {
    since: 0,
    cards: [
      {
        front: "Apple",
        back: "táo",
        detail: "",
        from: "en",
        to: "vi",
        created_at: t0,
        updated_at: t0 + 1000,
        deleted_at: null,
        srs: { algo: "sm2", reps: 3, ivl: 7.5, ease: 2.5, due: t0 + 999999, lapses: 0, last_reviewed_at: t0 + 5000 },
      },
      {
        front: "RemoveMe",
        back: "xóa đi",
        detail: "",
        from: "en",
        to: "vi",
        created_at: t0,
        updated_at: t0 + 1000,
        deleted_at: null,
        srs: null,
      },
    ],
    stats: [{ day: "2026-12-01", reviewed: 10, correct: 8, new_learned: 3, updated_at: t0 + 2000 }],
    prefs: { new_per_day: 25, reverse: true, updated_at: t0 + 2000 },
  });
  assert.equal(pushA.status, 200);
  assert.equal(pushA.headers.get("cache-control"), "no-store");
  const dataA = await pushA.json();
  assert.equal(dataA.cards.length, 2);
  assert.equal(dataA.prefs.new_per_day, 25);
  assert.equal(dataA.prefs.reverse, true);
  assert.equal(dataA.has_more, false);

  // Client B edits text of "Apple" with newer updated_at, sends OLDER SRS, and soft-deletes "RemoveMe"
  const pushB = await call(env, "POST", "/v1/vocab/sync", token, {
    since: 0,
    cards: [
      {
        front: "Apple",
        back: "quả táo",
        detail: "noun: fruit",
        from: "en",
        to: "vi",
        created_at: t0 + 500,
        updated_at: Date.now() + 5000,
        deleted_at: null,
        srs: { algo: "sm2", reps: 1, ivl: 1, ease: 2.5, due: t0 + 50000, lapses: 0, last_reviewed_at: t0 + 2000 },
      },
      {
        front: "RemoveMe",
        back: "xóa đi",
        detail: "",
        from: "en",
        to: "vi",
        created_at: t0,
        updated_at: Date.now() + 5000,
        deleted_at: Date.now() + 5000,
        srs: null,
      },
    ],
    stats: [{ day: "2026-12-01", reviewed: 14, correct: 12, new_learned: 5, updated_at: Date.now() + 5000 }],
  });
  assert.equal(pushB.status, 200);
  const dataB = await pushB.json();

  const apple = dataB.cards.find((c) => c.key === "vi|apple");
  assert.ok(apple);
  assert.equal(apple.back, "quả táo", "newer text wins");
  assert.equal(apple.detail, "noun: fruit");
  assert.equal(apple.srs.reps, 3, "newer SRS from Client A is never overwritten by older review from Client B");

  const removed = dataB.cards.find((c) => c.key === "vi|removeme");
  assert.ok(removed && removed.deleted_at !== null, "soft-delete tombstone preserved");

  const stat = dataB.stats.find((s) => s.day === "2026-12-01");
  assert.equal(stat.reviewed, 14);
  assert.equal(stat.correct, 12);
  assert.equal(stat.new_learned, 5);
});

test("enforces max 200 cards per batch and max 5000 active cards per user", async () => {
  const { sqlite, DB, token } = await setupUser(12);
  const env = { DB };

  // > 200 cards in one batch -> 400
  const oversized = Array.from({ length: MAX_SYNC_BATCH + 1 }, (_, i) => ({
    front: `w${i}`,
    back: `b${i}`,
    from: "en",
    to: "vi",
  }));
  const rBatch = await call(env, "POST", "/v1/vocab/sync", token, { since: 0, cards: oversized });
  assert.equal(rBatch.status, 400);

  // Seed 5000 active cards directly, then attempt to add 1 more -> 400
  const now = Date.now();
  const ins = sqlite.prepare(
    "INSERT INTO vocab_cards(user_id,card_key,front,back,detail,from_lang,to_lang,srs_json,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,NULL)",
  );
  sqlite.exec("BEGIN");
  for (let i = 0; i < MAX_ACTIVE_CARDS; i++) {
    ins.run(12, `vi|seed-${i}`, `seed-${i}`, "b", "", "en", "vi", null, now, now);
  }
  sqlite.exec("COMMIT");

  const rLimit = await call(env, "POST", "/v1/vocab/sync", token, {
    since: 0,
    cards: [{ front: "overflow-card", back: "tràn", from: "en", to: "vi" }],
  });
  assert.equal(rLimit.status, 400);

  // Updating an existing card or deleting a card is still allowed at 5000 active cards!
  const rUpdate = await call(env, "POST", "/v1/vocab/sync", token, {
    since: now + 1000,
    cards: [{ front: "seed-0", back: "updated", from: "en", to: "vi", updated_at: now + 2000 }],
  });
  assert.equal(rUpdate.status, 200);

  const rDelete = await call(env, "POST", "/v1/vocab/sync", token, {
    since: now + 2000,
    cards: [{ front: "seed-1", back: "b", from: "en", to: "vi", updated_at: now + 3000, deleted_at: now + 3000 }],
  });
  assert.equal(rDelete.status, 200);
});

test("GET /v1/vocab/stats computes streaks, retention, mastered count, and 30-day history", async () => {
  const { DB, token } = await setupUser(13);
  const env = { DB };
  const now = Date.parse("2026-12-02T12:00:00Z");

  await call(env, "POST", "/v1/vocab/sync", token, {
    since: 0,
    cards: [
      { front: "new1", back: "mới", from: "en", to: "vi", srs: null },
      {
        front: "due1",
        back: "đến hạn",
        from: "en",
        to: "vi",
        srs: { algo: "sm2", reps: 2, ivl: 3, ease: 2.5, due: now - 1000, lapses: 0, last_reviewed_at: now - 86400000 },
      },
      {
        front: "mastered1",
        back: "thuộc",
        from: "en",
        to: "vi",
        srs: { algo: "sm2", reps: 6, ivl: 30, ease: 2.6, due: now + 864000000, lapses: 0, last_reviewed_at: now - 86400000 },
      },
    ],
    stats: [
      { day: "2026-11-30", reviewed: 10, correct: 9, new_learned: 2 },
      { day: "2026-12-01", reviewed: 10, correct: 8, new_learned: 3 },
      { day: "2026-12-02", reviewed: 5, correct: 5, new_learned: 1 },
    ],
  });

  const res = await call(env, "GET", "/v1/vocab/stats?today=2026-12-02", token);
  assert.equal(res.status, 200);
  const s = await res.json();
  assert.equal(s.total, 3);
  assert.equal(s.new_count, 1);
  assert.equal(s.learning_count, 1);
  assert.equal(s.mastered_count, 1);
  assert.equal(s.streak_current, 3);
  assert.equal(s.streak_longest, 3);
  assert.equal(s.retention_7d, Math.round((22 / 25) * 100));
  assert.equal(s.retention_30d, Math.round((22 / 25) * 100));
  assert.equal(s.history.length, 30);
  assert.equal(s.history[29].day, "2026-12-02");
  assert.equal(s.history[29].reviewed, 5);

  // Midnight boundary: streak carries over from yesterday until end of today.
  const nextMorning = computeStatsSummary(
    [],
    [
      { day: "2026-11-30", reviewed: 5, correct: 4, new_learned: 1 },
      { day: "2026-12-01", reviewed: 5, correct: 5, new_learned: 1 },
    ],
    Date.parse("2026-12-02T00:05:00Z"),
    "2026-12-02",
  );
  assert.equal(nextMorning.streak_current, 2);
});

test("VOCAB_LIMITER returns 429 when exceeded", async () => {
  const { DB, token } = await setupUser(14);
  const env = { DB, VOCAB_LIMITER: { limit: async () => ({ success: false }) } };
  const res = await call(env, "POST", "/v1/vocab/sync", token, { since: 0, cards: [] });
  assert.equal(res.status, 429);
});

test("cross-device sync accumulates daily reviews and preserves streak across midnight (#203)", async () => {
  const { DB, token } = await setupUser(15);
  const env = { DB };

  // Device A reviews 3 cards on 2026-12-01 and 2 cards on 2026-12-02, then syncs.
  const devA = await call(env, "POST", "/v1/vocab/sync", token, {
    since: 0,
    cards: [],
    stats: [
      { day: "2026-12-01", reviewed: 3, correct: 3, new_learned: 1 },
      { day: "2026-12-02", reviewed: 2, correct: 2, new_learned: 1 },
    ],
  });
  assert.equal(devA.status, 200);

  // Device B syncs first (receives Device A's 2 reviews today), adds 3 more local reviews -> 5 total today.
  const devBPull = await call(env, "POST", "/v1/vocab/sync", token, { since: 0, cards: [] });
  const pullData = await devBPull.json();
  const pulledToday = pullData.stats.find((s) => s.day === "2026-12-02");
  assert.equal(pulledToday.reviewed, 2);

  const devBPush = await call(env, "POST", "/v1/vocab/sync", token, {
    since: pullData.server_time,
    cards: [],
    stats: [{ day: "2026-12-02", reviewed: pulledToday.reviewed + 3, correct: pulledToday.correct + 2, new_learned: 2 }],
  });
  assert.equal(devBPush.status, 200);

  const statsRes = await call(env, "GET", "/v1/vocab/stats?today=2026-12-02", token);
  assert.equal(statsRes.status, 200);
  const summary = await statsRes.json();
  assert.equal(summary.today.reviewed, 5);
  assert.equal(summary.today.correct, 4);
  assert.equal(summary.streak_current, 2);
  assert.equal(summary.retention_7d, Math.round((7 / 8) * 100));
});

// Gate before the write boundary, supporting both the old batched writes and
// the atomic statement. The other request uses the same real SQLite database.
function holdCardWrite(DB) {
  let release, reached;
  const held = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const pause = async () => { reached(); await gate; };
  const wrap = (sql, stmt) => ({
    ...stmt,
    cardWrite: /INSERT INTO vocab_cards/.test(sql),
    bind: (...args) => wrap(sql, stmt.bind(...args)),
    all: async () => {
      if (/INSERT INTO vocab_cards/.test(sql)) await pause();
      return stmt.all();
    },
  });
  return { held, release, DB: {
    prepare: sql => wrap(sql, DB.prepare(sql)),
    batch: async statements => {
      if (statements.some(stmt => stmt.cardWrite)) await pause();
      return DB.batch(statements);
    },
  } };
}

test("late stale sync cannot overwrite newer text, SRS or tombstones (#223)", async () => {
  const { sqlite, DB, token } = await setupUser(32);
  const t = Date.now() + 1000;
  const initial = { front: "race", back: "initial", to: "vi", created_at: t, updated_at: t };
  assert.equal((await call({ DB }, "POST", "/v1/vocab/sync", token, { cards: [initial] })).status, 200);
  const gate = holdCardWrite(DB);
  const stale = call({ DB: gate.DB }, "POST", "/v1/vocab/sync", token, { cards: [{
    ...initial, back: "older", updated_at: t + 1000,
    srs: { reps: 2, lapses: 0, last_reviewed_at: t + 1000 },
  }] });
  await gate.held;
  try {
    assert.equal((await call({ DB }, "POST", "/v1/vocab/sync", token, { cards: [{
      ...initial, back: "newer", updated_at: t + 2000, deleted_at: t + 2000,
      srs: { reps: 3, lapses: 1, last_reviewed_at: t + 2000 },
    }] })).status, 200);
  } finally { gate.release(); }
  assert.equal((await stale).status, 200);
  const row = sqlite.prepare("SELECT * FROM vocab_cards WHERE user_id=32").get();
  assert.equal(row.back, "newer");
  assert.equal(row.deleted_at, t + 2000);
  assert.equal(JSON.parse(row.srs_json).reps, 3);
  assert.equal(JSON.parse(row.srs_json).last_reviewed_at, t + 2000);
});

test("concurrent admission cannot exceed capacity or partially apply rejected cards (#223)", async () => {
  const { sqlite, DB, token } = await setupUser(33);
  const t = Date.now();
  const insert = sqlite.prepare("INSERT INTO vocab_cards(user_id,card_key,front,back,to_lang,created_at,updated_at) VALUES(33,?,?,?,'vi',?,?)");
  for (let i = 0; i < MAX_ACTIVE_CARDS - 1; i++) insert.run(`vi|seed-${i}`, `seed-${i}`, "original", t, t);
  const gate = holdCardWrite(DB);
  const stale = call({ DB: gate.DB }, "POST", "/v1/vocab/sync", token, { cards: [
    { front: "late", back: "late", to: "vi" },
    { front: "seed-0", back: "must not apply", to: "vi", updated_at: t + 5000 },
  ] });
  await gate.held;
  try {
    assert.equal((await call({ DB }, "POST", "/v1/vocab/sync", token, {
      cards: [{ front: "last-slot", back: "winner", to: "vi" }],
    })).status, 200);
  } finally { gate.release(); }
  assert.equal((await stale).status, 400);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM vocab_cards WHERE user_id=33 AND deleted_at IS NULL").get().n, MAX_ACTIVE_CARDS);
  assert.equal(sqlite.prepare("SELECT back FROM vocab_cards WHERE user_id=33 AND card_key='vi|seed-0'").get().back, "original");
});

test("atomic SQL merge matches the shared canonical merge vectors (#223)", async () => {
  for (const [index, vector] of VECTORS.merge.entries()) {
    const { sqlite, DB, token } = await setupUser(100 + index);
    const c = vector.local;
    sqlite.prepare("INSERT INTO vocab_cards(user_id,card_key,front,back,detail,from_lang,to_lang,srs_json,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
      .run(100 + index, cardKey(c.front, c.to), c.front, c.back, c.detail, c.from, c.to, c.srs ? JSON.stringify(c.srs) : null, c.created_at, c.updated_at, c.deleted_at);
    const response = await call({ DB }, "POST", "/v1/vocab/sync", token, { cards: [vector.remote] });
    assert.equal(response.status, 200, vector.name);
    const actual = (await response.json()).cards[0];
    for (const field of ["front", "back", "detail", "from", "to", "created_at", "deleted_at", "srs"]) {
      assert.deepEqual(actual[field], vector.expected[field], `${vector.name}: ${field}`);
    }
  }
});
