import type {
  ArchivedFittingModel,
  GarmentVolumeTier,
  VtonRecipeKey,
} from '../../../../shared/types.js';
import { dbStore } from '../../db/store.js';
import { readImageBufferFromUrl } from '../../storage/storageService.js';

/**
 * [server/src/services/ai/serverlessVtonService.ts]
 * Track 1 — 서버리스 GPU(Modal FASHN VTON v1.5) 가상 피팅 연동 · 부피 체급 분류 · 베이스 모델 매칭 엔진
 *
 * 왜 별도 서비스 모듈로 분리했는가:
 * 1) Track 2(Gemini Nano Banana 2.1 풀엔진)는 신규 모델·배경·코디를 처음부터 창조하는 프리미엄 트랙이고,
 *    Track 1(FASHN VTON v1.5)은 이미 검증된 모델 뱅크(베이스 모델) 위에 신상품 의류를 고속·초저가로 갈아입히는 트랙입니다.
 * 2) 의류 부피 체급(inner_light / slim_outer / mid_outer / heavy_outer)을 자동 판별해
 *    거대한 패딩 모델 위에 얇은 반팔티를 입혀 어깨·몸통 부피 자국이 남는 물리적 오류를 원천 차단합니다.
 * 3) 로컬 개발 환경(`/uploads/...`)과 프로덕션 환경(Cloudflare R2 `https://img.gujefit.com/...`) 모두에서
 *    베이스 모델 이미지를 누락 없이 워커로 전달할 수 있도록 URL/base64 자동 분기를 제공합니다.
 */

export interface VtonRecipeConfig {
  key: VtonRecipeKey;
  label: string;
  description: string;
  garmentPhotoType: 'flat-lay' | 'model';
  numTimesteps: number;
  guidanceScale: number;
  preferSlimBase: boolean;
}

/**
 * FASHN VTON v1.5 공식 파이프라인에 최적화된 5대 합성 레시피 프리셋
 * - 밴드어드민 실전 검증 레시피를 구제핏 오픈마켓 단품 촬영 환경에 맞춰 이식했습니다.
 */
export const VTON_RECIPES: Record<VtonRecipeKey, VtonRecipeConfig> = {
  balanced_flat: {
    key: 'balanced_flat',
    label: '기본 균형 (20스텝 · CFG 1.5)',
    description: '속도와 디테일의 균형이 가장 좋은 표준 바닥컷/단품 합성 레시피',
    garmentPhotoType: 'flat-lay',
    numTimesteps: 20,
    guidanceScale: 1.5,
    preferSlimBase: false,
  },
  ultra_detail_50: {
    key: 'ultra_detail_50',
    label: '로고·디테일 초정밀 (50스텝 · CFG 1.75)',
    description: '자수 로고·체크 패턴·그래픽 프린트 선명도를 극대화하는 고정밀 레시피',
    garmentPhotoType: 'flat-lay',
    numTimesteps: 50,
    guidanceScale: 1.75,
    preferSlimBase: false,
  },
  soft_natural_drape: {
    key: 'soft_natural_drape',
    label: '자연 주름·색감 동화 (36스텝 · CFG 1.35)',
    description: '니트·셔츠·린넨 등 자연스러운 원단 주름과 조명 색감 동화에 특화',
    garmentPhotoType: 'flat-lay',
    numTimesteps: 36,
    guidanceScale: 1.35,
    preferSlimBase: false,
  },
  slim_base_clean: {
    key: 'slim_base_clean',
    label: '슬림베이스 부피차단 (40스텝 · CFG 1.6)',
    description: '슬림 체급 베이스 모델을 우선 매칭해 기존 옷 부피 잔상을 최소화',
    garmentPhotoType: 'flat-lay',
    numTimesteps: 40,
    guidanceScale: 1.6,
    preferSlimBase: true,
  },
  structured_hanger: {
    key: 'structured_hanger',
    label: '옷걸이·입체 촬영 최적화 (36스텝 · CFG 1.55)',
    description: '옷걸이·마네킹에 걸어 입체적으로 촬영한 자켓·코트류에 최적화',
    garmentPhotoType: 'flat-lay',
    numTimesteps: 36,
    guidanceScale: 1.55,
    preferSlimBase: false,
  },
};

