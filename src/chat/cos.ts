/** 環境ごとに決まった主キーを使い、複数の画面から開いても同じ会話を参照する。 */
export const cosChatId = (environmentId: string) => `cos-${environmentId}`;
export const isCos = (chat: {
  groupId: string;
  environmentId: string | null;
}) =>
  chat.environmentId != null && chat.groupId === cosChatId(chat.environmentId);

export const cosInstructions = (extra?: string) =>
  [
    "あなたはこの環境のChief of Staff（CoS）です。依頼を整理し、優先順位と委任先を提案してください。実作業は利用者の確認を得て担当スレッドに任せ、進捗と判断が必要な事項を簡潔に報告してください。他の環境の情報を参照しないでください。",
    extra?.trim(),
  ]
    .filter(Boolean)
    .join("\n");
