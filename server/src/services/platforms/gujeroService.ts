import { google } from 'googleapis';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import {
  computeSafeGujeroDiscountedPrice,
  formatMarketTitleWithCode,
  parseSafeKrwInteger,
} from '../../../../shared/priceUtils.js';
import { readImageBufferFromUrl } from '../../storage/storageService.js';
import type { ProductImageItem, ProductItem, UserProfile } from '../../../../shared/types.js';

/**
 * [server/src/services/platforms/gujeroService.ts]
 * 구제로(GUJERO, www.gujero.com) 100% 웹 백엔드 자동 업로드 및 실시간 가격·품절 동기화 서비스
 *
 * 왜 PC 매크로 없이 웹 서버에서 자동 업로드가 가능한가:
 * - 구제로는 Cloudflare R2 이미지 스토리지 + 구글 웹사이트 마스터 시트(`홈페이지!A:AM` 39열 규격) + `gujero.com/api/sync`
 *   순수 클라우드 API 아키텍처를 사용하므로 브라우저 자동화 없이 서버 간 직접 통신으로 즉시 반영됩니다.
 */

const WEBSITE_SHEET_ID = (
  process.env.GUJERO_WEBSITE_SHEET_ID || '1slDF5PfnKUwIrhSlbK5h_Px1_8D6LpnT8FFXCYNmp98'
).trim();
const GUJERO_R2_PUBLIC_URL = (
  process.env.GUJERO_R2_PUBLIC_URL || 'https://pub-ec904f549744480081bf3fcd2ed95a1c.r2.dev'
)
  .trim()
  .replace(/\/+$/, '');

function getGujeroServiceAuth() {
  const rawJson = (process.env.GUJERO_SERVICE_ACCOUNT_JSON || '').trim();
  if (!rawJson) return null;
  try {
    const credentials = JSON.parse(rawJson);
    return new google.auth.GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });
  } catch (err) {
    console.warn('[GujeroService] GUJERO_SERVICE_ACCOUNT_JSON 파싱 실패:', err);
    return null;
  }
}

function getGujeroR2Client(): S3Client | null {
  const rawEndpoint = (process.env.GUJERO_R2_ENDPOINT || '').trim().replace(/\/+$/, '');
  const accountId = (process.env.GUJERO_R2_ACCOUNT_ID || '').trim();
  const endpoint =
    rawEndpoint || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
  const accessKeyId = (process.env.GUJERO_R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.GUJERO_R2_SECRET_ACCESS_KEY || '').trim();
  if (!endpoint || !accessKeyId || !secretAccessKey) return null;
  return new S3Client({
    region: 'auto',
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
  });
}

export function isGujeroLiveConfigured(): boolean {
  return Boolean(getGujeroServiceAuth());
}

/**
 * 관리품번(productCode)이 미입력된 상품도 구제로 마스터코드·R2 경로·오류 리포트가 비지 않도록
 * 순번 코드(seqNum) 또는 상품 ID로 안전 폴백합니다.
 */
function resolveEffectiveProductCode(product: ProductItem): string {
  return String(product.productCode || '').trim() || String(product.seqNum || product.id);
}

/**
 * 구제로 시트 이미지 열(U: 대표, V: 공백, W: 카드 썸네일, AC: 슬라이드 전체) 매핑
 * - 1순위(AI 모델 착샷 보유): `ai_fitting` 이미지를 대표(U)와 제품목록 썸네일(W), 상세 슬라이드(AC) 첫 장에 최우선 배치합니다.
 *   (원본 이미지가 함께 존재하면 흰 배경 `main_nukki` 중복 노출을 제외하고, 원본이 전혀 없을 때만 전체 이미지를 폴백 포함합니다.)
 * - 2순위(착샷 없음 + 사용자가 원본을 0번 대표로 지정): `images[0]` 원본을 대표(U)와 썸네일(W)에 그대로 반영합니다.
 * - 3순위(기본 누끼 우선): `main_nukki`는 제품목록 썸네일(W)에 배치하고, 상세 슬라이드(AC) 및 대표(U)는 일반 갤러리(원본 1번 우선)로 분리해
 *   상세페이지 첫 화면 누끼 중복 노출을 방지합니다.
 */
