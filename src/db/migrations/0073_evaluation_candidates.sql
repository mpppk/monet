ALTER TABLE evaluation_sets ADD COLUMN plan TEXT NOT NULL DEFAULT '{"candidates":[],"minRate":null,"concurrency":1}';
