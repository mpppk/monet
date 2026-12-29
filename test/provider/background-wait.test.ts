import { describe, expect, test } from "bun:test";
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import type {
  CanUseTool,
  SDKControlGetContextUsageResponse,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  backgroundWaitCeilingMs,
  createBackgroundWait,
} from "../../src/provider/background-wait.ts";
import { createClaudeCode } from "../../src/provider/index.ts";
import { createSteeringInput } from "../../src/provider/steering.ts";
import type { QueryFunction } from "../../src/provider/types.ts";
import { loadFixture } from "./fake-query.ts";

type LiveTask = { id: string; type?: string; ambient?: boolean };

const tasksChanged = (...tasks: LiveTask[]) =>
  ({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: tasks.map(({ id, type = "local_bash", ambient }) => ({
      task_id: id,
      task_type: type,
      description: id,
      ...(ambient === undefined ? {} : { ambient }),
    })),
  }) as unknown as SDKMessage;

const init = { type: "system", subtype: "init" } as unknown as SDKMessage;
const messageStart = {
  type: "stream_event",
  parent_tool_use_id: null,
  event: { type: "message_start", message: {} },
} as unknown as SDKMessage;
const toolResult = {
  type: "user",
  parent_tool_use_id: null,
  message: {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }],
  },
} as unknown as SDKMessage;
const progress = (id: string) =>
  ({
    type: "system",
    subtype: "task_progress",
    task_id: id,
  }) as unknown as SDKMessage;

const setupWait = (ceilingMs = 40, graceMs = 20) => {
  const ended: string[] = [];
  const wait = createBackgroundWait({
    ceilingMs,
    graceMs,
    onSettled: () => ended.push("settled"),
    onExpired: () => ended.push("expired"),
  });
  return { wait, ended };
};

