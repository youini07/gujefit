/**
 * [pc-helper/src/marketCoreUtils.ts]
 * 오픈마켓 업로더 공통 순수 비즈니스 로직 모듈
 *
 * 왜 별도 순수 모듈로 분리했는가:
 * 1) 번개장터·중고나라·후르츠·차란 전 계층에서 가격 파싱("35000.00" 100배 폭등 차단), 제목 절삭,
 *    상품코드 경계 매칭, PID 실물 검증 규칙을 단일 소스로 통일하기 위함입니다.
 * 2) 관리품번 미표기(titleCode === '') 상품에 대해서도 정규화 제목 접두어 대조를 지원하여
 *    2차 실물 등록 검증이 끊기지 않도록 보장합니다.
 */

import type { NormalizedMarketPayload } from './types';

export type GuardedMarketPlatform = 'bunjang' | 'fruits' | 'joongna' | 'charan';
export type MarketPricePlatform = GuardedMarketPlatform | 'common';

export const REGISTERED_PLACEHOLDER_PID = '등록됨';

/**
 * 삭제 완료 마커 판별 정규식:
 * - 구제핏/기존 규약의 삭제 마커(`d_12345`, `d_f_slug`, `d12345`)만 삭제 상태로 인정합니다.
 * - 과거 `startsWith('d')` 검사는 후르츠패밀리의 `dior-...`, `denim-...`, `dickies-...` 같은
 *   정상 영문 슬러그까지 삭제 상태로 오판하는 결함이 있어 엄격한 경계 패턴으로 교체합니다.
 */
export const DELETED_MARKET_PID_REGEX = /^(?:d_|d\d+$)/i;

export interface MarketPidValidationResult {
  valid: boolean;
  normalizedPid: string;
  reason?: string;
}

export interface LiveStoreScanItem {
  pid: string;
  title: string;
}

export interface LiveStoreScanResult {
  items: LiveStoreScanItem[];
  scannedAt: number;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanNormalizedCode(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/^Code\s*:\s*/i, '')
    .replace(/^[#(]+|[)]+$/g, '')
    .trim();
}

/**
 * 숫자/콤마/소수점 문자열("35,000", "35000.00", "35,000원")을 원화 정수로 안전 변환합니다.
 * - "35000.00"에서 소수점을 단순 제거해 3,500,000원이 되는 금전 사고를 원천 차단합니다.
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

/**
 * 오픈마켓 업로드/가격수정용 엄격한 판매가격 검증 파서입니다.
 * - 유효 범위를 벗어나면 즉시 예외를 던져 헐값 오등록을 차단합니다.
 */
export function parseStrictMarketPrice(
  rawPrice: unknown,
  platform: MarketPricePlatform = 'common',
  prodCode?: unknown
): number {
  const codeSuffix = prodCode ? ` (식별코드: ${String(prodCode).trim()})` : '';
  const price = parseSafeKrwInteger(rawPrice);

  if (price <= 0) {
    throw new Error(
      `판매가격이 유효하지 않습니다 (${String(rawPrice ?? '빈 값')}). 판매가격을 확인한 뒤 다시 시도하세요.${codeSuffix}`
    );
  }

  if (platform === 'fruits') {
    if (price < 3000 || price > 9_999_999) {
      throw new Error(
        `후르츠패밀리 판매가격은 3,000원 이상 ~ 9,999,999원 이하여야 합니다 (현재: ${price.toLocaleString('ko-KR')}원).${codeSuffix}`
      );
    }
  } else {
    if (price < 100 || price > 100_000_000) {
      throw new Error(
        `판매가격이 허용 범위(100원 ~ 1억원)를 벗어났습니다 (현재: ${price.toLocaleString('ko-KR')}원).${codeSuffix}`
      );
    }
  }

  return price;
}

/**
 * 제목 끝부분의 '(No-상품코드)' 패턴에서 마지막 상품코드를 추출합니다.
 */
export function extractProdCodeFromTitle(rawTitle: unknown): string {
  const str = String(rawTitle ?? '').trim();
  const match = str.match(/\(No-([^)]+)\)\s*$/i);
  return match && match[1] ? match[1].trim() : '';
}

/**
 * 플랫폼별 최대 글자수 내에서
 * - prodCode가 비어 있으면 `(No-...)` 없이 순수 제목만 코드포인트 단위로 절삭하고,
 * - prodCode가 존재하면 맨 뒤 `(No-상품코드)`를 100% 보존합니다.
 */
export function formatMarketTitleWithCode(
  rawTitle: unknown,
  prodCode?: unknown,
  maxLength: number = 40
): string {
  const cleanTitle = String(rawTitle ?? '')
    .replace(/(?:\s*\(No-[^)]+\))+\s*$/gi, '')
    .trim();
  const explicitCode = cleanNormalizedCode(prodCode);

