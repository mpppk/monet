## streamdown 2.8.0

別ウィンドウに移した会話では、React は元のウィンドウで動作し、図の要素は移動先の文書に属します。元のウィンドウの IntersectionObserver では描画開始の判定ができないため、要素の ownerDocument が異なるときだけ遅延描画を省きます。通常の文書では元の条件を使います。

`streamdown` 本体はパッチ対象のバージョンに固定し、Renovate の自動更新から除外しています。手動更新時は上流で修正済みか確認し、必要なら新しいバージョン向けにパッチを作り直してください。パッチが不要になったら、`package.json` の `patchedDependencies` と `renovate.json` の除外設定も削除します。

更新後は `bun run test:e2e test/e2e/note-side-popout.e2e.ts` で、切り離した後に届いた回答の図を選べることを確かめてください。
