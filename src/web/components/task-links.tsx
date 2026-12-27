import { Link2, Pencil, Pin, PinOff, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { TaskLinkDto } from "../../router.ts";
import { useEditSession, useFlushOnFinish } from "../lib/edit-session.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { RelatedLinkWithPreview } from "./link-preview.tsx";
import { RelatedLinkIcon, RelatedLinksList } from "./related-links-list.tsx";
import { Button } from "./ui/button.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

/** http / https の URL か（サーバでも同じ検証をする）。 */
export const isHttpUrl = (value: string): boolean =>
  URL.canParse(value.trim()) &&
  /^https?:$/.test(new URL(value.trim()).protocol);

const URL_ERROR = "http または https の URL を入力してください。";

type LinkFields = { url: string; label: string; description: string };

/** URL・表示名・説明の入力（追加・編集で共用）。 */
const LinkForm = ({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  onDirtyChange,
}: {
  initial: LinkFields;
  submitLabel: string;
  onSubmit: (link: LinkFields) => Promise<void>;
  onCancel?: (() => void) | undefined;
  /** 保存していない入力があるかが変わったとき（#375。「編集を終了」の前に確かめる）。 */
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
}) => {
  const [url, setUrl] = useState(initial.url);
  const [label, setLabel] = useState(initial.label);
  const [description, setDescription] = useState(initial.description);
  const [error, setError] = useState<string>();
  const dirty =
    url.trim() !== initial.url.trim() ||
    label.trim() !== initial.label.trim() ||
    description.trim() !== initial.description.trim();
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!isHttpUrl(url)) {
      setError(URL_ERROR);
      return;
    }
    setError(undefined);
    const value = {
      url: url.trim(),
      label: label.trim(),
      description: description.trim(),
    };
    // 保存を待つ間に次の入力を始められるよう、先に空にする（失敗したら戻す）
    setUrl(initial.url);
    setLabel(initial.label);
    setDescription(initial.description);
    try {
      await onSubmit(value);
    } catch {
      setUrl(value.url);
      setLabel(value.label);
      setDescription(value.description);
      setError("保存できませんでした。");
    }
  };

  return (
    <form className="flex flex-col gap-2" onSubmit={submit}>
      <div className="flex flex-wrap gap-2">
        <input
          className="min-w-48 flex-[2] rounded-md border bg-background px-3 py-1.5 text-sm"
          aria-label="URL"
          placeholder="https://github.com/…"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
        <input
          className="min-w-32 flex-1 rounded-md border bg-background px-3 py-1.5 text-sm"
          aria-label="表示名（任意）"
          placeholder="表示名（任意）"
          maxLength={200}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap items-start gap-2">
        <textarea
          className="min-w-48 flex-1 rounded-md border bg-background px-3 py-1.5 text-sm"
          aria-label="説明（任意）"
          placeholder="説明（任意）"
          maxLength={4000}
          rows={2}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
        <Button type="submit" size="sm" disabled={url.trim() === ""}>
          {submitLabel}
        </Button>
        {onCancel !== undefined && (
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            キャンセル
          </Button>
        )}
      </div>
      {error !== undefined && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
    </form>
  );
};

/** 表示名を待つ間、一覧を取り直す間隔と、待つ長さ（#400）。 */
const LABEL_POLL_MS = 1_500;
const LABEL_WAIT_MS = 30_000;

