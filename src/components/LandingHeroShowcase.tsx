import { useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Layers,
  Ruler,
  ScanSearch,
  Scissors,
  UserCheck,
} from 'lucide-react';

type ShowcaseTab = 'fitting' | 'nukki' | 'analyze';

const SHOWCASE_TABS: Array<{
  key: ShowcaseTab;
  label: string;
  shortLabel: string;
  icon: typeof UserCheck;
}> = [
  { key: 'fitting', label: 'AI 모델 착샷', shortLabel: 'AI 착샷', icon: UserCheck },
  {
    key: 'nukki',
    label: '무료 GPU 누끼 · 디테일컷',
    shortLabel: '무료 누끼',
    icon: Scissors,
  },
  {
    key: 'analyze',
    label: 'AI 분석 · 시세 · 5채널 전송',
    shortLabel: '시세 · 5채널',
    icon: ScanSearch,
  },
];

const SYNCED_CHANNELS = [
  { name: '구제로', meta: '실시간 연동' },
  { name: '번개장터', meta: '전송 완료' },
  { name: '중고나라', meta: '전송 완료' },
  { name: '후르츠패밀리', meta: '전송 완료' },
  { name: '차란', meta: '전송 완료' },
];

export function LandingHeroShowcase() {
  const [activeTab, setActiveTab] = useState<ShowcaseTab>('fitting');

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
      {/* 스튜디오 미리보기 상단 탭 바 */}
      <div className="px-3 sm:px-4 pt-3 pb-3 bg-slate-50 border-b border-slate-200">
        <div
          role="tablist"
          aria-label="구제핏 스튜디오 기능 미리보기"
          className="grid grid-cols-3 gap-1.5"
        >
          {SHOWCASE_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveTab(tab.key)}
                className={`min-h-10 px-2 sm:px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  isActive
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'bg-white text-slate-600 border border-slate-200 hover:text-slate-900 hover:border-slate-300'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline truncate">{tab.label}</span>
                <span className="sm:hidden truncate">{tab.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 탭 1: AI 모델 착샷 */}
      {activeTab === 'fitting' && (
        <div className="p-4 sm:p-5">
          <div className="grid grid-cols-12 gap-3 sm:gap-4 items-center">
            {/* 좌측 소형 원본 썸네일 */}
            <div className="col-span-4 space-y-2">
              <div className="text-[11px] font-bold text-slate-500">바닥 촬영 원본</div>
              <div className="aspect-[3/4] rounded-xl bg-slate-100 border border-slate-200 overflow-hidden">
                <img
                  src="/landing/vintage-flatlay.jpg"
                  alt="빈티지 의류 바닥 촬영 원본"
                  loading="eager"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="flex items-center gap-1 text-[11px] text-slate-500">
                <Ruler className="w-3 h-3 text-slate-400 shrink-0" />
                <span className="truncate">총장 69 · 가슴 62</span>
              </div>
            </div>

            {/* 중앙 변환 화살표 */}
            <div className="col-span-1 flex flex-col items-center justify-center">
              <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-600">
                <ArrowRight className="w-4 h-4" />
              </div>
            </div>

            {/* 우측 대형 3:4 결과물 */}
            <div className="col-span-7 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-900">AI 모델 착샷 결과</span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold whitespace-nowrap">
                  성수동 오버핏 스트릿
                </span>
              </div>
              <div className="aspect-[3/4] rounded-xl bg-slate-100 border border-slate-200 overflow-hidden">
                <img
                  src="/landing/vintage-model.jpg"
                  alt="성수동 오버핏 스트릿 프리셋 AI 모델 착샷 결과"
                  loading="eager"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
          </div>

          {/* 하단 실측 기반 비례 안내 바 */}
          <div className="mt-4 pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-700">
              실측 치수 기반 기장·품 비례 반영
            </span>
            <span className="text-slate-500">
              프리셋 선택 · 이전 생성 이력 비교 저장
            </span>
          </div>
        </div>
      )}

      {/* 탭 2: 무료 GPU 누끼 · 디테일컷 */}
      {activeTab === 'nukki' && (
        <div className="p-4 sm:p-5">
          <div className="grid grid-cols-2 gap-3 sm:gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-bold text-slate-500">원본 촬영본</span>
                <span className="text-slate-400">배경 포함</span>
              </div>
              <div className="aspect-[4/5] rounded-xl bg-slate-100 border border-slate-200 overflow-hidden">
                <img
                  src="/landing/vintage-flatlay.jpg"
                  alt="배경 제거 전 의류 원본"
                  loading="lazy"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-bold text-slate-900">순백 GPU 누끼</span>
                <span className="font-bold text-emerald-700">크레딧 0원</span>
              </div>
              <div className="aspect-[4/5] rounded-xl bg-white border border-slate-200 overflow-hidden p-2">
                <img
                  src="/landing/vintage-nukki.jpg"
                  alt="순백 배경 GPU 누끼 완료 상품 이미지"
                  loading="lazy"
                  className="w-full h-full object-contain"
                />
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3.5 border-t border-slate-100 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold">
              <Scissors className="w-3.5 h-3.5 shrink-0" />
              <span>크레딧 0원 · 무제한 무료</span>
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold">
              <Layers className="w-3.5 h-3.5 shrink-0 text-slate-500" />
              <span>8부위 디테일컷 2단 자동 합본</span>
            </span>
          </div>
        </div>
      )}

      {/* 탭 3: AI 분석 · 시세 · 5채널 전송 */}
      {activeTab === 'analyze' && (
        <div className="p-4 sm:p-5 space-y-4">
          {/* 상단 상품 정보 추출 결과 */}
          <div className="flex items-start gap-3.5">
            <div className="w-20 h-24 rounded-xl bg-white border border-slate-200 p-1.5 shrink-0 overflow-hidden">
              <img
                src="/landing/vintage-nukki.jpg"
                alt="AI 상품 분석 썸네일"
                loading="lazy"
                className="w-full h-full object-contain"
              />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="text-[11px] font-bold text-emerald-700">
                아우터 &gt; 워크자켓 · 품번 J97 MOS
              </div>
              <div className="text-sm font-extrabold text-slate-900 leading-snug">
                칼하트 디트로이트 워크 자켓 J97 모스그린 L
              </div>
              <div className="text-xs text-slate-500">
                케어라벨 추출: 겉감 면 100% · 블랭킷 안감 · 권장 105
              </div>
            </div>
          </div>

          {/* 중단 3단계 추천 시세 */}
          <div className="pt-3.5 border-t border-slate-100">
            <div className="text-[11px] font-bold text-slate-500 mb-2">
              유사 매물 기반 3단계 추천 시세
            </div>
            <div className="grid grid-cols-3 gap-2 tabular-nums">
              <div className="py-2.5 px-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500 font-medium">빠른판매가</div>
                <div className="mt-0.5 text-sm font-extrabold text-slate-800">148,000원</div>
              </div>
              <div className="py-2.5 px-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                <div className="text-[11px] text-emerald-700 font-bold">추천판매가</div>
                <div className="mt-0.5 text-sm font-extrabold text-emerald-800">175,000원</div>
              </div>
              <div className="py-2.5 px-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500 font-medium">프리미엄가</div>
                <div className="mt-0.5 text-sm font-extrabold text-slate-800">205,000원</div>
              </div>
            </div>
          </div>

          {/* 하단 5대 마켓 전송 완료 상태 */}
          <div className="pt-3.5 border-t border-slate-100">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-bold text-slate-500">5대 마켓 일괄 전송 상태</span>
              <span className="text-[11px] font-bold text-emerald-700">5 / 5 완료</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {SYNCED_CHANNELS.map((ch) => (
                <div
                  key={ch.name}
                  className="px-2.5 py-2 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-1.5 text-xs"
                >
                  <span className="font-bold text-slate-800 truncate">{ch.name}</span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 shrink-0">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="hidden sm:inline">{ch.meta}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
