import type { AiFittingOptions } from '../../../../shared/types.js';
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

export interface ExtendedAiFittingOptions extends Partial<AiFittingOptions> {
  background?: string;
  zipperStyle?: string;
  framing?: string;
  poseStyle?: string;
  ageGroup?: string;
  ethnicity?: string;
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

const GUJEFIT_BG_TO_BANDADMIN_BG: Record<AiFittingOptions['backgroundTheme'], string> = {
  minimal_studio: 'studio',
  warm_wood: 'fitting_room',
  street_daylight: 'outdoor_random',
  concrete_loft: 'concrete_studio',
  mirror_room: 'home_mirror',
};

const GUJEFIT_MOOD_TO_BANDADMIN_MOOD: Record<AiFittingOptions['stylingMood'], string> = {
  auto: 'auto',
  clean_minimal: 'modern_classic',
  street_casual: 'street_wide',
  amekaji_vintage: 'gorpcore_work',
  preppy_classic: 'modern_classic',
};

function mapGujefitOptionsToBandadmin(options: ExtendedAiFittingOptions = {}): Record<string, any> {
  const rawGender = options.gender;
  const mappedGender =
    rawGender === '여성' ? '여성' : rawGender === '남성' ? '남성' : 'auto';

  const mappedBackground =
    options.background ||
    (options.backgroundTheme
      ? GUJEFIT_BG_TO_BANDADMIN_BG[options.backgroundTheme] || options.backgroundTheme
      : 'studio');

  const mappedZipperStyle = options.zipperStyle || options.zipperState || 'auto';

  const rawMood = options.stylingMood;
  const mappedStylingMood = rawMood
    ? (GUJEFIT_MOOD_TO_BANDADMIN_MOOD as Record<string, string>)[rawMood] || rawMood
    : 'auto';

  return {
    gender: mappedGender,
    heightCm: options.heightCm,
    bodyType: options.bodyType || 'level_2',
    background: mappedBackground,
    zipperStyle: mappedZipperStyle,
    stylingMood: mappedStylingMood,
    framing: options.framing || 'neck_down',
    poseStyle: options.poseStyle || 'auto',
    ...(options.ageGroup ? { ageGroup: options.ageGroup } : {}),
    ...(options.ethnicity ? { ethnicity: options.ethnicity } : {}),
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
