-- Owner-run, additive and rerunnable. Audit insertion applies the change atomically.
CREATE TABLE IF NOT EXISTS device_release (
 device_id TEXT PRIMARY KEY, tag TEXT NOT NULL, note TEXT, updated_at INTEGER NOT NULL,
 locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0,1))
);
CREATE TABLE IF NOT EXISTS device_release_audit (
 id INTEGER PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, actor TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('set','clear')), target TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
 before_value TEXT NOT NULL, after_value TEXT NOT NULL, at INTEGER NOT NULL,
 locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0,1))
);
CREATE TRIGGER IF NOT EXISTS device_release_audit_no_update BEFORE UPDATE ON device_release_audit
BEGIN SELECT RAISE(ABORT,'device release audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS device_release_audit_no_delete BEFORE DELETE ON device_release_audit
BEGIN SELECT RAISE(ABORT,'device release audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS device_release_apply AFTER INSERT ON device_release_audit WHEN NEW.action='set'
BEGIN
 INSERT INTO device_release(device_id,tag,note,updated_at,locked) VALUES(NEW.target,NEW.after_value,NEW.reason,NEW.at,NEW.locked)
 ON CONFLICT(device_id) DO UPDATE SET tag=excluded.tag,note=excluded.note,updated_at=excluded.updated_at,locked=excluded.locked;
END;
CREATE TRIGGER IF NOT EXISTS device_release_clear AFTER INSERT ON device_release_audit WHEN NEW.action='clear'
BEGIN DELETE FROM device_release WHERE device_id=NEW.target; END;
