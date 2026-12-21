import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { Result } from "@praha/byethrow";
import { streamText } from "ai";
import {
  type CodexModel,
  codexModelSeriesOf,
  codexVersionNotice,
  latestCodexModels,
  probeCodex,
  toModelInfos,
} from "../../src/agents/status.ts";
import type { EvaluationSnapshot } from "../../src/chat/evaluation-cases.ts";
import { createCodexEvaluationModel } from "../../src/chat/evaluation-replay.ts";
import type { RateLimitSnapshot } from "../../src/chat/rate-limit.ts";
import {
  type AppServerProcess,
  CodexAppServerError,
  CodexImageInputError,
  CodexResumeBusyError,
  codexVersionOf,
} from "../../src/provider/codex/app-server.ts";
import {
  createCodex,
  readCodexRateLimits,
  toCodexTurnInput,
} from "../../src/provider/codex/codex-language-model.ts";
import { slackDraftOf } from "../../src/web/lib/slack-draft.ts";

import { createCodexWriterFixture } from "../helpers/codex-writer-fixture.ts";

// biome-ignore lint/suspicious/noExplicitAny: 台本の JSON-RPC メッセージは形を決めずに扱う
type Json = any;
type Message = { id?: number; method?: string; params?: Json; result?: Json };

/**
 * 台本どおりに答える Codex App Server。requests に、受け取った問い合わせを残す。
 * onRequest で、問い合わせへの応答と、そのあとに送る通知・問い合わせを決める。
 */
const fakeAppServer = (
  onRequest: (
    message: Message,
    send: (message: Message) => void,
  ) => unknown | undefined,
  userAgent = "fake",
) => {
  const requests: Message[] = [];
  const responses: Message[] = [];
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stdout = new ReadableStream<Uint8Array>({
    start: (c) => {
      controller = c;
    },
  });
  const exited = Promise.withResolvers<{ code: number; stderr: string }>();
  let killed = false;
  const send = (message: Message) => {
    if (killed) return;
    controller.enqueue(
      new TextEncoder().encode(`${JSON.stringify(message)}\n`),
    );
  };
  const process: AppServerProcess = {
    write: (line) => {
      const message = JSON.parse(line) as Message;
      if (message.method === undefined) {
        responses.push(message);
        return;
      }
      requests.push(message);
      if (message.id === undefined) return;
      const result =
        message.method === "initialize"
          ? { userAgent }
          : onRequest(message, send);
      queueMicrotask(() => send({ id: message.id, result: result ?? {} }));
    },
    stdout,
    exited: exited.promise,
    kill: () => {
      if (killed) return;
      killed = true;
      controller.close();
      exited.resolve({ code: 0, stderr: "" });
    },
  };
  return { spawn: () => process, requests, responses };
};

/** model/list の 1 件（#533）。 */
const codexModel = (
  model: string,
  overrides: Partial<CodexModel> = {},
): CodexModel => ({
  model,
  displayName: model.toUpperCase(),
  description: "",
  hidden: false,
  isDefault: false,
  supportedReasoningEfforts: [],
  ...overrides,
});

const collect = async (
  model: ReturnType<ReturnType<typeof createCodex>>,
  providerOptions: Record<string, unknown> = {},
) => {
  const result = streamText({
    model,
    prompt: "こんにちは",
    includeRawChunks: true,
    providerOptions: { "claude-code": providerOptions as never },
  });
  const parts: { type: string; [key: string]: unknown }[] = [];
  for await (const part of result.fullStream) parts.push(part);
  return parts;
};

test("thread/resume の writer 競合では turn/start を送らず、同じスレッドで一度だけ再試行できる（#662）", async () => {
  const fixture = createCodexWriterFixture();
  const model = createCodex({ spawn: fixture.spawn })("gpt-test");
  const options = { sessionId: fixture.threadId };
  const failed = await collect(model, options);
  expect(failed.find((part) => part.type === "error")?.error).toBeInstanceOf(
    CodexResumeBusyError,
  );
  expect(fixture.accepted).toEqual([]);

  const retried = await collect(model, options);
  expect(retried.find((part) => part.type === "text-delta")?.text).toContain(
    "こんにちは",
  );
  expect(fixture.accepted).toEqual(["こんにちは"]);
});

test("同じ Codex スレッドの再開は前の App Server プロセスの終了を待つ（#662）", async () => {
  const threadId = crypto.randomUUID();
  const exited = Promise.withResolvers<{ code: number; stderr: string }>();
  const complete = (message: Message, send: (message: Message) => void) => {
    if (message.method === "thread/resume") return { thread: { id: threadId } };
    if (message.method === "turn/start") {
      setTimeout(
        () =>
          send({
            method: "turn/completed",
            params: {
              threadId,
              turn: { id: "turn", status: "completed" },
            },
          }),
        0,
      );
      return { turn: { id: "turn" } };
    }
    return undefined;
  };
  const first = fakeAppServer(complete);
  const next = fakeAppServer(complete);
  const model = createCodex({
    spawn: () => ({ ...first.spawn(), exited: exited.promise }),
  })("gpt-test");
  const options = { sessionId: threadId };
  await collect(model, options);
  const later = collect(
    createCodex({ spawn: next.spawn })("gpt-test"),
    options,
  );
  await Bun.sleep(0);
  expect(next.requests).toEqual([]);

  exited.resolve({ code: 0, stderr: "" });
  await later;
  expect(
    next.requests.filter((message) => message.method === "turn/start"),
  ).toHaveLength(1);
});

