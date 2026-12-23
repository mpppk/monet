import { useCallback, useEffect, useState } from "react";
import type { ChatDto } from "../../router.ts";
import type { ChatGroup } from "./groups.ts";
import type { ApiClient } from "./orpc.ts";

export const wikiChatIdentity = (
  taskId: string,
  pageId: string,
  chatId?: string,
  originChatId?: string,
) =>
  chatId === undefined
    ? `wiki-draft:${taskId}:${pageId}${originChatId === undefined ? "" : `:${originChatId}`}`
    : `chat:${chatId}`;

/** 画面に開いているノートについての会話。分岐を開いていても元の会話 ID を使う。 */
export const openedWikiChatId = (
  column: { identities: readonly string[] } | undefined,
) =>
  column?.identities.find((identity) => identity.startsWith("chat:"))?.slice(5);

type WikiConversationIdentity = Pick<
  ChatDto,
  "id" | "taskId" | "wikiPageId" | "title" | "updatedAt"
>;

/** 一覧は API でノート単位に絞ったまま。タイトルだけ、既存のアプリの一覧の新しい情報で補う。 */
export const wikiConversationWithLiveTitle = <
  T extends WikiConversationIdentity,
>(
  chat: T,
  live: WikiConversationIdentity | undefined,
): T =>
  live !== undefined &&
  live.id === chat.id &&
  live.taskId === chat.taskId &&
  live.wikiPageId === chat.wikiPageId &&
  live.title !== "" &&
  new Date(live.updatedAt).getTime() >= new Date(chat.updatedAt).getTime() &&
  live.title !== chat.title
    ? { ...chat, title: live.title }
    : chat;

export const wikiConversationFromGroups = (
  groups: readonly ChatGroup[],
  id: string,
) => {
  for (const group of groups) {
    const chat = group.branches.find((candidate) => candidate.id === id);
    if (chat !== undefined) return chat;
  }
};

export const useWikiConversations = (
  api: ApiClient,
  taskId: string | null,
  pageId: string | undefined,
  revision: number | undefined,
  openedId?: string,
  liveChatById?: (id: string) => ChatDto | undefined,
) => {
  const [loaded, setLoaded] = useState<{
    taskId: string;
    pageId: string;
    chats: ChatDto[];
  }>();
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((current) => current + 1), []);
  // カラムから初回送信したときも、一覧に新しい会話を反映する。
  // メニューを開いたときにも、後から生成された会話タイトルを取り直す。
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision と openedId と reload は読み直しの契機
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
  }, [api, taskId, pageId, revision, openedId, reload]);
  return {
    conversations:
      loaded?.taskId === taskId && loaded.pageId === pageId
        ? loaded.chats.map((chat) =>
            wikiConversationWithLiveTitle(chat, liveChatById?.(chat.id)),
          )
        : [],
    refresh,
  };
};

type WikiConversation = Pick<ChatDto, "id" | "title" | "createdAt">;

export const wikiConversationTitle = (chat: WikiConversation): string =>
  chat.title || new Date(chat.createdAt).toLocaleString("ja-JP");

export const wikiContinueChoices = (
  conversations: readonly WikiConversation[],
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

/** 質問履歴は「前の会話に続ける」と異なり、現在開いている会話があっても全件を出す（#1083）。 */
export const wikiHistoryChoices = (
  conversations: readonly WikiConversation[],
  openedId: string | undefined,
) => {
  const titles = new Map<string, number>();
  for (const conversation of conversations) {
    const title = wikiConversationTitle(conversation);
    titles.set(title, (titles.get(title) ?? 0) + 1);
  }
  return conversations.map((chat) => {
    const title = wikiConversationTitle(chat);
    const date =
      (titles.get(title) ?? 0) > 1
        ? `（${new Date(chat.createdAt).toLocaleString("ja-JP")}）`
        : "";
    return {
      label: `${title}${date}${chat.id === openedId ? "（表示中）" : ""}`,
      chatId: chat.id,
    };
  });
};
