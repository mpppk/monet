import { GitMerge, Loader2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ChatDto } from "../../router.ts";
import { branchLabel } from "../lib/groups.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

type Draft = {
  summary: string;
  fromMessageId: string;
  untilMessageId: string;
  questionCount: number;
};

type Phase =
  | { kind: "idle" }
  | { kind: "summarizing" }
  | { kind: "preview"; draft: Draft }
  | { kind: "merging"; draft: Draft }
  /** 取り込める内容が無い・要約に失敗した・保存できなかった。 */
  | { kind: "message"; text: string; tone: "info" | "error"; draft?: Draft };

const messageOf = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message !== "" ? error.message : fallback;

/**
 * 分岐をマージする（#481）。取り込み先を選び、取り込み元のやり取りを AI で要約して、プレビューで確かめ・直してから
 * 取り込み先の末尾に足す。取り消したり要約に失敗したりしたときは、取り込み先に何も足さない。
 */
export const MergeBranchDialog = ({
  api,
  source,
  open,
  onOpenChange,
  onMerged,
}: {
  api: ApiClient;
  /** 取り込み元の会話（開いている会話）。 */
  source: ChatDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 取り込んだあと（取り込み先の会話）。 */
  onMerged: (target: ChatDto) => void;
}) => {
  const [targets, setTargets] = useState<ChatDto[]>();
  const [loadError, setLoadError] = useState<string>();
  const [targetId, setTargetId] = useState<string>();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [summary, setSummary] = useState("");
  /** 確定の連打で 2 回送らない（サーバでも同じ範囲は重複させない）。 */
  const merging = useRef(false);
  const selectId = useId();
  const summaryId = useId();

  // 開くたびに、同じスレッドの会話を読み直す。分岐元を初めに選ぶ
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPhase({ kind: "idle" });
    setSummary("");
    setLoadError(undefined);
    api.chats
      .group({ id: source.id })
      .then((chats) => {
        if (cancelled) return;
        const candidates = chats.filter(
          (chat) => chat.id !== source.id && chat.branchArchivedAt === null,
        );
        setTargets(candidates);
        setTargetId(
          (
            candidates.find((chat) => chat.id === source.parentId) ??
            candidates[0]
          )?.id,
        );
      })
      .catch((error) => {
        if (!cancelled) {
          setLoadError(messageOf(error, "取り込み先を読み込めませんでした。"));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, api, source.id, source.parentId]);

  const target = targets?.find((chat) => chat.id === targetId);
  const busy = phase.kind === "summarizing" || phase.kind === "merging";

  const summarize = async () => {
    if (target === undefined) return;
    setPhase({ kind: "summarizing" });
    try {
      const draft = await api.chat.summarizeBranch({
        sourceChatId: source.id,
        targetChatId: target.id,
      });
      setSummary(draft.summary);
      setPhase({ kind: "preview", draft });
    } catch (error) {
      const text = messageOf(error, "分岐のやり取りを要約できませんでした。");
      setPhase({
        kind: "message",
        text,
        tone: text.startsWith("取り込める内容がありません") ? "info" : "error",
      });
    }
  };

  const merge = async (draft: Draft) => {
    if (target === undefined || merging.current) return;
    merging.current = true;
    setPhase({ kind: "merging", draft });
    try {
      await api.chat.mergeBranch({
        sourceChatId: source.id,
        targetChatId: target.id,
        fromMessageId: draft.fromMessageId,
        untilMessageId: draft.untilMessageId,
        summary,
      });
      onOpenChange(false);
      onMerged(target);
    } catch (error) {
      setPhase({
        kind: "message",
        text: messageOf(error, "マージできませんでした。"),
        tone: "error",
        draft,
      });
    } finally {
      merging.current = false;
    }
  };

  const draft =
    phase.kind === "preview" || phase.kind === "merging"
      ? phase.draft
      : phase.kind === "message"
        ? phase.draft
        : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 要約中・保存中は閉じない（閉じても取り込み先には足さないが、結果を見失わないように）
        if (!next && busy) return;
        onOpenChange(next);
      }}
      title="分岐をマージ"
      help={`「${branchLabel(source)}」のやり取りを AI で要約し、取り込み先の会話の末尾に足します。取り込み先と共有している履歴は要約しません。`}
      className="max-w-2xl"
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={selectId} className="font-medium text-sm">
          取り込み先
        </label>
        {loadError !== undefined ? (
          <p role="alert" className="text-destructive text-sm">
            {loadError}
          </p>
        ) : targets === undefined ? (
          <p role="status" className="text-muted-foreground text-sm">
            読み込み中…
          </p>
        ) : targets.length === 0 ? (
          <p role="status" className="text-muted-foreground text-sm">
            このスレッドには、ほかの会話がありません。
          </p>
        ) : (
          <select
            id={selectId}
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={targetId}
            disabled={busy}
            onChange={(event) => {
              setTargetId(event.target.value);
              // 取り込み先を変えたら、要約を作り直す
              setPhase({ kind: "idle" });
              setSummary("");
            }}
          >
            {targets.map((chat) => (
              <option key={chat.id} value={chat.id}>
                {branchLabel(chat)}
                {chat.id === source.parentId ? "（分岐元）" : ""}
              </option>
            ))}
          </select>
        )}
      </div>

      {draft !== undefined && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5">
            <label htmlFor={summaryId} className="font-medium text-sm">
              要約（{draft.questionCount} 件の質問。直してからマージできます）
            </label>
            <HelpTooltip label="マージした要約">
              マージすると「{target === undefined ? "" : branchLabel(target)}
              」の末尾に足し、その会話で次に送るときに Claude
              へ渡します。回答の生成は始めません。
            </HelpTooltip>
          </div>
          <textarea
            id={summaryId}
            className="min-h-56 w-full resize-y rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={summary}
            disabled={phase.kind === "merging"}
            onChange={(event) => setSummary(event.target.value)}
          />
        </div>
      )}

      {phase.kind === "summarizing" && (
        <p
          role="status"
          className="flex items-center gap-2 text-muted-foreground text-sm"
        >
          <Loader2 className="size-4 animate-spin" aria-hidden />
          分岐のやり取りを要約しています…
        </p>
      )}
      {phase.kind === "message" && (
        <p
          role={phase.tone === "error" ? "alert" : "status"}
          className={
            phase.tone === "error"
              ? "text-destructive text-sm"
              : "text-muted-foreground text-sm"
          }
        >
          {phase.text}
        </p>
      )}

      <DialogFooter>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => onOpenChange(false)}
        >
          キャンセル
        </Button>
        {draft === undefined ? (
          <Button
            disabled={target === undefined || busy}
            onClick={() => void summarize()}
          >
            要約を作成
          </Button>
        ) : (
          <>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void summarize()}
            >
              要約を作り直す
            </Button>
            <Button
              disabled={busy || summary.trim() === ""}
              onClick={() => void merge(draft)}
            >
              {phase.kind === "merging" ? (
                <Loader2 className="animate-spin" aria-hidden />
              ) : (
                <GitMerge aria-hidden />
              )}
              マージ
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
};
