// @ts-nocheck
/**
 * [aiFittingEngine.js]
 * 서버 전용 AI 가상 피팅(착용샷) 프롬프트 설계 및 이미지 생성 엔진
 *
 * 왜 aiService.js에서 별도 모듈로 분리했는가:
 * - 기존 aiService.js가 4,600줄 이상으로 비대해져 유지보수성이 떨어졌던 문제를 해결하고,
 *   상품 텍스트 분석(Vision/번역)과 가상 피팅 이미지 생성(Virtual Try-On)의 책임을 명확히 분리하기 위함입니다.
 *
 * 핵심 4대 리얼리즘 설계 원칙:
 * 1. [8대 정밀 패션 아키타입 & 상의 컬러 하모니]:
 *    '빈티지' 단어 하나로 모든 옷이 바이커/워크웨어로 빠지거나 '반팔티'가 무조건 Y2K로 빠지던 오분류를 제거하고,
 *    프레피/미니멀/스웨트·후디/블록코어/고프코어/아메카지·워크웨어/레더·바이커/페미닌 8개 카테고리와 상의 색상에 맞춘 정석 코디만 매칭합니다.
 * 2. [해부학 무결성 2팔 슬롯 고정 & 정면 대칭 하관 기하학]:
 *    포즈 문장 내 '~하거나(OR)' 이중 위치 지시를 100% 제거하고 [왼팔 1개 + 오른팔 1개 + 빈 포켓 명시] 슬롯 구조로 '팔 3개' 오류를 원천 차단하며,
 *    과도한 사선 몸통 강제를 완화해 '고개 45도 먼 산 응시' 현상을 해결합니다.
 * 3. [무보정 아이폰 실사 광학 & 뉴트럴 색과학]:
 *    AI 뷰티 필터와 과채도를 유발하던 과장 미사여구('도자기 피부', '형광등 피치 핑크' 등)를 배제하고,
 *    실제 무보정 스마트폰 카메라의 뉴트럴 화이트밸런스·저~중채도·매트한 피부/원단 직조 질감을 적용합니다.
 * 4. [원본 의류 1:1 복제 락 & 무이질감 오픈/클로즈 물리 법칙]:
 *    원본 이미지를 멀티모달 최상단 입력에 배치해 로고·포켓·단추·원단결을 1:1 보존하며,
 *    지퍼 오픈 시에도 가짜 안감 창조 없이 앞판 수직 분리 및 아우터-이너 경계 겹침 그림자(Contact shadow)로 이질감을 제거합니다.
 */

import { dbStore } from '../../db/store.js';
async function recordAiTokenUsage(meta: any) {
  try {
    await dbStore.recordTokenUsage({
      userId: Number(meta?.userId || 0),
      username: String(meta?.username || ''),
      feature: String(meta?.feature || 'ai_fitting'),
      modelName: String(meta?.modelName || 'gemini-nano-banana-2.1'),
      inputTokens: Number(meta?.inputTokens || 0),
      outputTokens: Number(meta?.outputTokens || 0) + Number(meta?.thoughtsTokens || 0),
    });
  } catch {}
}

// 동일 의류 이미지에 대한 상의/개폐 여부 Vision 판별 결과 인메모리 캐시 (재생성 시 중복 호출 0회 보장)
const garmentVisionCheckCache = new Map();
// 404/403 등 미지원·권한없음 응답을 반환한 이미지 모델 일시 제외 캐시 (15분)
const unavailableImageModelsMap = new Map();
const UNAVAILABLE_MODEL_TTL_MS = 15 * 60 * 1000;
// 모델별로 검증 통과한 최적 generationConfig 인덱스를 기억해 불필요한 400 폴백 왕복을 제거
const preferredImageConfigIdxMap = new Map();

/**
 * 네트워크 요청 무한 대기를 방지하기 위한 타임아웃 래퍼
 */
