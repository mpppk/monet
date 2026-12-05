CREATE TABLE `recommendation_history` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`task_id` text,
	`chat_id` text,
	`basis` text NOT NULL,
	`actions` text DEFAULT '[]' NOT NULL,
	`generated_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `recommendation_history_task_id_idx` ON `recommendation_history` (`task_id`);--> statement-breakpoint
CREATE INDEX `recommendation_history_chat_id_idx` ON `recommendation_history` (`chat_id`);--> statement-breakpoint
CREATE TABLE `recommendation_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`history_id` text NOT NULL,
	`action_id` text NOT NULL,
	`chat_id` text,
	`executed_at` integer NOT NULL,
	FOREIGN KEY (`history_id`) REFERENCES `recommendation_history`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `recommendation_runs_history_id_idx` ON `recommendation_runs` (`history_id`);