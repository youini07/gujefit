/**
 * [src/components/directory/DirectoryToolbar.tsx]
 * 탐색기 툴바: 새 폴더(유일한 초록 메인 버튼) + 회색 보조 버튼 + 정렬 · 보기 · 세부 정보 토글 · 더보기
 *
 * 왜 이렇게 배치했는가 (버튼 과밀 방지):
 * - 메인 행동은 '새 폴더' 하나만 초록 솔리드로 두고, 나머지는 아이콘 + 짧은 글자 회색 버튼입니다.
 * - display 유틸리티(inline-flex / hidden)를 공통 스타일에서 분리해 반응형 충돌을 없앴습니다.
 * - 화면이 좁아지면 잘라내기~삭제(md 미만), 작업 폴더·폴더 설정(xl 미만)을 '더보기'로 접어 넣고,
 *   xl 이상에서는 더보기(...)를 완전히 숨기고 우측 세부 정보 패널 토글을 표시합니다.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpDown, Check, Ellipsis, LayoutGrid, List, PanelRight } from 'lucide-react';
import type { DirCommand, DirCommandMap } from './directoryCommands';
import { SORT_LABELS, type DirSortDir, type DirSortKey, type DirViewStyle } from './directoryModel';

interface DirectoryToolbarProps {
  commands: DirCommandMap;
  sortKey: DirSortKey;
  sortDir: DirSortDir;
  onSortKey: (key: DirSortKey) => void;
  onSortDir: (dir: DirSortDir) => void;
  viewStyle: DirViewStyle;
  onViewStyle: (style: DirViewStyle) => void;
  detailsOpen: boolean;
  onToggleDetails: () => void;
}

/** display(inline-flex/hidden)는 호출부에서 지정해 hidden md:inline-flex 등과 충돌하지 않게 합니다. */
const TOOL_BTN_BASE =
  'h-9 lg:h-8 px-2 rounded-lg items-center justify-center gap-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent whitespace-nowrap shrink-0 transition cursor-pointer disabled:cursor-default';

