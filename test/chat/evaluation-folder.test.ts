import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { createEvaluationRuns } from "../../src/chat/evaluation-runs.ts";
import { createEvaluationCaseRepository } from "../../src/db/evaluation-case-repository.ts";
import { createEvaluationRunRepository } from "../../src/db/evaluation-run-repository.ts";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";

const settings = {
  name: "共有セット",
  description: "",
  judgeAgent: "claude-code" as const,
  judgeModel: "haiku",
  defaultRepeat: 1,
  plan: { candidates: [], minRate: null, concurrency: 1 },
};
const rule = {
  name: "評価器",
  description: "",
  enabled: true,
  rule: { kind: "contains", text: "回答" },
} as const;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

test("ローカルGitの評価フォルダで2セットの共有ID、再読込、版、履歴、競合、削除復元を保つ (#1124)", async () => {
  const { db, context, sqlite } = createTestContext();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "monet-folder-")));
  try {
    git(root, "init", "-q");
    const folder = join(root, "evaluations");
    mkdirSync(folder);
    const repo = createEvaluationCaseRepository(db);
    const runRepo = createEvaluationRunRepository(db);
    context.evaluationCases = {
      repository: repo,
      runs: createEvaluationRuns({
        repository: runRepo,
        generate: async () => "回答",
        judge: async () => JSON.stringify({ passed: true, reason: "合格" }),
      }),
    };
    const api = createRouterClient(router, { context });
    const env = Result.unwrap(
      context.environments.createEnvironment({
        name: "環境",
        directories: [root],
      }),
    );
    const scope = { environmentId: env.id };
    const other = Result.unwrap(
      context.environments.createEnvironment({
        name: "別環境",
        directories: [root],
      }),
    );
    const evaluation = Result.unwrap(runRepo.saveEvaluator(env.id, rule));
    if (!evaluation) throw new Error("fixture");
    const row = Result.unwrap(
      repo.create(env.id, {
        name: "評価ケース",
        expected: "回答\n",
        snapshot: {
          source: { chatId: "original-chat", answerId: "original-answer" },
          history: [],
          question: { role: "user", text: join(root, "README"), tools: [] },
          originalAnswer: [],
          context: {
            agent: "claude-code",
            model: "haiku",
            cwd: root,
            environment: env.name,
            gitCommit: "old",
            task: "",
            references: [],
            tools: [],
          },
        },
      }),
    );
    const a = await api.evaluationSets.create({
      ...scope,
      caseIds: [row.id],
      settings: {
        ...settings,
        plan: { ...settings.plan, evaluatorIds: [evaluation.id] },
      },
    });
    const b = await api.evaluationSets.create({
      ...scope,
      caseIds: [row.id],
      settings: {
        ...settings,
        name: "別セット",
        plan: { ...settings.plan, evaluatorIds: [evaluation.id] },
      },
    });
    await api.evaluationSets.configureFolder({ ...scope, directory: folder });
    await expect(
      api.evaluationSets.configureFolder({
        environmentId: other.id,
        directory: folder,
      }),
    ).rejects.toThrow();
    const sync = async (mode: "import" | "export") => {
      const preview = await api.evaluationSets.previewFolder({
        ...scope,
        mode,
      });
      expect(preview.conflicts).toEqual([]);
      return api.evaluationSets.applyFolder({
        ...scope,
        mode,
        fingerprint: preview.fingerprint,
      });
    };
    expect(await sync("export")).toHaveLength(4);
    expect(readdirSync(join(folder, "cases"))).toEqual([`${row.id}.json`]);
    expect(readdirSync(join(folder, "evaluators"))).toEqual([
      `${evaluation.id}.json`,
    ]);
    const caseFile = join(folder, "cases", `${row.id}.json`);
    expect(readFileSync(caseFile, "utf8")).not.toMatch(
      /original-chat|original-answer|oldcommit|monet-folder-/,
    );
    expect(readFileSync(caseFile, "utf8")).toContain(
      "MONET_EVALUATION_WORKSPACE",
    );
    git(root, "add", "evaluations");
    git(
      root,
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "definitions",
    );
    const commit = git(root, "rev-parse", "HEAD");
    expect(await sync("export")).toEqual([]);
    expect(await sync("import")).toEqual([]);
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(
      (await api.evaluationSets.list(scope)).flatMap((s) => s.caseIds),
    ).toEqual([row.id, row.id]);
    const change = JSON.parse(readFileSync(caseFile, "utf8"));
    change.case.name = "編集後";
    writeFileSync(caseFile, JSON.stringify(change, null, 2));
    const stale = await api.evaluationSets.previewFolder({
      ...scope,
      mode: "export",
    });
    expect(stale.conflicts).toEqual([`cases/${row.id}.json`]);
    await expect(
      api.evaluationSets.applyFolder({
        ...scope,
        mode: "export",
        fingerprint: stale.fingerprint,
      }),
    ).rejects.toThrow();
    expect(await sync("import")).toEqual([
      { path: `cases/${row.id}.json`, action: "update" },
    ]);
    expect(Result.unwrap(repo.get(row.id))?.snapshot.source).toEqual(
      row.snapshot.source,
    );
    expect(Result.unwrap(repo.get(row.id))?.name).toBe("編集後");
    expect(await sync("import")).toEqual([]);
    const result = await api.evaluationSets.run({ id: a.id });
    expect(result.started).toBe(1);
    const deadline = Date.now() + 5000;
    while (
      Result.unwrap(runRepo.batches(env.id))[0]?.status !== "done" &&
      Date.now() < deadline
    )
      await Bun.sleep(20);
    const batchId = result.batchId;
    if (!batchId) throw new Error("run");
    const batch = await api.evaluationBatches.get({ id: batchId });
    expect(batch.version[row.id]?.definition?.commit).toBe(commit);
    expect(batch.version[row.id]?.definition?.hash).toHaveLength(64);
    expect(
      batch.version[row.id]?.definition?.changes.some((file) =>
        file.path.includes(row.id),
      ),
    ).toBe(true);
    const trial = batch.runs[0]?.trials[0];
    if (!trial) throw new Error("trial");
    Result.unwrap(
      runRepo.saveReview({
        attemptId: trial.attempt.id,
        reviewed: true,
        passed: true,
        comment: "本人",
      }),
    );
    const edit = Result.unwrap(repo.get(row.id));
    if (!edit) throw new Error("fixture");
    Result.unwrap(
      repo.update(row.id, edit.updatedAt, {
        name: "ローカル変更",
        expected: edit.expected,
        snapshot: edit.snapshot,
      }),
    );
    change.case.name = "外部変更";
    writeFileSync(caseFile, JSON.stringify(change, null, 2));
    const conflict = await api.evaluationSets.previewFolder({
      ...scope,
      mode: "import",
    });
    expect(conflict.conflicts).toEqual([`cases/${row.id}.json`]);
    expect(Result.unwrap(repo.get(row.id))?.name).toBe("ローカル変更");
    // Restore the exact previous disk state, explicitly export local edit.
    change.case.name = "編集後";
    writeFileSync(caseFile, JSON.stringify(change, null, 2));
    expect(await sync("export")).toHaveLength(1);
    const savedCase = readFileSync(caseFile, "utf8");
    const fileA = join(folder, "sets", `${a.id}.json`);
    const fileB = join(folder, "sets", `${b.id}.json`);
    const beforeA = readFileSync(fileA, "utf8"),
      beforeB = readFileSync(fileB, "utf8");
    const drop = (file: string, raw: string) => {
      const parsed = JSON.parse(raw);
      parsed.cases = [];
      writeFileSync(file, JSON.stringify(parsed));
    };
    drop(fileA, beforeA);
    drop(fileB, beforeB);
    unlinkSync(caseFile);
    expect(await sync("import")).toHaveLength(3);
    expect(Result.unwrap(repo.list(env.id))).toHaveLength(0);
    expect(Result.unwrap(repo.get(row.id))?.folderArchived).toBe(true);
    expect(
      (await api.evaluationBatches.get({ id: batchId })).runs[0]?.trials[0]
        ?.attempt.id,
    ).toBe(trial.attempt.id);
    expect(
      Result.unwrap(runRepo.reviews(env.id)).find(
        (r) => r.id === trial.attempt.id,
      )?.review?.comment,
    ).toBe("本人");
    writeFileSync(caseFile, savedCase);
    writeFileSync(fileA, beforeA);
    writeFileSync(fileB, beforeB);
    expect(await sync("import")).toHaveLength(3);
    expect(Result.unwrap(repo.list(env.id)).map((e) => e.id)).toEqual([row.id]);
    // Same portable keys imported in another environment must not modify original IDs.
    const copied = join(root, "other");
    cpSync(folder, copied, { recursive: true });
    await api.evaluationSets.configureFolder({
      environmentId: other.id,
      directory: copied,
    });
    const otherPreview = await api.evaluationSets.previewFolder({
      environmentId: other.id,
      mode: "import",
    });
    await api.evaluationSets.applyFolder({
      environmentId: other.id,
      mode: "import",
      fingerprint: otherPreview.fingerprint,
    });
    expect(Result.unwrap(repo.list(other.id))[0]?.id).not.toBe(row.id);
    expect(
      (
        await api.evaluationSets.previewFolder({
          environmentId: other.id,
          mode: "export",
        })
      ).changes,
    ).toEqual([]);
    expect(Result.unwrap(repo.get(row.id))?.environmentId).toBe(env.id);
  } finally {
    sqlite.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("評価フォルダの不正パス・リンク・欠損・秘密情報、確認後の変更を拒否する (#1124)", async () => {
  const { db, context, sqlite } = createTestContext();
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "monet-folder-safety-")),
  );
  try {
    const repo = createEvaluationCaseRepository(db);
    context.evaluationCases = { repository: repo };
    const api = createRouterClient(router, { context });
    const env = Result.unwrap(
      context.environments.createEnvironment({
        name: "環境",
        directories: [root],
      }),
    );
    const scope = { environmentId: env.id };
    const folder = join(root, "data");
    mkdirSync(folder);
    const alias = join(root, "alias");
    symlinkSync(folder, alias);
    await expect(
      api.evaluationSets.configureFolder({ ...scope, directory: alias }),
    ).rejects.toThrow();
    await api.evaluationSets.configureFolder({ ...scope, directory: folder });
    mkdirSync(join(folder, "sets"));
    const path = join(folder, "sets", "dummy.json");
    const set = {
      schemaVersion: 1,
      key: "dummy",
      set: settings,
      cases: [],
      evaluators: [],
    };
    writeFileSync(path, JSON.stringify(set));
    const preview = await api.evaluationSets.previewFolder({
      ...scope,
      mode: "import",
    });
    writeFileSync(path, JSON.stringify({ ...set, key: "wrong" }));
    await expect(
      api.evaluationSets.applyFolder({
        ...scope,
        mode: "import",
        fingerprint: preview.fingerprint,
      }),
    ).rejects.toThrow();
    expect(await api.evaluationSets.list(scope)).toEqual([]);
    writeFileSync(path, JSON.stringify({ ...set, cases: ["missing"] }));
    await expect(
      api.evaluationSets.previewFolder({ ...scope, mode: "import" }),
    ).rejects.toThrow();
    writeFileSync(
      path,
      JSON.stringify({
        ...set,
        set: { ...settings, description: `ghp_${"a".repeat(36)}` },
      }),
    );
    await expect(
      api.evaluationSets.previewFolder({ ...scope, mode: "import" }),
    ).rejects.toThrow();
    unlinkSync(path);
    const outside = join(root, "outside.json");
    writeFileSync(outside, "{}");
    symlinkSync(outside, path);
    await expect(
      api.evaluationSets.previewFolder({ ...scope, mode: "import" }),
    ).rejects.toThrow();
    expect(readFileSync(outside, "utf8")).toBe("{}");
    expect(await api.evaluationSets.list(scope)).toEqual([]);
  } finally {
    sqlite.close();
    rmSync(root, { recursive: true, force: true });
  }
});