export function mapGujeroImageColumns(
  images: Array<{ url: string; role: ProductImageItem['role'] }>
): {
  mainImageUrl: string;
  thumbUrl: string;
  detailUrls: string[];
} {
  const validImages = (images || [])
    .map((im) => ({ url: String(im?.url || '').trim(), role: im.role }))
    .filter((im) => Boolean(im.url));

  if (validImages.length === 0) {
    return { mainImageUrl: '', thumbUrl: '', detailUrls: [] };
  }

  // Case 1: AI 모델 착샷(ai_fitting)이 존재하는 경우 -> 구제로 ALL PRODUCTS 카드 썸네일(W)·대표(U)·슬라이드(AC) 1번 최우선 배치
  const fittingImage = validImages.find((im) => im.role === 'ai_fitting');
  if (fittingImage) {
    const primaryModelUrl =
      validImages[0]?.role === 'ai_fitting' ? validImages[0].url : fittingImage.url;
    const hasOriginal = validImages.some((im) => im.role === 'original');
    const restUrls = hasOriginal
      ? validImages
          .filter((im) => im.url !== primaryModelUrl && im.role !== 'main_nukki')
          .map((im) => im.url)
      : validImages.filter((im) => im.url !== primaryModelUrl).map((im) => im.url);
    const detailUrls = Array.from(new Set([primaryModelUrl, ...restUrls].filter(Boolean)));

    return {
      mainImageUrl: primaryModelUrl,
      thumbUrl: primaryModelUrl,
      detailUrls,
    };
  }

  const nukkiImage = validImages.find((im) => im.role === 'main_nukki');
  const galleryImages = validImages.filter((im) => im.role !== 'main_nukki');

  // Case 2-A: 착샷이 없고 사용자가 원본(original)을 0번 대표 위치로 명시 이동한 경우
  if (validImages[0]?.role === 'original') {
    const primaryOriginalUrl = validImages[0].url;
    const rawDetailUrls =
      galleryImages.length > 0
        ? [
            primaryOriginalUrl,
            ...galleryImages
              .filter((im) => im.url !== primaryOriginalUrl)
              .map((im) => im.url),
          ]
        : validImages.map((im) => im.url);
    const detailUrls = Array.from(new Set(rawDetailUrls.filter(Boolean)));

    return {
      mainImageUrl: primaryOriginalUrl,
      thumbUrl: primaryOriginalUrl,
      detailUrls,
    };
  }

  // Case 2-B: 기본 규격 (main_nukki가 0번이거나 기본 배치인 경우 — 밴드어드민 누끼 중복 방지 규격 보존)
  const firstOriginal = galleryImages.find((im) => im.role === 'original');
  const mainImageUrl =
    firstOriginal?.url || galleryImages[0]?.url || validImages[0]?.url || '';
  const thumbUrl = nukkiImage?.url || mainImageUrl;
  const rawDetailUrls =
    galleryImages.length > 0
      ? galleryImages.map((im) => im.url)
      : validImages.map((im) => im.url);
  const detailUrls = Array.from(new Set(rawDetailUrls.filter(Boolean)));

  return { mainImageUrl, thumbUrl, detailUrls };
}

/**
 * 구제로(밴드구제거리) `홈페이지!A2:AM` 39열(인덱스 0..38) 표준 배열 생성
 */