function withTimeout(promise, ms, label = 'AI 피팅') {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} 응답 시간 초과 (${Math.round(ms / 1000)}초)`));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function pickRandom(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * [체형 5단계 레벨 정규화 헬퍼]
 * - 구버전 옵션('slender', 'volume')으로 저장된 클라이언트 요청도 깨지지 않도록 하위 호환 매핑을 지원합니다.
 */
function normalizeBodyTypeLevel(rawBodyType = 'level_2') {
  const raw = String(rawBodyType || 'level_2').trim().toLowerCase();
  if (raw === 'level_1' || raw === '1' || raw === 'skinny') return 'level_1';
  if (raw === 'level_2' || raw === '2' || raw === 'slender') return 'level_2';
  if (raw === 'level_3' || raw === '3' || raw === 'standard' || raw === 'natural') return 'level_3';
  if (raw === 'level_4' || raw === '4' || raw === 'semi_glamour' || raw === 'athletic') return 'level_4';
  if (
    raw === 'level_5' ||
    raw === '5' ||
    raw === 'volume' ||
    raw === 'glamour' ||
    raw === 'muscle' ||
    raw === 'glamour_muscle'
  ) {
    return 'level_5';
  }
  return 'level_2';
}

/**
 * [성별 맞춤 모델 신장(cm) 정규화 헬퍼]
 * - 명확한 cm 기준점(여성 기본 160cm / 남성 기본 176cm)을 부여해 실제 의류 총장·품과의 상대 비율을 정량 계산합니다.
 */
function normalizeModelHeightCm(rawHeight, resolvedGender = '남성') {
  const isFemale = resolvedGender === '여성';
  const parsed = parseInt(String(rawHeight || '').replace(/[^0-9]/g, ''), 10);
  if (!parsed || isNaN(parsed)) {
    return isFemale ? 160 : 176;
  }
  if (isFemale) {
    return Math.min(182, Math.max(145, parsed));
  }
  return Math.min(198, Math.max(158, parsed));
}

/**
 * [제품 실측(가슴단면·총장) 및 표기 사이즈 통합 파싱 헬퍼]
 */
function parseGarmentRealMeasurements(productMeta = {}) {
  const rawGarmentGender = String(productMeta.gender || '남성').trim();
  const rawSize = String(productMeta.size || '').trim();
  const rawRealSize = String(productMeta.realSize || '').trim();
  const rawTitle = String(productMeta.productName || '').trim();
  const combinedDesc = `${productMeta.marketDescription || ''}\n${productMeta.description || ''}`;

  const sizeMatch = `${rawSize} ${rawTitle}`.match(
    /\b(85|90|95|100|105|110|115|120|44|55|66|77|XS|S|M|L|XL|XXL|2XL|3XL|4XL|FREE)\b/i
  );
  const detectedSizeToken = (sizeMatch ? sizeMatch[1] : rawSize).trim().toUpperCase();

  let chestWidthCm = 0;
  let totalLengthCm = 0;
  let hasActualChest = false;
  let hasActualLength = false;

  // 1순위: realSize ("58, 74" 또는 "58/74") 파싱
  if (rawRealSize) {
    const parts = rawRealSize
      .split(/[,/]/)
      .map((s) => {
        const parenCm = s.match(/\((\d+(?:\.\d+)?)\s*cm\)/i);
        if (parenCm) return parseFloat(parenCm[1]);
        const num = parseFloat(s.replace(/[^0-9.]/g, ''));
        return isNaN(num) ? 0 : num;
      })
      .filter((n) => n > 0);

    if (parts.length >= 1) {
      if (parts[0] >= 33 && parts[0] <= 85) {
        chestWidthCm = parts[0];
        hasActualChest = true;
      } else if (parts[0] > 85 && parts[0] <= 150) {
        chestWidthCm = Math.round((parts[0] / 2) * 10) / 10;
        hasActualChest = true;
      }
    }
    if (parts.length >= 2 && parts[1] >= 34 && parts[1] <= 140) {
      totalLengthCm = parts[1];
      hasActualLength = true;
    }
  }

  // 2순위: 본문 텍스트에서 보완 추출
  if (!chestWidthCm && combinedDesc) {
    const widthMatch = combinedDesc.match(
      /(?:가슴\s*\(\s*허리\s*\)\s*단면|가슴\s*단면|품\s*단면|가슴)\s*[:：]?\s*(\d+(?:\.\d+)?)/i
    );
    const circMatch = combinedDesc.match(/가슴\s*둘레\s*[:：]?\s*(\d+(?:\.\d+)?)/i);
    if (widthMatch && widthMatch[1]) {
      const v = parseFloat(widthMatch[1]);
      if (v >= 33 && v <= 85) {
        chestWidthCm = v;
        hasActualChest = true;
      } else if (v > 85 && v <= 150) {
        chestWidthCm = Math.round((v / 2) * 10) / 10;
        hasActualChest = true;
      }
    } else if (circMatch && circMatch[1]) {
      const c = parseFloat(circMatch[1]);
      if (c >= 70 && c <= 150) {
        chestWidthCm = Math.round((c / 2) * 10) / 10;
        hasActualChest = true;
      }
    }
  }
  if (!totalLengthCm && combinedDesc) {
    const lenMatch = combinedDesc.match(/총\s*장\s*[:：]?\s*(\d+(?:\.\d+)?)/i);
    if (lenMatch && lenMatch[1]) {
      const l = parseFloat(lenMatch[1]);
      if (l >= 34 && l <= 140) {
        totalLengthCm = l;
        hasActualLength = true;
      }
    }
  }

  // 3순위: 실측 미입력 시 표기 사이즈 + 원본 성별 기준 현실적 표준 치수 추정
  const isOriginalWomens =
    rawGarmentGender.includes('여') &&
    !/남성|맨즈|남녀공용|유니섹스/.test(rawTitle) &&
    !/^(95|100|105|110|115|120)$/.test(detectedSizeToken);

  if (!chestWidthCm || !totalLengthCm) {
    const mensChart = {
      XS: [48, 64], '85': [48, 64],
      S: [51, 66], '90': [50, 65],
      M: [54, 69], '95': [52, 67],
      L: [57, 72], '100': [55, 70],
      XL: [60, 75], '105': [58, 73],
      '110': [61, 75], XXL: [63, 77], '2XL': [63, 77],
      '115': [64, 78], '3XL': [66, 79], '120': [66, 79],
      FREE: [58, 72]
    };
    const womensChart = {
      '44': [44, 55], XS: [44, 55], '85': [45, 56],
      '55': [47, 58], S: [46, 57], '90': [47, 59],
      '66': [50, 61], M: [49, 60], '95': [51, 62],
      '77': [53, 64], L: [52, 63], XL: [55, 66],
      FREE: [52, 62]
    };
    const chart = isOriginalWomens ? womensChart : mensChart;
    const fallbackPair = chart[detectedSizeToken] || (isOriginalWomens ? [49, 60] : [56, 71]);
    if (!chestWidthCm) chestWidthCm = fallbackPair[0];
    if (!totalLengthCm) totalLengthCm = fallbackPair[1];
  }

  return {
    rawGarmentGender,
    rawSize,
    rawTitle,
    detectedSizeToken,
    isOriginalWomens,
    chestWidthCm,
    garmentChestCircCm: Math.round(chestWidthCm * 2 * 10) / 10,
    totalLengthCm,
    hasActualChest,
    hasActualLength
  };
}

/**
 * [제품 실제 사이즈(가슴단면·총장) vs 설정된 모델(성별·키·5단계 체형) 상대 비례 핏 계산 & 연출 헬퍼]
 */
function resolveGarmentSizeAndBoyfriendFitInfo(
  productMeta = {},
  resolvedGender = '남성',
  bodyType = 'level_2',
  heightCm = 0
) {
  const bodyLevel = normalizeBodyTypeLevel(bodyType);
  const resolvedHeightCm = normalizeModelHeightCm(heightCm, resolvedGender);
  const isFemale = resolvedGender === '여성';

  const meas = parseGarmentRealMeasurements(productMeta);
  const {
    detectedSizeToken,
    isOriginalWomens,
    chestWidthCm,
    garmentChestCircCm,
    totalLengthCm,
    hasActualChest,
    hasActualLength,
    rawTitle
  } = meas;

  const femaleFrameBase = { level_1: 78, level_2: 80, level_3: 81, level_4: 82, level_5: 82 }[bodyLevel] || 80;
  const femaleBustBase = { level_1: 81, level_2: 85, level_3: 89, level_4: 94, level_5: 99 }[bodyLevel] || 85;
  const maleFrameBase = { level_1: 88, level_2: 93, level_3: 98, level_4: 103, level_5: 108 }[bodyLevel] || 93;

  const modelFrameCircCm = isFemale
    ? Math.round((femaleFrameBase + (resolvedHeightCm - 160) * 0.25) * 10) / 10
    : Math.round((maleFrameBase + (resolvedHeightCm - 176) * 0.3) * 10) / 10;

  const modelFullChestCircCm = isFemale
    ? Math.round((femaleBustBase + (resolvedHeightCm - 160) * 0.25) * 10) / 10
    : modelFrameCircCm;

  const frameEaseCm = Math.round((garmentChestCircCm - modelFrameCircCm) * 10) / 10;
  const chestTensionEaseCm = Math.round((garmentChestCircCm - modelFullChestCircCm) * 10) / 10;
  const lengthToHeightRatio = totalLengthCm / resolvedHeightCm;

  let widthFitTier = 'regular';
  let widthFitKorLabel = '스탠다드 정핏';
  if (chestTensionEaseCm < 6) {
    widthFitTier = 'tight_slim';
    widthFitKorLabel = '타이트·슬림핏';
  } else if (frameEaseCm < 15) {
    widthFitTier = 'regular';
    widthFitKorLabel = '깔끔한 정핏';
  } else if (frameEaseCm < 25) {
    widthFitTier = 'semi_overfit';
    widthFitKorLabel = '세미 오버핏';
  } else if (frameEaseCm < 34) {
    widthFitTier = 'trendy_overfit';
    widthFitKorLabel = '트렌디 오버핏';
  } else {
    widthFitTier = 'extreme_overfit';
    widthFitKorLabel = isFemale ? '트렌디 빅 오버핏 (남친룩 핏)' : '루즈 빅 오버핏';
  }

  let lengthFitTier = 'standard_hip';
  let lengthFitKorLabel = '골반 중간 기장';
  let hemlineLandmarkDesc = '골반 중간선(Mid-hip level)';
  let isHipCoveringLength = false;

  if (lengthToHeightRatio < 0.315) {
    lengthFitTier = 'cropped';
    lengthFitKorLabel = '크롭·세미크롭 기장';
    hemlineLandmarkDesc = '허리선~배꼽 바로 아래(Cropped waistline / high-hip top)';
  } else if (lengthToHeightRatio < 0.36) {
    lengthFitTier = 'short_regular';
    lengthFitKorLabel = '벨트선·골반 상단 기장';
    hemlineLandmarkDesc = '벨트라인~골반 윗선(Upper hip / beltline)';
  } else if (lengthToHeightRatio < 0.408) {
    lengthFitTier = 'standard_hip';
    lengthFitKorLabel = '골반 중간 스탠다드 기장';
    hemlineLandmarkDesc = '골반 중간선(Mid-hip level)';
  } else if (lengthToHeightRatio < 0.448) {
    lengthFitTier = 'long_hip_cover';
    lengthFitKorLabel = '엉덩이 덮는 루즈 기장';
    hemlineLandmarkDesc = '골반을 지나 엉덩이 아랫선 근처까지 여유 있게 덮는 기장(Full-hip covering length)';
    isHipCoveringLength = true;
  } else if (lengthToHeightRatio < 0.54) {
    lengthFitTier = 'oversized_thigh';
    lengthFitKorLabel = '힙 완전히 덮는 오버핏 기장';
    hemlineLandmarkDesc = '엉덩이를 완전히 덮고 윗허벅지(Upper-thigh level)까지 내려오는 오버사이즈 기장';
    isHipCoveringLength = true;
  } else {
    lengthFitTier = 'long_coat';
    lengthFitKorLabel = '허벅지 중간~무릎 롱 기장';
    hemlineLandmarkDesc = '허벅지 중간~무릎 방향까지 길게 내려오는 롱 기장(Mid-thigh to knee-grazing length)';
    isHipCoveringLength = true;
  }

  const isMensOrOversizedGarment =
    !isOriginalWomens ||
    /^(95|100|105|110|115|120|XL|XXL|2XL|3XL|4XL)$/i.test(detectedSizeToken) ||
    /남성|맨즈|남녀공용|유니섹스|오버핏|박시/.test(rawTitle) ||
    chestWidthCm >= 53 ||
    frameEaseCm >= 22;

  const isLargeMensSize =
    /^(105|110|115|120|XL|XXL|2XL|3XL|4XL)$/i.test(detectedSizeToken) ||
    chestWidthCm >= 57 ||
    frameEaseCm >= 30;

  const isOversizedWidth =
    widthFitTier === 'semi_overfit' ||
    widthFitTier === 'trendy_overfit' ||
    widthFitTier === 'extreme_overfit';

  const isFemaleWearingMensGarment =
    isFemale && (isMensOrOversizedGarment || widthFitTier === 'trendy_overfit' || widthFitTier === 'extreme_overfit');

  const sizeSpecParts = [];
  if (detectedSizeToken) sizeSpecParts.push(`표기 ${detectedSizeToken}`);
  sizeSpecParts.push(
    `가슴단면 ${chestWidthCm}cm(둘레 약 ${garmentChestCircCm}cm${hasActualChest ? '·실측' : '·추정'})`
  );
  sizeSpecParts.push(`총장 ${totalLengthCm}cm(${hasActualLength ? '실측' : '추정'})`);
  const sizeBadgeText = sizeSpecParts.join(' / ');
  const fitSummaryLabel = `${resolvedGender} ${resolvedHeightCm}cm 기준 · ${widthFitKorLabel} (${lengthFitKorLabel})`;

  let widthSilhouetteRule = '';
  if (widthFitTier === 'extreme_overfit' || widthFitTier === 'trendy_overfit') {
    const dropCmText = widthFitTier === 'extreme_overfit' ? '6~9cm' : '4~6cm';
    widthSilhouetteRule = `- **가로 품·소매 비례**: 키 ${resolvedHeightCm}cm ${resolvedGender} 골격 대비 품 여유분이 +${Math.round(frameEaseCm)}cm인 오버핏 의류이므로 모델 체형에 맞춰 옷을 작은 정핏(S/M)으로 축소하지 마세요. 어깨 봉제선이 어깨 끝에서 팔뚝 아래로 약 ${dropCmText} 자연스럽게 드롭되고, 몸통 품과 소매통에 넉넉한 여유 드레이프 및 손목 시보리 여유 주름이 잡히게 표현하세요.`;
  } else if (widthFitTier === 'semi_overfit') {
    widthSilhouetteRule = `- **가로 품·소매 비례**: 어깨선이 2~4cm 자연스럽게 드롭되고 몸통과 소매에 편안하고 세련된 여유(+${Math.round(frameEaseCm)}cm)가 흐르는 세미 오버핏으로 표현하세요.`;
  } else if (widthFitTier === 'tight_slim') {
    widthSilhouetteRule = `- **가로 품·소매 비례**: 의류 단면(${chestWidthCm}cm)이 슬림한 사이즈이므로 박시하게 부풀리지 말고 어깨선이 정위치에 맞으며 상체 실루엣을 따라 자연스럽게 밀착되는 슬림핏으로 표현하세요.`;
  } else {
    widthSilhouetteRule = `- **가로 품·소매 비례**: 의류 단면(${chestWidthCm}cm)이 키 ${resolvedHeightCm}cm 모델에게 단정하게 맞는 스탠다드 정핏으로 어깨선과 품이 깔끔하게 떨어지도록 표현하세요.`;
  }

  const lengthSilhouetteRule = `- **세로 총장 비례 (${lengthFitKorLabel})**: 신장 ${resolvedHeightCm}cm 대비 총장 ${totalLengthCm}cm 비율을 지켜 상의 밑단(Hemline)이 정확히 **'${hemlineLandmarkDesc}'**에 위치하게 하세요.${
    isHipCoveringLength
      ? ' 허리를 보여주려고 긴 상의 밑단을 골반 위로 짧게 끌어올리거나 줄이지 마세요.'
      : lengthFitTier === 'cropped'
      ? ' 크롭 기장을 엉덩이까지 임의로 늘리지 마세요.'
      : ''
  }`;

  const boyfriendFitRule = `${widthSilhouetteRule}\n${lengthSilhouetteRule}`;

  return {
    chestWidthCm,
    garmentChestCircCm,
    totalLengthCm,
    frameEaseCm,
    widthFitTier,
    widthFitKorLabel,
    lengthFitTier,
    lengthFitKorLabel,
    hemlineLandmarkDesc,
    isHipCoveringLength,
    isOversizedWidth,
    isMensOrOversizedGarment,
    isLargeMensSize,
    isFemaleWearingMensGarment,
    sizeBadgeText,
    fitSummaryLabel,
    boyfriendFitRule
  };
}

/**
 * [앞지퍼/앞단추로 완전히 여닫을 수 있는 의류(아우터·집업·가디건·셔츠) 판별 헬퍼]
 */
function checkIsOpenableGarment(productMeta = {}) {
  if (typeof productMeta.visionIsOpenable === 'boolean') {
    const titleAndCat = `${productMeta.category || ''} ${productMeta.productName || ''}`.toLowerCase();
    const hasExplicitOpenableWord =
      /(후드\s*집업|풀\s*집업|집업|자켓|재킷|점퍼|트랙탑|져지|저지|바람막이|윈드브레이커|가디건|카디건|코트|패딩|푸퍼|베스트|조끼|야상|블루종|무스탕|사파리|셔츠|남방|블라우스|zip-up|zipup|jacket|cardigan|coat|vest|windbreaker|tracktop)/.test(
        titleAndCat
      ) && !/(하프\s*집업|반\s*집업|아노락|폴로\s*셔츠|티셔츠|스웨트\s*셔츠)/.test(titleAndCat);

    const hasExplicitPulloverWord =
      /(스웨터|니트|맨투맨|스웨트\s*셔츠|후드티|후드\s*티|티셔츠|반팔티|긴팔티|카라티|폴로티|폴로\s*셔츠|나시|슬리브리스|크롭탑|탱크탑|하프\s*집업|반\s*집업|아노락)/.test(
        titleAndCat
      );

    if (hasExplicitOpenableWord) return true;
    if (hasExplicitPulloverWord) return false;
    return productMeta.visionIsOpenable;
  }

  const combined = `${productMeta.category || ''} ${productMeta.productName || ''}`.toLowerCase();
  const cleaned = combined.replace(/(하프\s*집업|반\s*집업|아노락|티셔츠|스웨트\s*셔츠|폴로\s*셔츠)/g, '');
  const hasOpenable =
    /(후드\s*집업|풀\s*집업|집업|자켓|재킷|점퍼|트랙탑|져지|저지|바람막이|윈드브레이커|가디건|카디건|코트|패딩|푸퍼|베스트|조끼|야상|블루종|무스탕|사파리|아우터|셔츠|남방|블라우스|zip|jacket|track|cardigan|coat|vest|outer)/.test(
      cleaned
    );
  const isPulloverOnly =
    !hasOpenable &&
    /(스웨터|니트|맨투맨|후드티|반팔|긴팔|카라티|폴로|나시|슬리브리스|크롭탑|탱크탑)/.test(cleaned);

  if (isPulloverOnly) return false;
  return hasOpenable;
}

/**
 * [코디 스타일 무드 옵션 정규화 헬퍼]
 * - 'auto' (기본): 클래식 제품만 모던 클래식으로 보내고, 스포티/져지는 블로코어, 그 외 대다수 일반 캐주얼·빈티지는
 *   요즘 트렌드인 오버핏 스트릿/힙합 와이드(배기 데님·파라슈트 카고·와이드 버뮤다)로 자동 라우팅합니다.
 * - 수동 지정('street_wide' | 'blokecore' | 'gorpcore_work' | 'modern_classic') 시 사용자 선택을 최우선 적용합니다.
 */
function normalizeStylingMood(rawMood = 'auto') {
  const m = String(rawMood || 'auto').trim().toLowerCase();
  if (m === 'street_wide' || m === 'street' || m === 'hiphop') return 'street_wide';
  if (m === 'blokecore' || m === 'sporty') return 'blokecore';
  if (m === 'gorpcore_work' || m === 'gorpcore' || m === 'workwear') return 'gorpcore_work';
  if (m === 'modern_classic' || m === 'classic' || m === 'preppy' || m === 'minimal') return 'modern_classic';
  return 'auto';
}

/**
 * [트렌디 스트릿 · 블로코어 중심 + 클래식 자동 분기 패션 아키타입 분류기]
 * - 왜 개편했는가:
 *   기존에는 특정 스트릿 브랜드명이 없으면 일반 티셔츠·니트·자켓 대다수가 무난한 정핏(minimal_contemporary)으로 빠지거나
 *   하의에 슬림핏·레깅스가 매칭되어 요즘 빈티지·오픈마켓(후르츠패밀리·번개장터·차란·핀터레스트 MZ 스트릿) 감성과 거리가 있었습니다.
 *   이제 제품이 명확히 '클래식/포멀/페미닌 드레시'일 때만 그에 맞춰 '모던 클래식(세미와이드~와이드 슬랙스·생지 데님)'으로 연출하고,
 *   스포티/져지류는 '블로코어(Blokecore)', 그 외 일반 캐주얼·빈티지 전반은 '오버핏 와이드 스트릿룩'을 기본 주력으로 매칭합니다.
 */
function classifyGarmentStyleArchetype(productMeta = {}, stylingMoodOption = 'auto') {
  const cat = String(productMeta.category || '').trim();
  const title = String(productMeta.productName || '').trim();
  const brand = String(productMeta.brand || '').trim();
  const style = String(productMeta.style || '').trim();
  const combined = `${cat} ${title} ${brand} ${style}`.toLowerCase();
  const catAndTitle = `${cat} ${title}`.toLowerCase();

  const isDenimTop = /(데님\s*자켓|청자켓|청남방|데님\s*셔츠|트러커\s*자켓|denim\s*jacket|trucker|청조끼|데님\s*베스트)/i.test(
    catAndTitle
  );
  const isLightSummerTop = /(반팔|슬리브리스|나시|탱크탑|크롭탑|피케|카라티|링거\s*티|하프\s*셔츠)/i.test(catAndTitle);
  const isExplicitY2K = /(y2k|2000년대|세기말|로우라이즈|베이비티|벨벳\s*트랙|유로파|파이어버드|디젤|diesel|미스식스티|쥬시꾸뛰르|히스테릭|펑크|그런지|레이싱)/i.test(
    combined
  );

  const normalizedMood = normalizeStylingMood(stylingMoodOption);

  // [수동 모드 최우선 반영] 사용자가 직접 코디 무드를 지정한 경우 즉시 해당 무드로 고정 (단, 청청 충돌 방지를 위한 isDenimTop은 유지)
  if (normalizedMood === 'street_wide') {
    return {
      archetype: 'street_oversized_hiphop',
      conceptLabel: '오버핏 스트릿 / 힙합 와이드룩',
      stylingMood: normalizedMood,
      isDenimTop,
      isLightSummerTop,
      isY2K: true
    };
  }
  if (normalizedMood === 'blokecore') {
    return {
      archetype: 'blokecore_sporty',
      conceptLabel: '블로코어(Blokecore) / 스포티 스트릿룩',
      stylingMood: normalizedMood,
      isDenimTop,
      isLightSummerTop,
      isY2K: isExplicitY2K
    };
  }
  if (normalizedMood === 'gorpcore_work') {
    return {
      archetype: 'gorpcore_workwear',
      conceptLabel: '고프코어 / 카고·워크 스트릿룩',
      stylingMood: normalizedMood,
      isDenimTop,
      isLightSummerTop,
      isY2K: false
    };
  }
  if (normalizedMood === 'modern_classic') {
    return {
      archetype: 'modern_classic_tailored',
      conceptLabel: '모던 클래식 / 시티보이 릴랙스드룩',
      stylingMood: normalizedMood,
      isDenimTop,
      isLightSummerTop,
      isY2K: false
    };
  }

  // =========================================================================
  // [자동 모드 ('auto'): 제품 성격 맞춤 자동 분기 — 기본값은 오버핏 스트릿]
  // =========================================================================

  // 1) 페미닌 드레시 / 트위드 / 블라우스 -> 우아한 모던 페미닌 클래식 (스키니 배제, 와이드 슬랙스·롱/H라인 스커트)
  if (/(블라우스|트위드|부클\s*자켓|셔링\s*블라우스|프릴\s*블라우스|리본\s*가디건|앙고라|실크\s*셔츠|트렌치\s*원피스)/i.test(catAndTitle)) {
    return {
      archetype: 'feminine_classic',
      conceptLabel: '모던 페미닌 / 세련된 클래식 데일리룩',
      stylingMood: 'auto',
      isDenimTop: false,
      isLightSummerTop,
      isY2K: false
    };
  }

  // 2) 명확한 클래식 / 포멀 / 테일러드 / 프레피 헤리티지 제품 -> 제품 결을 살리는 모던 클래식 코디
  const hasStreetOrSportKeyword =
    /(후드|후디|맨투맨|스웨트|바람막이|윈드브레이커|아노락|패딩|푸퍼|트랙탑|져지|저지|유니폼|풋볼|럭비|레이싱|바이커|라이더|봄버|항공\s*점퍼|ma-?1|야상|밀리터리|퍼티그|워크\s*자켓|초어|카고|그래픽|스트릿|스투시|stussy|슈프림|supreme|베이프|bape|칼하트|carhartt|디키즈|dickies|디젤|diesel)/i.test(
      combined
    );
  const isClassicTailoredItem =
    /(블레이저|수트|정장\s*자켓|싱글\s*코트|더블\s*코트|울\s*코트|캐시미어\s*코트|트렌치\s*코트|발마칸|맥코트|더플\s*코트|체스터\s*코트|드레스\s*셔츠|옥스포드\s*셔츠|스트라이프\s*셔츠|케이블\s*니트|꽈배기\s*니트|브이넥\s*니트|캐시미어\s*니트|니트\s*베스트|니트\s*조끼|가디건|카디건|금장\s*단추)/i.test(
      catAndTitle
    );
  const isHeritageClassicBrand =
    /(폴로|랄프\s*로렌|polo|ralph\s*lauren|라코스테|lacoste|브룩스\s*브라더스|brooks|버버리|burberry|해지스|hazzys|빈폴|beanpole|프레드\s*페리|fred\s*perry|메종\s*키츠네|kitsune|아미|\bami\b|아페쎄|a\.p\.c|띠어리|theory|막스마라|\bcos\b|코스)/i.test(
      combined
    );

  if (!isDenimTop && !hasStreetOrSportKeyword && (isClassicTailoredItem || isHeritageClassicBrand)) {
    return {
      archetype: 'modern_classic_tailored',
      conceptLabel: '모던 클래식 / 시티보이 릴랙스드룩',
      stylingMood: 'auto',
      isDenimTop: false,
      isLightSummerTop,
      isY2K: false
    };
  }

  // 3) 블로코어(Blokecore) / 스포티 스트릿 (져지·유니폼·트랙탑·링거티·럭비티·스포츠 빈티지 상의)
  const isBlokecoreItem =
    /(트랙탑|트랙\s*자켓|져지|저지|트레이닝\s*자켓|트레이닝\s*집업|웜업|블록코어|블로코어|blokecore|풋볼|사커|유니폼|축구\s*티|하키|베이스볼\s*져지|럭비\s*셔츠|럭비\s*티|링거\s*티|넘버링|카라\s*져지|피케\s*져지|track\s*top|track\s*jacket|jersey)/i.test(
      catAndTitle
    );
  const isSportyBrandTop =
    /(나이키|nike|아디다스|adidas|엄브로|umbro|푸마|puma|카파|kappa|필라|fila|리복|reebok|미즈노|아식스|오클리|oakley)/i.test(
      combined
    ) && !/(패딩|푸퍼|구스다운|덕다운|마운틴\s*파카|플리스|뽀글이)/i.test(catAndTitle);

  if (isBlokecoreItem || isSportyBrandTop) {
    return {
      archetype: 'blokecore_sporty',
      conceptLabel: '블로코어(Blokecore) / 스포티 스트릿룩',
      stylingMood: 'auto',
      isDenimTop: false,
      isLightSummerTop,
      isY2K: true
    };
  }

  // 4) 고프코어 / 아웃도어 / 워크웨어 카고 스트릿 (바람막이·아노락·플리스·패딩·워크자켓·밀리터리)
  if (
    /(바람막이|윈드브레이커|아노락|고프코어|gorpcore|아웃도어|플리스|뽀글이|후리스|패딩|푸퍼|다운\s*점퍼|구스다운|덕다운|패딩\s*조끼|패딩\s*베스트|마운틴\s*파카|워크\s*자켓|초어\s*자켓|커버올|디트로이트|액티브\s*자켓|야상|밀리터리|퍼티그|m-?65|헌팅\s*자켓)/i.test(
      catAndTitle
    ) ||
    (/(노스페이스|아크테릭스|파타고니아|컬럼비아|살로몬|스노우피크|블랙야크|코오롱|디스커버리|내셔널지오그래픽|몽벨|엘엘빈|llbean|칼하트|carhartt|디키즈|dickies)/i.test(
      combined
    ) &&
      /(자켓|재킷|점퍼|파카|베스트|조끼|아우터|셔츠)/i.test(catAndTitle))
  ) {
    return {
      archetype: 'gorpcore_workwear',
      conceptLabel: '고프코어 / 카고·워크 스트릿룩',
      stylingMood: 'auto',
      isDenimTop,
      isLightSummerTop,
      isY2K: false
    };
  }

  // 5) 기본 주력 (Default): 오버핏 스트릿 / 힙합 와이드룩
  // 후드·맨투맨·그래픽/무지 티셔츠·레더/라이더/레이싱/봄버/바시티/데님 자켓·체크셔츠·캐주얼 니트 등 대다수 의류를
  // 핀터레스트 MZ 스트릿 트렌드(배기 와이드 데님, 파라슈트/카고 팬츠, 와이드 버뮤다)로 감각적으로 연출합니다.
  return {
    archetype: 'street_oversized_hiphop',
    conceptLabel: '트렌디 오버핏 스트릿 / 힙합 와이드룩',
    stylingMood: 'auto',
    isDenimTop,
    isLightSummerTop,
    isY2K: true
  };
}

/**
 * [상의 주 색상(Color Tone) 자동 감지 및 조화로운 뉴트럴 하의·이너 컬러 매칭 헬퍼]
 * - 왜 필요한가:
 *   상의 색상을 무시하고 하의/이너 색상을 무작위로 배정하면 웜톤 브라운 자켓에 차가운 쿨그레이가 붙거나
 *   네이비 상의에 애매한 파란 청바지가 붙어 이질감이 생깁니다.
 *   상의 컬러군을 파악해 판매 상의가 가장 돋보이는 정석 컬러 팔레트를 제안합니다.
 */
function detectGarmentColorHarmony(productMeta = {}) {
  const source = `${productMeta.productName || ''}\n${(productMeta.marketDescription || productMeta.description || '').slice(0, 260)}`.toLowerCase();

  if (/(블랙|검정|검은색|흑색|\bblack\b|차콜|먹색|다크\s*그레이|charcoal)/i.test(source)) {
    return {
      garmentTone: 'black_charcoal',
      preferredInnerToneDesc: '공간의 빛에 차분하게 정돈된 소프트 오프화이트(Soft off-white) 또는 톤온톤 솔리드 블랙 무지',
      preferredBottomPaletteDesc: '연청·중청 빈티지 워싱 데님, 크림 아이보리(에크루), 또는 톤온톤 차콜/블랙'
    };
  }
  if (/(화이트|흰색|백색|\bwhite\b|아이보리|크림|오프화이트|에크루|ivory|cream)/i.test(source)) {
    return {
      garmentTone: 'white_ivory',
      preferredInnerToneDesc: '결이 깔끔한 소프트 화이트/크림 아이보리 또는 대비감을 주는 차콜/블랙 무지',
      preferredBottomPaletteDesc: '중청·진청(인디고) 스트레이트 데님, 차콜 그레이, 샌드 베이지, 또는 블랙'
    };
  }
  if (/(네이비|곤색|남색|\bnavy\b)/i.test(source)) {
    return {
      garmentTone: 'navy',
      preferredInnerToneDesc: '네이비 상의를 가장 깔끔하게 살려주는 소프트 화이트 또는 크림 아이보리 무지',
      preferredBottomPaletteDesc: '크림 아이보리, 샌드 베이지 치노, 헤더 그레이, 또는 빈티지 연청·중청 데님'
    };
  }
  if (/(브라운|밤색|초코|카멜|베이지|모카|탄색|오트밀|코코아|brown|camel|beige|tan)/i.test(source)) {
    return {
      garmentTone: 'warm_earth',
      preferredInnerToneDesc: '따뜻한 어스톤 상의와 부드럽게 어우러지는 크림 아이보리 또는 오프화이트 무지',
      preferredBottomPaletteDesc: '인디고·중청 데님, 크림 아이보리(에크루), 또는 딥 브라운/다크 차콜'
    };
  }
  if (/(카키|올리브|국방|세이지|그린|녹색|민트|khaki|olive|green)/i.test(source)) {
    return {
      garmentTone: 'olive_green',
      preferredInnerToneDesc: '카키·그린 톤을 깨끗하게 받쳐주는 소프트 오프화이트 또는 크림 아이보리 무지',
      preferredBottomPaletteDesc: '크림 아이보리(에크루), 빈티지 인디고·중청 데님, 또는 다크 차콜/블랙'
    };
  }
  if (/(레드|버건디|와인|마룬|오렌지|코랄|핑크|옐로우|머스타드|퍼플|보라|red|burgundy|wine|pink|yellow)/i.test(source)) {
    return {
      garmentTone: 'accent_vivid',
      preferredInnerToneDesc: '포인트 컬러 상의를 방해하지 않고 차분하게 정돈하는 소프트 오프화이트/아이보리 무지',
      preferredBottomPaletteDesc: '상체 포인트 컬러를 안정감 있게 눌러주는 중청·흑청 데님, 다크 차콜, 또는 크림 아이보리 무채색 계열'
    };
  }
  if (/(스카이|소라|블루|파랑|청색|\bblue\b)/i.test(source)) {
    return {
      garmentTone: 'blue_sky',
      preferredInnerToneDesc: '청량하고 깨끗하게 어우러지는 소프트 화이트/아이보리 무지',
      preferredBottomPaletteDesc: '크림 아이보리(에크루), 차콜/네이비 슬랙스·스커트, 또는 흑청·진청 팬츠'
    };
  }
  if (/(그레이|회색|멜란지|\bgrey\b|\bgray\b)/i.test(source)) {
    return {
      garmentTone: 'grey_melange',
      preferredInnerToneDesc: '그레이 상의와 가장 깔끔하게 매치되는 소프트 화이트 또는 솔리드 블랙 무지',
      preferredBottomPaletteDesc: '진청·중청 데님, 블랙/차콜 슬랙스·스커트, 또는 크림 에크루 팬츠'
    };
  }

  return {
    garmentTone: 'neutral_default',
    preferredInnerToneDesc: '상의 색상과 충돌 없이 자연스럽게 어우러지는 소프트 오프화이트, 크림 아이보리, 또는 솔리드 블랙 무지',
    preferredBottomPaletteDesc: '상의 톤을 가장 돋보이게 받쳐주는 중청·흑청 데님, 크림 아이보리, 또는 차콜/블랙 뉴트럴 톤'
  };
}

/**
 * [원본 의류 1:1 복제를 위한 시각적 특징 명세 추출기]
 * - 왜 필요한가:
 *   이미 AI 상품 분석에서 파악된 소재·로고·넥라인·포켓·단추 정보를 짧은 팩트 명세로 함께 고정해주면
 *   이미지 생성 시 작은 로고나 포켓·단추 디테일이 누락되거나 변형되는 확률이 크게 줄어듭니다.
 */
function extractGarmentVisualFidelitySpec(productMeta = {}) {
  const specs = [];
  const title = String(productMeta.productName || '').trim();
  const brand = String(productMeta.brand || '').trim();
  const cat = String(productMeta.category || '').trim();

  if (title && !/^(⏳|🔄|⚠️|상품\s*#|제품\s*#)/.test(title)) {
    specs.push(`제품명 기준 형태: ${title}`);
  }
  if (brand && !/^(unknown|기타|없음|빈티지|-)$/i.test(brand)) {
    specs.push(`브랜드 정체성(${brand}): 원본 사진에 있는 실제 로고·자수·패치 위치와 크기만 정확히 유지하고 원본에 없는 추가 로고 생성 금지`);
  }
  if (cat) {
    specs.push(`의류 카테고리 구조: ${cat}`);
  }
  return specs.length > 0 ? `\n- **참조 의류 메타 명세**: ${specs.join(' / ')}` : '';
}

/**
 * [의류 스타일 맞춤 배경 결정 헬퍼]
 */
function resolveBackgroundScene(bgOption = 'home_mirror', resolvedGender = '남성', ageGroupKey = '20s30s', productMeta = {}) {
  let effectiveBg = String(bgOption || 'home_mirror').trim();
  if (effectiveBg === 'indoor_outdoor_random') {
    const allBgPool = [
      'home_mirror',
      'fitting_room',
      'cafe_lounge',
      'concrete_studio',
      'seongsu_concrete',
      'hongdae_alley',
      'garosugil_wall',
      'hannam_terrace'
    ];
    effectiveBg = pickRandom(allBgPool);
  }

  const outdoorScenes = {
    seongsu_concrete: {
      label: '실외 · 성수동 (시멘트 벽면)',
      desc: '서울 성수동 골목의 담백한 노출 시멘트 건물 외벽 바로 앞 (복잡한 간판·자동차·행인 없이 시멘트 벽면 앞 1.2m 거리에서 찍은 자연스러운 거리감)'
    },
    hongdae_alley: {
      label: '실외 · 홍대/연남 (벽돌 골목)',
      desc: '연남동·홍대 조용한 주택가 골목의 차분한 빈티지 적벽돌 또는 미색 페인트 외벽 바로 앞 (어수선한 간판 글씨나 행인 배제)'
    },
    garosugil_wall: {
      label: '실외 · 가로수길 (쇼룸 외벽)',
      desc: '신사동 가로수길·한남동 쇼룸 골목의 깔끔한 오프화이트·라이트 베이지 석재/미장 외벽 바로 앞'
    },
    hannam_terrace: {
      label: '실외 · 한남/청담 (부티크 거리)',
      desc: '한남동·청담동 조용한 부티크 골목의 차분한 우드·콘크리트 조화 외벽 바로 앞'
    }
  };

  if (effectiveBg === 'outdoor_random') {
    const pickedOutKey = pickRandom(Object.keys(outdoorScenes));
    const pickedOut = outdoorScenes[pickedOutKey];
    return {
      bgKey: pickedOutKey,
      isOutdoor: true,
      isPersonalClosetRoom: false,
      label: pickedOut.label,
      desc: pickedOut.desc
    };
  }
  if (outdoorScenes[effectiveBg]) {
    return {
      bgKey: effectiveBg,
      isOutdoor: true,
      isPersonalClosetRoom: false,
      label: outdoorScenes[effectiveBg].label,
      desc: outdoorScenes[effectiveBg].desc
    };
  }

  const isFemale = resolvedGender === '여성';
  const isTeen20s = /teen|early20|10/.test(String(ageGroupKey || ''));
  const closetDesc = isFemale
    ? isTeen20s
      ? '차분한 일상 실내광이 도는 한국 20대 여성의 정돈된 크림·우드 톤 개인 드레스룸(옷방)으로, 뒤쪽 행거와 일상 공간이 과장된 보케 없이 자연스러운 스마트폰 원근감으로 담긴 공간'
      : '차분하고 담백한 실내 채광이 도는 20~30대 여성의 깔끔한 오프화이트·우드 톤 개인 옷방(드레스룸)으로, 뒤쪽 옷걸이 행거가 현실적인 거리감으로 담긴 공간'
    : isTeen20s
    ? '인위적인 무드등 없이 일상 실내광이 도는 20대 남성의 깔끔한 화이트·실버 모듈 행거 개인 옷방(드레스룸)'
    : '차분한 일상 주변광이 도는 20~30대 남성의 정돈된 웜그레이·우드 톤 개인 드레스룸(옷방)';

  if (effectiveBg === 'home_mirror' || effectiveBg === 'home') {
    return { bgKey: 'home_mirror', isOutdoor: false, isPersonalClosetRoom: true, label: '실내 · 개인 옷방', desc: closetDesc };
  }
  if (effectiveBg === 'daylight' || effectiveBg === 'daylight_minimal') {
    return {
      bgKey: 'daylight',
      isOutdoor: false,
      isPersonalClosetRoom: true,
      label: '실내 · 자연광 창가 옷방',
      desc: '창가 간접 자연광이 은은하게 들어오는 차분한 화이트·우드 개인 옷방(드레스룸) 공간'
    };
  }
  if (effectiveBg === 'fitting_room' || effectiveBg === 'mirror_room') {
    return {
      bgKey: 'fitting_room',
      isOutdoor: false,
      isPersonalClosetRoom: false,
      label: '실내 · 편집샵 쇼룸',
      desc: '성수동·한남동 컨템포러리 편집샵 쇼룸 실내로, 과한 스포트라이트 없이 담백한 매장 주백색 일상 조명과 정돈된 미니멀 행거·미색 벽면이 자연스럽게 담긴 공간'
    };
  }
  if (effectiveBg === 'cafe_lounge') {
    return {
      bgKey: 'cafe_lounge',
      isOutdoor: false,
      isPersonalClosetRoom: false,
      label: '실내 · 감성 카페',
      desc: '연남동·성수동의 차분한 우드·미색 미장 벽면 카페 실내로, 인위적인 노란 조명 없이 낮 시간대 자연광이 고르게 스며든 담백한 공간'
    };
  }
  if (effectiveBg === 'concrete_studio') {
    return {
      bgKey: 'concrete_studio',
      isOutdoor: false,
      isPersonalClosetRoom: false,
      label: '실내 · 콘크리트 스튜디오',
      desc: '강한 스튜디오 스트로보 없이 부드러운 창가 확산광만 감도는 매트 그레이 노출 콘크리트 벽면 실내 공간'
    };
  }
  if (effectiveBg === 'studio') {
    return {
      bgKey: 'studio',
      isOutdoor: false,
      isPersonalClosetRoom: false,
      label: '실내 · 화이트/베이지 벽면',
      desc: '인위적인 번들거림 없이 담백한 주백색 일상 채광이 감도는 매트 오프화이트·웜베이지 실내 미니멀 벽면 앞'
    };
  }

  // ai_recommend: 의류 스타일 아키타입에 맞춰 가장 어울리는 실내/실외 공간 자동 매칭
  const { archetype } = classifyGarmentStyleArchetype(productMeta);
  const useOutdoor = Math.random() < 0.48;
  if (archetype === 'modern_classic_tailored' || archetype === 'feminine_classic') {
    return useOutdoor
      ? { bgKey: 'garosugil_wall', isOutdoor: true, isPersonalClosetRoom: false, label: outdoorScenes.garosugil_wall.label, desc: outdoorScenes.garosugil_wall.desc }
      : { bgKey: 'home_mirror', isOutdoor: false, isPersonalClosetRoom: true, label: '실내 · 부티크 옷방', desc: closetDesc };
  }
  if (archetype === 'gorpcore_workwear') {
    return useOutdoor
      ? { bgKey: 'hongdae_alley', isOutdoor: true, isPersonalClosetRoom: false, label: outdoorScenes.hongdae_alley.label, desc: outdoorScenes.hongdae_alley.desc }
      : { bgKey: 'home_mirror', isOutdoor: false, isPersonalClosetRoom: true, label: '실내 · 우드톤 옷방', desc: closetDesc };
  }
  // street_oversized_hiphop & blokecore_sporty: 성수 시멘트 외벽 / 홍대 벽돌 골목 / 콘크리트·편집샵 감성 적극 매칭
  const streetOutdoorKey = Math.random() < 0.6 ? 'seongsu_concrete' : 'hongdae_alley';
  const streetOutdoorPicked = outdoorScenes[streetOutdoorKey];
  return useOutdoor
    ? { bgKey: streetOutdoorKey, isOutdoor: true, isPersonalClosetRoom: false, label: streetOutdoorPicked.label, desc: streetOutdoorPicked.desc }
    : { bgKey: 'home_mirror', isOutdoor: false, isPersonalClosetRoom: true, label: '실내 · 모던 옷방', desc: closetDesc };
}

/**
 * [무보정 아이폰 광학 & 뉴트럴 실사 색과학 블록]
 * - 왜 개편했는가:
 *   기존의 화려한 인물 수식어들이 AI 뷰티 필터·과채도·노란/형광 색감 캐스트를 유발하던 문제를 해결하기 위해,
 *   실제 스마트폰 무보정 사진의 광학 특성(뉴트럴 화이트밸런스, 절제된 채도, 매트한 피부/원단 직조결)을 물리적으로 명시합니다.
 */
function buildPhotorealisticCameraAndColorBlock(isOutdoor = false, effectiveMirror = false) {
  const lightCondition = isOutdoor
    ? '직사광선 하이라이트나 역광 후광(Rim light) 없이, 구름 낀 낮 또는 건물 오픈 쉐이드(Open shade) 아래의 차분하고 균일한 야외 자연 확산광(5400K neutral daylight)'
    : '네온·주황 무드등이나 스튜디오 조명 없이, 창가 간접 자연광과 일반 실내 주백색 생활광이 담백하게 섞인 은은한 실내 주변광(5000K neutral indoor ambient light)';

  const dofDesc = effectiveMirror
    ? '실제 아이폰 기본 렌즈(24mm, f/1.78, 깊은 스마트폰 센서 심도)로 거울을 찍은 것처럼 뒤쪽 옷방 행거와 벽면이 DSLR 물방울 보케 없이 자연스러운 거리감으로 선명~은은하게 보이는 진짜 폰카 심도'
    : '과장된 f/1.2 아웃포커싱 합성이 아니라, 실제 아이폰 기본 카메라로 1.5~2m 거리에서 찍었을 때처럼 인물과 의류는 또렷하고 뒤쪽 벽면·공간만 물리적 거리만큼 아주 자연스럽게 소프트해지는 현실적인 스마트폰 심도';

  return `
