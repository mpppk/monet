/** ペインの既存 open 操作とセクション移動を分離する。ポップアウトも React の同じ状態を使う。 */
type Request = {
  pageId: string;
  anchor: string;
  at: number;
  serial: number;
  sourceLink?: { pageId: string; anchor: string; index: number };
};
let serial = 0;
let pending: Request | undefined;
const listeners = new Set<() => void>();
export const requestNoteSection = (pageId: string, anchor: string) => {
  pending = { pageId, anchor, at: Date.now(), serial: ++serial };
  for (const listener of listeners) listener();
};
export const requestNoteSourceLink = (
  pageId: string,
  sourceLink: NonNullable<Request["sourceLink"]>,
) => {
  pending = {
    pageId,
    anchor: "",
    serial: ++serial,
    at: Date.now(),
    sourceLink,
  };
  for (const listener of listeners) listener();
};
export const takeNoteSection = (ids: readonly string[]) => {
  const value = pending;
  if (!value || Date.now() - value.at > 15_000 || !ids.includes(value.pageId))
    return undefined;
  return value;
};
export const listenNoteSection = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
