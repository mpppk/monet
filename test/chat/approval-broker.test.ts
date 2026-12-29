import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import {
  type ApprovalChunk,
  createApprovalBroker,
  DEFAULT_DENY_MESSAGE,
} from "../../src/chat/approval-broker.ts";

const context = (signal = new AbortController().signal) => ({
  signal,
  suggestions: [],
  toolUseID: "toolu_1",
  displayName: "Bash",
  description: "Create a file",
});

const setup = () => {
  const changes: [string, number][] = [];
  const broker = createApprovalBroker({
    onPendingChange: (chatId, count) => changes.push([chatId, count]),
  });
  const chunks: ApprovalChunk[] = [];
  const canUseTool = broker.createCanUseTool("c1", (c) => chunks.push(c), {
    cwd: "/work",
    additionalDirectories: ["/docs"],
  });
  return { broker, chunks, changes, canUseTool };
};

describe("ApprovalBroker", () => {
  test("会話のディレクトリの中を読むツールは承認なしで許可する", async () => {
    const { canUseTool, chunks } = setup();
    expect(
      await canUseTool("Read", { file_path: "/work/a" }, context() as never),
    ).toEqual({ behavior: "allow", updatedInput: { file_path: "/work/a" } });
    expect(
      await canUseTool(
        "Grep",
        { pattern: "x", path: "/docs/notes" },
        context() as never,
      ),
    ).toMatchObject({ behavior: "allow" });
    expect(
      await canUseTool("WebSearch", { query: "x" }, context() as never),
    ).toMatchObject({ behavior: "allow" });
    expect(chunks).toEqual([]);
  });

  test("会話のディレクトリの外を読むときは承認を求める", () => {
    const { canUseTool, broker } = setup();
    void canUseTool(
      "Read",
      { file_path: "/home/u/.ssh/id_ed25519" },
      context() as never,
    );
    void canUseTool("Glob", { pattern: "/etc/**" }, context() as never);
    void canUseTool("Grep", { pattern: "x", path: "/work" }, {
      ...context(),
      blockedPath: "/home/u/.aws/credentials",
    } as never);
    expect(broker.pendingFor("c1").map((p) => p.toolName)).toEqual([
      "Read",
      "Glob",
      "Grep",
    ]);
  });

  test("WebFetch は自動で許可しない", async () => {
    const { canUseTool, broker } = setup();
    void canUseTool("WebFetch", { url: "https://x" }, context() as never);
    expect(broker.pendingFor("c1")).toHaveLength(1);
  });

  test("承認要求を流し、許可すると allow で解決して allowed を流す", async () => {
    const { canUseTool, chunks, broker, changes } = setup();
    const decision = canUseTool(
      "Bash",
      { command: "touch a" },
      context() as never,
    );
    expect(chunks).toHaveLength(1);
    const pending = chunks[0];
    expect(pending?.data).toMatchObject({
      toolName: "Bash",
      toolUseId: "toolu_1",
      description: "Create a file",
      input: { command: "touch a" },
      status: "pending",
    });
    const approvalId = pending?.data.approvalId ?? "";
    expect(
      Result.isSuccess(
        broker.respond({ chatId: "c1", approvalId, behavior: "allow" }),
      ),
    ).toBe(true);
    expect(await decision).toEqual({
      behavior: "allow",
      updatedInput: { command: "touch a" },
    });
    expect(chunks[1]).toMatchObject({
      id: approvalId,
      data: { status: "allowed" },
    });
    expect(changes).toEqual([
      ["c1", 1],
      ["c1", 0],
    ]);
  });

  test("拒否すると理由付きの deny で解決する（理由が空なら既定の文言）", async () => {
    const { canUseTool, chunks, broker } = setup();
    const first = canUseTool("Bash", {}, context() as never);
    broker.respond({
      chatId: "c1",
      approvalId: chunks[0]?.data.approvalId ?? "",
      behavior: "deny",
      message: "危ないのでやめて",
    });
    expect(await first).toEqual({
      behavior: "deny",
      message: "危ないのでやめて",
    });
    const second = canUseTool("Bash", {}, context() as never);
    broker.respond({
      chatId: "c1",
      approvalId: chunks[2]?.data.approvalId ?? "",
      behavior: "deny",
      message: " ",
    });
    expect(await second).toEqual({
      behavior: "deny",
      message: DEFAULT_DENY_MESSAGE,
    });
  });

  test("別の会話や存在しない ID には答えられない", () => {
    const { canUseTool, chunks, broker } = setup();
    void canUseTool("Bash", {}, context() as never);
    const approvalId = chunks[0]?.data.approvalId ?? "";
    for (const result of [
      broker.respond({ chatId: "other", approvalId, behavior: "allow" }),
      broker.respond({ chatId: "c1", approvalId: "nope", behavior: "allow" }),
    ]) {
      expect(Result.isFailure(result) && result.error.name).toBe(
        "ApprovalNotFoundError",
      );
    }
    expect(broker.pendingFor("c1")).toHaveLength(1);
  });

  test("中断されたら deny で解決する（signal・denyAll）", async () => {
    const { canUseTool, chunks, broker } = setup();
    const controller = new AbortController();
    const bySignal = canUseTool(
      "Bash",
      {},
      context(controller.signal) as never,
    );
    const byDenyAll = canUseTool("Bash", {}, context() as never);
    controller.abort();
    expect((await bySignal)?.behavior).toBe("deny");
    broker.denyAll("c1");
    expect((await byDenyAll)?.behavior).toBe("deny");
    expect(chunks.filter((c) => c.data.status === "denied")).toHaveLength(2);
    expect(broker.pendingFor("c1")).toEqual([]);
  });
});

