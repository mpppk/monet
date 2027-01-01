/**
 * CoS の会話に渡すツール（#1237）。Claude Code（in-process）と、Codex・GitHub Copilot（`monet mcp`）で
 * 同じ定義を使う。タスクの操作は普通のスレッド・ルーティンと同じ処理を呼び、ここでは次だけを足す。
 *
 * - 対象のタスク・会話が CoS と同じ環境にあることを、呼び出しのたびに確かめる
 * - 利用者が画面から送った質問で始まった回答でだけ、変更・送信できる
 */
import { Result } from "@praha/byethrow";
import { and, eq } from "drizzle-orm";
import * as z from "zod";
import type { TurnOrigin } from "../chat/chat-service.ts";
import { senderOf } from "../chat/message-sender.ts";
import { isUserTurn } from "../chat/user-turn.ts";
import type { Db } from "../db/index.ts";
import { chats, tasks } from "../db/schema.ts";
import {
  createTaskFields,
  toCallToolResult,
  updateTaskFields,
} from "../mcp/desktop-server.ts";
import {
  createDesktopToolHandlers,
  type DesktopToolDeps,
} from "../mcp/desktop-tools.ts";
import { startsRequested } from "./cos-auto-entries.ts";
import {
  COS_TASKS_DESCRIPTION,
  cosTools,
  PROPOSE_WORK_DESCRIPTION,
  PROPOSE_WORK_START_DESCRIPTION,
  proposeSchema,
  queueOf,
  scopeSchema,
  sourceOf,
  workerOf,
} from "./cos-delegations.ts";
import { evidenceProblem } from "./cos-start.ts";
import { queueResumeRequest } from "./queue-resume.ts";
import type { ThreadTools } from "./thread-requests.ts";
import { TASK_MCP_SERVER_NAME } from "./tool-names.ts";
import {
  createTaskToolHandlers,
  snoozeTaskFields,
  toTaskToolResult,
} from "./tools.ts";

/**
 * 常に読み込むツール。ほかは、使うときに ToolSearch で読み込む（#1218 と同じ考え方）。
 * CoS の会話は長く続き、定義が毎回コンテキストに載るため、読むこと・提案・状態の変更・担当への送信に絞る。
 */
const ALWAYS_LOADED: ReadonlySet<string> = new Set([
  "cos_tasks",
  "propose_work",
  "update_task",
  "send_to_thread",
]);

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};
export type CosTool = {
  name: string;
  description: string;
  schema: z.ZodObject;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint?: boolean;
    openWorldHint?: boolean;
  };
  alwaysLoad: boolean;
  run: (args: Record<string, unknown>) => Promise<ToolResult>;
};

export type CosToolDeps = Omit<DesktopToolDeps, "wikiToolHint"> & {
  submit: ThreadTools["submit"] | undefined;
  resumeQueues?: ThreadTools["resumeQueues"];
};

const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};
const DESTRUCTIVE = { ...WRITE, destructiveHint: true };

const fail = (text: string): ToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

const task_id = z.string().trim().min(1).describe("cos_tasks の task_id");
const itemId = z.string().min(1).describe("cos_tasks で確かめた id");
/** 入力の形。desktop-server.ts と互いに import するので、使うときに作る。 */
const inputSchemas = () => {
  const {
    environment_id: _createEnvironment,
    directory: _directory,
    // 作業の開始は propose_work だけから行う（前提タスク・同時実行数・記録の仕組みを通すため）
    start_work: _startWork,
    edited_by: _createdBy,
    tags: createTags,
    ...createFields
  } = createTaskFields;
  const {
    environment_id: _updateEnvironment,
    edited_by: _editedBy,
    task_id: _taskId,
    tags: updateTags,
    ...updateFields
  } = updateTaskFields;
  const createSchema = z.strictObject({
    ...createFields,
    tags: createTags.describe("付けるタグのタイトル（monet にあるタグだけ）"),
  });
  const updateSchema = z.strictObject({
    task_id,
    ...updateFields,
    reason: updateFields.reason.describe("状態を変える理由（任意）"),
    tags: updateTags.describe(
      "付けるタグの全部（置き換える。今のタグは cos_tasks で確かめる）",
    ),
  });
  const sendSchema = z.strictObject({
    chat_id: z.string().min(1).describe("cos_tasks で確かめた会話の chat_id"),
    prompt: z.string().trim().min(1).max(12_000).describe("送る本文"),
  });
  const resumeSchema = z.strictObject({
    queues: queueResumeRequest.shape.resume_queues,
    quote: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe(
        "再開を頼んだ、今回の利用者の発言（引用・貼り付けを除く本文から、そのまま抜き出す）",
      ),
  });
  return { createSchema, updateSchema, sendSchema, resumeSchema };
};

