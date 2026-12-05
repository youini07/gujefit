import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Link2,
  Monitor,
  Save,
  Shield,
  SlidersHorizontal,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { UserProfile } from '../../shared/types';
import { ChannelConnectionSettingsCard } from '../components/ChannelConnectionSettingsCard';
import { MarketLogo } from '../components/MarketLogo';
import { PcHelperSettingsCard } from '../components/PcHelperSettingsCard';
import { AutomationScheduleCard } from '../components/AutomationScheduleCard';
import { useToast } from '../components/ToastContext';

export type SettingsTabKey = 'channels' | 'helper' | 'general';

interface SettingsPageProps {
  user: UserProfile;
  onSaved: (next: UserProfile) => void;
  initialTab?: SettingsTabKey;
  initialTabVersion?: number;
}

const SETTINGS_TABS: ReadonlyArray<{
  key: SettingsTabKey;
  label: string;
  icon: typeof Link2;
}> = [
  { key: 'channels', label: '채널 연동', icon: Link2 },
  { key: 'helper', label: 'PC 헬퍼 · 자동화', icon: Monitor },
  { key: 'general', label: '계정 · 상점 · AI', icon: SlidersHorizontal },
];

// 백엔드 schema.ts와 동일한 슈퍼관리자 보호 계정 목록 (아이디 변경 차단)
const PROTECTED_SUPER_ADMINS = ['youini07', 'kakao_5126425441'];
const LOGIN_ID_PATTERN = /^[a-zA-Z0-9_]{3,24}$/;

function isProtectedAdminUsername(username: string): boolean {
  return PROTECTED_SUPER_ADMINS.includes(username.toLowerCase());
}

function getInitialLoginIdInput(username: string): string {
  if (isProtectedAdminUsername(username)) return username;
  return username.startsWith('kakao_') ? '' : username;
}

function KakaoSymbol() {
  return (
    <svg
      className="w-4 h-4 shrink-0"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M12 3C6.477 3 2 6.463 2 10.735c0 2.754 1.855 5.17 4.636 6.535-.15.553-.967 3.553-.998 3.78 0 0-.02.166.088.23.108.063.235.014.235.014.31-.043 3.595-2.353 4.16-2.752.607.087 1.236.133 1.879.133 5.523 0 10-3.463 10-7.735C22 6.463 17.523 3 12 3z" />
    </svg>
  );
}

