import { describe, expect, test } from "bun:test";
import type {
  McpServerStatus,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { streamText } from "ai";
import {
  ClaudeAiConnectorTracker,
  createClaudeCode,
  PROVIDER_NAME,
} from "../../src/provider/index.ts";
import type { QueryFunction } from "../../src/provider/types.ts";
import { loadFixture } from "./fake-query.ts";

const makeServer = (
  name: string,
  status: McpServerStatus["status"],
  extra: Partial<McpServerStatus> = {},
): McpServerStatus => ({
  name,
  status,
  scope: "claudeai",
  source: "claudeai",
  config: { type: "claudeai-proxy", url: "https://claude.ai/proxy", id: name },
  ...extra,
});

/**
 * 実際の Agent SDK と同様に、
 * - 発話（prompt AsyncIterable）が届く前でも initializationResult() / mcpServerStatus() / reconnectMcpServer() に応答し、
 * - 発話が届いた瞬間の MCP サーバ状態を記録してから fixture を流すモック query()。
 */
const createMcpMockQuery = async (handlers: {
  sessionId?: string;
  onStatus: (turn: number, callIndex: number) => McpServerStatus[];
  onReconnect?: (turn: number, serverName: string) => void;
  initDelayMs?: number;
}) => {
  const baseLines = (await loadFixture("text-partial")) as SDKMessage[];
  const sessionId = handlers.sessionId ?? "sess-mcp-1";
  let turn = 0;
  const events: string[] = [];
  const serversAtPromptDelivery: McpServerStatus[][] = [];
  const statusCallsPerTurn: number[] = [];
  const reconnectCalls: { turn: number; serverName: string }[] = [];

  const query: QueryFunction = ({ prompt }) => {
    const currentTurn = ++turn;
    let statusCallIndex = 0;
    let currentServers: McpServerStatus[] = [];
    let drained: Promise<void> = Promise.resolve();

    const generator = (async function* () {
      if (typeof prompt !== "string") {
        const iterator = prompt[Symbol.asyncIterator]();
        const first = await iterator.next();
        if (first.done !== true) {
          const content = (first.value as SDKUserMessage).message.content;
          events.push(`turn${currentTurn}:prompt:${String(content)}`);
          serversAtPromptDelivery.push(currentServers);
        }
        drained = (async () => {
          while (!(await iterator.next()).done) {
            // 次の発話は来ない
          }
        })();
      } else {
        events.push(`turn${currentTurn}:prompt-string:${prompt}`);
        serversAtPromptDelivery.push(currentServers);
      }

      for (const line of baseLines) {
        await Promise.resolve();
        if (line.type === "system" && line.subtype === "init") {
          yield {
            ...line,
            session_id: sessionId,
            mcp_servers: currentServers.map((s) => ({
              name: s.name,
              status: s.status,
              source: s.source,
            })),
          } as SDKMessage;
        } else {
          yield { ...line, session_id: sessionId } as SDKMessage;
        }
      }
      await drained;
    })();

    return Object.assign(generator, {
      initializationResult: async () => {
        if ((handlers.initDelayMs ?? 0) > 0) {
          await new Promise((r) => setTimeout(r, handlers.initDelayMs));
        }
        events.push(`turn${currentTurn}:init-done`);
        return {
          commands: [],
          agents: [],
          output_style: "default",
          available_output_styles: [],
          models: [],
          account: {},
        };
      },
      mcpServerStatus: async () => {
        const idx = ++statusCallIndex;
        statusCallsPerTurn[currentTurn - 1] = idx;
        currentServers = handlers.onStatus(currentTurn, idx);
        events.push(
          `turn${currentTurn}:status#${idx}:${currentServers.map((s) => `${s.name}=${s.status}`).join(",")}`,
        );
        return currentServers;
      },
      reconnectMcpServer: async (serverName: string) => {
        reconnectCalls.push({ turn: currentTurn, serverName });
        events.push(`turn${currentTurn}:reconnect:${serverName}`);
        handlers.onReconnect?.(currentTurn, serverName);
      },
    }) as unknown as ReturnType<QueryFunction>;
  };

  return {
    query,
    events,
    serversAtPromptDelivery,
    statusCallsPerTurn,
    reconnectCalls,
  };
};

describe("claude.ai コネクタの接続待機（#414）", () => {
  test("pending の claude.ai コネクタが connected になってからユーザー発話を渡す", async () => {
    const tracker = new ClaudeAiConnectorTracker();
    const mock = await createMcpMockQuery({
      onStatus: (_turn, call) => {
        if (call <= 2) {
          return [
            makeServer("claude.ai Slack", "pending"),
            makeServer("claude.ai Google Drive", "pending"),
          ];
        }
        return [
          makeServer("claude.ai Slack", "connected"),
          makeServer("claude.ai Google Drive", "connected"),
        ];
      },
    });

    const model = createClaudeCode({
      cwd: "/work",
      query: mock.query,
      waitForMcpReady: {
        pollIntervalMs: 5,
        timeoutMs: 500,
        missingGraceMs: 200,
      },
      connectorTracker: tracker,
    })("haiku");

    await streamText({ model, prompt: "Slack に返信して" }).consumeStream();

    // 発話が届いた時点で Slack / Google Drive がすでに connected である
    expect(mock.serversAtPromptDelivery[0]).toEqual([
      expect.objectContaining({ name: "claude.ai Slack", status: "connected" }),
      expect.objectContaining({
        name: "claude.ai Google Drive",
        status: "connected",
      }),
    ]);
    expect(mock.events.indexOf("turn1:init-done")).toBeLessThan(
      mock.events.indexOf("turn1:prompt:Slack に返信して"),
    );
    expect(tracker.expected("sess-mcp-1")).toEqual([
      "claude.ai Slack",
      "claude.ai Google Drive",
    ]);
  });

  test("2 ターン目（resume）で claude.ai コネクタ一覧の非同期取得が遅れていても、前ターンで繋がっていたコネクタが戻るまで待つ", async () => {
    const tracker = new ClaudeAiConnectorTracker();
    const mock = await createMcpMockQuery({
      onStatus: (turn, call) => {
        if (turn === 1) {
          return [
            makeServer("claude.ai Slack", "connected"),
            makeServer("claude.ai Gmail", "connected"),
          ];
        }
        // 2 ターン目: 1 回目は未読み込み、2 回目は pending、3 回目で connected になる
        if (call === 1) {
          return [{ name: "monet-wiki", status: "connected", source: "sdk" }];
        }
        if (call === 2) {
          return [
            { name: "monet-wiki", status: "connected", source: "sdk" },
            makeServer("claude.ai Slack", "pending"),
            makeServer("claude.ai Gmail", "pending"),
          ];
        }
        return [
          { name: "monet-wiki", status: "connected", source: "sdk" },
          makeServer("claude.ai Slack", "connected"),
          makeServer("claude.ai Gmail", "connected"),
        ];
      },
    });

    const model = createClaudeCode({
      cwd: "/work",
      query: mock.query,
      waitForMcpReady: {
        pollIntervalMs: 5,
        timeoutMs: 500,
        missingGraceMs: 300,
      },
      connectorTracker: tracker,
    })("haiku");

    // 1 ターン目
    await streamText({ model, prompt: "最初の質問" }).consumeStream();
    // 2 ターン目（resume）
    await streamText({
      model,
      prompt: "Slack に送って",
      providerOptions: {
        [PROVIDER_NAME]: { sessionId: "sess-mcp-1" },
      },
    }).consumeStream();

    expect(mock.serversAtPromptDelivery[1]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "claude.ai Slack",
          status: "connected",
        }),
        expect.objectContaining({
          name: "claude.ai Gmail",
          status: "connected",
        }),
      ]),
    );
  });

  test("前ターンで繋がっていた claude.ai コネクタが一時的に failed なら 1 回だけ再接続を試してから発話を渡す", async () => {
    const tracker = new ClaudeAiConnectorTracker();
    let reconnectedSlack = false;
    const mock = await createMcpMockQuery({
      onReconnect: (_turn, name) => {
        if (name === "claude.ai Slack") reconnectedSlack = true;
      },
      onStatus: (turn) => {
        if (turn === 1) {
          return [makeServer("claude.ai Slack", "connected")];
        }
        return [
          makeServer(
            "claude.ai Slack",
            reconnectedSlack ? "connected" : "failed",
          ),
        ];
      },
    });

    const model = createClaudeCode({
      cwd: "/work",
      query: mock.query,
      waitForMcpReady: {
        pollIntervalMs: 5,
        timeoutMs: 500,
        missingGraceMs: 200,
      },
      connectorTracker: tracker,
    })("haiku");

    await streamText({ model, prompt: "1 ターン目" }).consumeStream();
    await streamText({
      model,
      prompt: "2 ターン目",
      providerOptions: { [PROVIDER_NAME]: { sessionId: "sess-mcp-1" } },
    }).consumeStream();

    expect(mock.reconnectCalls).toEqual([
      { turn: 2, serverName: "claude.ai Slack" },
    ]);
    expect(mock.serversAtPromptDelivery[1]).toEqual([
      expect.objectContaining({ name: "claude.ai Slack", status: "connected" }),
    ]);
  });

  test("needs-auth / disabled のコネクタでは再接続や待機を行わずすぐ進み、timeout 上限でも回答を止めない", async () => {
    const tracker = new ClaudeAiConnectorTracker();
    const mock = await createMcpMockQuery({
      onStatus: (turn) => {
        if (turn === 1) {
          return [
            makeServer("claude.ai Asana", "needs-auth"),
            makeServer("claude.ai Docs", "disabled"),
          ];
        }
        // ずっと pending のまま（timeout で抜ける）
        return [makeServer("claude.ai Slack", "pending")];
      },
    });

    const model = createClaudeCode({
      cwd: "/work",
      query: mock.query,
      waitForMcpReady: { pollIntervalMs: 5, timeoutMs: 40, missingGraceMs: 30 },
      connectorTracker: tracker,
    })("haiku");

    const r1 = streamText({ model, prompt: "確認 1" });
    await r1.consumeStream();
    expect(await r1.text).not.toBe("");
    // 1 ターン目はポーリングせず 1 回（+ 完了時スナップショット 1 回）で終わる
    expect(mock.statusCallsPerTurn[0]).toBe(2);
    expect(mock.reconnectCalls).toEqual([]);

    const r2 = streamText({ model, prompt: "確認 2" });
    await r2.consumeStream();
    expect(await r2.text).not.toBe("");
  });

  test("tools: [] の軽い呼び出しでは待機をスキップし、/goal スラッシュコマンドでは待機を行う", async () => {
    const tracker = new ClaudeAiConnectorTracker();
    const mock = await createMcpMockQuery({
      onStatus: (_turn, call) => [
        makeServer("claude.ai Slack", call === 1 ? "pending" : "connected"),
      ],
    });

    const lightModel = createClaudeCode({
      cwd: "/work",
      tools: [],
      query: mock.query,
      waitForMcpReady: { pollIntervalMs: 5, timeoutMs: 200 },
      connectorTracker: tracker,
    })("haiku");
    await streamText({
      model: lightModel,
      prompt: "タイトル生成",
    }).consumeStream();
    expect(mock.statusCallsPerTurn[0]).toBeUndefined();

    const chatModel = createClaudeCode({
      cwd: "/work",
      query: mock.query,
      waitForMcpReady: { pollIntervalMs: 5, timeoutMs: 200 },
      connectorTracker: tracker,
    })("haiku");
    await streamText({
      model: chatModel,
      prompt: "/goal Slack で報告する",
    }).consumeStream();
    expect(mock.serversAtPromptDelivery[1]).toEqual([
      expect.objectContaining({ name: "claude.ai Slack", status: "connected" }),
    ]);
  });

  test("待機中に abort されたら即座に中断して終了する", async () => {
    const tracker = new ClaudeAiConnectorTracker();
    const mock = await createMcpMockQuery({
      onStatus: () => [makeServer("claude.ai Slack", "pending")],
    });
    const model = createClaudeCode({
      cwd: "/work",
      query: mock.query,
      waitForMcpReady: { pollIntervalMs: 50, timeoutMs: 5_000 },
      connectorTracker: tracker,
    })("haiku");

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const started = Date.now();
    const result = streamText({
      model,
      prompt: "中断テスト",
      abortSignal: controller.signal,
    });
    try {
      await result.consumeStream();
    } catch {
      // abort に伴うエラーは無視
    }
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
