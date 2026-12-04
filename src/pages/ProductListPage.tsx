import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, FileSpreadsheet, Trash2, Edit3, CheckCircle2, RefreshCw,
  RotateCcw, Plus, LayoutGrid, List, FolderOpen, Package, Image as ImageIcon, UserCheck,
  ChevronDown, ChevronUp, X,
} from 'lucide-react';
import { apiDownloadFile, apiFetch } from '../lib/api';
import { launchPcHelperSync, warmPcHelperPairToken } from '../lib/pcHelperLauncher';
import type {
  AutoUploadBatchAction, AutoUploadMarket, FruitsUploadMode, PcHelperJob, PcHelperStatusResponse, ProductItem, ProductStatus,
} from '../../shared/types';
import { AnalysisStudioView } from '../components/AnalysisStudioView';
import { DirectoryView, type DirectoryUploadScope } from '../components/directory/DirectoryView';
import { PcHelperLaunchModal } from '../components/PcHelperLaunchModal';
import { ProductImagesGalleryModal } from '../components/ProductImagesGalleryModal';
import { SoldCleanupModal } from '../components/SoldCleanupModal';
import { UniversalQuickUploadModal } from '../mobile/UniversalQuickUploadModal';
import {
  CHANNEL_ACTION_LABELS, isProductRegisteredOnChannel, ProductChannelChips, WORKSPACE_CHANNELS,
  WorkspaceChannelBar, type WorkspaceChannelKey,
} from '../components/WorkspaceChannelBar';
import { useToast } from '../components/ToastContext';

export type ProductViewMode = 'studio' | 'table' | 'directory';

type UploadFilterKey = 'all' | 'none' | 'uploaded' | 'partial';

function countRegisteredChannels(p: ProductItem): number {
  return WORKSPACE_CHANNELS.reduce(
    (acc, ch) => acc + (isProductRegisteredOnChannel(p, ch.key) ? 1 : 0),
    0
  );
}

interface ProductListPageProps {
  products: ProductItem[];
  analyzingCount: number;
  viewMode: ProductViewMode;
  onChangeViewMode: (mode: ProductViewMode) => void;
  onRefresh: () => void;
  onOpenUploadModal: (mode?: 'checklist' | 'sample') => void;
  onEditProduct: (product: ProductItem) => void;
  onFittingProduct: (product: ProductItem) => void;
  onNavigateSettings: () => void;
}

