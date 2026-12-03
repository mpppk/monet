/**
 * 「タスク作成時に作業を開始」で、ゴールが空のタスクを作ったときの作業の始め方（#483）。
 * 推奨アクションを作り、その 1 件目（優先度がいちばん高いもの）を、概要の「実行」と同じく
 * 依頼の本文を最初のメッセージにした新しいスレッドで送る。
 *
 * 候補が 0 件・生成や送信に失敗したときは、理由を返す（作ったタスクはそのまま残す）。
 */
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type { RecommendedAction } from "../db/schema.ts";

/** 推奨アクションの候補が無かった。 */
export class NoRecommendedActionError extends ErrorFactory({
  name: "NoRecommendedActionError",
  message:
    "推奨アクションの候補がありませんでした。ゴールを書くか、スレッドを作って始めてください。",
}) {}

/** 推奨アクションを作るのに時間がかかりすぎた。 */
export class RecommendationTimeoutError extends ErrorFactory({
  name: "RecommendationTimeoutError",
  message: "推奨アクションを作るのに時間がかかりすぎました。",
}) {}

/** 推奨アクションを待つ時間の上限。 */
export const RECOMMENDATION_START_TIMEOUT_MS = 90_000;

export const startWithRecommendation = async <
  GenerateError extends Error,
  StartError extends Error,
>(deps: {
  /** 推奨アクションを作り、作り終えるまで待って返す。 */
  generate: () => Promise<Result.Result<RecommendedAction[], GenerateError>>;
  /** 依頼の本文を最初のメッセージにした新しいスレッドを作り、送信を始める。 */
  startChat: (prompt: string) => Result.Result<{ chatId: string }, StartError>;
  timeoutMs?: number | undefined;
}): Promise<
  Result.Result<
    { chatId: string; action: RecommendedAction },
    | GenerateError
    | StartError
    | NoRecommendedActionError
    | RecommendationTimeoutError
  >
> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Result.Result<never, RecommendationTimeoutError>>(
    (resolve) => {
      timer = setTimeout(
        () => resolve(Result.fail(new RecommendationTimeoutError())),
        deps.timeoutMs ?? RECOMMENDATION_START_TIMEOUT_MS,
      );
    },
  );
  const generated = await Promise.race([deps.generate(), timeout]).finally(() =>
    clearTimeout(timer),
  );
  if (Result.isFailure(generated)) return generated;
  const action = generated.value[0];
  if (action === undefined) return Result.fail(new NoRecommendedActionError());
  return Result.pipe(
    deps.startChat(action.prompt),
    Result.map(({ chatId }) => ({ chatId, action })),
  );
};