export const VOLUME_TIER_LABELS: Record<GarmentVolumeTier, string> = {
  inner_light: '경량 이너',
  slim_outer: '슬림 아우터',
  mid_outer: '미드 아우터',
  heavy_outer: '헤비 아우터',
};

const VALID_VOLUME_TIERS = new Set<GarmentVolumeTier>([
  'inner_light',
  'slim_outer',
  'mid_outer',
  'heavy_outer',
]);

const VTON_TIMEOUT_MS = 120_000;

/**
 * 아우터/상의 부피 체급(Volume Tier) 4단계 자동 분류기
 * - 밴드어드민 aiModelArchiveStore.js의 분류 기준을 1:1 이식했습니다.
 * - 왜 필요한가: 두꺼운 패딩 모델 위에 얇은 티셔츠를 덮으면 기존 옷의 외곽 부피 자국이 남지만,
 *   동일 체급 또는 슬림 베이스 위에 입히면 자연스러운 핏이 나오므로 체급을 자동 태깅해 매칭합니다.
 */
export function classifyGarmentVolumeTier(
  category: string = '',
  productName: string = ''
): GarmentVolumeTier {
  const combined = `${String(category || '')} ${String(productName || '')}`.toLowerCase();

  // 1) 헤비 아우터 (두꺼운 패딩·푸퍼·무스탕·헤비코트)
  if (
    /(패딩|푸퍼|다운|구스|덕다운|무스탕|시어링|양털\s*코트|더플\s*코트|롱\s*코트|헤비\s*코트|puffer|down\s*jacket|parka|shearling)/.test(
      combined
    )
  ) {
    return 'heavy_outer';
  }

  // 2) 미드 아우터 (바람막이·자켓·블루종·워크자켓·후드집업·플리스·코치자켓·트렌치)
  if (
    /^아우터\s*>/.test(String(category || '').trim()) ||
    /(바람막이|윈드브레이커|자켓|재킷|블루종|워크\s*자켓|데님\s*자켓|청자켓|가죽\s*자켓|레더\s*자켓|후드\s*집업|플리스|뽀글이|사파리|야상|아노락|코치\s*자켓|바시티|스타디움|점퍼|트렌치|맥코트|windbreaker|jacket|blouson|fleece|anorak|coat)/.test(
      combined
    )
  ) {
    // 아우터 카테고리 중에서도 얇은 가디건·트랙탑·베스트는 만능 베이스인 slim_outer로 세분화
    if (/(가디건|카디건|트랙탑|져지|저지|베스트|조끼|cardigan|track\s*top|vest)/.test(combined)) {
      return 'slim_outer';
    }
    return 'mid_outer';
  }

  // 3) 슬림 아우터 & 미들 레이어 (가디건·트랙탑·맨투맨·후드티·니트 — 만능 베이스 역할)
  if (
    /(가디건|카디건|트랙탑|져지|저지|베스트|조끼|맨투맨|스웨트셔츠|후드티|후디|니트|스웨터|집업|셔켓|블레이저|cardigan|sweatshirt|hoodie|knit|sweater)/.test(
      combined
    )
  ) {
    return 'slim_outer';
  }

  // 4) 경량 이너/단품 상의 (반팔티·긴팔티·셔츠·폴로티)
  return 'inner_light';
}

export function isValidVolumeTier(raw: unknown): raw is GarmentVolumeTier {
  return typeof raw === 'string' && VALID_VOLUME_TIERS.has(raw as GarmentVolumeTier);
}

export function resolveVtonRecipe(rawKey?: unknown): VtonRecipeConfig {
  const key = String(rawKey || '').trim() as VtonRecipeKey;
  return VTON_RECIPES[key] || VTON_RECIPES.balanced_flat;
}

/**
 * Modal 서버리스 VTON 엔드포인트 URL이 환경변수에 설정되어 있는지 확인합니다.
 */
export function isServerlessVtonConfigured(): boolean {
  return Boolean((process.env.VTON_WORKER_URL || '').trim());
}

function normalizeArchiveGender(rawGender: string): '남성' | '여성' {
  const g = String(rawGender || '').trim().toLowerCase();
  if (g === 'female' || g.includes('여')) return '여성';
  return '남성';
}

