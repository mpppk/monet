// 配布 ZIP を新しいプロファイルで読み込み、認証付きの実サーバに接続する。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { $ } from "bun";
import { developmentOrigin } from "../src/chrome-related.ts";

const temp = mkdtempSync(join(tmpdir(), "monet-chrome-"));
const dir = join(temp, "extension");
const server = Bun.spawn(["bun", "src/index.ts"], {
  env: {
    ...process.env,
    MONET_DB: join(temp, "check.sqlite"),
    MONET_NO_OPEN: "1",
    MONET_PORT: "0",
    MONET_CLAUDE_PATH: join(
      process.cwd(),
      "node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude",
    ),
  },
  stdout: "pipe",
  stderr: "pipe",
});
async function launchUrl() {
  const read = async (stream: ReadableStream<Uint8Array>) => {
    let text = "";
    for await (const chunk of stream) {
      text += new TextDecoder().decode(chunk);
      const url = text.match(
        /http:\/\/127\.0\.0\.1:\d+\/#token=[\w-]{43}/,
      )?.[0];
      if (url) return url;
    }
    return null;
  };
  return Promise.race([
    read(server.stdout),
    read(server.stderr),
    new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), 30000).unref(),
    ),
  ]);
}
try {
  await $`unzip -q dist/monet-chrome.zip -d ${dir}`;
  await $`unzip -tq dist/monet-chrome-store.zip`;
  const url = await launchUrl();
  if (!url) {
    console.error("monet の起動 URL を取得できません。");
    process.exitCode = 1;
  } else {
    const ctx = await chromium.launchPersistentContext("", {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
    });
    try {
      const panel = await ctx.newPage();
      await panel.setViewportSize({ width: 390, height: 740 });
      await panel.goto(developmentOrigin + "/panel.html");
      await panel.fill("input[type=password]", url);
      await panel.click("button[type=submit]");
      await panel
        .locator("#home")
        .waitFor({ state: "visible", timeout: 45000 });
      const site = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) =>
          new Response(
            `<title>${new URL(request.url).pathname === "/" ? "セットアップ手順" : "開発者ガイド"}</title><article><h2>Installation</h2>
            <p>Read the <a href="/guide">guide</a> for more information about installing the application.</p>
            <pre><code>npm install example</code></pre></article>`,
            { headers: { "Content-Type": "text/html; charset=utf-8" } },
          ),
      });
      try {
        const tab = await ctx.newPage();
        await tab.goto(site.url.href);
        await tab.bringToFront();
        // パネルを手前にすると照合対象のタブが変わるため、背景で操作する。
        const click = (selector: string) =>
          panel
            .locator(selector)
            .evaluate((button) => (button as HTMLButtonElement).click());
        await expect(panel.locator("#newTask")).toBeEnabled({ timeout: 15000 });
        await expect(panel.locator("#hits")).toContainText(
          "関連するタスクはありません",
        );
        await click("#newTask");
        await expect(panel.locator("#name")).toHaveValue("セットアップ手順");
        await panel.locator("#name").evaluate((input) => {
          (input as HTMLInputElement).value = "開発環境を整える";
        });
        await click("#create button[type=submit]");
        await expect(panel.locator("#hits button")).toContainText(
          "開発環境を整える",
        );
        await click("#hits button");
        await expect(panel.locator("#currentName")).toHaveText(
          "開発環境を整える",
        );
        const view = panel.locator("iframe").contentFrame();
        await view
          .getByRole("button", { name: "新しいスレッド", exact: true })
          .first()
          .evaluate((button) => (button as HTMLButtonElement).click());
        const composer = view.locator("textarea").first();
        await expect(composer).toBeVisible();
        await click("#pin");
        const guide = await ctx.newPage();
        await guide.goto(new URL("/guide", site.url).href);
        await guide.bringToFront();
        await expect(panel.locator("#add")).toBeEnabled();
        await expect(composer).toBeVisible();
        await expect(panel.locator("#pin")).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await click("#pin");
        await expect(panel.locator("#home")).toBeVisible();
        await expect(panel.locator("#hits")).toContainText(
          "関連するタスクはありません",
        );
        await click("#choose");
        await panel.locator("#search").evaluate((input) => {
          (input as HTMLInputElement).value = "開発";
          input.dispatchEvent(new Event("input"));
        });
        await click("#choices button");
        await expect(panel.locator("#hits button")).toContainText(
          "開発環境を整える",
        );
        await guide.goto(new URL("/other", site.url).href);
        await expect(panel.locator("#hits")).toContainText(
          "関連するタスクはありません",
        );
        await tab.bringToFront();
        await expect(panel.locator("#hits button")).toContainText(
          "開発環境を整える",
        );
        const frame = view.locator("body");
        await frame.evaluate((body) => {
          window.addEventListener("message", ({ data }) => {
            if (data?.type === "monet:source")
              body.setAttribute("data-citation", data.text);
          });
        });
        for (const id of ["capture", "body"]) {
          await panel
            .locator(`#${id}`)
            .evaluate((button) => (button as HTMLButtonElement).click());
        }
        await expect(frame).toHaveAttribute("data-citation", /Installation/);
        const citation = await frame.getAttribute("data-citation");
        expect(citation).toContain("> ## Installation");
        expect(citation).toContain(`[guide](${site.url.href}guide)`);
        expect(citation).toContain("> ```");
        console.log(
          "Chrome 拡張の接続、URL 照合、本文の Markdown 変換に成功しました。",
        );
      } finally {
        site.stop(true);
      }
    } finally {
      await ctx.close();
    }
  }
} finally {
  server.kill();
  await server.exited;
  rmSync(temp, { recursive: true, force: true });
}
