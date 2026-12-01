-- Owner-run before deploying the top-up credit fix; safe to run repeatedly.
-- Existing dated paid orders retain their original UTC payment month.
-- Paid top-ups with paid_at=NULL were deferred before this table existed;
-- quota() recovers them and claims them in the next active Pro month.
CREATE TABLE IF NOT EXISTS topup_credits (
  payment_id INTEGER PRIMARY KEY REFERENCES payments(id),
  month TEXT
);