describe("AskUserQuestion（#422）", () => {
  const input = {
    questions: [
      {
        question: "どの言語？",
        header: "言語",
        options: [
          { label: "TS", description: "" },
          { label: "Py", description: "" },
        ],
        multiSelect: false,
      },
      {
        question: "どの機能？",
        header: "機能",
        options: [
          { label: "ログ", description: "" },
          { label: "テスト", description: "" },
        ],
        multiSelect: true,
      },
    ],
  };
  const setupQuestions = (capabilities: string[] = []) => {
    const broker = createApprovalBroker();
    const chunks: ApprovalChunk[] = [];
    const canUseTool = broker.createCanUseTool(
      "c1",
      (c) => chunks.push(c),
      { cwd: "/work", additionalDirectories: [] },
      () => capabilities,
    );
    const ask = () =>
      canUseTool("AskUserQuestion", input, {
        ...context(),
        displayName: "AskUserQuestion",
      } as never);
    const approvalId = () => chunks[0]?.data.approvalId ?? "";
    return { broker, chunks, ask, approvalId };
  };

  test("答えを入れた入力で許可し、答えを残す", async () => {
    const { broker, chunks, ask, approvalId } = setupQuestions();
    const pending = ask();
    expect(chunks[0]?.data).toMatchObject({
      toolName: "AskUserQuestion",
      status: "pending",
    });
    const answers = { "どの言語？": "TS", "どの機能？": "ログ, 独自の機能" };
    expect(
      Result.isSuccess(
        broker.respond({ chatId: "c1", approvalId: approvalId(), answers }),
      ),
    ).toBe(true);
    expect(await pending).toEqual({
      behavior: "allow",
      updatedInput: { ...input, answers },
    });
    expect(chunks[1]?.data).toMatchObject({ status: "allowed", answers });
  });

  test("答えずに閉じると未回答で返す。CLI が受け取れるときだけ理由を annotations で付ける", async () => {
    const withCapability = setupQuestions(["ask_user_question_unanswered_v1"]);
    const pending = withCapability.ask();
    withCapability.broker.respond({
      chatId: "c1",
      approvalId: withCapability.approvalId(),
      unanswered: "dismissed",
    });
    expect(await pending).toEqual({
      behavior: "allow",
      updatedInput: {
        ...input,
        answers: {},
        annotations: {
          "どの言語？": { unanswered: "dismissed" },
          "どの機能？": { unanswered: "dismissed" },
        },
      },
    });
    expect(withCapability.chunks[1]?.data).toMatchObject({
      status: "allowed",
      unanswered: "dismissed",
    });

    const without = setupQuestions();
    const pendingWithout = without.ask();
    without.broker.respond({
      chatId: "c1",
      approvalId: without.approvalId(),
      unanswered: "dismissed",
    });
    expect(await pendingWithout).toEqual({
      behavior: "allow",
      updatedInput: { ...input, answers: {} },
    });
  });

  test("チャットで返信したら未回答で返し、生成を止めたら拒否で終える", async () => {
    const replied = setupQuestions(["ask_user_question_unanswered_v1"]);
    const pending = replied.ask();
    expect(replied.broker.dismissQuestions("c1", "replied_in_chat")).toBe(1);
    expect(await pending).toMatchObject({
      behavior: "allow",
      updatedInput: {
        answers: {},
        annotations: { "どの言語？": { unanswered: "replied_in_chat" } },
      },
    });
    expect(replied.broker.dismissQuestions("c1", "replied_in_chat")).toBe(0);

    const stopped = setupQuestions();
    const pendingStopped = stopped.ask();
    stopped.broker.denyAll("c1");
    expect((await pendingStopped)?.behavior).toBe("deny");
  });

  test("ほかのツールの承認は dismissQuestions で答えない", async () => {
    const broker = createApprovalBroker();
    const chunks: ApprovalChunk[] = [];
    const canUseTool = broker.createCanUseTool("c1", (c) => chunks.push(c), {
      cwd: "/work",
      additionalDirectories: [],
    });
    void canUseTool("Bash", { command: "ls" }, context() as never);
    expect(broker.dismissQuestions("c1", "replied_in_chat")).toBe(0);
    expect(broker.pendingFor("c1")).toHaveLength(1);
    broker.denyAll("c1");
  });
});

