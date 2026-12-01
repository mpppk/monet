import { Check, Plus, Sparkles, Tag, Trash2, X } from "lucide-react";
import { useContext, useEffect, useId, useState } from "react";
import type { TaskTag } from "../../db/tag-repository.ts";
import type { TagDto, TaskDto } from "../../router.ts";
import { useEditSession } from "../lib/edit-session.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { TagsContext } from "../lib/tags.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

/** タスクのタグ（#361）。自動で付いたタグには印を付ける。 */
export const TagChips = ({
  tags,
  max,
  className,
}: {
  tags: readonly TaskTag[];
  /** 出す数の上限。超えた分は「+N」にまとめる。 */
  max?: number;
  className?: string;
}) => {
  if (tags.length === 0) return null;
  const shown = max === undefined ? tags : tags.slice(0, max);
  const rest = tags.length - shown.length;
  return (
    <span
      className={cn("flex min-w-0 flex-wrap items-center gap-1", className)}
      data-task-tags
    >
      {shown.map((tag) => (
        <span
          key={tag.id}
          data-tag={tag.title}
          title={
            tag.origin === "auto"
              ? `タグ「${tag.title}」（自動で割り当てました）`
              : `タグ「${tag.title}」`
          }
          className="inline-flex max-w-32 items-center gap-0.5 truncate rounded-full border bg-muted/60 px-1.5 py-px text-[10px] text-muted-foreground leading-4"
        >
          {tag.origin === "auto" && (
            <Sparkles aria-label="自動" className="size-2.5 shrink-0" />
          )}
          <span className="truncate">{tag.title}</span>
        </span>
      ))}
      {rest > 0 && (
        <span className="text-[10px] text-muted-foreground">+{rest}</span>
      )}
    </span>
  );
};

/**
 * タスク詳細のタグ（#361）。付いているタグを出し、「タグを編集」で既存のタグから選んで付け外しする。
 */
