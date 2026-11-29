import * as XLSX from 'xlsx';
import { resolvePlatformCategoryCodes } from './categoryMappers.js';
import { formatMarketTitleWithCode, parseSafeKrwInteger } from '../../../../shared/priceUtils.js';
import type { ProductItem } from '../../../../shared/types.js';

/**
 * [server/src/services/platforms/excelExportService.ts]
 * 룩코 AI 스타일 오픈마켓 대량등록 엑셀(.xlsx) 생성기
 * 지원 채널:
 * 1) 번개장터 프로상점 상품 일괄등록 양식
 * 2) 네이버 스마트스토어 상품 일괄등록 양식 (반응형 상세 HTML 자동 조립 포함)
 * 3) 카페24(자사몰) 상품 일괄등록 양식
 * 4) [스마트 원본 양식 자동 매칭] 셀러가 마켓 판매자센터에서 방금 받은 빈 양식(.xlsx)을 올리면
 *    헤더명을 자동 분석해 컬럼 순서 변경 걱정 없이 정확히 채워 반환합니다.
 */

export type ExcelExportTarget = 'bunjang' | 'naver_smartstore' | 'cafe24';

/**
 * 관리품번(productCode)이 비어 있는 상품도 오픈마켓 SKU·상세코드가 비지 않도록
 * 순번 코드(seqNum) 또는 상품 ID로 안전 폴백합니다.
 */
function resolveEffectiveProductCode(product: ProductItem): string {
  return String(product.productCode || '').trim() || String(product.seqNum || product.id);
}

/**
 * 오픈마켓 상품명 끝 `(No-관리품번)` 표기용 코드를 결정합니다.
 * - 표기 OFF(`includeCodeInTitle === false`)이거나 관리품번(`productCode`)이 비어 있으면 빈 문자열을 반환합니다.
 * - 내부 순번(`seqNum`)은 상품명 제목에 절대 부착하지 않습니다.
 */