describe("このフォルダへのアクセスを許可（#513）", () => {
  test("外を読む承認には、足せるフォルダを付ける。許可すると addDirectories を返し、同じフォルダは次から聞かない", async () => {
    const { broker, chunks, canUseTool } = setup();
    const first = canUseTool(
      "Read",
      { file_path: "/home/u/Downloads/a.pdf" },
      context() as never,
    );
    const [pending] = broker.pendingFor("c1");
    expect(pending?.grantableDirectories).toEqual(["/home/u/Downloads"]);
    expect(
      broker.respond({
        chatId: "c1",
        approvalId: pending?.approvalId ?? "",
        behavior: "allow",
        grantDirectories: true,
      }),
    ).toEqual(Result.succeed());
    expect(await first).toEqual({
      behavior: "allow",
      updatedInput: { file_path: "/home/u/Downloads/a.pdf" },
      updatedPermissions: [
        {
          type: "addDirectories",
          directories: ["/home/u/Downloads"],
          destination: "session",
        },
      ],
    });
    expect(chunks.at(-1)?.data).toMatchObject({
      status: "allowed",
      grantedDirectories: ["/home/u/Downloads"],
    });
    expect(broker.grantedDirectories("c1")).toEqual(["/home/u/Downloads"]);

    // 同じ会話で、同じフォルダの別のファイルは承認なしで読める
    expect(
      await canUseTool(
        "Read",
        { file_path: "/home/u/Downloads/sub/b.pdf" },
        context() as never,
      ),
    ).toMatchObject({ behavior: "allow" });
    expect(broker.pendingFor("c1")).toEqual([]);

    // 別の会話には引き継がない
    const other = broker.createCanUseTool("c2", () => {}, {
      cwd: "/work",
      additionalDirectories: [],
    });
    void other(
      "Read",
      { file_path: "/home/u/Downloads/b.pdf" },
      context() as never,
    );
    expect(broker.pendingFor("c2")).toHaveLength(1);
    expect(broker.grantedDirectories("c2")).toEqual([]);
  });

  test("通常の「許可」はその 1 回だけで、フォルダは足さない", async () => {
    const { broker, canUseTool } = setup();
    const first = canUseTool(
      "Read",
      { file_path: "/home/u/Downloads/a.pdf" },
      context() as never,
    );
    const [pending] = broker.pendingFor("c1");
    broker.respond({
      chatId: "c1",
      approvalId: pending?.approvalId ?? "",
      behavior: "allow",
    });
    expect(await first).toEqual({
      behavior: "allow",
      updatedInput: { file_path: "/home/u/Downloads/a.pdf" },
    });
    expect(broker.grantedDirectories("c1")).toEqual([]);
    void canUseTool(
      "Read",
      { file_path: "/home/u/Downloads/b.pdf" },
      context() as never,
    );
    expect(broker.pendingFor("c1")).toHaveLength(1);
  });

  test("Claude in Chrome の添付は、外のファイルがあれば自動で許可せずにカードを出す", async () => {
    const broker = createApprovalBroker({ autoAllow: () => true });
    const canUseTool = broker.createCanUseTool("c1", () => {}, {
      cwd: "/work",
      additionalDirectories: [],
    });
    const upload = "mcp__claude-in-chrome__file_upload";
    expect(
      await canUseTool(
        upload,
        { paths: ["/work/a.pdf"], ref: "r1" },
        context() as never,
      ),
    ).toMatchObject({ behavior: "allow" });
    void canUseTool(
      upload,
      { paths: ["/work/a.pdf", "/home/u/Downloads/b.pdf"], ref: "r1" },
      context() as never,
    );
    expect(broker.pendingFor("c1").map((p) => p.grantableDirectories)).toEqual([
      ["/home/u/Downloads"],
    ]);
  });

  test("足せるフォルダが無い承認には付けない", () => {
    const { broker, canUseTool } = setup();
    void canUseTool("Bash", { command: "touch a" }, context() as never);
    expect(broker.pendingFor("c1")[0]?.grantableDirectories).toBeUndefined();
  });
});

