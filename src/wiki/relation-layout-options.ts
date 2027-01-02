// 画面とサーバの両方で使う、関係図の配置の選択肢と寸法。ELK 本体は Web UI に含めない。

/** 画面のカードの大きさ。配置の計算と描画で同じ値を使う。 */
export const RELATION_NODE_WIDTH = 144;
export const RELATION_NODE_HEIGHT = 58;
/** 枠の内側の余白。上は枠の名前を出すぶん広い。自動配置は、この余白を見込んで枠どうしを離す。 */
export const RELATION_FRAME_PADDING = { top: 40, x: 18, bottom: 18 };
/** 保存できる座標の上限。 */
export const RELATION_COORDINATE_MAX = 12_000;
const LABEL_MAX = 22;

/** 線の上に出す名前。長い名前は省く。 */
export const relationEdgeText = (text: string) => {
  const chars = Array.from(text);
  return chars.length > LABEL_MAX
    ? `${chars.slice(0, LABEL_MAX - 1).join("")}…`
    : text;
};
export const relationLabelWidth = (text: string) =>
  Array.from(text).length * 12 + 14;

export const RELATION_LAYOUTS = [
  {
    id: "layered",
    label: "階層",
    help: "線の向きに沿って左から右へ段に分けます。流れや依存関係に向いています。",
  },
  {
    id: "mrtree",
    label: "ツリー",
    help: "親から子へ枝分かれする形に並べます。組織図や分類に向いています。",
  },
  {
    id: "radial",
    label: "放射状",
    help: "つながりの多い要素を中心に置き、まわりへ広げます。中心になる話題がある図に向いています。",
  },
  {
    id: "stress",
    label: "ネットワーク",
    help: "つながりの近い要素を近くに置きます。循環や相互の関係が多い図に向いています。",
  },
] as const;
export type RelationLayoutId = (typeof RELATION_LAYOUTS)[number]["id"];
export const DEFAULT_RELATION_LAYOUT: RelationLayoutId = "layered";
