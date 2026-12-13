/**
 * `monet mcp` が Skills over MCP（MCP の拡張 `io.modelcontextprotocol/skills`）で配る、
 * monet 同梱のスキル。Claude Code などの対応クライアントでは `/<サーバ名>:<スキル名>`
 * （例: `/monet:tasks`）として使える。
 *
 * SKILL.md は単一バイナリに埋め込むため、ファイルではなく文字列として読み込む。
 */

import {
  memorySkillFiles,
  type SkillCatalog,
  SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import dbSkill from "./skills/db/SKILL.md" with { type: "text" };
import tasksSkill from "./skills/tasks/SKILL.md" with { type: "text" };
import wikiSkill from "./skills/wiki/SKILL.md" with { type: "text" };

/** スキルの URI の先頭（`skill://monet/<スキル名>/SKILL.md`）。 */
export const MONET_SKILL_PREFIX = "monet";

/** 同梱のスキルのファイル（キーは `<スキル名>/<スキル内のパス>`）。 */
export const MONET_SKILL_FILES: Readonly<Record<string, string>> = {
  "db/SKILL.md": dbSkill,
  "tasks/SKILL.md": tasksSkill,
  "wiki/SKILL.md": wikiSkill,
};

/** 同梱のスキルのカタログを作れなかった（SKILL.md の書式の誤りなど）。 */
export class MonetSkillsLoadError extends ErrorFactory({
  name: "MonetSkillsLoadError",
  message: "monet のスキルを読み込めませんでした",
}) {}

/**
 * 同梱のスキルのカタログを作る。問題は警告にせずエラーにする（strict）。
 * カタログは複数の MCP サーバに attach できる。
 */
export const loadMonetSkills = (
  files: Readonly<Record<string, string>> = MONET_SKILL_FILES,
): Result.ResultAsync<SkillCatalog, MonetSkillsLoadError> =>
  Result.try({
    try: () =>
      SkillsExtension.load(memorySkillFiles({ ...files }), {
        prefix: MONET_SKILL_PREFIX,
        strict: true,
      }),
    catch: (cause) => new MonetSkillsLoadError({ cause }),
  });
