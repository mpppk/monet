/**
 * コマンドパレットの「すべての回答を展開／折りたたむ」（#285）の対象になる会話。
 * 表示している会話（メインのチャットとサイドチャット）がそれぞれ登録し、
 * クリックやキーボードフォーカスで移った会話を「選択中の会話」として覚える。
 */

/** 会話の回答の開閉の状態と操作。 */
export type AnswerToggleTarget = {
  /** 実際に操作する会話。表示場所の違いで別の会話を操作しないために使う。 */
  chatId?: string;
  /** 開閉できる回答（ターン）の数。 */
  total: number;
  /** そのうち開いている数。 */
  openCount: number;
  /** 開閉できる回答をすべて開く／閉じる。 */
  setAll: (open: boolean) => void;
};

type Entry = { main: boolean; read: () => AnswerToggleTarget };

const entries = new Map<string, Entry>();
let active: string | undefined;

/**
 * 会話を登録する。メインのチャットは開いた直後の対象にする。戻り値で登録を外す。
 * `read` は呼ばれた時点の状態を返す。
 */
export const registerAnswerToggle = (
  key: string,
  main: boolean,
  read: () => AnswerToggleTarget,
): (() => void) => {
  entries.set(key, { main, read });
  if (main) active = key;
  return () => {
    entries.delete(key);
    if (active === key) active = undefined;
  };
};

/** クリックやフォーカスで、その会話を選択中にする。 */
export const activateAnswerToggle = (key: string) => {
  if (entries.has(key)) active = key;
};

/**
 * 選択中の会話（無ければメインのチャット）の、いまの開閉の状態と操作。
 * 会話が表示されていなければ undefined。
 */
export const currentAnswerToggle = (): AnswerToggleTarget | undefined => {
  const entry =
    (active === undefined ? undefined : entries.get(active)) ??
    [...entries.values()].find((item) => item.main);
  return entry?.read();
};

/** 一括で展開・折りたたみできるか（全部開いていれば展開できず、全部閉じていれば折りたためない）。 */
export const answerToggleAvailability = (
  target: Pick<AnswerToggleTarget, "total" | "openCount"> | undefined,
): { expand: boolean; collapse: boolean } => {
  if (target === undefined || target.total === 0) {
    return { expand: false, collapse: false };
  }
  return {
    expand: target.openCount < target.total,
    collapse: target.openCount > 0,
  };
};
