import {
  ArrowLeft,
  Network,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  RELATION_DESCRIPTION_MAX,
  RELATION_GROUP_MAX,
} from "../../chat/visualization.ts";
import {
  frameNameOf,
  gatherFrames,
  newFrameName,
  overlappingFrames,
  relationFrames,
} from "../../wiki/relation-frames.ts";
import { type GraphItem, uniqueOffset } from "../../wiki/relation-graph.ts";
import {
  DEFAULT_RELATION_LAYOUT,
  RELATION_LAYOUTS,
  type RelationLayoutId,
} from "../../wiki/relation-layout-options.ts";
import { visualizationMarkdown } from "../../wiki/visualization-references.ts";
import { useNoteGraphTarget } from "../lib/note-graph-target.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { relationGroups } from "../lib/relation-groups.ts";
import { wikiFromPath } from "../lib/route.ts";
import { useColumnDocument } from "./column-window.tsx";
import { frameElementId, RelationFlowCanvas } from "./relation-flow-canvas.tsx";
import { RelationFrameInspector } from "./relation-frame-inspector.tsx";
import {
  RELATION_GRAPH_TOGGLE_SIDEBAR,
  RelationGraphWorkspace,
} from "./relation-graph-workspace.tsx";
import { Button } from "./ui/button.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

const notifyVisualizationChanged = () =>
  window.dispatchEvent(new Event("monet-visualization-changed"));

type Props = {
  api: ApiClient;
  noteId: string;
  title: string;
  taskId?: string | undefined;
  chatId?: string | undefined;
  selectionRequest?: { excerpt: string } | undefined;
  environmentWiki?: boolean | undefined;
  launchGraphId?: string | undefined;
  onUpdated?: (() => void) | undefined;
};
type Node = Extract<GraphItem, { kind: "node" }>;
type List = Awaited<ReturnType<ApiClient["relationGraph"]["list"]>>;
type Graph = Awaited<ReturnType<ApiClient["relationGraph"]["get"]>>;
type Review = Awaited<ReturnType<ApiClient["relationGraph"]["preview"]>>;
const field = "min-w-0 rounded border bg-background px-2 py-1 text-sm";
const position = (node: Node) => ({ x: node.x ?? 16, y: node.y ?? 16 });
const getError = (error: unknown) =>
  error instanceof Error ? error.message : "処理できませんでした。";

