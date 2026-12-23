import type { QuoteData } from "../../chat/quote.ts";
import {
  addQuotePair,
  parseQuotePairs,
  type QuoteQuestionPair,
} from "../../chat/quote-batch.ts";

/**
 * 入力欄の下書き（#490）。会話・タスク概要の「新しいスレッド」ごとに、書きかけの本文とカーソルの位置を
 * ブラウザ（localStorage）に残し、画面を移って戻ったときや再読み込みのあとに元どおりに出す。
 * 画像・HEAD と通常の引用は残さない。サイドチャットの引用ペアは独立した下書きとして残す（#1066）。
 */

export type ComposerDraft = { text: string; cursor: number };

/** localStorage のキーの接頭辞。 */
export const DRAFT_STORAGE_PREFIX = "monet.draft.";

/** 会話の入力欄（メインのチャット・サイドチャット）の下書きのキー。 */
export const chatDraftKey = (chatId: string) => `chat:${chatId}`;
/** サイドチャットの引用と質問のペアだけを保持する下書きのキー。 */
export const quoteBatchDraftKey = (chatId: string) => `quote-batch:${chatId}`;

/** タスク概要の「新しいスレッド」の入力欄の下書きのキー。 */
export const taskDraftKey = (taskId: string) => `task:${taskId}`;
/** Wiki のノートについての会話を、まだ作っていないときの下書きのキー。 */
export const wikiDraftKey = (
  taskId: string,
  pageId: string,
  environmentWiki?: boolean,
) =>
  `wiki:${taskId}:${environmentWiki === true ? "environment" : "task"}:${pageId}`;
/** 未作成の会話は実在する会話の下書きの掃除から除外する。 */
export const wikiQuoteDraftTarget = (
  taskId: string,
  pageId: string,
  environmentWiki?: boolean,
) => `draft:${wikiDraftKey(taskId, pageId, environmentWiki)}`;
export const branchQuoteDraftTarget = (parentId: string, messageId: string) =>
  `draft:branch:${parentId}:${messageId}`;
/** 引用して分岐する会話を、まだ作っていないときの下書きのキー。 */
export const quoteDraftKey = (messageId: string, quoteText: string) =>
  `quote:${messageId}:${hashOf(quoteText)}`;

const hashOf = (text: string): string => {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
};

type DraftStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;

/** ブラウザの保存領域。使えない（プライベートモードの制限など）なら undefined。 */
const browserStorage = (): DraftStorage | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

/** 保存した下書きを読む。無い・壊れているなら undefined。カーソルは本文の範囲に収める。 */
export const loadDraft = (
  key: string,
  storage: DraftStorage | undefined = browserStorage(),
): ComposerDraft | undefined => {
  let raw: string | null | undefined;
  try {
    raw = storage?.getItem(DRAFT_STORAGE_PREFIX + key);
  } catch {
    return undefined;
  }
  if (raw == null) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { text, cursor } = parsed as Record<string, unknown>;
  if (typeof text !== "string" || text.trim() === "") return undefined;
  const position =
    typeof cursor === "number" && Number.isFinite(cursor)
      ? Math.min(Math.max(0, Math.trunc(cursor)), text.length)
      : text.length;
  return { text, cursor: position };
};

/** 下書きを保存する。本文が空（空白だけ）なら消す。保存できなければ何もしない。 */
export const saveDraft = (
  key: string,
  draft: ComposerDraft,
  storage: DraftStorage | undefined = browserStorage(),
) => {
  if (draft.text.trim() === "") {
    clearDraft(key, storage);
    return;
  }
  try {
    storage?.setItem(
      DRAFT_STORAGE_PREFIX + key,
      JSON.stringify({ text: draft.text, cursor: draft.cursor }),
    );
  } catch {
    // 保存領域が一杯などで残せなくても、入力は続けられる
  }
};

