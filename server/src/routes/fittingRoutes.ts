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
  FittingStatusResponse,
  FittingTrack,
  GarmentVolumeTier,
  ProductImageItem,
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

// 투트랙 착샷 스튜디오 가용성 · 트랙별 크레딧 단가 · 모델 뱅크 보유 현황 조회
fittingRouter.get('/status', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const [user, allArchives] = await Promise.all([
      dbStore.findUserById(userId),
      dbStore.listModelArchives(userId, true),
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

      const updatedUser = await dbStore.findUserById(userId);
      res.json({
        success: true,
        track,
        imageUrl: uploaded.url,
        appliedBgLabel: genRes.appliedBgLabel,
        appliedFitSummary: genRes.appliedFitSummary,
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

// 생성된 AI 모델 착샷을 상품 1번 대표 이미지로 확정 반영 (원본 정면 보존)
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

    const fittingItem: ProductImageItem = {
      id: `fit_${Date.now()}`,
      url: imageUrl,
      role: 'ai_fitting',
      label,
      isMain: true,
      mimeType: imageUrl.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg',
    };

    const keptOthers = product.images
      .filter((i) => i.url !== imageUrl)
      .map((i) => ({ ...i, isMain: false }));
    const nextImages = [fittingItem, ...keptOthers];

    const updated = await dbStore.updateProduct(userId, productId, {
      images: nextImages,
      thumbnailUrl: imageUrl,
    });

    res.json({ success: true, product: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '착샷 반영 실패' });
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

    const created = await dbStore.createModelArchive({
      userId: req.authUser!.userId,
      label: (String(req.body?.label || '내 피팅 모델').trim() || '내 피팅 모델').slice(0, 100),
      gender: String(req.body?.gender || '남성').trim() || '남성',
      heightCm: safeHeightCm,
      bodyType: String(req.body?.bodyType || 'level_2').trim() || 'level_2',
      volumeTier,
      bgLabel,
      zipperState,
      isPublic,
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
