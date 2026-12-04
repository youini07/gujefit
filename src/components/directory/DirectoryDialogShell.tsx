/**
 * [src/components/directory/DirectoryDialogShell.tsx]
 * 디렉토리 뷰 대화창 공용 틀 (배경 클릭 · ESC 닫기 · 모바일 하단 시트)
 *
 * 왜 공용 틀을 두었는가:
 * - 폴더 설정 · 이름 바꾸기 · 이동 · 삭제 대화창이 모두 같은 안전 규칙을 지켜야 합니다.
 *   1) 배경 클릭 닫기는 배경 자체를 눌렀을 때만(e.target === e.currentTarget)
 *   2) 입력창에서 드래그하다 배경에서 손을 떼도 닫히지 않도록 mousedown 위치까지 확인
 *   3) 서버 요청 중(busy)에는 닫기를 막아 결과를 놓치지 않게 함
 */

import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface DirectoryDialogShellProps {
  title: string;
  subtitle?: string;
  busy?: boolean;
  size?: 'sm' | 'md';
  onClose: () => void;
  footer: ReactNode;
  children: ReactNode;
}

export function DirectoryDialogShell({
  title,
  subtitle,
  busy = false,
  size = 'md',
  onClose,
  footer,
  children,
}: DirectoryDialogShellProps) {
  const pressedOnBackdropRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy]);

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-[80] bg-slate-900/40 flex items-end sm:items-center justify-center sm:p-4"
      onMouseDown={(e) => {
        pressedOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressedOnBackdropRef.current && !busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${size === 'sm' ? 'sm:max-w-sm' : 'sm:max-w-md'} max-h-[90vh] flex flex-col bg-white border border-slate-200 rounded-t-2xl sm:rounded-2xl shadow-2xl pb-[env(safe-area-inset-bottom)] sm:pb-0`}
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-slate-100">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-slate-900 truncate">{title}</h3>
            {subtitle && <p className="text-xs text-slate-500 mt-0.5 truncate">{subtitle}</p>}
          </div>
          <button
            type="button"
            aria-label="닫기"
            onClick={onClose}
            disabled={busy}
            className="w-10 h-10 -mr-2 -mt-1 rounded-lg inline-flex items-center justify-center text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 shrink-0 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-5 py-4 overflow-y-auto space-y-4">{children}</div>
        <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-end gap-2">
          {footer}
        </div>
      </div>
    </div>
  );
}
