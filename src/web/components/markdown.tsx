import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { math } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import { ImageIcon } from "lucide-react";
import {
  type ComponentProps,
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import remarkBreaks from "remark-breaks";
import {
  type Components,
  defaultComponents,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  defaultUrlTransform,
  type PluginConfig,
  Streamdown,
} from "streamdown";
import {
  type CitationSource,
  citationNumberFromHref,
} from "../../chat/citations.ts";
import type { CodexDirectiveBlock } from "../../chat/codex-directives.ts";
import { chromeLinkUrl } from "../../chrome-link.ts";
import { parseGitHubItemUrl } from "../../links/github.ts";
import { taskLinkFromHref } from "../../task/task-links.ts";
import { pageIdFromHref, sectionFromHref } from "../../wiki/citations.ts";
import { decodeSection, sectionLinkOf } from "../../wiki/sections.ts";
import type { TermMatch } from "../../wiki/term-matcher.ts";
import { rehypeAnswerFiles } from "../lib/answer-files.ts";
import { desktop } from "../lib/desktop.ts";
import { isPlainClick } from "../lib/external-link.ts";
import { isInlineImageSrc } from "../lib/inline-image.ts";
import { linkServiceOf } from "../lib/link-service.ts";
import {
  CODEX_DIRECTIVE_TAG,
  createCodexDirectiveNonce,
  markCodexDirectives,
  rehypeCodexDirectives,
} from "../lib/markdown-codex-directives.ts";
import { requestNoteSection } from "../lib/note-section-navigation.ts";
import { rehypeCosenseLinks } from "../lib/rehype-cosense-links.ts";
import { isPendingTermId, rehypeWikiTerms } from "../lib/rehype-wiki-terms.ts";
import { chatIdFromPath } from "../lib/route.ts";
import type { TaskLinks } from "../lib/task-links.ts";
import { ChromeFocusContext } from "../lib/task-links.ts";
import { CitationBadge } from "./citation-badge.tsx";
import { CodexDirectiveItem } from "./codex-directive.tsx";
import { useColumnDocument } from "./column-window.tsx";
import { CosenseBlock } from "./cosense-block.tsx";
import { FileContext, FileLink, type FileScope } from "./file-viewer.tsx";
import { GitHubStatusIcon } from "./github-status-icon.tsx";
import { ServiceIcon } from "./service-icon.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { EmbeddedVisualization } from "./visualization-resource.tsx";
import { WikiTerm } from "./wiki-term.tsx";

const plugins: PluginConfig = {
  code,
  math,
  mermaid,
  cjk,
  renderers: [{ language: "cosense", component: CosenseBlock }],
};

// Streamdown の既定のサニタイズを維持しつつ、src のみ data: を候補に加える。
// 実際に描画する画像形式は SafeImage で限定する。リンクの href は変更しない。
const imagePlugins = Object.entries(defaultRehypePlugins).map(
  ([name, plugin]) => {
    if (name !== "sanitize" || !Array.isArray(plugin)) return plugin;
    const [sanitize, schema] = plugin;
    const { protocols } = schema as { protocols: Record<string, string[]> };
    return [
      sanitize,
      {
        ...schema,
        protocols: {
          ...protocols,
          src: [...(protocols.src ?? []), "data", "monet"],
        },
      },
    ] satisfies typeof plugin;
  },
);

/** チャットでは 1 行ずつの改行をそのまま改行として表示する（CommonMark では空白になる）。 */
const remarkPlugins = [...Object.values(defaultRemarkPlugins), remarkBreaks];

/** 本文中の Wiki 引用（`#wiki-<id>`）を、画面内のリンクにする。 */
export type WikiLinks = {
  href: (pageId: string) => string;
  notePageId?: string;
  onOpen: (pageId: string) => void;
  /** ノート本文で解決できない明示リンクをラベルとして表示する。 */
  available?: ((pageId: string) => boolean) | undefined;
};

const matcherKeys = new WeakMap<object, string>();
let nextMatcherKey = 0;
/** 照合関数ごとに一意なキー。 */
const matcherKey = (matcher: object): string => {
  let key = matcherKeys.get(matcher);
  if (key === undefined) {
    key = `terms-${nextMatcherKey++}`;
    matcherKeys.set(matcher, key);
  }
  return key;
};

/** rehype-wiki-terms が付けた `data-wiki-term` の span を、用語の説明にする。 */
const TermSpan = ({
  node: _node,
  ...props
}: ComponentProps<"span"> & {
  node?: unknown;
  "data-wiki-term"?: string;
  "data-answer-file"?: string;
}) => {
  const file = props["data-answer-file"];
  if (file) return <FileLink value={file}>{props.children}</FileLink>;
  const pageId = props["data-wiki-term"];
  if (pageId === undefined) return <span {...props} />;
  // ページを AI で作っている最中の語句
  if (isPendingTermId(pageId)) {
    return (
      <span
        data-wiki-term-pending=""
        className="wiki-term-generating"
        title="ノートを作成しています…"
      >
        {props.children}
      </span>
    );
  }
  return <WikiTerm pageId={pageId}>{props.children}</WikiTerm>;
};

const StreamdownLink = defaultComponents.a as (
  props: ComponentProps<"a">,
) => React.ReactNode;

// Streamdown 標準の確認後は直接 window.open が呼ばれるため、Chrome 連携時は
// 同じ確認を行い、「開く」を通常のリンクとして共通処理に渡す。
const DefaultLink = (props: ComponentProps<"a">) => {
  const chrome = useContext(ChromeFocusContext);
  const [confirming, setConfirming] = useState<string>();
  const [copyLabel, setCopyLabel] = useState("URL をコピー");
  const url =
    (chrome || desktop) && props.href ? chromeLinkUrl(props.href) : null;
  if (!url || url.origin === location.origin)
    return <StreamdownLink {...props} />;
  return (
    <>
      <a
        href={url.href}
        rel="noreferrer"
        target="_blank"
        data-streamdown="link"
        className="wrap-anywhere font-medium text-primary underline"
        onClick={(event) => {
          if (!isPlainClick(event)) return;
          event.preventDefault();
          setCopyLabel("URL をコピー");
          setConfirming(url.href);
        }}
      >
        {props.children}
      </a>
      {confirming && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirming(undefined);
          }}
          title="外部リンクを開く"
          description="移動先の URL を確認してください。"
        >
          <p className="max-h-32 overflow-auto break-all font-mono text-sm">
            {confirming}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(confirming);
                  setCopyLabel("コピーしました");
                } catch {
                  setCopyLabel("コピーできませんでした");
                }
              }}
            >
              {copyLabel}
            </Button>
            <Button asChild>
              <a
                href={confirming}
                target="_blank"
                rel="noreferrer"
                onClick={() => setConfirming(undefined)}
              >
                開く
              </a>
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
};

