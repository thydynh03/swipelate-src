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
