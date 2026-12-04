import { GripVertical, ListChecks, Pencil, Plus, Trash2 } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ChecklistItemDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";

/** チェック項目の本文の上限（サーバと同じ。#501）。 */
const MAX_BODY_LENGTH = 500;

/** 1 行にまとめ、前後の空白を除く（サーバでも同じ整形をする）。 */
const normalizeBody = (value: string) => value.replace(/\s*\n\s*/g, " ").trim();

/** items の from 番目を to 番目へ移した並び。 */
const moved = <T,>(items: readonly T[], from: number, to: number): T[] => {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
};

/** 本文の入力（追加・編集で共用）。Enter で確定、Escape で取り消す。 */
const BodyInput = ({
  initial,
  label,
  placeholder,
  autoFocus,
  submitOnBlur,
  onSubmit,
  onCancel,
}: {
  initial: string;
  label: string;
  placeholder?: string | undefined;
  autoFocus?: boolean | undefined;
  /** 欄の外へ移ったら、変えた本文を保存する（編集）。 */
  submitOnBlur?: boolean | undefined;
  /** 確定した本文（整形済み・空でない）。失敗したら reject する。 */
  onSubmit: (body: string) => Promise<void>;
  onCancel?: (() => void) | undefined;
}) => {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = normalizeBody(value);
    if (body === "") {
      onCancel?.();
      return;
    }
    setError(undefined);
    // 保存を待つ間に次の項目を書き始められるよう、先に空にする（失敗したら戻す）
    setValue("");
    try {
      await onSubmit(body);
    } catch {
      setValue(body);
      setError("保存できませんでした。");
    }
  };
  return (
    <form className="flex min-w-0 flex-1 flex-col gap-1" onSubmit={submit}>
      <input
        className="w-full rounded-md border bg-background px-2 py-1 text-sm"
        aria-label={label}
        placeholder={placeholder}
        maxLength={MAX_BODY_LENGTH}
        // biome-ignore lint/a11y/noAutofocus: 「チェック項目を追加」「編集」を押したら、すぐに書けるようにする
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && onCancel !== undefined) {
            event.preventDefault();
            onCancel();
          }
        }}
        onBlur={(event) => {
          // 欄の外へ移ったら、変えていなければ閉じる。編集なら変えた本文を保存する
          if (normalizeBody(value) === normalizeBody(initial)) onCancel?.();
          else if (submitOnBlur) event.currentTarget.form?.requestSubmit();
        }}
      />
      {error !== undefined && (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      )}
    </form>
  );
};

/**
 * タスクのチェックリスト（#501）。概要の閲覧モードでも、その場で追加・チェック・編集・削除・並べ替えができる。
 * 項目が無ければ「チェック項目を追加」だけを小さく出す。
 */
