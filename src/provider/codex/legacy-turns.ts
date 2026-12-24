import { Result } from "@praha/byethrow";
import * as z from "zod";
import type { MessageRow } from "../../db/schema.ts";
import { connectCodex, type SpawnAppServer } from "./app-server.ts";
import type { CodexTurnAnchor } from "./turn-anchor.ts";

const part = z.object({ type: z.string(), text: z.string().optional() });
const item = part.extend({ content: z.unknown().optional() });
const turns = z.array(
  z.object({
    id: z.string().min(1),
    status: z.string(),
    items: z.array(item),
  }),
);
type Turn = z.output<typeof turns>[number];
const page = z.object({ data: turns, nextCursor: z.string().nullable() });
const thread = z.object({ thread: z.object({ turns }) });
type KnownTurn = { id: string; question: string; answer: string };

const textOf = (parts: { type: string; text?: string | undefined }[]) =>
  parts
    .flatMap((value) =>
      value.type === "text" && value.text ? [value.text] : [],
    )
    .join("\n\n");

/** すでに保存されている会話を読む。Codex が起動しない場合も monet の会話は開ける。 */
export const readLegacyCodexTurns = async (
  spawn: SpawnAppServer,
  clientVersion: string,
  threadId: string,
): Promise<KnownTurn[]> => {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const connected = await connectCodex(() => {
    const process = spawn();
    deadline = setTimeout(() => process.kill(), 5_000);
    return process;
  }, clientVersion);
  if (Result.isFailure(connected)) {
    clearTimeout(deadline);
    return [];
  }
  const app = connected.value;
  const history: Turn[] = [];
  try {
    let cursor: string | null = null;
    const seen = new Set<string>();
    do {
      const response = await app.request<unknown>("thread/turns/list", {
        threadId,
        cursor,
        limit: 100,
        itemsView: "full",
      });
      if (Result.isFailure(response) && cursor === null) {
        // ページ単位の読み込みに対応する前の Codex CLI。
        const read = await app.request<unknown>("thread/read", {
          threadId,
          includeTurns: true,
        });
        if (Result.isFailure(read)) return [];
        const parsed = thread.safeParse(read.value);
        if (!parsed.success) return [];
        history.push(...parsed.data.thread.turns);
        break;
      }
      if (Result.isFailure(response)) return [];
      const parsed = page.safeParse(response.value);
      if (!parsed.success) return [];
      history.push(...parsed.data.data);
      cursor = parsed.data.nextCursor;
      if (cursor !== null) {
        if (seen.has(cursor)) return [];
        seen.add(cursor);
      }
    } while (cursor !== null);
  } finally {
    clearTimeout(deadline);
    app.close();
  }
  return history.flatMap(({ id, status, items }) => {
    if (status !== "completed") return [];
    const questions = items.filter((value) => value.type === "userMessage");
    const content = part.array().safeParse(questions[0]?.content).data;
    if (
      questions.length !== 1 ||
      content === undefined ||
      !content.every((value) => value.type === "text")
    ) {
      return [];
    }
    const question = textOf(content);
    const answer = items
      .flatMap((value) =>
        value.type === "agentMessage" && value.text ? [value.text] : [],
      )
      .join("\n\n");
    return question === "" || answer === "" ? [] : [{ id, question, answer }];
  });
};

export type ReadLegacyCodexTurns = (threadId: string) => Promise<KnownTurn[]>;

const assistantText = (message: MessageRow): string => {
  const metadata = message.metadata as {
    failed?: boolean;
    aborted?: boolean;
  } | null;
  if (metadata?.failed || metadata?.aborted) return "";
  return textOf(part.array().safeParse(message.parts).data ?? []);
};

/** サイドチャット記録や失敗・中断を除き、Codex のターン ID を補完できる回答があるか。 */
export const hasRecoverableCodexAnchor = (
  messages: readonly MessageRow[],
): boolean =>
  messages.some(
    (row) =>
      row.role === "assistant" &&
      row.sdkUuid === null &&
      assistantText(row) !== "",
  );

/** 質問と回答の両方が一致し、monet と Codex の双方で候補が一つの場合だけ使う。 */
export const legacyCodexAnchors = (
  messages: readonly MessageRow[],
  history: readonly KnownTurn[],
  threadId: string,
): Map<string, CodexTurnAnchor> => {
  const key = (question: string, answer: string) =>
    JSON.stringify([question, answer]);
  const byContents = new Map<string, string | null>();
  for (const turn of history) {
    const pair = key(turn.question, turn.answer);
    byContents.set(pair, byContents.has(pair) ? null : turn.id);
  }
  const answers = new Map<string, MessageRow | null>();
  let question = "";
  for (const row of messages) {
    if (row.role === "user") {
      const parts = part.array().safeParse(row.parts).data ?? [];
      question = parts.every((value) => value.type === "text")
        ? textOf(parts)
        : "";
      continue;
    }
    if (question === "") continue;
    const answer = assistantText(row);
    if (answer === "") continue;
    const pair = key(question, answer);
    answers.set(pair, answers.has(pair) ? null : row);
  }
  const anchors = new Map<string, CodexTurnAnchor>();
  for (const [pair, row] of answers) {
    const turnId = byContents.get(pair);
    if (row?.sdkUuid === null && typeof turnId === "string") {
      anchors.set(row.id, { threadId, turnId });
    }
  }
  return anchors;
};
