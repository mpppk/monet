import type { AppServerProcess } from "../../src/provider/codex/app-server.ts";

export const CODEX_COMPUTER_USE_FIXTURE_MODEL = "codex-computer-use-fixture";

type Message = {
  id?: number | string;
  method?: string;
  params?: { input?: { text?: string }[]; threadId?: string };
  result?: { action?: string };
};

/** 実機（Codex CLI 0.177.4）で採った、アプリへのアクセスの確認。 */
export const appAccessElicitation = (options: {
  threadId: string;
  turnId: string;
  callId: string;
  app: string;
  name?: string;
}) => ({
  threadId: options.threadId,
  turnId: options.turnId,
  serverName: "cua_repl",
  environmentId: "local",
  mode: "form",
  _meta: {
    callId: options.callId,
    codex_approval_kind: "mcp_tool_call",
    connector_id: "computer-use",
    connector_name: "Computer Use",
    persist: ["session", "always"],
    riskLevel: "low",
    tool_name: "get_app_state",
    tool_params: { app: options.app },
    tool_params_display: [
      { display_name: "App", name: "app", value: options.name ?? options.app },
    ],
    "x-codex-turn-metadata": {
      thread_id: options.threadId,
      turn_id: options.turnId,
    },
  },
  message: `Allow Computer Use to use "${options.name ?? options.app}"?`,
  requestedSchema: { type: "object", properties: {} },
});

export const computerUseCall = (
  id: string,
  overrides: Record<string, unknown> = {},
) => ({
  type: "mcpToolCall",
  id,
  server: "cua_repl",
  tool: "js",
  status: "inProgress",
  arguments: { title: "アプリを操作" },
  pluginId: "unified-computer-use@openai-bundled",
  ...overrides,
});

/**
 * Computer Use を使う Codex。質問の中の `[bundle ID]` を順に操作し、そのたびにアクセスを確認する。
 * 回答には、確認への応答（accept / decline）を順に書く。
 */
export const createCodexComputerUseFixture = () => {
  const spawn = (): AppServerProcess => {
    const { readable, writable } = new TransformStream<Uint8Array>();
    const writer = writable.getWriter();
    const exited = Promise.withResolvers<{ code: number; stderr: string }>();
    const waiting = new Map<string, (action: string) => void>();
    const send = (message: unknown) =>
      void writer
        .write(new TextEncoder().encode(`${JSON.stringify(message)}\n`))
        .catch(() => {});
    const runTurn = async (threadId: string, turnId: string, text: string) => {
      const answers: string[] = [];
      for (const [, app = ""] of text.matchAll(/\[([\w.-]+)\]/g)) {
        const callId = crypto.randomUUID();
        const item = computerUseCall(callId);
        send({ method: "item/started", params: { threadId, turnId, item } });
        const action = await new Promise<string>((resolve) => {
          waiting.set(callId, resolve);
          send({
            id: callId,
            method: "mcpServer/elicitation/request",
            params: appAccessElicitation({ threadId, turnId, callId, app }),
          });
        });
        answers.push(`${app}=${action}`);
        send({
          method: "item/completed",
          params: { threadId, turnId, item: { ...item, status: "completed" } },
        });
      }
      send({
        method: "item/completed",
        params: {
          threadId,
          item: {
            type: "agentMessage",
            id: crypto.randomUUID(),
            text: `操作の結果: ${answers.join(" ") || "なし"}`,
          },
        },
      });
      send({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "completed" } },
      });
    };
    return {
      stdout: readable,
      exited: exited.promise,
      kill: () => {
        void writer.close().catch(() => {});
        exited.resolve({ code: 0, stderr: "" });
      },
      write: (line) => {
        const { id, method, params, result } = JSON.parse(line) as Message;
        if (id === undefined) return;
        if (method === undefined) {
          waiting.get(String(id))?.(result?.action ?? "error");
          return;
        }
        switch (method) {
          case "initialize":
            send({ id, result: { userAgent: "monet/0.177.4" } });
            break;
          case "thread/start":
          case "thread/fork":
            send({ id, result: { thread: { id: crypto.randomUUID() } } });
            break;
          case "thread/resume":
            send({ id, result: { thread: { id: params?.threadId } } });
            break;
          case "turn/start": {
            const turnId = crypto.randomUUID();
            send({ id, result: { turn: { id: turnId } } });
            // 同じ入力に含まれる引用や文脈は対象にせず、最後の行だけを台本として読む
            const text = params?.input?.map((part) => part.text ?? "").join("");
            void runTurn(
              params?.threadId ?? "",
              turnId,
              text?.trim().split("\n").at(-1) ?? "",
            );
            break;
          }
          default:
            send({
              id,
              error: { code: -32601, message: `unexpected method: ${method}` },
            });
        }
      },
    };
  };
  return { spawn };
};
