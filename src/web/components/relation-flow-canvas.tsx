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
import { useEffect, useMemo, useRef, useState } from "react";
import {
  RELATION_NODE_HEIGHT as CARD_HEIGHT,
  RELATION_NODE_WIDTH as CARD_WIDTH,
  moveFrame,
  type RelationFrame,
  relationFrames,
} from "../../wiki/relation-frames.ts";
import type { GraphItem } from "../../wiki/relation-graph.ts";
import { relationGroupColor, relationGroups } from "../lib/relation-groups.ts";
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

type Rect = { x: number; y: number; w: number; h: number };
type LabelPlacement = { x: number; y: number; text: string };
type RelationEdge = Edge<
  {
    lane: number;
    parallel: boolean;
    placement?: LabelPlacement;
    color?: string | undefined;
  },
  "relation"
>;
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const labelWidth = (text: string) => Array.from(text).length * 12 + 14;

// Keep labels outside all node rectangles and already placed labels. For
// crowded saved layouts, omit a label rather than obscure another item.
// The full name remains in the edge's accessible name and inspector.
const placeLabel = (
  text: string,
  source: Rect,
  target: Rect,
  lane: number,
  blocked: Rect[],
): LabelPlacement | undefined => {
  const chars = Array.from(text);
  const display = chars.length > 22 ? `${chars.slice(0, 21).join("")}…` : text;
  if (!display.trim()) return;
  const width = labelWidth(display),
    height = 24;
  const x = (source.x + target.x + CARD_WIDTH) / 2;
  const y = (source.y + target.y + CARD_HEIGHT) / 2;
  const side = lane > 0 ? 1 : -1;
  const candidates = [
    [x, y + (lane === 0 ? 0 : side * 38)],
    [
      x,
      side < 0
        ? Math.min(source.y, target.y) - 18
        : Math.max(source.y, target.y) + CARD_HEIGHT + 18,
    ],
    [
      x,
      side < 0
        ? Math.min(source.y, target.y) - 46
        : Math.max(source.y, target.y) + CARD_HEIGHT + 46,
    ],
    [x - width / 2 - 24, y + side * 38],
    [x + width / 2 + 24, y + side * 38],
  ] as const;
  for (const [cx, cy] of candidates) {
    const rect = { x: cx - width / 2, y: cy - height / 2, w: width, h: height };
    if (blocked.some((other) => overlaps(rect, other))) continue;
    blocked.push(rect);
    return { x: cx, y: cy, text: display };
  }
};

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
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const middleY = (sourceY + targetY) / 2;
  // Existing nodes can be close together, including two opposing edges.
  // Route parallel labels on separate lanes rather than over each other.
  const bend = data?.parallel
    ? (data.lane || 1) * 76
    : Math.abs(dx) < 80
      ? -52
      : 0;
  // The cubic midpoint lies on its label, even when the label was routed
  // away from the geometric midpoint to avoid a nearby node.
  const xShift = data?.placement
    ? (data.placement.x - (sourceX + targetX) / 2) / 0.75
    : 0;
  const yShift = data?.placement ? (data.placement.y - middleY) / 0.75 : bend;
  const c1x = sourceX + dx * 0.34 + xShift;
  const c2x = targetX - dx * 0.34 + xShift;
  const c1y = middleY + yShift - dy * 0.17;
  const c2y = middleY + yShift + dy * 0.17;
  const path = `M ${sourceX} ${sourceY} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${targetX} ${targetY}`;
  return (
    <>
      <g>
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
            strokeWidth: selected ? (data?.color ? 3 : 2.2) : 1.4,
          }}
        />
      </g>
      {data?.placement && (
        <EdgeLabelRenderer>
          <span
            className="relation-edge-label pointer-events-auto absolute cursor-pointer whitespace-nowrap rounded border border-border bg-card px-1.5 py-0.5 text-[11px] text-card-foreground shadow-sm"
            style={{
              backgroundColor: "var(--card)",
              borderColor: selected ? "var(--primary)" : data.color,
              zIndex: 1100,
              transform: `translate(-50%, -50%) translate(${data.placement.x}px, ${data.placement.y}px)`,
            }}
            title={typeof label === "string" ? label : undefined}
          >
            {data.placement.text}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
};
const edgeTypes = { relation: RelationEdgeLine };

const RelationCard = ({ data, selected }: NodeProps<RelationNode>) => {
  const note = data.inferred
    ? "推論"
    : data.evidenceCount > 0
      ? `根拠 ${data.evidenceCount}件`
      : undefined;
  return (
    <div
      className={`relative flex flex-col justify-center rounded-lg border bg-card text-card-foreground shadow-sm ${selected ? "border-primary ring-2 ring-primary/30" : "border-border"}`}
      style={{
        width: CARD_WIDTH,
        height: CARD_HEIGHT,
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
        style={{ top: "50%" }}
      />
      <Handle
        id="from-left"
        type="source"
        position={Position.Left}
        style={{ top: "74%" }}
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
        style={{ top: "50%" }}
      />
      <Handle
        id="to-right"
        type="target"
        position={Position.Right}
        style={{ top: "74%" }}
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
  Math.round(Math.max(0, Math.min(12_000, n)));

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
                w: CARD_WIDTH,
                h: CARD_HEIGHT,
              },
            ] as const,
          ]
        : [],
    ),
  );
  const blocked = [
    ...positions.values(),
    ...relationFrames(items).map(({ name, x, y, width }) => ({
      x,
      y,
      w: Math.min(width, labelWidth(name) + 12),
      h: FRAME_TITLE_HEIGHT,
    })),
  ];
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
    const reverse = (source?.x ?? 0) > (target?.x ?? 0);
    const placement =
      source && target
        ? placeLabel(item.label, source, target, lane, blocked)
        : undefined;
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
          lane,
          parallel: parallel.length > 1,
          ...(placement ? { placement } : {}),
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
      xs.reduce((sum, x) => sum + x, 0) / xs.length + CARD_WIDTH / 2;
    const { x, zoom } = getViewport();
    const half = (CARD_WIDTH / 2) * zoom + 12;
    const at = center * zoom + x;
    move(Math.min(0, width - half - at) + Math.max(0, half - at));
  }, [selected, width, getViewport, setViewport]);
  return null;
};

