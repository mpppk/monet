import { describe, expect, test } from "bun:test";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import type { QueryFunction } from "../../src/provider/index.ts";
import { router } from "../../src/router.ts";
import {
  allowRequestedStatusChange,
  TASK_REQUEST_MARKER,
  type TaskStatusChangeRequest,
  type TaskStatusRequests,
  taskStatusRequestPrompt,
} from "../../src/task/status-requests.ts";
import {
  TASK_MANAGER_MCP_SERVER_NAME,
  TASK_MANAGER_TOOL_NAMES,
} from "../../src/task/tool-names.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";
import { createFakeQuery, loadFixture } from "../provider/fake-query.ts";

type ToolHandler = (args: unknown, extra: unknown) => Promise<unknown>;

/** query() に渡ったタスク管理スレッドのツール（in-process の MCP サーバ）を呼ぶ。 */
const managerTool = (options: Options | undefined, name: string) => {
  const server = options?.mcpServers?.[TASK_MANAGER_MCP_SERVER_NAME] as
    | {
        instance?: {
          _registeredTools: Record<string, { handler: ToolHandler }>;
        };
      }
    | undefined;
  return server?.instance?._registeredTools[name]?.handler;
};

/** query() に渡った発話のテキスト。 */
const promptText = async (prompt: unknown): Promise<string> => {
  if (typeof prompt === "string") return prompt;
  const texts: string[] = [];
  for await (const message of prompt as AsyncIterable<{
    message: { content: { type: string; text?: string }[] };
  }>) {
    for (const block of message.message.content) {
      if (block.type === "text" && block.text !== undefined) {
        texts.push(block.text);
      }
    }
  }
  return texts.join("\n");
};

/**
 * タスク管理スレッドの AI の代わり。behavior が "apply" なら、依頼の JSON の to を
 * update_task で反映してから回答する。"ignore" なら何もせずに回答する。
 */
const setup = async (
  settings: { enabled?: boolean; requestStatusChanges?: boolean } = {},
) => {
  const fake = createFakeQuery(await loadFixture("text-partial"));
  const control = {
    behavior: "apply" as "apply" | "ignore",
    prompts: [] as string[],
    hasManagerTools: [] as boolean[],
  };
  const query: QueryFunction = (args) => {
    const handler = managerTool(args.options, "update_task");
    control.hasManagerTools.push(handler !== undefined);
    const run = fake.query(args);
    return (async function* () {
      const text = await promptText(args.prompt);
      control.prompts.push(text);
      const json =
        /<monet-task-request>\n([\s\S]*)\n<\/monet-task-request>/.exec(
          text,
        )?.[1];
      if (json !== undefined && control.behavior === "apply") {
        const request = JSON.parse(json) as TaskStatusChangeRequest;
        await handler?.({ task_id: request.task.id, status: request.to }, {});
      }
      yield* run;
    })() as ReturnType<QueryFunction>;
  };
  const ctx = createTestContext({ query });
  const client = createRouterClient(router, { context: ctx.context });
  const configured = await client.taskEvents.update({
    enabled: settings.enabled ?? true,
    ...(settings.requestStatusChanges === undefined
      ? {}
      : { requestStatusChanges: settings.requestStatusChanges }),
  });
  const chatId = configured.chatId ?? "";
  const task = await client.tasks.create({ name: "認可の設計" });
  const taskOf = async () =>
    (await client.tasks.list()).find((item) => item.id === task.id);
  /** タスク管理スレッドのターンが終わり、依頼の結果が出るまで待つ。 */
  const settled = () =>
    waitFor(async () => {
      const state = (await taskOf())?.pendingStatusRequest?.state;
      return state === undefined || state === "failed";
    }, 3000);
  return { ...ctx, client, control, chatId, task, taskOf, settled };
};

