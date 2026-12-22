import type { Heading, Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";

export type SectionState = {
  id: string;
  anchor: string;
  title: string;
  level: number;
  fixed: boolean;
  aliases: string[];
  retired?: boolean;
};
export type NoteHeading = SectionState & {
  start: number;
  end: number;
  signature: string;
  rawTitle: string;
};
export type SectionLink = { pageId?: string; anchor: string };

const walk = (node: Nodes, visit: (node: Nodes) => void) => {
  visit(node);
  if ("children" in node) for (const child of node.children) walk(child, visit);
};
const plain = (node: Nodes): string => {
  if ("value" in node && typeof node.value === "string") return node.value;
  if ("alt" in node && typeof node.alt === "string") return node.alt;
  return "children" in node ? node.children.map(plain).join("") : "";
};
const norm = (s: string) => s.normalize("NFKC").toLowerCase().trim();
const fixedPattern = /\s+\{#([\p{L}\p{N}_.:-]+)\}\s*$/u;
export const sectionSlug = (title: string): string =>
  norm(title)
    .replace(/[^\p{L}\p{N}\p{M}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "") || "section";
export const decodeSection = (anchor: string): string | undefined => {
  try {
    return norm(decodeURIComponent(anchor));
  } catch {
    return undefined;
  }
};
export const sectionLinkOf = (href: string): SectionLink | undefined => {
  const m = /^(?:wiki:([^#]+))?#(.+)$/.exec(href);
  if (!m?.[2]) return undefined;
  const anchor = decodeSection(m[2]);
  return anchor === undefined
    ? undefined
    : { ...(m[1] === undefined ? {} : { pageId: m[1] }), anchor };
};
export const wikiSectionHref = (pageId: string, anchor: string) =>
  `wiki:${pageId}#${encodeURIComponent(anchor)}`;

const headingsOf = (body: string, pageId: string): NoteHeading[] => {
  const headings: Heading[] = [];
  walk(fromMarkdown(body), (node) => {
    if (node.type === "heading") headings.push(node);
  });
  const rows = headings.flatMap((node, i) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return [];
    const rawTitle = plain(node).trim();
    const fixed = fixedPattern.exec(rawTitle);
    const title = rawTitle.replace(fixedPattern, "").trim();
    const anchor =
      fixed?.[1] === undefined ? sectionSlug(title) : norm(fixed[1]);
    return [
      {
        id: `${pageId}:${i}:${anchor}`,
        anchor,
        title,
        level: node.depth,
        fixed: fixed !== null,
        aliases: [],
        start,
        end,
        signature: body
          .slice(end, headings[i + 1]?.position?.start.offset ?? body.length)
          .trim(),
        rawTitle,
      },
    ];
  });
  const totals = new Map<string, number>();
  for (const h of rows) totals.set(h.anchor, (totals.get(h.anchor) ?? 0) + 1);
  const seen = new Map<string, number>();
  const used = new Set(
    rows.filter((h) => totals.get(h.anchor) === 1).map((h) => h.anchor),
  );
  for (const h of rows) {
    if ((totals.get(h.anchor) ?? 0) < 2) continue;
    const base = h.anchor;
    let n = seen.get(base) ?? 0;
    do {
      n++;
      h.anchor = `${base}-${n}`;
    } while (used.has(h.anchor));
    seen.set(base, n);
    used.add(h.anchor);
  }
  return rows;
};
export const noteHeadings = (
  body: string,
  pageId: string,
  saved: readonly SectionState[] = [],
): NoteHeading[] => {
  const rows = headingsOf(body, pageId);
  // 保存済み index は同じ本文の見出し順と内容に対応する。古い版や未移行の本文は再解析。
  const active = saved.filter((h) => !h.retired);
  return rows.map((h, i) => {
    const old = active[i];
    return old &&
      old.title === h.title &&
      old.level === h.level &&
      old.fixed === h.fixed
      ? { ...h, ...old }
      : h;
  });
};
export const resolveSection = (
  rows: readonly SectionState[],
  anchor: string,
): SectionState | undefined => {
  const a = decodeSection(anchor);
  if (a === undefined) return undefined;
  const active = rows.filter((h) => !h.retired);
  const direct = active.filter(
    (h) => norm(h.anchor) === a || norm(h.anchor) === sectionSlug(a),
  );
  if (direct.length === 1) return direct[0];
  if (direct.length > 1) return undefined;
  const alias = active.filter((h) => h.aliases.includes(a));
  return alias.length === 1 ? alias[0] : undefined;
};
const stateOf = (h: NoteHeading): SectionState => ({
  id: h.id,
  anchor: h.anchor,
  title: h.title,
  level: h.level,
  fixed: h.fixed,
  aliases: h.aliases,
});
export const sectionStates = (body: string, pageId: string): SectionState[] =>
  headingsOf(body, pageId).map(stateOf);

/** 一意の同一見出しまたは一意の本文一致だけを照合。曖昧な入替えは新しいIDとする。 */
export const reconcileSections = (
  pageId: string,
  oldBody: string,
  oldStates: readonly SectionState[],
  body: string,
) => {
  const old = noteHeadings(oldBody, pageId, oldStates),
    next = headingsOf(body, pageId);
  const matches = new Map<number, number>(),
    used = new Set<number>();
  const match = (test: (a: NoteHeading, b: NoteHeading) => boolean) => {
    next.forEach((n, i) => {
      if (matches.has(i)) return;
      const candidates = old.flatMap((o, j) =>
        !used.has(j) && test(o, n) ? [j] : [],
      );
      const j = candidates[0];
      if (
        candidates.length === 1 &&
        j !== undefined &&
        next.filter(
          (b, k) => !matches.has(k) && old[j] !== undefined && test(old[j], b),
        ).length === 1
      ) {
        matches.set(i, j);
        used.add(j);
      }
    });
  };
  match((a, b) => a.fixed && b.fixed && a.anchor === b.anchor);
  match(
    (a, b) =>
      a.title === b.title && a.level === b.level && a.signature === b.signature,
  );
  match((a, b) => a.title === b.title && a.level === b.level);
  // 明確な一個の rename: 同じ順序で他は一致、本文不変、見出しレベル不変。
  const newMiss = next.flatMap((_, i) => (matches.has(i) ? [] : [i])),
    oldMiss = old.flatMap((_, i) => (used.has(i) ? [] : [i]));
  const i = newMiss[0],
    j = oldMiss[0];
  if (
    newMiss.length === 1 &&
    oldMiss.length === 1 &&
    i !== undefined &&
    j === i &&
    old[j]?.signature === next[i]?.signature &&
    old[j]?.level === next[i]?.level &&
    [...matches].every(([n, o]) => n === o)
  )
    matches.set(i, j);
  const occupied = new Set<string>();
  const previousAnchors = new Map(
    [...oldStates, ...old].flatMap((h) =>
      [h.anchor, ...h.aliases].map((a) => [a, h.id] as const),
    ),
  );
  const retired = new Set(previousAnchors.keys());
  const result = next.map((h, i) => {
    const matched = matches.get(i);
    const prior = matched === undefined ? undefined : old[matched];
    let anchor = h.anchor;
    if (
      prior &&
      prior.title === h.title &&
      prior.fixed === h.fixed &&
      (!h.fixed || prior.anchor === h.anchor)
    )
      anchor = prior.anchor;
    // 新しい同名見出しを、消えた見出しへのリンクに誤って結び付けない。
    if (
      previousAnchors.has(anchor) &&
      previousAnchors.get(anchor) !== prior?.id
    ) {
      let n = 2;
      while (retired.has(`${anchor}-${n}`) || occupied.has(`${anchor}-${n}`))
        n++;
      anchor = `${anchor}-${n}`;
    }
    if (occupied.has(anchor)) {
      let n = 2;
      while (occupied.has(`${anchor}-${n}`) || retired.has(`${anchor}-${n}`))
        n++;
      anchor = `${anchor}-${n}`;
    }
    occupied.add(anchor);
    return {
      ...stateOf(h),
      id: prior?.id ?? crypto.randomUUID(),
      anchor,
      aliases: prior
        ? [
            ...new Set([
              ...prior.aliases,
              ...(prior.anchor !== anchor ? [prior.anchor] : []),
            ]),
          ]
        : [],
    };
  });
  const matchedIds = new Set(result.map((h) => h.id));
  const tombstones = [
    ...oldStates.filter((h) => h.retired),
    ...old
      .filter((h) => !matchedIds.has(h.id))
      .map((h) => ({ ...stateOf(h), retired: true })),
  ];
  return {
    sections: [...result, ...tombstones],
    renames: result.flatMap((n) => {
      const p = old.find((o) => o.id === n.id);
      return p && (p.anchor !== n.anchor || p.title !== n.title)
        ? [{ old: p, next: n }]
        : [];
    }),
  };
};

/** Markdown の直接リンクだけを構文木から取得。子要素末尾でラベルと宛先を分ける。 */
export const markdownLinks = (body: string) => {
  const found: {
    url: string;
    start: number;
    end: number;
    label: string;
    rawLabel: string;
    tail: string;
  }[] = [];
  walk(fromMarkdown(body), (node) => {
    if (node.type !== "link") return;
    const start = node.position?.start.offset,
      end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    const labelEnd = node.children.at(-1)?.position?.end.offset ?? start + 1;
    const rawLabel = body.slice(start + 1, labelEnd);
    const tail = /^\]\(\s*(<[^>]+>|[^\s)]+)([\s\S]*)\)$/.exec(
      body.slice(labelEnd, end),
    );
    if (tail)
      found.push({
        url: node.url,
        start,
        end,
        label: plain(node),
        rawLabel,
        tail: tail[2] ?? "",
      });
  });
  return found;
};

export type LocatedSectionLink = {
  pageId?: string;
  anchor: string;
  start: number;
  end: number;
  raw: string;
  label: string;
  rawLabel: string;
  tail: string;
};
export const sectionLinks = (body: string): LocatedSectionLink[] =>
  markdownLinks(body).flatMap((link) => {
    const dest = sectionLinkOf(link.url);
    return dest
      ? [{ ...link, ...dest, raw: body.slice(link.start, link.end) }]
      : [];
  });
export const rewriteSectionLinks = (
  body: string,
  sourceId: string,
  targetId: string,
  renames: ReturnType<typeof reconcileSections>["renames"],
): string => {
  let result = body;
  for (const l of sectionLinks(body).toReversed()) {
    if ((l.pageId ?? sourceId) !== targetId) continue;
    const rename = renames.find(
      (r) => r.old.anchor === l.anchor || r.old.aliases.includes(l.anchor),
    );
    if (!rename) continue;
    // 独自の書式やラベルは維持し、通常の見出し名だけを追従させる。
    const label =
      l.rawLabel === rename.old.title
        ? rename.next.title.replace(/([\\[\]])/g, "\\$1")
        : l.rawLabel;
    const target =
      l.pageId === undefined
        ? `#${encodeURIComponent(rename.next.anchor)}`
        : wikiSectionHref(l.pageId, rename.next.anchor);
    result =
      result.slice(0, l.start) +
      `[${label}](${target}${l.tail})` +
      result.slice(l.end);
  }
  return result;
};
export const displaySectionMarkdown = (
  body: string,
  pageId: string,
): string => {
  let result = body;
  for (const h of headingsOf(body, pageId).toReversed()) {
    if (!h.fixed) continue;
    const text = result.slice(h.start, h.end);
    const updated = text.replace(
      /\s+\{#[\p{L}\p{N}_.:-]+\}(?=\s*(?:#+\s*)?(?:\n|$))/u,
      "",
    );
    result = result.slice(0, h.start) + updated + result.slice(h.end);
  }
  return result;
};

/** 見出し行のみを安全に編集する。本文・他の見出しは変えない。 */
export const renameSectionHeading = (
  body: string,
  heading: NoteHeading,
  title: string,
) => {
  const cleaned = title
    .trim()
    .replace(/[\r\n]+/g, " ")
    .replace(/([\\[\]\x60*_#<>])/g, "\\$1");
  if (!cleaned) return body;
  const fixed = fixedPattern.exec(heading.rawTitle)?.[1];
  return (
    body.slice(0, heading.start) +
    "#".repeat(heading.level) +
    " " +
    cleaned +
    (fixed === undefined ? "" : " {#" + fixed + "}") +
    body.slice(heading.end)
  );
};
