CREATE VIEW v_environments AS
SELECT id AS environment_id, name, description, directories,
  datetime(created_at / 1000, 'unixepoch') AS created_at,
  datetime(updated_at / 1000, 'unixepoch') AS updated_at
FROM environments;--> statement-breakpoint

CREATE VIEW v_tasks AS
SELECT t.id AS task_id, t.name, t.status, t.priority,
  t.environment_id, e.name AS environment_name,
  t.description, t.progress_note, t.due_date,
  datetime(t.start_at / 1000, 'unixepoch') AS start_at,
  datetime(t.snoozed_until / 1000, 'unixepoch') AS snoozed_until, t.snooze_target,
  datetime(t.archived_at / 1000, 'unixepoch') AS archived_at,
  datetime(t.progress_updated_at / 1000, 'unixepoch') AS progress_updated_at,
  datetime(t.created_at / 1000, 'unixepoch') AS created_at,
  datetime(t.updated_at / 1000, 'unixepoch') AS updated_at
FROM tasks t LEFT JOIN environments e ON e.id = t.environment_id;--> statement-breakpoint

CREATE VIEW v_task_links AS
SELECT task_id, id AS link_id, url, label, description,
  pin_order IS NOT NULL AS pinned,
  datetime(created_at / 1000, 'unixepoch') AS created_at
FROM task_links;--> statement-breakpoint

CREATE VIEW v_task_checklist_items AS
SELECT task_id, id AS item_id, position, body, done,
  datetime(completed_at / 1000, 'unixepoch') AS completed_at
FROM task_checklist_items;--> statement-breakpoint

CREATE VIEW v_task_tags AS
SELECT tt.task_id, tt.tag_id, g.title AS tag, g.description AS tag_description, tt.origin
FROM task_tags tt JOIN tags g ON g.id = tt.tag_id;--> statement-breakpoint

CREATE VIEW v_threads AS
SELECT COALESCE(NULLIF(c.group_id, ''), c.id) AS thread_id,
  c.task_id, COALESCE(t.environment_id, c.environment_id) AS environment_id,
  c.title, c.agent, c.status,
  c.manages_task_id IS NOT NULL AS is_task_manager,
  (SELECT r.routine_id FROM routine_runs r WHERE r.chat_id = c.id LIMIT 1) AS routine_id,
  s.summary AS work_summary,
  datetime(c.archived_at / 1000, 'unixepoch') AS archived_at,
  datetime(c.created_at / 1000, 'unixepoch') AS created_at,
  datetime((SELECT MAX(b.updated_at) FROM chats b
            WHERE COALESCE(NULLIF(b.group_id, ''), b.id) = COALESCE(NULLIF(c.group_id, ''), c.id)) / 1000,
           'unixepoch') AS last_activity_at
FROM chats c
LEFT JOIN tasks t ON t.id = c.task_id
LEFT JOIN thread_work_summaries s ON s.chat_id = c.id
WHERE c.parent_id IS NULL;