function resolveMarketTitleCode(product: ProductItem): string {
  if (product.includeCodeInTitle === false) return '';
  return String(product.productCode || '').trim();
}

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeSmartStoreTitle(raw: string): string {
  return raw.replace(/[\\*?"<>]/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractCleanTags(rawHashtags: string, maxCount = 5): string[] {
  return String(rawHashtags || '')
    .split(/[\s,]+/)
    .map((t) => t.replace(/#/g, '').trim())
    .filter(Boolean)
    .slice(0, maxCount);
}

/**
 * 스마트스토어 · 카페24 자사몰용 깔끔한 반응형 상품 상세페이지 HTML 자동 생성기
 */
export function buildRichProductDetailHtml(product: ProductItem): string {
  const effectiveCode = resolveEffectiveProductCode(product);
  const realParts = String(product.realSize || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const measLabel =
    realParts.length >= 2
      ? `가슴(허리)단면 ${realParts[0]}cm / 총장 ${realParts[1]}cm`
      : realParts[0] || '상세설명 참조';

  const bodyParagraphs = String(product.marketDescription || product.shortDescription || '')
    .split('\n')
    .map((line) => `<p style="margin:6px 0;line-height:1.7;color:#1e293b;font-size:15px;">${escapeHtml(line)}</p>`)
    .join('');

  const imgTags = product.images
    .map(
      (img) =>
        `<div style="margin:18px auto;max-width:780px;text-align:center;">
           <img src="${escapeHtml(img.url)}" alt="${escapeHtml(product.productName)}" style="max-width:100%;height:auto;border-radius:8px;" />
         </div>`
    )
    .join('\n');

  return `
<div style="max-width:820px;margin:0 auto;padding:24px 12px;font-family:'Pretendard','Malgun Gothic',sans-serif;color:#0f172a;">
  <div style="border:1px solid #e2e8f0;border-radius:12px;padding:20px;margin-bottom:24px;background:#f8fafc;">
    <h2 style="margin:0 0 14px 0;font-size:20px;font-weight:800;color:#0f172a;">PRODUCT INFORMATION</h2>
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      <tr><td style="padding:8px 0;color:#64748b;width:120px;">상품코드</td><td style="padding:8px 0;font-weight:700;">${escapeHtml(effectiveCode)}</td></tr>
      <tr><td style="padding:8px 0;color:#64748b;">브랜드</td><td style="padding:8px 0;font-weight:700;">${escapeHtml(product.brand || 'VINTAGE')}</td></tr>
      ${product.color ? `<tr><td style="padding:8px 0;color:#64748b;">색상</td><td style="padding:8px 0;">${escapeHtml(product.color)}</td></tr>` : ''}
      ${product.material ? `<tr><td style="padding:8px 0;color:#64748b;">소재(케어라벨)</td><td style="padding:8px 0;">${escapeHtml(product.material)}</td></tr>` : ''}
      <tr><td style="padding:8px 0;color:#64748b;">표기 사이즈</td><td style="padding:8px 0;">${escapeHtml(product.size || 'FREE')}</td></tr>
      <tr><td style="padding:8px 0;color:#64748b;">실측 사이즈</td><td style="padding:8px 0;font-weight:700;color:#059669;">${escapeHtml(measLabel)}</td></tr>
      <tr><td style="padding:8px 0;color:#64748b;">컨디션</td><td style="padding:8px 0;">${escapeHtml(product.condition || '사용감 적음')}</td></tr>
    </table>
  </div>
  <div style="margin-bottom:28px;padding:0 6px;">
    ${bodyParagraphs}
  </div>
  ${imgTags}
</div>`.trim();
}

function mapBunjangCondition(cond: string): string {
  const c = String(cond || '').replace(/\s+/g, '');
  if (c.includes('새상품') || c.includes('미사용')) return '새상품(미사용)';
  if (c.includes('사용감없음')) return '사용감 없음';
  if (c.includes('사용감많음')) return '사용감 많음';
  if (c.includes('고장') || c.includes('파손')) return '고장/파손 상품';
  return '사용감 적음';
}

export function generatePlatformExcelBuffer(params: {
  target: ExcelExportTarget;
  products: ProductItem[];
  shippingFee?: number;
}): { buffer: Buffer; fileName: string } {
  const { target, products, shippingFee = 3500 } = params;
  const wb = XLSX.utils.book_new();
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');

  if (target === 'bunjang') {
    const headers = [
      '자체상품코드',
      '상품명',
      '카테고리코드',
      '카테고리명(참고용)',
      '상품상태',
      '가격',
      '배송비포함여부',
      '일반배송비',
      '수량',
      '상품설명',
      '태그',
      '대표이미지URL',
      '추가이미지URL(구분자 ||)',
    ];

    const rows = products.map((p) => {
      const effectiveCode = resolveEffectiveProductCode(p);
      const catInfo = resolvePlatformCategoryCodes(p.category, p.gender);
      const title = formatMarketTitleWithCode(p.productName, resolveMarketTitleCode(p), 40);
      const price = parseSafeKrwInteger(p.salePrice);
      const tags = extractCleanTags(p.hashtags, 5).join(',');
      const allUrls = p.images.map((i) => i.url).filter(Boolean);
      const mainUrl = allUrls[0] || p.thumbnailUrl || '';
      const extraUrls = allUrls.slice(1, 12).join('||');

      return [
        effectiveCode,
        title,
        catInfo.bunjangCode,
        catInfo.bunjangLabel,
        mapBunjangCondition(p.condition),
        price,
        shippingFee === 0 ? 'Y' : 'N',
        shippingFee,
        1,
        p.marketDescription || p.shortDescription,
        tags,
        mainUrl,
        extraUrls,
      ];
    });

    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    ws['!cols'] = [
      { wch: 14 },
      { wch: 36 },
      { wch: 14 },
      { wch: 22 },
      { wch: 14 },
      { wch: 12 },
      { wch: 14 },
      { wch: 12 },
      { wch: 8 },
      { wch: 50 },
      { wch: 28 },
      { wch: 45 },
      { wch: 55 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, '번개장터_일괄등록');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    return { buffer: buf, fileName: `번개장터_프로상점_일괄등록_${dateStamp}.xlsx` };
  }

  if (target === 'naver_smartstore') {
    const headers = [
      '판매자 상품코드',
      '카테고리코드',
      '상품명',
      '상품상태',
      '판매가',
      '부가세',
      '재고수량',
      '대표이미지',
      '추가이미지',
      '상품상세정보',
      '브랜드',
      '원산지코드',
      '수입사',
      '배송방법',
      '배송비유형',
      '기본배송비',
      '판매자특이사항',
    ];

    const rows = products.map((p) => {
      const effectiveCode = resolveEffectiveProductCode(p);
      const catInfo = resolvePlatformCategoryCodes(p.category, p.gender);
      const rawTitle = formatMarketTitleWithCode(p.productName, resolveMarketTitleCode(p), 95);
      const safeTitle = sanitizeSmartStoreTitle(rawTitle);
      const rawPrice = parseSafeKrwInteger(p.salePrice);
      const rounded10Price = Math.max(100, Math.round(rawPrice / 10) * 10);
      const allUrls = p.images.map((i) => i.url).filter(Boolean);
      const mainUrl = allUrls[0] || p.thumbnailUrl || '';
      const addUrls = allUrls.slice(1, 10).join('\n');
      const isNew = String(p.condition || '').includes('새상품');

      return [
        effectiveCode,
        catInfo.naverCategoryId,
        safeTitle,
        isNew ? '신상품' : '중고상품',
        rounded10Price,
        '과세상품',
        1,
        mainUrl,
        addUrls,
        buildRichProductDetailHtml(p),
        p.brand || '빈티지',
        '03', // 기타/상세설명참조
        '',
        '택배‚소포‚등기',
        shippingFee === 0 ? '무료' : '유료',
        shippingFee,
        extractCleanTags(p.hashtags, 10).join(','),
      ];
    });

    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    XLSX.utils.book_append_sheet(wb, ws, '스마트스토어_일괄등록');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    return { buffer: buf, fileName: `네이버_스마트스토어_일괄등록_${dateStamp}.xlsx` };
  }

  // cafe24 자사몰 기본 엑셀 양식
  const headers = [
    '상품코드',
    '자체상품코드',
    '진열상태',
    '판매상태',
    '상품분류 번호',
    '상품명',
    '영문상품명',
    '소비자가',
    '판매가',
    '재고수량',
    '상품상세설명',
    '상품 요약설명',
    '검색어설정',
    '상세이미지',
    '목록이미지',
  ];

  const rows = products.map((p) => {
    const effectiveCode = resolveEffectiveProductCode(p);
    const catInfo = resolvePlatformCategoryCodes(p.category, p.gender);
    const title = formatMarketTitleWithCode(p.productName, resolveMarketTitleCode(p), 100);
    const salePrice = parseSafeKrwInteger(p.salePrice);
    const origPrice = parseSafeKrwInteger(p.originalPrice) || salePrice;
    const mainUrl = p.images[0]?.url || p.thumbnailUrl || '';

    return [
      '', // 신규 등록 시 카페24 자동 부여를 위해 공란
      effectiveCode,
      'Y',
      'Y',
      catInfo.cafe24CategoryNo,
      title,
      p.nameEN || '',
      origPrice,
      salePrice,
      1,
      buildRichProductDetailHtml(p),
      p.shortDescription || p.productName,
      extractCleanTags(p.hashtags, 10).join(','),
      mainUrl,
      mainUrl,
    ];
  });

  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  XLSX.utils.book_append_sheet(wb, ws, '카페24_일괄등록');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return { buffer: buf, fileName: `카페24_자사몰_일괄등록_${dateStamp}.xlsx` };
}

/**
 * 셀러가 업로드한 최신 공식 빈 엑셀 양식(.xlsx)의 헤더 행을 자동 탐색해
 * 원본 시트 구조·열 순서를 100% 보존한 채 상품 데이터를 채워주는 어댑터
 */
export function fillUploadedExcelTemplateBuffer(params: {
  templateBuffer: Buffer;
  target: ExcelExportTarget;
  products: ProductItem[];
}): Buffer {
  const wb = XLSX.read(params.templateBuffer, { type: 'buffer' });
  const firstSheetName = wb.SheetNames[0];
  const ws = wb.Sheets[firstSheetName];
  const aoa: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

  // 상단 1~6행 중 가장 많은 컬럼 텍스트를 가진 헤더 행 탐색
  let headerRowIdx = 0;
  let bestScore = -1;
  for (let r = 0; r < Math.min(6, aoa.length); r++) {
    const row = aoa[r] || [];
    const score = row.filter((cell) =>
      /상품명|판매가|가격|카테고리|수량|재고|상세|설명|이미지|코드/.test(String(cell || ''))
    ).length;
    if (score > bestScore) {
      bestScore = score;
      headerRowIdx = r;
    }
  }

  const headerCells = (aoa[headerRowIdx] || []).map((c) => String(c || '').trim());
  const preservedTopRows = aoa.slice(0, headerRowIdx + 1);

  const mappedDataRows = params.products.map((p) => {
    const effectiveCode = resolveEffectiveProductCode(p);
    const titleCode = resolveMarketTitleCode(p);
    const catInfo = resolvePlatformCategoryCodes(p.category, p.gender);
    const allUrls = p.images.map((i) => i.url).filter(Boolean);
    const mainUrl = allUrls[0] || p.thumbnailUrl || '';
    const extraUrls = allUrls.slice(1, 12).join(params.target === 'bunjang' ? '||' : '\n');
    const salePrice = parseSafeKrwInteger(p.salePrice);

    return headerCells.map((rawHeader) => {
      const h = rawHeader.replace(/\s+/g, '').toLowerCase();
      if (!h) return '';
      if (h === '상품코드') return ''; // 카페24 신규등록 공란 보존
      if (h.includes('자체상품코드') || h.includes('판매자상품코드') || h.includes('관리코드')) {
        return effectiveCode;
      }
      if (h.includes('영문상품명')) return p.nameEN || '';
      if (h.includes('상품명') || h === '제목') {
        return params.target === 'bunjang'
          ? formatMarketTitleWithCode(p.productName, titleCode, 40)
          : sanitizeSmartStoreTitle(formatMarketTitleWithCode(p.productName, titleCode, 95));
      }
      if (h.includes('카테고리')) {
        if (params.target === 'bunjang') return catInfo.bunjangCode;
        if (params.target === 'naver_smartstore') return catInfo.naverCategoryId;
        return catInfo.cafe24CategoryNo;
      }
      if (h.includes('소비자가') || h.includes('시중가') || h.includes('정상가')) {
        return parseSafeKrwInteger(p.originalPrice) || salePrice;
      }
      if (h.includes('판매가') || h === '가격') return salePrice;
      if (h.includes('재고') || h === '수량') return 1;
      if (h.includes('상태') && !h.includes('진열') && !h.includes('판매상태')) {
        return params.target === 'bunjang' ? mapBunjangCondition(p.condition) : '중고상품';
      }
      if (h.includes('진열상태') || h.includes('판매상태')) return 'Y';
      if (h.includes('대표이미지') || h.includes('목록이미지') || h === '이미지') return mainUrl;
      if (h.includes('추가이미지')) return extraUrls;
      if (h.includes('상세설명') || h.includes('상세정보') || h.includes('상품설명')) {
        return params.target === 'bunjang'
          ? p.marketDescription || p.shortDescription
          : buildRichProductDetailHtml(p);
      }
      if (h.includes('태그') || h.includes('검색어')) {
        return extractCleanTags(p.hashtags, 5).join(',');
      }
      if (h.includes('브랜드')) return p.brand || '';
      return '';
    });
  });

  const newSheet = XLSX.utils.aoa_to_sheet([...preservedTopRows, ...mappedDataRows]);
  wb.Sheets[firstSheetName] = newSheet;
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
