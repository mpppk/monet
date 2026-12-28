/**
 * Claude Desktop から monet の Wiki とタスクを読み書きするツールの処理（#212）。
 * monet のスレッドに渡すツール（src/wiki/tools.ts、src/task/tools.ts）の処理を再利用する。
 *
 * Claude Desktop の会話には monet の所属タスクが無いので、対象のタスクは利用者が選び、
 * ツールには task_id で明示する。Wiki は、そのタスクが参照するものを使う。
 * 結果は Claude に返すテキスト。
 */
import { homedir } from "node:os";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type * as z from "zod";
import { DatabaseError } from "../db/chat-repository.ts";
import { describeDatabaseError } from "../db/database-error.ts";
import {
  EnvironmentNotFoundError,
  type EnvironmentRepository,
  type EnvironmentSummary,
} from "../db/environment-repository.ts";
import type { RoutineRepository } from "../db/routine-repository.ts";
import type { TaskAutoStartVia, TaskRow, TaskStatus } from "../db/schema.ts";
import type {
  TagNotFoundError,
  TagRepository,
  TaskTag,
} from "../db/tag-repository.ts";
import {
  ChecklistFullError,
  ChecklistItemNotFoundError,
  TaskLinkNotFoundError,
  TaskNotFoundError,
  type TaskRepository,
  TaskWithoutWikiError,
  taskWikiModeOf,
  wikiIdOf,
} from "../db/task-repository.ts";
import type { WikiRepository } from "../db/wiki-repository.ts";
import {
  type DirectoryError,
  DirectoryNotFoundError,
  normalizeDirectories,
  RelativeDirectoryError,
} from "../environment/directories.ts";
import { linkRef, type RecordTaskChange, taskRef } from "../task/changes.ts";
import {
  taskDescription,
  taskDueDate,
  taskEditedBy,
  taskLinkInput,
  taskName,
  taskProgressFields,
} from "../task/inputs.ts";
import type { ThreadTools } from "../task/thread-requests.ts";
import {
  createTaskToolHandlers,
  type TaskToolError,
  TaskToolInputError,
  taskFieldEditsOf,
} from "../task/tools.ts";
import type { TaskUpdateOrigin } from "../task/update-origin.ts";
import { TASK_STATUS_LABELS } from "../web/lib/task-status.ts";
import {
  createWikiToolHandlers,
  type ListPagesInput,
  type WikiNoteScope,
  type WikiToolError,
  WikiToolInputError,
} from "../wiki/tools.ts";

/** ツールの入力が使えないとき。message はそのまま Claude に返す。 */
export class DesktopToolInputError extends ErrorFactory({
  name: "DesktopToolInputError",
  message: (fields) => fields.reason,
  fields: ErrorFactory.fields<{ reason: string }>(),
}) {}

export type DesktopToolError =
  | DesktopToolInputError
  | DirectoryError
  | EnvironmentNotFoundError
  | WikiToolError
  | TaskToolError
  | TagNotFoundError
  | TaskNotFoundError;

export type DesktopToolDeps = {
  threads?: ThreadTools;
  routines?: RoutineRepository;
  recordChange?: RecordTaskChange | undefined;
  tasks: TaskRepository;
  environments: Pick<
    EnvironmentRepository,
    "listEnvironments" | "getEnvironment"
  >;
  wiki: Pick<
    WikiRepository,
    | "listPages"
    | "getPage"
    | "createPage"
    | "updatePage"
    | "findTaskScopeWiki"
    | "ensureTaskScopeWiki"
  >;
  /** タグ（#361）。 */
  tags: Pick<TagRepository, "listTags" | "tagsOfTask" | "setTaskTags">;
  /** 新しい環境の作業ディレクトリの既定（利用者のホームディレクトリ）。 */
  defaultDirectory?: string;
  /** タスクを作ったときに呼ぶ（monet のスレッドのツールで作ったとき、タグの自動割り当てに使う。#436）。 */
  onTaskCreated?: (taskId: string) => void;
  /**
   * 作ったタスクの作業の開始を待ちに入れる（「タスク作成時に作業を開始」。#503・#660）。
   * options.startWork が指定されていれば設定を上書きし、省略時は設定に従う。
   * 開始しない場合は undefined、待ちに入れたら始める作業を返す。
   */
  requestAutoStart?:
    | ((
        task: TaskRow,
        options?: { startWork?: boolean | undefined },
      ) => TaskAutoStartVia | undefined)
    | undefined;
  /**
   * タスクの情報に、Wiki を読むツール（list_pages・read_page）の案内を添えるか。
   * これらのツールを持たない monet のスレッドから使うときは false にする（#436）。既定は true。
   */
  wikiToolHint?: boolean;
  /**
   * DB エラー時に、このプロセスが知らないマイグレーションが DB に適用済みか調べる（#634）。
   * monet 本体の更新後に古い `monet mcp` が残っている場合の原因案内に使う。
   */
  unknownMigrations?: () => readonly string[];
  /** DB エラー発生時にログ出力などを行うフック（#634）。 */
  onDatabaseError?: (error: DatabaseError) => void;
};

