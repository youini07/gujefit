/**
 * [src/components/directory/DirectoryStatusBar.tsx]
 * 탐색기 하단 상태줄 (항목 수 · 선택 수 · 잘라내기 수 · 큰 아이콘/자세히 빠른 전환) + 빈 폴더 안내
 */

import { FolderOpen, FolderPlus, LayoutGrid, List, RotateCcw } from 'lucide-react';
import { BTN_SECONDARY } from './directoryActions';
import type { DirLocation, DirViewStyle } from './directoryModel';

interface DirectoryStatusBarProps {
  totalCount: number;
  selectedCount: number;
  clipboardCount: number;
  viewStyle: DirViewStyle;
  onViewStyle: (style: DirViewStyle) => void;
  onClearClipboard: () => void;
}

export function DirectoryStatusBar({
  totalCount,
  selectedCount,
  clipboardCount,
  viewStyle,
  onViewStyle,
  onClearClipboard,
}: DirectoryStatusBarProps) {
  return (
    <footer className="flex items-center justify-between gap-2 px-3 py-1.5 border-t border-slate-200 bg-slate-50/70 text-xs text-slate-600">
      <div className="flex items-center gap-2 min-w-0 flex-wrap tabular-nums">
        <span className="font-semibold">{totalCount.toLocaleString()}개 항목</span>
        {selectedCount > 0 && (
          <>
            <span className="text-slate-300">·</span>
            <span className="font-extrabold text-slate-900">
              {selectedCount.toLocaleString()}개 선택됨
            </span>
          </>
        )}
        {clipboardCount > 0 && (
          <>
            <span className="text-slate-300">·</span>
            <span className="font-bold text-emerald-700">
              잘라냄 {clipboardCount.toLocaleString()}개
            </span>
            <button
              type="button"
              onClick={onClearClipboard}
              className="text-[11px] font-bold text-slate-500 hover:text-slate-900 underline underline-offset-2 cursor-pointer"
            >
              취소
            </button>
          </>
        )}
      </div>

      <div className="hidden lg:inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5 shrink-0">
        <button
          type="button"
          aria-label="큰 아이콘 보기"
          title="큰 아이콘"
          onClick={() => onViewStyle('icons')}
          className={`w-7 h-7 rounded-md inline-flex items-center justify-center transition cursor-pointer ${
            viewStyle === 'icons'
              ? 'bg-slate-900 text-white'
              : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <LayoutGrid className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          aria-label="자세히 보기"
          title="자세히"
          onClick={() => onViewStyle('details')}
          className={`w-7 h-7 rounded-md inline-flex items-center justify-center transition cursor-pointer ${
            viewStyle === 'details'
              ? 'bg-slate-900 text-white'
              : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <List className="w-3.5 h-3.5" />
        </button>
      </div>
    </footer>
  );
}

interface DirectoryEmptyStateProps {
  location: DirLocation;
  query: string;
  canCreateFolder: boolean;
  onClearQuery: () => void;
  onCreateFolder: () => void;
}

export function DirectoryEmptyState({
  location,
  query,
  canCreateFolder,
  onClearQuery,
  onCreateFolder,
}: DirectoryEmptyStateProps) {
  return (
    <div className="h-full min-h-[280px] flex flex-col items-center justify-center text-center px-4 py-10">
      <div className="w-12 h-12 rounded-2xl bg-slate-100 border border-slate-200 flex items-center justify-center mb-3">
        <FolderOpen className="w-6 h-6 text-slate-400" />
      </div>
      {query.trim() ? (
        <>
          <div className="text-sm font-extrabold text-slate-900">검색 결과가 없습니다</div>
          <p className="text-xs text-slate-500 mt-1 mb-4">
            {location.kind === 'root' || location.kind === 'folder'
              ? '현재 위치와 하위 폴더에서 입력한 이름·품번·옛 품번과 일치하는 항목이 없습니다.'
              : '현재 보기에서 입력한 이름·품번·옛 품번과 일치하는 항목이 없습니다.'}
          </p>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClearQuery();
            }}
            className={BTN_SECONDARY}
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>검색어 지우기</span>
          </button>
        </>
      ) : location.kind === 'unfiled' ? (
        <>
          <div className="text-sm font-extrabold text-slate-900">미분류 상품이 없습니다</div>
          <p className="text-xs text-slate-500 mt-1">
            모든 상품이 폴더에 정리되어 있거나 등록된 상품이 없습니다.
          </p>
        </>
      ) : location.kind === 'all' ? (
        <>
          <div className="text-sm font-extrabold text-slate-900">표시할 상품이 없습니다</div>
          <p className="text-xs text-slate-500 mt-1">
            등록된 상품이 없거나 상단 필터 조건에 맞는 상품이 없습니다.
          </p>
        </>
      ) : location.kind === 'root' ? (
        <>
          <div className="text-sm font-extrabold text-slate-900">내 폴더가 비어 있습니다</div>
          <p className="text-xs text-slate-500 mt-1 mb-4">
            새 폴더를 만들거나 상품을 등록하면 이곳에 표시됩니다.
          </p>
          {canCreateFolder && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCreateFolder();
              }}
              className={BTN_SECONDARY}
            >
              <FolderPlus className="w-3.5 h-3.5 shrink-0" />
              <span>새 폴더 만들기</span>
            </button>
          )}
        </>
      ) : (
        <>
          <div className="text-sm font-extrabold text-slate-900">이 폴더는 비어 있습니다</div>
          <p className="text-xs text-slate-500 mt-1 mb-4">
            새 폴더를 만들거나 다른 폴더의 상품을 이곳으로 옮길 수 있습니다.
          </p>
          {canCreateFolder && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCreateFolder();
              }}
              className={BTN_SECONDARY}
            >
              <FolderPlus className="w-3.5 h-3.5 shrink-0" />
              <span>새 폴더 만들기</span>
            </button>
          )}
        </>
      )}
    </div>
  );
}
