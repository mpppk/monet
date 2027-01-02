import {
  Background,
  BaseEdge,
  type Connection,
  Controls,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  Handle,
  MarkerType,
  MiniMap,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewportStore,
} from "@xyflow/react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  moveFrame,
  type RelationFrame,
  relationFrames,
} from "../../wiki/relation-frames.ts";
import type { GraphItem } from "../../wiki/relation-graph.ts";
import {
  RELATION_COORDINATE_MAX,
  RELATION_NODE_HEIGHT,
  RELATION_NODE_WIDTH,
  relationEdgeText,
  relationLabelWidth,
} from "../../wiki/relation-layout-options.ts";
import { useRelationEdgeLabels } from "../lib/relation-edge-labels.ts";
import {
  type EdgeRoute,
  edgeCurve,
  type Rect,
  routeEdge,
  SIDE_HANDLE,
} from "../lib/relation-edge-route.ts";
import { relationGroupColor, relationGroups } from "../lib/relation-groups.ts";
import { type RelationReach, relationReach } from "../lib/relation-reach.ts";
import { RelationGroupSwatch } from "./relation-details.tsx";

type RelationNode = Node<
  {
    label: string;
    inferred: boolean;
    evidenceCount: number;
    color?: string | undefined;
  },
  "relation"
>;

type FrameNode = Node<{ name: string; active: boolean }, "frame">;

const FRAME_ID_PREFIX = "monet-frame:";
/** キャンバスで枠を選んだときに onSelect へ渡す ID。 */
export const frameElementId = (name: string) => `${FRAME_ID_PREFIX}${name}`;

type RelationEdge = Edge<
  { route: EdgeRoute; color?: string | undefined },
  "relation"
>;

/**
 * ホバー中のノードに着くノードと線。ノードや線のデータに入れると、React Flow が大きさを測り直し、
 * 選択や配置の変更とも混ざるので、見た目だけを context で渡す。
 */
const ReachContext = createContext<RelationReach | undefined>(undefined);
const useReach = (kind: "nodes" | "edges", id: string) => {
  const reach = useContext(ReachContext);
  return reach && (reach[kind].has(id) ? "on" : "off");
};
const CanvasProviders = ({
  reach,
  children,
}: {
  reach: RelationReach | undefined;
  children: ReactNode;
}) => (
  <ReactFlowProvider>
    <ReachContext value={reach}>{children}</ReachContext>
  </ReactFlowProvider>
);
const REACH_CLASS = "transition-opacity data-[reach=off]:opacity-40";

const RelationEdgeLine = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  markerEnd,
  label,
  style,
  data,
  selected,
}: EdgeProps<RelationEdge>) => {
  const reach = useReach("edges", id);
  const onlyActive = useRelationEdgeLabels() === "active";
  const [hovered, setHovered] = useState(false);
  const source = { x: sourceX, y: sourceY };
  const target = { x: targetX, y: targetY };
  const middle = data?.route ?? {
    x: (sourceX + targetX) / 2,
    y: (sourceY + targetY) / 2,
  };
  const [start, c1, c2, end] = edgeCurve(source, target, middle);
  const path = `M ${start.x} ${start.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${end.x} ${end.y}`;
  const placed = data?.route.label;
  const text = typeof label === "string" ? relationEdgeText(label) : "";
  // ホバー・選択中だけ出すときは、場所が無くて省いた名前も線の中ほどに重ねて出す。
  const place = !onlyActive
    ? placed
    : hovered || selected
      ? (placed ?? (text.trim() === "" ? undefined : { ...middle, text }))
      : undefined;
  return (
    // 名前は portal で出すが、React のイベントはここに届く。線から名前へ移ってもホバーは続く。
    // biome-ignore lint/a11y/noStaticElementInteractions: 名前の表示だけに使い、操作は React Flow の線が受ける
    <g
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <g data-reach={reach} className={REACH_CLASS}>
        <title>{typeof label === "string" ? label : undefined}</title>
        <BaseEdge
          id={id}
          path={path}
          markerEnd={markerEnd}
          style={{
            ...style,
            // 分類の色は選んでも変えず、太さで示す（矢印の色とも揃う）。
            stroke:
              data?.color ??
              (selected ? "var(--primary)" : "var(--muted-foreground)"),
            strokeWidth:
              reach === "on" ? 3 : selected ? (data?.color ? 3 : 2.2) : 1.4,
          }}
        />
      </g>
      {place && (
        <EdgeLabelRenderer>
          <span
            data-reach={reach}
            className={`relation-edge-label ${REACH_CLASS} absolute cursor-pointer whitespace-nowrap rounded border border-border bg-card px-1.5 py-0.5 text-[11px] text-card-foreground shadow-sm`}
            style={{
              backgroundColor: "var(--card)",
              borderColor: selected ? "var(--primary)" : data?.color,
              zIndex: 1100,
              // 重ねて出した名前で、下のノードの操作を妨げない。
              pointerEvents: placed === undefined ? "none" : "auto",
              transform: `translate(-50%, -50%) translate(${place.x}px, ${place.y}px)`,
            }}
            title={typeof label === "string" ? label : undefined}
          >
            {place.text}
          </span>
        </EdgeLabelRenderer>
      )}
    </g>
  );
};
const edgeTypes = { relation: RelationEdgeLine };