/** タスクの関連リンク（一覧・追加・編集・削除）。 */
export const TaskLinks = ({
  api,
  taskId,
  revision,
  patterns,
}: {
  api: ApiClient;
  taskId: string;
  patterns: readonly string[];
  /** 外部でリンクが追加されたとき（URL からの自動入力など）に読み直すための印（#465）。 */
  revision?: string | number | undefined;
}) => {
  const [links, setLinks] = useState<TaskLinkDto[]>();
  const [editing, setEditing] = useState<string>();
  const [savingPin, setSavingPin] = useState(false);
  const [pinError, setPinError] = useState<string>();
  /** 概要の編集モードか（#375）。閲覧モードでは追加・編集・削除の操作を出さない。 */
  const { editing: editMode } = useEditSession();
  /** 保存していない入力がある欄（追加・編集）。 */
  const [dirty, setDirty] = useState<ReadonlySet<string>>(() => new Set());
  const markDirty = useCallback(
    (key: string) => (value: boolean) =>
      setDirty((current) => {
        if (current.has(key) === value) return current;
        const next = new Set(current);
        if (value) next.add(key);
        else next.delete(key);
        return next;
      }),
    [],
  );
  const [addDirty] = useState(() => markDirty("add"));
  const [editDirty] = useState(() => markDirty("edit"));
  /** 追加の欄を空にする（キャンセル）。 */
  const [addKey, setAddKey] = useState(0);
  const [notice, setNotice] = useState<string>();
  // 保存していない入力があれば、「編集を終了」で閉じずに知らせる（入力は残す）
  useFlushOnFinish(async () => {
    if (dirty.size > 0) {
      setNotice(
        "関連リンクの入力が保存されていません。「追加」「保存」で保存するか、「キャンセル」してください。",
      );
      return false;
    }
    setNotice(undefined);
    setEditing(undefined);
    return true;
  });
  useEffect(() => {
    if (dirty.size === 0) setNotice(undefined);
  }, [dirty]);

  const refresh = useCallback(async () => {
    setLinks(await api.links.list({ taskId }).catch(() => []));
  }, [api, taskId]);

  const togglePin = async (link: TaskLinkDto) => {
    setSavingPin(true);
    setPinError(undefined);
    try {
      const { pinOrder } = await api.links.setPinned({
        id: link.id,
        pinned: link.pinOrder === null,
      });
      setLinks((current) =>
        current?.map((item) =>
          item.id === link.id ? { ...item, pinOrder } : item,
        ),
      );
    } catch {
      setPinError("関連リンクのピン留めを変更できませんでした。");
    } finally {
      setSavingPin(false);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: revision が変わったら一覧を取り直す
  useEffect(() => {
    void refresh();
  }, [refresh, revision]);
  useEffect(() => {
    const update = (event: Event) => {
      if ((event as CustomEvent<string>).detail === taskId) void refresh();
    };
    window.addEventListener("monet:links-updated", update);
    return () => window.removeEventListener("monet:links-updated", update);
  }, [taskId, refresh]);

  /**
   * 表示名なしで保存し、AI が表示名を付けるのを待っているリンク（#400）。付くまで（長くても
   * LABEL_WAIT_MS まで）一覧を取り直し、それまでは URL を出して「表示名を作成中…」と添える。
   */
  const [awaitingLabel, setAwaitingLabel] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const awaitLabel = (link: TaskLinkDto) => {
    if (link.label !== null) return;
    setAwaitingLabel((current) => new Set(current).add(link.id));
  };
  const waiting = awaitingLabel.size > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refresh(), LABEL_POLL_MS);
    const stop = setTimeout(() => setAwaitingLabel(new Set()), LABEL_WAIT_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [waiting, refresh]);
  // 表示名が付いた（または消した）リンクは待たない
  useEffect(() => {
    if (links === undefined) return;
    setAwaitingLabel((current) => {
      const next = new Set(
        [...current].filter((id) =>
          links.some((link) => link.id === id && link.label === null),
        ),
      );
      return next.size === current.size ? current : next;
    });
  }, [links]);

  // 閲覧モードでは、リンクが無ければ省く（#375）
  if (!editMode && (links === undefined || links.length === 0)) return null;

  const heading = (
    <>
      <h2
        id="task-links"
        className="flex items-center gap-2 font-semibold text-base"
      >
        <Link2 className="size-4" />
        関連リンク
      </h2>
      <HelpTooltip label="関連リンク">
        リポジトリや設計資料など、よく開く URL を登録できます。
      </HelpTooltip>
    </>
  );

  return (
    <section aria-labelledby="task-links" className="flex flex-col gap-3">
      {(!links || links.length === 0) && (
        <div className="flex items-center gap-1.5">{heading}</div>
      )}
      {links === undefined ? (
        <p className="text-muted-foreground text-sm">読み込み中…</p>
      ) : links.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          関連リンクはありません。
        </p>
      ) : (
        <RelatedLinksList
          api={api}
          links={links}
          patterns={patterns}
          heading={heading}
          editingLinkId={editMode ? editing : undefined}
          renderLink={(link, focus) =>
            editMode && editing === link.id ? (
              <li key={link.id} className="rounded-md border p-2">
                <LinkForm
                  initial={{
                    url: link.url,
                    label: link.label ?? "",
                    description: link.description ?? "",
                  }}
                  submitLabel="保存"
                  onDirtyChange={editDirty}
                  onCancel={() => setEditing(undefined)}
                  onSubmit={async (fields) => {
                    awaitLabel(
                      await api.links.update({ id: link.id, ...fields }),
                    );
                    setEditing(undefined);
                    await refresh();
                  }}
                />
              </li>
            ) : (
              <li
                key={link.id}
                className="group flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent"
              >
                <RelatedLinkWithPreview
                  focusTab={focus}
                  api={api}
                  url={link.url}
                  description={link.description}
                  className="flex flex-1"
                  linkClassName="flex min-w-0 flex-1 items-center gap-2"
                >
                  <RelatedLinkIcon
                    link={link}
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  {/*
                   * タイトルに幅を優先して割り当てる（#322）。URL は残りの幅に出し、
                   * 最小幅すら残らなければ 2 行目に折り返して、1 行分の高さで隠す。
                   */}
                  <span className="flex h-6 min-w-0 flex-1 flex-wrap items-baseline gap-x-2 overflow-hidden">
                    <span
                      data-link-title
                      className="max-w-full truncate font-medium text-primary leading-6 underline-offset-2 hover:underline"
                    >
                      {link.label ?? link.url}
                    </span>
                    {link.label !== null && (
                      <span
                        data-link-url
                        className="min-w-24 flex-1 truncate text-muted-foreground text-xs"
                      >
                        {link.url}
                      </span>
                    )}
                    {link.label === null && awaitingLabel.has(link.id) && (
                      <span
                        role="status"
                        className="shrink-0 text-muted-foreground text-xs"
                      >
                        表示名を作成中…
                      </span>
                    )}
                  </span>
                </RelatedLinkWithPreview>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground"
                  aria-label={`「${link.label ?? link.url}」の${link.pinOrder === null ? "ピン留め" : "ピン留めを解除"}`}
                  title={link.pinOrder === null ? "ピン留め" : "ピン留めを解除"}
                  disabled={savingPin}
                  onClick={() => void togglePin(link)}
                >
                  {link.pinOrder === null ? (
                    <Pin aria-hidden className="size-3.5" />
                  ) : (
                    <PinOff aria-hidden className="size-3.5" />
                  )}
                </Button>
                {editMode && (
                  <>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      aria-label={`「${link.label ?? link.url}」を編集`}
                      onClick={() => setEditing(link.id)}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      aria-label={`「${link.label ?? link.url}」を削除`}
                      onClick={async () => {
                        await api.links.delete({ id: link.id });
                        await refresh();
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </>
                )}
              </li>
            )
          }
        />
      )}
      {pinError !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {pinError}
        </p>
      )}
      {editMode && (
        <div className="flex items-start gap-2">
          <Plus className="mt-2 size-4 shrink-0 text-muted-foreground" />
          <div className="flex-1">
            <LinkForm
              key={addKey}
              initial={{ url: "", label: "", description: "" }}
              submitLabel="追加"
              onDirtyChange={addDirty}
              onCancel={
                dirty.has("add") ? () => setAddKey((key) => key + 1) : undefined
              }
              onSubmit={async (fields) => {
                awaitLabel(await api.links.create({ taskId, ...fields }));
                await refresh();
              }}
            />
          </div>
        </div>
      )}
      {notice !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {notice}
        </p>
      )}
    </section>
  );
};
