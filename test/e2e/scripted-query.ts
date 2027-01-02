import type {
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { QueryFunction } from "../../src/provider/types.ts";

/** 「長文の選択肢で質問」の 1 問目。折り返しと、区切りの無い長い文字列の確認用。 */
const LONG_QUESTION = `既存の設定ファイルを読み込んで集計する処理を、今後の保守のしやすさと実行環境の制約も踏まえて、どの言語で書きますか？ https://example.com/${"longpath".repeat(20)}`;

/** setTimeout に渡せる最長の時間。停止されるまで待つのに使う。 */
const UNTIL_STOPPED_MS = 2 ** 31 - 1;

/**
 * E2E 用のモック query()。プロンプトの内容で振る舞いを変える（台本）。
 *
 * - 「Wiki に書く: <タイトル>|<本文>」を含む: Wiki の MCP ツール（承認なしで直接呼ぶ）で、
 *   同じタイトルのページがあれば update_page、無ければ create_page で書き、ツールの呼び出しとして流す
 * - 「承認」を含む: Bash の承認を求め、許可なら「許可されました」、拒否なら「拒否されました」と返す
 * - 「ゆっくり」を含む: 1〜40 を 1 行ずつ、150ms 間隔で流す（リロード・停止の確認用）
 * - 「じっくり」を含む: 1〜40 を 1 行ずつ、300ms 間隔で流す（生成中に手順の多い操作をする確認用。
 *   テストを並列に流して遅くなっても、操作の途中で生成が終わらないようにする）
 * - 「止めるまで」で始まる: 1 行だけ流し、停止されるまで終わらない（テストが必ず止めるとき用。
 *   停止の前に回答が終わる競合を起こさない。#1339）
 * - タグの自動割り当て（<task-tagging>）: 1 秒待ってから、タスク名にタイトルが含まれるタグの id を返す
 * - 用語抽出（<term-extraction>）: 回答の中の「」で囲まれた語を用語として JSON で返す
 * - 回答の要約（<answer-summary>）: 「要約（<回答の文字数> 文字の回答）」と返す
 * - 分岐のマージの要約（<branch-transcript>。#481）: 1 秒待ってから、要約したやり取りの質問を並べた
 *   「### 結論」の箇条書きを返す。やり取りに「要約失敗」を含むとエラーで終わる（要約の失敗）
 * - Wiki ページの Q&A（<wiki-page-qa>）: 質問を「Q: <質問>」（前のやり取りがあれば
 *   「（<最初の質問> について）」を補う）、回答を「<回答の文字数> 文字の回答の要約」にした JSON を返す。
 *   質問に「Q&A失敗」を含むと JSON でない文字列を返す（作成の失敗）
 * - スレッドのタイトル（<thread-title>）: 1 秒待ってから「<質問> の論点」と返す。
 *   質問に「タイトル失敗」を含むと空を返す（生成の失敗）
 * - スレッドのタイトルの付け直し（<thread-retitle>。#547）: 2 秒待ってから「<最後の質問> の話」と返す。
 *   最後の質問に「タイトル失敗」を含むとエラーで終わる（生成の失敗）
 * - 選択範囲からのページ生成（<wiki-page-generation>）: 1 秒待ってから「<語句> は…」の本文を返す。
 *   語句に「失敗」を含むと空の本文を返す（生成の失敗）
 * - Wiki の参照資料付き: 「参照: [出典](wiki:ID)…」と、渡していないページへの偽の引用を返す
 * - 「CoSの回答の本文: 」を含む: 続きの文をそのまま返す
 * - 「タスクへのリンク」を含む: 参照情報のタスクへのリンク（`[名前](task:<ID>)`）と、存在しない
 *   タスクへのリンク、コードの中の書き方の例を返す（#363）
 * - 関連リンクの表示名（<link-labeling>。#400）: 1 秒待ってから、ページのタイトル（「 - 」より前）か、
 *   GitHub のリポジトリなら「<リポジトリ名> のリポジトリ」、判断できなければ空の表示名を返す
 * - 推奨アクション（<task-recommendation>。#437）: 1 秒待ってから、進捗メモかタスク名に「推奨なし」を含めば空、
 *   そうでなければタスク名を使った 2 件の候補を返す
 * - スレッドの推奨アクション（<chat-recommendation>。#457）: 会話に「Artifact のツールが無い」を含むと、
 *   Claude Desktop で開く候補（#742）と依頼の候補を 1 件ずつ返す
 * - URL からのタスクの下書き（<task-draft>。#402）: 本文に「500 エラー」を含めば、それを直すタスクの下書き
 *   （本文中のリンクと、名前に「ログイン基盤」を含む環境）を返し、そうでなければ空の下書き（読めない）を返す
 * - 「選択肢で質問」を含む: AskUserQuestion（#422）で言語（単一選択）と機能（複数選択）を尋ね、
 *   「答え: <質問>=<答え> / …」か、未回答なら「答えはありませんでした（<理由>）」と返す。
 *   「長文」も含むと、1 問目を折り返しの要る長い質問にする
 * - 「Slack の下書き」を含む: Slack の下書きツール（#477）で #dev-team のスレッドに返信の下書きを作り、
 *   「下書きを作りました。」と返す。「下書きエラー」を含むと attached_draft_exists のエラーを返す。
 *   「ゆっくり」を含むと、そのあとの回答をゆっくり流す（生成中の「送る」が予約になることの確認用）
 * - 「送って」だけの発話: 「Slack に送りました。」と返す（#477）
 * - 「ツールでスレッドを移す「<タスク名>」」: list_tasks で探し、承認を求めてから move_thread_to_task で移す（#494）
 * - 「タスクのツールを確かめて」: 渡されたタスクのツールの名前を並べて返す（#494）
 * - 「ディレクトリを確かめて」: 渡された作業ディレクトリと追加のディレクトリを「作業: <cwd> / 追加: <dirs>」と返す（#509）
 * - 「外のファイルを読んで: <path>|<path>…」: 順に Read の承認を求め（canUseTool）、
 *   「<path>: 許可（フォルダを追加: <dirs>）／許可／拒否」と返す（#513）
 * - 画像付き: 「画像 <枚数> 枚: <テキスト>」と返す
 * - それ以外: 「了解: <プロンプト>」と返す
 *
 * resume / fork を受け取ったセッション ID はそのまま（fork なら新しい ID を）返す。
 */
export const createScriptedQuery = (
  scripted: {
    /**
     * セッションの今の会話の鎖に uuid があるか（#724）。false なら、実物の CLI と同じく
     * resumeSessionAt で再開できずに失敗する（Claude Desktop などでコンパクションしたセッション）。
     */
    isOnChain?: (sessionId: string, uuid: string) => boolean;
    onTeleportAnswer?: (record: {
      sessionId: string;
      question: string;
      assistantUuid: string;
      teleport: string;
    }) => void;
  } = {},
): QueryFunction => {
  let counter = 0;
  /** セッションごとのターン数（使用量の累計の作り分けに使う。#489）。モックごとに数える。 */
  const usageTurns = new Map<string, number>();
  const compactedSessions = new Set<string>();
  const slowCompactionSessions = new Set<string>();
  const failedRecommendationRetries = new Set<string>();
  return ({ prompt, options }) => {
    const sessionId =
      options?.resume !== undefined && options.forkSession !== true
        ? options.resume
        : `session-${++counter}`;
    const signal = options?.abortController?.signal;
    const base = { session_id: sessionId, parent_tool_use_id: null };
    let block = 0;
    let teleportQuestion: string | undefined;

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        });
      });

    async function* textMessage(
      chunks: string[],
      delayMs: number,
    ): AsyncGenerator<SDKMessage> {
      const index = block++;
      yield {
        ...base,
        type: "stream_event",
        uuid: crypto.randomUUID(),
        // 実機の Claude サブスクリプションと同じく、1 時間の TTL でキャッシュに書き込む
        event: {
          type: "message_start",
          message: {
            usage: {
              input_tokens: 10,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 100,
              cache_creation: {
                ephemeral_5m_input_tokens: 0,
                ephemeral_1h_input_tokens: 100,
              },
            },
          },
        },
      } as unknown as SDKMessage;
      yield {
        ...base,
        type: "stream_event",
        uuid: crypto.randomUUID(),
        event: {
          type: "content_block_start",
          index,
          content_block: { type: "text", text: "" },
        },
      } as unknown as SDKMessage;
      for (const chunk of chunks) {
        if (signal?.aborted) return;
        yield {
          ...base,
          type: "stream_event",
          uuid: crypto.randomUUID(),
          event: {
            type: "content_block_delta",
            index,
            delta: { type: "text_delta", text: chunk },
          },
        } as unknown as SDKMessage;
        if (delayMs > 0) await sleep(delayMs);
      }
      const assistantUuid = crypto.randomUUID();
      if (
        teleportQuestion !== undefined &&
        typeof options?.extraArgs?.teleport === "string"
      ) {
        scripted.onTeleportAnswer?.({
          sessionId,
          question: teleportQuestion,
          assistantUuid,
          teleport: options.extraArgs.teleport,
        });
      }
      yield {
        ...base,
        type: "assistant",
        uuid: assistantUuid,
        message: {
          role: "assistant",
          content: [{ type: "text", text: chunks.join("") }],
        },
      } as unknown as SDKMessage;
      yield {
        ...base,
        type: "stream_event",
        uuid: crypto.randomUUID(),
        event: { type: "content_block_stop", index },
      } as unknown as SDKMessage;
    }

    /** in-process の MCP サーバ（wiki / task）のツールを呼ぶ（承認は通さない）。 */
    const callTool = async (
      serverName: string,
      name: string,
      args: Record<string, unknown>,
    ): Promise<
      | { content: { type: string; text: string }[]; isError?: boolean }
      | undefined
    > => {
      const server = options?.mcpServers?.[serverName] as
        | {
            instance?: {
              _registeredTools: Record<
                string,
                { handler: (args: unknown, extra: unknown) => unknown }
              >;
            };
          }
        | undefined;
      const tool = server?.instance?._registeredTools[name];
      return tool === undefined
        ? undefined
        : ((await tool.handler(args, {})) as {
            content: { type: string; text: string }[];
            isError?: boolean;
          });
    };

    const callWikiTool = (name: string, args: Record<string, unknown>) =>
      callTool("wiki", name, args);

    async function* toolCall(
      serverName: string,
      name: string,
      args: Record<string, unknown>,
    ): AsyncGenerator<SDKMessage, string | undefined> {
      const id = `toolu_${crypto.randomUUID()}`;
      yield {
        ...base,
        type: "assistant",
        uuid: crypto.randomUUID(),
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id,
              name: `mcp__${serverName}__${name}`,
              input: args,
            },
          ],
        },
      } as unknown as SDKMessage;
      const result = await callTool(serverName, name, args);
      yield {
        ...base,
        type: "user",
        uuid: crypto.randomUUID(),
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: id,
              content: result?.content ?? [{ type: "text", text: "no tool" }],
              ...(result?.isError === true ? { is_error: true } : {}),
            },
          ],
        },
      } as unknown as SDKMessage;
      return result?.isError === true ? undefined : result?.content[0]?.text;
    }

    const wikiToolCall = (name: string, args: Record<string, unknown>) =>
      toolCall("wiki", name, args);

    /** 実行せずに、決まった結果を返すツールの呼び出し（Web 検索や Slack など。#258）。 */
    async function* fakeToolCall(
      name: string,
      args: Record<string, unknown>,
      result: string,
      structuredResult?: unknown,
    ): AsyncGenerator<SDKMessage> {
      const id = `toolu_${crypto.randomUUID()}`;
      yield {
        ...base,
        type: "assistant",
        uuid: crypto.randomUUID(),
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id, name, input: args }],
        },
      } as unknown as SDKMessage;
      yield {
        ...base,
        type: "user",
        uuid: crypto.randomUUID(),
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: id, content: result }],
        },
        tool_use_result: structuredResult,
      } as unknown as SDKMessage;
    }

    const turn = (turnsBySession.get(sessionId) ?? 0) + 1;
    turnsBySession.set(sessionId, turn);
    const usageTurn = (usageTurns.get(sessionId) ?? 0) + 1;
    usageTurns.set(sessionId, usageTurn);
    const generator = (async function* (): AsyncGenerator<SDKMessage> {
      // 画像付きの発話は、content ブロックを持つユーザーメッセージで届く
      let text = typeof prompt === "string" ? prompt : "";
      let images = 0;
      let reference = "";
      /** タスクと環境の参照情報（#186）。 */
      let taskContext = "";
      if (typeof prompt !== "string") {
        // 実物と同じく、最初の発話だけを読む。入力は回答のあとまで開いていることがある（#245）
        const first = await (prompt as AsyncIterable<SDKUserMessage>)
          [Symbol.asyncIterator]()
          .next();
        for (const message of first.done === true ? [] : [first.value]) {
          const { content } = message.message;
          if (typeof content === "string") text += content;
          for (const item of typeof content === "string" ? [] : content) {
            if (item.type === "image") images++;
            if (item.type === "text") {
              if (item.text.includes("<task-context>")) {
                taskContext +=
                  /<task-context>\n([\s\S]*?)\n<\/task-context>/.exec(
                    item.text,
                  )?.[1] ?? "";
              }
              if (item.text.includes("<wiki-page")) reference += item.text;
              else if (!item.text.includes("<task-context>")) text += item.text;
            }
          }
        }
      }
      if (typeof options?.extraArgs?.teleport === "string")
        teleportQuestion = text;
      if (
        options?.resumeSessionAt !== undefined &&
        (text === "再開位置を失った会話を検証" ||
          (options.resume !== undefined &&
            scripted.isOnChain?.(options.resume, options.resumeSessionAt) ===
              false))
      ) {
        yield {
          ...base,
          type: "result",
          subtype: "error_during_execution",
          errors: [
            `No message found with message.uuid of: ${options.resumeSessionAt}`,
          ],
          is_error: true,
          uuid: crypto.randomUUID(),
        } as unknown as SDKMessage;
        return;
      }
      const cited = [
        ...reference.matchAll(/<wiki-page id="([^"]+)" title="([^"]+)"/g),
      ].map(([, id]) => `[出典](wiki:${id})`);

      yield {
        ...base,
        type: "system",
        subtype: "init",
        model: "mock",
        tools: ["Read", "Grep"],
        // AskUserQuestion の未回答の理由を受け取れる CLI として振る舞う（#422）
        capabilities: ["ask_user_question_unanswered_v1"],
        uuid: crypto.randomUUID(),
      } as unknown as SDKMessage;

      const wikiWrite = /Wiki に書く: ([^|\n]+)\|([^\n]+)/.exec(text);
      const wikiEditThenContinue =
        /Wiki を部分編集して続ける: ([^|\n]+)\|([^|\n]+)\|([^\n]+)/.exec(text);
      const wikiUpdateThenContinue =
        /Wiki を全体更新して続ける: ([^|\n]+)\|([^\n]+)/.exec(text);
      const envWikiWrite = /環境の Wiki に書く: ([^|\n]+)\|([^\n]+)/.exec(text);
      const taskPrivateWikiWrite =
        /タスク限定 Wiki に書く: ([^|\n]+)\|([^\n]+)/.exec(text);
      const contextWikiWrite = /文脈で Wiki に書く: ([^|\n]+)\|([^\n]+)/.exec(
        text,
      );
      const taskNoteWrite = /タスク限定ノートに書く: ([^|\n]+)\|([^\n]+)/.exec(
        text,
      );
      const wikiUse = /^ノート利用の確認: (\S+) (\S+) (.+)$/.exec(text);
      if (text.includes("処理中を確認する質問")) {
        slowCompactionSessions.add(sessionId);
      }
      if (text.endsWith("引き継いだ合言葉を確認")) {
        yield* textMessage(
          [
            text.includes("<monet-agent-history>") &&
            text.includes("青い灯台") &&
            options?.resume === undefined
              ? "新しいセッションに青い灯台を引き継ぎました。"
              : "履歴を引き継げませんでした。",
          ],
          0,
        );
      } else if (text === "同じセッションを確認") {
        yield* textMessage(
          [
            options?.resume === undefined
              ? "新しいセッションです。"
              : "前のセッションを再開しました。",
          ],
          0,
        );
      } else if (text === "/compact") {
        if (
          options?.resume !== undefined &&
          slowCompactionSessions.has(options.resume)
        ) {
          await sleep(8000);
          if (signal?.aborted) return;
        }
        compactedSessions.add(sessionId);
        yield {
          ...base,
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: {
            trigger: "manual",
            pre_tokens: 2500,
            post_tokens: 800,
          },
          uuid: crypto.randomUUID(),
        };
      } else if (text.includes("コンパクションの履歴を確かめて")) {
        const compacted =
          options?.resume !== undefined &&
          compactedSessions.has(options.resume);
        yield* textMessage([compacted ? "要約済みの履歴" : "要約前の履歴"], 0);
      } else if (text.includes("<task-snooze>")) {
        // スヌーズの終了日時の候補（#445）。タスクの文章の「M/D（曜）HH:mm〜HH:mm」を読み取る
        const body = /<task>\n([\s\S]*?)\n<\/task>/.exec(text)?.[1] ?? "";
        const dates = [
          ...body.matchAll(
            /([^\s、。]*?)\s*(\d{1,2})\/(\d{1,2})(?:（(.)）)?\s*(\d{1,2}):(\d{2})(?:\s*〜\s*(\d{1,2}):(\d{2}))?/g,
          ),
        ].flatMap((match) => {
          const [
            source,
            ,
            month,
            day,
            weekday,
            hour,
            minute,
            endHour,
            endMinute,
          ] = match;
          const base = {
            source: source.trim(),
            year: null,
            month: Number(month),
            day: Number(day),
            weekday: weekday ?? null,
          };
          return [
            { ...base, hour: Number(hour), minute: Number(minute) },
            ...(endHour === undefined
              ? []
              : [
                  { ...base, hour: Number(endHour), minute: Number(endMinute) },
                ]),
          ];
        });
        await sleep(500);
        yield* textMessage([JSON.stringify({ dates })], 0);
      } else if (text.startsWith("直前の回答への明確な訂正")) {
        const data = JSON.parse(text.split("\n").at(-1) ?? "{}");
        yield* textMessage(
          [
            JSON.stringify(
              data.correction === "宛先に電話番号は不要です"
                ? {
                    name: "請求書の宛先",
                    expected: "電話番号を除く",
                    reason: "不要な連絡先を含めた",
                    setIds: data.sets.map((s: { id: string }) => s.id),
                  }
                : null,
            ),
          ],
          0,
        );
      } else if (text.includes("<task-recommendation>")) {
        // 推奨アクション（#437）。進捗メモかタスク名（#483）に「推奨なし」を含むと候補 0 件、
        // そうでなければ 2 件を返す
        const name = /^名前: (.*)$/m.exec(text)?.[1] ?? "";
        const note = /進捗メモ:\n([\s\S]*?)\n<\/task>/.exec(text)?.[1] ?? "";
        await sleep(1000);
        yield* textMessage(
          [
            JSON.stringify({
              actions: `${note}${name}`.includes("推奨なし")
                ? []
                : [
                    {
                      title: `${name} の残りの作業を洗い出す`,
                      reason:
                        "完了までに必要な作業がまだ整理されていないため。",
                      prompt: `推奨アクション: ${name} の残りの作業を洗い出して`,
                    },
                    {
                      title: `${name} の進捗を報告用にまとめる`,
                      prompt: `推奨アクション: ${name} の進捗を報告用にまとめて`,
                    },
                  ],
            }),
          ],
          0,
        );
      } else if (text.includes("<chat-recommendation>")) {
        // スレッドの推奨アクション（#457）。
        const name = /^名前: (.*)$/m.exec(text)?.[1] ?? "";
        const note = /進捗メモ:\n([\s\S]*?)\n<\/task>/.exec(text)?.[1] ?? "";
        const conversation =
          /<conversation>\n([\s\S]*?)\n<\/conversation>/.exec(text)?.[1] ?? "";
        // 「初回生成」のタスクでは、生成中の表示（#496）を確かめられるよう、ポーリングの間隔より長くかける
        await sleep(name.includes("初回生成") ? 3000 : 500);
        if (
          conversation.includes("スレッド推奨失敗") ||
          note.includes("スレッド推奨失敗")
        ) {
          yield* textMessage(["JSON ではない出力"], 0);
        } else if (
          conversation.includes("スレッド推奨なし") ||
          note.includes("スレッド推奨なし")
        ) {
          yield* textMessage([JSON.stringify({ actions: [] })], 0);
        } else if (conversation.includes("Artifact のツールが無い")) {
          // Claude Code では扱えない Artifact の操作で止まった会話（#742）。根拠には最後の回答を引用する
          const answers = [
            ...conversation.matchAll(
              /<message role="assistant">\n([\s\S]*?)\n<\/message>/g,
            ),
          ];
          yield* textMessage(
            [
              JSON.stringify({
                actions: [
                  {
                    kind: "open_in_desktop",
                    reason:
                      "ダッシュボードの Artifact の値の更新は、Claude Code のツールやコネクタではできないため。",
                    evidence: answers.at(-1)?.[1]?.trim() ?? "",
                  },
                  {
                    title: "更新する値を表にまとめる",
                    prompt: "更新する値を表にまとめて",
                  },
                ],
              }),
            ],
            0,
          );
        } else {
          const userMessages = [
            ...conversation.matchAll(
              /<message role="user">\n([\s\S]*?)\n<\/message>/g,
            ),
          ];
          const lastUser = userMessages.at(-1)?.[1]?.trim() ?? "";
          const subject = name || "会話";
          const noteSummary =
            note !== "" && note !== "（なし）" ? note.slice(0, 12) : "";
          yield* textMessage(
            [
              JSON.stringify({
                actions: [
                  {
                    title: `${subject} の続きを進める`,
                    reason:
                      "直前の回答で確認した内容をもとに、次の作業に進めるため。",
                    prompt: `続きの依頼: ${lastUser || subject} の次を進めて`,
                  },
                  {
                    title:
                      noteSummary !== ""
                        ? `${noteSummary} を確認する`
                        : `${subject} の結果を検証する`,
                    prompt: `続きの検証: ${subject} の結果を確かめて`,
                  },
                ],
              }),
            ],
            0,
          );
        }
      } else if (wikiUse !== null) {
        const [, readId = "", editId = "", referenceTitle = ""] = wikiUse;
        yield* wikiToolCall("list_pages", {});
        yield* wikiToolCall("read_page", { id: readId });
        yield* wikiToolCall("read_page", { id: readId });
        yield* wikiToolCall("create_page", {
          title: "チェック結果",
          body: "確認内容を記録しました。",
          scope: "task",
        });
        yield* wikiToolCall("update_page", { id: editId, body: "確認中" });
        yield* wikiToolCall("edit_page", {
          id: editId,
          old_string: "確認中",
          new_string: "確認済み",
        });
        yield* textMessage(
          [`${referenceTitle}をもとにノートを確認しました。`],
          0,
        );
      } else if (taskNoteWrite !== null && !text.includes("<")) {
        // 会話の Wiki ツールでタスク限定ノートを書く（#456）。一覧のタスク限定ノートの欄に同じタイトルがあれば更新する
        const [, title = "", body = ""] = taskNoteWrite;
        const listed =
          (await callWikiTool("list_pages", {}))?.content[0]?.text ?? "";
        const notes = listed.split("タスク限定ノート（")[1] ?? "";
        const existing = new RegExp(
          `- ${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}（id: ([^、）]+)`,
        ).exec(notes)?.[1];
        yield* existing === undefined
          ? wikiToolCall("create_page", { title, body, scope: "task" })
          : wikiToolCall("update_page", { id: existing, body });
        yield* textMessage([`タスク限定ノートの「${title}」に書きました。`], 0);
      } else if (envWikiWrite !== null && !text.includes("<")) {
        const [, title = "", body = ""] = envWikiWrite;
        yield* wikiToolCall("create_page", {
          title,
          body,
          scope: "environment_wiki",
        });
        yield* textMessage([`環境の Wiki の「${title}」に書きました。`], 0);
      } else if (taskPrivateWikiWrite !== null && !text.includes("<")) {
        const [, title = "", body = ""] = taskPrivateWikiWrite;
        yield* wikiToolCall("create_page", {
          title,
          body,
          scope: "task_wiki",
        });
        yield* textMessage([`タスク限定 Wiki の「${title}」に書きました。`], 0);
      } else if (contextWikiWrite !== null && !text.includes("<")) {
        const [, title = "", body = ""] = contextWikiWrite;
        const isShared = /共通|手順|仕様|チーム|規約/.test(`${title} ${body}`);
        const scope = isShared ? "environment_wiki" : "task_wiki";
        yield* wikiToolCall("create_page", { title, body, scope });
        yield* textMessage(
          [
            `${isShared ? "環境の Wiki" : "タスク限定 Wiki"} の「${title}」に書きました。`,
          ],
          0,
        );
      } else if (text.includes("Wiki を一覧して") && !text.includes("<")) {
        const listed =
          (await callWikiTool("list_pages", {}))?.content[0]?.text ?? "";
        yield* textMessage([listed], 0);
      } else if (wikiEditThenContinue !== null && !text.includes("<")) {
        const [, title = "", oldString = "", newString = ""] =
          wikiEditThenContinue;
        const listed = await callWikiTool("list_pages", {});
        const existing = new RegExp(
          `- ${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}（id: ([^、）]+)`,
        ).exec(listed?.content[0]?.text ?? "")?.[1];
        if (existing !== undefined) {
          yield* wikiToolCall("edit_page", {
            id: existing,
            old_string: oldString,
            new_string: newString,
          });
        }
        yield* textMessage(["書き換えました。補足を確認しています…\n\n"], 0);
        await sleep(2500);
        if (signal?.aborted) return;
        yield* textMessage(["補足の確認が終わりました。"], 0);
      } else if (wikiUpdateThenContinue !== null && !text.includes("<")) {
        const [, title = "", body = ""] = wikiUpdateThenContinue;
        const listed = await callWikiTool("list_pages", {});
        const existing = new RegExp(
          `- ${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}（id: ([^、）]+)`,
        ).exec(listed?.content[0]?.text ?? "")?.[1];
        if (existing !== undefined) {
          yield* wikiToolCall("update_page", { id: existing, body });
        }
        yield* textMessage(
          ["本文を更新しました。補足を確認しています…\n\n"],
          0,
        );
        await sleep(2500);
        if (signal?.aborted) return;
        yield* textMessage(["補足の確認が終わりました。"], 0);
      } else if (wikiWrite !== null && !text.includes("<")) {
        const [, title = "", body = ""] = wikiWrite;
        const listed = await callWikiTool("list_pages", {});
        const existing = new RegExp(
          `- ${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}（id: ([^、）]+)`,
        ).exec(listed?.content[0]?.text ?? "")?.[1];
        const result = yield* existing === undefined
          ? wikiToolCall("create_page", { title, body })
          : wikiToolCall("update_page", { id: existing, body });
        const id = /（id: ([^）]+)）。/.exec(result ?? "")?.[1];
        const name = id === undefined ? title : `[${title}](wiki:${id})`;
        yield* textMessage([`Wiki の「${name}」に書きました。`], 0);
      } else if (text.startsWith("認証の移行方法を聞く")) {
        yield* textMessage(["認証は段階移行と一括移行のどちらにしますか？"], 0);
      } else if (text.startsWith("CIの再実行を聞く")) {
        yield* textMessage(["CIはいつ再実行しますか？"], 0);
      } else if (text.startsWith("1. 認証は") || text.startsWith("1. CIは")) {
        yield* textMessage(["判断を反映しました。"], 0);
      } else if (text.startsWith("納品前の確認事項を教えて")) {
        yield* textMessage(
          [
            "1. `納品資料`は[どの形式](https://example.com/formats)で共有しますか？ `PDF` ファイル または **Markdown** ファイル から選べます。\n",
            `${"a".repeat(100)}.zip も選べます。\n`,
            "2. いつまでに必要ですか？",
          ],
          0,
        );
      } else if (
        text.includes("回答：") &&
        text.includes("いつまでに必要ですか？")
      ) {
        yield* textMessage(["形式と期限を受け取りました。"], 0);
      } else if (text.includes("Claude の作業手順を表示して")) {
        const add = (id: string, subject: string, activeForm: string) =>
          fakeToolCall(
            "TaskCreate",
            { subject, activeForm },
            `Task #${id} created successfully: ${subject}`,
            { task: { id, subject } },
          );
        const update = (
          taskId: string,
          change: { status?: string; subject?: string },
        ) =>
          fakeToolCall(
            "TaskUpdate",
            { taskId, ...change },
            `Updated task #${taskId}`,
            { success: true, taskId },
          );
        yield* add("1", "資料を確認", "資料を確認中");
        yield* add("2", "要点をまとめる", "要点を整理中");
        await sleep(900);
        yield* update("1", { status: "in_progress" });
        if (text.includes("途中で停止")) {
          await sleep(8_000);
          if (signal?.aborted) return;
        }
        await sleep(1_200);
        yield* add("3", "参考リンクを追加", "リンクを追加中");
        yield* update("1", { status: "completed" });
        yield* update("2", { status: "in_progress" });
        yield* update("2", { subject: "議事録の要点をまとめる" });
        await sleep(900);
        yield* update("3", { status: "deleted" });
        yield* update("2", { status: "completed" });
        yield* textMessage(["資料を確認し、議事録の要点をまとめました。"], 0);
      } else if (text.includes("作業の経過")) {
        // 途中のコメント → ツールの実行 → 最終回答（#300）。
        // 「ツールで終わる」なら最終回答を出さず、「ゆっくり」なら最終回答をゆっくり流す（停止の確認用）
        yield* textMessage(["資料を確認します。"], 0);
        yield* fakeToolCall(
          "Read",
          { file_path: "/e2e/docs/spec.md" },
          "仕様: 認可はロールで決める。",
        );
        if (!text.includes("ツールで終わる")) {
          yield* textMessage(["続けて設定も見ます。"], 0);
          yield* fakeToolCall(
            "Grep",
            { pattern: "role" },
            "config/roles.yml:3: role: admin",
          );
          if (text.includes("ゆっくり")) {
            yield* textMessage(
              Array.from({ length: 40 }, (_, i) => `結論の ${i + 1} 行目\n`),
              150,
            );
          } else {
            yield* textMessage(["## 結論\n\n認可はロールで決めます。"], 0);
            yield* textMessage(["補足: 管理者のロールは admin です。"], 0);
          }
        }
      } else if (
        text.includes("フロー図の確認") &&
        !text.includes("<wiki-page-qa>")
      ) {
        yield* textMessage(
          [
            "処理の流れです。\n\n```mermaid\nflowchart TD\ninput_a[受付] -->|確認| end_b[集計]\n```",
          ],
          0,
        );
      } else if (text.includes("可視化の確認:")) {
        yield* textMessage(["可視化の前の説明です。"], 0);
        if (text.includes("可視化の確認: 色分けした関係図")) {
          yield* toolCall("monet_visuals", "visualize", {
            kind: "relation",
            title: "配送の関係図",
            nodes: [
              {
                id: "order",
                label: "受注を受け付けて在庫を引き当てるサービス",
                x: 16,
                y: 90,
                group: "社内",
                description: "注文ごとに在庫を確保する。\n夜間は翌朝に回す。",
              },
              {
                id: "stock",
                label: "在庫",
                x: 336,
                y: 16,
                group: "社内",
                evidence: [{ noteId: "n1", quote: "在庫は倉庫ごとに持つ" }],
              },
              {
                id: "carrier",
                label: "配送会社",
                x: 656,
                y: 90,
                group: "社外",
              },
              { id: "rest", label: "未分類", x: 336, y: 180, inferred: true },
            ],
            edges: [
              { id: "e1", from: "order", to: "stock", label: "引き当て" },
              {
                id: "e2",
                from: "stock",
                to: "carrier",
                label: "出荷を依頼",
                group: "社外",
                description: "1 日 2 回まとめて送る。",
              },
              { id: "e3", from: "order", to: "rest", inferred: true },
            ],
          });
        } else if (text.includes("可視化の確認: 枠のある関係図")) {
          yield* toolCall("monet_visuals", "visualize", {
            kind: "relation",
            title: "システム構成の枠",
            nodes: [
              { id: "user", label: "利用者" },
              { id: "web", label: "Web UI", frame: "画面" },
              { id: "api", label: "API サーバ", frame: "サーバ" },
              { id: "app", label: "アプリ", frame: "画面" },
              { id: "db", label: "DB", frame: "サーバ", group: "保存先" },
              { id: "job", label: "定期処理", frame: "サーバ" },
            ],
            edges: [
              { id: "e1", from: "user", to: "web", label: "開く" },
              { id: "e2", from: "web", to: "app", label: "共有" },
              { id: "e3", from: "app", to: "api", label: "呼ぶ" },
              { id: "e4", from: "api", to: "db", label: "保存" },
            ],
          });
        } else if (text.includes("可視化の確認: 経路のある関係図")) {
          yield* toolCall("monet_visuals", "visualize", {
            kind: "relation",
            title: "経路の確認",
            nodes: [
              { id: "a", label: "A", x: 16, y: 60, frame: "入口" },
              { id: "b", label: "B", x: 336, y: 60, frame: "処理" },
              { id: "c", label: "C", x: 656, y: 60 },
              { id: "d", label: "D", x: 656, y: 220, group: "出力" },
              { id: "e", label: "E", x: 336, y: 220, group: "出力" },
              { id: "x", label: "X", x: 16, y: 400 },
              { id: "y", label: "Y", x: 336, y: 400 },
              { id: "z", label: "Z", x: 656, y: 400 },
            ],
            edges: [
              { id: "ab", from: "a", to: "b", label: "渡す" },
              { id: "bc", from: "b", to: "c", label: "返す" },
              { id: "bd", from: "b", to: "d", label: "記録" },
              { id: "ed", from: "e", to: "d", group: "出力" },
              { id: "xy", from: "x", to: "y" },
              { id: "yx", from: "y", to: "x" },
            ],
          });
        } else if (text.includes("可視化の確認: 関係図")) {
          yield* toolCall("monet_visuals", "visualize", {
            kind: "relation",
            title: "サービス構成図",
            nodes: [
              { id: "web", label: "Web UI" },
              { id: "api", label: "API サーバ" },
            ],
            edges: [{ id: "e1", from: "web", to: "api", label: "oRPC で呼ぶ" }],
          });
        } else {
          const kind = text.includes("可視化の確認: 折れ線") ? "line" : "bar";
          yield* toolCall("monet_visuals", "visualize", {
            kind,
            title: "月ごとの集計",
            unit: "件",
            categories: ["4月", "5月", "6月"],
            series: [
              { name: "東", values: [5, 8, 10] },
              { name: "西", values: [3, 1, 4] },
            ],
          });
          if (kind === "line") {
            yield* toolCall("monet_visuals", "visualize", {
              kind: "flow",
              title: "集計の流れ",
              nodes: [
                { id: "a", label: "受付" },
                { id: "b", label: "集計" },
              ],
              edges: [{ from: "a", to: "b" }],
            });
          }
        }
        yield* textMessage(["可視化の後の説明です。"], 0);
      } else if (text.includes("Slack の下書き")) {
        // claude.ai の Slack コネクタの下書きツール（#477）
        yield* textMessage(["返信の下書きを作ります。"], 0);
        yield* fakeToolCall(
          "mcp__claude_ai_Slack__slack_send_message_draft",
          {
            channel_id: "C0123",
            thread_ts: "1700000000.000200",
            message: "**了解です**。明日までに直します。\n\n- 原因: 設定の漏れ",
          },
          text.includes("下書きエラー")
            ? JSON.stringify({ ok: false, error: "attached_draft_exists" })
            : JSON.stringify({
                ok: true,
                channel_link: "https://example.slack.com/archives/C0123",
                channel_info: { id: "C0123", name: "dev-team" },
              }),
        );
        yield* textMessage(
          text.includes("ゆっくり")
            ? Array.from({ length: 40 }, (_, i) => `確認の ${i + 1} 行目\n`)
            : ["下書きを作りました。"],
          text.includes("ゆっくり") ? 150 : 0,
        );
      } else if (text.trim() === "送って") {
        yield* textMessage(["Slack に送りました。"], 0);
      } else if (text.includes("出典を付けて")) {
        // 実機の WebSearch・Slack・Cosense の結果の形（docs/spikes/citations.md）
        yield* fakeToolCall(
          "WebSearch",
          { query: "bun" },
          'Web search results for query: "bun"\n\nLinks: [{"title":"Welcome to Bun","url":"https://bun.sh/docs"},{"title":"Bun (software)","url":"https://en.wikipedia.org/wiki/Bun_(software)"}]\n\nBun is a JavaScript runtime.',
        );
        yield* fakeToolCall(
          "mcp__slack__search_messages",
          { query: "デプロイ" },
          JSON.stringify({
            messages: [
              {
                channel_name: "dev",
                text: "金曜にデプロイします",
                permalink:
                  "https://example.slack.com/archives/C1/p1700000000000100",
              },
            ],
          }),
        );
        yield* fakeToolCall(
          "mcp__cosense__get_page",
          { projectName: "team", pageTitle: "認可 設計" },
          "認可の設計メモ。",
        );
        yield* textMessage(
          [
            "Bun は JavaScript のランタイムです。[出典](https://bun.sh/docs)\n\n",
            "- 金曜にデプロイします。[出典](https://example.slack.com/archives/C1/p1700000000000100)[出典](https://scrapbox.io/team/認可_設計)\n",
            "- 公式のドキュメントにもあります。[出典](https://bun.sh/docs/)\n",
            "- 検索結果に無い URL です。[出典](https://bun.sh/made-up)\n",
          ],
          0,
        );
      } else if (text === "請求書の確認を完了して、両方の進捗メモを更新して") {
        const listed = yield* toolCall("task", "list_tasks", {
          query: "請求書の確認",
        });
        const taskId = /task_id: ([0-9a-f-]+)/.exec(listed ?? "")?.[1] ?? "";
        yield* toolCall("task", "update_task", {
          task_id: taskId,
          status: "done",
          progress_note: "請求書を照合済み",
          edited_by: "経理担当",
        });
        const batch = yield* toolCall("task", "update_tasks", {
          tasks: [
            { progress_note: "月末の記録を更新" },
            {
              task_id: taskId,
              progress_note: "請求書を照合し、結果を共有済み",
              edited_by: "経理担当",
            },
          ],
        });
        yield* textMessage([batch ?? "進捗を更新できませんでした。"], 0);
      } else if (/^タスクを更新: /.test(text)) {
        // 「タスクを更新: 状態|進捗メモ」。#187
        const [status = "", progressNote = ""] = text
          .replace(/^タスクを更新: /, "")
          .split("|");
        yield* toolCall("task", "update_task", {
          status,
          progress_note: progressNote,
        });
        yield* textMessage(["進捗を反映しました。"], 0);
      } else if (/^リンクを追加: /.test(text)) {
        // 「リンクを追加: URL|表示名」。#187
        const [url = "", label = ""] = text
          .replace(/^リンクを追加: /, "")
          .split("|");
        yield* toolCall("task", "add_link", { url, label });
        yield* textMessage(["リンクを登録しました。"], 0);
      } else if (/^チェック項目を済ませる: /.test(text)) {
        // 「チェック項目を済ませる: 本文の一部」（#501）。get_task で id を確かめてチェックを付ける
        const keyword = text.replace(/^チェック項目を済ませる: /, "");
        yield* toolCall("task", "get_task", {});
        const detail = await callTool("task", "get_task", {});
        const lines = (detail?.content ?? []).map((c) => c.text).join("\n");
        const id =
          lines
            .split("\n")
            .find((line) => line.startsWith("- [ ] ") && line.includes(keyword))
            ?.match(/id: (\S+)/)?.[1] ?? "";
        yield* toolCall("task", "update_checklist_item", { id, done: true });
        yield* textMessage(["チェックを付けました。"], 0);
      } else if (text.includes("<task-draft>")) {
        // URL からのタスクの下書き（#402）
        const page = /<page>([\s\S]*?)<\/page>/.exec(text)?.[1] ?? "";
        const environmentId =
          /<environment id="([^"]+)" name="[^"]*ログイン基盤[^"]*">/.exec(
            text,
          )?.[1] ?? null;
        const link = /\((https?:\/\/[^)\s]+)\)/.exec(page)?.[1];
        await sleep(1000);
        yield* textMessage(
          [
            JSON.stringify(
              page.includes("500 エラー")
                ? {
                    title: "ログイン失敗時の 500 エラーを直す",
                    description:
                      "パスワードを間違えると 500 エラーになると、Slack で依頼があった。パスワードを間違えたとき、500 ではなくエラーメッセージが表示される状態にする。",
                    links:
                      link === undefined
                        ? []
                        : [{ url: link, label: "再現手順" }],
                    environmentId,
                  }
                : {
                    title: "",
                    description: "",
                    links: [],
                    environmentId: null,
                  },
            ),
          ],
          0,
        );
      } else if (text.includes("<link-labeling>")) {
        // 関連リンクの表示名（#400）
        const url = /<url>([^<]*)<\/url>/.exec(text)?.[1] ?? "";
        const title = /<page-title>([^<]*)<\/page-title>/.exec(text)?.[1] ?? "";
        const repo = /github\.com\/[^/]+\/([^/?#]+)/.exec(url)?.[1];
        const label = !title.startsWith("（")
          ? (title.split(" - ")[0] ?? "")
          : repo !== undefined
            ? `${repo} のリポジトリ`
            : "";
        await sleep(1000);
        yield* textMessage([JSON.stringify({ label })], 0);
      } else if (text.includes("<task-tagging>")) {
        // タグの自動割り当て（#361）: タスク名にタイトルが含まれるタグを、1 秒待ってから選ぶ
        const name = /^名前: (.*)$/m.exec(text)?.[1] ?? "";
        const chosen = [...text.matchAll(/<tag id="([^"]+)" title="([^"]+)">/g)]
          .filter(([, , title]) => title !== undefined && name.includes(title))
          .map(([, id]) => id);
        await sleep(1000);
        yield* textMessage([JSON.stringify(chosen)], 0);
      } else if (text.includes("<term-extraction>")) {
        const answer = /<answer>\n([\s\S]*?)\n<\/answer>/.exec(text)?.[1] ?? "";
        const wantsDestination = text.includes('"destination"');
        const terms = [...answer.matchAll(/「([^」]{2,20})」/g)].map(
          ([, term = ""]) => ({
            term,
            aliases: [],
            summary: `${term} の説明。`,
            ...(wantsDestination
              ? {
                  destination: /共通|手順|仕様|規約/.test(term)
                    ? "environment"
                    : "task",
                }
              : {}),
          }),
        );
        yield* textMessage([JSON.stringify(terms)], 0);
      } else if (text.includes("<wiki-page-generation>")) {
        const term = /<term>\n([\s\S]*?)\n<\/term>/.exec(text)?.[1] ?? "";
        // 生成中の表示を確かめられるように、少し待つ
        await sleep(1000);
        yield* textMessage(
          [
            term.includes("失敗")
              ? ""
              : `${term} は回答に出てきた語。\n\n## 補足\n\n生成したページ。`,
          ],
          0,
        );
      } else if (text.includes("<wiki-page-qa>")) {
        const question =
          /<question>\n([\s\S]*?)\n<\/question>/.exec(text)?.[1] ?? "";
        const answer = /<answer>\n([\s\S]*?)\n<\/answer>/.exec(text)?.[1] ?? "";
        const previous = /<turn>\n質問: ([^\n]*)/.exec(text)?.[1];
        yield* textMessage(
          [
            question.includes("Q&A失敗")
              ? "作れませんでした"
              : JSON.stringify({
                  question: `Q: ${question}${previous === undefined ? "" : `（${previous} について）`}`,
                  answer: `${[...answer].length} 文字の回答の要約`,
                }),
          ],
          0,
        );
      } else if (text.startsWith("<task-retitle>")) {
        const { name, progressNote } = JSON.parse(
          text.split("\n")[1] ?? "{}",
        ) as {
          name: string;
          progressNote: string;
        };
        await sleep(1500);
        if (name === "タイトル生成の失敗") {
          throw new Error("タスクのタイトルを生成できませんでした（台本）");
        }
        yield* textMessage([`「${progressNote}の最終確認」`], 0);
      } else if (text.includes("<thread-retitle>")) {
        const questions = [
          ...text.matchAll(/<turn role="user">\n([\s\S]*?)\n<\/turn>/g),
        ].map(([, question]) => question ?? "");
        const last = questions.at(-1) ?? "";
        // 生成中の表示・ほかのスレッドへの移動・手動の変更を確かめられるように、少し待つ
        await sleep(2000);
        if (last.includes("タイトル失敗")) {
          throw new Error("タイトルの生成に失敗しました（台本）");
        }
        yield* textMessage([`${last} の話`], 0);
      } else if (text.includes("<thread-title>")) {
        const question =
          /<question>\n([\s\S]*?)\n<\/question>/.exec(text)?.[1] ?? "";
        // 仮のタイトルを確かめられるように、少し待つ
        await sleep(1000);
        yield* textMessage(
          [question.includes("タイトル失敗") ? "" : `${question} の論点`],
          0,
        );
      } else if (text.includes("<branch-transcript>")) {
        const transcript =
          /<branch-transcript>\n([\s\S]*?)\n<\/branch-transcript>/.exec(
            text,
          )?.[1] ?? "";
        // 要約中の表示を確かめられるように、少し待つ
        await sleep(1000);
        if (transcript.includes("要約失敗")) {
          throw new Error("要約に失敗しました（台本）");
        }
        const questions = [
          ...transcript.matchAll(/<turn role="user">\n([\s\S]*?)\n<\/turn>/g),
        ].map(([, question]) => question);
        yield* textMessage(
          [
            `### 結論\n\n${questions.map((question) => `- 「${question}」を話した`).join("\n")}`,
          ],
          0,
        );
      } else if (text.includes("<thread-work-summary>")) {
        const payload =
          /<thread-work-summary>\n(.+?)\n<\/thread-work-summary>/.exec(
            text,
          )?.[1] ?? "{}";
        const { previousSummary, transcript } = JSON.parse(payload) as {
          previousSummary: string | null;
          transcript: string;
        };
        const questions = [
          ...transcript.matchAll(/<turn role="user">\n([\s\S]*?)\n<\/turn>/g),
        ].map((match) => `- ${match[1]}`);
        yield* textMessage(
          [[previousSummary, ...questions].filter(Boolean).join("\n")],
          0,
        );
      } else if (text.includes("<answer-summary>")) {
        const answer = /<answer>\n([\s\S]*?)\n<\/answer>/.exec(text)?.[1] ?? "";
        // 回答の文言を繰り返すと、画面上で回答の本文と区別できなくなるので文字数だけ使う
        const summary = text.includes(
          "<question>\n要約が長くなる質問\n</question>",
        )
          ? "再送が発生したときに二重処理を避けるには、最初の要求で発行した識別子をすべての再送で使い、識別子と処理結果を同じトランザクションで保存します。最後に照合手順を確認します。"
          : `要約（${[...answer].length} 文字の回答）`;
        yield* textMessage([summary], 0);
      } else if (text === "同じタスクの作業サマリを読む") {
        const result = await callTool("task", "list_task_threads", {});
        if (result === undefined || result.isError === true) {
          yield* textMessage(["作業サマリを取得できませんでした。"], 0);
        } else {
          const { conversations } = JSON.parse(
            result.content[0]?.text ?? "{}",
          ) as {
            conversations: {
              url: string;
              title: string;
              conversation: string;
              status: string;
              summary: string | null;
            }[];
          };
          yield* textMessage(
            conversations.map((entry) =>
              [
                `### ${entry.title}\n\n`,
                `[${entry.conversation}を開く](${entry.url}) · ${entry.status === "running" ? "生成中" : "回答完了"}\n\n`,
                entry.summary ?? "作業サマリはまだありません。",
                "\n\n",
              ].join(""),
            ),
            0,
          );
        }
      } else if (text.includes("タスクへのリンク")) {
        const name = /^タスク名: (.*)$/m.exec(taskContext)?.[1] ?? "";
        const id = /^タスク ID: (.*)$/m.exec(taskContext)?.[1] ?? "";
        yield* textMessage(
          [
            `このスレッドのタスクは [${name}](task:${id}) です。`,
            "\n\n消したタスクは [消えたタスク](task:missing-task) です。",
            `\n\n書き方の例: \`[名前](task:${id})\``,
          ],
          0,
        );
      } else if (text.startsWith("確定したタスク変更を試す")) {
        yield* toolCall("task", "create_tasks", {
          tasks: [
            { name: "設計レビュー", start_work: false },
            { name: "保存されないタスク", environment_id: "missing" },
          ],
        });
        if (text.endsWith("生成中の開閉を確認")) await sleep(1500);
        yield* toolCall("task", "update_task", { status: "done" });
        yield* toolCall("task", "update_task", { status: "done" });
        const added = yield* toolCall("task", "add_link", {
          url: "https://example.com/api",
          label: "旧仕様",
        });
        const linkId = /^- id: ([^ ]+)/m.exec(added ?? "")?.[1];
        if (linkId !== undefined) {
          yield* toolCall("task", "update_link", {
            id: linkId,
            label: "API 仕様",
          });
          yield* toolCall("task", "remove_link", { id: linkId });
        }
        yield* textMessage(
          ["設計レビューを作成し、タスクを完了にしました。"],
          0,
        );
      } else if (text.includes("移行ガイドをサイドで保存")) {
        yield* toolCall("task", "add_link", {
          url: "https://example.com/migrate",
          label: "移行ガイド",
        });
        yield* textMessage(["移行ガイドを保存しました。"], 0);
      } else if (text === "タスクの変更項目を記録する") {
        yield* toolCall("task", "update_task", {
          name: "公開手順の最終確認",
          status: "in_progress",
          description: "本番リリース前に運用手順を確認する",
          progress_note: "承認待ち",
          due_date: "2099-01-02",
        });
        yield* textMessage(["公開手順の確認を始めました。"], 0);
      } else if (text.includes("届いた背景記録を教えて")) {
        const noteBody = [
          ...text.matchAll(/<thread-note>\n([\s\S]*?)\n<\/thread-note>/g),
        ]
          .map(([, body]) => body)
          .join("\n\n");
        yield* textMessage(
          [noteBody === "" ? "背景記録なし" : `背景記録あり:\n${noteBody}`],
          0,
        );
      } else if (text.includes("Slack返信まで保留にして")) {
        yield* toolCall("task", "update_task", {
          status: "on_hold",
          progress_note: "Slack 返信待ち",
        });
        yield* textMessage(["保留にしました。"], 0);
      } else if (text.includes("別スレッドから保留解除:")) {
        const task_id = /別スレッドから保留解除:\s*(\S+)/.exec(text)?.[1] ?? "";
        yield* toolCall("task", "update_task", {
          task_id,
          status: "in_progress",
          reason: "Slack で担当者から承認の返信がありました",
        });
        yield* textMessage(["進行中に更新しました。"], 0);
      } else if (text === "変更なしの操作を試す") {
        yield* toolCall("task", "get_task", {});
        yield* toolCall("task", "update_task", { status: "done" });
        yield* toolCall("task", "remove_link", { id: "missing" });
        yield* textMessage(
          ["保存済みの内容を変更する必要はありませんでした。"],
          0,
        );
      } else if (text === "Chrome で資料を開いて") {
        const url = "https://example.com/docs";
        yield* fakeToolCall(
          "mcp__claude-in-chrome__navigate",
          { tabId: 42, url },
          "OK",
        );
        yield* fakeToolCall(
          "mcp__claude-in-chrome__tabs_context_mcp",
          {},
          JSON.stringify({
            availableTabs: [{ tabId: 42, url, title: "開発ガイド" }],
          }),
        );
        yield* textMessage(["資料を開きました。"], 0);
      } else if (text === "Cosense と Slack に書いて") {
        const project = "https://scrapbox.io/e2e-notes";
        yield* fakeToolCall(
          "Bash",
          {
            command: `printf '%s' '議事録' | cosense previewEdit --new ${project}`,
          },
          "previewId: pv-1\nstatus: create\nproject: e2e-notes\ntitle: 議事録\nops:\n> 議事録",
        );
        yield* fakeToolCall(
          "Bash",
          { command: `cosense submitEdit ${project} pv-1` },
          `commitId: c1\ntitle:    議事録\nurl:      ${project}/%E8%AD%B0%E4%BA%8B%E9%8C%B2\nreadableLink: ${project}/議事録`,
        );
        yield* fakeToolCall(
          "mcp__claude_ai_Slack__slack_send_message_draft",
          { channel_id: "C1", message: "議事録を書きました" },
          JSON.stringify({
            channel_link: "https://example.slack.com/archives/C1",
            channel_info: { channel_id: "C1", name: "dev-team", is_dm: false },
          }),
        );
        yield* fakeToolCall(
          "mcp__claude_ai_Slack__slack_send_message",
          { channel_id: "C1", message: "議事録を書きました" },
          JSON.stringify({
            message_link: "https://example.slack.com/archives/C1/p1",
          }),
        );
        yield* textMessage(["議事録を書いて共有しました。"], 0);
      } else if (text === "履歴の確認用タスクを削除") {
        yield* toolCall("task", "delete_task", {});
        yield* textMessage(["不要になったタスクを整理しました。"], 0);
      } else if (text === "同期の担当と内容を記録して") {
        const fields = [
          {
            description: "外部のタスクから同期した説明",
            edited_by: "todo-sync",
          },
          { progress_note: "同期を確認済み", edited_by: "todo-sync" },
        ];
        const result = await callTool("task", "update_tasks", {
          tasks: fields,
        });
        yield* textMessage(
          [result?.content[0]?.text ?? "更新できませんでした。"],
          0,
        );
      } else if (text === "各欄を最後に書いた人を確認して") {
        const result = await callTool("task", "get_task", {});
        const output = result?.content[0]?.text ?? "";
        const raw = /^各欄の最後の書き手: (.*)$/m.exec(output)?.[1];
        const edits = JSON.parse(raw ?? "{}");
        yield* textMessage(
          [
            [
              "### 各欄の最後の書き手",
              "",
              ...[
                ["説明", edits.description],
                ["進捗メモ", edits.progress_note],
              ].map(
                ([label, edit]) =>
                  `- ${label}：${edit?.source ?? "不明"} / ${edit?.edited_by ?? "名前なし"}`,
              ),
            ].join("\n"),
          ],
          0,
        );
      } else if (text.includes("タスクの情報を教えて")) {
        yield* textMessage(
          [taskContext === "" ? "タスクの情報はありません" : taskContext],
          0,
        );
      } else if (text.includes("サブエージェント並行")) {
        // 2 つのサブエージェントを並行起動し、片方が先に完了しても他方は実行中のまま残る（#416）
        yield {
          ...base,
          type: "system",
          subtype: "task_started",
          uuid: crypto.randomUUID(),
          task_id: "sub-a",
          run_id: "run-001",
          description: "フロントエンドの実装を調査",
          subagent_type: "Explore",
        } as unknown as SDKMessage;
        yield {
          ...base,
          type: "system",
          subtype: "task_started",
          uuid: crypto.randomUUID(),
          task_id: "sub-b",
          run_id: "run-002",
          description: "バックエンドの API を確認",
          subagent_type: "code-reviewer",
        } as unknown as SDKMessage;
        yield {
          ...base,
          type: "system",
          subtype: "task_progress",
          uuid: crypto.randomUUID(),
          task_id: "sub-a",
          run_id: "run-001",
          description: "フロントエンドの実装を調査",
          subagent_type: "Explore",
          summary: "chat-view.tsx の描画構成を確認中",
          usage: { total_tokens: 120, tool_uses: 2, duration_ms: 400 },
        } as unknown as SDKMessage;
        await sleep(300);
        yield {
          ...base,
          type: "system",
          subtype: "task_notification",
          uuid: crypto.randomUUID(),
          task_id: "sub-a",
          run_id: "run-001",
          status: "completed",
          output_file: "/tmp/sub-a.txt",
          summary: "画面構成の整理が完了しました",
        } as unknown as SDKMessage;
        // 片方が完了した状態でしばらく留め、もう片方が実行中のまま見えることを確認する
        await sleep(1500);
        yield {
          ...base,
          type: "system",
          subtype: "task_progress",
          uuid: crypto.randomUUID(),
          task_id: "sub-b",
          run_id: "run-002",
          description: "バックエンドの API を確認",
          subagent_type: "code-reviewer",
          summary: "router.ts のハンドラを確認中",
          usage: { total_tokens: 200, tool_uses: 3, duration_ms: 1500 },
        } as unknown as SDKMessage;
        await sleep(300);
        yield {
          ...base,
          type: "system",
          subtype: "task_notification",
          uuid: crypto.randomUUID(),
          task_id: "sub-b",
          run_id: "run-002",
          status: "completed",
          output_file: "/tmp/sub-b.txt",
          summary: "API 仕様の確認が完了しました",
        } as unknown as SDKMessage;
        yield* textMessage(
          ["2 つのサブエージェントの調査結果をまとめました。"],
          0,
        );
      } else if (text.includes("サブエージェント失敗停止")) {
        yield {
          ...base,
          type: "system",
          subtype: "task_started",
          uuid: crypto.randomUUID(),
          task_id: "sub-fail",
          run_id: "run-010",
          description: "依存パッケージの互換性確認",
        } as unknown as SDKMessage;
        yield {
          ...base,
          type: "system",
          subtype: "task_started",
          uuid: crypto.randomUUID(),
          task_id: "sub-stop",
          run_id: "run-011",
          description: "長時間のベンチマーク実行",
          subagent_type: "Benchmark",
        } as unknown as SDKMessage;
        yield {
          ...base,
          type: "system",
          subtype: "task_started",
          uuid: crypto.randomUUID(),
          task_id: "sub-ok",
          run_id: "run-012",
          description: "ドキュメントの整合性確認",
        } as unknown as SDKMessage;
        await sleep(150);
        yield {
          ...base,
          type: "system",
          subtype: "task_notification",
          uuid: crypto.randomUUID(),
          task_id: "sub-fail",
          run_id: "run-010",
          status: "failed",
          output_file: "/tmp/sub-fail.txt",
          summary: "依存関係の解決に失敗しました",
        } as unknown as SDKMessage;
        yield {
          ...base,
          type: "system",
          subtype: "task_notification",
          uuid: crypto.randomUUID(),
          task_id: "sub-stop",
          run_id: "run-011",
          status: "stopped",
          output_file: "/tmp/sub-stop.txt",
          summary: "タイムアウトにより停止しました",
        } as unknown as SDKMessage;
        yield {
          ...base,
          type: "system",
          subtype: "task_notification",
          uuid: crypto.randomUUID(),
          task_id: "sub-ok",
          run_id: "run-012",
          status: "completed",
          output_file: "/tmp/sub-ok.txt",
          summary: "",
        } as unknown as SDKMessage;
        yield* textMessage(["一部のサブエージェントで問題がありました。"], 0);
      } else if (text.includes("サブエージェント再開")) {
        // 同じ task_id を再開し、古い run_id の遅延通知が新しい実行に混ざらないことを確認
        yield {
          ...base,
          type: "system",
          subtype: "task_started",
          uuid: crypto.randomUUID(),
          task_id: "sub-resume",
          run_id: "run-001",
          description: "初回のコード調査",
          subagent_type: "Explore",
        } as unknown as SDKMessage;
        yield {
          ...base,
          type: "system",
          subtype: "task_notification",
          uuid: crypto.randomUUID(),
          task_id: "sub-resume",
          run_id: "run-001",
          status: "completed",
          output_file: "/tmp/r1.txt",
          summary: "初回調査が完了",
        } as unknown as SDKMessage;
        yield {
          ...base,
          type: "system",
          subtype: "task_started",
          uuid: crypto.randomUUID(),
          task_id: "sub-resume",
          run_id: "run-002",
          description: "再開後の追加調査",
          subagent_type: "Explore",
        } as unknown as SDKMessage;
        // 前回 run-001 の遅れた通知
        yield {
          ...base,
          type: "system",
          subtype: "task_notification",
          uuid: crypto.randomUUID(),
          task_id: "sub-resume",
          run_id: "run-001",
          status: "failed",
          output_file: "/tmp/r1.txt",
          summary: "遅れて届いた古い通知",
        } as unknown as SDKMessage;
        await sleep(200);
        yield {
          ...base,
          type: "system",
          subtype: "task_notification",
          uuid: crypto.randomUUID(),
          task_id: "sub-resume",
          run_id: "run-002",
          status: "completed",
          output_file: "/tmp/r2.txt",
          summary: "追加調査が完了",
        } as unknown as SDKMessage;
        yield* textMessage(
          ["再開したサブエージェントの調査も完了しました。"],
          0,
        );
      } else if (/^ツールでスヌーズ/.test(text)) {
        // 「ツールでスヌーズ: 終了日時|終了後の状態」「ツールでスヌーズを解除」（#458）。承認を求めてから呼ぶ
        const [until = "", resume = ""] = text
          .replace(/^ツールでスヌーズ: ?/, "")
          .split("|");
        const args = text.startsWith("ツールでスヌーズを解除")
          ? { cancel: true }
          : { until, ...(resume === "" ? {} : { resume_status: resume }) };
        const decision = await options?.canUseTool?.(
          "mcp__task__snooze_task",
          args,
          {
            signal: signal ?? new AbortController().signal,
            suggestions: [],
            toolUseID: `toolu_${crypto.randomUUID()}`,
          } as never,
        );
        if (decision?.behavior === "allow") {
          yield* toolCall("task", "snooze_task", args);
          yield* textMessage(["スヌーズを反映しました。"], 0);
        } else {
          yield* textMessage(["スヌーズを中止しました。"], 0);
        }
      } else if (
        text.includes("ツールでタスクをアーカイブ") ||
        text.includes("ツールでタスクを復元")
      ) {
        const archived = !text.includes("復元");
        const decision = await options?.canUseTool?.(
          "mcp__task__archive_task",
          { archived },
          {
            signal: signal ?? new AbortController().signal,
            suggestions: [],
            toolUseID: `toolu_${crypto.randomUUID()}`,
          } as never,
        );
        if (decision?.behavior === "allow") {
          yield* toolCall("task", "archive_task", { archived });
          yield* textMessage(
            [
              archived
                ? "タスクをアーカイブしました。"
                : "タスクを復元しました。",
            ],
            0,
          );
        } else {
          yield* textMessage(["アーカイブを中止しました。"], 0);
        }
      } else if (text.includes("ツールでタスクを削除")) {
        const decision = await options?.canUseTool?.(
          "mcp__task__delete_task",
          {},
          {
            signal: signal ?? new AbortController().signal,
            suggestions: [],
            toolUseID: `toolu_${crypto.randomUUID()}`,
          } as never,
        );
        if (decision?.behavior === "allow") {
          yield* toolCall("task", "delete_task", {});
          if (text.includes("削除後に再確認")) {
            yield* toolCall("task", "get_task", {});
          }
          yield* textMessage(["タスクを削除しました。"], 0);
        } else {
          yield* textMessage(["削除を中止しました。"], 0);
        }
      } else if (text.includes("CoSの予約の再開テスト")) {
        // 環境内の一時停止中の予約を調べ、承認を求めてからまとめて再開する
        const listed = await callTool("task", "cos_tasks", {});
        const { queues = [] } = JSON.parse(
          listed?.content[0]?.text ?? "{}",
        ) as {
          queues?: { chat_id: string; revision: string; paused: boolean }[];
        };
        const args = {
          queues: queues
            .filter((queue) => queue.paused)
            .map(({ chat_id, revision }) => ({ chat_id, revision })),
          quote: "全部再開して",
        };
        const decision = await options?.canUseTool?.(
          "mcp__task__resume_queues",
          args,
          {
            signal: signal ?? new AbortController().signal,
            suggestions: [],
            toolUseID: `toolu_${crypto.randomUUID()}`,
          } as never,
        );
        yield* textMessage(
          [
            `再開の結果: ${
              decision?.behavior === "allow"
                ? ((yield* toolCall("task", "resume_queues", args)) ?? "")
                : `拒否: ${decision?.message ?? ""}`
            }`,
          ],
          0,
        );
      } else if (text.includes("CoSの回答の本文: ")) {
        yield* textMessage([text.split("CoSの回答の本文: ").at(-1) ?? ""], 0);
      } else if (text.includes("CoSの操作テスト")) {
        // 本文の JSON（[ツール名, 引数] の配列）を、承認を求めてから順に呼ぶ（#1237）
        const calls = JSON.parse(/\[\[.*\]\]/s.exec(text)?.[0] ?? "[]") as [
          string,
          Record<string, unknown>,
        ][];
        const results: string[] = [];
        for (const [name, args] of calls) {
          const decision = await options?.canUseTool?.(
            `mcp__task__${name}`,
            args,
            {
              signal: signal ?? new AbortController().signal,
              suggestions: [],
              toolUseID: `toolu_${crypto.randomUUID()}`,
            } as never,
          );
          results.push(
            decision?.behavior === "allow"
              ? ((yield* toolCall("task", name, args)) ?? "")
              : `拒否: ${decision?.message ?? ""}`,
          );
        }
        yield* textMessage([`操作しました。${results.join("\n")}`], 0);
      } else if (text.includes("前提待ちにしていた依頼")) {
        yield* textMessage(["前提がそろったので、続きを終えました。"], 0);
      } else if (text.includes("前提待ちテスト")) {
        // 本文の「待つ: 」に続く task_id を、承認を求めてから前提待ちに登録する
        const args = {
          task_ids: /待つ: (\S+)/.exec(text)?.[1]?.split(",") ?? [],
          note: "公開の手順から続ける",
        };
        const decision = await options?.canUseTool?.(
          "mcp__task__wait_for_prerequisites",
          args,
          {
            signal: signal ?? new AbortController().signal,
            suggestions: [],
            toolUseID: `toolu_${crypto.randomUUID()}`,
          } as never,
        );
        const result =
          decision?.behavior === "allow"
            ? yield* toolCall("task", "wait_for_prerequisites", args)
            : "";
        yield* textMessage([`待ちます。${result ?? ""}`], 0);
      } else if (
        text.includes("<open-proposals>") &&
        text.includes("達成整理テスト")
      ) {
        // 完了の知らせに、達成した提案を外し、できない操作も試して答える（#1347）
        const attempt = async (name: string, args: Record<string, unknown>) => {
          const id = crypto.randomUUID();
          const decision = await options?.canUseTool?.(
            `mcp__task__${name}`,
            args,
            {
              signal: new AbortController().signal,
              toolUseID: id,
              requestId: id,
            },
          );
          if (decision?.behavior !== "allow") return "承認なしでは実行できない";
          const result = await callTool("task", name, args);
          return result?.isError === true
            ? (result.content[0]?.text ?? "失敗")
            : "実行した";
        };
        const chat_id = /答え終えた会話（chat_id: ([0-9a-f-]+)/.exec(text)?.[1];
        const listed = await callTool("task", "cos_tasks", {});
        const { proposals, tasks } = JSON.parse(
          listed?.content[0]?.text ?? "{}",
        ) as {
          proposals: { proposal_id: string; title: string }[];
          tasks: { task_id: string }[];
        };
        const tidy = (title: string, last: string) => {
          const found = proposals.find((p) => p.title.startsWith(title));
          return attempt("propose_work", {
            proposal_id: found?.proposal_id ?? "missing",
            withdraw_reason: "公開作業で達成済み",
            achieved: {
              chat_id,
              purpose: "図を「図」タブで一覧できます",
              conditions: [["図を「図」タブで一覧できます"], [last]],
            },
          });
        };
        const results = [
          `根拠なしの取り下げ: ${await attempt("propose_work", {
            proposal_id: proposals[0]?.proposal_id,
            withdraw_reason: "不要",
          })}`,
          `タスクの変更: ${await attempt("update_task", {
            task_id: tasks[0]?.task_id,
            status: "done",
          })}`,
          `一部だけ達成: ${await tidy("通知音", "音量を調整できます")}`,
          `すべて達成: ${await tidy("図タブ", "PR #1346 を作成してマージ")}`,
        ];
        yield* textMessage([results.join("\n\n")], 0);
      } else if (text.includes("CoSの達成整理テスト")) {
        for (const [title, completion] of [
          ["図タブのPRを準備", "図を一覧できること。PR を作成すること。"],
          ["通知音の追加", "音が鳴ること。音量を調整できること。"],
          ["公開作業1", "公開すること"],
          ["公開作業2", "公開すること"],
        ] as const)
          await callTool("task", "propose_work", {
            title: `${title}（達成整理テスト）`,
            new_task: title,
            prompt: title.startsWith("公開")
              ? "達成整理テストの公開をする"
              : "実装して PR を作る",
            background: "利用者の依頼",
            sources: "利用者の依頼",
            completion,
            exclusions: "なし",
          });
        yield* textMessage(["4件の作業を提案しました。"], 0);
      } else if (text.includes("達成整理テストの公開をする")) {
        yield* textMessage(
          [
            "公開しました。図を「図」タブで一覧できます。PR #1346 を作成してマージしました。通知音が鳴ります。",
          ],
          0,
        );
      } else if (text.includes("CoSの提案の変更テスト")) {
        // 未開始の提案を探し、「」内の文面に書き換える。「まとめる」なら、もう片方を取り下げる（#1230）
        const listed = await callTool("task", "cos_tasks", {});
        const { proposals } = JSON.parse(
          listed?.content[0]?.text ?? '{"proposals":[]}',
        ) as { proposals: { proposal_id: string; title: string }[] };
        const idOf = (title: string) =>
          proposals.find((p) => p.title === title)?.proposal_id;
        const merge = text.includes("まとめる");
        const result = await callTool("task", "propose_work", {
          proposal_id: idOf(merge ? "CI調査" : "認証調査"),
          prompt: /「(.+?)」/.exec(text)?.[1] ?? "条件を追加",
        });
        if (merge)
          await callTool("task", "propose_work", {
            proposal_id: idOf("認証調査"),
            withdraw_reason: "CI調査に統合したため",
          });
        const done = `提案を変更しました。${result?.content[0]?.text ?? ""}`;
        yield* text.includes("生成を続ける")
          ? textMessage([done, "最後まで答えました。"], 8000)
          : textMessage([done], 0);
      } else if (text.includes("開始条件をルーティンで待つ")) {
        // 担当が、この会話で条件を繰り返し確かめるルーティンを作り、始めずに回答を終える
        yield* toolCall("task", "create_routine", {
          name: "開始条件の確認",
          prompt: "そろったか確かめる",
          target_thread: "current",
          frequency: "interval",
          interval_minutes: 15,
        });
        yield* textMessage(["まだ始めていません。"], 0);
      } else if (text.includes("CoSの既存担当テスト")) {
        // 環境にある「認証」のタスクの担当に、続きの作業を提案する
        const listed = await callTool("task", "cos_tasks", {});
        const task = (
          JSON.parse(listed?.content[0]?.text ?? '{"tasks":[]}') as {
            tasks: { task_id: string; name: string }[];
          }
        ).tasks.find((item) => item.name === "認証");
        const chat_id = /chat_id: (\S+)/.exec(text)?.[1];
        await callTool("task", "propose_work", {
          title: "後続の実装",
          task_id: task?.task_id,
          chat_id,
          prompt: "後続の作業をする",
          background: "調査の続き",
          sources: "議事録",
          completion: "結果を報告",
          exclusions: "リリース",
        });
        yield* textMessage(["1件の作業を提案しました。"], 0);
      } else if (text.includes("CoSの委任テスト")) {
        // 「前提付き」では、環境にある「設計」のタスクを認証調査の前提にする（#1216）
        const listed = text.includes("前提付き")
          ? await callTool("task", "cos_tasks", {})
          : undefined;
        const design = (
          JSON.parse(listed?.content[0]?.text ?? '{"tasks":[]}') as {
            tasks: { task_id: string; name: string }[];
          }
        ).tasks.find((task) => task.name === "設計");
        for (const title of ["認証調査", "CI調査"])
          await callTool("task", "propose_work", {
            title,
            new_task: title,
            prompt: text.includes("一括返信")
              ? title === "認証調査"
                ? "認証の移行方法を聞く"
                : "CIの再実行を聞く"
              : text.includes("返事待ち")
                ? title === "認証調査"
                  ? "納品前の確認事項を教えて"
                  : "承認が必要な操作をして"
                : title === "CI調査" && text.includes("条件待ち")
                  ? "開始条件をルーティンで待つ"
                  : "原因を調査する",
            background: "調査依頼",
            sources: "議事録",
            completion: "結果を報告",
            exclusions: "実装",
            ...(design && title === "認証調査"
              ? {
                  after_task_id: design.task_id,
                  after_reason: "設計の結論で調べる範囲が変わるため",
                }
              : {}),
            // 「確認なしで始めて」なら、認証調査だけを頼まれたものとして開始を登録する（#1254）
            ...(title === "認証調査" && text.includes("確認なしで始めて")
              ? { start_quote: "確認なしで始めて" }
              : {}),
          });
        if (text.includes("生成を続ける")) {
          // 提案を登録したあとも回答が続き、途中で 1 件増える（#1226）
          yield* textMessage(["作業を提案しました。"], 4000);
          if (signal?.aborted) return;
          await callTool("task", "propose_work", {
            title: "追加調査",
            new_task: "追加調査",
            prompt: "原因を調査する",
            background: "調査依頼",
            sources: "議事録",
            completion: "結果を報告",
            exclusions: "実装",
          });
          yield* textMessage(
            ["続きを確認しています。", "最後まで答えました。"],
            7000,
          );
        } else yield* textMessage(["2件の作業を提案しました。"], 0);
      } else if (/ツールで(スレッドを移す|スレッドを一括で移す)/.test(text)) {
        // list_tasks・list_threads で探し、承認を求めてから移す（#494・#678）
        const name = /「(.+?)」/.exec(text)?.[1] ?? "";
        const found = await callTool("task", "list_tasks", { query: name });
        yield* toolCall("task", "list_tasks", { query: name });
        const taskId =
          /task_id: ([0-9a-f-]+)/.exec(found?.content[0]?.text ?? "")?.[1] ??
          "missing";
        const query = /検索語「(.+?)」/.exec(text)?.[1];
        let threadIds: string[] | undefined;
        if (query !== undefined) {
          const result = yield* toolCall("task", "list_threads", {
            query,
            unassigned_only: true,
          });
          const { threads } = JSON.parse(result ?? "{}") as {
            threads: { thread_id: string; title: string }[];
          };
          threadIds = threads.map((thread) => thread.thread_id);
          yield* textMessage(
            [
              `${threads.map((thread) => thread.title).join("、")}を「${name}」に移します。`,
            ],
            0,
          );
        }
        const input = {
          task_id: taskId,
          ...(threadIds === undefined ? {} : { thread_ids: threadIds }),
        };
        const decision = await options?.canUseTool?.(
          "mcp__task__move_thread_to_task",
          input,
          {
            signal: signal ?? new AbortController().signal,
            suggestions: [],
            toolUseID: `toolu_${crypto.randomUUID()}`,
          } as never,
        );
        if (decision?.behavior === "allow") {
          yield* toolCall("task", "move_thread_to_task", input);
          yield* textMessage([`スレッドを「${name}」に移しました。`], 0);
        } else {
          yield* textMessage(["移動を中止しました。"], 0);
        }
      } else if (/^外のファイルを読んで: /.test(text)) {
        // 会話のディレクトリの外を読む（#513）。承認で足したフォルダは、次から承認を求めない
        const lines: string[] = [];
        for (const filePath of text
          .replace(/^外のファイルを読んで: /, "")
          .split("|")) {
          const decision = await options?.canUseTool?.(
            "Read",
            { file_path: filePath },
            {
              signal: signal ?? new AbortController().signal,
              suggestions: [],
              toolUseID: `toolu_${crypto.randomUUID()}`,
            } as never,
          );
          const added = (
            decision?.behavior === "allow"
              ? (decision.updatedPermissions ?? [])
              : []
          ).flatMap((update) =>
            update.type === "addDirectories" ? update.directories : [],
          );
          lines.push(
            `${filePath}: ${
              decision?.behavior !== "allow"
                ? "拒否"
                : added.length > 0
                  ? `許可（フォルダを追加: ${added.join(", ")}）`
                  : "許可"
            }`,
          );
        }
        yield* textMessage([lines.join("\n\n")], 0);
      } else if (text.includes("ディレクトリを確かめて")) {
        // 渡されたディレクトリ（#509。未所属のスレッドの追加のディレクトリの確認用）
        const additional = options?.additionalDirectories ?? [];
        yield* textMessage(
          [
            `作業: ${options?.cwd ?? ""} / 追加: ${
              additional.length === 0 ? "なし" : additional.join(", ")
            }`,
          ],
          0,
        );
      } else if (text.startsWith("ルーティンの同期テスト: ")) {
        const task_id = text.slice("ルーティンの同期テスト: ".length);
        const write = async (name: string, input: Record<string, unknown>) =>
          (
            await options?.canUseTool?.(`mcp__task__${name}`, input, {
              signal: signal ?? new AbortController().signal,
              suggestions: [],
              toolUseID: `toolu_${crypto.randomUUID()}`,
              requestId: crypto.randomUUID(),
            })
          )?.behavior === "allow";
        const add = {
          task_id,
          url: "https://example.com/todo",
          label: "同期元",
        };
        if (await write("add_link", add))
          yield* toolCall("task", "add_link", add);
        const read = yield* toolCall("task", "get_task", {
          task_id,
          format: "json",
        });
        const id = JSON.parse(read ?? "{}").links?.[0]?.id;
        const edit = { task_id, id, label: "外部の TODO" };
        if (id !== undefined && (await write("update_link", edit))) {
          yield* toolCall("task", "update_link", edit);
        }
        const update = { task_id, description: "外部の TODO と同期済み" };
        if (await write("update_task", update)) {
          yield* toolCall("task", "update_task", update);
        }
        yield* textMessage(["同期が完了しました。"], 0);
      } else if (text.includes("タスクのツールを確かめて")) {
        // 渡されたタスクのツールの名前を並べる（#494。移したあとに所属タスクのツールが渡ることの確認用）
        const server = options?.mcpServers?.task as
          | { instance?: { _registeredTools: Record<string, unknown> } }
          | undefined;
        yield* textMessage(
          [
            `タスクのツール: ${Object.keys(server?.instance?._registeredTools ?? {}).join(", ")}`,
          ],
          0,
        );
      } else if (text.includes("ツールで新しいタスクを作成")) {
        // 会話のツールでタスクを作る（#436・#660）。一覧は承認なし、作成は承認を求める
        const name = /「(.+?)」/.exec(text)?.[1] ?? "ツールで作ったタスク";
        const description = /説明: ([\s\S]+)$/.exec(text)?.[1];
        const startWork = text.includes("（作業は始めない）")
          ? false
          : text.includes("（作業を始める）")
            ? true
            : undefined;
        yield* toolCall("task", "list_tasks", { query: name });
        const input = {
          name,
          ...(description === undefined ? {} : { description }),
          progress_note: "会話から起票した",
          links: [{ url: "https://example.com/interview", label: "日程" }],
          ...(startWork === undefined ? {} : { start_work: startWork }),
        };
        const decision = await options?.canUseTool?.(
          "mcp__task__create_task",
          input,
          {
            signal: signal ?? new AbortController().signal,
            suggestions: [],
            toolUseID: `toolu_${crypto.randomUUID()}`,
          } as never,
        );
        if (decision?.behavior === "allow") {
          yield* toolCall("task", "create_task", input);
          yield* textMessage([`タスク「${name}」を作成しました。`], 0);
        } else {
          yield* textMessage(["作成を中止しました。"], 0);
        }
      } else if (text.includes("選択肢で質問")) {
        // AskUserQuestion（#422）。答え（answers）と未回答の理由（annotations）をそのまま返す
        const decision = await options?.canUseTool?.(
          "AskUserQuestion",
          {
            questions: [
              {
                question: text.includes("長文")
                  ? LONG_QUESTION
                  : "どの言語で書きますか？",
                header: "言語",
                options: [
                  { label: "TypeScript", description: "型を付けて書く" },
                  { label: "Python", description: "手軽に書く" },
                ],
                multiSelect: false,
              },
              {
                question: "どの機能を入れますか？",
                header: "機能",
                options: [
                  { label: "ログ", description: "動きを記録する" },
                  { label: "テスト", description: "自動で確かめる" },
                ],
                multiSelect: true,
              },
            ],
          },
          {
            signal: signal ?? new AbortController().signal,
            suggestions: [],
            toolUseID: "toolu_ask",
            displayName: "AskUserQuestion",
          } as never,
        );
        const updated =
          decision?.behavior === "allow"
            ? (decision.updatedInput as {
                answers?: Record<string, string>;
                annotations?: Record<string, { unanswered?: string }>;
              })
            : undefined;
        const answers = Object.entries(updated?.answers ?? {});
        yield* textMessage(
          [
            decision?.behavior !== "allow"
              ? "質問が中止されました"
              : answers.length === 0
                ? `答えはありませんでした（${[
                    ...new Set(
                      Object.values(updated?.annotations ?? {}).map(
                        (note) => note.unanswered,
                      ),
                    ),
                  ].join(", ")}）`
                : `答え: ${answers.map(([q, a]) => `${q}=${a}`).join(" / ")}`,
          ],
          0,
        );
      } else if (text.includes("承認")) {
        const decision = await options?.canUseTool?.(
          "Bash",
          { command: "touch e2e.txt", description: "Create e2e.txt" },
          {
            signal: signal ?? new AbortController().signal,
            suggestions: [],
            toolUseID: "toolu_e2e",
            displayName: "Bash",
            description: "Create e2e.txt",
          } as never,
        );
        yield* textMessage(
          [
            decision?.behavior === "allow"
              ? "許可されました"
              : "拒否されました",
          ],
          0,
        );
      } else if (text.startsWith("止めるまで")) {
        yield* textMessage(["1\n"], UNTIL_STOPPED_MS);
      } else if (text.includes("ゆっくり") || text.includes("じっくり")) {
        yield* textMessage(
          Array.from({ length: 40 }, (_, i) => `${i + 1}\n`),
          text.includes("じっくり") ? 300 : 150,
        );
      } else if (
        text.includes("ノート名と出典を表示して") &&
        cited.length > 0
      ) {
        const [, id, title] =
          /<wiki-page id="([^"]+)" title="([^"]+)"/.exec(reference) ?? [];
        yield* textMessage(
          [
            `ノート「[${title}](wiki:${id})」を確認しました。\n議事録は金曜日に共有します。${cited[0]}\n[未登録ノート](wiki:fake)への参照も確認しました。`,
          ],
          0,
        );
      } else if (cited.length > 0) {
        yield* textMessage(
          [`参照: ${cited.join(" ")} と [偽のページ](wiki:fake)。`, text],
          0,
        );
      } else if (images > 0) {
        yield* textMessage([`画像 ${images} 枚: `, text], 0);
      } else {
        yield* textMessage(["了解: ", text], 0);
      }

      if (signal?.aborted) return;
      // #1024: 最初のサイド実行だけエラーにし、同じ依頼の再実行は成功する。
      if (
        text.startsWith("続きの依頼: 再実行の失敗を検証") &&
        !failedRecommendationRetries.has(text)
      ) {
        failedRecommendationRetries.add(text);
        yield {
          ...base,
          type: "result",
          subtype: "error_during_execution",
          errors: ["mock recommendation failure"],
          is_error: true,
          uuid: crypto.randomUUID(),
        } as unknown as SDKMessage;
        return;
      }
      if (
        text.includes("<answer-summary>") &&
        text.includes("<question>\n要約が上限に達する質問\n</question>")
      ) {
        yield {
          ...base,
          type: "result",
          subtype: "error_max_turns",
          errors: ["Reached maximum number of turns (1)"],
          is_error: true,
          uuid: crypto.randomUUID(),
        } as unknown as SDKMessage;
        return;
      }
      // 実機と同じく、回答のたびに利用枠の情報が届く（docs/spikes/rate-limits.md）
      const resetsAt = Math.floor(Date.now() / 1000) + 2 * 60 * 60;
      yield {
        ...base,
        type: "rate_limit_event",
        uuid: crypto.randomUUID(),
        rate_limit_info: {
          status: "allowed",
          resetsAt,
          rateLimitType: "five_hour",
          unifiedWindows: {
            five_hour: { utilization: 0.62, resetsAt, status: "allowed" },
            seven_day: {
              utilization: 0.67,
              resetsAt: resetsAt + 3 * 24 * 60 * 60,
              status: "allowed",
            },
          },
        },
      } as unknown as SDKMessage;
      yield {
        ...base,
        type: "result",
        subtype: "success",
        stop_reason: "end_turn",
        is_error: false,
        result: "",
        duration_ms: 10,
        duration_api_ms: 10,
        num_turns: 1,
        total_cost_usd: 0.001,
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
        // 実機と同じく、セッションの累計（resume すると前のターンの分を含む。#489）。
        // 2 ターン目からはキャッシュを読む
        modelUsage: {
          "claude-e2e": {
            inputTokens: 10 * usageTurn,
            outputTokens: 5 * usageTurn,
            cacheReadInputTokens: 100 * (usageTurn - 1),
            cacheCreationInputTokens: 100,
            costUSD: 0.001 * usageTurn,
            webSearchRequests: 0,
            contextWindow: 200_000,
            maxOutputTokens: 32_000,
          },
        },
        permission_denials: [],
        uuid: crypto.randomUUID(),
      } as unknown as SDKMessage;
    })();
    // コンテキストの使用量（#245）。セッションのターンが進むほど増える
    return Object.assign(generator, {
      getContextUsage: async () => contextUsageFor(turn),
    });
  };
};

/** セッションごとのターン数（コンテキストの使用量の作り分けに使う）。 */
const turnsBySession = new Map<string, number>();

const contextUsageFor = (turn: number) => {
  const messages = 1500 * turn;
  const systemPrompt = 3000;
  const tools = 12000;
  const totalTokens = systemPrompt + tools + messages;
  const maxTokens = 200_000;
  return {
    categories: [
      {
        id: "system_prompt",
        name: "System prompt",
        tokens: systemPrompt,
        color: "",
        kind: "used",
      },
      {
        id: "system_tools",
        name: "System tools",
        tokens: tools,
        color: "",
        kind: "used",
      },
      {
        id: "messages",
        name: "Messages",
        tokens: messages,
        color: "",
        kind: "used",
      },
      {
        id: "free_space",
        name: "Free space",
        tokens: maxTokens - totalTokens,
        color: "",
        kind: "free",
      },
    ],
    totalTokens,
    maxTokens,
    rawMaxTokens: maxTokens,
    percentage: (totalTokens / maxTokens) * 100,
    gridRows: [],
    model: "mock",
    memoryFiles: [],
    mcpTools: [],
    agents: [],
    isAutoCompactEnabled: true,
    apiUsage: null,
  };
};
