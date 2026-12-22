import type { ChatTransport, UIMessageChunk } from "ai";
import type { ChatUIMessage, Effort } from "../../chat/chat-service.ts";
import type { ApiClient } from "./orpc.ts";
import { peekIterable, toReadableStream } from "./stream.ts";

export type SendSettings = {
  model?: string;
  effort?: Effort | null;
  fastMode?: boolean;
};

/**
 * useChat から oRPC（chat.send / chat.regenerate / chat.reconnect）を呼ぶ ChatTransport。
 *
 * - abortSignal（useChat の stop）で切れるのは購読だけ。サーバ側の生成を止めるには chat.stop を呼ぶ
 * - サーバは再接続時にバッファを先頭から流し直すので resumeStreamIsReplay を true にする
 */
export class OrpcChatTransport implements ChatTransport<ChatUIMessage> {
  readonly resumeStreamIsReplay = true;

  constructor(
    private readonly api: ApiClient,
    private readonly settings: () => SendSettings = () => ({}),
    /** 再接続したときに、生成中のストリームが無かった（生成していない・もう終わった）。 */
    private readonly onNoStream: () => void = () => {},
    private readonly onAccepted: (messageId: string) => void = () => {},
  ) {}

  async sendMessages({
    trigger,
    chatId,
    messageId,
    messages,
    abortSignal,
  }: Parameters<ChatTransport<ChatUIMessage>["sendMessages"]>[0]): Promise<
    ReadableStream<UIMessageChunk>
  > {
    const options = abortSignal === undefined ? {} : { signal: abortSignal };
    if (trigger === "regenerate-message") {
      return toReadableStream(
        await this.api.chat.regenerate({ chatId }, options),
      );
    }
    const last = messages.at(-1);
    if (last === undefined || last.role !== "user") {
      throw new Error("送信するユーザー発話がありません");
    }
    // sendMessage({ messageId }) は既存の発話の書き換え（それより後ろは消える）
    if (messageId !== undefined) {
      const text = last.parts
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n\n");
      return toReadableStream(
        await this.api.chat.edit({ chatId, messageId, text }, options),
      );
    }
    const { model, effort, fastMode } = this.settings();
    const iterable = await this.api.chat.send(
      {
        chatId,
        message: { id: last.id, role: "user", parts: last.parts },
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        ...(fastMode === undefined ? {} : { fastMode }),
      },
      options,
    );
    this.onAccepted(last.id);
    return toReadableStream(iterable);
  }

  async reconnectToStream({
    chatId,
    abortSignal,
  }: Parameters<
    ChatTransport<ChatUIMessage>["reconnectToStream"]
  >[0]): Promise<ReadableStream<UIMessageChunk> | null> {
    const iterable = await this.api.chat.reconnect(
      { chatId },
      abortSignal === undefined ? {} : { signal: abortSignal },
    );
    // 生成中でなければすぐ終わる。useChat には「再開するストリームは無い」と伝える
    const peeked = await peekIterable(iterable);
    if (peeked === null) {
      this.onNoStream();
      return null;
    }
    return toReadableStream(peeked);
  }
}
