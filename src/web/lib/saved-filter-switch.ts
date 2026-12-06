import type { SidebarGrouping } from "./thread-filter.ts";

/**
 * コマンドパレットから左ペインの保存済みの絞り込みを切り替える（#439）ための窓口。
 * 左ペインが登録し、パレットを開いた時点の保存済みの絞り込みと適用中のものを読む。
 */

/** 左ペインの保存済みの絞り込みの一覧と、切り替える操作。 */
export type SavedFilterSwitchTarget = {
  saved: readonly { id: string; name: string }[];
  /** 適用中の保存済みの絞り込み（無ければ undefined）。 */
  appliedId: string | undefined;
  /** 適用中の保存済みの絞り込みから、条件・並び順などを変えているか。 */
  modified: boolean;
  /** 条件なし・既定の並び順・未所属のスレッドを表示のままか（「条件なし」に戻すものが無い）。 */
  isDefault: boolean;
  /** 保存済みの絞り込みを適用する。undefined なら「条件なし」に戻す。 */
  apply: (id: string | undefined) => void;
  /** 適用中のまとめ方（#537）。 */
  grouping: SidebarGrouping;
  /** 適用中の絞り込みのまとめ方だけを変える（#537）。未保存の変更になる。 */
  setGrouping: (grouping: SidebarGrouping) => void;
};

let read: (() => SavedFilterSwitchTarget) | undefined;

/** 左ペインを登録する。戻り値で登録を外す。 */
export const registerSavedFilterSwitch = (
  reader: () => SavedFilterSwitchTarget,
): (() => void) => {
  read = reader;
  return () => {
    if (read === reader) read = undefined;
  };
};

/** いまの保存済みの絞り込みと操作。左ペインが無ければ undefined。 */
export const currentSavedFilterSwitch = ():
  | SavedFilterSwitchTarget
  | undefined => read?.();