const NOT_USER_TURN =
  "この回答は、利用者が画面から送ったメッセージで始まっていない（ルーティンや別の会話からの依頼など）ため、変更も送信もできません。読み取りと propose_work での提案だけを行い、必要な変更は回答で利用者に伝えてください。";
// 別の環境のものは、存在することも伝えない
const NO_TASK =
  "タスクがこの環境に見つかりません。cos_tasks で返る task_id を指定してください。何も変更していません。";
const NO_CHAT =
  "指定した会話がこの環境に見つかりません。cos_tasks に task_id を指定して、threads の chat_id を確かめてください。送信していません。";

/** この回答でそのツールを使えない理由。使えるなら undefined。 */
export const cosToolRefusal = (
  db: Db,
  sourceId: string,
  turn: TurnOrigin | undefined,
  name: string,
  input: Record<string, unknown>,
): string | undefined => {
  if (name === "cos_tasks" || name === "propose_work") return undefined;
  if (!isUserTurn(db, sourceId, turn)) return NOT_USER_TURN;
  const env = sourceOf(db, sourceId);
  if (env === null) return NO_TASK;
  if (name === "send_to_thread") {
    if (input.chat_id === sourceId) return "自分の会話には送れません。";
    return workerOf(db, env, input.chat_id) ? undefined : NO_CHAT;
  }
  if (name === "resume_queues") {
    const problem = evidenceProblem(
      db,
      sourceId,
      turn,
      typeof input.quote === "string" ? input.quote : "",
      "quote",
    );
    if (problem !== undefined)
      return `${problem}。予約は再開していません。利用者に、再開してよいかを確かめてください。`;
    // 一部だけ見つからないときは、実行した結果を会話ごとに返す
    return chatIdsOf(input).some((id) => workerOf(db, env, id))
      ? undefined
      : NO_CHAT;
  }
  if (name === "create_task" || name === "create_tasks") return undefined;
  const targets = (
    name === "update_tasks" && Array.isArray(input.tasks)
      ? input.tasks
      : [input]
  ).map((item: { task_id?: unknown } | null) => item?.task_id);
  return targets.length > 0 && targets.every((id) => inEnvironment(db, env, id))
    ? undefined
    : NO_TASK;
};

const inEnvironment = (db: Db, env: string, id: unknown): boolean =>
  typeof id === "string" &&
  db
    .select({ id: tasks.id })
    .from(tasks)
    // アーカイブから復元できるよう、アーカイブ済みも含める
    .where(and(eq(tasks.id, id.trim()), eq(tasks.environmentId, env)))
    .get() !== undefined;

/**
 * CoS からの予約のうち、送るまでの間に担当のタスクが別の環境へ移ったもの。
 * 環境をまたいで自動で送らず、利用者が送るかを選ぶ（queue-dispatcher.ts の hold）。
 */
export const createCosMessageHold =
  (db: Db) =>
  (chatId: string, parts: readonly unknown[]): boolean => {
    const sender = senderOf(parts);
    if (sender?.by !== "cos") return false;
    const env = sourceOf(db, sender.chatId);
    return env === null || workerOf(db, env, chatId) === undefined;
  };

