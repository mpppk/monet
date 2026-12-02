import { useEffect, useState } from "react";
import type { AgentSlashCommand } from "../../agents/commands.ts";
import type { AgentId } from "../../db/schema.ts";
import type { ApiClient } from "./orpc.ts";

export type SlashQuery = {
  /** 先頭の `/` の後ろに入力された絞り込み文字列。 */
  query: string;
  /** 補完時に置き換える範囲の終端位置（0 から replaceEnd までを置換する）。 */
  replaceEnd: number;
};

/**
 * 入力欄の先頭 `/` コマンド入力中かどうかを判定する（#404）。
 *
 * - 先頭が `/` で始まり、カーソルが先頭トークン内（空白や改行より前）にあるときだけ補完対象にする
 * - 文中の `/` や、コマンド名の後ろに空白を入れて引数を書いている最中は対象外（null）
 */
export const extractSlashQuery = (
  value: string,
  cursor: number,
): SlashQuery | null => {
  if (!value.startsWith("/")) return null;
  const firstSpace = value.search(/\s/);
  const tokenEnd = firstSpace === -1 ? value.length : firstSpace;
  if (cursor < 1 || cursor > tokenEnd) return null;
  return {
    query: value.slice(1, tokenEnd),
    replaceEnd: tokenEnd,
  };
};

/** 入力中の名前でスラッシュコマンド候補を絞り込む（前方一致を先に並べる）。 */
export const filterSlashCommands = (
  commands: readonly AgentSlashCommand[],
  query: string,
): AgentSlashCommand[] => {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...commands];
  const prefix: AgentSlashCommand[] = [];
  const partial: AgentSlashCommand[] = [];
  for (const command of commands) {
    const lower = command.name.toLowerCase();
    if (lower.startsWith(needle)) {
      prefix.push(command);
    } else if (lower.includes(needle)) {
      partial.push(command);
    }
  }
  return [...prefix, ...partial];
};

/** 選択したコマンドを入力欄に補完した文字列と、新しいカーソル位置を返す。 */
export const applySlashCommand = (
  value: string,
  replaceEnd: number,
  command: Pick<AgentSlashCommand, "name">,
): { value: string; cursor: number } => {
  const rest = value.slice(replaceEnd);
  const needsSpace = rest === "" || !/^\s/.test(rest);
  const inserted = `/${command.name}${needsSpace ? " " : ""}`;
  return {
    value: `${inserted}${rest}`,
    cursor: inserted.length,
  };
};

/**
 * 選択中の AI エージェントと作業環境に応じたスラッシュコマンド一覧を取得する（#404）。
 * 取得に失敗しても空配列を返し、通常の入力・送信を妨げない。
 */
export const useSlashCommands = (
  api: ApiClient,
  params: {
    agent: AgentId;
    cwd?: string | undefined;
    taskId?: string | null | undefined;
  },
): AgentSlashCommand[] => {
  const [commands, setCommands] = useState<AgentSlashCommand[]>([]);
  const { agent, cwd, taskId } = params;

  useEffect(() => {
    let cancelled = false;
    setCommands([]);
    void api.system
      .commands({
        agent,
        ...(cwd === undefined || cwd === "" ? {} : { cwd }),
        ...(taskId === undefined ? {} : { taskId }),
      })
      .then((next) => {
        if (!cancelled) setCommands(next);
      })
      .catch(() => {
        if (!cancelled) setCommands([]);
      });
    return () => {
      cancelled = true;
    };
  }, [api, agent, cwd, taskId]);

  return commands;
};
