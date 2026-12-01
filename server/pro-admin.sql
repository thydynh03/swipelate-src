-- Additive migration; safe to run again. Never stores AI text or secrets.
CREATE TABLE IF NOT EXISTS admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('grant','extend','revoke','refund_note')),
  user_id INTEGER NOT NULL,
  payment_id INTEGER,
  reason TEXT NOT NULL CHECK(length(trim(reason)) > 0),
  days INTEGER NOT NULL DEFAULT 0,
  before_until INTEGER NOT NULL,
  after_until INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS admin_audit_apply AFTER INSERT ON admin_audit
WHEN NEW.action IN ('grant','extend','revoke') BEGIN
  UPDATE users SET pro_until = NEW.after_until,
    plan = CASE WHEN NEW.action = 'revoke' THEN 'free' ELSE 'pro' END
    WHERE id = NEW.user_id;
END;
CREATE TRIGGER IF NOT EXISTS admin_audit_no_update BEFORE UPDATE ON admin_audit
BEGIN SELECT RAISE(ABORT, 'admin_audit is append-only'); END;
CREATE TABLE IF NOT EXISTS ai_health (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  category TEXT NOT NULL CHECK(category IN ('ok','auth_failed','rate_limited','other')),
  at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS admin_audit_no_delete BEFORE DELETE ON admin_audit
BEGIN SELECT RAISE(ABORT, 'admin_audit is append-only'); END;
