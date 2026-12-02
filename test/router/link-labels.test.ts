import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";

test("表示名を空欄で保存したリンクにだけ、保存したあとで表示名を付ける（#400）", async () => {
  const ctx = createTestContext({
    labelLinks: async (prompt) =>
      prompt.includes("<page-title>monet - GitHub</page-title>")
        ? '{"label": "monet のリポジトリ"}'
        : '{"label": ""}',
    fetchPageTitle: async (url) =>
      url === "https://github.com/mpppk/monet" ? "monet - GitHub" : undefined,
  });
  const client = createRouterClient(router, { context: ctx.context });
  const task = await client.tasks.create({ name: "リンク" });

  // 保存した時点では表示名なし（URL を出す）。生成のあとで付く
  const created = await client.links.create({
    taskId: task.id,
    url: "https://github.com/mpppk/monet",
  });
  expect(created.label).toBeNull();
  // 表示名を入れたリンクは生成しない
  await client.links.create({
    taskId: task.id,
    url: "https://example.com/manual",
    label: "手入力",
  });
  expect(ctx.linkLabelJobs).toHaveLength(1);
  await Promise.all(ctx.linkLabelJobs);
  const links = await client.links.list({ taskId: task.id });
  expect(links.map((link) => link.label)).toEqual([
    "monet のリポジトリ",
    "手入力",
  ]);

  // 編集で表示名を空にしても付け直す。判断できなければ URL のまま
  await client.links.update({
    id: created.id,
    url: "https://example.com/unknown",
    label: "",
  });
  await Promise.all(ctx.linkLabelJobs);
  expect(
    (await client.links.list({ taskId: task.id })).find(
      (link) => link.id === created.id,
    )?.label,
  ).toBeNull();
});