export function RelationFlowCanvas({
  items,
  selected,
  readOnly,
  compact = false,
  thumbnail = false,
  onSelect,
  onMove,
  onConnect,
  onSelection,
}: {
  items: GraphItem[];
  selected?: string | undefined;
  readOnly: boolean;
  compact?: boolean | undefined;
  /** 図の一覧の縮小表示。操作を出さず、大きな図も全体が入るまで縮める。 */
  thumbnail?: boolean | undefined;
  onSelect: (id: string | undefined) => void;
  onMove: (positions: Record<string, { x: number; y: number }>) => void;
  onConnect: (connection: Connection) => void;
  onSelection: (ids: string[]) => void;
}) {
  const [multi, setMulti] = useState<Set<string>>(new Set());
  const [miniMap, setMiniMap] = useState(!compact);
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
      ...toFlowNodes(items, selection, groups),
    ],
    [items, frames, selected, selection, groups],
  );
  const edges = useMemo(
    () => toFlowEdges(items, selection, groups),
    [items, selection, groups],
  );
  return (
    <ReactFlowProvider>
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
            minZoom={thumbnail ? 0.005 : 0.15}
            maxZoom={2.5}
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            deleteKeyCode={null}
            multiSelectionKeyCode={compact ? null : "Shift"}
            selectionKeyCode={compact ? null : "Shift"}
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
                  fitViewOptions={{ padding: "28px", maxZoom: 1.2 }}
                  aria-label="拡大縮小と全体表示"
                />
              </>
            )}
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
    </ReactFlowProvider>
  );
}
