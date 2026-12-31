import type { ChildProcess } from "node:child_process";
import { expect, type Locator, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const rpc = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).json;
};
const main = (page: Page) =>
  page.getByRole("region", { name: "メインのチャット" });
const sides = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const back = (page: Page) =>
  page.getByRole("button", { name: "戻る", exact: true });
const forward = (page: Page) =>
  page.getByRole("button", { name: "進む", exact: true });

const seed = (server: ChildProcess, chatId: string, turns: number) =>
  new Promise<void>((resolve) => {
    const onData = (chunk: Buffer) => {
      if (!chunk.toString().includes(`history seeded ${chatId}`)) return;
      server.stdout?.off("data", onData);
      resolve();
    };
    server.stdout?.on("data", onData);
    server.stdin?.write(`seed-history ${JSON.stringify({ chatId, turns })}\n`);
  });
/** 長い CoS の会話を作る。 */
const createCos = async (page: Page, server: ChildProcess, turns: number) => {
  const environment = await rpc(page, "environments/create", {
    name: `履歴${crypto.randomUUID().slice(0, 8)}`,
    directories: [process.cwd()],
  });
  const { id } = await rpc(page, "environments/openCos", {
    id: environment.id,
  });
  await seed(server, id, turns);
  const { messages } = await rpc(page, "chats/get", { id });
  return {
    id: id as string,
    environmentId: environment.id as string,
    all: messages.map((message: { id: string }) => message.id) as string[],
  };
};

type Fetched = { page: Record<string, string>; ids: string[]; older: number };
/** 画面が会話を取得した範囲を記録する。 */
const recordFetches = (page: Page, chatId: string) => {
  const fetched: Fetched[] = [];
  page.on("response", async (response) => {
    if (!response.url().endsWith("/orpc/chats/get")) return;
    const input = response.request().postDataJSON()?.json;
    if (input?.id !== chatId || input.page === undefined) return;
    const { json } = await response.json().catch(() => ({ json: undefined }));
    if (json === undefined) return;
    fetched.push({
      page: input.page,
      ids: json.messages.map((message: { id: string }) => message.id),
      older: json.page?.older.count ?? 0,
    });
  });
  return fetched;
};

const open = async (page: Page, chatId: string, hash = "") => {
  await page.goto(`/c/${chatId}${hash}#token=e2e-token`);
  await expect(main(page).locator("[data-message-id]").last()).toBeAttached();
};
const scroller = (region: Locator) =>
  region.locator("div.overflow-y-auto:has(> div [data-message-id])").first();
const position = (region: Locator) =>
  scroller(region).evaluate((pane) => ({
    top: pane.scrollTop,
    rest: pane.scrollHeight - pane.scrollTop - pane.clientHeight,
    height: pane.clientHeight,
  }));
const expectBottom = (region: Locator) =>
  expect.poll(async () => (await position(region)).rest).toBeLessThanOrEqual(2);
const loadedIds = (region: Locator) =>
  region
    .locator("[data-message-id]")
    .evaluateAll((all) =>
      all.map((el) => (el as HTMLElement).dataset.messageId ?? ""),
    );
/** 上端に見えている発言と、その位置。 */
const topMessage = (region: Locator) =>
  scroller(region).evaluate((pane) => {
    const { top } = pane.getBoundingClientRect();
    for (const el of pane.querySelectorAll<HTMLElement>("[data-message-id]")) {
      const rect = el.getBoundingClientRect();
      if (rect.height === 0 || rect.bottom <= top) continue;
      if (el.dataset.stickyQuestion === "true") continue;
      return { id: el.dataset.messageId ?? "", offset: rect.top - top };
    }
    throw new Error("発言がありません");
  });
const offsetOf = (region: Locator, id: string) =>
  scroller(region).evaluate((pane, id) => {
    const el = pane.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
    if (el === null) throw new Error("発言がありません");
    return el.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  }, id);
