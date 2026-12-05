import { dbStore, stripUserSecret } from '../../db/store.js';
import {
  naverCommerceFetch,
  parseNaverApiError,
  resolveSmartStoreCredentials,
} from './naverSmartStoreService.js';
import {
  deleteProductsFromGujero,
  syncProductChangeToGujero,
} from './gujeroService.js';
import { enqueueMarketHelperJob } from '../../routes/pcHelperRoutes.js';
import { isActiveMarketplacePid } from '../../../../shared/autoUploadPayload.js';
import { parseSafeKrwInteger } from '../../../../shared/priceUtils.js';
import type {
  AutoUploadMarket,
  CourierProvider,
  PlatformConnectionConfig,
  ProductItem,
  ShippingStatus,
  SmartStoreOrderSyncResult,
} from '../../../../shared/types.js';

/**
 * [server/src/services/platforms/smartstoreOrderSyncService.ts]
 * 네이버 스마트스토어 양방향 주문·배송지 자동 수집, 타 마켓 교차정리 및 송장 발송처리 연동 서비스
 *
 * 왜 별도 전용 모듈로 분리하는가:
 * 1) 네이버 커머스API의 24시간 조회 제한(슬라이딩 윈도우), KST ISO-8601 밀리초 인코딩(+09:00),
 *    탈퇴 구매자(100001) 청크 오류 단건 격리 복구, HTTP 200 내 부분 실패(failProductOrderInfos) 검증을
 *    단일 진입점에 모아 수동 동기화 API와 3분 백그라운드 폴러가 100% 동일한 무결성 규칙을 공유합니다.
 * 2) 회원별 인플라이트 락(`inFlightSmartStoreSyncUsers`)으로 수동 클릭과 3분 폴러 경합 시
 *    중복 주문 생성이나 타 마켓 삭제 큐 중복 발행을 원천 차단합니다.
 */

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DEFAULT_MAX_WINDOW_MS = 23 * 3600_000 + 50 * 60_000;
const MAX_LOOKBACK_DAYS = 7;
const MAX_LOOKBACK_MS = MAX_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
const INCREMENTAL_OVERLAP_MS = 10 * 60 * 1000;
const DEFAULT_FIRST_SYNC_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const MAX_PAGES_PER_WINDOW = 10;
const DETAIL_QUERY_CHUNK_SIZE = 100;

const POLLER_INITIAL_DELAY_MS = 45_000;
const POLLER_INTERVAL_MS = 180_000;

export interface SlidingTimeWindow {
  from: Date;
  to: Date;
}

export interface ClassifiedNaverOrderStatus {
  shippingStatus: ShippingStatus;
  isCanceled: boolean;
  isPaidSale: boolean;
  skipUnpaid: boolean;
}

export interface ParsedNaverProductOrderDetail {
  productOrderId: string;
  orderId: string;
  originalProductId: string;
  productId: string;
  sellerProductCode: string;
  productName: string;
  productOption: string;
  quantity: number;
  totalPaymentAmount: number;
  productOrderStatus: string;
  claimStatus: string;
  paymentDate: string;
  buyerName: string;
  buyerNickname: string;
  buyerPhone: string;
  buyerZonecode: string;
  buyerAddress: string;
  buyerAddressDetail: string;
  buyerMemo: string;
  courierProvider: CourierProvider;
  trackingNumber: string;
  shippedAt: string;
}

export interface SmartStoreDispatchResult {
  success: boolean;
  dispatchedAt?: string;
  deliveryCompanyCode: string;
  message: string;
  error?: string;
}

// 회원별 수동 동기화 · 3분 폴러 동시 실행 방지 락
const inFlightSmartStoreSyncUsers = new Set<number>();

// 백그라운드 3분 폴러 싱글톤 상태
let pollerStarted = false;
let pollerInitialTimer: NodeJS.Timeout | null = null;
let pollerIntervalTimer: NodeJS.Timeout | null = null;
let pollerTickInFlight = false;

// ============================================================================
// 1. 순수 유틸리티 · 규격 변환 · 상태 분류 · 로컬 상품 매칭 (단위 테스트 대상)
// ============================================================================

/**
 * OS 타임존(로컬 KST vs Railway UTC)과 무관하게 네이버 커머스API 공식 포맷
 * `YYYY-MM-DDTHH:mm:ss.SSS+09:00` 문자열을 결정론적으로 생성합니다.
 */
