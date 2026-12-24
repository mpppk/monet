import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createRecommendationHistoryRepository } from "../../src/db/recommendation-history-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import {
  buildRecommendationPrompt,
  computeRecommendationPromptVersion,
  createRecommendationRepository,
  createRecommendationService,
  MAX_REASON_LENGTH,
  MAX_RECOMMENDED_ACTIONS,
  parseRecommendations,
  RECOMMENDATION_PROMPT_VERSION,
  RECOMMENDATION_SYSTEM_PROMPT,
  resolveRecommendationModelId,
} from "../../src/task/recommendations.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = (output = '{"actions": []}') => {
  const opened = openDatabase(":memory:");
  if (Result.isFailure(opened)) throw opened.error;
  const { db } = opened.value;
  const tasks = createTaskRepository(db);
  const chats = createChatRepository(db);
  const prompts: string[] = [];
  const errors: unknown[] = [];
  let next = output;
  let environment = "";
  const environmentCalls: { taskId: string; cwd?: string }[] = [];
  const service = createRecommendationService({
    tasks,
    repository: createRecommendationRepository(db),
    generate: async (prompt) => {
      prompts.push(prompt);
      return next;
    },
    environmentOf: (taskId) => {
      environmentCalls.push({ taskId });
      return environment;
    },
    onError: (error) => errors.push(error),
  });
  const task = unwrap(tasks.createTask({ name: "採用", directories: ["/w"] }));
  const say = (chatId: string, role: "user" | "assistant", text: string) =>
    unwrap(
      chats.saveMessage(chatId, {
        id: crypto.randomUUID(),
        role,
        parts: [{ type: "text", text }],
      }),
    );
  return {
    db,
    history: createRecommendationHistoryRepository(db),
    tasks,
    chats,
    service,
    task,
    prompts,
    errors,
    say,
    environmentCalls,
    setEnvironment: (value: string) => {
      environment = value;
    },
    setOutput: (value: string) => {
      next = value;
    },
  };
};

const TWO = JSON.stringify({
  actions: [
    { title: "候補者に日程を送る", prompt: "候補者向けの日程の案内文を書いて" },
    { title: "評価表を作る", prompt: "二次面接の評価表を作って" },
  ],
});

