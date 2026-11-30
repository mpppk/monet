/**
 * 入力の自動保存（#301）。入力が少し止まったら、変えた項目だけを保存する。
 *
 * - 保存は 1 つずつ順に行う。保存中に入力が続いたら、終わったあとに最新の入力をもう一度保存する
 * - flush で、待っている変更をすぐ保存する（入力欄から離れた・画面を移る・実行する前など）。
 *   extra を渡すと、変更が無くてもその内容（状態の変更など）を一緒に保存する
 * - 保存に失敗しても入力は残し、次の入力か flush（再試行）でもう一度保存する
 */

export type AutosaveState = "idle" | "pending" | "saving" | "saved" | "error";

export type Autosaver<F extends Record<string, string>, E> = {
  /** 入力を受け取る。変更があれば、入力が止まってから保存する。 */
  set: (key: keyof F, value: string) => void;
  /** 待っている変更（と extra）をすぐ保存する。保存できた（保存するものが無かった）なら true。 */
  flush: (extra?: E) => Promise<boolean>;
  /**
   * 保存先の値が外から変わったときに受け取る。その項目を編集していなければ入力も合わせ、
   * 合わせた項目を返す（編集中の項目は、入力を優先して保存する）。
   */
  sync: (values: F) => (keyof F)[];
  /** まだ保存していない変更があるか。 */
  hasChanges: () => boolean;
  /** 待っている保存の予約をやめる（保存していない変更は flush で保存する）。 */
  cancel: () => void;
};

export const createAutosaver = <F extends Record<string, string>, E>(options: {
  initial: F;
  /** 変えた項目（と extra）を保存し、保存後の値を返す。失敗したら reject する。 */
  save: (changes: Partial<F>, extra: E | undefined) => Promise<F>;
  onState: (state: AutosaveState) => void;
  /** 入力が止まってから保存するまでの時間（ミリ秒）。 */
  delay?: number;
  /** 比べる前に値をそろえる（保存先が前後の空白を取り除く項目など）。 */
  normalize?: (key: keyof F, value: string) => string;
}): Autosaver<F, E> => {
  const { save, onState, delay = 800 } = options;
  const normalize = options.normalize ?? ((_key, value) => value);
  const keys = Object.keys(options.initial) as (keyof F)[];
  let saved = { ...options.initial };
  const latest = { ...options.initial };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<boolean> = Promise.resolve(true);
  let saving = 0;

  const changed = (key: keyof F) =>
    normalize(key, latest[key] as string) !==
    normalize(key, saved[key] as string);
  const changes = (): Partial<F> => {
    const result: Partial<F> = {};
    for (const key of keys) if (changed(key)) result[key] = latest[key];
    return result;
  };
  const hasChanges = () => keys.some(changed);

  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = () => {
    cancel();
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, delay);
  };

  const run = async (extra: E | undefined): Promise<boolean> => {
    const fields = changes();
    if (Object.keys(fields).length === 0 && extra === undefined) return true;
    saving++;
    onState("saving");
    try {
      const result = await save(fields, extra);
      for (const key of Object.keys(fields) as (keyof F)[]) {
        saved[key] = result[key];
      }
    } catch {
      onState("error");
      return false;
    } finally {
      saving--;
    }
    if (hasChanges()) {
      // 保存している間に入力が続いた
      onState("pending");
      if (timer === undefined) schedule();
    } else if (saving === 0) {
      onState("saved");
    }
    return true;
  };

  const flush = (extra?: E): Promise<boolean> => {
    cancel();
    queue = queue.then(() => run(extra));
    return queue;
  };

  return {
    set: (key, value) => {
      latest[key] = value as F[keyof F];
      if (hasChanges()) {
        onState("pending");
        schedule();
      } else {
        cancel();
        if (saving === 0) onState("idle");
      }
    },
    flush,
    sync: (values) => {
      const adopted: (keyof F)[] = [];
      for (const key of keys) {
        if (!changed(key) && latest[key] !== values[key]) {
          latest[key] = values[key];
          adopted.push(key);
        }
      }
      saved = { ...saved, ...values };
      return adopted;
    },
    hasChanges,
    cancel,
  };
};
