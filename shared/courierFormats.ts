import type { CourierProvider, ShippingOrderItem } from './types.js';

/**
 * [shared/courierFormats.ts]
 * 5대 택배사(CJ대한통운 · 한진택배 · 롯데택배 · 우체국택배 · 로젠택배) 대량발송 엑셀 양식 생성기
 *
 * 왜 별도 순수 모듈로 분리하는가:
 * - 오픈마켓에서 판매완료된 상품들의 구매자 주소를 동일 수취인(이름+연락처+주소) 단위로 자동 합포장('외 N건') 처리하고,
 *   한진택배 특유의 1행 무헤더·우편번호 5자리 0패딩 규격까지 정확히 맞춰 엑셀(.xlsx)로 내보내기 위함입니다.
 */

export const COURIER_NAMES: Record<CourierProvider, string> = {
  CJ: 'CJ대한통운',
  HANJIN: '한진택배',
  LOTTE: '롯데택배',
  EPOST: '우체국택배',
  LOGEN: '로젠택배',
};

export const COURIER_TRACKING_URLS: Record<CourierProvider, (trackingNo: string) => string> = {
  CJ: (no) => `https://trace.cjlogistics.com/next/tracking.html?wblNo=${encodeURIComponent(no.replace(/[^0-9]/g, ''))}`,
  HANJIN: (no) => `https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&schLang=KR&wblnumText2=${encodeURIComponent(no.replace(/[^0-9]/g, ''))}`,
  LOTTE: (no) => `https://www.lotteglogis.com/home/reservation/tracking/linkView?InvNo=${encodeURIComponent(no.replace(/[^0-9]/g, ''))}`,
  EPOST: (no) => `https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1=${encodeURIComponent(no.replace(/[^0-9]/g, ''))}`,
  LOGEN: (no) => `https://www.ilogen.com/web/personal/trace/${encodeURIComponent(no.replace(/[^0-9]/g, ''))}`,
};

export interface BundledRecipientRow {
  recipientName: string;
  phone: string;
  zonecode: string;
  fullAddress: string;
  memo: string;
  itemSummary: string;
  itemCount: number;
  orderIds: number[];
}

export function bundleOrdersForCourier(
  orders: ShippingOrderItem[],
  groupSameBuyer: boolean = true
): BundledRecipientRow[] {
  if (!groupSameBuyer) {
    return orders.map((o) => {
      const displayName = o.buyerNickname
        ? `${o.buyerName}(${o.buyerNickname})`
        : o.buyerName;
      const fullAddress = [o.buyerAddress, o.buyerAddressDetail].filter(Boolean).join(' ').trim();
      return {
        recipientName: displayName,
        phone: o.buyerPhone || '',
        zonecode: o.buyerZonecode || '',
        fullAddress,
        memo: o.buyerMemo || '',
        itemSummary: o.productName ? `[${o.productCode}] ${o.productName}` : '의류 상품',
        itemCount: 1,
        orderIds: [o.id],
      };
    });
  }

  const grouped = new Map<string, ShippingOrderItem[]>();
  for (const o of orders) {
    const key = [
      (o.buyerName || '').trim(),
      (o.buyerPhone || '').replace(/[^0-9]/g, ''),
      (o.buyerAddress || '').trim(),
      (o.buyerAddressDetail || '').trim(),
    ].join('|');
    const arr = grouped.get(key) || [];
    arr.push(o);
    grouped.set(key, arr);
  }

  const result: BundledRecipientRow[] = [];
  for (const list of grouped.values()) {
    const first = list[0];
    const displayName = first.buyerNickname
      ? `${first.buyerName}(${first.buyerNickname})`
      : first.buyerName;
    const fullAddress = [first.buyerAddress, first.buyerAddressDetail].filter(Boolean).join(' ').trim();
    const firstTitle = first.productName ? `[${first.productCode}] ${first.productName}` : '의류 상품';
    const itemSummary = list.length === 1 ? firstTitle : `${firstTitle} 외 ${list.length - 1}건`;
    result.push({
      recipientName: displayName,
      phone: first.buyerPhone || '',
      zonecode: first.buyerZonecode || '',
      fullAddress,
      memo: first.buyerMemo || '',
      itemSummary,
      itemCount: list.length,
      orderIds: list.map((i) => i.id),
    });
  }
  return result;
}

