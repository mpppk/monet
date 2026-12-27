import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Result } from "@praha/byethrow";
import {
  createEnvironmentResolver,
  formatProjectInstructions,
  loadProjectInstructions,
} from "../../src/task/project-instructions.ts";
import {
  createCodexRecommendationTools,
  createReadOnlyRecommendationCanUseTool,
  listRecommendationDirectory,
  READ_ONLY_RECOMMENDATION_TOOLS,
  readRecommendationFile,
} from "../../src/task/recommendation-tools.ts";
import {
  parseRecommendations,
  RECOMMENDATION_SETTINGS,
} from "../../src/task/recommendations.ts";
import { startWithRecommendation } from "../../src/task/start-with-recommendation.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "monet-rec-skill-"));
  roots.push(root);
  for (const [filePath, text] of Object.entries(files)) {
    const full = join(root, filePath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
};

describe("推奨アクション生成時のスキル本文読み取りと読み取り専用ガード（#864）", () => {
  test("RECOMMENDATION_SETTINGS は参照専用ツールのみ許可し、外部 MCP とセッション保存を無効にする", () => {
    expect(RECOMMENDATION_SETTINGS.tools).toEqual([
      ...READ_ONLY_RECOMMENDATION_TOOLS,
    ]);
    expect(RECOMMENDATION_SETTINGS.strictMcpConfig).toBe(true);
    expect(RECOMMENDATION_SETTINGS.mcpServers).toEqual({});
    expect(RECOMMENDATION_SETTINGS.persistSession).toBe(false);
    expect(RECOMMENDATION_SETTINGS.maxTurns).toBeGreaterThan(1);
  });

  test("プロジェクトと利用者の .claude / .agents / .codex スキルとパスを検出し、本文変更で basis が変わる", () => {
    const root = tree({
      "ws/.claude/skills/doc-screening/SKILL.md":
        "---\nname: doc-screening\ndescription: 応募者の書類選考を進める\n---\n最初に必須・歓迎要件を○・△・×と根拠付きの表にする。",
      "ws/.agents/skills/codex-check/SKILL.md":
        "---\nname: codex-check\ndescription: 確認手順\n---\n本文",
      "home/.codex/skills/user-skill/SKILL.md":
        "---\nname: user-skill\ndescription: 個人スキル\n---\n本文",
    });
    const cwd = join(root, "ws");
    const home = join(root, "home");

    const loaded = loadProjectInstructions({ cwd, home });
    expect(loaded.skills).toEqual([
      {
        name: "doc-screening",
        description: "応募者の書類選考を進める",
        path: ".claude/skills/doc-screening/SKILL.md",
      },
      {
        name: "codex-check",
        description: "確認手順",
        path: ".agents/skills/codex-check/SKILL.md",
      },
      {
        name: "user-skill",
        description: "個人スキル",
        path: "~/.codex/skills/user-skill/SKILL.md",
      },
    ]);
    const formatted = formatProjectInstructions(loaded);
    expect(formatted).toContain(
      "- doc-screening（path: .claude/skills/doc-screening/SKILL.md）: 応募者の書類選考を進める",
    );

    const resolver = createEnvironmentResolver({
      environmentIdOf: () => Result.succeed("env-1"),
      getEnvironment: () =>
        Result.succeed({ directories: [cwd], description: "採用" }),
      home,
    });
    const before = resolver({ taskId: "t1" });
    expect(before.cwd).toBe(cwd);

    // フロントマターを変えずに本文だけ変えても basis が変わる
    writeFileSync(
      join(cwd, ".claude/skills/doc-screening/SKILL.md"),
      "---\nname: doc-screening\ndescription: 応募者の書類選考を進める\n---\n最初に必ず必須・歓迎要件の○・△・×表を作成する（改訂版）。",
    );
    const after = resolver({ taskId: "t1" });
    expect(after.prompt).toBe(before.prompt);
    expect(after.basis).not.toBe(before.basis);
  });

  test("canUseTool ガードは作業ディレクトリ・スキル配下の読み取りだけ許可し、変更・コマンド・外部サービス操作はすべて拒否する", async () => {
    const root = tree({
      "ws/.claude/skills/doc-screening/SKILL.md": "表を最初に作る",
      "home/.claude/skills/shared/SKILL.md": "共通手順",
      "outside/secret.txt": "機密",
    });
    const cwd = join(root, "ws");
    const home = join(root, "home");
    symlinkSync(join(root, "outside/secret.txt"), join(cwd, "escape-link.txt"));

    const canUseTool = createReadOnlyRecommendationCanUseTool({ cwd, home });
    const dummySignal = new AbortController().signal;
    const ctx = { signal: dummySignal, toolUseID: "tu-1", requestId: "req-1" };

    // 許可される読み取り
    expect(
      (
        await canUseTool(
          "Read",
          { file_path: ".claude/skills/doc-screening/SKILL.md" },
          ctx,
        )
      )?.behavior,
    ).toBe("allow");
    expect(
      (
        await canUseTool(
          "Read",
          { file_path: "~/.claude/skills/shared/SKILL.md" },
          ctx,
        )
      )?.behavior,
    ).toBe("allow");
    expect(
      (await canUseTool("Glob", { pattern: "**/*.md" }, ctx))?.behavior,
    ).toBe("allow");

    // 範囲外・シンボリックリンク脱出は拒否
    expect(
      (await canUseTool("Read", { file_path: "../outside/secret.txt" }, ctx))
        ?.behavior,
    ).toBe("deny");
    expect(
      (await canUseTool("Read", { file_path: "escape-link.txt" }, ctx))
        ?.behavior,
    ).toBe("deny");

    // 書き込み・コマンド・外部サービス系ツールはすべて拒否
    for (const forbidden of [
      "Write",
      "Edit",
      "Bash",
      "NotebookEdit",
      "WebFetch",
      "WebSearch",
      "mcp__slack__slack_send_message",
      "mcp__task__update_task",
    ]) {
      const decision = await canUseTool(forbidden, { file_path: "a.txt" }, ctx);
      expect(decision?.behavior).toBe("deny");
    }
  });

  test("Codex 向けの参照専用ツールはスキル本文を読み取れ、範囲外アクセスを拒否する", async () => {
    const root = tree({
      "ws/.agents/skills/doc-screening/SKILL.md":
        "必須・歓迎要件を○・△・×と根拠付きの表にする",
      "outside/secret.txt": "秘密",
    });
    const scope = { cwd: join(root, "ws"), home: join(root, "home") };
    const tools = createCodexRecommendationTools(scope);
    const readTool = tools.find((t) => t.name === "recommendation_read_file");
    const listTool = tools.find(
      (t) => t.name === "recommendation_list_directory",
    );
    expect(readTool).toBeDefined();
    expect(listTool).toBeDefined();

    const readOk = await readTool?.run({
      path: ".agents/skills/doc-screening/SKILL.md",
    });
    expect(readOk?.isError).toBe(false);
    expect(readOk?.text).toContain("○・△・×と根拠付きの表");

    const readOutside = await readTool?.run({ path: "../outside/secret.txt" });
    expect(readOutside?.isError).toBe(true);

    expect(
      await readRecommendationFile(
        scope,
        ".agents/skills/doc-screening/SKILL.md",
      ),
    ).toContain("必須・歓迎要件");
    expect(await listRecommendationDirectory(scope, ".agents/skills")).toEqual([
      "doc-screening/",
    ]);
  });

  test("parseRecommendations はツール呼び出し前後の前置きに波括弧があっても末尾の JSON を解釈できる", () => {
    const output = [
      "まず {doc-screening} のスキルを確認しました。",
      "```json",
      JSON.stringify({
        actions: [
          {
            title: "必須・歓迎要件の○・△・×表を作成する",
            prompt:
              "求人の必須・歓迎要件を1行ずつ並べ、○・△・×と根拠の表を作成してください。",
            reason: "書類選考スキルの最初の手順に沿うため。",
          },
        ],
      }),
      "```",
    ].join("\n");
    const parsed = parseRecommendations(output);
    expect(parsed).toEqual([
      {
        title: "必須・歓迎要件の○・△・×表を作成する",
        prompt:
          "求人の必須・歓迎要件を1行ずつ並べ、○・△・×と根拠の表を作成してください。",
        reason: "書類選考スキルの最初の手順に沿うため。",
      },
    ]);
  });

  test("startWithRecommendation はスキル手順を反映した 1 件目の依頼本文を新しいスレッドの最初のメッセージとして送る", async () => {
    const sentPrompts: string[] = [];
    const started = await startWithRecommendation({
      generate: async () =>
        Result.succeed([
          {
            id: "a1",
            title: "必須・歓迎要件の○・△・×表を作成する",
            prompt:
              "求人の必須・歓迎要件を○・△・×と根拠付きの表にするところから始めてください。",
            reason: "書類選考スキルの手順に従うため。",
          },
        ]),
      startChat: (prompt) => {
        sentPrompts.push(prompt);
        return Result.succeed({ chatId: "chat-1" });
      },
    });
    expect(Result.isSuccess(started)).toBe(true);
    expect(sentPrompts).toEqual([
      "求人の必須・歓迎要件を○・△・×と根拠付きの表にするところから始めてください。",
    ]);
  });
});
