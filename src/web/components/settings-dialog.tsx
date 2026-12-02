import { useEffect, useId, useState } from "react";
import type { ClaudeStatus } from "../../claude/status.ts";
import type { TaskEventSettings } from "../../task/task-events.ts";
import type { ApiClient } from "../lib/orpc.ts";
import type { Theme } from "../lib/theme.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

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
 * タスク管理スレッド（#313）。有効にすると、タスクの状態・進捗メモ・ゴールが変わるたびに、
 * 専用のスレッドへイベントを Claude Code の入力として自動で送る。
 */
const TaskEventsSection = ({
  api,
  open,
  onOpenChat,
}: {
  api: ApiClient;
  open: boolean;
  onOpenChat: (chatId: string) => void;
}) => {
  const [settings, setSettings] = useState<TaskEventSettings>();
  const [skill, setSkill] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const skillId = useId();
  const helpId = useId();
  useEffect(() => {
    if (!open) return;
    setError(undefined);
    api.taskEvents
      .get()
      .then((loaded) => {
        setSettings(loaded);
        setSkill(loaded.skill ?? "");
      })
      .catch(() => setError("設定を読み込めませんでした。"));
  }, [api, open]);
  const update = async (input: { enabled?: boolean; skill?: string }) => {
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
      <h3 className="font-medium">タスク管理スレッド</h3>
      <p id={helpId} className="text-muted-foreground text-xs">
        {[
          "タスクの状態・進捗メモ・ゴールを保存するたびに、変更の前後の値を、そのタスクのタスク管理スレッドへ Claude Code の入力として自動で送ります（タスク画面・カンバン・コマンドパレット・MCP・ゴールの実行のどれから変えても送ります）。",
          "タスク管理スレッドはタスクごとに作り、タスクの概要の「タスク管理スレッドを開く」から開けます。",
          "Claude Code の UserPromptSubmit フックや、下のスキルで後処理できます。",
        ].join("")}
      </p>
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
      {/* 以前（#313）の全タスク共通のスレッド。履歴として残し、新しいイベントは送らない（#391） */}
      {settings?.chatId != null && (
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (settings.chatId !== null) onOpenChat(settings.chatId);
            }}
          >
            以前の共通のスレッドを開く
          </Button>
        </div>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </section>
  );
};

/**
 * 「タスク作成時に作業を開始」（#402）。オンなら、作成ダイアログでゴール付きのタスクを作った直後に、
 * そのタスクのスレッドを 1 本作ってゴールの実行（/goal）を始める。
 */
const StartGoalOnCreateSettings = ({
  api,
  open,
}: {
  api: ApiClient;
  open: boolean;
}) => {
  const [enabled, setEnabled] = useState<boolean>();
  const [error, setError] = useState<string>();
  const helpId = useId();
  useEffect(() => {
    if (!open) return;
    setError(undefined);
    api.preferences
      .startGoalOnCreate()
      .then(setEnabled)
      .catch(() => setError("設定を読み込めませんでした。"));
  }, [api, open]);
  return (
    <section aria-label="タスクの作成" className="grid gap-2 text-sm">
      <h3 className="font-medium">タスクの作成</h3>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={enabled ?? false}
          disabled={enabled === undefined}
          aria-describedby={helpId}
          onChange={(event) => {
            const next = event.target.checked;
            const previous = enabled;
            setEnabled(next);
            setError(undefined);
            api.preferences
              .setStartGoalOnCreate({ enabled: next })
              .catch(() => {
                setEnabled(previous);
                setError("設定を保存できませんでした。");
              });
          }}
        />
        <span className="grid gap-0.5">
          タスク作成時に作業を開始
          <span id={helpId} className="text-muted-foreground text-xs">
            作成ダイアログでゴール付きのタスクを作ると、そのタスクのスレッドを作り、ゴールに向けて
            Claude Code
            が作業を始めます（ゴールの「実行」と同じ）。ゴールが空ならタスクだけを作ります。
          </span>
        </span>
      </label>
      {error !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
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
  api,
  onOpenChat,
}: {
  open: boolean;
  onClose: () => void;
  version: string | undefined;
  claude: ClaudeStatus | undefined;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  api: ApiClient;
  /** タスク管理スレッドを開く（#313）。 */
  onOpenChat: (chatId: string) => void;
}) => (
  <Dialog
    open={open}
    onOpenChange={(next) => {
      if (!next) onClose();
    }}
    title="一般"
    description="monet 全体の設定です。"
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
    <StartGoalOnCreateSettings api={api} open={open} />
    <TaskEventsSection api={api} open={open} onOpenChat={onOpenChat} />
    <DialogFooter>
      <Button variant="outline" onClick={onClose}>
        閉じる
      </Button>
    </DialogFooter>
  </Dialog>
);
