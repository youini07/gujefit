import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import * as XLSX from 'xlsx';
import { Jimp } from 'jimp';
import { createServerApp } from '../server/src/index.js';
import { dbStore } from '../server/src/db/store.js';
import { issueAuthToken } from '../server/src/middleware/authMiddleware.js';
import { autoCollectGeneratedModelFit } from '../server/src/routes/fittingRoutes.js';
import { resolveImageMimeAndExt } from '../server/src/routes/productRoutes.js';
import { buildFormattedProductFields } from '../server/src/services/ai/productAiService.js';
import { selectBestBaseModelForGarment } from '../server/src/services/ai/serverlessVtonService.js';
import { buildUncompressedZip, crc32 } from '../server/src/services/image/zipStore.js';
import { buildGujeroCandidateMasterCodes } from '../server/src/services/platforms/gujeroService.js';
import {
  buildNaverClientSecretSign,
  buildSmartStoreOriginProductPayload,
  decryptSmartStoreSecret,
  encryptSmartStoreSecret,
  extractRestrictedSellerTagWords,
  maskSmartStoreSecret,
  normalizeImageForNaver,
} from '../server/src/services/platforms/naverSmartStoreService.js';
import {
  buildSlidingTimeWindows,
  classifyNaverProductOrderStatus,
  formatKstIsoWithMillis,
  mapCourierProviderToNaverCode,
  mapNaverCodeToCourierProvider,
  matchLocalProductForSmartStoreOrder,
  parseNaverProductOrderDetail,
} from '../server/src/services/platforms/smartstoreOrderSyncService.js';
import { buildNormalizedMarketPayload } from '../shared/autoUploadPayload.js';
import {
  computeSafeGujeroDiscountedPrice,
  formatDaangnMeasurementText,
  parseSafeKrwInteger,
} from '../shared/priceUtils.js';
import {
  computeSalesAnalytics,
  normalizeSalesMarket,
  resolveSalesPeriodRange,
  toKstDateKey,
  toKstDateTimeString,
} from '../shared/salesStats.js';
import {
  INITIAL_FREE_ANALYSIS_CREDITS,
  INITIAL_FREE_FITTING_CREDITS,
  type CourierProvider,
  type FittingPresetMetadata,
  type ProductItem,
  type ShippingOrderItem,
} from '../shared/types.js';

/**
 * [scripts/verify_all.ts]
 * 구제핏 (GUJEFIT) 전 계층 비즈니스 로직 & REST API 통합 자체 검증 스위트
 */
async function main() {
  console.log('🔍 [1/6] 가격 및 할인율 무결성(Financial Integrity) · 당근 실측 포맷 단위 검증...');
  assert.equal(parseSafeKrwInteger('35000.00'), 35000, '소수점 100배 폭등 방지 실패');
  assert.equal(parseSafeKrwInteger('35,000원'), 35000);
  // 19,900원 @ 1% 할인 시 반올림으로 20,000원이 되어 원가를 초과 역전하면 안 됨 -> 19,000원이어야 함
  const gujero19900 = computeSafeGujeroDiscountedPrice(19900, 1);
  assert.ok(gujero19900 <= 19900 && gujero19900 === 19000, `원가 역전 방지 실패: ${gujero19900}`);
  assert.equal(computeSafeGujeroDiscountedPrice(45000, 10), 41000);

  // 당근 업로드 전용 실측(cm + inch) · 제품번호/관리코드 통합 복사 포맷 회귀 검증
  assert.equal(
    formatDaangnMeasurementText('60,70', 25, 'Test001'),
    '실측사이즈\n\n가슴둘레(허리)\u3000\u300060cm (23.6")\n총장\u3000\u3000\u3000\u3000\u3000\u3000\u2004\u200470cm (27.6")\n25, Test001',
    '당근 실측 2항목(관리코드 포함) 포맷 불일치'
  );
  const daangnNoCodeLines = formatDaangnMeasurementText('60,70', 25, '').split('\n');
  const daangnNoCodeLastLine = daangnNoCodeLines[daangnNoCodeLines.length - 1];
  assert.equal(daangnNoCodeLastLine, '25', '관리코드 공란 시 끝줄은 제품번호만 있어야 합니다.');
  assert.ok(!daangnNoCodeLastLine.includes(','), '관리코드 공란 시 끝줄에 쉼표가 없어야 합니다.');

  const daangnWithUnit = formatDaangnMeasurementText('60cm, 70cm', 4, 'A-1');
  assert.ok(!daangnWithUnit.includes('cmcm'), 'cm 단위 중복(cmcm) 방지 실패');
  assert.ok(daangnWithUnit.includes('60cm (23.6")'), '60cm 인치 변환 누락');
  assert.ok(daangnWithUnit.includes('70cm (27.6")'), '70cm 인치 변환 누락');

  const daangnDecimal = formatDaangnMeasurementText('55.5, 68.5', 10, 'T01');
  assert.ok(daangnDecimal.includes('55.5cm (21.9")'), '소수점 실측(55.5) 인치 변환 오류');
  assert.ok(daangnDecimal.includes('68.5cm (27.0")'), '소수점 실측(68.5) 인치 변환 오류');

  assert.equal(
    formatDaangnMeasurementText('60', 3, ''),
    '실측사이즈\n\n가슴둘레(허리)\u3000\u300060cm (23.6")\n3',
    '당근 실측 1항목 포맷 불일치'
  );
  assert.equal(
    formatDaangnMeasurementText('', 7, 'X1'),
    '7, X1',
    '당근 실측 공란 포맷 불일치'
  );
  const daangnNonNumeric = formatDaangnMeasurementText('FREE, 0', 8, 'Z1');
  assert.ok(!daangnNonNumeric.includes('NaN'), '비숫자/0 이하 실측 입력에서 NaN 발생');
  assert.ok(
    daangnNonNumeric.includes('가슴둘레(허리)\u3000\u3000FREE') &&
      daangnNonNumeric.includes('총장\u3000\u3000\u3000\u3000\u3000\u3000\u2004\u20040'),
    '비숫자/0 이하 실측 원본 유지 실패'
  );
  console.log('   ✅ 가격 파싱 · 구제로 원가 역전 방지 · 당근 실측 포맷 검증 통과');

  console.log('🔍 [2/6] 통합 웹 백엔드 서버 기동 및 회원가입·무료크레딧·QR토큰 검증...');
  const app = await createServerApp();
  const server = app.listen(0);
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const testUser = `tester_${Date.now().toString().slice(-6)}`;
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: testUser,
        email: `${testUser}@example.com`,
        password: 'password123!',
        shopName: '성수 테스트 빈티지',
      }),
    });
    const signupJson: any = await signupRes.json();
    assert.equal(signupRes.status, 201, `회원가입 실패: ${JSON.stringify(signupJson)}`);
    assert.equal(signupJson.user.analysisCredits, INITIAL_FREE_ANALYSIS_CREDITS);
    assert.equal(signupJson.user.fittingCredits, INITIAL_FREE_FITTING_CREDITS);
    const token: string = signupJson.token;
    const userId: number = Number(signupJson.user.id);

    // QR 365일 페어링 토큰 검증
    const qrRes = await fetch(`${baseUrl}/api/auth/qr-token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ clientOrigin: baseUrl }),
    });
    const qrJson: any = await qrRes.json();
    assert.ok(qrJson.mobileUrl.includes('/m?pairToken='));
    console.log('   ✅ 회원가입 무료 크레딧 자동 지급 및 QR 자동로그인 토큰 검증 통과');

    console.log('🔍 [3/6] 상품 이미지 업로드 및 8부위 디테일컷 4장 합본(Jimp) 생성 검증...');
    // 테스트용 의류 샘플 이미지 생성 (밝은 배경 + 중앙 네이비 의류 영역)
    const sampleImg = new Jimp({ width: 960, height: 1280, color: 0xf8fafcff });
    for (let y = 180; y < 1050; y++) {
      for (let x = 200; x < 760; x++) {
        sampleImg.setPixelColor(0x1e293bff, x, y);
      }
    }
    const sampleBuf = await sampleImg.getBuffer('image/jpeg', { quality: 90 });

    const createProdRes = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        skipAi: true,
        productName: '폴로 랄프로렌 코튼 자켓 105',
        marketDescription: '가슴(허리)단면 : 60cm / 총장 : 71cm\n\n제품상태 : 사용감 적음\n\n깔끔한 컨디션의 빈티지 자켓입니다.',
        realSize: '60,71',
        condition: '사용감 적음',
        targetGroup: '남성',
        color: '네이비',
        material: '면 100%',
        salePrice: 49000,
        base64Photos: [
          {
            base64: sampleBuf.toString('base64'),
            mimeType: 'image/jpeg',
            role: 'original',
            label: '원본 1',
          },
        ],
      }),
    });
    const createProdJson: any = await createProdRes.json();
    assert.equal(createProdRes.status, 201);
    assert.equal(createProdJson.product.color, '네이비', '신규 color 필드 저장 검증 실패');
    assert.equal(createProdJson.product.material, '면 100%', '신규 material 필드 저장 검증 실패');
    assert.equal(createProdJson.product.targetGroup, '남성', '신규 targetGroup 필드 저장 검증 실패');
    const productId: number = createProdJson.product.id;

    // 브랜드·카테고리·해시태그·상품군·색상·소재 보강 업데이트
    const updateProdRes = await fetch(`${baseUrl}/api/products/${productId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        brand: 'POLO RALPH LAUREN',
        category: '아우터 > 자켓',
        gender: '남성',
        targetGroup: '유니섹스',
        color: '네이비 / 베이지 배색',
        material: '면 80%, 폴리에스터 20%',
        size: '105 (XL)',
        hashtags: '#폴로자켓 #빈티지아우터 #아메카지 #오버핏 #랄프로렌',
      }),
    });
    const updateProdJson: any = await updateProdRes.json();
    assert.equal(updateProdJson.product.targetGroup, '유니섹스', 'targetGroup 업데이트 검증 실패');
    assert.equal(updateProdJson.product.color, '네이비 / 베이지 배색', 'color 업데이트 검증 실패');
    assert.equal(updateProdJson.product.material, '면 80%, 폴리에스터 20%', 'material 업데이트 검증 실패');

    // 8부위 디테일컷 합본 4장 생성 호출
    const detailRes = await fetch(`${baseUrl}/api/products/${productId}/detail-cuts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const detailJson: any = await detailRes.json();
    assert.equal(detailRes.status, 200, `디테일컷 실패: ${JSON.stringify(detailJson)}`);
    assert.equal(detailJson.generatedCount, 4);
    assert.equal(detailJson.product.images.length, 5); // 원본 1 + 디테일 합본 4
    console.log('   ✅ 상품 등록 및 8부위 디테일컷 합본 4장 클라우드 생성 통과');

    console.log('🔍 [3+/6] 커스텀 폴더 · 폴더 기반 자동 관리품번(발급·건너뛰기·이동·삭제) 검증...');
    await verifyFolderProductCodeRules(baseUrl, token, sampleBuf.toString('base64'));
    console.log('   ✅ 폴더별 일련번호 · 구분자/자릿수 · 중복 건너뛰기 · 재발급/유지 이동 · 순환 차단 · 삭제 보정 통과');

    console.log('🔍 [3++/6] 무손실 단일 ZIP 다운로드(정순/역순/장수헤더/401/404) · MIME 폴백 및 사용자 선택 condition 우선 보존 검증...');
    await verifyConditionAndLosslessZipIntegrity(baseUrl, token, productId);
    console.log('   ✅ PKZIP 2.0 STORE 무손실 바이트 일치(정순/역순) · 장수 헤더 · MIME 폴백 · 401/404 차단 · condition 우선 보존 통과');

    console.log('🔍 [4/6] 번개장터 · 스마트스토어 · 카페24 엑셀(.xlsx) 및 맞춤 템플릿 매핑 검증...');
    for (const target of ['bunjang', 'naver_smartstore', 'cafe24'] as const) {
      const exRes = await fetch(`${baseUrl}/api/platforms/excel-export`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ target, productIds: [productId], shippingFee: 3500 }),
      });
      assert.equal(exRes.status, 200, `${target} 엑셀 응답 실패`);
      const arrBuf = await exRes.arrayBuffer();
      const wb = XLSX.read(Buffer.from(arrBuf), { type: 'buffer' });
      const rows: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
      assert.equal(rows.length, 2, `${target} 엑셀 행 개수 오류`);
      const flatRowStr = JSON.stringify(rows[1]);
      assert.ok(flatRowStr.includes('49000'), `${target} 판매가 누락`);
      assert.ok(flatRowStr.includes('http'), `${target} 공개 이미지 URL 누락`);
      if (target !== 'bunjang') {
        assert.ok(flatRowStr.includes('면 80%, 폴리에스터 20%'), `${target} 상세 HTML 소재 매핑 누락`);
        assert.ok(flatRowStr.includes('네이비 / 베이지 배색'), `${target} 상세 HTML 색상 매핑 누락`);
      }
    }

    // 선택 상품 미지정 시 전체 재고 폴백 차단 회귀 검증 (excel-export & excel-export-custom)
    const emptyIdsRes = await fetch(`${baseUrl}/api/platforms/excel-export`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ target: 'bunjang', productIds: [], shippingFee: 3500 }),
    });
    const emptyIdsJson: any = await emptyIdsRes.json();
    assert.equal(emptyIdsRes.status, 400, 'productIds: [] 요청이 HTTP 400으로 차단되지 않았습니다.');
    assert.equal(emptyIdsJson.success, false);

    const missingIdsRes = await fetch(`${baseUrl}/api/platforms/excel-export`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ target: 'bunjang', shippingFee: 3500 }),
    });
    const missingIdsJson: any = await missingIdsRes.json();
    assert.equal(missingIdsRes.status, 400, 'productIds 누락 요청이 HTTP 400으로 차단되지 않았습니다.');
    assert.equal(missingIdsJson.success, false);

    const nonExistentIdsRes = await fetch(`${baseUrl}/api/platforms/excel-export`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ target: 'bunjang', productIds: [99999999], shippingFee: 3500 }),
    });
    const nonExistentIdsJson: any = await nonExistentIdsRes.json();
    assert.equal(
      nonExistentIdsRes.status,
      400,
      '존재하지 않는 productIds 요청이 HTTP 400으로 차단되지 않았습니다.'
    );
    assert.equal(nonExistentIdsJson.success, false);

    const templateWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      templateWb,
      XLSX.utils.aoa_to_sheet([['상품명', '판매가', '대표이미지']]),
      '양식'
    );
    const templateBuf = XLSX.write(templateWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const makeCustomExportForm = (productIdsField?: string) => {
      const form = new FormData();
      form.append('target', 'bunjang');
      if (productIdsField !== undefined) {
        form.append('productIds', productIdsField);
      }
      form.append(
        'templateFile',
        new Blob([new Uint8Array(templateBuf)], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
        'custom_template.xlsx'
      );
      return form;
    };

    const customBadJsonRes = await fetch(`${baseUrl}/api/platforms/excel-export-custom`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: makeCustomExportForm('{invalid-json'),
    });
    const customBadJson: any = await customBadJsonRes.json();
    assert.equal(
      customBadJsonRes.status,
      400,
      '맞춤 양식 잘못된 productIds JSON이 HTTP 400으로 차단되지 않았습니다.'
    );
    assert.equal(customBadJson.success, false);

    const customEmptyRes = await fetch(`${baseUrl}/api/platforms/excel-export-custom`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: makeCustomExportForm('[]'),
    });
    const customEmptyJson: any = await customEmptyRes.json();
    assert.equal(
      customEmptyRes.status,
      400,
      '맞춤 양식 productIds: [] 요청이 HTTP 400으로 차단되지 않았습니다.'
    );
    assert.equal(customEmptyJson.success, false);

    const customMissingRes = await fetch(`${baseUrl}/api/platforms/excel-export-custom`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: makeCustomExportForm(),
    });
    const customMissingJson: any = await customMissingRes.json();
    assert.equal(
      customMissingRes.status,
      400,
      '맞춤 양식 productIds 누락 요청이 HTTP 400으로 차단되지 않았습니다.'
    );
    assert.equal(customMissingJson.success, false);

    const customOkRes = await fetch(`${baseUrl}/api/platforms/excel-export-custom`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: makeCustomExportForm(JSON.stringify([productId])),
    });
    assert.equal(customOkRes.status, 200, '맞춤 양식 선택 상품 1건 다운로드 실패');
    const customOkWb = XLSX.read(Buffer.from(await customOkRes.arrayBuffer()), { type: 'buffer' });
    const customOkRows: any[][] = XLSX.utils.sheet_to_json(
      customOkWb.Sheets[customOkWb.SheetNames[0]],
      { header: 1 }
    );
    assert.equal(customOkRows.length, 2, '맞춤 양식 엑셀에 선택 상품 외 다른 상품이 혼입되었습니다.');

    console.log(
      '   ✅ 3대 오픈마켓 대량등록 엑셀(.xlsx) 컬럼 매핑 및 미선택 전체 폴백 차단 검증 통과'
    );

    console.log('🔍 [5/6] 구제로 자동 업로드 및 스마트스토어/카페24 API 어댑터 검증...');
    const gujeroRes = await fetch(`${baseUrl}/api/platforms/gujero/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ productIds: [productId] }),
    });
    const gujeroJson: any = await gujeroRes.json();
    assert.equal(gujeroJson.success, true);
    assert.ok(gujeroJson.uploadedIds.includes(productId));

    const apiCheckRes = await fetch(`${baseUrl}/api/platforms/api-upload-check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ platform: 'naver_smartstore' }),
    });
    const apiCheckJson: any = await apiCheckRes.json();
    assert.equal(apiCheckJson.success, true);
    console.log('   ✅ 구제로 자동 업로드 검증 및 쇼핑몰 API 어댑터 상태 통과');

    console.log('🔍 [6/6] 판매완료 전환 -> 구매자 배송지 -> 5대 택배사(한진 무헤더 0패딩 포함) 엑셀 검증...');
    const soldRes = await fetch(`${baseUrl}/api/products/${productId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ status: 'sold', salePlatform: '번개장터' }),
    });
    assert.equal(soldRes.status, 200);
    await soldRes.text();

    const ordersRes = await fetch(`${baseUrl}/api/shipping/orders`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const ordersJson: any = await ordersRes.json();
    assert.equal(ordersJson.orders.length, 1);
    const orderId = ordersJson.orders[0].id;

    const orderUpdateRes = await fetch(`${baseUrl}/api/shipping/orders/${orderId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        buyerName: '홍길동',
        buyerPhone: '010-1234-5678',
        buyerZonecode: '4782', // 4자리 입력 시 한진에서 04782로 5자리 0패딩 검증
        buyerAddress: '서울 성동구 성수이로 10',
        buyerAddressDetail: '201호',
        courierProvider: 'HANJIN',
        trackingNumber: '412345678901',
      }),
    });
    assert.equal(orderUpdateRes.status, 200);
    await orderUpdateRes.text();

    const hanjinRes = await fetch(`${baseUrl}/api/shipping/export-courier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ courierProvider: 'HANJIN', groupSameBuyer: true }),
    });
    assert.equal(hanjinRes.status, 200);
    const hanjinWb = XLSX.read(Buffer.from(await hanjinRes.arrayBuffer()), { type: 'buffer' });
    const hanjinRows: any[][] = XLSX.utils.sheet_to_json(hanjinWb.Sheets[hanjinWb.SheetNames[0]], {
      header: 1,
    });
    assert.equal(hanjinRows.length, 1, '한진택배는 무헤더 1행 데이터여야 합니다.');
    assert.equal(hanjinRows[0][0], '홍길동');
    assert.equal(hanjinRows[0][4], '04782', '한진택배 우편번호 5자리 0패딩 검증 실패');
    console.log('   ✅ 판매완료 주문 생성 · 운송장 · 한진/CJ 등 5대 택배사 엑셀 검증 통과');

    console.log('🔍 [6+/6] 판매완료 타 마켓 자동 삭제 무결성(삭제 페이로드 · 구제로 옛 품번 · 판매처 보호 · 중복 큐 차단) 검증...');
    await verifySoldCleanupIntegrity(baseUrl, token, sampleBuf.toString('base64'));
    console.log('   ✅ 삭제 전용 페이로드 · 구제로 codeHistory 후보 · 판매처 강제 보호 · 인플라이트 삭제 중복 차단 통과');

    console.log('🔍 [6++/6] 네이버 스마트스토어 커머스API 무결성(시크릿 암호화/비노출 · Bcrypt 전자서명 · 페이로드/고시 · 아웃바운드 IP) 검증...');
    await verifyNaverSmartStoreIntegrity(baseUrl, token);
    console.log('   ✅ AES-256-GCM 왕복 암복호화 · Bcrypt 서명 · WEAR/SHOES/BAG/FASHION_ITEMS 고시 · 시크릿 비노출 · IP 조회 통과');

    console.log('🔍 [6+++/6] 스마트스토어 양방향 주문·배송 자동 연동 무결성(24h 윈도우 · 상태분류 · 멱등 업서트 · 상품매칭 · 택배사 매핑 · 취소 제외) 검증...');
    await verifySmartStoreOrderSyncIntegrity(baseUrl, token, userId);
    console.log('   ✅ 72h 슬라이딩 윈도우 · 상세파싱/상태분류 · 멱등 업서트/수동송장 보존 · 3단계 상품매칭 · 5대 택배사 왕복 · 취소주문 엑셀 제외 통과');

    console.log('🔍 [6++++/6] AI 모델핏 생성 즉시 자동수집(Opt-Out) · 슈퍼관리자 사후제외/일괄관리 · VTON 거울셀카 감점 검증...');
    await verifyFittingAutoCollectionAndAdminExclusion(baseUrl, token, userId, productId);
    console.log('   ✅ neck_down/mirror_selfie 자동수집 · 중복차단 · 관리자 제외 보존(/apply 무덮어쓰기) · bulk API · VTON 구도 우선순위 통과');

    console.log('🔍 [6+++++/6] 매출·마켓 통계 SSOT 엔진(KST 경계 · 취소 제외 · 동기간 비교) 및 2시트 리포트 엑셀 검증...');
    await verifySalesAnalyticsIntegrity(baseUrl, token);
    console.log('   ✅ KST 날짜 경계 · 마켓 별칭 정규화 · 취소 제외 · 직전 동기간 비교 · 매출 리포트 2시트 정합성 통과');

    console.log('🔍 [6++++++/6] 5대 택배사 공식 실무 양식(우체국 영문파일명/8열 · CJ/롯데/로젠 확장열 · 한진 H열) 및 맞춤 양식 자동 매칭 검증...');
    await verifyCourierFormatsAndCustomTemplate(baseUrl, token, orderId);
    console.log('   ✅ 5대 택배사 실무 양식 · 우체국 영문 파일명/주소분리 · 한진 무헤더 하위호환 · 맞춤 양식 자동 매핑 통과');

    console.log('🔍 [6+++++++/6] 주문 판매취소/환불 처리(이력 보존 · 로컬 판매중 복귀 · 택배 제외 · 순매출 제외 · 중복 차단) 검증...');
    await verifyOrderCancelRefundFlow(baseUrl, token, sampleBuf.toString('base64'));
    console.log('   ✅ 주문 취소·환불 이력 보존 · 연결 상품 판매중 복귀 · 택배/순매출 제외 · 중복 취소 400 차단 통과');

    // 프로덕션 정적 번들(/ 및 /m 모바일 PWA 라우트) 응답 검증
    const rootHtmlRes = await fetch(`${baseUrl}/`, { headers: { Connection: 'close' } });
    assert.equal(rootHtmlRes.status, 200);
    await rootHtmlRes.text();
    const mobileHtmlRes = await fetch(`${baseUrl}/m`, { headers: { Connection: 'close' } });
    assert.equal(mobileHtmlRes.status, 200);
    await mobileHtmlRes.text();
    console.log('   ✅ PC 웹 스튜디오(/) 및 QR 모바일 웹앱(/m) 정적 라우팅 검증 통과');
    console.log('\n🎉 모든 자체 통합 검증을 에러 0건으로 완벽히 통과했습니다!');
  } finally {
    try {
      const undiciDispatcher = (globalThis as any)[Symbol.for('undici.globalDispatcher.1')];
      if (typeof undiciDispatcher?.close === 'function') {
        await undiciDispatcher.close();
      }
    } catch {}
    server.closeIdleConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      const localDbFile = path.resolve(process.cwd(), 'data', 'gujefit_local_db.json');
      if (fs.existsSync(localDbFile)) fs.unlinkSync(localDbFile);
    } catch {}
    try {
      const uploadsTestDir = path.resolve(process.cwd(), 'uploads', 'products');
      removeDirRecursivelySafe(uploadsTestDir);
    } catch {}
  }
}

