import type { DiagramQuote } from "../../chat/quote.ts";

const block = '[data-streamdown="mermaid-block"]';
const fullscreen = '[data-streamdown="mermaid-fullscreen"]';
const nodeId = (el: Element) => el.id.match(/(?:^|-)flowchart-(.+)-\d+$/)?.[1];
const labelOf = (el: Element | null) => el?.textContent?.trim() ?? "";
const paths = (svg: Element) => [
  ...svg.querySelectorAll<SVGPathElement>(".edgePaths path[data-id]"),
];

// 線の幅は変えず、拡大率にかかわらず前後 6px をクリック可能にする。
function hitPath(svg: Element, x: number, y: number) {
  for (const path of paths(svg)) {
    const matrix = path.getScreenCTM();
    if (!matrix) continue;
    const point = new DOMPoint(x, y).matrixTransform(matrix.inverse());
    const width = path.style.strokeWidth;
    path.style.strokeWidth = String(12 / Math.hypot(matrix.a, matrix.b));
    const hit = path.isPointInStroke(point);
    path.style.strokeWidth = width;
    if (hit) return path;
  }
}

// visualize の一時 ID (n0, n1, …) と入力データの対応を保つ。
export const originalFlowNodes = new WeakMap<
  Element,
  readonly { id: string; label: string }[]
>();
function flowNodes(original: Element) {
  const figure = original.closest('[data-visualization="flow"]');
  return figure ? (originalFlowNodes.get(figure) ?? []) : [];
}

function describeElement(
  svg: Element,
  original: Element,
  target: Element,
  figure: number,
) {
  const source = flowNodes(original);
  const nodes = [...svg.querySelectorAll(".node")].flatMap((el) => {
    const key = nodeId(el);
    if (!key) return [];
    const item = source[Number(key.slice(1))];
    const id = item?.id ?? key;
    const label =
      item?.label ?? (labelOf(el.querySelector(".nodeLabel")) || key);
    return [{ el, key, id, label, description: `${label} (id=${id})` }];
  });
  const labels = [...svg.querySelectorAll(".edgeLabel .label[data-id]")];
  const edges = paths(svg).flatMap((el) => {
    const id = el.dataset.id ?? "";
    const pair = id.replace(/^L_/, "").replace(/_\d+$/, "");
    for (const from of nodes) {
      if (!pair.startsWith(`${from.key}_`)) continue;
      const to = nodes.find((n) => n.key === pair.slice(from.key.length + 1));
      if (!to) continue;
      const label = labelOf(
        labels.find((l) => l.getAttribute("data-id") === id) ?? null,
      );
      const arrow = el.hasAttribute("marker-start")
        ? el.hasAttribute("marker-end")
          ? "↔"
          : "←"
        : el.hasAttribute("marker-end")
          ? "→"
          : "—";
      const description = `${from.description} ${arrow} ${to.description}${label ? `（${label}）` : ""}`;
      return [{ el, id, from, to, label, arrow, description }];
    }
    return [];
  });
  const node = nodes.find((n) => n.el === target);
  if (node) {
    const rect = target.getBoundingClientRect();
    const groups = [...svg.querySelectorAll(".cluster")]
      .filter((group) => {
        const box = group.getBoundingClientRect();
        return (
          box.left <= rect.left &&
          box.right >= rect.right &&
          box.top <= rect.top &&
          box.bottom >= rect.bottom
        );
      })
      .map(
        (group) => labelOf(group.querySelector(".cluster-label")) || group.id,
      );
    const context = [
      node.description,
      ...groups.map((g) => `subgraph: ${g}`),
      ...edges
        .filter((e) => e.from === node || e.to === node)
        .map((e) => e.description),
    ].join("\n");
    return {
      kind: "node" as const,
      id: node.id,
      label: node.label,
      figure,
      context,
    };
  }
  const edge = edges.find((e) => e.el === target);
  if (edge)
    return {
      kind: "edge" as const,
      id: edge.id,
      label: `${edge.from.label} ${edge.arrow} ${edge.to.label}`,
      figure,
      context: edge.description,
    };
}

