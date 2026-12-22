import { type FormEvent, useState } from "react";
import type { EnvironmentDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

export const TeleportDialog = ({
  api,
  environments,
  open,
  onClose,
  onImported,
}: {
  api: ApiClient;
  environments: EnvironmentDto[];
  open: boolean;
  onClose: () => void;
  onImported: (chatId: string) => void;
}) => {
  const [environmentId, setEnvironmentId] = useState("");
  const [session, setSession] = useState("");
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.chats.teleport({
        environmentId,
        session,
        question,
      });
      onImported(result.chatId);
      onClose();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "取り込みを開始できませんでした。",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title="Claudeのクラウドセッションを取り込む"
      description="元の作業ツリーから独立した専用のGit checkoutを作成し、その場所で最初の質問を送ります。クラウド側で圧縮された古い履歴は取り込めないことがあります。"
    >
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <label className="flex flex-col gap-1 text-sm">
          取り込み先の環境
          <select
            aria-label="取り込み先の環境"
            className="rounded-md border bg-background p-2"
            required
            disabled={busy}
            value={environmentId}
            onChange={(e) => setEnvironmentId(e.target.value)}
          >
            <option value="">環境を選択</option>
            {environments.map((environment) => (
              <option
                key={environment.id}
                value={environment.id}
                disabled={!environment.directories.length}
              >
                {environment.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          クラウドセッションのURLまたはID
          <input
            aria-label="クラウドセッションのURLまたはID"
            className="rounded-md border bg-background p-2"
            required
            disabled={busy}
            value={session}
            onChange={(e) => setSession(e.target.value)}
            placeholder="https://claude.ai/code/session_…"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          最初の質問
          <textarea
            aria-label="最初の質問"
            className="min-h-24 rounded-md border bg-background p-2"
            required
            disabled={busy}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
        </label>
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            キャンセル
          </Button>
          <Button
            type="submit"
            disabled={
              busy || !environmentId || !session.trim() || !question.trim()
            }
          >
            {busy ? "準備中…" : "取り込んで質問する"}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
};
