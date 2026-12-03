import { useEffect, useRef } from "react";

/**
 * ほかの場所で会話の履歴を変えたことを、その会話を開いている画面に知らせる（#481。サイドチャットから
 * メインの会話に分岐の要約を取り込んだときなど）。受け取った画面は、保存された会話を読み直す。
 */
const CHAT_UPDATED_EVENT = "monet:chat-updated";

export const notifyChatUpdated = (chatId: string) =>
  window.dispatchEvent(
    new CustomEvent<{ chatId: string }>(CHAT_UPDATED_EVENT, {
      detail: { chatId },
    }),
  );

/** chatId の会話の履歴がほかの場所で変わったら onUpdated を呼ぶ。 */
export const useChatUpdated = (chatId: string, onUpdated: () => void) => {
  const callback = useRef(onUpdated);
  callback.current = onUpdated;
  useEffect(() => {
    const listener = (event: Event) => {
      if ((event as CustomEvent<{ chatId: string }>).detail?.chatId === chatId)
        callback.current();
    };
    window.addEventListener(CHAT_UPDATED_EVENT, listener);
    return () => window.removeEventListener(CHAT_UPDATED_EVENT, listener);
  }, [chatId]);
};
