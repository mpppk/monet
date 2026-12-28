import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useId,
  useRef,
} from "react";
import { useColumnWindowScope } from "../components/column-window.tsx";

/** 画面ごとの、サイドチャットで開いている会話（左ペインの印。#1246）。 */
export type SideChatMarks = Readonly<Record<string, readonly string[]>>;
export type SetSideChatMarks = Dispatch<SetStateAction<SideChatMarks>>;

const idsOf = (key: string): string[] => (key === "" ? [] : key.split(","));

/**
 * 表示中の画面のサイドチャットで開いている会話を、並びが変わったときだけ知らせる。
 * 裏に回った画面（別ウィンドウに出したまま移ったときなど）で閉じた・外れたときは、
 * 自分の知らせた一覧がまだ使われていれば直し、別の画面の一覧は変えない（#1246）。
 */
export const useReportSideChats = (
  chatIds: readonly string[],
  onChange: Dispatch<SetStateAction<string[]>> | undefined,
) => {
  const { active } = useColumnWindowScope();
  const key = chatIds.join(",");
  const reported = useRef<string[]>(undefined);
  useEffect(() => {
    const ids = idsOf(key);
    const previous = reported.current;
    reported.current = ids;
    onChange?.(
      active ? ids : (current) => (current === previous ? ids : current),
    );
  }, [key, onChange, active]);
  useEffect(
    () => () =>
      onChange?.((current) => (current === reported.current ? [] : current)),
    [onChange],
  );
};

/**
 * サイドチャットで開いている会話を、左ペインの印のために画面ごとに知らせる（#1246）。
 * 別ウィンドウに出したまま別の画面へ移っても、開いている間は印を保つ。
 */
export const useSideChatMarks = (
  chatIds: readonly string[],
  onChange: SetSideChatMarks | undefined,
) => {
  const screen = useId();
  const key = chatIds.join(",");
  useEffect(() => {
    if (key === "") return;
    onChange?.((current) => ({ ...current, [screen]: idsOf(key) }));
    return () =>
      onChange?.((current) => {
        const { [screen]: _, ...rest } = current;
        return rest;
      });
  }, [key, onChange, screen]);
};
