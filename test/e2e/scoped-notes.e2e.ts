import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "@playwright/test";
import { expect, type Locator, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

// #1070: CI の失敗に限り、合成データのサイドチャットの通信順序・保存状態・描画状態を区別して出す。
type SideTrace = {
  started: number;
  expectedTerm: string;
  question: string;
  sideId?: string;
  events: { at: number; endpoint: string; detail: unknown }[];
};
const sideTraces = new WeakMap<Page, SideTrace>();

const getRpc = (request: Request) => {
  const endpoint = new URL(request.url()).pathname.replace(/^\/orpc\//, "");
  if (
    !["chat/branch", "chats/get", "chat/reconnect", "wiki/chatPages"].includes(
      endpoint,
    )
  )
    return undefined;
  try {
    const input = request.postDataJSON()?.json;
    return { endpoint, id: input?.branchId ?? input?.chatId ?? input?.id };
  } catch {
    return undefined;
  }
};

const messageFacts = (
  result: {
    chat?: { status?: string };
    messages?: {
      role?: string;
      parts?: { type?: string; text?: string }[];
      metadata?: {
        wiki?: { pages?: unknown[] };
        citations?: { sources?: unknown[] };
      };
    }[];
  },
  trace: SideTrace,
) => {
  const messages = result.messages ?? [];
  const last = messages.at(-1);
  return {
    status: result.chat?.status,
    messageCount: messages.length,
    lastRole: last?.role,
    lastHasQuestion: last?.parts?.some((p) => p.text?.includes(trace.question)),
    lastHasTerm: last?.parts?.some((p) => p.text?.includes(trace.expectedTerm)),
    wikiPages: last?.metadata?.wiki?.pages?.length ?? 0,
    citations: last?.metadata?.citations?.sources?.length ?? 0,
  };
};

const traceSideChat = (page: Page, question: string, expectedTerm: string) => {
  const trace: SideTrace = {
    started: Date.now(),
    expectedTerm,
    question,
    events: [],
  };
  sideTraces.set(page, trace);
  const add = (endpoint: string, detail: unknown) => {
    if (trace.events.length < 100) {
      trace.events.push({ at: Date.now() - trace.started, endpoint, detail });
    }
  };
  const tracked = (request: Request) => {
    const rpc = getRpc(request);
    return trace.sideId !== undefined && rpc?.id === trace.sideId
      ? rpc
      : undefined;
  };
  page.on("request", (request) => {
    const rpc = getRpc(request);
    if (rpc?.endpoint === "chat/branch" && typeof rpc.id === "string") {
      trace.sideId ??= rpc.id;
    }
    if (tracked(request) !== undefined && rpc !== undefined)
      add(rpc.endpoint, "request");
  });
  page.on("requestfinished", (request) => {
    const rpc = tracked(request);
    if (rpc !== undefined) add(rpc.endpoint, "finished");
  });
  page.on("requestfailed", (request) => {
    const rpc = tracked(request);
    if (rpc !== undefined) add(rpc.endpoint, "failed");
  });
  page.on("response", async (response: Response) => {
    const rpc = tracked(response.request());
    if (rpc === undefined) return;
    add(rpc.endpoint, { response: response.status() });
    if (!response.ok()) return;
    try {
      if (rpc.endpoint === "chats/get") {
        add(rpc.endpoint, messageFacts((await response.json()).json, trace));
      } else if (rpc.endpoint === "wiki/chatPages") {
        const pages = (await response.json()).json as { title: string }[];
        add(rpc.endpoint, {
          pages: pages.length,
          hasTerm: pages.some((p) => p.title === trace.expectedTerm),
        });
      }
    } catch {
      add(rpc.endpoint, "response unavailable");
    }
  });
};

test.afterEach(async ({ page }, info) => {
  const trace = sideTraces.get(page);
  if (trace === undefined || info.status === info.expectedStatus) return;
  const pane = await page
    .locator('aside[aria-label="サイドチャット"]')
    .evaluateAll(
      (panes, { question, expectedTerm }) =>
        panes.map((pane) => {
          const answers = pane.querySelectorAll("[data-assistant-message]");
          const latest = answers[answers.length - 1]?.textContent ?? "";
          return {
            answers: answers.length,
            lastHasQuestion: latest.includes(question),
            lastHasTerm: latest.includes(expectedTerm),
            termButtons: [
              ...pane.querySelectorAll("button[data-wiki-term]"),
            ].filter((el) => el.textContent?.includes(expectedTerm)).length,
            citationNavs: pane.querySelectorAll(
              'nav[aria-label="参照した Wiki"]',
            ).length,
            loading: pane.textContent?.includes("サイドチャットを読み込み中"),
            alerts: pane.querySelectorAll('[role="alert"]').length,
          };
        }),
      { question: trace.question, expectedTerm: trace.expectedTerm },
    )
    .catch(() => []);
  let saved: unknown;
  if (trace.sideId !== undefined) {
    const res = await page.request
      .post("/orpc/chats/get", {
        headers: { Authorization: `Bearer ${TOKEN}` },
        data: { json: { id: trace.sideId } },
        timeout: 1500,
      })
      .catch(() => undefined);
    if (res?.ok()) saved = messageFacts((await res.json()).json, trace);
  }
  // 質問・本文・ID・トークンそのものは記録しない。
  console.warn(
    "scoped-notes side-chat diagnostics",
    JSON.stringify({
      events: trace.events,
      pane,
      saved,
      elapsed: Date.now() - trace.started,
    }),
  );
});

const open = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
};

const openComposer = async (page: Page) => {
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  const opener = page
    .getByRole("region", { name: "メインのチャット" })
    .getByTestId("open-composer");
  await expect(box.or(opener).first()).toBeVisible();
  if (!(await box.isVisible())) {
    await opener.click({ timeout: 3_000 }).catch(() => {});
  }
  await expect(box).toBeVisible();
};

const send = async (page: Page, text: string) => {
  await openComposer(page);
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill(text);
  await box.press("Enter");
};

const selectTextIn = async (container: Locator, text: string) => {
  await container.evaluate((el, needle) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null = walker.nextNode();
    while (node !== null) {
      const idx = node.textContent?.indexOf(needle) ?? -1;
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needle.length);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        return;
      }
      node = walker.nextNode();
    }
    throw new Error(`Text not found: ${needle}`);
  }, text);
};

