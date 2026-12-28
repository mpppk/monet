import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { cosChatId } from "../../src/chat/cos.ts";
import {
  type ChatRow,
  chats,
  cosDelegations,
  messages,
} from "../../src/db/schema.ts";
import {
  cosTools,
  createCosDelegations,
} from "../../src/task/cos-delegations.ts";
import { createTestContext } from "../helpers/context.ts";

function unwrap<T>(result: Result.Result<T, unknown>) {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}

test("分岐した会話でも担当の会話と同じ worktree を返し、別のタスク・作業場所の会話には返さない（#1252）", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "monet-cos-branch-")));
  try {
    const root = join(dir, "project");
    mkdirSync(root);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, stdio: "pipe" });
    git("init", "-b", "main");
    git(
      ...["-c", "user.name=T", "-c", "user.email=t@example.com"],
      ...["commit", "--allow-empty", "-m", "init"],
    );
    const { db, chats: repo, tasks, environments } = createTestContext();
    const env = unwrap(
      environments.createEnvironment({ name: "仕事", directories: [root] }),
    );
    const cos = unwrap(
      repo.openCos({
        id: cosChatId(env.id),
        environmentId: env.id,
        cwd: root,
      }),
    );
    const addMessage = (chatId: string, role: "user" | "assistant") => {
      const id = crypto.randomUUID();
      db.insert(messages).values({ id, chatId, seq: 0, role, parts: [] }).run();
      return id;
    };
    addMessage(cos.id, "user");
    const task = unwrap(
      tasks.createTask({ name: "認証", environmentId: env.id }),
    );
    const other = unwrap(
      tasks.createTask({ name: "別件", environmentId: env.id }),
    );
    const service = createCosDelegations(db, tasks, ((
      input: { thread_id?: string; chat_id?: string },
      worktree?: string,
    ) => {
      if (input.chat_id)
        return {
          thread_id: input.thread_id,
          chat_id: input.chat_id,
          queued: false,
        };
      const chat = unwrap(
        repo.createChat({ taskId: task.id, cwd: worktree ?? root }),
      );
      return { thread_id: chat.groupId, chat_id: chat.id, queued: false };
    }) as Parameters<typeof createCosDelegations>[2]);

    // 同じタスクに worktree を 2 つ作り、取り違えないことも確かめる
    const start = async (title: string) => {
      await cosTools(db, cos.id).propose({
        title,
        prompt: "実装",
        background: "背景",
        sources: "資料",
        completion: "完了",
        exclusions: "なし",
        task_id: task.id,
      });
      const row = service.list(cos.id).find((r) => r.proposal.title === title);
      if (!row) throw Error(title);
      const preview = await service.preview(cos.id, row.id);
      if (!("base" in preview) || !preview.base) throw Error(preview.error);
      expect(await service.prepare(cos.id, row.id, preview.base)).toBeNull();
      expect(service.act(cos.id, row.id, false).error).toBeNull();
      const chat = db
        .select()
        .from(chats)
        .where(eq(chats.cwd, join(dir, `.monet-worktree-${row.id}`)))
        .get();
      if (!chat) throw Error(title);
      return { chat, branch: `monet/${row.id}` };
    };
    const branchOf = (parent: ChatRow) =>
      unwrap(
        repo.createBranch({
          id: crypto.randomUUID(),
          parent,
          forkMessageId: addMessage(parent.id, "assistant"),
          upToSeq: -1,
          branchTitle: "分岐",
          forkSessionId: "session",
          forkFromUuid: "uuid",
          model: parent.model,
          effort: parent.effort,
          selectBranch: false,
        }),
      );

    for (const { chat, branch } of [await start("A"), await start("B")]) {
      const child = branchOf(chat);
      const grandchild = branchOf(child);
      const expected = await service.inspect(chat.id);
      expect(expected).toMatchObject({
        workspace: { branch, path: chat.cwd },
        status: { changed: false, untracked: false, unmerged: 0 },
      });
      expect(await service.inspect(child.id)).toEqual(expected);
      expect(await service.inspect(grandchild.id)).toEqual(expected);

      const elsewhere = unwrap(repo.createChat({ taskId: task.id, cwd: root }));
      const foreign = unwrap(
        repo.createChat({ taskId: other.id, cwd: chat.cwd }),
      );
      expect(await service.inspect(elsewhere.id)).toBeNull();
      expect(await service.inspect(foreign.id)).toBeNull();

      // 同じ会話への追加の依頼（作業場所の記録が無い）があっても、元の依頼の作業場所を返す
      for (const { id } of [chat, child]) {
        const title = `追加 ${id}`;
        await cosTools(db, cos.id).propose({
          title,
          prompt: "続き",
          background: "背景",
          sources: "資料",
          completion: "完了",
          exclusions: "なし",
          task_id: task.id,
          chat_id: id,
        });
        const row = service
          .list(cos.id)
          .find((r) => r.proposal.title === title);
        if (!row) throw Error(title);
        expect(service.act(cos.id, row.id, false).error).toBeNull();
        expect(
          db
            .select()
            .from(cosDelegations)
            .where(eq(cosDelegations.id, row.id))
            .get(),
        ).toMatchObject({ chatId: id, taskId: task.id });
      }
      for (const { id } of [chat, child, grandchild])
        expect(await service.inspect(id)).toEqual(expected);

      // アーカイブした会話には返さない
      unwrap(repo.setBranchArchived(grandchild.id, true));
      expect(await service.inspect(grandchild.id)).toBeNull();
      expect(await service.inspect(child.id)).toEqual(expected);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
