import { describe, expect, mock, test } from "bun:test";
import type {
  CopilotSession,
  CreateSessionOptions,
  PermissionRequest,
  ResumeSessionOptions,
} from "@microsoft/copilot-sdk";
import { createRouterClient } from "@orpc/server";
import type { AgentStatuses } from "../../src/agents/status.ts";
import {
  branchSummaryOf,
  sideReceiptKey,
} from "../../src/chat/branch-summary.ts";
import type { ChatMessageMetadata } from "../../src/chat/chat-service.ts";
import type { AppServerProcess } from "../../src/provider/codex/app-server.ts";
import { createCodex } from "../../src/provider/codex/codex-language-model.ts";
import type { CopilotConnection } from "../../src/provider/copilot/client.ts";
import { CopilotLanguageModel } from "../../src/provider/copilot/copilot-language-model.ts";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

// biome-ignore lint/suspicious/noExplicitAny: テスト用 JSON-RPC メッセージ
type Json = any;
type RpcMessage = {
  id?: number;
  method?: string;
  params?: Json;
  result?: Json;
  error?: { code: number; message: string };
};

const BOTH_READY: AgentStatuses = {
  codex: {
    state: "ready",
    models: [
      {
        value: "gpt-test",
        displayName: "GPT Test",
        description: "",
        supportsEffort: true,
        supportedEffortLevels: ["low", "medium", "high"],
      },
    ],
  },
  copilot: {
    state: "ready",
    models: [
      {
        value: "copilot-test",
        displayName: "Copilot Test",
        description: "",
        supportsEffort: false,
        supportedEffortLevels: [],
      },
    ],
  },
};

const userMessage = (text: string) => ({
  id: crypto.randomUUID(),
  role: "user" as const,
  parts: [{ type: "text" as const, text }],
});

const drain = async (iterable: AsyncIterable<unknown>) => {
  const chunks: unknown[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
};

type CodexScriptHandler = (ctx: {
  method: string;
  params: Json;
  send: (msg: RpcMessage) => void;
  requestApproval: (
    method: string,
    params: Record<string, unknown>,
  ) => Promise<Json>;
  onInterrupt: (handler: () => void) => void;
  respondError: (message: string) => {
    error: { code: number; message: string };
  };
}) => unknown | Promise<unknown>;

/** 複数ターンの Codex App Server を台本駆動するテストハーネス。 */
const createCodexHarness = (handler: CodexScriptHandler) => {
  const requests: RpcMessage[] = [];
  let threadCounter = 0;
  let turnCounter = 0;
  const spawn = (): AppServerProcess => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stdout = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
    });
    const exited = Promise.withResolvers<{ code: number; stderr: string }>();
    let killed = false;
    let nextServerReqId = 1000;
    const pendingServerReqs = new Map<number, (result: Json) => void>();
    let interruptHandler: (() => void) | undefined;

    const send = (msg: RpcMessage) => {
      if (killed) return;
      controller.enqueue(new TextEncoder().encode(`${JSON.stringify(msg)}\n`));
    };
    const requestApproval = (
      method: string,
      params: Record<string, unknown>,
    ) => {
      const id = ++nextServerReqId;
      return new Promise<Json>((resolve) => {
        pendingServerReqs.set(id, resolve);
        send({ id, method, params });
      });
    };

    const proc: AppServerProcess = {
      write: (line) => {
        const msg = JSON.parse(line) as RpcMessage;
        if (msg.method === undefined && typeof msg.id === "number") {
          const resolve = pendingServerReqs.get(msg.id);
          if (resolve) {
            pendingServerReqs.delete(msg.id);
            resolve(msg.result);
          }
          return;
        }
        requests.push(msg);
        if (msg.id === undefined) return;
        const id = msg.id;
        if (msg.method === "initialize") {
          queueMicrotask(() => send({ id, result: { userAgent: "test" } }));
          return;
        }
        if (msg.method === "turn/interrupt") {
          interruptHandler?.();
          queueMicrotask(() => send({ id, result: {} }));
          return;
        }
        if (msg.method === "account/rateLimits/read") {
          queueMicrotask(() => send({ id, result: {} }));
          return;
        }
        void Promise.resolve(
          handler({
            method: msg.method ?? "",
            params: msg.params,
            send,
            requestApproval,
            onInterrupt: (cb) => {
              interruptHandler = cb;
            },
            respondError: (message) => ({ error: { code: -32000, message } }),
          }),
        ).then((out) => {
          if (
            out !== null &&
            typeof out === "object" &&
            "error" in (out as Record<string, unknown>)
          ) {
            send({ id, error: (out as { error: RpcMessage["error"] }).error });
          } else {
            send({ id, result: out ?? {} });
          }
        });
      },
      stdout,
      exited: exited.promise,
      kill: () => {
        if (killed) return;
        killed = true;
        try {
          controller.close();
        } catch {
          // 既に閉じている
        }
        exited.resolve({ code: 0, stderr: "" });
      },
    };
    return proc;
  };
  return {
    spawn,
    requests,
    nextThreadId: () => `codex-thread-${++threadCounter}`,
    nextTurnId: () => `codex-turn-${++turnCounter}`,
  };
};

