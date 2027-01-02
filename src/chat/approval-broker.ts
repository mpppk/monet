import { statSync } from "node:fs";
import type {
  CanUseTool,
  PermissionResult,
} from "@anthropic-ai/claude-agent-sdk";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { isTidyCall, TASK_READ_TOOL_NAMES } from "../task/tool-names.ts";
import { WIKI_READ_TOOL_NAMES, WIKI_TOOL_NAMES } from "../wiki/tool-names.ts";
import { ASK_USER_QUESTION_TOOL } from "./ask-user-question.ts";
import { CLAUDE_WORK_PLAN_TOOLS } from "./claude-work-plan.ts";
import {
  type ComputerUseApp,
  ELICITATION_TOOL,
  elicitationContent,
  elicitationForm,
} from "./elicitation.ts";
import {
  CHROME_FILE_UPLOAD_TOOL,
  directoriesToGrant,
  isReadInWorkspace,
  PATH_READ_TOOLS,
  type Workspace,
} from "./read-scope.ts";

import { VISUALIZATION_WIRE_NAME } from "./visualization.ts";

/**
 * Claude Code が自動で許可しない読み取り系のうち、monet が承認なしで許可するツール。
 * WebFetch は URL 経由で情報を外に送れるので含めない（docs/spikes/permissions.md）。
 * Wiki とタスクのツールは読むものだけ許可し、書き換えるものは承認を求める。
 * Read・Glob・Grep は、会話のディレクトリの中を読むときだけ許可する（`~/.ssh` などは承認を求める）。
 */
export const AUTO_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  "Read",
  "Glob",
  "Grep",
  "WebSearch",
  VISUALIZATION_WIRE_NAME,
  ...CLAUDE_WORK_PLAN_TOOLS,
  ...WIKI_READ_TOOL_NAMES,
  ...TASK_READ_TOOL_NAMES,
]);

export type ApprovalStatus = "pending" | "allowed" | "denied";

export { ASK_USER_QUESTION_TOOL } from "./ask-user-question.ts";

/** 未回答のまま返した理由（#422。Agent SDK の annotations[質問].unanswered）。 */
export type QuestionUnanswered = "dismissed" | "replied_in_chat";

/** 未回答の理由を annotations で返せる CLI の印（init の capabilities）。 */
export const ASK_USER_QUESTION_UNANSWERED_CAPABILITY =
  "ask_user_question_unanswered_v1";

/** UI に送る承認要求（data-approval パーツの data）。 */
export type ApprovalData = {
  approvalId: string;
  toolName: string;
  toolUseId: string | undefined;
  displayName: string | undefined;
  description: string | undefined;
  input: Record<string, unknown>;
  status: ApprovalStatus;
  /** 拒否の理由（拒否したときだけ）。 */
  message?: string;
  /** AskUserQuestion に答えた内容（質問文 → 答え。#422）。 */
  answers?: Record<string, string>;
  /** AskUserQuestion に答えずに返した理由（#422）。 */
  unanswered?: QuestionUnanswered;
  /**
   * 承認のカードに添える、入力だけでは分からない説明（#494。スレッドの移動先のタスク名と環境名など）。
   * 承認を求めた時点の内容をサーバで作る。
   */
  detail?: string;
  /**
   * 「このフォルダへのアクセスを許可」で足せるディレクトリ（#513）。会話のディレクトリの外を読むときに付ける。
   */
  grantableDirectories?: string[];
  /** 「このフォルダへのアクセスを許可」で許可したときに足したディレクトリ（#513）。 */
  grantedDirectories?: string[];
  /** 「この会話では許可」で許可した Computer Use のアプリ。 */
  grantedApp?: ComputerUseApp;
};