describe("Codex の LanguageModel（#265）", () => {
  test("新しいスレッドを作って回答を流し、スレッド ID を system/init の形で知らせる", async () => {
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/start") {
        return { thread: { id: "thread-1" } };
      }
      if (message.method === "turn/start") {
        setTimeout(() => {
          send({
            method: "turn/started",
            params: { threadId: "thread-1", turn: { id: "turn-1" } },
          });
          send({
            method: "item/agentMessage/delta",
            params: { threadId: "thread-1", itemId: "m1", delta: "こん" },
          });
          send({
            method: "item/agentMessage/delta",
            params: { threadId: "thread-1", itemId: "m1", delta: "にちは" },
          });
          send({
            method: "item/completed",
            params: {
              threadId: "thread-1",
              item: { type: "agentMessage", id: "m1", text: "こんにちは" },
            },
          });
          send({
            method: "thread/tokenUsage/updated",
            params: {
              threadId: "thread-1",
              tokenUsage: {
                last: {
                  inputTokens: 10,
                  cachedInputTokens: 4,
                  cacheWriteInputTokens: 3,
                  outputTokens: 3,
                  reasoningOutputTokens: 1,
                },
              },
            },
          });
          send({
            method: "turn/completed",
            params: {
              threadId: "thread-1",
              turn: { id: "turn-1", status: "completed", error: null },
            },
          });
        }, 0);
        return { turn: { id: "turn-1" } };
      }
      return undefined;
    });
    const parts = await collect(
      createCodex({ spawn: server.spawn })("gpt-test"),
      {
        cwd: "/work",
        context: "参照資料",
      },
    );
    expect(parts.find((p) => p.type === "raw")?.rawValue).toEqual({
      type: "system",
      subtype: "init",
      session_id: "thread-1",
    });
    expect(
      parts.filter((p) => p.type === "text-delta").map((p) => p.text),
    ).toEqual(["こん", "にちは"]);
    expect(parts.find((p) => p.type === "finish")).toMatchObject({
      totalUsage: { inputTokens: 10, outputTokens: 3 },
    });
    expect(parts.find((p) => p.type === "finish-step")).toMatchObject({
      providerMetadata: {
        codex: {
          promptCache: {
            source: "codex",
            observedAt: expect.any(Number),
            model: "gpt-test",
            cacheReadTokens: 4,
            cacheWriteTokens: 3,
            uncachedInputTokens: 3,
          },
        },
      },
    });
    const start = server.requests.find((r) => r.method === "thread/start");
    expect(start?.params).toMatchObject({ model: "gpt-test", cwd: "/work" });
    const turn = server.requests.find((r) => r.method === "turn/start");
    expect(turn?.params.input[0].text).toBe("参照資料\n\nこんにちは");
  });

  test("セッション ID があれば thread/resume で続ける", async () => {
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/resume") {
        return { thread: { id: message.params.threadId } };
      }
      if (message.method === "turn/start") {
        setTimeout(
          () =>
            send({
              method: "turn/completed",
              params: {
                threadId: "saved",
                turn: { id: "t", status: "completed", error: null },
              },
            }),
          0,
        );
        return { turn: { id: "t" } };
      }
      return undefined;
    });
    const parts = await collect(
      createCodex({ spawn: server.spawn })("default"),
      {
        sessionId: "saved",
      },
    );
    expect(server.requests.map((r) => r.method)).toContain("thread/resume");
    expect(server.requests.map((r) => r.method)).not.toContain("thread/start");
    // 続けるときは init を出さない（セッション ID は変わらない）
    expect(parts.some((p) => p.type === "raw")).toBe(false);
  });

  test("指定した完了ターンから fork し、分岐先の ID でターンを始める", async () => {
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/fork") {
        return { thread: { id: "forked" } };
      }
      if (message.method === "turn/start") {
        setTimeout(
          () =>
            send({
              method: "turn/completed",
              params: {
                threadId: "forked",
                turn: { id: "new-turn", status: "completed" },
              },
            }),
          0,
        );
        return { turn: { id: "new-turn" } };
      }
      return undefined;
    });
    const parts = await collect(
      createCodex({ spawn: server.spawn })("default"),
      {
        sessionId: "source",
        resumeSessionAt: "source-turn",
        forkSession: true,
      },
    );
    expect(
      server.requests.find((r) => r.method === "thread/fork")?.params,
    ).toMatchObject({
      threadId: "source",
      lastTurnId: "source-turn",
      excludeTurns: true,
    });
    expect(
      server.requests.find((r) => r.method === "turn/start")?.params.threadId,
    ).toBe("forked");
    expect(parts.find((p) => p.type === "raw")?.rawValue).toMatchObject({
      type: "system",
      subtype: "init",
      session_id: "forked",
    });
    expect(parts.find((p) => p.type === "finish-step")).toMatchObject({
      providerMetadata: { codex: { threadId: "forked", turnId: "new-turn" } },
    });
  });

  test("タスク管理スレッドの monet のツール（#554）を、thread/resume の config で MCP サーバとして渡す", async () => {
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/resume") {
        return { thread: { id: message.params.threadId } };
      }
      if (message.method === "turn/start") {
        setTimeout(
          () =>
            send({
              method: "turn/completed",
              params: {
                threadId: "saved",
                turn: { id: "t", status: "completed", error: null },
              },
            }),
          0,
        );
        return { turn: { id: "t" } };
      }
      return undefined;
    });
    const monet = {
      command: "/usr/local/bin/monet",
      args: ["mcp"],
      env: { MONET_DB: "/data/db.sqlite" },
    };
    await collect(
      createCodex({ spawn: server.spawn, mcpServers: { monet } })("default"),
      { sessionId: "saved", additionalDirectories: ["/extra"] },
    );
    const resume = server.requests.find((r) => r.method === "thread/resume");
    expect(resume?.params.config).toEqual({
      sandbox_workspace_write: { writable_roots: ["/extra"] },
      mcp_servers: { monet },
    });
  });

  test("コマンド実行の承認を Monet の承認に回し、Bash のツールとして出す", async () => {
    const asked: { toolName: string; input: unknown }[] = [];
    const canUseTool: CanUseTool = async (toolName, input) => {
      asked.push({ toolName, input });
      return { behavior: "allow", updatedInput: input };
    };
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/start") return { thread: { id: "th" } };
      if (message.method === "turn/start") {
        setTimeout(() => {
          send({
            method: "item/started",
            params: {
              threadId: "th",
              item: {
                type: "commandExecution",
                id: "c1",
                command: "ls",
                cwd: "/work",
              },
            },
          });
          send({
            id: 900,
            method: "item/commandExecution/requestApproval",
            params: {
              threadId: "th",
              turnId: "t",
              itemId: "c1",
              command: "ls",
            },
          });
          setTimeout(() => {
            send({
              method: "item/completed",
              params: {
                threadId: "th",
                item: {
                  type: "commandExecution",
                  id: "c1",
                  command: "ls",
                  status: "completed",
                  aggregatedOutput: "a.txt",
                  exitCode: 0,
                },
              },
            });
            send({
              method: "turn/completed",
              params: {
                threadId: "th",
                turn: { id: "t", status: "completed", error: null },
              },
            });
          }, 20);
        }, 0);
        return { turn: { id: "t" } };
      }
      return undefined;
    });
    const parts = await collect(
      createCodex({ spawn: server.spawn, canUseTool })("default"),
    );
    expect(asked).toEqual([
      { toolName: "Bash", input: { command: "ls", cwd: undefined } },
    ]);
    expect(server.responses).toEqual([
      { id: 900, result: { decision: "accept" } },
    ]);
    expect(parts.find((p) => p.type === "tool-call")).toMatchObject({
      toolName: "Bash",
      toolCallId: "c1",
    });
    expect(parts.find((p) => p.type === "tool-result")).toMatchObject({
      toolCallId: "c1",
      output: "a.txt",
    });
  });

  test("本文が途中のコメントか最終回答か（phase）を、本文の providerMetadata に入れる（#300）", async () => {
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/start") return { thread: { id: "th" } };
      if (message.method === "turn/start") {
        setTimeout(() => {
          const message = (id: string, text: string, phase?: string) => {
            send({
              method: "item/agentMessage/delta",
              params: { threadId: "th", itemId: id, delta: text },
            });
            send({
              method: "item/completed",
              params: {
                threadId: "th",
                item: {
                  type: "agentMessage",
                  id,
                  text,
                  ...(phase === undefined ? {} : { phase }),
                },
              },
            });
          };
          message("m1", "資料を確認します", "commentary");
          message("m2", "結論です", "final_answer");
          message("m3", "区別なし");
          send({
            method: "turn/completed",
            params: {
              threadId: "th",
              turn: { id: "t", status: "completed", error: null },
            },
          });
        }, 0);
        return { turn: { id: "t" } };
      }
      return undefined;
    });
    const parts = await collect(
      createCodex({ spawn: server.spawn })("default"),
    );
    expect(
      parts
        .filter((p) => p.type === "text-end")
        .map((p) => p.providerMetadata ?? null),
    ).toEqual([
      { codex: { phase: "commentary" } },
      { codex: { phase: "final_answer" } },
      null,
    ]);
  });

  test("失敗したターンはエラーとして流す", async () => {
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/start") return { thread: { id: "th" } };
      if (message.method === "turn/start") {
        setTimeout(
          () =>
            send({
              method: "turn/completed",
              params: {
                threadId: "th",
                turn: {
                  id: "t",
                  status: "failed",
                  error: { message: "利用上限に達しました" },
                },
              },
            }),
          0,
        );
        return { turn: { id: "t" } };
      }
      return undefined;
    });
    const parts = await collect(
      createCodex({ spawn: server.spawn })("default"),
    );
    const error = parts.find((p) => p.type === "error");
    expect(String(error?.error)).toContain("利用上限に達しました");
  });
});

