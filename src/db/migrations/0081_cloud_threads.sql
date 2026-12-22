CREATE TABLE cloud_threads (
  id TEXT PRIMARY KEY NOT NULL,
  environment_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  canonical_id TEXT,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX cloud_threads_scope_idx ON cloud_threads(environment_id, task_id);
--> statement-breakpoint
CREATE UNIQUE INDEX cloud_threads_scope_session_idx ON cloud_threads(environment_id, COALESCE(task_id, ''), session_id);
--> statement-breakpoint
CREATE TABLE cloud_thread_sends (
  id TEXT PRIMARY KEY NOT NULL,
  thread_id TEXT NOT NULL REFERENCES cloud_threads(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending', 'submitted', 'failed', 'unknown')),
  reason TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX cloud_thread_sends_thread_idx ON cloud_thread_sends(thread_id, created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX cloud_thread_sends_pending_idx ON cloud_thread_sends(thread_id) WHERE status = 'pending';
