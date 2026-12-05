import { parseSafeKrwInteger } from './priceUtils.js';
import type { ProductItem, ShippingOrderItem } from './types.js';

/**
 * [shared/salesStats.ts]
 * 구제핏(GUJEFIT) 매출 · 마켓 통계 단일 진실 공급원(SSOT) 순수 계산 엔진
 *
 * 왜 프론트엔드 대시보드와 백엔드 엑셀 리포트 API가 이 단일 모듈을 공유하는가:
 * 1) KST(UTC+9) 날짜 경계, 취소·환불 주문 순매출 제외, 마켓 별칭 정규화, 직전 동기간 비교 계산을
 *    화면과 다운로드 리포트가 1원·1건 오차 없이 완전히 동일하게 유지하기 위함입니다.
 * 2) 모든 금액은 `parseSafeKrwInteger`를 통과시켜 소수점 문자열 100배 폭등 등 정산 오류를 원천 차단합니다.
 */

export type SalesPeriodPreset =
  | 'today'
  | '7d'
  | '30d'
  | 'this_month'
  | 'last_month'
  | 'this_year'
  | 'all'
  | 'custom';

export type SalesMarketKey =
  | 'gujero'
  | 'smartstore'
  | 'bunjang'
  | 'joongna'
  | 'fruits'
  | 'charan'
  | 'cafe24'
  | 'daangn'
  | 'instagram'
  | 'other';

export interface SalesMarketMeta {
  key: SalesMarketKey;
  label: string;
  shortLabel: string;
  logoKey?:
    | 'gujero'
    | 'smartstore'
    | 'bunjang'
    | 'joongna'
    | 'fruits'
    | 'charan'
    | 'cafe24'
    | 'daangn'
    | 'instagram';
}

export interface SalesDateRange {
  startDate: string;
  endDate: string;
}

export interface MarketSalesRow {
  marketKey: SalesMarketKey;
  label: string;
  shortLabel: string;
  logoKey?: SalesMarketMeta['logoKey'];
  orderCount: number;
  netRevenue: number;
  sharePct: number;
  avgOrderValue: number;
  canceledCount: number;
  canceledRevenue: number;
}

export interface SalesTrendPoint {
  bucketKey: string;
  label: string;
  orderCount: number;
  netRevenue: number;
}

export interface SalesTopRankItem {
  name: string;
  orderCount: number;
  netRevenue: number;
  sharePct: number;
}

export interface SalesOrderAnalyticsRow {
  order: ShippingOrderItem;
  soldDateKst: string;
  soldDateTimeKst: string;
  marketKey: SalesMarketKey;
  marketLabel: string;
  logoKey?: SalesMarketMeta['logoKey'];
  netAmount: number;
  brand: string;
  category: string;
}

export interface SalesAnalyticsComparison {
  prevStartDate: string;
  prevEndDate: string;
  prevNetRevenue: number;
  prevOrderCount: number;
  revenueChangePct: number | null;
  countChangePct: number | null;
}

