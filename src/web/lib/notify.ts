/** ブラウザ通知に表示する monet のアイコン。 */
export const NOTIFICATION_ICON = "/pwa/icon-192.png";

/** 承認待ちを知らせるためのブラウザ通知。送信時（ユーザー操作の中）に許可を求める。 */
export const requestNotificationPermission = (): void => {
  if (
    typeof Notification !== "undefined" &&
    Notification.permission === "default"
  ) {
    void Notification.requestPermission();
  }
};

/** タブのタイトル。承認待ちがあれば先頭に件数を付ける。 */
export const titleFor = (pendingApprovals: number): string =>
  pendingApprovals > 0 ? `(${pendingApprovals}) 承認待ち - monet` : "monet";

/**
 * 新たに承認待ちになった会話を返す（前回の一覧と比べる）。
 */
export const newlyAwaiting = <T extends { id: string; status: string }>(
  previous: ReadonlyMap<string, string>,
  current: readonly T[],
): T[] =>
  current.filter(
    (chat) =>
      chat.status === "awaiting_approval" &&
      previous.get(chat.id) !== "awaiting_approval",
  );

/**
 * 承認待ちを通知する。通知するかは、承認待ちになった時点で monet の画面がアクティブだったかで
 * サーバが決める（#350。アクティブなら出さず、タブがいくつあっても 1 回だけ）ので、ここでは確かめない。
 */
export const notifyAwaitingApproval = (chatTitle: string): void => {
  if (
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  ) {
    return;
  }
  new Notification("monet: ツールの承認待ち", {
    body: `「${chatTitle || "新しいスレッド"}」で Claude がツールの実行を待っています。`,
    icon: NOTIFICATION_ICON,
    tag: "monet-approval",
  });
};
