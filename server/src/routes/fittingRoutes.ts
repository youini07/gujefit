import crypto from 'crypto';
import { Router, type NextFunction, type Response } from 'express';
import { dbStore } from '../db/store.js';
import {
  requireAdmin,
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/authMiddleware.js';
import { readImageBufferFromUrl, uploadBase64Image } from '../storage/storageService.js';
import {
  generateVirtualTryOnOnServer,
  validateTopOnlyForVirtualTryOn,
} from '../services/ai/aiFittingEngine.js';
import {
  getSeedBaseModelStatus,
  runSeedBaseModelBatch,
} from '../services/ai/baseModelSeedService.js';
import {
  classifyGarmentVolumeTier,
  generateServerlessVtonOnServer,
  isServerlessVtonConfigured,
  isValidVolumeTier,
  resolveVtonRecipe,
  selectBestBaseModelForGarment,
} from '../services/ai/serverlessVtonService.js';
import type {
  AiFittingOptions,
  ArchivedFittingModel,
  FittingAgeGroupKey,
  FittingBackgroundKey,
  FittingEthnicityKey,
  FittingFramingKey,
  FittingPoseStyleKey,
  FittingPresetMetadata,
  FittingStatusResponse,
  FittingStylingMoodKey,
  FittingTrack,
  GarmentVolumeTier,
  ProductFittingHistoryItem,
  ProductImageItem,
  ProductItem,
} from '../../../shared/types.js';

/**
 * [server/src/routes/fittingRoutes.ts]
 * 투트랙 AI 모델 착샷 생성 및 모델 뱅크(아카이브) 관리 REST API 라우터
 *
 * 투트랙 설계 의도:
 * - Track 1 (`standard_vton`): Modal 서버리스 GPU(FASHN VTON v1.5)로 모델 뱅크의 베이스 모델에
 *   신상품을 고속·초저가 합성(기본 1크레딧).
 * - Track 2 (`premium_gemini`): Gemini Nano Banana 2.1 풀엔진으로 새 모델·배경·코디·실측 비례까지
 *   처음부터 실사 화보로 생성(기본 2크레딧).
 * - 금융 무결성: 모든 사전 검증(상품 존재, 상의 여부, VTON 설정/모델 보유)을 크레딧 차감 전에 끝내고,
 *   차감 이후 발생한 모든 추론/업로드 실패는 catch 블록에서 차감분(+creditCost) 100% 자동 환불합니다.
 */

export const fittingRouter = Router();

function resolveReqOrigin(req: AuthenticatedRequest): string {
  const envPublic = (process.env.PUBLIC_BASE_URL || '').trim();
  if (envPublic) return envPublic.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

/**
 * 트랙별 1회 생성 크레딧 단가 산출
 * - 환경변수(FITTING_CREDITS_STANDARD / FITTING_CREDITS_PREMIUM)로 운영 중 실시간 조정 가능합니다.
 */
export function getTrackCreditCost(track: FittingTrack): number {
  if (track === 'standard_vton') {
    return Math.max(1, Number(process.env.FITTING_CREDITS_STANDARD) || 1);
  }
  return Math.max(1, Number(process.env.FITTING_CREDITS_PREMIUM) || 2);
}

function normalizeFittingTrack(rawTrack: unknown): FittingTrack {
  return String(rawTrack || '').trim() === 'standard_vton' ? 'standard_vton' : 'premium_gemini';
}

// ============================================================================
// 나노바나나 생성 옵션 단기 캐시 (POST /generate -> POST /apply 정확 매핑용)
// - 왜 서버 인메모리 캐시를 두는가:
//   고객이 착샷을 생성한 직후 [대표 이미지 적용]을 누를 때, 클라이언트 변조나 누락 없이
//   실제 생성에 사용된 9종 스튜디오 옵션과 배경 라벨을 100% 정확하게 검수 후보로 자동 수집하기 위함입니다.
// ============================================================================
const PRESET_META_CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2시간
const PRESET_META_CACHE_MAX_ENTRIES = 500;

const generatedPresetMetaCache = new Map<
  string,
  { meta: FittingPresetMetadata; createdAtMs: number }
>();

function setGeneratedPresetMeta(imageUrl: string, meta: FittingPresetMetadata): void {
  const cleanUrl = String(imageUrl || '').trim();
  if (!cleanUrl) return;
  const now = Date.now();
  // 만료된 항목을 먼저 정리해 메모리 누수를 방지합니다.
  for (const [key, entry] of generatedPresetMetaCache.entries()) {
    if (now - entry.createdAtMs > PRESET_META_CACHE_TTL_MS) {
      generatedPresetMetaCache.delete(key);
    }
  }
  if (generatedPresetMetaCache.has(cleanUrl)) {
    generatedPresetMetaCache.delete(cleanUrl);
  }
  generatedPresetMetaCache.set(cleanUrl, { meta, createdAtMs: now });
  // 상한(500건) 초과 시 가장 오래된 항목부터 순차 퇴거합니다.
  while (generatedPresetMetaCache.size > PRESET_META_CACHE_MAX_ENTRIES) {
    const oldestKey = generatedPresetMetaCache.keys().next().value;
    if (!oldestKey) break;
    generatedPresetMetaCache.delete(oldestKey);
  }
}

function getGeneratedPresetMeta(imageUrl: string): FittingPresetMetadata | null {
  const cleanUrl = String(imageUrl || '').trim();
  if (!cleanUrl) return null;
  const entry = generatedPresetMetaCache.get(cleanUrl);
  if (!entry) return null;
  if (Date.now() - entry.createdAtMs > PRESET_META_CACHE_TTL_MS) {
    generatedPresetMetaCache.delete(cleanUrl);
    return null;
  }
  return entry.meta;
}

const VALID_BODY_TYPES = new Set<AiFittingOptions['bodyType']>([
  'level_1',
  'level_2',
  'level_3',
  'level_4',
  'level_5',
]);
const VALID_BACKGROUNDS = new Set<FittingBackgroundKey>([
  'home_mirror',
  'ai_recommend',
  'indoor_outdoor_random',
  'fitting_room',
  'cafe_lounge',
  'concrete_studio',
  'studio',
  'daylight',
  'seongsu_concrete',
  'hongdae_alley',
  'garosugil_wall',
  'hannam_terrace',
  'outdoor_random',
  'minimal_studio',
  'warm_wood',
  'street_daylight',
  'concrete_loft',
  'mirror_room',
]);
const VALID_STYLING_MOODS = new Set<FittingStylingMoodKey>([
  'auto',
  'street_wide',
  'blokecore',
  'gorpcore_work',
  'modern_classic',
  'clean_minimal',
  'street_casual',
  'amekaji_vintage',
  'preppy_classic',
]);
const VALID_POSE_STYLES = new Set<FittingPoseStyleKey>([
  'auto',
  'calm_lookbook',
  'candid_snap',
  'relaxed_pocket',
  'trendy_street',
]);
const VALID_ZIPPER_STATES = new Set<AiFittingOptions['zipperState']>(['auto', 'closed', 'open']);
const VALID_ETHNICITIES = new Set<FittingEthnicityKey>([
  'korean',
  'east_asian',
  'caucasian',
  'black',
]);
const VALID_AGE_GROUPS = new Set<FittingAgeGroupKey>(['teen20s', '20s30s']);

const BODY_TYPE_SHORT_TAG: Record<AiFittingOptions['bodyType'], string> = {
  level_1: 'Lv.1',
  level_2: 'Lv.2',
  level_3: 'Lv.3',
  level_4: 'Lv.4',
  level_5: 'Lv.5',
};

const STYLING_MOOD_SHORT_LABEL: Record<FittingStylingMoodKey, string> = {
  auto: '자동코디',
  street_wide: '스트릿',
  blokecore: '블로코어',
  gorpcore_work: '고프코어',
  modern_classic: '클래식',
  clean_minimal: '클래식',
  street_casual: '스트릿',
  amekaji_vintage: '아메카지',
  preppy_classic: '프레피',
};

const BG_FALLBACK_LABEL: Record<FittingBackgroundKey, string> = {
  home_mirror: '개인 옷방',
  ai_recommend: 'AI 추천 배경',
  indoor_outdoor_random: '랜덤 공간',
  fitting_room: '편집샵 쇼룸',
  cafe_lounge: '감성 카페',
  concrete_studio: '콘크리트 스튜디오',
  studio: '화이트/베이지 벽면',
  daylight: '자연광 창가',
  seongsu_concrete: '성수동 시멘트',
  hongdae_alley: '홍대/연남 골목',
  garosugil_wall: '가로수길 쇼룸',
  hannam_terrace: '한남/청담 거리',
  outdoor_random: '야외 스트릿',
  minimal_studio: '화이트/베이지 벽면',
  warm_wood: '편집샵 쇼룸',
  street_daylight: '야외 스트릿',
  concrete_loft: '콘크리트 스튜디오',
  mirror_room: '개인 옷방',
};

function cleanConciseBgLabel(rawLabel: unknown, bgKey: FittingBackgroundKey): string {
  const stripped = String(rawLabel || '')
    .trim()
    .replace(/^(?:실내|실외|야외)\s*[·•:\-]\s*/i, '')
    .trim();
  if (stripped) return stripped.slice(0, 100);
  return BG_FALLBACK_LABEL[bgKey] || '개인 옷방';
}

function buildCanonicalPresetMetadata(params: {
  options: Partial<AiFittingOptions>;
  productGender?: string;
  productCategory?: string;
  volumeTier: GarmentVolumeTier;
  appliedBgLabel?: string;
  appliedFitSummary?: string;
}): FittingPresetMetadata {
  const opts = params.options || {};
  const gender: '남성' | '여성' =
    opts.gender === '여성'
      ? '여성'
      : opts.gender === '남성'
        ? '남성'
        : String(params.productGender || '').includes('여')
          ? '여성'
          : '남성';

  const parsedHeight = Number(opts.heightCm);
  const heightCm =
    Number.isFinite(parsedHeight) && parsedHeight >= 140 && parsedHeight <= 210
      ? Math.round(parsedHeight)
      : gender === '여성'
        ? 160
        : 176;

  const rawBodyType = String(opts.bodyType || '').trim() as AiFittingOptions['bodyType'];
  const bodyType: AiFittingOptions['bodyType'] = VALID_BODY_TYPES.has(rawBodyType)
    ? rawBodyType
    : 'level_2';

  const rawBg = String(opts.background || opts.backgroundTheme || '').trim() as FittingBackgroundKey;
  const backgroundTheme: FittingBackgroundKey = VALID_BACKGROUNDS.has(rawBg)
    ? rawBg
    : 'home_mirror';

  const bgLabel = cleanConciseBgLabel(params.appliedBgLabel, backgroundTheme);
  const framing: FittingFramingKey =
    opts.framing === 'mirror_selfie' ? 'mirror_selfie' : 'neck_down';

  const rawMood = String(opts.stylingMood || '').trim() as FittingStylingMoodKey;
  const stylingMood: FittingStylingMoodKey = VALID_STYLING_MOODS.has(rawMood) ? rawMood : 'auto';

  const rawPose = String(opts.poseStyle || '').trim() as FittingPoseStyleKey;
  const poseStyle: FittingPoseStyleKey = VALID_POSE_STYLES.has(rawPose) ? rawPose : 'auto';

  const rawZipper = String(opts.zipperState || '').trim() as AiFittingOptions['zipperState'];
  const zipperState: AiFittingOptions['zipperState'] = VALID_ZIPPER_STATES.has(rawZipper)
    ? rawZipper
    : 'auto';

  const rawEthnicity = String(opts.ethnicity || '').trim() as FittingEthnicityKey;
  const ethnicity: FittingEthnicityKey = VALID_ETHNICITIES.has(rawEthnicity)
    ? rawEthnicity
    : 'korean';

  const rawAge = String(opts.ageGroup || '').trim() as FittingAgeGroupKey;
  const ageGroup: FittingAgeGroupKey = VALID_AGE_GROUPS.has(rawAge) ? rawAge : '20s30s';

  const volumeTier: GarmentVolumeTier = isValidVolumeTier(params.volumeTier)
    ? params.volumeTier
    : 'mid_outer';

  return {
    gender,
    heightCm,
    bodyType,
    backgroundTheme,
    bgLabel,
    framing,
    stylingMood,
    poseStyle,
    zipperState,
    ethnicity,
    ageGroup,
    volumeTier,
    category: String(params.productCategory || '').trim().slice(0, 120),
    fitSummary: String(params.appliedFitSummary || '').trim().slice(0, 200),
  };
}

function sanitizeClientPresetMetadata(
  raw: unknown,
  fallbackProduct?: { gender?: string; category?: string; productName?: string }
): FittingPresetMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const hasMeaningfulField =
    src.gender !== undefined ||
    src.backgroundTheme !== undefined ||
    src.background !== undefined ||
    src.bodyType !== undefined ||
    src.framing !== undefined;
  if (!hasMeaningfulField) return null;

  const volumeTier: GarmentVolumeTier = isValidVolumeTier(src.volumeTier)
    ? src.volumeTier
    : classifyGarmentVolumeTier(
        String(src.category || fallbackProduct?.category || ''),
        String(fallbackProduct?.productName || '')
      );

  return buildCanonicalPresetMetadata({
    options: {
      gender: src.gender === '여성' || src.gender === '남성' ? src.gender : undefined,
      heightCm: Number(src.heightCm),
      bodyType: src.bodyType as AiFittingOptions['bodyType'],
      background: (src.background || src.backgroundTheme) as FittingBackgroundKey,
      backgroundTheme: src.backgroundTheme as FittingBackgroundKey,
      framing: src.framing as FittingFramingKey,
      stylingMood: src.stylingMood as FittingStylingMoodKey,
      poseStyle: src.poseStyle as FittingPoseStyleKey,
      zipperState: src.zipperState as AiFittingOptions['zipperState'],
      ethnicity: src.ethnicity as FittingEthnicityKey,
      ageGroup: src.ageGroup as FittingAgeGroupKey,
    },
    productGender: fallbackProduct?.gender,
    productCategory: String(src.category || fallbackProduct?.category || ''),
    volumeTier,
    appliedBgLabel: typeof src.bgLabel === 'string' ? src.bgLabel : undefined,
    appliedFitSummary: typeof src.fitSummary === 'string' ? src.fitSummary : undefined,
  });
}

function buildAutoCollectedPresetLabel(meta: FittingPresetMetadata): string {
  const lvTag = BODY_TYPE_SHORT_TAG[meta.bodyType] || 'Lv.2';
  const moodShort = STYLING_MOOD_SHORT_LABEL[meta.stylingMood] || '자동코디';
  const cleanBg = cleanConciseBgLabel(meta.bgLabel, meta.backgroundTheme);
  return `${meta.gender} ${lvTag} · ${moodShort} · ${cleanBg}`.slice(0, 100);
}

/**
 * 생성 또는 대표 적용된 프리미엄 AI 모델핏을 공용 모델 데이터베이스에 자동 수집합니다 (Opt-Out 정책).
 *
 * 왜 중복 URL 검사 시 기존 레코드를 절대 덮어쓰지 않는가:
 * - 동일 이미지의 중복 카드 생성을 방지할 뿐 아니라, 슈퍼관리자가 품질 검수 후 사후 제외('rejected', isPublic=false)한
 *   모델핏을 고객의 후속 적용(/apply) 요청이 실수로 재승인·재공개하는 정책 위반을 원천 차단하기 위함입니다.
 */
export async function autoCollectGeneratedModelFit(params: {
  userId: number;
  imageUrl: string;
  meta: FittingPresetMetadata;
  sourceType: 'auto_generated' | 'auto_applied';
}): Promise<{
  collected: boolean;
  skippedReason?: 'empty_url' | 'already_exists';
  item?: ArchivedFittingModel;
}> {
  const cleanUrl = String(params.imageUrl || '').trim();
  if (!cleanUrl) {
    return { collected: false, skippedReason: 'empty_url' };
  }

  const existing = await dbStore.findModelArchiveByImageUrl(cleanUrl);
  if (existing) {
    return {
      collected: false,
      skippedReason: 'already_exists',
      item: existing,
    };
  }

  const created = await dbStore.createModelArchive({
    userId: params.userId,
    label: buildAutoCollectedPresetLabel(params.meta),
    gender: params.meta.gender,
    heightCm: params.meta.heightCm,
    bodyType: params.meta.bodyType,
    volumeTier: params.meta.volumeTier,
    bgLabel: params.meta.bgLabel,
    zipperState: params.meta.zipperState === 'open' ? 'open' : 'closed',
    isPublic: true,
    presetStatus: 'approved',
    sourceType: params.sourceType,
    optionsMeta: params.meta,
    imageUrl: cleanUrl,
  });

  return { collected: true, item: created };
}

const MAX_PRODUCT_FITTING_HISTORY = 30;
const GENERIC_FITTING_LABELS = new Set([
  '',
  'AI 모델 착용샷',
  '스탠다드 VTON',
  '프리미엄 실사',
]);

function mergeMatchedFittingHistoryItem(
  incoming: ProductFittingHistoryItem,
  existing: ProductFittingHistoryItem
): ProductFittingHistoryItem {
  const incomingLabel = String(incoming.label || '').trim();
  const existingLabel = String(existing.label || '').trim();
  const resolvedLabel = !GENERIC_FITTING_LABELS.has(incomingLabel)
    ? incomingLabel
    : !GENERIC_FITTING_LABELS.has(existingLabel)
      ? existingLabel
      : incomingLabel || existingLabel || 'AI 모델 착용샷';

  const mergedOptionsMeta =
    incoming.optionsMeta && existing.optionsMeta
      ? { ...existing.optionsMeta, ...incoming.optionsMeta }
      : incoming.optionsMeta || existing.optionsMeta || null;

  return {
    // 이미 저장된 이력의 ID·트랙·생성 시각을 우선 보존해 UI 키 및 삭제 API 정합성을 유지합니다.
    id: existing.id || incoming.id,
    imageUrl: incoming.imageUrl,
    track: existing.track || incoming.track,
    label: resolvedLabel,
    appliedFitSummary: incoming.appliedFitSummary || existing.appliedFitSummary,
    appliedBgLabel: incoming.appliedBgLabel || existing.appliedBgLabel,
    modelUsed: incoming.modelUsed || existing.modelUsed,
    elapsedMs: incoming.elapsedMs ?? existing.elapsedMs,
    creditCost: incoming.creditCost ?? existing.creditCost,
    volumeTier: incoming.volumeTier || existing.volumeTier,
    optionsMeta: mergedOptionsMeta,
    createdAt: existing.createdAt || incoming.createdAt,
  };
}

/**
 * 상품별 AI 착샷 이력 병합 헬퍼
 * - 기존 `product.fittingHistory` 전체를 보존하고, 이력 기능 도입 이전에 `product.images`에
 *   저장되어 있던 `role === 'ai_fitting'` 컷들도 결정적 ID로 자동 백필해 과거 1번 착샷 유실을 원천 방지합니다.
 * - `incomingItems`를 최신순으로 앞에 배치하고 `imageUrl` 기준으로 중복 제거(풍부한 메타데이터 보존) 후 최대 30건으로 제한합니다.
 */
function mergeProductFittingHistory(
  product: ProductItem,
  incomingItems: ProductFittingHistoryItem[]
): ProductFittingHistoryItem[] {
  const existingHistory = Array.isArray(product.fittingHistory) ? product.fittingHistory : [];
  const orderedUrls: string[] = [];
  const byUrl = new Map<string, ProductFittingHistoryItem>();

  const normalizeEntry = (raw: ProductFittingHistoryItem): ProductFittingHistoryItem | null => {
    const cleanUrl = String(raw?.imageUrl || '').trim();
    if (!cleanUrl) return null;
    const track: FittingTrack = raw.track === 'standard_vton' ? 'standard_vton' : 'premium_gemini';
    const fallbackId = `fh_${crypto.createHash('sha1').update(cleanUrl).digest('hex').slice(0, 10)}`;
    return {
      ...raw,
      id: String(raw.id || '').trim() || fallbackId,
      imageUrl: cleanUrl,
      track,
      label:
        String(raw.label || '').trim() ||
        (track === 'standard_vton' ? '스탠다드 VTON' : '프리미엄 실사'),
      createdAt:
        typeof raw.createdAt === 'string' && raw.createdAt.trim()
          ? raw.createdAt.trim()
          : new Date().toISOString(),
    };
  };

  // 1) 신규(또는 방금 적용된) 항목을 최신순으로 선등록합니다.
  for (const raw of incomingItems) {
    const normalized = normalizeEntry(raw);
    if (!normalized) continue;
    const prev = byUrl.get(normalized.imageUrl);
    if (!prev) {
      orderedUrls.push(normalized.imageUrl);
      byUrl.set(normalized.imageUrl, normalized);
    } else {
      byUrl.set(normalized.imageUrl, mergeMatchedFittingHistoryItem(prev, normalized));
    }
  }

  // 2) 기존 DB 이력을 순서대로 합칩니다. 동일 URL이 이미 선등록된 경우 최신 위치는 유지하되 기존 메타데이터를 보존합니다.
  for (const raw of existingHistory) {
    const normalized = normalizeEntry(raw);
    if (!normalized) continue;
    const prev = byUrl.get(normalized.imageUrl);
    if (!prev) {
      orderedUrls.push(normalized.imageUrl);
      byUrl.set(normalized.imageUrl, normalized);
    } else {
      byUrl.set(normalized.imageUrl, mergeMatchedFittingHistoryItem(prev, normalized));
    }
  }

  // 3) 이력 컬럼 도입 이전에 product.images에 남아 있던 ai_fitting 컷을 미등록 URL에 한해 결정적 ID로 자동 백필합니다.
  for (const im of product.images || []) {
    if (im.role !== 'ai_fitting') continue;
    const cleanUrl = String(im.url || '').trim();
    if (!cleanUrl || byUrl.has(cleanUrl)) continue;
    const deterministicId =
      String(im.id || '').trim() ||
      `fh_img_${crypto.createHash('sha1').update(cleanUrl).digest('hex').slice(0, 10)}`;
    orderedUrls.push(cleanUrl);
    byUrl.set(cleanUrl, {
      id: deterministicId,
      imageUrl: cleanUrl,
      track: 'premium_gemini',
      label: String(im.label || '').trim() || 'AI 모델 착용샷',
      optionsMeta: null,
      createdAt: product.updatedAt || product.createdAt || new Date().toISOString(),
    });
  }

  return orderedUrls
    .slice(0, MAX_PRODUCT_FITTING_HISTORY)
    .map((url) => byUrl.get(url)!)
    .filter(Boolean);
}

// 투트랙 착샷 스튜디오 가용성 · 트랙별 크레딧 단가 · 모델 뱅크 및 롤아웃 현황 조회
fittingRouter.get('/status', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const [user, allArchives, rollout, approvedPresets] = await Promise.all([
      dbStore.findUserById(userId),
      dbStore.listModelArchives(userId, true),
      dbStore.getFittingRolloutSettings(),
      dbStore.listApprovedPublicPresets(),
    ]);

    const mineCount = allArchives.filter((a) => a.userId === userId).length;
    const publicBankCount = allArchives.filter((a) => a.isPublic).length;

    const payload: FittingStatusResponse = {
      success: true,
      vtonConfigured: isServerlessVtonConfigured(),
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
      credits: {
        standard: getTrackCreditCost('standard_vton'),
        premium: getTrackCreditCost('premium_gemini'),
      },
      archiveCounts: {
        mine: mineCount,
        publicBank: publicBankCount,
        total: allArchives.length,
      },
      userRole: req.authUser!.role,
      fittingCredits: user?.fittingCredits ?? 0,
      standardVtonPublicEnabled: rollout.standardVtonPublicEnabled,
      standardVtonVisible: Boolean(
        rollout.standardVtonPublicEnabled || req.authUser!.role === 'admin'
      ),
      approvedPresetCount: approvedPresets.length,
    };

    res.json(payload);
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '착샷 스튜디오 상태를 불러오지 못했습니다.',
    });
  }
});

