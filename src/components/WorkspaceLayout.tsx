import React from 'react';
import {
  Package,
  Truck,
  BarChart3,
  Settings,
  Shield,
  QrCode,
  Plus,
  LogOut,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { BRAND_NAME, type UserProfile } from '../../shared/types';
import { MobileModeSwitch } from './MobileModeSwitch';

export type StudioMenuKey = 'products' | 'shipping' | 'analytics' | 'settings' | 'admin';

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
    shortLabel: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    {
      key: 'products',
      label: '내 상품 워크스페이스',
      shortLabel: '내 상품',
      icon: <Package className="w-4 h-4" />,
      badge: analyzingCount > 0 ? analyzingCount : undefined,
    },
    {
      key: 'shipping',
      label: '주문 · 배송 · 택배양식',
      shortLabel: '배송',
      icon: <Truck className="w-4 h-4" />,
      badge: pendingShippingCount > 0 ? pendingShippingCount : undefined,
    },
    {
      key: 'analytics',
      label: '매출 · 마켓 통계',
      shortLabel: '통계',
      icon: <BarChart3 className="w-4 h-4" />,
    },
    {
      key: 'settings',
      label: '설정 · 채널 연동',
      shortLabel: '설정',
      icon: <Settings className="w-4 h-4" />,
    },
  ];

  if (user.role === 'admin') {
    navItems.push({
      key: 'admin',
      label: '계정관리',
      shortLabel: '계정',
      icon: <Shield className="w-4 h-4" />,
    });
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* 모바일·태블릿 전용 56px 슬림 상단 바 (데스크톱은 좌측 사이드바 사용) */}
      <header className="lg:hidden sticky top-0 z-40 h-14 px-3 bg-white/95 backdrop-blur border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center font-black text-xs shadow-2xs shrink-0">
            G
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1 min-w-0">
              <span className="font-extrabold text-xs text-slate-900 whitespace-nowrap shrink-0">
                {BRAND_NAME}
              </span>
              {user.role === 'admin' && (
                <span className="px-1 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[9px] font-bold whitespace-nowrap shrink-0">
                  관리자
                </span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 truncate leading-tight">
              {user.shopName || user.username}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <MobileModeSwitch activeMode="studio" tone="light" />
          <button
            type="button"
            onClick={onLogout}
            aria-label="로그아웃"
            title={`로그아웃 (${user.username})`}
            className="min-w-9 min-h-9 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 hover:text-slate-900 inline-flex items-center justify-center shrink-0 transition cursor-pointer"
          >
            <LogOut className="w-4 h-4 shrink-0" />
          </button>
        </div>
      </header>

      {/* 데스크톱 좌측 사이드바 */}
      <aside className="hidden lg:flex lg:w-56 lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto bg-white border-r border-slate-200 flex-col shrink-0">
        <div className="px-3 py-3 flex items-center justify-between gap-1.5 border-b border-slate-100">
          <div className="flex items-center gap-1.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center font-black text-xs shadow-2xs shrink-0">
              G
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1 min-w-0">
                <span className="font-extrabold text-[13px] text-slate-900 whitespace-nowrap shrink-0">
                  {BRAND_NAME}
                </span>
                {user.role === 'admin' && (
                  <span className="px-1 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-bold whitespace-nowrap shrink-0">
                    관리자
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-500 truncate leading-tight mt-0.5">
                {user.shopName || user.username}
              </div>
            </div>
          </div>
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={onLogout}
              title={`로그아웃 (${user.username})`}
              className="h-7 px-2 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 hover:text-slate-900 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <LogOut className="w-3 h-3 shrink-0" />
              <span>로그아웃</span>
            </button>
          </div>
        </div>

        <div className="p-3">
          <button
            type="button"
            onClick={onOpenUploadModal}
            className="w-full h-9 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap transition cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>새 상품 AI 등록</span>
          </button>
        </div>

        <nav className="px-2.5 flex flex-col gap-1 pb-2.5 flex-1">
          {navItems.map((item) => {
            const active = activeMenu === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelectMenu(item.key)}
                className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border text-[13px] whitespace-nowrap w-full transition cursor-pointer ${
                  active
                    ? 'bg-emerald-50 border-emerald-200/80 text-emerald-800 font-bold'
                    : 'border-transparent text-slate-600 font-semibold hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span className={active ? 'text-emerald-600 shrink-0' : 'text-slate-400 group-hover:text-slate-600 shrink-0'}>
                    {item.icon}
                  </span>
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span className="px-1.5 py-0.5 min-w-5 text-center text-[11px] font-extrabold rounded-full bg-emerald-600 text-white tabular-nums shrink-0">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* 하단 크레딧 요약 & 스마트폰 QR 버튼 */}
        <div className="p-3 border-t border-slate-100 space-y-2 shrink-0">
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1.5">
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
            className="w-full h-9 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
          >
            <QrCode className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>내 스마트폰 QR 연결</span>
          </button>
        </div>
      </aside>

      {/* 우측 본문 (모바일에서는 하단 고정 탭바 높이만큼 하단 여백 확보) */}
      <main className="flex-1 min-w-0 p-3 sm:p-4 lg:px-5 lg:py-4 pb-[calc(5.25rem+env(safe-area-inset-bottom))] lg:pb-5 max-w-[1840px] w-full mx-auto">
        {children}
      </main>

      {/* 모바일·태블릿 전용 하단 고정 앱 탭바 */}
      <nav
        aria-label="하단 주 메뉴"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur border-t border-slate-200 pb-[calc(0.4rem+env(safe-area-inset-bottom))] pt-1.5 px-2"
      >
        <div
          className={`grid gap-1 ${
            navItems.length >= 5
              ? 'grid-cols-5'
              : navItems.length === 4
                ? 'grid-cols-4'
                : 'grid-cols-3'
          }`}
        >
          {navItems.map((item) => {
            const active = activeMenu === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelectMenu(item.key)}
                className={`relative min-h-11 py-1 px-1 rounded-xl flex flex-col items-center justify-center gap-0.5 transition cursor-pointer ${
                  active
                    ? 'bg-emerald-50 text-emerald-700 font-extrabold'
                    : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900 font-semibold'
                }`}
              >
                <span className={active ? 'text-emerald-600 shrink-0' : 'text-slate-400 shrink-0'}>
                  {item.icon}
                </span>
                <span className="text-[10px] leading-tight whitespace-nowrap truncate max-w-full">
                  {item.shortLabel}
                </span>
                {item.badge !== undefined && (
                  <span className="absolute top-1 right-2 min-w-4 h-4 px-1 rounded-full bg-emerald-600 text-white text-[9px] font-extrabold leading-none inline-flex items-center justify-center tabular-nums">
                    {item.badge > 99 ? '99+' : item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