export const TaskTags = ({
  api,
  task,
  onChanged,
  onManageTags,
}: {
  api: ApiClient;
  task: TaskDto;
  onChanged: () => Promise<void>;
  /** タグの管理（設定）を開く。 */
  onManageTags?: (() => void) | undefined;
}) => {
  const { tags } = useContext(TagsContext);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<readonly TaskTag[]>();
  const listId = useId();
  const current = pending ?? task.tags;
  const selected = new Set(current.map((tag) => tag.id));
  // 保存したタグを読み直したら、選んだ途中の表示をやめる
  // biome-ignore lint/correctness/useExhaustiveDependencies: タスクのタグが変わったときに戻す
  useEffect(() => {
    setPending(undefined);
  }, [task.tags]);

  /** 概要の編集モードか（#375）。閲覧モードでは付け外しの操作を出さない。 */
  const { editing: editMode } = useEditSession();

  const toggle = async (tag: TagDto, checked: boolean) => {
    const next = checked
      ? [...current, { id: tag.id, title: tag.title, origin: "user" as const }]
      : current.filter((item) => item.id !== tag.id);
    setPending(next);
    setError(undefined);
    try {
      await api.tasks.setTags({
        id: task.id,
        tagIds: next.map((item) => item.id),
      });
      await onChanged();
    } catch {
      setPending(undefined);
      setError("タグを変更できませんでした。もう一度お試しください。");
    }
  };

  // 閲覧モードでは、タグが無ければ省く（#375）
  if (!editMode && current.length === 0) return null;

  return (
    <section aria-labelledby="task-tags" className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2
          id="task-tags"
          className="flex items-center gap-2 font-semibold text-base"
        >
          <Tag className="size-4" />
          タグ
        </h2>
        {editMode && (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            aria-expanded={editing}
            aria-controls={listId}
            onClick={() => setEditing(!editing)}
          >
            {editing ? "閉じる" : "タグを編集"}
          </Button>
        )}
      </div>
      {current.length === 0 ? (
        <p className="text-muted-foreground text-sm">タグはありません。</p>
      ) : (
        <ul aria-label="付いているタグ" className="flex flex-wrap gap-1.5">
          {current.map((tag) => (
            <li
              key={tag.id}
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-sm"
              title={tag.origin === "auto" ? "自動で割り当てたタグ" : undefined}
            >
              {tag.origin === "auto" && (
                <Sparkles
                  aria-label="自動"
                  className="size-3.5 text-muted-foreground"
                />
              )}
              {tag.title}
              {editMode && (
                <button
                  type="button"
                  className="rounded-full text-muted-foreground hover:text-foreground"
                  aria-label={`タグ「${tag.title}」を外す`}
                  onClick={() => {
                    const found = tags.find((item) => item.id === tag.id);
                    if (found !== undefined) void toggle(found, false);
                  }}
                >
                  <X className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editMode && editing && (
        <div
          id={listId}
          className="flex flex-col gap-1 rounded-md border p-2 text-sm"
        >
          {tags.length === 0 ? (
            <p className="text-muted-foreground">
              タグがまだありません。設定の「タグ」で作れます。
            </p>
          ) : (
            <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
              <legend className="sr-only">付けるタグ</legend>
              {tags.map((tag) => (
                <label
                  key={tag.id}
                  className="flex items-center gap-1.5"
                  title={tag.description || undefined}
                >
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary"
                    checked={selected.has(tag.id)}
                    onChange={(event) => void toggle(tag, event.target.checked)}
                  />
                  {tag.title}
                </label>
              ))}
            </fieldset>
          )}
          {onManageTags !== undefined && (
            <button
              type="button"
              className="self-start text-primary text-xs underline"
              onClick={onManageTags}
            >
              タグを管理
            </button>
          )}
        </div>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </section>
  );
};

const errorMessage = (error: unknown, fallback: string) =>
  (error as { code?: unknown } | undefined)?.code === "CONFLICT"
    ? "同じタイトルのタグがすでにあります。"
    : fallback;

/** 1 つのタグの編集（タイトル・説明・削除）。 */
const TagEditor = ({
  api,
  tag,
  onChanged,
}: {
  api: ApiClient;
  tag: TagDto;
  onChanged: () => Promise<void>;
}) => {
  const [title, setTitle] = useState(tag.title);
  const [description, setDescription] = useState(tag.description);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const changed =
    title.trim() !== tag.title || description.trim() !== tag.description;
  const save = async () => {
    setError(undefined);
    try {
      await api.tags.update({ id: tag.id, title, description });
      await onChanged();
    } catch (e) {
      setError(errorMessage(e, "保存できませんでした。"));
    }
  };
  return (
    <li
      className="flex flex-col gap-1.5 rounded-md border p-2"
      data-tag-editor={tag.title}
    >
      <div className="flex items-center gap-2">
        <input
          className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
          aria-label={`タグ「${tag.title}」のタイトル`}
          value={title}
          maxLength={40}
          onChange={(event) => setTitle(event.target.value)}
        />
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          disabled={!changed || title.trim() === ""}
          onClick={() => void save()}
        >
          <Check className="size-3.5" />
          保存
        </Button>
        {confirming ? (
          <>
            <Button
              size="sm"
              variant="destructive"
              className="h-8"
              onClick={async () => {
                try {
                  await api.tags.delete({ id: tag.id });
                  await onChanged();
                } catch {
                  setError("削除できませんでした。");
                  setConfirming(false);
                }
              }}
            >
              削除する
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-8"
              onClick={() => setConfirming(false)}
            >
              やめる
            </Button>
          </>
        ) : (
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            aria-label={`タグ「${tag.title}」を削除`}
            onClick={() => setConfirming(true)}
          >
            <Trash2 className="size-3.5" />
          </Button>
        )}
      </div>
      <textarea
        className="min-h-12 rounded-md border bg-background px-2 py-1 text-sm"
        aria-label={`タグ「${tag.title}」の説明`}
        placeholder="どんなタスクに付けるタグか（自動割り当ての判断材料になります）"
        value={description}
        maxLength={1000}
        onChange={(event) => setDescription(event.target.value)}
      />
      {confirming && (
        <p className="text-muted-foreground text-xs">
          削除すると、すべてのタスクからこのタグが外れます。
        </p>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </li>
  );
};

/**
 * 設定の「タグ」（#361）。タグの作成・編集・削除と、自動割り当てのオン・オフ。
 */
export const TagsDialog = ({
  open,
  onClose,
  api,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  api: ApiClient;
  /** タグを変えたあと（タスクの一覧も読み直す）。 */
  onChanged: () => Promise<void>;
}) => {
  const { tags, refresh } = useContext(TagsContext);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string>();
  const [autoTags, setAutoTags] = useState<boolean>();
  useEffect(() => {
    if (!open) return;
    void refresh().catch(() => {});
    api.preferences.autoTags().then(setAutoTags, () => {});
  }, [open, api, refresh]);
  const changed = async () => {
    await Promise.all([refresh(), onChanged()]);
  };
  const create = async () => {
    setError(undefined);
    try {
      await api.tags.create({ title, description });
      setTitle("");
      setDescription("");
      await changed();
    } catch (e) {
      setError(errorMessage(e, "タグを作成できませんでした。"));
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="タグ"
      description="タスクを環境をまたいで分類するタグです。タグの説明は、タスクを作ったときの自動割り当ての判断材料になります。"
      className="max-w-xl"
    >
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={autoTags ?? true}
          disabled={autoTags === undefined}
          onChange={async (event) => {
            const enabled = event.target.checked;
            setAutoTags(enabled);
            try {
              await api.preferences.setAutoTags({ enabled });
            } catch {
              setAutoTags(!enabled);
            }
          }}
        />
        タスクを作ったときに、合うタグを AI で自動で割り当てる
      </label>
      <div className="max-h-[50dvh] overflow-y-auto">
        {tags.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            タグはまだありません。
          </p>
        ) : (
          <ul aria-label="タグの一覧" className="flex flex-col gap-2">
            {tags.map((tag) => (
              <TagEditor
                key={`${tag.id}:${tag.title}:${tag.description}`}
                api={api}
                tag={tag}
                onChanged={changed}
              />
            ))}
          </ul>
        )}
      </div>
      <form
        className="flex flex-col gap-1.5 border-t pt-3"
        aria-label="新しいタグ"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <div className="flex items-center gap-2">
          <input
            className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
            aria-label="新しいタグのタイトル"
            placeholder="タイトル（例: 調査）"
            value={title}
            maxLength={40}
            onChange={(event) => setTitle(event.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            className="h-8"
            disabled={title.trim() === ""}
          >
            <Plus className="size-3.5" />
            追加
          </Button>
        </div>
        <textarea
          className="min-h-12 rounded-md border bg-background px-2 py-1 text-sm"
          aria-label="新しいタグの説明"
          placeholder="どんなタスクに付けるタグか（任意）"
          value={description}
          maxLength={1000}
          onChange={(event) => setDescription(event.target.value)}
        />
        {error !== undefined && (
          <p role="alert" className="text-destructive text-xs">
            {error}
          </p>
        )}
      </form>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          閉じる
        </Button>
      </DialogFooter>
    </Dialog>
  );
};
