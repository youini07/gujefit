import { useMemo, useState } from 'react';
import {
  Search, FileSpreadsheet, Upload, Trash2, Edit3, CheckCircle2, RefreshCw,
  RotateCcw, Plus, LayoutGrid, List, Package, Image as ImageIcon, UserCheck,
} from 'lucide-react';
import { apiDownloadFile, apiFetch } from '../lib/api';
import type { ProductItem, ProductStatus } from '../../shared/types';
import { AnalysisStudioView } from '../components/AnalysisStudioView';
import { ProductImagesGalleryModal } from '../components/ProductImagesGalleryModal';
import { useToast } from '../components/ToastContext';

interface ProductListPageProps {
  products: ProductItem[];
  analyzingCount: number;
  viewMode: 'studio' | 'table';
  onChangeViewMode: (mode: 'studio' | 'table') => void;
  onRefresh: () => void;
  onOpenUploadModal: (mode?: 'checklist' | 'sample') => void;
  onEditProduct: (product: ProductItem) => void;
  onFittingProduct: (product: ProductItem) => void;
}

const isActivePid = (raw?: string) => {
  const pid = (raw || '').trim();
  return Boolean(pid && pid !== '삭제됨' && pid !== '미등록' && !/^d/i.test(pid));
};

// 구제로 및 4대 오픈마켓에 실제 등록된 채널 배지 목록을 반환합니다.
function getRegisteredChannels(p: ProductItem): string[] {
  const list: string[] = [];
  if (p.gujeroStatus === '등록완료') list.push('구제로');
  if (isActivePid(p.bunjangPid)) list.push('번장');
  if (isActivePid(p.joongnaPid)) list.push('중고나라');
  if (isActivePid(p.fruitsPid)) list.push('후르츠');
  if (isActivePid(p.charanPid)) list.push('차란');
  return list;
}