const DefaultImage = defaultComponents.img as (
  props: ComponentProps<"img">,
) => React.ReactNode;

/**
 * 本文の画像。外部の URL は自動で読み込まず、リンクとして表示する。
 * 読み込むだけで URL（クエリに載せた内容）が外部のサーバに届くので、プロンプトインジェクションで
 * 読ませたファイルの中身を、承認なしで外に送れてしまう（WebFetch は承認を求めている）。
 * 埋め込みの画像（data:）と、ストリーミング中の書きかけの画像（streamdown:）はそのまま表示する。
 */
const SafeImage = ({
  node: _node,
  ...props
}: ComponentProps<"img"> & { node?: unknown }) => {
  const src = typeof props.src === "string" ? props.src : undefined;
  if (src?.startsWith("monet:visualization/"))
    return <EmbeddedVisualization src={src} alt={props.alt ?? ""} />;
  if (src !== undefined && isInlineImageSrc(src)) {
    return <DefaultImage {...props} srcSet={undefined} />;
  }
  const label = props.alt?.trim() || "画像";
  if (src === undefined || !/^https?:\/\//i.test(src)) {
    return <span className="text-muted-foreground">[{label}]</span>;
  }
  return (
    <a
      href={src}
      target="_blank"
      rel="noreferrer"
      title={`外部の画像は自動で読み込みません。クリックすると新しいタブで開きます: ${src}`}
      data-external-image=""
      className="inline-flex items-center gap-1 text-muted-foreground underline"
    >
      <ImageIcon className="size-4 shrink-0" aria-hidden />
      {label}
    </a>
  );
};

