ALTER TABLE `tasks` ADD `wiki_mode` text DEFAULT 'environment' NOT NULL;--> statement-breakpoint
UPDATE `tasks` SET `wiki_mode` = 'task' WHERE `use_task_wiki` = 1;