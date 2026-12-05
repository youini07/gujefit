/**
 * [src/components/directory/DirectoryDetailsList.tsx]
 * 가운데 목록: 자세히 보기 (이름 · 관리품번 · 판매가 · 등록 채널 · 수정한 날짜)
 *
 * 왜 이렇게 짰는가:
 * - 윈도우 탐색기 '자세히' 보기처럼 열 머리글을 눌러 정렬하고, 같은 열을 다시 누르면 방향이 바뀝니다.
 * - <table> 대신 CSS grid 행을 써서 큰 아이콘 보기와 같은 이벤트 바인딩(클릭·드래그·우클릭)을
 *   그대로 재사용합니다. 등록 채널 열은 정렬 기준이 아니므로 머리글을 버튼으로 만들지 않습니다.
 */

import { ArrowDown, ArrowUp, Folder, ImageOff, Pin } from 'lucide-react';
import type { DirectoryItemGridProps } from './DirectoryItemGrid';
import { MarketDots } from './DirectoryMarketDots';
import { bindFolderDropEvents, bindItemEvents, bindThumbClick } from './directoryItemEvents';
import { folderKey, formatDateTime, formatPrice, productKey, type DirSortKey } from './directoryModel';

const ROW_GRID = 'grid grid-cols-[minmax(0,1fr)_120px_96px_64px_128px] items-center gap-3';

const COLUMNS: Array<{ key: DirSortKey | null; label: string; align?: 'right' }> = [
  { key: 'name', label: '이름' },
  { key: 'code', label: '관리품번' },
  { key: 'price', label: '판매가', align: 'right' },
  { key: null, label: '등록 채널' },
  { key: 'updated', label: '수정한 날짜' },
];

export function DirectoryDetailsList({
  folders,
  products,
  selected,
  cutKeys,
  activeFolderId,
  folderCounts,
  dropHoverKey,
  sortKey,
  sortDir,
  onSortHeader,
  events,
}: DirectoryItemGridProps) {
  const rowClass = (key: string, dropHover = false) =>
    `${ROW_GRID} h-10 px-2 rounded-lg border text-xs select-none cursor-default transition ${
      dropHover
        ? 'border-emerald-600 bg-emerald-50'
        : selected.has(key)
          ? 'border-emerald-600/40 bg-emerald-50/70'
          : 'border-transparent hover:bg-slate-50'
    } ${cutKeys.has(key) ? 'opacity-50' : ''}`;

  return (
    <div role="listbox" aria-multiselectable="true" className="min-w-[640px]">
      <div className={`${ROW_GRID} sticky top-0 z-10 h-9 px-2 bg-white border-b border-slate-200 text-[11px] font-bold text-slate-500`}>
        {COLUMNS.map((col) => {
          const active = col.key !== null && col.key === sortKey;
          const SortIcon = sortDir === 'asc' ? ArrowUp : ArrowDown;
          if (col.key === null) {
            return <span key={col.label} className="whitespace-nowrap">{col.label}</span>;
          }
          const key = col.key;
          return (
            <button
              key={col.label}
              type="button"
              onClick={() => onSortHeader(key)}
              className={`h-full inline-flex items-center gap-1 whitespace-nowrap hover:text-slate-900 transition cursor-pointer ${
                col.align === 'right' ? 'justify-end' : ''
              } ${active ? 'text-slate-900' : ''}`}
            >
              {col.label}
              {active && <SortIcon className="w-3 h-3 shrink-0" />}
            </button>
          );
        })}
      </div>

      <div className="pt-1 pb-10 space-y-px">
        {folders.map((folder) => {
          const key = folderKey(folder.id);
          return (
            <div
              key={key}
              data-dir-key={key}
              role="option"
              aria-selected={selected.has(key)}
              {...bindItemEvents(key, events)}
              {...bindFolderDropEvents(folder.id, events)}
              className={rowClass(key, dropHoverKey === key)}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Folder className="w-4 h-4 text-slate-400 shrink-0" />
                <span className="font-bold text-slate-900 truncate">{folder.name}</span>
                {activeFolderId === folder.id && <Pin className="w-3 h-3 text-emerald-600 shrink-0" aria-label="작업 폴더" />}
                <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                  {(folderCounts.get(folder.id) || 0).toLocaleString()}개
                </span>
              </span>
              <span className="font-mono text-slate-600 truncate">{folder.code ? `코드 ${folder.code}` : '-'}</span>
              <span className="text-right text-slate-400">-</span>
              <span className="text-slate-400">파일 폴더</span>
              <span className="text-slate-500 tabular-nums whitespace-nowrap">{formatDateTime(folder.updatedAt)}</span>
            </div>
          );
        })}

        {products.map((p) => {
          const key = productKey(p.id);
          return (
            <div key={key} data-dir-key={key} role="option" aria-selected={selected.has(key)} {...bindItemEvents(key, events)} className={rowClass(key)}>
              <span className="flex items-center gap-2 min-w-0">
                <span
                  {...bindThumbClick(key, events)}
                  title="클릭하여 선택 · 더블클릭하여 상세 편집"
                  className="w-6 h-8 rounded overflow-hidden bg-slate-100 border border-slate-200 shrink-0 cursor-default inline-flex items-center justify-center"
                >
                  {p.thumbnailUrl ? (
                    <img src={p.thumbnailUrl} alt="" loading="lazy" decoding="async" draggable={false} className="w-full h-full object-cover" />
                  ) : (
                    <ImageOff className="w-3 h-3 text-slate-300" />
                  )}
                </span>
                <span className="font-semibold text-slate-900 truncate">{p.productName || '이름 없는 상품'}</span>
              </span>
              <span className="font-mono text-slate-600 truncate">{p.productCode || `#${p.seqNum}`}</span>
              <span className="text-right font-bold text-slate-700 tabular-nums whitespace-nowrap">{formatPrice(p.salePrice)}</span>
              <span>
                <MarketDots product={p} />
              </span>
              <span className="text-slate-500 tabular-nums whitespace-nowrap">{formatDateTime(p.updatedAt)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