// 투트랙 AI 모델 착샷 생성 (사전 검증 후 차감 · 실패 시 차감 크레딧 100% 자동 환불)
fittingRouter.post('/generate', requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = req.authUser!.userId;
  const username = req.authUser!.username;
  const productId = Number(req.body?.productId);
  const options: Partial<AiFittingOptions> = req.body?.options || {};
  // 기본값 'premium_gemini' 유지로 기존 클라이언트 요청과 100% 하위 호환
  const track: FittingTrack = normalizeFittingTrack(
    req.body?.track || options.track || 'premium_gemini'
  );

  try {
    // 0) [롤아웃 게이트] 일반 고객에게 스탠다드 VTON이 비공개인 동안 크레딧 차감 전 즉시 403 차단
    if (track === 'standard_vton') {
      const rollout = await dbStore.getFittingRolloutSettings();
      if (!rollout.standardVtonPublicEnabled && req.authUser!.role !== 'admin') {
        res.status(403).json({
          success: false,
          error: '현재는 나노바나나 2.1 AI 모델 착샷 스튜디오를 제공하고 있습니다.',
        });
        return;
      }
    }

    // 1) [사전 검증] 상품 및 원본 의류 이미지 존재 확인
    if (!Number.isFinite(productId) || productId <= 0) {
      res.status(400).json({ success: false, error: '유효한 상품 ID가 아닙니다.' });
      return;
    }

    const product = await dbStore.getProductById(userId, productId);
    if (!product) {
      res.status(404).json({ success: false, error: '대상 상품을 찾을 수 없습니다.' });
      return;
    }

    // 기존 AI 착샷이 아닌 실제 의류 정면 원본 우선 추출
    const sourceImg =
      product.images.find((i) => i.role === 'main_nukki') ||
      product.images.find((i) => i.role === 'original') ||
      product.images[0];

    if (!sourceImg) {
      res.status(400).json({ success: false, error: '착샷을 합성할 원본 의류 이미지가 없습니다.' });
      return;
    }

    const productMeta = {
      gender: product.gender,
      size: product.size,
      realSize: product.realSize,
      productName: product.productName,
      category: product.category,
      brand: product.brand,
      marketDescription: product.marketDescription,
      style: product.style,
    };

    // 2) [사전 검증] 하의·신발·잡화 등 상의/아우터 외 상품은 크레딧 차감 전에 선차단
    const topCheck = validateTopOnlyForVirtualTryOn(productMeta);
    if (!topCheck.allowed) {
      res.status(400).json({
        success: false,
        error:
          topCheck.error ||
          '현재 AI 모델 착샷은 상의·아우터 상품만 지원합니다. (크레딧은 차감되지 않았습니다.)',
      });
      return;
    }

    // 신상품 부피 체급 분류 (응답 메타 및 Track 1 베이스 모델 매칭에 공통 활용)
    const volumeTier: GarmentVolumeTier = classifyGarmentVolumeTier(
      product.category,
      product.productName
    );
    const recipe = resolveVtonRecipe(req.body?.vtonRecipe || options.vtonRecipe);

    // 3) [사전 검증] 트랙별 실행 가능 여부 및 Track 1 베이스 모델 매칭을 크레딧 차감 전에 완료
    let selectedBaseModel: ArchivedFittingModel | null = null;
    if (track === 'standard_vton') {
      if (!isServerlessVtonConfigured()) {
        // 관리자(admin)에게는 Cloud Run 배포 안내를, 일반 셀러에게는 깔끔한 서비스 준비 안내만 노출합니다.
        const isAdmin = req.authUser!.role === 'admin';
        res.status(400).json({
          success: false,
          error: isAdmin
            ? '서버리스 GPU 워커(VTON_WORKER_URL)가 아직 연결되지 않았습니다. gpu-worker/cloudrun/README.md 안내에 따라 Google Cloud Run L4 GPU를 배포한 뒤 Railway에 연결해 주세요.'
            : '스탠다드 VTON 엔진 연결 준비 중입니다. 현재는 [프리미엄 실사] 탭을 이용해 주세요.',
        });
        return;
      }

      const availableArchives = await dbStore.listModelArchives(userId, true);
      const desiredGender: '남성' | '여성' =
        options.gender === '여성'
          ? '여성'
          : options.gender === '남성'
            ? '남성'
            : String(product.gender || '').includes('여')
              ? '여성'
              : '남성';

      const requestedBaseModelId =
        Number(req.body?.baseModelId || options.baseModelId || 0) || undefined;
      const preferredBodyType =
        String(req.body?.preferredBodyType || options.bodyType || '').trim() || undefined;
      const preferredBgLabel =
        String(req.body?.preferredBgLabel || '').trim() || undefined;

      selectedBaseModel = selectBestBaseModelForGarment(availableArchives, {
        baseModelId: requestedBaseModelId,
        desiredGender,
        garmentVolumeTier: volumeTier,
        preferSlimBase: recipe.preferSlimBase,
        preferredBodyType,
        preferredBgLabel,
      });

      if (!selectedBaseModel) {
        res.status(400).json({
          success: false,
          error:
            '먼저 [프리미엄 실사]로 착샷을 1장 생성한 뒤 [베이스 모델로 저장]을 눌러 모델 뱅크에 등록해 주세요.',
        });
        return;
      }
    } else if (!(process.env.GEMINI_API_KEY || '').trim()) {
      res.status(400).json({
        success: false,
        error:
          '서버에 GEMINI_API_KEY가 설정되어 있지 않아 프리미엄 실사 착샷을 생성할 수 없습니다. (크레딧은 차감되지 않았습니다.)',
      });
      return;
    }

    // 4) 모든 사전 검증 통과 후 트랙별 크레딧 선차감
    const creditCost = getTrackCreditCost(track);
    const trackLabel = track === 'standard_vton' ? '스피드 VTON' : '프리미엄 Gemini';
    const safeCode = product.productCode.trim() || String(product.seqNum || product.id);
    const safeFolderKey = product.productCode.trim() || `seq_${product.seqNum}`;

    await dbStore.adjustCredits({
      userId,
      creditType: 'fitting',
      delta: -creditCost,
      reason: `상품 #${safeCode} AI 모델착샷 생성 (${trackLabel})`,
      incrementUsage: true,
    });

    // 5) 트랙별 추론 실행 및 스토리지 업로드 — 예외 발생 시 차감분(+creditCost) 100% 자동 환불
    try {
      const { buffer, mimeType } = await readImageBufferFromUrl(sourceImg.url);
      const garmentBase64 = buffer.toString('base64');

      const genRes =
        track === 'standard_vton'
          ? await generateServerlessVtonOnServer({
              baseModel: selectedBaseModel!,
              garmentBase64,
              garmentMimeType: mimeType,
              recipeKey: recipe.key,
              garmentVolumeTier: volumeTier,
              userId,
              username,
            })
          : await generateVirtualTryOnOnServer({
              garmentBase64,
              garmentMimeType: mimeType,
              options,
              productMeta,
              userId,
              username,
            });

      if (!genRes.success || !genRes.imageBase64) {
        throw new Error(genRes.error || 'AI 모델착샷 생성 실패');
      }

      const uploaded = await uploadBase64Image({
        username,
        folderKey: safeFolderKey,
        base64OrDataUrl: genRes.imageBase64,
        mimeType: genRes.mimeType || (track === 'standard_vton' ? 'image/jpeg' : 'image/png'),
        filePrefix: track === 'standard_vton' ? 'ai_vton' : 'ai_fitting',
        reqOrigin: resolveReqOrigin(req),
      });

      // 나노바나나(프리미엄 실사) 성공 시 정규화된 9종 옵션 스냅샷을 캐시하고,
      // Opt-Out 정책에 따라 구도(neck_down · mirror_selfie)와 무관하게 공용 모델핏 DB에 즉시 자동 수집합니다.
      // (standard_vton은 기존 베이스 모델 재사용 2차 합성이므로 재귀 중복·화질 열화 방지를 위해 수집 제외 유지)
      let appliedOptions: FittingPresetMetadata | null = null;
      if (track === 'premium_gemini') {
        appliedOptions = buildCanonicalPresetMetadata({
          options,
          productGender: product.gender,
          productCategory: product.category,
          volumeTier,
          appliedBgLabel: genRes.appliedBgLabel,
          appliedFitSummary: genRes.appliedFitSummary,
        });
        setGeneratedPresetMeta(uploaded.url, appliedOptions);

        // 자동 수집 실패가 착샷 생성 응답이나 크레딧 환불 흐름을 건드리지 않도록 독립 try/catch로 완전히 격리합니다.
        try {
          await autoCollectGeneratedModelFit({
            userId,
            imageUrl: uploaded.url,
            meta: appliedOptions,
            sourceType: 'auto_generated',
          });
        } catch (collectErr) {
          console.warn('[FittingGenerate] 모델핏 즉시 자동수집 생략:', collectErr);
        }
      }

      // 생성 완료된 모든 착샷 컷을 상품별 영구 착샷 이력에 즉시 기록해 브라우저 새로고침·대표 변경 시에도 유실되지 않게 합니다.
      const newHistoryItem: ProductFittingHistoryItem = {
        id: `fh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        imageUrl: uploaded.url,
        track,
        label:
          String(genRes.appliedBgLabel || '').trim() ||
          (track === 'standard_vton' ? '스탠다드 VTON' : '프리미엄 실사'),
        appliedFitSummary: genRes.appliedFitSummary,
        appliedBgLabel: genRes.appliedBgLabel,
        modelUsed: genRes.modelUsed,
        elapsedMs: genRes.elapsedMs,
        creditCost,
        volumeTier,
        optionsMeta: appliedOptions || null,
        createdAt: new Date().toISOString(),
      };
      const latestProduct = (await dbStore.getProductById(userId, productId)) || product;
      const nextHistory = mergeProductFittingHistory(latestProduct, [newHistoryItem]);
      const updatedProduct = await dbStore.updateProduct(userId, productId, {
        fittingHistory: nextHistory,
      });

      const updatedUser = await dbStore.findUserById(userId);
      res.json({
        success: true,
        track,
        imageUrl: uploaded.url,
        appliedBgLabel: genRes.appliedBgLabel,
        appliedFitSummary: genRes.appliedFitSummary,
        ...(appliedOptions ? { appliedOptions } : {}),
        modelUsed: genRes.modelUsed,
        elapsedMs: genRes.elapsedMs,
        creditCost,
        baseModelUsed: selectedBaseModel
          ? {
              id: selectedBaseModel.id,
              label: selectedBaseModel.label,
              gender: selectedBaseModel.gender,
              heightCm: selectedBaseModel.heightCm,
              bodyType: selectedBaseModel.bodyType,
              volumeTier: selectedBaseModel.volumeTier,
              bgLabel: selectedBaseModel.bgLabel,
              isPublic: selectedBaseModel.isPublic,
              imageUrl: selectedBaseModel.imageUrl,
            }
          : null,
        volumeTier,
        fittingCredits: updatedUser?.fittingCredits ?? 0,
        historyItem: newHistoryItem,
        fittingHistory: updatedProduct?.fittingHistory || nextHistory,
        product: updatedProduct,
      });
    } catch (genErr: any) {
      await dbStore
        .adjustCredits({
          userId,
          creditType: 'fitting',
          delta: creditCost,
          reason: `상품 #${safeCode} AI 착샷 실패 자동 환불 (${trackLabel}, +${creditCost})`,
          decrementUsage: true,
        })
        .catch(() => {});
      throw genErr;
    }
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || 'AI 모델착샷 생성 중 오류가 발생했습니다.',
    });
  }
});

