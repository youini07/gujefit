import { useState, useEffect } from 'react';
import { X, Wand2, Layers, RefreshCw, ArrowUp, Trash2, Save, UserCheck } from 'lucide-react';
import { apiFetch, apiFetchBlob } from '../lib/api';
import { removeBackgroundInBrowser } from '../lib/imageTools';
import type { ProductImageItem, ProductItem } from '../../shared/types';
import { isProductRegisteredOnChannel, WORKSPACE_CHANNELS } from './WorkspaceChannelBar';
import { useToast } from './ToastContext';

interface ProductEditDrawerProps {
  product: ProductItem | null;
  onClose: () => void;
  onSaved: (updated: ProductItem) => void;
  onOpenFitting: (product: ProductItem) => void;
}

export function ProductEditDrawer({
  product,
  onClose,
  onSaved,
  onOpenFitting,
}: ProductEditDrawerProps) {
  const toast = useToast();
  const [form, setForm] = useState<ProductItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [workingBg, setWorkingBg] = useState(false);
  const [workingDetail, setWorkingDetail] = useState(false);

  useEffect(() => {
    setForm(product ? { ...product, images: [...product.images] } : null);
  }, [product]);

  if (!product || !form) return null;

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ product: ProductItem }>(`/api/products/${form.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          productCode: (form.productCode || '').trim(),
          styleCode: (form.styleCode || '').trim(),
          productName: form.productName,
          brand: form.brand,
          category: form.category,
          gender: form.gender,
          targetGroup: form.targetGroup,
          color: form.color,
          material: form.material,
          size: form.size,
          realSize: form.realSize,
          condition: form.condition,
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
    setWorkingBg(true);
    try {
      // R2 외부 도메인 CORS 차단을 우회하기 위해 동일 출처 이미지 프록시에서 Blob으로 로드
      const srcBlob = await apiFetchBlob(`/api/products/${form.id}/image-proxy/${srcIdx}`);
      const dataUrl = await removeBackgroundInBrowser(srcBlob, '#FFFFFF');
      const res = await apiFetch<{ product: ProductItem }>(`/api/products/${form.id}/nukki`, {
        method: 'POST',
        body: JSON.stringify({ dataUrl }),
      });
      setForm(res.product);
      onSaved(res.product);
      toast.success('배경제거 대표컷이 1번 대표사진으로 등록되었습니다.');
    } catch (err: any) {
      toast.error('배경제거 오류', err?.message || '배경제거 처리 중 문제가 발생했습니다.');
    } finally {
      setWorkingBg(false);
    }
  };

  const handleGenerateDetailCuts = async () => {
    if (workingDetail) return;
    setWorkingDetail(true);
    try {
      const res = await apiFetch<{ product: ProductItem; generatedCount: number }>(
        `/api/products/${form.id}/detail-cuts`,
        { method: 'POST' }
      );
      setForm(res.product);
      onSaved(res.product);
      toast.success(`8부위 디테일컷 합본 ${res.generatedCount}장이 생성되었습니다.`);
    } catch (err: any) {
      toast.error('디테일컷 생성 실패', err?.message);
    } finally {
      setWorkingDetail(false);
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
      onClick={function (e) {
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
            <h3 className="text-base sm:text-lg font-extrabold text-slate-900">상품 데이터 · 이미지 상세 편집</h3>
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
          {registeredChannelLabels.length > 0 && (
            <div className="px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
              등록 마켓: <strong className="text-slate-800">{registeredChannelLabels.join(' · ')}</strong>
              {' '}— 판매완료 시 타 마켓 일괄 삭제는 워크스페이스의 판매완료 버튼에서 실행할 수 있습니다.
            </div>
          )}

          {/* 이미지 가공 툴바 */}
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

          {/* 텍스트 필드 편집 */}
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
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">판매가격 (원)</label>
              <input
                type="number"
                value={form.salePrice || ''}
                onChange={(e) => setForm({ ...form, salePrice: Number(e.target.value) })}
                className={`${fieldCls} font-bold text-emerald-700 tabular-nums`}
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
              <label className="block text-xs font-bold text-slate-700 mb-1">카테고리</label>
              <input
                type="text"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className={fieldCls}
              />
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
              <label className="block text-xs font-bold text-slate-700 mb-1">실측 (단면,총장 cm)</label>
              <input
                type="text"
                value={form.realSize}
                onChange={(e) => setForm({ ...form, realSize: e.target.value })}
                placeholder="58,72"
                className={`${fieldCls} tabular-nums`}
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
            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1">소재 (케어라벨)</label>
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
            <label className="block text-xs font-bold text-slate-700 mb-1">오픈마켓 상세 설명 (한국어)</label>
            <textarea
              rows={7}
              value={form.marketDescription}
              onChange={(e) => setForm({ ...form, marketDescription: e.target.value })}
              className={`${fieldCls} leading-relaxed`}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">해시태그 (5개 권장)</label>
            <input
              type="text"
              value={form.hashtags}
              onChange={(e) => setForm({ ...form, hashtags: e.target.value })}
              className={fieldCls}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">인스타그램 · SNS 홍보 멘트</label>
            <textarea
              rows={2}
              value={form.snsCaption}
              onChange={(e) => setForm({ ...form, snsCaption: e.target.value })}
              className={fieldCls}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">글로벌 마켓용 영문 설명 (후르츠 등)</label>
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
            {saving ? <RefreshCw className="w-4 h-4 animate-spin shrink-0" /> : <Save className="w-4 h-4 shrink-0" />}
            <span>변경사항 저장</span>
          </button>
        </div>
      </div>
    </div>
  );
}
