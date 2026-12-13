ALTER TABLE `recommendation_history` ADD `status` text DEFAULT 'succeeded' NOT NULL;--> statement-breakpoint
ALTER TABLE `recommendation_history` ADD `error` text;--> statement-breakpoint
ALTER TABLE `recommendation_history` ADD `raw_output` text;
