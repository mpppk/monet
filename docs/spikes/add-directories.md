# 承認で会話のディレクトリを足す（#513）

`scripts/spikes/add-directories.ts` で、実機の `claude`（haiku）を使って確かめた（2026-12）。

## 確かめたこと

作業ディレクトリ `work/` の外にある `outside/a.txt` と `outside/b.txt` を、Read で順に読ませた。canUseTool の返り値を変えて、2 つ目のファイルで canUseTool が呼ばれるかを見た。

| canUseTool の返り値 | canUseTool の呼び出し |
| --- | --- |
| `{ behavior: "allow" }`（通常の許可） | 2 回（ファイルごとに聞かれる） |
| `updatedPermissions` に `{ type: "addDirectories", directories: ["<親ディレクトリ>"], destination: "session" }` | 1 回（2 つ目は聞かれずに読める） |
| `updatedPermissions` に `suggestions` をそのまま | 1 回（ただし haiku が 2 つ目を読まずに答えた回があり、はっきりしない） |

## 分かったこと

- 外のファイルを Read するときの canUseTool は、`decisionReason: "Path is outside allowed working directories"`、`description` はファイルのパス、`blockedPath` は無し
- `suggestions` は `addDirectories` ではなく `addRules`（`Read(//<親ディレクトリ>/**)`、`destination: "session"`）。Read のツールにしか効かないので、monet では親ディレクトリを `addDirectories` で返す
- `addDirectories`（`session`）は、そのプロセスの間だけ効く。monet は質問ごとに Claude Code を resume して起動し直すので、次の質問からは足したディレクトリを `additionalDirectories` で渡し直す
- Claude Code は自分の一時ディレクトリ（`/tmp/claude-<uid>`）を聞かずに読む。確かめるときは、その外のディレクトリを使う

## 確かめられなかったこと

- Claude in Chrome の `file_upload` が、`addDirectories` で足したディレクトリのファイルを「セッションが読めるファイル」として扱うか。この環境には Claude in Chrome が無いため。エラー文が `/add-dir` を案内しているので、扱う見込み
