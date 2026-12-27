// 保存対象外の URL や monet の起動トークンを永続化しない。
export function restorable(value, origin) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    ["http:", "https:"].includes(url.protocol) &&
    url.origin !== origin &&
    !url.username &&
    !url.password &&
    !new URLSearchParams(url.hash.slice(1)).has("token")
  );
}
export function restorePlan(urls, tabs) {
  const byUrl = new Map(tabs.map((tab) => [tab.pendingUrl || tab.url, tab.id]));
  return [...new Set(urls)].map((url) => ({ url, id: byUrl.get(url) }));
}
export function unchanged(before, after) {
  return (
    before.length === after.length &&
    before.every(
      (tab, i) =>
        tab.id === after[i].id &&
        tab.groupId === after[i].groupId &&
        tab.url === after[i].url &&
        tab.pendingUrl === after[i].pendingUrl,
    )
  );
}
