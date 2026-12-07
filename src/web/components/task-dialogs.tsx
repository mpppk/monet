import { type FormEvent, useId, useRef, useState } from "react";
import type { ThreadPreview } from "../../chat/thread-preview.ts";
import type { TaskWikiMode } from "../../db/schema.ts";
import type { EnvironmentDto, TaskDto } from "../../router.ts";
import { initialTaskNameFromUrl } from "../../task/background-task-draft.ts";
import { cn } from "../lib/utils.ts";
import { DirectoryList } from "./environment-dialogs.tsx";
import { TagChips } from "./tags.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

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

/** 新しいタスクの入力（#402・#465）。 */
export type NewTaskInput = {
  name: string;
  /** 入れる環境。無ければタスクと同じ名前の環境を新しく作る。 */
  environmentId?: string | undefined;
  /** 付けるタグ（#395）。 */
  tagId?: string | undefined;
  description?: string | undefined;
  /** ゴール。 */
  goal?: string | undefined;
  links?: { url: string; label: string | null }[] | undefined;
  /** 作成の操作ごとの id。送り直しても重複して作らない。 */
  requestId?: string | undefined;
  /** URL からのバックグラウンド自動入力（#465）。 */
  urlDraft?: { url: string; lockEnvironment: boolean } | undefined;
};

/** URL からの下書き（#402）。読めなければ draft は null で、理由。 */
export type TaskDraftResult =
  | {
      draft: {
        title: string;
        description: string;
        goal: string;
        links: { url: string; label: string | null }[];
        environmentId: string | null;
      };
      reason?: undefined;
    }
  | { draft: null; reason: string };

/** 入力がまるごと 1 つの http(s) の URL か。 */
const urlOnly = (value: string): string | undefined => {
  const trimmed = value.trim();
  return /^https?:\/\/\S+$/i.test(trimmed) && URL.canParse(trimmed)
    ? trimmed
    : undefined;
};

/**
 * 新しいタスクを作るダイアログ。環境を選ぶか、タスクと同じ名前の環境を新しく作る。
 * タイトル欄に URL を入れて「作成」を押すと、元の URL を関連リンクに残して先にタスクを保存し、
 * バックグラウンドでリンク先を読んで項目を自動入力する（#402・#465）。
 */
