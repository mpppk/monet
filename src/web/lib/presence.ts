import { useEffect } from "react";
import type { ApiClient } from "./orpc.ts";

/** サーバに届かなかったときに、次に知らせるまでの間隔。 */
const DEFAULT_REPORT_MS = 15_000;

/** この画面がアクティブか（表示していて、ほかのアプリやタブに切り替えていない）。 */
export const isActiveNow = (): boolean =>
  document.visibilityState === "visible" && document.hasFocus();

/** ブラウザの通知を出せるか（許可されているか。#495）。 */
export const canNotifyNow = (): boolean =>
  typeof Notification !== "undefined" && Notification.permission === "granted";

/**
 * この画面（PWA のウィンドウ・ブラウザのタブ）がアクティブかを、サーバに知らせ続ける（#350）。
 * フォーカスや表示が変わったときと、サーバが返す間隔で定期的に知らせる。閉じるときはアクティブでないと知らせる
 * （届かなくても、知らせが途絶えればサーバがアクティブでないとみなす）。
 */
export const usePresenceReport = (api: ApiClient) => {
  useEffect(() => {
    const clientId = crypto.randomUUID();
    let last: boolean | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const send = (active: boolean) => {
      last = active;
      clearTimeout(timer);
      void api.presence
        .report({ clientId, active, canNotify: canNotifyNow() })
        .then(({ nextReportMs }) => nextReportMs)
        .catch(() => DEFAULT_REPORT_MS)
        .then((delay) => {
          if (stopped) return;
          clearTimeout(timer);
          timer = setTimeout(() => send(isActiveNow()), delay);
        });
    };
    const onChange = () => {
      const active = isActiveNow();
      if (active !== last) send(active);
    };
    const onHide = () => send(false);
    window.addEventListener("focus", onChange);
    window.addEventListener("blur", onChange);
    document.addEventListener("visibilitychange", onChange);
    window.addEventListener("pagehide", onHide);
    send(isActiveNow());
    return () => {
      window.removeEventListener("focus", onChange);
      window.removeEventListener("blur", onChange);
      document.removeEventListener("visibilitychange", onChange);
      window.removeEventListener("pagehide", onHide);
      send(false);
      stopped = true;
      clearTimeout(timer);
    };
  }, [api]);
};
