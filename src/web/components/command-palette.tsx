import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ChevronRight, Search } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  filterCommands,
  type PaletteCommand,
  paletteStep,
} from "../lib/commands.ts";
import {
  hasShortcutModifier,
  MODIFIER_LABEL,
  USE_COMMAND_SHORTCUT,
} from "../lib/shortcut.ts";
import { cn } from "../lib/utils.ts";

export type CommandItem = PaletteCommand & {
  icon: ReactNode;
  recommended?: boolean;
  /**
   * 選ぶと、パレットを閉じずにこの一覧（2 段目）に切り替える（#476）。run は使わない。
   * 2 段目でも同じように絞り込み・上下キー・Enter で選び、入力が空のときの Backspace で戻る。Esc はパレットを閉じる（#555）。
   * 2 段目の候補も submenu を持てる（AI を選んでからモデルを選ぶなど。#554）。
   */
  submenu?: CommandSubmenu;
};

/** パレットの 2 段目の一覧（#476。所属タスクの変更の移動先など）。 */
export type CommandSubmenu = {
  /** 検索欄の案内（例: 移動先のタスク名・環境名を入力）。 */
  placeholder: string;
  /** 選択によって変わる対象・範囲などを一覧の上に表示する。 */
  description?: string;
  items: readonly CommandItem[];
  searchItems?: readonly CommandItem[];
  initialIndex?: number;
  onOpen?: () => void;
};

/**
 * 日本語入力の変換に使われたキー操作か（変換を確定する Enter・取り消す Esc を含む）。
 * WebKit（macOS アプリ・Safari）は compositionend のあとに keydown を送るので、確定の Enter は
 * isComposing が false になる。IME が処理したキーは keyCode が 229 になることで見分ける。
 */
const isImeEvent = (event: globalThis.KeyboardEvent): boolean =>
  event.isComposing || event.keyCode === 229;

/**
 * コマンドパレット（⌘K / Ctrl+K、#243）。操作名で絞り込み、上下キー（macOS では Ctrl+P／Ctrl+N も。#396）で
 * 選んで Enter で実行する。
 * 実行するとパレットを閉じてから操作を始める（操作の移したフォーカスを奪わない）。
 * 何もせずに閉じたら、開く前にフォーカスしていた入力欄などに戻る。
 * submenu を持つ操作は、選ぶとパレットの中で 2 段目の一覧に切り替える（#476）。
 */
