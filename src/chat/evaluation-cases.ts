import { createHash } from "node:crypto";
import { z } from "zod";
import type { ChatRow, MessageRow } from "../db/schema.ts";
import { restoreWikiReference } from "../wiki/reference-snapshot.ts";
import { chatAtMessage } from "./agent-switch.ts";
import type { ChatMessageMetadata } from "./chat-service.ts";
import type { ToolMatchMode } from "./evaluation-input.ts";
import {
  createEvaluationRedactor,
  type EvaluationJson,
  type EvaluationReplacement,
} from "./evaluation-redaction.ts";
import type { EvaluationToolDefinition } from "./evaluation-tool-definitions.ts";
import { questionTextOf } from "./quote.ts";

const toolPart = z.object({
  type: z.literal("dynamic-tool"),
  toolName: z.string(),
  input: z.json().optional(),
  output: z.json().optional(),
  errorText: z.string().optional(),
});

export type EvaluationTool = Omit<z.infer<typeof toolPart>, "type"> & {
  match?: ToolMatchMode;
  matchFields?: string[];
};
type EvaluationMessage = {
  role: "user" | "assistant";
  text: string;
  tools: EvaluationTool[];
};

export type EvaluationSnapshot = {
  requiredTools?: import("./evaluation-input.ts").ToolRequirement[];
  manual?: boolean;
  source?: { chatId: string; answerId: string };
  history: EvaluationMessage[];
  question: EvaluationMessage;
  originalAnswer: EvaluationMessage[];
  context: {
    environment: string;
    agent: ChatRow["agent"];
    model: string;
    task: string;
    references: string[];
    referenceExcerpts?: string[];
    tools: string[];
    toolDefinitions?: EvaluationToolDefinition[];
    cwd: string;
    gitCommit: string | null;
    capturedAtGeneration?: true;
  };
};

export type EvaluationContent = {
  name: string;
  expected: string;
  snapshot: EvaluationSnapshot;
};

export const evaluationReferencesOf = ({
  references,
  referenceExcerpts,
}: EvaluationSnapshot["context"]) =>
  references.map((title, index) => ({
    title,
    excerpt: referenceExcerpts?.[index] ?? null,
  }));

const quotedText = z.object({
  type: z.literal("data-quote"),
  data: z.object({ text: z.string() }),
});

const evaluationMessageOf = (message: MessageRow): EvaluationMessage => ({
  role: message.role,
  text: [
    ...message.parts.flatMap((part) => {
      const quote = quotedText.safeParse(part);
      return quote.success ? [`引用:\n${quote.data.data.text}`] : [];
    }),
    questionTextOf(message.parts),
  ]
    .filter(Boolean)
    .join("\n\n"),
  tools: message.parts.flatMap((part) => {
    const parsed = toolPart.safeParse(part);
    if (!parsed.success) return [];
    const { type: _, ...tool } = parsed.data;
    return [tool];
  }),
});

export const evaluationSnapshotOf = ({
  chat,
  messages,
  answerId,
  environment,
  referenceVersionsOf,
  toolDefinitions,
}: {
  chat: ChatRow;
  messages: readonly MessageRow[];
  answerId: string;
  environment: string;
  referenceVersionsOf?: Parameters<typeof restoreWikiReference>[2];
  toolDefinitions?: readonly EvaluationToolDefinition[];
}): EvaluationSnapshot | undefined => {
  const end = messages.findIndex(
    ({ id, role }) => id === answerId && role === "assistant",
  );
  const answer = messages[end];
  if (answer === undefined) return undefined;
  const start = messages.findLastIndex(
    (message, index) => index < end && message.role === "user",
  );
  const question = messages[start];
  if (question === undefined) return undefined;

  const history = messages.slice(0, start).map(evaluationMessageOf);
  const originalAnswer = messages
    .slice(start + 1, end + 1)
    .map(evaluationMessageOf);
  const metadata = answer.metadata as ChatMessageMetadata | undefined;
  const conditions = metadata?.evaluationContext;
  const reference = metadata?.wiki?.reference;
  const referenceExcerpts =
    reference === undefined || referenceVersionsOf === undefined
      ? undefined
      : restoreWikiReference(
          reference,
          questionTextOf(question.parts, "\n\n"),
          referenceVersionsOf,
        );
  const { chat: originalChat } = chatAtMessage(chat, messages, answer.seq);
  const tools = new Set([
    ...(metadata?.claudeCode?.availableTools ?? []),
    ...[...history, ...originalAnswer].flatMap(({ tools }) =>
      tools.map(({ toolName }) => toolName),
    ),
  ]);
  const definitions = toolDefinitions?.filter(({ name }) => tools.has(name));

  return {
    source: { chatId: chat.id, answerId },
    history,
    question: evaluationMessageOf(question),
    originalAnswer,
    context: {
      environment,
      agent: metadata?.agent ?? originalChat.agent,
      model: metadata?.model ?? originalChat.model,
      task: conditions?.task ?? "",
      references: metadata?.wiki?.pages.map(({ title }) => title) ?? [],
      ...(referenceExcerpts === undefined ? {} : { referenceExcerpts }),
      tools: [...tools],
      ...(definitions?.length ? { toolDefinitions: definitions } : {}),
      cwd: chat.cwd,
      gitCommit: conditions?.gitCommit ?? null,
      ...(conditions === undefined ? {} : { capturedAtGeneration: true }),
    },
  };
};

