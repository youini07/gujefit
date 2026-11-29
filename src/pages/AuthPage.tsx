import React, { useEffect, useState } from 'react';
import { ScanSearch, Smartphone, FileSpreadsheet, Truck, ShieldCheck, ArrowRight } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import {
  BRAND_NAME,
  INITIAL_FREE_ANALYSIS_CREDITS,
  INITIAL_FREE_FITTING_CREDITS,
  type UserProfile,
} from '../../shared/types';
import { useToast } from '../components/ToastContext';

interface AuthPageProps {
  onAuthenticated: (user: UserProfile) => void;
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

export function AuthPage({ onAuthenticated }: AuthPageProps) {
  const toast = useToast();
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [loginId, setLoginId] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [shopName, setShopName] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [kakaoEnabled, setKakaoEnabled] = useState(true);
  const [emailSignupEnabled, setEmailSignupEnabled] = useState(false);

  // 조회 전/실패 시에도 실서비스 기본(카카오 1초 시작 + 직원 아이디 로그인 1화면)을 유지하고,
  // 서버 응답에 따라 카카오 활성화 및 로컬 개발용 일반 회원가입 탭 노출 여부를 동기화합니다.
  useEffect(() => {
    let active = true;
    apiFetch<{ kakaoEnabled?: boolean; emailSignupEnabled?: boolean }>('/api/auth/providers')
      .then((res) => {
        if (!active) return;
        if (typeof res?.kakaoEnabled === 'boolean') {
          setKakaoEnabled(res.kakaoEnabled);
        }
        if (typeof res?.emailSignupEnabled === 'boolean') {
          setEmailSignupEnabled(res.emailSignupEnabled);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const effectiveMode = emailSignupEnabled ? mode : 'login';

  const handleKakaoLogin = () => {
    if (loading) return;
    if (!kakaoEnabled) {
      toast.error(
        '카카오 로그인 준비 중',
        '관리자 카카오 앱 설정 후 바로 이용할 수 있습니다.'
      );
      return;
    }
    window.location.href = '/api/auth/kakao';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    try {
      if (effectiveMode === 'login') {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ loginId, password }),
        });
        setAuthToken(res.token);
        toast.success(`${res.user.shopName || res.user.username}님 환영합니다.`);
        onAuthenticated(res.user);
      } else {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/signup', {
          method: 'POST',
          body: JSON.stringify({ username, email, password, shopName }),
        });
        setAuthToken(res.token);
        toast.success(
          '무료 체험 크레딧이 지급되었습니다.',
          `AI 상품분석 ${INITIAL_FREE_ANALYSIS_CREDITS}회 · 모델착샷 ${INITIAL_FREE_FITTING_CREDITS}회가 충전되었습니다.`
        );
        onAuthenticated(res.user);
      }
    } catch (err: any) {
      toast.error('인증 오류', err?.message || '요청 처리에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* 좌측 서비스 소개 영역 */}
      <div className="lg:w-1/2 bg-slate-900 text-white p-8 lg:p-16 flex flex-col justify-between">
        <div>
          <p className="text-xs font-bold tracking-wider text-emerald-400 uppercase">
            GUJEFIT CLOUD STUDIO
          </p>
          <h1 className="mt-3 text-3xl lg:text-4xl font-extrabold tracking-tight leading-tight">
            빈티지 셀러를 위한
            <br />
            <span className="text-emerald-400">{BRAND_NAME}</span> 상품 운영 스튜디오
          </h1>
          <p className="mt-3 text-slate-300 text-sm lg:text-base leading-relaxed max-w-xl">
            웹과 모바일 QR 연동으로 의류 분석, 디테일컷 정리, 오픈마켓 엑셀 출력 및 구제로 업로드를 통합 관리합니다.
          </p>
        </div>

        <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="p-4 rounded-2xl bg-slate-800/70 border border-slate-700/80">
            <ScanSearch className="w-5 h-5 text-emerald-400 mb-2" />
            <div className="font-bold text-sm">AI 상품분석 · 모델 착샷</div>
            <div className="text-xs text-slate-400 mt-1">
              라벨·소재 인식, 실측 비례 착샷, 8부위 디테일컷 합본 생성
            </div>
          </div>
          <div className="p-4 rounded-2xl bg-slate-800/70 border border-slate-700/80">
            <FileSpreadsheet className="w-5 h-5 text-emerald-400 mb-2" />
            <div className="font-bold text-sm">오픈마켓 엑셀 · 구제로 연동</div>
            <div className="text-xs text-slate-400 mt-1">
              번개장터·스마트스토어·카페24 일괄등록 엑셀 및 구제로 업로드
            </div>
          </div>
          <div className="p-4 rounded-2xl bg-slate-800/70 border border-slate-700/80">
            <Smartphone className="w-5 h-5 text-emerald-400 mb-2" />
            <div className="font-bold text-sm">모바일 QR 연동 업로드</div>
            <div className="text-xs text-slate-400 mt-1">
              스마트폰 촬영 등록 및 당근·번장·후르츠·차란 항목별 복사·저장
            </div>
          </div>
          <div className="p-4 rounded-2xl bg-slate-800/70 border border-slate-700/80">
            <Truck className="w-5 h-5 text-emerald-400 mb-2" />
            <div className="font-bold text-sm">5대 택배사 발송 양식</div>
            <div className="text-xs text-slate-400 mt-1">
              동일 수취인 합포장 묶음 및 CJ·한진·롯데·우체국·로젠 엑셀 출력
            </div>
          </div>
        </div>

        <div className="mt-10 text-xs text-slate-500">
          © 2026 {BRAND_NAME} (GUJEFIT). All rights reserved.
        </div>
      </div>

      {/* 우측 로그인 / 시작하기 영역 */}
      <div className="lg:w-1/2 flex items-center justify-center p-5 sm:p-8 lg:p-16">
        <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-xs">
          {!emailSignupEnabled ? (
            <>
              <div className="mb-6">
                <h2 className="text-xl font-extrabold text-slate-900 tracking-tight">
                  구제핏 시작하기
                </h2>
                <p className="mt-1.5 text-xs text-slate-500 leading-relaxed tabular-nums">
                  신규 가입은 카카오로 1초 만에 완료됩니다. (무료 분석{' '}
                  {INITIAL_FREE_ANALYSIS_CREDITS}회 · 착샷 {INITIAL_FREE_FITTING_CREDITS}회 자동
                  지급)
                </p>
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={handleKakaoLogin}
                className="w-full min-h-12 py-3 px-4 rounded-xl bg-[#FEE500] hover:bg-[#F5DC00] disabled:opacity-60 text-[#191919] font-bold text-xs sm:text-sm flex items-center justify-center gap-2 whitespace-nowrap transition cursor-pointer"
              >
                <KakaoSymbol />
                <span>카카오로 1초 시작하기 (구제로 계정 연동)</span>
              </button>

              <p className="mt-2.5 text-[11px] text-slate-500 text-center">
                구제로(gujero.com)와 동일한 카카오 계정으로 자동 연동됩니다.
              </p>

              <div className="my-6 flex items-center gap-3">
                <div className="h-px flex-1 bg-slate-200" />
                <span className="text-xs font-medium text-slate-400 whitespace-nowrap shrink-0">
                  직원 · 타 PC 아이디 로그인
                </span>
                <div className="h-px flex-1 bg-slate-200" />
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 mb-6">
                <button
                  type="button"
                  onClick={() => setMode('login')}
                  className={`min-h-10 py-2 text-sm font-bold rounded-lg whitespace-nowrap transition cursor-pointer ${
                    effectiveMode === 'login'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  로그인
                </button>
                <button
                  type="button"
                  onClick={() => setMode('signup')}
                  className={`min-h-10 py-2 text-sm font-bold rounded-lg whitespace-nowrap transition cursor-pointer ${
                    effectiveMode === 'signup'
                      ? 'bg-white text-emerald-700 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  무료 회원가입
                </button>
              </div>

              {effectiveMode === 'signup' && (
                <div className="mb-5 p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-medium flex items-start gap-2 tabular-nums">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>
                    신규 가입 시 <strong>AI 상품분석 {INITIAL_FREE_ANALYSIS_CREDITS}회</strong> ·{' '}
                    <strong>모델착샷 {INITIAL_FREE_FITTING_CREDITS}회</strong> 크레딧이 자동
                    지급됩니다.
                  </span>
                </div>
              )}
            </>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {effectiveMode === 'login' ? (
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  {emailSignupEnabled ? '아이디 또는 이메일' : '아이디'}
                </label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={loginId}
                  onChange={(e) => setLoginId(e.target.value)}
                  placeholder={
                    emailSignupEnabled ? '아이디 또는 이메일 입력' : '예: shop822 또는 youini07'
                  }
                  className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                />
              </div>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    아이디 (영문·숫자 3~24자)
                  </label>
                  <input
                    type="text"
                    required
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="예: vintage_seoul"
                    className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">이메일</label>
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    상점명 (선택)
                  </label>
                  <input
                    type="text"
                    value={shopName}
                    onChange={(e) => setShopName(e.target.value)}
                    placeholder="예: 성수 아카이브 빈티지"
                    className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">비밀번호</label>
              <input
                type="password"
                required
                autoComplete={effectiveMode === 'signup' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={
                  effectiveMode === 'signup' ? '비밀번호 입력 (6자 이상)' : '비밀번호 입력'
                }
                className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-11 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold text-sm flex items-center justify-center gap-2 whitespace-nowrap shadow-2xs transition cursor-pointer"
            >
              <span>
                {loading
                  ? '처리 중...'
                  : effectiveMode === 'login'
                    ? '아이디로 로그인'
                    : '무료 가입하고 시작하기'}
              </span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          </form>

          {!emailSignupEnabled ? (
            <p className="mt-4 text-[11px] text-slate-500 leading-relaxed">
              사장님이 카카오 가입 후 [상점 설정]에서 지정한 매장 공용 아이디·비번으로 직원
              노트북·타 PC에서도 카톡 인증 없이 로그인할 수 있습니다.
            </p>
          ) : (
            <div className="mt-5">
              <div className="flex items-center gap-3 mb-4">
                <div className="h-px flex-1 bg-slate-200" />
                <span className="text-xs font-medium text-slate-400 whitespace-nowrap shrink-0">
                  또는 간편 시작
                </span>
                <div className="h-px flex-1 bg-slate-200" />
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={handleKakaoLogin}
                className="w-full min-h-11 py-3 px-4 rounded-xl bg-[#FEE500] hover:bg-[#F5DC00] disabled:opacity-60 text-[#191919] font-bold text-xs sm:text-sm flex items-center justify-center gap-2 whitespace-nowrap transition cursor-pointer"
              >
                <KakaoSymbol />
                <span>
                  {effectiveMode === 'login'
                    ? '카카오로 로그인 (구제로 계정 연동)'
                    : '카카오로 1초 시작하기 (구제로 계정 연동)'}
                </span>
              </button>

              <p className="mt-2.5 text-[11px] text-slate-500 text-center">
                구제로(gujero.com)와 동일한 카카오 계정으로 자동 연동됩니다.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
