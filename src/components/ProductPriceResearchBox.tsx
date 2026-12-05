import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  RefreshCw,
  ScanSearch,
  Search,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { PriceResearchResult, ProductItem } from '../../shared/types';
import { useToast } from './ToastContext';

export interface ProductPriceResearchBoxProps {
  product: ProductItem;
  styleCode: string;
  salePrice: number;
  onApplyPrice: (price: number) => void;
  onResearchSynced: (payload: {
    productId: number;
    priceResearch: PriceResearchResult;
    resolvedStyleCode: string;
    updatedProduct?: ProductItem;
  }) => void;
}

/**
 * 2단계 추천가격 검색의 매칭 전략별 상태 배지 라벨과 스타일을 반환합니다.
 * - 품번 매칭(1순위)과 Cloud Vision 이미지 매칭(2순위)의 신뢰도 차이를 명확히 구분하기 위함입니다.
 */
function getMatchStrategyMeta(strategy: PriceResearchResult['matchStrategy']): {
  label: string;
  className: string;
} {
  switch (strategy) {
    case 'care_label_code':
      return {
        label: '1순위 케어라벨 품번 매칭',
        className: 'bg-emerald-50 border-emerald-200 text-emerald-800',
      };
    case 'hybrid_label_and_vision':
      return {
        label: '1·2순위 품번+이미지 교차 매칭',
        className: 'bg-emerald-50 border-emerald-200 text-emerald-800',
      };
    case 'cloud_vision_web':
      return {
        label: '2순위 Cloud Vision 이미지 매칭',
        className: 'bg-slate-200/80 border-slate-300 text-slate-800',
      };
    default:
      return {
        label: '모델명 실시간 시세 검색',
        className: 'bg-white border-slate-200 text-slate-700',
      };
  }
}

