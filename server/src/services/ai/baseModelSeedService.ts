import type { GarmentVolumeTier } from '../../../../shared/types.js';
import { dbStore } from '../../db/store.js';
import { uploadBase64Image } from '../../storage/storageService.js';

/**
 * [server/src/services/ai/baseModelSeedService.ts]
 * Track 1(FASHN VTON v1.5) 공용 베이스 모델 뱅크 60종 자동 시드 생성 서비스
 *
 * 왜 60종 표준 매트릭스가 필요한가:
 * 1) 기본 흰티(inner_light) 40종 = 남/여(2) × Lv.2/Lv.4(2) × 10대 실내·야외 배경:
 *    티셔츠·셔츠·니트 등 경량~미들 상의의 80% 이상을 셀러가 원하는 체형·배경으로 즉시 합성할 수 있습니다.
 * 2) 아우터 체급별 특화 20종 = 슬림아우터(6) + 미드아우터(6) + 헤비패딩(8):
 *    두꺼운 패딩·자켓을 얇은 흰티 모델에 억지로 씌우거나, 반대로 패딩 모델에 반팔티를 입힐 때 생기는
 *    어깨·가슴 부피 잔상을 물리적으로 차단합니다.
 * 3) 멱등성(Idempotency) 보장:
 *    이미 DB에 등록된 공용 모델의 label을 대조해 누락된 프리셋만 선별 생성하므로,
 *    배치를 여러 번 나누어 실행해도 중복 모델이 절대 쌓이지 않습니다.
 */

export interface PublicVtonBasePreset {
  key: string;
  label: string;
  gender: '여성' | '남성';
  heightCm: number;
  bodyType: 'level_2' | 'level_4';
  volumeTier: GarmentVolumeTier;
  bgKey: BaseModelBgKey;
  bgLabel: string;
  isOutdoor: boolean;
}

export type BaseModelBgKey =
  | 'home_mirror'
  | 'fitting_room'
  | 'cafe_lounge'
  | 'concrete_studio'
  | 'studio'
  | 'daylight'
  | 'seongsu_concrete'
  | 'hongdae_alley'
  | 'garosugil_wall'
  | 'hannam_terrace';

interface BgMeta {
  key: BaseModelBgKey;
  label: string;
  isOutdoor: boolean;
  promptDesc: string;
}

const BASE_MODEL_BACKGROUNDS: readonly BgMeta[] = [
  {
    key: 'home_mirror',
    label: '개인 옷방',
    isOutdoor: false,
    promptDesc:
      'Clean, tidy Korean 20s-30s personal dressing room with off-white/warm-wood walls and a minimal silver/wood clothing rack softly visible in the background at natural distance (NO mirror frame, NO smartphone, pure third-person snap)',
  },
  {
    key: 'fitting_room',
    label: '편집샵 쇼룸',
    isOutdoor: false,
    promptDesc:
      'Contemporary Seongsu/Hannam Korean select-shop showroom interior with muted off-white matte plaster wall, understated minimal steel garment rack softly behind, even neutral daylight-white store lighting (no harsh spotlights)',
  },
  {
    key: 'cafe_lounge',
    label: '감성 카페',
    isOutdoor: false,
    promptDesc:
      'Minimal Korean aesthetic cafe interior in Yeonnam/Seongsu with matte warm off-white plaster wall and subtle natural oak wood trim, soft natural daytime window light (no yellow/orange mood lamps, no clutter or customers)',
  },
  {
    key: 'concrete_studio',
    label: '콘크리트 스튜디오',
    isOutdoor: false,
    promptDesc:
      'Minimal matte cool-grey exposed concrete wall indoor space lit by soft diffused window daylight, uncluttered architectural floor-to-wall background without harsh studio strobes',
  },
  {
    key: 'studio',
    label: '화이트/베이지 벽면',
    isOutdoor: false,
    promptDesc:
      'Clean minimal matte off-white and warm-beige architectural interior wall with soft even natural indoor ambient light, subtle natural wall texture, zero glare or artificial studio rim lighting',
  },
  {
    key: 'daylight',
    label: '자연광 창가 옷방',
    isOutdoor: false,
    promptDesc:
      'Bright minimal Korean white-and-light-wood dressing room near a large window with soft diffused indirect natural daylight illuminating the matte off-white wall and clean minimalist room interior',
  },
  {
    key: 'seongsu_concrete',
    label: '성수동 시멘트',
    isOutdoor: true,
    promptDesc:
      'Clean raw architectural grey cement exterior building wall in a quiet Seongsu-dong Seoul street, standing 1.2m in front of the wall in even open-shade outdoor daylight (zero street signs, zero text, zero passersby, zero cars)',
  },
  {
    key: 'hongdae_alley',
    label: '홍대/연남 골목',
    isOutdoor: true,
    promptDesc:
      'Quiet residential Yeonnam-dong / Hongdae alley featuring a clean muted vintage red-brick and cream plaster exterior wall 1.2m behind the model, soft overcast outdoor daylight (no shop signage, no text, no pedestrians)',
  },
  {
    key: 'garosugil_wall',
    label: '가로수길 쇼룸',
    isOutdoor: true,
    promptDesc:
      'Upscale Sinsa Garosugil showroom exterior with clean matte off-white/light-beige architectural limestone and plaster facade 1.2m behind the model, neutral open-shade daylight (no text, no logos, no pedestrians)',
  },
  {
    key: 'hannam_terrace',
    label: '한남/청담 거리',
    isOutdoor: true,
    promptDesc:
      'Quiet Hannam-dong / Cheongdam-dong boutique street exterior featuring refined matte warm-wood slats and smooth architectural concrete wall 1.2m behind the model, calm open-shade natural daylight (no signage, no crowds)',
  },
] as const;

