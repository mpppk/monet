/** 確認事項の回答を送る前に、どこへどう送るかを伝える文。担当へは CoS を経由せず直接送る（#1278）。 */
export const replyGuide = ({
  chatId,
  targets,
  unanswered,
}: {
  /** ダイアログを開いている会話。 */
  chatId: string;
  /** 回答した確認事項の送り先。1 問ごとに 1 件。 */
  targets: readonly { chatId: string; title: string }[];
  unanswered: number;
}): string => {
  const count = targets.length;
  const workers = new Map(
    targets
      .filter((target) => target.chatId !== chatId)
      .map((target) => [target.chatId, target.title]),
  );
  const rest =
    unanswered > 0 ? `未回答の ${unanswered}件はそのまま残ります。` : "";
  if (workers.size === 0)
    return unanswered > 0
      ? `回答済みの ${count}件をまとめて送信します。${rest}`
      : "すべての回答をまとめて、1件のメッセージとして送信します。";
  const own = targets.some((target) => target.chatId === chatId);
  const [title] = workers.values();
  const to =
    workers.size === 1 ? `担当「${title}」` : `${workers.size}件の担当`;
  if (own)
    return `${to}とこの会話へ、回答済みの ${count}件を送り先ごとにまとめて送信します。担当への回答は、担当の会話へ直接届きます。${rest}`;
  return workers.size === 1
    ? `${to}の会話へ、回答済みの ${count}件を直接送信します。${rest}`
    : `${to}の会話へ、回答済みの ${count}件を担当ごとにまとめて直接送信します。${rest}`;
};
