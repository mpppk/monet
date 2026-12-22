import { X } from "lucide-react";
import { type PointerEvent, useEffect, useId, useRef, useState } from "react";
import {
  type GraphItem,
  graphLayout,
  uniqueOffset,
} from "../../wiki/relation-graph.ts";
import { useNoteGraphTarget } from "../lib/note-graph-target.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { useColumnDocument } from "./column-window.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";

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

const Canvas = ({
  items,
  selected,
  onSelect,
  onMove,
}: {
  items: GraphItem[];
  selected: string | undefined;
  onSelect: (id: string) => void;
  onMove: (id: string, x: number, y: number) => void;
}) => {
  const arrow = useId();
  const nodes = items.filter((item) => item.kind === "node");
  const positions = new Map(nodes.map((node) => [node.id, position(node)]));
  const [drag, setDrag] = useState<{
    id: string;
    x: number;
    y: number;
    clientX: number;
    clientY: number;
  }>();
  const start = (event: PointerEvent<HTMLButtonElement>, node: Node) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({
      id: node.id,
      ...position(node),
      clientX: event.clientX,
      clientY: event.clientY,
    });
    onSelect(node.id);
  };
  const width = Math.max(400, ...nodes.map((node) => position(node).x + 174));
  const height = Math.max(210, ...nodes.map((node) => position(node).y + 70));
  return (
    <div
      className="overflow-auto rounded border bg-muted/30"
      style={{ maxHeight: 360 }}
    >
      <div className="relative" style={{ width, height }}>
        <svg
          aria-hidden
          className="absolute inset-0 text-muted-foreground"
          width={width}
          height={height}
        >
          <defs>
            <marker
              id={arrow}
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="4"
              orient="auto"
            >
              <path fill="currentColor" d="M 0 0 L 8 4 L 0 8 z" />
            </marker>
          </defs>
          {items.map((item) => {
            if (item.kind !== "edge") return null;
            const from = positions.get(item.from);
            const to = positions.get(item.to);
            if (!from || !to) return null;
            const x1 = from.x + 74;
            const y1 = from.y + 21;
            const x2 = to.x + 74;
            const y2 = to.y + 21;
            const dx = x2 - x1;
            const dy = y2 - y1;
            const factor =
              1 / Math.max(1, Math.abs(dx) / 76, Math.abs(dy) / 23);
            return (
              <g key={item.id}>
                {item.from === item.to ? (
                  <path
                    fill="none"
                    stroke="currentColor"
                    markerEnd={`url(#${arrow})`}
                    d={`M${x1 + 52} ${y1 - 21} C${x1 + 105} ${y1 - 58},${x1 - 105} ${y1 - 58},${x1 - 52} ${y1 - 21}`}
                  />
                ) : (
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2 - dx * factor}
                    y2={y2 - dy * factor}
                    stroke="currentColor"
                    markerEnd={`url(#${arrow})`}
                    strokeDasharray={item.inferred ? "4 3" : undefined}
                  />
                )}
                <text
                  x={(x1 + x2) / 2}
                  y={item.from === item.to ? y1 - 46 : (y1 + y2) / 2 - 5}
                  textAnchor="middle"
                  className="fill-current text-[10px]"
                >
                  {item.label.slice(0, 30)}
                </text>
              </g>
            );
          })}
        </svg>
        {nodes.map((node) => {
          const { x, y } = position(node);
          return (
            <button
              key={node.id}
              type="button"
              title={node.label}
              aria-pressed={selected === node.id}
              className={`absolute h-[42px] w-[148px] cursor-move touch-none truncate rounded border bg-background px-2 text-sm shadow-sm ${selected === node.id ? "border-primary ring-1 ring-primary" : ""}`}
              style={{ left: x, top: y }}
              onClick={() => onSelect(node.id)}
              onPointerDown={(event) => start(event, node)}
              onPointerMove={(event) => {
                if (drag?.id !== node.id) return;
                onMove(
                  node.id,
                  Math.round(
                    Math.max(
                      0,
                      Math.min(12_000, drag.x + event.clientX - drag.clientX),
                    ),
                  ),
                  Math.round(
                    Math.max(
                      0,
                      Math.min(12_000, drag.y + event.clientY - drag.clientY),
                    ),
                  ),
                );
              }}
              onLostPointerCapture={() => setDrag(undefined)}
            >
              {node.label}
            </button>
          );
        })}
      </div>
    </div>
  );
};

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
  const [deleting, setDeleting] = useState(false);
  const [externalUpdate, setExternalUpdate] = useState(false);
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<List>();
  const [graph, setGraph] = useState<Graph>();
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [name, setName] = useState(title);
  const [items, setItems] = useState<GraphItem[]>([]);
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
    setReview(undefined);
    setPreviewMessage("");
    setEvidence(undefined);
    setGraph(result);
    setExternalUpdate(false);
    setDeleting(false);
    setName(result.title);
    setItems(result.state.items);
    setSelected(undefined);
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
    void run(loadList);
  };
  const returnFocus = useRef<HTMLElement | undefined>(undefined);
  const initialFocus = useRef<HTMLInputElement>(null);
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
  useEffect(() => {
    // Radix の FocusScope は元ウィンドウの activeElement も監視しており、
    // 別窓で候補一覧が読み込まれるとダイアログ本体へフォーカスを戻すことがある。
    // ユーザーが別の項目へ移っていない場合だけ、初期入力に戻す。
    const view = columnDocument?.defaultView;
    if (!open || working || view === null || view === undefined) return;
    const frame = view.requestAnimationFrame(() => {
      const input = initialFocus.current;
      const active = columnDocument?.activeElement;
      if (
        input !== null &&
        (active === columnDocument?.body ||
          active === input.closest('[role="dialog"]'))
      )
        input.focus();
    });
    return () => view.cancelAnimationFrame(frame);
  }, [columnDocument, open, working]);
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
  const latestView = useRef({ graph, dirty, open, review, working, deleting });
  latestView.current = { graph, dirty, open, review, working, deleting };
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
  const edit = (value: GraphItem) =>
    setItems((previous) =>
      previous.map((entry) => (entry.id === value.id ? value : entry)),
    );
  const check = (id: number, enabled: boolean) =>
    setAccepted((value) =>
      enabled ? [...value, id] : value.filter((n) => n !== id),
    );

  const dialog = (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !working && !dirty) setOpen(false);
      }}
      title="ノートの関係図"
      className="max-w-[min(56rem,calc(100vw-1rem))]"
      onOpenAutoFocus={(event) => {
        if (columnDocument !== undefined) {
          event.preventDefault();
          initialFocus.current?.focus();
        }
      }}
      onCloseAutoFocus={(event) => {
        const target = returnFocus.current;
        returnFocus.current = undefined;
        if (target?.isConnected && target.getClientRects().length) {
          event.preventDefault();
          target.focus();
        }
      }}
      onEscapeKeyDown={(event) => event.stopPropagation()}
      headerAction={
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="関係図を閉じる"
          disabled={working || dirty}
          onClick={() => setOpen(false)}
        >
          <X />
        </Button>
      }
    >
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
      {graph === undefined ? (
        <div className="grid gap-3">
          {!!list?.graphs.length && (
            <div className="flex flex-wrap gap-2">
              {list.graphs.map((entry) => (
                <Button
                  key={entry.id}
                  type="button"
                  variant="outline"
                  disabled={working}
                  onClick={() => void run(() => chooseGraph(entry.id))}
                >
                  {entry.title}
                </Button>
              ))}
            </div>
          )}
          <label className="grid gap-1">
            新しい図の名前
            <input
              ref={initialFocus}
              className={field}
              value={name}
              maxLength={200}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <fieldset
            className="grid max-h-64 gap-2 overflow-auto rounded border p-2"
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
                  sources: Object.entries(picked).map(([noteId, excerpt]) => ({
                    noteId,
                    excerpt: excerpt || undefined,
                  })),
                });
                await loadList();
                await chooseGraph(row.id);
              })
            }
          >
            関係図を生成
          </Button>
        </div>
      ) : (
        <fieldset className="grid min-w-0 gap-3" disabled={working}>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={dirty}
              onClick={() => {
                setGraph(undefined);
                setReview(undefined);
                setName(`${title}の関係図`);
              }}
            >
              関係図一覧
            </Button>
            <input
              ref={initialFocus}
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
                !dirty || !name.trim() || externalUpdate || graph.mergedSources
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
                variant="ghost"
                onClick={() => setDeleting(true)}
              >
                関係図を削除…
              </Button>
            )}
            {!dirty && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => void run(() => chooseGraph(graph.id))}
              >
                読み込み直す
              </Button>
            )}
          </div>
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
          <Canvas
            items={items}
            selected={selected}
            onSelect={setSelected}
            onMove={(id, x, y) => {
              if (!review && !working)
                setItems((previous) =>
                  previous.map((entry) =>
                    entry.kind === "node" && entry.id === id
                      ? { ...entry, x, y }
                      : entry,
                  ),
                );
            }}
          />
          {!review && (
            <div className="flex flex-wrap gap-2">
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
                        Math.max(0, ...nodes.map((node) => position(node).y)) +
                          64,
                      ),
                    },
                  ]);
                  setSelected(id);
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
                  const from = nodes[0]?.id;
                  const to = nodes[1]?.id;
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
                }}
              >
                線を追加
              </Button>
              <Button
                size="sm"
                type="button"
                variant="outline"
                onClick={() => setItems(graphLayout(items))}
              >
                自動整列
              </Button>
              <select
                className={field}
                aria-label="編集する要素"
                value={selected ?? ""}
                onChange={(e) => setSelected(e.target.value || undefined)}
              >
                <option value="">要素を選択</option>
                {items.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.kind === "node" ? "ノード" : "線"}: {entry.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {item && !review && (
            <div className="grid gap-2 rounded border p-3">
              <div className="flex flex-wrap gap-2">
                <input
                  aria-label="要素の名前"
                  className={field}
                  value={item.label}
                  maxLength={200}
                  onChange={(e) => edit({ ...item, label: e.target.value })}
                />
                {item.kind === "edge" &&
                  (["from", "to"] as const).map((key) => (
                    <select
                      aria-label={key === "from" ? "接続元" : "接続先"}
                      key={key}
                      className={field}
                      value={item[key]}
                      onChange={(e) => edit({ ...item, [key]: e.target.value })}
                    >
                      {nodes.map((node) => (
                        <option key={node.id} value={node.id}>
                          {node.label}
                        </option>
                      ))}
                    </select>
                  ))}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setItems(
                      items.filter(
                        (entry) =>
                          entry.id !== item.id &&
                          (item.kind !== "node" ||
                            entry.kind !== "edge" ||
                            (entry.from !== item.id && entry.to !== item.id)),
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
                      const resolved = await api.wiki.get({ id: noteId });
                      const note =
                        resolved.id === noteId
                          ? resolved
                          : (
                              await api.wiki.mergedSources({
                                pageId: resolved.id,
                              })
                            ).find((source) => source.id === noteId);
                      if (note === undefined)
                        throw new Error("根拠となる元ノートを開けません。");
                      const at = uniqueOffset(note.body, quote);
                      setEvidence({
                        title: note.title,
                        quote,
                        missing: at < 0,
                        before: at < 0 ? "" : note.body.slice(0, at),
                        after: at < 0 ? "" : note.body.slice(at + quote.length),
                      });
                    })
                  }
                >
                  <span className="truncate">
                    根拠を開く:{" "}
                    {list?.notes.find((note) => note.id === noteId)?.title}「
                    {quote}」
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
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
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
                    if (next.entries.length) setReview(next);
                    else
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
          {previewMessage && (
            <p role="status" className="text-sm">
              {previewMessage}
            </p>
          )}
          {review && (
            <div className="grid gap-2 rounded border p-3">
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
                          .filter((source) => source.excerpt === undefined)
                          .map((source) => (
                            <option key={source.noteId} value={source.noteId}>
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
        </fieldset>
      )}
    </Dialog>
  );
  return (
    <>
      <span ref={marker} hidden />
      {dialog}
    </>
  );
};
