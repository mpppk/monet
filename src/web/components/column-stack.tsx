import { Check, ChevronDown, GitBranch, Network } from "lucide-react";
import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type ColumnOrigin,
  originColorOf,
  paintOrigins,
} from "../lib/column-origin.ts";
import {
  clampCommonColumnWidth,
  columnResizeRange,
  commonColumnWidthRange,
  commonColumnWidths,
  fitColumnWidths,
  initialCommonColumnWidth,
  registerColumnWidthAdjustment,
  resizeAdjacentColumns,
} from "../lib/column-widths.ts";
import { MAIN_COLUMN } from "../lib/columns.ts";
import {
  MIN_SIDE_PANEL_WIDTH,
  useElementWidth,
  useReserveMainWidth,
  useSidePanelWidth,
} from "../lib/side-panel-width.ts";
import { cn } from "../lib/utils.ts";
import { ColumnWindow, useDetachedColumns } from "./column-window.tsx";
import { PaneResizer } from "./pane-resizer.tsx";
import { PathGraphDialog, type PathGraphItem } from "./path-graph.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { DropdownMenu } from "./ui/dropdown-menu.tsx";

/** 狭い画面（メインとカラムを 1 列ずつ表示する、Tailwind の lg 未満）か。 */
const NARROW_QUERY = "(max-width: 1023.98px)";
const useNarrow = () => {
  const [narrow, setNarrow] = useState(
    () => window.matchMedia(NARROW_QUERY).matches,
  );
  useEffect(() => {
    const query = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return narrow;
};

/** 右側のカラムの左端に置く、幅を変えるハンドル（#209）。狭い画面で 1 列ずつ表示するときは出さない。 */
export const SidePanelResizer = (props: {
  width: number;
  min: number;
  max: number;
  onResize: (width: number) => void;
  onCommit: (width: number) => void;
}) => (
  <PaneResizer
    side="right"
    label="右側のペインの幅"
    title="ドラッグして右側のペインの幅を変える（←→ キーでも変えられます）"
    className="max-lg:hidden"
    {...props}
  />
);

/** 同じカラムから開いた別の経路（#254）。 */
export type ColumnPaths = {
  /** 同じカラムから開いたカラム（開いた順）。 */
  options: readonly { key: string; label: string }[];
  onSwitch: (key: string) => void;
  /** 経路のグラフ（#351・#644）。あれば、切り替えのメニューに「グラフで表示」を出す。 */
  graph?:
    | {
        items: readonly PathGraphItem[];
        /** そのカラムまでの経路に切り替えて、そのカラムまでスクロールする。 */
        onSelect: (key: string) => void;
      }
    | {
        /** 親側が統一グラフを開くときのコールバック（#644）。 */
        onOpen: () => void;
      };
};

/** カラムの上に出す、経路の切り替え（#254）。同じカラムから別のものを開いていると出る。 */
const PathSwitcher = ({
  paths,
  current,
}: {
  paths: ColumnPaths;
  current: string;
}) => {
  const index = paths.options.findIndex((option) => option.key === current);
  const [graphOpen, setGraphOpen] = useState(false);
  const { graph } = paths;
  const openGraph = () => {
    if (graph === undefined) return;
    if ("onOpen" in graph) graph.onOpen();
    else setGraphOpen(true);
  };
  return (
    <div
      data-path-switcher
      className="flex shrink-0 items-center gap-1 border-b bg-muted/40 px-3 py-0.5 text-muted-foreground text-xs lg:border-l"
    >
      <GitBranch aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        経路 {index + 1} / {paths.options.length}
        （同じところから開いた別の経路があります）
      </span>
      <DropdownMenu
        label="別の経路に切り替える"
        icon={<ChevronDown className="size-3.5" />}
        triggerClassName="size-6"
        items={[
          ...paths.options.map((option, i) => ({
            label: `${i + 1}. ${option.label}`,
            icon: option.key === current ? <Check /> : <span />,
            disabled: option.key === current,
            onSelect: () => paths.onSwitch(option.key),
          })),
          ...(graph === undefined
            ? []
            : [
                {
                  label: "グラフで表示",
                  icon: <Network />,
                  separatorBefore: true,
                  onSelect: openGraph,
                },
              ]),
        ]}
      />
      {graph !== undefined && !("onOpen" in graph) && (
        <PathGraphDialog
          open={graphOpen}
          onOpenChange={setGraphOpen}
          items={graph.items}
          current={current}
          onSelect={graph.onSelect}
        />
      )}
    </div>
  );
};

/**
 * カラムの色（#267）。元のカラムの中の起点にも同じ色を付けるので、
 * 複数のカラムを開いていても、どの起点がどのカラムかを見分けられる（番号は出さない。#299）。
 */
const OriginMarker = ({ position }: { position: number }) => (
  <span
    aria-hidden
    data-column-origin-bar={originColorOf(position)}
    className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5"
  />
);

/** 見出しを一時的に強調する（すでに開いているカラムを開き直したとき）。 */
const HIGHLIGHT_CLASS =
  "data-[highlighted]:[&>*>header]:bg-amber-500/20 data-[highlighted]:ring-2 data-[highlighted]:ring-amber-400 data-[highlighted]:ring-inset";

type MultiLayout = { mode: "fit" | "fixed"; widths: number[] };
type WidthPreview = {
  key: string;
  scrollLeft: number;
  kind: "original" | "fixed" | "auto";
  value: number;
};

/**
 * メインと、その右に開くカラム（#248）。
 *
 * - 広い画面: 3 列以上では表示領域を等分し、最小幅を保てないときだけ横スクロールでたどる。
 *   境界のハンドルで隣接カラムの幅を変えられる（#209・#1022）。
 * - 狭い画面: 1 列ずつ画面の幅で並べ、横スワイプで移る（スクロールスナップ）
 *
 * カラムは消さずに並べるので、スクロールしても読んでいた位置・下書き・回答の生成はそのまま。
 * 別の経路（#254）のカラムも、見えないようにして描画したまま残すので、切り替えるとそのまま戻る。
 * DOM の並びは開いた順のままにし（入れ替えるとスクロール位置が失われるため）、表示の順は CSS の order で決める。
 */
export const ColumnStack = ({
  main,
  columns,
  reveal,
  highlight,
  onColumnActivate,
  className,
  mainClassName,
  reserveMainWidth = MIN_SIDE_PANEL_WIDTH,
  mainWindowTitle,
  mainChatPopout,
}: {
  /** 1 列目（メインのチャット・Wiki のノート）。 */
  main: ReactNode;
  mainWindowTitle?: string | undefined;
  mainChatPopout?: boolean | undefined;
  /**
   * カラム（開いた順）。position は表示している経路での位置（0 がメインのすぐ右）で、
   * undefined なら別の経路として隠す。paths があれば、カラムの上に経路の切り替えを出す。
   */
  columns: readonly {
    key: string;
    node: ReactNode;
    windowTitle?: string | undefined;
    sideChatPopout?: boolean | undefined;
    position: number | undefined;
    paths?: ColumnPaths | undefined;
    /** 開いた起点（#267）。表示している間、元のカラムの中で強調し、カラムにも同じ色を付ける。 */
    origin?: ColumnOrigin | undefined;
  }[];
  /** スクロールして見せるカラム。 */
  reveal: { key: string; nonce: number } | undefined;
  /** 見出しを強調しているカラム。 */
  highlight: string | undefined;
  /** 操作中（クリック・フォーカス）のカラムが変わったときに呼ぶ（#644）。 */
  onColumnActivate?: ((key: string) => void) | undefined;
  className?: string;
  mainClassName?: string;
  /** カラムを開いている間、左サイドバーを広げても残しておく幅。 */
  reserveMainWidth?: number;
}) => {
  const detached = useDetachedColumns();
  const container = useRef<HTMLDivElement>(null);
  const containerWidth = useElementWidth(container);
  const refs = useRef(new Map<string, HTMLElement>());
  const visibleKeys = columns
    .filter(
      (column) => column.position !== undefined && !detached?.has(column.key),
    )
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((column) => column.key);
  const visible = new Set(visibleKeys);
  // 1～2 カラム時の幅の設定は、複数カラムでの一時的な調整とは独立させる。
  const sidePanel = useSidePanelWidth(containerWidth);
  const layoutKey = JSON.stringify(visibleKeys);
  const [multiResize, setMultiResize] = useState(
    new Map<string, MultiLayout>(),
  );
  const [widthPreview, setWidthPreview] = useState<WidthPreview>();
  const restoreScroll = useRef<{ key: string; left: number } | undefined>(
    undefined,
  );
  const multi = visible.size >= 2;
  const adjustment = multiResize.get(layoutKey);
  const count = visible.size + 1;
  const currentWidths = multi
    ? adjustment?.mode === "fixed"
      ? adjustment.widths
      : fitColumnWidths(containerWidth, count, adjustment?.widths)
    : undefined;
  const preview = widthPreview?.key === layoutKey ? widthPreview : undefined;
  const largestCurrentWidth = Math.max(0, ...(currentWidths ?? []));
  const sliderRange = commonColumnWidthRange(
    containerWidth,
    largestCurrentWidth,
  );
  const sliderValue = clampCommonColumnWidth(
    containerWidth,
    preview?.value ?? sliderRange.min,
    largestCurrentWidth,
  );
  const multiWidths =
    preview?.kind === "auto"
      ? fitColumnWidths(containerWidth, count)
      : preview?.kind === "fixed"
        ? commonColumnWidths(
            containerWidth,
            count,
            sliderValue,
            largestCurrentWidth,
          )
        : currentWidths;
  const saveMultiLayout = (next: MultiLayout | undefined) => {
    setMultiResize((previous) => {
      const updated = new Map(previous);
      if (next === undefined) updated.delete(layoutKey);
      else updated.set(layoutKey, next);
      return updated;
    });
  };
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const open = visible.size > 0;
  /**
   * 見ているカラム（最後に開いた・選び直したカラムか、狭い画面でスワイプして移ったカラム）。
   * 狭い画面（1 列ずつの表示）で幅が変わったら、このカラムに合わせ直す。
   */
  const viewing = useRef<string>(MAIN_COLUMN);
  const revealedNonce = useRef<number | undefined>(undefined);
  if (reveal !== undefined && reveal.nonce !== revealedNonce.current) {
    revealedNonce.current = reveal.nonce;
    viewing.current = reveal.key;
  }
  const narrow = useNarrow();
  const canAdjustWidths =
    !narrow && currentWidths !== undefined && !detached?.has(MAIN_COLUMN);
  const cancelPreview = () => {
    if (widthPreview === undefined) return;
    restoreScroll.current = {
      key: widthPreview.key,
      left: widthPreview.scrollLeft,
    };
    setWidthPreview(undefined);
  };
  const commitPreview = () => {
    if (preview?.kind === "fixed" && multiWidths !== undefined)
      saveMultiLayout({ mode: "fixed", widths: multiWidths });
    else if (preview?.kind === "auto") saveMultiLayout(undefined);
    setWidthPreview(undefined);
  };
  useLayoutEffect(() => {
    const box = container.current;
    if (box === null || !canAdjustWidths || currentWidths === undefined) return;
    return registerColumnWidthAdjustment(box, () => {
      setWidthPreview({
        key: layoutKey,
        scrollLeft: box.scrollLeft,
        kind: "original",
        value: initialCommonColumnWidth(containerWidth, currentWidths),
      });
    });
  });
  // 表示する経路や画面の種類が途中で変わった場合は、別のカラムに適用しない。
  useEffect(() => {
    if (
      widthPreview !== undefined &&
      (!canAdjustWidths ||
        widthPreview.key !== layoutKey ||
        containerWidth === 0)
    ) {
      restoreScroll.current = {
        key: widthPreview.key,
        left: widthPreview.scrollLeft,
      };
      setWidthPreview(undefined);
    }
  }, [widthPreview, canAdjustWidths, layoutKey, containerWidth]);
  useLayoutEffect(() => {
    if (widthPreview !== undefined || restoreScroll.current === undefined)
      return;
    const restore = restoreScroll.current;
    restoreScroll.current = undefined;
    if (restore.key === layoutKey && container.current !== null)
      container.current.scrollLeft = restore.left;
  }, [widthPreview, layoutKey]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 幅が変わったときに合わせ直す
  useEffect(() => {
    if (!narrow) return;
    const element = refs.current.get(viewing.current);
    if (element === undefined) return;
    container.current?.scrollTo({ left: element.offsetLeft });
  }, [narrow, containerWidth]);
  const onScroll = () => {
    const box = container.current;
    if (box === null || !narrow) return;
    // 狭い画面では、左端にいちばん近いカラムを見ているものとする
    let nearest = MAIN_COLUMN;
    let distance = Number.POSITIVE_INFINITY;
    for (const [key, element] of refs.current) {
      if (key !== MAIN_COLUMN && !visibleRef.current.has(key)) continue;
      const gap = Math.abs(
        element.getBoundingClientRect().left - box.getBoundingClientRect().left,
      );
      if (gap < distance) {
        nearest = key;
        distance = gap;
      }
    }
    viewing.current = nearest;
  };
  useReserveMainWidth(open ? reserveMainWidth : 0);

  // 表示しているカラムの起点を、元のカラムの中で強調する（#267）。描画のたびに付け直す
  useLayoutEffect(() =>
    paintOrigins(
      columns.flatMap((column) =>
        column.position === undefined || column.origin === undefined
          ? []
          : [
              {
                origin: column.origin,
                color: originColorOf(column.position),
              },
            ],
      ),
    ),
  );

  // 開いた・選び直したカラムまでスクロールする
  // biome-ignore lint/correctness/useExhaustiveDependencies: フォーカスは経路選択時だけ行う
  useEffect(() => {
    if (reveal === undefined) return;
    const frame = requestAnimationFrame(() => {
      const popup = detached?.get(reveal.key);
      if (popup !== undefined) {
        popup.focus();
        return;
      }
      const element = refs.current.get(reveal.key);
      if (element === undefined) return;
      const box = container.current;
      // 全カラムが見えているなら、ページ全体をスクロールさせない。
      if (!narrow && box !== null && box.scrollWidth <= box.clientWidth) return;
      if (reveal.key === MAIN_COLUMN) {
        container.current?.scrollTo({ left: 0, behavior: "smooth" });
      } else {
        element.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
          inline: "nearest",
        });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [reveal]);

  const register = (key: string) => (element: HTMLElement | null) => {
    if (element === null) refs.current.delete(key);
    else refs.current.set(key, element);
  };
  const style = {
    "--main-column-width": `${multiWidths?.[0] ?? Math.max(0, containerWidth - sidePanel.width)}px`,
    "--side-column-width": `${sidePanel.width}px`,
  } as CSSProperties;

  return (
    <div
      ref={container}
      data-column-stack
      onScroll={onScroll}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-hidden overscroll-x-contain max-lg:snap-x max-lg:snap-mandatory",
        className,
      )}
      style={style}
    >
      <div
        ref={register(MAIN_COLUMN)}
        data-column={MAIN_COLUMN}
        data-highlighted={highlight === MAIN_COLUMN ? "" : undefined}
        onPointerDownCapture={() => onColumnActivate?.(MAIN_COLUMN)}
        onFocusCapture={() => onColumnActivate?.(MAIN_COLUMN)}
        className={cn(
          "flex min-h-0 min-w-0 flex-col max-lg:w-full max-lg:shrink-0 max-lg:snap-start",
          open ? "lg:w-(--main-column-width) lg:shrink-0" : "flex-1",
          HIGHLIGHT_CLASS,
          mainClassName,
        )}
      >
        {mainWindowTitle === undefined ? (
          main
        ) : (
          <ColumnWindow
            columnKey={MAIN_COLUMN}
            title={mainWindowTitle}
            chatLabel={mainChatPopout ? "メインのチャット" : undefined}
            keepPlaceholder
          >
            {main}
          </ColumnWindow>
        )}
      </div>
      {columns.map((column) => {
        const shown =
          column.position !== undefined && !detached?.has(column.key);
        const order = (column.position ?? 0) * 2;
        const index = visibleKeys.indexOf(column.key) + 1;
        const columnWidth = shown ? multiWidths?.[index] : undefined;
        const range =
          multiWidths !== undefined && columnWidth !== undefined
            ? columnResizeRange(multiWidths, index)
            : undefined;
        const resizeMulti = (width: number) => {
          if (multiWidths === undefined) return;
          saveMultiLayout({
            mode: adjustment?.mode === "fixed" ? "fixed" : "fit",
            widths: resizeAdjacentColumns(multiWidths, index, width),
          });
        };
        return (
          <Fragment key={column.key}>
            {shown && (
              <div className="flex w-0 shrink-0" style={{ order: order + 1 }}>
                <SidePanelResizer
                  width={columnWidth ?? sidePanel.width}
                  min={range?.min ?? sidePanel.min}
                  max={range?.max ?? sidePanel.max}
                  onResize={
                    range === undefined ? sidePanel.resize : resizeMulti
                  }
                  onCommit={
                    range === undefined ? sidePanel.commit : resizeMulti
                  }
                />
              </div>
            )}
            <div
              ref={register(column.key)}
              data-column={shown ? column.key : undefined}
              data-hidden-column={shown ? undefined : column.key}
              data-highlighted={highlight === column.key ? "" : undefined}
              aria-hidden={shown ? undefined : true}
              inert={!shown}
              onPointerDownCapture={() => onColumnActivate?.(column.key)}
              onFocusCapture={() => onColumnActivate?.(column.key)}
              className={cn(
                "flex min-h-0 min-w-0 shrink-0 flex-col bg-background max-lg:w-full lg:w-(--side-column-width)",
                shown
                  ? "relative max-lg:snap-start"
                  : // 別の経路: 場所を取らずに見えなくする（描画は残し、スクロール位置を保つ）
                    "pointer-events-none invisible absolute inset-y-0 left-0",
                HIGHLIGHT_CLASS,
              )}
              style={
                shown
                  ? ({
                      order: order + 2,
                      ...(columnWidth === undefined
                        ? {}
                        : {
                            "--side-column-width": `${columnWidth}px`,
                          }),
                    } as CSSProperties)
                  : undefined
              }
            >
              {shown && column.origin !== undefined && (
                <OriginMarker position={column.position ?? 0} />
              )}
              {shown && column.paths !== undefined && (
                <PathSwitcher paths={column.paths} current={column.key} />
              )}
              <ColumnWindow
                columnKey={column.key}
                title={column.windowTitle ?? "Monet"}
                chatLabel={column.sideChatPopout ? "サイドチャット" : undefined}
              >
                {column.node}
              </ColumnWindow>
            </div>
          </Fragment>
        );
      })}
      {preview !== undefined && canAdjustWidths && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) cancelPreview();
          }}
          title="カラム幅を一括調整"
          description="スライダーで表示中のカラム幅を調整します。最小幅と横スクロールは維持されます。"
          className="top-auto bottom-6 -translate-y-0"
        >
          <div className="grid gap-2">
            <div className="flex items-center justify-between text-sm">
              <span>カラム幅</span>
              <span>
                {preview.kind === "auto" ? "自動フィット" : `${sliderValue} px`}
              </span>
            </div>
            <input
              aria-label="カラム幅"
              aria-valuetext={`${sliderValue} px`}
              type="range"
              min={sliderRange.min}
              max={sliderRange.max}
              value={sliderValue}
              step={1}
              className="w-full accent-primary"
              onChange={(event) =>
                setWidthPreview({
                  ...preview,
                  kind: "fixed",
                  value: Number(event.target.value),
                })
              }
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  commitPreview();
                }
              }}
            />
            <p className="text-muted-foreground text-xs">
              メインの最小幅は維持し、領域を超えると横スクロールします。
            </p>
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() =>
                setWidthPreview({
                  ...preview,
                  kind: "auto",
                  value: initialCommonColumnWidth(
                    containerWidth,
                    fitColumnWidths(containerWidth, count),
                  ),
                })
              }
            >
              自動フィットに戻す
            </Button>
            <Button variant="outline" onClick={cancelPreview}>
              キャンセル
            </Button>
            <Button onClick={commitPreview}>確定</Button>
          </DialogFooter>
        </Dialog>
      )}
    </div>
  );
};
