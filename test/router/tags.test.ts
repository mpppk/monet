import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";

const setup = (assignTags?: (prompt: string) => Promise<string>) => {
  const ctx = createTestContext(assignTags === undefined ? {} : { assignTags });
  return {
    ...ctx,
    client: createRouterClient(router, { context: ctx.context }),
  };
};

describe("タグ（#361）", () => {
  test("タグを作成・編集・削除し、タスクに割り当てる。削除したタグはタスクから外れる", async () => {
    const { client } = setup();
    const research = await client.tags.create({
      title: "調査",
      description: "原因や方式を調べるタスク",
    });
    const docs = await client.tags.create({ title: "ドキュメント" });
    await expect(client.tags.create({ title: " 調査 " })).rejects.toMatchObject(
      { code: "CONFLICT" },
    );
    expect(
      (await client.tags.update({ id: docs.id, description: "文書を書く" }))
        .description,
    ).toBe("文書を書く");
    expect((await client.tags.list()).map((t) => t.title)).toEqual([
      "ドキュメント",
      "調査",
    ]);

    const task = await client.tasks.create({ name: "認可" });
    expect(task.tags).toEqual([]);
    const tagged = await client.tasks.setTags({
      id: task.id,
      tagIds: [research.id, docs.id],
    });
    expect(tagged.tags).toEqual([
      { id: docs.id, title: "ドキュメント", origin: "user" },
      { id: research.id, title: "調査", origin: "user" },
    ]);
    expect(
      (await client.tasks.list()).find((t) => t.id === task.id)?.tags.length,
    ).toBe(2);
    await expect(
      client.tasks.setTags({ id: task.id, tagIds: ["missing"] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    await client.tags.delete({ id: research.id });
    expect(
      (await client.tasks.list())
        .find((t) => t.id === task.id)
        ?.tags.map((t) => t.title),
    ).toEqual(["ドキュメント"]);
    await expect(client.tags.delete({ id: research.id })).rejects.toMatchObject(
      { code: "NOT_FOUND" },
    );
  });

  test("タスクを作ると、内容とタグの説明から合うタグを自動で割り当て、自動で付いたものとして記録する", async () => {
    const prompts: string[] = [];
    const { client, autoTagJobs } = setup(async (prompt) => {
      prompts.push(prompt);
      const id = /<tag id="([^"]+)" title="調査">/.exec(prompt)?.[1];
      return `選んだタグ: ["${id}", "unknown"]`;
    });
    // タグが 1 つも無ければモデルを呼ばない
    await client.tasks.create({ name: "最初のタスク" });
    await Promise.all(autoTagJobs);
    expect(prompts).toEqual([]);

    const research = await client.tags.create({
      title: "調査",
      description: "原因や方式を調べるタスク",
    });
    await client.tags.create({ title: "バグ修正" });
    const task = await client.tasks.create({ name: "認可方式の比較" });
    // 作成は割り当てを待たない
    expect(task.tags).toEqual([]);
    await Promise.all(autoTagJobs);
    expect(prompts[0]).toContain("名前: 認可方式の比較");
    expect(prompts[0]).toContain("原因や方式を調べるタスク");
    expect(
      (await client.tasks.list()).find((t) => t.id === task.id)?.tags,
    ).toEqual([{ id: research.id, title: "調査", origin: "auto" }]);

    // 設定でオフにすると割り当てない
    await client.preferences.setAutoTags({ enabled: false });
    expect(await client.preferences.autoTags()).toBe(false);
    const off = await client.tasks.create({ name: "オフのとき" });
    await Promise.all(autoTagJobs);
    expect(prompts).toHaveLength(1);
    expect(
      (await client.tasks.list()).find((t) => t.id === off.id)?.tags,
    ).toEqual([]);
  });

  test("割り当てに失敗しても、タスクの作成は失敗しない", async () => {
    const { client, autoTagJobs } = setup(async () => {
      throw new Error("model unavailable");
    });
    await client.tags.create({ title: "調査" });
    const task = await client.tasks.create({ name: "認可" });
    expect(await Promise.all(autoTagJobs)).toEqual([[]]);
    expect(
      (await client.tasks.list()).find((t) => t.id === task.id)?.tags,
    ).toEqual([]);
  });
});

describe("タグを付けてタスクを作る（#395）", () => {
  test("作るときに付けたタグは利用者が付けたタグとして残り、自動割り当てで消えない", async () => {
    // 自動割り当ては「調査」を選ぶ（付けたタグがあるので使われない）
    const { client, autoTagJobs } = setup(async (prompt) => {
      const id = /<tag id="([^"]+)" title="調査">/.exec(prompt)?.[1];
      return `選んだタグ: ["${id}"]`;
    });
    const research = await client.tags.create({ title: "調査" });
    const docs = await client.tags.create({ title: "ドキュメント" });
    const created = await client.tasks.create({
      name: "仕様を書く",
      tagIds: [docs.id],
    });
    expect(created.tags).toEqual([
      { id: docs.id, title: "ドキュメント", origin: "user" },
    ]);
    await Promise.all(autoTagJobs);
    const [listed] = (await client.tasks.list()).filter(
      (task) => task.id === created.id,
    );
    expect(listed?.tags).toEqual([
      { id: docs.id, title: "ドキュメント", origin: "user" },
    ]);
    // 別のタグからも作れる
    const other = await client.tasks.create({
      name: "原因を調べる",
      tagIds: [research.id],
    });
    expect(other.tags.map((tag) => tag.title)).toEqual(["調査"]);
  });

  test("知らないタグなら、タスクを作らずに NOT_FOUND", async () => {
    const { client } = setup();
    await expect(
      client.tasks.create({ name: "作られない", tagIds: ["missing"] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(
      (await client.tasks.list()).some((task) => task.name === "作られない"),
    ).toBe(false);
  });
});
