import type {
  AiFittingOptions,
  FittingAgeGroupKey,
  FittingBackgroundKey,
  FittingEthnicityKey,
  FittingFramingKey,
  FittingPoseStyleKey,
} from '../../../../shared/types.js';
import {
  generateVirtualTryOnOnServer as runBandadminVirtualTryOn,
  validateTopOnlyForVirtualTryOn as runBandadminValidateTopOnly,
} from './bandadminAiFittingCore.js';

/**
 * [server/src/services/ai/aiFittingEngine.ts]
 * 밴드어드민 2,213줄 원본 풀엔진(bandadminAiFittingCore.ts)을 구제핏 TypeScript 서버 계약에 연결하는 강타입 어댑터
 *
 * 왜 코어와 어댑터를 분리하는가:
 * 1) 8대 패션 아키타입 · 상의 컬러 하모니 · 2팔 해부학 슬롯 고정 · 실측 남친룩 비례 연산 ·
 *    gemini-nano-banana-2.1 1순위 + thinkingBudget: 0 풀엔진을 축약 없이 1:1 무손실 유지합니다.
 * 2) 구제핏 UI 옵션(backgroundTheme, zipperState, stylingMood 등)을 밴드어드민 코어 키(background, zipperStyle 등)로
 *    안전하게 정규화 매핑해 기존 프론트엔드·라우트 계약을 100% 하위 호환으로 보존합니다.
 */

export interface FittingProductMeta {
  gender?: string;
  size?: string;
  realSize?: string;
  productName?: string;
  category?: string;
  brand?: string;
  marketDescription?: string;
  description?: string;
  style?: string;
}

/**
 * 구제핏 표준 AiFittingOptions와 밴드어드민 코어 직결 옵션(zipperStyle, 확장 문자열 키 등)을
 * 함께 수용하는 서버 어댑터 입력 옵션 타입
 */
export interface ExtendedAiFittingOptions
  extends Omit<
    Partial<AiFittingOptions>,
    'background' | 'framing' | 'poseStyle' | 'ageGroup' | 'ethnicity'
  > {
  background?: FittingBackgroundKey | (string & {});
  zipperStyle?: AiFittingOptions['zipperState'] | (string & {});
  framing?: FittingFramingKey | (string & {});
  poseStyle?: FittingPoseStyleKey | (string & {});
  ageGroup?: FittingAgeGroupKey | (string & {});
  ethnicity?: FittingEthnicityKey | (string & {});
  isUserCustomPhoto?: boolean;
}

export interface GenerateVirtualTryOnParams {
  garmentBase64: string;
  garmentMimeType?: string;
  options: ExtendedAiFittingOptions;
  productMeta: FittingProductMeta;
  userId?: number;
  username?: string;
}

export interface GenerateVirtualTryOnResult {
  success: boolean;
  imageBase64?: string;
  mimeType?: string;
  appliedBgLabel?: string;
  appliedFitSummary?: string;
  modelUsed?: string;
  /** 착샷 생성 총 소요 시간(ms) — Track 1/Track 2 성능 비교 및 모니터링 지표로 사용합니다. */
  elapsedMs?: number;
  error?: string;
}

/**
 * 구제핏 레거시 별칭(5종) + 밴드어드민 정식 배경 키(13종) 정규화 매핑 테이블
 * - 왜 Record<string, string>으로 두는가:
 *   구버전 클라이언트 별칭(minimal_studio 등)은 대응하는 밴드어드민 키로 변환하고,
 *   신규 밴드어드민 13종 정식 키는 1:1 패스스루해 옵션 손실을 원천 차단하기 위함입니다.
 */
const GUJEFIT_BG_TO_BANDADMIN_BG: Record<string, string> = {
  // 구제핏 레거시 배경 별칭 하위 호환
  minimal_studio: 'studio',
  warm_wood: 'fitting_room',
  street_daylight: 'outdoor_random',
  concrete_loft: 'concrete_studio',
  mirror_room: 'home_mirror',
  // 밴드어드민 정식 13종 배경 키 1:1 패스스루
  home_mirror: 'home_mirror',
  ai_recommend: 'ai_recommend',
  indoor_outdoor_random: 'indoor_outdoor_random',
  fitting_room: 'fitting_room',
  cafe_lounge: 'cafe_lounge',
  concrete_studio: 'concrete_studio',
  studio: 'studio',
  daylight: 'daylight',
  seongsu_concrete: 'seongsu_concrete',
  hongdae_alley: 'hongdae_alley',
  garosugil_wall: 'garosugil_wall',
  hannam_terrace: 'hannam_terrace',
  outdoor_random: 'outdoor_random',
};

/**
 * 구제핏 레거시 코디 무드 별칭(4종) + 밴드어드민 정식 코디 무드 키(5종) 정규화 매핑 테이블
 */
const GUJEFIT_MOOD_TO_BANDADMIN_MOOD: Record<string, string> = {
  // 구제핏 레거시 코디 무드 별칭 하위 호환
  clean_minimal: 'modern_classic',
  street_casual: 'street_wide',
  amekaji_vintage: 'gorpcore_work',
  preppy_classic: 'modern_classic',
  // 밴드어드민 정식 5종 코디 무드 키 1:1 패스스루
  auto: 'auto',
  street_wide: 'street_wide',
  blokecore: 'blokecore',
  gorpcore_work: 'gorpcore_work',
  modern_classic: 'modern_classic',
};

