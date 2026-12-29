import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { createRateLimitRepository } from "../../src/db/rate-limit-repository.ts";
import { router } from "../../src/router.ts";
import { createCosAuto } from "../../src/task/cos-auto.ts";
import { createCosDelegations } from "../../src/task/cos-delegations.ts";
import { createTestContext } from "../helpers/context.ts";
import { createFakeQuery, loadFixture } from "../provider/fake-query.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-manabu-env-")));
const repo = mkdtempSync(join(root, "repo-"));
const docs = mkdtempSync(join(root, "docs-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const setup = async () => {
  const fake = createFakeQuery(await loadFixture("text-partial"));
  const ctx = createTestContext({
    query: fake.query,
    pickDirectory: async () => Result.succeed(repo),
  });
  const client = createRouterClient(router, { context: ctx.context });
  return { ...ctx, ...fake, client };
};

const drain = async (iterable: AsyncIterable<unknown>) => {
  for await (const _ of iterable) {
    // 読み切る
  }
};

const message = (text: string) => ({
  id: crypto.randomUUID(),
  role: "user" as const,
  parts: [{ type: "text" as const, text }],
});

describe("environments", () => {
  test("環境の説明を作成・更新でき、空欄も保存できる（#160）", async () => {
    const { client } = await setup();
    const env = await client.environments.create({
      name: "個人情報",
      directories: [repo],
      description: " 個人情報の取扱いを検討する ",
    });
    expect(env.description).toBe("個人情報の取扱いを検討する");
    const plain = await client.environments.create({
      name: "説明なし",
      directories: [repo],
    });
    expect(plain.description).toBe("");

    const updated = await client.environments.update({
      id: env.id,
      description: "仮名加工情報の使い方を検討する",
    });
    expect(updated.description).toBe("仮名加工情報の使い方を検討する");
    // 説明を指定しなければ変えない
    expect(
      (await client.environments.update({ id: env.id, name: "改名" }))
        .description,
    ).toBe("仮名加工情報の使い方を検討する");
    expect(
      (await client.environments.update({ id: env.id, description: "" }))
        .description,
    ).toBe("");
  });

  test("作成・一覧・更新。ディレクトリは実在する絶対パスだけ", async () => {
    const { client } = await setup();
    const env = await client.environments.create({
      name: " cc-manabu ",
      directories: [`${repo}/`, docs, repo],
    });
    expect(env).toMatchObject({
      name: "cc-manabu",
      directories: [repo, docs],
      wikiName: "cc-manabu",
      taskCount: 0,
    });
    expect(await client.environments.list()).toEqual([env]);

    await expect(
      client.environments.create({
        name: "x",
        directories: [join(root, "missing")],
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("missing"),
    });
    await expect(
      client.environments.create({ name: "x", directories: ["relative"] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.environments.create({ name: "x", directories: [] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const other = await client.environments.create({
      name: "別",
      directories: [docs],
    });
    const updated = await client.environments.update({
      id: env.id,
      name: "改名",
      directories: [docs, repo],
      wikiId: other.wikiId,
    });
    expect(updated).toMatchObject({
      name: "改名",
      directories: [docs, repo],
      wikiId: other.wikiId,
      wikiName: "別",
    });
  });

  test("スレッドは環境の先頭のディレクトリで作り、残りを追加のディレクトリとして渡す", async () => {
    const { client, calls } = await setup();
    const env = await client.environments.create({
      name: "env",
      directories: [repo, docs],
    });
    const task = await client.tasks.create({
      name: "t",
      environmentId: env.id,
    });
    expect(task.environmentId).toBe(env.id);
    expect(task.wikiId).toBe(env.wikiId);
    const chat = await client.chats.create({ taskId: task.id });
    expect(chat.cwd).toBe(repo);

    await drain(
      await client.chat.send({ chatId: chat.id, message: message("a") }),
    );
    expect(calls[0]?.options?.cwd).toBe(repo);
    expect(calls[0]?.options?.additionalDirectories).toEqual([docs]);

    // 先頭を入れ替えても、作ったスレッドの作業ディレクトリは変わらない（resume できるように）
    await client.environments.update({ id: env.id, directories: [docs, repo] });
    await drain(
      await client.chat.send({ chatId: chat.id, message: message("b") }),
    );
    expect(calls[1]?.options?.cwd).toBe(repo);
    expect(calls[1]?.options?.additionalDirectories).toEqual([docs]);
    expect((await client.chats.create({ taskId: task.id })).cwd).toBe(docs);

    // タスクに属さないスレッドは、起動したディレクトリだけ
    const loose = await client.chats.create({});
    expect(loose.cwd).toBe("/work");
    await drain(
      await client.chat.send({ chatId: loose.id, message: message("c") }),
    );
    expect(calls[2]?.options?.cwd).toBe("/work");
    expect(calls[2]?.options?.additionalDirectories).toBeUndefined();
  });

  test("環境を選ばずに作ったタスクは、起動したディレクトリの環境を新しく作る", async () => {
    const { client } = await setup();
    const task = await client.tasks.create({ name: "新規" });
    expect(await client.environments.list()).toMatchObject([
      {
        id: task.environmentId,
        name: "新規",
        directories: ["/work"],
        taskCount: 1,
      },
    ]);
    await expect(
      client.tasks.create({ name: "x", environmentId: "missing" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("タスクを移すと Wiki も変わり、タスクのない環境だけを消せる", async () => {
    const { client } = await setup();
    const a = await client.environments.create({
      name: "a",
      directories: [repo],
    });
    const b = await client.environments.create({
      name: "b",
      directories: [docs],
    });
    const task = await client.tasks.create({ name: "t", environmentId: a.id });
    await expect(
      client.environments.delete({ id: a.id }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const moved = await client.tasks.setEnvironment({
      id: task.id,
      environmentId: b.id,
    });
    expect(moved).toMatchObject({ environmentId: b.id, wikiId: b.wikiId });
    await client.environments.delete({ id: a.id });
    expect((await client.environments.list()).map((e) => e.id)).toEqual([b.id]);
    await expect(
      client.environments.delete({ id: a.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("フォルダを選ぶダイアログの結果を返す", async () => {
    const { client } = await setup();
    expect(await client.system.pickDirectory()).toEqual({ path: repo });
  });

  test("承認で「このフォルダへのアクセスを許可」したフォルダは、その会話の次の質問から渡す（#513）", async () => {
    const { client, calls, approvals } = await setup();
    const chat = await client.chats.create({});
    const other = await client.chats.create({});
    const canUseTool = approvals.createCanUseTool(chat.id, () => {}, {
      cwd: "/work",
      additionalDirectories: [],
    });
    const decision = canUseTool("Read", { file_path: join(docs, "a.pdf") }, {
      signal: new AbortController().signal,
      suggestions: [],
      toolUseID: "toolu_1",
    } as never);
    const [pending] = approvals.pendingFor(chat.id);
    await client.approvals.respond({
      chatId: chat.id,
      approvalId: pending?.approvalId ?? "",
      behavior: "allow",
      grantDirectories: true,
    });
    expect(await decision).toMatchObject({
      updatedPermissions: [{ type: "addDirectories", directories: [docs] }],
    });
    await drain(
      await client.chat.send({ chatId: chat.id, message: message("a") }),
    );
    expect(calls[0]?.options?.additionalDirectories).toEqual([docs]);
    // 別の会話には渡さない
    await drain(
      await client.chat.send({ chatId: other.id, message: message("b") }),
    );
    expect(calls[1]?.options?.additionalDirectories ?? []).toEqual([]);
  });

  describe("未所属のスレッドのディレクトリ（#509）", () => {
    test("追加したディレクトリを次の質問から渡し、外したら渡さない。タスクに移すと環境のディレクトリを使う", async () => {
      const { client, calls } = await setup();
      const chat = await client.chats.create({});
      expect(await client.chats.directories({ id: chat.id })).toEqual({
        cwd: { path: "/work", exists: false },
        additionalDirectories: [],
        cwdLockedReason: null,
      });
      const saved = await client.chats.setDirectories({
        id: chat.id,
        cwd: "/work",
        additionalDirectories: [docs, repo, docs, "/work"],
      });
      // 重複と作業ディレクトリは除く
      expect(saved.additionalDirectories).toEqual([docs, repo]);
      await drain(
        await client.chat.send({ chatId: chat.id, message: message("a") }),
      );
      expect(calls[0]?.options?.cwd).toBe("/work");
      expect(calls[0]?.options?.additionalDirectories).toEqual([docs, repo]);

      // 外したディレクトリは渡さない
      await client.chats.setDirectories({
        id: chat.id,
        cwd: "/work",
        additionalDirectories: [repo],
      });
      await drain(
        await client.chat.send({ chatId: chat.id, message: message("b") }),
      );
      expect(calls[1]?.options?.additionalDirectories).toEqual([repo]);

      // タスクに移すと環境のディレクトリを使い、未所属に戻すとスレッドのものを使う
      const env = await client.environments.create({
        name: "env",
        directories: [docs],
      });
      const task = await client.tasks.create({
        name: "t",
        environmentId: env.id,
      });
      await client.chats.setTask({ id: chat.id, taskId: task.id });
      await drain(
        await client.chat.send({ chatId: chat.id, message: message("c") }),
      );
      expect(calls[2]?.options?.additionalDirectories).toEqual([docs]);
      const back = await client.chats.setTask({ id: chat.id, taskId: null });
      expect(back.additionalDirectories).toEqual([repo]);
      await drain(
        await client.chat.send({ chatId: chat.id, message: message("d") }),
      );
      expect(calls[3]?.options?.additionalDirectories).toEqual([repo]);
    });

    test("無いディレクトリ・相対パスは足せない。足したあとに消えたものは送信時に飛ばし、一覧で知らせる", async () => {
      const { client, calls } = await setup();
      const chat = await client.chats.create({});
      await expect(
        client.chats.setDirectories({
          id: chat.id,
          cwd: "/work",
          additionalDirectories: [join(root, "missing")],
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        client.chats.setDirectories({
          id: chat.id,
          cwd: "/work",
          additionalDirectories: ["relative/dir"],
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      const gone = mkdtempSync(join(root, "gone-"));
      await client.chats.setDirectories({
        id: chat.id,
        cwd: "/work",
        additionalDirectories: [gone, docs],
      });
      rmSync(gone, { recursive: true });
      expect(
        (await client.chats.directories({ id: chat.id })).additionalDirectories,
      ).toEqual([
        { path: gone, exists: false },
        { path: docs, exists: true },
      ]);
      await drain(
        await client.chat.send({ chatId: chat.id, message: message("a") }),
      );
      expect(calls[0]?.options?.additionalDirectories).toEqual([docs]);
      // 前から保存していて消えたものは、残したまま保存し直せる
      const kept = await client.chats.setDirectories({
        id: chat.id,
        cwd: "/work",
        additionalDirectories: [gone, docs, repo],
      });
      expect(kept.additionalDirectories).toEqual([gone, docs, repo]);
    });

    test("作業ディレクトリは最初のメッセージを送る前だけ変えられる", async () => {
      const { client, calls } = await setup();
      const chat = await client.chats.create({});
      const moved = await client.chats.setDirectories({
        id: chat.id,
        cwd: repo,
        additionalDirectories: ["/work"],
      });
      expect(moved.cwd).toBe(repo);
      // 前の作業ディレクトリは、追加のディレクトリに回せる
      expect(moved.additionalDirectories).toEqual(["/work"]);
      await expect(
        client.chats.setDirectories({
          id: chat.id,
          cwd: join(root, "missing"),
          additionalDirectories: [],
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await drain(
        await client.chat.send({ chatId: chat.id, message: message("a") }),
      );
      expect(calls[0]?.options?.cwd).toBe(repo);

      const after = await client.chats.directories({ id: chat.id });
      expect(after.cwdLockedReason).toContain(
        "作業ディレクトリを変えられません",
      );
      await expect(
        client.chats.setDirectories({
          id: chat.id,
          cwd: docs,
          additionalDirectories: [],
        }),
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("作業ディレクトリを変えられません"),
      });
      // 作業ディレクトリをそのままにすれば、追加のディレクトリは変えられる
      expect(
        (
          await client.chats.setDirectories({
            id: chat.id,
            cwd: repo,
            additionalDirectories: [docs],
          })
        ).additionalDirectories,
      ).toEqual([docs]);
    });
  });
});

test("同じ環境で同時に開いたCoSは1本で、環境の追加指示と作業場所を反映する（#1134）", async () => {
  const { client, calls } = await setup();
  const a = await client.environments.create({
    name: "a",
    directories: [repo, docs],
    cosInstructions: "最初の指示",
  });
  const b = await client.environments.create({
    name: "b",
    directories: [docs],
  });
  const [first, second, other] = await Promise.all(
    [a, a, b].map(({ id }) => client.environments.openCos({ id })),
  );
  expect(first?.id).toBe(second?.id);
  expect(first?.id).not.toBe(other?.id);
  if (!first) throw Error("CoS がありません");
  expect(first.environmentId).toBe(a.id);
  await client.environments.update({
    id: a.id,
    cosInstructions: "変更後の指示",
  });
  await drain(
    await client.chat.send({ chatId: first.id, message: message("状況は？") }),
  );
  expect(calls[0]?.options?.cwd).toBe(repo);
  expect(calls[0]?.options?.additionalDirectories).toEqual([docs]);
  const blocks = [];
  const prompt = calls[0]?.prompt;
  for await (const item of prompt as AsyncIterable<{
    message: { content: { text: string }[] };
  }>)
    blocks.push(...item.message.content);
  expect(blocks[0]?.text).toContain("変更後の指示");
  await expect(
    client.chats.setEnvironment({ id: first.id, environmentId: b.id }),
  ).rejects.toThrow("CoS");
  const task = await client.tasks.create({
    name: "別タスク",
    environmentId: b.id,
  });
  await expect(
    client.chats.setTask({ id: first.id, taskId: task.id }),
  ).rejects.toThrow("CoS");
});

test("CoS の委任の設定を環境ごとに保存し、指定しない更新では変えない（#1228）", async () => {
  const ctx = createTestContext({ query: createFakeQuery([]).query });
  const { db, context } = ctx;
  const client = createRouterClient(router, {
    context: {
      ...context,
      cosAuto: createCosAuto(
        db,
        createCosDelegations(db, context.tasks, () => ({ error: "unused" })),
        context.preferences,
        createRateLimitRepository(db),
        repo,
        () => true,
      ),
    },
  });
  const a = await client.environments.create({
    name: "a",
    directories: [repo],
    cosSettings: { limit: 3, worktree: true, events: false },
  });
  const b = await client.environments.create({
    name: "b",
    directories: [docs],
  });
  expect(a.cosSettings).toEqual({
    limit: 3,
    worktree: true,
    start: "confirm",
    events: false,
    daily: true,
  });
  expect(b.cosSettings).toEqual({
    limit: 1,
    worktree: false,
    start: "confirm",
    events: true,
    daily: true,
  });
  await client.environments.update({ id: a.id, name: "改名" });
  await client.environments.update({
    id: b.id,
    cosSettings: { limit: 2, worktree: false, events: true, daily: false },
  });
  expect(
    (await client.environments.list()).map((e) => e.cosSettings).slice(-2),
  ).toEqual([
    { limit: 3, worktree: true, start: "confirm", events: false, daily: true },
    { limit: 2, worktree: false, start: "confirm", events: true, daily: false },
  ]);

  // 同時実行数は 1〜8 件。範囲外は断り、保存済みの値を変えない
  const save = (limit: number) =>
    client.environments.update({
      id: b.id,
      cosSettings: { limit, worktree: false, events: true },
    });
  const saved = async () =>
    (await client.environments.list()).find((e) => e.id === b.id)?.cosSettings;
  for (const limit of [5, 8]) {
    await save(limit);
    expect(await saved()).toMatchObject({ limit, daily: false });
  }
  for (const limit of [0, 9, 1.5, -1]) {
    await expect(save(limit)).rejects.toThrow();
    expect(await saved()).toMatchObject({ limit: 8, daily: false });
  }
});
