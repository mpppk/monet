import { describe, expect, test } from "bun:test";
import type { PostToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import {
  buildChromeReturnTabUrl,
  CHROME_NAVIGATE_TOOL,
  CHROME_TABS_CONTEXT_TOOL,
  CHROME_TABS_CREATE_TOOL,
  createChromeReturnTabTracker,
  isTaskReturnUrl,
  responseContainsTaskReturnTab,
} from "../../src/chat/chrome-return-tab.ts";

const ORIGIN = "http://127.0.0.1:49420";

const postToolUse = (
  toolName: string,
  toolInput: unknown,
  toolResponse: unknown,
): PostToolUseHookInput => ({
  hook_event_name: "PostToolUse",
  session_id: "sess-1",
  transcript_path: "/tmp/transcript.jsonl",
  cwd: "/tmp",
  tool_name: toolName,
  tool_input: toolInput,
  tool_response: toolResponse,
  tool_use_id: "tu-1",
});

const runPostToolUse = async (
  tracker: ReturnType<typeof createChromeReturnTabTracker>,
  scope: { chatId: string; taskId: string | null },
  input: PostToolUseHookInput,
) => {
  const hooks = tracker.hooksFor(scope);
  const matcher = hooks?.PostToolUse?.[0];
  const fn = matcher?.hooks[0];
  if (fn === undefined) return undefined;
  return fn(input, input.tool_use_id, {
    signal: new AbortController().signal,
  });
};

describe("isTaskReturnUrl / responseContainsTaskReturnTab", () => {
  test("対象タスクの概要 URL だけを一致とみなす（127.0.0.1 / localhost 両対応）", () => {
    expect(
      isTaskReturnUrl(`${ORIGIN}/t/task-1?return=chrome`, ORIGIN, "task-1"),
    ).toBe(true);
    expect(
      isTaskReturnUrl("http://localhost:49420/t/task-1/", ORIGIN, "task-1"),
    ).toBe(true);
    expect(
      isTaskReturnUrl(`${ORIGIN}/t/task-2?return=chrome`, ORIGIN, "task-1"),
    ).toBe(false);
    expect(
      isTaskReturnUrl("http://127.0.0.1:49421/t/task-1", ORIGIN, "task-1"),
    ).toBe(false);
    expect(
      isTaskReturnUrl("https://example.com/t/task-1", ORIGIN, "task-1"),
    ).toBe(false);
  });

  test("tabs_context_mcp の応答（JSON やテキスト配列）から既存タブを検出する", () => {
    const mcpResponse = {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            availableTabs: [
              { tabId: 1, url: "https://example.com" },
              {
                tabId: 2,
                url: buildChromeReturnTabUrl(ORIGIN, "task-1"),
                title: "monet に戻る — ログイン修正",
              },
            ],
          }),
        },
      ],
    };
    expect(responseContainsTaskReturnTab(mcpResponse, ORIGIN, "task-1")).toBe(
      true,
    );
    expect(responseContainsTaskReturnTab(mcpResponse, ORIGIN, "task-2")).toBe(
      false,
    );
  });
});

