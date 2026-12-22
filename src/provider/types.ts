import type {
  CanUseTool,
  McpServerConfig,
  Options,
  PermissionMode,
  Query,
  SDKControlGetContextUsageResponse,
  SDKMessage,
  SDKRateLimitInfo,
  SDKUserMessage,
  SettingSource,
} from "@anthropic-ai/claude-agent-sdk";
import type { SubagentSdkEvent } from "../chat/subagent.ts";

/** Agent SDK の `query()` と同じ形の関数。テストでは fixture を流す実装に差し替える。 */
export type QueryFunction = (params: {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options?: Options;
}) => Query | AsyncIterable<SDKMessage>;

/** Provider 全体の設定。起動時に 1 回決まるもの。 */
import type { SteeringInput } from "./steering.ts";

export type ClaudeCodeProviderSettings = {
  /** 利用者の `claude` 実行ファイル。単一バイナリでは必須（docs/spikes/compile-agent-sdk.md）。 */
  pathToClaudeCodeExecutable?: string;
  /** ツールが操作する作業ディレクトリ。既定は process.cwd()。 */
  cwd?: string;
  /** 読み込む Claude Code の設定。既定は user / project / local すべて。 */
  settingSources?: SettingSource[];
  /** `claude_code` preset のシステムプロンプトに追記する文字列。 */
  appendSystemPrompt?: string;
  /**
   * preset の代わりに使うシステムプロンプト。指定すると appendSystemPrompt は使わない。
   * 用語抽出など、Claude Code の機能が要らない軽い呼び出しに使う。
   */
  systemPrompt?: string;
  /** 使える組み込みツール。`[]` ですべて無効にする（既定は Claude Code のすべて）。 */
  tools?: string[];
  /** false ならセッションを ~/.claude に保存しない（resume できない）。 */
  persistSession?: boolean;
  /** 1 回の呼び出しで回すターン数の上限。 */
  maxTurns?: number;
  /** ツール実行の承認。承認フロー（#29）から渡す。 */
  canUseTool?: CanUseTool;
  /** Claude に渡す MCP サーバ（in-process のサーバを含む）。 */
  mcpServers?: Record<string, McpServerConfig>;
  /** ツール名の別名マッピング（組み込みツール名を評価用の MCP ツールへ振り替えるなど。#960）。 */
  toolAliases?: Record<string, string>;
  strictMcpConfig?: boolean;
  /** Claude Agent SDK のフック（PostToolUse など。#565）。 */
  hooks?: Options["hooks"];
  /** 既定の permission mode。 */
  permissionMode?: PermissionMode;
  /** Claude Code に渡す環境変数。省略時は process.env。 */
  env?: Record<string, string | undefined>;
  /** サブスクリプションの利用枠の情報が届いたとき（rate_limit_event、#116）。 */
  onRateLimit?: (info: SDKRateLimitInfo) => void;
  /**
   * 回答（result）のあとに、Agent SDK の getContextUsage({ detail: "summary" }) で取れた
   * コンテキストの使用量（#245）。指定すると、取り終えるまで入力を開けておく（streaming input）。
   * スラッシュコマンドの送信では取らない。取れなければ呼ばない。
   */
  onContextUsage?: (usage: SDKControlGetContextUsageResponse) => void;
  /** サブエージェントの開始・進捗・終了イベントが届いたとき（#416）。 */
  onSubagentEvent?: (event: SubagentSdkEvent) => void;
  steering?: SteeringInput;
  /** Agent SDK の query() の差し替え（テスト用）。 */
  query?: QueryFunction;
};

/**
 * 呼び出しごとの設定。`streamText({ providerOptions: { "claude-code": … } })` で渡す。
 * effort は AI SDK 標準の `reasoning` オプションで渡す。
 */
export type ClaudeCodeCallOptions = {
  /** resume するセッション ID。無ければ新規セッション。 */
  sessionId?: string;
  /** クラウドから最初の質問とともに取り込む ID。 */
  teleport?: string;
  /** 再生成・編集で巻き戻す地点（直前のターンの最後の assistant uuid）。 */
  resumeSessionAt?: string;
  /** true なら resume 時に新しいセッションへ分岐する。 */
  forkSession?: boolean;
  /**
   * 質問の前に別の text ブロックとして渡す参照資料（Wiki の抜粋など）。
   * resume でもターンごとに届く（docs/spikes/per-turn-context.md）。
   */
  context?: string;
  /** この呼び出しの作業ディレクトリ。無ければ Provider の設定（cwd）。 */
  cwd?: string;
  /** 作業ディレクトリのほかに Claude Code が扱えるディレクトリ（--add-dir）。 */
  additionalDirectories?: string[];
  /** Codex の Fast モード。true で Fast、false で標準を明示指定する。未指定は Codex の設定に従う。 */
  fastMode?: boolean;
};

export const PROVIDER_NAME = "claude-code";

/** モデル ID。エイリアス（Claude Code が解決する）かフル ID。 */
export type ClaudeCodeModelId =
  | "default"
  | "opus"
  | "sonnet"
  | "fable"
  | "haiku"
  | (string & {});
