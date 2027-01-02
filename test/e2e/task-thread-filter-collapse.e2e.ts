import { randomUUID } from "node:crypto";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat, pathForTask } from "../../src/web/lib/route.ts";
import type {
  FilterField,
  FilterGroup,
  FilterOperator,
} from "../../src/web/lib/thread-filter.ts";
import { expect, type Page, test } from "./fixtures.ts";

const SCREENSHOTS = process.env.MONET_FILTER_COLLAPSE_SCREENSHOT_DIR;

const clientOf = (baseURL: string | undefined): RouterClient<Router> =>
  createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
type Api = ReturnType<typeof clientOf>;

const filterOf = (
  field?: FilterField,
  value = "",
  operator: FilterOperator = "=",
): FilterGroup => ({
  id: "root",
  combinator: "and",
  rules: field ? [{ id: "rule", field, operator, value }] : [],
});
/** スレッドの条件（以前は適用すると自動で開いていた 3 種類）。 */
const THREAD_FILTERS = {
  回答完了: {
    id: "root",
    combinator: "and",
    rules: [
      {
        id: "rule",
        field: "threadState",
        operator: "in",
        value: "",
        values: ["read", "unread"],
      },
    ],
  } satisfies FilterGroup,
  アーカイブなし: filterOf("archived", "active"),
  直近: filterOf("updatedAt", "24", "withinHours"),
};
const FILTERS = {
  ...THREAD_FILTERS,
  生成中: filterOf("threadState", "running"),
  未着手: filterOf("taskStatus", "not_started"),
  所属元: filterOf("origin", "task"),
};
type FilterName = keyof typeof FILTERS;

/** 保存した絞り込みを用意する（初めは条件なし。applied を渡すとそれを適用しておく）。 */
const saveFilters = (api: Api, applied?: FilterName) =>
  api.preferences.setThreadFilter({
    state: {
      current: applied ? FILTERS[applied] : filterOf(),
      sort: "default",
      grouping: "environment",
      saved: Object.entries(FILTERS).map(([name, filter]) => ({
        id: name,
        name,
        filter,
        sort: "default",
        grouping: "environment",
      })),
      appliedId: applied,
    },
  });

const switchFilter = async (page: Page, name: FilterName | "条件なし") => {
  // ほかのテストの「フィルタ〜」という名前のタスクに当たらないようにする
  await page
    .getByRole("button", { name: /^フィルタ(（適用中: .+）)?$/ })
    .click();
  await page
    .getByRole("combobox", { name: "保存した絞り込み" })
    .selectOption({ label: name });
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", {
      name: name === "条件なし" ? "フィルタ" : `フィルタ（適用中: ${name}）`,
      exact: true,
    }),
  ).toBeVisible();
};

const runPalette = async (page: Page, name: string) => {
  await page.keyboard.press("ControlOrMeta+K");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("スレッド一覧");
  await palette.getByRole("option", { name }).click();
  await expect(palette).toHaveCount(0);
};

/** 回答の終わったスレッドを作る（「スレッドの状態」は、回答の無いスレッドには合わない）。 */
const createThread = async (api: Api, title: string, taskId: string) => {
  const { chatId } = await api.chats.start({
    taskId,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: title }],
    },
  });
  await expect
    .poll(async () => {
      const chat = (await api.chats.list()).find((row) => row.id === chatId);
      return chat?.status === "idle" && chat.hasSession;
    })
    .toBe(true);
  await api.chats.rename({ id: chatId, title });
  return chatId;
};

const createTask = async (api: Api, name: string, threads: number) => {
  const task = await api.tasks.create({ name });
  const chatIds = await Promise.all(
    Array.from({ length: threads }, (_, i) =>
      createThread(api, `${name}の作業${i + 1}`, task.id),
    ),
  );
  return { id: task.id, name, chatIds };
};

const taskIn = (page: Page, task: { id: string; name: string }) => {
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator(`li[data-task-id="${task.id}"]`);
  return {
    threads: row.getByRole("listitem"),
    toggle: row.getByRole("button", {
      name: `「${task.name}」のスレッド一覧`,
      exact: true,
    }),
    more: row.getByRole("button", { name: /のスレッドをもっと見る$/ }),
  };
};

const shot = async (page: Page, name: string) => {
  if (SCREENSHOTS)
    await page.screenshot({ path: `${SCREENSHOTS}/${name}.png` });
};

