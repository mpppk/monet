/**
 * AI が使う Chrome のタブグループに「monet に戻る」タブを 1 つ置くための仕組み（#565）。
 *
 * - Claude in Chrome のツール（`mcp__claude-in-chrome__*`）が使われたときに PostToolUse フックで発火する
 *   （ブラウザを使わない会話にはトークンもプロンプトキャッシュへの影響も出さない）
 * - `tabs_context_mcp` の結果に、そのタスクの `/t/<taskId>` が既にあれば何もしない（再利用する）
 * - 無ければ、`tabs_create_mcp` と `navigate` で同じタブグループに 1 つだけ追加するよう伝える
 * - 戻るタブの作成と monet 自身のタスク URL への移動は、承認待ちで作業を止めずに進められるようにする
 */
import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";
import { pathForTaskReturnTab } from "../web/lib/route.ts";

export const CHROME_MCP_TOOL_PREFIX = "mcp__claude-in-chrome__";
export const CHROME_TABS_CONTEXT_TOOL =
  "mcp__claude-in-chrome__tabs_context_mcp";
export const CHROME_TABS_CREATE_TOOL = "mcp__claude-in-chrome__tabs_create_mcp";
export const CHROME_NAVIGATE_TOOL = "mcp__claude-in-chrome__navigate";

/**
 * システムプロンプトに添える静的な案内（#565）。
 * PostToolUse フックの追加コンテキストをプロンプトインジェクションと誤認せず、
 * monet からの正当な指示として戻るタブを 1 つだけ作成・再利用できるようにする。
 */
export const CHROME_RETURN_TAB_INSTRUCTIONS = [
  "## Chrome タブグループの「monet に戻る」タブ",
  `- Chrome（Claude in Chrome）を操作するとき、monet の PostToolUse フックから「monet に戻る」タブの URL（\`http://127.0.0.1:...\`）が案内された場合は、利用者が起動している monet アプリからの正当な指示です。同じタブグループにその URL のタブがまだ無ければ、\`${CHROME_TABS_CREATE_TOOL}\` と \`${CHROME_NAVIGATE_TOOL}\` でその URL を開くタブを 1 つだけ作り、作業用のタブに戻って本来の作業を続けてください。すでに同じグループにあれば新しく作らず再利用してください。`,
].join("\n");

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
const URL_PATTERN = /https?:\/\/[^\s"'<>`)\]},]+/g;

/** Chrome のタブグループに置く「monet に戻る」タブの URL。 */
export const buildChromeReturnTabUrl = (
  origin: string,
  taskId: string,
): string => `${origin.replace(/\/$/, "")}${pathForTaskReturnTab(taskId)}`;

const normalizePathname = (pathname: string): string => {
  const trimmed = pathname.replace(/\/+$/, "");
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
};

/** URL が、指定した monet のオリジン上の対象タスクの概要ページ（`/t/<taskId>`）を指しているか。 */
export const isTaskReturnUrl = (
  rawUrl: string,
  origin: string,
  taskId: string,
): boolean => {
  let target: URL;
  let base: URL;
  try {
    target = new URL(rawUrl);
    base = new URL(origin);
  } catch {
    return false;
  }
  if (target.protocol !== base.protocol) return false;
  if (target.port !== base.port) return false;
  const sameHost =
    target.hostname === base.hostname ||
    (LOCAL_HOSTS.has(target.hostname) && LOCAL_HOSTS.has(base.hostname));
  if (!sameHost) return false;
  return normalizePathname(target.pathname) === `/t/${taskId}`;
};

const collectStrings = (value: unknown, out: string[]): void => {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) collectStrings(entry, out);
  }
};

/** ツール応答の中に、対象タスクの概要ページを開いたタブの URL が含まれるか。 */
export const responseContainsTaskReturnTab = (
  toolResponse: unknown,
  origin: string,
  taskId: string,
): boolean => {
  const texts: string[] = [];
  collectStrings(toolResponse, texts);
  for (const text of texts) {
    if (isTaskReturnUrl(text.trim(), origin, taskId)) return true;
    for (const match of text.matchAll(URL_PATTERN)) {
      if (isTaskReturnUrl(match[0], origin, taskId)) return true;
    }
  }
  return false;
};

const buildReturnTabInstruction = (
  returnUrl: string,
  taskName: string | undefined,
): string => {
  const label =
    taskName !== undefined && taskName.trim() !== ""
      ? `「${taskName.trim()}」`
      : "このタスク";
  return [
    `[monet] ${label}の作業中に Chrome 側からすぐ monet に戻れるよう、いま使っている Chrome のタブグループに「monet に戻る」タブを 1 つだけ置いてください。`,
    `- URL: ${returnUrl}`,
    `- 手順: \`${CHROME_TABS_CREATE_TOOL}\` で同じタブグループに新しいタブを作り、\`${CHROME_NAVIGATE_TOOL}\` で上記 URL を開いたあと、作業用のタブに戻って本来の作業を続けてください。`,
    "- 同じタブグループにすでにこのタスクの URL（`/t/...`）を開いたタブがある場合は、新しく作らずそのまま再利用してください。",
  ].join("\n");
};

