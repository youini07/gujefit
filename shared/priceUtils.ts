/**
 * [shared/priceUtils.ts]
 * 오픈마켓 · 구제로 · 엑셀 출력 전 계층 가격 무결성(Financial Integrity) 보장 유틸리티
 *
 * 왜 별도 모듈로 강제하는가:
 * 1) "35000.00" 같은 소수점 문자열에서 단순 숫자만 추출할 경우 "3500000"(100배 폭등) 사고가 나는 것을 원천 차단합니다.
 * 2) 구제로 할인율 적용 후 1,000원 단위 반올림 시 원래 판매가를 초과 역전(예: 19,900원 @ 1% 할인 -> 20,000원)하는 현상을 방어합니다.
 */

export function parseSafeKrwInteger(rawPrice: unknown): number {
  if (typeof rawPrice === 'number') {
    if (!Number.isFinite(rawPrice) || rawPrice <= 0) return 0;
    return Math.round(rawPrice);
  }

  const str = String(rawPrice ?? '').trim();
  if (!str) return 0;
  if (/^-\s*\d/.test(str)) return 0;

  const stripped = str.replace(/[₩\\]|KRW|원/gi, '').trim();
  const exactMatch = stripped.match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/);
  if (exactMatch) {
    const intPart = exactMatch[1].replace(/,/g, '');
    const decPart = exactMatch[2] || '0';
    const val = Number(`${intPart}.${decPart}`);
    return Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
  }

  const tokenMatch = stripped.match(/(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?/);
  if (!tokenMatch) return 0;
  const intPart = tokenMatch[1].replace(/,/g, '');
  const decPart = tokenMatch[2] || '0';
  const val = Number(`${intPart}.${decPart}`);
  return Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
}

export function computeSafeGujeroDiscountedPrice(
  rawBasePrice: unknown,
  discountPercent: number = 0
): number {
  const baseNum = parseSafeKrwInteger(rawBasePrice);
  if (baseNum <= 0) return 0;

  const pct = Number.isFinite(Number(discountPercent))
    ? Math.max(0, Math.min(90, Number(discountPercent)))
    : 0;

  if (pct <= 0) return baseNum;

  const discounted = baseNum * (1 - pct / 100);
  if (baseNum < 1000) {
    const subThousand = Math.max(100, Math.floor(discounted / 100) * 100 || Math.floor(discounted));
    return Math.min(baseNum, subThousand);
  }

  let rounded = Math.max(1000, Math.round(discounted / 1000) * 1000);
  if (rounded > baseNum) {
    rounded = Math.max(1000, Math.floor(discounted / 1000) * 1000);
  }
  return Math.min(baseNum, rounded);
}

export function formatMarketTitleWithCode(
  rawTitle: unknown,
  prodCode?: unknown,
  maxLength: number = 40
): string {
  const cleanTitle = String(rawTitle ?? '').trim();
  const explicitCode = String(prodCode ?? '')
    .trim()
    .replace(/^Code\s*:\s*/i, '')
    .replace(/^[#(]+|[)]+$/g, '')
    .trim();

  if (!explicitCode) {
    return Array.from(cleanTitle).slice(0, maxLength).join('').trim();
  }

  const suffix = ` (No-${explicitCode})`;
  const suffixChars = Array.from(suffix);
  const baseWithoutSuffix = cleanTitle.replace(/(?:\s*\(No-[^)]+\))+\s*$/gi, '').trim();

  if (suffixChars.length >= maxLength) {
    return Array.from(suffix.trim()).slice(0, maxLength).join('');
  }

  const maxBaseLength = Math.max(1, maxLength - suffixChars.length);
  const truncatedBase = Array.from(baseWithoutSuffix).slice(0, maxBaseLength).join('').trim();
  return `${truncatedBase}${suffix}`;
}

const CM_VALUE_REGEX = /^\s*([0-9]+(?:\.[0-9]+)?)\s*(?:cm)?\s*$/i;

/**
 * 단일 실측 값(cm)을 `60cm (23.6")` 형식으로 변환합니다.
 * - 이미 `cm` 단위가 포함된 입력에서 `cmcm` 중복이 발생하지 않도록 숫자부만 추출합니다.
 * - 비숫자 또는 0 이하 값은 `NaN`/비정상 인치 표기를 막기 위해 원본 문자열을 그대로 유지합니다.
 */
function formatCmWithInch(rawValue: string): string {
  const numMatch = rawValue.match(CM_VALUE_REGEX);
  if (!numMatch) return rawValue;

  const cm = Number(numMatch[1]);
  if (!Number.isFinite(cm) || cm <= 0) return rawValue;

  return `${numMatch[1]}cm (${(cm / 2.54).toFixed(1)}")`;
}

/**
 * 당근마켓 업로드 전용 실측(cm + inch) · 제품번호/관리코드 통합 복사 포맷을 생성합니다.
 * - 모바일 본문에서 `가슴둘레(허리)`와 `총장` 값의 시작 열을 맞추기 위해 전각 공백(\u3000)과 1/3em 공백(\u2004)을 사용합니다.
 * - 관리코드가 비어 있을 때는 불필요한 쉼표를 남기지 않고 제품번호만 출력합니다.
 */
export function formatDaangnMeasurementText(
  realSize: string | undefined | null,
  seqNum: number | string,
  productCode?: string | null
): string {
  const warehouseCode = String(productCode ?? '').trim();
  const codeLine = warehouseCode ? `${seqNum}, ${warehouseCode}` : `${seqNum}`;

  const parts = String(realSize || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length >= 2) {
    return [
      '실측사이즈',
      '',
      `가슴둘레(허리)\u3000\u3000${formatCmWithInch(parts[0])}`,
      `총장\u3000\u3000\u3000\u3000\u3000\u3000\u2004\u2004${formatCmWithInch(parts[1])}`,
      codeLine,
    ].join('\n');
  }

  if (parts.length === 1) {
    return [
      '실측사이즈',
      '',
      `가슴둘레(허리)\u3000\u3000${formatCmWithInch(parts[0])}`,
      codeLine,
    ].join('\n');
  }

  return codeLine;
}