const nameOf = (label: string) => `${label}-${randomUUID().slice(0, 8)}`;

test("フィルタの適用・切り替え・解除だけではタスクのスレッド一覧を開かず、手動の開閉を保つ", async ({
  page,
  baseURL,
}) => {
  const api = clientOf(baseURL);
  await saveFilters(api);
  const untouched = await createTask(api, nameOf("触らない"), 2);
  const opened = await createTask(api, nameOf("開く"), 6);
  const closed = await createTask(api, nameOf("閉じる"), 2);
  await page.goto("/tasks#token=e2e-token");
  const a = taskIn(page, untouched);
  const b = taskIn(page, opened);
  const c = taskIn(page, closed);
  await expect(a.toggle).toHaveAttribute("aria-expanded", "false");
  await b.toggle.click();
  await c.toggle.click();
  await c.toggle.click();

  const order: (FilterName | "条件なし")[] = [
    "回答完了",
    "アーカイブなし",
    "直近",
    "未着手",
    "回答完了",
    "所属元",
    "条件なし",
    "直近",
  ];
  for (const name of order) {
    await switchFilter(page, name);
    await expect(a.toggle).toHaveAttribute("aria-expanded", "false");
    await expect(a.threads).toHaveCount(0);
    await expect(c.toggle).toHaveAttribute("aria-expanded", "false");
    await expect(b.toggle).toHaveAttribute("aria-expanded", "true");
    await expect(b.threads).toHaveCount(5);
    await expect(b.more).toBeVisible();
    await shot(page, `filter-${order.indexOf(name)}`);
  }

  // 絞り込み中に開閉した状態も、切り替え・再読み込み・解除のあとまで残る
  await b.more.click();
  await expect(b.threads).toHaveCount(6);
  await a.toggle.click();
  await b.toggle.click();
  const expectManual = async () => {
    await expect(a.threads).toHaveCount(2);
    await expect(b.toggle).toHaveAttribute("aria-expanded", "false");
    await expect(c.toggle).toHaveAttribute("aria-expanded", "false");
  };
  await expectManual();
  await switchFilter(page, "アーカイブなし");
  await expectManual();
  await page.reload();
  await expectManual();
  await switchFilter(page, "条件なし");
  await expectManual();
  await b.toggle.click();
  await expect(b.threads).toHaveCount(5);
});

for (const name of Object.keys(THREAD_FILTERS) as FilterName[]) {
  test(`「${name}」の絞り込み中も、一括で開閉した状態を切り替え・解除のあとまで保つ`, async ({
    page,
    baseURL,
  }) => {
    const api = clientOf(baseURL);
    await saveFilters(api, name);
    const first = await createTask(api, nameOf("一括1"), 6);
    const second = await createTask(api, nameOf("一括2"), 1);
    await page.goto("/tasks#token=e2e-token");
    const a = taskIn(page, first);
    const b = taskIn(page, second);
    await expect(a.toggle).toHaveAttribute("aria-expanded", "false");
    await expect(b.toggle).toHaveAttribute("aria-expanded", "false");

    await runPalette(page, "タスクのスレッド一覧をすべて展開");
    for (const next of [undefined, "未着手", "条件なし", name] as const) {
      if (next) await switchFilter(page, next);
      await expect(a.threads).toHaveCount(5);
      await expect(b.threads).toHaveCount(1);
    }
    await runPalette(page, "タスクのスレッド一覧をすべて折りたたむ");
    for (const next of [undefined, "未着手", "条件なし", name] as const) {
      if (next) await switchFilter(page, next);
      await expect(a.toggle).toHaveAttribute("aria-expanded", "false");
      await expect(b.toggle).toHaveAttribute("aria-expanded", "false");
    }
  });
}

