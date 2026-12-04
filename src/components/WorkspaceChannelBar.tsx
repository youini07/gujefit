import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  LayoutGrid,
  RefreshCw,
  RotateCw,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { isActiveMarketplacePid } from '../../shared/autoUploadPayload';
import type {
  AutoUploadBatchAction,
  AutoUploadMarket,
  FruitsUploadMode,
  PcHelperJob,
  PcHelperStatusResponse,
  ProductItem,
  WorkspaceChannelKey,
} from '../../shared/types';
import { MarketLogo, MARKET_LOGO_META } from './MarketLogo';
import { useToast } from './ToastContext';

export type { WorkspaceChannelKey, AutoUploadBatchAction };

const SELECTED_CHANNELS_STORAGE_KEY = 'gujefit_selected_channels';
const DEFAULT_SELECTED_CHANNELS: WorkspaceChannelKey[] = ['gujero', 'bunjang'];

export const WORKSPACE_CHANNELS: Array<{
  key: WorkspaceChannelKey;
  label: string;
  shortLabel: string;
}> = [
  { key: 'gujero', label: '구제로', shortLabel: '구제로' },
  { key: 'smartstore', label: '스마트스토어', shortLabel: '스스' },
  { key: 'bunjang', label: '번개장터', shortLabel: '번장' },
  { key: 'joongna', label: '중고나라', shortLabel: '중고' },
  { key: 'fruits', label: '후르츠', shortLabel: '후르츠' },
  { key: 'charan', label: '차란', shortLabel: '차란' },
];

const VALID_CHANNEL_KEY_SET = new Set<WorkspaceChannelKey>(
  WORKSPACE_CHANNELS.map((c) => c.key)
);

export const CHANNEL_ACTION_LABELS: Record<AutoUploadBatchAction, string> = {
  upload: '업로드',
  bump: '상단업',
  update_price: '가격동기화',
  delete: '삭제',
  rotate: '순환 재업로드',
};

function loadSavedChannels(): WorkspaceChannelKey[] {
  try {
    const raw = localStorage.getItem(SELECTED_CHANNELS_STORAGE_KEY);
    if (!raw) return [...DEFAULT_SELECTED_CHANNELS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_SELECTED_CHANNELS];
    const filtered = WORKSPACE_CHANNELS.map((c) => c.key).filter(
      (k) => VALID_CHANNEL_KEY_SET.has(k) && parsed.includes(k)
    );
    return filtered.length > 0 ? filtered : [...DEFAULT_SELECTED_CHANNELS];
  } catch {
    return [...DEFAULT_SELECTED_CHANNELS];
  }
}

function getJobDisplayActionLabel(job: PcHelperJob): string {
  if (job.followUpAction === 'upload') return '순환 삭제';
  if (job.isRotationFollowUp) return '순환 재등록';
  return CHANNEL_ACTION_LABELS[job.action] || job.action;
}

// 삭제 마커('d_...', 'd숫자', '삭제됨', '미등록')를 제외하고 실제 마켓에 살아있는 PID만 등록 상태로 판별합니다.
export function isActiveMarketPid(rawPid?: string): boolean {
  return isActiveMarketplacePid(rawPid);
}

export function isProductRegisteredOnChannel(
  product: ProductItem,
  channel: WorkspaceChannelKey
): boolean {
  if (channel === 'gujero') return product.gujeroStatus === '등록완료';
  if (channel === 'smartstore') return isActiveMarketPid(product.naverProductNo);
  const pidMap: Record<AutoUploadMarket, string | undefined> = {
    bunjang: product.bunjangPid,
    joongna: product.joongnaPid,
    fruits: product.fruitsPid,
    charan: product.charanPid,
  };
  return isActiveMarketPid(pidMap[channel]);
}