const createNewThreadFor = async (
  page: Page,
  ownerSelector: string,
): Promise<string> => {
  const before = page.url();
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const row = tree.locator(`${ownerSelector} > div.group`);
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await row.getByRole("button", { name: /に新しいスレッド$/ }).click();
  await expect(page).not.toHaveURL(before);
  await expect(page).toHaveURL(/\/c\/.+/);
  return new URL(page.url()).pathname.replace(/^\/c\//, "");
};

test.describe("回答からスレッド限定・タスク限定ノートを作成する（#407）", () => {
  test("未所属スレッドでスレッド限定ノートを作成でき、同じスレッドの分岐やタスク移動後も開ける", async ({
    page,
  }) => {
    await open(page);
    const chatId = await createNewThreadFor(page, "li[data-unassigned]");

    await send(page, "スレッド限定の分散ロックについて");
    const main = page.getByRole("main");
    await expect(
      main.getByText("了解: スレッド限定の分散ロックについて"),
    ).toBeVisible();

    const answer = main.locator("[data-assistant-message]").last();
    await selectTextIn(answer, "分散ロック");

    const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
    await popup.getByRole("button", { name: "ノートを作成" }).click();
    const menu = popup.getByRole("menu", { name: "ノートの作成先" });
    await expect(menu.getByRole("menuitem")).toHaveText([
      "このスレッドだけに作成",
    ]);
    await menu
      .getByRole("menuitem", { name: "このスレッドだけに作成" })
      .click();

    const term = main.locator("button[data-wiki-term]", {
      hasText: "分散ロック",
    });
    await expect(term).toBeVisible();
    await term.click();

    const pane = page.getByRole("complementary", { name: "ノート" });
    await expect(pane).toContainText("スレッド限定ノート");
    await expect(pane).toContainText("分散ロック は回答に出てきた語。");
    await expect(pane.getByRole("button", { name: "Wiki で開く" })).toHaveCount(
      0,
    );
    await pane.getByRole("button", { name: "ノートを閉じる" }).click();

    // 同じスレッドの分岐（サイドチャット）からも AI 参照・用語リンクで開ける
    await selectTextIn(answer, "スレッド限定");
    await popup.getByRole("button", { name: "質問", exact: true }).click();
    await popup.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
    const side = page.getByRole("complementary", { name: "サイドチャット" });
    const sideBox = side.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    traceSideChat(page, "分散ロックの補足を教えて", "分散ロック");
    await sideBox.fill("分散ロックの補足を教えて");
    await sideBox.press("Enter");
    const sideTerm = side.locator("button[data-wiki-term]", {
      hasText: "分散ロック",
    });
    await expect(sideTerm).toBeVisible();
    // 分岐の AI にもスレッド限定ノートが参照資料として渡される
    await expect(
      side.getByRole("navigation", { name: "参照した Wiki" }),
    ).toContainText("分散ロック");
    await sideTerm.click();
    await expect(pane).toContainText("スレッド限定ノート");
    await expect(pane).toContainText("分散ロック は回答に出てきた語。");
    await pane.getByRole("button", { name: "ノートを閉じる" }).click();

    // あとからこのスレッドをタスクに移動しても、スレッド限定ノートは紐づいたまま開ける
    const taskRes = await page.request.post("/orpc/tasks/create", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: { name: `スレッド移行先-${Date.now()}` } },
    });
    expect(taskRes.ok()).toBe(true);
    const { json: task } = await taskRes.json();
    const moveRes = await page.request.post("/orpc/chats/setTask", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: { id: chatId, taskId: task.id } },
    });
    expect(moveRes.ok()).toBe(true);

    await page.goto(`/c/${chatId}`);
    const movedTerm = page
      .getByRole("main")
      .locator("button[data-wiki-term]", { hasText: "分散ロック" });
    await expect(movedTerm).toBeVisible();
    await movedTerm.click();
    await expect(pane).toContainText("スレッド限定ノート");
  });

  test("タスク所属スレッドではタスク限定ノートを作成でき、同じタスクの別スレッドから開け、Wiki 一覧や別タスクには出ない", async ({
    page,
  }) => {
    await open(page);

    // 1. Wiki ありタスク A と別タスク B を作成
    const taskARes = await page.request.post("/orpc/tasks/create", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: { name: `タスク限定検証A-${Date.now()}` } },
    });
    expect(taskARes.ok()).toBe(true);
    const { json: taskA } = await taskARes.json();

    const taskBRes = await page.request.post("/orpc/tasks/create", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: { name: `タスク限定検証B-${Date.now()}` } },
    });
    expect(taskBRes.ok()).toBe(true);
    const { json: taskB } = await taskBRes.json();

    // Wiki に同名ノート「合意形成」を先に作っておき、あとでタスク限定ノートが優先されることも確認する
    const wikiNoteRes = await page.request.post("/orpc/wiki/create", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: {
        json: {
          taskId: taskA.id,
          title: "合意形成",
          aliases: [],
          body: "これは Wiki 側の合意形成ノートです。",
        },
      },
    });
    expect(wikiNoteRes.ok()).toBe(true);

    await page.reload();
    await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

    await createNewThreadFor(page, `li[data-task-id="${taskA.id}"]`);
    await send(page, "合意形成とサーキットブレーカーについて");
    const main = page.getByRole("main");
    const answer = main.locator("[data-assistant-message]").last();
    await expect(answer).toContainText("サーキットブレーカーについて");

    await selectTextIn(answer, "サーキットブレーカー");
    const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
    await popup.getByRole("button", { name: "ノートを作成" }).click();
    const menu = popup.getByRole("menu", { name: "ノートの作成先" });
    // タスク所属＋Wikiあり → タスク限定とWikiのみ（スレッド限定は出ない）
    await expect(menu.getByRole("menuitem")).toHaveText([
      "このタスクだけに作成",
      "Wikiに作成",
    ]);
    await menu.getByRole("menuitem", { name: "このタスクだけに作成" }).click();

    const taskTerm = main.locator("button[data-wiki-term]", {
      hasText: "サーキットブレーカー",
    });
    await expect(taskTerm).toBeVisible();
    await taskTerm.click();
    const pane = page.getByRole("complementary", { name: "ノート" });
    await expect(pane).toContainText("タスク限定ノート");
    await expect(pane).toContainText(
      "サーキットブレーカー は回答に出てきた語。",
    );
    await expect(pane.getByRole("button", { name: "Wiki で開く" })).toHaveCount(
      0,
    );
    await pane.getByRole("button", { name: "ノートを閉じる" }).click();

    // 同名のタスク限定ノート「合意形成」を作ると、Wiki 側ではなくタスク限定が優先して開く
    await selectTextIn(answer, "合意形成");
    await popup.getByRole("button", { name: "ノートを作成" }).click();
    await popup.getByRole("menuitem", { name: "このタスクだけに作成" }).click();
    // タスク限定版が生成され、クリックするとタスク限定ノートが開く
    await expect(main.locator("[data-wiki-term-pending]")).toHaveCount(0);
    await expect(async () => {
      await main
        .locator("button[data-wiki-term]", { hasText: "合意形成" })
        .first()
        .click();
      await expect(pane).toContainText("タスク限定ノート", { timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    await expect(pane).toContainText("合意形成 は回答に出てきた語。");
    await pane.getByRole("button", { name: "ノートを閉じる" }).click();

    // 同じタスクの別スレッドからもタスク限定ノートを開ける
    await createNewThreadFor(page, `li[data-task-id="${taskA.id}"]`);
    await send(page, "別スレッドでサーキットブレーカーを確認");
    const secondAnswer = main.locator("[data-assistant-message]").last();
    await expect(secondAnswer).toContainText("サーキットブレーカー");
    const secondThreadTerm = main.locator("button[data-wiki-term]", {
      hasText: "サーキットブレーカー",
    });
    await expect(secondThreadTerm).toBeVisible();
    await secondThreadTerm.click();
    await expect(pane).toContainText("タスク限定ノート");
    await pane.getByRole("button", { name: "ノートを閉じる" }).click();

    // 別タスク B のスレッドでは表示されない
    await createNewThreadFor(page, `li[data-task-id="${taskB.id}"]`);
    await send(page, "別タスクでサーキットブレーカーを確認");
    await expect(
      main.getByText("了解: 別タスクでサーキットブレーカーを確認"),
    ).toBeVisible();
    await expect(
      main.locator("button[data-wiki-term]", {
        hasText: "サーキットブレーカー",
      }),
    ).toHaveCount(0);

    // タスク A の Wiki 一覧にも表示されない
    await page.goto(`/t/${taskA.id}/wiki`);
    const wikiNav = page.getByRole("navigation", { name: "ノート一覧" });
    await expect(wikiNav.getByText("合意形成")).toBeVisible();
    await expect(wikiNav.getByText("サーキットブレーカー")).toHaveCount(0);
  });

  test("利用中の Wiki がないタスクでは「このタスクだけに作成」だけが表示され作成できる", async ({
    page,
  }) => {
    await open(page);
    const customDir = mkdtempSync(path.join(tmpdir(), "monet-nowiki-env-"));
    try {
      const envRes = await page.request.post("/orpc/environments/create", {
        headers: { Authorization: `Bearer ${TOKEN}` },
        data: {
          json: {
            name: `Wikiなし環境-${Date.now()}`,
            directories: [customDir],
            wikiId: null,
          },
        },
      });
      expect(envRes.ok()).toBe(true);
      const { json: env } = await envRes.json();

      const taskRes = await page.request.post("/orpc/tasks/create", {
        headers: { Authorization: `Bearer ${TOKEN}` },
        data: {
          json: {
            name: `Wikiなしタスク-${Date.now()}`,
            environmentId: env.id,
          },
        },
      });
      expect(taskRes.ok()).toBe(true);
      const { json: task } = await taskRes.json();

      await page.reload();
      await expect(
        page.locator('main[data-claude-state="ready"]'),
      ).toBeVisible();

      await createNewThreadFor(page, `li[data-task-id="${task.id}"]`);
      await send(page, "バックプレッシャーの設計");
      const main = page.getByRole("main");
      await expect(
        main.getByText("了解: バックプレッシャーの設計"),
      ).toBeVisible();

      const answer = main.locator("[data-assistant-message]").last();
      await selectTextIn(answer, "バックプレッシャー");
      const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
      await popup.getByRole("button", { name: "ノートを作成" }).click();
      const menu = popup.getByRole("menu", { name: "ノートの作成先" });
      await expect(menu.getByRole("menuitem")).toHaveText([
        "このタスクだけに作成",
      ]);
      await menu
        .getByRole("menuitem", { name: "このタスクだけに作成" })
        .click();

      const term = main.locator("button[data-wiki-term]", {
        hasText: "バックプレッシャー",
      });
      await expect(term).toBeVisible();
      await term.click();
      const pane = page.getByRole("complementary", { name: "ノート" });
      await expect(pane).toContainText("タスク限定ノート");
      await expect(pane).toContainText(
        "バックプレッシャー は回答に出てきた語。",
      );
    } finally {
      rmSync(customDir, { recursive: true, force: true });
    }
  });
});

