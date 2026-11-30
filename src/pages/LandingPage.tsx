import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Download, X } from 'lucide-react';
import {
  BRAND_NAME,
  INITIAL_FREE_ANALYSIS_CREDITS,
  INITIAL_FREE_FITTING_CREDITS,
  type UserProfile,
} from '../../shared/types';
import { AuthFormCard } from '../components/AuthFormCard';
import { LandingHeroShowcase } from '../components/LandingHeroShowcase';
import { LandingSections } from '../components/LandingSections';

interface LandingPageProps {
  onAuthenticated: (user: UserProfile) => void;
}

export function LandingPage({ onAuthenticated }: LandingPageProps) {
  const [authModalOpen, setAuthModalOpen] = useState(false);

  // 모달이 열린 상태에서 ESC 키로 즉시 닫을 수 있도록 키보드 이벤트를 연결합니다.
  useEffect(() => {
    if (!authModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAuthModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [authModalOpen]);

  return (
    <div id="top" className="min-h-screen bg-slate-50 text-slate-900">
      {/* 상단 고정 네비게이션 바 */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          {/* 좌측 브랜드 마크 */}
          <a href="#top" className="flex items-center gap-2.5 shrink-0">
            <div className="w-8 h-8 rounded-xl bg-emerald-700 text-white flex items-center justify-center font-black text-sm shadow-2xs shrink-0">
              G
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="font-extrabold text-base text-slate-900 tracking-tight">
                {BRAND_NAME}
              </span>
              <span className="hidden sm:inline text-[11px] font-bold text-slate-400 tracking-wider">
                STUDIO
              </span>
            </div>
          </a>

          {/* 중앙 앵커 네비게이션 (데스크톱) */}
          <nav aria-label="주요 섹션 이동" className="hidden md:flex items-center gap-7 text-sm font-semibold text-slate-600">
            <a href="#features" className="hover:text-slate-900 transition">
              핵심 기능
            </a>
            <a href="#workflow" className="hover:text-slate-900 transition">
              작업 흐름
            </a>
            <a href="#compare" className="hover:text-slate-900 transition">
              효과 비교
            </a>
            <a href="#devices" className="hover:text-slate-900 transition">
              PC 헬퍼
            </a>
          </nav>

          {/* 우측 인증 액션 */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="min-h-10 px-3 sm:px-3.5 py-2 rounded-xl text-xs sm:text-sm font-bold text-slate-700 hover:text-slate-900 hover:bg-slate-100 whitespace-nowrap transition cursor-pointer"
            >
              로그인
            </button>
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="min-h-10 px-3.5 sm:px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold whitespace-nowrap shadow-2xs transition cursor-pointer"
            >
              무료로 시작하기
            </button>
          </div>
        </div>
      </header>

      <main>
        {/* 히어로 섹션 */}
        <section id="features" className="py-12 sm:py-16 lg:py-20 bg-slate-50">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
              {/* 좌측 카피 & CTA */}
              <div className="lg:col-span-6">
                <p className="text-xs font-semibold tracking-wider text-emerald-700 uppercase">
                  GUJEFIT VINTAGE COMMERCE STUDIO
                </p>
                <h1 className="mt-3 text-3xl sm:text-4xl lg:text-[42px] font-extrabold text-slate-900 tracking-tight leading-[1.18]">
                  빈티지 의류 등록,
                  <br />
                  사진만 올리면
                  <br className="hidden sm:inline" /> 5대 마켓까지 끝
                </h1>
                <p className="mt-4 text-sm sm:text-base text-slate-600 leading-relaxed max-w-xl">
                  대량 촬영 자동 분류부터 무료 GPU 누끼, AI 모델 착샷, 5채널 일괄 등록과 판매 정리까지 빈티지 매장 운영을 한 곳에서 처리합니다.
                </p>

                <div className="mt-7 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setAuthModalOpen(true)}
                    className="min-h-12 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap shadow-2xs transition cursor-pointer"
                  >
                    <span>무료로 시작하기</span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>
                  <Link
                    to="/download"
                    className="min-h-12 px-5 py-3 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap transition"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>PC 헬퍼 다운로드</span>
                  </Link>
                </div>

                {/* 하단 핵심 무료 체험 지표 3개 */}
                <div className="mt-9 pt-6 border-t border-slate-200 grid grid-cols-3 gap-4 tabular-nums">
                  <div>
                    <div className="text-xs font-semibold text-slate-500">신규 AI 분석</div>
                    <div className="mt-1 text-lg sm:text-xl font-extrabold text-slate-900">
                      {INITIAL_FREE_ANALYSIS_CREDITS}회
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-slate-500">AI 모델 착샷</div>
                    <div className="mt-1 text-lg sm:text-xl font-extrabold text-slate-900">
                      {INITIAL_FREE_FITTING_CREDITS}회
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-slate-500">GPU 누끼</div>
                    <div className="mt-1 text-lg sm:text-xl font-extrabold text-emerald-700">
                      무제한 무료
                    </div>
                  </div>
                </div>
              </div>

              {/* 우측 인터랙티브 3탭 스튜디오 미리보기 */}
              <div className="lg:col-span-6">
                <LandingHeroShowcase />
              </div>
            </div>
          </div>
        </section>

        {/* 하단 본문 5개 섹션 + 푸터 */}
        <LandingSections onOpenAuth={() => setAuthModalOpen(true)} />
      </main>

      {/* 원클릭 로그인 모달 */}
      {authModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="구제핏 로그인 및 무료 시작"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAuthModalOpen(false);
          }}
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="relative w-full max-w-md bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-2xl my-auto">
            <button
              type="button"
              aria-label="로그인 창 닫기"
              onClick={() => setAuthModalOpen(false)}
              className="absolute top-4 right-4 min-h-10 min-w-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-500 hover:text-slate-900 flex items-center justify-center transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <AuthFormCard
              mode="modal"
              onAuthenticated={(user) => {
                setAuthModalOpen(false);
                onAuthenticated(user);
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
