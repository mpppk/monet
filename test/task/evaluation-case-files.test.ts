import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Result } from "@praha/byethrow";
import {
  AUTO_ALLOWED_TOOLS,
  createApprovalBroker,
} from "../../src/chat/approval-broker.ts";
import { createEvaluationRuns } from "../../src/chat/evaluation-runs.ts";
import { createEvaluationCaseRepository } from "../../src/db/evaluation-case-repository.ts";
import { createEvaluationRunRepository } from "../../src/db/evaluation-run-repository.ts";
import {
  createTaskToolServers,
  describeTaskToolApproval,
} from "../../src/task/chat-tools.ts";
import {
  EVALUATION_FILE_APPROVAL,
  TASK_TOOL_NAMES,
} from "../../src/task/tool-names.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

test("MCP: 環境を明示したファイル保存、実際の文字数、内容変更・不正ファイル拒否", async () => {
  const { context, db, sqlite } = createTestContext();
  const dir = await mkdtemp(
    join(await realpath(tmpdir()), "monet-eval-fixtures-"),
  );
  const client = new Client({ name: "synthetic-fixture", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const repository = createEvaluationCaseRepository(db);
  try {
    const runs = createEvaluationRuns({
      repository: createEvaluationRunRepository(db),
      generate: async () => "synthetic answer",
      judge: async () =>
        JSON.stringify({ passed: false, reason: "synthetic reason" }),
    });
    context.evaluationCases = { repository, runs };
    const env = Result.unwrap(
      context.environments.createEnvironment({
        name: "fixture-env",
        directories: [dir],
      }),
    );
    const chat = Result.unwrap(context.chats.createChat({ cwd: dir }));
    const deps = {
      tasks: context.tasks,
      environments: context.environments,
      wiki: context.wiki,
      tags: context.tags,
      chats: context.chats,
      evaluationContext: () => context,
    };
    let approvalGranted = true;
    const approvals: Record<string, unknown>[] = [];
    const broker = createApprovalBroker({
      autoAllow: () => true,
      describe: describeTaskToolApproval(deps),
    });
    const request = broker.createCanUseTool(
      chat.id,
      (chunk) => {
        if (chunk.data.status !== "pending") return;
        expect(chunk.data.toolName).toBe(EVALUATION_FILE_APPROVAL);
        expect(chunk.data.detail).toContain("ファイルを読みます");
        approvals.push(chunk.data.input);
        broker.respond({
          chatId: chat.id,
          approvalId: chunk.data.approvalId,
          behavior: approvalGranted ? "allow" : "deny",
        });
      },
      { cwd: dir, additionalDirectories: [] },
    );
    const approvalContext = {
      signal: new AbortController().signal,
      toolUseID: "fixture",
      requestId: "fixture",
      suppressAlwaysAllowRule: true,
    };
    expect(
      await request(
        TASK_TOOL_NAMES.previewEvaluationCase,
        { question_file: join(dir, "question.txt") },
        approvalContext,
      ),
    ).toMatchObject({ behavior: "allow" });
    expect(approvals).toEqual([]);
    const server = createTaskToolServers(deps)({
      taskId: null,
      chatId: chat.id,
      confirmEvaluationFiles: async (input) => {
        return (
          (await request(EVALUATION_FILE_APPROVAL, input, approvalContext))
            ?.behavior === "allow"
        );
      },
    }).task;
    if (server?.type !== "sdk") throw new Error("SDK server unavailable");
    await server.instance.connect(st);
    await client.connect(ct);
    const invoke = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args });
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const response = await invoke(name, args);
      expect(response.isError).not.toBe(true);
      return JSON.parse(
        (response.content as { text: string }[])[0]?.text ?? "null",
      );
    };
    const fail = async (name: string, args: Record<string, unknown>) =>
      expect((await invoke(name, args)).isError).toBe(true);
    const question = join(dir, "question.txt"),
      expected = join(dir, "expected.txt");
    const binary = join(dir, "binary.dat"),
      huge = join(dir, "large.txt"),
      link = join(dir, "link.txt");
    const originalQuestion = "  合成質問\n次の行\n";
    const originalExpected = " 合格基準\n";
    await writeFile(question, originalQuestion);
    await writeFile(expected, originalExpected);
    await writeFile(binary, Buffer.from([0xff, 0, 2]));
    await writeFile(huge, "x".repeat(20001));
    await symlink(question, link);
    const input = {
      name: "fixture",
      environment_id: env.id,
      question_file: question,
      expected_file: expected,
    };
    const detail = describeTaskToolApproval(deps)(
      TASK_TOOL_NAMES.previewEvaluationCase,
      input,
    );
    expect(detail).toContain(question);
    expect(detail).toContain(expected);
    expect(
      describeTaskToolApproval(deps)(TASK_TOOL_NAMES.saveEvaluationCase, input),
    ).toContain(expected);
    expect(AUTO_ALLOWED_TOOLS.has(TASK_TOOL_NAMES.previewEvaluationCase)).toBe(
      false,
    );
    expect(AUTO_ALLOWED_TOOLS.has(TASK_TOOL_NAMES.saveEvaluationCase)).toBe(
      false,
    );
    await fail("preview_evaluation_case", {
      ...input,
      environment_id: "missing",
    });
    await fail("preview_evaluation_case", { ...input, question: "inline" });
    await fail("preview_evaluation_case", { ...input, expected: "inline" });
    for (const path of [dir, binary, huge, link, "relative.txt"])
      await fail("preview_evaluation_case", { ...input, expected_file: path });
    approvalGranted = false;
    await fail("preview_evaluation_case", input);
    approvalGranted = true;
    let preview = await call("preview_evaluation_case", input);
    expect(approvals.at(-1)).toMatchObject({
      operation: "preview",
      environment_id: env.id,
      question_file: question,
      expected_file: expected,
    });
    approvalGranted = false;
    await fail("save_evaluation_case", {
      ...input,
      ...preview,
      confirmed: true,
    });
    approvalGranted = true;
    expect(JSON.stringify(preview)).not.toContain(originalQuestion);
    const sameContent = join(dir, "same-content.txt");
    await writeFile(sameContent, originalExpected);
    await fail("save_evaluation_case", {
      ...input,
      ...preview,
      expected_file: sameContent,
      confirmed: true,
    });
    await writeFile(expected, "changed after preview");
    await fail("save_evaluation_case", {
      ...input,
      ...preview,
      confirmed: true,
    });
    expect(
      await call("list_evaluation_cases", { environment_id: env.id }),
    ).toEqual([]);
    await writeFile(expected, originalExpected);
    preview = await call("preview_evaluation_case", input);
    await fail("save_evaluation_case", {
      ...input,
      ...preview,
      confirmed: false,
    });
    const saved = await call("save_evaluation_case", {
      ...input,
      ...preview,
      confirmed: true,
    });
    expect(saved).toMatchObject({
      questionCharacters: [...originalQuestion].length,
      expectedCharacters: [...originalExpected].length,
    });
    expect(JSON.stringify(saved)).not.toContain("合成質問");
    expect(await call("list_evaluation_cases")).toEqual([]);
    expect(
      (await call("list_evaluation_cases", { environment_id: env.id }))[0].id,
    ).toBe(saved.id);
    expect(
      (await call("get_evaluation_case", { case_id: saved.id })).error,
    ).toBeDefined();
    const entry = await call("get_evaluation_case", {
      case_id: saved.id,
      environment_id: env.id,
    });
    expect(entry.snapshot.question.text).toBe(originalQuestion);
    expect(entry.expected).toBe(originalExpected);
    await fail("list_evaluation_cases", { environment_id: "missing" });
    const edit = {
      name: "edited",
      case_id: saved.id,
      environment_id: env.id,
      expected_file: expected,
    };
    await call("save_evaluation_case", {
      ...edit,
      ...(await call("preview_evaluation_case", edit)),
      confirmed: true,
    });
    expect(
      (
        await call("get_evaluation_case", {
          case_id: saved.id,
          environment_id: env.id,
        })
      ).name,
    ).toBe("edited");
    const set = await call("create_evaluation_set", {
      name: "fixture set",
      environment_id: env.id,
      repeat: 1,
      confirmed: true,
    });
    const setKey = { set_id: set.id, environment_id: env.id };
    await call("add_evaluation_set_cases", {
      ...setKey,
      case_ids: [saved.id],
      confirmed: true,
    });
    const plan = await call("preview_evaluation_set_run", setKey);
    const started = await call("run_evaluation_set", {
      ...setKey,
      fingerprint: plan.fingerprint,
      answer_calls: plan.answer_calls,
      judge_calls: plan.judge_calls,
      confirmed: true,
    });
    await waitFor(
      () => Result.unwrap(runs.batch(started.run_id))?.status === "done",
    );
    const result = await call("get_evaluation_run", {
      environment_id: env.id,
      run_id: started.run_id,
      case_id: saved.id,
    });
    expect(result.trials[0]).toMatchObject({
      passed: false,
      reason: "synthetic reason",
    });
    await call("remove_evaluation_set_cases", {
      ...setKey,
      case_ids: [saved.id],
      confirmed: true,
    });
    expect(
      (
        await call("get_evaluation_run", {
          environment_id: env.id,
          run_id: started.run_id,
        })
      ).completed_trials,
    ).toBe(1);
    const deleted = await call("delete_evaluation_case", {
      case_id: saved.id,
      name: "edited",
      environment_id: env.id,
      confirmed: true,
    });
    expect(deleted.id).toBe(saved.id);
    expect(
      await call("list_evaluation_cases", { environment_id: env.id }),
    ).toEqual([]);
    // Synthetic credential-like string must be redacted by the existing save API.
    await writeFile(
      question,
      "Authorization: Bearer synthetic_fixture_12345678901234567890",
    );
    const secret = await call("save_evaluation_case", {
      ...input,
      ...(await call("preview_evaluation_case", input)),
      confirmed: true,
    });
    expect(secret.redactedCount).toBeGreaterThan(0);
    const redacted = await call("get_evaluation_case", {
      case_id: secret.id,
      environment_id: env.id,
    });
    expect(redacted.snapshot.question.text).not.toContain(
      "synthetic_fixture_123",
    );
  } finally {
    await client.close();
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});