type CopilotScriptHandler = (ctx: {
  sessionId: string;
  resumed: boolean;
  prompt: string;
  emit: (event: Record<string, unknown>) => void;
  requestPermission: (request: PermissionRequest) => Promise<unknown>;
  onAbort: (cb: () => void) => void;
}) => Promise<void>;

/** 複数ターンの Copilot SDK クライアントを台本駆動するテストハーネス。 */
const createCopilotHarness = (handler: CopilotScriptHandler) => {
  let sessionCounter = 0;
  const calls: { sessionId: string; resumed: boolean; prompt: string }[] = [];
  const createClient = (): CopilotConnection => {
    const makeSession = (
      sessionId: string,
      resumed: boolean,
      onPermission?: (
        request: PermissionRequest,
        invocation: { sessionId: string },
      ) => Promise<unknown>,
    ): CopilotSession => {
      const listeners = new Set<(event: Record<string, unknown>) => void>();
      let abortCb: (() => void) | undefined;
      const emit = (event: Record<string, unknown>) => {
        for (const l of listeners) l(event);
      };
      return {
        sessionId,
        permissionModeResult: { mode: "manual" },
        rpc: {},
        on: (listener: (event: Record<string, unknown>) => void) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        sendAndWait: async ({ prompt }: { prompt: string }) => {
          calls.push({ sessionId, resumed, prompt });
          await handler({
            sessionId,
            resumed,
            prompt,
            emit,
            requestPermission: async (req) =>
              onPermission?.(req, { sessionId }) ?? { kind: "approved" },
            onAbort: (cb) => {
              abortCb = cb;
            },
          });
          return undefined;
        },
        abort: async () => {
          abortCb?.();
        },
      } as unknown as CopilotSession;
    };
    return {
      start: async () => {},
      stop: async () => [],
      forceStop: async () => {},
      getAuthStatus: async () => ({ isAuthenticated: true }),
      listModels: async () => [],
      createSession: async (opts: CreateSessionOptions) =>
        makeSession(
          `copilot-session-${++sessionCounter}`,
          false,
          opts.permissions?.onRequest as never,
        ),
      resumeSession: async (id: string, opts: ResumeSessionOptions) =>
        makeSession(id, true, opts.permissions?.onRequest as never),
    };
  };
  return { createClient, calls };
};

