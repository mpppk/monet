import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { ThreadPreview } from "../../chat/thread-preview.ts";
import type { EnvironmentDto, TaskDto } from "../../router.ts";
import type {
  TaskDraftFromUrl,
  TaskDraftLink,
} from "../../task/draft-from-url.ts";
import { cn } from "../lib/utils.ts";
import { TagChips } from "./tags.tsx";
import { isHttpUrl } from "./task-links.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

/** 新しいタスク作成ダイアログの送信内容（#402）。 */
export type CreateTaskInput = {
  /** 再試行時にすでに作成したタスク ID（重複作成を防ぐ）。 */
  existingTaskId?: string | undefined;
  name: string;
  environmentId?: string | undefined;
  tagId?: string | undefined;
  description?: string | undefined;
  nextAction?: string | undefined;
  links?: TaskDraftLink[] | undefined;
};

/** タスク作成の結果（#402。ゴールの実行開始だけ失敗した場合も作成済みタスクを保持する）。 */
export type CreateTaskOutcome =
  | { ok: true }
  | {
      ok: false;
      createdTaskId?: string | undefined;
      goalRunExists?: boolean | undefined;
      error: string;
    };

/** 単一の http(s) URL が入力されているか。 */
const isSingleHttpUrl = (value: string): boolean => {
  const trimmed = value.trim();
  return trimmed !== "" && !/\s/.test(trimmed) && isHttpUrl(trimmed);
};

/** タスクの名前を入力するダイアログ（作成・名前変更）。 */
const NameDialog = ({
  open,
  title,
  initial,
  submitLabel,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  initial: string;
  submitLabel: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) => {
  const [name, setName] = useState(initial);
  const [prevOpen, setPrevOpen] = useState(open);
  // 開き直すたびに初期値に戻す
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setName(initial);
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === "") return;
    await onSubmit(name.trim());
    onClose();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
    >
      <form className="grid gap-4" onSubmit={submit}>
        <input
          className="rounded-md border bg-background px-3 py-2 text-sm"
          aria-label="タスクの名前"
          placeholder="例: 認可基盤"
          maxLength={100}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            キャンセル
          </Button>
          <Button type="submit" disabled={name.trim() === ""}>
            {submitLabel}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
};

/** 環境を新しく作るときの select の値。 */
const NEW_ENVIRONMENT = "";

