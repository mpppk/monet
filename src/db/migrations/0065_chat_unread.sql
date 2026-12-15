ALTER TABLE chats ADD COLUMN unread_token TEXT;
--> statement-breakpoint
CREATE TRIGGER chats_mark_answer_unread AFTER UPDATE OF status ON chats
WHEN OLD.status IN ('running', 'awaiting_approval') AND NEW.status IN ('idle', 'error')
BEGIN
  UPDATE chats SET unread_token = lower(hex(randomblob(16))) WHERE id = NEW.id;
END;