test("Codex の確認は自動許可せず、未選択の許可を防ぎ、中止で待機を解く（#868）", async () => {
  const broker = createApprovalBroker({ autoAllow: () => true });
  const canUseTool = broker.createCanUseTool("c1", () => {}, {
    cwd: "/work",
    additionalDirectories: [],
  });
  const controller = new AbortController();
  const result = canUseTool(
    "CodexMcpElicitation",
    {
      server: "computer-use",
      message: "Google Chrome",
      fields: [
        {
          key: "remember",
          label: "保存",
          options: [{ label: "いいえ", value: false }],
        },
      ],
    },
    context(controller.signal) as never,
  );
  const approvalId = broker.pendingFor("c1")[0]?.approvalId ?? "";
  expect(approvalId).not.toBe("");
  expect(
    Result.isFailure(
      broker.respond({ chatId: "c1", approvalId, behavior: "allow" }),
    ),
  ).toBe(true);
  controller.abort();
  expect(await result).toMatchObject({ behavior: "deny" });
  expect(broker.pendingFor("c1")).toEqual([]);
});

describe("Computer Use のアプリへのアクセス", () => {
  type App = { id: string; name: string; risk: "low" | "high" };
  const monet: App = { id: "app.monet", name: "monet", risk: "low" };
  const form = (app?: App, fields: unknown[] = []) => ({
    server: "cua_repl",
    message: `Allow Computer Use to use "${app?.name ?? "monet"}"?`,
    fields,
    ...(app === undefined ? {} : { app }),
  });
  const open = (options: Parameters<typeof createApprovalBroker>[0] = {}) => {
    const broker = createApprovalBroker(options);
    const chunks: ApprovalChunk[] = [];
    const ask = (
      input: Record<string, unknown>,
      chatId = "c1",
      signal?: AbortSignal,
    ) =>
      broker.createCanUseTool(chatId, (c) => chunks.push(c), {
        cwd: "/work",
        additionalDirectories: [],
      })("CodexMcpElicitation", input, context(signal) as never);
    const answer = (grantApp?: boolean, chatId = "c1") =>
      broker.respond({
        chatId,
        approvalId: broker.pendingFor(chatId)[0]?.approvalId ?? "",
        answers: {},
        grantApp,
      });
    const count = (chatId = "c1") => broker.pendingFor(chatId).length;
    return { broker, chunks, ask, answer, count };
  };

  test("この会話では許可すると同じアプリを再確認せず、取り消すと再び確認する", async () => {
    const { broker, chunks, ask, answer, count } = open();
    const first = ask(form(monet));
    expect(Result.isSuccess(answer(true))).toBe(true);
    expect(await first).toEqual({
      behavior: "allow",
      updatedInput: { answers: {} },
    });
    expect(chunks.at(-1)?.data).toMatchObject({
      status: "allowed",
      grantedApp: monet,
    });
    for (let i = 0; i < 8; i++)
      expect(await ask(form(monet))).toMatchObject({ behavior: "allow" });
    expect(count()).toBe(0);
    expect(broker.grantedApps("c1")).toEqual([monet]);

    broker.revokeApp("c2", monet.id);
    expect(broker.grantedApps("c1")).toEqual([monet]);
    broker.revokeApp("c1", monet.id);
    expect(broker.grantedApps("c1")).toEqual([]);
    void ask(form(monet));
    expect(count()).toBe(1);
  });

  test("今回のみの許可と拒否は覚えない", async () => {
    const { broker, ask, answer, count } = open();
    const once = ask(form(monet));
    answer();
    expect(await once).toMatchObject({ behavior: "allow" });
    const denied = ask(form(monet));
    expect(count()).toBe(1);
    broker.respond({
      chatId: "c1",
      approvalId: broker.pendingFor("c1")[0]?.approvalId ?? "",
      behavior: "deny",
    });
    expect(await denied).toMatchObject({ behavior: "deny" });
    void ask(form(monet));
    expect(count()).toBe(1);
    expect(broker.grantedApps("c1")).toEqual([]);
  });

  test("別のアプリ・別の会話・選択肢のある確認・識別できない確認・ほかのツールには及ばない", () => {
    const { broker, ask, answer, count } = open();
    void ask(form(monet));
    answer(true);
    // 表示名が同じでも bundle ID が違えば別のアプリ
    void ask(form({ ...monet, id: "evil.monet" }));
    void ask(form());
    void ask(
      form(monet, [
        { key: "a", label: "a", options: [{ label: "はい", value: true }] },
      ]),
    );
    void ask(form({ ...monet, risk: "high" }));
    void broker.createCanUseTool("c1", () => {}, {
      cwd: "/work",
      additionalDirectories: [],
    })("Bash", { command: "ls", app: monet }, context() as never);
    expect(count()).toBe(5);
    void ask(form(monet), "branch");
    expect(count("branch")).toBe(1);
    expect(broker.grantedApps("branch")).toEqual([]);
  });

  test("識別できない確認は、会話の間の許可を受け付けず、確認を続ける", () => {
    const { broker, ask, answer, count } = open();
    void ask(form());
    expect(Result.isFailure(answer(true))).toBe(true);
    expect(count()).toBe(1);
    expect(broker.grantedApps("c1")).toEqual([]);
  });

  test("待っていた同じアプリの確認だけを、続けて許可する", async () => {
    const { ask, answer, count } = open();
    void ask(form(monet));
    const same = ask(form(monet));
    void ask(form({ ...monet, id: "com.apple.calculator" }));
    void ask(form(monet), "c2");
    answer(true);
    expect(await same).toMatchObject({ behavior: "allow" });
    expect(count()).toBe(1);
    expect(count("c2")).toBe(1);
  });

  test("許可していても、中止した回答では許可しない", async () => {
    const { ask, answer } = open();
    void ask(form(monet));
    answer(true);
    expect(await ask(form(monet), "c1", AbortSignal.abort())).toMatchObject({
      behavior: "deny",
    });
  });

  test("利用者がいない自動の回答では、許可済みのアプリも許可しない", async () => {
    const { broker, ask, answer, count } = open();
    void ask(form(monet));
    answer(true);
    const unattended = broker.createCanUseTool(
      "c1",
      () => {},
      { cwd: "/work", additionalDirectories: [] },
      () => [],
      "自動の回答",
    );
    expect(
      await unattended("CodexMcpElicitation", form(monet), context() as never),
    ).toEqual({ behavior: "deny", message: "自動の回答" });
    expect(count()).toBe(0);
  });

  test("ノートの承認と許可を共有し、取り消しも両方に効く", async () => {
    const grantedApps = new Map();
    const chat = open({ grantedApps });
    const note = open({ grantedApps });
    void note.ask(form(monet));
    note.answer(true);
    expect(await chat.ask(form(monet))).toMatchObject({ behavior: "allow" });
    chat.broker.revokeApp("c1", monet.id);
    void note.ask(form(monet));
    expect(note.count()).toBe(1);
  });
});
