import { useEffect, useState } from "react";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";

type API = ApiClient["evaluationSets"];
type Mode = "import" | "export";
type Preview = Awaited<ReturnType<API["previewFolder"]>>;
const labels = { add: "追加", update: "変更", delete: "削除" } as const;
const action = { import: "読み込み（更新）", export: "書き出し" } as const;

export function EvaluationFolderTransfer({
  api,
  environmentId,
  disabled,
  onChanged,
}: {
  api: API;
  environmentId: string;
  disabled: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [directory, setDirectory] = useState("");
  const [configured, setConfigured] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState("");
  const [preview, setPreview] = useState<{ mode: Mode; value: Preview }>();
  useEffect(() => {
    if (!open) return;
    let active = true;
    setBusy(true);
    setError("");
    setOutcome("");
    setPreview(undefined);
    void api
      .folder({ environmentId })
      .then((path) => {
        if (!active) return;
        setConfigured(path);
        setDirectory(path ?? "");
      })
      .catch((cause) => {
        if (active)
          setError(
            cause instanceof Error
              ? cause.message
              : "評価フォルダを取得できません。",
          );
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [open, api, environmentId]);
  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setOutcome("");
    try {
      await fn();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "評価フォルダを処理できません。",
      );
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    attempt(async () => {
      const path = await api.configureFolder({
        environmentId,
        directory: directory.trim(),
      });
      setConfigured(path);
      setDirectory(path ?? "");
      setPreview(undefined);
    });
  const prepare = (mode: Mode) =>
    attempt(async () => {
      setPreview(undefined);
      setPreview({
        mode,
        value: await api.previewFolder({ environmentId, mode }),
      });
    });
  const apply = () =>
    attempt(async () => {
      if (!preview || preview.value.conflicts.length) return;
      const changes = await api.applyFolder({
        environmentId,
        mode: preview.mode,
        fingerprint: preview.value.fingerprint,
      });
      setOutcome(
        `${action[preview.mode]}しました（${changes.length}件の変更）。`,
      );
      setPreview(undefined);
      onChanged();
    });
  const saved = configured !== null && directory === configured;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) setOpen(next);
      }}
      title="評価データフォルダ"
      description="ローカルフォルダに評価の定義を読み込み・書き出しします。"
      trigger={
        <Button variant="outline" disabled={disabled}>
          評価フォルダ
        </Button>
      }
    >
      <div className="grid gap-3">
        <label className="grid gap-1 text-sm">
          評価データディレクトリ（絶対パス）
          <input
            className="min-w-0 rounded-md border bg-background p-2 font-mono text-sm"
            value={directory}
            disabled={busy}
            onChange={(e) => {
              setDirectory(e.target.value);
              setPreview(undefined);
            }}
          />
        </label>
        <Button
          variant="outline"
          disabled={busy || !directory.trim() || saved}
          onClick={() => void save()}
        >
          フォルダを設定
        </Button>
        <p className="text-sm text-muted-foreground">
          Git のコミットや同期は普段の Git
          ツールで行ってください。会話に実名や社内情報が残ることがあるため、公開前に必ず内容を確認してください。
        </p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={busy || !saved}
            onClick={() => void prepare("import")}
          >
            読み込み（更新）
          </Button>
          <Button
            variant="outline"
            disabled={busy || !saved}
            onClick={() => void prepare("export")}
          >
            書き出し
          </Button>
        </div>
        {preview && (
          <div className="grid gap-2 rounded-md border p-3">
            <h3 className="font-medium">{action[preview.mode]}の確認</h3>
            {preview.value.conflicts.length > 0 ? (
              <>
                <p role="alert" className="text-sm text-destructive">
                  外部ファイルと monet
                  の変更が競合しています。変更を確認してからやり直してください。
                </p>
                <ul className="max-h-48 overflow-auto text-sm">
                  {preview.value.conflicts.map((path) => (
                    <li className="break-all" key={path}>
                      {path}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <p className="text-sm">
                  {preview.value.changes.length}件の変更
                  {preview.value.changes.length === 0 ? "（変更なし）" : ""}
                </p>
                <ul className="max-h-48 overflow-auto text-sm">
                  {preview.value.changes.map(({ path, action: kind }) => (
                    <li className="break-all" key={path}>
                      {labels[kind]}: {path}
                    </li>
                  ))}
                </ul>
                {preview.value.changes.some(
                  (item) => item.action === "delete",
                ) && (
                  <p className="text-sm text-destructive">
                    削除した評価の既存実行履歴は残ります。
                  </p>
                )}
                <Button disabled={busy} onClick={() => void apply()}>
                  確認して{action[preview.mode]}
                </Button>
              </>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        {outcome && (
          <p role="status" className="text-sm">
            {outcome}
          </p>
        )}
        {busy && (
          <p role="status" className="text-sm">
            処理中…
          </p>
        )}
      </div>
    </Dialog>
  );
}
