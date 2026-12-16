ALTER TABLE `routines` ADD `target_chat_id` text;
--> statement-breakpoint
ALTER TABLE `routines` ADD `mode` text NOT NULL DEFAULT 'normal';
--> statement-breakpoint
ALTER TABLE `routines` ADD `interval_minutes` integer;
--> statement-breakpoint
ALTER TABLE `routines` ADD `max_runs` integer;
--> statement-breakpoint
ALTER TABLE `routines` ADD `expires_at` integer;
--> statement-breakpoint
ALTER TABLE `routines` ADD `run_count` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE INDEX `routines_target_chat_idx` ON `routines` (`target_chat_id`);
--> statement-breakpoint
DROP VIEW IF EXISTS `v_threads`;
--> statement-breakpoint
CREATE VIEW v_threads AS
SELECT COALESCE(NULLIF(c.group_id, ''), c.id) AS thread_id,
  c.task_id, COALESCE(t.environment_id, c.environment_id) AS environment_id,
  c.title, c.agent, c.status,
  c.manages_task_id IS NOT NULL AS is_task_manager,
  (SELECT r.routine_id FROM routine_runs r JOIN routines rt ON rt.id = r.routine_id WHERE r.chat_id = c.id AND (rt.target_chat_id IS NULL OR rt.target_chat_id != c.id) LIMIT 1) AS routine_id,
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
