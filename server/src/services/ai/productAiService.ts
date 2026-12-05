import { GoogleGenerativeAI, HarmBlockThreshold, HarmCategory } from '@google/generative-ai';
import { dbStore } from '../../db/store.js';

/**
 * [server/src/services/ai/productAiService.ts]
 * 밴드어드민의 검증된 Gemini Vision 상품 분석 엔진을 오픈마켓 전용 웹 SaaS로 1:1 이식한 모듈
 *
 * 핵심 무결성 설계:
 * 1) 42개 표준 오픈마켓 카테고리 풀 자동 보정(비의류 잡화가 상의로 잘못 묶이는 현상 원천 방지)
 * 2) 케어라벨 신장 표기 등으로 인한 착용자 키(cm)·체형 추측 추천 문장 정규식 완전 제거
 * 3) 다중 줄 [구매전 필독] 하단 안내문의 중복 중첩을 100% 멱등하게 제거
 * 4) 고객별 커스텀 제품코드 접두사(예: MC9) + 서버 고유 순번(0001) 결합으로 번호 중복 원천 차단
 */

export const ALLOWED_CATEGORIES_LIST = [
  '상의 > 반팔티',
  '상의 > 긴팔티',
  '상의 > 맨투맨/스웨트셔츠',
  '상의 > 후드티',
  '상의 > 셔츠/남방',
  '상의 > 니트/스웨터',
  '상의 > 슬리브리스(나시)',
  '아우터 > 바람막이 / 윈드브레이커',
  '아우터 > 져지',
  '아우터 > 자켓',
  '아우터 > 가디건',
  '아우터 > 코트',
  '아우터 > 패딩/푸퍼',
  '아우터 > 점퍼/블루종',
  '아우터 > 조끼/베스트',
  '아우터 > 플리스/뽀글이',
  '하의 > 데님/청바지',
  '하의 > 면바지/치노팬츠',
  '하의 > 슬랙스',
  '하의 > 트레이닝팬츠/스웨트팬츠',
  '하의 > 반바지/쇼츠',
  '하의 > 스커트/치마 (여성)',
  '원피스 > 미니 원피스',
  '원피스 > 미디/롱 원피스',
  '원피스 > 투피스 세트',
  '신발 > 스니커즈/운동화',
  '신발 > 구두/로퍼',
  '신발 > 부츠/워커',
  '신발 > 샌들/슬리퍼',
  '가방 > 백팩',
  '가방 > 크로스백',
  '가방 > 숄더백',
  '가방 > 토트백',
  '가방 > 에코백',
  '가방 > 클러치/파우치',
  '액세서리 > 목걸이/팔찌/반지',
  '액세서리 > 안경/선글라스',
  '액세서리 > 지갑/벨트',
  '액세서리 > 넥타이',
  '모자 > 캡',
  '모자 > 비니',
  '모자 > 버킷햇',
];

export const DEFAULT_MARKET_FOOTER_TEXT =
  '이 제품은 빈티지 제품으로 자연스러운 사용감이나 미세하자는 있을 수 있습니다. 구매에 참고해 주시길 바랍니다.';

const DEFAULT_FOOTER_EN =
  '[IMPORTANT NOTICE BEFORE PURCHASE]\nAs this is a pre-owned vintage item, minor signs of natural wear or subtle imperfections may be present. Please review the photos and actual measurements carefully before purchasing.';

const DEFAULT_FOOTER_TH =
  '[ข้อควรอ่านก่อนสั่งซื้อ]\nสินค้าชิ้นนี้เป็นสินค้าวินเทจมือสอง อาจมีร่องรอยการใช้งานตามธรรมชาติหรือตำหนิเล็กน้อย กรุณาตรวจสอบรูปภาพและขนาดวัดจริงอย่างละเอียดก่อนสั่งซื้อ';

const noticeTranslationCache = new Map<string, { en: string; th: string }>();

/**
 * Gemini API 404 미지원 모델 네거티브 캐시
 * - 한 번 404(Not Found)가 확인된 모델명은 프로세스 수명 동안 즉시 스킵하여
 *   매 분석마다 불필요한 404 왕복 및 백오프 대기 지연을 0ms로 제거합니다.
 */
const unavailableGeminiModels = new Set<string>();

export function resolveFastGeminiModelCandidates(
  mode: 'analysis' | 'grouping' = 'analysis'
): string[] {
  // Google Gemini API(2026-11 기준)는 2.0/2.5 Flash 계열이 종료되고 3.8 Flash · 3.5 Flash-Lite가 표준입니다.
  const defaults =
    mode === 'grouping'
      ? ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash']
      : ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];

  const rawList = [(process.env.GEMINI_MODEL || '').trim(), ...defaults].filter(
    (v, idx, arr): v is string => Boolean(v) && arr.indexOf(v) === idx
  );

  const available = rawList.filter((m) => !unavailableGeminiModels.has(m));
  return available.length > 0 ? available : rawList;
}

export function isGeminiModelNotFoundError(err: unknown): boolean {
  const anyErr = err as any;
  if (anyErr?.status === 404) return true;
  const msg = String(anyErr?.message || err || '');
  return /404|not found|is not found/i.test(msg);
}

function isThinkingConfigUnsupportedError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '');
  return /thinkingConfig|thinking_config|Unknown name/i.test(msg);
}

export function resetUnavailableGeminiModels(): void {
  unavailableGeminiModels.clear();
}

export function markGeminiModelUnavailable(modelName: string): void {
  const clean = String(modelName || '').trim();
  if (clean) {
    unavailableGeminiModels.add(clean);
  }
}

/**
 * 케어라벨·세탁택·목택에서 추출한 품번/모델코드 정규화
 * - AI가 '없음', 'N/A', 단순 의류 사이즈('XL', '100') 등을 채워 넣는 오탐을 차단하고
 *   검색 가능한 실제 품번 문자열(최대 100자)만 보존합니다.
 */
