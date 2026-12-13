CREATE TABLE `thread_requests` (
  `id` text PRIMARY KEY NOT NULL,
  `request` text NOT NULL,
  `expires_at` integer NOT NULL,
  `result` text
);