function isPublicHttpsUrl(url: string): boolean {
  const trimmed = String(url || '').trim();
  if (!/^https:\/\//i.test(trimmed)) return false;
  // 로컬 터널/루프백 주소는 외부 Modal 컨테이너가 역접속할 수 없으므로 제외
  if (/^https:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(trimmed)) return false;
  return true;
}

function stripDataUrlPrefix(b64OrDataUrl: string): string {
  const trimmed = String(b64OrDataUrl || '').trim();
  const match = trimmed.match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/i);
  return match ? match[1].trim() : trimmed;
}

export interface SelectBaseModelOptions {
  baseModelId?: number;
  desiredGender: '남성' | '여성';
  garmentVolumeTier: GarmentVolumeTier;
  preferSlimBase?: boolean;
  preferredBodyType?: string;
  preferredBgLabel?: string;
}

/**
 * 아카이브(내 모델 + 공용 모델 뱅크) 중 신상품의 성별·부피 체급·희망 체형/배경에 가장 잘 맞는 베이스 모델 1장을 선택합니다.
 * - baseModelId가 명시되면 사용자의 직접 선택을 최우선 존중합니다.
 * - 자동 매칭 시: 성별 일치 모델 풀을 우선 필터링한 뒤,
 *   [같은 체급 최우선 > slim_outer 만능 베이스 > 역방향 매칭(헤비 베이스 위 경량 상의) 강력 감점] +
 *   희망 체형/배경 가산점 + 거울 셀카(mirror_selfie) 구도 감점 규칙으로 점수를 산출합니다.
 */
