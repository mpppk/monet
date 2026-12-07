/**
 * 回答完了の通知をブラウザの通知で出す（#495）。
 *
 * サーバは、monet を開いていてブラウザの通知を出せるタブがあれば、回答完了の通知をタブに任せる。
 * タブは定期的に問い合わせ、受け取った通知を出す。どの通知も 1 つのタブにだけ渡るので重複しない。
 * 通知をクリックすると、monet のウィンドウを前面に出し、そのスレッドを開く。
 * サーバの通知（osascript）と違い、クリックしてもスクリプトエディタは起動しない。
 */
import { useEffect, useRef } from "react";
import { NOTIFICATION_ICON } from "./notify.ts";
import type { ApiClient } from "./orpc.ts";
import { canNotifyNow } from "./presence.ts";

/** 問い合わせる間隔。サーバが待つ時間（ANSWER_NOTICE_CLAIM_MS）より十分に短くする。 */
const CLAIM_INTERVAL_MS = 2_000;

export type AnswerNoticeDto = { chatId: string; title: string; body: string };

/** 通知を出し、クリックしたらウィンドウを前面に出してスレッドを開く。 */
export const showAnswerNotification = (
  notice: AnswerNoticeDto,
  open: (chatId: string) => void,
): void => {
  if (!canNotifyNow()) return;
  const notification = new Notification(notice.title, {
    body: notice.body,
    icon: NOTIFICATION_ICON,
    tag: `monet-answer-${notice.chatId}`,
  });
  notification.onclick = (event) => {
    event.preventDefault();
    window.focus();
    open(notice.chatId);
    notification.close();
  };
};

/** 回答完了の通知を問い合わせて出し続ける。通知を許可していなければ問い合わせない。 */
export const useAnswerNotices = (
  api: ApiClient,
  open: (chatId: string) => void,
): void => {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    let busy = false;
    const timer = setInterval(() => {
      if (busy || !canNotifyNow()) return;
      busy = true;
      void api.presence
        .claimAnswerNotices()
        .then(({ notices }) => {
          for (const notice of notices) {
            showAnswerNotification(notice, (chatId) => openRef.current(chatId));
          }
        })
        .catch(() => {})
        .finally(() => {
          busy = false;
        });
    }, CLAIM_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [api]);
};
