-- Owner-run, rerunnable migration. Run before deploying the reason-code API.
-- Legacy support text is removable; financial audit metadata remains immutable.
CREATE TABLE IF NOT EXISTS admin_support_notes (
  audit_id INTEGER PRIMARY KEY REFERENCES admin_audit(id),
  content TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_support_notes_expiry ON admin_support_notes(expires_at);
CREATE TABLE IF NOT EXISTS admin_note_redactions (
  audit_id INTEGER PRIMARY KEY REFERENCES admin_audit(id),
  actor TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('expired','erasure_request')),
  at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS admin_note_redactions_apply AFTER INSERT ON admin_note_redactions
BEGIN DELETE FROM admin_support_notes WHERE audit_id = NEW.audit_id; END;
CREATE TRIGGER IF NOT EXISTS admin_note_redactions_no_update BEFORE UPDATE ON admin_note_redactions
BEGIN SELECT RAISE(ABORT, 'redaction metadata is append-only'); END;
CREATE TRIGGER IF NOT EXISTS admin_note_redactions_no_delete BEFORE DELETE ON admin_note_redactions
BEGIN SELECT RAISE(ABORT, 'redaction metadata is append-only'); END;
CREATE TRIGGER IF NOT EXISTS admin_support_notes_no_restore BEFORE INSERT ON admin_support_notes
WHEN EXISTS(SELECT 1 FROM admin_note_redactions WHERE audit_id = NEW.audit_id)
BEGIN SELECT RAISE(ABORT, 'support note was redacted'); END;

-- Already-expired text is never copied to the temporary support store.
INSERT OR IGNORE INTO admin_note_redactions(audit_id,actor,reason,at)
SELECT id,'migration','expired',CAST(strftime('%s','now') AS INTEGER)*1000 FROM admin_audit
WHERE reason NOT IN ('support_request','billing_correction','refund_requested','refund_completed','other','legacy_redacted')
  AND at + 2592000000 <= CAST(strftime('%s','now') AS INTEGER)*1000;
INSERT OR IGNORE INTO admin_support_notes(audit_id,content,expires_at)
SELECT id,reason,at + 2592000000 FROM admin_audit
WHERE reason NOT IN ('support_request','billing_correction','refund_requested','refund_completed','other','legacy_redacted')
  AND at + 2592000000 > CAST(strftime('%s','now') AS INTEGER)*1000
  AND NOT EXISTS(SELECT 1 FROM admin_note_redactions WHERE audit_id = admin_audit.id);

-- One-time controlled redaction, never replays the entitlement INSERT trigger.
DROP TRIGGER IF EXISTS admin_audit_no_update;
UPDATE admin_audit SET reason = 'legacy_redacted'
WHERE reason NOT IN ('support_request','billing_correction','refund_requested','refund_completed','other','legacy_redacted');
CREATE TRIGGER admin_audit_no_update BEFORE UPDATE ON admin_audit
BEGIN SELECT RAISE(ABORT, 'admin_audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS admin_audit_reason_code BEFORE INSERT ON admin_audit
WHEN NEW.reason NOT IN ('support_request','billing_correction','refund_requested','refund_completed','other','legacy_redacted')
BEGIN SELECT RAISE(ABORT, 'admin_audit requires a reason code'); END;
