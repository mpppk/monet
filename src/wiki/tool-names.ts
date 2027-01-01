/**
 * Claude が Wiki を読み書きするツールの名前。サーバと Web UI の両方で使うので、ほかに依存しない。
 */

/** MCP サーバの名前。ツール名は `mcp__wiki__<ツール>` になる。 */
export const WIKI_MCP_SERVER_NAME = "wiki";

const toolName = (name: string) => `mcp__${WIKI_MCP_SERVER_NAME}__${name}`;

/** Claude が使う Wiki のツールの名前（canUseTool・ツールの表示に届く名前）。 */
export const WIKI_TOOL_NAMES = {
  listPages: toolName("list_pages"),
  readPage: toolName("read_page"),
  createPage: toolName("create_page"),
  updatePage: toolName("update_page"),
  editPage: toolName("edit_page"),
  listVisualizations: toolName("list_visualizations"),
  readVisualization: toolName("read_visualization"),
  createVisualization: toolName("create_visualization"),
  updateVisualization: toolName("update_visualization"),
  deleteVisualization: toolName("delete_visualization"),
} as const;

/** 旧バージョンの会話履歴に残る関係図ツール名（表示互換のためだけに残す）。 */
export const LEGACY_RELATION_GRAPH_TOOL_NAMES = {
  listGraphs: toolName("list_relation_graphs"),
  readGraph: toolName("read_relation_graph"),
  createGraph: toolName("create_relation_graph"),
  editGraph: toolName("edit_relation_graph"),
  deleteGraph: toolName("delete_relation_graph"),
} as const;

/** 承認なしで使える、読むだけのツール。 */
export const WIKI_READ_TOOL_NAMES: readonly string[] = [
  WIKI_TOOL_NAMES.listPages,
  WIKI_TOOL_NAMES.readPage,
  WIKI_TOOL_NAMES.listVisualizations,
  WIKI_TOOL_NAMES.readVisualization,
];

/** ノートを作成・更新・編集するツール。完了時に開いているノートへ即座に反映する（#646）。 */
export const WIKI_WRITE_TOOL_NAMES: readonly string[] = [
  WIKI_TOOL_NAMES.createPage,
  WIKI_TOOL_NAMES.updatePage,
  WIKI_TOOL_NAMES.editPage,
];

/** 画面に出す、Wiki のツールの名前。Wiki のツールでなければ undefined。 */
export const wikiToolLabel = (name: string): string | undefined => {
  switch (name) {
    case WIKI_TOOL_NAMES.listPages:
      return "Wiki: ノートの一覧";
    case WIKI_TOOL_NAMES.readPage:
      return "Wiki: ノートを読む";
    case WIKI_TOOL_NAMES.createPage:
      return "Wiki: ノートを作成";
    case WIKI_TOOL_NAMES.updatePage:
      return "Wiki: ノートを更新";
    case WIKI_TOOL_NAMES.editPage:
      return "Wiki: ノートを編集";
    case WIKI_TOOL_NAMES.listVisualizations:
      return "Wiki: 図の一覧";
    case WIKI_TOOL_NAMES.readVisualization:
      return "Wiki: 図を読む";
    case WIKI_TOOL_NAMES.createVisualization:
      return "Wiki: 図を新規保存";
    case WIKI_TOOL_NAMES.updateVisualization:
      return "Wiki: 図を更新";
    case WIKI_TOOL_NAMES.deleteVisualization:
      return "Wiki: 図を削除";
    case LEGACY_RELATION_GRAPH_TOOL_NAMES.listGraphs:
      return "Wiki: 関係図の一覧";
    case LEGACY_RELATION_GRAPH_TOOL_NAMES.readGraph:
      return "Wiki: 関係図を読む";
    case LEGACY_RELATION_GRAPH_TOOL_NAMES.createGraph:
      return "Wiki: 関係図を作成";
    case LEGACY_RELATION_GRAPH_TOOL_NAMES.editGraph:
      return "Wiki: 関係図を編集";
    case LEGACY_RELATION_GRAPH_TOOL_NAMES.deleteGraph:
      return "Wiki: 関係図を削除";
    default:
      return undefined;
  }
};
