-- One-time upgrade migration for pre-existing D1 databases that already created
-- `device_release` / `device_release_audit` before the `locked` column existed.
ALTER TABLE device_release ADD COLUMN locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0, 1));
ALTER TABLE device_release_audit ADD COLUMN locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0, 1));
DROP TRIGGER IF EXISTS device_release_apply;
CREATE TRIGGER device_release_apply AFTER INSERT ON device_release_audit WHEN NEW.action='set'
BEGIN
  INSERT INTO device_release(device_id,tag,note,updated_at,locked) VALUES(NEW.target,NEW.after_value,NEW.reason,NEW.at,NEW.locked)
  ON CONFLICT(device_id) DO UPDATE SET tag=excluded.tag,note=excluded.note,updated_at=excluded.updated_at,locked=excluded.locked;
END;
