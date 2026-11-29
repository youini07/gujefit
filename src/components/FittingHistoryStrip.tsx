import { Check, Clock, Images, RefreshCw, Trash2 } from 'lucide-react';
import type { ProductFittingHistoryItem, ProductItem } from '../../shared/types';

/**
 * [src/components/FittingHistoryStrip.tsx]
 * 상품별 AI 모델 착샷 생성 이력 가로 썸네일 스트립 및 병합·대표 판별 유틸리티
 *
 * 왜 별도 컴포넌트·유틸로 분리하는가:
 * - 기존에 1번 대표로 적용된 착샷을 모달 재오픈 즉시 표시하고, 여러 번 생성한 컷을
 *   비파괴적으로 비교·대표 전환·개별 삭제할 수 있도록 단일 책임 모듈로 관리하기 위함입니다.
 */

export interface FittingHistoryStripProps {
  items: ProductFittingHistoryItem[];
  selectedUrl: string;
  appliedMainUrl: string;
  deletingId: string | null;
  showTrackBadge?: boolean;
  onSelect: (item: ProductFittingHistoryItem) => void;
  onDelete: (item: ProductFittingHistoryItem) => void;
}

/**
 * 현재 상품의 1번 대표사진으로 적용 중인 AI 모델 착샷 URL을 반환합니다.
 * - 일반 원본/누끼가 1번 대표일 경우 빈 문자열을 반환해 대표 배지 오표시를 방지합니다.
 */
export function getAppliedMainFittingUrl(product: ProductItem): string {
  if (product.images[0]?.role === 'ai_fitting' && product.images[0].url) {
    return product.images[0].url;
  }
  return product.images.find((im) => im.role === 'ai_fitting' && im.isMain)?.url || '';
}

/**
 * DB에 저장된 `product.fittingHistory`와 이력 기능 도입 이전 레거시 `product.images(role === 'ai_fitting')`를
 * `imageUrl` 기준으로 중복 없이 병합합니다.
 * - 메타데이터가 풍부한 `fittingHistory` 항목을 우선 보존하고, 누락된 기존 1번 착샷만 백필합니다.
 */
export function buildMergedFittingHistory(product: ProductItem): ProductFittingHistoryItem[] {
  const orderedUrls: string[] = [];
  const byUrl = new Map<string, ProductFittingHistoryItem>();

  for (const raw of product.fittingHistory || []) {
    const cleanUrl = String(raw?.imageUrl || '').trim();
    if (!cleanUrl || byUrl.has(cleanUrl)) continue;
    orderedUrls.push(cleanUrl);
    byUrl.set(cleanUrl, {
      ...raw,
      id: String(raw.id || '').trim() || `fh_url_${orderedUrls.length}`,
      imageUrl: cleanUrl,
      track: raw.track === 'standard_vton' ? 'standard_vton' : 'premium_gemini',
      label:
        String(raw.label || '').trim() ||
        (raw.track === 'standard_vton' ? '스탠다드 VTON' : '프리미엄 실사'),
      createdAt: raw.createdAt || product.updatedAt || product.createdAt || '',
    });
  }

  for (const [idx, im] of (product.images || []).entries()) {
    if (im.role !== 'ai_fitting') continue;
    const cleanUrl = String(im.url || '').trim();
    if (!cleanUrl || byUrl.has(cleanUrl)) continue;
    orderedUrls.push(cleanUrl);
    byUrl.set(cleanUrl, {
      // 서버 mergeProductFittingHistory와 동일하게 기존 이미지 ID를 우선 사용해 삭제 API ID 정합성을 맞춥니다.
      id: String(im.id || '').trim() || `fh_legacy_${idx}`,
      imageUrl: cleanUrl,
      track: 'premium_gemini',
      label: String(im.label || '').trim() || 'AI 모델 착용샷',
      optionsMeta: null,
      createdAt: product.updatedAt || product.createdAt || '',
    });
  }

  return orderedUrls.map((url) => byUrl.get(url)!).filter(Boolean);
}