const hover = async (page: Page, region: Locator) => {
  const box = await scroller(region).boundingBox();
  if (box === null) throw new Error("スクロール領域がありません");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
};
/** 前の履歴の取得を、返り値の関数を呼ぶまで待たせる。 */
const holdOlder = async (page: Page) => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = 0;
  await page.route("**/orpc/chats/get", async (route) => {
    if (route.request().postDataJSON()?.json?.page?.before !== undefined) {
      waiting++;
      await gate;
    }
    await route.continue();
  });
  return { release: () => release(), waiting: () => waiting };
};

/** 回答が終わるまで待つ。モックがツールの承認を求めたら、スクロールさせずに許可する。 */
const finish = async (page: Page, chatId: string) =>
  expect
    .poll(
      async () => {
        const allow = page.getByRole("button", { name: "許可", exact: true });
        for (const button of await allow.all())
          await button
            .evaluate((el: HTMLElement) => el.click())
            .catch(() => {});
        return (await rpc(page, "chats/get", { id: chatId })).chat.status;
      },
      { timeout: 25_000 },
    )
    .toBe("idle");

test("最新の一部だけを取得して一番下を表示し、最古まで途切れずにさかのぼれる", async ({
  page,
  workerServer,
}) => {
  test.setTimeout(90_000);
  const { id, all } = await createCos(page, workerServer, 120);
  expect(all).toHaveLength(360);
  const fetched = recordFetches(page, id);
  await open(page, id);
  await expectBottom(main(page));
  await page.waitForTimeout(500);
  // 画面を埋めるのに、1 回の取得で足りる
  expect(fetched).toHaveLength(1);
  expect(fetched[0]?.ids).toEqual(all.slice(-(fetched[0]?.ids.length ?? 0)));
  expect(fetched[0]?.ids.length).toBeLessThan(50);
  // 合計は、読み込んでいない分も含める（回答 120 件と自動の報告 40 件）
  await expect(main(page).getByTitle("この会話の合計")).toContainText(
    "$1.6000",
  );

  await hover(page, main(page));
  const jumps: number[] = [];
  await expect(async () => {
    const before = await topMessage(main(page));
    const { top } = await position(main(page));
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(60);
    // 動いた量はホイールの分だけで、足した履歴の高さは含まない
    const moved = (await offsetOf(main(page), before.id)) - before.offset;
    if (top > 400) jumps.push(moved);
    expect((await loadedIds(main(page)))[0]).toBe(all[0]);
    expect((await position(main(page))).top).toBe(0);
  }).toPass({ timeout: 60_000, intervals: [0] });
  expect(Math.max(...jumps)).toBeLessThanOrEqual(402);
  expect(Math.min(...jumps)).toBeGreaterThanOrEqual(0);

  // 重複も欠落もない
  const older = fetched.slice(1);
  expect([...older].reverse().flatMap(({ ids }) => ids)).toEqual(
    all.slice(0, all.length - (fetched[0]?.ids.length ?? 0)),
  );
  expect(new Set(fetched.map((item) => item.page.before)).size).toBe(
    fetched.length,
  );
  expect(await loadedIds(main(page))).toEqual(all);
  // 最古で止まる
  await expect(
    main(page).getByText("前のメッセージを読み込み中…"),
  ).toBeHidden();
  const count = fetched.length;
  await page.mouse.wheel(0, -2000);
  await page.waitForTimeout(400);
  expect(fetched).toHaveLength(count);
  console.log(
    `初回 ${fetched[0]?.ids.length} 件、追加 ${older.map(({ ids }) => ids.length).join("/")} 件`,
  );
});

