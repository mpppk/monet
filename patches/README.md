## streamdown 2.8.0

別ウィンドウに移した会話では、React は元のウィンドウで動作し、図の要素は移動先の文書に属します。元のウィンドウの IntersectionObserver では描画開始の判定ができないため、要素の ownerDocument が異なるときだけ遅延描画を省きます。通常の文書では元の条件を使います。

更新時は test/e2e/note-side-popout.e2e.ts で、切り離した後に届いた回答の図を選べることを確かめてください。
