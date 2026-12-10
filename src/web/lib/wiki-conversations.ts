import { useEffect, useState } from "react";
import type { ChatDto } from "../../router.ts";
import type { ApiClient } from "./orpc.ts";

export const wikiChatIdentity = (
  taskId: string,
  pageId: string,
  chatId?: string,
) =>
  chatId === undefined ? `wiki-draft:${taskId}:${pageId}` : `chat:${chatId}`;

/** 画面に開いているノートについての会話。分岐を開いていても元の会話 ID を使う。 */
export const openedWikiChatId = (
  column: { identities: readonly string[] } | undefined,
) =>
  column?.identities.find((identity) => identity.startsWith("chat:"))?.slice(5);

export const useWikiConversations = (
  api: ApiClient,
  taskId: string | null,
  pageId: string | undefined,
  revision: number | undefined,
  openedId?: string,
) => {
  const [loaded, setLoaded] = useState<{
    taskId: string;
    pageId: string;
    chats: ChatDto[];
  }>();
  // カラムから初回送信したときも、一覧に新しい会話を反映する。
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision と openedId は読み直しの契機
  useEffect(() => {
    if (taskId === null || pageId === undefined) return;
    let active = true;
    void api.wiki
      .chats({ taskId, pageId })
      .then((chats) => {
        if (active) setLoaded({ taskId, pageId, chats });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [api, taskId, pageId, revision, openedId]);
  return loaded?.taskId === taskId && loaded.pageId === pageId
    ? loaded.chats
    : [];
};

export const wikiConversationTitle = (chat: ChatDto): string =>
  chat.title || new Date(chat.createdAt).toLocaleString("ja-JP");

export const wikiContinueChoices = (
  conversations: readonly ChatDto[],
  openedId: string | undefined,
) => {
  const current = conversations.find((chat) => chat.id === openedId);
  const choices = current === undefined ? conversations : [current];
  return choices.map((chat) => ({
    label:
      choices.length === 1
        ? "前の会話に続ける"
        : `前の会話に続ける（${wikiConversationTitle(chat)}）`,
    chatId: chat.id,
  }));
};
