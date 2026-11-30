import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Smartphone, Copy, Check, ExternalLink, X } from 'lucide-react';
import { apiFetch } from '../lib/api';

interface QrPairingModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function QrPairingModal({ isOpen, onClose }: QrPairingModalProps) {
  const [mobileUrl, setMobileUrl] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setCopied(false);
    const origin = window.location.origin;
    setMobileUrl(`${origin}/m`);

    apiFetch<{ mobileUrl: string }>('/api/auth/qr-token', {
      method: 'POST',
      body: JSON.stringify({ clientOrigin: origin }),
    })
      .then((res) => {
        if (res.mobileUrl) setMobileUrl(res.mobileUrl);
      })
      .catch(() => {});
  }, [isOpen]);

  if (!isOpen) return null;

  const handleCopy = () => {
    navigator.clipboard.writeText(mobileUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={function (e) {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 text-center relative"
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

        <div className="w-11 h-11 rounded-2xl bg-emerald-600 text-white flex items-center justify-center mx-auto mb-3 shadow-2xs">
          <Smartphone className="w-5 h-5" />
        </div>
        <h3 className="text-lg font-extrabold text-slate-900">스마트폰 전용 웹앱 연결</h3>
        <p className="text-xs text-slate-500 mt-1 leading-relaxed">
          카메라로 QR을 스캔하면 로그인 없이 모바일 촬영·복사 웹앱이 열립니다.
        </p>

        <div className="my-5 p-4 rounded-2xl bg-white border border-slate-200 shadow-2xs inline-flex items-center justify-center">
          {mobileUrl && <QRCodeSVG value={mobileUrl} size={196} level="M" includeMargin />}
        </div>

        <div className="text-left bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs text-slate-600 space-y-1 mb-4">
          <div className="font-bold text-slate-800 flex items-center gap-1.5">
            <Smartphone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>스마트폰 웹앱 주요 기능</span>
          </div>
          <div>• 의류 연속 촬영 시 클라우드 자동 저장 및 AI 상품 설명 생성</div>
          <div>• 사진 톡톡 개별·일괄 폰 저장 및 마켓별 제목·본문 원클릭 복사</div>
          <div>• 대표순 정렬 일괄 저장 및 AI 모델 착샷 생성</div>
          <div>• QR 접속 후 상단 [앱 설치] 버튼으로 바탕화면에 다운로드하면 PC 웹을 꺼도 365일 유지됩니다</div>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="flex-1 h-10 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            {copied ? <Check className="w-4 h-4 text-emerald-600 shrink-0" /> : <Copy className="w-4 h-4 shrink-0" />}
            <span>{copied ? '링크 복사됨' : '접속 링크 복사'}</span>
          </button>
          <a
            href="/m"
            target="_blank"
            rel="noreferrer"
            className="flex-1 h-10 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition"
          >
            <ExternalLink className="w-4 h-4 shrink-0" />
            <span>모바일 화면 열기</span>
          </a>
        </div>
      </div>
    </div>
  );
}
