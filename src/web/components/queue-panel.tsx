import {
  ArrowDownToLine,
  CircleAlert,
  ListOrdered,
  Merge,
  Pause,
  Pencil,
  Play,
  X,
  Zap,
} from "lucide-react";
import { useState } from "react";
import type { ChatUIMessage } from "../../chat/chat-service.ts";
import { senderOf } from "../../chat/message-sender.ts";
import { noteRefsOf, quotesOf } from "../../chat/quote.ts";
import { steeringTextOf } from "../../chat/steering-text.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";

export type QueueState = Awaited<ReturnType<ApiClient["queue"]["list"]>>;
export type QueueItem = QueueState["items"][number];

export const textOf = (parts: unknown[]): string =>
  (parts as ChatUIMessage["parts"])
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n\n");

export const extrasOf = (parts: unknown[]): string => {
  const typed = parts as ChatUIMessage["parts"];
  const images = typed.filter((part) => part.type === "file").length;
  const quotes = quotesOf(typed).length;
  const noteRefs = noteRefsOf(typed);
  return [
    senderOf(parts)?.by === "cos" ? "CoS から" : "",
    images > 0 ? `画像 ${images} 枚` : "",
    quotes > 0 ? "引用あり" : "",
    ...noteRefs.map((ref) => `ノート「${ref.title}」`),
  ]
    .filter((s) => s !== "")
    .join("・");
};