export interface SalesAnalyticsResult {
  range: SalesDateRange;
  granularity: 'day' | 'month';
  summary: {
    netRevenue: number;
    orderCount: number;
    avgOrderValue: number;
    shippedCount: number;
    pendingCount: number;
    canceledCount: number;
    canceledRevenue: number;
    topMarket: MarketSalesRow | null;
    onsaleInventoryCount: number;
    onsaleInventoryValue: number;
  };
  comparison: SalesAnalyticsComparison | null;
  byMarket: MarketSalesRow[];
  trend: SalesTrendPoint[];
  topBrands: SalesTopRankItem[];
  topCategories: SalesTopRankItem[];
  filteredOrders: SalesOrderAnalyticsRow[];
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const DATE_KEY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_TOP_RANK_ITEMS = 10;
const MAX_INTERPOLATED_MONTHS = 120;

const SALES_MARKET_META_MAP: Record<SalesMarketKey, SalesMarketMeta> = {
  gujero: { key: 'gujero', label: '구제로', shortLabel: '구제로', logoKey: 'gujero' },
  smartstore: {
    key: 'smartstore',
    label: '스마트스토어',
    shortLabel: '스마트스토어',
    logoKey: 'smartstore',
  },
  bunjang: { key: 'bunjang', label: '번개장터', shortLabel: '번장', logoKey: 'bunjang' },
  joongna: { key: 'joongna', label: '중고나라', shortLabel: '중고나라', logoKey: 'joongna' },
  fruits: { key: 'fruits', label: '후르츠패밀리', shortLabel: '후르츠', logoKey: 'fruits' },
  charan: { key: 'charan', label: '차란', shortLabel: '차란', logoKey: 'charan' },
  cafe24: { key: 'cafe24', label: '카페24', shortLabel: '카페24', logoKey: 'cafe24' },
  daangn: { key: 'daangn', label: '당근마켓', shortLabel: '당근', logoKey: 'daangn' },
  instagram: { key: 'instagram', label: '인스타그램', shortLabel: '인스타', logoKey: 'instagram' },
  other: { key: 'other', label: '오프라인·기타', shortLabel: '기타', logoKey: undefined },
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function round1(val: number): number {
  const rounded = Math.round(val * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * `YYYY-MM-DD` 문자열이 실제 존재하는 달력 날짜인지 검증하고 UTC 자정 밀리초로 변환합니다.
 */
function parseDateKeyToUtcMs(dateKey: string): number | null {
  const match = DATE_KEY_REGEX.exec(dateKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return utcMs;
}

function formatUtcMsToDateKey(utcMs: number): string {
  const d = new Date(utcMs);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const utcMs = parseDateKeyToUtcMs(dateKey);
  if (utcMs === null) return '';
  return formatUtcMsToDateKey(utcMs + deltaDays * ONE_DAY_MS);
}

function diffDaysInclusive(startKey: string, endKey: string): number {
  const startMs = parseDateKeyToUtcMs(startKey);
  const endMs = parseDateKeyToUtcMs(endKey);
  if (startMs === null || endMs === null) return 0;
  return Math.floor((endMs - startMs) / ONE_DAY_MS) + 1;
}

function normalizeDateKeyInput(raw?: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  if (parseDateKeyToUtcMs(trimmed) !== null) {
    return trimmed;
  }
  return toKstDateKey(trimmed);
}

function formatMonthLabel(monthKey: string): string {
  // '2026-06' -> '26.06'
  return `${monthKey.slice(2, 4)}.${monthKey.slice(5, 7)}`;
}

function formatDayLabel(dateKey: string): string {
  // '2026-06-11' -> '06/11'
  return `${dateKey.slice(5, 7)}/${dateKey.slice(8, 10)}`;
}

function buildMonthKeysBetween(minMonth: string, maxMonth: string): string[] {
  const startY = Number(minMonth.slice(0, 4));
  const startM = Number(minMonth.slice(5, 7));
  const endY = Number(maxMonth.slice(0, 4));
  const endM = Number(maxMonth.slice(5, 7));
  if (
    !Number.isInteger(startY) ||
    !Number.isInteger(startM) ||
    !Number.isInteger(endY) ||
    !Number.isInteger(endM)
  ) {
    return [];
  }
  const totalMonths = (endY - startY) * 12 + (endM - startM) + 1;
  if (totalMonths <= 0 || totalMonths > MAX_INTERPOLATED_MONTHS) {
    return [];
  }
  const keys: string[] = [];
  let y = startY;
  let m = startM;
  for (let i = 0; i < totalMonths; i++) {
    keys.push(`${y}-${pad2(m)}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return keys;
}

/**
 * OS·서버 타임존과 무관하게 UTC+9(한국 표준시) 기준 `YYYY-MM-DD` 날짜 키를 산출합니다.
 * 잘못된 날짜 입력은 빈 문자열(`''`)을 반환합니다.
 */
export function toKstDateKey(isoOrDate: string | Date): string {
  if (typeof isoOrDate === 'string') {
    const trimmed = isoOrDate.trim();
    if (!trimmed) return '';
    if (DATE_KEY_REGEX.test(trimmed)) {
      return parseDateKeyToUtcMs(trimmed) !== null ? trimmed : '';
    }
    const parsed = new Date(trimmed);
    const ms = parsed.getTime();
    if (!Number.isFinite(ms)) return '';
    return formatUtcMsToDateKey(ms + KST_OFFSET_MS);
  }

  if (isoOrDate instanceof Date) {
    const ms = isoOrDate.getTime();
    if (!Number.isFinite(ms)) return '';
    return formatUtcMsToDateKey(ms + KST_OFFSET_MS);
  }

  return '';
}

/**
 * OS·서버 타임존과 무관하게 KST 기준 `YYYY-MM-DD HH:mm` 일시 문자열을 반환합니다.
 */
export function toKstDateTimeString(isoOrDate: string | Date): string {
  if (typeof isoOrDate === 'string') {
    const trimmed = isoOrDate.trim();
    if (!trimmed) return '';
    if (DATE_KEY_REGEX.test(trimmed)) {
      return parseDateKeyToUtcMs(trimmed) !== null ? `${trimmed} 00:00` : '';
    }
    const parsed = new Date(trimmed);
    const ms = parsed.getTime();
    if (!Number.isFinite(ms)) return '';
    const kst = new Date(ms + KST_OFFSET_MS);
    return `${kst.getUTCFullYear()}-${pad2(kst.getUTCMonth() + 1)}-${pad2(kst.getUTCDate())} ${pad2(kst.getUTCHours())}:${pad2(kst.getUTCMinutes())}`;
  }

  if (isoOrDate instanceof Date) {
    const ms = isoOrDate.getTime();
    if (!Number.isFinite(ms)) return '';
    const kst = new Date(ms + KST_OFFSET_MS);
    return `${kst.getUTCFullYear()}-${pad2(kst.getUTCMonth() + 1)}-${pad2(kst.getUTCDate())} ${pad2(kst.getUTCHours())}:${pad2(kst.getUTCMinutes())}`;
  }

  return '';
}

/**
 * 매출 기간 프리셋을 KST 기준 `{ startDate, endDate }` 범위로 변환합니다.
 * - `custom`에서 시작일이 종료일보다 뒤라면 자동으로 스왑해 빈 결과 사고를 방지합니다.
 */
export function resolveSalesPeriodRange(
  preset: SalesPeriodPreset,
  customRange?: { startDate?: string; endDate?: string },
  now?: Date
): SalesDateRange {
  const todayKey = toKstDateKey(now ?? new Date());
  const year = Number(todayKey.slice(0, 4));
  const month = Number(todayKey.slice(5, 7));

  switch (preset) {
    case 'today':
      return { startDate: todayKey, endDate: todayKey };
    case '7d':
      return { startDate: addDaysToDateKey(todayKey, -6), endDate: todayKey };
    case '30d':
      return { startDate: addDaysToDateKey(todayKey, -29), endDate: todayKey };
    case 'this_month':
      return { startDate: `${year}-${pad2(month)}-01`, endDate: todayKey };
    case 'last_month': {
      const prevYear = month === 1 ? year - 1 : year;
      const prevMonth = month === 1 ? 12 : month - 1;
      // 다음 달 0일 = 직전 달 말일 (윤년 2월 29일 포함 자동 계산)
      const lastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
      return {
        startDate: `${prevYear}-${pad2(prevMonth)}-01`,
        endDate: `${prevYear}-${pad2(prevMonth)}-${pad2(lastDay)}`,
      };
    }
    case 'this_year':
      return { startDate: `${year}-01-01`, endDate: todayKey };
    case 'all':
      return { startDate: '', endDate: '' };
    case 'custom': {
      let startDate = normalizeDateKeyInput(customRange?.startDate);
      let endDate = normalizeDateKeyInput(customRange?.endDate);
      if (startDate && endDate && startDate > endDate) {
        [startDate, endDate] = [endDate, startDate];
      }
      return { startDate, endDate };
    }
    default:
      return { startDate: '', endDate: '' };
  }
}

/**
 * 주문에 자유 텍스트로 저장된 판매처 문자열을 10종 표준 마켓 메타로 정규화합니다.
 * - 별칭(예: '번장', '네이버 스마트스토어', '스스')을 단일 마켓으로 통합 집계합니다.
 */
export function normalizeSalesMarket(rawPlatform?: string): SalesMarketMeta {
  const normalized = String(rawPlatform ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');

  if (!normalized) return SALES_MARKET_META_MAP.other;
  if (/구제로|gujero/.test(normalized)) return SALES_MARKET_META_MAP.gujero;
  if (/스마트스토어|네이버|스스|smartstore|naver/.test(normalized)) {
    return SALES_MARKET_META_MAP.smartstore;
  }
  if (/번개장터|번장|bunjang|bgzt/.test(normalized)) return SALES_MARKET_META_MAP.bunjang;
  if (/중고나라|중고|joongna/.test(normalized)) return SALES_MARKET_META_MAP.joongna;
  if (/후르츠|fruits/.test(normalized)) return SALES_MARKET_META_MAP.fruits;
  if (/차란|charan/.test(normalized)) return SALES_MARKET_META_MAP.charan;
  if (/카페24|cafe24/.test(normalized)) return SALES_MARKET_META_MAP.cafe24;
  if (/당근|daangn|karrot/.test(normalized)) return SALES_MARKET_META_MAP.daangn;
  if (/인스타|instagram|insta/.test(normalized)) return SALES_MARKET_META_MAP.instagram;

  return SALES_MARKET_META_MAP.other;
}

function matchesDateRange(dateKey: string, startDate: string, endDate: string): boolean {
  if (!startDate && !endDate) return true;
  if (!dateKey) return false;
  if (startDate && dateKey < startDate) return false;
  if (endDate && dateKey > endDate) return false;
  return true;
}

function buildTopRanks(
  rows: SalesOrderAnalyticsRow[],
  totalNetRevenue: number,
  getName: (row: SalesOrderAnalyticsRow) => string
): SalesTopRankItem[] {
  const agg = new Map<string, { name: string; orderCount: number; netRevenue: number }>();
  for (const row of rows) {
    const displayName = getName(row);
    const key = displayName.toLowerCase();
    const existing = agg.get(key);
    if (existing) {
      existing.orderCount += 1;
      existing.netRevenue += row.netAmount;
    } else {
      agg.set(key, {
        name: displayName,
        orderCount: 1,
        netRevenue: row.netAmount,
      });
    }
  }

  return Array.from(agg.values())
    .sort(
      (a, b) =>
        b.netRevenue - a.netRevenue ||
        b.orderCount - a.orderCount ||
        a.name.localeCompare(b.name, 'ko')
    )
    .slice(0, MAX_TOP_RANK_ITEMS)
    .map((item) => ({
      name: item.name,
      orderCount: item.orderCount,
      netRevenue: item.netRevenue,
      sharePct: totalNetRevenue > 0 ? round1((item.netRevenue / totalNetRevenue) * 100) : 0,
    }));
}

/**
 * 주문·상품 목록으로부터 기간/마켓별 매출 KPI, 마켓 비교표, 일/월 추이, Top 브랜드·카테고리, 직전 동기간 비교를 산출합니다.
 * - `byMarket`는 드릴다운 시에도 전체 마켓 비교가 유지되도록 기간 필터만 적용합니다.
 * - `shippingStatus === 'canceled'` 주문은 순매출·판매건수·추이·랭킹에서 엄격히 제외하고 취소 지표에만 집계합니다.
 */
export function computeSalesAnalytics(params: {
  orders: ShippingOrderItem[];
  products?: ProductItem[];
  startDate?: string;
  endDate?: string;
  marketKey?: SalesMarketKey | 'all';
  now?: Date;
}): SalesAnalyticsResult {
  let startDate = normalizeDateKeyInput(params.startDate);
  let endDate = normalizeDateKeyInput(params.endDate);
  if (startDate && endDate && startDate > endDate) {
    [startDate, endDate] = [endDate, startDate];
  }
  const range: SalesDateRange = { startDate, endDate };
  const selectedMarket: SalesMarketKey | 'all' =
    params.marketKey && params.marketKey !== 'all' ? params.marketKey : 'all';

  const productList = Array.isArray(params.products) ? params.products : [];
  const productMap = new Map<number, ProductItem>();
  let onsaleInventoryCount = 0;
  let onsaleInventoryValue = 0;

  for (const p of productList) {
    productMap.set(p.id, p);
    if (p.status !== 'sold') {
      onsaleInventoryCount += 1;
      onsaleInventoryValue += parseSafeKrwInteger(p.salePrice);
    }
  }

  // 전체 주문을 1회 정규화해 기간 집계·직전 동기간 비교 모두 동일한 기준값으로 계산합니다.
  const allOrders = Array.isArray(params.orders) ? params.orders : [];
  const enrichedAll: Array<{
    row: SalesOrderAnalyticsRow;
    rawAmount: number;
    isCanceled: boolean;
    marketMeta: SalesMarketMeta;
  }> = allOrders.map((order) => {
    const marketMeta = normalizeSalesMarket(order.salePlatform);
    const rawAmount = parseSafeKrwInteger(order.soldPrice);
    const isCanceled = order.shippingStatus === 'canceled';
    const linkedProduct = order.productId > 0 ? productMap.get(order.productId) : undefined;
    const row: SalesOrderAnalyticsRow = {
      order,
      soldDateKst: toKstDateKey(order.soldAt),
      soldDateTimeKst: toKstDateTimeString(order.soldAt),
      marketKey: marketMeta.key,
      marketLabel: marketMeta.label,
      logoKey: marketMeta.logoKey,
      netAmount: isCanceled ? 0 : rawAmount,
      brand: (linkedProduct?.brand || '').trim(),
      category: (linkedProduct?.category || '').trim(),
    };
    return { row, rawAmount, isCanceled, marketMeta };
  });

  // 1) 기간 필터만 적용한 주문으로 마켓별 비교표(`byMarket`) 집계
  const periodItems = enrichedAll.filter((item) =>
    matchesDateRange(item.row.soldDateKst, startDate, endDate)
  );

  const marketAggMap = new Map<
    SalesMarketKey,
    {
      meta: SalesMarketMeta;
      orderCount: number;
      netRevenue: number;
      canceledCount: number;
      canceledRevenue: number;
    }
  >();

  let totalPeriodNetRevenue = 0;
  for (const item of periodItems) {
    let bucket = marketAggMap.get(item.marketMeta.key);
    if (!bucket) {
      bucket = {
        meta: item.marketMeta,
        orderCount: 0,
        netRevenue: 0,
        canceledCount: 0,
        canceledRevenue: 0,
      };
      marketAggMap.set(item.marketMeta.key, bucket);
    }

    if (item.isCanceled) {
      bucket.canceledCount += 1;
      bucket.canceledRevenue += item.rawAmount;
    } else {
      bucket.orderCount += 1;
      bucket.netRevenue += item.rawAmount;
      totalPeriodNetRevenue += item.rawAmount;
    }
  }

  const byMarket: MarketSalesRow[] = Array.from(marketAggMap.values())
    .map((b) => ({
      marketKey: b.meta.key,
      label: b.meta.label,
      shortLabel: b.meta.shortLabel,
      logoKey: b.meta.logoKey,
      orderCount: b.orderCount,
      netRevenue: b.netRevenue,
      sharePct:
        totalPeriodNetRevenue > 0 ? round1((b.netRevenue / totalPeriodNetRevenue) * 100) : 0,
      avgOrderValue: b.orderCount > 0 ? Math.round(b.netRevenue / b.orderCount) : 0,
      canceledCount: b.canceledCount,
      canceledRevenue: b.canceledRevenue,
    }))
    .sort(
      (a, b) =>
        b.netRevenue - a.netRevenue ||
        b.orderCount - a.orderCount ||
        b.canceledCount - a.canceledCount ||
        a.label.localeCompare(b.label, 'ko')
    );

  // 2) 기간 + 선택 마켓 필터 적용 (`summary`, `trend`, `topBrands`, `topCategories`, `filteredOrders`)
  const scopedItems =
    selectedMarket === 'all'
      ? periodItems
      : periodItems.filter((item) => item.row.marketKey === selectedMarket);

  scopedItems.sort((a, b) => {
    const ta = new Date(a.row.order.soldAt || 0).getTime();
    const tb = new Date(b.row.order.soldAt || 0).getTime();
    const safeA = Number.isFinite(ta) ? ta : 0;
    const safeB = Number.isFinite(tb) ? tb : 0;
    if (safeB !== safeA) return safeB - safeA;
    return b.row.order.id - a.row.order.id;
  });

  let netRevenue = 0;
  let orderCount = 0;
  let shippedCount = 0;
  let pendingCount = 0;
  let canceledCount = 0;
  let canceledRevenue = 0;
  const activeRows: SalesOrderAnalyticsRow[] = [];

  for (const item of scopedItems) {
    if (item.isCanceled) {
      canceledCount += 1;
      canceledRevenue += item.rawAmount;
    } else {
      orderCount += 1;
      netRevenue += item.rawAmount;
      if (item.row.order.shippingStatus === 'shipped') {
        shippedCount += 1;
      } else {
        pendingCount += 1;
      }
      activeRows.push(item.row);
    }
  }

  const avgOrderValue = orderCount > 0 ? Math.round(netRevenue / orderCount) : 0;
  const topMarket = byMarket.find((m) => m.orderCount > 0 || m.netRevenue > 0) ?? null;

  // 3) 직전 동기간 비교 (`startDate`와 `endDate`가 모두 지정된 유한 기간에서만 산출)
  let comparison: SalesAnalyticsComparison | null = null;
  if (startDate && endDate) {
    const daySpan = diffDaysInclusive(startDate, endDate);
    if (daySpan > 0) {
      const prevEndDate = addDaysToDateKey(startDate, -1);
      const prevStartDate = addDaysToDateKey(startDate, -daySpan);
      let prevNetRevenue = 0;
      let prevOrderCount = 0;

      for (const item of enrichedAll) {
        if (item.isCanceled) continue;
        if (selectedMarket !== 'all' && item.row.marketKey !== selectedMarket) continue;
        if (!matchesDateRange(item.row.soldDateKst, prevStartDate, prevEndDate)) continue;
        prevOrderCount += 1;
        prevNetRevenue += item.rawAmount;
      }

      comparison = {
        prevStartDate,
        prevEndDate,
        prevNetRevenue,
        prevOrderCount,
        revenueChangePct:
          prevNetRevenue > 0
            ? round1(((netRevenue - prevNetRevenue) / prevNetRevenue) * 100)
            : null,
        countChangePct:
          prevOrderCount > 0
            ? round1(((orderCount - prevOrderCount) / prevOrderCount) * 100)
            : null,
      };
    }
  }

  // 4) 일별(60일 이하) vs 월별(61일 초과 또는 전체 기간) 매출 추이
  const spanDays = startDate && endDate ? diffDaysInclusive(startDate, endDate) : 0;
  const granularity: 'day' | 'month' =
    startDate && endDate && spanDays > 0 && spanDays <= 60 ? 'day' : 'month';

  const trendMap = new Map<string, SalesTrendPoint>();
  if (granularity === 'day') {
    for (let i = 0; i < spanDays; i++) {
      const key = addDaysToDateKey(startDate, i);
      trendMap.set(key, {
        bucketKey: key,
        label: formatDayLabel(key),
        orderCount: 0,
        netRevenue: 0,
      });
    }
    for (const row of activeRows) {
      const pt = trendMap.get(row.soldDateKst);
      if (pt) {
        pt.orderCount += 1;
        pt.netRevenue += row.netAmount;
      }
    }
  } else {
    let monthKeys: string[] = [];
    if (startDate && endDate) {
      monthKeys = buildMonthKeysBetween(startDate.slice(0, 7), endDate.slice(0, 7));
    } else {
      const activeMonthSet = new Set<string>();
      for (const row of activeRows) {
        if (row.soldDateKst.length >= 7) {
          activeMonthSet.add(row.soldDateKst.slice(0, 7));
        }
      }
      const sortedActiveMonths = Array.from(activeMonthSet).sort();
      if (sortedActiveMonths.length > 0) {
        const minMonth =
          startDate && startDate.slice(0, 7) < sortedActiveMonths[0]
            ? startDate.slice(0, 7)
            : sortedActiveMonths[0];
        const lastActive = sortedActiveMonths[sortedActiveMonths.length - 1];
        const maxMonth =
          endDate && endDate.slice(0, 7) > lastActive ? endDate.slice(0, 7) : lastActive;
        monthKeys = buildMonthKeysBetween(minMonth, maxMonth);
        if (monthKeys.length === 0) {
          monthKeys = sortedActiveMonths;
        }
      }
    }

    for (const mk of monthKeys) {
      trendMap.set(mk, {
        bucketKey: mk,
        label: formatMonthLabel(mk),
        orderCount: 0,
        netRevenue: 0,
      });
    }

    for (const row of activeRows) {
      if (row.soldDateKst.length < 7) continue;
      const mk = row.soldDateKst.slice(0, 7);
      let pt = trendMap.get(mk);
      if (!pt) {
        pt = {
          bucketKey: mk,
          label: formatMonthLabel(mk),
          orderCount: 0,
          netRevenue: 0,
        };
        trendMap.set(mk, pt);
      }
      pt.orderCount += 1;
      pt.netRevenue += row.netAmount;
    }
  }

  const trend = Array.from(trendMap.values()).sort((a, b) =>
    a.bucketKey.localeCompare(b.bucketKey)
  );

  // 5) 브랜드 · 카테고리 Top 랭킹 (취소 주문 제외)
  const topBrands = buildTopRanks(activeRows, netRevenue, (row) => row.brand || '브랜드 미기재');
  const topCategories = buildTopRanks(activeRows, netRevenue, (row) => row.category || '미분류');

  return {
    range,
    granularity,
    summary: {
      netRevenue,
      orderCount,
      avgOrderValue,
      shippedCount,
      pendingCount,
      canceledCount,
      canceledRevenue,
      topMarket,
      onsaleInventoryCount,
      onsaleInventoryValue,
    },
    comparison,
    byMarket,
    trend,
    topBrands,
    topCategories,
    filteredOrders: scopedItems.map((item) => item.row),
  };
}
