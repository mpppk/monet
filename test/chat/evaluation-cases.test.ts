import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { z } from "zod";
import { collectProposal } from "../../src/chat/case-proposals.ts";
import {
  evaluationSnapshotOf,
  redactEvaluationCase,
} from "../../src/chat/evaluation-cases.ts";
import { suggestEvaluationReplacements } from "../../src/chat/evaluation-redaction.ts";
import { createEvaluationRuns } from "../../src/chat/evaluation-runs.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { createEvaluationCaseRepository } from "../../src/db/evaluation-case-repository.ts";
import { createEvaluationRunRepository } from "../../src/db/evaluation-run-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { router } from "../../src/router.ts";
import { buildReferenceText } from "../../src/wiki/reference.ts";
import { wikiReferenceSnapshot } from "../../src/wiki/reference-snapshot.ts";
import { createTestContext } from "../helpers/context.ts";

test("対象ターンまでの会話とツールの入出力を同じダミーで保存する", async () => {
  const { db, sqlite } = Result.unwrap(openDatabase(":memory:"));
  const environments = createEnvironmentRepository(db);
  const environment = Result.unwrap(
    environments.createEnvironment({
      name: "サンプル商事",
      directories: ["/work"],
    }),
  );
  const chats = createChatRepository(db);
  const page = {
    id: "reference",
    title: "サンプル商事の資料",
    aliases: [],
    body: "旧窓口は old@document.example.org です。",
  };
  const reference = buildReferenceText([page]);
  if (reference === undefined) throw new Error("参照資料を作れませんでした");
  const chat = Result.unwrap(
    chats.createChat({ cwd: "/work", environmentId: environment.id }),
  );
  Result.unwrap(
    chats.saveMessage(chat.id, {
      id: "first-question",
      role: "user",
      parts: [{ type: "text", text: "サンプル商事の検証を始めて" }],
    }),
  );
  Result.unwrap(
    chats.saveMessage(chat.id, {
      id: "first-answer",
      role: "assistant",
      parts: [{ type: "text", text: "始めます。" }],
    }),
  );
  Result.unwrap(
    chats.saveMessage(chat.id, {
      id: "question",
      role: "user",
      parts: [{ type: "text", text: "**山田さん**へ渡す資料は？" }],
    }),
  );
  Result.unwrap(
    chats.saveMessage(chat.id, {
      id: "answer",
      role: "assistant",
      metadata: {
        model: "haiku",
        evaluationContext: {
          gitCommit: "abcdef123",
          task: "サンプル商事の検証",
        },
        claudeCode: { availableTools: ["Read", "サンプル商事の検索"] },
        wiki: {
          pages: [{ id: page.id, title: page.title }],
          reference: wikiReferenceSnapshot(reference, false),
        },
      },
      parts: [
        {
          type: "dynamic-tool",
          toolName: "Read",
          input: { file_path: "/work/サンプル商事/資料" },
          output: {
            山田さん:
              "yamada@work.example.net, 03-1234-5678, https://work.example.net/read",
          },
        },
        { type: "text", text: "山田さん宛ての請求書です。" },
      ],
    }),
  );
  Result.unwrap(
    chats.saveMessage(chat.id, {
      id: "later",
      role: "user",
      parts: [{ type: "text", text: "対象より後の質問" }],
    }),
  );
  const { messages } = Result.unwrap(chats.getChat(chat.id));
  const snapshot = evaluationSnapshotOf({
    chat,
    messages,
    answerId: "answer",
    environment: environment.name,
    referenceVersionsOf: (id) =>
      id === page.id ? [{ ...page, body: "新しい窓口です。" }, page] : [],
  });
  if (snapshot === undefined)
    throw new Error("対象ターンが見つかりませんでした");
  const content = {
    name: "サンプル商事の検証",
    expected: "山田さん宛てであることだけを回答する",
    snapshot,
  };
  const replacements = await suggestEvaluationReplacements(
    z.json().parse(JSON.parse(JSON.stringify(content))),
    async (prompt) => {
      expect(prompt).not.toContain("yamada@work.example.net");
      expect(prompt).not.toContain("03-1234-5678");
      expect(prompt).not.toContain("work.example.net");
      expect(prompt).not.toContain("old@document.example.org");
      return JSON.stringify({
        entities: [
          { value: "山田さん", kind: "person" },
          { value: "サンプル商事", kind: "company" },
          { value: "資料にはない社名", kind: "company" },
        ],
      });
    },
  );
  expect(replacements).not.toContainEqual({
    original: "資料にはない社名",
    dummy: "会社B",
  });
  const repository = createEvaluationCaseRepository(db);
  const saved = Result.unwrap(
    repository.create(
      environment.id,
      redactEvaluationCase(content, replacements),
    ),
  );
  const stored = sqlite.query("SELECT * FROM evaluation_cases").get();
  const storedJson = JSON.stringify(stored);
  for (const raw of [
    "山田さん",
    "サンプル商事",
    "yamada@work.example.net",
    "03-1234-5678",
    "work.example.net",
    "対象より後の質問",
    "old@document.example.org",
    "新しい窓口",
  ]) {
    expect(storedJson).not.toContain(raw);
  }
  expect(Object.keys(stored as object)).toEqual([
    "id",
    "environment_id",
    "name",
    "expected",
    "snapshot",
    "updated_at",
  ]);
  expect(saved.snapshot.question.text).toBe("**人物A**へ渡す資料は？");
  expect(saved.expected).toBe("人物A宛てであることだけを回答する");
  expect(saved.snapshot.history.map(({ text }) => text)).toEqual([
    "会社Aの検証を始めて",
    "始めます。",
  ]);
  expect(saved.snapshot.originalAnswer[0]?.tools).toEqual([
    {
      toolName: "Read",
      input: { file_path: "/work/会社A/資料" },
      output: {
        人物A:
          "person-a@example.com, 000-0000-0000, https://host-a.example.com/read",
      },
    },
  ]);
  expect(saved.snapshot.context).toMatchObject({
    environment: "会社A",
    model: "haiku",
    task: "会社Aの検証",
    capturedAtGeneration: true,
    references: ["会社Aの資料"],
    tools: ["Read", "会社Aの検索"],
    gitCommit: "abcdef123",
  });
  expect(saved.snapshot.context.referenceExcerpts).toEqual([
    "旧窓口は person-b@example.com です。",
  ]);
  expect(
    Result.unwrap(repository.list(environment.id)).map(({ id }) => id),
  ).toEqual([saved.id]);
  expect(Result.unwrap(repository.list(null))).toEqual([]);

  const updated = Result.unwrap(
    repository.update(saved.id, saved.updatedAt, {
      name: "変更後",
      expected: saved.expected,
      snapshot: saved.snapshot,
    }),
  );
  expect(updated?.name).toBe("変更後");
  expect(
    Result.unwrap(repository.update(saved.id, saved.updatedAt, content)),
  ).toBeUndefined();
  if (!updated) return;
  expect(
    Result.unwrap(repository.delete(saved.id, saved.updatedAt)),
  ).toBeUndefined();
  const runs = createEvaluationRunRepository(db);
  const run = Result.unwrap(
    runs.start({
      caseId: saved.id,
      gitCommit: null,
      expected: saved.expected,
      requested: 1,
    }),
  );
  expect(
    Result.unwrap(repository.delete(saved.id, updated.updatedAt)),
  ).toBeUndefined();
  expect(run).toBeDefined();
  Result.unwrap(runs.recover());
  expect(Result.unwrap(repository.delete(saved.id, updated.updatedAt))).toEqual(
    { id: saved.id },
  );
  expect(Result.unwrap(runs.list(saved.id))).toEqual([]);
});