const fail = (reason: string) =>
  Result.fail(new DesktopToolInputError({ reason }));

/** 作成時に始める作業を待ちに入れたときに、結果に添える文（#503・#660）。 */
const AUTO_START_TEXT: Record<TaskAutoStartVia, string> = {
  goal: "「タスク作成時に作業を開始」がオンなので、作業の開始を受け付けました（monet が推奨アクションを作り、1 件目を新しいスレッドで始めます。結果はタスク概要で確認できます）。",
  recommendation:
    "「タスク作成時に作業を開始」がオンなので、作業の開始を受け付けました（monet が推奨アクションを作り、1 件目を新しいスレッドで始めます。結果はタスク概要で確認できます）。",
};

/** start_work: true で明示的に作業を開始したときに、結果に添える文（#660）。 */
const AUTO_START_OVERRIDE_TEXT: Record<TaskAutoStartVia, string> = {
  goal: "start_work: true の指定により、作業の開始を受け付けました（monet が推奨アクションを作り、1 件目を新しいスレッドで始めます。結果はタスク概要で確認できます）。",
  recommendation:
    "start_work: true の指定により、作業の開始を受け付けました（monet が推奨アクションを作り、1 件目を新しいスレッドで始めます。結果はタスク概要で確認できます）。",
};

/** start_work: false で明示的に作業を開始しなかったときに、結果に添える文（#660）。 */
const AUTO_START_SKIPPED_TEXT =
  "start_work: false の指定により、作成時の作業開始は行っていません。";

/** create_task で一度に追加できる関連リンクの数（#309）。 */
export const MAX_CREATE_LINKS = 20;

/** create_tasks・update_tasks で一度に扱えるタスクの数（#310）。 */
export const MAX_BATCH_TASKS = 50;

/** ツールのエラーを、Claude に返す文にする。 */
export const desktopToolErrorText = (
  error: DesktopToolError,
  options: { unknownMigrations?: () => readonly string[] } = {},
): string => {
  if (
    error instanceof DesktopToolInputError ||
    error instanceof WikiToolInputError ||
    error instanceof TaskToolInputError ||
    error instanceof DirectoryNotFoundError ||
    error instanceof RelativeDirectoryError ||
    error instanceof TaskWithoutWikiError ||
    error instanceof ChecklistFullError
  ) {
    return error.message;
  }
  if (error instanceof TaskNotFoundError) {
    return `タスクが見つかりません（task_id: ${error.taskId}）。${HOW_TO_PICK_TASK}`;
  }
  if (error.name === "TagNotFoundError") {
    return "タグが見つかりません。get_task で付いているタグを確かめてください。";
  }
  if (error instanceof TaskLinkNotFoundError) {
    return "関連リンクが見つかりません。get_task で id を確かめてください。";
  }
  if (error instanceof ChecklistItemNotFoundError) {
    return "チェック項目が見つかりません。get_task で id を確かめてください。";
  }
  if (error instanceof DatabaseError) {
    return `monet のデータを読み書きできませんでした: ${describeDatabaseError(
      error,
      { unknownMigrations: options.unknownMigrations?.() },
    )}`;
  }
  return `monet のデータを読み書きできませんでした: ${error.message}`;
};

type CreateTaskInput = {
  edited_by?: string | undefined;
  name: string;
  environment_id?: string | undefined;
  directory?: string | undefined;
  /** 不正なコードは、要素ごとの失敗として返す（create_tasks で 1 件の誤りが全体を止めないように）。 */
  status?: string | undefined;
  description?: string | undefined;
  progress_note?: string | undefined;
  due_date?: string | undefined;
  links?: readonly { url: string; label?: string | undefined }[] | undefined;
  /** 付けるタグのタイトル（#361）。指定すると自動割り当てはしない。 */
  tags?: readonly string[] | undefined;
  /** 「タスク作成時に作業を開始」の設定をこのタスクだけ上書きする（#660）。 */
  start_work?: boolean | undefined;
};

type UpdateTaskInput = {
  edited_by?: string | undefined;
  task_id?: string | undefined;
  name?: string | undefined;
  status?: string | undefined;
  description?: string | undefined;
  progress_note?: string | undefined;
  due_date?: string | null | undefined;
  reason?: string | undefined;
  environment_id?: string | undefined;
  /** タグのタイトル（置き換える。空の配列ですべて外す。#361）。 */
  tags?: readonly string[] | undefined;
};

/** タグのタイトルの並び（自動で付いたものには印を付ける）。 */
const tagsText = (tags: readonly TaskTag[]): string =>
  tags.length === 0
    ? "（なし）"
    : tags
        .map((tag) =>
          tag.origin === "auto" ? `${tag.title}（自動）` : tag.title,
        )
        .join("、");

const TASK_STATUS_CODES = Object.entries(TASK_STATUS_LABELS)
  .map(([code, label]) => `${code}=${label}`)
  .join(", ");