[2. 무보정 실사 카메라 색감 & 광학 물리 규칙 — AI 특유의 이질적 색감·플라스틱 광택 완전 차단]
- **카메라 및 색과학(Camera & Color Science)**: Shot on iPhone 15 Pro 24mm main camera, unedited candid daily OOTD photo. **과도한 채도(Oversaturation), AI 특유의 노란/주황 앰버 틴트나 붉은 마젠타 피부 틴트, HDR 테두리 광선, 3D 렌더링 같은 매끈한 광택을 100% 배제**하고, 실제 무보정 아이폰 원본 특유의 **차분한 저~중채도 뉴트럴 색감(Muted true-to-life neutral color grading)**으로 표현하세요.
- **조명 및 공간 동화**: ${lightCondition}. 옷만 혼자 스튜디오 조명을 받은 듯 동떨어져 보이지 않도록, 공간의 은은한 주변광과 팔·몸통 아래의 자연스러운 소프트 생활 그림자가 의류 원단 위에도 동일하게 내려앉아야 합니다 (**단, 원본 의류 고유의 색상 Hue와 명도 등급 자체를 다른 색으로 변조하는 것은 절대 금지**).
- **실사 미세 질감(Anti-Plastic Micro-Texture)**: ${dofDesc}. 피부와 입술에 에어브러시 뷰티 필터나 밀랍(Waxy/plastic) 광택을 주지 말고 실제 사람의 매트하고 자연스러운 피부결, 실제 원단의 실 직조감(Cotton weave / Knit rib / Nylon crinkle), 암부의 미세한 센서 루미넌스 입자감, 좌우 소매 주름의 자연스러운 비대칭 생활감을 살리세요.`;
}

/**
 * [체형 · 하관 · 헤어 스타일링 — '스키니' 단어 토큰 번짐 차단 & 스트릿/클래식 아키타입 조화]
 * - 왜 체형 묘사에서 '스키니' 단어를 제거했는가:
 *   멀티모달 이미지 생성 모델은 체형 설명에 '스키니(skinny)'라는 단어가 있으면 하의 바지까지 '스키니진'으로
 *   그리는 토큰 어텐션 간섭(Concept Bleeding)이 발생하므로, '리니어 슬렌더(Lean slender)'로 정밀 분리합니다.
 */
function resolveModelProfileAndStyling({
  resolvedGender = '남성',
  ageGroupKey = '20s30s',
  ethnicity = 'korean',
  bodyType = 'level_2',
  heightCm = 0,
  archetypeInfo = {}
}) {
  const isFemale = resolvedGender === '여성';
  const bodyLevel = normalizeBodyTypeLevel(bodyType);
  const resolvedHeightCm = normalizeModelHeightCm(heightCm, resolvedGender);
  const isTeen20s = /teen|early20|10/.test(String(ageGroupKey || ''));
  const normalizedAge = isTeen20s ? 'teen20s' : '20s30s';
  const ageText = normalizedAge === 'teen20s' ? '20대 초반' : '20대 중후반';
  const ethKey = String(ethnicity || 'korean').trim().toLowerCase();
  const archetype = archetypeInfo.archetype || 'street_oversized_hiphop';

  const naturalSkinNote =
    ethKey === 'black'
      ? '인위적인 기름기 없이 자연스러운 매트-내추럴 웜 브라운 실물 피부결'
      : ethKey === 'caucasian'
      ? '과장된 보정 없는 자연스러운 뉴트럴 베이지 실물 피부결'
      : bodyLevel === 'level_5' && isFemale
      ? '뷰티 필터 없는 자연스러운 건강미의 웜 베이지/내추럴 스킨톤 실물 피부결'
      : '형광 핑크나 도자기 필터 보정 없는 담백하고 깨끗한 뉴트럴 라이트 베이지 무보정 실물 피부결';

  const naturalHairColors =
    ethKey === 'caucasian'
      ? ['자연스러운 내추럴 다크 브라운', '부드러운 샌드 애쉬 브라운', '차분한 체스트넛 브라운']
      : ethKey === 'black'
      ? ['자연스러운 내추럴 오프블랙', '깊이 있는 다크 에스프레소 브라운']
      : [
          '통가발 먹물색이 아닌 자연스러운 내추럴 소프트 블랙(다크 차콜 블랙)',
          '붉은기 없는 차분한 내추럴 다크 브라운(에스프레소 브라운)',
          '은은하고 자연스러운 소프트 애쉬 브라운',
          '부드러운 내추럴 초코 브라운'
        ];
  const pickedHairColor = pickRandom(naturalHairColors);

  if (!isFemale) {
    const maleBodyByLevel = {
      level_1: `신장 ${resolvedHeightCm}cm · 군살 없이 가볍고 샤프한 리니어 슬렌더(Lean slender) 모델 체형 (어깨와 허리가 슬림해 상·하의의 와이드 오버핏 드레이프가 극대화되는 체형)`,
      level_2: `신장 ${resolvedHeightCm}cm · 군살 없이 깔끔한 직각 어깨와 슬림한 허리 비율을 지닌 K-패션 슬렌더 모델 체형`,
      level_3: `신장 ${resolvedHeightCm}cm · 통통함이나 뱃살 없이 단정하고 균형 잡힌 내추럴 스탠다드 모델 체형`,
      level_4: `신장 ${resolvedHeightCm}cm · 슬림한 허리 위에 넓은 직각 어깨와 탄탄한 상체 프레임이 잡힌 애슬레틱 세미머슬 체형`,
      level_5: `신장 ${resolvedHeightCm}cm · 체지방 없이 슬림한 허리와 넓고 탄탄한 대흉근·어깨 역삼각형 프레임을 지닌 피트니스 모델 머슬핏 체형 (살집 있는 벌크업 체형 금지)`
    };

    const maleHairByArchetype = {
      modern_classic_tailored: ['깔끔하고 자연스러운 결의 시스루 댄디컷', '부드럽게 넘긴 내추럴 가일컷/애즈펌'],
      blokecore_sporty: ['깔끔하고 힙한 짧은 드롭컷/텍스처 크롭컷', '가벼운 스트릿 텍스처의 내추럴 쉐도우펌'],
      gorpcore_workwear: ['자연스러운 텍스처 크롭컷/드롭컷', '무심한 결이 살아있는 세미 리프컷'],
      street_oversized_hiphop: ['힙하고 트렌디한 세미 리프컷/울프 레이어드컷', '자연스러운 거친 텍스처의 드롭컷/쉐도우펌']
    };
    const pickedMaleHair = pickRandom(maleHairByArchetype[archetype] || maleHairByArchetype.street_oversized_hiphop);

    return {
      normalizedAge,
      bodyDesc: maleBodyByLevel[bodyLevel] || maleBodyByLevel.level_2,
      lowerFaceDesc: `호감 가고 세련된 ${ageText} 남성 모델의 날렵한 정면 턱선과 자연스러운 입술 톤 (${naturalSkinNote})`,
      hairRule: `- **헤어스타일**: ${pickedHairColor} 톤의 **${pickedMaleHair}**로 연출하되, 귀 밑·목선 주변에 실제 사람의 자연스러운 잔머리 결이 보이게 하고 의류 카라·로고를 가리지 않게 하세요.`
    };
  }

  const femaleBodyByLevel = {
    level_1: `신장 ${resolvedHeightCm}cm · 군살 전혀 없는 가녀린 리니어 슬렌더(Lean slender) 골격과 단정한 B컵 상체, 슬림한 허리·골반 라인 (루즈한 오버핏·와이드 하의 실루엣이 힙하게 살아나는 체형)`,
    level_2: `신장 ${resolvedHeightCm}cm · 여리여리하고 슬림한 팔·허리 프레임에 자연스러운 C컵 실루엣을 갖춘 K-패션 슬렌더 모델 체형`,
    level_3: `신장 ${resolvedHeightCm}cm · 통통한 살집 없이 날씬한 허리와 탄력 있는 풀 C컵 바스트·매끈한 골반 밸런스의 슬림 스탠다드 체형`,
    level_4: `신장 ${resolvedHeightCm}cm · 팔·복부·허리는 슬렌더처럼 군살 없이 잘록하면서 입체적인 풀 D컵 바스트와 탄탄한 골반 라인이 살아있는 세미 글래머 체형`,
    level_5: `신장 ${resolvedHeightCm}cm · 통통한 살집이나 두꺼운 허리 없이 팔·복부는 탄탄하고 허리는 한 줌으로 잘록하면서, 풍성한 풀 E컵 바스트와 탄력 있는 골반 라인이 돋보이는 핫걸 스트릿 글래머 체형`
  };

  const femaleHairByArchetype =
    bodyLevel === 'level_5'
      ? [
          '가슴 정면 의류 디자인을 가리지 않도록 양쪽 어깨 뒤로 넘긴 슬릭 스트레이트 또는 내추럴 레이어드 롱헤어',
          '목선과 쇄골이 시원하게 드러나는 힙한 하이 포니테일(턱선 옆 자연스러운 잔머리 포함)',
          '집게핀(Claw clip)으로 무심하고 시크하게 올려 묶은 스트릿 업스타일'
        ]
      : {
          modern_classic_tailored: [
            '어깨 뒤로 차분하게 넘긴 내추럴 스트레이트/C컬 롱·미디엄 헤어',
            '목선이 깔끔하게 보이는 단정하고 세련된 로우 포니테일/집게핀 반묶음',
            '턱선~쇄골 기장의 깔끔한 내추럴 태슬/레이어드 단발'
          ],
          feminine_classic: [
            '어깨 뒤로 부드럽게 넘긴 내추럴 S컬/C컬 레이어드 헤어',
            '우아하고 자연스러운 반묶음/로우번 헤어'
          ],
          blokecore_sporty: [
            '핀터레스트 블로코어 감성의 양갈래 로우 브레이드(땋은 머리, 어깨 뒤쪽으로 차분히 넘겨 가슴 로고 비가림) 또는 경쾌한 포니테일',
            '가볍게 층을 낸 트렌디 중단발/장발 레이어드 허쉬컷(어깨 뒤로 배치)',
            '집게핀으로 무심하게 올려 묶은 힙한 내추럴 번 헤어'
          ],
          gorpcore_workwear: [
            '아우터 하이넥/카라가 잘 보이도록 묶어 올린 내추럴 집게핀 업스타일/로우번',
            '시크한 턱선~쇄골 기장 태슬 단발',
            '어깨 뒤로 넘긴 내추럴 레이어드 허쉬/스트레이트 롱헤어'
          ],
          street_oversized_hiphop: [
            '시크하고 힙한 스트릿 무드의 슬릭 스트레이트 롱헤어(가슴 로고·프린팅을 절대 가리지 않게 양쪽 어깨 뒤로 넘김)',
            '가볍고 트렌디한 레이어드 허쉬컷/태슬 칼단발(목선·어깨 라인이 깔끔히 보이게 정돈)',
            '집게핀(Claw clip)으로 무심하게 올려 묶고 자연스러운 옆 잔머리를 내린 스트릿 업스타일'
          ]
        }[archetype] || ['어깨 뒤로 자연스럽게 넘긴 슬릭 레이어드 롱헤어'];

  const pickedFemaleHair = pickRandom(femaleHairByArchetype);
  const lipNote =
    bodyLevel === 'level_5'
      ? '과장된 성형/플라스틱 광택 없이 시크한 로즈·누드 브라운 톤 립이 자연스럽게 올라간'
      : '인위적인 오버립이나 뷰티 필터 광택 없이 자연스러운 생기 혈색(MLBB 로즈/누드 코랄)이 감도는';

  return {
    normalizedAge,
    bodyDesc: femaleBodyByLevel[bodyLevel] || femaleBodyByLevel.level_2,
    lowerFaceDesc: `${lipNote} 매력적인 ${ageText} 여성 모델의 갸름한 정면 턱선과 자연스러운 목선 (${naturalSkinNote})`,
    hairRule: `- **헤어스타일 (의류 가림 방지 필수)**: ${pickedHairColor} 톤의 **${pickedFemaleHair}**로 연출하되, 실제 사람의 자연스러운 잔머리 결을 살리고 **머리카락이 가슴 정면의 로고·프린팅·포켓·지퍼 라인을 절대 덮지 않도록 어깨 뒤쪽으로 흘러내리게** 배치하세요. (불필요하고 과한 주얼리·화려한 네일아트는 배제)`
  };
}

/**
 * [지퍼/단추 오픈 & 클로즈 양방향 무이질감 물리 렌더링 + 카테고리·컬러 조화 이너웨어 매칭]
 */
function resolveZipperAndInnerStylingRule(
  productMeta = {},
  resolvedGender = '남성',
  isFemaleWearingMensGarment = false,
  zipperStyleOption = 'auto',
  bodyType = 'level_2',
  fitInfo = null,
  archetypeInfo = {},
  colorHarmony = {}
) {
  const isZipOrOuter = checkIsOpenableGarment(productMeta);
  const isFemale = resolvedGender === '여성';
  const bodyLevel = normalizeBodyTypeLevel(bodyType);
  const archetype = archetypeInfo.archetype || 'street_oversized_hiphop';
  const innerColorTone = colorHarmony.preferredInnerToneDesc || '소프트 오프화이트 또는 솔리드 블랙 무지';

  let pickedInner = {
    label: '소프트 오프화이트 무지 크루넥 티셔츠',
    desc: `${innerColorTone} 톤의 **로고·그래픽·무늬가 전혀 없는 깔끔한 '무지 코튼 크루넥 티셔츠(Clean solid unbranded crew-neck cotton T-shirt, slightly recessed in natural shadow)'**`
  };

  if (isFemale && (bodyLevel === 'level_5' || archetype === 'street_oversized_hiphop' || archetype === 'blokecore_sporty')) {
    const streetFemaleInners = [
      {
        label: '오프화이트 무지 슬림 골지 크롭/스탠다드 탑',
        desc: `${innerColorTone} 톤의 **로고 없는 매트한 '무지 슬림핏 잔골지 크루넥/유넥 이너 탑(Clean solid matte ribbed inner top creating trendy street contrast under the outer garment)'**`
      },
      {
        label: '소프트 화이트/블랙 무지 코튼 베이비티 이너',
        desc: `${innerColorTone} 톤의 **군더더기 없는 무지 '슬림 코튼 크루넥 이너 티셔츠(Clean unbranded fitted cotton crew-neck inner tee)'**`
      }
    ];
    pickedInner = pickRandom(streetFemaleInners);
  } else if (archetype === 'modern_classic_tailored' || archetype === 'feminine_classic') {
    pickedInner = {
      label: '크림 아이보리/화이트 미니멀 무지 티셔츠',
      desc: `${innerColorTone} 톤의 **단정하고 고급스러운 무지 '크루넥 코튼/파인니트 이너 티셔츠(Clean minimalist solid crew-neck inner tee with zero graphics)'**`
    };
  }

  const normalizedZipOpt = String(zipperStyleOption || 'auto').trim().toLowerCase();
  const combinedZipMetaText = `${productMeta.category || ''} ${productMeta.productName || ''} ${productMeta.description || ''} ${productMeta.marketDescription || ''}`;
  const isTwoWayExplicit = /(2\s*-?\s*way|투\s*웨이)/i.test(combinedZipMetaText);

  const singleWayZipperGuard = !isTwoWayExplicit
    ? ' (일반 1-Way 지퍼이므로 잠근 구간 아래쪽 밑단 시보리가 역브이 ㅅ자 모양으로 갈라지는 가짜 2-Way 현상 절대 금지!)'
    : '';

  const buildSeamlessOpenRule = () => ({
    isZipOrOuter: true,
    appliedZipperState: 'open',
    appliedZipperSubMode: 'natural_open',
    appliedInnerLabel: pickedInner.label,
    ruleText: `
