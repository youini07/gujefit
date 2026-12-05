import { useMemo, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import type { SalesTrendPoint } from '../../shared/salesStats';

interface SalesTrendChartProps {
  points: SalesTrendPoint[];
  granularity: 'day' | 'month';
  selectedMarketLabel?: string;
}

type TrendMetric = 'revenue' | 'count';

/** Y축 공간이 좁은 360px 모바일에서도 숫자가 겹치지 않도록 원화 단위를 간결하게 축약합니다. */
function formatAxisValue(value: number, metric: TrendMetric): string {
  if (metric === 'count') {
    return `${Math.round(value).toLocaleString()}건`;
  }
  if (value >= 100_000_000) {
    return `${(value / 100_000_000).toFixed(1).replace(/\.0$/, '')}억`;
  }
  if (value >= 10_000) {
    return `${Math.round(value / 10_000).toLocaleString()}만`;
  }
  return `${Math.round(value).toLocaleString()}원`;
}

/**
 * 기간별 순매출 · 판매량 막대 추이 차트
 * - 툴팁 팝업이 모바일·좌우 경계에서 잘리지 않도록 선택/호버 수치를 차트 상단 인라인 요약 바에 고정 표시합니다.
 * - 일별 막대가 많을 때 바깥 페이지 가로 스크롤이 생기지 않도록 차트 트랙 내부에만 overflow-x-auto를 격리합니다.
 */
export function SalesTrendChart({
  points,
  granularity,
  selectedMarketLabel,
}: SalesTrendChartProps) {
  const [metric, setMetric] = useState<TrendMetric>('revenue');
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const safeActiveIndex =
    activeIndex !== null && activeIndex >= 0 && activeIndex < points.length ? activeIndex : null;

  const { hasAnyData, maxValue, peakPoint } = useMemo(() => {
    let highest = 0;
    let peak: SalesTrendPoint | null = null;
    let nonZero = false;

    for (const point of points) {
      if (point.netRevenue > 0 || point.orderCount > 0) {
        nonZero = true;
      }
      const val = metric === 'revenue' ? point.netRevenue : point.orderCount;
      if (val > highest) {
        highest = val;
        peak = point;
      }
    }

    return {
      hasAnyData: nonZero,
      maxValue: highest,
      peakPoint: peak,
    };
  }, [points, metric]);

  const activePoint = safeActiveIndex !== null ? points[safeActiveIndex] : null;
  const focusedPoint = activePoint ?? peakPoint;

  // X축 라벨이 서로 겹치지 않도록 포인트 개수에 비례해 표시 간격을 자동 조절합니다.
  const labelStep =
    points.length <= 8
      ? 1
      : points.length <= 16
        ? 2
        : points.length <= 31
          ? 5
          : Math.ceil(points.length / 6);

  const trackMinWidth = points.length > 12 ? `${points.length * 20}px` : undefined;

  return (
    <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs flex flex-col min-w-0">
      {/* 차트 상단 헤더 및 지표 전환 토글 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <h3 className="text-sm sm:text-base font-extrabold text-slate-900 whitespace-nowrap">
            매출 · 판매 추이
          </h3>
          <span className="px-1.5 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-600 whitespace-nowrap shrink-0">
            {granularity === 'month' ? '월별' : '일별'}
          </span>
          {selectedMarketLabel && (
            <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-700 whitespace-nowrap shrink-0">
              {selectedMarketLabel}
            </span>
          )}
        </div>

        <div
          role="group"
          aria-label="추이 지표 선택"
          className="inline-flex items-center p-0.5 rounded-xl bg-slate-100 border border-slate-200 gap-0.5 shrink-0"
        >
          <button
            type="button"
            onClick={() => setMetric('revenue')}
            className={`min-h-8 px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
              metric === 'revenue'
                ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/80'
                : 'text-slate-600 hover:text-slate-900 border border-transparent'
            }`}
          >
            매출액
          </button>
          <button
            type="button"
            onClick={() => setMetric('count')}
            className={`min-h-8 px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
              metric === 'count'
                ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/80'
                : 'text-slate-600 hover:text-slate-900 border border-transparent'
            }`}
          >
            판매량
          </button>
        </div>
      </div>

      {/* 상단 인라인 상세 바: 호버/탭 막대 수치를 잘림 없이 고정 표시 */}
      <div className="mt-3 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs min-h-9">
        {hasAnyData && focusedPoint ? (
          <>
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[11px] font-bold text-slate-500 whitespace-nowrap shrink-0">
                {activePoint ? '선택 구간' : '최고 실적'}
              </span>
              <span className="font-extrabold text-slate-900 tabular-nums whitespace-nowrap">
                {focusedPoint.label}
              </span>
            </div>
            <div className="flex items-center gap-3 tabular-nums whitespace-nowrap">
              <span className="font-extrabold text-emerald-700">
                순매출 {focusedPoint.netRevenue.toLocaleString()}원
              </span>
              <span className="font-bold text-slate-600">
                판매 {focusedPoint.orderCount.toLocaleString()}건
              </span>
            </div>
          </>
        ) : (
          <span className="text-slate-500 font-medium">
            기간 내 확정 판매 데이터가 등록되면 추이가 자동 표시됩니다.
          </span>
        )}
      </div>

      {/* 본문: 빈 상태 또는 반응형 막대 차트 */}
      {!hasAnyData ? (
        <div className="mt-4 h-48 sm:h-52 flex flex-col items-center justify-center text-center px-4 border-t border-slate-100">
          <BarChart3 className="w-7 h-7 text-slate-300 shrink-0" />
          <p className="mt-2 text-xs sm:text-sm font-bold text-slate-600">
            선택한 기간의 판매 추이 데이터가 없습니다.
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            조회 기간을 넓히거나 마켓 필터를 해제해 확인하세요.
          </p>
        </div>
      ) : (
        <div
          className="mt-4 flex items-stretch gap-2 min-w-0"
          onPointerLeave={(e) => {
            if (e.pointerType === 'mouse') setActiveIndex(null);
          }}
        >
          {/* 좌측 Y축 눈금 */}
          <div className="w-11 sm:w-12 pb-6 flex flex-col justify-between text-right text-[10px] font-semibold text-slate-400 tabular-nums shrink-0 select-none">
            <span>{formatAxisValue(maxValue, metric)}</span>
            <span>{formatAxisValue(maxValue / 2, metric)}</span>
            <span>0</span>
          </div>

          {/* 우측 막대 스크롤 격리 영역 */}
          <div className="flex-1 min-w-0 overflow-x-auto pb-1">
            <div style={{ minWidth: trackMinWidth }}>
              <div className="relative h-44 sm:h-48 flex items-end gap-1 border-b border-slate-200 px-0.5">
                {/* 수평 가이드라인 */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 flex flex-col justify-between"
                >
                  <div className="border-t border-dashed border-slate-100 w-full" />
                  <div className="border-t border-dashed border-slate-100 w-full" />
                  <div className="w-full" />
                </div>

                {points.map((point, idx) => {
                  const val = metric === 'revenue' ? point.netRevenue : point.orderCount;
                  const isActive = safeActiveIndex === idx;
                  const heightPct =
                    val > 0 && maxValue > 0 ? Math.max(4, Math.round((val / maxValue) * 100)) : 0;

                  return (
                    <button
                      key={point.bucketKey}
                      type="button"
                      onPointerEnter={(e) => {
                        if (e.pointerType === 'mouse') setActiveIndex(idx);
                      }}
                      onFocus={() => setActiveIndex(idx)}
                      onClick={() => setActiveIndex((prev) => (prev === idx ? null : idx))}
                      aria-label={`${point.label} 순매출 ${point.netRevenue.toLocaleString()}원, 판매 ${point.orderCount.toLocaleString()}건`}
                      className="relative z-10 flex-1 min-w-0 h-full flex flex-col items-center justify-end group cursor-pointer focus:outline-none whitespace-nowrap shrink-0"
                    >
                      {val > 0 ? (
                        <span
                          style={{ height: `${heightPct}%` }}
                          className={`w-full max-w-[26px] rounded-t-md transition-all duration-150 ${
                            isActive
                              ? 'bg-emerald-700 ring-2 ring-emerald-600/20'
                              : 'bg-emerald-600 group-hover:bg-emerald-700'
                          }`}
                        />
                      ) : (
                        <span
                          className={`w-full max-w-[26px] h-[3px] rounded-full transition-colors ${
                            isActive
                              ? 'bg-slate-400'
                              : 'bg-slate-200 group-hover:bg-slate-300'
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              {/* X축 날짜 라벨 */}
              <div className="mt-1.5 h-4 flex items-center gap-1 px-0.5 select-none">
                {points.map((point, idx) => {
                  const isActive = safeActiveIndex === idx;
                  const isLast = idx === points.length - 1;
                  const showLabel =
                    isActive ||
                    idx === 0 ||
                    isLast ||
                    (idx % labelStep === 0 && points.length - 1 - idx >= Math.ceil(labelStep / 2));

                  return (
                    <div
                      key={`${point.bucketKey}-label`}
                      className="flex-1 min-w-0 text-center overflow-visible"
                    >
                      {showLabel && (
                        <span
                          className={`inline-block text-[10px] tabular-nums whitespace-nowrap ${
                            isActive ? 'font-extrabold text-emerald-700' : 'font-medium text-slate-400'
                          }`}
                        >
                          {point.label}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