/** 要素ごとの結果を、件数の見出しと 1 行ずつの成否にまとめる（#310）。 */
const batchText = (
  verb: string,
  outcomes: readonly (
    | { ok: true; taskId: string; detail: string }
    | { ok: false; taskId: string | undefined; reason: string }
  )[],
): Result.Result<string, DesktopToolInputError> => {
  const succeeded = outcomes.filter((outcome) => outcome.ok).length;
  const failed = outcomes.length - succeeded;
  const oneLine = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .join(" / ");
  const text = [
    `${outcomes.length} 件中 ${succeeded} 件を${verb}しました${failed > 0 ? `（失敗 ${failed} 件。失敗した要素は${verb}していません）` : ""}。`,
    ...outcomes.map((outcome, index) =>
      outcome.ok
        ? `- [${index}] 成功（task_id: ${outcome.taskId}）: ${oneLine(outcome.detail)}`
        : `- [${index}] 失敗${outcome.taskId === undefined ? "" : `（task_id: ${outcome.taskId}）`}: ${oneLine(outcome.reason)}`,
    ),
  ].join("\n");
  return succeeded === 0 ? fail(text) : Result.succeed(text);
};

/** 一度に扱う件数を確かめる。上限を超えたら何もしない。 */
const checkBatchSize = (
  tool: string,
  count: number,
): Result.Result<void, DesktopToolInputError> =>
  count === 0
    ? fail(
        `${tool} の ${tool === "read_tasks" ? "task_ids" : "tasks"} が空です。1 件以上指定してください。`,
      )
    : count > MAX_BATCH_TASKS
      ? fail(
          `${tool} で一度に扱えるタスクは ${MAX_BATCH_TASKS} 件までです（${count} 件が指定されました）。何も変更していません。分けて呼び出してください。`,
        )
      : Result.succeed();

/** タスクの選び方。対象が分からないときのエラーに添える。 */
const HOW_TO_PICK_TASK =
  "list_tasks でタスクを探し、利用者に対象を確かめてから、その id を task_id に指定してください。";

const statusText = (status: TaskStatus) =>
  `${TASK_STATUS_LABELS[status]}（${status}）`;

const taskLine = (task: TaskRow, environmentName: string | undefined) =>
  `- ${task.name}（task_id: ${task.id}、状態: ${statusText(task.status)}${task.archivedAt === null ? "" : "、アーカイブ済み"}、完了期限: ${task.dueDate ?? "（なし）"}、環境: ${environmentName ?? "（不明）"}）`;

const environmentLine = (environment: EnvironmentSummary) =>
  `- ${environment.name}（environment_id: ${environment.id}、Wiki: ${environment.wikiName ?? "（使わない）"}、タスク ${environment.taskCount} 件、ディレクトリ: ${environment.directories.join(", ") || "（なし）"}）`;

/** 結果の形式（#308）。text は Claude が読む文章、json はスクリプトがそのまま JSON.parse できる形。 */
export type ResultFormat = "text" | "json";

/** タスクの JSON（list_tasks の各要素。#308）。 */
const taskJson = (
  task: TaskRow,
  environment: EnvironmentSummary | undefined,
) => ({
  task_id: task.id,
  name: task.name,
  status: task.status,
  archived: task.archivedAt !== null,
  due_date: task.dueDate,
  environment:
    environment === undefined
      ? null
      : { environment_id: environment.id, name: environment.name },
});

const toJson = (value: unknown) => JSON.stringify(value, null, 2);

/** list_tasks の絞り込みの条件（結果の見出しに添える）。 */
const conditionsText = (
  input: {
    updated_since?: string | undefined;
    query?: string | undefined;
    status?: readonly TaskStatus[] | undefined;
    environment_id?: string | undefined;
  },
  environments: ReadonlyMap<string, EnvironmentSummary>,
): string =>
  [
    input.updated_since ? `更新日時: ${input.updated_since} より後` : undefined,
    input.query?.trim() ? `query: 「${input.query.trim()}」` : undefined,
    input.status !== undefined && input.status.length > 0
      ? `状態: ${input.status.map(statusText).join("・")}`
      : undefined,
    input.environment_id?.trim()
      ? `環境: ${environments.get(input.environment_id.trim())?.name ?? input.environment_id}`
      : undefined,
  ]
    .filter((text) => text !== undefined)
    .join("、");