  if (!explicitCode) {
    return Array.from(cleanTitle).slice(0, maxLength).join('').trim();
  }

  const suffix = ` (No-${explicitCode})`;
  const suffixChars = Array.from(suffix);

  if (suffixChars.length >= maxLength) {
    return Array.from(suffix.trim()).slice(0, maxLength).join('');
  }

  const maxBaseLength = Math.max(1, maxLength - suffixChars.length);
  const truncatedBase = Array.from(cleanTitle).slice(0, maxBaseLength).join('').trim();
  return `${truncatedBase}${suffix}`;
}

/**
 * 관리품번 미표기(titleCode === '') 상품의 2차 실물 조회용 정규화 제목 접두어를 생성합니다.
 */
export function buildNormalizedTitleNeedle(expectedTitle: unknown): string {
  const base = String(expectedTitle ?? '')
    .replace(/(?:\s*\(No-[^)]+\))+\s*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const prefix = Array.from(base).slice(0, 18).join('').trim();
  return prefix.length >= 4 ? prefix.toLowerCase() : '';
}

export function matchesExactProdCodeInText(text: unknown, prodCode: unknown): boolean {
  const cleanCode = cleanNormalizedCode(prodCode);
  const targetText = String(text ?? '');
  if (!cleanCode || !targetText) return false;

  const escaped = escapeRegExp(cleanCode);
  const re = new RegExp(`(?:^|[(\\[\\s])no-\\s*${escaped}(?=$|[)\\]\\s,/|.\\u3000]|[^0-9a-zA-Z_-])`, 'i');
  return re.test(targetText);
}

export function parseFruitsGraphqlProductSlug(uploadedId: unknown, explicitSlug?: unknown): string {
  const RESERVED = /^(edit|new|upload|login|seller)$/i;
  const rawSlug = String(explicitSlug ?? '').trim();
  if (rawSlug && !RESERVED.test(rawSlug) && /^[a-z0-9_-]{2,}$/i.test(rawSlug)) {
    return rawSlug;
  }

  const rawId = String(uploadedId ?? '').trim();
  if (!rawId || RESERVED.test(rawId)) return '';

  if (/^\d+$/.test(rawId)) {
    try {
      const big = BigInt(rawId);
      return big > 0n ? big.toString(36) : '';
    } catch {
      return '';
    }
  }

  if (/^[a-z0-9_-]{2,}$/i.test(rawId)) {
    return rawId;
  }
  return '';
}