export function ProductListPage({
  products, analyzingCount, viewMode, onChangeViewMode, onRefresh,
  onOpenUploadModal, onEditProduct, onFittingProduct, onNavigateSettings,
}: ProductListPageProps) {
  const toast = useToast();
  const [statusFilter, setStatusFilter] = useState<'onsale' | 'sold' | 'all'>('onsale');
  const [uploadFilter, setUploadFilter] = useState<UploadFilterKey>('all');
  const [query, setQuery] = useState('');
  const [directoryChannelBarOpen, setDirectoryChannelBarOpen] = useState(false);
  const [directoryScope, setDirectoryScope] = useState<DirectoryUploadScope | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [codeDrafts, setCodeDrafts] = useState<Record<number, string>>({});
  const [priceDrafts, setPriceDrafts] = useState<Record<number, string>>({});
  const [helperStatus, setHelperStatus] = useState<PcHelperStatusResponse | null>(null);
  const [fruitsMode, setFruitsMode] = useState<FruitsUploadMode>('web');
  const [busyChannel, setBusyChannel] = useState<string | null>(null);
  const [galleryProduct, setGalleryProduct] = useState<ProductItem | null>(null);
  const [quickSaveProduct, setQuickSaveProduct] = useState<ProductItem | null>(null);
  const [soldModalState, setSoldModalState] = useState<{ product: ProductItem; cleanupOnly: boolean } | null>(null);
  const [pendingHelperAction, setPendingHelperAction] = useState<{
    channels: WorkspaceChannelKey[];
    action: AutoUploadBatchAction;
    productIds: number[];
    title: string;
  } | null>(null);
  const prevJobProgressRef = useRef('');
  const helperConnectedRef = useRef(false);

  // PC 헬퍼 상태와 작업 진행률을 5초마다 조회하고, 작업 완료·진행 변화 시 상품 목록을 자동 새로고침합니다.
  const fetchHelperStatus = useCallback(async () => {
    try {
      const res = await apiFetch<PcHelperStatusResponse>('/api/pc-helper/status');
      setHelperStatus(res);
      helperConnectedRef.current = Boolean(res.connected);
      const sig = (res.activeJobs || [])
        .map((j) => `${j.id}:${j.status}:${j.items.filter((it) => it.status === 'success').length}`)
        .join('|');
      if (prevJobProgressRef.current && prevJobProgressRef.current !== sig) onRefresh();
      prevJobProgressRef.current = sig;
    } catch {}
  }, [onRefresh]);

  useEffect(() => {
    void warmPcHelperPairToken();
  }, []);

  useEffect(() => {
    void fetchHelperStatus();
    const timer = setInterval(() => void fetchHelperStatus(), 5000);
    return () => clearInterval(timer);
  }, [fetchHelperStatus]);

  const formatProductLabel = (p: ProductItem) =>
    p.productCode ? `${p.productCode} (#${p.seqNum})` : `코드 #${p.seqNum}`;

  const baseFiltered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return products.filter((p) => {
      if (statusFilter === 'onsale' && p.status === 'sold') return false;
      if (statusFilter === 'sold' && p.status !== 'sold') return false;
      if (!q) return true;
      return (
        String(p.seqNum).includes(q) || `#${p.seqNum}`.includes(q) ||
        (p.productCode || '').toLowerCase().includes(q) ||
        (p.codeHistory || []).some((c) => c.toLowerCase().includes(q)) ||
        (p.styleCode || '').toLowerCase().includes(q) ||
        p.productName.toLowerCase().includes(q) || p.brand.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) || (p.material || '').toLowerCase().includes(q)
      );
    });
  }, [products, statusFilter, query]);

  const uploadFilterCounts = useMemo(() => {
    let none = 0;
    let uploaded = 0;
    let partial = 0;
    const totalChannels = WORKSPACE_CHANNELS.length;
    for (const p of baseFiltered) {
      const cnt = countRegisteredChannels(p);
      if (cnt === 0) none += 1;
      else {
        uploaded += 1;
        if (cnt < totalChannels) partial += 1;
      }
    }
    return { all: baseFiltered.length, none, uploaded, partial };
  }, [baseFiltered]);

  const filtered = useMemo(() => {
    if (uploadFilter === 'all') return baseFiltered;
    const totalChannels = WORKSPACE_CHANNELS.length;
    return baseFiltered.filter((p) => {
      const cnt = countRegisteredChannels(p);
      if (uploadFilter === 'none') return cnt === 0;
      if (uploadFilter === 'uploaded') return cnt >= 1;
      return cnt >= 1 && cnt < totalChannels;
    });
  }, [baseFiltered, uploadFilter]);

  // 보기 모드 전환 시 이전 뷰의 선택이 남아 의도치 않게 업로드·삭제되지 않도록 초기화합니다.
  useEffect(() => {
    setSelectedIds(new Set());
    if (viewMode !== 'directory') setDirectoryScope(null);
  }, [viewMode]);

  const handleDirectoryUploadScopeChange = useCallback((scope: DirectoryUploadScope) => {
    setDirectoryScope(scope);
    setSelectedIds((prev) => {
      if (
        prev.size === scope.selectedProductIds.length &&
        scope.selectedProductIds.every((id) => prev.has(id))
      ) {
        return prev;
      }
      return new Set(scope.selectedProductIds);
    });
  }, []);

  const handleRequestMarkSold = useCallback((p: ProductItem) => {
    setSoldModalState({ product: p, cleanupOnly: p.status === 'sold' });
  }, []);

  // 디렉토리 뷰에서 빈 폴더 등 명시적으로 선택한 대상이 0건일 때 현재 위치 상품으로 폴백되는 오작동을 막습니다.
  const hasEmptyDirectorySelection =
    viewMode === 'directory' && Boolean(directoryScope?.hasExplicitSelection && selectedIds.size === 0);

  // 디렉토리 뷰에서는 현재 폴더·화면 범위의 상품만 채널 업로드·엑셀 기본 대상으로 사용합니다.
  const activeChannelProducts = hasEmptyDirectorySelection
    ? []
    : viewMode === 'directory' && directoryScope
      ? directoryScope.scopeProducts
      : filtered;

  // 필터·검색으로 화면에서 숨겨진 상품이 체크된 채 업로드·삭제되지 않도록 선택 목록에서 자동 해제합니다.
  useEffect(() => {
    const visibleIds = new Set(filtered.map((p) => p.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set<number>();
      prev.forEach((id) => {
        if (visibleIds.has(id)) next.add(id);
      });
      return prev.size !== next.size ? next : prev;
    });
  }, [filtered]);

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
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
      await apiFetch(`/api/products/${p.id}`, { method: 'PUT', body: JSON.stringify({ productCode: trimmed }) });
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
      await apiFetch(`/api/products/${p.id}`, { method: 'PUT', body: JSON.stringify({ salePrice: clean }) });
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
    if (hasEmptyDirectorySelection) {
      toast.info('선택한 폴더에 엑셀로 내보낼 상품이 없습니다.');
      return;
    }
    let productIds = Array.from(selectedIds);
    if (viewMode === 'directory' && productIds.length === 0) {
      productIds = activeChannelProducts.map((p) => p.id);
      if (productIds.length === 0) {
        toast.info(
          `${directoryScope?.scopeLabel || '현재 위치'}에 엑셀로 내보낼 상품이 없습니다.`,
          '폴더를 선택하거나 상품이 들어 있는 폴더로 이동해 주세요.'
        );
        return;
      }
    }
    try {
      await apiDownloadFile('/api/platforms/excel-export', { target, productIds }, `${target}_bulk_upload.xlsx`);
      toast.success('대량등록 엑셀 파일이 다운로드되었습니다.');
      onRefresh();
    } catch (err: any) {
      toast.error('엑셀 다운로드 실패', err?.message);
    }
  };

  // 6대 채널(구제로 · 스마트스토어 · 번개장터 · 중고나라 · 후르츠 · 차란) 다중 업로드·삭제·순환·상단업·가격동기화 통합 핸들러
  const handleMultiChannelAction = useCallback(
    async (
      channels: WorkspaceChannelKey[],
      action: AutoUploadBatchAction,
      productIds: number[],
      skipHelperCheck = false
    ) => {
      if (busyChannel || channels.length === 0 || productIds.length === 0) return;
      const channelNames = channels
        .map((ch) => WORKSPACE_CHANNELS.find((c) => c.key === ch)?.label || ch)
        .join(' · ');
      const actionLabel = CHANNEL_ACTION_LABELS[action];

      // 자동 실행 모달 통과 후 재호출 시 확인창을 중복 표시하지 않기 위해 skipHelperCheck일 때는 건너뜁니다.
      if (!skipHelperCheck) {
        if (action === 'delete') {
          const single = productIds.length === 1 ? products.find((p) => p.id === productIds[0]) : null;
          const confirmMsg = single
            ? `${formatProductLabel(single)} 상품을 ${channelNames}에서 삭제하시겠습니까?`
            : `선택한 ${productIds.length}개 상품을 ${channelNames}에서 삭제하시겠습니까?`;
          if (!window.confirm(confirmMsg)) return;
        } else if (action === 'rotate') {
          if (
            !window.confirm(
              `선택한 채널(${channelNames})에서 기존 게시물을 삭제한 뒤 최신 순으로 재업로드합니다. 진행할까요?`
            )
          ) {
            return;
          }
        }
      }

      const includeGujero = channels.includes('gujero');
      const includeSmartStore = channels.includes('smartstore');
      const fourMarkets = channels.filter(
        (ch): ch is AutoUploadMarket => ch !== 'gujero' && ch !== 'smartstore'
      );

      // 4대 마켓이 포함된 작업에서 PC 헬퍼가 오프라인이면 await 없이 클릭 0ms 시점에 즉시 프로토콜을 발사합니다.
      if (fourMarkets.length > 0 && !skipHelperCheck) {
        const isConnected = Boolean(helperConnectedRef.current || helperStatus?.connected);
        if (!isConnected) {
          launchPcHelperSync();
          setPendingHelperAction({
            channels,
            action,
            productIds,
            title: `${channelNames} ${actionLabel} (${productIds.length}건)`,
          });
          return;
        }
      }

      setBusyChannel(channels.length === 1 ? `${channels[0]}:${action}` : `batch:${action}`);
      const summaryParts: string[] = [];
      const errorParts: string[] = [];

      try {
        if (includeGujero) {
          try {
            if (action === 'upload') {
              const res = await apiFetch<{ message: string }>('/api/platforms/gujero/upload', {
                method: 'POST',
                body: JSON.stringify({ productIds }),
              });
              summaryParts.push(`구제로: ${res.message}`);
            } else if (action === 'delete') {
              const res = await apiFetch<{ message: string }>('/api/platforms/gujero/delete', {
                method: 'POST',
                body: JSON.stringify({ productIds }),
              });
              summaryParts.push(`구제로: ${res.message}`);
            } else if (action === 'rotate') {
              const res = await apiFetch<{ rotatedIds: number[]; message: string }>(
                '/api/platforms/gujero/rotate',
                {
                  method: 'POST',
                  body: JSON.stringify({ productIds }),
                }
              );
              summaryParts.push(
                `구제로: ${res.message || `순환 재업로드 ${res.rotatedIds?.length ?? 0}건 완료`}`
              );
            }
          } catch (err: any) {
            errorParts.push(`구제로 (${err?.message || '처리 실패'})`);
          }
        }

        if (includeSmartStore) {
          try {
            if (action === 'upload' || action === 'delete' || action === 'update_price') {
              const endpoint =
                action === 'upload'
                  ? '/api/platforms/smartstore/upload'
                  : action === 'delete'
                    ? '/api/platforms/smartstore/delete'
                    : '/api/platforms/smartstore/update-price';
              const res = await apiFetch<{
                uploadedIds?: number[]; deletedIds?: number[]; updatedIds?: number[]; skippedCount?: number;
                failed?: Array<{ productCode: string; reason: string }>; message: string;
              }>(endpoint, { method: 'POST', body: JSON.stringify({ productIds }) });
              if (res.failed?.length) {
                const reasons = res.failed.slice(0, 2).map((f) => `${f.productCode}: ${f.reason}`).join(', ');
                const hasPartialSuccess =
                  (res.uploadedIds?.length ?? 0) > 0 || (res.deletedIds?.length ?? 0) > 0 ||
                  (res.updatedIds?.length ?? 0) > 0 || (res.skippedCount ?? 0) > 0;
                if (hasPartialSuccess) summaryParts.push(`스마트스토어: ${res.message}`);
                errorParts.push(`스마트스토어 실패 ${res.failed.length}건 (${reasons})`);
              } else {
                summaryParts.push(`스마트스토어: ${res.message}`);
              }
            } else {
              summaryParts.push(`스마트스토어: ${actionLabel} 미지원(건너뜀)`);
            }
          } catch (err: any) {
            errorParts.push(`스마트스토어 (${err?.message || '처리 실패'})`);
          }
        }

        if (fourMarkets.length > 0) {
          try {
            const res = await apiFetch<{
              success: boolean;
              jobs: PcHelperJob[];
              totalQueuedItems: number;
              skippedByMarket: Record<string, string[]>;
            }>('/api/pc-helper/jobs/batch', {
              method: 'POST',
              body: JSON.stringify({
                markets: fourMarkets,
                action,
                productIds,
                fruitsMode: fourMarkets.includes('fruits') ? fruitsMode : undefined,
              }),
            });
            const skippedCount = Object.values(res.skippedByMarket || {}).reduce(
              (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
              0
            );
            const helperHint = helperConnectedRef.current
              ? 'PC 헬퍼에서 순차 실행됩니다.'
              : 'PC 헬퍼 실행 시 자동 시작됩니다.';
            summaryParts.push(
              `마켓 작업 ${res.jobs.length}건(상품 ${res.totalQueuedItems}건${skippedCount > 0 ? `, 제외 ${skippedCount}건` : ''}) 등록 · ${helperHint}`
            );
          } catch (err: any) {
            errorParts.push(err?.message || '4대 마켓 작업 등록 실패');
          }
        }

        if (summaryParts.length > 0 && errorParts.length === 0) {
          toast.success(`${channelNames} ${actionLabel} 완료`, summaryParts.join(' / '));
        } else if (summaryParts.length > 0 && errorParts.length > 0) {
          toast.info(
            `${actionLabel} 일부 완료`,
            `${summaryParts.join(' / ')} (오류: ${errorParts.join(', ')})`
          );
        } else if (errorParts.length > 0) {
          toast.error(`${channelNames} ${actionLabel} 실패`, errorParts.join(' / '));
        }

        await fetchHelperStatus();
        onRefresh();
      } finally {
        setBusyChannel(null);
      }
    },
    [busyChannel, fetchHelperStatus, fruitsMode, helperStatus?.connected, onRefresh, products, toast]
  );

  const handleSingleChannelAction = useCallback(
    (channel: WorkspaceChannelKey, action: AutoUploadBatchAction, productIds: number[]) =>
      handleMultiChannelAction([channel], action, productIds),
    [handleMultiChannelAction]
  );

  const handleCancelHelperJobs = useCallback(
    async (cancelAll = false) => {
      const running = (helperStatus?.activeJobs || []).find(
        (j) => j.status === 'running' || j.status === 'queued'
      );
      try {
        await apiFetch('/api/pc-helper/jobs/cancel', {
          method: 'POST',
          body: JSON.stringify(cancelAll ? {} : { jobId: running?.id }),
        });
        toast.info(
          cancelAll
            ? '실행·대기 중인 모든 PC 헬퍼 작업을 중단했습니다.'
            : 'PC 헬퍼 작업 중단 요청을 전송했습니다.'
        );
        await fetchHelperStatus();
      } catch (err: any) {
        toast.error('작업 중단 실패', err?.message);
      }
    },
    [fetchHelperStatus, helperStatus?.activeJobs, toast]
  );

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
  const hasRunningHelperJob = useMemo(
    () =>
      (helperStatus?.activeJobs || []).some(
        (j) => j.status === 'running' || j.status === 'queued'
      ),
    [helperStatus?.activeJobs]
  );

  return (
    <div className="space-y-2.5">
      {/* 상단 1줄 슬림 헤더 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <h2 className="text-base sm:text-lg lg:text-xl font-extrabold text-slate-900 tracking-tight truncate">
            내 상품 워크스페이스
          </h2>
          {/* 모바일·태블릿 전용 빠른 상품 등록 버튼 (데스크톱은 좌측 사이드바 버튼 사용) */}
          <button
            type="button"
            onClick={() => onOpenUploadModal('checklist')}
            className="lg:hidden h-9 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-2xs whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            <span>새 상품 등록</span>
          </button>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 w-full sm:w-auto shrink-0">
          <div className="grid grid-cols-3 sm:inline-flex h-9 lg:h-8 w-full sm:w-auto items-center rounded-xl lg:rounded-lg border border-slate-200 bg-slate-100 p-0.5 shrink-0">
            <button type="button" onClick={() => onChangeViewMode('studio')} className={`h-full px-2 sm:px-2.5 rounded-lg lg:rounded-md text-xs font-extrabold inline-flex items-center justify-center gap-1 sm:gap-1.5 whitespace-nowrap min-w-0 transition cursor-pointer ${viewMode === 'studio' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}`}>
              <LayoutGrid className="w-3.5 h-3.5 shrink-0" /><span className="xl:hidden">스튜디오</span><span className="hidden xl:inline">스튜디오 뷰</span>
            </button>
            <button type="button" onClick={() => onChangeViewMode('table')} className={`h-full px-2 sm:px-2.5 rounded-lg lg:rounded-md text-xs font-extrabold inline-flex items-center justify-center gap-1 sm:gap-1.5 whitespace-nowrap min-w-0 transition cursor-pointer ${viewMode === 'table' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}`}>
              <List className="w-3.5 h-3.5 shrink-0" /><span className="xl:hidden">테이블</span><span className="hidden xl:inline">테이블 뷰</span>
            </button>
            <button type="button" onClick={() => onChangeViewMode('directory')} className={`h-full px-2 sm:px-2.5 rounded-lg lg:rounded-md text-xs font-extrabold inline-flex items-center justify-center gap-1 sm:gap-1.5 whitespace-nowrap min-w-0 transition cursor-pointer ${viewMode === 'directory' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}`}>
              <FolderOpen className="w-3.5 h-3.5 shrink-0" /><span className="xl:hidden">디렉토리</span><span className="hidden xl:inline">디렉토리 뷰</span>
            </button>
          </div>

          <button type="button" onClick={() => void handleQuickExcelExport('bunjang')} className="h-9 lg:h-8 w-full sm:w-auto sm:max-w-[260px] px-3 rounded-xl lg:rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs font-bold text-slate-800 inline-flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer">
            <FileSpreadsheet className="w-3.5 h-3.5 text-rose-600 shrink-0" />
            <span className="truncate">
              번개장터 엑셀{' '}
              {selectedIds.size > 0
                ? `(${selectedIds.size})`
                : hasEmptyDirectorySelection
                  ? '(선택 0)'
                  : viewMode === 'directory' && directoryScope
                    ? `(${directoryScope.scopeLabel} ${activeChannelProducts.length})`
                    : '(전체)'}
            </span>
          </button>
        </div>
      </div>

      {/* 데스크톱 1줄 통합 필터 바 (모바일은 3열 판매상태 + 4열 업로드상태 + 하단 슬롯 유지) */}
      <div className="bg-white rounded-2xl border border-slate-200 px-2.5 sm:px-3 py-2 flex flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center lg:gap-2 shadow-2xs">
        {/* 판매 상태 필터 */}
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 lg:bg-transparent lg:p-0 lg:flex lg:items-center lg:gap-1 lg:shrink-0">
          {[
            { key: 'onsale', label: `판매중(${onsaleCount})` },
            { key: 'sold', label: `판매완료(${soldCount})` },
            { key: 'all', label: `전체(${products.length})` },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key as any)}
              className={`h-8 px-1.5 sm:px-2.5 lg:px-2.5 rounded-lg text-xs font-bold inline-flex items-center justify-center whitespace-nowrap tabular-nums transition cursor-pointer ${
                statusFilter === tab.key
                  ? 'bg-slate-900 text-white shadow-2xs lg:shadow-none'
                  : 'text-slate-600 hover:text-slate-900 lg:bg-slate-100 lg:hover:bg-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* 데스크톱 세로 구분선 */}
        <span aria-hidden="true" className="hidden lg:block w-px h-5 bg-slate-200 shrink-0" />

        {/* 6대 채널 업로드 상태 필터 */}
        <div className="pt-2 border-t border-slate-100 lg:pt-0 lg:border-t-0 flex items-center gap-1.5 lg:shrink-0">
          <span className="hidden 2xl:inline text-xs font-bold text-slate-500 whitespace-nowrap shrink-0">
            업로드 상태
          </span>
          <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-100 w-full lg:w-auto lg:bg-transparent lg:p-0 lg:flex lg:items-center lg:gap-1 lg:shrink-0">
            {(
              [
                { key: 'all', label: '전체', count: uploadFilterCounts.all },
                { key: 'none', label: '미업로드', count: uploadFilterCounts.none },
                { key: 'uploaded', label: '업로드됨', count: uploadFilterCounts.uploaded },
                { key: 'partial', label: '일부누락', count: uploadFilterCounts.partial },
              ] as const
            ).map((opt) => {
              const active = uploadFilter === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setUploadFilter(opt.key)}
                  className={`h-8 px-1 sm:px-2.5 lg:px-2.5 rounded-lg text-[11px] sm:text-xs font-bold inline-flex items-center justify-center gap-0.5 whitespace-nowrap tabular-nums transition cursor-pointer ${
                    active
                      ? 'bg-slate-900 text-white shadow-2xs lg:shadow-none'
                      : 'text-slate-600 hover:text-slate-900 lg:bg-slate-100 lg:hover:bg-slate-200'
                  }`}
                >
                  <span>{opt.label}</span>
                  <span
                    className={`sm:hidden text-[10px] font-extrabold ${
                      active ? 'text-emerald-300' : 'text-slate-400'
                    }`}
                  >
                    {opt.count}
                  </span>
                  <span className="hidden sm:inline">({opt.count})</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 선택 삭제 버튼 (디렉토리 뷰는 이중 확인 DirectoryDeleteDialog 전용으로 보호) */}
        {selectedIds.size > 0 && viewMode !== 'directory' && (
          <button
            type="button"
            onClick={() => void handleBulkDelete()}
            className="h-9 lg:h-8 w-full lg:w-auto px-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-600 hover:bg-rose-100 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
            <span>선택 삭제 ({selectedIds.size})</span>
          </button>
        )}

        {/* 우측 슬롯: 디렉토리 뷰는 중복 검색창을 숨기고 초기화 칩(잔류 시) + 6대 채널 토글 표시 */}
        <div className="flex items-center gap-1.5 lg:ml-auto lg:shrink-0">
          {viewMode === 'directory' ? (
            <>
              {query.trim() && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  title="이전 뷰에서 입력된 검색 필터 해제"
                  className="h-9 lg:h-8 max-w-[180px] px-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 hover:bg-amber-100 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                >
                  <span className="truncate">검색: &quot;{query.trim()}&quot;</span>
                  <X className="w-3 h-3 shrink-0" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setDirectoryChannelBarOpen((v) => !v)}
                aria-expanded={directoryChannelBarOpen}
                className={`h-9 lg:h-8 flex-1 lg:flex-none px-2.5 rounded-lg border text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer ${
                  directoryChannelBarOpen
                    ? 'bg-slate-900 border-slate-900 text-white'
                    : selectedIds.size > 0
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {hasRunningHelperJob && (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                )}
                <span>6대 채널 업로드</span>
                {(selectedIds.size > 0 || hasEmptyDirectorySelection) && (
                  <span
                    className={
                      hasEmptyDirectorySelection
                        ? directoryChannelBarOpen
                          ? 'text-slate-300'
                          : 'text-slate-500'
                        : directoryChannelBarOpen
                          ? 'text-emerald-300'
                          : 'text-emerald-700'
                    }
                  >
                    · {selectedIds.size}건
                  </span>
                )}
                {directoryChannelBarOpen ? (
                  <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                )}
              </button>
            </>
          ) : (
            <div className="relative w-full lg:w-52 xl:w-64 2xl:w-72">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="품번 · 상품명 · 브랜드 검색"
                className="w-full h-9 lg:h-8 pl-8 pr-7 rounded-xl lg:rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
              />
              {query && (
                <button
                  type="button"
                  aria-label="검색어 지우기"
                  onClick={() => setQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer transition"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 6대 채널 통합 업로드 · 삭제 · 진행률 바 */}
      <WorkspaceChannelBar
        products={activeChannelProducts}
        selectedIds={selectedIds}
        hasEmptySelection={hasEmptyDirectorySelection}
        selectionBadgeLabel={
          viewMode === 'directory' ? directoryScope?.selectionLabel || undefined : undefined
        }
        scopeLabel={viewMode === 'directory' ? directoryScope?.scopeLabel : undefined}
        helperStatus={helperStatus}
        busyChannel={busyChannel}
        fruitsMode={fruitsMode}
        collapsed={viewMode === 'directory' && !directoryChannelBarOpen}
        onChangeFruitsMode={setFruitsMode}
        onRunMultiChannelAction={handleMultiChannelAction}
        onCancelHelperJobs={handleCancelHelperJobs}
        onNavigateSettings={onNavigateSettings}
      />

      {/* 빈 화면 가이드 또는 상품 목록 (디렉토리 뷰는 빈 상태에서도 폴더 탐색·생성을 허용) */}
      {viewMode === 'directory' ? (
        <DirectoryView
          products={filtered}
          allProducts={products}
          onRefresh={onRefresh}
          onEditProduct={onEditProduct}
          onUploadScopeChange={handleDirectoryUploadScopeChange}
          onRequestMarkSold={handleRequestMarkSold}
        />
      ) : filtered.length === 0 ? (
        products.length > 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto mb-3">
              <Package className="w-6 h-6 text-slate-400" />
            </div>
            <div className="text-base font-extrabold text-slate-900">조건에 맞는 상품이 없습니다</div>
            <p className="text-xs text-slate-500 mt-1 mb-4">
              선택한 상태·업로드 필터 또는 검색어를 초기화해 전체 목록을 확인하세요.
            </p>
            <button
              type="button"
              onClick={() => {
                setUploadFilter('all');
                setQuery('');
              }}
              className="h-9 px-4 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span>업로드 필터 · 검색 초기화</span>
            </button>
          </div>
        ) : (
          <div className="bg-white rounded-3xl border border-slate-200 p-14 text-center">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto mb-3">
              <Package className="w-6 h-6 text-slate-400" />
            </div>
            <div className="text-base font-extrabold text-slate-900">등록된 상품이 없습니다</div>
            <p className="text-xs text-slate-500 mt-1 mb-5">
              대량 의류 사진을 올리면 정면·브랜드택·소재 라벨 기준으로 자동 분류합니다.
            </p>
            <div className="flex flex-wrap justify-center gap-2.5">
              <button type="button" onClick={() => onOpenUploadModal('checklist')} className="h-10 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold inline-flex items-center gap-2 shadow-2xs whitespace-nowrap shrink-0 transition cursor-pointer">
                <Plus className="w-4 h-4 shrink-0" /><span>새 상품 대량 등록하기</span>
              </button>
              <button type="button" onClick={() => onOpenUploadModal('sample')} className="h-10 px-4 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-sm font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer">
                <ImageIcon className="w-4 h-4 text-slate-500 shrink-0" /><span>샘플 이미지로 체험하기</span>
              </button>
            </div>
          </div>
        )
      ) : viewMode === 'studio' ? (
        <AnalysisStudioView
          products={filtered}
          analyzingCount={analyzingCount}
          onRefresh={onRefresh}
          onOpenGallery={(p) => setGalleryProduct(p)}
          onOpenFitting={onFittingProduct}
          onOpenMobileQuickSave={(p) => setQuickSaveProduct(p)}
          onTrySampleUpload={() => onOpenUploadModal('sample')}
          onRunChannelAction={handleSingleChannelAction}
          onRequestMarkSold={handleRequestMarkSold}
          busyChannel={busyChannel}
        />
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold text-slate-500 tracking-wide">
                  <th className="p-3.5 w-10 whitespace-nowrap">
                    <input
                      type="checkbox"
                      aria-label="전체 선택"
                      checked={filtered.length > 0 && filtered.every((p) => selectedIds.has(p.id))}
                      onChange={toggleSelectAll}
                      className="w-4 h-4 accent-emerald-600 cursor-pointer"
                    />
                  </th>
                  <th className="p-3.5 w-40 whitespace-nowrap">코드 · 관리품번</th>
                  <th className="p-3.5 w-20 whitespace-nowrap">대표사진</th>
                  <th className="p-3.5 min-w-[280px] whitespace-nowrap">상품명 · 브랜드 · 채널</th>
                  <th className="p-3.5 whitespace-nowrap">사이즈 · 색상</th>
                  <th className="p-3.5 w-36 whitespace-nowrap">판매가격 (원)</th>
                  <th className="p-3.5 text-right whitespace-nowrap">작업</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((p) => {
                  const isChecked = selectedIds.has(p.id);
                  const draftCode = codeDrafts[p.id] !== undefined ? codeDrafts[p.id] : p.productCode || '';
                  const draftPrice = priceDrafts[p.id] !== undefined ? priceDrafts[p.id] : p.salePrice > 0 ? String(p.salePrice) : '';

                  return (
                    <tr key={p.id} className={`hover:bg-slate-50/70 transition ${isChecked ? 'bg-emerald-50/30' : ''}`}>
                      <td className="p-3.5 align-middle">
                        <input type="checkbox" aria-label={`#${p.seqNum} 선택`} checked={isChecked} onChange={() => toggleSelect(p.id)} className="w-4 h-4 accent-emerald-600 cursor-pointer" />
                      </td>
                      <td className="p-3.5 w-40 align-middle">
                        <div className="inline-flex items-center h-8 w-36 rounded-lg border border-slate-300 bg-white overflow-hidden focus-within:border-emerald-600 focus-within:ring-2 focus-within:ring-emerald-600/15 transition">
                          <span
                            title={`시스템 고유 코드 #${p.seqNum}`}
                            className="h-full px-2 bg-slate-100 border-r border-slate-200 font-mono text-[11px] font-extrabold text-slate-600 inline-flex items-center shrink-0 tabular-nums"
                          >
                            #{p.seqNum}
                          </span>
                          <input
                            type="text"
                            aria-label={`#${p.seqNum} 관리품번`}
                            value={draftCode}
                            onChange={(e) => setCodeDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                            onBlur={() => void handleSaveInlineCode(p)}
                            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                            placeholder="품번 입력"
                            className="h-full w-full min-w-0 px-2 bg-white text-xs font-mono font-bold text-slate-800 placeholder:text-slate-400 placeholder:font-sans placeholder:font-normal focus:outline-none"
                          />
                        </div>
                      </td>
                      <td className="p-3.5 align-middle">
                        <div onClick={() => setGalleryProduct(p)} className="w-14 h-18 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 hover:border-emerald-500 relative shrink-0 cursor-pointer transition">
                          {p.thumbnailUrl && <img src={p.thumbnailUrl} alt={p.productName} className="w-full h-full object-cover" />}
                          <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-slate-900/75 text-white text-[9px] font-bold tabular-nums">{p.images.length}장</span>
                        </div>
                      </td>
                      <td className="p-3.5 align-middle">
                        <div className="flex items-center gap-1.5 flex-wrap mb-1">
                          {p.analysisStatus === 'analyzing' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold whitespace-nowrap shrink-0">
                              <RefreshCw className="w-3 h-3 animate-spin shrink-0" />분석중
                            </span>
                          )}
                          {p.brand && <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-bold whitespace-nowrap shrink-0">{p.brand}</span>}
                          <span className="text-[11px] text-slate-500 truncate">{p.category}</span>
                        </div>
                        <div onClick={() => onEditProduct(p)} className="font-bold text-slate-900 hover:text-emerald-700 cursor-pointer line-clamp-1 leading-snug transition">
                          {p.productName}
                        </div>
                        {(p.material || (p.styleCode || '').trim()) && (
                          <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-slate-500 mt-0.5">
                            {p.material && <span>소재: {p.material}</span>}
                            {p.material && (p.styleCode || '').trim() && <span className="text-slate-300">·</span>}
                            {(p.styleCode || '').trim() && <span className="font-mono text-[11px] text-slate-500">품번: {(p.styleCode || '').trim()}</span>}
                          </div>
                        )}
                        <div className="mt-2">
                          <ProductChannelChips product={p} compact busyChannel={busyChannel} onRunChannelAction={handleSingleChannelAction} />
                        </div>
                      </td>
                      <td className="p-3.5 align-middle text-xs text-slate-600 whitespace-nowrap">
                        <div className="font-bold text-slate-800">{p.size || '-'} {p.color ? `· ${p.color}` : ''}</div>
                        <div className={p.realSize ? 'text-slate-500 tabular-nums mt-0.5' : 'text-slate-400 mt-0.5'}>{p.realSize ? `${p.realSize}cm` : '실측 미입력'}</div>
                      </td>
                      <td className="p-3.5 align-middle">
                        <input
                          type="text"
                          value={draftPrice}
                          onChange={(e) => setPriceDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                          onBlur={() => void handleSaveInlinePrice(p)}
                          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                          placeholder="가격 입력"
                          className="h-8 w-28 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-extrabold text-slate-900 tabular-nums text-right placeholder:text-slate-400 placeholder:font-normal placeholder:text-left focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                        />
                      </td>
                      <td className="p-3.5 align-middle text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button type="button" onClick={() => onFittingProduct(p)} className="h-8 px-2.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/70 text-emerald-800 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer">
                            <UserCheck className="w-3.5 h-3.5 shrink-0" /><span>착샷</span>
                          </button>
                          <button type="button" onClick={() => onEditProduct(p)} className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer">
                            <Edit3 className="w-3.5 h-3.5 shrink-0" /><span>상세</span>
                          </button>
                          {p.status !== 'sold' ? (
                            <button type="button" onClick={() => setSoldModalState({ product: p, cleanupOnly: false })} className="h-8 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" /><span>판매완료</span>
                            </button>
                          ) : (
                            <>
                              {(() => {
                                const remainingRegCount = WORKSPACE_CHANNELS.filter((c) => isProductRegisteredOnChannel(p, c.key)).length;
                                return remainingRegCount > 0 ? (
                                  <button type="button" onClick={() => setSoldModalState({ product: p, cleanupOnly: true })} className="h-8 px-2.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer">
                                    <Trash2 className="w-3.5 h-3.5 shrink-0" /><span>타 마켓 삭제 ({remainingRegCount})</span>
                                  </button>
                                ) : null;
                              })()}
                              <button type="button" onClick={() => void handleStatusChange(p, 'onsale')} className="h-8 px-2.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer">
                                <RotateCcw className="w-3.5 h-3.5 shrink-0" /><span>복귀</span>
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
      )}

      <ProductImagesGalleryModal
        product={galleryProduct ? products.find((p) => p.id === galleryProduct.id) || galleryProduct : null}
        onClose={() => setGalleryProduct(null)}
        onUpdated={() => onRefresh()}
      />

      <UniversalQuickUploadModal
        product={quickSaveProduct ? products.find((p) => p.id === quickSaveProduct.id) || quickSaveProduct : null}
        onClose={() => setQuickSaveProduct(null)}
      />

      <SoldCleanupModal
        product={soldModalState ? products.find((p) => p.id === soldModalState.product.id) || soldModalState.product : null}
        cleanupOnly={soldModalState?.cleanupOnly}
        helperConnected={Boolean(helperStatus?.connected)}
        fruitsMode={fruitsMode}
        onClose={() => setSoldModalState(null)}
        onCompleted={() => {
          void fetchHelperStatus();
          onRefresh();
        }}
      />

      <PcHelperLaunchModal
        isOpen={Boolean(pendingHelperAction)}
        actionTitle={pendingHelperAction?.title || ''}
        alreadyLaunched
        onClose={() => setPendingHelperAction(null)}
        onConnected={() => {
          const next = pendingHelperAction;
          setPendingHelperAction(null);
          if (!next) return;
          void (async () => {
            await fetchHelperStatus();
            await handleMultiChannelAction(next.channels, next.action, next.productIds, true);
          })();
        }}
        onProceedQueued={() => {
          const next = pendingHelperAction;
          setPendingHelperAction(null);
          if (!next) return;
          void handleMultiChannelAction(next.channels, next.action, next.productIds, true);
        }}
      />
    </div>
  );
}
