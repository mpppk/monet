/** コマンドパレット（#243）の 1 つの操作。 */
export type PaletteCommand = {
  id: string;
  label: string;
  /** 操作名のほかに、絞り込みで当てる語（別の言い方・英語）。 */
  keywords: readonly string[];
  /** 右端に出すショートカット。 */
  shortcut?: string;
  /**
   * 操作名の右に出す補足（「新しいスレッド」の作成先など。#379）。候補の名前に含まれるので、
   * キーボードで選んだときも読み上げで分かる。
   */
  detail?: string;
  /** 今は実行できない（グレーアウトし、キーボード・クリック・タップで実行しない）。 */
  disabled?: boolean;
  /**
   * 実行したあと、開く前にフォーカスしていた入力欄などに戻すか（フォーカスを移さない操作。#476）。
   */
  returnFocus?: boolean;
  run: () => void;
};

const normalize = (text: string): string =>
  text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

/**
 * 入力した語句で操作を絞り込む。空白で区切った語句をすべて含む操作を、
 * 操作名に含むもの → 別の言い方に含むものの順に、元の並びを保って返す。
 */
export const filterCommands = <T extends PaletteCommand>(
  commands: readonly T[],
  query: string,
): T[] => {
  const terms = query
    .split(/\s+/)
    .map(normalize)
    .filter((t) => t !== "");
  if (terms.length === 0) return [...commands];
  const inLabel: T[] = [];
  const inKeywords: T[] = [];
  for (const command of commands) {
    const label = normalize(command.label);
    const all = [label, ...command.keywords.map(normalize)].join(" ");
    if (!terms.every((term) => all.includes(term))) continue;
    (terms.every((term) => label.includes(term)) ? inLabel : inKeywords).push(
      command,
    );
  }
  return [...inLabel, ...inKeywords];
};

/**
 * コマンドパレットの検索欄のキーが、候補をいくつ動かすか（次なら 1、前なら -1、候補の移動でなければ undefined）。
 * 上下矢印キーに加え、macOS では Ctrl+P（前）・Ctrl+N（次）も使う（#396）。日本語入力の変換中は IME に任せる。
 */
export const paletteStep = (
  event: {
    key: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    isComposing: boolean;
  },
  mac: boolean,
): 1 | -1 | undefined => {
  if (event.isComposing) return undefined;
  if (event.key === "ArrowDown") return 1;
  if (event.key === "ArrowUp") return -1;
  if (
    !mac ||
    !event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey
  ) {
    return undefined;
  }
  const key = event.key.toLowerCase();
  return key === "n" ? 1 : key === "p" ? -1 : undefined;
};
