import { Folder, Loader2, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ChatDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { DirectoryList } from "./environment-dialogs.tsx";

type Directories = Awaited<ReturnType<ApiClient["chats"]["directories"]>>;

/** パスの最後の名前（フォルダ名）。 */
const folderName = (path: string): string =>
  path
    .split(/[\\/]/)
    .filter((part) => part !== "")
    .at(-1) ?? path;

const errorMessage = (error: unknown): string =>
  error instanceof Error && error.message !== ""
    ? error.message
    : "保存できませんでした。";

/**
 * 未所属のスレッドの入力欄の下に出す作業ディレクトリ（#509）。押すとポップオーバーで、作業ディレクトリと
 * 追加のディレクトリを見て、追加のディレクトリを足し・外せる（環境の設定と同じ部品）。
 * 追加のディレクトリはスレッドのすべての会話で共有し、次の質問から Claude Code に渡す。
 * 作業ディレクトリは最初のメッセージを送るまで変えられる。
 */
export const ThreadDirectoriesPopover = ({
  api,
  chat,
  onChange,
}: {
  api: ApiClient;
  chat: Pick<ChatDto, "id" | "cwd" | "additionalDirectories">;
  /** 保存したあとの会話（入力欄の下の表示と一覧を更新する）。 */
  onChange?: ((chat: ChatDto) => void) | undefined;
}) => {
  const [open, setOpen] = useState(false);
  const [directories, setDirectories] = useState<Directories>();
  const [loadError, setLoadError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const load = useCallback(async () => {
    try {
      setDirectories(await api.chats.directories({ id: chat.id }));
      setLoadError(undefined);
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }, [api, chat.id]);

  // 別のスレッドに切り替えたら閉じる
  // biome-ignore lint/correctness/useExhaustiveDependencies: 会話が変わったときだけ閉じる
  useEffect(() => {
    setOpen(false);
    setDirectories(undefined);
  }, [chat.id]);

  useEffect(() => {
    if (!open) return;
    setSaveError(undefined);
    void load();
    panelRef.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, load]);

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  const save = async (next: string[]): Promise<boolean> => {
    const [cwd, ...additionalDirectories] = next;
    if (cwd === undefined) return false;
    setSaving(true);
    setSaveError(undefined);
    try {
      const saved = await api.chats.setDirectories({
        id: chat.id,
        cwd,
        additionalDirectories,
      });
      onChange?.(saved);
      await load();
      return true;
    } catch (error) {
      setSaveError(errorMessage(error));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const additionalCount = chat.additionalDirectories.length;
  const missing = new Set(
    directories === undefined
      ? []
      : [directories.cwd, ...directories.additionalDirectories]
          .filter((directory) => !directory.exists)
          .map((directory) => directory.path),
  );
  const missingAdditional =
    directories?.additionalDirectories.filter(
      (directory) => !directory.exists,
    ) ?? [];

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        ref={buttonRef}
        type="button"
        className="flex min-w-0 max-w-full items-center gap-1 rounded-sm text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`作業ディレクトリ: ${folderName(chat.cwd)}${
          additionalCount > 0 ? `（ほか ${additionalCount} 個）` : ""
        }（ディレクトリを開く）`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={[chat.cwd, ...chat.additionalDirectories].join("\n")}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Folder className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{folderName(chat.cwd)}</span>
        {additionalCount > 0 && (
          <span className="shrink-0 rounded bg-muted px-1 text-[10px]">
            +{additionalCount}
          </span>
        )}
      </button>
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label="スレッドのディレクトリ"
          tabIndex={-1}
          className="absolute bottom-full left-0 z-40 mb-2 flex w-[26rem] max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-md border bg-background p-3 text-sm shadow-md outline-none"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
        >
          {directories === undefined ? (
            loadError === undefined ? (
              <p
                role="status"
                className="flex items-center gap-1 text-muted-foreground text-xs"
              >
                <Loader2 aria-hidden className="size-3.5 animate-spin" />
                読み込み中…
              </p>
            ) : (
              <p role="alert" className="text-destructive text-xs">
                {loadError}
              </p>
            )
          ) : (
            <>
              <DirectoryList
                legend="このスレッドのディレクトリ"
                listLabel="スレッドのディレクトリ"
                directories={[
                  directories.cwd.path,
                  ...directories.additionalDirectories.map(
                    (directory) => directory.path,
                  ),
                ]}
                onChange={save}
                onPick={async () => (await api.system.pickDirectory()).path}
                firstLocked={directories.cwdLockedReason !== null}
                missing={missing}
                keepOne
                disabled={saving}
                note="追加のディレクトリは、このスレッドのすべての会話（分岐した会話も）で共有し、次の質問から Claude Code が読み書きできます。タスクに移すと、環境のディレクトリを使います。"
              />
              {directories.cwdLockedReason !== null && (
                <p className="text-muted-foreground text-xs">
                  {directories.cwdLockedReason}
                </p>
              )}
              {missingAdditional.length > 0 && (
                <p
                  role="status"
                  className="flex items-start gap-1 text-amber-700 text-xs dark:text-amber-400"
                >
                  <TriangleAlert
                    aria-hidden
                    className="mt-0.5 size-3.5 shrink-0"
                  />
                  見つからないディレクトリがあります。送信するときは飛ばして、残りのディレクトリだけを
                  Claude Code に渡します。
                </p>
              )}
              {saveError !== undefined && (
                <p role="alert" className="text-destructive text-xs">
                  {saveError}
                </p>
              )}
            </>
          )}
          <div className="flex items-center justify-end">
            <button
              type="button"
              className="rounded-sm px-2 py-1 text-muted-foreground text-xs hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={close}
            >
              閉じる
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
