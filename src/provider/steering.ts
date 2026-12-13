import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

export type SteeredMessage = { id: string; text: string };

export const createSteeringInput = (
  onAccepted: (message: SteeredMessage) => void,
) => {
  let input: ReadableStreamDefaultController<SDKUserMessage> | undefined;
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
    isOpen: () => input !== undefined,
    hasPending: () => pending.size > 0,
    hasAccepted: () => accepted.size > 0,
    offer: (message: SteeredMessage) => {
      if (input === undefined) return false;
      const uuid = crypto.randomUUID();
      pending.set(uuid, message);
      input.enqueue({
        type: "user",
        uuid,
        priority: "next",
        parent_tool_use_id: null,
        message: { role: "user", content: message.text },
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

/** 受領の通知（queued・replay）だけでは、まだモデルが読んだとは限らない。 */
export const acceptedSteeringUuids = (message: unknown): string[] => {
  if (typeof message !== "object" || message === null) return [];
  if (
    "type" in message &&
    message.type === "command_lifecycle" &&
    "state" in message &&
    message.state === "started" &&
    "command_uuid" in message &&
    typeof message.command_uuid === "string"
  ) {
    return [message.command_uuid];
  }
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
