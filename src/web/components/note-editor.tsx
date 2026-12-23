import {
  defaultValueCtx,
  Editor,
  editorViewCtx,
  editorViewOptionsCtx,
  preserveSourceCtx,
  remarkStringifyOptionsCtx,
  rootCtx,
} from "@milkdown/kit/core";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { history } from "@milkdown/kit/plugin/history";
import {
  listener,
  listenerConfigCtx,
  listenerCtx,
} from "@milkdown/kit/plugin/listener";
import {
  blockquoteAttr,
  bulletListAttr,
  codeBlockAttr,
  commonmark,
  createCodeBlockCommand,
  hardbreakAttr,
  hardbreakSchema,
  headingAttr,
  hrAttr,
  imageSchema,
  inlineCodeAttr,
  insertHrCommand,
  linkAttr,
  listItemAttr,
  orderedListAttr,
  strongAttr,
  toggleBlockquoteCommand,
  toggleBulletListCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleLinkCommand,
  toggleOrderedListCommand,
  toggleStrongCommand,
  turnIntoTextCommand,
  updateLinkCommand,
  wrapInHeadingCommand,
} from "@milkdown/kit/preset/commonmark";
import {
  gfm,
  insertTableCommand,
  taskCheckboxPlugin,
  toggleStrikethroughCommand,
  toggleTaskListCommand,
} from "@milkdown/kit/preset/gfm";
import {
  DOMSerializer,
  type Node as ProseNode,
} from "@milkdown/kit/prose/model";
import { type EditorState, Plugin } from "@milkdown/kit/prose/state";
import { $prose, callCommand } from "@milkdown/kit/utils";
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  type LucideIcon,
  Minus,
  Pilcrow,
  Quote,
  SquareCode,
  Strikethrough,
  Table,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { parseVisualizationReference } from "../../wiki/visualization-references.ts";
import { isInlineImageSrc } from "../lib/inline-image.ts";
import { cn } from "../lib/utils.ts";
import { useColumnDocument } from "./column-window.tsx";
import {
  SelectionPopup,
  type TextSelection,
  useTextSelection,
} from "./selection-popup.tsx";
import { Button } from "./ui/button.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

type EditorQuoteActions = {
  pageId: string;
  onAsk: (text: string, chatId?: string) => void;
  choices?: readonly { label: string; chatId: string }[] | undefined;
};
const EditorQuotePopup = ({
  selection,
  actions,
  clear,
}: {
  selection: TextSelection;
  actions: EditorQuoteActions;
  clear: () => void;
}) => {
  const ask = (chatId?: string) => {
    actions.onAsk(selection.text, chatId);
    clear();
  };
  return (
    <SelectionPopup
      selection={selection}
      ask={{ title: "選択範囲を引用して質問します", onClick: () => ask() }}
      askChoices={
        actions.choices?.length
          ? [
              {
                label: "新しいチャットで質問",
                title: "新しい会話を始めます",
                onClick: () => ask(),
              },
              ...actions.choices.map(({ label, chatId }) => ({
                label,
                title: "選択範囲を以前の会話に追加します",
                onClick: () => ask(chatId),
              })),
            ]
          : undefined
      }
      createPage={{
        onClick: undefined,
        title: "ノートの作成は閲覧モードで行えます",
      }}
    />
  );
};

import {
  EmbeddedVisualization,
  type VisualizationScope,
} from "./visualization-resource.tsx";

/** 本文の編集のしかた。見たまま（表示と同じ見た目）か、Markdown のテキスト。 */
export type NoteEditorMode = "visual" | "markdown";

const MODE_STORAGE_KEY = "monet.noteEditorMode";

const loadMode = (): NoteEditorMode => {
  try {
    return localStorage.getItem(MODE_STORAGE_KEY) === "markdown"
      ? "markdown"
      : "visual";
  } catch {
    return "visual";
  }
};

const saveMode = (mode: NoteEditorMode) => {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // 保存できなくても、この編集中は選んだ方式で続ける
  }
};

