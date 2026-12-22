import type { TaskStatus } from "../../src/db/schema.ts";
import type { TaskDto } from "../../src/router.ts";
import type { SnoozeTarget } from "../../src/task/snooze.ts";
import { fromLegacyStatuses } from "../../src/web/lib/thread-filter.ts";
import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";
const WAITING = "スヌーズ終了 · 対応待ち";

const open = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
};

const post = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const res = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json },
  });
  expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
  return (await res.json()).json as T;
};

const filterBy = async (page: Page, statuses: TaskStatus[]) => {
  await page.evaluate((current) => {
    localStorage.setItem(
      "monet.threadFilter",
      JSON.stringify({ current, grouping: "none" }),
    );
  }, fromLegacyStatuses(statuses));
  await page.reload();
};

const rowFor = (page: Page, task: TaskDto) =>
  page.locator(`[data-task-id="${task.id}"] > div`).first();
const snooze = (page: Page, task: TaskDto, target: SnoozeTarget) =>
  post<TaskDto>(page, "tasks/setSnooze", {
    id: task.id,
    snooze: { target, until: new Date(Date.now() + 2400).toISOString() },
  });
const awaitExpiry = (page: Page, task: TaskDto, target: TaskStatus) =>
  expect
    .poll(async () => {
      const tasks = await post<TaskDto[]>(page, "tasks/list", {});
      return tasks.find((item) => item.id === task.id)?.status;
    })
    .toBe(target);

test("満了で一覧に戻ったタスクにドットを出し、確認済みにしても未読は残る（#582）", async ({
  page,
}) => {
  await open(page);
  const task = await post<TaskDto>(page, "tasks/create", {
    name: "リリース手順を確認",
  });
  const chat = await post<{ chatId: string }>(page, "chats/start", {
    taskId: task.id,
    chatId: crypto.randomUUID(),
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "切り戻し手順の調査" }],
    },
  });
  await expect
    .poll(async () => {
      const chats = await post<{ id: string; unreadToken?: string }[]>(
        page,
        "chats/list",
        {},
      );
      return Boolean(chats.find((c) => c.id === chat.chatId)?.unreadToken);
    })
    .toBe(true);
  await snooze(page, task, "needs_review");
  await filterBy(page, ["not_started", "needs_review"]);
  const row = rowFor(page, task);
  await expect(row).toHaveCount(0);
  const dot = row.getByRole("img", {
    name: `${WAITING}。新しい回答`,
    exact: true,
  });
  await expect(dot).toBeVisible({ timeout: 10_000 });
  await expect(row.locator("[data-unread]")).toHaveCount(1);

  await row.getByText(task.name, { exact: true }).click();
  await expect(page.getByRole("heading", { name: task.name })).toBeVisible();
  await expect(dot).toBeVisible();
  // 選択中のタスクはフィルタ外でも一時表示されるため（#1052）、一覧へ離れてから絞り込み除外を確かめる
  await page.goto(`/tasks#token=${TOKEN}`);
  await filterBy(page, ["not_started"]);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await expect(row).toHaveCount(0);
  await filterBy(page, ["needs_review"]);
  await expect(dot).toBeVisible();

  await row.hover();
  await row
    .getByRole("button", { name: `「${task.name}」のメニュー`, exact: true })
    .click();
  await page.getByRole("menuitem", { name: "確認済みにする" }).click();
  await expect(dot).toHaveCount(0);
  await expect(
    row.getByRole("img", { name: "新しい回答", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    row.getByRole("img", { name: "新しい回答", exact: true }),
  ).toBeVisible();
  await expect(row.locator("[data-snooze-awaiting]")).toHaveCount(0);
});

test("画面を閉じていた間の満了を判定し、手動変更や条件変更では新しいドットを出さない（#582）", async ({
  page,
}) => {
  await open(page);
  const earlier = await post<TaskDto>(page, "tasks/create", {
    name: "先に満了した確認タスク",
  });
  const later = await post<TaskDto>(page, "tasks/create", {
    name: "表示中に満了する確認タスク",
  });
  const done = await post<TaskDto>(page, "tasks/create", {
    name: "満了後に完了するタスク",
  });
  await filterBy(page, ["needs_review", "done"]);
  await snooze(page, earlier, "needs_review");
  await snooze(page, done, "done");
  await page.goto("about:blank");
  await Promise.all([
    awaitExpiry(page, earlier, "needs_review"),
    awaitExpiry(page, done, "done"),
  ]);
  await open(page);
  await expect(
    rowFor(page, earlier).getByRole("img", { name: WAITING, exact: true }),
  ).toBeVisible();
  await expect(rowFor(page, done)).toBeVisible();
  await expect(
    rowFor(page, done).locator("[data-snooze-awaiting]"),
  ).toHaveCount(0);

  await filterBy(page, ["on_hold", "needs_review"]);
  await snooze(page, later, "needs_review");
  await page.reload();
  await expect(rowFor(page, later)).toBeVisible();
  await awaitExpiry(page, later, "needs_review");
  await page.reload();
  await expect(rowFor(page, later)).toBeVisible();
  await expect(
    rowFor(page, later).locator("[data-snooze-awaiting]"),
  ).toHaveCount(0);
  await filterBy(page, ["needs_review"]);
  await expect(rowFor(page, later)).toBeVisible();
  await expect(
    rowFor(page, later).locator("[data-snooze-awaiting]"),
  ).toHaveCount(0);

  await post(page, "tasks/updateProgress", {
    id: earlier.id,
    status: "in_progress",
  });
  await filterBy(page, ["in_progress", "needs_review"]);
  await expect(rowFor(page, earlier)).toBeVisible();
  await expect(
    rowFor(page, earlier).locator("[data-snooze-awaiting]"),
  ).toHaveCount(0);
});
