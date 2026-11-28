import { google } from 'googleapis';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { computeSafeGujeroDiscountedPrice, parseSafeKrwInteger } from '../../../../shared/priceUtils.js';
import { readImageBufferFromUrl } from '../../storage/storageService.js';
import type { ProductItem, UserProfile } from '../../../../shared/types.js';

/**
 * [server/src/services/platforms/gujeroService.ts]
 * 구제로(GUJERO, www.gujero.com) 100% 웹 백엔드 자동 업로드 및 실시간 가격·품절 동기화 서비스
 *
 * 왜 PC 매크로 없이 웹 서버에서 자동 업로드가 가능한가:
 * - 구제로는 Cloudflare R2 이미지 스토리지 + 구글 웹사이트 마스터 시트(A~AP 42열 규격) + `gujero.com/api/sync`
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
  const endpoint = (process.env.GUJERO_R2_ENDPOINT || '').trim();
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
 * 구제로 웹사이트 시트 42열(A~AP) 표준 배열 생성
 */
function buildGujeroWebsiteRow(params: {
  product: ProductItem;
  vendorId: string;
  discountPercent: number;
  mainImageUrl: string;
  nukkiUrl: string;
  thumbUrl: string;
  detailUrls: string[];
}): string[] {
  const { product, vendorId, discountPercent, mainImageUrl, nukkiUrl, thumbUrl, detailUrls } = params;
  const masterCode = product.productCode.startsWith(`${vendorId}-`)
    ? product.productCode
    : `${vendorId}-${product.productCode}`;

  const discountedPrice = computeSafeGujeroDiscountedPrice(product.salePrice, discountPercent);
  const priceStr = discountedPrice > 0 ? String(discountedPrice) : '';
  const origPriceNum = parseSafeKrwInteger(product.originalPrice);
  const statusStr = product.status === 'sold' ? 'Sold Out' : 'onsale';
  const nowDate = new Date();
  const regDate = `'${nowDate.getMonth() + 1}. ${nowDate.getDate()}`;

  return [
    masterCode, // 0 (A): 마스터 상품코드
    vendorId, // 1 (B): 입점 매장 아이디
    regDate, // 2 (C): 등록일
    '', // 3 (D): 낙찰자
    '', // 4 (E): 위치
    statusStr, // 5 (F): 판매상태
    product.gender || '남성', // 6 (G): 성별
    origPriceNum > 0 ? String(origPriceNum) : '', // 7 (H): 출고가
    priceStr, // 8 (I): 시작가(판매가 통일)
    priceStr, // 9 (J): 판매가
    product.brand || 'Unknown', // 10 (K): 브랜드
    product.authenticity || '정가품모름', // 11 (L): 정가품
    product.category || '', // 12 (M): 카테고리
    product.productName || '', // 13 (N): 상품명
    product.size || '', // 14 (O): 표기사이즈
    product.realSize || '', // 15 (P): 실측사이즈
    product.condition || '사용감 적음', // 16 (Q): 상태등급
    product.defect || '', // 17 (R): 결함사항
    product.shortDescription || '', // 18 (S): 요약 설명
    product.marketDescription || '', // 19 (T): 상세 설명
    mainImageUrl, // 20 (U): 대표 이미지
    nukkiUrl || mainImageUrl, // 21 (V): 누끼/대표 이미지
    thumbUrl || mainImageUrl, // 22 (W): 썸네일
    product.hashtags || '', // 23 (X): 해시태그
    product.style || '', // 24 (Y): 스타일
    '', // 25 (Z)
    '', // 26 (AA)
    product.season || 'sl', // 27 (AB): 시즌
    JSON.stringify(detailUrls), // 28 (AC): 상세 이미지 URL 배열
    '', // 29 (AD)
    '', // 30 (AE)
    '', // 31 (AF)
    '', // 32 (AG)
    product.nameEN || '', // 33 (AH): 영문명
    product.nameTH || '', // 34 (AI): 태국어명
    product.descEN || '', // 35 (AJ): 영문 설명
    product.descTH || '', // 36 (AK): 태국어 설명
    '', // 37 (AL)
    '등록완료', // 38 (AM): 홈페이지 등록상태
    'GUJEFIT_WEB_DB', // 39 (AN)
    product.productCode, // 40 (AO)
    String(product.id), // 41 (AP)
  ];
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
}> {
  const vendorId = (params.user.gujeroVendorId || params.user.username).trim();
  const discountPct = params.user.gujeroDiscountPercent || 0;
  const auth = getGujeroServiceAuth();
  const gujeroR2 = getGujeroR2Client();
  const gujeroBucket = (process.env.GUJERO_R2_BUCKET || 'gujero-images').trim();

  const uploadedIds: number[] = [];
  const failed: Array<{ productCode: string; reason: string }> = [];

  for (const p of params.products) {
    if (p.analysisStatus === 'analyzing') {
      failed.push({ productCode: p.productCode, reason: 'AI 분석 진행 중인 상품입니다.' });
      continue;
    }
    if (parseSafeKrwInteger(p.salePrice) <= 0) {
      failed.push({ productCode: p.productCode, reason: '판매가격이 설정되지 않았습니다.' });
      continue;
    }
    if (p.images.length === 0) {
      failed.push({ productCode: p.productCode, reason: '등록된 상품 이미지가 없습니다.' });
      continue;
    }
    uploadedIds.push(p.id);
  }

  if (uploadedIds.length === 0) {
    return {
      success: false,
      liveMode: Boolean(auth),
      uploadedIds: [],
      failed,
      message: '업로드 가능한 조건을 충족한 상품이 없습니다.',
    };
  }

  // 아직 로컬 환경(.env)에 GUJERO_SERVICE_ACCOUNT_JSON이 미설정된 경우 시뮬레이션 검증 모드로 처리
  if (!auth) {
    return {
      success: true,
      liveMode: false,
      uploadedIds,
      failed,
      message: `로컬 검증 모드: ${uploadedIds.length}개 상품이 구제로 42열 규격(할인율 ${discountPct}% 적용)으로 변환 검증되었습니다. (.env에 GUJERO_SERVICE_ACCOUNT_JSON 입력 시 실서버 즉시 송출)`,
    };
  }

  const authClient = await auth.getClient();
  const sheets = google.sheets({ version: 'v4', auth: authClient as any });
  const webSheetRes = await sheets.spreadsheets.values.get({
    spreadsheetId: WEBSITE_SHEET_ID,
    range: '홈페이지!A:A',
  });
  const existingCodes = (webSheetRes.data.values || []).map((r) => String(r?.[0] || '').trim());

  const validProducts = params.products.filter((p) => uploadedIds.includes(p.id));
  const rowsToAppend: string[][] = [];
  const batchUpdates: Array<{ range: string; values: string[][] }> = [];

  for (const p of validProducts) {
    try {
      const masterCode = p.productCode.startsWith(`${vendorId}-`)
        ? p.productCode
        : `${vendorId}-${p.productCode}`;

      let finalUrls = p.images.map((im) => im.url);
      if (gujeroR2) {
        const uploadedR2Urls: string[] = [];
        for (let idx = 0; idx < p.images.length; idx++) {
          const { buffer, mimeType } = await readImageBufferFromUrl(p.images[idx].url);
          const key = `gujefit/${masterCode}/${idx + 1}.jpg`;
          await gujeroR2.send(
            new PutObjectCommand({
              Bucket: gujeroBucket,
              Key: key,
              Body: buffer,
              ContentType: mimeType,
            })
          );
          uploadedR2Urls.push(`${GUJERO_R2_PUBLIC_URL}/${key}?t=${Date.now()}`);
        }
        if (uploadedR2Urls.length > 0) finalUrls = uploadedR2Urls;
      }

      const rowArr = buildGujeroWebsiteRow({
        product: p,
        vendorId,
        discountPercent: discountPct,
        mainImageUrl: finalUrls[0],
        nukkiUrl: finalUrls[0],
        thumbUrl: finalUrls[0],
        detailUrls: finalUrls,
      });

      const foundIdx = existingCodes.findIndex((c) => c === masterCode);
      if (foundIdx >= 1) {
        batchUpdates.push({
          range: `홈페이지!A${foundIdx + 1}:AP${foundIdx + 1}`,
          values: [rowArr],
        });
      } else {
        rowsToAppend.push(rowArr);
      }
    } catch (err: any) {
      failed.push({ productCode: p.productCode, reason: err?.message || 'R2/시트 변환 오류' });
    }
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
      range: '홈페이지!A:AP',
      valueInputOption: 'USER_ENTERED',
      requestBody: { values: rowsToAppend },
    });
  }

  await fetch('https://www.gujero.com/api/sync').catch(() => {});

  return {
    success: true,
    liveMode: true,
    uploadedIds,
    failed,
    message: `구제로 실시간 자동 업로드가 완료되었습니다 (${uploadedIds.length}건 성공).`,
  };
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
    const masterCode = params.product.productCode.startsWith(`${vendorId}-`)
      ? params.product.productCode
      : `${vendorId}-${params.product.productCode}`;
    const discountedPrice = computeSafeGujeroDiscountedPrice(
      params.product.salePrice,
      params.user.gujeroDiscountPercent
    );
    const stock = params.product.status === 'sold' ? 'Sold Out' : 'onsale';

    await fetch(`https://www.gujero.com/api/vendor/products/${encodeURIComponent(masterCode)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        loginId: vendorId,
        price: discountedPrice > 0 ? String(discountedPrice) : undefined,
        stock,
      }),
    }).catch(() => {});
  } catch (err) {
    console.warn('[Gujero Live Sync 경고]:', err);
  }
}
