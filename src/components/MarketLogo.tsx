import React, { useState } from 'react';

/**
 * 구제핏에서 지원하는 오픈마켓·판매채널의 공식 로고 식별 키입니다.
 * 외부 URL 런타임 핫링크(차단·지연 위험)를 피하고 public/market-logos/ 정적 에셋만 참조합니다.
 */
export type MarketLogoKey =
  | 'gujero'
  | 'smartstore'
  | 'bunjang'
  | 'joongna'
  | 'fruits'
  | 'charan'
  | 'cafe24'
  | 'daangn'
  | 'instagram';

export interface MarketLogoMeta {
  /** public/market-logos/ 내 정적 경로 */
  src: string;
  /** 전체 마켓명 (툴팁·접근성 alt 용) */
  label: string;
  /** PC 콤팩트 버튼용 축약명 */
  shortLabel: string;
  /** 모바일 6~7열 균등 그리드용 2글자 초축약명 */
  microLabel: string;
  /** 이미지 로드 실패 시 표시할 중립 1글자 이니셜 */
  fallbackText: string;
}

export const MARKET_LOGO_META: Record<MarketLogoKey, MarketLogoMeta> = {
  gujero: {
    src: '/market-logos/gujero.jpg',
    label: '구제로',
    shortLabel: '구제로',
    microLabel: '구제',
    fallbackText: '구',
  },
  smartstore: {
    src: '/market-logos/smartstore.png',
    label: '스마트스토어',
    shortLabel: '스스',
    microLabel: '스스',
    fallbackText: '스',
  },
  bunjang: {
    src: '/market-logos/bunjang.jpg',
    label: '번개장터',
    shortLabel: '번장',
    microLabel: '번장',
    fallbackText: '번',
  },
  joongna: {
    src: '/market-logos/joongna.jpg',
    label: '중고나라',
    shortLabel: '중고',
    microLabel: '중고',
    fallbackText: '중',
  },
  fruits: {
    src: '/market-logos/fruits.jpg',
    label: '후르츠',
    shortLabel: '후르츠',
    microLabel: '후르',
    fallbackText: '후',
  },
  charan: {
    src: '/market-logos/charan.jpg',
    label: '차란',
    shortLabel: '차란',
    microLabel: '차란',
    fallbackText: '차',
  },
  cafe24: {
    src: '/market-logos/cafe24.jpg',
    label: '카페24',
    shortLabel: '카페24',
    microLabel: '카페',
    fallbackText: '카',
  },
  daangn: {
    src: '/market-logos/daangn.jpg',
    label: '당근',
    shortLabel: '당근',
    microLabel: '당근',
    fallbackText: '당',
  },
  instagram: {
    src: '/market-logos/instagram.jpg',
    label: '인스타그램',
    shortLabel: '인스타',
    microLabel: '인스',
    fallbackText: '인',
  },
};

export type MarketLogoSize = '2xs' | 'xs' | 'sm' | 'md' | 'lg';

const SIZE_CLASS: Record<MarketLogoSize, string> = {
  '2xs': 'w-3.5 h-3.5 rounded-[4px] text-[9px]',
  xs: 'w-4 h-4 rounded-[4px] text-[10px]',
  sm: 'w-5 h-5 rounded-[5px] text-[10px]',
  md: 'w-6 h-6 rounded-md text-[11px]',
  lg: 'w-7 h-7 rounded-lg text-xs',
};

export interface MarketLogoProps {
  market: MarketLogoKey;
  size?: MarketLogoSize;
  /** 미선택·미등록 상태일 때 은은하게 톤을 낮춰 ON/OFF 시인성을 높입니다. */
  dimmed?: boolean;
  className?: string;
}

/**
 * 오픈마켓 공식 정사각형 로고 컴포넌트입니다.
 * 라이트(PC 스튜디오)와 다크(모바일 /m) 표면 모두에서 경계가 선명하도록 흰 배경과 얇은 보더를 유지하며,
 * 이미지 로드 실패 시 깨진 아이콘 대신 깔끔한 중립 배지로 폴백합니다.
 */
export const MarketLogo: React.FC<MarketLogoProps> = ({
  market,
  size = 'xs',
  dimmed = false,
  className = '',
}) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const meta = MARKET_LOGO_META[market];
  const sizeClass = SIZE_CLASS[size];
  const dimClass = dimmed ? 'opacity-45 grayscale' : '';
  const isFailed = !meta || failedSrc === meta.src;

  if (isFailed) {
    return (
      <span
        aria-hidden="true"
        className={`inline-flex items-center justify-center shrink-0 bg-slate-100 text-slate-600 border border-slate-200 font-bold leading-none select-none ${sizeClass} ${dimClass} ${className}`}
      >
        {meta?.fallbackText || '?'}
      </span>
    );
  }

  return (
    <img
      src={meta.src}
      alt={meta.label}
      loading="eager"
      decoding="async"
      draggable={false}
      onError={() => meta && setFailedSrc(meta.src)}
      className={`inline-block shrink-0 object-cover bg-white border border-slate-200/80 select-none ${sizeClass} ${dimClass} ${className}`}
    />
  );
};
