import { dbStore } from '../../db/store.js';
import type { AiFittingOptions } from '../../../../shared/types.js';

/**
 * [server/src/services/ai/aiFittingEngine.ts]
 * 밴드어드민의 4대 리얼리즘 AI 가상 피팅(모델 착샷) 엔진 TypeScript 이식 모듈
 *
 * 왜 실측 비율 연산(parseGarmentRealMeasurements)을 프롬프트에 주입하는가:
 * - 단순히 "모델에게 이 옷을 입혀줘"라고 요청하면 큰 오버핏(105~110) 빈티지 의류가
 *   작은 슬림핏으로 축소 왜곡되어 구매자 반품(핏 불일치)을 유발합니다.
 * - 실제 가슴단면·총장과 모델 신장(cm)·5단계 체형의 여유분(Ease cm)을 정량 계산해
 *   드롭숄더 각도와 밑단 기장 위치(골반/힙 커버)를 정확히 제어합니다.
 */

const unavailableImageModelsMap = new Map<string, number>();
const UNAVAILABLE_MODEL_TTL_MS = 15 * 60 * 1000;
const preferredImageConfigIdxMap = new Map<string, number>();

function withTimeout<T>(promise: Promise<T>, ms: number, label = 'AI 착샷'): Promise<T> {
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

export function validateTopOnlyForVirtualTryOn(productMeta: {
  category?: string;
  productName?: string;
}): { allowed: boolean; error?: string } {
  const cat = String(productMeta.category || '').trim();
  const name = String(productMeta.productName || '').trim();
  if (/^(하의|신발|가방|액세서리|모자)\s*>/.test(cat)) {
    return {
      allowed: false,
      error: `하의·신발·잡화 카테고리(${cat})는 핏 왜곡 방지를 위해 AI 모델 착샷 생성이 제한됩니다. 상의·아우터·원피스 상품에 사용해 주세요.`,
    };
  }
  if (!cat && /(청바지|슬랙스|데님팬츠|조거팬츠|반바지|스니커즈|운동화|백팩|크로스백|볼캡|비니)$/.test(name)) {
    return {
      allowed: false,
      error: '하의 및 잡화 상품은 AI 모델 착샷 생성이 제한됩니다 (상의·아우터 전용).',
    };
  }
  return { allowed: true };
}

function resolveFitRuleForPrompt(
  productMeta: {
    gender?: string;
    size?: string;
    realSize?: string;
    productName?: string;
  },
  resolvedGender: '남성' | '여성',
  bodyType: AiFittingOptions['bodyType'],
  heightCm: number
) {
  const isFemale = resolvedGender === '여성';
  const safeHeight = heightCm > 0 ? heightCm : isFemale ? 162 : 177;

  let chestWidthCm = isFemale ? 50 : 56;
  let totalLengthCm = isFemale ? 61 : 70;

  if (productMeta.realSize) {
    const nums = productMeta.realSize
      .split(/[,/]/)
      .map((s) => parseFloat(s.replace(/[^0-9.]/g, '')))
      .filter((n) => !isNaN(n) && n > 0);
    if (nums[0] && nums[0] >= 33 && nums[0] <= 85) chestWidthCm = nums[0];
    if (nums[1] && nums[1] >= 34 && nums[1] <= 140) totalLengthCm = nums[1];
  }

  const garmentCirc = chestWidthCm * 2;
  const frameMap = isFemale
    ? { level_1: 78, level_2: 80, level_3: 82, level_4: 84, level_5: 86 }
    : { level_1: 88, level_2: 93, level_3: 98, level_4: 103, level_5: 108 };
  const modelFrame = frameMap[bodyType] || (isFemale ? 80 : 93);
  const easeCm = Math.round(garmentCirc - modelFrame);
  const lengthRatio = totalLengthCm / safeHeight;

  let fitSummary = `${resolvedGender} ${safeHeight}cm · 스탠다드 정핏`;
  let silhouetteDesc =
    '어깨 봉제선이 모델 어깨 끝에 자연스럽게 맞고 품이 단정하게 떨어지는 스탠다드 핏으로 연출하세요.';

  if (easeCm >= 28) {
    fitSummary = `${resolvedGender} ${safeHeight}cm · 루즈 빅 오버핏 (단면 ${chestWidthCm}cm)`;
    silhouetteDesc = `의류 둘레 여유분이 +${easeCm}cm인 오버사이즈 의류이므로 절대 슬림하게 축소하지 말고, 어깨선이 5~8cm 드롭되며 품과 소매에 여유로운 주름이 잡히는 오버핏으로 표현하세요.`;
  } else if (easeCm >= 16) {
    fitSummary = `${resolvedGender} ${safeHeight}cm · 세미 오버핏 (단면 ${chestWidthCm}cm)`;
    silhouetteDesc = `어깨선이 2~4cm 자연스럽게 드롭되고 몸통에 편안한 여유(+${easeCm}cm)가 흐르는 세미 오버핏으로 표현하세요.`;
  } else if (easeCm < 6) {
    fitSummary = `${resolvedGender} ${safeHeight}cm · 슬림·정핏 (단면 ${chestWidthCm}cm)`;
    silhouetteDesc = `의류 단면(${chestWidthCm}cm)이 슬림하므로 부풀리지 말고 상체 실루엣을 따라 깔끔하게 밀착되는 슬림 정핏으로 표현하세요.`;
  }

  let hemLandmark = '벨트라인~골반 중간선(Mid-hip level)';
  if (lengthRatio < 0.32) hemLandmark = '허리선 부근 세미크롭 기장(Cropped waistline)';
  else if (lengthRatio > 0.44) hemLandmark = '엉덩이를 충분히 덮는 루즈 기장(Full-hip covering length)';

  return { safeHeight, fitSummary, silhouetteDesc, hemLandmark };
}

const BG_THEME_PROMPTS: Record<AiFittingOptions['backgroundTheme'], { label: string; desc: string }> = {
  minimal_studio: {
    label: '화이트 미니멀 호리존',
    desc: '깨끗하고 매트한 오프화이트·웜그레이 톤 한국 패션 쇼핑몰 실내 자연광 벽면 앞 (과도한 스튜디오 조명 기구 노출 금지)',
  },
  warm_wood: {
    label: '우드·아이보리 쇼룸',
    desc: '따뜻한 화이트 벽면과 내추럴 우드 톤 바닥이 살짝 보이는 감성 빈티지 편집샵 실내 자연광 공간',
  },
  street_daylight: {
    label: '성수·한남 데이라이트 거리',
    desc: '은은한 주간 자연광이 비치는 차분한 회백색 건물 외벽과 보도블록 거리 배경 (배경 과도한 블러 금지, 실제 아이폰 심도)',
  },
  concrete_loft: {
    label: '모던 콘크리트 로프트',
    desc: '차분한 노출 콘크리트 질감 벽면과 부드러운 창가 자연광이 들어오는 미니멀 로프트 쇼룸',
  },
  mirror_room: {
    label: '감성 피팅룸 무드',
    desc: '단정한 베이지·그레이 톤 미니멀 드레스룸 벽면 앞 자연스러운 직립 피팅 컷',
  },
};

const BODY_TYPE_DESC: Record<AiFittingOptions['bodyType'], string> = {
  level_1: '슬렌더하고 가녀린 마른 체형',
  level_2: '균형 잡힌 깔끔한 슬림 스탠다드 체형',
  level_3: '현실적이고 자연스러운 표준 체형',
  level_4: '탄탄하고 건강미 있는 세미 애슬레틱/볼륨 체형',
  level_5: '골격이 크고 당당한 글래머/머슬 체형',
};

const MOOD_BOTTOM_COORDI: Record<AiFittingOptions['stylingMood'], string> = {
  auto: '상의 색감과 자연스럽게 어울리는 뉴트럴 톤 와이드 데님 팬츠 또는 깔끔한 슬랙스와 단정한 스니커즈',
  clean_minimal: '군더더기 없는 차콜/크림 와이드 슬랙스와 미니멀 레더 더비슈즈 또는 깔끔한 화이트 스니커즈',
  street_casual: '트렌디한 워싱 와이드 데님 팬츠 또는 나일론 카고 팬츠와 어반 러닝 스니커즈',
  amekaji_vintage: '빈티지 무드의 치노 팬츠 또는 생지 데님 팬츠와 클래식 워크슈즈/스니커즈',
  preppy_classic: '단정한 스트레이트 치노 팬츠 또는 네이비/그레이 슬랙스와 클래식 로퍼/스니커즈',
};

export async function generateVirtualTryOnOnServer(params: {
  garmentBase64: string;
  garmentMimeType?: string;
  options: Partial<AiFittingOptions>;
  productMeta: {
    gender?: string;
    size?: string;
    realSize?: string;
    productName?: string;
    category?: string;
    brand?: string;
  };
  userId?: number;
  username?: string;
}): Promise<{
  success: boolean;
  imageBase64?: string;
  mimeType?: string;
  appliedBgLabel?: string;
  appliedFitSummary?: string;
  error?: string;
}> {
  const masterApiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!masterApiKey) {
    return {
      success: false,
      error: '서버(.env)에 GEMINI_API_KEY가 설정되지 않았습니다.',
    };
  }

  const check = validateTopOnlyForVirtualTryOn(params.productMeta);
  if (!check.allowed) {
    return { success: false, error: check.error };
  }

  const resolvedGender: '남성' | '여성' =
    params.options.gender === '여성' ||
    (params.options.gender !== '남성' && String(params.productMeta.gender || '').includes('여'))
      ? '여성'
      : '남성';

  const bodyType = params.options.bodyType || 'level_2';
  const bgKey = params.options.backgroundTheme || 'minimal_studio';
  const moodKey = params.options.stylingMood || 'auto';
  const zipperState = params.options.zipperState || 'auto';

  const bgInfo = BG_THEME_PROMPTS[bgKey] || BG_THEME_PROMPTS.minimal_studio;
  const { safeHeight, fitSummary, silhouetteDesc, hemLandmark } = resolveFitRuleForPrompt(
    params.productMeta,
    resolvedGender,
    bodyType,
    Number(params.options.heightCm) || 0
  );

  const isOuter = /아우터|자켓|점퍼|바람막이|가디건|코트|패딩|집업|져지/.test(
    `${params.productMeta.category || ''} ${params.productMeta.productName || ''}`
  );
  const zipInstruction =
    isOuter && zipperState === 'open'
      ? '- 아우터 앞 지퍼/단추를 자연스럽게 오픈하여 안에 깔끔한 무지 화이트/아이보리 이너 티셔츠가 살짝 보이도록 연출하되, 원본에 없는 가짜 안감 패턴은 절대 창조하지 마세요.'
      : '- 원본 사진의 잠금 상태 그대로 단정하게 착용시켜 로고와 전면 디테일이 선명히 보이게 하세요.';

  const fullPrompt = `
[필수 지시: 원본 빈티지 의류 1:1 복제 실사 착용 화보 생성]
첨부된 첫 번째 사진 속 실제 의류(색상, 워싱, 원단 직조감, 로고 위치·크기, 포켓, 지퍼/단추, 시보리 디테일)를 단 1%의 변형이나 재창조 없이 그대로 착용한 한국인 패션 쇼핑몰 무보정 아이폰 실사 착용샷(3:4 세로 비율)을 생성하세요.

1. 모델 및 크롭 구도:
- 모델: 20대 한국인 ${resolvedGender} 피팅 모델, 키 ${safeHeight}cm, ${BODY_TYPE_DESC[bodyType]}
- 구도: 코 아래 입술·턱선부터 허벅지 중간~무릎 위까지 나오는 자연스러운 한국 온라인 편집샵 데일리 착장 컷 (눈 위 상단 얼굴 크롭 또는 자연스러운 정면 응시, 과장된 모델 포즈 금지)
- 양팔 위치 고정: 왼팔과 오른팔 총 2개의 팔만 해부학적으로 정확히 표현하고 양손은 자연스럽게 몸 옆으로 내리거나 한 손만 가볍게 바지 주머니 입구에 걸치세요.

2. 실측 기반 정밀 핏 반영 (${fitSummary}):
- ${silhouetteDesc}
- 의류 밑단 끝선 위치: ${hemLandmark}
${zipInstruction}

3. 하의 코디 & 배경 & 카메라 광학:
- 하의 매칭: ${MOOD_BOTTOM_COORDI[moodKey]}
- 촬영 공간: ${bgInfo.desc}
- 카메라 톤: AI 뷰티 필터나 과채도 없이 실제 iPhone 후면 카메라로 찍은 뉴트럴 화이트밸런스, 매트하고 사실적인 원단 질감과 자연스러운 그림자를 표현하세요. 이미지 안에 어떠한 텍스트나 워터마크도 넣지 마세요.
`.trim();

  const rawBase64 = params.garmentBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
  const mimeType = params.garmentMimeType || 'image/jpeg';

  const allCandidates = [
    process.env.GEMINI_IMAGE_MODEL,
    'gemini-2.5-flash-image',
    'gemini-2.0-flash-exp-image-generation',
  ].filter((v, idx, arr): v is string => Boolean(v) && arr.indexOf(v) === idx);

  const nowMs = Date.now();
  const activeModels = allCandidates.filter((m) => {
    const until = unavailableImageModelsMap.get(m);
    return !until || nowMs >= until;
  });
  const modelsToTry = activeModels.length > 0 ? activeModels : allCandidates;

  let lastError: any = null;

  for (const modelName of modelsToTry) {
    const genConfigs = [
      {
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: '3:4' },
        thinkingConfig: { thinkingBudget: 0 },
      },
      {
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: '3:4' },
      },
      {
        responseModalities: ['TEXT', 'IMAGE'],
      },
    ];

    const startIdx = preferredImageConfigIdxMap.get(modelName) || 0;
    for (let cfgIdx = startIdx; cfgIdx < genConfigs.length; cfgIdx++) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          modelName
        )}:generateContent?key=${encodeURIComponent(masterApiKey)}`;

        const res = await withTimeout(
          fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  role: 'user',
                  parts: [
                    { inlineData: { mimeType, data: rawBase64 } },
                    { text: fullPrompt },
                  ],
                },
              ],
              generationConfig: genConfigs[cfgIdx],
              safetySettings: [
                { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
              ],
            }),
          }),
          60000,
          `AI 착샷(${modelName})`
        );

        if (res.ok) {
          const json: any = await res.json();
          const usage = json?.usageMetadata || {};
          const parts = json?.candidates?.[0]?.content?.parts || [];
          const imgPart = parts.find(
            (p: any) => (p.inlineData && p.inlineData.data) || (p.inline_data && p.inline_data.data)
          );

          await dbStore.recordTokenUsage({
            userId: params.userId || 0,
            username: params.username || '',
            feature: 'ai_fitting',
            modelName,
            inputTokens: Number(usage.promptTokenCount || 1600),
            outputTokens: Number(usage.candidatesTokenCount || (imgPart ? 1290 : 0)),
          });

          if (imgPart) {
            preferredImageConfigIdxMap.set(modelName, cfgIdx);
            const inline = imgPart.inlineData || imgPart.inline_data;
            return {
              success: true,
              imageBase64: inline.data,
              mimeType: inline.mimeType || inline.mime_type || 'image/png',
              appliedBgLabel: bgInfo.label,
              appliedFitSummary: fitSummary,
            };
          }
          break;
        } else {
          const errText = await res.text().catch(() => '');
          lastError = new Error(`(${modelName}) HTTP ${res.status}: ${errText.slice(0, 180)}`);
          if (res.status === 404 || res.status === 403) {
            unavailableImageModelsMap.set(modelName, Date.now() + UNAVAILABLE_MODEL_TTL_MS);
            break;
          }
          if (res.status !== 400) break;
        }
      } catch (err: any) {
        lastError = err;
        break;
      }
    }
  }

  return {
    success: false,
    error: lastError?.message || 'AI 모델 착샷 이미지 생성에 실패했습니다. 잠시 후 다시 시도해 주세요.',
  };
}
