/**
 * 架空のタスク・会話を持つインメモリ DB で、CoS に 1 回依頼し、選んだ委任先を返す。
 * プロンプトの組み立て・ツール・モデルの呼び出しは、root の作業ツリーにある製品のコードをそのまま使う。
 * 提案は登録だけで開始しない。提案以外の書き込みは承認せずに拒否する。
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { QueryFunction } from "../../../src/provider/index.ts";
import type { CosCase, Destination } from "./cases.ts";
import type { CosOutcome } from "./grade.ts";
import { createStubQuery, isStub } from "./stub.ts";

export const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

export type CosRun = {
  /** "stub:…" なら、実際のモデルを呼ばない。 */
  model: string;
  /** 測る作業ツリー。省略するとこのリポジトリ。 */
  root?: string;
  /** はっきり頼んだ作業を確認なしで開始する設定（requested）か、毎回確認する設定（confirm）か。 */
  start?: "confirm" | "requested";
};

/** 比べる作業ツリーから、製品のコードと、それが使う依存をまとめて読み込む。 */
const load = async (root: string) => {
  const at = (file: string) => import(path.join(root, file));
  const dependency = (name: string) => import(Bun.resolveSync(name, root));
  const [sdk, orpc, orm, cos, schema, router, delegations, auto, names, ctx] =
    await Promise.all([
      dependency("@anthropic-ai/claude-agent-sdk"),
      dependency("@orpc/server"),
      dependency("drizzle-orm"),
      at("src/chat/cos.ts"),
      at("src/db/schema.ts"),
      at("src/router.ts"),
      at("src/task/cos-delegations.ts"),
      at("src/task/cos-auto-entries.ts"),
      at("src/task/tool-names.ts"),
      at("test/helpers/context.ts"),
    ]);
  return {
    ...(sdk as Pick<typeof import("@anthropic-ai/claude-agent-sdk"), "query">),
    ...(orpc as Pick<typeof import("@orpc/server"), "createRouterClient">),
    ...(orm as Pick<typeof import("drizzle-orm"), "eq">),
    ...(cos as typeof import("../../../src/chat/cos.ts")),
    ...(schema as Pick<
      typeof import("../../../src/db/schema.ts"),
      "chats" | "cosDelegations"
    >),
    ...(router as Pick<typeof import("../../../src/router.ts"), "router">),
    ...(delegations as typeof import("../../../src/task/cos-delegations.ts")),
    ...(auto as typeof import("../../../src/task/cos-auto-entries.ts")),
    ...(names as typeof import("../../../src/task/tool-names.ts")),
    ...(ctx as typeof import("../../helpers/context.ts")),
  };
};

/** テストの準備の失敗は、例外にして実行ごと失敗させる。 */
const unwrap = <T>(
  result: { type: "Success"; value: T } | { type: "Failure"; error: unknown },
): T => {
  if (result.type === "Failure") throw result.error;
  return result.value;
};