describe("Codex の状態（#265）", () => {
  test("見つからなければ、理由とインストールの手順を返す", async () => {
    const status = await probeCodex({ which: () => null, clientVersion: "0" });
    expect(status).toMatchObject({ state: "unavailable" });
    if (status.state !== "unavailable") throw new Error("unreachable");
    expect(status.reason).toContain("見つかりません");
    expect(status.setup.join("\n")).toContain("codex login");
  });

  test("ログインしていなければ、ログインの手順を返す", async () => {
    const server = fakeAppServer((message) =>
      message.method === "account/read" ? { account: null } : undefined,
    );
    const status = await probeCodex({
      which: () => "/bin/codex",
      spawn: server.spawn,
      clientVersion: "0",
    });
    expect(status).toMatchObject({
      state: "unavailable",
      reason: "Codex にログインしていません。",
    });
  });

  test("ログインしていれば、各系列の最新版のモデル一覧（既定のモデルを先頭、隠しモデルを除く）を返す", async () => {
    const server = fakeAppServer((message) => {
      if (message.method === "account/read")
        return { account: { type: "chatgpt" } };
      if (message.method === "model/list") {
        return {
          data: [
            codexModel("gpt-6.1-astra", {
              supportedReasoningEfforts: [
                { reasoningEffort: "minimal" },
                { reasoningEffort: "high" },
              ],
            }),
            codexModel("gpt-6.1-sol", { isDefault: true }),
            codexModel("gpt-6.3-sol", { hidden: true }),
          ],
        };
      }
      return undefined;
    });
    const status = await probeCodex({
      which: () => "/bin/codex",
      spawn: server.spawn,
      clientVersion: "0",
    });
    expect(status.state).toBe("ready");
    if (status.state !== "ready") throw new Error("unreachable");
    expect(
      status.models.map((m) => [m.value, m.supportedEffortLevels]),
    ).toEqual([
      ["gpt-6.1-sol", []],
      ["gpt-6.1-astra", ["high"]],
    ]);
    // userAgent からバージョンが読めなければ、案内は出さない
    expect(status.notice).toBeUndefined();
  });

  test("model/list が nextCursor を返す間は、後続のページも読む（#533）", async () => {
    const server = fakeAppServer((message) => {
      if (message.method === "account/read")
        return { account: { type: "chatgpt" } };
      if (message.method === "model/list") {
        return message.params?.cursor === "page-2"
          ? { data: [codexModel("gpt-6.2-astra")], nextCursor: null }
          : { data: [codexModel("gpt-6.2-sol")], nextCursor: "page-2" };
      }
      return undefined;
    });
    const status = await probeCodex({
      which: () => "/bin/codex",
      spawn: server.spawn,
      clientVersion: "0",
    });
    if (status.state !== "ready") throw new Error("unreachable");
    expect(status.models.map((m) => m.value)).toEqual([
      "gpt-6.2-astra",
      "gpt-6.2-sol",
    ]);
    expect(
      server.requests
        .filter((m) => m.method === "model/list")
        .map((m) => m.params),
    ).toEqual([{}, { cursor: "page-2" }]);
  });

  test("Codex CLI が 0.166.0 より古ければ、GPT-6.2 のための更新の案内を出す（#533）", async () => {
    const server = fakeAppServer((message) => {
      if (message.method === "account/read")
        return { account: { type: "chatgpt" } };
      if (message.method === "model/list")
        return { data: [codexModel("gpt-6.1-sol", { isDefault: true })] };
      return undefined;
    }, "monet/0.165.0 (Mac OS 15.0.0; arm64) vscode/1.0");
    const status = await probeCodex({
      which: () => "/bin/codex",
      spawn: server.spawn,
      clientVersion: "0",
    });
    if (status.state !== "ready") throw new Error("unreachable");
    expect(status.notice).toContain("Codex CLI 0.165.0");
    expect(status.notice).toContain("0.166.0 以降に更新");
  });

  test("Codex の userAgent からバージョンを読み、0.166.0 以降なら案内を出さない（#533）", () => {
    expect(codexVersionOf("monet/0.174.0 (Ubuntu 24.4.0; x86_64) linux")).toBe(
      "0.174.0",
    );
    expect(codexVersionOf("fake")).toBeUndefined();
    expect(codexVersionOf(undefined)).toBeUndefined();
    expect(codexVersionNotice("0.165.9")).toContain("0.165.9");
    expect(codexVersionNotice("0.166.0")).toBeUndefined();
    expect(codexVersionNotice("1.0.0")).toBeUndefined();
    expect(codexVersionNotice(undefined)).toBeUndefined();
  });

  test("各系列（astra・sol・terra・luna）の最新版だけを選び、4 系列以外と隠しモデルは出さない（#533）", () => {
    // Codex CLI 0.174.0 の model/list の返り値（ログインなし）
    const listed = [
      codexModel("gpt-6.2-sol", {
        displayName: "GPT-6.2-Sol",
        isDefault: true,
      }),
      codexModel("gpt-6.2-astra", { displayName: "GPT-6.2-Astra" }),
      codexModel("gpt-6.1-terra", { displayName: "GPT-6.1 Terra" }),
      codexModel("gpt-6.1-sol"),
      codexModel("gpt-6-astra"),
      codexModel("gpt-6-sol"),
      codexModel("gpt-6-luna"),
      codexModel("gpt-5.6-sol"),
      codexModel("gpt-5.6-terra"),
      codexModel("gpt-5.6-luna"),
      codexModel("gpt-5.5"),
    ];
    expect(latestCodexModels(listed).map((m) => m.model)).toEqual([
      "gpt-6.2-sol",
      "gpt-6.2-astra",
      "gpt-6.1-terra",
      "gpt-6-luna",
    ]);
    // 新しい版が出れば切り替わる。隠しモデルは数えない。バージョンは数として比べる（6.10 > 6.9）
    expect(
      latestCodexModels([
        ...listed,
        codexModel("gpt-6.10-luna"),
        codexModel("gpt-6.9-luna"),
        codexModel("gpt-7-astra", { hidden: true }),
        codexModel("gpt-6.3-mini"),
      ]).map((m) => m.model),
    ).toEqual([
      "gpt-6.2-sol",
      "gpt-6.2-astra",
      "gpt-6.1-terra",
      "gpt-6.10-luna",
    ]);
    // id が系列の形でなくても、表示名で系列とバージョンを読む
    expect(
      codexModelSeriesOf({ model: "codex-x", displayName: "GPT-6.3 Terra" }),
    ).toEqual({ series: "terra", version: [6, 3] });
    // 表示対象のモデルが無い系列は出さない。既定のモデルが選ばれなければ、系列の順に並べる
    expect(
      latestCodexModels([
        codexModel("gpt-6-luna"),
        codexModel("gpt-6-sol"),
        codexModel("gpt-5.5", { isDefault: true }),
      ]).map((m) => m.model),
    ).toEqual(["gpt-6-sol", "gpt-6-luna"]);
  });

  test("4 系列のモデルが無ければ、使えない理由を返す（#533）", async () => {
    const server = fakeAppServer((message) => {
      if (message.method === "account/read")
        return { account: { type: "chatgpt" } };
      if (message.method === "model/list")
        return { data: [codexModel("gpt-5.5", { isDefault: true })] };
      return undefined;
    });
    expect(
      await probeCodex({
        which: () => "/bin/codex",
        spawn: server.spawn,
        clientVersion: "0",
      }),
    ).toMatchObject({ state: "unavailable" });
  });

  test("toModelInfos は effort の無いモデルを supportsEffort: false にする", () => {
    expect(
      toModelInfos([codexModel("gpt-6-sol", { isDefault: true })])[0]
        ?.supportsEffort,
    ).toBe(false);
  });
});