/** 新しいタスクを作るダイアログ。URL 入力からの下書き生成・説明・ゴール・関連リンク・環境を編集できる（#402）。 */
const CreateTaskDialog = ({
  open,
  environments,
  initialEnvironmentId,
  tag,
  onClose,
  onDraftFromUrl,
  onOpenTask,
  onSubmit,
}: {
  open: boolean;
  environments: EnvironmentDto[];
  /** 環境を選んだ状態で開く（環境の行から作るとき）。 */
  initialEnvironmentId?: string | undefined;
  /** 作ったタスクに付けるタグ（タグの行から作るとき。#395）。 */
  tag?: { id: string; title: string } | undefined;
  onClose: () => void;
  /** URL の内容を読み取ってタスクの下書きを返す（#402）。 */
  onDraftFromUrl?: ((url: string) => Promise<TaskDraftFromUrl>) | undefined;
  /** ゴールの実行開始に失敗したとき、作成済みタスクを開く。 */
  onOpenTask?: ((taskId: string) => void) | undefined;
  onSubmit: (input: CreateTaskInput) => Promise<CreateTaskOutcome>;
}) => {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [goal, setGoal] = useState("");
  const [links, setLinks] = useState<TaskDraftLink[]>([]);
  const [newLinkUrl, setNewLinkUrl] = useState("");
  const [newLinkLabel, setNewLinkLabel] = useState("");
  const [linkError, setLinkError] = useState<string>();
  const [environmentId, setEnvironmentId] = useState(NEW_ENVIRONMENT);
  const [drafting, setDrafting] = useState(false);
  const [draftNotice, setDraftNotice] = useState<{
    tone: "info" | "warn";
    text: string;
  }>();
  const [submitting, setSubmitting] = useState(false);
  const [createdTaskId, setCreatedTaskId] = useState<string>();
  const [goalRunExists, setGoalRunExists] = useState(false);
  const [submitError, setSubmitError] = useState<string>();

  const touched = useRef({
    description: false,
    goal: false,
    links: false,
    environment: false,
  });
  const latestName = useRef(name);
  latestName.current = name;
  const fetchedUrls = useRef(new Set<string>());
  const draftSeq = useRef(0);
  const submittingRef = useRef(false);

  const [prevOpen, setPrevOpen] = useState(open);
  // 開き直すたびに初期値に戻す
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setName("");
      setDescription("");
      setGoal("");
      setLinks([]);
      setNewLinkUrl("");
      setNewLinkLabel("");
      setLinkError(undefined);
      setEnvironmentId(
        initialEnvironmentId ?? environments[0]?.id ?? NEW_ENVIRONMENT,
      );
      setDrafting(false);
      setDraftNotice(undefined);
      setSubmitting(false);
      setCreatedTaskId(undefined);
      setGoalRunExists(false);
      setSubmitError(undefined);
      touched.current = {
        description: false,
        goal: false,
        links: false,
        environment: initialEnvironmentId !== undefined,
      };
      fetchedUrls.current = new Set();
      draftSeq.current += 1;
      submittingRef.current = false;
    }
  }

  // タイトル欄に単一の URL が入力されたら、リンク先を読み取って下書きを生成する（#402）
  useEffect(() => {
    if (!open || onDraftFromUrl === undefined || createdTaskId !== undefined) {
      return;
    }
    const trimmed = name.trim();
    if (!isSingleHttpUrl(trimmed) || fetchedUrls.current.has(trimmed)) {
      return;
    }
    const seq = ++draftSeq.current;
    const timer = setTimeout(() => {
      fetchedUrls.current.add(trimmed);
      setDrafting(true);
      setDraftNotice(undefined);
      void onDraftFromUrl(trimmed)
        .then((draft) => {
          if (draftSeq.current !== seq) return;
          if (draft.fetched) {
            if (latestName.current.trim() === trimmed && draft.title !== "") {
              setName(draft.title);
            }
            if (!touched.current.description && draft.description !== "") {
              setDescription(draft.description);
            }
            if (!touched.current.goal && draft.goal !== "") {
              setGoal(draft.goal);
            }
            if (!touched.current.links) {
              setLinks(draft.links);
            } else {
              // 手編集済みでも元の URL は必ず残す
              setLinks((current) =>
                current.some((item) => item.url === trimmed)
                  ? current
                  : [{ url: trimmed, label: null }, ...current],
              );
            }
            if (
              !touched.current.environment &&
              draft.environmentId !== null &&
              environments.some((env) => env.id === draft.environmentId)
            ) {
              setEnvironmentId(draft.environmentId);
            }
            setDraftNotice({
              tone: "info",
              text: "URL の内容から下書きを作成しました。確認・編集してから作成できます。",
            });
          } else {
            // 取得できない場合も元の URL を関連リンクに残し、手入力で作成できるようにする
            setLinks((current) =>
              current.some((item) => item.url === trimmed)
                ? current
                : [{ url: trimmed, label: null }, ...current],
            );
            if (latestName.current.trim() === trimmed) {
              setName("");
            }
            setDraftNotice({
              tone: "warn",
              text: "リンク先の内容を取得できませんでした。元の URL を関連リンクに残しているので、手入力で作成できます。",
            });
          }
        })
        .catch(() => {
          if (draftSeq.current !== seq) return;
          setLinks((current) =>
            current.some((item) => item.url === trimmed)
              ? current
              : [{ url: trimmed, label: null }, ...current],
          );
          if (latestName.current.trim() === trimmed) {
            setName("");
          }
          setDraftNotice({
            tone: "warn",
            text: "リンク先の内容を取得できませんでした。元の URL を関連リンクに残しているので、手入力で作成できます。",
          });
        })
        .finally(() => {
          if (draftSeq.current === seq) setDrafting(false);
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [open, name, onDraftFromUrl, environments, createdTaskId]);

  const chosen = environments.find((e) => e.id === environmentId);
  const valid = name.trim() !== "" && !drafting && !submitting;

  const addManualLink = () => {
    const trimmedUrl = newLinkUrl.trim();
    if (!isHttpUrl(trimmedUrl)) {
      setLinkError("http または https の URL を入力してください。");
      return;
    }
    setLinkError(undefined);
    touched.current.links = true;
    setLinks((current) =>
      current.some((item) => item.url === trimmedUrl)
        ? current
        : [
            ...current,
            {
              url: trimmedUrl,
              label: newLinkLabel.trim() === "" ? null : newLinkLabel.trim(),
            },
          ],
    );
    setNewLinkUrl("");
    setNewLinkLabel("");
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submittingRef.current) return;
    if (createdTaskId === undefined && !valid) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(undefined);
    try {
      const outcome = await onSubmit({
        ...(createdTaskId === undefined
          ? {}
          : { existingTaskId: createdTaskId }),
        name: name.trim(),
        environmentId: chosen?.id,
        tagId: tag?.id,
        description,
        nextAction: goal.trim(),
        links,
      });
      if (outcome.ok) {
        onClose();
        return;
      }
      if (outcome.createdTaskId !== undefined) {
        setCreatedTaskId(outcome.createdTaskId);
      }
      if (outcome.goalRunExists === true) {
        setGoalRunExists(true);
      }
      setSubmitError(
        outcome.createdTaskId !== undefined
          ? `タスクは作成されましたが、ゴールの実行を開始できませんでした: ${outcome.error}`
          : outcome.error,
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !submitting) onClose();
      }}
      title="新しいタスク"
      description={
        tag === undefined
          ? undefined
          : `作ったタスクに、タグ「${tag.title}」を付けます。`
      }
      className="max-h-[85vh] max-w-xl overflow-y-auto"
    >
      <form className="grid gap-3" onSubmit={submit}>
        {tag !== undefined && (
          <p className="flex items-center gap-2 text-sm">
            <span className="font-medium">付けるタグ</span>
            <TagChips tags={[{ ...tag, origin: "user" }]} />
          </p>
        )}
        <label className="grid gap-1 text-sm">
          <span className="font-medium">タイトル</span>
          <input
            className="rounded-md border bg-background px-3 py-2 text-sm"
            aria-label="タスクの名前"
            placeholder="例: 認可基盤（URL を入力すると下書きを作ります）"
            maxLength={2000}
            value={name}
            disabled={createdTaskId !== undefined || submitting}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {drafting && (
          <p role="status" className="text-muted-foreground text-xs">
            URL の内容を読み取って下書きを作成中…
          </p>
        )}
        {draftNotice !== undefined && !drafting && (
          <p
            role="status"
            className={cn(
              "text-xs",
              draftNotice.tone === "warn"
                ? "text-amber-700 dark:text-amber-400"
                : "text-muted-foreground",
            )}
          >
            {draftNotice.text}
          </p>
        )}
        <label className="grid gap-1 text-sm">
          <span className="font-medium">説明（任意）</span>
          <textarea
            className="min-h-16 rounded-md border bg-background px-3 py-2 text-sm"
            aria-label="タスクの説明"
            placeholder="背景や要件など"
            rows={2}
            value={description}
            disabled={createdTaskId !== undefined || submitting}
            onChange={(event) => {
              touched.current.description = true;
              setDescription(event.target.value);
            }}
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span className="font-medium">ゴール（任意）</span>
          <textarea
            className="min-h-16 rounded-md border bg-background px-3 py-2 text-sm"
            aria-label="タスクのゴール"
            placeholder="達成の条件（例: テストが通る状態で変更を完了する）"
            maxLength={4000}
            rows={2}
            value={goal}
            disabled={createdTaskId !== undefined || submitting}
            onChange={(event) => {
              touched.current.goal = true;
              setGoal(event.target.value);
            }}
          />
        </label>
        <div className="grid gap-1.5 text-sm">
          <span className="font-medium">関連リンク（任意）</span>
          {links.length > 0 && (
            <ul
              aria-label="作成するタスクの関連リンク"
              className="flex flex-col gap-1.5"
            >
              {links.map((link, index) => (
                <li
                  key={link.url}
                  className="flex items-center gap-1.5 rounded-md border bg-muted/30 px-2 py-1"
                >
                  <div className="grid min-w-0 flex-1 gap-1">
                    <input
                      className="rounded border bg-background px-2 py-1 text-xs"
                      aria-label={`関連リンク ${index + 1} の表示名`}
                      placeholder="表示名（任意）"
                      maxLength={200}
                      value={link.label ?? ""}
                      disabled={createdTaskId !== undefined || submitting}
                      onChange={(event) => {
                        touched.current.links = true;
                        const nextLabel = event.target.value;
                        setLinks((current) =>
                          current.map((item) =>
                            item.url === link.url
                              ? {
                                  ...item,
                                  label:
                                    nextLabel.trim() === "" ? null : nextLabel,
                                }
                              : item,
                          ),
                        );
                      }}
                    />
                    <span
                      className="truncate text-muted-foreground text-xs"
                      title={link.url}
                    >
                      {link.url}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0"
                    aria-label={`関連リンク「${link.label ?? link.url}」を削除`}
                    disabled={createdTaskId !== undefined || submitting}
                    onClick={() => {
                      touched.current.links = true;
                      setLinks((current) =>
                        current.filter((item) => item.url !== link.url),
                      );
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-1.5">
            <input
              className="min-w-40 flex-[2] rounded-md border bg-background px-2.5 py-1 text-xs"
              aria-label="追加する関連リンクの URL"
              placeholder="https://…"
              value={newLinkUrl}
              disabled={createdTaskId !== undefined || submitting}
              onChange={(event) => setNewLinkUrl(event.target.value)}
            />
            <input
              className="min-w-28 flex-1 rounded-md border bg-background px-2.5 py-1 text-xs"
              aria-label="追加する関連リンクの表示名"
              placeholder="表示名（任意）"
              maxLength={200}
              value={newLinkLabel}
              disabled={createdTaskId !== undefined || submitting}
              onChange={(event) => setNewLinkLabel(event.target.value)}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              disabled={
                newLinkUrl.trim() === "" ||
                createdTaskId !== undefined ||
                submitting
              }
              onClick={addManualLink}
            >
              <Plus className="size-3.5" />
              追加
            </Button>
          </div>
          {linkError !== undefined && (
            <p role="alert" className="text-destructive text-xs">
              {linkError}
            </p>
          )}
        </div>
        <label className="grid gap-1.5 text-sm">
          <span className="font-medium">環境</span>
          <select
            className="rounded-md border bg-background px-2 py-1.5"
            aria-label="タスクの環境"
            value={environmentId}
            disabled={createdTaskId !== undefined || submitting}
            onChange={(event) => {
              touched.current.environment = true;
              setEnvironmentId(event.target.value);
            }}
          >
            {environments.map((environment) => (
              <option key={environment.id} value={environment.id}>
                {environment.name}
              </option>
            ))}
            <option value={NEW_ENVIRONMENT}>
              新しい環境を作る（起動したディレクトリ）
            </option>
          </select>
          <span className="text-muted-foreground text-xs">
            {chosen === undefined
              ? "タスクと同じ名前の環境と Wiki を作ります。ディレクトリはあとで環境の設定から追加できます。"
              : `${chosen.directories.join("、")} で Claude Code が動き、${
                  chosen.wikiName === null
                    ? "Wiki は参照しません。"
                    : `Wiki「${chosen.wikiName}」を参照します。`
                }`}
          </span>
        </label>
        {submitError !== undefined && (
          <p role="alert" className="text-destructive text-xs">
            {submitError}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={onClose}
          >
            {createdTaskId === undefined ? "キャンセル" : "閉じる"}
          </Button>
          {createdTaskId !== undefined ? (
            <>
              {!goalRunExists && (
                <Button type="submit" variant="outline" disabled={submitting}>
                  {submitting ? "開始中…" : "作業の開始を再試行"}
                </Button>
              )}
              <Button
                type="button"
                onClick={() => {
                  onOpenTask?.(createdTaskId);
                  onClose();
                }}
              >
                タスクを開く
              </Button>
            </>
          ) : (
            <Button type="submit" disabled={!valid}>
              {submitting ? "作成中…" : "作成"}
            </Button>
          )}
        </DialogFooter>
      </form>
    </Dialog>
  );
};

/** タスクの操作で開くダイアログ。 */
export type TaskDialog =
  | {
      kind: "create";
      environmentId?: string;
      /** 付けるタグ（左ペインのタグの行から作るとき。#395）。 */
      tag?: { id: string; title: string };
    }
  | { kind: "rename" | "delete" | "settings"; taskId: string };

/** タスクの作成・名前変更・設定・削除のダイアログ（サイドバーの行の操作から開く）。 */
export const TaskDialogs = ({
  dialog,
  onClose,
  tasks,
  environments,
  onCreate,
  onDraftFromUrl,
  onOpenTask,
  onRename,
  onDelete,
  onSetAutoTerms,
  onSetUseTaskWiki,
  onSetEnvironment,
}: {
  dialog: TaskDialog | undefined;
  onClose: () => void;
  tasks: TaskDto[];
  environments: EnvironmentDto[];
  /**
   * environmentId を渡すとその環境に、無ければ同じ名前の環境を新しく作って入れる。
   * tagId を渡すと、そのタグを付けて作る（#395）。description / nextAction / links も保存できる（#402）。
   */
  onCreate: (input: CreateTaskInput) => Promise<CreateTaskOutcome>;
  onDraftFromUrl?: ((url: string) => Promise<TaskDraftFromUrl>) | undefined;
  onOpenTask?: ((taskId: string) => void) | undefined;
  onRename: (taskId: string, name: string) => Promise<void>;
  onDelete: (taskId: string) => Promise<void>;
  onSetAutoTerms: (taskId: string, enabled: boolean) => Promise<void>;
  onSetUseTaskWiki: (taskId: string, enabled: boolean) => Promise<void>;
  /** タスクを別の環境に移す。 */
  onSetEnvironment: (taskId: string, environmentId: string) => Promise<void>;
}) => {
  const current =
    dialog === undefined || dialog.kind === "create"
      ? undefined
      : tasks.find((p) => p.id === dialog.taskId);
  /** 保存中の自動作成の設定（保存が終わるまで表示に使う）。 */
  const [autoTerms, setAutoTerms] = useState<boolean>();
  const [pendingWiki, setPendingWiki] = useState<{
    taskId: string;
    enabled: boolean;
  }>();
  const [wikiErrorTaskId, setWikiErrorTaskId] = useState<string>();
  const currentEnvironment = environments.find(
    (environment) => environment.id === current?.environmentId,
  );
  const [moveError, setMoveError] = useState<string>();

  return (
    <>
      <CreateTaskDialog
        open={dialog?.kind === "create"}
        environments={environments}
        initialEnvironmentId={
          dialog?.kind === "create" ? dialog.environmentId : undefined
        }
        tag={dialog?.kind === "create" ? dialog.tag : undefined}
        onClose={onClose}
        onDraftFromUrl={onDraftFromUrl}
        onOpenTask={onOpenTask}
        onSubmit={(input) =>
          onCreate({
            ...input,
            tagId:
              input.tagId ??
              (dialog?.kind === "create" ? dialog.tag?.id : undefined),
          })
        }
      />
      <NameDialog
        open={dialog?.kind === "rename"}
        title="タスクの名前を変える"
        initial={current?.name ?? ""}
        submitLabel="保存"
        onClose={onClose}
        onSubmit={async (name) => {
          if (current !== undefined) await onRename(current.id, name);
        }}
      />
      <Dialog
        open={dialog?.kind === "settings"}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title="タスクの設定"
        description={current?.name}
      >
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 size-4"
            checked={
              pendingWiki !== undefined && pendingWiki.taskId === current?.id
                ? pendingWiki.enabled
                : (current?.useTaskWiki ?? false)
            }
            disabled={pendingWiki !== undefined || current === undefined}
            onChange={(event) => {
              if (current === undefined) return;
              const enabled = event.target.checked;
              setPendingWiki({ taskId: current.id, enabled });
              setWikiErrorTaskId(undefined);
              void onSetUseTaskWiki(current.id, enabled)
                .catch(() => setWikiErrorTaskId(current.id))
                .finally(() => setPendingWiki(undefined));
            }}
          />
          <span className="font-medium text-sm">
            このタスク限定のWikiを利用する
          </span>
        </label>
        {wikiErrorTaskId !== undefined && wikiErrorTaskId === current?.id && (
          <p role="alert" className="text-destructive text-sm">
            Wiki の設定を保存できませんでした。
          </p>
        )}
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 size-4"
            checked={autoTerms ?? current?.autoTerms ?? false}
            onChange={(event) => {
              if (current === undefined) return;
              const enabled = event.target.checked;
              // 保存を待たずに表示を変え、失敗したら戻す
              setAutoTerms(enabled);
              onSetAutoTerms(current.id, enabled)
                .catch(() => {})
                .finally(() => setAutoTerms(undefined));
            }}
          />
          <span className="flex flex-col gap-1">
            <span className="font-medium text-sm">
              回答から用語ノートを自動で作る
            </span>
            <span className="text-muted-foreground text-xs">
              このタスクのスレッドで回答が終わるたびに、Claude（haiku）を追加で
              1 回呼び出して重要な用語を取り出し、Wiki
              に用語ノートを作ります。その分、サブスクリプションの利用枠（API
              キーの場合は料金）を少し消費します。既存のノートは書き換えません。
            </span>
          </span>
        </label>
        <label className="grid gap-2 text-sm">
          <span className="font-medium">環境</span>
          <select
            className="rounded-md border bg-background px-2 py-1.5"
            aria-label="タスクの環境"
            value={current?.environmentId ?? ""}
            onChange={(event) => {
              if (current === undefined) return;
              setMoveError(undefined);
              onSetEnvironment(current.id, event.target.value).catch(() =>
                setMoveError("環境を変えられませんでした。"),
              );
            }}
          >
            {currentEnvironment === undefined && (
              <option value="">（未設定）</option>
            )}
            {environments.map((environment) => (
              <option key={environment.id} value={environment.id}>
                {environment.name}
              </option>
            ))}
          </select>
          {currentEnvironment !== undefined && (
            <span className="text-muted-foreground text-xs">
              {current?.useTaskWiki
                ? "別の環境に移しても、タスク限定の Wiki を使い続けます。"
                : currentEnvironment.wikiName === null
                  ? "この環境は Wiki を使っていません。"
                  : `Wiki「${currentEnvironment.wikiName}」を参照します。別の環境に移すと、移った環境の Wiki を使います。`}
              作ったスレッドの作業ディレクトリはそのままです。
            </span>
          )}
          {moveError !== undefined && (
            <span role="alert" className="text-destructive text-xs">
              {moveError}
            </span>
          )}
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            閉じる
          </Button>
        </DialogFooter>
      </Dialog>
      <Dialog
        open={dialog?.kind === "delete"}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title="タスクを削除しますか？"
        description={`「${current?.name ?? ""}」を削除します。所属しているスレッドは削除されず、未所属に戻ります。Wiki のノートは環境に残ります。`}
      >
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            キャンセル
          </Button>
          <Button
            variant="destructive"
            onClick={async () => {
              if (current !== undefined) await onDelete(current.id);
              onClose();
            }}
          >
            削除
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
};

/** スレッドのプレビュー（#383）。 */
export type ThreadPreviewDto = ThreadPreview & { title: string };

type PreviewState = ThreadPreviewDto | "loading" | "error";

/**
 * 候補のスレッドの会話のプレビュー（#383）。省略前のスレッド名、URL 以外の本文がある最初の質問、
 * 最近の回答（保存済みの要約、無ければ抜粋）を出す。一覧の下の決まった場所に出し、一覧の行を動かさない
 * （プレビューを見てから、そのまま「追加」を押せるように）。
 */
const ThreadPreviewPanel = ({
  id,
  preview,
}: {
  id: string;
  preview: PreviewState | undefined;
}) => (
  <section
    id={id}
    aria-label="会話のプレビュー"
    aria-live="polite"
    className="flex min-h-24 flex-col gap-1 rounded-md border bg-muted/40 px-3 py-2 text-xs"
  >
    {preview === undefined ? (
      <p className="text-muted-foreground">
        スレッド名にマウスを乗せる・フォーカスする・タップすると、会話の内容をここに出します。
      </p>
    ) : preview === "loading" ? (
      <p className="text-muted-foreground">読み込み中…</p>
    ) : preview === "error" ? (
      <p className="text-destructive">プレビューを読み込めませんでした。</p>
    ) : (
      <>
        <p className="break-all font-medium text-sm">
          {preview.fullTitle === "" ? "新しいスレッド" : preview.fullTitle}
        </p>
        <p>
          <span className="text-muted-foreground">質問: </span>
          {preview.question ?? (
            <span className="text-muted-foreground">
              本文のある質問はありません
            </span>
          )}
        </p>
        <p>
          <span className="text-muted-foreground">
            {preview.answer?.kind === "summary" ? "回答の要約: " : "回答: "}
          </span>
          {preview.answer?.text ?? (
            <span className="text-muted-foreground">回答はまだありません</span>
          )}
        </p>
      </>
    )}
  </section>
);

/**
 * 未所属のスレッドを選んで、タスクに追加するダイアログ。スレッド名にマウスを乗せる・キーボードで
 * フォーカスする・タップすると、一覧の下に会話のプレビューを出す（#383）。追加は「追加」ボタンで行う。
 */
export const AddThreadsDialog = ({
  open,
  taskName,
  candidates,
  onAdd,
  onClose,
  loadPreview,
}: {
  open: boolean;
  taskName: string;
  candidates: { id: string; title: string }[];
  onAdd: (chatId: string) => Promise<void>;
  onClose: () => void;
  /** 会話のプレビューを読み込む（#383）。無ければプレビューを出さない。 */
  loadPreview?: ((chatId: string) => Promise<ThreadPreviewDto>) | undefined;
}) => {
  /** プレビューを出しているスレッド（最後にマウスを乗せた・フォーカスした・タップしたもの）。 */
  const [shown, setShown] = useState<string>();
  const [previews, setPreviews] = useState<Record<string, PreviewState>>({});
  const previewId = useId();
  const show = (chatId: string) => {
    if (loadPreview === undefined) return;
    setShown(chatId);
    if (previews[chatId] !== undefined && previews[chatId] !== "error") return;
    setPreviews((current) => ({ ...current, [chatId]: "loading" }));
    loadPreview(chatId).then(
      (preview) =>
        setPreviews((current) => ({ ...current, [chatId]: preview })),
      () => setPreviews((current) => ({ ...current, [chatId]: "error" })),
    );
  };
  const listed = candidates.some((chat) => chat.id === shown);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setShown(undefined);
          onClose();
        }
      }}
      title="既存のスレッドを追加"
      description={`未所属のスレッドを「${taskName}」に追加します。過去のメッセージはそのまま引き継がれます。`}
    >
      {candidates.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          未所属のスレッドはありません。
        </p>
      ) : (
        <>
          <ul
            aria-label="未所属のスレッド"
            className="flex max-h-72 flex-col gap-1 overflow-y-auto"
          >
            {candidates.map((chat) => {
              const label = chat.title === "" ? "新しいスレッド" : chat.title;
              const current = shown === chat.id;
              return (
                <li
                  key={chat.id}
                  data-previewing={current || undefined}
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-md px-2 py-1 hover:bg-accent",
                    current && loadPreview !== undefined && "bg-accent/60",
                  )}
                >
                  {loadPreview === undefined ? (
                    <span className="truncate text-sm">{label}</span>
                  ) : (
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate rounded-sm text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-describedby={current ? previewId : undefined}
                      title={label}
                      onPointerEnter={(event) => {
                        if (event.pointerType === "mouse") show(chat.id);
                      }}
                      // キーボードでフォーカスしたときだけ出す（ダイアログを開いたときの自動のフォーカスでは出さない）
                      onFocus={(event) => {
                        if (event.currentTarget.matches(":focus-visible")) {
                          show(chat.id);
                        }
                      }}
                      onClick={() => show(chat.id)}
                    >
                      {label}
                    </button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`「${label}」を追加`}
                    onClick={() => void onAdd(chat.id)}
                  >
                    追加
                  </Button>
                </li>
              );
            })}
          </ul>
          {loadPreview !== undefined && (
            <ThreadPreviewPanel
              id={previewId}
              preview={
                shown !== undefined && listed ? previews[shown] : undefined
              }
            />
          )}
        </>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          閉じる
        </Button>
      </DialogFooter>
    </Dialog>
  );
};
