import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, ArrowUpCircle, CheckCircle2, ChevronDown, ChevronUp,
  ExternalLink, RefreshCw, Square, Trash2, Upload, X,
} from 'lucide-react';
import type {
  AutoUploadAction, AutoUploadMarket, FruitsUploadMode, PcHelperStatusResponse, ProductItem,
} from '../../shared/types';
import { useToast } from './ToastContext';

export type WorkspaceChannelKey = 'gujero' | AutoUploadMarket;

export const WORKSPACE_CHANNELS: Array<{ key: WorkspaceChannelKey; label: string; shortLabel: string }> = [
  { key: 'gujero', label: '구제로', shortLabel: '구제로' },
  { key: 'bunjang', label: '번개장터', shortLabel: '번장' },
  { key: 'joongna', label: '중고나라', shortLabel: '중고' },
  { key: 'fruits', label: '후르츠', shortLabel: '후르츠' },
  { key: 'charan', label: '차란', shortLabel: '차란' },
];

export const CHANNEL_ACTION_LABELS: Record<AutoUploadAction, string> = {
  upload: '업로드', bump: '상단업', update_price: '가격동기화', delete: '삭제',
};

// 삭제 마커('d_...', '삭제됨', '미등록')를 제외하고 실제 마켓에 살아있는 PID만 등록 상태로 판별합니다.
export function isActiveMarketPid(rawPid?: string): boolean {
  const pid = (rawPid || '').trim();
  return Boolean(pid && pid !== '삭제됨' && pid !== '미등록' && !/^d/i.test(pid));
}

export function isProductRegisteredOnChannel(product: ProductItem, channel: WorkspaceChannelKey): boolean {
  if (channel === 'gujero') return product.gujeroStatus === '등록완료';
  const pidMap: Record<AutoUploadMarket, string | undefined> = {
    bunjang: product.bunjangPid, joongna: product.joongnaPid,
    fruits: product.fruitsPid, charan: product.charanPid,
  };
  return isActiveMarketPid(pidMap[channel]);
}

export function getProductChannelUrl(product: ProductItem, channel: WorkspaceChannelKey): string | null {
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
  busyChannel: string | null;
  onRunChannelAction: (channel: WorkspaceChannelKey, action: AutoUploadAction, productIds: number[]) => Promise<void>;
}

/**
 * 테이블 뷰와 스튜디오 카드가 공유하는 상품별 5채널 인터랙티브 칩 바
 * - 미등록 클릭 시 즉시 업로드, 등록됨 클릭 시 뷰포트 고정 팝오버(상품 보기·상단업·가격동기화·삭제)를 엽니다.
 */
