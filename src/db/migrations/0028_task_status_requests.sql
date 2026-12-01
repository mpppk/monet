CREATE TABLE `task_status_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`from_status` text NOT NULL,
	`to_status` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`chat_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`resolved_at` integer,
	`dismissed_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_status_requests_task_id_idx` ON `task_status_requests` (`task_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_status_requests_active_task_idx` ON `task_status_requests` (`task_id`) WHERE "task_status_requests"."state" in ('queued', 'sent');