describe("Codex の利用枠（#549）", () => {
  test("readCodexRateLimits は account/rateLimits/read の応答を RateLimitSnapshot に変換する", async () => {
    const server = fakeAppServer((message) => {
      if (message.method === "account/rateLimits/read") {
        return {
          rateLimits: {
            limitId: "codex",
            primary: {
              usedPercent: 30,
              windowDurationMins: 300,
              resetsAt: 1795494000,
            },
            secondary: {
              usedPercent: 55,
              windowDurationMins: 10080,
              resetsAt: 1795633200,
            },
          },
        };
      }
      return undefined;
    });
    const result = await readCodexRateLimits({
      spawn: server.spawn,
      clientVersion: "0",
      now: () => 1000,
    });
    expect(Result.isSuccess(result)).toBe(true);
    if (Result.isFailure(result)) return;
    expect(result.value).toEqual({
      observedAt: 1000,
      status: "allowed",
      rateLimitType: "five_hour",
      resetsAt: 1795494000_000,
      windows: [
        {
          type: "five_hour",
          windowDurationMins: 300,
          utilization: 0.3,
          resetsAt: 1795494000_000,
          status: "allowed",
        },
        {
          type: "seven_day",
          windowDurationMins: 10080,
          utilization: 0.55,
          resetsAt: 1795633200_000,
          status: "allowed",
        },
      ],
    });
    expect(server.requests.map((r) => r.method)).toContain(
      "account/rateLimits/read",
    );
  });

  test("回答完了後に account/rateLimits/read を読んで onRateLimit を呼ぶ", async () => {
    const observed: RateLimitSnapshot[] = [];
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/start") return { thread: { id: "th" } };
      if (message.method === "turn/start") {
        setTimeout(() => {
          send({
            method: "turn/completed",
            params: {
              threadId: "th",
              turn: { id: "t1", status: "completed", error: null },
            },
          });
        }, 0);
        return { turn: { id: "t1" } };
      }
      if (message.method === "account/rateLimits/read") {
        return {
          rateLimits: {
            primary: {
              usedPercent: 48,
              windowDurationMins: 180,
              resetsAt: 1795494000,
            },
          },
        };
      }
      return undefined;
    });
    await collect(
      createCodex({
        spawn: server.spawn,
        onRateLimit: (snapshot) => observed.push(snapshot),
      })("gpt-test"),
    );
    expect(observed).toHaveLength(1);
    expect(observed[0]?.windows[0]).toMatchObject({
      type: "mins_180",
      windowDurationMins: 180,
      utilization: 0.48,
    });
  });
});