const percent = (ratio: number) => `${ratio * 100}%`;
const RelationCard = ({ id, data, selected }: NodeProps<RelationNode>) => {
  const reach = useReach("nodes", id);
  const note = data.inferred
    ? "推論"
    : data.evidenceCount > 0
      ? `根拠 ${data.evidenceCount}件`
      : undefined;
  return (
    <div
      data-reach={reach}
      className={`relative flex flex-col justify-center rounded-lg border bg-card text-card-foreground shadow-sm data-[reach=on]:outline-2 data-[reach=on]:outline-foreground/60 data-[reach=on]:outline-offset-2 ${REACH_CLASS} ${selected ? "border-primary ring-2 ring-primary/30" : "border-border"}`}
      style={{
        width: RELATION_NODE_WIDTH,
        height: RELATION_NODE_HEIGHT,
        ...(data.color === undefined
          ? {}
          : {
              backgroundColor: `color-mix(in oklab, ${data.color} 18%, var(--card))`,
              ...(selected ? {} : { borderColor: data.color }),
            }),
      }}
    >
      <Handle
        id="to-left"
        type="target"
        position={Position.Left}
        style={{ top: percent(SIDE_HANDLE.forward) }}
      />
      <Handle
        id="from-left"
        type="source"
        position={Position.Left}
        style={{ top: percent(SIDE_HANDLE.backward) }}
      />
      <button
        type="button"
        className="block w-full cursor-grab px-3 text-left font-medium text-sm leading-tight active:cursor-grabbing"
      >
        <span className={note ? "block truncate" : "line-clamp-2 break-words"}>
          {data.label || "名前なし"}
        </span>
      </button>
      {note && (
        <span className="block truncate px-3 text-[10px] text-muted-foreground">
          {note}
        </span>
      )}
      <Handle
        id="from-right"
        type="source"
        position={Position.Right}
        style={{ top: percent(SIDE_HANDLE.forward) }}
      />
      <Handle
        id="to-right"
        type="target"
        position={Position.Right}
        style={{ top: percent(SIDE_HANDLE.backward) }}
      />
    </div>
  );
};
const FRAME_TITLE_HEIGHT = 24;
// 枠の中の余白は図の移動・範囲選択・線の選択に使うので、押せるのは名前だけにする。
const FrameBox = ({ data, draggable }: NodeProps<FrameNode>) => (
  <div
    className={`relation-frame pointer-events-none h-full w-full rounded-xl border-2 border-dashed bg-muted/40 ${data.active ? "border-primary" : "border-muted-foreground/50"}`}
  >
    <button
      type="button"
      title={data.name}
      aria-label={`枠: ${data.name}`}
      className={`relation-frame-title pointer-events-auto block max-w-full truncate px-3 text-left font-semibold text-xs ${draggable ? "cursor-grab active:cursor-grabbing" : ""}`}
      style={{ height: FRAME_TITLE_HEIGHT }}
    >
      {data.name}
    </button>
  </div>
);
const nodeTypes = { relation: RelationCard, frame: FrameBox };

