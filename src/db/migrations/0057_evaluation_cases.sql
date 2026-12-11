CREATE TABLE `evaluation_cases` (
  `id` text PRIMARY KEY NOT NULL,
  `environment_id` text REFERENCES `environments`(`id`) ON DELETE SET NULL,
  `name` text NOT NULL,
  `expected` text NOT NULL,
  `snapshot` text NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `evaluation_cases_environment_idx` ON `evaluation_cases` (`environment_id`);
