import React, { createContext, useContext, useState, useCallback } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

type ToastType = 'success' | 'error' | 'info';

interface ToastMessage {
  id: number;
  type: ToastType;
  title: string;
  desc?: string;
}

interface ToastContextValue {
  toast: {
    success: (title: string, desc?: string) => void;
    error: (title: string, desc?: string) => void;
    info: (title: string, desc?: string) => void;
  };
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastMessage[]>([]);

  const push = useCallback((type: ToastType, title: string, desc?: string) => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev.slice(-3), { id, type, title, desc }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const toast = {
    success: (title: string, desc?: string) => push('success', title, desc),
    error: (title: string, desc?: string) => push('error', title, desc),
    info: (title: string, desc?: string) => push('info', title, desc),
  };

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        role="region"
        aria-label="알림"
        className="fixed top-4 right-4 z-[100] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            className="pointer-events-auto flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-lg transition-all"
          >
            {item.type === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />}
            {item.type === 'error' && <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />}
            {item.type === 'info' && <Info className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />}
            <div className="min-w-0 flex-1">
              <div className="text-xs sm:text-sm font-bold text-slate-900 leading-snug">{item.title}</div>
              {item.desc && <div className="text-xs text-slate-500 mt-0.5 leading-relaxed">{item.desc}</div>}
            </div>
            <button
              type="button"
              aria-label="알림 닫기"
              onClick={() => setItems((prev) => prev.filter((t) => t.id !== item.id))}
              className="p-1 -mr-1 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 shrink-0 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('ToastProvider 내부에서 호출해야 합니다.');
  return ctx.toast;
}
