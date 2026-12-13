ALTER TABLE `routines` ADD `continue_thread` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `routine_runs` ADD `chat_id` text;
--> statement-breakpoint
UPDATE `routine_runs` SET `chat_id` = `id`;
--> statement-breakpoint
CREATE INDEX `routine_runs_chat_idx` ON `routine_runs` (`chat_id`);
