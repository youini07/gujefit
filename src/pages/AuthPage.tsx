import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  ScanSearch,
  Smartphone,
  FileSpreadsheet,
  Truck,
} from 'lucide-react';
import { BRAND_NAME, type UserProfile } from '../../shared/types';
import { AuthFormCard } from '../components/AuthFormCard';

interface AuthPageProps {
  onAuthenticated: (user: UserProfile) => void;
}

export function AuthPage({ onAuthenticated }: AuthPageProps) {
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* 좌측 서비스 소개 영역 */}
      <div className="lg:w-1/2 bg-slate-900 text-white p-8 lg:p-16 flex flex-col justify-between">
        <div>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 min-h-10 text-xs font-bold text-slate-300 hover:text-white transition"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span>홈으로</span>
          </Link>

          <p className="mt-6 text-xs font-bold tracking-wider text-emerald-400 uppercase">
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
        <AuthFormCard mode="page" onAuthenticated={onAuthenticated} />
      </div>
    </div>
  );
}
