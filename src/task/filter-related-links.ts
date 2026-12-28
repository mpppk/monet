/** 表示名・URL・説明のいずれかに、すべての検索語が含まれるリンクを返す（#1019）。 */
export const filterRelatedLinks = <
  T extends {
    label: string | null;
    url: string;
    description?: string | null | undefined;
  },
>(
  links: readonly T[],
  query: string,
): T[] => {
  const tokens = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  return links.filter((link) => {
    const fields = [link.label ?? "", link.url, link.description ?? ""].map(
      (value) => value.toLowerCase(),
    );
    return tokens.every((token) =>
      fields.some((field) => field.includes(token)),
    );
  });
};
