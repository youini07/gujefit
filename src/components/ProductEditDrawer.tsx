import { useState, useEffect, useRef } from 'react';
import {
  AlertCircle,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Eye,
  Layers,
  RefreshCw,
  Save,
  Tag,
  Trash2,
  UserCheck,
  Wand2,
  X,
} from 'lucide-react';
import { apiFetch, apiFetchBlob } from '../lib/api';
import { removeBackgroundInBrowser } from '../lib/imageTools';
import { getChannelPlacementPreview, STANDARD_CATEGORIES } from '../../shared/categories';
import type { ProductImageItem, ProductItem, TargetGroup } from '../../shared/types';
import { MarketLogo } from './MarketLogo';
import { ProductPriceResearchBox } from './ProductPriceResearchBox';
import { isProductRegisteredOnChannel, WORKSPACE_CHANNELS } from './WorkspaceChannelBar';
import { useToast } from './ToastContext';

interface ProductEditDrawerProps {
  product: ProductItem | null;
  onClose: () => void;
  onSaved: (updated: ProductItem) => void;
  onOpenFitting: (product: ProductItem) => void;
  onOpenQuickSave?: (product: ProductItem) => void;
}

const TARGET_GROUP_OPTIONS: TargetGroup[] = ['남성', '여성', '유니섹스', '키즈'];

const CONDITION_OPTIONS = [
  { value: '새상품', label: '새상품 (미사용)' },
  { value: '사용감 없음', label: '사용감 없음 (최상)' },
  { value: '사용감 적음', label: '사용감 적음 (좋음)' },
  { value: '사용감 많음', label: '사용감 많음 (빈티지)' },
] as const;

