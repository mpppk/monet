ALTER TABLE `wikis` ADD `scope` text DEFAULT 'wiki' NOT NULL;--> statement-breakpoint
ALTER TABLE `wikis` ADD `scope_task_id` text REFERENCES tasks(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `wikis` ADD `scope_group_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `wikis_scope_task_idx` ON `wikis` (`scope_task_id`) WHERE "wikis"."scope" = 'task' AND "wikis"."scope_task_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `wikis_scope_group_idx` ON `wikis` (`scope_group_id`) WHERE "wikis"."scope" = 'thread' AND "wikis"."scope_group_id" IS NOT NULL;