const CreateTaskDialog = ({
  open,
  environments,
  initialEnvironmentId,
  tag,
  draftFromUrl,
  startsGoal = false,
  onClose,
  onSubmit,
}: {
  open: boolean;
  environments: EnvironmentDto[];
  /** 環境を選んだ状態で開く（環境の行から作るとき）。 */
  initialEnvironmentId?: string | undefined;
  /** 作ったタスクに付けるタグ（タグの行から作るとき。#395）。 */
  tag?: { id: string; title: string } | undefined;
  /** URL から下書きを作る（#402）。無ければ下書きを作らない。 */
  draftFromUrl?: ((url: string) => Promise<TaskDraftResult>) | undefined;
  /** ゴールがあれば、作成と同時にゴールの実行を始める設定か（#402）。 */
  startsGoal?: boolean | undefined;
  onClose: () => void;
  onSubmit: (input: Omit<NewTaskInput, "tagId">) => Promise<void>;
}) => {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [goal, setGoal] = useState("");
  const [environmentId, setEnvironmentId] = useState(NEW_ENVIRONMENT);
  /** 利用者が自分で入力・選択した項目（自動入力で上書きしない）。 */
  const touched = useRef(new Set<string>());
  const [requestId, setRequestId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const [prevOpen, setPrevOpen] = useState(open);
  const touch = (field: string) => {
    touched.current.add(field);
  };
  // 開き直すたびに初期値に戻す
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setName("");
      setDescription("");
      setGoal("");
      touched.current = new Set(
        initialEnvironmentId === undefined ? [] : ["env"],
      );
      setRequestId(crypto.randomUUID());
      setError(undefined);
      setEnvironmentId(
        initialEnvironmentId ?? environments[0]?.id ?? NEW_ENVIRONMENT,
      );
    }
  }

  // タイトル欄が URL だけなら、作成時にバックグラウンドで自動入力する（#465）
  const pendingUrl = draftFromUrl === undefined ? undefined : urlOnly(name);
  const chosen = environments.find((e) => e.id === environmentId);
  const valid = name.trim() !== "";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid || submitting) return;
    setSubmitting(true);
    setError(undefined);
    try {
      await onSubmit({
        name:
          pendingUrl === undefined
            ? name.trim()
            : initialTaskNameFromUrl(pendingUrl),
        environmentId: chosen?.id,
        description: description.trim(),
        goal: goal.trim(),
        requestId,
        ...(pendingUrl === undefined
          ? {}
          : {
              urlDraft: {
                url: pendingUrl,
                lockEnvironment: touched.current.has("env"),
              },
            }),
      });
      onClose();
    } catch (cause) {
      setError(
        `作成できませんでした: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="新しいタスク"
      help={
        draftFromUrl === undefined
          ? undefined
          : "名前の欄に URL を貼って作成すると、リンク先をバックグラウンドで読み取って項目を自動入力します。"
      }
    >
      <form className="grid gap-4" onSubmit={submit}>
        {tag !== undefined && (
          <p className="flex items-center gap-2 text-sm">
            <span className="font-medium">付けるタグ</span>
            <TagChips tags={[{ ...tag, origin: "user" }]} />
          </p>
        )}
        <input
          className="rounded-md border bg-background px-3 py-2 text-sm"
          aria-label="タスクの名前"
          placeholder="例: 認可基盤（URL を貼って作成すると自動入力します）"
          maxLength={2000}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        {pendingUrl !== undefined && (
          <p role="status" className="text-muted-foreground text-sm">
            「作成」を押すと元の URL
            を関連リンクに残してタスクを先に保存し、バックグラウンドでリンク先を読み取って項目を自動入力します。
          </p>
        )}
        <label className="grid gap-1 text-sm">
          <span className="font-medium">説明（任意）</span>
          <textarea
            className="min-h-16 resize-y rounded-md border bg-background px-3 py-2"
            aria-label="タスクの説明"
            value={description}
            onChange={(event) => {
              touch("description");
              setDescription(event.target.value);
            }}
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span className="font-medium">ゴール（任意）</span>
          <textarea
            className="min-h-16 resize-y rounded-md border bg-background px-3 py-2"
            aria-label="タスクのゴール"
            placeholder="達成したかを判定できる条件"
            maxLength={4000}
            value={goal}
            onChange={(event) => {
              touch("goal");
              setGoal(event.target.value);
            }}
          />
          {startsGoal && (
            <span className="text-muted-foreground text-xs">
              {pendingUrl !== undefined
                ? "自動入力で環境とゴールが決まったあと、Claude が作業を始めます（設定の「タスク作成時に作業を開始」）。"
                : goal.trim() !== ""
                  ? "作成すると、このゴールに向けて Claude が作業を始めます（設定の「タスク作成時に作業を開始」）。"
                  : "ゴールが空なので、作成すると推奨アクションを作り、その 1 件目で Claude が作業を始めます（設定の「タスク作成時に作業を開始」）。推奨アクションを作るまで少しかかります。"}
            </span>
          )}
        </label>
        <div className="grid gap-2 text-sm">
          <div className="flex items-center gap-1.5">
            <span className="font-medium">環境</span>
            <HelpTooltip label="タスクの環境">
              {chosen === undefined
                ? "タスクと同じ名前の環境と Wiki を作ります。ディレクトリはあとで環境の設定から追加できます。"
                : `${chosen.directories.join("、")} で Claude Code が動き、${
                    chosen.wikiName === null
                      ? "Wiki は参照しません。"
                      : `Wiki「${chosen.wikiName}」を参照します。`
                  }`}
            </HelpTooltip>
          </div>
          <select
            className="rounded-md border bg-background px-2 py-1.5"
            aria-label="タスクの環境"
            value={environmentId}
            onChange={(event) => {
              touch("env");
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
        </div>
        {error !== undefined && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            キャンセル
          </Button>
          <Button type="submit" disabled={!valid || submitting}>
            {submitting &&
            startsGoal &&
            pendingUrl === undefined &&
            goal.trim() === ""
              ? "推奨アクションを作成中…"
              : "作成"}
          </Button>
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
const TaskDirectorySettings = ({
  task,
  onSave,
  onPick,
}: {
  task: TaskDto;
  onSave: (taskId: string, directories: string[]) => Promise<void>;
  onPick: () => Promise<string | null>;
}) => {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const save = async (directories: string[]) => {
    setSaving(true);
    setError(undefined);
    try {
      await onSave(task.id, directories);
      return true;
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "ディレクトリを保存できませんでした。",
      );
      return false;
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid min-w-0 gap-2">
      <DirectoryList
        legend="このタスクの追加ディレクトリ"
        listLabel="このタスクの追加ディレクトリ"
        directories={task.additionalDirectories}
        onChange={save}
        onPick={onPick}
        note="このタスクのスレッドで、次の質問から Claude Code に渡します。"
        additionalOnly
        disabled={saving}
      />
      {error !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </div>
  );
};

export const TaskDialogs = ({
  dialog,
  onClose,
  tasks,
  environments,
  onCreate,
  draftFromUrl,
  startsGoal,
  onRename,
  onDelete,
  onSetAutoTerms,
  onSetWikiMode,
  onSetEnvironment,
  onSetAdditionalDirectories,
  onPickDirectory,
}: {
  dialog: TaskDialog | undefined;
  onClose: () => void;
  tasks: TaskDto[];
  environments: EnvironmentDto[];
  /**
   * environmentId を渡すとその環境に、無ければ同じ名前の環境を新しく作って入れる。
   * tagId を渡すと、そのタグを付けて作る（#395）。
   */
  onCreate: (input: NewTaskInput) => Promise<void>;
  /** URL からタスクの下書きを作る（#402）。 */
  draftFromUrl?: ((url: string) => Promise<TaskDraftResult>) | undefined;
  /** ゴールがあれば、作成と同時にゴールの実行を始める設定か（#402）。 */
  startsGoal?: boolean | undefined;
  onRename: (taskId: string, name: string) => Promise<void>;
  onDelete: (taskId: string) => Promise<void>;
  onSetAutoTerms: (taskId: string, enabled: boolean) => Promise<void>;
  onSetWikiMode: (taskId: string, mode: TaskWikiMode) => Promise<void>;
  /** タスクを別の環境に移す。 */
  onSetEnvironment: (taskId: string, environmentId: string) => Promise<void>;
  onSetAdditionalDirectories: (
    taskId: string,
    directories: string[],
  ) => Promise<void>;
  onPickDirectory: () => Promise<string | null>;
}) => {
  const current =
    dialog === undefined || dialog.kind === "create"
      ? undefined
      : tasks.find((p) => p.id === dialog.taskId);
  /** 保存中の自動作成の設定（保存が終わるまで表示に使う）。 */
  const [autoTerms, setAutoTerms] = useState<boolean>();
  const [pendingWiki, setPendingWiki] = useState<{
    taskId: string;
    mode: TaskWikiMode;
  }>();
  const [wikiErrorTaskId, setWikiErrorTaskId] = useState<string>();
  const currentEnvironment = environments.find(
    (environment) => environment.id === current?.environmentId,
  );
  const [moveError, setMoveError] = useState<string>();
  const activeWikiMode: TaskWikiMode =
    pendingWiki !== undefined && pendingWiki.taskId === current?.id
      ? pendingWiki.mode
      : (current?.wikiMode ?? (current?.useTaskWiki ? "task" : "environment"));

  const changeWikiMode = (mode: TaskWikiMode) => {
    if (current === undefined) return;
    setPendingWiki({ taskId: current.id, mode });
    setWikiErrorTaskId(undefined);
    void onSetWikiMode(current.id, mode)
      .catch(() => setWikiErrorTaskId(current.id))
      .finally(() => setPendingWiki(undefined));
  };

  return (
    <>
      <CreateTaskDialog
        open={dialog?.kind === "create"}
        environments={environments}
        initialEnvironmentId={
          dialog?.kind === "create" ? dialog.environmentId : undefined
        }
        tag={dialog?.kind === "create" ? dialog.tag : undefined}
        draftFromUrl={draftFromUrl}
        startsGoal={startsGoal}
        onClose={onClose}
        onSubmit={(input) =>
          onCreate({
            ...input,
            tagId: dialog?.kind === "create" ? dialog.tag?.id : undefined,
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
        <fieldset className="grid gap-2">
          <legend className="font-medium text-sm">利用する Wiki</legend>
          {(
            [
              {
                value: "environment",
                label: "環境の Wiki",
                description:
                  currentEnvironment?.wikiName === null
                    ? "この環境には Wiki が設定されていません。"
                    : currentEnvironment?.wikiName !== undefined
                      ? `環境で共有する Wiki「${currentEnvironment.wikiName}」を利用します。`
                      : "所属する環境で共有する Wiki を利用します。",
              },
              {
                value: "task",
                label: "タスク限定 Wiki",
                description:
                  "このタスク専用の Wiki のみを利用します。別の環境に移しても使い続けます。",
              },
              {
                value: "both",
                label: "両方",
                description:
                  "環境の Wiki とタスク限定 Wiki を併用します。AI がノートを作るときは内容に応じて作成先を選びます。",
              },
            ] as const
          ).map((option) => (
            <div
              key={option.value}
              className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent/40"
            >
              <label className="flex cursor-pointer items-center gap-2.5">
                <input
                  type="radio"
                  name="task-wiki-mode"
                  aria-label={option.label}
                  className="mt-1 size-4"
                  value={option.value}
                  checked={activeWikiMode === option.value}
                  disabled={pendingWiki !== undefined || current === undefined}
                  onChange={() => changeWikiMode(option.value)}
                />
                <span className="font-medium">{option.label}</span>
              </label>
              <HelpTooltip label={option.label}>
                {option.description}
              </HelpTooltip>
            </div>
          ))}
        </fieldset>
        {wikiErrorTaskId !== undefined && wikiErrorTaskId === current?.id && (
          <p role="alert" className="text-destructive text-sm">
            Wiki の設定を保存できませんでした。
          </p>
        )}
        <div className="flex items-center gap-1.5">
          <label className="flex items-center gap-3">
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
            <span className="font-medium text-sm">
              回答から用語ノートを自動で作る
            </span>
          </label>
          <HelpTooltip label="用語ノートの自動作成">
            このタスクのスレッドで回答が終わるたびに、Claude（haiku）を追加で 1
            回呼び出して重要な用語を取り出し、Wiki
            に用語ノートを作ります。その分、サブスクリプションの利用枠（API
            キーの場合は料金）を少し消費します。既存のノートは書き換えません。
          </HelpTooltip>
        </div>
        <div className="grid gap-2 text-sm">
          <div className="flex items-center gap-1.5">
            <span className="font-medium">環境</span>
            {currentEnvironment !== undefined && (
              <HelpTooltip label="タスクの環境">
                {activeWikiMode === "task"
                  ? "別の環境に移しても、タスク限定 Wiki を使い続けます。"
                  : activeWikiMode === "both"
                    ? currentEnvironment.wikiName === null
                      ? "この環境は Wiki を使っていないため、現在はタスク限定 Wiki を利用します。Wiki のある環境に移すと、環境の Wiki も併用できます。"
                      : `環境の Wiki「${currentEnvironment.wikiName}」とタスク限定 Wiki を併用します。別の環境に移すと、環境の Wiki は移った環境のものに切り替わります。`
                    : currentEnvironment.wikiName === null
                      ? "この環境は Wiki を使っていません。"
                      : `Wiki「${currentEnvironment.wikiName}」を参照します。別の環境に移すと、移った環境の Wiki を使います。`}
                作ったスレッドの作業ディレクトリはそのままです。
              </HelpTooltip>
            )}
          </div>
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
          {moveError !== undefined && (
            <span role="alert" className="text-destructive text-xs">
              {moveError}
            </span>
          )}
        </div>
        {current !== undefined && (
          <TaskDirectorySettings
            key={current.id}
            task={current}
            onSave={onSetAdditionalDirectories}
            onPick={onPickDirectory}
          />
        )}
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
      help={`未所属のスレッドを「${taskName}」に追加します。過去のメッセージはそのまま引き継がれます。`}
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
