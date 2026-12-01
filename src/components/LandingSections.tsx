import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Camera,
  Check,
  Download,
  Laptop,
  Monitor,
  RefreshCw,
  ScanSearch,
  Scissors,
  Smartphone,
  X,
} from 'lucide-react';
import { BRAND_NAME } from '../../shared/types';

interface LandingSectionsProps {
  onOpenAuth: () => void;
}

const SUPPORTED_CHANNELS = [
  { name: '구제로', note: '실시간 연동' },
  { name: '번개장터', note: '자동 전송 · 엑셀' },
  { name: '중고나라', note: 'PC 헬퍼 연동' },
  { name: '후르츠패밀리', note: 'PC 헬퍼 연동' },
  { name: '차란', note: 'PC 헬퍼 연동' },
  { name: '스마트스토어', note: '대량 엑셀' },
  { name: '카페24', note: '대량 엑셀' },
  { name: '5대 택배사', note: 'CJ · 한진 · 롯데 · 우체국 · 로젠' },
];

const WORKFLOW_STEPS = [
  {
    step: '01',
    title: '대량 촬영 · AI 자동 그룹핑',
    summary: '수십 벌을 한 번에 올려도 정면·브랜드택·케어라벨 기준으로 옷마다 자동 분류합니다.',
    points: [
      '정면·뒷면·택·케어라벨 자동 묶음',
      '스마트폰 QR 웹앱으로 현장 촬영 즉시 전송',
    ],
    icon: Camera,
  },
  {
    step: '02',
    title: '무료 GPU 누끼 · 8부위 디테일컷 · AI 착샷',
    summary: '크레딧 0원 GPU 누끼와 2단 디테일 합본, 스타일 프리셋 기반 모델 착샷을 생성합니다.',
    points: [
      '순백 GPU 배경 제거 무제한 무료 (크레딧 0원)',
      '나노바나나 스타일 프리셋 및 생성 이력 비교 관리',
    ],
    icon: Scissors,
  },
  {
    step: '03',
    title: '케어라벨 품번 인식 · 2단계 추천 시세',
    summary: '라벨에서 브랜드·품번·소재를 읽고 유사 매물 분석으로 3단계 판매가를 제안합니다.',
    points: [
      '품번·원단 혼용률·권장 사이즈 자동 추출',
      'Cloud Vision 유사 매물 기반 빠른·추천·프리미엄 시세',
    ],
    icon: ScanSearch,
  },
  {
    step: '04',
    title: '5대 마켓 일괄 업로드 · 판매정리 · 자동 순환',
    summary: '한 번 등록으로 5대 마켓에 전송하고, 팔린 상품 정리와 매일 상단업까지 자동화합니다.',
    points: [
      '판매완료 시 타 마켓 원클릭 일괄 삭제 (품절 방어)',
      '매일 상단업 · 장기 미판매 자동 재업로드 스케줄러',
    ],
    icon: RefreshCw,
  },
];

const COMPARISON_ROWS = [
  {
    category: '사진 분류',
    manual: '폴더 생성 후 옷마다 수동 드래그 분류 (벌당 2~3분)',
    gujefit: '대량 업로드 즉시 정면·택·라벨 기준 자동 그룹핑',
  },
  {
    category: '배경 누끼 · 디테일컷',
    manual: '포토샵·유료 누끼 툴 개별 편집 및 상세 합본 제작',
    gujefit: 'GPU 누끼 크레딧 0원 무제한 + 8부위 2단 자동 합본',
  },
  {
    category: '모델 착샷',
    manual: '마네킹·모델 직접 착장 촬영 및 조명 보정 반복',
    gujefit: '실측 비례 반영 AI 모델 착샷 및 프리셋 이력 관리',
  },
  {
    category: '시세 · 설명 작성',
    manual: '마켓마다 유사 매물 검색 후 상품명·실측·소재 수기 입력',
    gujefit: '케어라벨 자동 인식 + 3단계 추천 시세 · 설명문 자동 생성',
  },
  {
    category: '5대 마켓 등록 · 판매 정리',
    manual: '채널별 반복 등록, 타 채널 판매 시 일일이 수동 삭제',
    gujefit: '구제로·번장·중고나라·후르츠·차란 일괄 전송 및 원클릭 정리',
  },
  {
    category: '상단업 · 택배 운송장',
    manual: '매일 수동 끌어올리기 및 택배사별 엑셀 수작업 편집',
    gujefit: '상단업·재업로드 자동 순환 + 5대 택배사 합포장 엑셀 출력',
  },
];

