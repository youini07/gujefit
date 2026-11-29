import { useState } from 'react';
import { X, Layers, ArrowUp, Trash2, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { ProductItem } from '../../shared/types';
import { useToast } from './ToastContext';

interface ProductImagesGalleryModalProps {
  product: ProductItem | null;
  onClose: () => void;
  onUpdated: (updated: ProductItem) => void;
}

export function ProductImagesGalleryModal({
  product,
  onClose,
  onUpdated,
}: ProductImagesGalleryModalProps) {
  const toast = useToast();
  const [filter, setFilter] = useState<'all' | 'original' | 'detail_cut'>('all');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [regeneratingDetails, setRegeneratingDetails] = useState(false);

  if (!product) return null;

  const filteredWithIndex = product.images
    .map((im, idx) => ({ im, idx }))
    .filter(({ im }) => {
      if (filter === 'all') return true;
      if (filter === 'detail_cut') return im.role === 'detail_cut';
      return im.role !== 'detail_cut';
    });

  const activeEntry =
    filteredWithIndex.find((x) => x.idx === selectedIdx) || filteredWithIndex[0] || null;

  const detailCutCount = product.images.filter((i) => i.role === 'detail_cut').length;
  const origCount = product.images.filter((i) => i.role !== 'detail_cut').length;

  const handleSetAsMain = async (idx: number) => {
    if (idx <= 0) return;
    const next = [...product.images];
    const [picked] = next.splice(idx, 1);
    next.unshift(picked);
    const normalized = next.map((im, i) => ({ ...im, isMain: i === 0 }));
    try {
      const res = await apiFetch<{ product: ProductItem }>(`/api/products/${product.id}`, {
        method: 'PUT',
        body: JSON.stringify({ images: normalized }),
      });
      setSelectedIdx(0);
      onUpdated(res.product);
      toast.success('1번 대표 이미지가 변경되었습니다.');
    } catch (err: any) {
      toast.error('순서 변경 실패', err?.message);
    }
  };

  const handleDeleteImage = async (idx: number) => {
    const next = product.images
      .filter((_, i) => i !== idx)
      .map((im, i) => ({ ...im, isMain: i === 0 }));
    try {
      const res = await apiFetch<{ product: ProductItem }>(`/api/products/${product.id}`, {
        method: 'PUT',
        body: JSON.stringify({ images: next }),
      });
      setSelectedIdx(0);
      onUpdated(res.product);
      toast.info('이미지가 삭제되었습니다.');
    } catch (err: any) {
      toast.error('삭제 실패', err?.message);
    }
  };

  const handleRegenerateDetailCuts = async () => {
    if (regeneratingDetails) return;
    setRegeneratingDetails(true);
    try {
      const res = await apiFetch<{ product: ProductItem; generatedCount: number }>(
        `/api/products/${product.id}/detail-cuts`,
        { method: 'POST' }
      );
      onUpdated(res.product);
      setFilter('detail_cut');
      toast.success(`AI 8부위 디테일컷 합본 ${res.generatedCount}장이 생성되었습니다!`);
    } catch (err: any) {
      toast.error('디테일컷 생성 실패', err?.message);
    } finally {
      setRegeneratingDetails(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={function (e) {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-white rounded-3xl max-w-5xl w-full max-h-[92vh] overflow-hidden flex flex-col shadow-2xl border border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 헤더 */}
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-bold text-emerald-700">
              코드 #{product.seqNum}
              {product.productCode?.trim() ? ` · 관리품번 ${product.productCode.trim()}` : ''} 이미지 검수
            </div>
            <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
              {product.productName}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={regeneratingDetails}
              onClick={() => void handleRegenerateDetailCuts()}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer"
            >
              {regeneratingDetails ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Layers className="w-3.5 h-3.5" />
              )}
              <span>8부위 디테일컷 {detailCutCount > 0 ? '재생성' : '자동생성'} (무료)</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 필터 탭 */}
        <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex gap-2">
          {[
            { key: 'all', label: `전체 이미지 (${product.images.length})` },
            { key: 'original', label: `대표 · 촬영 원본 (${origCount})` },
            { key: 'detail_cut', label: `AI 생성 디테일컷 (${detailCutCount})` },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setFilter(t.key as any)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                filter === t.key
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-slate-200 text-slate-600'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* 본문 좌우 분할 뷰어 */}
        <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* 좌측 확대 이미지 */}
          <div className="lg:col-span-7 bg-slate-100 rounded-2xl border border-slate-200 flex flex-col items-center justify-center p-4 min-h-[380px]">
            {activeEntry ? (
              <>
                <img
                  src={activeEntry.im.url}
                  alt={activeEntry.im.label}
                  className="max-h-[56vh] w-auto object-contain rounded-xl shadow-sm"
                />
                <div className="mt-3 flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-700">
                    #{activeEntry.idx + 1} · {activeEntry.im.label}
                  </span>
                  {activeEntry.idx > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleSetAsMain(activeEntry.idx)}
                      className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ArrowUp className="w-3 h-3" />
                      <span>1번 대표사진으로 지정</span>
                    </button>
                  )}
                </div>
              </>
            ) : (
              <div className="text-xs text-slate-400">해당 분류의 이미지가 없습니다.</div>
            )}
          </div>

          {/* 우측 썸네일 그리드 */}
          <div className="lg:col-span-5 space-y-3">
            <div className="text-xs font-bold text-slate-600">
              클릭하여 확대 확인 (원본 화질이 낮으면 불필요한 디테일컷을 선택 삭제할 수 있습니다)
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              {filteredWithIndex.map(({ im, idx }) => (
                <div
                  key={im.id || idx}
                  onClick={() => setSelectedIdx(idx)}
                  className={`relative aspect-[3/4] rounded-xl overflow-hidden border-2 cursor-pointer group ${
                    activeEntry?.idx === idx ? 'border-emerald-600 ring-2 ring-emerald-200' : 'border-slate-200'
                  }`}
                >
                  <img src={im.url} alt={im.label} className="w-full h-full object-cover" />
                  <span
                    className={`absolute top-1 left-1 px-1.5 py-0.5 rounded text-[10px] font-bold text-white ${
                      idx === 0
                        ? 'bg-emerald-600'
                        : im.role === 'detail_cut'
                        ? 'bg-sky-700/90'
                        : 'bg-slate-900/75'
                    }`}
                  >
                    {idx === 0 ? '대표' : im.role === 'detail_cut' ? '디테일' : `#${idx + 1}`}
                  </span>
                  {product.images.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteImage(idx);
                      }}
                      className="absolute top-1 right-1 p-1 rounded bg-rose-600 text-white opacity-0 group-hover:opacity-100 transition cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