export function ProductChannelChips({ product, compact = false, busyChannel, onRunChannelAction }: ProductChannelChipsProps) {
  const [openMenu, setOpenMenu] = useState<{ channel: WorkspaceChannelKey; top: number; left: number; above: boolean } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpenMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpenMenu(null); };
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

  const handleChipClick = (e: React.MouseEvent<HTMLButtonElement>, channel: WorkspaceChannelKey, registered: boolean) => {
    e.stopPropagation();
    if (!registered) { void onRunChannelAction(channel, 'upload', [product.id]); return; }
    if (openMenu?.channel === channel) { setOpenMenu(null); return; }
    const rect = e.currentTarget.getBoundingClientRect();
    const above = window.innerHeight - rect.bottom < 165;
    setOpenMenu({
      channel,
      top: above ? rect.top - 4 : rect.bottom + 4,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 156)),
      above,
    });
  };

  const runPopoverAction = (action: AutoUploadAction) => {
    if (!openMenu) return;
    const ch = openMenu.channel;
    setOpenMenu(null);
    void onRunChannelAction(ch, action, [product.id]);
  };

  const activeUrl = openMenu ? getProductChannelUrl(product, openMenu.channel) : null;

  return (
    <div ref={rootRef} className="inline-flex flex-wrap items-center gap-1">
      {WORKSPACE_CHANNELS.map((ch) => {
        const registered = isProductRegisteredOnChannel(product, ch.key);
        return (
          <button
            key={ch.key}
            type="button"
            disabled={disabled && !registered}
            onClick={(e) => handleChipClick(e, ch.key, registered)}
            title={registered ? `${ch.label} 등록완료 (클릭하여 관리)` : '클릭하여 즉시 업로드'}
            className={`h-6 px-2 rounded-md border text-[11px] leading-none inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
              registered
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800 font-bold hover:bg-emerald-100'
                : 'bg-white border-slate-200 text-slate-500 font-semibold hover:border-emerald-600 hover:text-emerald-700'
            }`}
          >
            {registered && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />}
            <span>{compact ? ch.shortLabel : ch.label}</span>
          </button>
        );
      })}

      {openMenu && (
        <div
          ref={menuRef}
          style={{ top: openMenu.top, left: openMenu.left, transform: openMenu.above ? 'translateY(-100%)' : undefined }}
          className="fixed z-50 w-36 rounded-xl bg-white border border-slate-200 shadow-xl py-1 text-xs"
        >
          {activeUrl && (
            <a href={activeUrl} target="_blank" rel="noopener noreferrer" onClick={() => setOpenMenu(null)} className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 font-semibold flex items-center gap-1.5 whitespace-nowrap transition">
              <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" /><span>{compact ? '상품 보기' : '바로가기'}</span>
            </a>
          )}
          {openMenu.channel !== 'gujero' && (
            <>
              <button type="button" disabled={Boolean(busyChannel)} onClick={() => runPopoverAction('bump')} className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition">
                <ArrowUpCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" /><span>상단업</span>
              </button>
              <button type="button" disabled={Boolean(busyChannel)} onClick={() => runPopoverAction('update_price')} className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition">
                <RefreshCw className="w-3.5 h-3.5 text-slate-400 shrink-0" /><span>가격동기화</span>
              </button>
            </>
          )}
          {(activeUrl || openMenu.channel !== 'gujero') && (
            <div className="my-1 border-t border-slate-100" />
          )}
          <button type="button" disabled={Boolean(busyChannel)} onClick={() => runPopoverAction('delete')} className="w-full px-3 py-2 text-left text-rose-600 hover:bg-rose-50 font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 transition">
            <Trash2 className="w-3.5 h-3.5 shrink-0" /><span>{compact ? '마켓 삭제' : '삭제'}</span>
          </button>
        </div>
      )}
    </div>
  );
}

interface WorkspaceChannelBarProps {
  products: ProductItem[];
  selectedIds: Set<number>;
  helperStatus: PcHelperStatusResponse | null;
  busyChannel: string | null;
  fruitsMode: FruitsUploadMode;
  onChangeFruitsMode: (mode: FruitsUploadMode) => void;
  onRunChannelAction: (channel: WorkspaceChannelKey, action: AutoUploadAction, productIds: number[]) => Promise<void>;
  onCancelHelperJobs: () => Promise<void>;
  onNavigateSettings: () => void;
}

/**
 * 워크스페이스 상단 5대 채널 통합 컨트롤 바 + 실시간 PC 헬퍼 작업 진행 스트립
 */
