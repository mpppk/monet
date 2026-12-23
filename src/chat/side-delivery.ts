import type { ChatRow, MessageRow } from "../db/schema.ts";
import type { ChatMessageMetadata } from "./chat-service.ts";

export const sideDeliveryParentIdOf = (
  chat: ChatRow,
  messages: readonly MessageRow[],
): string | undefined => {
  const first = messages
    .slice(chat.inheritedCount)
    .find((message) => message.role === "user");
  const metadata = first?.metadata as ChatMessageMetadata | null | undefined;
  if (chat.parentId !== null)
    return metadata?.sideDelivery ? chat.parentId : undefined;
  return chat.wikiPageId === null ? undefined : metadata?.sideDeliveryParentId;
};

/** ノートの会話は別スレッドのまま。同じタスクで明示的に起動された場合だけ記録する。 */
export const canDeliverSideResult = (
  source: ChatRow,
  parent: ChatRow,
  sourceMessages: readonly MessageRow[],
): boolean =>
  source.id !== parent.id &&
  source.taskId === parent.taskId &&
  sideDeliveryParentIdOf(source, sourceMessages) === parent.id &&
  (source.parentId !== null
    ? source.groupId === parent.groupId &&
      source.environmentId === parent.environmentId
    : source.taskId !== null && source.wikiPageId !== null);
