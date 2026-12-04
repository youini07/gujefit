/**
 * [src/components/directory/useDirectoryNavigation.ts]
 * 탐색기식 뒤로 · 앞으로 이동 기록 훅
 *
 * 왜 이렇게 짰는가:
 * - 윈도우 탐색기처럼 새 위치로 이동하면 "앞으로" 기록은 잘라내고,
 *   뒤로/앞으로는 기록 안에서 인덱스만 움직여 같은 위치가 중복 쌓이지 않게 합니다.
 * - 폴더가 삭제되어 현재 위치가 사라졌을 때는 기록을 늘리지 않고 replace로 교체합니다.
 */

import { useCallback, useState } from 'react';
import { ALL_LOCATION, isSameLocation, type DirLocation } from './directoryModel';

const MAX_HISTORY = 50;

export function useDirectoryNavigation(initial: DirLocation = ALL_LOCATION) {
  const [history, setHistory] = useState<{ stack: DirLocation[]; index: number }>({
    stack: [initial],
    index: 0,
  });
  const location = history.stack[history.index] || ALL_LOCATION;

  const navigate = useCallback((next: DirLocation) => {
    setHistory((prev) => {
      const current = prev.stack[prev.index];
      if (current && isSameLocation(current, next)) return prev;
      const stack = [...prev.stack.slice(0, prev.index + 1), next].slice(-MAX_HISTORY);
      return { stack, index: stack.length - 1 };
    });
  }, []);

  const replace = useCallback((next: DirLocation) => {
    setHistory((prev) => {
      const stack = [...prev.stack];
      stack[prev.index] = next;
      return { stack, index: prev.index };
    });
  }, []);

  const back = useCallback(() => {
    setHistory((prev) => (prev.index > 0 ? { ...prev, index: prev.index - 1 } : prev));
  }, []);

  const forward = useCallback(() => {
    setHistory((prev) =>
      prev.index < prev.stack.length - 1 ? { ...prev, index: prev.index + 1 } : prev
    );
  }, []);

  return {
    location,
    navigate,
    replace,
    back,
    forward,
    canBack: history.index > 0,
    canForward: history.index < history.stack.length - 1,
  };
}