export function WorkspaceChannelBar({
  products, selectedIds, helperStatus, busyChannel, fruitsMode,
  onChangeFruitsMode, onRunChannelAction, onCancelHelperJobs, onNavigateSettings,
}: WorkspaceChannelBarProps) {
  const toast = useToast();
  const [activeChannel, setActiveChannel] = useState<WorkspaceChannelKey>('gujero');
  const [moreOpen, setMoreOpen] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [dismissedJobId, setDismissedJobId] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [moreOpen]);

  const activeMeta = WORKSPACE_CHANNELS.find((c) => c.key === activeChannel) || WORKSPACE_CHANNELS[0];

  const eligibleUploadIds = useMemo(() => products.filter((p) => {
    if (p.status === 'sold' || p.analysisStatus !== 'done' || isProductRegisteredOnChannel(p, activeChannel)) return false;
    return activeChannel === 'gujero' ? p.salePrice > 0 : p.salePrice >= 1000;
  }).map((p) => p.id), [products, activeChannel]);

  const registeredChannelIds = useMemo(
    () => products.filter((p) => isProductRegisteredOnChannel(p, activeChannel)).map((p) => p.id),
    [products, activeChannel]
  );

  // 각 채널별 등록 완료 상품 건수를 한눈에 볼 수 있도록 읽기 전용 카운트를 집계합니다.
  const channelRegisteredCounts = useMemo(() => {
    const counts: Record<WorkspaceChannelKey, number> = {
      gujero: 0, bunjang: 0, joongna: 0, fruits: 0, charan: 0,
    };
    for (const p of products) {
      for (const ch of WORKSPACE_CHANNELS) {
        if (isProductRegisteredOnChannel(p, ch.key)) counts[ch.key] += 1;
      }
    }
    return counts;
  }, [products]);

  const dispatchAction = async (action: AutoUploadAction) => {
    setMoreOpen(false);
    const chosen = Array.from(selectedIds);
    if (chosen.length > 0) { await onRunChannelAction(activeChannel, action, chosen); return; }
    if (action === 'upload') {
      if (eligibleUploadIds.length === 0) {
        toast.info(`${activeMeta.label}에 업로드할 판매중 미등록 상품이 없습니다.`, '분석 완료 및 판매가 입력 여부를 확인해 주세요.');
        return;
      }
      await onRunChannelAction(activeChannel, 'upload', eligibleUploadIds);
      return;
    }
    if (registeredChannelIds.length === 0) { toast.info(`${activeMeta.label}에 등록된 상품이 없습니다.`); return; }
    await onRunChannelAction(activeChannel, action, registeredChannelIds);
  };

  const activeJobs = helperStatus?.activeJobs || [];
  const runningJob = activeJobs.find((j) => j.status === 'queued' || j.status === 'running');
  const latestJob = runningJob || activeJobs[0] || null;
  const isRecentFinished = Boolean(
    latestJob && !runningJob && Date.now() - Date.parse(latestJob.updatedAt || latestJob.createdAt || '') < 10 * 60 * 1000
  );
  const visibleJob = runningJob || (isRecentFinished && dismissedJobId !== latestJob?.id ? latestJob : null);
  const visibleMarketLabel = visibleJob ? WORKSPACE_CHANNELS.find((c) => c.key === visibleJob.market)?.label || visibleJob.market : '';
  const doneCount = visibleJob ? visibleJob.items.filter((i) => i.status === 'success' || i.status === 'failed' || i.status === 'skipped').length : 0;
  const failCount = visibleJob ? visibleJob.items.filter((i) => i.status === 'failed').length : 0;
  const connected = Boolean(helperStatus?.connected);

  const handleCancelClick = async () => {
    if (cancelling) return;
    setCancelling(true);
    try { await onCancelHelperJobs(); } finally { setCancelling(false); }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs">
      <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        {/* 좌측: 5채널 선택 필 + 후르츠 모드 토글 */}
        <div className="flex flex-wrap items-center gap-1.5">
          {WORKSPACE_CHANNELS.map((ch) => {
            const isActive = activeChannel === ch.key;
            const regCount = channelRegisteredCounts[ch.key];
            return (
              <button
                key={ch.key}
                type="button"
                onClick={() => { setActiveChannel(ch.key); setMoreOpen(false); }}
                className={`h-8 px-2.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer ${
                  isActive
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'bg-slate-50 border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span>{ch.label}</span>
                {regCount > 0 && (
                  <span className={`text-[10px] font-extrabold tabular-nums ${isActive ? 'text-emerald-300' : 'text-emerald-700'}`}>
                    {regCount}
                  </span>
                )}
              </button>
            );
          })}
          {activeChannel === 'fruits' && (
            <div className="h-8 inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 ml-0.5 shrink-0">
              {([{ key: 'web', label: '웹' }, { key: 'ldplayer', label: 'LDPlayer' }] as const).map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => onChangeFruitsMode(m.key)}
                  className={`h-full px-2 rounded-md text-[11px] font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
                    fruitsMode === m.key ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 우측: 대상 건수 · 업로드/삭제/더보기 · PC 헬퍼 상태 칩 */}
        <div className="flex flex-wrap items-center gap-2">
          <span className={`h-8 px-2.5 rounded-lg text-xs font-bold border inline-flex items-center whitespace-nowrap shrink-0 tabular-nums ${
            selectedIds.size > 0 ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-slate-50 border-slate-200 text-slate-600'
          }`}>
            {selectedIds.size > 0 ? `선택 ${selectedIds.size}건` : `판매중 미등록 ${eligibleUploadIds.length}건`}
          </span>

          <button type="button" disabled={Boolean(busyChannel)} onClick={() => void dispatchAction('upload')} className="h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-55 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer">
            <Upload className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>{busyChannel === `${activeChannel}:upload` ? '전송 중...' : `${activeMeta.label} 업로드`}</span>
          </button>

          <button type="button" disabled={Boolean(busyChannel)} onClick={() => void dispatchAction('delete')} className="h-8 px-2.5 rounded-lg border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 disabled:opacity-55 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer">
            <Trash2 className="w-3.5 h-3.5 shrink-0" /><span>{activeMeta.label} 삭제</span>
          </button>

          {activeChannel !== 'gujero' && (
            <div ref={moreRef} className="relative shrink-0">
              <button type="button" disabled={Boolean(busyChannel)} onClick={() => setMoreOpen((v) => !v)} className="h-8 px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-55 text-slate-700 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer">
                <span>더보기</span><ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              </button>
              {moreOpen && (
                <div className="absolute right-0 mt-1.5 w-32 rounded-xl bg-white border border-slate-200 shadow-lg py-1 z-30 text-xs">
                  <button type="button" onClick={() => void dispatchAction('bump')} className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 font-bold flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer">
                    <ArrowUpCircle className="w-3.5 h-3.5 text-slate-500 shrink-0" /><span>상단업</span>
                  </button>
                  <button type="button" onClick={() => void dispatchAction('update_price')} className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 font-bold flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer">
                    <RefreshCw className="w-3.5 h-3.5 text-slate-500 shrink-0" /><span>가격동기화</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <span aria-hidden="true" className="hidden sm:block w-px h-5 bg-slate-200 shrink-0" />

          <button
            type="button"
            onClick={onNavigateSettings}
            title="상점 설정에서 PC 헬퍼 연결 · 설치파일 관리"
            className={`h-8 px-2.5 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer ${
              connected ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${connected ? 'bg-emerald-500' : 'bg-slate-300'}`} />
            <span className="max-w-[140px] truncate">{connected ? `헬퍼 연결됨 (${helperStatus?.pcName || '내 PC'})` : '헬퍼 설정'}</span>
          </button>
        </div>
      </div>

      {/* 실시간 PC 헬퍼 작업 진행 스트립 */}
      {visibleJob && (
        <>
          <div className={`bg-slate-50 border-t border-slate-100 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs ${showLogs ? '' : 'rounded-b-2xl'}`}>
            <div className="flex items-center gap-2 min-w-0">
              {visibleJob.status === 'queued' || visibleJob.status === 'running' ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
              ) : visibleJob.status === 'completed' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
              )}
              <span className="font-bold text-slate-800 truncate tabular-nums">
                [{visibleMarketLabel} {CHANNEL_ACTION_LABELS[visibleJob.action]}] 완료 {doneCount}/{visibleJob.items.length}
              </span>
              {failCount > 0 && <span className="text-rose-600 font-bold whitespace-nowrap shrink-0 tabular-nums">실패 {failCount}</span>}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button type="button" onClick={() => setShowLogs((v) => !v)} className="h-7 px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer">
                <span>로그 보기 ({visibleJob.logs.length})</span>
                {showLogs ? <ChevronUp className="w-3 h-3 shrink-0" /> : <ChevronDown className="w-3 h-3 shrink-0" />}
              </button>
              {runningJob ? (
                <button type="button" disabled={cancelling} onClick={() => void handleCancelClick()} className="h-7 px-2 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-60 text-rose-700 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer">
                  <Square className="w-3 h-3 shrink-0" /><span>중단</span>
                </button>
              ) : (
                <button type="button" aria-label="진행 배너 닫기" onClick={() => { setShowLogs(false); setDismissedJobId(visibleJob.id); }} className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition cursor-pointer">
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
