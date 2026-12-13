# 生成中の回答への差し込み（#761）

macOS の Claude Code 2.1.332 と Agent SDK 0.3.330 を Anthropic Console 認証で起動し、Haiku で確かめた。

## 承認待ちの差し込み

`query()` に非同期イテレーターを渡した。最初の質問が `/bin/sleep 1` の承認を待っている間に、続く回答の文面を変えるメッセージを別の UUID と `priority: "next"` で渡した。承認後、Haiku は差し込んだ文面に従い、同じ回答内で「差し込み確認」と返した。

`--replay-user-messages` を付けると、差し込みの UUID に対して `command_lifecycle` の `queued`、再送された `user`、`started`、回答、`completed`、`result` が順に届いた。取り込みの判定には `started` を使える。通常の質問の `started` を観測してから差し込みを受け付ける。今回は `result` は `success` が 1 回で、`user_message_uuids` に元の質問と差し込みの UUID が両方含まれた。

`--replay-user-messages` を付けない場合も差し込みは反映された。差し込み後の `assistant` と `stream_event` には差し込みの UUID が付かないことがあった。transcript では差し込みを `queued_command` の attachment として記録し、その `source_uuid` は入力の UUID だった。

## 分岐・再生成の起点

`resumeSessionAt` に差し込んだメッセージの UUID を渡すと、Claude Code は該当メッセージがないと返した。差し込み後の最後の assistant UUID から分岐すると、Haiku は差し込みに従った直前の回答を再現できた。分岐の起点には最後の回答の UUID を使い、差し込んだメッセージ自体は起点にしない。