test("前の履歴が届いても、読んでいる位置は動かない。待つ間は 1 回だけ取得する", async ({
  page,
  workerServer,
}) => {
  const { id } = await createCos(page, workerServer, 60);
  const { release, waiting } = await holdOlder(page);
  await open(page, id);
  await expectBottom(main(page));
  await hover(page, main(page));
  await expect(async () => {
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(80);
    expect((await position(main(page))).top).toBeLessThan(100);
  }).toPass();
  await page.mouse.wheel(0, 150);
  await page.waitForTimeout(200);
  await expect(
    main(page).getByText("前のメッセージを読み込み中…"),
  ).toBeAttached();
  expect(waiting()).toBe(1);
  const before = await topMessage(main(page));
  const loaded = (await loadedIds(main(page))).length;
  release();
  await expect
    .poll(async () => (await loadedIds(main(page))).length)
    .toBeGreaterThan(loaded);
  await page.waitForTimeout(300);
  expect(
    Math.abs((await offsetOf(main(page), before.id)) - before.offset),
  ).toBeLessThanOrEqual(1);
  // 上に遅れて高さが加わっても、位置を保つ
  await scroller(main(page)).evaluate((pane) => {
    const late = document.createElement("div");
    late.style.height = "200px";
    late.style.flexShrink = "0";
    pane.querySelector("[data-message-id]")?.prepend(late);
  });
  await page.waitForTimeout(200);
  expect(
    Math.abs((await offsetOf(main(page), before.id)) - before.offset),
  ).toBeLessThanOrEqual(1);
});

test("足した直後に、ブラウザが一瞬だけ古い位置へ戻しても、続けて足さず、位置も飛ばない", async ({
  page,
  workerServer,
}) => {
  const { id } = await createCos(page, workerServer, 60);
  const { release } = await holdOlder(page);
  const fetched = recordFetches(page, id);
  await open(page, id);
  await expectBottom(main(page));
  await hover(page, main(page));
  await expect(async () => {
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(80);
    expect((await position(main(page))).top).toBeLessThan(100);
  }).toPass();
  await page.waitForTimeout(200);
  // macOS 版（WebKit）の慣性スクロール中の動きを再現する。足した直後の 2 フレームだけ、足す前の位置に戻す
  await scroller(main(page)).evaluate((pane) => {
    const stale = pane.scrollTop;
    const first = () =>
      pane.querySelector<HTMLElement>("[data-message-id]")?.dataset.messageId;
    const before = first();
    const observer = new MutationObserver(() => {
      if (first() === before) return;
      observer.disconnect();
      requestAnimationFrame(() => {
        const placed = pane.scrollTop;
        pane.scrollTop = stale;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            pane.scrollTop = placed;
            pane.dataset.restored = "true";
          }),
        );
      });
    });
    observer.observe(pane, { childList: true, subtree: true });
  });
  const before = await topMessage(main(page));
  release();
  await expect(scroller(main(page))).toHaveAttribute("data-restored", "true");
  await page.waitForTimeout(600);
  expect(fetched).toHaveLength(2);
  expect(
    Math.abs((await offsetOf(main(page), before.id)) - before.offset),
  ).toBeLessThanOrEqual(1);
});

test("前の履歴を取得している間に発言へのリンクを開いても、その発言を表示する", async ({
  page,
  workerServer,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "webkit", {
      value: { messageHandlers: { monet: { postMessage: () => {} } } },
    });
  });
  const { id, all } = await createCos(page, workerServer, 120);
  const { release, waiting } = await holdOlder(page);
  await open(page, id);
  await expectBottom(main(page));
  await hover(page, main(page));
  await expect(async () => {
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(80);
    expect(waiting()).toBe(1);
  }).toPass();
  await page.evaluate(
    (url) =>
      window.dispatchEvent(
        new CustomEvent("monet-desktop", { detail: { kind: "link", url } }),
      ),
    `monet://thread/${id}/message/${id}-a50`,
  );
  await page.waitForTimeout(300);
  release();
  await expect(
    main(page).locator(`[data-message-id="${id}-a50"]`),
  ).toBeInViewport();
  const ids = await loadedIds(main(page));
  expect(ids).toEqual(all.slice(-ids.length));
});

test("サイドチャットの記録の読み直しに失敗したら、次の確認で読み直す。反映したら繰り返さない", async ({
  page,
  workerServer,
}) => {
  const { id } = await createCos(page, workerServer, 5);
  const branchId = crypto.randomUUID();
  await rpc(page, "chat/branch", {
    parentId: id,
    messageId: `${id}-a5`,
    branchId,
    selectBranch: false,
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "詳しく" }],
    },
  });
  await finish(page, branchId);
  let added = false;
  let checks = 0;
  let reads = 0;
  await page.route("**/orpc/chats/latestSideChatReceipt", (route) => {
    if (!added) return route.continue();
    checks++;
    return route.fulfill({ json: { json: "new-receipt" } });
  });
  await page.route("**/orpc/chats/get", (route) => {
    const input = route.request().postDataJSON()?.json;
    if (!added || input?.id !== id) return route.continue();
    reads++;
    return reads === 1 ? route.abort() : route.continue();
  });
  await open(page, id);
  await page.waitForTimeout(1_000);
  added = true;
  await expect.poll(() => reads, { timeout: 10_000 }).toBe(2);
  const checked = checks;
  await expect
    .poll(() => checks, { timeout: 10_000 })
    .toBeGreaterThan(checked + 1);
  expect(reads).toBe(2);
});

