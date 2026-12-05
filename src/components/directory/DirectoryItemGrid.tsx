/**
 * [src/components/directory/DirectoryItemGrid.tsx]
 * 가운데 목록: 큰 아이콘 타일 보기 (자세히 보기는 DirectoryDetailsList로 위임)
 *
 * 왜 이렇게 짰는가:
 * - 상품 타일은 정면 대표 썸네일(3:4) + 상품명 2줄 + 하단 2줄(판매가·마켓 점 / 관리품번 단독)로
 *   분리해 좁은 타일에서도 품번과 판매가가 절대 잘리지 않게 합니다.
 * - 썸네일은 loading="lazy" + decoding="async"로 화면 밖 이미지는 내려받지 않습니다.
 * - 모바일(lg 미만)은 항상 2열 썸네일 그리드로 고정합니다.
 */

import { Check, Folder, ImageOff, Pin } from 'lucide-react';
import type { ProductFolder, ProductItem } from '../../../shared/types';
import { DirectoryDetailsList } from './DirectoryDetailsList';
import { MarketDots } from './DirectoryMarketDots';
import { bindFolderDropEvents, bindItemEvents, bindThumbClick, type DirItemEvents } from './directoryItemEvents';
import { folderKey, formatPrice, productKey, type DirSortDir, type DirSortKey, type DirViewStyle } from './directoryModel';

export interface DirectoryItemGridProps {
  folders: ProductFolder[];
  products: ProductItem[];
  viewStyle: DirViewStyle;
  compact: boolean;
  selected: Set<string>;
  cutKeys: Set<string>;
  selectionMode: boolean;
  activeFolderId: number | null;
  folderCounts: Map<number | null, number>;
  dropHoverKey: string | null;
  sortKey: DirSortKey;
  sortDir: DirSortDir;
  onSortHeader: (key: DirSortKey) => void;
  events: DirItemEvents;
}

function SelectionMark({ visible, checked }: { visible: boolean; checked: boolean }) {
  if (!visible) return null;
  return (
    <span
      className={`absolute top-1.5 left-1.5 z-10 w-5 h-5 rounded-full border inline-flex items-center justify-center ${
        checked ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-white/90 border-slate-300 text-transparent'
      }`}
    >
      <Check className="w-3 h-3" />
    </span>
  );
}

export function DirectoryItemGrid(props: DirectoryItemGridProps) {
  const { folders, products, viewStyle, compact, selected, cutKeys, selectionMode, activeFolderId, folderCounts, dropHoverKey, events } = props;

  if (viewStyle === 'details' && !compact) {
    return <DirectoryDetailsList {...props} />;
  }

  const tileClass = (key: string, dropHover = false) =>
    `group relative rounded-xl border p-1.5 sm:p-2 select-none [-webkit-touch-callout:none] transition ${
      dropHover
        ? 'border-emerald-600 bg-emerald-50 ring-2 ring-emerald-600/30'
        : selected.has(key)
          ? 'border-emerald-600 bg-emerald-50/60 ring-1 ring-emerald-600/30'
          : 'border-transparent hover:bg-slate-50 hover:border-slate-200'
    } ${cutKeys.has(key) ? 'opacity-50' : ''}`;

  return (
    <div role="listbox" aria-multiselectable="true" className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-[repeat(auto-fill,minmax(146px,1fr))] gap-2 pb-10">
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
            className={`${tileClass(key, dropHoverKey === key)} cursor-default`}
            title={folder.name}
          >
            <SelectionMark visible={selectionMode} checked={selected.has(key)} />
            <div className="aspect-[3/4] w-full rounded-lg bg-slate-50 border border-slate-100 flex flex-col items-center justify-center gap-1.5">
              <Folder className="w-12 h-12 text-slate-400" strokeWidth={1.25} />
              <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                상품 {(folderCounts.get(folder.id) || 0).toLocaleString()}
              </span>
            </div>
            <div className="mt-1.5 flex items-center gap-1 min-w-0">
              <span className="text-xs font-bold text-slate-900 truncate">{folder.name}</span>
              {activeFolderId === folder.id && <Pin className="w-3 h-3 text-emerald-600 shrink-0" aria-label="작업 폴더" />}
            </div>
            <div className="mt-0.5 h-4 flex items-center">
              {folder.code ? (
                <span className="px-1.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px] font-bold leading-4">{folder.code}</span>
              ) : (
                <span className="text-[10px] text-slate-400">코드 없음</span>
              )}
            </div>
          </div>
        );
      })}

      {products.map((p) => {
        const key = productKey(p.id);
        return (
          <div key={key} data-dir-key={key} role="option" aria-selected={selected.has(key)} {...bindItemEvents(key, events)} className={`${tileClass(key)} cursor-default`}>
            <SelectionMark visible={selectionMode} checked={selected.has(key)} />
            <div
              {...bindThumbClick(key, events)}
              title="클릭하여 선택 · 더블클릭하여 상세 편집"
              className="aspect-[3/4] w-full rounded-lg overflow-hidden bg-slate-100 border border-slate-200 cursor-default"
            >
              {p.thumbnailUrl ? (
                <img src={p.thumbnailUrl} alt={p.productName} loading="lazy" decoding="async" draggable={false} className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-slate-300">
                  <ImageOff className="w-6 h-6" />
                </div>
              )}
            </div>
            <div className="mt-1.5 text-xs font-bold text-slate-900 leading-snug line-clamp-2 min-h-8 break-all">
              {p.productName || '이름 없는 상품'}
            </div>
            <div className="mt-1 flex items-center justify-between gap-1">
              <span className="text-xs font-extrabold text-slate-900 whitespace-nowrap tabular-nums">
                {formatPrice(p.salePrice)}
              </span>
              <MarketDots product={p} />
            </div>
            <div
              className="mt-0.5 text-[11px] font-mono text-slate-500 truncate tabular-nums"
              title={p.productCode || `#${p.seqNum}`}
            >
              {p.productCode || `#${p.seqNum}`}
            </div>
          </div>
        );
      })}
    </div>
  );
}
