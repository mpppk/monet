import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { chats } from "../../src/db/schema.ts";
import type { QueryFunction } from "../../src/provider/index.ts";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args],
    { cwd, stdio: "pipe", encoding: "utf8" },
  ).trim();

/** 隔離したリポジトリの、monet が管理する worktree（managed: false なら元のリポジトリ）で動く担当。 */
async function setup(dir: string, managed: boolean) {
  const id = crypto.randomUUID();
  const branch = `monet/${id}`;
  const root = join(dir, "project");
  const path = join(dir, `.monet-worktree-${id}`);
  mkdirSync(root);
  git(root, "init", "-b", "main");
  writeFileSync(join(root, "file"), "base");
  git(root, "add", "file");
  git(root, "commit", "-m", "init");
  git(root, "worktree", "add", "-b", branch, path);
  const cwd = managed ? path : root;

  const scripted = createScriptedQuery();
  /** 生成ごとに渡したシステムプロンプト。 */
  const prompts: string[] = [];
  /** 生成ごとに送った内容（質問と、質問に添えた情報）。 */
  const contexts: string[] = [];
  /** 次の生成の間に、担当の AI が行う操作。 */
  let work: (() => void) | undefined;
  const query: QueryFunction = (input) => {
    const { systemPrompt } = input.options ?? {};
    prompts.push(
      (systemPrompt as { append?: string } | undefined)?.append ?? "",
    );
    work?.();
    work = undefined;
    const { prompt } = input;
    if (typeof prompt === "string") {
      contexts.push(prompt);
      return scripted(input);
    }
    const at = contexts.push("") - 1;
    return scripted({
      ...input,
      prompt: (async function* () {
        for await (const item of prompt) {
          contexts[at] += JSON.stringify(item.message.content);
          yield item;
        }
      })(),
    });
  };
  const { db, context, registry } = createTestContext({ query });
  const client = createRouterClient(router, { context });
  const create = async (agent?: "codex" | "copilot") => {
    const chat = await client.chats.create({});
    db.update(chats)
      .set({ cwd, ...(agent ? { agent } : {}) })
      .where(eq(chats.id, chat.id))
      .run();
    return chat.id;
  };
  const chatId = await create();
  const message = (text: string) => ({
    id: crypto.randomUUID(),
    role: "user" as const,
    parts: [{ type: "text" as const, text }],
  });
  const list = () => client.queue.list({ chatId });
  const start = async (text: string, during?: () => void, target = chatId) => {
    work = during;
    const stream = await client.chat.send({
      chatId: target,
      message: message(text),
    });
    return (async () => {
      for await (const _ of stream) {
        // 読み切る
      }
    })();
  };
  const settled = () =>
    waitFor(() => registry.runningChatIds().length === 0, 15_000);
  return {
    client,
    chatId,
    branch,
    root,
    cwd,
    prompts,
    contexts,
    list,
    create,
    settled,
    /** 1 回答えて、終わったあとの検査まで待つ。 */
    ask: async (text: string, during?: () => void, target = chatId) => {
      await start(text, during, target);
      await settled();
      await Bun.sleep(20);
    },
    /** 答えている間に予約を足す。返す関数で終わりまで待つ。 */
    askWithQueue: async (texts: string[], during?: () => void) => {
      const done = start("ゆっくり数えて", during);
      await waitFor(async () => (await list()).active);
      for (const text of texts)
        await client.queue.add({ chatId, message: message(text) });
      return async () => {
        await done;
        await Bun.sleep(50);
      };
    },
    sent: async () =>
      (await client.chats.get({ id: chatId })).messages.flatMap((m) =>
        m.role === "user"
          ? (m.parts as { text?: string }[]).map((p) => p.text)
          : [],
      ),
    drained: () =>
      waitFor(async () => {
        const { items, active } = await list();
        return items.length === 0 && !active;
      }, 15_000),
  };
}
type Worker = Awaited<ReturnType<typeof setup>>;
const worker =
  (run: (worker: Worker) => Promise<void>, managed = true) =>
  async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "monet-branch-")));
    try {
      await run(await setup(dir, managed));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

const HEADING = "## monet が管理する Git worktree";
/** ブランチ・コミット・未コミットの変更・操作の履歴。monet が触れていないことを確かめる。 */
const snapshot = (cwd: string) =>
  [
    ["status", "--porcelain=v1", "--branch"],
    ["for-each-ref"],
    ["reflog", "--format=%H %gs"],
    ["worktree", "list", "--porcelain"],
  ].map((args) => git(cwd, ...args));

test(
  "指定ブランチの維持と別の worktree の使い方を、新規・継続・予約・再生成・分岐のどの生成にも渡す",
  worker(async (w) => {
    await w.ask("はじめ");
    await w.ask("つづき");
    await w.ask("/compact");
    const finish = await w.askWithQueue(["予約"]);
    await finish();
    await w.drained();
    await w.settled();
    for await (const _ of await w.client.chat.regenerate({ chatId: w.chatId }));
    await w.settled();
    const { messages } = await w.client.chats.get({ id: w.chatId });
    await w.client.chat.branch({
      parentId: w.chatId,
      messageId: messages.findLast((m) => m.role === "assistant")?.id ?? "",
      branchId: crypto.randomUUID(),
      message: {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text: "分岐" }],
      },
    });
    await w.settled();
    for (const agent of ["codex", "copilot"] as const)
      await w.ask("ほかの AI", undefined, await w.create(agent));

    expect(w.prompts).toHaveLength(9);
    for (const prompt of w.prompts) {
      expect(prompt.split(HEADING)).toHaveLength(2);
      expect(prompt).toContain(`指定ブランチは \`${w.branch}\``);
      expect(prompt).toContain("git worktree add -b");
    }
    // Codex は会話を続けるときにシステムプロンプト側の指示を受け取らないので、質問にも毎回添える
    expect(w.contexts).toHaveLength(9);
    for (const [index, context] of w.contexts.entries()) {
      // スラッシュコマンドは、そのまま送らないと解釈されない
      if (index === 2) expect(context).toBe(JSON.stringify("/compact"));
      else {
        expect(context.split("<monet-worktree>")).toHaveLength(2);
        expect(context).toContain(`指定ブランチは \`${w.branch}\``);
      }
    }
    // 会話に保存する質問には混ぜない
    expect(await w.sent()).toContain("つづき");
  }),
  40_000,
);