// 생성된 AI 모델 착샷을 상품 1번 대표 이미지로 확정 반영 (기존 착샷 이력 100% 보존 + 마켓 중복 업로드 방지 + 미수집 컷 폴백 자동수집)
fittingRouter.post('/apply', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const productId = Number(req.body?.productId);
    const imageUrl = String(req.body?.imageUrl || '').trim();
    const label = String(req.body?.label || 'AI 모델 착용샷').trim();

    const product = await dbStore.getProductById(userId, productId);
    if (!product || !imageUrl) {
      res.status(400).json({ success: false, error: '상품 또는 착샷 URL이 유효하지 않습니다.' });
      return;
    }

    const existingHistoryItem = (product.fittingHistory || []).find(
      (item) => item.imageUrl === imageUrl
    );
    const cachedMeta = getGeneratedPresetMeta(imageUrl);
    const clientMeta = sanitizeClientPresetMetadata(req.body?.appliedOptions, {
      gender: product.gender,
      category: product.category,
      productName: product.productName,
    });
    const historyMeta = sanitizeClientPresetMetadata(existingHistoryItem?.optionsMeta, {
      gender: product.gender,
      category: product.category,
      productName: product.productName,
    });

    const resolvedTrack: FittingTrack = existingHistoryItem?.track
      ? existingHistoryItem.track
      : String(req.body?.track || '').trim() === 'standard_vton'
        ? 'standard_vton'
        : 'premium_gemini';

    const appliedHistorySeed: ProductFittingHistoryItem = {
      id:
        existingHistoryItem?.id ||
        `fh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      imageUrl,
      track: resolvedTrack,
      label:
        (existingHistoryItem?.label && !GENERIC_FITTING_LABELS.has(existingHistoryItem.label)
          ? existingHistoryItem.label
          : label) ||
        cachedMeta?.bgLabel ||
        'AI 모델 착용샷',
      appliedFitSummary:
        existingHistoryItem?.appliedFitSummary ||
        (typeof req.body?.appliedFitSummary === 'string' && req.body.appliedFitSummary.trim()
          ? req.body.appliedFitSummary.trim()
          : cachedMeta?.fitSummary || undefined),
      appliedBgLabel:
        existingHistoryItem?.appliedBgLabel ||
        (typeof req.body?.appliedBgLabel === 'string' && req.body.appliedBgLabel.trim()
          ? req.body.appliedBgLabel.trim()
          : cachedMeta?.bgLabel || undefined),
      modelUsed: existingHistoryItem?.modelUsed,
      elapsedMs: existingHistoryItem?.elapsedMs,
      creditCost: existingHistoryItem?.creditCost,
      volumeTier:
        existingHistoryItem?.volumeTier || cachedMeta?.volumeTier || clientMeta?.volumeTier,
      optionsMeta: existingHistoryItem?.optionsMeta || cachedMeta || clientMeta || null,
      createdAt: existingHistoryItem?.createdAt || new Date().toISOString(),
    };

    // product.images를 교체하기 전에 기존 ai_fitting 이미지와 fittingHistory를 모두 병합 보존합니다.
    const nextHistory = mergeProductFittingHistory(product, [appliedHistorySeed]);

    const fittingItem: ProductImageItem = {
      id: `fit_${Date.now()}`,
      url: imageUrl,
      role: 'ai_fitting',
      label,
      isMain: true,
      mimeType: imageUrl.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg',
    };

    // 마켓(구제로·번장·중고나라·후르츠·차란)에 미선택 옛 착샷이 중복 업로드되지 않도록
    // product.images에서는 기존 ai_fitting 슬롯을 정리하고 1번 대표 착샷 1장만 유지합니다.
    const keptOthers = product.images
      .filter((i) => i.role !== 'ai_fitting' && i.url !== imageUrl)
      .map((i) => ({ ...i, isMain: false }));
    const nextImages = [fittingItem, ...keptOthers];

    const updated = await dbStore.updateProduct(userId, productId, {
      images: nextImages,
      thumbnailUrl: imageUrl,
      fittingHistory: nextHistory,
    });

    // 과거 패치 전 생성된 나노바나나 착샷 이력 컷이 미수집 상태라면 대표 적용 시 공용 모델핏 DB에 안전하게 폴백 수집합니다.
    // - 이미 /generate에서 자동 수집되었거나 슈퍼관리자가 'rejected'로 제외한 URL은 findModelArchiveByImageUrl 중복 검사로
    //   절대 덮어쓰거나 재승인되지 않으며, standard_vton 2차 합성물은 제외합니다.
    // - 자동수집 오류가 대표 이미지 반영 응답을 실패시키지 않도록 독립 try/catch로 완전히 격리합니다.
    try {
      // 클라이언트가 appliedOptions를 보내지 않은 경우(이력 컷 재적용 등)에도 DB 이력의 optionsMeta를 우선 폴백합니다.
      const fallbackMeta = clientMeta || historyMeta;
      const meta: FittingPresetMetadata | null = cachedMeta
        ? fallbackMeta
          ? { ...fallbackMeta, ...cachedMeta }
          : cachedMeta
        : fallbackMeta;

      if (resolvedTrack === 'premium_gemini' && meta) {
        await autoCollectGeneratedModelFit({
          userId,
          imageUrl,
          meta,
          sourceType: 'auto_applied',
        });
      }
    } catch (collectErr) {
      console.warn('[FittingApply] 모델핏 폴백 자동수집 생략:', collectErr);
    }

    res.json({
      success: true,
      product: updated,
      fittingHistory: updated?.fittingHistory || nextHistory,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '착샷 반영 실패' });
  }
});

// 상품별 AI 착샷 이력 단건 삭제 (현재 1번 대표사진으로 적용 중인 컷은 오삭제 방지를 위해 400 차단)
fittingRouter.delete(
  '/history/:productId/:historyId',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.userId;
      const productId = Number(req.params.productId);
      const historyId = String(req.params.historyId || '').trim();

      if (!Number.isInteger(productId) || productId <= 0 || !historyId) {
        res.status(400).json({
          success: false,
          error: '유효한 상품 ID 또는 착샷 이력 ID가 아닙니다.',
        });
        return;
      }

      const product = await dbStore.getProductById(userId, productId);
      if (!product) {
        res.status(404).json({ success: false, error: '대상 상품을 찾을 수 없습니다.' });
        return;
      }

      const mergedHistory = mergeProductFittingHistory(product, []);
      const target = mergedHistory.find((item) => item.id === historyId);
      if (!target) {
        res.status(404).json({ success: false, error: '삭제할 착샷 이력을 찾을 수 없습니다.' });
        return;
      }

      if (
        product.images[0]?.role === 'ai_fitting' &&
        product.images[0]?.url === target.imageUrl
      ) {
        res.status(400).json({
          success: false,
          error: '현재 1번 대표사진으로 적용 중인 컷은 다른 컷을 대표로 바꾼 뒤 삭제해 주세요.',
        });
        return;
      }

      const nextHistory = mergedHistory.filter((item) => item.id !== historyId);
      const hasLeftoverDuplicateImage = product.images.some(
        (im, idx) => idx > 0 && im.role === 'ai_fitting' && im.url === target.imageUrl
      );

      const updatePatch: Partial<Omit<ProductItem, 'id' | 'userId' | 'username' | 'createdAt'>> = {
        fittingHistory: nextHistory,
      };
      if (hasLeftoverDuplicateImage) {
        updatePatch.images = product.images.filter(
          (im, idx) => !(idx > 0 && im.role === 'ai_fitting' && im.url === target.imageUrl)
        );
      }

      const updated = await dbStore.updateProduct(userId, productId, updatePatch);
      res.json({
        success: true,
        fittingHistory: updated?.fittingHistory || nextHistory,
        product: updated,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '착샷 이력 삭제 중 오류가 발생했습니다.',
      });
    }
  }
);

// 고객 착샷 스튜디오 프리셋 갤러리용 승인 완료 공용 프리셋 목록 조회
fittingRouter.get('/presets', requireAuth, async (_req: AuthenticatedRequest, res) => {
  try {
    const items = await dbStore.listApprovedPublicPresets();
    res.json({ success: true, items });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '승인된 스타일 프리셋 목록을 불러오지 못했습니다.',
    });
  }
});

// 전속 모델 보관함(개인 + 공용 모델 뱅크) 조회 — ?includePublic=false 지정 시 개인 모델만 조회
fittingRouter.get('/archives', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const includePublic = String(req.query?.includePublic ?? 'true').toLowerCase() !== 'false';
    const items = await dbStore.listModelArchives(req.authUser!.userId, includePublic);
    res.json({ success: true, items });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '모델 보관함 목록을 불러오지 못했습니다.',
    });
  }
});

// 베이스 모델 아카이브 저장 (체급 자동 산출 · 공용 모델 뱅크 등록은 최고관리자만 허용)
fittingRouter.post('/archives', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const imageUrl = String(req.body?.imageUrl || '').trim();
    if (!imageUrl) {
      res.status(400).json({ success: false, error: '저장할 베이스 모델 이미지 URL이 필요합니다.' });
      return;
    }

    const rawVolumeTier = req.body?.volumeTier;
    const volumeTier: GarmentVolumeTier = isValidVolumeTier(rawVolumeTier)
      ? rawVolumeTier
      : classifyGarmentVolumeTier(
          String(req.body?.category || ''),
          String(req.body?.productName || '')
        );

    const bgLabel = String(req.body?.bgLabel || '').trim().slice(0, 100);
    const zipperState: 'closed' | 'open' =
      String(req.body?.zipperState || '').trim().toLowerCase() === 'open' ? 'open' : 'closed';

    // 보안 경계: 공용 모델 뱅크(isPublic=true) 등록은 최고관리자(admin)에게만 허용합니다.
    const isPublic = req.authUser!.role === 'admin' && Boolean(req.body?.isPublic);
    const parsedHeight = Number(req.body?.heightCm);
    const safeHeightCm =
      Number.isFinite(parsedHeight) && parsedHeight >= 140 && parsedHeight <= 210
        ? Math.round(parsedHeight)
        : 176;

    const rawOptionsMeta =
      req.body?.optionsMeta &&
      typeof req.body.optionsMeta === 'object' &&
      !Array.isArray(req.body.optionsMeta)
        ? (req.body.optionsMeta as Partial<FittingPresetMetadata>)
        : undefined;

    const safeLabel = (String(req.body?.label || '내 피팅 모델').trim() || '내 피팅 모델').slice(
      0,
      100
    );

    // 관리자가 공용 모델 뱅크(isPublic=true)로 수동 저장할 때 이미 자동수집 등으로 동일 URL이 등록되어 있다면
    // 중복 카드를 새로 만들지 않고 기존 레코드의 공개 상태·표시 메타데이터만 갱신 반환합니다.
    if (isPublic) {
      const existing = await dbStore.findModelArchiveByImageUrl(imageUrl);
      if (existing) {
        const updated = await dbStore.updateModelArchiveModeration(existing.id, {
          presetStatus: 'approved',
          isPublic: true,
          label: safeLabel,
          bgLabel,
          volumeTier,
        });
        res.status(200).json({ success: true, item: updated || existing });
        return;
      }
    }

    const created = await dbStore.createModelArchive({
      userId: req.authUser!.userId,
      label: safeLabel,
      gender: String(req.body?.gender || '남성').trim() || '남성',
      heightCm: safeHeightCm,
      bodyType: String(req.body?.bodyType || 'level_2').trim() || 'level_2',
      volumeTier,
      bgLabel,
      zipperState,
      isPublic,
      presetStatus: isPublic ? 'approved' : 'personal',
      sourceType: 'manual',
      optionsMeta: rawOptionsMeta,
      imageUrl,
    });
    res.status(201).json({ success: true, item: created });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || '모델 보관함 저장 실패' });
  }
});

// 베이스 모델 아카이브 삭제 (일반 사용자는 본인 모델만, 관리자는 공용 모델 포함 삭제 허용)
fittingRouter.delete('/archives/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const archiveId = Number(req.params.id);
    if (!Number.isFinite(archiveId) || archiveId <= 0) {
      res.status(400).json({ success: false, error: '유효한 모델 아카이브 ID가 아닙니다.' });
      return;
    }
    await dbStore.deleteModelArchive(
      req.authUser!.userId,
      archiveId,
      req.authUser!.role === 'admin'
    );
    res.json({ success: true });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || '모델 보관함 삭제 실패' });
  }
});

/**
 * 공용 베이스 모델 뱅크(60종) 시드 관리 전용 인증 미들웨어
 * - 운영 자동화 스크립트의 `x-release-secret`(crypto.timingSafeEqual) 또는
 *   최고관리자 세션 JWT(`requireAuth` + `requireAdmin`) 중 하나를 통과해야 합니다.
 */
function requireSeedAdminAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const configuredSecret = (process.env.RELEASE_UPLOAD_SECRET || '').trim();
  const providedSecret = String(req.headers['x-release-secret'] || '').trim();
  if (configuredSecret.length >= 24 && providedSecret.length === configuredSecret.length) {
    const a = Buffer.from(configuredSecret, 'utf8');
    const b = Buffer.from(providedSecret, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      next();
      return;
    }
  }
  requireAuth(req, res, () => {
    requireAdmin(req, res, next);
  });
}

/**
 * `x-release-secret` 기반 배치 호출 시 공용 모델 소유자로 기록할 최고관리자 userId를 탐색합니다.
 */
async function resolveSeedOwnerUserId(req: AuthenticatedRequest): Promise<number> {
  if (req.authUser?.userId) {
    return req.authUser.userId;
  }
  const users = await dbStore.listAllUsers();
  const admins = users.filter((u) => u.role === 'admin').sort((a, b) => a.id - b.id);
  return admins[0]?.id || 1;
}

// 공용 베이스 모델 60종 시드 현황 조회 (목표 60 / 등록 수 / 누락 키 / 체급별 집계)
fittingRouter.get(
  '/admin/seed-base-models/status',
  requireSeedAdminAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const ownerUserId = await resolveSeedOwnerUserId(req);
      const status = await getSeedBaseModelStatus(ownerUserId);
      res.json({
        success: true,
        ownerUserId,
        ...status,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '공용 베이스 모델 시드 현황을 조회하지 못했습니다.',
      });
    }
  }
);

// 누락된 공용 베이스 모델 배치 생성 (멱등성 보장 · 워커 풀 동시성 1..4)
fittingRouter.post(
  '/admin/seed-base-models/batch',
  requireSeedAdminAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const ownerUserId = await resolveSeedOwnerUserId(req);
      const limit = req.body?.limit !== undefined ? Number(req.body.limit) : 5;
      const concurrency = req.body?.concurrency !== undefined ? Number(req.body.concurrency) : 3;
      const presetKeys = Array.isArray(req.body?.presetKeys)
        ? req.body.presetKeys.map((k: unknown) => String(k || '').trim()).filter(Boolean)
        : undefined;

      const result = await runSeedBaseModelBatch({
        ownerUserId,
        reqOrigin: resolveReqOrigin(req),
        limit,
        concurrency,
        presetKeys,
      });

      res.json({
        success: true,
        ownerUserId,
        ...result,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || '공용 베이스 모델 배치 생성 중 오류가 발생했습니다.',
      });
    }
  }
);

// 기존 테스트용 공용 시드 베이스 모델(60종) 일괄 정리 (x-release-secret 또는 최고관리자 JWT 허용)
fittingRouter.delete(
  '/admin/seed-base-models',
  requireSeedAdminAuth,
  async (_req: AuthenticatedRequest, res) => {
    try {
      const { deletedCount } = await dbStore.deleteSeededBaseModels();
      res.json({ success: true, deletedCount });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '시드 베이스 모델 정리 중 오류가 발생했습니다.',
      });
    }
  }
);
