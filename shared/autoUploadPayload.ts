import { formatMarketTitleWithCode, parseSafeKrwInteger } from './priceUtils.js';
import type {
  AutoUploadMarket,
  NormalizedMarketPayload,
  ProductItem,
  TargetGroup,
} from './types.js';

/**
 * [shared/autoUploadPayload.ts]
 * 구제핏(GUJEFIT) 상품 레코드(ProductItem)를 밴드어드민 4대 오픈마켓 업로더
 * (번개장터 · 중고나라 · 후르츠패밀리 · 차란) 표준 입력 규격으로 1:1 무결성 변환하는 매퍼
 *
 * 왜 공유 순수 모듈로 분리하는가:
 * 1) 웹 스튜디오 미리보기와 백엔드 작업 큐 생성기(pcHelperRoutes)가 100% 동일한 검증·제목 절삭·상태값 매핑을 공유합니다.
 * 2) 구제핏 고유의 '유니섹스/키즈' 타겟군과 '사용감 없음' 컨디션 라벨이 2성별/마켓별 상태 열거형에서
 *    단 한 건의 인덱스·컬럼 오류도 일으키지 않도록 사전 정규화합니다.
 */

const VALID_TARGET_GROUPS: readonly TargetGroup[] = ['여성', '남성', '유니섹스', '키즈'];

/**
 * 삭제 완료 마커 정규식:
 * - 구제핏/밴드어드민 삭제 마커('d_...', 'd12345')만 삭제로 판별하고,
 *   후르츠패밀리의 'dior-...', 'denim-...', 'dickies-...' 같은 d 시작 실물 슬러그는 정상 PID로 보호합니다.
 */
export const DELETED_MARKETPLACE_PID_PATTERN = /^(?:d_|d\d+$)/i;

export function isDeletedMarketplacePid(pid?: string): boolean {
  const clean = String(pid ?? '').trim();
  if (!clean) return false;
  return clean === '삭제됨' || DELETED_MARKETPLACE_PID_PATTERN.test(clean);
}

export function formatDeletedMarketplacePid(pid?: string): string {
  const clean = String(pid ?? '').trim();
  if (!clean) return '';
  return isDeletedMarketplacePid(clean) ? clean : `d_${clean}`;
}

/**
 * 저장된 마켓 PID가 현재 활성 등록 상태인지 판별합니다.
 * - 빈 문자열, 상태 플레이스홀더, 삭제 마커('d_...' / 'd숫자' / '삭제됨')만 미등록(재업로드 가능) 상태로 간주합니다.
 */
export function isActiveMarketplacePid(pid?: string): boolean {
  const clean = String(pid ?? '').trim();
  if (!clean) return false;
  if (
    clean === '미등록' ||
    clean === '등록됨' ||
    clean === '개발중' ||
    clean.startsWith('#')
  ) {
    return false;
  }
  const upper = clean.toUpperCase();
  if (upper === 'FALSE' || upper === 'NULL' || upper === 'UNDEFINED') {
    return false;
  }
  if (isDeletedMarketplacePid(clean)) return false;
  return true;
}

/**
 * 마켓별 등록 상품 바로가기 URL을 생성합니다.
 * - 비어 있거나 삭제 처리된('d...') PID는 빈 문자열('')을 반환해 깨진 외부 링크 노출을 차단합니다.
 * - 차란은 앱 전용 구조이므로 웹 상세 URL 대신 ''을 반환합니다.
 */
export function buildMarketplaceItemUrl(market: AutoUploadMarket, pid?: string): string {
  const clean = String(pid ?? '').trim();
  if (!isActiveMarketplacePid(clean)) return '';

  switch (market) {
    case 'bunjang':
      return `https://m.bunjang.co.kr/products/${encodeURIComponent(clean)}`;
    case 'joongna':
      return `https://web.joongna.com/product/${encodeURIComponent(clean)}`;
    case 'fruits': {
      const stripped = clean.replace(/^f_/i, '').trim();
      return stripped ? `https://fruitsfamily.com/product/${encodeURIComponent(stripped)}` : '';
    }
    case 'charan':
    default:
      return '';
  }
}

/**
 * 구제핏 원본 컨디션 문자열을 4대 오픈마켓 각각의 공식 선택지 라벨로 정규화합니다.
 * - 구제핏 전용 '사용감 없음' 항목이 누락되거나 잘못된 열거형으로 넘어가지 않도록 명시적으로 분기합니다.
 */
function normalizeConditionsByMarket(
  rawCondition: string
): NormalizedMarketPayload['conditionsByMarket'] {
  const compact = String(rawCondition || '').replace(/\s+/g, '');

  if (compact.includes('새상품') || compact.includes('미사용')) {
    return {
      bunjang: '새상품(미사용)',
      joongna: '새상품',
      fruits: '새상품',
      charan: '새상품',
    };
  }

  if (compact.includes('사용감없음') || compact.includes('최상')) {
    return {
      bunjang: '사용감 없음',
      joongna: '중고',
      fruits: '아주 좋은 상태',
      charan: '사용감 없음',
    };
  }

  if (compact.includes('사용감많음') || compact.includes('사용감있음')) {
    return {
      bunjang: '사용감 많음',
      joongna: '중고',
      fruits: '사용감 있음',
      charan: '사용감 많음',
    };
  }

  // 기본값 ('사용감 적음')
  return {
    bunjang: '사용감 적음',
    joongna: '중고',
    fruits: '아주 좋은 상태',
    charan: '사용감 적음',
  };
}

