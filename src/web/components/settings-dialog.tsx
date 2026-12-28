import { FolderOpen } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ClaudeStatus } from "../../claude/status.ts";
import type { AutoBackupStatus } from "../../db/backup.ts";
import type { EnvironmentDto } from "../../router.ts";
import { relatedLinkPatterns } from "../../task/related-link-patterns.ts";
import type { TaskEventSettings } from "../../task/task-events.ts";
import type { ApiClient } from "../lib/orpc.ts";
import type { Theme } from "../lib/theme.ts";
import { ChromeExtensionSettings } from "./chrome-extension.tsx";
import { RecommendationModelSettings } from "./recommendation-model-settings.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

const THEMES: { value: Theme; label: string }[] = [
  { value: "light", label: "ライト" },
  { value: "dark", label: "ダーク" },
  { value: "system", label: "OS の設定に合わせる" },
];

/** Claude Code の情報（バージョン・契約プラン）。 */
const ClaudeInfo = ({ claude }: { claude: ClaudeStatus | undefined }) => {
  if (claude === undefined || claude.state === "checking") {
    return <p className="text-muted-foreground">Claude Code を確認中…</p>;
  }
  if (claude.state === "not_installed") {
    return (
      <p className="text-destructive" role="alert">
        {claude.message}
      </p>
    );
  }
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      <dt className="text-muted-foreground">バージョン</dt>
      <dd>{claude.version ?? "不明"}</dd>
      {claude.state === "ready" ? (
        <>
          <dt className="text-muted-foreground">契約プラン</dt>
          <dd>{claude.account.subscriptionType || "不明"}</dd>
        </>
      ) : (
        <>
          <dt className="text-muted-foreground">状態</dt>
          <dd className="text-destructive">{claude.message}</dd>
        </>
      )}
    </dl>
  );
};

/**
 * タスク管理スレッド（#313）。有効にすると、タスクの状態・進捗メモが変わるたびに、
 * 専用のスレッドへイベントを Claude Code の入力として自動で送る。
 */
