import { createContext } from "react";
import type { ApiClient } from "./orpc.ts";

export const ChromeFocusContext = createContext<
  ApiClient["chrome"]["focusTab"] | undefined
>(undefined);

/**
 * 回答の中のタスクへのリンク（#363）。アプリが持つタスクの一覧（アーカイブ済みも含む）と、
 * タスクの画面のパス・アプリ内での移り方。メインのチャットとサイドチャットの回答で使う。
 */
export type TaskLinks = {
  /** リンクにしてよいタスクの ID（削除したタスクは含まれない）。 */
  known: ReadonlySet<string>;
  href: (taskId: string) => string;
  onOpen: (taskId: string) => void;
};

export const TaskLinksContext = createContext<TaskLinks | undefined>(undefined);
