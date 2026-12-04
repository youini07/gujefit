/**
 * [src/components/directory/DirectoryAddressBar.tsx]
 * 탐색기 상단 주소줄: 뒤로 · 앞으로 · 위로 + 경로 브레드크럼 + 현재 폴더 안 검색
 *
 * 왜 이렇게 짰는가:
 * - 경로 각 단계를 버튼으로 두어 클릭 한 번에 상위 단계로 이동하고,
 *   드래그 중에는 경로 단계에 바로 놓아 옮길 수 있게 합니다(탐색기와 같은 동작).
 * - 모바일은 트리가 없으므로 '상위 폴더' 버튼을 글자와 함께 크게 보여주고,
 *   경로가 길면 가로 스크롤 + 마지막 단계가 보이도록 자동 스크롤합니다.
 */

import { Fragment, useEffect, useRef, type DragEvent } from 'react';
import { ArrowLeft, ArrowRight, ArrowUp, ChevronRight, Search, X } from 'lucide-react';
import type { DirLocation } from './directoryModel';

export interface DirectoryCrumb {
  key: string;
  label: string;
  location: DirLocation;
  /** 드래그 놓기 대상 폴더 ID (내 폴더·미분류 = null, 전체 상품처럼 놓기 불가면 undefined) */
  dropFolderId?: number | null;
}

interface DirectoryAddressBarProps {
  crumbs: DirectoryCrumb[];
  canBack: boolean;
  canForward: boolean;
  canUp: boolean;
  onBack: () => void;
  onForward: () => void;
  onUp: () => void;
  onNavigate: (loc: DirLocation) => void;
  query: string;
  onQueryChange: (q: string) => void;
  dropHoverKey: string | null;
  onCrumbDragOver: (hoverKey: string, folderId: number | null, e: DragEvent) => void;
  onCrumbDrop: (folderId: number | null, e: DragEvent) => void;
}

/** display(hidden lg:inline-flex)는 버튼에 직접 부여해 반응형 충돌을 막습니다. */
const ICON_BTN_BASE =
  'w-9 h-9 lg:w-8 lg:h-8 rounded-lg items-center justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:text-slate-300 disabled:hover:bg-transparent shrink-0 transition cursor-pointer disabled:cursor-default';

export function DirectoryAddressBar({
  crumbs,
  canBack,
  canForward,
  canUp,
  onBack,
  onForward,
  onUp,
  onNavigate,
  query,
  onQueryChange,
  dropHoverKey,
  onCrumbDragOver,
  onCrumbDrop,
}: DirectoryAddressBarProps) {
  const trailRef = useRef<HTMLDivElement>(null);
  const currentLabel = crumbs[crumbs.length - 1]?.label || '내 폴더';

  useEffect(() => {
    const el = trailRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [crumbs]);

  return (
    <div className="flex flex-col lg:flex-row lg:items-center gap-1.5 lg:gap-2 px-2.5 py-1.5 border-b border-slate-200">
      <div className="flex items-center gap-1 min-w-0 flex-1">
        <button type="button" onClick={onBack} disabled={!canBack} aria-label="뒤로" title="뒤로 (Alt+←)" className={`hidden lg:inline-flex ${ICON_BTN_BASE}`}>
          <ArrowLeft className="w-4 h-4" />
        </button>
        <button type="button" onClick={onForward} disabled={!canForward} aria-label="앞으로" title="앞으로 (Alt+→)" className={`hidden lg:inline-flex ${ICON_BTN_BASE}`}>
          <ArrowRight className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onUp}
          disabled={!canUp}
          aria-label="상위 폴더"
          title="상위 폴더 (Backspace)"
          className="h-9 lg:h-8 px-2.5 lg:px-0 lg:w-8 rounded-lg inline-flex items-center justify-center gap-1 text-xs font-bold text-slate-700 lg:text-slate-600 border border-slate-200 lg:border-0 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent shrink-0 transition cursor-pointer disabled:cursor-default"
        >
          <ArrowUp className="w-4 h-4 shrink-0" />
          <span className="lg:hidden whitespace-nowrap">상위 폴더</span>
        </button>

        <div
          ref={trailRef}
          aria-label="현재 경로"
          className="flex-1 min-w-0 h-9 lg:h-8 ml-0.5 px-1.5 rounded-lg border border-slate-200 bg-slate-50 flex items-center overflow-x-auto [scrollbar-width:none]"
        >
          {crumbs.map((crumb, i) => {
            const isLast = i === crumbs.length - 1;
            const hoverKey = `crumb:${crumb.key}`;
            const canDrop = crumb.dropFolderId !== undefined;
            return (
              <Fragment key={crumb.key}>
                {i > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                <button
                  type="button"
                  onClick={() => onNavigate(crumb.location)}
                  onDragOver={canDrop ? (e) => onCrumbDragOver(hoverKey, crumb.dropFolderId!, e) : undefined}
                  onDrop={canDrop ? (e) => onCrumbDrop(crumb.dropFolderId!, e) : undefined}
                  aria-current={isLast ? 'location' : undefined}
                  className={`h-7 lg:h-6 px-1.5 rounded-md text-xs whitespace-nowrap shrink-0 transition cursor-pointer ${
                    canDrop && dropHoverKey === hoverKey
                      ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/40'
                      : isLast
                        ? 'font-extrabold text-slate-900 hover:bg-white'
                        : 'font-bold text-slate-600 hover:bg-white hover:text-slate-900'
                  }`}
                >
                  {crumb.label}
                </button>
              </Fragment>
            );
          })}
        </div>
      </div>

      <div className="relative lg:w-56 xl:w-64 shrink-0">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.stopPropagation();
              onQueryChange('');
            }
          }}
          placeholder={`${currentLabel} 검색 (이름 · 품번 · 옛 품번)`}
          className="w-full h-9 lg:h-8 pl-8 pr-8 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
        />
        {query && (
          <button
            type="button"
            aria-label="검색어 지우기"
            onClick={() => onQueryChange('')}
            className="absolute right-0.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
