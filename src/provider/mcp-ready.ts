import type {
  McpServerStatus,
  Query,
  SDKSystemMessage,
} from "@anthropic-ai/claude-agent-sdk";

/** MCP サーバの接続完了（pending 解消）を待つ上限（ms）。 */
export const DEFAULT_MCP_READY_TIMEOUT_MS = 10_000;
/** 前ターンまで繋がっていた claude.ai コネクタが一覧に現れるのを待つ上限（ms）。 */
export const DEFAULT_MISSING_CONNECTOR_GRACE_MS = 5_000;
/** mcpServerStatus() のポーリング間隔（ms）。 */
export const DEFAULT_MCP_POLL_INTERVAL_MS = 150;
/** 回答完了時に接続済みコネクタを記録するための問い合わせ上限（ms）。 */
export const DEFAULT_MCP_SNAPSHOT_TIMEOUT_MS = 1_500;

export type McpReadyOptions = {
  /** pending の MCP サーバが落ち着くまで待つ上限（ms）。 */
  timeoutMs?: number;
  /** 前ターンで接続済みだった claude.ai コネクタが一覧に出るまで待つ上限（ms）。 */
  missingGraceMs?: number;
  /** ポーリング間隔（ms）。 */
  pollIntervalMs?: number;
};

type McpCapableQuery = Pick<
  Query,
  "initializationResult" | "mcpServerStatus" | "reconnectMcpServer"
>;

/** claude.ai のクラウドコネクタ（Slack・Google Drive など）かどうかを判定する。 */
export const isClaudeAiConnector = (
  server: Pick<McpServerStatus, "name" | "scope" | "source" | "config">,
): boolean =>
  server.scope === "claudeai" ||
  server.source === "claudeai" ||
  server.config?.type === "claudeai-proxy" ||
  server.name.startsWith("claude.ai ");

/**
 * セッションごと・アカウント全体で直近に接続していた claude.ai コネクタ名を記憶する（#414）。
 * 新しいターン（--resume）の起動直後は claude.ai コネクタ一覧の非同期取得がまだ終わっていないことがあるため、
 * 前ターンで繋がっていたコネクタが一覧に現れて接続完了するまで送信を待つ判断に使う。
 */
export class ClaudeAiConnectorTracker {
  private readonly bySession = new Map<string, Set<string>>();
  private latestAccount = new Set<string>();

  /** 該当セッション（無ければアカウント直近）で接続済みだった claude.ai コネクタ名。 */
  expected(sessionId: string | undefined): readonly string[] {
    if (sessionId !== undefined) {
      const sessionSet = this.bySession.get(sessionId);
      if (sessionSet !== undefined) return [...sessionSet];
    }
    return [...this.latestAccount];
  }

  /** ターン開始前の確認で見つかった接続済み claude.ai コネクタを追加記録する（未接続でも既存の記憶は消さない）。 */
  mergeFromStatus(
    sessionId: string | undefined,
    servers: readonly McpServerStatus[],
  ): void {
    const connected = servers
      .filter(
        (server) =>
          server.status === "connected" && isClaudeAiConnector(server),
      )
      .map((server) => server.name);
    if (connected.length === 0) return;
    if (sessionId !== undefined) {
      const sessionSet = this.bySession.get(sessionId) ?? new Set<string>();
      for (const name of connected) sessionSet.add(name);
      this.bySession.set(sessionId, sessionSet);
    }
    for (const name of connected) this.latestAccount.add(name);
  }

  /** ターン完了時の mcpServerStatus() の結果で接続済みの claude.ai コネクタを確定更新する。 */
  recordFromStatus(
    sessionId: string | undefined,
    servers: readonly McpServerStatus[],
  ): void {
    const connected = new Set(
      servers
        .filter(
          (server) =>
            server.status === "connected" && isClaudeAiConnector(server),
        )
        .map((server) => server.name),
    );
    if (sessionId !== undefined) {
      this.bySession.set(sessionId, connected);
    }
    this.latestAccount = new Set(connected);
  }

  /** system/init メッセージに含まれる接続済み claude.ai コネクタを追加記録する。 */
  recordFromInit(message: SDKSystemMessage): void {
    const connected = (message.mcp_servers ?? [])
      .filter(
        (server) =>
          server.status === "connected" &&
          (server.source === "claudeai" ||
            server.name.startsWith("claude.ai ")),
      )
      .map((server) => server.name);
    if (connected.length === 0) return;
    const sessionSet =
      this.bySession.get(message.session_id) ?? new Set<string>();
    for (const name of connected) {
      sessionSet.add(name);
      this.latestAccount.add(name);
    }
    this.bySession.set(message.session_id, sessionSet);
  }

