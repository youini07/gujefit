import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertCircle, ArrowLeft, ArrowUpCircle, Check, CheckCircle2, ChevronDown, ChevronUp,
  Copy, Download, ExternalLink, KeyRound, Monitor, Play, RefreshCw, Search, Smartphone, Square, Terminal, Trash2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  launchPcHelperSync,
  setCachedPcHelperPairToken,
  warmPcHelperPairToken,
} from '../lib/pcHelperLauncher';
import { usePwaInstall } from '../lib/usePwaInstall';
import { isActiveMarketplacePid } from '../../shared/autoUploadPayload';
import { formatMarketTitleWithCode } from '../../shared/priceUtils';
import type {
  AutoUploadAction, AutoUploadMarket, FruitsUploadMode, PcHelperJob, PcHelperStatusResponse, ProductItem,
} from '../../shared/types';
import { PcHelperLaunchModal } from '../components/PcHelperLaunchModal';
import { PwaInstallGuideModal } from '../components/PwaInstallGuideModal';
import { useToast } from '../components/ToastContext';

interface PcHelperPageProps {
  products: ProductItem[];
  onRefresh: () => void;
  publicDownloadOnly?: boolean;
}

const MARKET_META: Array<{ key: AutoUploadMarket; label: string; shortLabel: string; sub: string }> = [
  { key: 'bunjang', label: '번개장터', shortLabel: '번장', sub: '크롬 전용 프로필 (9322)' },
  { key: 'joongna', label: '중고나라', shortLabel: '중고', sub: '크롬 전용 프로필 (9323)' },
  { key: 'fruits', label: '후르츠패밀리', shortLabel: '후르츠', sub: '크롬 웹(9324) · LDPlayer' },
  { key: 'charan', label: '차란', shortLabel: '차란', sub: 'LDPlayer 모바일 연동' },
];

const ACTION_LABELS: Record<AutoUploadAction, string> = {
  upload: '오토 업로드', bump: '상단업', update_price: '판매가 동기화', delete: '마켓 삭제',
};

const SETUP_STEPS = [
  { title: '설치파일(.exe) 다운로드 및 실행', desc: '매장 Windows PC에 헬퍼 프로그램을 설치 후 실행합니다.' },
  { title: '연동 코드 복사 후 붙여넣기 (최초 1회)', desc: '아래 연동 코드를 PC 헬퍼에 입력해 내 계정과 페어링합니다.' },
  { title: '오픈마켓 최초 1회 로그인 후 자동 업로드', desc: '헬퍼에서 마켓 로그인을 마치면 웹에서 원클릭 전송됩니다.' },
];

const JOB_STATUS_LABEL: Record<PcHelperJob['status'], { text: string; cls: string }> = {
  queued: { text: '대기중', cls: 'bg-amber-50 border border-amber-200 text-amber-800' },
  running: { text: '실행중', cls: 'bg-amber-50 border border-amber-200 text-amber-800' },
  completed: { text: '완료', cls: 'bg-emerald-50 border border-emerald-200 text-emerald-700' },
  cancelled: { text: '중단됨', cls: 'bg-rose-50 border border-rose-200 text-rose-700' },
  failed: { text: '실패', cls: 'bg-rose-50 border border-rose-200 text-rose-700' },
};

const ITEM_STATUS_META: Record<string, { text: string; cls: string }> = {
  success: { text: '성공', cls: 'bg-emerald-50 text-emerald-700' },
  running: { text: '진행중', cls: 'bg-amber-50 text-amber-800' },
  failed: { text: '실패', cls: 'bg-rose-50 text-rose-700' },
  skipped: { text: '건너뜀', cls: 'bg-slate-100 text-slate-600' },
  pending: { text: '대기', cls: 'bg-slate-100 text-slate-600' },
};

const PID_FIELD_MAP: Record<AutoUploadMarket, 'bunjangPid' | 'joongnaPid' | 'fruitsPid' | 'charanPid'> = {
  bunjang: 'bunjangPid', joongna: 'joongnaPid', fruits: 'fruitsPid', charan: 'charanPid',
};

const getMarketPid = (p: ProductItem, market: AutoUploadMarket) => p[PID_FIELD_MAP[market]] || '';

