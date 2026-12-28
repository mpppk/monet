import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { MessageSender } from "../chat/message-sender.ts";

export type SteeredMessage = {
  id: string;
  text: string;
  /** 利用者以外が送ったとき（#1237）。 */
  sender?: MessageSender;
};

export const createSteeringInput = (
  onAccepted: (message: SteeredMessage) => void,
) => {
  let input: ReadableStreamDefaultController<SDKUserMessage> | undefined;
  let supported = false;
  const pending = new Map<string, SteeredMessage>();
  const accepted = new Set<string>();
  const messages = new ReadableStream<SDKUserMessage>({
    start: (controller) => {
      input = controller;
    },
    cancel: () => {
      input = undefined;
    },
  });
  return {
    messages,
    enable: () => {
      supported = true;
    },
    isOpen: () => supported && input !== undefined,
    hasPending: () => pending.size > 0,
    hasAccepted: () => accepted.size > 0,
    /** content は AI に渡す本文（省くと、画面に出す本文と同じ）。 */
    offer: (message: SteeredMessage, content = message.text) => {
      if (!supported || input === undefined) return false;
      const uuid = crypto.randomUUID();
      pending.set(uuid, message);
      input.enqueue({
        type: "user",
        uuid,
        priority: "next",
        parent_tool_use_id: null,
        message: { role: "user", content },
      });
      return true;
    },
    accept: (uuid: string) => {
      const message = pending.get(uuid);
      if (message === undefined) return;
      pending.delete(uuid);
      accepted.add(message.id);
      onAccepted(message);
    },
    close: () => {
      input?.close();
      input = undefined;
    },
    pending: () => [...pending.values()].map((message) => message.id),
    accepted: () => accepted,
  };
};

export type SteeringInput = ReturnType<typeof createSteeringInput>;

export const startedSteeringUuid = (message: unknown): string | undefined =>
  typeof message === "object" &&
  message !== null &&
  "type" in message &&
  message.type === "command_lifecycle" &&
  "state" in message &&
  message.state === "started" &&
  "command_uuid" in message &&
  typeof message.command_uuid === "string"
    ? message.command_uuid
    : undefined;

/** 受領の通知（queued・replay）だけでは、まだモデルが読んだとは限らない。 */
export const echoedSteeringUuids = (message: unknown): string[] => {
  if (typeof message !== "object" || message === null) return [];
  if (
    "user_message_uuids" in message &&
    Array.isArray(message.user_message_uuids)
  ) {
    return message.user_message_uuids.filter(
      (uuid): uuid is string => typeof uuid === "string",
    );
  }
  return "user_message_uuid" in message &&
    typeof message.user_message_uuid === "string"
    ? [message.user_message_uuid]
    : [];
};
