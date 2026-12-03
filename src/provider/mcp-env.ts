/**
 * 会話のターンで Claude Code に渡す環境変数（#414）。
 *
 * monet はターンごとに Claude Code を起動し直す（resume）。Claude Code は既定では、非対話の起動で
 * MCP サーバ（claude.ai のコネクタを含む）の接続を待たずにターンを始めるので、ターンの開始時点では
 * コネクタが接続中（pending）で、ツール一覧に入らない。最初のツール実行のあとに接続が終わって
 * 一覧に戻るため、毎ターン「コネクタが切断された」ように見える。
 *
 * `MCP_CONNECTION_NONBLOCKING=0` にすると、ターンを始める前に接続を待つ（Claude Code が上限
 * `MCP_CONNECT_TIMEOUT_MS`、既定 5 秒まで待ち、それ以上は裏で接続を続けたまま始める）。
 * Claude Code の中から monet を起動すると `MCP_CONNECTION_NONBLOCKING=true` を引き継ぐことがあるので、
 * 引き継いだ値があっても上書きする。
 */
export const waitForMcpConnections = (
  env: Record<string, string | undefined>,
): Record<string, string | undefined> => ({
  ...env,
  MCP_CONNECTION_NONBLOCKING: "0",
});