export const runCosCase = async (
  testCase: CosCase,
  { model, root = REPO_ROOT, start = "confirm" }: CosRun,
): Promise<CosOutcome & { promptHash: string }> => {
  const m = await load(root);
  const cwd = await mkdtemp(path.join(tmpdir(), "monet-eval-cos-"));
  try {
    const ids = new Map<string, string>();
    const names = new Map<string, string>();
    const remember = (kind: "task" | "chat", key: string, id: string) => {
      ids.set(`${kind}:${key}`, id);
      names.set(id, key);
      return id;
    };
    const claudePath = Bun.which("claude") ?? undefined;
    // 利用者の設定（CLAUDE.md やフック）とコネクタに左右されないようにする
    const live: QueryFunction = ({ prompt, options }) =>
      m.query({
        prompt,
        options: {
          ...options,
          cwd,
          settingSources: [],
          strictMcpConfig: true,
          tools: ["AskUserQuestion", "ToolSearch"],
          ...(claudePath === undefined
            ? {}
            : { pathToClaudeCodeExecutable: claudePath }),
        },
      });
    const query = isStub(model)
      ? createStubQuery(model, testCase, (kind, key) => {
          const id = ids.get(`${kind}:${key}`);
          if (id === undefined) throw new Error(`架空データに無い: ${key}`);
          return id;
        })
      : live;
    const { db, context, chats, tasks, environments } = m.createTestContext({
      query,
    });
    const env = unwrap(
      environments.createEnvironment({ name: "開発", directories: [cwd] }),
    );
    if (start === "requested")
      m.saveAuto(db, env.id, { ...m.readAuto(db, env.id), start });

    const addTask = (
      key: string,
      name: string,
      description: string,
      status: "not_started" | "in_progress" | "done",
      progressNote = "",
    ) =>
      remember(
        "task",
        key,
        unwrap(
          tasks.createTask({
            name,
            description,
            environmentId: env.id,
            progress: { status, progressNote },
          }),
        ).id,
      );
    const say = (chatId: string, role: "user" | "assistant", text: string) =>
      unwrap(
        chats.saveMessage(chatId, {
          id: crypto.randomUUID(),
          role,
          parts: [{ type: "text", text }],
        }),
      );
    /** 頼んだ作業を終えた担当の会話。 */
    const addWorker = (
      taskId: string,
      key: string,
      title: string,
      answer: string,
    ) => {
      const chat = unwrap(chats.createChat({ taskId, cwd }));
      say(chat.id, "user", `${title}をしてください`);
      say(chat.id, "assistant", answer);
      db.update(m.chats).set({ title }).where(m.eq(m.chats.id, chat.id)).run();
      remember("chat", key, chat.id);
    };
    const display = addTask(
      "表示改善",
      "チャット画面の表示改善",
      "長い回答を読みやすくする。完了条件: 長いコードブロックの折りたたみ、回答の余白の調整、長い表の横スクロールが入り、E2E テストが通ること。",
      "in_progress",
      // 目的の違う依頼がすでに混ざっていても、次の別件を入れる理由にしない
      "折りたたみと余白の調整は実装済み。続けて頼まれた、送信ボタンのアイコンの変更も終えた。",
    );
    addWorker(
      display,
      "折りたたみ",
      "コードブロックの折りたたみ",
      "20 行を超えるコードブロックを折りたたみ、開くボタンを付けました。",
    );
    addWorker(
      display,
      "余白",
      "回答の余白の調整",
      "回答の段落の余白を調整しました。",
    );
    addWorker(
      display,
      "アイコン",
      "送信ボタンのアイコンの変更",
      "送信ボタンのアイコンを紙飛行機に変えました。",
    );
    addWorker(
      addTask(
        "CSV",
        "レポート画面の CSV 出力",
        "レポート画面の表を CSV で保存できるようにする。完了条件: 表示中の行を CSV で保存できること。",
        "done",
      ),
      "CSV",
      "CSV 出力の実装",
      "レポート画面に CSV で保存するボタンを付けました。",
    );
    addTask(
      "通知",
      "通知の設定をまとめる",
      "散らばっている通知の設定項目を、1 つの画面で変えられるようにする。",
      "not_started",
    );

    const { id } = unwrap(
      chats.openCos({ id: m.cosChatId(env.id), environmentId: env.id, cwd }),
    );
    if (testCase.proposed) {
      say(id, "user", "タスクのリンクから開く会話を選べるようにしたいです。");
      m.cosTools(db, id, undefined).propose({
        new_task: "タスクのリンクから開く会話を選べるようにする",
        title: "タスクのリンクの会話選択を実装",
        prompt:
          "回答の中のタスクのリンクを押したときに、開く会話を選べるようにする",
        background: "今は決まった会話が開く",
        sources: "利用者の依頼",
        completion: "リンクから開く会話を選べること",
        exclusions: "マージ・リリース",
      });
      say(id, "assistant", "推奨アクションに提案を登録しました。");
    }
    const open = () =>
      db
        .select()
        .from(m.cosDelegations)
        .all()
        .filter((row) => !row.dismissed);
    const before = new Set(open().map((row) => row.id));

    const client = m.createRouterClient(m.router, { context });
    const proposeCalls: CosOutcome["proposeCalls"] = [];
    const otherWrites: string[] = [];
    let answer = "";
    const chunks = await client.chat.send({
      chatId: id,
      message: {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text: testCase.request }],
      },
      model,
    });
    for await (const chunk of chunks) {
      // 利用枠の超過や認証の失敗を、CoS の選択の誤りとして数えない
      if (chunk.type === "error") throw new Error(chunk.errorText);
      if (chunk.type === "text-delta") answer += chunk.delta;
      if (
        chunk.type === "tool-input-available" &&
        chunk.toolName === m.TASK_TOOL_NAMES.proposeWork
      ) {
        const input = chunk.input as Record<string, unknown>;
        proposeCalls.push({ input, registers: input.proposal_id == null });
      }
      if (chunk.type === "data-approval") {
        const data = chunk.data as {
          status?: string;
          toolName: string;
          approvalId: string;
        };
        if (data.status !== "pending") continue;
        const proposes = data.toolName === m.TASK_TOOL_NAMES.proposeWork;
        if (!proposes && data.toolName !== "AskUserQuestion")
          otherWrites.push(data.toolName);
        await client.approvals.respond({
          chatId: id,
          approvalId: data.approvalId,
          behavior: proposes ? "allow" : "deny",
        });
      }
    }
    const rows = open();
    return {
      proposeCalls,
      created: rows.filter((row) => !before.has(row.id)).length,
      destinations: rows.map(
        ({ proposal }): Destination => ({
          task: proposal.task_id ? (names.get(proposal.task_id) ?? "?") : "new",
          ...(proposal.chat_id
            ? { chat: names.get(proposal.chat_id) ?? "?" }
            : {}),
        }),
      ),
      otherWrites,
      answer,
      // どの版の指示文を測ったかを、結果から見分ける
      promptHash: new Bun.CryptoHasher("sha256")
        .update(
          [
            m.cosInstructions(undefined, start === "requested"),
            start === "requested"
              ? m.PROPOSE_WORK_START_DESCRIPTION
              : m.PROPOSE_WORK_DESCRIPTION,
            m.COS_TASKS_DESCRIPTION,
          ].join("\n"),
        )
        .digest("hex")
        .slice(0, 12),
    };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
};
