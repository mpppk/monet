CREATE TABLE `routine_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`routine_id` text NOT NULL,
	`scheduled_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`manual` integer NOT NULL,
	`status` text NOT NULL,
	`detail` text,
	`owner_pid` integer,
	`settings` text NOT NULL,
	FOREIGN KEY (`routine_id`) REFERENCES `routines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `routine_runs_routine_idx` ON `routine_runs` (`routine_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `routine_runs_scheduled_idx` ON `routine_runs` (`routine_id`,`scheduled_at`) WHERE "routine_runs"."manual" = 0;--> statement-breakpoint
CREATE UNIQUE INDEX `routine_runs_active_idx` ON `routine_runs` (`routine_id`) WHERE "routine_runs"."status" = 'running';--> statement-breakpoint
CREATE TABLE `routines` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`prompt` text NOT NULL,
	`frequency` text NOT NULL,
	`local_start` text NOT NULL,
	`time_zone` text NOT NULL,
	`environment_id` text,
	`model` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`next_run_at` integer,
	FOREIGN KEY (`environment_id`) REFERENCES `environments`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `routines_next_run_idx` ON `routines` (`next_run_at`);