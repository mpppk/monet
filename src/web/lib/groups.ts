import { isCos } from "../../chat/cos.ts";
import type { ChatDto } from "../../router.ts";

/** サイドバーに 1 行で出すスレッド（会話のまとまり、#76）。 */
export type ChatGroup = {
  groupId: string;
  /** スレッドを開いたときに表示する会話（最後に開いた会話。無ければ元の会話）。 */
  primary: ChatDto;
  /** 会話（作った順）。 */
  branches: ChatDto[];
  /** 会話のどれかが生成中・承認待ち・エラーなら、その状態。 */
  status: ChatDto["status"];
};

/**
 * まだ何も送っていないスレッド（＋で作ったまま）。タイトルは最初の送信で付くので、
 * 名前もセッションもない元の会話を空とみなす。
 */
export const isBlankChat = (chat: ChatDto): boolean =>
  chat.title === "" &&
  !chat.hasSession &&
  chat.parentId === null &&
  chat.status === "idle";

/** 廃止した以前のタスク管理スレッド（#391）か。通常のスレッドの一覧・候補には出さず、タスクの概要から開く。 */
export const isTaskManagerChat = (chat: ChatDto): boolean =>
  chat.managesTaskId !== null;

/**
 * 一覧に出すスレッド。空のスレッドは、開いているときだけ出す。
 * タスク管理スレッドは開いていても出さない（#391）。
 */
export const listedChats = (
  chats: readonly ChatDto[],
  openId: string | undefined,
): ChatDto[] =>
  chats.filter(
    (chat) =>
      !isCos(chat) &&
      !isTaskManagerChat(chat) &&
      (!isBlankChat(chat) || chat.id === openId),
  );

const STATUS_PRIORITY: ChatDto["status"][] = [
  "awaiting_approval",
  "running",
  "error",
  "idle",
];

const time = (value: Date | string | null): number =>
  value === null ? 0 : new Date(value).getTime();

/**
 * 会話をスレッドごとにまとめる。並びは、スレッドの中でいちばん新しく更新された会話の順
 * （chats.list は更新日時の新しい順なので、最初に出てきた順）。
 */
export const groupChats = (chats: readonly ChatDto[]): ChatGroup[] => {
  const groups = new Map<string, ChatDto[]>();
  for (const chat of chats) {
    const key = chat.groupId === "" ? chat.id : chat.groupId;
    groups.set(key, [...(groups.get(key) ?? []), chat]);
  }
  return [...groups.entries()].map(([groupId, members]) => {
    const branches = [...members].sort(
      (a, b) => time(a.createdAt) - time(b.createdAt),
    );
    const root = branches.find((chat) => chat.id === groupId) ?? branches[0];
    const active = activeBranchesOf(branches);
    const primary = active.reduce<ChatDto | undefined>(
      (best, chat) =>
        best === undefined ||
        time(chat.lastSelectedAt) > time(best.lastSelectedAt)
          ? chat
          : best,
      undefined,
    );
    const status =
      STATUS_PRIORITY.find((s) => active.some((chat) => chat.status === s)) ??
      "idle";
    return {
      groupId,
      primary:
        primary !== undefined && primary.lastSelectedAt !== null
          ? primary
          : (root as ChatDto),
      branches,
      status,
    };
  });
};

/** 通常の会話の切り替えやスレッドの状態に使う会話。分岐元を引くときは全会話を使う。 */
export const activeBranchesOf = (branches: readonly ChatDto[]): ChatDto[] =>
  branches.filter((chat) => chat.branchArchivedAt === null);

/** 会話の表示名。元の会話は「元の会話」、分岐した会話は最初の発言から作った名前。 */
export const branchLabel = (chat: ChatDto): string =>
  chat.parentId === null
    ? "元の会話"
    : chat.branchTitle === ""
      ? "名前のない会話"
      : chat.branchTitle;

/** 推奨アクションなどを既存のスレッドに送るときの送り先（#446）。 */
export type ThreadSendTarget = {
  groupId: string;
  /** スレッドのタイトル（空なら「新しいスレッド」）。 */
  title: string;
  /** 送る先の会話（スレッドで最後に更新された会話）。 */
  chat: ChatDto;
};

/**
 * スレッドから、既存のスレッドへ送るときの送り先を作る（#446）。
 * 送る先は各スレッドで最後に更新された会話。アーカイブしたスレッドは除き、送り先の更新が新しい順に並べる。
 */
export const threadSendTargets = (
  groups: readonly ChatGroup[],
): ThreadSendTarget[] =>
  groups
    .filter((group) => group.branches.every((chat) => chat.archivedAt === null))
    .map((group) => {
      const chat = activeBranchesOf(group.branches).reduce(
        (latest, candidate) =>
          time(candidate.updatedAt) > time(latest.updatedAt)
            ? candidate
            : latest,
      );
      return {
        groupId: group.groupId,
        title:
          group.primary.title === "" ? "新しいスレッド" : group.primary.title,
        chat,
      };
    })
    .sort((a, b) => time(b.chat.updatedAt) - time(a.chat.updatedAt));