describe("Codex でのサイドチャット実行記録・状態遷移・コンテキスト連携 (#1025)", () => {
  test("推奨アクションの承認待ち→完了・失敗→再実行・中断→再実行、除外トグル、分岐、writer conflict 再生成、不要な legacy recovery 抑止を確認する", async () => {
    const turnInputs: { threadId: string; text: string }[] = [];
    const forkCalls: {
      threadId: string;
      lastTurnId?: string;
      excludeTurns?: boolean;
    }[] = [];
    let writerConflictOnce = true;
    const approvalGate = Promise.withResolvers<void>();
    const interruptGate = Promise.withResolvers<void>();
    const readLegacyCodexTurns = mock(async () => []);

    const codex = createCodexHarness(
      async ({
        method,
        params,
        send,
        requestApproval,
        onInterrupt,
        respondError,
      }) => {
        if (method === "thread/start") {
          return { thread: { id: codex.nextThreadId() } };
        }
        if (method === "thread/fork") {
          forkCalls.push({
            threadId: params.threadId,
            lastTurnId: params.lastTurnId,
            excludeTurns: params.excludeTurns,
          });
          return { thread: { id: codex.nextThreadId() } };
        }
        if (method === "thread/resume") {
          if (
            writerConflictOnce &&
            params.threadId === conflictTargetThreadId
          ) {
            writerConflictOnce = false;
            return respondError(
              "thread already has an active writer from another process",
            );
          }
          return { thread: { id: params.threadId } };
        }
        if (method === "turn/start") {
          const text: string = params.input?.[0]?.text ?? "";
          const tail = text.split("\n").at(-1) ?? text;
          const threadId: string = params.threadId;
          turnInputs.push({ threadId, text });
          const turnId = codex.nextTurnId();
          queueMicrotask(async () => {
            send({
              method: "turn/started",
              params: { threadId, turn: { id: turnId } },
            });
            if (tail === "失敗させて") {
              send({
                method: "turn/completed",
                params: {
                  threadId,
                  turn: {
                    id: turnId,
                    status: "failed",
                    error: { message: "一時的な Codex エラー" },
                  },
                },
              });
              return;
            }
            if (tail === "承認して実行") {
              const decision = await requestApproval(
                "item/commandExecution/requestApproval",
                {
                  itemId: "cmd-1",
                  command: "touch /outside/file",
                  cwd: "/work",
                  reason: "ワークスペース外への書き込み",
                },
              );
              const reply =
                decision?.decision === "accept"
                  ? "承認後に完了: 合言葉サクラ11"
                  : "拒否されました";
              send({
                method: "item/agentMessage/delta",
                params: { threadId, itemId: "m-1", delta: reply },
              });
              send({
                method: "item/completed",
                params: {
                  threadId,
                  item: {
                    type: "agentMessage",
                    id: "m-1",
                    text: reply,
                    phase: "final_answer",
                  },
                },
              });
              send({
                method: "turn/completed",
                params: { threadId, turn: { id: turnId, status: "completed" } },
              });
              approvalGate.resolve();
              return;
            }
            if (tail === "中断待ち") {
              send({
                method: "item/agentMessage/delta",
                params: { threadId, itemId: "m-int", delta: "途中まで" },
              });
              onInterrupt(() => {
                interruptGate.resolve();
              });
              await interruptGate.promise;
              return;
            }
            const reply = `Codex応答: ${tail}`;
            send({
              method: "item/agentMessage/delta",
              params: { threadId, itemId: `m-${turnId}`, delta: reply },
            });
            send({
              method: "item/completed",
              params: {
                threadId,
                item: {
                  type: "agentMessage",
                  id: `m-${turnId}`,
                  text: reply,
                  phase: "final_answer",
                },
              },
            });
            send({
              method: "turn/completed",
              params: { threadId, turn: { id: turnId, status: "completed" } },
            });
          });
          return { turn: { id: turnId } };
        }
        return {};
      },
    );

    let conflictTargetThreadId = "";

    const ctx = createTestContext({
      agents: BOTH_READY,
      readLegacyCodexTurns,
      recommendChat: async () =>
        JSON.stringify({
          actions: [
            {
              title: "承認付き調査",
              prompt: "承認して実行",
              reason: "確認のため",
            },
            {
              title: "再実行テスト",
              prompt: "失敗させて",
              reason: "確認のため",
            },
          ],
        }),
      languageModel: (modelId, { agent, canUseTool, appendSystemPrompt }) => {
        if (agent !== "codex") throw new Error(`unexpected agent: ${agent}`);
        return createCodex({
          spawn: codex.spawn,
          canUseTool,
          ...(appendSystemPrompt === undefined ? {} : { appendSystemPrompt }),
        })(modelId);
      },
    });
    const client = createRouterClient(router, { context: ctx.context });

    const receipts = async (chatId: string) =>
      (await client.chats.get({ id: chatId })).messages.flatMap((m) => {
        const data = branchSummaryOf(m.parts);
        return data?.sideChat ? [{ id: m.id, data }] : [];
      });

    // 1. Codex 親チャット初回ターン + 推奨アクション生成
    const parent = await client.chats.create({
      agent: "codex",
      model: "gpt-test",
    });
    await drain(
      await client.chat.send({
        chatId: parent.id,
        message: userMessage("親の設計相談"),
      }),
    );
    const afterQ1 = await client.chats.get({ id: parent.id });
    const a1 = afterQ1.messages.at(-1)!;
    const a1Codex = (a1.metadata as ChatMessageMetadata).codex!;
    expect(a1Codex.threadId).toBe("codex-thread-1");
    expect(a1Codex.turnId).toBe("codex-turn-1");

    let actions: { id: string; title: string; prompt: string }[] = [];
    await waitFor(async () => {
      const r = await client.chats.recommendations({ id: parent.id });
      if (!r.generating && r.actions.length === 2) {
        actions = r.actions;
        return true;
      }
      return false;
    });
    const [approvalAction, retryAction] = actions;
    if (!approvalAction || !retryAction)
      throw new Error("推奨アクションがありません");

    // 2. 推奨アクション1: 実行中 → 承認待ち → 許可 → 完了
    const approvalSideId = crypto.randomUUID();
    await client.chat.branch({
      parentId: parent.id,
      messageId: a1.id,
      branchId: approvalSideId,
      message: userMessage("承認して実行"),
      selectBranch: false,
      sideDelivery: true,
      sideRecommendationActionId: approvalAction.id,
    });
    let approvalId: string | undefined;
    await waitFor(async () => {
      const pending = ctx.context.approvals.pendingFor(approvalSideId);
      if (pending[0]?.approvalId) {
        approvalId = pending[0].approvalId;
        return true;
      }
      return false;
    });
    expect(
      await client.chats.sideRecommendationRuns({
        id: parent.id,
        actionIds: [approvalAction.id],
      }),
    ).toEqual([
      {
        actionId: approvalAction.id,
        chatId: approvalSideId,
        status: "awaiting_approval",
      },
    ]);
    await client.approvals.respond({
      chatId: approvalSideId,
      approvalId: approvalId!,
      behavior: "allow",
    });
    await drain(await client.chat.reconnect({ chatId: approvalSideId }));
    await waitFor(async () => (await receipts(parent.id)).length === 2);
    expect(
      await client.chats.sideRecommendationRuns({
        id: parent.id,
        actionIds: [approvalAction.id],
      }),
    ).toEqual([
      {
        actionId: approvalAction.id,
        chatId: approvalSideId,
        status: "succeeded",
      },
    ]);

    // サイドチャット記録があっても chats.get で不要な legacy recovery が走らないこと
    await client.chats.get({ id: parent.id });
    expect(readLegacyCodexTurns).not.toHaveBeenCalled();

    // 3. 推奨アクション2: 失敗 → 再実行（中断）→ 再実行（完了）
    const failSideId = crypto.randomUUID();
    await client.chat.branch({
      parentId: parent.id,
      messageId: a1.id,
      branchId: failSideId,
      message: userMessage("失敗させて"),
      selectBranch: false,
      sideDelivery: true,
      sideRecommendationActionId: retryAction.id,
    });
    await drain(await client.chat.reconnect({ chatId: failSideId }));
    expect(
      await client.chats.sideRecommendationRuns({
        id: parent.id,
        actionIds: [retryAction.id],
      }),
    ).toEqual([
      { actionId: retryAction.id, chatId: failSideId, status: "failed" },
    ]);
    // 失敗ターンでは completed カードは作られない
    expect(
      (await receipts(parent.id)).filter(
        (r) =>
          r.data.sourceChatId === failSideId && r.data.sideChat === "completed",
      ),
    ).toEqual([]);

    const interruptSideId = crypto.randomUUID();
    await client.chat.branch({
      parentId: parent.id,
      messageId: a1.id,
      branchId: interruptSideId,
      message: userMessage("中断待ち"),
      selectBranch: false,
      sideDelivery: true,
      sideRecommendationActionId: retryAction.id,
      retryRecommendationFromChatId: failSideId,
    });
    await waitFor(
      async () =>
        (await client.chats.get({ id: interruptSideId })).chat.status ===
        "running",
    );
    await client.chat.stop({ chatId: interruptSideId });
    await drain(await client.chat.reconnect({ chatId: interruptSideId }));
    expect(
      await client.chats.sideRecommendationRuns({
        id: parent.id,
        actionIds: [retryAction.id],
      }),
    ).toEqual([
      {
        actionId: retryAction.id,
        chatId: interruptSideId,
        status: "interrupted",
      },
    ]);

    const retrySuccessId = crypto.randomUUID();
    await client.chat.branch({
      parentId: parent.id,
      messageId: a1.id,
      branchId: retrySuccessId,
      message: userMessage("合言葉モミジ22"),
      selectBranch: false,
      sideDelivery: true,
      sideRecommendationActionId: retryAction.id,
      retryRecommendationFromChatId: interruptSideId,
    });
    await drain(await client.chat.reconnect({ chatId: retrySuccessId }));
    await waitFor(async () =>
      (await receipts(parent.id)).some(
        (r) =>
          r.data.sourceChatId === retrySuccessId &&
          r.data.sideChat === "completed",
      ),
    );
    expect(
      await client.chats.sideRecommendationRuns({
        id: parent.id,
        actionIds: [retryAction.id],
      }),
    ).toEqual([
      { actionId: retryAction.id, chatId: retrySuccessId, status: "succeeded" },
    ]);

    // 4. 結果カード・開始カードの除外トグル → 次の親 Codex 送信に選択的に背景コンテキストが入る
    const parentReceipts = await receipts(parent.id);
    for (const r of parentReceipts.filter(
      (x) => x.data.sourceChatId !== approvalSideId,
    )) {
      await client.chats.setSideChatReceiptIncluded({
        id: parent.id,
        messageId: r.id,
        includeInContext: false,
      });
    }
    const approvalStart = parentReceipts.find(
      (r) =>
        r.data.sourceChatId === approvalSideId && r.data.sideChat === "started",
    )!;
    const approvalCompleted = parentReceipts.find(
      (r) =>
        r.data.sourceChatId === approvalSideId &&
        r.data.sideChat === "completed",
    )!;
    // 結果カードだけを選択する
    await client.chats.setSideChatReceiptIncluded({
      id: parent.id,
      messageId: approvalCompleted.id,
      includeInContext: true,
    });
    await client.chats.setSideChatReceiptIncluded({
      id: parent.id,
      messageId: approvalStart.id,
      includeInContext: false,
    });

    await drain(
      await client.chat.send({
        chatId: parent.id,
        message: userMessage("親の続きの質問"),
      }),
    );
    const parentTurn2Input = turnInputs.at(-1)!;
    expect(parentTurn2Input.threadId).toBe(a1Codex.threadId);
    expect(parentTurn2Input.text).toContain("承認後に完了: 合言葉サクラ11");
    expect(parentTurn2Input.text).not.toContain("開始記録です");
    expect(parentTurn2Input.text).not.toContain("合言葉モミジ22");
    const a2 = (await client.chats.get({ id: parent.id })).messages.at(-1)!;
    expect((a2.metadata as ChatMessageMetadata).sideContextReceiptKeys).toEqual(
      [sideReceiptKey(approvalCompleted.data)!],
    );

    // 5. Codex サイドチャットで writer conflict 発生後に再生成しても結果カードが親へ届く
    const sideRow = (
      await client.chats.get({ id: approvalSideId })
    ).messages.at(-1)!;
    conflictTargetThreadId = (sideRow.metadata as ChatMessageMetadata).codex!
      .threadId;
    await drain(
      await client.chat.send({
        chatId: approvalSideId,
        message: userMessage("競合後に再生成する質問"),
      }),
    );
    expect((await client.chats.get({ id: approvalSideId })).chat.status).toBe(
      "error",
    );
    await drain(await client.chat.regenerate({ chatId: approvalSideId }));
    await waitFor(async () =>
      (await receipts(parent.id)).some(
        (r) =>
          r.data.sourceChatId === approvalSideId &&
          r.data.sideChat === "completed" &&
          r.data.summary.includes("競合後に再生成する質問"),
      ),
    );

    // 6. A1（記録より前）と A2（記録より後）からの分岐で正しい lastTurnId が渡り、ネストは直近の親だけに届く
    const branchBeforeId = crypto.randomUUID();
    await client.chat.branch({
      parentId: parent.id,
      messageId: a1.id,
      branchId: branchBeforeId,
      message: userMessage("A1からの分岐"),
      selectBranch: false,
    });
    await drain(await client.chat.reconnect({ chatId: branchBeforeId }));
    expect(forkCalls.at(-1)).toEqual({
      threadId: a1Codex.threadId,
      lastTurnId: a1Codex.turnId,
      excludeTurns: true,
    });

    const nestedId = crypto.randomUUID();
    const approvalSideLast = (
      await client.chats.get({ id: approvalSideId })
    ).messages.at(-1)!;
    await client.chat.branch({
      parentId: approvalSideId,
      messageId: approvalSideLast.id,
      branchId: nestedId,
      message: userMessage("ネスト調査"),
      selectBranch: false,
      sideDelivery: true,
    });
    await drain(await client.chat.reconnect({ chatId: nestedId }));
    await waitFor(async () => (await receipts(approvalSideId)).length === 2);
    expect(
      (await receipts(parent.id)).filter(
        (r) => r.data.sourceChatId === nestedId,
      ),
    ).toEqual([]);
  });
});