export function validateVerifiedMarketPid(
  platform: GuardedMarketPlatform,
  pid: unknown
): MarketPidValidationResult {
  const raw = String(pid ?? '').trim();
  if (!raw) {
    return { valid: false, normalizedPid: '', reason: '반환된 상품 ID(PID)가 비어 있습니다.' };
  }
  const upper = raw.toUpperCase();
  if (
    raw === REGISTERED_PLACEHOLDER_PID ||
    raw === '미등록' ||
    raw === '삭제됨' ||
    raw === '개발중' ||
    upper === 'FALSE' ||
    upper === 'NULL' ||
    upper === 'UNDEFINED' ||
    isDeletedMarketPid(raw) ||
    upper.startsWith('#')
  ) {
    return { valid: false, normalizedPid: '', reason: `유효하지 않은 상태값/플레이스홀더 PID입니다 (${raw}).` };
  }

  switch (platform) {
    case 'bunjang': {
      if (!/^\d{4,}$/.test(raw)) {
        return { valid: false, normalizedPid: '', reason: `번개장터 숫자형 상품 ID 형식이 아닙니다 (${raw}).` };
      }
      return { valid: true, normalizedPid: raw };
    }
    case 'joongna': {
      const urlMatch = raw.match(/\/product\/(\d{4,})/);
      const candidate = urlMatch ? urlMatch[1] : raw;
      if (!/^\d{4,}$/.test(candidate)) {
        return { valid: false, normalizedPid: '', reason: `중고나라 숫자형 상품 ID 형식이 아닙니다 (${raw}).` };
      }
      return { valid: true, normalizedPid: candidate };
    }
    case 'fruits': {
      const normalized = raw.startsWith('f_') ? raw : `f_${raw}`;
      if (!/^f_(?!dummy_)[a-z0-9_-]{2,}$/i.test(normalized)) {
        return { valid: false, normalizedPid: '', reason: `후르츠패밀리 실물 슬러그 PID 형식이 아닙니다 (${raw}).` };
      }
      return { valid: true, normalizedPid: normalized };
    }
    case 'charan': {
      if (/^\d{4,}$/.test(raw) || /\/item\/\d+/i.test(raw) || /^c_[a-z0-9_-]+$/i.test(raw) || /^c_.+$/i.test(raw)) {
        return { valid: true, normalizedPid: raw };
      }
      return { valid: false, normalizedPid: '', reason: `차란 실물 검증 식별자 형식이 아닙니다 (${raw}).` };
    }
    default:
      return { valid: false, normalizedPid: '', reason: `알 수 없는 마켓 플랫폼입니다 (${platform}).` };
  }
}

export function isRegisteredMarketPid(pid: unknown): boolean {
  const raw = String(pid ?? '').trim();
  if (!raw) return false;
  if (isDeletedMarketPid(raw)) return false;
  const upper = raw.toUpperCase();
  if (upper.startsWith('#')) return false;
  return (
    upper !== 'FALSE' &&
    upper !== 'NULL' &&
    upper !== 'UNDEFINED' &&
    raw !== '삭제됨' &&
    raw !== '미등록' &&
    raw !== '개발중' &&
    raw !== REGISTERED_PLACEHOLDER_PID
  );
}

export function isDeletedMarketPid(pid: unknown): boolean {
  const t = String(pid ?? '').trim();
  return t === '삭제됨' || DELETED_MARKET_PID_REGEX.test(t);
}

/**
 * 마켓 1회 사전 실물 스캔 결과에서 현재 상품과 일치하는 판매중 PID를 찾아 검증 후 반환합니다.
 * - 1순위: titleCode가 있으면 경계 정규식(matchesExactProdCodeInText) 정확 일치 대조
 * - 2순위: titleCode가 비어 있으면 buildNormalizedTitleNeedle(baseTitle)(4자 이상) 정규화 접두어 일치 대조
 */
