DROP VIEW IF EXISTS v_tasks;--> statement-breakpoint

CREATE VIEW v_tasks AS
SELECT t.id AS task_id, t.name, t.status, t.priority,
  t.environment_id, e.name AS environment_name,
  t.description, t.progress_note, t.due_date,
  datetime(t.start_at / 1000, 'unixepoch') AS start_at,
  datetime(t.snoozed_until / 1000, 'unixepoch') AS snoozed_until, t.snooze_target,
  datetime(t.archived_at / 1000, 'unixepoch') AS archived_at,
  datetime(t.progress_updated_at / 1000, 'unixepoch') AS progress_updated_at,
  json_extract(t.field_edits, '$.status.chat_id') AS status_chat_id,
  json_extract(t.field_edits, '$.status.thread_id') AS status_thread_id,
  json_extract(t.field_edits, '$.progress_note.chat_id') AS progress_note_chat_id,
  json_extract(t.field_edits, '$.progress_note.thread_id') AS progress_note_thread_id,
  datetime(t.created_at / 1000, 'unixepoch') AS created_at,
  datetime(t.updated_at / 1000, 'unixepoch') AS updated_at
FROM tasks t LEFT JOIN environments e ON e.id = t.environment_id;