/** 承認要求への回答。AskUserQuestion には answers か unanswered で答える（#422）。 */
export type ApprovalResponse =
  | {
      behavior: "allow" | "deny";
      message?: string | undefined;
      /**
       * 許可するときに、カードの grantableDirectories を会話に足す（#513。「このフォルダへのアクセスを許可」）。
       */
      grantDirectories?: boolean | undefined;
    }
  | {
      answers: Record<string, string>;
      /** Computer Use のアプリを、この会話の間は確認なしで許可する（「この会話では許可」）。 */
      grantApp?: boolean | undefined;
    }
  | { unanswered: QuestionUnanswered };

/** 会話 → bundle ID → 許可したアプリ。 */
export type GrantedApps = Map<string, Map<string, ComputerUseApp>>;

export type ApprovalChunk = {
  type: "data-approval";
  id: string;
  data: ApprovalData;
};

export class ApprovalNotFoundError extends ErrorFactory({
  name: "ApprovalNotFoundError",
  message: (fields) => `Approval not found: ${fields.approvalId}`,
  fields: ErrorFactory.fields<{ approvalId: string }>(),
}) {}

/** Grep の起点がファイルか（ファイルなら、その親ディレクトリを足す）。 */
const isFile = (target: string): boolean => {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
};

export const DEFAULT_DENY_MESSAGE = "ユーザーが拒否しました。";
const ABORTED_MESSAGE = "生成が中断されたため、実行しませんでした。";

type Pending = {
  chatId: string;
  data: ApprovalData;
  resolve: (result: PermissionResult) => void;
  emit: (chunk: ApprovalChunk) => void;
  /** CLI が未回答の理由（annotations）を受け取れるか（#422）。 */
  supportsUnanswered: () => boolean;
};

/** 確認の対象の Computer Use のアプリ。Provider が照合できた要求にだけある。 */
const computerUseAppOf = (
  toolName: string,
  input: Record<string, unknown>,
): ComputerUseApp | undefined => {
  if (toolName !== ELICITATION_TOOL) return;
  const form = elicitationForm.safeParse(input);
  // 選択肢がある確認は、アプリへのアクセスだけの確認ではない
  return form.success && form.data.fields.length === 0
    ? form.data.app
    : undefined;
};

/** AskUserQuestion の入力の質問文。 */
const questionsOf = (input: Record<string, unknown>): string[] =>
  Array.isArray(input.questions)
    ? input.questions.flatMap((item) =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as { question?: unknown }).question === "string"
          ? [(item as { question: string }).question]
          : [],
      )
    : [];

/**
 * ツール実行の承認を、Claude Code の canUseTool と UI の間で受け渡す（開発計画 §2.4）。
 *
 * 1. canUseTool が呼ばれたら pending を登録し、data-approval（pending）を流す
 * 2. UI が respond() で答えると Promise を解決し、data-approval（allowed / denied）を流す
 * 3. 中断されたら pending を deny で解決する
 */
