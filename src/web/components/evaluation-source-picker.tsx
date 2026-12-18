import { useEffect, useState } from "react";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";

type Api = ApiClient["evaluationCases"];
export function EvaluationSourcePicker({
  api,
  environmentId,
  choose,
  close,
}: {
  api: Api;
  environmentId: string | null;
  choose: (source: Parameters<Api["preview"]>[0]["source"]) => void;
  close: () => void;
}) {
  const [chats, setChats] =
    useState<Awaited<ReturnType<Api["conversations"]>>>();
  const [chatId, setChatId] = useState("");
  const [answers, setAnswers] = useState<Awaited<ReturnType<Api["answers"]>>>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    if (chatId)
      api.answers({ chatId, environmentId }).then(
        (rows) => {
          if (active) setAnswers(rows);
        },
        () => {
          if (active) setError("回答を読み込めませんでした。");
        },
      );
    else
      api.conversations({ environmentId }).then(
        (rows) => {
          if (active) setChats(rows);
        },
        () => {
          if (active) setError("会話を読み込めませんでした。");
        },
      );
    return () => {
      active = false;
    };
  }, [api, chatId, environmentId]);
  return (
    <Dialog
      open
      title="評価ケースを作成"
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <Button
        onClick={() => choose({ kind: "text", environmentId, question: "" })}
      >
        質問を手入力
      </Button>
      <label className="grid gap-2 text-sm">
        同じ環境の会話から選ぶ
        <select
          className="border rounded-md p-2 bg-background min-w-0"
          value={chatId}
          onChange={(e) => {
            setAnswers(undefined);
            setError("");
            setChatId(e.target.value);
          }}
        >
          <option value="">会話を選択</option>
          {chats?.map((row) => (
            <option value={row.id} key={row.id}>
              {row.title || "新しいスレッド"}（{row.id.slice(0, 8)}）
            </option>
          ))}
        </select>
      </label>
      {answers?.map((row, i) => (
        <button
          key={row.id}
          type="button"
          className="text-left text-sm p-3 border rounded-md break-words hover:bg-accent"
          onClick={() =>
            choose({ kind: "answer", environmentId, chatId, answerId: row.id })
          }
        >
          {i + 1}. {row.question}
          <span className="block text-muted-foreground">{row.answer}</span>
        </button>
      ))}
      {answers?.length === 0 && <p>この会話に回答はありません。</p>}
      {error && <p role="alert">{error}</p>}
      <Button variant="outline" onClick={close}>
        キャンセル
      </Button>
    </Dialog>
  );
}
