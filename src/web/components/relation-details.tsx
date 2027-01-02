import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { RelationItem } from "../../chat/visualization.ts";
import {
  type RelationGroup,
  relationGroupColor,
} from "../lib/relation-groups.ts";
import { Button } from "./ui/button.tsx";

export const RelationGroupSwatch = ({
  color,
}: {
  color: string | undefined;
}) => (
  <span
    aria-hidden="true"
    className="size-2.5 shrink-0 rounded-full"
    style={{ backgroundColor: color }}
  />
);

const jump =
  "w-full rounded border px-2 py-1 text-left break-words outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";

/** 関係図で選んだノード・線の詳細。図の中で切れる名前も、ここでは全文を出す。 */
export function RelationDetails({
  item,
  items,
  groups,
  onSelect,
  onClose,
}: {
  item: RelationItem;
  items: readonly RelationItem[];
  groups: readonly RelationGroup[];
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const nodeLabel = (id: string) =>
    items.find((entry) => entry.kind === "node" && entry.id === id)?.label ??
    id;
  const connections =
    item.kind === "node"
      ? items.flatMap((entry) =>
          entry.kind === "edge" &&
          (entry.from === item.id || entry.to === item.id)
            ? [entry]
            : [],
        )
      : [];
  const kind = item.kind === "node" ? "ノード" : "線";
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    // 幅が狭く図の下に出るときは、画面の外に開いても気づけるように見える位置まで送る。
    const canvas = root.current?.previousElementSibling;
    if (!root.current || !canvas) return;
    if (
      root.current.getBoundingClientRect().top >=
      canvas.getBoundingClientRect().bottom - 1
    )
      root.current.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <aside
      ref={root}
      aria-label="選んだ要素の詳細"
      data-relation-details=""
      className="max-h-60 min-w-0 shrink-0 overflow-y-auto border-t bg-card text-xs @lg:max-h-none @lg:w-60 @lg:border-t-0 @lg:border-l"
    >
      <div className="sticky top-0 flex items-center justify-between gap-2 border-b bg-card py-1 pr-1 pl-3">
        <span className="text-muted-foreground">{kind}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="詳細を閉じる"
          title="詳細を閉じる"
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </div>
      <div className="grid gap-3 p-3">
        <p className="break-words font-medium text-sm">
          {item.label || "名前なし"}
        </p>
        {item.group && (
          <p className="flex items-center gap-1.5">
            <RelationGroupSwatch
              color={relationGroupColor(groups, item.group)}
            />
            <span className="min-w-0 break-words">{item.group}</span>
          </p>
        )}
        {item.kind === "node" && item.frame && (
          <p className="break-words">
            <span className="text-muted-foreground">枠: </span>
            {item.frame}
          </p>
        )}
        {item.description && (
          <p className="whitespace-pre-wrap break-words leading-relaxed">
            {item.description}
          </p>
        )}
        {item.inferred && (
          <p className="text-muted-foreground">推測、または根拠未確認</p>
        )}
        {item.kind === "edge" && (
          <dl className="grid gap-2">
            {(["from", "to"] as const).map((end) => (
              <div key={end} className="grid gap-1">
                <dt className="text-muted-foreground">
                  {end === "from" ? "起点" : "終点"}
                </dt>
                <dd>
                  <button
                    type="button"
                    className={jump}
                    onClick={() => onSelect(item[end])}
                  >
                    {nodeLabel(item[end])}
                  </button>
                </dd>
              </div>
            ))}
          </dl>
        )}
        {connections.length > 0 && (
          <div className="grid gap-1">
            <p className="text-muted-foreground">つながり</p>
            <ul className="grid gap-1">
              {connections.map((edge) => (
                <li key={edge.id}>
                  <button
                    type="button"
                    className={jump}
                    onClick={() => onSelect(edge.id)}
                  >
                    {edge.from === item.id ? "→ " : "← "}
                    {nodeLabel(edge.from === item.id ? edge.to : edge.from)}
                    {edge.label && (
                      <span className="block text-muted-foreground">
                        {edge.label}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {item.evidence.length > 0 && (
          <div className="grid gap-1">
            <p className="text-muted-foreground">
              根拠 {item.evidence.length}件
            </p>
            {item.evidence.map(({ noteId, quote }) => (
              <blockquote
                key={JSON.stringify([noteId, quote])}
                className="whitespace-pre-wrap break-words border-l-2 pl-2"
              >
                {quote}
              </blockquote>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