const BG_MAP: Record<BaseModelBgKey, BgMeta> = BASE_MODEL_BACKGROUNDS.reduce(
  (acc, item) => {
    acc[item.key] = item;
    return acc;
  },
  {} as Record<BaseModelBgKey, BgMeta>
);

const GENDERS: ReadonlyArray<{ gender: '여성' | '남성'; code: 'f' | 'm'; heightCm: number }> = [
  { gender: '여성', code: 'f', heightCm: 160 },
  { gender: '남성', code: 'm', heightCm: 176 },
];

const BODY_TYPES: ReadonlyArray<{ bodyType: 'level_2' | 'level_4'; lvTag: 'Lv.2' | 'Lv.4' }> = [
  { bodyType: 'level_2', lvTag: 'Lv.2' },
  { bodyType: 'level_4', lvTag: 'Lv.4' },
];

function buildCanonicalPresets(): PublicVtonBasePreset[] {
  const presets: PublicVtonBasePreset[] = [];

  // 1) 기본 흰티 (inner_light) — 40 presets (2 genders × 2 bodyTypes × 10 backgrounds)
  for (const g of GENDERS) {
    for (const b of BODY_TYPES) {
      for (const bg of BASE_MODEL_BACKGROUNDS) {
        presets.push({
          key: `white_tee_${g.code}_${b.bodyType}_${bg.key}`,
          label: `기본흰티 · ${g.gender} ${b.lvTag} · ${bg.label}`,
          gender: g.gender,
          heightCm: g.heightCm,
          bodyType: b.bodyType,
          volumeTier: 'inner_light',
          bgKey: bg.key,
          bgLabel: bg.label,
          isOutdoor: bg.isOutdoor,
        });
      }
    }
  }

  // 2) 슬림 아우터 (slim_outer) — 6 presets (3 여성 + 3 남성)
  const slimSpecs: ReadonlyArray<{ bodyType: 'level_2' | 'level_4'; lvTag: 'Lv.2' | 'Lv.4'; bgKey: BaseModelBgKey }> = [
    { bodyType: 'level_2', lvTag: 'Lv.2', bgKey: 'home_mirror' },
    { bodyType: 'level_2', lvTag: 'Lv.2', bgKey: 'seongsu_concrete' },
    { bodyType: 'level_4', lvTag: 'Lv.4', bgKey: 'fitting_room' },
  ];
  for (const g of GENDERS) {
    for (const spec of slimSpecs) {
      const bg = BG_MAP[spec.bgKey];
      presets.push({
        key: `slim_outer_${g.code}_${spec.bodyType}_${bg.key}`,
        label: `슬림아우터 · ${g.gender} ${spec.lvTag} · ${bg.label}`,
        gender: g.gender,
        heightCm: g.heightCm,
        bodyType: spec.bodyType,
        volumeTier: 'slim_outer',
        bgKey: bg.key,
        bgLabel: bg.label,
        isOutdoor: bg.isOutdoor,
      });
    }
  }

  // 3) 미드 아우터 (mid_outer) — 6 presets (3 여성 + 3 남성)
  const midSpecs: ReadonlyArray<{ bodyType: 'level_2' | 'level_4'; lvTag: 'Lv.2' | 'Lv.4'; bgKey: BaseModelBgKey }> = [
    { bodyType: 'level_2', lvTag: 'Lv.2', bgKey: 'concrete_studio' },
    { bodyType: 'level_2', lvTag: 'Lv.2', bgKey: 'hongdae_alley' },
    { bodyType: 'level_4', lvTag: 'Lv.4', bgKey: 'garosugil_wall' },
  ];
  for (const g of GENDERS) {
    for (const spec of midSpecs) {
      const bg = BG_MAP[spec.bgKey];
      presets.push({
        key: `mid_outer_${g.code}_${spec.bodyType}_${bg.key}`,
        label: `미드아우터 · ${g.gender} ${spec.lvTag} · ${bg.label}`,
        gender: g.gender,
        heightCm: g.heightCm,
        bodyType: spec.bodyType,
        volumeTier: 'mid_outer',
        bgKey: bg.key,
        bgLabel: bg.label,
        isOutdoor: bg.isOutdoor,
      });
    }
  }

  // 4) 헤비 아우터 (heavy_outer) — 8 presets (2 genders × 2 bodyTypes × 2 backgrounds)
  for (const g of GENDERS) {
    for (const b of BODY_TYPES) {
      const heavyBgs: BaseModelBgKey[] =
        b.bodyType === 'level_2'
          ? ['fitting_room', 'seongsu_concrete']
          : ['fitting_room', 'hannam_terrace'];
      for (const bgKey of heavyBgs) {
        const bg = BG_MAP[bgKey];
        presets.push({
          key: `heavy_outer_${g.code}_${b.bodyType}_${bg.key}`,
          label: `헤비패딩 · ${g.gender} ${b.lvTag} · ${bg.label}`,
          gender: g.gender,
          heightCm: g.heightCm,
          bodyType: b.bodyType,
          volumeTier: 'heavy_outer',
          bgKey: bg.key,
          bgLabel: bg.label,
          isOutdoor: bg.isOutdoor,
        });
      }
    }
  }

  return presets;
}