test("タスク概要の「このタスクのノート」にタスク限定ノートを一覧し、右側のペインで開ける（#447）", async ({
  page,
  context,
}) => {
  await open(page);
  const create = async (name: string) => {
    const res = await page.request.post("/orpc/tasks/create", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: { name } },
    });
    expect(res.ok()).toBe(true);
    return (await res.json()).json as { id: string };
  };
  const taskA = await create(`ノート一覧A-${Date.now()}`);
  const taskB = await create(`ノート一覧B-${Date.now()}`);
  // Wiki のノートは一覧に出さない
  const wikiRes = await page.request.post("/orpc/wiki/create", {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: {
      json: { taskId: taskA.id, title: "Wiki のノート", aliases: [], body: "" },
    },
  });
  expect(wikiRes.ok()).toBe(true);

  // タスク A の概要を開いておく。まだタスク限定ノートが無いので欄は出ない
  await page.goto(`/t/${taskA.id}`);
  const list = page.getByRole("list", { name: "このタスクのノート" });
  await expect(
    page.getByRole("button", { name: "新しいスレッド", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "このタスクのノート" }),
  ).toHaveCount(0);

  // 別のタブで、タスク A のスレッドの回答からタスク限定ノートを作る
  const other = await context.newPage();
  await open(other);
  await createNewThreadFor(other, `li[data-task-id="${taskA.id}"]`);
  await send(other, "サーキットブレーカーについて");
  const main = other.getByRole("main");
  const answer = main.locator("[data-assistant-message]").last();
  await expect(answer).toContainText("サーキットブレーカーについて");
  await selectTextIn(answer, "サーキットブレーカー");
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "ノートを作成" }).click();
  await popup.getByRole("menuitem", { name: "このタスクだけに作成" }).click();
  await expect(
    main.locator("button[data-wiki-term]", { hasText: "サーキットブレーカー" }),
  ).toBeVisible();
  // スレッド限定ノートは、未所属のスレッドで作る（タスクの一覧には出ない）
  await createNewThreadFor(other, "li[data-unassigned]");
  await send(other, "スレッド限定の語について");
  const unassignedAnswer = main.locator("[data-assistant-message]").last();
  await expect(unassignedAnswer).toContainText("スレッド限定の語について");
  await selectTextIn(unassignedAnswer, "スレッド限定の語");
  await popup.getByRole("button", { name: "ノートを作成" }).click();
  await popup.getByRole("menuitem", { name: "このスレッドだけに作成" }).click();
  await expect(
    main.locator("button[data-wiki-term]", { hasText: "スレッド限定の語" }),
  ).toBeVisible();
  await other.close();

  // 開き直さなくても一覧に出る。Wiki・スレッド限定のノートは出ない
  await expect(list.getByRole("button")).toHaveCount(1, { timeout: 10_000 });
  const item = list.getByRole("button", { name: /サーキットブレーカー/ });
  await expect(item).toBeVisible();
  await expect(list).not.toContainText("Wiki のノート");
  await expect(list).not.toContainText("スレッド限定の語");

  // 押すと右側のペインで開く。ヘッダーは「タスク限定ノート」
  await item.click();
  const pane = page.getByRole("complementary", { name: "ノート" });
  await expect(pane).toContainText("タスク限定ノート");
  await expect(pane).toContainText("サーキットブレーカー は回答に出てきた語。");
  await expect(item).toHaveAttribute("aria-current", "true");
  await pane.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(pane).toHaveCount(0);
  await expect(item).toBeFocused();

  // 別のタスクの概要には出ない
  await page.goto(`/t/${taskB.id}`);
  await expect(
    page.getByRole("button", { name: "新しいスレッド", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "このタスクのノート" }),
  ).toHaveCount(0);
});