/**
 * Windows Node 24 + OneDrive 환경에서 `fs.rmSync({ recursive: true })`가 네이티브 크래시(-1073740791)를
 * 일으키는 회귀를 우회하기 위해 순수 재귀 `unlinkSync` + `rmdirSync`로 임시 테스트 디렉터리를 정리합니다.
 */
function removeDirRecursivelySafe(targetDir: string): void {
  if (!fs.existsSync(targetDir)) return;
  for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
    const fullPath = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      removeDirRecursivelySafe(fullPath);
    } else {
      fs.unlinkSync(fullPath);
    }
  }
  fs.rmdirSync(targetDir);
}

main().catch((err) => {
  console.error('❌ 검증 실패:', err);
  process.exit(1);
});

/**
 * 커스텀 폴더 + 자동 관리품번 REST 통합 검증
 * - 실제 HTTP 경로(/api/folders, /api/products, /api/products/move)를 그대로 호출해
 *   서버 발급 품번이 shared/productCodeRules 규칙과 정확히 일치하는지 확인합니다.
 */
async function verifyFolderProductCodeRules(
  baseUrl: string,
  token: string,
  sampleBase64: string
): Promise<void> {
  const call = async (method: string, urlPath: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json: any = await res.json().catch(() => null);
    return { status: res.status, json };
  };
  const expectOk = async (method: string, urlPath: string, body?: unknown) => {
    const r = await call(method, urlPath, body);
    assert.ok(r.status >= 200 && r.status < 300, `${method} ${urlPath} 실패(${r.status}): ${JSON.stringify(r.json)}`);
    return r.json;
  };
  // folderId 키를 생략하면 작업 폴더에 저장, 넘기면 해당 폴더(null = 미분류)에 저장됩니다.
  const createProduct = async (extra: Record<string, unknown> = {}) => {
    const json = await expectOk('POST', '/api/products', {
      skipAi: true,
      productName: '폴더 품번 검증 상품',
      salePrice: 10000,
      base64Photos: [{ base64: sampleBase64, mimeType: 'image/jpeg', role: 'original' }],
      ...extra,
    });
    return json.product;
  };

  // 1) 12월(12) > 17일(17) 생성 + 작업 폴더 지정 → 1217001, 1217002 (통합 순번 연속)
  const dec = (await expectOk('POST', '/api/folders', { name: '12월', parentId: null, code: '12' })).folder;
  const day17 = (await expectOk('POST', '/api/folders', { name: '17일', parentId: dec.id, code: '17' })).folder;
  const dupName = await call('POST', '/api/folders', { name: '12월', parentId: null });
  assert.equal(dupName.status, 400, '같은 위치 같은 이름 폴더 중복 생성이 차단되지 않았습니다.');
  const activeRes = await expectOk('PUT', '/api/folders/active', { folderId: day17.id });
  assert.equal(activeRes.activeFolderId, day17.id);

  const pA = await createProduct();
  const pB = await createProduct();
  assert.equal(pA.productCode, '1217001', `첫 자동 품번 오류: ${pA.productCode}`);
  assert.equal(pB.productCode, '1217002', `두 번째 자동 품번 오류: ${pB.productCode}`);
  assert.equal(pA.folderId, day17.id, '작업 폴더 저장 실패');
  assert.equal(pB.seqNum, pA.seqNum + 1, '통합 순번(seqNum)이 연속되지 않습니다.');

  // 2) 시작 번호 50으로 변경 → 1217050
  await expectOk('PATCH', `/api/folders/${day17.id}`, { nextSerial: 50 });
  const p50 = await createProduct();
  assert.equal(p50.productCode, '1217050', `시작 번호 변경 반영 실패: ${p50.productCode}`);

  // 3) 구분자 '-', 4자리 → 12-17-0051
  const settingsRes = await expectOk('PUT', '/api/folders/settings', { serialDigits: 4, separator: '-' });
  assert.deepEqual(settingsRes.settings, { serialDigits: 4, separator: '-' });
  const p51 = await createProduct();
  assert.equal(p51.productCode, '12-17-0051', `구분자/자릿수 반영 실패: ${p51.productCode}`);

  // 4) 직접 입력 품번 우선 + 일련번호 미소모, 기존 품번과 겹치면 다음 번호로 건너뛰기
  const manual = await createProduct({ productCode: 'MY-CODE-1' });
  assert.equal(manual.productCode, 'MY-CODE-1', '직접 입력 관리품번이 우선되지 않았습니다.');
  assert.equal(manual.folderId, day17.id);
  const blocker = await createProduct({ productCode: '12-17-0052', folderId: null });
  assert.equal(blocker.folderId, null, 'folderId=null 요청이 미분류로 저장되지 않았습니다.');
  const pSkip = await createProduct();
  assert.equal(pSkip.productCode, '12-17-0053', `기존 품번 건너뛰기 실패: ${pSkip.productCode}`);

  // 5) 다른 폴더로 reissue 이동 → 새 품번 + codeHistory, keep 이동 → 품번 유지
  const day18 = (await expectOk('POST', '/api/folders', { name: '18일', parentId: dec.id, code: '18' })).folder;
  const reissue = await expectOk('POST', '/api/products/move', {
    productIds: [pA.id],
    targetFolderId: day18.id,
    codeMode: 'reissue',
  });
  assert.equal(reissue.reissuedCount, 1);
  assert.equal(reissue.products[0].productCode, '12-18-0001', `재발급 품번 오류: ${reissue.products[0].productCode}`);
  assert.equal(reissue.products[0].codeHistory[0], '1217001', '이전 품번 이력 보관 실패');
  const keep = await expectOk('POST', '/api/products/move', {
    productIds: [pB.id],
    targetFolderId: day18.id,
    codeMode: 'keep',
  });
  assert.equal(keep.reissuedCount, 0);
  assert.equal(keep.keptCodeCount, 1);
  assert.equal(keep.products[0].productCode, '1217002', 'keep 이동 시 품번이 바뀌었습니다.');
  assert.equal(keep.products[0].folderId, day18.id);

  // 6) 순환 이동(부모를 자식 아래로) 거부
  const cyclic = await call('PATCH', `/api/folders/${dec.id}`, { parentId: day17.id });
  assert.equal(cyclic.status, 400, '순환 폴더 이동이 차단되지 않았습니다.');

  // 7) move_up 삭제 → 상품은 상위(12월)로 이동(품번 유지) + 작업 폴더 자동 보정
  await expectOk('PUT', '/api/folders/active', { folderId: day18.id });
  const delRes = await expectOk('DELETE', `/api/folders/${day18.id}`, { mode: 'move_up' });
  assert.deepEqual(delRes.deletedFolderIds, [day18.id]);
  assert.equal(delRes.movedProductCount, 2);
  const tree = await expectOk('GET', '/api/folders');
  assert.equal(tree.activeFolderId, dec.id, '삭제된 작업 폴더가 상위 폴더로 보정되지 않았습니다.');
  assert.equal(tree.counts[String(dec.id)], 2, '상위 폴더 상품 수 집계 오류');
  const me = await expectOk('GET', '/api/auth/me');
  assert.equal(me.user.activeFolderId, dec.id, '/api/auth/me 작업 폴더 노출 오류');
  assert.deepEqual(me.user.productCodeSettings, { serialDigits: 4, separator: '-' });
  const listJson = await expectOk('GET', '/api/products');
  const movedA = listJson.items.find((p: any) => p.id === pA.id);
  assert.equal(movedA.folderId, dec.id);
  assert.equal(movedA.productCode, '12-18-0001', 'move_up 삭제 시 품번이 바뀌면 안 됩니다.');

  // 8) 코드 없는 위치(미분류 또는 코드 없는 폴더) 이동 시 reissue는 이전 품번을 이력에 보관하고 기본 순번(빈 품번)으로 초기화, keep은 유지
  const noCode = (await expectOk('POST', '/api/folders', { name: '보관함', parentId: null })).folder;
  const resetToNoCode = await expectOk('POST', '/api/products/move', {
    productIds: [pB.id],
    targetFolderId: noCode.id,
    codeMode: 'reissue',
  });
  assert.equal(resetToNoCode.reissuedCount, 1, '코드 없는 폴더로 reissue 이동 시 reissuedCount가 1이어야 합니다.');
  assert.equal(resetToNoCode.keptCodeCount, 0, '코드 없는 폴더로 reissue 이동 시 keptCodeCount가 0이어야 합니다.');
  assert.equal(resetToNoCode.products[0].folderId, noCode.id);
  assert.equal(resetToNoCode.products[0].productCode, '', '코드 없는 폴더로 reissue 이동 시 품번이 빈 문자열로 초기화되어야 합니다.');
  assert.equal(resetToNoCode.products[0].codeHistory[0], '1217002', '초기화된 이전 품번이 codeHistory 맨 앞에 보관되어야 합니다.');

  // 이미 품번이 비어 있는 상품을 코드 없는 폴더 → 미분류(null)로 reissue 이동 시 재초기화 대신 keptCodeCount로 집계
  const emptyToUnclassified = await expectOk('POST', '/api/products/move', {
    productIds: [pB.id],
    targetFolderId: null,
    codeMode: 'reissue',
  });
  assert.equal(emptyToUnclassified.reissuedCount, 0, '이미 빈 품번 상품의 미분류 이동은 reissuedCount=0이어야 합니다.');
  assert.equal(emptyToUnclassified.keptCodeCount, 1, '이미 빈 품번 상품의 미분류 이동은 keptCodeCount=1이어야 합니다.');
  assert.equal(emptyToUnclassified.products[0].folderId, null);
  assert.equal(emptyToUnclassified.products[0].productCode, '');
  assert.equal(emptyToUnclassified.products[0].codeHistory[0], '1217002', '기존 품번 이력이 유지되어야 합니다.');

  // 코드 있는 상품(pA)을 미분류(null)로 keep 이동 → 기존 품번 유지, 이후 코드 없는 폴더로 reissue 이동 → 빈 품번 초기화 + 이력 보관
  const keepToUnclassified = await expectOk('POST', '/api/products/move', {
    productIds: [pA.id],
    targetFolderId: null,
    codeMode: 'keep',
  });
  assert.equal(keepToUnclassified.reissuedCount, 0);
  assert.equal(keepToUnclassified.keptCodeCount, 1);
  assert.equal(keepToUnclassified.products[0].folderId, null);
  assert.equal(keepToUnclassified.products[0].productCode, '12-18-0001', '미분류 keep 이동 시 기존 품번이 유지되어야 합니다.');

  const resetFromUnclassified = await expectOk('POST', '/api/products/move', {
    productIds: [pA.id],
    targetFolderId: noCode.id,
    codeMode: 'reissue',
  });
  assert.equal(resetFromUnclassified.reissuedCount, 1);
  assert.equal(resetFromUnclassified.keptCodeCount, 0);
  assert.equal(resetFromUnclassified.products[0].folderId, noCode.id);
  assert.equal(resetFromUnclassified.products[0].productCode, '', 'reissue 이동 시 품번이 빈 문자열로 초기화되어야 합니다.');
  assert.equal(resetFromUnclassified.products[0].codeHistory[0], '12-18-0001', '이전 품번 12-18-0001이 이력 맨 앞에 보관되어야 합니다.');
  assert.equal(resetFromUnclassified.products[0].codeHistory[1], '1217001', '이전 이력 1217001도 보존되어야 합니다.');

  // 9) delete_all → 하위 폴더 + 안의 상품 모두 삭제
  const tmp = (await expectOk('POST', '/api/folders', { name: 'TMP', parentId: null, code: 'T' })).folder;
  const tmpChild = (await expectOk('POST', '/api/folders', { name: '하위', parentId: tmp.id })).folder;
  const tmpProduct = await createProduct({ folderId: tmpChild.id });
  assert.equal(tmpProduct.productCode, 'T-0001', `코드 없는 하위 폴더는 상위 코드만 사용해야 합니다: ${tmpProduct.productCode}`);
  const delAll = await expectOk('DELETE', `/api/folders/${tmp.id}`, { mode: 'delete_all' });
  assert.equal(delAll.deletedFolderIds.length, 2);
  assert.equal(delAll.deletedProductCount, 1);
  const afterDel = await expectOk('GET', '/api/products');
  assert.ok(!afterDel.items.some((p: any) => p.id === tmpProduct.id), 'delete_all 후 상품이 남아 있습니다.');

  // 다음 검증 단계에 영향이 없도록 작업 폴더를 미분류로 되돌립니다.
  await expectOk('PUT', '/api/folders/active', { folderId: null });
}

