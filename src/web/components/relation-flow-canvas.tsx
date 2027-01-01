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
} from "@xyflow/react";
import { useMemo, useState } from "react";
import type { GraphItem } from "../../wiki/relation-graph.ts";

type RelationNode = Node<
  {
    label: string;
    inferred: boolean;
    evidenceCount: number;
  },
  "relation"
>;

type Rect = { x: number; y: number; w: number; h: number };
type LabelPlacement = { x: number; y: number; text: string };
type RelationEdge = Edge<
  { lane: number; parallel: boolean; placement?: LabelPlacement },
  "relation"
>;
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const CARD_WIDTH = 144;
const CARD_HEIGHT = 58;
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
            stroke: selected ? "var(--primary)" : "var(--muted-foreground)",
            strokeWidth: selected ? 2.2 : 1.4,
          }}
        />
      </g>
      {data?.placement && (
        <EdgeLabelRenderer>
          <span
            className="relation-edge-label pointer-events-none absolute whitespace-nowrap rounded border border-border bg-card px-1.5 py-0.5 text-[11px] text-card-foreground shadow-sm"
            style={{
              backgroundColor: "var(--card)",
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

const RelationCard = ({ data, selected }: NodeProps<RelationNode>) => (
  <div
    className={`relative w-36 rounded-lg border bg-card text-card-foreground shadow-sm ${selected ? "border-primary ring-2 ring-primary/30" : "border-border"}`}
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
      className="block w-full cursor-grab truncate px-3 pt-2 text-left font-medium text-sm active:cursor-grabbing"
    >
      {data.label || "名前なし"}
    </button>
    <span className="block px-3 pb-2 text-[10px] text-muted-foreground">
      {data.inferred ? "推論" : `根拠 ${data.evidenceCount}件`}
    </span>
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
const nodeTypes = { relation: RelationCard };
export const boundedPosition = (n: number) =>
  Math.round(Math.max(0, Math.min(12_000, n)));

/** React Flow は表示と操作のみに使い、安定した GraphItem を保存の正本にする。 */
export const toFlowNodes = (
  items: readonly GraphItem[],
  selected: ReadonlySet<string>,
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
  const blocked = [...positions.values()];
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
        },
        markerEnd: { type: MarkerType.ArrowClosed },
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
  const selection = useMemo(() => {
    const ids = new Set(multi);
    if (selected !== undefined) ids.add(selected);
    return ids;
  }, [multi, selected]);
  const nodes = useMemo(
    () => toFlowNodes(items, selection),
    [items, selection],
  );
  const edges = useMemo(
    () => toFlowEdges(items, selection),
    [items, selection],
  );
  return (
    <ReactFlowProvider>
      <section
        className="relative min-h-0 h-full w-full min-w-0 bg-background relation-flow-canvas"
        aria-label="関係図キャンバス"
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          elevateEdgesOnSelect={false}
          fitView
          fitViewOptions={{ padding: thumbnail ? "8px" : "28px", maxZoom: 1.2 }}
          minZoom={thumbnail ? 0.005 : 0.15}
          maxZoom={2.5}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          deleteKeyCode={null}
          multiSelectionKeyCode="Shift"
          selectionKeyCode="Shift"
          onNodeClick={(_, node) => onSelect(node.id)}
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
            const selectedChanges = changes.getByType("select");
            if (selectedChanges.length)
              setMulti((previous) => {
                const next = new Set(previous);
                for (const change of selectedChanges) {
                  if (change.selected) next.add(change.id);
                  else next.delete(change.id);
                }
                return next;
              });
            if (!readOnly) {
              for (const change of changes)
                if (change.type === "position" && change.position) {
                  positions[change.id] = {
                    x: boundedPosition(change.position.x),
                    y: boundedPosition(change.position.y),
                  };
                }
              if (Object.keys(positions).length) onMove(positions);
            }
          }}
          onEdgesChange={(changes) => {
            const selectedChanges = changes.getByType("select");
            if (selectedChanges.length)
              setMulti((previous) => {
                const next = new Set(previous);
                for (const change of selectedChanges) {
                  if (change.selected) next.add(change.id);
                  else next.delete(change.id);
                }
                return next;
              });
          }}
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
          {!compact && miniMap && (
            <MiniMap
              pannable
              zoomable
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
      </section>
    </ReactFlowProvider>
  );
}
