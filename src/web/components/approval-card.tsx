import { FolderOpen, ShieldAlert, ShieldCheck, ShieldX } from "lucide-react";
import { useState } from "react";
import type { ApprovalData } from "../../chat/approval-broker.ts";
import { ELICITATION_TOOL, elicitationForm } from "../../chat/elicitation.ts";
import { TASK_TOOL_NAMES, taskToolLabel } from "../../task/tool-names.ts";
import { wikiToolLabel } from "../../wiki/tool-names.ts";
import { summarizeToolInput, toolLabel } from "../lib/tool-display.ts";
import { cn } from "../lib/utils.ts";
import { InputView } from "./tool-card.tsx";
import { Button } from "./ui/button.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

/**
 * ツール実行の承認要求（data-approval パーツ）。
 * pending の間は許可・拒否のボタンを出し、答えると allowed / denied の表示に変わる。
 */
export const ApprovalCard = ({
  approval,
  onRespond,
  onForm,
}: {
  onForm?: (
    answers: Record<string, string>,
    /** Computer Use のアプリを、この会話の間は確認なしで許可するか。 */
    grantApp?: boolean,
  ) => Promise<void>;
  approval: ApprovalData;
  onRespond: (
    behavior: "allow" | "deny",
    message: string | undefined,
    /** 許可するときに、フォルダを会話に足すか（#513）。 */
    grantDirectories?: boolean,
  ) => Promise<void>;
}) => {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const parsed =
    approval.toolName === ELICITATION_TOOL
      ? elicitationForm.safeParse(approval.input)
      : undefined;
  const form = parsed?.success ? parsed.data : undefined;
  const [reason, setReason] = useState("");
  const [denying, setDenying] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();

  const respond = async (
    behavior: "allow" | "deny",
    grantDirectories = false,
    grantApp = false,
  ) => {
    setSending(true);
    setError(undefined);
    try {
      if (form && onForm && behavior === "allow") {
        await onForm(answers, grantApp);
        return;
      }
      await onRespond(
        behavior,
        behavior === "deny" && reason.trim() !== "" ? reason.trim() : undefined,
        grantDirectories,
      );
    } catch {
      setError("回答を送れませんでした。もう一度お試しください。");
      setSending(false);
    }
  };

  const summary = summarizeToolInput(approval.toolName, approval.input);
  const deletingRoutine = approval.toolName === TASK_TOOL_NAMES.deleteRoutine;
  const isDestructiveDelete =
    deletingRoutine || approval.toolName === TASK_TOOL_NAMES.deleteTask;
  const grantable = approval.grantableDirectories ?? [];

  if (approval.status !== "pending") {
    const allowed = approval.status === "allowed";
    if (form) {
      const choices = form.fields
        .map(
          (field) =>
            field.options[Number(approval.answers?.[field.key])]?.label,
        )
        .filter(Boolean);
      return (
        <p className="text-muted-foreground text-xs">
          {form.app !== undefined
            ? `Computer Use の ${form.app.name} へのアクセス`
            : form.message}{" "}
          —{" "}
          {!allowed
            ? "拒否しました"
            : approval.grantedApp !== undefined
              ? `この会話では許可しました（${approval.grantedApp.id}）`
              : form.app !== undefined
                ? "今回のみ許可しました"
                : choices.join("、") || "許可しました"}
        </p>
      );
    }
    return (
      <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
        {allowed ? (
          <ShieldCheck className="size-4 text-emerald-600" />
        ) : (
          <ShieldX className="size-4 text-amber-600" />
        )}
        {toolLabel(approval.toolName)} の実行を
        {allowed ? "許可しました" : "拒否しました"}
        {!allowed &&
          approval.message !== undefined &&
          `（${approval.message}）`}
        {allowed &&
          approval.grantedDirectories !== undefined &&
          approval.grantedDirectories.length > 0 &&
          // 足したフォルダは、この会話の間は承認なしで読める（#513）
          `（${approval.grantedDirectories.join("、")} へのアクセスも、この会話の間は許可）`}
      </p>
    );
  }

  return (
    <section
      className={cn(
        "flex flex-col gap-3 rounded-lg border p-3 text-sm",
        isDestructiveDelete
          ? "border-destructive/50 bg-destructive/5"
          : "border-amber-500/50 bg-amber-500/5",
      )}
      aria-label="ツール実行の承認"
      data-reply-id={approval.approvalId}
    >
      <header className="flex items-center gap-2">
        <ShieldAlert
          className={cn(
            "size-5 shrink-0",
            isDestructiveDelete ? "text-destructive" : "text-amber-600",
          )}
        />
        <div className="min-w-0">
          <p className="font-medium">
            {form?.app !== undefined
              ? `Computer Use に ${form.app.name} へのアクセスを許可しますか？`
              : `${
                  wikiToolLabel(approval.toolName) ??
                  taskToolLabel(approval.toolName) ??
                  approval.displayName ??
                  approval.toolName
                } を実行してもよいですか？`}
          </p>
          {form?.app !== undefined ? null : form ? (
            <p className="whitespace-pre-wrap break-words">{form.message}</p>
          ) : deletingRoutine ? (
            <p className="text-destructive text-xs">
              ルーティンと実行履歴を削除します。スレッドは残ります。この操作は取り消せません。
            </p>
          ) : isDestructiveDelete ? (
            <p className="text-destructive text-xs">
              この会話が属するタスクを削除します。この操作は取り消せません（所属している会話は残ります。ルーティンが作ったものはそのルーティンに戻り、ほかは未所属になります）。
            </p>
          ) : (
            (approval.description ?? summary) !== "" && (
              <p className="truncate text-muted-foreground text-xs">
                {approval.description ?? summary}
              </p>
            )
          )}
          {approval.detail !== undefined && (
            // 入力だけでは分からない説明（#494。スレッドの移動先のタスク名と環境名）
            <p className="whitespace-pre-line break-words font-medium text-sm">
              {approval.detail}
            </p>
          )}
        </div>
      </header>
      {form?.app !== undefined ? (
        <div className="flex flex-col gap-1 rounded-md border bg-background/60 p-2">
          <div className="flex items-center gap-1.5">
            <p className="min-w-0 break-words font-medium">{form.app.name}</p>
            <HelpTooltip label="アプリへのアクセスの許可">
              「この会話では許可」を選ぶと、この会話の間は、このアプリの画面の読み取り・クリック・入力の前の確認を省きます。別のアプリや、別の会話（分岐した会話も）では、もう一度確認します。許可は入力欄の下の「許可中のアプリ」から取り消せます。
            </HelpTooltip>
          </div>
          <p className="break-all font-mono text-muted-foreground text-xs">
            {form.app.id}
          </p>
          {form.app.warning !== undefined && (
            <p className="break-words text-xs">{form.app.warning}</p>
          )}
          {form.app.risk === "high" && (
            <p className="text-destructive text-xs">
              Codex が、アクセスの危険度が高いアプリとして知らせています。
            </p>
          )}
        </div>
      ) : form ? (
        form.fields.map((field) => (
          <label key={field.key} className="flex flex-col gap-1">
            {field.label}
            <select
              className="rounded border bg-background p-2"
              disabled={sending}
              value={answers[field.key] ?? ""}
              onChange={(event) =>
                setAnswers({ ...answers, [field.key]: event.target.value })
              }
            >
              <option value="" disabled>
                選択してください
              </option>
              {field.options.map((option, index) => (
                <option key={String(option.value)} value={index}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ))
      ) : (
        <InputView toolName={approval.toolName} input={approval.input} />
      )}
      {grantable.length > 0 && !denying && (
        <div className="flex flex-col gap-1 rounded-md border bg-background/60 p-2 text-xs">
          <p className="text-muted-foreground">
            会話のディレクトリの外です。「このフォルダへのアクセスを許可」を押すと、この会話の間は次のフォルダを承認なしで読めます。
          </p>
          <ul aria-label="アクセスを許可するフォルダ" className="flex flex-col">
            {grantable.map((directory) => (
              <li
                key={directory}
                className="flex items-center gap-1 break-all font-mono"
              >
                <FolderOpen
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                {directory}
              </li>
            ))}
          </ul>
        </div>
      )}
      {denying && (
        <input
          className="rounded-md border bg-background px-2 py-1.5 text-sm"
          placeholder="拒否する理由（任意。会話に使っている AI に伝わります）"
          aria-label="拒否する理由"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      )}
      {error !== undefined && (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {denying ? (
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={sending}
              onClick={() => setDenying(false)}
            >
              戻る
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={sending}
              onClick={() => void respond("deny")}
            >
              拒否する
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={sending}
              onClick={() => setDenying(true)}
            >
              拒否
            </Button>
            <Button
              variant={
                isDestructiveDelete
                  ? "destructive"
                  : grantable.length > 0
                    ? "outline"
                    : "default"
              }
              size="sm"
              disabled={
                sending ||
                (form !== undefined &&
                  (!onForm ||
                    form.fields.some(
                      (field) => !Object.hasOwn(answers, field.key),
                    )))
              }
              title={
                grantable.length > 0
                  ? "今回の実行だけを許可します（フォルダは足しません）"
                  : undefined
              }
              onClick={() => void respond("allow")}
            >
              {form?.app !== undefined
                ? "今回のみ許可"
                : form?.fields.length
                  ? "選択した内容を送信"
                  : isDestructiveDelete
                    ? "削除を許可"
                    : "許可"}
            </Button>
            {form?.app !== undefined && (
              <Button
                variant="outline"
                size="sm"
                disabled={sending || !onForm}
                onClick={() => void respond("allow", false, true)}
              >
                この会話では許可
              </Button>
            )}
            {grantable.length > 0 && (
              <Button
                size="sm"
                disabled={sending}
                onClick={() => void respond("allow", true)}
              >
                このフォルダへのアクセスを許可
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  );
};
