CREATE TABLE `evaluation_runs` (
  `id` text PRIMARY KEY NOT NULL,
  `case_id` text NOT NULL REFERENCES `evaluation_cases`(`id`) ON DELETE CASCADE,
  `git_commit` text,
  `expected` text NOT NULL,
  `requested` integer NOT NULL,
  `attempts` text NOT NULL,
  `status` text NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `evaluation_runs_case_idx` ON `evaluation_runs` (`case_id`, `created_at`);
--> statement-breakpoint
CREATE UNIQUE INDEX `evaluation_runs_one_active_idx` ON `evaluation_runs` (`case_id`) WHERE `status` = 'running';
