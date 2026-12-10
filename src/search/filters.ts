import type { TaskStatus } from "../db/schema.ts";

export const SEARCH_KINDS = ["task", "note", "thread"] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export type SearchFilters = {
  kinds?: readonly SearchKind[] | undefined;
  statuses?: readonly TaskStatus[] | undefined;
  includeUnassigned?: boolean | undefined;
  includeArchived?: boolean | undefined;
};