/** 承認のカードに添える、送信先の説明。 */
export const describeCosSend = (
  db: Db,
  sourceId: string,
  input: Record<string, unknown>,
): string => {
  const env = sourceOf(db, sourceId);
  const found = env === null ? undefined : workerOf(db, env, input.chat_id);
  return found
    ? `送信先: ${workerLabel(found)}\n本文: ${input.prompt}`
    : "送信先を確認できません。";
};
const workerLabel = ({
  task,
  chat,
}: NonNullable<ReturnType<typeof workerOf>>) =>
  `タスク「${task.name}」の会話「${chat.title || "新しいスレッド"}」`;

const chatIdsOf = (input: Record<string, unknown>): unknown[] => [
  ...new Set(
    (Array.isArray(input.queues) ? input.queues : []).map(
      (item: { chat_id?: unknown } | null) => item?.chat_id,
    ),
  ),
];
/** 承認のカードに添える、再開する予約の説明。 */
export const describeCosResume = (
  db: Db,
  sourceId: string,
  input: Record<string, unknown>,
): string => {
  const env = sourceOf(db, sourceId);
  const ids = chatIdsOf(input);
  const found = ids.flatMap((id) => {
    const worker = env === null ? undefined : workerOf(db, env, id);
    return worker ? [worker] : [];
  });
  return [
    "再開する予約:",
    ...found.map((worker) => {
      const queue = queueOf(db, worker.chat);
      if (!queue) return `- ${workerLabel(worker)}: 予約なし`;
      const { pending, unconfirmed = 0, paused, items } = queue;
      // 本文の改行で、別の会話の行に見えないようにする
      const first = items[0]?.text.replace(/\s+/g, " ").trim().slice(0, 80);
      const blocked = !paused
        ? "。一時停止していないため、再開しません"
        : unconfirmed > 0
          ? "。送信済みか不明な予約があるため、再開できません"
          : "";
      return `- ${workerLabel(worker)}: ${pending + unconfirmed} 件（最初: ${first || "本文なし"}）${blocked}`;
    }),
    ...(found.length < ids.length
      ? [`- 確認できない会話: ${ids.length - found.length} 件（再開しません）`]
      : []),
  ].join("\n");
};