const QueueRow = ({
  item,
  index,
  selection,
  onUpdate,
  onRemove,
  onRelease,
  sendNowLabel,
  sendingNow,
  onSendNow,
  onSteer,
}: {
  item: QueueItem;
  index: number;
  /** マージする予約を選んでいる間（#444）の、この予約を選んだか・選び直す。 */
  selection?:
    | { selected: boolean; onToggle: (selected: boolean) => void }
    | undefined;
  onUpdate: (text: string) => Promise<void>;
  onRemove: () => Promise<void>;
  onRelease: () => Promise<void>;
  sendNowLabel: string;
  sendingNow: boolean;
  onSendNow: () => Promise<void>;
  onSteer?: (() => Promise<void>) | undefined;
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const text = textOf(item.parts);
  const extras = extrasOf(item.parts);
  const sending = item.status === "sending";

  return (
    <li className="flex flex-col gap-1 rounded-md border bg-background px-3 py-2">
      <div className="flex items-start gap-2">
        {selection !== undefined && (
          <input
            type="checkbox"
            className="mt-1 size-3.5 shrink-0 accent-primary"
            aria-label={`${index + 1} 件目の予約をマージに含める`}
            title={
              item.status === "pending"
                ? undefined
                : "送信中の予約と、送信済みか確認できない予約はマージできません"
            }
            disabled={item.status !== "pending"}
            checked={selection.selected}
            onChange={(event) => selection.onToggle(event.target.checked)}
          />
        )}
        <span className="mt-0.5 shrink-0 text-muted-foreground text-xs">
          {index + 1}.
        </span>
        {editing ? (
          <textarea
            className="min-h-16 flex-1 resize-y rounded-md border bg-background px-2 py-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="予約を編集"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        ) : (
          <span className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap break-words text-sm">
            {text === "" ? "（本文なし）" : text}
          </span>
        )}
        {!editing && !sending && selection === undefined && (
          <span className="flex shrink-0 gap-1">
            {item.status === "pending" && (
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label={sendNowLabel}
                title={sendNowLabel}
                disabled={sendingNow}
                onClick={() => void onSendNow()}
              >
                <Zap className="size-3.5" />
              </Button>
            )}
            {onSteer !== undefined && (
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label="差し込む"
                title="差し込む"
                disabled={sendingNow}
                onClick={() => void onSteer()}
              >
                <ArrowDownToLine className="size-3.5" />
              </Button>
            )}
            {text !== "" && (
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label="予約を編集"
                onClick={() => {
                  setDraft(text);
                  setEditing(true);
                }}
              >
                <Pencil className="size-3.5" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              aria-label="予約を取り消す"
              onClick={() => void onRemove()}
            >
              <X className="size-3.5" />
            </Button>
          </span>
        )}
      </div>
      {extras !== "" && (
        <span className="pl-5 text-muted-foreground text-xs">{extras}</span>
      )}
      {sending && (
        <span className="pl-5 text-muted-foreground text-xs">送信中…</span>
      )}
      {item.status === "held" && (
        <span className="flex flex-wrap items-center gap-2 pl-5 text-amber-700 text-xs dark:text-amber-400">
          <CircleAlert className="size-3.5" />
          送信済みか確認できません（送信中にサーバが止まりました）。会話を確かめて、送るか取り消してください。
          <Button
            variant="outline"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => void onRelease()}
          >
            送る
          </Button>
        </span>
      )}
      {editing && (
        <span className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => setEditing(false)}>
            キャンセル
          </Button>
          <Button
            size="sm"
            disabled={draft.trim() === ""}
            onClick={() => {
              setEditing(false);
              void onUpdate(draft.trim());
            }}
          >
            保存
          </Button>
        </span>
      )}
    </li>
  );
};

/** 予約を送れずに一時停止した理由と対処（#1292）。再開し直すたびに時刻が変わる。 */
export const QueueFailureNote = ({
  failure,
}: {
  failure: NonNullable<QueueState["failure"]>;
}) => (
  <p
    key={failure.at}
    role="alert"
    className="flex items-start gap-1.5 text-destructive text-xs"
  >
    <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
    <span className="min-w-0 [overflow-wrap:anywhere]">
      {new Date(failure.at).toLocaleString("ja-JP")}{" "}
      に予約を送れなかったため、一時停止しています。{failure.message}
    </span>
  </p>
);

/**
 * 作業場所の worktree が指定ブランチと一致しないことと、その対処。予約が無いときも示す。
 * 予約を送れなかった理由を示しているときは、同じ内容なので出さない。
 */
export const WorktreeWarning = ({ state }: { state: QueueState }) =>
  state.worktreeWarning !== null &&
  state.failure === null && (
    <p
      role="alert"
      className="mx-auto mb-2 flex w-full max-w-3xl items-start gap-1.5 rounded-md border border-destructive/40 p-2 text-destructive text-xs"
    >
      <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        作業場所が指定ブランチのままか確かめられないため、直るまで次のメッセージと予約を送れません（monet
        はブランチも変更も動かしません）。{state.worktreeWarning}
      </span>
    </p>
  );

/** 予約したメッセージ（#102）。今の回答が終わったあとに、上から順に送る。 */
export const QueuePanel = ({
  state,
  onUpdate,
  onRemove,
  onRelease,
  onResume,
  onSendNow,
  onSteer,
  onMerge,
}: {
  state: QueueState;
  onUpdate: (id: string, text: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onRelease: (id: string) => Promise<void>;
  onResume: () => Promise<void>;
  onSendNow: (id: string) => Promise<void>;
  onSteer: (id: string) => Promise<void>;
  /** 選んだ予約をマージする（#444）。 */
  onMerge?: ((ids: string[]) => Promise<void>) | undefined;
}) => {
  /** マージする予約を選んでいる間は、選んだ予約の id。選んでいないときは undefined。 */
  const [selected, setSelected] = useState<ReadonlySet<string>>();
  const [sendingNow, setSendingNow] = useState(false);
  if (state.items.length === 0) return null;
  const held = state.items.some((item) => item.status === "held");
  const mergeable = state.items.filter((item) => item.status === "pending");
  // 送られて消えた予約は、選んだものから外して数える
  const chosen = mergeable.filter((item) => selected?.has(item.id) === true);
  const canChoose = onMerge !== undefined && mergeable.length >= 2;
  const selecting = selected !== undefined && canChoose;
  const sendNowLabel = state.active
    ? "今の回答を止めてすぐに送る"
    : "すぐに送る";
  return (
    <section
      aria-label="予約したメッセージ"
      className="mx-auto mb-2 flex max-h-64 max-w-3xl flex-col gap-2 overflow-y-auto rounded-md border bg-muted/40 p-2"
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {state.paused ? (
          <Pause className="size-4 text-muted-foreground" />
        ) : (
          <ListOrdered className="size-4 text-muted-foreground" />
        )}
        <span className="flex-1">
          {state.paused
            ? `予約 ${state.items.length} 件（一時停止中）`
            : `予約 ${state.items.length} 件。今の回答が終わったあとに順に送ります。`}
        </span>
        {selecting ? (
          <>
            <Button
              size="sm"
              className="h-7"
              disabled={chosen.length < 2}
              title={
                chosen.length < 2
                  ? "マージする予約を 2 件以上選んでください"
                  : ""
              }
              onClick={() => {
                setSelected(undefined);
                void onMerge?.(chosen.map((item) => item.id));
              }}
            >
              <Merge className="size-3.5" />
              {chosen.length} 件をマージ
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7"
              onClick={() => setSelected(undefined)}
            >
              キャンセル
            </Button>
          </>
        ) : (
          canChoose && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7"
              title="予約を選んで 1 つのメッセージにまとめます"
              onClick={() => setSelected(new Set())}
            >
              <Merge className="size-3.5" />
              マージ…
            </Button>
          )
        )}
        {state.paused && !selecting && (
          <Button
            size="sm"
            className="h-7"
            disabled={held}
            title={held ? "確認できない予約を、送るか取り消してください" : ""}
            onClick={() => void onResume()}
          >
            <Play className="size-3.5" />
            再開
          </Button>
        )}
      </div>
      {selecting && (
        <p className="text-muted-foreground text-xs">
          1
          つのメッセージにまとめる予約を選んでください。本文は送る順に空行を挟んでつなぎ、画像・引用はすべて引き継ぎます。まとめた予約は、選んだうち最初の予約の位置に入ります。
        </p>
      )}
      {state.failure && <QueueFailureNote failure={state.failure} />}
      {state.paused && !state.failure && (
        <p className="text-muted-foreground text-xs">
          停止・エラー・回答の保存の失敗・サーバの再起動のため、予約の送信を止めています。内容を確かめてから再開してください。
          {senderOf(state.items[0]?.parts ?? [])?.by === "cos" &&
            "CoS からの予約は、タスクが別の環境へ移ったとき、またはタスクや送信元の CoS の会話を利用できなくなったときも止まります。"}
        </p>
      )}
      <ol className="flex flex-col gap-1.5">
        {state.items.map((item, index) => (
          <QueueRow
            key={item.id}
            item={item}
            index={index}
            selection={
              selecting
                ? {
                    selected: selected.has(item.id),
                    onToggle: (next) =>
                      setSelected((current) => {
                        const updated = new Set(current);
                        if (next) updated.add(item.id);
                        else updated.delete(item.id);
                        return updated;
                      }),
                  }
                : undefined
            }
            onUpdate={(text) => onUpdate(item.id, text)}
            onRemove={() => onRemove(item.id)}
            onRelease={() => onRelease(item.id)}
            sendNowLabel={sendNowLabel}
            sendingNow={sendingNow}
            onSteer={
              state.canSteer &&
              item.status === "pending" &&
              steeringTextOf(item.parts) !== undefined
                ? async () => {
                    setSendingNow(true);
                    try {
                      await onSteer(item.id);
                    } finally {
                      setSendingNow(false);
                    }
                  }
                : undefined
            }
            onSendNow={async () => {
              setSendingNow(true);
              try {
                await onSendNow(item.id);
              } finally {
                setSendingNow(false);
              }
            }}
          />
        ))}
      </ol>
    </section>
  );
};