  /** テスト用: 記憶を消す。 */
  clear(): void {
    this.bySession.clear();
    this.latestAccount.clear();
  }
}

export const defaultConnectorTracker = new ClaudeAiConnectorTracker();

const sleepWithAbort = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

const raceTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T | undefined> => {
  if (timeoutMs <= 0 || signal?.aborted) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        onAbort = () => resolve(undefined);
        signal?.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) {
      signal?.removeEventListener("abort", onAbort);
    }
  }
};

const asMcpCapable = (
  messages: Query | AsyncIterable<unknown>,
): Partial<McpCapableQuery> => messages as Partial<McpCapableQuery>;

/**
 * 回答開始前に、Claude Code の初期化と MCP サーバ（特に claude.ai のコネクタ）の接続完了を待つ（#414）。
 * - mcpServerStatus() を持たないテスト用の query() では何もしない
 * - pending のサーバが消えるまで、また前ターンで繋がっていた claude.ai コネクタが現れて落ち着くまで待つ
 * - 前ターンで繋がっていた claude.ai コネクタが一時的に failed の場合は 1 回だけ reconnectMcpServer() を試す
 * - needs-auth / disabled は待たず、タイムアウトや中断で必ず抜けて本体の回答を止めない
 */
export const waitForMcpServersReady = async (params: {
  messages: Query | AsyncIterable<unknown>;
  expectedClaudeAiServers: readonly string[];
  signal?: AbortSignal;
  options?: McpReadyOptions;
}): Promise<McpServerStatus[] | undefined> => {
  const query = asMcpCapable(params.messages);
  if (typeof query.mcpServerStatus !== "function") return undefined;

  const timeoutMs = params.options?.timeoutMs ?? DEFAULT_MCP_READY_TIMEOUT_MS;
  const missingGraceMs = Math.min(
    params.options?.missingGraceMs ?? DEFAULT_MISSING_CONNECTOR_GRACE_MS,
    timeoutMs,
  );
  const pollIntervalMs =
    params.options?.pollIntervalMs ?? DEFAULT_MCP_POLL_INTERVAL_MS;
  const startedAt = Date.now();
  const remainingMs = () => timeoutMs - (Date.now() - startedAt);

  if (typeof query.initializationResult === "function") {
    const init = await raceTimeout(
      query.initializationResult(),
      remainingMs(),
      params.signal,
    );
    if (init === undefined || params.signal?.aborted) return undefined;
  }

  const expectedSet = new Set(params.expectedClaudeAiServers);
  const reconnected = new Set<string>();
  let latest: McpServerStatus[] | undefined;

  while (!params.signal?.aborted) {
    const left = remainingMs();
    if (left <= 0) break;

    const servers = await raceTimeout(
      query.mcpServerStatus(),
      left,
      params.signal,
    );
    if (servers === undefined || params.signal?.aborted) break;
    latest = servers;

    const byName = new Map(servers.map((server) => [server.name, server]));

    // 前ターンで接続済みだった claude.ai コネクタが一時的に failed なら 1 回だけ再接続を試す
    if (typeof query.reconnectMcpServer === "function") {
      const toReconnect = servers.filter(
        (server) =>
          server.status === "failed" &&
          expectedSet.has(server.name) &&
          !reconnected.has(server.name) &&
          isClaudeAiConnector(server),
      );
      if (toReconnect.length > 0) {
        for (const server of toReconnect) {
          reconnected.add(server.name);
        }
        await Promise.all(
          toReconnect.map((server) =>
            raceTimeout(
              query.reconnectMcpServer?.(server.name) ?? Promise.resolve(),
              Math.max(0, remainingMs()),
              params.signal,
            ),
          ),
        );
        continue;
      }
    }

    const hasPending = servers.some((server) => server.status === "pending");
    const elapsed = Date.now() - startedAt;
    const missingExpected =
      elapsed < missingGraceMs &&
      params.expectedClaudeAiServers.some((name) => !byName.has(name));

    if (!hasPending && !missingExpected) {
      break;
    }

    const waitMs = Math.min(pollIntervalMs, Math.max(0, remainingMs()));
    if (waitMs <= 0) break;
    await sleepWithAbort(waitMs, params.signal);
  }

  return latest;
};

/** 回答完了時に接続済み MCP サーバ一覧を短時間で読み取る（次ターンの期待コネクタ記録用）。 */
export const readMcpServerStatus = async (
  messages: Query | AsyncIterable<unknown>,
  signal?: AbortSignal,
): Promise<McpServerStatus[] | undefined> => {
  const query = asMcpCapable(messages);
  if (typeof query.mcpServerStatus !== "function") return undefined;
  return raceTimeout(
    query.mcpServerStatus(),
    DEFAULT_MCP_SNAPSHOT_TIMEOUT_MS,
    signal,
  );
};