export function ProductEditDrawer({
  product,
  onClose,
  onSaved,
  onOpenFitting,
  onOpenQuickSave,
}: ProductEditDrawerProps) {
  const toast = useToast();
  const [form, setForm] = useState<ProductItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [workingBg, setWorkingBg] = useState(false);
  const [workingDetail, setWorkingDetail] = useState(false);
  const [reanalyzing, setReanalyzing] = useState(false);
  const [showChannelPreview, setShowChannelPreview] = useState(false);
  const activeProductIdRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      activeProductIdRef.current = null;
    };
  }, []);

  useEffect(() => {
    activeProductIdRef.current = product ? product.id : null;
    if (!product) {
      setForm(null);
      setShowChannelPreview(false);
      setWorkingBg(false);
      setWorkingDetail(false);
      setReanalyzing(false);
      return;
    }
    setForm((prev) => {
      // 드로어를 새로 열었거나 다른 상품으로 전환된 경우 폼 전체를 초기화합니다.
      if (!prev || prev.id !== product.id) {
        setShowChannelPreview(false);
        setWorkingBg(false);
        setWorkingDetail(false);
        setReanalyzing(false);
        return { ...product, images: [...product.images] };
      }
      // 같은 상품에서 AI 재분석이 완료 또는 실패로 전환되면 서버의 최신 분석 결과를 반영합니다.
      if (prev.analysisStatus === 'analyzing' && product.analysisStatus !== 'analyzing') {
        return { ...product, images: [...product.images] };
      }
      return prev;
    });
  }, [product]);

  if (!product || !form) return null;

  const activeTargetGroup: TargetGroup =
    form.targetGroup || (form.gender === '여성' ? '여성' : '남성');
  const currentCategory = form.category || '상의 > 반팔티';
  const currentCondition = form.condition || '사용감 적음';
  const hasCustomCategory =
    Boolean(form.category) && !(STANDARD_CATEGORIES as readonly string[]).includes(form.category);
  const hasCustomCondition =
    Boolean(form.condition) &&
    !CONDITION_OPTIONS.some((opt) => opt.value === form.condition);
  const placement = getChannelPlacementPreview(currentCategory, activeTargetGroup);
  const isAnalyzing = reanalyzing || form.analysisStatus === 'analyzing';

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const resolvedGender = activeTargetGroup === '여성' ? '여성' : '남성';
      const res = await apiFetch<{ product: ProductItem }>(`/api/products/${form.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          productCode: (form.productCode || '').trim(),
          styleCode: (form.styleCode || '').trim(),
          productName: form.productName,
          brand: form.brand,
          category: currentCategory,
          gender: resolvedGender,
          targetGroup: activeTargetGroup,
          color: form.color,
          material: form.material,
          size: form.size,
          realSize: form.realSize,
          condition: currentCondition,
          defect: form.defect,
          salePrice: form.salePrice,
          originalPrice: form.originalPrice,
          marketDescription: form.marketDescription,
          hashtags: form.hashtags,
          snsCaption: form.snsCaption,
          nameEN: form.nameEN,
          descEN: form.descEN,
          images: form.images,
        }),
      });
      toast.success('상품 정보가 저장되었습니다.');
      onSaved(res.product);
      onClose();
    } catch (err: any) {
      toast.error('저장 실패', err?.message);
    } finally {
      setSaving(false);
    }
  };

  const handleMakeFirstMain = (idx: number) => {
    if (idx <= 0) return;
    const next = [...form.images];
    const [picked] = next.splice(idx, 1);
    next.unshift(picked);
    setForm({
      ...form,
      images: next.map((im, i) => ({ ...im, isMain: i === 0 })),
    });
  };

  const handleRemoveImage = (idx: number) => {
    const next = form.images
      .filter((_, i) => i !== idx)
      .map((im, i) => ({ ...im, isMain: i === 0 }));
    setForm({ ...form, images: next });
  };

  const handleCreateNukki = async () => {
    const origIdx = form.images.findIndex((i) => i.role === 'original');
    const srcIdx = origIdx >= 0 ? origIdx : 0;
    const src = form.images[srcIdx];
    if (!src || workingBg) return;
    const targetId = form.id;
    setWorkingBg(true);
    try {
      // R2 외부 도메인 CORS 차단을 우회하기 위해 동일 출처 이미지 프록시에서 Blob으로 로드
      const srcBlob = await apiFetchBlob(`/api/products/${targetId}/image-proxy/${srcIdx}`);
      const dataUrl = await removeBackgroundInBrowser(srcBlob, '#FFFFFF');
      const res = await apiFetch<{ product: ProductItem }>(`/api/products/${targetId}/nukki`, {
        method: 'POST',
        body: JSON.stringify({ dataUrl }),
      });
      setForm((prev) =>
        prev && prev.id === targetId
          ? {
              ...prev,
              images: [...res.product.images],
              thumbnailUrl: res.product.thumbnailUrl,
            }
          : prev
      );
      onSaved(res.product);
      toast.success('배경제거 대표컷이 1번 대표사진으로 등록되었습니다.');
    } catch (err: any) {
      toast.error('배경제거 오류', err?.message || '배경제거 처리 중 문제가 발생했습니다.');
    } finally {
      if (activeProductIdRef.current === targetId) {
        setWorkingBg(false);
      }
    }
  };

  const handleGenerateDetailCuts = async () => {
    if (workingDetail) return;
    const targetId = form.id;
    setWorkingDetail(true);
    try {
      const res = await apiFetch<{ product: ProductItem; generatedCount: number }>(
        `/api/products/${targetId}/detail-cuts`,
        { method: 'POST' }
      );
      setForm((prev) =>
        prev && prev.id === targetId
          ? {
              ...prev,
              images: [...res.product.images],
              thumbnailUrl: res.product.thumbnailUrl,
            }
          : prev
      );
      onSaved(res.product);
      toast.success(`8부위 디테일컷 합본 ${res.generatedCount}장이 생성되었습니다.`);
    } catch (err: any) {
      toast.error('디테일컷 생성 실패', err?.message);
    } finally {
      if (activeProductIdRef.current === targetId) {
        setWorkingDetail(false);
      }
    }
  };

  const handleReanalyze = async () => {
    if (isAnalyzing) return;
    const targetId = form.id;
    const targetSeqNum = form.seqNum;
    const fallbackUpdated: ProductItem = {
      ...form,
      analysisStatus: 'analyzing',
      analysisError: '',
    };
    setReanalyzing(true);
    try {
      const res = await apiFetch<{ success?: boolean; product?: ProductItem }>(
        `/api/products/${targetId}/reanalyze`,
        { method: 'POST' }
      );
      const syncedProduct = res?.product || fallbackUpdated;
      setForm((prev) =>
        prev && prev.id === targetId
          ? {
              ...prev,
              analysisStatus: syncedProduct.analysisStatus || 'analyzing',
              analysisError: syncedProduct.analysisError || '',
            }
          : prev
      );
      toast.info(`코드 #${targetSeqNum} AI 재분석을 시작합니다.`);
      onSaved(syncedProduct);
    } catch (err: any) {
      toast.error('재분석 요청 실패', err?.message || 'AI 재분석 요청 중 문제가 발생했습니다.');
    } finally {
      if (activeProductIdRef.current === targetId) {
        setReanalyzing(false);
      }
    }
  };

  const fieldCls =
    'w-full min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition';
  const registeredChannelLabels = WORKSPACE_CHANNELS.filter((ch) =>
    isProductRegisteredOnChannel(product, ch.key)
  ).map((ch) => ch.label);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex justify-end"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-white w-full sm:max-w-2xl h-full overflow-hidden shadow-2xl sm:border-l border-slate-200 flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 flex items-center justify-between gap-3 border-b border-slate-200 bg-white shrink-0">
          <div className="min-w-0">
            <div className="text-xs font-bold text-emerald-700 font-mono tabular-nums truncate">
              코드 #{form.seqNum}
              {(form.productCode || '').trim()
                ? ` · 관리품번 ${(form.productCode || '').trim()}`
                : ''}
            </div>
            <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
              상품 데이터 · 이미지 상세 편집
            </h3>
          </div>
          <button
            type="button"
            aria-label="닫기"
            onClick={onClose}
            className="min-w-10 min-h-10 inline-flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5 space-y-5">
          {form.analysisStatus === 'failed' && (
            <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2 text-xs text-rose-800">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="min-w-0 leading-relaxed">
                <span className="font-bold text-rose-900">AI 분석에 실패했습니다.</span>{' '}
                <span>{form.analysisError || '아래 AI 재분석 버튼으로 다시 시도해 주세요.'}</span>
              </div>
            </div>
          )}

          {registeredChannelLabels.length > 0 && (
            <div className="px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
              등록 마켓: <strong className="text-slate-800">{registeredChannelLabels.join(' · ')}</strong>
              {' '}— 판매완료 시 타 마켓 일괄 삭제는 워크스페이스의 판매완료 버튼에서 실행할 수 있습니다.
            </div>
          )}

          {/* 이미지 가공 및 상품 액션 툴바 */}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={workingBg}
              onClick={() => void handleCreateNukki()}
              className="min-h-10 sm:min-h-0 sm:h-9 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-55 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <Wand2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>{workingBg ? '배경제거 중...' : '무료 배경제거(누끼) 생성'}</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenFitting(form)}
              className="min-h-10 sm:min-h-0 sm:h-9 px-3 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <UserCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
              <span>AI 모델 착샷 생성</span>
            </button>
            <button
              type="button"
              disabled={workingDetail}
              onClick={() => void handleGenerateDetailCuts()}
              className="min-h-10 sm:min-h-0 sm:h-9 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-55 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>{workingDetail ? '합성 중...' : '8부위 디테일컷 합본 4장 생성'}</span>
            </button>
            {onOpenQuickSave && (
              <button
                type="button"
                onClick={() => onOpenQuickSave(form)}
                title="당근 사진 저장 · 실측 복사"
                className="min-h-10 sm:min-h-0 sm:h-9 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                <MarketLogo market="daangn" size="2xs" />
                <span>당근 저장</span>
              </button>
            )}
            <button
              type="button"
              disabled={isAnalyzing}
              onClick={() => void handleReanalyze()}
              className={`min-h-10 sm:min-h-0 sm:h-9 px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-55 ${
                form.analysisStatus === 'failed'
                  ? 'border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700'
                  : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
              }`}
            >
              <RefreshCw
                className={`w-3.5 h-3.5 shrink-0 ${isAnalyzing ? 'animate-spin' : ''} ${
                  form.analysisStatus === 'failed' ? 'text-rose-600' : 'text-slate-600'
                }`}
              />
              <span>{isAnalyzing ? 'AI 분석 중...' : 'AI 재분석'}</span>
            </button>
          </div>

          {/* 이미지 리스트 및 순서 조정 */}
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2.5">
            {form.images.map((im: ProductImageItem, idx: number) => (
              <div
                key={im.id || idx}
                className={`relative rounded-xl overflow-hidden aspect-[3/4] border ${
                  idx === 0 ? 'border-2 border-emerald-600' : 'border-slate-200'
                } bg-slate-100 group`}
              >
                <img src={im.url} alt={im.label} className="w-full h-full object-cover" />
                <span
                  className={`absolute top-1 left-1 px-1.5 py-0.5 rounded text-white text-[10px] font-bold tabular-nums ${
                    idx === 0 ? 'bg-emerald-600' : 'bg-slate-900/80'
                  }`}
                >
                  {idx === 0 ? '대표' : `#${idx + 1}`}
                </span>
                <div className="absolute inset-x-1 bottom-1 flex justify-between gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition">
                  {idx > 0 && (
                    <button
                      type="button"
                      onClick={() => handleMakeFirstMain(idx)}
                      title="1번 대표로 올리기"
                      className="px-1.5 py-1 rounded bg-slate-900/90 hover:bg-slate-900 text-white text-[10px] font-bold inline-flex items-center gap-0.5 whitespace-nowrap cursor-pointer"
                    >
                      <ArrowUp className="w-3 h-3 shrink-0" />
                      <span>대표</span>
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="이미지 삭제"
                    onClick={() => handleRemoveImage(idx)}
                    className="p-1 rounded bg-rose-600 hover:bg-rose-700 text-white ml-auto cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* 텍스트 · 분류 · 시세 필드 편집 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1">상품명</label>
              <input
                type="text"
                value={form.productName}
                onChange={(e) => setForm({ ...form, productName: e.target.value })}
                className={`${fieldCls} font-semibold`}
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                관리품번 (사업장 보관코드)
              </label>
              <input
                type="text"
                value={form.productCode || ''}
                onChange={(e) => setForm({ ...form, productCode: e.target.value })}
                placeholder="예: A-01, MC9-001"
                className={`${fieldCls} font-mono`}
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                품번 (케어라벨 · 제조사)
              </label>
              <input
                type="text"
                value={form.styleCode || ''}
                onChange={(e) => setForm({ ...form, styleCode: e.target.value })}
                placeholder="예: NF0A3C8D (시세검색 기준)"
                className={`${fieldCls} font-mono`}
              />
            </div>

            {/* 판매가격 입력 + 2단계 추천가 검색 박스 */}
            <div className="sm:col-span-2 space-y-2.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">판매가격 (원)</label>
                <div className="relative">
                  <input
                    type="number"
                    value={form.salePrice || ''}
                    onChange={(e) => setForm({ ...form, salePrice: Number(e.target.value) })}
                    placeholder="판매가를 입력하세요"
                    className={`${fieldCls} pr-8 font-bold text-emerald-700 tabular-nums`}
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400 pointer-events-none">
                    원
                  </span>
                </div>
              </div>

              <ProductPriceResearchBox
                product={form}
                styleCode={form.styleCode || ''}
                salePrice={form.salePrice}
                onApplyPrice={(price) =>
                  setForm((prev) => (prev ? { ...prev, salePrice: price } : prev))
                }
                onResearchSynced={(payload) => {
                  const { productId, priceResearch, resolvedStyleCode, updatedProduct } = payload;
                  const nextStyleCode =
                    resolvedStyleCode && !(form.styleCode || '').trim()
                      ? resolvedStyleCode
                      : form.styleCode;
                  setForm((prev) => {
                    if (!prev || prev.id !== productId) return prev;
                    const mergedStyleCode =
                      resolvedStyleCode && !(prev.styleCode || '').trim()
                        ? resolvedStyleCode
                        : prev.styleCode;
                    return {
                      ...prev,
                      priceResearch,
                      styleCode: mergedStyleCode,
                    };
                  });
                  if (updatedProduct) {
                    onSaved(updatedProduct);
                  } else if (form.id === productId) {
                    onSaved({
                      ...form,
                      priceResearch,
                      styleCode: nextStyleCode,
                    });
                  }
                }}
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">브랜드</label>
              <input
                type="text"
                value={form.brand}
                onChange={(e) => setForm({ ...form, brand: e.target.value })}
                className={fieldCls}
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">색상</label>
              <input
                type="text"
                value={form.color || ''}
                onChange={(e) => setForm({ ...form, color: e.target.value })}
                placeholder="예: 네이비 / 아이보리"
                className={fieldCls}
              />
            </div>

            {/* 상품군 4종 토글 */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">상품군</label>
              <div className="grid grid-cols-4 gap-1.5">
                {TARGET_GROUP_OPTIONS.map((tg) => {
                  const selected = activeTargetGroup === tg;
                  return (
                    <button
                      key={tg}
                      type="button"
                      onClick={() =>
                        setForm({
                          ...form,
                          targetGroup: tg,
                          gender: tg === '여성' ? '여성' : '남성',
                        })
                      }
                      className={`min-h-10 px-1 rounded-xl text-xs font-bold border whitespace-nowrap transition cursor-pointer ${
                        selected
                          ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {tg}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 컨디션 드롭다운 */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">컨디션</label>
              <select
                value={currentCondition}
                onChange={(e) => setForm({ ...form, condition: e.target.value })}
                className={`${fieldCls} font-semibold`}
              >
                {hasCustomCondition && <option value={form.condition}>{form.condition}</option>}
                {CONDITION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {/* 표준 42종 카테고리 + 접이식 채널별 게시 위치 미리보기 */}
            <div className="sm:col-span-2">
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-xs font-bold text-slate-700 whitespace-nowrap">카테고리</label>
                <button
                  type="button"
                  aria-expanded={showChannelPreview}
                  onClick={() => setShowChannelPreview((v) => !v)}
                  className="text-xs font-bold text-emerald-700 hover:text-emerald-800 inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5 shrink-0" />
                  <span>게시 위치 미리보기</span>
                  {showChannelPreview ? (
                    <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                  )}
                </button>
              </div>
              <select
                value={currentCategory}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className={`${fieldCls} font-semibold`}
              >
                {hasCustomCategory && <option value={form.category}>{form.category}</option>}
                {STANDARD_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>

              {showChannelPreview && (
                <div className="mt-2 p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
                  <div className="font-extrabold text-slate-900 flex items-center gap-1.5 pb-1 border-b border-slate-200/80">
                    <Tag className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>채널별 자동 매핑 카테고리</span>
                  </div>
                  <div className="pt-0.5">
                    <strong className="text-slate-900">번개장터:</strong> {placement.bunjang}
                  </div>
                  <div>
                    <strong className="text-slate-900">스마트스토어:</strong> {placement.naver}
                  </div>
                  <div>
                    <strong className="text-slate-900">카페24:</strong> {placement.cafe24}
                  </div>
                  <div>
                    <strong className="text-slate-900">구제로:</strong> {placement.gujero}
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">표기 사이즈</label>
              <input
                type="text"
                value={form.size}
                onChange={(e) => setForm({ ...form, size: e.target.value })}
                className={fieldCls}
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                실측 (단면,총장 cm)
              </label>
              <input
                type="text"
                value={form.realSize}
                onChange={(e) => setForm({ ...form, realSize: e.target.value })}
                placeholder="58,72"
                className={`${fieldCls} tabular-nums`}
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                소재 (케어라벨)
              </label>
              <input
                type="text"
                value={form.material || ''}
                onChange={(e) => setForm({ ...form, material: e.target.value })}
                placeholder="예: 면 100%"
                className={fieldCls}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              오픈마켓 상세 설명 (한국어)
            </label>
            <textarea
              rows={7}
              value={form.marketDescription}
              onChange={(e) => setForm({ ...form, marketDescription: e.target.value })}
              className={`${fieldCls} leading-relaxed`}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              해시태그 (5개 권장)
            </label>
            <input
              type="text"
              value={form.hashtags}
              onChange={(e) => setForm({ ...form, hashtags: e.target.value })}
              className={fieldCls}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              인스타그램 · SNS 홍보 멘트
            </label>
            <textarea
              rows={2}
              value={form.snsCaption}
              onChange={(e) => setForm({ ...form, snsCaption: e.target.value })}
              className={fieldCls}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              글로벌 마켓용 영문 설명 (후르츠 등)
            </label>
            <textarea
              rows={4}
              value={form.descEN}
              onChange={(e) => setForm({ ...form, descEN: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
            />
          </div>
        </div>

        <div className="px-4 sm:px-6 pt-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] sm:py-3.5 bg-white border-t border-slate-200 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-10 h-10 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-bold text-slate-600 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            취소
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="min-h-10 h-10 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            {saving ? (
              <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
            ) : (
              <Save className="w-4 h-4 shrink-0" />
            )}
            <span>변경사항 저장</span>
          </button>
        </div>
      </div>
    </div>
  );
}
