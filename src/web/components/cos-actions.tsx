import {
  ArrowUpRight,
  ChevronRight,
  PanelRightOpen,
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
import { pathForChat } from "../lib/route.ts";
import { cn } from "../lib/utils.ts";
import { useColumnDocument } from "./column-window.tsx";
import {
  ProposalChanges,
  WithdrawnProposals,
} from "./cos-proposal-changes.tsx";
import { Button } from "./ui/button.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

type Base = NonNullable<Parameters<ApiClient["cos"]["act"]>[0]["base"]>;
type Rows = Awaited<ReturnType<ApiClient["cos"]["list"]>>;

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
  const [savedId, setSavedId] = useState("");
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState(false);
  // 送信して「委任した作業」に移った依頼。自動委任や別の画面から送ったものも含む。
  const [moved, setMoved] = useState<string[]>([]);
  const unsent = useRef(new Set<string>());
  const delegatedRef = useRef<HTMLElement>(null);
  // この画面で開始している間は true。送信済みになった依頼を受け取ったら、移り先まで動かす。
  const follow = useRef(false);
  const [reveal, setReveal] = useState(0);
  const save = async (row: Rows[number], note: boolean) => {
    const report = row.report;
    if (!report?.answerId || !row.taskId) return;
    setRunning(true);
    setSavedId(row.id);
    setNotice("");
    try {
      if (note) {
        await api.wiki.create({
          taskId: row.taskId,
          title: row.proposal.title,
          body: report.answer,
          aliases: [],
        });
        setNotice("ノートに保存しました");
      } else if (
        await api.cos.saveProgress({
          id: chatId,
          requestId: row.id,
          answerId: report.answerId,
        })
      ) {
        setNotice("進捗メモに追加しました");
      } else setNotice("最新の回答を確認してから、もう一度お試しください。");
      onActivity?.();
    } catch {
      setNotice(
        note
          ? "ノートを保存できませんでした。Wiki の設定と同名のノートを確認してください。"
          : "進捗メモを保存できませんでした。",
      );
    } finally {
      setRunning(false);
    }
  };
  const version = useRef(0);
  const [bases, setBases] = useState<Record<string, Base | null>>({});
  const selectWorktree = async (row: Rows[number], selected: boolean) => {
    setError("");
    if (!selected) {
      setBases((current) => {
        const next = { ...current };
        delete next[row.id];
        return next;
      });
      return;
    }
    setBases((current) => ({ ...current, [row.id]: null }));
    setRunning(true);
    try {
      const result = await api.cos.preview({ id: chatId, requestId: row.id });
      if ("error" in result) setError(result.error ?? "基点を確認できません。");
      else setBases((current) => ({ ...current, [row.id]: result.base }));
    } catch {
      setError("Git の基点を確認できません。");
    } finally {
      setRunning(false);
    }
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
      const registered = new Set(settings?.waiting.map(({ id }) => id));
      setAfter((current) =>
        Object.fromEntries(
          Object.entries(current).filter(
            ([key]) => !registered.has(key.split(":")[0] ?? ""),
          ),
        ),
      );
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
    const focus = () => void refresh();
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
  // 書き換えで既存スレッドへの依頼になったら、前に選んだ worktree は使わない
  const usesWorktree = (row: Rows[number]) =>
    row.id in bases && !row.proposal.workspace && !row.proposal.chat_id;
  const act = async (items: Rows, dismiss = false) => {
    follow.current = !dismiss;
    setRunning(true);
    setError("");
    try {
      if (
        !dismiss &&
        items.some((row) => usesWorktree(row) && bases[row.id] === null)
      ) {
        setError("worktree の基点を確認できないため開始しませんでした。");
        return;
      }
      const errors: string[] = [];
      for (const row of items) {
        const base = usesWorktree(row) ? bases[row.id] : undefined;
        const result = await api.cos.act({
          id: chatId,
          requestId: row.id,
          dismiss,
          // 画面に出ている版。違う内容になっていたら、サーバが送信を断る
          revision: row.revision,
          ...(base ? { base } : {}),
        });
        if (result.error)
          errors.push(
            `${row.proposal.title}を${dismiss ? "見送りに" : "開始"}できませんでした。${result.error}`,
          );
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
  ) => {
    setRunning(true);
    setError("");
    try {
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
  const waiting = (id: string) => auto?.waiting.find((w) => w.id === id);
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
  const automatable = (row: Rows[number]) => !row.error && !usesWorktree(row);
  const ready = pending.filter((row) => !unmet(row));
  const { proposals, delegated, latest, active, counts } = splitCosRows(rows);
  const movedRows = delegated.filter((row) => moved.includes(row.id));
  const card = (row: Rows[number]) => (
    <div
      key={row.id}
      className={cn(
        "flex flex-wrap items-start gap-x-2 gap-y-1 rounded-md border bg-background px-3 py-2",
        row.chatId && moved.includes(row.id) && "border-primary/40",
      )}
    >
      <details className="min-w-0 flex-1 break-words">
        <summary className="cursor-pointer">
          <span>{row.proposal.title}</span>
          <span className="block text-muted-foreground text-xs">
            {row.taskName}
            {!row.taskId ? "（新規タスク）" : ""} ·{" "}
            {row.chatName ||
              (row.proposal.chat_id ? "既存スレッド" : "新規スレッド")}
          </span>
          {row.report && latest.includes(row) && (
            <span className="mt-1 block text-xs">
              <span className="font-medium text-primary">
                {row.report.state}
                {row.report.queued && row.report.state !== "予約中"
                  ? "・予約あり"
                  : ""}
              </span>
              {row.report.state === "回答終了" && (
                <span className="ml-2">
                  {row.report.summary || "担当の会話で回答を確認してください"}
                </span>
              )}
            </span>
          )}
          {row.error && (
            <span className="block text-xs text-destructive">{row.error}</span>
          )}
        </summary>
        <div className="mt-2 space-y-1 whitespace-pre-wrap">
          {row.report && latest.includes(row) && row.report.answer && (
            <div className="mb-3 border-b pb-2">
              <p className="mb-1 font-medium">担当の回答</p>
              <p>{row.report.answer}</p>
              {row.report.state === "回答終了" && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={running}
                    onClick={() => void save(row, false)}
                  >
                    進捗メモに追加
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={running}
                    onClick={() => void save(row, true)}
                  >
                    ノートに保存
                  </Button>
                </div>
              )}
              {savedId === row.id && notice && (
                <div role="status">{notice}</div>
              )}
            </div>
          )}
          <p>{row.proposal.prompt}</p>
          <p>背景　{row.proposal.background}</p>
          <p>出典　{row.proposal.sources}</p>
          <p>完了条件　{row.proposal.completion}</p>
          <p>対象外　{row.proposal.exclusions}</p>
        </div>
      </details>
      {row.chatId && onOpenSide && (
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          aria-label={`${row.proposal.title}をサイドチャットで開く`}
          onClick={() => row.chatId && onOpenSide(row.chatId)}
        >
          <PanelRightOpen />
        </Button>
      )}
      {row.chatId ? (
        <a
          href={pathForChat(row.chatId)}
          className="inline-flex items-center gap-1 text-xs hover:underline"
        >
          {row.report?.queued && row.queued ? "予約済み" : "送信済み"}
          <ArrowUpRight className="size-4" aria-hidden />
        </a>
      ) : (
        <Button
          disabled={running || !!waiting(row.id)}
          size="sm"
          variant="outline"
          aria-describedby={
            !waiting(row.id) && unmet(row)
              ? `cos-prerequisite-${row.id}`
              : undefined
          }
          onClick={() => void act([row])}
        >
          {row.error ? "再試行" : "開始"}
        </Button>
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
      <ProposalChanges row={row} waiting={!!waiting(row.id)} />
      {auto && !row.chatId && (
        <div className="flex w-full flex-wrap items-center gap-2 text-xs">
          {waiting(row.id) ? (
            <>
              <span>自動委任 · {waiting(row.id)?.reason ?? "開始待ち"}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={running}
                onClick={() =>
                  void configure({ kind: "remove", requestId: row.id })
                }
              >
                自動委任を解除
              </Button>
            </>
          ) : (
            <>
              {(automatable(row) ||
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
              {automatable(row) && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    running ||
                    (!!prerequisite(row) && !choice(prerequisite(row)))
                  }
                  onClick={() =>
                    void configure({
                      kind: "add",
                      requestId: row.id,
                      after: prerequisite(row) || null,
                      revision: row.revision,
                    })
                  }
                >
                  この提案を自動委任
                </Button>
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
              {row.proposal.workspace.branch} · {row.proposal.workspace.path}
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
                  checked={row.id in bases}
                  onChange={(e) => void selectWorktree(row, e.target.checked)}
                />
                別の Git worktree で実装
              </label>
              {bases[row.id] && (
                <p className="text-muted-foreground">
                  開始時に {bases[row.id]?.root} の{" "}
                  {bases[row.id]?.ref.replace("refs/heads/", "")}（
                  {bases[row.id]?.commit.slice(0, 10)}
                  ）から専用ブランチを作成します。未コミットの変更は含みません。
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
            // 委任した作業が多くても、判断待ちの欄がつぶれないようにする
            open && delegated.length > 0 ? "max-h-[20vh] shrink-0" : "min-h-0",
          )}
        >
          <div className="flex items-center gap-2 font-medium">
            <Sparkles className="size-4" aria-hidden />
            推奨アクション
            {pending.length > 1 && (
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                {ready.length < pending.length && (
                  <span className="font-normal text-muted-foreground text-xs">
                    前提が未完了の{pending.length - ready.length}件は含みません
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
          </div>
          {auto && proposals.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label>
                この環境の自動委任・同時実行上限{" "}
                <select
                  disabled={running}
                  value={auto.limit}
                  onChange={(e) =>
                    void configure({
                      kind: "limit",
                      limit: Number(e.target.value),
                    })
                  }
                >
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n} value={n}>
                      {n}件
                    </option>
                  ))}
                </select>
              </label>
              {auto.waiting.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={running}
                  onClick={() => void configure({ kind: "stop" })}
                >
                  自動委任を全停止
                </Button>
              )}
              <span className="text-muted-foreground">
                選んだ提案のみ自動で開始します。停止しても開始済みの作業は続きます。
              </span>
            </div>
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
          aria-label="委任した作業"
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
              <span className="font-medium">委任した作業</span>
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
            <HelpTooltip label="委任した作業">
              担当に送信した依頼です。件数は担当の会話ごとに、今の状態で数えます。回答が終わっても残り、タスクを完了にすると外れます。
            </HelpTooltip>
          </div>
          <div role="status" className="pl-6 text-primary text-xs">
            {movedRows.length > 0 &&
              `${
                movedRows.length === 1
                  ? `「${movedRows[0]?.proposal.title}」`
                  : `${movedRows.length}件の依頼`
              }を送信し、ここに移しました。`}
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
