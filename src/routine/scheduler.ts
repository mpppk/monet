import { Result } from "@praha/byethrow";
import type { ChatService } from "../chat/chat-service.ts";
import { cosChatId, isCos } from "../chat/cos.ts";
import {
  ChatAlreadyRunningError,
  TooManyRunnersError,
} from "../chat/runner-registry.ts";
import { recordedErrorText } from "../chat/save-answer.ts";
import type { ThreadNoteData } from "../chat/thread-note.ts";
import type { ChatRepository } from "../db/chat-repository.ts";
import type { EnvironmentRepository } from "../db/environment-repository.ts";
import type { QueueRepository } from "../db/queue-repository.ts";
import type { RoutineRepository } from "../db/routine-repository.ts";
import type { ChatRow, RoutineRunRow } from "../db/schema.ts";
import type { patrolCos } from "./cos-patrol.ts";
import type { WatchCheckRunner } from "./watch.ts";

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
  appendNote,
  queue,
  dispatch,
  runWatchCheck,
  patrol,
  now = Date.now,
  ownerPid = process.pid,
  processExists = processIsRunning,
}: {
  repository: RoutineRepository;
  chats: Pick<ChatRepository, "createChat"> &
    Partial<Pick<ChatRepository, "getChat" | "getChatRow">>;
  chatService: Pick<ChatService, "send">;
  environments: Pick<EnvironmentRepository, "getEnvironment">;
  cwd: string;
  appendNote?: (
    chatId: string,
    data: ThreadNoteData,
  ) => Result.Result<{ written: boolean }, Error>;
  queue?: Pick<QueueRepository, "add">;
  dispatch?: (chatId: string) => void;
  runWatchCheck?: WatchCheckRunner;
  patrol?: (env: string, at: number) => ReturnType<typeof patrolCos>;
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

  /** 紐づけ先スレッドが有効（存在し、削除・アーカイブ・タスク管理スレッドではない）か確かめる。 */
  const resolveAvailableTarget = (
    targetChatId: string,
  ): ChatRow | undefined => {
    const found = chats.getChatRow?.(targetChatId);
    if (found === undefined || Result.isFailure(found)) return undefined;
    const chat = found.value;
    if (
      chat.archivedAt !== null ||
      chat.branchArchivedAt !== null ||
      chat.managesTaskId !== null
    ) {
      return undefined;
    }
    if (chat.groupId !== "" && chat.groupId !== chat.id) {
      const root = chats.getChatRow?.(chat.groupId);
      if (root === undefined || Result.isFailure(root)) return undefined;
      if (root.value.archivedAt !== null) return undefined;
    }
    return chat;
  };

  const buildPrompt = (run: RoutineRunRow): string => {
    const { settings } = run;
    if (!run.manual && settings.catchUp) {
      const date = new Intl.DateTimeFormat("ja-JP", {
        dateStyle: "full",
        timeStyle: "short",
        timeZone: settings.timeZone,
      });
      return `この回は ${date.format(run.scheduledAt)} の予定を ${date.format(run.createdAt)} に後から実行しています（${settings.timeZone}）。\n${settings.prompt}`;
    }
    return settings.prompt;
  };

  const startWatch = (run: RoutineRunRow, targetChat: ChatRow) => {
    const { id, settings } = run;
    const loadedRoutine = repository.get(run.routineId);
    if (Result.isFailure(loadedRoutine) || loadedRoutine.value === undefined) {
      finish(id, "failed", "監視ルーティンが見つかりません。");
      return;
    }
    const routine = loadedRoutine.value;
    const currentTime = now();
    if (routine.expiresAt !== null && currentTime >= routine.expiresAt) {
      repository.disable(routine.id);
      appendNote?.(targetChat.id, {
        kind: "watch_routine",
        title: `監視を終了しました（期限到達・${settings.name}）`,
        body: `監視期限に達したため、監視を自動停止しました（実行回数: ${routine.runCount}回）。`,
        sourceLabel: `監視ルーティン「${settings.name}」`,
        createdAt: new Date(currentTime).toISOString(),
      });
      finish(id, "skipped", "監視期限に達したため、監視を終了しました。");
      return;
    }
    if (routine.maxRuns !== null && routine.runCount >= routine.maxRuns) {
      repository.disable(routine.id);
      appendNote?.(targetChat.id, {
        kind: "watch_routine",
        title: `監視を終了しました（上限回数到達・${settings.name}）`,
        body: `最大チェック回数（${routine.maxRuns}回）に達したため、監視を自動停止しました。`,
        sourceLabel: `監視ルーティン「${settings.name}」`,
        createdAt: new Date(currentTime).toISOString(),
      });
      finish(
        id,
        "skipped",
        `最大チェック回数（${routine.maxRuns}回）に達したため、監視を終了しました。`,
      );
      return;
    }

    const linked = repository.linkChat(id, targetChat.id);
    if (Result.isFailure(linked)) {
      finish(id, "failed", linked.error.message);
      return;
    }
    if (runWatchCheck === undefined) {
      finish(id, "failed", "監視チェックを実行する機能が有効ではありません。");
      return;
    }

    const loadedHistory = chats.getChat?.(targetChat.id);
    const history =
      loadedHistory !== undefined && Result.isSuccess(loadedHistory)
        ? loadedHistory.value.messages
        : [];
    const envResult =
      settings.environmentId === null
        ? Result.succeed(null)
        : environments.getEnvironment(settings.environmentId);
    const envDirs =
      Result.isSuccess(envResult) && envResult.value !== null
        ? envResult.value.directories
        : [];
    const watchCwd = targetChat.cwd || envDirs[0] || cwd;
    const additionalDirectories = [
      ...new Set([...targetChat.additionalDirectories, ...envDirs.slice(1)]),
    ].filter((dir) => dir !== watchCwd);

    void runWatchCheck({
      routine,
      run,
      targetChat,
      history,
      cwd: watchCwd,
      additionalDirectories,
      prompt: buildPrompt(run),
    }).then(
      (result) => {
        if (Result.isFailure(result)) {
          finish(id, "failed", result.error.message);
          return;
        }
        const { met, summary, evidence } = result.value;
        const incremented = repository.incrementRunCount(run.routineId);
        const after =
          Result.isSuccess(incremented) && incremented.value !== undefined
            ? incremented.value
            : { ...routine, runCount: routine.runCount + 1 };
        const doneAt = now();

        if (met) {
          repository.disable(run.routineId);
          const body =
            evidence !== undefined && evidence.trim() !== ""
              ? `${summary}\n\n${evidence.trim()}`
              : summary;
          appendNote?.(targetChat.id, {
            kind: "watch_routine",
            title: `監視の条件を達成しました（${settings.name}）`,
            body,
            sourceLabel: `監視ルーティン「${settings.name}」`,
            createdAt: new Date(doneAt).toISOString(),
          });
          finish(id, "succeeded", `条件達成: ${summary}`);
          return;
        }

        const hitMaxRuns =
          after.maxRuns !== null && after.runCount >= after.maxRuns;
        const hitExpiry =
          after.expiresAt !== null &&
          (after.nextRunAt === null ||
            after.nextRunAt > after.expiresAt ||
            doneAt >= after.expiresAt);
        if (hitMaxRuns || hitExpiry) {
          repository.disable(run.routineId);
          const limitReason = hitMaxRuns
            ? `最大チェック回数（${after.maxRuns}回）に達したため、監視を自動停止しました。`
            : `監視期限に達したため、監視を自動停止しました（実行回数: ${after.runCount}回）。`;
          appendNote?.(targetChat.id, {
            kind: "watch_routine",
            title: `監視を終了しました（${hitMaxRuns ? "上限回数到達" : "期限到達"}・${settings.name}）`,
            body: `${limitReason}\n\n最後の確認結果: ${summary}`,
            sourceLabel: `監視ルーティン「${settings.name}」`,
            createdAt: new Date(doneAt).toISOString(),
          });
          finish(
            id,
            "succeeded",
            `条件未達成（上限到達により監視終了）: ${summary}`,
          );
          return;
        }

        // 条件未達成かつ継続: 元スレッドの会話履歴や未読状態は一切変えない。
        finish(id, "succeeded", `条件未達成（継続）: ${summary}`);
      },
      (error) => {
        finish(
          id,
          "failed",
          error instanceof Error ? error.message : String(error),
        );
      },
    );
  };

  const enqueueOnTarget = (
    runId: string,
    targetChatId: string,
    prompt: string,
  ): boolean => {
    if (queue === undefined) return false;
    const added = queue.add({
      chatId: targetChatId,
      id: runId,
      parts: [{ type: "text", text: prompt }],
    });
    if (Result.isFailure(added)) {
      finish(runId, "failed", added.error.message);
      return true;
    }
    dispatch?.(targetChatId);
    finish(
      runId,
      "succeeded",
      "実行先の会話が生成中のため、送信を予約しました。",
    );
    return true;
  };

  const startTargetNormal = (run: RoutineRunRow, targetChat: ChatRow) => {
    const { id, settings } = run;
    const linked = repository.linkChat(id, targetChat.id);
    if (Result.isFailure(linked)) {
      finish(id, "failed", linked.error.message);
      return;
    }
    const prompt = buildPrompt(run);
    if (
      (targetChat.status === "running" ||
        targetChat.status === "awaiting_approval") &&
      enqueueOnTarget(id, targetChat.id, prompt)
    ) {
      return;
    }
    const model =
      settings.model === "default" ? targetChat.model : settings.model;
    const generated = chatService.send({
      chatId: targetChat.id,
      model,
      message: {
        id,
        role: "user",
        parts: [{ type: "text", text: prompt }],
      },
    });
    if (Result.isFailure(generated)) {
      if (
        (generated.error instanceof ChatAlreadyRunningError ||
          generated.error instanceof TooManyRunnersError) &&
        enqueueOnTarget(id, targetChat.id, prompt)
      ) {
        return;
      }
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
        finish(id, "failed", recordedErrorText(failure.errorText));
      } else finish(id, "succeeded", null);
    });
  };

  const start = (run: RoutineRunRow) => {
    const { id, settings } = run;
    running.add(id);

    // 既存スレッドに紐づくルーティン（#852）
    if (settings.targetChatId != null) {
      const targetChat = resolveAvailableTarget(settings.targetChatId);
      if (targetChat === undefined) {
        repository.disable(run.routineId);
        finish(
          id,
          "skipped",
          "紐づけ先のスレッドが削除またはアーカイブされたため、ルーティンを停止しました。",
        );
        return;
      }
      if (isCos(targetChat) || settings.mode === "patrol") {
        const env = settings.environmentId;
        if (
          !env ||
          !isCos(targetChat) ||
          env !== targetChat.environmentId ||
          targetChat.id !== cosChatId(env)
        ) {
          finish(id, "failed", "実行先のCoSと環境が一致しません。");
          return;
        }
        if (settings.mode === "patrol") {
          const linked = repository.linkChat(id, targetChat.id);
          if (Result.isFailure(linked) || !patrol) {
            finish(id, "failed", "見回りを開始できませんでした。");
            return;
          }
          try {
            const result = patrol(env, now());
            if (Result.isFailure(result))
              finish(id, "failed", result.error.message);
            else
              finish(
                id,
                result.value.ok ? "succeeded" : "failed",
                result.value.detail,
              );
          } catch {
            finish(id, "failed", "見回り中にエラーが発生しました。");
          }
          return;
        }
      }
      if (settings.mode === "watch") {
        startWatch(run, targetChat);
        return;
      }
      startTargetNormal(run, targetChat);
      return;
    }

    if (settings.mode === "patrol") {
      finish(id, "failed", "実行先のCoSがありません。");
      return;
    }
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
    const prompt = buildPrompt(run);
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
        finish(id, "failed", recordedErrorText(failure.errorText));
      } else finish(id, "succeeded", note);
    });
  };

  const stopExpiredWatches = (time: number) => {
    const expired = repository.expiredWatches(time);
    if (Result.isFailure(expired)) {
      console.warn(expired.error);
      return;
    }
    for (const routine of expired.value) {
      repository.disable(routine.id);
      if (routine.targetChatId !== null) {
        const target = resolveAvailableTarget(routine.targetChatId);
        if (target !== undefined) {
          appendNote?.(target.id, {
            kind: "watch_routine",
            title: `監視を終了しました（期限到達・${routine.name}）`,
            body: `監視期限に達したため、監視を自動停止しました（実行回数: ${routine.runCount}回）。`,
            sourceLabel: `監視ルーティン「${routine.name}」`,
            createdAt: new Date(time).toISOString(),
          });
        }
      }
    }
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
    stopExpiredWatches(time);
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
