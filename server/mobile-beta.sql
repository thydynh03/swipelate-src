-- Translation counters for the mobile beta. Account data uses the existing Worker binding.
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
CREATE TABLE IF NOT EXISTS mobile_translation_usage (
  day TEXT NOT NULL,
  bucket TEXT NOT NULL,
  chars INTEGER NOT NULL,
  PRIMARY KEY (day, bucket)
);