interface CourierColumnDef {
  header: string;
  getValue: (row: BundledRecipientRow) => unknown;
}

const COURIER_COLUMNS: Record<CourierProvider, CourierColumnDef[]> = {
  CJ: [
    { header: '받는분성명', getValue: (r) => r.recipientName },
    { header: '받는분전화번호', getValue: (r) => r.phone },
    { header: '받는분기타연락처', getValue: () => '' },
    { header: '받는분우편번호', getValue: (r) => r.zonecode },
    { header: '받는분주소(전체)', getValue: (r) => r.fullAddress },
    { header: '품목명', getValue: (r) => r.itemSummary },
    { header: '수량', getValue: () => '1' },
    { header: '배송메세지', getValue: (r) => r.memo },
  ],
  HANJIN: [
    { header: '이름(A)', getValue: (r) => r.recipientName },
    { header: '전화번호1(B)', getValue: (r) => (r.phone ? { t: 's', v: r.phone } : '') },
    { header: '빈칸(C)', getValue: () => '' },
    { header: '빈칸(D)', getValue: () => '' },
    {
      header: '우편번호(E)',
      getValue: (r) =>
        r.zonecode ? { t: 's', v: String(r.zonecode).padStart(5, '0') } : '',
    },
    {
      header: '주소(F)',
      getValue: (r) =>
        r.fullAddress ? `${r.fullAddress} ${r.memo ? `(${r.memo})` : '(감사합니다)'}` : '',
    },
    { header: '수량(G)', getValue: (r) => (r.itemCount >= 2 ? r.itemCount : null) },
    { header: '빈칸(H)', getValue: () => '' },
  ],
  LOTTE: [
    { header: '수취인명', getValue: (r) => r.recipientName },
    { header: '수취인연락처', getValue: (r) => r.phone },
    { header: '수취인우편번호', getValue: (r) => r.zonecode },
    { header: '수취인주소', getValue: (r) => r.fullAddress },
    { header: '품명', getValue: (r) => r.itemSummary },
    { header: '수량', getValue: () => '1' },
    { header: '배송요청사항', getValue: (r) => r.memo },
  ],
  EPOST: [
    { header: '받는사람', getValue: (r) => r.recipientName },
    { header: '전화번호', getValue: (r) => r.phone },
    { header: '우편번호', getValue: (r) => r.zonecode },
    { header: '주소', getValue: (r) => r.fullAddress },
    { header: '상품명', getValue: (r) => r.itemSummary },
    { header: '수량', getValue: () => '1' },
    { header: '요청사항', getValue: (r) => r.memo },
  ],
  LOGEN: [
    { header: '받는분', getValue: (r) => r.recipientName },
    { header: '받는분연락처', getValue: (r) => r.phone },
    { header: '우편번호', getValue: (r) => r.zonecode },
    { header: '받는분주소', getValue: (r) => r.fullAddress },
    { header: '상품명', getValue: (r) => r.itemSummary },
    { header: '수량', getValue: () => '1' },
    { header: '비고', getValue: (r) => r.memo },
  ],
};

export function generateCourierSheetRows(
  provider: CourierProvider,
  orders: ShippingOrderItem[],
  groupSameBuyer: boolean = true
): unknown[][] {
  const bundled = bundleOrdersForCourier(orders, groupSameBuyer);
  const cols = COURIER_COLUMNS[provider];
  const headers = cols.map((c) => c.header);
  const dataRows = bundled.map((row) => cols.map((c) => c.getValue(row)));

  // 한진택배는 1행 헤더 없이 바로 데이터 행부터 시작
  if (provider === 'HANJIN') {
    return dataRows;
  }
  return [headers, ...dataRows];
}
