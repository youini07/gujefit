import React from 'react';
import {
  Package,
  Share2,
  Truck,
  Settings,
  Shield,
  QrCode,
  Plus,
  LogOut,
  Sparkles,
  Smartphone,
  UserCheck,
} from 'lucide-react';
import { BRAND_NAME, type UserProfile } from '../../shared/types';

export type StudioMenuKey = 'products' | 'channels' | 'shipping' | 'settings' | 'admin';

interface WorkspaceLayoutProps {
  user: UserProfile;
  activeMenu: StudioMenuKey;
  analyzingCount: number;
  pendingShippingCount: number;
  onSelectMenu: (menu: StudioMenuKey) => void;
  onOpenUploadModal: () => void;
  onOpenQrModal: () => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export function WorkspaceLayout({
  user,
  activeMenu,
  analyzingCount,
  pendingShippingCount,
  onSelectMenu,
  onOpenUploadModal,
  onOpenQrModal,
  onLogout,
  children,
}: WorkspaceLayoutProps) {
  const navItems: Array<{
    key: StudioMenuKey;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    {
      key: 'products',
      label: '내 상품 워크스페이스',
      icon: <Package className="w-4 h-4" />,
      badge: analyzingCount > 0 ? analyzingCount : undefined,
    },
    {
      key: 'channels',
      label: '채널 연동 · 엑셀 출력',
      icon: <Share2 className="w-4 h-4" />,
    },
    {
      key: 'shipping',
      label: '주문 · 배송 · 택배양식',
      icon: <Truck className="w-4 h-4" />,
      badge: pendingShippingCount > 0 ? pendingShippingCount : undefined,
    },
    {
      key: 'settings',
      label: '상점 · AI 맞춤설정',
      icon: <Settings className="w-4 h-4" />,
    },
  ];

  if (user.role === 'admin') {
    navItems.push({
      key: 'admin',
      label: '계정관리',
      icon: <Shield className="w-4 h-4" />,
    });
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* 좌측 사이드바 */}
      <aside className="w-full lg:w-64 lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col shrink-0">
        <div className="px-4 py-3.5 flex items-center justify-between gap-2 border-b border-slate-100">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-black text-sm shadow-2xs shrink-0">
              G
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-extrabold text-sm text-slate-900 whitespace-nowrap shrink-0">
                  {BRAND_NAME}
                </span>
                {user.role === 'admin' && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-bold whitespace-nowrap shrink-0">
                    슈퍼관리자
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-500 truncate mt-0.5">
                {user.shopName || user.username}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <a
              href="/m"
              className="lg:hidden h-8 inline-flex items-center gap-1 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold whitespace-nowrap shrink-0 transition"
            >
              <Smartphone className="w-3.5 h-3.5 shrink-0" />
              <span>모바일앱</span>
            </a>
            <button
              type="button"
              onClick={onLogout}
              title={`로그아웃 (${user.username})`}
              className="h-8 px-2.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 hover:text-slate-900 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span>로그아웃</span>
            </button>
          </div>
        </div>

        <div className="p-3.5">
          <button
            type="button"
            onClick={onOpenUploadModal}
            className="w-full h-10 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-2xs whitespace-nowrap transition cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>새 상품 AI 등록</span>
          </button>
        </div>

        <nav className="px-3 flex lg:flex-col gap-1.5 overflow-x-auto pb-2.5 lg:pb-3 lg:flex-1">
          {navItems.map((item) => {
            const active = activeMenu === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelectMenu(item.key)}
                className={`group flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl border text-sm whitespace-nowrap shrink-0 lg:shrink lg:w-full transition cursor-pointer ${
                  active
                    ? 'bg-emerald-50 border-emerald-200/80 text-emerald-800 font-bold'
                    : 'border-transparent text-slate-600 font-semibold hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <span className={active ? 'text-emerald-600 shrink-0' : 'text-slate-400 group-hover:text-slate-600 shrink-0'}>
                    {item.icon}
                  </span>
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span className="px-2 py-0.5 min-w-5 text-center text-[11px] font-extrabold rounded-full bg-emerald-600 text-white tabular-nums shrink-0">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* 하단 크레딧 요약 & 스마트폰 QR 버튼 */}
        <div className="hidden lg:block p-4 border-t border-slate-100 space-y-3 shrink-0">
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-500 font-medium flex items-center gap-1.5 whitespace-nowrap">
                <Sparkles className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>AI 분석 잔여</span>
              </span>
              <span className="font-extrabold text-slate-900 tabular-nums whitespace-nowrap">
                {user.role === 'admin' ? '무제한' : `${user.analysisCredits.toLocaleString()}회`}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-500 font-medium flex items-center gap-1.5 whitespace-nowrap">
                <UserCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>AI 모델착샷</span>
              </span>
              <span className="font-extrabold text-slate-900 tabular-nums whitespace-nowrap">
                {user.role === 'admin' ? '무제한' : `${user.fittingCredits.toLocaleString()}회`}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenQrModal}
            className="w-full h-10 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-2 whitespace-nowrap transition cursor-pointer"
          >
            <QrCode className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>내 스마트폰 QR 연결</span>
          </button>
        </div>
      </aside>

      {/* 우측 본문 */}
      <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 max-w-[1600px] w-full mx-auto">{children}</main>
    </div>
  );
}
