import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Check, CheckCircle2, Copy, Download, KeyRound, Monitor, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { AutoUploadMarket, PcHelperStatusResponse } from '../../shared/types';
import { useToast } from './ToastContext';

const SESSION_MARKETS: Array<{ key: AutoUploadMarket; label: string }> = [
  { key: 'bunjang', label: '번개장터' },
  { key: 'joongna', label: '중고나라' },
  { key: 'fruits', label: '후르츠' },
  { key: 'charan', label: '차란' },
];

/**
 * 상점 설정 화면에 수납된 컴팩트 PC 헬퍼 연결 · 설치파일 다운로드 카드
 * - 별도 사이드바 탭을 제거하고 설정에서 페어링·다운로드를 끝내며, 실제 업로드는 워크스페이스에서 즉시 실행합니다.
 */
export function PcHelperSettingsCard() {
  const toast = useToast();
  const [statusData, setStatusData] = useState<PcHelperStatusResponse | null>(null);
  const [pairToken, setPairToken] = useState('');
  const [copied, setCopied] = useState(false);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const fetchStatus = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const res = await apiFetch<PcHelperStatusResponse>('/api/pc-helper/status');
      setStatusData(res);
    } catch {
      // 일시적 네트워크 지연 시 기존 상태를 유지합니다.
    } finally {
      if (manual) setRefreshing(false);
    }
  }, []);

  const loadPairToken = useCallback(
    async (regenerate: boolean) => {
      setTokenBusy(true);
      try {
        const res = await apiFetch<{ pairToken: string }>('/api/pc-helper/pair-token', {
          method: 'POST',
          body: JSON.stringify({ regenerate }),
        });
        setPairToken(res.pairToken || '');
        if (regenerate) {
          toast.success('연동 코드가 재발급되었습니다.', '매장 PC 헬퍼에 새 코드를 붙여넣어 연결해 주세요.');
          void fetchStatus();
        }
        return res.pairToken || '';
      } catch (err: any) {
        if (regenerate) toast.error('연동 코드 재발급 실패', err?.message || '잠시 후 다시 시도해 주세요.');
        return '';
      } finally {
        setTokenBusy(false);
      }
    },
    [fetchStatus, toast]
  );

  // 설정 화면 활성 시 8초 주기로 PC 헬퍼 연결 및 마켓 세션 상태를 폴링합니다.
  useEffect(() => {
    void fetchStatus();
    void loadPairToken(false);
    const timer = setInterval(() => void fetchStatus(), 8000);
    return () => clearInterval(timer);
  }, [fetchStatus, loadPairToken]);

  const handleCopyToken = async () => {
    const token = pairToken || (await loadPairToken(false));
    if (!token) return toast.error('연동 코드를 불러오지 못했습니다.');
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      toast.success('연동 코드가 복사되었습니다.');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.info('연동 코드를 직접 선택해 복사해 주세요.');
    }
  };

  const handleRegenerate = async () => {
    if (!window.confirm('연동 코드를 재발급하면 기존 PC 헬퍼 연결이 해제됩니다. 계속하시겠습니까?')) return;
    await loadPairToken(true);
  };

  const connected = Boolean(statusData?.connected);
  const pcName = statusData?.pcName || '내 매장 PC';
  const installerVersion = statusData?.installerVersion || '1.0.1';

  const getSessionPill = (market: AutoUploadMarket) => {
    const raw = statusData?.sessions?.[market] || 'unknown';
    if (connected && (raw === 'logged_in' || raw === 'ready')) {
      return { text: '준비됨', cls: 'bg-emerald-50 border border-emerald-200 text-emerald-700' };
    }
    if (connected && (raw === 'logged_out' || raw === 'ldplayer_off')) {
      return { text: '확인 필요', cls: 'bg-amber-50 border border-amber-200 text-amber-800' };
    }
    return { text: '확인 필요', cls: 'bg-slate-100 border border-slate-200 text-slate-600' };
  };

  return (
    <section className="bg-white rounded-3xl border border-slate-200 p-6 shadow-2xs space-y-5">
      {/* 상단: 제목 · 연결 상태 · 설치파일 다운로드 */}
      <div className="pb-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Monitor className="w-4 h-4 text-slate-700 shrink-0" />
            <h3 className="text-base font-extrabold text-slate-900">
              PC 헬퍼 (오토 업로더) 연결 · 다운로드
            </h3>
            {connected ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold whitespace-nowrap shrink-0">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>연결됨 ({pcName})</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-xs font-bold whitespace-nowrap shrink-0">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                <span>오프라인</span>
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 leading-relaxed">
            번개장터·중고나라·후르츠·차란 로그인 세션을 내 PC에 안전 보관하고, 워크스페이스에서 바로 업로드·삭제합니다.
          </p>
        </div>

        <a
          href="/api/pc-helper/download"
          className="min-h-10 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>설치파일 다운로드 (.exe v{installerVersion})</span>
        </a>
      </div>

      {/* 중단: 내 매장 연동 코드 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-bold text-slate-700 inline-flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>내 매장 연동 코드</span>
          </label>
          {connected && statusData?.helperVersion && (
            <span className="text-[11px] text-slate-500 font-medium tabular-nums whitespace-nowrap shrink-0">
              실행 버전 v{statusData.helperVersion}
            </span>
          )}
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <input
            type="text"
            readOnly
            value={pairToken || '연동 코드 불러오는 중...'}
            className="w-full sm:flex-1 min-w-0 min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-slate-50 font-mono text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
          />
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={tokenBusy}
              onClick={() => void handleCopyToken()}
              className="flex-1 sm:flex-none min-h-10 px-3.5 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 text-slate-800 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              )}
              <span>{copied ? '복사됨' : '복사'}</span>
            </button>
            <button
              type="button"
              disabled={tokenBusy}
              onClick={() => void handleRegenerate()}
              className="flex-1 sm:flex-none min-h-10 px-3.5 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>재발급</span>
            </button>
          </div>
        </div>
      </div>

      {/* 하단: 4대 마켓 세션 상태 스트립 */}
      <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {SESSION_MARKETS.map((m) => {
            const pill = getSessionPill(m.key);
            return (
              <span
                key={m.key}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 ${pill.cls}`}
              >
                <span>{m.label}</span>
                <span className="opacity-80 font-semibold">{pill.text}</span>
              </span>
            );
          })}
        </div>

        <button
          type="button"
          disabled={refreshing}
          onClick={() => void fetchStatus(true)}
          className="min-h-9 px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-60 text-slate-600 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${refreshing ? 'animate-spin' : ''}`} />
          <span>상태 확인</span>
        </button>
      </div>
    </section>
  );
}
