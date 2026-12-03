CREATE TABLE `usage_records` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`kind` text NOT NULL,
	`agent` text DEFAULT 'claude-code' NOT NULL,
	`task_id` text,
	`chat_id` text,
	`models` text NOT NULL,
	`session_id` text,
	`assistant_uuid` text,
	`totals` text
);
--> statement-breakpoint
CREATE INDEX `usage_records_created_at_idx` ON `usage_records` (`created_at`);--> statement-breakpoint
CREATE INDEX `usage_records_session_idx` ON `usage_records` (`session_id`);