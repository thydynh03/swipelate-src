-- OWNER-RUN migration for existing databases only; never run automatically.
-- Production may already have this column. First inspect:
-- PRAGMA table_info(visitors);
-- If name exists, SKIP the ALTER below. Fresh schema.sql already includes it.
-- SQLite has no ADD COLUMN IF NOT EXISTS; rerunning ALTER is not safe.
ALTER TABLE visitors ADD COLUMN name TEXT NOT NULL DEFAULT '';
