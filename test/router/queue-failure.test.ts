import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { chats } from "../../src/db/schema.ts";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

/** 担当の worktree の会話に、止まった予約が 2 件ある状態（#1292）。 */
async function withWorker(
  run: (worker: Awaited<ReturnType<typeof setup>>) => Promise<void>,
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "monet-queue-")));
  try {
    await run(await setup(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
async function setup(dir: string) {
  const id = crypto.randomUUID();
  const branch = `monet/${id}`;
  const root = join(dir, "project");
  const path = join(dir, `.monet-worktree-${id}`);
  mkdirSync(root);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe" });
  git(root, "init", "-b", "main");
  git(
    root,
    ...["-c", "user.name=T", "-c", "user.email=t@example.com"],
    ...["commit", "--allow-empty", "-m", "init"],
  );
  git(root, "worktree", "add", "-b", branch, path);

  const { db, context, queue } = createTestContext({
    query: createScriptedQuery(),
  });
  const client = createRouterClient(router, { context });
  const chat = await client.chats.create({});
  db.update(chats).set({ cwd: path }).where(eq(chats.id, chat.id)).run();
  queue.setPaused(chat.id, true);
  for (const text of ["予約1", "予約2"])
    await client.queue.add({
      chatId: chat.id,
      message: {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text }],
      },
    });
  const list = () => client.queue.list({ chatId: chat.id });
  const resume = () => client.queue.resume({ chatId: chat.id });
  const sent = async () =>
    (await client.chats.get({ id: chat.id })).messages.flatMap((m) =>
      m.role === "user"
        ? (m.parts as { text?: string }[]).map((p) => p.text)
        : [],
    );
  const drained = () =>
    waitFor(async () => {
      const { items, active } = await list();
      return items.length === 0 && !active;
    }, 15_000);
  return {
    client,
    path,
    branch,
    git: (...args: string[]) => git(path, ...args),
    list,
    resume,
    sent,
    drained,
  };
}

test(
  "担当の worktree のブランチが切り替わっていると、理由と戻し方を示して順番のまま止め、戻すと一度ずつ送る",
  () =>
    withWorker(async ({ client, branch, git, list, resume, sent, drained }) => {
      git("switch", "-c", "claude/issue-1");
      const before = await list();
      expect(before.failure).toBeNull();

      await Bun.sleep(5);
      await resume();
      const failed = await list();
      expect(failed.paused).toBe(true);
      expect(failed.failure?.itemId).toBe(before.items[0]?.id ?? "");
      expect(failed.failure?.message).toContain(
        "ブランチが「claude/issue-1」に",
      );
      expect(failed.failure?.message).toContain(`「git switch ${branch}」`);
      // 先頭だけを試し、送信待ちのまま順番も変えない
      expect(failed.items.map(({ id, status }) => ({ id, status }))).toEqual(
        before.items.map(({ id }) => ({ id, status: "pending" as const })),
      );
      expect(failed.items[0]?.updatedAt).toBeGreaterThan(
        before.items[0]?.updatedAt ?? 0,
      );
      expect(failed.items[1]?.updatedAt).toBe(before.items[1]?.updatedAt ?? 0);
      expect(await sent()).toEqual([]);

      // 直さずに再開しても、送らずに新しい時刻で示し直す
      await Bun.sleep(5);
      await resume();
      expect((await list()).failure?.at).toBeGreaterThan(
        failed.failure?.at ?? 0,
      );
      expect(await sent()).toEqual([]);

      // 「すぐに送る」でも保護は同じで、送れなかった予約を示す
      const second = before.items[1]?.id ?? "";
      await client.queue.sendItemNow({ id: second });
      expect((await list()).failure?.itemId).toBe(second);
      expect(await sent()).toEqual([]);

      git("switch", branch);
      await resume();
      expect((await list()).failure).toBeNull();
      await drained();
      expect(await sent()).toEqual(["予約1", "予約2"]);
    }),
  20_000,
);

test(
  "送れなかった予約を取り消すと、その理由は示さない",
  () =>
    withWorker(async ({ client, git, list, resume }) => {
      git("switch", "--detach");
      await resume();
      const { failure, items } = await list();
      expect(failure?.message).toContain("ブランチから切り離されています");
      await client.queue.remove({ id: items[0]?.id ?? "" });
      const after = await list();
      expect(after).toMatchObject({ paused: true, failure: null });
      expect(after.items).toHaveLength(1);
    }),
  20_000,
);

test(
  "担当のブランチの名前を変えていたら、作り直し方を示し、そのとおりにすると送れる",
  () =>
    withWorker(async ({ branch, git, list, resume, sent, drained }) => {
      git("branch", "-m", "claude/renamed");
      await resume();
      expect((await list()).failure?.message).toContain(
        `「git switch -c ${branch}」`,
      );
      git("switch", "-c", branch);
      await resume();
      await drained();
      expect(await sent()).toEqual(["予約1", "予約2"]);
    }),
  20_000,
);

test(
  "担当の worktree が無ければ、無いことを示して送らない",
  () =>
    withWorker(async ({ path, list, resume, sent }) => {
      renameSync(path, `${path}-moved`);
      await resume();
      const { paused, failure } = await list();
      expect(paused).toBe(true);
      expect(failure?.message).toContain("担当の Git worktree がありません");
      expect(await sent()).toEqual([]);
    }),
  20_000,
);

test(
  "切り離された状態のコミットを残す手順を示し、そのとおりにすると失わずに送れる",
  () =>
    withWorker(async ({ git, list, resume, sent, drained }) => {
      // 二度目の切り離しでも、一度目に残したブランチと重ならない
      for (const round of [1, 2]) {
        git("switch", "--detach");
        git(
          ...["-c", "user.name=T", "-c", "user.email=t@example.com"],
          ...["commit", "--allow-empty", "-m", `切り離し中の作業${round}`],
        );
        const commit = git("rev-parse", "HEAD").toString().trim();
        await resume();
        const message = (await list()).failure?.message ?? "";
        expect(message).toContain("「再開」を押してください");
        const commands = [...message.matchAll(/「git ([^」]+)」/g)].map((m) =>
          (m[1] ?? "").split(" "),
        );
        expect(commands.map(([name]) => name)).toEqual(["branch", "switch"]);
        for (const args of commands) git(...args);
        expect(git("branch", "--contains", commit).toString()).toContain(
          "keep/",
        );
      }
      await resume();
      await drained();
      expect(await sent()).toEqual(["予約1", "予約2"]);
    }),
  20_000,
);