test(
  "PR 用のブランチを別の worktree で作業して終えれば、知らせずに予約を続けて送る",
  worker(async (w) => {
    const pr = join(w.root, "../pr");
    const finish = await w.askWithQueue(["予約1", "予約2"], () => {
      git(w.cwd, "worktree", "add", "-b", "claude/issue-1", pr);
      git(pr, "commit", "--allow-empty", "-m", "PR の作業");
    });
    await finish();
    await w.drained();
    expect(await w.sent()).toEqual(["ゆっくり数えて", "予約1", "予約2"]);
    expect(await w.list()).toMatchObject({
      paused: false,
      failure: null,
      worktreeWarning: null,
    });
    expect(git(w.cwd, "branch", "--show-current")).toBe(w.branch);
    expect(git(pr, "branch", "--show-current")).toBe("claude/issue-1");
  }),
  30_000,
);

test(
  "ブランチを切り替えたまま終えると、予約が無くても原因と対処を示し、何も変えない。直すと消えて送れる",
  worker(async (w) => {
    let after: string[] = [];
    await w.ask("作業して", () => {
      git(w.cwd, "switch", "-c", "claude/issue-1");
      git(w.cwd, "commit", "--allow-empty", "-m", "作業");
      writeFileSync(join(w.cwd, "file"), "途中の変更");
      writeFileSync(join(w.cwd, "new"), "未追跡");
      after = snapshot(w.cwd);
    });
    const { worktreeWarning, items, paused } = await w.list();
    expect(worktreeWarning).toContain("ブランチが「claude/issue-1」に");
    expect(worktreeWarning).toContain(`「git switch ${w.branch}」`);
    expect(items).toEqual([]);
    expect(paused).toBe(false);
    // 送信前の保護は変わらない
    await expect(w.ask("次の依頼")).rejects.toThrow("claude/issue-1");
    expect(await w.sent()).toEqual(["作業して"]);
    expect(snapshot(w.cwd)).toEqual(after);
    expect(readFileSync(join(w.cwd, "file"), "utf8")).toBe("途中の変更");

    git(w.cwd, "switch", w.branch);
    await waitFor(async () => (await w.list()).worktreeWarning === null, 5000);
    expect(readFileSync(join(w.cwd, "file"), "utf8")).toBe("途中の変更");
    await w.ask("次の依頼");
    expect(await w.sent()).toEqual(["作業して", "次の依頼"]);
  }),
  30_000,
);

