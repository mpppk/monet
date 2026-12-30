import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { choose, startWhenReady } from "./cos-start-menu.ts";
import { test as base, expect, type Locator, type Page } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

type Worker = {
  envId: string;
  taskId: string;
  branch: string;
  git: (...a: string[]) => void;
};

const rpc = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).json;
};

/** 担当の Git worktree を作業ディレクトリにしたタスク（#1292）。 */
const test = base.extend<{ worker: Worker }>({
  worker: async ({ page }, use) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "monet-queue-e2e-")));
    try {
      const id = crypto.randomUUID();
      const branch = `monet/${id}`;
      const path = join(dir, `.monet-worktree-${id}`);
      mkdirSync(path);
      const git = (...args: string[]) => {
        execFileSync("git", args, { cwd: path, stdio: "pipe" });
      };
      git("init", "-b", branch);
      git(
        ...["-c", "user.name=T", "-c", "user.email=t@example.com"],
        ...["commit", "--allow-empty", "-m", "init"],
      );
      const name = `予約の失敗${id.slice(0, 6)}`;
      const env = await rpc(page, "environments/create", {
        name,
        directories: [path],
      });
      const task = await rpc(page, "tasks/create", {
        // 台本の CoS が、続きの作業を提案する相手
        name: "認証",
        environmentId: env.id,
      });
      await use({ envId: env.id, taskId: task.id, branch, git });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
});

const main = (page: Page) =>
  page.getByRole("region", { name: "メインのチャット" });
const side = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const queueOf = (region: Locator) =>
  region.getByRole("region", { name: "予約したメッセージ" });
const send = async (region: Locator, text: string) => {
  const add = region.getByTestId("open-composer");
  const input = region.getByRole("textbox", { name: /メッセージ$/ });
  await expect(input.or(add).first()).toBeVisible();
  if (!(await input.isVisible())) await add.click();
  await input.fill(text);
  // 入力が反映される前の Enter は無視されるので、送るか予約できるようになるまで待つ
  await expect(
    region
      .getByRole("button", { name: "送信", exact: true })
      .or(region.getByRole("button", { name: "停止" })),
  ).toBeEnabled();
  await input.press("Enter");
};

/** 予約を止め、担当のブランチを切り替えてから再開すると、理由と対処を示して止まったままになる。 */
const expectFailure = async (region: Locator, worker: Worker) => {
  await send(region, "ゆっくり数えて");
  const stop = region.getByRole("button", { name: "停止" });
  await expect(stop).toBeVisible();
  await send(region, "予約の一つ目");
  await send(region, "予約の二つ目");
  const queue = queueOf(region);
  await expect(queue).toContainText("予約 2 件");
  await stop.click();
  await expect(queue).toContainText("停止・エラー");
  await expect(stop).toHaveCount(0);

  worker.git("switch", "-c", "claude/issue-1");
  await queue.getByRole("button", { name: "再開" }).click();
  const alert = queue.getByRole("alert");
  await expect(alert).toContainText("予約を送れなかったため");
  await expect(alert).toContainText("ブランチが「claude/issue-1」");
  await expect(alert).toContainText(`「git switch ${worker.branch}」`);
  await expect(queue).toContainText("一時停止中");
  await expect(queue).not.toContainText("停止・エラー");
  await expect(queue.getByRole("listitem")).toContainText([
    "予約の一つ目",
    "予約の二つ目",
  ]);
};
/**
 * 予約が無くても、ブランチを切り替えたまま回答を終えると原因と対処を示し、直すと消えて送れる。
 */
const expectWarning = async (
  region: Locator,
  worker: Worker,
  {
    stopped,
    next = "直したあとの依頼",
    shot,
  }: { stopped: boolean; next?: string; shot?: () => Promise<unknown> },
) => {
  const warning = region
    .getByRole("alert")
    .filter({ hasText: "次のメッセージと予約を送れません" });
  await send(region, "ゆっくり数えて");
  const stop = region.getByRole("button", { name: "停止" });
  await expect(stop).toBeVisible();
  // 送る前の保護ではなく、終わったあとの検査を確かめるため、答え始めてから切り替える
  await expect(region.locator("[data-answer-text]").last()).toContainText("2");
  worker.git("switch", "-C", "claude/no-queue");
  // 作業中の切り替えは、終わるまで知らせない
  await expect(warning).toHaveCount(0);
  if (stopped) await stop.click();
  await expect(warning).toContainText("ブランチが「claude/no-queue」", {
    timeout: 20_000,
  });
  await expect(warning).toContainText(`「git switch ${worker.branch}」`);
  await expect(queueOf(region)).toHaveCount(0);
  // 質問は送られていて、下書きに戻っていない
  await expect(region.getByText("質問を送信できませんでした")).toHaveCount(0);
  await shot?.();
  worker.git("switch", worker.branch);
  await expect(warning).toHaveCount(0, { timeout: 10_000 });
  await send(region, next);
  await expect(
    region.locator("[data-answer-text]").filter({ hasText: next }),
  ).toHaveCount(1, { timeout: 10_000 });
  await expect(stop).toHaveCount(0);
};
/** 示した対処のとおりに直して再開すると、順に一度ずつ送る。 */
const expectRecovered = async (region: Locator, worker: Worker) => {
  worker.git("switch", worker.branch);
  await queueOf(region).getByRole("button", { name: "再開" }).click();
  await expect(queueOf(region)).toHaveCount(0, { timeout: 20_000 });
  const answers = region
    .locator("[data-answer-text]")
    .filter({ hasText: /予約の[一二]つ目/ });
  await expect(answers).toHaveText([/予約の一つ目/, /予約の二つ目/], {
    timeout: 20_000,
  });
};

