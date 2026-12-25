import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Result } from "@praha/byethrow";
import { AUTO_ALLOWED_TOOLS } from "../../src/chat/approval-broker.ts";
import { createEvaluationRuns } from "../../src/chat/evaluation-runs.ts";
import { resolveEvaluationToolDefinitions } from "../../src/chat/evaluation-tool-definitions.ts";
import { createEvaluationCaseRepository } from "../../src/db/evaluation-case-repository.ts";
import { createEvaluationRunRepository } from "../../src/db/evaluation-run-repository.ts";
import { createTaskToolServers } from "../../src/task/chat-tools.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

test("MCP: 評価セットの環境境界、確認、試行数、開始・結果取得を共通サービスで処理する", async () => {
  const { context, db, sqlite } = createTestContext();
  const client = new Client({ name: "synthetic-fixture", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const repository = createEvaluationCaseRepository(db);
  const gate = Promise.withResolvers<void>();
  const used: string[] = [];
  let generated = 0;
  let judged = 0;
  try {
    const runs = createEvaluationRuns({
      repository: createEvaluationRunRepository(db),
      generate: async (_, cwd) => {
        used.push(cwd);
        generated++;
        await gate.promise;
        return "synthetic answer";
      },
      judge: async () => {
        judged++;
        return JSON.stringify({ passed: false, reason: "synthetic reason" });
      },
    });
    context.evaluationCases = Object.assign(
      { repository, runs },
      {
        generateEntities: async () => JSON.stringify({ entities: [] }),
      },
    );
    const env = Result.unwrap(
      context.environments.createEnvironment({
        name: "別環境",
        directories: ["/tmp", process.cwd()],
      }),
    );
    const chat = Result.unwrap(context.chats.createChat({ cwd: "/tmp" }));
    const snapshot = {
      history: [],
      question: {
        role: "user" as const,
        text: "synthetic question",
        tools: [],
      },
      originalAnswer: [
        { role: "assistant" as const, text: "reference", tools: [] },
      ],
      context: {
        environment: "fixture",
        agent: "claude-code" as const,
        model: "haiku",
        task: "fixture",
        references: [],
        tools: [],
        cwd: "/tmp",
        gitCommit: null,
      },
    };
    const entry = Result.unwrap(
      repository.create(null, {
        name: "fixture",
        expected: "expected",
        snapshot,
      }),
    );
    const foreign = Result.unwrap(
      repository.create(env.id, {
        name: "foreign",
        expected: "expected",
        snapshot,
      }),
    );
    const server = createTaskToolServers({
      tasks: context.tasks,
      environments: context.environments,
      wiki: context.wiki,
      tags: context.tags,
      chats: context.chats,
      evaluationContext: () => context,
    })({ taskId: null, chatId: chat.id }).task;
    if (server?.type !== "sdk") throw new Error("SDK server unavailable");
    await server.instance.connect(st);
    await client.connect(ct);
    const invoke = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args });
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const response = await invoke(name, args);
      expect(response.isError).not.toBe(true);
      const content = response.content as { text: string }[];
      return JSON.parse(content[0]?.text ?? "null");
    };
    const fail = async (name: string, args: Record<string, unknown>) =>
      expect((await invoke(name, args)).isError).toBe(true);
    const create = { name: "set", repeat: 2, confirmed: true };
    await fail("create_evaluation_set", { ...create, case_ids: [foreign.id] });
    expect(await call("list_evaluation_sets")).toEqual([]);
    const set = await call("create_evaluation_set", {
      ...create,
      case_ids: [entry.id],
    });
    const key = { set_id: set.id };
    expect((await call("get_evaluation_set", key)).cases).toEqual([
      { id: entry.id, name: entry.name },
    ]);
    await fail("get_evaluation_set", { ...key, environment_id: env.id });
    await fail("add_evaluation_set_cases", {
      ...key,
      case_ids: [foreign.id],
      confirmed: true,
    });
    const other = await call("create_evaluation_set", {
      ...create,
      name: "another",
      cwd: process.cwd(),
      case_ids: [foreign.id],
      environment_id: env.id,
    });
    expect(
      (await call("list_evaluation_sets")).map((row: { id: string }) => row.id),
    ).toEqual([set.id]);
    expect(
      (await call("list_evaluation_sets", { environment_id: env.id }))[0].id,
    ).toBe(other.id);
    await call("remove_evaluation_set_cases", {
      ...key,
      case_ids: [entry.id],
      confirmed: true,
    });
    expect(Result.unwrap(repository.get(entry.id))).not.toBeUndefined();
    await call("add_evaluation_set_cases", {
      ...key,
      case_ids: [entry.id],
      confirmed: true,
    });
    const preview = await call("preview_evaluation_set_run", key);
    expect(preview).toMatchObject({
      case_count: 1,
      answer_calls: 2,
      judge_calls: 2,
    });
    const approval = {
      ...key,
      fingerprint: preview.fingerprint,
      answer_calls: preview.answer_calls,
      judge_calls: preview.judge_calls,
      confirmed: true,
    };
    await fail("run_evaluation_set", { ...approval, answer_calls: 1 });
    await call("update_evaluation_set", { ...key, repeat: 3, confirmed: true });
    await fail("run_evaluation_set", approval);
    expect(generated).toBe(0);
    const fresh = await call("preview_evaluation_set_run", key);
    const started = await call("run_evaluation_set", {
      ...approval,
      fingerprint: fresh.fingerprint,
      answer_calls: 3,
      judge_calls: 3,
    });
    expect(started).toMatchObject({
      started: 1,
      answer_calls: 3,
      judge_calls: 3,
    });
    expect(
      (await call("get_evaluation_run", { run_id: started.run_id })).status,
    ).toBe("running");
    await fail("get_evaluation_run", {
      run_id: started.run_id,
      environment_id: env.id,
    });
    gate.resolve();
    await waitFor(
      () => Result.unwrap(runs.batch(started.run_id))?.status === "done",
    );
    expect(generated).toBe(3);
    expect(judged).toBe(3);
    const summary = await call("list_evaluation_runs", key);
    expect(summary.runs[0]).toMatchObject({
      status: "done",
      completed_trials: 3,
      pass_rate: 0,
      pass_k: 0,
    });
    const result = await call("get_evaluation_run", {
      run_id: started.run_id,
      case_id: entry.id,
    });
    expect(result.trials[0]).toMatchObject({
      reason: "synthetic reason",
      passed: false,
    });
    expect(result.trials[0]).not.toHaveProperty("answer");
    expect(result.trials[0]).not.toHaveProperty("tool_calls");
    const detailed = await call("get_evaluation_run", {
      run_id: started.run_id,
      case_id: entry.id,
      include_answer: true,
      include_tools: true,
    });
    expect(detailed.trials[0].answer).toBe("synthetic answer");
    expect(detailed.trials[0]).toHaveProperty("tool_calls");
    expect(
      await call("preview_evaluation_set_run", { ...key, failed_only: true }),
    ).toMatchObject({ case_count: 1, answer_calls: 3 });
    await fail("delete_evaluation_set", {
      ...key,
      name: "wrong",
      confirmed: true,
    });
    await call("delete_evaluation_set", {
      ...key,
      name: "set",
      confirmed: true,
    });
    expect(Result.unwrap(repository.get(entry.id))).not.toBeUndefined();
    expect(
      (await call("get_evaluation_run", { run_id: started.run_id }))
        .completed_trials,
    ).toBe(3);
    const missing = "/tmp/monet-missing-" + crypto.randomUUID();
    const gone = Result.unwrap(
      repository.create(env.id, {
        name: "gone",
        expected: "expected",
        snapshot: {
          ...snapshot,
          context: { ...snapshot.context, cwd: missing },
        },
      }),
    );
    const invalid = await call("create_evaluation_set", {
      ...create,
      environment_id: env.id,
      name: "missing",
      case_ids: [gone.id],
    });
    const rejected = await invoke("preview_evaluation_set_run", {
      environment_id: env.id,
      set_id: invalid.id,
    });
    expect(rejected.isError).toBe(true);
    expect(JSON.stringify(rejected.content)).toContain(missing);
    const scoped = { environment_id: env.id, set_id: other.id };
    const plan = await call("preview_evaluation_set_run", scoped);
    expect(plan.directories[foreign.id]).toBe(process.cwd());
    await fail("preview_evaluation_set_run", { ...scoped, cwd: "/" });
    await fail("update_evaluation_set", {
      ...scoped,
      cwd: "/",
      confirmed: true,
    });
    const once = { ...scoped, cwd: "/tmp" };
    const perRun = await call("preview_evaluation_set_run", once);
    expect(perRun.directories[foreign.id]).toBe("/tmp");
    const confirm = {
      ...once,
      confirmed: true,
      answer_calls: 2,
      judge_calls: 2,
    };
    await fail("run_evaluation_set", {
      ...confirm,
      fingerprint: plan.fingerprint,
    });
    expect(generated).toBe(3);
    for (const [options, preview, expected] of [
      [scoped, plan, process.cwd()],
      [once, perRun, "/tmp"],
    ] as const) {
      const run = await call("run_evaluation_set", {
        ...options,
        confirmed: true,
        answer_calls: 2,
        judge_calls: 2,
        fingerprint: preview.fingerprint,
      });
      await waitFor(
        () => Result.unwrap(runs.batch(run.run_id))?.status === "done",
      );
      expect(used.slice(-2)).toEqual([expected, expected]);
      const detail = await call("get_evaluation_run", {
        environment_id: env.id,
        run_id: run.run_id,
      });
      expect(detail.directories[foreign.id]).toBe(expected);
    }
    expect((await call("get_evaluation_set", scoped)).settings.cwd).toBe(
      process.cwd(),
    );
    await call("update_evaluation_set", {
      ...scoped,
      cwd: null,
      confirmed: true,
    });
    expect(
      (await call("preview_evaluation_set_run", scoped)).directories[
        foreign.id
      ],
    ).toBe("/tmp");
    expect(
      Result.unwrap(repository.get(foreign.id))?.snapshot.context.cwd,
    ).toBe("/tmp");
  } finally {
    gate.resolve();
    await client.close();
    sqlite.close();
  }
});

test("評価制御ツールは利用者確認と再実行隔離を維持する", () => {
  const names = [
    "create_evaluation_set",
    "run_evaluation_set",
    "delete_evaluation_set",
    "save_evaluation_case",
    "list_evaluation_sets",
    "get_evaluation_run",
  ];
  for (const name of names.slice(0, 4))
    expect(AUTO_ALLOWED_TOOLS.has(`mcp__task__${name}`)).toBe(false);
  for (const name of names.slice(4))
    expect(AUTO_ALLOWED_TOOLS.has(`mcp__task__${name}`)).toBe(true);
  const definitions = resolveEvaluationToolDefinitions({
    history: [{ tools: names.map((toolName) => ({ toolName })) }],
    originalAnswer: [
      {
        tools: names.map((toolName) => ({
          toolName: `mcp__task__${toolName}`,
        })),
      },
    ],
    context: { tools: ["Read", ...names] },
  });
  expect(definitions.map((row) => row.name)).toEqual(["Read"]);
});
