import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { collectProposal } from "../../src/chat/case-proposals.ts";
import { evaluationSnapshotOf } from "../../src/chat/evaluation-cases.ts";
import {
  hasEvaluationCredentials,
  redactEvaluationCredentials,
} from "../../src/chat/evaluation-redaction.ts";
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

test("対象ターンまでの会話・参照資料を保存し、固有名詞・連絡先を維持して認証情報だけ伏せる", () => {
  const secret = "sk-" + "x".repeat(32);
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
      parts: [{ type: "text", text: `**山田さん**へ渡す資料は？ ${secret}` }],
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
          input: { file_path: "/work/サンプル商事/資料", token: secret },
          output: {
            山田さん:
              "yamada@work.example.net, 03-1234-5678, https://work.example.net/read",
            [secret]: secret,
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
    expected: `山田さん宛てであることだけを回答する ${secret}`,
    snapshot,
  };
  const redacted = redactEvaluationCredentials(content);
  expect(redacted.redactedCount).toBe(5);
  const repository = createEvaluationCaseRepository(db);
  const saved = Result.unwrap(
    repository.create(environment.id, redacted.content),
  );
  const stored = sqlite.query("SELECT * FROM evaluation_cases").get();
  const storedJson = JSON.stringify(stored);
  for (const raw of [secret, "対象より後の質問", "新しい窓口"])
    expect(storedJson).not.toContain(raw);
  for (const retained of [
    "山田さん",
    "サンプル商事",
    "yamada@work.example.net",
    "03-1234-5678",
    "https://work.example.net/read",
    "old@document.example.org",
  ])
    expect(storedJson).toContain(retained);
  expect(Object.keys(stored as object)).toEqual([
    "id",
    "environment_id",
    "name",
    "expected",
    "snapshot",
    "updated_at",
    "folder_archived",
  ]);
  expect(saved.snapshot.question.text).toBe(
    "**山田さん**へ渡す資料は？ [認証情報-1]",
  );
  expect(saved.expected).toBe(
    "山田さん宛てであることだけを回答する [認証情報-1]",
  );
  expect(saved.snapshot.history.map(({ text }) => text)).toEqual([
    "サンプル商事の検証を始めて",
    "始めます。",
  ]);
  expect(saved.snapshot.originalAnswer[0]?.tools).toEqual([
    {
      toolName: "Read",
      input: { file_path: "/work/サンプル商事/資料", token: "[認証情報-1]" },
      output: {
        山田さん:
          "yamada@work.example.net, 03-1234-5678, https://work.example.net/read",
        "[認証情報-1]": "[認証情報-1]",
      },
    },
  ]);
  expect(saved.snapshot.context).toMatchObject({
    environment: "サンプル商事",
    model: "haiku",
    task: "サンプル商事の検証",
    capturedAtGeneration: true,
    references: ["サンプル商事の資料"],
    tools: ["Read", "サンプル商事の検索"],
    gitCommit: "abcdef123",
  });
  expect(saved.snapshot.context.referenceExcerpts).toEqual([
    "旧窓口は old@document.example.org です。",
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

test("既知の認証情報形式と秘密鍵を伏せ、保存済みのダミー・連絡先は維持する", () => {
  const key = "ghp_" + "x".repeat(36);
  const token = "xoxb-" + "y".repeat(24);
  const jwt = ["eyJfake", "body", "signature"].join(".");
  const privateKey = [
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "synthetic-key",
    "-----END OPENSSH PRIVATE KEY-----",
  ].join("\n");
  const value = {
    name: "AWS React Google 山田さん A社",
    contact: "person-a@example.com 03-1234-5678 https://github.com/mpppk/monet",
    inputs: {
      key,
      token,
      jwt,
      privateKey,
      bearer: `Bearer ${key}`,
      genericBearer: `bearer ${"z".repeat(24)}`,
      generic: "z".repeat(24),
    },
    existing: "[認証情報-1] 会社A",
    [token]: "tool output",
  };
  expect(hasEvaluationCredentials(value)).toBe(true);
  const result = redactEvaluationCredentials(value);
  expect(result.redactedCount).toBe(8);
  expect(hasEvaluationCredentials(result.content)).toBe(false);
  expect(result.content.inputs.key).toBe("[認証情報-2]");
  expect(result.content.inputs.bearer).toBe("Bearer [認証情報-2]");
  expect(result.content.inputs.genericBearer).toBe(
    `bearer ${result.content.inputs.generic}`,
  );
  expect(result.content.inputs.generic).not.toBe(value.inputs.generic);
  expect(result.content.name).toBe(value.name);
  expect(result.content.contact).toBe(value.contact);
  expect(result.content.existing).toBe(value.existing);
  expect(JSON.stringify(result.content)).not.toContain("synthetic-key");
  expect(redactEvaluationCredentials(result.content)).toEqual({
    content: result.content,
    redactedCount: 0,
  });
});

test("前の会話とツールの選択、サイズ制限、元の回答の参照", async () => {
  const { context, db, sqlite } = createTestContext();
  try {
    const repository = createEvaluationCaseRepository(db);
    context.evaluationCases = {
      repository,
      runs: createEvaluationRuns({
        repository: createEvaluationRunRepository(db),
        generate: async () => "",
        judge: async () => "",
      }),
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
    const preview = await api.preview(input);
    expect(preview).not.toHaveProperty("replacements");
    expect(preview.characters).toBe(preview.savedCharacters);
    const { id, redactedCount } = await api.save({ ...input, ...preview });
    expect(redactedCount).toBe(0);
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

test("既存ケースのダミーを変更せずに編集でき、認証情報を伏せる。内容と版が変わったら保存を拒否する", async () => {
  const { context, db, sqlite } = createTestContext();
  try {
    const repository = createEvaluationCaseRepository(db);
    context.evaluationCases = { repository };
    const api = createRouterClient(router.evaluationCases, { context });
    const secret = "ghp_" + "x".repeat(36);
    const raw = {
      source: {
        kind: "text" as const,
        question: "会社Aの人物AとAWSについて。person-a@example.com",
        environmentId: null,
      },
      name: "既存のダミー",
      expected: "会社A",
    };
    const first = await api.save({ ...raw, ...(await api.preview(raw)) });
    const original = Result.unwrap(repository.get(first.id));
    expect(original?.snapshot.question.text).toBe(raw.source.question);
    const input = {
      source: { kind: "case" as const, id: first.id },
      name: raw.name,
      expected: `会社A ${secret}`,
    };
    const preview = await api.preview(input);
    expect(preview.savedCharacters).toBeLessThan(preview.characters);
    await expect(
      api.save({
        ...input,
        expected: "別の基準",
        fingerprint: preview.fingerprint,
      }),
    ).rejects.toThrow("内容が変わりました");
    const saved = await api.save({
      ...input,
      fingerprint: preview.fingerprint,
    });
    expect(saved.redactedCount).toBe(1);
    const after = Result.unwrap(repository.get(first.id));
    expect(after?.snapshot).toEqual(original?.snapshot);
    expect(after?.expected).toBe("会社A [認証情報-1]");
    await expect(
      api.save({ ...input, fingerprint: preview.fingerprint }),
    ).rejects.toThrow("内容が変わりました");
  } finally {
    sqlite.close();
  }
});
