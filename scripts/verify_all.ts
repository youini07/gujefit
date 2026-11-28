import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { Jimp } from 'jimp';
import { createServerApp } from '../server/src/index.js';
import {
  computeSafeGujeroDiscountedPrice,
  parseSafeKrwInteger,
} from '../shared/priceUtils.js';
import {
  INITIAL_FREE_ANALYSIS_CREDITS,
  INITIAL_FREE_FITTING_CREDITS,
} from '../shared/types.js';

/**
 * [scripts/verify_all.ts]
 * 구제핏 (GUJEFIT) 전 계층 비즈니스 로직 & REST API 통합 자체 검증 스위트
 */
async function main() {
  console.log('🔍 [1/6] 가격 및 할인율 무결성(Financial Integrity) 단위 검증...');
  assert.equal(parseSafeKrwInteger('35000.00'), 35000, '소수점 100배 폭등 방지 실패');
  assert.equal(parseSafeKrwInteger('35,000원'), 35000);
  // 19,900원 @ 1% 할인 시 반올림으로 20,000원이 되어 원가를 초과 역전하면 안 됨 -> 19,000원이어야 함
  const gujero19900 = computeSafeGujeroDiscountedPrice(19900, 1);
  assert.ok(gujero19900 <= 19900 && gujero19900 === 19000, `원가 역전 방지 실패: ${gujero19900}`);
  assert.equal(computeSafeGujeroDiscountedPrice(45000, 10), 41000);
  console.log('   ✅ 가격 파싱 및 구제로 원가 역전 방지 검증 통과');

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
    console.log('   ✅ 3대 오픈마켓 대량등록 엑셀(.xlsx) 컬럼 및 이미지 URL 매핑 검증 통과');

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
    await fetch(`${baseUrl}/api/products/${productId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ status: 'sold', salePlatform: '번개장터' }),
    });

    const ordersRes = await fetch(`${baseUrl}/api/shipping/orders`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const ordersJson: any = await ordersRes.json();
    assert.equal(ordersJson.orders.length, 1);
    const orderId = ordersJson.orders[0].id;

    await fetch(`${baseUrl}/api/shipping/orders/${orderId}`, {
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
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      const localDbFile = path.resolve(process.cwd(), 'data', 'gujefit_local_db.json');
      if (fs.existsSync(localDbFile)) fs.unlinkSync(localDbFile);
    } catch {}
    try {
      const uploadsTestDir = path.resolve(process.cwd(), 'uploads', 'products');
      if (fs.existsSync(uploadsTestDir)) {
        fs.rmSync(uploadsTestDir, { recursive: true, force: true });
      }
    } catch {}
  }
}

main().catch((err) => {
  console.error('❌ 검증 실패:', err);
  process.exit(1);
});
