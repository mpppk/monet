CREATE TABLE `task_snooze_suggestions` (
	`task_id` text PRIMARY KEY NOT NULL,
	`dates` text DEFAULT '[]' NOT NULL,
	`basis` text NOT NULL,
	`generated_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
