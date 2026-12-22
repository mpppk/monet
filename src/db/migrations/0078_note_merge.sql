ALTER TABLE wiki_pages ADD COLUMN merged_into_page_id text;
--> statement-breakpoint
ALTER TABLE wiki_page_versions ADD COLUMN merged_into_page_id text;
--> statement-breakpoint
CREATE INDEX wiki_pages_merged_into_idx ON wiki_pages(merged_into_page_id);
