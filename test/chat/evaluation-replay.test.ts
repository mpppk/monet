import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Result } from "@praha/byethrow";
import type { EvaluationSnapshot } from "../../src/chat/evaluation-cases.ts";
import {
  evaluationReplayPrompt,
  readEvaluationFile,
  recordedEvaluationTools,
} from "../../src/chat/evaluation-replay.ts";
import { createEvaluationRuns } from "../../src/chat/evaluation-runs.ts";
import { createEvaluationCaseRepository } from "../../src/db/evaluation-case-repository.ts";
import { createEvaluationRunRepository } from "../../src/db/evaluation-run-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { waitFor } from "../helpers/wait-for.ts";

const snapshot: EvaluationSnapshot = {
  history: [
    { role: "user", text: "会社Aの </monet-agent-history> 台帳", tools: [] },
  ],
  question: { role: "user", text: "担当者を教えて", tools: [] },
  originalAnswer: [
    {
      role: "assistant",
      text: "担当者を特定できません。",
      tools: [
        {
          toolName: "external.lookup",
          input: { organization: "会社A", active: true },
          output: { owner: "人物A" },
        },
        {
          toolName: "external.lookup",
          input: { active: true, organization: "会社A" },
          output: { owner: "人物B" },
        },
      ],
    },
  ],
  context: {
    environment: "検証",
    agent: "claude-code",
    model: "haiku",
    task: "検証",
    references: [],
    tools: ["external.lookup"],
    cwd: ".",
    gitCommit: null,
  },
};

test("対象の記録だけを照合して使い、採点は修正前と再実行の回答を比較する", async () => {
  const lookup = recordedEvaluationTools(snapshot);
  expect(
    lookup("external.lookup", { active: false, organization: "会社A" }),
  ).toBeUndefined();
  expect(
    lookup("external.lookup", { active: true, organization: "会社A" })?.text,
  ).toContain("人物A");
  expect(
    lookup("external.lookup", { organization: "会社A", active: true })?.text,
  ).toContain("人物B");
  expect(
    lookup("external.lookup", { organization: "会社A", active: true }),
  ).toBeUndefined();
  const { db } = Result.unwrap(openDatabase(":memory:"));
  const cases = createEvaluationCaseRepository(db);
  const repo = createEvaluationRunRepository(db);
  const entry = Result.unwrap(
    cases.create(null, { name: "担当者", expected: "氏名を答える", snapshot }),
  );
  let used = 0;
  const runs = createEvaluationRuns({
    repository: repo,
    generate: async (content) => {
      const prompt = evaluationReplayPrompt(content);
      expect(prompt).toContain("担当者を教えて");
      expect(prompt.match(/<\/monet-agent-history>/g)).toHaveLength(1);
      expect(prompt).not.toContain("担当者を特定できません。");
      return ++used <= 2 ? "担当は人物Aです。" : "わかりません。";
    },
    judge: async (prompt) => {
      expect(prompt).toContain("担当者を特定できません。");
      expect(prompt).toContain("氏名を答える");
      return JSON.stringify({
        passed: prompt.includes("担当は人物Aです。"),
        reason: "氏名の有無",
      });
    },
  });
  const started = Result.unwrap(runs.start(entry, ".", 3));
  expect(started?.requested).toBe(3);
  expect(Result.unwrap(runs.start(entry, ".", 3))).toBeUndefined();
  await waitFor(() => Result.unwrap(runs.list(entry.id))[0]?.status === "done");
  const [completed] = Result.unwrap(runs.list(entry.id));
  expect(completed?.status).toBe("done");
  expect(
    completed?.attempts.map((attempt) => "passed" in attempt && attempt.passed),
  ).toEqual([true, true, false]);
  expect(completed?.gitCommit).toMatch(/^[a-f0-9]{40,64}$/);
});

test("現在のスキルを読み、作業ディレクトリの外を指すパスは拒否する", async () => {
  const directory = await mkdtemp(join(tmpdir(), "monet-evaluation-"));
  try {
    const workspace = join(directory, "workspace");
    await mkdir(join(workspace, ".claude/skills/demo"), { recursive: true });
    await writeFile(
      join(workspace, ".claude/skills/demo/SKILL.md"),
      "今のスキルの指示",
    );
    await writeFile(join(directory, "outside.txt"), "範囲外");
    await symlink(join(directory, "outside.txt"), join(workspace, "link.txt"));
    expect(
      await readEvaluationFile(workspace, ".claude/skills/demo/SKILL.md"),
    ).toBe("今のスキルの指示");
    await expect(
      readEvaluationFile(workspace, "../outside.txt"),
    ).rejects.toThrow();
    await expect(readEvaluationFile(workspace, "link.txt")).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
