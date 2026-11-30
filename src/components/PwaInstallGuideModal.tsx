import { useEffect, useState } from 'react';
import { Check, Copy, Share, Smartphone, X } from 'lucide-react';

interface PwaInstallGuideModalProps {
  isOpen: boolean;
  isIos: boolean;
  isInAppBrowser: boolean;
  onClose: () => void;
}

const MOBILE_APP_URL = 'https://www.gujefit.com/m';

/**
 * [src/components/PwaInstallGuideModal.tsx]
 * 네이티브 설치 프롬프트(beforeinstallprompt)를 사용할 수 없는 환경(인앱 브라우저·iOS Safari 등)에서
 * 기기별 홈 화면 추가 절차를 간결하게 안내하는 Clean Studio 모달입니다.
 */
export function PwaInstallGuideModal({
  isOpen,
  isIos,
  isInAppBrowser,
  onClose,
}: PwaInstallGuideModalProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setCopied(false);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(MOBILE_APP_URL);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // 클립보드 API가 차단된 인앱 브라우저용 폴백
      const input = document.createElement('input');
      input.value = MOBILE_APP_URL;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const title = isInAppBrowser
    ? '외부 브라우저에서 앱 설치'
    : isIos
      ? '아이폰(Safari) 홈 화면에 추가'
      : '구제핏 모바일 앱 설치 안내';

  const subtitle = isInAppBrowser
    ? '인앱 브라우저에서는 설치 버튼이 제한됩니다. 크롬·사파리로 열어 설치하세요.'
    : isIos
      ? 'Safari 공유 메뉴에서 홈 화면에 추가하면 바탕화면 앱처럼 실행됩니다.'
      : '브라우저 메뉴에서 바탕화면 바로가기 앱을 바로 설치할 수 있습니다.';

  const steps = isInAppBrowser
    ? [
        <>
          화면 우측 상단 또는 하단의 <strong className="text-slate-900">더보기(⋮ / ···)</strong> 메뉴를 누르세요.
        </>,
        <>
          <strong className="text-slate-900">다른 브라우저로 열기 (크롬 또는 사파리)</strong>를 선택하세요.
        </>,
        <>
          열린 브라우저에서 상단 <strong className="text-slate-900">[앱 설치]</strong> 버튼을 누르면 바탕화면에 설치됩니다.
        </>,
      ]
    : isIos
      ? [
          <>
            화면 하단 가운데{' '}
            <strong className="text-slate-900 inline-flex items-center gap-1 align-bottom">
              <span>공유 아이콘</span>
              <Share className="w-3.5 h-3.5 text-slate-700 inline shrink-0" />
            </strong>
            을 누르세요.
          </>,
          <>
            메뉴를 아래로 내려 <strong className="text-slate-900">홈 화면에 추가</strong>를 선택하세요.
          </>,
          <>
            우측 상단 <strong className="text-slate-900">추가</strong>를 누르면 바탕화면에 구제핏 앱 아이콘이 생성됩니다.
          </>,
        ]
      : [
          <>
            브라우저 우측 상단 <strong className="text-slate-900">메뉴(⋮)</strong> 또는 주소창 오른쪽{' '}
            <strong className="text-slate-900">설치 아이콘</strong>을 누르세요.
          </>,
          <>
            <strong className="text-slate-900">앱 설치</strong> 또는{' '}
            <strong className="text-slate-900">홈 화면에 추가</strong>를 선택하면 구제핏 앱이 바로 설치됩니다.
          </>,
        ];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pwa-install-guide-title"
        className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 relative text-left"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          aria-label="닫기"
          onClick={onClose}
          className="absolute top-4 right-4 p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-start gap-3 pr-8">
          <div className="w-10 h-10 rounded-2xl bg-slate-900 text-white flex items-center justify-center shrink-0">
            <Smartphone className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 id="pwa-install-guide-title" className="text-base font-extrabold text-slate-900 tracking-tight">
              {title}
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">{subtitle}</p>
          </div>
        </div>

        <ol className="mt-5 pt-4 border-t border-slate-100 space-y-3.5 text-xs text-slate-600 leading-relaxed">
          {steps.map((content, idx) => (
            <li key={idx} className="flex items-start gap-2.5">
              <span className="w-5 h-5 rounded-full bg-slate-900 text-white text-[11px] font-extrabold tabular-nums flex items-center justify-center shrink-0 mt-0.5">
                {idx + 1}
              </span>
              <span className="min-w-0">{content}</span>
            </li>
          ))}
        </ol>

        <div className="mt-6 pt-4 border-t border-slate-100 flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopyLink()}
            className="flex-1 min-h-10 px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            {copied ? (
              <Check className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <Copy className="w-4 h-4 shrink-0" />
            )}
            <span>{copied ? '링크 복사됨' : '링크 복사'}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex-1 min-h-10 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center justify-center whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            확인
          </button>
        </div>
      </div>
    </div>
  );
}