export const createApprovalBroker = (
  options: {
    grantedDirectories?: Map<string, Set<string>>;
    grantedApps?: GrantedApps;
    onPendingChange?: (chatId: string, pendingCount: number) => void;
    /**
     * 会話ごとに、承認を求めずに許可するツールの呼び出し（#565。Chrome の「monet に戻る」タブなど）。
     */
    autoAllow?: (
      chatId: string,
      toolName: string,
      input: Record<string, unknown>,
    ) => boolean;
    /** 承認のカードに添える説明（#494）。添えないツールでは undefined。 */
    describe?: (
      toolName: string,
      input: Record<string, unknown>,
      chatId: string,
    ) => string | undefined;
  } = {},
) => {
  const pending = new Map<string, Pending>();
  /**
   * 「このフォルダへのアクセスを許可」で会話に足したディレクトリ（#513）。会話の間（monet を起動している間）だけ
   * 覚えておき、次の質問からも Claude Code に渡す。別の会話（分岐した会話も）には引き継がない。
   */
  const granted = options.grantedDirectories ?? new Map<string, Set<string>>();
  const grantedFor = (chatId: string): string[] => [
    ...(granted.get(chatId) ?? []),
  ];

  /**
   * 「この会話では許可」で許可した Computer Use のアプリ（会話 → bundle ID → アプリ）。フォルダ（#513）と同じく、
   * monet を起動している間だけ覚え、別の会話（分岐した会話も）には引き継がない。
   */
  const grantedApps: GrantedApps = options.grantedApps ?? new Map();
  /** 許可したときより危険度が上がったアプリは、もう一度確認する。 */
  const isAppGranted = (chatId: string, app: ComputerUseApp): boolean => {
    const grant = grantedApps.get(chatId)?.get(app.id);
    return grant !== undefined && (grant.risk === "high" || app.risk === "low");
  };

  const countFor = (chatId: string) =>
    [...pending.values()].filter((p) => p.chatId === chatId).length;

  const settle = (
    approvalId: string,
    result: PermissionResult,
    message?: string,
    extra: Pick<
      ApprovalData,
      "answers" | "unanswered" | "grantedDirectories" | "grantedApp"
    > = {},
  ) => {
    const entry = pending.get(approvalId);
    if (entry === undefined) {
      return;
    }
    pending.delete(approvalId);
    const status: ApprovalStatus =
      result.behavior === "allow" ? "allowed" : "denied";
    entry.emit({
      type: "data-approval",
      id: approvalId,
      data: {
        ...entry.data,
        status,
        ...(message === undefined ? {} : { message }),
        ...extra,
      },
    });
    entry.resolve(result);
    options.onPendingChange?.(entry.chatId, countFor(entry.chatId));
  };

  /**
   * AskUserQuestion に答えずに返す（#422）。待ち続けないよう、答えの無い入力で許可する。
   * CLI が受け取れるなら、質問ごとに未回答の理由を annotations で伝える。
   */
  const settleUnanswered = (
    approvalId: string,
    entry: Pending,
    reason: QuestionUnanswered,
  ) => {
    const input = entry.data.input;
    settle(
      approvalId,
      {
        behavior: "allow",
        updatedInput: {
          ...input,
          answers: {},
          ...(entry.supportsUnanswered()
            ? {
                annotations: Object.fromEntries(
                  questionsOf(input).map((question) => [
                    question,
                    { unanswered: reason },
                  ]),
                ),
              }
            : {}),
        },
      },
      undefined,
      { unanswered: reason },
    );
  };

  return {
    /**
     * 会話ごとの canUseTool を作る。emit は ChatRunner のストリームにチャンクを書く関数。
     * workspace は会話が扱えるディレクトリ。Read・Glob・Grep は、この外を読むときに承認を求める。
     * capabilities は、CLI が init で知らせた機能（未回答の理由を返せるか。#422）。
     */
    createCanUseTool:
      (
        chatId: string,
        emit: (chunk: ApprovalChunk) => void,
        workspace: Workspace,
        capabilities: () => readonly string[] = () => [],
        /** 承認を待てない回答（#1244）で、待たずに返す理由。 */
        noWait?: string,
      ): CanUseTool =>
      (toolName, input, context) => {
        if (noWait !== undefined && isTidyCall(toolName, input))
          return Promise.resolve({ behavior: "allow", updatedInput: input });
        // 承認で足したディレクトリも、会話が読めるディレクトリに含める（#513）
        const current: Workspace = {
          cwd: workspace.cwd,
          additionalDirectories: [
            ...workspace.additionalDirectories,
            ...grantedFor(chatId),
          ],
        };
        if (
          AUTO_ALLOWED_TOOLS.has(toolName) &&
          (!PATH_READ_TOOLS.has(toolName) ||
            isReadInWorkspace({
              toolName,
              input,
              blockedPath: context.blockedPath,
              workspace: current,
            }))
        ) {
          return Promise.resolve({ behavior: "allow", updatedInput: input });
        }
        const grantable = directoriesToGrant({
          toolName,
          input,
          suggestions: context.suggestions,
          workspace: current,
          isFile,
        });
        // Claude in Chrome の添付は、外のファイルがあれば自動で許可しない（ツールの側で断られるため。#513）
        const autoAllowed =
          toolName !== ELICITATION_TOOL &&
          toolName !== WIKI_TOOL_NAMES.deleteVisualization &&
          options.autoAllow?.(chatId, toolName, input) === true &&
          !(toolName === CHROME_FILE_UPLOAD_TOOL && grantable.length > 0);
        if (autoAllowed) {
          return Promise.resolve({ behavior: "allow", updatedInput: input });
        }
        if (context.signal.aborted) {
          return Promise.resolve({
            behavior: "deny",
            message: ABORTED_MESSAGE,
          });
        }
        if (noWait !== undefined)
          return Promise.resolve({ behavior: "deny", message: noWait });
        // 利用者がいない自動の回答（noWait）では、許可済みのアプリも操作させない
        const app = computerUseAppOf(toolName, input);
        if (app !== undefined && isAppGranted(chatId, app))
          return Promise.resolve({
            behavior: "allow",
            updatedInput: { answers: {} },
          });
        const approvalId = crypto.randomUUID();
        const detail = options.describe?.(toolName, input, chatId);
        const data: ApprovalData = {
          approvalId,
          toolName,
          toolUseId: context.toolUseID,
          displayName: context.displayName,
          description: context.description,
          input,
          status: "pending",
          ...(detail === undefined ? {} : { detail }),
          ...(grantable.length === 0
            ? {}
            : { grantableDirectories: grantable }),
        };
        return new Promise<PermissionResult>((resolve) => {
          pending.set(approvalId, {
            chatId,
            data,
            resolve,
            emit,
            supportsUnanswered: () =>
              capabilities().includes(ASK_USER_QUESTION_UNANSWERED_CAPABILITY),
          });
          emit({ type: "data-approval", id: approvalId, data });
          options.onPendingChange?.(chatId, countFor(chatId));
          context.signal.addEventListener(
            "abort",
            () =>
              settle(
                approvalId,
                { behavior: "deny", message: ABORTED_MESSAGE },
                ABORTED_MESSAGE,
              ),
            { once: true },
          );
        });
      },

    /**
     * UI からの回答。別の会話の承認には答えられない。
     * AskUserQuestion（#422）は answers（質問文 → 答え）で答えると、その答えを入れた入力で許可する。
     * unanswered や拒否では、未回答として返す（Claude が待ち続けないように）。
     */
    respond: (
      input: { chatId: string; approvalId: string } & ApprovalResponse,
    ): Result.Result<void, ApprovalNotFoundError> => {
      const entry = pending.get(input.approvalId);
      if (entry === undefined || entry.chatId !== input.chatId) {
        return Result.fail(
          new ApprovalNotFoundError({ approvalId: input.approvalId }),
        );
      }
      if (
        entry.data.toolName === ELICITATION_TOOL &&
        !("behavior" in input && input.behavior === "deny")
      ) {
        const form = elicitationForm.safeParse(entry.data.input);
        if (
          !form.success ||
          !("answers" in input) ||
          !elicitationContent(form.data, input.answers)
        ) {
          return Result.fail(
            new ApprovalNotFoundError({ approvalId: input.approvalId }),
          );
        }
        const app = computerUseAppOf(entry.data.toolName, entry.data.input);
        if (input.grantApp === true) {
          // 識別できない要求は、会話の間の許可にも、今回だけの許可にも読み替えない
          if (app === undefined)
            return Result.fail(
              new ApprovalNotFoundError({ approvalId: input.approvalId }),
            );
          const apps = grantedApps.get(entry.chatId) ?? new Map();
          apps.set(app.id, app);
          grantedApps.set(entry.chatId, apps);
        }
        settle(
          input.approvalId,
          { behavior: "allow", updatedInput: { answers: input.answers } },
          undefined,
          {
            answers: input.answers,
            ...(input.grantApp === true && app !== undefined
              ? { grantedApp: app }
              : {}),
          },
        );
        // 同じアプリへの確認がほかにも待っていれば、続けて許可する
        if (input.grantApp === true) {
          for (const [approvalId, other] of pending) {
            const target = computerUseAppOf(
              other.data.toolName,
              other.data.input,
            );
            if (
              other.chatId === entry.chatId &&
              target !== undefined &&
              isAppGranted(other.chatId, target)
            )
              settle(
                approvalId,
                { behavior: "allow", updatedInput: { answers: {} } },
                undefined,
                { answers: {}, grantedApp: target },
              );
          }
        }
        return Result.succeed();
      }
      if (entry.data.toolName === ASK_USER_QUESTION_TOOL) {
        if ("answers" in input) {
          settle(
            input.approvalId,
            {
              behavior: "allow",
              updatedInput: { ...entry.data.input, answers: input.answers },
            },
            undefined,
            { answers: input.answers },
          );
        } else {
          settleUnanswered(
            input.approvalId,
            entry,
            "unanswered" in input ? input.unanswered : "dismissed",
          );
        }
        return Result.succeed();
      }
      if (!("behavior" in input)) {
        return Result.fail(
          new ApprovalNotFoundError({ approvalId: input.approvalId }),
        );
      }
      const directories = entry.data.grantableDirectories ?? [];
      if (
        input.behavior === "allow" &&
        input.grantDirectories === true &&
        directories.length > 0
      ) {
        // その会話の Claude Code のセッションに足し、monet の会話が読める範囲にも足す（#513）
        const set = granted.get(entry.chatId) ?? new Set<string>();
        for (const directory of directories) set.add(directory);
        granted.set(entry.chatId, set);
        settle(
          input.approvalId,
          {
            behavior: "allow",
            updatedInput: entry.data.input,
            updatedPermissions: [
              { type: "addDirectories", directories, destination: "session" },
            ],
          },
          undefined,
          { grantedDirectories: directories },
        );
      } else if (input.behavior === "allow") {
        settle(input.approvalId, {
          behavior: "allow",
          updatedInput: entry.data.input,
        });
      } else {
        const message =
          input.message?.trim() === "" || input.message === undefined
            ? DEFAULT_DENY_MESSAGE
            : input.message;
        settle(input.approvalId, { behavior: "deny", message }, message);
      }
      return Result.succeed();
    },

    /**
     * 会話の答えていない AskUserQuestion を、未回答として返す（#422。質問中にチャットで返信したとき）。
     * 返した数を返す。
     */
    dismissQuestions: (chatId: string, reason: QuestionUnanswered): number => {
      let count = 0;
      for (const [approvalId, entry] of pending) {
        if (
          entry.chatId === chatId &&
          entry.data.toolName === ASK_USER_QUESTION_TOOL
        ) {
          settleUnanswered(approvalId, entry, reason);
          count++;
        }
      }
      return count;
    },

    /** 会話の保留中の承認をすべて拒否する（生成を止めたときなど）。 */
    denyAll: (chatId: string): void => {
      for (const [approvalId, entry] of pending) {
        if (entry.chatId === chatId) {
          settle(
            approvalId,
            { behavior: "deny", message: ABORTED_MESSAGE },
            ABORTED_MESSAGE,
          );
        }
      }
    },

    /** 「このフォルダへのアクセスを許可」で会話に足したディレクトリ（#513）。 */
    grantedDirectories: grantedFor,

    /** 「この会話では許可」で許可している Computer Use のアプリ。 */
    grantedApps: (chatId: string): ComputerUseApp[] => [
      ...(grantedApps.get(chatId)?.values() ?? []),
    ],

    /** アプリの許可を取り消す。次のアクセスから、もう一度確認する。 */
    revokeApp: (chatId: string, appId: string): void => {
      grantedApps.get(chatId)?.delete(appId);
    },

    pendingFor: (chatId: string): ApprovalData[] =>
      [...pending.values()]
        .filter((entry) => entry.chatId === chatId)
        .map((entry) => entry.data),
  };
};

export type ApprovalBroker = ReturnType<typeof createApprovalBroker>;
