import type { CourierProvider, ShippingOrderItem } from './types.js';

/**
 * [shared/courierFormats.ts]
 * 5대 택배사(CJ대한통운 · 한진택배 · 롯데택배 · 우체국택배 · 로젠택배) 공식 실무 대량발송 엑셀 양식 생성기
 * + 사장님 자체 택배 양식(.xlsx) 자동 헤더 매핑 엔진
 *
 * 왜 별도 순수 모듈로 분리하는가:
 * - 동일 수취인(이름+연락처+주소) 자동 합포장('외 N건') 처리와 함께,
 *   한진택배 1행 무헤더·우편번호 5자리 0패딩·인터넷우체국 고정 8열/영문 파일명·CJ/롯데/로젠 실무 확장열을
 *   단일 규격으로 관리해 택배사 프로그램 업로드 오류를 원천 방지하기 위함입니다.
 */

export const COURIER_NAMES: Record<CourierProvider, string> = {
  CJ: 'CJ대한통운',
  HANJIN: '한진택배',
  LOTTE: '롯데택배',
  EPOST: '우체국택배',
  LOGEN: '로젠택배',
};

/**
 * 각 택배사 전용 프로그램(CNPlus · n-Focus · ALPS · 인터넷우체국 · i-Logen) 1회 양식 등록 경로 안내
 */
export const COURIER_FORMAT_GUIDES: Record<CourierProvider, string> = {
  CJ: 'CNPlus / LoIS Parcel > 예약접수 > 파일접수(엑셀)에서 표준 11열 양식을 1회 매핑 저장하세요.',
  HANJIN: 'n-Focus / 한진 원클릭 > 엑셀 일괄접수에서 1행 무헤더 기본 양식(A~H열)으로 바로 업로드하세요.',
  LOTTE: 'ALPS > 집배/예약 > 일괄주문 엑셀등록에서 표준 11열 양식을 1회 설정 저장하세요.',
  EPOST: '인터넷우체국 > 계약소포 > 대량접수(엑셀)에 고정 8열 영문 파일명 그대로 업로드하세요.',
  LOGEN: 'i-Logen > 복수건 등록 > 엑셀자료 올리기에서 표준 10열(운임구분 030) 양식으로 접수하세요.',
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
  baseAddress: string;
  detailAddress: string;
  fullAddress: string;
  memo: string;
  itemSummary: string;
  itemCount: number;
  orderNo: string;
  orderIds: number[];
}

export interface CustomCourierMappingDefaults {
  boxType?: string;
  fareType?: string;
  senderName?: string;
  senderPhone?: string;
  senderAddress?: string;
}

/**
 * 우편번호 앞자리 `0`이 엑셀 숫자로 잘리지 않도록 5자리 0패딩 문자열 셀 객체를 생성합니다.
 */