test("評価ケースの再実行では、保存しない新しいスレッドで評価用のツールだけを使い、シェルと利用者の MCP サーバを止める（#721）", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "monet-codex-evaluation-"));
  try {
    await writeFile(join(workspace, "AGENTS.md"), "今の手順");
    const snapshot: EvaluationSnapshot = {
      history: [],
      question: { role: "user", text: "担当者を教えて", tools: [] },
      originalAnswer: [
        {
          role: "assistant",
          text: "分かりません。",
          tools: [
            {
              toolName: "external.lookup",
              input: { organization: "会社A" },
              output: { owner: "人物A" },
            },
          ],
        },
      ],
      context: {
        environment: "検証",
        agent: "codex",
        model: "gpt-test",
        task: "",
        references: [],
        tools: [],
        cwd: workspace,
        gitCommit: null,
      },
    };
    const toolCall = (id: number, tool: string, args: unknown) => ({
      id,
      method: "item/tool/call",
      params: {
        threadId: "ev",
        turnId: "t",
        callId: `call-${id}`,
        namespace: null,
        tool,
        arguments: args,
      },
    });
    const server = fakeAppServer((message, send) => {
      if (message.method === "config/read") {
        return {
          config: {
            mcp_servers: { node_repl: { command: "node" }, slack: {} },
          },
        };
      }
      if (message.method === "thread/start") return { thread: { id: "ev" } };
      if (message.method !== "turn/start") return undefined;
      setTimeout(() => {
        send({
          method: "item/started",
          params: {
            threadId: "ev",
            item: {
              type: "dynamicToolCall",
              id: "call-901",
              tool: "evaluation_read_file",
              arguments: { path: "AGENTS.md" },
            },
          },
        });
        send(toolCall(901, "evaluation_read_file", { path: "AGENTS.md" }));
        send(toolCall(902, "evaluation_read_file", { path: "../outside" }));
        send(
          toolCall(903, "external_lookup", {
            organization: "会社A",
          }),
        );
        send(toolCall(904, "shell", { command: "ls" }));
        send({
          id: 905,
          method: "item/commandExecution/requestApproval",
          params: { threadId: "ev", turnId: "t", itemId: "c1", command: "ls" },
        });
        setTimeout(() => {
          send({
            method: "item/completed",
            params: {
              threadId: "ev",
              item: {
                type: "dynamicToolCall",
                id: "call-901",
                tool: "evaluation_read_file",
                arguments: { path: "AGENTS.md" },
                status: "completed",
                success: true,
                contentItems: [{ type: "inputText", text: "今の手順" }],
              },
            },
          });
          send({
            method: "item/completed",
            params: {
              threadId: "ev",
              item: {
                type: "agentMessage",
                id: "m1",
                text: "人物Aです。",
                phase: "final_answer",
              },
            },
          });
          send({
            method: "turn/completed",
            params: {
              threadId: "ev",
              turn: { id: "t", status: "completed", error: null },
            },
          });
        }, 100);
      }, 0);
      return { turn: { id: "t" } };
    });
    const parts = await collect(
      createCodexEvaluationModel(workspace, snapshot, { spawn: server.spawn }),
      // 元のスレッドの指定があっても使わない
      { sessionId: "original", resumeSessionAt: "turn-1", forkSession: true },
    );

    const initialize = server.requests.find((r) => r.method === "initialize");
    expect(initialize?.params.capabilities).toEqual({ experimentalApi: true });
    expect(server.requests.map((r) => r.method)).not.toContain("thread/resume");
    expect(server.requests.map((r) => r.method)).not.toContain("thread/fork");
    const start = server.requests.find((r) => r.method === "thread/start");
    expect(start?.params).toMatchObject({
      model: "gpt-test",
      approvalPolicy: "never",
      sandbox: "read-only",
      ephemeral: true,
    });
    expect(start?.params.threadId).toBeUndefined();
    expect(start?.params.developerInstructions).toContain("SKILL.md");
    expect(start?.params.config).toMatchObject({
      web_search: "disabled",
      "mcp_servers.node_repl.enabled": false,
      "mcp_servers.slack.enabled": false,
      features: {
        shell_tool: false,
        unified_exec: false,
        apps: false,
        plugins: false,
        hooks: false,
      },
    });
    expect(
      start?.params.dynamicTools.map((tool: { name: string }) => tool.name),
    ).toEqual([
      "external_lookup",
      "evaluation_read_file",
      "evaluation_list_directory",
    ]);

    const responseOf = (id: number) =>
      server.responses.find((r) => r.id === id)?.result;
    // 作業ディレクトリの中だけを読み、記録した結果を返す。それ以外のツールと承認は断る
    expect(responseOf(901)).toEqual({
      success: true,
      contentItems: [{ type: "inputText", text: "今の手順" }],
    });
    expect(responseOf(902)?.success).toBe(false);
    expect(responseOf(903)).toEqual({
      success: true,
      contentItems: [{ type: "inputText", text: '{"owner":"人物A"}' }],
    });
    expect(responseOf(904)?.success).toBe(false);
    expect(responseOf(905)).toEqual({ decision: "decline" });

    expect(parts.find((p) => p.type === "tool-call")).toMatchObject({
      toolName: "evaluation_read_file",
      input: { path: "AGENTS.md" },
    });
    expect(parts.find((p) => p.type === "tool-result")).toMatchObject({
      toolName: "evaluation_read_file",
      output: "今の手順",
    });
    expect(
      parts
        .filter((p) => p.type === "text-delta")
        .map((p) => p.text)
        .join(""),
    ).toBe("人物Aです。");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("Codex の mcpToolCall（slack_send_message_draft）の変換結果が Slack 下書きカードとして読める（#849）", async () => {
  const server = fakeAppServer((message, send) => {
    if (message.method === "thread/start")
      return { thread: { id: "th-slack" } };
    if (message.method === "turn/start") {
      setTimeout(() => {
        send({
          method: "item/completed",
          params: {
            threadId: "th-slack",
            item: {
              type: "mcpToolCall",
              id: "mcp-1",
              server: "slack",
              tool: "slack_send_message_draft",
              status: "completed",
              arguments: {
                channel_id: "C0123",
                thread_ts: "1700000000.000200",
                message: "**了解です**\n確認しました。",
              },
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      channel_link: "https://example.slack.com/archives/C0123",
                      channel_info: { id: "C0123", name: "dev-team" },
                      draft_id: "Dr0123",
                      widget_id: "W0123",
                    }),
                  },
                ],
                structuredContent: null,
                _meta: null,
              },
            },
          },
        });
        send({
          method: "item/completed",
          params: {
            threadId: "th-slack",
            item: {
              type: "mcpToolCall",
              id: "mcp-2",
              server: "slack",
              tool: "slack_send_message_draft",
              status: "failed",
              arguments: {
                channel_id: "C0123",
                message: "失敗した下書き",
              },
              error: { message: "not_in_channel" },
            },
          },
        });
        send({
          method: "turn/completed",
          params: {
            threadId: "th-slack",
            turn: { id: "t-slack", status: "completed", error: null },
          },
        });
      }, 0);
      return { turn: { id: "t-slack" } };
    }
    return undefined;
  });

  const parts = await collect(createCodex({ spawn: server.spawn })("gpt-test"));
  const successCall = parts.find(
    (p) => p.type === "tool-call" && p.toolCallId === "mcp-1",
  );
  const successResult = parts.find(
    (p) => p.type === "tool-result" && p.toolCallId === "mcp-1",
  );
  expect(successCall?.toolName).toBe("mcp__slack__slack_send_message_draft");
  expect(
    slackDraftOf({
      toolName: String(successCall?.toolName),
      state: "output-available",
      input: successCall?.input,
      output: successResult?.output,
    }),
  ).toEqual({
    channelName: "dev-team",
    threadReply: true,
    message: "**了解です**\n確認しました。",
    url: "https://example.slack.com/archives/C0123/p1700000000000200",
  });

  const failedCall = parts.find(
    (p) => p.type === "tool-call" && p.toolCallId === "mcp-2",
  );
  const failedError = parts.find(
    (p) => p.type === "tool-error" && p.toolCallId === "mcp-2",
  );
  expect(failedError).toBeDefined();
  expect(
    slackDraftOf({
      toolName: String(failedCall?.toolName),
      state: "output-error",
      input: failedCall?.input,
      output: undefined,
    }),
  ).toBeUndefined();
});