export const createCosTools = (
  db: Db,
  sourceId: string,
  deps: CosToolDeps | undefined,
  turn: TurnOrigin | undefined,
): CosTool[] => {
  const cos = cosTools(db, sourceId, turn);
  const environment = sourceOf(db, sourceId);
  const define = <Schema extends z.ZodObject>(
    name: string,
    description: string,
    schema: Schema,
    annotations: CosTool["annotations"],
    handler: (args: z.output<Schema>) => ToolResult | Promise<ToolResult>,
  ): CosTool => ({
    name,
    description,
    schema,
    annotations,
    alwaysLoad: ALWAYS_LOADED.has(name),
    run: async (args) => {
      const parsed = schema.safeParse(args);
      if (!parsed.success)
        return fail(`指定を確認してください: ${z.prettifyError(parsed.error)}`);
      const refused = cosToolRefusal(db, sourceId, turn, name, parsed.data);
      if (refused !== undefined) return fail(refused);
      const result = await handler(parsed.data);
      // 共通の処理のエラーは、CoS に無いツールの名前で案内する
      return result.isError
        ? fail(
            result.content
              .map(({ text }) => text)
              .join("\n")
              .replaceAll(/get_task|list_tasks/g, "cos_tasks"),
          )
        : result;
    },
  });
  const readers = [
    define("cos_tasks", COS_TASKS_DESCRIPTION, scopeSchema, READ, cos.inspect),
    define(
      "propose_work",
      environment !== null && startsRequested(db, environment)
        ? PROPOSE_WORK_START_DESCRIPTION
        : PROPOSE_WORK_DESCRIPTION,
      proposeSchema,
      WRITE,
      cos.propose,
    ),
  ];
  if (deps === undefined) return readers;

  const { createSchema, updateSchema, sendSchema, resumeSchema } =
    inputSchemas();
  const origin = { source: "chat", chatId: sourceId } as const;
  const shared = createDesktopToolHandlers(
    { ...deps, wikiToolHint: false },
    origin,
  );
  const scoped = (id: string) => createTaskToolHandlers(deps, id, origin);
  /** 環境は CoS のものに固定し、作成と同時に作業を始めない。 */
  const inCos = <T extends object>(input: T) => ({
    ...input,
    environment_id: sourceOf(db, sourceId) ?? "",
    start_work: false,
  });
  const { submit, resumeQueues } = deps;
  return [
    ...readers,
    define(
      "update_task",
      "この環境のタスクの、指定した項目だけを変える。",
      updateSchema,
      WRITE,
      (args) => toCallToolResult(shared.updateTask(args)),
    ),
    ...(submit === undefined
      ? []
      : [
          define(
            "send_to_thread",
            "既存の会話に、返答や短い連絡をそのまま送る。生成中・承認待ちなら予約になる。承認や質問への返答は、尋ねている元の会話に、利用者が答えた内容だけを送る。作業の依頼（続き・修正を含む）は propose_work で提案する。",
            sendSchema,
            { ...WRITE, openWorldHint: true },
            async ({ chat_id, prompt }) => {
              const env = sourceOf(db, sourceId);
              const chat = env ? workerOf(db, env, chat_id)?.chat : undefined;
              if (!chat) return fail(NO_CHAT);
              const sent = await Result.try({
                try: async () =>
                  submit({
                    thread_id: chat.groupId,
                    chat_id: chat.id,
                    prompt,
                    cos_chat_id: sourceId,
                  }),
                catch: () => "送信を依頼できませんでした。",
              });
              if (Result.isFailure(sent)) return fail(sent.error);
              if ("error" in sent.value) return fail(sent.value.error);
              const waiting =
                chat.status === "awaiting_approval"
                  ? "送信先の会話は利用者の承認か回答を待っています。この送信は、その承認・回答の代わりにはなりません。"
                  : chat.queuePaused
                    ? "送信先の会話の予約は一時停止中です。再開するまで送られません。利用者が再開を頼んだら resume_queues を使います。"
                    : "";
              return toCallToolResult(
                Result.succeed(
                  JSON.stringify({
                    ...sent.value,
                    message: `${sent.value.queued ? "予約しました。送信先の会話の今の回答が終わると送られます。" : "送信しました。"}${waiting}`,
                  }),
                ),
              );
            },
          ),
        ]),
    ...(resumeQueues === undefined
      ? []
      : [
          define(
            "resume_queues",
            "依頼先の会話の、一時停止中の予約を再開する。利用者が再開をはっきり頼んだときだけ使う。chat_id と revision は、直前に cos_tasks で確かめたものを渡し、どの会話か決まらなければ先に利用者へ確かめる。会話ごとの結果が返る。",
            resumeSchema,
            { ...WRITE, openWorldHint: true },
            async ({ queues }) => {
              if (turn === undefined) return fail(NOT_USER_TURN);
              const done = await Result.try({
                try: async () =>
                  resumeQueues({
                    cos_chat_id: sourceId,
                    question_id: turn.questionId,
                    resume_queues: queues,
                  }),
                catch: () =>
                  "再開を依頼できませんでした。cos_tasks で今の状態を確かめてください。",
              });
              if (Result.isFailure(done)) return fail(done.error);
              if ("error" in done.value) return fail(done.value.error);
              return {
                content: [
                  {
                    type: "text" as const,
                    text: JSON.stringify({ queues: done.value }),
                  },
                ],
                // 1 件も再開できなかったときだけ、失敗として返す
                ...(done.value.every(({ result }) => result === "failed")
                  ? { isError: true }
                  : {}),
              };
            },
          ),
        ]),
    define(
      "update_tasks",
      "この環境の複数のタスクを一度に変える。各要素は update_task と同じ。",
      z.strictObject({ tasks: z.array(updateSchema).min(1).max(50) }),
      WRITE,
      (args) => toCallToolResult(shared.updateTasks(args)),
    ),
    define(
      "create_task",
      "この環境にタスクを作る（起票だけで、作業は始めない）。先に cos_tasks で同じ目的のタスクが無いか確かめる。",
      createSchema,
      WRITE,
      (args) => toCallToolResult(shared.createTask(inCos(args))),
    ),
    define(
      "create_tasks",
      "この環境に複数のタスクを作る。各要素は create_task と同じ。",
      z.strictObject({ tasks: z.array(createSchema).min(1).max(50) }),
      WRITE,
      (args) =>
        toCallToolResult(shared.createTasks({ tasks: args.tasks.map(inCos) })),
    ),
    define(
      "snooze_task",
      "タスクを終了日時まで保留にし、終了後に指定の状態へ戻す。cancel: true で解除する。計算した終了日時は回答で示す。",
      z.strictObject({ task_id, ...snoozeTaskFields }),
      WRITE,
      ({ task_id, ...args }) =>
        toTaskToolResult(scoped(task_id).snoozeTask(args)),
    ),
    define(
      "archive_task",
      "タスクをアーカイブする。archived: false で復元する（cos_tasks に archived: true を指定して探す）。",
      z.strictObject({ task_id, archived: z.boolean().optional() }),
      WRITE,
      ({ task_id, ...args }) =>
        toTaskToolResult(scoped(task_id).archiveTask(args)),
    ),
    define(
      "delete_task",
      "タスクを削除する（取り消せない。会話は未所属になって残る）。利用者が削除を明示したときだけ使う。",
      z.strictObject({ task_id }),
      DESTRUCTIVE,
      ({ task_id }) => toTaskToolResult(scoped(task_id).deleteTask()),
    ),
    define(
      "add_link",
      "タスクに関連リンクを足す。",
      z.strictObject({
        task_id,
        url: z.string().describe("http / https の URL"),
        label: z.string().optional().describe("表示名"),
      }),
      WRITE,
      ({ task_id, ...args }) => toTaskToolResult(scoped(task_id).addLink(args)),
    ),
    define(
      "update_link",
      "タスクの関連リンクの URL・表示名を変える。",
      z.strictObject({
        task_id,
        id: itemId,
        url: z.string().optional(),
        label: z.string().optional(),
      }),
      WRITE,
      ({ task_id, ...args }) =>
        toTaskToolResult(scoped(task_id).updateLink(args)),
    ),
    define(
      "remove_link",
      "タスクの関連リンクの登録を消す。",
      z.strictObject({ task_id, id: itemId }),
      DESTRUCTIVE,
      ({ task_id, ...args }) =>
        toTaskToolResult(scoped(task_id).removeLink(args)),
    ),
    define(
      "add_checklist_items",
      "タスクのチェックリストの末尾に、チェック項目を足す。",
      z.strictObject({ task_id, items: z.array(z.string()).min(1) }),
      WRITE,
      ({ task_id, ...args }) =>
        toTaskToolResult(scoped(task_id).addChecklistItems(args)),
    ),
    define(
      "update_checklist_item",
      "チェック項目のチェック（done）・本文（text）を変える。タスクの状態は変わらない。",
      z.strictObject({
        task_id,
        id: itemId,
        done: z.boolean().optional(),
        text: z.string().optional(),
      }),
      WRITE,
      ({ task_id, ...args }) =>
        toTaskToolResult(scoped(task_id).updateChecklistItem(args)),
    ),
    define(
      "remove_checklist_item",
      "チェック項目を消す。",
      z.strictObject({ task_id, id: itemId }),
      DESTRUCTIVE,
      ({ task_id, ...args }) =>
        toTaskToolResult(scoped(task_id).removeChecklistItem(args)),
    ),
  ];
};

const PREFIX = `mcp__${TASK_MCP_SERVER_NAME}__`;
/** 承認を求める前に、CoS の会話で使えない呼び出しかを確かめる（chat-service の refuseTool）。 */
export const createCosToolGate =
  (db: Db) =>
  (
    { chatId, turn }: { chatId: string; turn: TurnOrigin | undefined },
    toolName: string,
    input: Record<string, unknown>,
  ): string | undefined => {
    if (!toolName.startsWith(PREFIX)) return undefined;
    const row = db.select().from(chats).where(eq(chats.id, chatId)).get();
    return row?.groupId.startsWith("cos-")
      ? cosToolRefusal(db, chatId, turn, toolName.slice(PREFIX.length), input)
      : undefined;
  };
