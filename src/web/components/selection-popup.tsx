import { ChevronDown, FilePlus, TextQuote } from "lucide-react";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DiagramQuote, QuoteRange } from "../../chat/quote.ts";
import { listenForDiagram } from "../lib/diagram-quote.ts";
import { rangeToOffsets } from "../lib/quote-range.ts";
import { useColumnDocument } from "./column-window.tsx";
import { Button } from "./ui/button.tsx";

/** 選択範囲と、その画面上の位置（ポップアップを出す場所）。 */
export type TextSelection = {
  /** 選択範囲を含む要素の、attribute の値（回答のメッセージ id・Wiki ページの id）。 */
  sourceId: string;
  diagram?: DiagramQuote;
  dismiss?: () => void;
  modal?: Element | null;
  text: string;
  /** 回答の本文の中の位置（#239）。本文にかからない選択では undefined。 */
  range?: QuoteRange | undefined;
  rect: { top: number; bottom: number; left: number; right: number };
};

/**
 * container の中で、attribute を持つ 1 つの要素の中だけを対象にした選択範囲（#91）。
 * 選択が無い・複数の要素にまたがるときは undefined。スクロールしたら位置を取り直す。
 */
export const useTextSelection = (
  container: RefObject<HTMLElement | null>,
  attribute: string,
  enabled: boolean,
) => {
  const popupDocument = useColumnDocument();
  const [diagramSelection, setDiagramSelection] = useState<TextSelection>();
  const [selection, setSelection] = useState<TextSelection>();
  useEffect(() => {
    if (!enabled) {
      setSelection(undefined);
      return;
    }
    const owner = popupDocument ?? document;
    const stop = listenForDiagram(
      owner,
      container,
      attribute,
      setDiagramSelection,
    );
    const view = owner.defaultView ?? window;
    const update = () => {
      const current = owner.getSelection();
      const text = current?.toString() ?? "";
      if (
        current === null ||
        current.isCollapsed ||
        current.rangeCount === 0 ||
        text.trim() === ""
      ) {
        setSelection(undefined);
        return;
      }
      const sourceOf = (node: Node | null) =>
        (node?.nodeType === 1
          ? (node as Element)
          : node?.parentElement
        )?.closest(`[${attribute}]`);
      const anchor = sourceOf(current.anchorNode);
      const focus = sourceOf(current.focusNode);
      const sourceId = anchor?.getAttribute(attribute);
      if (
        anchor === undefined ||
        anchor === null ||
        anchor !== focus ||
        !container.current?.contains(anchor) ||
        sourceId === null ||
        sourceId === undefined
      ) {
        setSelection(undefined);
        return;
      }
      const domRange = current.getRangeAt(0);
      const { top, bottom, left, right } = domRange.getBoundingClientRect();
      setSelection({
        sourceId,
        text: text.replace(/\n{3,}/g, "\n\n").trim(),
        range: rangeToOffsets(anchor, domRange),
        rect: { top, bottom, left, right },
      });
    };
    owner.addEventListener("selectionchange", update);
    view.addEventListener("scroll", update, true);
    view.addEventListener("resize", update);
    return () => {
      stop();
      owner.removeEventListener("selectionchange", update);
      view.removeEventListener("scroll", update, true);
      view.removeEventListener("resize", update);
    };
  }, [enabled, container, attribute, popupDocument]);
  return diagramSelection ?? selection;
};

const POPUP_HEIGHT = 36;
const POPUP_GAP = 8;
const POPUP_WIDTH = 200;

/** ポップアップのボタン。onClick が無ければ押せない（title に理由を書く）。 */
export type SelectionAction = {
  onClick: (() => void) | undefined;
  title: string;
};

/** 「質問」で選ぶ、引用を添えて続ける先（#222）。 */
export type AskChoice = SelectionAction & { label: string };

/**
 * 選択範囲のすぐ上（上に余白が無ければ下）に出す操作（#121）。
 * askChoices があれば、「質問」を押すと続ける先のメニューを開く（#222）。
 */
