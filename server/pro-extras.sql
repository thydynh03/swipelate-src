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
INSERT OR IGNORE INTO trial_claims (canonical, created_at)
SELECT
  replace(
    CASE
      WHEN instr(substr(lower(email), 1, instr(email, '@') - 1), '+') > 0
      THEN substr(lower(email), 1, instr(substr(lower(email), 1, instr(email, '@') - 1), '+') - 1)
      ELSE substr(lower(email), 1, instr(email, '@') - 1)
    END,
    '.',
    ''
  ) || '@gmail.com',
  created_at
FROM users
WHERE (lower(email) LIKE '%@gmail.com' OR lower(email) LIKE '%@googlemail.com')
  AND length(replace(
    CASE
      WHEN instr(substr(lower(email), 1, instr(email, '@') - 1), '+') > 0
      THEN substr(lower(email), 1, instr(substr(lower(email), 1, instr(email, '@') - 1), '+') - 1)
      ELSE substr(lower(email), 1, instr(email, '@') - 1)
    END,
    '.',
    ''
  )) > 0;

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
