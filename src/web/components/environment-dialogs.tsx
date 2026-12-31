import { ArrowUp, FolderOpen, Loader2, TriangleAlert, X } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import type { EnvironmentDto, WikiDto } from "../../router.ts";
import type { CosSettings } from "../../task/cos-auto-entries.ts";
import { MAX_COS_LIMIT } from "../../task/cos-limit.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

/**
 * 環境の作成・変更で送る値。wikiId が null なら Wiki を使わない（#232）。
 * 作成で wikiId が無ければ、変更で newWiki なら、新しい Wiki を作る。
 */
export type EnvironmentInput = {
  name: string;
  directories: string[];
  /** 環境の目的や扱うテーマ（空欄でもよい）。 */
  description: string;
  cosInstructions?: string;
  cosSettings?: CosSettings;
  wikiId?: string | null;
  newWiki?: boolean;
};

/** 環境の Wiki の選び方。 */
type WikiMode = "new" | "existing" | "none";

/** 環境の操作で開くダイアログ。 */
export type EnvironmentDialog =
  | { kind: "create" }
  | { kind: "settings" | "delete"; environmentId: string };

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
 * ディレクトリの一覧と、追加の欄（パスの入力・フォルダを選ぶダイアログ）。先頭が作業ディレクトリ。
 * 環境の設定と、未所属のスレッドのディレクトリ（#509）で使う。
 */
