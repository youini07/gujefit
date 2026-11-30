import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  Monitor,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  attemptAutoLaunchPcHelper,
  fetchFreshPcHelperStatus,
} from '../lib/pcHelperLauncher';

export interface PcHelperLaunchModalProps {
  isOpen: boolean;
  actionTitle: string;
  onClose: () => void;
  onConnected: () => void;
  onProceedQueued?: () => void;
}

type LaunchPhase = 'launching' | 'connected' | 'not_installed';

const MAX_WAIT_SECONDS = 7;
const POLL_INTERVAL_MS = 1200;
const MAX_POLL_CHECKS = 6;
const REDIRECT_COUNTDOWN_SECONDS = 3;

/**
 * 4대 마켓(번개장터·중고나라·후르츠·차란) 작업 시 PC 헬퍼 오프라인 상태에서
 * `gujefit-helper://` 프로토콜로 자동 실행을 시도하고, 7초 내 미연결 시 설치 페이지(/download)로 안내하는 모달
 */
export function PcHelperLaunchModal({
  isOpen,
  actionTitle,
  onClose,
  onConnected,
  onProceedQueued,
}: PcHelperLaunchModalProps) {
  const navigate = useNavigate();
  const [phase, setPhase] = useState<LaunchPhase>('launching');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [redirectCountdown, setRedirectCountdown] = useState(REDIRECT_COUNTDOWN_SECONDS);
  const [attemptKey, setAttemptKey] = useState(0);

  // 콜백 참조를 최신으로 유지해 부모 리렌더링으로 폴링·타이머가 초기화되지 않도록 격리합니다.
  const onCloseRef = useRef(onClose);
  const onConnectedRef = useRef(onConnected);
  const redirectTimerRef = useRef<number | null>(null);
  onCloseRef.current = onClose;
  onConnectedRef.current = onConnected;

  const clearRedirectTimer = () => {
    if (redirectTimerRef.current !== null) {
      window.clearInterval(redirectTimerRef.current);
      redirectTimerRef.current = null;
    }
  };

  // 모달이 열리거나 재시도할 때 자동 실행 신호 발사 및 7초(1200ms x 6회) 연결 폴링을 수행합니다.
  useEffect(() => {
    if (!isOpen) return;

    let cancelled = false;
    let pollChecks = 0;
    let connectedTimer: number | null = null;
    let pollInFlight = false;

    setPhase('launching');
    setElapsedSec(0);
    setRedirectCountdown(REDIRECT_COUNTDOWN_SECONDS);

    void attemptAutoLaunchPcHelper();

    const secTimer = window.setInterval(() => {
      if (cancelled) return;
      setElapsedSec((prev) => Math.min(MAX_WAIT_SECONDS, prev + 1));
    }, 1000);

    const stopPolling = () => {
      window.clearInterval(secTimer);
      window.clearInterval(pollTimer);
    };

    const pollTimer = window.setInterval(() => {
      if (cancelled || pollInFlight) return;
      pollInFlight = true;
      pollChecks += 1;

      void fetchFreshPcHelperStatus()
        .then((res) => {
          if (cancelled) return;
          if (res?.connected) {
            stopPolling();
            setPhase('connected');
            connectedTimer = window.setTimeout(() => {
              if (!cancelled) onConnectedRef.current();
            }, 300);
            return;
          }
          if (pollChecks >= MAX_POLL_CHECKS) {
            stopPolling();
            setElapsedSec(MAX_WAIT_SECONDS);
            setRedirectCountdown(REDIRECT_COUNTDOWN_SECONDS);
            setPhase('not_installed');
          }
        })
        .finally(() => {
          pollInFlight = false;
        });
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      stopPolling();
      if (connectedTimer !== null) window.clearTimeout(connectedTimer);
    };
  }, [isOpen, attemptKey]);

  // 미설치 판정 후 3초 카운트다운을 거쳐 /download 설치 페이지로 자동 이동합니다.
  useEffect(() => {
    if (!isOpen || phase !== 'not_installed') {
      clearRedirectTimer();
      return;
    }

    let remaining = REDIRECT_COUNTDOWN_SECONDS;
    setRedirectCountdown(remaining);

    redirectTimerRef.current = window.setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearRedirectTimer();
        setRedirectCountdown(0);
        onCloseRef.current();
        navigate('/download');
        return;
      }
      setRedirectCountdown(remaining);
    }, 1000);

    return () => clearRedirectTimer();
  }, [isOpen, phase, navigate]);

  // ESC 키로 언제든 모달을 닫아 자동 이동 카운트다운을 중단할 수 있게 합니다.
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearRedirectTimer();
        onCloseRef.current();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  if (!isOpen) return null;

  const handleClose = () => {
    clearRedirectTimer();
    onClose();
  };

  const handleRetryLaunch = () => {
    clearRedirectTimer();
    setPhase('launching');
    setAttemptKey((k) => k + 1);
  };

  const handleGoDownload = () => {
    clearRedirectTimer();
    onClose();
    navigate('/download');
  };

  const handleProceedQueued = () => {
    clearRedirectTimer();
    if (!onProceedQueued) return;
    onProceedQueued();
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        className="bg-white w-full max-w-md rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 헤더 */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Monitor className="w-4 h-4 text-slate-700 shrink-0" />
            <h3 className="text-sm font-extrabold text-slate-900 truncate">
              PC 헬퍼 연결 확인
            </h3>
          </div>
          <button
            type="button"
            aria-label="닫기"
            onClick={handleClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 본문 */}
        <div className="px-5 py-5 space-y-4">
          {phase === 'launching' && (
            <>
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
                  <Loader2 className="w-5 h-5 text-emerald-600 animate-spin" />
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="text-sm font-extrabold text-slate-900">
                    PC 헬퍼를 자동으로 실행하고 있습니다
                  </div>
                  {actionTitle && (
                    <div className="text-xs font-semibold text-slate-700 truncate">
                      대상 작업: {actionTitle}
                    </div>
                  )}
                  <div className="text-xs text-slate-500 tabular-nums">
                    연결 확인 중... ({elapsedSec}/{MAX_WAIT_SECONDS}초)
                  </div>
                </div>
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-600 leading-relaxed">
                브라우저 상단에 &apos;Gujefit PC Helper 열기&apos; 확인창이 뜨면 [열기]를 눌러
                주세요. (&apos;항상 허용&apos; 체크 시 다음부터 바로 실행됩니다)
              </div>
            </>
          )}

          {phase === 'connected' && (
            <div className="flex items-start gap-3.5 py-2">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-5 h-5 text-emerald-600" />
              </div>
              <div className="min-w-0 space-y-1">
                <div className="text-sm font-extrabold text-slate-900">
                  PC 헬퍼가 연결되었습니다
                </div>
                <div className="text-xs text-slate-600">
                  {actionTitle ? `${actionTitle} 작업을 바로 시작합니다.` : '선택한 작업을 바로 시작합니다.'}
                </div>
              </div>
            </div>
          )}

          {phase === 'not_installed' && (
            <>
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-amber-900 space-y-2">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span className="text-sm font-extrabold">PC 헬퍼 설치가 필요합니다</span>
                </div>
                <p className="text-xs leading-relaxed text-amber-900/90">
                  구제핏 PC 헬퍼가 설치되어 있지 않거나 실행되지 않았습니다.
                  번개장터·중고나라·후르츠·차란 자동 업로드를 사용하려면 PC 헬퍼(v1.0.2) 설치가
                  필요합니다.
                </p>
                <div className="pt-1 border-t border-amber-200/80 text-xs font-bold text-amber-800 tabular-nums">
                  {redirectCountdown}초 후 PC 헬퍼 설치 페이지(/download)로 자동 이동합니다.
                </div>
              </div>

              <button
                type="button"
                onClick={handleGoDownload}
                className="w-full min-h-10 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap transition cursor-pointer"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>지금 설치 페이지로 이동</span>
              </button>
            </>
          )}
        </div>

        {/* 푸터 */}
        {phase === 'launching' && (
          <div className="px-5 py-3.5 border-t border-slate-100 bg-white flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleRetryLaunch}
              className="min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>다시 실행 신호 보내기</span>
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              취소
            </button>
          </div>
        )}

        {phase === 'not_installed' && (
          <div className="px-5 py-3.5 border-t border-slate-100 bg-white flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleRetryLaunch}
              className="min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>다시 실행 시도</span>
            </button>
            {onProceedQueued && (
              <button
                type="button"
                onClick={handleProceedQueued}
                className="min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                대기열에만 등록
              </button>
            )}
            <button
              type="button"
              onClick={handleClose}
              className="min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              취소
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
