import { useEffect, useState } from 'react';
import {
  CheckCircle2, Images, Wand2, RefreshCw, ChevronDown, ChevronUp, Save, Eye, Sparkles, Check,
  AlertCircle, UserCheck, Tag, FileText, Search, ExternalLink, ScanSearch, Download, Trash2,
} from 'lucide-react';
import { apiFetch, apiFetchBlob } from '../lib/api';
import { removeBackgroundInBrowser } from '../lib/imageTools';
import { formatMarketTitleWithCode } from '../../shared/priceUtils';
import { getChannelPlacementPreview, STANDARD_CATEGORIES } from '../../shared/categories';
import type { AutoUploadBatchAction, PriceResearchResult, ProductItem, TargetGroup } from '../../shared/types';
import { isProductRegisteredOnChannel, ProductChannelChips, WORKSPACE_CHANNELS, type WorkspaceChannelKey } from './WorkspaceChannelBar';
import { useToast } from './ToastContext';

interface AnalysisStudioViewProps {
  products: ProductItem[];
  analyzingCount: number;
  selectedIds?: Set<number>;
  onToggleSelect?: (id: number) => void;
  onToggleSelectAll?: () => void;
  onRefresh: () => void;
  onOpenGallery: (product: ProductItem) => void;
  onOpenFitting: (product: ProductItem) => void;
  onOpenMobileQuickSave?: (product: ProductItem) => void;
  onTrySampleUpload: () => void;
  onRunChannelAction?: (channel: WorkspaceChannelKey, action: AutoUploadBatchAction, productIds: number[]) => Promise<void>;
  onRequestMarkSold?: (product: ProductItem) => void;
  busyChannel?: string | null;
}

const TARGET_GROUP_OPTIONS: TargetGroup[] = ['여성', '남성', '유니섹스', '키즈'];

function getMatchStrategyMeta(strategy: PriceResearchResult['matchStrategy']): { label: string; className: string } {
  switch (strategy) {
    case 'care_label_code':
      return { label: '1순위 케어라벨 품번 매칭', className: 'bg-emerald-50 border-emerald-200 text-emerald-800' };
    case 'hybrid_label_and_vision':
      return { label: '1·2순위 품번+이미지 교차 매칭', className: 'bg-emerald-50 border-emerald-200 text-emerald-800' };
    case 'cloud_vision_web':
      return { label: '2순위 Cloud Vision 이미지 매칭', className: 'bg-slate-200/80 border-slate-300 text-slate-800' };
    default:
      return { label: '모델명 실시간 시세 검색', className: 'bg-white border-slate-200 text-slate-700' };
  }
}

