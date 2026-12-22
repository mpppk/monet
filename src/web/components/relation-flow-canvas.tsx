import {
  Background,
  BaseEdge,
  type Connection,
  Controls,
  type Edge,
  type EdgeProps,
  Handle,
  MarkerType,
  MiniMap,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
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

type RelationEdge = Edge<{ lane: number; parallel: boolean }, "relation">;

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
  const middleX = (sourceX + targetX) / 2;
  const middleY = (sourceY + targetY) / 2;
  // Existing nodes can be close together, including two opposing edges.
  // Route parallel labels on separate lanes rather than over each other.
  const bend = data?.parallel
    ? (data.lane || 1) * 76
    : Math.abs(dx) < 80
      ? -52
      : 0;
  const c1x = sourceX + dx * 0.34;
  const c2x = targetX - dx * 0.34;
  const c1y = middleY + bend - dy * 0.17;
  const c2y = middleY + bend + dy * 0.17;
  const path = `M ${sourceX} ${sourceY} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${targetX} ${targetY}`;
  return (
    <BaseEdge
      id={id}
      path={path}
      markerEnd={markerEnd}
      label={label}
      labelX={middleX}
      labelY={middleY + bend * 0.75}
      labelStyle={{ fontSize: 11, fill: "var(--foreground)" }}
      labelBgStyle={{ fill: "var(--background)" }}
      labelBgPadding={[4, 3]}
      labelBgBorderRadius={4}
      style={{
        ...style,
        stroke: selected ? "var(--primary)" : "var(--muted-foreground)",
        strokeWidth: selected ? 2.2 : 1.4,
      }}
    />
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
      item.kind === "node" ? [[item.id, item.x ?? 16] as const] : [],
    ),
  );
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
    const reverse =
      (positions.get(item.from) ?? 0) > (positions.get(item.to) ?? 0);
    return [
      {
        id: item.id,
        source: item.from,
        target: item.to,
        sourceHandle: reverse ? "from-left" : "from-right",
        targetHandle: reverse ? "to-right" : "to-left",
        label: item.label,
        type: "relation",
        data: { lane, parallel: parallel.length > 1 },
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
  onSelect,
  onMove,
  onConnect,
  onSelection,
}: {
  items: GraphItem[];
  selected?: string | undefined;
  readOnly: boolean;
  onSelect: (id: string | undefined) => void;
  onMove: (positions: Record<string, { x: number; y: number }>) => void;
  onConnect: (connection: Connection) => void;
  onSelection: (ids: string[]) => void;
}) {
  const [multi, setMulti] = useState<Set<string>>(new Set());
  const [miniMap, setMiniMap] = useState(true);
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
    <section
      className="relative min-h-0 h-full w-full min-w-0 bg-background"
      aria-label="関係図キャンバス"
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.18, maxZoom: 1.2 }}
        minZoom={0.15}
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
        <Background gap={24} size={1} />
        <Controls
          showInteractive={false}
          fitViewOptions={{ padding: 0.2, maxZoom: 1.2 }}
          aria-label="拡大縮小と全体表示"
        />
        {miniMap && (
          <MiniMap
            pannable
            zoomable
            style={{ width: 140, height: 90 }}
            className="!rounded-md !border !border-border !shadow-sm max-md:!hidden"
          />
        )}
      </ReactFlow>
      <button
        type="button"
        className="absolute top-2 right-2 z-10 rounded-md border bg-card px-2 py-1 text-xs shadow-sm"
        aria-pressed={miniMap}
        onClick={() => setMiniMap(!miniMap)}
      >
        {miniMap ? "ミニマップを隠す" : "ミニマップを表示"}
      </button>
    </section>
  );
}