export const NoteRelationGraph = ({
  api,
  noteId,
  title,
  taskId,
  chatId,
  selectionRequest,
  environmentWiki,
  onUpdated,
  launchGraphId,
}: Props) => {
  const fieldId = useId();
  const [deleting, setDeleting] = useState(false);
  const [externalUpdate, setExternalUpdate] = useState(false);
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<List>();
  const [graph, setGraph] = useState<Graph>();
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [name, setName] = useState(title);
  const [items, setItems] = useState<GraphItem[]>([]);
  const [layout, setLayout] = useState<RelationLayoutId>(
    DEFAULT_RELATION_LAYOUT,
  );
  const [arranged, setArranged] = useState(0);
  const [arranging, setArranging] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [review, setReview] = useState<Review>();
  const [accepted, setAccepted] = useState<number[]>([]);
  const [destinations, setDestinations] = useState<Record<number, string>>({});
  const [direction, setDirection] = useState<"graph" | "notes">("graph");
  const [evidence, setEvidence] = useState<{
    title: string;
    before: string;
    quote: string;
    after: string;
    missing: boolean;
  }>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [previewMessage, setPreviewMessage] = useState("");
  const scope = { noteId, taskId, chatId, environmentWiki };
  const run = async (action: () => Promise<void>) => {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(getError(cause));
    } finally {
      setWorking(false);
    }
  };
  const loadList = async () => {
    setList(await api.relationGraph.list(scope));
  };
  const chooseGraph = async (graphId: string) => {
    const result = await api.relationGraph.get({ ...scope, graphId });
    // メインノートから開いた図は同じノートの既存 ?graph= URL で再度開ける。
    // サイドノート・別ウィンドウでは元のチャット/ノートの URL を書き換えない。
    if (
      columnDocument === undefined &&
      wikiFromPath(window.location.pathname)?.pageId === noteId
    ) {
      const url = new URL(window.location.href);
      url.searchParams.set("graph", result.id);
      launchedGraph.current = result.id;
      window.history.replaceState(window.history.state, "", url);
    }

    setReview(undefined);
    setPreviewMessage("");
    setEvidence(undefined);
    setGraph(result);
    setExternalUpdate(false);
    setDeleting(false);
    setName(result.title);
    setItems(result.state.items);
    setSelected(undefined);
    setSelectedIds([]);
    setInspectorOpen(false);
  };
  const begin = (excerpt?: string) => {
    setGraph(undefined);
    setNotice("");
    setDeleting(false);
    setEvidence(undefined);
    setReview(undefined);
    setPreviewMessage("");
    setName(`${title}の関係図`);
    setPicked({ [noteId]: excerpt ?? "" });
    setOpen(true);
    setSourcesOpen(
      (columnDocument?.defaultView?.innerWidth ?? window.innerWidth) >= 1024,
    );
    setInspectorOpen(false);
    void run(loadList);
  };
  const returnFocus = useRef<HTMLElement | undefined>(undefined);
  const [sourcesOpen, setSourcesOpen] = useState(
    () => window.innerWidth >= 1024,
  );
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const columnDocument = useColumnDocument();
  const marker = useNoteGraphTarget(
    {
      title,
      open: (focus) => {
        // 既に開いた図・未保存の編集を再起動で破棄しない。
        if (open) return;
        returnFocus.current = focus;
        begin();
      },
    },
    columnDocument,
  );
  const seenSelection = useRef<Props["selectionRequest"]>(undefined);
  useEffect(() => {
    if (
      selectionRequest === undefined ||
      selectionRequest === seenSelection.current
    )
      return;
    seenSelection.current = selectionRequest;
    begin(selectionRequest.excerpt);
  });
  const dirty =
    graph !== undefined &&
    (name !== graph.title ||
      JSON.stringify(items) !== JSON.stringify(graph.state.items));
  const launchedGraph = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (launchGraphId === undefined || launchedGraph.current === launchGraphId)
      return;
    launchedGraph.current = launchGraphId;
    begin();
    void run(() => chooseGraph(launchGraphId));
  });
  const openByIdRef = useRef<(graphId: string) => void>(undefined);
  openByIdRef.current = (graphId: string) => {
    begin();
    void run(() => chooseGraph(graphId));
  };
  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (
        event as CustomEvent<{ noteId?: string; graphId?: string }>
      ).detail;
      if (detail?.noteId === noteId && typeof detail.graphId === "string") {
        openByIdRef.current?.(detail.graphId);
      }
    };
    window.addEventListener("monet-open-relation-graph", onOpen);
    return () =>
      window.removeEventListener("monet-open-relation-graph", onOpen);
  }, [noteId]);
  const latestView = useRef({ graph, dirty, open, review, working, deleting });
  latestView.current = { graph, dirty, open, review, working, deleting };
  const latestItems = useRef(items);
  latestItems.current = items;
  const arrange = () =>
    run(async () => {
      setNotice("");
      setArranging(true);
      const next = await api.relationGraph
        .arrange({ items, layout })
        .finally(() => setArranging(false));
      // 待つ間に編集した内容や、開き直した別の図を、古い配置で上書きしない。
      if (
        latestItems.current !== items ||
        latestView.current.graph !== graph ||
        latestView.current.review !== undefined
      ) {
        setNotice(
          "並べ直している間に図が変わったため、配置は変えていません。もう一度お試しください。",
        );
        return;
      }
      setItems(next);
      setArranged((count) => count + 1);
    });
  const refreshRef = useRef<(() => Promise<void>) | undefined>(undefined);
  refreshRef.current = async () => {
    if (!open || !graph || working || deleting) return;
    try {
      const latest = await api.relationGraph.list(scope);
      const current = () =>
        latestView.current.open &&
        !latestView.current.working &&
        !latestView.current.deleting &&
        latestView.current.graph?.id === graph.id &&
        latestView.current.graph?.revision === graph.revision;
      if (!current()) return;
      setList(latest);
      if (!latest.graphs.some(({ id }) => id === graph.id)) {
        setNotice("表示していた関係図は削除されたか、参照できなくなりました。");
        setGraph(undefined);
        setReview(undefined);
        setExternalUpdate(false);
        return;
      }
      const row = await api.relationGraph.get({ ...scope, graphId: graph.id });
      if (!current() || row.revision === graph.revision) return;
      if (latestView.current.dirty || latestView.current.review)
        setExternalUpdate(true);
      else {
        setGraph(row);
        setName(row.title);
        setItems(row.state.items);
        setSelected(undefined);
        setEvidence(undefined);
        setPreviewMessage("");
        setExternalUpdate(false);
      }
    } catch {
      // 一時的な接続エラーで編集中の図は破棄しない。
    }
  };
  useEffect(() => {
    if (!open || !graph?.id) return;
    const timer = setInterval(() => void refreshRef.current?.(), 3000);
    return () => clearInterval(timer);
  }, [open, graph?.id]);
  const nodes = items.filter((item) => item.kind === "node");
  const item = items.find((value) => value.id === selected);
  const frames = relationFrames(items);
  const frame = frames.find(({ name }) => frameElementId(name) === selected);
  const crossing = overlappingFrames(items);
  const selectedNodes = nodes.filter((node) => selectedIds.includes(node.id));
  const edit = (value: GraphItem) =>
    setItems((previous) =>
      previous.map((entry) => (entry.id === value.id ? value : entry)),
    );
  const check = (id: number, enabled: boolean) =>
    setAccepted((value) =>
      enabled ? [...value, id] : value.filter((n) => n !== id),
    );

  const clearGraphLink = () => {
    if (
      columnDocument === undefined &&
      wikiFromPath(window.location.pathname)?.pageId === noteId
    ) {
      const url = new URL(window.location.href);
      url.searchParams.delete("graph");
      window.history.replaceState(window.history.state, "", url);
    }
  };
  const closeWorkspace = () => {
    if (
      dirty ||
      working ||
      (review && !window.confirm("未適用の差分を破棄してノートに戻りますか？"))
    )
      return;
    setOpen(false);
    clearGraphLink();
    const previous = returnFocus.current;
    returnFocus.current = undefined;
    previous?.ownerDocument.defaultView?.requestAnimationFrame(() => {
      if (previous.isConnected && previous.getClientRects().length)
        previous.focus();
    });
  };
  const selectItem = (id: string | undefined) => {
    setSelected(id);
    setEvidence(undefined);
    if (id !== undefined) {
      setInspectorOpen(true);
      if ((columnDocument?.defaultView?.innerWidth ?? window.innerWidth) < 1024)
        setSourcesOpen(false);
    }
  };
  const canLeave = () =>
    !working &&
    ((!dirty && !review) ||
      window.confirm("保存していない関係図の変更を破棄して移動しますか？"));
  const canvas =
    graph === undefined ? undefined : (
      <RelationFlowCanvas
        key={graph.id}
        items={items}
        arranged={arranged}
        selected={selected}
        readOnly={working || !!review || graph.mergedSources}
        onSelect={selectItem}
        onSelection={(ids) =>
          setSelectedIds((prev) =>
            JSON.stringify(ids) === JSON.stringify(prev) ? prev : ids,
          )
        }
        onMove={(positions) => {
          if (review || working) return;
          setItems((previous) =>
            previous.map((entry) =>
              entry.kind === "node" && positions[entry.id] !== undefined
                ? { ...entry, ...positions[entry.id] }
                : entry,
            ),
          );
        }}
        onConnect={(connection) => {
          if (working || review || items.length >= 150) return;
          if (
            !nodes.some((node) => node.id === connection.source) ||
            !nodes.some((node) => node.id === connection.target)
          )
            return;
          const id = crypto.randomUUID();
          setItems((previous) =>
            previous.length >= 150
              ? previous
              : [
                  ...previous,
                  {
                    kind: "edge",
                    id,
                    label: "関係",
                    from: connection.source,
                    to: connection.target,
                    inferred: true,
                    evidence: [],
                  },
                ],
          );
          selectItem(id);
        }}
      />
    );
  const workspace =
    open && marker.current !== null ? (
      <RelationGraphWorkspace
        anchor={marker.current}
        canLeave={canLeave}
        dirty={dirty || !!review || working}
      >
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-card px-3 py-2 min-h-12">
          {columnDocument === undefined && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="タスクサイドバーを切り替える"
              onClick={() =>
                window.dispatchEvent(new Event(RELATION_GRAPH_TOGGLE_SIDEBAR))
              }
            >
              <PanelLeft />
            </Button>
          )}

          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label="関係図を閉じる"
            disabled={working || dirty}
            onClick={closeWorkspace}
          >
            <ArrowLeft /> ノートに戻る
          </Button>
          <span className="text-muted-foreground text-sm"> / </span>
          <span className="truncate text-muted-foreground text-sm">
            {title}
          </span>
          <span className="text-muted-foreground text-sm"> / </span>
          <h2 className="font-semibold text-sm">関係図</h2>
          <div className="flex-1" />
          <span
            role="status"
            className="rounded-full bg-muted px-2 py-1 text-xs"
          >
            {working
              ? "処理中"
              : dirty
                ? "未保存の変更"
                : graph
                  ? "保存済み"
                  : "新規作成"}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="図と出典の一覧を切り替える"
            aria-pressed={sourcesOpen}
            onClick={() => {
              setSourcesOpen(!sourcesOpen);
              if (
                !sourcesOpen &&
                (columnDocument?.defaultView?.innerWidth ?? window.innerWidth) <
                  1024
              )
                setInspectorOpen(false);
            }}
          >
            <PanelLeft />
          </Button>
          {graph && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="インスペクターを切り替える"
              aria-pressed={inspectorOpen}
              onClick={() => {
                setInspectorOpen(!inspectorOpen);
                if (
                  !inspectorOpen &&
                  (columnDocument?.defaultView?.innerWidth ??
                    window.innerWidth) < 1024
                )
                  setSourcesOpen(false);
              }}
            >
              <PanelRight />
            </Button>
          )}
        </header>
        <div className="shrink-0 px-3 text-sm">
          {notice && (
            <p role="status" className="text-sm">
              {notice}
            </p>
          )}
          {externalUpdate && (
            <p role="status" className="text-sm">
              別の場所で関係図が更新されました。未保存編集を破棄してから読み込み直せます。
            </p>
          )}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          {working && (
            <p role="status" className="text-muted-foreground text-sm">
              処理中…
            </p>
          )}
        </div>
        {graph !== undefined && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <input
                className={field}
                aria-label="図の名前"
                value={name}
                maxLength={200}
                disabled={!!review}
                onChange={(e) => setName(e.target.value)}
              />
              <Button
                type="button"
                size="sm"
                disabled={
                  arranging ||
                  !dirty ||
                  !name.trim() ||
                  externalUpdate ||
                  graph.mergedSources
                }
                onClick={() =>
                  void run(async () => {
                    await api.relationGraph.edit({
                      ...scope,
                      graphId: graph.id,
                      revision: graph.revision,
                      title: name,
                      items,
                    });
                    notifyVisualizationChanged();
                    await loadList();
                    await chooseGraph(graph.id);
                  })
                }
              >
                図を保存
              </Button>
              {dirty && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setName(graph.title);
                    setItems(graph.state.items);
                  }}
                >
                  図の未保存編集を破棄
                </Button>
              )}
              {!dirty && !review && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(visualizationMarkdown(graph.title, graph.id))
                      .then(() => setNotice("Markdown参照をコピーしました。"))
                      .catch(() =>
                        setError("クリップボードにコピーできませんでした。"),
                      );
                  }}
                >
                  Markdown参照をコピー
                </Button>
              )}
              {!dirty && !review && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="関係図を削除…"
                  title="関係図を削除"
                  onClick={() => setDeleting(true)}
                >
                  <Trash2 />
                </Button>
              )}
              {!dirty && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="読み込み直す"
                  title="読み込み直す"
                  onClick={() => void run(() => chooseGraph(graph.id))}
                >
                  <RefreshCw />
                </Button>
              )}
            </div>
            {graph.state.sources.length > 0 && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-2 py-1">
                <span className="font-medium text-xs">AI同期</span>
                {graph.mergedSources && (
                  <p className="text-muted-foreground text-sm">
                    マージ元のノートを参照する関係図です。元の根拠を保持するため同期できません。
                  </p>
                )}
                {graph.notesChanged && (
                  <span className="text-muted-foreground text-xs">
                    参照ノートに未同期の変更があります
                  </span>
                )}
                {graph.graphChanged && (
                  <span className="text-muted-foreground text-xs">
                    関係図に未同期の変更があります
                  </span>
                )}
                {(["graph", "notes"] as const).map((target) => (
                  <Button
                    key={target}
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={dirty || !!review || graph.mergedSources}
                    onClick={() =>
                      void run(async () => {
                        setPreviewMessage("");
                        setEvidence(undefined);
                        const next = await api.relationGraph.preview({
                          ...scope,
                          graphId: graph.id,
                          revision: graph.revision,
                          direction: target,
                        });
                        setDirection(target);
                        setAccepted([]);
                        setDestinations({});
                        if (next.entries.length) {
                          setReview(next);
                          setInspectorOpen(true);
                        } else
                          setPreviewMessage(
                            "反映できる変更候補はありませんでした。",
                          );
                      })
                    }
                  >
                    {target === "graph" ? "図に反映" : "ノートに反映"}
                  </Button>
                ))}
              </div>
            )}
            {previewMessage && (
              <p role="status" className="text-sm">
                {previewMessage}
              </p>
            )}
          </div>
        )}
        {deleting && graph !== undefined && (
          <div className="mx-3 mt-2 shrink-0">
            {deleting && (
              <section
                aria-label="関係図の削除を確認"
                className="grid gap-2 rounded border p-3"
              >
                <p className="text-sm">
                  関係図「{graph.title}
                  」を削除します。元に戻せません。ノートの本文は変わりません。
                </p>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setDeleting(false)}
                  >
                    取りやめる
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={dirty}
                    onClick={() =>
                      void run(async () => {
                        await api.relationGraph.delete({
                          ...scope,
                          graphId: graph.id,
                          revision: graph.revision,
                          title: graph.title,
                        });
                        notifyVisualizationChanged();
                        clearGraphLink();
                        setGraph(undefined);
                        setDeleting(false);
                        setNotice(`関係図「${graph.title}」を削除しました。`);
                        await loadList();
                      })
                    }
                  >
                    関係図を削除
                  </Button>
                </div>
              </section>
            )}
          </div>
        )}
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {sourcesOpen && (
            <aside
              aria-label="関係図と出典"
              className="flex w-48 min-w-36 max-w-80 shrink-0 resize-x flex-col gap-3 overflow-auto border-r bg-card p-3 max-sm:w-36"
            >
              <div className="flex items-center justify-between gap-1">
                <h3 className="font-semibold text-sm">関係図</h3>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="新しい関係図"
                  disabled={working || dirty || !!review}
                  onClick={() => {
                    clearGraphLink();
                    begin();
                  }}
                >
                  <Plus />
                </Button>
              </div>
              {!!list?.graphs.length && (
                <div className="grid gap-1">
                  {list.graphs.map((entry) => (
                    <Button
                      key={entry.id}
                      type="button"
                      variant="ghost"
                      className="justify-start truncate"
                      disabled={working || dirty || !!review}
                      onClick={() => void run(() => chooseGraph(entry.id))}
                    >
                      {entry.title}
                    </Button>
                  ))}
                </div>
              )}

              {graph && (
                <div className="grid gap-2 border-t pt-3">
                  <h3 className="font-semibold text-sm">出典ノート</h3>
                  {graph.state.sources.map((source) => (
                    <div
                      key={source.noteId}
                      className="rounded border bg-background p-2 text-xs"
                    >
                      <div className="font-medium">
                        {list?.notes.find((note) => note.id === source.noteId)
                          ?.title ?? source.noteId}
                      </div>
                      <p className="mt-1 line-clamp-3 text-muted-foreground">
                        {source.excerpt ?? "ノート全体"}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </aside>
          )}
          {graph === undefined ? (
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-muted/20 p-6">
              <div className="mx-auto grid max-w-xl gap-4 rounded-xl border bg-card p-6 shadow-sm">
                <div className="flex gap-3 items-center">
                  <div className="rounded-lg border bg-muted p-3">
                    <Network className="size-6" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-xl">関係図を作成</h3>
                    <p className="text-muted-foreground text-sm">
                      出典ノートを選択して、関係を図にまとめます。
                    </p>
                  </div>
                </div>
                <label className="grid gap-1">
                  新しい図の名前
                  <input
                    className={field}
                    value={name}
                    maxLength={200}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <fieldset
                  className="grid gap-3 rounded-lg border p-4"
                  disabled={working}
                >
                  <legend>参照するノート（12件まで）</legend>
                  {list?.notes.map((note) => {
                    const enabled = picked[note.id] !== undefined;
                    return (
                      <div className="grid gap-1" key={note.id}>
                        <label className="flex gap-2">
                          <input
                            type="checkbox"
                            checked={enabled}
                            disabled={note.id === noteId}
                            onChange={(e) => {
                              const isChecked = e.target.checked;
                              setPicked((current) => {
                                const next = { ...current };
                                if (isChecked) next[note.id] = "";
                                else delete next[note.id];
                                return next;
                              });
                            }}
                          />
                          {note.title}
                        </label>
                        {enabled && (
                          <textarea
                            className={field}
                            rows={2}
                            maxLength={16000}
                            aria-label={`${note.title}の参照範囲`}
                            placeholder="参照したい原文を貼る（空欄ならノート全体）"
                            value={picked[note.id]}
                            onChange={(e) => {
                              const value = e.target.value;
                              setPicked((current) => ({
                                ...current,
                                [note.id]: value,
                              }));
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                </fieldset>
                <Button
                  type="button"
                  disabled={
                    working ||
                    !list ||
                    !name.trim() ||
                    Object.keys(picked).length > 12
                  }
                  onClick={() =>
                    void run(async () => {
                      const row = await api.relationGraph.create({
                        ...scope,
                        title: name,
                        sources: Object.entries(picked).map(
                          ([noteId, excerpt]) => ({
                            noteId,
                            excerpt: excerpt || undefined,
                          }),
                        ),
                      });
                      notifyVisualizationChanged();
                      await loadList();
                      await chooseGraph(row.id);
                    })
                  }
                >
                  関係図を生成
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                {!review && (
                  <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
                    <Button
                      size="sm"
                      type="button"
                      variant="outline"
                      disabled={items.length >= 150}
                      onClick={() => {
                        const id = crypto.randomUUID();
                        setItems([
                          ...items,
                          {
                            kind: "node",
                            id,
                            label: "新しいノード",
                            inferred: true,
                            evidence: [],
                            x: 16,
                            y: Math.min(
                              12000,
                              Math.max(
                                0,
                                ...nodes.map((node) => position(node).y),
                              ) + 64,
                            ),
                          },
                        ]);
                        setSelected(id);
                        setInspectorOpen(true);
                      }}
                    >
                      ノードを追加
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      variant="outline"
                      disabled={nodes.length < 2 || items.length >= 150}
                      onClick={() => {
                        const from =
                          item?.kind === "node" ? item.id : nodes[0]?.id;
                        const to = nodes.find((node) => node.id !== from)?.id;
                        if (!from || !to) return;
                        const id = crypto.randomUUID();
                        setItems([
                          ...items,
                          {
                            kind: "edge",
                            id,
                            label: "関係",
                            from,
                            to,
                            inferred: true,
                            evidence: [],
                          },
                        ]);
                        setSelected(id);
                        setInspectorOpen(true);
                      }}
                    >
                      線を追加
                    </Button>
                    <span className="flex items-center gap-1">
                      <select
                        className={field}
                        aria-label="配置方法"
                        value={layout}
                        onChange={(e) => {
                          const next = RELATION_LAYOUTS.find(
                            ({ id }) => id === e.target.value,
                          );
                          if (next !== undefined) setLayout(next.id);
                        }}
                      >
                        {RELATION_LAYOUTS.map(({ id, label }) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="sm"
                        type="button"
                        variant="outline"
                        disabled={working || nodes.length === 0}
                        onClick={() => void arrange()}
                      >
                        自動整列
                      </Button>
                      <HelpTooltip label="配置方法">
                        選んだ配置方法で図の全体を並べ直します。枠の中のノードは枠ごとにまとめます。手で動かした位置も変わります。「図を保存」を押すまでは保存しません。
                        {RELATION_LAYOUTS.map(({ id, label, help }) => (
                          <span key={id} className="mt-1 block">
                            <strong>{label}</strong>: {help}
                          </span>
                        ))}
                      </HelpTooltip>
                    </span>
                    <span className="flex items-center gap-1">
                      <Button
                        size="sm"
                        type="button"
                        variant="outline"
                        disabled={selectedNodes.length === 0}
                        onClick={() => {
                          const name = newFrameName(items);
                          const ids = new Set(
                            selectedNodes.map(({ id }) => id),
                          );
                          setItems(
                            items.map((entry) =>
                              entry.kind === "node" && ids.has(entry.id)
                                ? { ...entry, frame: name }
                                : entry,
                            ),
                          );
                          selectItem(frameElementId(name));
                        }}
                      >
                        枠で囲む
                      </Button>
                      <HelpTooltip label="枠">
                        選んだノードを、名前の付いた枠で囲みます。枠の名前を押すと、名前や中に入れるノードを変えられます。名前をドラッグすると、中のノードごと動きます。
                      </HelpTooltip>
                    </span>
                    {selectedIds.length > 1 && (
                      <Button
                        size="sm"
                        variant="outline"
                        type="button"
                        onClick={() => {
                          if (
                            !window.confirm(
                              `${selectedIds.length}件の選択要素と接続線を削除しますか？`,
                            )
                          )
                            return;
                          const ids = new Set(selectedIds);
                          setItems((previous) =>
                            previous.filter(
                              (element) =>
                                !ids.has(element.id) &&
                                (element.kind !== "edge" ||
                                  (!ids.has(element.from) &&
                                    !ids.has(element.to))),
                            ),
                          );
                          selectItem(undefined);
                          setSelectedIds([]);
                        }}
                      >
                        選択した{selectedIds.length}件を削除
                      </Button>
                    )}

                    <select
                      className={field}
                      aria-label="編集する要素"
                      value={selected ?? ""}
                      onChange={(e) => selectItem(e.target.value || undefined)}
                    >
                      <option value="">要素を選択</option>
                      {frames.map(({ name }) => (
                        <option key={name} value={frameElementId(name)}>
                          枠: {name}
                        </option>
                      ))}
                      {items.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.kind === "node" ? "ノード" : "線"}:{" "}
                          {entry.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {!review && crossing.length > 0 && (
                  <div
                    role="status"
                    className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs"
                  >
                    <span className="min-w-0 break-words">
                      枠「{crossing.join("」「")}
                      」に、中に入っていないノードか別の枠が重なっています。
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setItems(gatherFrames(items, crossing))}
                    >
                      重なった枠を下に並べる
                    </Button>
                  </div>
                )}
                <div className="min-h-0 flex-1">{canvas}</div>
                <div className="flex shrink-0 items-center gap-3 border-t px-3 py-1.5 text-xs text-muted-foreground">
                  <span>{nodes.length} ノード</span>
                  <span>{items.length - nodes.length} 接続</span>
                  {frames.length > 0 && <span>{frames.length} 枠</span>}
                  <span>
                    ドラッグで移動 · ハンドルをつないで接続 · Shiftで複数選択
                  </span>
                </div>
              </div>
              {inspectorOpen && (
                <aside
                  aria-label="関係図のインスペクター"
                  className="w-72 min-w-52 max-w-[min(100%,32rem)] shrink-0 resize-x overflow-y-auto border-l bg-card max-sm:w-52"
                >
                  <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b bg-card px-3 py-2">
                    <h3 className="font-semibold text-sm">
                      {review ? "AI差分レビュー" : "インスペクター"}
                    </h3>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setInspectorOpen(false)}
                    >
                      隠す
                    </Button>
                  </header>
                  {frame && !review && (
                    <RelationFrameInspector
                      frame={frame}
                      items={items}
                      onChange={(next, name) => {
                        setItems(next);
                        setSelected(
                          name === undefined ? undefined : frameElementId(name),
                        );
                      }}
                    />
                  )}
                  {!item && !frame && !review && (
                    <p className="p-4 text-sm text-muted-foreground">
                      ノードや線を選ぶと、名前・接続・出典を確認できます。
                    </p>
                  )}
                  {item && !review && (
                    <div className="grid gap-3 p-3">
                      <div className="grid gap-2">
                        <input
                          aria-label="要素の名前"
                          className={field}
                          value={item.label}
                          maxLength={200}
                          onChange={(e) =>
                            edit({ ...item, label: e.target.value })
                          }
                        />
                        {item.kind === "edge" &&
                          (["from", "to"] as const).map((key) => (
                            <select
                              aria-label={key === "from" ? "接続元" : "接続先"}
                              key={key}
                              className={field}
                              value={item[key]}
                              onChange={(e) =>
                                edit({ ...item, [key]: e.target.value })
                              }
                            >
                              {nodes.map((node) => (
                                <option key={node.id} value={node.id}>
                                  {node.label}
                                </option>
                              ))}
                            </select>
                          ))}
                        <div className="grid gap-1">
                          <span className="flex items-center gap-1 text-xs">
                            <label htmlFor={`${fieldId}-group`}>グループ</label>
                            <HelpTooltip label="グループ">
                              同じグループの要素を同じ色で表示します。色が付くのは6グループまでです。
                            </HelpTooltip>
                          </span>
                          <input
                            id={`${fieldId}-group`}
                            className={field}
                            list={`${fieldId}-groups`}
                            value={item.group ?? ""}
                            maxLength={RELATION_GROUP_MAX}
                            onChange={(e) =>
                              edit({
                                ...item,
                                group: e.target.value || undefined,
                              })
                            }
                          />
                          <datalist id={`${fieldId}-groups`}>
                            {relationGroups(items).map(({ name }) => (
                              <option key={name} value={name} />
                            ))}
                          </datalist>
                        </div>
                        {item.kind === "node" && frames.length > 0 && (
                          <div className="grid gap-1">
                            <label
                              htmlFor={`${fieldId}-frame`}
                              className="text-xs"
                            >
                              枠
                            </label>
                            <select
                              id={`${fieldId}-frame`}
                              className={field}
                              value={frameNameOf(item) ?? ""}
                              onChange={(e) =>
                                edit({
                                  ...item,
                                  frame: e.target.value || undefined,
                                })
                              }
                            >
                              <option value="">なし</option>
                              {frames.map(({ name }) => (
                                <option key={name} value={name}>
                                  {name}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                        <div className="grid gap-1">
                          <label
                            htmlFor={`${fieldId}-description`}
                            className="text-xs"
                          >
                            説明
                          </label>
                          <textarea
                            id={`${fieldId}-description`}
                            className={field}
                            rows={3}
                            value={item.description ?? ""}
                            maxLength={RELATION_DESCRIPTION_MAX}
                            onChange={(e) =>
                              edit({
                                ...item,
                                description: e.target.value || undefined,
                              })
                            }
                          />
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            if (
                              !window.confirm(
                                "選んだ要素と接続された線を図から削除しますか？",
                              )
                            )
                              return;
                            setItems(
                              items.filter(
                                (entry) =>
                                  entry.id !== item.id &&
                                  (item.kind !== "node" ||
                                    entry.kind !== "edge" ||
                                    (entry.from !== item.id &&
                                      entry.to !== item.id)),
                              ),
                            );
                            setSelected(undefined);
                            setEvidence(undefined);
                          }}
                        >
                          要素を削除
                        </Button>
                      </div>
                      {item.inferred && (
                        <p className="text-muted-foreground text-sm">
                          推測、または根拠未確認
                        </p>
                      )}
                      {item.evidence.map(({ noteId, quote }) => (
                        <Button
                          key={JSON.stringify([noteId, quote])}
                          type="button"
                          variant="outline"
                          size="sm"
                          className="justify-start overflow-hidden"
                          onClick={() =>
                            void run(async () => {
                              const resolved = await api.wiki.get({
                                id: noteId,
                              });
                              const note =
                                resolved.id === noteId
                                  ? resolved
                                  : (
                                      await api.wiki.mergedSources({
                                        pageId: resolved.id,
                                      })
                                    ).find((source) => source.id === noteId);
                              if (note === undefined)
                                throw new Error(
                                  "根拠となる元ノートを開けません。",
                                );
                              const at = uniqueOffset(note.body, quote);
                              setEvidence({
                                title: note.title,
                                quote,
                                missing: at < 0,
                                before: at < 0 ? "" : note.body.slice(0, at),
                                after:
                                  at < 0
                                    ? ""
                                    : note.body.slice(at + quote.length),
                              });
                            })
                          }
                        >
                          <span className="truncate">
                            根拠を開く:{" "}
                            {
                              list?.notes.find((note) => note.id === noteId)
                                ?.title
                            }
                            「{quote}」
                          </span>
                        </Button>
                      ))}
                      {evidence && (
                        <div className="grid gap-1 rounded bg-muted p-2 text-sm">
                          <strong>
                            {evidence.title}
                            {evidence.missing
                              ? "（現在のノートで箇所を特定できません）"
                              : ""}
                          </strong>
                          <p className="max-h-64 overflow-y-auto whitespace-pre-wrap">
                            {evidence.before}
                            <mark
                              ref={(node) => {
                                node?.scrollIntoView({
                                  block: "nearest",
                                  inline: "nearest",
                                });
                              }}
                            >
                              {evidence.quote}
                            </mark>
                            {evidence.after}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                  {review && (
                    <div className="grid gap-3 p-3">
                      <h3 className="font-medium">
                        {direction === "graph" ? "図" : "ノート"}に反映する差分
                      </h3>
                      <p className="text-muted-foreground text-sm">
                        確認した候補だけを選んで適用します。重なる変更はどちらかを選んでください。
                      </p>
                      {review.entries.map((entry, index) => {
                        const change = entry.change;
                        const before =
                          "op" in change ? entry.current?.label : change.before;
                        const after =
                          "op" in change
                            ? change.op === "remove"
                              ? "削除"
                              : change.item.label
                            : change.after;
                        return (
                          <label
                            key={`${review.id}:${JSON.stringify(change)}`}
                            className="grid gap-1 rounded border p-2 text-sm"
                          >
                            <span className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={accepted.includes(index)}
                                onChange={(e) => check(index, e.target.checked)}
                              />
                              {entry.conflict
                                ? "競合あり（表示された差分で更新する）"
                                : "採用"}
                              {"noteId" in change &&
                                ` · ${list?.notes.find((note) => note.id === change.noteId)?.title ?? change.noteId}`}
                            </span>
                            {"noteId" in change && !change.before && (
                              <select
                                aria-label="追記先ノート"
                                className={field}
                                value={destinations[index] ?? change.noteId}
                                onChange={(event) => {
                                  const noteId = event.target.value;
                                  setDestinations((current) => ({
                                    ...current,
                                    [index]: noteId,
                                  }));
                                  check(index, false);
                                }}
                              >
                                {graph.state.sources
                                  .filter(
                                    (source) => source.excerpt === undefined,
                                  )
                                  .map((source) => (
                                    <option
                                      key={source.noteId}
                                      value={source.noteId}
                                    >
                                      {list?.notes.find(
                                        (note) => note.id === source.noteId,
                                      )?.title ?? source.noteId}
                                    </option>
                                  ))}
                              </select>
                            )}
                            {entry.conflict && entry.current && (
                              <span>現在の図: {entry.current.label}</span>
                            )}
                            {entry.conflict &&
                              "baseline" in entry &&
                              entry.baseline && (
                                <span>同期時の図: {entry.baseline.label}</span>
                              )}
                            {before && (
                              <del className="whitespace-pre-wrap break-words bg-red-500/10">
                                {before}
                              </del>
                            )}
                            <span className="whitespace-pre-wrap break-words bg-green-500/10">
                              {after || "（削除）"}
                            </span>
                          </label>
                        );
                      })}
                      <div className="flex gap-2">
                        <Button
                          type="button"
                          disabled={!accepted.length}
                          onClick={() =>
                            void run(async () => {
                              await api.relationGraph.apply({
                                ...scope,
                                graphId: graph.id,
                                reviewId: review.id,
                                accepted,
                                acknowledged: accepted.filter(
                                  (index) =>
                                    review.entries[index]?.conflict ||
                                    destinations[index] !== undefined,
                                ),
                                destinations: Object.entries(destinations).map(
                                  ([index, noteId]) => ({
                                    index: Number(index),
                                    noteId,
                                  }),
                                ),
                              });
                              notifyVisualizationChanged();
                              if (direction === "notes") onUpdated?.();
                              await chooseGraph(graph.id);
                            })
                          }
                        >
                          選んだ差分を適用
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => {
                            setReview(undefined);
                            setAccepted([]);
                          }}
                        >
                          取り消し
                        </Button>
                      </div>
                    </div>
                  )}
                </aside>
              )}
            </>
          )}
        </div>
      </RelationGraphWorkspace>
    ) : null;
  return (
    <>
      <span ref={marker} hidden />
      {workspace}
    </>
  );
};
