# テスト

| 種類 | コマンド | CI | 内容 |
| --- | --- | --- | --- |
| 単体テスト | `bun test` | 実行する | Provider は記録済みの SDKMessage（`test/fixtures/sdk-messages/`）を流す fake query で検証する |
| E2E テスト | `bun run test:e2e` | 実行する | Playwright で本物の Web UI を動かす。Claude はモック（`test/e2e/scripted-query.ts` の台本どおりに応答する）。送信、リロード後の再開、承認、停止・再生成・編集、会話の管理を確認する |
| 実機の結合テスト | `bun run test:live` | 実行しない | 実際の `claude` を使う。`MONET_LIVE=1` のときだけ動き、普段の `bun test` では skip される |

## E2E テスト（`test/e2e/`）

- テストは並列に流す（CI は 4 ワーカー）。E2E サーバ（`test/e2e/server.ts`、インメモリ DB）は `test/e2e/fixtures.ts` がワーカーごとに 1 つ起動するので、テストは `@playwright/test` ではなく `./fixtures.ts` から `test` / `expect` を import する
- DB は同じワーカーのテストで共有する。どのテストと同じワーカーになるかは実行ごとに変わるので、ほかのテストが作ったタスク・スレッドや設定に頼らない（あっても通るように書く）
- サーバは本番と同じ圧縮したバンドルで配信する（`NODE_ENV=production`）。開発モードのバンドルは大きく、ページを開くたびに読み込みに時間がかかる

### 会話 UI の共通化

[AGENTS.md の会話 UI・操作の共通化](../AGENTS.md#会話-ui操作の共通化) に従い、会話の操作・表示・動作を変更するときは、同じ機能・権限・状態を持つ会話について、E2E で次の経路を検証する。

- メインのチャット。
- サイドチャット（新規の子カラムを開くなど、分岐に関係する機能ならサイドチャットからさらに分岐した会話も）。
- ノートについての会話。ノート単体の画面から開く経路と、チャット内のノートペインから開く経路が対象機能に関係するなら両方を確認する。
- 別ウィンドウへの切り離し・フォーカス・状態保持・操作対象に関係する変更は、別ウィンドウでも同じ操作を確認する。

同じ条件で UI とコマンドの利用可否、実際の操作対象・結果が等しいことを確かめる。変更に応じて、生成中・承認待ち・利用不可・失敗・取り消しからの復帰、再表示時の下書き・状態保持も確認する。機能・権限・状態による意図的な例外は Issue / PR で理由を明記し、反対条件で誤って操作できないこともテストする。共通のテスト手順を使い、表示場所だけが異なる場合に分岐した実装を固定するようなテストを避ける。

## 実機の結合テスト（`test/live/`）

前提: `claude` がインストールされていて、ログイン済みであること。haiku を使い、サブスクの利用枠を少し消費する（1 回あたり 30 秒ほど）。

確認している内容:

- テキストの応答、`resume` による文脈の引き継ぎ、`resumeSessionAt` ＋ `forkSession` による巻き戻し
- 承認が必要なツール（`Bash` の `touch`）が `canUseTool` を通り、拒否・許可が実際に反映される
- ストリーミングで `dynamic-tool` パーツとテキストが届く
- 中断するとエラーにならずに止まる
- タスクのスレッド（Wiki ページの会話とふつうのスレッド）で、Claude が in-process の MCP サーバ（`wiki`）のツールを使い、承認のうえでページを編集・作成する（読むツールは承認なし）
- 回答のあとに入力を開けたまま `getContextUsage({ detail: "summary" })` でコンテキストの使用量を取り、取り終えたら終わる（#245）。回答の最後の uuid がセッションの記録（`getSessionMessages`）に見つかる（#244）
- バックグラウンドのコマンドを待って回答が再開した後も、in-process の MCP サーバのツールと承認が使える（#1272）
- Web 検索の結果を根拠にした文の末尾に `[出典](URL)` が付き、その URL が検索結果にあるので出典になる（#258、docs/spikes/citations.md）

Agent SDK や Claude Code を更新したときに実行する。

## fixture の再記録

```sh
bun run record:fixtures            # すべてのシナリオ
bun run record:fixtures abort      # 指定したシナリオだけ
```

記録後は `git diff test/fixtures` で差分を確認し、`bun test` が通ることを確かめる。メッセージの形が変わっていたら `docs/spikes/sdk-messages.md` も更新する。

## 手元でしか確認できないこと

開発環境（クラウド）では再現できなかったため、利用者の手元で一度確認する。

- [ ] 未ログインの状態で送信すると、`ClaudeCodeApiError`（`authentication_failed`）になり、ログインを案内できる（docs/spikes/models-and-auth.md）
- [ ] `~/.claude/settings.json`（user 設定）の `permissions.allow` に一致するツールは、承認ダイアログを出さずに実行される（docs/spikes/permissions.md）
- [ ] サブスクのログインで `accountInfo().subscriptionType` が `Claude Pro` / `Claude Max` などになる
