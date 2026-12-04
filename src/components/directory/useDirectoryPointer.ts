/**
 * [src/components/directory/useDirectoryPointer.ts]
 * 모바일 길게 누르기(선택 모드 진입) 감지 + 화면 폭 미디어쿼리 훅
 *
 * 왜 이렇게 짰는가:
 * - 길게 누르기가 발동한 직후에는 브라우저가 click을 이어서 보내므로, 그 click 한 번은 무시해야
 *   "선택 모드 진입과 동시에 상품 편집창이 열리는" 오작동을 막을 수 있습니다.
 * - 손가락이 조금 움직이면(스크롤) 길게 누르기를 취소해 스크롤 중 오선택을 막습니다.
 * - 마우스는 우클릭 메뉴를 쓰므로 길게 누르기를 적용하지 않습니다.
 */

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

const LONG_PRESS_MS = 450;
const MOVE_TOLERANCE_PX = 10;

export function useLongPress(onLongPress: (key: string) => void) {
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const firedRef = useRef(false);
  const pointerTypeRef = useRef<string>('mouse');
  const callbackRef = useRef(onLongPress);
  callbackRef.current = onLongPress;

  const cancel = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    startRef.current = null;
  }, []);

  const notePointer = useCallback((e: ReactPointerEvent) => {
    pointerTypeRef.current = e.pointerType || 'mouse';
  }, []);

  const start = useCallback(
    (key: string, e: ReactPointerEvent) => {
      pointerTypeRef.current = e.pointerType || 'mouse';
      firedRef.current = false;
      if (pointerTypeRef.current === 'mouse') return;
      cancel();
      startRef.current = { x: e.clientX, y: e.clientY };
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        firedRef.current = true;
        try {
          navigator.vibrate?.(15);
        } catch {
          /* 진동 미지원 기기는 무시 */
        }
        callbackRef.current(key);
      }, LONG_PRESS_MS);
    },
    [cancel]
  );

  const move = useCallback(
    (e: ReactPointerEvent) => {
      const origin = startRef.current;
      if (!origin) return;
      if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > MOVE_TOLERANCE_PX) cancel();
    },
    [cancel]
  );

  /** 길게 누르기가 방금 발동했다면 true를 한 번 돌려주고 초기화합니다. */
  const consumeFired = useCallback(() => {
    if (!firedRef.current) return false;
    firedRef.current = false;
    return true;
  }, []);

  const isTouch = useCallback(() => pointerTypeRef.current !== 'mouse', []);

  useEffect(() => cancel, [cancel]);

  return { start, move, cancel, consumeFired, isTouch, notePointer };
}

/** lg 미만(모바일·태블릿) 여부처럼 화면 폭에 따라 동작이 달라지는 곳에 사용합니다. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches
  );
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}
