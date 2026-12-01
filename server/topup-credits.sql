-- Owner-run before deploying the top-up credit fix; safe to run repeatedly.
-- Existing paid orders retain their original UTC payment month.
CREATE TABLE IF NOT EXISTS topup_credits (
  payment_id INTEGER PRIMARY KEY REFERENCES payments(id),
  month TEXT
);
