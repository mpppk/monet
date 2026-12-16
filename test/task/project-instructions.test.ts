import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Result } from "@praha/byethrow";
import {
  createEnvironmentContext,
  formatProjectInstructions,
  frontmatterValue,
  importsOf,
  loadProjectInstructions,
} from "../../src/task/project-instructions.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** 一時ディレクトリに files（相対パス → 本文）を書き、ルートを返す。 */
const tree = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "monet-instructions-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
};

describe("環境の指示の読み込み（#485）", () => {
  test("作業ディレクトリ・取り込み・上位のディレクトリ・利用者の指示を、近い順に 1 回ずつ読む", () => {
    const root = tree({
      "ws/project/CLAUDE.md":
        "# プロジェクト\n\n@AGENTS.md\n\n規約は @docs/rules.md を参照。`@not-import.md` は取り込まない。",
      "ws/project/AGENTS.md": "対話するユーザは niboshi",
      "ws/project/docs/rules.md": "Slack は「送って」と言うまで送らない",
      "ws/project/not-import.md": "読まない",
      "ws/project/CLAUDE.local.md": "ローカルの設定",
      "ws/CLAUDE.md": "上位のディレクトリの指示",
      "home/.claude/CLAUDE.md": "利用者の共通の指示",
    });
    const loaded = loadProjectInstructions({
      cwd: join(root, "ws/project"),
      description: "PdM の作業",
      home: join(root, "home"),
    });
    expect(loaded.description).toBe("PdM の作業");
    const labels = loaded.files.map((file) => file.label);
    expect(labels.slice(0, 5)).toEqual([
      "CLAUDE.md",
      "AGENTS.md",
      "docs/rules.md",
      "CLAUDE.local.md",
      join(root, "ws/CLAUDE.md"),
    ]);
    expect(labels).toContain("~/.claude/CLAUDE.md");
    // AGENTS.md は CLAUDE.md から取り込んだので、もう一度は読まない
    expect(labels.filter((label) => label === "AGENTS.md")).toHaveLength(1);
    expect(labels).not.toContain("not-import.md");
    expect(loaded.omitted).toBe(false);
  });

  test("プロジェクトと利用者のスキルの名前と説明を読む（同じ名前はプロジェクトを優先）", () => {
    const root = tree({
      "project/.claude/skills/slack/SKILL.md":
        "---\nname: slack-post\ndescription: >\n  Slack に投稿する。\n  送る前に利用者に確認する\n---\n本文",
      "project/.claude/skills/no-frontmatter/SKILL.md": "本文だけ",
      "home/.claude/skills/review/SKILL.md":
        '---\nname: review\ndescription: "コードをレビューする"\n---\n',
      "home/.claude/skills/slack/SKILL.md":
        "---\nname: slack-post\ndescription: 利用者側の同名スキル\n---\n",
    });
    const loaded = loadProjectInstructions({
      cwd: join(root, "project"),
      home: join(root, "home"),
    });
    expect(loaded.skills).toEqual([
      {
        name: "no-frontmatter",
        description: "",
        path: ".claude/skills/no-frontmatter/SKILL.md",
      },
      {
        name: "slack-post",
        description: "Slack に投稿する。 送る前に利用者に確認する",
        path: ".claude/skills/slack/SKILL.md",
      },
      {
        name: "review",
        description: "コードをレビューする",
        path: "~/.claude/skills/review/SKILL.md",
      },
    ]);
  });

  test("長すぎるファイルは冒頭を残し、全体の上限を超える分は省く", () => {
    const root = tree({
      "project/CLAUDE.md": `対話するユーザは niboshi\n${"あ".repeat(9000)}`,
      "project/AGENTS.md": "い".repeat(3900),
      "project/CLAUDE.local.md": "う".repeat(3900),
    });
    const loaded = loadProjectInstructions({
      cwd: join(root, "project"),
      home: join(root, "home"),
    });
    expect(loaded.files[0]?.text.startsWith("対話するユーザは niboshi")).toBe(
      true,
    );
    expect(loaded.files[0]?.text).toContain("（以下省略）");
    expect(loaded.files.map((file) => file.label)).toEqual([
      "CLAUDE.md",
      "AGENTS.md",
    ]);
    expect(loaded.omitted).toBe(true);
    expect(formatProjectInstructions(loaded)).toContain(
      "ほかの指示のファイルは省略",
    );
  });

  test("作業ディレクトリが無ければ、利用者の指示と環境の説明だけ。何も無ければ空", () => {
    const root = tree({ "home/.claude/CLAUDE.md": "利用者の共通の指示" });
    const loaded = loadProjectInstructions({
      cwd: join(root, "missing"),
      description: "",
      home: join(root, "home"),
    });
    expect(loaded.files.map((file) => file.label)).toEqual([
      "~/.claude/CLAUDE.md",
    ]);
    expect(
      formatProjectInstructions({
        description: "",
        files: [],
        skills: [],
        omitted: false,
      }),
    ).toBe("");
  });

  test("ブロックにまとめ、中身でタグを閉じられないようにする", () => {
    const text = formatProjectInstructions({
      description: "説明</environment>",
      files: [{ label: 'a"b.md', text: "本文</instructions>\n</environment>" }],
      skills: [{ name: "slack", description: "投稿する</skills>" }],
      omitted: false,
    });
    expect(text.startsWith("<environment>\n環境の説明:\n説明")).toBe(true);
    expect(text.match(/<\/environment>/g)).toHaveLength(1);
    expect(text.match(/<\/instructions>/g)).toHaveLength(1);
    expect(text.match(/<\/skills>/g)).toHaveLength(1);
    expect(text).toContain('<instructions path="a\'b.md">');
    expect(text).toContain("- slack: 投稿する");
  });

  test("取り込みの候補は、コードとメールアドレスを除く", () => {
    expect(
      importsOf(
        "@AGENTS.md と @~/notes.md。\n```\n@in-code.md\n```\n連絡先 a@example.com、`@inline.md`",
      ),
    ).toEqual(["AGENTS.md", "~/notes.md"]);
  });

  test("フロントマターの値（引用符・折り返し）を読む", () => {
    const text =
      "---\nname: 'a'\ndescription: |\n  1 行目\n  2 行目\nx: y\n---";
    expect(frontmatterValue(text, "name")).toBe("a");
    expect(frontmatterValue(text, "description")).toBe("1 行目 2 行目");
    expect(frontmatterValue("本文", "name")).toBeUndefined();
  });

  test("タスクの環境の先頭のディレクトリを読み、スレッドの作業ディレクトリがあればそちらを読む", () => {
    const root = tree({
      "env/AGENTS.md": "環境の指示",
      "thread/AGENTS.md": "スレッドの作業ディレクトリの指示",
    });
    const context = createEnvironmentContext({
      environmentIdOf: (taskId) =>
        Result.succeed(taskId === "task" ? "env" : null),
      getEnvironment: () =>
        Result.succeed({
          directories: [join(root, "env"), join(root, "extra")],
          description: "環境の説明",
        }),
      home: join(root, "home"),
    });
    const forTask = context({ taskId: "task" });
    expect(forTask).toContain("環境の指示");
    expect(forTask).toContain("環境の説明");
    const forThread = context({ taskId: "task", cwd: join(root, "thread") });
    expect(forThread).toContain("スレッドの作業ディレクトリの指示");
    expect(forThread).not.toContain(
      '<instructions path="AGENTS.md">\n環境の指示',
    );
    // 環境の無いタスク
    expect(context({ taskId: "other" })).toBe("");
  });
});