test("前の履歴の取得に失敗したら、再試行できる", async ({
  page,
  workerServer,
}) => {
  const { id } = await createCos(page, workerServer, 40);
  let failures = 0;
  await page.route("**/orpc/chats/get", async (route) => {
    if (
      route.request().postDataJSON()?.json?.page?.before !== undefined &&
      failures === 0
    ) {
      failures++;
      return route.abort();
    }
    return route.continue();
  });
  await open(page, id);
  await expectBottom(main(page));
  await hover(page, main(page));
  const retry = main(page).getByRole("button", { name: "再試行" });
  await expect(async () => {
    await page.mouse.wheel(0, -1000);
    await expect(retry).toBeInViewport({ timeout: 100 });
  }).toPass();
  const loaded = (await loadedIds(main(page))).length;
  await retry.click();
  await expect
    .poll(async () => (await loadedIds(main(page))).length)
    .toBeGreaterThan(loaded);
  await expect(retry).toBeHidden();
});

test("さかのぼって読んでいる間に新着と生成があっても、位置と前の履歴を保つ", async ({
  page,
  workerServer,
}) => {
  const { id } = await createCos(page, workerServer, 60);
  await open(page, id);
  await expectBottom(main(page));
  const first = (await loadedIds(main(page)))[0];
  await hover(page, main(page));
  await expect(async () => {
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(80);
    expect((await loadedIds(main(page)))[0]).not.toBe(first);
  }).toPass();
  await page.waitForTimeout(400);
  const before = await topMessage(main(page));
  const loaded = await loadedIds(main(page));

  await rpc(page, "queue/add", {
    chatId: id,
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "数を確かめて" }],
    },
  });
  await expect(main(page).getByRole("button", { name: "停止" })).toBeVisible({
    timeout: 15_000,
  });
  expect(
    Math.abs((await offsetOf(main(page), before.id)) - before.offset),
  ).toBeLessThanOrEqual(1);
  // 生成が終わる前でも、前の履歴を足せる
  await expect(async () => {
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(80);
    expect((await loadedIds(main(page)))[0]).not.toBe(loaded[0]);
  }).toPass();
  await page.waitForTimeout(400);
  const reading = await topMessage(main(page));
  const during = await loadedIds(main(page));
  expect((await rpc(page, "chats/get", { id })).chat.status).not.toBe("idle");
  await finish(page, id);
  await page.waitForTimeout(500);
  const after = await loadedIds(main(page));
  // 読み直しても、足した前の履歴は残り、重ならない
  expect(after).toEqual(expect.arrayContaining(during));
  expect(after[0]).toBe(during[0]);
  const { messages } = await rpc(page, "chats/get", { id });
  expect(after).toEqual(
    messages.map((message: { id: string }) => message.id).slice(-after.length),
  );
  expect(
    Math.abs((await offsetOf(main(page), reading.id)) - reading.offset),
  ).toBeLessThanOrEqual(1);
  // さらにさかのぼれる
  await expect(async () => {
    await page.mouse.wheel(0, -800);
    await page.waitForTimeout(80);
    expect((await loadedIds(main(page)))[0]).not.toBe(during[0]);
  }).toPass();
});

