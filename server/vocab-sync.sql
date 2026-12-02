-- Additive migration for two-way Flashcard sync & 30-day study statistics.
-- Safe to run repeatedly on existing D1 databases.
CREATE TABLE IF NOT EXISTS vocab_cards (
  user_id INTEGER NOT NULL,
  card_key TEXT NOT NULL,
  front TEXT NOT NULL,
  back TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  from_lang TEXT NOT NULL DEFAULT '',
  to_lang TEXT NOT NULL DEFAULT '',
  srs_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  PRIMARY KEY (user_id, card_key)
);
CREATE INDEX IF NOT EXISTS vocab_cards_user_updated ON vocab_cards (user_id, updated_at);

CREATE TABLE IF NOT EXISTS vocab_stats (
  user_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  reviewed INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  new_learned INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX IF NOT EXISTS vocab_stats_user_updated ON vocab_stats (user_id, updated_at);

CREATE TABLE IF NOT EXISTS vocab_prefs (
  user_id INTEGER PRIMARY KEY,
  new_per_day INTEGER NOT NULL DEFAULT 20,
  reverse INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