test(
  "ブランチを切り替えたまま終えると、予約を送らずに理由を示し、直して再開すると順に一度ずつ送る",
  worker(async (w) => {
    const finish = await w.askWithQueue(["予約1", "予約2"], () => {
      git(w.cwd, "switch", "--detach");
    });
    // 作業中の一時的な切り替えは知らせない
    expect((await w.list()).worktreeWarning).toBeNull();
    await finish();
    const stopped = await w.list();
    expect(stopped.paused).toBe(true);
    expect(stopped.failure?.itemId).toBe(stopped.items[0]?.id ?? "");
    expect(stopped.failure?.message).toContain("切り離されています");
    expect(stopped.items.map(({ status }) => status)).toEqual([
      "pending",
      "pending",
    ]);
    expect(await w.sent()).toEqual(["ゆっくり数えて"]);

    git(w.cwd, "switch", w.branch);
    // 直しただけでは送らず、利用者の再開を待つ
    await waitFor(async () => (await w.list()).worktreeWarning === null, 5000);
    expect((await w.list()).items).toHaveLength(2);
    await w.client.queue.resume({ chatId: w.chatId });
    await w.drained();
    expect(await w.sent()).toEqual(["ゆっくり数えて", "予約1", "予約2"]);
  }),
  30_000,
);

test(
  "止めた回答でも、切り替わったブランチを示し、予約は止めたままにする",
  worker(async (w) => {
    const finish = await w.askWithQueue(["予約1"], () => {
      git(w.cwd, "switch", "-c", "claude/issue-1");
    });
    await w.client.chat.stop({ chatId: w.chatId });
    await finish();
    const { paused, items, worktreeWarning } = await w.list();
    expect(paused).toBe(true);
    expect(items).toHaveLength(1);
    expect(worktreeWarning).toContain("claude/issue-1");
  }),
  30_000,
);

test(
  "起動し直したあとも、切り替わったままの worktree を示す",
  worker(async (w) => {
    git(w.cwd, "switch", "-c", "claude/issue-1");
    expect((await w.list()).worktreeWarning).toContain("claude/issue-1");
  }),
  30_000,
);
test(
  "起動してから使っていない、片付けた worktree の会話では、送るまで示さない",
  worker(async (w) => {
    renameSync(w.cwd, `${w.cwd}-moved`);
    expect((await w.list()).worktreeWarning).toBeNull();
    await expect(w.ask("続けて")).rejects.toThrow("Git worktree がありません");
    expect((await w.list()).worktreeWarning).toContain(
      "Git worktree がありません",
    );
  }),
  30_000,
);

test(
  "管理対象外の作業場所では、指示を足さず、ブランチが変わっても知らせずに予約を送る",
  worker(async (w) => {
    const finish = await w.askWithQueue(["予約1"], () => {
      git(w.cwd, "switch", "-c", "feature");
    });
    await finish();
    await w.drained();
    expect(await w.sent()).toEqual(["ゆっくり数えて", "予約1"]);
    expect(await w.list()).toMatchObject({
      paused: false,
      failure: null,
      worktreeWarning: null,
    });
    for (const text of [...w.prompts, ...w.contexts])
      expect(text).not.toContain("worktree");
  }, false),
  30_000,
);
