import { code, type HighlightResult } from "@streamdown/code";
import { Copy, RefreshCw, X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { fileReference } from "../lib/answer-files.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { useColumnDocument } from "./column-window.tsx";
import { Markdown } from "./markdown.tsx";
import { Button } from "./ui/button.tsx";

export type FileScope = { api: ApiClient; chatId: string };
export const FileContext = createContext<FileScope | undefined>(undefined);

const batches = new WeakMap<
  ApiClient,
  Map<string, Map<string, ((paths: string[]) => void)[]>>
>();
function lookup(
  { api, chatId }: FileScope,
  path: string,
  notify: (paths: string[]) => void,
) {
  const chats =
    batches.get(api) ??
    new Map<string, Map<string, ((paths: string[]) => void)[]>>();
  batches.set(api, chats);
  let pending = chats.get(chatId);
  if (!pending) {
    const group = new Map<string, ((paths: string[]) => void)[]>();
    pending = group;
    chats.set(chatId, group);
    queueMicrotask(async () => {
      chats.delete(chatId);
      const paths = [...group.keys()];
      for (let i = 0; i < paths.length; i += 64) {
        const rows = await api.files
          .matches({ chatId, paths: paths.slice(i, i + 64) })
          .catch(() => []);
        for (const row of rows)
          for (const callback of group.get(row.requested) ?? [])
            callback(row.paths);
      }
    });
  }
  pending.set(path, [...(pending.get(path) ?? []), notify]);
}

export function FileLink({
  value,
  children,
}: {
  value: string;
  children: ReactNode;
}) {
  const scope = useContext(FileContext);
  const ref = fileReference(value);
  const [paths, setPaths] = useState<string[]>([]);
  const [shown, setShown] = useState(false);
  const doc = useColumnDocument() ?? document;
  const api = scope?.api;
  const chatId = scope?.chatId;
  const path = ref?.path;
  useEffect(() => {
    let active = true;
    setPaths([]);
    setShown(false);
    if (api && chatId && path)
      lookup({ api, chatId }, path, (paths) => {
        if (active) setPaths(paths);
      });
    return () => {
      active = false;
    };
  }, [api, chatId, path]);
  useEffect(() => {
    if (!shown) return;
    const close = () => setShown(false);
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    doc.addEventListener("monet-open-file", close);
    doc.addEventListener("keydown", closeOnEscape, true);
    return () => {
      doc.removeEventListener("monet-open-file", close);
      doc.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [doc, shown]);
  if (!scope || !ref || paths.length === 0) return <>{children}</>;
  return (
    <>
      <button
        type="button"
        data-file-link=""
        title="ファイルを開く"
        className="cursor-pointer select-text text-left text-sky-700 underline decoration-double underline-offset-4 dark:text-sky-300"
        onClick={() => {
          if (!doc.getSelection()?.isCollapsed) return;
          doc.dispatchEvent(new Event("monet-open-file"));
          setShown(true);
        }}
      >
        {children}
      </button>
      {shown &&
        createPortal(
          <FilePane
            {...scope}
            paths={paths}
            line={ref.line}
            end={ref.end}
            close={() => setShown(false)}
          />,
          doc.body,
        )}
    </>
  );
}

type ReadResult = Awaited<ReturnType<ApiClient["files"]["read"]>>;
function FilePane({
  api,
  chatId,
  paths,
  line,
  end,
  close,
}: FileScope & {
  paths: string[];
  line: number | undefined;
  end: number | undefined;
  close: () => void;
}) {
  const [request, reload] = useState({
    path: paths.length === 1 ? paths[0] : undefined,
  });
  const { path } = request;
  const [result, setResult] = useState<ReadResult>();
  const [preview, setPreview] = useState(false);
  const [copied, setCopied] = useState("");
  useEffect(() => {
    if (!request.path) return;
    let active = true;
    setResult(undefined);
    api.files
      .read({ chatId, path: request.path })
      .then((data) => {
        if (active) setResult(data);
      })
      .catch(() => {
        if (active) setResult({ error: "ファイルを読み取れませんでした。" });
      });
    return () => {
      active = false;
    };
  }, [api, chatId, request]);
  const markdown = path && /\.(?:md|mdx|markdown|mdown)$/i.test(path);
  return (
    <aside
      data-file-pane=""
      aria-label="ファイルビュアー"
      className="fixed inset-y-0 right-0 z-[80] flex w-full flex-col border-l bg-background text-foreground shadow-xl sm:w-[48vw]"
    >
      <header className="flex items-center gap-2 border-b p-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold">
            {path?.split("/").at(-1) ?? "ファイルを選択"}
          </h2>
          <p className="wrap-anywhere text-muted-foreground text-xs">{path}</p>
        </div>
        {path && (
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label="パスをコピー"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(path);
                  setCopied("コピーしました");
                } catch {
                  setCopied("コピーできませんでした");
                }
              }}
            >
              <Copy />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="読み直す"
              onClick={() => reload({ path })}
            >
              <RefreshCw />
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          size="icon"
          aria-label="ファイルを閉じる"
          onClick={close}
        >
          <X />
        </Button>
      </header>
      {!path ? (
        <div className="grid gap-2 p-4">
          {paths.map((p) => (
            <Button
              key={p}
              variant="outline"
              className="h-auto justify-start whitespace-normal break-all text-left"
              onClick={() => {
                reload({ path: p });
              }}
            >
              {p}
            </Button>
          ))}
        </div>
      ) : !result ? (
        <p className="p-4">読み込み中…</p>
      ) : result.text === undefined ? (
        <p role="alert" className="p-4">
          {result.error}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-muted-foreground text-xs">
            <span>
              最終更新 {new Date(result.modified).toLocaleString("ja-JP")}
            </span>
            <span role="status">{copied}</span>
            {markdown && (
              <Button
                variant="outline"
                size="sm"
                className="ml-auto"
                onClick={() => setPreview(!preview)}
              >
                {preview ? "ソース" : "プレビュー"}
              </Button>
            )}
          </div>
          {result.truncated && (
            <p className="bg-muted px-4 py-2 text-sm">
              大きいファイルのため先頭128 KBまで表示しています。
            </p>
          )}
          {preview ? (
            <div className="min-h-0 overflow-auto p-4">
              <Markdown text={result.text} />
            </div>
          ) : (
            <Source text={result.text} path={path} line={line} end={end} />
          )}
        </>
      )}
    </aside>
  );
}

function Source({
  text,
  path,
  line,
  end,
}: {
  text: string;
  path: string;
  line: number | undefined;
  end: number | undefined;
}) {
  const target = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState<HighlightResult>();
  const lines = useMemo(() => text.split(/\r?\n/), [text]);
  useEffect(() => {
    const ext = path.split(".").at(-1)?.toLowerCase();
    const language = code.getSupportedLanguages().find((lang) => lang === ext);
    if (!language || text.length > 65000) return;
    let active = true;
    const result = code.highlight(
      { code: text, language, themes: code.getThemes() },
      (r) => {
        if (active) setHighlight(r);
      },
    );
    if (result) setHighlight(result);
    return () => {
      active = false;
    };
  }, [path, text]);
  useEffect(() => {
    if (line) target.current?.scrollIntoView({ block: "center" });
  }, [line]);
  return (
    <div className="min-h-0 overflow-auto py-3 font-mono text-xs leading-6">
      {line && line > lines.length && (
        <p className="px-4 text-muted-foreground">
          指定行は表示範囲にありません。
        </p>
      )}
      <div className="w-max min-w-full">
        {lines.map((content, i) => {
          const n = i + 1;
          const selected =
            line !== undefined && n >= line && n <= (end ?? line);
          return (
            <div
              key={n}
              data-file-line={n}
              ref={n === line ? target : undefined}
              className={
                selected
                  ? "whitespace-pre bg-amber-200/60 dark:bg-amber-900/60"
                  : "whitespace-pre"
              }
            >
              <span className="inline-block w-14 select-none pr-3 text-right text-muted-foreground">
                {n}
              </span>
              {highlight?.tokens[i]?.map((token) => (
                <span
                  key={token.offset}
                  className="dark:text-[var(--shiki-dark)]!"
                  style={{ color: token.color, ...token.htmlStyle }}
                >
                  {token.content}
                </span>
              )) ?? content}
            </div>
          );
        })}
      </div>
    </div>
  );
}