test("フィルタ外で一時的に出した選択中のスレッドは、条件に合うようになっても隠れない", async ({
  page,
  baseURL,
}) => {
  const api = clientOf(baseURL);
  await saveFilters(api, "生成中");
  const task = await createTask(api, nameOf("選択中"), 1);
  const other = await createTask(api, nameOf("ほか"), 1);
  const [chatId] = task.chatIds;
  if (chatId === undefined) throw new Error("会話がありません");
  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const target = taskIn(page, task);
  const rest = taskIn(page, other);
  // 条件に合わないスレッドを概要から開くと、選択中の行だけを一時的に出す
  await page
    .getByRole("main")
    .getByText(`${task.name}の作業1`, { exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(`${baseURL}${pathForChat(chatId)}`);
  await expect(target.threads).toHaveCount(1);

  // 送信して「回答生成中」に合うようになっても、出したまま
  const main = page.getByRole("region", { name: "メインのチャット" });
  await main.getByRole("button", { name: "メッセージを追加" }).click();
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill("止めるまで待つ");
  await input.press("Enter");
  await expect(
    target.threads.getByLabel("生成中", { exact: true }),
  ).toHaveCount(1);
  await expect(
    target.threads.and(page.locator("[data-filter-selection-exception]")),
  ).toHaveCount(0);
  await shot(page, "selected-matched");
  await api.chat.stop({ chatId });

  // 別の条件へ切り替えても選択中のタスクだけが開いている
  await switchFilter(page, "回答完了");
  await expect(target.threads).toHaveCount(1);
  await expect(rest.toggle).toHaveAttribute("aria-expanded", "false");

  // 利用者が閉じたら、切り替えても開き直さない
  await target.toggle.click();
  await expect(target.threads).toHaveCount(0);
  for (const name of ["アーカイブなし", "未着手", "直近"] as const) {
    await switchFilter(page, name);
    await expect(target.toggle).toHaveAttribute("aria-expanded", "false");
  }
  await target.toggle.click();
  await expect(target.threads).toHaveCount(1);
  // 合わない条件へ切り替えても、選択中のスレッドは出したまま
  await switchFilter(page, "生成中");
  await expect(target.threads).toHaveCount(1);
});

test("一致が 0 件の条件から切り替えても開かず、最初のスレッドが加わったときは今までどおり開く", async ({
  page,
  baseURL,
}) => {
  const api = clientOf(baseURL);
  await saveFilters(api, "生成中");
  const closed = await createTask(api, nameOf("閉じたまま"), 1);
  const empty = await createTask(api, nameOf("空"), 0);
  await page.goto("/tasks#token=e2e-token");
  const a = taskIn(page, closed);
  const b = taskIn(page, empty);
  for (const name of ["アーカイブなし", "生成中", "未着手"] as const) {
    await switchFilter(page, name);
    if (name === "生成中") await expect(a.toggle).toHaveCount(0);
    else await expect(a.toggle).toHaveAttribute("aria-expanded", "false");
  }
  await expect(b.toggle).toHaveCount(0);
  await createThread(api, `${empty.name}の作業`, empty.id);
  await expect(b.toggle).toHaveAttribute("aria-expanded", "true");
  await expect(b.threads).toHaveCount(1);
  await expect(a.toggle).toHaveAttribute("aria-expanded", "false");
});

test("再読み込みでスレッドがタスクより遅く届いても、閉じた一覧を開き直さない", async ({
  page,
  baseURL,
}) => {
  const api = clientOf(baseURL);
  await saveFilters(api, "アーカイブなし");
  const task = await createTask(api, nameOf("閉じておく"), 1);
  await page.route("**/orpc/chats/list", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  await page.goto("/tasks#token=e2e-token");
  const target = taskIn(page, task);
  await expect(target.toggle).toHaveAttribute("aria-expanded", "false");
  await target.toggle.click();
  await target.toggle.click();
  await page.reload();
  await expect(target.toggle).toHaveAttribute("aria-expanded", "false");
  await switchFilter(page, "条件なし");
  await expect(target.toggle).toHaveAttribute("aria-expanded", "false");
});

test("未所属のスレッドは、スレッドの条件で絞り込むと今までどおり開く", async ({
  page,
  baseURL,
}) => {
  const api = clientOf(baseURL);
  await saveFilters(api);
  const chat = await api.chats.create({});
  await api.chats.rename({ id: chat.id, title: nameOf("未所属") });
  await page.goto("/tasks#token=e2e-token");
  const toggle = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .getByRole("button", { name: /未所属.*スレッド一覧|未所属のスレッド/ })
    .and(page.locator("[aria-expanded]"));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await switchFilter(page, "アーカイブなし");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  // 絞り込み中に閉じたら、スレッドの条件のあいだは閉じたまま
  await toggle.click();
  await switchFilter(page, "直近");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await switchFilter(page, "条件なし");
  await switchFilter(page, "アーカイブなし");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});
