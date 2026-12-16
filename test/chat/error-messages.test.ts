import { describe, expect, test } from "bun:test";
import {
  CODEX_WRITER_BUSY_MESSAGE,
  formatStreamErrorLog,
  isSleepInterruptionError,
  toUserErrorMessage,
} from "../../src/chat/error-messages.ts";
import {
  CodexAppServerError,
  CodexImageInputError,
  CodexResumeBusyError,
} from "../../src/provider/codex/app-server.ts";
import { ClaudeCodeApiError } from "../../src/provider/index.ts";

describe("toUserErrorMessage", () => {
  test("CodexImageInputError は画像を渡せなかった理由と確認ポイントを返す", () => {
    const message = toUserErrorMessage(
      new CodexImageInputError({ detail: "file part: image/svg+xml" }),
    );
    expect(message).toContain("画像を Codex に渡せませんでした");
    expect(message).toContain("file part: image/svg+xml");
    expect(message).toContain("PNG・JPEG・GIF・WebP");
  });

  test("CodexAppServerError は詳細付きのメッセージを返す", () => {
    expect(
      toUserErrorMessage(
        new CodexAppServerError({ detail: "connection closed" }),
      ),
    ).toBe("Codex の実行に失敗しました（connection closed）。");
  });

  test("CodexResumeBusyError は既存の競合メッセージを返す", () => {
    expect(toUserErrorMessage(new CodexResumeBusyError())).toBe(
      CODEX_WRITER_BUSY_MESSAGE,
    );
  });

  test("PC のスリープによる中断（server_error + went to sleep mid-response）を判別して原因と設定案内を返す（#848）", () => {
    const sleepError = new ClaudeCodeApiError({
      kind: "server_error",
      detail:
        "API Error: Your computer went to sleep mid-response. The response above may be incomplete.",
    });
    expect(isSleepInterruptionError(sleepError)).toBe(true);
    expect(toUserErrorMessage(sleepError)).toBe(
      "PC がスリープしたため回答が途中で中断されました。",
    );
    expect(
      toUserErrorMessage(sleepError, { suggestPreventIdleSleep: true }),
    ).toContain("回答の生成中は Mac のスリープを防ぐ");

    const normalServerError = new ClaudeCodeApiError({
      kind: "server_error",
      detail: "Internal server error",
    });
    expect(isSleepInterruptionError(normalServerError)).toBe(false);
    expect(toUserErrorMessage(normalServerError)).toBe(
      "Claude が混み合っています。しばらく待ってから送信してください。",
    );
  });
});

describe("formatStreamErrorLog（#848）", () => {
  test("想定内の API・実行エラーは簡潔な 1 行ログに整え、想定外エラーは undefined にする", () => {
    const sleepError = new ClaudeCodeApiError({
      kind: "server_error",
      detail:
        "API Error: Your computer went to sleep mid-response. The response above may be incomplete.",
    });
    expect(formatStreamErrorLog(sleepError)).toBe(
      "[chat] ClaudeCodeApiError (server_error): API Error: Your computer went to sleep mid-response. The response above may be incomplete.",
    );
    expect(
      formatStreamErrorLog(new CodexAppServerError({ detail: "closed" })),
    ).toBe("[chat] CodexAppServerError: closed");
    expect(formatStreamErrorLog(new Error("unexpected"))).toBeUndefined();
  });
});