/**
 * 레거시 별칭은 정식 밴드어드민 키로 변환하고, 정식 키·확장 키는 그대로 패스스루합니다.
 * - Object.prototype 키 충돌(toString 등)을 막기 위해 hasOwnProperty로 안전 조회합니다.
 */
function resolveOptionAlias(
  map: Record<string, string>,
  rawValue: unknown,
  fallback: string
): string {
  const key = String(rawValue || '').trim();
  if (!key) return fallback;
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : key;
}

export function mapGujefitOptionsToBandadmin(
  options: ExtendedAiFittingOptions = {}
): Record<string, any> {
  const rawGender = String(options.gender || '').trim();
  const mappedGender =
    rawGender === '여성' || rawGender === 'female'
      ? '여성'
      : rawGender === '남성' || rawGender === 'male'
        ? '남성'
        : 'auto';

  // 명시된 background를 최우선 사용하고, 없으면 backgroundTheme을 적용하며 미지정 시 'home_mirror'로 폴백합니다.
  const explicitBackground = String(options.background || '').trim();
  const rawBackground = explicitBackground || String(options.backgroundTheme || '').trim();
  const mappedBackground = resolveOptionAlias(
    GUJEFIT_BG_TO_BANDADMIN_BG,
    rawBackground,
    'home_mirror'
  );

  const explicitZipper = String(options.zipperStyle || '').trim();
  const mappedZipperStyle =
    explicitZipper || String(options.zipperState || '').trim() || 'auto';

  const mappedStylingMood = resolveOptionAlias(
    GUJEFIT_MOOD_TO_BANDADMIN_MOOD,
    options.stylingMood,
    'auto'
  );

  const mappedFraming = String(options.framing || '').trim() || 'neck_down';
  const mappedPoseStyle = String(options.poseStyle || '').trim() || 'auto';
  const mappedAgeGroup = String(options.ageGroup || '').trim() || '20s30s';
  const mappedEthnicity = String(options.ethnicity || '').trim() || 'korean';

  return {
    gender: mappedGender,
    heightCm: options.heightCm,
    bodyType: options.bodyType || 'level_2',
    background: mappedBackground,
    zipperStyle: mappedZipperStyle,
    stylingMood: mappedStylingMood,
    framing: mappedFraming,
    poseStyle: mappedPoseStyle,
    ageGroup: mappedAgeGroup,
    ethnicity: mappedEthnicity,
    ...(typeof options.isUserCustomPhoto === 'boolean'
      ? { isUserCustomPhoto: options.isUserCustomPhoto }
      : {}),
  };
}

export function validateTopOnlyForVirtualTryOn(productMeta: FittingProductMeta): {
  allowed: boolean;
  reasonType?: string;
  error?: string;
} {
  const res: any = runBandadminValidateTopOnly(productMeta || {});
  return {
    allowed: Boolean(res?.allowed),
    ...(res?.reasonType ? { reasonType: String(res.reasonType) } : {}),
    ...(res?.error ? { error: String(res.error) } : {}),
  };
}

export async function generateVirtualTryOnOnServer(
  params: GenerateVirtualTryOnParams
): Promise<GenerateVirtualTryOnResult> {
  const startedAt = Date.now();
  const mappedOptions = mapGujefitOptionsToBandadmin(params.options);
  const trackingMeta = {
    userId: params.userId,
    username: params.username,
    appName: 'gujefit',
  };

  const res: any = await runBandadminVirtualTryOn(
    {
      data: params.garmentBase64,
      mimeType: params.garmentMimeType || 'image/jpeg',
    },
    mappedOptions,
    params.productMeta || {},
    trackingMeta
  );

  const elapsedMs = Date.now() - startedAt;

  if (!res?.success || !res?.imageBase64) {
    const rawErr = String(res?.error || '');
    const isQuotaErr = /HTTP 429|exceeded your current quota|RESOURCE_EXHAUSTED|billing/i.test(rawErr);
    return {
      success: false,
      elapsedMs,
      error: isQuotaErr
        ? 'Gemini API 이미지 생성 할당량이 부족합니다(HTTP 429). 유료 결제가 연동된 GEMINI_API_KEY 설정을 확인해 주세요. (차감된 착샷 크레딧은 자동 환불되었습니다.)'
        : rawErr ||
          'AI 모델 착샷 이미지 생성에 실패했습니다. 잠시 후 다시 시도해 주세요.',
    };
  }

  return {
    success: true,
    imageBase64: String(res.imageBase64),
    mimeType: String(res.mimeType || 'image/png'),
    appliedBgLabel: res.appliedBgLabel ? String(res.appliedBgLabel) : undefined,
    appliedFitSummary: res.appliedFitSummary ? String(res.appliedFitSummary) : undefined,
    modelUsed: res.modelUsed ? String(res.modelUsed) : undefined,
    elapsedMs,
  };
}
