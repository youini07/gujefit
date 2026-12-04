/**
 * [src/components/directory/DirectoryDetailsPanel.tsx]
 * 탐색기 오른쪽 세부 정보 패널 (xl 이상 표시)
 *
 * 왜 분리했는가:
 * - 단일 폴더 · 단일 상품 · 다중 선택 · 현재 위치 요약 4가지 상태를 한 파일에 모아
 *   메인 DirectoryView가 레이아웃과 상태 조율에만 집중하도록 했습니다.
 * - 메인 초록 버튼은 툴바의 '새 폴더' 하나만 유지하므로, 패널 안 실행 버튼은
 *   어두운 버튼(bg-slate-900)과 흰 테두리 보조 버튼만 사용합니다.
 */

import {
  CheckCircle2,
  Edit3,
  Folder,
  FolderOpen,
  Home,
  ImageOff,
  Inbox,
  Layers,
  Pin,
  PinOff,
  Settings2,
  Trash2,
} from 'lucide-react';
import type { ProductCodeSettings, ProductFolder, ProductItem } from '../../../shared/types';
import {
  buildFolderCodePrefix,
  buildFolderPath,
  formatFolderPathLabel,
  previewNextProductCode,
} from '../../../shared/productCodeRules';
import { MarketLogo, MARKET_LOGO_META } from '../MarketLogo';
import { isProductRegisteredOnChannel, WORKSPACE_CHANNELS } from '../WorkspaceChannelBar';
import { BTN_SECONDARY } from './directoryActions';
import type { DirCommandMap } from './directoryCommands';
import {
  formatDateTime,
  formatPrice,
  isMarketRegistered,
  productFolderId,
  splitItemKeys,
  type DirLocation,
  type FolderIndex,
} from './directoryModel';

interface DirectoryDetailsPanelProps {
  location: DirLocation;
  selected: Set<string>;
  folders: ProductFolder[];
  folderIndex: FolderIndex;
  folderCounts: Map<number | null, number>;
  allProducts: ProductItem[];
  productsById: Map<number, ProductItem>;
  totalVisibleProducts: number;
  settings: ProductCodeSettings;
  activeFolderId: number | null;
  takenCodes: Set<string>;
  commands: DirCommandMap;
  onEditProduct: (product: ProductItem) => void;
  onOpenFolder: (folderId: number) => void;
  onRequestMarkSold?: (product: ProductItem) => void;
}

const STATUS_LABELS: Record<ProductItem['status'], string> = {
  onsale: '판매중',
  reserved: '예약중',
  sold: '판매완료',
};

const PANEL_CLASS =
  'hidden xl:flex flex-col w-64 shrink-0 border-l border-slate-200 bg-white overflow-y-auto p-3.5';

function MetaRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-3 py-2 text-xs">
      <dt className="text-slate-500 shrink-0">{label}</dt>
      <dd
        className={`text-right text-slate-900 font-bold break-all ${
          mono ? 'font-mono tabular-nums' : 'tabular-nums'
        }`}
      >
        {value}
      </dd>
    </div>
  );
}