export function formatKstIsoWithMillis(date: Date): string {
  const ms = Number.isFinite(date.getTime()) ? date.getTime() : Date.now();
  const kst = new Date(ms + KST_OFFSET_MS);
  const yyyy = String(kst.getUTCFullYear()).padStart(4, '0');
  const mm = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(kst.getUTCDate()).padStart(2, '0');
  const hh = String(kst.getUTCHours()).padStart(2, '0');
  const mi = String(kst.getUTCMinutes()).padStart(2, '0');
  const ss = String(kst.getUTCSeconds()).padStart(2, '0');
  const sss = String(kst.getUTCMilliseconds()).padStart(3, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}.${sss}+09:00`;
}

/**
 * 네이버 주문 변경 조회 API의 24시간 제한 위반을 원천 차단하기 위해
 * 지정 기간을 `maxWindowMs`(기본 23시간 50분) 단위의 연속 슬라이딩 윈도우 배열로 분할합니다.
 */
export function buildSlidingTimeWindows(
  fromDate: Date,
  toDate: Date,
  maxWindowMs: number = DEFAULT_MAX_WINDOW_MS
): SlidingTimeWindow[] {
  const startMs = fromDate.getTime();
  const endMs = toDate.getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
    return [];
  }

  const safeStepMs = Math.max(60_000, Math.floor(maxWindowMs));
  const windows: SlidingTimeWindow[] = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const next = Math.min(cursor + safeStepMs, endMs);
    windows.push({
      from: new Date(cursor),
      to: new Date(next),
    });
    cursor = next;
  }
  return windows;
}

const COURIER_TO_NAVER_CODE: Record<CourierProvider, string> = {
  CJ: 'CJGLS',
  HANJIN: 'HANJIN',
  LOTTE: 'HYUNDAI',
  EPOST: 'EPOST',
  LOGEN: 'KGB',
};

const NAVER_CODE_TO_COURIER: Record<string, CourierProvider> = {
  CJGLS: 'CJ',
  CJ: 'CJ',
  HANJIN: 'HANJIN',
  HYUNDAI: 'LOTTE',
  LOTTE: 'LOTTE',
  EPOST: 'EPOST',
  KGB: 'LOGEN',
  LOGEN: 'LOGEN',
};

/**
 * 구제핏 5대 택배사 키를 네이버 커머스API 공식 `deliveryCompanyCode`로 변환합니다.
 */
export function mapCourierProviderToNaverCode(provider: CourierProvider): string {
  return COURIER_TO_NAVER_CODE[provider] || 'CJGLS';
}

/**
 * 네이버 커머스API 택배사 코드를 구제핏 5대 택배사 키로 역변환합니다. (미일치 시 `'CJ'` 폴백)
 */
export function mapNaverCodeToCourierProvider(code?: string): CourierProvider {
  const cleaned = String(code || '')
    .trim()
    .toUpperCase();
  if (!cleaned) return 'CJ';
  return NAVER_CODE_TO_COURIER[cleaned] || 'CJ';
}

const CANCELED_PRODUCT_ORDER_STATUSES = new Set([
  'CANCELED',
  'CANCELED_BY_NOPAYMENT',
  'CANCEL_DONE',
  'RETURNED',
  'RETURN_DONE',
]);

const CANCELED_CLAIM_STATUSES = new Set([
  'CANCEL_REQUEST',
  'CANCELING',
  'CANCEL_DONE',
  'ADMIN_CANCELING',
  'ADMIN_CANCEL_DONE',
  'RETURN_REQUEST',
  'COLLECTING',
  'COLLECT_DONE',
  'RETURN_DONE',
]);

const SHIPPED_PRODUCT_ORDER_STATUSES = new Set([
  'DISPATCHED',
  'DELIVERING',
  'DELIVERED',
  'PURCHASE_DECIDED',
]);

/**
 * 네이버 `productOrderStatus`와 `claimStatus`를 구제핏 배송 상태 및 판매완료/스킵 정책으로 분류합니다.
 * - `PAYMENT_WAITING`(무통장 입금대기)은 미입금 상태에서 오판매/오배송 처리되지 않도록 반드시 스킵합니다.
 * - 결제 후 취소/반품 요청이 들어온 주문은 `canceled`로 강등해 택배 엑셀 오발송을 차단합니다.
 */
export function classifyNaverProductOrderStatus(
  productOrderStatus?: string,
  claimStatus?: string
): ClassifiedNaverOrderStatus {
  const status = String(productOrderStatus || '')
    .trim()
    .toUpperCase();
  const claim = String(claimStatus || '')
    .trim()
    .toUpperCase();

  if (status === 'PAYMENT_WAITING') {
    return {
      shippingStatus: 'pending',
      isCanceled: false,
      isPaidSale: false,
      skipUnpaid: true,
    };
  }

  if (CANCELED_PRODUCT_ORDER_STATUSES.has(status) || CANCELED_CLAIM_STATUSES.has(claim)) {
    return {
      shippingStatus: 'canceled',
      isCanceled: true,
      isPaidSale: false,
      skipUnpaid: false,
    };
  }

  if (SHIPPED_PRODUCT_ORDER_STATUSES.has(status)) {
    return {
      shippingStatus: 'shipped',
      isCanceled: false,
      isPaidSale: true,
      skipUnpaid: false,
    };
  }

  if (status === 'PAYED') {
    return {
      shippingStatus: 'pending',
      isCanceled: false,
      isPaidSale: true,
      skipUnpaid: false,
    };
  }

  return {
    shippingStatus: 'pending',
    isCanceled: false,
    isPaidSale: false,
    skipUnpaid: false,
  };
}

function pickFirstString(...values: unknown[]): string {
  for (const val of values) {
    if (val === undefined || val === null) continue;
    const str = String(val).trim();
    if (str) return str;
  }
  return '';
}

function normalizeOptionalIsoDate(raw: unknown): string {
  const str = String(raw ?? '').trim();
  if (!str) return '';
  const dt = new Date(str);
  return Number.isNaN(dt.getTime()) ? '' : dt.toISOString();
}

/**
 * 네이버 상품주문 상세 응답 항목(`data[i]`)을 중첩 구조(`{ order, productOrder, delivery }`)와
 * 평탄 구조 모두 방어적으로 파싱해 정규화된 객체로 반환합니다.
 * - 모든 결제 금액은 소수점 폭등 방지를 위해 `parseSafeKrwInteger()`로 안전 파싱합니다.
 */
export function parseNaverProductOrderDetail(rawEntry: any): ParsedNaverProductOrderDetail {
  const root = rawEntry && typeof rawEntry === 'object' ? rawEntry : {};
  const order = root.order && typeof root.order === 'object' ? root.order : root;
  const po = root.productOrder && typeof root.productOrder === 'object' ? root.productOrder : root;
  const delivery =
    (root.delivery && typeof root.delivery === 'object' ? root.delivery : null) ||
    (po.delivery && typeof po.delivery === 'object' ? po.delivery : null) ||
    root;
  const addr =
    (po.shippingAddress && typeof po.shippingAddress === 'object' ? po.shippingAddress : null) ||
    (order.shippingAddress && typeof order.shippingAddress === 'object'
      ? order.shippingAddress
      : null) ||
    (root.shippingAddress && typeof root.shippingAddress === 'object'
      ? root.shippingAddress
      : null) ||
    {};

  const productOrderId = pickFirstString(po.productOrderId, root.productOrderId);
  const orderId = pickFirstString(order.orderId, po.orderId, root.orderId);
  const originalProductId = pickFirstString(po.originalProductId, root.originalProductId);
  const productId = pickFirstString(po.productId, po.channelProductNo, root.productId);
  const sellerProductCode = pickFirstString(
    po.sellerProductCode,
    po.sellerManagementCode,
    root.sellerProductCode
  );
  const productName = pickFirstString(po.productName, root.productName);
  const productOption = pickFirstString(po.productOption, root.productOption);

  const rawQty = Number(po.quantity ?? root.quantity ?? 1);
  const quantity = Number.isFinite(rawQty) && rawQty >= 1 ? Math.floor(rawQty) : 1;

  const rawAmount =
    po.totalPaymentAmount ??
    po.totalProductAmount ??
    po.paymentAmount ??
    po.unitPrice ??
    order.generalPaymentAmount ??
    root.totalPaymentAmount ??
    0;
  const totalPaymentAmount = parseSafeKrwInteger(rawAmount);

  const productOrderStatus = pickFirstString(
    po.productOrderStatus,
    root.productOrderStatus
  ).toUpperCase();
  const claimStatus = pickFirstString(po.claimStatus, root.claimStatus).toUpperCase();

  const paymentDate = normalizeOptionalIsoDate(
    pickFirstString(
      order.paymentDate,
      po.paymentDate,
      order.orderDate,
      po.placeOrderDate,
      root.paymentDate,
      root.orderDate
    )
  );

  // 수취인 성명을 1순위로 쓰되, 주문자명과 동일하면 닉네임을 중복 표기하지 않아 송장 라벨 중복을 방지합니다.
  const receiverName = pickFirstString(addr.name, po.receiverName, root.buyerName);
  const ordererName = pickFirstString(order.ordererName, root.ordererName);
  const buyerName = receiverName || ordererName;
  const explicitNickname = pickFirstString(root.buyerNickname, order.ordererId, po.ordererId);
  const buyerNickname =
    explicitNickname ||
    (ordererName && receiverName && ordererName !== receiverName ? ordererName : '');

  const buyerPhone = pickFirstString(
    addr.tel1,
    addr.tel2,
    po.receiverTel1,
    root.buyerPhone,
    order.ordererTel
  );
  const buyerZonecode = pickFirstString(addr.zipCode, addr.zonecode, root.buyerZonecode);
  const buyerAddress = pickFirstString(addr.baseAddress, addr.address, root.buyerAddress);
  const buyerAddressDetail = pickFirstString(
    addr.detailedAddress,
    addr.detailAddress,
    root.buyerAddressDetail
  );
  const buyerMemo = pickFirstString(po.shippingMemo, root.buyerMemo, order.shippingMemo);

  const rawCourier = pickFirstString(
    delivery.deliveryCompany,
    po.deliveryCompany,
    root.deliveryCompany,
    root.courierProvider
  );
  const courierProvider = mapNaverCodeToCourierProvider(rawCourier);
  const trackingNumber = pickFirstString(
    delivery.trackingNumber,
    po.trackingNumber,
    root.trackingNumber
  );
  const shippedAt = normalizeOptionalIsoDate(
    pickFirstString(
      delivery.sendDate,
      delivery.pickupDate,
      delivery.deliveredDate,
      po.sendDate,
      root.shippedAt
    )
  );

  return {
    productOrderId,
    orderId,
    originalProductId,
    productId,
    sellerProductCode,
    productName,
    productOption,
    quantity,
    totalPaymentAmount,
    productOrderStatus,
    claimStatus,
    paymentDate,
    buyerName,
    buyerNickname,
    buyerPhone,
    buyerZonecode,
    buyerAddress,
    buyerAddressDetail,
    buyerMemo,
    courierProvider,
    trackingNumber,
    shippedAt,
  };
}

function stripDeletedNaverPrefix(raw?: string): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  return cleaned.replace(/^d_/i, '').trim();
}

function pickPreferredMatchedProduct(candidates: ProductItem[]): ProductItem | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  const rankStatus = (s: ProductItem['status']) =>
    s === 'onsale' ? 0 : s === 'reserved' ? 1 : 2;
  return [...candidates].sort((a, b) => {
    const diff = rankStatus(a.status) - rankStatus(b.status);
    if (diff !== 0) return diff;
    return b.id - a.id;
  })[0];
}

/**
 * 네이버 주문을 구제핏 내부 상품(`ProductItem`)과 3단계 우선순위로 매칭합니다.
 * - 1순위: `naverProductNo`(삭제 접두어 `d_` 제거 포함) === `originalProductId` 또는 `productId`
 * - 2순위: `sellerProductCode` === `productCode` 또는 `codeHistory` 포함 또는 `String(seqNum)` (`onsale`/`reserved` 우선)
 * - 3순위: 매칭 없음 → `null` 반환 (구제핏 외 기존 스마트스토어 상품도 배송지 수집이 누락되지 않도록 허용)
 */
export function matchLocalProductForSmartStoreOrder(
  products: ProductItem[],
  parsed: Pick<ParsedNaverProductOrderDetail, 'originalProductId' | 'productId' | 'sellerProductCode'>
): ProductItem | null {
  if (!Array.isArray(products) || products.length === 0) return null;

  const targetNaverIds = new Set(
    [String(parsed.originalProductId || '').trim(), String(parsed.productId || '').trim()].filter(
      Boolean
    )
  );

  // 1순위: 네이버 원상품번호/채널상품번호 직접 매칭 (d_ 삭제 마커 제거 비교 포함)
  if (targetNaverIds.size > 0) {
    const exactActiveMatches: ProductItem[] = [];
    const strippedMatches: ProductItem[] = [];

    for (const prod of products) {
      const rawNo = String(prod.naverProductNo || '').trim();
      if (!rawNo) continue;
      if (targetNaverIds.has(rawNo)) {
        exactActiveMatches.push(prod);
      } else {
        const stripped = stripDeletedNaverPrefix(rawNo);
        if (stripped && targetNaverIds.has(stripped)) {
          strippedMatches.push(prod);
        }
      }
    }

    if (exactActiveMatches.length > 0) {
      return pickPreferredMatchedProduct(exactActiveMatches);
    }
    if (strippedMatches.length > 0) {
      return pickPreferredMatchedProduct(strippedMatches);
    }
  }

  // 2순위: 판매자 관리코드(`sellerProductCode`) → productCode / codeHistory / seqNum (`onsale`/`reserved` 우선)
  const sellerCode = String(parsed.sellerProductCode || '').trim();
  if (sellerCode) {
    const sellerCodeUpper = sellerCode.toUpperCase();
    const byProductCode: ProductItem[] = [];
    const byCodeHistory: ProductItem[] = [];
    const bySeqNum: ProductItem[] = [];

    for (const prod of products) {
      const prodCode = String(prod.productCode || '').trim().toUpperCase();
      if (prodCode && prodCode === sellerCodeUpper) {
        byProductCode.push(prod);
        continue;
      }
      if (
        Array.isArray(prod.codeHistory) &&
        prod.codeHistory.some((c) => String(c || '').trim().toUpperCase() === sellerCodeUpper)
      ) {
        byCodeHistory.push(prod);
        continue;
      }
      if (prod.seqNum > 0 && String(prod.seqNum) === sellerCode) {
        bySeqNum.push(prod);
      }
    }

    const isActiveStatus = (p: ProductItem) => p.status === 'onsale' || p.status === 'reserved';
    const activeByProductCode = byProductCode.filter(isActiveStatus);
    if (activeByProductCode.length > 0) return pickPreferredMatchedProduct(activeByProductCode);
    const activeByHistory = byCodeHistory.filter(isActiveStatus);
    if (activeByHistory.length > 0) return pickPreferredMatchedProduct(activeByHistory);
    const activeBySeq = bySeqNum.filter(isActiveStatus);
    if (activeBySeq.length > 0) return pickPreferredMatchedProduct(activeBySeq);

    if (byProductCode.length > 0) return pickPreferredMatchedProduct(byProductCode);
    if (byCodeHistory.length > 0) return pickPreferredMatchedProduct(byCodeHistory);
    if (bySeqNum.length > 0) return pickPreferredMatchedProduct(bySeqNum);
  }

  // 3순위: 구제핏 외 기존 스마트스토어 등록 상품
  return null;
}

// ============================================================================
// 2. 네이버 커머스API 주문 조회 · 상세 조회 · 발송처리 호출기
// ============================================================================

/**
 * 지정 기간 동안 상태가 변경된 스마트스토어 상품주문번호(`productOrderId`) 목록을
 * 23시간 50분 슬라이딩 윈도우 + `more.moreSequence` 페이징(윈도우당 최대 10페이지)으로 중복 없이 수집합니다.
 */
export async function fetchChangedSmartStoreProductOrderIds(params: {
  creds: { clientId: string; clientSecret: string };
  fromDate: Date;
  toDate: Date;
}): Promise<string[]> {
  const windows = buildSlidingTimeWindows(params.fromDate, params.toDate);
  if (windows.length === 0) return [];

  const collectedIds = new Set<string>();

  for (const win of windows) {
    let curFrom = formatKstIsoWithMillis(win.from);
    const toStr = formatKstIsoWithMillis(win.to);
    let moreSequence = '';

    for (let page = 0; page < MAX_PAGES_PER_WINDOW; page++) {
      // URLSearchParams가 `+09:00`의 `+`와 `:`를 안전하게 퍼센트 인코딩합니다.
      const qs = new URLSearchParams();
      qs.set('lastChangedFrom', curFrom);
      qs.set('lastChangedTo', toStr);
      qs.set('limitCount', '300');
      if (moreSequence) {
        qs.set('moreSequence', moreSequence);
      }

      const res = await naverCommerceFetch({
        clientId: params.creds.clientId,
        clientSecret: params.creds.clientSecret,
        path: `/v1/pay-order/seller/product-orders/last-changed-statuses?${qs.toString()}`,
        method: 'GET',
      });

      if (!res.ok) {
        throw new Error(
          parseNaverApiError(res.status, res.text, '스마트스토어 변경 주문 목록 조회 실패')
        );
      }

      const dataBlock = res.json?.data ?? res.json ?? {};
      const list = Array.isArray(dataBlock?.lastChangeStatuses)
        ? dataBlock.lastChangeStatuses
        : Array.isArray(dataBlock)
          ? dataBlock
          : [];

      for (const item of list) {
        const poid = String(item?.productOrderId || '').trim();
        if (poid) {
          collectedIds.add(poid);
        }
      }

      const more = dataBlock?.more;
      if (more?.moreSequence === undefined || more?.moreSequence === null) {
        break;
      }
      const nextSeq = String(more.moreSequence).trim();
      if (!nextSeq) {
        break;
      }
      const nextFrom = String(more?.moreFrom || '').trim() || curFrom;
      // 네이버 API는 다음 구간(moreFrom)으로 넘어가면서 moreSequence가 1로 재시작될 수 있으므로,
      // 직전 요청과 (moreFrom, moreSequence) 쌍이 모두 동일할 때만 무한루프 방지로 종료합니다.
      if (nextFrom === curFrom && nextSeq === moreSequence) {
        break;
      }

      curFrom = nextFrom;
      moreSequence = nextSeq;
    }
  }

  return Array.from(collectedIds);
}

/**
 * 상품주문번호 배열을 100건 청크 단위로 상세 조회합니다.
 * - 탈퇴 구매자(`100001`) 등 특정 주문 1건 오류로 100건 청크 전체가 실패하면
 *   단건 분할 재시도로 나머지 정상 주문을 안전하게 모두 회수합니다.
 */
export async function fetchSmartStoreProductOrderDetails(params: {
  creds: { clientId: string; clientSecret: string };
  productOrderIds: string[];
}): Promise<ParsedNaverProductOrderDetail[]> {
  const uniqueIds = Array.from(
    new Set(
      (params.productOrderIds || []).map((id) => String(id || '').trim()).filter(Boolean)
    )
  );
  if (uniqueIds.length === 0) return [];

  const results: ParsedNaverProductOrderDetail[] = [];

  const queryBatch = async (ids: string[]) => {
    return naverCommerceFetch({
      clientId: params.creds.clientId,
      clientSecret: params.creds.clientSecret,
      path: '/v1/pay-order/seller/product-orders/query',
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({ productOrderIds: ids }),
    });
  };

  const extractParsedEntries = (json: any): ParsedNaverProductOrderDetail[] => {
    const rawList = Array.isArray(json?.data)
      ? json.data
      : Array.isArray(json)
        ? json
        : [];
    const parsedList: ParsedNaverProductOrderDetail[] = [];
    for (const entry of rawList) {
      const parsed = parseNaverProductOrderDetail(entry);
      if (parsed.productOrderId) {
        parsedList.push(parsed);
      }
    }
    return parsedList;
  };

  for (let i = 0; i < uniqueIds.length; i += DETAIL_QUERY_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + DETAIL_QUERY_CHUNK_SIZE);
    const res = await queryBatch(chunk);

    if (res.ok) {
      results.push(...extractParsedEntries(res.json));
      continue;
    }

    // 인증·허용 IP 오류는 단건 재시도해도 동일 실패하므로 즉시 상위로 전파합니다.
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        parseNaverApiError(res.status, res.text, '스마트스토어 주문 상세 조회 권한 오류')
      );
    }

    const chunkErr = parseNaverApiError(
      res.status,
      res.text,
      '스마트스토어 주문 상세 청크 조회 실패'
    );
    console.warn(
      `[SmartStoreOrderSync] 상세 청크(${chunk.length}건) 실패 → 단건 분할 재시도 전환: ${chunkErr}`
    );

    if (chunk.length === 1) {
      continue;
    }

    for (const singleId of chunk) {
      try {
        const singleRes = await queryBatch([singleId]);
        if (singleRes.ok) {
          results.push(...extractParsedEntries(singleRes.json));
        } else if (singleRes.status === 401 || singleRes.status === 403) {
          throw new Error(
            parseNaverApiError(
              singleRes.status,
              singleRes.text,
              '스마트스토어 주문 상세 조회 권한 오류'
            )
          );
        } else {
          const singleErr = parseNaverApiError(
            singleRes.status,
            singleRes.text,
            `단건 조회 실패(${singleId})`
          );
          console.warn(
            `[SmartStoreOrderSync] 단건 주문(${singleId}) 조회 스킵(탈퇴/오류 격리): ${singleErr}`
          );
        }
      } catch (singleErr: any) {
        if (String(singleErr?.message || '').includes('허용 IP')) {
          throw singleErr;
        }
        console.warn(
          `[SmartStoreOrderSync] 단건 주문(${singleId}) 재시도 예외 스킵:`,
          singleErr?.message || singleErr
        );
      }
    }
  }

  return results;
}

/**
 * 네이버 스마트스토어 단건 주문에 택배사 코드와 운송장번호를 전송해 발송처리(배송중)를 완료합니다.
 * - HTTP 200 응답이어도 `data.failProductOrderInfos` 배열에 실패 사유가 담길 수 있으므로 반드시 내부까지 검사합니다.
 */
export async function dispatchSmartStoreOrder(params: {
  connection?: PlatformConnectionConfig | null;
  productOrderId: string;
  courierProvider: CourierProvider;
  trackingNumber: string;
}): Promise<SmartStoreDispatchResult> {
  const deliveryCompanyCode = mapCourierProviderToNaverCode(params.courierProvider);
  const cleanPoid = String(params.productOrderId || '').trim();
  const cleanTracking = String(params.trackingNumber || '')
    .replace(/[\s-]+/g, '')
    .trim();

  if (!cleanPoid) {
    const msg = '스마트스토어 상품주문번호(productOrderId)가 없습니다.';
    return { success: false, deliveryCompanyCode, message: msg, error: msg };
  }
  if (!cleanTracking) {
    const msg = '운송장번호가 비어 있어 스마트스토어 발송처리를 진행할 수 없습니다.';
    return { success: false, deliveryCompanyCode, message: msg, error: msg };
  }

  try {
    const { clientId, clientSecret } = resolveSmartStoreCredentials(params.connection);
    const now = new Date();
    const dispatchDate = formatKstIsoWithMillis(now);

    const res = await naverCommerceFetch({
      clientId,
      clientSecret,
      path: '/v1/pay-order/seller/product-orders/dispatch',
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({
        dispatchProductOrders: [
          {
            productOrderId: cleanPoid,
            deliveryMethod: 'DELIVERY',
            deliveryCompanyCode,
            trackingNumber: cleanTracking,
            dispatchDate,
          },
        ],
      }),
    });

    if (!res.ok) {
      const errMsg = parseNaverApiError(res.status, res.text, '스마트스토어 발송처리 실패');
      return {
        success: false,
        deliveryCompanyCode,
        message: errMsg,
        error: errMsg,
      };
    }

    const failInfos = Array.isArray(res.json?.data?.failProductOrderInfos)
      ? res.json.data.failProductOrderInfos
      : Array.isArray(res.json?.failProductOrderInfos)
        ? res.json.failProductOrderInfos
        : [];

    if (failInfos.length > 0) {
      const matchedFail =
        failInfos.find(
          (f: any) => !f?.productOrderId || String(f.productOrderId).trim() === cleanPoid
        ) || failInfos[0];
      const code = String(matchedFail?.code || '').trim();
      const reason = String(
        matchedFail?.message || matchedFail?.reason || '발송처리가 거절되었습니다.'
      ).trim();
      const errDetail = code ? `[${code}] ${reason}` : reason;
      return {
        success: false,
        deliveryCompanyCode,
        message: `스마트스토어 발송처리 실패: ${errDetail}`,
        error: errDetail,
      };
    }

    const successIds: string[] = Array.isArray(res.json?.data?.successProductOrderIds)
      ? res.json.data.successProductOrderIds.map((id: any) => String(id || '').trim())
      : [];
    if (successIds.length > 0 && !successIds.includes(cleanPoid)) {
      const errMsg = '스마트스토어 발송처리 성공 목록에 해당 상품주문번호가 포함되지 않았습니다.';
      return {
        success: false,
        deliveryCompanyCode,
        message: errMsg,
        error: errMsg,
      };
    }

    return {
      success: true,
      dispatchedAt: now.toISOString(),
      deliveryCompanyCode,
      message: '스마트스토어 발송처리 완료',
    };
  } catch (err: any) {
    const errMsg = err?.message || '스마트스토어 발송처리 중 오류가 발생했습니다.';
    return {
      success: false,
      deliveryCompanyCode,
      message: errMsg,
      error: errMsg,
    };
  }
}

// ============================================================================
// 3. 회원별 통합 주문 동기화 · 판매완료 전환 · 타 마켓 자동 정리
// ============================================================================

const MARKET_LABELS: Record<AutoUploadMarket, string> = {
  bunjang: '번개장터',
  joongna: '중고나라',
  fruits: '후르츠',
  charan: '차란',
};

function resolveSyncFromDate(params: {
  now: Date;
  lookbackDays?: number;
  lastOrderSyncedAt?: string;
}): Date {
  const nowMs = params.now.getTime();
  const minAllowedMs = nowMs - MAX_LOOKBACK_MS;

  if (params.lookbackDays !== undefined && params.lookbackDays !== null) {
    const clampedDays = Math.max(
      1,
      Math.min(MAX_LOOKBACK_DAYS, Math.round(Number(params.lookbackDays) || 1))
    );
    return new Date(nowMs - clampedDays * 24 * 60 * 60 * 1000);
  }

  const rawLast = String(params.lastOrderSyncedAt || '').trim();
  if (rawLast) {
    const lastMs = new Date(rawLast).getTime();
    if (Number.isFinite(lastMs)) {
      const overlapped = lastMs - INCREMENTAL_OVERLAP_MS;
      return new Date(Math.max(minAllowedMs, Math.min(overlapped, nowMs - 60_000)));
    }
  }

  return new Date(nowMs - DEFAULT_FIRST_SYNC_LOOKBACK_MS);
}

/**
 * 단일 회원의 네이버 스마트스토어 변경 주문을 수집해 배송 원장에 멱등 반영하고,
 * 결제 완료된 매칭 상품은 즉시 `sold` 전환 + 구제로·4대 오픈마켓 자동 정리까지 일괄 수행합니다.
 */
export async function syncSmartStoreOrdersForUser(params: {
  userId: number;
  connection: PlatformConnectionConfig;
  lookbackDays?: number;
  trigger: 'manual' | 'poller';
}): Promise<SmartStoreOrderSyncResult> {
  const now = new Date();
  const nowIso = now.toISOString();

  if (inFlightSmartStoreSyncUsers.has(params.userId)) {
    return {
      success: false,
      syncedCount: 0,
      newOrderCount: 0,
      updatedOrderCount: 0,
      soldProductCount: 0,
      canceledCount: 0,
      cleanedGujeroCount: 0,
      queuedDeleteMarkets: [],
      syncedAt: nowIso,
      message: '이미 스마트스토어 주문 동기화가 진행 중입니다. 잠시 후 다시 시도해 주세요.',
      error: 'SYNC_IN_PROGRESS',
    };
  }

  inFlightSmartStoreSyncUsers.add(params.userId);

  try {
    const creds = resolveSmartStoreCredentials(params.connection);
    const fromDate = resolveSyncFromDate({
      now,
      lookbackDays: params.lookbackDays,
      lastOrderSyncedAt: params.connection.credentials?.lastOrderSyncedAt,
    });

    const productOrderIds = await fetchChangedSmartStoreProductOrderIds({
      creds,
      fromDate,
      toDate: now,
    });

    const details =
      productOrderIds.length > 0
        ? await fetchSmartStoreProductOrderDetails({ creds, productOrderIds })
        : [];

    const products = details.length > 0 ? await dbStore.listProducts(params.userId) : [];
    const userRecord = details.length > 0 ? await dbStore.findUserById(params.userId) : null;
    const publicUser = userRecord ? stripUserSecret(userRecord) : null;
    const autoCleanupOtherMarkets =
      params.connection.credentials?.autoCleanupOtherMarketsOnSold !== false;

    let syncedCount = 0;
    let newOrderCount = 0;
    let updatedOrderCount = 0;
    let soldProductCount = 0;
    let canceledCount = 0;
    let cleanedGujeroCount = 0;
    const queuedDeleteMarketSet = new Set<AutoUploadMarket>();

    for (const detail of details) {
      if (!detail.productOrderId) continue;

      const classified = classifyNaverProductOrderStatus(
        detail.productOrderStatus,
        detail.claimStatus
      );

      // 무통장 입금대기 건은 미결제이므로 판매완료·배송대기로 오판하지 않고 건너뜁니다.
      if (classified.skipUnpaid) {
        continue;
      }

      const matchedProduct = matchLocalProductForSmartStoreOrder(products, detail);
      const fallbackCode =
        detail.sellerProductCode ||
        detail.orderId.slice(-8) ||
        detail.productOrderId.slice(-8);

      const resolvedProductId = matchedProduct ? matchedProduct.id : 0;
      const resolvedProductCode = matchedProduct
        ? matchedProduct.productCode || String(matchedProduct.seqNum)
        : fallbackCode;
      const resolvedProductName =
        matchedProduct?.productName ||
        (detail.productOption
          ? `${detail.productName} (${detail.productOption})`
          : detail.productName) ||
        '스마트스토어 주문 상품';
      const resolvedThumb =
        matchedProduct?.thumbnailUrl || matchedProduct?.images?.[0]?.url || '';
      const resolvedSoldPrice =
        detail.totalPaymentAmount > 0
          ? detail.totalPaymentAmount
          : matchedProduct?.salePrice || 0;

      const { isNew } = await dbStore.upsertExternalShippingOrder(params.userId, {
        productId: resolvedProductId,
        productCode: resolvedProductCode,
        productName: resolvedProductName,
        thumbnailUrl: resolvedThumb,
        salePlatform: '스마트스토어',
        soldPrice: resolvedSoldPrice,
        buyerName: detail.buyerName,
        buyerNickname: detail.buyerNickname,
        buyerPhone: detail.buyerPhone,
        buyerZonecode: detail.buyerZonecode,
        buyerAddress: detail.buyerAddress,
        buyerAddressDetail: detail.buyerAddressDetail,
        buyerMemo: detail.buyerMemo,
        courierProvider: detail.trackingNumber ? detail.courierProvider : undefined,
        trackingNumber: detail.trackingNumber || undefined,
        shippingStatus: classified.shippingStatus,
        soldAt: detail.paymentDate || nowIso,
        shippedAt: detail.shippedAt || undefined,
        externalOrderId: detail.orderId,
        externalProductOrderId: detail.productOrderId,
        externalOrderStatus: detail.claimStatus || detail.productOrderStatus,
        dispatchedToMarketAt:
          classified.shippingStatus === 'shipped'
            ? detail.shippedAt || nowIso
            : undefined,
      });

      syncedCount += 1;
      if (isNew) newOrderCount += 1;
      else updatedOrderCount += 1;
      if (classified.isCanceled) canceledCount += 1;

      // 결제 완료 + 구제핏 매칭 상품 + 아직 미판매 상태이면 즉시 판매완료 전환 및 타 마켓 교차정리 실행
      if (classified.isPaidSale && matchedProduct && matchedProduct.status !== 'sold') {
        const updatedProduct = await dbStore.updateProduct(params.userId, matchedProduct.id, {
          status: 'sold',
        });
        // 동일 배치 내 재평가 시 중복 정리 방지
        matchedProduct.status = 'sold';
        soldProductCount += 1;

        if (autoCleanupOtherMarkets) {
          const targetProduct = updatedProduct || matchedProduct;

          // 1) 구제로(GUJERO) 등록완료 상태이면 즉시 삭제 (실패 시 품절 동기화 폴백)
          if (targetProduct.gujeroStatus === '등록완료' && publicUser) {
            try {
              const delRes = await deleteProductsFromGujero({
                user: publicUser,
                products: [targetProduct],
              });
              if (delRes.success && delRes.deletedIds.includes(targetProduct.id)) {
                await dbStore.updateProduct(params.userId, targetProduct.id, {
                  gujeroStatus: '삭제됨',
                });
                matchedProduct.gujeroStatus = '삭제됨';
                cleanedGujeroCount += 1;
              } else {
                await syncProductChangeToGujero({
                  user: publicUser,
                  product: targetProduct,
                });
              }
            } catch (gujeroErr: any) {
              console.warn(
                `[SmartStoreOrderSync] user#${params.userId} product#${targetProduct.id} 구제로 자동정리 실패 → 품절 폴백:`,
                gujeroErr?.message || gujeroErr
              );
              await syncProductChangeToGujero({
                user: publicUser,
                product: targetProduct,
              }).catch(() => {});
            }
          }

          // 2) 4대 마켓(번개장터·중고나라·후르츠·차란) 활성 PID 보유 채널에 PC 헬퍼 삭제 큐 등록
          const autoMarketTargets: Array<{
            market: AutoUploadMarket;
            pid: string | undefined;
          }> = [
            { market: 'bunjang', pid: targetProduct.bunjangPid },
            { market: 'joongna', pid: targetProduct.joongnaPid },
            { market: 'fruits', pid: targetProduct.fruitsPid },
            { market: 'charan', pid: targetProduct.charanPid },
          ];

          for (const { market, pid } of autoMarketTargets) {
            if (!isActiveMarketplacePid(pid)) continue;
            try {
              const { job } = await enqueueMarketHelperJob({
                userId: params.userId,
                market,
                action: 'delete',
                productIds: [targetProduct.id],
                logPrefix: '[스마트스토어 판매 타 마켓 자동정리]',
              });
              if (job) {
                queuedDeleteMarketSet.add(market);
              }
            } catch (marketErr: any) {
              console.warn(
                `[SmartStoreOrderSync] user#${params.userId} product#${targetProduct.id} ${market} 삭제 큐 등록 실패:`,
                marketErr?.message || marketErr
              );
            }
          }
        }
      }
    }

    // 동기화 성공 기준 시각(lastOrderSyncedAt)을 최신 DB 스냅샷에 병합해 영구 저장합니다.
    // - DB에서 최신 설정이 조회되면 이전 스냅샷(params.connection)을 덮어쓰지 않고 최신 credentials만 보존해
    //   동기화 도중 사용자가 변경·삭제한 시크릿이나 옵션이 되살아나는 현상을 차단합니다.
    const latestConns = await dbStore.getPlatformConnections(params.userId);
    const latestNaver = latestConns.find((c) => c.platform === 'naver_smartstore');
    const baseConnection = latestNaver || params.connection;
    await dbStore.savePlatformConnection(params.userId, {
      ...baseConnection,
      platform: 'naver_smartstore',
      credentials: {
        ...(baseConnection.credentials || {}),
        lastOrderSyncedAt: nowIso,
      },
    });

    const queuedDeleteMarkets = Array.from(queuedDeleteMarketSet);
    const summaryParts: string[] = [];
    if (newOrderCount > 0) summaryParts.push(`신규 ${newOrderCount}건`);
    if (updatedOrderCount > 0) summaryParts.push(`갱신 ${updatedOrderCount}건`);
    if (soldProductCount > 0) summaryParts.push(`판매완료 전환 ${soldProductCount}건`);
    if (canceledCount > 0) summaryParts.push(`취소·반품 ${canceledCount}건`);
    if (cleanedGujeroCount > 0) summaryParts.push(`구제로 정리 ${cleanedGujeroCount}건`);
    if (queuedDeleteMarkets.length > 0) {
      const marketNames = queuedDeleteMarkets.map((m) => MARKET_LABELS[m]).join('·');
      summaryParts.push(`${marketNames} 삭제큐 등록`);
    }

    const message =
      syncedCount === 0
        ? '스마트스토어 신규·변경 주문이 없습니다.'
        : `스마트스토어 주문 ${syncedCount}건 동기화 완료 (${summaryParts.join(' / ')})`;

    return {
      success: true,
      syncedCount,
      newOrderCount,
      updatedOrderCount,
      soldProductCount,
      canceledCount,
      cleanedGujeroCount,
      queuedDeleteMarkets,
      syncedAt: nowIso,
      message,
    };
  } catch (err: any) {
    const errMsg = err?.message || '스마트스토어 주문 동기화 중 오류가 발생했습니다.';
    return {
      success: false,
      syncedCount: 0,
      newOrderCount: 0,
      updatedOrderCount: 0,
      soldProductCount: 0,
      canceledCount: 0,
      cleanedGujeroCount: 0,
      queuedDeleteMarkets: [],
      syncedAt: nowIso,
      message: errMsg,
      error: errMsg,
    };
  } finally {
    inFlightSmartStoreSyncUsers.delete(params.userId);
  }
}