test("保存済みのダミーが会話で繰り返されても、新しい宛先だけを別のダミーにする", async () => {
  const rows = await suggestEvaluationReplacements(
    ["person-a@example.com", "person-a@example.com", "new@example.org"],
    async () => '{"entities":[]}',
  );
  expect(rows).toEqual([
    { original: "new@example.org", dummy: "person-b@example.com" },
  ]);
});

test("分割して候補を抽出し、200件に達した範囲を通知する", async () => {
  let calls = 0,
    limit = false;
  const rows = await suggestEvaluationReplacements(
    `${"あ".repeat(9000)}見本商事`,
    async (prompt) => {
      calls++;
      expect(prompt.length).toBeLessThan(8100);
      return JSON.stringify({
        entities: prompt.includes("見本商事")
          ? Array(200).fill({ value: "見本商事", kind: "company" })
          : [],
      });
    },
    () => {
      limit = true;
    },
  );
  expect(calls).toBe(2);
  expect(limit).toBe(true);
  expect(rows).toEqual([{ original: "見本商事", dummy: "会社A" }]);
});
test("前の会話とツールの選択、サイズ制限、残った候補、元の回答の参照", async () => {
  const { context, db, sqlite } = createTestContext();
  try {
    const repository = createEvaluationCaseRepository(db);
    let calls = 0;
    context.evaluationCases = {
      repository,
      runs: createEvaluationRuns({
        repository: createEvaluationRunRepository(db),
        generate: async () => "",
        judge: async () => "",
      }),
      generateEntities: async (prompt) => {
        calls++;
        expect(prompt).not.toContain("前のツール結果");
        return JSON.stringify({
          entities: calls === 2 ? [{ value: "見本商事", kind: "company" }] : [],
        });
      },
    };
    const api = createRouterClient(router.evaluationCases, { context });
    const chat = Result.unwrap(context.chats.createChat({ cwd: "/tmp" }));
    for (const [id, role, text] of [
      ["q1", "user", "以前の質問"],
      ["a1", "assistant", "前の回答"],
      ["q2", "user", "宛先は？"],
      ["a2", "assistant", "見本商事"],
    ] as const) {
      Result.unwrap(
        context.chats.saveMessage(chat.id, {
          id,
          role,
          parts: [
            { type: "text", text },
            ...(role === "assistant"
              ? [
                  {
                    type: "dynamic-tool" as const,
                    toolName: "Read",
                    toolCallId: id,
                    state: "output-available" as const,
                    input: {},
                    output:
                      id === "a1"
                        ? "前のツール結果".repeat(20000)
                        : "今回の結果",
                  },
                ]
              : []),
          ],
        }),
      );
    }
    const source = { kind: "answer" as const, chatId: chat.id, answerId: "a2" };
    const input = { source, name: "確認", expected: "社名" };
    await expect(
      api.preview({ ...input, selection: { turns: [1], tools: [1] } }),
    ).rejects.toThrow("10万文字");
    expect(calls).toBe(0);
    const preview = await api.preview(input);
    expect(preview.remaining[0]?.original).toBe("見本商事");
    const { id } = await api.save({ ...input, ...preview });
    const saved = Result.unwrap(repository.get(id));
    expect(saved?.snapshot.history).toEqual([]);
    expect(saved?.snapshot.originalAnswer[0]?.tools[0]?.output).toBe(
      "今回の結果",
    );
    expect((await api.runs({ id })).source?.answerId).toBe("a2");
    const partial = {
      ...input,
      selection: { turns: [1], tools: [], answerTools: [] },
    };
    const next = await api.save({
      ...partial,
      ...(await api.preview(partial)),
    });
    const entry = Result.unwrap(repository.get(next.id));
    expect(entry?.snapshot.history.map((m) => m.text)).toEqual([
      "以前の質問",
      "前の回答",
    ]);
    expect(entry?.snapshot.history[1]?.tools).toEqual([]);
    expect(entry?.snapshot.originalAnswer[0]?.tools).toEqual([]);
  } finally {
    sqlite.close();
  }
});

