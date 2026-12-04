/**
 * [src/components/directory/DirectoryMobileSelectionBar.tsx]
 * 모바일(lg 미만) 선택 모드 · 잘라내기 대기 하단 고정 액션 바
 *
 * 왜 bottom-[calc(4.15rem+env(safe-area-inset-bottom))]로 띄우는가:
 * - WorkspaceLayout의 모바일 하단 고정 앱 탭바(z-40, 높이 약 3.6rem + safe-area) 위에
 *   겹치지 않게 배치하여, 어떤 화면에서도 탭바와 선택 액션 바를 모두 정확히 누를 수 있게 합니다.
 * - 잘라내기 후 다른 폴더로 이동해 선택이 풀려도 클립보드가 남아 있으면 붙여넣기 바를 유지해
 *   모바일에서도 탐색기식 잘라내기 → 폴더 이동 → 붙여넣기 흐름이 끊기지 않습니다.
 */

import { ClipboardPaste, FolderInput, Scissors, Trash2, X } from 'lucide-react';
import type { DirCommandMap } from './directoryCommands';

interface DirectoryMobileSelectionBarProps {
  selectionMode: boolean;
  selectedCount: number;
  totalSelectableCount: number;
  clipboardCount: number;
  commands: DirCommandMap;
  onSelectAll: () => void;
  onCancelSelection: () => void;
  onClearClipboard: () => void;
}

export function DirectoryMobileSelectionBar({
  selectionMode,
  selectedCount,
  totalSelectableCount,
  clipboardCount,
  commands,
  onSelectAll,
  onCancelSelection,
  onClearClipboard,
}: DirectoryMobileSelectionBarProps) {
  if (!selectionMode && clipboardCount === 0) return null;

  const allSelected = totalSelectableCount > 0 && selectedCount >= totalSelectableCount;

  // 선택 모드는 닫혀 있지만 잘라낸 항목을 들고 다른 폴더로 이동 중인 상태
  if (!selectionMode && clipboardCount > 0) {
    return (
      <div
        role="region"
        aria-label="잘라낸 항목 붙여넣기"
        className="lg:hidden fixed inset-x-0 z-50 bottom-[calc(4.15rem+env(safe-area-inset-bottom))] px-3 pointer-events-none"
      >
        <div className="pointer-events-auto rounded-2xl border border-slate-200 bg-white shadow-xl px-3 py-2 flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-extrabold text-slate-900 truncate tabular-nums">
              잘라낸 항목 {clipboardCount.toLocaleString()}개
            </div>
            <div className="text-[11px] text-slate-500 truncate">
              옮길 폴더로 이동한 뒤 붙여넣기하세요
            </div>
          </div>
          <button
            type="button"
            onClick={commands.paste.run}
            disabled={!commands.paste.enabled}
            className="min-h-10 px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-40"
          >
            <ClipboardPaste className="w-4 h-4 shrink-0" />
            <span>여기에 붙여넣기</span>
          </button>
          <button
            type="button"
            onClick={onClearClipboard}
            aria-label="잘라내기 취소"
            className="min-h-10 min-w-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 inline-flex items-center justify-center shrink-0 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label="선택 항목 작업"
      className="lg:hidden fixed inset-x-0 z-50 bottom-[calc(4.15rem+env(safe-area-inset-bottom))] px-3 pointer-events-none"
    >
      <div className="pointer-events-auto rounded-2xl border border-slate-200 bg-white shadow-xl px-2 py-2 space-y-1.5">
        <div className="flex items-center justify-between gap-2 px-1.5">
          <span className="text-xs font-extrabold text-slate-900 tabular-nums">
            {selectedCount.toLocaleString()}개 선택됨
            {clipboardCount > 0 && (
              <span className="ml-1.5 font-bold text-emerald-700">
                · 잘라냄 {clipboardCount.toLocaleString()}
              </span>
            )}
          </span>
          {totalSelectableCount > 0 && (
            <button
              type="button"
              onClick={allSelected ? onCancelSelection : onSelectAll}
              className="min-h-8 px-2 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 whitespace-nowrap transition cursor-pointer"
            >
              {allSelected ? '선택 해제' : '전체 선택'}
            </button>
          )}
        </div>

        <div className="grid grid-cols-5 gap-1">
          <button
            type="button"
            onClick={commands.cut.run}
            disabled={!commands.cut.enabled}
            className="min-h-11 px-1 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent whitespace-nowrap transition cursor-pointer disabled:cursor-default"
          >
            <Scissors className="w-4 h-4 shrink-0" />
            <span>잘라내기</span>
          </button>

          <button
            type="button"
            onClick={commands.paste.run}
            disabled={!commands.paste.enabled}
            className="min-h-11 px-1 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent whitespace-nowrap transition cursor-pointer disabled:cursor-default"
          >
            <ClipboardPaste className="w-4 h-4 shrink-0" />
            <span>붙여넣기</span>
          </button>

          <button
            type="button"
            onClick={commands.move.run}
            disabled={!commands.move.enabled}
            className="min-h-11 px-1 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent whitespace-nowrap transition cursor-pointer disabled:cursor-default"
          >
            <FolderInput className="w-4 h-4 shrink-0" />
            <span>이동</span>
          </button>

          <button
            type="button"
            onClick={commands.delete.run}
            disabled={!commands.delete.enabled}
            className="min-h-11 px-1 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold text-rose-600 hover:bg-rose-50 disabled:text-slate-300 disabled:hover:bg-transparent whitespace-nowrap transition cursor-pointer disabled:cursor-default"
          >
            <Trash2 className="w-4 h-4 shrink-0" />
            <span>삭제</span>
          </button>

          <button
            type="button"
            onClick={onCancelSelection}
            className="min-h-11 px-1 rounded-xl flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold text-slate-600 hover:bg-slate-100 whitespace-nowrap transition cursor-pointer"
          >
            <X className="w-4 h-4 shrink-0" />
            <span>취소</span>
          </button>
        </div>
      </div>
    </div>
  );
}
