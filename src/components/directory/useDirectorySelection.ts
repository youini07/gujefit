/**
 * [src/components/directory/useDirectorySelection.ts]
 * 탐색기식 다중 선택 훅 (클릭 · Ctrl/⌘ 토글 · Shift 범위 · 전체 · 해제)
 *
 * 왜 이렇게 짰는가:
 * - Shift 범위 선택은 "마지막으로 기준이 된 항목(anchor)"부터 화면 순서(orderedKeys)대로 계산해야
 *   윈도우 탐색기와 같은 결과가 나옵니다.
 * - 이동·삭제로 항목이 사라지면 선택에 남은 유령 키가 일괄 작업에 섞이지 않도록 자동 정리합니다.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export function useDirectorySelection(orderedKeys: string[]) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const anchorRef = useRef<string | null>(null);
  const orderedRef = useRef(orderedKeys);
  orderedRef.current = orderedKeys;

  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(orderedKeys);
      const next = new Set<string>();
      prev.forEach((k) => {
        if (valid.has(k)) next.add(k);
      });
      return next.size === prev.size ? prev : next;
    });
  }, [orderedKeys]);

  const selectWithModifiers = useCallback(
    (key: string, mods: { toggle: boolean; range: boolean }) => {
      const order = orderedRef.current;
      if (mods.range && anchorRef.current) {
        const a = order.indexOf(anchorRef.current);
        const b = order.indexOf(key);
        if (a >= 0 && b >= 0) {
          const range = order.slice(Math.min(a, b), Math.max(a, b) + 1);
          setSelected((prev) => (mods.toggle ? new Set([...prev, ...range]) : new Set(range)));
          return;
        }
      }
      anchorRef.current = key;
      if (mods.toggle) {
        setSelected((prev) => {
          const next = new Set(prev);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        });
        return;
      }
      setSelected(new Set([key]));
    },
    []
  );

  const toggle = useCallback(
    (key: string) => selectWithModifiers(key, { toggle: true, range: false }),
    [selectWithModifiers]
  );

  const selectOnly = useCallback((key: string) => {
    anchorRef.current = key;
    setSelected(new Set([key]));
  }, []);

  const selectAll = useCallback(() => setSelected(new Set(orderedRef.current)), []);

  const clear = useCallback(() => {
    anchorRef.current = null;
    setSelected((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  return { selected, selectWithModifiers, toggle, selectOnly, selectAll, clear };
}
