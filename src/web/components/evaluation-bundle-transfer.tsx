import { useState } from "react";
import {
  type EvaluationBundle,
  evaluationBundleFromFiles,
  evaluationBundleZip,
  MAX_EVALUATION_BUNDLE_BYTES,
  parseEvaluationBundleZip,
} from "../../chat/evaluation-bundle.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";

type SetsApi = ApiClient["evaluationSets"];
const failed = (error: unknown) =>
  error instanceof Error
    ? error.message.slice(0, 500)
    : "評価セットを処理できませんでした。";

export const EvaluationBundleExport = ({
  api,
  id,
  environmentId,
  disabled,
}: {
  api: SetsApi;
  id: string;
  environmentId: string | null;
  disabled: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const download = async () => {
    setBusy(true);
    setError("");
    try {
      const bundle = await api.exportBundle({ id, environmentId });
      const bytes = evaluationBundleZip(bundle);
      const object = URL.createObjectURL(
        new Blob([bytes], { type: "application/zip" }),
      );
      try {
        const anchor = document.createElement("a");
        anchor.href = object;
        anchor.download = `${bundle.set.name.replace(/[\\/:*?"<>|]/gu, "_")}.zip`;
        anchor.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(object), 1000);
      }
      setOpen(false);
    } catch (cause) {
      setError(failed(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          setOpen(next);
          setError("");
        }
      }}
      title="評価セットを書き出す"
      description="保存済みの評価ケースと評価器を、JSONファイルに分割したZIPで保存します。実行履歴・元の会話へのリンクは含みません。"
      trigger={
        <Button size="sm" variant="outline" disabled={disabled}>
          ZIPで書き出す
        </Button>
      }
    >
      <p className="text-sm text-muted-foreground">
        会話の内容をそのまま含みます。実名や社内の情報が入っていることがあるので、共有や
        Git への登録前に必ず内容を確認してください。
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => setOpen(false)}
        >
          キャンセル
        </Button>
        <Button disabled={busy} onClick={() => void download()}>
          {busy ? "書き出し中…" : "書き出す"}
        </Button>
      </div>
    </Dialog>
  );
};

const readFolder = async (files: File[]) => {
  if (
    files.length > 231 ||
    files.reduce((sum, file) => sum + file.size, 0) >
      MAX_EVALUATION_BUNDLE_BYTES
  )
    throw new Error("評価セットのファイル数・サイズ上限を超えています。");
  const names = files.map((file) =>
    file.webkitRelativePath.split("/").slice(1).join("/"),
  );
  if (
    new Set(names).size !== names.length ||
    names.some(
      (name) =>
        !/^(?:evaluation-set\.json|(?:cases|evaluators)\/[a-zA-Z0-9_-]{1,80}\.json)$/u.test(
          name,
        ),
    )
  )
    throw new Error("ZIPを展開した評価セットのフォルダを選択してください。");
  const entries = await Promise.all(
    files.map(
      async (file, index) => [names[index] ?? "", await file.text()] as const,
    ),
  );
  return evaluationBundleFromFiles(new Map(entries));
};

export const EvaluationBundleImport = ({
  api,
  environmentId,
  environmentName,
  disabled,
  onImported,
}: {
  api: SetsApi;
  environmentId: string | null;
  environmentName: string;
  disabled: boolean;
  onImported: (id: string) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [bundle, setBundle] = useState<EvaluationBundle>();
  const [name, setName] = useState("");
  const [fileName, setFileName] = useState("");
  const reset = () => {
    setFileName("");
    setBundle(undefined);
    setName("");
    setError("");
  };
  const select = async (files: File[], folder: boolean) => {
    reset();
    if (!files.length) return;
    setBusy(true);
    try {
      const file = files[0];
      if (
        !file ||
        (!folder &&
          (files.length !== 1 || file.size > MAX_EVALUATION_BUNDLE_BYTES))
      )
        throw new Error("16 MB以下のZIPを選択してください。");
      const value = folder
        ? await readFolder(files)
        : parseEvaluationBundleZip(new Uint8Array(await file.arrayBuffer()));
      setBundle(value);
      setName(value.set.name);
      setFileName(
        folder
          ? (file.webkitRelativePath.split("/")[0] ?? file.name)
          : file.name,
      );
    } catch (cause) {
      setError(failed(cause));
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!bundle || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.importBundle({
        environmentId,
        name: name.trim(),
        bundle,
      });
      setOpen(false);
      reset();
      onImported(result.id);
    } catch (cause) {
      setError(failed(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          setOpen(next);
          reset();
        }
      }}
      title="評価セットを読み込む"
      description="Monetから書き出したZIP、または展開して編集したフォルダを選びます。新しい評価セットとして追加します。"
      trigger={
        <Button variant="outline" disabled={disabled}>
          読み込む
        </Button>
      }
    >
      <label className="grid gap-1 text-sm">
        ZIPファイル（16 MB以内）
        <input
          className="w-full min-w-0 rounded-md border bg-background p-1 file:mr-2 file:rounded file:border-0 file:bg-muted file:px-2 file:py-1"
          type="file"
          accept=".zip,application/zip"
          disabled={busy}
          onChange={(event) => {
            const files = [...(event.currentTarget.files ?? [])];
            event.currentTarget.value = "";
            void select(files, false);
          }}
        />
      </label>
      <label className="grid gap-1 text-sm">
        展開済みフォルダ
        <input
          className="w-full min-w-0 rounded-md border bg-background p-1 file:mr-2 file:rounded file:border-0 file:bg-muted file:px-2 file:py-1"
          type="file"
          multiple
          {...{ webkitdirectory: "" }}
          disabled={busy}
          onChange={(event) => {
            const files = [...(event.currentTarget.files ?? [])];
            event.currentTarget.value = "";
            void select(files, true);
          }}
        />
      </label>
      <p className="text-sm">
        取り込み先: <strong>{environmentName}</strong>
      </p>
      {bundle && (
        <div className="grid gap-2 rounded-md border p-3 text-sm">
          <p className="break-all text-muted-foreground">
            選択済み: {fileName}
          </p>
          <label className="grid gap-1">
            セット名
            <input
              className="rounded-md border bg-background px-2 py-1"
              value={name}
              maxLength={200}
              disabled={busy}
              onChange={(event) => {
                setName(event.target.value);
                setError("");
              }}
            />
          </label>
          <p className="text-muted-foreground">
            {bundle.cases.length} 件の評価ケース・{bundle.evaluators.length}{" "}
            件の評価器を追加します。既存のセットは上書きしません。
          </p>
          <p className="text-muted-foreground">
            自動収集は無効の状態で取り込みます。実行は行いません。
          </p>
          <details>
            <summary className="cursor-pointer">評価ケースの確認</summary>
            <ul className="mt-2 list-disc pl-5">
              {bundle.cases.map((item) => (
                <li key={item.key}>{item.name}</li>
              ))}
            </ul>
          </details>
          {bundle.evaluators.length > 0 && (
            <details>
              <summary className="cursor-pointer">評価器の確認</summary>
              <ul className="mt-2 list-disc pl-5">
                {bundle.evaluators.map(({ key, config }) => (
                  <li key={key}>{config.name}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setOpen(false);
            reset();
          }}
        >
          キャンセル
        </Button>
        <Button
          disabled={busy || !bundle || !name.trim()}
          onClick={() => void confirm()}
        >
          {busy ? "処理中…" : "確認して読み込む"}
        </Button>
      </div>
    </Dialog>
  );
};