export function LandingSections({ onOpenAuth }: LandingSectionsProps) {
  return (
    <>
      {/* 1. 지원 채널 · 생태계 바 */}
      <section id="channels" className="bg-white border-y border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-6">
            <div>
              <p className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                SUPPORTED CHANNELS &amp; LOGISTICS
              </p>
              <h2 className="mt-1 text-lg sm:text-xl font-extrabold text-slate-900 tracking-tight">
                빈티지 셀러가 쓰는 주요 마켓과 5대 택배사를 한 번에 연결합니다
              </h2>
            </div>
            <p className="text-xs text-slate-500">실시간 연동 · PC 헬퍼 자동화 · 대량 엑셀 지원</p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {SUPPORTED_CHANNELS.map((item) => (
              <div
                key={item.name}
                className="px-3.5 py-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col justify-between gap-1"
              >
                <span className="text-sm font-extrabold text-slate-900">{item.name}</span>
                <span className="text-xs text-slate-500">{item.note}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 2. 4단계 자동화 워크플로우 */}
      <section id="workflow" className="py-16 sm:py-20 bg-slate-50">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold tracking-wider text-emerald-700 uppercase">
              4-STEP AUTOMATION WORKFLOW
            </p>
            <h2 className="mt-2 text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              촬영부터 5대 마켓 판매 정리까지 4단계 자동화
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              매장 직원이 바뀌어도 동일한 품질로 대량 등록할 수 있는 표준 공정입니다.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 md:grid-cols-2 gap-5">
            {WORKFLOW_STEPS.map((item) => {
              const Icon = item.icon;
              return (
                <article
                  key={item.step}
                  className="bg-white rounded-2xl border border-slate-200 p-6 shadow-2xs flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-extrabold tracking-wider text-emerald-700 tabular-nums">
                        STEP {item.step}
                      </span>
                      <div className="w-9 h-9 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-center text-slate-700 shrink-0">
                        <Icon className="w-4 h-4" />
                      </div>
                    </div>
                    <h3 className="mt-4 text-lg font-extrabold text-slate-900 tracking-tight">
                      {item.title}
                    </h3>
                    <p className="mt-2 text-sm text-slate-600 leading-relaxed">{item.summary}</p>
                  </div>

                  <ul className="mt-5 pt-4 border-t border-slate-100 space-y-2">
                    {item.points.map((point) => (
                      <li
                        key={point}
                        className="flex items-start gap-2 text-xs font-medium text-slate-700"
                      >
                        <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <span>{point}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* 3. 수기 등록 vs 구제핏 비교 섹션 (다크 슬레이트 대비 영역) */}
      <section id="compare" className="py-16 sm:py-20 bg-slate-900 text-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold tracking-wider text-emerald-400 uppercase">
                BEFORE &amp; AFTER
              </p>
              <h2 className="mt-2 text-2xl sm:text-3xl font-extrabold tracking-tight">
                벌당 15~20분 걸리던 반복 작업, 1분 이내로 단축
              </h2>
              <p className="mt-2 text-sm text-slate-300">
                하루 50벌 등록 기준, 매일 12시간 이상 소모되던 단순 수작업을 자동화합니다.
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs tabular-nums">
              <div className="px-3.5 py-2.5 rounded-xl bg-slate-800 border border-slate-700">
                <div className="text-slate-400">기존 수기 등록</div>
                <div className="mt-0.5 text-base font-extrabold text-slate-200">벌당 15~20분</div>
              </div>
              <div className="px-3.5 py-2.5 rounded-xl bg-slate-800 border border-emerald-500/40">
                <div className="text-emerald-400 font-semibold">구제핏 자동화</div>
                <div className="mt-0.5 text-base font-extrabold text-white">벌당 1분 이내</div>
              </div>
            </div>
          </div>

          <div className="mt-10 rounded-2xl border border-slate-800 bg-slate-950/60 overflow-hidden">
            {/* 데스크톱 컬럼 헤더 */}
            <div className="hidden md:grid md:grid-cols-12 border-b border-slate-800 bg-slate-800/50 text-xs font-bold">
              <div className="md:col-span-3 px-5 py-3.5 text-slate-300">작업 항목</div>
              <div className="md:col-span-4 px-5 py-3.5 text-slate-400">
                기존 수기 작업 (1벌 15~20분)
              </div>
              <div className="md:col-span-5 px-5 py-3.5 text-emerald-400">
                구제핏 자동화 (1분 이내)
              </div>
            </div>

            <div className="divide-y divide-slate-800">
              {COMPARISON_ROWS.map((row) => (
                <div
                  key={row.category}
                  className="grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-0 px-4 sm:px-5 py-4 items-center"
                >
                  <div className="md:col-span-3 text-sm font-extrabold text-white">
                    {row.category}
                  </div>
                  <div className="md:col-span-4 md:px-5 flex items-start gap-2 text-xs sm:text-sm text-slate-400">
                    <X className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <span>{row.manual}</span>
                  </div>
                  <div className="md:col-span-5 md:px-5 flex items-start gap-2 text-xs sm:text-sm font-semibold text-slate-100">
                    <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{row.gujefit}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 4. 3종 디바이스 생태계 */}
      <section id="devices" className="py-16 sm:py-20 bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold tracking-wider text-emerald-700 uppercase">
              MULTI-DEVICE ECOSYSTEM
            </p>
            <h2 className="mt-2 text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              촬영 현장부터 매장 PC까지 3종 환경 실시간 동기화
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              사장님과 직원이 각자 기기에서 작업해도 하나의 상품 목록으로 즉시 합쳐집니다.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-5">
            {/* 1) PC 클라우드 스튜디오 */}
            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-6 flex flex-col justify-between">
              <div>
                <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-800">
                  <Monitor className="w-5 h-5" />
                </div>
                <h3 className="mt-4 text-base font-extrabold text-slate-900">
                  PC 클라우드 스튜디오
                </h3>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  별도 설치 없이 브라우저에서 AI 분석 결과를 일괄 검수하고, 모델 착샷·가격·엑셀 출력을 처리합니다.
                </p>
              </div>
              <div className="mt-6 pt-4 border-t border-slate-200 text-xs font-semibold text-slate-500">
                웹 브라우저 즉시 실행 · 직원 공용 계정 지원
              </div>
            </div>

            {/* 2) 매장 PC 헬퍼 */}
            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-6 flex flex-col justify-between">
              <div>
                <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-800">
                  <Laptop className="w-5 h-5" />
                </div>
                <h3 className="mt-4 text-base font-extrabold text-slate-900">매장 PC 헬퍼</h3>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  Windows 트레이에 상주하며 번개장터·중고나라·후르츠패밀리·차란 등록과 상단업·판매 정리를 자동 실행합니다.
                </p>
              </div>
              <div className="mt-6 pt-4 border-t border-slate-200 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500">Windows 트레이 상주</span>
                <Link
                  to="/download"
                  className="min-h-10 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>설치 페이지</span>
                </Link>
              </div>
            </div>

            {/* 3) 스마트폰 QR 웹앱 (/m) */}
            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-6 flex flex-col justify-between">
              <div>
                <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-800">
                  <Smartphone className="w-5 h-5" />
                </div>
                <h3 className="mt-4 text-base font-extrabold text-slate-900">
                  스마트폰 QR 웹앱 (/m)
                </h3>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  스토어 앱 설치 없이 QR 스캔 한 번으로 페어링해, 행거·바닥 촬영 즉시 클라우드로 업로드합니다.
                </p>
              </div>
              <div className="mt-6 pt-4 border-t border-slate-200 text-xs font-semibold text-slate-500">
                iOS · Android 모바일 브라우저 즉시 연동
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 5. 최종 CTA 섹션 */}
      <section className="py-16 bg-slate-50 border-t border-slate-200">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="bg-white rounded-2xl border border-slate-200 p-8 sm:p-10 text-center shadow-2xs">
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              지금 바로 매장 옷 1벌부터 테스트해 보세요
            </h2>
            <p className="mt-2.5 text-sm text-slate-600 max-w-xl mx-auto">
              카카오로 1초 만에 시작하면 무료 체험 크레딧이 즉시 지급됩니다. GPU 누끼는 별도 차감 없이 무제한 무료입니다.
            </p>
            <div className="mt-7 flex flex-col sm:flex-row items-center justify-center gap-3">
              <button
                type="button"
                onClick={onOpenAuth}
                className="w-full sm:w-auto min-h-12 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap shadow-2xs transition cursor-pointer"
              >
                <span>무료로 시작하기</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>
              <Link
                to="/download"
                className="w-full sm:w-auto min-h-12 px-6 py-3 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap transition"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>PC 헬퍼 다운로드</span>
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* 푸터 */}
      <footer className="bg-white border-t border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-5">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-slate-900 text-white flex items-center justify-center font-black text-xs shrink-0">
                G
              </div>
              <div className="text-sm font-extrabold text-slate-900">
                {BRAND_NAME} (GUJEFIT)
              </div>
            </div>

            <nav
              aria-label="푸터 링크"
              className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-semibold text-slate-600"
            >
              <a href="#features" className="hover:text-slate-900 transition">
                핵심 기능
              </a>
              <a href="#channels" className="hover:text-slate-900 transition">
                지원 채널
              </a>
              <a href="#workflow" className="hover:text-slate-900 transition">
                작업 흐름
              </a>
              <a href="#compare" className="hover:text-slate-900 transition">
                효과 비교
              </a>
              <Link to="/download" className="hover:text-slate-900 transition">
                PC 헬퍼 다운로드
              </Link>
              <Link to="/login" className="hover:text-slate-900 transition">
                로그인
              </Link>
            </nav>
          </div>

          <div className="pt-4 border-t border-slate-100 space-y-1.5 text-xs text-slate-500">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>상호명: 드림잇(DREAM IT)</span>
              <span className="text-slate-300">|</span>
              <span>대표자: 김지현</span>
              <span className="text-slate-300">|</span>
              <span className="tabular-nums">사업자등록번호: 201-29-70605</span>
              <span className="text-slate-300">|</span>
              <span>
                문의:{' '}
                <a
                  href="mailto:youini07@gmail.com"
                  className="text-slate-600 hover:text-slate-900 underline underline-offset-2 transition"
                >
                  youini07@gmail.com
                </a>
              </span>
            </div>
            <div className="text-[11px] text-slate-400">
              © 2026 드림잇(DREAM IT) · {BRAND_NAME} (GUJEFIT). All rights reserved.
            </div>
          </div>
        </div>
      </footer>
    </>
  );
}
