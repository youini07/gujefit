/**
 * [src/components/directory/FolderTree.tsx]
 * 왼쪽 폴더 트리 (내 폴더 · 미분류 · 전체 상품 · 사용자 폴더 펼침/접힘)
 *
 * 왜 이렇게 짰는가:
 * - 재귀 컴포넌트 대신 "펼쳐진 폴더만 깊이 우선으로 평탄화한 행 목록"을 그려
 *   폴더가 많아도 렌더 비용이 펼친 만큼만 들도록 했습니다.
 * - 내 폴더·미분류·개별 폴더 행은 드래그 놓기 대상이고, 평면 모아보기인 '전체 상품'은
 *   놓기 혼선을 막기 위해 드롭 대상에서 제외했습니다.
 */

import type { DragEvent, ReactNode } from 'react';
import { ChevronRight, Folder, FolderOpen, Home, Inbox, Layers, Pin } from 'lucide-react';
import type { DirLocation, FolderIndex } from './directoryModel';
import type { ProductFolder } from '../../../shared/types';

interface FolderTreeProps {
  index: FolderIndex;
  counts: Map<number | null, number>;
  totalCount: number;
  location: DirLocation;
  activeFolderId: number | null;
  expanded: Set<number>;
  loading: boolean;
  dropHoverKey: string | null;
  onToggle: (id: number) => void;
  onNavigate: (loc: DirLocation) => void;
  onNodeDragOver: (hoverKey: string, folderId: number | null, e: DragEvent) => void;
  onNodeDrop: (folderId: number | null, e: DragEvent) => void;
}

function visibleRows(index: FolderIndex, expanded: Set<number>) {
  const rows: Array<{ folder: ProductFolder; depth: number; hasChildren: boolean }> = [];
  const seen = new Set<number>();
  const walk = (parentId: number | null, depth: number) => {
    for (const f of index.childrenByParent.get(parentId) || []) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      const hasChildren = (index.childrenByParent.get(f.id) || []).length > 0;
      rows.push({ folder: f, depth, hasChildren });
      if (hasChildren && expanded.has(f.id)) walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

export function FolderTree({
  index,
  counts,
  totalCount,
  location,
  activeFolderId,
  expanded,
  loading,
  dropHoverKey,
  onToggle,
  onNavigate,
  onNodeDragOver,
  onNodeDrop,
}: FolderTreeProps) {
  const rows = visibleRows(index, expanded);

  const rowClass = (current: boolean, hover: boolean) =>
    `group w-full h-8 pr-2 rounded-lg flex items-center gap-1.5 text-left text-xs transition cursor-pointer ${
      hover
        ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/40'
        : current
          ? 'bg-slate-200/70 text-slate-900 font-extrabold'
          : 'text-slate-700 font-semibold hover:bg-slate-100'
    }`;

  const fixedNode = (
    key: 'root' | 'unfiled' | 'all',
    label: string,
    icon: ReactNode,
    opts?: { count?: number; droppable?: boolean }
  ) => {
    const hoverKey = `tree:${key}`;
    const droppable = Boolean(opts?.droppable);
    return (
      <button
        type="button"
        onClick={() => onNavigate({ kind: key })}
        onDragOver={droppable ? (e) => onNodeDragOver(hoverKey, null, e) : undefined}
        onDrop={droppable ? (e) => onNodeDrop(null, e) : undefined}
        className={`${rowClass(location.kind === key, droppable && dropHoverKey === hoverKey)} pl-2`}
      >
        {icon}
        <span className="flex-1 truncate">{label}</span>
        {opts?.count !== undefined && (
          <span className="text-[11px] font-semibold text-slate-400 tabular-nums">
            {opts.count.toLocaleString()}
          </span>
        )}
      </button>
    );
  };

  return (
    <nav aria-label="폴더 트리" className="h-full overflow-y-auto p-1.5 space-y-0.5">
      {fixedNode('root', '내 폴더', <Home className="w-4 h-4 text-slate-500 shrink-0" />, {
        droppable: true,
      })}
      {fixedNode('unfiled', '미분류', <Inbox className="w-4 h-4 text-slate-500 shrink-0" />, {
        count: counts.get(null) || 0,
        droppable: true,
      })}
      {fixedNode('all', '전체 상품', <Layers className="w-4 h-4 text-slate-500 shrink-0" />, {
        count: totalCount,
        droppable: false,
      })}

      <div className="pt-2.5 pb-1 px-2 text-[11px] font-bold text-slate-400">폴더</div>
      {rows.length === 0 && (
        <p className="px-2 py-1.5 text-xs text-slate-400">{loading ? '불러오는 중' : '아직 만든 폴더가 없습니다'}</p>
      )}
      {rows.map(({ folder, depth, hasChildren }) => {
        const current = location.kind === 'folder' && location.id === folder.id;
        const isOpen = expanded.has(folder.id);
        const hoverKey = `tree:f${folder.id}`;
        const FolderIcon = current || isOpen ? FolderOpen : Folder;
        return (
          <div
            key={folder.id}
            role="button"
            tabIndex={-1}
            onClick={() => onNavigate({ kind: 'folder', id: folder.id })}
            onDragOver={(e) => onNodeDragOver(hoverKey, folder.id, e)}
            onDrop={(e) => onNodeDrop(folder.id, e)}
            style={{ paddingLeft: 4 + depth * 12 }}
            className={rowClass(current, dropHoverKey === hoverKey)}
            title={folder.code ? `${folder.name} (코드 ${folder.code})` : folder.name}
          >
            <button
              type="button"
              aria-label={isOpen ? '접기' : '펼치기'}
              onClick={(e) => {
                e.stopPropagation();
                if (hasChildren) onToggle(folder.id);
              }}
              className={`w-5 h-5 rounded inline-flex items-center justify-center shrink-0 ${
                hasChildren ? 'text-slate-400 hover:bg-slate-200 hover:text-slate-700 cursor-pointer' : 'invisible'
              }`}
            >
              <ChevronRight className={`w-3.5 h-3.5 transition ${isOpen ? 'rotate-90' : ''}`} />
            </button>
            <FolderIcon className="w-4 h-4 text-slate-500 shrink-0" />
            <span className="flex-1 truncate">{folder.name}</span>
            {activeFolderId === folder.id && (
              <Pin className="w-3 h-3 text-emerald-600 shrink-0" aria-label="작업 폴더" />
            )}
            <span className="text-[11px] font-semibold text-slate-400 tabular-nums">
              {(counts.get(folder.id) || 0).toLocaleString()}
            </span>
          </div>
        );
      })}
    </nav>
  );
}