export function getProductChannelUrl(
  product: ProductItem,
  channel: WorkspaceChannelKey
): string | null {
  // 스마트스토어의 naverProductNo는 원상품번호(originProductNo)이므로 단독 스토어 URL을 구성할 수 없어 null을 반환합니다.
  if (channel === 'smartstore') return null;
  if (channel === 'bunjang' && isActiveMarketPid(product.bunjangPid)) {
    return `https://m.bunjang.co.kr/products/${encodeURIComponent(product.bunjangPid!.trim())}`;
  }
  if (channel === 'joongna' && isActiveMarketPid(product.joongnaPid)) {
    return `https://web.joongna.com/product/${encodeURIComponent(product.joongnaPid!.trim())}`;
  }
  if (channel === 'fruits' && isActiveMarketPid(product.fruitsPid)) {
    return `https://fruitsfamily.com/product/${encodeURIComponent(product.fruitsPid!.trim().replace(/^f_/, ''))}`;
  }
  return null;
}

interface ProductChannelChipsProps {
  product: ProductItem;
  compact?: boolean;
  fullWidthOnMobile?: boolean;
  busyChannel: string | null;
  onRunChannelAction: (
    channel: WorkspaceChannelKey,
    action: AutoUploadBatchAction,
    productIds: number[]
  ) => Promise<void>;
}

/**
 * 테이블 뷰와 스튜디오 카드가 공유하는 상품별 6채널 인터랙티브 칩 바
 * - 미등록 클릭 시 즉시 업로드, 등록됨 클릭 시 뷰포트 고정 팝오버(채널별 지원 액션)를 엽니다.
 */
export function ProductChannelChips({
  product,
  compact = false,
  fullWidthOnMobile = false,
  busyChannel,
  onRunChannelAction,
}: ProductChannelChipsProps) {
  const [openMenu, setOpenMenu] = useState<{
    channel: WorkspaceChannelKey;
    top: number;
    left: number;
    above: boolean;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    const onScroll = () => setOpenMenu(null);
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [openMenu]);

  const disabled = Boolean(busyChannel) || product.analysisStatus !== 'done';

  const handleChipClick = (
    e: React.MouseEvent<HTMLButtonElement>,
    channel: WorkspaceChannelKey,
    registered: boolean
  ) => {
    e.stopPropagation();
    if (!registered) {
      void onRunChannelAction(channel, 'upload', [product.id]);
      return;
    }
    if (openMenu?.channel === channel) {
      setOpenMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const above = window.innerHeight - rect.bottom < 210;
    setOpenMenu({
      channel,
      top: above ? rect.top - 4 : rect.bottom + 4,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 164)),
      above,
    });
  };

  const runPopoverAction = (action: AutoUploadBatchAction) => {
    if (!openMenu) return;
    const ch = openMenu.channel;
    setOpenMenu(null);
    void onRunChannelAction(ch, action, [product.id]);
  };

  const activeUrl = openMenu ? getProductChannelUrl(product, openMenu.channel) : null;
  const showBump = Boolean(
    openMenu && openMenu.channel !== 'gujero' && openMenu.channel !== 'smartstore'
  );
  const showUpdatePrice = Boolean(openMenu && openMenu.channel !== 'gujero');
  const showRotate = Boolean(openMenu && openMenu.channel !== 'smartstore');

  return (
    <div
      ref={rootRef}
      className={
        fullWidthOnMobile
          ? 'grid grid-cols-6 gap-1 w-full sm:w-auto sm:inline-flex sm:flex-wrap sm:items-center sm:gap-1'
          : 'inline-flex flex-wrap items-center gap-1'
      }
    >
      {WORKSPACE_CHANNELS.map((ch) => {
        const registered = isProductRegisteredOnChannel(product, ch.key);
        const microLabel = MARKET_LOGO_META[ch.key].microLabel;
        return (
          <button
            key={ch.key}
            type="button"
            disabled={disabled && !registered}
            onClick={(e) => handleChipClick(e, ch.key, registered)}
            title={
              registered
                ? `${ch.label} 등록완료 (클릭하여 관리)`
                : `${ch.label} 미등록 (클릭하여 즉시 업로드)`
            }
            className={`${
              fullWidthOnMobile
                ? 'flex flex-col items-center justify-center gap-0.5 py-1 px-0.5 min-h-[42px] min-w-0 sm:inline-flex sm:flex-row sm:gap-1 sm:px-1.5 sm:py-0.5 sm:min-h-0 sm:h-6'
                : 'inline-flex items-center gap-1 px-1.5 py-0.5 h-6'
            } rounded-md border text-[11px] font-bold leading-none whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
              registered
                ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                : 'bg-slate-50 border-slate-200 text-slate-400 hover:bg-white hover:border-emerald-600 hover:text-emerald-700'
            }`}
          >
            <MarketLogo
              market={ch.key}
              size={fullWidthOnMobile ? 'xs' : '2xs'}
              dimmed={!registered}
              className={fullWidthOnMobile ? 'sm:w-3.5 sm:h-3.5' : undefined}
            />
            <span
              className={
                fullWidthOnMobile
                  ? 'text-[10px] sm:text-[11px] font-bold leading-none truncate max-w-full'
                  : 'leading-none'
              }
            >
              {microLabel}
            </span>
          </button>
        );
      })}

      {openMenu && (
        <div
          ref={menuRef}
          style={{
            top: openMenu.top,
            left: openMenu.left,
            transform: openMenu.above ? 'translateY(-100%)' : undefined,
          }}
          className="fixed z-50 w-40 rounded-xl bg-white border border-slate-200 shadow-xl py-1 text-xs"
        >
          {activeUrl && (
            <a
              href={activeUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setOpenMenu(null)}
              className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 font-semibold flex items-center gap-1.5 whitespace-nowrap transition"
            >
              <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>{compact ? '상품 보기' : '바로가기'}</span>
            </a>
          )}
          {showBump && (
            <button
              type="button"
              disabled={Boolean(busyChannel)}
              onClick={() => runPopoverAction('bump')}
              className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition"
            >
              <ArrowUpCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>상단업</span>
            </button>
          )}
          {showUpdatePrice && (
            <button
              type="button"
              disabled={Boolean(busyChannel)}
              onClick={() => runPopoverAction('update_price')}
              className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition"
            >
              <RefreshCw className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>가격동기화</span>
            </button>
          )}
          {showRotate && (
            <button
              type="button"
              disabled={Boolean(busyChannel)}
              onClick={() => runPopoverAction('rotate')}
              className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition"
            >
              <RotateCw className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>순환 재등록</span>
            </button>
          )}
          <div className="my-1 border-t border-slate-100" />
          <button
            type="button"
            disabled={Boolean(busyChannel)}
            onClick={() => runPopoverAction('delete')}
            className="w-full px-3 py-2 text-left text-rose-600 hover:bg-rose-50 font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition"
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
            <span>{compact ? '마켓 삭제' : '삭제'}</span>
          </button>
        </div>
      )}
    </div>
  );
}