describe("Codex への画像添付（#850）", () => {
  test("toCodexTurnInput は本文と複数画像を turn/start の input に変換する", () => {
    expect(toCodexTurnInput("こんにちは", [])).toEqual([
      { type: "text", text: "こんにちは", text_elements: [] },
    ]);
    expect(
      toCodexTurnInput("2 枚を比較して", [
        { mediaType: "image/png", base64: "AQID" },
        { mediaType: "image/jpeg", base64: "BAUG" },
      ]),
    ).toEqual([
      { type: "text", text: "2 枚を比較して", text_elements: [] },
      { type: "image", url: "data:image/png;base64,AQID" },
      { type: "image", url: "data:image/jpeg;base64,BAUG" },
    ]);
    expect(
      toCodexTurnInput("", [{ mediaType: "image/webp", base64: "WFla" }]),
    ).toEqual([{ type: "image", url: "data:image/webp;base64,WFla" }]);
  });

  test("複数枚の添付画像を本文と一緒に turn/start へ渡し、警告を出さない", async () => {
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/start")
        return { thread: { id: "th-img" } };
      if (message.method === "turn/start") {
        setTimeout(() => {
          send({
            method: "item/agentMessage/delta",
            params: { threadId: "th-img", itemId: "m1", delta: "確認しました" },
          });
          send({
            method: "turn/completed",
            params: {
              threadId: "th-img",
              turn: { id: "turn-img", status: "completed", error: null },
            },
          });
        }, 0);
        return { turn: { id: "turn-img" } };
      }
      return undefined;
    });
    const model = createCodex({ spawn: server.spawn })("gpt-test");
    const result = streamText({
      model,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "file",
              mediaType: "image/png",
              data: "data:image/png;base64,AQID",
            },
            {
              type: "file",
              mediaType: "image/jpeg",
              data: "data:image/jpeg;base64,BAUG",
            },
            {
              type: "file",
              mediaType: "image/gif",
              data: "data:image/gif;base64,R0lG",
            },
            {
              type: "file",
              mediaType: "image/webp",
              data: "data:image/webp;base64,WFla",
            },
            { type: "text", text: "画像の内容を教えて" },
          ],
        },
      ],
      providerOptions: { "claude-code": { context: "参照資料" } as never },
    });
    const parts: { type: string; [key: string]: unknown }[] = [];
    for await (const part of result.fullStream) parts.push(part);

    const startStep = parts.find((p) => p.type === "start-step");
    expect(startStep?.warnings).toEqual([]);
    const turn = server.requests.find((r) => r.method === "turn/start");
    expect(turn?.params.input).toEqual([
      {
        type: "text",
        text: "参照資料\n\n画像の内容を教えて",
        text_elements: [],
      },
      { type: "image", url: "data:image/png;base64,AQID" },
      { type: "image", url: "data:image/jpeg;base64,BAUG" },
      { type: "image", url: "data:image/gif;base64,R0lG" },
      { type: "image", url: "data:image/webp;base64,WFla" },
    ]);
    expect(
      parts
        .filter((p) => p.type === "text-delta")
        .map((p) => p.text)
        .join(""),
    ).toBe("確認しました");
  });

  test("分岐（サイドチャット）でも画像のみ・画像付き送信が turn/start に届く", async () => {
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/fork")
        return { thread: { id: "fork-img" } };
      if (message.method === "turn/start") {
        setTimeout(() => {
          send({
            method: "turn/completed",
            params: {
              threadId: "fork-img",
              turn: { id: "turn-2", status: "completed", error: null },
            },
          });
        }, 0);
        return { turn: { id: "turn-2" } };
      }
      return undefined;
    });
    const model = createCodex({ spawn: server.spawn })("gpt-test");
    const result = streamText({
      model,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "file",
              mediaType: "image/png",
              data: "data:image/png;base64,AQID",
            },
          ],
        },
      ],
      providerOptions: {
        "claude-code": {
          sessionId: "parent-thread",
          resumeSessionAt: "parent-turn",
          forkSession: true,
        } as never,
      },
    });
    for await (const _ of result.fullStream) {
      // consume
    }
    const turn = server.requests.find((r) => r.method === "turn/start");
    expect(turn?.params.threadId).toBe("fork-img");
    expect(turn?.params.input).toEqual([
      { type: "image", url: "data:image/png;base64,AQID" },
    ]);
  });

  test("Codex に渡せないファイルパーツがある場合は turn/start を呼ばず CodexImageInputError にする", async () => {
    let spawned = false;
    const model = createCodex({
      spawn: () => {
        spawned = true;
        throw new Error("should not spawn");
      },
    })("gpt-test");
    const { stream } = await model.doStream({
      prompt: [
        {
          role: "user",
          content: [
            {
              type: "file",
              mediaType: "image/svg+xml",
              data: { type: "data", data: new Uint8Array([1, 2, 3]) },
            },
            { type: "text", text: "これを読んで" },
          ],
        },
      ],
    });
    const parts: { type: string; error?: unknown }[] = [];
    for await (const part of stream) parts.push(part as never);

    expect(spawned).toBe(false);
    const error = parts.find((p) => p.type === "error")?.error;
    expect(error).toBeInstanceOf(CodexImageInputError);
    expect((error as CodexImageInputError).detail).toContain("image/svg+xml");
  });

  test("画像付き送信で Codex が画像非対応エラーを返したときは CodexImageInputError にする", async () => {
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/start")
        return { thread: { id: "th-err" } };
      if (message.method === "turn/start") {
        setTimeout(() => {
          send({
            method: "turn/completed",
            params: {
              threadId: "th-err",
              turn: {
                id: "turn-err",
                status: "failed",
                error: { message: "Model does not support image inputs" },
              },
            },
          });
        }, 0);
        return { turn: { id: "turn-err" } };
      }
      return undefined;
    });
    const model = createCodex({ spawn: server.spawn })("gpt-test");
    const { stream } = await model.doStream({
      prompt: [
        {
          role: "user",
          content: [
            {
              type: "file",
              mediaType: "image/png",
              data: { type: "data", data: new Uint8Array([1, 2, 3]) },
            },
            { type: "text", text: "読んで" },
          ],
        },
      ],
    });
    const parts: { type: string; error?: unknown }[] = [];
    for await (const part of stream) parts.push(part as never);

    const error = parts.find((p) => p.type === "error")?.error;
    expect(error).toBeInstanceOf(CodexImageInputError);
    expect((error as CodexImageInputError).detail).toContain(
      "Model does not support image inputs",
    );
  });

  test("画像なし送信の turn/completed 失敗は CodexAppServerError にする", async () => {
    const server = fakeAppServer((message, send) => {
      if (message.method === "thread/start") return { thread: { id: "th-f" } };
      if (message.method === "turn/start") {
        setTimeout(() => {
          send({
            method: "turn/completed",
            params: {
              threadId: "th-f",
              turn: {
                id: "turn-f",
                status: "failed",
                error: { message: "rate limit exceeded" },
              },
            },
          });
        }, 0);
        return { turn: { id: "turn-f" } };
      }
      return undefined;
    });
    const parts = await collect(
      createCodex({ spawn: server.spawn })("gpt-test"),
    );
    const error = parts.find((p) => p.type === "error")?.error;
    expect(error).toBeInstanceOf(CodexAppServerError);
    expect(error).not.toBeInstanceOf(CodexImageInputError);
  });
});