describe("進捗の状態の変更の依頼（#372）", () => {
  test("依頼すると、タスク管理スレッドに入力を送り、AI がツールで変えたら完了にする", async () => {
    const { client, control, task, taskOf, settled, queue, chatId } =
      await setup();
    const result = await client.tasks.requestStatusChange({
      id: task.id,
      status: "done",
      reason: "レビューが通った\n本番にも出した",
      source: "command_palette",
    });
    expect(result.mode).toBe("requested");
    expect(result.task.status).toBe("not_started");
    expect(result.task.pendingStatusRequest).toMatchObject({
      fromStatus: "not_started",
      toStatus: "done",
      reason: "レビューが通った\n本番にも出した",
      chatId,
    });

    await settled();
    const after = await taskOf();
    expect(after?.status).toBe("done");
    expect(after?.pendingStatusRequest).toBeNull();
    // 送った入力: 自然文の依頼と、目印・JSON
    const prompt = control.prompts[0] ?? "";
    expect(prompt).toContain(TASK_REQUEST_MARKER);
    expect(prompt).toContain(
      "タスク「認可の設計」の進捗状況を「未着手」から「完了」に変更してください。",
    );
    expect(prompt).toContain("レビューが通った\n本番にも出した");
    expect(control.hasManagerTools).toEqual([true]);
    // タスク管理スレッドのツールからの変更は、更新イベントとして送り返さない
    expect(Result.isSuccess(queue.list(chatId))).toBe(true);
    expect((queue.list(chatId) as { value: unknown[] }).value).toEqual([]);
    expect(control.prompts).toHaveLength(1);
  });

  test("AI が状態を変えずにターンが終わったら失敗にし、直接変えるか閉じるまで出す", async () => {
    const { client, control, task, taskOf, settled } = await setup();
    control.behavior = "ignore";
    await client.tasks.requestStatusChange({
      id: task.id,
      status: "in_progress",
      source: "task_screen",
    });
    await settled();
    const failed = (await taskOf())?.pendingStatusRequest;
    expect(failed).toMatchObject({ state: "failed", toStatus: "in_progress" });
    expect((await taskOf())?.status).toBe("not_started");

    // 「直接変更する」: 依頼した値に変えると、完了として表示が消える
    await client.tasks.updateProgress({ id: task.id, status: "in_progress" });
    expect((await taskOf())?.pendingStatusRequest).toBeNull();

    // もう一度失敗させて、表示を閉じる
    await client.tasks.requestStatusChange({
      id: task.id,
      status: "done",
      source: "kanban",
    });
    await settled();
    const again = (await taskOf())?.pendingStatusRequest;
    expect(again?.state).toBe("failed");
    await client.tasks.dismissStatusRequest({ requestId: again?.id ?? "" });
    expect((await taskOf())?.pendingStatusRequest).toBeNull();
  });

  test("1 つのタスクで処理中の依頼は 1 件。送る前なら取り消せ、予約も消える", async () => {
    const { client, task, taskOf, queue, chatId } = await setup();
    // スレッドの予約を止めて、送る前の状態を保つ
    queue.setPaused(chatId, true);
    const { task: requested } = await client.tasks.requestStatusChange({
      id: task.id,
      status: "on_hold",
      source: "task_screen",
    });
    const request = requested.pendingStatusRequest;
    expect(request?.state).toBe("queued");
    await expect(
      client.tasks.requestStatusChange({
        id: task.id,
        status: "done",
        source: "task_screen",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const cancelled = await client.tasks.cancelStatusRequest({
      requestId: request?.id ?? "",
    });
    expect(cancelled.pendingStatusRequest).toBeNull();
    expect(cancelled.status).toBe("not_started");
    expect((queue.list(chatId) as { value: unknown[] }).value).toEqual([]);
    await expect(
      client.tasks.cancelStatusRequest({ requestId: request?.id ?? "" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await taskOf())?.pendingStatusRequest).toBeNull();
  });

  test("送る前に、ほかの経路で依頼した値になったら完了にし、予約を消す", async () => {
    const { client, task, taskOf, queue, chatId } = await setup();
    queue.setPaused(chatId, true);
    await client.tasks.requestStatusChange({
      id: task.id,
      status: "done",
      source: "task_screen",
    });
    // Claude Desktop（MCP）から変えた場合など
    await client.tasks.updateProgress({ id: task.id, status: "done" });
    expect((await taskOf())?.pendingStatusRequest).toBeNull();
    const items = (queue.list(chatId) as { value: { id: string }[] }).value;
    // 残るのは、その変更の更新イベントだけ（依頼の予約は消える）
    expect(
      items.every(
        (item) =>
          !JSON.stringify(item).includes("monet-task-request") &&
          JSON.stringify(item).includes("monet-task-event"),
      ),
    ).toBe(true);
  });

  test("サーバの起動時、送ったまま止まった依頼は失敗にする", async () => {
    const { client, task, taskOf, queue, chatId, chats, context } =
      await setup();
    queue.setPaused(chatId, true);
    const { task: requested } = await client.tasks.requestStatusChange({
      id: task.id,
      status: "done",
      source: "task_screen",
    });
    const requestId = requested.pendingStatusRequest?.id ?? "";
    // 送った発話は保存されたが、回答の途中でサーバが止まった
    chats.saveMessage(chatId, {
      id: requestId,
      role: "user",
      parts: [{ type: "text", text: "依頼" }],
    });
    context.statusRequests.recover();
    expect((await taskOf())?.pendingStatusRequest).toMatchObject({
      id: requestId,
      state: "failed",
    });
  });

  test("タスク管理スレッドが無効・設定がオフなら、すぐ変える", async () => {
    for (const settings of [
      { enabled: false },
      { enabled: true, requestStatusChanges: false },
    ]) {
      const { client, task, control } = await setup(settings);
      const result = await client.tasks.requestStatusChange({
        id: task.id,
        status: "done",
        source: "task_screen",
      });
      expect(result.mode).toBe("applied");
      expect(result.task.status).toBe("done");
      expect(result.task.pendingStatusRequest).toBeNull();
      expect(control.prompts).toEqual([]);
    }
  });

  test("今の状態と同じなら、依頼しない", async () => {
    const { client, task, control } = await setup();
    const result = await client.tasks.requestStatusChange({
      id: task.id,
      status: "not_started",
      source: "task_screen",
    });
    expect(result.mode).toBe("applied");
    expect(result.task.pendingStatusRequest).toBeNull();
    expect(control.prompts).toEqual([]);
  });

  test("タスク管理スレッドにだけ、任意のタスクを変えるツールを渡す", async () => {
    const { client, control, task } = await setup();
    const chat = await client.chats.create({ taskId: task.id });
    for await (const _ of await client.chat.send({
      chatId: chat.id,
      message: {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text: "こんにちは" }],
      },
    })) {
      // 読み切る
    }
    expect(control.hasManagerTools).toEqual([false]);
  });
});

describe("依頼どおりの変更の承認（#372）", () => {
  const requests = (match: boolean) =>
    ({
      isRequestedChange: () => match,
    }) as unknown as TaskStatusRequests;

  test("依頼どおりに状態を変える update_task は、承認を求めない（進捗メモも一緒に書ける）", () => {
    const allow = allowRequestedStatusChange(() => requests(true));
    expect(
      allow("chat", TASK_MANAGER_TOOL_NAMES.updateTask, {
        task_id: "t",
        status: "done",
      }),
    ).toBe(true);
    // 進捗メモを一緒に書くのは許す
    expect(
      allow("chat", TASK_MANAGER_TOOL_NAMES.updateTask, {
        task_id: "t",
        status: "done",
        progress_note: "メモ",
      }),
    ).toBe(true);
    // ゴールも変える・ほかのツール・不正な状態は承認を求める
    expect(
      allow("chat", TASK_MANAGER_TOOL_NAMES.updateTask, {
        task_id: "t",
        status: "done",
        goal: "別のゴール",
      }),
    ).toBe(false);
    expect(
      allow("chat", TASK_MANAGER_TOOL_NAMES.getTask, { task_id: "t" }),
    ).toBe(false);
    expect(
      allow("chat", TASK_MANAGER_TOOL_NAMES.updateTask, {
        task_id: "t",
        status: "finished",
      }),
    ).toBe(false);
    expect(
      allowRequestedStatusChange(() => requests(false))(
        "chat",
        TASK_MANAGER_TOOL_NAMES.updateTask,
        { task_id: "t", status: "done" },
      ),
    ).toBe(false);
  });
});

describe("依頼の入力（#372）", () => {
  const request: TaskStatusChangeRequest = {
    type: "task.status_change_requested",
    request_id: "r1",
    task: { id: "t1", name: "認可の設計" },
    from: "in_progress",
    to: "done",
    reason: "",
    requested_at: "2026-12-01T00:00:00.000Z",
    source: "command_palette",
  };

  test("スキルの指定があれば /<スキル名> で始め、目印と JSON を添える", () => {
    const text = taskStatusRequestPrompt(request, "task-sync");
    const lines = text.split("\n");
    expect(lines[0]).toBe("/task-sync");
    expect(lines[1]).toBe(
      `${TASK_REQUEST_MARKER} monet からの依頼: タスク「認可の設計」の進捗状況を「進行中」から「完了」に変更してください。`,
    );
    const json = /<monet-task-request>\n([\s\S]*)\n<\/monet-task-request>/.exec(
      text,
    )?.[1];
    expect(JSON.parse(json ?? "null")).toEqual(request);
  });

  test("理由があれば依頼の文に含める", () => {
    const text = taskStatusRequestPrompt(
      { ...request, reason: "リリースした" },
      null,
    );
    expect(text.split("\n")[0]).toContain("理由：リリースした");
  });
});