- **[지퍼/단추 오픈 착용 — 실제 의류 이질감 제로 3중 물리 규칙 (SEAMLESS OPEN-FRONT PHYSICS)]**:
  1. **원본 정면 원단 유지 & 가짜 안감 창조 금지 (No Lapel Flip / No Invented Lining)**: 첨부된 원본 사진에서 지퍼나 단추가 잠겨 있더라도 이번에는 맨 아래까지 자연스럽게 풀어 오픈 착용하되, **좌우 앞판을 가슴 양옆으로 확 젖히거나 바깥으로 뒤집어 원본 사진에 없는 체크/배색 안감이나 가짜 택을 절대 지어내지 마세요!** 원본 사진의 정면 원단 면·좌우 포켓·가슴 로고·원본 지퍼 이빨(또는 단추 간격)이 그대로 정면을 향한 채 **앞중심 지퍼/단추 라인만 좌우 6~10cm 간격으로 차분하게 수직 분리**되어 툭 떨어지게 그리세요.
  2. **열린 앞판-이너 경계 입체 겹침 그림자 (Natural Garment-Overlap Shadow)**: 종이를 오려 붙인 듯한 합성 이질감이 나지 않도록, **열린 아우터 좌우 앞판 가장자리 두께가 그 안쪽 이너 티셔츠 표면 위에 부드럽고 미세한 실제 생활 겹침 그림자(Soft contact shadow / ambient occlusion)를 자연스럽게 드리우게** 표현하세요.
  3. **주인공 의류를 받쳐주는 차분한 이너 동화**: 열린 6~10cm 중앙 틈 사이로 보이는 이너는 혼자 형광빛으로 밝게 들뜨지 않고 공간 조명에 맞춰 반 톤 차분하게 안쪽으로 들어간 ${pickedInner.desc}로 자연스럽게 받쳐 입히세요.`
  });

  const buildClosedOrHalfZipRule = (isExplicitClosed = false) => {
    const pickFullClosed = Math.random() < 0.55;
    if (pickFullClosed) {
      return {
        isZipOrOuter: true,
        appliedZipperState: 'closed',
        appliedZipperSubMode: 'full_top_closed',
        appliedInnerLabel: pickedInner.label,
        ruleText: `
- **[지퍼/단추 클로즈드 착용 — 원본 잠김 형태 100% 보존]**: 맨 아래 밑단 시보리 끝부터 상단 네크라인까지 원본 의류의 지퍼(또는 앞단추)를 벌어짐 없이 깔끔하게 잠근 상태로 착용하여 원본 의류의 정면 핏·로고·포켓 대칭이 100% 그대로 보이게 연출하세요.${singleWayZipperGuard}`
      };
    }
    return {
      isZipOrOuter: true,
      appliedZipperState: isExplicitClosed ? 'closed' : 'half_open',
      appliedZipperSubMode: 'mid_chest_closed',
      appliedInnerLabel: pickedInner.label,
      ruleText: `
