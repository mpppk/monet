type Bridge = { postMessage(value: Record<string, unknown>): void };
export const desktop = (
  globalThis as { webkit?: { messageHandlers?: { monet?: Bridge } } }
).webkit?.messageHandlers?.monet;
export const copyLink = (path: string) =>
  desktop?.postMessage({ kind: "copy", url: "monet://" + path });
export function parseLink(url: unknown) {
  if (typeof url !== "string") return;
  const match =
    /^monet:\/\/(task|thread|environment|wiki|environment-wiki)\/([\w-]{1,128})(?:\/(message\/)?([\w-]{1,128}))?$/.exec(
      url,
    );
  if (!match) return;
  const [, kind, id, message, child] = match;
  if (
    !id ||
    (kind === "thread"
      ? Boolean(child) !== Boolean(message)
      : message ||
        Boolean(child) !== (kind === "wiki" || kind === "environment-wiki"))
  )
    return;
  return { kind, id, child };
}

import type { ChatDto } from "../../router.ts";
export function activityRows(
  chats: Pick<ChatDto, "id" | "status" | "title" | "taskId" | "unreadToken">[],
  visible: string[],
) {
  return chats.flatMap((chat) => {
    const state =
      chat.status === "idle"
        ? chat.unreadToken && !visible.includes(chat.id)
          ? "unread"
          : null
        : chat.status;
    if (!state) return [];
    return [
      {
        id: chat.id,
        state,
        title: chat.title || "新しいスレッド",
        group: chat.taskId ?? chat.id,
        visible: visible.includes(chat.id),
        revision: state === "unread" ? chat.unreadToken : "",
      },
    ];
  });
}
