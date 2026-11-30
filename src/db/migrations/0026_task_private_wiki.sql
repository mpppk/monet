ALTER TABLE `tasks` ADD `task_wiki_id` text REFERENCES wikis(id);--> statement-breakpoint
ALTER TABLE `tasks` ADD `use_task_wiki` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `wikis` ADD `task_private` integer DEFAULT false NOT NULL;