function FolderSummaryContent({
  folder,
  folders,
  folderIndex,
  folderCounts,
  settings,
  activeFolderId,
  takenCodes,
  commands,
  showOpenButton,
  onOpenFolder,
}: {
  folder: ProductFolder;
  folders: ProductFolder[];
  folderIndex: FolderIndex;
  folderCounts: Map<number | null, number>;
  settings: ProductCodeSettings;
  activeFolderId: number | null;
  takenCodes: Set<string>;
  commands: DirCommandMap;
  showOpenButton: boolean;
  onOpenFolder: (folderId: number) => void;
}) {
  const path = buildFolderPath(folders, folder.id);
  const prefix = buildFolderCodePrefix(path, settings);
  const nextCode = previewNextProductCode(folders, folder.id, settings, takenCodes).code;
  const childCount = (folderIndex.childrenByParent.get(folder.id) || []).length;
  const productCount = folderCounts.get(folder.id) || 0;
  const isActive = activeFolderId === folder.id;

  return (
    <div className="space-y-4">
      <div className="flex flex-col items-center text-center pt-2 pb-1">
        <div className="w-16 h-16 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-center mb-2.5">
          <FolderOpen className="w-8 h-8 text-slate-500" strokeWidth={1.5} />
        </div>
        <div className="text-sm font-extrabold text-slate-900 break-all">{folder.name}</div>
        <div className="text-[11px] text-slate-500 mt-0.5 break-all">
          {formatFolderPathLabel(folders, folder.id)}
        </div>
        {isActive && (
          <span className="mt-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold">
            <Pin className="w-3 h-3 shrink-0" />
            <span>현재 작업 폴더</span>
          </span>
        )}
      </div>

      <dl className="divide-y divide-slate-100 border-t border-b border-slate-100">
        <MetaRow label="직속 상품" value={`${productCount.toLocaleString()}개`} />
        <MetaRow label="하위 폴더" value={`${childCount.toLocaleString()}개`} />
        <MetaRow label="폴더 코드" value={folder.code || '없음'} mono={Boolean(folder.code)} />
        {prefix && <MetaRow label="코드 조합" value={prefix} mono />}
        <MetaRow
          label="다음 발급 품번"
          value={nextCode || '자동 품번 없음'}
          mono={Boolean(nextCode)}
        />
        <MetaRow label="수정한 날짜" value={formatDateTime(folder.updatedAt)} />
      </dl>

      <div className="flex flex-col gap-2">
        {showOpenButton && (
          <button
            type="button"
            onClick={() => onOpenFolder(folder.id)}
            className="w-full h-9 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
          >
            <Folder className="w-3.5 h-3.5 shrink-0" />
            <span>폴더 열기</span>
          </button>
        )}
        {commands.setActive.enabled && (
          <button
            type="button"
            onClick={commands.setActive.run}
            className={`${BTN_SECONDARY} w-full`}
          >
            {isActive ? (
              <>
                <PinOff className="w-3.5 h-3.5 shrink-0" />
                <span>작업 폴더 해제</span>
              </>
            ) : (
              <>
                <Pin className="w-3.5 h-3.5 shrink-0" />
                <span>작업 폴더로 지정</span>
              </>
            )}
          </button>
        )}
        <button
          type="button"
          onClick={commands.folderSettings.run}
          className={`${BTN_SECONDARY} w-full`}
        >
          <Settings2 className="w-3.5 h-3.5 shrink-0" />
          <span>폴더 · 품번 설정</span>
        </button>
      </div>
    </div>
  );
}