test("Wiki の無いタスクでも、タスク限定ノートについて質問でき、同じタスクの別スレッドから質問履歴を開ける（#442）", async ({
  page,
}) => {
  await open(page);
  const customDir = mkdtempSync(path.join(tmpdir(), "monet-task-note-ask-"));
  try {
    const headers = { Authorization: `Bearer ${TOKEN}` };
    const envRes = await page.request.post("/orpc/environments/create", {
      headers,
      data: {
        json: {
          name: `ノート質問環境-${Date.now()}`,
          directories: [customDir],
          wikiId: null,
        },
      },
    });
    expect(envRes.ok()).toBe(true);
    const { json: env } = await envRes.json();
    const taskRes = await page.request.post("/orpc/tasks/create", {
      headers,
      data: {
        json: { name: `ノート質問タスク-${Date.now()}`, environmentId: env.id },
      },
    });
    expect(taskRes.ok()).toBe(true);
    const { json: task } = await taskRes.json();
    await page.reload();
    await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

    // 回答からタスク限定ノートを作る
    const owner = `li[data-task-id="${task.id}"]`;
    await createNewThreadFor(page, owner);
    await send(page, "冪等性キーの設計");
    const main = page.getByRole("main");
    await expect(main.getByText("了解: 冪等性キーの設計")).toBeVisible();
    const answer = main.locator("[data-assistant-message]").last();
    await selectTextIn(answer, "冪等性キー");
    const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
    await popup.getByRole("button", { name: "ノートを作成" }).click();
    await popup
      .getByRole("menu", { name: "ノートの作成先" })
      .getByRole("menuitem", { name: "このタスクだけに作成" })
      .click();
    const term = main.locator("button[data-wiki-term]", {
      hasText: "冪等性キー",
    });
    await expect(term).toBeVisible();

    // ヘッダーの「このノートについて質問」メニューから、ノートを開いたまま右にサイドチャットを開く
    await term.click();
    const note = page.getByRole("complementary", { name: "ノート" });
    await expect(note).toContainText("タスク限定ノート");
    const ask = note.getByRole("button", { name: "このノートについて質問" });
    const askInNote = async (choice = "新しいチャットで質問") => {
      await ask.click();
      await note
        .getByRole("menu", { name: "質問先を選択" })
        .getByRole("menuitem", { name: choice, exact: true })
        .click();
    };
    const side = page.getByRole("complementary", { name: "サイドチャット" });
    const composer = side.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    await askInNote();
    await expect(composer).toBeFocused();
    await expect(note).toBeVisible();

    // 本文を選ばずに質問すると、そのノートを参照して回答する
    const question = "このノートを要約して";
    await composer.fill(question);
    await composer.press("Enter");
    await expect(side.getByText(question, { exact: true })).toBeVisible();
    await expect(side.getByLabel("出典 1: Wiki「冪等性キー」")).toBeVisible();

    // 前の会話に続けると、すでに開いているカラムに移る
    await askInNote("前の会話に続ける");
    await expect(composer).toBeFocused();
    await expect(side).toHaveCount(1);

    // 同じタスクの別スレッドから同じノートを開いて質問すると、前の質問と回答が見える
    await createNewThreadFor(page, owner);
    await send(page, "冪等性キーの続き");
    // タスク限定ノートを参照資料にして回答する（回答の語句は用語リンクになる）
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      "冪等性キーの続き",
    );
    await main
      .locator("button[data-wiki-term]", { hasText: "冪等性キー" })
      .last()
      .click();
    await expect(note).toContainText("タスク限定ノート");
    await askInNote("前の会話に続ける");
    await expect(composer).toBeFocused();
    await expect(side.getByText(question, { exact: true })).toBeVisible();
  } finally {
    rmSync(customDir, { recursive: true, force: true });
  }
});