export function findMatchingPidInLiveStoreScan(
  platform: GuardedMarketPlatform,
  scan: LiveStoreScanResult | null | undefined,
  titleCode: string,
  baseTitle: string
): string {
  if (!scan || !Array.isArray(scan.items) || scan.items.length === 0) {
    return '';
  }

  const cleanCode = cleanNormalizedCode(titleCode);
  if (cleanCode) {
    for (const item of scan.items) {
      if (!item || !item.title || !item.pid) continue;
      if (matchesExactProdCodeInText(item.title, cleanCode)) {
        const check = validateVerifiedMarketPid(platform, item.pid);
        if (check.valid) return check.normalizedPid;
      }
    }
    return '';
  }

  const needle = buildNormalizedTitleNeedle(baseTitle);
  if (!needle) return '';

  for (const item of scan.items) {
    if (!item || !item.title || !item.pid) continue;
    const rawTitle = String(item.title);
    const normalizedTitle = rawTitle
      .replace(/(?:\s*\(No-[^)]+\))+\s*$/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    const normalizedCard = rawTitle.replace(/\s+/g, ' ').trim().toLowerCase();
    if (normalizedTitle.startsWith(needle) || normalizedCard.includes(needle)) {
      const check = validateVerifiedMarketPid(platform, item.pid);
      if (check.valid) return check.normalizedPid;
    }
  }

  return '';
}

/**
 * LDPlayer 내장 main.exe(fruits_uploader.py / charan_uploader.py)의 상태 매퍼가 기대하는
 * 4단계 표준 한국어 상태 문자열('새상품' | '사용감 없음' | '사용감 적음' | '사용감 많음')로 정규화합니다.
 */
export function normalizeConditionForPythonApp(payload: NormalizedMarketPayload, target: 'fruits' | 'charan'): string {
  const marketSpecific = String(
    target === 'fruits' ? payload.conditionsByMarket?.fruits : payload.conditionsByMarket?.charan
  ).trim();
  const combined = `${marketSpecific} ${payload.condition || ''}`.replace(/\s+/g, '').toUpperCase();

  if (/새상품|미사용|미개봉|택포함|^S$|^S급$|^NEW$/.test(combined)) {
    return '새상품';
  }
  if (/사용감없음|아주좋은|최상|^A\+$|^A$|^A급$/.test(combined)) {
    return '사용감 없음';
  }
  if (/사용감많음|사용감있음|사용감이있는|고장|파손|^C$|^C급$|^D$|^D급$/.test(combined)) {
    return '사용감 많음';
  }
  return '사용감 적음';
}

