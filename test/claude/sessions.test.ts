import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Result } from "@praha/byethrow";
import {
  countUnimportedPrompts,
  createDesktopLauncher,
  isOnSessionChain,
  isPrompt,
  type SavedMessage,
  type TranscriptEntry,
} from "../../src/claude/sessions.ts";

const prompt = (uuid: string, text = "質問"): TranscriptEntry => ({
  type: "user",
  uuid,
  message: { role: "user", content: text },
});
const reply = (uuid: string): TranscriptEntry => ({
  type: "assistant",
  uuid,
  message: { role: "assistant", content: [{ type: "text", text: "回答" }] },
});
const toolResult = (uuid: string): TranscriptEntry => ({
  type: "user",
  uuid,
  message: {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }],
  },
});
const q: SavedMessage = { role: "user", sdkUuid: null };
const a = (sdkUuid: string | null): SavedMessage => ({
  role: "assistant",
  sdkUuid,
});

describe("isPrompt（#244）", () => {
  test("利用者の質問だけを数える", () => {
    expect(isPrompt(prompt("1"))).toBe(true);
    // Monet の質問は引用や参照情報のタグで始まることがある
    expect(isPrompt(prompt("1", "<quote>引用</quote>\n質問"))).toBe(true);
    expect(
      isPrompt({
        type: "user",
        uuid: "1",
        message: { content: [{ type: "image", source: {} }] },
      }),
    ).toBe(true);
    expect(isPrompt(toolResult("1"))).toBe(false);
    expect(isPrompt(reply("1"))).toBe(false);
    expect(isPrompt({ ...prompt("1"), is_meta: true })).toBe(false);
    expect(isPrompt(prompt("1", "[Request interrupted by user]"))).toBe(false);
    expect(isPrompt(prompt("1", "<command-name>/goal</command-name>"))).toBe(
      false,
    );
    // バックグラウンドタスクの完了通知は質問ではない（#464）
    expect(
      isPrompt(
        prompt(
          "1",
          "<task-notification>\n<task-id>t1</task-id>\n<status>completed</status>\n</task-notification>",
        ),
      ),
    ).toBe(false);
    expect(
      isPrompt({
        type: "user",
        uuid: "1",
        message: {
          role: "user",
          content: [
            {
              type: "text",
              text: "  <task-notification>bun install 完了</task-notification>",
            },
          ],
        },
      }),
    ).toBe(false);
    expect(isPrompt(prompt("1", "  "))).toBe(false);
  });
});

describe("countUnimportedPrompts（#244）", () => {
  const saved = [q, a("a1"), q, a("a2")];
  const own = [
    prompt("q1"),
    reply("x"),
    toolResult("t"),
    reply("a1"),
    prompt("q2"),
    reply("a2"),
  ];

  test("Monet の送信だけなら 0", () => {
    expect(countUnimportedPrompts(saved, own)).toBe(0);
  });

  test("最後の回答のあとに外で足した質問を数える", () => {
    expect(
      countUnimportedPrompts(saved, [
        ...own,
        prompt("d1"),
        reply("d1a"),
        prompt("d2"),
        reply("d2a"),
      ]),
    ).toBe(2);
  });

  test("バックグラウンドタスクの完了通知は未取り込みの質問に数えない（#464）", () => {
    const midNotification = prompt(
      "n1",
      "<task-notification>\n<task-id>bg-1</task-id>\n<summary>bun install 完了</summary>\n</task-notification>",
    );
    const afterNotification: TranscriptEntry = {
      type: "user",
      uuid: "n2",
      message: {
        role: "user",
        content: [
          {
            type: "text",
            text: "<task-notification>\n<task-id>bg-2</task-id>\n<summary>bun run test:e2e 完了</summary>\n</task-notification>",
          },
        ],
      },
    };
    // 回答の途中・回答のあとに完了通知が挟まっても、未取り込みは 0 件
    expect(
      countUnimportedPrompts(saved, [
        prompt("q1"),
        reply("x"),
        midNotification,
        reply("a1"),
        prompt("q2"),
        reply("a2"),
        afterNotification,
        reply("a2-follow"),
      ]),
    ).toBe(0);
    // 外で足した質問が混ざっているときは、利用者の質問だけを数える
    expect(
      countUnimportedPrompts(saved, [
        ...own,
        afterNotification,
        reply("a2-follow"),
        prompt("d1", "Desktop から追加した質問"),
        reply("d1a"),
      ]),
    ).toBe(1);
  });

  test("外で足したあとに Monet で続けても、間に足した質問を数える", () => {
    expect(
      countUnimportedPrompts(
        [...saved, q, a("a3")],
        [...own, prompt("d1"), reply("d1a"), prompt("q3"), reply("a3")],
      ),
    ).toBe(1);
  });

  test("中断して回答の位置が残らなかった Monet の質問は、外の質問に数えない", () => {
    expect(
      countUnimportedPrompts(
        [...saved, q, a(null)],
        [...own, prompt("q3"), reply("partial")],
      ),
    ).toBe(0);
  });

  test("分岐元から写した回答がセッションに無くても、見つかった回答から照合する", () => {
    expect(
      countUnimportedPrompts(
        [q, a("parent"), q, a("a1")],
        [prompt("p"), reply("copied"), prompt("q1"), reply("a1"), prompt("d")],
      ),
    ).toBe(1);
  });

  test("Monet の回答が 1 つも見つからなければ照合できない", () => {
    expect(countUnimportedPrompts(saved, [prompt("x")])).toBeUndefined();
    expect(countUnimportedPrompts([q], [prompt("x")])).toBeUndefined();
  });
});

