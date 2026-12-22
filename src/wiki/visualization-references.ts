import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";

export type VisualizationReference = { id: string; revision?: number };
const PREFIX = "monet:visualization/";
export const parseVisualizationReference = (
  src: string,
): VisualizationReference | undefined => {
  const match =
    /^monet:visualization\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\?revision=([1-9]\d{0,9}))?$/u.exec(
      src,
    );
  if (!match?.[1]) return undefined;
  return { id: match[1], ...(match[2] ? { revision: Number(match[2]) } : {}) };
};
export const visualizationHref = (id: string, revision?: number) =>
  PREFIX + id + (revision === undefined ? "" : `?revision=${revision}`);
export const visualizationMarkdown = (
  title: string,
  id: string,
  revision?: number,
) =>
  `![${title.replace(/[\\[\]]/gu, "\\$&").replace(/[\r\n]/gu, " ")}](${visualizationHref(id, revision)})`;

export type VisualizationImage = VisualizationReference & {
  alt: string;
  start: number;
  end: number;
  url: string;
  urlStart?: number;
};
/** 宛先の候補を外側の画像トークン内で一意に確認する。タイトルやalt内の同じURLを書き換えない。 */
const sourceUrlOffset = (raw: string, url: string): number | undefined => {
  const offsets: number[] = [];
  for (const match of raw.matchAll(/\]\(\s*(<?)/gu)) {
    let escapes = 0;
    for (let i = match.index - 1; i >= 0 && raw[i] === "\\"; i--) escapes++;
    if (escapes % 2) continue;
    const start = match.index + match[0].length;
    if (raw.slice(start, start + url.length) !== url) continue;
    const after = raw[start + url.length] ?? "";
    if (match[1] === "<" ? after !== ">" : !/[\s)]/u.test(after)) continue;
    offsets.push(start);
  }
  return offsets.length === 1 ? offsets[0] : undefined;
};
export const scanVisualizationImages = (
  body: string,
): { images: VisualizationImage[]; malformed: boolean } => {
  const out: VisualizationImage[] = [];
  let malformed = false;
  if (!body.includes("monet:visualization")) return { images: out, malformed };
  const stack: Nodes[] = [fromMarkdown(body)];
  while (stack.length) {
    const node = stack.pop();
    if (!node) break;
    if (node.type === "image") {
      const ref = parseVisualizationReference(node.url);
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (ref && start !== undefined && end !== undefined) {
        const offset = sourceUrlOffset(body.slice(start, end), node.url);
        if (offset === undefined) malformed = true;
        out.push({
          ...ref,
          start,
          end,
          alt: node.alt ?? "",
          url: node.url,
          ...(offset === undefined ? {} : { urlStart: start + offset }),
        });
      } else if (node.url.startsWith("monet:visualization")) malformed = true;
    }
    if (
      node.type === "definition" &&
      node.url.startsWith("monet:visualization")
    )
      malformed = true;
    if ("children" in node)
      for (const child of node.children.toReversed()) stack.push(child);
  }
  return { images: out, malformed };
};
export const visualizationImages = (body: string) =>
  scanVisualizationImages(body).images;
export const pinVisualizations = (
  body: string,
  revisionOf: (id: string) => number | undefined,
) => {
  let result = body;
  for (const image of visualizationImages(body).toReversed()) {
    if (image.revision !== undefined) continue;
    const current = revisionOf(image.id);
    if (current === undefined) continue;
    const start = image.urlStart;
    if (start === undefined) continue;
    result =
      result.slice(0, start) +
      visualizationHref(image.id, current) +
      result.slice(start + image.url.length);
  }
  return result;
};

/** ZIP import: 元の直接画像参照だけを、版を変えずに差し替える。 */
export const remapVisualizationReferences = (
  body: string,
  ids: ReadonlyMap<string, string>,
) => {
  let result = body;
  for (const image of visualizationImages(body).toReversed()) {
    const id = ids.get(image.id);
    if (!id || image.revision === undefined)
      throw new Error("参照する図の版が不足しています。");
    if (id === image.id) continue;
    const start = image.urlStart;
    if (start === undefined)
      throw new Error("図の参照を安全に書き換えられません。");
    result =
      result.slice(0, start) +
      visualizationHref(id, image.revision) +
      result.slice(start + image.url.length);
  }
  return result;
};
