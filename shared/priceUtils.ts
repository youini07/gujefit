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