export const SelectionPopup = ({
  selection,
  ask,
  askChoices,
  createPage,
  createPageChoices,
  createGraph,
}: {
  selection: TextSelection;
  /** 選んだ部分を引用して質問する。askChoices があるときは、押せるかどうかと説明だけを使う。 */
  ask: SelectionAction;
  /** 「質問」から選ぶ、引用を添えて続ける先。 */
  askChoices?: readonly AskChoice[] | undefined;
  /** 選んだ語句のノートを AI で作る。createPageChoices があるときは、押せるかどうかと説明だけを使う。 */
  createPage: SelectionAction;
  /** 「ノートを作成」から選ぶ作成先（#407）。 */
  createPageChoices?: readonly AskChoice[] | undefined;
  createGraph?: (() => void) | undefined;
}) => {
  const popupDocument = useColumnDocument();
  const [openMenu, setOpenMenu] = useState<"ask" | "createPage" | null>(null);
  const askMenuId = useId();
  const createPageMenuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  // 選択範囲が変わったら、メニューを閉じる
  const selectionKey = `${selection.sourceId}:${selection.text}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 選択範囲が変わったら閉じる
  useEffect(() => setOpenMenu(null), [selectionKey]);
  useEffect(() => {
    if (openMenu !== null) {
      menu.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus();
    }
  }, [openMenu]);
  const hasAskChoices = askChoices !== undefined && askChoices.length > 0;
  const hasCreatePageChoices =
    createPageChoices !== undefined && createPageChoices.length > 0;
  const { rect } = selection;
  const above = rect.top - POPUP_HEIGHT - POPUP_GAP;
  const top = above >= 56 ? above : rect.bottom + POPUP_GAP;
  const center = (rect.left + rect.right) / 2;
  const width = POPUP_WIDTH + (createGraph ? 90 : 0);
  const left = Math.max(
    8,
    Math.min(
      center - width / 2,
      (popupDocument?.defaultView ?? window).innerWidth - width - 8,
    ),
  );

  // 押したときに選択が外れないようにする
  const keepSelection = {
    onMouseDown: (event: { preventDefault: () => void }) =>
      event.preventDefault(),
    onPointerDown: (event: { preventDefault: () => void }) =>
      event.preventDefault(),
  };
  const activeMenu =
    openMenu === "ask" && hasAskChoices
      ? {
          id: askMenuId,
          label: "引用して続ける先",
          align: "left-0" as const,
          choices: askChoices,
        }
      : openMenu === "createPage" && hasCreatePageChoices
        ? {
            id: createPageMenuId,
            label: "ノートの作成先",
            align: "right-0" as const,
            choices: createPageChoices,
          }
        : undefined;
  const toolbar = (
    <div
      role="toolbar"
      aria-label="選択範囲の操作"
      className="fixed z-[60] flex items-center gap-1 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
      style={{ top, left }}
      {...keepSelection}
    >
      <Button
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs"
        disabled={
          hasAskChoices
            ? ask.onClick === undefined &&
              !askChoices.some((c) => c.onClick !== undefined)
            : ask.onClick === undefined
        }
        title={ask.title}
        {...(hasAskChoices
          ? {
              "aria-haspopup": "menu" as const,
              "aria-expanded": openMenu === "ask",
              "aria-controls": openMenu === "ask" ? askMenuId : undefined,
              onClick: () => setOpenMenu(openMenu === "ask" ? null : "ask"),
            }
          : {
              onClick: () => {
                ask.onClick?.();
                selection.dismiss?.();
              },
            })}
      >
        <TextQuote className="size-3.5" />
        質問
        {hasAskChoices && <ChevronDown className="size-3" aria-hidden />}
      </Button>
      {selection.diagram?.kind !== "edge" && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={
            hasCreatePageChoices
              ? createPage.onClick === undefined &&
                !createPageChoices.some((c) => c.onClick !== undefined)
              : createPage.onClick === undefined
          }
          title={createPage.title}
          {...(hasCreatePageChoices
            ? {
                "aria-haspopup": "menu" as const,
                "aria-expanded": openMenu === "createPage",
                "aria-controls":
                  openMenu === "createPage" ? createPageMenuId : undefined,
                onClick: () =>
                  setOpenMenu(openMenu === "createPage" ? null : "createPage"),
              }
            : {
                onClick: () => {
                  createPage.onClick?.();
                  selection.dismiss?.();
                },
              })}
        >
          <FilePlus className="size-3.5" />
          ノートを作成
          {hasCreatePageChoices && (
            <ChevronDown className="size-3" aria-hidden />
          )}
        </Button>
      )}
      {createGraph && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => {
            createGraph();
            selection.dismiss?.();
          }}
        >
          関係図を作成
        </Button>
      )}
      {activeMenu !== undefined && (
        <div
          ref={menu}
          id={activeMenu.id}
          role="menu"
          aria-label={activeMenu.label}
          className={`absolute top-full ${activeMenu.align} mt-1 flex w-max min-w-full flex-col rounded-lg border bg-popover p-1 text-popover-foreground shadow-md`}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setOpenMenu(null);
              return;
            }
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            const items = [
              ...(menu.current?.querySelectorAll<HTMLButtonElement>(
                "button:enabled",
              ) ?? []),
            ];
            const at = items.indexOf(
              (popupDocument ?? document).activeElement as HTMLButtonElement,
            );
            const next =
              event.key === "ArrowDown"
                ? (at + 1) % items.length
                : (at - 1 + items.length) % items.length;
            items[next]?.focus();
          }}
        >
          {activeMenu.choices.map((choice) => (
            <button
              key={choice.label}
              type="button"
              role="menuitem"
              className="rounded-md px-2 py-1.5 text-left text-xs outline-none hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50"
              disabled={choice.onClick === undefined}
              title={choice.title}
              onClick={() => {
                setOpenMenu(null);
                choice.onClick?.();
                selection.dismiss?.();
              }}
            >
              {choice.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
  return selection.modal
    ? createPortal(toolbar, selection.modal.ownerDocument.body)
    : toolbar;
};