export function SettingsPage({
  user,
  onSaved,
  initialTab = 'channels',
  initialTabVersion = 0,
}: SettingsPageProps) {
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<SettingsTabKey>(initialTab);

  // 외부 메뉴 클릭·워크스페이스 바로가기 진입 시 요청된 탭으로 동기화합니다.
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, initialTabVersion]);

  // 로그인 · 직원 공용 계정 연동 상태
  const isProtectedSuperAdmin = isProtectedAdminUsername(user.username);
  const isKakaoAutoUsername = user.username.startsWith('kakao_');
  const isKakaoLinked = Boolean(user.kakaoLinked);

  const [loginId, setLoginId] = useState(() => getInitialLoginIdInput(user.username));
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingCredentials, setSavingCredentials] = useState(false);
  const [linkingKakao, setLinkingKakao] = useState(false);

  // 상점 · 구제로 연동 · AI 프롬프트 맞춤 설정 상태
  const [shopName, setShopName] = useState(user.shopName || '');
  const [gujeroVendorId, setGujeroVendorId] = useState(user.gujeroVendorId || user.username);
  const [gujeroDiscountPercent, setGujeroDiscountPercent] = useState(
    String(user.gujeroDiscountPercent || 0)
  );
  const [customCodeRule, setCustomCodeRule] = useState(user.customCodeRule || '');
  const [marketFooterText, setMarketFooterText] = useState(user.marketFooterText || '');
  const [customAnalysisPrompt, setCustomAnalysisPrompt] = useState(
    user.customAnalysisPrompt || ''
  );
  const [savingTarget, setSavingTarget] = useState<'gujero' | 'general' | null>(null);

  // 사용자 프로필이 서버에서 새로고침되면 각 입력 필드의 기준값도 최신 값으로 맞춥니다.
  useEffect(() => {
    setLoginId(getInitialLoginIdInput(user.username));
    setGujeroVendorId(user.gujeroVendorId || user.username);
    setGujeroDiscountPercent(String(user.gujeroDiscountPercent || 0));
  }, [user.username, user.gujeroVendorId, user.gujeroDiscountPercent]);

  useEffect(() => {
    setShopName(user.shopName || '');
    setCustomCodeRule(user.customCodeRule || '');
    setMarketFooterText(user.marketFooterText || '');
    setCustomAnalysisPrompt(user.customAnalysisPrompt || '');
  }, [user.shopName, user.customCodeRule, user.marketFooterText, user.customAnalysisPrompt]);

  const handleLinkKakao = async () => {
    if (linkingKakao) return;
    setLinkingKakao(true);
    try {
      const res = await apiFetch<{ authorizeUrl: string }>('/api/auth/kakao/link-url', {
        method: 'POST',
      });
      if (!res?.authorizeUrl) {
        throw new Error('카카오 연결 주소를 불러오지 못했습니다.');
      }
      window.location.href = res.authorizeUrl;
    } catch (err: any) {
      toast.error('카카오 연결 실패', err?.message || '카카오 계정 연결 요청에 실패했습니다.');
      setLinkingKakao(false);
    }
  };

  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingCredentials) return;

    const trimmedLoginId = loginId.trim();
    if (!isProtectedSuperAdmin && trimmedLoginId && !LOGIN_ID_PATTERN.test(trimmedLoginId)) {
      toast.error(
        '아이디 형식을 확인해 주세요.',
        '매장 공용 로그인 아이디는 영문·숫자·밑줄(_) 3~24자로 입력해야 합니다.'
      );
      return;
    }

    if (newPassword.length < 6) {
      toast.error('비밀번호를 확인해 주세요.', '새 비밀번호는 6자 이상 입력해야 합니다.');
      return;
    }

    if (newPassword !== confirmPassword) {
      toast.error(
        '비밀번호가 일치하지 않습니다.',
        '새 비밀번호와 새 비밀번호 확인을 동일하게 입력해 주세요.'
      );
      return;
    }

    setSavingCredentials(true);
    try {
      // 보호 슈퍼관리자는 아이디 변경을 차단하고 비밀번호만 전달합니다.
      const payload: { loginId?: string; password: string } = {
        password: newPassword,
      };
      if (!isProtectedSuperAdmin && trimmedLoginId) {
        payload.loginId = trimmedLoginId;
      }

      const res = await apiFetch<{ token: string; user: UserProfile }>(
        '/api/auth/login-credentials',
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        }
      );

      if (res.token) {
        setAuthToken(res.token);
      }
      onSaved(res.user);
      setNewPassword('');
      setConfirmPassword('');
      toast.success(
        '공용 로그인 아이디·비밀번호가 저장되었습니다.',
        '이제 타 PC·직원 노트북에서도 바로 로그인할 수 있습니다.'
      );
    } catch (err: any) {
      toast.error('공용 계정 저장 실패', err?.message || '요청 처리에 실패했습니다.');
    } finally {
      setSavingCredentials(false);
    }
  };

  // 구제로 탭과 상점·AI 탭 모두 동일한 PUT /api/auth/settings를 사용하므로
  // 어느 탭에서 저장하더라도 전체 상점 필드를 함께 전송해 기존 설정 유실을 차단합니다.
  const saveShopSettings = async (target: 'gujero' | 'general') => {
    if (savingTarget) return;
    setSavingTarget(target);
    try {
      const clampedDiscount = Math.max(
        0,
        Math.min(90, Math.round(Number(gujeroDiscountPercent) || 0))
      );
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/settings', {
        method: 'PUT',
        body: JSON.stringify({
          shopName,
          gujeroVendorId: gujeroVendorId.trim(),
          gujeroDiscountPercent: clampedDiscount,
          customCodeRule,
          marketFooterText,
          customAnalysisPrompt,
        }),
      });
      setGujeroDiscountPercent(String(clampedDiscount));
      toast.success(
        target === 'gujero'
          ? '구제로 입점 연동 설정이 저장되었습니다.'
          : '상점 정보 및 AI 맞춤 설정이 저장되었습니다.'
      );
      onSaved(res.user);
    } catch (err: any) {
      toast.error('설정 저장 실패', err?.message);
    } finally {
      setSavingTarget(null);
    }
  };

  const handleSaveGujero = (e: React.FormEvent) => {
    e.preventDefault();
    void saveShopSettings('gujero');
  };

  const handleSaveGeneral = (e: React.FormEvent) => {
    e.preventDefault();
    void saveShopSettings('general');
  };

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900 tracking-tight">
          설정 · 채널 연동
        </h2>
        <p className="text-xs lg:text-sm text-slate-500 mt-0.5">
          외부 채널 연동, PC 헬퍼 자동화, 매장 계정과 AI 분석 지침을 관리합니다.
        </p>
      </div>

      {/* Clean Studio 3단 탭 바 */}
      <div
        role="tablist"
        aria-label="설정 분류"
        className="flex flex-wrap items-center gap-2"
      >
        {SETTINGS_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.key)}
              className={`min-h-10 px-3.5 sm:px-4 py-2 rounded-xl border text-xs sm:text-[13px] font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer ${
                active
                  ? 'bg-slate-900 border-slate-900 text-white shadow-2xs'
                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* 탭 1: 채널 연동 (스마트스토어 커머스API · 카페24 Open API · 구제로 입점 연동) */}
      {activeTab === 'channels' && (
        <div className="space-y-6">
          <ChannelConnectionSettingsCard />

          {/* 구제로 (GUJERO) 입점 연동 설정 카드 */}
          <form
            onSubmit={handleSaveGujero}
            className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 space-y-4 shadow-2xs"
          >
            <div className="pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2 flex-wrap">
                <MarketLogo market="gujero" size="md" />
                <h3 className="text-base font-extrabold text-slate-900">
                  구제로 (GUJERO) 입점 연동 설정
                </h3>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                워크스페이스에서 구제로 업로드·순환 시 적용할 입점 계정과 할인율을 지정합니다.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="gujero-vendor-id"
                  className="block text-xs font-bold text-slate-700 mb-1.5"
                >
                  구제로 입점 매장 아이디
                </label>
                <input
                  id="gujero-vendor-id"
                  type="text"
                  value={gujeroVendorId}
                  onChange={(e) => setGujeroVendorId(e.target.value)}
                  placeholder="구제로 입점 계정 아이디"
                  className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                />
              </div>
              <div>
                <label
                  htmlFor="gujero-discount-percent"
                  className="block text-xs font-bold text-slate-700 mb-1.5"
                >
                  오픈마켓 대비 자동 할인율 (0~90%)
                </label>
                <input
                  id="gujero-discount-percent"
                  type="number"
                  min={0}
                  max={90}
                  value={gujeroDiscountPercent}
                  onChange={(e) => setGujeroDiscountPercent(e.target.value)}
                  className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                />
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs text-slate-500">
                판매가 기준 자동 할인 후 1,000원 단위 반올림 및 원가 역전 방지가 자동 적용됩니다.
              </p>
              <button
                type="submit"
                disabled={savingTarget !== null}
                className="min-h-10 px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                <Save className="w-3.5 h-3.5 shrink-0" />
                <span>{savingTarget === 'gujero' ? '저장 중...' : '구제로 설정 저장'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 탭 2: PC 헬퍼 · 자동화 */}
      {activeTab === 'helper' && (
        <div className="space-y-6">
          <PcHelperSettingsCard />
          <AutomationScheduleCard />
        </div>
      )}

      {/* 탭 3: 계정 · 상점 · AI */}
      {activeTab === 'general' && (
        <div className="space-y-6">
          {/* 로그인 · 직원 공용 계정 연동 */}
          <section className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-2xs">
            <div className="pb-4 border-b border-slate-100">
              <h3 className="text-base font-extrabold text-slate-900">
                로그인 · 직원 공용 계정 연동
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                카카오 간편 로그인 연결과 타 PC·직원 노트북용 공용 아이디를 설정합니다.
              </p>
            </div>

            {/* 카드 상단: 카카오 계정 연결 영역 */}
            <div className="py-5 border-b border-slate-100 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-700">카카오 계정 연결</span>
                {isKakaoLinked && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold whitespace-nowrap shrink-0">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>카카오 계정 연결됨</span>
                  </span>
                )}
              </div>

              {isKakaoLinked ? (
                <p className="text-xs text-slate-600 leading-relaxed">
                  카카오 로그인과 구제로 입점 계정이 연결되어 있습니다.
                </p>
              ) : (
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <p className="text-xs text-slate-600 leading-relaxed">
                    기존 일반 계정에 카카오를 연결하면 카카오 로그인과 아이디 로그인으로 동일한
                    매장에 입장할 수 있습니다.
                  </p>
                  <button
                    type="button"
                    disabled={linkingKakao}
                    onClick={handleLinkKakao}
                    className="min-h-10 px-4 py-2.5 rounded-xl bg-[#FEE500] hover:bg-[#F5DC00] disabled:opacity-60 text-[#191919] text-xs font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition cursor-pointer"
                  >
                    <KakaoSymbol />
                    <span>{linkingKakao ? '연결 화면 이동 중...' : '내 계정에 카카오 연결하기'}</span>
                  </button>
                </div>
              )}
            </div>

            {/* 카드 하단: 직원 · 타 PC 공용 로그인 아이디 / 비밀번호 설정 (별도 form) */}
            <form onSubmit={handleCredentialsSubmit} className="pt-5 space-y-4">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-700">
                    직원 · 타 PC 공용 로그인 아이디 · 비밀번호
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                    <span className="whitespace-nowrap">현재 로그인 아이디:</span>
                    <code className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-900 font-bold whitespace-nowrap shrink-0">
                      {user.username}
                    </code>
                    {isProtectedSuperAdmin && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-600 text-[11px] font-semibold whitespace-nowrap shrink-0">
                        <Shield className="w-3 h-3 shrink-0" />
                        <span>보호 계정</span>
                      </span>
                    )}
                  </div>
                </div>

                {isKakaoAutoUsername && (
                  <div className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-800 leading-relaxed">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      아직 타 PC·직원용 쉬운 아이디와 비밀번호가 설정되지 않았습니다. 아래에서 1회
                      설정하면 카톡 인증 없이 타 PC에서도 로그인할 수 있습니다.
                    </span>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  매장 공용 로그인 아이디{' '}
                  <span className="font-normal text-slate-400">(영문·숫자·밑줄 3~24자)</span>
                </label>
                <input
                  type="text"
                  readOnly={isProtectedSuperAdmin}
                  autoComplete="username"
                  value={loginId}
                  onChange={(e) => setLoginId(e.target.value)}
                  placeholder="예: vintage_822"
                  className={`w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition ${
                    isProtectedSuperAdmin
                      ? 'bg-slate-100 text-slate-500 cursor-not-allowed'
                      : 'bg-white text-slate-900 placeholder:text-slate-400'
                  }`}
                />
                {isProtectedSuperAdmin && (
                  <p className="mt-1.5 text-[11px] text-slate-500">
                    슈퍼관리자 아이디는 보안상 변경할 수 없으며, 비밀번호만 변경할 수 있습니다.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    새 비밀번호 (6자 이상)
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="새 비밀번호 입력"
                    className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    새 비밀번호 확인
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="새 비밀번호 다시 입력"
                    className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                  />
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  disabled={savingCredentials}
                  className="min-h-10 px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition cursor-pointer"
                >
                  <KeyRound className="w-4 h-4 shrink-0" />
                  <span>{savingCredentials ? '저장 중...' : '공용 아이디 · 비밀번호 저장'}</span>
                </button>
              </div>
            </form>
          </section>

          {/* 상점 정보 · 관리품번 · AI 분석 지침 (별도 form) */}
          <form
            onSubmit={handleSaveGeneral}
            className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 space-y-5 shadow-2xs"
          >
            <div className="pb-4 border-b border-slate-100">
              <h3 className="text-base font-extrabold text-slate-900">
                상점 정보 · 관리품번 · AI 분석 지침
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                상점명, 관리품번 규칙, 공통 하단 안내문, AI 상품분석 추가 지침을 설정합니다.
              </p>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">상점명</label>
              <input
                type="text"
                value={shopName}
                onChange={(e) => setShopName(e.target.value)}
                className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
            </div>

            <div className="pt-4 border-t border-slate-100">
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                관리품번 자동 부여 규칙 (사업장 보관관리용)
              </label>
              <textarea
                rows={3}
                value={customCodeRule}
                onChange={(e) => setCustomCodeRule(e.target.value)}
                placeholder="예: 남성 아우터는 MO-0001, 남성 상의는 MT-0001, 여성 의류는 W-0001 형식으로 부여 (비워두면 관리품번 미지정 · 고정 코드 #1, #2, #3 사용)"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
              <p className="mt-1.5 text-[11px] text-slate-500">
                비워두면 관리품번은 비어 있으며, 상품 목록이나 스튜디오에서 직접 입력할 수 있습니다.
              </p>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                오픈마켓 공통 하단 안내문 ([구매전 필독] 등)
              </label>
              <textarea
                rows={4}
                value={marketFooterText}
                onChange={(e) => setMarketFooterText(e.target.value)}
                placeholder="비워두면 기본 빈티지 안내 문구가 1회 삽입되며, 영문·태국어 본문에도 번역되어 반영됩니다."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                AI 상품분석 추가 지침 (선택)
              </label>
              <textarea
                rows={5}
                value={customAnalysisPrompt}
                onChange={(e) => setCustomAnalysisPrompt(e.target.value)}
                placeholder="비워두면 표준 빈티지 상품분석 프롬프트가 사용됩니다. 별도 말투나 강조 키워드가 필요할 때만 작성하세요."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                disabled={savingTarget !== null}
                className="min-h-10 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 shadow-2xs transition cursor-pointer"
              >
                <Save className="w-4 h-4 shrink-0" />
                <span>{savingTarget === 'general' ? '저장 중...' : '맞춤 설정 저장하기'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
