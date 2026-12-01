/**
 * コマンドパレットの「タスクのスレッド一覧をすべて展開／折りたたむ」（#382）の対象。
 * 左ペインが登録し、パレットを開いた時点の開閉の状態を読む。
 */
import type { AnswerToggleTarget } from "./answer-toggle.ts";

/** 左ペインのタスクのスレッド一覧の開閉の状態と操作（回答の一括開閉と同じ形）。 */
export type TaskThreadToggleTarget = AnswerToggleTarget;

let read: (() => TaskThreadToggleTarget) | undefined;

/** 左ペインを登録する。戻り値で登録を外す。 */
export const registerTaskThreadToggle = (
  reader: () => TaskThreadToggleTarget,
): (() => void) => {
  read = reader;
  return () => {
    if (read === reader) read = undefined;
  };
};

/** いまの開閉の状態と操作。左ペインが無ければ undefined。 */
export const currentTaskThreadToggle = (): TaskThreadToggleTarget | undefined =>
  read?.();
