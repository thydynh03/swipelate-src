-- Một dòng cho mỗi máy/trình duyệt mỗi ngày. Không lưu IP.
CREATE TABLE IF NOT EXISTS hits (
  day TEXT NOT NULL,       -- YYYY-MM-DD (UTC)
  kind TEXT NOT NULL,      -- 'app' | 'web'
  id TEXT NOT NULL,        -- mã ngẫu nhiên, không gắn với người dùng
  version TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (day, kind, id)
);
CREATE INDEX IF NOT EXISTS hits_kind_id ON hits (kind, id);

-- Giới hạn số mã mới mỗi địa chỉ mạng mỗi ngày. `sender` là mã băm của địa chỉ
-- trộn với muối ngẫu nhiên của ngày đó; cả hai bảng tự xoá dòng của ngày cũ.
CREATE TABLE IF NOT EXISTS senders (
  day TEXT NOT NULL,
  sender TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, sender)
);
CREATE TABLE IF NOT EXISTS salts (
  day TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);

-- Tài khoản Swipelate (đăng nhập bằng mã gửi qua email) và gói Pro cho Trau chuốt.
-- Không lưu mật khẩu, không lưu nội dung văn bản; chỉ đếm lượt và token.
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  plan TEXT NOT NULL DEFAULT 'free',     -- 'free' | 'pro' (pro khi pro_until còn hạn)
  pro_until INTEGER NOT NULL DEFAULT 0,  -- hết hạn Pro, mili giây Unix; 0 là chưa từng trả phí
  trial_left INTEGER NOT NULL DEFAULT 30,
  created_at INTEGER NOT NULL
);

-- Phiên đăng nhập: chỉ lưu SHA-256 của token, token gốc chỉ nằm trong app.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  device TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS account_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  target_language TEXT,
  excluded_apps TEXT
);

-- Mã đăng nhập 6 số, lưu dạng băm, hết hạn sau 10 phút, tối đa 5 lần nhập sai.
CREATE TABLE IF NOT EXISTS otps (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL
);

-- Lượt dùng Pro theo tháng (UTC).
CREATE TABLE IF NOT EXISTS usage (
  user_id INTEGER NOT NULL,
  month TEXT NOT NULL,                   -- YYYY-MM
  calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reserved_cost REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, month)
);

-- Lượt dùng theo ngày (UTC), cho trần 200 lượt/ngày (20 trong 3 ngày ân hạn).
-- Câu dài hơn 400 ký tự tính 2 lượt, ở cả bảng này và bảng usage. Tự xoá sau 7 ngày.
CREATE TABLE IF NOT EXISTS usage_daily (
  user_id INTEGER NOT NULL,
  day TEXT NOT NULL,                     -- YYYY-MM-DD
  calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

-- Đơn thanh toán. provider_ref là mã đơn gửi cho cổng thanh toán (PayOS orderCode).
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  provider_ref TEXT NOT NULL UNIQUE,
  plan TEXT NOT NULL,                    -- 'month' | 'year' | 'topup' (thêm 1.000 lượt cho tháng trả tiền)
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'VND',
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'paid'
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS payments_user ON payments (user_id);

-- Mã khuyến mãi: nhập trong app (Cài đặt → Tài khoản) để được Pro `days` ngày.
-- max_uses = 0 là không giới hạn tổng số lượt; expires_at = 0 là không hết hạn.
-- Thêm, sửa, khoá mã trong trang quản trị (website/stats.html).
CREATE TABLE IF NOT EXISTS promo_codes (
  code TEXT PRIMARY KEY,                 -- chữ thường
  days INTEGER NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  starts_at INTEGER NOT NULL DEFAULT 0,  -- mili giây Unix; 0 là dùng được ngay
  expires_at INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,     -- 0 là tạm khoá
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);
-- Mỗi tài khoản dùng một mã một lần.
CREATE TABLE IF NOT EXISTS redemptions (
  user_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, code)
);
INSERT OR IGNORE INTO promo_codes (code, days) VALUES ('swipelate2026', 3);

