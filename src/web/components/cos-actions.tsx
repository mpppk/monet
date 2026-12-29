import { ORPCError } from "@orpc/client";
import {
  ChevronRight,
  CircleStop,
  Clock,
  Ellipsis,
  Play,
  Sparkles,
  TriangleAlert,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { notifyChatUpdated } from "../lib/chat-updates.ts";
import type { Delegation } from "../lib/conversation-graph.ts";
import { graphDelegations, splitCosRows } from "../lib/cos-delegations.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { cn } from "../lib/utils.ts";
import { RunningIcon } from "./chat-status-badge.tsx";
import { useColumnDocument } from "./column-window.tsx";
import { CosPausedQueue } from "./cos-paused-queue.tsx";
import { CosPrerequisiteReason } from "./cos-prerequisite-reason.tsx";
import {
  ProposalChanges,
  WithdrawnProposals,
} from "./cos-proposal-changes.tsx";
import { CosStartButton } from "./cos-start-button.tsx";
import { OpenSideChatButton } from "./open-side-chat-button.tsx";
import type { QueueItem } from "./queue-panel.tsx";
import { Button } from "./ui/button.tsx";
import { DropdownMenu } from "./ui/dropdown-menu.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";
import { WorkerLink } from "./worker-link.tsx";

type Rows = Awaited<ReturnType<ApiClient["cos"]["list"]>>;

/** 書き換えで依頼先の種類や解除した登録の選択が変わったら、前に選び直した値は使わない。 */
const choiceKey = ({ id, proposal }: Rows[number]) =>
  `${id}:${!!proposal.chat_id}:${proposal.selectedWorktree}`;

export function CosActions({
  api,
  chatId,
  busy,
  onActivity,
  headerSlot,
  onOpenSide,
  onDelegations,
}: {
  api: ApiClient;
  onDelegations: ((rows: Delegation[]) => void) | undefined;
  headerSlot: HTMLElement | null | undefined;
  onOpenSide: ((id: string) => void) | undefined;
  chatId: string;
  busy: boolean;
  onActivity: (() => unknown) | undefined;
}) {
  const owner = useColumnDocument() ?? document;
  const [rows, setRows] = useState<Rows>([]);
  const [withdrawn, setWithdrawn] = useState<
    Awaited<ReturnType<ApiClient["cos"]["withdrawn"]>>
  >([]);
  const [loaded, setLoaded] = useState(false);
  const [auto, setAuto] =
    useState<Awaited<ReturnType<ApiClient["cos"]["automatic"]>>>(null);
  const [after, setAfter] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  // 送信して「開始済みアクション」に移った依頼。自動委任や別の画面から送ったものも含む。
  const [moved, setMoved] = useState<string[]>([]);
  const unsent = useRef(new Set<string>());
  const delegatedRef = useRef<HTMLElement>(null);
  // この画面で開始している間は true。送信済みになった依頼を受け取ったら、移り先まで動かす。
  const follow = useRef(false);
  const [reveal, setReveal] = useState(0);
  const version = useRef(0);
  // 依頼ごとに選び直した worktree の使用。無ければ、書き換えなどで解除した登録の選択、環境の設定の順に合わせる。
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  // worktree の基点を確認した結果。確認できたら null、できなければ理由を入れる。
  const [baseErrors, setBaseErrors] = useState<Record<string, string | null>>(
    {},
  );
  const loadingBases = useRef(new Set<string>());
  const waiting = (id: string) => auto?.waiting.find((w) => w.id === id);
  /** これから worktree を作って始める提案か。既存の担当は今の作業場所のまま続ける。 */
  const usesWorktree = (row: Rows[number]) =>
    !row.chatId &&
    !row.proposal.chat_id &&
    !row.proposal.workspace &&
    (choices[choiceKey(row)] ??
      row.proposal.selectedWorktree ??
      auto?.worktree ??
      false);
  const forgetBase = (id: string) =>
    setBaseErrors(({ [id]: _, ...rest }) => rest);
  const selectWorktree = (row: Rows[number], selected: boolean) => {
    setError("");
    setChoices((current) => ({ ...current, [choiceKey(row)]: selected }));
    forgetBase(row.id);
  };
  const refresh = useCallback(async () => {
    const key = ++version.current;
    try {
      const [data, settings, removed] = await Promise.all([
        api.cos.list({ id: chatId }),
        api.cos.automatic({ id: chatId }),
        api.cos.withdrawn({ id: chatId }),
      ]);
      if (key !== version.current) return;
      setRows(data);
      setWithdrawn(removed);
      setLoaded(true);
      setAuto(settings);
      // 登録済みの前提はサーバにある。前の選択が、解除のあとで復活しないようにする
      const registered = new Map(
        settings?.waiting.map((w) => [w.id, w.worktree]),
      );
      const forget = <T,>(current: Record<string, T>) =>
        Object.fromEntries(
          Object.entries(current).filter(
            ([key]) => !registered.has(key.split(":")[0] ?? ""),
          ),
        );
      setAfter(forget);
      // worktree は、解除・全停止のあとも登録時の選択をカードに残し、基点は確認し直す
      if (registered.size) {
        setChoices((current) => ({
          ...forget(current),
          ...Object.fromEntries(
            data.flatMap((row) => {
              const selected = registered.get(row.id);
              return selected === undefined ? [] : [[choiceKey(row), selected]];
            }),
          ),
        }));
        setBaseErrors(forget);
      }
      const sent = data.filter(
        (row) => row.chatId && unsent.current.has(row.id),
      );
      if (sent.length) {
        setMoved((current) => [
          ...current.filter((id) => !sent.some((row) => row.id === id)),
          ...sent.map((row) => row.id),
        ]);
        if (follow.current) setReveal((count) => count + 1);
      }
      unsent.current = new Set(
        data.filter((row) => !row.chatId).map((row) => row.id),
      );
      onDelegations?.(graphDelegations(data));
    } catch {
      if (key === version.current)
        setError("推奨アクションを読み込めませんでした。");
    }
  }, [api, chatId, onDelegations]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 生成が終わったらすぐに提案を取得する
  useEffect(() => {
    void refresh();
    const focus = () => {
      // 別のアプリで Git の状態を直して戻ったときに、確認できなかった基点を取り直す
      setBaseErrors((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([, reason]) => reason === null),
        ),
      );
      void refresh();
    };
    const view = owner.defaultView ?? window;
    const timer = view.setInterval(() => {
      if (!owner.hidden) void refresh();
    }, 3000);
    view.addEventListener("focus", focus);
    return () => {
      view.clearInterval(timer);
      version.current++;
      view.removeEventListener("focus", focus);
    };
  }, [busy, refresh, owner]);
  // 自動委任や別ウィンドウでの操作も会話に記録される。生成中は読み直せないので、終わってから反映する。
  const activity = rows
    .map((row) => `${row.id}:${row.chatId}:${row.error}`)
    .join("\n");
  const shown = useRef<string>(undefined);
  useEffect(() => {
    if (!loaded) return;
    shown.current ??= activity;
    if (busy || shown.current === activity) return;
    shown.current = activity;
    notifyChatUpdated(chatId);
  }, [loaded, busy, activity, chatId]);
  // 次の質問を送ったら、前に送った依頼の移り先の案内は片付ける。
  useEffect(() => {
    if (busy) setMoved([]);
  }, [busy]);
  // この画面で開始したときだけ、移り先が見える位置まで動かす。自動委任では読んでいる位置を保つ。
  useEffect(() => {
    const target = delegatedRef.current;
    const column = target?.parentElement?.parentElement;
    if (!reveal || !target || !column) return;
    const show = () => target.scrollIntoView({ block: "nearest" });
    show();
    // 直後に開始の記録（#1214）が上に入り、下へ押し出される。利用者が操作するまでの少しの間だけ追いかける。
    const view = column.ownerDocument.defaultView ?? window;
    const observer = new view.ResizeObserver(show);
    observer.observe(column);
    const stop = () => observer.disconnect();
    const timer = view.setTimeout(stop, 2000);
    const events = ["wheel", "pointerdown", "keydown"] as const;
    for (const name of events) view.addEventListener(name, stop);
    return () => {
      stop();
      view.clearTimeout(timer);
      for (const name of events) view.removeEventListener(name, stop);
    };
  }, [reveal]);
  const unconfirmed = rows
    .filter(
      (row) => usesWorktree(row) && !waiting(row.id) && !(row.id in baseErrors),
    )
    .map((row) => row.id)
    .join("\n");
  const checkBase = useCallback(
    async (id: string) => {
      const reason = await api.cos
        .preview({ id: chatId, requestId: id })
        .then((result) =>
          "base" in result && result.base
            ? null
            : (result.error ?? "Git の基点を確認できません。"),
        )
        .catch(() => "Git の基点を確認できません。");
      setBaseErrors((current) => ({ ...current, [id]: reason }));
      return reason;
    },
    [api, chatId],
  );
  useEffect(() => {
    for (const id of unconfirmed.split("\n").filter(Boolean)) {
      if (loadingBases.current.has(id)) continue;
      loadingBases.current.add(id);
      void checkBase(id).then(() => loadingBases.current.delete(id));
    }
  }, [checkBase, unconfirmed]);
  /**
   * worktree を使う提案を始められるか。まだ基点を確認できていなければ確認し直し、だめなら理由を示して始めない。
   * 使う基点は、始まる時点でサーバが決める。
   */
  const basesReady = async (items: Rows) => {
    for (const row of items) {
      if (!usesWorktree(row) || baseErrors[row.id] === null) continue;
      if ((await checkBase(row.id)) === null) continue;
      setError(
        `「${row.proposal.title}」の worktree の基点を確認できないため開始しませんでした。原因を直してからもう一度お試しください。「別の Git worktree で実装」のチェックを外すと、環境のディレクトリで開始できます。`,
      );
      return false;
    }
    return true;
  };
  const act = async (items: Rows, dismiss = false) => {
    follow.current = !dismiss;
    setRunning(true);
    setError("");
    try {
      if (!dismiss && !(await basesReady(items))) return;
      const errors: string[] = [];
      for (const row of items) {
        const worktree = !dismiss && usesWorktree(row);
        const result = await api.cos.act({
          id: chatId,
          requestId: row.id,
          dismiss,
          // 画面に出ている版。違う内容になっていたら、サーバが送信を断る
          revision: row.revision,
          worktree,
        });
        if (result.error) {
          errors.push(
            `${row.proposal.title}を${dismiss ? "見送りに" : "開始"}できませんでした。${result.error}`,
          );
          // 基点を確認できなくなったのが原因なら、理由をカードに出す
          if (worktree) forgetBase(row.id);
        }
      }
      setError(errors.join("\n"));
    } catch {
      setError("通信に失敗しました。送信状況を確認してください。");
    } finally {
      await refresh();
      // 開始できなかったときも、あとの自動委任で画面を動かさない
      follow.current = false;
      notifyChatUpdated(chatId);
      setRunning(false);
      onActivity?.();
    }
  };
  const configure = async (
    change: Parameters<ApiClient["cos"]["configure"]>[0]["change"],
    items: Rows = [],
  ) => {
    setRunning(true);
    setError("");
    try {
      if (!(await basesReady(items))) return;
      const result = await api.cos.configure({ id: chatId, change });
      if (result !== true)
        setError(result || "対象の提案と前提タスクを確認してください。");
      await refresh();
    } catch {
      setError("自動委任の設定を更新できませんでした。");
    } finally {
      setRunning(false);
    }
  };
  const restore = async (id: string) => {
    setRunning(true);
    setError("");
    try {
      if (!(await api.cos.restore({ id: chatId, requestId: id })))
        setError("この提案は元に戻せません。最新の表示を確認してください。");
    } catch {
      setError("提案を元に戻せませんでした。");
    } finally {
      await refresh();
      notifyChatUpdated(chatId);
      setRunning(false);
    }
  };
  const resumeQueue = async (
    requestId: string,
    workerId: string,
    items: QueueItem[],
  ) => {
    setRunning(true);
    setError("");
    try {
      await api.cos.resumeQueue({
        id: chatId,
        requestId,
        workerId,
        items: items.map(({ id, updatedAt }) => ({ id, updatedAt })),
      });
    } catch (error) {
      setError(
        error instanceof ORPCError
          ? error.message
          : "通信に失敗しました。担当の会話で予約の状態を確認してください。",
      );
    } finally {
      await refresh();
      setRunning(false);
    }
  };
  if (!rows.length && !withdrawn.length && !error) return null;
  // 前の依頼で保留した作業を、新しい依頼と一緒に送らない。
  const pending = rows.filter(
    (row) =>
      !row.chatId && !waiting(row.id) && row.questionId === rows[0]?.questionId,
  );
  // 書き換えで解除した自動委任に選んでいた前提があれば、提案の前提より優先する
  const initialAfter = ({ proposal }: Rows[number]) =>
    (proposal.selectedAfter === undefined
      ? proposal.after_task_id
      : proposal.selectedAfter) ?? "";
  // 書き換えで前提の初期値や依頼先が変わったら、前に選び直した値は使わない
  const afterKey = (row: Rows[number]) =>
    `${row.id}:${row.taskId}:${initialAfter(row)}`;
  // 利用者が選び直すまでは、提案に付いた前提タスクを表示する。
  const prerequisite = (row: Rows[number]) => {
    const registered = waiting(row.id);
    if (registered) return registered.after ?? "";
    return after[afterKey(row)] ?? initialAfter(row);
  };
  const choice = (id: string) => auto?.choices.find((t) => t.id === id);
  const unmet = (row: Rows[number]) => {
    const id = prerequisite(row);
    if (!id) return null;
    const task = choice(id);
    return task ? task.unmet : "前提タスクが見つかりません。選び直してください";
  };
  const ready = pending.filter((row) => !unmet(row));
  const { proposals, delegated, latest, active, counts } = splitCosRows(rows);
  const movedRows = delegated.filter((row) => moved.includes(row.id));
  // 取り消したあとも根拠は残るので、登録中のときだけ CoS が開始したものとして示す
  const startedByCos = (row: Rows[number]) =>
    waiting(row.id) ? row.proposal.start : undefined;
  const cosWaiting = proposals.some(startedByCos);
  /** 委任先の予約が止まっていて待っている提案に出す、予約の確認と再開。 */
  const pausedQueue = (row: Rows[number]) => {
    const workerId = waiting(row.id)?.pausedChatId;
    return (
      workerId && (
        <CosPausedQueue
          key={workerId}
          api={api}
          chatId={workerId}
          chatName={row.chatName}
          disabled={running}
          onOpenSide={onOpenSide}
          onResume={(items) => resumeQueue(row.id, workerId, items)}
        />
      )
    );
  };
  /** 登録済みの提案が、まだ始まっていない理由。 */
  const waitingReason = (row: Rows[number]) => {
    const item = waiting(row.id);
    const label = startedByCos(row) ? "開始待ち" : "自動委任";
    if (item?.prerequisite && !item.creating)
      return (
        <CosPrerequisiteReason
          // 待つタスクが変わったら、開いた一覧を閉じる
          key={item.prerequisite.taskId}
          label={label}
          prerequisite={item.prerequisite}
          onOpenSide={onOpenSide}
        />
      );
    return (
      <span>
        {label} ·{" "}
        {item?.creating
          ? "worktree を作成中"
          : (item?.reason ??
            (startedByCos(row) ? "まもなく始まります" : "開始待ち"))}
      </span>
    );
  };
  /** 条件がそろったら始まるように登録する。登録するだけで、始めるのはサーバ。 */
  const register = (row: Rows[number]) =>
    void configure(
      {
        kind: "add",
        requestId: row.id,
        after: prerequisite(row) || null,
        revision: row.revision,
        worktree: usesWorktree(row),
      },
      [row],
    );
  const startButton = (row: Rows[number]) => {
    const registered = !!waiting(row.id);
    // 失敗した提案は登録できないので、再試行だけを出す
    const canRegister = !!auto && !registered && !row.error;
    const missing = !!prerequisite(row) && !choice(prerequisite(row));
    const afterPrerequisite = canRegister && !missing && !!unmet(row);
    return (
      <CosStartButton
        disabled={running || registered}
        startedBy={startedByCos(row)?.quote}
        describedBy={
          !registered && unmet(row) ? `cos-prerequisite-${row.id}` : undefined
        }
        onClick={() => (afterPrerequisite ? register(row) : void act([row]))}
        menu={
          canRegister
            ? {
                label: `「${row.proposal.title}」の開始方法`,
                // 開いている間に前提の状態が変わっても、登録が即時開始に入れ替わらないよう先頭に固定する
                items: [
                  {
                    label: "条件がそろったら開始",
                    icon: <Clock aria-hidden />,
                    disabled: running || missing,
                    ...(missing
                      ? {
                          title:
                            "前提タスクが見つかりません。選び直してください",
                        }
                      : {}),
                    onSelect: () => register(row),
                  },
                  ...(afterPrerequisite
                    ? [
                        {
                          label: "完了を待たずに今すぐ開始",
                          icon: <Play aria-hidden />,
                          disabled: running,
                          onSelect: () => void act([row]),
                        },
                      ]
                    : []),
                ],
              }
            : undefined
        }
      >
        {row.error ? "再試行" : afterPrerequisite ? "完了後に開始" : "開始"}
      </CosStartButton>
    );
  };
  const card = (row: Rows[number]) => (
    <div
      key={row.id}
      data-cos-action={row.id}
      className={cn(
        "flex flex-wrap items-start gap-x-2 gap-y-1 rounded-md border bg-background px-3 py-2",
        row.chatId && moved.includes(row.id) && "border-primary/40",
      )}
    >
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {row.chatId ? (
          <WorkerLink chatId={row.chatId}>{row.proposal.title}</WorkerLink>
        ) : (
          <span>{row.proposal.title}</span>
        )}
        <span className="block text-muted-foreground text-xs">
          {row.taskName}
          {!row.taskId ? "（新規タスク）" : ""} ·{" "}
          {row.chatName ||
            (row.proposal.chat_id ? "既存スレッド" : "新規スレッド")}
        </span>
        {row.report && latest.includes(row) && (
          <div className="mt-1 text-xs">
            <span className="inline-flex items-center gap-1 font-medium text-primary">
              {row.report.state === "生成中" ? (
                <>
                  <RunningIcon />
                  {row.report.queued && "予約あり"}
                </>
              ) : (
                `${row.report.state}${row.report.queued && row.report.state !== "予約中" ? "・予約あり" : ""}`
              )}
            </span>
            {row.report.state === "回答終了" && (
              <span className="ml-2">
                {row.report.summary || "担当の会話で回答を確認してください"}
              </span>
            )}
          </div>
        )}
        {row.error && (
          <span className="block text-xs text-destructive">{row.error}</span>
        )}
      </div>
      {!row.chatId && startButton(row)}
      {row.chatId && onOpenSide && (
        <OpenSideChatButton
          label={`${row.proposal.title}をサイドチャットで開く`}
          // 狭い幅で折り返しても右端に置く
          className="ml-auto"
          onClick={() => row.chatId && onOpenSide(row.chatId)}
        />
      )}
      {!row.chatId && (
        <Button
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label={`${row.proposal.title}を非表示`}
          disabled={running}
          onClick={() => void act([row], true)}
        >
          <X />
        </Button>
      )}
      {!row.chatId && !waiting(row.id) && row.proposal.startHeld && (
        <p className="w-full break-words text-amber-700 text-xs dark:text-amber-400">
          {row.proposal.startHeld}、CoS が登録した開始を確認待ちに戻しました。
        </p>
      )}
      <ProposalChanges row={row} waiting={!!waiting(row.id)} />
      {auto && !row.chatId && (
        <div className="flex w-full flex-wrap items-center gap-2 text-xs">
          {waiting(row.id) ? (
            <>
              {waitingReason(row)}
              {!row.proposal.chat_id && (
                <span className="text-muted-foreground">
                  {row.proposal.workspace
                    ? "作成済みの Git worktree で実装"
                    : waiting(row.id)?.worktree
                      ? "別の Git worktree で実装（始まる時点の基点から作成）"
                      : "環境のディレクトリで実装"}
                </span>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={running}
                onClick={() =>
                  void configure({ kind: "remove", requestId: row.id })
                }
              >
                {startedByCos(row) ? "開始を取り消す" : "自動委任を解除"}
              </Button>
              {pausedQueue(row)}
            </>
          ) : (
            <>
              {(!row.error ||
                afterKey(row) in after ||
                initialAfter(row) ||
                row.proposal.after_task_id) && (
                <label>
                  前提タスク{" "}
                  <select
                    className="max-w-52"
                    value={prerequisite(row)}
                    onChange={(e) =>
                      setAfter({ ...after, [afterKey(row)]: e.target.value })
                    }
                  >
                    <option value="">なし</option>
                    {prerequisite(row) && !choice(prerequisite(row)) && (
                      <option value={prerequisite(row)}>
                        見つからないタスク
                      </option>
                    )}
                    {auto.choices
                      .filter((t) => t.id !== row.taskId)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {unmet(row) && (
                <span
                  id={`cos-prerequisite-${row.id}`}
                  className="text-amber-700 dark:text-amber-400"
                >
                  {choice(prerequisite(row)) && "前提が未完了 · "}
                  {unmet(row)}
                </span>
              )}
            </>
          )}
          {row.proposal.after_reason &&
            prerequisite(row) === row.proposal.after_task_id && (
              <p className="w-full break-words text-muted-foreground">
                前提の理由　{row.proposal.after_reason}
              </p>
            )}
        </div>
      )}
      {/* 送信済みの依頼の作業場所は、担当の会話で確認できる。 */}
      {row.proposal.workspace
        ? !row.chatId && (
            <div className="w-full break-all text-muted-foreground text-xs">
              <p>
                {row.proposal.workspace.branch} · {row.proposal.workspace.path}
              </p>
              <p>
                基点　{row.proposal.workspace.ref.replace("refs/heads/", "")}（
                {row.proposal.workspace.commit.slice(0, 10)}）
              </p>
            </div>
          )
        : !row.chatId &&
          !waiting(row.id) &&
          !row.proposal.chat_id && (
            <div className="w-full break-words text-xs">
              <label className="inline-flex items-center gap-1">
                <input
                  type="checkbox"
                  disabled={running}
                  checked={usesWorktree(row)}
                  onChange={(e) => selectWorktree(row, e.target.checked)}
                />
                別の Git worktree で実装
              </label>
              {usesWorktree(row) && baseErrors[row.id] && (
                <p className="text-destructive">
                  {baseErrors[row.id]}
                  チェックを外すと、環境のディレクトリで開始できます。
                </p>
              )}
            </div>
          )}
    </div>
  );
  return (
    <div
      className={cn(
        "flex flex-col gap-2 text-sm empty:hidden",
        open ? "max-h-[50vh]" : "max-h-[35vh]",
      )}
    >
      {headerSlot &&
        rows.length > 0 &&
        createPortal(
          <span className="whitespace-nowrap text-xs font-medium text-muted-foreground">
            進行中 {active}件
          </span>,
          headerSlot,
        )}
      {(proposals.length > 0 || withdrawn.length > 0) && (
        <section
          aria-label="CoSの推奨アクション"
          className={cn(
            "flex flex-col gap-2 overflow-auto rounded-lg border bg-muted/20 p-3",
            // 開始済みアクションが多くても、判断待ちの欄がつぶれないようにする
            open && delegated.length > 0 ? "max-h-[20vh] shrink-0" : "min-h-0",
          )}
        >
          <div className="flex items-center gap-2 font-medium">
            <Sparkles className="size-4" aria-hidden />
            推奨アクション
            {auto && proposals.length > 0 && (
              <HelpTooltip label="推奨アクション">
                「開始」はすぐに始めます。「条件がそろったら開始」と「完了後に開始」は自動委任に登録し、前提タスクの完了、作業場所や同時実行数の空き、利用枠などの条件がそろうと自動で始めます。始まる前なら取り消せます。
              </HelpTooltip>
            )}
            {/* 狭い幅で折り返しても、メニューは右上に残す */}
            <div className="ml-auto flex items-center gap-2">
              {pending.length > 1 && (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {ready.length < pending.length && (
                    <span className="font-normal text-muted-foreground text-xs">
                      前提が未完了の{pending.length - ready.length}
                      件は含みません
                    </span>
                  )}
                  <Button
                    size="sm"
                    disabled={running || !ready.length}
                    onClick={() => void act(ready)}
                  >
                    まとめて開始（{ready.length}件）
                  </Button>
                </div>
              )}
              {auto && proposals.length > 0 && (
                <DropdownMenu
                  label="推奨アクション全体の操作"
                  icon={<Ellipsis aria-hidden />}
                  triggerClassName="size-7"
                  items={[
                    {
                      label: "自動委任を全停止",
                      icon: <CircleStop aria-hidden />,
                      disabled: running || !auto.waiting.length,
                      ...(auto.waiting.length
                        ? running
                          ? { title: "ほかの操作が終わるまでお待ちください" }
                          : {}
                        : { title: "自動で開始する予定の提案はありません" }),
                      onSelect: () => void configure({ kind: "stop" }),
                    },
                  ]}
                />
              )}
            </div>
          </div>
          {auto && proposals.length > 0 && (
            <p className="text-muted-foreground text-xs">
              {cosWaiting
                ? "選んだ提案と、CoS が開始を登録した提案を自動で開始します。"
                : "選んだ提案のみ自動で開始します。"}
              停止しても開始済みの作業は続きます。
            </p>
          )}
          {proposals.map(card)}
          <WithdrawnProposals
            items={withdrawn}
            disabled={running}
            onRestore={(id) => void restore(id)}
          />
        </section>
      )}
      {delegated.length > 0 && (
        <section
          ref={delegatedRef}
          aria-label="開始済みアクション"
          className={cn(
            "flex flex-col rounded-lg border bg-muted/20 px-3 py-2",
            open ? "min-h-0" : "shrink-0",
          )}
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-expanded={open}
              className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => {
                if (open) setMoved([]);
                setOpen(!open);
              }}
            >
              <ChevronRight
                className={cn("size-4 shrink-0", open && "rotate-90")}
                aria-hidden
              />
              <span className="font-medium">開始済みアクション</span>
              {counts.map(({ label, count }) => (
                <span
                  key={label}
                  className={cn(
                    "inline-flex items-center gap-1 whitespace-nowrap text-muted-foreground text-xs",
                    label === "エラー" && "font-medium text-destructive",
                    label === "中断" &&
                      "font-medium text-amber-700 dark:text-amber-300",
                  )}
                >
                  {(label === "エラー" || label === "中断") && (
                    <TriangleAlert className="size-3.5" aria-hidden />
                  )}
                  {label} {count}件
                </span>
              ))}
            </button>
            <HelpTooltip label="開始済みアクション">
              担当に送信して始めたアクションです。名前を押すと、担当の会話を開きます。件数は担当の会話ごとに、今の状態で数えます。開始したタスクは「進行中」になり（保留のタスクを除く）、完了や要確認には担当が変えます。回答が終わっても残り、タスクを完了にすると外れます。
            </HelpTooltip>
          </div>
          <div role="status" className="pl-6 text-primary text-xs">
            {movedRows.length > 0 &&
              `${
                movedRows.length === 1
                  ? `「${movedRows[0]?.proposal.title}」`
                  : `${movedRows.length}件のアクション`
              }を開始し、ここに移しました。`}
          </div>
          {open && (
            <div className="mt-2 flex min-h-0 flex-col gap-2 overflow-auto">
              {delegated.map(card)}
            </div>
          )}
        </section>
      )}
      {error && (
        <div role="alert" className="whitespace-pre-wrap text-destructive">
          {error}
        </div>
      )}
    </div>
  );
}
