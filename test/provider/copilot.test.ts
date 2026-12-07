import { describe, expect, mock, test } from "bun:test";
import type {
  CopilotSession,
  CreateSessionOptions,
  Model,
  PermissionRequest,
  ResumeSessionOptions,
} from "@microsoft/copilot-sdk";
import { probeCopilot } from "../../src/agents/status.ts";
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
    rpc: options?.connectors ? { connectors: options.connectors } : {},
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