export const createDesktopToolHandlers = (
  deps: DesktopToolDeps,
  origin: TaskUpdateOrigin = { source: "mcp" },
) => {
  const { tasks, environments } = deps;

  const formatToolError = (error: DesktopToolError): string => {
    if (error instanceof DatabaseError) {
      deps.onDatabaseError?.(error);
    }
    return desktopToolErrorText(error, {
      unknownMigrations: deps.unknownMigrations,
    });
  };

  /** タグのタイトルを id にする（#361）。無いタイトルがあれば、使えるタグを添えたエラーにする。 */
  const tagIdsOf = (
    titles: readonly string[],
  ): Result.Result<string[], DesktopToolInputError | DatabaseError> =>
    Result.pipe(
      deps.tags.listTags(),
      Result.andThen((list) => {
        const byTitle = new Map(list.map((tag) => [tag.title, tag.id]));
        const missing = titles.filter((title) => !byTitle.has(title.trim()));
        const ids: string[] = [
          ...new Set(titles.map((title) => byTitle.get(title.trim()) ?? "")),
        ];
        return missing.length === 0
          ? Result.succeed(ids)
          : fail(
              `tags: ${missing.map((title) => `「${title}」`).join("")}というタグはありません。使えるタグ: ${list.map((tag) => tag.title).join("、") || "（まだありません。monet の設定の「タグ」で作れます）"}`,
            );
      }),
    );

  const tagsOf = (taskId: string): TaskTag[] => {
    const list = deps.tags.tagsOfTask(taskId);
    return Result.isSuccess(list) ? list.value : [];
  };

  const environmentNames = () =>
    Result.pipe(
      environments.listEnvironments(),
      Result.map(
        (list) =>
          new Map(list.map((environment) => [environment.id, environment])),
      ),
    );

  /** task_id のタスク。指定が無い・見つからないときは、選び方の分かるエラーにする。 */
  const taskOf = (
    taskId: string | undefined,
  ): Result.Result<TaskRow, DesktopToolInputError | DatabaseError> => {
    if (taskId === undefined || taskId.trim() === "") {
      return fail(`対象のタスクが指定されていません。${HOW_TO_PICK_TASK}`);
    }
    return Result.pipe(
      tasks.getTask(taskId.trim()),
      Result.orElse((error) =>
        error instanceof TaskNotFoundError
          ? fail(
              `タスクが見つかりません（task_id: ${taskId}）。${HOW_TO_PICK_TASK}`,
            )
          : Result.fail(error),
      ),
    );
  };

  /** environment_id の環境。見つからないときは、選び方の分かるエラーにする。 */
  const environmentOf = (environmentId: string) =>
    Result.pipe(
      environments.getEnvironment(environmentId),
      Result.orElse((error) =>
        error instanceof EnvironmentNotFoundError
          ? fail(
              `環境が見つかりません（environment_id: ${environmentId}）。list_environments で id を確かめてください。`,
            )
          : Result.fail(error),
      ),
    );

  /** タスクの情報に、所属の環境と参照する Wiki を添える。 */
  const describeTask = (task: TaskRow) =>
    Result.pipe(
      Result.do(),
      Result.bind("text", () =>
        createTaskToolHandlers(deps, task.id).getTask(),
      ),
      Result.bind("environments", () => environmentNames()),
      Result.map(({ text, environments: byId }) => {
        const environment = byId.get(task.environmentId ?? "");
        const mode = taskWikiModeOf(task);
        const hint =
          deps.wikiToolHint === false
            ? ""
            : "（list_pages・read_page で読めます）";
        const wikiLine =
          mode === "both"
            ? environment?.wikiName !== null &&
              environment?.wikiName !== undefined
              ? `Wiki: 環境の Wiki「${environment.wikiName}」とタスク限定 Wiki「${task.name}」を併用${hint}`
              : `Wiki: タスク限定 Wiki「${task.name}」（環境には Wiki 未設定）${hint}`
            : wikiIdOf(task) === null
              ? "Wiki: （このタスクは Wiki を使っていません）"
              : `Wiki: ${mode === "task" ? task.name : (environment?.wikiName ?? "（不明）")}${hint}`;
        return [
          `task_id: ${task.id}`,
          text,
          `タグ: ${tagsText(tagsOf(task.id))}`,
          `環境: ${environment === undefined ? "（不明）" : `${environment.name}（environment_id: ${environment.id}）`}`,
          wikiLine,
        ].join("\n");
      }),
    );

  /** get_task の JSON（#308）。list_tasks の項目に、進捗・関連リンク・参照する Wiki を足す。 */
  const taskDetail = (task: TaskRow) =>
    Result.pipe(
      Result.do(),
      Result.bind("links", () => tasks.listLinks(task.id)),
      Result.bind("checklist", () => tasks.listChecklistItems(task.id)),
      Result.bind("environments", () => environmentNames()),
      Result.map(({ links, checklist, environments: byId }) => {
        const environment = byId.get(task.environmentId ?? "");
        const mode = taskWikiModeOf(task);
        const wikiId = wikiIdOf(task);
        return {
          ...taskJson(task, environment),
          description: task.description,
          progress_note: task.progressNote,
          field_edits: taskFieldEditsOf(task),
          tags: tagsOf(task.id).map((tag) => ({
            title: tag.title,
            origin: tag.origin,
          })),
          links: links.map((link) => ({
            id: link.id,
            label: link.label,
            url: link.url,
          })),
          checklist: checklist.map((item) => ({
            id: item.id,
            text: item.body,
            done: item.done,
          })),
          wiki:
            wikiId === null
              ? null
              : {
                  wiki_id: wikiId,
                  name:
                    mode === "environment"
                      ? (environment?.wikiName ?? null)
                      : task.name,
                },
          ...(mode === "both"
            ? {
                wiki_mode: mode,
                environment_wiki:
                  task.wikiId === null
                    ? null
                    : {
                        wiki_id: task.wikiId,
                        name: environment?.wikiName ?? null,
                      },
                task_wiki:
                  task.taskWikiId === null
                    ? null
                    : {
                        wiki_id: task.taskWikiId,
                        name: task.name,
                      },
              }
            : {}),
        };
      }),
    );

  const wikiHandlers = (taskId: string) =>
    // Claude Desktop からの変更として版に残す。変更ごとに 1 つのまとまりにする（元に戻す単位）
    createWikiToolHandlers(deps, { taskId, actor: "claude_desktop" });

  const withTask = <T>(
    taskId: string | undefined,
    fn: (task: TaskRow) => Result.Result<T, DesktopToolError>,
  ): Result.Result<T, DesktopToolError> =>
    Result.pipe(taskOf(taskId), Result.andThen(fn));

  /** タスクを 1 件作る。作る前にすべての値を確かめ、不正な値があれば何も作らない（#309）。 */
  const createOne = (
    input: CreateTaskInput,
  ): Result.Result<TaskRow, DesktopToolError> => {
    const problems: string[] = [];
    const check = <T>(
      field: string,
      parsed:
        | { success: true; data: T }
        | { success: false; error: z.ZodError },
    ): T | undefined => {
      if (parsed.success) return parsed.data;
      problems.push(
        `${field}: ${parsed.error.issues[0]?.message ?? "不正な値です。"}`,
      );
      return undefined;
    };
    const name = check("name", taskName.safeParse(input.name));
    const editedBy = check(
      "edited_by",
      taskEditedBy.safeParse(input.edited_by),
    );
    const description = check(
      "description",
      taskDescription.optional().safeParse(input.description),
    );
    const status = check(
      "status",
      taskProgressFields.status.safeParse(input.status),
    );
    const progressNote = check(
      "progress_note",
      taskProgressFields.progressNote.safeParse(input.progress_note),
    );
    const dueDate = check(
      "due_date",
      taskDueDate.optional().safeParse(input.due_date),
    );
    if ((input.links?.length ?? 0) > MAX_CREATE_LINKS) {
      problems.push(
        `links: 一度に追加できる関連リンクは ${MAX_CREATE_LINKS} 件までです。`,
      );
    }
    const links = (input.links ?? []).flatMap((link, i) => {
      const parsed = check(`links[${i}]`, taskLinkInput.safeParse(link));
      return parsed === undefined ? [] : [parsed];
    });
    if (input.environment_id !== undefined && input.directory !== undefined) {
      problems.push(
        "environment_id と directory は同時に指定できません。既存の環境に入れるなら environment_id、新しい環境を作るなら directory（省略可）を指定してください。",
      );
    }
    const tagIds = input.tags === undefined ? undefined : tagIdsOf(input.tags);
    if (tagIds !== undefined && Result.isFailure(tagIds)) {
      problems.push(formatToolError(tagIds.error));
    }
    if (problems.length > 0 || name === undefined) {
      return fail(
        [
          "タスクは作成していません。次の値を直してください。",
          ...problems,
        ].join("\n"),
      );
    }
    const extra = {
      description: description?.trim(),
      origin: { ...origin, editedBy: editedBy || undefined },
      progress: { status, progressNote },
      dueDate,
      links,
    };
    const created =
      input.environment_id === undefined
        ? Result.pipe(
            // monet のタスク作成画面と同じく、タスクと同じ名前の環境と Wiki を新しく作る
            normalizeDirectories([
              input.directory ?? deps.defaultDirectory ?? homedir(),
            ]),
            Result.andThen((directories) =>
              tasks.createTask({ name, directories, ...extra }),
            ),
          )
        : Result.pipe(
            environmentOf(input.environment_id),
            Result.andThen((environment) =>
              tasks.createTask({
                name,
                environmentId: environment.id,
                ...extra,
              }),
            ),
          );
    if (deps.recordChange !== undefined && Result.isSuccess(created)) {
      const task = taskRef(created.value);
      deps.recordChange({ kind: "task", action: "create", task });
      const savedLinks = tasks.listLinks(task.id);
      if (Result.isSuccess(savedLinks)) {
        for (const link of savedLinks.value) {
          deps.recordChange({
            kind: "link",
            action: "add",
            task,
            link: linkRef(link),
          });
        }
      }
    }
    // 指定したタグは利用者が付けたものとして記録する。タグがあれば、monet のサーバは自動割り当てをしない
    const tagged =
      tagIds === undefined || Result.isFailure(tagIds)
        ? created
        : Result.pipe(
            created,
            Result.andThen((task) =>
              Result.pipe(
                deps.tags.setTaskTags(task.id, tagIds.value, "user"),
                Result.map(() => task),
              ),
            ),
          );
    if (Result.isSuccess(tagged)) {
      deps.onTaskCreated?.(tagged.value.id);
      const via = deps.requestAutoStart?.(tagged.value, {
        startWork: input.start_work,
      });
      if (via !== undefined) {
        autoStartOf.set(tagged.value.id, {
          kind: "started",
          via,
          override: input.start_work === true,
        });
      } else if (input.start_work === false) {
        autoStartOf.set(tagged.value.id, { kind: "skipped" });
      }
    }
    return tagged;
  };

  /** 作成時の作業開始の結果（結果の文に添える。#503・#660）。 */
  const autoStartOf = new Map<
    string,
    | { kind: "started"; via: TaskAutoStartVia; override: boolean }
    | { kind: "skipped" }
  >();
  const autoStartText = (taskId: string): string | undefined => {
    const note = autoStartOf.get(taskId);
    autoStartOf.delete(taskId);
    if (note === undefined) return undefined;
    if (note.kind === "skipped") return AUTO_START_SKIPPED_TEXT;
    return note.override
      ? AUTO_START_OVERRIDE_TEXT[note.via]
      : AUTO_START_TEXT[note.via];
  };

  const createAndDescribe = (input: CreateTaskInput) => {
    const links = input.links?.length ?? 0;
    return Result.pipe(
      createOne(input),
      Result.andThen((task) =>
        Result.pipe(
          describeTask(task),
          Result.map((text) => ({ text, autoStart: autoStartText(task.id) })),
        ),
      ),
      Result.map(({ text, autoStart }) =>
        [
          "タスクを作成しました。",
          autoStart,
          links > 0
            ? `関連リンクを ${links} 件追加しました（id は下の関連リンクの一覧にあります）。`
            : undefined,
          text,
        ]
          .filter((line) => line !== undefined)
          .join("\n"),
      ),
    );
  };

  /** タスクを 1 件更新する。指定した項目だけを変える。 */
  const updateOne = (
    input: UpdateTaskInput,
  ): Result.Result<string, DesktopToolError> =>
    withTask(input.task_id, (task) => {
      const {
        task_id: _,
        environment_id,
        status: rawStatus,
        tags: tagTitles,
        edited_by,
        reason,
        ...rest
      } = input;
      const status = taskProgressFields.status.safeParse(rawStatus);
      if (!status.success) {
        return fail(
          `status: ${status.error.issues[0]?.message ?? "不正な値です。"}（${TASK_STATUS_CODES}）`,
        );
      }
      const fields = { ...rest, status: status.data };
      const changesFields = Object.values(fields).some(
        (value) => value !== undefined,
      );
      if (
        !changesFields &&
        environment_id === undefined &&
        tagTitles === undefined
      ) {
        return fail(
          "変える項目がありません。name・status・description・progress_note・due_date・environment_id・tags のうち、変えるものだけを指定してください。",
        );
      }
      return Result.pipe(
        Result.do(),
        // 先にタグを確かめ、無いタイトルがあれば何も変えない（#361）
        Result.bind("tagIds", () =>
          tagTitles === undefined
            ? Result.succeed(undefined)
            : tagIdsOf(tagTitles),
        ),
        // 先に環境を確かめ、見つからなければ何も変えない
        Result.bind("environment", () =>
          environment_id === undefined || environment_id === task.environmentId
            ? Result.succeed(undefined)
            : environmentOf(environment_id),
        ),
        Result.bind("updated", () =>
          changesFields
            ? createTaskToolHandlers(deps, task.id, origin).updateTask({
                ...fields,
                edited_by,
                reason,
              })
            : Result.succeed(undefined),
        ),
        Result.bind("moved", ({ environment }) =>
          environment === undefined
            ? Result.succeed(undefined)
            : Result.pipe(
                tasks.setEnvironment(task.id, environment.id),
                Result.inspect((after) =>
                  deps.recordChange?.({
                    kind: "task",
                    action: "update",
                    task: taskRef(after),
                    fields: [{ field: "environment" }],
                  }),
                ),
                Result.andThen(() => environments.listEnvironments()),
                Result.map((list) => {
                  const summary = list.find((e) => e.id === environment.id);
                  const mode = taskWikiModeOf(task);
                  if (mode === "task") {
                    return `環境を「${environment.name}」に移しました。タスク限定 Wiki を使い続けます。`;
                  }
                  if (mode === "both") {
                    return summary !== undefined && summary.wikiName === null
                      ? `環境を「${environment.name}」に移しました。この環境は Wiki を使っていないため、タスク限定 Wiki を利用します。`
                      : `環境を「${environment.name}」に移しました。環境の Wiki は「${summary?.wikiName ?? "（不明）"}」になり、タスク限定 Wiki と併用します。`;
                  }
                  return summary !== undefined && summary.wikiName === null
                    ? `環境を「${environment.name}」に移しました。この環境は Wiki を使っていません。`
                    : `環境を「${environment.name}」に移しました。参照する Wiki は「${summary?.wikiName ?? "（不明）"}」になります。`;
                }),
              ),
        ),
        Result.bind("tagged", ({ tagIds }) => {
          if (tagIds === undefined) return Result.succeed(undefined);
          const before =
            deps.recordChange === undefined
              ? undefined
              : deps.tags.tagsOfTask(task.id);
          return Result.pipe(
            deps.tags.setTaskTags(task.id, tagIds, "user"),
            Result.inspect((tags) => {
              if (before === undefined || Result.isFailure(before)) return;
              if (
                before.value.map((tag) => tag.id).join(",") ===
                tags.map((tag) => tag.id).join(",")
              )
                return;
              const current = tasks.getTask(task.id);
              if (Result.isSuccess(current)) {
                deps.recordChange?.({
                  kind: "task",
                  action: "update",
                  task: taskRef(current.value),
                  fields: [{ field: "tags" }],
                });
              }
            }),
            Result.map((tags) => `タグ: ${tagsText(tags)}`),
          );
        }),
        Result.map(({ updated, moved, environment, tagged }) =>
          [
            updated,
            moved,
            moved !== undefined && origin.source === "chat"
              ? "移動したタスクの会話では、次の質問から移動先の環境を使います。"
              : undefined,
            tagged,
            environment_id !== undefined && environment === undefined
              ? "環境はすでに指定のものです。"
              : undefined,
          ]
            .filter((line) => line !== undefined)
            .join("\n"),
        ),
      );
    });

  return {
    listTasks: (input: {
      updated_since?: string | undefined;
      query?: string | undefined;
      status?: readonly TaskStatus[] | undefined;
      environment_id?: string | undefined;
      format?: ResultFormat | undefined;
    }): Result.Result<string, DesktopToolError> =>
      Result.pipe(
        Result.do(),
        Result.bind("tasks", () => tasks.listTasks()),
        Result.bind("environments", () => environmentNames()),
        Result.andThen(({ tasks: all, environments: byId }) => {
          const environmentId = input.environment_id?.trim();
          if (
            environmentId !== undefined &&
            environmentId !== "" &&
            !byId.has(environmentId)
          ) {
            return fail(
              `環境が見つかりません（environment_id: ${environmentId}）。list_environments で id を確かめてください。`,
            );
          }
          const query = input.query?.trim().toLowerCase() ?? "";
          const statuses =
            input.status === undefined || input.status.length === 0
              ? undefined
              : new Set(input.status);
          const since =
            input.updated_since === undefined
              ? undefined
              : Date.parse(input.updated_since);
          const matched = all.filter((task) => {
            if (since !== undefined && task.updatedAt.getTime() <= since)
              return false;
            const environment = byId.get(task.environmentId ?? "");
            if (statuses !== undefined && !statuses.has(task.status)) {
              return false;
            }
            if (
              environmentId !== undefined &&
              environmentId !== "" &&
              task.environmentId !== environmentId
            ) {
              return false;
            }
            return (
              query === "" ||
              [task.name, environment?.name ?? ""].some((name) =>
                name.toLowerCase().includes(query),
              )
            );
          });
          if (input.format === "json") {
            return Result.succeed(
              toJson({
                count: matched.length,
                tasks: matched.map((task) =>
                  taskJson(task, byId.get(task.environmentId ?? "")),
                ),
              }),
            );
          }
          const filtered =
            since !== undefined ||
            query !== "" ||
            statuses !== undefined ||
            (environmentId !== undefined && environmentId !== "");
          if (matched.length === 0) {
            return Result.succeed(
              filtered
                ? `条件に一致するタスクはありません（${conditionsText(input, byId)}）。条件を外すと全件を返します。`
                : "monet にタスクはまだありません。create_task で作れます。",
            );
          }
          return Result.succeed(
            [
              filtered
                ? `タスク（${matched.length} 件。${conditionsText(input, byId)}）:`
                : `タスク（${matched.length} 件）:`,
              ...matched.map((task) =>
                taskLine(task, byId.get(task.environmentId ?? "")?.name),
              ),
            ].join("\n"),
          );
        }),
      ),

    listEnvironments: (): Result.Result<string, DesktopToolError> =>
      Result.pipe(
        environments.listEnvironments(),
        Result.map((list) =>
          list.length === 0
            ? "monet に環境はまだありません。create_task で新しい環境ごと作れます。"
            : [`環境（${list.length} 件）:`, ...list.map(environmentLine)].join(
                "\n",
              ),
        ),
      ),

    readTasks: (input: {
      task_ids: readonly string[];
    }): Result.Result<string, DesktopToolError> =>
      Result.pipe(
        checkBatchSize("read_tasks", input.task_ids.length),
        Result.map(() =>
          toJson(
            input.task_ids.map((task_id) => {
              const detail = withTask(task_id, taskDetail);
              return Result.isSuccess(detail)
                ? detail.value
                : { task_id, error: detail.error.message };
            }),
          ),
        ),
      ),
    getTask: (input: {
      task_id?: string | undefined;
      format?: ResultFormat | undefined;
    }): Result.Result<string, DesktopToolError> =>
      withTask(input.task_id, (task) =>
        input.format === "json"
          ? Result.pipe(taskDetail(task), Result.map(toJson))
          : describeTask(task),
      ),

    createTask: (
      input: CreateTaskInput,
    ): Result.Result<string, DesktopToolError> => createAndDescribe(input),

    /** 複数のタスクを作る。1 件の失敗で、ほかの要素の処理は止めない（#310）。 */
    createTasks: (input: {
      tasks: readonly CreateTaskInput[];
    }): Result.Result<string, DesktopToolError> =>
      Result.pipe(
        checkBatchSize("create_tasks", input.tasks.length),
        Result.andThen(() =>
          batchText(
            "作成",
            input.tasks.map((item) => {
              const created = createOne(item);
              return Result.isSuccess(created)
                ? {
                    ok: true as const,
                    taskId: created.value.id,
                    detail: [
                      `「${created.value.name}」${(item.links?.length ?? 0) > 0 ? `（関連リンク ${item.links?.length} 件）` : ""}`,
                      autoStartText(created.value.id),
                    ]
                      .filter((part) => part !== undefined)
                      .join(" "),
                  }
                : {
                    ok: false as const,
                    taskId: undefined,
                    reason: formatToolError(created.error),
                  };
            }),
          ),
        ),
      ),

    updateTask: (
      input: UpdateTaskInput,
    ): Result.Result<string, DesktopToolError> => updateOne(input),

    /** 複数のタスクを更新する。1 件の失敗で、ほかの要素の処理は止めない（#310）。 */
    updateTasks: (
      input: { tasks: readonly UpdateTaskInput[] },
      defaultTaskId?: string,
    ): Result.Result<string, DesktopToolError> =>
      Result.pipe(
        checkBatchSize("update_tasks", input.tasks.length),
        Result.andThen(() =>
          batchText(
            "更新",
            input.tasks.map((item) => {
              const taskId = item.task_id?.trim() || defaultTaskId;
              const updated =
                defaultTaskId !== undefined &&
                taskId !== defaultTaskId &&
                item.description !== undefined
                  ? fail(
                      "description を変更できるのは、この会話が属するタスクだけです。",
                    )
                  : updateOne({ ...item, task_id: taskId });
              return Result.isSuccess(updated)
                ? {
                    ok: true as const,
                    taskId: taskId ?? "",
                    detail: updated.value,
                  }
                : {
                    ok: false as const,
                    taskId,
                    reason: formatToolError(updated.error),
                  };
            }),
          ),
        ),
      ),

    addLink: (input: {
      task_id?: string | undefined;
      url: string;
      label?: string | undefined;
    }): Result.Result<string, DesktopToolError> =>
      withTask(input.task_id, (task) =>
        createTaskToolHandlers(deps, task.id, origin).addLink(input),
      ),

    updateLink: (input: {
      task_id?: string | undefined;
      id: string;
      url?: string | undefined;
      label?: string | undefined;
    }): Result.Result<string, DesktopToolError> =>
      withTask(input.task_id, (task) =>
        createTaskToolHandlers(deps, task.id, origin).updateLink(input),
      ),

    /** 関連リンクを消す（#540）。 */
    removeLink: (input: {
      task_id?: string | undefined;
      id: string;
    }): Result.Result<string, DesktopToolError> =>
      withTask(input.task_id, (task) =>
        createTaskToolHandlers(deps, task.id, origin).removeLink(input),
      ),

    /** チェック項目を足す（#501）。 */
    addChecklistItems: (input: {
      task_id?: string | undefined;
      items: readonly string[];
    }): Result.Result<string, DesktopToolError> =>
      withTask(input.task_id, (task) =>
        createTaskToolHandlers(deps, task.id, origin).addChecklistItems(input),
      ),

    /** チェック項目にチェックを付ける・外す、本文を変える（#501）。 */
    updateChecklistItem: (input: {
      task_id?: string | undefined;
      id: string;
      done?: boolean | undefined;
      text?: string | undefined;
    }): Result.Result<string, DesktopToolError> =>
      withTask(input.task_id, (task) =>
        createTaskToolHandlers(deps, task.id, origin).updateChecklistItem(
          input,
        ),
      ),

    listPages: (
      input: ListPagesInput & {
        task_id?: string | undefined;
      },
    ): Result.Result<string, DesktopToolError> =>
      withTask(input.task_id, (task) => wikiHandlers(task.id).listPages(input)),

    readPage: (input: {
      task_id?: string | undefined;
      id: string;
    }): Result.Result<string, DesktopToolError> =>
      withTask(input.task_id, (task) => wikiHandlers(task.id).readPage(input)),

    createPage: (input: {
      task_id?: string | undefined;
      title: string;
      aliases?: string[] | undefined;
      body: string;
      scope?: WikiNoteScope | undefined;
    }): Result.Result<string, DesktopToolError> =>
      withTask(input.task_id, (task) =>
        wikiHandlers(task.id).createPage(input),
      ),

    updatePage: (input: {
      task_id?: string | undefined;
      id: string;
      title?: string | undefined;
      aliases?: string[] | undefined;
      body?: string | undefined;
    }): Result.Result<string, DesktopToolError> =>
      withTask(input.task_id, (task) =>
        wikiHandlers(task.id).updatePage(input),
      ),

    editPage: (input: {
      task_id?: string | undefined;
      id: string;
      old_string: string;
      new_string: string;
      replace_all?: boolean | undefined;
    }): Result.Result<string, DesktopToolError> =>
      withTask(input.task_id, (task) => wikiHandlers(task.id).editPage(input)),
  };
};

export type DesktopToolHandlers = ReturnType<typeof createDesktopToolHandlers>;
