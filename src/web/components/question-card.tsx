import { MessageCircleQuestion } from "lucide-react";
import { useId, useState } from "react";
import type { ApprovalData } from "../../chat/approval-broker.ts";
import { Button } from "./ui/button.tsx";

/** AskUserQuestion の質問（Agent SDK の入力の questions の 1 つ）。 */
export type Question = {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
};

/** 「その他」の選択肢の値（選択肢のラベルと重ならない）。 */
const OTHER = "\u0000other";

/** 入力の questions を読める形で取り出す（形が違う項目は飛ばす）。 */
export const questionsOf = (input: Record<string, unknown>): Question[] =>
  Array.isArray(input.questions)
    ? input.questions.flatMap((item): Question[] => {
        if (typeof item !== "object" || item === null) return [];
        const value = item as Record<string, unknown>;
        if (typeof value.question !== "string") return [];
        const options = Array.isArray(value.options)
          ? value.options.flatMap((option) =>
              typeof option === "object" &&
              option !== null &&
              typeof (option as { label?: unknown }).label === "string"
                ? [
                    {
                      label: (option as { label: string }).label,
                      description:
                        typeof (option as { description?: unknown })
                          .description === "string"
                          ? (option as { description: string }).description
                          : "",
                    },
                  ]
                : [],
            )
          : [];
        return [
          {
            question: value.question,
            header: typeof value.header === "string" ? value.header : "",
            options,
            multiSelect: value.multiSelect === true,
          },
        ];
      })
    : [];

/**
 * 選んだ選択肢と「その他」の文から、質問の答えを作る（#422）。複数選択はカンマでつなぎ、
 * 「その他」は書いた文をそのまま入れる。何も選んでいなければ undefined。
 */
export const answerOf = (
  selected: readonly string[],
  other: string,
): string | undefined => {
  const parts = selected.flatMap((value) =>
    value === OTHER ? (other.trim() === "" ? [] : [other.trim()]) : [value],
  );
  return parts.length === 0 ? undefined : parts.join(", ");
};

/**
 * Claude の選択肢つきの質問（AskUserQuestion。#422）。承認ではなく、質問と選択肢を出して答えを返す。
 * 選択肢のほかに「その他」で自由に書ける。答えずに閉じると、未回答として Claude に返す。
 * 答えたあとは、選んだ答えを出す。
 */
export const QuestionCard = ({
  approval,
  onAnswer,
  onDismiss,
}: {
  approval: ApprovalData;
  onAnswer: (answers: Record<string, string>) => Promise<void>;
  onDismiss: () => Promise<void>;
}) => {
  const questions = questionsOf(approval.input);
  if (approval.status !== "pending") {
    const answers = approval.answers ?? {};
    return (
      <section
        aria-label="Claude からの質問"
        className="flex flex-col gap-1 text-muted-foreground text-xs"
      >
        {questions.map((question) => (
          <p key={question.question} className="flex flex-wrap gap-1">
            <MessageCircleQuestion className="size-4 shrink-0 text-sky-600" />
            <span>{question.question}</span>
            <span className="font-medium text-foreground">
              {answers[question.question] === undefined
                ? approval.unanswered === "replied_in_chat"
                  ? "→ 答えずにチャットで返信しました"
                  : "→ 答えませんでした"
                : `→ ${answers[question.question]}`}
            </span>
          </p>
        ))}
      </section>
    );
  }

  return (
    <QuestionForm
      questions={questions}
      onAnswer={onAnswer}
      onDismiss={onDismiss}
      dismissLabel="答えずに閉じる"
      dismissTitle="答えずに閉じます（Claude には未回答として伝わります）"
    />
  );
};