/**
 * 구제핏 Track 1(FASHN VTON v1.5) 표준 공용 베이스 모델 60종 정규 매트릭스
 * (기본흰티 40 + 슬림아우터 6 + 미드아우터 6 + 헤비패딩 8 = 60)
 */
export const PUBLIC_VTON_BASE_PRESETS: readonly PublicVtonBasePreset[] = buildCanonicalPresets();

/**
 * FASHN VTON v1.5 가상 피팅 호환성을 극대화한 베이스 모델 실사 생성 프롬프트 빌더
 * - 왜 넥다운 + 양팔 자연 하강 + 무지 의류로 고정하는가:
 *   1) 가슴·허리·어깨를 가리는 팔짱·스마트폰·머리카락이 있으면 VTON 인페인팅 마스크가 훼손됩니다.
 *   2) 로고·패턴·오픈 지퍼가 없는 깔끔한 무지 의류 위에서 신상품 전사 정밀도가 가장 높게 나옵니다.
 */
export function buildBaseModelSeedPrompt(preset: PublicVtonBasePreset): string {
  const bg = BG_MAP[preset.bgKey];
  const isFemale = preset.gender === '여성';

  const bodySilhouette = isFemale
    ? preset.bodyType === 'level_4'
      ? `Korean female fashion model in her 20s-30s, height ${preset.heightCm}cm, toned slim waist and slender arms with a fuller shapely D-cup bust and balanced natural hip line (semi-glamour Korean fashion model proportion, zero overweight distortion)`
      : `Korean female fashion model in her 20s-30s, height ${preset.heightCm}cm, slender lean build with slim arms, narrow waist, and natural C-cup proportion`
    : preset.bodyType === 'level_4'
      ? `Korean male fashion model in his 20s-30s, height ${preset.heightCm}cm, athletic semi-muscular build with broader structured straight shoulders, toned chest, and slim waist (lean athletic, not bulky)`
      : `Korean male fashion model in his 20s-30s, height ${preset.heightCm}cm, lean Korean fashion model build with clean straight shoulders and slim waist`;

  const hairRule = isFemale
    ? 'Hair (natural dark brown or soft black) neatly swept completely behind the shoulders or tied back cleanly so ZERO hair falls onto the front chest, collar, or shoulders.'
    : 'Clean natural Korean short hairstyle visible only near the nape/jawline edge, completely clear of the garment collar.';

  let garmentDesc = '';
  switch (preset.volumeTier) {
    case 'inner_light':
      garmentDesc =
        'Clean, completely unbranded, plain solid white crewneck cotton short-sleeve t-shirt (ZERO logos, ZERO text, ZERO graphics, ZERO chest pockets; crisp natural matte cotton weave and tidy regular-to-relaxed drape).';
      break;
    case 'slim_outer':
      garmentDesc =
        'Clean, completely unbranded, plain solid light-heather-grey crewneck cotton sweatshirt (ZERO logos, ZERO text, ZERO graphics, ZERO hood strings; tidy regular fit with clean ribbed collar, cuffs, and hem).';
      break;
    case 'mid_outer':
      garmentDesc =
        'Clean, completely unbranded, plain solid matte charcoal-black minimal blouson zip jacket, FULLY ZIPPED CLOSED from hem to collar (ZERO logos, ZERO text, ZERO patches, ZERO bright hardware; clean regular-relaxed silhouette).';
      break;
    case 'heavy_outer':
      garmentDesc =
        'Clean, completely unbranded, plain solid matte black voluminous winter short down puffer jacket, FULLY ZIPPED CLOSED from hem to collar (realistic winter down baffle loft and warm volume, ZERO logos, ZERO text, ZERO patches).';
      break;
  }

  const lightingDesc = bg.isOutdoor
    ? 'Even, calm open-shade natural outdoor daylight (5400K neutral white balance), zero harsh direct sunlight hotspots or rim light.'
    : 'Soft, even neutral indoor ambient daylight (5000K neutral white balance), zero orange/yellow tint, zero harsh studio flash.';

  return [
    'Generate a single ultra-realistic, unedited vertical 3:4 portrait fashion photograph shot on an iPhone 15 Pro 24mm main camera from about 1.8 meters away.',
    '',
    '[1. FRAMING & COMPOSITION — STRICT NECK-DOWN VTON BASE]',
    '- Vertical 3:4 portrait crop strictly framed from BELOW THE CHIN / LOWER JAWLINE down to MID-THIGH / UPPER-KNEE.',
    '- NO face, NO eyes, NO nose, NO forehead visible (only the lower jawline edge and neck at the very top edge of the frame).',
    '- Pure third-person candid lookbook snap: NO mirror, NO smartphone or camera held in hand.',
    '- Keep clean safety margins on left and right so both shoulders, sleeves, and torso fit fully inside the frame with zero cropping.',
    '',
    '[2. POSE & ANATOMY — VTON MASKING OPTIMIZED]',
    '- Model standing upright facing straight forward toward the camera (0 to 8 degrees natural front angle).',
    '- BOTH ARMS relaxed straight down naturally along the sides of the body with hands gently resting away from the torso.',
    '- STRICTLY FORBIDDEN: crossing arms, hands in pockets, hands on waist/chest, holding a phone or bag, extra limbs, or anything obstructing the front of the upper garment.',
    '- Exactly two natural arms and two natural hands cleanly separated from the torso silhouette.',
    '',
    '[3. MODEL SILHOUETTE & GROOMING]',
    `- Body build: ${bodySilhouette}.`,
    `- Hair: ${hairRule}`,
    '- Natural matte Korean skin texture with zero airbrushing, zero waxy plastic shine, zero jewelry or accessories.',
    '',
    '[4. UPPER GARMENT & BOTTOMS]',
    `- Upper garment: ${garmentDesc}`,
    '- Bottoms: Versatile 4-season full-length neutral wide-fit pants (washed dark indigo or charcoal wide-leg denim jeans, or matte charcoal wide-leg tailored slacks). NEVER shorts, NEVER tight skinny jeans or leggings.',
    '',
    '[5. BACKGROUND & REALISTIC CAMERA OPTICS]',
    `- Setting: ${bg.promptDesc}.`,
    `- Lighting: ${lightingDesc}`,
    '- True-to-life muted neutral iPhone color science, natural matte fabric weave micro-texture, subtle realistic smartphone depth of field.',
    '- ZERO watermarks, ZERO text overlays, ZERO borders, ZERO AI beauty filters.',
  ].join('\n');
}

