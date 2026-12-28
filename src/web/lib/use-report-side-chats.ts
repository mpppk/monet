import { type Dispatch, type SetStateAction, useEffect, useRef } from "react";
import { useColumnWindowScope } from "../components/column-window.tsx";

/**
 * 画面のサイドチャットで開いている会話を、並びが変わったときだけ知らせる。
 * 画面が外れたら空に戻す（#1246）。別の画面がすでに知らせた一覧は消さない。
 */
export const useReportSideChats = (
  chatIds: readonly string[],
  onChange: Dispatch<SetStateAction<string[]>> | undefined,
) => {
  const { active } = useColumnWindowScope();
  const key = chatIds.join(",");
  const reported = useRef<string[]>(undefined);
  useEffect(() => {
    if (!active) return;
    const ids = key === "" ? [] : key.split(",");
    reported.current = ids;
    onChange?.(ids);
  }, [key, onChange, active]);
  useEffect(
    () => () =>
      onChange?.((current) => (current === reported.current ? [] : current)),
    [onChange],
  );
};
