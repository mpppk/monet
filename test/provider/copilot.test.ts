import { describe, expect, mock, test } from "bun:test";
import type {
  CopilotSession,
  CreateSessionOptions,
  Model,
  PermissionRequest,
  ResumeSessionOptions,
} from "@microsoft/copilot-sdk";
import { probeCopilot } from "../../src/agents/status.ts";
import { createCopilotEvaluationModel } from "../../src/chat/evaluation-replay.ts";
import type { CopilotConnection } from "../../src/provider/copilot/client.ts";
import { CopilotLanguageModel } from "../../src/provider/copilot/copilot-language-model.ts";
import { PROVIDER_NAME } from "../../src/provider/index.ts";

const client = (overrides: Partial<CopilotConnection>): CopilotConnection => ({
  start: mock(async () => {}),
  stop: mock(async () => []),
  forceStop: mock(async () => {}),
  getAuthStatus: mock(async () => ({ isAuthenticated: false })),
  listModels: mock(async () => []),
  createSession: mock(async () => {
    throw new Error("unexpected createSession");
  }),
  resumeSession: mock(async () => {
    throw new Error("unexpected resumeSession");
  }),
  ...overrides,
});

const model = {
  id: "copilot-test",
  name: "Copilot Test",
  capabilities: {
    supports: { reasoningEffort: true },
    limits: {},
  },
  supportedReasoningEfforts: ["high", "low", "unknown"],
} satisfies Model;

