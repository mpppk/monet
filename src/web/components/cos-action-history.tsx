import { CircleCheckBig, Undo2 } from "lucide-react";
import { type ReactNode, useId } from "react";
import type { ApiClient } from "../lib/orpc.ts";
import { OpenSideChatButton } from "./open-side-chat-button.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { WorkerLink } from "./worker-link.tsx";

type Finished = Awaited<ReturnType<ApiClient["cos"]["finished"]>>;
type Withdrawn = Awaited<ReturnType<ApiClient["cos"]["withdrawn"]>>;

const Section = ({
  icon,
  title,
  count,
  limited,
  empty,
  children,
}: {
  icon: ReactNode;
  title: string;
  count: number;
  /** 古いものを省いているか。 */
  limited: boolean;
  empty: string;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <h3 id={id} className="flex items-center gap-1.5 font-medium">
        {icon}
        {title}（{limited && "最新の"}
        {count}件）
      </h3>
      {count === 0 ? (
        <p className="text-muted-foreground text-xs">{empty}</p>
      ) : (
        <ul className="divide-y rounded-md border">{children}</ul>
      )}
    </section>
  );
};

/** 推奨アクションの一覧から外れた、タスクが完了した依頼と CoS が取り下げた提案。 */
export const CosActionHistory = ({
  open,
  onOpenChange,
  onCloseAutoFocus,
  finished,
  withdrawn,
  disabled,
  error,
  onRestore,
  onOpenSide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
  finished: Finished;
  withdrawn: Withdrawn;
  disabled: boolean;
  error: string;
  onRestore: (id: string) => void;
  /** サイドチャットで開けなければ undefined。 */
  onOpenSide: ((id: string) => void) | undefined;
}) => (
  <Dialog
    open={open}
    onOpenChange={onOpenChange}
    onCloseAutoFocus={onCloseAutoFocus}
    title="完了・取り下げ履歴"
    help="「完了」は、開始したあとでタスクが完了になり、一覧から外れたものです。回答が終わっただけのものは、一覧に残ります。タスクを完了から戻すと、一覧に戻ります。「取り下げ」は、始める前に CoS が取り下げた提案です。別の会話で目的が達成されたことを確かめて、CoS が自動で外したものも含みます。元に戻すと、始める前の提案として一覧に戻り、そのあとは自動で外しません。"
  >
    <div className="flex min-w-0 flex-col gap-4 text-sm">
      {error && (
        <div role="alert" className="whitespace-pre-wrap text-destructive">
          {error}
        </div>
      )}
      <Section
        icon={
          <CircleCheckBig
            className="size-4 text-emerald-700 dark:text-emerald-400"
            aria-hidden
          />
        }
        title="完了"
        count={finished.length}
        limited={finished.length >= 50}
        empty="完了したアクションはありません。"
      >
        {finished.map((item) => (
          <li key={item.id} className="flex items-center gap-2 px-3 py-1.5">
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {item.chatId ? (
                <WorkerLink chatId={item.chatId}>{item.title}</WorkerLink>
              ) : (
                <span>{item.title}</span>
              )}
              <p className="text-muted-foreground text-xs">
                タスク: {item.taskName}
                {item.archived && "（アーカイブ済み）"}
              </p>
            </div>
            {item.chatId && onOpenSide && (
              <OpenSideChatButton
                label={`${item.title}をサイドチャットで開く`}
                className="shrink-0"
                onClick={() => item.chatId && onOpenSide(item.chatId)}
              />
            )}
          </li>
        ))}
      </Section>
      <Section
        icon={<Undo2 className="size-4 text-muted-foreground" aria-hidden />}
        title="取り下げ"
        count={withdrawn.length}
        limited={withdrawn.length >= 20}
        empty="CoS が取り下げた提案はありません。"
      >
        {withdrawn.map((item) => (
          <li key={item.id} className="flex items-start gap-2 px-3 py-1.5">
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="font-medium">{item.title}</span>
              <p className="text-muted-foreground text-xs">
                タスク: {item.taskName}
              </p>
              <p className="text-muted-foreground text-xs">
                理由: {item.reason}
                {item.autoReleased && "（自動委任は解除済み）"}
              </p>
              {item.achievedChat && (
                <p className="text-muted-foreground text-xs">
                  達成した会話:{" "}
                  <WorkerLink chatId={item.achievedChat.id}>
                    {item.achievedChat.title}
                  </WorkerLink>
                </p>
              )}
              {item.achieved && (
                <details className="text-muted-foreground text-xs">
                  <summary className="cursor-pointer">達成の根拠</summary>
                  <dl className="mt-1 flex flex-col gap-1 border-l pl-2">
                    {[
                      { condition: "目的", quotes: [item.achieved.purpose] },
                      ...item.achieved.conditions,
                    ].map(({ condition, quotes }, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: 保存済みの一覧で、並びは変わらない
                      <div key={i}>
                        <dt>{condition}</dt>
                        {quotes.map((quote) => (
                          <dd key={quote} className="pl-2">
                            「{quote}」
                          </dd>
                        ))}
                      </div>
                    ))}
                  </dl>
                </details>
              )}
            </div>
            <Button
              size="sm"
              variant="outline"
              className="shrink-0"
              disabled={disabled}
              aria-label={`${item.title}を元に戻す`}
              onClick={() => onRestore(item.id)}
            >
              元に戻す
            </Button>
          </li>
        ))}
      </Section>
    </div>
  </Dialog>
);