/**
 * 판매완료 타 마켓 자동 삭제 무결성 회귀 검증
 * 1) buildNormalizedMarketPayload 삭제 모드 완화 (가격 0원 · 이미지 0장 · 빈 상품명 · 분석중)
 * 2) 구제로 후보 마스터코드에 폴더 이동 전 codeHistory(옛 품번) 포함 여부
 * 3) POST /api/products/:id/mark-sold-and-cleanup 판매처 강제 보호 + 0원 상품 삭제 큐 진입 + 연타 중복 큐 차단
 */
async function verifySoldCleanupIntegrity(
  baseUrl: string,
  token: string,
  sampleBase64: string
): Promise<void> {
  // 1) buildNormalizedMarketPayload 단위 검증
  const emptyProduct: ProductItem = {
    id: 9999,
    userId: 1,
    username: 'tester',
    productCode: '1218001',
    codeHistory: ['1217001', 'shop1-1216001'],
    seqNum: 99,
    analysisStatus: 'analyzing',
    status: 'onsale',
    gender: '남성',
    targetGroup: '남성',
    color: '',
    material: '',
    brand: '',
    styleCode: '',
    authenticity: '정가품모름',
    category: '',
    productName: '',
    size: '',
    realSize: '',
    condition: '사용감 적음',
    defect: '',
    originalPrice: 0,
    salePrice: 0,
    shortDescription: '',
    marketDescription: '',
    snsCaption: '',
    hashtags: '',
    style: '',
    season: '',
    nameEN: '',
    nameTH: '',
    descEN: '',
    descTH: '',
    images: [],
    thumbnailUrl: '',
    gujeroStatus: '등록완료',
    naverProductNo: '',
    cafe24ProductNo: '',
    bunjangExportedAt: '',
    bunjangPid: '111111',
    joongnaPid: '222222',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const uploadRes = buildNormalizedMarketPayload(emptyProduct, { mode: 'upload' });
  assert.equal(uploadRes.ok, false, '업로드 모드는 가격 0원·이미지 0장·빈 상품명을 거부해야 합니다.');

  const doneEmptyProduct: ProductItem = { ...emptyProduct, analysisStatus: 'done' };
  const uploadDoneRes = buildNormalizedMarketPayload(doneEmptyProduct, { mode: 'upload' });
  assert.equal(uploadDoneRes.ok, false, '분석완료라도 가격 0원·이미지 0장·빈 상품명은 업로드 모드에서 거부되어야 합니다.');

  const deleteRes = buildNormalizedMarketPayload(emptyProduct, { mode: 'delete' });
  assert.equal(deleteRes.ok, true, '삭제 모드는 가격 0원·이미지 0장·빈 상품명·분석중 상품도 허용해야 합니다.');
  if (deleteRes.ok) {
    assert.equal(deleteRes.payload.price, 0);
    assert.equal(deleteRes.payload.imageUrls.length, 0);
    assert.equal(deleteRes.payload.baseTitle, '상품 #99');
  }

  // 2) 구제로 후보 마스터코드에 옛 품번(codeHistory) 포함 여부 단위 검증
  const gujeroCandidates = buildGujeroCandidateMasterCodes(emptyProduct, 'shop1');
  assert.ok(gujeroCandidates.has('shop1-1218001'), '현재 관리품번 마스터코드 누락');
  assert.ok(gujeroCandidates.has('shop1-1217001'), 'codeHistory 옛 품번 마스터코드 누락');
  assert.ok(gujeroCandidates.has('shop1-1216001'), '접두어 포함 codeHistory 옛 품번 처리 오류');
  assert.ok(gujeroCandidates.has('shop1-99'), 'seqNum 폴백 마스터코드 누락');

  // 3) POST /api/products/:id/mark-sold-and-cleanup 통합 검증
  const createRes = await fetch(`${baseUrl}/api/products`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      skipAi: true,
      productName: '판매완료 삭제 테스트 상품',
      salePrice: 0,
      base64Photos: [{ base64: sampleBase64, mimeType: 'image/jpeg', role: 'original' }],
    }),
  });
  const createJson: any = await createRes.json();
  assert.equal(createRes.status, 201, `삭제 테스트 상품 생성 실패: ${JSON.stringify(createJson)}`);
  const soldTestId: number = createJson.product.id;

  // 가격 0원 · 빈 상품명 · 이미지 0장 · 활성 PID(번장/중고나라) 설정
  const patchRes = await fetch(`${baseUrl}/api/products/${soldTestId}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      salePrice: 0,
      productName: '',
      images: [],
      bunjangPid: '111111',
      joongnaPid: '222222',
    }),
  });
  assert.equal(patchRes.status, 200, '삭제 테스트 상품 PID/0원 설정 실패');
  await patchRes.text();

  // 1차 호출: 번개장터 판매완료 + deleteChannels에 ['bunjang', 'joongna'] 전달 -> bunjang 강제 제외, joongna만 삭제 큐 등록
  const cleanup1Res = await fetch(`${baseUrl}/api/products/${soldTestId}/mark-sold-and-cleanup`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      soldChannelKey: 'bunjang',
      salePlatform: '번개장터',
      deleteChannels: ['bunjang', 'joongna'],
    }),
  });
  const cleanup1Json: any = await cleanup1Res.json();
  assert.equal(cleanup1Res.status, 200, `1차 판매완료 정리 실패: ${JSON.stringify(cleanup1Json)}`);
  assert.equal(cleanup1Json.success, true);
  assert.equal(cleanup1Json.product.status, 'sold');
  assert.deepEqual(
    cleanup1Json.queuedDeleteMarkets,
    ['joongna'],
    `판매처 bunjang 강제 제외 및 0원 상품 joongna 삭제 큐 진입 실패: ${JSON.stringify(cleanup1Json)}`
  );
  assert.ok(Array.isArray(cleanup1Json.failedChannels), 'failedChannels 배열 누락');
  assert.ok(Array.isArray(cleanup1Json.skippedDetails), 'skippedDetails 배열 누락');

  // 2차 연타 호출: cleanupOnly + joongna 재요청 -> 인플라이트 중복 차단
  const cleanup2Res = await fetch(`${baseUrl}/api/products/${soldTestId}/mark-sold-and-cleanup`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      cleanupOnly: true,
      deleteChannels: ['joongna'],
    }),
  });
  const cleanup2Json: any = await cleanup2Res.json();
  assert.equal(cleanup2Res.status, 200, `2차 연타 정리 응답 실패: ${JSON.stringify(cleanup2Json)}`);
  assert.equal(cleanup2Json.success, true);
  assert.equal(
    cleanup2Json.queuedDeleteMarkets.length,
    0,
    `삭제 인플라이트 중복 큐가 차단되지 않았습니다: ${JSON.stringify(cleanup2Json)}`
  );
  assert.ok(
    Array.isArray(cleanup2Json.skippedDetails) &&
      cleanup2Json.skippedDetails.some((detail: string) => detail.includes('중복 차단')),
    `skippedDetails에 중복 차단 사유가 없습니다: ${JSON.stringify(cleanup2Json)}`
  );
  assert.equal(
    cleanup1Json.smartstoreDeleted,
    false,
    'mark-sold-and-cleanup 응답에 smartstoreDeleted 필드가 포함되어야 합니다.'
  );
}

/**
 * 네이버 스마트스토어 커머스API 백엔드 무결성 및 시크릿 보안 회귀 검증
 * 1) AES-256-GCM 암호화/복호화 왕복 일치 및 시크릿 마스킹
 * 2) Bcrypt 전자서명(buildNaverClientSecretSign) Base64/해시 유효성
 * 3) 원상품 페이로드 빌더(WEAR/SHOES/BAG/FASHION_ITEMS, OLD/NEW, 10원 반올림, 출고지/반품지/묶음그룹)
 * 4) PUT/GET /api/platforms/connections 시크릿 암호문·평문 완전 비노출 및 빈 시크릿 저장 시 기존 시크릿 보존
 * 5) GET /api/platforms/outbound-ip 정상 응답
 */
async function verifyNaverSmartStoreIntegrity(baseUrl: string, token: string): Promise<void> {
  // 1) AES-256-GCM 암복호화 및 마스킹
  const testPlainSecret = bcrypt.genSaltSync(10);
  const encrypted = encryptSmartStoreSecret(testPlainSecret);
  assert.ok(encrypted.startsWith('v1:'), `암호문 포맷 오류: ${encrypted}`);
  assert.notEqual(encrypted, testPlainSecret, '시크릿이 평문 그대로 반환되었습니다.');
  assert.equal(
    decryptSmartStoreSecret(encrypted),
    testPlainSecret,
    'AES-256-GCM 왕복 복호화 불일치'
  );
  assert.equal(
    maskSmartStoreSecret(testPlainSecret),
    `••••••••${testPlainSecret.slice(-4)}`,
    '긴 시크릿 끝 4자리 마스킹 실패'
  );
  assert.equal(maskSmartStoreSecret('1234'), '••••••••', '짧은 시크릿 전체 마스킹 실패');

  // 2) Bcrypt 전자서명 검증
  const testClientId = 'test_naver_client_id_01';
  const ts = 1733290000000;
  const signB64 = buildNaverClientSecretSign(testClientId, testPlainSecret, ts);
  const decodedHash = Buffer.from(signB64, 'base64').toString('utf-8');
  assert.ok(
    decodedHash.startsWith('$2a$') || decodedHash.startsWith('$2b$'),
    `유효한 Bcrypt 해시가 아닙니다: ${decodedHash}`
  );
  assert.equal(
    bcrypt.compareSync(`${testClientId}_${ts}`, decodedHash),
    true,
    '전자서명 Bcrypt 해시 일치 검증 실패'
  );

  // 3) 원상품 페이로드 빌더 검증 (WEAR / SHOES / BAG / FASHION_ITEMS, OLD / NEW, 10원 반올림, 배송/주소록/묶음그룹)
  const baseProd: ProductItem = {
    id: 777,
    userId: 1,
    username: 'tester',
    productCode: 'A101',
    includeCodeInTitle: true,
    seqNum: 77,
    analysisStatus: 'done',
    status: 'onsale',
    gender: '남성',
    targetGroup: '남성',
    color: '네이비',
    material: '면 100%',
    brand: 'POLO',
    styleCode: 'PL-001',
    authenticity: '정품',
    category: '아우터 > 자켓',
    productName: '폴로 *코튼? "빈티지" <자켓>',
    size: '105',
    realSize: '60,71',
    condition: '사용감 적음',
    defect: '',
    originalPrice: 120000,
    salePrice: 49004,
    shortDescription: '깔끔한 자켓',
    marketDescription: '빈티지 폴로 자켓입니다.',
    snsCaption: '',
    hashtags: '#폴로 #빈티지자켓 #아메카지',
    style: '',
    season: 'fw',
    nameEN: '',
    nameTH: '',
    descEN: '',
    descTH: '',
    images: [
      { id: 'img1', url: 'https://img.gujefit.com/sample/1.jpg', role: 'original', label: '원본1' },
    ],
    thumbnailUrl: 'https://img.gujefit.com/sample/1.jpg',
    gujeroStatus: '',
    naverProductNo: '',
    cafe24ProductNo: '',
    bunjangExportedAt: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const wearPayload = buildSmartStoreOriginProductPayload({
    product: baseProd,
    credentials: {
      shippingFee: 3500,
      returnDeliveryFee: 4000,
      exchangeDeliveryFee: 8000,
      releaseAddressNo: 1000123,
      returnAddressNo: 1000456,
      deliveryFeeBundleGroupId: 55501,
      afterServiceTel: '010-1234-5678',
      naverShoppingRegistration: true,
    },
    naverImageUrls: ['https://shop-phinf.pstatic.net/sample/1.jpg'],
  });
  assert.equal(wearPayload.originProduct.saleType, 'OLD', '빈티지 상품 saleType은 OLD여야 합니다.');
  assert.equal(wearPayload.originProduct.salePrice, 49000, '판매가 10원 단위 반올림 실패(49004→49000)');
  assert.ok(!/[\\*?"<>]/.test(wearPayload.originProduct.name), '금지 특수문자 정제 실패');
  assert.ok(wearPayload.originProduct.name.includes('(No-A101)'), '상품명 관리품번 부착 누락');
  assert.equal(
    wearPayload.originProduct.detailAttribute.productInfoProvidedNotice
      .productInfoProvidedNoticeType,
    'WEAR',
    '의류 카테고리 고시 유형은 WEAR여야 합니다.'
  );
  assert.equal(
    wearPayload.originProduct.detailAttribute.productInfoProvidedNotice.wear.packDateText,
    '상세설명 참조',
    'WEAR 고시 공식 필드 packDateText 누락'
  );
  assert.ok(
    wearPayload.originProduct.detailAttribute.productInfoProvidedNotice.wear.afterServiceDirector,
    'WEAR 고시 공식 필드 afterServiceDirector 누락'
  );
  assert.equal(
    'afterServiceManager' in wearPayload.originProduct.detailAttribute.productInfoProvidedNotice.wear,
    false,
    'WEAR 고시에 비표준 중복 별칭 afterServiceManager가 포함되면 안 됩니다.'
  );
  assert.equal(
    'yearMonth' in wearPayload.originProduct.detailAttribute.productInfoProvidedNotice.wear,
    false,
    'WEAR 고시에 비표준 중복 별칭 yearMonth가 포함되면 안 됩니다.'
  );
  assert.equal(
    wearPayload.originProduct.deliveryInfo.deliveryCompany,
    'CJGLS',
    '기본 택배사(deliveryCompany) 미지정 시 CJGLS 폴백 실패'
  );
  assert.equal(
    wearPayload.originProduct.deliveryInfo.claimDeliveryInfo.shippingAddressId,
    1000123,
    '출고지 주소록 매핑 실패'
  );
  assert.equal(
    wearPayload.originProduct.deliveryInfo.claimDeliveryInfo.returnAddressId,
    1000456,
    '반품지 주소록 매핑 실패'
  );
  assert.equal(
    wearPayload.originProduct.deliveryInfo.deliveryBundleGroupUsable,
    true,
    '묶음배송그룹 활성화 플래그 실패'
  );
  assert.equal(
    wearPayload.originProduct.deliveryInfo.deliveryBundleGroupId,
    55501,
    '묶음배송그룹 ID 매핑 실패'
  );
  assert.ok(
    String(wearPayload.originProduct.detailContent).includes('https://shop-phinf.pstatic.net/sample/1.jpg'),
    '상세 HTML에 네이버 CDN 이미지가 반영되지 않았습니다.'
  );

  // 신발 + 새상품 + 49005 → 49010 + 무료배송(0원) + 사용자 지정 택배사(HANJIN)
  const shoesPayload = buildSmartStoreOriginProductPayload({
    product: {
      ...baseProd,
      category: '신발 > 스니커즈/운동화',
      condition: '새상품',
      salePrice: 49005,
    },
    credentials: { shippingFee: 0, deliveryCompany: 'hanjin' },
  });
  assert.equal(shoesPayload.originProduct.saleType, 'NEW', '새상품 saleType은 NEW여야 합니다.');
  assert.equal(shoesPayload.originProduct.salePrice, 49010, '판매가 10원 단위 반올림 실패(49005→49010)');
  assert.equal(
    shoesPayload.originProduct.deliveryInfo.deliveryCompany,
    'HANJIN',
    '사용자 지정 택배사(deliveryCompany) 대문자 반영 실패'
  );
  assert.equal(shoesPayload.originProduct.deliveryInfo.deliveryFee.deliveryFeeType, 'FREE');
  assert.equal(
    shoesPayload.originProduct.deliveryInfo.deliveryFee.baseFee,
    undefined,
    '무료배송(FREE) 시 baseFee가 전송되면 안 됩니다.'
  );
  assert.equal(
    shoesPayload.originProduct.deliveryInfo.deliveryFee.deliveryFeePayType,
    undefined,
    '무료배송(FREE) 시 deliveryFeePayType이 전송되면 안 됩니다.'
  );
  assert.equal(
    shoesPayload.originProduct.detailAttribute.productInfoProvidedNotice
      .productInfoProvidedNoticeType,
    'SHOES'
  );
  assert.equal(
    'afterServiceManager' in shoesPayload.originProduct.detailAttribute.productInfoProvidedNotice.shoes,
    false
  );

  // 가방 → BAG
  const bagPayload = buildSmartStoreOriginProductPayload({
    product: { ...baseProd, category: '가방 > 크로스백', color: '', material: '' },
  });
  assert.equal(
    bagPayload.originProduct.detailAttribute.productInfoProvidedNotice
      .productInfoProvidedNoticeType,
    'BAG'
  );
  assert.equal(
    bagPayload.originProduct.detailAttribute.productInfoProvidedNotice.bag.material,
    '상세설명 참조',
    '누락 고시 필드는 상세설명 참조로 채워져야 합니다.'
  );

  // 모자 → FASHION_ITEMS
  const hatPayload = buildSmartStoreOriginProductPayload({
    product: { ...baseProd, category: '모자 > 캡' },
  });
  assert.equal(
    hatPayload.originProduct.detailAttribute.productInfoProvidedNotice
      .productInfoProvidedNoticeType,
    'FASHION_ITEMS'
  );

  // 금지 태그(sellerTags) 2중 방어 검증: 1차 브랜드 토큰 사전 필터 + 2차 오류 응답 금지 단어 파싱
  const brandTagPayload = buildSmartStoreOriginProductPayload({
    product: {
      ...baseProd,
      brand: '칼하트',
      hashtags: '#칼하트 #칼하트반팔 #포켓티 #빈티지',
    },
  });
  assert.deepEqual(
    brandTagPayload.originProduct.detailAttribute.seoInfo?.sellerTags,
    [{ text: '포켓티' }, { text: '빈티지' }],
    '브랜드명 포함 sellerTags 1차 사전 필터 실패'
  );
  assert.equal(
    brandTagPayload.originProduct.detailAttribute.naverShoppingSearchInfo.brandName,
    '칼하트',
    'brandName은 필터링으로 변형되면 안 됩니다.'
  );
  assert.deepEqual(
    extractRestrictedSellerTagWords(
      'originProduct.detailAttribute.seoInfo.sellerTags: 태그 항목에 등록불가인 단어(칼하트, 나이키)가 포함되어 있습니다.'
    ),
    ['칼하트', '나이키'],
    '네이버 금지 태그 오류 단어 파싱(extractRestrictedSellerTagWords) 실패'
  );

  // 4) PUT/GET /api/platforms/connections 시크릿 보안 비노출 검증
  const putRes = await fetch(`${baseUrl}/api/platforms/connections/naver_smartstore`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      isEnabled: true,
      credentials: {
        clientId: testClientId,
        clientSecret: testPlainSecret,
        shippingFee: 3000,
        deliveryCompany: 'hanjin',
        releaseAddressNo: 1000123,
        returnAddressNo: 1000456,
        deliveryFeeBundleGroupId: 55501,
      },
    }),
  });
  const putRawText = await putRes.text();
  assert.equal(putRes.status, 200, `스마트스토어 연동 저장 실패: ${putRawText}`);
  assert.ok(!putRawText.includes(testPlainSecret), 'PUT 응답에 평문 clientSecret이 노출되었습니다!');
  assert.ok(!putRawText.includes('clientSecretEnc'), 'PUT 응답에 clientSecretEnc가 노출되었습니다!');

  const getConnsRes = await fetch(`${baseUrl}/api/platforms/connections`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const getConnsRawText = await getConnsRes.text();
  assert.equal(getConnsRes.status, 200, `연동 목록 조회 실패: ${getConnsRawText}`);
  assert.ok(!getConnsRawText.includes(testPlainSecret), 'GET 응답에 평문 clientSecret이 노출되었습니다!');
  assert.ok(!getConnsRawText.includes('clientSecretEnc'), 'GET 응답에 clientSecretEnc가 노출되었습니다!');

  const getConnsJson: any = JSON.parse(getConnsRawText);
  const naverConn = getConnsJson.connections.find((c: any) => c.platform === 'naver_smartstore');
  assert.ok(naverConn, 'naver_smartstore 연동 설정이 응답에 없습니다.');
  assert.equal(naverConn.status, 'connected');
  assert.equal(naverConn.credentials.clientId, testClientId);
  assert.equal(naverConn.credentials.hasClientSecret, true);
  assert.equal(naverConn.credentials.clientSecretMasked, `••••••••${testPlainSecret.slice(-4)}`);
  assert.equal(naverConn.credentials.clientSecretEnc, undefined);
  assert.equal(naverConn.credentials.clientSecret, undefined);
  assert.equal(
    naverConn.credentials.deliveryCompany,
    'HANJIN',
    'deliveryCompany 저장·대문자 정제 실패'
  );
  assert.equal(getConnsJson.adapterStatus.naver_smartstore.ready, true);

  // 빈 clientSecret으로 배송비만 재저장해도 기존 시크릿이 유지되어야 합니다.
  const putPreserveRes = await fetch(`${baseUrl}/api/platforms/connections/naver_smartstore`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      isEnabled: true,
      credentials: {
        clientId: testClientId,
        clientSecret: '',
        shippingFee: 0,
      },
    }),
  });
  const putPreserveJson: any = await putPreserveRes.json();
  assert.equal(putPreserveRes.status, 200);
  assert.equal(putPreserveJson.connection.credentials.hasClientSecret, true, '기존 시크릿 보존 실패');
  assert.equal(
    putPreserveJson.connection.credentials.clientSecretMasked,
    `••••••••${testPlainSecret.slice(-4)}`
  );
  assert.equal(putPreserveJson.connection.credentials.shippingFee, 0, '무료배송 0원 저장 실패');
  assert.equal(
    putPreserveJson.connection.credentials.deliveryCompany,
    'HANJIN',
    'deliveryCompany 미전달 시 기존 설정 보존 실패'
  );

  // WebP 이미지는 Jimp 크래시 없이 안전하게 스킵(null)되어야 합니다.
  const fakeWebpBuf = Buffer.from('524946461a0000005745425056503820', 'hex'); // RIFF....WEBP
  const webpResult = await normalizeImageForNaver(fakeWebpBuf, 'image/webp');
  assert.equal(webpResult, null, 'WebP 이미지는 Jimp 디코딩 전 null로 안전 스킵되어야 합니다.');
  const webpByMagicResult = await normalizeImageForNaver(fakeWebpBuf, 'application/octet-stream');
  assert.equal(webpByMagicResult, null, 'WebP 매직바이트 감지에 실패했습니다.');

  // 5) GET /api/platforms/outbound-ip 응답 확인
  const ipRes = await fetch(`${baseUrl}/api/platforms/outbound-ip`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const ipJson: any = await ipRes.json();
  assert.equal(ipRes.status, 200, `outbound-ip 조회 실패: ${JSON.stringify(ipJson)}`);
  assert.equal(ipJson.success, true);
  assert.ok(Array.isArray(ipJson.ips), 'outbound-ip 응답의 ips가 배열이 아닙니다.');
  assert.equal(typeof ipJson.staticConfigured, 'boolean');

  // 6) POST /api/platforms/smartstore/upload 에 빈 productIds: [] 전달 시 전체 업로드 방지(400 차단) 검증
  const emptyUploadRes = await fetch(`${baseUrl}/api/platforms/smartstore/upload`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ productIds: [] }),
  });
  const emptyUploadJson: any = await emptyUploadRes.json();
  assert.equal(
    emptyUploadRes.status,
    400,
    `productIds: [] 업로드가 400으로 차단되지 않았습니다: ${JSON.stringify(emptyUploadJson)}`
  );
  assert.equal(emptyUploadJson.success, false);
  assert.deepEqual(emptyUploadJson.uploaded, []);
}

/**
 * 네이버 스마트스토어 양방향 주문·배송 자동 연동 100% 결정론적 회귀 검증 (외부 네트워크 호출 없음)
 * 1) buildSlidingTimeWindows 72시간 → <= 24시간 분할 + formatKstIsoWithMillis(+09:00) 포맷
 * 2) parseNaverProductOrderDetail(중첩·평탄 구조 + 소수점 금액 방어) + classifyNaverProductOrderStatus
 * 3) dbStore.upsertExternalShippingOrder 멱등성(중복 0건 · 수동 운송장 보존 · 취소 시 canceled 갱신)
 * 4) matchLocalProductForSmartStoreOrder(1순위 naverProductNo/d_ · 2순위 productCode/codeHistory/seqNum · 3순위 null) & 5대 택배사 왕복 매핑
 * 5) POST /api/shipping/export-courier 에서 canceled 주문 제외 + 설정 autoSyncOrders/lastOrderSyncedAt 보존 확인
 */
async function verifySmartStoreOrderSyncIntegrity(
  baseUrl: string,
  token: string,
  userId: number
): Promise<void> {
  // 1) 72시간 슬라이딩 윈도우 분할 + KST ISO 밀리초 포맷 검증
  const startUtc = new Date('2026-05-01T00:00:00.123Z');
  const endUtc = new Date(startUtc.getTime() + 72 * 60 * 60 * 1000);
  assert.equal(
    formatKstIsoWithMillis(startUtc),
    '2026-05-01T09:00:00.123+09:00',
    'KST ISO 밀리초 포맷 오류'
  );
  const windows = buildSlidingTimeWindows(startUtc, endUtc);
  assert.ok(windows.length >= 4, `72시간 구간은 최소 4개 윈도우로 분할되어야 합니다: ${windows.length}`);
  assert.equal(windows[0].from.getTime(), startUtc.getTime());
  assert.equal(windows[windows.length - 1].to.getTime(), endUtc.getTime());
  for (let i = 0; i < windows.length; i++) {
    const spanMs = windows[i].to.getTime() - windows[i].from.getTime();
    assert.ok(
      spanMs > 0 && spanMs <= 24 * 60 * 60 * 1000,
      `윈도우 #${i} 기간이 24시간 제한을 초과했습니다: ${spanMs}ms`
    );
    if (i > 0) {
      assert.equal(
        windows[i].from.getTime(),
        windows[i - 1].to.getTime(),
        '슬라이딩 윈도우 경계가 연속되지 않습니다.'
      );
    }
  }

  // 2) 주문 상세 방어 파싱(중첩·평탄 구조 + 소수점 금액 방어) 및 주문 상태 분류 검증
  const nestedParsed = parseNaverProductOrderDetail({
    order: {
      orderId: '2026050111223344',
      paymentDate: '2026-05-01T10:30:00.000+09:00',
      ordererName: '김주문',
      ordererId: 'naver_kim',
    },
    productOrder: {
      productOrderId: '2026050199887766',
      productOrderStatus: 'PAYED',
      claimStatus: '',
      originalProductId: '10987654321',
      productId: '10987654999',
      sellerProductCode: 'SS-001',
      productName: '칼하트 디트로이트 자켓',
      productOption: 'XL / 블랙',
      quantity: 1,
      totalPaymentAmount: '68000.00', // 소수점 문자열이 100배 폭등하지 않아야 함
      shippingMemo: '문 앞 보관 부탁드립니다',
      shippingAddress: {
        name: '박수취',
        tel1: '010-2222-3333',
        zipCode: '04782',
        baseAddress: '서울 성동구 연무장길 5',
        detailedAddress: '3층',
      },
    },
    delivery: {
      deliveryCompany: 'HYUNDAI',
      trackingNumber: '',
    },
  });
  assert.equal(nestedParsed.productOrderId, '2026050199887766');
  assert.equal(nestedParsed.orderId, '2026050111223344');
  assert.equal(nestedParsed.originalProductId, '10987654321');
  assert.equal(nestedParsed.sellerProductCode, 'SS-001');
  assert.equal(nestedParsed.totalPaymentAmount, 68000, '소수점 주문금액 파싱 폭등 방지 실패');
  assert.equal(nestedParsed.buyerName, '박수취');
  assert.equal(nestedParsed.buyerNickname, 'naver_kim');
  assert.equal(nestedParsed.buyerZonecode, '04782');
  assert.equal(nestedParsed.buyerAddress, '서울 성동구 연무장길 5');
  assert.equal(nestedParsed.buyerAddressDetail, '3층');
  assert.equal(nestedParsed.buyerMemo, '문 앞 보관 부탁드립니다');
  assert.equal(nestedParsed.courierProvider, 'LOTTE');

  const flatParsed = parseNaverProductOrderDetail({
    productOrderId: '2026050199887700',
    orderId: '2026050111223300',
    productOrderStatus: 'DELIVERING',
    productName: '평탄 구조 테스트 자켓',
    totalPaymentAmount: 42000,
    buyerName: '이평탄',
    buyerPhone: '010-5555-6666',
    buyerZonecode: '06100',
    buyerAddress: '서울 강남구 테헤란로 1',
    deliveryCompany: 'KGB',
    trackingNumber: '90011223344',
  });
  assert.equal(flatParsed.productOrderId, '2026050199887700');
  assert.equal(flatParsed.courierProvider, 'LOGEN');
  assert.equal(flatParsed.trackingNumber, '90011223344');

  const stPayed = classifyNaverProductOrderStatus('PAYED');
  assert.deepEqual(stPayed, {
    shippingStatus: 'pending',
    isCanceled: false,
    isPaidSale: true,
    skipUnpaid: false,
  });
  const stUnpaid = classifyNaverProductOrderStatus('PAYMENT_WAITING');
  assert.deepEqual(stUnpaid, {
    shippingStatus: 'pending',
    isCanceled: false,
    isPaidSale: false,
    skipUnpaid: true,
  });
  const stCanceled = classifyNaverProductOrderStatus('CANCELED');
  assert.deepEqual(stCanceled, {
    shippingStatus: 'canceled',
    isCanceled: true,
    isPaidSale: false,
    skipUnpaid: false,
  });
  const stClaimCancel = classifyNaverProductOrderStatus('PAYED', 'CANCEL_REQUEST');
  assert.deepEqual(stClaimCancel, {
    shippingStatus: 'canceled',
    isCanceled: true,
    isPaidSale: false,
    skipUnpaid: false,
  });
  // 반품 수거 진행 중(COLLECTING / COLLECT_DONE)도 취소/반품 상태로 일관 유지되어야 합니다.
  assert.equal(classifyNaverProductOrderStatus('DELIVERED', 'COLLECTING').shippingStatus, 'canceled');
  assert.equal(classifyNaverProductOrderStatus('DELIVERED', 'COLLECT_DONE').isCanceled, true);
  const stDelivering = classifyNaverProductOrderStatus('DELIVERING');
  assert.deepEqual(stDelivering, {
    shippingStatus: 'shipped',
    isCanceled: false,
    isPaidSale: true,
    skipUnpaid: false,
  });

  // 3) 5대 택배사 ↔ 네이버 커머스API 택배사 코드 왕복 매핑 검증
  const expectedCourierPairs: Array<[CourierProvider, string]> = [
    ['CJ', 'CJGLS'],
    ['HANJIN', 'HANJIN'],
    ['LOTTE', 'HYUNDAI'],
    ['EPOST', 'EPOST'],
    ['LOGEN', 'KGB'],
  ];
  for (const [provider, naverCode] of expectedCourierPairs) {
    assert.equal(
      mapCourierProviderToNaverCode(provider),
      naverCode,
      `${provider} → 네이버 코드 매핑 실패`
    );
    assert.equal(
      mapNaverCodeToCourierProvider(naverCode),
      provider,
      `${naverCode} → 구제핏 택배사 역매핑 실패`
    );
  }
  assert.equal(mapNaverCodeToCourierProvider('UNKNOWN_CODE'), 'CJ', '미일치 코드 CJ 폴백 실패');

  // 4) 로컬 상품 3단계 우선 매칭 검증 (1순위 naverProductNo/d_ · 2순위 productCode/codeHistory/seqNum · 3순위 null)
  const makeMockProd = (overrides: Partial<ProductItem>): ProductItem => ({
    id: 1,
    userId,
    username: 'tester',
    productCode: 'CODE-1',
    seqNum: 1,
    analysisStatus: 'done',
    status: 'onsale',
    gender: '남성',
    targetGroup: '남성',
    color: '',
    material: '',
    brand: '',
    styleCode: '',
    authenticity: '정가품모름',
    category: '',
    productName: '테스트 상품',
    size: '',
    realSize: '',
    condition: '사용감 적음',
    defect: '',
    originalPrice: 0,
    salePrice: 30000,
    shortDescription: '',
    marketDescription: '',
    snsCaption: '',
    hashtags: '',
    style: '',
    season: '',
    nameEN: '',
    nameTH: '',
    descEN: '',
    descTH: '',
    images: [],
    thumbnailUrl: '',
    gujeroStatus: '',
    naverProductNo: '',
    cafe24ProductNo: '',
    bunjangExportedAt: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  });

  const prodByNaverNo = makeMockProd({ id: 101, productCode: 'P-101', naverProductNo: '10000101' });
  const prodByDeletedNaverNo = makeMockProd({
    id: 102,
    productCode: 'P-102',
    naverProductNo: 'd_10000102',
  });
  const prodSoldSameCode = makeMockProd({
    id: 103,
    productCode: 'DUP-CODE',
    status: 'sold',
  });
  const prodOnsaleSameCode = makeMockProd({
    id: 104,
    productCode: 'DUP-CODE',
    status: 'onsale',
  });
  const prodByHistory = makeMockProd({
    id: 105,
    productCode: 'NEW-105',
    codeHistory: ['OLD-105'],
  });
  const prodBySeq = makeMockProd({ id: 106, productCode: '', seqNum: 777 });

  const catalog = [
    prodByNaverNo,
    prodByDeletedNaverNo,
    prodSoldSameCode,
    prodOnsaleSameCode,
    prodByHistory,
    prodBySeq,
  ];

  assert.equal(
    matchLocalProductForSmartStoreOrder(catalog, {
      originalProductId: '10000101',
      productId: '',
      sellerProductCode: 'DUP-CODE',
    })?.id,
    101,
    '1순위 naverProductNo 매칭이 productCode보다 우선되어야 합니다.'
  );
  assert.equal(
    matchLocalProductForSmartStoreOrder(catalog, {
      originalProductId: '10000102',
      productId: '',
      sellerProductCode: '',
    })?.id,
    102,
    '1순위 naverProductNo(d_ 접두어 제거 비교) 매칭 실패'
  );
  assert.equal(
    matchLocalProductForSmartStoreOrder(catalog, {
      originalProductId: '99999999',
      productId: '',
      sellerProductCode: 'DUP-CODE',
    })?.id,
    104,
    '2순위 productCode 매칭 시 onsale 상품이 sold보다 우선되어야 합니다.'
  );
  assert.equal(
    matchLocalProductForSmartStoreOrder(catalog, {
      originalProductId: '',
      productId: '',
      sellerProductCode: 'OLD-105',
    })?.id,
    105,
    '2순위 codeHistory 매칭 실패'
  );
  assert.equal(
    matchLocalProductForSmartStoreOrder(catalog, {
      originalProductId: '',
      productId: '',
      sellerProductCode: '777',
    })?.id,
    106,
    '2순위 seqNum 매칭 실패'
  );
  assert.equal(
    matchLocalProductForSmartStoreOrder(catalog, {
      originalProductId: '88888888',
      productId: '88888889',
      sellerProductCode: 'EXTERNAL-ONLY',
    }),
    null,
    '3순위 미매칭 시 null 반환 실패'
  );

  // 5) dbStore.upsertExternalShippingOrder 멱등성 + 수동 운송장 보존 + 취소 시 canceled 갱신 검증
  const ordersBefore = await dbStore.listShippingOrders(userId);
  const extPoid = `SS_VERIFY_POID_${Date.now()}`;
  const firstUpsert = await dbStore.upsertExternalShippingOrder(userId, {
    productId: 0,
    productCode: 'SS-EXT-01',
    productName: '스마트스토어 멱등 검증 자켓',
    thumbnailUrl: '',
    salePlatform: '스마트스토어',
    soldPrice: 55000,
    buyerName: '최검증',
    buyerNickname: 'choi_ss',
    buyerPhone: '010-7777-8888',
    buyerZonecode: '04782',
    buyerAddress: '서울 성동구 성수이로 99',
    buyerAddressDetail: '501호',
    buyerMemo: '배송 전 연락',
    shippingStatus: 'pending',
    externalOrderId: 'ORD-VERIFY-01',
    externalProductOrderId: extPoid,
    externalOrderStatus: 'PAYED',
  });
  assert.equal(firstUpsert.isNew, true, '최초 외부 주문 업서트는 isNew=true여야 합니다.');

  // 수동으로 운송장 입력 후, 네이버 재수집(운송장 빈 값) 시 수동 운송장·택배사·shipped 상태가 보존되는지 확인
  const manuallyUpdated = await dbStore.updateShippingOrder(userId, firstUpsert.order.id, {
    courierProvider: 'LOGEN',
    trackingNumber: '98765432100',
  });
  assert.equal(manuallyUpdated?.shippingStatus, 'shipped');
  assert.equal(manuallyUpdated?.trackingNumber, '98765432100');

  const secondUpsert = await dbStore.upsertExternalShippingOrder(userId, {
    productId: 0,
    productCode: 'SS-EXT-01',
    productName: '스마트스토어 멱등 검증 자켓',
    thumbnailUrl: '',
    salePlatform: '스마트스토어',
    soldPrice: 55000,
    buyerName: '최검증',
    buyerNickname: 'choi_ss',
    buyerPhone: '010-7777-8888',
    buyerZonecode: '04782',
    buyerAddress: '서울 성동구 성수이로 99',
    buyerAddressDetail: '501호',
    buyerMemo: '배송 전 연락',
    shippingStatus: 'pending',
    trackingNumber: '',
    externalOrderId: 'ORD-VERIFY-01',
    externalProductOrderId: extPoid,
    externalOrderStatus: 'PAYED',
  });
  assert.equal(secondUpsert.isNew, false, '동일 externalProductOrderId 재수집은 isNew=false여야 합니다.');
  assert.equal(secondUpsert.order.id, firstUpsert.order.id, '동일 주문 ID로 병합되어야 합니다.');
  assert.equal(
    secondUpsert.order.trackingNumber,
    '98765432100',
    '수동 입력 운송장이 빈 재수집 값으로 지워졌습니다.'
  );
  assert.equal(secondUpsert.order.courierProvider, 'LOGEN', '수동 입력 택배사가 보존되지 않았습니다.');
  assert.equal(secondUpsert.order.shippingStatus, 'shipped', '수동 발송완료 상태가 보존되지 않았습니다.');

  const ordersAfterDup = await dbStore.listShippingOrders(userId);
  assert.equal(
    ordersAfterDup.length,
    ordersBefore.length + 1,
    '동일 externalProductOrderId 2회 호출 시 중복 주문이 생성되었습니다.'
  );

  // 취소 상태로 내려오면 canceled로 강등되는지 검증
  const cancelUpsert = await dbStore.upsertExternalShippingOrder(userId, {
    productId: 0,
    productCode: 'SS-EXT-01',
    productName: '스마트스토어 멱등 검증 자켓',
    thumbnailUrl: '',
    salePlatform: '스마트스토어',
    soldPrice: 55000,
    buyerName: '최검증',
    buyerNickname: 'choi_ss',
    buyerPhone: '010-7777-8888',
    buyerZonecode: '04782',
    buyerAddress: '서울 성동구 성수이로 99',
    buyerAddressDetail: '501호',
    buyerMemo: '배송 전 연락',
    shippingStatus: 'canceled',
    externalOrderId: 'ORD-VERIFY-01',
    externalProductOrderId: extPoid,
    externalOrderStatus: 'CANCELED',
  });
  assert.equal(cancelUpsert.isNew, false);
  assert.equal(cancelUpsert.order.shippingStatus, 'canceled', '취소 주문 상태 갱신 실패');

  // 5-2) PUT /api/shipping/orders/:id 취소 주문 운송장/상태 변경 400 차단 + 시스템 필드 화이트리스트 보호 검증
  const blockedCanceledPutRes = await fetch(`${baseUrl}/api/shipping/orders/${cancelUpsert.order.id}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      trackingNumber: '111122223333',
      shippingStatus: 'shipped',
      externalProductOrderId: 'TAMPERED_POID',
    }),
  });
  assert.equal(
    blockedCanceledPutRes.status,
    400,
    '취소된 주문에 운송장 입력·상태 변경 요청이 400으로 차단되지 않았습니다.'
  );
  await blockedCanceledPutRes.text();

  // 취소 주문이라도 메모 수정은 허용하되, 함께 보낸 시스템 필드(externalProductOrderId)는 화이트리스트로 무시되어야 함
  const memoOnlyPutRes = await fetch(`${baseUrl}/api/shipping/orders/${cancelUpsert.order.id}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      buyerMemo: '구매자 변심 취소 메모',
      externalProductOrderId: 'TAMPERED_POID',
      externalOrderStatus: 'PAYED',
    }),
  });
  const memoOnlyPutJson: any = await memoOnlyPutRes.json();
  assert.equal(memoOnlyPutRes.status, 200);
  assert.equal(memoOnlyPutJson.order.buyerMemo, '구매자 변심 취소 메모');
  assert.equal(
    memoOnlyPutJson.order.externalProductOrderId,
    extPoid,
    '시스템 필드(externalProductOrderId)가 클라이언트 PUT으로 덮어쓰였습니다.'
  );
  assert.equal(
    memoOnlyPutJson.order.externalOrderStatus,
    'CANCELED',
    '시스템 필드(externalOrderStatus)가 클라이언트 PUT으로 덮어쓰였습니다.'
  );

  // 6) POST /api/shipping/export-courier 에서 canceled 주문 제외 검증
  const canceledOnlyExportRes = await fetch(`${baseUrl}/api/shipping/export-courier`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      courierProvider: 'CJ',
      orderIds: [cancelUpsert.order.id],
    }),
  });
  assert.equal(
    canceledOnlyExportRes.status,
    400,
    '취소 주문만 선택해 택배 엑셀을 요청하면 400으로 차단되어야 합니다.'
  );
  await canceledOnlyExportRes.text();

  // 전체 주문(정상 주문 + 취소 주문 혼재) 출력 시 취소 주문 수취인('최검증')이 엑셀에 절대 포함되지 않아야 함
  const mixedExportRes = await fetch(`${baseUrl}/api/shipping/export-courier`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ courierProvider: 'CJ', groupSameBuyer: false }),
  });
  assert.equal(mixedExportRes.status, 200, '정상+취소 혼재 주문 택배 엑셀 생성 실패');
  const mixedWb = XLSX.read(Buffer.from(await mixedExportRes.arrayBuffer()), { type: 'buffer' });
  const mixedRows: any[][] = XLSX.utils.sheet_to_json(mixedWb.Sheets[mixedWb.SheetNames[0]], {
    header: 1,
  });
  const mixedFlat = JSON.stringify(mixedRows);
  assert.ok(!mixedFlat.includes('최검증'), '취소된 주문이 택배 엑셀에 포함되었습니다!');
  assert.ok(mixedFlat.includes('홍길동'), '정상 주문이 택배 엑셀에 누락되었습니다.');

  // 7) 스마트스토어 자동 동기화 설정(autoSyncOrders, autoCleanupOtherMarketsOnSold) 및 lastOrderSyncedAt 보존 검증
  const connsNow = await dbStore.getPlatformConnections(userId);
  const naverNow = connsNow.find((c) => c.platform === 'naver_smartstore')!;
  const watermarkIso = '2026-05-01T09:15:00.000Z';
  await dbStore.savePlatformConnection(userId, {
    ...naverNow,
    credentials: {
      ...naverNow.credentials,
      lastOrderSyncedAt: watermarkIso,
    },
  });

  const togglePutRes = await fetch(`${baseUrl}/api/platforms/connections/naver_smartstore`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      isEnabled: true,
      credentials: {
        autoSyncOrders: false,
        autoCleanupOtherMarketsOnSold: false,
      },
    }),
  });
  const togglePutText = await togglePutRes.text();
  assert.equal(togglePutRes.status, 200, `자동 동기화 설정 저장 실패: ${togglePutText}`);
  assert.ok(!togglePutText.includes('clientSecretEnc'), '응답에 clientSecretEnc가 노출되었습니다!');
  const togglePutJson: any = JSON.parse(togglePutText);
  assert.equal(togglePutJson.connection.credentials.autoSyncOrders, false);
  assert.equal(togglePutJson.connection.credentials.autoCleanupOtherMarketsOnSold, false);
  assert.equal(
    togglePutJson.connection.credentials.lastOrderSyncedAt,
    watermarkIso,
    '일반 설정 저장 시 기존 lastOrderSyncedAt이 유실되었습니다.'
  );
  assert.equal(togglePutJson.connection.credentials.hasClientSecret, true);
}

