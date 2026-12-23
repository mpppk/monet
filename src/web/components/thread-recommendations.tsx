import {
  Check,
  ChevronDown,
  CircleAlert,
  CirclePause,
  GitBranch,
  Loader2,
  MessageCircleQuestion,
  MessageSquareText,
  MonitorUp,
  MoveRight,
  Play,
  RotateCcw,
  Sparkles,
  TextCursorInput,
} from "lucide-react";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { normalizeInlineMarkdown } from "../../chat/clarification-questions.ts";
import type { SideRecommendationStatus } from "../../chat/side-recommendation-run.ts";
import type { RecommendedAction } from "../../db/schema.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { hasShortcutModifier, MODIFIER_LABEL } from "../lib/shortcut.ts";
import { type Question, QuestionForm } from "./question-card.tsx";
import {
  RecommendationFeedbackContext,
  RecommendationFeedbackDialog,
} from "./recommendation-feedback-dialog.tsx";
import { RecommendedActionTitle } from "./recommended-action-title.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { DropdownMenu } from "./ui/dropdown-menu.tsx";

/** 作り直している間に取り直す間隔。 */
const POLL_MS = 2_000;

const sideRunDisplay = {
  running: ["実行中", Loader2],
  awaiting_approval: ["承認待ち", CirclePause],
  succeeded: ["完了", Check],
  failed: ["失敗", CircleAlert],
  interrupted: ["中断", CirclePause],
} as const satisfies Record<
  SideRecommendationStatus,
  readonly [string, typeof Check]
>;

type SideRun = {
  actionId: string;
  chatId: string;
  status: SideRecommendationStatus;
};

/**
 * スレッドの画面に出す「推奨アクション」（#457）。開いている会話のやりとりとタスク情報から
 * AI が提案した、この会話の続きとして次に依頼するとよい作業を並べ、「実行」でそのまま送る。
 * 回答の生成中や、候補が無いときは見出しを含めて何も出さない。ただし、回答が終わったあと
 * 候補を生成している間は、候補が無くても見出しと「生成中…」を出す（#496）。
 */
