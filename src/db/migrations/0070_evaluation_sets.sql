CREATE TABLE evaluation_sets (
  id TEXT PRIMARY KEY NOT NULL,
  environment_id TEXT REFERENCES environments(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  judge_agent TEXT NOT NULL DEFAULT 'claude-code',
  judge_model TEXT NOT NULL DEFAULT 'haiku',
  default_repeat INTEGER NOT NULL DEFAULT 3 CHECK(default_repeat BETWEEN 1 AND 10),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX evaluation_sets_environment_idx ON evaluation_sets(environment_id);
--> statement-breakpoint
CREATE TABLE evaluation_set_cases (
  set_id TEXT NOT NULL REFERENCES evaluation_sets(id) ON DELETE CASCADE,
  case_id TEXT NOT NULL REFERENCES evaluation_cases(id) ON DELETE CASCADE,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (set_id, case_id)
);
--> statement-breakpoint
CREATE INDEX evaluation_set_cases_case_idx ON evaluation_set_cases(case_id);
--> statement-breakpoint
ALTER TABLE evaluation_runs ADD COLUMN judge_agent TEXT NOT NULL DEFAULT 'claude-code';
--> statement-breakpoint
ALTER TABLE evaluation_runs ADD COLUMN judge_model TEXT NOT NULL DEFAULT 'haiku';
