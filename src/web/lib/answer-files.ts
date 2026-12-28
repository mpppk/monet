import type { Element, ElementContent, Root } from "hast";
import { isSkippedProseElement } from "./rehype-prose.ts";

export const fileReference = (text: string) => {
  const match = /^(.+?)(?::([1-9]\d{0,7})(?:-([1-9]\d{0,7}))?)?$/.exec(text);
  if (!match?.[1]) return;
  const [, path, start, end] = match;
  if (
    !path ||
    path.length > 4096 ||
    path.trim() !== path ||
    /[:|<>*?"`\\\n]/.test(path) ||
    path.includes("//") ||
    path.split("/").includes("..")
  )
    return;
  if (
    !/\.[\w-]+$/.test(path) &&
    !/(?:^|\/)(?:Dockerfile|Makefile|LICENSE|README)$/.test(path)
  )
    return;
  if (/^(?:\$ |(?:bun|npm|git|cat|cd|ls|node|python3?|sh|bash)\s)/.test(path))
    return;
  const line = start ? Number(start) : undefined;
  if (line && end && Number(end) < line) return;
  return { path, line, end: end ? Number(end) : line };
};

const split = (text: string, inline: boolean): ElementContent[] => {
  const output: ElementContent[] = [];
  let cursor = 0;
  const candidates = inline
    ? [{ index: 0, 0: text }]
    : text.matchAll(
        /(?:^|(?<=[\s(（「『、。]))[~./\w@-]+(?:\.[\w-]+|Dockerfile|Makefile|README|LICENSE)(?::\d+(?:-\d+)?)?(?=$|[\s,。、「」』）)！!？?;]|\.(?:\s|$))/g,
      );
  for (const candidate of candidates) {
    const value = candidate[0];
    if (!fileReference(value)) continue;
    const at = candidate.index;
    if (
      !inline &&
      /(?:^|\s)(?:bun|npm|git|cat|cd|ls|node|python3?|sh|bash)\s+$/.test(
        text.slice(0, at),
      )
    )
      continue;
    if (at > cursor)
      output.push({ type: "text", value: text.slice(cursor, at) });
    output.push({
      type: "element",
      tagName: "span",
      properties: { dataAnswerFile: value },
      children: [{ type: "text", value }],
    });
    cursor = at + value.length;
  }
  if (cursor < text.length)
    output.push({ type: "text", value: text.slice(cursor) });
  return output;
};

export const rehypeAnswerFiles = () => (tree: Root) => {
  const visit = (parent: Root | Element) => {
    const children: Root["children"] = [];
    for (const child of parent.children) {
      if (child.type === "text")
        children.push(
          ...split(
            child.value,
            parent.type === "element" && parent.tagName === "code",
          ),
        );
      else {
        if (
          child.type === "element" &&
          (child.tagName === "code" || !isSkippedProseElement(child))
        )
          visit(child);
        children.push(child);
      }
    }
    parent.children = children as typeof parent.children;
  };
  visit(tree);
};