export function sanitizeStyleCode(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/^(?:style\s*(?:no|code|#)?|model\s*(?:no|code)?|art\s*(?:no)?|품번|모델코드|모델번호|제품번호)\s*[:：#-]?\s*/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!cleaned) return '';

  const lower = cleaned.toLowerCase();
  const invalidPlaceholders = new Set([
    '없음',
    '미확인',
    '알수없음',
    '알 수 없음',
    '모름',
    '해당없음',
    '해당 없음',
    '확인불가',
    '확인 불가',
    '식별불가',
    '식별 불가',
    '판독불가',
    '판독 불가',
    '기재없음',
    '표기없음',
    '라벨없음',
    'none',
    'null',
    'undefined',
    'n/a',
    'na',
    'unknown',
    'not found',
    'not available',
    '-',
    '--',
  ]);
  if (invalidPlaceholders.has(lower)) return '';

  // 단순 의류/신발 사이즈 표기만 들어온 경우 품번이 아니므로 제외
  if (
    /^(?:xxxs|xxs|xs|s|m|l|xl|xxl|xxxl|2xl|3xl|4xl|free|f|one\s*size|os|80|85|90|95|100|105|110|115|120|220|225|230|235|240|245|250|255|260|265|270|275|280|285|290|295|300)$/i.test(
      cleaned
    )
  ) {
    return '';
  }

  // 영문/숫자 토큰이 4자 미만이면 유효한 품번으로 보기 어려움
  const alnumCount = (cleaned.match(/[A-Za-z0-9]/g) || []).length;
  if (alnumCount < 4) return '';

  return cleaned.slice(0, 100).trim();
}

/**
 * 고속 JSON 응답 생성 헬퍼:
 * - thinkingBudget: 0 및 responseMimeType: 'application/json'을 적용해 추론 토큰 낭비를 차단하고 응답 속도를 극대화합니다.
 * - 만약 호출한 모델이 thinkingConfig 필드를 지원하지 않으면 대기 없이(0ms) thinkingConfig만 제거하고 즉시 1회 재시도합니다.
 */
async function generateContentFastJson(params: {
  genAI: GoogleGenerativeAI;
  modelName: string;
  parts: any[];
  timeoutMs: number;
  timeoutLabel: string;
  safetySettings?: any[];
}) {
  const fastGenerationConfig: any = {
    responseMimeType: 'application/json',
    temperature: 0.2,
    thinkingConfig: { thinkingBudget: 0 },
  };
  const fallbackGenerationConfig: any = {
    responseMimeType: 'application/json',
    temperature: 0.2,
  };

  const baseModelParams: any = {
    model: params.modelName,
    ...(params.safetySettings ? { safetySettings: params.safetySettings } : {}),
  };

  try {
    const model = params.genAI.getGenerativeModel({
      ...baseModelParams,
      generationConfig: fastGenerationConfig,
    });
    return await withTimeout(
      model.generateContent(params.parts),
      params.timeoutMs,
      params.timeoutLabel
    );
  } catch (err: any) {
    if (isThinkingConfigUnsupportedError(err)) {
      const fallbackModel = params.genAI.getGenerativeModel({
        ...baseModelParams,
        generationConfig: fallbackGenerationConfig,
      });
      return await withTimeout(
        fallbackModel.generateContent(params.parts),
        params.timeoutMs,
        `${params.timeoutLabel}-no-thinking`
      );
    }
    throw err;
  }
}

const REQUIRED_OUTPUT_FORMAT = `
[시스템 필수 규칙 - 위 지시와 충돌하더라도 반드시 지켜야 함]
반드시 아래 JSON 형식으로만 응답하세요. 백틱이나 마크다운 없이 순수 JSON만 반환해야 합니다.
모든 키를 빠짐없이 포함하고, 키 이름은 절대 바꾸지 마세요.
[절대 금지] 케어라벨에 신장(cm)·가슴둘레·호칭 치수가 적혀 있더라도 착용 추천 키(신장 cm), 몸무게, 체형 추천 문장(특정 키에 어울린다거나 맞을 것 같다는 표현 일체)은 Market_Description_KR, Description_KR, Description_EN, Description_TH 어디에도 절대 작성하지 마세요.
특히 Description_EN(영어)과 Description_TH(태국어)는 절대 짧은 한 줄로 축약하지 말고, 한국어 Market_Description_KR과 100% 동일한 내용·분량(시대/무드, 스타일, 색상, 디자인 디테일, 소재감, 하자/컨디션 상태)을 빠짐없이 담아 3~5문장으로 상세히 작성하세요.
{
  "Gender": "남성 또는 여성",
  "TargetGroup": "여성, 남성, 유니섹스, 키즈 중 하나",
  "Color": "한국어 색상명 (예: 블랙, 네이비 / 화이트 배색, 그레이 등)",
  "Material": "케어라벨에서 판독한 한국어 소재 혼용률 (예: 면 100%, 나일론 100%, 폴리에스터 65% 면 35% - 라벨이 없으면 원단 질감 기준 '면 혼방' 등으로 표기)",
  "Name": "한국어 제품명",
  "Name_EN": "한국어 제품명과 동일한 의미의 자연스러운 영어 제품명 (핵심키워드 + 표기사이즈)",
  "ShortName_EN": "순수 영문 제품명",
  "Name_TH": "한국어 제품명과 동일한 의미의 자연스러운 태국어 제품명 (핵심키워드 + 표기사이즈)",
  "Brand": "브랜드명",
  "Category": "카테고리명",
  "Size": "사이즈",
  "Style": "스타일",
  "Season": "s, w, 또는 sl",
  "Description_KR": "한국어 한 줄 요약 설명",
  "Market_Description_KR": "마켓 업로드용 한국어 상세 제품 설명 (시대, 스타일, 색상, 디자인, 소재, 상태 포함)",
  "Description_EN": "Market_Description_KR과 100% 동일한 내용을 담은 상세 영어 제품 설명 (한글/태국어 혼입 금지)",
  "Description_TH": "Market_Description_KR과 100% 동일한 내용을 담은 상세 태국어 제품 설명 (한글 혼입 금지)",
  "SNS": "SNS 판매 멘트",
  "Hashtags": "#한글해시태그1 #한글해시태그2 #한글해시태그3 #한글해시태그4 #한글해시태그5",
  "OriginalPrice": "숫자만",
  "Defect_KR": "한국어 결함 정보 (결함이 없으면 '하자가 없는 깨끗한 상품입니다.')",
  "Defect_EN": "영어 결함 정보 (결함이 없으면 'No stains or damages — clean vintage condition.')",
  "Defect_TH": "태국어 결함 정보 (결함이 없으면 'ไม่มีตำหนิหรือคราบสกปรก สภาพสะอาดเรียบร้อย')",
  "Footer_EN": "커스텀 하단 안내문이 주어진 경우 영어 번역 (없으면 빈 문자열)",
  "Footer_TH": "커스텀 하단 안내문이 주어진 경우 태국어 번역 (없으면 빈 문자열)",
  "MainImageIndex": "대표 이미지 순번 (숫자만)",
  "CodePrefix": "커스텀 제품코드 생성 규칙이 주어진 경우 앞자리 분류코드 (예: MC9, WK1, 규칙이 없으면 빈 문자열)",
  "StyleCode": "케어라벨·세탁택·목택에 인쇄된 품번/모델코드/Style No/LOT/RN 번호 (예: 192BT212050F, NF0A3C8D, DM6549-010, RN 12345 등. 라벨에 식별 가능한 품번이 없으면 빈 문자열 '')"
}
`;

export function sanitizeLegacyHeightRuleFromPrompt(rawPrompt: string): string {
  if (!rawPrompt) return '';
  return rawPrompt
    .split('\n')
    .filter(
      (line) =>
        !/케어라벨에\s*가슴둘레,\s*신장|추천\s*체형\s*멘트를\s*마켓용|(?:키|신장)에\s*잘\s*(?:맞을|어울릴)\s*것\s*같아요/.test(
          line
        )
    )
    .join('\n')
    .trim();
}

export function stripHeightRecommendationSentences(rawText: string): string {
  if (!rawText) return '';
  const specLineRegex =
    /^(?:▪\s*)?(?:제품명|브랜드명|실측사이즈|정가품여부|하자여부|사용감정도|가슴|허리|신발사이즈|제품상태|Product|Brand|Tagged Size|Measurements|Authenticity|Condition|Defect Check|ชื่อสินค้า|แบรนด์|ไซส์ป้าย|ขนาดวัดจริง|การรับรองของแท้|สภาพสินค้า|ตำหนิสินค้า)\s*:/i;
  const krHeightFitRegex1 =
    /(?:1[2-9]\d|20\d)\s*(?:[~∼\-–~부터]\s*(?:1[2-9]\d|20\d))?\s*cm[^.\n!?]*(?:키|신장|체형|분들?|분께|고객)?[^.\n!?]*(?:어울|맞을|맞으실|맞는|추천|권장|적당|좋을|예쁘게)/i;
  const krHeightFitRegex2 =
    /(?:키|신장)\s*(?:약\s*)?(?:1[2-9]\d|20\d)\s*(?:[~∼\-–]\s*(?:1[2-9]\d|20\d))?\s*(?:cm|센티|대|전후|정도)?[^.\n!?]*(?:어울|맞을|맞으실|맞는|추천|권장|적당|좋을|예쁘게|핏)/i;
  const krHeightFitRegex3 = /(?:키|신장|(?:1[2-9]\d|20\d)\s*cm)[^.\n!?]*(?:어울릴|맞을)\s*것\s*같아요/i;
  const enHeightFitRegex =
    /(?:\b(?:recommended|ideal|best|suitable|great|perfect)\s+for\s+(?:heights?|someone|people|wearers?|individuals?)\b[^.\n!?]*\b1[2-9]\d\s*(?:[-~–to]+\s*1[2-9]\d\s*)?cm\b|\b(?:fits?\s+(?:well|best|great)\s+(?:on|for))\b[^.\n!?]*\b1[2-9]\d\s*(?:[-~–to]+\s*1[2-9]\d\s*)?cm\b|\b1[2-9]\d\s*(?:[-~–]|to)\s*1[2-9]\d\s*cm\s+(?:tall|height|in\s+height)\b)/i;
  const thHeightFitRegex = /(?:เหมาะสำหรับ|แนะนำสำหรับ|ใส่สวยสำหรับ|เหมาะกับ)[^.\n!?]*(?:ส่วนสูง|คนสูง|ความสูง)\s*1[2-9]\d/i;

  const isHeightSentence = (s: string) =>
    krHeightFitRegex1.test(s) ||
    krHeightFitRegex2.test(s) ||
    krHeightFitRegex3.test(s) ||
    enHeightFitRegex.test(s) ||
    thHeightFitRegex.test(s);

  return rawText
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || specLineRegex.test(trimmed)) return line;
      const sentences = trimmed.split(/(?<=[.!?。])\s+/);
      return sentences.filter((s) => !isHeightSentence(s)).join(' ').trim();
    })
    .filter((line, idx, arr) => {
      if (line !== '') return true;
      return idx > 0 && idx < arr.length - 1 && arr[idx - 1] !== '';
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function resolveFallbackCategory(rawCategory: string): string {
  const aiCat = String(rawCategory || '').trim();
  if (!aiCat) return '상의 > 반팔티';

  if (/후드\s*집업|후드집업/i.test(aiCat)) return '상의 > 후드티';
  if (/아노락/i.test(aiCat)) return '아우터 > 바람막이 / 윈드브레이커';

  if (aiCat.includes('>')) {
    const exactMatch = ALLOWED_CATEGORIES_LIST.find((c) => c === aiCat);
    if (exactMatch) return exactMatch;
    const parts = aiCat.split('>').map((s) => s.trim());
    const subPart = parts[parts.length - 1] || '';
    const subMatch = ALLOWED_CATEGORIES_LIST.find((fullCat) => {
      const subCat = fullCat.split('>')[1].trim();
      return subCat === subPart || subCat.includes(subPart) || subPart.includes(subCat);
    });
    if (subMatch) return subMatch;
    return aiCat;
  }

  const matchedCategory = ALLOWED_CATEGORIES_LIST.find((fullCat) => {
    const subCat = fullCat.split('>')[1].trim();
    return subCat === aiCat || subCat.includes(aiCat) || aiCat.includes(subCat);
  });
  if (matchedCategory) return matchedCategory;

  if (/목걸이|팔찌|반지|귀걸이|이어링|브로치|주얼리|악세사리|액세서리|피어싱/.test(aiCat))
    return '액세서리 > 목걸이/팔찌/반지';
  if (/안경|선글라스|고글|아이웨어/.test(aiCat)) return '액세서리 > 안경/선글라스';
  if (/넥타이|보우타이|타이/.test(aiCat)) return '액세서리 > 넥타이';
  if (/지갑|벨트|머플러|스카프|목도리|장갑|양말|시계|키링|손수건|멜빵|잡화/.test(aiCat))
    return '액세서리 > 지갑/벨트';
  if (/비니|와치캡|털모자/.test(aiCat)) return '모자 > 비니';
  if (/버킷햇|벙거지|페도라|사파리햇/.test(aiCat)) return '모자 > 버킷햇';
  if (/모자|볼캡|스냅백|헌팅캡|베레모|썬캡|캡/.test(aiCat)) return '모자 > 캡';
  if (/백팩|배낭/.test(aiCat)) return '가방 > 백팩';
  if (/토트백|핸드백/.test(aiCat)) return '가방 > 토트백';
  if (/숄더백|호보백/.test(aiCat)) return '가방 > 숄더백';
  if (/클러치|파우치/.test(aiCat)) return '가방 > 클러치/파우치';
  if (/가방|크로스백|보스턴백|더플백|힙색|웨이스트백|메신저백|슬링백|에코백/.test(aiCat))
    return '가방 > 크로스백';
  if (/부츠|워커|첼시부츠|앵클부츠|롱부츠/.test(aiCat)) return '신발 > 부츠/워커';
  if (/구두|로퍼|더비|옥스포드|플랫슈즈|하이힐|펌프스|힐|뮬/.test(aiCat)) return '신발 > 구두/로퍼';
  if (/샌들|슬리퍼|쪼리|클로그/.test(aiCat)) return '신발 > 샌들/슬리퍼';
  if (/운동화|스니커즈|런닝화|러닝화|축구화|농구화|등산화|슬립온|단화|신발|슈즈/.test(aiCat))
    return '신발 > 스니커즈/운동화';
  if (/청바지|데님팬츠|데님/.test(aiCat)) return '하의 > 데님/청바지';
  if (/슬랙스|정장바지/.test(aiCat)) return '하의 > 슬랙스';
  if (/트레이닝팬츠|스웨트팬츠|조거팬츠|추리닝바지/.test(aiCat))
    return '하의 > 트레이닝팬츠/스웨트팬츠';
  if (/반바지|쇼츠|숏팬츠/.test(aiCat)) return '하의 > 반바지/쇼츠';
  if (/스커트|치마/.test(aiCat)) return '하의 > 스커트/치마 (여성)';
  if (/면바지|치노|카고팬츠|바지|팬츠|하의|레깅스/.test(aiCat)) return '하의 > 면바지/치노팬츠';

  return `상의 > ${aiCat}`;
}

export function finalizeCustomProductCode(
  rawPrefix: string,
  seqNum: number | string,
  customCodeRule = ''
): string {
  const cleanSeq = Math.max(1, parseInt(String(seqNum || '1').replace(/[^0-9]/g, ''), 10) || 1);
  const ruleStr = String(customCodeRule || '').trim();
  if (!ruleStr) return String(cleanSeq);

  const prefix = String(rawPrefix || '')
    .trim()
    .replace(/^Code\s*[:：]\s*/i, '')
    .replace(/[-_]\d{2,}$/, '')
    .replace(/[^a-zA-Z0-9가-힣_-]/g, '')
    .replace(/[-_]+$/, '');

  if (!prefix) return String(cleanSeq);

  let separator = '-';
  let padDigits = 4;
  const patternMatch = ruleStr.match(/[A-Za-z0-9가-힣]+([-_])(0+\d*)/);
  if (patternMatch) {
    separator = patternMatch[1];
    padDigits = Math.min(6, Math.max(2, patternMatch[2].length));
  }
  return `${prefix}${separator}${String(cleanSeq).padStart(padDigits, '0')}`;
}

function escapeRegex(str: string): string {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function stripRepeatedFooterAndNotices(rawText: string, effectiveFooter = ''): string {
  let text = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  const removeMultilineBlock = (source: string, block: string) => {
    const cleanBlock = String(block || '').replace(/\r\n/g, '\n').trim();
    if (!cleanBlock) return source;
    const blockLines = cleanBlock
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (blockLines.length === 0) return source;
    const pattern = blockLines.map((l) => escapeRegex(l)).join('[ \\t]*\\n+[ \\t]*');
    const re = new RegExp(`(?:^|\\n+)[ \\t]*${pattern}[ \\t]*(?=\\n|$)`, 'gi');
    return source.replace(re, '\n').trim();
  };

  if (effectiveFooter) {
    text = removeMultilineBlock(text, effectiveFooter);
  }
  text = removeMultilineBlock(text, DEFAULT_MARKET_FOOTER_TEXT);
  text = text
    .split('\n')
    .filter((line) => !line.includes('빈티지 제품으로 자연스러운 사용감이나 미세하자는 있을 수 있습니다'))
    .join('\n')
    .trim();

  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const p of paragraphs) {
    const norm = p.replace(/\s+/g, ' ').trim();
    if (seen.has(norm)) continue;
    seen.add(norm);
    kept.push(p);
  }
  return kept.join('\n\n').trim();
}

export function formatOpenMarketDescriptionServer(params: {
  rawMarketDesc?: string;
  realSize?: string;
  condition?: string;
  defect?: string;
  footerText?: string;
}): string {
  const effectiveFooter = String(params.footerText || '').trim() || DEFAULT_MARKET_FOOTER_TEXT;
  const stripped = stripRepeatedFooterAndNotices(params.rawMarketDesc || '', effectiveFooter);
  const lines = stripped ? stripped.split('\n').map((l) => l.trim()) : [];

  const formatCm = (val: string) => {
    const clean = String(val ?? '').replace(/[^0-9.]/g, '');
    const num = parseFloat(clean);
    return !isNaN(num) && num > 0 ? `${num}cm` : String(val ?? '').trim();
  };

  let sizeLine = '';
  while (lines.length > 0 && /^(가슴|허리|신발사이즈|실측)/.test(lines[0])) {
    const candidate = lines.shift() || '';
    if (!sizeLine) sizeLine = candidate;
  }
  if (!sizeLine && params.realSize) {
    const parts = String(params.realSize)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      sizeLine = `가슴(허리)단면 : ${formatCm(parts[0])} / 총장 : ${formatCm(parts[1])}`;
    } else if (parts.length === 1) {
      sizeLine = `신발사이즈 : ${parts[0]}`;
    }
  }

  while (lines.length > 0 && lines[0] === '') lines.shift();

  let aiConditionLine = '';
  while (lines.length > 0 && /^제품상태\s*:/.test(lines[0])) {
    const candidate = lines.shift() || '';
    if (!aiConditionLine) aiConditionLine = candidate;
  }
  // 사용자가 모바일/PC에서 고른 제품상태가 있으면 AI가 첫 줄에 임의 작성한 헤더보다 항상 우선합니다.
  const explicitCondition = String(params.condition || '').trim();
  const conditionLine = explicitCondition
    ? `제품상태 : ${explicitCondition}`
    : aiConditionLine || '제품상태 : 사용감 적음';

  while (lines.length > 0 && lines[0] === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  let bodyText = stripHeightRecommendationSentences(lines.join('\n').trim());
  const cleanDefect = String(params.defect || '').trim();
  if (cleanDefect && cleanDefect !== '없음') {
    const normalizedDefect = cleanDefect.endsWith('.') ? cleanDefect : `${cleanDefect}.`;
    const hasMention =
      bodyText.includes(cleanDefect) ||
      bodyText.includes('하자가 없는') ||
      bodyText.includes('깨끗한 상품입니다');
    if (!hasMention) {
      bodyText = bodyText ? `${normalizedDefect} ${bodyText}` : normalizedDefect;
    }
  }

  const headerBlock = [sizeLine, conditionLine].filter(Boolean).join('\n');
  return [headerBlock, bodyText, effectiveFooter].filter(Boolean).join('\n\n');
}

function withTimeout<T>(promise: Promise<T>, ms: number, label = 'AI 분석'): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} 응답 시간 초과 (${Math.round(ms / 1000)}초)`));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function parseAiJsonResponse(responseText: string): Record<string, any> {
  const cleanText = String(responseText || '')
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim();
  try {
    return JSON.parse(cleanText);
  } catch (err) {
    const startIdx = cleanText.indexOf('{');
    const endIdx = cleanText.lastIndexOf('}');
    if (startIdx !== -1 && endIdx > startIdx) {
      return JSON.parse(cleanText.slice(startIdx, endIdx + 1));
    }
    throw err;
  }
}

export interface RawAiProductResult {
  Gender?: string;
  TargetGroup?: string;
  Color?: string;
  Material?: string;
  Name: string;
  Name_EN?: string;
  ShortName_EN?: string;
  Name_TH?: string;
  Brand?: string;
  Category?: string;
  Size?: string;
  Style?: string;
  Season?: string;
  Description_KR?: string;
  Market_Description_KR?: string;
  Description_EN?: string;
  Description_TH?: string;
  SNS?: string;
  Hashtags?: string;
  OriginalPrice?: string | number;
  Defect_KR?: string;
  Defect_EN?: string;
  Defect_TH?: string;
  Footer_EN?: string;
  Footer_TH?: string;
  MainImageIndex?: string | number;
  CodePrefix?: string;
  StyleCode?: string;
  styleCode?: string;
}

export async function analyzeProductOnServer(params: {
  images: Array<{ mimeType: string; base64: string }>;
  defectInfo?: string;
  customPrompt?: string;
  customCodeRule?: string;
  customFooterText?: string;
  userId?: number;
  username?: string;
}): Promise<{ success: boolean; data?: RawAiProductResult; error?: string; usedModel?: string }> {
  const masterApiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!masterApiKey) {
    return {
      success: false,
      error:
        '서버(.env)에 GEMINI_API_KEY가 아직 설정되지 않았습니다. 환경변수 설정 후 [재분석] 버튼을 눌러주시거나 수동 편집을 이용해 주세요.',
    };
  }
  if (!params.images.length) {
    return { success: false, error: '분석할 상품 이미지가 없습니다.' };
  }

  const genAI = new GoogleGenerativeAI(masterApiKey);
  const safetySettings = [
    { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
    { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
    {
      category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
      threshold: HarmBlockThreshold.BLOCK_NONE,
    },
    {
      category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
      threshold: HarmBlockThreshold.BLOCK_NONE,
    },
  ];

  const imageParts = params.images.slice(0, 10).map((img) => ({
    inlineData: {
      data: img.base64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, ''),
      mimeType: img.mimeType || 'image/jpeg',
    },
  }));

  const allowedCategoriesText = ALLOWED_CATEGORIES_LIST.join(', ');
  const defectTrimmed = String(params.defectInfo || '').trim();
  const defectPrompt = defectTrimmed
    ? `\n\n[중요 지시사항: 제품 결함 정보]\n제품에 다음과 같은 결함이 있습니다: "${defectTrimmed}"\n이 결함 내용을 각각 한국어('Defect_KR'), 영어('Defect_EN'), 태국어('Defect_TH')로 정확히 번역하고 상세 설명에도 반영해 주세요.`
    : `\n\n[중요 지시사항: 제품 결함 정보]\n특별한 결함이나 하자가 없습니다. 한국어 설명에는 "하자가 없는 깨끗한 상품입니다."를 포함해 주세요.`;

  const cleanFooter = String(params.customFooterText || '').trim();
  const footerTranslationBlock =
    cleanFooter && cleanFooter !== DEFAULT_MARKET_FOOTER_TEXT && !noticeTranslationCache.has(cleanFooter)
      ? `\n\n[커스텀 하단 안내문 번역 지시]\n아래 안내문을 영어('Footer_EN')와 태국어('Footer_TH')로 완역하세요.\n<판매자 하단 안내문>\n${cleanFooter}\n</판매자 하단 안내문>`
      : '';

  const trimmedCodeRule = String(params.customCodeRule || '').trim().slice(0, 2000);
  const customCodeBlock = trimmedCodeRule
    ? `\n14. 커스텀 제품코드 접두사(CodePrefix): 아래 규칙을 바탕으로 일련번호(-0001 등)를 제외한 앞자리 분류코드만 'CodePrefix'에 넣으세요.\n<커스텀 제품코드 생성 규칙>\n${trimmedCodeRule}\n</커스텀 제품코드 생성 규칙>`
    : '';

  const defaultSystemPrompt = `
당신은 최고의 빈티지 의류 전문가이자 글로벌 오픈마켓 마케팅 전문가입니다.
첨부된 의류 사진들을 바탕으로 다음 정보를 추출하거나 생성하세요.
${defectPrompt}${footerTranslationBlock}

0. 성별(Gender) 및 상품군(TargetGroup): 정면 제품 사진 전체 핏과 목 뒤 메인라벨, 케어라벨 정보를 통합해서 남성용인지 여성용인지 판별하세요. (참고: 대한민국 기준 남자M=95, 여자M=90, 남자L=100).
   **[중요] 애매하거나 모호하면 Gender는 무조건 '남성'으로 판별하고, 확실한 여성 제품(스커트, 원피스, 여성컷 라벨 90 사이즈 표기 등)만 '여성'으로 판별하세요!**
   TargetGroup은 '여성', '남성', '유니섹스', '키즈' 중 하나로 판별하세요. 판별된 성별은 반드시 JSON의 Gender/TargetGroup 필드에만 기입하고, 제품명(Name)에는 절대 포함하지 마세요.
0-1. 색상(Color) 및 소재(Material): 의류의 대표 색상을 한국어('블랙', '아이보리', '네이비/화이트' 등)로 작성하고, 첨부된 케어라벨/소재택 사진의 글자(綿/Cotton=면, Polyester=폴리에스터, Nylon=나일론, Wool=울/모 등)를 정밀 판독해 '면 100%' 형태로 기입하세요.
1. 제품명(Name, Name_EN, Name_TH): 제품 사진과 라벨을 바탕으로 핵심키워드와 표기사이즈를 조합하여 한국어(Name), 영어(Name_EN), 태국어(Name_TH) 제품명을 모두 작성하세요. 양식: '핵심키워드 표기사이즈' (예: "나이키 스포츠 바람막이 100L"). 사이즈 정보는 맨 뒤에 기입하고 성별은 제품명에 넣지 마세요.
   **[매우 중요] 사진 어디에도 '100', '105' 같은 숫자가 적혀있지 않다면, 절대 '105L'처럼 임의로 환산하거나 추측해서 적지 마세요.**
2. 브랜드(Brand): 텍스트/라벨을 분석하여 브랜드명을 추출하세요. 모르면 'Unknown'.
3. 사이즈(Size): 케어라벨이나 목 탭에 적힌 숫자사이즈나 영문사이즈를 '최우선'으로 찾아내서 그대로 표기하세요.
4. 카테고리(Category): 반드시 아래 카테고리 풀에서 가장 일치하는 항목을 '대분류 > 소분류' 형식으로 반환하세요.
   **[특수 분류 규칙] 아디다스, 나이키 등 스포츠 브랜드의 '트랙탑'은 '아우터 > 져지', 바스락거리는 나일론 자켓 및 '아노락'은 '아우터 > 바람막이 / 윈드브레이커', 지퍼가 달린 '후드집업'은 '상의 > 후드티'로 분류.**
<상세 카테고리 키워드 풀>
${allowedCategoriesText}
</상세 카테고리 키워드 풀>
5. 짧은 설명(Description_KR): 한 줄 요약 설명.
5-1. 마켓용 한국어 상세설명(Market_Description_KR): 번개장터·스마트스토어·구제로 업로드용 상세 설명(시대/무드, 스타일, 색상, 디자인 디테일, 소재감, 컨디션)을 3~5문장으로 작성하세요. [키/체형 추천 문장 절대 금지]
5-2. 영어·태국어 상세설명(Description_EN, Description_TH): Market_Description_KR과 100% 동일한 분량으로 번역하세요.
6. 스타일(Style): 영문 분류 (예: Amekaji, Y2K, Streetwear, Minimal)
7. 계절(Season): 여름="s", 겨울="w", 그 외="sl"
8. 해시태그(Hashtags): 한글 해시태그 5개 (예: #빈티지자켓 #오버핏 #아메카지 #스트릿 #바람막이)
9. SNS 멘트(SNS): 인스타그램·스레드 판매용 감성 피드 멘트
10. 출고가(OriginalPrice): 대략적인 신품 소비자가(KRW) 숫자만
11. 대표이미지(MainImageIndex): 라벨이 아닌 의류 정면 전체가 가장 잘 나온 사진 순번(1부터 시작)
12. 품번/모델코드(StyleCode): 첨부된 케어라벨·세탁택·목택에 인쇄된 품번·모델코드·Style No·ART NO·LOT·RN 번호(예: 192BT212050F, NF0A3C8D, DM6549-010 등)가 선명히 읽히면 그대로 추출하세요. 보이지 않으면 절대 추측하지 말고 빈 문자열('')을 반환하세요.${customCodeBlock}

${REQUIRED_OUTPUT_FORMAT}`;

  const trimmedCustom = sanitizeLegacyHeightRuleFromPrompt(params.customPrompt || '').slice(0, 5000);
  const promptCandidates: Array<{ label: string; prompt: string }> = [];
  if (trimmedCustom) {
    promptCandidates.push({
      label: '커스텀',
      prompt: `${trimmedCustom}\n${defectPrompt}${footerTranslationBlock}\n[카테고리 선택 규칙] Category는 반드시 아래 카테고리 풀에서 가장 일치하는 항목을 '대분류 > 소분류' 형식으로 반환하세요. (트랙탑 -> 아우터 > 져지, 나일론 자켓/아노락 -> 아우터 > 바람막이 / 윈드브레이커, 후드집업 -> 상의 > 후드티)\n[카테고리 풀]\n${allowedCategoriesText}${customCodeBlock}\n${REQUIRED_OUTPUT_FORMAT}`,
    });
  }
  promptCandidates.push({ label: '기본', prompt: defaultSystemPrompt });

  let lastError: any = null;
  for (const { label, prompt } of promptCandidates) {
    const modelCandidates = resolveFastGeminiModelCandidates('analysis');
    for (let i = 0; i < modelCandidates.length; i++) {
      const modelName = modelCandidates[i];
      const startedAt = Date.now();
      try {
        const result = await generateContentFastJson({
          genAI,
          modelName,
          safetySettings,
          parts: [prompt, ...imageParts],
          timeoutMs: 60000,
          timeoutLabel: `Gemini(${modelName})`,
        });
        const usage = result.response.usageMetadata;
        await dbStore.recordTokenUsage({
          userId: params.userId || 0,
          username: params.username || '',
          feature: 'product_analysis',
          modelName,
          inputTokens: Number(usage?.promptTokenCount || 900),
          outputTokens: Number(usage?.candidatesTokenCount || 500),
        });

        const rawParsed: any = parseAiJsonResponse(result.response.text());
        const parsed: Record<string, any> =
          Array.isArray(rawParsed) && rawParsed.length > 0 ? rawParsed[0] : rawParsed;
        if (!parsed?.Name || !String(parsed.Name).trim()) {
          throw new Error('AI 응답에 상품명(Name)이 비어 있습니다.');
        }

        parsed.Category = resolveFallbackCategory(parsed.Category);
        const cleanedStyleCode = sanitizeStyleCode(parsed.StyleCode ?? parsed.styleCode);
        parsed.StyleCode = cleanedStyleCode;
        parsed.styleCode = cleanedStyleCode;
        parsed.Market_Description_KR = stripHeightRecommendationSentences(
          String(parsed.Market_Description_KR || '')
        );
        parsed.Description_KR = stripHeightRecommendationSentences(
          String(parsed.Description_KR || '')
        );
        parsed.Description_EN = stripHeightRecommendationSentences(
          String(parsed.Description_EN || '')
        );
        parsed.Description_TH = stripHeightRecommendationSentences(
          String(parsed.Description_TH || '')
        );

        if (cleanFooter && parsed.Footer_EN && parsed.Footer_TH) {
          noticeTranslationCache.set(cleanFooter, {
            en: String(parsed.Footer_EN).trim(),
            th: String(parsed.Footer_TH).trim(),
          });
        }

        console.log(
          `[AI Perf] product_analysis model=${modelName} elapsed=${Date.now() - startedAt}ms`
        );
        return { success: true, data: parsed as RawAiProductResult, usedModel: modelName };
      } catch (err: any) {
        lastError = err;
        if (isGeminiModelNotFoundError(err)) {
          // 404 미지원 모델은 네거티브 캐시에 등록하고 대기 0ms로 즉시 다음 모델로 전환합니다.
          unavailableGeminiModels.add(modelName);
          console.warn(
            `[AI 분석 404 캐시] ${label}/${modelName} 미지원 감지 → 즉시 전환:`,
            err?.message
          );
          continue;
        }
        console.warn(
          `[AI 분석 재시도] ${label}/${modelName} #${i + 1}/${modelCandidates.length} 오류:`,
          err?.message
        );
        if (i < modelCandidates.length - 1) {
          await new Promise((r) => setTimeout(r, 600));
        }
      }
    }
  }

  return {
    success: false,
    error: lastError?.message || 'AI 상품 분석 중 오류가 발생했습니다.',
  };
}

