import { useId, useState } from "react";
import {
  RELATION_FRAME_MAX,
  type RelationItem,
} from "../../chat/visualization.ts";
import {
  frameNameOf,
  type RelationFrame,
  renameFrame,
} from "../../wiki/relation-frames.ts";
import { Button } from "./ui/button.tsx";

/** 関係図エディタで選んだ枠の、名前と中に入れるノードを変える。 */
export function RelationFrameInspector<T extends RelationItem>({
  frame,
  items,
  onChange,
}: {
  frame: RelationFrame;
  items: readonly T[];
  /** name は変更後の枠の名前。枠が無くなったら undefined。 */
  onChange: (items: T[], name: string | undefined) => void;
}) {
  const id = useId();
  // 空や重複など、まだ枠の名前にできない入力だけをここで持つ。
  const [draft, setDraft] = useState<{ name: string; text: string }>();
  const text = draft?.name === frame.name ? draft.text : frame.name;
  const next = text.trim();
  const taken =
    next !== frame.name && items.some((item) => frameNameOf(item) === next);
  const error =
    next === ""
      ? "枠の名前を入力してください。"
      : taken
        ? "同じ名前の枠があります。別の名前にしてください。"
        : undefined;
  return (
    <div className="grid gap-3 p-3">
      <div className="grid gap-1">
        <label htmlFor={`${id}-name`} className="text-xs">
          枠の名前
        </label>
        <input
          id={`${id}-name`}
          className="min-w-0 rounded border bg-background px-2 py-1 text-sm"
          value={text}
          maxLength={RELATION_FRAME_MAX}
          aria-invalid={error !== undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => {
            const value = event.target.value;
            const name = value.trim();
            const usable =
              name !== "" &&
              (name === frame.name ||
                !items.some((item) => frameNameOf(item) === name));
            setDraft({ name: usable ? name : frame.name, text: value });
            if (usable && name !== frame.name)
              onChange(renameFrame(items, frame.name, name), name);
          }}
          onBlur={() => setDraft(undefined)}
        />
        {error && (
          <p
            id={`${id}-error`}
            role="alert"
            className="text-destructive text-xs"
          >
            {error}
          </p>
        )}
      </div>
      <fieldset className="grid gap-1">
        <legend className="mb-1 text-xs">枠に入れるノード</legend>
        {items.map((item) => {
          if (item.kind !== "node") return null;
          const current = frameNameOf(item);
          const inside = current === frame.name;
          return (
            <label key={item.id} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={inside}
                onChange={() =>
                  onChange(
                    items.map((entry) =>
                      entry.id === item.id
                        ? { ...entry, frame: inside ? undefined : frame.name }
                        : entry,
                    ),
                    inside && frame.nodeIds.length === 1
                      ? undefined
                      : frame.name,
                  )
                }
              />
              <span className="min-w-0 break-words">
                {item.label || "名前なし"}
                {!inside && current !== undefined && (
                  <span className="text-muted-foreground text-xs">
                    （今の枠: {current}）
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </fieldset>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          onChange(renameFrame(items, frame.name, undefined), undefined)
        }
      >
        枠を解除（ノードと線は残す）
      </Button>
    </div>
  );
}
