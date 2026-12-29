import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type { UIMessageChunk } from "ai";
import { ChatRunner } from "./chat-runner.ts";

export class ChatAlreadyRunningError extends ErrorFactory({
  name: "ChatAlreadyRunningError",
  message: (fields) => `Chat is already generating: ${fields.chatId}`,
  fields: ErrorFactory.fields<{ chatId: string }>(),
}) {}

export class TooManyRunnersError extends ErrorFactory({
  name: "TooManyRunnersError",
  message: (fields) =>
    `Too many chats are generating at the same time (limit: ${fields.limit}).`,
  fields: ErrorFactory.fields<{ limit: number }>(),
}) {}

/**
 * 同時に生成できる会話の数。生成中でも「現在地を維持して送信」で次々と分岐に質問できるよう、
 * 多めにしている（#225）。
 */
export const DEFAULT_MAX_CONCURRENT = 10;

/** 生成中の ChatRunner を会話ごとに管理する。同時に生成できる数に上限を設ける。 */
export class RunnerRegistry {
  private readonly runners = new Map<string, ChatRunner>();
  readonly maxConcurrent: number;

  private readonly onCount: ((count: number) => void) | undefined;
  constructor(
    options: { maxConcurrent?: number; onCount?: (count: number) => void } = {},
  ) {
    this.onCount = options.onCount;
    this.maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  }

  /**
   * いま生成を始められるか。発話を保存する前に確かめる
   * （保存してから始められないと、回答の無い発話が残る）。
   */
  canStart(
    chatId: string,
  ): Result.Result<void, ChatAlreadyRunningError | TooManyRunnersError> {
    if (this.runners.has(chatId)) {
      return Result.fail(new ChatAlreadyRunningError({ chatId }));
    }
    if (this.runners.size >= this.maxConcurrent) {
      return Result.fail(
        new TooManyRunnersError({ limit: this.maxConcurrent }),
      );
    }
    return Result.succeed();
  }

  /** 新しい会話の生成を始める空きがあるか。reserved は、これから始めることが決まっている数。 */
  hasCapacity(reserved = 0): boolean {
    return this.runners.size + reserved < this.maxConcurrent;
  }

  start(
    chatId: string,
    start: (signal: AbortSignal) => ReadableStream<UIMessageChunk>,
  ): Result.Result<ChatRunner, ChatAlreadyRunningError | TooManyRunnersError> {
    const allowed = this.canStart(chatId);
    if (Result.isFailure(allowed)) {
      return allowed;
    }
    const runner = new ChatRunner(chatId, start);
    this.runners.set(chatId, runner);
    this.onCount?.(this.runners.size);
    runner.onFinish(() => {
      if (this.runners.get(chatId) === runner) {
        this.runners.delete(chatId);
        this.onCount?.(this.runners.size);
      }
    });
    return Result.succeed(runner);
  }

  get(chatId: string): ChatRunner | undefined {
    return this.runners.get(chatId);
  }

  /** 生成中なら止めて true を返す。 */
  stop(chatId: string): boolean {
    const runner = this.runners.get(chatId);
    runner?.stop();
    return runner !== undefined;
  }

  /** 生成中の会話 ID。 */
  runningChatIds(): string[] {
    return [...this.runners.keys()];
  }

  /** サーバ終了時: すべて止めて、終わるのを待つ。 */
  async stopAll(): Promise<void> {
    const runners = [...this.runners.values()];
    for (const runner of runners) {
      runner.stop();
    }
    await Promise.all(runners.map((runner) => runner.done));
  }
}