/** 下書きを消す（送信したとき・会話を削除したとき）。 */
export const clearDraft = (
  key: string,
  storage: DraftStorage | undefined = browserStorage(),
) => {
  try {
    storage?.removeItem(DRAFT_STORAGE_PREFIX + key);
  } catch {
    // 消せなくても続ける
  }
};

/** サイドチャットの引用ペアは通常の本文と独立して保持する（#1066）。 */
const inMemoryQuotePairs = new Map<string, QuoteQuestionPair[]>();
export const QUOTE_PAIR_ADDED = "monet:quote-pair-added";
export const QUOTE_PAIRS_CHANGED = "monet:quote-pairs-changed";
export const loadQuotePairs = (chatId: string) =>
  inMemoryQuotePairs.get(chatId) ??
  parseQuotePairs(loadDraft(quoteBatchDraftKey(chatId))?.text ?? "");

export const saveQuotePairs = (
  chatId: string,
  pairs: readonly QuoteQuestionPair[],
) => {
  const key = quoteBatchDraftKey(chatId);
  const stored = JSON.stringify(pairs);
  if (pairs.length === 0) clearDraft(key);
  else saveDraft(key, { text: stored, cursor: 0 });
  // 保存領域を利用できない場合も、同じ画面内の移動では内容を失わない。
  const persisted = loadDraft(key)?.text;
  if (pairs.length === 0 ? persisted === undefined : persisted === stored)
    inMemoryQuotePairs.delete(chatId);
  else inMemoryQuotePairs.set(chatId, [...pairs]);
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent(QUOTE_PAIRS_CHANGED, { detail: chatId }),
    );
};

/** 別のカラムから同じ送信先へ引用を追加する。読み込み前も保存しておく。 */
export const appendQuotePairDraft = (
  target: string,
  quote: QuoteData,
  reopen = false,
) => {
  const pairs = loadQuotePairs(target);
  // 同じ範囲を選んで閉じた下書きを開き直す場合は、前の質問を重複登録しない。
  const existing = reopen
    ? pairs.find((pair) => JSON.stringify(pair.quote) === JSON.stringify(quote))
    : undefined;
  const id = existing?.id ?? crypto.randomUUID();
  if (existing === undefined)
    saveQuotePairs(target, addQuotePair(pairs, id, quote));
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent(QUOTE_PAIR_ADDED, { detail: { target, id } }),
    );
  return id;
};

/** 下書きがあるか。 */
export const hasDraft = (
  key: string,
  storage: DraftStorage | undefined = browserStorage(),
) => loadDraft(key, storage) !== undefined;

/** 下書きのある会話の id。 */
export const chatDraftIds = (
  storage: DraftStorage | undefined = browserStorage(),
): string[] => {
  if (storage === undefined) return [];
  const prefixes = [chatDraftKey(""), quoteBatchDraftKey("")].map(
    (key) => DRAFT_STORAGE_PREFIX + key,
  );
  const ids = new Set<string>();
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      const prefix = prefixes.find((prefix) => key?.startsWith(prefix));
      if (prefix !== undefined && key !== null) {
        const id = key.slice(prefix.length);
        if (!id.startsWith("draft:")) ids.add(id);
      }
    }
  } catch {
    return [];
  }
  return [...ids];
};

/**
 * もう無い会話の下書きを消す（会話・スレッド・タスクを削除したとき。ほかのタブで削除したときも含む）。
 * existingChatIds は、いまある会話の id すべて。candidates を渡すと、そのうちの会話だけを消す
 * （一覧を取りに行く前からあった下書きに限り、取りに行く間に作った会話の下書きを消さないため）。
 */
export const pruneChatDrafts = (
  existingChatIds: Iterable<string>,
  candidates: readonly string[] | undefined = undefined,
  storage: DraftStorage | undefined = browserStorage(),
) => {
  const existing = new Set(existingChatIds);
  for (const id of candidates ?? chatDraftIds(storage)) {
    if (!existing.has(id)) {
      clearDraft(chatDraftKey(id), storage);
      clearDraft(quoteBatchDraftKey(id), storage);
      inMemoryQuotePairs.delete(id);
    }
  }
};
