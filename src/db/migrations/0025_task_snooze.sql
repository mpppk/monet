ALTER TABLE `tasks` ADD `snoozed_until` integer;--> statement-breakpoint
ALTER TABLE `tasks` ADD `snooze_target` text;--> statement-breakpoint
CREATE INDEX `tasks_snoozed_until_idx` ON `tasks` (`snoozed_until`);