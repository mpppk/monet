import { describe, expect, test } from "bun:test";
import {
  CODEX_WRITER_BUSY_MESSAGE,
  toUserErrorMessage,
} from "../../src/chat/error-messages.ts";
import {
  CodexAppServerError,
  CodexImageInputError,
  CodexResumeBusyError,
} from "../../src/provider/codex/app-server.ts";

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
});