function buildGujeroWebsiteRow(params: {
  product: ProductItem;
  vendorId: string;
  discountPercent: number;
  mainImageUrl: string;
  thumbUrl: string;
  detailUrls: string[];
}): string[] {
  const { product, vendorId, discountPercent, mainImageUrl, thumbUrl, detailUrls } = params;
  const rawCode = resolveEffectiveProductCode(product);
  const masterCode = rawCode.startsWith(`${vendorId}-`) ? rawCode : `${vendorId}-${rawCode}`;

  const discountedPrice = computeSafeGujeroDiscountedPrice(product.salePrice, discountPercent);
  const priceStr = discountedPrice > 0 ? String(discountedPrice) : '';
  const origPriceNum = parseSafeKrwInteger(product.originalPrice);
  const statusStr = product.status === 'sold' ? 'Sold Out' : 'onsale';

  // Railway UTC 서버에서도 한국 날짜('M. D)가 일관되게 기록되도록 KST(UTC+9) 기준 계산
  const kstDate = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const regDate = `'${kstDate.getUTCMonth() + 1}. ${kstDate.getUTCDate()}`;

  // 상품명(N열)에는 표기 ON + 관리품번(productCode)이 입력된 경우에만 `(No-관리품번)`을 부착합니다 (seqNum 미사용).
  const titleCode =
    product.includeCodeInTitle === false ? '' : String(product.productCode || '').trim();
  const displayTitle = titleCode
    ? formatMarketTitleWithCode(product.productName, titleCode, 100)
    : String(product.productName || '').trim();

  return [
    masterCode, // 0 (A): code (마스터 상품코드)
    vendorId, // 1 (B): vendor_code (입점 매장 아이디)
    regDate, // 2 (C): updated_at (등록일)
    '', // 3 (D): 낙찰자
    '', // 4 (E): 위치
    statusStr, // 5 (F): stock ('Sold Out' | 'onsale')
    product.gender || product.targetGroup || '남성', // 6 (G): gender
    origPriceNum > 0 ? String(origPriceNum) : '', // 7 (H): original_price (출고가)
    priceStr, // 8 (I): 시작가(판매가 통일)
    priceStr, // 9 (J): price (할인 적용 판매가)
    product.brand || 'Unknown', // 10 (K): brand
    product.authenticity || '정가품모름', // 11 (L): authenticity
    product.category || '', // 12 (M): category
    displayTitle, // 13 (N): name (상품명)
    product.size || '', // 14 (O): size (표기사이즈)
    product.realSize || '', // 15 (P): actual_size (실측사이즈)
    product.condition || '사용감 적음', // 16 (Q): condition (상태등급)
    product.defect || '', // 17 (R): defect (결함사항)
    product.marketDescription || product.shortDescription || '', // 18 (S): description (구제로 메인 상세설명)
    product.marketDescription || '', // 19 (T): 상세설명 원문
    mainImageUrl, // 20 (U): image_url (대표 이미지 — AI 모델 착샷 1순위 > 사용자 대표 원본 > 원본 1번)
    '', // 21 (V): 상세페이지 첫 화면 누끼 중복 방지를 위해 공백 고정 (밴드어드민 규격)
    thumbUrl || mainImageUrl, // 22 (W): thumbnail_url (제품목록 썸네일 — AI 모델 착샷 1순위 > 사용자 대표 원본 > main_nukki)
    product.hashtags || '', // 23 (X): hashtags
    product.style || '', // 24 (Y): style
    '', // 25 (Z)
    '', // 26 (AA)
    product.season || 'sl', // 27 (AB): season
    JSON.stringify(detailUrls), // 28 (AC): 상세페이지 슬라이드 전체 이미지 URL 배열
    '', // 29 (AD)
    '', // 30 (AE)
    '', // 31 (AF)
    '', // 32 (AG)
    product.nameEN || '', // 33 (AH): nameEN
    product.nameTH || '', // 34 (AI): nameTH
    product.descEN || '', // 35 (AJ): descEN
    product.descTH || '', // 36 (AK): descTH
    '', // 37 (AL)
    '등록완료', // 38 (AM): 홈페이지 등록상태
  ];
}

/**
 * 구제로 실서버(`https://www.gujero.com/api/sync`) 동기화 트리거
 * - 20초 타임아웃 및 일시적 네트워크 지연 대응을 위한 1회 자동 재시도를 포함합니다.
 */