test("戻る・進むで、さかのぼって読んでいた位置に戻る", async ({
  page,
  workerServer,
}) => {
  const { id } = await createCos(page, workerServer, 120);
  const other = await rpc(page, "chats/create", {});
  await seed(workerServer, other.id, 1);
  const title = `別のスレッド${crypto.randomUUID().slice(0, 8)}`;
  await rpc(page, "chats/rename", { id: other.id, title });
  await open(page, id);
  await expectBottom(main(page));
  const first = (await loadedIds(main(page)))[0];
  await hover(page, main(page));
  await expect(async () => {
    await page.mouse.wheel(0, -900);
    await page.waitForTimeout(80);
    const ids = await loadedIds(main(page));
    expect(ids.indexOf(first ?? "")).toBeGreaterThan(60);
  }).toPass({ timeout: 20_000 });
  await page.waitForTimeout(400);
  const before = await topMessage(main(page));

  // 画面を読み直さずに、別のスレッドへ移る
  await page
    .getByRole("navigation", { name: "スレッド一覧" })
    .getByRole("button", { name: new RegExp(`^${title}`) })
    .click();
  await expect(page).toHaveURL(new RegExp(other.id));
  const fetched = recordFetches(page, id);
  await back(page).click();
  await expect
    .poll(() => offsetOf(main(page), before.id).catch(() => Number.NaN))
    .toBeCloseTo(before.offset, 0);
  await page.waitForTimeout(500);
  expect(await offsetOf(main(page), before.id)).toBeCloseTo(before.offset, 0);
  // 戻す位置の発言までを、最初の取得に含める
  expect(fetched[0]?.page.through).toBe(before.id);
  expect(fetched[0]?.older).toBeGreaterThan(0);

  await forward(page).click();
  await expect(page).toHaveURL(new RegExp(other.id));
  await expect(main(page).getByText("質問 1 の本文です")).toBeVisible();
  await back(page).click();
  await expect
    .poll(() => offsetOf(main(page), before.id).catch(() => Number.NaN))
    .toBeCloseTo(before.offset, 0);
});

test("別ウィンドウでも、同じようにさかのぼれる", async ({
  page,
  workerServer,
}) => {
  const { id, all } = await createCos(page, workerServer, 60);
  await open(page, id);
  await expectBottom(main(page));
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    palette
      .getByRole("option", { name: /メインのチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  const region = popup.locator("body");
  await expect(region.locator("[data-message-id]").last()).toBeAttached();
  await expectBottom(region);
  await hover(popup, region);
  await expect(async () => {
    await popup.mouse.wheel(0, -900);
    await popup.waitForTimeout(80);
    expect((await loadedIds(region))[0]).toBe(all[0]);
  }).toPass({ timeout: 20_000 });
  expect(await loadedIds(region)).toEqual(all);
  await returnPopupToOpener(popup);
});

test("CoS 以外の会話は、今までどおり全件を取得する", async ({
  page,
  workerServer,
}) => {
  const { id } = await rpc(page, "chats/create", {});
  await seed(workerServer, id, 60);
  const fetched = recordFetches(page, id);
  await open(page, id);
  await expectBottom(main(page));
  expect(fetched[0]?.ids).toHaveLength(180);
  await expect(main(page).getByText("前のメッセージ")).toHaveCount(0);
});

test("まだ読み込んでいない発言へのリンクから、その発言を表示する", async ({
  page,
  workerServer,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "webkit", {
      value: { messageHandlers: { monet: { postMessage: () => {} } } },
    });
  });
  const { id } = await createCos(page, workerServer, 120);
  const follow = (messageId: string) =>
    page.evaluate(
      (url) =>
        window.dispatchEvent(
          new CustomEvent("monet-desktop", { detail: { kind: "link", url } }),
        ),
      `monet://thread/${id}/message/${messageId}`,
    );
  const target = (messageId: string) =>
    main(page).locator(`[data-message-id="${messageId}"]`);
  // 開いている会話で移る
  await open(page, id);
  await expectBottom(main(page));
  await follow(`${id}-a50`);
  await expect(target(`${id}-a50`)).toBeInViewport();
  await page.waitForTimeout(500);
  await expect(target(`${id}-a50`)).toBeInViewport();
  // 別の画面から開く。最初の取得に、その発言を含める
  const other = await rpc(page, "chats/create", {});
  await seed(workerServer, other.id, 1);
  await open(page, other.id);
  const fetched = recordFetches(page, id);
  await expect(async () => {
    await follow(`${id}-q20`);
    await expect(target(`${id}-q20`)).toBeInViewport({ timeout: 2_000 });
  }).toPass();
  await page.waitForTimeout(500);
  await expect(target(`${id}-q20`)).toBeInViewport();
  expect(fetched[0]?.page.through).toBe(`${id}-q20`);
});

