import { createContext } from "react";
import type { ApiClient } from "./orpc.ts";

export const ChromeFocusContext = createContext<
  ApiClient["chrome"] | undefined
>(undefined);

/** 押したリンク。source は変換する前の本文、index はその中で何番目のリンクか。 */
export type ClickedTaskLink = {
  source: string;
  index: number;
  element: HTMLElement;
};

/**
 * 回答の中のタスクへのリンク（#363）。アプリが持つタスクの一覧（アーカイブ済みも含む）と、
 * タスクの画面のパス・アプリ内での移り方。メインのチャットとサイドチャットの回答で使う。
 */
export type TaskLinks = {
  /** リンクにしてよいタスクの ID（削除したタスクは含まれない）。 */
  known: ReadonlySet<string>;
  href: (taskId: string) => string;
  onOpen: (taskId: string, clicked?: ClickedTaskLink) => void;
  /** 押したリンクの文脈を onOpen に渡すか（CoS の回答）。 */
  numbered?: boolean;
};

export const TaskLinksContext = createContext<TaskLinks | undefined>(undefined);
