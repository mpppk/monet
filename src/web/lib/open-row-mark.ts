import type { ChatGroup } from "./groups.ts";

export const SIDE_CHAT_THREAD_NOTE = "サイドチャットで開いています";
export const SIDE_CHAT_TASK_NOTE =
  "この中のスレッドをサイドチャットで開いています";

/**
 * サイドチャットの印を付けるスレッド（#1246）。フィルタに合うかどうかは問わない。
 * メインと同じスレッドの会話をサイドチャットで開いているときは、選択中のハイライトだけにする。
 */
export const sideChatGroupIds = (
  groups: readonly Pick<ChatGroup, "groupId" | "branches">[],
  sideChatIds: readonly string[],
  mainChatId: string | undefined,
): Set<string> => {
  const side = new Set(sideChatIds);
  return new Set(
    groups
      .filter(
        ({ branches }) =>
          branches.some((chat) => side.has(chat.id)) &&
          !branches.some((chat) => chat.id === mainChatId),
      )
      .map((group) => group.groupId),
  );
};

/**
 * 左ペインの行の説明（#1246）。サイドチャットで開いていることと、
 * ふだんの一覧には出ないのに表示している理由を 1 つにまとめる。どちらも無ければ undefined。
 */
export const openRowNote = ({
  side,
  exception,
}: {
  /** サイドチャットの印の説明（印を付けないときは undefined）。 */
  side?: string | undefined;
  /** 開いている間だけ表示している理由（フィルタの条件・アーカイブ）。 */
  exception?: "filter" | "archived" | undefined;
}): string | undefined => {
  const notes = [
    ...(side === undefined ? [] : [side]),
    ...(exception === undefined
      ? []
      : [
          exception === "filter"
            ? "フィルタの条件には合いませんが、開いている間だけ表示しています"
            : "アーカイブ済みですが、開いている間だけ表示しています",
        ]),
  ];
  return notes.length === 0 ? undefined : `${notes.join("。")}。`;
};