describe("推奨アクション（#437）", () => {
  test("出力から候補を取り出し、不正な要素は捨て、上限で切る", () => {
    expect(parseRecommendations(`前置き\n${TWO}\n後書き`)).toEqual([
      {
        title: "候補者に日程を送る",
        prompt: "候補者向けの日程の案内文を書いて",
      },
      { title: "評価表を作る", prompt: "二次面接の評価表を作って" },
    ]);
    const many = JSON.stringify({
      actions: [
        { title: "", prompt: "空のタイトル" },
        { title: "本文なし" },
        ...Array.from({ length: 5 }, (_, i) => ({
          title: `候補${i}`,
          prompt: `依頼${i}`,
        })),
      ],
    });
    expect(parseRecommendations(many)?.map((a) => a.title)).toEqual(
      Array.from({ length: MAX_RECOMMENDED_ACTIONS }, (_, i) => `候補${i}`),
    );
    expect(parseRecommendations('{"actions": []}')).toEqual([]);
    expect(parseRecommendations("JSON ではない")).toBeUndefined();
  });

  test("理由は空白を詰めて上限で切り、未指定・不正でも候補を残す", () => {
    const actions = parseRecommendations(
      JSON.stringify({
        actions: [
          {
            title: "候補1",
            prompt: "依頼1",
            reason: " 理由です。\n  引き続き作業します。",
          },
          {
            title: "候補2",
            prompt: "依頼2",
            reason: "理由".repeat(MAX_REASON_LENGTH),
          },
          { title: "候補3", prompt: "依頼3", reason: 3 },
        ],
      }),
    );
    expect(actions?.map((action) => action.reason)).toEqual([
      "理由です。 引き続き作業します。",
      "理由".repeat(MAX_REASON_LENGTH / 2),
      undefined,
    ]);
  });

  test("Claude Desktop で開く候補（#742）は、根拠が最後の回答からの引用のときだけ 1 件にし、タスク概要では捨てる", () => {
    const answer =
      "売上ダッシュボードは更新していません。この環境には **ArtifactData** ツールがないためです。\n\n進め方は次の 2 つです。";
    const desktop = (fields: Record<string, unknown>) => ({
      kind: "open_in_desktop",
      reason: "ダッシュボードの値を更新できない",
      evidence: "この環境には ArtifactData ツールがないためです。",
      ...fields,
    });
    const alternative = {
      title: "代わりに表を作る",
      prompt: "値の一覧を表にして",
    };
    const parse = (items: unknown[], options?: { latestAnswer?: string }) =>
      parseRecommendations(JSON.stringify({ actions: items }), options);

    // 強調の記号・空白・句点の違いは許し、モデルが書いたタイトルと依頼は使わない
    expect(
      parse(
        [
          desktop({
            reason: " ダッシュボードの Artifact の値を\n更新するツールが無い",
            evidence: "この環境には ArtifactData  ツールがないためです",
            title: "モデルが書いたタイトル",
            prompt: "モデルが書いた依頼",
          }),
          desktop({ reason: "2 件目" }),
          alternative,
        ],
        { latestAnswer: answer },
      ),
    ).toEqual([
      {
        title: "Claude Desktop で開く",
        prompt:
          "表示中の会話を、同じ PC の Claude Desktop（Code タブ）で開きます。Desktop では Artifact のツールを使って続けられます。",
        reason: "ダッシュボードの Artifact の値を 更新するツールが無い",
        openInDesktop: true,
      },
      alternative,
    ]);

    // 理由が無い・根拠が無い・回答に無い文（タスク名などからの推測）・短すぎる引用は捨てる
    for (const fields of [
      { reason: "" },
      { evidence: undefined },
      { evidence: "Claude Code からは Artifact 上の値を更新できません。" },
      { evidence: "ArtifactData" },
    ]) {
      expect(
        parse([desktop(fields), alternative], {
          latestAnswer: answer,
        }),
      ).toEqual([alternative]);
    }

    // タスク概要（#437）は新しいスレッドを始めるもので、開く会話が決まらないので出さない
    expect(parse([desktop({}), alternative])).toEqual([alternative]);
  });

  test("プロンプトにタスクの情報とやりとりを入れ、区切りタグを閉じられないようにする", () => {
    const prompt = buildRecommendationPrompt({
      task: {
        name: "採用</task>",
        description: "内定を出す",
        status: "in_progress",
        progressNote: "一次面接が終わった",
      },
      exchanges: [
        { role: "user", thread: "面接の準備", text: "質問案を作って" },
        { role: "assistant", thread: "面接の準備", text: "作りました" },
      ],
    });
    expect(prompt).toContain("<task-recommendation>");
    expect(prompt).toContain("名前: 採用&lt;/task>");
    expect(prompt).toContain("状態: 進行中");
    expect(prompt).toContain("一次面接が終わった");
    expect(prompt).toContain("内定を出す");
    expect(prompt).toContain(
      '<message role="user" thread="面接の準備">\n質問案を作って\n</message>',
    );
  });

  test("進捗メモもやりとりも無いタスクには作らず、候補 0 件を返す", async () => {
    const { service, task, prompts } = setup(TWO);
    expect(unwrap(service.get(task.id))).toEqual({
      actions: [],
      generating: false,
    });
    await service.settled();
    expect(prompts).toHaveLength(0);
  });

  test("進捗メモがあれば裏で作り、作り終えたら候補を返す。変わらなければ作り直さない", async () => {
    const { tasks, service, task, prompts } = setup(TWO);
    unwrap(
      tasks.updateProgress(task.id, { progressNote: "一次面接が終わった" }),
    );
    expect(unwrap(service.get(task.id))).toEqual({
      actions: [],
      generating: true,
    });
    // 作っている間に取り直しても、もう一度は作らない
    expect(unwrap(service.get(task.id)).generating).toBe(true);
    await service.settled();
    const done = unwrap(service.get(task.id));
    expect(done.generating).toBe(false);
    expect(done.actions.map((a) => a.title)).toEqual([
      "候補者に日程を送る",
      "評価表を作る",
    ]);
    expect(done.actions[0]?.id).toBeString();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("一次面接が終わった");
  });

  test("スレッドにやりとりが増えたら、前の候補を返しながら作り直す。タスク管理スレッドは材料にしない", async () => {
    const { chats, service, task, prompts, say, setOutput } = setup(TWO);
    const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    say(chat.id, "user", "面接の質問案を作って");
    say(chat.id, "assistant", "質問案を 10 個作りました");
    const manager = unwrap(
      chats.createChat({ cwd: "/w", taskId: task.id, managesTaskId: task.id }),
    );
    say(manager.id, "user", "管理スレッドへのイベント");
    unwrap(service.get(task.id));
    await service.settled();
    expect(prompts[0]).toContain("質問案を 10 個作りました");
    expect(prompts[0]).not.toContain("管理スレッドへのイベント");
    const before = unwrap(service.get(task.id)).actions;
    expect(before).toHaveLength(2);

    setOutput('{"actions": []}');
    say(chat.id, "user", "評価表も作って");
    expect(unwrap(service.get(task.id))).toEqual({
      actions: before,
      generating: true,
    });
    await service.settled();
    // 新しい提案が 0 件なら、候補は無くなる
    expect(unwrap(service.get(task.id))).toEqual({
      actions: [],
      generating: false,
    });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("評価表も作って");
  });

  test("出力を読めなければ前の候補を残し、次に開いたときに作り直す", async () => {
    const { tasks, service, task, prompts, errors, setOutput } = setup(TWO);
    unwrap(tasks.updateProgress(task.id, { progressNote: "メモ" }));
    unwrap(service.get(task.id));
    await service.settled();
    unwrap(tasks.updateProgress(task.id, { progressNote: "メモ2" }));
    setOutput("読めない出力");
    unwrap(service.get(task.id));
    await service.settled();
    expect(errors).toHaveLength(1);
    const kept = unwrap(service.get(task.id));
    expect(kept.actions).toHaveLength(2);
    expect(kept.generating).toBe(true);
    await service.settled();
    expect(prompts).toHaveLength(3);
  });

  test("アーカイブ済みのタスクには作らない", async () => {
    const { tasks, service, task, prompts } = setup(TWO);
    unwrap(tasks.updateProgress(task.id, { progressNote: "メモ" }));
    unwrap(tasks.setArchived(task.id, true));
    expect(unwrap(service.get(task.id)).actions).toEqual([]);
    await service.settled();
    expect(prompts).toHaveLength(0);
  });
});