const GEMINI_REQUEST_TIMEOUT_MS = 45_000;
const GEMINI_RETRY_BACKOFF_MS = 2_000;
const GEMINI_MAX_ATTEMPTS = 2;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface GeneratedImageResult {
  imageBase64: string;
  mimeType: string;
  modelUsed: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * Gemini REST API 직접 호출로 3:4 세로 실사 베이스 모델 이미지 1장을 생성합니다.
 * - 후보 모델 및 generationConfig 폴백 순서를 지원하며 45초 타임아웃과 429/5xx 재시도(최대 2회)를 수행합니다.
 */
async function generateBaseModelImageWithGemini(prompt: string): Promise<GeneratedImageResult> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('서버에 GEMINI_API_KEY 환경변수가 설정되지 않았습니다.');
  }

  const candidateModels = [
    (process.env.GEMINI_IMAGE_MODEL || '').trim(),
    'gemini-nano-banana-2.1',
    'gemini-2.5-flash-image',
  ].filter((v, idx, arr): v is string => Boolean(v) && arr.indexOf(v) === idx);

  const generationConfigs: Array<Record<string, unknown>> = [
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
      imageConfig: { aspectRatio: '3:4' },
    },
  ];

  let lastError: Error = new Error('Gemini 이미지 생성에 실패했습니다.');

  for (const modelName of candidateModels) {
    let moveToNextModel = false;

    for (let cfgIdx = 0; cfgIdx < generationConfigs.length; cfgIdx++) {
      const generationConfig = generationConfigs[cfgIdx];

      for (let attempt = 1; attempt <= GEMINI_MAX_ATTEMPTS; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), GEMINI_REQUEST_TIMEOUT_MS);

        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              contents: [
                {
                  role: 'user',
                  parts: [{ text: prompt }],
                },
              ],
              generationConfig,
              safetySettings: [
                { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
              ],
            }),
          });

          if (res.ok) {
            const json: any = await res.json();
            const usageMeta = json?.usageMetadata || {};
            const candidate = json?.candidates?.[0];
            const parts: any[] = candidate?.content?.parts || [];
            const imgPart = parts.find(
              (p) => (p?.inlineData && p.inlineData.data) || (p?.inline_data && p.inline_data.data)
            );

            if (imgPart) {
              const inline = imgPart.inlineData || imgPart.inline_data;
              const inputTokens = Number(usageMeta.promptTokenCount) || 800;
              const outputTokens =
                (Number(usageMeta.candidatesTokenCount) || 1290) +
                (Number(usageMeta.thoughtsTokenCount) || 0);
              return {
                imageBase64: String(inline.data),
                mimeType: String(inline.mimeType || inline.mime_type || 'image/png'),
                modelUsed: modelName,
                inputTokens,
                outputTokens,
              };
            }

            const finishReason = String(candidate?.finishReason || '');
            lastError = new Error(
              finishReason
                ? `(${modelName}) 이미지 미반환 (${finishReason})`
                : `(${modelName}) 모델이 이미지를 반환하지 않았습니다.`
            );
            if (/SAFETY|PROHIBITED|BLOCKLIST|RECITATION/i.test(finishReason)) {
              throw lastError;
            }
            moveToNextModel = true;
            break;
          }

          const errText = await res.text().catch(() => '');
          lastError = new Error(`(${modelName}) HTTP ${res.status}: ${errText.slice(0, 200)}`);

          // 404/403은 모델 미지원·권한없음이므로 즉시 다음 모델로 전환
          if (res.status === 404 || res.status === 403) {
            moveToNextModel = true;
            break;
          }

          // 400 파라미터 미지원 시 다음 generationConfig 폴백 시도
          const isUnsupportedConfig =
            res.status === 400 &&
            cfgIdx + 1 < generationConfigs.length &&
            /(thinkingConfig|thinking_config|thinkingBudget|thinking_budget|responseModalities|response_modalities|imageConfig|aspectRatio|aspect_ratio|only IMAGE|INVALID_ARGUMENT)/i.test(
              errText
            );
          if (isUnsupportedConfig) {
            break;
          }

          // 429 / 5xx 일시 장애 시 백오프 후 재시도
          const isRetryable = res.status === 429 || res.status >= 500;
          if (isRetryable && attempt < GEMINI_MAX_ATTEMPTS) {
            await sleep(GEMINI_RETRY_BACKOFF_MS);
            continue;
          }

          moveToNextModel = true;
          break;
        } catch (err: any) {
          const isAbort = err?.name === 'AbortError';
          lastError = isAbort
            ? new Error(`(${modelName}) 응답 시간 초과 (45초)`)
            : err instanceof Error
              ? err
              : new Error(String(err));

          if (/SAFETY|PROHIBITED|BLOCKLIST|RECITATION/i.test(lastError.message)) {
            throw lastError;
          }

          if (attempt < GEMINI_MAX_ATTEMPTS) {
            await sleep(GEMINI_RETRY_BACKOFF_MS);
            continue;
          }

          moveToNextModel = true;
          break;
        } finally {
          clearTimeout(timer);
        }
      }

      if (moveToNextModel) break;
    }
  }

  throw lastError;
}