describe("GitHub Copilot でのサイドチャット実行記録・状態遷移・コンテキスト連携 (#1025)", () => {
  test("Copilot 親のノート起点サイドチャットと除外トグル、クロスエージェント（Codex親→Copilotサイド）承認・中断・失敗、AI切替引き継ぎを確認する", async () => {
    const copilotInterruptGate = Promise.withResolvers<void>();
    const copilot = createCopilotHarness(
      async ({ prompt, emit, requestPermission, onAbort }) => {
        const tail = prompt.split("\n").at(-1) ?? prompt;
        if (tail === "Copilot失敗") {
          throw new Error("Copilot 一時エラー");
        }
        if (tail === "Copilot中断") {
          emit({
            type: "assistant.message_delta",
            data: { messageId: "cm-int", deltaContent: "途中" },
          });
          await new Promise<void>((resolve) => {
            onAbort(() => {
              copilotInterruptGate.resolve();
              resolve();
            });
          });
          return;
        }
        if (tail === "Copilot承認") {
          const decision = (await requestPermission({
            kind: "shell",
            fullCommandText: "echo ok",
            toolCallId: "copilot-shell-1",
            intention: "シェル実行テスト",
          } as PermissionRequest)) as {
            kind?: string;
            result?: { kind?: string };
          };
          const text =
            decision?.result?.kind === "approve-once"
              ? "Copilot承認完了: 合言葉ツル33"
              : "Copilot拒否";
          emit({
            type: "assistant.message",
            data: { messageId: "cm-app", content: text },
          });
          return;
        }
        emit({
          type: "assistant.message",
          data: {
            messageId: `cm-${crypto.randomUUID()}`,
            content: `Copilot応答: ${tail}`,
          },
        });
      },
    );

    const codex = createCodexHarness(async ({ method, params, send }) => {
      if (method === "thread/start")
        return { thread: { id: codex.nextThreadId() } };
      if (method === "thread/fork")
        return { thread: { id: codex.nextThreadId() } };
      if (method === "thread/resume")
        return { thread: { id: params.threadId } };
      if (method === "turn/start") {
        const turnId = codex.nextTurnId();
        const threadId: string = params.threadId;
        const text: string = params.input?.[0]?.text ?? "";
        const reply = `Codex応答: ${text.split("\n").at(-1) ?? text}`;
        queueMicrotask(() => {
          send({
            method: "turn/started",
            params: { threadId, turn: { id: turnId } },
          });
          send({
            method: "item/completed",
            params: {
              threadId,
              item: {
                type: "agentMessage",
                id: `m-${turnId}`,
                text: reply,
                phase: "final_answer",
              },
            },
          });
          send({
            method: "turn/completed",
            params: { threadId, turn: { id: turnId, status: "completed" } },
          });
        });
        return { turn: { id: turnId } };
      }
      return {};
    });

    const ctx = createTestContext({
      agents: BOTH_READY,
      recommendChat: async () =>
        JSON.stringify({
          actions: [
            { title: "Copilot承認確認", prompt: "Copilot承認", reason: "確認" },
          ],
        }),
      languageModel: (modelId, { agent, canUseTool, appendSystemPrompt }) => {
        if (agent === "copilot") {
          return new CopilotLanguageModel(modelId, {
            createClient: copilot.createClient,
            canUseTool,
            appendSystemPrompt,
          });
        }
        if (agent === "codex") {
          return createCodex({
            spawn: codex.spawn,
            canUseTool,
            ...(appendSystemPrompt === undefined ? {} : { appendSystemPrompt }),
          })(modelId);
        }
        throw new Error(`unexpected agent: ${agent}`);
      },
    });
    const client = createRouterClient(router, { context: ctx.context });
    const receipts = async (chatId: string) =>
      (await client.chats.get({ id: chatId })).messages.flatMap((m) => {
        const data = branchSummaryOf(m.parts);
        return data?.sideChat ? [{ id: m.id, data }] : [];
      });

    // 1. Copilot 親 + ノート起点 Copilot サイドチャット（ON/OFF 除外トグルとセッション再開）
    const task = await client.tasks.create({ name: "Copilot確認タスク" });
    const page = await client.wiki.create({
      taskId: task.id,
      title: "仕様ノート",
      body: "仕様本文",
      aliases: [],
    });
    const copilotParent = await client.chats.create({
      taskId: task.id,
      agent: "copilot",
      model: "copilot-test",
    });
    await drain(
      await client.chat.send({
        chatId: copilotParent.id,
        message: userMessage("Copilot親の初回質問"),
      }),
    );
    const noteOn = await client.wiki.ask({
      taskId: task.id,
      pageId: page.id,
      originChatId: copilotParent.id,
      agent: "copilot",
      model: "copilot-test",
      message: userMessage("含めるノート調査41"),
    });
    await drain(await client.chat.reconnect({ chatId: noteOn.chatId }));
    const noteOff = await client.wiki.ask({
      taskId: task.id,
      pageId: page.id,
      originChatId: copilotParent.id,
      agent: "copilot",
      model: "copilot-test",
      message: userMessage("除外するノート調査42"),
    });
    await drain(await client.chat.reconnect({ chatId: noteOff.chatId }));
    await waitFor(async () => (await receipts(copilotParent.id)).length === 4);

    const cpReceipts = await receipts(copilotParent.id);
    for (const r of cpReceipts) {
      await client.chats.setSideChatReceiptIncluded({
        id: copilotParent.id,
        messageId: r.id,
        includeInContext: r.data.sourceChatId === noteOn.chatId,
      });
    }
    await drain(
      await client.chat.send({
        chatId: copilotParent.id,
        message: userMessage("Copilot親の2ターン目"),
      }),
    );
    const parentResumedCall = copilot.calls.at(-1)!;
    expect(parentResumedCall.resumed).toBe(true);
    expect(parentResumedCall.prompt).toContain(
      "Copilot応答: 含めるノート調査41",
    );
    expect(parentResumedCall.prompt).not.toContain("除外するノート調査42");
    const cpA2 = (await client.chats.get({ id: copilotParent.id })).messages.at(
      -1,
    )!;
    expect(
      (cpA2.metadata as ChatMessageMetadata).sideContextReceiptKeys,
    ).toEqual(
      cpReceipts
        .filter((x) => x.data.sourceChatId === noteOn.chatId)
        .map((x) => sideReceiptKey(x.data)!),
    );

    // 2. Codex 親 → Copilot サイドチャットでの承認待ち・完了・失敗・中断
    const codexParent = await client.chats.create({
      agent: "codex",
      model: "gpt-test",
    });
    await drain(
      await client.chat.send({
        chatId: codexParent.id,
        message: userMessage("親の設計"),
      }),
    );
    const codexA1 = (
      await client.chats.get({ id: codexParent.id })
    ).messages.at(-1)!;
    let recId = "";
    await waitFor(async () => {
      const r = await client.chats.recommendations({ id: codexParent.id });
      if (!r.generating && r.actions[0]) {
        recId = r.actions[0].id;
        return true;
      }
      return false;
    });

    const cpSideFail = crypto.randomUUID();
    await client.chat.branch({
      parentId: codexParent.id,
      messageId: codexA1.id,
      branchId: cpSideFail,
      agent: "copilot",
      model: "copilot-test",
      message: userMessage("Copilot失敗"),
      selectBranch: false,
      sideDelivery: true,
      sideRecommendationActionId: recId,
    });
    await drain(await client.chat.reconnect({ chatId: cpSideFail }));
    expect(
      await client.chats.sideRecommendationRuns({
        id: codexParent.id,
        actionIds: [recId],
      }),
    ).toEqual([{ actionId: recId, chatId: cpSideFail, status: "failed" }]);

    const cpSideInterrupt = crypto.randomUUID();
    await client.chat.branch({
      parentId: codexParent.id,
      messageId: codexA1.id,
      branchId: cpSideInterrupt,
      agent: "copilot",
      model: "copilot-test",
      message: userMessage("Copilot中断"),
      selectBranch: false,
      sideDelivery: true,
      sideRecommendationActionId: recId,
      retryRecommendationFromChatId: cpSideFail,
    });
    await waitFor(
      async () =>
        (await client.chats.get({ id: cpSideInterrupt })).chat.status ===
        "running",
    );
    await client.chat.stop({ chatId: cpSideInterrupt });
    await drain(await client.chat.reconnect({ chatId: cpSideInterrupt }));
    expect(
      await client.chats.sideRecommendationRuns({
        id: codexParent.id,
        actionIds: [recId],
      }),
    ).toEqual([
      { actionId: recId, chatId: cpSideInterrupt, status: "interrupted" },
    ]);

    const cpSideApprove = crypto.randomUUID();
    await client.chat.branch({
      parentId: codexParent.id,
      messageId: codexA1.id,
      branchId: cpSideApprove,
      agent: "copilot",
      model: "copilot-test",
      message: userMessage("Copilot承認"),
      selectBranch: false,
      sideDelivery: true,
      sideRecommendationActionId: recId,
      retryRecommendationFromChatId: cpSideInterrupt,
    });
    let cpApprovalId: string | undefined;
    await waitFor(async () => {
      const pending = ctx.context.approvals.pendingFor(cpSideApprove);
      if (pending[0]?.approvalId) {
        cpApprovalId = pending[0].approvalId;
        return true;
      }
      return false;
    });
    expect(
      await client.chats.sideRecommendationRuns({
        id: codexParent.id,
        actionIds: [recId],
      }),
    ).toEqual([
      { actionId: recId, chatId: cpSideApprove, status: "awaiting_approval" },
    ]);
    await client.approvals.respond({
      chatId: cpSideApprove,
      approvalId: cpApprovalId!,
      behavior: "allow",
    });
    await drain(await client.chat.reconnect({ chatId: cpSideApprove }));
    await waitFor(async () =>
      (await receipts(codexParent.id)).some(
        (r) =>
          r.data.sourceChatId === cpSideApprove &&
          r.data.sideChat === "completed",
      ),
    );
    expect(
      await client.chats.sideRecommendationRuns({
        id: codexParent.id,
        actionIds: [recId],
      }),
    ).toEqual([
      { actionId: recId, chatId: cpSideApprove, status: "succeeded" },
    ]);

    // 3. 親を Codex → Copilot に切り替えたとき、ON の記録だけが handoffHistory で引き継がれる
    const allCodexReceipts = await receipts(codexParent.id);
    for (const r of allCodexReceipts) {
      await client.chats.setSideChatReceiptIncluded({
        id: codexParent.id,
        messageId: r.id,
        includeInContext: r.data.sourceChatId === cpSideApprove,
      });
    }
    await client.chats.setAgent({
      id: codexParent.id,
      agent: "copilot",
      model: "copilot-test",
      effort: null,
    });
    await drain(
      await client.chat.send({
        chatId: codexParent.id,
        message: userMessage("切替後の確認"),
      }),
    );
    const handoffCall = copilot.calls.at(-1)!;
    expect(handoffCall.resumed).toBe(false);
    expect(handoffCall.prompt).toContain("Copilot承認完了: 合言葉ツル33");
    expect(handoffCall.prompt).not.toContain("Copilot失敗");
    expect(handoffCall.prompt).not.toContain("Copilot中断");
    const switchedAnswer = (
      await client.chats.get({ id: codexParent.id })
    ).messages.at(-1)!;
    expect(
      (switchedAnswer.metadata as ChatMessageMetadata).sideContextReceiptKeys,
    ).toEqual(
      allCodexReceipts
        .filter((x) => x.data.sourceChatId === cpSideApprove)
        .map((x) => sideReceiptKey(x.data)!),
    );
  });
});
