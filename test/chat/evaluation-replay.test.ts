import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { z } from "zod";
import {
  type EvaluationContent,
  type EvaluationSnapshot,
  redactEvaluationCase,
} from "../../src/chat/evaluation-cases.ts";
import {
  customEvaluationInput,
  customizeEvaluation,
  toolRequirements,
} from "../../src/chat/evaluation-input.ts";
import {
  checkRequiredTools,
  createEvaluationToolServers,
  type EvaluationCall,
  evaluationReplayPrompt,
  readEvaluationFile,
  recordedEvaluationTools,
} from "../../src/chat/evaluation-replay.ts";
import { createEvaluationRuns } from "../../src/chat/evaluation-runs.ts";
import { selectEvaluationContent } from "../../src/chat/evaluation-selection.ts";
import { extractSdkMcpToolDefinitions } from "../../src/chat/evaluation-tool-definitions.ts";
import { createEvaluationCaseRepository } from "../../src/db/evaluation-case-repository.ts";
import { createEvaluationRunRepository } from "../../src/db/evaluation-run-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { MIGRATIONS, runMigrations } from "../../src/db/migrate.ts";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";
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

test("評価セットの所属、環境の境界、採点設定と実行履歴（#902）", async () => {
  const { db, context, sqlite } = createTestContext();
  try {
    const repository = createEvaluationCaseRepository(db);
    const judges: string[] = [];
    const runs = createEvaluationRuns({
      repository: createEvaluationRunRepository(db),
      generate: async () => "人物A",
      judge: async (_, settings) => {
        judges.push(`${settings.judgeAgent}/${settings.judgeModel}`);
        return JSON.stringify({ passed: true, reason: "一致" });
      },
    });
    context.evaluationCases = {
      repository,
      runs,
      generateEntities: async () => "",
    };
    const api = createRouterClient(router, { context });
    const sets = api.evaluationSets;
    const env = Result.unwrap(
      context.environments.createEnvironment({
        name: "別の環境",
        directories: ["/tmp"],
      }),
    );
    const create = (name: string, environmentId: string | null = null) =>
      Result.unwrap(
        repository.create(environmentId, { name, expected: "氏名", snapshot }),
      );
    const a = create("対象"),
      b = create("対象外"),
      c = create("別環境", env.id);
    const environmentId = null;
    const first = await sets.create({ environmentId, settings: { name: "A" } });
    expect(first).toMatchObject({
      defaultRepeat: 3,
      judgeModel: "haiku",
      judgeAgent: "claude-code",
    });
    const { id } = await sets.create({
      environmentId,
      settings: { name: "B" },
    });
    await expect(
      sets.update({ id, settings: { name: "B", defaultRepeat: 11 } }),
    ).rejects.toThrow();
    await expect(
      sets.addCases({ id, caseIds: [a.id, c.id] }),
    ).rejects.toThrow();
    expect(
      (await sets.list({ environmentId })).find((s) => s.id === id)?.caseIds,
    ).toEqual([]);
    await sets.addCases({ id: first.id, caseIds: [a.id] });
    await sets.addCases({ id, caseIds: [a.id, b.id, a.id] });
    await sets.removeCases({ id, caseIds: [b.id] });
    expect((await sets.list({ environmentId })).map((s) => s.caseIds)).toEqual([
      [a.id],
      [a.id],
    ]);
    expect(await sets.list({ environmentId: env.id })).toEqual([]);
    await sets.update({
      id,
      settings: {
        name: "B2",
        description: "確認",
        judgeAgent: "codex",
        judgeModel: "test-model",
        defaultRepeat: 2,
      },
    });
    expect(await sets.run({ id })).toMatchObject({
      started: 1,
      busy: 0,
      unsupported: 0,
      batchId: expect.any(String),
      answerCalls: 2,
      judgeCalls: 2,
    });
    await waitFor(() => Result.unwrap(runs.list(a.id))[0]?.status === "done");
    expect(judges).toEqual(["codex/test-model", "codex/test-model"]);
    expect(Result.unwrap(runs.list(b.id))).toEqual([]);
    expect(Result.unwrap(runs.list(a.id))[0]).toMatchObject({
      requested: 2,
      judgeAgent: "codex",
      judgeModel: "test-model",
    });
    await sets.delete({ id });
    expect(Result.unwrap(repository.get(a.id))).toBeDefined();
    await sets.run({ id: first.id });
    await waitFor(() => judges.length === 5);
    expect(judges.slice(2)).toEqual(Array(3).fill("claude-code/haiku"));
    await api.evaluationCases.delete({
      id: a.id,
      environmentId,
      revision: a.updatedAt.getTime(),
    });
    expect((await sets.list({ environmentId }))[0]?.caseIds).toEqual([]);
  } finally {
    sqlite.close();
  }
});