/** 枠は線とノードの後ろに描く。所属と位置の正本は各ノードが持つ。 */
const toFlowFrames = (
  frames: readonly RelationFrame[],
  selected: string | undefined,
): FrameNode[] =>
  frames.map(({ name, x, y, width, height }) => ({
    id: frameElementId(name),
    type: "frame",
    position: { x, y },
    width,
    height,
    zIndex: -1,
    // 選択すると React Flow が手前に出してノードを覆うので、選択は呼び出し側だけで持つ。
    selectable: false,
    focusable: false,
    connectable: false,
    dragHandle: ".relation-frame-title",
    style: { pointerEvents: "none" },
    data: { name, active: selected === frameElementId(name) },
  }));
export const boundedPosition = (n: number) =>
  Math.round(Math.max(0, Math.min(RELATION_COORDINATE_MAX, n)));

/** React Flow は表示と操作のみに使い、安定した GraphItem を保存の正本にする。 */
export const toFlowNodes = (
  items: readonly GraphItem[],
  selected: ReadonlySet<string>,
  groups = relationGroups(items),
): RelationNode[] =>
  items.flatMap((item) =>
    item.kind === "node"
      ? [
          {
            id: item.id,
            type: "relation" as const,
            position: { x: item.x ?? 16, y: item.y ?? 16 },
            data: {
              label: item.label,
              inferred: item.inferred,
              evidenceCount: item.evidence.length,
              color: relationGroupColor(groups, item.group),
            },
            selected: selected.has(item.id),
            ariaLabel: item.label,
          },
        ]
      : [],
  );

export const toFlowEdges = (
  items: readonly GraphItem[],
  selected: ReadonlySet<string>,
  groups = relationGroups(items),
): RelationEdge[] => {
  const positions = new Map(
    items.flatMap((item) =>
      item.kind === "node"
        ? [
            [
              item.id,
              {
                x: item.x ?? 16,
                y: item.y ?? 16,
                w: RELATION_NODE_WIDTH,
                h: RELATION_NODE_HEIGHT,
              },
            ] as const,
          ]
        : [],
    ),
  );
  // 枠の名前にも、線とその名前を重ねない。
  const obstacles = [
    ...positions.values(),
    ...relationFrames(items).map(({ name, x, y, width }) => ({
      x,
      y,
      w: Math.min(width, relationLabelWidth(name) + 12),
      h: FRAME_TITLE_HEIGHT,
    })),
  ];
  const labels: Rect[] = [];
  const allEdges = items.filter((item) => item.kind === "edge");
  return items.flatMap((item) => {
    if (item.kind !== "edge") return [];
    const parallel = allEdges.filter(
      (edge) =>
        (edge.from === item.from && edge.to === item.to) ||
        (edge.from === item.to && edge.to === item.from),
    );
    const lane =
      parallel.findIndex((edge) => edge.id === item.id) -
      (parallel.length - 1) / 2;
    const source = positions.get(item.from);
    const target = positions.get(item.to);
    if (source === undefined || target === undefined) return [];
    const reverse = source.x > target.x;
    const color = relationGroupColor(groups, item.group);
    return [
      {
        id: item.id,
        source: item.from,
        target: item.to,
        sourceHandle: reverse ? "from-left" : "from-right",
        targetHandle: reverse ? "to-right" : "to-left",
        label: item.label,
        type: "relation",
        data: {
          route: routeEdge({
            name: item.label,
            source,
            target,
            reverse,
            lane,
            nodes: obstacles,
            labels,
          }),
          color,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          ...(color === undefined ? {} : { color }),
        },
        selected: selected.has(item.id),
        style: {
          strokeDasharray: item.inferred ? "5 4" : undefined,
          strokeWidth: 1.6,
        },
        labelStyle: { fontSize: 10 },
        labelBgPadding: [3, 2],
        labelBgBorderRadius: 3,
        labelBgStyle: { fill: "var(--background)" },
        ariaLabel: item.label,
      },
    ];
  });
};

