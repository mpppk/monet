/** キーボードショートカットの修飾キー。macOS などでは ⌘、それ以外では Ctrl を使う。 */
export const USE_COMMAND_SHORTCUT =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform);

/** 修飾キーの表示（⌘ / Ctrl+）。 */
export const MODIFIER_LABEL = USE_COMMAND_SHORTCUT ? "⌘" : "Ctrl+";

/** キー操作に、この OS のショートカットの修飾キー（⌘ か Ctrl）が付いているか（もう一方は付いていない）。 */
export const hasShortcutModifier = (event: {
  metaKey: boolean;
  ctrlKey: boolean;
}): boolean =>
  USE_COMMAND_SHORTCUT
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;

/** テキスト編集を行わない input の type。 */
const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

export type EditableTargetLike = {
  tagName?: string | undefined;
  type?: string | undefined;
  isContentEditable?: boolean | undefined;
  parentElement?: EditableTargetLike | null | undefined;
};

/**
 * テキスト入力欄（textarea・テキスト系 input・contenteditable）またはその中の要素か。
 * macOS のテキスト編集では Ctrl+N が下行移動に使われるため、入力中はショートカットを抑止する（#656）。
 */
export const isTextInputTarget = (
  target: EditableTargetLike | null | undefined,
): boolean => {
  let current: EditableTargetLike | null | undefined = target;
  while (current != null) {
    if (current.isContentEditable === true) return true;
    const tag = current.tagName?.toUpperCase();
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
      const type = (current.type ?? "text").toLowerCase();
      return !NON_TEXT_INPUT_TYPES.has(type);
    }
    current = current.parentElement;
  }
  return false;
};

/**
 * 開いているダイアログ（モーダル・ポップアップ・確認ダイアログ）を探すセレクタ。
 * ダイアログ表示中に Ctrl+N が誤爆しないように使う。
 */
export const OPEN_DIALOG_SELECTOR = [
  '[role="dialog"]:not([hidden]):not([aria-hidden="true"]):not([data-state="closed"])',
  '[role="alertdialog"]:not([hidden]):not([aria-hidden="true"]):not([data-state="closed"])',
  'dialog[open]:not([hidden]):not([aria-hidden="true"])',
].join(", ");

/** 開いているダイアログが画面上にあるか。 */
export const hasOpenDialog = (
  root: { querySelector(selectors: string): unknown } | null | undefined,
): boolean => root?.querySelector(OPEN_DIALOG_SELECTOR) != null;

/**
 * 未所属に新しいスレッドを立ち上げる Ctrl+N ショートカットに一致するか（#656）。
 * 変換中・ほかの修飾キー併用・長押しリピート・コマンドパレットやダイアログ表示中・テキスト入力中は発火しない。
 */
export const isNewUnassignedThreadShortcut = (
  event: {
    key: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    isComposing: boolean;
    repeat?: boolean | undefined;
    defaultPrevented?: boolean | undefined;
    target?: EditableTargetLike | null | undefined;
  },
  options: {
    paletteOpen: boolean;
    dialogOpen?: boolean | undefined;
    activeElement?: EditableTargetLike | null | undefined;
  },
): boolean => {
  if (
    options.paletteOpen ||
    options.dialogOpen === true ||
    event.isComposing ||
    event.repeat === true ||
    event.defaultPrevented === true ||
    !event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    event.key.toLowerCase() !== "n"
  ) {
    return false;
  }
  if (
    isTextInputTarget(event.target) ||
    isTextInputTarget(options.activeElement)
  ) {
    return false;
  }
  return true;
};

/** ノートの閲覧・編集切替（#1076）。Mod+E は見たまま編集のインラインコードに使われる。 */
export const NOTE_MODE_SHORTCUT = USE_COMMAND_SHORTCUT ? "⌘⇧E" : "Ctrl+Shift+E";

export const isNoteModeShortcut = (
  event: {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    isComposing: boolean;
    keyCode?: number | undefined;
    repeat?: boolean | undefined;
    defaultPrevented?: boolean | undefined;
  },
  options: {
    dialogOpen: boolean;
    editingOutsideNote: boolean;
  },
): boolean =>
  !options.dialogOpen &&
  !options.editingOutsideNote &&
  !event.isComposing &&
  event.keyCode !== 229 &&
  !event.repeat &&
  !event.defaultPrevented &&
  hasShortcutModifier(event) &&
  event.shiftKey &&
  !event.altKey &&
  event.key.toLowerCase() === "e";
