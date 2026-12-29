import { Result } from "@praha/byethrow";
import { and, eq, gt, isNull, lt } from "drizzle-orm";
import * as z from "zod";
import type { AgentStatuses } from "../agents/status.ts";
import { resolveAgentDefaults } from "../chat/agent-defaults.ts";
import type { ChatService } from "../chat/chat-service.ts";
import { isCos } from "../chat/cos.ts";
import { withSender } from "../chat/message-sender.ts";
import type { ChatRepository } from "../db/chat-repository.ts";
import type { EnvironmentRepository } from "../db/environment-repository.ts";
import type { Db } from "../db/index.ts";
import type { PreferencesRepository } from "../db/preferences-repository.ts";
import type { QueueRepository } from "../db/queue-repository.ts";
import { AGENT_IDS, threadRequests } from "../db/schema.ts";
import type { TaskRepository } from "../db/task-repository.ts";
import {
  type QueueResumeOutcome,
  type QueueResumeRequest,
  type QueueResumer,
  queueResumeRequest,
} from "./queue-resume.ts";

const prompt = z.string().trim().min(1).max(60000);
export const threadTarget = {
  thread_id: z.string().min(1),
  chat_id: z
    .string()
    .min(1)
    .optional()
    .describe("分岐した会話の ID。省略すると元の会話"),
};
export const threadStart = z.object({
  prompt,
  task_id: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  agent: z.enum(AGENT_IDS).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
});
export const threadSend = z.object({ ...threadTarget, prompt });
/** CoS からの直接の送信（#1237）。cos_chat_id はツールの入力には出さず、サーバが付ける。 */
const cosSend = threadSend.extend({ cos_chat_id: z.string().min(1) });
const requestSchema = z.union([
  threadSend.strict(),
  cosSend.strict(),
  threadStart.strict(),
]);
type Request = z.infer<typeof requestSchema>;
type Stored = NonNullable<typeof threadRequests.$inferSelect.result>;
type Answer = Exclude<Stored, { queues: unknown }>;
type Resumed = QueueResumeOutcome[] | { error: string };
/** messageId は、送る質問の id。呼び出し側で回答と対応づけるときに渡す。 */
type Submit = (input: Request, worktree?: string, messageId?: string) => Answer;
export type ThreadTools = {
  chats: Pick<ChatRepository, "getChat" | "getChatRow">;
  submit: (input: Request) => Answer | Promise<Answer>;
  /** 担当の予約の再開（CoS だけ）。 */
  resumeQueues?: (input: QueueResumeRequest) => Resumed | Promise<Resumed>;
};

export const findThread = (
  chats: ThreadTools["chats"],
  target: Pick<z.infer<typeof threadSend>, "thread_id" | "chat_id">,
) => {
  const chat = chats.getChatRow(target.chat_id ?? target.thread_id);
  if (
    Result.isFailure(chat) ||
    chat.value.groupId !== target.thread_id ||
    chat.value.managesTaskId !== null ||
    chat.value.wikiPageId !== null
  )
    return undefined;
  return chat.value;
};