-- Công tắc chức năng trong trang quản trị: pro_only = 0 là miễn phí cho mọi người,
-- 1 là phải có Pro. polish: Trau chuốt qua máy chủ (máy chủ chặn); live: dịch thời
-- gian thực (app chặn, đọc từ GET /features).
CREATE TABLE IF NOT EXISTS features (
  name TEXT PRIMARY KEY,
  pro_only INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO features (name, pro_only) VALUES ('polish', 0), ('live', 0);

-- Trang quản trị (website/stats.html): đăng nhập bằng PIN (secret ADMIN_PIN), phiên lưu dạng băm.
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
-- Số lần nhập PIN sai theo địa chỉ mạng (và dòng '*' cho tổng cộng), để chặn dò PIN.
CREATE TABLE IF NOT EXISTS admin_failures (
  network TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  first_at INTEGER NOT NULL
);

-- Nhật ký Trau chuốt chỉ ghi tài khoản, thời gian và token; không ghi nội dung.
-- Các cột tone/lang/input/source/output cũ được ghi chuỗi rỗng để tương thích.
-- Chỉ có các lần đi qua máy chủ Swipelate (người tự gắn key không đi qua đây).
-- Dọn tối đa 100 dòng quá LOG_DAYS (mặc định 7) trên mỗi request, gồm nội dung cũ.
CREATE TABLE IF NOT EXISTS polish_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  tone TEXT NOT NULL,
  lang TEXT NOT NULL,
  input TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  output TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS polish_logs_at ON polish_logs (at);

-- Form liên hệ / báo lỗi trên web (website/contact.html), thay cho GitHub Issues.
-- `sender` là mã băm của mạng người gửi trộn với muối của ngày (như bảng senders), không lưu IP.
-- Tự xoá sau 180 ngày (KEEP_DAYS trong src/contact.js). Đã ghi trong privacy.html.
CREATE TABLE IF NOT EXISTS contact_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  topic TEXT NOT NULL,                   -- bug | question | billing | license | other
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  lang TEXT NOT NULL DEFAULT 'vi',
  sender TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new'     -- new | done
);
CREATE INDEX IF NOT EXISTS contact_messages_at ON contact_messages (at);

-- Ai đang dùng (chỉ trang quản trị đọc): địa chỉ IP, vị trí ước đoán và trình duyệt của
-- mỗi máy mỗi ngày. Tự xoá sau 30 ngày (index.js); công bố trong privacy.html.
-- Máy gỡ app (bộ cài Windows báo khi gỡ), lần gỡ gần nhất của mỗi mã máy.
CREATE TABLE IF NOT EXISTS uninstalls (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);

