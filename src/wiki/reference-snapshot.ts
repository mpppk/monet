import { createHash } from "node:crypto";
import { buildReferenceText, type ReferencePage } from "./reference.ts";

type ReferenceVersion = Pick<ReferencePage, "title" | "aliases" | "body">;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const versionHash = ({ title, aliases, body }: ReferenceVersion) =>
  hash(JSON.stringify([title, aliases, body]));

/** 会話には照合に使う情報だけを残し、本文は Wiki の版から復元する。 */
export type WikiReferenceSnapshot = {
  hash: string;
  questionExcerpt: boolean;
  pages: { id: string; hash: string; sourceLabel?: string }[];
};

export const wikiReferenceSnapshot = (
  reference: NonNullable<ReturnType<typeof buildReferenceText>>,
  questionExcerpt: boolean,
): WikiReferenceSnapshot => ({
  hash: hash(reference.text),
  questionExcerpt,
  pages: reference.pages.map(({ id, sourceLabel, ...version }) => ({
    id,
    hash: versionHash(version),
    ...(sourceLabel === undefined ? {} : { sourceLabel }),
  })),
});

export const restoreWikiReference = (
  snapshot: WikiReferenceSnapshot,
  question: string,
  versionsOf: (pageId: string) => readonly ReferenceVersion[],
): string[] | undefined => {
  const pages: ReferencePage[] = [];
  for (const page of snapshot.pages) {
    const version = versionsOf(page.id).find(
      (candidate) => versionHash(candidate) === page.hash,
    );
    if (version === undefined) return undefined;
    pages.push({ ...version, id: page.id, sourceLabel: page.sourceLabel });
  }
  // #1220 より前の会話は、出典の指示を含む参照資料のハッシュを保存している。
  for (const mode of ["system", "inline"] as const) {
    const reference = buildReferenceText(
      pages,
      snapshot.questionExcerpt ? question : undefined,
      mode,
    );
    if (reference && hash(reference.text) === snapshot.hash)
      return reference.excerpts;
  }
  return undefined;
};