export const evaluationFingerprint = (
  content: EvaluationContent,
  revision?: Date,
) =>
  createHash("sha256")
    .update(JSON.stringify({ content, revision }))
    .digest("hex");

export const redactEvaluationCase = (
  content: EvaluationContent,
  replacements: readonly EvaluationReplacement[],
): EvaluationContent => {
  const redact = createEvaluationRedactor(replacements);
  const text = (value: string) => redact(value) as string;
  const message = (value: EvaluationMessage): EvaluationMessage => ({
    role: value.role,
    text: text(value.text),
    tools: value.tools.map(
      ({ toolName, input, output, errorText, match, matchFields }) => ({
        toolName: text(toolName),
        ...(input === undefined ? {} : { input: redact(input) }),
        ...(output === undefined ? {} : { output: redact(output) }),
        ...(errorText === undefined ? {} : { errorText: text(errorText) }),
        ...(match === undefined ? {} : { match }),
        ...(matchFields?.length ? { matchFields: matchFields.map(text) } : {}),
      }),
    ),
  });
  const { context } = content.snapshot;
  const redactDefinition = ({
    name,
    description,
    inputSchema,
  }: EvaluationToolDefinition): EvaluationToolDefinition => ({
    name: text(name),
    ...(description === undefined ? {} : { description: text(description) }),
    ...(inputSchema === undefined
      ? {}
      : {
          inputSchema: redact(inputSchema) as Record<string, EvaluationJson>,
        }),
  });
  return {
    name: text(content.name),
    expected: text(content.expected),
    snapshot: {
      ...(content.snapshot.requiredTools?.length
        ? {
            requiredTools: content.snapshot.requiredTools.map(
              ({ name, input, match, matchFields }) => ({
                name: text(name),
                ...(input === undefined ? {} : { input: redact(input) }),
                ...(match === undefined ? {} : { match }),
                ...(matchFields?.length
                  ? { matchFields: matchFields.map(text) }
                  : {}),
              }),
            ),
          }
        : {}),
      ...(content.snapshot.manual ? { manual: true } : {}),
      ...(content.snapshot.source ? { source: content.snapshot.source } : {}),
      history: content.snapshot.history.map(message),
      question: message(content.snapshot.question),
      originalAnswer: content.snapshot.originalAnswer.map(message),
      context: {
        environment: text(context.environment),
        agent: context.agent,
        model: text(context.model),
        task: text(context.task),
        references: context.references.map(text),
        ...(context.referenceExcerpts === undefined
          ? {}
          : { referenceExcerpts: context.referenceExcerpts.map(text) }),
        tools: context.tools.map(text),
        ...(context.toolDefinitions?.length
          ? { toolDefinitions: context.toolDefinitions.map(redactDefinition) }
          : {}),
        cwd: text(context.cwd),
        gitCommit: context.gitCommit,
        ...(context.capturedAtGeneration ? { capturedAtGeneration: true } : {}),
      },
    },
  };
};
