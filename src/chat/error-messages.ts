import {
  CodexAppServerError,
  CodexImageInputError,
  CodexResumeBusyError,
} from "../provider/codex/app-server.ts";
import { CopilotError } from "../provider/copilot/client.ts";
import {
  ClaudeCodeApiError,
  ClaudeCodeExecutionError,
  ClaudeCodeNotFoundError,
  ClaudeCodeProcessError,
  isAuthenticationError,
} from "../provider/index.ts";

import { SLEEP_CONTINUE_PROMPT } from "./sleep-interruption.ts";

export { SLEEP_CONTINUE_PROMPT };

export const CODEX_WRITER_BUSY_MESSAGE =
  "Codex の別の処理がこの会話を使用しています。先行する処理を終了してから「再試行」を押してください。";

const SLEEP_INTERRUPTION_PATTERN = /went to sleep mid-response/i;

/** PC のスリープによって Claude Code の回答が途中で中断されたエラーか判定する（#848）。 */
export const isSleepInterruptionError = (error: unknown): boolean =>
  error instanceof ClaudeCodeApiError &&
  error.kind === "server_error" &&
  typeof error.detail === "string" &&
  SLEEP_INTERRUPTION_PATTERN.test(error.detail);

export const isClaudeResumeAnchorMissing = (error: unknown) =>
  error instanceof ClaudeCodeExecutionError &&
  error.subtype === "error_during_execution" &&
  error.errors.some((detail) =>
    detail.includes("No message found with message.uuid of:"),
  );

export type UserErrorMessageOptions = {
  /** macOS でスリープ防止設定がオフのとき、設定の案内を添える（#848）。 */
  suggestPreventIdleSleep?: boolean;
};

/** 生成中のエラーを、UI に出す日本語のメッセージにする。 */
export const toUserErrorMessage = (
  error: unknown,
  options?: UserErrorMessageOptions,
): string => {
  if (error instanceof CodexResumeBusyError) return CODEX_WRITER_BUSY_MESSAGE;
  if (error instanceof CodexImageInputError) {
    return error.detail.trim() === ""
      ? "画像を Codex に渡せませんでした。PNG・JPEG・GIF・WebP の画像と、画像に対応したモデルか確認してください。"
      : `画像を Codex に渡せませんでした（${error.detail}）。PNG・JPEG・GIF・WebP の画像と、画像に対応したモデルか確認してください。`;
  }
  if (error instanceof CodexAppServerError) {
    return error.detail.trim() === ""
      ? "Codex の実行に失敗しました。"
      : `Codex の実行に失敗しました（${error.detail}）。`;
  }
  if (error instanceof CopilotError) {
    return `GitHub Copilot の実行に失敗しました（${error.message}）。モデルやログインの状態を確認してください。`;
  }
  if (error instanceof ClaudeCodeNotFoundError) {
    return "Claude Code（claude コマンド）が見つかりません。インストールしてから monet を起動し直してください。";
  }
  if (isAuthenticationError(error)) {
    return "Claude Code にログインしていません。ターミナルで `claude` を実行してログインしてください。";
  }
  if (error instanceof ClaudeCodeApiError) {
    if (isSleepInterruptionError(error)) {
      const base = "PC がスリープしたため回答が途中で中断されました。";
      return options?.suggestPreventIdleSleep === true
        ? `${base}設定の「回答の生成中は Mac のスリープを防ぐ」をオンにすると、アイドルスリープによる中断を防げます。`
        : base;
    }
    switch (error.kind) {
      case "rate_limit":
        return "利用上限に達しました。しばらく待ってから送信してください。";
      case "overloaded":
      case "server_error":
        return "Claude が混み合っています。しばらく待ってから送信してください。";
      case "billing_error":
      case "account_on_hold":
        return "アカウントの状態により利用できません。Claude のアカウント設定を確認してください。";
      case "model_not_found":
        return "選択したモデルを利用できません。別のモデルを選んでください。";
      default:
        return `Claude からエラーが返されました（${error.kind}）。`;
    }
  }
  if (error instanceof ClaudeCodeExecutionError) {
    if (isClaudeResumeAnchorMissing(error)) {
      // Claude Desktop などでコンパクションした会話は、送る前に確かめて履歴で続ける（#724）。
      // それでも見つからなかったとき（セッションを読めなかったなど）に出す
      return "Claude Code が会話の再開位置を見つけられませんでした。Claude Desktop などで会話をコンパクションすると、それより前の回答からは再開できません。monet で続ける場合は、新しいスレッドに必要な文脈を添えて送信してください。";
    }
    return `Claude Code の実行に失敗しました（${error.subtype}）。`;
  }
  return "予期しないエラーが発生しました。";
};

/**
 * streamText の想定内エラーを、スタックトレースやミニファイコード抜粋を伴わない 1 行ログに整える（#848）。
 * 想定外のエラーは undefined を返す。
 */
export const formatStreamErrorLog = (error: unknown): string | undefined => {
  if (error instanceof ClaudeCodeApiError) {
    const detail = error.detail?.trim();
    return detail
      ? `[chat] ClaudeCodeApiError (${error.kind}): ${detail}`
      : `[chat] ClaudeCodeApiError (${error.kind})`;
  }
  if (error instanceof ClaudeCodeExecutionError) {
    const detail = error.errors.filter((line) => line.trim() !== "").join("; ");
    return detail
      ? `[chat] ClaudeCodeExecutionError (${error.subtype}): ${detail}`
      : `[chat] ClaudeCodeExecutionError (${error.subtype})`;
  }
  if (
    error instanceof ClaudeCodeNotFoundError ||
    error instanceof ClaudeCodeProcessError ||
    error instanceof CodexResumeBusyError ||
    error instanceof CodexImageInputError ||
    error instanceof CodexAppServerError ||
    error instanceof CopilotError
  ) {
    return `[chat] ${error.name}: ${error.message}`;
  }
  return undefined;
};
