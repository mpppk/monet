import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { z } from "zod";
import {
  evaluationSnapshotOf,
  redactEvaluationCase,
} from "../../src/chat/evaluation-cases.ts";
import { suggestEvaluationReplacements } from "../../src/chat/evaluation-redaction.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { createEvaluationCaseRepository } from "../../src/db/evaluation-case-repository.ts";
import { createEvaluationRunRepository } from "../../src/db/evaluation-run-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { buildReferenceText } from "../../src/wiki/reference.ts";
import { wikiReferenceSnapshot } from "../../src/wiki/reference-snapshot.ts";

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
