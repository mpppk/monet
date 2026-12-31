import type { ApiClient } from "../lib/orpc.ts";

type Row = Awaited<ReturnType<ApiClient["cos"]["list"]>>[number];

/** 書き換えで自動委任を解除した提案に出す、登録し直しの案内。 */
export function AutoReleasedNote({ proposal }: { proposal: Row["proposal"] }) {
  if (!proposal.revision?.autoReleased) return null;
  return (
    <span className="block text-amber-700 dark:text-amber-400">
      書き換えにより自動委任を解除しました。内容を確認して登録し直してください。
      {!proposal.chat_id &&
        !proposal.workspace &&
        proposal.selectedWorktree !== undefined &&
        `worktree は、登録時の選択（${proposal.selectedWorktree ? "使う" : "使わない"}）を初期値にしています。`}
    </span>
  );
}

/** CoS が書き換えた提案の、直前の版との違い（#1230）。 */
export function ProposalChanges({ changes }: { changes: Row["changes"] }) {
  return (
    <div className="space-y-2 break-words">
      <p className="font-medium text-primary">
        CoS が書き換えました（{changes.map((c) => c.label).join("・")}）
      </p>
      <dl className="space-y-2">
        {changes.map(({ label, before, after }) => (
          <div key={label}>
            <dt className="font-medium">{label}</dt>
            <dd className="grid gap-1 sm:grid-cols-2">
              <div className="whitespace-pre-wrap rounded border bg-muted/40 px-2 py-1 text-muted-foreground">
                <span className="block font-medium">変更前</span>
                {before}
              </div>
              <div className="whitespace-pre-wrap rounded border border-primary/40 px-2 py-1">
                <span className="block font-medium">変更後</span>
                {after}
              </div>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