export function DirectoryDetailsPanel({
  location,
  selected,
  folders,
  folderIndex,
  folderCounts,
  allProducts,
  productsById,
  totalVisibleProducts,
  settings,
  activeFolderId,
  takenCodes,
  commands,
  onEditProduct,
  onOpenFolder,
  onRequestMarkSold,
}: DirectoryDetailsPanelProps) {
  const { folderIds, productIds } = splitItemKeys(selected);
  const selectedTotal = folderIds.length + productIds.length;

  // 1) 다중 선택 요약
  if (selectedTotal > 1) {
    const selectedProducts = productIds
      .map((id) => productsById.get(id))
      .filter((p): p is ProductItem => Boolean(p));
    const priceSum = selectedProducts.reduce((sum, p) => sum + (p.salePrice || 0), 0);
    const registeredCount = selectedProducts.filter(isMarketRegistered).length;

    return (
      <aside aria-label="세부 정보" className={`${PANEL_CLASS} space-y-4`}>
        <div className="pt-2">
          <div className="text-xs font-bold text-slate-400">다중 선택</div>
          <div className="text-base font-extrabold text-slate-900 mt-0.5 tabular-nums">
            {selectedTotal.toLocaleString()}개 항목 선택됨
          </div>
        </div>

        <dl className="divide-y divide-slate-100 border-t border-b border-slate-100">
          {folderIds.length > 0 && <MetaRow label="선택한 폴더" value={`${folderIds.length.toLocaleString()}개`} />}
          {productIds.length > 0 && <MetaRow label="선택한 상품" value={`${productIds.length.toLocaleString()}개`} />}
          {selectedProducts.length > 0 && (
            <>
              <MetaRow label="판매가 합계" value={formatPrice(priceSum)} />
              <MetaRow label="마켓 등록 상품" value={`${registeredCount.toLocaleString()}개`} />
            </>
          )}
        </dl>

        <div className="flex flex-col gap-2">
          <button type="button" onClick={commands.cut.run} disabled={!commands.cut.enabled} className={`${BTN_SECONDARY} w-full`}>
            <span>잘라내기</span>
          </button>
          <button type="button" onClick={commands.move.run} disabled={!commands.move.enabled} className={`${BTN_SECONDARY} w-full`}>
            <span>폴더로 이동</span>
          </button>
          <button
            type="button"
            onClick={commands.delete.run}
            disabled={!commands.delete.enabled}
            className="w-full h-9 px-3 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-xs font-bold inline-flex items-center justify-center transition cursor-pointer disabled:opacity-40"
          >
            <span>선택 항목 삭제</span>
          </button>
        </div>
      </aside>
    );
  }

  // 2) 단일 폴더 선택
  if (selectedTotal === 1 && folderIds.length === 1) {
    const folder = folderIndex.byId.get(folderIds[0]);
    if (folder) {
      return (
        <aside aria-label="세부 정보" className={PANEL_CLASS}>
          <FolderSummaryContent
            folder={folder}
            folders={folders}
            folderIndex={folderIndex}
            folderCounts={folderCounts}
            settings={settings}
            activeFolderId={activeFolderId}
            takenCodes={takenCodes}
            commands={commands}
            showOpenButton
            onOpenFolder={onOpenFolder}
          />
        </aside>
      );
    }
  }

  // 3) 단일 상품 선택
  if (selectedTotal === 1 && productIds.length === 1) {
    const product = productsById.get(productIds[0]);
    if (product) {
      const regChannels = WORKSPACE_CHANNELS.filter((ch) => isProductRegisteredOnChannel(product, ch.key));
      const fid = productFolderId(product, folderIndex.byId);
      const historyList = Array.isArray(product.codeHistory) ? product.codeHistory.filter(Boolean) : [];

      return (
        <aside aria-label="세부 정보" className={`${PANEL_CLASS} space-y-3.5`}>
          <button
            type="button"
            onClick={() => onEditProduct(product)}
            title="상세 편집 열기"
            className="aspect-[3/4] w-full rounded-xl overflow-hidden bg-slate-100 border border-slate-200 hover:border-slate-400 transition cursor-pointer shrink-0"
          >
            {product.thumbnailUrl ? (
              <img
                src={product.thumbnailUrl}
                alt={product.productName}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-slate-300">
                <ImageOff className="w-8 h-8" />
              </div>
            )}
          </button>

          <div className="min-w-0">
            <div className="text-sm font-extrabold text-slate-900 leading-snug line-clamp-2 break-all">
              {product.productName || '이름 없는 상품'}
            </div>
            {(product.brand || product.category) && (
              <div className="text-[11px] text-slate-500 mt-1 truncate">
                {[product.brand, product.category].filter(Boolean).join(' · ')}
              </div>
            )}
          </div>

          <dl className="divide-y divide-slate-100 border-t border-b border-slate-100">
            <MetaRow label="관리품번" value={product.productCode || '미지정'} mono={Boolean(product.productCode)} />
            <MetaRow label="제품번호" value={`#${product.seqNum}`} mono />
            <MetaRow label="판매가" value={formatPrice(product.salePrice)} />
            <MetaRow label="상태" value={STATUS_LABELS[product.status] || product.status} />
            <MetaRow
              label="사이즈 · 색상"
              value={[product.size || '-', product.color || ''].filter(Boolean).join(' · ')}
            />
            <MetaRow label="위치" value={formatFolderPathLabel(folders, fid)} />
            <div className="py-2 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-slate-500 shrink-0">등록 채널</dt>
                <dd className="text-slate-700 font-bold tabular-nums">
                  {regChannels.length > 0 ? `${regChannels.length}개` : '미등록'}
                </dd>
              </div>
              {regChannels.length > 0 && (
                <dd className="flex flex-wrap gap-1">
                  {regChannels.map((ch) => (
                    <span
                      key={ch.key}
                      title={`${ch.label} 등록완료`}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold leading-none whitespace-nowrap"
                    >
                      <MarketLogo market={ch.key} size="2xs" />
                      <span>{MARKET_LOGO_META[ch.key].shortLabel}</span>
                    </span>
                  ))}
                </dd>
              )}
            </div>
            {historyList.length > 0 && (
              <MetaRow label="옛 품번" value={historyList.slice(0, 3).join(', ')} mono />
            )}
            <MetaRow label="수정한 날짜" value={formatDateTime(product.updatedAt)} />
          </dl>

          <div className="flex flex-col gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onEditProduct(product)}
              className={
                onRequestMarkSold && (product.status !== 'sold' || regChannels.length > 0)
                  ? `${BTN_SECONDARY} w-full`
                  : 'w-full h-9 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition cursor-pointer shrink-0'
              }
            >
              <Edit3 className="w-3.5 h-3.5 shrink-0" />
              <span>상세 편집 열기</span>
            </button>
            {onRequestMarkSold && product.status !== 'sold' && (
              <button
                type="button"
                onClick={() => onRequestMarkSold(product)}
                className="w-full h-9 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>판매완료 처리</span>
              </button>
            )}
            {onRequestMarkSold && product.status === 'sold' && regChannels.length > 0 && (
              <button
                type="button"
                onClick={() => onRequestMarkSold(product)}
                className="w-full h-9 px-3 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>타 마켓 잔여 삭제 ({regChannels.length})</span>
              </button>
            )}
          </div>
        </aside>
      );
    }
  }

  // 4) 미선택 — 현재 폴더 또는 루트(내 폴더 · 미분류 · 전체 상품) 요약
  if (location.kind === 'folder') {
    const current = folderIndex.byId.get(location.id);
    if (current) {
      return (
        <aside aria-label="세부 정보" className={PANEL_CLASS}>
          <FolderSummaryContent
            folder={current}
            folders={folders}
            folderIndex={folderIndex}
            folderCounts={folderCounts}
            settings={settings}
            activeFolderId={activeFolderId}
            takenCodes={takenCodes}
            commands={commands}
            showOpenButton={false}
            onOpenFolder={onOpenFolder}
          />
        </aside>
      );
    }
  }

  const topFolderCount = (folderIndex.childrenByParent.get(null) || []).length;
  const unfiledCount = folderCounts.get(null) || 0;
  const activeLabel = activeFolderId ? formatFolderPathLabel(folders, activeFolderId) : '미분류';

  const summaryMeta =
    location.kind === 'root'
      ? {
          icon: <Home className="w-7 h-7 text-slate-500" strokeWidth={1.5} />,
          title: '내 폴더',
          subtitle: '최상위 폴더와 미분류 상품',
        }
      : location.kind === 'unfiled'
        ? {
            icon: <Inbox className="w-7 h-7 text-slate-500" strokeWidth={1.5} />,
            title: '미분류',
            subtitle: '폴더에 넣지 않은 상품 목록',
          }
        : {
            icon: <Layers className="w-7 h-7 text-slate-500" strokeWidth={1.5} />,
            title: '전체 상품',
            subtitle: '폴더 구분 없이 모든 상품 모아보기',
          };

  return (
    <aside aria-label="세부 정보" className={`${PANEL_CLASS} space-y-4`}>
      <div className="flex flex-col items-center text-center pt-1.5 pb-1">
        <div className="w-14 h-14 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-center mb-2">
          {summaryMeta.icon}
        </div>
        <div className="text-sm font-extrabold text-slate-900">{summaryMeta.title}</div>
        <div className="text-[11px] text-slate-500 mt-0.5">{summaryMeta.subtitle}</div>
      </div>

      <dl className="divide-y divide-slate-100 border-t border-b border-slate-100">
        {location.kind === 'root' && (
          <>
            <MetaRow label="최상위 폴더" value={`${topFolderCount.toLocaleString()}개`} />
            <MetaRow label="미분류 상품" value={`${unfiledCount.toLocaleString()}개`} />
            <MetaRow label="전체 등록 상품" value={`${allProducts.length.toLocaleString()}개`} />
          </>
        )}
        {location.kind === 'unfiled' && (
          <MetaRow label="미분류 상품" value={`${unfiledCount.toLocaleString()}개`} />
        )}
        {location.kind === 'all' && (
          <>
            <MetaRow label="표시 상품" value={`${totalVisibleProducts.toLocaleString()}개`} />
            <MetaRow label="전체 등록 상품" value={`${allProducts.length.toLocaleString()}개`} />
            <MetaRow label="전체 폴더" value={`${folders.length.toLocaleString()}개`} />
            <MetaRow label="미분류 상품" value={`${unfiledCount.toLocaleString()}개`} />
          </>
        )}
        <MetaRow label="현재 작업 폴더" value={activeLabel} />
        <MetaRow
          label="품번 규칙"
          value={`${settings.serialDigits}자리 · 구분자 ${settings.separator || '없음'}`}
        />
      </dl>

      <div className="flex flex-col gap-2">
        {activeFolderId !== null && commands.setActive.enabled && (
          <button
            type="button"
            onClick={commands.setActive.run}
            className={`${BTN_SECONDARY} w-full`}
          >
            <PinOff className="w-3.5 h-3.5 shrink-0" />
            <span>작업 폴더 해제</span>
          </button>
        )}
        <button
          type="button"
          onClick={commands.folderSettings.run}
          className={`${BTN_SECONDARY} w-full`}
        >
          <Settings2 className="w-3.5 h-3.5 shrink-0" />
          <span>품번 규칙 설정</span>
        </button>
      </div>
    </aside>
  );
}
