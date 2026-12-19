CREATE TABLE case_proposals (
  answer_id TEXT PRIMARY KEY NOT NULL,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  environment_id TEXT REFERENCES environments(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  correction_id TEXT NOT NULL,
  suggestion TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  case_id TEXT REFERENCES evaluation_cases(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX case_proposals_environment_idx ON case_proposals(environment_id, created_at);
CREATE INDEX case_proposals_chat_idx ON case_proposals(chat_id);

-- 環境の削除でセットが環境未設定に移ったとき、収集の許可を引き継がない。
CREATE TRIGGER reset_collection_on_environment_change
AFTER UPDATE OF environment_id ON evaluation_sets
WHEN OLD.environment_id IS NOT NEW.environment_id
BEGIN
  UPDATE evaluation_sets SET plan = json_remove(plan, '$.collection') WHERE id = NEW.id;
END;
