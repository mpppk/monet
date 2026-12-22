import { useLayoutEffect, useRef } from "react";
import { hasShortcutModifier } from "./shortcut.ts";

type Entry = { title: () => string; open: (focus: HTMLElement) => void };
export type NoteGraphTarget = { title: string; open: () => void };
export const NOTE_GRAPH_POPUP_PALETTE = "monet:note-graph-popup-palette";

// 関係図の常設ボタンは置かず、実際に表示されているノートのカラムを記録する。
const targets = new Map<HTMLElement, Entry>();
const visible = (pane: HTMLElement, doc: Document) =>
  pane.ownerDocument === doc &&
  pane.isConnected &&
  pane.getClientRects().length > 0 &&
  pane.closest("[hidden], [inert]") === null;

export const currentNoteGraph = (
  doc: Document = document,
): NoteGraphTarget | undefined => {
  const active = doc.activeElement as HTMLElement | null;
  const entries = [...targets].reverse().filter(([pane]) => visible(pane, doc));
  const match = entries.find(([pane]) => pane.contains(active)) ?? entries[0];
  if (match === undefined) return;
  const [pane, entry] = match;
  const focus = active !== null && pane.contains(active) ? active : pane;
  return {
    title: entry.title(),
    open: () => {
      if (visible(pane, doc) && targets.get(pane) === entry) entry.open(focus);
    },
  };
};

export const useNoteGraphTarget = (
  target: { title: string; open: (focus: HTMLElement) => void },
  columnDocument?: Document,
) => {
  const marker = useRef<HTMLSpanElement>(null);
  const latest = useRef(target);
  useLayoutEffect(() => {
    latest.current = target;
  });
  useLayoutEffect(() => {
    const pane = marker.current?.closest<HTMLElement>("[data-note-pane]");
    if (pane === null || pane === undefined) return;
    const doc = columnDocument ?? pane.ownerDocument;
    const entry: Entry = {
      title: () => latest.current.title,
      open: (focus) => latest.current.open(focus),
    };
    const activate = () => {
      targets.delete(pane);
      targets.set(pane, entry);
    };
    activate();
    pane.addEventListener("pointerdown", activate, true);
    pane.addEventListener("focusin", activate, true);
    // 別ウィンドウではその document にパレットを出す。元画面のノートに誤って適用しない。
    const popupKey = (event: KeyboardEvent) => {
      if (
        doc === document ||
        !visible(pane, doc) ||
        !hasShortcutModifier(event) ||
        event.key.toLowerCase() !== "k" ||
        event.shiftKey ||
        event.altKey ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        doc.querySelector('[role="dialog"]:not([data-command-palette])')
      )
        return;
      event.preventDefault();
      window.dispatchEvent(
        new CustomEvent(NOTE_GRAPH_POPUP_PALETTE, { detail: doc }),
      );
    };
    doc.defaultView?.addEventListener("keydown", popupKey);
    return () => {
      if (targets.get(pane) === entry) targets.delete(pane);
      pane.removeEventListener("pointerdown", activate, true);
      pane.removeEventListener("focusin", activate, true);
      doc.defaultView?.removeEventListener("keydown", popupKey);
    };
  }, [columnDocument]);
  return marker;
};
