import { type FormEvent, useId, useState } from "react";
import type { ThreadPreview } from "../../chat/thread-preview.ts";
import type { EnvironmentDto, TaskDto } from "../../router.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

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

/** 新しいタスクを作るダイアログ。環境を選ぶか、タスクと同じ名前の環境を新しく作る。 */
const CreateTaskDialog = ({
  open,
  environments,
  initialEnvironmentId,
  onClose,
  onSubmit,
}: {
  open: boolean;
  environments: EnvironmentDto[];
  /** 環境を選んだ状態で開く（環境の行から作るとき）。 */
  initialEnvironmentId?: string | undefined;
  onClose: () => void;
  onSubmit: (name: string, environmentId: string | undefined) => Promise<void>;
}) => {
  const [name, setName] = useState("");
  const [environmentId, setEnvironmentId] = useState(NEW_ENVIRONMENT);
  const [prevOpen, setPrevOpen] = useState(open);
  // 開き直すたびに初期値に戻す
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setName("");
      setEnvironmentId(
        initialEnvironmentId ?? environments[0]?.id ?? NEW_ENVIRONMENT,
      );
    }
  }
  const chosen = environments.find((e) => e.id === environmentId);
  const valid = name.trim() !== "";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    await onSubmit(name.trim(), chosen?.id);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="新しいタスク"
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
        <label className="grid gap-2 text-sm">
          <span className="font-medium">環境</span>
          <select
            className="rounded-md border bg-background px-2 py-1.5"
            aria-label="タスクの環境"
            value={environmentId}
            onChange={(event) => setEnvironmentId(event.target.value)}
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
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            キャンセル
          </Button>
          <Button type="submit" disabled={!valid}>
            作成
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
};

/** タスクの操作で開くダイアログ。 */
export type TaskDialog =
  | { kind: "create"; environmentId?: string }
  | { kind: "rename" | "delete" | "settings"; taskId: string };

/** タスクの作成・名前変更・設定・削除のダイアログ（サイドバーの行の操作から開く）。 */
export const TaskDialogs = ({
  dialog,
  onClose,
  tasks,
  environments,
  onCreate,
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
  /** environmentId を渡すとその環境に、無ければ同じ名前の環境を新しく作って入れる。 */
  onCreate: (name: string, environmentId?: string) => Promise<void>;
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
        onClose={onClose}
        onSubmit={(name, environmentId) => onCreate(name, environmentId)}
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

/**
 * 候補のスレッドの会話のプレビュー（#383）。省略前のスレッド名、URL 以外の本文がある最初の質問、
 * 最近の回答（保存済みの要約、無ければ抜粋）を出す。
 */
const ThreadPreviewPanel = ({
  id,
  preview,
}: {
  id: string;
  preview: ThreadPreviewDto | "loading" | "error";
}) => (
  <section
    id={id}
    aria-label="会話のプレビュー"
    className="mx-2 mb-1 flex flex-col gap-1 rounded-md border bg-muted/40 px-3 py-2 text-xs"
  >
    {preview === "loading" ? (
      <p className="text-muted-foreground">読み込み中…</p>
    ) : preview === "error" ? (
      <p className="text-destructive">プレビューを読み込めませんでした。</p>
    ) : (
      <>
        <p className="break-all font-medium text-sm">
          {preview.title === "" ? "新しいスレッド" : preview.title}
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
 * 未所属のスレッドを選んで、タスクに追加するダイアログ。スレッド名にマウスを乗せる・フォーカスする・
 * タップすると、会話のプレビューを出す（#383）。追加は「追加」ボタンで行う。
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
  /** プレビューを出しているスレッド。pinned はタップ（クリック）で開いたもの。 */
  const [shown, setShown] = useState<{ id: string; pinned: boolean }>();
  const [previews, setPreviews] = useState<
    Record<string, ThreadPreviewDto | "loading" | "error">
  >({});
  const baseId = useId();
  const show = (chatId: string, pinned: boolean) => {
    if (loadPreview === undefined) return;
    setShown({ id: chatId, pinned });
    if (previews[chatId] !== undefined && previews[chatId] !== "error") return;
    setPreviews((current) => ({ ...current, [chatId]: "loading" }));
    loadPreview(chatId).then(
      (preview) =>
        setPreviews((current) => ({ ...current, [chatId]: preview })),
      () => setPreviews((current) => ({ ...current, [chatId]: "error" })),
    );
  };
  const hide = (chatId: string) =>
    setShown((current) =>
      current?.id === chatId && !current.pinned ? undefined : current,
    );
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
      description={`未所属のスレッドを「${taskName}」に追加します。過去のメッセージはそのまま引き継がれます。${loadPreview === undefined ? "" : "スレッド名にマウスを乗せる・フォーカスする・タップすると、会話の内容を確かめられます。"}`}
    >
      {candidates.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          未所属のスレッドはありません。
        </p>
      ) : (
        <ul
          aria-label="未所属のスレッド"
          className="flex max-h-80 flex-col gap-1 overflow-y-auto"
        >
          {candidates.map((chat) => {
            const label = chat.title === "" ? "新しいスレッド" : chat.title;
            const previewId = `${baseId}-${chat.id}`;
            const preview = previews[chat.id];
            const expanded = shown?.id === chat.id && preview !== undefined;
            return (
              <li
                key={chat.id}
                className="flex flex-col"
                onPointerLeave={() => hide(chat.id)}
              >
                <div className="flex items-center justify-between gap-2 rounded-md px-2 py-1 hover:bg-accent">
                  {loadPreview === undefined ? (
                    <span className="truncate text-sm">{label}</span>
                  ) : (
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate rounded-sm text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-expanded={expanded}
                      aria-controls={expanded ? previewId : undefined}
                      title={label}
                      onPointerEnter={(event) => {
                        if (event.pointerType === "mouse") show(chat.id, false);
                      }}
                      // キーボードでフォーカスしたときだけ出す（ダイアログを開いたときの自動のフォーカスでは出さない）
                      onFocus={(event) => {
                        if (event.currentTarget.matches(":focus-visible")) {
                          show(chat.id, false);
                        }
                      }}
                      onBlur={() => hide(chat.id)}
                      onClick={() =>
                        shown?.id === chat.id && shown.pinned
                          ? setShown(undefined)
                          : show(chat.id, true)
                      }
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
                </div>
                {expanded && (
                  <ThreadPreviewPanel id={previewId} preview={preview} />
                )}
              </li>
            );
          })}
        </ul>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          閉じる
        </Button>
      </DialogFooter>
    </Dialog>
  );
};
