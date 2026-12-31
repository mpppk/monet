import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ChatUIMessage } from "../../chat/chat-service.ts";
import type {
  HistoryPageRequest,
  OlderHistory,
} from "../../chat/history-page.ts";
import type { HistoryPageDto } from "../../router.ts";
import type { ApiClient } from "./orpc.ts";
import { capture, messageElement, topIn } from "./use-scroll-position.ts";

/** 足したあと、遅れて表示された図などに合わせて、読んでいる位置を保つ時間。 */
const SETTLE_MS = 10_000;
/**
 * 足した直後に、先頭に近いかの判定を待つ時間。WebKit は慣性スクロール中、合わせた位置を
 * 1〜2 フレームだけ古い値（先頭の近く）に戻すので、そこで続けて足すと読んでいる位置が飛ぶ。
 */
const REST_MS = 100;
/** 同じく、待つフレームの数。遅い環境では 1 フレームが長く、時間だけでは足りない。 */
const REST_FRAMES = 5;

type SetMessages = (
  update: (current: ChatUIMessage[]) => ChatUIMessage[],
) => void;

/**
 * 一部だけ読み込んだ会話（CoS のスレッド）で、上へスクロールしたら前の履歴を足す。
 *
 * サーバが履歴を分けない会話では、前の履歴が無いものとして何もしない。
 * 範囲は、画面にある最初の発言の id で表す。足す・読み直すあいだに最初の発言が変わったら、
 * 届いた分を捨てるので、重複も欠落もしない。
 */