export function flashDiagram(
  root: Element,
  diagram: DiagramQuote,
  behavior: ScrollBehavior = "smooth",
) {
  // 折りたたみを開いた直後は、表示範囲に入るまで Streamdown が描画を遅延する。
  const find = () => root.querySelectorAll(block)[diagram.figure - 1];
  function reveal() {
    const original = find();
    const svg = original?.querySelector("svg.flowchart");
    if (!svg || !original) return;
    const source = flowNodes(original);
    const target =
      diagram.kind === "edge"
        ? paths(svg).find((el) => el.dataset.id === diagram.id)
        : [...svg.querySelectorAll(".node")].find((el) => {
            const key = nodeId(el);
            return (
              key && (source[Number(key.slice(1))]?.id ?? key) === diagram.id
            );
          });
    if (!target) return;
    target.scrollIntoView({ block: "center", behavior });
    target.setAttribute("data-diagram-flash", "");
    setTimeout(() => target.removeAttribute("data-diagram-flash"), 2500);
    return true;
  }
  if (reveal()) return;
  (find() ?? root).scrollIntoView({ block: "center" });
  const observer = new MutationObserver(() => {
    if (reveal()) observer.disconnect();
  });
  observer.observe(root, { subtree: true, childList: true });
  setTimeout(() => observer.disconnect(), 10000);
}

export function listenForDiagram(
  owner: Document,
  container: { current: HTMLElement | null },
  attribute: string,
  select: (
    value:
      | {
          modal: Element | null;
          dismiss: () => void;
          sourceId: string;
          diagram: DiagramQuote;
          text: string;
          rect: { top: number; bottom: number; left: number; right: number };
        }
      | undefined,
  ) => void,
) {
  let portalSource: Element | null = null;
  let start: PointerEvent | undefined;
  let selected: Element | undefined;
  function clear() {
    if (!selected) return;
    selected.removeAttribute("data-diagram-selected");
    selected = undefined;
    select(undefined);
  }
  function click(event: MouseEvent) {
    const el = event.target as Element;
    const original = el.closest(block);
    if (original && el.closest("button")) portalSource = original;
  }
  function down(event: PointerEvent) {
    start = undefined;
    const target = event.target as Element;
    if (target.closest('[aria-label="選択範囲の操作"]')) return;
    clear();
    if (
      event.button === 0 &&
      !target.closest("button") &&
      target.closest(`${block},${fullscreen}`)
    )
      start = event;
  }
  function move(event: PointerEvent) {
    if (
      start &&
      Math.hypot(start.clientX - event.clientX, start.clientY - event.clientY) >
        4
    )
      start = undefined;
  }
  function up(event: PointerEvent) {
    move(event);
    if (!start || start.pointerId !== event.pointerId) return;
    const eventTarget = start.target as Element;
    start = undefined;
    const { clientX: x, clientY: y } = event;
    const hit =
      eventTarget.closest(".node,.edgeLabel .label") ??
      owner.elementFromPoint(x, y);
    const svg = hit?.closest("svg.flowchart");
    if (!svg || !hit) return;
    const modal = svg.closest(fullscreen);
    const original = modal ? portalSource : svg.closest(block);
    const root = original?.closest(`[${attribute}]`);
    const sourceId = root?.getAttribute(attribute);
    if (!root || !original || !sourceId || !container.current?.contains(root))
      return;
    const edgeId = hit.closest(".edgeLabel .label")?.getAttribute("data-id");
    const target =
      hit.closest(".node") ??
      paths(svg).find((p) => p.dataset.id === edgeId) ??
      hitPath(svg, x, y);
    if (!target) return;
    const figure = [...root.querySelectorAll(block)].indexOf(original) + 1;
    const diagram = describeElement(svg, original, target, figure);
    if (!diagram) return;
    selected = target;
    target.setAttribute("data-diagram-selected", "");
    select({
      modal,
      dismiss: () => {
        clear();
        modal
          ?.querySelector<HTMLButtonElement>(
            'button[aria-label="Exit fullscreen"]',
          )
          ?.click();
      },
      sourceId,
      diagram,
      text: `図の${diagram.kind === "node" ? "ノード" : "線"}『${diagram.label}』`,
      rect:
        diagram.kind === "node"
          ? target.getBoundingClientRect()
          : { top: y, bottom: y, left: x, right: x },
    });
  }
  function key(event: KeyboardEvent) {
    if (event.key === "Escape" && selected) {
      event.stopPropagation();
      clear();
    }
  }
  owner.addEventListener("click", click, true);
  owner.addEventListener("pointerdown", down, true);
  owner.addEventListener("pointermove", move, true);
  owner.addEventListener("pointerup", up, true);
  owner.addEventListener("keydown", key, true);
  owner.addEventListener("wheel", clear, true);
  return () => {
    clear();
    owner.removeEventListener("click", click, true);
    owner.removeEventListener("pointerdown", down, true);
    owner.removeEventListener("pointermove", move, true);
    owner.removeEventListener("pointerup", up, true);
    owner.removeEventListener("keydown", key, true);
    owner.removeEventListener("wheel", clear, true);
  };
}