describe("Copilot CLI の起動とモデル一覧", () => {
  test("CLI が無いときは起動せず、インストール手順を出す", async () => {
    const createClient = mock(() => client({}));
    const result = await probeCopilot({ which: () => null, createClient });
    expect(result).toMatchObject({
      state: "unavailable",
      reason: expect.stringContaining("見つかりません"),
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  test("未ログインならモデル一覧を取得せず、接続を閉じる", async () => {
    const connection = client({});
    const result = await probeCopilot({
      which: () => "/test/copilot",
      createClient: () => connection,
    });
    expect(result).toMatchObject({
      state: "unavailable",
      reason: expect.stringContaining("ログインしていません"),
    });
    expect(connection.listModels).not.toHaveBeenCalled();
    expect(connection.stop).toHaveBeenCalledTimes(1);
  });

  test("利用できないモデルを除外し、対応する推論設定を返す", async () => {
    const connection = client({
      getAuthStatus: mock(async () => ({ isAuthenticated: true })),
      listModels: mock(async () => [
        model,
        { ...model, id: "disabled", policy: { state: "disabled" as const } },
      ]),
    });
    const result = await probeCopilot({
      which: () => "/test/copilot",
      createClient: () => connection,
    });
    expect(result).toEqual({
      state: "ready",
      models: [
        {
          value: "copilot-test",
          displayName: "Copilot Test",
          description: "",
          supportsEffort: true,
          supportedEffortLevels: ["low", "high"],
        },
      ],
    });
    expect(connection.stop).toHaveBeenCalledTimes(1);
  });
});

type FakeConnectorsRpc = {
  getCapabilities: ReturnType<typeof mock>;
  getAccount: ReturnType<typeof mock>;
  reconcile: ReturnType<typeof mock>;
};

const fakeSession = (options?: {
  sessionId?: string;
  connectors?: FakeConnectorsRpc | undefined;
  compact?: () => Promise<unknown>;
  onSend?: (
    emit: (event: Record<string, unknown>) => void,
  ) => Promise<void> | void;
}): CopilotSession => {
  const listeners = new Set<(event: Record<string, unknown>) => void>();
  const emit = (event: Record<string, unknown>) => {
    for (const listener of listeners) listener(event);
  };
  return {
    sessionId: options?.sessionId ?? "copilot-session-1",
    permissionModeResult: { mode: "manual" },
    rpc: {
      connectors: options?.connectors,
      history: { compact: options?.compact },
    },
    on: (listener: (event: Record<string, unknown>) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    sendAndWait: async () => {
      if (options?.onSend) {
        await options.onSend(emit);
      } else {
        emit({
          type: "assistant.message",
          data: { messageId: "msg-1", content: "ok" },
        });
      }
      return undefined;
    },
    abort: async () => {},
  } as unknown as CopilotSession;
};

test("評価では新規セッションに専用ツールだけを登録して外部ツールを拒否する", async () => {
  const connectors = {
    getCapabilities: mock(async () => ({})),
    getAccount: mock(async () => ({})),
    reconcile: mock(async () => ({})),
  };
  const deleteSession = mock(async (_id: string) => {});
  const connection = client({
    deleteSession,
    createSession: mock(async (config: CreateSessionOptions) => {
      expect(config.model).toBe("copilot-test");
      expect(config.enableConfigDiscovery).toBe(false);
      expect(config.experiments?.flags?.MANAGED_MCP_SERVERS).toBe(false);
      expect(config.hooks?.enableRepositoryHooks).toBe(false);
      expect(config.mcp?.servers).toBeUndefined();
      expect(config.tools?.availableTools).toEqual([
        "custom:WebSearch",
        "custom:evaluation_read_file",
        "custom:evaluation_list_directory",
      ]);
      const tool = config.tools?.definitions?.find(
        ({ name }) => name === "WebSearch",
      );
      expect(tool?.skipPermission).toBe(true);
      expect(tool?.overridesBuiltInTool).toBe(true);
      expect(tool?.parameters).toMatchObject({
        type: "object",
        properties: { query: { type: "string" } },
      });
      return fakeSession({
        connectors,
        onSend: async (emit) => {
          const invocation = { sessionId: "copilot-session-1" };
          const rejected = await config.hooks?.handlers?.onPreToolUse?.(
            {
              ...invocation,
              timestamp: new Date(),
              workingDirectory: process.cwd(),
              toolName: "mcp__slack__post",
              toolArgs: {},
            },
            invocation,
          );
          expect(rejected).toMatchObject({ permissionDecision: "deny" });
          const runTool = (input: unknown) =>
            tool?.handler?.(input, {
              ...invocation,
              toolCallId: "call",
              toolName: tool.name,
              arguments: input,
            });
          expect(await runTool({ query: "会社B" })).toMatchObject({
            resultType: "failure",
          });
          expect(await runTool({ query: "会社A" })).toMatchObject({
            resultType: "success",
            textResultForLlm: '"人物A"',
          });
          emit({
            type: "assistant.message",
            data: { messageId: "msg-1", content: "担当は人物Aです。" },
          });
        },
      });
    }),
  });
  const calls: import("../../src/chat/evaluation-replay.ts").EvaluationCall[] =
    [];
  const model = createCopilotEvaluationModel(
    process.cwd(),
    {
      question: { role: "user", text: "担当を教えて", tools: [] },
      history: [],
      originalAnswer: [
        {
          role: "assistant",
          text: "",
          tools: [
            {
              toolName: "WebSearch",
              input: { query: "会社A" },
              output: "人物A",
            },
          ],
        },
      ],
      context: {
        environment: "",
        agent: "copilot",
        model: "copilot-test",
        task: "",
        references: [],
        tools: ["WebSearch"],
        cwd: process.cwd(),
        gitCommit: null,
      },
    },
    () => connection,
    calls,
  );
  const result = await model.doGenerate({
    prompt: [
      { role: "user", content: [{ type: "text", text: "担当を教えて" }] },
    ],
    providerOptions: { [PROVIDER_NAME]: { sessionId: "original-session" } },
  });
  expect(result.content).toContainEqual({
    type: "text",
    text: "担当は人物Aです。",
  });
  expect(connection.resumeSession).not.toHaveBeenCalled();
  expect(connectors.getCapabilities).not.toHaveBeenCalled();
  expect(deleteSession).toHaveBeenCalledWith("copilot-session-1");
});

test("キャッシュの期限とトークン数は最後の親エージェントの呼び出しから取る", async () => {
  const timestamp = "2026-12-10T12:34:56.000Z";
  const expires = "2026-12-10T12:45:00.000Z";
  const connection = client({
    createSession: async () =>
      fakeSession({
        onSend: (emit) => {
          emit({
            type: "assistant.usage",
            timestamp,
            data: { inputTokens: 5 },
          });
          emit({
            type: "assistant.usage",
            timestamp,
            data: {
              model: "gpt-5",
              inputTokens: 20,
              cacheReadTokens: 6,
              cacheWriteTokens: 10,
              cacheExpiresAt: expires,
            },
          });
          emit({
            type: "assistant.usage",
            timestamp,
            agentId: "sub",
            data: { cacheExpiresAt: "2099-01-01T00:00:00Z" },
          });
          emit({
            type: "assistant.message",
            data: { messageId: "msg-1", content: "回答" },
          });
        },
      }),
  });
  const model = new CopilotLanguageModel("default", {
    createClient: () => connection,
  });
  const result = await model.doGenerate({
    prompt: [{ role: "user", content: [{ type: "text", text: "質問" }] }],
  });
  expect(result.usage.inputTokens.total).toBe(25);
  expect(result.providerMetadata?.copilot?.promptCache).toEqual({
    source: "copilot",
    observedAt: Date.parse(timestamp),
    expiresAt: Date.parse(expires),
    model: "gpt-5",
    cacheReadTokens: 6,
    cacheWriteTokens: 10,
    uncachedInputTokens: 4,
  });
});

test("Copilot の自動コンパクションはセッションのコピーだけに実行する", async () => {
  const compact = mock(async () => ({
    success: true,
    tokensRemoved: 100,
    contextWindow: { currentTokens: 20 },
  }));
  const send = mock(() => {});
  const fork = mock(async () => ({ sessionId: "compacted" }));
  const resumeSession = mock(async () =>
    fakeSession({
      sessionId: "compacted",
      compact,
      onSend: send,
    }),
  );
  const connection = client({
    rpc: { sessions: { fork } } as unknown as NonNullable<
      CopilotConnection["rpc"]
    >,
    resumeSession,
  });
  const model = new CopilotLanguageModel("default", {
    createClient: () => connection,
  });
  const { stream } = await model.doStream({
    includeRawChunks: true,
    prompt: [{ role: "user", content: [{ type: "text", text: "/compact" }] }],
    providerOptions: {
      [PROVIDER_NAME]: { sessionId: "original", compactAutomatically: true },
    },
  });
  const parts = await Array.fromAsync(stream);
  expect(fork).toHaveBeenCalledWith({ sessionId: "original" });
  expect(resumeSession).toHaveBeenCalledWith("compacted", expect.anything());
  expect(compact).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  expect(parts).toContainEqual({
    type: "raw",
    rawValue: {
      type: "system",
      subtype: "compact_boundary",
      session_id: "compacted",
      compact_metadata: { pre_tokens: 120, post_tokens: 20 },
    },
  });
});

describe("CopilotLanguageModel の設定検出と Connectors 同期", () => {
  test("createSession でローカル設定検出・永続 OAuth・Connectors を有効にし、reconcile を呼ぶ", async () => {
    let capturedConfig: CreateSessionOptions | undefined;
    const connectors: FakeConnectorsRpc = {
      getCapabilities: mock(async () => ({ availability: "enabled" })),
      getAccount: mock(async () => ({ accountId: "acc-1" })),
      reconcile: mock(async () => ({})),
    };
    const connection = client({
      createSession: mock(async (config: CreateSessionOptions) => {
        capturedConfig = config;
        return fakeSession({ connectors });
      }),
    });

    const languageModel = new CopilotLanguageModel("gpt-5", {
      createClient: () => connection,
      mcpServers: {
        monet: {
          command: "monet",
          args: ["mcp"],
          env: { MONET_DB: "test.db" },
        },
      },
    });
    const result = await languageModel.doGenerate({
      prompt: [
        { role: "user", content: [{ type: "text", text: "こんにちは" }] },
      ],
    });

    expect(result.content).toEqual([{ type: "text", text: "ok" }]);
    expect(capturedConfig?.enableConfigDiscovery).toBe(true);
    expect(capturedConfig?.experiments).toEqual({
      flags: { MANAGED_MCP_SERVERS: true },
    });
    expect(capturedConfig?.mcp).toEqual({
      oauthTokenStorage: "persistent",
      servers: {
        monet: {
          type: "stdio",
          command: "monet",
          args: ["mcp"],
          env: { MONET_DB: "test.db" },
        },
      },
    });
    expect(connectors.getCapabilities).toHaveBeenCalledTimes(1);
    expect(connectors.getAccount).toHaveBeenCalledTimes(1);
    expect(connectors.reconcile).toHaveBeenCalledWith({ accountId: "acc-1" });
  });

  test("resumeSession でも設定検出・永続 OAuth・Connectors を反映する", async () => {
    let capturedResumeConfig: ResumeSessionOptions | undefined;
    const connectors: FakeConnectorsRpc = {
      getCapabilities: mock(async () => ({ availability: "enabled" })),
      getAccount: mock(async () => ({ accountId: "acc-2" })),
      reconcile: mock(async () => ({})),
    };
    const connection = client({
      resumeSession: mock(
        async (_sessionId: string, config: ResumeSessionOptions) => {
          capturedResumeConfig = config;
          return fakeSession({ sessionId: "existing-session", connectors });
        },
      ),
    });

    const languageModel = new CopilotLanguageModel("default", {
      createClient: () => connection,
    });
    const result = await languageModel.doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "続き" }] }],
      providerOptions: {
        [PROVIDER_NAME]: { sessionId: "existing-session" },
      },
    });

    expect(result.content).toEqual([{ type: "text", text: "ok" }]);
    expect(capturedResumeConfig?.enableConfigDiscovery).toBe(true);
    expect(capturedResumeConfig?.experiments).toEqual({
      flags: { MANAGED_MCP_SERVERS: true },
    });
    expect(capturedResumeConfig?.mcp).toEqual({
      oauthTokenStorage: "persistent",
    });
    expect(connectors.reconcile).toHaveBeenCalledWith({ accountId: "acc-2" });
  });

  test("Connectors が無効または reconcile が失敗しても会話は継続できる", async () => {
    const disabledConnectors: FakeConnectorsRpc = {
      getCapabilities: mock(async () => ({ availability: "disabled" })),
      getAccount: mock(async () => ({ accountId: "acc-1" })),
      reconcile: mock(async () => ({})),
    };
    const disabledClient = client({
      createSession: mock(async () =>
        fakeSession({ connectors: disabledConnectors }),
      ),
    });
    const disabledResult = await new CopilotLanguageModel("default", {
      createClient: () => disabledClient,
    }).doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    });
    expect(disabledResult.content).toEqual([{ type: "text", text: "ok" }]);
    expect(disabledConnectors.getAccount).not.toHaveBeenCalled();
    expect(disabledConnectors.reconcile).not.toHaveBeenCalled();

    const failingConnectors: FakeConnectorsRpc = {
      getCapabilities: mock(async () => ({ availability: "enabled" })),
      getAccount: mock(async () => ({ accountId: "acc-1" })),
      reconcile: mock(async () => {
        throw new Error("network error");
      }),
    };
    const failingClient = client({
      createSession: mock(async () =>
        fakeSession({ connectors: failingConnectors }),
      ),
    });
    const failingResult = await new CopilotLanguageModel("default", {
      createClient: () => failingClient,
    }).doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    });
    expect(failingResult.content).toEqual([{ type: "text", text: "ok" }]);
  });

  test("MCP ツールの承認要求ではサーバ表示名とツール名・引数を渡す", async () => {
    let capturedToolName: string | undefined;
    let capturedInput: Record<string, unknown> | undefined;
    const connection = client({
      createSession: mock(async (config: CreateSessionOptions) => {
        const handler = config.permissions?.onRequest;
        return fakeSession({
          onSend: async (emit) => {
            await handler?.(
              {
                kind: "mcp",
                serverName: "github-copilot-connector-slack",
                serverDisplayName: "Slack",
                toolName: "slack_search",
                toolTitle: "Search Slack",
                readOnly: true,
                args: { query: "monet" },
              } as PermissionRequest,
              { sessionId: "copilot-session-1" },
            );
            emit({
              type: "assistant.message",
              data: { messageId: "msg-1", content: "done" },
            });
          },
        });
      }),
    });

    const languageModel = new CopilotLanguageModel("default", {
      createClient: () => connection,
      canUseTool: async (name, input) => {
        capturedToolName = name;
        capturedInput = input;
        return { behavior: "allow", updatedInput: input };
      },
    });
    const result = await languageModel.doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "検索" }] }],
    });

    expect(result.content).toEqual([{ type: "text", text: "done" }]);
    expect(capturedToolName).toBe("Slack: Search Slack");
    expect(capturedInput).toEqual({ query: "monet" });
  });
});