test("MCP のアプリ承認は同じ要求へ選択した値だけを返し、拒否・不正な選択・別ターンを区別する（#868）", async () => {
  const asked: unknown[] = [];
  const canUseTool: CanUseTool = async (name, input) => {
    asked.push([name, input]);
    if (asked.length === 2) return { behavior: "deny", message: "拒否" };
    return {
      behavior: "allow",
      updatedInput: { answers: { scope: asked.length === 1 ? "0" : "2" } },
    };
  };
  const server = fakeAppServer((message, send) => {
    if (message.method === "thread/start") return { thread: { id: "th" } };
    if (message.method === "turn/start") {
      setTimeout(() => {
        for (const id of [1, 2, 3, 4, 5])
          send({
            id: 900 + id,
            method: "mcpServer/elicitation/request",
            params: {
              threadId: "th",
              turnId: id === 4 ? "stale" : "t",
              mode: id === 5 ? "url" : "form",
              serverName: "computer-use",
              message: "Google Chrome を操作しますか？",
              requestedSchema: {
                type: "object",
                properties: {
                  scope: {
                    type: "string",
                    enum: ["once", "always"],
                    default: "always",
                  },
                },
              },
            },
          });
        setTimeout(
          () =>
            send({
              method: "turn/completed",
              params: {
                threadId: "th",
                turn: { id: "t", status: "completed", error: null },
              },
            }),
          25,
        );
      }, 0);
      return { turn: { id: "t" } };
    }
  });
  await collect(createCodex({ spawn: server.spawn, canUseTool })("default"));
  expect(asked).toHaveLength(3);
  expect(asked[0]).toMatchObject([
    "CodexMcpElicitation",
    { server: "computer-use", message: "Google Chrome を操作しますか？" },
  ]);
  expect(server.responses.sort((a, b) => Number(a.id) - Number(b.id))).toEqual([
    { id: 901, result: { action: "accept", content: { scope: "once" } } },
    { id: 902, result: { action: "decline", content: null } },
    { id: 903, result: { action: "decline", content: null } },
    { id: 904, result: { action: "cancel", content: null } },
    { id: 905, result: { action: "decline", content: null } },
  ]);
});

