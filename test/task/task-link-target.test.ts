import { beforeEach, describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { cosChatId } from "../../src/chat/cos.ts";
import { chats as chatTable, cosDelegations } from "../../src/db/schema.ts";
import {
  createCosDelegations,
  type Proposal,
} from "../../src/task/cos-delegations.ts";
import { taskMentionAt } from "../../src/task/task-links.ts";
import { createTestContext } from "../helpers/context.ts";

function unwrap<T>(result: Result.Result<T, unknown>): T {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}

const setup = () => {
  const { db, chats, tasks, environments } = createTestContext();
  const environment = (name: string) => {
    const { id } = unwrap(
      environments.createEnvironment({ name, directories: ["/tmp"] }),
    );
    const cos = unwrap(
      chats.openCos({ id: cosChatId(id), environmentId: id, cwd: "/tmp" }),
    );
    return { id, cos: cos.id };
  };
  const env = environment("仕事");
  const taskId = unwrap(
    tasks.createTask({ name: "monet の改善", environmentId: env.id }),
  ).id;
  const service = createCosDelegations(db, tasks, () => ({
    error: "使わない",
  }));
  const say = (
    chatId: string,
    role: "user" | "assistant",
    text: string,
    extra: object[] = [],
  ) => {
    const id = crypto.randomUUID();
    unwrap(
      chats.saveMessage(chatId, {
        id,
        role,
        parts: [...extra, { type: "text", text }] as never,
      }),
    );
    return id;
  };
  let clock = Date.now() - 1_000_000;
  const tick = () => {
    clock += 1000;
    return clock;
  };
  /** 会話を作る。createdAt は呼んだ順、updatedAt は touch した順になる。 */
  const worker = (title = "", task = taskId) => {
    const { id } = unwrap(chats.createChat({ taskId: task, cwd: "/tmp" }));
    const at = new Date(tick());
    db.update(chatTable)
      .set({ title, createdAt: at, updatedAt: at })
      .where(eq(chatTable.id, id))
      .run();
    return id;
  };
  const touch = (id: string) =>
    db
      .update(chatTable)
      .set({ updatedAt: new Date(Date.now() + 1_000_000) })
      .where(eq(chatTable.id, id))
      .run();
  const delegate = (
    chatId: string | null,
    title: string,
    { questionId = "q", at = tick(), prompt = title, to = "" } = {},
  ) => {
    const id = crypto.randomUUID();
    db.insert(cosDelegations)
      .values({
        id,
        sourceId: env.cos,
        questionId,
        environmentId: env.id,
        proposal: {
          title,
          prompt,
          background: "",
          sources: "",
          completion: "",
          exclusions: "",
          task_id: taskId,
          ...(to ? { chat_id: to } : {}),
        } satisfies Proposal,
        taskId,
        chatId,
        createdAt: at,
      })
      .run();
    return id;
  };
  /** 回答の index 番目のリンクで開く会話。T はタスクへのリンクに置き換える。 */
  const open = (
    answer: string,
    index = 0,
    { messageId, cos = env.cos }: { messageId?: string; cos?: string } = {},
  ) => {
    const mention = taskMentionAt(link(answer), index);
    if (mention === undefined) throw Error("リンクがありません");
    return service.linkTarget(cos, { ...mention, messageId });
  };
  const link = (answer: string) =>
    answer.replaceAll("<T>", `[monet の改善](task:${taskId})`);
  return {
    db,
    chats,
    tasks,
    env,
    environment,
    taskId,
    say,
    worker,
    touch,
    delegate,
    open,
    link,
  };
};

let s: ReturnType<typeof setup>;
beforeEach(() => {
  s = setup();
});

describe("開ける会話の数", () => {
  test("1 つなら、話題が合わなくてもその会話を開く", () => {
    const only = s.worker("検索");
    expect(s.open("<T>の公開が終わりました")).toBe(only);
  });
  test("無ければ null。会話も作らない", () => {
    const before = s.db.select().from(chatTable).all().length;
    expect(s.open("<T>はこれからです")).toBeNull();
    expect(s.db.select().from(chatTable).all()).toHaveLength(before);
  });
  test("アーカイブした会話は選ばない", () => {
    const gone = s.worker("公開");
    const left = s.worker("検索");
    s.db
      .update(chatTable)
      .set({ archivedAt: new Date() })
      .where(eq(chatTable.id, gone))
      .run();
    expect(s.open(`[公開](task:${s.taskId}?chat=${gone})`)).toBe(left);
  });
});

describe("所属の確認", () => {
  test("別の環境のタスク・会話は、ID を指定しても開かない", () => {
    const other = s.environment("個人");
    const chat = s.worker("公開");
    s.worker("検証");
    expect(
      s.open(`[x](task:${s.taskId}?chat=${chat})`, 0, { cos: other.cos }),
    ).toBeNull();
    // CoS ではない会話からも使えない
    expect(s.open("<T>", 0, { cos: chat })).toBeNull();
  });
  test("リンクのタスクに属さない会話の ID は使わない", () => {
    const task = unwrap(
      s.tasks.createTask({ name: "別件", environmentId: s.env.id }),
    ).id;
    const outside = s.worker("公開", task);
    const own = s.worker("公開の準備");
    s.worker("検証");
    expect(s.open(`公開の準備は[x](task:${s.taskId}?chat=${outside})`)).toBe(
      own,
    );
  });
});

describe("複数の会話からの選択", () => {
  test("リンクに書かれた会話を、最新の会話や周りの言葉より優先する", () => {
    const old = s.worker("公開");
    const recent = s.worker("検証");
    s.touch(recent);
    expect(s.open(`検証は[x](task:${s.taskId}?chat=${old})`)).toBe(old);
  });

  test("アクション名で、最新ではない会話を選ぶ", () => {
    const old = s.worker("新しいスレッド");
    const recent = s.worker("新しいスレッド");
    s.delegate(old, "アイコンを差し替える");
    s.delegate(recent, "通知の音を直す");
    s.touch(recent);
    expect(s.open("「アイコンを差し替える」（<T>）は完了しています。")).toBe(
      old,
    );
  });

  test("同じ回答の中のリンクごとに、別の会話を選ぶ", () => {
    const icon = s.worker("アイコンの差し替え");
    const sound = s.worker("通知の音の修正");
    for (const text of [
      "アイコンは<T>で完了、通知は<T>で進行中です。",
      "進行中は<T>のアイコンと<T>の通知です。",
      "- <T>: アイコンを差し替えた\n- <T>: 通知を直している",
      "## アイコン\n<T>\n\n## 通知\n<T>",
      "- アイコン\n  - <T>\n- 通知\n  - <T>",
      "| アイコン | <T> |\n| --- | --- |\n| 通知 | <T> |",
    ])
      expect([s.open(text, 0), s.open(text, 1)]).toEqual([icon, sound]);
  });

  test("ほかの名前の一部でしかない名前より、長く一致する名前を選ぶ", () => {
    s.worker("公開");
    const check = s.worker("公開の検証");
    expect(s.open("公開の検証は<T>で終わりました")).toBe(check);
  });

  test("名前に無くても、依頼や回答の内容から選ぶ", () => {
    const old = s.worker("改善 1");
    const recent = s.worker("改善 2");
    s.say(old, "user", "起動が遅い");
    s.say(old, "assistant", "SQLite の索引を足して起動時間を短縮しました。");
    s.say(recent, "user", "色を変える");
    s.say(recent, "assistant", "配色を青に変えました。");
    s.touch(recent);
    expect(s.open("<T>では SQLite の索引で起動時間を短縮しました。")).toBe(old);
  });

  test("きっかけになった出来事の会話を選ぶ", () => {
    const old = s.worker("改善 1");
    const recent = s.worker("改善 2");
    s.touch(recent);
    s.say(s.env.cos, "user", "担当の回答が終わりました", [
      {
        type: "data-sender",
        data: { by: "event", targets: [{ taskId: s.taskId, chatId: old }] },
      },
    ]);
    const messageId = s.say(s.env.cos, "assistant", "終わりました");
    expect(s.open("<T>の回答が終わりました。", 0, { messageId })).toBe(old);
  });

  test("その回答で送信・依頼した会話を選ぶ", () => {
    const old = s.worker("改善 1");
    const recent = s.worker("改善 2");
    s.touch(recent);
    s.say(s.env.cos, "user", "続けて");
    const sent = s.say(s.env.cos, "assistant", "送りました", [
      {
        type: "dynamic-tool",
        toolName: "mcp__task__send_to_thread",
        toolCallId: "1",
        state: "output-available",
        input: { chat_id: old, prompt: "続けて" },
        output: "",
      },
    ]);
    expect(s.open("<T>へ送りました。", 0, { messageId: sent })).toBe(old);

    const questionId = s.say(s.env.cos, "user", "お願い");
    s.delegate(old, "別名", { questionId });
    s.delegate(recent, "ほか", { at: 1 });
    const messageId = s.say(s.env.cos, "assistant", "登録しました");
    expect(s.open("<T>に登録しました。", 0, { messageId })).toBe(old);
  });

  test("回答に話題が無ければ、利用者の質問から選ぶ", () => {
    const icon = s.worker("アイコンの差し替え");
    s.touch(s.worker("通知の音の修正"));
    s.say(s.env.cos, "user", "アイコンの件はどうなった？");
    const messageId = s.say(s.env.cos, "assistant", "進行中です");
    expect(s.open("<T>は進行中です。", 0, { messageId })).toBe(icon);
  });
});

describe("会話が決まらず、タスクの画面を開くとき", () => {
  /** 依頼した会話と、依頼していない会話。どちらも最初の会話・最後の依頼ではあり得る。 */
  const two = () => {
    const icon = s.worker("アイコンの差し替え");
    const sound = s.worker("通知音の修正");
    s.delegate(sound, "通知音の修正");
    return { icon, sound };
  };
  const chat = (id: string) => `[会話](task:${s.taskId}?chat=${id})`;

  test("手掛かりが無ければ、最後に依頼した会話も最初の会話も開かない", () => {
    two();
    expect(s.open("<T>は進行中です。")).toBeNull();
  });

  test("タスク全体を指すリンクは、同じ回答や質問に個別の作業が出てきても開かない", () => {
    const { icon, sound } = two();
    s.say(s.env.cos, "user", "アイコンの件だけ教えて");
    const messageId = s.say(s.env.cos, "assistant", "完了しました");
    const open = (text: string, index: number) =>
      s.open(text, index, { messageId });
    for (const text of [
      `「アイコンと通知音」の件は、<T>の下の2つのスレッドで進んでいます。\n- ${chat(icon)}\n- ${chat(sound)}`,
      `<T>の状況です。\n\n| アイコン | ${chat(icon)} |\n| 通知音 | ${chat(sound)} |`,
      "- **タスクの状態**: <T>は未着手です。このアイコンの作業だけで完了とは言えません。",
      "タスク全体（<T>）は未着手のままです。",
    ])
      expect(open(text, 0)).toBeNull();
    // 同じ回答で会話の ID を書き漏らしても、すぐ近くに作業の名前があれば開く
    expect(open(`通知音は${chat(sound)}。アイコンは<T>で完了。`, 1)).toBe(icon);
  });

  test("状況を読んだだけの会話は、話題とみなさない", () => {
    const { icon } = two();
    s.say(s.env.cos, "user", "どう？");
    const messageId = s.say(s.env.cos, "assistant", "進行中です", [
      {
        type: "dynamic-tool",
        toolName: "mcp__task__cos_tasks",
        toolCallId: "1",
        state: "output-available",
        input: { chat_id: icon },
        output: "",
      },
    ]);
    expect(s.open("<T>は進行中です。", 0, { messageId })).toBeNull();
  });

  test("会話の無い提案は、文に名前があっても、その回答で登録しただけでも開かない", () => {
    const { icon } = two();
    const questionId = s.say(s.env.cos, "user", "アイコンの横の文字を大きく");
    const id = s.delegate(null, "設定画面の文字を大きくする", { questionId });
    const messageId = s.say(s.env.cos, "assistant", "登録しました");
    for (const text of [
      "「設定画面の文字を大きくする」を<T>に提案しました。",
      "- **タスク**: <T>\n- **対象外**: アイコンと通知音",
      `提案（${id}）は<T>にあります。`,
    ])
      expect(s.open(text, 0, { messageId })).toBeNull();
    expect(s.open("アイコンは<T>で完了しました。", 0, { messageId })).toBe(
      icon,
    );
    // 開始して会話ができれば、同じリンクからその会話を開く
    const made = s.worker("新しいスレッド");
    s.db
      .update(cosDelegations)
      .set({ chatId: made })
      .where(eq(cosDelegations.id, id))
      .run();
    expect(s.open("- **タスク**: <T>\n- 開始待ち", 0, { messageId })).toBe(
      made,
    );
  });

  test("既存の会話に頼む提案は、始める前でもその会話を開く", () => {
    const { icon } = two();
    s.delegate(null, "配色の見直し", { to: icon });
    expect(s.open("「配色の見直し」を<T>に提案しました。")).toBe(icon);
  });

  test("会話が 1 つだけのタスクでも、新しい提案ならその会話を開かない", () => {
    const only = s.worker("アイコンの差し替え");
    const questionId = s.say(s.env.cos, "user", "お願い");
    s.delegate(null, "文字を大きくする", { questionId });
    const messageId = s.say(s.env.cos, "assistant", "登録しました");
    expect(s.open("<T>に登録しました。", 0, { messageId })).toBeNull();
    // 提案と関係のない次の回答では、1 つだけの会話を開く
    s.say(s.env.cos, "user", "全体は？");
    expect(s.open("タスク全体（<T>）は未着手です。")).toBe(only);
  });

  test("同じスレッドで分岐した会話しか残らなければ、元の会話を開く", () => {
    const { icon } = two();
    const branch = s.worker("アイコンの差し替え");
    s.db
      .update(chatTable)
      .set({ parentId: icon, groupId: icon })
      .where(eq(chatTable.id, branch))
      .run();
    expect(s.open("アイコンの差し替えは<T>で完了しました。")).toBe(icon);
    // 別のスレッドに同じ名前の会話があれば、決めない
    s.worker("アイコンの差し替え");
    expect(s.open("アイコンの差し替えは<T>で完了しました。")).toBeNull();
  });
});