export interface SeedTierSummary {
  target: number;
  existing: number;
  missing: number;
}

export interface SeedBaseModelStatusResult {
  totalTarget: number;
  existingCount: number;
  missingCount: number;
  missingKeys: string[];
  byVolumeTier: Record<GarmentVolumeTier, SeedTierSummary>;
}

/**
 * 공용 모델 뱅크(60종 목표) 대비 현재 DB 등록 현황 및 누락 프리셋 목록을 조회합니다.
 */
export async function getSeedBaseModelStatus(
  ownerUserId: number
): Promise<SeedBaseModelStatusResult> {
  const allArchives = await dbStore.listModelArchives(ownerUserId, true);
  const existingPublicLabels = new Set<string>(
    allArchives
      .filter((a) => a.isPublic)
      .map((a) => String(a.label || '').trim())
      .filter(Boolean)
  );

  const byVolumeTier: Record<GarmentVolumeTier, SeedTierSummary> = {
    inner_light: { target: 0, existing: 0, missing: 0 },
    slim_outer: { target: 0, existing: 0, missing: 0 },
    mid_outer: { target: 0, existing: 0, missing: 0 },
    heavy_outer: { target: 0, existing: 0, missing: 0 },
  };

  const missingKeys: string[] = [];
  let existingCount = 0;

  for (const preset of PUBLIC_VTON_BASE_PRESETS) {
    const tierStats = byVolumeTier[preset.volumeTier];
    tierStats.target += 1;
    if (existingPublicLabels.has(preset.label)) {
      existingCount += 1;
      tierStats.existing += 1;
    } else {
      missingKeys.push(preset.key);
      tierStats.missing += 1;
    }
  }

  return {
    totalTarget: PUBLIC_VTON_BASE_PRESETS.length,
    existingCount,
    missingCount: missingKeys.length,
    missingKeys,
    byVolumeTier,
  };
}

