import type { TaskDto } from "../../src/router.ts";
import { expect, type Locator, type Page, test } from "./fixtures.ts";

const token = "e2e-token";
const post = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const res = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { json },
  });
  expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
  return (await res.json()).json as T;
};

const startDrag = async (page: Page, handle: Locator) => {
  await handle.scrollIntoViewIfNeeded();
  const pos = await handle.boundingBox();
  if (!pos) throw new Error("ハンドルなし");
  await page.mouse.move(pos.x + pos.width / 2, pos.y + pos.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    pos.x + pos.width / 2 + 12,
    pos.y + pos.height / 2 + 2,
    { steps: 6 },
  );
};
const finishDrag = async (page: Page, target: Locator) => {
  await expect(target).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  const pos = await target.boundingBox();
  if (!pos) throw new Error("ドロップ位置なし");
  await page.mouse.move(pos.x + pos.width / 2, pos.y + pos.height / 2, {
    steps: 5,
  });
  await page.mouse.move(pos.x + pos.width / 2 + 1, pos.y + pos.height / 2);
  await page.mouse.up();
};

const prepare = async (page: Page, createTasks: boolean) => {
  await page.goto(`/tasks#token=${token}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  let one: TaskDto | undefined;
  let two: TaskDto | undefined;
  if (createTasks) {
    one = await post<TaskDto>(page, "tasks/create", { name: "移動確認進行中" });
    two = await post<TaskDto>(page, "tasks/create", { name: "移動確認完了" });
    await post(page, "tasks/updateProgress", {
      id: one.id,
      status: "in_progress",
    });
    await post(page, "tasks/updateProgress", { id: two.id, status: "done" });
  }
  const state = {
    current: {
      id: "root",
      combinator: "and",
      rules: [
        {
          id: "moving",
          field: "taskStatus",
          operator: "=",
          value: "in_progress",
        },
        {
          id: "group",
          combinator: "or",
          rules: [
            { id: "done", field: "taskStatus", operator: "=", value: "done" },
          ],
        },
        { id: "empty", combinator: "or", rules: [] },
      ],
    },
    sort: "default",
    grouping: "none",
    appliedId: "saved",
    saved: [] as unknown[],
  };
  state.saved.push({
    id: "saved",
    name: "元の条件",
    filter: structuredClone(state.current),
    sort: "default",
    grouping: "none",
  });
  await page.evaluate(
    (state) =>
      localStorage.setItem("monet.threadFilter", JSON.stringify(state)),
    state,
  );
  await page.reload();
  const sidebar = page.locator("aside");
  const rowOne = one
    ? sidebar.locator(`[data-task-id="${one.id}"]`)
    : undefined;
  const rowTwo = two
    ? sidebar.locator(`[data-task-id="${two.id}"]`)
    : undefined;
  if (rowOne && rowTwo) {
    await expect(rowOne).toHaveCount(0);
    await expect(rowTwo).toHaveCount(0);
  }
  await sidebar.getByRole("button", { name: /^フィルタ/ }).click();
  const dialog = page.getByRole("dialog", { name: "絞り込み" });
  const edit = dialog.getByRole("button", { name: "条件を編集" });
  if ((await edit.getAttribute("aria-expanded")) !== "true") await edit.click();
  const moving = dialog.locator('[data-filter-rule="moving"]');
  const child = dialog.locator('[data-filter-group-id="group"]');
  const empty = dialog.locator('[data-filter-group-id="empty"]');
  const readSaved = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem("monet.threadFilter") ?? "{}"),
    );
  return { dialog, moving, child, empty, readSaved, rowOne, rowTwo };
};

test("条件を別グループ・同一グループへD&Dし、絞り込み結果と保存済み条件を確認（#1054）", async ({
  page,
}) => {
  const { dialog, moving, child, readSaved, rowOne, rowTwo } =
    await test.step("条件とタスクの準備", () => prepare(page, true));
  if (!rowOne || !rowTwo) throw new Error("タスクがありません");
  const initial = await readSaved();
  await test.step("別グループへのドラッグ中は保存せず、ドロップ時に移動", async () => {
    await startDrag(page, moving.getByRole("button", { name: "条件を移動" }));
    await expect(
      child.locator('[data-filter-drop-target="end"]'),
    ).toBeVisible();
    expect(await readSaved()).toEqual(initial);
    if (process.env.MONET_CAPTURE_1054 === "1") {
      await dialog.screenshot({
        path: "/tmp/monet-1054-dragging.png",
        timeout: 3000,
      });
    }
    await finishDrag(page, child.locator('[data-filter-drop-target="end"]'));
    await expect(child.locator("[data-filter-rule]")).toHaveCount(2);
    await expect(child.locator("[data-filter-rule]").last()).toHaveAttribute(
      "data-filter-rule",
      "moving",
    );
    await expect(rowOne).toBeVisible();
    await expect(rowTwo).toBeVisible();
    expect((await readSaved()).saved).toEqual(initial.saved);
  });
  await test.step("同じグループ内の並べ替え", async () => {
    await startDrag(page, moving.getByRole("button", { name: "条件を移動" }));
    await finishDrag(page, child.locator('[data-filter-drop-target="done"]'));
    await expect(child.locator("[data-filter-rule]").first()).toHaveAttribute(
      "data-filter-rule",
      "moving",
    );
    expect((await readSaved()).saved).toEqual(initial.saved);
  });
});

test("条件のドラッグをEscで取り消し、空グループへキーボードで移動する（#1054）", async ({
  page,
}) => {
  const { dialog, moving, child, empty, readSaved } =
    await test.step("条件の準備", () => prepare(page, false));
  const initial = await readSaved();
  await test.step("ドラッグをキャンセルし条件を維持する", async () => {
    await startDrag(page, moving.getByRole("button", { name: "条件を移動" }));
    await expect(
      child.locator('[data-filter-drop-target="end"]'),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(dialog.locator("[data-filter-drop-target]")).toHaveCount(0);
    expect(await readSaved()).toEqual(initial);
  });
  await test.step("空グループへキーボードで移動する", async () => {
    await moving.getByRole("button", { name: "条件を移動" }).focus();
    await moving.getByRole("button", { name: "条件を移動" }).press("Enter");
    await expect(
      moving.getByRole("combobox", { name: "条件の移動先" }),
    ).toBeFocused();
    await moving
      .getByRole("combobox", { name: "条件の移動先" })
      .selectOption({ label: "ルート（AND） / グループ3（OR）: 末尾" });
    await expect(empty.locator('[data-filter-rule="moving"]')).toBeVisible();
    await expect(moving.getByRole("combobox", { name: "項目" })).toHaveValue(
      "taskStatus",
    );
    await expect(moving.getByRole("combobox", { name: "値" })).toHaveValue(
      "in_progress",
    );
    expect((await readSaved()).saved).toEqual(initial.saved);
    if (process.env.MONET_CAPTURE_1054 === "1")
      await dialog.screenshot({ path: "/tmp/monet-1054-filter-dnd.png" });
  });
});
