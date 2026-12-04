/**
 * [src/components/directory/DirectoryContextMenu.tsx]
 * 탐색기 우클릭 컨텍스트 메뉴 (항목 우클릭 / 빈 영역 우클릭)
 *
 * 왜 document.body 포털과 경계 보정(clamp)을 쓰는가:
 * - 탐색기 카드에 overflow-hidden이 있어도 화면 가장자리에서 메뉴가 잘리지 않게 포털로 띄웁니다.
 * - 마우스 좌표(x, y)를 실제 메뉴 크기에 맞춰 뷰포트 안쪽으로 보정하고,
 *   바깥 클릭 · ESC · 스크롤 · 창 크기 변경 시 즉시 닫아 잔상이 남지 않게 합니다.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckSquare } from 'lucide-react';
import type { DirCommand, DirCommandMap } from './directoryCommands';

export interface ContextMenuState {
  x: number;
  y: number;
  kind: 'item' | 'background';
}

interface DirectoryContextMenuProps {
  state: ContextMenuState;
  commands: DirCommandMap;
  hasFolderTarget: boolean;
  hasVisibleItems: boolean;
  onSelectAll: () => void;
  onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

function MenuButton({
  cmd,
  shortcut,
  labelOverride,
  onClose,
}: {
  cmd: DirCommand;
  shortcut?: string;
  labelOverride?: string;
  onClose: () => void;
}) {
  const Icon = cmd.icon;
  return (
    <button
      type="button"
      role="menuitem"
      disabled={!cmd.enabled}
      onClick={() => {
        onClose();
        cmd.run();
      }}
      className={`w-full min-h-9 px-3 flex items-center gap-2.5 text-left text-xs font-bold transition cursor-pointer disabled:text-slate-300 disabled:hover:bg-transparent disabled:cursor-default ${
        cmd.danger && cmd.enabled
          ? 'text-rose-600 hover:bg-rose-50'
          : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900'
      }`}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span className="flex-1 truncate">{labelOverride || cmd.label}</span>
      {shortcut && (
        <span className="text-[10px] font-semibold text-slate-400 tabular-nums shrink-0">
          {shortcut}
        </span>
      )}
    </button>
  );
}

export function DirectoryContextMenu({
  state,
  commands,
  hasFolderTarget,
  hasVisibleItems,
  onSelectAll,
  onClose,
}: DirectoryContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: state.x,
    top: state.y,
  });

  // 실제 메뉴 크기를 측정해 화면 오른쪽·아래쪽으로 넘치지 않도록 좌표를 보정합니다.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - rect.width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.height - VIEWPORT_MARGIN);
    setPos({
      left: Math.min(Math.max(VIEWPORT_MARGIN, state.x), maxLeft),
      top: Math.min(Math.max(VIEWPORT_MARGIN, state.y), maxTop),
    });
  }, [state.x, state.y, state.kind, hasFolderTarget, commands.markSold.enabled]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onCloseRef.current();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    const handleDismiss = () => onCloseRef.current();

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleDismiss, true);
    window.addEventListener('resize', handleDismiss);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleDismiss, true);
      window.removeEventListener('resize', handleDismiss);
    };
  }, []);

  if (typeof document === 'undefined') return null;

  const menu = (
    <div
      ref={menuRef}
      role="menu"
      aria-label="디렉토리 작업 메뉴"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[90] w-52 py-1.5 rounded-xl border border-slate-200 bg-white shadow-xl"
    >
      {state.kind === 'item' ? (
        <>
          {commands.open.enabled && (
            <>
              <MenuButton cmd={commands.open} shortcut="Enter" onClose={onClose} />
              <div className="my-1 border-t border-slate-100" />
            </>
          )}
          <MenuButton cmd={commands.cut} shortcut="Ctrl+X" onClose={onClose} />
          <MenuButton cmd={commands.paste} shortcut="Ctrl+V" onClose={onClose} />
          <MenuButton cmd={commands.move} onClose={onClose} />
          <div className="my-1 border-t border-slate-100" />
          <MenuButton cmd={commands.rename} shortcut="F2" onClose={onClose} />
          {commands.markSold.enabled && (
            <MenuButton cmd={commands.markSold} onClose={onClose} />
          )}
          {hasFolderTarget && (
            <>
              <MenuButton cmd={commands.setActive} onClose={onClose} />
              <MenuButton
                cmd={commands.folderSettings}
                labelOverride="폴더 코드 설정"
                onClose={onClose}
              />
            </>
          )}
          <div className="my-1 border-t border-slate-100" />
          <MenuButton cmd={commands.delete} shortcut="Del" onClose={onClose} />
        </>
      ) : (
        <>
          <MenuButton cmd={commands.newFolder} onClose={onClose} />
          <MenuButton cmd={commands.paste} shortcut="Ctrl+V" onClose={onClose} />
          <div className="my-1 border-t border-slate-100" />
          <button
            type="button"
            role="menuitem"
            disabled={!hasVisibleItems}
            onClick={() => {
              onClose();
              onSelectAll();
            }}
            className="w-full min-h-9 px-3 flex items-center gap-2.5 text-left text-xs font-bold text-slate-700 hover:bg-slate-50 hover:text-slate-900 disabled:text-slate-300 disabled:hover:bg-transparent transition cursor-pointer disabled:cursor-default"
          >
            <CheckSquare className="w-3.5 h-3.5 shrink-0" />
            <span className="flex-1 truncate">전체 선택</span>
            <span className="text-[10px] font-semibold text-slate-400 shrink-0">Ctrl+A</span>
          </button>
          {hasFolderTarget && (
            <>
              <div className="my-1 border-t border-slate-100" />
              <MenuButton cmd={commands.setActive} onClose={onClose} />
              <MenuButton
                cmd={commands.folderSettings}
                labelOverride="폴더 코드 설정"
                onClose={onClose}
              />
            </>
          )}
          {!hasFolderTarget && (
            <>
              <div className="my-1 border-t border-slate-100" />
              <MenuButton
                cmd={commands.folderSettings}
                labelOverride="품번 규칙 설정"
                onClose={onClose}
              />
            </>
          )}
        </>
      )}
    </div>
  );

  return createPortal(menu, document.body);
}
