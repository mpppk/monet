import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "./fixtures.ts";

const startServer = (dbPath: string, events: boolean) =>
  new Promise<{ child: ChildProcess; url: string }>((resolve, reject) => {
    const child = spawn("bun", ["test/e2e/server.ts"], {
      env: {
        ...process.env,
        E2E_PORT: "0",
        E2E_DB_PATH: dbPath,
        ...(events ? { E2E_COS_EVENTS: "1" } : {}),
        NODE_ENV: "production",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("サーバが起動しませんでした"));
    }, 30_000);
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const url = /e2e server:\s*(\S+)/.exec(output)?.[1];
      if (url === undefined) return;
      clearTimeout(timer);
      child.stdout?.resume();
      resolve({ child, url });
    });
    child.on("exit", () => clearTimeout(timer));
  });
const stop = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill("SIGKILL");
  });

test("変わったタスクを CoS が 1 日 1 回報告し、左ペインの環境に未読の印を出す（#1261）", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const dir = mkdtempSync(path.join(tmpdir(), "monet-e2e-cos-daily-"));
  const dbPath = path.join(dir, "db.sqlite");
  // 報告を動かさないサーバで変化を用意し、時刻を過ぎてから起動したことにする
  let server = await startServer(dbPath, false);
  try {
    const call = async <T>(name: string, json: object) => {
      const result = await page.request.post(
        new URL(`/orpc/${name}`, server.url).href,
        { headers: { Authorization: "Bearer e2e-token" }, data: { json } },
      );
      expect(result.ok(), await result.text()).toBe(true);
      return (await result.json()).json as T;
    };
    const open = () => page.goto(new URL("/#token=e2e-token", server.url).href);
    const envs: { id: string; name: string }[] = [];
    for (const name of ["変化あり", "変化なし"]) {
      const env = await call<{ id: string }>("environments/create", {
        name,
        directories: [process.cwd()],
      });
      envs.push({ ...env, name });
      await open();
      await page.getByRole("button", { name, exact: true }).hover();
      await page
        .getByRole("button", { name: `環境「${name}」のCoSを開く` })
        .click();
      await expect(page).toHaveURL(/\/c\/cos-/);
    }
    const task = await call<{ id: string }>("tasks/create", {
      name: "請求の確認",
      environmentId: envs[0]?.id,
    });
    const worker = await call<{ id: string }>("chats/create", {
      taskId: task.id,
    });
    await page.goto(new URL(`/c/${worker.id}`, server.url).href);
    const input = page.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await input.fill("タスクを更新: in_progress|取引先の返事を待つ");
    await input.press("Enter");
    await expect(
      page.getByText("進捗を反映しました。", { exact: true }).last(),
    ).toBeVisible();

    // 時刻は「一般」の設定で変える
    await page.getByRole("button", { name: "設定", exact: true }).click();
    await page.getByRole("menuitem", { name: "一般", exact: true }).click();
    const settings = page.getByRole("region", { name: "CoS の1日1回の報告" });
    const enabled = settings.getByRole("checkbox");
    const time = settings.getByLabel("時刻");
    await expect(enabled).toBeChecked();
    await expect(time).toHaveValue("09:00");
    await time.fill("00:00");
    await settings.getByRole("button", { name: "時刻を保存" }).click();
    await expect
      .poll(() => call("preferences/cosDailyReport", {}))
      .toEqual({ enabled: true, time: "00:00" });

    await stop(server.child);
    server = await startServer(dbPath, true);
    await open();
    const row = (name: string) =>
      page.locator(
        `[data-environment-id="${envs.find((env) => env.name === name)?.id}"]`,
      );
    const mark = row("変化あり").getByRole("img", { name: "CoSの新しい報告" });
    await expect(mark).toBeVisible({ timeout: 20_000 });
    await expect(
      row("変化なし").getByRole("img", { name: "CoSの新しい報告" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "変化あり", exact: true }).hover();
    await page
      .getByRole("button", { name: "環境「変化あり」のCoSを開く" })
      .click();
    const main = page.getByRole("main");
    const report = main
      .getByRole("region", { name: "タスクイベント" })
      .getByText(/^1 日 1 回の報告です。/);
    await expect(report).toHaveCount(1);
    // 変わった内容の一覧は AI にだけ渡す
    await expect(main.getByText(/進捗メモに増えた行/)).toHaveCount(0);
    await expect(mark).toHaveCount(0);

    // 起動し直しても、同じ日には繰り返さない
    await stop(server.child);
    server = await startServer(dbPath, true);
    await page.goto(new URL(`/c/cos-${envs[0]?.id}`, server.url).href);
    await expect(report).toHaveCount(1);
    await page.waitForTimeout(3000);
    await expect(report).toHaveCount(1);
  } finally {
    await stop(server.child);
    rmSync(dir, { recursive: true, force: true });
  }
});
