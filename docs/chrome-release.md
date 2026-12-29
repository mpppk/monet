# Chrome 拡張の限定公開と更新

通常の安定版は [Release](https://github.com/mpppk/monet/actions/workflows/release.yml) に本体のバージョンを入力します。タグを作成すると CD が拡張の ZIP を用意し、認証付きの monet に接続して URL を照合します。検証後、下書きの GitHub Release に本体、ZIP、SHA-256、GitHub の自動生成リリースノートが揃います。手元の Mac で macOS アプリを足すと公開されます（[リリースの手順](release.md)）。プレリリースでは拡張を配布しません。

| ファイル | 用途 |
| --- | --- |
| monet-chrome.zip | GitHub から手で導入する開発版。展開して Chrome に読み込むと従来の ID になります。更新も手動です。 |
| monet-chrome-store.zip | ストア登録用。開発用の公開鍵を含まず、Chrome Web Store が ID を発行します。 |

**限定公開（Unlisted）はストアでの掲載範囲を指定します。** ストアの URL を知っている人はインストールできます。GitHub は公開リポジトリで、リリースの ZIP も公開されます。組織や特定の利用者だけにインストールを制限する設定とは異なります。

## 初回のみ

1. [デベロッパーダッシュボード](https://chrome.google.com/webstore/devconsole/) で発行者を登録し、ローカルで `bun scripts/chrome-package.ts` を実行して作った `dist/monet-chrome-store.zip` を新規アイテムとして登録します。この段階では下書きのままにします。
2. 配布設定で **限定公開（Unlisted）** を選び、保存後に再度開いて確認します。ストア発行の 32 文字の ID を `src/chrome-store.json` の `itemId` に入れ、PR でレビューして main に反映します。開発用の鍵と ID は残します。
3. [掲載文と権限の説明](chrome-listing.md)、[プライバシーポリシー](chrome-privacy.md)、128px アイコン、スクリーンショット、連絡先を登録します。審査用の端末で本体を起動できるよう、インストール手順も添えます。
4. 初期 ZIP より新しい安定版を[リリースの手順](release.md)で公開します。まだ自動申請を有効にしません。そのリリースに付いたストア用 ZIP で同じアイテムの下書きを更新し、限定公開が維持されていることを確認して初回審査を申請します。公開後、ストアのリンクから導入してこの版の本体との接続を確認します。
5. Google Cloud で Chrome Web Store API を有効にし、発行者に紐付くアカウントで [OAuth 認証](https://developer.chrome.com/docs/webstore/using-api) を設定します。スコープは `https://www.googleapis.com/auth/chromewebstore`、オフラインアクセスの更新トークンが必要です。認証情報は Issue、PR、チャットには貼り付けません。
6. GitHub の Settings → Environments で `chrome-unlisted` を作成します。デプロイ対象を信頼できるリリースタグ（`v*`）に制限し、タグの作成・変更権限も制限してください。下表の値を登録し、最後にリポジトリ変数 `CWS_ENABLED` を `true` にします。

| 保存先 | 名前 | 値 |
| --- | --- | --- |
| Environment variables | CWS_UNLISTED_ITEM_ID | 限定公開を確認したアイテムの ID。ソースの ID と一致するときだけ申請します。 |
| Environment variables | CWS_PUBLISHER_ID | ダッシュボードの発行者 ID |
| Environment secrets | CWS_CLIENT_ID | OAuth クライアント ID |
| Environment secrets | CWS_CLIENT_SECRET | OAuth クライアントシークレット |
| Environment secrets | CWS_REFRESH_TOKEN | 発行者の更新トークン |

## 更新と復旧

GitHub Release を公開すると [Chrome Web Store](https://github.com/mpppk/monet/actions/workflows/chrome-store.yml) ワークフローが動きます。CD が作る下書きの段階では申請しません。CD が安定版タグで生成・検証した ZIP を Release から取得し、`checksums.txt` と照合して使います。公開中の拡張バージョンに対応する Git タグから変更を調べ、バージョン番号と開発鍵だけの変更なら見送ります。審査済みの版を自動配布する通常申請を使い、警告があれば止めます。審査時間は Google が決めます。

[API v2 の状態取得](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/fetchStatus) からは限定公開か一般公開かを区別できません。配布設定はダッシュボードで管理し、設定を変更する前に必ず `CWS_ENABLED` を `false` にして実行中の申請を確認してください。毎回の人手による確認が必要な場合は Environment に承認者を設定できます。

- **未設定**の場合はストアのジョブをスキップします。ID 不一致、初回未公開、別バージョンの審査中、警告、タグ欠落などでは申請を止めます。
- **失敗時**はダッシュボードで対象の ID、限定公開の設定と審査状況を確認します。認証や審査待ちが解消したら対象の Chrome Web Store ワークフローで「失敗したジョブを再実行」を選びます。GitHub Release は残ります。既に同じ版を申請済みの場合は再送しません。
- **アップロード後に申請だけ失敗した場合**は同一バージョンの再アップロードを求めず、ダッシュボードで対象の下書きを確認して限定公開で申請します。却下された場合は理由を解消し、新しい安定版で更新します。
- **ローカル検証**は Linux で `bun install --frozen-lockfile`、`bunx playwright install --with-deps chromium`、`bun scripts/chrome-package.ts`、`bun scripts/chrome-smoke.ts` の順に実行します。ストアへの送信はありません。
