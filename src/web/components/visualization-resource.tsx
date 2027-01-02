import { createContext, useContext, useEffect, useRef, useState } from "react";
import {
  type Visualization,
  visualizationSchema,
} from "../../chat/visualization.ts";
import type { WikiPageDto } from "../../router.ts";
import {
  MAX_VISUALIZATION_BUNDLE_BYTES,
  parseVisualizationExportZip,
  type VisualizationExport,
  visualizationExportZip,
} from "../../wiki/visualization-export.ts";
import {
  parseVisualizationReference,
  type VisualizationReference,
  visualizationHref,
  visualizationMarkdown,
} from "../../wiki/visualization-references.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";
import { VisualizationCard } from "./visualization-card.tsx";

export type VisualizationScope = {
  api: ApiClient;
  noteId: string;
  taskId?: string | undefined;
  chatId?: string | undefined;
  environmentWiki?: boolean | undefined;
};
export const VisualizationScopeContext = createContext<
  VisualizationScope | undefined
>(undefined);
type Resource = Awaited<ReturnType<ApiClient["visualization"]["get"]>>;
const changed = () =>
  window.dispatchEvent(new Event("monet-visualization-changed"));
const inputOf = ({ api: _api, ...rest }: VisualizationScope) => rest;
const scopeKey = (scope: VisualizationScope) => JSON.stringify(inputOf(scope));
const errorMessage = (err: unknown) =>
  err instanceof Error ? err.message : "図を操作できません。";
