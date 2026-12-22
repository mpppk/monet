import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isManagedBackupFile } from "../../src/db/backup.ts";
import { expect, type Locator, type Page, test } from "./fixtures.ts";

const hoverAndClick = async (row: Locator, button: Locator) => {
  await expect(async () => {
    await row.hover();
    await button.click({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
};

const openGeneralSettings = async (page: Page) => {
  await page
    .getByRole("complementary", { name: "サイドバー" })
    .getByRole("button", { name: "設定", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "一般" }).click();
  return page.getByRole("dialog", { name: "一般" });
};

const startRestoredServer = (dbPath: string) =>
  new Promise<{ child: ChildProcess; url: string }>((resolve, reject) => {
    const child = spawn("bun", ["test/e2e/server.ts"], {
      env: {
        ...process.env,
        E2E_PORT: "0",
        E2E_DB_PATH: dbPath,
        NODE_ENV: "production",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("復元確認用サーバが起動しませんでした"));
    }, 30_000);
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const match = /e2e server:\s*(\S+)/.exec(output);
      if (match?.[1] !== undefined) {
        clearTimeout(timer);
        child.stdout?.resume();
        resolve({ child, url: match[1] });
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`復元確認用サーバが終了しました (code ${code})`));
    });
  });

test("自動バックアップで作成したファイルから別の起動でタスク・会話・Wiki ノートを復元できる（#649）", async ({
  page,
}) => {
  const workDir = mkdtempSync(path.join(tmpdir(), "monet-e2e-backup-"));
  const backupDir = path.join(workDir, "my-backups");
  const blockedPath = path.join(workDir, "blocked-file");
  writeFileSync(blockedPath, "not a directory");
  let restoredServer: { child: ChildProcess; url: string } | undefined;

  try {
    await page.goto("/#token=e2e-token");
    await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

    // タスク・Wiki ノート・会話履歴を作成する
    await page
      .getByRole("button", { name: "新しいタスク", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "タスクの名前" })
      .fill("バックアップ復元タスク");
    await page
      .getByRole("combobox", { name: "タスクの環境" })
      .selectOption({ label: "新しい環境を作る（起動したディレクトリ）" });
    await page.getByRole("button", { name: "作成" }).click();
    await expect(page).toHaveURL(/\/t\/.+/);

    const tree = page.getByRole("navigation", { name: "スレッド一覧" });
    const envRow = tree
      .locator("li[data-environment-id]")
      .filter({
        has: page.getByText("バックアップ復元タスク", { exact: true }),
      })
      .locator(":scope > div.group")
      .first();
    await hoverAndClick(
      envRow,
      envRow.getByRole("button", {
        name: "環境「バックアップ復元タスク」の Wiki を開く",
      }),
    );
    await expect(page).toHaveURL(/\/wiki$/);
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page
      .getByRole("textbox", { name: "ノートのタイトル" })
      .fill("復元テストノート");
    await page
      .getByRole("textbox", { name: "本文（Markdown）" })
      .fill("バックアップから復元されたノート本文です。");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "復元テストノート" }),
    ).toBeVisible();

    const taskRow = tree
      .locator("li[data-task-id]")
      .filter({
        has: page.getByText("バックアップ復元タスク", { exact: true }),
      })
      .locator(":scope > div.group")
      .first();
    await hoverAndClick(
      taskRow,
      taskRow.getByRole("button", { name: /に新しいスレッド$/ }),
    );
    await expect(page).toHaveURL(/\/c\/.+/);

    const main = page.getByRole("region", { name: "メインのチャット" });
    const composer = main.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await composer.fill("復元の確認メッセージ");
    await composer.press("Enter");
    await expect(
      main.getByText("了解: 復元の確認メッセージ", { exact: true }),
    ).toBeVisible();

    // 設定画面「一般」で自動バックアップの保存先を指定して有効化する
    const general = await openGeneralSettings(page);
    const section = general.getByRole("region", { name: "自動バックアップ" });
    const dirInput = section.getByRole("textbox", {
      name: "バックアップの保存先",
    });
    await dirInput.fill(backupDir);
    await section.getByRole("button", { name: "保存先を変更" }).click();
    await expect(section).toContainText(backupDir);

    const toggle = section.getByRole("checkbox", {
      name: "自動バックアップを有効にする",
    });
    await toggle.check();
    await expect(toggle).toBeChecked();
    await expect(section).not.toContainText("まだ作成されていません");

    const createdFiles = readdirSync(backupDir).filter(isManagedBackupFile);
    expect(createdFiles).toHaveLength(1);
    const backupFile = path.join(backupDir, createdFiles[0] as string);
    expect(existsSync(backupFile)).toBe(true);

    // 同じ保存先に別のファイルを置いた状態で、別パスで失敗しても前回成功と既存ファイルが残る
    const keepFile = path.join(backupDir, "keep-me.txt");
    writeFileSync(keepFile, "unrelated");

    await dirInput.fill(blockedPath);
    await section.getByRole("button", { name: "保存先を変更" }).click();
    await section.getByRole("button", { name: "今すぐバックアップ" }).click();
    await expect(section.getByRole("alert")).toContainText(
      "前回のバックアップに失敗しました",
    );
    await expect(section).not.toContainText("まだ作成されていません");
    expect(existsSync(backupFile)).toBe(true);
    expect(existsSync(keepFile)).toBe(true);

    // 作成したバックアップファイルを別の Monet 起動時に指定して復元を確認する
    restoredServer = await startRestoredServer(backupFile);
    await page.goto(restoredServer.url);
    await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

    const restoredTree = page.getByRole("navigation", { name: "スレッド一覧" });
    await expect(
      restoredTree.getByText("バックアップ復元タスク").first(),
    ).toBeVisible();

    // 会話履歴を確認（タスク配下のスレッド一覧を展開して開く）
    // 読み込み順によって最初のスレッドの追加時に自動展開される（#312）。
    const threads = restoredTree.getByRole("button", {
      name: "「バックアップ復元タスク」のスレッド一覧",
    });
    // 判定からクリックまでに自動展開されると逆に閉じるので、操作後の状態を確認する。
    await expect(async () => {
      if ((await threads.getAttribute("aria-expanded")) === "false") {
        await threads.click({ timeout: 2_000 });
      }
      expect(await threads.getAttribute("aria-expanded")).toBe("true");
    }).toPass({ timeout: 5_000 });
    await restoredTree
      .getByRole("button", { name: /復元の確認メッセージ/ })
      .click();
    const restoredMain = page.getByRole("region", { name: "メインのチャット" });
    await expect(
      restoredMain.getByText("復元の確認メッセージ", { exact: true }),
    ).toBeVisible();
    await expect(
      restoredMain.getByText("了解: 復元の確認メッセージ", { exact: true }),
    ).toBeVisible();

    // Wiki ノートを確認
    const restoredEnvRow = restoredTree
      .locator("li[data-environment-id]")
      .filter({
        has: page.getByText("バックアップ復元タスク", { exact: true }),
      })
      .locator(":scope > div.group")
      .first();
    await hoverAndClick(
      restoredEnvRow,
      restoredEnvRow.getByRole("button", {
        name: "環境「バックアップ復元タスク」の Wiki を開く",
      }),
    );
    await expect(page).toHaveURL(/\/wiki$/);
    await page
      .getByRole("navigation", { name: "ノート一覧" })
      .getByRole("button", { name: "復元テストノート" })
      .click();
    await expect(
      page.getByText("バックアップから復元されたノート本文です。"),
    ).toBeVisible();
  } finally {
    restoredServer?.child.kill();
    rmSync(workDir, { recursive: true, force: true });
  }
});
