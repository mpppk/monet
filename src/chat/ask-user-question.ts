/** Claude が選択肢つきの質問をするツール（#422）。承認ではなく質問として答える。画面と共有する。 */
export const ASK_USER_QUESTION_TOOL = "AskUserQuestion";

/** AskUserQuestion の質問（Agent SDK の入力の questions の 1 つ）。 */
export type Question = {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
};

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
