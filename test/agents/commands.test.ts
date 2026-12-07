import { describe, expect, test } from "bun:test";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import {
  createAgentCommandsLoader,
  probeClaudeCommands,
  probeCopilotCommands,
} from "../../src/agents/commands.ts";
import type { CopilotConnection } from "../../src/provider/copilot/client.ts";

describe("probeClaudeCommands", () => {
  test("supportedCommands の結果を正規化・重複排除・昇順ソートし、cwd と additionalDirectories を渡す", async () => {
    let capturedOptions: Options | undefined;
    let closed = false;
    const commands = await probeClaudeCommands({
      claudePath: "/usr/local/bin/claude",
      cwd: "/repo/a",
      additionalDirectories: ["/repo/b"],
      query: ({ options }) => {
        capturedOptions = options;
        return {
          supportedCommands: async () => [
            {
              name: "/review",
              description: "  変更内容をレビューする  ",
              argumentHint: " <pr> ",
            },
            {
              name: "compact",
              description: "履歴を圧縮する",
              argumentHint: "",
            },
            {
              name: "review",
              description: "重複は無視される",
              argumentHint: "",
            },
            { name: "  ", description: "空名は無視される", argumentHint: "" },
          ],
          return: async () => {
            closed = true;
            return { done: true as const, value: undefined };
          },
        };
      },
    });

    expect(closed).toBe(true);
    expect(capturedOptions?.cwd).toBe("/repo/a");
    expect(capturedOptions?.additionalDirectories).toEqual(["/repo/b"]);
    expect(capturedOptions?.settingSources).toEqual([
      "user",
      "project",
      "local",
    ]);
    expect(commands).toEqual([
      { name: "compact", description: "履歴を圧縮する" },
      {
        name: "review",
        description: "変更内容をレビューする",
        argumentHint: "<pr>",
      },
    ]);
  });

  test("失敗またはタイムアウト時は空配列を返す", async () => {
    const failed = await probeClaudeCommands({
      claudePath: "/usr/local/bin/claude",
      cwd: "/repo/a",
      query: () => ({
        supportedCommands: async () => {
          throw new Error("boom");
        },
        return: async () => ({ done: true as const, value: undefined }),
      }),
    });
    expect(failed).toEqual([]);

    const timedOut = await probeClaudeCommands({
      claudePath: "/usr/local/bin/claude",
      cwd: "/repo/a",
      timeoutMs: 10,
      query: () => ({
        supportedCommands: () => new Promise(() => {}),
        return: async () => ({ done: true as const, value: undefined }),
      }),
    });
    expect(timedOut).toEqual([]);
  });
});

describe("probeCopilotCommands", () => {
  test("session.rpc.commands.list からスキルを取得してクリーンアップする", async () => {
    let started = false;
    let stopped = false;
    let disconnected = false;
    let receivedWorkingDir: string | undefined;
    let receivedConfigDiscovery: boolean | undefined;
    let receivedListParams:
      | { includeBuiltins?: boolean; includeSkills?: boolean }
      | undefined;

    const commands = await probeCopilotCommands({
      cwd: "/repo/copilot",
      createClient: () =>
        ({
          start: async () => {
            started = true;
          },
          stop: async () => {
            stopped = true;
          },
          forceStop: async () => {},
          getAuthStatus: async () => ({ isAuthenticated: true }),
          listModels: async () => [],
          createSession: async (opts: {
            workingDirectory?: string;
            enableConfigDiscovery?: boolean;
          }) => {
            receivedWorkingDir = opts.workingDirectory;
            receivedConfigDiscovery = opts.enableConfigDiscovery;
            return {
              rpc: {
                commands: {
                  list: async (params: {
                    includeBuiltins?: boolean;
                    includeSkills?: boolean;
                  }) => {
                    receivedListParams = params;
                    return {
                      commands: [
                        { name: "/explain", description: "説明する" },
                        { name: "deploy", description: "デプロイする" },
                      ],
                    };
                  },
                },
              },
              disconnect: async () => {
                disconnected = true;
              },
            };
          },
          resumeSession: async () => {
            throw new Error("unused");
          },
        }) as unknown as CopilotConnection,
    });

    expect(started).toBe(true);
    expect(disconnected).toBe(true);
    expect(stopped).toBe(true);
    expect(receivedWorkingDir).toBe("/repo/copilot");
    expect(receivedConfigDiscovery).toBe(true);
    expect(receivedListParams).toEqual({
      includeBuiltins: false,
      includeSkills: true,
    });
    expect(commands).toEqual([
      { name: "deploy", description: "デプロイする" },
      { name: "explain", description: "説明する" },
    ]);
  });
});

describe("createAgentCommandsLoader", () => {
  test("同じエージェント・作業環境の結果をキャッシュし、同時リクエストも重複実行しない", async () => {
    let now = 1_000;
    let claudeCalls = 0;
    let copilotCalls = 0;

    const load = createAgentCommandsLoader({
      ttlMs: 10_000,
      now: () => now,
      claudePath: () => "/usr/local/bin/claude",
      queryClaude: ({ options }) => {
        claudeCalls += 1;
        const call = claudeCalls;
        return {
          supportedCommands: async () => [
            {
              name: `cmd-${call}`,
              description: options?.cwd ?? "",
              argumentHint: "",
            },
          ],
          return: async () => ({ done: true as const, value: undefined }),
        };
      },
      createCopilot: () => () =>
        ({
          start: async () => {},
          stop: async () => {},
          forceStop: async () => {},
          getAuthStatus: async () => ({ isAuthenticated: true }),
          listModels: async () => [],
          createSession: async (opts: { workingDirectory?: string }) => {
            copilotCalls += 1;
            return {
              rpc: {
                commands: {
                  list: async () => ({
                    commands: [
                      {
                        name: "copilot-skill",
                        description: opts.workingDirectory ?? "",
                      },
                    ],
                  }),
                },
              },
              disconnect: async () => {},
            };
          },
          resumeSession: async () => {
            throw new Error("unused");
          },
        }) as unknown as CopilotConnection,
    });

    // 同時呼び出しは 1 回にまとまる
    const [first, second] = await Promise.all([
      load({ agent: "claude-code", cwd: "/env/a" }),
      load({ agent: "claude-code", cwd: "/env/a" }),
    ]);
    expect(claudeCalls).toBe(1);
    expect(first).toEqual([{ name: "cmd-1", description: "/env/a" }]);
    expect(second).toEqual(first);

    // 別の作業環境は別キャッシュ
    const envB = await load({ agent: "claude-code", cwd: "/env/b" });
    expect(claudeCalls).toBe(2);
    expect(envB).toEqual([{ name: "cmd-2", description: "/env/b" }]);

    // Copilot は専用ローダーを使う
    const copilot = await load({ agent: "copilot", cwd: "/env/a" });
    expect(copilotCalls).toBe(1);
    expect(copilot).toEqual([{ name: "copilot-skill", description: "/env/a" }]);

    // Codex は空配列を返す
    const codex = await load({ agent: "codex", cwd: "/env/a" });
    expect(codex).toEqual([]);

    // TTL 経過後は再取得する
    now += 10_001;
    const refreshed = await load({ agent: "claude-code", cwd: "/env/a" });
    expect(claudeCalls).toBe(3);
    expect(refreshed).toEqual([{ name: "cmd-3", description: "/env/a" }]);
  });
});
