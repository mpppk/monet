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
};
export const visualizationImages = (body: string): VisualizationImage[] => {
  const out: VisualizationImage[] = [];
  if (!body.includes(PREFIX)) return out;
  const walk = (node: Nodes) => {
    if (node.type === "image") {
      const ref = parseVisualizationReference(node.url);
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (ref && start !== undefined && end !== undefined)
        out.push({ ...ref, start, end, alt: node.alt ?? "", url: node.url });
    }
    if ("children" in node) for (const child of node.children) walk(child);
  };
  walk(fromMarkdown(body));
  return out;
};
export const pinVisualizations = (
  body: string,
  revisionOf: (id: string) => number | undefined,
) => {
  let result = body;
  for (const image of visualizationImages(body).toReversed()) {
    if (image.revision !== undefined) continue;
    const current = revisionOf(image.id);
    if (current === undefined) continue;
    const original = body.slice(image.start, image.end);
    const offset = original.lastIndexOf(image.url);
    if (offset < 0) continue;
    const start = image.start + offset;
    result =
      result.slice(0, start) +
      visualizationHref(image.id, current) +
      result.slice(start + image.url.length);
  }
  return result;
};