- **[1-Way 세미 클로즈드(상단 목 여유 잠금) 착용]**: **맨 아래 밑단 시보리 끝부터 배·가슴 중상단까지는 좌우 지퍼(또는 단추)를 100% 빈틈없이 맞물려 잠그고**, 목 아래 상단 네크라인만 5~8cm 가볍게 열어 답답하지 않은 실착 느낌을 살리세요.${singleWayZipperGuard} 살짝 열린 목선 안쪽으로는 ${pickedInner.desc}가 은은한 안쪽 그림자와 함께 살짝만 보이게 하세요.`
    };
  };

  if (isZipOrOuter && normalizedZipOpt === 'open') {
    return buildSeamlessOpenRule();
  }
  if (isZipOrOuter && normalizedZipOpt === 'closed') {
    return buildClosedOrHalfZipRule(true);
  }
  if (isZipOrOuter) {
    const openProb = isFemale && bodyLevel === 'level_5' ? 0.58 : 0.50;
    return Math.random() < openProb ? buildSeamlessOpenRule() : buildClosedOrHalfZipRule(false);
  }

  return {
    isZipOrOuter: false,
    appliedZipperState: 'none',
    appliedZipperSubMode: 'pullover',
    appliedInnerLabel: '',
    ruleText: `- **[풀오버 상의 원형 보존 착용]**: 앞지퍼나 전체 단추로 여닫는 아우터가 아니므로 원본 사진의 네크라인과 앞판 형태 그대로 단독 착용하세요.`
  };
}

/**
 * [트렌디 오버핏 스트릿 · 블로코어 · 모던 클래식 맞춤 하의 매칭기 (스키니·레깅스 원천 배제)]
 * - 왜 전면 개편했는가:
 *   1) 기존 Lv.5 및 일부 아키타입에 남아 있던 '레깅스·요가팬츠·슬림 부츠컷'을 100% 제거했습니다.
 *   2) 핀터레스트 '여자 스트릿룩' 및 요즘 오픈마켓(후르츠패밀리·번개장터·차란) MZ 트렌드에 맞춰
 *      배기 와이드 워싱 데님, 올리브/베이지 와이드 카고, 나일론 파라슈트 벌룬 팬츠, 무릎 기장 와이드 버뮤다 조츠(Jorts),
 *      블로코어 로우~미드라이즈 플리츠 미니스커트를 주력으로 매칭합니다.
 *   3) 단, 제품이 클래식(블레이저·코트·케이블니트·옥스포드셔츠 등)일 때는 과한 힙합 카고 대신
 *      투턱 와이드 테일러드 슬랙스·생지 릴랙스드 스트레이트 데님·와이드 치노로 품격 있게 매칭합니다.
 */
function resolveHarmoniousBottomsByArchetype(
  resolvedGender = '남성',
  productMeta = {},
  fitInfo = null,
  bodyType = 'level_2',
  archetypeInfo = {},
  colorHarmony = {}
) {
  const isFemale = resolvedGender === '여성';
  const bodyLevel = normalizeBodyTypeLevel(bodyType);
  const { archetype, conceptLabel, isDenimTop, isLightSummerTop } = archetypeInfo;
  const paletteHint =
    colorHarmony.preferredBottomPaletteDesc || '빈티지 중청·흑청 데님, 올리브 카키, 스톤 베이지, 오프화이트, 차콜 중 상의와 조화로운 톤';

  // 전 체형·전 아키타입 공통: 스키니진·레깅스·구식 발목 쫄바지 원천 차단 락
  const antiSkinnyGuard =
    '**[하의 핏 절대 금지 — NO SKINNY / NO LEGGINGS]**: 다리에 딱 달라붙는 스키니진(Skinny jeans), 레깅스·요가팬츠·제깅스(Tight leggings/yoga pants), 허벅지·종아리가 조이는 구식 슬림 테이퍼드/조거 바지, 돌핀팬츠는 절대 금지합니다! 골반 아래 허벅지부터 무릎까지 통이 넉넉하고 힙하게 툭 떨어지는 와이드·배기 실루엣(또는 플리츠/카고 스커트·와이드 버뮤다)으로만 표현하세요.';

  const buildHemNote = (shortLabel) =>
    fitInfo?.isHipCoveringLength
      ? `상의가 '${fitInfo.hemlineLandmarkDesc}'까지 내려오는 루즈 기장이므로 밑단을 억지로 허리 위로 걷어 올리지 말고, 내려온 밑단 아래로 **${shortLabel}**의 넉넉한 와이드 통이 무릎선 근처까지 자연스럽게 이어져 보이게 하세요.`
      : `상의 밑단('${fitInfo?.hemlineLandmarkDesc || '골반선'}') 아래로 **${shortLabel}**의 여유로운 와이드 원단 드레이프와 핏 볼륨감이 무릎선 근처까지 확실히 보이게 하세요.`;

  // 1) 데님 상의(청자켓/데님셔츠) 전용 — 어색한 청청 충돌 방지 + 스트릿/클래식 분기
  if (isDenimTop) {
    const isClassicDenimMood = archetype === 'modern_classic_tailored' || archetype === 'feminine_classic';
    const denimAvoidPool = isClassicDenimMood
      ? isFemale
        ? [
            { shortLabel: '크림 아이보리 투턱 와이드 슬랙스', desc: '데님 상의와 세련되게 어울리는 **크림 아이보리(에크루) 투턱 와이드 테일러드 슬랙스(2-tuck wide-leg tailored trousers)**' },
            { shortLabel: '샌드 베이지 원턱 와이드 코튼 치노 팬츠', desc: '클래식한 무드의 **샌드 베이지 원턱 와이드 코튼 치노 팬츠**' },
            { shortLabel: '차콜 그레이 테일러드 플리츠 스커트', desc: '단정하고 감각적인 **차콜 그레이 테일러드 플리츠 스커트**' }
          ]
        : [
            { shortLabel: '크림 에크루 원턱 와이드 코튼 치노 팬츠', desc: '데님 상의와 정석으로 어울리는 **크림 아이보리(에크루) 원턱 와이드 코튼 치노 트라우저**' },
            { shortLabel: '차콜 그레이 투턱 와이드 슬랙스', desc: '깔끔하게 떨어지는 **다크 차콜 투턱 와이드 테일러드 슬랙스**' },
            { shortLabel: '샌드 베이지 와이드 코튼 팬츠', desc: '여유로운 실루엣의 **샌드 베이지 와이드 코튼 트라우저**' }
          ]
      : isFemale
      ? [
          { shortLabel: '올리브 카키 슈퍼와이드 카고 팬츠', desc: '핀터레스트 스트릿 감성처럼 데님 상의와 힙하게 어울리는 **올리브 카키 와이드 멀티포켓 카고 팬츠(Wide-leg baggy utility cargo pants in muted olive khaki)**' },
          { shortLabel: '스톤 베이지 나일론 파라슈트 벌룬 팬츠', desc: '청청 충돌 없이 스트릿 볼륨감을 살려주는 **스톤 베이지/오프화이트 나일론 와이드 파라슈트 팬츠(Wide nylon parachute balloon pants)**' },
          { shortLabel: '차콜 그레이 로우~미드라이즈 플리츠 미니스커트', desc: '데님 아우터와 경쾌한 스트릿 비율을 만드는 **차콜 그레이 플리츠 미니스커트**' },
          { shortLabel: '헤더 그레이/오프화이트 헤비웨이트 배기 스웨트팬츠', desc: '무심하고 힙한 스트릿 무드의 **오프화이트 또는 헤더 그레이 와이드 배기 스웨트팬츠**' }
        ]
      : [
          { shortLabel: '올리브 카키 투턱 와이드 카고/퍼티그 팬츠', desc: '청자켓·데님 상의와 힙하게 매치되는 **올리브 카키 투턱 와이드 밀리터리 카고/퍼티그 팬츠**' },
          { shortLabel: '크림 에크루 와이드 더블니 카펜터 팬츠', desc: '스트릿·워크 감성이 살아있는 **크림 아이보리(에크루) 와이드 배기 카펜터 코튼 팬츠**' },
          { shortLabel: '매트 차콜 나일론 와이드 파라슈트 팬츠', desc: '트렌디한 벌룬 실루엣의 **매트 차콜/스톤 그레이 와이드 파라슈트 팬츠**' }
        ];
    const picked = pickRandom(denimAvoidPool);
    return {
      pickedBottomShortLabel: picked.shortLabel,
      ruleText: `- **하의 코디 (${conceptLabel} · 청청 충돌 방지)**: 상의가 데님 계열이므로 파란 청바지를 피하고 ${picked.desc}를 매치하세요. ${buildHemNote(picked.shortLabel)}\n- ${antiSkinnyGuard}`
    };
  }

  // 2) 남성 아키타입별 트렌디 하의 풀 (스트릿 배기/카고/블로코어 중심 + 모던 클래식 분기)
  if (!isFemale) {
    const malePools = {
      modern_classic_tailored: [
        { shortLabel: '투턱 와이드 테일러드 울 슬랙스', desc: `클래식 상의의 품격을 살려주면서 트렌디하게 툭 떨어지는 **차콜/블랙/딥브라운 투턱(2-Tuck) 세미와이드~와이드 테일러드 슬랙스** (${paletteHint})` },
        { shortLabel: '다크 인디고(생지) 릴랙스드 와이드 스트레이트 데님', desc: `군더더기 없이 깔끔하고 여유로운 통의 **다크 인디고(생지) 또는 중청 릴랙스드 와이드 스트레이트 데님 팬츠**` },
        { shortLabel: '샌드 베이지/크림 원턱 와이드 코튼 치노', desc: `시티보이·프레피 감성의 **샌드 베이지 또는 크림 아이보리 원턱 와이드 코튼 치노 트라우저**` }
      ],
      blokecore_sporty: [
        { shortLabel: '빈티지 연청/중청 와이드 배기 데님 진', desc: `풋볼 져지·트랙탑과 가장 힙한 블로코어 무드를 내는 **빈티지 워싱 연청/중청 루즈 배기 와이드 데님 팬츠(Wide-leg baggy vintage washed jeans)**` },
        { shortLabel: '나일론 와이드 트랙/파라슈트 팬츠', desc: `블로코어·스포티 스트릿 정석인 **매트 블랙/차콜 나일론 와이드 파라슈트 트랙 팬츠**` },
        { shortLabel: '무릎 아래 와이드 데님 버뮤다 조츠(Jorts)', desc: `트렌디한 스트릿 블로코어 감성의 **무릎을 살짝 덮는 통 넓은 빈티지 워싱 데님 버뮤다 팬츠(Wide baggy denim jorts)**` },
        { shortLabel: '헤더 그레이 헤비웨이트 배기 스웨트팬츠', desc: `여유로운 통으로 툭 떨어지는 **헤더 그레이/오트밀 헤비웨이트 와이드 배기 스웨트팬츠**` }
      ],
      gorpcore_workwear: [
        { shortLabel: '올리브/차콜 투턱 와이드 카고 팬츠', desc: `아웃도어·워크 상의와 가장 힙하게 어울리는 **올리브 카키/차콜/스톤 베이지 투턱 와이드 멀티포켓 카고 팬츠**` },
        { shortLabel: '나일론 파라슈트 벌룬 와이드 팬츠', desc: `고프코어 스트릿 실루엣의 **매트 차콜/스톤 그레이 나일론 파라슈트 벌룬 팬츠**` },
        { shortLabel: '빈티지 워싱 와이드 배기 카펜터 데님 진', desc: `묵직한 워크·스트릿 감성의 **빈티지 중청/워싱 블랙 와이드 배기 데님 팬츠**` }
      ],
      street_oversized_hiphop: [
        { shortLabel: '빈티지 머드/캣워싱 와이드 배기 데님 진', desc: `요즘 스트릿·힙합 트렌드 정석인 **통이 넉넉하고 루즈하게 떨어지는 빈티지 머드워싱/연청/중청/흑청 와이드 배기 데님 팬츠(Oversized baggy wide-leg vintage denim jeans)** (${paletteHint})` },
        { shortLabel: '올리브 카키/스톤 베이지 슈퍼와이드 카고 팬츠', desc: `사이드 입체 건빵 포켓과 루즈한 통이 돋보이는 **올리브 카키 또는 스톤 베이지 와이드 배기 카고 팬츠**` },
        { shortLabel: '매트 차콜/오프화이트 나일론 파라슈트 와이드 팬츠', desc: `힙한 스트릿 볼륨감의 **매트 차콜, 블랙 또는 오프화이트 나일론 와이드 파라슈트 벌룬 팬츠**` },
        { shortLabel: '헤비웨이트 와이드 배기 스웨트/카펜터 팬츠', desc: `무심하고 여유로운 힙합 스트릿 핏의 **헤더 그레이 또는 워싱 차콜 헤비웨이트 와이드 배기 팬츠**` },
        ...(isLightSummerTop
          ? [{ shortLabel: '빈티지 워싱 와이드 데님/카고 버뮤다 조츠', desc: `무릎 아래로 통 넓게 떨어지는 **빈티지 워싱 와이드 데님 버뮤다 조츠(Wide baggy jorts) 또는 카고 하프팬츠**` }]
          : [])
      ]
    };
    const pickedMale = pickRandom(malePools[archetype] || malePools.street_oversized_hiphop);
    return {
      pickedBottomShortLabel: pickedMale.shortLabel,
      ruleText: `- **하의 코디 (${conceptLabel} 맞춤 트렌디 매칭)**: 상의 스타일과 색감(${paletteHint})에 힙하고 자연스럽게 어우러지는 ${pickedMale.desc}를 매치하세요. ${buildHemNote(pickedMale.shortLabel)}\n- ${antiSkinnyGuard}`
    };
  }

  // 3) 여성 Lv.5 글래머 선택 시 — 구식 레깅스/스키니 100% 폐기 & 핀터레스트 '핫걸 와이드 스트릿' 공식 적용!
  // (상체 볼륨과 잘록한 허리는 살리면서 골반 아래로 루즈한 배기 데님/파라슈트 카고/플리츠 미니스커트를 매치해 훨씬 트렌디한 대비 완성)
  if (bodyLevel === 'level_5') {
    const lv5Pools = {
      modern_classic_tailored: [
        { shortLabel: '하이~미드웨이스트 투턱 와이드 슬랙스', desc: '허리는 잘록하게 잡아주고 골반 아래로는 여유롭고 우아하게 떨어지는 **차콜/블랙/크림 투턱 와이드 테일러드 슬랙스**' },
        { shortLabel: '테일러드 H라인/플리츠 미니스커트', desc: '클래식 상의와 세련된 비율을 이루는 **차콜/블랙 테일러드 H라인 또는 플리츠 미니스커트**' }
      ],
      feminine_classic: [
        { shortLabel: '크림 아이보리/블랙 하이웨이스트 와이드 슬랙스', desc: '잘록한 허리선 아래로 길고 여유롭게 떨어지는 **크림 아이보리 또는 블랙 와이드 슬랙스**' },
        { shortLabel: '블랙/아이보리 A라인 미니스커트', desc: '세련되고 도회적인 **블랙 또는 아이보리 테일러드 A라인/H라인 미니스커트**' }
      ],
      blokecore_sporty: [
        { shortLabel: '차콜/그레이 로우~미드라이즈 플리츠 미니스커트', desc: '핀터레스트 블로코어 정석인 **차콜 그레이 또는 화이트 로우~미드라이즈 테일러드 플리츠 미니스커트**' },
        { shortLabel: '빈티지 워싱 로우~미드라이즈 와이드 배기 데님 진', desc: '잘록한 허리·골반 대비 통 넓게 툭 떨어지는 **빈티지 연청/중청 와이드 배기 데님 팬츠(Low-to-mid-rise wide baggy vintage jeans)**' },
        { shortLabel: '매트 블랙/아이보리 나일론 와이드 파라슈트 팬츠', desc: '스포티 상의와 힙한 스트릿 밸런스를 만드는 **나일론 와이드 파라슈트 트랙팬츠**' }
      ],
      gorpcore_workwear: [
        { shortLabel: '올리브 카키/스톤 베이지 와이드 파라슈트 카고 팬츠', desc: '잘록한 상체 실루엣과 힙한 볼륨 대비를 이루는 **올리브 카키 또는 스톤 베이지 와이드 나일론·코튼 카고 팬츠**' },
        { shortLabel: '빈티지 워싱 로우~미드라이즈 와이드 배기 데님 진', desc: '스트릿 감성이 살아있는 **중청/흑청 와이드 배기 데님 팬츠**' }
      ],
      street_oversized_hiphop: [
        { shortLabel: '빈티지 머드워싱 로우~미드라이즈 와이드 배기 데님 진', desc: '핀터레스트 여자 스트릿룩 핵심 공식인, 허리·골반은 슬림하게 걸치면서 허벅지부터 통 넓게 툭 떨어지는 **빈티지 머드워싱/중청/흑청 와이드 배기 데님 팬츠(Low-to-mid-rise wide-leg baggy vintage denim jeans)**' },
        { shortLabel: '올리브 카키/베이지 슈퍼와이드 카고·파라슈트 팬츠', desc: '잘록한 허리 아래로 힙한 볼륨감을 주는 **올리브 카키 또는 스톤 베이지 와이드 카고/파라슈트 팬츠**' },
        { shortLabel: '차콜/블랙 로우라이즈 플리츠 미니스커트', desc: '트렌디한 Y2K·스트릿 무드의 **차콜 그레이/블랙 플리츠 미니스커트**' }
      ]
    };
    const pickedLv5 = pickRandom(lv5Pools[archetype] || lv5Pools.street_oversized_hiphop);
    return {
      pickedBottomShortLabel: pickedLv5.shortLabel,
      ruleText: `- **하의 코디 (${conceptLabel} · 핫걸 와이드 스트릿 조화)**: 구식 레깅스·스키니진 대신, 잘록한 허리 대비 골반 아래로 힙하고 여유롭게 떨어지는 ${pickedLv5.desc}를 매치하세요. ${buildHemNote(pickedLv5.shortLabel)}\n- ${antiSkinnyGuard}`
    };
  }

  // 4) 여성 Lv.1 ~ Lv.4 아키타입별 핀터레스트 '여자 스트릿룩' & 모던 클래식 하의 풀
  const femalePools = {
    modern_classic_tailored: [
      { shortLabel: '투턱 와이드 테일러드 슬랙스', desc: `클래식·프레피 상의와 세련되게 어우러지는 **차콜/크림 베이지/블랙 투턱(2-Tuck) 와이드 테일러드 슬랙스** (${paletteHint})` },
      { shortLabel: '중청/생지 릴랙스드 와이드 스트레이트 데님 팬츠', desc: '구식 스키니가 아닌 여유롭고 곧게 뻗는 **다크 인디고(생지)/중청 릴랙스드 와이드 스트레이트 데님 진**' },
      { shortLabel: '차콜/네이비 테일러드 플리츠 스커트', desc: '단정하고 감각적인 **차콜 그레이 또는 네이비 테일러드 플리츠 미디/미니스커트**' },
      { shortLabel: '샌드 베이지 원턱 와이드 코튼 치노 팬츠', desc: '29CM·시티보이 감성의 **샌드 베이지/아이보리 원턱 와이드 코튼 치노 트라우저**' }
    ],
    feminine_classic: [
      { shortLabel: '크림 아이보리/웜베이지 투턱 와이드 슬랙스', desc: '우아하고 여유롭게 흐르는 **크림 아이보리/웜베이지 투턱 와이드 슬랙스**' },
      { shortLabel: '아이보리/블랙 롱 플리츠·A라인 스커트', desc: '부드럽고 세련된 실루엣의 **아이보리 또는 블랙 A라인/플리츠 미디·롱 스커트**' },
      { shortLabel: '중청 릴랙스드 와이드 스트레이트 데님 진', desc: '페미닌 상의를 경쾌하고 세련되게 중화하는 **중청 릴랙스드 와이드 데님 팬츠**' }
    ],
    blokecore_sporty: [
      { shortLabel: '차콜/그레이 플리츠 미니스커트', desc: '핀터레스트 블로코어(Blokecore) 대표 코디인 **차콜 그레이 또는 다크 네이비 로우~미드라이즈 테일러드 플리츠 미니스커트**' },
      { shortLabel: '빈티지 연청/중청 와이드 배기 데님 팬츠', desc: '스포티 져지·트랙탑과 가장 쿨하게 어울리는 **빈티지 워싱 연청/중청 루즈 배기 와이드 데님 진(Wide baggy vintage jeans)**' },
      { shortLabel: '나일론 와이드 파라슈트 트랙팬츠', desc: '힙한 스트릿 애슬레저 감성의 **매트 블랙/라이트 그레이/아이보리 나일론 와이드 파라슈트 트랙팬츠**' },
      { shortLabel: '빈티지 데님 와이드 버뮤다 조츠(Jorts)', desc: '보이시하고 힙한 블로코어 스트릿 무드의 **무릎 기장 와이드 워싱 데님 버뮤다 팬츠**' }
    ],
    gorpcore_workwear: [
      { shortLabel: '올리브 카키/스톤 베이지 와이드 카고·파라슈트 팬츠', desc: '핀터레스트 스트릿 보드처럼 아우터·워크 상의와 가장 힙하게 어울리는 **올리브 카키/스톤 베이지 나일론·코튼 슈퍼와이드 카고/파라슈트 팬츠**' },
      { shortLabel: '빈티지 머드워싱 와이드 배기 데님 진', desc: '빈티지 워크·아웃도어 무드를 쿨하게 살려주는 **중청/흑청 와이드 배기 데님 팬츠**' },
      { shortLabel: '올리브/차콜 유틸리티 카고 미디·롱 스커트', desc: '트렌디한 고프코어 스트릿 감성의 **올리브 카키 또는 차콜 나일론/코튼 카고 파라슈트 스커트**' },
      { shortLabel: '베이지 와이드 카고 버뮤다 팬츠', desc: '여유로운 A라인 통의 **샌드 베이지 와이드 카고 버뮤다 팬츠**' }
    ],
    street_oversized_hiphop: [
      { shortLabel: '빈티지 머드/캣워싱 와이드 배기 데님 진', desc: `핀터레스트 '여자 스트릿룩' 정석인 **통이 넉넉하게 툭 떨어지는 빈티지 머드워싱/연청/중청/페이디드 흑청 와이드 배기 데님 팬츠(Baggy wide-leg vintage washed denim jeans)** (${paletteHint})` },
      { shortLabel: '올리브 카키/스톤 베이지 와이드 카고 팬츠', desc: '입체 건빵 포켓과 루즈한 배기 통이 돋보이는 **올리브 카키 또는 스톤 베이지 와이드 스트릿 카고 팬츠**' },
      { shortLabel: '라이트 그레이/오프화이트 나일론 파라슈트 벌룬 팬츠', desc: '바스락거리는 나일론 질감과 풍성한 무릎 턱 볼륨이 매력적인 **라이트 그레이/오프화이트/차콜 와이드 파라슈트 팬츠**' },
      { shortLabel: '빈티지 워싱 와이드 데님 버뮤다 조츠(Jorts)', desc: '무릎선 근처까지 여유롭고 넓게 떨어지는 **빈티지 중청/연청 와이드 데님 버뮤다 팬츠(Wide-leg denim bermuda jorts)**' },
      { shortLabel: '오프화이트/헤더 그레이 헤비웨이트 배기 스웨트팬츠', desc: '무심하고 힙한 꾸안꾸 스트릿 무드의 **화이트/헤더 그레이/차콜 와이드 배기 스웨트팬츠**' },
      { shortLabel: '차콜/올리브 유틸리티 카고·플리츠 스커트', desc: '스트릿 상의와 감각적인 믹스매치를 이루는 **올리브 카고 미디스커트 또는 차콜 로우라이즈 플리츠 미니스커트**' }
    ]
  };

  const pickedFemale = pickRandom(femalePools[archetype] || femalePools.street_oversized_hiphop);

  return {
    pickedBottomShortLabel: pickedFemale.shortLabel,
    ruleText: `- **하의 코디 (${conceptLabel} 맞춤 트렌디 스트릿/클래식 매칭)**: 상의 스타일에 맞춰 ${pickedFemale.desc}를 착용시키세요. ${buildHemNote(pickedFemale.shortLabel)}\n- ${antiSkinnyGuard}`
  };
}

/**
 * [해부학 무결성 2팔 슬롯 포즈 매트릭스 & 정면 대칭 하관 기하학 엔진]
 * - 왜 전면 재설계했는가:
 *   1) '팔 3개(허리 손 1 + 주머니 손 2)' 원인 제거:
 *      기존 문장의 '~하거나(OR)' 선택형 서술을 100% 폐기하고, 모든 포즈마다 [왼팔 단일 위치] + [오른팔 단일 위치] + [비어 있는 주머니 명시]를
 *      1:1 확정 슬롯으로 지정하여 여분 팔·손 합성을 물리적으로 차단합니다.
 *   2) '고개 45도 측면 먼 산 응시' 원인 제거:
 *      눈 위가 크롭된 구도에서 몸통을 20~25도 사선으로 강제하면 턱선도 45도 옆으로 돌아가므로,
 *      자연스러운 정면 기반 체중 이동 스탠스(0~10도)를 주력으로 삼고 좌·우 턱선 대칭 및 인중·입술 수직 정중앙 정렬을 긍정 기하학으로 명시합니다.
 *   3) 포즈 다양성 지원:
 *      UI에서 'auto' | 'calm_lookbook' | 'candid_snap' | 'relaxed_pocket' | 'trendy_street' 선택 및 거울 셀카 구도를 모두 지원합니다.
 */
function resolveAnatomicalTwoArmPose({
  rawFraming = 'neck_down',
  poseOption = 'auto',
  isOutdoor = false,
  resolvedGender = '남성',
  lowerFaceDesc = '',
  bodyType = 'level_2',
  pickedBottomShortLabel = '와이드 데님 팬츠',
  fitInfo = null,
  archetypeInfo = {}
}) {
  const isFemale = resolvedGender === '여성';
  const bodyLevel = normalizeBodyTypeLevel(bodyType);
  const isHipCoveringLength = Boolean(fitInfo?.isHipCoveringLength);
  const hemlineLandmarkDesc = fitInfo?.hemlineLandmarkDesc || '골반 중간선';
  const archetype = archetypeInfo?.archetype || 'street_oversized_hiphop';
  const isStreetOrBlokecore =
    archetype === 'street_oversized_hiphop' || archetype === 'blokecore_sporty' || archetype === 'gorpcore_workwear';
  const effectiveMirror =
    !isOutdoor &&
    ['mirror_selfie', 'mirror', 'mirror_one_hand', 'mirror_two_hand'].includes(String(rawFraming || '').trim());

  // 긍정 기하학 기반 정면 하관 고정 규칙 ('먼 산' 등 부정어 반복으로 인한 어텐션 오염 방지)
  const symmetricFrontChinRule = `- **정면 카메라 향한 대칭 하관 구도 (0~5도 정면 고정)**: 프레임 상단은 코끝 아래~인중 근처에서 자연스럽게 크롭하여 **입술·턱선·목선(하관부)만 보이게 프레이밍**하되, 고개를 측면(45도)으로 돌리지 말고 **카메라 렌즈 정면(12시 정중앙)을 똑바로 마주 보아 좌·우 양쪽 턱선 길이가 균형 있게 대칭을 이루고 인중과 입술 중심선이 수직 정중앙을 향한 ${lowerFaceDesc}**으로 표현하세요.`;

  const twoArmAnatomyLock = `- **[인체 해부학 절대 불변 규칙 — EXACTLY 2 ARMS & 2 HANDS]**: 인체는 반드시 **왼팔 1개와 오른팔 1개(총 2개의 팔, 총 2개의 손)**만 존재합니다. 아래 지정된 좌·우 팔 위치 외에 주머니나 허리에 제3의 손·여분 소매·중복 팔을 절대 그리지 마세요.`;

  // 왜 무릎선 근처(3/4 니샷 스트릿 구도)까지 하단 범위를 확보하는가:
  // 골반 바로 아래 허벅지 상단에서 컷이 끊기면 와이드 배기 통, 카고 건빵 포켓, 버뮤다 조츠 기장, 플리츠 스커트 볼륨감이 보이지 않고
  // 답답한 정핏 바지처럼 보이기 쉬우므로, 판매 상의는 큼직하게 유지하면서도 무릎선 위~무릎 근처까지 담아 와이드 실루엣을 확실히 살립니다.
  const framingCropRule = isHipCoveringLength
    ? `- **세로 구도 범위 (3/4 니샷 스트릿 비율)**: 입술·턱선 아래부터 시작해 상의 밑단이 실제 기장 그대로 '${hemlineLandmarkDesc}'까지 내려오고, 그 아래로 매칭된 **${pickedBottomShortLabel}**의 넉넉한 와이드 통(또는 스커트/버뮤다 라인)이 **허벅지 하단~무릎선 근처(Knee-level 3/4 street framing)**까지 여유 있게 담기도록 프레이밍하세요.`
    : `- **세로 구도 범위 (3/4 니샷 스트릿 비율)**: 입술·턱선 아래부터 시작해 상의 전체(밑단: '${hemlineLandmarkDesc}')와 매칭된 **${pickedBottomShortLabel}**의 골반~무릎선 근처(Knee-level 3/4 street framing)까지 자연스럽게 담기도록 프레이밍하여, 판매 상의 디테일과 하의의 트렌디한 와이드·배기 볼륨감이 함께 살아나게 하세요.`;

  // [A] 실내 거울 셀카 구도 (한 손 파지 / 두 손 파지 명확 분리)
  if (effectiveMirror) {
    const useTwoHands =
      rawFraming === 'mirror_two_hand'
        ? true
        : rawFraming === 'mirror_one_hand'
        ? false
        : Math.random() < 0.32;

    if (useTwoHands) {
      return {
        poseMood: 'mirror_two_hand',
        poseArms: '두 손 아이폰 거울 셀카 그립',
        text: `
