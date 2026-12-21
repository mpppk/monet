import { useLayoutEffect, useRef } from "react";

export type NoteModeTarget = {
  editing: boolean;
  toggle: (fromPalette?: boolean) => void;
};

// パレットにフォーカスを移す前に、最近操作した表示中のノートを選ぶ。
// カラムを閉じたり経路を切り替えたりした後は、隠れたノートを対象にしない。
const targets = new Map<HTMLElement, NoteModeTarget>();

export const currentNoteMode = () => {
  for (const [pane, target] of [...targets].reverse()) {
    if (pane.getClientRects().length && !pane.closest("[inert]")) return target;
  }
};

export const useNoteModeTarget = (target: NoteModeTarget) => {
  const controls = useRef<HTMLFieldSetElement>(null);
  const latest = useRef(target);
  useLayoutEffect(() => {
    latest.current = target;
  });
  useLayoutEffect(() => {
    const pane = controls.current?.closest<HTMLElement>("[data-note-pane]");
    if (!pane) return;
    const activate = () => {
      targets.delete(pane);
      targets.set(pane, {
        get editing() {
          return latest.current.editing;
        },
        toggle: () => latest.current.toggle(true),
      });
    };
    activate();
    pane.addEventListener("pointerdown", activate, true);
    pane.addEventListener("focusin", activate, true);
    return () => {
      targets.delete(pane);
      pane.removeEventListener("pointerdown", activate, true);
      pane.removeEventListener("focusin", activate, true);
    };
  }, []);
  return controls;
};
