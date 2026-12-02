-- Owner-run, additive, rerunnable; nickname changes and audit are atomic.
CREATE TABLE IF NOT EXISTS device_names (device_id TEXT PRIMARY KEY, nickname TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS device_names_audit (
 id INTEGER PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, actor TEXT NOT NULL,
 target TEXT NOT NULL, before_value TEXT NOT NULL, after_value TEXT NOT NULL,
 at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS device_names_no_update BEFORE UPDATE ON device_names_audit
BEGIN SELECT RAISE(ABORT,'device names audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS device_names_no_delete BEFORE DELETE ON device_names_audit
BEGIN SELECT RAISE(ABORT,'device names audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS device_names_apply AFTER INSERT ON device_names_audit
BEGIN
 INSERT INTO device_names VALUES(NEW.target,NEW.after_value,NEW.at)
 ON CONFLICT(device_id) DO UPDATE SET nickname=excluded.nickname,updated_at=excluded.updated_at;
END;