[3. 촬영 구도 및 포즈: 실내 거울 두 손 셀카 착샷]
${symmetricFrontChinRule}
${framingCropRule}
${twoArmAnatomyLock}
- **몸통 스탠스**: 거울 정면(0~8도)을 마주 보고 서서 한쪽 다리에만 가볍게 체중을 실어 자연스러운 실루엣을 만드세요.
- **오른팔 확정 위치**: 오른손으로 가슴 옆~쇄골 아래 높이(의류 정면 로고·핵심 디자인을 가리지 않는 위치)에서 아이폰 본체를 감싸 쥐고 거울을 촬영합니다.
- **왼팔 확정 위치**: 왼손도 오른손과 함께 동일한 아이폰 하단·측면을 자연스럽게 받쳐 쥐며 양손 거울 셀카 그립을 완성합니다.
- **빈 주머니 및 여분 손 차단 확인**: 두 손 모두 아이폰을 잡고 있으므로 착용한 상의·아우터 주머니와 바지 주머니, 허리에는 어떤 손도 가 있지 않은 완전히 빈 상태입니다.`
      };
    }

    const mirrorOneHandPool = isFemale
      ? [
          {
            stance: '거울 정면(약 5~8도)을 마주 보고 한쪽 발에 자연스럽게 체중을 실은 자세',
            rightArm: '오른손으로 아이폰을 턱선 아래~어깨 옆 높이(가슴 로고를 가리지 않는 위치)에 들어 거울을 촬영',
            leftArm: isHipCoveringLength
              ? '왼팔은 팔꿈치를 자연스럽게 펴서 아래로 내려 허벅지 옆에 가볍게 둠'
              : `왼손 엄지만 ${pickedBottomShortLabel} 앞주머니 입구에 가볍게 걸침`,
            emptyNote: '착용한 상의·아우터의 양쪽 주머니에는 손이 들어가지 않아 비어 있음'
          },
          {
            stance: '거울 정면(약 5~10도)을 향해 자연스럽게 서서 골반에만 살짝 리듬감을 준 자세',
            rightArm: '오른손으로 아이폰을 쇄골 옆 높이에 가볍게 들어 거울을 촬영',
            leftArm: '왼팔은 허리 뒤쪽(등 뒤)으로 깔끔하게 넘겨 가벼운 한 손 뒷짐을 짐',
            emptyNote: '상의·아우터의 양쪽 주머니와 허리 앞쪽에는 손이 전혀 없음'
          },
          {
            stance: '거울 정면(0~8도)을 똑바로 마주 보고 편안하게 선 자세',
            rightArm: '오른손으로 아이폰을 들어 거울을 촬영',
            leftArm: '왼손 끝으로 쇄골 위 목선 옆 머리카락 끝만 귀 뒤로 가볍게 살짝 넘김 (팔꿈치를 과하게 높이 들지 않음)',
            emptyNote: '상의·아우터 주머니와 하의 주머니에는 손이 들어가지 않아 비어 있음'
          },
          {
            stance: '거울 정면(약 8도)을 향해 한쪽 무릎에 힘을 살짝 뺀 자연스러운 스탠스',
            rightArm: '오른손으로 아이폰을 가슴 옆(로고 비가림 위치)에 들어 거울을 촬영',
            leftArm: '왼손 끝으로 착용한 상의 왼쪽 밑단 옆모서리를 원래 기장 위치 그대로 살며시 잡음(위로 끌어올리지 않음)',
            emptyNote: '상의·아우터 주머니는 양쪽 모두 비어 있음'
          }
        ]
      : [
          {
            stance: '거울 정면(0~8도)을 반듯하고 자연스럽게 마주 보고 선 자세',
            rightArm: '오른손으로 아이폰을 쇄골 옆 높이(가슴 로고 비가림 위치)에 가볍게 들어 거울을 촬영',
            leftArm: '왼손만 바지 왼쪽 앞주머니에 자연스럽게 살짝 찔러 넣음',
            emptyNote: '착용한 상의·아우터 자체의 양쪽 주머니는 비어 있음'
          },
          {
            stance: '거울 정면(약 5~10도)을 마주 보고 어깨 힘을 뺀 여유로운 스탠스',
            rightArm: '오른손으로 아이폰을 들어 거울을 촬영',
            leftArm: '왼팔은 팔꿈치를 자연스럽게 펴서 허벅지 옆으로 편안하게 내려둠',
            emptyNote: '상의·아우터 주머니와 바지 주머니 모두 손이 들어가지 않은 빈 상태임'
          },
          {
            stance: '거울 정면(약 8도)을 향해 한쪽 발에 체중을 실은 자연스러운 스탠스',
            rightArm: '오른손으로 아이폰을 들어 거울을 촬영',
            leftArm: '왼팔은 등 뒤(허리 뒤쪽)로 깔끔하게 넘겨 한 손 뒷짐을 짐',
            emptyNote: '상의·아우터 주머니와 바지 주머니에는 손이 없음'
          }
        ];

    const pickedMirror = pickRandom(mirrorOneHandPool);
    return {
      poseMood: 'mirror_one_hand',
      poseArms: `오른팔: ${pickedMirror.rightArm} / 왼팔: ${pickedMirror.leftArm}`,
      text: `
