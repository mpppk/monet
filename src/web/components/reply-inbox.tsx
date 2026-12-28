import {
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  MessageCircleQuestion,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  type ClarificationQuestion,
  normalizeInlineMarkdown,
} from "../../chat/clarification-questions.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { useColumnDocument } from "./column-window.tsx";
import { answerOf } from "./question-card.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";

type Rows = Awaited<ReturnType<ApiClient["replies"]["list"]>>;

/** 「その他」の選択肢の値（選択肢のラベルと重ならない）。 */
const OTHER = "\u0000other";

type DialogItem = {
  number: number;
  chatId: string;
  title: string;
  messageId: string;
  question: ClarificationQuestion;
  until: number;
};

const itemKey = (item: Pick<DialogItem, "chatId" | "messageId" | "number">) =>
  `${item.chatId}:${item.messageId}:${item.number}`;

// 前回の取得が終わってから次を予約し、画面を離れた後に返った結果は捨てる。
function useRefresh<T>(load: () => Promise<T>, initial: T) {
  const [value, setValue] = useState(initial);
  const [version, setVersion] = useState(0);
  const [failed, setFailed] = useState(false);
  const owner = useColumnDocument() ?? document;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 操作の直後にも再取得する
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      try {
        const next = await load();
        if (!closed) {
          setValue(next);
          setFailed(false);
        }
      } catch {
        if (!closed) setFailed(true);
      }
      if (!closed) timer = setTimeout(run, 3000);
    };
    void run();
    const refresh = () => setVersion((v) => v + 1);
    owner.defaultView?.addEventListener("focus", refresh);
    return () => {
      closed = true;
      clearTimeout(timer);
      owner.defaultView?.removeEventListener("focus", refresh);
    };
  }, [load, version, owner]);
  return {
    value,
    failed,
    refresh: useCallback(() => setVersion((v) => v + 1), []),
  };
}

export function useReplyCounts(api: ApiClient) {
  const { value } = useRefresh(
    useCallback(() => api.replies.counts(), [api]),
    [],
  );
  useEffect(() => {
    for (const { env, expired } of value)
      for (const until of expired) {
        const key = `monet.replyWake:${env}`;
        if (Number(localStorage.getItem(key)) >= until) continue;
        localStorage.setItem(key, String(until));
        if (
          typeof Notification !== "undefined" &&
          Notification.permission === "granted"
        )
          new Notification("monet: 返事待ちのスヌーズが終了しました", {
            tag: key,
          });
      }
  }, [value]);
  return new Map(value.map((row) => [row.env, row.count]));
}