export const DEFAULT_FRUITS_CATEGORIES: Record<string, Record<string, string[]>> = {
  남성: {
    상의: ['반팔 티셔츠', '후드티', '니트', '맨투맨', '긴팔 티셔츠', '셔츠', '가디건', '슬리브리스', '기타(상의)', '져지'],
    아우터: ['져지', '바람막이', '자켓', '후드집업', '봄버/블루종', '가죽자켓', '데님자켓', '블레이저', '코트', '플리스', '셋업', '베스트', '패딩', '기타(아우터)'],
    하의: ['반바지', '데님팬츠', '코튼팬츠', '트랙팬츠', '카고팬츠', '스웨트팬츠', '조거팬츠', '슬랙스', '점프수트', '기타(하의)'],
    신발: ['스니커즈', '부츠', '구두/로퍼', '샌들/슬리퍼', '클로그/뮬', '기타(신발)'],
    가방: ['백팩', '크로스백', '숄더백', '토트백', '클러치', '기타(가방)'],
    모자: ['캡', '비니', '버킷', '기타(모자)'],
    액세서리: ['안경', '지갑', '머플러/장갑/스카프', '양말', '선글라스', '벨트', '키링', '기타(액세서리)'],
    주얼리: ['목걸이', '반지', '시계', '팔찌', '귀걸이', '기타(주얼리)'],
    향수: ['향수', '룸스프레이'],
    라이프: ['카메라', '오브젝트', '포스터/아트', '잡지/책', '소품', '테이블웨어', '가구', '음향 러그/패브릭', '기타(라이프)', '음반(CD/LP)'],
    굿즈: ['TCG카드', '인형/봉제', '피규어', '음악/아티스트 굿즈', '기타(굿즈)']
  },
  여성: {
    상의: ['반팔 티셔츠', '후드티', '니트', '맨투맨', '긴팔 티셔츠', '셔츠', '가디건', '슬리브리스', '블라우스', '바디수트', '기타(상의)', '져지'],
    아우터: ['져지', '바람막이', '자켓', '후드집업', '봄버/블루종', '가죽자켓', '데님자켓', '블레이저', '코트', '플리스', '셋업', '베스트', '패딩', '기타(아우터)'],
    하의: ['반바지', '데님팬츠', '코튼팬츠', '트랙팬츠', '카고팬츠', '스웨트팬츠', '조거팬츠', '슬랙스', '레깅스', '점프수트', '기타(하의)'],
    신발: ['스니커즈', '부츠', '구두/로퍼', '플랫 슈즈', '샌들/슬리퍼', '클로그/뮬', '힐/펌프스', '기타(신발)'],
    가방: ['백팩', '크로스백', '숄더백', '토트백', '클러치', '기타(가방)'],
    모자: ['캡', '비니', '버킷', '기타(모자)'],
    액세서리: ['안경', '지갑', '머플러/장갑/스카프', '양말', '선글라스', '벨트', '키링', '기타(액세서리)'],
    주얼리: ['목걸이', '반지', '시계', '팔찌', '귀걸이', '기타(주얼리)'],
    치마: ['롱스커트', '미니스커트', '미디 스커트', '기타(치마)'],
    원피스: ['롱 원피스', '미니 원피스', '미디 원피스', '기타(원피스)'],
    향수: ['향수', '룸스프레이'],
    라이프: ['카메라', '오브젝트', '포스터/아트', '잡지/책', '소품', '테이블웨어', '가구', '음향 러그/패브릭', '기타(라이프)', '음반(CD/LP)'],
    굿즈: ['TCG카드', '인형/봉제', '피규어', '음악/아티스트 굿즈', '기타(굿즈)']
  }
};

const FRUITS_CATEGORY_SYNONYMS: Record<string, string> = {
  '반팔티셔츠': '반팔 티셔츠',
  '반팔티': '반팔 티셔츠',
  '긴팔티셔츠': '긴팔 티셔츠',
  '긴팔티': '긴팔 티셔츠',
  '스웻셔츠': '맨투맨',
  '청바지': '데님팬츠',
  '데님 팬츠': '데님팬츠',
  '면바지': '코튼팬츠',
  '치노팬츠': '코튼팬츠',
  '트레이닝팬츠': '트랙팬츠',
  '청자켓': '데님자켓',
  '패딩조끼': '베스트',
  '조끼': '베스트',
  '민소매': '슬리브리스',
  '나시': '슬리브리스',
  '슬리브': '긴팔 티셔츠',
  '야구점퍼': '봄버/블루종',
  '구두': '구두/로퍼',
  '스니커': '스니커즈',
  '후드티/후드집업': '후드티',
  '바지': '기타(하의)'
};

function calcDiceSimilarity(a: string, b: string): number {
  const s1 = a.replace(/\s+/g, '');
  const s2 = b.replace(/\s+/g, '');
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) {
    return s1.includes(s2) || s2.includes(s1) ? 0.6 : 0;
  }
  const bigrams1 = new Map<string, number>();
  for (let i = 0; i < s1.length - 1; i++) {
    const bg = s1.slice(i, i + 2);
    bigrams1.set(bg, (bigrams1.get(bg) || 0) + 1);
  }
  let intersection = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bg = s2.slice(i, i + 2);
    const count = bigrams1.get(bg) || 0;
    if (count > 0) {
      bigrams1.set(bg, count - 1);
      intersection++;
    }
  }
  return (2.0 * intersection) / (s1.length - 1 + (s2.length - 1));
}