test("0070 より前の評価履歴は Claude Code の Haiku として保持する", () => {
  const sqlite = new Database(":memory:");
  try {
    runMigrations(
      sqlite,
      MIGRATIONS.filter((m) => m.name < "0070"),
    );
    sqlite.exec(
      "INSERT INTO evaluation_cases(id,name,expected,snapshot,updated_at) VALUES('c','A','B','{}',1)",
    );
    sqlite.exec(
      "INSERT INTO evaluation_runs(id,case_id,expected,requested,attempts,status,created_at) VALUES('r','c','B',3,'[]','done',1)",
    );
    sqlite.query("UPDATE evaluation_runs SET attempts=?").run(
      JSON.stringify([
        { id: "old", answer: "例", passed: false, reason: "不足" },
        { id: "err", answer: "", error: "中断" },
      ]),
    );
    runMigrations(sqlite);
    expect(
      sqlite.query("SELECT passed,reason FROM evaluation_scores").get(),
    ).toEqual({ passed: 0, reason: "不足" });
    expect(
      sqlite
        .query("SELECT error FROM evaluation_attempts WHERE id='err'")
        .get(),
    ).toEqual({ error: "中断" });
    expect(sqlite.query("SELECT batch_id FROM evaluation_runs").get()).toEqual({
      batch_id: "r",
    });
    expect(
      sqlite
        .query(
          "SELECT judge_agent,judge_model,requested FROM evaluation_runs WHERE id='r'",
        )
        .get(),
    ).toEqual({
      judge_agent: "claude-code",
      judge_model: "haiku",
      requested: 3,
    });
    expect(runMigrations(sqlite)).toEqual([]);
  } finally {
    sqlite.close();
  }
});

