import { describe, expect, test } from "bun:test";
import {
  type EditableTargetLike,
  hasOpenDialog,
  isNewUnassignedThreadShortcut,
  isNoteModeShortcut,
  isTextInputTarget,
  NOTE_MODE_SHORTCUT,
  OPEN_DIALOG_SELECTOR,
  USE_COMMAND_SHORTCUT,
} from "../../src/web/lib/shortcut.ts";

const keyEvent = (
  key: string,
  overrides: Partial<{
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    isComposing: boolean;
    repeat: boolean;
    defaultPrevented: boolean;
    target: EditableTargetLike | null;
  }> = {},
) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  repeat: false,
  defaultPrevented: false,
  target: null,
  ...overrides,
});

describe("isTextInputTarget（#656）", () => {
  test("textarea・テキスト系 input・contenteditable をテキスト入力中とみなす", () => {
    expect(isTextInputTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTextInputTarget({ tagName: "INPUT" })).toBe(true);
    expect(isTextInputTarget({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isTextInputTarget({ tagName: "INPUT", type: "search" })).toBe(true);
    expect(isTextInputTarget({ tagName: "INPUT", type: "email" })).toBe(true);
    expect(isTextInputTarget({ tagName: "DIV", isContentEditable: true })).toBe(
      true,
    );
    expect(
      isTextInputTarget({
        parentElement: { tagName: "DIV", isContentEditable: true },
      }),
    ).toBe(true);
  });

  test("ボタンやチェックボックスなどの非テキスト要素は対象外", () => {
    expect(isTextInputTarget(null)).toBe(false);
    expect(isTextInputTarget(undefined)).toBe(false);
    expect(isTextInputTarget({ tagName: "BODY" })).toBe(false);
    expect(isTextInputTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isTextInputTarget({ tagName: "INPUT", type: "checkbox" })).toBe(
      false,
    );
    expect(isTextInputTarget({ tagName: "INPUT", type: "radio" })).toBe(false);
    expect(isTextInputTarget({ tagName: "INPUT", type: "button" })).toBe(false);
  });
});

describe("isNewUnassignedThreadShortcut（#656）", () => {
  test("Ctrl+N（大文字 N を含む）に一致する", () => {
    expect(
      isNewUnassignedThreadShortcut(keyEvent("n", { ctrlKey: true }), {
        paletteOpen: false,
      }),
    ).toBe(true);
    expect(
      isNewUnassignedThreadShortcut(keyEvent("N", { ctrlKey: true }), {
        paletteOpen: false,
      }),
    ).toBe(true);
  });

  test("ほかの修飾キー併用・修飾キーなし・別のキーでは一致しない", () => {
    expect(
      isNewUnassignedThreadShortcut(keyEvent("n"), { paletteOpen: false }),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(keyEvent("n", { metaKey: true }), {
        paletteOpen: false,
      }),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(
        keyEvent("n", { ctrlKey: true, shiftKey: true }),
        { paletteOpen: false },
      ),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(
        keyEvent("n", { ctrlKey: true, altKey: true }),
        { paletteOpen: false },
      ),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(
        keyEvent("n", { ctrlKey: true, metaKey: true }),
        { paletteOpen: false },
      ),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(keyEvent("p", { ctrlKey: true }), {
        paletteOpen: false,
      }),
    ).toBe(false);
  });

  test("変換中・リピート・既に処理済み・コマンドパレットやダイアログ表示中は一致しない", () => {
    expect(
      isNewUnassignedThreadShortcut(
        keyEvent("n", { ctrlKey: true, isComposing: true }),
        { paletteOpen: false },
      ),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(
        keyEvent("n", { ctrlKey: true, repeat: true }),
        { paletteOpen: false },
      ),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(
        keyEvent("n", { ctrlKey: true, defaultPrevented: true }),
        { paletteOpen: false },
      ),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(keyEvent("n", { ctrlKey: true }), {
        paletteOpen: true,
      }),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(keyEvent("n", { ctrlKey: true }), {
        paletteOpen: false,
        dialogOpen: true,
      }),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(keyEvent("n", { ctrlKey: true }), {
        paletteOpen: false,
        dialogOpen: false,
      }),
    ).toBe(true);
  });

  test("テキスト入力欄にフォーカスがあるときは発火しない", () => {
    expect(
      isNewUnassignedThreadShortcut(
        keyEvent("n", { ctrlKey: true, target: { tagName: "TEXTAREA" } }),
        { paletteOpen: false },
      ),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(keyEvent("n", { ctrlKey: true }), {
        paletteOpen: false,
        activeElement: { tagName: "INPUT", type: "text" },
      }),
    ).toBe(false);
    expect(
      isNewUnassignedThreadShortcut(
        keyEvent("n", {
          ctrlKey: true,
          target: { tagName: "INPUT", type: "checkbox" },
        }),
        { paletteOpen: false },
      ),
    ).toBe(true);
  });
});

describe("hasOpenDialog", () => {
  test("開いているダイアログがあるときだけ true を返す", () => {
    let seenSelector: string | undefined;
    expect(
      hasOpenDialog({
        querySelector: (selector) => {
          seenSelector = selector;
          return {};
        },
      }),
    ).toBe(true);
    expect(seenSelector).toBe(OPEN_DIALOG_SELECTOR);
    expect(hasOpenDialog({ querySelector: () => null })).toBe(false);
    expect(hasOpenDialog(null)).toBe(false);
    expect(hasOpenDialog(undefined)).toBe(false);
  });
});

describe("isNoteModeShortcut（#1076）", () => {
  const mod = USE_COMMAND_SHORTCUT ? { metaKey: true } : { ctrlKey: true };
  const options = { dialogOpen: false, editingOutsideNote: false };
  const event = keyEvent("E", { ...mod, shiftKey: true });
  test("Mod+Shift+E だけに一致し、Mod+E のコード書式を妨げない", () => {
    expect(isNoteModeShortcut(event, options)).toBe(true);
    expect(isNoteModeShortcut(keyEvent("e", mod), options)).toBe(false);
    expect(isNoteModeShortcut({ ...event, altKey: true }, options)).toBe(false);
    expect(isNoteModeShortcut({ ...event, key: "f" }, options)).toBe(false);
    expect(
      isNoteModeShortcut({ ...event, metaKey: true, ctrlKey: true }, options),
    ).toBe(false);
    expect(NOTE_MODE_SHORTCUT).toBe(
      USE_COMMAND_SHORTCUT ? "⌘⇧E" : "Ctrl+Shift+E",
    );
  });
  test("IME・長押し・消費済み・モーダル・ノート外の入力を抑止する", () => {
    for (const override of [
      { isComposing: true },
      { keyCode: 229 },
      { repeat: true },
      { defaultPrevented: true },
    ]) {
      expect(isNoteModeShortcut({ ...event, ...override }, options)).toBe(
        false,
      );
    }
    expect(isNoteModeShortcut(event, { ...options, dialogOpen: true })).toBe(
      false,
    );
    expect(
      isNoteModeShortcut(event, { ...options, editingOutsideNote: true }),
    ).toBe(false);
  });
});
