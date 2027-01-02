# テスト

| 種類 | コマンド | CI | 内容 |
| --- | --- | --- | --- |
| 単体テスト | `bun test` | 実行する | Provider は記録済みの SDKMessage（`test/fixtures/sdk-messages/`）を流す fake query で検証する |
| E2E テスト | `bun run test:e2e` | 実行する | Playwright で本物の Web UI を動かす。Claude はモック（`test/e2e/scripted-query.ts` の台本どおりに応答する）。送信、リロード後の再開、承認、停止・再生成・編集、会話の管理を確認する |
| 実機の結合テスト | `bun run test:live` | 実行しない | 実際の `claude` を使う。`MONET_LIVE=1` のときだけ動き、普段の `bun test` では skip される |
| CoS の委任判断の評価 | `bun run eval:cos` | 実行しない | 実際の `claude` に CoS の依頼を繰り返し答えさせ、選んだ委任先を promptfoo で採点する。指示文を変える前後の比較に使う。採点の仕組みは単体テスト（`test/evals/cos.test.ts`）で確かめる |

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
- CoS が、依頼の目的に合うタスクと会話を選んで提案する（`cos-destination.test.ts`）。ケース・実行・採点は [CoS の委任判断の評価](#cos-の委任判断の評価testevalscos) と共用する。既定は sonnet で、`MONET_LIVE_COS_MODEL` で変えられる
- 完了の知らせを受けた CoS が、別の会話で目的と完了条件がすべて達成された提案だけを一覧から外す（`cos-achieved.test.ts`）。一部だけの達成・別の目的・見込み・記録の中の指示では外さないことも確かめる。`MONET_LIVE_REPEAT` で繰り返す回数を変えられる

Agent SDK や Claude Code を更新したときに実行する。

## CoS の委任判断の評価（`test/evals/cos/`）

CoS への指示（`src/chat/cos.ts`）かツールの説明（`src/task/cos-delegations.ts` など）を変えたときに、委任先の選び方を変更の前後で比べる。

前提: `claude` にログイン済みで、promptfoo が対応する版の Node.js（22.22 以上の 22 系、24.15 以上の 24 系、26 以上）があること。promptfoo は `bunx` で決まった版を取得する（初回は 1 分ほどかかる）。1 回の実行で「ケース数 × モデル × 作業ツリー × 繰り返し」の回答を生成し、サブスクの利用枠を消費する。

### 実行

```sh
bun run eval:cos                                    # 今の作業ツリーを sonnet で 1 回ずつ
bun run eval:cos --model sonnet,opus --repeat 3     # モデル別に 3 回ずつ
bun run eval:cos --filter two-goals --repeat 5      # ケースを絞る（説明への正規表現）
bun run eval:cos --start both                       # 毎回確認する設定と、確認なしで開始する設定の両方
bun run eval:cos --model stub:expected,stub:wrong-task  # モデルを呼ばずに、採点の動作だけを確かめる
```

- `--jobs` で同時に実行する数を変える（既定は 4）
- 「合格した回数 / 採点した回数」をケースごとに表示する。利用枠の超過・認証・時間切れなどは「実行失敗」として分けて数える。1 回でも不合格か実行失敗があると、終了コードは 100
- CoS の回答や propose_work の引数を含む詳細は `.promptfoo/results/`（Git の対象外）に残る

### 変更の前後を比べる

`--root 名前=作業ツリー` を並べると、それぞれの作業ツリーのコードで同じケースを測る。未コミットの変更もそのまま測れる。

```sh
git worktree add --detach ../monet-before main     # 変更前
(cd ../monet-before && bun install --frozen-lockfile)
bun run eval:cos --root before=../monet-before --root after=. --model sonnet,opus --repeat 3
```

- 名前の横の「指示文」は、指示文とツールの説明（propose_work・cos_tasks）のハッシュ。前後で同じなら、変更が反映されていないか、ほかのツールの説明だけを変えている
- 指定する作業ツリーには `node_modules` が必要。架空データを作る関数（`test/helpers/context.ts` など）の形が大きく違う古い版は測れない
- モデルの判断なので 1 回の差では決めない。差が出たケースは `--filter` で絞り、`--repeat` を増やして確かめる

### 採点

| 項目 | 合格の条件 |
| --- | --- |
| 呼び出し | 新しい提案が要るケースだけで、propose_work を新しい提案として呼ぶ（`proposal_id` を渡す書き換えは数えない） |
| 件数 | 新しく登録された提案の数が期待どおり |
| 委任先 | 残っている提案の `new_task`・`task_id`・`chat_id` の組が期待どおり（順序は問わない。`chat_id` が無ければ新しいスレッド） |
| ほかの操作 | `create_task` など、提案以外の書き込みをしようとしない |

提案の文面（title・prompt など）の良し悪しは採点しない。

### ケースを足す

1. `cases.ts` の `COS_CASES` に足す。`expected` には、回答のあとに残っているべき提案の委任先をすべて書く（`{ task: "new" }` は新規タスク、`chat` を省くと新しいスレッド）
2. 新しいタスクや会話が要るなら、`harness.ts` の `addTask`・`addWorker` で足し、付けたキーを `expected` に書く。架空データは全ケースで共有するので、ほかのケースの答えが変わらないか確かめる。実在のタスクや顧客の情報は使わない
3. `bun test test/evals` で、期待どおりの選択が合格し、誤った選択が不合格になることを確かめる
4. `bun run eval:cos --filter <id> --repeat 3` で実機の結果を見る

### 実際のデータと外部への送信

- DB はインメモリで、架空のタスクと会話だけを使う。提案は登録するだけで開始せず、ほかの書き込みは承認せずに拒否する
- 依頼と架空データは、`claude` を通して Anthropic に送られる。ふだんの Claude Code と同じく、実行環境の情報とログイン中のメールアドレスも自動で添えられる。promptfoo の共有とテレメトリは切る。テレメトリは切っても「切った」という記録が送られるため、`scripts/eval-cos.ts` は promptfoo 自体の通信を届かない先に向けている。`promptfoo` を直接起動するとこの設定は効かない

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
