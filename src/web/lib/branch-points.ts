import type { ChatUIMessage } from "../../chat/chat-service.ts";
import type { ChatDto } from "../../router.ts";

/** 「ここから分岐」の起点になる回答（#242）。 */
export type BranchPoint = {
  messageId: string;
  /** 複数の回答をまとめて出すときの、どの回答か（見出し）。 */
  label: string;
  /** この回答から分岐した会話（#235）。 */
  forks: readonly ChatDto[];
  /** この回答から新しい分岐を作る。作れないときは undefined。 */
  onCreate: (() => void) | undefined;
  /** 会話の末尾の回答なら、この会話の続きを書く（#287）。途中の回答では undefined。 */
  onContinue?: (() => void) | undefined;
};

/** 回答の本文の書き出し（「…」で括る）。本文が無ければ空。分岐の起点を示すのに使う（#242）。 */
export const snippetOf = (message: ChatUIMessage, max: number): string => {
  const text = message.parts
    .map((part) => (part.type === "text" ? part.text : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (text === "") return "";
  return `「${text.length > max ? `${text.slice(0, max)}…` : text}」`;
};

/**
 * 回答（閉じたターンの見出しでは、そのターンの回答すべて）の「ここから分岐」の起点（#242）。
 * 分岐できる回答（分岐元の位置が分かる回答）と、すでに分岐した会話のある回答、会話の末尾の回答を、回答ごとに分ける。
 * 既存の分岐の一覧と新しい分岐の起点は、それぞれの回答に対応させる。
 */
export const branchPointsOf = (
  messages: readonly ChatUIMessage[],
  options: {
    /** その回答から分岐した会話。 */
    forksOf: (messageId: string) => readonly ChatDto[];
    /** 新しい分岐を作り始める。作れないとき（生成中など）は undefined。 */
    onCreate: ((messageId: string) => void) | undefined;
    /** 会話の末尾の回答と、その会話の続きを書く操作（#287）。 */
    tail?: { messageId: string; onContinue: () => void } | undefined;
  },
): BranchPoint[] =>
  messages
    .filter((message) => message.role === "assistant")
    .map((message) => ({
      message,
      branchable: message.metadata?.claudeCode?.lastAssistantUuid !== undefined,
      forks: options.forksOf(message.id),
      tail: options.tail?.messageId === message.id,
    }))
    .filter(
      ({ branchable, forks, tail }) => branchable || forks.length > 0 || tail,
    )
    .map(({ message, branchable, forks, tail }, index) => {
      const create = options.onCreate;
      return {
        messageId: message.id,
        label: `回答 ${index + 1}${snippetOf(message, 24)}`,
        forks,
        onCreate:
          create !== undefined && branchable
            ? () => create(message.id)
            : undefined,
        ...(tail ? { onContinue: options.tail?.onContinue } : {}),
      };
    });

/**
 * 分岐点のメッセージが最初に作られた会話（#292）。引き継いだ履歴の区切りに出す。
 * 分岐した会話は分岐元の先頭から分岐点までを同じ順に写すので、分岐点は親の `inheritedCount - 1` 番目にある。
 * それが親の引き継いだ履歴の中なら、さらにその分岐元をたどる。分岐元が見つからなければ undefined。
 */
export const forkOriginOf = (
  chat: Pick<ChatDto, "parentId" | "inheritedCount">,
  branches: readonly ChatDto[],
): ChatDto | undefined => {
  const byId = new Map(branches.map((branch) => [branch.id, branch]));
  let origin = chat.parentId === null ? undefined : byId.get(chat.parentId);
  const seen = new Set<string>();
  while (
    origin !== undefined &&
    origin.parentId !== null &&
    chat.inheritedCount <= origin.inheritedCount &&
    !seen.has(origin.id)
  ) {
    seen.add(origin.id);
    const parent = byId.get(origin.parentId);
    if (parent === undefined) break;
    origin = parent;
  }
  return origin;
};
