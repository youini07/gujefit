/**
 * [src/components/directory/useDirectoryMarquee.ts]
 * 윈도우 탐색기 방식의 빈 영역 마우스 드래그(러버밴드) 다중선택 훅
 *
 * 왜 이렇게 짰는가:
 * - 항목([data-dir-key])이나 버튼·입력창 위에서 시작한 드래그는 즉시 무시해
 *   기존 HTML5 폴더 이동 드래그 앤 드롭과 클릭 동작을 100% 그대로 유지합니다.
 * - 4px 이상 끌었을 때만 선택 상자를 켜서, 일반 빈 여백 클릭의 선택 해제와 충돌하지 않습니다.
 * - 스크롤이 움직여도 시작점의 콘텐츠 기준 좌표를 보정하고, 상·하단 36px 이내에서는
 *   requestAnimationFrame으로 부드럽게 자동 스크롤하며 교차 항목을 실시간 재계산합니다.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';

export interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface UseDirectoryMarqueeOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  selected: Set<string>;
  onChangeSelection: (keys: Iterable<string>) => void;
}

interface MarqueeSession {
  startX: number;
  startY: number;
  startScrollLeft: number;
  startScrollTop: number;
  startContainerLeft: number;
  startContainerTop: number;
  pointerX: number;
  pointerY: number;
  active: boolean;
  additive: boolean;
  baseSelected: Set<string>;
  prevUserSelect: string | null;
}

const DRAG_THRESHOLD_PX = 4;
const AUTO_SCROLL_EDGE_PX = 36;
const AUTO_SCROLL_MAX_PX = 14;
const BLOCKED_START_SELECTOR =
  '[data-dir-key], button, input, select, textarea, a, [role="button"]';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function computeEdgeScrollDelta(
  pointer: number,
  minEdge: number,
  maxEdge: number,
  scrollPos: number,
  maxScroll: number
): number {
  if (maxScroll <= 0) return 0;
  if (pointer < minEdge + AUTO_SCROLL_EDGE_PX && scrollPos > 0) {
    const ratio = clamp((minEdge + AUTO_SCROLL_EDGE_PX - pointer) / AUTO_SCROLL_EDGE_PX, 0.15, 1);
    return -Math.ceil(ratio * AUTO_SCROLL_MAX_PX);
  }
  if (pointer > maxEdge - AUTO_SCROLL_EDGE_PX && scrollPos < maxScroll) {
    const ratio = clamp((pointer - (maxEdge - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX, 0.15, 1);
    return Math.ceil(ratio * AUTO_SCROLL_MAX_PX);
  }
  return 0;
}

export function useDirectoryMarquee({
  containerRef,
  enabled,
  selected,
  onChangeSelection,
}: UseDirectoryMarqueeOptions) {
  const [marqueeRect, setMarqueeRect] = useState<MarqueeRect | null>(null);

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const onChangeSelectionRef = useRef(onChangeSelection);
  onChangeSelectionRef.current = onChangeSelection;

  const sessionRef = useRef<MarqueeSession | null>(null);
  const rafRef = useRef<number | null>(null);
  const detachListenersRef = useRef<(() => void) | null>(null);
  const justDraggedRef = useRef(false);
  const resetClickTimerRef = useRef<number | null>(null);

  const clearResetTimer = useCallback(() => {
    if (resetClickTimerRef.current !== null) {
      window.clearTimeout(resetClickTimerRef.current);
      resetClickTimerRef.current = null;
    }
  }, []);

  const stopAutoScroll = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const recalculate = useCallback((session: MarqueeSession, container: HTMLDivElement) => {
    const rect = container.getBoundingClientRect();
    const visLeft = rect.left + container.clientLeft;
    const visTop = rect.top + container.clientTop;
    const visRight = visLeft + container.clientWidth;
    const visBottom = visTop + container.clientHeight;

    // 시작점을 스크롤 변화량(및 컨테이너 위치 변화)만큼 보정해 콘텐츠 기준 원점을 유지합니다.
    const originX =
      session.startX -
      (container.scrollLeft - session.startScrollLeft) +
      (rect.left - session.startContainerLeft);
    const originY =
      session.startY -
      (container.scrollTop - session.startScrollTop) +
      (rect.top - session.startContainerTop);

    const currentX = clamp(session.pointerX, visLeft, visRight);
    const currentY = clamp(session.pointerY, visTop, visBottom);

    // 교차 판정은 스크롤 밖으로 넘어간 시작점까지 유지해 드래그 중 화면 위로 밀린 항목도 선택을 보존합니다.
    const hitLeft = Math.min(originX, currentX);
    const hitRight = Math.max(originX, currentX);
    const hitTop = Math.min(originY, currentY);
    const hitBottom = Math.max(originY, currentY);

    // 화면에 표시되는 러버밴드 박스는 컨테이너 가시 영역 안으로 클램프합니다.
    const drawLeft = clamp(hitLeft, visLeft, visRight);
    const drawRight = clamp(hitRight, visLeft, visRight);
    const drawTop = clamp(hitTop, visTop, visBottom);
    const drawBottom = clamp(hitBottom, visTop, visBottom);

    setMarqueeRect({
      left: drawLeft,
      top: drawTop,
      width: Math.max(0, drawRight - drawLeft),
      height: Math.max(0, drawBottom - drawTop),
    });

    const next = session.additive ? new Set<string>(session.baseSelected) : new Set<string>();
    const items = container.querySelectorAll<HTMLElement>('[data-dir-key]');
    for (const item of items) {
      const key = item.dataset.dirKey;
      if (!key) continue;
      const r = item.getBoundingClientRect();
      if (
        r.width > 0 &&
        r.height > 0 &&
        r.right >= hitLeft &&
        r.left <= hitRight &&
        r.bottom >= hitTop &&
        r.top <= hitBottom
      ) {
        next.add(key);
      }
    }
    onChangeSelectionRef.current(next);
  }, []);

  const ensureAutoScroll = useCallback(() => {
    if (rafRef.current !== null) return;
    const tick = () => {
      rafRef.current = null;
      const session = sessionRef.current;
      const container = containerRef.current;
      if (!session || !session.active || !container) return;

      const rect = container.getBoundingClientRect();
      const visTop = rect.top + container.clientTop;
      const visBottom = visTop + container.clientHeight;
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
      const dy = computeEdgeScrollDelta(
        session.pointerY,
        visTop,
        visBottom,
        container.scrollTop,
        maxScrollTop
      );

      const visLeft = rect.left + container.clientLeft;
      const visRight = visLeft + container.clientWidth;
      const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
      const dx = computeEdgeScrollDelta(
        session.pointerX,
        visLeft,
        visRight,
        container.scrollLeft,
        maxScrollLeft
      );

      if (dy === 0 && dx === 0) return;

      const prevTop = container.scrollTop;
      const prevLeft = container.scrollLeft;
      if (dy !== 0) container.scrollTop = clamp(prevTop + dy, 0, maxScrollTop);
      if (dx !== 0) container.scrollLeft = clamp(prevLeft + dx, 0, maxScrollLeft);

      if (container.scrollTop !== prevTop || container.scrollLeft !== prevLeft) {
        recalculate(session, container);
        rafRef.current = window.requestAnimationFrame(tick);
      }
    };
    rafRef.current = window.requestAnimationFrame(tick);
  }, [containerRef, recalculate]);

  const finishSession = useCallback(
    (markDraggedIfActive: boolean) => {
      stopAutoScroll();
      const session = sessionRef.current;
      sessionRef.current = null;

      if (detachListenersRef.current) {
        detachListenersRef.current();
        detachListenersRef.current = null;
      }

      if (session && session.prevUserSelect !== null) {
        document.body.style.userSelect = session.prevUserSelect;
      }

      setMarqueeRect(null);

      // mouseup 직후 발생하는 배경 onClick의 선택 해제를 1회 건너뛰기 위해 플래그를 세우고 0ms 안전 정리합니다.
      if (markDraggedIfActive && session?.active) {
        justDraggedRef.current = true;
        clearResetTimer();
        resetClickTimerRef.current = window.setTimeout(() => {
          justDraggedRef.current = false;
          resetClickTimerRef.current = null;
        }, 0);
      }
    },
    [stopAutoScroll, clearResetTimer]
  );

  const handleMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (!enabled || e.button !== 0) return;
      const container = containerRef.current;
      if (!container) return;

      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest(BLOCKED_START_SELECTOR)) return;

      // 스크롤바 트랙 위 클릭은 브라우저 기본 스크롤 드래그로 넘깁니다.
      const rect = container.getBoundingClientRect();
      const visLeft = rect.left + container.clientLeft;
      const visTop = rect.top + container.clientTop;
      const visRight = visLeft + container.clientWidth;
      const visBottom = visTop + container.clientHeight;
      if (
        e.clientX < visLeft ||
        e.clientY < visTop ||
        e.clientX > visRight ||
        e.clientY > visBottom
      ) {
        return;
      }

      if (sessionRef.current) finishSession(false);

      const additive = e.ctrlKey || e.metaKey || e.shiftKey;
      const session: MarqueeSession = {
        startX: e.clientX,
        startY: e.clientY,
        startScrollLeft: container.scrollLeft,
        startScrollTop: container.scrollTop,
        startContainerLeft: rect.left,
        startContainerTop: rect.top,
        pointerX: e.clientX,
        pointerY: e.clientY,
        active: false,
        additive,
        baseSelected: additive ? new Set(selectedRef.current) : new Set(),
        prevUserSelect: null,
      };
      sessionRef.current = session;

      const onMouseMove = (moveEvent: MouseEvent) => {
        const cur = sessionRef.current;
        const box = containerRef.current;
        if (!cur || !box) return;
        if ((moveEvent.buttons & 1) === 0) {
          finishSession(true);
          return;
        }
        cur.pointerX = moveEvent.clientX;
        cur.pointerY = moveEvent.clientY;

        if (!cur.active) {
          if (Math.hypot(cur.pointerX - cur.startX, cur.pointerY - cur.startY) < DRAG_THRESHOLD_PX) {
            return;
          }
          cur.active = true;
          cur.prevUserSelect = document.body.style.userSelect;
          document.body.style.userSelect = 'none';
          window.getSelection()?.removeAllRanges();
        }

        moveEvent.preventDefault();
        recalculate(cur, box);
        ensureAutoScroll();
      };

      const onMouseUp = () => finishSession(true);
      const onBlur = () => finishSession(false);
      const onScroll = () => {
        const cur = sessionRef.current;
        const box = containerRef.current;
        if (cur?.active && box) recalculate(cur, box);
      };

      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
      window.addEventListener('blur', onBlur);
      container.addEventListener('scroll', onScroll, { passive: true });

      detachListenersRef.current = () => {
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        window.removeEventListener('blur', onBlur);
        container.removeEventListener('scroll', onScroll);
      };
    },
    [enabled, containerRef, finishSession, recalculate, ensureAutoScroll]
  );

  const consumeMarqueeClick = useCallback(() => {
    if (!justDraggedRef.current) return false;
    justDraggedRef.current = false;
    clearResetTimer();
    return true;
  }, [clearResetTimer]);

  useEffect(() => {
    if (!enabled) finishSession(false);
  }, [enabled, finishSession]);

  useEffect(
    () => () => {
      finishSession(false);
      clearResetTimer();
    },
    [finishSession, clearResetTimer]
  );

  return { marqueeRect, handleMouseDown, consumeMarqueeClick };
}