test("メインのチャットで、予約を送れない理由と対処を示し、直すと順に送る", async ({
  page,
  worker,
}, testInfo) => {
  test.setTimeout(60_000);
  const { id } = await rpc(page, "chats/create", { taskId: worker.taskId });
  await page.goto(`/c/${id}#token=e2e-token`);
  await expectFailure(main(page), worker);
  await page.screenshot({ path: testInfo.outputPath("main.png") });
  // 読み直しても理由は残る
  await page.reload();
  await expect(queueOf(main(page)).getByRole("alert")).toContainText(
    "予約を送れなかったため",
  );
  await expectRecovered(main(page), worker);
});

test("予約が無くても、ブランチを切り替えたまま終えた担当の会話に原因と対処を示す", async ({
  page,
  worker,
}, testInfo) => {
  test.setTimeout(60_000);
  const { id } = await rpc(page, "chats/create", { taskId: worker.taskId });
  await page.goto(`/c/${id}#token=e2e-token`);
  await expectWarning(main(page), worker, {
    stopped: false,
    shot: () =>
      page.screenshot({ path: testInfo.outputPath("no-queue-main.png") }),
  });
});

test("サイドチャットと別ウィンドウでも同じように示す", async ({
  page,
  worker,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  const { id } = await rpc(page, "chats/create", { taskId: worker.taskId });
  await page.goto(`/c/${id}#token=e2e-token`);
  await send(main(page), "予約の親");
  const answer = main(page).getByText("了解: 予約の親", { exact: true });
  await expect(answer).toBeVisible();
  await expect(
    main(page).getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  await answer.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  const toolbar = main(page).getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  await expectWarning(side(page), worker, {
    stopped: true,
    shot: () =>
      page.screenshot({ path: testInfo.outputPath("no-queue-side.png") }),
  });
  await expectFailure(side(page), worker);
  await page.screenshot({ path: testInfo.outputPath("side.png") });

  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    (async () => {
      await page.keyboard.press("ControlOrMeta+k");
      const palette = page.getByRole("dialog", { name: "コマンドパレット" });
      await palette.getByRole("combobox").fill("ポップアウト");
      await palette
        .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
        .click();
    })(),
  ]);
  await expect(queueOf(side(popup)).getByRole("alert")).toContainText(
    "予約を送れなかったため",
  );
  await expectRecovered(side(popup), worker);
  await expectWarning(side(popup), worker, {
    stopped: true,
    next: "別ウィンドウで直したあとの依頼",
  });
  await returnPopupToOpener(popup);
});

for (const from of ["ノート単体の画面", "チャット内のノートペイン"] as const)
  test(`${from}から質問した会話でも同じように示す`, async ({
    page,
    worker,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1600, height: 950 });
    const title = `予約失敗の${from}`;
    const note = await rpc(page, "wiki/create", {
      taskId: worker.taskId,
      title,
      aliases: [],
      body: "資料の本文",
    });
    let scope: Page | Locator = page;
    if (from === "ノート単体の画面") {
      await page.goto(`/t/${worker.taskId}/wiki/${note.id}#token=e2e-token`);
    } else {
      const { id } = await rpc(page, "chats/create", { taskId: worker.taskId });
      await page.goto(`/c/${id}#token=e2e-token`);
      await send(main(page), `${title}を参照する`);
      await main(page)
        .locator("button[data-wiki-term]", { hasText: title })
        .click();
      scope = page.getByRole("complementary", { name: "ノート" });
    }
    await scope.getByRole("button", { name: "このノートについて質問" }).click();
    await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
    await expectWarning(side(page), worker, { stopped: true });
    await expectFailure(side(page), worker);
    await expectRecovered(side(page), worker);
  });

test("CoS の推奨アクションから再開しても、送れない理由と対処をカードに示す", async ({
  page,
  worker,
}, testInfo) => {
  test.setTimeout(60_000);
  const { id: chatId } = await rpc(page, "chats/create", {
    taskId: worker.taskId,
  });
  await page.goto(`/c/${chatId}#token=e2e-token`);
  const message = (text: string) => ({
    id: crypto.randomUUID(),
    role: "user",
    parts: [{ type: "text", text }],
  });
  await send(main(page), "ゆっくり数えて");
  const stop = main(page).getByRole("button", { name: "停止" });
  await expect(stop).toBeVisible();
  await rpc(page, "queue/add", { chatId, message: message("予約の一つ目") });
  await stop.click();
  await expect(queueOf(main(page))).toContainText("一時停止中");

  const cos = await rpc(page, "environments/openCos", { id: worker.envId });
  await page.goto(`/c/${cos.id}`);
  await send(main(page), `CoSの既存担当テスト chat_id: ${chatId}`);
  const panel = main(page).getByRole("region", { name: "CoSの推奨アクション" });
  await startWhenReady(panel);
  const row = panel.locator("[data-cos-action]").filter({ hasText: "要再開" });
  await expect(row).toHaveCount(1);
  await choose(row, "予約を確認");
  const details = panel.getByRole("region", { name: /の一時停止中の予約$/ });
  const resume = details.getByRole("button", { name: "1 件の予約を再開" });
  await expect(resume).toBeEnabled();
  await expect(details.getByRole("alert")).toHaveCount(0);

  worker.git("switch", "-c", "claude/issue-1");
  await resume.click();
  await expect(details.getByRole("alert")).toContainText(
    `「git switch ${worker.branch}」`,
  );
  await expect(details.getByRole("listitem")).toHaveText(["予約の一つ目"]);
  await page.screenshot({ path: testInfo.outputPath("cos.png") });

  worker.git("switch", worker.branch);
  await resume.click();
  await expect(details).toHaveCount(0);
  await expect
    .poll(async () => (await rpc(page, "queue/list", { chatId })).items.length)
    .toBe(0);
});
