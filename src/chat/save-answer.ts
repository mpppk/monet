/**
 * 終わった回答の保存。ほかのプロセス（`monet mcp` など）の書き込みと重なったら、回数を限ってやり直す。
 * 回答の本文は、ログにもエラーの記録にも残さない。
 */
import { Result } from "@praha/byethrow";
import type { DatabaseError } from "../db/chat-repository.ts";
import { databaseErrorCode, isDatabaseLocked } from "../db/database-error.ts";

/** 回答を保存できなかった記録。質問の metadata に残す。 */
export type AnswerSaveFailure = {
  answerId: string;
  /** SQLite のエラーコード（`SQLITE_BUSY` など）。 */
  code: string;
  attempts: number;
  durationMs: number;
  at: string;
};

/** やり直すまでの待ち時間。1 回ごとに、DB の側でもロックが空くのを待つ（`busy_timeout`）。 */
export const ANSWER_SAVE_RETRY_DELAYS_MS: readonly number[] = [200, 1000];

/** 回答を保存できなかったことを、記録できるまでやり直す間隔。尽きたら最後の間隔で続ける。 */
export const UNSAVED_MARK_RETRY_DELAYS_MS: readonly number[] = [
  1000, 5000, 15_000, 30_000, 60_000,
];

/** 生成の終わりに画面へ出す文。回答の本文は、まだ画面にだけ残っている。 */
export const ANSWER_UNSAVED_MESSAGE =
  "回答を保存できませんでした。画面を読み直したり予約を再開したりすると回答は消えるので、必要な部分はコピーしてください。予約したメッセージは自動では送りません。";

/** 実行履歴など、あとから読む所に残すエラーの文。画面だけの案内は外す。 */
export const recordedErrorText = (errorText: string): string =>
  errorText === ANSWER_UNSAVED_MESSAGE
    ? "回答を保存できませんでした。"
    : errorText;

/**
 * 回答を保存する。ロックの競合だけを、`delays` の回数までやり直す。
 * `save` は同じ id で上書きするので、やり直しても回答は増えない。
 */
export const saveAnswer = async (
  answerId: string,
  save: () => Result.Result<unknown, DatabaseError>,
  delays: readonly number[] = ANSWER_SAVE_RETRY_DELAYS_MS,
): Promise<AnswerSaveFailure | undefined> => {
  const started = performance.now();
  for (let attempts = 1; ; attempts++) {
    const saved = save();
    if (Result.isSuccess(saved)) return undefined;
    const delay = delays[attempts - 1];
    if (delay === undefined || !isDatabaseLocked(saved.error))
      return {
        answerId,
        code: databaseErrorCode(saved.error),
        attempts,
        durationMs: Math.round(performance.now() - started),
        at: new Date().toISOString(),
      };
    await Bun.sleep(delay);
  }
};