describe("作成と同時に作業を始めるときの推奨アクション（#483）", () => {
  test("進捗メモもやりとりも無いタスクでも作り、保存して概要でも同じものを返す", async () => {
    const { service, task, prompts } = setup(TWO);
    const generated = await service.generateNow(task.id);
    expect(
      Result.isSuccess(generated) && generated.value.map((a) => a.title),
    ).toEqual(["候補者に日程を送る", "評価表を作る"]);
    expect(prompts[0]).toContain("名前: 採用");
    expect(unwrap(service.get(task.id))).toMatchObject({ generating: false });
    expect(unwrap(service.get(task.id)).actions.map((a) => a.title)).toEqual([
      "候補者に日程を送る",
      "評価表を作る",
    ]);
    // 同じ材料なら作り直さない
    await service.generateNow(task.id);
    expect(prompts).toHaveLength(1);
  });

  test("作れなければ理由を返す", async () => {
    const { service, task, setOutput } = setup();
    setOutput("not json");
    const generated = await service.generateNow(task.id);
    expect(Result.isFailure(generated) && generated.error.message).toBe(
      "推奨アクションの出力を読めませんでした。",
    );
  });

  test("質問を送った直後の材料を、保存した候補の材料として記録し直す", async () => {
    const { chats, service, task, prompts, say } = setup(TWO);
    await service.generateNow(task.id);
    const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    say(chat.id, "user", "候補者に日程を送る文面を書いて");
    unwrap(service.keepForCurrentMaterial(task.id));
    expect(unwrap(service.get(task.id)).generating).toBe(false);
    expect(prompts).toHaveLength(1);
  });

  test("環境の指示も材料にし、送った直後に記録し直しても作り直さない（#485）", async () => {
    const { chats, service, task, prompts, say, setEnvironment } = setup(TWO);
    setEnvironment("<environment>\n対話するユーザは niboshi\n</environment>");
    await service.generateNow(task.id);
    expect(prompts[0]).toContain("対話するユーザは niboshi");
    const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    say(chat.id, "user", "候補者に日程を送る文面を書いて");
    unwrap(service.keepForCurrentMaterial(task.id));
    expect(unwrap(service.get(task.id)).generating).toBe(false);
    expect(prompts).toHaveLength(1);
  });
});

