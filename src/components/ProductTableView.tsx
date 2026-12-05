import { useState } from 'react';
import {
  CheckCircle2,
  Edit3,
  RefreshCw,
  RotateCcw,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { AutoUploadBatchAction, ProductItem } from '../../shared/types';
import {
  isProductRegisteredOnChannel,
  ProductChannelChips,
  WORKSPACE_CHANNELS,
  type WorkspaceChannelKey,
} from './WorkspaceChannelBar';
import { useToast } from './ToastContext';

interface CodeDraftEntry {
  value: string;
  source: string;
}

interface PriceDraftEntry {
  value: string;
  source: number;
}

interface ProductTableViewProps {
  products: ProductItem[];
  selectedIds: Set<number>;
  busyChannel: string | null;
  onToggleSelect: (id: number) => void;
  onToggleSelectAll: () => void;
  onRefresh: () => void;
  onOpenGallery: (product: ProductItem) => void;
  onEditProduct: (product: ProductItem) => void;
  onFittingProduct: (product: ProductItem) => void;
  onRunChannelAction: (
    channel: WorkspaceChannelKey,
    action: AutoUploadBatchAction,
    productIds: number[]
  ) => Promise<void>;
  onRequestMarkSold: (product: ProductItem) => void;
  onRestoreOnSale: (product: ProductItem) => Promise<void> | void;
}

function formatProductLabel(p: ProductItem): string {
  return p.productCode ? `${p.productCode} (#${p.seqNum})` : `코드 #${p.seqNum}`;
}

function buildMobileMetaSummary(p: ProductItem): string {
  const parts = [
    p.brand,
    p.size,
    p.color,
    p.realSize ? `${p.realSize}cm` : '',
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : p.category || '상세 정보 미입력';
}

/**
 * 워크스페이스 상품 목록 테이블 뷰
 * - 모바일·태블릿(< lg): 가로 스크롤 없이 360px 1화면에 수납되는 컴팩트 3단 리스트
 * - 데스크톱(lg+): 관리품번·가격 열을 슬림화한 고밀도 작업 테이블
 */
export function ProductTableView({
  products,
  selectedIds,
  busyChannel,
  onToggleSelect,
  onToggleSelectAll,
  onRefresh,
  onOpenGallery,
  onEditProduct,
  onFittingProduct,
  onRunChannelAction,
  onRequestMarkSold,
  onRestoreOnSale,
}: ProductTableViewProps) {
  const toast = useToast();
  // 서버 값(source)을 함께 보관해 주기적 폴링 중 입력 유실을 막고, 상세 드로어에서 수정된 최신 값은 자동 반영합니다.
  const [codeDrafts, setCodeDrafts] = useState<Record<number, CodeDraftEntry>>({});
  const [priceDrafts, setPriceDrafts] = useState<Record<number, PriceDraftEntry>>({});

  const allChecked =
    products.length > 0 && products.every((p) => selectedIds.has(p.id));

  const getDraftCode = (p: ProductItem): string => {
    const serverCode = p.productCode || '';
    const entry = codeDrafts[p.id];
    if (entry && entry.source === serverCode) return entry.value;
    return serverCode;
  };

  const getDraftPrice = (p: ProductItem): string => {
    const entry = priceDrafts[p.id];
    if (entry && entry.source === p.salePrice) return entry.value;
    return p.salePrice > 0 ? String(p.salePrice) : '';
  };

  const handleCodeChange = (p: ProductItem, nextValue: string) => {
    setCodeDrafts((prev) => ({
      ...prev,
      [p.id]: { value: nextValue, source: p.productCode || '' },
    }));
  };

  const handlePriceChange = (p: ProductItem, nextValue: string) => {
    setPriceDrafts((prev) => ({
      ...prev,
      [p.id]: { value: nextValue, source: p.salePrice },
    }));
  };

  // 사업장 보관용 관리품번을 인라인 입력창에서 즉시 저장합니다.
  const handleSaveInlineCode = async (p: ProductItem) => {
    const serverCode = p.productCode || '';
    const entry = codeDrafts[p.id];
    if (!entry || entry.source !== serverCode) return;
    const trimmed = entry.value.trim();
    if (trimmed === serverCode.trim()) {
      setCodeDrafts((prev) => {
        const next = { ...prev };
        delete next[p.id];
        return next;
      });
      return;
    }
    try {
      await apiFetch(`/api/products/${p.id}`, {
        method: 'PUT',
        body: JSON.stringify({ productCode: trimmed }),
      });
      setCodeDrafts((prev) => ({
        ...prev,
        [p.id]: { value: trimmed, source: serverCode },
      }));
      toast.success(`코드 #${p.seqNum} 관리품번이 저장되었습니다.`);
      onRefresh();
    } catch (err: any) {
      toast.error('관리품번 수정 실패', err?.message);
    }
  };

  // 숫자만 정제해 판매가격을 인라인 즉시 저장합니다.
  const handleSaveInlinePrice = async (p: ProductItem) => {
    const entry = priceDrafts[p.id];
    if (!entry || entry.source !== p.salePrice) return;
    const clean = Number(String(entry.value).replace(/[^0-9]/g, '')) || 0;
    if (clean === p.salePrice) {
      setPriceDrafts((prev) => {
        const next = { ...prev };
        delete next[p.id];
        return next;
      });
      return;
    }
    try {
      await apiFetch(`/api/products/${p.id}`, {
        method: 'PUT',
        body: JSON.stringify({ salePrice: clean }),
      });
      setPriceDrafts((prev) => ({
        ...prev,
        [p.id]: { value: clean > 0 ? String(clean) : '', source: p.salePrice },
      }));
      toast.success(
        `${formatProductLabel(p)} 판매가가 ${clean.toLocaleString()}원으로 저장되었습니다.`
      );
      onRefresh();
    } catch (err: any) {
      toast.error('가격 수정 실패', err?.message);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
      {/* 모바일·태블릿 전용 무스크롤 1화면 리스트 (360px 폭 완벽 수납) */}
      <div className="lg:hidden">
        <div className="px-2.5 py-2 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer select-none min-w-0">
            <input
              type="checkbox"
              aria-label="전체 선택"
              checked={allChecked}
              onChange={onToggleSelectAll}
              className="w-4 h-4 accent-emerald-600 cursor-pointer shrink-0"
            />
            <span className="truncate tabular-nums">전체 선택 ({products.length}건)</span>
          </label>
          {selectedIds.size > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-extrabold tabular-nums whitespace-nowrap shrink-0">
              {selectedIds.size}건 선택
            </span>
          )}
        </div>

        <div className="divide-y divide-slate-100">
          {products.map((p) => {
            const isChecked = selectedIds.has(p.id);
            const draftCode = getDraftCode(p);
            const draftPrice = getDraftPrice(p);
            const remainingRegCount =
              p.status === 'sold'
                ? WORKSPACE_CHANNELS.filter((c) => isProductRegisteredOnChannel(p, c.key)).length
                : 0;

            return (
              <div
                key={p.id}
                className={`px-2.5 py-2.5 space-y-2 transition ${
                  isChecked ? 'bg-emerald-50/35' : 'bg-white'
                }`}
              >
                {/* 1단: 체크박스 + 대표 썸네일 + 핵심 정보 + 슬림 인라인 품번·가격 */}
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    aria-label={`#${p.seqNum} 선택`}
                    checked={isChecked}
                    onChange={() => onToggleSelect(p.id)}
                    className="w-4 h-4 accent-emerald-600 cursor-pointer shrink-0 mt-1"
                  />

                  <div
                    onClick={() => onOpenGallery(p)}
                    className="w-12 h-15 rounded-lg overflow-hidden bg-slate-100 border border-slate-200 hover:border-emerald-500 relative shrink-0 cursor-pointer transition"
                  >
                    {p.thumbnailUrl && (
                      <img
                        src={p.thumbnailUrl}
                        alt={p.productName}
                        className="w-full h-full object-cover"
                      />
                    )}
                    <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-slate-900/75 text-white text-[9px] font-bold tabular-nums">
                      {p.images.length}장
                    </span>
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1 min-w-0">
                      {p.analysisStatus === 'analyzing' && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold whitespace-nowrap shrink-0">
                          <RefreshCw className="w-2.5 h-2.5 animate-spin shrink-0" />
                          <span>분석중</span>
                        </span>
                      )}
                      <div
                        onClick={() => onEditProduct(p)}
                        className="font-bold text-xs text-slate-900 hover:text-emerald-700 cursor-pointer line-clamp-1 leading-snug min-w-0 flex-1 transition"
                      >
                        {p.productName}
                      </div>
                    </div>

                    <div className="text-[11px] text-slate-500 truncate tabular-nums">
                      {buildMobileMetaSummary(p)}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <div className="w-[98px] h-7 shrink-0 rounded-md border border-slate-300 bg-white inline-flex items-center overflow-hidden focus-within:border-emerald-600 focus-within:ring-2 focus-within:ring-emerald-600/15 transition">
                        <span
                          title={`시스템 고유 코드 #${p.seqNum}`}
                          className="h-full px-1.5 text-[10px] font-mono font-extrabold bg-slate-100 border-r border-slate-200 text-slate-600 inline-flex items-center shrink-0 tabular-nums"
                        >
                          #{p.seqNum}
                        </span>
                        <input
                          type="text"
                          aria-label={`#${p.seqNum} 관리품번`}
                          value={draftCode}
                          onChange={(e) => handleCodeChange(p, e.target.value)}
                          onBlur={() => void handleSaveInlineCode(p)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          }}
                          placeholder="품번"
                          className="h-full w-full min-w-0 px-1.5 bg-white text-[11px] font-mono font-bold text-slate-800 placeholder:text-slate-400 placeholder:font-sans placeholder:font-normal focus:outline-none"
                        />
                      </div>

                      <div className="flex-1 min-w-0 max-w-[116px] h-7 relative">
                        <input
                          type="text"
                          inputMode="numeric"
                          aria-label={`#${p.seqNum} 판매가격`}
                          value={draftPrice}
                          onChange={(e) => handlePriceChange(p, e.target.value)}
                          onBlur={() => void handleSaveInlinePrice(p)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          }}
                          placeholder="가격"
                          className="w-full h-full px-2 pr-5 rounded-md border border-slate-300 bg-white text-xs font-extrabold text-slate-900 tabular-nums text-right placeholder:text-slate-400 placeholder:font-normal placeholder:text-left focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                        />
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400"
                        >
                          원
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 2단: 6대 채널 1줄 균등 로고 칩 */}
                <ProductChannelChips
                  product={p}
                  fullWidthOnMobile
                  busyChannel={busyChannel}
                  onRunChannelAction={onRunChannelAction}
                />

                {/* 3단: 작업 버튼 1줄 균등 배치 */}
                {p.status !== 'sold' ? (
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onFittingProduct(p)}
                      className="h-9 px-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/70 text-emerald-800 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap min-w-0 transition cursor-pointer"
                    >
                      <UserCheck className="w-3.5 h-3.5 shrink-0" />
                      <span>착샷</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditProduct(p)}
                      className="h-9 px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap min-w-0 transition cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5 shrink-0" />
                      <span>상세</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRequestMarkSold(p)}
                      className="h-9 px-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap min-w-0 transition cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span>판매완료</span>
                    </button>
                  </div>
                ) : remainingRegCount > 0 ? (
                  <div className="grid grid-cols-4 gap-1">
                    <button
                      type="button"
                      onClick={() => onFittingProduct(p)}
                      className="h-9 px-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/70 text-emerald-800 text-[11px] font-bold inline-flex items-center justify-center gap-0.5 whitespace-nowrap min-w-0 transition cursor-pointer"
                    >
                      <UserCheck className="w-3 h-3 shrink-0" />
                      <span>착샷</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditProduct(p)}
                      className="h-9 px-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-bold inline-flex items-center justify-center gap-0.5 whitespace-nowrap min-w-0 transition cursor-pointer"
                    >
                      <Edit3 className="w-3 h-3 shrink-0" />
                      <span>상세</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRequestMarkSold(p)}
                      className="h-9 px-1 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-[11px] font-bold inline-flex items-center justify-center gap-0.5 whitespace-nowrap min-w-0 tabular-nums transition cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3 shrink-0" />
                      <span className="truncate">타 삭제({remainingRegCount})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void onRestoreOnSale(p)}
                      className="h-9 px-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 text-[11px] font-bold inline-flex items-center justify-center gap-0.5 whitespace-nowrap min-w-0 transition cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3 shrink-0" />
                      <span>복귀</span>
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onFittingProduct(p)}
                      className="h-9 px-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/70 text-emerald-800 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap min-w-0 transition cursor-pointer"
                    >
                      <UserCheck className="w-3.5 h-3.5 shrink-0" />
                      <span>착샷</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditProduct(p)}
                      className="h-9 px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap min-w-0 transition cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5 shrink-0" />
                      <span>상세</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void onRestoreOnSale(p)}
                      className="h-9 px-2 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap min-w-0 transition cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                      <span>복귀</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 데스크톱(lg+) 전용 슬림 테이블 */}
      <div className="hidden lg:block overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold text-slate-500 tracking-wide">
              <th className="px-2.5 py-3 w-9 whitespace-nowrap">
                <input
                  type="checkbox"
                  aria-label="전체 선택"
                  checked={allChecked}
                  onChange={onToggleSelectAll}
                  className="w-4 h-4 accent-emerald-600 cursor-pointer"
                />
              </th>
              <th className="px-2 py-3 w-28 whitespace-nowrap">품번</th>
              <th className="px-2.5 py-3 w-16 whitespace-nowrap">대표사진</th>
              <th className="px-2.5 py-3 min-w-[240px] whitespace-nowrap">
                상품명 · 브랜드 · 채널
              </th>
              <th className="px-2.5 py-3 whitespace-nowrap">사이즈 · 색상</th>
              <th className="px-2.5 py-3 w-32 whitespace-nowrap">판매가격 (원)</th>
              <th className="px-2.5 py-3 text-right whitespace-nowrap">작업</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-sm">
            {products.map((p) => {
              const isChecked = selectedIds.has(p.id);
              const draftCode = getDraftCode(p);
              const draftPrice = getDraftPrice(p);
              const remainingRegCount =
                p.status === 'sold'
                  ? WORKSPACE_CHANNELS.filter((c) => isProductRegisteredOnChannel(p, c.key)).length
                  : 0;

              return (
                <tr
                  key={p.id}
                  className={`hover:bg-slate-50/70 transition ${
                    isChecked ? 'bg-emerald-50/30' : ''
                  }`}
                >
                  <td className="px-2.5 py-3 w-9 align-middle">
                    <input
                      type="checkbox"
                      aria-label={`#${p.seqNum} 선택`}
                      checked={isChecked}
                      onChange={() => onToggleSelect(p.id)}
                      className="w-4 h-4 accent-emerald-600 cursor-pointer"
                    />
                  </td>
                  <td className="px-2 py-3 w-28 align-middle">
                    <div className="inline-flex items-center h-8 w-[104px] rounded-lg border border-slate-300 bg-white overflow-hidden focus-within:border-emerald-600 focus-within:ring-2 focus-within:ring-emerald-600/15 transition">
                      <span
                        title={`시스템 고유 코드 #${p.seqNum}`}
                        className="h-full px-1.5 bg-slate-100 border-r border-slate-200 font-mono text-[10px] font-extrabold text-slate-600 inline-flex items-center shrink-0 tabular-nums"
                      >
                        #{p.seqNum}
                      </span>
                      <input
                        type="text"
                        aria-label={`#${p.seqNum} 관리품번`}
                        value={draftCode}
                        onChange={(e) => handleCodeChange(p, e.target.value)}
                        onBlur={() => void handleSaveInlineCode(p)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        }}
                        placeholder="품번"
                        className="h-full w-full min-w-0 px-1.5 bg-white text-xs font-mono font-bold text-slate-800 placeholder:text-slate-400 placeholder:font-sans placeholder:font-normal focus:outline-none"
                      />
                    </div>
                  </td>
                  <td className="px-2.5 py-3 w-16 align-middle">
                    <div
                      onClick={() => onOpenGallery(p)}
                      className="w-14 h-18 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 hover:border-emerald-500 relative shrink-0 cursor-pointer transition"
                    >
                      {p.thumbnailUrl && (
                        <img
                          src={p.thumbnailUrl}
                          alt={p.productName}
                          className="w-full h-full object-cover"
                        />
                      )}
                      <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-slate-900/75 text-white text-[9px] font-bold tabular-nums">
                        {p.images.length}장
                      </span>
                    </div>
                  </td>
                  <td className="px-2.5 py-3 align-middle">
                    <div className="flex items-center gap-1.5 flex-wrap mb-1">
                      {p.analysisStatus === 'analyzing' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold whitespace-nowrap shrink-0">
                          <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
                          <span>분석중</span>
                        </span>
                      )}
                      {p.brand && (
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-bold whitespace-nowrap shrink-0">
                          {p.brand}
                        </span>
                      )}
                      <span className="text-[11px] text-slate-500 truncate">{p.category}</span>
                    </div>
                    <div
                      onClick={() => onEditProduct(p)}
                      className="font-bold text-slate-900 hover:text-emerald-700 cursor-pointer line-clamp-1 leading-snug transition"
                    >
                      {p.productName}
                    </div>
                    {(p.material || (p.styleCode || '').trim()) && (
                      <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-slate-500 mt-0.5">
                        {p.material && <span>소재: {p.material}</span>}
                        {p.material && (p.styleCode || '').trim() && (
                          <span className="text-slate-300">·</span>
                        )}
                        {(p.styleCode || '').trim() && (
                          <span className="font-mono text-[11px] text-slate-500">
                            품번: {(p.styleCode || '').trim()}
                          </span>
                        )}
                      </div>
                    )}
                    <div className="mt-2">
                      <ProductChannelChips
                        product={p}
                        compact
                        busyChannel={busyChannel}
                        onRunChannelAction={onRunChannelAction}
                      />
                    </div>
                  </td>
                  <td className="px-2.5 py-3 align-middle text-xs text-slate-600 whitespace-nowrap">
                    <div className="font-bold text-slate-800">
                      {p.size || '-'} {p.color ? `· ${p.color}` : ''}
                    </div>
                    <div
                      className={
                        p.realSize ? 'text-slate-500 tabular-nums mt-0.5' : 'text-slate-400 mt-0.5'
                      }
                    >
                      {p.realSize ? `${p.realSize}cm` : '실측 미입력'}
                    </div>
                  </td>
                  <td className="px-2.5 py-3 w-32 align-middle">
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label={`#${p.seqNum} 판매가격`}
                      value={draftPrice}
                      onChange={(e) => handlePriceChange(p, e.target.value)}
                      onBlur={() => void handleSaveInlinePrice(p)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      }}
                      placeholder="가격 입력"
                      className="h-8 w-26 px-2 rounded-lg border border-slate-300 bg-white text-xs font-extrabold text-slate-900 tabular-nums text-right placeholder:text-slate-400 placeholder:font-normal placeholder:text-left focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                    />
                  </td>
                  <td className="px-2.5 py-3 align-middle text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onFittingProduct(p)}
                        className="h-8 px-2.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/70 text-emerald-800 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                      >
                        <UserCheck className="w-3.5 h-3.5 shrink-0" />
                        <span>착샷</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onEditProduct(p)}
                        className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5 shrink-0" />
                        <span>상세</span>
                      </button>
                      {p.status !== 'sold' ? (
                        <button
                          type="button"
                          onClick={() => onRequestMarkSold(p)}
                          className="h-8 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          <span>판매완료</span>
                        </button>
                      ) : (
                        <>
                          {remainingRegCount > 0 && (
                            <button
                              type="button"
                              onClick={() => onRequestMarkSold(p)}
                              className="h-8 px-2.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5 shrink-0" />
                              <span>타 마켓 삭제 ({remainingRegCount})</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void onRestoreOnSale(p)}
                            className="h-8 px-2.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                            <span>복귀</span>
                          </button>
                        </>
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
  );
}
