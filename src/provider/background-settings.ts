/**
 * 外部の接続を使わない裏の生成用。settingSources だけでは、接続待ちを有効にした
 * Claude Code から起動されたときに利用者の MCP が読み込まれる（#1221）。
 * 認証付きリンクの取得やタスクの下書きでは、読み取り用の接続を使うため適用しない。
 */
export const backgroundSettings = () => ({
  settingSources: [] as [],
  strictMcpConfig: true,
  mcpServers: {},
  tools: [] as string[],
  persistSession: false,
  maxTurns: 1,
});
