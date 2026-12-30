import { type RefObject, useLayoutEffect } from "react";
import { useColumnDocument } from "../column-window.tsx";

const VIEWPORT_MARGIN = 8;
const GAP = 4;

/**
 * position: fixed の panel を anchor の下（入らなければ上）に置き、画面の内側に収める。
 * スクロールする低い一覧の中から開いても枠で切れないよう、popover として最前面に出す。
 */
export const useAnchored = (
  enabled: boolean,
  anchor: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>,
  align: "start" | "end",
) => {
  const columnDocument = useColumnDocument();
  useLayoutEffect(() => {
    const view = (columnDocument ?? anchor.current?.ownerDocument)?.defaultView;
    if (!enabled || !view || !anchor.current || !panel.current) return;
    // container-type のある祖先が fixed の基準になるブラウザでも、popover なら画面が基準になる
    if (typeof panel.current.showPopover === "function") {
      panel.current.popover = "manual";
      if (!panel.current.matches(":popover-open")) panel.current.showPopover();
    }
    const place = () => {
      if (!anchor.current || !panel.current) return;
      const from = anchor.current.getBoundingClientRect();
      const { width, height } = panel.current.getBoundingClientRect();
      const left = align === "start" ? from.left : from.right - width;
      const below = from.bottom + GAP;
      const top =
        below + height <= view.innerHeight - VIEWPORT_MARGIN
          ? below
          : from.top - height - GAP;
      const clamp = (value: number, size: number, max: number) =>
        Math.max(
          VIEWPORT_MARGIN,
          Math.min(value, max - size - VIEWPORT_MARGIN),
        );
      const { style } = panel.current;
      const x = clamp(left, width, view.innerWidth);
      const y = clamp(top, height, view.innerHeight);
      style.left = `${x}px`;
      style.top = `${y}px`;
      // popover が無く、祖先を基準に置かれたときは、ずれた分を戻す
      const placed = panel.current.getBoundingClientRect();
      style.left = `${x + x - placed.left}px`;
      style.top = `${y + y - placed.top}px`;
    };
    place();
    const observer = new view.ResizeObserver(place);
    observer.observe(anchor.current);
    observer.observe(panel.current);
    view.addEventListener("resize", place);
    view.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      view.removeEventListener("resize", place);
      view.removeEventListener("scroll", place, true);
    };
  }, [enabled, anchor, panel, align, columnDocument]);
};