describe("isOnSessionChain（#724）", () => {
  const readerOf = (
    messages: () => Promise<TranscriptEntry[]>,
  ): Parameters<typeof isOnSessionChain>[0] => ({
    lastModified: async () => 0,
    messages,
  });
  const input = { sessionId: "s", cwd: "/work", uuid: "a1" };

  test("今の会話の鎖に uuid があるかを返す", async () => {
    expect(
      await isOnSessionChain(
        readerOf(async () => [prompt("q1"), reply("a1")]),
        input,
      ),
    ).toBe(true);
    expect(
      await isOnSessionChain(
        readerOf(async () => [prompt("summary"), reply("a2")]),
        input,
      ),
    ).toBe(false);
  });

  test("セッションを読めない・記録が無いときは undefined（確かめずに再開する）", async () => {
    expect(
      await isOnSessionChain(
        readerOf(async () => []),
        input,
      ),
    ).toBe(undefined);
    expect(
      await isOnSessionChain(
        readerOf(() => Promise.reject(new Error("EACCES"))),
        input,
      ),
    ).toBe(undefined);
  });

  test("sdkSessionReader で読むと、コンパクションの境界より前の回答は鎖に無く、要約のあとに残った回答は鎖にある", async () => {
    // Claude Desktop が自動コンパクションしたセッションの形（実物の記録から必要な項目だけを残した）
    const config = realpathSync(mkdtempSync(join(tmpdir(), "monet-config-")));
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "monet-cwd-")));
    const project = join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(project, { recursive: true });
    const sessionId = crypto.randomUUID();
    const [u1, a1, u2, a2, boundary, summary, u3, a3] = Array.from(
      { length: 8 },
      () => crypto.randomUUID(),
    );
    const base = { sessionId, cwd, isSidechain: false, userType: "external" };
    const at = (minute: number) =>
      new Date(Date.UTC(2026, 11, 11, 12, minute)).toISOString();
    const user = (
      uuid: string | undefined,
      parentUuid: string | null | undefined,
      content: string,
      minute: number,
      extra: object = {},
    ) => ({
      ...base,
      type: "user",
      uuid,
      parentUuid,
      timestamp: at(minute),
      message: { role: "user", content },
      ...extra,
    });
    const assistant = (
      uuid: string | undefined,
      parentUuid: string | undefined,
      text: string,
      minute: number,
    ) => ({
      ...base,
      type: "assistant",
      uuid,
      parentUuid,
      timestamp: at(minute),
      message: { role: "assistant", content: [{ type: "text", text }] },
    });
    const lines = [
      user(u1, null, "最初の質問", 0),
      assistant(a1, u1, "最初の回答", 1),
      user(u2, a1, "2 つ目の質問", 2),
      assistant(a2, u2, "2 つ目の回答", 3),
      {
        ...base,
        type: "system",
        subtype: "compact_boundary",
        uuid: boundary,
        parentUuid: null,
        logicalParentUuid: a2,
        timestamp: at(4),
        content: "Conversation compacted",
        compactMetadata: { trigger: "auto", preTokens: 400_000 },
      },
      user(summary, boundary, "要約した会話", 4, { isCompactSummary: true }),
      // 最後の回答は、要約のあとに同じ uuid で書き直される
      assistant(a2, summary, "2 つ目の回答", 4),
      user(u3, a2, "Desktop で足した質問", 5),
      assistant(a3, u3, "Desktop の回答", 6),
    ];
    writeFileSync(
      join(project, `${sessionId}.jsonl`),
      `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
    );
    // Agent SDK が設定ディレクトリを覚えないよう、別のプロセスで読む
    const script = `
      const { isOnSessionChain, sdkSessionReader } = await import(${JSON.stringify(
        join(import.meta.dir, "../../src/claude/sessions.ts"),
      )});
      const check = (sessionId, uuid) =>
        isOnSessionChain(sdkSessionReader, { sessionId, cwd: ${JSON.stringify(cwd)}, uuid });
      console.log(JSON.stringify([
        await check(${JSON.stringify(sessionId)}, ${JSON.stringify(a1)}),
        await check(${JSON.stringify(sessionId)}, ${JSON.stringify(a2)}),
        await check(${JSON.stringify(sessionId)}, ${JSON.stringify(a3)}),
        (await check(crypto.randomUUID(), ${JSON.stringify(a1)})) ?? null,
      ]));
    `;
    const child = Bun.spawnSync(["bun", "-e", script], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: config },
    });
    expect(child.stderr.toString()).toBe("");
    expect(JSON.parse(child.stdout.toString())).toEqual([
      false,
      true,
      true,
      null,
    ]);
  });
});

describe("createDesktopLauncher（#244）", () => {
  /** claude の代わりに動かすスクリプト。 */
  const script = (body: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "monet-desktop-")));
    const path = join(dir, "claude");
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return { dir, path };
  };

  test("作業ディレクトリで claude --desktop --resume <id> を端末として実行する", async () => {
    // --desktop は stdin・stdout が端末でないと断る
    const { dir, path } = script(
      `test -t 0 && test -t 1 || { echo "not a tty" >&2; exit 1; }
pwd > "${"$"}0.cwd"; echo "$@" > "${"$"}0.args"`,
    );
    const result = await createDesktopLauncher(path)({
      sessionId: "s-1",
      cwd: dir,
    });
    expect(Result.isSuccess(result)).toBe(true);
    expect(readFileSync(`${path}.args`, "utf8").trim()).toBe(
      "--desktop --resume s-1",
    );
    expect(readFileSync(`${path}.cwd`, "utf8").trim()).toBe(dir);
  });

  test("失敗したら出力から理由を返す", async () => {
    const { dir, path } = script(
      `echo "error: unknown option '--desktop'" >&2; exit 1`,
    );
    const result = await createDesktopLauncher(path)({
      sessionId: "s-1",
      cwd: dir,
    });
    expect(Result.isFailure(result) && result.error.message).toContain(
      "unknown option '--desktop'",
    );
  });

  test("claude が無い・作業ディレクトリが無いときは起動しない", async () => {
    const missing = await createDesktopLauncher(undefined)({
      sessionId: "s",
      cwd: "/",
    });
    expect(Result.isFailure(missing) && missing.error.message).toContain(
      "見つかりません",
    );
    const { path } = script("exit 0");
    const noDir = await createDesktopLauncher(path)({
      sessionId: "s",
      cwd: "/no/such/dir",
    });
    expect(Result.isFailure(noDir) && noDir.error.message).toContain(
      "作業ディレクトリが見つかりません",
    );
  });
});
