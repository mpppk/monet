import { type FormEvent, useEffect, useState } from "react";
import {
  cloudThreadDisplayName,
  cloudThreadLinks,
} from "../../claude/cloud-thread.ts";
import type { EnvironmentDto, TaskDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";

type Thread = Awaited<ReturnType<ApiClient["cloudThreads"]["register"]>>;
type Detail = Awaited<ReturnType<ApiClient["cloudThreads"]["get"]>>;
const messageOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : "処理に失敗しました。";

export const CloudThreadDialog = ({
  api,
  environments,
  task,
  initialId,
  initialEnvironmentId,
  onClose,
}: {
  api: ApiClient;
  environments: EnvironmentDto[];
  task: TaskDto | undefined;
  initialId?: string | undefined;
  initialEnvironmentId?: string | undefined;
  onClose: () => void;
}) => {
  const [environmentId, setEnvironmentId] = useState(
    task?.environmentId ?? initialEnvironmentId ?? "",
  );
  const [threads, setThreads] = useState<Thread[]>([]);
  const [selected, setSelected] = useState(initialId);
  const [detail, setDetail] = useState<Detail>();
  const [session, setSession] = useState("");
  const [title, setTitle] = useState("");
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const taskId = task?.id ?? null;
  const scope = { environmentId, taskId };
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh is an explicit request to reload persisted records.
  useEffect(() => {
    let cancelled = false;
    if (!environmentId) return;
    setLoading(true);
    void api.cloudThreads
      .list({ environmentId, taskId })
      .then((rows) => {
        if (!cancelled) setThreads(rows);
      })
      .catch((cause) => {
        if (!cancelled) setError(messageOf(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, environmentId, taskId, refresh]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh is an explicit request to reload persisted records.
  useEffect(() => {
    if (!selected || !environmentId) return;
    let cancelled = false;
    void api.cloudThreads
      .get({ environmentId, taskId, id: selected })
      .then((value) => {
        if (!cancelled) setDetail(value);
      })
      .catch((cause) => {
        if (!cancelled) setError(messageOf(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [api, environmentId, taskId, selected, refresh]);
  const choose = (id: string | undefined) => {
    setSelected(id);
    setDetail(undefined);
    setQuestion("");
    setError("");
  };
  const register = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !environmentId) return;
    setError("");
    setBusy(true);
    try {
      const row = await api.cloudThreads.register({ ...scope, session, title });
      choose(row.id);
      setSession("");
      setTitle("");
      setRefresh((value) => value + 1);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !selected || !question.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api.cloudThreads.send({
        ...scope,
        id: selected,
        requestId: crypto.randomUUID(),
        question,
      });
      setQuestion("");
    } catch (cause) {
      // 通信途絶時も再送を誘導しない。記録・外部セッションを先に確認する。
      setQuestion("");
      setError(
        `送信結果を確認できませんでした。再送前にクラウド側を確認してください。 ${messageOf(cause)}`,
      );
    } finally {
      setBusy(false);
      setRefresh((value) => value + 1);
    }
  };
  const current = detail?.thread.id === selected ? detail : undefined;
  const pending =
    current?.sends.some((item) => item.status === "pending") ?? false;
  useEffect(() => {
    if (!pending || busy) return;
    const timer = setInterval(() => setRefresh((value) => value + 1), 2_000);
    return () => clearInterval(timer);
  }, [pending, busy]);
  const links =
    current === undefined
      ? undefined
      : cloudThreadLinks(
          current.thread.canonicalId ?? current.thread.sessionId,
        );
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title="クラウドスレッド"
      help="既存のClaude Codeクラウドセッションを登録します。monetはCLIの受付結果だけを記録し、回答・ツール実行・完了状態は取得しません。"
      className="max-w-3xl"
    >
      <p className="text-muted-foreground text-sm">
        回答はClaude Desktopまたはブラウザで確認してください。ローカルのClaude
        Codeセッションは作成しません。
      </p>
      {task && <p className="text-sm">所属タスク: {task.name}</p>}
      <label className="flex flex-col gap-1 text-sm">
        所属環境
        <select
          aria-label="所属環境"
          value={environmentId}
          disabled={busy || task !== undefined}
          className="rounded-md border bg-background p-2"
          onChange={(event) => {
            setEnvironmentId(event.target.value);
            setThreads([]);
            choose(undefined);
          }}
        >
          <option value="">環境を選択</option>
          {environments.map((env) => (
            <option key={env.id} value={env.id}>
              {env.name}
            </option>
          ))}
        </select>
      </label>
      {task && !environmentId && (
        <p role="alert" className="text-sm text-destructive">
          タスクに環境を設定してください。
        </p>
      )}
      {environmentId && (
        <div className="grid gap-4 sm:grid-cols-[minmax(10rem,1fr)_minmax(0,2fr)]">
          <section
            className="flex flex-col gap-2"
            aria-label="クラウドスレッド一覧"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-medium text-sm">登録済みスレッド</h3>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setRefresh((value) => value + 1)}
              >
                更新
              </Button>
            </div>
            {loading ? (
              <p className="text-muted-foreground text-sm">読み込み中…</p>
            ) : threads.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                登録済みスレッドはありません。
              </p>
            ) : (
              threads.map((row) => (
                <Button
                  key={row.id}
                  variant={row.id === selected ? "secondary" : "ghost"}
                  className="justify-start overflow-hidden"
                  disabled={busy}
                  onClick={() => choose(row.id)}
                >
                  <span className="truncate">
                    {cloudThreadDisplayName(row, threads)}
                  </span>
                </Button>
              ))
            )}
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => choose(undefined)}
            >
              新しい登録
            </Button>
          </section>
          {selected === undefined ? (
            <form
              className="flex flex-col gap-3 rounded-md border p-3"
              onSubmit={register}
            >
              <h3 className="font-medium text-sm">既存セッションを登録</h3>
              <label className="flex flex-col gap-1 text-sm">
                クラウドセッションURLまたはID
                <input
                  required
                  maxLength={512}
                  disabled={busy}
                  value={session}
                  onChange={(event) => setSession(event.target.value)}
                  placeholder="https://claude.ai/code/session_…"
                  className="rounded-md border bg-background p-2"
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                スレッド名（任意）
                <input
                  maxLength={200}
                  disabled={busy}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  className="rounded-md border bg-background p-2"
                />
              </label>
              <Button type="submit" disabled={busy || !session.trim()}>
                登録
              </Button>
            </form>
          ) : current === undefined ? (
            <p className="text-muted-foreground text-sm">
              送信記録を読み込み中…
            </p>
          ) : (
            <section
              className="flex min-w-0 flex-col gap-3 rounded-md border p-3"
              aria-label="クラウドスレッドの送信記録"
            >
              <h3 className="break-words font-medium">
                {current.thread.title}
              </h3>
              <div className="flex flex-wrap gap-2">
                {links && (
                  <a
                    className="text-sm underline"
                    href={links.browser}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    ブラウザで開く
                  </a>
                )}
                {links && current.thread.canonicalId && (
                  <a className="text-sm underline" href={links.desktop}>
                    Claude Desktopで開く
                  </a>
                )}
              </div>
              {!current.thread.canonicalId && (
                <p className="text-muted-foreground text-xs">
                  cse_のIDは、送信受付後にCLIから取得するsession_のIDでClaude
                  Desktopを開けます。
                </p>
              )}
              <div className="max-h-64 space-y-2 overflow-auto">
                {current.sends.length === 0 && (
                  <p className="text-muted-foreground text-sm">
                    まだ送信していません。
                  </p>
                )}
                {current.sends.map((item) => (
                  <article
                    key={item.id}
                    className="rounded-md border p-2 text-sm"
                  >
                    <div className="whitespace-pre-wrap break-words">
                      {item.question}
                    </div>
                    <div
                      className={
                        item.status === "failed" || item.status === "unknown"
                          ? "text-destructive"
                          : "text-muted-foreground"
                      }
                    >
                      {item.status === "submitted"
                        ? "送信受付済み（回答の完了は未確認）"
                        : item.status === "pending"
                          ? "送信確認中…"
                          : item.status === "failed"
                            ? "送信失敗"
                            : "送信結果不明"}
                    </div>
                    {item.reason && (
                      <p className="text-xs text-destructive">{item.reason}</p>
                    )}
                  </article>
                ))}
              </div>
              <form className="flex flex-col gap-2" onSubmit={send}>
                <label className="flex flex-col gap-1 text-sm">
                  クラウドへの質問
                  <textarea
                    required
                    maxLength={100000}
                    disabled={busy || pending}
                    value={question}
                    onChange={(event) => setQuestion(event.target.value)}
                    className="min-h-24 rounded-md border bg-background p-2"
                  />
                </label>
                <Button
                  type="submit"
                  disabled={busy || pending || !question.trim()}
                >
                  {busy || pending ? "送信確認中…" : "クラウドへ送信"}
                </Button>
              </form>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || pending}
                onClick={async () => {
                  if (
                    !window.confirm(
                      "monetの登録と送信記録を削除します。クラウド側のセッションは削除しません。",
                    )
                  )
                    return;
                  setBusy(true);
                  setError("");
                  try {
                    await api.cloudThreads.remove({ ...scope, id: selected });
                    choose(undefined);
                    setRefresh((value) => value + 1);
                  } catch (cause) {
                    setError(messageOf(cause));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                登録を解除
              </Button>
            </section>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </Dialog>
  );
};
