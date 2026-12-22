ALTER TABLE wiki_pages ADD COLUMN sections text NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE wiki_page_versions ADD COLUMN sections text NOT NULL DEFAULT '[]';