function getMarketProductUrl(market: AutoUploadMarket, pid: string): string | null {
  const clean = pid.trim();
  if (!clean) return null;
  if (market === 'bunjang') return `https://m.bunjang.co.kr/products/${encodeURIComponent(clean)}`;
  if (market === 'joongna') return `https://web.joongna.com/product/${encodeURIComponent(clean)}`;
  return market === 'fruits' ? `https://fruitsfamily.com/product/${encodeURIComponent(clean.replace(/^f_/, ''))}` : null;
}

// 마켓별 글자수 한도와 LDPlayer 앱 필수 품번 정책을 반영해 실제 등록될 제목을 사전 계산합니다.
function previewMarketTitle(p: ProductItem, market: AutoUploadMarket, fruitsMode: FruitsUploadMode) {
  const code = (p.productCode || '').trim();
  const usesLd = market === 'charan' || (market === 'fruits' && fruitsMode === 'ldplayer');
  const effectiveCode = usesLd ? code || String(p.seqNum) : p.includeCodeInTitle !== false ? code : '';
  const maxLen = market === 'fruits' || market === 'charan' ? 50 : 40;
  return { title: formatMarketTitleWithCode(p.productName, effectiveCode, maxLen), codeTag: effectiveCode ? `No-${effectiveCode}` : null };
}