[3. 촬영 구도 및 포즈: 실내 거울 한 손 셀카 착샷]
${symmetricFrontChinRule}
${framingCropRule}
${twoArmAnatomyLock}
- **몸통 스탠스**: ${pickedMirror.stance}.
- **오른팔 확정 위치**: ${pickedMirror.rightArm}.
- **왼팔 확정 위치**: ${pickedMirror.leftArm}.
- **빈 주머니 확인**: ${pickedMirror.emptyNote}.`
    };
  }

  // [B] 3인칭 스냅 착샷 (남이 찍어준 구도 — 스마트폰 미등장, 4가지 무드 카테고리 지원)
  const normalizedPoseMood = String(poseOption || 'auto').trim().toLowerCase();

  const femaleSnapPoses = [
    // 1. calm_lookbook (차분한 정면 룩북)
    {
      mood: 'calm_lookbook',
      stance: '카메라 정면(0~5도)을 똑바로 마주 보고 서서 오른쪽 다리에만 자연스럽게 체중을 실은 편안한 룩북 스탠스',
      leftArm: '왼팔은 힘을 빼고 팔꿈치를 자연스럽게 펴서 왼쪽 허벅지 옆에 편안하게 내려둠',
      rightArm: isHipCoveringLength
        ? '오른손 끝으로 상의 오른쪽 밑단 옆선을 원래 기장 위치 그대로 살며시 터치함'
        : `오른손만 ${pickedBottomShortLabel} 오른쪽 앞주머니 입구에 가볍게 걸침`,
      emptyNote: '착용한 상의·아우터 자체의 양쪽 주머니는 모두 손이 들어가지 않은 빈 상태임'
    },
    {
      mood: 'calm_lookbook',
      stance: '카메라 정면(약 5~8도)을 마주 보고 어깨를 반듯하게 편 세련된 편집샵 룩북 스탠스',
      leftArm: '왼팔은 등 뒤(허리 뒤쪽)로 깔끔하게 넘겨 한 손 뒷짐을 짐',
      rightArm: '오른팔은 자연스럽게 아래로 내려 오른쪽 소매 핏과 원단 드레이프가 온전히 보이게 둠',
      emptyNote: '상의·아우터 주머니와 하의 주머니에는 어떤 손도 들어가지 않아 비어 있음'
    },
    {
      mood: 'calm_lookbook',
      stance: '카메라 정면(약 8도)을 마주 보고 한쪽 발을 반 뼘만 앞으로 내디딘 깔끔한 정면 스탠스',
      leftArm: '왼팔과 오른팔 모두 등 뒤(허리 뒤쪽)로 가볍게 모아 깔끔한 양손 뒷짐을 지어 상의 정면 디자인 전체가 100% 가림 없이 드러나게 함',
      rightArm: '(양손 모두 등 뒤 뒷짐 상태로 고정)',
      emptyNote: '앞쪽 허리나 상·하의 주머니에는 손이 전혀 보이지 않음'
    },
    // 2. candid_snap (자연스러운 일상 스냅)
    {
      mood: 'candid_snap',
      stance: '카메라 정면(0~8도)을 향해 반 보 걸어 나오는 듯 발걸음에 자연스러운 리듬감을 준 데일리 워킹 스냅 스탠스',
      leftArm: '왼손 끝으로 쇄골 위 목선 옆 머리카락을 귀 뒤로 아주 가볍게 살짝 넘김 (가슴 로고 비가림)',
      rightArm: '오른팔은 걸음 리듬에 맞춰 허벅지 옆으로 자연스럽게 내려둠',
      emptyNote: '상의·아우터의 양쪽 주머니와 허리에는 손이 없음'
    },
    {
      mood: 'candid_snap',
      stance: '카메라 정면(약 5~10도)을 자연스럽게 마주 보고 한쪽 무릎의 힘을 살짝 뺀 일상 스냅 스탠스',
      leftArm: '왼손 끝으로 왼쪽 소매 시보리 끝단(손목 부분)을 가볍게 잡는 듯 자연스러운 제스처를 취함',
      rightArm: '오른팔은 오른쪽 골반·허벅지 옆으로 자연스럽게 내려둠',
      emptyNote: '상의·아우터 주머니에는 손이 들어가지 않아 포켓 모양이 그대로 보임'
    },
    {
      mood: 'candid_snap',
      stance: '카메라 정면(0~8도)을 바라보며 상체 힘을 뺀 꾸안꾸 데일리 스탠스',
      leftArm: '왼팔은 허벅지 옆으로 편안하게 내려둠',
      rightArm: '오른손 끝으로 상의 오른쪽 칼라(또는 쇄골 옆 어깨선)를 아주 가볍게 살짝 터치함',
      emptyNote: '상의·아우터 주머니와 하의 주머니는 모두 비어 있음'
    },
    // 3. relaxed_pocket (여유로운 포켓·뒷짐)
    {
      mood: 'relaxed_pocket',
      stance: '카메라 정면(약 5~10도)을 마주 보고 한쪽 다리에 체중을 실은 여유로운 모델 스탠스',
      leftArm: isHipCoveringLength
        ? '왼손만 상의 왼쪽 사이드 포켓 입구에 가볍게 반쯤 걸침'
        : `왼손만 ${pickedBottomShortLabel} 왼쪽 앞주머니 입구에 가볍게 걸침`,
      rightArm: '오른팔은 주머니에 넣지 않고 오른쪽 허벅지 옆으로 자연스럽게 펴서 내려둠',
      emptyNote: '오른쪽 주머니와 허리 위에는 손이 없으며, 좌·우 비대칭으로 매우 자연스러운 2팔 자세임'
    },
    {
      mood: 'relaxed_pocket',
      stance: '카메라 정면(0~8도)을 똑바로 마주 보고 어깨에 힘을 뺀 쿨한 스탠스',
      leftArm: isHipCoveringLength
        ? '왼손을 상의 왼쪽 앞포켓에 가볍게 넣음'
        : `왼손 엄지를 ${pickedBottomShortLabel} 왼쪽 앞주머니 입구에 가볍게 걸침`,
      rightArm: isHipCoveringLength
        ? '오른손을 상의 오른쪽 앞포켓에 가볍게 넣음'
        : `오른손 엄지를 ${pickedBottomShortLabel} 오른쪽 앞주머니 입구에 가볍게 걸침`,
      emptyNote: '양손이 각각 좌·우 포켓 위치에 1개씩만 놓여 있으며 허리 위나 다른 곳에는 절대 추가 손이 없음'
    },
    // 4. trendy_street (트렌디 스트릿·콘트라포스토)
    {
      mood: 'trendy_street',
      stance: '몸통은 카메라 정면에서 10~12도만 살짝 리듬을 주고 한쪽 다리를 반 보 앞으로 교차하듯 디딘 세련된 스트릿 스탠스 (얼굴 하관은 정면 카메라 고정)',
      leftArm: bodyLevel === 'level_5' && !isHipCoveringLength
        ? '왼손을 잘록한 왼쪽 허리선 옆에 가볍게 얹음'
        : '왼팔은 등 뒤로 자연스럽게 넘겨 한 손 뒷짐을 짐',
      rightArm: '오른팔은 주머니에 넣지 않고 오른쪽 허벅지 옆을 따라 자연스럽게 내려둠',
      emptyNote: '상의·아우터의 양쪽 주머니는 모두 손이 들어가지 않은 빈 상태임'
    },
    {
      mood: 'trendy_street',
      stance: '뒤쪽 벽면에서 반 걸음 앞에 서서 카메라 정면(약 5~10도)을 마주 보며 한쪽 골반에 체중을 실은 콘트라포스토 스탠스',
      leftArm: '왼팔은 자연스럽게 아래로 내려 왼쪽 소매 라인을 보여줌',
      rightArm: '오른손 끝으로 목선 옆 머리카락이나 귀 아래 라인을 가볍게 터치함',
      emptyNote: '상의·아우터 주머니와 바지 주머니는 모두 비어 있음'
    }
  ];

  const maleSnapPoses = [
    // 1. calm_lookbook
    {
      mood: 'calm_lookbook',
      stance: '카메라 정면(0~6도)을 반듯하게 마주 보고 한쪽 발에만 살짝 체중을 실은 무신사·29CM 정석 룩북 스탠스',
      leftArm: '왼손만 바지 왼쪽 앞주머니에 자연스럽게 살짝 찔러 넣음',
      rightArm: '오른팔은 힘을 빼고 오른쪽 허벅지 옆으로 자연스럽게 내려 소매 기장과 핏이 그대로 보이게 함',
      emptyNote: '착용한 상의·아우터 자체의 주머니는 양쪽 모두 비어 있음'
    },
    {
      mood: 'calm_lookbook',
      stance: '카메라 정면(약 5~8도)을 똑바로 마주 보고 어깨가 깔끔하게 펴진 에디토리얼 룩북 스탠스',
      leftArm: '왼팔과 오른팔 모두 등 뒤(허리 뒤쪽)로 자연스럽게 모아 깔끔한 뒷짐을 짐',
      rightArm: '(양손 모두 등 뒤 뒷짐 상태로 상의 정면이 100% 가림 없이 노출됨)',
      emptyNote: '상의·아우터 주머니와 바지 주머니, 허리 앞쪽에는 손이 전혀 없음'
    },
    {
      mood: 'calm_lookbook',
      stance: '카메라 정면(0~5도)을 편안하게 마주 보고 두 발을 어깨너비로 자연스럽게 디딘 담백한 룩북 스탠스',
      leftArm: '왼팔은 왼쪽 몸통 옆으로 경직되지 않게 살짝 여유를 두어 자연스럽게 내림',
      rightArm: '오른손 끝으로 왼쪽 손목 시보리(또는 시계 위치)를 허리 아래 높이에서 가볍게 감싸 쥠 (가슴·배 디자인 비가림)',
      emptyNote: '상의·아우터 주머니와 바지 주머니는 모두 비어 있음'
    },
    // 2. candid_snap
    {
      mood: 'candid_snap',
      stance: '카메라 정면(0~8도)을 향해 반 보 걸어 나오며 찍힌 듯 자연스러운 데일리 워킹 스냅 스탠스',
      leftArm: '왼손은 바지 왼쪽 앞주머니에 가볍게 넣음',
      rightArm: '오른팔은 걸음 리듬에 맞춰 오른쪽 허벅지 옆에 자연스럽게 둠',
      emptyNote: '상의·아우터 주머니는 양쪽 모두 비어 있음'
    },
    {
      mood: 'candid_snap',
      stance: '카메라 정면(약 5~8도)을 바라보며 힘을 뺀 자연스러운 일상 스냅 스탠스',
      leftArm: '왼팔은 왼쪽 허벅지 옆으로 자연스럽게 내려둠',
      rightArm: '오른손 끝으로 착용한 상의의 오른쪽 옷깃(카라 옆 또는 목선 아래 끝)을 가볍게 살짝 정돈하듯 터치함 (중앙 로고 비가림)',
      emptyNote: '상의·아우터 주머니와 바지 주머니 모두 손이 들어가지 않은 빈 상태임'
    },
    // 3. relaxed_pocket
    {
      mood: 'relaxed_pocket',
      stance: '카메라 정면(약 5~10도)을 마주 보고 어깨 힘을 뺀 여유로운 스탠스',
      leftArm: '왼손을 바지 왼쪽 앞주머니에 자연스럽게 살짝 찔러 넣음',
      rightArm: '오른손을 바지 오른쪽 앞주머니에 자연스럽게 살짝 찔러 넣음',
      emptyNote: '양손 모두 바지 앞주머니에 1개씩만 위치하며, 상의·아우터 가슴/옆주머니나 허리에는 추가 손이 절대 없음'
    },
    {
      mood: 'relaxed_pocket',
      stance: '카메라 정면(약 8도)을 마주 보고 한쪽 다리에 체중을 실은 비대칭 릴랙스 스탠스',
      leftArm: '왼팔은 등 뒤(허리 뒤쪽)로 자연스럽게 넘겨 한 손 뒷짐을 짐',
      rightArm: '오른손만 바지 오른쪽 앞주머니 입구에 가볍게 걸침',
      emptyNote: '상의·아우터 자체의 주머니는 양쪽 모두 비어 있음'
    },
    // 4. trendy_street
    {
      mood: 'trendy_street',
      stance: '몸통은 정면에서 10도 내외로만 가볍게 리듬을 주고 한쪽 발을 반 보 앞으로 내밀어 선 성수·편집샵 스트릿 스탠스 (얼굴 하관은 정면 카메라 고정)',
      leftArm: '왼팔은 자연스럽게 아래로 내려 오버핏/정핏 소매 실루엣을 그대로 보여줌',
      rightArm: '오른손만 바지 오른쪽 앞주머니에 쿨하게 걸침',
      emptyNote: '상의·아우터 주머니는 양쪽 모두 비어 있음'
    },
    {
      mood: 'trendy_street',
      stance: '카메라 정면(약 5~10도)을 마주 보고 여유롭게 선 모던 스트릿 스탠스',
      leftArm: '명치·가슴 로고보다 훨씬 아래쪽인 배꼽 근처 높이에서 왼팔과 오른팔을 느슨하고 가볍게 교차해 여유로운 낮은 팔짱을 낌 (가슴 디자인 100% 노출)',
      rightArm: '(왼팔과 함께 낮은 위치에서 가볍게 교차된 상태)',
      emptyNote: '상의·아우터 주머니와 바지 주머니에는 손이 전혀 없음'
    }
  ];

  const basePool = isFemale ? femaleSnapPoses : maleSnapPoses;
  let filteredPool = basePool;
  if (normalizedPoseMood && normalizedPoseMood !== 'auto' && normalizedPoseMood !== 'random') {
    filteredPool = basePool.filter((p) => p.mood === normalizedPoseMood);
  } else if (isStreetOrBlokecore && Math.random() < 0.75) {
    // 스트릿·블로코어·고프코어 무드에서 포즈가 'auto'일 때는 경직된 차렷 룩북보다 자연스러운 스트릿/포켓/일상 스냅 비중을 우선 적용
    filteredPool = basePool.filter((p) => p.mood !== 'calm_lookbook');
  }
  const pickedPose = pickRandom(filteredPool.length > 0 ? filteredPool : basePool);

  const thirdPersonCameraNote = isOutdoor
    ? `- **야외 3인칭 촬영**: 거울이나 셀카용 스마트폰이 절대 등장하지 않는, 맞은편 1.8m 거리에서 찍어준 3인칭 야외 스냅입니다.`
    : `- **실내 3인칭 촬영**: 거울 셀카가 아니라 맞은편에서 찍어준 3인칭 스냅이므로 모델 손에 스마트폰이 들려 있지 않습니다.`;

  return {
    poseMood: pickedPose.mood,
    poseArms: `왼팔: ${pickedPose.leftArm} / 오른팔: ${pickedPose.rightArm}`,
    text: `
[3. 촬영 구도 및 포즈: 자연스러운 3인칭 실착 스냅 (${pickedPose.mood})]
${symmetricFrontChinRule}
${framingCropRule}
${twoArmAnatomyLock}
${thirdPersonCameraNote}
- **몸통 스탠스**: ${pickedPose.stance}.
- **왼팔 확정 위치**: ${pickedPose.leftArm}.
- **오른팔 확정 위치**: ${pickedPose.rightArm}.
- **빈 주머니 및 여분 손 차단 확인**: ${pickedPose.emptyNote}.`
  };
}

/**
 * [통합 AI 가상 피팅 프롬프트 빌더]
 */
function buildVirtualTryOnPrompt(options = {}, productMeta = {}) {
  const rawGender = String(options.gender || 'auto').trim();
  const resolvedGender =
    rawGender === 'female' || rawGender === '여성'
      ? '여성'
      : rawGender === 'male' || rawGender === '남성'
      ? '남성'
      : String(productMeta.gender || '남성').includes('여')
      ? '여성'
      : '남성';

  const normalizedBodyType = normalizeBodyTypeLevel(options.bodyType || 'level_2');
  const resolvedHeightCm = normalizeModelHeightCm(options.heightCm, resolvedGender);
  const rawFraming = String(options.framing || 'neck_down').trim();
  const poseOption = String(options.poseStyle || 'auto').trim();
  const bgOption = String(options.background || 'home_mirror').trim();
  const stylingMoodOption = normalizeStylingMood(options.stylingMood || 'auto');

  // 1) 의류 정밀 아키타입(오버핏 스트릿·블로코어 기본 + 클래식 자동맞춤 + 수동 오버라이드) & 상의 컬러 하모니 분석
  const archetypeInfo = classifyGarmentStyleArchetype(productMeta, stylingMoodOption);
  const colorHarmony = detectGarmentColorHarmony(productMeta);
  const fidelitySpecLine = extractGarmentVisualFidelitySpec(productMeta);

  // 2) 배경 공간 및 거울 여부 결정
  const bgScene = resolveBackgroundScene(bgOption, resolvedGender, options.ageGroup, productMeta);
  const isOutdoor = Boolean(bgScene.isOutdoor);
  const effectiveMirror =
    !isOutdoor &&
    ['mirror_selfie', 'mirror', 'mirror_one_hand', 'mirror_two_hand'].includes(rawFraming);

  // 3) 실측 치수 대비 모델 키·체형 핏 계산 (판매 상의 자체의 실제 치수 1:1 보존)
  const fitInfo = resolveGarmentSizeAndBoyfriendFitInfo(
    productMeta,
    resolvedGender,
    normalizedBodyType,
    resolvedHeightCm
  );

  // 4) 모델 체형·하관·헤어 프로필 ('스키니' 토큰 번짐 제거본)
  const modelProfile = resolveModelProfileAndStyling({
    resolvedGender,
    ageGroupKey: options.ageGroup,
    ethnicity: options.ethnicity || 'korean',
    bodyType: normalizedBodyType,
    heightCm: resolvedHeightCm,
    archetypeInfo
  });

  // 5) 지퍼/단추 오픈·클로즈 무이질감 물리 규칙 및 이너 매칭
  const zipperInfo = resolveZipperAndInnerStylingRule(
    productMeta,
    resolvedGender,
    fitInfo.isFemaleWearingMensGarment,
    options.zipperStyle || 'auto',
    normalizedBodyType,
    fitInfo,
    archetypeInfo,
    colorHarmony
  );

  // 6) 카테고리·컬러 조화 트렌디 와이드 스트릿/블로코어/클래식 하의 매칭
  const bottomInfo = resolveHarmoniousBottomsByArchetype(
    resolvedGender,
    productMeta,
    fitInfo,
    normalizedBodyType,
    archetypeInfo,
    colorHarmony
  );

  // 7) 해부학 2팔 고정 포즈 & 3/4 니샷 스트릿 구도 블록
  const poseInfo = resolveAnatomicalTwoArmPose({
    rawFraming,
    poseOption,
    isOutdoor,
    resolvedGender,
    lowerFaceDesc: modelProfile.lowerFaceDesc,
    bodyType: normalizedBodyType,
    pickedBottomShortLabel: bottomInfo.pickedBottomShortLabel,
    fitInfo,
    archetypeInfo
  });
  const poseBlock = poseInfo.text;

  // 8) 무보정 아이폰 실사 광학 & 색과학 블록
  const cameraColorBlock = buildPhotorealisticCameraAndColorBlock(isOutdoor, effectiveMirror);

  const bodyLevelTitleMap =
    resolvedGender === '여성'
      ? {
          level_1: 'Lv.1 리니어 슬렌더핏',
          level_2: 'Lv.2 슬렌더 모델핏',
          level_3: 'Lv.3 슬림 스탠다드핏',
          level_4: 'Lv.4 세미 글래머',
          level_5: 'Lv.5 글래머'
        }
      : {
          level_1: 'Lv.1 리니어 슬렌더핏',
          level_2: 'Lv.2 슬림 모델핏',
          level_3: 'Lv.3 내추럴 스탠다드핏',
          level_4: 'Lv.4 애슬레틱 세미머슬핏',
          level_5: 'Lv.5 탄탄 머슬핏'
        };
  const bodyLevelDisplayTitle = bodyLevelTitleMap[normalizedBodyType] || bodyLevelTitleMap.level_2;

  const fullPrompt = `
첨부된 원본 사진 속 실제 의류를 **키 ${resolvedHeightCm}cm · ${bodyLevelDisplayTitle} ${resolvedGender} 모델**이 **'${archetypeInfo.conceptLabel}'** 감성으로 감각적으로 착용한, AI 생성 느낌이 전혀 없는 **100% 실제 무보정 아이폰 일상 실착 사진(세로 3:4 비율)** 1장을 생성하세요.

[1. 원본 의류 1:1 절대 복제 규칙 — ABSOLUTE GARMENT CLONE LOCK (최우선 순위)]
- **원본 의류 외형 100% 보존**: 첨부된 기준 사진 속 의류의 **① 고유 색상(Hue·명도·채도 톤)과 워싱/패턴, ② 가슴·소매·목 주변의 실제 로고/자수/프린팅/패치의 정확한 위치·크기·글자·모양(원본에 없는 로고·패치 창조 절대 금지, 있는 디테일 생략/뭉개짐 금지), ③ 카라·넥라인 구조, 지퍼·단추의 재질·색상·개수·간격, 앞주머니 유무와 형태, 소매·밑단 시보리 및 배색 라인, ④ 원단 고유의 두께감과 실제 직조 결**을 변형 없이 그대로 재현하세요.${fidelitySpecLine}
- **실제 치수(${fitInfo.sizeBadgeText}) × 모델 키(${resolvedHeightCm}cm) 비례 준수 (${fitInfo.fitSummaryLabel})**:
${fitInfo.boyfriendFitRule}
${zipperInfo.ruleText}
${bottomInfo.ruleText}
${cameraColorBlock}

[4. 모델 체형 · 헤어 · 배경 공간 (${bgScene.label})]
- **모델 체형 (통통한 군살 0%)**: ${modelProfile.bodyDesc}
${modelProfile.hairRule}
- **배경 공간**: ${bgScene.desc}. 좌우 어깨·소매·상의 밑단이 프레임 끝에 잘리지 않도록 상하좌우 약간의 안전 여백(Safety margin)을 확보하세요.
${poseBlock}

