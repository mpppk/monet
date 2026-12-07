import { afterEach, describe, expect, test } from "bun:test";
import { showAnswerNotification } from "../../src/web/lib/answer-notices.ts";
import {
  NOTIFICATION_ICON,
  notifyAwaitingApproval,
} from "../../src/web/lib/notify.ts";

type NotificationCall = {
  title: string;
  options: NotificationOptions | undefined;
};

const originalNotification = globalThis.Notification;

afterEach(() => {
  if (originalNotification === undefined) {
    Reflect.deleteProperty(globalThis, "Notification");
  } else {
    globalThis.Notification = originalNotification;
  }
});

const stubNotification = (permission: NotificationPermission) => {
  const calls: NotificationCall[] = [];
  class FakeNotification {
    static permission = permission;
    onclick: ((event: Event) => void) | null = null;
    closed = false;
    constructor(title: string, options?: NotificationOptions) {
      calls.push({ title, options });
    }
    close() {
      this.closed = true;
    }
  }
  globalThis.Notification = FakeNotification as unknown as typeof Notification;
  return calls;
};

describe("ブラウザ通知のアイコン", () => {
  test("回答完了の通知に monet のアイコンを指定する", () => {
    const calls = stubNotification("granted");
    showAnswerNotification(
      {
        chatId: "chat-1",
        title: "Monet · 回答が完了しました",
        body: "テストのスレッド",
      },
      () => {},
    );
    expect(calls).toEqual([
      {
        title: "Monet · 回答が完了しました",
        options: {
          body: "テストのスレッド",
          icon: NOTIFICATION_ICON,
          tag: "monet-answer-chat-1",
        },
      },
    ]);
  });

  test("承認待ちの通知にも monet のアイコンを指定する", () => {
    const calls = stubNotification("granted");
    notifyAwaitingApproval("テストのスレッド");
    expect(calls).toEqual([
      {
        title: "monet: ツールの承認待ち",
        options: {
          body: "「テストのスレッド」で Claude がツールの実行を待っています。",
          icon: NOTIFICATION_ICON,
          tag: "monet-approval",
        },
      },
    ]);
  });
});