function StudioProductCard({
  product, isSelected, onToggleSelect, onRefresh, onOpenGallery, onOpenFitting, onOpenMobileQuickSave, onRunChannelAction, onRequestMarkSold, busyChannel,
}: {
  product: ProductItem;
  isSelected?: boolean;
  onToggleSelect?: (id: number) => void;
  onRefresh: () => void;
  onOpenGallery: (product: ProductItem) => void;
  onOpenFitting: (product: ProductItem) => void;
  onOpenMobileQuickSave?: (product: ProductItem) => void;
  onRunChannelAction?: (channel: WorkspaceChannelKey, action: AutoUploadBatchAction, productIds: number[]) => Promise<void>;
  onRequestMarkSold?: (product: ProductItem) => void;
  busyChannel?: string | null;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState<ProductItem>(product);
  const [priceResearch, setPriceResearch] = useState<PriceResearchResult | null>(
    product.priceResearch ?? null
  );
  const [researchingPrice, setResearchingPrice] = useState(false);
  const [showPriceSources, setShowPriceSources] = useState(false);
  const [showChannelPreview, setShowChannelPreview] = useState(false);
  const [showDescDrawer, setShowDescDrawer] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removingBg, setRemovingBg] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setDraft(product);
    setPriceResearch(product.priceResearch ?? null);
    setDirty(false);
  }, [product]);

  const updateField = <K extends keyof ProductItem>(key: K, val: ProductItem[K]) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
    setDirty(true);
  };

  const handleSaveCard = async () => {
    if (saving) return;
    setSaving(true);
    try {
      // 관리품번은 사용자가 의도적으로 비울 수 있으므로 빈 문자열('') 그대로 저장합니다.
      const nextCode = (draft.productCode || '').trim();
      await apiFetch(`/api/products/${product.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          productCode: nextCode,
          includeCodeInTitle: draft.includeCodeInTitle !== false,
          styleCode: (draft.styleCode || '').trim(),
          productName: draft.productName,
          salePrice: draft.salePrice,
          color: draft.color,
          brand: draft.brand,
          targetGroup: draft.targetGroup,
          gender: draft.targetGroup === '여성' ? '여성' : '남성',
          material: draft.material,
          category: draft.category,
          size: draft.size,
          realSize: draft.realSize,
          condition: draft.condition,
          marketDescription: draft.marketDescription,
          hashtags: draft.hashtags,
        }),
      });
      setDirty(false);
      toast.success(`코드 #${product.seqNum} 상품 데이터가 저장되었습니다.`);
      onRefresh();
    } catch (err: any) {
      toast.error('저장 실패', err?.message);
    } finally {
      setSaving(false);
    }
  };

  const handlePriceResearch = async (forceVision = false) => {
    if (researchingPrice) return;
    setResearchingPrice(true);
    try {
      const res = await apiFetch<{
        success: boolean;
        priceResearch: PriceResearchResult;
        styleCode?: string;
        product?: ProductItem;
      }>(`/api/products/${product.id}/price-research`, {
        method: 'POST',
        body: JSON.stringify({
          styleCode: (draft.styleCode || '').trim(),
          forceVision,
        }),
      });

      if (res?.priceResearch) {
        setPriceResearch(res.priceResearch);
        setShowPriceSources(false);
        const resolvedStyleCode = (
          res.styleCode ||
          res.priceResearch.detectedStyleCode ||
          ''
        ).trim();
        if (resolvedStyleCode && !(draft.styleCode || '').trim()) {
          setDraft((prev) => ({ ...prev, styleCode: resolvedStyleCode }));
        }
        toast.success('추천 시세 조회가 완료되었습니다. 원하는 가격 칩을 클릭해 적용하세요.');
      }

      // 편집 중인 미저장 필드가 없을 때만 목록을 재조회해 서버 저장 상태를 동기화합니다.
      if (!dirty) {
        onRefresh();
      }
    } catch (err: any) {
      toast.error('추천가 조회 실패', err?.message || '시세 조회 중 문제가 발생했습니다.');
    } finally {
      setResearchingPrice(false);
    }
  };

  const handleApplyRecommendedPrice = (price: number) => {
    if (!price || price <= 0) return;
    updateField('salePrice', price);
    toast.success(
      `판매가에 ${price.toLocaleString()}원이 적용되었습니다. 저장 버튼을 눌러 확정하세요.`
    );
  };

  const handleQuickNukki = async () => {
    const origIdx = product.images.findIndex((i) => i.role === 'original');
    const srcIdx = origIdx >= 0 ? origIdx : 0;
    const src = product.images[srcIdx];
    if (!src || removingBg) return;
    setRemovingBg(true);
    try {
      // R2 외부 도메인(img.gujefit.com) CORS 차단을 우회하기 위해 동일 출처 이미지 프록시에서 Blob으로 로드
      const srcBlob = await apiFetchBlob(`/api/products/${product.id}/image-proxy/${srcIdx}`);
      const dataUrl = await removeBackgroundInBrowser(srcBlob, '#FFFFFF');
      await apiFetch(`/api/products/${product.id}/nukki`, {
        method: 'POST',
        body: JSON.stringify({ dataUrl }),
      });
      toast.success('흰배경 대표 사진이 생성되어 반영되었습니다.');
      onRefresh();
    } catch (err: any) {
      toast.error('배경제거 오류', err?.message || '배경제거 처리 중 문제가 발생했습니다.');
    } finally {
      setRemovingBg(false);
    }
  };

  const handleReanalyze = async () => {
    try {
      await apiFetch(`/api/products/${product.id}/reanalyze`, { method: 'POST' });
      toast.info(`코드 #${product.seqNum} AI 재분석을 시작합니다.`);
      onRefresh();
    } catch (err: any) {
      toast.error('재분석 요청 실패', err?.message);
    }
  };

  const detailCount = product.images.filter((i) => i.role === 'detail_cut').length;
  const placement = getChannelPlacementPreview(
    draft.category || '상의 > 티셔츠',
    draft.targetGroup || draft.gender
  );
  const explicitWarehouseCode = (draft.productCode || '').trim();
  const includeCodeInTitle = draft.includeCodeInTitle !== false;
  // 실제 엑셀·구제로 출력과 동일하게 사용자가 관리품번을 입력하고 표기 ON인 경우에만 (No-관리품번)을 미리보기에 붙입니다.
  const previewFinalTitle =
    includeCodeInTitle && explicitWarehouseCode
      ? formatMarketTitleWithCode(draft.productName, explicitWarehouseCode, 50)
      : draft.productName;

  const hasHttpsThumbnail =
    typeof product.thumbnailUrl === 'string' && /^https:\/\//i.test(product.thumbnailUrl.trim());
  const googleLensUrl = hasHttpsThumbnail
    ? `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(product.thumbnailUrl.trim())}`
    : '';

  const strategyMeta = priceResearch ? getMatchStrategyMeta(priceResearch.matchStrategy) : null;
  const priceTiers = priceResearch
    ? [
        { key: 'quick', label: '바로팔릴가격', sublabel: '빠른 회전', price: Number(priceResearch.quickSellPrice || 0), isRecommended: false },
        { key: 'market', label: '시세가격', sublabel: '적정 권장가', price: Number(priceResearch.marketPrice || 0), isRecommended: true },
        { key: 'premium', label: '좀 비싼가격', sublabel: '고마진 · 네고', price: Number(priceResearch.premiumPrice || 0), isRecommended: false },
      ]
    : [];

  const remainingRegCount = WORKSPACE_CHANNELS.filter((c) => isProductRegisteredOnChannel(product, c.key)).length;

  return (
    <div
      className={`bg-white rounded-2xl border p-3.5 sm:p-4 shadow-2xs hover:shadow-xs transition ${
        isSelected ? 'border-emerald-400 ring-1 ring-emerald-500/20' : 'border-slate-200/95'
      }`}
    >
      {/* 카드 상단 상태 줄 */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-2.5 mb-3 border-b border-slate-100">
        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap min-w-0">
          {onToggleSelect ? (
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none shrink-0">
              <input
                type="checkbox"
                aria-label={`#${product.seqNum} 선택`}
                checked={Boolean(isSelected)}
                onChange={() => onToggleSelect(product.id)}
                className="w-4 h-4 accent-emerald-600 cursor-pointer shrink-0"
              />
              <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white font-mono text-[11px] font-extrabold whitespace-nowrap shrink-0 tabular-nums">
                코드 #{product.seqNum}
              </span>
            </label>
          ) : (
            <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white font-mono text-[11px] font-extrabold whitespace-nowrap shrink-0 tabular-nums">
              코드 #{product.seqNum}
            </span>
          )}
          {(draft.productCode || '').trim() && (
            <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-700 font-mono text-[11px] font-bold whitespace-nowrap shrink-0">
              관리품번 {(draft.productCode || '').trim()}
            </span>
          )}
          {product.analysisStatus === 'analyzing' ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold leading-snug">
              <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
              <span>AI 분석 중...</span>
            </span>
          ) : product.analysisStatus === 'failed' ? (
            <button
              type="button"
              onClick={() => void handleReanalyze()}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-bold cursor-pointer"
            >
              <AlertCircle className="w-3 h-3 shrink-0" />
              <span>분석 재시도 필요 ({product.analysisError || '클릭하여 재분석'})</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-extrabold whitespace-nowrap shrink-0">
              <CheckCircle2 className="w-3 h-3 shrink-0" />
              AI 분석 완료
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 sm:flex w-full sm:w-auto items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleReanalyze()}
            className="h-9 sm:h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-600 hover:text-slate-900 inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
            <span>AI 다시 분석</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveCard()}
            className={`h-9 sm:h-8 px-3 rounded-lg text-xs font-extrabold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer ${
              dirty
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-2xs'
                : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}
          >
            {saving ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Save className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{dirty ? '수정내용 저장' : '저장됨'}</span>
          </button>
        </div>
      </div>

      {/* 본문: 모바일 콤팩트 2열 상단 요약 / 데스크톱 좌측 210px 이미지 + 우측 인라인 폼 */}
      <div className="flex flex-col lg:flex-row gap-4 items-start">
        <div className="w-full sm:w-52 lg:w-[210px] shrink-0 flex flex-row sm:flex-col gap-3 sm:gap-2 items-start sm:items-stretch">
          <div
            onClick={() => onOpenGallery(product)}
            className="relative w-28 sm:w-full aspect-[3/4] shrink-0 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 cursor-pointer group"
          >
            {product.thumbnailUrl && (
              <img
                src={product.thumbnailUrl}
                alt={product.productName}
                className="w-full h-full object-cover group-hover:scale-[1.02] transition duration-300"
              />
            )}

            <span className="absolute bottom-1.5 left-1.5 sm:bottom-2 sm:left-2 px-1.5 sm:px-2 py-0.5 rounded-md bg-slate-900/75 text-white text-[10px] font-bold tabular-nums">
              {detailCount > 0 ? `디테일컷 ${detailCount}장` : `사진 ${product.images.length}장`}
            </span>
          </div>

          <div className="flex-1 min-w-0 sm:w-full grid grid-cols-2 gap-1.5 sm:gap-x-1.5 sm:gap-y-2">
            <button
              type="button"
              onClick={() => onOpenGallery(product)}
              className={`${onOpenMobileQuickSave ? '' : 'col-span-2 '}sm:col-span-2 order-1 h-10 sm:h-8 px-1.5 sm:px-2.5 rounded-lg border border-slate-300 bg-white hover:border-emerald-600 hover:bg-emerald-50/40 text-[11px] font-extrabold text-slate-800 inline-flex items-center justify-center gap-1 whitespace-nowrap tabular-nums transition cursor-pointer`}
            >
              <Images className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span className="sm:hidden">사진 편집</span>
              <span className="hidden sm:inline">이미지 전체보기 ({product.images.length}장)</span>
            </button>

            {onOpenMobileQuickSave && (
              <button
                type="button"
                onClick={() => onOpenMobileQuickSave(product)}
                className="lg:hidden order-2 sm:order-4 sm:col-span-2 h-10 sm:h-9 px-1.5 sm:px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-800 text-[11px] font-extrabold inline-flex items-center justify-center gap-1 whitespace-nowrap transition cursor-pointer"
              >
                <Download className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-emerald-600 shrink-0" />
                <span>사진저장·복사</span>
              </button>
            )}

            <button
              type="button"
              disabled={removingBg}
              onClick={() => void handleQuickNukki()}
              className="order-3 sm:order-2 h-10 sm:h-8 px-1.5 sm:px-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap transition cursor-pointer disabled:opacity-60"
            >
              <Wand2 className="w-3 h-3 text-emerald-400 shrink-0" />
              <span>{removingBg ? '분리중...' : '흰배경 누끼'}</span>
            </button>

            <button
              type="button"
              onClick={() => onOpenFitting(product)}
              className="order-4 sm:order-3 h-10 sm:h-8 px-1.5 sm:px-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-[11px] font-extrabold inline-flex items-center justify-center gap-1 whitespace-nowrap transition cursor-pointer"
            >
              <UserCheck className="w-3 h-3 text-emerald-700 shrink-0" />
              <span className="sm:hidden">AI 착샷</span>
              <span className="hidden sm:inline">AI 모델착샷</span>
            </button>
          </div>
        </div>

        {/* 우측 상품 분석 데이터 구조화 인라인 폼 */}
        <div className="flex-1 min-w-0 w-full space-y-2.5">
          {/* 1행: 상품명 + 관리품번 표기 토글 */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="text-[11px] font-extrabold text-slate-700">상품명</label>
              <span className="text-[11px] text-slate-400 truncate max-w-[70%]">
                마켓 출력: <strong className="text-slate-600">{previewFinalTitle}</strong>
                {includeCodeInTitle && !explicitWarehouseCode && (
                  <span className="ml-1 text-slate-400">(관리품번 미입력)</span>
                )}
              </span>
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={draft.productName}
                onChange={(e) => updateField('productName', e.target.value)}
                placeholder="AI 추출 상품명"
                className="flex-1 min-w-0 min-h-10 sm:min-h-0 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm font-bold text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
              />
              <button
                type="button"
                onClick={() => updateField('includeCodeInTitle', !includeCodeInTitle)}
                title="오픈마켓 엑셀·구제로 업로드 시 상품명 뒤에 (No-관리품번) 자동 표기 여부 (관리품번 미입력 시 미표기)"
                className={`min-h-10 sm:min-h-0 px-2.5 py-1 rounded-lg border text-[10px] font-extrabold leading-tight whitespace-nowrap shrink-0 transition cursor-pointer ${
                  includeCodeInTitle
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                    : 'border-slate-200 bg-slate-50 text-slate-400'
                }`}
              >
                <div>{includeCodeInTitle ? 'ON' : 'OFF'}</div>
                <div className="text-[9px] font-semibold">관리품번표기</div>
              </button>
            </div>
          </div>

          {/* 2행: 관리품번 & 품번(케어라벨) & 색상 & 브랜드 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div>
              <label className="block text-[11px] font-extrabold text-slate-700 mb-1">
                관리품번 (보관관리)
              </label>
              <input
                type="text"
                value={draft.productCode || ''}
                onChange={(e) => updateField('productCode', e.target.value)}
                placeholder="예: A-01, MC9-001"
                className="w-full min-h-10 sm:min-h-0 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm font-mono font-bold text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
              />
            </div>
            <div>
              <label className="block text-[11px] font-extrabold text-slate-700 mb-1">
                품번 (케어라벨)
              </label>
              <input
                type="text"
                value={draft.styleCode || ''}
                onChange={(e) => updateField('styleCode', e.target.value)}
                placeholder="제조사 품번 · 시세검색"
                className="w-full min-h-10 sm:min-h-0 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm font-mono font-semibold text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
              />
            </div>
            <div>
              <label className="block text-[11px] font-extrabold text-slate-700 mb-1">색상</label>
              <input
                type="text"
                value={draft.color || ''}
                onChange={(e) => updateField('color', e.target.value)}
                placeholder="예: 블랙"
                className="w-full min-h-10 sm:min-h-0 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
              />
            </div>
            <div>
              <label className="block text-[11px] font-extrabold text-slate-700 mb-1">브랜드</label>
              <input
                type="text"
                value={draft.brand}
                onChange={(e) => updateField('brand', e.target.value)}
                placeholder="브랜드명"
                className="w-full min-h-10 sm:min-h-0 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm font-semibold focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
              />
            </div>
          </div>

          {/* 3행: 판매가 입력 + 2단계 추천가 시세 조회 + 구글렌즈 */}
          <div>
            <label className="block text-[11px] font-extrabold text-slate-700 mb-1">
              가격 (판매가)
            </label>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <div className="relative w-full sm:flex-1 sm:min-w-[140px]">
                <input
                  type="number"
                  value={draft.salePrice || ''}
                  onChange={(e) => updateField('salePrice', Number(e.target.value))}
                  placeholder="판매가를 입력하세요"
                  className="w-full h-10 sm:h-9 px-2.5 pr-8 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm font-extrabold text-emerald-700 tabular-nums focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                />
                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                  원
                </span>
              </div>

              <div className={`grid ${hasHttpsThumbnail ? 'grid-cols-2' : 'grid-cols-1'} sm:flex gap-1.5 sm:gap-2 shrink-0`}>
                <button
                  type="button"
                  disabled={researchingPrice}
                  onClick={() => void handlePriceResearch(false)}
                  className="h-10 sm:h-9 w-full sm:w-auto px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-60"
                >
                  {researchingPrice ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
                  ) : (
                    <Search className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  )}
                  <span>{researchingPrice ? '시세 조회 중...' : priceResearch ? '시세 재조회' : '추천가 검색'}</span>
                </button>

                {hasHttpsThumbnail && (
                  <a
                    href={googleLensUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-10 sm:h-9 w-full sm:w-auto px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>구글렌즈</span>
                  </a>
                )}
              </div>
            </div>

            {/* 추천가 조회 로딩 바 */}
            {researchingPrice && (
              <div className="mt-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-600 flex items-center gap-2">
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
                <span>
                  품번과 이미지로 실거래 시세를 빠르게 조회하고 있습니다...
                </span>
              </div>
            )}

            {/* 추천가 조회 결과 패널 */}
            {!researchingPrice && priceResearch && strategyMeta && (
              <div className="mt-2 bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2">
                {/* 매칭 전략 헤더 */}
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
                      <span className="text-[10px] text-slate-500 truncate max-w-[200px]">
                        추정: {priceResearch.visionBestGuess}
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={researchingPrice}
                    onClick={() => void handlePriceResearch(true)}
                    title="Cloud Vision 이미지 검색을 강제 포함해 다시 조회합니다."
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 hover:text-emerald-700 whitespace-nowrap shrink-0 transition cursor-pointer"
                  >
                    <ScanSearch className="w-3 h-3 shrink-0" />
                    <span>이미지 재검색</span>
                  </button>
                </div>

                {/* 3단계 클릭 가능 추천가 칩 */}
                <div className="grid grid-cols-3 gap-2">
                  {priceTiers.map((tier) => {
                    const isSelected = tier.price > 0 && draft.salePrice === tier.price;
                    return (
                      <button
                        key={tier.key}
                        type="button"
                        disabled={tier.price <= 0}
                        onClick={() => handleApplyRecommendedPrice(tier.price)}
                        className={`text-left px-2.5 py-2 rounded-lg border transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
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
                              isSelected || tier.isRecommended
                                ? 'text-emerald-800'
                                : 'text-slate-700'
                            }`}
                          >
                            {tier.label}
                          </span>
                          {isSelected && (
                            <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          )}
                        </div>
                        <div className="text-xs sm:text-sm font-extrabold text-slate-900 mt-0.5 tabular-nums">
                          {tier.price > 0 ? `${tier.price.toLocaleString()}원` : '-'}
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                          {tier.sublabel}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* 요약 및 접이식 참고 매물 출처 */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <p className="text-[11px] text-slate-600 flex-1 min-w-0 leading-snug">
                    {priceResearch.summary}
                  </p>
                  {priceResearch.sources.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowPriceSources((v) => !v)}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-700 hover:text-emerald-700 whitespace-nowrap cursor-pointer shrink-0"
                    >
                      <span>참고 매물 ({priceResearch.sources.length}건)</span>
                      {showPriceSources ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </div>

                {showPriceSources && priceResearch.sources.length > 0 && (
                  <div className="border-t border-slate-200/80 pt-1.5 space-y-1">
                    {priceResearch.sources.map((src, idx) => (
                      <a
                        key={`${src.url}-${idx}`}
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded-md hover:bg-white text-[11px] text-slate-700 transition"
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

          {/* 4행: 상품군 & 소재(케어라벨) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-extrabold text-slate-700 mb-1">상품군</label>
              <div className="grid grid-cols-4 gap-1.5">
                {TARGET_GROUP_OPTIONS.map((tg) => {
                  const selected = (draft.targetGroup || draft.gender || '남성') === tg;
                  return (
                    <button
                      key={tg}
                      type="button"
                      onClick={() => updateField('targetGroup', tg)}
                      className={`min-h-10 sm:min-h-0 py-1.5 rounded-full text-xs font-extrabold border whitespace-nowrap transition cursor-pointer ${
                        selected
                          ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                          : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
                      }`}
                    >
                      {tg}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-extrabold text-slate-700 mb-1">
                소재 (케어라벨)
              </label>
              <input
                type="text"
                value={draft.material || ''}
                onChange={(e) => updateField('material', e.target.value)}
                placeholder="예: 면 100%, 나일론 100%"
                className="w-full min-h-10 sm:min-h-0 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
              />
            </div>
          </div>

          {/* 5행: 카테고리 + 표기 사이즈 + 실측 + 컨디션 */}
          <div className="grid grid-cols-2 sm:grid-cols-12 gap-2.5">
            <div className="col-span-2 sm:col-span-5">
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-[11px] font-extrabold text-slate-700 whitespace-nowrap">카테고리</label>
                <button
                  type="button"
                  onClick={() => setShowChannelPreview((v) => !v)}
                  className="text-[10px] font-bold text-emerald-700 hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Eye className="w-3 h-3 shrink-0" />
                  <span>게시 위치 미리보기</span>
                </button>
              </div>
              <select
                value={draft.category || '상의 > 반팔티'}
                onChange={(e) => updateField('category', e.target.value)}
                className="w-full min-h-10 sm:min-h-0 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs sm:text-sm bg-white font-semibold focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
              >
                {!STANDARD_CATEGORIES.includes(draft.category as any) && draft.category && (
                  <option value={draft.category}>{draft.category}</option>
                )}
                {STANDARD_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>

              {showChannelPreview && (
                <div className="mt-1.5 p-2.5 rounded-xl bg-slate-900 text-slate-100 text-[11px] space-y-1 shadow-sm">
                  <div className="font-extrabold text-emerald-400 flex items-center gap-1">
                    <Tag className="w-3 h-3 shrink-0" />
                    <span>채널별 자동 매핑 카테고리</span>
                  </div>
                  <div>• <strong>번개장터:</strong> {placement.bunjang}</div>
                  <div>• <strong>스마트스토어:</strong> {placement.naver}</div>
                  <div>• <strong>카페24:</strong> {placement.cafe24}</div>
                  <div>• <strong>구제로:</strong> {placement.gujero}</div>
                </div>
              )}
            </div>

            <div className="col-span-1 sm:col-span-2">
              <label className="block text-[11px] font-extrabold text-slate-700 mb-1">
                표기 사이즈
              </label>
              <input
                type="text"
                value={draft.size}
                onChange={(e) => updateField('size', e.target.value)}
                placeholder="105 / L"
                className="w-full min-h-10 sm:min-h-0 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
              />
            </div>

            <div className="col-span-1 sm:col-span-2">
              <label className="block text-[11px] font-extrabold text-slate-700 mb-1">
                실측 (단면,총장)
              </label>
              <input
                type="text"
                value={draft.realSize}
                onChange={(e) => updateField('realSize', e.target.value)}
                placeholder="58,72"
                className="w-full min-h-10 sm:min-h-0 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm tabular-nums focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
              />
            </div>

            <div className="col-span-2 sm:col-span-3">
              <label className="block text-[11px] font-extrabold text-slate-700 mb-1">컨디션</label>
              <select
                value={draft.condition || '사용감 적음'}
                onChange={(e) => updateField('condition', e.target.value)}
                className="w-full min-h-10 sm:min-h-0 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs sm:text-sm bg-white font-semibold focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
              >
                <option value="새상품">새상품 (미사용)</option>
                <option value="사용감 없음">최상 · 사용감 없음</option>
                <option value="사용감 적음">좋음 · 사용감 적음</option>
                <option value="사용감 많음">빈티지 · 사용감 있음</option>
              </select>
            </div>
          </div>

          {/* 6행: 접이식 마켓 상세설명 & 해시태그 에디터 */}
          <div className="pt-0.5">
            <button
              type="button"
              onClick={() => setShowDescDrawer((v) => !v)}
              className="w-full py-2 px-3 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs font-bold text-slate-700 flex items-center justify-between transition cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span>AI 생성 상세 본문 & 해시태그 확인·수정</span>
              </span>
              {showDescDrawer ? (
                <ChevronUp className="w-4 h-4 shrink-0" />
              ) : (
                <ChevronDown className="w-4 h-4 shrink-0" />
              )}
            </button>

            {showDescDrawer && (
              <div className="mt-2 space-y-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    오픈마켓 상세 설명
                  </label>
                  <textarea
                    rows={4}
                    value={draft.marketDescription}
                    onChange={(e) => updateField('marketDescription', e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm leading-relaxed focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    추천 해시태그
                  </label>
                  <input
                    type="text"
                    value={draft.hashtags}
                    onChange={(e) => updateField('hashtags', e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                  />
                </div>
                {dirty && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleSaveCard()}
                      className="h-8 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>본문 및 전체 항목 저장</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 하단 1줄 5채널 등록 · 관리 바 */}
      {(onRunChannelAction || onRequestMarkSold) && (
        <div className="border-t border-slate-100 pt-2.5 mt-3 flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="flex items-center justify-between gap-2 sm:contents">
            <span className="text-[11px] font-bold text-slate-500 whitespace-nowrap shrink-0 sm:order-1">채널 전송</span>
            {product.status !== 'sold' && onRequestMarkSold ? (
              <button type="button" onClick={() => onRequestMarkSold(product)} className="h-8 sm:h-7 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer sm:order-last sm:ml-auto">
                <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" /><span>판매완료</span>
              </button>
            ) : product.status === 'sold' && onRequestMarkSold && remainingRegCount > 0 ? (
              <button type="button" onClick={() => onRequestMarkSold(product)} className="h-8 sm:h-7 px-2.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-[11px] font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer sm:order-last sm:ml-auto">
                <Trash2 className="w-3 h-3 shrink-0" /><span>타 마켓 삭제 ({remainingRegCount})</span>
              </button>
            ) : (
              <span className="text-[11px] text-slate-400 whitespace-nowrap sm:order-last sm:ml-auto">미등록 클릭 시 업로드 · 등록됨 클릭 시 관리</span>
            )}
          </div>
          {onRunChannelAction && (
            <div className="w-full sm:w-auto sm:order-2">
              <ProductChannelChips product={product} fullWidthOnMobile busyChannel={busyChannel || null} onRunChannelAction={onRunChannelAction} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function AnalysisStudioView({
  products, analyzingCount, selectedIds, onToggleSelect, onToggleSelectAll,
  onRefresh, onOpenGallery, onOpenFitting, onOpenMobileQuickSave, onTrySampleUpload, onRunChannelAction, onRequestMarkSold, busyChannel,
}: AnalysisStudioViewProps) {
  const selectedInView = selectedIds ? products.filter((p) => selectedIds.has(p.id)).length : 0;
  const allSelectedInView = products.length > 0 && selectedInView === products.length;

  return (
    <div className="space-y-3.5">
      {/* 상단 슬림 스튜디오 헤더 바 (모바일·데스크톱 모두 전체 선택 체크박스 노출) */}
      <div className="rounded-2xl bg-white border border-slate-200 px-3.5 py-2.5 sm:px-5 sm:py-3.5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
          <div className={`${products.length > 0 && analyzingCount === 0 ? 'hidden sm:flex ' : 'flex '}items-center gap-3 min-w-0`}>
            <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
              {analyzingCount > 0 ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-900 truncate tabular-nums">
                {analyzingCount > 0 ? `AI 상품 분석 진행 중 (${analyzingCount}건 처리 중)` : `AI 상품 분석 스튜디오 (총 ${products.length}건)`}
              </h3>
              <p className="text-xs text-slate-500 truncate">
                정면·브랜드택·케어라벨 기준 추출 데이터를 검수하고 추천 시세를 반영하세요.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-2 w-full sm:w-auto shrink-0">
            {products.length > 0 && onToggleSelectAll && (
              <label
                className={`min-h-10 sm:min-h-0 sm:h-8 px-3 rounded-lg border text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap shrink-0 tabular-nums cursor-pointer select-none transition ${
                  selectedInView > 0
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                    : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <input
                  type="checkbox"
                  aria-label="전체 선택"
                  checked={allSelectedInView}
                  onChange={onToggleSelectAll}
                  className="w-4 h-4 accent-emerald-600 cursor-pointer shrink-0"
                />
                <span>{selectedInView > 0 ? `${selectedInView}건 선택` : '전체 선택'}</span>
              </label>
            )}
            <button
              type="button"
              onClick={onTrySampleUpload}
              className="min-h-10 sm:min-h-0 sm:h-8 px-3 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-bold inline-flex items-center whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              샘플 이미지 체험
            </button>
          </div>
        </div>
      </div>

      {/* 상품별 스튜디오 카드 리스트 */}
      <div className="space-y-3.5">
        {products.map((p) => (
          <StudioProductCard
            key={p.id}
            product={p}
            isSelected={Boolean(selectedIds?.has(p.id))}
            onToggleSelect={onToggleSelect}
            onRefresh={onRefresh}
            onOpenGallery={onOpenGallery}
            onOpenFitting={onOpenFitting}
            onOpenMobileQuickSave={onOpenMobileQuickSave}
            onRunChannelAction={onRunChannelAction}
            onRequestMarkSold={onRequestMarkSold}
            busyChannel={busyChannel}
          />
        ))}
      </div>
    </div>
  );
}
