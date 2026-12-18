import { FlaskConical, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { supportsEvaluationReplay } from "../../chat/evaluation-agents.ts";
import type { EvaluationReplacement } from "../../chat/evaluation-redaction.ts";
import type { EnvironmentDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { EvaluationRunDetails } from "./evaluation-run-details.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";

type EvaluationApi = ApiClient["evaluationCases"];
type EditorInput = Parameters<EvaluationApi["preview"]>[0];
type EvaluationCase = Awaited<ReturnType<EvaluationApi["list"]>>[number];

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "評価ケースを操作できませんでした。";

export const EvaluationCaseEditor = ({
  api,
  source,
  initialName = "",
  initialExpected = "",
  onClose,
  onSaved,
}: {
  api: EvaluationApi;
  source: EditorInput["source"];
  initialName?: string;
  initialExpected?: string;
  onClose: () => void;
  onSaved: () => void;
}) => {
  const fieldId = useId();
  const [name, setName] = useState(initialName);
  const [expected, setExpected] = useState(initialExpected);
  const [fingerprint, setFingerprint] = useState<string>();
  const [rows, setRows] = useState<(EvaluationReplacement & { key: string })[]>(
    [],
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const reviewing = fingerprint !== undefined;
  const updateRow = (key: string, change: Partial<EvaluationReplacement>) => {
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...change } : row)),
    );
  };

  const submit = async () => {
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      if (fingerprint === undefined) {
        const preview = await api.preview({ source, name, expected });
        setRows(
          preview.replacements.map((row) => ({
            ...row,
            key: crypto.randomUUID(),
          })),
        );
        setFingerprint(preview.fingerprint);
      } else {
        await api.save({
          source,
          name,
          expected,
          fingerprint,
          replacements: rows.map(({ original, dummy }) => ({
            original,
            dummy,
          })),
        });
        onSaved();
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      title={source.kind === "answer" ? "評価ケースに保存" : "評価ケースを編集"}
      className="max-w-2xl"
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label htmlFor={fieldId} className="grid gap-1.5 text-sm">
          名前
          <input
            id={fieldId}
            className="rounded-md border bg-background px-3 py-2"
            required
            maxLength={200}
            value={name}
            readOnly={reviewing}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="grid gap-1.5 text-sm">
          本来どうしてほしかったか
          <textarea
            className="min-h-20 rounded-md border bg-background px-3 py-2"
            required
            maxLength={20_000}
            value={expected}
            readOnly={reviewing}
            onChange={(event) => setExpected(event.target.value)}
          />
        </label>
        {reviewing && (
          <section aria-label="置き換え候補" className="grid gap-2">
            <p className="text-muted-foreground text-sm">
              会話・ツールの入出力・評価基準に含まれる情報を確認し、必要な語をダミーに置き換えて保存します。
            </p>
            {source.kind === "case" && (
              <p className="text-sm">過去の実行記録は変更されません。</p>
            )}
            {rows.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                置き換え候補はありません。
              </p>
            ) : (
              <table className="w-full table-fixed text-left text-sm">
                <thead>
                  <tr>
                    <th scope="col">元の語</th>
                    <th scope="col">ダミー</th>
                    <th scope="col" className="w-10">
                      <span className="sr-only">操作</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ key, original, dummy }, index) => (
                    <tr key={key}>
                      <td className="py-1 pr-2">
                        <input
                          aria-label={`元の語 ${index + 1}`}
                          className="w-full rounded-md border bg-background px-2 py-1.5"
                          required
                          maxLength={4096}
                          value={original}
                          onChange={(event) =>
                            updateRow(key, { original: event.target.value })
                          }
                        />
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          aria-label={`ダミー ${index + 1}`}
                          className="w-full rounded-md border bg-background px-2 py-1.5"
                          required
                          maxLength={4096}
                          value={dummy}
                          onChange={(event) =>
                            updateRow(key, { dummy: event.target.value })
                          }
                        />
                      </td>
                      <td>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`置き換え ${index + 1} を外す`}
                          onClick={() =>
                            setRows((current) =>
                              current.filter((row) => row.key !== key),
                            )
                          }
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="justify-self-start"
              onClick={() =>
                setRows((current) => [
                  ...current,
                  { key: crypto.randomUUID(), original: "", dummy: "" },
                ])
              }
            >
              <Plus className="size-4" /> 置き換えを追加
            </Button>
          </section>
        )}
        {error !== undefined && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onClose}
          >
            キャンセル
          </Button>
          {reviewing && (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => {
                setFingerprint(undefined);
                setError(undefined);
              }}
            >
              戻る
            </Button>
          )}
          <Button
            type="submit"
            disabled={pending || name.trim() === "" || expected.trim() === ""}
          >
            {reviewing
              ? pending
                ? "保存中…"
                : "保存"
              : pending
                ? "候補を確認中…"
                : "置き換え候補を確認"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
};