/** 質問カードと、回答本文から取り出した確認事項の入力欄で共有する。 */
export const QuestionForm = ({
  questions,
  onAnswer,
  onDismiss,
  dismissLabel,
  dismissTitle,
  clarification = false,
}: {
  questions: Question[];
  onAnswer: (answers: Record<string, string>) => Promise<void>;
  onDismiss: () => Promise<void>;
  dismissLabel: string;
  dismissTitle?: string;
  clarification?: boolean;
}) => {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [others, setOthers] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const id = useId();

  const answers = Object.fromEntries(
    questions.flatMap((question) => {
      const answer = answerOf(
        clarification && question.options.length === 0
          ? [OTHER]
          : (selected[question.question] ?? []),
        others[question.question] ?? "",
      );
      return answer === undefined ? [] : [[question.question, answer]];
    }),
  );
  const complete =
    questions.length > 0 &&
    questions.every((question) => answers[question.question] !== undefined);

  const send = async (action: () => Promise<void>) => {
    setSending(true);
    setError(undefined);
    try {
      await action();
    } catch (failure) {
      setError(
        clarification && failure instanceof Error
          ? failure.message
          : "回答を送れませんでした。もう一度お試しください。",
      );
      setSending(false);
    }
  };

  const toggle = (question: Question, value: string, checked: boolean) =>
    setSelected((current) => {
      const now = current[question.question] ?? [];
      return {
        ...current,
        [question.question]: question.multiSelect
          ? checked
            ? [...now, value]
            : now.filter((item) => item !== value)
          : [value],
      };
    });

  return (
    <section
      className={
        clarification
          ? "flex flex-col gap-4 text-sm"
          : "flex flex-col gap-3 rounded-lg border border-sky-500/50 bg-sky-500/5 p-3 text-sm"
      }
      aria-label={clarification ? "回答フォーム" : "Claude からの質問"}
    >
      {questions.map((question, index) => {
        const name = `${id}-${index}`;
        const chosen = selected[question.question] ?? [];
        return (
          <fieldset key={question.question} className="flex flex-col gap-2">
            <legend className="flex flex-wrap items-center gap-2 font-medium">
              <MessageCircleQuestion className="size-5 shrink-0 text-sky-600" />
              {question.header !== "" && (
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-800 text-xs dark:text-sky-300">
                  {question.header}
                </span>
              )}
              {question.question}
            </legend>
            {clarification && question.options.length === 0 ? (
              <textarea
                className="rounded-md border bg-background px-2 py-1.5 text-sm"
                aria-label={`「${question.question}」の答え`}
                placeholder="答えを書く"
                value={others[question.question] ?? ""}
                disabled={sending}
                onChange={(event) => {
                  const value = event.target.value;
                  setOthers((current) => ({
                    ...current,
                    [question.question]: value,
                  }));
                }}
              />
            ) : (
              [...question.options, { label: OTHER, description: "" }].map(
                (option) => (
                  <label
                    key={option.label}
                    className="flex items-start gap-2 rounded-md px-2 py-1 hover:bg-accent"
                  >
                    <input
                      type={question.multiSelect ? "checkbox" : "radio"}
                      name={name}
                      className="mt-1"
                      checked={chosen.includes(option.label)}
                      disabled={sending}
                      onChange={(event) =>
                        toggle(question, option.label, event.target.checked)
                      }
                    />
                    {option.label === OTHER ? (
                      <span className="flex flex-1 flex-col gap-1">
                        その他
                        {chosen.includes(OTHER) && (
                          <input
                            className="rounded-md border bg-background px-2 py-1 text-sm"
                            aria-label={`「${question.question}」の答え（その他）`}
                            placeholder="答えを書く"
                            value={others[question.question] ?? ""}
                            disabled={sending}
                            onChange={(event) =>
                              setOthers((current) => ({
                                ...current,
                                [question.question]: event.target.value,
                              }))
                            }
                          />
                        )}
                      </span>
                    ) : (
                      <span className="flex flex-col">
                        {option.label}
                        {option.description !== "" && (
                          <span className="text-muted-foreground text-xs">
                            {option.description}
                          </span>
                        )}
                      </span>
                    )}
                  </label>
                ),
              )
            )}
          </fieldset>
        );
      })}
      {error !== undefined && (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={sending}
          title={dismissTitle}
          onClick={() => void send(onDismiss)}
        >
          {dismissLabel}
        </Button>
        <Button
          size="sm"
          disabled={sending || !complete}
          onClick={() => void send(() => onAnswer(answers))}
        >
          {clarification ? "回答を送信" : "回答する"}
        </Button>
      </div>
    </section>
  );
};