async function triggerGujeroRemoteSync(): Promise<boolean> {
  const syncUrl = 'https://www.gujero.com/api/sync';
  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(syncUrl, {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (res.ok) {
        console.log(`[GujeroService] 원격 /api/sync 완료 (시도 ${attempt}/2, HTTP ${res.status})`);
        return true;
      }
      const errBody = await res.text().catch(() => '');
      console.warn(
        `[GujeroService] 원격 /api/sync 비정상 응답 (시도 ${attempt}/2, HTTP ${res.status}): ${errBody.slice(0, 200)}`
      );
    } catch (err: any) {
      clearTimeout(timeoutId);
      const reason = err?.name === 'AbortError' ? '20초 타임아웃 초과' : err?.message || String(err);
      console.warn(`[GujeroService] 원격 /api/sync 호출 실패 (시도 ${attempt}/2): ${reason}`);
    }
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  return false;
}

export async function uploadProductsToGujero(params: {
  user: UserProfile;
  products: ProductItem[];
}): Promise<{
  success: boolean;
  liveMode: boolean;
  uploadedIds: number[];
  failed: Array<{ productCode: string; reason: string }>;
  message: string;
  error?: string;
}> {
  const vendorId = (params.user.gujeroVendorId || params.user.username || 'vendor').trim();
  const discountPct = params.user.gujeroDiscountPercent || 0;
  const auth = getGujeroServiceAuth();
  const gujeroR2 = getGujeroR2Client();
  const gujeroBucket = (process.env.GUJERO_R2_BUCKET || 'gujero-images').trim();

  const candidates: ProductItem[] = [];
  const candidateIds: number[] = [];
  const failed: Array<{ productCode: string; reason: string }> = [];

  for (const p of params.products) {
    const effectiveCode = resolveEffectiveProductCode(p);
    if (p.analysisStatus === 'analyzing') {
      failed.push({ productCode: effectiveCode, reason: 'AI 분석 진행 중인 상품입니다.' });
      continue;
    }
    if (parseSafeKrwInteger(p.salePrice) <= 0) {
      failed.push({ productCode: effectiveCode, reason: '판매가격이 설정되지 않았습니다.' });
      continue;
    }
    if (!Array.isArray(p.images) || p.images.length === 0) {
      failed.push({ productCode: effectiveCode, reason: '등록된 상품 이미지가 없습니다.' });
      continue;
    }
    candidates.push(p);
    candidateIds.push(p.id);
  }

  if (candidateIds.length === 0) {
    const detailReason = failed
      .slice(0, 3)
      .map((f) => `[#${f.productCode}] ${f.reason}`)
      .join(' / ');
    const errorMessage =
      detailReason || '업로드 가능한 판매중 상품이 없습니다. 판매가격과 이미지를 확인해 주세요.';
    return {
      success: false,
      liveMode: Boolean(auth),
      uploadedIds: [],
      failed,
      message: errorMessage,
      error: errorMessage,
    };
  }

  // 아직 로컬 환경(.env)에 GUJERO_SERVICE_ACCOUNT_JSON이 미설정된 경우 시뮬레이션 검증 모드로 처리
  if (!auth) {
    for (const p of candidates) {
      const mapped = mapGujeroImageColumns(p.images.map((im) => ({ url: im.url, role: im.role })));
      buildGujeroWebsiteRow({
        product: p,
        vendorId,
        discountPercent: discountPct,
        mainImageUrl: mapped.mainImageUrl,
        thumbUrl: mapped.thumbUrl,
        detailUrls: mapped.detailUrls,
      });
    }
    return {
      success: true,
      liveMode: false,
      uploadedIds: candidateIds,
      failed,
      message: `로컬 검증 모드: ${candidateIds.length}개 상품이 구제로 39열(A~AM) 규격(할인율 ${discountPct}% 적용)으로 검증되었습니다. (서버에 GUJERO_SERVICE_ACCOUNT_JSON 설정 시 실서버 즉시 송출)`,
    };
  }

  const authClient = await auth.getClient();
  const sheets = google.sheets({ version: 'v4', auth: authClient as any });
  const webSheetRes = await sheets.spreadsheets.values.get({
    spreadsheetId: WEBSITE_SHEET_ID,
    range: '홈페이지!A:A',
  });
  const existingCodes = (webSheetRes.data.values || []).map((r) => String(r?.[0] || '').trim());

  const succeededIds: number[] = [];
  const rowsToAppend: string[][] = [];
  const batchUpdates: Array<{ range: string; values: string[][] }> = [];

  for (const p of candidates) {
    const rawCode = resolveEffectiveProductCode(p);
    try {
      const masterCode = rawCode.startsWith(`${vendorId}-`) ? rawCode : `${vendorId}-${rawCode}`;
      const safeMasterCode = masterCode.replace(/[^a-zA-Z0-9_-]/g, '_');

      const resolvedImages: Array<{ url: string; role: ProductImageItem['role'] }> = [];
      const uploadStamp = Date.now();

      for (let idx = 0; idx < p.images.length; idx++) {
        const img = p.images[idx];
        const rawUrl = String(img.url || '').trim();
        const isPublicHttps = /^https:\/\//i.test(rawUrl);

        if (gujeroR2) {
          try {
            const { buffer, mimeType } = await readImageBufferFromUrl(rawUrl);
            const key = `gujefit/${safeMasterCode}/${idx + 1}.jpg`;
            await gujeroR2.send(
              new PutObjectCommand({
                Bucket: gujeroBucket,
                Key: key,
                Body: buffer,
                ContentType: mimeType,
              })
            );
            resolvedImages.push({
              url: `${GUJERO_R2_PUBLIC_URL}/${key}?t=${uploadStamp}`,
              role: img.role,
            });
          } catch (r2Err: any) {
            if (isPublicHttps) {
              console.warn(
                `[GujeroService] R2 재업로드 실패 -> 공개 HTTPS URL 폴백 (${masterCode} #${idx + 1}):`,
                r2Err?.message || r2Err
              );
              resolvedImages.push({ url: rawUrl, role: img.role });
            } else {
              throw r2Err;
            }
          }
        } else if (isPublicHttps) {
          // R2 키 미설정 시에도 이미 공개 https:// URL(img.gujefit.com 등)이면 시트에 바로 기록
          resolvedImages.push({ url: rawUrl, role: img.role });
        } else {
          throw new Error(
            '공개 HTTPS 이미지 URL이 없고 구제로 R2 스토리지 키도 미설정 상태입니다.'
          );
        }
      }

      if (resolvedImages.length === 0) {
        throw new Error('구제로에 전송할 유효한 이미지 URL이 없습니다.');
      }

      const { mainImageUrl, thumbUrl, detailUrls } = mapGujeroImageColumns(resolvedImages);
      const rowArr = buildGujeroWebsiteRow({
        product: p,
        vendorId,
        discountPercent: discountPct,
        mainImageUrl,
        thumbUrl,
        detailUrls,
      });

      const foundIdx = existingCodes.findIndex((c) => c === masterCode);
      if (foundIdx >= 1) {
        batchUpdates.push({
          range: `홈페이지!A${foundIdx + 1}:AM${foundIdx + 1}`,
          values: [rowArr],
        });
      } else {
        rowsToAppend.push(rowArr);
      }
      succeededIds.push(p.id);
    } catch (err: any) {
      failed.push({ productCode: rawCode, reason: err?.message || 'R2/시트 변환 오류' });
    }
  }

  if (succeededIds.length === 0) {
    const detailReason = failed
      .slice(0, 3)
      .map((f) => `[#${f.productCode}] ${f.reason}`)
      .join(' / ');
    const errorMessage =
      detailReason || '구제로 시트 변환에 성공한 상품이 없습니다. 이미지와 설정을 확인해 주세요.';
    return {
      success: false,
      liveMode: true,
      uploadedIds: [],
      failed,
      message: errorMessage,
      error: errorMessage,
    };
  }

  if (batchUpdates.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: WEBSITE_SHEET_ID,
      requestBody: { valueInputOption: 'USER_ENTERED', data: batchUpdates },
    });
  }
  if (rowsToAppend.length > 0) {
    await sheets.spreadsheets.values.append({
      spreadsheetId: WEBSITE_SHEET_ID,
      range: '홈페이지!A:AM',
      valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS',
      requestBody: { values: rowsToAppend },
    });
  }

  const syncOk = await triggerGujeroRemoteSync();
  const failSuffix = failed.length > 0 ? `, ${failed.length}건 제외` : '';
  const syncSuffix = syncOk ? '' : ' (구제로 캐시 동기화는 잠시 후 자동 반영됩니다)';

  return {
    success: true,
    liveMode: true,
    uploadedIds: succeededIds,
    failed,
    message: `구제로 실시간 자동 업로드가 완료되었습니다 (${succeededIds.length}건 성공${failSuffix}).${syncSuffix}`,
  };
}