/**
 * AI 모델핏 생성 즉시 자동수집(Opt-Out) + 슈퍼관리자 사후 제외/일괄 관리 + VTON 구도 매칭 회귀 검증
 * 1) autoCollectGeneratedModelFit: neck_down / mirror_selfie 모두 approved + isPublic=true + sourceType='auto_generated' 수집 및 조회 노출
 * 2) 동일 imageUrl 재수집 시 중복 생성 차단 (collected === false, skippedReason === 'already_exists')
 * 3) 슈퍼관리자 PUT /api/admin/fitting-presets/:id rejected 처리 시 고객 프리셋/아카이브 즉시 미노출 + 후속 POST /api/fitting/apply 호출에도 rejected 보존
 * 4) POST /api/admin/fitting-presets/bulk (exclude / approve / delete) 및 잘못된 action / 빈 ids HTTP 400 차단
 * 5) selectBestBaseModelForGarment 자동 매칭 시 neck_down 우선 선택, 명시적 baseModelId 지정 시 mirror_selfie 반환
 */
async function verifyFittingAutoCollectionAndAdminExclusion(
  baseUrl: string,
  userToken: string,
  userId: number,
  productId: number
): Promise<void> {
  // 0) 슈퍼관리자 토큰 발급 (기본 시딩된 admin 로그인 우선, 기존 DB 존재 시 issueAuthToken 안전 폴백)
  const adminUsername = (process.env.ADMIN_USERNAME || 'admin').trim();
  const adminPassword = process.env.ADMIN_PASSWORD || 'admin1234!';
  let adminToken = '';
  const adminLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loginId: adminUsername, password: adminPassword }),
  });
  if (adminLoginRes.ok) {
    const adminLoginJson: any = await adminLoginRes.json();
    adminToken = String(adminLoginJson.token || '');
  } else {
    await adminLoginRes.text().catch(() => {});
    const allUsers = await dbStore.listAllUsers();
    const existingAdmin = allUsers.find((u) => u.role === 'admin');
    if (existingAdmin) {
      adminToken = issueAuthToken({
        userId: existingAdmin.id,
        username: existingAdmin.username,
        role: 'admin',
        purpose: 'web',
      });
    }
  }
  assert.ok(adminToken, '슈퍼관리자 테스트 JWT 토큰을 발급받지 못했습니다.');

  const stamp = Date.now();
  const neckDownUrl = `https://img.gujefit.com/verify/auto_neck_down_${stamp}.png`;
  const mirrorSelfieUrl = `https://img.gujefit.com/verify/auto_mirror_selfie_${stamp}.png`;
  const applyFallbackUrl = `https://img.gujefit.com/verify/apply_fallback_mirror_${stamp}.png`;
  const vtonIgnoreUrl = `https://img.gujefit.com/verify/vton_ignore_${stamp}.jpg`;

  const neckDownMeta: FittingPresetMetadata = {
    gender: '남성',
    heightCm: 178,
    bodyType: 'level_2',
    backgroundTheme: 'seongsu_concrete',
    bgLabel: '성수동 시멘트',
    framing: 'neck_down',
    stylingMood: 'street_wide',
    poseStyle: 'calm_lookbook',
    zipperState: 'closed',
    ethnicity: 'korean',
    ageGroup: '20s30s',
    volumeTier: 'mid_outer',
    category: '아우터 > 자켓',
    fitSummary: '정면 스냅샷 테스트 핏',
  };

  const mirrorSelfieMeta: FittingPresetMetadata = {
    gender: '남성',
    heightCm: 178,
    bodyType: 'level_2',
    backgroundTheme: 'home_mirror',
    bgLabel: '개인 옷방',
    framing: 'mirror_selfie',
    stylingMood: 'street_wide',
    poseStyle: 'auto',
    zipperState: 'open',
    ethnicity: 'korean',
    ageGroup: '20s30s',
    volumeTier: 'mid_outer',
    category: '아우터 > 자켓',
    fitSummary: '거울 셀카 테스트 핏',
  };

  // 1) 빈 URL 방어 + neck_down & mirror_selfie 즉시 자동 수집 검증
  const emptyCollect = await autoCollectGeneratedModelFit({
    userId,
    imageUrl: '   ',
    meta: neckDownMeta,
    sourceType: 'auto_generated',
  });
  assert.equal(emptyCollect.collected, false);
  assert.equal(emptyCollect.skippedReason, 'empty_url');

  const neckCollect = await autoCollectGeneratedModelFit({
    userId,
    imageUrl: neckDownUrl,
    meta: neckDownMeta,
    sourceType: 'auto_generated',
  });
  assert.equal(neckCollect.collected, true, 'neck_down 즉시 자동수집 실패');
  assert.ok(neckCollect.item, 'neck_down 수집 결과 레코드 누락');
  assert.equal(neckCollect.item.presetStatus, 'approved');
  assert.equal(neckCollect.item.isPublic, true);
  assert.equal(neckCollect.item.sourceType, 'auto_generated');
  assert.equal(neckCollect.item.optionsMeta?.framing, 'neck_down');

  const mirrorCollect = await autoCollectGeneratedModelFit({
    userId,
    imageUrl: mirrorSelfieUrl,
    meta: mirrorSelfieMeta,
    sourceType: 'auto_generated',
  });
  assert.equal(mirrorCollect.collected, true, 'mirror_selfie 즉시 자동수집 실패');
  assert.ok(mirrorCollect.item, 'mirror_selfie 수집 결과 레코드 누락');
  assert.equal(mirrorCollect.item.presetStatus, 'approved');
  assert.equal(mirrorCollect.item.isPublic, true);
  assert.equal(mirrorCollect.item.sourceType, 'auto_generated');
  assert.equal(mirrorCollect.item.optionsMeta?.framing, 'mirror_selfie');

  const neckId = neckCollect.item.id;
  const mirrorId = mirrorCollect.item.id;

  // 고객 프리셋 목록 및 관리자 approved 목록 즉시 노출 검증
  const presetsRes1 = await fetch(`${baseUrl}/api/fitting/presets`, {
    headers: { Authorization: `Bearer ${userToken}` },
  });
  const presetsJson1: any = await presetsRes1.json();
  assert.equal(presetsRes1.status, 200);
  assert.ok(
    presetsJson1.items.some((it: any) => it.id === neckId),
    'neck_down 수집 모델이 GET /api/fitting/presets에 즉시 노출되지 않았습니다.'
  );
  assert.ok(
    presetsJson1.items.some((it: any) => it.id === mirrorId),
    'mirror_selfie 수집 모델이 GET /api/fitting/presets에 즉시 노출되지 않았습니다.'
  );

  const adminApprovedRes = await fetch(`${baseUrl}/api/admin/fitting-presets?status=approved`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const adminApprovedJson: any = await adminApprovedRes.json();
  assert.equal(adminApprovedRes.status, 200);
  assert.ok(
    adminApprovedJson.items.some((it: any) => it.id === neckId),
    'neck_down 수집 모델이 GET /api/admin/fitting-presets?status=approved에 노출되지 않았습니다.'
  );
  assert.ok(
    adminApprovedJson.items.some((it: any) => it.id === mirrorId),
    'mirror_selfie 수집 모델이 GET /api/admin/fitting-presets?status=approved에 노출되지 않았습니다.'
  );

  // 2) 동일 imageUrl 재수집 시 중복 생성 차단 검증
  const dupCollect = await autoCollectGeneratedModelFit({
    userId,
    imageUrl: neckDownUrl,
    meta: neckDownMeta,
    sourceType: 'auto_generated',
  });
  assert.equal(dupCollect.collected, false, '동일 imageUrl 재수집이 차단되지 않았습니다.');
  assert.equal(dupCollect.skippedReason, 'already_exists');
  assert.equal(dupCollect.item?.id, neckId);

  // 관리자 수동 공용 저장(POST /api/fitting/archives, isPublic=true) 시 중복 생성 대신 기존 레코드 갱신 반환 검증
  const manualDupRes = await fetch(`${baseUrl}/api/fitting/archives`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      imageUrl: neckDownUrl,
      label: '수동 라벨 보정 테스트',
      bgLabel: '성수동 시멘트',
      volumeTier: 'mid_outer',
      isPublic: true,
    }),
  });
  const manualDupJson: any = await manualDupRes.json();
  assert.equal(manualDupRes.status, 200, `수동 공용 저장 중복 갱신 실패: ${JSON.stringify(manualDupJson)}`);
  assert.equal(manualDupJson.item.id, neckId, '중복 URL 수동 공용 저장이 새 카드를 생성했습니다.');
  assert.equal(manualDupJson.item.label, '수동 라벨 보정 테스트');

  // 3) 슈퍼관리자 사후 제외(rejected) -> 프리셋/아카이브 즉시 미노출 + 후속 POST /api/fitting/apply 무덮어쓰기 보존 검증
  const rejectRes = await fetch(`${baseUrl}/api/admin/fitting-presets/${mirrorId}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ presetStatus: 'rejected' }),
  });
  const rejectJson: any = await rejectRes.json();
  assert.equal(rejectRes.status, 200, `관리자 제외 처리 실패: ${JSON.stringify(rejectJson)}`);
  assert.equal(rejectJson.item.presetStatus, 'rejected');
  assert.equal(rejectJson.item.isPublic, false);

  const presetsAfterReject: any = await (
    await fetch(`${baseUrl}/api/fitting/presets`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
  ).json();
  assert.ok(
    !presetsAfterReject.items.some((it: any) => it.id === mirrorId),
    '관리자가 제외한 모델이 GET /api/fitting/presets에서 제거되지 않았습니다.'
  );

  const archivesAfterReject: any = await (
    await fetch(`${baseUrl}/api/fitting/archives`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
  ).json();
  assert.ok(
    !archivesAfterReject.items.some((it: any) => it.id === mirrorId),
    '관리자가 제외한 모델이 GET /api/fitting/archives에서 제거되지 않았습니다.'
  );

  // 고객이 관리자가 제외한 imageUrl로 POST /api/fitting/apply 호출 -> 관리자 제외(rejected, isPublic=false)가 절대 덮어쓰기되면 안 됨
  const applyExcludedRes = await fetch(`${baseUrl}/api/fitting/apply`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userToken}`,
    },
    body: JSON.stringify({
      productId,
      imageUrl: mirrorSelfieUrl,
      track: 'premium_gemini',
      appliedOptions: mirrorSelfieMeta,
    }),
  });
  const applyExcludedJson: any = await applyExcludedRes.json();
  assert.equal(
    applyExcludedRes.status,
    200,
    `제외된 URL의 대표 적용 API 응답 실패: ${JSON.stringify(applyExcludedJson)}`
  );

  const preservedAfterApply = await dbStore.findModelArchiveByImageUrl(mirrorSelfieUrl);
  assert.ok(preservedAfterApply, '제외된 레코드가 사라졌습니다.');
  assert.equal(preservedAfterApply.id, mirrorId);
  assert.equal(
    preservedAfterApply.presetStatus,
    'rejected',
    '고객 /apply 호출이 슈퍼관리자 제외(rejected) 결정을 덮어썼습니다!'
  );
  assert.equal(
    preservedAfterApply.isPublic,
    false,
    '고객 /apply 호출이 슈퍼관리자 비공개(isPublic=false) 결정을 덮어썼습니다!'
  );

  // 과거 미수집 mirror_selfie 컷은 /apply 시 폴백 자동수집(auto_applied), standard_vton은 수집 제외 검증
  const applyFallbackRes = await fetch(`${baseUrl}/api/fitting/apply`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userToken}`,
    },
    body: JSON.stringify({
      productId,
      imageUrl: applyFallbackUrl,
      track: 'premium_gemini',
      appliedOptions: mirrorSelfieMeta,
    }),
  });
  assert.equal(applyFallbackRes.status, 200);
  await applyFallbackRes.text();
  const fallbackSaved = await dbStore.findModelArchiveByImageUrl(applyFallbackUrl);
  assert.ok(fallbackSaved, '미수집 mirror_selfie /apply 폴백 자동수집 실패');
  assert.equal(fallbackSaved.presetStatus, 'approved');
  assert.equal(fallbackSaved.isPublic, true);
  assert.equal(fallbackSaved.sourceType, 'auto_applied');

  const applyVtonRes = await fetch(`${baseUrl}/api/fitting/apply`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userToken}`,
    },
    body: JSON.stringify({
      productId,
      imageUrl: vtonIgnoreUrl,
      track: 'standard_vton',
      appliedOptions: neckDownMeta,
    }),
  });
  assert.equal(applyVtonRes.status, 200);
  await applyVtonRes.text();
  const vtonSaved = await dbStore.findModelArchiveByImageUrl(vtonIgnoreUrl);
  assert.equal(vtonSaved, null, 'standard_vton 결과물이 자동 수집되어서는 안 됩니다.');

  // 4) POST /api/admin/fitting-presets/bulk (유효성 400 차단 + exclude / approve / delete) 검증
  const bulkEmptyRes = await fetch(`${baseUrl}/api/admin/fitting-presets/bulk`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ action: 'exclude', ids: [] }),
  });
  assert.equal(bulkEmptyRes.status, 400, '빈 ids bulk 요청이 HTTP 400으로 차단되지 않았습니다.');
  await bulkEmptyRes.text();

  const bulkBadActionRes = await fetch(`${baseUrl}/api/admin/fitting-presets/bulk`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ action: 'invalid_action', ids: [neckId] }),
  });
  assert.equal(
    bulkBadActionRes.status,
    400,
    '잘못된 action bulk 요청이 HTTP 400으로 차단되지 않았습니다.'
  );
  await bulkBadActionRes.text();

  const bulkTooManyRes = await fetch(`${baseUrl}/api/admin/fitting-presets/bulk`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      action: 'exclude',
      ids: Array.from({ length: 201 }, (_, idx) => idx + 1),
    }),
  });
  assert.equal(
    bulkTooManyRes.status,
    400,
    '200건 초과 ids bulk 요청이 HTTP 400으로 차단되지 않았습니다.'
  );
  await bulkTooManyRes.text();

  const bulkIds = [neckId, mirrorId, fallbackSaved.id];

  // 일괄 exclude
  const bulkExcludeRes = await fetch(`${baseUrl}/api/admin/fitting-presets/bulk`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ action: 'exclude', ids: bulkIds }),
  });
  const bulkExcludeJson: any = await bulkExcludeRes.json();
  assert.equal(bulkExcludeRes.status, 200);
  assert.equal(bulkExcludeJson.success, true);
  assert.equal(bulkExcludeJson.action, 'exclude');
  assert.equal(bulkExcludeJson.affectedCount, 3);
  const presetsAfterBulkExclude: any = await (
    await fetch(`${baseUrl}/api/fitting/presets`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
  ).json();
  for (const id of bulkIds) {
    assert.ok(
      !presetsAfterBulkExclude.items.some((it: any) => it.id === id),
      `bulk exclude 후 ID=${id}가 프리셋 목록에 남아 있습니다.`
    );
  }

  // 일괄 approve
  const bulkApproveRes = await fetch(`${baseUrl}/api/admin/fitting-presets/bulk`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ action: 'approve', ids: bulkIds }),
  });
  const bulkApproveJson: any = await bulkApproveRes.json();
  assert.equal(bulkApproveRes.status, 200);
  assert.equal(bulkApproveJson.success, true);
  assert.equal(bulkApproveJson.action, 'approve');
  assert.equal(bulkApproveJson.affectedCount, 3);
  const presetsAfterBulkApprove: any = await (
    await fetch(`${baseUrl}/api/fitting/presets`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
  ).json();
  for (const id of bulkIds) {
    assert.ok(
      presetsAfterBulkApprove.items.some((it: any) => it.id === id),
      `bulk approve 후 ID=${id}가 프리셋 목록에 복구되지 않았습니다.`
    );
  }

  // 5) selectBestBaseModelForGarment: 자동 매칭 시 neck_down 우선, 명시적 baseModelId 시 mirror_selfie 반환 검증
  const mirrorModel = (await dbStore.findModelArchiveByImageUrl(mirrorSelfieUrl))!;
  const neckModel = (await dbStore.findModelArchiveByImageUrl(neckDownUrl))!;
  // mirrorModel을 배열 앞쪽(더 최신/상위 순위)에 두고 희망 배경까지 일치시켜도 정면 스냅샷(neck_down)이 우선 선택되어야 함
  const autoSelected = selectBestBaseModelForGarment([mirrorModel, neckModel], {
    desiredGender: '남성',
    garmentVolumeTier: 'mid_outer',
    preferredBodyType: 'level_2',
    preferredBgLabel: mirrorModel.bgLabel,
  });
  assert.equal(
    autoSelected?.id,
    neckModel.id,
    'VTON 자동 매칭에서 mirror_selfie보다 neck_down 정면 모델이 우선 선택되어야 합니다.'
  );

  const explicitSelected = selectBestBaseModelForGarment([mirrorModel, neckModel], {
    baseModelId: mirrorModel.id,
    desiredGender: '남성',
    garmentVolumeTier: 'mid_outer',
  });
  assert.equal(
    explicitSelected?.id,
    mirrorModel.id,
    '명시적 baseModelId 지정 시에는 mirror_selfie 모델도 그대로 선택되어야 합니다.'
  );

  // 일괄 delete (테스트 데이터 정리 포함)
  const bulkDeleteRes = await fetch(`${baseUrl}/api/admin/fitting-presets/bulk`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ action: 'delete', ids: bulkIds }),
  });
  const bulkDeleteJson: any = await bulkDeleteRes.json();
  assert.equal(bulkDeleteRes.status, 200);
  assert.equal(bulkDeleteJson.success, true);
  assert.equal(bulkDeleteJson.action, 'delete');
  assert.equal(bulkDeleteJson.affectedCount, 3);
  assert.equal(await dbStore.findModelArchiveByImageUrl(neckDownUrl), null);
  assert.equal(await dbStore.findModelArchiveByImageUrl(mirrorSelfieUrl), null);
  assert.equal(await dbStore.findModelArchiveByImageUrl(applyFallbackUrl), null);
}

