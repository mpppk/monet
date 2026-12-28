import { ArrowUpRight, PanelRightOpen, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { notifyChatUpdated } from "../lib/chat-updates.ts";
import type { Delegation } from "../lib/conversation-graph.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { pathForChat } from "../lib/route.ts";
import { useColumnDocument } from "./column-window.tsx";
import { Button } from "./ui/button.tsx";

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
  const [loaded, setLoaded] = useState(false);
  const [auto, setAuto] =
    useState<Awaited<ReturnType<ApiClient["cos"]["automatic"]>>>(null);
  const [after, setAfter] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [savedId, setSavedId] = useState("");
  const [notice, setNotice] = useState("");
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
  // 依頼ごとに選び直した worktree の使用。無ければ環境の設定に合わせる。
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  // 表示中の基点。確認できなかったときは理由を入れる。
  const [bases, setBases] = useState<Record<string, Base | string>>({});
  const loadingBases = useRef(new Set<string>());
  const waiting = (id: string) => auto?.waiting.find((w) => w.id === id);
  /** これから worktree を作って始める提案か。既存の担当は今の作業場所のまま続ける。 */
  const usesWorktree = (row: Rows[number]) =>
    !row.chatId &&
    !row.proposal.chat_id &&
    !row.proposal.workspace &&
    (choices[row.id] ?? auto?.worktree ?? false);
  const forgetBase = (id: string) => setBases(({ [id]: _, ...rest }) => rest);
  const selectWorktree = (id: string, selected: boolean) => {
    setError("");
    setChoices((current) => ({ ...current, [id]: selected }));
    forgetBase(id);
  };
  const refresh = useCallback(async () => {
    const key = ++version.current;
    try {
      const [data, settings] = await Promise.all([
        api.cos.list({ id: chatId }),
        api.cos.automatic({ id: chatId }),
      ]);
      if (key !== version.current) return;
      setRows(data);
      setLoaded(true);
      setAuto(settings);
      // 解除・全停止のあとも登録時の選択をカードに残し、基点は確認し直す
      const registered = settings?.waiting ?? [];
      if (registered.length) {
        setChoices((current) => ({
          ...current,
          ...Object.fromEntries(registered.map((w) => [w.id, w.worktree])),
        }));
        setBases((current) =>
          Object.fromEntries(
            Object.entries(current).filter(
              ([id]) => !registered.some((w) => w.id === id),
            ),
          ),
        );
      }
      onDelegations?.(
        data.flatMap((row) =>
          row.chatId && row.report
            ? [
                {
                  sourceId: row.sourceId,
                  chatId: row.chatId,
                  state: row.report.state,
                  task: row.taskName || "タスク",
                  worker: row.chatName || row.proposal.title,
                },
              ]
            : [],
        ),
      );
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
  const unconfirmed = rows
    .filter(
      (row) => usesWorktree(row) && !waiting(row.id) && !(row.id in bases),
    )
    .map((row) => row.id)
    .join("\n");
  useEffect(() => {
    for (const id of unconfirmed.split("\n").filter(Boolean)) {
      if (loadingBases.current.has(id)) continue;
      loadingBases.current.add(id);
      void api.cos
        .preview({ id: chatId, requestId: id })
        .then((result) =>
          "base" in result && result.base
            ? result.base
            : (result.error ?? "Git の基点を確認できません。"),
        )
        .catch(() => "Git の基点を確認できません。")
        .then((base) => {
          loadingBases.current.delete(id);
          setBases((current) => ({ ...current, [id]: base }));
        });
    }
  }, [api, chatId, unconfirmed]);
  /** worktree を使う提案の基点が画面に出ているか。出ていなければ理由を示して始めない。 */
  const confirmed = (items: Rows) => {
    const row = items.find(
      (item) => usesWorktree(item) && typeof bases[item.id] !== "object",
    );
    if (!row) return true;
    setError(
      row.id in bases
        ? `「${row.proposal.title}」の worktree の基点を確認できないため開始しませんでした。「別の Git worktree で実装」のチェックを外すと、環境のディレクトリで開始できます。`
        : "worktree の基点を確認しています。表示されてから、もう一度お試しください。",
    );
    return false;
  };
  const act = async (items: Rows, dismiss = false) => {
    setRunning(true);
    setError("");
    try {
      if (!dismiss && !confirmed(items)) return;
      for (const row of items) {
        const shown = bases[row.id];
        const base =
          !dismiss && usesWorktree(row) && typeof shown === "object"
            ? shown
            : undefined;
        const result = await api.cos.act({
          id: chatId,
          requestId: row.id,
          dismiss,
          ...(base ? { base } : {}),
        });
        if (result.error) {
          setError(
            `${row.proposal.title}を開始できませんでした。${result.error}`,
          );
          // 基点が進んでいたときは、今の基点を表示し直して確認してもらう
          if (base) forgetBase(row.id);
        }
      }
    } catch {
      setError("通信に失敗しました。送信状況を確認してください。");
    } finally {
      await refresh();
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
      if (!(await api.cos.configure({ id: chatId, change })))
        setError("対象の提案と前提タスクを確認してください。");
      await refresh();
    } catch {
      setError("自動委任の設定を更新できませんでした。");
    } finally {
      setRunning(false);
    }
  };
  if (!rows.length && !error) return null;
  // 前の依頼で保留した作業を、新しい依頼と一緒に送らない。
  const pending = rows.filter(
    (row) =>
      !row.chatId && !waiting(row.id) && row.questionId === rows[0]?.questionId,
  );
  // 同じ担当への追加指示では、最新の依頼にだけ現在の結果を表示する。
  const latest = rows.filter(
    (row, index) =>
      row.chatId &&
      rows.findIndex((item) => item.chatId === row.chatId) === index,
  );
  const active = latest.filter(
    (row) =>
      row.report &&
      ["生成中", "承認待ち", "入力待ち", "予約中"].includes(row.report.state),
  ).length;
  const counter = (
    <span className="whitespace-nowrap text-xs font-medium text-muted-foreground">
      進行中 {active}件
    </span>
  );
  return (
    <section
      aria-label="CoSの推奨アクション"
      className="flex max-h-[35vh] flex-col gap-2 overflow-auto rounded-lg border bg-muted/20 p-3 text-sm"
    >
      <div className="flex items-center gap-2 font-medium">
        <Sparkles className="size-4" aria-hidden />
        推奨アクション
        {headerSlot ? createPortal(counter, headerSlot) : counter}
        {pending.length > 1 && (
          <Button
            size="sm"
            className="ml-auto"
            disabled={running}
            onClick={() => void act(pending)}
          >
            まとめて開始（{pending.length}件）
          </Button>
        )}
      </div>
      {auto && rows.some((row) => !row.chatId) && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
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
      {rows.map((row) => (
        <div
          key={row.id}
          className="flex flex-wrap items-start gap-x-2 gap-y-1 rounded-md border bg-background px-3 py-2"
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
                      {row.report.summary ||
                        "担当の会話で回答を確認してください"}
                    </span>
                  )}
                </span>
              )}
              {row.error && (
                <span className="block text-xs text-destructive">
                  {row.error}
                </span>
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
              onClick={() => void act([row])}
            >
              {row.error ? "再試行" : "開始"}
            </Button>
          )}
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
          {auto && !row.chatId && (
            <div className="flex w-full flex-wrap items-center gap-2 text-xs">
              {waiting(row.id) ? (
                <>
                  <span>
                    自動委任 ·{" "}
                    {waiting(row.id)?.creating
                      ? "worktree を作成中"
                      : (waiting(row.id)?.reason ?? "開始待ち")}
                  </span>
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
                    自動委任を解除
                  </Button>
                </>
              ) : (
                !row.error && (
                  <>
                    <label>
                      前提タスク{" "}
                      <select
                        className="max-w-52"
                        value={after[row.id] ?? ""}
                        onChange={(e) =>
                          setAfter({ ...after, [row.id]: e.target.value })
                        }
                      >
                        <option value="">なし</option>
                        {auto.choices
                          .filter((t) => t.id !== row.taskId)
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={running}
                      onClick={() => {
                        if (confirmed([row]))
                          void configure({
                            kind: "add",
                            requestId: row.id,
                            after: after[row.id] || null,
                            worktree: usesWorktree(row),
                          });
                      }}
                    >
                      この提案を自動委任
                    </Button>
                  </>
                )
              )}
            </div>
          )}
          {row.proposal.workspace ? (
            <div className="w-full break-all text-muted-foreground text-xs">
              {row.proposal.workspace.branch} · {row.proposal.workspace.path}
              <span className="block">
                基点　{row.proposal.workspace.ref.replace("refs/heads/", "")}（
                {row.proposal.workspace.commit.slice(0, 10)}）
              </span>
            </div>
          ) : (
            !row.chatId &&
            !waiting(row.id) &&
            !row.proposal.chat_id && (
              <div className="w-full break-words text-xs">
                <label className="inline-flex items-center gap-1">
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={usesWorktree(row)}
                    onChange={(e) => selectWorktree(row.id, e.target.checked)}
                  />
                  別の Git worktree で実装
                </label>
                {usesWorktree(row) && <BaseNote base={bases[row.id]} />}
              </div>
            )
          )}
        </div>
      ))}
      {error && (
        <div role="alert" className="text-destructive">
          {error}
        </div>
      )}
    </section>
  );
}

/** 手動で始めるときに使う基点と、確認できないときの理由。 */
function BaseNote({ base }: { base: Base | string | undefined }) {
  if (base === undefined)
    return <p className="text-muted-foreground">基点を確認しています…</p>;
  if (typeof base === "string")
    return (
      <p className="text-destructive">
        {base}
        チェックを外すと、環境のディレクトリで開始できます。
      </p>
    );
  return (
    <p className="text-muted-foreground">
      開始時に {base.root} の {base.ref.replace("refs/heads/", "")}（
      {base.commit.slice(0, 10)}
      ）から専用ブランチを作成します。未コミットの変更は含みません。自動委任では、始まる時点の最新のコミットを使います。
    </p>
  );
}