describe("createChromeReturnTabTracker", () => {
  const names = new Map([
    ["task-1", "ログイン修正"],
    ["task-2", "決済調査"],
  ]);
  const makeTracker = (origin = ORIGIN) =>
    createChromeReturnTabTracker({
      origin: () => origin,
      taskNameOf: (id) => names.get(id),
    });

  test("タスクに属さない会話や origin 未設定ではフックを返さない", () => {
    expect(
      makeTracker().hooksFor({ chatId: "c1", taskId: null }),
    ).toBeUndefined();
    expect(
      makeTracker("").hooksFor({ chatId: "c1", taskId: "task-1" }),
    ).toBeUndefined();
  });

  test("初回の tabs_context_mcp に戻るタブが無ければ追加を指示し、同じターンでは重複指示しない", async () => {
    const tracker = makeTracker();
    const hooks = tracker.hooksFor({ chatId: "c1", taskId: "task-1" });
    const fn = hooks?.PostToolUse?.[0]?.hooks[0];
    expect(fn).toBeDefined();
    if (fn === undefined) return;

    const first = await fn(
      postToolUse(
        CHROME_TABS_CONTEXT_TOOL,
        {},
        { availableTabs: [{ tabId: 1, url: "https://example.com" }] },
      ),
      "tu-1",
      { signal: new AbortController().signal },
    );
    expect(first).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: expect.stringContaining(
          `${ORIGIN}/t/task-1?return=chrome`,
        ),
      },
    });
    expect(
      (first as { hookSpecificOutput?: { additionalContext?: string } })
        .hookSpecificOutput?.additionalContext,
    ).toContain("「ログイン修正」");

    // 同じターン内の後続操作では二重に指示しない
    const second = await fn(
      postToolUse(CHROME_NAVIGATE_TOOL, { url: "https://example.com" }, "ok"),
      "tu-2",
      { signal: new AbortController().signal },
    );
    expect(second).toEqual({});
  });

  test("戻るタブを作成・遷移した後は次のターンでも重複作成を指示しない", async () => {
    const tracker = makeTracker();
    await runPostToolUse(
      tracker,
      { chatId: "c1", taskId: "task-1" },
      postToolUse(
        CHROME_NAVIGATE_TOOL,
        { tabId: 2, url: `${ORIGIN}/t/task-1?return=chrome` },
        "Navigated",
      ),
    );

    const nextTurn = await runPostToolUse(
      tracker,
      { chatId: "c1", taskId: "task-1" },
      postToolUse(
        CHROME_NAVIGATE_TOOL,
        { tabId: 1, url: "https://example.com/page-2" },
        "Navigated",
      ),
    );
    expect(nextTurn).toEqual({});
  });

  test("tabs_context_mcp にすでに該当タスクの戻るタブがあれば再利用し、閉じられていたら再指示する", async () => {
    const tracker = makeTracker();
    const existing = await runPostToolUse(
      tracker,
      { chatId: "c1", taskId: "task-1" },
      postToolUse(CHROME_TABS_CONTEXT_TOOL, {}, [
        { tabId: 2, url: `${ORIGIN}/t/task-1?return=chrome` },
      ]),
    );
    expect(existing).toEqual({});

    // ユーザーが手動で閉じた後の tabs_context_mcp では再び追加を指示する
    const reopened = await runPostToolUse(
      tracker,
      { chatId: "c1", taskId: "task-1" },
      postToolUse(CHROME_TABS_CONTEXT_TOOL, {}, [
        { tabId: 1, url: "https://example.com" },
      ]),
    );
    expect(reopened).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: expect.stringContaining(
          `${ORIGIN}/t/task-1?return=chrome`,
        ),
      },
    });
  });

  test("別タスクのタブだけがあっても、自分のタスクの戻るタブを追加するよう指示する", async () => {
    const tracker = makeTracker();
    const result = await runPostToolUse(
      tracker,
      { chatId: "c2", taskId: "task-2" },
      postToolUse(CHROME_TABS_CONTEXT_TOOL, {}, [
        { tabId: 2, url: `${ORIGIN}/t/task-1?return=chrome` },
      ]),
    );
    expect(result).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: expect.stringContaining(
          `${ORIGIN}/t/task-2?return=chrome`,
        ),
      },
    });
  });

  test("自動許可は指示直後の tabs_create_mcp 1 回と対象タスク URL への navigate だけに限定される", async () => {
    const tracker = makeTracker();
    // 指示前は tabs_create_mcp を自動許可しない
    expect(
      tracker.shouldAutoAllow("c1", "task-1", CHROME_TABS_CREATE_TOOL, {}),
    ).toBe(false);

    // 戻るタブ追加を指示した直後は tabs_create_mcp を 1 回だけ許可
    await runPostToolUse(
      tracker,
      { chatId: "c1", taskId: "task-1" },
      postToolUse(CHROME_TABS_CONTEXT_TOOL, {}, []),
    );
    expect(
      tracker.shouldAutoAllow("c1", "task-1", CHROME_TABS_CREATE_TOOL, {}),
    ).toBe(true);
    expect(
      tracker.shouldAutoAllow("c1", "task-1", CHROME_TABS_CREATE_TOOL, {}),
    ).toBe(false);

    // navigate は対象タスクの monet URL のみ自動許可
    expect(
      tracker.shouldAutoAllow("c1", "task-1", CHROME_NAVIGATE_TOOL, {
        url: `${ORIGIN}/t/task-1?return=chrome`,
      }),
    ).toBe(true);
    expect(
      tracker.shouldAutoAllow("c1", "task-1", CHROME_NAVIGATE_TOOL, {
        url: `${ORIGIN}/t/task-2?return=chrome`,
      }),
    ).toBe(false);
    expect(
      tracker.shouldAutoAllow("c1", "task-1", CHROME_NAVIGATE_TOOL, {
        url: "https://example.com",
      }),
    ).toBe(false);
  });

  test("PreToolUse フックは対象タスク URL への navigate と指示直後の tabs_create_mcp だけ allow を返す", async () => {
    const tracker = makeTracker();
    const hooks = tracker.hooksFor({ chatId: "c1", taskId: "task-1" });
    const pre = hooks?.PreToolUse?.[0]?.hooks[0];
    const post = hooks?.PostToolUse?.[0]?.hooks[0];
    expect(pre).toBeDefined();
    expect(post).toBeDefined();
    if (pre === undefined || post === undefined) return;

    const runPre = (toolName: string, toolInput: unknown) =>
      pre(
        {
          hook_event_name: "PreToolUse",
          session_id: "sess-1",
          transcript_path: "/tmp/transcript.jsonl",
          cwd: "/tmp",
          tool_name: toolName,
          tool_input: toolInput,
          tool_use_id: "tu-pre",
        },
        "tu-pre",
        { signal: new AbortController().signal },
      );

    // 対象タスクの戻るタブ URL への navigate は allow
    expect(
      await runPre(CHROME_NAVIGATE_TOOL, {
        url: `${ORIGIN}/t/task-1?return=chrome`,
      }),
    ).toMatchObject({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
      },
    });
    // 別タスクや外部 URL には介入しない
    expect(
      await runPre(CHROME_NAVIGATE_TOOL, {
        url: `${ORIGIN}/t/task-2?return=chrome`,
      }),
    ).toEqual({});
    expect(
      await runPre(CHROME_NAVIGATE_TOOL, { url: "https://example.com" }),
    ).toEqual({});

    // 指示前の tabs_create_mcp には介入しないが、指示後は allow
    expect(await runPre(CHROME_TABS_CREATE_TOOL, {})).toEqual({});
    await post(postToolUse(CHROME_TABS_CONTEXT_TOOL, {}, []), "tu-1", {
      signal: new AbortController().signal,
    });
    expect(await runPre(CHROME_TABS_CREATE_TOOL, {})).toMatchObject({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
      },
    });
  });
});

