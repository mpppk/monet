import { type FormEvent, useState } from "react";
import { NoteEditor } from "./note-editor.tsx";
import { Button } from "./ui/button.tsx";

type Draft = { title: string; aliases: string[]; body: string };
const parseAliases = (value: string): string[] =>
  value
    .split(/[,、]/)
    .map((alias) => alias.trim())
    .filter((alias) => alias !== "");

/** ページの作成・編集フォーム。 */
export const NewNoteForm = ({
  saving,
  onSave,
  onCancel,
}: {
  saving?: boolean;
  onSave: (draft: Draft) => Promise<void>;
  onCancel: () => void;
}) => {
  const [draft, setDraft] = useState({ title: "", aliases: "", body: "" });
  const [error, setError] = useState<string>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || draft.title.trim() === "") return;
    setError(undefined);
    await onSave({ ...draft, aliases: parseAliases(draft.aliases) }).catch(() =>
      setError("保存できませんでした。"),
    );
  };
  return (
    <form className="flex flex-col gap-3" onSubmit={submit}>
      <input
        className="rounded-md border bg-background px-3 py-2 font-semibold text-lg"
        aria-label="ノートのタイトル"
        placeholder="タイトル（例: 関係タプル）"
        maxLength={200}
        value={draft.title}
        onChange={(event) => setDraft({ ...draft, title: event.target.value })}
      />
      <input
        className="rounded-md border bg-background px-3 py-2 text-sm"
        aria-label="別名（カンマ区切り）"
        placeholder="別名（カンマ区切り。例: relation tuple, タプル）"
        value={draft.aliases}
        onChange={(event) =>
          setDraft({ ...draft, aliases: event.target.value })
        }
      />
      <NoteEditor
        value={draft.body}
        onChange={(body) => setDraft((prev) => ({ ...prev, body }))}
      />
      {error !== undefined && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          disabled={saving}
          variant="outline"
          onClick={onCancel}
        >
          キャンセル
        </Button>
        <Button type="submit" disabled={saving || draft.title.trim() === ""}>
          保存
        </Button>
      </div>
    </form>
  );
};