-- Máy của chủ app (đánh dấu trong trang quản trị): không tính vào thống kê.
CREATE TABLE IF NOT EXISTS owner_ids (
  id TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS visitors (
  name TEXT NOT NULL DEFAULT '',
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  at INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  isp TEXT NOT NULL DEFAULT '',
  ua TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (day, kind, id)
);
CREATE INDEX IF NOT EXISTS visitors_at ON visitors (at);

CREATE TABLE IF NOT EXISTS mobile_translation_usage (
  day TEXT NOT NULL,
  bucket TEXT NOT NULL,
  chars INTEGER NOT NULL,
  PRIMARY KEY(day, bucket)
);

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

-- Additive and rerunnable. Legacy orders retain their original duration.
CREATE TABLE IF NOT EXISTS plans (
 name TEXT PRIMARY KEY CHECK(name IN ('month','year','topup')),
 amount INTEGER NOT NULL CHECK(amount BETWEEN 1000 AND 100000000),
 months INTEGER NOT NULL CHECK(months BETWEEN 0 AND 36),
 CHECK((name='topup' AND months=0) OR (name!='topup' AND months>0))
);
INSERT OR IGNORE INTO plans VALUES ('month',39000,1),('year',390000,12),('topup',15000,0);
CREATE TABLE IF NOT EXISTS order_terms (
 payment_id INTEGER PRIMARY KEY, amount INTEGER NOT NULL, months INTEGER NOT NULL
);
INSERT OR IGNORE INTO order_terms SELECT id,amount,CASE plan WHEN 'year' THEN 12 WHEN 'topup' THEN 0 ELSE 1 END FROM payments;
CREATE TRIGGER IF NOT EXISTS order_terms_no_update BEFORE UPDATE ON order_terms
BEGIN SELECT RAISE(ABORT,'order terms are immutable'); END;
CREATE TRIGGER IF NOT EXISTS order_terms_no_delete BEFORE DELETE ON order_terms
BEGIN SELECT RAISE(ABORT,'order terms are immutable'); END;
CREATE TABLE IF NOT EXISTS extras_audit (
 id INTEGER PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, actor TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('price','sign_out')), target TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
 before_value TEXT NOT NULL, after_value TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS extras_audit_no_update BEFORE UPDATE ON extras_audit
BEGIN SELECT RAISE(ABORT,'extras audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS extras_audit_no_delete BEFORE DELETE ON extras_audit
BEGIN SELECT RAISE(ABORT,'extras audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS extras_price_apply AFTER INSERT ON extras_audit WHEN NEW.action='price'
BEGIN UPDATE plans SET amount=json_extract(NEW.after_value,'$.amount'), months=json_extract(NEW.after_value,'$.months') WHERE name=NEW.target; END;

CREATE TRIGGER IF NOT EXISTS extras_signout_apply AFTER INSERT ON extras_audit WHEN NEW.action='sign_out'
BEGIN DELETE FROM sessions WHERE user_id=CAST(NEW.target AS INTEGER); END;

CREATE TABLE IF NOT EXISTS expiry_reminders (
  user_id INTEGER NOT NULL,
  pro_until INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, pro_until)
);
CREATE INDEX IF NOT EXISTS users_pro_until ON users (pro_until);

CREATE TABLE IF NOT EXISTS trial_claims (
  canonical TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS trial_networks (
  day TEXT NOT NULL,
  network TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, network)
);

CREATE TABLE IF NOT EXISTS otp_daily (
  day TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);

-- Owner-run before deploying the top-up credit fix; safe to run repeatedly.
-- Existing paid orders retain their original UTC payment month.
CREATE TABLE IF NOT EXISTS topup_credits (
  payment_id INTEGER PRIMARY KEY REFERENCES payments(id),
  month TEXT
);

-- Device nicknames, per-device release channels and global stable rollout.
CREATE TABLE IF NOT EXISTS device_names (
  device_id TEXT PRIMARY KEY,
  nickname TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS device_names_audit (
  id INTEGER PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  actor TEXT NOT NULL,
  target TEXT NOT NULL,
  before_value TEXT NOT NULL,
  after_value TEXT NOT NULL,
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

CREATE TABLE IF NOT EXISTS device_release (
  device_id TEXT PRIMARY KEY,
  tag TEXT NOT NULL,
  note TEXT,
  locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0, 1)),
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS device_release_audit (
  id INTEGER PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('set','clear')),
  target TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  before_value TEXT NOT NULL,
  after_value TEXT NOT NULL,
  locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0, 1)),
  at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS device_release_audit_no_update BEFORE UPDATE ON device_release_audit
BEGIN SELECT RAISE(ABORT,'device release audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS device_release_audit_no_delete BEFORE DELETE ON device_release_audit
BEGIN SELECT RAISE(ABORT,'device release audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS device_release_apply AFTER INSERT ON device_release_audit WHEN NEW.action='set'
BEGIN
  INSERT INTO device_release(device_id,tag,note,locked,updated_at) VALUES(NEW.target,NEW.after_value,NEW.reason,NEW.locked,NEW.at)
  ON CONFLICT(device_id) DO UPDATE SET tag=excluded.tag,note=excluded.note,locked=excluded.locked,updated_at=excluded.updated_at;
END;
CREATE TRIGGER IF NOT EXISTS device_release_clear AFTER INSERT ON device_release_audit WHEN NEW.action='clear'
BEGIN DELETE FROM device_release WHERE device_id=NEW.target; END;

CREATE TABLE IF NOT EXISTS release_rollout (
  id INTEGER PRIMARY KEY CHECK(id=1),
  tag TEXT NOT NULL,
  request_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS release_rollout_audit (
  id INTEGER PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('promote','rollback')),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  before_value TEXT NOT NULL,
  after_value TEXT NOT NULL,
  github INTEGER NOT NULL CHECK(github IN (0,1)),
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS release_rollout_result (
  request_id TEXT PRIMARY KEY REFERENCES release_rollout_audit(request_id),
  status TEXT NOT NULL CHECK(status IN ('synced','manual','failed')),
  at INTEGER NOT NULL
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

-- Query and retention indexes.
CREATE INDEX IF NOT EXISTS usage_daily_day ON usage_daily (day);
CREATE INDEX IF NOT EXISTS users_created_at ON users (created_at);
CREATE INDEX IF NOT EXISTS payments_status_paid_at ON payments (status, paid_at);
CREATE INDEX IF NOT EXISTS visitors_kind_id_at ON visitors (kind, id, at);
CREATE INDEX IF NOT EXISTS redemptions_code_at ON redemptions (code, at);
CREATE INDEX IF NOT EXISTS sessions_last_seen ON sessions (last_seen);
CREATE INDEX IF NOT EXISTS admin_sessions_expires_at ON admin_sessions (expires_at);
CREATE INDEX IF NOT EXISTS otps_expires_at ON otps (expires_at);

-- Two-way Flashcard sync & 30-day study statistics.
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
-- Yêu cầu hoàn tiền của người dùng (gửi từ app desktop, báo email quản trị và hiện trong stats.html).
CREATE TABLE IF NOT EXISTS refund_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  payment_id INTEGER,
  order_ref TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  bank_name TEXT NOT NULL DEFAULT '',
  bank_account TEXT NOT NULL DEFAULT '',
  bank_holder TEXT NOT NULL DEFAULT '',
  qr_image TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected', 'completed')),
  admin_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS refund_requests_user ON refund_requests (user_id, created_at);
CREATE INDEX IF NOT EXISTS refund_requests_status ON refund_requests (status, created_at);
