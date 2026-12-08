CREATE TABLE `recommendation_feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`history_id` text,
	`action_id` text NOT NULL,
	`task_id` text,
	`chat_id` text,
	`action_title` text NOT NULL,
	`action_prompt` text NOT NULL,
	`action_reason` text,
	`comment` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`history_id`) REFERENCES `recommendation_history`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `recommendation_feedback_task_id_idx` ON `recommendation_feedback` (`task_id`);--> statement-breakpoint
CREATE INDEX `recommendation_feedback_chat_id_idx` ON `recommendation_feedback` (`chat_id`);--> statement-breakpoint
CREATE INDEX `recommendation_feedback_history_id_idx` ON `recommendation_feedback` (`history_id`);--> statement-breakpoint
CREATE INDEX `recommendation_feedback_created_at_idx` ON `recommendation_feedback` (`created_at`);