test("評価の実行で版・試行・採点を保存し、前回の不合格とエラーだけを再実行する", async () => {
  const { db, context, sqlite } = createTestContext();
  const cwd = await mkdtemp(join(tmpdir(), "monet-version-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd });
    git("init", "-q");
    await writeFile(join(cwd, "file name"), "a");
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-qm",
      "initial",
    );
    await writeFile(join(cwd, "file name"), "b");
    await writeFile(join(cwd, "new"), "new");
    const repository = createEvaluationCaseRepository(db);
    const runs = createEvaluationRuns({
      repository: createEvaluationRunRepository(db),
      followup: async (_, session, model, question) =>
        [session, model, question].join("/"),
      generate: async (entry) => {
        if (entry.name === "error") throw new Error("error");
        return {
          sessionId: "test-session",
          text: entry.name,
          turns: 2,
          usage: {
            inputTokens: 8,
            outputTokens: 3,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            costUsd: null,
          },
          toolCalls: [
            {
              name: "Read",
              input: { file_path: "new" },
              output: "new",
            },
          ],
        };
      },
      judge: async (prompt) =>
        JSON.stringify({
          passed: JSON.parse(prompt).answer === "pass",
          reason: "テスト",
        }),
    });
    context.evaluationCases = {
      repository,
      runs,
      generateEntities: async () => "",
    };
    const api = createRouterClient(router, { context });
    const cases = ["pass", "fail", "error"].map((name, i) =>
      Result.unwrap(
        repository.create(null, {
          name,
          expected: name,
          snapshot: {
            ...snapshot,
            context: {
              ...snapshot.context,
              cwd,
              agent: i === 0 ? "claude-code" : i === 1 ? "codex" : "copilot",
            },
          },
        }),
      ),
    );
    const { id } = await api.evaluationSets.create({
      environmentId: null,
      settings: { name: "全件", defaultRepeat: 1 },
    });
    await api.evaluationSets.addCases({ id, caseIds: cases.map((c) => c.id) });
    expect((await api.evaluationSets.run({ id })).started).toBe(3);
    const list = () => Result.unwrap(runs.batches(null));
    await waitFor(() => list()[0]?.status === "done");
    expect(list()).toHaveLength(1);
    const batch = await api.evaluationBatches.get({ id: list()[0]?.id ?? "" });
    expect(batch.runs).toHaveLength(3);
    expect(batch.finishedAt).toBeInstanceOf(Date);
    const first = cases[0];
    if (!first) throw new Error();
    expect(batch.version[first.id]?.changes.map((c) => c.path).sort()).toEqual([
      "file name",
      "new",
    ]);
    expect(batch.version[first.id]?.changes[0]?.hash).toMatch(
      /^[a-f0-9]{40,64}$/,
    );
    expect(batch.caseRevisions[0]?.expectedHash).toHaveLength(64);
    const trial = batch.runs.find((r) => r.caseId === first.id)?.trials[0];
    expect(trial?.attempt).toMatchObject({
      turns: 2,
      usage: { inputTokens: 8, costUsd: null },
      answer: "pass",
    });
    expect(trial?.attempt.toolCalls[0]?.name).toBe("Read");
    expect(trial?.attempt.durationMs).toBeGreaterThanOrEqual(0);
    expect(trial?.score?.passed).toBe(true);
    if (!trial || !cases[1]) throw new Error();
    const ask = {
      caseId: first.id,
      attemptId: trial.attempt.id,
      question: "理由は？",
    };
    expect(await api.evaluationCases.ask(ask)).toEqual([
      {
        question: ask.question,
        answer: `test-session/${first.snapshot.context.model}/理由は？`,
      },
    ]);
    await expect(
      api.evaluationCases.ask({ ...ask, caseId: cases[1].id }),
    ).rejects.toThrow();
    const other = batch.runs.find((r) => r.caseId === cases[1]?.id)?.trials[0];
    if (!other) throw new Error();
    await expect(
      api.evaluationCases.ask({
        ...ask,
        caseId: cases[1].id,
        attemptId: other.attempt.id,
      }),
    ).rejects.toThrow();
    expect((await api.evaluationSets.failed({ id })).sort()).toEqual(
      cases
        .slice(1)
        .map((c) => c.id)
        .sort(),
    );
    expect(
      (await api.evaluationSets.run({ id, failedOnly: true })).started,
    ).toBe(2);
    await waitFor(() => list()[0]?.status === "done");
    expect(list()).toHaveLength(2);
    expect(Result.unwrap(runs.list(first.id))).toHaveLength(1);
  } finally {
    sqlite.close();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("回答候補を並行実行して候補順で保存し、利用枠に達したら中断する", async () => {
  const { db } = Result.unwrap(openDatabase(":memory:"));
  const repository = createEvaluationCaseRepository(db);
  const entry = Result.unwrap(
    repository.create(null, { name: "担当者", expected: "氏名", snapshot }),
  );
  const judge = { judgeAgent: "claude-code" as const, judgeModel: "haiku" };
  const set = Result.unwrap(
    repository.sets.create({
      name: "候補",
      description: "",
      environmentId: null,
      ...judge,
      defaultRepeat: 1,
      plan: {
        candidates: [
          { agent: "claude-code", model: "sonnet", effort: "default" },
          { agent: "codex", model: "gpt-test", effort: "high" },
        ],
        minRate: null,
        concurrency: 2,
      },
    }),
  );
  let calls = 0,
    active = 0,
    peak = 0;
  const runs = createEvaluationRuns({
    repository: createEvaluationRunRepository(db),
    generate: async (e, _, effort) => {
      calls++;
      active++;
      peak = Math.max(peak, active);
      if (calls > 2) throw new Error("HTTP 429");
      if (e.snapshot.context.agent === "claude-code") await Bun.sleep(25);
      active--;
      return [e.snapshot.context.agent, e.snapshot.context.model, effort].join(
        "/",
      );
    },
    judge: async () => JSON.stringify({ passed: true, reason: "一致" }),
  });
  const start = (concurrency: number) =>
    Result.unwrap(
      runs.startMany([{ entry, cwd: "." }], 1, judge, {
        ...set,
        plan: { ...set.plan, concurrency },
      }),
    )[0];
  const first = start(2);
  if (!first?.batchId) throw new Error();
  await waitFor(
    () => Result.unwrap(runs.list(entry.id))[0]?.status === "done",
    3000,
  );
  expect(peak).toBe(2);
  const batch = Result.unwrap(runs.batch(first.batchId));
  expect(batch?.runs[0]?.trials.map((t) => t.attempt.answer)).toEqual([
    "claude-code/sonnet/default",
    "codex/gpt-test/high",
  ]);
  expect(batch?.settings.plan).toEqual(set.plan);
  expect(Result.unwrap(repository.get(entry.id))?.snapshot.context.model).toBe(
    "haiku",
  );
  const last = start(1);
  if (!last?.batchId) throw new Error();
  await waitFor(
    () => Result.unwrap(runs.list(entry.id))[0]?.status === "interrupted",
    3000,
  );
  expect(calls).toBe(3);
  expect(Result.unwrap(runs.batch(last.batchId))?.status).toBe("interrupted");
});

test("同じ回答でも試行の成功記録と LLM の両方が合格に必要 (#944)", async () => {
  const { db } = Result.unwrap(openDatabase(":memory:"));
  const read = { name: "read_file", input: { path: "AGENTS.md" } };
  const lookup = {
    name: "external.lookup",
    input: { active: true, organization: "会社A" },
  };
  const directLookup = {
    name: lookup.name,
    input: { organization: "会社A", active: true },
  };
  const entry = Result.unwrap(
    createEvaluationCaseRepository(db).create(null, {
      name: "検証",
      expected: "氏名",
      snapshot: { ...snapshot, requiredTools: [read, lookup] },
    }),
  );
  const calls = [
    [read, directLookup],
    [read],
    [{ ...read, input: { path: "README.md" } }, directLookup],
    [{ ...read, error: true }, directLookup],
    [read, directLookup],
  ];
  let i = 0;
  const runs = createEvaluationRuns({
    repository: createEvaluationRunRepository(db),
    generate: async () => ({
      text: "人物A",
      turns: 1,
      usage: null,
      toolCalls: calls[i++] ?? [],
    }),
    judge: async () => JSON.stringify({ passed: i !== 5, reason: "氏名" }),
  });
  Result.unwrap(runs.start(entry, ".", 5));
  await waitFor(() => Result.unwrap(runs.list(entry.id))[0]?.status === "done");
  const attempts = Result.unwrap(runs.list(entry.id))[0]?.attempts;
  expect(attempts?.map((a) => "passed" in a && a.passed)).toEqual([
    true,
    false,
    false,
    false,
    false,
  ]);
  expect(attempts?.[1]).toMatchObject({
    llmPassed: true,
    toolChecks: [
      { passed: true },
      { passed: false, reason: "呼び出されませんでした。" },
    ],
  });
  expect(attempts?.[2]).toMatchObject({
    toolChecks: [{ reason: "入力が一致しません。" }, { passed: true }],
  });
  expect(attempts?.[3]).toMatchObject({
    toolChecks: [
      { reason: "呼び出しがエラーになりました。" },
      { passed: true },
    ],
  });
});

test("共通評価器の版を固定し、再採点は回答と最初の判定を変えない (#949)", async () => {
  const { db } = Result.unwrap(openDatabase(":memory:"));
  const cases = createEvaluationCaseRepository(db);
  const entry = Result.unwrap(
    cases.create(null, { name: "確認", expected: "氏名", snapshot }),
  );
  const repository = createEvaluationRunRepository(db);
  let calls = 0;
  const prompts: string[] = [];
  const runs = createEvaluationRuns({
    repository,
    generate: async () => {
      calls++;
      return {
        text: '{"name":"人物A"}',
        turns: 1,
        usage: null,
        toolCalls: [{ name: "Read", input: { path: "test" } }],
      };
    },
    judge: async (prompt) => {
      prompts.push(prompt);
      return JSON.stringify({ passed: true, reason: "一致" });
    },
  });
  const config = {
    name: "敬称",
    description: "",
    enabled: true,
    rule: { kind: "contains" as const, text: "様" },
  };
  const initial = Result.unwrap(runs.saveEvaluator(null, config));
  const ai = Result.unwrap(
    runs.saveEvaluator(null, {
      ...config,
      name: "個人名",
      rule: { kind: "judge", instruction: "氏名を確認" },
    }),
  );
  const json = Result.unwrap(
    runs.saveEvaluator(null, {
      ...config,
      rule: { kind: "json", keys: ["name"] },
    }),
  );
  const tools = Result.unwrap(
    runs.saveEvaluator(null, {
      ...config,
      rule: {
        kind: "tools",
        requirements: [{ name: "Read", input: { path: "test" } }],
      },
    }),
  );
  const settings = { judgeAgent: "claude-code" as const, judgeModel: "haiku" };
  const plan = {
    candidates: [],
    minRate: null,
    concurrency: 1,
    evaluatorIds: [initial.id, ai.id, json.id, tools.id],
  };
  for (const name of ["顧客対応", "返信"]) {
    const set = Result.unwrap(
      cases.sets.create({
        name,
        environmentId: null,
        description: "",
        defaultRepeat: 1,
        ...settings,
        plan,
      }),
    );
    Result.unwrap(runs.startMany([{ entry, cwd: "." }], 1, settings, set));
    await waitFor(() =>
      Result.unwrap(runs.list(entry.id)).every((r) => r.status === "done"),
    );
  }
  expect(calls).toBe(2);
  expect(prompts.filter((p) => p.includes("氏名を確認"))).toHaveLength(2);
  const trials = Result.unwrap(runs.trialDetails(entry.id));
  expect(trials).toHaveLength(2);
  const trial = trials[0];
  if (!trial) throw new Error();
  expect(trial.grades).toHaveLength(4);
  expect(
    trial.grades.filter((g) => !g.passed).map((g) => g.evaluator.id),
  ).toEqual([initial.id]);
  const updated = Result.unwrap(
    runs.saveEvaluator(
      null,
      { ...config, rule: { kind: "contains", text: "人物A" } },
      initial,
    ),
  );
  expect(updated.version).toBe(2);
  const grades = await runs.rescore(entry, trial.id, initial.id);
  expect(grades?.at(-1)).toMatchObject({
    passed: true,
    rescored: true,
    evaluator: { version: 2 },
  });
  expect(grades?.slice(0, 4)).toEqual(trial.grades);
  expect(calls).toBe(2);
  expect(Result.unwrap(runs.list(entry.id))[0]?.attempts[0]).toMatchObject({
    passed: false,
    llmPassed: true,
  });
  Result.unwrap(
    runs.saveEvaluator(null, { ...config, enabled: false }, updated),
  );
  expect(await runs.rescore(entry, trial.id, initial.id)).toBeUndefined();
});

test("元のツールを元の名前・説明・入力形式で渡し、recorded_result を出さない (#960)", async () => {
  const sourceServer = createSdkMcpServer({
    name: "task",
    tools: [
      tool(
        "list_tasks",
        "会社Aのタスクを一覧する",
        { status: z.string().describe("状態") },
        async () => ({ content: [{ type: "text", text: "real" }] }),
      ),
    ],
  });
  const extracted = await extractSdkMcpToolDefinitions({ task: sourceServer });
  expect(extracted).toEqual([
    {
      name: "mcp__task__list_tasks",
      description: "会社Aのタスクを一覧する",
      inputSchema: expect.objectContaining({
        type: "object",
        properties: expect.objectContaining({
          status: expect.objectContaining({ type: "string" }),
        }),
      }),
    },
  ]);

  const rawContent: EvaluationContent = {
    name: "ツール定義の保持",
    expected: "結果を使う",
    snapshot: {
      ...snapshot,
      originalAnswer: [
        {
          role: "assistant" as const,
          text: "",
          tools: [
            {
              toolName: "mcp__task__list_tasks",
              input: { status: "open" },
              output: [{ id: "t1" }],
            },
            {
              toolName: "WebSearch",
              input: { query: "会社A" },
              output: "検索結果",
            },
            {
              toolName: "external.lookup",
              input: { organization: "会社A", active: true },
              output: { owner: "人物A" },
            },
          ],
        },
      ],
      context: {
        ...snapshot.context,
        tools: ["mcp__task__list_tasks", "WebSearch", "external.lookup"],
        toolDefinitions: extracted,
      },
    },
  };
  const redacted = redactEvaluationCase(rawContent, [
    { original: "会社A", dummy: "ダミー社" },
  ]);
  expect(redacted.snapshot.context.toolDefinitions?.[0]?.description).toBe(
    "ダミー社のタスクを一覧する",
  );

  const calls: EvaluationCall[] = [];
  const { mcpServers, toolAliases, allowedTools } = createEvaluationToolServers(
    process.cwd(),
    redacted.snapshot,
    calls,
  );
  expect(Object.keys(mcpServers).sort()).toEqual(["evaluation", "task"]);
  expect(toolAliases).toEqual({
    WebSearch: "mcp__evaluation__WebSearch",
    "external.lookup": "mcp__evaluation__external_lookup",
  });
  expect(allowedTools.has("mcp__evaluation__recorded_result")).toBe(false);
  expect(allowedTools.has("mcp__task__list_tasks")).toBe(true);
  expect(allowedTools.has("mcp__evaluation__WebSearch")).toBe(true);

  const connect = async (serverName: string) => {
    const server = mcpServers[serverName];
    if (!server) throw new Error(`missing ${serverName}`);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.instance.connect(st);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(ct);
    return {
      client,
      close: async () => {
        await client.close();
        await server.instance.close();
      },
    };
  };

  const taskConn = await connect("task");
  const evalConn = await connect("evaluation");
  try {
    const taskTools = await taskConn.client.listTools();
    expect(taskTools.tools.map((t) => t.name)).toEqual(["list_tasks"]);
    expect(taskTools.tools[0]?.description).toBe("ダミー社のタスクを一覧する");
    expect(taskTools.tools[0]?.inputSchema).toMatchObject({
      type: "object",
      properties: { status: { type: "string" } },
    });

    const evalTools = await evalConn.client.listTools();
    expect(evalTools.tools.map((t) => t.name)).toEqual([
      "read_file",
      "list_directory",
      "WebSearch",
      "external_lookup",
    ]);
    // 定義未保存のツールも記録済みの入力からスキーマを補完する（既存ケース互換）
    const legacy = evalTools.tools.find((t) => t.name === "external_lookup");
    expect(legacy?.inputSchema).toMatchObject({
      type: "object",
      properties: {
        organization: { type: "string" },
        active: { type: "boolean" },
      },
      additionalProperties: true,
    });

    const okMcp = await taskConn.client.callTool({
      name: "list_tasks",
      arguments: { status: "open" },
    });
    expect(okMcp.isError).toBe(false);
    expect(okMcp.content).toEqual([{ type: "text", text: '[{"id":"t1"}]' }]);

    const missMcp = await taskConn.client.callTool({
      name: "list_tasks",
      arguments: { status: "closed" },
    });
    expect(missMcp.isError).toBe(true);

    const okWeb = await evalConn.client.callTool({
      name: "WebSearch",
      arguments: { query: "ダミー社" },
    });
    expect(okWeb.isError).toBe(false);
    expect(okWeb.content).toEqual([{ type: "text", text: '"検索結果"' }]);

    const okLegacy = await evalConn.client.callTool({
      name: "external_lookup",
      arguments: { active: true, organization: "ダミー社" },
    });
    expect(okLegacy.isError).toBe(false);
    expect(okLegacy.content).toEqual([
      { type: "text", text: '{"owner":"人物A"}' },
    ]);

    // ログには元のツール名（サニタイズ前）が記録される
    expect(calls.map((c) => [c.name, c.error])).toEqual([
      ["mcp__task__list_tasks", false],
      ["mcp__task__list_tasks", true],
      ["WebSearch", false],
      ["external.lookup", false],
    ]);
  } finally {
    await taskConn.close();
    await evalConn.close();
  }
});

test("ツールの記録を名前だけ・一部の項目だけで照合でき、完全一致を優先する (#961)", async () => {
  const mixed: EvaluationSnapshot = {
    ...snapshot,
    originalAnswer: [
      {
        role: "assistant",
        text: "",
        tools: [
          {
            toolName: "WebSearch",
            match: "name",
            output: "名前一致1",
          },
          {
            toolName: "WebSearch",
            input: { query: "monet", allowed_domains: ["example.com"] },
            match: "fields",
            matchFields: ["query"],
            output: "項目一致",
          },
          {
            toolName: "WebSearch",
            input: { query: "monet", allowed_domains: ["example.com"] },
            output: "完全一致",
          },
          {
            toolName: "WebSearch",
            match: "name",
            output: "名前一致2",
          },
          {
            toolName: "Read",
            input: { file_path: "AGENTS.md", limit: 20, meta: { env: "prod" } },
            match: "fields",
            matchFields: ["file_path", "meta.env"],
            output: "AGENTS本文",
          },
        ],
      },
    ],
    context: {
      ...snapshot.context,
      tools: ["WebSearch", "Read"],
    },
  };

  const lookup = recordedEvaluationTools(mixed);
  // 完全一致 > 一部の項目だけ > 名前だけ の順で返り、同じ優先度では記録順
  expect(
    lookup("WebSearch", { query: "monet", allowed_domains: ["example.com"] })
      ?.text,
  ).toBe('"完全一致"');
  expect(
    lookup("WebSearch", { query: "monet", allowed_domains: ["other.org"] })
      ?.text,
  ).toBe('"項目一致"');
  expect(lookup("WebSearch", { query: "別の検索語" })?.text).toBe(
    '"名前一致1"',
  );
  expect(lookup("WebSearch", { query: "さらに別の検索語" })?.text).toBe(
    '"名前一致2"',
  );
  expect(lookup("WebSearch", { query: "もう無い" })).toBeUndefined();

  // 一部の項目だけ: 指定した項目が一致すれば他の項目が違っても返る
  expect(
    lookup("Read", {
      file_path: "AGENTS.md",
      limit: 100,
      offset: 5,
      meta: { env: "prod", extra: true },
    })?.text,
  ).toBe('"AGENTS本文"');
  // 指定項目が違えば返らない
  const lookup2 = recordedEvaluationTools(mixed);
  expect(
    lookup2("Read", { file_path: "README.md", meta: { env: "prod" } }),
  ).toBeUndefined();
  expect(
    lookup2("Read", { file_path: "AGENTS.md", meta: { env: "dev" } }),
  ).toBeUndefined();

  // #960 の評価用ツール経由でも同じ照合が動く
  const { mcpServers } = createEvaluationToolServers(process.cwd(), mixed);
  const evalServer = mcpServers.evaluation;
  if (!evalServer) throw new Error("missing evaluation server");
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await evalServer.instance.connect(st);
  const client = new Client({ name: "test-961", version: "1.0.0" });
  await client.connect(ct);
  try {
    const res = await client.callTool({
      name: "WebSearch",
      arguments: { query: "言い換えた検索語" },
    });
    expect(res.isError).toBe(false);
    expect(res.content).toEqual([{ type: "text", text: '"名前一致1"' }]);
  } finally {
    await client.close();
    await evalServer.instance.close();
  }
});

test("選択・手入力・匿名化・必須条件で照合方式を保持して判定できる (#961)", () => {
  // selection の toolMatches で既存記録に照合方式を設定し、scope で読み出せる
  const first = selectEvaluationContent(snapshot, {
    answerTools: [1, 2],
    toolMatches: [
      { scope: "answer", number: 1, match: "name" },
      {
        scope: "answer",
        number: 2,
        match: "fields",
        matchFields: ["organization"],
      },
    ],
  });
  expect(first.answerOptions[0]).toMatchObject({
    number: 1,
    name: "external.lookup",
    match: "exact",
    inputKeys: ["organization", "active"],
  });
  expect(first.snapshot.originalAnswer[0]?.tools[0]?.match).toBe("name");
  expect(first.snapshot.originalAnswer[0]?.tools[1]).toMatchObject({
    match: "fields",
    matchFields: ["organization"],
  });

  // toolMatches を省略した再選択では既存の照合設定を維持する
  const second = selectEvaluationContent(first.snapshot, {
    answerTools: [1, 2],
  });
  expect(second.answerOptions[0]?.match).toBe("name");
  expect(second.answerOptions[1]).toMatchObject({
    match: "fields",
    matchFields: ["organization"],
  });

  // 手入力のバリデーション
  expect(
    customEvaluationInput.safeParse({
      tools: [{ toolName: "WebSearch", match: "name", output: "ok" }],
    }).success,
  ).toBe(true);
  expect(
    customEvaluationInput.safeParse({
      tools: [
        { toolName: "WebSearch", match: "fields", input: {}, output: "ok" },
      ],
    }).success,
  ).toBe(false);
  expect(
    customEvaluationInput.safeParse({
      tools: [{ toolName: "WebSearch", output: "ok" }],
    }).success,
  ).toBe(false);

  const customized = customizeEvaluation(
    snapshot,
    customEvaluationInput.parse({
      tools: [
        { toolName: "WebSearch", match: "name", output: "検索結果" },
        {
          toolName: "Read",
          input: { 会社A_key: "値", limit: 10 },
          match: "fields",
          matchFields: ["会社A_key"],
          output: "本文",
        },
      ],
    }),
  );
  const redacted = redactEvaluationCase(
    {
      name: "確認",
      expected: "結果",
      snapshot: {
        ...customized,
        requiredTools: toolRequirements.parse([
          { name: "WebSearch", match: "name" },
          {
            name: "Read",
            input: { 会社A_key: "値" },
            match: "fields",
            matchFields: ["会社A_key"],
          },
        ]),
      },
    },
    [{ original: "会社A", dummy: "ダミー社" }],
  );
  const savedTools = redacted.snapshot.originalAnswer.flatMap((m) => m.tools);
  expect(savedTools[0]?.match).toBe("name");
  expect(savedTools[1]?.matchFields).toEqual(["ダミー社_key"]);
  expect(redacted.snapshot.requiredTools).toEqual([
    { name: "WebSearch", match: "name" },
    {
      name: "Read",
      input: { ダミー社_key: "値" },
      match: "fields",
      matchFields: ["ダミー社_key"],
    },
  ]);

  // 必須条件でも名前だけ・一部の項目だけを判定できる
  const checks = checkRequiredTools(redacted.snapshot.requiredTools ?? [], [
    { name: "WebSearch", input: { query: "何でもよい" } },
    { name: "Read", input: { ダミー社_key: "値", limit: 99 } },
  ]);
  expect(checks.map((c) => c.passed)).toEqual([true, true]);

  const failedChecks = checkRequiredTools(
    redacted.snapshot.requiredTools ?? [],
    [
      { name: "WebSearch", input: { query: "何でもよい" }, error: true },
      { name: "Read", input: { ダミー社_key: "別の値", limit: 99 } },
    ],
  );
  expect(failedChecks).toMatchObject([
    { passed: false, reason: "呼び出しがエラーになりました。" },
    { passed: false, reason: "指定した項目が一致しません。" },
  ]);
});