/** 詳細を開いて図の幅が狭くなったとき、選んだ要素が隠れるぶんだけ図を寄せ、選択を外したら戻す。 */
const KeepSelectionVisible = ({
  items,
  selected,
}: {
  items: readonly GraphItem[];
  selected: string | undefined;
}) => {
  const { getViewport, setViewport } = useReactFlow();
  const width = useViewportStore((state) => state.width);
  const shifted = useRef(0);
  const latest = useRef(items);
  latest.current = items;
  useEffect(() => {
    const move = (dx: number) => {
      if (Math.abs(dx) < 1) return;
      shifted.current += dx;
      const viewport = getViewport();
      void setViewport({ ...viewport, x: viewport.x + dx });
    };
    const item = latest.current.find(({ id }) => id === selected);
    if (item === undefined) return move(-shifted.current);
    const ends = item.kind === "node" ? [item.id] : [item.from, item.to];
    const xs = latest.current.flatMap((entry) =>
      entry.kind === "node" && ends.includes(entry.id) ? [entry.x ?? 16] : [],
    );
    if (width === 0 || xs.length === 0) return;
    // 線は両端の中ほどにある名前が見えればよい。
    const center =
      xs.reduce((sum, x) => sum + x, 0) / xs.length + RELATION_NODE_WIDTH / 2;
    const { x, zoom } = getViewport();
    const half = (RELATION_NODE_WIDTH / 2) * zoom + 12;
    const at = center * zoom + x;
    move(Math.min(0, width - half - at) + Math.max(0, half - at));
  }, [selected, width, getViewport, setViewport]);
  return null;
};

/** 並べ直した後に、図の全体が見えるようにする。 */
const FitAfterArrange = ({ arranged }: { arranged: number }) => {
  const { fitView } = useReactFlow();
  useEffect(() => {
    if (arranged > 0) void fitView(FIT_VIEW);
  }, [arranged, fitView]);
  return null;
};
const FIT_VIEW = { padding: "28px", maxZoom: 1.2 } as const;

