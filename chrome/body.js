// defuddle@0.19.13 の dist/index.full.js と同じ隔離環境で実行し、最後の式をパネルに返す。
(() => ({
  title: document.title,
  url: location.href,
  text: new globalThis.Defuddle(document, {
    markdown: true,
    useAsync: false,
  }).parse().content,
}))();