export function PcHelperPage({ products, onRefresh, publicDownloadOnly = false }: PcHelperPageProps) {
  const toast = useToast();
  const { isInstalled, isIos, isInAppBrowser, promptInstall } = usePwaInstall();
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const [statusData, setStatusData] = useState<PcHelperStatusResponse | null>(null);
  const [pairToken, setPairToken] = useState('');
  const [copiedToken, setCopiedToken] = useState(false);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [selectedMarket, setSelectedMarket] = useState<AutoUploadMarket>('bunjang');
  const [fruitsMode, setFruitsMode] = useState<FruitsUploadMode>('web');
  const [regFilter, setRegFilter] = useState<'all' | 'unregistered' | 'registered'>('all');
  const [query, setQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [submittingAction, setSubmittingAction] = useState<AutoUploadAction | null>(null);
  const [cancellingJob, setCancellingJob] = useState(false);
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [pendingJobAction, setPendingJobAction] = useState<{
    action: AutoUploadAction;
    title: string;
  } | null>(null);

  const lastProgressSigRef = useRef('');
  const autoSelectedKeyRef = useRef('');
  const helperConnectedRef = useRef(false);

  const fetchHelperStatus = useCallback(async () => {
    if (publicDownloadOnly) return;
    try {
      const res = await apiFetch<PcHelperStatusResponse>('/api/pc-helper/status');
      setStatusData(res);
      helperConnectedRef.current = Boolean(res.connected);
      const sig = (res.activeJobs || [])
        .map((j) => `${j.id}:${j.status}:${j.items.filter((it) => it.status === 'success').length}`)
        .join('|');
      if (lastProgressSigRef.current && lastProgressSigRef.current !== sig) onRefresh();
      lastProgressSigRef.current = sig;
    } catch {}
  }, [publicDownloadOnly, onRefresh]);

  const requestPairToken = useCallback(
    async (regenerate: boolean) => {
      if (publicDownloadOnly) return '';
      setTokenBusy(true);
      try {
        const res = await apiFetch<{ pairToken: string }>('/api/pc-helper/pair-token', {
          method: 'POST', body: JSON.stringify({ regenerate }),
        });
        const nextToken = (res.pairToken || '').trim();
        setPairToken(nextToken);
        if (nextToken) setCachedPcHelperPairToken(nextToken);
        if (regenerate) toast.success('새 연동 코드가 발급되었습니다.', 'PC 헬퍼에 새 코드를 붙여넣어 주세요.');
        return nextToken;
      } catch (err: any) {
        if (regenerate) toast.error('연동 코드 재발급 실패', err?.message);
        return '';
      } finally {
        setTokenBusy(false);
      }
    },
    [publicDownloadOnly, toast]
  );

  // 페이지 활성 시 페어링 토큰을 사전 캐싱하고 4초 주기로 헬퍼 연결·작업 진행률을 폴링합니다.
  useEffect(() => {
    if (publicDownloadOnly) return;
    void warmPcHelperPairToken();
    void fetchHelperStatus();
    void requestPairToken(false);
    const timer = setInterval(() => void fetchHelperStatus(), 4000);
    return () => clearInterval(timer);
  }, [publicDownloadOnly, fetchHelperStatus, requestPairToken]);

  const onsaleProducts = useMemo(
    () => products.filter((p) => p.status !== 'sold' && p.analysisStatus === 'done'),
    [products]
  );

  // 마켓 전환 시 미등록 + 판매가 1,000원 이상 상품을 기본 선택해 원클릭 업로드를 돕습니다.
  useEffect(() => {
    if (publicDownloadOnly || onsaleProducts.length === 0) return;
    const key = `${selectedMarket}:ready`;
    if (autoSelectedKeyRef.current === key) return;
    autoSelectedKeyRef.current = key;
    const defaults = onsaleProducts
      .filter((p) => p.salePrice >= 1000 && !isActiveMarketplacePid(getMarketPid(p, selectedMarket)))
      .map((p) => p.id);
    setSelectedIds(new Set(defaults));
  }, [publicDownloadOnly, selectedMarket, onsaleProducts]);

  const filteredProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return onsaleProducts.filter((p) => {
      const registered = isActiveMarketplacePid(getMarketPid(p, selectedMarket));
      if (regFilter === 'unregistered' && registered) return false;
      if (regFilter === 'registered' && !registered) return false;
      if (!q) return true;
      return (
        String(p.seqNum).includes(q) || `#${p.seqNum}`.includes(q) ||
        (p.productCode || '').toLowerCase().includes(q) ||
        p.productName.toLowerCase().includes(q) || p.brand.toLowerCase().includes(q)
      );
    });
  }, [onsaleProducts, selectedMarket, regFilter, query]);

  // 필터·검색으로 화면에서 숨겨진 상품이 체크된 채 업로드·삭제되지 않도록 선택 목록에서 자동 해제합니다.
  useEffect(() => {
    const visibleIds = new Set(filteredProducts.map((p) => p.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set<number>();
      prev.forEach((id) => {
        if (visibleIds.has(id)) next.add(id);
      });
      return prev.size !== next.size ? next : prev;
    });
  }, [filteredProducts]);

  const unregisteredCount = useMemo(
    () => onsaleProducts.filter((p) => !isActiveMarketplacePid(getMarketPid(p, selectedMarket))).length,
    [onsaleProducts, selectedMarket]
  );
  const registeredCount = onsaleProducts.length - unregisteredCount;

  const handleCopyToken = async () => {
    const token = pairToken || (await requestPairToken(false));
    if (!token) return toast.error('연동 코드를 불러오지 못했습니다.');
    try {
      await navigator.clipboard.writeText(token);
      setCopiedToken(true);
      toast.success('연동 코드가 복사되었습니다.');
      setTimeout(() => setCopiedToken(false), 2000);
    } catch {
      toast.info('연동 코드를 직접 선택해 복사해 주세요.');
    }
  };

  const handleRegenerateToken = async () => {
    if (!window.confirm('연동 코드를 재발급하면 PC 헬퍼에 새 코드를 다시 입력해야 합니다. 계속하시겠습니까?')) return;
    await requestPairToken(true);
  };

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    const ids = filteredProducts.map((p) => p.id);
    setSelectedIds(ids.length > 0 && ids.every((id) => selectedIds.has(id)) ? new Set() : new Set(ids));
  };

  const handleDispatchJob = async (action: AutoUploadAction, skipHelperCheck = false) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return toast.info('작업할 상품을 먼저 선택해 주세요.');
    const marketName = MARKET_META.find((m) => m.key === selectedMarket)?.label || selectedMarket;
    if (
      !skipHelperCheck &&
      action === 'delete' &&
      !window.confirm(`선택한 ${ids.length}건 상품을 ${marketName}에서 삭제하시겠습니까?`)
    ) {
      return;
    }

    // 오프라인 상태이면 await 없이 클릭 0ms 시점에 즉시 프로토콜을 발사하고 연결 확인 모달을 엽니다.
    if (!skipHelperCheck && !(helperConnectedRef.current || statusData?.connected)) {
      launchPcHelperSync();
      setPendingJobAction({
        action,
        title: `${marketName} ${ACTION_LABELS[action]} (${ids.length}건)`,
      });
      return;
    }

    setSubmittingAction(action);
    try {
      const payload = { market: selectedMarket, action, productIds: ids, fruitsMode: selectedMarket === 'fruits' ? fruitsMode : undefined };
      const res = await apiFetch<{ job: PcHelperJob; skippedReasons?: string[] }>('/api/pc-helper/jobs', {
        method: 'POST', body: JSON.stringify(payload),
      });
      const skipped = res.skippedReasons?.length ? ` (제외 ${res.skippedReasons.length}건)` : '';
      toast.success(
        `${marketName} ${ACTION_LABELS[action]} 작업 등록 완료${skipped}`,
        helperConnectedRef.current ? '매장 PC 헬퍼에서 순차 실행됩니다.' : 'PC 헬퍼를 켜면 즉시 시작됩니다.'
      );
      await fetchHelperStatus();
      onRefresh();
    } catch (err: any) {
      toast.error(`${ACTION_LABELS[action]} 요청 실패`, err?.message);
    } finally {
      setSubmittingAction(null);
    }
  };

  const activeJobs = statusData?.activeJobs || [];
  const runningJob = activeJobs.find((j) => j.status === 'queued' || j.status === 'running');
  const latestJob = runningJob || activeJobs[0] || null;

  const handleCancelJob = async (jobId?: number) => {
    setCancellingJob(true);
    try {
      await apiFetch('/api/pc-helper/jobs/cancel', { method: 'POST', body: JSON.stringify({ jobId }) });
      toast.info('작업 중단 요청을 전송했습니다.');
      await fetchHelperStatus();
    } catch (err: any) {
      toast.error('작업 중단 실패', err?.message);
    } finally {
      setCancellingJob(false);
    }
  };

  const getSessionPill = (market: AutoUploadMarket) => {
    if (!statusData?.connected) return { text: '헬퍼 대기', cls: 'bg-slate-100 text-slate-600' };
    const raw = statusData.sessions?.[market] || 'unknown';
    if (raw === 'logged_in' || raw === 'ready') return { text: '세션 준비됨', cls: 'bg-emerald-50 border border-emerald-200 text-emerald-700' };
    if (raw === 'logged_out' || raw === 'ldplayer_off') return { text: '로그인 확인 필요', cls: 'bg-amber-50 border border-amber-200 text-amber-800' };
    return { text: '헬퍼 대기', cls: 'bg-slate-100 text-slate-600' };
  };

  const downloadHref = statusData?.downloadUrl || '/api/pc-helper/download';
  const installerVersion = statusData?.installerVersion || '1.0.4';
  const mobileAppUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/m` : 'https://www.gujefit.com/m';

  const handlePwaInstall = async () => {
    const res = await promptInstall();
    if (res === 'accepted') {
      toast.success('구제핏 모바일 앱이 설치되었습니다.');
    } else if (res === 'guide_required') {
      setInstallGuideOpen(true);
    }
  };

  return (
    <div className="space-y-6">
      {publicDownloadOnly ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-slate-900 text-white flex items-center justify-center font-black text-sm shrink-0">
              G
            </div>
            <span className="font-extrabold text-base text-slate-900 tracking-tight truncate">
              구제핏 PC 헬퍼 다운로드 센터
            </span>
          </div>
          <Link
            to="/"
            className="min-h-10 px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs whitespace-nowrap shrink-0 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            <span>스튜디오로 돌아가기</span>
          </Link>
        </div>
      ) : (
        <div>
          <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900 tracking-tight">
            오토 업로더 · PC 헬퍼
          </h2>
          <p className="text-xs lg:text-sm text-slate-500 mt-0.5">
            내 매장 PC 세션을 통해 번개장터·중고나라·후르츠·차란 자동 등록과 상단업을 원격 제어합니다.
          </p>
        </div>
      )}

      {/* 1. 구제핏 PC 헬퍼 Windows 설치파일 다운로드 카드 */}
      <div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-2xs space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-2 max-w-2xl min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Monitor className="w-5 h-5 text-emerald-600 shrink-0" />
              <h3 className="text-base sm:text-lg font-extrabold text-slate-900 tracking-tight">
                구제핏 PC 헬퍼
              </h3>
              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold tabular-nums whitespace-nowrap shrink-0">
                v{installerVersion}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              오픈마켓 로그인 세션(번개장터·중고나라·후르츠·차란)을 해외 서버가 아닌{' '}
              <strong className="text-slate-900">내 매장 PC에만 안전하게 보관</strong>해 계정 잠금 없이 원클릭 자동 업로드·상단업·가격수정을 수행하는 전용 데스크톱 애드온입니다.
            </p>
            <p className="text-xs text-slate-500 leading-relaxed">
              기존 밴드어드민과 포트(
              <code className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[11px] tabular-nums">
                9322~9324
              </code>
              ) 및 프로필이 분리되어 동시에 실행해도 충돌하지 않습니다.
            </p>
          </div>
          <div className="flex flex-col items-stretch sm:items-end gap-1.5 shrink-0">
            <a
              href={downloadHref}
              className="min-h-11 px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold inline-flex items-center justify-center gap-2 shadow-2xs whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>Windows 설치파일 다운로드 (.exe)</span>
            </a>
            <span className="text-[11px] text-slate-500 font-medium text-center sm:text-right tabular-nums">
              v{installerVersion} · Windows 10/11 64-bit
            </span>
          </div>
        </div>

        <div className="pt-5 border-t border-slate-100 grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5 text-xs">
          {SETUP_STEPS.map((s, idx) => (
            <div key={s.title} className="flex items-start gap-3">
              <span className="w-6 h-6 rounded-full bg-slate-900 text-white text-[11px] font-extrabold tabular-nums flex items-center justify-center shrink-0 mt-0.5">
                {idx + 1}
              </span>
              <div className="text-slate-600 leading-relaxed min-w-0">
                <strong className="text-slate-900 font-bold block mb-0.5">{s.title}</strong>
                <span>{s.desc}</span>
              </div>
            </div>
          ))}
        </div>

        {publicDownloadOnly && (
          <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <span className="text-xs text-slate-500 leading-relaxed">
              설치를 마친 뒤 구제핏 스튜디오로 돌아가 업로드 버튼을 누르면 PC 헬퍼가 자동으로 실행됩니다.
            </span>
            <Link
              to="/"
              className="min-h-10 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
              <span>스튜디오로 돌아가기</span>
            </Link>
          </div>
        )}
      </div>

      {/* 1-2. 구제핏 모바일 웹앱 (Android · iOS) 다운로드 카드 */}
      {publicDownloadOnly && (
        <div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-2xs">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-5">
            <div className="space-y-2.5 max-w-2xl min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <Smartphone className="w-5 h-5 text-emerald-600 shrink-0" />
                <h3 className="text-base sm:text-lg font-extrabold text-slate-900 tracking-tight">
                  구제핏 모바일 웹앱 (Android · iOS)
                </h3>
              </div>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                별도 스토어 없이 바탕화면에 바로 설치해 촬영·사진 톡톡 저장·텍스트 복사를 365일 이용합니다.
              </p>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                {!isInstalled ? (
                  <button
                    type="button"
                    onClick={() => void handlePwaInstall()}
                    className="min-h-11 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold inline-flex items-center justify-center gap-2 shadow-2xs whitespace-nowrap shrink-0 transition cursor-pointer"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>모바일 웹앱 설치</span>
                  </button>
                ) : (
                  <span className="min-h-11 px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>설치 완료됨</span>
                  </span>
                )}
                <a
                  href="/m"
                  className="min-h-11 px-4 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-bold inline-flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap shrink-0 transition"
                >
                  <ExternalLink className="w-4 h-4 shrink-0" />
                  <span>모바일 화면 바로 열기 (/m)</span>
                </a>
              </div>
            </div>
            <div className="flex flex-col items-center gap-1.5 shrink-0">
              <div className="p-2.5 rounded-2xl bg-white border border-slate-200 shadow-2xs">
                <QRCodeSVG value={mobileAppUrl} size={112} level="M" includeMargin />
              </div>
              <span className="text-[11px] text-slate-500 font-medium whitespace-nowrap">
                스마트폰 카메라로 스캔
              </span>
            </div>
          </div>
        </div>
      )}

      {!publicDownloadOnly && (
        <>
          {/* 2. 헬퍼 연결 상태 · 연동 코드 · 4대 마켓 세션 보드 */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-2xs space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h3 className="text-base font-extrabold text-slate-900">헬퍼 연결 상태 · 연동 코드</h3>
                {statusData?.connected ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold whitespace-nowrap shrink-0">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>연결됨 ({statusData.pcName || '내 매장 PC'})</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold whitespace-nowrap shrink-0">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>오프라인 · PC 헬퍼 실행 필요</span>
                  </span>
                )}
              </div>
              <div className="space-y-2">
                <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span>내 매장 전용 PC 헬퍼 연동 코드</span>
                </label>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={pairToken || '연동 코드 준비 중...'}
                    className="w-full sm:flex-1 min-w-0 min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-slate-50 font-mono text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                  />
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={tokenBusy}
                      onClick={() => void handleCopyToken()}
                      className="flex-1 sm:flex-none min-h-10 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
                    >
                      {copiedToken ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{copiedToken ? '복사됨' : '복사'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={tokenBusy}
                      onClick={() => void handleRegenerateToken()}
                      className="flex-1 sm:flex-none min-h-10 px-3.5 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                      <span>재발급</span>
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-slate-500 tabular-nums">
                  {statusData?.connected && statusData.helperVersion
                    ? `실행 버전 v${statusData.helperVersion} · 4초 주기로 연결 상태를 자동 동기화합니다.`
                    : '발급된 코드는 PC 헬퍼 프로그램에 최초 1회만 붙여넣으면 자동 유지됩니다.'}
                </p>
              </div>
            </div>

            <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-2xs space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-extrabold text-slate-900">4대 오픈마켓 세션 상태</h3>
                <button
                  type="button"
                  onClick={() => void fetchHelperStatus()}
                  className="min-h-9 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                  <span>새로고침</span>
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {MARKET_META.map((m) => {
                  const pill = getSessionPill(m.key);
                  return (
                    <div
                      key={m.key}
                      className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-slate-900">
                          {m.key === 'charan' ? '차란 (LDPlayer)' : m.label}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">{m.sub}</div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold whitespace-nowrap shrink-0 ${pill.cls}`}
                      >
                        {pill.text}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 3. 4대 오픈마켓 원격 오토 업로더 콘솔 */}
          <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-2xs space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 overflow-x-auto max-w-full">
                  {MARKET_META.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => setSelectedMarket(m.key)}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-extrabold whitespace-nowrap shrink-0 transition cursor-pointer ${
                        selectedMarket === m.key
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                {selectedMarket === 'fruits' && (
                  <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
                    {(
                      [
                        { key: 'web', label: '사업자 크롬 웹' },
                        { key: 'ldplayer', label: '일반 LDPlayer 앱' },
                      ] as const
                    ).map((mode) => (
                      <button
                        key={mode.key}
                        type="button"
                        onClick={() => setFruitsMode(mode.key)}
                        className={`px-3 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
                          fruitsMode === mode.key
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {(
                  [
                    { key: 'all', label: `전체 (${onsaleProducts.length})` },
                    { key: 'unregistered', label: `미등록 (${unregisteredCount})` },
                    { key: 'registered', label: `등록됨 (${registeredCount})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setRegFilter(f.key)}
                    className={`min-h-9 px-2.5 py-1.5 rounded-lg text-xs font-bold tabular-nums whitespace-nowrap shrink-0 transition cursor-pointer ${
                      regFilter === f.key
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
                <div className="relative w-full sm:w-52">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="코드·품번·상품명 검색"
                    className="w-full min-h-9 pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                  />
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-slate-600">
                선택 상품 <strong className="text-slate-900 tabular-nums">{selectedIds.size}건</strong> · 판매가 1,000원 이상 분석완료 상품만 전송됩니다.
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {(
                  [
                    {
                      action: 'upload',
                      label: '선택 상품 오토 업로드',
                      cls: 'px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white',
                      icon: <Play className="w-3.5 h-3.5 text-emerald-400 shrink-0" />,
                    },
                    {
                      action: 'bump',
                      label: '선택 상단업(끌어올리기)',
                      cls: 'px-3 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700',
                      icon: <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" />,
                    },
                    {
                      action: 'update_price',
                      label: '선택 판매가 동기화',
                      cls: 'px-3 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700',
                      icon: <RefreshCw className="w-3.5 h-3.5 shrink-0" />,
                    },
                    {
                      action: 'delete',
                      label: '선택 마켓 삭제',
                      cls: 'px-3 py-2 bg-white border border-rose-200 hover:bg-rose-50 text-rose-600',
                      icon: <Trash2 className="w-3.5 h-3.5 shrink-0" />,
                    },
                  ] as const
                ).map((btn) => (
                  <button
                    key={btn.action}
                    type="button"
                    disabled={submittingAction !== null}
                    onClick={() => void handleDispatchJob(btn.action)}
                    className={`min-h-9 rounded-xl disabled:opacity-60 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer ${btn.cls}`}
                  >
                    {btn.icon}
                    <span>{btn.label}</span>
                  </button>
                ))}
                {runningJob && (
                  <button
                    type="button"
                    disabled={cancellingJob}
                    onClick={() => void handleCancelJob(runningJob.id)}
                    className="min-h-9 px-3 py-2 rounded-xl bg-rose-50 border border-rose-300 hover:bg-rose-100 text-rose-700 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
                  >
                    <Square className="w-3.5 h-3.5 shrink-0" />
                    <span>작업 중단</span>
                  </button>
                )}
              </div>
            </div>

            <div className="border border-slate-200 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto max-h-[440px]">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-extrabold text-slate-500 uppercase">
                      <th className="p-3 w-10">
                        <input
                          type="checkbox"
                          checked={
                            filteredProducts.length > 0 &&
                            filteredProducts.every((p) => selectedIds.has(p.id))
                          }
                          onChange={toggleSelectAllVisible}
                          className="w-4 h-4 accent-emerald-600 cursor-pointer"
                        />
                      </th>
                      <th className="p-3 w-16 whitespace-nowrap">코드</th>
                      <th className="p-3 w-28 whitespace-nowrap">관리품번</th>
                      <th className="p-3 w-14 whitespace-nowrap">사진</th>
                      <th className="p-3 min-w-[240px] whitespace-nowrap">전송 상품명 미리보기</th>
                      <th className="p-3 w-28 whitespace-nowrap">판매가</th>
                      <th className="p-3 min-w-[190px] whitespace-nowrap">4대 마켓 등록 현황</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {filteredProducts.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-8 text-center text-slate-500">
                          조건에 해당하는 분석완료 판매중 상품이 없습니다.
                        </td>
                      </tr>
                    ) : (
                      filteredProducts.map((p) => {
                        const checked = selectedIds.has(p.id);
                        const preview = previewMarketTitle(p, selectedMarket, fruitsMode);
                        return (
                          <tr
                            key={p.id}
                            className={`hover:bg-slate-50/70 transition ${checked ? 'bg-emerald-50/30' : ''}`}
                          >
                            <td className="p-3">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleSelect(p.id)}
                                className="w-4 h-4 accent-emerald-600 cursor-pointer"
                              />
                            </td>
                            <td className="p-3 font-mono font-extrabold text-slate-900 tabular-nums whitespace-nowrap">
                              #{p.seqNum}
                            </td>
                            <td className="p-3 font-mono text-slate-700 whitespace-nowrap">
                              {p.productCode || '-'}
                            </td>
                            <td className="p-3">
                              <div className="w-10 h-12 rounded-lg overflow-hidden bg-slate-100 border border-slate-200 shrink-0">
                                {p.thumbnailUrl && (
                                  <img
                                    src={p.thumbnailUrl}
                                    alt={p.productName}
                                    className="w-full h-full object-cover"
                                  />
                                )}
                              </div>
                            </td>
                            <td className="p-3">
                              <div className="font-bold text-slate-900 line-clamp-1">{preview.title}</div>
                              <div className="mt-0.5 text-[10px]">
                                {preview.codeTag ? (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono font-bold whitespace-nowrap">
                                    ({preview.codeTag}) 표기됨
                                  </span>
                                ) : (
                                  <span className="text-slate-400">관리품번 미표기</span>
                                )}
                              </div>
                            </td>
                            <td className="p-3 whitespace-nowrap font-extrabold text-slate-900 tabular-nums">
                              {p.salePrice >= 1000 ? (
                                `${p.salePrice.toLocaleString()}원`
                              ) : (
                                <span className="text-amber-700 font-bold">가격 미달</span>
                              )}
                            </td>
                            <td className="p-3">
                              <div className="flex items-center gap-1 flex-wrap">
                                {MARKET_META.map((m) => {
                                  const pid = getMarketPid(p, m.key);
                                  if (!isActiveMarketplacePid(pid))
                                    return (
                                      <span
                                        key={m.key}
                                        className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-400 text-[10px] font-semibold whitespace-nowrap shrink-0"
                                      >
                                        {m.shortLabel}
                                      </span>
                                    );
                                  const extUrl = getMarketProductUrl(m.key, pid);
                                  return extUrl ? (
                                    <a
                                      key={m.key}
                                      href={extUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      title={`${m.label} 등록 상품 열기 (${pid})`}
                                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 text-[10px] font-bold whitespace-nowrap shrink-0 transition"
                                    >
                                      <span>{m.shortLabel}</span>
                                      <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                                    </a>
                                  ) : (
                                    <span
                                      key={m.key}
                                      title={`${m.label} 등록 완료 (${pid})`}
                                      className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-bold whitespace-nowrap shrink-0"
                                    >
                                      {m.shortLabel}
                                    </span>
                                  );
                                })}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* 4. 실시간 작업 진행률 및 터미널 로그 서랍 */}
          {latestJob && (
            <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-2xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <Terminal className="w-4 h-4 text-slate-700 shrink-0" />
                  <h4 className="text-sm font-extrabold text-slate-900">
                    실시간 작업 현황 —{' '}
                    {MARKET_META.find((m) => m.key === latestJob.market)?.label || latestJob.market}{' '}
                    {ACTION_LABELS[latestJob.action]}
                  </h4>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[11px] font-bold whitespace-nowrap shrink-0 ${JOB_STATUS_LABEL[latestJob.status].cls}`}
                  >
                    {JOB_STATUS_LABEL[latestJob.status].text}
                  </span>
                </div>
                <div className="flex items-center gap-3 text-xs flex-wrap tabular-nums">
                  <span className="text-emerald-700 font-bold whitespace-nowrap">
                    성공 {latestJob.items.filter((i) => i.status === 'success').length}
                  </span>
                  <span className="text-amber-700 font-bold whitespace-nowrap">
                    진행중{' '}
                    {latestJob.items.filter((i) => i.status === 'running' || i.status === 'pending').length}
                  </span>
                  <span className="text-rose-600 font-bold whitespace-nowrap">
                    실패 {latestJob.items.filter((i) => i.status === 'failed').length}
                  </span>
                  <span className="text-slate-500 font-bold whitespace-nowrap">
                    건너뜀 {latestJob.items.filter((i) => i.status === 'skipped').length}
                  </span>
                  <button
                    type="button"
                    onClick={() => setLogsExpanded((prev) => !prev)}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                  >
                    <span>로그 ({latestJob.logs.length})</span>
                    {logsExpanded ? (
                      <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                    )}
                  </button>
                </div>
              </div>
              <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-2xl text-xs">
                {latestJob.items.map((it) => {
                  const meta = ITEM_STATUS_META[it.status] || ITEM_STATUS_META.pending;
                  return (
                    <div
                      key={it.productId}
                      className="px-3.5 py-2 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <span className="font-mono font-bold text-slate-700 tabular-nums shrink-0">
                          #{it.seqNum}
                        </span>
                        <span className="text-slate-900 font-semibold truncate">{it.productName}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {it.error && (
                          <span className="text-[11px] text-rose-600 max-w-xs truncate">
                            {it.error}
                          </span>
                        )}
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-bold whitespace-nowrap shrink-0 ${meta.cls}`}
                        >
                          {meta.text}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
              {logsExpanded && (
                <div className="p-3.5 rounded-2xl bg-slate-900 text-slate-200 font-mono text-[11px] leading-relaxed max-h-52 overflow-y-auto space-y-1">
                  {latestJob.logs.length === 0 ? (
                    <div className="text-slate-400">아직 수신된 실행 로그가 없습니다.</div>
                  ) : (
                    latestJob.logs.map((line, idx) => <div key={idx}>{line}</div>)
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}

      <PcHelperLaunchModal
        isOpen={Boolean(pendingJobAction)}
        actionTitle={pendingJobAction?.title || ''}
        alreadyLaunched
        onClose={() => setPendingJobAction(null)}
        onConnected={() => {
          const next = pendingJobAction;
          setPendingJobAction(null);
          if (!next) return;
          void (async () => {
            await fetchHelperStatus();
            await handleDispatchJob(next.action, true);
          })();
        }}
        onProceedQueued={() => {
          const next = pendingJobAction;
          setPendingJobAction(null);
          if (!next) return;
          void handleDispatchJob(next.action, true);
        }}
      />

      <PwaInstallGuideModal
        isOpen={installGuideOpen}
        isIos={isIos}
        isInAppBrowser={isInAppBrowser}
        onClose={() => setInstallGuideOpen(false)}
      />
    </div>
  );
}