export function mapFruitsCategoryPure(
  rawCategoryStr: string = '',
  rawGender: string = '',
  title: string = '',
  categoriesOverride?: Record<string, Record<string, string[]>>
): [string, string, string] {
  const categories = categoriesOverride || DEFAULT_FRUITS_CATEGORIES;
  const parts = String(rawCategoryStr || '')
    .split('>')
    .map((p) => p.trim())
    .filter(Boolean);

  let gender = '남성';
  const cleanRawGender = String(rawGender || '').trim();
  const lowerGender = cleanRawGender.toLowerCase();
  const femaleExclusiveKeywords = ['원피스', '스커트', '치마', '블라우스', '바디수트', '레깅스', '플랫', '힐/펌프스', '펌프스'];
  if (
    cleanRawGender.includes('여') ||
    ['w', 'women', 'woman', 'female', 'f'].includes(lowerGender) ||
    (rawCategoryStr && rawCategoryStr.includes('여'))
  ) {
    gender = '여성';
  } else {
    const combinedHint = `${rawCategoryStr || ''} ${title || ''}`;
    if (
      femaleExclusiveKeywords.some((kw) => combinedHint.includes(kw)) &&
      !String(rawCategoryStr || '').includes('남성')
    ) {
      gender = '여성';
    }
  }

  let targetLeaf = parts.length > 0 ? parts[parts.length - 1] : '';
  const parentHint = parts.length >= 2 ? parts[parts.length - 2] : '';

  const genderTree = categories[gender] || categories['남성'] || DEFAULT_FRUITS_CATEGORIES['남성'];
  const normAllSubs: Record<string, string> = {};
  const subToMainMap: Record<string, string> = {};
  const allSubs: string[] = [];

  for (const [mainCat, subList] of Object.entries(genderTree)) {
    for (const sub of subList) {
      allSubs.push(sub);
      subToMainMap[sub] = mainCat;
      normAllSubs[sub.replace(/\s+/g, '')] = sub;
    }
  }

  const normLeaf = targetLeaf.replace(/\s+/g, '');
  if (FRUITS_CATEGORY_SYNONYMS[targetLeaf]) {
    targetLeaf = FRUITS_CATEGORY_SYNONYMS[targetLeaf];
  } else if (normAllSubs[normLeaf]) {
    targetLeaf = normAllSubs[normLeaf];
  } else {
    const sortedSynKeys = Object.keys(FRUITS_CATEGORY_SYNONYMS).sort((a, b) => b.length - a.length);
    for (const key of sortedSynKeys) {
      if (targetLeaf.includes(key)) {
        targetLeaf = FRUITS_CATEGORY_SYNONYMS[key];
        break;
      }
    }
  }

  if (
    !targetLeaf ||
    targetLeaf === '상의' ||
    targetLeaf === '아우터' ||
    targetLeaf === '하의' ||
    targetLeaf === '의류' ||
    rawCategoryStr.includes('후드티/후드집업')
  ) {
    if (title.includes('후드집업') || title.includes('후드 집업') || title.includes('집업')) targetLeaf = '후드집업';
    else if (title.includes('후드티') || title.includes('후드')) targetLeaf = '후드티';
    else if (title.includes('맨투맨') || title.includes('스웻셔츠')) targetLeaf = '맨투맨';
    else if (title.includes('바람막이') || title.includes('윈드브레이커')) targetLeaf = '바람막이';
    else if (title.includes('패딩')) targetLeaf = '패딩';
    else if (title.includes('플리스') || title.includes('후리스')) targetLeaf = '플리스';
    else if (title.includes('가디건')) targetLeaf = '가디건';
    else if (title.includes('니트') || title.includes('스웨터')) targetLeaf = '니트';
    else if (title.includes('반팔')) targetLeaf = '반팔 티셔츠';
    else if (title.includes('긴팔')) targetLeaf = '긴팔 티셔츠';
    else if (title.includes('셔츠') || title.includes('남방')) targetLeaf = '셔츠';
    else if (title.includes('청자켓') || title.includes('데님자켓')) targetLeaf = '데님자켓';
    else if (title.includes('가죽자켓') || title.includes('레더자켓')) targetLeaf = '가죽자켓';
    else if (title.includes('블레이저') || title.includes('마이')) targetLeaf = '블레이저';
    else if (title.includes('코트')) targetLeaf = '코트';
    else if (title.includes('자켓') || title.includes('재킷')) targetLeaf = '자켓';
    else if (title.includes('조끼') || title.includes('베스트')) targetLeaf = '베스트';
    else if (title.includes('트랙탑') || title.includes('져지')) targetLeaf = '져지';
    else if (title.includes('청바지') || title.includes('데님')) targetLeaf = '데님팬츠';
    else if (title.includes('슬랙스')) targetLeaf = '슬랙스';
    else if (title.includes('조거')) targetLeaf = '조거팬츠';
    else if (title.includes('카고')) targetLeaf = '카고팬츠';
    else if (title.includes('반바지') || title.includes('쇼츠')) targetLeaf = '반바지';
  }

  if (targetLeaf === '점퍼') {
    if (title.includes('트랙탑') || title.includes('져지') || title.includes('트랙 탑')) targetLeaf = '져지';
    else if (title.includes('바람막이') || title.includes('윈드브레이커')) targetLeaf = '바람막이';
    else if (title.includes('블루종') || title.includes('항공') || title.includes('야구') || title.toLowerCase().includes('ma-1')) targetLeaf = '봄버/블루종';
    else targetLeaf = '바람막이';
  }

  const normTarget = targetLeaf.replace(/\s+/g, '');
  if (normAllSubs[normTarget]) {
    const bestMatch = normAllSubs[normTarget];
    return [gender, subToMainMap[bestMatch], bestMatch];
  }

  let bestSub = '';
  let bestScore = 0;
  for (const sub of allSubs) {
    const score = calcDiceSimilarity(targetLeaf, sub);
    if (score > bestScore) {
      bestScore = score;
      bestSub = sub;
    }
  }
  if (bestSub && bestScore >= 0.5) {
    return [gender, subToMainMap[bestSub], bestSub];
  }

  if (parentHint && genderTree[parentHint]) {
    const fallbackSub = `기타(${parentHint})`;
    if (genderTree[parentHint].includes(fallbackSub)) {
      return [gender, parentHint, fallbackSub];
    }
    const list = genderTree[parentHint];
    return [gender, parentHint, list[list.length - 1]];
  }

  return [gender, '상의', '기타(상의)'];
}

