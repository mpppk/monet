import { useRef, useState } from "react";
import { numberedReplies } from "../lib/numbered-replies.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { QuestionForm } from "./question-card.tsx";
import { Button } from "./ui/button.tsx";

type Row = Awaited<ReturnType<ApiClient["replies"]["list"]>>[number];
type Entry = {
  row: Row;
  answers: string[];
  status: "確認中" | "送信中" | "回答済み" | "失敗";
  error?: string;
};
export function ReplyBatch({
  api,
  id,
  rows,
  refresh,
}: {
  api: ApiClient;
  id: string;
  rows: Row[];
  refresh: () => void;
}) {
  const [text, setText] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<number>();
  const locked = useRef(false);
  const options = rows.filter((row) => row.questions.length);
  const busy = entries.some((e) => e.status === "送信中");
  const prepare = () => {
    const parsed = numberedReplies(text);
    const next: Entry[] = [];
    if (parsed)
      for (const [number, answer] of parsed) {
        const row = options.find((r) => r.number === number);
        if (row?.questions.length !== 1) {
          setError(
            `#${number} の宛先を確認してください。複数の質問は個別に回答してください。`,
          );
          return;
        }
        next.push({ row, answers: [answer], status: "確認中" });
      }
    if (!next.length) {
      setError(
        "番号と回答を「1は段階移行、3は見送り」の形式で入力してください。",
      );
      return;
    }
    setError("");
    setEntries(next);
  };
  const send = async (items: Entry[]) => {
    if (locked.current) return;
    locked.current = true;
    const update = (item: Entry, status: Entry["status"], message?: string) =>
      setEntries((current) =>
        current.map((e) =>
          e.row.number === item.row.number
            ? {
                row: item.row,
                answers: item.answers,
                status,
                ...(message ? { error: message } : {}),
              }
            : e,
        ),
      );
    try {
      await Promise.all(
        items.map(async (item) => {
          update(item, "送信中");
          const { chatId, number, messageId, approvalId } = item.row;
          try {
            const failure = await api.replies.answer({
              id,
              chatId,
              number,
              messageId,
              approvalId,
              answers: item.answers,
            });
            if (failure) update(item, "失敗", failure);
            else update(item, "回答済み");
          } catch {
            update(
              item,
              "失敗",
              "送信結果を確認できません。担当の会話を確認してください。",
            );
          }
        }),
      );
    } finally {
      locked.current = false;
      refresh();
    }
  };
  const selected = options.find((r) => r.number === editing);
  if (!entries.length && !options.length) return null;
  if (entries.length)
    return (
      <div className="space-y-2 border-t pt-2">
        {entries.map((item) => (
          <div
            key={item.row.number}
            className="rounded border bg-background p-2"
          >
            <p className="font-medium">
              #{item.row.number} {item.row.title} ・ {item.status}
            </p>
            {item.row.questions.map((q, i) => (
              <p key={q.question}>
                {q.question} → {item.answers[i]}
              </p>
            ))}
            {item.error && <p role="alert">{item.error}</p>}
          </div>
        ))}
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              if (entries.some((e) => e.status !== "確認中")) setText("");
              setEntries([]);
            }}
          >
            {entries.some((e) => e.status === "確認中") ? "戻る" : "閉じる"}
          </Button>
          {entries.some((e) => e.status !== "回答済み") && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void send(entries.filter((e) => e.status !== "回答済み"))
              }
            >
              {entries.some((e) => e.status === "失敗")
                ? "失敗分だけ再試行"
                : "回答を送信"}
            </Button>
          )}
        </div>
      </div>
    );
  return (
    <div className="space-y-2 border-t pt-2">
      {selected ? (
        <QuestionForm
          key={selected.number}
          questions={selected.questions}
          clarification
          dismissLabel="戻る"
          submitLabel="回答を確認"
          onDismiss={async () => setEditing(undefined)}
          onAnswer={async (answers) => {
            setEntries([
              {
                row: selected,
                answers: selected.questions.map(
                  (q) => answers[q.question] ?? "",
                ),
                status: "確認中",
              },
            ]);
            setEditing(undefined);
          }}
        />
      ) : (
        <>
          <div className="flex flex-wrap gap-1">
            {options.map((r) => (
              <Button
                key={r.number}
                size="sm"
                variant="outline"
                onClick={() => {
                  setError("");
                  setEditing(r.number);
                }}
              >
                #{r.number} に回答
              </Button>
            ))}
          </div>
          {options.some((r) => r.questions.length === 1) && (
            <div className="flex gap-2">
              <input
                className="min-w-0 flex-1 rounded border bg-background px-2"
                aria-label="番号でまとめて回答"
                placeholder="1は段階移行、3は見送り"
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setError("");
                }}
              />
              <Button size="sm" disabled={!text.trim()} onClick={prepare}>
                回答を確認
              </Button>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}