describe("バックグラウンドの作業を待つ判定（#1272）", () => {
  test("作業が無い、または表示用の作業だけなら待たない", () => {
    const { wait } = setupWait();
    expect(wait.expectsFollowUp()).toBe(false);
    wait.observe(tasksChanged({ id: "watch", ambient: true }));
    expect(wait.expectsFollowUp()).toBe(false);
  });

  test("回答中に終わった作業は、そのあとに始めたモデルの呼び出しまでは続きがありうる", () => {
    const { wait } = setupWait();
    wait.observe(tasksChanged({ id: "a" }));
    wait.observe(tasksChanged());
    // 終わる前に送った呼び出しの応答
    wait.observe(messageStart);
    expect(wait.expectsFollowUp()).toBe(true);
    wait.observe(toolResult);
    wait.observe(messageStart);
    expect(wait.expectsFollowUp()).toBe(false);
  });

  test("終わらない作業は上限で打ち切る", async () => {
    const { wait, ended } = setupWait();
    wait.observe(tasksChanged({ id: "server" }));
    wait.start();
    await Bun.sleep(80);
    expect(ended).toEqual(["expired"]);
  });

  test("作業が終わっても続きの回答が始まらなければ、短い時間で終える", async () => {
    const { wait, ended } = setupWait(1_000);
    wait.observe(tasksChanged({ id: "a" }));
    wait.start();
    wait.observe(tasksChanged());
    await Bun.sleep(60);
    expect(ended).toEqual(["settled"]);
  });

  test("続きの回答が始まったら、その間は打ち切らない", async () => {
    const { wait, ended } = setupWait();
    wait.observe(tasksChanged({ id: "a" }, { id: "server" }));
    wait.start();
    wait.observe(tasksChanged({ id: "server" }));
    wait.observe(init);
    await Bun.sleep(80);
    expect(ended).toEqual([]);
  });

  test("サブエージェントが進んでいる間は数え直し、Bash の経過では数え直さない", async () => {
    const agent = setupWait(100);
    agent.wait.observe(tasksChanged({ id: "a", type: "local_agent" }));
    agent.wait.start();
    const bash = setupWait(100);
    bash.wait.observe(tasksChanged({ id: "b" }));
    bash.wait.start();
    for (let i = 0; i < 4; i += 1) {
      await Bun.sleep(40);
      agent.wait.observe(progress("a"));
      bash.wait.observe(progress("b"));
    }
    expect(agent.ended).toEqual([]);
    expect(bash.ended).toEqual(["expired"]);
    agent.wait.stop();
  });

  test("承認を待っている間は打ち切らない", async () => {
    const { wait, ended } = setupWait();
    wait.observe(tasksChanged({ id: "a", type: "local_agent" }));
    wait.start();
    await wait.duringApproval(() => Bun.sleep(90));
    expect(ended).toEqual([]);
    await Bun.sleep(80);
    expect(ended).toEqual(["expired"]);
  });

  test("上限 0 は無制限。不正な値は既定にする", async () => {
    expect(
      backgroundWaitCeilingMs({ CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" }),
    ).toBe(0);
    expect(
      backgroundWaitCeilingMs({ CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "x" }),
    ).toBe(backgroundWaitCeilingMs({}));
    const { wait, ended } = setupWait(0);
    wait.observe(tasksChanged({ id: "a" }));
    wait.start();
    await Bun.sleep(40);
    expect(ended).toEqual([]);
    wait.stop();
  });
});

type Cli = {
  /** 入力が開いていれば承認を求める。閉じていたら、実物と同じ「Stream closed」になる。 */
  callTool: () => Promise<string>;
  /** 次に届く利用者のメッセージ。 */
  nextInput: () => Promise<SDKUserMessage | undefined>;
  /** 入力が閉じるか中断されるまで待つ（実物は、終わらない作業があると終了しない）。 */
  untilAborted: () => Promise<never>;
  answer: SDKMessage[];
  initialUuid: string | undefined;
};

/** 実物のように、入力が閉じるまで終わらず、入力が開いている間だけ応答を受け取れる query()。 */
const setupCli = async (
  script: (cli: Cli) => AsyncGenerator<SDKMessage>,
  options: {
    env?: Record<string, string>;
    /** コンテキストの使用量も差し込みも使わない呼び出し（監視ルーティンなど）。 */
    toolsOnly?: boolean;
    canUseTool?: CanUseTool;
  } = {},
) => {
  const answer = ((await loadFixture("text-partial")) as SDKMessage[]).filter(
    (message) => message.type !== "system" || message.subtype === "init",
  );
  const state = { inputOpen: true, processEnded: false };
  const usages: unknown[] = [];
  const accepted: string[] = [];
  const steering = createSteeringInput((message) => accepted.push(message.id));
  const canUseTool: CanUseTool = async (_name, input) => ({
    behavior: "allow",
    updatedInput: input,
  });
  const query: QueryFunction = ({ prompt, options: queryOptions }) => {
    if (typeof prompt === "string") throw new Error("入力が開いていません");
    const iterator = prompt[Symbol.asyncIterator]();
    const inputs: SDKUserMessage[] = [];
    let wake = () => {};
    const initial = iterator.next();
    const drained = (async () => {
      await initial;
      while (true) {
        const next = await iterator.next();
        if (next.done) break;
        inputs.push(next.value);
        wake();
      }
      state.inputOpen = false;
      wake();
    })();
    const signal = queryOptions?.abortController?.signal;
    const aborted = new Promise<never>((_, reject) => {
      signal?.addEventListener("abort", () =>
        reject(new Error("Claude Code process aborted by user")),
      );
    });
    aborted.catch(() => {});
    const generator = (async function* () {
      try {
        const first = await initial;
        yield* script({
          answer,
          initialUuid: first.value?.uuid,
          callTool: async () => {
            await Bun.sleep(1);
            if (!state.inputOpen) return "Stream closed";
            const result = await queryOptions?.canUseTool?.(
              "mcp__task__update_task",
              {},
              { signal: signal as AbortSignal } as Parameters<CanUseTool>[2],
            );
            return result?.behavior ?? "no approval";
          },
          nextInput: async () => {
            while (inputs.length === 0 && state.inputOpen) {
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
            }
            return inputs.shift();
          },
          untilAborted: () => aborted,
        });
        await Promise.race([drained, aborted]);
      } finally {
        state.processEnded = true;
      }
    })();
    return Object.assign(generator, {
      getContextUsage: async () => {
        if (!state.inputOpen) throw new Error("input closed");
        return { totalTokens: usages.length + 1 };
      },
    }) as unknown as ReturnType<QueryFunction>;
  };
  const abort = new AbortController();
  const model = createClaudeCode({
    cwd: "/work",
    query,
    canUseTool: options.canUseTool ?? canUseTool,
    env: options.env ?? {},
    ...(options.toolsOnly
      ? {}
      : {
          steering,
          onContextUsage: (usage: SDKControlGetContextUsageResponse) =>
            usages.push(usage.totalTokens),
        }),
  })("haiku");
  const run = async () => {
    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "待って" }] }],
      abortSignal: abort.signal,
    });
    const parts: LanguageModelV4StreamPart[] = [];
    for await (const part of stream) parts.push(part);
    return parts;
  };
  const count = (parts: LanguageModelV4StreamPart[], type: string) =>
    parts.filter((part) => part.type === type).length;
  return { run, count, state, usages, accepted, steering, abort };
};