test("Wiki の無いタスクでも、会話の Wiki ツールでタスク限定ノートを作成・更新でき、開き直さずにタスク概要のノート一覧に出る（#456）", async ({
  page,
  context,
}) => {
  await open(page);
  const customDir = mkdtempSync(path.join(tmpdir(), "monet-task-note-tool-"));
  try {
    const headers = { Authorization: `Bearer ${TOKEN}` };
    const envRes = await page.request.post("/orpc/environments/create", {
      headers,
      data: {
        json: {
          name: `ノートツール環境-${Date.now()}`,
          directories: [customDir],
          wikiId: null,
        },
      },
    });
    expect(envRes.ok()).toBe(true);
    const { json: env } = await envRes.json();
    const taskRes = await page.request.post("/orpc/tasks/create", {
      headers,
      data: {
        json: {
          name: `ノートツールタスク-${Date.now()}`,
          environmentId: env.id,
        },
      },
    });
    expect(taskRes.ok()).toBe(true);
    const { json: task } = await taskRes.json();

    // タスクの概要を開いておく。まだタスク限定ノートが無いので欄は出ない
    await page.goto(`/t/${task.id}`);
    await expect(
      page.getByRole("button", { name: "新しいスレッド", exact: true }),
    ).toBeVisible();
    const list = page.getByRole("list", { name: "このタスクのノート" });
    await expect(
      page.getByRole("heading", { name: "このタスクのノート" }),
    ).toHaveCount(0);

    // 別のタブで、タスクのスレッドの Claude に create_page（scope: task）で書いてもらう
    const other = await context.newPage();
    await open(other);
    await createNewThreadFor(other, `li[data-task-id="${task.id}"]`);
    const main = other.getByRole("main");
    const answers = main.locator("[data-assistant-message]", {
      hasText: "タスク限定ノートの「候補者メモ」に書きました。",
    });
    await send(other, "タスク限定ノートに書く: 候補者メモ|一次面接は合格");
    await expect(answers).toHaveCount(1);

    // 開き直さなくても、タスク概要のノート一覧に出る
    const item = list.getByRole("button", { name: /候補者メモ/ });
    await expect(item).toBeVisible({ timeout: 10_000 });

    // 同じタイトルなら、一覧の id で update_page して書き換える（新しく作らない）
    await send(other, "タスク限定ノートに書く: 候補者メモ|二次面接へ進む");
    await expect(answers).toHaveCount(2);
    await other.close();
    await expect(list.getByRole("button")).toHaveCount(1);
    await item.click();
    const pane = page.getByRole("complementary", { name: "ノート" });
    await expect(pane).toContainText("タスク限定ノート");
    await expect(pane).toContainText("二次面接へ進む");
  } finally {
    rmSync(customDir, { recursive: true, force: true });
  }
});

