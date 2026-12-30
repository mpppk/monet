import { Slot } from "@radix-ui/react-slot";
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useColumnDocument } from "../column-window.tsx";

const VIEWPORT_MARGIN = 8;

/** ホバーまたはフォーカスで、画面内に収まるよう説明を表示する。 */
export const Tooltip = ({
  triggerContent,
  triggerClassName,
  asChild = false,
  enabled = true,
  describeTrigger = true,
  interactive = true,
  label,
  children,
  descriptionId,
}: {
  triggerContent: ReactNode;
  triggerClassName?: string | undefined;
  asChild?: boolean;
  enabled?: boolean;
  describeTrigger?: boolean;
  /** false にするとツールチップ自体でポインタ操作を遮らない（下の行を押せるようにする）。 */
  interactive?: boolean;
  label?: string | undefined;
  children: ReactNode;
  descriptionId?: string | undefined;
}) => {
  const portalDocument = useColumnDocument();
  const id = useId();
  const tooltipId = descriptionId ?? id;
  const trigger = useRef<HTMLButtonElement>(null);
  const tooltip = useRef<HTMLSpanElement>(null);
  const leave = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const open = enabled && (hovered || focused) && !dismissed;
  const Trigger = asChild ? Slot : "button";

  const enter = () => {
    clearTimeout(leave.current);
    setDismissed(false);
    setHovered(true);
  };
  const exit = () => {
    clearTimeout(leave.current);
    leave.current = setTimeout(() => setHovered(false), 150);
  };
  useEffect(() => () => clearTimeout(leave.current), []);

  useLayoutEffect(() => {
    const view = (portalDocument ?? trigger.current?.ownerDocument)
      ?.defaultView;
    if (!open || view == null) return;
    const place = () => {
      if (trigger.current === null || tooltip.current === null) return;
      const anchor = trigger.current.getBoundingClientRect();
      const panel = tooltip.current;
      const { height, width } = panel.getBoundingClientRect();
      const scroller = trigger.current.closest('[role="dialog"]');
      const clip = scroller?.getBoundingClientRect();
      panel.style.visibility =
        clip !== undefined &&
        (anchor.bottom <= clip.top || anchor.top >= clip.bottom)
          ? "hidden"
          : "visible";
      const left = Math.max(
        VIEWPORT_MARGIN,
        Math.min(anchor.left, view.innerWidth - width - VIEWPORT_MARGIN),
      );
      const below = anchor.bottom + VIEWPORT_MARGIN;
      const top =
        below + height <= view.innerHeight - VIEWPORT_MARGIN
          ? below
          : Math.max(VIEWPORT_MARGIN, anchor.top - height - VIEWPORT_MARGIN);
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
    };
    place();
    const observer = new view.ResizeObserver(place);
    if (trigger.current !== null) observer.observe(trigger.current);
    if (tooltip.current !== null) observer.observe(tooltip.current);
    view.addEventListener("resize", place);
    view.addEventListener("scroll", place, true);
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      // 背後のツールチップは、手前のダイアログの Esc を奪わない（#926）。
      const dialog =
        event.target instanceof view.Element
          ? event.target.closest('[role="dialog"]')
          : null;
      if (dialog && !dialog.contains(trigger.current)) {
        setDismissed(true);
        return;
      }
      event.stopPropagation();
      event.preventDefault();
      setDismissed(true);
    };
    view.addEventListener("keydown", dismiss, true);
    return () => {
      observer.disconnect();
      view.removeEventListener("resize", place);
      view.removeEventListener("scroll", place, true);
      view.removeEventListener("keydown", dismiss, true);
    };
  }, [open, portalDocument]);

  return (
    <>
      <Trigger
        ref={trigger}
        type="button"
        aria-label={label}
        aria-describedby={enabled && describeTrigger ? tooltipId : undefined}
        className={triggerClassName}
        onMouseEnter={enter}
        onMouseLeave={exit}
        onFocus={() => {
          setFocused(true);
          setDismissed(false);
        }}
        onBlur={() => setFocused(false)}
        onClick={() => setDismissed(false)}
      >
        {triggerContent}
      </Trigger>
      {open ? (
        createPortal(
          <span
            id={tooltipId}
            ref={tooltip}
            role="tooltip"
            className={`${interactive ? "pointer-events-auto" : "pointer-events-none"} fixed z-[60] max-h-[calc(100dvh-1rem)] w-max max-w-[min(22rem,calc(100vw-1rem))] overflow-y-auto whitespace-normal [overflow-wrap:anywhere] rounded-md border bg-popover px-3 py-2 text-left font-normal text-popover-foreground text-sm shadow-lg`}
            onMouseEnter={interactive ? enter : undefined}
            onMouseLeave={interactive ? exit : undefined}
          >
            {children}
          </span>,
          // popover は最前面に出るので、その中の説明は中に置かないと後ろに隠れる
          trigger.current?.closest<HTMLElement>("[popover]") ??
            (portalDocument ?? document).body,
        )
      ) : enabled && describeTrigger ? (
        <span id={tooltipId} hidden>
          {children}
        </span>
      ) : null}
    </>
  );
};