export function ReplyInbox({
  api,
  id,
  header,
  open,
  status,
  clarificationAnswerId,
  excludedClarifications = [],
  onQuestionsChange,
  onAnswered,
}: {
  api: ApiClient;
  id: string;
  header: HTMLElement | null | undefined;
  open: ((id: string) => void) | undefined;
  status: string;
  /** 最新の回答から確認事項を取り出す対象 ID。 */
  clarificationAnswerId?: string | undefined;
  /** 推奨アクションと重なる確認事項の文言（#838）。 */
  excludedClarifications?: readonly string[];
  /** 現在残っている確認事項の質問文一覧（#838 の推奨アクション側のマーク用）。 */
  onQuestionsChange?: (questions: string[]) => void;
  /** 回答送信に成功したときのコールバック。 */
  onAnswered?: (sent: { chatId: string; queuedId: string }[]) => void;
}) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: 承認待ちや最新回答の変化時にも再取得する
  const load = useCallback(
    () => api.replies.list({ id }),
    [api, id, status, clarificationAnswerId],
  );
  const { value: rows, refresh, failed } = useRefresh<Rows>(load, []);
  const owner = useColumnDocument() ?? document;
  const formId = useId();

  // 通常チャットでは、回答終了時に確認事項抽出を呼び出して返事待ちへ登録する。
  useEffect(() => {
    if (clarificationAnswerId === undefined) return;
    let cancelled = false;
    void api.chats
      .clarificationQuestions({ id, answerId: clarificationAnswerId })
      .then(() => {
        if (!cancelled) refresh();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, id, clarificationAnswerId, refresh]);

  const approvalRows = useMemo(
    () => rows.filter((row) => row.approvalId !== undefined),
    [rows],
  );
  const clarificationItems = useMemo<DialogItem[]>(
    () =>
      rows.flatMap((row) => {
        if (row.approvalId !== undefined) return [];
        const question = row.questions[0];
        if (!question) return [];
        return [
          {
            number: row.number,
            chatId: row.chatId,
            title: row.title,
            messageId: row.messageId,
            question,
            until: row.until,
          },
        ];
      }),
    [rows],
  );

  const allQuestionsKey = useMemo(
    () =>
      JSON.stringify(clarificationItems.map((item) => item.question.question)),
    [clarificationItems],
  );
  const onQuestionsChangeRef = useRef(onQuestionsChange);
  onQuestionsChangeRef.current = onQuestionsChange;
  useEffect(() => {
    onQuestionsChangeRef.current?.(JSON.parse(allQuestionsKey) as string[]);
  }, [allQuestionsKey]);

  const excludedSet = useMemo(
    () => new Set(excludedClarifications.map(normalizeInlineMarkdown)),
    [excludedClarifications],
  );
  const visibleClarifications = useMemo(
    () =>
      clarificationItems.filter(
        (item) =>
          !excludedSet.has(normalizeInlineMarkdown(item.question.question)),
      ),
    [clarificationItems, excludedSet],
  );

  // ダイアログの状態（回答中に一覧が更新されても入力中の質問は残す）
  const [dialogItems, setDialogItems] = useState<DialogItem[] | null>(null);
  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [others, setOthers] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const sendingRef = useRef(false);

  const openDialog = () => {
    if (visibleClarifications.length === 0) return;
    setDialogItems(visibleClarifications);
    setIndex(0);
    setSelected({});
    setOthers({});
    setDialogError("");
    setSending(false);
    setActionBusy(false);
  };

  const closeDialog = () => {
    if (sending || actionBusy) return;
    setDialogItems(null);
    setDialogError("");
  };

  const openSource = (target: {
    chatId: string;
    messageId: string;
    approvalId?: string;
  }) => {
    if (target.chatId !== id) {
      open?.(target.chatId);
      return;
    }
    const el = target.approvalId
      ? owner.querySelector(
          `[data-reply-id="${CSS.escape(target.approvalId)}"]`,
        )
      : owner.querySelector(
          `[data-message-id="${CSS.escape(target.messageId)}"]`,
        );
    el?.scrollIntoView({ block: "center" });
  };

  const answerFor = (item: DialogItem) => {
    const key = itemKey(item);
    return answerOf(
      item.question.options.length === 0 ? [OTHER] : (selected[key] ?? []),
      others[key] ?? "",
    );
  };

  const removeFromDialog = (keysToRemove: Set<string>) => {
    setSelected((current) => {
      const next = { ...current };
      for (const key of keysToRemove) delete next[key];
      return next;
    });
    setOthers((current) => {
      const next = { ...current };
      for (const key of keysToRemove) delete next[key];
      return next;
    });
    setDialogItems((current) => {
      if (!current) return null;
      const remaining = current.filter(
        (item) => !keysToRemove.has(itemKey(item)),
      );
      if (remaining.length === 0) return null;
      setIndex((i) => Math.min(i, remaining.length - 1));
      return remaining;
    });
  };

  const activeItems = dialogItems ?? [];
  const safeIndex = Math.min(index, Math.max(0, activeItems.length - 1));
  const current = activeItems[safeIndex];
  const answeredEntries = activeItems.flatMap((item) => {
    const answer = answerFor(item);
    return answer === undefined ? [] : [{ item, answer }];
  });
  const targetChatCount = new Set(answeredEntries.map((e) => e.item.chatId))
    .size;
  const unansweredCount = activeItems.length - answeredEntries.length;

  const toggleOption = (item: DialogItem, value: string, checked: boolean) => {
    const key = itemKey(item);
    setSelected((currentSelected) => {
      const now = currentSelected[key] ?? [];
      return {
        ...currentSelected,
        [key]: item.question.multiSelect
          ? checked
            ? [...now, value]
            : now.filter((entry) => entry !== value)
          : [value],
      };
    });
  };

  const clearAnswer = (item: DialogItem) => {
    const key = itemKey(item);
    setSelected((currentSelected) => {
      const next = { ...currentSelected };
      delete next[key];
      return next;
    });
    setOthers((currentOthers) => {
      const next = { ...currentOthers };
      delete next[key];
      return next;
    });
  };

  const snoozeCurrent = async () => {
    if (!current || sending || actionBusy) return;
    setActionBusy(true);
    setDialogError("");
    try {
      const ok = await api.replies.snooze({
        id,
        number: current.number,
        messageId: current.messageId,
        minutes: 60,
      });
      if (ok) {
        removeFromDialog(new Set([itemKey(current)]));
      } else {
        setDialogError("最新の状態を確認してください。");
      }
    } catch {
      setDialogError("スヌーズできませんでした。");
    } finally {
      setActionBusy(false);
      refresh();
    }
  };

  const dismissCurrent = async () => {
    if (!current || sending || actionBusy) return;
    setActionBusy(true);
    setDialogError("");
    try {
      const ok = await api.replies.dismiss({
        id,
        number: current.number,
        messageId: current.messageId,
      });
      if (ok) {
        removeFromDialog(new Set([itemKey(current)]));
      } else {
        setDialogError("最新の状態を確認してください。");
      }
    } catch {
      setDialogError("質問を削除できませんでした。");
    } finally {
      setActionBusy(false);
      refresh();
    }
  };

  const submitAnswers = async () => {
    if (sendingRef.current || actionBusy || answeredEntries.length === 0)
      return;
    sendingRef.current = true;
    setSending(true);
    setDialogError("");

    const grouped = new Map<
      string,
      { title: string; entries: { item: DialogItem; answer: string }[] }
    >();
    for (const entry of answeredEntries) {
      const group = grouped.get(entry.item.chatId);
      if (group) {
        group.entries.push(entry);
      } else {
        grouped.set(entry.item.chatId, {
          title: entry.item.title,
          entries: [entry],
        });
      }
    }

    const sent: { chatId: string; queuedId: string }[] = [];
    const succeededKeys = new Set<string>();
    const failures: string[] = [];

    try {
      await Promise.all(
        Array.from(grouped.entries()).map(async ([chatId, group]) => {
          try {
            const result = await api.replies.answer({
              id,
              chatId,
              items: group.entries.map(({ item, answer }) => ({
                number: item.number,
                messageId: item.messageId,
                answer,
              })),
            });
            if (result.error !== null) {
              failures.push(
                chatId !== id
                  ? `${group.title}: ${result.error}`
                  : result.error,
              );
            } else {
              sent.push({ chatId, queuedId: result.queuedId });
              for (const { item } of group.entries) {
                succeededKeys.add(itemKey(item));
              }
            }
          } catch {
            failures.push(
              chatId !== id
                ? `${group.title}: 送信結果を確認できません。担当の会話を確認してください。`
                : "回答を送れませんでした。もう一度お試しください。",
            );
          }
        }),
      );

      if (sent.length > 0) {
        onAnswered?.(sent);
      }
      if (failures.length === 0) {
        setDialogItems(null);
      } else {
        if (succeededKeys.size > 0) {
          removeFromDialog(succeededKeys);
        }
        setDialogError(failures.join("\n"));
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
      refresh();
    }
  };

  const totalCount = visibleClarifications.length + approvalRows.length;
  const counter =
    totalCount > 0 ? (
      <span className="whitespace-nowrap text-xs text-amber-700 dark:text-amber-300">
        返事待ち {totalCount}件
      </span>
    ) : null;

  const dialog = (
    <Dialog
      open={dialogItems !== null && current !== undefined}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeDialog();
      }}
      title="AIからの確認事項"
      className="max-w-2xl grid-cols-1 wrap-anywhere"
      help="＜・＞ で質問を移動し、回答した分だけをまとめて送信します。未回答の質問は残ります。回答不要な質問は「削除」、後で答える質問は「後で」を使えます。"
    >
      {current !== undefined && (
        <div className="flex flex-col gap-4 text-sm">
          <div className="flex items-center justify-between gap-2 border-b pb-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label="前の質問"
              title="前の質問"
              disabled={sending || actionBusy || safeIndex <= 0}
              onClick={() => setIndex((i) => Math.max(0, i - 1))}
            >
              <ChevronLeft className="size-4" aria-hidden />
            </Button>
            <div className="flex min-w-0 flex-col items-center gap-0.5 text-center">
              <span className="font-medium text-sm">
                {safeIndex + 1} / {activeItems.length}
                {answeredEntries.length > 0 && (
                  <span className="ml-2 font-normal text-muted-foreground text-xs">
                    （回答済み {answeredEntries.length}件）
                  </span>
                )}
              </span>
              {current.chatId !== id && (
                <span className="max-w-full truncate text-muted-foreground text-xs">
                  担当：{current.title}
                </span>
              )}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label="次の質問"
              title="次の質問"
              disabled={
                sending || actionBusy || safeIndex >= activeItems.length - 1
              }
              onClick={() =>
                setIndex((i) => Math.min(activeItems.length - 1, i + 1))
              }
            >
              <ChevronRight className="size-4" aria-hidden />
            </Button>
          </div>

          {current.chatId !== id && current.question.context && (
            <div className="rounded-md bg-muted/60 p-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
              <p className="mb-1 font-medium">背景と経緯</p>
              <p className="whitespace-pre-wrap">{current.question.context}</p>
            </div>
          )}
          <fieldset
            key={itemKey(current)}
            className="flex min-w-0 flex-col gap-2"
          >
            <legend className="flex flex-wrap items-center gap-2 font-medium">
              <MessageCircleQuestion className="size-5 shrink-0 text-sky-600" />
              {current.question.header !== "" && (
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-800 text-xs dark:text-sky-300">
                  {current.question.header}
                </span>
              )}
              <span>{current.question.question}</span>
              {current.until > 0 && (
                <span
                  role="status"
                  className="rounded bg-amber-500/15 px-1.5 py-0.5 font-normal text-amber-800 text-xs dark:text-amber-300"
                >
                  スヌーズ終了
                </span>
              )}
            </legend>

            {current.question.options.length === 0 ? (
              <textarea
                className="min-h-24 rounded-md border bg-background px-2 py-1.5 text-sm"
                aria-label={`「${current.question.question}」の答え`}
                placeholder="答えを書く"
                value={others[itemKey(current)] ?? ""}
                disabled={sending || actionBusy}
                onChange={(event) => {
                  const value = event.target.value;
                  const key = itemKey(current);
                  setOthers((currentOthers) => ({
                    ...currentOthers,
                    [key]: value,
                  }));
                }}
              />
            ) : (
              <div className="flex flex-col gap-1">
                {[
                  ...current.question.options,
                  { label: OTHER, description: "" },
                ].map((option) => {
                  const key = itemKey(current);
                  const chosen = selected[key] ?? [];
                  return (
                    <label
                      key={option.label}
                      className="flex items-start gap-2 rounded-md px-2 py-1 hover:bg-accent"
                    >
                      <input
                        type={
                          current.question.multiSelect ? "checkbox" : "radio"
                        }
                        name={`${formId}-${key}`}
                        className="mt-1"
                        checked={chosen.includes(option.label)}
                        disabled={sending || actionBusy}
                        onChange={(event) =>
                          toggleOption(
                            current,
                            option.label,
                            event.target.checked,
                          )
                        }
                      />
                      {option.label === OTHER ? (
                        <span className="flex flex-1 flex-col gap-1">
                          その他
                          {chosen.includes(OTHER) && (
                            <input
                              className="rounded-md border bg-background px-2 py-1 text-sm"
                              aria-label={`「${current.question.question}」の答え（その他）`}
                              placeholder="答えを書く"
                              value={others[key] ?? ""}
                              disabled={sending || actionBusy}
                              onChange={(event) => {
                                const value = event.target.value;
                                setOthers((currentOthers) => ({
                                  ...currentOthers,
                                  [key]: value,
                                }));
                              }}
                            />
                          )}
                        </span>
                      ) : (
                        <span className="flex flex-col">
                          {option.label}
                          {option.description !== "" && (
                            <span className="text-muted-foreground text-xs">
                              {option.description}
                            </span>
                          )}
                        </span>
                      )}
                    </label>
                  );
                })}
                {answerFor(current) !== undefined && (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 text-muted-foreground text-xs"
                      disabled={sending || actionBusy}
                      onClick={() => clearAnswer(current)}
                    >
                      選択を解除
                    </Button>
                  </div>
                )}
              </div>
            )}
          </fieldset>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="gap-1 text-muted-foreground text-xs"
              disabled={sending || actionBusy}
              onClick={() => {
                const target = current;
                setDialogItems(null);
                openSource(target);
              }}
            >
              <ExternalLink className="size-3.5" aria-hidden />
              元の質問を開く
            </Button>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="gap-1 text-xs"
                title="1時間後に再表示します"
                disabled={sending || actionBusy}
                onClick={() => void snoozeCurrent()}
              >
                <Clock className="size-3.5" aria-hidden />
                後で
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="gap-1 text-destructive text-xs hover:text-destructive"
                title="回答不要としてこの質問を削除します"
                disabled={sending || actionBusy}
                onClick={() => void dismissCurrent()}
              >
                <Trash2 className="size-3.5" aria-hidden />
                削除
              </Button>
            </div>
          </div>

          {answeredEntries.length > 0 && (
            <p className="text-muted-foreground text-xs">
              {targetChatCount > 1
                ? `${targetChatCount}件の担当へ、回答済みの ${answeredEntries.length}件を担当ごとにまとめて送信します。${
                    unansweredCount > 0
                      ? `未回答の ${unansweredCount}件はそのまま残ります。`
                      : ""
                  }`
                : unansweredCount > 0
                  ? `回答済みの ${answeredEntries.length}件をまとめて送信します。未回答の ${unansweredCount}件はそのまま残ります。`
                  : "すべての回答をまとめて、1件のメッセージとして送信します。"}
            </p>
          )}

          {dialogError !== "" && (
            <p
              role="alert"
              className="whitespace-pre-wrap text-destructive text-xs"
            >
              {dialogError}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={sending || actionBusy}
              onClick={closeDialog}
            >
              閉じる
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={sending || actionBusy || answeredEntries.length === 0}
              onClick={() => void submitAnswers()}
            >
              回答を送信
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );

  if (totalCount === 0 && !failed && dialogItems === null) {
    return null;
  }

  const singleApproval =
    approvalRows.length === 1 ? approvalRows[0] : undefined;

  return (
    <>
      {header && counter && createPortal(counter, header)}
      {(totalCount > 0 || failed) && (
        <section
          aria-label="AIからの確認事項"
          className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3 text-sm"
        >
          {visibleClarifications.length > 0 && (
            <div className="flex items-center justify-between gap-2 rounded-md border bg-background px-3 py-1.5 text-sm">
              <span className="flex flex-wrap items-center gap-2">
                <MessageCircleQuestion
                  className="size-4 shrink-0 text-sky-600"
                  aria-hidden
                />
                <span>
                  AIからの確認事項（{visibleClarifications.length}件）
                </span>
                {visibleClarifications.some((row) => row.until > 0) && (
                  <span
                    role="status"
                    className="text-amber-700 text-xs dark:text-amber-300"
                  >
                    ・スヌーズ終了
                  </span>
                )}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={openDialog}
              >
                確認事項に回答する
              </Button>
            </div>
          )}

          {singleApproval !== undefined && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-1.5 text-sm">
              <span className="flex flex-wrap items-center gap-1.5">
                <ShieldAlert
                  className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
                  aria-hidden
                />
                <span>承認待ち（1件）</span>
                {singleApproval.chatId !== id && (
                  <span className="text-muted-foreground text-xs">
                    ・{singleApproval.title}
                  </span>
                )}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => openSource(singleApproval)}
              >
                承認カードを開く
              </Button>
            </div>
          )}

          {approvalRows.length > 1 && (
            <div className="flex flex-col gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm">
              <div className="flex items-center gap-1.5 font-medium">
                <ShieldAlert
                  className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
                  aria-hidden
                />
                <span>承認待ち（{approvalRows.length}件）</span>
              </div>
              <ul className="flex flex-col gap-1">
                {approvalRows.map((row) => (
                  <li
                    key={row.number}
                    className="flex items-center justify-between gap-2 border-t border-amber-500/20 pt-1"
                  >
                    <span className="min-w-0 truncate text-muted-foreground text-xs">
                      {row.chatId !== id ? `${row.title} ・ ` : ""}
                      {row.tool ?? "承認"}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      onClick={() => openSource(row)}
                    >
                      承認カードを開く
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {failed && (
            <p role="alert" className="text-destructive text-xs">
              返事待ちを更新できませんでした。
            </p>
          )}
        </section>
      )}
      {dialog}
    </>
  );
}
