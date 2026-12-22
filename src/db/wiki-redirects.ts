import { and, eq, isNotNull } from "drizzle-orm";
import { noteHeadings } from "../wiki/sections.ts";
import type { Db } from "./index.ts";
import { type WikiPageRow, wikiPages } from "./schema.ts";

type Reader = Pick<Db, "select">;
export type ResolvedWikiPage = WikiPageRow & {
  redirectedPageIds?: string[];
  redirectedSections?: {
    pageId: string;
    anchor: string;
    targetAnchor: string;
  }[];
};

export const rawPage = (db: Reader, id: string) =>
  db.select().from(wikiPages).where(eq(wikiPages.id, id)).get();

/** 転送は同じWiki内だけ。壊れた転送や循環を解決済みと扱わない。 */
export const resolvePage = (
  db: Reader,
  id: string,
): WikiPageRow | undefined => {
  let page = rawPage(db, id);
  const wikiId = page?.wikiId;
  const seen = new Set<string>();
  while (page !== undefined && page.wikiId === wikiId) {
    if (seen.has(page.id)) return undefined;
    seen.add(page.id);
    if (page.mergedIntoPageId === null) return page;
    page = rawPage(db, page.mergedIntoPageId);
  }
  return undefined;
};

export const activeNoteIds = (db: Reader, id: string) => {
  const target = resolvePage(db, id);
  if (target === undefined) return [id];
  const rows = db
    .select({ id: wikiPages.id, into: wikiPages.mergedIntoPageId })
    .from(wikiPages)
    .where(
      and(
        eq(wikiPages.wikiId, target.wikiId),
        isNotNull(wikiPages.mergedIntoPageId),
      ),
    )
    .all();
  const ids = new Set([target.id]);
  // Reverse traversal, including transitive redirects, in the same wiki.
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (row.into !== null && ids.has(row.into) && !ids.has(row.id)) {
        ids.add(row.id);
        changed = true;
      }
    }
  }
  return [...ids];
};

export const withRedirects = (
  db: Reader,
  row: WikiPageRow,
): ResolvedWikiPage => {
  const ids = activeNoteIds(db, row.id).filter((id) => id !== row.id);
  if (!ids.length) return row;
  const target = noteHeadings(row.body, row.id, row.sections);
  const redirectedSections = ids.flatMap((pageId) => {
    const source = rawPage(db, pageId);
    if (!source) return [];
    return noteHeadings(source.body, source.id, source.sections).flatMap(
      (h) => {
        const candidates = target.filter(
          (t) =>
            t.signature === h.signature &&
            t.level === h.level &&
            (t.title === h.title || t.aliases.includes(h.anchor)),
        );
        return candidates.length === 1 && candidates[0]
          ? [{ pageId, anchor: h.anchor, targetAnchor: candidates[0].anchor }]
          : [];
      },
    );
  });
  return { ...row, redirectedPageIds: ids, redirectedSections };
};