export function formatZip5Cell(zip: string): { t: 's'; v: string } | '' {
  const digits = String(zip ?? '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  const padded = digits.padStart(5, '0');
  return { t: 's', v: padded };
}

/**
 * 전화번호·운임코드(`030`) 등의 앞자리 `0`이 엑셀에서 소실되지 않도록 문자열 셀 객체를 생성합니다.
 */
export function formatTextCell(val: string): { t: 's'; v: string } | '' {
  const trimmed = String(val ?? '').trim();
  return trimmed ? { t: 's', v: trimmed } : '';
}

function resolveOrderNo(order: ShippingOrderItem): string {
  const externalId = String(order.externalOrderId || '').trim();
  if (externalId) return externalId;
  const code = String(order.productCode || '').trim();
  if (code) return code;
  return `#${order.id}`;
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
      const baseAddress = (o.buyerAddress || '').trim();
      const detailAddress = (o.buyerAddressDetail || '').trim();
      const fullAddress = [baseAddress, detailAddress].filter(Boolean).join(' ').trim();
      return {
        recipientName: displayName,
        phone: o.buyerPhone || '',
        zonecode: o.buyerZonecode || '',
        baseAddress,
        detailAddress,
        fullAddress,
        memo: o.buyerMemo || '',
        itemSummary: o.productName ? `[${o.productCode}] ${o.productName}` : '의류 상품',
        itemCount: 1,
        orderNo: resolveOrderNo(o),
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
    const baseAddress = (first.buyerAddress || '').trim();
    const detailAddress = (first.buyerAddressDetail || '').trim();
    const fullAddress = [baseAddress, detailAddress].filter(Boolean).join(' ').trim();
    const firstTitle = first.productName ? `[${first.productCode}] ${first.productName}` : '의류 상품';
    const itemSummary = list.length === 1 ? firstTitle : `${firstTitle} 외 ${list.length - 1}건`;
    result.push({
      recipientName: displayName,
      phone: first.buyerPhone || '',
      zonecode: first.buyerZonecode || '',
      baseAddress,
      detailAddress,
      fullAddress,
      memo: first.buyerMemo || '',
      itemSummary,
      itemCount: list.length,
      orderNo: resolveOrderNo(first),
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
  // CJ대한통운 CNPlus / LoIS Parcel 표준 11열
  CJ: [
    { header: '받는분성명', getValue: (r) => r.recipientName },
    { header: '받는분전화번호', getValue: (r) => formatTextCell(r.phone) },
    { header: '받는분기타연락처', getValue: () => '' },
    { header: '받는분우편번호', getValue: (r) => formatZip5Cell(r.zonecode) },
    { header: '받는분주소(전체)', getValue: (r) => r.fullAddress },
    { header: '품목명', getValue: (r) => r.itemSummary },
    { header: '박스수량', getValue: () => '1' },
    { header: '박스타입', getValue: () => '극소' },
    { header: '기본운임', getValue: () => '' },
    { header: '운임구분', getValue: () => '신용' },
    { header: '배송메세지', getValue: (r) => r.memo },
  ],
  // 한진택배 n-Focus / 원클릭 기본 1행 무헤더(A~H열) — 기존 하위호환 유지 + H열 품목명 보강
  HANJIN: [
    { header: '이름(A)', getValue: (r) => r.recipientName },
    { header: '전화번호1(B)', getValue: (r) => formatTextCell(r.phone) },
    { header: '빈칸(C)', getValue: () => '' },
    { header: '빈칸(D)', getValue: () => '' },
    { header: '우편번호(E)', getValue: (r) => formatZip5Cell(r.zonecode) },
    {
      header: '주소(F)',
      getValue: (r) =>
        r.fullAddress ? `${r.fullAddress} ${r.memo ? `(${r.memo})` : '(감사합니다)'}` : '',
    },
    { header: '수량(G)', getValue: (r) => (r.itemCount >= 2 ? r.itemCount : null) },
    { header: '품목명(H)', getValue: (r) => r.itemSummary },
  ],
  // 롯데택배 ALPS 일괄주문 표준 11열
  LOTTE: [
    { header: '주문번호', getValue: (r) => formatTextCell(r.orderNo) },
    { header: '수하인명', getValue: (r) => r.recipientName },
    { header: '수하인전화번호', getValue: () => '' },
    { header: '수하인핸드폰', getValue: (r) => formatTextCell(r.phone) },
    { header: '우편번호', getValue: (r) => formatZip5Cell(r.zonecode) },
    { header: '수하인주소', getValue: (r) => r.fullAddress },
    { header: '상품명', getValue: (r) => r.itemSummary },
    { header: '수량', getValue: () => '1' },
    { header: '박스크기', getValue: () => 'A' },
    { header: '운임구분', getValue: () => '신용' },
    { header: '배송메세지', getValue: (r) => r.memo },
  ],
  // 인터넷우체국 대량접수 고정 8열 (기본주소/상세주소 분리 필수)
  EPOST: [
    { header: '받는분', getValue: (r) => r.recipientName },
    { header: '우편번호', getValue: (r) => formatZip5Cell(r.zonecode) },
    { header: '기본주소', getValue: (r) => r.baseAddress },
    { header: '상세주소', getValue: (r) => r.detailAddress },
    { header: '휴대전화', getValue: (r) => formatTextCell(r.phone) },
    { header: '일반전화', getValue: () => '' },
    { header: '품명', getValue: (r) => r.itemSummary },
    { header: '배송메시지', getValue: (r) => r.memo },
  ],
  // 로젠택배 i-Logen 복수건 등록 표준 10열 (운임구분 030=신용 문자열 보존)
  LOGEN: [
    { header: '수하인명', getValue: (r) => r.recipientName },
    { header: '우편번호', getValue: (r) => formatZip5Cell(r.zonecode) },
    { header: '주소', getValue: (r) => r.fullAddress },
    { header: '전화', getValue: () => '' },
    { header: '핸드폰', getValue: (r) => formatTextCell(r.phone) },
    { header: '박스수량', getValue: () => '1' },
    { header: '택배운임', getValue: () => '' },
    { header: '운임구분', getValue: () => formatTextCell('030') },
    { header: '품목명', getValue: (r) => r.itemSummary },
    { header: '배송메세지', getValue: (r) => r.memo },
  ],
};

/**
 * 택배사별 안전한 다운로드 파일명을 생성합니다.
 * - 우체국택배(`EPOST`)는 인터넷우체국 한글 파일명 업로드 오류를 방지하기 위해 영문 파일명을 강제합니다.
 */
export function getCourierExportFileName(
  provider: CourierProvider,
  dateStamp: string,
  isAddressBook: boolean = false
): string {
  if (provider === 'EPOST') {
    return isAddressBook
      ? `epost_customers_${dateStamp}.xlsx`
      : `epost_shipping_${dateStamp}.xlsx`;
  }
  const courierLabel = COURIER_NAMES[provider] || provider;
  return `택배발송_${courierLabel}_${dateStamp}.xlsx`;
}

/**
 * 사장님이 업로드한 맞춤 택배 엑셀 양식(.xlsx/.xls)의 개별 헤더 셀을 분석해
 * 합포장된 수취인 행(`BundledRecipientRow`)의 알맞은 값으로 자동 매핑합니다.
 */
export function mapBundledRowToCustomCourierHeader(
  header: string,
  row: BundledRecipientRow,
  defaults?: CustomCourierMappingDefaults
): unknown {
  const h = String(header ?? '')
    .replace(/[\s*()[\]{}\-_.:/·*★※]/g, '')
    .toLowerCase();
  if (!h) return '';

  // 1) 보내는분(송하인/발송인) 계열 컬럼 우선 판별
  if (/보내는|송하인|발송인|발신인|출고|의뢰인/.test(h)) {
    if (/전화|핸드폰|휴대|연락처|tel|phone|hp/.test(h)) {
      return formatTextCell(defaults?.senderPhone || '');
    }
    if (/주소|addr/.test(h)) {
      return (defaults?.senderAddress || '').trim();
    }
    if (/우편|zip|postal/.test(h)) {
      return '';
    }
    return (defaults?.senderName || '').trim();
  }

  // 2) 보조/일반 전화 컬럼은 공란으로 두고, 휴대폰/대표전화 컬럼에 연락처 매핑
  if (/기타연락처|일반전화|보조연락처|전화2|전화번호2|연락처2|자택전화|집전화/.test(h)) {
    return '';
  }
  if (/휴대|핸드폰|모바일|mobile|hp|cell/.test(h)) {
    return formatTextCell(row.phone);
  }
  if (/전화|연락처|tel|phone/.test(h)) {
    return formatTextCell(row.phone);
  }

  // 3) 우편번호 5자리 0패딩
  if (/우편|zip|postal/.test(h)) {
    return formatZip5Cell(row.zonecode);
  }

  // 4) 주소 (상세주소 -> 기본주소 -> 전체주소 순으로 세분 매칭)
  if (/상세주소|주소2|나머지주소|세부주소|detailaddr/.test(h)) {
    return row.detailAddress;
  }
  if (/기본주소|주소1|도로명주소|지번주소|baseaddr/.test(h)) {
    return row.baseAddress;
  }
  if (/주소|배송지|addr/.test(h)) {
    return row.fullAddress;
  }

  // 5) 주문번호
  if (/주문번호|주문코드|고객주문|자체주문|orderno|orderid/.test(h)) {
    return formatTextCell(row.orderNo);
  }

  // 6) 배송메세지 / 요청사항 / 비고
  if (/메세지|메시지|요청|배송메모|메모|비고|전달|remark|memo|msg/.test(h)) {
    return row.memo;
  }

  // 7) 박스타입 / 박스크기
  if (/박스타입|박스크기|박스규격|박스구분|물품크기|boxtype|boxsize/.test(h)) {
    return (defaults?.boxType || '').trim() || '극소';
  }

  // 8) 운임구분 / 배송비구분
  if (/운임구분|배송비구분|결제구분|선착불|착불|faretype/.test(h)) {
    return formatTextCell((defaults?.fareType || '').trim() || '신용');
  }

  // 9) 기본운임 / 택배운임 (택배사 계약요율 자동적용을 위해 공란)
  if (/운임|배송비|택배비/.test(h)) {
    return '';
  }

  // 10) 수량 / 박스수량
  if (/수량|박스수|개수|qty|count/.test(h)) {
    return '1';
  }

  // 11) 품명 / 품목명 / 상품명
  if (/품명|품목|상품명|물품명|내용물|item|product|goods/.test(h)) {
    return row.itemSummary;
  }

  // 12) 받는분 / 수취인 / 수하인
  if (/받는분|받는사람|수취인|수하인|수령인|성명|이름|고객명|구매자|name|recipient/.test(h)) {
    return row.recipientName;
  }

  return '';
}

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
