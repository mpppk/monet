CREATE TABLE cos_delegations (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  environment_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  proposal TEXT NOT NULL,
  task_id TEXT,
  thread_id TEXT,
  chat_id TEXT,
  queued INTEGER,
  error TEXT,
  dismissed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(source_id, question_id, proposal)
);