export const createThreadSubmit =
  ({
    chats,
    tasks,
    environments,
    preferences,
    agents,
    chatService,
    queue,
    dispatch,
    cwd,
  }: {
    chats: ChatRepository;
    tasks: TaskRepository;
    environments: EnvironmentRepository;
    preferences: PreferencesRepository;
    agents: () => AgentStatuses;
    chatService: Pick<ChatService, "send" | "startInTask">;
    queue: QueueRepository;
    dispatch: (id: string) => void;
    cwd: string;
  }): Submit =>
  (input, worktree, messageId = crypto.randomUUID()) => {
    const message = {
      id: messageId,
      role: "user" as const,
      parts: [{ type: "text" as const, text: input.prompt }],
    };
    if ("thread_id" in input) {
      const chat = findThread(chats, input);
      if (!chat || chat.archivedAt || chat.branchArchivedAt)
        return { error: "送信できる会話が見つかりません。" };
      let parts: unknown[] = message.parts;
      if ("cos_chat_id" in input) {
        // 依頼を受け付けてから送るまでの間に、所属が変わっていることがある
        const cos = chats.getChatRow(input.cos_chat_id);
        const task =
          chat.taskId === null ? undefined : tasks.getTask(chat.taskId);
        if (
          Result.isFailure(cos) ||
          !isCos(cos.value) ||
          task === undefined ||
          Result.isFailure(task) ||
          task.value.archivedAt !== null ||
          task.value.environmentId !== cos.value.environmentId
        )
          return { error: "送信できる会話が見つかりません。" };
        parts = withSender(parts, { by: "cos", chatId: cos.value.id });
      }
      const added = queue.add({ chatId: chat.id, id: message.id, parts });
      if (Result.isFailure(added)) return { error: added.error.message };
      dispatch(chat.id);
      const items = queue.list(chat.id);
      return {
        thread_id: chat.groupId,
        chat_id: chat.id,
        queued:
          Result.isSuccess(items) &&
          items.value.some((m) => m.id === message.id),
      };
    }
    const loaded = preferences.runDefaults();
    if (Result.isFailure(loaded)) return { error: loaded.error.message };
    const defaults = loaded.value;
    const agent = input.agent ?? defaults.agent;
    const status = agents();
    const same = agent === defaults.agent;
    const settings = resolveAgentDefaults(
      {
        agent,
        model: input.model ?? (same ? defaults.model : "default"),
        effort:
          input.effort ??
          (same && (!input.model || input.model === defaults.model)
            ? defaults.effort
            : null),
        ...(same && defaults.fastMode === true ? { fastMode: true } : {}),
      },
      status,
    );
    if (Result.isFailure(settings)) return { error: settings.error };
    if (input.model && input.model !== settings.value.model)
      return { error: "指定したモデルは利用できません。" };
    const chatId = crypto.randomUUID();
    const params = { ...settings.value, chatId, message };
    if (input.task_id) {
      const task = tasks.getTask(input.task_id);
      if (Result.isFailure(task) || task.value.archivedAt)
        return { error: "利用できるタスクが見つかりません。" };
      const dirs = environments.directoriesOfTask(input.task_id);
      if (Result.isFailure(dirs)) return { error: dirs.error.message };
      const sent = chatService.startInTask({
        ...params,
        cwd: worktree ?? dirs.value?.[0] ?? cwd,
        taskId: input.task_id,
      });
      if (Result.isFailure(sent)) return { error: sent.error.message };
    } else {
      const env = preferences.defaultUnassignedEnvironmentId();
      if (Result.isFailure(env)) return { error: env.error.message };
      const found = env.value
        ? environments.getEnvironment(env.value)
        : undefined;
      if (found && Result.isFailure(found))
        return { error: found.error.message };
      const created = chats.createChat({
        ...settings.value,
        id: chatId,
        cwd: found?.value.directories[0] ?? cwd,
        environmentId: env.value,
      });
      if (Result.isFailure(created)) return { error: created.error.message };
      const sent = chatService.send(params);
      if (Result.isFailure(sent)) {
        chats.deleteChat(chatId);
        return { error: sent.error.message };
      }
    }
    if (input.title) chats.setGroupTitle(chatId, input.title);
    return { thread_id: chatId, chat_id: chatId, queued: false };
  };

// 起動していない間の依頼を後から実行しない。受付と結果の記録を同じ書き込みロック内で行う。
export const pollThreadRequests = (
  db: Db,
  submit: Submit,
  resumeQueues: QueueResumer,
) => {
  const now = Date.now();
  const pending = and(
    isNull(threadRequests.result),
    gt(threadRequests.expiresAt, now),
  );
  const rows = db
    .select({ id: threadRequests.id })
    .from(threadRequests)
    .where(pending)
    .limit(5)
    .all();
  for (const { id } of rows)
    db.transaction(
      (tx) => {
        const row = tx
          .select()
          .from(threadRequests)
          .where(
            and(
              eq(threadRequests.id, id),
              isNull(threadRequests.result),
              gt(threadRequests.expiresAt, Date.now()),
            ),
          )
          .get();
        if (!row) return;
        const resume = queueResumeRequest.safeParse(row.request);
        const parsed = requestSchema.safeParse(row.request);
        const result: Stored = resume.success
          ? { queues: resumeQueues(resume.data) }
          : parsed.success
            ? submit(parsed.data)
            : { error: "実行依頼の形式が正しくありません。" };
        tx.update(threadRequests)
          .set({ result, request: {} })
          .where(eq(threadRequests.id, id))
          .run();
      },
      { behavior: "immediate" },
    );
};
const NOT_RECEIVED = {
  error:
    "monet が実行依頼を受け取りませんでした。monet を起動してからお試しください。",
};
export const requestThread = async (
  db: Db,
  request: Request,
  timeout = 5000,
): Promise<Answer> => {
  const result = await relay(db, request, timeout);
  return result === undefined || "queues" in result ? NOT_RECEIVED : result;
};
export const requestQueueResume = async (
  db: Db,
  request: QueueResumeRequest,
  timeout = 5000,
): Promise<Resumed> => {
  const result = await relay(db, request, timeout);
  if (result === undefined) return NOT_RECEIVED;
  if ("queues" in result) return result.queues;
  return "error" in result ? { error: result.error } : NOT_RECEIVED;
};
const relay = async (
  db: Db,
  request: Request | QueueResumeRequest,
  timeout: number,
): Promise<Stored | undefined> => {
  const id = crypto.randomUUID();
  const expiresAt = Date.now() + timeout;
  db.delete(threadRequests)
    .where(lt(threadRequests.expiresAt, Date.now() - 60000))
    .run();
  db.insert(threadRequests).values({ id, request, expiresAt }).run();
  while (Date.now() < expiresAt) {
    await Bun.sleep(100);
    const row = db
      .select({ result: threadRequests.result })
      .from(threadRequests)
      .where(eq(threadRequests.id, id))
      .get();
    if (row?.result) break;
  }
  const final = db
    .delete(threadRequests)
    .where(eq(threadRequests.id, id))
    .returning()
    .get();
  return final?.result ?? undefined;
};