describe("戻るタブを閉じるための追跡", () => {
  test("タブ一覧、作成結果、遷移先から作業用タブと戻るタブを区別する", async () => {
    const checked = Promise.withResolvers<void>();
    const returnUrl = buildChromeReturnTabUrl(ORIGIN, "task-1");
    const tracker = createChromeReturnTabTracker({
      origin: () => ORIGIN,
      taskNameOf: () => undefined,
      cleanupIntervalMs: 1,
      cleanup: async (watched) => {
        try {
          expect(watched).toMatchObject([
            {
              returnTab: { tabId: 2, url: returnUrl },
              workTabIds: [1, 3],
            },
          ]);
          checked.resolve();
        } catch (error) {
          checked.reject(error);
        }
        return new Set([2]);
      },
    });
    const scope = { chatId: "c1", taskId: "task-1" };
    try {
      await runPostToolUse(
        tracker,
        scope,
        postToolUse(
          CHROME_TABS_CONTEXT_TOOL,
          {},
          {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  tabGroupId: 42,
                  availableTabs: [{ tabId: 1, url: "about:blank" }],
                }),
              },
            ],
          },
        ),
      );
      for (const id of [2, 3]) {
        await runPostToolUse(
          tracker,
          scope,
          postToolUse(CHROME_TABS_CREATE_TOOL, {}, [
            { type: "text", text: `Created new tab. Tab ID: ${id}` },
          ]),
        );
      }
      await runPostToolUse(
        tracker,
        scope,
        postToolUse(CHROME_NAVIGATE_TOOL, { tabId: 2, url: returnUrl }, "ok"),
      );
      await checked.promise;
      await Bun.sleep(0);
      const reopened = await runPostToolUse(
        tracker,
        scope,
        postToolUse(
          CHROME_NAVIGATE_TOOL,
          { tabId: 4, url: "https://example.com" },
          "ok",
        ),
      );
      expect(reopened).toEqual({
        hookSpecificOutput: {
          hookEventName: "PostToolUse",
          additionalContext: expect.stringContaining(returnUrl),
        },
      });
    } finally {
      tracker.stop();
    }
  });
});
