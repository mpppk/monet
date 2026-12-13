import { Result } from "@praha/byethrow";
import type { ChatService } from "../chat/chat-service.ts";
import type { ChatRepository } from "../db/chat-repository.ts";
import type { EnvironmentRepository } from "../db/environment-repository.ts";
import type { RoutineRepository } from "../db/routine-repository.ts";
import type { RoutineRunRow } from "../db/schema.ts";

const POLL_MS = 1000;
const ALLOWED_DELAY_MS = 5000;

const processIsRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

export const createRoutineScheduler = ({
  repository,
  chats,
  chatService,
  environments,
  cwd,
  now = Date.now,
  ownerPid = process.pid,
  processExists = processIsRunning,
}: {
  repository: RoutineRepository;
  chats: Pick<ChatRepository, "createChat">;
  chatService: Pick<ChatService, "send">;
  environments: Pick<EnvironmentRepository, "getEnvironment">;
  cwd: string;
  now?: () => number;
  ownerPid?: number;
  processExists?: (pid: number) => boolean;
}) => {
  const running = new Set<string>();
  const outcomes = new Map<
    string,
    {
      status: "skipped" | "succeeded" | "failed" | "interrupted";
      detail: string | null;
      pid: number;
    }
  >();
  const startedAt = now();
  const finish = (
    runId: string,
    status: "skipped" | "succeeded" | "failed" | "interrupted",
    detail: string | null,
    pid = ownerPid,
  ) => {
    const saved = repository.finish(runId, pid, status, detail);
    if (Result.isFailure(saved)) {
      console.warn(saved.error);
      outcomes.set(runId, { status, detail, pid });
      return;
    }
    outcomes.delete(runId);
    if (pid === ownerPid) running.delete(runId);
  };

  const start = (run: RoutineRunRow) => {
    const { id, settings } = run;
    running.add(id);
    let destination: string | undefined;
    let note: string | null = null;
    if (settings.continueThread) {
      const last = repository.lastDestination(run.routineId);
      if (Result.isFailure(last)) {
        finish(id, "failed", last.error.message);
        return;
      }
      const previous = last.value;
      const chat = previous?.chat;
      if (!previous?.settings.continueThread)
        note = "同じスレッドで続けるため、新しいスレッドを作成しました。";
      else if (!chat || chat.archivedAt || chat.branchArchivedAt)
        note =
          "前のスレッドが削除またはアーカイブされたため、新しいスレッドを作成しました。";
      else if (
        chat.environmentId !== settings.environmentId ||
        chat.agent !== "claude-code"
      )
        note = "環境または AI が変わったため、新しいスレッドを作成しました。";
      else if (
        chat.status === "running" ||
        chat.status === "awaiting_approval"
      ) {
        finish(
          id,
          "skipped",
          chat.status === "running"
            ? "実行先の会話が生成中です。"
            : "実行先の会話が承認待ちです。",
        );
        return;
      } else destination = chat.id;
    }
    const chatId = destination ?? id;
    const linked = repository.linkChat(id, chatId);
    if (Result.isFailure(linked)) {
      finish(id, "failed", linked.error.message);
      return;
    }
    let prompt = settings.prompt;
    if (!run.manual && settings.catchUp) {
      const date = new Intl.DateTimeFormat("ja-JP", {
        dateStyle: "full",
        timeStyle: "short",
        timeZone: settings.timeZone,
      });
      prompt = `この回は ${date.format(run.scheduledAt)} の予定を ${date.format(run.createdAt)} に後から実行しています（${settings.timeZone}）。\n${prompt}`;
    }
    const generated = Result.pipe(
      settings.environmentId === null
        ? Result.succeed(null)
        : environments.getEnvironment(settings.environmentId),
      Result.andThen((environment) =>
        destination
          ? Result.succeed(undefined)
          : Result.pipe(
              chats.createChat({
                id,
                title: settings.name,
                cwd: environment?.directories[0] ?? cwd,
                environmentId: settings.environmentId,
                agent: "claude-code",
                model: settings.model,
              }),
              Result.map(() => undefined),
            ),
      ),
      Result.andThen(() =>
        chatService.send({
          chatId,
          model: settings.model,
          message: {
            // 実行履歴からこの回の質問を開く。
            id,
            role: "user",
            parts: [{ type: "text", text: prompt }],
          },
        }),
      ),
    );
    if (Result.isFailure(generated)) {
      finish(id, "failed", generated.error.message);
      return;
    }
    const runner = generated.value;
    runner.onFinish(() => {
      const chunks = runner.snapshot();
      const failure = chunks.find((chunk) => chunk.type === "error");
      if (runner.aborted || chunks.some((chunk) => chunk.type === "abort")) {
        finish(id, "interrupted", "実行が中断されました。");
      } else if (failure !== undefined) {
        finish(id, "failed", failure.errorText);
      } else finish(id, "succeeded", note);
    });
  };

  const reconcile = () => {
    const active = repository.active();
    if (Result.isFailure(active)) {
      console.warn(active.error);
      return;
    }
    for (const entry of active.value) {
      const pid = entry.ownerPid;
      if (pid === null && entry.manual) {
        // MCP が途中で終了した場合も、古い依頼を次の起動時に実行しない。
        if (now() - entry.createdAt >= ALLOWED_DELAY_MS) {
          const cancelled = repository.cancelPending(entry.id);
          if (Result.isFailure(cancelled)) console.warn(cancelled.error);
          continue;
        }
        const claimed = repository.claimManual(entry.id, ownerPid);
        if (Result.isFailure(claimed)) console.warn(claimed.error);
        else if (claimed.value) start(claimed.value);
        continue;
      }
      if (
        pid !== null &&
        (pid === ownerPid ? !running.has(entry.id) : !processExists(pid))
      ) {
        finish(
          entry.id,
          "interrupted",
          "monet の終了により実行が中断されました。",
          pid,
        );
      }
    }
  };

  const poll = () => {
    for (const [id, outcome] of outcomes) {
      finish(id, outcome.status, outcome.detail, outcome.pid);
    }
    reconcile();
    const time = now();
    for (;;) {
      const due = repository.due(time);
      if (Result.isFailure(due)) {
        console.warn(due.error);
        return;
      }
      if (due.value.length === 0) return;
      // 予約に失敗しても他の予定は処理し、同じ失敗の再試行は次の poll に任せる。
      let failed = false;
      for (const routine of due.value) {
        const at = routine.nextRunAt;
        if (at === null) continue;
        const dueWhenOffline = at < startedAt || time - at >= ALLOWED_DELAY_MS;
        const reserved = repository.reserve(
          routine,
          time,
          ownerPid,
          dueWhenOffline,
        );
        if (Result.isFailure(reserved)) {
          console.warn(reserved.error);
          failed = true;
          continue;
        }
        if (reserved.value?.status === "running") start(reserved.value);
      }
      if (failed) return;
    }
  };

  return {
    poll,
    begin: () => {
      poll();
      const timer = setInterval(poll, POLL_MS).unref();
      return () => clearInterval(timer);
    },
    runNow: (id: string) => {
      reconcile();
      const reserved = repository.runNow(id, now(), ownerPid);
      if (Result.isSuccess(reserved)) start(reserved.value);
      return reserved;
    },
    retry: (id: string) => {
      reconcile();
      const reserved = repository.retry(id, now(), ownerPid);
      if (Result.isSuccess(reserved)) start(reserved.value);
      return reserved;
    },
  };
};

export type RoutineScheduler = ReturnType<typeof createRoutineScheduler>;