/**
 * 表示（Streamdown）と同じ見た目にするためのクラス。markdown.tsx の Streamdown が
 * 各要素に付けるクラスに合わせる。Tailwind はこのファイルからクラスを拾う。
 */
const HEADING_CLASSES: Record<number, string> = {
  1: "mt-6 mb-2 font-semibold text-3xl",
  2: "mt-6 mb-2 font-semibold text-2xl",
  3: "mt-6 mb-2 font-semibold text-xl",
  4: "mt-6 mb-2 font-semibold text-lg",
  5: "mt-6 mb-2 font-semibold text-base",
  6: "mt-6 mb-2 font-semibold text-sm",
};
const LIST_ITEM_CLASS = "py-1 [&>p]:inline";

/** ツールバーのボタンの状態（選択範囲の書式）。 */
type ActiveFormats = {
  strong: boolean;
  emphasis: boolean;
  strike: boolean;
  code: boolean;
  link: string | undefined;
  heading: number | undefined;
  codeBlock: boolean;
  /** カーソルのある、いちばん内側のリストの種類。 */
  list: "bullet" | "ordered" | "task" | undefined;
  blockquote: boolean;
};

const NO_FORMATS: ActiveFormats = {
  strong: false,
  emphasis: false,
  strike: false,
  code: false,
  link: undefined,
  heading: undefined,
  codeBlock: false,
  list: undefined,
  blockquote: false,
};

const sameFormats = (a: ActiveFormats, b: ActiveFormats) =>
  (Object.keys(a) as (keyof ActiveFormats)[]).every((key) => a[key] === b[key]);

/** 選択範囲（カーソル位置）の書式を調べる。 */
const formatsOf = (state: EditorState): ActiveFormats => {
  const { selection, schema, storedMarks } = state;
  const { $from, from, to, empty } = selection;
  const hasMark = (name: string) => {
    const type = schema.marks[name];
    if (type === undefined) return false;
    if (empty) return type.isInSet(storedMarks ?? $from.marks()) !== undefined;
    return state.doc.rangeHasMark(from, to, type);
  };
  const linkType = schema.marks.link;
  let link: string | undefined;
  if (linkType !== undefined) {
    const marks = empty ? $from.marks() : (state.doc.nodeAt(from)?.marks ?? []);
    const mark = linkType.isInSet(marks);
    if (mark !== undefined) link = String(mark.attrs.href ?? "");
  }
  let list: ActiveFormats["list"];
  let blockquote = false;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name === "blockquote") blockquote = true;
    if (node.type.name === "list_item" && list === undefined) {
      list =
        node.attrs.checked != null
          ? "task"
          : $from.node(depth - 1).type.name === "ordered_list"
            ? "ordered"
            : "bullet";
    }
  }
  const parent = $from.parent;
  return {
    strong: hasMark("strong"),
    emphasis: hasMark("emphasis"),
    strike: hasMark("strike_through"),
    code: hasMark("inlineCode"),
    link,
    heading:
      parent.type.name === "heading" ? Number(parent.attrs.level) : undefined,
    codeBlock: parent.type.name === "code_block",
    list,
    blockquote,
  };
};

/** 本文が空（空の段落 1 つだけ）か。 */
const isEmptyDoc = (doc: ProseNode) =>
  doc.childCount === 1 &&
  doc.firstChild?.type.name === "paragraph" &&
  doc.firstChild.content.size === 0;

/**
 * 1 行ずつの改行を、表示（remark-breaks）と同じく改行として見せる。Shift+Enter で入れる改行も、
 * Markdown では行末の `\` ではなく、ただの改行として書き出す。
 */
const softBreakSchema = hardbreakSchema.extendSchema((prev) => (ctx) => {
  const base = prev(ctx);
  return {
    ...base,
    attrs: { isInline: { default: true, validate: "boolean" } },
    parseDOM: [{ tag: "br", getAttrs: () => ({ isInline: true }) }],
    toDOM: (node) => ["br", ctx.get(hardbreakAttr.key)(node)],
  };
});