export const ThreadRecommendedActions = ({
  api,
  chatId,
  taskId,
  enabled,
  basis,
  clarificationAnswerId,
  onRetitle,
  onClarify,
  onRun,
  onOpenSideRun,
  onInsert,
  sideRunBlocker,
  onOpenFeedbackList,
}: {
  api: ApiClient;
  chatId: string;
  /** この会話が属するタスクの id（フィードバックにひも付ける。#611）。 */
  taskId?: string | null;
  /** 回答が終わり、推奨アクションを出せる会話のときだけ true。 */
  enabled: boolean;
  /** 会話のやりとりやタスク情報が変わったら変わる値。変わったら取り直す（作り直しはサーバが決める）。 */
  basis: string;
  /**
   * 「実行」「移動」「開く」を押したとき。依頼の候補はこの会話の続きとして送るか、分岐した会話を
   * サイドチャットで開いて送る。移動の候補は target によらずスレッドを移す。Claude Desktop で開く候補（#742）は
   * target によらず表示中の会話を Claude Desktop で開く。
   */
  onRun: (
    action: RecommendedAction,
    target: "main" | "side",
    retryFrom?: string,
  ) => Promise<string | undefined>;
  onOpenSideRun?: ((id: string) => void) | undefined;
  onInsert: (prompt: string) => void;
  /** サイドチャットで実行できない理由。 */
  sideRunBlocker?: string | undefined;
  clarificationAnswerId: string | undefined;
  onRetitle?: (() => Promise<void>) | undefined;
  onClarify: (text: string, answerId: string) => Promise<void>;
  /** このスレッドのフィードバック一覧を開く（#611）。 */
  onOpenFeedbackList?: () => void;
}) => {
  const [fetchedActions, setActions] = useState<RecommendedAction[]>([]);
  const moveCandidates =
    taskId === null
      ? fetchedActions.filter((action) => action.moveToTaskId !== undefined)
      : [];
  const regularActions = fetchedActions.filter(
    (action) => action.moveToTaskId === undefined,
  );
  const actions = [...moveCandidates.slice(0, 1), ...regularActions];
  const [modelError, setModelError] = useState<string>();
  const [generating, setGenerating] = useState(false);
  /** 実行中の候補（二重に送らない）。 */
  const [running, setRunning] = useState<string>();
  const runningRef = useRef<string | undefined>(undefined);
  const sideRunEpoch = useRef(0);
  const [runningToSide, setRunningToSide] = useState(false);
  const [sideRuns, setSideRuns] = useState<SideRun[]>([]);
  const sideActionIds = JSON.stringify(
    fetchedActions
      .filter(
        (action) => action.moveToTaskId === undefined && !action.openInDesktop,
      )
      .slice(0, 32)
      .map((action) => action.id),
  );
  useEffect(() => {
    const actionIds = JSON.parse(sideActionIds) as string[];
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!enabled || actionIds.length === 0) return;
    const load = async () => {
      const epoch = sideRunEpoch.current;
      try {
        const runs = await api.chats.sideRecommendationRuns({
          id: chatId,
          actionIds,
        });
        if (
          active &&
          epoch === sideRunEpoch.current &&
          runningRef.current === undefined
        )
          setSideRuns(runs);
      } catch {
        // 一時的な取得失敗で実行状態を消さない。
      } finally {
        if (active) timer = setTimeout(() => void load(), POLL_MS);
      }
    };
    void load();
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, chatId, enabled, sideActionIds]);
  const [retitling, setRetitling] = useState(false);
  const [error, setError] = useState<string>();
  /** フィードバックを入力している候補（#611）。 */
  const [feedbackAction, setFeedbackAction] = useState<RecommendedAction>();
  /** フィードバックの保存完了メッセージ（#611）。 */
  const [feedbackSaved, setFeedbackSaved] = useState<string>();
  /** このスレッドに保存されているフィードバック件数。 */
  const [feedbackCount, setFeedbackCount] = useState(0);
  const headingId = useId();
  const [clarification, setClarification] = useState<{
    answerId: string;
    questions: Question[];
  }>();
  const [opened, setOpened] = useState<typeof clarification>();
  const [submittedAnswerId, setSubmittedAnswerId] = useState<string>();
  const current =
    clarification !== undefined &&
    clarification.answerId === clarificationAnswerId &&
    clarification.questions.length > 0 &&
    clarificationAnswerId !== submittedAnswerId
      ? clarification
      : undefined;

  // 回答中に推奨アクションが届いても、入力を始めた質問は残す。
  const editing = opened !== undefined && opened.answerId === current?.answerId;
  const matched = new Set<string>();
  const questions = current?.questions.filter(({ question }) => {
    if (!enabled) return true;
    const text = normalizeInlineMarkdown(question);
    const action = actions.find(
      (candidate) =>
        candidate.clarification &&
        normalizeInlineMarkdown(candidate.clarification) === text,
    );
    if (!action) return true;
    matched.add(action.id);
    return false;
  });
  const pendingClarification = editing
    ? opened
    : current && questions?.length
      ? { ...current, questions }
      : undefined;

  useEffect(() => {
    if (clarificationAnswerId === undefined) return;
    let cancelled = false;
    void api.chats
      .clarificationQuestions({ id: chatId, answerId: clarificationAnswerId })
      .then((questions) => {
        if (!cancelled) {
          setClarification({ answerId: clarificationAnswerId, questions });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [api, chatId, clarificationAnswerId]);

  const openFeedbackListFromContext = useContext(RecommendationFeedbackContext);
  const openFeedbackList =
    onOpenFeedbackList ??
    (openFeedbackListFromContext === undefined
      ? undefined
      : () => openFeedbackListFromContext({ kind: "chat", chatId }));

  // biome-ignore lint/correctness/useExhaustiveDependencies: basis が変わったら取り直す
  useEffect(() => {
    if (!enabled) {
      setGenerating(false);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const result = await api.chats.recommendations({ id: chatId });
        if (cancelled) return;
        setActions(result.actions);
        setGenerating(result.generating);
        setModelError(result.modelError);
        if (result.generating) timer = setTimeout(() => void load(), POLL_MS);
      } catch {
        // 取れなくても会話はふだんどおり使えるので、候補を出さないだけにする
        if (!cancelled) setGenerating(false);
      }
    };
    const reload = () => {
      if (timer !== undefined) clearTimeout(timer);
      void load();
    };
    window.addEventListener("monet-recommendation-model", reload);
    void load();

    return () => {
      window.removeEventListener("monet-recommendation-model", reload);
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, chatId, enabled, basis]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void api.recommendationFeedback
      .list({ chatId })
      .then((list) => {
        if (!cancelled) setFeedbackCount(list.length);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [api, chatId, enabled]);

  if (
    pendingClarification === undefined &&
    (!enabled ||
      (!modelError &&
        onRetitle === undefined &&
        actions.length === 0 &&
        !generating &&
        feedbackCount === 0))
  ) {
    return null;
  }

  const run = async (
    action: RecommendedAction,
    target: "main" | "side",
    retryFrom?: string,
  ) => {
    if (runningRef.current !== undefined) return;
    if (target === "side" && sideRunBlocker !== undefined) {
      setError(sideRunBlocker);
      return;
    }
    runningRef.current = action.id;
    sideRunEpoch.current++;
    setRunning(action.id);
    setRunningToSide(target === "side");
    setError(undefined);
    try {
      const destination = await onRun(action, target, retryFrom);
      if (target === "side" && destination !== undefined) {
        setSideRuns((current) => [
          ...current.filter((run) => run.actionId !== action.id),
          { actionId: action.id, chatId: destination, status: "running" },
        ]);
      }
    } catch (failure) {
      setError(
        `実行できませんでした: ${
          failure instanceof Error ? failure.message : String(failure)
        }`,
      );
    } finally {
      sideRunEpoch.current++;
      runningRef.current = undefined;
      setRunning(undefined);
      setRunningToSide(false);
    }
  };

  const runningAction =
    running === undefined
      ? undefined
      : fetchedActions.find((action) => action.id === running);

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h2
          id={headingId}
          className="flex items-center gap-1.5 font-medium text-muted-foreground text-xs"
        >
          <Sparkles className="size-3.5" aria-hidden />
          推奨アクション
          {enabled && generating && actions.length > 0 && (
            <span className="flex items-center gap-1 font-normal">
              <Loader2 className="size-3 animate-spin" aria-hidden />
              更新中…
            </span>
          )}
        </h2>
        {enabled && openFeedbackList !== undefined && feedbackCount > 0 && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 gap-1 px-2 text-muted-foreground text-xs"
            onClick={openFeedbackList}
          >
            <MessageSquareText className="size-3" aria-hidden />
            フィードバック一覧（{feedbackCount}）
          </Button>
        )}
      </div>
      {pendingClarification !== undefined && (
        <div className="flex items-center justify-between gap-2 rounded-md border bg-background px-3 py-1.5 text-sm">
          <span className="flex items-center gap-2">
            <MessageCircleQuestion
              className="size-4 shrink-0 text-sky-600"
              aria-hidden
            />
            AIからの確認事項（{pendingClarification.questions.length}件）
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => setOpened(pendingClarification)}
          >
            確認事項に回答する
          </Button>
        </div>
      )}
      {pendingClarification !== undefined && (
        <Dialog
          open={editing}
          onOpenChange={(open) => {
            if (!open) setOpened(undefined);
          }}
          title="AIからの確認事項"
          description="すべての回答をまとめて、この会話に1件のメッセージとして送信します。"
        >
          <QuestionForm
            key={pendingClarification.answerId}
            questions={pendingClarification.questions}
            clarification
            dismissLabel="閉じる"
            onDismiss={async () => setOpened(undefined)}
            onAnswer={async (answers) => {
              const message = pendingClarification.questions
                .map(
                  ({ question }, index) =>
                    `${index + 1}. ${question}
   回答：${answers[question]}`,
                )
                .join("\n\n");
              await onClarify(message, pendingClarification.answerId);
              setSubmittedAnswerId(pendingClarification.answerId);
              setOpened(undefined);
            }}
          />
        </Dialog>
      )}
      {enabled && (onRetitle !== undefined || actions.length > 0) && (
        <ul className="flex flex-col gap-1.5">
          {onRetitle !== undefined && (
            <li className="flex items-center gap-2 rounded-md border bg-background px-3 py-1.5">
              <span className="min-w-0 flex-1 text-sm">
                スレッドのタイトルをAIで更新
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                aria-label="スレッドのタイトルをAIで更新"
                disabled={retitling}
                onClick={async () => {
                  setRetitling(true);
                  setError(undefined);
                  try {
                    await onRetitle();
                  } catch {
                    setError("スレッドのタイトルを生成できませんでした。");
                  } finally {
                    setRetitling(false);
                  }
                }}
              >
                {retitling ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                ) : (
                  <Sparkles className="size-4" aria-hidden />
                )}
                {retitling ? "生成中…" : "更新"}
              </Button>
            </li>
          )}
          {actions.map((action) => {
            const kind =
              action.moveToTaskId !== undefined
                ? "move"
                : action.openInDesktop === true
                  ? "desktop"
                  : "prompt";
            const sideRun =
              kind === "prompt" && onOpenSideRun !== undefined
                ? sideRuns.find((run) => run.actionId === action.id)
                : undefined;
            const startingSide = runningToSide && running === action.id;
            const [runLabel, RunIcon] =
              startingSide || sideRun === undefined
                ? (["起動中", Loader2] as const)
                : sideRunDisplay[sideRun.status];
            const canRetry =
              sideRun !== undefined &&
              (sideRun.status === "failed" ||
                sideRun.status === "interrupted") &&
              !startingSide;
            return (
              <li
                key={action.id}
                className="flex items-center gap-2 rounded-md border bg-background px-3 py-1.5"
              >
                {matched.has(action.id) && (
                  <MessageCircleQuestion
                    className="size-4 shrink-0 text-sky-600"
                    role="img"
                    aria-label="AIからの確認事項"
                  />
                )}
                <RecommendedActionTitle action={action} />
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="size-8 shrink-0 text-muted-foreground"
                  aria-label={`「${action.title}」にフィードバックを送る`}
                  title="フィードバックを送る"
                  onClick={() => {
                    setFeedbackSaved(undefined);
                    setFeedbackAction(action);
                  }}
                >
                  <MessageSquareText className="size-4" aria-hidden />
                </Button>
                {sideRun !== undefined || startingSide ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    aria-label={`「${action.title}」: ${runLabel}`}
                    title={
                      sideRun === undefined
                        ? runLabel
                        : `${runLabel}：サイドチャットを開く`
                    }
                    disabled={
                      startingSide ||
                      sideRun === undefined ||
                      onOpenSideRun === undefined
                    }
                    onClick={() => {
                      if (sideRun !== undefined)
                        onOpenSideRun?.(sideRun.chatId);
                    }}
                  >
                    <RunIcon
                      className={
                        startingSide || sideRun?.status === "running"
                          ? "size-4 motion-safe:animate-spin"
                          : "size-4"
                      }
                      aria-hidden
                    />
                    {runLabel}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    aria-label={
                      kind === "move"
                        ? `${action.title}（スレッド全体）`
                        : `「${action.title}」を実行`
                    }
                    title={
                      kind === "prompt" && onOpenSideRun !== undefined
                        ? `${MODIFIER_LABEL}クリックでサイドチャットで実行`
                        : kind === "desktop"
                          ? "表示中の会話を、同じ PC の Claude Desktop（Code タブ）で開きます"
                          : undefined
                    }
                    disabled={running !== undefined}
                    onClick={(event) =>
                      void run(
                        action,
                        kind === "prompt" &&
                          onOpenSideRun !== undefined &&
                          hasShortcutModifier(event)
                          ? "side"
                          : "main",
                      )
                    }
                  >
                    {running !== undefined &&
                    (running === action.id ||
                      (kind === "move" &&
                        runningAction?.moveToTaskId !== undefined)) ? (
                      <Loader2 className="size-4 animate-spin" aria-hidden />
                    ) : kind === "move" ? (
                      <MoveRight className="size-4" aria-hidden />
                    ) : kind === "desktop" ? (
                      <MonitorUp className="size-4" aria-hidden />
                    ) : (
                      <Play className="size-4" aria-hidden />
                    )}
                    {kind === "move"
                      ? "移動"
                      : kind === "desktop"
                        ? "開く"
                        : "実行"}
                  </Button>
                )}
                {canRetry && sideRun !== undefined && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    aria-label={`「${action.title}」を再実行`}
                    title={sideRunBlocker ?? "サイドチャットで再実行"}
                    disabled={
                      running !== undefined || sideRunBlocker !== undefined
                    }
                    onClick={() => void run(action, "side", sideRun.chatId)}
                  >
                    <RotateCcw className="size-4" aria-hidden />
                    再実行
                  </Button>
                )}
                {kind === "move" && moveCandidates.length > 1 && (
                  <DropdownMenu
                    label="移動先を選ぶ"
                    icon={<ChevronDown className="size-4" />}
                    triggerClassName="-ml-1 size-8 shrink-0"
                    placement="above"
                    disabled={running !== undefined}
                    items={moveCandidates.map((candidate) => ({
                      label: candidate.title,
                      icon: <MoveRight />,
                      onSelect: () => void run(candidate, "main"),
                    }))}
                  />
                )}
                {kind === "prompt" &&
                  sideRun === undefined &&
                  !startingSide && (
                    <DropdownMenu
                      label={`「${action.title}」の実行方法`}
                      icon={<ChevronDown className="size-4" />}
                      triggerClassName="-ml-1 size-8 shrink-0"
                      placement="above"
                      disabled={running !== undefined}
                      items={[
                        {
                          label: "実行",
                          icon: <Play />,
                          onSelect: () => void run(action, "main"),
                        },
                        ...(onOpenSideRun === undefined
                          ? []
                          : [
                              {
                                label: "サイドチャットで実行",
                                icon: <GitBranch />,
                                disabled: sideRunBlocker !== undefined,
                                title: sideRunBlocker,
                                onSelect: () => void run(action, "side"),
                              },
                            ]),
                        {
                          label: "入力欄に入れる",
                          icon: <TextCursorInput />,
                          onSelect: () => onInsert(action.prompt),
                        },
                      ]}
                    />
                  )}
              </li>
            );
          })}
        </ul>
      )}
      {enabled &&
        actions.length === 0 &&
        (generating ? (
          <p
            role="status"
            className="flex items-center gap-1.5 text-muted-foreground text-sm"
          >
            <Loader2 className="size-4 animate-spin" aria-hidden />
            生成中…
          </p>
        ) : pendingClarification === undefined && onRetitle === undefined ? (
          <p className="text-muted-foreground text-xs">
            現在の推奨アクションはありません。
          </p>
        ) : null)}
      {feedbackSaved !== undefined && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-md border bg-background px-3 py-1.5 text-sm"
        >
          <span>{feedbackSaved}</span>
          {openFeedbackList !== undefined && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={openFeedbackList}
            >
              振り返る
            </Button>
          )}
        </div>
      )}
      {modelError && (
        <p role="alert" className="text-destructive text-sm">
          {modelError}
        </p>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <RecommendationFeedbackDialog
        api={api}
        target={
          feedbackAction === undefined
            ? undefined
            : { kind: "chat", chatId, taskId, action: feedbackAction }
        }
        onClose={() => setFeedbackAction(undefined)}
        onSubmitted={(entry) => {
          setFeedbackCount((count) => count + 1);
          setFeedbackSaved(
            `「${entry.actionTitle}」のフィードバックを保存しました。`,
          );
        }}
      />
    </section>
  );
};
