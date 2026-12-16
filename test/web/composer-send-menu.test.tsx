import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { Composer } from "../../src/web/components/composer.tsx";

describe("Composer の送信メニュー（#854）", () => {
  test("回答生成中に予約できる場合は独立した「送信を予約」ボタンを出さず、「停止」と「送信のメニュー」にする", () => {
    const html = renderToString(
      <Composer
        busy
        queueing
        onSubmit={() => {}}
        onQueue={() => {}}
        onSendNow={() => {}}
        onStop={() => {}}
        branchSend={{ onSubmit: () => undefined }}
      />,
    );
    expect(html).not.toContain('aria-label="送信を予約"');
    expect(html).toContain('aria-label="停止"');
    expect(html).toContain('aria-label="送信のメニュー"');
  });

  test("回答生成中に予約だけが利用できる場合も、独立ボタンを出さずに送信のメニューを表示する", () => {
    const html = renderToString(
      <Composer
        busy
        queueing
        onSubmit={() => {}}
        onQueue={() => {}}
        onStop={() => {}}
      />,
    );
    expect(html).not.toContain('aria-label="送信を予約"');
    expect(html).toContain('aria-label="停止"');
    expect(html).toContain('aria-label="送信のメニュー"');
  });

  test("生成中でなく送信待ちの予約が残っている場合は、従来どおり独立した「送信を予約」ボタンを表示する", () => {
    const html = renderToString(
      <Composer
        busy={false}
        queueing
        onSubmit={() => {}}
        onQueue={() => {}}
        onSendNow={() => {}}
        onStop={() => {}}
      />,
    );
    expect(html).toContain('aria-label="送信を予約"');
    expect(html).toContain('aria-label="送信のメニュー"');
    expect(html).not.toContain('aria-label="停止"');
  });
});