test("サイドチャットでは自分の発言の先頭まで、分岐をメインで開けば引き継いだ範囲もさかのぼれる。引用元も表示できる", async ({
  page,
  workerServer,
}) => {
  test.setTimeout(60_000);
  const { id, all } = await createCos(page, workerServer, 60);
  const branchId = crypto.randomUUID();
  const questionId = crypto.randomUUID();
  await rpc(page, "chat/branch", {
    parentId: id,
    messageId: `${id}-r60`,
    branchId,
    selectBranch: false,
    message: {
      id: questionId,
      role: "user",
      parts: [
        {
          type: "data-quote",
          data: { text: "回答 3 の段落 2", sourceMessageId: `${id}-a3` },
        },
        { type: "text", text: "この報告を詳しく" },
      ],
    },
  });
  await open(page, branchId);
  await finish(page, branchId);
  await seed(workerServer, branchId, 40);

  await open(page, id);
  await expectBottom(main(page));
  await main(page).locator('[data-fork-count="1"]').last().click();
  await page
    .getByRole("dialog", { name: "ここから分岐" })
    .getByRole("button", { name: /をサイドで開く$/ })
    .click();
  const side = sides(page);
  await expect(side.locator("[data-message-id]").last()).toBeAttached();
  await expectBottom(side);
  expect((await loadedIds(side)).length).toBeLessThan(60);
  await hover(page, side);
  const scrollTo = (region: Locator, first: string | undefined) =>
    expect(async () => {
      await page.mouse.wheel(0, -900);
      await page.waitForTimeout(80);
      expect((await loadedIds(region))[0]).toBe(first);
      expect((await position(region)).top).toBe(0);
    }).toPass({ timeout: 20_000, intervals: [50] });
  await scrollTo(side, questionId);
  await expect(side.getByText("前のメッセージを読み込み中…")).toHaveCount(0);

  // 引用を押すと、メインで読み込んでいない引用元まで読み込んで表示する
  await side.getByRole("button", { name: "引用元を表示" }).click();
  await expect(
    main(page).locator(`[data-message-id="${id}-a3"]`),
  ).toBeInViewport();

  // 分岐をメインで開く
  await open(page, branchId);
  await expectBottom(main(page));
  const { messages } = await rpc(page, "chats/get", { id: branchId });
  await hover(page, main(page));
  await scrollTo(main(page), messages[0].id);
  expect(await loadedIds(main(page))).toEqual(
    messages.map((message: { id: string }) => message.id),
  );
  expect(messages.length).toBeGreaterThan(all.length);
  await expect(
    main(page)
      .getByText(/引き継/)
      .first(),
  ).toBeAttached();
});

test("Gemini には、読み込んでいない分も含めた全文を渡す", async ({
  page,
  workerServer,
}) => {
  const { id } = await createCos(page, workerServer, 60);
  await open(page, id);
  await expectBottom(main(page));
  const add = main(page).getByRole("button", { name: "メッセージを追加" });
  if (await add.last().isVisible()) await add.last().click();
  await main(page)
    .getByRole("combobox", { name: "AI" })
    .selectOption({ label: "Gemini（ブラウザ）" });
  await main(page)
    .getByRole("textbox", { name: "メッセージ", exact: true })
    .fill("まとめて");
  await main(page).getByRole("button", { name: "Gemini で開く" }).click();
  const dialog = page.getByRole("dialog", { name: "Gemini に渡す内容" });
  await expect(dialog).toBeVisible();
  const text = await dialog.evaluate(
    (el) =>
      `${el.textContent}${[...el.querySelectorAll("textarea")].map(({ value }) => value).join("")}`,
  );
  expect(text).toContain("質問 1 の本文です");
  expect(text).toContain("質問 60 の本文です");
});