[5. 최종 무결성 검증]
- 팔이 3개로 그려지거나 주머니와 허리에 중복 손이 나오는 해부학 오류, 다리에 딱 붙는 스키니진·레깅스·구식 쫄바지 하의, 고개가 45도 옆 허공으로 돌아간 측면 각도, 눈·이마가 노출되는 구도, 플라스틱 밀랍 피부나 과채도 AI 색감, 원본 옷과 다른 색상·로고·포켓 변형, 텍스트 워터마크 없이 오직 자연스러운 실사 착샷 1장만 출력하세요.`.trim();

  return {
    fullPrompt,
    resolvedGender,
    appliedBgKey: bgScene.bgKey || bgOption || 'home_mirror',
    appliedBgLabel: bgScene.label,
    isOutdoor: Boolean(bgScene.isOutdoor),
    isMirrorSelfie: Boolean(effectiveMirror),
    appliedPoseMood: poseInfo.poseMood || 'auto',
    appliedPoseArms: poseInfo.poseArms || '',
    appliedArchetypeKey: archetypeInfo.archetype || '',
    appliedZipperState: zipperInfo.appliedZipperState,
    appliedInnerLabel: zipperInfo.appliedInnerLabel,
    isZipOrOuter: zipperInfo.isZipOrOuter,
    appliedBodyType: normalizedBodyType,
    appliedHeightCm: resolvedHeightCm,
    appliedFitSummary: fitInfo.fitSummaryLabel,
    appliedBottomLabel: bottomInfo.pickedBottomShortLabel,
    appliedStylingMood: stylingMoodOption,
    appliedStylingLabel: archetypeInfo.conceptLabel,
    appliedPersonaTitle: `${archetypeInfo.conceptLabel} · ${bodyLevelDisplayTitle}`
  };
}

/**
 * [상의/아우터 전용 AI 가상 피팅 사전 검증 헬퍼]
 */
function validateTopOnlyForVirtualTryOn(productMeta = {}) {
  const cat = String(productMeta.category || '').trim();
  const title = String(productMeta.productName || '').trim();

  if (cat) {
    if (
      /^(하의|바지|팬츠|스커트|치마|원피스|투피스|점프수트)/.test(cat) ||
      /하의\s*>|데님\/청바지|면바지|치노팬츠|슬랙스|트레이닝팬츠|스웨트팬츠|반바지|쇼츠|스커트|치마|원피스\s*>/.test(cat)
    ) {
      return {
        allowed: false,
        reasonType: 'bottom',
        error:
          '⚠️ 하의(바지·청바지·슬랙스·스커트 등) 상품은 실제 핏 왜곡 방지를 위해 AI 피팅 생성이 제한됩니다. (상의/아우터만 생성 가능)'
      };
    }

    if (
      /^(신발|슈즈|운동화|스니커즈|구두|부츠|샌들|가방|모자|액세서리|악세사리|잡화|지갑|벨트|시계|안경)/.test(cat) ||
      /(신발|가방|모자|액세서리)\s*>|스니커즈|운동화|구두|로퍼|부츠|워커|샌들|슬리퍼|백팩|크로스백|숄더백|토트백|에코백|클러치|파우치|목걸이|팔찌|반지|안경|선글라스|지갑|벨트|넥타이|볼캡|비니|버킷햇/.test(
        cat
      )
    ) {
      return {
        allowed: false,
        reasonType: 'accessory',
        error:
          '⚠️ 신발·가방·모자·벨트·액세서리 등 잡화 상품은 AI 피팅 생성이 제한됩니다. (상의/아우터만 생성 가능)'
      };
    }
  }

  const hasExplicitTopWord =
    /(티셔츠|반팔티|긴팔티|맨투맨|스웨트셔츠|후드티|후드집업|집업|트랙탑|져지|저지|자켓|재킷|점퍼|패딩|푸퍼|코트|가디건|카디건|바람막이|윈드브레이커|아노락|조끼|베스트|블루종|야상|플리스|뽀글이|셔츠|남방|블라우스|폴로티|카라티|니트|스웨터|나시|슬리브리스|크롭탑|탱크탑)/.test(
      title
    );

  if (!hasExplicitTopWord && title) {
    if (
      /(청바지|데님\s*팬츠|면바지|치노\s*팬츠|슬랙스|반바지|쇼츠|숏팬츠|카고\s*팬츠|조거\s*팬츠|트레이닝\s*팬츠|스웨트\s*팬츠|추리닝\s*바지|레깅스|스커트|치마|원피스|점프수트|멜빵바지|오버올|\b바지\b|\b팬츠\b)/i.test(
        title
      )
    ) {
      return {
        allowed: false,
        reasonType: 'bottom',
        error:
          '⚠️ 하의(바지·청바지·슬랙스·스커트 등) 상품은 실제 핏 왜곡 방지를 위해 AI 피팅 생성이 제한됩니다. (상의/아우터만 생성 가능)'
      };
    }

    if (
      /(운동화|스니커즈|런닝화|러닝화|축구화|농구화|등산화|골프화|테니스화|슬립온|단화|구두|로퍼|더비슈즈|옥스포드화|부츠|워커|첼시부츠|샌들|슬리퍼|쪼리|클로그|뮬|플랫슈즈|하이힐|펌프스|\b신발\b|\b슈즈\b|에어포스|에어맥스|에어조던|백팩|배낭|크로스백|숄더백|토트백|에코백|클러치|파우치|보스턴백|더플백|메신저백|슬링백|힙색|웨이스트백|서류가방|핸드백|\b가방\b|지갑|카드지갑|머니클립|벨트|넥타이|목걸이|팔찌|반지|귀걸이|브로치|안경|선글라스|고글|손목시계|\b시계\b|머플러|스카프|목도리|장갑|양말|키링|볼캡|스냅백|비니|버킷햇|벙거지|페도라|베레모|헌팅캡|썬캡|\b모자\b)/i.test(
        title
      )
    ) {
      return {
        allowed: false,
        reasonType: 'accessory',
        error:
          '⚠️ 신발·가방·모자·벨트·액세서리 등 잡화 상품은 AI 피팅 생성이 제한됩니다. (상의/아우터만 생성 가능)'
      };
    }
  }

  return { allowed: true };
}

function getGarmentImageFingerprint(rawBase64 = '') {
  const len = rawBase64.length;
  if (len < 128) return rawBase64;
  const mid = Math.floor(len / 2);
  return `${len}:${rawBase64.slice(0, 48)}:${rawBase64.slice(mid, mid + 48)}:${rawBase64.slice(-48)}`;
}

function resolveTopAndOpenableFromMetaFast(productMeta = {}, options = {}) {
  if (options && options.isUserCustomPhoto) {
    return null;
  }
  const cat = String(productMeta.category || '').trim();
  const title = String(productMeta.productName || '').trim();

  if (
    !cat ||
    !title ||
    /^(⏳|🔄|⚠️|상품\s*#|제품\s*#)/.test(title) ||
    !/^(상의|아우터)\s*>/.test(cat)
  ) {
    return null;
  }

  const combined = `${cat} ${title}`.toLowerCase();
  if (/(하프\s*집업|반\s*집업|아노락|anorak|half\s*zip)/.test(combined)) {
    return { allowed: true, visionIsOpenable: false };
  }

  if (
    /^아우터\s*>/.test(cat) ||
    /(후드\s*집업|풀\s*집업|집업|자켓|재킷|점퍼|트랙탑|져지|저지|바람막이|윈드브레이커|가디건|카디건|코트|패딩|푸퍼|베스트|조끼|야상|블루종|무스탕|사파리|셔츠|남방|블라우스|zip-up|zipup|jacket|cardigan|coat|vest|windbreaker|tracktop)/.test(
      combined
    )
  ) {
    return { allowed: true, visionIsOpenable: true };
  }

  if (
    /상의\s*>\s*(반팔티|긴팔티|맨투맨\/스웨트셔츠|니트\/스웨터|슬리브리스\(나시\))/.test(cat) &&
    !/(집업|가디건|카디건|자켓|재킷|점퍼|베스트|조끼|셔츠|남방)/.test(title)
  ) {
    return { allowed: true, visionIsOpenable: false };
  }

  return null;
}

async function verifyGarmentImageIsTopOnly(rawBase64, mimeType, apiKey, trackingMeta = {}) {
  const fingerprint = getGarmentImageFingerprint(rawBase64);
  if (fingerprint && garmentVisionCheckCache.has(fingerprint)) {
    return garmentVisionCheckCache.get(fingerprint);
  }

  try {
    const checkModel = 'gemini-3.8-flash';
    const checkUrl = `https://generativelanguage.googleapis.com/v1beta/models/${checkModel}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const prompt = `Look at this product photo and classify the main item into EXACTLY ONE category word:
- TOP_OPENABLE: upper-body clothing that has a full front zipper or full front buttons and can be worn completely open over an inner shirt (jacket, zip-up hoodie, full-zip tracktop, cardigan, coat, padding, puffer, windbreaker, vest, button-down shirt)
- TOP_PULLOVER: upper-body pullover clothing that CANNOT be worn open like a jacket (sweater, knit pullover, crewneck sweatshirt, pullover hoodie, t-shirt, polo shirt, half-zip pullover, anorak, sleeveless top)
- BOTTOM: lower-body clothing or one-piece (pants, jeans, denim pants, slacks, trousers, shorts, skirt, leggings, dress, jumpsuit, overalls)
- ACCESSORY: non-top items / accessories / footwear / bags

Reply with ONLY one word: TOP_OPENABLE, TOP_PULLOVER, BOTTOM, or ACCESSORY.`;

    const res = await withTimeout(
      fetch(checkUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { inlineData: { mimeType: mimeType || 'image/jpeg', data: rawBase64 } },
                { text: prompt }
              ]
            }
          ],
          generationConfig: { temperature: 0, maxOutputTokens: 16 }
        })
      }),
      8000,
      '상의 여부 이미지 판별'
    );

    if (!res.ok) return { allowed: true };
    const json = await res.json();
    const usageMeta = json?.usageMetadata || {};
    recordAiTokenUsage({
      username: trackingMeta?.username || 'server_user',
      appName: trackingMeta?.appName || 'bandadmin',
      feature: 'ai_fitting_precheck',
      modelName: checkModel,
      keySource: 'server',
      inputTokens: Number(usageMeta.promptTokenCount) || 450,
      outputTokens: Number(usageMeta.candidatesTokenCount) || 5,
      callCount: 1
    }).catch(() => {});

    const answer = String(json?.candidates?.[0]?.content?.parts?.[0]?.text || '')
      .trim()
      .toUpperCase();

    let resultObj;
    if (answer.includes('BOTTOM')) {
      resultObj = {
        allowed: false,
        reasonType: 'bottom',
        error:
          '⚠️ 첨부된 사진이 하의(바지·스커트 등)로 감지되었습니다. 하의는 실제 핏 왜곡 방지를 위해 AI 피팅 생성이 제한되며, 오직 상의(아우터 포함)만 생성 가능합니다.'
      };
    } else if (answer.includes('ACCESSORY')) {
      resultObj = {
        allowed: false,
        reasonType: 'accessory',
        error:
          '⚠️ 첨부된 사진이 신발·가방·모자 등 잡화로 감지되었습니다. 잡화 상품은 AI 피팅 생성이 제한되며, 오직 상의(아우터 포함)만 생성 가능합니다.'
      };
    } else {
      const visionIsOpenable = answer.includes('TOP_OPENABLE')
        ? true
        : answer.includes('TOP_PULLOVER')
        ? false
        : undefined;
      resultObj = { allowed: true, visionIsOpenable };
    }

    if (fingerprint) {
      garmentVisionCheckCache.set(fingerprint, resultObj);
      if (garmentVisionCheckCache.size > 300) {
        const oldestKey = garmentVisionCheckCache.keys().next().value;
        if (oldestKey) garmentVisionCheckCache.delete(oldestKey);
      }
    }
    return resultObj;
  } catch {
    return { allowed: true };
  }
}

/**
 * [Gemini 이미지 생성 모델 호출 — 원본 이미지 선행 배치로 의류 1:1 복제 어텐션 극대화]
 */
async function generateVirtualTryOnOnServer(garmentImage, options = {}, productMeta = {}, trackingMeta = {}) {
  const masterApiKey = process.env.GEMINI_API_KEY;
  if (!masterApiKey) {
    return { success: false, error: '서버에 GEMINI_API_KEY 환경변수가 설정되지 않았습니다.' };
  }

  const metaValidation = validateTopOnlyForVirtualTryOn(productMeta);
  if (!metaValidation.allowed) {
    return { success: false, error: metaValidation.error };
  }

  const rawBase64 = String(garmentImage?.data || garmentImage?.base64 || garmentImage || '')
    .replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '')
    .trim();
  const mimeType = garmentImage?.mimeType || 'image/jpeg';

  if (!rawBase64) {
    return { success: false, error: '착용샷 생성에 사용할 원본 의류 이미지가 없습니다.' };
  }

  const fastMetaCheck = resolveTopAndOpenableFromMetaFast(productMeta, options);
  const visionValidation =
    fastMetaCheck || (await verifyGarmentImageIsTopOnly(rawBase64, mimeType, masterApiKey, trackingMeta));
  if (!visionValidation.allowed) {
    return { success: false, error: visionValidation.error };
  }

  const enrichedProductMeta = Object.assign({}, productMeta, {
    ...(typeof visionValidation.visionIsOpenable === 'boolean'
      ? { visionIsOpenable: visionValidation.visionIsOpenable }
      : {})
  });

  const {
    fullPrompt,
    resolvedGender,
    appliedBgKey,
    appliedBgLabel,
    isOutdoor,
    isMirrorSelfie,
    appliedPoseMood,
    appliedPoseArms,
    appliedArchetypeKey,
    appliedZipperState,
    appliedInnerLabel,
    isZipOrOuter,
    appliedBodyType,
    appliedHeightCm,
    appliedFitSummary,
    appliedBottomLabel,
    appliedStylingMood,
    appliedStylingLabel
  } = buildVirtualTryOnPrompt(options, enrichedProductMeta);

  const allCandidates = [
    process.env.GEMINI_IMAGE_MODEL,
    'gemini-nano-banana-2.1',
    `gemini-${[2, 5].join('.')}-flash-image`
  ].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);

  const nowMs = Date.now();
  const activeCandidates = allCandidates.filter((m) => {
    const blockedUntil = unavailableImageModelsMap.get(m);
    return !blockedUntil || nowMs >= blockedUntil;
  });
  const imageModelCandidates = activeCandidates.length > 0 ? activeCandidates : allCandidates;

  let lastError = null;

  for (const modelName of imageModelCandidates) {
    // 왜 IMAGE 단독 모달리티와 thinkingBudget: 0을 1순위로 두는가:
    // 1) ['TEXT', 'IMAGE'] 허용 시 간헐적으로 텍스트만 반환되어 다음 모델이 중복 호출(이중 과금)되던 누수를 막고,
    // 2) 복잡한 프롬프트 해석 과정에서 수천 토큰씩 발생하던 숨은 내부 추론(Thinking) 토큰 과금을 차단하기 위함입니다.
    // 특정 모델 버전이 해당 파라미터를 지원하지 않아 HTTP 400(과금 미발생)을 반환하면 즉시 하위 호환 설정으로 자동 전환합니다.
    const genConfigs = [
      {
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: '3:4' },
        thinkingConfig: { thinkingBudget: 0 }
      },
      {
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: '3:4' }
      },
      {
        responseModalities: ['TEXT', 'IMAGE'],
        imageConfig: { aspectRatio: '3:4' }
      },
      {
        responseModalities: ['TEXT', 'IMAGE']
      }
    ];

    let shouldTryNextModel = false;
    const startCfgIdx = preferredImageConfigIdxMap.get(modelName) || 0;

    for (let cfgIdx = startCfgIdx; cfgIdx < genConfigs.length; cfgIdx++) {
      const generationConfig = genConfigs[cfgIdx];
      try {
        const genUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(masterApiKey)}`;
        const res = await withTimeout(
          fetch(genUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  role: 'user',
                  // 왜 inlineData(원본 사진)를 text보다 먼저 배치하는가:
                  // 멀티모달 생성 시 최상단 토큰으로 들어간 시각 레퍼런스(의류 색상·로고·원단결·포켓 구조)에
                  // 훨씬 강한 앵커링 어텐션이 걸려 실제 옷과의 디테일 차이가 최소화되기 때문입니다.
                  parts: [
                    {
                      inlineData: {
                        mimeType,
                        data: rawBase64
                      }
                    },
                    { text: fullPrompt }
                  ]
                }
              ],
              generationConfig,
              safetySettings: [
                { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' }
              ]
            })
          }),
          60000,
          `AI 피팅 생성(${modelName})`
        );

        if (res.ok) {
          const json = await res.json();
          const usageMeta = json?.usageMetadata || {};
          const candidate = json?.candidates?.[0];
          const parts = candidate?.content?.parts || [];
          const imgPart = parts.find(
            (p) => (p.inlineData && p.inlineData.data) || (p.inline_data && p.inline_data.data)
          );
          // 왜 imgPart 유무와 무관하게 usageMetadata가 있으면 기록하는가:
          // 이미지 생성에 실패(텍스트만 반환·안전 필터 차단 등)하더라도 Google 서버가 토큰을 처리했다면
          // 실제 API 비용이 청구되므로 보고서 누락을 방지하기 위함입니다.
          if (
            imgPart ||
            usageMeta.promptTokenCount ||
            usageMeta.candidatesTokenCount ||
            usageMeta.thoughtsTokenCount
          ) {
            recordAiTokenUsage({
              username: trackingMeta?.username || 'server_user',
              appName: trackingMeta?.appName || 'bandadmin',
              feature: 'ai_fitting',
              modelName,
              keySource: 'server',
              inputTokens: Number(usageMeta.promptTokenCount) || 1800,
              outputTokens: Number(usageMeta.candidatesTokenCount) || (imgPart ? 1290 : 0),
              thoughtsTokens: Number(usageMeta.thoughtsTokenCount) || 0,
              callCount: 1
            }).catch(() => {});
          }
          if (imgPart) {
            preferredImageConfigIdxMap.set(modelName, cfgIdx);
            const inline = imgPart.inlineData || imgPart.inline_data;
            return {
              success: true,
              modelUsed: modelName,
              mimeType: inline.mimeType || inline.mime_type || 'image/png',
              imageBase64: inline.data,
              resolvedGender,
              appliedBgKey,
              appliedBgLabel,
              isOutdoor,
              isMirrorSelfie,
              appliedPoseMood,
              appliedPoseArms,
              appliedArchetypeKey,
              appliedZipperState,
              appliedInnerLabel,
              isZipOrOuter,
              appliedBodyType,
              appliedHeightCm,
              appliedFitSummary,
              appliedBottomLabel,
              appliedStylingMood,
              appliedStylingLabel
            };
          }

          const finishReason = String(candidate?.finishReason || '');
          lastError = new Error(
            finishReason
              ? `이미지 생성이 제한되었습니다 (${finishReason}). 다른 옵션이나 사진으로 다시 시도해주세요.`
              : `(${modelName}) 모델이 이미지를 반환하지 않았습니다.`
          );
          if (/SAFETY|PROHIBITED|BLOCKLIST|RECITATION/i.test(finishReason)) {
            return {
              success: false,
              error:
                '해당 의류 사진 또는 스타일 조합이 AI 안전 정책에 의해 생성 제한되었습니다. 다른 체형/배경 옵션으로 다시 시도해주세요.'
            };
          }
          shouldTryNextModel = true;
          break;
        } else {
          const errText = await res.text().catch(() => '');
          lastError = new Error(`(${modelName}) HTTP ${res.status}: ${errText.slice(0, 200)}`);

          if (res.status === 404 || res.status === 403) {
            unavailableImageModelsMap.set(modelName, Date.now() + UNAVAILABLE_MODEL_TTL_MS);
            shouldTryNextModel = true;
            break;
          }

          const isUnsupportedConfigParam =
            cfgIdx + 1 < genConfigs.length &&
            res.status === 400 &&
            /(thinkingConfig|thinking_config|thinkingBudget|thinking_budget|responseModalities|response_modalities|imageConfig|aspectRatio|aspect_ratio|only IMAGE|INVALID_ARGUMENT)/i.test(
              errText
            );
          if (!isUnsupportedConfigParam) {
            shouldTryNextModel = true;
            break;
          }
        }
      } catch (err) {
        lastError = err;
        shouldTryNextModel = true;
        break;
      }
    }

    if (shouldTryNextModel) {
      console.warn(`[VirtualTryOn] 모델 ${modelName} 시도 실패, 다음 후보 모델로 전환합니다.`, lastError?.message || '');
    }
  }

  return {
    success: false,
    error: lastError?.message || 'AI 착용샷 이미지 생성에 실패했습니다. 잠시 후 다시 시도해주세요.'
  };
}

export {
  generateVirtualTryOnOnServer,
  validateTopOnlyForVirtualTryOn,
  resolveGarmentSizeAndBoyfriendFitInfo,
  buildVirtualTryOnPrompt,
  classifyGarmentStyleArchetype,
  detectGarmentColorHarmony,
  normalizeStylingMood
};