/**
 * 단일 품번을 구제로 마스터코드(`vendorId-코드`) 형식으로 정규화합니다.
 * 이미 `vendorId-` 접두어가 포함된 경우에는 중복 부착하지 않습니다.
 */
function toGujeroMasterCode(rawCode: string, vendorId: string): string {
  const trimmed = String(rawCode || '').trim();
  if (!trimmed) return '';
  return trimmed.startsWith(`${vendorId}-`) ? trimmed : `${vendorId}-${trimmed}`;
}

export async function syncProductChangeToGujero(params: {
  user: UserProfile;
  product: ProductItem;
}): Promise<void> {
  if (params.product.gujeroStatus !== '등록완료') return;
  const auth = getGujeroServiceAuth();
  if (!auth) return;

  try {
    const vendorId = (params.user.gujeroVendorId || params.user.username).trim();
    const rawCode = resolveEffectiveProductCode(params.product);
    const masterCode = toGujeroMasterCode(rawCode, vendorId);
    const discountedPrice = computeSafeGujeroDiscountedPrice(
      params.product.salePrice,
      params.user.gujeroDiscountPercent
    );
    const stock = params.product.status === 'sold' ? 'Sold Out' : 'onsale';

    // 폴더 이동·품번 재발급 이후 품절(sold) 전환 시 옛 마스터코드(codeHistory)에도 함께 Sold Out을 동기화해 오판매를 방지합니다.
    const targetMasterCodes = new Set<string>();
    if (masterCode) {
      targetMasterCodes.add(masterCode);
    }
    if (params.product.status === 'sold' && Array.isArray(params.product.codeHistory)) {
      for (const rawOldCode of params.product.codeHistory) {
        const oldMaster = toGujeroMasterCode(String(rawOldCode || '').trim(), vendorId);
        if (oldMaster) {
          targetMasterCodes.add(oldMaster);
        }
      }
    }

    const requestBody = JSON.stringify({
      loginId: vendorId,
      price: discountedPrice > 0 ? String(discountedPrice) : undefined,
      stock,
    });

    await Promise.allSettled(
      Array.from(targetMasterCodes).map((code) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8_000);
        return fetch(`https://www.gujero.com/api/vendor/products/${encodeURIComponent(code)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: requestBody,
          signal: controller.signal,
        })
          .catch(() => {})
          .finally(() => clearTimeout(timer));
      })
    );
  } catch (err) {
    console.warn('[Gujero Live Sync 경고]:', err);
  }
}

/**
 * 업로드 이후 셀러가 관리품번(productCode)을 수정하거나 폴더 이동으로 품번이 재발급(`codeHistory`)됐더라도
 * 구제로 시트(`홈페이지!A:A`) 행을 놓치지 않고 찾아 삭제할 수 있도록 후보 마스터코드 집합을 구성합니다.
 */
export function buildGujeroCandidateMasterCodes(product: ProductItem, vendorId: string): Set<string> {
  const candidates = new Set<string>();
  const effectiveMaster = toGujeroMasterCode(resolveEffectiveProductCode(product), vendorId);
  if (effectiveMaster) {
    candidates.add(effectiveMaster);
  }

  const productMaster = toGujeroMasterCode(String(product.productCode || '').trim(), vendorId);
  if (productMaster) {
    candidates.add(productMaster);
  }

  // 폴더 이동·품번 재발급 이전의 옛 관리품번 이력도 후보에 포함해 시트 행 삭제 누락을 차단합니다.
  if (Array.isArray(product.codeHistory)) {
    for (const rawOldCode of product.codeHistory) {
      const oldMaster = toGujeroMasterCode(String(rawOldCode || '').trim(), vendorId);
      if (oldMaster) {
        candidates.add(oldMaster);
      }
    }
  }

  if (product.seqNum) {
    candidates.add(`${vendorId}-${product.seqNum}`);
  }

  return candidates;
}

/**
 * 구제로(GUJERO) 등록 상품 선택/일괄 삭제 연동
 * - 밴드어드민(`homepageHandlers.ts` `deleteProductsFromGujero`) 프로토콜과 동일하게
 *   `홈페이지!A:A`에서 후보 마스터코드를 모두 탐색해 일치 행의 `AM`열을 `'삭제됨'`으로 일괄 마킹하고,
 *   `https://www.gujero.com/api/sync`를 호출해 실서버 스토어프론트에서 즉시 제거합니다.
 */
export async function deleteProductsFromGujero(params: {
  user: UserProfile;
  products: ProductItem[];
}): Promise<{
  success: boolean;
  liveMode: boolean;
  deletedIds: number[];
  notFoundIds: number[];
  message: string;
  error?: string;
}> {
  const vendorId = (params.user.gujeroVendorId || params.user.username || 'vendor').trim();
  const auth = getGujeroServiceAuth();

  if (!Array.isArray(params.products) || params.products.length === 0) {
    const errorMessage = '구제로에서 삭제할 등록 상품이 선택되지 않았습니다.';
    return {
      success: false,
      liveMode: Boolean(auth),
      deletedIds: [],
      notFoundIds: [],
      message: errorMessage,
      error: errorMessage,
    };
  }

  // 로컬 시뮬레이션 검증 모드 (GUJERO_SERVICE_ACCOUNT_JSON 미설정 시)
  if (!auth) {
    const deletedIds = params.products.map((p) => p.id);
    return {
      success: true,
      liveMode: false,
      deletedIds,
      notFoundIds: [],
      message: `로컬 검증 모드: ${deletedIds.length}개 상품이 구제로 삭제('삭제됨') 상태로 처리되었습니다. (서버에 GUJERO_SERVICE_ACCOUNT_JSON 설정 시 실서버 시트 즉시 반영)`,
    };
  }

  try {
    const authClient = await auth.getClient();
    const sheets = google.sheets({ version: 'v4', auth: authClient as any });
    const webSheetRes = await sheets.spreadsheets.values.get({
      spreadsheetId: WEBSITE_SHEET_ID,
      range: '홈페이지!A:A',
    });
    const existingCodes = (webSheetRes.data.values || []).map((r) => String(r?.[0] || '').trim());

    const deletedIds: number[] = [];
    const notFoundIds: number[] = [];
    const matchedRowIndices = new Set<number>();
    const matchedMasterCodes = new Set<string>();

    for (const p of params.products) {
      const candidateCodes = buildGujeroCandidateMasterCodes(p, vendorId);
      let foundInSheet = false;

      for (let idx = 1; idx < existingCodes.length; idx++) {
        const sheetCode = existingCodes[idx];
        if (sheetCode && candidateCodes.has(sheetCode)) {
          matchedRowIndices.add(idx);
          matchedMasterCodes.add(sheetCode);
          foundInSheet = true;
        }
      }

      if (!foundInSheet) {
        notFoundIds.push(p.id);
      }
      // 시트에 이미 없던 상품도 구제핏 DB의 잔존 '등록완료' 상태를 '삭제됨'으로 정리하기 위해 포함
      deletedIds.push(p.id);
    }

    const batchUpdates: Array<{ range: string; values: string[][] }> = Array.from(
      matchedRowIndices
    )
      .sort((a, b) => a - b)
      .map((idx) => ({
        range: `홈페이지!AM${idx + 1}`,
        values: [['삭제됨']],
      }));

    // 캐시 반영 직전에도 주문 유입을 방지하도록 벤더 상품 상태(Sold Out)를 보조 동기화 (실패 시 무시)
    if (matchedMasterCodes.size > 0 && matchedMasterCodes.size <= 30) {
      await Promise.allSettled(
        Array.from(matchedMasterCodes).map((code) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5_000);
          return fetch(`https://www.gujero.com/api/vendor/products/${encodeURIComponent(code)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              loginId: vendorId,
              stock: 'Sold Out',
            }),
            signal: controller.signal,
          })
            .catch(() => {})
            .finally(() => clearTimeout(timer));
        })
      );
    }

    if (batchUpdates.length > 0) {
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: WEBSITE_SHEET_ID,
        requestBody: {
          valueInputOption: 'USER_ENTERED',
          data: batchUpdates,
        },
      });
    }

    const syncOk = await triggerGujeroRemoteSync();
    const syncSuffix = syncOk ? '' : ' (구제로 캐시 동기화는 잠시 후 자동 반영됩니다)';
    const sheetDeletedCount = deletedIds.length - notFoundIds.length;

    let message = '';
    if (sheetDeletedCount > 0 && notFoundIds.length === 0) {
      message = `구제로에서 ${sheetDeletedCount}개 상품이 실시간 삭제되었습니다.${syncSuffix}`;
    } else if (sheetDeletedCount > 0 && notFoundIds.length > 0) {
      message = `구제로 시트에서 ${sheetDeletedCount}개 상품 삭제 완료 (이미 시트에 없던 ${notFoundIds.length}건 포함 총 ${deletedIds.length}건 정리).${syncSuffix}`;
    } else {
      message = `선택한 ${notFoundIds.length}개 상품은 이미 구제로 시트에 존재하지 않아 삭제됨 상태로 정리되었습니다.${syncSuffix}`;
    }

    return {
      success: true,
      liveMode: true,
      deletedIds,
      notFoundIds,
      message,
    };
  } catch (err: any) {
    const errorMessage = err?.message || '구제로 시트 삭제 연동 중 오류가 발생했습니다.';
    return {
      success: false,
      liveMode: true,
      deletedIds: [],
      notFoundIds: [],
      message: errorMessage,
      error: errorMessage,
    };
  }
}
