import { createContext, useContext, useEffect, useRef } from "react";

/**
 * タスクの概要の閲覧モード・編集モード（#375）。
 * 編集モードの項目は、「編集を終了」で待っている変更を保存するための関数を登録する。
 */
export type EditSession = {
  /** 編集モードか。閲覧モードでは入力欄と編集の操作を出さない。 */
  editing: boolean;
  /**
   * 「編集を終了」の前に呼ぶ関数を登録する。保存できた（保存するものが無かった）なら true を返す。
   * 返した関数で登録をやめる。
   */
  register: (flush: () => Promise<boolean>) => () => void;
};

/** 既定は編集モード（概要の外で使っても、今までどおり編集できる）。 */
export const EditSessionContext = createContext<EditSession>({
  editing: true,
  register: () => () => {},
});

export const useEditSession = () => useContext(EditSessionContext);

/** 編集モードの間、「編集を終了」の前に flush を呼ぶよう登録する。 */
export const useFlushOnFinish = (flush: () => Promise<boolean>) => {
  const session = useEditSession();
  const latest = useRef(flush);
  latest.current = flush;
  const { editing, register } = session;
  useEffect(() => {
    if (!editing) return;
    return register(() => latest.current());
  }, [editing, register]);
};