export const DirectoryList = ({
  directories,
  onChange,
  onPick,
  legend = "ディレクトリ",
  listLabel = "環境のディレクトリ",
  note = (
    <>
      先頭のディレクトリが新しいスレッドの作業ディレクトリになり、残りは追加のディレクトリとして
      Claude Code
      が読み書きできます。作ったスレッドの作業ディレクトリは変わりません。
    </>
  ),
  firstLocked = false,
  additionalOnly = false,
  missing,
  keepOne = false,
  disabled = false,
}: {
  directories: string[];
  /**
   * 一覧を変える。false を返す（か、false で解決する）と、追加の欄の入力を消さずに残す
   * （その場で保存して失敗したとき）。
   */
  onChange: (directories: string[]) => unknown;
  onPick: () => Promise<string | null>;
  legend?: string;
  listLabel?: string;
  note?: ReactNode;
  /** 先頭（作業ディレクトリ）を変えられない（外す・ほかを先頭に移すを出さない。#509）。 */
  firstLocked?: boolean;
  /** 一覧のすべてが追加のディレクトリ（タスクの設定）。 */
  additionalOnly?: boolean;
  /** 見つからないディレクトリ（一覧に印を付ける。#509）。 */
  missing?: ReadonlySet<string> | undefined;
  /** 最後の 1 つは外せない（作業ディレクトリが無くなるので。#509）。 */
  keepOne?: boolean;
  disabled?: boolean;
}) => {
  const [path, setPath] = useState("");
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string>();
  const add = async (value: string) => {
    const trimmed = value.trim();
    if (trimmed === "") return;
    if (directories.includes(trimmed)) {
      setPath("");
      return;
    }
    const saved = await onChange([...directories, trimmed]);
    if (saved !== false) setPath("");
  };
  const removable = (index: number) =>
    !(index === 0 && firstLocked) && !(keepOne && directories.length <= 1);

  return (
    <fieldset
      className="grid min-w-0 grid-cols-1 gap-2 text-sm"
      disabled={disabled}
    >
      <legend className="mb-1 font-medium">
        <span className="flex items-center gap-1.5">
          {legend}
          {note !== undefined && (
            <HelpTooltip label={legend}>{note}</HelpTooltip>
          )}
        </span>
      </legend>
      {directories.length === 0 ? (
        !additionalOnly && (
          <p className="text-muted-foreground text-xs">
            ディレクトリを 1 つ以上追加してください。
          </p>
        )
      ) : (
        <ul aria-label={listLabel} className="grid min-w-0 grid-cols-1 gap-1">
          {directories.map((directory, index) => (
            <li
              key={directory}
              className="flex items-center gap-2 rounded-md border px-2 py-1"
            >
              <span
                className="flex min-w-0 flex-1 flex-col"
                title={directory}
                data-directory={directory}
              >
                <span className="truncate text-sm">
                  {folderName(directory)}
                </span>
                <span className="truncate font-mono text-[10px] text-muted-foreground">
                  {directory}
                </span>
                {missing?.has(directory) === true && (
                  <span className="flex items-center gap-1 text-[10px] text-destructive">
                    <TriangleAlert aria-hidden className="size-3" />
                    見つかりません
                  </span>
                )}
              </span>
              {!additionalOnly &&
                (index === 0 ? (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    作業ディレクトリ
                  </span>
                ) : (
                  !firstLocked && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-6"
                      aria-label={`${directory} を作業ディレクトリにする`}
                      title="作業ディレクトリにする（先頭に移す）"
                      onClick={() =>
                        void onChange([
                          directory,
                          ...directories.filter((d) => d !== directory),
                        ])
                      }
                    >
                      <ArrowUp className="size-3.5" />
                    </Button>
                  )
                ))}
              {removable(index) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-6"
                  aria-label={`${directory} を外す`}
                  title="外す"
                  onClick={() =>
                    void onChange(directories.filter((d) => d !== directory))
                  }
                >
                  <X className="size-3.5" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <input
          className="min-w-0 flex-1 rounded-md border bg-background px-3 py-1.5 font-mono text-xs"
          aria-label="追加するディレクトリのパス"
          placeholder="/Users/me/repo または ~/repo"
          value={path}
          onChange={(event) => setPath(event.target.value)}
          onKeyDown={(event) => {
            // Enter で環境の保存ではなく、ディレクトリの追加にする
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void add(path);
            }
          }}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={path.trim() === ""}
          onClick={() => void add(path)}
        >
          追加
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={picking}
          onClick={async () => {
            setPicking(true);
            setPickError(undefined);
            try {
              const picked = await onPick();
              if (picked !== null) await add(picked);
            } catch (error) {
              setPickError(errorMessage(error));
            } finally {
              setPicking(false);
            }
          }}
        >
          {picking ? <Loader2 className="animate-spin" /> : <FolderOpen />}
          選ぶ
        </Button>
      </div>
      {pickError !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {pickError}
        </p>
      )}
    </fieldset>
  );
};

/** 新しい環境の初期値（サーバの DEFAULT_COS_SETTINGS と同じ）。 */
const INITIAL_COS_SETTINGS: CosSettings = {
  limit: 1,
  worktree: false,
  start: "confirm",
  events: true,
  daily: true,
};

/** 環境を作る・変えるダイアログ。 */
const EnvironmentFormDialog = ({
  open,
  environment,
  wikis,
  defaultDirectory,
  onClose,
  onSubmit,
  onPickDirectory,
}: {
  open: boolean;
  /** 変える環境。無ければ新しく作る。 */
  environment: EnvironmentDto | undefined;
  wikis: WikiDto[];
  /** 新しく作るときに最初から入れておくディレクトリ（起動したディレクトリ）。 */
  defaultDirectory: string | undefined;
  onClose: () => void;
  onSubmit: (input: EnvironmentInput & { wikiName?: string }) => Promise<void>;
  onPickDirectory: () => Promise<string | null>;
}) => {
  const [name, setName] = useState("");
  const [directories, setDirectories] = useState<string[]>([]);
  const [cosInstructions, setCosInstructions] = useState("");
  const [cosSettings, setCosSettings] =
    useState<CosSettings>(INITIAL_COS_SETTINGS);
  const [description, setDescription] = useState("");
  const [wikiMode, setWikiMode] = useState<WikiMode>("new");
  const [wikiId, setWikiId] = useState("");
  const [wikiName, setWikiName] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [prevOpen, setPrevOpen] = useState(open);
  // 開き直すたびに初期値に戻す
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setName(environment?.name ?? "");
      setDirectories(
        environment?.directories ??
          (defaultDirectory === undefined ? [] : [defaultDirectory]),
      );
      setDescription(environment?.description ?? "");
      setCosInstructions(environment?.cosInstructions ?? "");
      setCosSettings(environment?.cosSettings ?? INITIAL_COS_SETTINGS);
      setWikiMode(
        environment === undefined
          ? "new"
          : environment.wikiId === null
            ? "none"
            : "existing",
      );
      setWikiId(environment?.wikiId ?? wikis[0]?.id ?? "");
      setWikiName(environment?.wikiName ?? "");
      setError(undefined);
    }
  }
  const editing = environment !== undefined;
  const useExisting = wikiMode === "existing";
  const chosenWiki = useExisting
    ? wikis.find((wiki) => wiki.id === wikiId)
    : undefined;
  // 変更では、参照する Wiki の名前もここで変えられる
  const renamingWiki = editing && useExisting;
  const valid =
    name.trim() !== "" &&
    directories.length > 0 &&
    (!useExisting || chosenWiki !== undefined) &&
    (!renamingWiki || wikiName.trim() !== "");
  /** 送る Wiki の指定。変更で Wiki を変えなければ何も送らない。 */
  const wikiInput = (): Pick<EnvironmentInput, "wikiId" | "newWiki"> => {
    if (wikiMode === "none") {
      return editing && environment.wikiId === null ? {} : { wikiId: null };
    }
    if (wikiMode === "new") return editing ? { newWiki: true } : {};
    return chosenWiki === undefined ? {} : { wikiId: chosenWiki.id };
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      await onSubmit({
        name: name.trim(),
        directories,
        description: description.trim(),
        cosInstructions: cosInstructions.trim(),
        cosSettings,
        ...wikiInput(),
        ...(renamingWiki ? { wikiName: wikiName.trim() } : {}),
      });
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={editing ? "環境の設定" : "新しい環境"}
      help="環境は、Claude Code が作業するディレクトリと、回答で参照する Wiki（使わないこともできます）の組み合わせです。タスクは 1 つの環境に属します。"
    >
      <form className="grid min-w-0 grid-cols-1 gap-4" onSubmit={submit}>
        <input
          className="rounded-md border bg-background px-3 py-2 text-sm"
          aria-label="環境の名前"
          placeholder="例: monet"
          maxLength={100}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <DirectoryList
          directories={directories}
          onChange={setDirectories}
          onPick={onPickDirectory}
        />
        <div className="grid min-w-0 grid-cols-1 gap-1 text-sm">
          <div className="flex items-center gap-1.5">
            <span className="font-medium">説明（任意）</span>
            <HelpTooltip label="環境の目的">
              環境の目的や扱うテーマ。回答から用語ノートを自動作成するとき、このテーマに沿った語を選びます。
            </HelpTooltip>
          </div>
          <textarea
            className="min-h-16 resize-y rounded-md border bg-background px-3 py-2 text-sm"
            aria-label="環境の説明"
            placeholder="例: 個人情報の取扱いを検討する"
            maxLength={2000}
            rows={3}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">
            CoS の追加指示（任意）
          </summary>
          <textarea
            className="mt-2 w-full resize-y rounded-md border bg-background px-3 py-2"
            aria-label="CoS の追加指示"
            placeholder="例: 期限が近い仕事を優先し、判断が必要な点を先に報告する"
            maxLength={2000}
            rows={3}
            value={cosInstructions}
            onChange={(e) => setCosInstructions(e.target.value)}
          />
        </details>
        <fieldset className="grid min-w-0 grid-cols-1 gap-2 text-sm">
          <legend className="mb-1 font-medium">CoS の委任と報告</legend>
          <div className="flex min-w-0 items-center gap-1.5">
            <label className="flex min-w-0 flex-wrap items-center gap-2">
              作業の開始
              <select
                className="min-w-0 max-w-full rounded-md border bg-background px-2 py-1"
                value={cosSettings.start}
                onChange={(event) =>
                  setCosSettings({
                    ...cosSettings,
                    start:
                      event.target.value === "requested"
                        ? "requested"
                        : "confirm",
                  })
                }
              >
                <option value="confirm">毎回確認する</option>
                <option value="requested">自動</option>
              </select>
            </label>
            <HelpTooltip label="作業の開始">
              「自動」にすると、あなたが CoS
              にはっきり頼んだ作業だけが、推奨アクションで「開始」を押さなくても始まります。質問や相談、CoS
              が足した作業は、これまでどおり確認を待ちます。依頼かどうかは AI
              が判断します。始まるのは、CoS
              の回答が終わり、自動委任と同じ条件（前提タスク・同時実行数・利用枠・作業場所）がそろったときで、それまでは取り消せます。
            </HelpTooltip>
          </div>
          <div className="flex items-center gap-1.5">
            <label className="flex items-center gap-2">
              自動委任の同時実行数
              <select
                className="rounded-md border bg-background px-2 py-1"
                value={cosSettings.limit}
                onChange={(event) =>
                  setCosSettings({
                    ...cosSettings,
                    limit: Number(event.target.value),
                  })
                }
              >
                {Array.from({ length: MAX_COS_LIMIT }, (_, i) => i + 1).map(
                  (n) => (
                    <option key={n} value={n}>
                      {n}件
                    </option>
                  ),
                )}
              </select>
            </label>
            <HelpTooltip label="自動委任の同時実行数">
              この環境で動いている会話がこの数に達している間、自動委任は次の提案を始めずに待ちます。一時停止中の予約が残っているだけの会話は数えません。手動の「開始」は制限しません。Git
              worktree
              を使わない会話は、同じディレクトリでは同時に動きません。monet
              全体で同時に生成できる会話の数にも上限があり、達している間は、この数より少なくても待ちます。
            </HelpTooltip>
          </div>
          <div className="flex items-center gap-1.5">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={cosSettings.worktree}
                onChange={(event) =>
                  setCosSettings({
                    ...cosSettings,
                    worktree: event.target.checked,
                  })
                }
              />
              新しい会話は別の Git worktree で実装
            </label>
            <HelpTooltip label="別の Git worktree で実装">
              CoS の提案ごとの初期値です。提案のカードで変更できます。worktree
              を使う会話は、専用のディレクトリとブランチで並行して作業できます。先頭のディレクトリが
              Git
              のリポジトリでなければ使えません。既存の会話への追加の依頼は、今の作業場所のまま続けます。
            </HelpTooltip>
          </div>
          <div className="flex items-center gap-1.5">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={cosSettings.events}
                onChange={(event) =>
                  setCosSettings({
                    ...cosSettings,
                    events: event.target.checked,
                  })
                }
              />
              依頼先の会話の状況が変わったら自動で報告
            </label>
            <HelpTooltip label="自動の報告">
              CoS
              から依頼した会話の回答の終了・質問・承認待ち・エラーと、利用者以外の操作による「要確認」への変更を、CoS
              の AI
              が確かめて報告します。続けて起きた分は1回にまとめ、1時間に6回までです。読み取りと提案だけを行い、タスクの変更やほかの会話への送信はしません。オフにすると、AI
              を起動せずに記録だけを残します。
            </HelpTooltip>
          </div>
          <div className="flex items-center gap-1.5">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={cosSettings.daily}
                onChange={(event) =>
                  setCosSettings({
                    ...cosSettings,
                    daily: event.target.checked,
                  })
                }
              />
              変わったタスクを1日1回まとめて報告
            </label>
            <HelpTooltip label="1日1回の報告">
              「依頼先の会話の状況が変わったら自動で報告」は、対応が要りそうな出来事をその都度知らせます。こちらは、外部の更新や
              AI
              の作業で変わった状態・進捗メモ・完了期限と新しいタスクを、決めた時刻に1回だけまとめて知らせます。あなたが画面で変えたものは含めず、変化がない日は
              AI
              を起動しません。時刻と全体のオン・オフは「一般」の設定で変えます。オフの間の変化は記録しません。
            </HelpTooltip>
          </div>
        </fieldset>
        <fieldset className="grid min-w-0 grid-cols-1 gap-2 text-sm">
          <legend className="mb-1 font-medium">
            <span className="flex items-center gap-1.5">
              Wiki
              <HelpTooltip label="環境の Wiki">
                {wikiMode === "none"
                  ? editing && environment.wikiId !== null
                    ? "環境のタスクのスレッドは、Wiki を参照せず、用語ノートも作りません。今の Wiki とノートは消えずに残り、あとで選び直せます。"
                    : "環境のタスクのスレッドは、Wiki を参照せず、用語ノートも作りません。あとから Wiki を使うように変えられます。"
                  : "環境のタスクのスレッドは、この Wiki のノートを回答の参照資料に使い、用語ノートもこの Wiki に作ります。同じ Wiki をほかの環境と共有することもできます。"}
              </HelpTooltip>
            </span>
          </legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="environment-wiki"
              checked={wikiMode === "new"}
              onChange={() => setWikiMode("new")}
            />
            新しい Wiki を作る
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="environment-wiki"
              checked={useExisting}
              disabled={wikis.length === 0}
              onChange={() => {
                setWikiMode("existing");
                const id = wikis.some((wiki) => wiki.id === wikiId)
                  ? wikiId
                  : (wikis[0]?.id ?? "");
                setWikiId(id);
                setWikiName(wikis.find((wiki) => wiki.id === id)?.name ?? "");
              }}
            />
            既存の Wiki を使う
            {wikis.length === 0 && (
              <span className="text-muted-foreground text-xs">
                （まだ Wiki がありません）
              </span>
            )}
          </label>
          {useExisting && (
            <select
              className="ml-6 rounded-md border bg-background px-2 py-1.5"
              aria-label="参照する Wiki"
              value={wikiId}
              onChange={(event) => {
                setWikiId(event.target.value);
                setWikiName(
                  wikis.find((wiki) => wiki.id === event.target.value)?.name ??
                    "",
                );
              }}
            >
              {wikis.map((wiki) => (
                <option key={wiki.id} value={wiki.id}>
                  {wiki.name}
                </option>
              ))}
            </select>
          )}
          {renamingWiki && (
            <input
              className="ml-6 rounded-md border bg-background px-3 py-1.5 text-sm"
              aria-label="Wiki の名前"
              maxLength={100}
              value={wikiName}
              onChange={(event) => setWikiName(event.target.value)}
            />
          )}
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="environment-wiki"
              checked={wikiMode === "none"}
              onChange={() => setWikiMode("none")}
            />
            Wiki を使わない
          </label>
        </fieldset>
        {error !== undefined && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            キャンセル
          </Button>
          <Button type="submit" disabled={!valid || saving}>
            {editing ? "保存" : "作成"}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
};

/** 環境の作成・設定・削除のダイアログ。 */
export const EnvironmentDialogs = ({
  dialog,
  onClose,
  environments,
  wikis,
  defaultDirectory,
  onCreate,
  onUpdate,
  onRenameWiki,
  onDelete,
  onPickDirectory,
}: {
  dialog: EnvironmentDialog | undefined;
  onClose: () => void;
  environments: EnvironmentDto[];
  wikis: WikiDto[];
  defaultDirectory: string | undefined;
  onCreate: (input: EnvironmentInput) => Promise<void>;
  onUpdate: (environmentId: string, input: EnvironmentInput) => Promise<void>;
  onRenameWiki: (wikiId: string, name: string) => Promise<void>;
  onDelete: (environmentId: string) => Promise<void>;
  onPickDirectory: () => Promise<string | null>;
}) => {
  const current =
    dialog === undefined || dialog.kind === "create"
      ? undefined
      : environments.find((e) => e.id === dialog.environmentId);
  const wikiShared =
    current !== undefined &&
    current.wikiId !== null &&
    environments.some(
      (e) => e.id !== current.id && e.wikiId === current.wikiId,
    );

  return (
    <>
      <EnvironmentFormDialog
        open={
          dialog?.kind === "create" ||
          (dialog?.kind === "settings" && current !== undefined)
        }
        environment={dialog?.kind === "settings" ? current : undefined}
        wikis={wikis}
        defaultDirectory={defaultDirectory}
        onClose={onClose}
        onPickDirectory={onPickDirectory}
        onSubmit={async ({ wikiName, ...input }) => {
          if (dialog?.kind === "settings" && current !== undefined) {
            await onUpdate(current.id, input);
            const wikiId =
              input.wikiId === undefined ? current.wikiId : input.wikiId;
            const before = wikis.find((wiki) => wiki.id === wikiId)?.name;
            if (
              wikiId !== null &&
              wikiName !== undefined &&
              wikiName !== before
            ) {
              await onRenameWiki(wikiId, wikiName);
            }
          } else {
            await onCreate(input);
          }
        }}
      />
      <Dialog
        open={dialog?.kind === "delete"}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={
          current !== undefined && current.taskCount > 0
            ? "この環境は削除できません"
            : "環境を削除しますか？"
        }
        description={
          current === undefined
            ? ""
            : current.taskCount > 0
              ? `「${current.name}」には ${current.taskCount} 件のタスクがあります。タスクを別の環境に移すか、削除してから削除してください。`
              : `「${current.name}」を削除します。ディレクトリの中身は消えません。monet内のクラウドスレッドの登録と送信記録は削除されます（クラウド側のセッションや実行は変更されません）。${
                  current.wikiName === null
                    ? ""
                    : wikiShared
                      ? `Wiki「${current.wikiName}」はほかの環境でも使っているので残ります。`
                      : `Wiki「${current.wikiName}」とそのノートも削除されます。`
                }`
        }
      >
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {current !== undefined && current.taskCount > 0
              ? "閉じる"
              : "キャンセル"}
          </Button>
          {current !== undefined && current.taskCount === 0 && (
            <Button
              variant="destructive"
              onClick={async () => {
                await onDelete(current.id);
                onClose();
              }}
            >
              削除
            </Button>
          )}
        </DialogFooter>
      </Dialog>
    </>
  );
};