const download = (value: VisualizationExport, name: string) => {
  const url = URL.createObjectURL(
    new Blob([visualizationExportZip(value)], { type: "application/zip" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const useResource = (
  scope: VisualizationScope,
  ref: VisualizationReference,
) => {
  const key = JSON.stringify([scopeKey(scope), ref.id, ref.revision]);
  const [state, setState] = useState<{
    key: string;
    row?: Resource;
    failed?: boolean;
  }>();
  const generation = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 所属と参照キーで再取得する
  useEffect(() => {
    let active = true;
    const load = async () => {
      const request = ++generation.current;
      try {
        const row = await scope.api.visualization.get({
          ...inputOf(scope),
          ...ref,
        });
        if (active && generation.current === request) setState({ key, row });
      } catch {
        if (active && generation.current === request)
          setState({ key, failed: true });
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    const onChange = () => void load();
    window.addEventListener("monet-visualization-changed", onChange);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("monet-visualization-changed", onChange);
    };
  }, [key, scope.api]);
  return state?.key === key ? state : undefined;
};
const openRelationEditor = (noteId: string, graphId: string) =>
  window.dispatchEvent(
    new CustomEvent("monet-open-relation-graph", {
      detail: { noteId, graphId },
    }),
  );
const samples: { label: string; data: Visualization }[] = [
  {
    label: "棒グラフ",
    data: {
      kind: "bar",
      title: "新しい図",
      categories: ["項目 A"],
      series: [{ name: "系列 A", values: [1] }],
    },
  },
  {
    label: "折れ線グラフ",
    data: {
      kind: "line",
      title: "新しい折れ線グラフ",
      categories: ["項目 A", "項目 B"],
      series: [{ name: "系列 A", values: [1, 2] }],
    },
  },
  {
    label: "フロー図",
    data: {
      kind: "flow",
      title: "新しいフロー図",
      nodes: [
        { id: "start", label: "開始" },
        { id: "end", label: "完了" },
      ],
      edges: [{ from: "start", to: "end" }],
    },
  },
  {
    label: "関係図",
    data: {
      kind: "relation",
      title: "新しい関係図",
      nodes: [
        { id: "a", label: "要素 A" },
        { id: "b", label: "要素 B" },
      ],
      edges: [{ id: "e1", from: "a", to: "b", label: "関連" }],
    },
  },
];
const sample: Visualization = samples[0]?.data ?? {
  kind: "bar",
  title: "新しい図",
  categories: ["項目 A"],
  series: [{ name: "系列 A", values: [1] }],
};
function ResourceForm({
  api,
  initial,
  showTemplates = false,
  onSubmit,
  onCancel,
}: {
  api: ApiClient;
  initial: Visualization;
  showTemplates?: boolean;
  onSubmit: (data: Visualization) => Promise<void>;
  onCancel: () => void;
}) {
  const [raw, setRaw] = useState(() => JSON.stringify(initial, null, 2));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = (() => {
    try {
      return visualizationSchema.safeParse(JSON.parse(raw));
    } catch {
      return undefined;
    }
  })();
  // 座標を省いた関係図も、保存した後と同じ配置で見せる。
  const draft = parsed?.success ? JSON.stringify(parsed.data) : undefined;
  const [placed, setPlaced] = useState<{
    draft: string;
    data: Visualization;
  }>();
  useEffect(() => {
    if (draft === undefined) return;
    const data = JSON.parse(draft) as Visualization;
    if (
      data.kind !== "relation" ||
      data.nodes.every(({ x, y }) => x !== undefined && y !== undefined)
    )
      return;
    let cancelled = false;
    api.visualization
      .place({ data, current: showTemplates ? undefined : initial })
      .then((data) => {
        if (!cancelled) setPlaced({ draft, data });
      })
      // 下書きの表示だけなので、失敗したら格子に並べたまま見せる。
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, draft, initial, showTemplates]);
  return (
    <div className="space-y-2 rounded border p-2 text-sm">
      {showTemplates && (
        <div className="flex flex-wrap gap-1">
          {samples.map((template) => (
            <Button
              key={template.data.kind}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setRaw(JSON.stringify(template.data, null, 2))}
            >
              {template.label}
            </Button>
          ))}
        </div>
      )}
      <label className="block">
        図のデータ（JSON）
        <textarea
          aria-label="図のデータ"
          className="block w-full min-h-44 border font-mono text-xs p-2"
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
        />
      </label>
      {parsed?.success ? (
        <VisualizationCard
          data={
            placed !== undefined && placed.draft === draft
              ? placed.data
              : parsed.data
          }
        />
      ) : (
        <p role="alert">図の形式が不正です。</p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={!parsed?.success || busy}
          onClick={async () => {
            if (!parsed?.success) return;
            setBusy(true);
            setError("");
            try {
              await onSubmit(parsed.data);
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          図を保存
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onCancel}>
          キャンセル
        </Button>
      </div>
    </div>
  );
}
export type EmbeddedEditor = {
  setSrc: (src: string) => void;
  remove: () => void;
};
export function EmbeddedVisualization({
  src,
  alt,
  editor,
  scope: explicitScope,
}: {
  src: string;
  alt: string;
  scope?: VisualizationScope | undefined;
  editor?: EmbeddedEditor | undefined;
}) {
  const inherited = useContext(VisualizationScopeContext);
  const scope = explicitScope ?? inherited;
  const ref = parseVisualizationReference(src);
  return scope && ref ? (
    <VisualizationBlock
      key={JSON.stringify([scopeKey(scope), src])}
      scope={scope}
      reference={ref}
      alt={alt}
      editor={editor}
    />
  ) : (
    <span className="text-muted-foreground">
      [図を利用できません: {alt || "図"}]
    </span>
  );
}
function VisualizationBlock({
  scope,
  reference,
  alt,
  editor,
}: {
  scope: VisualizationScope;
  reference: VisualizationReference;
  alt: string;
  editor?: EmbeddedEditor | undefined;
}) {
  const state = useResource(scope, reference);
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState<number[]>([]);
  const [error, setError] = useState("");
  const row = state?.row;
  if (!row)
    return (
      <span className="text-muted-foreground" role="status">
        {state?.failed ? `図を利用できません: ${alt}` : "図を読み込み中…"}
        {editor && (
          <Button size="sm" variant="ghost" onClick={editor.remove}>
            参照を削除
          </Button>
        )}
      </span>
    );
  return (
    <span className="block space-y-2 my-2" data-visualization-resource={row.id}>
      <VisualizationCard data={row.data} />
      <span className="flex flex-wrap gap-2 items-center text-xs text-muted-foreground">
        {reference.revision === undefined ? "最新版" : "固定版"} {row.revision}
        {row.data.kind === "relation" && !row.deleted && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => openRelationEditor(scope.noteId, row.id)}
          >
            関係図エディタで開く
          </Button>
        )}
        {editor && (
          <>
            {reference.revision === undefined ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  editor.setSrc(visualizationHref(row.id, row.revision))
                }
              >
                版を固定
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={row.deleted}
                onClick={() => editor.setSrc(visualizationHref(row.id))}
              >
                固定を解除
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={row.deleted || reference.revision !== undefined}
              onClick={() => setEditing(!editing)}
            >
              図のデータを編集
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                try {
                  const list = await scope.api.visualization.history({
                    ...inputOf(scope),
                    id: row.id,
                  });
                  setHistory(list.map((item) => item.revision));
                } catch {
                  setError("履歴を取得できません。");
                }
              }}
            >
              版を選択
            </Button>
            <Button size="sm" variant="ghost" onClick={editor.remove}>
              参照を削除
            </Button>
          </>
        )}
      </span>
      {editor && history.length > 0 && (
        <label className="text-xs">
          固定する版
          <select
            aria-label="固定する版"
            value={reference.revision ?? ""}
            onChange={(e) =>
              editor.setSrc(visualizationHref(row.id, Number(e.target.value)))
            }
          >
            <option value="" disabled>
              版を選択
            </option>
            {history.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <span role="alert">{error}</span>}
      {editing && (
        <ResourceForm
          api={scope.api}
          initial={row.data}
          onCancel={() => setEditing(false)}
          onSubmit={async (data) => {
            await scope.api.visualization.update({
              ...inputOf(scope),
              id: row.id,
              expectedRevision: row.revision,
              data,
            });
            changed();
            setEditing(false);
          }}
        />
      )}
    </span>
  );
}
/** 保存先の既存本文は置き換えず、確認して末尾に追記する。 */
function VisualizationRestore({
  scope,
  onImported,
}: {
  scope: VisualizationScope;
  onImported: (page: WikiPageDto) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState<{
    bundle: VisualizationExport;
    preview: Awaited<ReturnType<ApiClient["visualization"]["previewImport"]>>;
  }>();
  const select = async (file: File) => {
    setBusy(true);
    setError("");
    setStatus("");
    setPending(undefined);
    try {
      if (file.size > MAX_VISUALIZATION_BUNDLE_BYTES)
        throw new Error("8 MiB 以下のMonet ZIPを選んでください。");
      const bundle = parseVisualizationExportZip(
        new Uint8Array(await file.arrayBuffer()),
      );
      const preview = await scope.api.visualization.previewImport({
        ...inputOf(scope),
        bundle,
      });
      setPending({ bundle, preview });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        aria-expanded={open}
        disabled={busy}
        onClick={() => {
          setOpen(!open);
          setError("");
          setPending(undefined);
          setStatus("");
        }}
      >
        ZIPから図とノートを復元
      </Button>
      {status && (
        <p className="basis-full" role="status">
          {status}
        </p>
      )}
      {open && (
        <div className="basis-full border rounded p-2 space-y-2">
          <label className="block">
            Monetの書き出しZIP（8 MiB以下）
            <input
              className="block max-w-full"
              type="file"
              accept=".zip,application/zip"
              aria-label="図のZIPを選択"
              disabled={busy}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void select(file);
              }}
            />
          </label>
          {busy && <p role="status">図の復元を処理中…</p>}
          {error && <p role="alert">{error}</p>}
          {pending && (
            <section
              aria-label="復元のプレビュー"
              className="rounded border p-2 space-y-2"
            >
              <p>
                「{pending.preview.title}」の末尾に{" "}
                {pending.preview.importedCharacters} 文字を追記します。既存の{" "}
                {pending.preview.existingCharacters} 文字は保持します。
              </p>
              <p>
                新規の図 {pending.preview.created}{" "}
                件、同じ所属内で一致する既存図の再利用 {pending.preview.reused}{" "}
                件、復元する参照版 {pending.preview.revisions}{" "}
                件。IDが競合する場合は新しいIDに置き換え、版番号は保持します。
              </p>
              <details>
                <summary>追記するMarkdown</summary>
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs">
                  {pending.bundle.markdown}
                </pre>
              </details>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError("");
                    try {
                      const result = await scope.api.visualization.importBundle(
                        {
                          ...inputOf(scope),
                          bundle: pending.bundle,
                          expectedUpdatedAt: pending.preview.expectedUpdatedAt,
                          digest: pending.preview.digest,
                        },
                      );
                      setPending(undefined);
                      setOpen(false);
                      setStatus("図とノート本文を復元しました。");
                      onImported(result.page);
                    } catch (err) {
                      setError(errorMessage(err));
                      setPending(undefined);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  復元を確定（末尾に追記）
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => setPending(undefined)}
                >
                  キャンセル
                </Button>
              </div>
            </section>
          )}
        </div>
      )}
    </>
  );
}

type LibraryProps = {
  scope: VisualizationScope;
  onInsert?: ((text: string) => void) | undefined;
  canExport?: boolean;
  onImported?: ((page: WikiPageDto) => void) | undefined;
};
export function VisualizationLibrary(props: LibraryProps) {
  return <ScopedVisualizationLibrary key={scopeKey(props.scope)} {...props} />;
}
function ScopedVisualizationLibrary({
  scope,
  onInsert,
  canExport = false,
  onImported,
}: LibraryProps) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Resource[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Resource | "new">();
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const key = scopeKey(scope);
  const request = useRef(0);
  const refresh = async () => {
    const n = ++request.current;
    try {
      const result = await scope.api.visualization.list(inputOf(scope));
      if (n === request.current) setRows(result);
    } catch {
      if (n === request.current) setError("図を取得できません。");
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: scope の同一性は key で比較
  useEffect(() => {
    setRows([]);
    setError("");
    setEditing(undefined);
    setConfirmDelete(undefined);
    if (open) void refresh();
    return () => {
      request.current++;
    };
  }, [key, open]);
  return (
    <section aria-label="図のリソース" className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          図のリソース
        </Button>
        {canExport && (
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              try {
                download(
                  await scope.api.visualization.export(inputOf(scope)),
                  "monet-note-visualizations.zip",
                );
              } catch {
                setError("参照する図を含む書き出しに失敗しました。");
              }
            }}
          >
            図を含めて書き出す
          </Button>
        )}
        {onImported && (
          <VisualizationRestore
            scope={scope}
            onImported={(page) => {
              onImported(page);
              changed();
              if (open) void refresh();
            }}
          />
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {open && (
        <div className="border rounded p-2 space-y-2">
          <div className="flex gap-2">
            <input
              aria-label="図の検索"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="図を検索"
              className="border rounded min-w-0 flex-1 px-2"
            />
            <Button size="sm" onClick={() => setEditing("new")}>
              新しい図
            </Button>
          </div>
          {rows
            .filter((r) =>
              r.data.title
                .toLocaleLowerCase()
                .includes(query.toLocaleLowerCase()),
            )
            .map((row) => (
              <div key={row.id} className="space-y-1 border rounded p-2">
                <details>
                  <summary>
                    {row.data.title}（版 {row.revision}）
                  </summary>
                  <VisualizationCard data={row.data} />
                </details>
                <div className="flex flex-wrap gap-1">
                  {onInsert && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          onInsert(
                            visualizationMarkdown(row.data.title, row.id),
                          )
                        }
                      >
                        挿入
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          onInsert(
                            visualizationMarkdown(
                              row.data.title,
                              row.id,
                              row.revision,
                            ),
                          )
                        }
                      >
                        固定版を挿入
                      </Button>
                    </>
                  )}
                  {row.data.kind === "relation" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openRelationEditor(scope.noteId, row.id)}
                    >
                      関係図エディタで開く
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setEditing(row)}
                  >
                    編集
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setConfirmDelete(row.id)}
                  >
                    削除
                  </Button>
                  {confirmDelete === row.id && (
                    <span className="flex flex-wrap items-center gap-1">
                      参照中の図は削除できません。削除しますか？
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={async () => {
                          try {
                            await scope.api.visualization.delete({
                              ...inputOf(scope),
                              id: row.id,
                              expectedRevision: row.revision,
                            });
                            setConfirmDelete(undefined);
                            changed();
                            await refresh();
                          } catch (err) {
                            setError(errorMessage(err));
                          }
                        }}
                      >
                        削除を確定
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmDelete(undefined)}
                      >
                        キャンセル
                      </Button>
                    </span>
                  )}
                </div>
              </div>
            ))}
          {editing && (
            <ResourceForm
              api={scope.api}
              key={editing === "new" ? "new" : editing.id}
              initial={editing === "new" ? sample : editing.data}
              showTemplates={editing === "new"}
              onCancel={() => setEditing(undefined)}
              onSubmit={async (data) => {
                if (editing === "new")
                  await scope.api.visualization.create({
                    ...inputOf(scope),
                    data,
                  });
                else
                  await scope.api.visualization.update({
                    ...inputOf(scope),
                    id: editing.id,
                    expectedRevision: editing.revision,
                    data,
                  });
                setEditing(undefined);
                changed();
                await refresh();
              }}
            />
          )}
        </div>
      )}
    </section>
  );
}
export function ChatVisualization({
  api,
  data,
  chatId,
  messageId,
  toolCallId,
  disabled,
}: {
  api: ApiClient;
  data: Visualization;
  chatId: string;
  messageId: string;
  toolCallId: string;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<
    Awaited<ReturnType<ApiClient["visualization"]["chatNotes"]>>
  >([]);
  const [noteId, setNoteId] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async () => {
    setOpen(true);
    setBusy(true);
    setStatus("");
    try {
      const rows = await api.visualization.chatNotes({ chatId });
      setNotes(rows);
      setNoteId(rows[0]?.id ?? "");
    } catch {
      setStatus("ノート一覧を取得できません。");
    } finally {
      setBusy(false);
    }
  };
  const save = async (append: boolean) => {
    setBusy(true);
    setStatus("");
    try {
      const result = await api.visualization.saveFromChat({
        chatId,
        messageId,
        toolCallId,
        noteId,
        append,
      });
      changed();
      if (append) setStatus("ノートに追加しました。");
      else {
        const markdown = visualizationMarkdown(result.data.title, result.id);
        await navigator.clipboard.writeText(markdown);
        setStatus("Markdown参照をコピーしました。");
      }
    } catch (err) {
      setStatus(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1">
      <VisualizationCard data={data} />
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || busy}
        onClick={() => (open ? setOpen(false) : void load())}
      >
        図をノートに保存
      </Button>
      {open && (
        <div className="space-y-1 border p-2 rounded text-sm">
          <label>
            保存先のノート
            <select
              aria-label="保存先のノート"
              className="block border rounded w-full"
              value={noteId}
              onChange={(e) => setNoteId(e.target.value)}
            >
              {notes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title}（
                  {n.scope === "thread"
                    ? "スレッド限定"
                    : n.scope === "task"
                      ? "タスク限定"
                      : "Wiki"}
                  ）
                </option>
              ))}
            </select>
          </label>
          {!notes.length && !busy && (
            <p>保存先になるノートを先に作成してください。</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={!noteId || busy}
              onClick={() => void save(true)}
            >
              ノートに追加
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!noteId || busy}
              onClick={() => void save(false)}
            >
              Markdown参照をコピー
            </Button>
          </div>
        </div>
      )}
      {status && (
        <p role="status" className="text-xs">
          {status}
        </p>
      )}
    </div>
  );
}