export const TaskChecklist = ({
  api,
  taskId,
  revision,
  onChanged,
}: {
  api: ApiClient;
  taskId: string;
  /** 外部（Claude のツール・ほかの画面）で項目が変わったときに読み直すための印。 */
  revision?: string | undefined;
  /** 項目を変えたあと（左ペイン・カンバンの「2/3」を取り直す）。 */
  onChanged?: (() => Promise<void> | void) | undefined;
}) => {
  const [items, setItems] = useState<ChecklistItemDto[]>();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [dragging, setDragging] = useState<string>();
  const [error, setError] = useState<string>();
  const handles = useRef(new Map<string, HTMLButtonElement>());

  const refresh = useCallback(async () => {
    setItems(await api.checklist.list({ taskId }).catch(() => []));
  }, [api, taskId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: revision が変わったら一覧を取り直す
  useEffect(() => {
    void refresh();
  }, [refresh, revision]);

  /** 変更を送り、終わったら読み直す。失敗したら読み直して知らせる。 */
  const change = async (send: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await send();
    } catch {
      setError("チェックリストを保存できませんでした。");
    }
    await refresh();
    await onChanged?.();
  };

  const toggle = (item: ChecklistItemDto, done: boolean) => {
    // 押した手応えをすぐに返す（保存は裏で）
    setItems((current) =>
      current?.map((i) => (i.id === item.id ? { ...i, done } : i)),
    );
    void change(() => api.checklist.update({ id: item.id, done }));
  };

  const reorder = (from: number, to: number) => {
    if (items === undefined || from === to || to < 0 || to >= items.length) {
      return;
    }
    const next = moved(items, from, to);
    setItems(next);
    void change(() =>
      api.checklist.reorder({ taskId, itemIds: next.map((i) => i.id) }),
    );
  };

  /** 並べ替えのつまみで ↑ / ↓ を押したら 1 つずつ動かす。 */
  const onHandleKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
    id: string,
  ) => {
    const offset =
      event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (offset === 0) return;
    event.preventDefault();
    reorder(index, index + offset);
    // 動かした項目のつまみにフォーカスを残す
    requestAnimationFrame(() => handles.current.get(id)?.focus());
  };

  if (items === undefined) return null;

  const done = items.filter((item) => item.done).length;
  const addInput = (
    <div className="flex items-center gap-2 pl-1">
      <Plus className="size-4 shrink-0 text-muted-foreground" />
      <BodyInput
        initial=""
        label="チェック項目を追加"
        placeholder="チェック項目を追加（Enter で続けて追加）"
        autoFocus
        onCancel={() => setAdding(false)}
        onSubmit={async (body) => {
          // Enter のたびに保存し、欄は開いたままにする
          await api.checklist.add({ taskId, body });
          await refresh();
          await onChanged?.();
        }}
      />
    </div>
  );

  // 項目が無ければ、欄を小さく出す
  if (items.length === 0) {
    return (
      <section aria-label="チェックリスト" className="flex flex-col gap-2">
        {adding ? (
          <>
            <h2 className="flex items-center gap-2 font-semibold text-base">
              <ListChecks className="size-4" />
              チェックリスト
            </h2>
            {addInput}
          </>
        ) : (
          <button
            type="button"
            className="flex items-center gap-1.5 self-start rounded-md px-1 py-0.5 text-muted-foreground text-sm hover:bg-accent hover:text-foreground"
            onClick={() => setAdding(true)}
          >
            <ListChecks className="size-4" />
            チェック項目を追加
          </button>
        )}
        {error !== undefined && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
      </section>
    );
  }

  return (
    <section aria-labelledby="task-checklist" className="flex flex-col gap-2">
      <h2
        id="task-checklist"
        className="flex items-center gap-2 font-semibold text-base"
      >
        <ListChecks className="size-4" />
        チェックリスト
        <span
          className="font-normal text-muted-foreground text-sm"
          role="img"
          aria-label={`${items.length} 件中 ${done} 件完了`}
        >
          {done}/{items.length}
        </span>
      </h2>
      <ul aria-label="チェック項目" className="flex flex-col">
        {items.map((item, index) => (
          <li
            key={item.id}
            data-checklist-item={item.id}
            data-done={item.done || undefined}
            className={cn(
              "group flex items-center gap-1 rounded-md py-0.5 pr-1 hover:bg-accent/60",
              dragging === item.id && "opacity-50",
            )}
            onDragOver={(event) => {
              if (dragging === undefined) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }}
            onDrop={(event) => {
              event.preventDefault();
              const from = items.findIndex((i) => i.id === dragging);
              setDragging(undefined);
              if (from !== -1) reorder(from, index);
            }}
          >
            <button
              type="button"
              ref={(element) => {
                if (element === null) handles.current.delete(item.id);
                else handles.current.set(item.id, element);
              }}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData("text/plain", item.id);
                event.dataTransfer.effectAllowed = "move";
                setDragging(item.id);
              }}
              onDragEnd={() => setDragging(undefined)}
              onKeyDown={(event) => onHandleKeyDown(event, index, item.id)}
              aria-label={`「${item.body}」を並べ替え（↑↓キーで移動）`}
              title="ドラッグか ↑↓ キーで並べ替え"
              className="flex h-6 w-4 shrink-0 cursor-grab items-center justify-center text-muted-foreground opacity-0 focus-visible:opacity-100 group-hover:opacity-100 active:cursor-grabbing"
            >
              <GripVertical className="size-3.5" />
            </button>
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-primary"
              aria-label={item.body}
              checked={item.done}
              onChange={(event) => toggle(item, event.target.checked)}
            />
            {editing === item.id ? (
              <BodyInput
                initial={item.body}
                label={`「${item.body}」の本文`}
                autoFocus
                submitOnBlur
                onCancel={() => setEditing(undefined)}
                onSubmit={async (body) => {
                  setEditing(undefined);
                  if (body === item.body) return;
                  await change(() =>
                    api.checklist.update({ id: item.id, body }),
                  );
                }}
              />
            ) : (
              <button
                type="button"
                className={cn(
                  "min-w-0 flex-1 cursor-text break-words px-1 py-0.5 text-left text-sm",
                  item.done && "text-muted-foreground line-through",
                )}
                title="押すと本文を編集"
                onClick={() => setEditing(item.id)}
              >
                {item.body}
              </button>
            )}
            {editing !== item.id && (
              <>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                  aria-label={`「${item.body}」を編集`}
                  onClick={() => setEditing(item.id)}
                >
                  <Pencil className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                  aria-label={`「${item.body}」を削除`}
                  onClick={() =>
                    void change(() => api.checklist.delete({ id: item.id }))
                  }
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
      {adding ? (
        addInput
      ) : (
        <button
          type="button"
          className="flex items-center gap-1.5 self-start rounded-md px-1 py-0.5 text-muted-foreground text-sm hover:bg-accent hover:text-foreground"
          onClick={() => setAdding(true)}
        >
          <Plus className="size-4" />
          チェック項目を追加
        </button>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </section>
  );
};

/** 左ペイン・カンバンに出す、チェックリストの進み具合（「2/3」。#501）。項目が無ければ出さない。 */
export const ChecklistProgressBadge = ({
  checklist,
  className,
}: {
  checklist: { done: number; total: number };
  className?: string | undefined;
}) =>
  checklist.total === 0 ? null : (
    <span
      data-checklist-progress={`${checklist.done}/${checklist.total}`}
      role="img"
      aria-label={`チェックリスト ${checklist.total} 件中 ${checklist.done} 件完了`}
      title={`チェックリスト: ${checklist.total} 件中 ${checklist.done} 件完了`}
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground tabular-nums",
        checklist.done === checklist.total && "text-primary",
        className,
      )}
    >
      <ListChecks className="size-3" aria-hidden />
      {checklist.done}/{checklist.total}
    </span>
  );