interface WorkspaceChannelBarProps {
  products: ProductItem[];
  selectedIds: Set<number>;
  hasEmptySelection?: boolean;
  selectionBadgeLabel?: string;
  scopeLabel?: string;
  helperStatus: PcHelperStatusResponse | null;
  busyChannel: string | null;
  fruitsMode: FruitsUploadMode;
  collapsed?: boolean;
  onChangeFruitsMode: (mode: FruitsUploadMode) => void;
  onRunMultiChannelAction: (
    channels: WorkspaceChannelKey[],
    action: AutoUploadBatchAction,
    productIds: number[]
  ) => Promise<void>;
  onCancelHelperJobs: (cancelAll?: boolean) => Promise<void>;
  onNavigateSettings: () => void;
}

/**
 * 워크스페이스 상단 6대 채널 멀티선택 통합 컨트롤 바 + 실시간 PC 헬퍼 작업 진행 스트립
 */
export function WorkspaceChannelBar({
  products,
  selectedIds,
  hasEmptySelection = false,
  selectionBadgeLabel,
  scopeLabel,
  helperStatus,
  busyChannel,
  fruitsMode,
  collapsed = false,
  onChangeFruitsMode,
  onRunMultiChannelAction,
  onCancelHelperJobs,
  onNavigateSettings,
}: WorkspaceChannelBarProps) {
  const toast = useToast();
  const [selectedChannels, setSelectedChannels] =
    useState<WorkspaceChannelKey[]>(loadSavedChannels);
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreAlignLeft, setMoreAlignLeft] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [dismissedJobId, setDismissedJobId] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  // 선택한 채널 구성을 로컬 스토리지에 저장해 새로고침 후에도 작업 맥락을 유지합니다.
  useEffect(() => {
    try {
      localStorage.setItem(SELECTED_CHANNELS_STORAGE_KEY, JSON.stringify(selectedChannels));
    } catch {
      // 브라우저 프라이빗 모드 등에서 저장소 접근이 제한되어도 동작을 유지합니다.
    }
  }, [selectedChannels]);

  useEffect(() => {
    if (!moreOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [moreOpen]);

  const allSelected = selectedChannels.length === WORKSPACE_CHANNELS.length;
  const singleChannel = selectedChannels.length === 1 ? selectedChannels[0] : null;
  const singleMeta = singleChannel
    ? WORKSPACE_CHANNELS.find((c) => c.key === singleChannel) || WORKSPACE_CHANNELS[0]
    : null;
  const hasFourMarket = selectedChannels.some((ch) => ch !== 'gujero' && ch !== 'smartstore');
  const hasPriceSyncChannel = hasFourMarket || selectedChannels.includes('smartstore');
  const hasRotateChannel = selectedChannels.some((ch) => ch !== 'smartstore');
  const includesFruits = selectedChannels.includes('fruits');

  const meetsChannelMinPrice = (salePrice: number, ch: WorkspaceChannelKey) => {
    if (ch === 'gujero') return salePrice > 0;
    if (ch === 'smartstore') return salePrice >= 100;
    return salePrice >= 1000;
  };

  const handleToggleAll = () => {
    setMoreOpen(false);
    if (allSelected) {
      setSelectedChannels(['gujero']);
    } else {
      setSelectedChannels(WORKSPACE_CHANNELS.map((c) => c.key));
    }
  };

  const handleToggleChannel = (ch: WorkspaceChannelKey) => {
    setMoreOpen(false);
    setSelectedChannels((prev) => {
      if (prev.includes(ch)) {
        // 최소 1개 채널은 항상 선택 상태를 유지해 액션 버튼이 빈 대상을 가리키지 않도록 합니다.
        if (prev.length <= 1) return prev;
        return prev.filter((item) => item !== ch);
      }
      return WORKSPACE_CHANNELS.map((c) => c.key).filter((k) => prev.includes(k) || k === ch);
    });
  };

  const onsaleDoneProducts = useMemo(
    () => products.filter((p) => p.status !== 'sold' && p.analysisStatus === 'done'),
    [products]
  );

  const eligibleForSingleIds = useMemo(() => {
    if (!singleChannel) return [];
    return onsaleDoneProducts
      .filter((p) => {
        if (isProductRegisteredOnChannel(p, singleChannel)) return false;
        return meetsChannelMinPrice(p.salePrice, singleChannel);
      })
      .map((p) => p.id);
  }, [onsaleDoneProducts, singleChannel]);

  const eligibleMultiUploadIds = useMemo(() => {
    return onsaleDoneProducts
      .filter((p) =>
        selectedChannels.some(
          (ch) =>
            !isProductRegisteredOnChannel(p, ch) && meetsChannelMinPrice(p.salePrice, ch)
        )
      )
      .map((p) => p.id);
  }, [onsaleDoneProducts, selectedChannels]);

  // 각 채널별 등록 완료 상품 건수를 한눈에 볼 수 있도록 집계합니다.
  const channelRegisteredCounts = useMemo(() => {
    const counts: Record<WorkspaceChannelKey, number> = {
      gujero: 0,
      smartstore: 0,
      bunjang: 0,
      joongna: 0,
      fruits: 0,
      charan: 0,
    };
    for (const p of products) {
      for (const ch of WORKSPACE_CHANNELS) {
        if (isProductRegisteredOnChannel(p, ch.key)) counts[ch.key] += 1;
      }
    }
    return counts;
  }, [products]);

  const dispatchAction = async (action: AutoUploadBatchAction) => {
    setMoreOpen(false);
    const effectiveChannels =
      action === 'bump'
        ? selectedChannels.filter((ch) => ch !== 'gujero' && ch !== 'smartstore')
        : action === 'update_price'
          ? selectedChannels.filter((ch) => ch !== 'gujero')
          : action === 'rotate'
            ? selectedChannels.filter((ch) => ch !== 'smartstore')
            : selectedChannels;

    if (effectiveChannels.length === 0) {
      if (action === 'bump') {
        toast.info('번개장터·중고나라·후르츠·차란 중 1개 이상 선택해 주세요.');
      } else if (action === 'update_price') {
        toast.info('스마트스토어 또는 4대 마켓 중 1개 이상 선택해 주세요.');
      } else if (action === 'rotate') {
        toast.info('스마트스토어는 순환 재등록을 지원하지 않습니다. 다른 채널을 선택해 주세요.');
      }
      return;
    }

    if (hasEmptySelection) {
      toast.info(
        '선택한 폴더에 작업할 상품이 없습니다.',
        '현재 필터(판매중/업로드 상태)에 맞는 상품이 있는지 확인해 주세요.'
      );
      return;
    }

    const chosen = Array.from(selectedIds);
    if (chosen.length > 0) {
      await onRunMultiChannelAction(effectiveChannels, action, chosen);
      return;
    }

    if (action === 'upload') {
      const targetIds = singleChannel ? eligibleForSingleIds : eligibleMultiUploadIds;
      if (targetIds.length === 0) {
        toast.info(
          scopeLabel
            ? singleMeta
              ? `${scopeLabel}에 ${singleMeta.label} 미등록(판매중) 상품이 없습니다.`
              : `${scopeLabel}에 업로드할 판매중 미등록 상품이 없습니다.`
            : singleMeta
              ? `${singleMeta.label}에 업로드할 판매중 미등록 상품이 없습니다.`
              : '선택한 채널에 업로드할 판매중 미등록 상품이 없습니다.',
          '분석 완료 및 판매가 입력 여부를 확인해 주세요.'
        );
        return;
      }
      await onRunMultiChannelAction(effectiveChannels, 'upload', targetIds);
      return;
    }

    const registeredIds = products
      .filter((p) => effectiveChannels.some((ch) => isProductRegisteredOnChannel(p, ch)))
      .map((p) => p.id);
    if (registeredIds.length === 0) {
      toast.info(
        scopeLabel
          ? `${scopeLabel}에 ${singleMeta ? singleMeta.label : '선택한 채널'} 등록 상품이 없습니다.`
          : singleMeta
            ? `${singleMeta.label}에 등록된 상품이 없습니다.`
            : '선택한 채널에 등록된 상품이 없습니다.'
      );
      return;
    }
    await onRunMultiChannelAction(effectiveChannels, action, registeredIds);
  };

  const activeJobs = helperStatus?.activeJobs || [];
  const runningJob =
    activeJobs.find((j) => j.status === 'running') ||
    activeJobs.find((j) => j.status === 'queued') ||
    null;
  const queuedCount = activeJobs.filter(
    (j) => j.status === 'queued' && j.id !== runningJob?.id
  ).length;
  const totalPendingJobs = activeJobs.filter(
    (j) => j.status === 'running' || j.status === 'queued'
  ).length;

  const latestJob = runningJob || activeJobs[0] || null;
  const isRecentFinished = Boolean(
    latestJob &&
      !runningJob &&
      Date.now() - Date.parse(latestJob.updatedAt || latestJob.createdAt || '') < 10 * 60 * 1000
  );
  const visibleJob =
    runningJob || (isRecentFinished && dismissedJobId !== latestJob?.id ? latestJob : null);
  const visibleMarketLabel = visibleJob
    ? WORKSPACE_CHANNELS.find((c) => c.key === visibleJob.market)?.label || visibleJob.market
    : '';
  const doneCount = visibleJob
    ? visibleJob.items.filter(
        (i) => i.status === 'success' || i.status === 'failed' || i.status === 'skipped'
      ).length
    : 0;
  const failCount = visibleJob
    ? visibleJob.items.filter((i) => i.status === 'failed').length
    : 0;
  const connected = Boolean(helperStatus?.connected);

  const handleCancelClick = async () => {
    if (cancelling) return;
    setCancelling(true);
    try {
      await onCancelHelperJobs(totalPendingJobs > 1);
    } finally {
      setCancelling(false);
    }
  };

  const targetBadgeText =
    selectedIds.size > 0 || hasEmptySelection
      ? selectionBadgeLabel || `선택 ${selectedIds.size}건`
      : singleMeta
        ? scopeLabel
          ? `${scopeLabel} 미등록 ${eligibleForSingleIds.length}건`
          : `미등록 ${eligibleForSingleIds.length}건`
        : scopeLabel
          ? `${scopeLabel} ${onsaleDoneProducts.length}건 · ${selectedChannels.length}채널`
          : `대상 ${onsaleDoneProducts.length}건 · ${selectedChannels.length}채널`;

  const uploadLabel = busyChannel?.endsWith(':upload')
    ? '전송 중...'
    : singleMeta
      ? `${singleMeta.shortLabel} 업로드`
      : `${selectedChannels.length}채널 업로드`;

  const uploadTitle = singleMeta
    ? `${singleMeta.label} 업로드`
    : `${selectedChannels.length}개 채널 일괄 업로드`;

  const deleteLabel = singleMeta
    ? `${singleMeta.shortLabel} 삭제`
    : `${selectedChannels.length}채널 삭제`;

  const deleteTitle = singleMeta
    ? `${singleMeta.label} 삭제`
    : `${selectedChannels.length}개 채널 일괄 삭제`;

  // 디렉토리 뷰 기본 접힘 상태에서 실행·완료된 헬퍼 작업이 없으면 불필요한 빈 카드를 렌더링하지 않습니다.
  if (collapsed && !visibleJob) return null;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs">
      {!collapsed && (
        <div className="px-2.5 py-2 flex flex-col lg:flex-row lg:flex-wrap lg:items-center lg:justify-between gap-2 lg:gap-1.5">
          {/* 좌측: 모바일 7열 균등 그리드(가로 스크롤 0%) / PC 콤팩트 로고 알약 + 후르츠 모드 토글 */}
          <div className="flex flex-col gap-1.5 lg:flex-row lg:flex-wrap lg:items-center lg:gap-1.5">
            <div className="grid grid-cols-7 gap-1 lg:flex lg:flex-wrap lg:items-center lg:gap-1.5">
              <button
                type="button"
                onClick={handleToggleAll}
                title={allSelected ? '전체 선택 해제' : '6개 채널 전체 선택'}
                aria-pressed={allSelected}
                className={`flex flex-col items-center justify-center gap-0.5 py-1.5 px-0.5 min-h-[46px] relative rounded-lg border min-w-0 lg:flex-row lg:gap-1.5 lg:px-2.5 lg:py-1.5 lg:min-h-0 lg:h-8 lg:whitespace-nowrap lg:shrink-0 transition cursor-pointer ${
                  allSelected
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="w-5 h-5 lg:w-4 lg:h-4 inline-flex items-center justify-center shrink-0">
                  <LayoutGrid className="w-4 h-4" />
                </span>
                <span className="text-[10px] lg:text-xs font-bold leading-none truncate max-w-full">
                  전체
                </span>
              </button>

              {WORKSPACE_CHANNELS.map((ch) => {
                const isSelected = selectedChannels.includes(ch.key);
                const regCount = channelRegisteredCounts[ch.key];
                const meta = MARKET_LOGO_META[ch.key];
                return (
                  <button
                    key={ch.key}
                    type="button"
                    onClick={() => handleToggleChannel(ch.key)}
                    title={regCount > 0 ? `${ch.label} (등록 ${regCount}건)` : ch.label}
                    aria-pressed={isSelected}
                    className={`flex flex-col items-center justify-center gap-0.5 py-1.5 px-0.5 min-h-[46px] relative rounded-lg border min-w-0 lg:flex-row lg:gap-1.5 lg:px-2.5 lg:py-1.5 lg:min-h-0 lg:h-8 lg:whitespace-nowrap lg:shrink-0 transition cursor-pointer ${
                      isSelected
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <MarketLogo
                      market={ch.key}
                      size="sm"
                      dimmed={!isSelected}
                      className="lg:w-4 lg:h-4"
                    />
                    <span className="lg:hidden text-[10px] font-bold leading-none truncate max-w-full">
                      {meta.microLabel}
                    </span>
                    <span className="hidden lg:inline text-xs font-bold leading-none">
                      {meta.shortLabel}
                    </span>
                    {regCount > 0 && (
                      <>
                        <span
                          aria-hidden="true"
                          className={`lg:hidden absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full pointer-events-none ${
                            isSelected ? 'bg-emerald-400' : 'bg-emerald-500'
                          }`}
                        />
                        <span
                          className={`hidden lg:inline-flex text-[10px] leading-none font-extrabold tabular-nums ${
                            isSelected ? 'text-emerald-300' : 'text-emerald-700'
                          }`}
                        >
                          {regCount}
                        </span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>

            {includesFruits && (
              <div className="flex items-center justify-between gap-2 lg:inline-flex lg:items-center">
                <span className="lg:hidden text-[11px] font-bold text-slate-500 inline-flex items-center gap-1.5">
                  <MarketLogo market="fruits" size="2xs" />
                  <span>후르츠 방식</span>
                </span>
                <div className="h-10 lg:h-8 inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 shrink-0">
                  {(
                    [
                      { key: 'web', label: '웹' },
                      { key: 'ldplayer', label: 'LDPlayer' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => onChangeFruitsMode(m.key)}
                      className={`h-full px-2.5 lg:px-2 rounded-md text-[11px] font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
                        fruitsMode === m.key
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 우측: 대상 건수 · 업로드/삭제/더보기 · PC 헬퍼 상태 칩 (모바일 2줄 균등 정렬 / 데스크톱 1줄 유지) */}
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:gap-1">
            <div className="flex items-center justify-between gap-2 lg:contents">
              <span
                title={targetBadgeText}
                className={`h-8 px-2 rounded-lg text-xs font-bold border inline-flex items-center min-w-0 lg:max-w-[196px] xl:max-w-[224px] tabular-nums lg:shrink-0 lg:order-1 ${
                  selectedIds.size > 0
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : hasEmptySelection
                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                      : 'bg-slate-50 border-slate-200 text-slate-600'
                }`}
              >
                <span className="truncate">{targetBadgeText}</span>
              </span>

              <button
                type="button"
                onClick={onNavigateSettings}
                title="상점 설정에서 PC 헬퍼 연결 · 설치파일 관리"
                className={`h-8 px-2 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer lg:order-last ${
                  connected
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    connected ? 'bg-emerald-500' : 'bg-slate-300'
                  }`}
                />
                <span className="max-w-[104px] xl:max-w-[128px] truncate">
                  {connected ? `헬퍼 연결됨 (${helperStatus?.pcName || '내 PC'})` : '헬퍼 설정'}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-[1fr_1fr_auto] gap-1.5 lg:contents">
              <button
                type="button"
                disabled={Boolean(busyChannel)}
                onClick={() => void dispatchAction('upload')}
                title={uploadTitle}
                className="w-full lg:w-auto min-h-10 lg:min-h-0 lg:h-8 px-2 sm:px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-55 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap min-w-0 lg:shrink-0 transition cursor-pointer lg:order-2"
              >
                <Upload className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="truncate">{uploadLabel}</span>
              </button>

              <button
                type="button"
                disabled={Boolean(busyChannel)}
                onClick={() => void dispatchAction('delete')}
                title={deleteTitle}
                className="w-full lg:w-auto min-h-10 lg:min-h-0 lg:h-8 px-2 rounded-lg border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 disabled:opacity-55 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap min-w-0 lg:shrink-0 transition cursor-pointer lg:order-3"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{deleteLabel}</span>
              </button>

              <div ref={moreRef} className="relative shrink-0 lg:order-4">
                <button
                  type="button"
                  disabled={Boolean(busyChannel)}
                  onClick={() => {
                    // 좁은 모바일 화면에서 더보기 버튼이 좌측에 위치할 때 드롭다운이 화면 밖으로 잘리지 않도록 정렬 방향을 결정합니다.
                    if (!moreOpen && moreRef.current) {
                      const rect = moreRef.current.getBoundingClientRect();
                      setMoreAlignLeft(rect.right < 224);
                    }
                    setMoreOpen((v) => !v);
                  }}
                  className="min-h-10 lg:min-h-0 lg:h-8 px-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-55 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                >
                  <span>더보기</span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                </button>
                {moreOpen && (
                  <div
                    className={`absolute ${
                      moreAlignLeft ? 'left-0 sm:left-auto sm:right-0' : 'right-0 sm:right-0'
                    } mt-1.5 w-52 max-w-[calc(100vw-2rem)] rounded-xl bg-white border border-slate-200 shadow-lg py-1 z-30 text-xs`}
                  >
                    {hasRotateChannel && (
                      <button
                        type="button"
                        onClick={() => void dispatchAction('rotate')}
                        className="w-full px-3 py-2.5 sm:py-2 text-left text-slate-700 hover:bg-slate-50 font-bold flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                      >
                        <RotateCw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>순환 재업로드 (삭제→재등록)</span>
                      </button>
                    )}
                    {hasFourMarket && (
                      <button
                        type="button"
                        onClick={() => void dispatchAction('bump')}
                        className="w-full px-3 py-2.5 sm:py-2 text-left text-slate-700 hover:bg-slate-50 font-bold flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                      >
                        <ArrowUpCircle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>상단업 (끌어올리기)</span>
                      </button>
                    )}
                    {hasPriceSyncChannel && (
                      <button
                        type="button"
                        onClick={() => void dispatchAction('update_price')}
                        className="w-full px-3 py-2.5 sm:py-2 text-left text-slate-700 hover:bg-slate-50 font-bold flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>판매가 동기화</span>
                      </button>
                    )}
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        onNavigateSettings();
                      }}
                      className="w-full px-3 py-2.5 sm:py-2 text-left text-slate-700 hover:bg-slate-50 font-semibold flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                    >
                      <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <span>자동 순환 · 예약 설정</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            <span aria-hidden="true" className="hidden lg:block w-px h-5 bg-slate-200 shrink-0 lg:order-5" />
          </div>
        </div>
      )}

      {/* 실시간 PC 헬퍼 작업 진행 스트립 */}
      {visibleJob && (
        <>
          <div
            className={`bg-slate-50 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs ${
              collapsed
                ? showLogs
                  ? 'rounded-t-2xl'
                  : 'rounded-2xl'
                : showLogs
                  ? 'border-t border-slate-100'
                  : 'border-t border-slate-100 rounded-b-2xl'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              {visibleJob.status === 'queued' || visibleJob.status === 'running' ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
              ) : visibleJob.status === 'completed' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
              )}
              <MarketLogo market={visibleJob.market} size="2xs" />
              <span className="font-bold text-slate-800 truncate tabular-nums">
                [{visibleMarketLabel} {getJobDisplayActionLabel(visibleJob)}] 완료 {doneCount}/
                {visibleJob.items.length}
              </span>
              {queuedCount > 0 && (
                <span className="px-2 py-0.5 rounded-md bg-slate-200/80 text-slate-700 text-[11px] font-bold whitespace-nowrap shrink-0 tabular-nums">
                  대기 +{queuedCount}건
                </span>
              )}
              {failCount > 0 && (
                <span className="text-rose-600 font-bold whitespace-nowrap shrink-0 tabular-nums">
                  실패 {failCount}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowLogs((v) => !v)}
                className="h-7 px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer"
              >
                <span>로그 보기 ({visibleJob.logs.length})</span>
                {showLogs ? (
                  <ChevronUp className="w-3 h-3 shrink-0" />
                ) : (
                  <ChevronDown className="w-3 h-3 shrink-0" />
                )}
              </button>
              {runningJob ? (
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={() => void handleCancelClick()}
                  className="h-7 px-2 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-60 text-rose-700 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                >
                  <Square className="w-3 h-3 shrink-0" />
                  <span>{totalPendingJobs > 1 ? '전체 중단' : '중단'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  aria-label="진행 배너 닫기"
                  onClick={() => {
                    setShowLogs(false);
                    setDismissedJobId(visibleJob.id);
                  }}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {showLogs && (
            <div className="max-h-36 overflow-y-auto bg-slate-900 text-slate-200 font-mono text-[11px] leading-relaxed px-3.5 py-2.5 space-y-0.5 rounded-b-2xl">
              {visibleJob.logs.length === 0 ? (
                <div className="text-slate-400">실행 로그를 기다리는 중입니다...</div>
              ) : (
                visibleJob.logs.map((line, idx) => <div key={idx}>{line}</div>)
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