/** ストリーミング中は書きかけの URL への状態問い合わせを待つ。 */
const MarkdownStreamingContext = createContext(false);

const MarkdownGitHubStatusIcon = ({ url }: { url: string }) => {
  const streaming = useContext(MarkdownStreamingContext);
  return <GitHubStatusIcon url={url} variant="inline" enabled={!streaming} />;
};

/** 本文に置いた目印と、そこに表示する Codex の記法。streaming は続きがまだ届くか。 */
const CodexDirectiveContext = createContext<{
  nonce: string;
  blocks: ReadonlyMap<string, CodexDirectiveBlock>;
  streaming: boolean;
}>({ nonce: "", blocks: new Map(), streaming: false });

const CodexDirectiveElement = ({
  marker = "",
  inline = false,
}: {
  marker?: string;
  inline?: boolean;
}) => {
  const { nonce, blocks, streaming } = useContext(CodexDirectiveContext);
  const block = blocks.get(marker);
  // 本文の更新に描画が追いつく前の目印は出さない。ほかは、本文に書かれていた文字列
  if (block === undefined)
    return marker.startsWith(`codexdirective${nonce}n`) ? null : marker;
  // 書きかけの記法は続きが届くまで出さない。届かずに終わったら、元の文字列を見せる
  if (block.kind === "pending" && streaming) return null;
  if (inline) return block.source;
  if (block.kind === "pending") return <p>{block.source}</p>;
  return (
    <CodexDirectiveItem
      directive={block.directive}
      renderLink={(href) => (
        <DefaultLink key={href} href={href}>
          {href}
        </DefaultLink>
      )}
    />
  );
};

/** `<picture>` の `<source srcset>` も外部の画像を読み込むので描画しない（中の `<img>` が代わりに出る）。 */
const NoSource = () => null;

/**
 * チャットのメッセージ本文。GFM・コードハイライト・KaTeX・Mermaid・CJK の強調に対応し、
 * ストリーミング中の書きかけの Markdown（閉じていないコードブロックなど）も崩さずに表示する（#17）。
 *
 * - wikiLinks: 回答の Wiki 引用（#79）を画面内のリンクにする
 * - termMatcher: 本文の用語を Wiki の用語ページに結び付ける（#81）。コード・数式・リンクの中は対象外
 * - codexDirectives: Codex の回答の制御用記法（`::browser-complete{…}` など）を読みやすく表示する。
 *   streaming は、この本文の続きがまだ届くか
 * - taskLinks: 回答のタスクへのリンク（`#task-<id>`。#363）を、タスクの画面へのリンクにする
 */
