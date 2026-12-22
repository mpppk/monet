import { Result } from "@praha/byethrow";
import * as z from "zod";
import {
  graphChanges,
  graphItems,
  graphSourceSchema,
} from "./relation-graph.ts";
import type { RelationGraphService } from "./relation-graph-service.ts";

const id = z.string().min(1);
const revision = z.number().int().positive();
const title = z.string().trim().min(1).max(200);
export const graphListInput = { noteId: id };
export const graphReadInput = { id };
export const graphCreateInput = {
  title,
  sources: z.array(graphSourceSchema).min(1).max(12),
  items: graphItems,
};
export const graphEditInput = {
  id,
  revision,
  title: title.optional(),
  changes: graphChanges,
};
export const graphDeleteInput = { id, revision, title };
type Shape<T extends z.ZodRawShape> = z.infer<z.ZodObject<T>>;
export type ConfirmGraphDelete = (
  input: Shape<typeof graphDeleteInput>,
  signal: AbortSignal,
) => Promise<boolean>;

const graphError = (text: string) => ({
  isError: true as const,
  content: [{ type: "text" as const, text }],
});
export const makeGraphToolHandlers = ({
  service,
  getAllowed,
  taskId,
  environmentWiki,
  confirm,
}: {
  service: RelationGraphService | undefined;
  getAllowed: () => Result.Result<Set<string>, { message: string }>;
  taskId: string;
  environmentWiki?: boolean | undefined;
  confirm?: ConfirmGraphDelete | undefined;
}) => {
  const withAllowed = async <T>(
    run: (
      g: RelationGraphService,
      a: Set<string>,
    ) =>
      | Result.Result<T, { message: string }>
      | Promise<Result.Result<T, { message: string }>>,
  ) => {
    if (service === undefined) return graphError("関係図を利用できません。");
    const allowed = getAllowed();
    if (Result.isFailure(allowed))
      return graphError("参照できるノートを確認できません。");
    const result = await run(service, allowed.value);
    return Result.isFailure(result)
      ? graphError(result.error.message)
      : {
          content: [
            { type: "text" as const, text: JSON.stringify(result.value) },
          ],
        };
  };
  const view = <
    T extends {
      id: string;
      title: string;
      revision: number;
      state: {
        items: unknown;
        sources: { noteId: string }[];
      };
      notesChanged?: boolean;
      graphChanged?: boolean;
    },
  >(
    row: T,
  ) => {
    const noteId = row.state.sources[0]?.noteId ?? "";
    return {
      id: row.id,
      title: row.title,
      revision: row.revision,
      items: row.state.items,
      sources: row.state.sources,
      notesChanged: row.notesChanged,
      graphChanged: row.graphChanged,
      url: `/t/${encodeURIComponent(taskId)}/${environmentWiki ? "environment-wiki" : "wiki"}/${encodeURIComponent(noteId)}?graph=${encodeURIComponent(row.id)}`,
    };
  };
  return {
    listGraphs: (input: Shape<typeof graphListInput>) =>
      withAllowed((g, a) => g.list(input.noteId, a)),
    readGraph: (input: Shape<typeof graphReadInput>) =>
      withAllowed((g, a) => Result.pipe(g.get(input.id, a), Result.map(view))),
    createGraph: (input: Shape<typeof graphCreateInput>) =>
      withAllowed((g, a) =>
        Result.pipe(
          g.createFromItems(input.title, input.sources, input.items, a),
          Result.map(view),
        ),
      ),
    editGraph: (input: Shape<typeof graphEditInput>) =>
      withAllowed((g, a) =>
        Result.pipe(
          g.editChanges(
            input.id,
            input.revision,
            input.title,
            input.changes,
            a,
          ),
          Result.map(view),
        ),
      ),
    deleteGraph: async (
      input: Shape<typeof graphDeleteInput>,
      signal: AbortSignal,
    ) => {
      if (confirm === undefined || service === undefined || signal.aborted)
        return graphError(
          "この接続では削除を確認できません。monet の関係図画面から削除してください。",
        );
      const allowed = getAllowed();
      if (Result.isFailure(allowed))
        return graphError("参照範囲を確認できません。");
      const row = service.get(input.id, allowed.value);
      if (Result.isFailure(row)) return graphError(row.error.message);
      if (
        row.value.title !== input.title ||
        row.value.revision !== input.revision
      )
        return graphError(
          "名前または版が一致しません。read_relation_graph で確認してください。",
        );
      if (!(await confirm(input, signal)) || signal.aborted)
        return graphError("確認が成立しなかったため削除しませんでした。");
      return withAllowed((g, a) =>
        g.delete(input.id, input.title, input.revision, a),
      );
    },
  };
};
