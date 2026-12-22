import { useLayoutEffect, useRef } from "react";
import {
  hasOpenDialog,
  isNoteModeShortcut,
  isTextInputTarget,
} from "./shortcut.ts";

export type NoteModeTarget = {
  editing: boolean;
  toggle: (fromPalette?: boolean) => void;
};

// パレットにフォーカスを移す前に、最近操作した同じウィンドウの表示中ノートを選ぶ。
// カラムを閉じたり経路を切り替えたりした後は、隠れたノートを対象にしない。
const targets = new Map<HTMLElement, NoteModeTarget>();

const visibleIn = (pane: HTMLElement, doc: Document) =>
  pane.ownerDocument === doc &&
  pane.isConnected &&
  pane.getClientRects().length > 0 &&
  pane.closest("[inert], [hidden]") === null;

const currentNotePane = (doc: Document) => {
  for (const [pane] of [...targets].reverse()) {
    if (visibleIn(pane, doc)) return pane;
  }
};

export const currentNoteMode = (
  doc: Document = document,
): NoteModeTarget | undefined => {
  const pane = currentNotePane(doc);
  return pane === undefined ? undefined : targets.get(pane);
};

// ウィンドウごとに一つだけ、キーを実際に使ったエディターなどより後で受ける。
// 別ウィンドウへカラムを移すと ownerDocument が変わるため登録先も移す。
const listeners = new Map<
  Document,
  { users: number; keydown: (event: KeyboardEvent) => void }
>();
const registerShortcut = (doc: Document) => {
  const existing = listeners.get(doc);
  if (existing !== undefined) {
    existing.users += 1;
  } else {
    const keydown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "e" || !event.shiftKey) return;
      const pane = currentNotePane(doc);
      if (pane === undefined) return;
      // 別ウィンドウの DOM は元の window.Element の instanceof に合致しない。
      const outsideTextInput = (element: EventTarget | null) => {
        const node = element as HTMLElement | null;
        return (
          node !== null &&
          node.nodeType === 1 &&
          !pane.contains(node) &&
          isTextInputTarget(node)
        );
      };
      if (
        !isNoteModeShortcut(event, {
          dialogOpen: hasOpenDialog(doc),
          editingOutsideNote:
            outsideTextInput(event.target) ||
            outsideTextInput(doc.activeElement),
        })
      )
        return;
      const target = targets.get(pane);
      if (target === undefined) return;
      event.preventDefault();
      target.toggle();
    };
    listeners.set(doc, { users: 1, keydown });
    doc.defaultView?.addEventListener("keydown", keydown);
  }
  return () => {
    const entry = listeners.get(doc);
    if (entry === undefined) return;
    entry.users -= 1;
    if (entry.users !== 0) return;
    doc.defaultView?.removeEventListener("keydown", entry.keydown);
    listeners.delete(doc);
  };
};

export const useNoteModeTarget = (
  target: NoteModeTarget,
  columnDocument?: Document,
) => {
  const controls = useRef<HTMLFieldSetElement>(null);
  const latest = useRef(target);
  useLayoutEffect(() => {
    latest.current = target;
  });
  useLayoutEffect(() => {
    const pane = controls.current?.closest<HTMLElement>("[data-note-pane]");
    if (!pane) return;
    const doc = columnDocument ?? pane.ownerDocument;
    const entry: NoteModeTarget = {
      get editing() {
        return latest.current.editing;
      },
      toggle: () => {
        if (visibleIn(pane, doc) && targets.get(pane) === entry)
          latest.current.toggle(true);
      },
    };
    const activate = () => {
      targets.delete(pane);
      targets.set(pane, entry);
    };
    activate();
    const unregister = registerShortcut(doc);
    pane.addEventListener("pointerdown", activate, true);
    pane.addEventListener("focusin", activate, true);
    return () => {
      targets.delete(pane);
      unregister();
      pane.removeEventListener("pointerdown", activate, true);
      pane.removeEventListener("focusin", activate, true);
    };
    // カラムの popout/復帰時は、同じ DOM が別 document へ移動する。
  }, [columnDocument]);
  return controls;
};