export const Markdown = ({
  text,
  transform,
  streaming = false,
  files,
  cosenseLinks = false,
  wikiLinks,
  taskLinks,
  termMatcher,
  citations,
  codexDirectives,
}: {
  text: string;
  /** 表示の前に本文へ行う変換（出典・タスクのリンク化など）。Codex の記法の属性には行わない。 */
  transform?: ((text: string) => string) | undefined;
  streaming?: boolean;
  files?: FileScope;
  cosenseLinks?: boolean;
  wikiLinks?: WikiLinks;
  taskLinks?: TaskLinks | undefined;
  termMatcher?: (text: string) => TermMatch[];
  /** 本文の出典（`#cite-<n>` のリンクをバッジにする。#258）。 */
  citations?: readonly CitationSource[] | undefined;
  codexDirectives?: { streaming: boolean } | undefined;
}) => {
  // 上書きするコンポーネントの型が描画のたびに変わると、中の状態（用語の説明の開閉など）が消える。
  // 型は「使うかどうか」だけで決め、wikiLinks の中身は ref から読む
  const columnDocument = useColumnDocument();
  const linksRef = useRef(wikiLinks);
  linksRef.current = wikiLinks;
  const citationsRef = useRef(citations);
  citationsRef.current = citations;
  const taskLinksRef = useRef(taskLinks);
  taskLinksRef.current = taskLinks;
  const hasFiles = files !== undefined && !streaming;
  const hasTerms = termMatcher !== undefined || hasFiles;
  const hasCodexDirectives = codexDirectives !== undefined;
  const directivesStreaming = codexDirectives?.streaming ?? false;
  const [nonce] = useState(createCodexDirectiveNonce);
  const marked = useMemo(
    () =>
      hasCodexDirectives
        ? markCodexDirectives(text, nonce)
        : { text, blocks: new Map<string, CodexDirectiveBlock>() },
    [text, nonce, hasCodexDirectives],
  );
  const sourceRef = useRef(marked.text);
  sourceRef.current = marked.text;
  const directiveContext = useMemo(
    () => ({ nonce, blocks: marked.blocks, streaming: directivesStreaming }),
    [nonce, marked, directivesStreaming],
  );
  const components = useMemo<Components>(() => {
    return {
      // Cosense・Slack のリンクには、いつも先頭にサービスのアイコンを付ける（#275）
      a: (props: ComponentProps<"a"> & { "data-cosense-link"?: boolean }) => {
        if (
          cosenseLinks &&
          props["data-cosense-link"] &&
          props.href?.startsWith("https://cosen.se/")
        ) {
          return (
            <a
              href={props.href}
              className="wrap-anywhere font-medium text-primary underline"
              target="_blank"
              rel="noreferrer"
            >
              <ServiceIcon service="cosense" />
              {props.children}
            </a>
          );
        }
        if (
          cosenseLinks &&
          props.href === "streamdown:incomplete-link" &&
          typeof props.children === "string" &&
          /^\/[\w-]+\//.test(props.children)
        ) {
          return `[${props.children}`;
        }
        const n = citationNumberFromHref(props.href);
        const source =
          n === undefined
            ? undefined
            : citationsRef.current?.find((item) => item.n === n);
        if (source !== undefined) {
          return (
            <CitationBadge
              source={source}
              wikiHref={linksRef.current?.href}
              onOpenWiki={(pageId) => linksRef.current?.onOpen(pageId)}
            />
          );
        }
        const taskLink = taskLinkFromHref(props.href);
        if (taskLink !== undefined) {
          const { taskId, index } = taskLink;
          const tasks = taskLinksRef.current;
          if (tasks === undefined) return props.children;
          return (
            <a
              href={tasks.href(taskId)}
              data-task-link={taskId}
              className="task-link"
              onClick={(event) => {
                // 修飾キー付きのクリック（新しいタブ・ウィンドウ）はブラウザに任せる
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return;
                }
                event.preventDefault();
                taskLinksRef.current?.onOpen(
                  taskId,
                  index === undefined
                    ? undefined
                    : {
                        source: sourceRef.current,
                        index,
                        element: event.currentTarget,
                      },
                );
              }}
            >
              {props.children}
            </a>
          );
        }
        const pageId = pageIdFromHref(props.href);
        const links = linksRef.current;
        if (
          pageId === undefined &&
          links?.notePageId &&
          props.href?.startsWith("#")
        ) {
          const section = sectionLinkOf(
            props.href.replace(/^#user-content-/, "#"),
          );
          if (section)
            return (
              <a
                href={props.href}
                className="font-medium text-primary underline decoration-dotted"
                onClick={(event) => {
                  event.preventDefault();
                  if (links.notePageId)
                    requestNoteSection(links.notePageId, section.anchor);
                }}
              >
                {props.children}
              </a>
            );
        }
        if (pageId === undefined || links === undefined) {
          const origin =
            typeof window === "undefined" ? undefined : window.location.origin;
          const local =
            origin === undefined || props.href === undefined
              ? null
              : URL.parse(props.href, origin);
          if (
            local !== null &&
            local.origin === origin &&
            local.search === "" &&
            local.hash === "" &&
            chatIdFromPath(local.pathname) !== undefined
          ) {
            // 同じタブで開くと、起動時に受け取ったトークンを引き継げる。
            return (
              <a
                href={local.pathname}
                className="font-medium text-primary underline"
              >
                {props.children}
              </a>
            );
          }
          const service = linkServiceOf(props.href);
          if (service !== undefined) {
            return (
              <DefaultLink {...props}>
                <ServiceIcon service={service} />
                {props.children}
              </DefaultLink>
            );
          }
          if (
            props.href !== undefined &&
            parseGitHubItemUrl(props.href) !== undefined
          ) {
            return (
              <DefaultLink {...props}>
                <MarkdownGitHubStatusIcon url={props.href} />
                {props.children}
              </DefaultLink>
            );
          }
          return <DefaultLink {...props} />;
        }
        if (links.available?.(pageId) === false)
          return <span>{props.children}</span>;
        return (
          <a
            href={links.href(pageId)}
            data-wiki-page={pageId}
            data-wiki-section={
              sectionFromHref(props.href) === undefined
                ? undefined
                : decodeSection(sectionFromHref(props.href) ?? "")
            }
            className="font-medium text-primary underline decoration-dotted"
            onClick={(event) => {
              event.preventDefault();
              const anchor = sectionFromHref(props.href);
              if (anchor !== undefined) requestNoteSection(pageId, anchor);
              linksRef.current?.onOpen(pageId);
            }}
          >
            {props.children}
          </a>
        );
      },
      img: SafeImage,
      source: NoSource,
      ...(hasTerms ? { span: TermSpan } : {}),
      ...(hasCodexDirectives
        ? { [CODEX_DIRECTIVE_TAG]: CodexDirectiveElement }
        : {}),
    };
  }, [cosenseLinks, hasTerms, hasCodexDirectives]);
  const rehypePlugins = useMemo(
    () => [
      ...imagePlugins,
      ...(hasCodexDirectives ? [rehypeCodexDirectives] : []),
      ...(cosenseLinks ? [rehypeCosenseLinks] : []),
      ...(hasFiles ? [rehypeAnswerFiles] : []),
      ...(termMatcher === undefined ? [] : [rehypeWikiTerms(termMatcher)]),
    ],
    [cosenseLinks, termMatcher, hasFiles, hasCodexDirectives],
  );
  return (
    <FileContext value={files}>
      <MarkdownStreamingContext value={streaming}>
        <CodexDirectiveContext value={directiveContext}>
          <Streamdown
            // Streamdown は rehypePlugins の変化では描き直さないので、用語の一覧が変わったら作り直す
            key={`${hasFiles}-${cosenseLinks}-${hasCodexDirectives}-${termMatcher === undefined ? "plain" : matcherKey(termMatcher)}`}
            portal={columnDocument?.body}
            plugins={plugins}
            remarkPlugins={remarkPlugins}
            isAnimating={streaming}
            components={components}
            rehypePlugins={rehypePlugins}
            urlTransform={(url, key, node) =>
              key === "src" && url.startsWith("monet:visualization/")
                ? url
                : defaultUrlTransform(url, key, node)
            }
          >
            {transform === undefined ? marked.text : transform(marked.text)}
          </Streamdown>
        </CodexDirectiveContext>
      </MarkdownStreamingContext>
    </FileContext>
  );
};
