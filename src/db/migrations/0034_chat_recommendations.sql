CREATE TABLE `chat_recommendations` (
	`chat_id` text PRIMARY KEY NOT NULL,
	`actions` text DEFAULT '[]' NOT NULL,
	`basis` text NOT NULL,
	`generated_at` integer NOT NULL,
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade
);