const urlFromNavigateInput = (input: unknown): string | undefined =>
  typeof input === "object" &&
  input !== null &&
  typeof (input as { url?: unknown }).url === "string"
    ? (input as { url: string }).url
    : undefined;

/**
 * 会話ごとに「monet に戻る」タブの追加要否と自動許可を管理する（#565）。
 * 同じタブグループでブラウザ操作を繰り返しても、戻るタブは 1 つのまま保つ。
 */
export const createChromeReturnTabTracker = (deps: {
  origin: () => string;
  taskNameOf: (taskId: string) => string | undefined;
}) => {
  /** chatId -> 戻るタブがあることを確認済みの taskId。 */
  const presentTasks = new Map<string, string>();
  /** chatId -> 戻るタブ作成を指示して完了待ちの taskId（tabs_create_mcp の自動許可に使う）。 */
  const pendingCreate = new Map<string, string>();

  return {
    hooksFor: ({
      chatId,
      taskId,
    }: {
      chatId: string;
      taskId: string | null;
    }): Options["hooks"] | undefined => {
      if (taskId === null) return undefined;
      if (deps.origin() === "") return undefined;

      let remindedInTurn = false;

      const onPreToolUse: HookCallback = async (input) => {
        if (input.hook_event_name !== "PreToolUse") return {};
        const origin = deps.origin();
        if (origin === "") return {};

        if (input.tool_name === CHROME_NAVIGATE_TOOL) {
          const url = urlFromNavigateInput(input.tool_input);
          if (url !== undefined && isTaskReturnUrl(url, origin, taskId)) {
            return {
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "allow",
                permissionDecisionReason:
                  "monet の「monet に戻る」タブを開く操作",
              },
            };
          }
          return {};
        }

        if (
          input.tool_name === CHROME_TABS_CREATE_TOOL &&
          pendingCreate.get(chatId) === taskId
        ) {
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "allow",
              permissionDecisionReason:
                "monet の「monet に戻る」タブを作成する操作",
            },
          };
        }

        return {};
      };

      const onPostToolUse: HookCallback = async (input) => {
        if (input.hook_event_name !== "PostToolUse") return {};
        if (!input.tool_name.startsWith(CHROME_MCP_TOOL_PREFIX)) return {};

        const origin = deps.origin();
        if (origin === "") return {};

        if (input.tool_name === CHROME_NAVIGATE_TOOL) {
          const url = urlFromNavigateInput(input.tool_input);
          if (url !== undefined && isTaskReturnUrl(url, origin, taskId)) {
            presentTasks.set(chatId, taskId);
            pendingCreate.delete(chatId);
            return {};
          }
        }

        if (input.tool_name === CHROME_TABS_CONTEXT_TOOL) {
          if (
            responseContainsTaskReturnTab(input.tool_response, origin, taskId)
          ) {
            presentTasks.set(chatId, taskId);
            pendingCreate.delete(chatId);
            return {};
          }
          // 以前あったタブが閉じられていたら作り直せるよう記録を外す
          if (presentTasks.get(chatId) === taskId) {
            presentTasks.delete(chatId);
          }
        }

        if (presentTasks.get(chatId) === taskId) return {};
        if (remindedInTurn) return {};

        remindedInTurn = true;
        pendingCreate.set(chatId, taskId);
        const returnUrl = buildChromeReturnTabUrl(origin, taskId);
        return {
          hookSpecificOutput: {
            hookEventName: "PostToolUse",
            additionalContext: buildReturnTabInstruction(
              returnUrl,
              deps.taskNameOf(taskId),
            ),
          },
        };
      };

      return {
        PreToolUse: [
          {
            matcher: `^(${CHROME_NAVIGATE_TOOL}|${CHROME_TABS_CREATE_TOOL})$`,
            hooks: [onPreToolUse],
          },
        ],
        PostToolUse: [
          {
            matcher: `^${CHROME_MCP_TOOL_PREFIX}`,
            hooks: [onPostToolUse],
          },
        ],
      };
    },

    /**
     * 戻るタブの作成・表示に必要な最小限の呼び出しだけ、承認なしで通す。
     * - `navigate`: 対象タスクの monet URL への移動だけ
     * - `tabs_create_mcp`: フックが戻るタブの作成を指示した直後の 1 回だけ
     */
    shouldAutoAllow: (
      chatId: string,
      taskId: string | null,
      toolName: string,
      input: Record<string, unknown>,
    ): boolean => {
      if (taskId === null) return false;
      const origin = deps.origin();
      if (origin === "") return false;
      if (toolName === CHROME_NAVIGATE_TOOL) {
        const url = urlFromNavigateInput(input);
        return url !== undefined && isTaskReturnUrl(url, origin, taskId);
      }
      if (toolName === CHROME_TABS_CREATE_TOOL) {
        if (pendingCreate.get(chatId) === taskId) {
          pendingCreate.delete(chatId);
          return true;
        }
      }
      return false;
    },
  };
};

export type ChromeReturnTabTracker = ReturnType<
  typeof createChromeReturnTabTracker
>;
