import type { ChatDto } from "../../router.ts";
import { activeBranchesOf } from "./groups.ts";

type Status = ChatDto["status"];

const isActive = (status: Status): boolean =>
  status === "running" || status === "awaiting_approval";

/** スレッドを未読として表示するときに開く会話。スレッド全体の生成が終わってから表示する。 */
export const unreadBranchOf = (
  branches: readonly ChatDto[],
  unread: ReadonlySet<string>,
): ChatDto | undefined => {
  const active = activeBranchesOf(branches);
  if (active.some((chat) => isActive(chat.status))) return undefined;
  return active.find((chat) => unread.has(chat.id));
};