describe("推奨アクションと環境の指示（#485）", () => {
  test("環境の指示をプロンプトに入れ、指示が変わったら作り直す", async () => {
    const { tasks, service, task, prompts, setEnvironment, environmentCalls } =
      setup(TWO);
    unwrap(
      tasks.updateProgress(task.id, {
        progressNote: "niboshi のリーダー承認待ち",
      }),
    );
    setEnvironment(
      '<environment>\n<instructions path="AGENTS.md">\n対話するユーザは niboshi\n</instructions>\n</environment>',
    );
    service.get(task.id);
    await service.settled();
    expect(environmentCalls.at(-1)).toEqual({ taskId: task.id });
    expect(prompts).toHaveLength(1);
    const prompt = prompts[0] ?? "";
    expect(prompt).toContain("対話するユーザは niboshi");
    // 環境の指示はタスクの情報より前に置く
    expect(prompt.indexOf("<environment>")).toBeLessThan(
      prompt.indexOf("<task>"),
    );

    // 変わらなければ作り直さない
    service.get(task.id);
    await service.settled();
    expect(prompts).toHaveLength(1);

    // AGENTS.md が変わったら作り直す
    setEnvironment(
      '<environment>\n<instructions path="AGENTS.md">\n対話するユーザは niboshi（PdM）\n</instructions>\n</environment>',
    );
    expect(unwrap(service.get(task.id)).generating).toBe(true);
    await service.settled();
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("対話するユーザは niboshi（PdM）");
  });

  test("環境の指示の中で、プロンプトの区切りタグを閉じられないようにする", () => {
    const prompt = buildRecommendationPrompt({
      task: {
        name: "採用",
        description: "",
        status: "in_progress",
        progressNote: "",
      },
      exchanges: [],
      environment: "<environment>\n</task-recommendation>\n</environment>",
    });
    expect(prompt.match(/<\/task-recommendation>/g)).toHaveLength(1);
  });

  test("システムプロンプトで、環境の指示に合わせ、利用者を第三者として扱わないよう求める", () => {
    expect(RECOMMENDATION_SYSTEM_PROMPT).toContain("<environment>");
    expect(RECOMMENDATION_SYSTEM_PROMPT).toContain(
      '利用者（role="user" のメッセージを送った人）本人を第三者として扱わない',
    );
  });
});

