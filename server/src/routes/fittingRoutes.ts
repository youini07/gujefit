import { Router } from 'express';
import { dbStore } from '../db/store.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import { readImageBufferFromUrl, uploadBase64Image } from '../storage/storageService.js';
import { generateVirtualTryOnOnServer } from '../services/ai/aiFittingEngine.js';
import type { AiFittingOptions, ProductImageItem } from '../../../shared/types.js';

export const fittingRouter = Router();

function resolveReqOrigin(req: AuthenticatedRequest): string {
  const envPublic = (process.env.PUBLIC_BASE_URL || '').trim();
  if (envPublic) return envPublic.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

// AI 모델 착샷 화보 생성 (실패 시 차감 크레딧 100% 자동 환불)
fittingRouter.post('/generate', requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = req.authUser!.userId;
  const username = req.authUser!.username;
  const productId = Number(req.body?.productId);
  const options: Partial<AiFittingOptions> = req.body?.options || {};

  try {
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

    await dbStore.adjustCredits({
      userId,
      creditType: 'fitting',
      delta: -1,
      reason: `상품 #${product.productCode} AI 모델착샷 생성`,
      incrementUsage: true,
    });

    try {
      const { buffer, mimeType } = await readImageBufferFromUrl(sourceImg.url);
      const genRes = await generateVirtualTryOnOnServer({
        garmentBase64: buffer.toString('base64'),
        garmentMimeType: mimeType,
        options,
        productMeta: {
          gender: product.gender,
          size: product.size,
          realSize: product.realSize,
          productName: product.productName,
          category: product.category,
          brand: product.brand,
          marketDescription: product.marketDescription,
          style: product.style,
        },
        userId,
        username,
      });

      if (!genRes.success || !genRes.imageBase64) {
        throw new Error(genRes.error || 'AI 모델착샷 생성 실패');
      }

      const uploaded = await uploadBase64Image({
        username,
        folderKey: product.productCode,
        base64OrDataUrl: genRes.imageBase64,
        mimeType: genRes.mimeType || 'image/png',
        filePrefix: 'ai_fitting',
        reqOrigin: resolveReqOrigin(req),
      });

      const updatedUser = await dbStore.findUserById(userId);
      res.json({
        success: true,
        imageUrl: uploaded.url,
        appliedBgLabel: genRes.appliedBgLabel,
        appliedFitSummary: genRes.appliedFitSummary,
        modelUsed: genRes.modelUsed,
        fittingCredits: updatedUser?.fittingCredits ?? 0,
      });
    } catch (genErr: any) {
      await dbStore
        .adjustCredits({
          userId,
          creditType: 'fitting',
          delta: 1,
          reason: `상품 #${product.productCode} AI 착샷 실패 자동 환불`,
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
      mimeType: 'image/png',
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

// 전속 모델 보관함(아카이브) 조회 / 저장 / 삭제
fittingRouter.get('/archives', requireAuth, async (req: AuthenticatedRequest, res) => {
  const items = await dbStore.listModelArchives(req.authUser!.userId);
  res.json({ success: true, items });
});

fittingRouter.post('/archives', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const created = await dbStore.createModelArchive({
      userId: req.authUser!.userId,
      label: String(req.body?.label || '내 피팅 모델').trim(),
      gender: String(req.body?.gender || '남성'),
      heightCm: Number(req.body?.heightCm || 176),
      bodyType: String(req.body?.bodyType || 'level_2'),
      imageUrl: String(req.body?.imageUrl || ''),
    });
    res.status(201).json({ success: true, item: created });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || '모델 보관함 저장 실패' });
  }
});

fittingRouter.delete('/archives/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  await dbStore.deleteModelArchive(req.authUser!.userId, Number(req.params.id));
  res.json({ success: true });
});
