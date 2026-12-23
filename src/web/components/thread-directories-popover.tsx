import { Folder, Loader2, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ChatDto, EnvironmentDto, WikiPageDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { useColumnDocument } from "./column-window.tsx";
import { DirectoryList } from "./environment-dialogs.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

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
  environment,
  onChange,
  onOpenWikiPage,
}: {
  api: ApiClient;
  chat: Pick<ChatDto, "id" | "cwd" | "environmentId" | "additionalDirectories">;
  environment?: EnvironmentDto | undefined;
  onOpenWikiPage?: ((id: string) => void) | undefined;
  /** 保存したあとの会話（入力欄の下の表示と一覧を更新する）。 */
  onChange?: ((chat: ChatDto) => void) | undefined;
}) => {
  const [open, setOpen] = useState(false);
  const popupDocument = useColumnDocument();
  const [directories, setDirectories] = useState<Directories>();
  const [loadError, setLoadError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [environments, setEnvironments] = useState<EnvironmentDto[]>();
  const [environmentError, setEnvironmentError] = useState<string>();
  const [wikiPages, setWikiPages] = useState<WikiPageDto[]>();
  const [wikiError, setWikiError] = useState<string>();
  const [wikiLoading, setWikiLoading] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const environmentId = useId();
  const environmentHelpId = useId();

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
    setWikiPages(undefined);
    setWikiError(undefined);
    setEnvironmentError(undefined);
    void api.environments.list().then(setEnvironments, () => {
      setEnvironmentError("登録済みの環境を読み込めませんでした。");
    });
    void load();
    panelRef.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const doc = popupDocument ?? document;
    doc.addEventListener("pointerdown", onPointerDown);
    return () => doc.removeEventListener("pointerdown", onPointerDown);
  }, [api, open, load, popupDocument]);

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

  const selectEnvironment = async (id: string | null) => {
    setSaving(true);
    setSaveError(undefined);
    try {
      const updated = await api.chats.setEnvironment({
        id: chat.id,
        environmentId: id,
      });
      setWikiPages(undefined);
      setWikiError(undefined);
      onChange?.(updated);
      await load();
    } catch (error) {
      setSaveError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const openWiki = async () => {
    setWikiLoading(true);
    setWikiError(undefined);
    try {
      const pages = await api.wiki.chatPages({ chatId: chat.id });
      setWikiPages(pages.filter((page) => page.scope === "wiki"));
    } catch {
      setWikiError("環境の Wiki を読み込めませんでした。");
    } finally {
      setWikiLoading(false);
    }
  };

  const environmentDirectories =
    environment?.directories.filter((directory) => directory !== chat.cwd) ??
    [];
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
        aria-label={`${environment === undefined ? "" : `環境: ${environment.name}、`}作業ディレクトリ: ${folderName(chat.cwd)}${
          additionalCount > 0 ? `（ほか ${additionalCount} 個）` : ""
        }（ディレクトリを開く）`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={[chat.cwd, ...chat.additionalDirectories].join("\n")}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Folder className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">
          {environment?.name ?? folderName(chat.cwd)}
        </span>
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
          <div className="grid gap-1.5">
            <div className="flex items-center gap-1.5">
              <label htmlFor={environmentId} className="font-medium">
                スレッドの環境
              </label>
              <HelpTooltip
                label="スレッドの環境"
                descriptionId={environmentHelpId}
              >
                選んだ環境のディレクトリと Wiki
                を使います。送信済みの会話は、再開できるよう元の作業ディレクトリを使い続けます。
              </HelpTooltip>
            </div>
            <select
              id={environmentId}
              className="w-full rounded-md border bg-background px-2 py-1"
              aria-describedby={environmentHelpId}
              disabled={environments === undefined || saving || wikiLoading}
              value={chat.environmentId ?? ""}
              onChange={(event) =>
                void selectEnvironment(event.target.value || null)
              }
            >
              <option value="">環境なし</option>
              {environments?.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
            {environmentError !== undefined && (
              <p role="alert" className="text-destructive text-xs">
                {environmentError}
              </p>
            )}
            {environment?.wikiId != null && onOpenWikiPage !== undefined && (
              <button
                type="button"
                className="justify-self-start text-primary text-xs underline"
                disabled={saving || wikiLoading}
                onClick={() => void openWiki()}
              >
                環境の Wiki を開く
              </button>
            )}
            {wikiLoading && (
              <p role="status" className="text-muted-foreground text-xs">
                ノートを読み込み中…
              </p>
            )}
            {wikiError !== undefined && (
              <p role="alert" className="text-destructive text-xs">
                {wikiError}
              </p>
            )}
            {wikiPages !== undefined &&
              (wikiPages.length === 0 ? (
                <p className="text-muted-foreground text-xs">
                  Wiki にノートはありません。
                </p>
              ) : (
                <ul
                  aria-label="環境の Wiki のノート"
                  className="max-h-36 space-y-1 overflow-y-auto rounded-md border p-2 text-sm"
                >
                  {wikiPages.map((page) => (
                    <li key={page.id}>
                      <button
                        type="button"
                        className="text-start text-primary underline"
                        onClick={() => {
                          close();
                          onOpenWikiPage?.(page.id);
                        }}
                      >
                        {page.title}
                      </button>
                    </li>
                  ))}
                </ul>
              ))}
          </div>
          {environmentDirectories.length > 0 && (
            <div className="grid gap-1 text-xs">
              <span className="font-medium">
                環境から使う追加のディレクトリ
              </span>
              <ul className="grid gap-1 text-muted-foreground">
                {environmentDirectories.map((directory) => (
                  <li key={directory} className="break-all">
                    {directory}
                  </li>
                ))}
              </ul>
            </div>
          )}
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
            </>
          )}
          {saveError !== undefined && (
            <p role="alert" className="text-destructive text-xs">
              {saveError}
            </p>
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