/**
 * 단일 ProductItem을 4대 마켓 PC 헬퍼 실행용 NormalizedMarketPayload로 검증 및 변환합니다.
 * - mode='upload'(기본): 판매가(>=1,000원)·이미지(>=1장)·상품명·분석완료 상태를 엄격히 검증합니다.
 * - mode='delete': 삭제 작업에는 활성 PID만 있으면 되므로 가격·이미지·상품명·분석상태가 비어 있어도
 *   안전 기본값으로 페이로드를 생성해 오판매 방지용 타 마켓 삭제 큐 진입을 보장합니다.
 */
export function buildNormalizedMarketPayload(
  product: ProductItem,
  options?: { mode?: 'upload' | 'delete' }
): { ok: true; payload: NormalizedMarketPayload } | { ok: false; error: string } {
  const isDeleteMode = options?.mode === 'delete';

  if (!product || typeof product !== 'object') {
    return { ok: false, error: '유효하지 않은 상품 데이터입니다.' };
  }

  if (!isDeleteMode && product.analysisStatus === 'analyzing') {
    return { ok: false, error: 'AI 분석이 아직 진행 중인 상품입니다.' };
  }

  const parsedPrice = parseSafeKrwInteger(product.salePrice);
  const price = isDeleteMode ? Math.max(0, parsedPrice) : parsedPrice;
  if (!isDeleteMode && price < 1000) {
    return {
      ok: false,
      error: '판매가격이 1,000원 이상 설정되어야 오토 업로드할 수 있습니다.',
    };
  }

  const fromImages = Array.isArray(product.images)
    ? product.images.map((img) => String(img?.url || '').trim()).filter(Boolean)
    : [];
  const fallbackThumb = String(product.thumbnailUrl || '').trim();
  const imageUrls = fromImages.length > 0 ? fromImages : fallbackThumb ? [fallbackThumb] : [];
  if (!isDeleteMode && imageUrls.length === 0) {
    return { ok: false, error: '등록된 상품 이미지가 없습니다.' };
  }

  const seqNum = Math.max(1, Number(product.seqNum || product.id || 1));
  const warehouseCode = String(product.productCode || '').trim();
  const includeCode = product.includeCodeInTitle !== false;

  // 번개장터·중고나라·후르츠(웹)는 사용자가 직접 입력한 관리품번이 있고 표기 옵션이 켜진 경우에만 접미어를 붙입니다(seqNum 자동 대입 금지).
  const titleCode = includeCode && warehouseCode ? warehouseCode : '';
  // 차란 및 후르츠 LDPlayer(main.exe)는 앱 내 '직접 판매 관리' 등록 검증을 위해 비어 있지 않은 고유 코드가 필수입니다.
  const appRequiredCode = warehouseCode || String(product.seqNum || product.id);

  const rawBaseTitle = String(product.productName || '')
    .replace(/(?:\s*\(No-[^)]+\))+\s*$/gi, '')
    .trim();
  if (!isDeleteMode && !rawBaseTitle) {
    return { ok: false, error: '상품명이 비어 있어 오토 업로드할 수 없습니다.' };
  }
  const baseTitle = rawBaseTitle || `상품 #${seqNum}`;

  const titlesByMarket: Record<AutoUploadMarket, string> = {
    bunjang: formatMarketTitleWithCode(baseTitle, titleCode, 40),
    joongna: formatMarketTitleWithCode(baseTitle, titleCode, 40),
    fruits: formatMarketTitleWithCode(baseTitle, titleCode, 50),
    // 차란 업로더(charan_uploader.py)는 '직접 판매 관리' 검증을 위해 항상 (No-코드) 접미어를 포함합니다.
    charan: formatMarketTitleWithCode(
      baseTitle,
      includeCode ? appRequiredCode : appRequiredCode,
      50
    ),
  };

  // 2성별 카테고리 트리를 사용하는 오픈마켓 매퍼에서 '유니섹스'/'키즈'로 인한 매핑 실패가 없도록 '여성' | '남성'으로 정규화합니다.
  const gender: '여성' | '남성' =
    product.targetGroup === '여성' || String(product.gender || '').trim() === '여성'
      ? '여성'
      : '남성';
  const targetGroup: TargetGroup = VALID_TARGET_GROUPS.includes(product.targetGroup)
    ? product.targetGroup
    : gender;

  const category = String(product.category || '').trim();
  const categoriesSplit = category
    ? category
        .split('>')
        .map((part) => part.trim())
        .filter(Boolean)
    : [];

  const condition = String(product.condition || '사용감 적음').trim() || '사용감 적음';
  const conditionsByMarket = normalizeConditionsByMarket(condition);

  const rawDescription = String(
    product.marketDescription || product.shortDescription || product.productName || baseTitle
  )
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const description = rawDescription || baseTitle;

  const payload: NormalizedMarketPayload = {
    productId: Number(product.id),
    seqNum,
    slotKey: `prod_${product.id}`,
    warehouseCode,
    titleCode,
    appRequiredCode,
    baseTitle,
    titlesByMarket,
    price,
    brand: String(product.brand || '').trim(),
    category,
    categoriesSplit,
    gender,
    targetGroup,
    size: String(product.size || '').trim(),
    realSize: String(product.realSize || '').trim(),
    color: String(product.color || '').trim(),
    material: String(product.material || '').trim(),
    styleCode: String(product.styleCode || '').trim(),
    condition,
    conditionsByMarket,
    description,
    hashtags: String(product.hashtags || '').trim(),
    imageUrls,
    existingPids: {
      bunjangPid: String(product.bunjangPid || '').trim(),
      joongnaPid: String(product.joongnaPid || '').trim(),
      fruitsPid: String(product.fruitsPid || '').trim(),
      charanPid: String(product.charanPid || '').trim(),
    },
  };

  return { ok: true, payload };
}