export function RelationFlowCanvas({
  items,
  arranged = 0,
  selected,
  readOnly,
  compact = false,
  thumbnail = false,
  minZoom = thumbnail ? 0.005 : 0.15,
  onSelect,
  onMove,
  onConnect,
  onSelection,
}: {
  items: GraphItem[];
  /** 並べ直した回数。増えたら図の全体を表示する。 */
  arranged?: number | undefined;
  selected?: string | undefined;
  readOnly: boolean;
  compact?: boolean | undefined;
  /** 図の一覧の縮小表示。操作を出さず、大きな図も全体が入るまで縮める。 */
  thumbnail?: boolean | undefined;
  minZoom?: number | undefined;
  onSelect: (id: string | undefined) => void;
  onMove: (positions: Record<string, { x: number; y: number }>) => void;
  onConnect: (connection: Connection) => void;
  onSelection: (ids: string[]) => void;
}) {
  const [multi, setMulti] = useState<Set<string>>(new Set());
  const [miniMap, setMiniMap] = useState(!compact);
  const [hovered, setHovered] = useState<string>();
  const reach = useMemo(() => relationReach(items, hovered), [items, hovered]);
  // React Flow が測った大きさ。選択などで作り直したノードに渡さないと、測り直すまで
  // 隠れる（別ウィンドウでは測り直しが届かず、隠れたままになることがある）。
  const [measured, setMeasured] = useState<
    ReadonlyMap<string, { width: number; height: number }>
  >(new Map());
  // 編集しない図では複数選択を使わず、選んだ要素は呼び出し側だけが持つ。
  const applySelection = (
    changes: readonly { id: string; selected: boolean }[],
  ) => {
    if (compact) {
      const added = changes.find((change) => change.selected);
      if (added !== undefined) onSelect(added.id);
      return;
    }
    if (changes.length)
      setMulti((previous) => {
        const next = new Set(previous);
        for (const change of changes) {
          if (change.selected) next.add(change.id);
          else next.delete(change.id);
        }
        return next;
      });
  };
  const groups = useMemo(() => relationGroups(items), [items]);
  const selection = useMemo(() => {
    const ids = new Set(multi);
    if (selected !== undefined) ids.add(selected);
    return ids;
  }, [multi, selected]);
  const frames = useMemo(() => relationFrames(items), [items]);
  const nodes = useMemo(
    () => [
      ...toFlowFrames(frames, selected),
      ...toFlowNodes(items, selection, groups).map((node) => {
        const size = measured.get(node.id);
        return size === undefined ? node : { ...node, measured: size };
      }),
    ],
    [items, frames, selected, selection, groups, measured],
  );
  const edges = useMemo(
    () => toFlowEdges(items, selection, groups),
    [items, selection, groups],
  );
  return (
    <CanvasProviders reach={reach}>
      <section
        className="relation-flow-canvas flex h-full min-h-0 w-full min-w-0 flex-col bg-background"
        aria-label="関係図キャンバス"
      >
        {!thumbnail && groups.length > 0 && (
          <ul
            aria-label="色分け"
            className="flex max-h-16 shrink-0 flex-wrap gap-x-3 gap-y-1 overflow-y-auto border-b px-3 py-1.5 text-xs"
          >
            {groups.map(({ name, color }) => (
              <li key={name} className="flex min-w-0 items-center gap-1.5">
                <RelationGroupSwatch color={color} />
                <span className="min-w-0 break-words">{name}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="relative min-h-0 flex-1">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            elevateEdgesOnSelect={false}
            fitView
            fitViewOptions={{
              padding: thumbnail ? "8px" : "28px",
              maxZoom: 1.2,
            }}
            minZoom={minZoom}
            maxZoom={2.5}
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            deleteKeyCode={null}
            multiSelectionKeyCode={compact ? null : "Shift"}
            selectionKeyCode={compact ? null : "Shift"}
            onNodeMouseEnter={(_, node) => setHovered(node.id)}
            onNodeMouseLeave={() => setHovered(undefined)}
            onNodeClick={(_, node) => {
              if (node.type === "frame") setMulti(new Set());
              // 読むだけの図の枠には開く詳細が無いので、余白と同じに扱う。
              onSelect(node.type === "frame" && compact ? undefined : node.id);
            }}
            onSelectionChange={({ nodes, edges }) =>
              onSelection([...nodes, ...edges].map((element) => element.id))
            }
            onEdgeClick={(_, edge) => onSelect(edge.id)}
            onPaneClick={() => {
              setMulti(new Set());
              onSelect(undefined);
            }}
            onNodesChange={(changes) => {
              const positions: Record<string, { x: number; y: number }> = {};
              applySelection(changes.getByType("select"));
              const sizes = changes
                .getByType("dimensions")
                .flatMap(({ id, dimensions }) =>
                  dimensions === undefined ? [] : [[id, dimensions] as const],
                );
              if (sizes.length)
                setMeasured((previous) => new Map([...previous, ...sizes]));
              if (!readOnly) {
                for (const change of changes)
                  if (change.type === "position" && change.position) {
                    const frame = frames.find(
                      ({ name }) => frameElementId(name) === change.id,
                    );
                    if (frame) {
                      Object.assign(
                        positions,
                        moveFrame(items, frame, change.position),
                      );
                      continue;
                    }
                    positions[change.id] = {
                      x: boundedPosition(change.position.x),
                      y: boundedPosition(change.position.y),
                    };
                  }
                if (Object.keys(positions).length) onMove(positions);
              }
            }}
            onEdgesChange={(changes) =>
              applySelection(changes.getByType("select"))
            }
            {...(readOnly ? {} : { onConnect })}
            selectionOnDrag={false}
          >
            {!thumbnail && (
              <>
                <Background gap={24} size={1} />
                <Controls
                  showInteractive={false}
                  fitViewOptions={FIT_VIEW}
                  aria-label="拡大縮小と全体表示"
                />
              </>
            )}
            <FitAfterArrange arranged={arranged} />
            {compact && !thumbnail && (
              <KeepSelectionVisible items={items} selected={selected} />
            )}
            {!compact && miniMap && (
              <MiniMap
                pannable
                zoomable
                nodeColor={(node) =>
                  node.type === "frame"
                    ? "color-mix(in oklab, var(--muted-foreground) 8%, transparent)"
                    : "var(--xy-minimap-node-background-color-default)"
                }
                style={{ width: 140, height: 90 }}
                className="!rounded-md !border !border-border !shadow-sm max-md:!hidden"
              />
            )}
          </ReactFlow>
          {!compact && (
            <button
              type="button"
              className="absolute top-2 right-2 z-10 rounded-md border bg-card px-2 py-1 text-xs shadow-sm"
              aria-pressed={miniMap}
              onClick={() => setMiniMap(!miniMap)}
            >
              {miniMap ? "ミニマップを隠す" : "ミニマップを表示"}
            </button>
          )}
        </div>
      </section>
    </CanvasProviders>
  );
}