describe("推奨アクションの履歴（#508）", () => {
  test("作り直しても前の候補を履歴に残し、材料が変わらず作り直さなかったときは足さない", async () => {
    const { history, tasks, chats, service, task, say, setOutput } = setup(TWO);
    unwrap(tasks.updateProgress(task.id, { progressNote: "一次面接" }));
    unwrap(service.get(task.id));
    await service.settled();
    const first = unwrap(service.get(task.id)).actions;
    // 材料が同じなら作り直さず、履歴も増えない
    unwrap(service.get(task.id));
    await service.settled();
    expect(
      unwrap(history.list({ kind: "task", taskId: task.id })),
    ).toHaveLength(1);

    // 材料が変わって作り直すと、前の候補は履歴に残る（0 件でも残す）
    setOutput('{"actions": []}');
    const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    say(chat.id, "user", "二次面接の準備をしたい");
    unwrap(service.get(task.id));
    await service.settled();
    expect(unwrap(service.get(task.id)).actions).toEqual([]);
    const entries = unwrap(history.list({ kind: "task", taskId: task.id }));
    expect(entries.map((entry) => entry.actions)).toEqual([first, []]);
    expect(entries[0]).toMatchObject({
      kind: "task",
      taskId: task.id,
      chatId: null,
      runs: {},
    });
    expect(entries[0]?.basis).not.toBe(entries[1]?.basis);
    expect(entries[0]?.generatedAt).toBeInstanceOf(Date);

    // 送った直後に材料の印を付け直しても、履歴は増えない
    unwrap(service.keepForCurrentMaterial(task.id));
    expect(
      unwrap(history.list({ kind: "task", taskId: task.id })),
    ).toHaveLength(2);
  });

  test("実行した候補に、実行した日時と送り先の会話を記録する。会話・タスクを消すと送り先は空になり、履歴も消える", async () => {
    const { history, chats, tasks, service, task } = setup(TWO);
    const generated = unwrap(await service.generateNow(task.id));
    const [action] = generated;
    if (action === undefined) throw new Error("候補がありません");
    const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    service.recordRun(action.id, chat.id);
    const [entry] = unwrap(history.list({ kind: "task", taskId: task.id }));
    expect(Object.keys(entry?.runs ?? {})).toEqual([action.id]);
    expect(entry?.runs[action.id]).toEqual([
      { chatId: chat.id, executedAt: expect.any(Date) },
    ]);
    // 履歴に無い候補は記録しない
    expect(unwrap(history.recordRun("unknown", chat.id))).toBe(false);

    // 送り先の会話を消すと、送り先は空になる
    unwrap(chats.deleteGroup(chat.groupId));
    expect(
      unwrap(history.list({ kind: "task", taskId: task.id }))[0]?.runs[
        action.id
      ],
    ).toEqual([{ chatId: null, executedAt: expect.any(Date) }]);

    // タスクを消すと、そのタスクの履歴も消える
    unwrap(tasks.deleteTask(task.id));
    expect(unwrap(history.list({ kind: "task", taskId: task.id }))).toEqual([]);
  });

  test("生成に使ったモデル ID とプロンプトバージョンを履歴に残し、変更後も過去分を保持する（#612）", async () => {
    const opened = openDatabase(":memory:");
    if (Result.isFailure(opened)) throw opened.error;
    const { db, sqlite } = opened.value;
    const tasks = createTaskRepository(db);
    const repository = createRecommendationRepository(db);
    const history = createRecommendationHistoryRepository(db);
    const task = unwrap(
      tasks.createTask({ name: "採用", directories: ["/w"] }),
    );

    // 既存履歴（メタデータ未記録）は null としてそのまま読める
    sqlite
      .query(
        `INSERT INTO recommendation_history (id, kind, task_id, chat_id, basis, actions, generated_at)
         VALUES (?, 'task', ?, NULL, 'legacy-basis', '[]', ?)`,
      )
      .run("legacy-1", task.id, Date.now() - 10_000);

    // 1 回目（v1 + haiku、候補あり）
    const serviceV1 = createRecommendationService({
      tasks,
      repository,
      promptVersion: RECOMMENDATION_PROMPT_VERSION,
      generate: async () => ({
        text: TWO,
        model: "claude-haiku-4-5-20251001",
      }),
    });
    unwrap(tasks.updateProgress(task.id, { progressNote: "一次面接" }));
    unwrap(serviceV1.get(task.id));
    await serviceV1.settled();

    // 2 回目（モデルとプロンプトバージョンを変更、候補 0 件）
    const serviceV2 = createRecommendationService({
      tasks,
      repository,
      promptVersion: "v2-custom-ver",
      generate: async () => ({
        text: '{"actions": []}',
        model: "claude-sonnet-4-6",
      }),
    });
    // 入力が同じでも生成ルールの版が変われば再生成し、旧版の履歴も残す。
    expect(unwrap(serviceV2.get(task.id)).generating).toBe(true);
    await serviceV2.settled();

    const entries = unwrap(history.list({ kind: "task", taskId: task.id }));
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      id: "legacy-1",
      model: null,
      promptVersion: null,
      actions: [],
    });
    expect(entries[1]).toMatchObject({
      model: "claude-haiku-4-5-20251001",
      promptVersion: RECOMMENDATION_PROMPT_VERSION,
    });
    expect(entries[1]?.actions).toHaveLength(2);
    expect(entries[2]).toMatchObject({
      model: "claude-sonnet-4-6",
      promptVersion: "v2-custom-ver",
      actions: [],
    });

    // タスク内容が違うだけの生成では同じプロンプトバージョンになる
    const task2 = unwrap(
      tasks.createTask({ name: "別タスク", directories: ["/w"] }),
    );
    unwrap(tasks.updateProgress(task2.id, { progressNote: "別メモ" }));
    unwrap(serviceV1.get(task2.id));
    await serviceV1.settled();
    const otherEntries = unwrap(
      history.list({ kind: "task", taskId: task2.id }),
    );
    expect(otherEntries[0]?.promptVersion).toBe(RECOMMENDATION_PROMPT_VERSION);
  });

  test("プロンプトバージョンは指示・テンプレートが変わると変化し、resolveRecommendationModelId は実モデルを優先する（#612）", () => {
    const base = computeRecommendationPromptVersion(
      RECOMMENDATION_SYSTEM_PROMPT,
      buildRecommendationPrompt,
    );
    const differentSystem = computeRecommendationPromptVersion(
      `${RECOMMENDATION_SYSTEM_PROMPT}\n追加ルール`,
      buildRecommendationPrompt,
    );
    const differentTemplate = computeRecommendationPromptVersion(
      RECOMMENDATION_SYSTEM_PROMPT,
      (source) => `PREFIX\n${buildRecommendationPrompt(source)}`,
    );
    expect(base).toBe(RECOMMENDATION_PROMPT_VERSION);
    expect(differentSystem).not.toBe(base);
    expect(differentTemplate).not.toBe(base);

    expect(
      resolveRecommendationModelId({
        modelUsage: {
          "claude-haiku-4-5-20251001": { outputTokens: 120 },
          "claude-sonnet-4-6": { outputTokens: 20 },
        },
        responseModelId: "claude-other",
        fallbackModel: "haiku",
      }),
    ).toBe("claude-haiku-4-5-20251001");
    expect(
      resolveRecommendationModelId({
        responseModelId: "claude-haiku-4-5-20251001",
        fallbackModel: "haiku",
      }),
    ).toBe("claude-haiku-4-5-20251001");
    expect(
      resolveRecommendationModelId({
        fallbackModel: "haiku",
      }),
    ).toBe("haiku");
  });

  test("生成や出力読み取りに失敗したとき失敗履歴を DB に残し、ログに task と history ID を出し、成功前提の一覧や実行記録には混ぜない（#790）", async () => {
    const opened = openDatabase(":memory:");
    if (Result.isFailure(opened)) throw opened.error;
    const { db } = opened.value;
    const tasks = createTaskRepository(db);
    const repository = createRecommendationRepository(db);
    const history = createRecommendationHistoryRepository(db);
    const task = unwrap(
      tasks.createTask({ name: "採用", directories: ["/w"] }),
    );
    const reported: { error: unknown; context?: Record<string, string> }[] = [];
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };

    try {
      let mode: "parse-fail" | "throw" | "ok" = "parse-fail";
      const longBadOutput = `JSONではない回答:${"あ".repeat(300)}`;
      const service = createRecommendationService({
        tasks,
        repository,
        model: "claude-haiku-4-5",
        promptVersion: "task-v-test",
        generate: async () => {
          if (mode === "parse-fail") {
            return { text: longBadOutput, model: "claude-haiku-4-5-20251001" };
          }
          if (mode === "throw") {
            throw new Error("モデル呼び出しタイムアウト");
          }
          return { text: TWO, model: "claude-haiku-4-5-20251001" };
        },
        onError: (error, context) => {
          reported.push({
            error,
            ...(context === undefined ? {} : { context }),
          });
        },
      });

      // 1. 出力の読み取りに失敗 → raw_output 全文・model・promptVersion・error が status="failed" で残る
      unwrap(tasks.updateProgress(task.id, { progressNote: "一次面接メモ" }));
      unwrap(service.get(task.id));
      await service.settled();

      expect(reported).toHaveLength(1);
      const parseHistoryId = reported[0]?.context?.historyId;
      expect(reported[0]?.context?.taskId).toBe(task.id);
      expect(parseHistoryId).toBeString();
      const parseRow = unwrap(history.findById(parseHistoryId ?? ""));
      expect(parseRow).toMatchObject({
        id: parseHistoryId,
        kind: "task",
        taskId: task.id,
        chatId: null,
        status: "failed",
        error: "推奨アクションの出力を読めませんでした。",
        rawOutput: longBadOutput,
        model: "claude-haiku-4-5-20251001",
        promptVersion: "task-v-test",
        actions: [],
      });

      // 2. 生成そのものが例外で失敗 → rawOutput は null、error に原因が残る
      mode = "throw";
      unwrap(tasks.updateProgress(task.id, { progressNote: "二次面接メモ" }));
      unwrap(service.get(task.id));
      await service.settled();

      expect(reported).toHaveLength(2);
      const throwHistoryId = reported[1]?.context?.historyId;
      expect(throwHistoryId).toBeString();
      const throwRow = unwrap(history.findById(throwHistoryId ?? ""));
      expect(throwRow).toMatchObject({
        id: throwHistoryId,
        kind: "task",
        taskId: task.id,
        status: "failed",
        error: "モデル呼び出しタイムアウト",
        rawOutput: null,
        model: "claude-haiku-4-5",
        promptVersion: "task-v-test",
      });

      // 3. 既定の onError は task= と history= を付けて console.warn する
      const defaultLogService = createRecommendationService({
        tasks,
        repository,
        generate: async () => "壊れた出力",
      });
      unwrap(tasks.updateProgress(task.id, { progressNote: "三次面接メモ" }));
      unwrap(defaultLogService.get(task.id));
      await defaultLogService.settled();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(`task=${task.id}`);
      expect(warnings[0]).toMatch(/history=[0-9a-f-]+/);
      expect(warnings[0]).toContain("推奨アクションの出力を読めませんでした。");

      // 4. 成功した履歴だけを一覧に返し、失敗行は list / findByActionId / recordRun から除外される
      mode = "ok";
      unwrap(tasks.updateProgress(task.id, { progressNote: "最終面接メモ" }));
      unwrap(service.get(task.id));
      await service.settled();

      const listed = unwrap(service.listHistory(task.id));
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({
        status: "succeeded",
        error: null,
        rawOutput: null,
      });

      // 失敗行に仮の actionId が入っていても findByActionId・recordRun の対象にならない
      unwrap(
        history.append({
          kind: "task",
          taskId: task.id,
          chatId: null,
          basis: "failed-with-action",
          actions: [{ id: "failed-action-1", title: "不正", prompt: "不正" }],
          status: "failed",
          error: "保存失敗",
          rawOutput: "raw",
          generatedAt: new Date(),
        }),
      );
      expect(unwrap(history.findByActionId("failed-action-1"))).toBeUndefined();
      expect(unwrap(history.recordRun("failed-action-1", null))).toBe(false);
    } finally {
      console.warn = originalWarn;
    }
  });
});

