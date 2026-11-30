/**
 * 検索結果のノートを開く先のタスク（#365）。ノートは、その Wiki を参照しているタスクの Wiki 画面
 * （`/t/<taskId>/wiki/<pageId>`）で開く。いま開いているタスクが参照していればそれを、無ければ
 * 最近更新したアーカイブしていないタスクを、それも無ければ最近更新したアーカイブ済みのタスクを選ぶ。
 * 参照しているタスクが無ければ undefined（開けない）。
 */
export const noteTaskFor = <
  T extends {
    id: string;
    wikiId: string | null;
    archivedAt: Date | string | null;
    createdAt: Date | string;
    progressUpdatedAt: Date | string | null;
  },
>(
  wikiId: string,
  tasks: readonly T[],
  currentTaskId: string | null | undefined,
): T | undefined => {
  const candidates = tasks.filter((task) => task.wikiId === wikiId);
  const current = candidates.find((task) => task.id === currentTaskId);
  if (current !== undefined) return current;
  const updatedAt = (task: T) =>
    Math.max(
      new Date(task.createdAt).getTime(),
      task.progressUpdatedAt === null
        ? 0
        : new Date(task.progressUpdatedAt).getTime(),
    );
  const newest = (list: T[]) =>
    list.toSorted((a, b) => updatedAt(b) - updatedAt(a))[0];
  return (
    newest(candidates.filter((task) => task.archivedAt === null)) ??
    newest(candidates.filter((task) => task.archivedAt !== null))
  );
};