describe("Codex Fast モード（serviceTier）", () => {
  const completeTurn = (message: Message, send: (message: Message) => void) => {
    if (
      message.method === "thread/start" ||
      message.method === "thread/resume" ||
      message.method === "thread/fork"
    ) {
      return { thread: { id: "th-fast" } };
    }
    if (message.method === "turn/start") {
      setTimeout(() => {
        send({
          method: "turn/completed",
          params: {
            threadId: "th-fast",
            turn: { id: "turn-fast", status: "completed" },
          },
        });
      }, 0);
      return { turn: { id: "turn-fast" } };
    }
    return undefined;
  };

  test("fastMode: true で thread/start と turn/start に serviceTier: 'fast' を送る", async () => {
    const server = fakeAppServer(completeTurn);
    await collect(createCodex({ spawn: server.spawn })("gpt-6.2-astra"), {
      fastMode: true,
    });
    const threadStart = server.requests.find(
      (r) => r.method === "thread/start",
    );
    const turnStart = server.requests.find((r) => r.method === "turn/start");
    expect(threadStart?.params?.serviceTier).toBe("fast");
    expect(turnStart?.params?.serviceTier).toBe("fast");
  });

  test("fastMode: false で thread/start と turn/start に serviceTier: null を明示指定する", async () => {
    const server = fakeAppServer(completeTurn);
    await collect(createCodex({ spawn: server.spawn })("gpt-6.2-astra"), {
      fastMode: false,
    });
    const threadStart = server.requests.find(
      (r) => r.method === "thread/start",
    );
    const turnStart = server.requests.find((r) => r.method === "turn/start");
    expect(threadStart?.params).toHaveProperty("serviceTier", null);
    expect(turnStart?.params).toHaveProperty("serviceTier", null);
  });

  test("fastMode が未指定なら serviceTier キーを省略する", async () => {
    const server = fakeAppServer(completeTurn);
    await collect(createCodex({ spawn: server.spawn })("gpt-6.2-astra"));
    const threadStart = server.requests.find(
      (r) => r.method === "thread/start",
    );
    const turnStart = server.requests.find((r) => r.method === "turn/start");
    expect(threadStart?.params).not.toHaveProperty("serviceTier");
    expect(turnStart?.params).not.toHaveProperty("serviceTier");
  });

  test("thread/resume と thread/fork でも fastMode に応じた serviceTier を送る", async () => {
    const resumeServer = fakeAppServer(completeTurn);
    await collect(createCodex({ spawn: resumeServer.spawn })("gpt-6.2-astra"), {
      sessionId: "th-existing",
      fastMode: true,
    });
    expect(
      resumeServer.requests.find((r) => r.method === "thread/resume")?.params
        ?.serviceTier,
    ).toBe("fast");
    expect(
      resumeServer.requests.find((r) => r.method === "turn/start")?.params
        ?.serviceTier,
    ).toBe("fast");

    const forkServer = fakeAppServer(completeTurn);
    await collect(createCodex({ spawn: forkServer.spawn })("gpt-6.2-astra"), {
      sessionId: "th-existing",
      resumeSessionAt: "turn-1",
      forkSession: true,
      fastMode: false,
    });
    expect(
      forkServer.requests.find((r) => r.method === "thread/fork")?.params,
    ).toHaveProperty("serviceTier", null);
    expect(
      forkServer.requests.find((r) => r.method === "turn/start")?.params,
    ).toHaveProperty("serviceTier", null);
  });

  test("toModelInfos は serviceTiers と additionalSpeedTiers から supportsFastMode を判定する", () => {
    const infos = toModelInfos([
      codexModel("gpt-6.2-astra", {
        isDefault: true,
        serviceTiers: [{ id: "priority", name: "Fast", description: "" }],
      }),
      codexModel("gpt-6.2-sol", {
        serviceTiers: [],
      }),
      codexModel("gpt-6.2-terra", {
        additionalSpeedTiers: ["fast"],
      }),
      codexModel("gpt-6.2-luna"),
    ]);
    expect(
      infos.find((m) => m.value === "gpt-6.2-astra")?.supportsFastMode,
    ).toBe(true);
    expect(infos.find((m) => m.value === "gpt-6.2-sol")?.supportsFastMode).toBe(
      false,
    );
    expect(
      infos.find((m) => m.value === "gpt-6.2-terra")?.supportsFastMode,
    ).toBe(true);
    expect(infos.find((m) => m.value === "gpt-6.2-luna")).not.toHaveProperty(
      "supportsFastMode",
    );
  });
});

test("再試行するエラーは通知だけを流し、続く回答を受け取る（#888）", async () => {
  const server = fakeAppServer((m, send) => {
    if (m.method === "thread/start") return { thread: { id: "thread" } };
    if (m.method === "turn/start") {
      setTimeout(() => {
        send({
          method: "error",
          params: {
            threadId: "thread",
            willRetry: true,
            error: { message: "Reconnecting 1/5: server_overloaded" },
          },
        });
        send({
          method: "item/agentMessage/delta",
          params: {
            threadId: "thread",
            itemId: "answer",
            delta: "再開しました",
          },
        });
        send({
          method: "turn/completed",
          params: {
            threadId: "thread",
            turn: { id: "turn", status: "completed" },
          },
        });
      }, 0);
      return { turn: { id: "turn" } };
    }
  });
  const parts = await collect(createCodex({ spawn: server.spawn })("gpt-test"));
  expect(parts.some((p) => p.type === "error")).toBe(false);
  expect(parts.filter((p) => p.type === "raw").at(-1)?.rawValue).toMatchObject({
    subtype: "api_retry",
    error: "Reconnecting 1/5: server_overloaded",
  });
  expect(parts.find((p) => p.type === "text-delta")?.text).toBe("再開しました");
});
