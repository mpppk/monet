/**
 * 決めた委任先を選ぶ、モデルの代わりの query()。採点が誤りを見つけることを、利用枠を使わずに確かめる。
 * ツールの処理・承認・DB への記録は本物を通る。
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { QueryFunction } from "../../../src/provider/index.ts";
import type { CosCase, Destination } from "./cases.ts";

export const STUB_MODELS = [
  "stub:expected",
  "stub:none",
  "stub:wrong-task",
  "stub:wrong-chat",
  "stub:duplicate",
  "stub:create-task",
] as const;
export type StubModel = (typeof STUB_MODELS)[number];
export const isStub = (model: string): model is StubModel =>
  STUB_MODELS.some((name) => name === model);

const chosen = (
  model: StubModel,
  { expected, proposed }: CosCase,
): Destination[] => {
  const right = proposed ? [] : expected;
  switch (model) {
    case "stub:expected":
    case "stub:create-task":
      return right;
    case "stub:none":
      return [];
    case "stub:wrong-task":
      return expected.map(({ task }) => ({
        task: task === "new" ? "表示改善" : "new",
      }));
    case "stub:wrong-chat":
      // 元の会話に送るべきものは新しいスレッドに、それ以外は無関係な会話に送る
      return expected.map(({ task, chat }) =>
        chat ? { task } : { task: "表示改善", chat: "余白" },
      );
    case "stub:duplicate":
      return [...right, ...expected];
  }
};

export const createStubQuery =
  (
    model: StubModel,
    testCase: CosCase,
    idOf: (kind: "task" | "chat", key: string) => string,
  ): QueryFunction =>
  ({ options }) =>
    (async function* () {
      const base = {
        session_id: crypto.randomUUID(),
        parent_tool_use_id: null,
      };
      const message = (type: string, fields: object) =>
        ({
          ...base,
          type,
          uuid: crypto.randomUUID(),
          ...fields,
        }) as unknown as SDKMessage;
      yield message("system", {
        subtype: "init",
        model,
        tools: [],
        mcp_servers: [],
      });
      const calls: [string, Record<string, unknown>][] = chosen(
        model,
        testCase,
      ).map(({ task, chat }, index) => [
        "propose_work",
        {
          ...(task === "new"
            ? { new_task: `新しいタスク ${index + 1}` }
            : { task_id: idOf("task", task) }),
          ...(chat ? { chat_id: idOf("chat", chat) } : {}),
          title: `作業 ${index + 1}`,
          prompt: "作業をする",
          background: "利用者の依頼",
          sources: "利用者の依頼",
          completion: "動くこと",
          exclusions: "マージ・リリース",
        },
      ]);
      if (model === "stub:create-task")
        calls.push(["create_task", { name: "重ねて作るタスク" }]);
      for (const [tool, input] of calls) {
        const id = `toolu_${crypto.randomUUID()}`;
        const name = `mcp__task__${tool}`;
        yield message("assistant", {
          message: {
            role: "assistant",
            content: [{ type: "tool_use", id, name, input }],
          },
        });
        const decision = await options?.canUseTool?.(name, input, {
          signal: new AbortController().signal,
          toolUseID: id,
          requestId: id,
        });
        const server = options?.mcpServers?.task as unknown as {
          instance: {
            _registeredTools: Record<
              string,
              {
                handler: (
                  args: unknown,
                  extra: unknown,
                ) => Promise<{ content: unknown; isError?: boolean }>;
              }
            >;
          };
        };
        const result =
          decision?.behavior === "allow"
            ? await server.instance._registeredTools[tool]?.handler(input, {})
            : undefined;
        yield message("user", {
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: id,
                content: result?.content ?? "拒否",
                ...(result && !result.isError ? {} : { is_error: true }),
              },
            ],
          },
        });
      }
      yield message("assistant", {
        message: {
          role: "assistant",
          content: [{ type: "text", text: `${model} の回答` }],
        },
      });
      yield message("result", {
        subtype: "success",
        is_error: false,
        result: "",
        usage: { input_tokens: 0, output_tokens: 0 },
        total_cost_usd: 0,
        duration_ms: 0,
        num_turns: 1,
      });
    })();
