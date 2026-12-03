import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { startWithRecommendation } from "../../src/task/start-with-recommendation.ts";

const action = (title: string) => ({
  id: crypto.randomUUID(),
  title,
  prompt: `${title}して`,
});

describe("startWithRecommendation（#483）", () => {
  test("1 件目の依頼で始める", async () => {
    const prompts: string[] = [];
    const started = await startWithRecommendation({
      generate: async () => Result.succeed([action("調べる"), action("書く")]),
      startChat: (prompt) => {
        prompts.push(prompt);
        return Result.succeed({ chatId: "c1" });
      },
    });
    expect(Result.isSuccess(started) && started.value.chatId).toBe("c1");
    expect(prompts).toEqual(["調べるして"]);
  });

  test("候補が無い・時間がかかりすぎたら、始めずに理由を返す", async () => {
    let calls = 0;
    const startChat = () => {
      calls += 1;
      return Result.succeed({ chatId: "c" });
    };
    const empty = await startWithRecommendation({
      generate: async () => Result.succeed([]),
      startChat,
    });
    expect(Result.isFailure(empty) && empty.error.name).toBe(
      "NoRecommendedActionError",
    );
    const slow = await startWithRecommendation({
      generate: () =>
        new Promise<Result.Result<ReturnType<typeof action>[], Error>>(
          () => {},
        ),
      startChat,
      timeoutMs: 10,
    });
    expect(Result.isFailure(slow) && slow.error.message).toBe(
      "推奨アクションを作るのに時間がかかりすぎました。",
    );
    expect(calls).toBe(0);
  });
});