export function FittingHistoryStrip({
  items,
  selectedUrl,
  appliedMainUrl,
  deletingId,
  showTrackBadge = false,
  onSelect,
  onDelete,
}: FittingHistoryStripProps) {
  if (items.length === 0) return null;

  return (
    <div className="pt-3 border-t border-slate-200 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 tabular-nums">
          <Images className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <span>생성된 착샷 리스트 ({items.length}장)</span>
        </div>
        <span className="text-[11px] text-slate-500">클릭해 비교 후 1번 대표로 지정</span>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-1 pt-0.5">
        {items.map((item) => {
          const isAppliedMain = Boolean(appliedMainUrl) && item.imageUrl === appliedMainUrl;
          const isSelected = item.imageUrl === selectedUrl;
          const isDeleting = deletingId === item.id;
          const caption = (item.appliedBgLabel || '').trim() || (item.label || '').trim() || 'AI 착샷';

          return (
            <div
              key={item.id}
              className={`w-[84px] shrink-0 rounded-xl bg-white overflow-hidden relative transition-colors ${
                isSelected ? 'border-2 border-emerald-600' : 'border border-slate-200 hover:border-slate-300'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect(item)}
                className="w-full text-left block cursor-pointer"
              >
                <div className="relative h-[104px] w-full bg-slate-100 overflow-hidden">
                  <img
                    src={item.imageUrl}
                    alt={caption}
                    className="h-[104px] w-full object-cover"
                  />

                  {isAppliedMain ? (
                    <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-slate-900/85 text-white text-[9px] font-bold whitespace-nowrap shrink-0">
                      1번 대표
                    </span>
                  ) : showTrackBadge ? (
                    <span className="absolute top-1 left-1 px-1 py-0.5 rounded bg-slate-900/75 text-white text-[9px] font-semibold whitespace-nowrap shrink-0">
                      {item.track === 'standard_vton' ? 'VTON' : '실사'}
                    </span>
                  ) : null}

                  {isSelected && !isAppliedMain && (
                    <span className="absolute bottom-1 left-1 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[9px] font-bold whitespace-nowrap shrink-0">
                      <Check className="w-2.5 h-2.5 shrink-0" />
                      선택됨
                    </span>
                  )}
                </div>

                <div className="px-1.5 py-1.5 bg-white">
                  <div
                    className="truncate text-[10px] font-semibold text-slate-700"
                    title={caption}
                  >
                    {caption}
                  </div>
                </div>
              </button>

              {!isAppliedMain && (
                <button
                  type="button"
                  disabled={deletingId !== null}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(item);
                  }}
                  aria-label={`${caption} 착샷 삭제`}
                  title="이 착샷 삭제"
                  className="absolute top-1 right-1 w-6 h-6 rounded-md bg-white/95 border border-slate-200 text-slate-500 hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 disabled:opacity-50 flex items-center justify-center cursor-pointer transition-colors"
                >
                  {isDeleting ? (
                    <RefreshCw className="w-3 h-3 animate-spin" />
                  ) : (
                    <Trash2 className="w-3 h-3" />
                  )}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface FittingComparisonPreviewProps {
  originalGarmentUrl: string;
  selectedItem: ProductFittingHistoryItem | null;
  appliedMainUrl: string;
  historyItems: ProductFittingHistoryItem[];
  deletingHistoryId: string | null;
  showStandardVton: boolean;
  baseModelLabel?: string;
  onSelectHistory: (item: ProductFittingHistoryItem) => void;
  onDeleteHistory: (item: ProductFittingHistoryItem) => void;
}

const formatElapsedSec = (elapsedMs: number) => `${(Math.max(0, elapsedMs) / 1000).toFixed(1)}초`;

/**
 * 우측 2열(원본 의류 vs 선택된 AI 모델 착샷) 비교 프리뷰와 하단 생성 착샷 리스트를 통합 렌더링합니다.
 */
export function FittingComparisonPreview({
  originalGarmentUrl,
  selectedItem,
  appliedMainUrl,
  historyItems,
  deletingHistoryId,
  showStandardVton,
  baseModelLabel,
  onSelectHistory,
  onDeleteHistory,
}: FittingComparisonPreviewProps) {
  const isSelectedAppliedMain = Boolean(
    selectedItem && appliedMainUrl && selectedItem.imageUrl === appliedMainUrl
  );
  const hasElapsed = Boolean(selectedItem && typeof selectedItem.elapsedMs === 'number' && selectedItem.elapsedMs > 0);
  const infoText = selectedItem
    ? selectedItem.appliedFitSummary || selectedItem.appliedBgLabel || ''
    : '';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-bold text-slate-700">원본 의류 및 AI 착샷 비교</div>
        {selectedItem && (
          <span
            className={`text-[11px] font-semibold whitespace-nowrap shrink-0 ${
              isSelectedAppliedMain ? 'text-emerald-700' : 'text-slate-600'
            }`}
          >
            {isSelectedAppliedMain
              ? '현재 1번 대표 적용 중'
              : showStandardVton
                ? `선택됨: ${selectedItem.track === 'standard_vton' ? '스탠다드 VTON' : '프리미엄 실사'}`
                : '미리보기 선택됨'}
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <div className="text-[11px] font-bold text-slate-500 mb-1.5">원본 의류</div>
          <div className="aspect-[3/4] rounded-xl overflow-hidden bg-white border border-slate-200">
            <img src={originalGarmentUrl} alt="원본 의류" className="w-full h-full object-cover" />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between gap-1 mb-1.5">
            <span className="text-[11px] font-bold text-slate-700 truncate">
              {selectedItem && showStandardVton
                ? selectedItem.track === 'standard_vton'
                  ? '스탠다드 VTON 착샷'
                  : '프리미엄 실사 착샷'
                : '선택된 AI 모델 착샷'}
            </span>
            {selectedItem && (
              <span
                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[10px] font-bold whitespace-nowrap shrink-0 ${
                  isSelectedAppliedMain
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-slate-100 border-slate-200 text-slate-700'
                }`}
              >
                <Check className="w-2.5 h-2.5 shrink-0" />
                {isSelectedAppliedMain ? '현재 1번 대표' : '선택됨'}
              </span>
            )}
          </div>

          <div
            className={`aspect-[3/4] rounded-xl overflow-hidden bg-white flex items-center justify-center ${
              selectedItem ? 'border-2 border-emerald-600' : 'border border-dashed border-slate-300'
            }`}
          >
            {selectedItem ? (
              <img
                src={selectedItem.imageUrl}
                alt="선택된 AI 모델 착샷"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="text-center p-4 text-xs text-slate-400 leading-relaxed">
                {showStandardVton ? '좌측 트랙과 옵션을 선택하고' : '스타일 프리셋 또는 옵션을 선택하고'}
                <br />
                생성 버튼을 눌러주세요.
              </div>
            )}
          </div>

          {selectedItem && (hasElapsed || selectedItem.modelUsed) && (
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-500">
              {hasElapsed ? (
                <span className="inline-flex items-center gap-1 font-semibold text-slate-700 tabular-nums whitespace-nowrap shrink-0">
                  <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                  {formatElapsedSec(selectedItem.elapsedMs || 0)}
                </span>
              ) : (
                <span className="text-[11px] text-slate-400 whitespace-nowrap shrink-0">보관된 착샷</span>
              )}
              {selectedItem.modelUsed && <span className="truncate">{selectedItem.modelUsed}</span>}
            </div>
          )}
        </div>
      </div>

      {selectedItem && (infoText || baseModelLabel) && (
        <div className="text-xs text-slate-700 bg-white border border-slate-200 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium truncate">적용 정보: {infoText || selectedItem.label}</span>
          {baseModelLabel && (
            <span className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">
              베이스 모델: {baseModelLabel}
            </span>
          )}
        </div>
      )}

      <FittingHistoryStrip
        items={historyItems}
        selectedUrl={selectedItem?.imageUrl || ''}
        appliedMainUrl={appliedMainUrl}
        deletingId={deletingHistoryId}
        showTrackBadge={showStandardVton}
        onSelect={onSelectHistory}
        onDelete={onDeleteHistory}
      />
    </div>
  );
}