export interface RunSeedBatchParams {
  ownerUserId: number;
  reqOrigin?: string;
  limit?: number;
  concurrency?: number;
  presetKeys?: string[];
}

export interface SeedBatchCreatedItem {
  key: string;
  label: string;
  archiveId: number;
  imageUrl: string;
  volumeTier: GarmentVolumeTier;
  bgLabel: string;
  modelUsed: string;
  elapsedMs: number;
}

export interface SeedBatchFailedItem {
  key: string;
  label: string;
  error: string;
}

export interface RunSeedBatchResult {
  created: SeedBatchCreatedItem[];
  failed: SeedBatchFailedItem[];
  existingCount: number;
  remainingCount: number;
  totalTarget: number;
}

/**
 * 누락된 공용 베이스 모델 프리셋을 동시성 워커 풀(1..4)로 안전하게 일괄 생성·업로드·DB 등록합니다.
 * - 이미 동일한 label로 존재하는 공용 모델은 자동 건너뛰어 멱등성을 보장합니다.
 */
export async function runSeedBaseModelBatch(
  params: RunSeedBatchParams
): Promise<RunSeedBatchResult> {
  if (!(process.env.GEMINI_API_KEY || '').trim()) {
    throw new Error('서버에 GEMINI_API_KEY 환경변수가 설정되지 않아 베이스 모델을 시드할 수 없습니다.');
  }

  const rawLimit = Number(params.limit);
  const safeLimit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(PUBLIC_VTON_BASE_PRESETS.length, Math.trunc(rawLimit)))
    : 5;

  const rawConcurrency = Number(params.concurrency);
  const safeConcurrency = Number.isFinite(rawConcurrency)
    ? Math.max(1, Math.min(4, Math.trunc(rawConcurrency)))
    : 3;

  const requestedKeySet =
    Array.isArray(params.presetKeys) && params.presetKeys.length > 0
      ? new Set(params.presetKeys.map((k) => String(k || '').trim()).filter(Boolean))
      : null;

  const allArchives = await dbStore.listModelArchives(params.ownerUserId, true);
  const existingPublicLabels = new Set<string>(
    allArchives
      .filter((a) => a.isPublic)
      .map((a) => String(a.label || '').trim())
      .filter(Boolean)
  );

  const initialExistingCount = PUBLIC_VTON_BASE_PRESETS.filter((p) =>
    existingPublicLabels.has(p.label)
  ).length;

  const missingPresets = PUBLIC_VTON_BASE_PRESETS.filter((preset) => {
    if (existingPublicLabels.has(preset.label)) return false;
    if (requestedKeySet && !requestedKeySet.has(preset.key)) return false;
    return true;
  });

  const targets = missingPresets.slice(0, safeLimit);
  const created: SeedBatchCreatedItem[] = [];
  const failed: SeedBatchFailedItem[] = [];

  if (targets.length === 0) {
    return {
      created,
      failed,
      existingCount: initialExistingCount,
      remainingCount: PUBLIC_VTON_BASE_PRESETS.length - initialExistingCount,
      totalTarget: PUBLIC_VTON_BASE_PRESETS.length,
    };
  }

  // 워커 풀로 최대 safeConcurrency(1..4)개 프리셋을 병렬 생성하여 타임아웃 없이 빠르게 시드합니다.
  let nextIdx = 0;
  const workerCount = Math.min(safeConcurrency, targets.length);

  const runWorker = async (): Promise<void> => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= targets.length) break;
      const preset = targets[idx];
      const startedAt = Date.now();

      try {
        const prompt = buildBaseModelSeedPrompt(preset);
        const generated = await generateBaseModelImageWithGemini(prompt);

        const uploaded = await uploadBase64Image({
          username: 'public_bank',
          folderKey: 'vton_base_v1',
          base64OrDataUrl: generated.imageBase64,
          mimeType: generated.mimeType,
          filePrefix: preset.key,
          reqOrigin: params.reqOrigin,
        });

        await dbStore
          .recordTokenUsage({
            userId: params.ownerUserId,
            username: 'public_bank',
            feature: 'ai_fitting_base_seed',
            modelName: generated.modelUsed,
            inputTokens: generated.inputTokens,
            outputTokens: generated.outputTokens,
          })
          .catch(() => {});

        const archive = await dbStore.createModelArchive({
          userId: params.ownerUserId,
          label: preset.label,
          gender: preset.gender,
          heightCm: preset.heightCm,
          bodyType: preset.bodyType,
          volumeTier: preset.volumeTier,
          bgLabel: preset.bgLabel,
          zipperState: 'closed',
          isPublic: true,
          presetStatus: 'approved',
          sourceType: 'seed',
          imageUrl: uploaded.url,
        });

        created.push({
          key: preset.key,
          label: preset.label,
          archiveId: archive.id,
          imageUrl: uploaded.url,
          volumeTier: preset.volumeTier,
          bgLabel: preset.bgLabel,
          modelUsed: generated.modelUsed,
          elapsedMs: Date.now() - startedAt,
        });
      } catch (err: any) {
        failed.push({
          key: preset.key,
          label: preset.label,
          error: err?.message || '베이스 모델 생성 중 알 수 없는 오류',
        });
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  const finalExistingCount = initialExistingCount + created.length;
  return {
    created,
    failed,
    existingCount: finalExistingCount,
    remainingCount: Math.max(0, PUBLIC_VTON_BASE_PRESETS.length - finalExistingCount),
    totalTarget: PUBLIC_VTON_BASE_PRESETS.length,
  };
}
