import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Images,
  Wand2,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Save,
  Eye,
  Sparkles,
  Check,
  AlertCircle,
  UserCheck,
  Tag,
  FileText,
} from 'lucide-react';
import { apiFetch, apiFetchBlob } from '../lib/api';
import { removeBackgroundInBrowser } from '../lib/imageTools';
import { formatMarketTitleWithCode } from '../../shared/priceUtils';
import { getChannelPlacementPreview, STANDARD_CATEGORIES } from '../../shared/categories';
import type { ProductItem, TargetGroup } from '../../shared/types';
import { useToast } from './ToastContext';

interface AnalysisStudioViewProps {
  products: ProductItem[];
  analyzingCount: number;
  onRefresh: () => void;
  onOpenGallery: (product: ProductItem) => void;
  onOpenFitting: (product: ProductItem) => void;
  onTrySampleUpload: () => void;
}

const TARGET_GROUP_OPTIONS: TargetGroup[] = ['여성', '남성', '유니섹스', '키즈'];

function StudioProductCard({
  product,
  onRefresh,
  onOpenGallery,
  onOpenFitting,
}: {
  product: ProductItem;
  onRefresh: () => void;
  onOpenGallery: (product: ProductItem) => void;
  onOpenFitting: (product: ProductItem) => void;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState<ProductItem>(product);
  const [autoCodeInTitle, setAutoCodeInTitle] = useState(true);
  const [showChannelPreview, setShowChannelPreview] = useState(false);
  const [showDescDrawer, setShowDescDrawer] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removingBg, setRemovingBg] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setDraft(product);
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
      const nextCode = draft.productCode.trim() || product.productCode;
      await apiFetch(`/api/products/${product.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          productCode: nextCode,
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
      toast.success(`관리코드 #${nextCode} 상품 데이터가 저장되었습니다.`);
      onRefresh();
    } catch (err: any) {
      toast.error('저장 실패', err?.message);
    } finally {
      setSaving(false);
    }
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
      toast.success('흰배경 대표 사진이 생성되어 반영되었습니다!');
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
      toast.info(`#${product.productCode} AI 재분석을 시작합니다.`);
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
  const previewFinalTitle = autoCodeInTitle
    ? formatMarketTitleWithCode(draft.productName, draft.productCode, 50)
    : draft.productName;

  return (
    <div className="bg-white rounded-3xl border border-slate-200/95 p-5 sm:p-7 shadow-xs hover:shadow-md transition">
      {/* 카드 상단 상태 줄 */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-4 mb-5 border-b border-slate-100">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="px-2.5 py-1 rounded-lg bg-slate-900 text-white font-mono text-xs font-extrabold whitespace-nowrap shrink-0">
            관리코드 #{draft.productCode || product.productCode}
          </span>
          {product.analysisStatus === 'analyzing' ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              구제핏 AI가 브랜드·소재·디테일컷을 분석 중입니다...
            </span>
          ) : product.analysisStatus === 'failed' ? (
            <button
              type="button"
              onClick={() => void handleReanalyze()}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold cursor-pointer"
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>분석 재시도 필요 ({product.analysisError || '클릭하여 재분석'})</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-extrabold">
              <CheckCircle2 className="w-3.5 h-3.5" />
              AI 분석 완료
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleReanalyze()}
            className="px-3 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-600 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>AI 다시 분석</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveCard()}
            className={`px-4 py-1.5 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition cursor-pointer ${
              dirty
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}
          >
            {saving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>{dirty ? '수정내용 저장' : '저장됨'}</span>
          </button>
        </div>
      </div>

      {/* 본문: 좌측 이미지 스튜디오 / 우측 구조화 인라인 폼 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* 좌측 대표 이미지 & 전체보기 · 디테일컷 안내 */}
        <div className="lg:col-span-4 flex flex-col gap-2.5">
          <div
            onClick={() => onOpenGallery(product)}
            className="relative aspect-[3/4] rounded-2xl overflow-hidden bg-slate-100 border border-slate-200 cursor-pointer group"
          >
            {product.thumbnailUrl && (
              <img
                src={product.thumbnailUrl}
                alt={product.productName}
                className="w-full h-full object-cover group-hover:scale-[1.02] transition duration-300"
              />
            )}

            {/* 디테일컷 안내 플로팅 배지 */}
            <div className="absolute inset-x-3 bottom-3 rounded-xl bg-slate-900/88 backdrop-blur-xs text-white px-3 py-2.5 text-center shadow-lg">
              <div className="text-[11px] font-extrabold text-emerald-300">
                {detailCount > 0
                  ? `8부위 디테일컷 ${detailCount}장 생성 완료`
                  : '원본·라벨 및 디테일컷 크게 보기'}
              </div>
              <div className="text-[10px] text-slate-300 mt-0.5">
                원본 화질이 낮으면 디테일컷이 생략되거나 편집에서 제외할 수 있습니다
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onOpenGallery(product)}
            className="w-full py-2.5 px-4 rounded-xl border border-slate-300 hover:border-emerald-600 hover:bg-emerald-50/40 text-xs font-extrabold text-slate-800 flex items-center justify-center gap-1.5 transition cursor-pointer"
          >
            <Images className="w-4 h-4 text-emerald-600" />
            <span>이미지 모두 보기 ({product.images.length}장)</span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={removingBg}
              onClick={() => void handleQuickNukki()}
              className="py-2 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
            >
              <Wand2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>{removingBg ? '분리중...' : '무료 흰배경 누끼'}</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenFitting(product)}
              className="py-2 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <UserCheck className="w-3.5 h-3.5 text-emerald-700" />
              <span>AI 모델착샷</span>
            </button>
          </div>
        </div>

        {/* 우측 상품 분석 데이터 구조화 인라인 폼 */}
        <div className="lg:col-span-8 space-y-4">
          {/* 1행: 상품명 + 코드 자동입력 토글 */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-extrabold text-slate-700">상품명</label>
              <span className="text-[11px] text-slate-400 truncate max-w-[65%]">
                마켓 출력 제목: <strong className="text-slate-600">{previewFinalTitle}</strong>
              </span>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={draft.productName}
                onChange={(e) => updateField('productName', e.target.value)}
                placeholder="AI 추출 상품명"
                className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-bold text-slate-900 focus:outline-none focus:border-emerald-600"
              />
              <button
                type="button"
                onClick={() => setAutoCodeInTitle((v) => !v)}
                title="엑셀 내보내기 및 원클릭 복사 시 상품명 뒤에 (No-코드) 자동 표기 여부"
                className={`px-3 py-1.5 rounded-xl border text-[11px] font-extrabold leading-tight shrink-0 cursor-pointer ${
                  autoCodeInTitle
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                    : 'border-slate-200 bg-slate-50 text-slate-400'
                }`}
              >
                <div>{autoCodeInTitle ? 'ON' : 'OFF'}</div>
                <div className="text-[9px] font-semibold">코드표기</div>
              </button>
            </div>
          </div>

          {/* 2행: 관리코드 & 가격 & 색상 */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-extrabold text-slate-700 mb-1">관리코드</label>
              <input
                type="text"
                value={draft.productCode || ''}
                onChange={(e) => updateField('productCode', e.target.value)}
                placeholder="예: A001"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-mono font-bold text-slate-900 focus:outline-none focus:border-emerald-600"
              />
            </div>
            <div>
              <label className="block text-xs font-extrabold text-slate-700 mb-1">가격 (판매가)</label>
              <div className="relative">
                <input
                  type="number"
                  value={draft.salePrice || ''}
                  onChange={(e) => updateField('salePrice', Number(e.target.value))}
                  placeholder="판매가를 입력하세요"
                  className="w-full px-3.5 py-2.5 pr-9 rounded-xl border border-slate-300 text-sm font-extrabold text-emerald-700 focus:outline-none focus:border-emerald-600"
                />
                <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                  원
                </span>
              </div>
            </div>
            <div>
              <label className="block text-xs font-extrabold text-slate-700 mb-1">색상</label>
              <input
                type="text"
                value={draft.color || ''}
                onChange={(e) => updateField('color', e.target.value)}
                placeholder="예: 블랙 / 화이트 배색"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:border-emerald-600"
              />
            </div>
          </div>

          {/* 3행: 브랜드 & 상품군 알약 탭 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-extrabold text-slate-700 mb-1">브랜드</label>
              <input
                type="text"
                value={draft.brand}
                onChange={(e) => updateField('brand', e.target.value)}
                placeholder="브랜드명"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold focus:outline-none focus:border-emerald-600"
              />
            </div>
            <div>
              <label className="block text-xs font-extrabold text-slate-700 mb-1">상품군</label>
              <div className="grid grid-cols-4 gap-1.5 pt-0.5">
                {TARGET_GROUP_OPTIONS.map((tg) => {
                  const selected = (draft.targetGroup || draft.gender || '남성') === tg;
                  return (
                    <button
                      key={tg}
                      type="button"
                      onClick={() => updateField('targetGroup', tg)}
                      className={`py-2 rounded-full text-xs font-extrabold border transition cursor-pointer ${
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
          </div>

          {/* 4행: 소재(케어라벨) & 카테고리 + 쇼핑몰별 게시 위치 미리보기 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-extrabold text-slate-700 mb-1">
                소재 (케어라벨 인식)
              </label>
              <input
                type="text"
                value={draft.material || ''}
                onChange={(e) => updateField('material', e.target.value)}
                placeholder="예: 면 100%, 나일론 100%"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:border-emerald-600"
              />
            </div>
            <div className="relative">
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-extrabold text-slate-700">카테고리</label>
                <button
                  type="button"
                  onClick={() => setShowChannelPreview((v) => !v)}
                  className="text-[11px] font-bold text-emerald-700 hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <Eye className="w-3 h-3" />
                  <span>쇼핑몰별 게시 위치 미리보기</span>
                </button>
              </div>
              <select
                value={draft.category || '상의 > 반팔티'}
                onChange={(e) => updateField('category', e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm bg-white font-semibold focus:outline-none focus:border-emerald-600"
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
                <div className="mt-2 p-3.5 rounded-2xl bg-slate-900 text-slate-100 text-xs space-y-1.5 shadow-xl">
                  <div className="font-extrabold text-emerald-400 mb-1 flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5 shrink-0" />
                    <span>오픈마켓별 자동 매핑 카테고리</span>
                  </div>
                  <div>• <strong>번개장터:</strong> {placement.bunjang}</div>
                  <div>• <strong>스마트스토어:</strong> {placement.naver}</div>
                  <div>• <strong>카페24 자사몰:</strong> {placement.cafe24}</div>
                  <div>• <strong>구제로:</strong> {placement.gujero}</div>
                </div>
              )}
            </div>
          </div>

          {/* 5행: 사이즈/실측 & 컨디션 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-extrabold text-slate-700 mb-1">표기 사이즈</label>
                <input
                  type="text"
                  value={draft.size}
                  onChange={(e) => updateField('size', e.target.value)}
                  placeholder="예: 105 / L"
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-extrabold text-slate-700 mb-1">
                  실측 (단면,총장)
                </label>
                <input
                  type="text"
                  value={draft.realSize}
                  onChange={(e) => updateField('realSize', e.target.value)}
                  placeholder="58,72"
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-extrabold text-slate-700 mb-1">컨디션</label>
              <select
                value={draft.condition || '사용감 적음'}
                onChange={(e) => updateField('condition', e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm bg-white font-semibold"
              >
                <option value="새상품">새상품 (미사용)</option>
                <option value="사용감 없음">최상 · 사용감 없음</option>
                <option value="사용감 적음">좋음 · 사용감 적음</option>
                <option value="사용감 많음">빈티지 · 사용감 있음</option>
              </select>
            </div>
          </div>

          {/* 6행: 접이식 마켓 상세설명 & 해시태그 에디터 */}
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setShowDescDrawer((v) => !v)}
              className="w-full py-2.5 px-4 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs font-bold text-slate-700 flex items-center justify-between cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span>AI 생성 상세 본문 & 해시태그 확인·수정</span>
              </span>
              {showDescDrawer ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </button>

            {showDescDrawer && (
              <div className="mt-3 space-y-3 p-4 rounded-2xl bg-slate-50 border border-slate-200">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    오픈마켓 상세 설명
                  </label>
                  <textarea
                    rows={5}
                    value={draft.marketDescription}
                    onChange={(e) => updateField('marketDescription', e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm leading-relaxed"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">추천 해시태그</label>
                  <input
                    type="text"
                    value={draft.hashtags}
                    onChange={(e) => updateField('hashtags', e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm"
                  />
                </div>
                {dirty && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleSaveCard()}
                      className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>본문 및 전체 항목 저장하기</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function AnalysisStudioView({
  products,
  analyzingCount,
  onRefresh,
  onOpenGallery,
  onOpenFitting,
  onTrySampleUpload,
}: AnalysisStudioViewProps) {
  return (
    <div className="space-y-5">
      {/* 상단 구제핏 AI 분석 완료 · 촬영 가이드 헤더 */}
      <div className="rounded-3xl bg-white border border-slate-200 p-5 sm:p-6 shadow-2xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              {analyzingCount > 0 ? (
                <RefreshCw className="w-5 h-5 animate-spin" />
              ) : (
                <Sparkles className="w-5 h-5" />
              )}
            </div>
            <div>
              <h3 className="text-lg sm:text-xl font-extrabold text-slate-900">
                {analyzingCount > 0
                  ? `구제핏 AI 상품 분석 진행 중 (${analyzingCount}건 대기·처리 중)`
                  : `구제핏 AI 상품 분석 리포트 (총 ${products.length}건)`}
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 mt-1">
                추출된 상품 데이터를 검수·수정한 뒤 채널별 엑셀 출력 및 자동 업로드를 진행하세요.
              </p>
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-4">
            <div className="text-xs text-slate-600">
              <strong className="text-slate-900 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>인식 정확도 안내</span>
              </strong>
              <div className="text-[11px] text-slate-500 mt-0.5">
                정면·브랜드택·소재 라벨 3장이 선명할수록 정확도가 높아집니다.
              </div>
            </div>
            <button
              type="button"
              onClick={onTrySampleUpload}
              className="px-3 py-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-bold whitespace-nowrap cursor-pointer"
            >
              샘플 이미지 체험
            </button>
          </div>
        </div>
      </div>

      {/* 상품별 스튜디오 카드 리스트 */}
      <div className="space-y-5">
        {products.map((p) => (
          <StudioProductCard
            key={p.id}
            product={p}
            onRefresh={onRefresh}
            onOpenGallery={onOpenGallery}
            onOpenFitting={onOpenFitting}
          />
        ))}
      </div>
    </div>
  );
}
