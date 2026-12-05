CREATE TABLE IF NOT EXISTS account_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  target_language TEXT,
  excluded_apps TEXT
);
