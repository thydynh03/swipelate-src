-- Owner-run, additive, rerunnable. No remote execution during development.
CREATE TABLE IF NOT EXISTS release_rollout (
 id INTEGER PRIMARY KEY CHECK(id=1), tag TEXT NOT NULL, request_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS release_rollout_audit (
 id INTEGER PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, actor TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('promote','rollback')),
 reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
 before_value TEXT NOT NULL, after_value TEXT NOT NULL,
 github INTEGER NOT NULL CHECK(github IN (0,1)), at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS release_rollout_result (
 request_id TEXT PRIMARY KEY REFERENCES release_rollout_audit(request_id),
 status TEXT NOT NULL CHECK(status IN ('synced','manual','failed')), at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS release_rollout_audit_no_update BEFORE UPDATE ON release_rollout_audit
BEGIN SELECT RAISE(ABORT,'release rollout audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS release_rollout_audit_no_delete BEFORE DELETE ON release_rollout_audit
BEGIN SELECT RAISE(ABORT,'release rollout audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS release_rollout_result_no_update BEFORE UPDATE ON release_rollout_result
BEGIN SELECT RAISE(ABORT,'release rollout result is append-only'); END;
CREATE TRIGGER IF NOT EXISTS release_rollout_result_no_delete BEFORE DELETE ON release_rollout_result
BEGIN SELECT RAISE(ABORT,'release rollout result is append-only'); END;
CREATE TRIGGER IF NOT EXISTS release_rollout_serialize BEFORE INSERT ON release_rollout_audit
WHEN NOT EXISTS(SELECT 1 FROM release_rollout_audit WHERE request_id=NEW.request_id)
 AND EXISTS(SELECT 1 FROM release_rollout_audit a LEFT JOIN release_rollout_result r USING(request_id) WHERE r.request_id IS NULL)
BEGIN SELECT RAISE(ABORT,'rollout pending'); END;
CREATE TRIGGER IF NOT EXISTS release_rollout_apply AFTER INSERT ON release_rollout_audit
BEGIN
 INSERT INTO release_rollout(id,tag,request_id) VALUES(1,NEW.after_value,NEW.request_id)
 ON CONFLICT(id) DO UPDATE SET tag=excluded.tag,request_id=excluded.request_id;
END;
