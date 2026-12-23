ALTER TABLE evaluation_cases ADD COLUMN folder_archived INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE evaluation_sets ADD COLUMN folder_archived INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE evaluators ADD COLUMN folder_archived INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE evaluation_folders (
  environment_id TEXT PRIMARY KEY NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  directory TEXT NOT NULL,
  baseline TEXT NOT NULL DEFAULT '{}'
);