test("訂正の抽出をまとめ、却下と承認を重複させず、訂正前の入力だけを保存する（#951）", async () => {
  const { context, db, sqlite } = createTestContext();
  try {
    const repo = createEvaluationCaseRepository(db);
    context.evaluationCases = {
      repository: repo,
      generateEntities: async () => '{"entities":[]}',
    };
    const api = createRouterClient(router.evaluationCases, { context });
    const chat = Result.unwrap(context.chats.createChat({ cwd: "/tmp" }));
    for (const [id, role, text] of [
      ["q", "user", "期限は？"],
      ["a", "assistant", "30日"],
      ["c", "user", "14日が正しいです"],
      ["b", "assistant", "14日に訂正します"],
      ["e", "user", "規約も必要です"],
      ["d", "assistant", "規約を追加します"],
    ] as const) {
      Result.unwrap(
        context.chats.saveMessage(chat.id, {
          id,
          role,
          parts: [{ type: "text", text }],
        }),
      );
    }
    const create = (name: string, enabled: boolean) =>
      Result.unwrap(
        repo.sets.create({
          name,
          defaultRepeat: 1,
          description: "",
          environmentId: null,
          judgeAgent: "claude-code",
          judgeModel: "haiku",
          plan: {
            concurrency: 1,
            minRate: null,
            candidates: [],
            collection: { enabled, condition: "期限の訂正" },
          },
        }),
      ).id;
    const disabled = create("対象外", false);
    let calls = 0;
    const ids: string[] = [];
    const collect = (messageId: string) =>
      collectProposal(
        { messageId, chatId: chat.id, question: "", answer: "" },
        repo,
        context.chats,
        context.tasks,
        async (prompt) => {
          calls++;
          expect(prompt).not.toContain(disabled);
          return {
            text: JSON.stringify({
              name: messageId === "b" ? "期限" : "規約の提示",
              expected: "規約を参照",
              reason: "訂正",
              setIds: [disabled, ...ids],
            }),
          };
        },
      );
    await collect("b");
    expect(calls).toBe(0);
    ids.push(create("一次対応", true), create("規約", true));
    await collect("b");
    await collect("b");
    expect(calls).toBe(1);
    expect(
      (
        await api.proposals({ environmentId: null })
      ).rows[0]?.suggestion.setIds.sort(),
    ).toEqual([...ids].sort());
    expect(Result.unwrap(repo.list(null))).toHaveLength(0);
    const input = {
      name: "期限",
      expected: "規約を参照",
      source: { kind: "answer" as const, chatId: chat.id, answerId: "a" },
    };
    const preview = await api.preview(input);
    await expect(
      api.save({ ...input, ...preview, proposalSets: ["missing"] }),
    ).rejects.toThrow();
    const saved = await api.save({ ...input, ...preview, proposalSets: ids });
    await expect(
      api.save({ ...input, ...preview, proposalSets: ids }),
    ).rejects.toThrow();
    expect(
      JSON.stringify(Result.unwrap(repo.get(saved.id))?.snapshot),
    ).not.toContain("14日");
    for (const id of ids)
      expect(
        Result.unwrap(repo.sets.get(id))?.entries.map((c) => c.id),
      ).toEqual([saved.id]);
    await collect("d");
    await api.rejectProposal({ answerId: "b" });
    await collect("d");
    expect(calls).toBe(2);
    expect(
      (await api.proposals({ environmentId: null })).rows
        .map((r) => r.status)
        .sort(),
    ).toEqual(["approved", "rejected"]);
    expect(Result.unwrap(repo.list(null))).toHaveLength(1);
  } finally {
    sqlite.close();
  }
});

test("環境の削除によって未所属の会話の収集が有効にならない（#951）", () => {
  const { db, sqlite } = Result.unwrap(openDatabase(":memory:"));
  try {
    const envs = createEnvironmentRepository(db);
    const env = Result.unwrap(
      envs.createEnvironment({ name: "検証用", directories: ["/tmp"] }),
    );
    const repo = createEvaluationCaseRepository(db);
    Result.unwrap(
      repo.sets.create({
        name: "検証用",
        defaultRepeat: 1,
        description: "",
        environmentId: env.id,
        judgeAgent: "claude-code",
        judgeModel: "haiku",
        plan: {
          concurrency: 1,
          minRate: null,
          candidates: [],
          collection: { enabled: true, condition: "誤り" },
        },
      }),
    );
    expect(Result.unwrap(repo.proposals.enabled())).toBe(true);
    Result.unwrap(envs.deleteEnvironment(env.id));
    expect(Result.unwrap(repo.proposals.enabled())).toBe(false);
  } finally {
    sqlite.close();
  }
});
