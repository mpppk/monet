import { useCallback, useSyncExternalStore } from "react";

// 同じタブの中で画面を行き来する間だけ状態を覚える。
const values = new Map<string, unknown>();
const listeners = new Map<string, Set<() => void>>();
const versions = new Map<string, number>();
const emptyRecord = {};

export const readColumnMemory = <T>(key: string): T | undefined =>
  values.get(key) as T | undefined;

export const writeColumnMemory = <T>(key: string, value: T) => {
  if (values.get(key) === value) return;
  values.set(key, value);
  versions.set(key, (versions.get(key) ?? 0) + 1);
  for (const notify of listeners.get(key) ?? []) notify();
};

/** カラムの起点にした会話や、質問に添える引用を覚える。 */
export const useColumnData = <T>(workspace: string, field: string) => {
  const key = `${workspace}:${field}`;
  type Data = Readonly<Record<string, T | undefined>>;
  const read = useCallback(
    (): Data => readColumnMemory<Data>(key) ?? emptyRecord,
    [key],
  );
  const subscribe = useCallback(
    (notify: () => void) => {
      const group = listeners.get(key) ?? new Set();
      group.add(notify);
      listeners.set(key, group);
      return () => {
        group.delete(notify);
        if (group.size === 0) listeners.delete(key);
      };
    },
    [key],
  );
  const update = useCallback(
    (change: (current: Data) => Data) => writeColumnMemory(key, change(read())),
    [key, read],
  );
  return [useSyncExternalStore(subscribe, read), update] as const;
};

/** 複数の記憶領域を監視（現在表示していないスレッドのグラフにも反映する）。 */
export const useColumnMemoryVersions = (keys: readonly string[]) => {
  const signature = JSON.stringify(keys);
  const read = useCallback(
    () =>
      (JSON.parse(signature) as string[])
        .map((key) => versions.get(key) ?? 0)
        .join(","),
    [signature],
  );
  const subscribe = useCallback(
    (notify: () => void) => {
      const names = JSON.parse(signature) as string[];
      for (const key of names) {
        const group = listeners.get(key) ?? new Set();
        group.add(notify);
        listeners.set(key, group);
      }
      return () => {
        for (const key of names) {
          const group = listeners.get(key);
          group?.delete(notify);
          if (group?.size === 0) listeners.delete(key);
        }
      };
    },
    [signature],
  );
  return useSyncExternalStore(subscribe, read);
};
