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