/**
 * 매출·마켓 통계 SSOT 엔진(shared/salesStats.ts) 및 2시트 엑셀 리포트 API 회귀 검증
 * 1) KST 날짜 경계(UTC 15:30 -> KST 익일 00:30), 기간 프리셋/역전 스왑
 * 2) 마켓 별칭 정규화('번장' -> '번개장터', '네이버 스마트스토어' -> '스마트스토어')
 * 3) 취소 주문 순매출 제외 · byMarket 드릴다운 유지 · 직전 동기간 증감률
 * 4) POST /api/shipping/export-sales-report 2시트(.xlsx) 및 순매출 합계 정합성
 */
async function verifySalesAnalyticsIntegrity(baseUrl: string, token: string): Promise<void> {
  // 1) KST 날짜 경계 및 포맷 단위 검증 (OS 타임존 독립)
  assert.equal(
    toKstDateKey('2026-06-10T15:30:00.000Z'),
    '2026-06-11',
    'UTC 15:30은 KST 다음날(00:30)로 분류되어야 합니다.'
  );
  assert.equal(toKstDateKey('2026-06-10T14:59:59.000Z'), '2026-06-10');
  assert.equal(toKstDateTimeString('2026-06-10T15:30:00.000Z'), '2026-06-11 00:30');
  assert.equal(toKstDateKey('invalid-date'), '');

  // 기간 프리셋 검증
  const fixedNow = new Date('2026-06-11T03:00:00.000Z'); // KST 2026-06-11 12:00
  assert.deepEqual(resolveSalesPeriodRange('7d', undefined, fixedNow), {
    startDate: '2026-06-05',
    endDate: '2026-06-11',
  });
  assert.deepEqual(resolveSalesPeriodRange('last_month', undefined, new Date('2026-03-10T03:00:00.000Z')), {
    startDate: '2026-02-01',
    endDate: '2026-02-28',
  });
  assert.deepEqual(
    resolveSalesPeriodRange('custom', { startDate: '2026-06-20', endDate: '2026-06-10' }),
    { startDate: '2026-06-10', endDate: '2026-06-20' },
    'custom 기간 역전 시 자동 스왑되어야 합니다.'
  );

  // 2) 마켓 별칭 정규화 검증
  const bunjangMeta = normalizeSalesMarket('번장');
  assert.equal(bunjangMeta.key, 'bunjang');
  assert.equal(bunjangMeta.label, '번개장터');

  const naverMeta = normalizeSalesMarket('네이버 스마트스토어');
  assert.equal(naverMeta.key, 'smartstore');
  assert.equal(naverMeta.label, '스마트스토어');

  const otherMeta = normalizeSalesMarket('매장 직거래');
  assert.equal(otherMeta.key, 'other');
  assert.equal(otherMeta.label, '오프라인·기타');
  assert.equal(otherMeta.logoKey, undefined);

  // 3) 합성 주문 데이터 기반 computeSalesAnalytics(취소 제외 · 드릴다운 byMarket 유지 · 동기간 비교 · 일/월 추이) 검증
  const makeSyntheticOrder = (
    id: number,
    overrides: Partial<ShippingOrderItem>
  ): ShippingOrderItem => ({
    id,
    userId: 1,
    productId: id,
    productCode: `S-${id}`,
    productName: `검증 상품 ${id}`,
    thumbnailUrl: '',
    salePlatform: '번장',
    soldPrice: 50000,
    buyerName: `구매자${id}`,
    buyerNickname: '',
    buyerPhone: '010-0000-0000',
    buyerZonecode: '04782',
    buyerAddress: '서울 성동구',
    buyerAddressDetail: '101호',
    buyerMemo: '',
    courierProvider: 'CJ',
    trackingNumber: '',
    shippingStatus: 'pending',
    soldAt: '2026-06-08T05:00:00.000Z',
    shippedAt: '',
    ...overrides,
  });

  const syntheticOrders: ShippingOrderItem[] = [
    // 직전 동기간 (2026-06-01 ~ 2026-06-05): 100,000원, 2건
    makeSyntheticOrder(1, {
      salePlatform: '번장',
      soldPrice: 60000,
      shippingStatus: 'shipped',
      soldAt: '2026-06-02T03:00:00.000Z',
    }),
    makeSyntheticOrder(2, {
      salePlatform: '네이버 스마트스토어',
      soldPrice: 40000,
      shippingStatus: 'shipped',
      soldAt: '2026-06-04T03:00:00.000Z',
    }),
    // 현재 기간 (2026-06-06 ~ 2026-06-10): 정상 150,000원(2건) + 취소 50,000원(1건)
    makeSyntheticOrder(3, {
      salePlatform: '번장',
      soldPrice: '90000.00' as unknown as number, // 소수점 문자열 100배 폭등 방어 검증
      shippingStatus: 'shipped',
      soldAt: '2026-06-07T02:00:00.000Z',
    }),
    makeSyntheticOrder(4, {
      salePlatform: '네이버 스마트스토어',
      soldPrice: 60000,
      shippingStatus: 'pending',
      soldAt: '2026-06-09T06:00:00.000Z',
    }),
    makeSyntheticOrder(5, {
      salePlatform: '번장',
      soldPrice: 50000,
      shippingStatus: 'canceled',
      soldAt: '2026-06-09T07:00:00.000Z',
    }),
    // KST 경계 시각: 2026-06-10T15:30:00.000Z -> KST 2026-06-11 (6/6~6/10 범위 밖!)
    makeSyntheticOrder(6, {
      salePlatform: '구제로',
      soldPrice: 70000,
      shippingStatus: 'pending',
      soldAt: '2026-06-10T15:30:00.000Z',
    }),
  ];

  const analyticsAll = computeSalesAnalytics({
    orders: syntheticOrders,
    startDate: '2026-06-06',
    endDate: '2026-06-10',
  });
  assert.equal(analyticsAll.granularity, 'day');
  assert.equal(analyticsAll.trend.length, 5, '5일 기간은 모든 날짜가 0원 보간되어야 합니다.');
  assert.equal(analyticsAll.summary.netRevenue, 150000, '취소 주문 및 KST 익일 주문이 순매출에서 제외되어야 합니다.');
  assert.equal(analyticsAll.summary.orderCount, 2);
  assert.equal(analyticsAll.summary.canceledCount, 1);
  assert.equal(analyticsAll.summary.canceledRevenue, 50000);
  assert.equal(analyticsAll.summary.topMarket?.marketKey, 'bunjang');
  assert.equal(analyticsAll.comparison?.prevStartDate, '2026-06-01');
  assert.equal(analyticsAll.comparison?.prevEndDate, '2026-06-05');
  assert.equal(analyticsAll.comparison?.prevNetRevenue, 100000);
  assert.equal(analyticsAll.comparison?.prevOrderCount, 2);
  assert.equal(analyticsAll.comparison?.revenueChangePct, 50);
  assert.equal(analyticsAll.comparison?.countChangePct, 0);

  // 특정 마켓 드릴다운 시에도 byMarket 전체 마켓 비교 행은 유지되어야 함
  const analyticsDrill = computeSalesAnalytics({
    orders: syntheticOrders,
    startDate: '2026-06-06',
    endDate: '2026-06-10',
    marketKey: 'bunjang',
  });
  assert.equal(analyticsDrill.byMarket.length, 2, '마켓 드릴다운 시 byMarket 전체 비교 행이 유지되어야 합니다.');
  assert.equal(analyticsDrill.summary.netRevenue, 90000);
  assert.equal(analyticsDrill.summary.orderCount, 1);
  assert.equal(analyticsDrill.summary.canceledCount, 1);
  assert.equal(analyticsDrill.comparison?.prevNetRevenue, 60000);
  assert.equal(analyticsDrill.comparison?.revenueChangePct, 50);

  // 4) POST /api/shipping/export-sales-report 2시트(.xlsx) 및 순매출 합계 정합성 검증
  const [ordersJson, productsJson] = await Promise.all([
    fetch(`${baseUrl}/api/shipping/orders`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json() as Promise<any>),
    fetch(`${baseUrl}/api/products`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json() as Promise<any>),
  ]);

  const expectedReport = computeSalesAnalytics({
    orders: ordersJson.orders || [],
    products: productsJson.items || [],
  });

  const reportRes = await fetch(`${baseUrl}/api/shipping/export-sales-report`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
  assert.equal(reportRes.status, 200, '매출 리포트 엑셀 다운로드 실패');

  const reportWb = XLSX.read(Buffer.from(await reportRes.arrayBuffer()), { type: 'buffer' });
  assert.deepEqual(
    reportWb.SheetNames,
    ['마켓별 매출 요약', '주문별 판매 내역'],
    '매출 리포트 2시트 구성이 규격과 다릅니다.'
  );

  const summaryRows: any[][] = XLSX.utils.sheet_to_json(reportWb.Sheets['마켓별 매출 요약'], {
    header: 1,
  });
  const totalRow = summaryRows[summaryRows.length - 1];
  assert.equal(totalRow[0], '합계');
  assert.equal(totalRow[1], expectedReport.summary.orderCount);
  assert.equal(totalRow[2], expectedReport.summary.netRevenue);
  assert.equal(totalRow[5], expectedReport.summary.canceledCount);
  assert.equal(totalRow[6], expectedReport.summary.canceledRevenue);

  const orderRows: any[][] = XLSX.utils.sheet_to_json(reportWb.Sheets['주문별 판매 내역'], {
    header: 1,
  });
  assert.equal(orderRows.length, 1 + expectedReport.filteredOrders.length);
  const sheet2RevenueSum = orderRows
    .slice(1)
    .reduce((sum, r) => sum + parseSafeKrwInteger(r[7]), 0);
  assert.equal(
    sheet2RevenueSum,
    expectedReport.summary.netRevenue,
    '주문별 판매 내역 시트의 판매금액 합계와 마켓별 요약 순매출 합계가 일치해야 합니다.'
  );
}

/**
 * 5대 택배사 공식 실무 엑셀 양식 + 사장님 자체 택배 양식 자동 매칭 API 회귀 검증
 */
async function verifyCourierFormatsAndCustomTemplate(
  baseUrl: string,
  token: string,
  orderId: number
): Promise<void> {
  const exportCourier = async (provider: CourierProvider) => {
    const res = await fetch(`${baseUrl}/api/shipping/export-courier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ courierProvider: provider, orderIds: [orderId], groupSameBuyer: true }),
    });
    assert.equal(res.status, 200, `${provider} 택배 엑셀 응답 실패`);
    const disposition = res.headers.get('content-disposition') || '';
    const wb = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
    const rows: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
    return { disposition, rows };
  };

  // 1) 우체국(EPOST): 고정 8열 + 기본/상세주소 분리 + 우편번호 5자리 0패딩 + 영문 파일명
  const epost = await exportCourier('EPOST');
  assert.ok(
    epost.disposition.includes('epost_shipping_'),
    `우체국 영문 파일명 누락: ${epost.disposition}`
  );
  assert.deepEqual(epost.rows[0], [
    '받는분',
    '우편번호',
    '기본주소',
    '상세주소',
    '휴대전화',
    '일반전화',
    '품명',
    '배송메시지',
  ]);
  assert.equal(epost.rows[1][0], '홍길동');
  assert.equal(epost.rows[1][1], '04782', '우체국 우편번호 5자리 0패딩 실패');
  assert.equal(epost.rows[1][2], '서울 성동구 성수이로 10', '우체국 기본주소 분리 실패');
  assert.equal(epost.rows[1][3], '201호', '우체국 상세주소 분리 실패');
  assert.equal(epost.rows[1][4], '010-1234-5678');

  // 2) CJ대한통운: 표준 11열 + 박스타입/운임구분 + 우편번호 0패딩
  const cj = await exportCourier('CJ');
  assert.equal(cj.rows[0].length, 11);
  assert.equal(cj.rows[0][7], '박스타입');
  assert.equal(cj.rows[0][9], '운임구분');
  assert.equal(cj.rows[1][3], '04782');
  assert.equal(cj.rows[1][7], '극소');
  assert.equal(cj.rows[1][9], '신용');

  // 3) 롯데택배: 표준 11열 + 주문번호/박스크기/운임구분 + 우편번호 0패딩
  const lotte = await exportCourier('LOTTE');
  assert.equal(lotte.rows[0].length, 11);
  assert.equal(lotte.rows[0][0], '주문번호');
  assert.equal(lotte.rows[0][8], '박스크기');
  assert.equal(lotte.rows[1][4], '04782');
  assert.equal(lotte.rows[1][8], 'A');
  assert.equal(lotte.rows[1][9], '신용');

  // 4) 로젠택배: 표준 10열 + 운임구분 '030' 문자열 보존 + 우편번호 0패딩
  const logen = await exportCourier('LOGEN');
  assert.equal(logen.rows[0].length, 10);
  assert.equal(logen.rows[0][7], '운임구분');
  assert.equal(logen.rows[1][1], '04782');
  assert.equal(logen.rows[1][7], '030', '로젠 운임구분 030 문자열 보존 실패');

  // 5) 한진택배: 무헤더 1행 하위호환 + H열 품목명 보강 검증
  const hanjin = await exportCourier('HANJIN');
  assert.equal(hanjin.rows.length, 1);
  assert.equal(hanjin.rows[0][0], '홍길동');
  assert.equal(hanjin.rows[0][4], '04782');
  assert.ok(
    String(hanjin.rows[0][7] || '').includes('폴로 랄프로렌'),
    `한진택배 H열 품목명 보강 누락: ${JSON.stringify(hanjin.rows[0])}`
  );

  // 6) POST /api/shipping/export-courier-custom 원본 양식 헤더 자동 매칭 검증
  const customTemplateWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    customTemplateWb,
    XLSX.utils.aoa_to_sheet([
      ['사장님 전용 택배 일괄접수 양식 (1행 안내문 보존 확인)'],
      [
        '보내는분성명',
        '받는분*',
        '휴대폰번호',
        '우편번호',
        '기본주소',
        '상세주소',
        '품목명',
        '박스타입',
        '운임구분',
        '배송요청사항',
      ],
    ]),
    '택배양식'
  );
  const customTemplateBuf = XLSX.write(customTemplateWb, {
    type: 'buffer',
    bookType: 'xlsx',
  }) as Buffer;

  const customForm = new FormData();
  customForm.append('orderIds', JSON.stringify([orderId]));
  customForm.append('groupSameBuyer', 'true');
  customForm.append('boxType', '소');
  customForm.append('fareType', '착불');
  customForm.append('senderName', '성수빈티지');
  customForm.append(
    'templateFile',
    new Blob([new Uint8Array(customTemplateBuf)], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    'my_courier_form.xlsx'
  );

  const customRes = await fetch(`${baseUrl}/api/shipping/export-courier-custom`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: customForm,
  });
  assert.equal(customRes.status, 200, '맞춤 택배 양식 자동 매핑 API 실패');
  const customDisp = customRes.headers.get('content-disposition') || '';
  assert.ok(customDisp.includes('custom_courier_'), `맞춤 택배 파일명 오류: ${customDisp}`);

  const filledWb = XLSX.read(Buffer.from(await customRes.arrayBuffer()), { type: 'buffer' });
  const filledRows: any[][] = XLSX.utils.sheet_to_json(filledWb.Sheets[filledWb.SheetNames[0]], {
    header: 1,
  });
  assert.equal(filledRows.length, 3, '안내행(1행) + 헤더행(2행) + 데이터행(3행) 구조가 보존되어야 합니다.');
  assert.equal(filledRows[0][0], '사장님 전용 택배 일괄접수 양식 (1행 안내문 보존 확인)');
  assert.equal(filledRows[2][0], '성수빈티지');
  assert.equal(filledRows[2][1], '홍길동');
  assert.equal(filledRows[2][2], '010-1234-5678');
  assert.equal(filledRows[2][3], '04782', '맞춤 택배 양식 우편번호 5자리 0패딩 실패');
  assert.equal(filledRows[2][4], '서울 성동구 성수이로 10');
  assert.equal(filledRows[2][5], '201호');
  assert.ok(String(filledRows[2][6] || '').includes('폴로 랄프로렌'));
  assert.equal(filledRows[2][7], '소');
  assert.equal(filledRows[2][8], '착불');
}

/**
 * 주문 판매취소/환불 플로우 통합 검증
 * - 신규 상품 등록 -> 판매완료(주문 생성) -> 취소/환불 API -> 주문 이력 보존 + 상품 판매중 복귀
 * - 택배 엑셀 400 제외 + 매출 통계 순매출 0원 & canceledCount 집계 + 중복 취소 400 차단
 */
async function verifyOrderCancelRefundFlow(
  baseUrl: string,
  token: string,
  sampleBase64: string
): Promise<void> {
  // 1) 신규 상품 등록
  const createRes = await fetch(`${baseUrl}/api/products`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      skipAi: true,
      productName: '스투시 빈티지 맨투맨 환불검증용',
      brand: 'STUSSY',
      category: '상의 > 맨투맨',
      salePrice: 67000,
      base64Photos: [{ base64: sampleBase64, mimeType: 'image/jpeg', role: 'original' }],
    }),
  });
  const createJson: any = await createRes.json();
  assert.equal(createRes.status, 201, `환불 검증용 상품 생성 실패: ${JSON.stringify(createJson)}`);
  const testProductId: number = createJson.product.id;

  // 2) 판매완료 처리 (주문 자동 생성)
  const soldRes = await fetch(`${baseUrl}/api/products/${testProductId}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ status: 'sold', salePlatform: '당근마켓' }),
  });
  assert.equal(soldRes.status, 200);
  await soldRes.text();

  const ordersBeforeJson: any = await (
    await fetch(`${baseUrl}/api/shipping/orders`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  ).json();
  const targetOrder = (ordersBeforeJson.orders as ShippingOrderItem[]).find(
    (o) => o.productId === testProductId
  );
  assert.ok(targetOrder, '판매완료 전환 후 배송 주문이 생성되지 않았습니다.');
  assert.equal(targetOrder.shippingStatus, 'pending');

  // 3) 주문 취소·환불 API 호출
  const cancelRes = await fetch(`${baseUrl}/api/shipping/orders/${targetOrder.id}/cancel-refund`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  const cancelJson: any = await cancelRes.json();
  assert.equal(cancelRes.status, 200, `주문 취소·환불 실패: ${JSON.stringify(cancelJson)}`);
  assert.equal(cancelJson.success, true);
  assert.equal(cancelJson.order.shippingStatus, 'canceled', '주문 상태가 canceled로 전환되지 않았습니다.');
  assert.equal(
    cancelJson.restoredProduct?.status,
    'onsale',
    '연결 상품이 로컬 판매중(onsale) 상태로 복귀되지 않았습니다.'
  );

  // 4) 주문 이력 보존 및 상품 상태 DB 반영 재확인
  const ordersAfterJson: any = await (
    await fetch(`${baseUrl}/api/shipping/orders`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  ).json();
  const persistedCanceled = (ordersAfterJson.orders as ShippingOrderItem[]).find(
    (o) => o.id === targetOrder.id
  );
  assert.ok(persistedCanceled, '취소·환불된 주문 이력이 삭제되었습니다! (이력 보존 필수)');
  assert.equal(persistedCanceled.shippingStatus, 'canceled');

  const productsAfterJson: any = await (
    await fetch(`${baseUrl}/api/products`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  ).json();
  const persistedProduct = (productsAfterJson.items as ProductItem[]).find(
    (p) => p.id === testProductId
  );
  assert.equal(persistedProduct?.status, 'onsale', 'DB 상품 상태가 onsale로 유지되어야 합니다.');

  // 5) 취소 주문 택배 엑셀 400 제외 검증
  const courierBlockedRes = await fetch(`${baseUrl}/api/shipping/export-courier`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ courierProvider: 'CJ', orderIds: [targetOrder.id] }),
  });
  assert.equal(courierBlockedRes.status, 400, '취소·환불된 주문은 택배 엑셀에서 400 차단되어야 합니다.');
  await courierBlockedRes.text();

  // 6) 매출 통계에서 순매출 0원 & 취소 집계 검증
  const daangnStats = computeSalesAnalytics({
    orders: ordersAfterJson.orders,
    products: productsAfterJson.items,
    marketKey: 'daangn',
  });
  assert.equal(daangnStats.summary.netRevenue, 0, '취소된 주문은 순매출에 포함되면 안 됩니다.');
  assert.equal(daangnStats.summary.orderCount, 0);
  assert.ok(daangnStats.summary.canceledCount >= 1, '취소 건수가 집계되어야 합니다.');
  assert.ok(daangnStats.summary.canceledRevenue >= 67000, '취소 금액이 집계되어야 합니다.');

  // 7) 중복 취소·환불 요청 HTTP 400 차단 검증
  const dupCancelRes = await fetch(`${baseUrl}/api/shipping/orders/${targetOrder.id}/cancel-refund`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(dupCancelRes.status, 400, '이미 취소된 주문의 중복 취소 요청이 400 차단되지 않았습니다.');
  await dupCancelRes.text();
}

/**
 * 무손실 단일 ZIP 다운로드 API(`GET /api/products/:id/images-zip`) 및
 * 사용자 선택 `condition` 우선 보존 회귀 검증
 */
async function verifyConditionAndLosslessZipIntegrity(
  baseUrl: string,
  token: string,
  productId: number
): Promise<void> {
  // PKZIP 2.0 STORE 버퍼 파서: Local Header / Central Directory / EOCD / CRC-32 정합성을 전수 확인합니다.
  const parseUncompressedZip = (zipBuf: Buffer): Array<{ name: string; data: Buffer }> => {
    assert.ok(zipBuf.length >= 22, `ZIP 버퍼 크기가 너무 작습니다: ${zipBuf.length}`);
    assert.equal(
      zipBuf.readUInt32LE(0),
      0x04034b50,
      'ZIP 첫 4바이트 시그니처(PK\\x03\\x04)가 일치하지 않습니다.'
    );

    const minEocdPos = Math.max(0, zipBuf.length - 22 - 0xffff);
    let eocdPos = -1;
    for (let pos = zipBuf.length - 22; pos >= minEocdPos; pos--) {
      if (zipBuf.readUInt32LE(pos) === 0x06054b50) {
        eocdPos = pos;
        break;
      }
    }
    assert.ok(eocdPos >= 0, 'ZIP EOCD(0x06054b50) 레코드를 찾을 수 없습니다.');

    const diskEntries = zipBuf.readUInt16LE(eocdPos + 8);
    const totalEntries = zipBuf.readUInt16LE(eocdPos + 10);
    const centralDirSize = zipBuf.readUInt32LE(eocdPos + 12);
    const centralDirOffset = zipBuf.readUInt32LE(eocdPos + 16);
    assert.equal(diskEntries, totalEntries, 'EOCD 디스크/전체 엔트리 개수가 불일치합니다.');
    assert.equal(
      centralDirOffset + centralDirSize,
      eocdPos,
      'Central Directory 끝 오프셋이 EOCD 시작 위치와 일치하지 않습니다.'
    );

    const entries: Array<{ name: string; data: Buffer; crc: number; offset: number }> = [];
    let offset = 0;
    for (let i = 0; i < totalEntries; i++) {
      assert.equal(
        zipBuf.readUInt32LE(offset),
        0x04034b50,
        `Local File Header #${i} 시그니처 불일치`
      );
      assert.equal(zipBuf.readUInt16LE(offset + 4), 20, 'version needed는 20(PKZIP 2.0)이어야 합니다.');
      assert.equal(
        zipBuf.readUInt16LE(offset + 6) & 0x0800,
        0x0800,
        'UTF-8 파일명 플래그(0x0800)가 누락되었습니다.'
      );
      assert.equal(
        zipBuf.readUInt16LE(offset + 8),
        0,
        '압축 방식은 무손실 STORE(0)여야 합니다.'
      );
      const entryCrc = zipBuf.readUInt32LE(offset + 14);
      const compSize = zipBuf.readUInt32LE(offset + 18);
      const uncompSize = zipBuf.readUInt32LE(offset + 22);
      assert.equal(compSize, uncompSize, 'STORE 방식에서 압축/원본 크기가 일치해야 합니다.');
      const nameLen = zipBuf.readUInt16LE(offset + 26);
      const extraLen = zipBuf.readUInt16LE(offset + 28);
      const name = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
      const dataStart = offset + 30 + nameLen + extraLen;
      const data = zipBuf.subarray(dataStart, dataStart + uncompSize);
      assert.equal(crc32(data), entryCrc, `엔트리(${name}) CRC-32 체크섬 불일치`);
      entries.push({ name, data, crc: entryCrc, offset });
      offset = dataStart + uncompSize;
    }
    assert.equal(offset, centralDirOffset, 'Local 데이터 종료 오프셋이 Central Directory 시작과 불일치합니다.');

    let cdPos = centralDirOffset;
    for (let i = 0; i < totalEntries; i++) {
      assert.equal(
        zipBuf.readUInt32LE(cdPos),
        0x02014b50,
        `Central Directory Header #${i} 시그니처 불일치`
      );
      assert.equal(zipBuf.readUInt16LE(cdPos + 4), 20, 'version made by는 20이어야 합니다.');
      assert.equal(zipBuf.readUInt16LE(cdPos + 6), 20, 'CD version needed는 20이어야 합니다.');
      assert.equal(zipBuf.readUInt32LE(cdPos + 16), entries[i].crc, `CD #${i} CRC-32 불일치`);
      assert.equal(zipBuf.readUInt32LE(cdPos + 42), entries[i].offset, `CD #${i} local offset 불일치`);
      const cdNameLen = zipBuf.readUInt16LE(cdPos + 28);
      const cdExtraLen = zipBuf.readUInt16LE(cdPos + 30);
      const cdCommentLen = zipBuf.readUInt16LE(cdPos + 32);
      const cdName = zipBuf.subarray(cdPos + 46, cdPos + 46 + cdNameLen).toString('utf8');
      assert.equal(cdName, entries[i].name, `CD #${i} 파일명 불일치`);
      cdPos += 46 + cdNameLen + cdExtraLen + cdCommentLen;
    }
    assert.equal(cdPos, eocdPos, 'Central Directory 파싱 종료 위치가 EOCD와 불일치합니다.');

    return entries.map(({ name, data }) => ({ name, data }));
  };

  // 1) zipStore 단위 검증: 표준 IEEE 802.3 CRC-32 벡터 · 경로 순회 정제 · 중복 파일명 회피(_2, _3)
  assert.equal(crc32(Buffer.from('123456789', 'ascii')), 0xcbf43926, 'CRC-32 표준 테스트 벡터 불일치');
  const unitZip = buildUncompressedZip([
    { name: '../../evil\\path\x00test.jpg', data: Buffer.from('a') },
    { name: '../../evil\\path\x00test.jpg', data: Buffer.from('b') },
    { name: '../../evil\\path\x00test.jpg', data: Buffer.from('c') },
  ]);
  const unitEntries = parseUncompressedZip(unitZip);
  assert.equal(unitEntries.length, 3);
  for (const e of unitEntries) {
    assert.ok(!e.name.includes('/') && !e.name.includes('\\') && !e.name.includes('..') && !e.name.includes('\x00'));
  }
  assert.ok(unitEntries[1].name.endsWith('_2.jpg'), `중복 파일명 _2 회피 실패: ${unitEntries[1].name}`);
  assert.ok(unitEntries[2].name.endsWith('_3.jpg'), `중복 파일명 _3 회피 실패: ${unitEntries[2].name}`);

  // 1-2) 비-이미지 MIME(application/octet-stream 등) 폴백 정규화 단위 검증
  assert.deepEqual(
    resolveImageMimeAndExt('application/octet-stream', 'image/png', 'https://img.gujefit.com/a.jpg'),
    { mimeType: 'image/png', ext: '.png' },
    'octet-stream 응답 시 저장된 im.mimeType 폴백 실패'
  );
  assert.deepEqual(
    resolveImageMimeAndExt(
      'application/octet-stream',
      'application/octet-stream',
      'https://img.gujefit.com/a.webp?v=2'
    ),
    { mimeType: 'image/webp', ext: '.webp' },
    '비-이미지 메타 MIME 시 URL .webp 확장자 폴백 실패'
  );
  assert.deepEqual(
    resolveImageMimeAndExt('', undefined, 'https://img.gujefit.com/a.PNG#hash'),
    { mimeType: 'image/png', ext: '.png' },
    '빈 MIME 시 URL .PNG 대문자 확장자 폴백 실패'
  );
  assert.deepEqual(
    resolveImageMimeAndExt('image/jpg; charset=binary', '', 'https://img.gujefit.com/no-ext'),
    { mimeType: 'image/jpeg', ext: '.jpg' },
    'image/jpg 파라미터 포함 MIME 정규화 실패'
  );
  assert.deepEqual(
    resolveImageMimeAndExt('', '', 'https://img.gujefit.com/no-ext'),
    { mimeType: 'image/jpeg', ext: '.jpg' },
    'MIME·확장자 모두 없을 때 기본 image/jpeg 폴백 실패'
  );

  // 2) 무손실 ZIP API 통합 검증 (정순 / 역순 / 장수 헤더 / 404 / 무인증 401)
  const [origFirstRes, origLastRes, fwdZipRes, revZipRes, missingZipRes, unauthZipRes] =
    await Promise.all([
      fetch(`${baseUrl}/api/products/${productId}/image-proxy/0`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      fetch(`${baseUrl}/api/products/${productId}/image-proxy/4`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      fetch(`${baseUrl}/api/products/${productId}/images-zip`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      fetch(`${baseUrl}/api/products/${productId}/images-zip?reverse=1`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      fetch(`${baseUrl}/api/products/99999999/images-zip`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      fetch(`${baseUrl}/api/products/${productId}/images-zip`),
    ]);

  assert.equal(origFirstRes.status, 200, 'image-proxy/0 조회 실패');
  assert.equal(origLastRes.status, 200, 'image-proxy/4 조회 실패');
  assert.ok(
    String(origFirstRes.headers.get('content-type') || '').startsWith('image/'),
    `image-proxy/0 Content-Type 오류: ${origFirstRes.headers.get('content-type')}`
  );
  const origFirstBuf = Buffer.from(await origFirstRes.arrayBuffer());
  const origLastBuf = Buffer.from(await origLastRes.arrayBuffer());
  assert.ok(origFirstBuf.length > 0 && origLastBuf.length > 0, '원본 이미지 버퍼가 비어 있습니다.');

  assert.equal(fwdZipRes.status, 200, '정순 images-zip 응답이 HTTP 200이 아닙니다.');
  assert.ok(
    String(fwdZipRes.headers.get('content-type') || '').includes('application/zip'),
    `정순 Content-Type 오류: ${fwdZipRes.headers.get('content-type')}`
  );
  assert.ok(
    String(fwdZipRes.headers.get('cache-control') || '').includes('no-store'),
    `정순 Cache-Control no-store 누락: ${fwdZipRes.headers.get('cache-control')}`
  );
  assert.equal(
    fwdZipRes.headers.get('x-gujefit-zip-count'),
    '5',
    `정순 X-Gujefit-Zip-Count 헤더 불일치: ${fwdZipRes.headers.get('x-gujefit-zip-count')}`
  );
  assert.equal(
    fwdZipRes.headers.get('x-gujefit-zip-total'),
    '5',
    `정순 X-Gujefit-Zip-Total 헤더 불일치: ${fwdZipRes.headers.get('x-gujefit-zip-total')}`
  );
  const fwdExposedHeaders = String(
    fwdZipRes.headers.get('access-control-expose-headers') || ''
  ).toLowerCase();
  assert.ok(
    fwdExposedHeaders.includes('content-disposition') &&
      fwdExposedHeaders.includes('x-gujefit-zip-count') &&
      fwdExposedHeaders.includes('x-gujefit-zip-total'),
    `정순 Access-Control-Expose-Headers 누락: ${fwdExposedHeaders}`
  );
  const fwdDisposition = String(fwdZipRes.headers.get('content-disposition') || '');
  assert.ok(
    fwdDisposition.startsWith('attachment;') && fwdDisposition.includes("filename*=UTF-8''"),
    `정순 Content-Disposition 형식 오류: ${fwdDisposition}`
  );
  const fwdZipBuf = Buffer.from(await fwdZipRes.arrayBuffer());
  const fwdEntries = parseUncompressedZip(fwdZipBuf);
  assert.equal(fwdEntries.length, 5, `정순 ZIP 엔트리 개수 불일치: ${fwdEntries.length}`);
  assert.ok(
    fwdEntries[0].name.includes('_01_main.'),
    `정순 ZIP 첫 파일명 _01_main 누락: ${fwdEntries[0].name}`
  );
  assert.ok(
    fwdEntries[0].data.equals(origFirstBuf),
    '정순 ZIP 첫 엔트리 바이트가 image-proxy/0 원본과 100% 일치하지 않습니다.'
  );

  assert.equal(revZipRes.status, 200, '역순 images-zip?reverse=1 응답이 HTTP 200이 아닙니다.');
  assert.ok(
    String(revZipRes.headers.get('content-type') || '').includes('application/zip'),
    `역순 Content-Type 오류: ${revZipRes.headers.get('content-type')}`
  );
  assert.equal(
    revZipRes.headers.get('x-gujefit-zip-count'),
    '5',
    `역순 X-Gujefit-Zip-Count 헤더 불일치: ${revZipRes.headers.get('x-gujefit-zip-count')}`
  );
  assert.equal(
    revZipRes.headers.get('x-gujefit-zip-total'),
    '5',
    `역순 X-Gujefit-Zip-Total 헤더 불일치: ${revZipRes.headers.get('x-gujefit-zip-total')}`
  );
  const revExposedHeaders = String(
    revZipRes.headers.get('access-control-expose-headers') || ''
  ).toLowerCase();
  assert.ok(
    revExposedHeaders.includes('content-disposition') &&
      revExposedHeaders.includes('x-gujefit-zip-count') &&
      revExposedHeaders.includes('x-gujefit-zip-total'),
    `역순 Access-Control-Expose-Headers 누락: ${revExposedHeaders}`
  );
  const revZipBuf = Buffer.from(await revZipRes.arrayBuffer());
  const revEntries = parseUncompressedZip(revZipBuf);
  assert.equal(revEntries.length, 5, `역순 ZIP 엔트리 개수 불일치: ${revEntries.length}`);
  assert.ok(
    revEntries[0].name.startsWith('01_gujefit_') && revEntries[0].name.includes('_05.'),
    `역순 ZIP 첫 파일명 규칙 불일치: ${revEntries[0].name}`
  );
  assert.ok(
    revEntries[4].name.startsWith('05_gujefit_') && revEntries[4].name.includes('_01_main.'),
    `역순 ZIP 마지막 파일명(대표컷) 규칙 불일치: ${revEntries[4].name}`
  );
  assert.ok(
    revEntries[0].data.equals(origLastBuf),
    '역순 ZIP 첫 엔트리 바이트가 image-proxy/4 원본과 100% 일치하지 않습니다.'
  );
  assert.ok(
    revEntries[4].data.equals(origFirstBuf),
    '역순 ZIP 마지막 엔트리 바이트가 image-proxy/0 원본과 100% 일치하지 않습니다.'
  );

  assert.equal(missingZipRes.status, 404, '존재하지 않는 상품(99999999) ZIP 요청이 404가 아닙니다.');
  await missingZipRes.text();

  assert.equal(
    unauthZipRes.status,
    401,
    'Authorization 헤더와 ?token= 없는 images-zip 요청이 HTTP 401로 차단되지 않았습니다.'
  );
  await unauthZipRes.text();

  // 3) 사용자 선택 condition 우선 보존 검증 (AI가 Market_Description_KR에 삽입한 상태값 덮어쓰기/중복 차단)
  const formatted = buildFormattedProductFields(
    {
      Name: '폴로 랄프로렌 코튼 자켓 105',
      Market_Description_KR: '제품상태 : 사용감 적음\n\n깔끔한 컨디션',
    },
    {
      condition: '새상품',
    },
    {}
  );
  assert.ok(
    formatted.marketDescription.includes('제품상태 : 새상품'),
    `사용자 선택 제품상태(새상품)가 유지되지 않았습니다: ${formatted.marketDescription}`
  );
  assert.ok(
    !formatted.marketDescription.includes('사용감 적음'),
    `AI의 제품상태(사용감 적음)가 중복/덮어쓰기되었습니다: ${formatted.marketDescription}`
  );
  const conditionLabelCount = (formatted.marketDescription.match(/제품상태\s*:/g) || []).length;
  assert.equal(
    conditionLabelCount,
    1,
    `제품상태 라벨이 중복 출력되었습니다(${conditionLabelCount}회): ${formatted.marketDescription}`
  );
  assert.ok(
    formatted.marketDescription.includes('깔끔한 컨디션'),
    `본문 설명이 유실되었습니다: ${formatted.marketDescription}`
  );
}
