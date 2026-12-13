import { useState } from "react";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

export type GeminiContext = {
  history: string;
  summarize: () => Promise<string>;
};

export const GeminiDialog = ({
  context,
  question,
  onClose,
  onCopy,
}: {
  context: GeminiContext;
  question: string;
  onClose: () => void;
  onCopy: (text: string) => void;
}) => {
  const [short, setShort] = useState(false);
  const [summary, setSummary] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const summarize = async () => {
    setShort(true);
    if (summary !== undefined || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      setSummary(await context.summarize());
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  const history = short ? summary : context.history;
  const content =
    history === undefined
      ? ""
      : `# これまでの会話（${short ? "要約" : "全文"}）\n\n${history}\n\n# 今回の質問\n\n${question}`;
  const length = Array.from(content).length;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Gemini に渡す内容"
      help="HEAD までの質問と回答の本文を使います。画像・引用・ツールの実行結果は含めません。要約には分岐のマージと同じ AI を使います。"
      className="max-w-2xl"
    >
      <div className="flex gap-4 text-sm">
        <label>
          <input
            type="radio"
            checked={!short}
            onChange={() => setShort(false)}
          />{" "}
          全文
        </label>
        <label>
          <input type="radio" checked={short} onChange={summarize} /> 要約
        </label>
      </div>
      {short && loading && <p role="status">会話を要約しています…</p>}
      {short && failed && (
        <div role="alert">
          要約できませんでした。
          <Button variant="outline" onClick={summarize}>
            もう一度要約
          </Button>
        </div>
      )}
      {history !== undefined && (
        <>
          <p className="text-muted-foreground text-sm">
            コピーする内容（{length.toLocaleString("ja-JP")} 文字）
          </p>
          {!short && length > 10000 && (
            <p className="text-sm">会話が長いため、要約をおすすめします。</p>
          )}
          <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-sans text-sm">
            {content}
          </pre>
        </>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          キャンセル
        </Button>
        <Button
          disabled={history === undefined}
          onClick={() => onCopy(content)}
        >
          コピーして Gemini を開く
        </Button>
      </DialogFooter>
    </Dialog>
  );
};
