# Codex の Computer Use: アプリへのアクセスの確認

2026-12-29、Codex CLI 0.177.4 / `unified-computer-use@openai-bundled`（macOS）で確認した。

## 要求の形

アプリへの操作（状態の読み取り・クリック・キー入力など）のたびに `mcpServer/elicitation/request` が届く。計算機を 5 回操作すると 5 回届いた。`requestedSchema.properties` は空で、対象は `_meta` に入る。

| 項目 | 値 |
| --- | --- |
| `serverName` | `cua_repl` |
| `_meta.connector_id` / `codex_approval_kind` | `computer-use` / `mcp_tool_call` |
| `_meta.tool_params.app` | bundle ID（`com.apple.calculator`） |
| `_meta.tool_name` | `get_app_state`, `click`, `press_key` など |
| `_meta.persist` | Codex が認める許可の範囲（`["session", "always"]` など） |
| `_meta.riskLevel` | `low` / `high` |
| `_meta.callId` | 実行中の `mcpToolCall` の id |

録音の確認も同じ `connector_id` を使うが、`codex_request_type: "approval_request"` があり、`tool_params` は空。

## 出どころの確かめ方

- `_meta` は MCP サーバの自己申告なので、それだけでは信用しない。`callId` を、Codex が `item/started` で知らせた実行中の `mcpToolCall` の `server` と `pluginId` と照合する。
- 確認を出す `nodeRepl.createElicitation` は、信頼済みのコードを動かすワーカーにだけある。モデルが `cua_repl` の `js` に渡すコードからは呼べない。

判定は `src/chat/elicitation.ts` の `readComputerUseApp`。1 つでも合わなければ「この会話では許可」を出さず、毎回確認する。Codex の更新で形が変わったときも、毎回の確認に戻る。

## 許可を monet で覚える理由

応答に `_meta: { persist: "session" }` を付けると Codex 側（`~/.codex/computer-use/sessions/`）に保存できるが、取り消す API が無い。そのため monet は `persist` を返さず、会話 ID と bundle ID の組をメモリに持ち、届いた確認へ毎回 `accept` を返す。確認自体は毎回届くので、取り消しは次の操作から効く。組織のポリシーや禁止されたアプリの判定は、確認の前に Codex が行う。