export function buildFormattedProductFields(
  aiData: RawAiProductResult,
  inputMeta: {
    realSize?: string;
    authenticity?: string;
    defect?: string;
    condition?: string;
  },
  userSettings: {
    marketFooterText?: string;
  }
) {
  const realSize = String(inputMeta.realSize || '').trim();
  const condition = String(inputMeta.condition || '사용감 적음').trim();
  const authenticity = String(inputMeta.authenticity || '정가품모름').trim();
  const effectiveFooter = String(userSettings.marketFooterText || '').trim() || DEFAULT_MARKET_FOOTER_TEXT;

  const rawDefectKr = String(aiData.Defect_KR || '').trim();
  const fallbackDefect = String(inputMeta.defect || '').trim();
  const defectText =
    rawDefectKr && !/[\u0E00-\u0E7F]/.test(rawDefectKr)
      ? rawDefectKr
      : fallbackDefect || '하자가 없는 깨끗한 상품입니다.';

  const finalProductName = String(aiData.Name || '빈티지 의류').trim();
  const cleanMarketDescKr = String(aiData.Market_Description_KR || aiData.Description_KR || '')
    .replace(/[\u0E00-\u0E7F]+/g, '')
    .trim();

  const marketDescription = formatOpenMarketDescriptionServer({
    rawMarketDesc: cleanMarketDescKr,
    realSize,
    condition,
    defect: defectText,
    footerText: effectiveFooter,
  });

  const parts = realSize.split(',').map((s) => s.trim()).filter(Boolean);
  const measEn =
    parts.length >= 2
      ? `Chest/Waist : ${parts[0]}cm / Total Length : ${parts[1]}cm`
      : parts.length === 1
      ? `Measured Size : ${parts[0]}`
      : '';
  const measTh =
    parts.length >= 2
      ? `รอบอก/เอว : ${parts[0]} ซม. / ความยาวรวม : ${parts[1]} ซม.`
      : parts.length === 1
      ? `ขนาดวัดจริง : ${parts[0]}`
      : '';

  const nameEN =
    String(aiData.Name_EN || aiData.ShortName_EN || '').trim() ||
    `${aiData.Brand || 'Vintage'} Item ${aiData.Size || ''}`.trim();
  const nameTH =
    String(aiData.Name_TH || '').trim() ||
    `สินค้าวินเทจ ${aiData.Brand || ''} ${aiData.Size || ''}`.trim();

  const cachedFooter = noticeTranslationCache.get(effectiveFooter);
  const footerEN = String(aiData.Footer_EN || cachedFooter?.en || DEFAULT_FOOTER_EN).trim();
  const footerTH = String(aiData.Footer_TH || cachedFooter?.th || DEFAULT_FOOTER_TH).trim();

  const specEN = [
    `▪ Product : ${nameEN}`,
    `▪ Brand : ${aiData.Brand || 'Unknown'}`,
    aiData.Size ? `▪ Tagged Size : ${aiData.Size}` : '',
    measEn ? `▪ Measurements : ${measEn}` : '',
    `▪ Authenticity : ${authenticity === '정품' ? '100% Authentic' : 'Authenticity Unverified'}`,
    `▪ Condition : ${condition}`,
    `▪ Defect Check : ${aiData.Defect_EN || 'Clean vintage condition.'}`,
  ]
    .filter(Boolean)
    .join('\n');

  const specTH = [
    `▪ ชื่อสินค้า : ${nameTH}`,
    `▪ แบรนด์ : ${aiData.Brand || 'Unknown'}`,
    aiData.Size ? `▪ ไซส์ป้าย : ${aiData.Size}` : '',
    measTh ? `▪ ขนาดวัดจริง : ${measTh}` : '',
    `▪ สภาพสินค้า : ${condition}`,
    `▪ ตำหนิสินค้า : ${aiData.Defect_TH || 'สภาพสะอาดเรียบร้อย'}`,
  ]
    .filter(Boolean)
    .join('\n');

  const descEN = [specEN, String(aiData.Description_EN || '').trim(), footerEN]
    .filter(Boolean)
    .join('\n\n');
  const descTH = [specTH, String(aiData.Description_TH || '').trim(), footerTH]
    .filter(Boolean)
    .join('\n\n');

  return {
    productName: finalProductName,
    shortDescription: String(aiData.Description_KR || finalProductName).trim(),
    marketDescription,
    defect: defectText,
    nameEN,
    nameTH,
    descEN,
    descTH,
  };
}