export const EvaluationCaseList = ({
  api,
  environments,
  initialEnvironmentId,
  onClose,
}: {
  api: EvaluationApi;
  environments: readonly EnvironmentDto[];
  initialEnvironmentId: string | null;
  onClose: () => void;
}) => {
  const [environmentId, setEnvironmentId] = useState(initialEnvironmentId);
  const [items, setItems] = useState<EvaluationCase[]>();
  const [target, setTarget] = useState<EvaluationCase>();
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState<EvaluationCase>();
  const [error, setError] = useState<string>();
  const [opened, setOpened] = useState<EvaluationCase>();
  const [batchCount, setBatchCount] = useState("3");
  const [batchStarting, setBatchStarting] = useState(false);
  const [batchOutcome, setBatchOutcome] = useState<string>();

  useEffect(() => {
    if (editing !== undefined) return;
    let active = true;
    setItems(undefined);
    setError(undefined);
    void api.list({ environmentId }).then(
      (list) => {
        if (active) setItems(list);
      },
      (cause) => {
        if (active) setError(errorMessage(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [api, editing, environmentId]);

  const runBatch = async () => {
    setBatchStarting(true);
    setBatchOutcome(undefined);
    setError(undefined);
    try {
      const { started, busy, unsupported } = await api.runAll({
        environmentId,
        count: Number(batchCount),
      });
      setBatchOutcome(
        [
          `${started} 件の再実行を受け付けました。`,
          busy > 0 ? `${busy} 件は実行中です。` : "",
          unsupported > 0
            ? `${unsupported} 件は再実行に未対応の AI の会話です。`
            : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBatchStarting(false);
    }
  };

  if (target) {
    const cancel = () => {
      if (!deleting) {
        setTarget(undefined);
        setError(undefined);
      }
    };
    const remove = async () => {
      setDeleting(true);
      setError(undefined);
      try {
        await api.delete({
          id: target.id,
          environmentId,
          revision: target.updatedAt.getTime(),
        });
        setItems((current) => current?.filter((item) => item.id !== target.id));
        setTarget(undefined);
        setBatchOutcome(undefined);
      } catch (cause) {
        setError(errorMessage(cause));
      } finally {
        setDeleting(false);
      }
    };
    return (
      <Dialog
        open
        title="評価ケースを削除しますか？"
        onOpenChange={(open) => {
          if (!open) cancel();
        }}
      >
        <p className="break-words text-sm">
          「{target.name}
          」とその実行記録をすべて削除します。この操作は取り消せません。
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={deleting} onClick={cancel}>
            キャンセル
          </Button>
          <Button variant="destructive" disabled={deleting} onClick={remove}>
            {deleting ? "削除中…" : "削除する"}
          </Button>
        </div>
      </Dialog>
    );
  }

  if (opened !== undefined) {
    return (
      <EvaluationRunDetails
        api={api}
        item={opened}
        onClose={() => setOpened(undefined)}
      />
    );
  }

  if (editing !== undefined) {
    return (
      <EvaluationCaseEditor
        api={api}
        source={{ kind: "case", id: editing.id }}
        initialName={editing.name}
        initialExpected={editing.expected}
        onClose={() => setEditing(undefined)}
        onSaved={() => setEditing(undefined)}
      />
    );
  }

  return (
    <Dialog
      open
      title="評価ケース"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <label className="grid gap-1.5 text-sm">
        環境
        <select
          className="rounded-md border bg-background px-3 py-2"
          value={environmentId ?? ""}
          disabled={batchStarting}
          onChange={(event) => {
            setEnvironmentId(event.target.value || null);
            setBatchOutcome(undefined);
          }}
        >
          <option value="">環境未設定</option>
          {environments.map((environment) => (
            <option key={environment.id} value={environment.id}>
              {environment.name}
            </option>
          ))}
        </select>
      </label>
      {items?.some(({ agent }) => supportsEvaluationReplay(agent)) && (
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void runBatch();
          }}
        >
          <label className="grid gap-1 text-sm">
            ケースごとの回数
            <input
              type="number"
              min={1}
              max={10}
              required
              className="w-24 rounded-md border bg-background px-2 py-1.5"
              value={batchCount}
              onChange={(event) => setBatchCount(event.target.value)}
            />
          </label>
          <Button type="submit" variant="outline" disabled={batchStarting}>
            まとめて再実行
          </Button>
        </form>
      )}
      {batchOutcome !== undefined && (
        <p role="status" className="text-muted-foreground text-sm">
          {batchOutcome}
        </p>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      {items === undefined && error === undefined ? (
        <p role="status" className="text-muted-foreground text-sm">
          読み込み中…
        </p>
      ) : items?.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          この環境に評価ケースはありません。
        </p>
      ) : (
        <ul className="grid gap-2">
          {items?.map((item) => (
            <li
              key={item.id}
              className="flex items-start gap-2 rounded-md border p-3"
            >
              <FlaskConical className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  className="break-words text-left font-medium text-sm hover:underline"
                  onClick={() => setOpened(item)}
                >
                  {item.name}
                </button>
                <p className="break-words text-muted-foreground text-sm">
                  {item.expected}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setEditing(item)}
              >
                編集
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive"
                aria-label="評価ケースを削除"
                aria-description={item.name}
                disabled={batchStarting}
                onClick={() => {
                  setError(undefined);
                  setTarget(item);
                }}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button
        type="button"
        variant="outline"
        className="justify-self-end"
        onClick={onClose}
      >
        閉じる
      </Button>
    </Dialog>
  );
};