export function detectBumpLimitMessage(candidateTexts: unknown[]): string | null {
  const LIMIT_PATTERNS = [
    /최대\s*\d+\s*(번|회)/i,
    /하루에?\s*한\s*번/i,
    /(횟수|한도|일일|오늘).*(초과|소진|모두\s*사용)/i,
    /(UP|업|올리기|끌어올리기).*(초과|부족|소진|제한|더\s*이상|불가)/i,
    /(이용권|UP권).*(부족|없|소진)/i,
    /더\s*이상.*(올릴|UP|업).*없/i,
  ];
  const SELLER_NOTICE_NOISE = /(교환|환불|반품|네고|에눌|착샷|직거래)\s*(불가|사절|안\s*됨|어렵)/i;
  const BUMP_ACTION_HINT = /(UP|업하기|위로\s*올리기|끌어올리기|이용권|최상단|하루에?\s*한\s*번|최대\s*\d+\s*(번|회)|횟수)/i;

  for (const raw of Array.isArray(candidateTexts) ? candidateTexts : []) {
    const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 180) continue;
    if (SELLER_NOTICE_NOISE.test(text) && !BUMP_ACTION_HINT.test(text)) continue;

    if (LIMIT_PATTERNS.some((re) => re.test(text))) {
      return text;
    }
  }
  return null;
}