// ============================================================================
// 4. 3분 주기 백그라운드 자동 주문 수집 폴러
// ============================================================================

async function runSmartStorePollerTick(): Promise<void> {
  if (pollerTickInFlight) return;
  pollerTickInFlight = true;

  try {
    const targets = await dbStore.listSmartStoreAutoSyncTargets();
    for (const { userId, connection } of targets) {
      try {
        const res = await syncSmartStoreOrdersForUser({
          userId,
          connection,
          trigger: 'poller',
        });
        if (
          res.success &&
          (res.newOrderCount > 0 || res.soldProductCount > 0 || res.canceledCount > 0)
        ) {
          console.log(`[SmartStoreOrderPoller] user#${userId} ${res.message}`);
        } else if (!res.success && res.error !== 'SYNC_IN_PROGRESS') {
          console.warn(
            `[SmartStoreOrderPoller] user#${userId} 자동 동기화 경고: ${res.error || res.message}`
          );
        }
      } catch (userErr: any) {
        console.warn(
          `[SmartStoreOrderPoller] user#${userId} 처리 중 예외:`,
          userErr?.message || userErr
        );
      }
    }
  } catch (err: any) {
    console.warn('[SmartStoreOrderPoller] 정기 폴링 틱 실행 오류:', err?.message || err);
  } finally {
    pollerTickInFlight = false;
  }
}

/**
 * 네이버 스마트스토어 3분 주기 백그라운드 주문·배송지 자동 수집 폴러를 단일 인스턴스로 기동합니다.
 * - 테스트 환경(`NODE_ENV=test`) 또는 명시 비활성화(`DISABLE_SMARTSTORE_POLLER=1`) 시 기동을 생략합니다.
 * - 초기 45초 지연 후 3분 간격으로 실행하며 모든 타이머에 `.unref()`를 호출해 정상 종료를 보장합니다.
 */
export function startSmartStoreOrderPoller(): void {
  if (process.env.NODE_ENV === 'test' || process.env.DISABLE_SMARTSTORE_POLLER === '1') {
    return;
  }
  if (pollerStarted) {
    return;
  }
  pollerStarted = true;

  pollerInitialTimer = setTimeout(() => {
    void runSmartStorePollerTick();
    pollerIntervalTimer = setInterval(() => {
      void runSmartStorePollerTick();
    }, POLLER_INTERVAL_MS);
    pollerIntervalTimer.unref();
  }, POLLER_INITIAL_DELAY_MS);
  pollerInitialTimer.unref();
}
