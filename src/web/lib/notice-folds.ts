/** この件数の通常のメッセージ（利用者の発言と AI の回答）より前の自動通知を折りたたむ。 */
const RECENT_MESSAGES = 2;

/**
 * 会話に表示する項目。
 * - notice: 自動通知（タスクイベントと、スレッドへの記録）
 * - message: 通常の利用者・AI のメッセージ
 * - other: 数えないが、続きの通知を区切るもの（承認・質問、分岐の要約や境目など）
 */
export type ShownItem = {
  id: string;
  kind: "notice" | "message" | "other";
};

/** 折りたたむ自動通知のまとまりの中の 1 件。 */
export type NoticeFold = {
  /** まとまりの識別子（最初の通知の ID）。続きの通知が増えても変わらない。 */
  key: string;
  /** まとまりの件数。 */
  count: number;
};

/**
 * 初めは折りたたむ自動通知を、続いているものごとにまとめる。items は表示する順に並べる。
 * 新しいほうから 2 件目の通常のメッセージより前だけが対象で、2 件に満たなければ何も折りたたまない。
 */
export const foldNotices = (
  items: readonly ShownItem[],
): Map<string, NoticeFold> => {
  const folds = new Map<string, NoticeFold>();
  const recent = items
    .flatMap(({ kind }, index) => (kind === "message" ? [index] : []))
    .at(-RECENT_MESSAGES);
  if (recent === undefined) return folds;
  let fold: NoticeFold | undefined;
  for (const { id, kind } of items.slice(0, recent)) {
    if (kind !== "notice") {
      fold = undefined;
      continue;
    }
    fold ??= { key: id, count: 0 };
    fold.count++;
    folds.set(id, fold);
  }
  return folds;
};