/**
 * 外部の画像は読み込まずに、代わりの印を出す（markdown.tsx の SafeImage と同じ理由）。
 * 埋め込みの画像（data:）だけを表示する。
 */
const safeImageSchema = imageSchema.extendSchema((prev) => (ctx) => {
  const base = prev(ctx);
  return {
    ...base,
    parseDOM: [
      ...(base.parseDOM ?? []),
      {
        tag: "span[data-visualization-src]",
        getAttrs: (dom) => ({
          src: dom.getAttribute("data-visualization-src") ?? "",
          alt: dom.getAttribute("data-visualization-alt") ?? "",
          title: "",
        }),
      },
    ],
    toDOM: (node) => {
      const src = String(node.attrs.src ?? "");
      const alt = String(node.attrs.alt ?? "");
      if (parseVisualizationReference(src))
        return [
          "span",
          { "data-visualization-src": src, "data-visualization-alt": alt },
          alt || "図",
        ];
      if (isInlineImageSrc(src)) {
        return ["img", { src, alt, title: String(node.attrs.title ?? "") }];
      }
      // 表示（SafeImage）と同じく、画像のアイコン（lucide の Image）と代わりの文字を出す
      const svg = "http://www.w3.org/2000/svg";
      return [
        "span",
        {
          "data-external-image": "",
          title: `外部の画像は編集中も読み込みません: ${src}`,
          class:
            "inline-flex items-center gap-1 text-muted-foreground underline",
        },
        [
          `${svg} svg`,
          {
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "2",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            class: "size-4 shrink-0",
            "aria-hidden": "true",
          },
          [
            `${svg} rect`,
            { width: "18", height: "18", x: "3", y: "3", rx: "2" },
          ],
          [`${svg} circle`, { cx: "9", cy: "9", r: "2" }],
          [`${svg} path`, { d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" }],
        ],
        alt.trim() || "画像",
      ];
    },
  };
});

const createEditor = ({
  root,
  initialValue,
  label,
  placeholder,
  editable,
  onChange,
  onFormats,
  visualizationScope,
}: {
  root: HTMLElement;
  initialValue: string;
  label: string;
  placeholder: string;
  editable: () => boolean;
  onChange: (markdown: string) => void;
  onFormats: (formats: ActiveFormats) => void;
  visualizationScope?: VisualizationScope | undefined;
}) => {
  // 選択範囲の書式（ツールバー）と、空のときのプレースホルダを、文書の変化に合わせて更新する
  const watcher = $prose(
    () =>
      new Plugin({
        props: {
          attributes: (state): Record<string, string> =>
            isEmptyDoc(state.doc) ? { "data-empty": "true" } : {},
        },
        view: (view) => {
          onFormats(formatsOf(view.state));
          return { update: (updated) => onFormats(formatsOf(updated.state)) };
        },
      }),
  );
  return Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, initialValue);
      // 変えていないブロックは、元の Markdown の書き方のまま残す（変更履歴の差分を小さくする）
      ctx.set(preserveSourceCtx, true);
      // 新しく作るリスト・区切り線は、Claude やこれまでのノートに多い書き方にそろえる
      ctx.update(remarkStringifyOptionsCtx, (prev) => ({
        ...prev,
        bullet: "-" as const,
        rule: "-" as const,
      }));
      // 保存ボタンを押した直後でも最新の本文を渡すため、変更はすぐに知らせる
      ctx.set(listenerConfigCtx, { debounce: 0 });
      ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => {
        onChange(markdown);
      });
      ctx.update(editorViewOptionsCtx, (prev) => ({
        ...prev,
        editable,
        nodeViews: {
          ...prev.nodeViews,
          image: (node, view, getPos) => {
            let current = node;
            const src = String(node.attrs.src ?? "");
            if (!visualizationScope || !parseVisualizationReference(src))
              return {
                dom: DOMSerializer.fromSchema(view.state.schema).serializeNode(
                  node,
                ) as HTMLElement,
              };
            const dom = document.createElement("span");
            dom.contentEditable = "false";
            dom.className = "block";
            dom.draggable = true;
            const react = createRoot(dom);
            const modify = (next?: string) => {
              const pos = getPos();
              if (
                pos === undefined ||
                !editable() ||
                view.state.doc.nodeAt(pos)?.attrs.src !== current.attrs.src
              )
                return;
              view.dispatch(
                next === undefined
                  ? view.state.tr.delete(pos, pos + current.nodeSize)
                  : view.state.tr.setNodeMarkup(pos, undefined, {
                      ...current.attrs,
                      src: next,
                    }),
              );
            };
            const render = () => {
              dom.dataset.visualizationSrc = String(current.attrs.src ?? "");
              dom.dataset.visualizationAlt = String(current.attrs.alt ?? "");
              react.render(
                <EmbeddedVisualization
                  src={dom.dataset.visualizationSrc}
                  alt={dom.dataset.visualizationAlt}
                  scope={visualizationScope}
                  editor={{ setSrc: modify, remove: () => modify() }}
                />,
              );
            };
            render();
            return {
              dom,
              update: (updated) => {
                if (
                  updated.type !== current.type ||
                  !parseVisualizationReference(String(updated.attrs.src ?? ""))
                )
                  return false;
                current = updated;
                render();
                return true;
              },
              stopEvent: (event) =>
                ![
                  "dragstart",
                  "dragend",
                  "drop",
                  "dragover",
                  "mousedown",
                ].includes(event.type) ||
                (event.target instanceof Element &&
                  !!event.target.closest("button, input, textarea, select")),
              ignoreMutation: () => true,
              destroy: () => queueMicrotask(() => react.unmount()),
            };
          },
        },
        attributes: {
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": label,
          "data-placeholder": placeholder,
          class:
            "note-editor-content min-h-72 space-y-4 py-2 outline-none [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
        },
      }));
      ctx.set(headingAttr.key, (node) => ({
        class: HEADING_CLASSES[Number(node.attrs.level)] ?? "",
      }));
      ctx.set(strongAttr.key, () => ({ class: "font-semibold" }));
      ctx.set(inlineCodeAttr.key, () => ({
        class: "rounded bg-muted px-1.5 py-0.5 font-mono text-sm",
      }));
      ctx.set(linkAttr.key, (mark) => ({
        class: "wrap-anywhere font-medium text-primary underline",
        title: String(mark.attrs.href ?? ""),
      }));
      ctx.set(blockquoteAttr.key, () => ({
        class:
          "my-4 border-muted-foreground/30 border-s-4 ps-4 text-muted-foreground italic",
      }));
      ctx.set(hrAttr.key, () => ({ class: "my-6 border-border" }));
      ctx.set(bulletListAttr.key, () => ({
        class: "list-inside list-disc [li_&]:ps-6",
      }));
      ctx.set(orderedListAttr.key, () => ({
        class: "list-inside list-decimal [li_&]:ps-6",
      }));
      ctx.set(listItemAttr.key, () => ({ class: LIST_ITEM_CLASS }));
      ctx.set(codeBlockAttr.key, () => ({
        pre: {
          class:
            "my-4 overflow-x-auto rounded-xl border border-border bg-sidebar p-4 font-mono text-sm",
          spellcheck: "false",
        },
        code: {},
      }));
    })
    .use(commonmark)
    .use(softBreakSchema)
    .use(safeImageSchema)
    .use(gfm)
    .use(taskCheckboxPlugin)
    .use(history)
    .use(clipboard)
    .use(listener)
    .use(watcher);
};