export const CommandPalette = ({
  open,
  onOpenChange,
  commands,
  initialSubmenu,
  ownerDocument = document,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: readonly CommandItem[];
  /**
   * 開いたときに、この id の操作の 2 段目の一覧を直接出す（#510。ヘッダーの「…」から「所属タスクを変更」を選んだとき）。
   * このときは 1 段目に戻らず、Esc でパレットを閉じる。
   */
  initialSubmenu?: string | undefined;
  ownerDocument?: Document | undefined;
}) => {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  /** 開いている 2 段目以降の一覧の元の操作（#476・#554）。浅い順。1 段目なら空。 */
  const [pathIds, setPathIds] = useState<readonly string[]>([]);
  const path: CommandItem[] = [];
  let items = commands;
  for (const id of pathIds) {
    const item = items.find((command) => command.id === id);
    if (item?.submenu === undefined) break;
    path.push(item);
    items = item.submenu.items;
  }
  const parent = path.at(-1);
  /** 2 段目の一覧を直接開いたか（#510）。そのときは 1 段目に戻らない。 */
  const [direct, setDirect] = useState(false);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  /** 閉じたあとに実行する操作。 */
  const pending = useRef<CommandItem | undefined>(undefined);
  /** 開く前にフォーカスしていた要素（何もせずに閉じたら戻す）。 */
  const returnTo = useRef<HTMLElement | null>(null);
  const filtered = filterCommands(
    query.trim() ? (parent?.submenu?.searchItems ?? items) : items,
    query,
  );
  const matched = [
    ...filtered.filter((command) => command.recommended === true),
    ...filtered.filter((command) => command.recommended !== true),
  ];
  const current = matched[Math.min(active, matched.length - 1)];

  // 開いた時点の一覧から 2 段目を選ぶ。一覧は描画のたびに作り直すので、依存には入れない
  // biome-ignore lint/correctness/useExhaustiveDependencies: 開いたときだけ決める
  useEffect(() => {
    if (!open) return;
    setQuery("");
    const initial =
      initialSubmenu === undefined
        ? undefined
        : commands.find(
            (command) =>
              command.id === initialSubmenu &&
              command.submenu !== undefined &&
              command.disabled !== true,
          );
    setActive(initial?.submenu?.initialIndex ?? 0);
    setPathIds(initial === undefined ? [] : [initial.id]);
    initial?.submenu?.onOpen?.();
    setDirect(initial !== undefined);
  }, [open, initialSubmenu]);

  /** 直接開いた 2 段目（#510）にいるか。そこからは 1 段目に戻らない。 */
  const atDirectRoot = direct && path.length === 1;

  /** 1 つ浅い一覧に戻る。元の操作を選んだ状態にする。 */
  const back = () => {
    if (parent === undefined) return;
    if (atDirectRoot) {
      onOpenChange(false);
      return;
    }
    const rest = path.slice(0, -1);
    setPathIds(rest.map(({ id }) => id));
    setQuery("");
    // 一覧は作り直されることがある（ポーリングでの更新など）ので、同じ id の操作を探す
    const siblings = rest.at(-1)?.submenu?.items ?? commands;
    setActive(
      Math.max(
        0,
        siblings.findIndex((command) => command.id === parent.id),
      ),
    );
  };

  // 選んでいる候補が見えるようにする
  useEffect(() => {
    if (current === undefined) return;
    // ID は外部由来の列識別子（JSON 由来の引用符など）を含むので、
    // CSS セレクタとして解釈せず文字列の完全一致で選ぶ。
    Array.from(
      list.current?.querySelectorAll<HTMLElement>("[data-command-id]") ?? [],
    )
      .find((option) => option.dataset.commandId === current.id)
      ?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const run = (command: CommandItem) => {
    if (command.disabled === true) return;
    if (command.submenu !== undefined) {
      setPathIds([...path.map(({ id }) => id), command.id]);
      command.submenu.onOpen?.();
      setQuery("");
      setActive(command.submenu.initialIndex ?? 0);
      // クリックで選んでも、続けて候補を絞り込めるよう検索欄に戻す
      input.current?.focus();
      return;
    }
    pending.current = command;
    onOpenChange(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeEvent(event.nativeEvent)) return;
    // Esc は（ほかの処理より先に）パレットで受けて、1 回で閉じる（#398）。2 段目でも 1 段目に戻らずに閉じる（#555）
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      return;
    }
    // 2 段目以降で入力が空なら、Backspace で 1 つ浅い一覧に戻る（#476）。直接開いた 2 段目（#510）では何もしない
    if (
      event.key === "Backspace" &&
      parent !== undefined &&
      !atDirectRoot &&
      query === ""
    ) {
      event.preventDefault();
      back();
      return;
    }
    // 上下矢印キーと、macOS の Ctrl+P／Ctrl+N（#396）。検索文字列はそのまま
    const nextThread =
      parent?.id === "recent-threads" &&
      hasShortcutModifier(event) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "p";
    const step = nextThread
      ? 1
      : paletteStep(
          {
            key: event.key,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            altKey: event.altKey,
            shiftKey: event.shiftKey,
            isComposing: event.nativeEvent.isComposing,
          },
          USE_COMMAND_SHORTCUT,
        );
    if (step !== undefined) {
      event.preventDefault();
      if (matched.length === 0) return;
      const index = current === undefined ? -1 : matched.indexOf(current);
      setActive((index + step + matched.length) % matched.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (current !== undefined) run(current);
    }
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal container={ownerDocument.body}>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          data-command-palette=""
          className="fixed top-[15vh] left-1/2 z-50 flex w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-lg border bg-background shadow-xl"
          onEscapeKeyDown={(event) => {
            // 日本語入力の変換中の Esc は、変換の取り消しに使う（パレットは閉じない。#398）
            if (isImeEvent(event)) {
              event.preventDefault();
              return;
            }
            // 2 段目でもそのまま閉じる（#555。1 段目に戻るのは、入力が空のときの Backspace）
            // 背後の画面（絞り込みのパネルなど）に同じ Esc を伝えない。1 回で閉じる
            event.stopPropagation();
          }}
          onOpenAutoFocus={(event) => {
            // 検索欄に移る前に、元の場所を覚えておく
            returnTo.current =
              ownerDocument.activeElement?.nodeType === 1
                ? (ownerDocument.activeElement as HTMLElement)
                : null;
            // Radix の既定フォーカスは元の document を参照する場合がある。
            if (ownerDocument !== document) {
              event.preventDefault();
              input.current?.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            // 開くボタンが無いので、Radix の既定（開くボタンに戻す）は使わない
            event.preventDefault();
            const command = pending.current;
            const previous = returnTo.current;
            pending.current = undefined;
            returnTo.current = null;
            if (command === undefined) {
              if (previous?.isConnected === true) previous.focus();
              return;
            }
            // 実行した操作がフォーカスを移すので、ふつうは開く前の場所には戻さない
            command.run();
            if (
              command.returnFocus === true &&
              previous?.isConnected === true
            ) {
              previous.focus();
            }
          }}
        >
          <DialogPrimitive.Title className="sr-only">
            コマンドパレット
          </DialogPrimitive.Title>
          <div className="flex items-center gap-2 border-b px-3">
            <Search
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            {path.map((item) => (
              <span
                key={item.id}
                data-palette-parent
                className="flex min-w-0 shrink items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-xs"
              >
                <span className="truncate">{item.label}</span>
                <ChevronRight aria-hidden className="size-3 shrink-0" />
              </span>
            ))}
            <input
              ref={input}
              type="text"
              role="combobox"
              aria-label={
                parent === undefined
                  ? "コマンドを検索"
                  : `${parent.label}: 候補を検索`
              }
              aria-expanded
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={
                current === undefined ? undefined : `${listId}-${current.id}`
              }
              placeholder={
                parent?.submenu?.placeholder ?? "操作名を入力（例: タスク）"
              }
              className="h-11 min-w-0 flex-1 bg-transparent text-sm outline-none"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
            />
            <kbd className="shrink-0 rounded border px-1.5 text-[10px] text-muted-foreground">
              Esc
            </kbd>
          </div>
          {parent?.submenu?.description !== undefined && (
            <p className="border-b px-3 py-2 text-muted-foreground text-xs">
              {parent.submenu.description}
            </p>
          )}
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label={parent === undefined ? "コマンド" : parent.label}
            className="flex max-h-80 flex-col gap-0.5 overflow-y-auto p-1"
          >
            {matched.map((command, index) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: キー操作は検索欄（combobox）で受ける
              <div
                key={command.id}
                tabIndex={-1}
                id={`${listId}-${command.id}`}
                role="option"
                data-command-id={command.id}
                aria-selected={command === current}
                aria-disabled={command.disabled === true ? true : undefined}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm",
                  command === current && "bg-accent text-accent-foreground",
                  command.recommended !== true &&
                    matched[index - 1]?.recommended === true &&
                    "mt-1 border-t border-border",
                  command.disabled === true &&
                    "cursor-not-allowed text-muted-foreground opacity-50",
                )}
                onPointerMove={() => setActive(matched.indexOf(command))}
                onClick={() => run(command)}
              >
                <span
                  aria-hidden
                  className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4"
                >
                  {command.icon}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {command.label}
                  {/* 読み上げで操作名と補足がつながらないよう、区切りを入れる */}
                  {command.detail !== undefined && " "}
                  {command.detail !== undefined && (
                    <span
                      data-command-detail
                      title={command.recommended ? command.detail : undefined}
                      className="ml-1 text-muted-foreground text-xs"
                    >
                      {command.detail}
                    </span>
                  )}
                </span>
                {command.recommended === true && (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-muted-foreground text-xs">
                    推奨
                  </span>
                )}
                {command.shortcut !== undefined && (
                  <kbd className="shrink-0 text-muted-foreground text-xs">
                    {command.shortcut}
                  </kbd>
                )}
                {command.submenu !== undefined && (
                  <ChevronRight
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                )}
              </div>
            ))}
          </div>
          {matched.length === 0 && (
            <p
              className="px-3 pb-3 text-muted-foreground text-sm"
              role="status"
            >
              {query.trim() === ""
                ? `${parent === undefined ? "操作" : "候補"}はありません。`
                : `「${query}」に一致する${parent === undefined ? "操作" : "候補"}はありません。`}
            </p>
          )}
          <p className="border-t px-3 py-1.5 text-muted-foreground text-xs">
            {USE_COMMAND_SHORTCUT ? "↑↓・Ctrl+P／Ctrl+N" : "↑↓"} で選択・Enter
            で
            {parent === undefined
              ? "実行"
              : atDirectRoot
                ? "決定・Esc で閉じる"
                : "決定・Backspace で戻る・Esc で閉じる"}
            ・{MODIFIER_LABEL}K で開閉
          </p>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};