export function ProductPriceResearchBox({
  product,
  styleCode,
  salePrice,
  onApplyPrice,
  onResearchSynced,
}: ProductPriceResearchBoxProps) {
  const toast = useToast();
  const [priceResearch, setPriceResearch] = useState<PriceResearchResult | null>(
    product.priceResearch ?? null
  );
  const [researching, setResearching] = useState(false);
  const [showSources, setShowSources] = useState(false);

  // 비동기 시세 조회 도중 다른 상품으로 전환되었을 때 이전 응답이 덮어쓰지 않도록 현재 상품 ID를 추적합니다.
  const activeProductIdRef = useRef<number>(product.id);

  useEffect(() => {
    activeProductIdRef.current = product.id;
    setPriceResearch(product.priceResearch ?? null);
    setShowSources(false);
    setResearching(false);
    return () => {
      activeProductIdRef.current = -1;
    };
  }, [product.id]);

  const handlePriceResearch = async (forceVision = false) => {
    if (researching) return;
    const targetProductId = product.id;
    setResearching(true);
    try {
      const res = await apiFetch<{
        success: boolean;
        priceResearch: PriceResearchResult;
        styleCode?: string;
        product?: ProductItem;
      }>(`/api/products/${targetProductId}/price-research`, {
        method: 'POST',
        body: JSON.stringify({
          styleCode: styleCode.trim(),
          forceVision,
        }),
      });

      if (activeProductIdRef.current !== targetProductId) return;

      if (res?.priceResearch) {
        setPriceResearch(res.priceResearch);
        setShowSources(false);
        const resolvedStyleCode = (
          res.styleCode ||
          res.priceResearch.detectedStyleCode ||
          ''
        ).trim();
        onResearchSynced({
          productId: targetProductId,
          priceResearch: res.priceResearch,
          resolvedStyleCode,
          updatedProduct: res.product,
        });
        toast.success('추천 시세 조회가 완료되었습니다. 원하는 가격 칩을 클릭해 적용하세요.');
      }
    } catch (err: any) {
      if (activeProductIdRef.current !== targetProductId) return;
      toast.error('추천가 조회 실패', err?.message || '시세 조회 중 문제가 발생했습니다.');
    } finally {
      if (activeProductIdRef.current === targetProductId) {
        setResearching(false);
      }
    }
  };

  const handleApplyTier = (price: number) => {
    if (!price || price <= 0) return;
    onApplyPrice(price);
    toast.success(
      `판매가에 ${price.toLocaleString()}원이 적용되었습니다. 변경사항 저장 버튼을 눌러 확정하세요.`
    );
  };

  const rawThumbUrl = (product.thumbnailUrl || product.images?.[0]?.url || '').trim();
  const hasHttpsThumbnail = /^https:\/\//i.test(rawThumbUrl);
  const googleLensUrl = hasHttpsThumbnail
    ? `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(rawThumbUrl)}`
    : '';

  const strategyMeta = priceResearch ? getMatchStrategyMeta(priceResearch.matchStrategy) : null;
  const sources = Array.isArray(priceResearch?.sources) ? priceResearch.sources : [];
  const priceTiers = priceResearch
    ? [
        {
          key: 'quick',
          label: '바로팔릴가격',
          sublabel: '빠른 회전',
          price: Number(priceResearch.quickSellPrice || 0),
          isRecommended: false,
        },
        {
          key: 'market',
          label: '시세가격',
          sublabel: '적정 권장가',
          price: Number(priceResearch.marketPrice || 0),
          isRecommended: true,
        },
        {
          key: 'premium',
          label: '좀 비싼가격',
          sublabel: '고마진 · 네고',
          price: Number(priceResearch.premiumPrice || 0),
          isRecommended: false,
        },
      ]
    : [];

  return (
    <div className="space-y-2">
      {/* 추천가 조회 및 구글렌즈 실행 버튼 행 */}
      <div
        className={`grid ${hasHttpsThumbnail ? 'grid-cols-2' : 'grid-cols-1'} sm:flex sm:flex-wrap items-center gap-2`}
      >
        <button
          type="button"
          disabled={researching}
          onClick={() => void handlePriceResearch(false)}
          className="min-h-10 sm:min-h-0 sm:h-9 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-60"
        >
          {researching ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
          ) : (
            <Search className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          )}
          <span>
            {researching ? '시세 조회 중...' : priceResearch ? '시세 재조회' : '추천가 검색'}
          </span>
        </button>

        {hasHttpsThumbnail && (
          <a
            href={googleLensUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-10 sm:min-h-0 sm:h-9 px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition"
          >
            <ExternalLink className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>구글렌즈</span>
          </a>
        )}
      </div>

      {/* 추천가 조회 로딩 안내 */}
      {researching && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs text-slate-600 flex items-center gap-2">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
          <span>품번과 이미지로 실거래 시세를 빠르게 조회하고 있습니다...</span>
        </div>
      )}

      {/* 추천가 조회 결과 패널 */}
      {!researching && priceResearch && strategyMeta && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2.5">
          {/* 매칭 전략 헤더 + 이미지 강제 재검색 */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-extrabold whitespace-nowrap shrink-0 ${strategyMeta.className}`}
              >
                {strategyMeta.label}
              </span>

              {priceResearch.detectedStyleCode && (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px] font-bold text-slate-700 whitespace-nowrap shrink-0">
                  {priceResearch.detectedStyleCode}
                </span>
              )}

              {priceResearch.depreciationApplied && (
                <span
                  title={
                    priceResearch.retailReferencePrice
                      ? `참고 신품 정가 ${priceResearch.retailReferencePrice.toLocaleString()}원 기준 감가`
                      : '신품 정가 기준 중고 감가 산출'
                  }
                  className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-bold text-amber-800 whitespace-nowrap shrink-0"
                >
                  신품 정가 감가 적용
                </span>
              )}

              {priceResearch.visionBestGuess && (
                <span className="text-[11px] text-slate-500 truncate max-w-[220px]">
                  추정: {priceResearch.visionBestGuess}
                </span>
              )}
            </div>

            <button
              type="button"
              disabled={researching}
              onClick={() => void handlePriceResearch(true)}
              title="Cloud Vision 이미지 검색을 강제 포함해 다시 조회합니다."
              className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 hover:text-emerald-700 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <ScanSearch className="w-3.5 h-3.5 shrink-0" />
              <span>이미지 재검색</span>
            </button>
          </div>

          {/* 3구간 추천가 적용 칩 */}
          <div className="grid grid-cols-3 gap-2">
            {priceTiers.map((tier) => {
              const isSelected = tier.price > 0 && salePrice === tier.price;
              return (
                <button
                  key={tier.key}
                  type="button"
                  disabled={tier.price <= 0}
                  onClick={() => handleApplyTier(tier.price)}
                  className={`min-w-0 text-left px-2 sm:px-2.5 py-2 rounded-lg border transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    isSelected
                      ? 'border-emerald-600 bg-emerald-50 ring-1 ring-emerald-600/30'
                      : tier.isRecommended
                        ? 'border-emerald-500/70 bg-emerald-50/60 hover:border-emerald-600'
                        : 'border-slate-200 bg-white hover:border-slate-400'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`text-[11px] font-extrabold truncate ${
                        isSelected || tier.isRecommended ? 'text-emerald-800' : 'text-slate-700'
                      }`}
                    >
                      {tier.label}
                    </span>
                    {isSelected && <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />}
                  </div>
                  <div className="text-xs sm:text-sm font-extrabold text-slate-900 mt-0.5 tabular-nums truncate">
                    {tier.price > 0 ? `${tier.price.toLocaleString()}원` : '-'}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5 truncate">{tier.sublabel}</div>
                </button>
              );
            })}
          </div>

          {/* 시세 요약 및 접이식 참고 매물 출처 */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <p className="text-[11px] text-slate-600 flex-1 min-w-0 leading-snug">
              {priceResearch.summary}
            </p>
            {sources.length > 0 && (
              <button
                type="button"
                aria-expanded={showSources}
                onClick={() => setShowSources((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-700 hover:text-emerald-700 whitespace-nowrap cursor-pointer shrink-0"
              >
                <span>참고 매물 ({sources.length}건)</span>
                {showSources ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            )}
          </div>

          {showSources && sources.length > 0 && (
            <div className="border-t border-slate-200/80 pt-1.5 space-y-1">
              {sources.map((src, idx) => (
                <a
                  key={`${src.url}-${idx}`}
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md hover:bg-white text-[11px] text-slate-700 transition"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                        src.isNewRetail
                          ? 'bg-amber-50 text-amber-800 border border-amber-200'
                          : 'bg-slate-200/70 text-slate-700'
                      }`}
                    >
                      {src.isNewRetail ? '신품' : '중고'}
                    </span>
                    {src.marketplace && (
                      <span className="text-[10px] font-semibold text-slate-500 shrink-0">
                        {src.marketplace}
                      </span>
                    )}
                    <span className="truncate font-medium text-slate-800">{src.title}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {typeof src.priceKrw === 'number' && src.priceKrw > 0 && (
                      <span className="font-bold text-slate-900 tabular-nums">
                        {src.priceKrw.toLocaleString()}원
                      </span>
                    )}
                    <ExternalLink className="w-3 h-3 text-slate-400" />
                  </div>
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