export const useOlderMessages = ({
  api,
  chatId,
  initialPage,
  messages,
  setMessages,
  hiddenCount,
  viewport,
  content,
  owner,
  held,
  onStale,
  onPrepend,
}: {
  api: ApiClient;
  chatId: string;
  initialPage: HistoryPageDto | undefined;
  messages: ChatUIMessage[];
  setMessages: SetMessages;
  /** 会話の先頭のうち、画面に出さない件数（サイドチャットの、引き継いだ範囲）。ここまでで止める。 */
  hiddenCount: number;
  viewport: RefObject<HTMLElement | null>;
  content: RefObject<HTMLElement | null>;
  owner: Document;
  /** ほかの処理（use-scroll-position.ts）が位置を保っているか。 */
  held: RefObject<boolean>;
  /** 画面の最初の発言が、ほかの画面での編集などで消えていた。会話を読み直す。 */
  onStale: () => void;
  /** 足す直前に呼ぶ。 */
  onPrepend: (added: readonly ChatUIMessage[]) => void;
}) => {
  /** 最初の発言の id ごとの、それより前の履歴。発言と別の state にして、件数がずれるのを防ぐ。 */
  const known = useRef<Map<string, OlderHistory>>(undefined);
  if (known.current === undefined) {
    const first = messages[0]?.id;
    known.current = new Map(
      first === undefined || initialPage === undefined
        ? []
        : [[first, initialPage.older]],
    );
  }
  const ranges = known.current;
  const firstId = messages[0]?.id;
  const older = firstId === undefined ? undefined : ranges.get(firstId);
  const omitted = older?.count ?? 0;
  const hasOlder = omitted > hiddenCount;
  const [status, setStatus] = useState<"idle" | "loading" | "failed">("idle");

  const latest = useRef({ messages, onPrepend, hasOlder, status });
  latest.current = { messages, onPrepend, hasOlder, status };
  const first = useCallback(() => latest.current.messages[0]?.id, []);

  /** 足す前に見えていた発言と、その位置。描画したら同じ位置に戻す。 */
  const keep = useRef<{
    position: ReturnType<typeof capture>;
    height: number;
  }>(undefined);
  const loading = useRef<Promise<string | null | undefined>>(undefined);

  /**
   * 前の履歴を足す。through があれば、その発言までさかのぼって足し、この会話での id を返す。
   * この会話に無ければ null、失敗したら undefined。
   */
  const load = useCallback(
    (through?: string): Promise<string | null | undefined> => {
      const run = async (retries = 3): Promise<string | null | undefined> => {
        // 待つ間に、前の取得で読み込んでいた
        if (
          through !== undefined &&
          latest.current.messages.some(({ id }) => id === through)
        )
          return through;
        const before = first();
        const range = before === undefined ? undefined : ranges.get(before);
        if (before === undefined || range === undefined || range.count === 0)
          return null;
        const result = await api.chats.get({
          id: chatId,
          page: { before, ...(through === undefined ? {} : { through }) },
        });
        const added = result.messages as ChatUIMessage[];
        const start = added[0]?.id;
        // 待つ間に範囲が変わった（直前の取得の描画も含む）。発言の指定が無ければ、次の確認に任せる
        if (first() !== before) {
          if (through === undefined) return undefined;
          if (retries > 0) return run(retries - 1);
          throw new Error("画面の範囲が変わり続けています");
        }
        if (start === undefined || result.page === undefined) {
          onStale();
          throw new Error("画面の範囲が古くなっています");
        }
        // 指定した発言が無ければ、足さずに今の範囲を保つ
        if (through !== undefined && result.page.target === undefined)
          return null;
        ranges.set(start, result.page.older);
        latest.current.onPrepend(added);
        const view = viewport.current;
        keep.current =
          view === null || view.clientHeight === 0
            ? undefined
            : { position: capture(view), height: view.scrollHeight };
        setMessages((current) =>
          current[0]?.id === before ? [...added, ...current] : current,
        );
        return result.page.target;
      };
      // 同時に 1 つだけ取得する。位置の指定は、取得中のものが終わってから行う
      const previous = loading.current;
      if (previous !== undefined && through === undefined) return previous;
      setStatus("loading");
      const next = (previous ?? Promise.resolve())
        .catch(() => {})
        .then(() => run())
        .then(
          (target) => {
            if (loading.current === next) {
              loading.current = undefined;
              setStatus("idle");
            }
            return target;
          },
          () => {
            if (loading.current === next) {
              loading.current = undefined;
              setStatus("failed");
            }
            return undefined;
          },
        );
      loading.current = next;
      return next;
    },
    [api, chatId, ranges, setMessages, viewport, onStale, first],
  );

  /** 先頭に近ければ、前の履歴を足す。画面が埋まっていないときも、埋まるまで足す。 */
  const resting = useRef<{ checkAfter: boolean }>(undefined);
  const check = useCallback(() => {
    if (resting.current !== undefined) {
      resting.current.checkAfter = true;
      return;
    }
    const view = viewport.current;
    if (
      view === null ||
      view.clientHeight === 0 ||
      !latest.current.hasOlder ||
      latest.current.status !== "idle" ||
      loading.current !== undefined ||
      view.scrollTop > view.clientHeight
    )
      return;
    void load();
  }, [load, viewport]);
  /** 足した直後の判定を待たせる。その間に判定が要ったら、終わってから 1 回行う。 */
  const rest = useCallback(
    (win: Window) => {
      const current = { checkAfter: false };
      resting.current = current;
      const started = performance.now();
      let frames = 0;
      const step = () => {
        if (resting.current !== current) return;
        frames += 1;
        if (frames < REST_FRAMES || performance.now() - started < REST_MS) {
          win.requestAnimationFrame(step);
          return;
        }
        resting.current = undefined;
        if (current.checkAfter) check();
      };
      win.requestAnimationFrame(step);
    },
    [check],
  );
  // 別ウィンドウへ移ると元のウィンドウのフレームは来なくなるので、待つのをやめる
  // biome-ignore lint/correctness/useExhaustiveDependencies: 表示するウィンドウが変わったときにだけやめる
  useEffect(
    () => () => {
      resting.current = undefined;
    },
    [owner],
  );

  /** 位置を保つ処理をやめる。 */
  const release = useRef<() => void>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 前の履歴を足した描画の直後にだけ合わせる
  useLayoutEffect(() => {
    const view = viewport.current;
    const contentEl = content.current;
    const win = owner.defaultView;
    const kept = keep.current;
    keep.current = undefined;
    if (
      kept === undefined ||
      view === null ||
      contentEl === null ||
      win === null
    )
      return;
    rest(win);
    release.current?.();
    let anchor = kept.position.anchor;
    const place = (): boolean => {
      const element =
        anchor === undefined
          ? undefined
          : messageElement(view, anchor.messageId);
      if (anchor === undefined || element === undefined) return false;
      const moved = topIn(view, element) - anchor.offset;
      if (Math.abs(moved) >= 1) view.scrollTop += moved;
      return true;
    };
    // ブラウザの位置合わせ（WebKit には無い）と二重に動かさない
    view.style.overflowAnchor = "none";
    if (!place())
      view.scrollTop = kept.position.top + view.scrollHeight - kept.height;
    let top = view.scrollTop;
    const track = () => {
      anchor = capture(view).anchor;
      top = view.scrollTop;
    };
    const observer = new (win as Window & typeof globalThis).ResizeObserver(
      () => {
        if (view.clientHeight === 0) return release.current?.();
        // 開いた直後は、一番下や戻した位置を保つほうに任せる。引用元への移動などで動いた直後は、
        // scroll イベントがまだ届いていないので、動いた先を新しい基準にする
        if (held.current || Math.abs(view.scrollTop - top) >= 1 || !place())
          track();
        top = view.scrollTop;
      },
    );
    view.addEventListener("scroll", track, { passive: true });
    observer.observe(contentEl);
    const timer = setTimeout(() => release.current?.(), SETTLE_MS);
    release.current = () => {
      clearTimeout(timer);
      observer.disconnect();
      view.removeEventListener("scroll", track);
      view.style.overflowAnchor = "";
      release.current = undefined;
    };
  }, [firstId]);
  useEffect(() => () => release.current?.(), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 範囲が変わったら、失敗したあとでも取得し直せる
  useEffect(() => {
    setStatus((current) => (current === "failed" ? "idle" : current));
  }, [firstId]);
  // 判定は、開いた位置を合わせる処理（use-scroll-position.ts）のあと、レイアウトが決まってから行う。
  // observe し直すと必ず 1 回呼ばれるので、足したあとも先頭に近ければ続けて足す
  // biome-ignore lint/correctness/useExhaustiveDependencies: 範囲と状態が変わったら判定し直す
  useEffect(() => {
    const view = viewport.current;
    const contentEl = content.current;
    const win = owner.defaultView;
    if (!hasOlder || view === null || contentEl === null || win === null)
      return;
    const observer = new (win as Window & typeof globalThis).ResizeObserver(
      check,
    );
    observer.observe(view);
    observer.observe(contentEl);
    view.addEventListener("scroll", check, { passive: true });
    return () => {
      observer.disconnect();
      view.removeEventListener("scroll", check);
    };
  }, [check, hasOlder, viewport, content, owner, firstId, status]);

  /** 画面にある範囲を、保存された会話から読み直す。apply を呼ぶまで画面は変えない。 */
  const refetch = useCallback(async () => {
    const from = first();
    const page: HistoryPageRequest = from === undefined ? {} : { from };
    const result = await api.chats.get({ id: chatId, page });
    const saved = result.messages as ChatUIMessage[];
    return {
      chat: result.chat,
      messages: saved,
      apply: () => {
        const start = saved[0]?.id;
        if (start !== undefined && result.page !== undefined)
          ranges.set(start, result.page.older);
        setMessages((current) => {
          // 待つ間に足した前の履歴は残す。範囲の先頭が消えていたら、届いた最新の一部に置き換える
          const added =
            start === from ? current.findIndex(({ id }) => id === from) : -1;
          return added > 0 ? [...current.slice(0, added), ...saved] : saved;
        });
      },
    };
  }, [api, chatId, ranges, setMessages, first]);

  /** 1 件を画面から消す。先頭なら、範囲の情報を次の発言に移す。 */
  const remove = useCallback(
    (messageId: string) => {
      const [head, next] = latest.current.messages;
      const range = ranges.get(messageId);
      if (head?.id === messageId && next !== undefined && range !== undefined)
        ranges.set(next.id, range);
      setMessages((current) => current.filter(({ id }) => id !== messageId));
    },
    [ranges, setMessages],
  );

  return {
    /** 画面にある範囲より前の件数。 */
    omitted,
    olderUsage: older?.usage,
    hasOlder,
    status,
    /** 指定した発言が画面に無ければ、そこまでさかのぼって足す。この会話に無ければ null、失敗したら undefined。 */
    loadThrough: useCallback(
      async (messageId: string) =>
        latest.current.messages.some(({ id }) => id === messageId)
          ? messageId
          : load(messageId),
      [load],
    ),
    retry: useCallback(() => void load(), [load]),
    refetch,
    remove,
  };
};