/** 버튼을 누르면 아래로 펼쳐지는 작은 메뉴. 바깥 클릭·ESC로 닫힙니다. */
function ToolbarDropdown({
  label,
  icon,
  align = 'left',
  className = '',
  children,
}: {
  label: ReactNode;
  icon: ReactNode;
  align?: 'left' | 'right';
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className={`relative shrink-0 ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={`inline-flex ${TOOL_BTN_BASE}`}
      >
        {icon}
        {label}
      </button>
      {open && (
        <div
          role="menu"
          className={`absolute top-full mt-1 z-30 w-48 py-1 rounded-xl border border-slate-200 bg-white shadow-lg ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

function MenuRow({
  active,
  disabled,
  danger,
  icon,
  label,
  displayClass = 'flex',
  onClick,
}: {
  active?: boolean;
  disabled?: boolean;
  danger?: boolean;
  icon?: ReactNode;
  label: string;
  displayClass?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={`${displayClass} w-full min-h-9 px-3 items-center gap-2 text-left text-xs font-bold transition cursor-pointer disabled:text-slate-300 disabled:cursor-default ${
        danger ? 'text-rose-600 hover:bg-rose-50' : 'text-slate-700 hover:bg-slate-50'
      }`}
    >
      <span className="w-4 h-4 inline-flex items-center justify-center shrink-0">{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {active && <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
    </button>
  );
}

function CommandButton({
  cmd,
  displayClass = 'inline-flex',
}: {
  cmd: DirCommand;
  displayClass?: string;
}) {
  const Icon = cmd.icon;
  return (
    <button
      type="button"
      onClick={cmd.run}
      disabled={!cmd.enabled}
      title={cmd.label}
      aria-label={cmd.label}
      className={`${displayClass} ${TOOL_BTN_BASE} ${cmd.danger && cmd.enabled ? 'text-rose-600 hover:bg-rose-50' : ''}`}
    >
      <Icon className="w-4 h-4 shrink-0" />
      <span className="hidden lg:inline">{cmd.label}</span>
    </button>
  );
}

export function DirectoryToolbar({
  commands,
  sortKey,
  sortDir,
  onSortKey,
  onSortDir,
  viewStyle,
  onViewStyle,
  detailsOpen,
  onToggleDetails,
}: DirectoryToolbarProps) {
  const NewFolderIcon = commands.newFolder.icon;
  const editGroup = [commands.cut, commands.paste, commands.rename, commands.delete];
  const folderGroup = [commands.setActive, commands.folderSettings];

  return (
    <div className="flex items-center gap-1 px-2.5 py-1.5 border-b border-slate-200 bg-slate-50/60">
      <button
        type="button"
        onClick={commands.newFolder.run}
        disabled={!commands.newFolder.enabled}
        title={commands.newFolder.enabled ? '새 폴더' : '이 위치에는 폴더를 만들 수 없습니다'}
        className="h-9 lg:h-8 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 shadow-2xs transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <NewFolderIcon className="w-4 h-4 shrink-0" />
        <span>새 폴더</span>
      </button>

      <span className="hidden md:block w-px h-4 bg-slate-200 mx-0.5 shrink-0" />
      {editGroup.map((cmd) => (
        <CommandButton key={cmd.id} cmd={cmd} displayClass="hidden md:inline-flex" />
      ))}
      <span className="w-px h-4 bg-slate-200 mx-0.5 shrink-0" />

      <ToolbarDropdown label={<span className="hidden sm:inline">정렬</span>} icon={<ArrowUpDown className="w-4 h-4 shrink-0" />}>
        {(close) => (
          <>
            {(Object.keys(SORT_LABELS) as DirSortKey[]).map((key) => (
              <MenuRow key={key} label={SORT_LABELS[key]} active={sortKey === key} onClick={() => { onSortKey(key); close(); }} />
            ))}
            <div className="my-1 border-t border-slate-100" />
            <MenuRow label="오름차순" active={sortDir === 'asc'} onClick={() => { onSortDir('asc'); close(); }} />
            <MenuRow label="내림차순" active={sortDir === 'desc'} onClick={() => { onSortDir('desc'); close(); }} />
          </>
        )}
      </ToolbarDropdown>

      <ToolbarDropdown
        className="hidden lg:block"
        label={<span>보기</span>}
        icon={viewStyle === 'icons' ? <LayoutGrid className="w-4 h-4 shrink-0" /> : <List className="w-4 h-4 shrink-0" />}
      >
        {(close) => (
          <>
            <MenuRow icon={<LayoutGrid className="w-4 h-4" />} label="큰 아이콘" active={viewStyle === 'icons'} onClick={() => { onViewStyle('icons'); close(); }} />
            <MenuRow icon={<List className="w-4 h-4" />} label="자세히" active={viewStyle === 'details'} onClick={() => { onViewStyle('details'); close(); }} />
          </>
        )}
      </ToolbarDropdown>

      <div className="flex-1" />

      {folderGroup.map((cmd) => (
        <CommandButton key={cmd.id} cmd={cmd} displayClass="hidden xl:inline-flex" />
      ))}

      <span className="hidden xl:block w-px h-4 bg-slate-200 mx-0.5 shrink-0" />
      <button
        type="button"
        onClick={onToggleDetails}
        aria-pressed={detailsOpen}
        title={detailsOpen ? '세부 정보 패널 숨기기' : '세부 정보 패널 표시'}
        className={`hidden xl:inline-flex ${TOOL_BTN_BASE} ${
          detailsOpen ? 'bg-slate-200/80 text-slate-900 hover:bg-slate-200' : ''
        }`}
      >
        <PanelRight className="w-4 h-4 shrink-0" />
        <span>세부 정보</span>
      </button>

      <ToolbarDropdown
        className="xl:hidden"
        align="right"
        label={<span className="sr-only">더보기</span>}
        icon={<Ellipsis className="w-4 h-4 shrink-0" />}
      >
        {(close) => (
          <>
            {editGroup.map((cmd) => {
              const Icon = cmd.icon;
              return (
                <MenuRow
                  key={cmd.id}
                  displayClass="flex md:hidden"
                  icon={<Icon className="w-4 h-4" />}
                  label={cmd.label}
                  danger={cmd.danger}
                  disabled={!cmd.enabled}
                  onClick={() => { close(); cmd.run(); }}
                />
              );
            })}
            {folderGroup.map((cmd) => {
              const Icon = cmd.icon;
              return (
                <MenuRow
                  key={cmd.id}
                  icon={<Icon className="w-4 h-4" />}
                  label={cmd.label}
                  disabled={!cmd.enabled}
                  onClick={() => { close(); cmd.run(); }}
                />
              );
            })}
          </>
        )}
      </ToolbarDropdown>
    </div>
  );
}
