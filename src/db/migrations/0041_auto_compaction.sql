ALTER TABLE `chats` ADD `auto_compact` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `chats` ADD `last_compacted_message_id` text;