import { ORPCError } from "@orpc/client";
import {
  ChevronRight,
  CirclePause,
  CircleStop,
  ClockPlus,
  Ellipsis,
  History,
  Hourglass,
  Loader2,
  Play,
  RotateCcw,
  Sparkles,
  TriangleAlert,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { sameIds, toIds } from "../../task/prerequisite-ids.ts";
import { notifyChatUpdated } from "../lib/chat-updates.ts";
import type { Delegation } from "../lib/conversation-graph.ts";
import { graphDelegations, splitCosRows } from "../lib/cos-delegations.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { cn } from "../lib/utils.ts";
import { useColumnDocument } from "./column-window.tsx";
import { CosActionHistory } from "./cos-action-history.tsx";
import {
  actionState,
  CosActionRow,
  type CosLead,
  type CosPanelView,
} from "./cos-action-row.tsx";
import { CosPausedQueue } from "./cos-paused-queue.tsx";
import { CosPrerequisites } from "./cos-prerequisite-reason.tsx";
import { AutoReleasedNote, ProposalChanges } from "./cos-proposal-changes.tsx";
import type { QueueItem } from "./queue-panel.tsx";
import { Button } from "./ui/button.tsx";
import { DropdownMenu, type DropdownMenuItem } from "./ui/dropdown-menu.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

type Rows = Awaited<ReturnType<ApiClient["cos"]["list"]>>;

/** 書き換えで依頼先の種類や解除した登録の選択が変わったら、前に選び直した値は使わない。 */
const choiceKey = ({ id, proposal }: Rows[number]) =>
  `${id}:${!!proposal.chat_id}:${proposal.selectedWorktree}`;

/** 完了したタスクの行を、一覧から外す前に見せておく時間。 */
const FINISHED_MS = 5000;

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
  // タスクが完了した依頼。完了の印を見せている間は、まだ一覧に残す
  const [done, setDone] = useState<
    Awaited<ReturnType<ApiClient["cos"]["finished"]>>
  >([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  // 履歴のダイアログの中に出す、元に戻せなかった理由
  const [restoreError, setRestoreError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [auto, setAuto] =
    useState<Awaited<ReturnType<ApiClient["cos"]["automatic"]>>>(null);
  const [after, setAfter] = useState<Record<string, string[]>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  // 一覧の開閉。表示だけを変え、取得や開始の処理は折りたたみ中も続ける
  const [open, setOpen] = useState(true);
  const listId = useId();
  // 行から固定して開いている欄
  const [panel, setPanel] = useState<{ id: string; view: CosPanelView }>();
  // 送信して開始済みになった依頼。自動委任や別の画面から送ったものも含む。
  const [moved, setMoved] = useState<string[]>([]);
  const unsent = useRef(new Set<string>());
  // 表示中にタスクが完了した依頼。チェックの印を少しの間だけ見せてから、一覧から外す。
  const [finished, setFinished] = useState<string[]>([]);
  const unfinished = useRef(new Set<string>());
  const sectionRef = useRef<HTMLElement>(null);
  // この画面で開始している間は true。送信済みになった依頼を受け取ったら、その行まで動かす。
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
  /** 送信したあとで、担当が前提の完了を待っている依頼。 */
  const resuming = (row: Rows[number]) =>
    row.chatId ? auto?.resumes.find((r) => r.id === row.id) : undefined;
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
      const [data, settings, removed, completed] = await Promise.all([
        api.cos.list({ id: chatId }),
        api.cos.automatic({ id: chatId }),
        api.cos.withdrawn({ id: chatId }),
        api.cos.finished({ id: chatId }),
      ]);
      if (key !== version.current) return;
      setRows(data);
      setWithdrawn(removed);
      setDone(completed);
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
      const done = data.filter(
        (row) => row.taskStatus === "done" && unfinished.current.has(row.id),
      );
      if (done.length) {
        const ids = done.map((row) => row.id);
        setFinished((current) => [...current, ...ids]);
        // 続けて完了しても、先に完了した行を長く残さない
        (owner.defaultView ?? window).setTimeout(
          () =>
            setFinished((current) => current.filter((id) => !ids.includes(id))),
          FINISHED_MS,
        );
      }
      unfinished.current = new Set(
        splitCosRows(data).delegated.map((row) => row.id),
      );
      onDelegations?.(graphDelegations(data));
    } catch {
      if (key === version.current)
        setError("推奨アクションを読み込めませんでした。");
    }
  }, [api, chatId, onDelegations, owner]);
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
  // 次の質問を送ったら、前に始めた依頼の印は片付ける。
  useEffect(() => {
    if (busy) setMoved([]);
  }, [busy]);
  // この画面で開始したときだけ、開始済みになった行が見える位置まで動かす。自動委任では読んでいる位置を保つ。
  useEffect(() => {
    const section = sectionRef.current;
    const column = section?.parentElement?.parentElement;
    if (!reveal || !section || !column) return;
    const show = () =>
      section
        .querySelector("[data-cos-moved]")
        ?.scrollIntoView({ block: "nearest" });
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
    setRestoreError("");
    try {
      if (!(await api.cos.restore({ id: chatId, requestId: id })))
        setRestoreError(
          "この提案は元に戻せません。最新の表示を確認してください。",
        );
    } catch {
      setRestoreError("提案を元に戻せませんでした。");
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
          : "通信に失敗しました。依頼先の会話で予約の状態を確認してください。",
      );
    } finally {
      await refresh();
      setRunning(false);
    }
  };
  // 再開などで待つ理由が変わったら、予約の欄を閉じる。あとで同じ理由に戻っても、勝手に開かない
  const queueGone =
    panel?.view === "queue" &&
    !auto?.waiting.some((w) => w.id === panel.id && w.pausedChatId);
  useEffect(() => {
    if (queueGone) setPanel(undefined);
  }, [queueGone]);
  if (!rows.length && !withdrawn.length && !done.length && !error) return null;
  // 前の依頼で保留した作業を、新しい依頼と一緒に送らない。
  const pending = rows.filter(
    (row) =>
      !row.chatId && !waiting(row.id) && row.questionId === rows[0]?.questionId,
  );
  // 書き換えで解除した自動委任に選んでいた前提があれば、提案の前提より優先する
  const initialAfter = ({ proposal, after }: Rows[number]) =>
    proposal.selectedAfter === undefined
      ? after
      : toIds(proposal.selectedAfter);
  // 書き換えで前提の初期値や依頼先が変わったら、前に選び直した値は使わない
  const afterKey = (row: Rows[number]) =>
    `${row.id}:${row.taskId}:${initialAfter(row).join()}`;
  // 利用者が選び直すまでは、提案に付いた前提タスクを表示する。
  const prerequisite = (row: Rows[number]) => {
    const registered = waiting(row.id);
    if (registered) return registered.after;
    return after[afterKey(row)] ?? initialAfter(row);
  };
  const choice = (id: string) => auto?.choices.find((t) => t.id === id);
  const isMissing = (row: Rows[number]) =>
    prerequisite(row).some((id) => !choice(id));
  /** 満たされていない前提の理由。無ければ null。 */
  const unmet = (row: Rows[number]) => {
    const ids = prerequisite(row);
    if (isMissing(row)) return "前提タスクが見つかりません。選び直してください";
    const reasons = ids.flatMap((id) => choice(id)?.unmet ?? []);
    if (!reasons.length) return null;
    return ids.length === 1
      ? (reasons[0] ?? null)
      : `${ids.length}件中${reasons.length}件: ${reasons.join("、")}`;
  };
  const ready = pending.filter((row) => !unmet(row));
  const { proposals, delegated, latest, active, counts } = splitCosRows(rows);
  const finishedRows = rows.filter(
    (row) => row.taskStatus === "done" && finished.includes(row.id),
  );
  const history = done.filter((row) => !finished.includes(row.id));
  const movedRows = delegated.filter((row) => moved.includes(row.id));
  // 取り消したあとも根拠は残るので、登録中のときだけ CoS が開始したものとして示す
  const startedByCos = (row: Rows[number]) =>
    waiting(row.id) ? row.proposal.start : undefined;
  const cosWaiting = proposals.some(startedByCos);
  /** 全停止で取り消すものがあるか。 */
  const stoppable = !!auto && auto.waiting.length + auto.resumes.length > 0;
  // 右側に会話を開いたら、上に重なる欄は閉じる
  const openSide =
    onOpenSide &&
    ((id: string) => {
      setPanel(undefined);
      onOpenSide(id);
    });
  /** 委任先の予約が止まっていて待っている提案で、「予約を確認」から出す予約と再開。 */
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
          onOpenSide={openSide}
          onResume={(items) => resumeQueue(row.id, workerId, items)}
        />
      )
    );
  };
  /** 登録済みの提案が、まだ始まっていない理由。 */
  const waitingReason = (row: Rows[number], interactive: boolean) => {
    const item = waiting(row.id);
    const label = startedByCos(row) ? "開始待ち" : "自動委任";
    if (item?.prerequisites.length && !item.creating)
      return (
        <CosPrerequisites
          label={label}
          total={item.after.length}
          prerequisites={item.prerequisites}
          onOpenSide={interactive ? openSide : undefined}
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
  /** 送信したあとの前提待ちが、まだ再開していない理由。 */
  const resumeWait = (
    item: NonNullable<ReturnType<typeof resuming>>,
    interactive: boolean,
  ) => (
    <>
      {item.prerequisites.length ? (
        <CosPrerequisites
          label="前提待ち"
          total={item.after.length}
          prerequisites={item.prerequisites}
          onOpenSide={interactive ? openSide : undefined}
        />
      ) : (
        <span>前提待ち · {item.reason ?? "まもなく再開します"}</span>
      )}
      <span className="text-muted-foreground">
        {item.failed
          ? "自動では送り直しません。依頼先の会話から続けてください。"
          : item.unverified
            ? "依頼先の会話を開くと、すぐに確認し直します。質問が無いと確認できたら、続きを一度だけ自動で送ります。"
            : "条件がそろうと、同じ会話に続きを一度だけ自動で送ります。"}
      </span>
      {item.note && (
        <span className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
          AI のメモ　{item.note}
        </span>
      )}
    </>
  );
  /** 条件がそろったら始まるように登録する。登録するだけで、始めるのはサーバ。 */
  const register = (row: Rows[number]) =>
    void configure(
      {
        kind: "add",
        requestId: row.id,
        after: prerequisite(row),
        revision: row.revision,
        worktree: usesWorktree(row),
      },
      [row],
    );
  // 失敗した提案は登録できないので、再試行だけを出す
  const canRegister = (row: Rows[number]) =>
    !!auto && !row.chatId && !waiting(row.id) && !row.error;
  /** 「開始」を押すと、前提の完了後に始まるように登録する提案か。 */
  const startsAfter = (row: Rows[number]) =>
    canRegister(row) && !isMissing(row) && !!unmet(row);
  const unmetText = (row: Rows[number]) =>
    unmet(row) && `${isMissing(row) ? "" : "前提が未完了 · "}${unmet(row)}`;
  const lead = (row: Rows[number]): CosLead => {
    const { title } = row.proposal;
    const wait = resuming(row);
    // 承認待ち・入力待ち・エラーなどは、前提待ちより先に担当の状態を示す
    // 同じ担当に新しい依頼があるときは、担当の状態はそちらに示す
    // タスクが完了していれば、前提待ちが残っていても完了を示す
    const shown =
      row.taskStatus !== "done" &&
      (!latest.includes(row) ||
        (row.report?.state === "回答終了" && !row.report.paused));
    const tipOf = (worker: string) =>
      `会話の状態: ${worker}、タスクの状態: ${actionState(row.taskStatus, null).task}`;
    if (wait?.failed && shown) {
      const label = "前提の完了後に再開できませんでした";
      return {
        icon: <TriangleAlert className="text-destructive" aria-hidden />,
        label,
        tip: tipOf(label),
      };
    }
    if (wait?.unverified && shown) {
      const label = "質問の有無を確認できず、再開を保留中";
      return {
        icon: (
          <TriangleAlert
            className="text-amber-700 dark:text-amber-400"
            aria-hidden
          />
        ),
        label,
        tip: tipOf(label),
      };
    }
    if (wait && !wait.failed && shown) {
      const label = "前提の完了待ち（完了後に自動で再開）";
      return {
        icon: (
          <Hourglass
            className="text-muted-foreground motion-safe:animate-pulse"
            aria-hidden
          />
        ),
        label,
        tip: tipOf(label),
      };
    }
    if (row.chatId) {
      const { label, icon, worker } = actionState(
        row.taskStatus,
        latest.includes(row) ? row.report : null,
        row.routineWait,
      );
      return {
        icon,
        label,
        tip: tipOf(worker),
      };
    }
    const item = waiting(row.id);
    if (item) {
      const [label, icon] = item.creating
        ? [
            "worktree を作成中",
            <Loader2
              key="creating"
              className="text-muted-foreground motion-safe:animate-spin"
              aria-hidden
            />,
          ]
        : item.pausedChatId
          ? [
              "委任先の予約が一時停止中",
              <CirclePause
                key="paused"
                className="text-amber-700 dark:text-amber-400"
                aria-hidden
              />,
            ]
          : [
              "開始待ち",
              <Hourglass
                key="waiting"
                className="text-muted-foreground motion-safe:animate-pulse"
                aria-hidden
              />,
            ];
      return { icon, label: `「${title}」は${label}`, tip: label };
    }
    const problem =
      row.error || unmetText(row) || (usesWorktree(row) && baseErrors[row.id]);
    const tip = (action: string) => (
      <>
        {action}
        {problem && (
          <span className="block text-muted-foreground text-xs">{problem}</span>
        )}
      </>
    );
    if (row.error)
      return {
        icon: <RotateCcw className="text-destructive" aria-hidden />,
        label: `「${title}」の開始を再試行`,
        tip: tip("再試行"),
        disabled: running,
        onClick: () => void act([row]),
      };
    return startsAfter(row)
      ? {
          icon: <ClockPlus aria-hidden />,
          label: `「${title}」を前提の完了後に開始`,
          tip: tip("前提の完了後に開始"),
          disabled: running,
          onClick: () => register(row),
        }
      : {
          icon: <Play aria-hidden />,
          label: `「${title}」を開始`,
          tip: tip("開始"),
          disabled: running,
          onClick: () => void act([row]),
        };
  };
  const menuOf = (row: Rows[number]): DropdownMenuItem[] => {
    const show = (view: CosPanelView) => () => setPanel({ id: row.id, view });
    const wait = resuming(row);
    if (row.chatId)
      return [
        // 担当の会話を開く操作は、隣の「>」にある
        { label: "詳細", onSelect: show("detail") },
        ...(wait
          ? [
              {
                label: "前提待ちを取り消す",
                disabled: running,
                onSelect: () =>
                  void configure({
                    kind: "unwait",
                    requestId: row.id,
                    waitId: wait.waitId,
                  }),
              },
            ]
          : []),
      ];
    const missing = isMissing(row);
    return [
      // 開いている間に前提の状態が変わっても、登録が即時開始に入れ替わらないよう先頭に固定する
      ...(canRegister(row)
        ? [
            {
              label: "条件がそろったら開始",
              disabled: running || missing,
              ...(missing
                ? { title: "前提タスクが見つかりません。選び直してください" }
                : {}),
              onSelect: () => register(row),
            },
          ]
        : []),
      ...(startsAfter(row)
        ? [
            {
              label: "完了を待たずに今すぐ開始",
              disabled: running,
              onSelect: () => void act([row]),
            },
          ]
        : []),
      ...(waiting(row.id)
        ? [
            {
              label: startedByCos(row) ? "開始を取り消す" : "自動委任を解除",
              disabled: running,
              onSelect: () =>
                void configure({ kind: "remove", requestId: row.id }),
            },
          ]
        : []),
      ...(waiting(row.id)?.pausedChatId
        ? [{ label: "予約を確認", onSelect: show("queue") }]
        : []),
      { label: "詳細", onSelect: show("detail") },
      {
        label: "履歴",
        disabled: !row.changes.length,
        ...(row.changes.length
          ? {}
          : { title: "CoS による書き換えはありません" }),
        onSelect: show("history"),
      },
      {
        label: "削除",
        separatorBefore: true,
        disabled: running,
        onSelect: () => void act([row], true),
      },
    ];
  };
  /** 提案の作業場所。始める前なら選べる（interactive のときだけ）。 */
  const workplace = (row: Rows[number], interactive: boolean) => {
    const { workspace } = row.proposal;
    // 送信済みの依頼の作業場所は、担当の会話で確認できる
    if (row.chatId || (row.proposal.chat_id && !workspace)) return null;
    const registered = waiting(row.id);
    return (
      <>
        {registered && (
          <span className="text-muted-foreground">
            {workspace
              ? "作成済みの Git worktree で実装"
              : registered.worktree
                ? "別の Git worktree で実装（始まる時点の基点から作成）"
                : "環境のディレクトリで実装"}
          </span>
        )}
        {workspace ? (
          <span className="break-all text-muted-foreground">
            <span className="block">
              {workspace.branch} · {workspace.path}
            </span>
            <span className="block">
              基点　{workspace.ref.replace("refs/heads/", "")}（
              {workspace.commit.slice(0, 10)}）
            </span>
          </span>
        ) : (
          !registered && (
            <>
              {interactive ? (
                <label className="inline-flex items-center gap-1">
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={usesWorktree(row)}
                    onChange={(e) => selectWorktree(row, e.target.checked)}
                  />
                  別の Git worktree で実装
                </label>
              ) : (
                <span className="text-muted-foreground">
                  {usesWorktree(row)
                    ? "別の Git worktree で実装"
                    : "環境のディレクトリで実装"}
                </span>
              )}
              {usesWorktree(row) && baseErrors[row.id] && (
                <span className="text-destructive">
                  {baseErrors[row.id]}
                  チェックを外すと、環境のディレクトリで開始できます。
                </span>
              )}
            </>
          )
        )}
      </>
    );
  };
  /** 始める前の提案の前提タスク。登録済みなら待機理由に出る。 */
  const prerequisiteOf = (row: Rows[number], interactive: boolean) => {
    if (!auto || row.chatId) return null;
    const selected = prerequisite(row);
    const shown =
      !waiting(row.id) &&
      (!row.error ||
        afterKey(row) in after ||
        initialAfter(row).length > 0 ||
        row.after.length > 0);
    const select = (ids: string[]) =>
      setAfter({ ...after, [afterKey(row)]: ids });
    const nameOf = (id: string) => choice(id)?.name ?? "見つからないタスク";
    return (
      <>
        {shown &&
          (interactive ? (
            <div className="flex flex-col gap-1">
              <label>
                前提タスク{" "}
                <select
                  className="max-w-52"
                  disabled={running}
                  value=""
                  onChange={(e) => {
                    if (e.target.value) select([...selected, e.target.value]);
                  }}
                >
                  <option value="">
                    {selected.length ? "追加…" : "なし（選ぶと追加）"}
                  </option>
                  {auto.choices
                    .filter(
                      (t) =>
                        !t.archived &&
                        t.id !== row.taskId &&
                        !selected.includes(t.id),
                    )
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </select>
              </label>
              {selected.length > 0 && (
                <ul
                  aria-label="選んだ前提タスク"
                  className="flex flex-col gap-1"
                >
                  {selected.map((id) => (
                    <li key={id} className="flex items-center gap-1">
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        {nameOf(id)}
                      </span>
                      {choice(id) && !choice(id)?.unmet && (
                        <span className="shrink-0 text-muted-foreground">
                          （完了）
                        </span>
                      )}
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-5 shrink-0"
                        disabled={running}
                        aria-label={`前提タスク「${nameOf(id)}」を外す`}
                        onClick={(e) => {
                          // ボタンが消えても、Esc で閉じられるように欄へフォーカスを移す
                          e.currentTarget
                            .closest<HTMLElement>("[role=dialog]")
                            ?.focus();
                          select(selected.filter((s) => s !== id));
                        }}
                      >
                        <X aria-hidden />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <span className="[overflow-wrap:anywhere]">
              {`前提タスク: ${selected.map(nameOf).join("、") || "なし"}`}
            </span>
          ))}
        {!waiting(row.id) && unmet(row) && (
          <span className="text-amber-700 dark:text-amber-400">
            {unmetText(row)}
          </span>
        )}
        {row.proposal.after_reason && sameIds(selected, row.after) && (
          <span className="text-muted-foreground">
            前提の理由　{row.proposal.after_reason}
          </span>
        )}
      </>
    );
  };
  /** 行に出さない状態・理由・依頼先。interactive は、固定して開いた欄で選択やリンクを使えるとき。 */
  const detail = (row: Rows[number], interactive: boolean) => {
    const start = startedByCos(row);
    const report = latest.includes(row) ? row.report : null;
    const registered = waiting(row.id);
    const state = row.chatId
      ? actionState(row.taskStatus, report, row.routineWait)
      : null;
    const wait = resuming(row);
    return (
      <>
        {wait && resumeWait(wait, interactive)}
        {state ? (
          <>
            <span className="font-medium">
              {`会話の状態: ${state.worker}`}
              {report?.state === "回答終了" &&
                row.taskStatus !== "done" &&
                "（タスクは完了していません）"}
            </span>
            <span className="font-medium">{`タスクの状態: ${state.task}`}</span>
            {row.routineWait && (
              <span className="[overflow-wrap:anywhere]">
                {`ルーティン「${row.routineWait.name}」で実行条件を確認しています。次の確認: ${new Date(
                  row.routineWait.nextRunAt,
                ).toLocaleString("ja-JP", {
                  month: "numeric",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}`}
              </span>
            )}
          </>
        ) : registered ? (
          waitingReason(row, interactive)
        ) : (
          <span className="font-medium">
            {`状態: ${
              row.error
                ? "開始に失敗"
                : startsAfter(row)
                  ? "前提の完了待ち（未登録）"
                  : "未開始"
            }`}
          </span>
        )}
        {report?.state === "回答終了" && (
          <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {report.summary || "依頼先の会話で回答を確認してください"}
          </span>
        )}
        {report?.paused && (
          <span className="text-amber-700 dark:text-amber-400">
            予約が一時停止中のため、再開するまで送られません。依頼先の会話を開き、予約の内容を確かめてから再開してください。
          </span>
        )}
        {registered?.pausedChatId && (
          <span className="text-amber-700 dark:text-amber-400">
            委任先の予約が止まっているため、再開するまで始まりません。「…」の「予約を確認」で内容を確かめてから再開してください。
          </span>
        )}
        <span className="text-muted-foreground">
          {row.taskName}
          {!row.taskId ? "（新規タスク）" : ""} ·{" "}
          {row.chatName ||
            (row.proposal.chat_id ? "既存スレッド" : "新規スレッド")}
        </span>
        {row.error && <span className="text-destructive">{row.error}</span>}
        {start && (
          <span>
            <span className="block font-medium text-primary">
              CoS が開始を登録
            </span>
            根拠にしたあなたの発言「{start.quote}」
          </span>
        )}
        {!row.chatId && !registered && (
          <>
            {row.proposal.startHeld && (
              <span className="text-amber-700 dark:text-amber-400">
                {row.proposal.startHeld}、CoS
                が登録した開始を確認待ちに戻しました。
              </span>
            )}
            <AutoReleasedNote proposal={row.proposal} />
          </>
        )}
        {prerequisiteOf(row, interactive)}
        {workplace(row, interactive)}
        {!interactive && !row.chatId && !registered && (
          <span className="text-muted-foreground">
            名前を押すと、前提タスクや作業場所を選べます。
          </span>
        )}
      </>
    );
  };
  const panelOf = (row: Rows[number], view: CosPanelView) =>
    view === "detail" ? (
      detail(row, true)
    ) : view === "queue" ? (
      pausedQueue(row)
    ) : (
      <>
        {!waiting(row.id) && <AutoReleasedNote proposal={row.proposal} />}
        <ProposalChanges changes={row.changes} />
      </>
    );
  const item = (row: Rows[number]) => {
    const requested = panel?.id === row.id ? panel.view : undefined;
    // 開いている間に対象が無くなった欄は出さない
    const view =
      (requested === "queue" && !waiting(row.id)?.pausedChatId) ||
      (requested === "history" && !row.changes.length)
        ? undefined
        : requested;
    return (
      <CosActionRow
        key={row.id}
        id={row.id}
        title={row.proposal.title}
        chatId={row.chatId}
        lead={lead(row)}
        needsResume={
          row.chatId
            ? latest.includes(row) && !!row.report?.paused
            : !!waiting(row.id)?.pausedChatId
        }
        highlighted={!!row.chatId && moved.includes(row.id)}
        onOpenSide={openSide}
        menu={menuOf(row)}
        preview={detail(row, false)}
        view={view}
        onView={(next) => setPanel(next && { id: row.id, view: next })}
        panel={view && panelOf(row, view)}
      />
    );
  };
  // 判断を待つ提案を上に置き、開始済みの依頼を同じ一覧の下に続ける
  const listed = [
    ...proposals,
    ...rows.filter(
      (row) => delegated.includes(row) || finishedRows.includes(row),
    ),
  ];
  return (
    <div className="flex max-h-[35vh] flex-col gap-2 text-sm empty:hidden">
      {headerSlot &&
        rows.length > 0 &&
        createPortal(
          <span className="whitespace-nowrap text-xs font-medium text-muted-foreground">
            進行中 {active}件
          </span>,
          headerSlot,
        )}
      {(listed.length > 0 || withdrawn.length > 0 || done.length > 0) && (
        <section
          ref={sectionRef}
          aria-label="CoSの推奨アクション"
          className="flex min-h-0 flex-col gap-2 rounded-lg border bg-muted/20 p-3"
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={listId}
              className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm outline-none hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => {
                setPanel(undefined);
                setOpen(!open);
              }}
            >
              <ChevronRight
                aria-hidden
                className={cn(
                  "size-4 text-muted-foreground transition-transform",
                  open && "rotate-90",
                )}
              />
              <Sparkles className="size-4" aria-hidden />
              推奨アクション
            </button>
            {listed.length > 0 && (
              <HelpTooltip label="推奨アクション">
                再生のアイコンを押すと、すぐに始めます。前提タスクが未完了なら時計のアイコンになり、完了後に始まるように登録します。各行の「…」の「条件がそろったら開始」も自動委任に登録し、前提タスクの完了、作業場所や同時実行数の空き、利用枠などの条件がそろうと自動で始めます。始まる前なら取り消せます。前提タスクは複数選べ、全部の完了を待ちます。開始した会話が別のタスクの完了を待つときは「前提の完了待ち」になり、そろうと同じ会話で続きを一度だけ自動で再開します（「…」から取り消せます）。前提タスクと作業場所は、名前を押すと選べます。開始したものは下に並び、名前を押すと依頼先の会話を開きます。件数は会話ごとに、今の状態で数えます。開始したタスクは「進行中」になり（保留のタスクを除く）、完了や要確認には
                AI
                が変えます。開始したものの印は会話の状態で、動いている間だけ回ります。回答が終わっただけでは吹き出しのままで、タスクを完了にするとチェックを短く出してから一覧から外れます。外れたものと
                CoS
                が取り下げた提案は、見出しの「…」の「完了・取り下げ履歴」で確かめられます。
                {auto && (proposals.length > 0 || auto.resumes.length > 0) && (
                  <span className="mt-2 block">
                    {cosWaiting
                      ? "選んだ提案と、CoS が開始を登録した提案を自動で開始します。"
                      : "選んだ提案のみ自動で開始します。"}
                    全停止すると、開始した会話の前提待ちも取り消します。実行中の作業は続きます。
                  </span>
                )}
              </HelpTooltip>
            )}
            <div
              data-cos-counts
              className="flex min-w-min flex-1 flex-wrap items-center gap-x-2 font-normal"
            >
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
            </div>
            {/* 狭い幅で入りきらなければ、枠からはみ出さずに次の行の右側へ送る */}
            <div data-cos-menu className="ml-auto flex items-center gap-2">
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
              <DropdownMenu
                label="推奨アクション全体の操作"
                icon={<Ellipsis aria-hidden />}
                triggerClassName="size-7"
                floating
                items={[
                  {
                    label: "完了・取り下げ履歴",
                    icon: <History aria-hidden />,
                    onSelect: () => {
                      setPanel(undefined);
                      setHistoryOpen(true);
                    },
                  },
                  ...(auto && (proposals.length > 0 || auto.resumes.length > 0)
                    ? [
                        {
                          label: "自動委任を全停止",
                          icon: <CircleStop aria-hidden />,
                          disabled: running || !stoppable,
                          ...(stoppable
                            ? running
                              ? {
                                  title: "ほかの操作が終わるまでお待ちください",
                                }
                              : {}
                            : {
                                title:
                                  "自動で開始・再開する予定の依頼はありません",
                              }),
                          onSelect: () => void configure({ kind: "stop" }),
                        },
                      ]
                    : []),
                ]}
              />
            </div>
          </div>
          <div role="status" className="sr-only">
            {movedRows.length > 0 &&
              `${
                movedRows.length === 1
                  ? `「${movedRows[0]?.proposal.title}」`
                  : `${movedRows.length}件のアクション`
              }を開始しました。`}
          </div>
          {/* 開始の知らせと一緒に読み直されないよう、完了した行だけを知らせる */}
          <div aria-live="polite" data-cos-finished className="sr-only">
            {finishedRows.map((row) => (
              <p key={row.id}>
                「{row.proposal.title}」のタスクが完了しました。
              </p>
            ))}
          </div>
          <div
            id={listId}
            hidden={!open}
            className="flex min-h-0 flex-col gap-2 overflow-auto"
          >
            {listed.length > 0 ? (
              <ul className="divide-y rounded-md border bg-background">
                {listed.map(item)}
              </ul>
            ) : (
              <p className="text-muted-foreground text-xs">
                今のアクションはありません。
              </p>
            )}
          </div>
          <CosActionHistory
            open={historyOpen}
            onOpenChange={(next) => {
              setHistoryOpen(next);
              if (!next) setRestoreError("");
            }}
            onCloseAutoFocus={(event) => {
              // メニューは閉じているので、開くのに使った「…」へ戻す
              event.preventDefault();
              sectionRef.current
                ?.querySelector<HTMLElement>(
                  '[data-cos-menu] [aria-haspopup="menu"]',
                )
                ?.focus();
            }}
            finished={history}
            withdrawn={withdrawn}
            disabled={running}
            error={restoreError}
            onRestore={(id) => void restore(id)}
            onOpenSide={
              openSide &&
              ((id) => {
                setHistoryOpen(false);
                openSide(id);
              })
            }
          />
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
