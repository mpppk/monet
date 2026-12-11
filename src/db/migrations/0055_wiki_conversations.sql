DROP INDEX `chats_task_wiki_page_idx`;--> statement-breakpoint
CREATE INDEX `chats_task_wiki_page_idx` ON `chats` (`task_id`,`wiki_page_id`) WHERE "chats"."parent_id" IS NULL AND "chats"."wiki_page_id" IS NOT NULL;--> statement-breakpoint
