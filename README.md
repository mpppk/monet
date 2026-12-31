# monet

インストール済みの [Claude Code](https://code.claude.com/docs/en/overview)（`claude` コマンド）を使って、ブラウザから Claude と会話するためのローカルチャットアプリです。
Bun 製の単一バイナリとして動き、起動するとローカルに Web UI を立ち上げます。

> 設計と進め方は [開発計画](docs/development-plan.md) を参照してください。

## 特徴

- 起動したディレクトリ（タスクのスレッドでは、タスクが属する環境のディレクトリ）で Claude Code と同じツール（Read / Edit / Bash / WebSearch など）が使えます。副作用のあるツールは Web UI で承認してから実行します
- 環境で、Claude Code が扱う複数のディレクトリと、回答で参照する Wiki をまとめて設定できます。タスクは 1 つの環境に属します
- 会話の一覧・再開・削除、生成の停止・再生成・発言の編集ができます
- 過去の応答から「ここから分岐」して別の質問を試せます。分岐は同じ会話の中で切り替えられ、元の会話もそのまま残ります
- 回答の一部を選ぶと、すぐ近くにメニューが出ます。「質問」でその部分を引用して分岐で追加質問でき、「ノートを作成」でタスクの Wiki のノートにできます
- 生成中に次のメッセージを予約できます。今の回答が終わってから順に送られ、停止・エラーのときは一時停止するので、内容を確かめて編集・取り消し・再開できます
- 入力欄の上に、プロンプトキャッシュの推定残り時間（目安）を表示します
- サイドバーの検索欄で、会話のタイトルと発言の本文を部分一致で探し、一致した発言へ移動できます
- ヘッダーに、サブスクリプションの利用枠（5 時間・7 日間の利用率）とリセット時刻を表示します（回答のたびに更新）
- タスクを作って、関連するスレッドをまとめられます（既存のスレッドも追加できます）。タスク画面にはリポジトリや設計資料などの関連リンクを登録できます
- タスクごとに状態（未着手・進行中・要確認・保留・完了）、説明（達成条件を含む）、進捗メモを記録し、タスク一覧のカンバンで状態ごとに確認・変更できます
- タスク概要やスレッドでは、状況に応じた「推奨アクション」を AI が提案し、クリックやタスク作成時の自動実行で新しいスレッドを始められます
- タスクは Markdown の Wiki を参照します。質問に関係するページは自動で参照資料として Claude に渡され、回答から引用元のページを開けます。Wiki は複数のタスクで共有できます（タスク作成時に新しく作るか既存のものを選ぶ）。サイドバーは Wiki → タスク → スレッドの順に入れ子で並び、それぞれ開閉できます
- 回答に出てきた重要な用語は、Wiki の用語ノートとして自動で作られます（タスクの設定で止められます。作成に Claude を追加で呼び出します）
- 回答中の用語にポインタを合わせる・フォーカスする・タップすると、用語ノートの説明が出て、そこからサイドパネルでノートを開けます
- スクリーンショットなどの画像を貼り付け（またはファイル選択・ドロップ）して質問できます
- Markdown、コード、数式（KaTeX）、Mermaid を表示できます
- モデルと effort を切り替えられ、コストと所要時間を表示します
- ブラウザを閉じても生成は続き、開き直すと途中から表示されます。承認待ちはタブのタイトルと通知で知らせます
- macOS では、回答が完了するとスレッド名を添えて通知センターに知らせます（ブラウザを閉じていても、サーバーが動いていれば届きます）
- `~/.claude` とプロジェクトの設定（CLAUDE.md、settings.json、MCP、skills）をそのまま使います

## 前提条件

- [Claude Code](https://code.claude.com/docs/en/setup) がインストールされていて、`claude` コマンドが動くこと
- `claude` の認証が済んでいること（下の「認証と利用規約」を参照）

monet は自分では認証情報を扱いません。PATH 上の `claude`（または `MONET_CLAUDE_PATH` で指定したもの）を [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) 経由で起動し、その認証で Claude を呼び出します。

## 認証と利用規約

monet は、利用者が自分の PC で起動し、自分だけが使うローカルツールです。

- Web サービスとして公開したり、他の人に Claude を使わせたりするものではありません（初期状態では `127.0.0.1` でのみ待ち受けます）
- 認証情報を収集・保存・中継しません。ログインは Anthropic 純正の `claude` で利用者自身が行い、monet は改変していない `claude` をそのまま起動します
- 利用枠は、その利用者自身の Claude のプラン（または API キー）のものが使われます

Anthropic は、サードパーティの製品が claude.ai のログインを提供したり、利用者に代わってサブスクリプションの認証情報でリクエストを中継したりすることを認めていません（[Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)、[Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)）。また、Pro / Max などの利用枠は、Claude Code と Agent SDK の通常の個人利用を前提としています。monet を複数人で共有するサーバとして動かしたり、他の人の利用を肩代わりしたりしないでください。

規約は変わることがあります。上のページと [Usage Policy](https://www.anthropic.com/legal/aup)、[Consumer Terms](https://www.anthropic.com/legal/consumer-terms)、[Commercial Terms](https://www.anthropic.com/legal/commercial-terms) の最新版を確認し、自分の使い方が規約に沿っているかを確認してください。

API キーで使う場合は、[Claude Console](https://platform.claude.com/) で発行したキーを環境変数に設定してから起動します。monet は環境変数をそのまま `claude` に渡します。

```sh
export ANTHROPIC_API_KEY=sk-ant-...
monet
```

ヘッダには `claude` が報告するアカウントの種類（例: Claude API）が表示されるので、どの認証で動いているかを確認できます。

## インストール

[GitHub Releases](https://github.com/mpppk/monet/releases) から、使っている OS 向けのアーカイブ（linux-x64 / linux-arm64 / darwin-arm64 / windows-x64）をダウンロードして展開し、PATH の通ったディレクトリに置きます。

```sh
# 例: Linux (x64)
curl -LO https://github.com/mpppk/monet/releases/latest/download/monet-linux-x64.tar.gz
tar xzf monet-linux-x64.tar.gz
install monet ~/.local/bin/
```

`checksums.txt` に各アーカイブの SHA-256 があります。macOS で「開発元を確認できない」と表示される場合は `xattr -d com.apple.quarantine monet` で隔離属性を外してください。

## 使い方

```sh
cd your-project
monet            # ローカルサーバを起動してブラウザを開く
monet update     # CLI とインストール済みの macOS アプリを更新する
monet update --cli  # CLI のみ更新する
monet update --app  # macOS アプリのみ更新する
monet mcp        # Claude Desktop・Claude Code 向けの MCP サーバ（stdio）を起動する（下の「Claude Desktop から使う」「Claude Code で monet のスキルを使う」）
monet --help
```

### GitHub Copilot で会話する

最新の [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/use-copilot-cli/install-copilot-cli) をインストールして、ターミナルで `copilot` を起動し、`/login` でログインします。Monet を起動し直し、新しいスレッドの入力欄の「AI」で「GitHub Copilot」を選びます。最初の送信前にモデルと推論の設定を選べます。

会話を開き直すと、同じ Copilot セッションから続けられます。タスク内の会話では所属する環境の作業ディレクトリとタスクの情報を使います。CLI が求めたツールの承認は Monet の画面で許可・拒否できます。

| 環境変数 | 説明 |
| --- | --- |
| `MONET_PORT` | 待ち受けるポート（既定: 空いているポート） |
| `MONET_NO_OPEN=1` | 起動時にブラウザや PWA を開かない |
| `MONET_CHROME_PROFILE` | PWA に使う Chrome のプロファイルディレクトリ（既定: PWA をインストールしたプロファイルを探す） |
| `MONET_CHROME_APP_ID` | PWA に使う Chrome のアプリ ID（省略時は起動 URL から算出） |
| `MONET_CLAUDE_PATH` | 使う `claude` のパス（既定: PATH から探す） |
| `MONET_NO_AUTH=1` | API にアクセストークンを要求しない（デバッグ用。`--pwa` では常にトークンを要求） |
| `MONET_NO_NOTIFY=1` | 回答が完了したときの macOS の通知を出さない |
| `MONET_DB` | 会話を保存する SQLite のパス（既定: `$XDG_DATA_HOME/monet/db.sqlite`、未設定なら `~/.local/share/monet/db.sqlite`） |

改名前の `CC_MANABU_*`（例: `CC_MANABU_PORT`）もそのまま読みます。両方を指定した場合は `MONET_*` を優先します。

### cc-manabu からの切り替え

monet は cc-manabu を改名したものです（リポジトリも `mpppk/cc-manabu` から `mpppk/monet` に移りました）。配布物の名前が変わったため、旧版の `cc-manabu update` では新しい版を取得できません。次の手順で切り替えてください。

1. [GitHub Releases](https://github.com/mpppk/monet/releases) から `monet-<OS>-<アーキテクチャ>` のアーカイブをダウンロードし、`monet` を PATH の通ったディレクトリに置きます（上の「インストール」と同じ手順）。以降の更新は `monet update` で行えます
2. 旧バイナリの `cc-manabu` は不要になるので削除します
3. 会話・タスク・Wiki はそのまま引き継がれます。新しい場所（`~/.local/share/monet/db.sqlite`）に DB が無ければ、旧来の `~/.local/share/cc-manabu/db.sqlite`（`$XDG_DATA_HOME` を使っている場合はその下）をそのまま使います。`CC_MANABU_DB` で場所を指定していた場合も、そのまま読みます
4. `CC_MANABU_*` の環境変数もそのまま使えます。新しく設定するときは `MONET_*` を使ってください
5. インストール済みの PWA は、同じポートで起動すればそのまま開けます（マニフェスト ID と起動 URL は変えていません）。テーマやサイドバーなど、ブラウザに保存した設定も引き継がれます。PWA の表示名は、Chrome が次にマニフェストを確認したときに「monet」に変わります

### macOS アプリで外部リンクを横に開く（実験版）

Apple Silicon 搭載の Mac（macOS 13 以降）では、[GitHub Releases](https://github.com/mpppk/monet/releases/latest) の `monet-app-darwin-arm64.zip` を展開し、`monet.app` を「アプリケーション」に移動します。

**更新するには**、monet メニューの「アップデートを確認」を選び、新しいバージョンがあれば「更新する」を押します。更新完了後に「今すぐ再起動」を押すと、新しいバージョンの monet が開きます。実行中の会話（承認待ちを含む）がある場合は、中断してよいか確認します。会話を続けたい場合は「あとで」を選び、生成が終わってから monet を終了して開き直してください。メニューの操作では、起動中のアプリだけを更新します。

ターミナルの `monet update` は CLI とアプリのバージョンを個別に比較して、古いものを更新します。`~/Applications/monet.app`、`/Applications/monet.app` の順で最初に見つかったアプリが対象です。`monet update --app --check` は更新先のバージョンだけを表示します。更新時は GitHub Releases の SHA-256 と展開したアプリの署名を検証してから、アプリ全体を入れ替えます。

v0.68.0 からの初回更新では、旧 CLI で一度 `monet update` を実行して CLI を更新し、続いて `monet update --app` を実行してください。CLI がない場合は最初の一度だけ新しい ZIP を展開してアプリを入れ替えます。

アドホック署名のみで Apple の公証は受けていません。初回起動がブロックされた場合は、配布元と `checksums.txt` を確認し、信頼できる場合に限り「システム設定 → プライバシーとセキュリティ」から「このまま開く」を選びます。

ソースからビルドする場合は、Xcode Command Line Tools と Bun を用意し、リポジトリのルートで実行します。

```sh
bun install --frozen-lockfile
bun run build:macos
open dist/monet.app
```

配布する版の作り方は[リリースの手順](docs/release.md)を参照してください。

会話やノートの外部リンク（HTTP / HTTPS）を開くと、右側に WebKit のブラウザが表示されます。境界をドラッグして幅を変えられます。「閉じる」で会話を元の幅に戻せます。外部サイトの Cookie は monet の画面から分離され、普段の Chrome のログイン状態は引き継ぎません。

アプリは同梱のサーバーを起動し、既存の会話と同じ DB を使います。通常版を終了してから起動してください。メインウィンドウを閉じても（⌘W）、メニューバーに常駐して生成と予約送信を続けます。メニューバーの「monet」→「monet を開く」または Dock のアイコンで、承認待ちや下書きを含む元の画面に戻れます。追加の権限設定は不要です。

「monet を終了」（⌘Q）で同梱サーバーも停止します。生成中や承認待ちの場合は、中断する前に確認が表示されます。

Finder からの起動時に `claude` が見つからない場合は、ターミナルで `MONET_CLAUDE_PATH="$(which claude)" dist/monet.app/Contents/MacOS/monet` を実行してください。

同じ DB を使う CLI 版と macOS 版では、左ペインの保存済みフィルタ、適用中の条件、並び順、まとめ方を共有します。更新前に両方で別々の設定を使っていた場合は、引き継ぎたい設定がある方を先に開いてください。最初に DB に保存された設定が優先され、もう一方の設定は自動で統合されません。

macOS版のコマンドパレットで「monetリンクをコピー」を検索すると、タスク、スレッド、Wikiノート、環境へのリンクを取得できます。発言は Option を押しながら右クリックします。リンクは同じDBを使うMacで開けます。

メニューバーの「monet」から承認待ち・実行中・未確認・エラーの会話を開けます。承認は会話で実行内容を確認してから行います。Claude Code の利用枠を取得できる場合はリセット時刻も表示します。

初回の通知許可は「システム設定」→「通知」→「monet」で変更できます。通知をクリックすると対象の会話を開きます。承認は自動実行されません。MONET_NO_NOTIFY=1 で通知を停止しても、メニューバーと Dock の未確認件数は利用できます。

起動中に ⌃⌥M でクイック入力を開き、送り先を選んで ⌘Enter で確定します。Esc は送信せず元のアプリに戻ります。monet メニューでキーの変更・無効化ができます。

他のアプリで文章を選択し、「サービス」→「monet のクイック入力で開く」を選ぶと、編集中のメモの末尾に追記できます。確定するまで送信されません。表示されない場合は「システム設定」→「キーボード」→「キーボードショートカット」→「サービス」を確認してください。

クイック入力で「画面の範囲を選択」を押すと、メインウィンドウが隠れます。ドラッグで範囲を選び、プレビューと送り先を確認して送信してください。Esc で撮影をキャンセルできます。撮影できないときは「システム設定」→「プライバシーとセキュリティ」の画面収録設定を確認してください。

内蔵ブラウザの「ページを添付」または「選択範囲を引用」から、タイトル・URL・引用を確認して質問、Wiki 保存、タスクの関連リンク登録ができます。ログイン中の情報や URL に含まれる値も送信対象になるので、確定前に確認してください。

### macOS の Chrome で PWA として開く

1. `MONET_PORT=4000 MONET_NO_OPEN=1 monet` で起動します。ターミナルに表示された起動 URL を、PWA を使う Chrome プロファイルで開きます。
2. Chrome のメニューで「キャスト、保存、共有」→「ページをアプリとしてインストール」を選びます。[Chrome のインストール手順](https://support.google.com/chrome/answer/9658361?hl=ja)
3. Ctrl+C でサーバーを止めます。以降は `monet` だけで、インストール済みの PWA を見つけて、インストール時のポートで起動して PWA を開きます。

   ```sh
   monet
   ```

ポートを指定しない場合は、Chrome のプロファイルからインストール済みの monet を探し、インストール時のポートを使います。複数のポートでインストールしている場合は、その旨を表示して通常のブラウザで開くので、`MONET_PORT` で使うポートを指定します。`MONET_PORT` を指定した場合は、そのポートの URL でインストールした PWA を開きます。PWA が見つからない場合、macOS の Google Chrome 以外の環境、または PWA の起動に失敗した場合は、通常のブラウザで開きます。

`--pwa` を付けると、PWA を必ず使う起動になります（`MONET_PORT` が必要です）。

```sh
MONET_PORT=4000 monet --pwa
```

PWA をインストールした Chrome プロファイルは自動で探します。複数のプロファイルにインストールした場合は、`chrome://version` に表示される「プロフィール パス」の末尾（例 `Profile 2`）を `MONET_CHROME_PROFILE` に指定します。アプリ ID は起動 URL から求めます。明示的に指定する場合は、`chrome://web-app-internals` で `http://127.0.0.1:4000/` の `app_id` を確認して `MONET_CHROME_APP_ID` に渡します。

```sh
MONET_PORT=4000 MONET_CHROME_PROFILE='Profile 2' monet --pwa
```

PWA を開くときは、起動ごとに新しいアクセストークンを渡します。Chrome や PWA が見つからない場合は、理由を表示して同じサーバーを既定のブラウザで開きます。指定したポートが使用中なら、先に使用中のプロセスを止めてください（ポートを指定せずに自動で見つけたポートが使用中なら、PWA を使わずに空いているポートで起動します）。別のポートを使う場合は、その URL で PWA をインストールし直します。`MONET_NO_OPEN=1` を指定するとサーバーだけ起動します。

Ctrl+C で終了すると、その起動で新しく開いた PWA のウィンドウも閉じます。起動前から開いていた monet のウィンドウが再利用された場合や、今回開いたウィンドウを特定できない場合は、サーバーだけを止めます。ウィンドウの特定と終了には Chrome の AppleScript を使うので、初回は macOS がターミナルから「Google Chrome」の操作を許可するか尋ねます（許可しなければ、ウィンドウは閉じずにサーバーだけを止めます。あとから「システム設定 → プライバシーとセキュリティ → オートメーション」で変更できます）。

### Claude Desktop から使う

`monet mcp` は、Claude Desktop がローカル MCP サーバとして起動する stdio の入口です。Claude Desktop で直接始めた会話から、この PC にある monet の Wiki とタスクを読み書きできます。monet の Web UI を開いていなくても、monet を起動中でも使えます（通常の起動と同じ DB を、`MONET_DB` も含めて同じ規則で開きます）。

1. Claude Desktop の「設定 → 開発者 → 設定を編集」で `claude_desktop_config.json` を開き、`mcpServers` に monet を追加します（[ローカル MCP サーバの登録手順](https://modelcontextprotocol.io/docs/develop/connect-local-servers)）。`command` には `monet` の絶対パスを指定します（`which monet` で確かめられます。Claude Desktop はシェルの PATH を読まないことがあります）。

   ```json
   {
     "mcpServers": {
       "monet": {
         "command": "/Users/you/.local/bin/monet",
         "args": ["mcp"]
       }
     }
   }
   ```

   DB の場所を変えている場合は、`"env": { "MONET_DB": "/path/to/db.sqlite" }` も指定します。

2. Claude Desktop を再起動します。入力欄のツールの一覧に「monet」が出れば登録できています。
3. 疎通を確かめます。通常のチャットで「monet のタスクを一覧して」と頼むと `list_tasks` が呼ばれ、monet のタスクが返ります。続けて「○○ のタスクの Wiki のノートを見せて」と頼むと、`list_pages` / `read_page` でノートを読めます。うまくいかない場合は、ターミナルで `monet mcp` を実行してエラーが出ないか確かめ、Claude Desktop のログ（macOS: `~/Library/Logs/Claude/mcp-server-monet.log`）を確認してください。

使えるツール:

| ツール | 内容 |
| --- | --- |
| `list_tasks` / `get_task` | タスクを探す（タスク名・環境名で絞り込める）/ 名前・状態・説明・進捗メモ・関連リンク・環境・Wiki を読む |
| `list_environments` | 環境（id・参照する Wiki・ディレクトリ）を一覧する |
| `create_task` | タスクを作る。`environment_id` を指定すると既存の環境に、省略するとタスクと同じ名前の環境と Wiki を新しく作る（作業ディレクトリは `directory`、既定はホームディレクトリ） |
| `update_task` | 名前・状態・説明・進捗メモ・所属の環境のうち、指定した項目だけを変える。環境を変えると、移った先の Wiki を参照する |
| `add_link` / `update_link` | 関連リンクを追加・編集する |
| `list_pages` / `read_page` | タスクが参照する Wiki のノートと、そのタスクのタスク限定ノートを一覧する / 読む |
| `create_page` / `update_page` / `edit_page` | ノートを作る / 書き換える / 一部を置き換える。`create_page` で `scope: "task"` を指定すると、そのタスクだけのタスク限定ノートに作る |

- Claude Desktop の会話には monet の所属タスクが無いので、操作するタスクは `task_id` で指定します。Claude は `list_tasks` で候補を探し、対象が曖昧なら確かめてから書き込みます。タスクを指定しない・見つからないときは、選び方を添えたエラーを返します
- 書き込むツールは、Claude Desktop の設定に従って実行前に許可を求めます。拒否した操作は保存されません
- Wiki の変更は変更履歴に「Claude Desktop」として残り、Wiki 画面の「元に戻す」で取り消せます

### Claude Code で monet のスキルを使う

`monet mcp` は [Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview)（MCP の拡張 `io.modelcontextprotocol/skills`）にも対応していて、上のツールに加えて、ツールの使い方をまとめた monet 同梱のスキルを配ります。Claude Code（v2.1.331 以降）に MCP サーバとして登録すると、スキルとして使えます（[Claude Code のドキュメント](https://code.claude.com/docs/en/mcp)）。

```sh
claude mcp add --scope user monet -- monet mcp
```

| スキル | 内容 |
| --- | --- |
| `/monet:tasks` | タスクを探して、状態・説明・進捗メモ・完了期限・関連リンクを作成・更新する手順（状態の意味、一括での同期など） |
| `/monet:wiki` | Wiki のノートとタスク限定ノートを読み書きする手順（置き場所の選び方、タイトル・別名の付け方など） |

- 入力欄で `/` を入力するか `/skills` で選びます。「monet のタスクを完了にして」のように頼んだときも、Claude が説明から選んで読み込みます。初めて読み込むときは許可を求めます（「Allow this version」を選ぶと、スキルの内容が変わるまで聞きません）
- Claude Code の MCP のスキルはベータです。Pro・Max・Ultra のプランでは既定で有効で、Team・Enterprise では組織が有効にするまで使えません（monet のようにコネクタではないサーバは、管理者が managed settings で `disableDirectMcpSkills` を `false` にします）。`/mcp` の monet に「Protocol: 2026-07-28」と出ているのにスキルが無い場合は、これを確かめてください。`claude -p`・Agent SDK・クラウドのセッションでは読み込まれません
- Claude Desktop の `claude_desktop_config.json` に登録したサーバのスキルは、Claude Desktop では使えません（ツールは使えます）
- プロトコルの版は最初のメッセージで決めます。2026-07-28（`server/discover`）で話しかけるクライアントにも、2025 年の版（`initialize`）で話しかける Claude Desktop などにも答えます

### データのバックアップと復元

設定の「一般」にある「自動バックアップ」を有効にすると、monet の通常起動中に 1 日 1 回、SQLite のオンラインバックアップ機能（`VACUUM INTO`）を使って整合性のあるスナップショットを保存します。未実行のまま monet を終了していた場合は、次に起動したときに 1 回作成します。

- 保存先の初期値は使用中の DB と同じディレクトリの `backups`（例: `~/.local/share/monet/backups`）で、別のフォルダも指定できます
- `monet-backup-YYYYMMDD-HHmmss.sqlite` の形式で保存し、monet が作成したバックアップのうち直近 7 世代を保持します（古い世代の整理は新しいバックアップの作成が成功したあとに行い、指定先のほかのファイルは削除しません）
- 保存先・前回の成功日時・失敗時の状況は設定画面で確認できます

#### バックアップから復元する手順

1. 起動中の `monet`（および `monet mcp` に接続中のクライアント）を終了します。
2. 復元前にバックアップの中身を確認したい場合は、次のようにバックアップファイルを直接指定して起動できます。
   ```sh
   MONET_DB=/path/to/monet-backup-20261209-120000.sqlite monet
   ```
3. 現在の DB ファイル（既定: `~/.local/share/monet/db.sqlite`）と、同じ場所にある `db.sqlite-wal`・`db.sqlite-shm` を別の場所へ退避（または削除）します。
4. バックアップファイルを `db.sqlite` の場所へコピーし、`monet` を起動します。
   ```sh
   cp /path/to/monet-backup-20261209-120000.sqlite ~/.local/share/monet/db.sqlite
   monet
   ```

#### バックアップの対象と復元後に引き継がれるもの

バックアップの対象は **monet の SQLite データのみ** です。Claude Code・Codex・GitHub Copilot などの各エージェントが独自に管理するセッションファイル本体はバックアップに含まれません。

| データ | バックアップ対象 | 復元後に引き継がれる内容 |
| --- | --- | --- |
| タスク・チェックリスト・関連リンク・環境・タグ・設定 | 対象 | そのまま復元されます |
| Wiki ノート・限定ノート・変更履歴・チェックポイント | 対象 | そのまま復元されます |
| スレッドと会話履歴の表示・分岐構造 | 対象 | monet 上の過去の質問・回答・分岐の閲覧はそのまま復元されます |
| 各エージェントのセッション本体（Claude Code の `~/.claude` など） | 対象外 | 同じ端末でエージェント側のセッションと作業ディレクトリが残っていれば、既存スレッドの継続（resume）や分岐もそのまま機能します。別端末へ移行した場合などエージェント側のセッションが無い環境では、過去の履歴の閲覧やタスク・Wiki は引き継がれますが、既存セッションの継続にはエージェント側のセッションデータも別途移行するか、新しいスレッドを作成して続けてください |

### 自分のスマホから接続する

ペアリングした端末では PC 上の会話の閲覧、メッセージ送信、ツールの承認などができます。信頼できる LAN と自分の端末だけで使ってください。外部へのポート転送は設定しないでください。

1. スマホが信頼する証明書チェーンと対応する秘密鍵を PEM 形式で PC に用意します。証明書の SAN に PC のプライベート IPv4 アドレス、または同じ LAN でそのアドレスに解決するホスト名が必要です。ブラウザに証明書の警告が出る場合は接続を中止してください。
2. `MONET_LAN_CERT` に証明書ファイルのパス、`MONET_LAN_KEY` に秘密鍵のパスを設定して起動します。ホスト名を使う場合は `MONET_LAN_HOST` にその名前も指定します。
3. PC の「設定 → モバイルアクセス」で LAN アドレスを選び、LAN アクセスをオンにします。「デバイスを追加」で表示される QR コードを 2 分以内にスマホで読み取り、端末名を入力して PC で承認します。QR コードは 1 回限りです。
4. 承認後に開くページをブックマークします。HTTPS のポートは 45443 固定です。monet を再起動したら PC で LAN アクセスを再度オンにしてください。登録は最終利用から 30 日間有効です。PC から個別または一括で解除できます。

LAN 用 API は端末の Cookie を検証します。`MONET_NO_AUTH=1` は LAN 側には適用されません。接続元は選択したインターフェースと同じ IPv4 サブネットに制限されます。アドレス、ネットマスク、インターフェース名、MAC アドレスが変わると停止します。これらがすべて同じ別ネットワークへの移動は検出できないため、ネットワークを切り替える前に停止してください。

## セキュリティ

- **ツールはローカルで実行されます。** Claude は起動したディレクトリと環境に追加したディレクトリで、ファイルの編集やコマンドの実行ができます。信頼できるディレクトリで起動し、信頼できるディレクトリだけを環境に追加してください
- 読み取り系のツール（Read / Glob / Grep / WebSearch / TodoWrite）は自動で許可し、それ以外は Web UI で都度承認します。`settings.json` の `deny` や `settings.local.json` の `allow` も効きます
- PC 用 Web UI は `127.0.0.1` でのみ待ち受けます。API は起動ごとに発行されるトークンがないと呼べず、Host / Origin ヘッダも検証します
- トークンは起動時に表示される URL のフラグメント（`#token=...`）で渡されます。この URL を共有しないでください
- `MONET_NO_AUTH=1` を付けて起動すると、トークンなしで API を呼べます（`bun run dev` の再起動でトークンが変わり、開いているページが使えなくなるのを避けるためのデバッグ用）。Host / Origin の検証は残りますが、同じマシンの他のプロセスやユーザーからも Claude にファイル編集やコマンド実行をさせられるので、普段は使わないでください
- 会話の内容（添付した画像を含む）は上記の SQLite ファイルにローカル保存されます。Claude Code 側のセッションの記録は `~/.claude` に残ります

## 開発

```sh
bun install
bun run dev          # 開発サーバ（HMR）
MONET_NO_AUTH=1 MONET_PORT=4000 bun run dev
                     # トークンなしの開発サーバ（再起動しても同じ URL で開き直せる）
bun run check        # Biome
bun run typecheck
bun test             # 単体テスト
bun run test:e2e     # Playwright の E2E（モックの Claude）
bun run build:binary # 単一バイナリをビルド
```

テストの種類と実機での確認手順は [docs/testing.md](docs/testing.md) を参照してください。作業は GitHub Issue に分け、PR ベースで進めています。

## 技術スタック

- ランタイム / パッケージマネージャ: [Bun](https://bun.sh)
- LLM: [Vercel AI SDK](https://ai-sdk.dev) と、自前実装の Claude Agent SDK provider（`src/provider/`）
- API: [oRPC](https://orpc.unnoq.com)
- DB: SQLite（`bun:sqlite`）と Drizzle ORM
- フロントエンド: React、Tailwind CSS v4、shadcn/ui、Streamdown

## ライセンス

MIT

### Chrome 拡張（Chrome 116 以降）

1. 安定版の monet で、設定の「一般」→「Chrome 拡張」の「導入」を押します。続けて表示される手順に沿って、`chrome://extensions/` を開き、デベロッパーモードをオンにして、「パッケージ化されていない拡張機能を読み込む」から表示されたフォルダを選びます。CLI では `monet chrome install` で同じ場所に導入できます。
2. 同じ欄の「接続用の URL をコピー」を押します。Chrome で拡張アイコンを押し、コピーした URL を貼って接続します。ターミナルから起動した場合は、表示される起動 URL も使えます。URL は Chrome のセッション中だけ保持されます。monet を再起動したら「接続」から新しい URL を指定してください。URL にはアクセストークンが含まれるので、他人に共有しないでください。
3. 資料を開いて「追加」から「リンク」「選択範囲」「本文」を選びます。選択範囲・本文にはサイトごとに読み取りの許可が必要です。拡張はタブの URL とタイトルを参照でき、「本文」を選んだときだけ、同梱の [Defuddle](https://github.com/kepano/defuddle) でページの主要な内容を抽出し、見出しやリンクを Markdown に変換して出典付きで引用します。
4. パネル内の monet で環境・タスク・スレッドを選び、入力欄の「引用を追加」を押します。出典・引用と送り先を確認し、不要な情報を削除して質問を送ります。AI の選択や承認は通常の画面と同じです。回答の文章を選ぶと「ノートを作成」、パネル上部の「選択からタスク」が使えます。

接続すると「ホーム」に、閲覧中の URL と一致するタスク・会話・ノートが環境を横断して表示されます。完了済みのタスク、会話、ノートは見出しを押すと開きます。「タスクを作成」でページタイトルを編集して環境を選ぶか、「既存タスクに追加」で最近のタスクや検索結果を選ぶと、そのページを関連リンクに登録できます。

タスクを開き「固定」を押すと、別ページに移っても作業画面と会話を維持します。「このページを追加」で新しい資料も登録できます。「固定を解除」または「ホーム」で現在のページの照合結果へ戻ります。「作業画面」で直前の作業に戻れます。

接続中はタブやページを切り替えると URL（クエリ・フラグメントを含む）をローカルの monet と照合します。本文は送りません。末尾のスラッシュは無視し、クエリは区別します。見出しを指定した場合は同じ見出しだけに一致します。「接続」の「URL を自動照合してバッジに表示」を有効にすると、パネルを閉じた後も照合し、一致件数をアイコンに表示します（初期状態はオフ）。

「タブ」でパネル内のタスクに現在のタブを追加すると、タスクごとのグループができます。「表示」でグループに移動します。自動で移動するには「タスク切り替え時にグループを開く」を選びます。別グループのタブは移動しません。

「保存」で通常の Web ページの URL（クエリも含む）と順序を Chrome プロファイル内に保存します。フォーム入力や monet の戻りタブは保存しません。「復元」は対象グループ内や同じウィンドウの未所属タブ（固定タブを除く）を再利用し、不足分だけを開きます。「まとめて閉じる…」では対象を確認してキャンセルできます。タスクの完了だけでタブが閉じることはありません。

### 個人用 Chrome 拡張の自動更新

本体を更新して新しい安定版の monet を起動すると、同梱の拡張が同じ場所に展開され、画面に「Chrome 拡張を vX に更新しました」と表示されます。Chrome で拡張のパネルを開き、「更新を適用」を押すと新しい版に切り替わります（`chrome://extensions/` の再読み込みボタンでも同じです）。適用すると接続が解除されるので、パネルを開き直し、「接続用の URL をコピー」で取得した URL をもう一度貼ります。ストア登録や ZIP のダウンロードは不要です。

起動時に更新できなかった場合は、設定の「一般」→「Chrome 拡張」の「更新」で更新できます。CLI の `monet chrome update` も使えます。古い本体を起動しても巻き戻しません。導入・更新・接続用の URL のコピーは PC の画面だけで行えます。スマートフォンなどの LAN 接続の画面には、この欄は表示されません。

管理先は `~/.local/share/monet/chrome`（絶対パスの `XDG_DATA_HOME` があればその下の `monet/chrome`）です。更新時にフォルダごと置き換えるので私物のファイルは置かないでください。既に ZIP やソースの `chrome` を読み込んでいる場合は、初回だけ上記の管理先を読み込み直してください。手動導入先やストア版は更新されません。

### Chrome 拡張の配布

[GitHub Releases](https://github.com/mpppk/monet/releases) の `monet-chrome.zip` がある版では、展開したフォルダを上の手順で読み込めます。`monet-chrome-store.zip` は Chrome Web Store 登録用です。ストアの配布範囲は限定公開（Unlisted）を使用します。[初回設定と自動更新](docs/chrome-release.md)・[プライバシーポリシー](docs/chrome-privacy.md)
