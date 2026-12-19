CREATE TABLE evaluators (
  id TEXT PRIMARY KEY NOT NULL,
  environment_id TEXT REFERENCES environments(id) ON DELETE SET NULL,
  version INTEGER NOT NULL,
  config TEXT NOT NULL
);
ALTER TABLE evaluation_attempts ADD COLUMN grades TEXT NOT NULL DEFAULT '[]';