test.describe("すべてのノートで、選択範囲から質問・ノート作成ができる（#556）", () => {
  const headers = { Authorization: `Bearer ${TOKEN}` };

  test("スレッド限定ノートの選択範囲から、同じスレッドにノートを作り、引用してサイドチャットで質問できる", async ({
    page,
  }) => {
    await open(page);
    await createNewThreadFor(page, "li[data-unassigned]");
    await send(page, "スレッド限定の整合性モデルについて");
    const main = page.getByRole("main");
    const answer = main.locator("[data-assistant-message]").last();
    await expect(answer).toContainText("整合性モデルについて");
    await selectTextIn(answer, "整合性モデル");
    const popup = page.getByRole("toolbar", { name: "選択範囲の操作" });
    await popup.getByRole("button", { name: "ノートを作成" }).click();
    await popup
      .getByRole("menuitem", { name: "このスレッドだけに作成" })
      .click();
    const term = main.locator("button[data-wiki-term]", {
      hasText: "整合性モデル",
    });
    await expect(term).toBeVisible();
    await term.click();
    const notes = page.getByRole("complementary", { name: "ノート" });
    const note = notes.first();
    await expect(note).toContainText("スレッド限定ノート");
    const body = note.locator("[data-wiki-page-body]");
    await expect(body).toContainText("整合性モデル は回答に出てきた語。");

    // 選んだ語句のノートを、同じスレッドのスレッド限定ノートとして作る
    await selectTextIn(body, "生成したページ");
    await popup.getByRole("button", { name: "ノートを作成" }).click();
    const created = body.locator("button[data-wiki-term]", {
      hasText: "生成したページ",
    });
    await expect(created).toBeVisible();
    await created.click();
    await expect(notes).toHaveCount(2);
    await expect(notes.last()).toContainText("スレッド限定ノート");
    await expect(notes.last()).toContainText(
      "生成したページ は回答に出てきた語。",
    );
    await notes.last().getByRole("button", { name: "ノートを閉じる" }).click();

    // 選んだ部分を引用して質問すると、ノートを開いたままサイドチャットを開き、入力欄に移る
    await selectTextIn(body, "回答に出てきた語");
    await popup.getByRole("button", { name: "質問", exact: true }).click();
    const side = page.getByRole("complementary", { name: "サイドチャット" });
    const composer = side.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    await expect(side.locator("blockquote")).toHaveText("回答に出てきた語");
    await expect(composer).toBeFocused();
    await expect(note).toBeVisible();

    // 質問に出てこなくても、引用元のノートを参照資料にして回答する
    traceSideChat(page, "これはどういう意味？", "整合性モデル");
    await composer.fill("これはどういう意味？");
    await composer.press("Enter");
    await expect(
      side.getByText("これはどういう意味？", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      side.getByRole("navigation", { name: "参照した Wiki" }),
    ).toContainText("整合性モデル");
    await expect(side.locator("blockquote").first()).toHaveText(
      "回答に出てきた語",
    );
  });

  test("タスク概要から開いたタスク限定ノートの選択範囲から、質問・ノート作成ができる", async ({
    page,
  }) => {
    await open(page);
    const taskRes = await page.request.post("/orpc/tasks/create", {
      headers,
      data: { json: { name: `選択範囲タスク-${Date.now()}` } },
    });
    expect(taskRes.ok()).toBe(true);
    const { json: task } = await taskRes.json();
    await page.reload();
    await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

    await createNewThreadFor(page, `li[data-task-id="${task.id}"]`);
    await send(page, "リトライ戦略について");
    const main = page.getByRole("main");
    const answer = main.locator("[data-assistant-message]").last();
    await expect(answer).toContainText("リトライ戦略について");
    await selectTextIn(answer, "リトライ戦略");
    const popup = page.getByRole("toolbar", { name: "選択範囲の操作" });
    await popup.getByRole("button", { name: "ノートを作成" }).click();
    await popup.getByRole("menuitem", { name: "このタスクだけに作成" }).click();
    await expect(
      main.locator("button[data-wiki-term]", { hasText: "リトライ戦略" }),
    ).toBeVisible();

    await page.goto(`/t/${task.id}`);
    const list = page.getByRole("list", { name: "このタスクのノート" });
    await list.getByRole("button", { name: /リトライ戦略/ }).click();
    const note = page.getByRole("complementary", { name: "ノート" });
    await expect(note).toContainText("タスク限定ノート");
    const body = note.locator("[data-wiki-page-body]");
    await expect(body).toContainText("リトライ戦略 は回答に出てきた語。");

    // 引用して質問すると、ノートを開いたまま右にサイドチャットを開く
    await selectTextIn(body, "回答に出てきた語");
    await popup.getByRole("button", { name: "質問", exact: true }).click();
    const side = page.getByRole("complementary", { name: "サイドチャット" });
    const composer = side.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    await expect(side.locator("blockquote")).toHaveText("回答に出てきた語");
    await expect(composer).toBeFocused();
    await expect(note).toBeVisible();
    await composer.fill("これはどういう意味？");
    await composer.press("Enter");
    await expect(
      side.getByText("これはどういう意味？", { exact: true }).first(),
    ).toBeVisible();
    await expect(side.getByLabel("出典 1: Wiki「リトライ戦略」")).toBeVisible();

    // 選んだ語句のノートは、同じタスクのタスク限定ノートとして作る
    await selectTextIn(body, "生成したページ");
    await popup.getByRole("button", { name: "ノートを作成" }).click();
    await expect(
      body.locator("button[data-wiki-term]", { hasText: "生成したページ" }),
    ).toBeVisible();
    await expect(list.getByRole("button")).toHaveCount(2, { timeout: 10_000 });
    await expect(
      list.getByRole("button", { name: /生成したページ/ }),
    ).toBeVisible();

    // タスク限定ノートのスレッドをサイドバーから開き直す（#875）。
    await page.goto("/tasks");
    await page
      .locator(`li[data-task-id="${task.id}"]`)
      .getByText("これはどういう意味？ の論点")
      .click();
    await expect(
      page.locator("article [data-wiki-page-body]").first(),
    ).toContainText("リトライ戦略 は回答に出てきた語。");
    await expect(
      side.getByText("これはどういう意味？", { exact: true }).first(),
    ).toBeVisible();
  });

  const setupWiki = async (page: Page) => {
    await open(page);
    const taskRes = await page.request.post("/orpc/tasks/create", {
      headers,
      data: { json: { name: `右側のノート-${Date.now()}` } },
    });
    expect(taskRes.ok()).toBe(true);
    const { json: task } = await taskRes.json();
    const createNote = async (title: string, body: string) => {
      const res = await page.request.post("/orpc/wiki/create", {
        headers,
        data: { json: { taskId: task.id, title, aliases: [], body } },
      });
      expect(res.ok()).toBe(true);
      return (await res.json()).json as { id: string };
    };
    return { task, createNote };
  };

  test("ノート本文から見えるページだけにリンクする（#869）", async ({
    page,
  }) => {
    const { task, createNote } = await setupWiki(page);
    const target = await createNote("参照先", "参照先の本文");
    const source = await createNote(
      "リンクのテスト",
      `[表示名](wiki:${target.id}) [削除済み](wiki:missing) [外部](https://example.org/) [危険](javascript:alert)`,
    );
    await page.goto(`/t/${task.id}/wiki/${source.id}`);
    const content = page.locator("[data-wiki-page-body]");
    await expect(content).toContainText("削除済み");
    await expect(content).not.toContainText("削除済み [blocked]");
    await expect(content.getByRole("link", { name: "削除済み" })).toHaveCount(
      0,
    );
    await expect(content.locator('a[href^="javascript:"]')).toHaveCount(0);
    await expect(content.getByRole("button", { name: "外部" })).toBeVisible();
    await expect(content).toContainText("危険 [blocked]");
    await content.getByRole("link", { name: "表示名" }).click();
    await expect(page.getByText("参照先の本文")).toBeVisible();
  });

  test("Wiki 画面で右側のペインに開いたノートからも、選んだ部分を引用して質問できる", async ({
    page,
  }) => {
    const { task, createNote } = await setupWiki(page);
    const payment = await createNote("決済フロー", "決済フローの説明。");
    await createNote("べき等キー", "べき等キーは再送を見分けるための値。");

    await page.goto(`/t/${task.id}/wiki/${payment.id}`);
    await expect(
      page.getByRole("heading", { name: "決済フロー" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "このノートについて質問" }).click();
    await page
      .getByRole("menu", { name: "質問先を選択" })
      .getByRole("menuitem", { name: "新しいチャットで質問" })
      .click();
    const sides = page.getByRole("complementary", { name: "サイドチャット" });
    const composer = sides
      .first()
      .getByRole("textbox", { name: "サイドチャットのメッセージ" });
    await expect(composer).toBeFocused();
    await composer.fill("べき等キーとの関係は？");
    await composer.press("Enter");

    // 回答の用語から、別のノートを右側のペインで開く
    const term = sides
      .first()
      .locator("button[data-wiki-term]", { hasText: "べき等キー" })
      .last();
    await expect(term).toBeVisible();
    await term.click();
    const pane = page.getByRole("complementary", { name: "ノート" });
    await expect(pane).toContainText("べき等キーは再送を見分けるための値。");

    const popup = page.getByRole("toolbar", { name: "選択範囲の操作" });
    await selectTextIn(pane.locator("[data-wiki-page-body]"), "再送を見分ける");
    await popup.getByRole("button", { name: "質問", exact: true }).click();
    await expect(sides).toHaveCount(2);
    const side = sides.last();
    await expect(side).toContainText("べき等キー");
    await expect(side.locator("blockquote")).toHaveText("再送を見分ける");
    const second = side.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    await expect(second).toBeFocused();
    await expect(pane).toBeVisible();
    await second.fill("どうやって？");
    await second.press("Enter");
    await expect(
      side.getByText("どうやって？", { exact: true }).first(),
    ).toBeVisible();
    await expect(side.getByLabel("出典 1: Wiki「べき等キー」")).toBeVisible();
  });
});

test.describe("「このノートについて質問」の質問先メニュー（#557）", () => {
  test("回答内のノートリンクから開いたノートで、新規・元のチャットに追加・元のチャットから分岐の 3 つを選べる", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1560, height: 900 });
    await open(page);
    const headers = { Authorization: `Bearer ${TOKEN}` };
    const taskRes = await page.request.post("/orpc/tasks/create", {
      headers,
      data: { json: { name: `質問先タスク-${Date.now()}` } },
    });
    expect(taskRes.ok()).toBe(true);
    const { json: task } = await taskRes.json();
    const noteRes = await page.request.post("/orpc/wiki/create", {
      headers,
      data: {
        json: {
          taskId: task.id,
          title: "認証トークン",
          aliases: [],
          body: "認証トークンの有効期限は 15 分。",
        },
      },
    });
    expect(noteRes.ok()).toBe(true);
    await page.reload();
    await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

    const owner = `li[data-task-id="${task.id}"]`;
    await createNewThreadFor(page, owner);
    const main = page.getByRole("main");

    // 1 ターン目（認証トークンへの用語リンクが出る）と 2 ターン目を送る
    await send(page, "認証トークン を確認して");
    await expect(
      main.locator("[data-assistant-message]").first(),
    ).toContainText("認証トークン");
    await send(page, "2 ターン目の確認");
    await expect(main.locator("[data-assistant-message]").nth(1)).toContainText(
      "2 ターン目の確認",
    );
    const originalUrl = page.url();

    // 1 ターン目の回答（2 ターン目を送ると折りたたまれるので展開）の用語リンクからノートペインを開く
    await main
      .getByRole("button", { name: /^回答を開く/ })
      .first()
      .click();
    const firstAnswer = main.locator("[data-assistant-message]").first();
    await firstAnswer
      .locator("button[data-wiki-term]", { hasText: "認証トークン" })
      .first()
      .click();
    const note = page.getByRole("complementary", { name: "ノート" });
    await expect(note).toContainText("認証トークンの有効期限は 15 分。");

    const askButton = note.getByRole("button", {
      name: "このノートについて質問",
    });
    const menu = note.getByRole("menu", { name: "質問先を選択" });

    // 1. 新しいチャットで質問
    await askButton.click();
    await expect(
      menu.getByRole("menuitem", { name: "新しいチャットで質問" }),
    ).toBeVisible();
    await expect(
      menu.getByRole("menuitem", { name: "元のチャットに追加" }),
    ).toBeVisible();
    await expect(
      menu.getByRole("menuitem", { name: "元のチャットから分岐" }),
    ).toBeVisible();
    await menu.getByRole("menuitem", { name: "新しいチャットで質問" }).click();

    const side = page.getByRole("complementary", { name: "サイドチャット" });
    const sideComposer = side.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    await expect(sideComposer).toBeFocused();
    await expect(side.getByTestId("note-ref-chip")).toContainText(
      "認証トークン",
    );
    await sideComposer.fill("新規チャットでの質問");
    await sideComposer.press("Enter");
    await expect(
      side.getByText("新規チャットでの質問", { exact: true }),
    ).toBeVisible();
    await expect(side.getByLabel("出典 1: Wiki「認証トークン」")).toBeVisible();
    await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

    // 2. 元のチャットに追加（元の会話の末尾に続き、URL も変わらない）
    await askButton.click();
    await menu.getByRole("menuitem", { name: "元のチャットに追加" }).click();
    const mainComposer = main.getByRole("textbox", { name: "メッセージ" });
    await expect(mainComposer).toBeFocused();
    await expect(main.getByTestId("note-ref-chip")).toContainText(
      "認証トークン",
    );
    // 質問文にノート名を書かなくても、参照ノートとして本文が渡る
    await mainComposer.fill("有効期限だけ教えて");
    await mainComposer.press("Enter");
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      "有効期限だけ教えて",
    );
    await expect(
      main
        .locator("[data-assistant-message]")
        .last()
        .getByLabel("出典 1: Wiki「認証トークン」"),
    ).toBeVisible();
    await expect(page).toHaveURL(originalUrl);

    // 3. 元のチャットから分岐（1 ターン目の回答を起点に別会話として続く）
    await askButton.click();
    await menu.getByRole("menuitem", { name: "元のチャットから分岐" }).click();
    await expect(mainComposer).toBeFocused();
    await expect(main.getByTestId("note-ref-chip")).toContainText(
      "認証トークン",
    );
    await expect(main.getByTestId("branch-origin")).toBeVisible();
    await mainComposer.fill("別方式を検討したい");
    await mainComposer.press("Enter");
    await expect(page).not.toHaveURL(originalUrl);
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      "別方式を検討したい",
    );
    await expect(
      main
        .locator("[data-assistant-message]")
        .last()
        .getByLabel("出典 1: Wiki「認証トークン」"),
    ).toBeVisible();
    // 1 ターン目からの分岐なので、2 ターン目のやり取りは含まれない
    await expect(main.getByText("2 ターン目の確認")).toHaveCount(0);
  });

  test("スレッド限定ノートでは元のチャットに追加・分岐が使え、Wiki 一覧の元の会話がないノートでは新しいチャットで質問を使える", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1560, height: 900 });
    await open(page);
    const headers = { Authorization: `Bearer ${TOKEN}` };

    // 未所属スレッドでスレッド限定ノートを作る
    await createNewThreadFor(page, "li[data-unassigned]");
    await send(page, "ステートマシン の概要");
    const main = page.getByRole("main");
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      "ステートマシン",
    );
    const answer = main.locator("[data-assistant-message]").last();
    await selectTextIn(answer, "ステートマシン");
    const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
    await popup.getByRole("button", { name: "ノートを作成" }).click();
    await popup
      .getByRole("menu", { name: "ノートの作成先" })
      .getByRole("menuitem", { name: "このスレッドだけに作成" })
      .click();
    const term = main.locator("button[data-wiki-term]", {
      hasText: "ステートマシン",
    });
    await expect(term).toBeVisible();
    await term.click();

    const note = page.getByRole("complementary", { name: "ノート" });
    await expect(note).toContainText("スレッド限定ノート");
    await note.getByRole("button", { name: "このノートについて質問" }).click();
    const menu = note.getByRole("menu", { name: "質問先を選択" });
    // スレッド限定ノートは別スレッドからは参照できないので「新しいチャットで質問」は出さない
    await expect(
      menu.getByRole("menuitem", { name: "新しいチャットで質問" }),
    ).toHaveCount(0);
    await expect(
      menu.getByRole("menuitem", { name: "元のチャットに追加" }),
    ).toBeVisible();
    await expect(
      menu.getByRole("menuitem", { name: "元のチャットから分岐" }),
    ).toBeVisible();
    await menu.getByRole("menuitem", { name: "元のチャットに追加" }).click();
    const mainComposer = main.getByRole("textbox", { name: "メッセージ" });
    await expect(mainComposer).toBeFocused();
    await expect(main.getByTestId("note-ref-chip")).toContainText(
      "ステートマシン",
    );
    await mainComposer.fill("具体例を出して");
    await mainComposer.press("Enter");
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      "具体例を出して",
    );
    await expect(
      main
        .locator("[data-assistant-message]")
        .last()
        .getByLabel("出典 1: Wiki「ステートマシン」"),
    ).toBeVisible();

    // Wiki の一覧から直接開いたノート（元の会話なし）は「新しいチャットで質問」のみ使える
    const taskRes = await page.request.post("/orpc/tasks/create", {
      headers,
      data: { json: { name: `直接開くタスク-${Date.now()}` } },
    });
    const { json: task } = await taskRes.json();
    const noteRes = await page.request.post("/orpc/wiki/create", {
      headers,
      data: {
        json: {
          taskId: task.id,
          title: "直接ノート",
          aliases: [],
          body: "直接開いた本文。",
        },
      },
    });
    const { json: directPage } = await noteRes.json();
    await page.goto(`/t/${task.id}/wiki/${directPage.id}`);
    await expect(
      page.getByRole("heading", { name: "直接ノート" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "このノートについて質問" }).click();
    const wikiMenu = page.getByRole("menu", { name: "質問先を選択" });
    await expect(
      wikiMenu.getByRole("menuitem", { name: "新しいチャットで質問" }),
    ).toBeVisible();
    await expect(
      wikiMenu.getByRole("menuitem", { name: "元のチャットに追加" }),
    ).toHaveCount(0);
    await expect(
      wikiMenu.getByRole("menuitem", { name: "元のチャットから分岐" }),
    ).toHaveCount(0);
    await wikiMenu
      .getByRole("menuitem", { name: "新しいチャットで質問" })
      .click();
    const side = page.getByRole("complementary", { name: "サイドチャット" });
    const sideComposer = side.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    await expect(sideComposer).toBeFocused();
    await expect(side.getByTestId("note-ref-chip")).toContainText("直接ノート");
    await sideComposer.fill("概要を教えて");
    await sideComposer.press("Enter");
    await expect(side.getByLabel("出典 1: Wiki「直接ノート」")).toBeVisible();
  });
});
