# リリースの手順

macOS アプリ以外は GitHub Actions が、macOS アプリは手元の Mac がビルドします。GitHub の macOS runner が割り当てられずにリリースが止まることがあったため、CD から外しています（#1265）。

## 手順

1. GitHub の [Release](https://github.com/mpppk/monet/actions/workflows/release.yml) ワークフローに新しいバージョン（例: `0.73.0`）を入力して実行します。バージョンを上げたコミットとタグが push され、CD が始まります。
2. Apple Silicon 搭載の Mac で、main を最新にしたリポジトリから実行します。CD の途中でも実行でき、終わるまで待ちます。

   ```sh
   bun install --frozen-lockfile
   bun run release:macos v0.73.0
   ```

`公開しました` と表示されたら完了です。

**2 を実行するまでは公開されません。** CD が作るのは下書きの Release で、`/releases/latest` には出ません。macOS アプリの無い版を `monet update` やアプリの更新機能が見つけて失敗することを防ぐためです。

### 必要なもの

- Xcode Command Line Tools（`xcrun swiftc` が動くこと）
- リポジトリへの書き込み権限でログインした [GitHub CLI](https://cli.github.com/)（`gh auth status` で確認）
- Bun。ビルドには、タグの `package.json` の `packageManager` と同じ版を自動で取得して使います。手元の版は違っていてもかまいません

## コマンドが行うこと

1. CD が終わるのを待ち、下書きの成果物が揃っていて `checksums.txt` と一致することを確かめます。
2. タグを GitHub から一時ディレクトリに取り出してビルドします。手元の変更は混ざりません。
3. ビルドしたアプリを確かめます。内容は PR の確認（`macos.yml`）と共通の `scripts/macos-package.ts` です。最後にアプリを一瞬起動するので、ウィンドウが前面に出ます。使用中の monet とは DB・設定・ポートを分けています。
4. macOS アプリの ZIP と、その行を足した `checksums.txt` をアップロードします。
5. すべての成果物を取得し直して照合し、最新版として公開します。

## うまくいかないとき

公開するまでは下書きのまま残ります。原因を直したら、同じコマンドをもう一度実行してください。macOS アプリはビルドし直して差し替えます。

| 表示 | 対応 |
| --- | --- |
| CD が成功していません | 表示された CD を確認し、失敗したジョブを再実行します。CD に「Release がすでにあります」と出ている場合は、下の「下書きを作り直す」を行います |
| 下書きの成果物が足りません / 一致しません | 下の「下書きを作り直す」を行います |
| CD の実行が見つかりません | 下の「下書きを作り直す」の 2 を行います |
| 下書きが見つかりません | `gh auth status` で、リポジトリへの書き込み権限があるアカウントか確認します。それでも無ければ、下の「下書きを作り直す」の 2 を行います |
| すでに公開されています | 何もする必要はありません。公開した版は差し替えず、直すときは新しいバージョンを出します |

### 下書きを作り直す

1. [Releases](https://github.com/mpppk/monet/releases) で、対象が **Draft** であることを確かめて削除します。タグは残します。
2. main の CD をタグを指定して実行し、終わったら `bun run release:macos` を実行します。

   ```sh
   gh workflow run cd.yml --ref main -f tag=v0.73.0
   ```

## Chrome 拡張

Chrome Web Store への申請は、Release を公開したときに動きます（既定では無効）。[Chrome 拡張の限定公開と更新](chrome-release.md) を参照してください。
