import { useNavigate } from 'react-router-dom';
import { Camera, Monitor } from 'lucide-react';

interface MobileModeSwitchProps {
  /** 현재 활성 모드: 'shoot'(/m 촬영모드) 또는 'studio'(/ PC 스튜디오) */
  activeMode: 'shoot' | 'studio';
  /** 다크(촬영모드 헤더) / 라이트(PC 스튜디오 헤더) 테마 */
  tone?: 'dark' | 'light';
}

/**
 * 모바일 환경에서 [촬영모드(/m) ↔ 스튜디오(/)]를 페이지 새로고침 없이
 * 0ms SPA로 즉시 전환하는 2단 세그먼트 스위치
 */
export function MobileModeSwitch({ activeMode, tone = 'light' }: MobileModeSwitchProps) {
  const navigate = useNavigate();

  const isDark = tone === 'dark';
  const containerCls = isDark
    ? 'inline-flex items-center p-0.5 rounded-xl bg-slate-900 border border-slate-800 shrink-0'
    : 'inline-flex items-center p-0.5 rounded-xl bg-slate-100 border border-slate-200 shrink-0';

  const getBtnCls = (active: boolean) => {
    if (isDark) {
      return active
        ? 'min-h-9 px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-[11px] font-extrabold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer'
        : 'min-h-9 px-2.5 py-1.5 rounded-lg text-slate-400 hover:text-slate-100 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer';
    }
    return active
      ? 'min-h-9 px-2.5 py-1.5 rounded-lg bg-white text-slate-900 shadow-2xs text-[11px] font-extrabold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer'
      : 'min-h-9 px-2.5 py-1.5 rounded-lg text-slate-500 hover:text-slate-900 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer';
  };

  return (
    <div role="tablist" aria-label="화면 모드 전환" className={containerCls}>
      <button
        type="button"
        role="tab"
        aria-selected={activeMode === 'shoot'}
        onClick={() => {
          if (activeMode !== 'shoot') navigate('/m');
        }}
        className={getBtnCls(activeMode === 'shoot')}
      >
        <Camera className="w-3.5 h-3.5 shrink-0" />
        <span>촬영모드</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeMode === 'studio'}
        onClick={() => {
          if (activeMode !== 'studio') navigate('/');
        }}
        className={getBtnCls(activeMode === 'studio')}
      >
        <Monitor className="w-3.5 h-3.5 shrink-0" />
        <span>스튜디오</span>
      </button>
    </div>
  );
}
