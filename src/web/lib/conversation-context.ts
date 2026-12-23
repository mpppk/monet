import type { WikiPageQuote } from "../../chat/quote.ts";
import type { ChatDto, WikiPageDto } from "../../router.ts";
import type {
  ChatViewProps,
  NoteAskRequest,
  WikiPaneOpenSource,
} from "../components/chat-view.tsx";

/** 会話自身から解決する設定。画面のタスクや Wiki を流用しない。 */
export type ConversationContext = Pick<
  ChatViewProps,
  | "task"
  | "environment"
  | "onEditEnvironment"
  | "onEditTaskSettings"
  | "taskWikiId"
>;
export type ConversationContextFor = (chat: ChatDto) => ConversationContext;

export const noteEnvironmentWiki = (
  page: WikiPageDto | undefined,
  fallback = false,
) =>
  page?.wikiKind === "environment"
    ? true
    : page?.wikiKind === "task"
      ? false
      : fallback;

export const noteOwnerChatId = (
  page: WikiPageDto | undefined,
  originId: string | undefined,
  chatById: ((id: string) => ChatDto | undefined) | undefined,
) => {
  if (page?.scope !== "thread") return originId;
  const owner = page.scopeGroupId;
  if (owner === undefined) return undefined;
  return originId === owner ||
    (originId !== undefined && chatById?.(originId)?.groupId === owner)
    ? originId
    : owner;
};

export type NoteColumnSource = WikiPaneOpenSource & { columnKey: string };

export const scopedNoteQuestion = (
  chatId: string,
  quote: WikiPageQuote,
  messageId: string | undefined,
): NoteAskRequest => ({
  chatId,
  mode: messageId === undefined ? "append" : "branch",
  messageId,
  note: { pageId: quote.sourcePage.id, title: quote.sourcePage.title },
  quote,
  nonce: Date.now() + Math.random(),
});