/**
 * 대량 업로드 사진 썸네일 시퀀스를 Gemini Vision으로 분석하여
 * 같은 상품끼리 그룹 인덱스([[0,1,2], [3,4,5,6], ...])로 정밀 묶어주는 보조 함수 (크레딧 무과금)
 * - 30장 초과 대량 사진도 슬라이딩 청크로 모두 처리하며, 모델 장애 시 자동 폴백합니다.
 */
export async function aiGroupPhotosOnServer(
  thumbnails: Array<{ index: number; base64: string; mimeType?: string }>
): Promise<{
  success: boolean;
  groups?: number[][];
  roles?: Record<number, 'front' | 'back' | 'brand_tag' | 'care_label' | 'detail'>;
  error?: string;
}> {
  const masterApiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!masterApiKey) {
    return {
      success: false,
      error: '서버(.env)에 GEMINI_API_KEY가 설정되어 있지 않아 브라우저 자동 분류 결과를 유지합니다.',
    };
  }
  if (!thumbnails.length) {
    return { success: false, error: '분류할 이미지가 없습니다.' };
  }

  const genAI = new GoogleGenerativeAI(masterApiKey);

  const runChunk = async (
    chunk: Array<{ index: number; base64: string; mimeType?: string }>
  ): Promise<{
    groups: number[][];
    roles: Record<string, 'front' | 'back' | 'brand_tag' | 'care_label' | 'detail'>;
  }> => {
    const idxList = chunk.map((c) => c.index);
    const minIdx = idxList[0];
    const maxIdx = idxList[idxList.length - 1];
    const parts: any[] = [
      `당신은 빈티지·구제 의류 대량 촬영 사진 자동 분류 전문가 AI입니다.
아래 순서대로 제공되는 이미지 #${minIdx}부터 #${maxIdx}까지의 사진들을 시각적으로 정밀 비교하여,
"같은 상품(한 벌의 옷/잡화)"에 속하는 사진 번호끼리 그룹 배열로 묶어주세요.

[핵심 분류 규칙]
1. 판매자는 보통 한 상품을 [의류 정면 전체샷(front) -> 후면/디테일(back/detail) -> 브랜드 목택(brand_tag) -> 세탁/소재 케어라벨(care_label)] 순서로 2~6장 촬영한 뒤 다음 상품의 정면 전체샷으로 넘어갑니다.
2. 목택(brand_tag)이나 케어라벨(care_label) 접사 사진 뒤에 새로운 옷의 전체샷이 등장하면 무조건 새로운 상품 그룹으로 분리하세요!
3. 택/라벨 사진이 없더라도 옷의 색상, 로고, 패턴, 종류(예: 자켓 -> 티셔츠 -> 바지)가 달라지면 반드시 새로운 상품 그룹으로 분리하세요!
4. 반대로 같은 옷의 앞면·뒷면·소매 디테일·목택·소재라벨은 배경이나 접사 배율이 달라도 반드시 하나의 그룹으로 묶으세요.
5. 제공된 번호(${idxList.join(', ')})가 단 하나도 빠지거나 중복되지 않고 groups 배열 안에 순서대로 포함되어야 합니다.

반드시 마크다운 백틱 없이 순수 JSON만 반환하세요:
{
  "groups": [[${minIdx}, ${minIdx + 1}], [${minIdx + 2}]],
  "roles": { "${minIdx}": "front", "${minIdx + 1}": "brand_tag" }
}`,
    ];

    for (const item of chunk) {
      parts.push(`이미지 #${item.index}:`);
      parts.push({
        inlineData: {
          data: item.base64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, ''),
          mimeType: item.mimeType || 'image/jpeg',
        },
      });
    }

    const modelCandidates = resolveFastGeminiModelCandidates('grouping');
    let lastErr: any = null;
    for (let i = 0; i < modelCandidates.length; i++) {
      const modelName = modelCandidates[i];
      const startedAt = Date.now();
      try {
        const res = await generateContentFastJson({
          genAI,
          modelName,
          parts,
          timeoutMs: 35000,
          timeoutLabel: `AI 그룹 자동분류(${modelName})`,
        });
        const parsed = parseAiJsonResponse(res.response.text());
        if (!Array.isArray(parsed?.groups) || parsed.groups.length === 0) {
          throw new Error('AI 그룹 응답 형식이 비어 있습니다.');
        }
        console.log(
          `[AI Perf] ai_group_photos model=${modelName} elapsed=${Date.now() - startedAt}ms`
        );
        return {
          groups: parsed.groups.map((g: any[]) =>
            (Array.isArray(g) ? g : []).map((n) => Number(n)).filter((n) => !Number.isNaN(n))
          ),
          roles: parsed.roles || {},
        };
      } catch (err: any) {
        lastErr = err;
        if (isGeminiModelNotFoundError(err)) {
          unavailableGeminiModels.add(modelName);
          continue;
        }
        if (i < modelCandidates.length - 1) {
          await new Promise((r) => setTimeout(r, 600));
        }
      }
    }
    throw lastErr || new Error('AI 그룹 분류 호출 실패');
  };

  try {
    const capped = thumbnails.slice(0, 96);
    const CHUNK_SIZE = 28;
    const mergedGroups: number[][] = [];
    const mergedRoles: Record<number, 'front' | 'back' | 'brand_tag' | 'care_label' | 'detail'> = {};

    if (capped.length <= CHUNK_SIZE) {
      const single = await runChunk(capped);
      for (const [k, v] of Object.entries(single.roles)) {
        mergedRoles[Number(k)] = v;
      }
      return { success: true, groups: single.groups, roles: mergedRoles };
    }

    // 28장 초과 시 1장 오버랩 슬라이딩 윈도우로 경계 상품이 쪼개지지 않게 병합
    for (let start = 0; start < capped.length; start += CHUNK_SIZE - 1) {
      const slice = capped.slice(start, start + CHUNK_SIZE);
      if (slice.length === 0) break;
      const res = await runChunk(slice);
      for (const [k, v] of Object.entries(res.roles)) {
        mergedRoles[Number(k)] = v;
      }
      for (const grp of res.groups) {
        if (grp.length === 0) continue;
        if (mergedGroups.length === 0) {
          mergedGroups.push([...grp]);
          continue;
        }
        const prevGrp = mergedGroups[mergedGroups.length - 1];
        const overlapIdx = prevGrp[prevGrp.length - 1];
        if (grp.includes(overlapIdx)) {
          for (const id of grp) {
            if (!prevGrp.includes(id)) prevGrp.push(id);
          }
        } else {
          const fresh = grp.filter((id) => !mergedGroups.some((mg) => mg.includes(id)));
          if (fresh.length > 0) mergedGroups.push(fresh);
        }
      }
      if (start + CHUNK_SIZE >= capped.length) break;
    }

    return {
      success: true,
      groups: mergedGroups,
      roles: mergedRoles,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'AI 그룹 분류 중 오류가 발생했습니다.' };
  }
}
