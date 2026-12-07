CREATE TABLE `thread_work_summaries` (
	`chat_id` text PRIMARY KEY NOT NULL,
	`summary` text NOT NULL,
	`message_count` integer NOT NULL,
	`history_hash` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade
);