const textOf = (parts: LanguageModelV4StreamPart[]) =>
  parts.map((part) => (part.type === "text-delta" ? part.delta : "")).join("");

describe("バックグラウンドの作業を待って回答が続く流れ（#1272）", () => {
  test("再開した後もツールの承認に応答でき、終わったら入力を閉じる", async () => {
    const calls: string[] = [];
    const cli = await setupCli(async function* ({ answer, callTool }) {
      calls.push(await callTool());
      yield tasksChanged({ id: "sleep" });
      yield* answer;
      await Bun.sleep(20);
      yield tasksChanged();
      yield init;
      calls.push(await callTool());
      yield* answer;
    });
    const parts = await cli.run();
    expect(calls).toEqual(["allow", "allow"]);
    expect(cli.count(parts, "finish")).toBe(2);
    expect(cli.count(parts, "error")).toBe(0);
    expect(cli.usages).toEqual([1, 2]);
    expect(cli.state).toEqual({ inputOpen: false, processEnded: true });
  });

  test("待っている間に差し込んだ予約を 1 回だけ取り込む", async () => {
    let offered = false;
    const cli = await setupCli(async function* ({
      answer,
      nextInput,
      callTool,
      initialUuid,
    }) {
      yield {
        type: "command_lifecycle",
        state: "started",
        command_uuid: initialUuid,
      } as unknown as SDKMessage;
      yield tasksChanged({ id: "sleep" });
      yield* answer;
      await Bun.sleep(10);
      offered = cli.steering.offer({ id: "reservation", text: "続けて" });
      const input = await nextInput();
      yield {
        type: "command_lifecycle",
        state: "started",
        command_uuid: input?.uuid,
      } as unknown as SDKMessage;
      yield* answer;
      yield tasksChanged();
      yield init;
      expect(await callTool()).toBe("allow");
      yield* answer;
    });
    const parts = await cli.run();
    expect(offered).toBe(true);
    expect(cli.accepted).toEqual(["reservation"]);
    expect(cli.steering.pending()).toEqual([]);
    expect(cli.count(parts, "finish")).toBe(3);
  });

  test("終わらない作業が残っても、上限で回答を終えてプロセスを止める", async () => {
    const cli = await setupCli(
      async function* ({ answer, untilAborted }) {
        yield tasksChanged({ id: "server" });
        yield* answer;
        await untilAborted();
      },
      { env: { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "30" } },
    );
    const parts = await cli.run();
    expect(cli.count(parts, "finish")).toBe(1);
    expect(cli.count(parts, "error")).toBe(0);
    expect(cli.state.processEnded).toBe(true);
    expect(textOf(parts)).toContain("待つのをやめて作業を停止しました");
  });

  test("コンテキストの使用量や差し込みを使わない呼び出しでも、再開後の承認に応答する", async () => {
    let call = "";
    const cli = await setupCli(
      async function* ({ answer, callTool }) {
        yield tasksChanged({ id: "sleep" });
        yield* answer;
        await Bun.sleep(10);
        yield tasksChanged();
        yield init;
        call = await callTool();
        yield* answer;
      },
      { toolsOnly: true },
    );
    await cli.run();
    expect(call).toBe("allow");
    expect(cli.state).toEqual({ inputOpen: false, processEnded: true });
  });

  test("待っている間に承認を求められたら、答えるまで打ち切らない", async () => {
    let call = "";
    const cli = await setupCli(
      async function* ({ answer, callTool }) {
        yield tasksChanged({ id: "agent", type: "local_agent" });
        yield* answer;
        call = await callTool();
        yield tasksChanged();
        yield init;
        yield* answer;
      },
      {
        env: { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "40" },
        canUseTool: async (_name, input) => {
          await Bun.sleep(120);
          return { behavior: "allow", updatedInput: input };
        },
      },
    );
    const parts = await cli.run();
    expect(call).toBe("allow");
    expect(textOf(parts)).not.toContain("待つのをやめて");
  });

  test("差し込みが取り込まれないまま上限になっても、保留した結果で終える", async () => {
    const cli = await setupCli(
      async function* ({ answer, initialUuid, untilAborted }) {
        yield {
          type: "command_lifecycle",
          state: "started",
          command_uuid: initialUuid,
        } as unknown as SDKMessage;
        cli.steering.offer({ id: "reservation", text: "続けて" });
        yield tasksChanged({ id: "server" });
        yield* answer;
        await untilAborted();
      },
      { env: { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "30" } },
    );
    const parts = await cli.run();
    expect(cli.count(parts, "finish")).toBe(1);
    expect(cli.steering.pending()).toEqual(["reservation"]);
  });

  test("差し込みを待つ間に続きの回答が始まったら、途中で入力を閉じない", async () => {
    let call = "";
    const cli = await setupCli(async function* ({
      answer,
      initialUuid,
      nextInput,
      callTool,
    }) {
      yield {
        type: "command_lifecycle",
        state: "started",
        command_uuid: initialUuid,
      } as unknown as SDKMessage;
      cli.steering.offer({ id: "reservation", text: "続けて" });
      const input = await nextInput();
      yield* answer;
      yield init;
      await Bun.sleep(2_200);
      call = await callTool();
      yield {
        type: "command_lifecycle",
        state: "started",
        command_uuid: input?.uuid,
      } as unknown as SDKMessage;
      yield* answer;
    });
    const parts = await cli.run();
    expect(call).toBe("allow");
    expect(cli.accepted).toEqual(["reservation"]);
    expect(cli.count(parts, "finish")).toBe(1);
  });

  test("待っている間に停止できる", async () => {
    const cli = await setupCli(async function* ({ answer, untilAborted }) {
      yield tasksChanged({ id: "server" });
      yield* answer;
      setTimeout(() => cli.abort.abort(), 10);
      await untilAborted();
    });
    const parts = await cli.run();
    expect(cli.count(parts, "finish")).toBe(1);
    expect(cli.count(parts, "error")).toBe(0);
    expect(cli.state).toEqual({ inputOpen: false, processEnded: true });
  });

  test("待っている間に Claude Code が落ちたら、エラーを出して終える", async () => {
    const cli = await setupCli(async function* ({ answer }) {
      yield tasksChanged({ id: "server" });
      yield* answer;
      throw new Error("Claude Code process exited with code 1");
    });
    const parts = await cli.run();
    expect(cli.count(parts, "error")).toBe(1);
    expect(cli.state).toEqual({ inputOpen: false, processEnded: true });
  });
});