export function ProductListPage({
  products, analyzingCount, viewMode, onChangeViewMode, onRefresh,
  onOpenUploadModal, onEditProduct, onFittingProduct,
}: ProductListPageProps) {
  const toast = useToast();
  const [statusFilter, setStatusFilter] = useState<'onsale' | 'sold' | 'all'>('onsale');
  const [query, setQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [codeDrafts, setCodeDrafts] = useState<Record<number, string>>({});
  const [priceDrafts, setPriceDrafts] = useState<Record<number, string>>({});
  const [uploadingGujero, setUploadingGujero] = useState(false);
  const [deletingGujero, setDeletingGujero] = useState(false);
  const [galleryProduct, setGalleryProduct] = useState<ProductItem | null>(null);

  const formatProductLabel = (p: ProductItem) =>
    p.productCode ? `${p.productCode} (#${p.seqNum})` : `코드 #${p.seqNum}`;

  const filtered = useMemo(() => {
    return products.filter((p) => {
      if (statusFilter === 'onsale' && p.status === 'sold') return false;
      if (statusFilter === 'sold' && p.status !== 'sold') return false;
      const q = query.trim().toLowerCase();
      if (!q) return true;
      return (
        String(p.seqNum).includes(q) ||
        `#${p.seqNum}`.includes(q) ||
        (p.productCode || '').toLowerCase().includes(q) ||
        (p.styleCode || '').toLowerCase().includes(q) ||
        p.productName.toLowerCase().includes(q) ||
        p.brand.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        (p.material || '').toLowerCase().includes(q)
      );
    });
  }, [products, statusFilter, query]);

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    const visibleIds = filtered.map((p) => p.id);
    const allChecked = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
    setSelectedIds(allChecked ? new Set() : new Set(visibleIds));
  };

  // 테이블 뷰에서 사업장 보관용 관리품번을 즉시 인라인 수정·저장합니다.
  const handleSaveInlineCode = async (p: ProductItem) => {
    const raw = codeDrafts[p.id];
    if (raw === undefined) return;
    const trimmed = raw.trim();
    if (trimmed === (p.productCode || '').trim()) return;
    try {
      await apiFetch(`/api/products/${p.id}`, {
        method: 'PUT',
        body: JSON.stringify({ productCode: trimmed }),
      });
      setCodeDrafts((prev) => ({ ...prev, [p.id]: trimmed }));
      toast.success(`코드 #${p.seqNum} 관리품번이 저장되었습니다.`);
      onRefresh();
    } catch (err: any) {
      toast.error('관리품번 수정 실패', err?.message);
    }
  };

  const handleSaveInlinePrice = async (p: ProductItem) => {
    const raw = priceDrafts[p.id];
    if (raw === undefined) return;
    const clean = Number(String(raw).replace(/[^0-9]/g, '')) || 0;
    if (clean === p.salePrice) return;
    try {
      await apiFetch(`/api/products/${p.id}`, {
        method: 'PUT',
        body: JSON.stringify({ salePrice: clean }),
      });
      toast.success(`${formatProductLabel(p)} 판매가가 ${clean.toLocaleString()}원으로 저장되었습니다.`);
      onRefresh();
    } catch (err: any) {
      toast.error('가격 수정 실패', err?.message);
    }
  };

  const handleStatusChange = async (p: ProductItem, nextStatus: ProductStatus) => {
    try {
      await apiFetch(`/api/products/${p.id}`, {
        method: 'PUT',
        body: JSON.stringify({ status: nextStatus, salePlatform: '오픈마켓' }),
      });
      toast.success(
        nextStatus === 'sold'
          ? `${formatProductLabel(p)} 판매완료 처리됨 (주문·배송 탭에 자동 추가 & 구제로 품절 반영)`
          : `${formatProductLabel(p)} 판매중 상태로 복귀되었습니다.`
      );
      onRefresh();
    } catch (err: any) {
      toast.error('상태 변경 실패', err?.message);
    }
  };

  const handleQuickExcelExport = async (target: 'bunjang' | 'naver_smartstore' | 'cafe24') => {
    const ids = Array.from(selectedIds);
    try {
      await apiDownloadFile(
        '/api/platforms/excel-export',
        { target, productIds: ids },
        `${target}_bulk_upload.xlsx`
      );
      toast.success('대량등록 엑셀 파일이 다운로드되었습니다!');
      onRefresh();
    } catch (err: any) {
      toast.error('엑셀 다운로드 실패', err?.message);
    }
  };

  const handleQuickGujeroUpload = async () => {
    if (uploadingGujero) return;
    const ids = Array.from(selectedIds);
    const targets = ids.length > 0 ? ids : filtered.map((p) => p.id);
    if (targets.length === 0) {
      toast.info('구제로에 업로드할 상품이 없습니다.');
      return;
    }
    setUploadingGujero(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/platforms/gujero/upload', {
        method: 'POST',
        body: JSON.stringify({ productIds: targets }),
      });
      toast.success('구제로 자동 업로드 처리 완료', res.message);
      onRefresh();
    } catch (err: any) {
      toast.error('구제로 업로드 실패', err?.message);
    } finally {
      setUploadingGujero(false);
    }
  };

  // 선택한 상품을 구제로 입점몰에서 일괄 삭제하고 상태를 동기화합니다.
  const handleBulkGujeroDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0 || deletingGujero) return;
    if (!window.confirm(`선택한 ${ids.length}개 상품을 구제로에서 삭제하시겠습니까?`)) return;
    setDeletingGujero(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/platforms/gujero/delete', {
        method: 'POST', body: JSON.stringify({ productIds: ids }),
      });
      toast.success('구제로 삭제 완료', res.message);
      onRefresh();
    } catch (err: any) {
      toast.error('구제로 삭제 실패', err?.message);
    } finally {
      setDeletingGujero(false);
    }
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (!window.confirm(`선택한 ${ids.length}개 상품을 삭제하시겠습니까?`)) return;
    try {
      await apiFetch('/api/products/bulk-delete', { method: 'POST', body: JSON.stringify({ productIds: ids }) });
      setSelectedIds(new Set());
      toast.success(`${ids.length}개 상품이 삭제되었습니다.`);
      onRefresh();
    } catch (err: any) {
      toast.error('삭제 실패', err?.message);
    }
  };

  const onsaleCount = products.filter((p) => p.status !== 'sold').length;
  const soldCount = products.filter((p) => p.status === 'sold').length;

  return (
    <div className="space-y-5">
      {/* 상단 헤더 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900">내 상품 워크스페이스</h2>
          <p className="text-xs lg:text-sm text-slate-500 mt-0.5">
            분석된 상품 데이터를 검수하고 오픈마켓 엑셀 출력 및 구제로 업로드를 실행합니다.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1">
            <button type="button" onClick={() => onChangeViewMode('studio')} className={`px-3 py-1.5 rounded-lg text-xs font-extrabold flex items-center gap-1.5 transition cursor-pointer ${viewMode === 'studio' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}`}>
              <LayoutGrid className="w-3.5 h-3.5" /><span>스튜디오 뷰</span>
            </button>
            <button type="button" onClick={() => onChangeViewMode('table')} className={`px-3 py-1.5 rounded-lg text-xs font-extrabold flex items-center gap-1.5 transition cursor-pointer ${viewMode === 'table' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}`}>
              <List className="w-3.5 h-3.5" /><span>테이블 뷰</span>
            </button>
          </div>

          <button type="button" onClick={() => void handleQuickExcelExport('bunjang')} className="px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-xs font-bold text-slate-800 flex items-center gap-1.5 shadow-2xs cursor-pointer">
            <FileSpreadsheet className="w-4 h-4 text-rose-600" />
            <span>번개장터 엑셀 {selectedIds.size > 0 ? `(${selectedIds.size})` : '(전체)'}</span>
          </button>
          <button type="button" disabled={uploadingGujero} onClick={() => void handleQuickGujeroUpload()} className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer">
            <Upload className="w-4 h-4 text-emerald-400" />
            <span>{uploadingGujero ? '구제로 전송 중...' : `구제로 업로드 ${selectedIds.size > 0 ? `(${selectedIds.size})` : ''}`}</span>
          </button>
        </div>
      </div>

      {/* 필터 바 */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3.5 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          {[
            { key: 'onsale', label: `판매중 (${onsaleCount})` },
            { key: 'sold', label: `판매완료 (${soldCount})` },
            { key: 'all', label: `전체 (${products.length})` },
          ].map((tab) => (
            <button key={tab.key} type="button" onClick={() => setStatusFilter(tab.key as any)} className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${statusFilter === tab.key ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
              {tab.label}
            </button>
          ))}

          {selectedIds.size > 0 && (
            <>
              <button
                type="button"
                disabled={deletingGujero}
                onClick={() => void handleBulkGujeroDelete()}
                className="ml-2 px-3 py-1.5 rounded-xl bg-white border border-rose-200 text-rose-600 hover:bg-rose-50 disabled:opacity-60 text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>구제로 삭제 ({selectedIds.size})</span>
              </button>
              <button
                type="button"
                onClick={() => void handleBulkDelete()}
                className="px-3 py-1.5 rounded-xl bg-rose-50 text-rose-600 hover:bg-rose-100 text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>선택 삭제 ({selectedIds.size})</span>
              </button>
            </>
          )}
        </div>

        <div className="relative sm:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="코드, 관리품번, 케어라벨 품번, 상품명, 브랜드 검색..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:border-emerald-600"
          />
        </div>
      </div>

      {/* 빈 화면 가이드 */}
      {filtered.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-14 text-center">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto mb-3">
            <Package className="w-6 h-6 text-slate-400" />
          </div>
          <div className="text-base font-extrabold text-slate-900">등록된 상품이 없습니다</div>
          <p className="text-xs text-slate-500 mt-1 mb-5">
            대량 의류 사진을 올리면 정면·브랜드택·소재 라벨 기준으로 자동 분류합니다.
          </p>
          <div className="flex flex-wrap justify-center gap-2.5">
            <button
              type="button"
              onClick={() => onOpenUploadModal('checklist')}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold inline-flex items-center gap-2 shadow-2xs cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>새 상품 대량 등록하기</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenUploadModal('sample')}
              className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 text-sm font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ImageIcon className="w-4 h-4 text-slate-500" />
              <span>샘플 이미지로 체험하기</span>
            </button>
          </div>
        </div>
      ) : viewMode === 'studio' ? (
        <AnalysisStudioView
          products={filtered}
          analyzingCount={analyzingCount}
          onRefresh={onRefresh}
          onOpenGallery={(p) => setGalleryProduct(p)}
          onOpenFitting={onFittingProduct}
          onTrySampleUpload={() => onOpenUploadModal('sample')}
        />
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-extrabold text-slate-500 uppercase">
                  <th className="p-3.5 w-10">
                    <input
                      type="checkbox"
                      checked={filtered.length > 0 && filtered.every((p) => selectedIds.has(p.id))}
                      onChange={toggleSelectAll}
                      className="w-4 h-4 accent-emerald-600 cursor-pointer"
                    />
                  </th>
                  <th className="p-3.5 w-16 whitespace-nowrap">코드</th>
                  <th className="p-3.5 w-32">관리품번</th>
                  <th className="p-3.5">대표사진</th>
                  <th className="p-3.5 min-w-[240px]">상품명 · 브랜드 · 소재</th>
                  <th className="p-3.5">사이즈 · 색상</th>
                  <th className="p-3.5 w-36">판매가격 (원)</th>
                  <th className="p-3.5 text-right">작업</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((p) => {
                  const isChecked = selectedIds.has(p.id);
                  const draftCode =
                    codeDrafts[p.id] !== undefined ? codeDrafts[p.id] : p.productCode || '';
                  const draftPrice =
                    priceDrafts[p.id] !== undefined
                      ? priceDrafts[p.id]
                      : p.salePrice > 0
                      ? String(p.salePrice)
                      : '';

                  return (
                    <tr
                      key={p.id}
                      className={`hover:bg-slate-50/70 transition ${
                        isChecked ? 'bg-emerald-50/30' : ''
                      }`}
                    >
                      <td className="p-3.5">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelect(p.id)}
                          className="w-4 h-4 accent-emerald-600 cursor-pointer"
                        />
                      </td>
                      <td className="p-3.5 w-16 font-mono text-xs font-extrabold text-slate-900 whitespace-nowrap">
                        #{p.seqNum}
                      </td>
                      <td className="p-3.5 w-32">
                        <input
                          type="text"
                          value={draftCode}
                          onChange={(e) =>
                            setCodeDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))
                          }
                          onBlur={() => void handleSaveInlineCode(p)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          }}
                          placeholder="관리품번 입력"
                          className="w-28 px-2 py-1 rounded-lg border border-slate-300 text-xs font-mono font-bold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600"
                        />
                      </td>
                      <td className="p-3.5">
                        <div
                          onClick={() => setGalleryProduct(p)}
                          className="w-14 h-18 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 relative cursor-pointer"
                        >
                          {p.thumbnailUrl && (
                            <img
                              src={p.thumbnailUrl}
                              alt={p.productName}
                              className="w-full h-full object-cover"
                            />
                          )}
                          <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-slate-900/75 text-white text-[9px] font-bold">
                            {p.images.length}장
                          </span>
                        </div>
                      </td>
                      <td className="p-3.5">
                        <div className="flex items-center gap-1.5 flex-wrap mb-1">
                          {p.analysisStatus === 'analyzing' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold">
                              <RefreshCw className="w-3 h-3 animate-spin" />
                              분석중
                            </span>
                          )}
                          {p.brand && (
                            <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-bold">
                              {p.brand}
                            </span>
                          )}
                          <span className="text-[11px] text-slate-500">{p.category}</span>
                          {getRegisteredChannels(p).map((ch) => (
                            <span key={ch} className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-bold">
                              {ch}
                            </span>
                          ))}
                        </div>
                        <div
                          onClick={() => onEditProduct(p)}
                          className="font-bold text-slate-900 hover:text-emerald-700 cursor-pointer line-clamp-1"
                        >
                          {p.productName}
                        </div>
                        {(p.material || (p.styleCode || '').trim()) && (
                          <div className="flex items-center gap-2 flex-wrap text-[11px] text-slate-500 mt-0.5">
                            {p.material && <span>소재: {p.material}</span>}
                            {(p.styleCode || '').trim() && (
                              <span className="font-mono text-[11px] text-slate-500">
                                품번: {(p.styleCode || '').trim()}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="p-3.5 text-xs text-slate-600 whitespace-nowrap">
                        <div className="font-bold text-slate-800">
                          {p.size || '-'} {p.color ? `· ${p.color}` : ''}
                        </div>
                        <div className="text-slate-500">
                          {p.realSize ? `${p.realSize}cm` : '실측 미입력'}
                        </div>
                      </td>
                      <td className="p-3.5">
                        <input
                          type="text"
                          value={draftPrice}
                          onChange={(e) =>
                            setPriceDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))
                          }
                          onBlur={() => void handleSaveInlinePrice(p)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          }}
                          placeholder="가격 입력"
                          className="w-28 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-extrabold text-slate-900"
                        />
                      </td>
                      <td className="p-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onFittingProduct(p)}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <UserCheck className="w-3.5 h-3.5" />
                            <span>착샷</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onEditProduct(p)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>상세</span>
                          </button>
                          {p.status !== 'sold' ? (
                            <button
                              type="button"
                              onClick={() => void handleStatusChange(p, 'sold')}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                              <span>판매완료</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleStatusChange(p, 'onsale')}
                              className="px-2.5 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>복귀</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ProductImagesGalleryModal
        product={
          galleryProduct
            ? products.find((p) => p.id === galleryProduct.id) || galleryProduct
            : null
        }
        onClose={() => setGalleryProduct(null)}
        onUpdated={() => onRefresh()}
      />
    </div>
  );
}