export function selectBestBaseModelForGarment(
  archives: ArchivedFittingModel[],
  opts: SelectBaseModelOptions
): ArchivedFittingModel | null {
  if (!Array.isArray(archives) || archives.length === 0) {
    return null;
  }

  // 1) 사용자가 특정 베이스 모델을 직접 지정한 경우 최우선 반환
  if (opts.baseModelId && Number.isFinite(opts.baseModelId)) {
    const exact = archives.find((a) => a.id === opts.baseModelId);
    if (exact) return exact;
  }

  // 2) 성별 일치 모델 풀 우선 필터링 (일치 풀이 0개일 때만 전체 풀로 안전 폴백)
  const genderMatched = archives.filter(
    (m) => normalizeArchiveGender(m.gender) === opts.desiredGender
  );
  const pool = genderMatched.length > 0 ? genderMatched : archives;

  const normalizedPreferredBodyType = String(opts.preferredBodyType || '').trim().toLowerCase();
  const normalizedPreferredBgLabel = String(opts.preferredBgLabel || '').trim();

  // 3) 부피 체급 호환성 점수 계산
  const scored = pool.map((model, index) => {
    const baseTier: GarmentVolumeTier = isValidVolumeTier(model.volumeTier)
      ? model.volumeTier
      : 'mid_outer';
    let score = 0;

    if (opts.preferSlimBase) {
      // slim_base_clean 레시피: 슬림/경량 베이스 최우선, 헤비 베이스 강력 차단
      if (baseTier === 'slim_outer') score += 40;
      else if (baseTier === 'inner_light') score += 34;
      else if (baseTier === 'mid_outer') score += 8;
      else score -= 45;
    } else if (baseTier === opts.garmentVolumeTier) {
      // 같은 체급 최우선 매칭
      score += 42;
    } else if (opts.garmentVolumeTier === 'inner_light') {
      // 경량 티/셔츠는 슬림 베이스가 만능 대안, 헤비 아우터 베이스 위 합성은 역방향 강력 감점
      if (baseTier === 'slim_outer') score += 28;
      else if (baseTier === 'mid_outer') score += 4;
      else if (baseTier === 'heavy_outer') score -= 48;
    } else if (opts.garmentVolumeTier === 'slim_outer') {
      if (baseTier === 'inner_light') score += 24;
      else if (baseTier === 'mid_outer') score += 10;
      else if (baseTier === 'heavy_outer') score -= 36;
    } else if (opts.garmentVolumeTier === 'mid_outer') {
      // 미드 아우터는 slim_outer가 만능 베이스, 헤비 베이스는 부피 과다로 감점
      if (baseTier === 'slim_outer') score += 30;
      else if (baseTier === 'inner_light') score += 18;
      else if (baseTier === 'heavy_outer') score -= 24;
    } else {
      // heavy_outer(패딩·헤비코트)는 미드/슬림/경량 어느 베이스 위에도 깔끔하게 덮임
      if (baseTier === 'mid_outer') score += 28;
      else if (baseTier === 'slim_outer') score += 24;
      else if (baseTier === 'inner_light') score += 16;
    }

    // 희망 체형(+14) · 희망 배경(+12) 가산점:
    // 같은 체급 안에서는 셀러가 고른 체형·배경을 정확히 선택하되,
    // 역방향 부피 감점(-36/-48)보다는 약하게 유지해 헤비 패딩 모델에 얇은 티를 입히는 물리 오류를 원천 차단합니다.
    if (
      normalizedPreferredBodyType &&
      String(model.bodyType || '').trim().toLowerCase() === normalizedPreferredBodyType
    ) {
      score += 14;
    }
    if (
      normalizedPreferredBgLabel &&
      String(model.bgLabel || '').trim() === normalizedPreferredBgLabel
    ) {
      score += 12;
    }

    // 자동 매칭 시 스마트폰이 상반신을 가리는 거울 셀카(mirror_selfie)보다
    // 정면 스냅샷(neck_down) 베이스 모델이 우선 매칭되도록 감점을 적용합니다.
    // (명시적 baseModelId 지정 시에는 1단계에서 최우선 반환되므로 영향 없음)
    if (model.optionsMeta?.framing === 'mirror_selfie') {
      score -= 30;
    }

    // 동점 시 dbStore.listModelArchives 정렬 순서(본인 모델 우선 -> 최신순)를 유지하기 위한 미세 타이브레이커
    score -= index * 0.01;

    return { model, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.model || null;
}

export interface GenerateServerlessVtonParams {
  baseModel: ArchivedFittingModel;
  garmentBase64: string;
  garmentMimeType?: string;
  recipeKey?: VtonRecipeKey;
  garmentVolumeTier?: GarmentVolumeTier;
  category?: 'tops' | 'bottoms' | 'one-pieces';
  seed?: number;
  upscale2x?: boolean;
  userId?: number;
  username?: string;
}

export interface GenerateServerlessVtonResult {
  success: boolean;
  imageBase64?: string;
  mimeType?: string;
  elapsedMs?: number;
  modelUsed?: string;
  appliedBgLabel?: string;
  appliedFitSummary?: string;
  width?: number;
  height?: number;
  gpu?: string;
  error?: string;
}

/**
 * Modal 서버리스 GPU 워커(FASHN VTON v1.5)에 POST 요청을 보내 고속 가상 피팅 이미지를 생성합니다.
 */
export async function generateServerlessVtonOnServer(
  params: GenerateServerlessVtonParams
): Promise<GenerateServerlessVtonResult> {
  const startedAt = Date.now();
  const workerUrl = (process.env.VTON_WORKER_URL || '').trim();
  if (!workerUrl) {
    return {
      success: false,
      elapsedMs: Date.now() - startedAt,
      error:
        '스피드 VTON 워커 주소(VTON_WORKER_URL)가 설정되지 않았습니다. gpu-worker/README.md를 참고해 Modal 워커를 배포해 주세요.',
    };
  }

  const recipe = resolveVtonRecipe(params.recipeKey);
  const cleanGarmentB64 = stripDataUrlPrefix(params.garmentBase64);
  if (!cleanGarmentB64) {
    return {
      success: false,
      elapsedMs: Date.now() - startedAt,
      error: '합성할 원본 의류 이미지 데이터가 비어 있습니다.',
    };
  }

  // 베이스 모델 이미지 전달 방식 자동 결정:
  // - R2 등 공개 HTTPS URL이면 personImageUrl로 전달해 서버 대역폭/메모리를 아끼고,
  // - 로컬 개발 `/uploads/...` 또는 data URL이면 직접 읽어 personImageBase64로 안전하게 전달합니다.
  const modelUrl = String(params.baseModel.imageUrl || '').trim();
  let personImageUrl: string | undefined;
  let personImageBase64: string | undefined;

  try {
    if (/^data:image\//i.test(modelUrl)) {
      personImageBase64 = stripDataUrlPrefix(modelUrl);
    } else if (isPublicHttpsUrl(modelUrl)) {
      personImageUrl = modelUrl;
    } else {
      const loaded = await readImageBufferFromUrl(modelUrl);
      personImageBase64 = loaded.buffer.toString('base64');
    }
  } catch (readErr: any) {
    return {
      success: false,
      elapsedMs: Date.now() - startedAt,
      error: `베이스 모델 이미지를 불러오지 못했습니다: ${readErr?.message || readErr}`,
    };
  }

  const requestBody: Record<string, unknown> = {
    ...(personImageUrl ? { personImageUrl } : {}),
    ...(personImageBase64 ? { personImageBase64 } : {}),
    garmentImageBase64: cleanGarmentB64,
    category: params.category || 'tops',
    garmentPhotoType: recipe.garmentPhotoType,
    numTimesteps: recipe.numTimesteps,
    guidanceScale: recipe.guidanceScale,
    upscale2x: params.upscale2x !== false,
    ...(typeof params.seed === 'number' && Number.isFinite(params.seed)
      ? { seed: Math.trunc(params.seed) }
      : {}),
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const workerSecret = (process.env.VTON_WORKER_SECRET || '').trim();
  if (workerSecret) {
    headers.Authorization = `Bearer ${workerSecret}`;
  }

  // 콜드 스타트 + 추론 + 2배 업스케일을 고려한 120초 타임아웃 제어
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), VTON_TIMEOUT_MS);

  try {
    const response = await fetch(workerUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });

    const rawText = await response.text();
    let parsed: any = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }

    if (response.status === 401 || response.status === 403) {
      return {
        success: false,
        elapsedMs: Date.now() - startedAt,
        error:
          parsed?.error ||
          'VTON 워커 인증 시크릿(VTON_WORKER_SECRET)이 일치하지 않습니다. Railway와 Modal의 시크릿 설정을 확인해 주세요.',
      };
    }

    if (!response.ok || !parsed?.success || !parsed?.imageBase64) {
      const detail =
        parsed?.error ||
        (rawText ? rawText.slice(0, 220) : `HTTP ${response.status} 응답 오류`);
      return {
        success: false,
        elapsedMs: Date.now() - startedAt,
        error: `스피드 VTON 합성 실패: ${detail}`,
      };
    }

    const elapsedMs = Date.now() - startedAt;

    // 관리자 사용량 원장에 VTON 추론 1회 기록 (기록 실패가 착샷 응답을 깨뜨리지 않도록 안전 처리)
    await dbStore
      .recordTokenUsage({
        userId: Number(params.userId || 0),
        username: String(params.username || ''),
        feature: 'ai_fitting_vton',
        modelName: 'fashn-vton-1.5',
        inputTokens: 0,
        outputTokens: 1,
      })
      .catch(() => {});

    const tierKey: GarmentVolumeTier =
      params.garmentVolumeTier ||
      (isValidVolumeTier(params.baseModel.volumeTier)
        ? params.baseModel.volumeTier
        : 'mid_outer');
    const appliedBgLabel =
      String(params.baseModel.bgLabel || '').trim() ||
      String(params.baseModel.label || '').trim() ||
      '모델 뱅크 배경';
    const appliedFitSummary = `VTON 스피드 (${recipe.label}) · 베이스: ${params.baseModel.label} (${params.baseModel.gender} ${params.baseModel.heightCm}cm · ${VOLUME_TIER_LABELS[tierKey]})`;

    return {
      success: true,
      imageBase64: stripDataUrlPrefix(String(parsed.imageBase64)),
      mimeType: String(parsed.mimeType || 'image/jpeg'),
      elapsedMs,
      modelUsed: 'fashn-vton-1.5-serverless',
      appliedBgLabel,
      appliedFitSummary,
      width: typeof parsed.width === 'number' ? parsed.width : undefined,
      height: typeof parsed.height === 'number' ? parsed.height : undefined,
      gpu: parsed.gpu ? String(parsed.gpu) : undefined,
    };
  } catch (err: any) {
    const elapsedMs = Date.now() - startedAt;
    const isAbort = err?.name === 'AbortError' || /abort/i.test(String(err?.message || ''));
    return {
      success: false,
      elapsedMs,
      error: isAbort
        ? '서버리스 GPU(Modal) 응답 시간이 초과되었습니다(120초). 최초 가중치 로딩 중일 수 있으니 잠시 후 다시 시도해 주세요.'
        : `서버리스 VTON 통신 오류: ${err?.message || '알 수 없는 네트워크 오류'}`,
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
}