const TaskEventsSection = ({
  api,
  open,
}: {
  api: ApiClient;
  open: boolean;
}) => {
  const [settings, setSettings] = useState<TaskEventSettings>();
  const [skill, setSkill] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const skillId = useId();
  const helpId = useId();
  /** 変更した回数。読み込み中に変更したら、読み込んだ（古い）値で上書きしない。 */
  const changes = useRef(0);
  useEffect(() => {
    if (!open) return;
    setError(undefined);
    const started = changes.current;
    api.taskEvents
      .get()
      .then((loaded) => {
        if (changes.current !== started) return;
        setSettings(loaded);
        setSkill(loaded.skill ?? "");
      })
      .catch(() => setError("設定を読み込めませんでした。"));
  }, [api, open]);
  const update = async (input: { enabled?: boolean; skill?: string }) => {
    changes.current += 1;
    setError(undefined);
    setSaving(true);
    const previous = settings;
    // チェックはすぐ反映し、保存できなければ戻す
    const { enabled } = input;
    if (enabled !== undefined) {
      setSettings((current) =>
        current === undefined ? current : { ...current, enabled },
      );
    }
    try {
      const saved = await api.taskEvents.update(input);
      setSettings(saved);
      setSkill(saved.skill ?? "");
    } catch {
      setSettings(previous);
      setError(
        input.skill === undefined
          ? "設定を保存できませんでした。"
          : "スキル名に使えない文字があります（英数字と _ . : - が使えます）。",
      );
    } finally {
      setSaving(false);
    }
  };
  const saveSkill = () => {
    if (settings === undefined || skill.trim() === (settings.skill ?? "")) {
      return;
    }
    void update({ skill: skill.trim() });
  };
  return (
    <section aria-label="タスク管理スレッド" className="grid gap-2 text-sm">
      <div className="flex items-center gap-1.5">
        <h3 className="font-medium">タスク管理スレッド</h3>
        <HelpTooltip label="タスク管理スレッド" descriptionId={helpId}>
          {[
            "タスクの状態・進捗メモを保存するたびに、変更の前後の値を、そのタスクのタスク管理スレッドへ Claude Code の入力として自動で送ります（タスク画面・カンバン・コマンドパレット・MCP のどれから変えても送ります）。",
            "タスク管理スレッドはタスクごとに作り、タスクの概要の「タスク管理スレッドを開く」から開けます。",
            "Claude Code の UserPromptSubmit フックや、下のスキルで後処理できます。",
          ].join("")}
        </HelpTooltip>
      </div>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={settings?.enabled ?? false}
          disabled={settings === undefined}
          aria-describedby={helpId}
          onChange={(event) => void update({ enabled: event.target.checked })}
        />
        タスクの更新イベントを送る
      </label>
      <label htmlFor={skillId} className="grid gap-1">
        <span>呼び出すスキル（任意）</span>
        <input
          id={skillId}
          className="rounded-md border bg-background px-2 py-1"
          placeholder="例: task-sync（/task-sync で呼び出します）"
          value={skill}
          disabled={settings === undefined || saving}
          onChange={(event) => setSkill(event.target.value)}
          onBlur={saveSkill}
          onKeyDown={(event) => {
            if (event.key === "Enter") saveSkill();
          }}
        />
      </label>
      {error !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </section>
  );
};

const BooleanSettings = ({
  api,
  heading,
  label,
  help,
  read,
  write,
  open,
}: {
  api: ApiClient;
  heading: string;
  label: string;
  help: string;
  read: "startGoalOnCreate" | "preventIdleSleep";
  write: "setStartGoalOnCreate" | "setPreventIdleSleep";
  open: boolean;
}) => {
  const [enabled, setEnabled] = useState<boolean>();
  const [error, setError] = useState<string>();
  const helpId = useId();
  /** 変更した回数。読み込み中に変更したら、読み込んだ（古い）値で上書きしない。 */
  const changes = useRef(0);
  useEffect(() => {
    if (!open) return;
    setError(undefined);
    const started = changes.current;
    api.preferences[read]()
      .then((loaded) => {
        if (changes.current === started) setEnabled(loaded);
      })
      .catch(() => setError("設定を読み込めませんでした。"));
  }, [api, open, read]);
  return (
    <section aria-label={heading} className="grid gap-2 text-sm">
      <h3 className="font-medium">{heading}</h3>
      <div className="flex items-center gap-1.5">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={enabled ?? false}
            disabled={enabled === undefined}
            aria-describedby={helpId}
            onChange={(event) => {
              const next = event.target.checked;
              const previous = enabled;
              changes.current += 1;
              setEnabled(next);
              setError(undefined);
              api.preferences[write]({ enabled: next }).catch(() => {
                setEnabled(previous);
                setError("設定を保存できませんでした。");
              });
            }}
          />
          {label}
        </label>
        <HelpTooltip label={label} descriptionId={helpId}>
          {help}
        </HelpTooltip>
      </div>
      {error !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </section>
  );
};

const RelatedLinkPatternsSettings = ({
  api,
  saved,
  onSaved,
}: {
  api: ApiClient;
  saved: string[] | null | undefined;
  onSaved: (patterns: string[]) => void;
}) => {
  const id = useId();
  const hintId = useId();
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const initial = saved?.join("\n") ?? "";
  const value = draft ?? initial;
  const save = async () => {
    const parsed = relatedLinkPatterns.safeParse(
      value
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    );
    if (!parsed.success) {
      setError("各行に http または https で始まる URL を入力してください。");
      return;
    }
    setError(undefined);
    setSaving(true);
    try {
      const patterns = await api.preferences.setRelatedLinkPatterns({
        patterns: parsed.data,
      });
      onSaved(patterns);
      setDraft(undefined);
    } catch {
      setError("設定を保存できませんでした。");
    } finally {
      setSaving(false);
    }
  };
  return (
    <section aria-label="関連リンクの折りたたみ" className="grid gap-2 text-sm">
      <div className="flex items-center gap-1.5">
        <label htmlFor={id} className="font-medium">
          関連リンクを折りたたむ URL パターン
        </label>
        <HelpTooltip
          label="関連リンクを折りたたむ URL パターン"
          descriptionId={hintId}
        >
          1 行に 1 件。* は任意の文字列に一致します。# を省くと同じ URL
          の行リンクなども対象になります。
        </HelpTooltip>
      </div>
      <textarea
        id={id}
        aria-describedby={hintId}
        className="min-h-16 resize-y rounded-md border bg-background px-3 py-2"
        rows={2}
        placeholder="https://scrapbox.io/プロジェクト/TODO"
        value={value}
        disabled={saved == null || saving}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(undefined);
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-self-start"
        disabled={saved == null || saving || value === initial}
        onClick={() => void save()}
      >
        URL パターンを保存
      </Button>
      {(error !== undefined || saved === null) && (
        <p role="alert" className="text-destructive text-xs">
          {error ?? "設定を読み込めませんでした。"}
        </p>
      )}
    </section>
  );
};

const DefaultAutoCompactionSettings = ({
  api,
  open,
}: {
  api: ApiClient;
  open: boolean;
}) => {
  const [enabled, setEnabled] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const helpId = useId();
  const label = "新しい Claude Code の会話で自動コンパクションを有効にする";
  useEffect(() => {
    if (!open) return;
    let active = true;
    setEnabled(undefined);
    setError(undefined);
    api.preferences.defaultAutoCompaction().then(
      (loaded) => {
        if (active) setEnabled(loaded);
      },
      () => {
        if (active) setError("設定を読み込めませんでした。");
      },
    );
    return () => {
      active = false;
    };
  }, [api, open]);

  const save = async (next: boolean) => {
    const previous = enabled;
    setEnabled(next);
    setSaving(true);
    setError(undefined);
    try {
      await api.preferences.setDefaultAutoCompaction({ enabled: next });
    } catch {
      setEnabled(previous);
      setError("設定を保存できませんでした。");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex items-center gap-1.5">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={enabled ?? false}
            disabled={enabled === undefined || saving}
            aria-describedby={helpId}
            onChange={(event) => void save(event.target.checked)}
          />
          {label}
        </label>
        <HelpTooltip label={label} descriptionId={helpId}>
          新しい Claude Code
          の会話で、キャッシュ切れの5分前に自動でコンパクションします。会話の操作メニューで個別に変更できます。
        </HelpTooltip>
      </div>
      {error !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </>
  );
};

const UnassignedEnvironmentSettings = ({
  api,
  open,
  environments,
}: {
  api: ApiClient;
  open: boolean;
  environments: readonly EnvironmentDto[];
}) => {
  const [environmentId, setEnvironmentId] = useState<string | null>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const id = useId();
  const helpId = useId();
  const label = "タスク未所属スレッドのデフォルト環境";
  useEffect(() => {
    if (!open) return;
    let active = true;
    setEnvironmentId(undefined);
    setError(undefined);
    api.preferences.defaultUnassignedEnvironment().then(
      (loaded) => {
        if (active) setEnvironmentId(loaded);
      },
      () => {
        if (active) setError("設定を読み込めませんでした。");
      },
    );
    return () => {
      active = false;
    };
  }, [api, open]);

  const save = async (next: string | null) => {
    const previous = environmentId;
    setEnvironmentId(next);
    setSaving(true);
    setError(undefined);
    try {
      await api.preferences.setDefaultUnassignedEnvironment({
        environmentId: next,
      });
    } catch {
      setEnvironmentId(previous);
      setError("設定を保存できませんでした。");
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="grid gap-2 text-sm">
      <div className="flex items-center gap-1.5">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        <HelpTooltip label={label} descriptionId={helpId}>
          新しく作るタスク未所属のスレッドに適用します。会話の入力欄付近から環境を個別に選べます。
        </HelpTooltip>
      </div>
      <select
        id={id}
        className="w-full rounded-md border bg-background px-2 py-1"
        aria-describedby={helpId}
        disabled={environmentId === undefined || saving}
        value={environmentId ?? ""}
        onChange={(event) => void save(event.target.value || null)}
      >
        <option value="">環境なし</option>
        {environments.map((environment) => (
          <option key={environment.id} value={environment.id}>
            {environment.name}
          </option>
        ))}
      </select>
      {error !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </section>
  );
};

/**
 * 自動バックアップ（#649）。Monet の SQLite データを 1 日 1 回バックアップし、直近 7 世代を保持する。
 */
const AutoBackupSection = ({
  api,
  open,
}: {
  api: ApiClient;
  open: boolean;
}) => {
  const [status, setStatus] = useState<AutoBackupStatus>();
  const [directoryDraft, setDirectoryDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string>();
  const directoryId = useId();
  const helpId = useId();
  const changes = useRef(0);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(undefined);
    const started = changes.current;
    api.backup
      .status()
      .then((loaded) => {
        if (!active || changes.current !== started) return;
        setStatus(loaded);
        setDirectoryDraft(loaded.directory ?? "");
      })
      .catch(() => {
        if (active) setError("バックアップの設定を読み込めませんでした。");
      });
    return () => {
      active = false;
    };
  }, [api, open]);

  const applyUpdate = async (input: {
    enabled?: boolean;
    directory?: string | null;
  }) => {
    changes.current += 1;
    setError(undefined);
    setSaving(true);
    const previous = status;
    if (input.enabled !== undefined) {
      const nextEnabled = input.enabled;
      setStatus((current) =>
        current === undefined ? current : { ...current, enabled: nextEnabled },
      );
    }
    try {
      const updated = await api.backup.update(input);
      setStatus(updated);
      setDirectoryDraft(updated.directory ?? "");
    } catch (failure) {
      setStatus(previous);
      setError(
        failure instanceof Error && failure.message !== ""
          ? failure.message
          : "バックアップの設定を保存できませんでした。",
      );
    } finally {
      setSaving(false);
    }
  };

  const runNow = async () => {
    changes.current += 1;
    setError(undefined);
    setSaving(true);
    try {
      const updated = await api.backup.runNow();
      setStatus(updated);
    } catch (failure) {
      setError(
        failure instanceof Error && failure.message !== ""
          ? failure.message
          : "バックアップを作成できませんでした。",
      );
    } finally {
      setSaving(false);
    }
  };

  const pickFolder = async () => {
    setPicking(true);
    setError(undefined);
    try {
      const { path } = await api.system.pickDirectory();
      if (path !== null) {
        setDirectoryDraft(path);
        await applyUpdate({ directory: path });
      }
    } catch {
      setError(
        "フォルダ選択ダイアログを開けませんでした。保存先のパスを直接入力してください。",
      );
    } finally {
      setPicking(false);
    }
  };

  const savedDirectory = status?.directory ?? "";
  const directoryDirty = directoryDraft.trim() !== savedDirectory;

  return (
    <section aria-label="自動バックアップ" className="grid gap-2 text-sm">
      <div className="flex items-center gap-1.5">
        <h3 className="font-medium">自動バックアップ</h3>
        <HelpTooltip label="自動バックアップ" descriptionId={helpId}>
          有効にすると、Monet の起動中に 1 日 1 回 SQLite
          データ（タスク・会話履歴・Wiki
          ノート・設定など）をバックアップし、直近 {status?.retentionCount ?? 7}{" "}
          世代を保持します。未実行のまま Monet
          を終了していた場合は、次回起動時に 1
          回作成します。復元手順と各エージェントのセッションの扱いは README
          を参照してください。
        </HelpTooltip>
      </div>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={status?.enabled ?? false}
          disabled={status === undefined || saving}
          aria-describedby={helpId}
          onChange={(event) =>
            void applyUpdate({ enabled: event.target.checked })
          }
        />
        自動バックアップを有効にする
      </label>
      <div className="grid gap-1">
        <label htmlFor={directoryId} className="text-xs text-muted-foreground">
          保存先フォルダ（空欄で初期値を使用）
        </label>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            id={directoryId}
            aria-label="バックアップの保存先"
            className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 font-mono text-xs"
            placeholder={status?.defaultDirectory ?? ""}
            value={directoryDraft}
            disabled={status === undefined || saving || picking}
            onChange={(event) => {
              setDirectoryDraft(event.target.value);
              setError(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && directoryDirty) {
                event.preventDefault();
                void applyUpdate({ directory: directoryDraft });
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={status === undefined || saving || picking}
            onClick={() => void pickFolder()}
          >
            <FolderOpen className="size-3.5" aria-hidden />
            選択
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={status === undefined || saving || !directoryDirty}
            onClick={() => void applyUpdate({ directory: directoryDraft })}
          >
            保存先を変更
          </Button>
          {status?.directory !== null && status !== undefined && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => void applyUpdate({ directory: null })}
            >
              初期値に戻す
            </Button>
          )}
        </div>
      </div>
      {status !== undefined && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
          <dt className="text-muted-foreground">保存先</dt>
          <dd className="break-all font-mono">{status.resolvedDirectory}</dd>
          <dt className="text-muted-foreground">前回の成功</dt>
          <dd>
            {status.lastSuccessAt === null
              ? "まだ作成されていません"
              : new Date(status.lastSuccessAt).toLocaleString("ja-JP")}
          </dd>
        </dl>
      )}
      {status?.lastError !== null && status !== undefined && (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-destructive text-xs"
        >
          <p className="font-medium">
            前回のバックアップに失敗しました（
            {new Date(status.lastError.at).toLocaleString("ja-JP")}）
          </p>
          <p className="mt-0.5 break-all">{status.lastError.message}</p>
        </div>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={status === undefined || saving || status.running}
          onClick={() => void runNow()}
        >
          {saving || status?.running
            ? "バックアップを作成中…"
            : "今すぐバックアップ"}
        </Button>
      </div>
    </section>
  );
};

/**
 * 設定の「一般」。monet と Claude Code の情報を確認し、テーマを切り替える。タスク管理スレッド（#313）も設定する。
 * 会話を開いたまま重ねて開き、閉じると元の画面に戻る。テーマはすぐ反映し、次回の起動でも使う。
 */
export const GeneralSettingsDialog = ({
  open,
  onClose,
  version,
  claude,
  theme,
  onThemeChange,
  relatedLinkPatterns: linkPatterns,
  onRelatedLinkPatternsChange,
  environments,
  canManageChromeExtension,
  api,
}: {
  open: boolean;
  onClose: () => void;
  version: string | undefined;
  claude: ClaudeStatus | undefined;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  relatedLinkPatterns: string[] | null | undefined;
  onRelatedLinkPatternsChange: (patterns: string[]) => void;
  environments: readonly EnvironmentDto[];
  /** この PC の画面か。LAN 接続では Chrome 拡張の欄を出さない。 */
  canManageChromeExtension: boolean;
  api: ApiClient;
}) => (
  <Dialog
    open={open}
    onOpenChange={(next) => {
      if (!next) onClose();
    }}
    title="一般"
  >
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 text-sm">
      <dt className="text-muted-foreground">monet バージョン</dt>
      <dd>{version ?? "確認中…"}</dd>
    </dl>
    <section aria-label="Claude Code" className="grid gap-2 text-sm">
      <h3 className="font-medium">Claude Code</h3>
      <ClaudeInfo claude={claude} />
    </section>
    <fieldset className="grid gap-2 text-sm">
      <legend className="mb-1 font-medium">テーマ</legend>
      {THEMES.map((option) => (
        <label key={option.value} className="flex items-center gap-2">
          <input
            type="radio"
            name="theme"
            value={option.value}
            checked={theme === option.value}
            onChange={() => onThemeChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
    {canManageChromeExtension && (
      <ChromeExtensionSettings api={api} open={open} />
    )}
    <RecommendationModelSettings api={api} claude={claude} />
    <DefaultAutoCompactionSettings api={api} open={open} />
    <RelatedLinkPatternsSettings
      api={api}
      saved={linkPatterns}
      onSaved={onRelatedLinkPatternsChange}
    />
    <UnassignedEnvironmentSettings
      api={api}
      open={open}
      environments={environments}
    />
    <BooleanSettings
      api={api}
      open={open}
      heading="タスクの作成"
      label="タスク作成時に作業を開始"
      help="タスクを作成すると、自動で推奨アクションを作り、その 1 件目を新しいスレッドで実行します（画面・MCP・URL 自動入力のどれから作っても動きます）。"
      read="startGoalOnCreate"
      write="setStartGoalOnCreate"
    />
    <BooleanSettings
      api={api}
      open={open}
      heading="スリープ（macOS）"
      label="回答の生成中は Mac のスリープを防ぐ"
      help="承認や質問への回答を待つ間も含め、生成中の会話がある間はアイドルスリープを防ぎます。画面の消灯や、ノート PC の蓋を閉じたときのスリープは防げません。"
      read="preventIdleSleep"
      write="setPreventIdleSleep"
    />
    <TaskEventsSection api={api} open={open} />
    <AutoBackupSection api={api} open={open} />
    <DialogFooter>
      <Button variant="outline" onClick={onClose}>
        閉じる
      </Button>
    </DialogFooter>
  </Dialog>
);