/** ツールバーのボタン。 */
const ToolButton = ({
  icon: Icon,
  label,
  shortcut,
  active = false,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  shortcut?: string | undefined;
  active?: boolean | undefined;
  disabled?: boolean | undefined;
  onClick: () => void;
}) => (
  <Button
    type="button"
    variant="ghost"
    size="icon"
    className={cn("size-7", active && "bg-accent text-accent-foreground")}
    aria-label={label}
    aria-pressed={active}
    title={shortcut === undefined ? label : `${label}（${shortcut}）`}
    disabled={disabled}
    // エディタの選択範囲を保ったまま押せるようにする
    onMouseDown={(event) => event.preventDefault()}
    onClick={onClick}
  >
    <Icon aria-hidden />
  </Button>
);

const Separator = () => (
  <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />
);

const MOD = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "")
  ? "⌘"
  : "Ctrl+";

/** リンク先を入力する欄（ツールバーの下に出す）。 */
const LinkForm = ({
  initial,
  onApply,
  onRemove,
  onCancel,
}: {
  initial: string;
  onApply: (href: string) => void;
  onRemove: (() => void) | undefined;
  onCancel: () => void;
}) => {
  const [href, setHref] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const apply = () => {
    const trimmed = href.trim();
    if (trimmed !== "") onApply(trimmed);
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-2 py-1.5">
      <input
        ref={inputRef}
        className="min-w-48 flex-1 rounded-md border bg-background px-2 py-1 text-sm"
        aria-label="リンク先の URL"
        placeholder="https://…"
        value={href}
        onChange={(event) => setHref(event.target.value)}
        onKeyDown={(event) => {
          // フォーム（ノートの保存）を送らずにリンクを付ける
          if (event.key === "Enter") {
            event.preventDefault();
            apply();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
        }}
      />
      <Button
        type="button"
        size="sm"
        disabled={href.trim() === ""}
        onClick={apply}
      >
        リンクを付ける
      </Button>
      {onRemove !== undefined && (
        <Button type="button" size="sm" variant="outline" onClick={onRemove}>
          リンクを外す
        </Button>
      )}
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
        キャンセル
      </Button>
    </div>
  );
};

/**
 * 見たままの編集欄。見出し・リスト・表などを、表示と同じ見た目のまま編集する。
 * Markdown の記法（`# `、`- `、`**…**` など）を打っても書式になる。
 */
const VisualEditor = ({
  renderToolbar,
  initialValue,
  onChange,
  disabled,
  autoFocus,
  modeSwitch,
  visualizationScope,
  quoteActions,
}: {
  renderToolbar?: ((toolbar: ReactNode) => ReactNode) | undefined;
  initialValue: string;
  onChange: (markdown: string) => void;
  disabled: boolean;
  autoFocus: boolean;
  /** ツールバーの右端に置く、編集の方式の切り替え。 */
  modeSwitch: ReactNode;
  visualizationScope?: VisualizationScope | undefined;
  quoteActions?: EditorQuoteActions | undefined;
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const selection = useTextSelection(
    rootRef,
    "data-note-edit-body",
    quoteActions !== undefined,
  );
  const owner = useColumnDocument();
  const editorRef = useRef<Editor | undefined>(undefined);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const [formats, setFormats] = useState<ActiveFormats>(NO_FORMATS);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [linkEditing, setLinkEditing] = useState<{ href: string }>();

  // エディタは最初の本文で 1 回だけ作る（本文の変更は onChange で親に渡すだけ）
  // biome-ignore lint/correctness/useExhaustiveDependencies: initialValue と autoFocus は作るときだけ使う
  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    let active = true;
    const editor = createEditor({
      root,
      initialValue,
      visualizationScope,
      label: "本文",
      placeholder: "本文を入力…（# で見出し、- でリスト）",
      editable: () => !disabledRef.current,
      onChange: (markdown) => onChangeRef.current(markdown),
      onFormats: (next) =>
        setFormats((prev) => (sameFormats(prev, next) ? prev : next)),
    });
    editor.create().then(
      (created) => {
        if (!active) return;
        editorRef.current = created;
        setReady(true);
        if (autoFocus) created.ctx.get(editorViewCtx).focus();
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
      editorRef.current = undefined;
      void editor.destroy();
    };
  }, []);

  // 保存中は編集できないようにする
  useEffect(() => {
    const editor = editorRef.current;
    if (editor === undefined) return;
    const view = editor.ctx.get(editorViewCtx);
    view.setProps({ editable: () => !disabled });
  }, [disabled]);

  const run = <T,>(command: { key: unknown }, payload?: T) => {
    const editor = editorRef.current;
    if (editor === undefined) return;
    // biome-ignore lint/suspicious/noExplicitAny: Milkdown のコマンドの型は payload ごとに違う
    editor.action(callCommand(command.key as any, payload));
    editor.ctx.get(editorViewCtx).focus();
  };

  const toggleHeading = (level: number) =>
    formats.heading === level
      ? run(turnIntoTextCommand)
      : run(wrapInHeadingCommand, level);

  const applyLink = (href: string) => {
    setLinkEditing(undefined);
    const editor = editorRef.current;
    if (editor === undefined) return;
    if (formats.link !== undefined) {
      run(updateLinkCommand, { href });
      return;
    }
    const view = editor.ctx.get(editorViewCtx);
    const { state } = view;
    const linkType = state.schema.marks.link;
    if (linkType === undefined) return;
    if (state.selection.empty) {
      // 文字を選んでいなければ、URL をそのままリンクの文字にする
      const mark = linkType.create({ href });
      view.dispatch(
        state.tr.replaceSelectionWith(state.schema.text(href, [mark]), false),
      );
      view.focus();
      return;
    }
    run(toggleLinkCommand, { href });
  };

  const off = disabled || !ready;
  const toolbar = (
    <>
      <div
        role="toolbar"
        aria-label="書式"
        className="flex flex-wrap items-center gap-0.5 border-b px-1.5 py-1"
      >
        <ToolButton
          icon={Pilcrow}
          label="段落"
          active={
            formats.heading === undefined &&
            !formats.codeBlock &&
            formats.list === undefined
          }
          disabled={off}
          onClick={() => run(turnIntoTextCommand)}
        />
        <ToolButton
          icon={Heading1}
          label="見出し 1"
          shortcut={`${MOD}Alt+1`}
          active={formats.heading === 1}
          disabled={off}
          onClick={() => toggleHeading(1)}
        />
        <ToolButton
          icon={Heading2}
          label="見出し 2"
          shortcut={`${MOD}Alt+2`}
          active={formats.heading === 2}
          disabled={off}
          onClick={() => toggleHeading(2)}
        />
        <ToolButton
          icon={Heading3}
          label="見出し 3"
          shortcut={`${MOD}Alt+3`}
          active={formats.heading === 3}
          disabled={off}
          onClick={() => toggleHeading(3)}
        />
        <Separator />
        <ToolButton
          icon={Bold}
          label="太字"
          shortcut={`${MOD}B`}
          active={formats.strong}
          disabled={off}
          onClick={() => run(toggleStrongCommand)}
        />
        <ToolButton
          icon={Italic}
          label="斜体"
          shortcut={`${MOD}I`}
          active={formats.emphasis}
          disabled={off}
          onClick={() => run(toggleEmphasisCommand)}
        />
        <ToolButton
          icon={Strikethrough}
          label="取り消し線"
          shortcut={`${MOD}Alt+X`}
          active={formats.strike}
          disabled={off}
          onClick={() => run(toggleStrikethroughCommand)}
        />
        <ToolButton
          icon={Code}
          label="インラインコード"
          shortcut={`${MOD}E`}
          active={formats.code}
          disabled={off}
          onClick={() => run(toggleInlineCodeCommand)}
        />
        <ToolButton
          icon={Link}
          label="リンク"
          active={formats.link !== undefined}
          disabled={off}
          onClick={() => setLinkEditing({ href: formats.link ?? "" })}
        />
        <Separator />
        <ToolButton
          icon={List}
          label="箇条書き"
          shortcut={`${MOD}Alt+8`}
          active={formats.list === "bullet"}
          disabled={off}
          onClick={() => run(toggleBulletListCommand)}
        />
        <ToolButton
          icon={ListOrdered}
          label="番号付きリスト"
          shortcut={`${MOD}Alt+7`}
          active={formats.list === "ordered"}
          disabled={off}
          onClick={() => run(toggleOrderedListCommand)}
        />
        <ToolButton
          icon={ListTodo}
          label="チェックボックス付きリスト"
          active={formats.list === "task"}
          disabled={off}
          onClick={() => run(toggleTaskListCommand)}
        />
        <ToolButton
          icon={Quote}
          label="引用"
          shortcut={`${MOD}Shift+B`}
          active={formats.blockquote}
          disabled={off}
          onClick={() => run(toggleBlockquoteCommand)}
        />
        <ToolButton
          icon={SquareCode}
          label="コードブロック"
          shortcut={`${MOD}Alt+C`}
          active={formats.codeBlock}
          disabled={off}
          onClick={() =>
            formats.codeBlock
              ? run(turnIntoTextCommand)
              : run(createCodeBlockCommand)
          }
        />
        <ToolButton
          icon={Table}
          label="表"
          disabled={off}
          onClick={() => run(insertTableCommand, { row: 3, col: 3 })}
        />
        <ToolButton
          icon={Minus}
          label="区切り線"
          disabled={off}
          onClick={() => run(insertHrCommand)}
        />
        <div className="ms-auto flex items-center gap-1 ps-2">{modeSwitch}</div>
      </div>
      {linkEditing !== undefined && (
        <LinkForm
          initial={linkEditing.href}
          onApply={applyLink}
          onRemove={
            formats.link === undefined
              ? undefined
              : () => {
                  setLinkEditing(undefined);
                  run(toggleLinkCommand, { href: formats.link });
                }
          }
          onCancel={() => {
            setLinkEditing(undefined);
            editorRef.current?.ctx.get(editorViewCtx).focus();
          }}
        />
      )}
    </>
  );
  return (
    <>
      {renderToolbar ? renderToolbar(toolbar) : toolbar}
      {failed && (
        <p role="alert" className="px-3 py-2 text-destructive text-sm">
          見たままの編集欄を開けませんでした。「Markdown」に切り替えて編集してください。
        </p>
      )}
      <div
        ref={rootRef}
        data-note-edit-body={quoteActions?.pageId}
        className={cn(
          "focus-within:shadow-[inset_0_2px_var(--ring)]",
          renderToolbar
            ? "grow shrink-0"
            : "min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]",
          disabled && "opacity-60",
        )}
      />
      {quoteActions && selection && (
        <EditorQuotePopup
          actions={quoteActions}
          selection={selection}
          clear={() => (owner ?? document).getSelection()?.removeAllRanges()}
        />
      )}
    </>
  );
};

/**
 * ノートの本文の編集欄。既定では表示と同じ見た目のまま編集し（見たまま）、
 * 「Markdown」に切り替えると Markdown のテキストを直接編集する。選んだ方式は次の編集でも使う。
 */
export const NoteEditor = ({
  renderToolbar,
  value,
  onChange,
  disabled = false,
  autoFocus = false,
  visualizationScope,
  quoteActions,
}: {
  value: string;
  onChange: (markdown: string) => void;
  disabled?: boolean | undefined;
  autoFocus?: boolean | undefined;
  visualizationScope?: VisualizationScope | undefined;
  renderToolbar?: ((toolbar: ReactNode) => ReactNode) | undefined;
  quoteActions?: EditorQuoteActions | undefined;
}) => {
  const [mode, setMode] = useState<NoteEditorMode>(loadMode);
  // 切り替えるたびに作り直し、切り替えた時点の本文から編集を続ける
  const [visualKey, setVisualKey] = useState(0);
  const [focusOnSwitch, setFocusOnSwitch] = useState(autoFocus);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [markdownSelection, setMarkdownSelection] = useState<TextSelection>();
  useEffect(() => {
    if (mode === "markdown" && focusOnSwitch) textareaRef.current?.focus();
  }, [mode, focusOnSwitch]);

  const switchTo = (next: NoteEditorMode) => {
    if (next === mode) return;
    saveMode(next);
    setFocusOnSwitch(true);
    if (next === "visual") setVisualKey((key) => key + 1);
    setMarkdownSelection(undefined);
    setMode(next);
  };

  const modeSwitch = (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: 2 つの方式から選ぶ切り替えボタン */}
      <div
        role="group"
        aria-label="編集の方式"
        className="flex rounded-md bg-muted p-0.5"
      >
        {(
          [
            ["visual", "見たまま"],
            ["markdown", "Markdown"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={mode === key}
            disabled={disabled}
            className={cn(
              "whitespace-nowrap rounded px-2 py-0.5 text-xs",
              mode === key
                ? "bg-background font-medium shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => switchTo(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <HelpTooltip label="編集の方式">
        「見たまま」では、表示と同じ見た目のまま編集できます。ツールバーのほか、行頭に
        <code>#</code> と空白を打つと見出し、<code>-</code>
        と空白を打つとリストになるなど、Markdown の記法でも書式を付けられます。
        Markdown
        のテキストを貼り付けると、書式付きで入ります。「Markdown」では、本文の
        Markdown をそのまま編集します。選んだ方式は次の編集でも使います。
      </HelpTooltip>
    </>
  );

  const selectMarkdown = (target: HTMLTextAreaElement) => {
    const text = target.value
      .slice(target.selectionStart, target.selectionEnd)
      .trim();
    if (!text || !quoteActions) {
      setMarkdownSelection(undefined);
      return;
    }
    const { top, bottom, left, right } = target.getBoundingClientRect();
    setMarkdownSelection({
      sourceId: quoteActions.pageId,
      text,
      rect: {
        top: Math.max(64, top),
        bottom: Math.max(64, Math.min(bottom, top + 40)),
        left,
        right,
      },
    });
  };
  const markdownToolbar = (
    <div className="flex items-center justify-end gap-1 border-b px-1.5 py-1">
      {modeSwitch}
    </div>
  );
  return (
    <div
      className={
        renderToolbar
          ? "contents"
          : "flex min-h-0 flex-1 flex-col bg-background"
      }
    >
      {mode === "visual" ? (
        <VisualEditor
          key={visualKey}
          renderToolbar={renderToolbar}
          initialValue={value}
          onChange={onChange}
          disabled={disabled}
          autoFocus={focusOnSwitch}
          modeSwitch={modeSwitch}
          visualizationScope={visualizationScope}
          quoteActions={quoteActions}
        />
      ) : (
        <>
          {renderToolbar ? renderToolbar(markdownToolbar) : markdownToolbar}
          <textarea
            ref={textareaRef}
            className={cn(
              "min-h-48 bg-background py-2 font-mono text-sm outline-none focus:shadow-[inset_0_2px_var(--ring)]",
              renderToolbar
                ? "grow shrink-0 resize-none field-sizing-content"
                : "flex-1 resize-y [scrollbar-gutter:stable]",
            )}
            aria-label="本文（Markdown）"
            placeholder="本文（Markdown）"
            disabled={disabled}
            value={value}
            onChange={(event) => {
              setMarkdownSelection(undefined);
              onChange(event.target.value);
            }}
            onSelect={(event) => selectMarkdown(event.currentTarget)}
            onPointerUp={(event) => selectMarkdown(event.currentTarget)}
            onKeyUp={(event) => selectMarkdown(event.currentTarget)}
          />
          {quoteActions && markdownSelection && (
            <EditorQuotePopup
              actions={quoteActions}
              selection={markdownSelection}
              clear={() => setMarkdownSelection(undefined)}
            />
          )}
        </>
      )}
    </div>
  );
};
