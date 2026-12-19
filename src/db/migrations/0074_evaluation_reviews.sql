CREATE TABLE evaluation_reviews (
  attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES evaluation_attempts(id) ON DELETE CASCADE,
  flagged INTEGER NOT NULL DEFAULT 0,
  reviewed INTEGER NOT NULL DEFAULT 0,
  passed INTEGER,
  comment TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