test("タスク全体の最新回答を優先し、別スレッドの古い回答は結論と省略の印を残す", () => {
  const { db, task, chats, say } = setup();
  const first = unwrap(
    chats.createChat({ cwd: "/w", taskId: task.id, title: "最初" }),
  );
  const second = unwrap(
    chats.createChat({ cwd: "/w", taskId: task.id, title: "次" }),
  );
  const answer = `${"完了".repeat(850)}結論`;
  say(first.id, "assistant", `${"古".repeat(1100)}前の結論`);
  say(second.id, "user", "確認");
  say(second.id, "assistant", answer);
  const all = unwrap(
    createRecommendationRepository(db).exchangesOf(task.id),
  ).exchanges;
  expect(
    all.find((item) => item.thread === "次" && item.role === "assistant")?.text,
  ).toBe(answer);
  const old = all.find((item) => item.thread === "最初")?.text ?? "";
  expect(old.length).toBeLessThanOrEqual(800);
  expect(old).toContain("（monet が省略: 残り ");
  expect(old.endsWith("前の結論")).toBe(true);
  expect(RECOMMENDATION_SYSTEM_PROMPT).toContain(
    "省略を理由に続きを出す作業を提案しない",
  );
});

test("スレッドの最後の回答にある確認事項の引用だけを残す（#838）", () => {
  const clarification =
    "この2ファイルの変更で、ブランチを切ってPRを作りますか？";
  const action = {
    title: "ブランチを切ってPRを作る",
    prompt: "PRを作ってください",
    clarification,
  };
  const output = JSON.stringify({ actions: [action] });
  expect(
    parseRecommendations(output, {
      latestAnswer: `変更しました。${clarification}`,
    }),
  ).toEqual([action]);
  expect(
    parseRecommendations(output, {
      latestAnswer: "テストを実行しますか？",
    })?.[0]?.clarification,
  ).toBeUndefined();
  expect(parseRecommendations(output)?.[0]?.clarification).toBeUndefined();
});

test("通常の依頼は短くても、長い成果物指定があっても末尾の承認条件まで保持する", () => {
  for (const prompt of [
    "先ほどの案で実装し、関連テストを実行して。",
    "Issue #123 の不具合を再現し、原因と修正方針を整理して。",
    "監査スキルに沿って3案を表で比較して。変更はまだ行わない。",
    `次の全項目を出力して。\n${Array.from({ length: 400 }, (_, i) => `- 項目${i}`).join("\n")}\n公開には承認が必要。`,
  ]) {
    const action = { title: "作業する", prompt, reason: "次の作業" };
    expect(parseRecommendations(JSON.stringify({ actions: [action] }))).toEqual(
      [action],
    );
  }
});
