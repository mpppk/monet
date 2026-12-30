import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { ChatUIMessage } from "../../chat/chat-service.ts";
import type { ApiClient } from "./orpc.ts";

/**
 * この画面で既読にした回答の印。同じ会話を複数の場所で開いていても一緒に消し、
 * 読み込み済みの古いメッセージで開き直しても未読に戻さない。
 */
let readTokens: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** 予約の自動送信で、未読のまま折りたたまれた回答（質問の ID で表す）。 */
export const useUnreadAnswers = (
  api: ApiClient,
  chatId: string,
  messages: readonly ChatUIMessage[],
) => {
  const read = useSyncExternalStore(subscribe, () => readTokens);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const isUnread = (question: ChatUIMessage): boolean => {
    const token = question.metadata?.unreadAnswerToken;
    return token !== undefined && !read.has(token);
  };

  const markRead = useCallback(
    (questionId: string) => {
      const token = messagesRef.current.find(({ id }) => id === questionId)
        ?.metadata?.unreadAnswerToken;
      if (token === undefined || readTokens.has(token)) return;
      readTokens = new Set(readTokens).add(token);
      for (const listener of listeners) listener();
      // 保存できなければ、読み込み直したときにもう一度未読として出る
      void api.chats
        .markAnswerRead({ id: chatId, questionId, token })
        .catch(() => {});
    },
    [api, chatId],
  );

  // 後ろの質問が消えたり、回答を作り直したりして最後のターンに戻った回答は、開いて表示される
  const last = messages.findLast((message) => message.role === "user");
  const lastUnread = last !== undefined && isUnread(last) ? last.id : undefined;
  useEffect(() => {
    if (lastUnread !== undefined) markRead(lastUnread);
  }, [lastUnread, markRead]);

  return { isUnread, markRead };
};
