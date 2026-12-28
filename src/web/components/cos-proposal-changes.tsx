import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";

type Row = Awaited<ReturnType<ApiClient["cos"]["list"]>>[number];
type Withdrawn = Awaited<ReturnType<ApiClient["cos"]["withdrawn"]>>;

/** CoS が書き換えた提案の印と、直前の版との違い（#1230）。 */
export function ProposalChanges({
  row,
  waiting,
}: {
  row: Row;
  waiting: boolean;
}) {
  if (row.chatId || !row.changes.length) return null;
  return (
    <div className="w-full space-y-1 break-words text-xs">
      {row.proposal.revision?.autoReleased && !waiting && (
        <p className="text-amber-700 dark:text-amber-400">
          書き換えにより自動委任を解除しました。内容を確認して登録し直してください。
          {!row.proposal.chat_id &&
            !row.proposal.workspace &&
            row.proposal.selectedWorktree !== undefined &&
            `worktree は、登録時の選択（${row.proposal.selectedWorktree ? "使う" : "使わない"}）を初期値にしています。`}
        </p>
      )}
      <details>
        <summary className="cursor-pointer font-medium text-primary">
          CoS が書き換えました（{row.changes.map((c) => c.label).join("・")}）
        </summary>
        <dl className="mt-1 space-y-2">
          {row.changes.map(({ label, before, after }) => (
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
      </details>
    </div>
  );
}

/** CoS が取り下げた提案。場所を取らないように折りたたみ、元に戻せるようにする。 */
export function WithdrawnProposals({
  items,
  disabled,
  onRestore,
}: {
  items: Withdrawn;
  disabled: boolean;
  onRestore: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-muted-foreground">
        CoS が取り下げた提案（{items.length < 20 ? "" : "最新の"}
        {items.length}件）
      </summary>
      <ul className="mt-1 space-y-1">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-start gap-2 rounded-md border bg-background px-3 py-1.5"
          >
            <div className="min-w-0 flex-1 break-words">
              <span>{item.title}</span>
              <span className="text-muted-foreground"> · {item.taskName}</span>
              <p className="text-muted-foreground">
                理由　{item.reason}
                {item.autoReleased && "（自動委任は解除済み）"}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              aria-label={`${item.title}を元に戻す`}
              onClick={() => onRestore(item.id)}
            >
              元に戻す
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}
