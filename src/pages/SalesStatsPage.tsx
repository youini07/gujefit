import { useMemo, useState, type ReactNode } from 'react';
import {
  Award,
  Calendar,
  ChevronDown,
  ChevronUp,
  Download,
  Layers,
  Package,
  Receipt,
  RefreshCw,
  ShoppingBag,
  Store,
  Tag,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { apiDownloadFile } from '../lib/api';
import { parseSafeKrwInteger } from '../../shared/priceUtils';
import {
  computeSalesAnalytics,
  resolveSalesPeriodRange,
  type MarketSalesRow,
  type SalesMarketKey,
  type SalesPeriodPreset,
} from '../../shared/salesStats';
import type { ProductItem, ShippingOrderItem } from '../../shared/types';
import { MARKET_LOGO_META, MarketLogo, type MarketLogoKey } from '../components/MarketLogo';
import { SalesTrendChart } from '../components/SalesTrendChart';
import { useToast } from '../components/ToastContext';

interface SalesStatsPageProps {
  orders: ShippingOrderItem[];
  products: ProductItem[];
  onRefresh: () => void;
}

const PERIOD_PRESETS: Array<{ key: Exclude<SalesPeriodPreset, 'custom'>; label: string }> = [
  { key: 'today', label: '오늘' },
  { key: '7d', label: '7일' },
  { key: '30d', label: '30일' },
  { key: 'this_month', label: '이번 달' },
  { key: 'last_month', label: '지난 달' },
  { key: 'this_year', label: '올해' },
  { key: 'all', label: '전체' },
];

const DEFAULT_ORDER_VISIBLE_LIMIT = 50;

function asMarketLogoKey(key?: string): MarketLogoKey | null {
  if (!key) return null;
  return key in MARKET_LOGO_META ? (key as MarketLogoKey) : null;
}

function getFallbackMarketLabel(key: SalesMarketKey): string {
  const logoKey = asMarketLogoKey(key);
  return logoKey ? MARKET_LOGO_META[logoKey].label : '오프라인·기타';
}

function formatCompactKrw(value: number): string {
  if (value >= 100_000_000) {
    return `${(value / 100_000_000).toFixed(1).replace(/\.0$/, '')}억원`;
  }
  if (value >= 10_000) {
    return `${Math.round(value / 10_000).toLocaleString()}만원`;
  }
  return `${Math.round(value).toLocaleString()}원`;
}

/** 마켓 공식 로고가 없는 기타 채널은 중립 Store 아이콘 배지로 일관되게 폴백합니다. */
function MarketBadgeIcon({
  logoKey,
  size = 'sm',
}: {
  logoKey?: string;
  size?: '2xs' | 'xs' | 'sm' | 'md';
}) {
  const validKey = asMarketLogoKey(logoKey);
  if (validKey) {
    return <MarketLogo market={validKey} size={size} />;
  }
  const boxClass =
    size === '2xs'
      ? 'w-3.5 h-3.5'
      : size === 'xs'
        ? 'w-4 h-4'
        : size === 'md'
          ? 'w-6 h-6'
          : 'w-5 h-5';
  const iconClass = size === '2xs' || size === 'xs' ? 'w-2.5 h-2.5' : 'w-3.5 h-3.5';
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center rounded-[5px] bg-slate-100 border border-slate-200 text-slate-500 shrink-0 ${boxClass}`}
    >
      <Store className={iconClass} />
    </span>
  );
}

function OrderStatusBadge({ status }: { status: ShippingOrderItem['shippingStatus'] }) {
  if (status === 'canceled') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-rose-50 border border-rose-200 text-[11px] font-bold text-rose-700 whitespace-nowrap shrink-0">
        취소·환불
      </span>
    );
  }
  if (status === 'shipped') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-700 whitespace-nowrap shrink-0">
        발송완료
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-[11px] font-bold text-amber-700 whitespace-nowrap shrink-0">
      발송대기
    </span>
  );
}

/** 브랜드 · 카테고리 상위 5개 순위 공통 카드 (중첩 박스 없이 얇은 구분선과 점유율 바로 구성) */
function RankingTopFiveCard(props: {
  title: string;
  icon: ReactNode;
  items: Array<{ name: string; orderCount: number; netRevenue: number; sharePct: number }>;
  emptyText: string;
}) {
  const topFive = props.items.slice(0, 5);

  return (
    <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs min-w-0">
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-slate-400 shrink-0">{props.icon}</span>
          <h3 className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
            {props.title}
          </h3>
        </div>
        <span className="text-[11px] font-semibold text-slate-400 whitespace-nowrap shrink-0">
          순매출 기준
        </span>
      </div>

      {topFive.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-400 font-medium">{props.emptyText}</div>
      ) : (
        <ol className="mt-3 space-y-3">
          {topFive.map((item, idx) => {
            const barWidth =
              item.netRevenue > 0 ? Math.min(100, Math.max(3, item.sharePct)) : 0;
            return (
              <li key={`${item.name}-${idx}`} className="space-y-1.5 min-w-0">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-4 text-center font-extrabold tabular-nums shrink-0 ${
                        idx === 0 ? 'text-emerald-700' : 'text-slate-400'
                      }`}
                    >
                      {idx + 1}
                    </span>
                    <span className="font-bold text-slate-800 truncate">{item.name}</span>
                  </div>
                  <div className="flex items-center gap-2 tabular-nums whitespace-nowrap shrink-0">
                    <span className="text-slate-500 font-semibold">
                      {item.orderCount.toLocaleString()}건
                    </span>
                    <span className="font-extrabold text-slate-900">
                      {item.netRevenue.toLocaleString()}원
                    </span>
                    <span className="w-10 text-right text-[11px] font-semibold text-slate-400">
                      {item.sharePct.toFixed(1)}%
                    </span>
                  </div>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                  <div
                    style={{ width: `${barWidth}%` }}
                    className="h-full rounded-full bg-emerald-600 transition-all duration-200"
                  />
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export function SalesStatsPage({ orders, products, onRefresh }: SalesStatsPageProps) {
  const toast = useToast();
  const [preset, setPreset] = useState<SalesPeriodPreset>('30d');
  const [customRange, setCustomRange] = useState<{ startDate: string; endDate: string }>(() =>
    resolveSalesPeriodRange('30d')
  );
  const [selectedMarketKey, setSelectedMarketKey] = useState<'all' | SalesMarketKey>('all');
  const [showAllOrders, setShowAllOrders] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const effectiveRange = useMemo(
    () =>
      preset === 'custom'
        ? resolveSalesPeriodRange('custom', customRange)
        : resolveSalesPeriodRange(preset),
    [preset, customRange]
  );

  const analytics = useMemo(
    () =>
      computeSalesAnalytics({
        orders,
        products,
        startDate: effectiveRange.startDate,
        endDate: effectiveRange.endDate,
        marketKey: selectedMarketKey,
      }),
    [orders, products, effectiveRange.startDate, effectiveRange.endDate, selectedMarketKey]
  );

  const selectedMarketLabel = useMemo(() => {
    if (selectedMarketKey === 'all') return '';
    const matched = analytics.byMarket.find((row) => row.marketKey === selectedMarketKey);
    return matched?.label || getFallbackMarketLabel(selectedMarketKey);
  }, [analytics.byMarket, selectedMarketKey]);

  const startDateInput = preset === 'custom' ? customRange.startDate : effectiveRange.startDate;
  const endDateInput = preset === 'custom' ? customRange.endDate : effectiveRange.endDate;

  const handleSelectPreset = (nextPreset: Exclude<SalesPeriodPreset, 'custom'>) => {
    setPreset(nextPreset);
    setCustomRange(resolveSalesPeriodRange(nextPreset));
    setShowAllOrders(false);
  };

  const handleStartDateChange = (nextStart: string) => {
    const currentEnd = preset === 'custom' ? customRange.endDate : effectiveRange.endDate;
    setPreset('custom');
    setCustomRange({
      startDate: nextStart,
      endDate: currentEnd && nextStart && currentEnd < nextStart ? nextStart : currentEnd,
    });
    setShowAllOrders(false);
  };

  const handleEndDateChange = (nextEnd: string) => {
    const currentStart = preset === 'custom' ? customRange.startDate : effectiveRange.startDate;
    setPreset('custom');
    setCustomRange({
      startDate: currentStart && nextEnd && currentStart > nextEnd ? nextEnd : currentStart,
      endDate: nextEnd,
    });
    setShowAllOrders(false);
  };

  const handleToggleMarket = (row: MarketSalesRow) => {
    setSelectedMarketKey((prev) => (prev === row.marketKey ? 'all' : row.marketKey));
    setShowAllOrders(false);
  };

  const handleRefresh = () => {
    setRefreshing(true);
    onRefresh();
    window.setTimeout(() => setRefreshing(false), 450);
  };

  const handleDownloadReport = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await apiDownloadFile(
        '/api/shipping/export-sales-report',
        {
          startDate: effectiveRange.startDate,
          endDate: effectiveRange.endDate,
          marketKey: selectedMarketKey,
        },
        '매출통계_리포트.xlsx'
      );
      toast.success('매출 리포트 엑셀 파일이 다운로드되었습니다.');
    } catch (err: any) {
      toast.error('매출 리포트 다운로드 실패', err?.message);
    } finally {
      setDownloading(false);
    }
  };

  const { summary, comparison } = analytics;
  const revenuePct = comparison?.revenueChangePct ?? null;
  const visibleOrders = showAllOrders
    ? analytics.filteredOrders
    : analytics.filteredOrders.slice(0, DEFAULT_ORDER_VISIBLE_LIMIT);
  const hasMoreOrders = analytics.filteredOrders.length > DEFAULT_ORDER_VISIBLE_LIMIT;

  return (
    <div className="space-y-4 sm:space-y-5 min-w-0">
      {/* 상단 헤더 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900 tracking-tight">
            매출 · 마켓 통계
          </h2>
          <p className="text-xs lg:text-sm text-slate-500 mt-0.5">
            마켓별 판매량·순매출 추이와 인기 브랜드·카테고리 성과를 한눈에 확인합니다.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-55 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 shadow-2xs transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${refreshing ? 'animate-spin' : ''}`} />
            <span>새로고침</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadReport()}
            disabled={downloading}
            className="min-h-10 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-55 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 shadow-2xs transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>{downloading ? '생성 중...' : '매출 리포트 엑셀'}</span>
          </button>
        </div>
      </div>

      {/* 기간 프리셋 · 직접 날짜 선택 · 마켓 드릴다운 해제 필터 바 */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3 shadow-2xs flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {PERIOD_PRESETS.map((item) => {
            const active = preset === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => handleSelectPreset(item.key)}
                className={`min-h-9 px-2.5 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 border transition cursor-pointer ${
                  active
                    ? 'bg-slate-900 border-slate-900 text-white'
                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0 hidden sm:block" />
            <input
              type="date"
              aria-label="조회 시작일"
              value={startDateInput}
              onChange={(e) => handleStartDateChange(e.target.value)}
              className="min-h-9 w-[126px] sm:w-[136px] px-2 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
            />
            <span className="text-xs font-semibold text-slate-400">~</span>
            <input
              type="date"
              aria-label="조회 종료일"
              value={endDateInput}
              onChange={(e) => handleEndDateChange(e.target.value)}
              className="min-h-9 w-[126px] sm:w-[136px] px-2 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
            />
          </div>

          {selectedMarketKey !== 'all' && (
            <button
              type="button"
              onClick={() => {
                setSelectedMarketKey('all');
                setShowAllOrders(false);
              }}
              className="min-h-9 px-2.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 hover:bg-emerald-100/70 text-emerald-800 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <span>필터: {selectedMarketLabel}</span>
              <span className="text-emerald-600">해제</span>
              <X className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
            </button>
          )}
        </div>
      </div>

      {/* 핵심 KPI 4카드 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200 p-3.5 sm:p-4 shadow-2xs min-w-0 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">순매출액</span>
            <Receipt className="w-4 h-4 text-emerald-600 shrink-0" />
          </div>
          <div className="mt-2 text-base sm:text-xl lg:text-2xl font-extrabold text-slate-900 tabular-nums tracking-tight truncate">
            {summary.netRevenue.toLocaleString()}원
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] min-w-0">
            {revenuePct !== null ? (
              <>
                <span
                  className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border font-bold tabular-nums whitespace-nowrap shrink-0 ${
                    revenuePct > 0
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : revenuePct < 0
                        ? 'bg-rose-50 border-rose-200 text-rose-700'
                        : 'bg-slate-100 border-slate-200 text-slate-600'
                  }`}
                >
                  {revenuePct > 0 && <TrendingUp className="w-3 h-3 shrink-0" />}
                  {revenuePct < 0 && <TrendingDown className="w-3 h-3 shrink-0" />}
                  <span>
                    {revenuePct > 0 ? `+${revenuePct.toFixed(1)}%` : `${revenuePct.toFixed(1)}%`}
                  </span>
                </span>
                <span className="text-slate-500 truncate">직전 동기간 대비</span>
              </>
            ) : (
              <span className="text-slate-500 tabular-nums truncate">
                {summary.canceledRevenue > 0
                  ? `취소 제외 ${summary.canceledRevenue.toLocaleString()}원`
                  : '조회 기간 확정 순매출'}
              </span>
            )}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-3.5 sm:p-4 shadow-2xs min-w-0 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">총 판매량</span>
            <ShoppingBag className="w-4 h-4 text-slate-400 shrink-0" />
          </div>
          <div className="mt-2 text-base sm:text-xl lg:text-2xl font-extrabold text-slate-900 tabular-nums tracking-tight">
            {summary.orderCount.toLocaleString()}건
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums leading-snug">
            발송완료 {summary.shippedCount.toLocaleString()} · 발송대기{' '}
            {summary.pendingCount.toLocaleString()} · 취소제외{' '}
            {summary.canceledCount.toLocaleString()}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-3.5 sm:p-4 shadow-2xs min-w-0 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">평균 객단가</span>
            <Package className="w-4 h-4 text-slate-400 shrink-0" />
          </div>
          <div className="mt-2 text-base sm:text-xl lg:text-2xl font-extrabold text-slate-900 tabular-nums tracking-tight truncate">
            {summary.avgOrderValue.toLocaleString()}원
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums truncate">
            판매중 재고 {summary.onsaleInventoryCount.toLocaleString()}건
            {summary.onsaleInventoryValue > 0
              ? ` · ${formatCompactKrw(summary.onsaleInventoryValue)}`
              : ''}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-3.5 sm:p-4 shadow-2xs min-w-0 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">최다 매출 마켓</span>
            <Award className="w-4 h-4 text-amber-600 shrink-0" />
          </div>
          {summary.topMarket ? (
            <>
              <div className="mt-2 flex items-center gap-1.5 text-base sm:text-xl font-extrabold text-slate-900 min-w-0">
                <MarketBadgeIcon logoKey={summary.topMarket.logoKey} size="sm" />
                <span className="truncate">{summary.topMarket.label}</span>
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums truncate">
                점유율 {summary.topMarket.sharePct.toFixed(1)}% ·{' '}
                {summary.topMarket.orderCount.toLocaleString()}건
              </div>
            </>
          ) : (
            <>
              <div className="mt-2 text-base sm:text-xl font-extrabold text-slate-400">-</div>
              <div className="mt-1.5 text-[11px] text-slate-400">기간 내 판매 내역 없음</div>
            </>
          )}
        </div>
      </div>

      {/* 2단 분석 그리드: 좌측 마켓 비교 보드(클릭 드릴다운) + 우측 매출 추이 차트 */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        <section className="xl:col-span-5 bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs flex flex-col min-w-0">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
              마켓별 판매량 · 매출
            </h3>
            <span className="text-[11px] font-semibold text-slate-400 whitespace-nowrap shrink-0">
              행 클릭 시 마켓 필터
            </span>
          </div>

          {analytics.byMarket.length === 0 ? (
            <div className="flex-1 py-12 flex flex-col items-center justify-center text-center text-xs text-slate-400 font-medium">
              <Store className="w-6 h-6 text-slate-300 mb-2 shrink-0" />
              <span>선택한 기간의 마켓별 판매 내역이 없습니다.</span>
            </div>
          ) : (
            <div className="mt-2.5 space-y-1.5">
              {analytics.byMarket.map((row) => {
                const isSelected = selectedMarketKey === row.marketKey;
                const barWidth =
                  row.netRevenue > 0 ? Math.min(100, Math.max(3, row.sharePct)) : 0;

                return (
                  <button
                    key={row.marketKey}
                    type="button"
                    onClick={() => handleToggleMarket(row)}
                    aria-pressed={isSelected}
                    className={`w-full text-left p-2.5 rounded-xl border whitespace-nowrap shrink-0 transition cursor-pointer ${
                      isSelected
                        ? 'bg-emerald-50/60 border-emerald-300'
                        : 'bg-white border-transparent hover:bg-slate-50 hover:border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <MarketBadgeIcon logoKey={row.logoKey} size="sm" />
                        <span className="font-extrabold text-slate-900 truncate">{row.label}</span>
                        {row.canceledCount > 0 && (
                          <span className="text-[11px] font-bold text-rose-600 tabular-nums shrink-0">
                            취소 {row.canceledCount}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 tabular-nums shrink-0">
                        <span className="font-extrabold text-slate-900">
                          {row.netRevenue.toLocaleString()}원
                        </span>
                        <span className="w-10 text-right text-[11px] font-bold text-emerald-700">
                          {row.sharePct.toFixed(1)}%
                        </span>
                      </div>
                    </div>

                    <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        style={{ width: `${barWidth}%` }}
                        className="h-full rounded-full bg-emerald-600 transition-all duration-200"
                      />
                    </div>

                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                      <span>판매 {row.orderCount.toLocaleString()}건</span>
                      <span>객단가 {row.avgOrderValue.toLocaleString()}원</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <div className="xl:col-span-7 min-w-0">
          <SalesTrendChart
            points={analytics.trend}
            granularity={analytics.granularity}
            selectedMarketLabel={selectedMarketKey === 'all' ? undefined : selectedMarketLabel}
          />
        </div>
      </div>

      {/* 인기 브랜드 · 카테고리 TOP 5 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <RankingTopFiveCard
          title="인기 브랜드 TOP 5"
          icon={<Tag className="w-4 h-4" />}
          items={analytics.topBrands}
          emptyText="기간 내 브랜드별 판매 내역이 없습니다."
        />
        <RankingTopFiveCard
          title="인기 카테고리 TOP 5"
          icon={<Layers className="w-4 h-4" />}
          items={analytics.topCategories}
          emptyText="기간 내 카테고리별 판매 내역이 없습니다."
        />
      </div>

      {/* 기간 내 판매 내역 테이블 (모바일 카드형 / PC 테이블형) */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h3 className="text-sm sm:text-base font-extrabold text-slate-900">기간 내 판매 내역</h3>
            <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-600 tabular-nums whitespace-nowrap shrink-0">
              {analytics.filteredOrders.length.toLocaleString()}건
            </span>
          </div>
          {hasMoreOrders && (
            <span className="text-[11px] font-medium text-slate-400 tabular-nums whitespace-nowrap">
              {showAllOrders
                ? `전체 ${analytics.filteredOrders.length.toLocaleString()}건 표시 중`
                : `최근 ${DEFAULT_ORDER_VISIBLE_LIMIT}건 우선 표시`}
            </span>
          )}
        </div>

        {visibleOrders.length === 0 ? (
          <div className="py-12 px-4 text-center text-xs sm:text-sm text-slate-400 font-medium">
            선택한 기간·조건에 해당하는 판매 내역이 없습니다.
          </div>
        ) : (
          <>
            {/* 모바일 카드 목록 */}
            <div className="md:hidden divide-y divide-slate-100">
              {visibleOrders.map((row) => {
                const { order } = row;
                const isCanceled = order.shippingStatus === 'canceled';
                const displayAmount = isCanceled
                  ? parseSafeKrwInteger(order.soldPrice) || row.netAmount
                  : row.netAmount;

                return (
                  <div key={order.id} className="p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0 text-[11px] text-slate-500">
                        <MarketBadgeIcon logoKey={row.logoKey} size="2xs" />
                        <span className="font-bold text-slate-700 whitespace-nowrap">
                          {row.marketLabel}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums truncate">{row.soldDateTimeKst}</span>
                      </div>
                      <OrderStatusBadge status={order.shippingStatus} />
                    </div>

                    <div className="flex items-center gap-2.5 min-w-0">
                      {order.thumbnailUrl && (
                        <img
                          src={order.thumbnailUrl}
                          alt={order.productName}
                          loading="lazy"
                          className="w-10 h-10 rounded-lg object-cover border border-slate-200 bg-slate-50 shrink-0"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold text-slate-900 truncate">
                          {order.productName}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 truncate">
                          #{order.productCode || order.productId}
                          {row.brand ? ` · ${row.brand}` : ''}
                          {row.category ? ` · ${row.category}` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
                      <span className="text-[11px] text-slate-500 truncate">
                        구매자 {order.buyerName || order.buyerNickname || '-'}
                      </span>
                      <span
                        className={`tabular-nums whitespace-nowrap shrink-0 ${
                          isCanceled
                            ? 'line-through text-slate-400 font-semibold'
                            : 'font-extrabold text-slate-900'
                        }`}
                      >
                        {displayAmount.toLocaleString()}원
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* PC 테이블 */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-2.5 px-4 whitespace-nowrap">판매일시</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">마켓</th>
                    <th className="py-2.5 px-3">상품</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">브랜드 · 카테고리</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">구매자</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">상태</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">판매금액</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {visibleOrders.map((row) => {
                    const { order } = row;
                    const isCanceled = order.shippingStatus === 'canceled';
                    const displayAmount = isCanceled
                      ? parseSafeKrwInteger(order.soldPrice) || row.netAmount
                      : row.netAmount;

                    return (
                      <tr key={order.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-2.5 px-4 text-slate-600 tabular-nums whitespace-nowrap">
                          {row.soldDateTimeKst}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 font-bold text-slate-700">
                            <MarketBadgeIcon logoKey={row.logoKey} size="xs" />
                            <span>{row.marketLabel}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-3 min-w-[200px] max-w-[320px]">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {order.thumbnailUrl && (
                              <img
                                src={order.thumbnailUrl}
                                alt={order.productName}
                                loading="lazy"
                                className="w-9 h-9 rounded-lg object-cover border border-slate-200 bg-slate-50 shrink-0"
                              />
                            )}
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 truncate">
                                {order.productName}
                              </div>
                              <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                                #{order.productCode || order.productId}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                          <span className="font-semibold text-slate-800">{row.brand || '-'}</span>
                          <span className="text-slate-300 mx-1">/</span>
                          <span className="text-slate-500">{row.category || '-'}</span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                          {order.buyerName || order.buyerNickname || '-'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <OrderStatusBadge status={order.shippingStatus} />
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right tabular-nums whitespace-nowrap ${
                            isCanceled
                              ? 'line-through text-slate-400 font-semibold'
                              : 'font-extrabold text-slate-900'
                          }`}
                        >
                          {displayAmount.toLocaleString()}원
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {hasMoreOrders && (
              <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/60 flex justify-center">
                <button
                  type="button"
                  onClick={() => setShowAllOrders((prev) => !prev)}
                  className="min-h-10 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
                >
                  {showAllOrders ? (
                    <>
                      <span>최근 {DEFAULT_ORDER_VISIBLE_LIMIT}건만 보기</span>
                      <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                    </>
                  ) : (
                    <>
                      <span>전체 {analytics.filteredOrders.length.toLocaleString()}건 모두 보기</span>
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                    </>
                  )}
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
