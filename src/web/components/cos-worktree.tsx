import { FolderGit2, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ApiClient } from "../lib/orpc.ts";
import { cn } from "../lib/utils.ts";
import { useColumnDocument } from "./column-window.tsx";

type Info = Awaited<ReturnType<ApiClient["cos"]["worktree"]>>;

/**
 * 入力欄の下で環境名の隣に出す、担当が使う Git worktree（#1241）。アイコンとブランチ名だけを出し、
 * 幅が足りなければブランチ名を省略する。押すと、パス・基点・変更の状態をポップオーバーで出す。
 * ポップオーバーは狭い列でもはみ出さないよう、ボタンではなく入力欄の下の行（relative）を基準に置く。
 */
export function CosWorktree({
  api,
  chatId,
  busy,
}: {
  api: ApiClient;
  chatId: string;
  busy: boolean;
}) {
  const [info, setInfo] = useState<Info>();
  const [open, setOpen] = useState(false);
  const doc = useColumnDocument() ?? document;
  const view = doc.defaultView ?? window;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  // biome-ignore lint/correctness/useExhaustiveDependencies: 回答終了時に未統合の成果を確認する
  useEffect(() => {
    let request = 0;
    const refresh = async () => {
      const id = ++request;
      const current = await api.cos.worktree({ id: chatId }).catch(() => null);
      if (id === request) setInfo(current);
    };
    void refresh();
    view.addEventListener("focus", refresh);
    return () => {
      request++;
      view.removeEventListener("focus", refresh);
    };
  }, [api, chatId, busy, view]);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      // 外側の枠は残り幅まで伸びるので、余白を押したときも閉じるようにボタンとパネルで判定する
      const target = event.target as Node;
      if (
        !buttonRef.current?.contains(target) &&
        !panelRef.current?.contains(target)
      )
        setOpen(false);
    };
    doc.addEventListener("pointerdown", onPointerDown);
    return () => doc.removeEventListener("pointerdown", onPointerDown);
  }, [open, doc]);

  if (info === undefined) return null;
  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };
  const workspace = info?.workspace;
  const status = info?.status;
  const warning = !info
    ? "作業場所を確認できません。"
    : !status
      ? "変更を確認できません。作業場所は保持しています。"
      : undefined;
  const label = `Git worktree${workspace ? `: ${workspace.branch}` : ""}`;
  return (
    <div
      className={cn(
        "flex-1 basis-0 text-xs",
        warning === undefined ? "min-w-14" : "min-w-20",
      )}
    >
      <button
        ref={buttonRef}
        type="button"
        className={cn(
          "flex min-w-0 max-w-full items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
          warning === undefined
            ? "text-muted-foreground hover:text-foreground"
            : "text-amber-700 dark:text-amber-400",
        )}
        aria-label={`${label}（${warning ?? ""}詳細を開く）`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={warning === undefined ? label : `${label}\n${warning}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <FolderGit2 className="size-3.5 shrink-0" aria-hidden />
        {warning !== undefined && (
          <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
        )}
        <span className="truncate">{workspace?.branch ?? warning}</span>
      </button>
      {/* 閉じたままでも、確認できないことを読み上げで伝える */}
      {warning !== undefined && (
        <span role="alert" className="sr-only">
          {warning}
        </span>
      )}
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label="Git worktree の詳細"
          tabIndex={-1}
          className="absolute bottom-full left-2 z-40 mb-2 flex w-96 max-w-[calc(100%-1rem)] max-h-[min(32rem,calc(100dvh-12rem))] flex-col gap-3 overflow-y-auto rounded-md border bg-background p-3 shadow-md outline-none"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
        >
          <div className="flex items-center gap-2">
            <FolderGit2
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <p className="font-medium text-sm">Git worktree</p>
          </div>
          {warning !== undefined && (
            <p className="text-amber-700 dark:text-amber-400">{warning}</p>
          )}
          {workspace && (
            <dl className="flex flex-col gap-2 break-all">
              <div className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground">ブランチ</dt>
                <dd>{workspace.branch}</dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground">パス</dt>
                <dd>{workspace.path}</dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-muted-foreground">基点</dt>
                <dd>
                  {workspace.ref.replace("refs/heads/", "")}（
                  {workspace.commit.slice(0, 10)}）
                </dd>
              </div>
              {status && (
                <div className="flex flex-col gap-0.5">
                  <dt className="text-muted-foreground">変更の状態</dt>
                  <dd>
                    未コミット変更{status.changed ? "あり" : "なし"} ·
                    未追跡ファイル
                    {status.untracked ? "あり" : "なし"} · 未統合コミット{" "}
                    {status.unmerged}件
                  </dd>
                </div>
              )}
            </dl>
          )}
          <button
            type="button"
            className="self-end rounded-sm px-2 py-1 text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={close}
          >
            閉じる
          </button>
        </div>
      )}
    </div>
  );
}
