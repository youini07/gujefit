import { Router } from 'express';
import multer from 'multer';
import {
  dbStore,
  FolderStoreError,
  getUserCatalogUpdatedAt,
  stripUserSecret,
} from '../db/store.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import {
  readImageBufferFromUrl,
  uploadBase64Image,
  uploadImageBuffer,
} from '../storage/storageService.js';
import {
  enqueueProductAnalysisTask,
  getActiveQueueCount,
  withUserLock,
  type PreloadedOriginalImage,
} from '../services/ai/analysisQueue.js';
import { aiGroupPhotosOnServer } from '../services/ai/productAiService.js';
import { researchProductPriceOnServer } from '../services/ai/priceResearchService.js';
import {
  isServerlessNukkiConfigured,
  runServerlessNukkiOnServer,
} from '../services/ai/serverlessNukkiService.js';
import { generateDetailCutsForCloudProduct } from '../services/image/detailCutService.js';
import { buildUncompressedZip } from '../services/image/zipStore.js';
import {
  deleteProductsFromGujero,
  syncProductChangeToGujero,
} from '../services/platforms/gujeroService.js';
import {
  deleteProductsFromSmartStore,
  syncProductChangeToSmartStore,
} from '../services/platforms/naverSmartStoreService.js';
import { enqueueMarketHelperJob } from './pcHelperRoutes.js';
import { parseFolderIdInput, sendFolderError } from './folderRoutes.js';
import {
  formatDeletedMarketplacePid,
  isActiveMarketplacePid,
} from '../../../shared/autoUploadPayload.js';
import { parseSafeKrwInteger } from '../../../shared/priceUtils.js';
import type {
  AutoUploadMarket,
  FolderMoveCodeMode,
  FruitsUploadMode,
  ProductImageItem,
  ProductItem,
  WorkspaceChannelKey,
} from '../../../shared/types.js';

export const productRouter = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 15 },
});

function resolveReqOrigin(req: AuthenticatedRequest): string {
  const envPublic = (process.env.PUBLIC_BASE_URL || '').trim();
  if (envPublic) return envPublic.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

/** 한 번에 이동할 수 있는 최대 상품 수 (품번 재발급은 상품마다 DB 왕복이 있어 과도한 요청을 막습니다) */
const MAX_MOVE_PRODUCT_COUNT = 5_000;

/**
 * 상품 등록 요청의 저장 폴더(folderId)를 해석합니다. JSON 바디와 multipart 문자열 양쪽을 지원합니다.
 * - 키 자체가 없거나 'undefined' 문자열: undefined → 사용자의 작업 폴더에 저장
 * - null / '' / 'null': null → 미분류
 * - 숫자(문자열): 해당 폴더 (소유권 검증은 저장소에서 수행, 잘못된 값은 미분류로 안전 처리)
 * - multer가 만드는 body는 프로토타입이 없는 객체일 수 있어 hasOwnProperty를 직접 호출합니다.
 */
function parseRequestedFolderId(body: unknown): number | null | undefined {
  if (!body || typeof body !== 'object') return undefined;
  if (!Object.prototype.hasOwnProperty.call(body, 'folderId')) return undefined;
  const raw = (body as Record<string, unknown>).folderId;
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const text = String(raw).trim();
  if (text.toLowerCase() === 'undefined') return undefined;
  if (!text || text.toLowerCase() === 'null') return null;
  const n = Number(text);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// 초경량 변경 감지 폴링 엔드포인트 (변경 시에만 목록을 다시 불러와 트래픽 80%+ 절감)
productRouter.get('/sync-state', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const user = await dbStore.findUserById(userId);
    res.json({
      success: true,
      catalogUpdatedAt: getUserCatalogUpdatedAt(userId),
      analyzingCount: getActiveQueueCount(userId),
      analysisCredits: user?.analysisCredits ?? 0,
      fittingCredits: user?.fittingCredits ?? 0,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '동기화 상태 조회 실패' });
  }
});

// 내 전체 상품 목록 조회
productRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const items = await dbStore.listProducts(req.authUser!.userId);
    res.json({
      success: true,
      catalogUpdatedAt: getUserCatalogUpdatedAt(req.authUser!.userId),
      items,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '상품 목록 조회 실패' });
  }
});

/**
 * 신규 상품 업로드 + AI 분석 큐 등록 (Multipart 파일 및 Base64 배열 모두 지원)
 */
productRouter.post(
  '/',
  requireAuth,
  upload.array('photos', 15),
  async (req: AuthenticatedRequest, res) => {
    const userId = req.authUser!.userId;
    const username = req.authUser!.username;
    const reqOrigin = resolveReqOrigin(req);

    try {
      const files = (req.files as Express.Multer.File[]) || [];
      let base64Photos: Array<{ base64: string; mimeType?: string; role?: string; label?: string }> = [];
      if (req.body?.base64Photos) {
        base64Photos =
          typeof req.body.base64Photos === 'string'
            ? JSON.parse(req.body.base64Photos)
            : req.body.base64Photos;
      }

      if (files.length === 0 && (!Array.isArray(base64Photos) || base64Photos.length === 0)) {
        res.status(400).json({ success: false, error: '최소 1장 이상의 상품 사진을 업로드해 주세요.' });
        return;
      }

      const skipAi = String(req.body?.skipAi || '') === 'true';
      const applyNukki = String(req.body?.applyNukki || '') === 'true';
      const autoGenerateDetailCuts = String(req.body?.autoGenerateDetailCuts ?? 'true') !== 'false';
      const manualProductCode = String(req.body?.productCode || '').trim().slice(0, 60);
      const includeCodeInTitle =
        req.body?.includeCodeInTitle === undefined
          ? true
          : typeof req.body.includeCodeInTitle === 'string'
            ? req.body.includeCodeInTitle.trim().toLowerCase() !== 'false'
            : Boolean(req.body.includeCodeInTitle);
      const realSize = String(req.body?.realSize || '').trim();
      const condition = String(req.body?.condition || '사용감 적음').trim();
      const defect = String(req.body?.defect || '').trim();
      const authenticity = String(req.body?.authenticity || '정가품모름').trim();
      const salePrice = parseSafeKrwInteger(req.body?.salePrice);
      const requestedFolderId = parseRequestedFolderId(req.body);

      // AI 분석 사용 시 선차감 (실패 시 analysisQueue에서 100% 자동 환불)
      if (!skipAi) {
        await dbStore.adjustCredits({
          userId,
          creditType: 'analysis',
          delta: -1,
          reason: '신규 상품 AI 분석 요청',
          incrementUsage: true,
        });
      }

      const preloadedOriginals: PreloadedOriginalImage[] = [];

      // 고객 전용 채번 락 안에서 초안 생성 및 병렬 스토리지 업로드 수행 (동시 연속 업로드 순번 꼬임 0%)
      const createdProduct = await withUserLock(userId, async () => {
        const tempFolderKey = `item_${Date.now()}`;
        const batchTs = Date.now();
        const storedImages: ProductImageItem[] = [];

        // 브라우저 무과금 배경제거(누끼) 대표 이미지가 함께 전달된 경우 1번으로 우선 배치
        const hasNukkiDataUrl = Boolean(
          req.body?.nukkiDataUrl && String(req.body.nukkiDataUrl).startsWith('data:image/')
        );
        const nukkiUploadPromise: Promise<ProductImageItem | null> = hasNukkiDataUrl
          ? uploadBase64Image({
              username,
              folderKey: tempFolderKey,
              base64OrDataUrl: String(req.body.nukkiDataUrl),
              filePrefix: '00_main_nukki',
              reqOrigin,
            }).then((nukkiUp) => ({
              id: `nukki_${batchTs}`,
              url: nukkiUp.url,
              role: 'main_nukki' as const,
              label: '1번 배경제거 대표컷',
              isMain: true,
              mimeType: nukkiUp.mimeType,
            }))
          : Promise.resolve(null);

        // Multipart 원본 파일 병렬 업로드 (원본 인덱스 순서 보존 + AI/디테일컷용 메모리 버퍼 동시 확보)
        const filesUploadPromise = Promise.all(
          files.map(async (f, i) => {
            const mimeType = f.mimetype || 'image/jpeg';
            const up = await uploadImageBuffer({
              username,
              folderKey: tempFolderKey,
              buffer: f.buffer,
              mimeType,
              filePrefix: `orig_${i + 1}`,
              reqOrigin,
            });
            return {
              imageItem: {
                id: `orig_${batchTs}_${i + 1}`,
                url: up.url,
                role: 'original' as const,
                label: `원본 ${i + 1}`,
                isMain: false,
                mimeType,
              },
              preloaded: !skipAi
                ? ({
                    buffer: f.buffer,
                    mimeType,
                    base64: f.buffer.toString('base64'),
                  } as PreloadedOriginalImage)
                : null,
            };
          })
        );

        // Base64 이미지 병렬 업로드 (1회만 디코딩해 R2 업로드와 백그라운드 분석 큐에 중복 디코딩 없이 재사용)
        const validBase64Entries = Array.isArray(base64Photos)
          ? base64Photos
              .map((item, idx) => ({ item, idx }))
              .filter(({ item }) => Boolean(item?.base64))
          : [];

        const base64UploadPromise = Promise.all(
          validBase64Entries.map(async ({ item, idx }) => {
            const role =
              item.role === 'main_nukki' ? ('main_nukki' as const) : ('original' as const);
            const rawTrimmed = String(item.base64).trim();
            const match = rawTrimmed.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/i);
            const detectedMime = match ? match[1] : item.mimeType || 'image/jpeg';
            const pureBase64 = match ? match[2].trim() : rawTrimmed;
            const buffer = Buffer.from(pureBase64, 'base64');

            const up = await uploadImageBuffer({
              username,
              folderKey: tempFolderKey,
              buffer,
              mimeType: detectedMime,
              filePrefix: `${role}_${idx + 1}`,
              reqOrigin,
            });
            return {
              imageItem: {
                id: `${role}_${batchTs}_${idx + 1}`,
                url: up.url,
                role,
                label:
                  item.label || (role === 'main_nukki' ? '배경제거 대표컷' : `원본 ${idx + 1}`),
                isMain: false,
                mimeType: detectedMime,
              },
              preloaded:
                !skipAi && role === 'original'
                  ? ({
                      buffer,
                      mimeType: detectedMime,
                      base64: pureBase64,
                    } as PreloadedOriginalImage)
                  : null,
            };
          })
        );

        const [nukkiItem, uploadedFiles, uploadedBase64s] = await Promise.all([
          nukkiUploadPromise,
          filesUploadPromise,
          base64UploadPromise,
        ]);

        if (nukkiItem) {
          storedImages.push(nukkiItem);
        }
        for (const entry of uploadedFiles) {
          storedImages.push(entry.imageItem);
          if (entry.preloaded) {
            preloadedOriginals.push(entry.preloaded);
          }
        }
        for (const entry of uploadedBase64s) {
          storedImages.push(entry.imageItem);
          if (entry.preloaded) {
            preloadedOriginals.push(entry.preloaded);
          }
        }
        for (let i = 0; i < storedImages.length; i++) {
          storedImages[i].isMain = i === 0;
        }

        const draft = await dbStore.createDraftProduct({
          userId,
          username,
          images: storedImages,
          realSize,
          condition,
          defect,
          authenticity,
          salePrice,
          manualProductCode,
          includeCodeInTitle,
          folderId: requestedFolderId,
        });

        if (skipAi) {
          const manualTitle = String(req.body?.productName || `빈티지 상품 #${draft.seqNum}`).trim();
          return (
            (await dbStore.updateProduct(userId, draft.id, {
              analysisStatus: 'done',
              productName: manualTitle,
              color: String(req.body?.color || '').trim(),
              material: String(req.body?.material || '').trim(),
              targetGroup: (req.body?.targetGroup as any) || '남성',
              marketDescription: String(req.body?.marketDescription || '').trim(),
            })) || draft
          );
        }

        return draft;
      });

      if (!skipAi) {
        enqueueProductAnalysisTask({
          userId,
          productId: createdProduct.id,
          autoGenerateDetailCuts,
          applyNukki: applyNukki && !req.body?.nukkiDataUrl,
          preloadedOriginals,
          reqOrigin,
        });
      }

      const freshUser = await dbStore.findUserById(userId);
      res.status(201).json({
        success: true,
        product: createdProduct,
        analysisCredits: freshUser?.analysisCredits ?? 0,
      });
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: err?.message || '상품 등록 중 오류가 발생했습니다.',
      });
    }
  }
);

/**
 * 상품 일괄 폴더 이동 (디렉토리 뷰 잘라내기→붙여넣기 · 드래그 이동)
 * - codeMode='reissue'(기본): 대상 폴더 규칙으로 새 관리품번 발급 + 이전 품번은 이력으로 보관
 * - codeMode='keep': 폴더만 바꾸고 관리품번 유지
 * - `/:id/...` 형태 라우트보다 먼저 등록해 경로 충돌 가능성을 없앱니다.
 */
productRouter.post('/move', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const rawIds = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
    const productIds: number[] = rawIds
      .map((n: unknown) => Number(n))
      .filter((n: number) => Number.isInteger(n) && n > 0);
    if (productIds.length === 0) {
      throw new FolderStoreError('이동할 상품을 선택해 주세요.');
    }
    if (productIds.length > MAX_MOVE_PRODUCT_COUNT) {
      throw new FolderStoreError(
        `한 번에 최대 ${MAX_MOVE_PRODUCT_COUNT.toLocaleString('ko-KR')}개까지 이동할 수 있습니다.`
      );
    }
    const targetFolderId = parseFolderIdInput(req.body?.targetFolderId, '이동할 폴더');
    const rawMode = String(req.body?.codeMode ?? '').trim();
    if (rawMode && rawMode !== 'reissue' && rawMode !== 'keep') {
      throw new FolderStoreError('관리품번 처리 방식이 올바르지 않습니다.');
    }
    const codeMode: FolderMoveCodeMode = rawMode === 'keep' ? 'keep' : 'reissue';

    const result = await dbStore.moveProductsToFolder(
      req.authUser!.userId,
      productIds,
      targetFolderId,
      codeMode
    );
    res.json({ success: true, ...result });
  } catch (err) {
    sendFolderError(res, err, '상품을 폴더로 옮기지 못했습니다.');
  }
});

// 기존 상품 AI 재분석 요청
productRouter.post('/:id/reanalyze', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const productId = Number(req.params.id);
    const product = await dbStore.getProductById(userId, productId);
    if (!product) {
      res.status(404).json({ success: false, error: '상품을 찾을 수 없습니다.' });
      return;
    }

    const displayCode = product.productCode.trim() || String(product.seqNum || product.id);
    await dbStore.adjustCredits({
      userId,
      creditType: 'analysis',
      delta: -1,
      reason: `상품 #${displayCode} AI 재분석`,
      incrementUsage: true,
    });

    const updated = await dbStore.updateProduct(userId, productId, {
      analysisStatus: 'analyzing',
      analysisError: '',
    });

    enqueueProductAnalysisTask({
      userId,
      productId,
      autoGenerateDetailCuts: false,
      reqOrigin: resolveReqOrigin(req),
    });

    res.json({ success: true, product: updated });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || '재분석 요청 실패' });
  }
});

// 무과금($0) 8부위 디테일컷 4장 합본 수동 생성/재생성
productRouter.post('/:id/detail-cuts', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const productId = Number(req.params.id);
    const product = await dbStore.getProductById(userId, productId);
    if (!product) {
      res.status(404).json({ success: false, error: '상품을 찾을 수 없습니다.' });
      return;
    }

    const detailItems = await generateDetailCutsForCloudProduct({
      product,
      reqOrigin: resolveReqOrigin(req),
    });
    const baseImages = product.images.filter((i) => i.role !== 'detail_cut');
    const updated = await dbStore.updateProduct(userId, productId, {
      images: [...baseImages, ...detailItems],
    });

    res.json({
      success: true,
      generatedCount: detailItems.length,
      product: updated,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '디테일컷 생성 실패' });
  }
});

// 브라우저 무과금 배경제거(누끼) 이미지를 1번 대표사진으로 반영
productRouter.post('/:id/nukki', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const productId = Number(req.params.id);
    const product = await dbStore.getProductById(userId, productId);
    if (!product) {
      res.status(404).json({ success: false, error: '상품을 찾을 수 없습니다.' });
      return;
    }

    const dataUrl = String(req.body?.dataUrl || '').trim();
    if (!dataUrl.startsWith('data:image/')) {
      res.status(400).json({ success: false, error: '유효한 배경제거 이미지 데이터가 없습니다.' });
      return;
    }

    const uploaded = await uploadBase64Image({
      username: product.username,
      folderKey: product.productCode.trim() || `seq_${product.seqNum}`,
      base64OrDataUrl: dataUrl,
      filePrefix: 'main_nukki',
      reqOrigin: resolveReqOrigin(req),
    });

    const newNukkiItem: ProductImageItem = {
      id: `nukki_${Date.now()}`,
      url: uploaded.url,
      role: 'main_nukki',
      label: String(req.body?.label || '배경제거 대표컷'),
      isMain: true,
      mimeType: uploaded.mimeType,
    };

    const others = product.images
      .filter((i) => i.role !== 'main_nukki')
      .map((i) => ({ ...i, isMain: false }));
    const nextImages = [newNukkiItem, ...others];

    const updated = await dbStore.updateProduct(userId, productId, {
      images: nextImages,
      thumbnailUrl: uploaded.url,
    });

    res.json({ success: true, product: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '배경제거 이미지 저장 실패' });
  }
});

/**
 * 2단계 추천가격 검색 (케어라벨 품번 + Google Cloud Vision 웹 탐지 + Google 검색 그라운딩)
 * - 검색 결과를 상품의 `priceResearch` 컬럼에 영구 캐시하고, 새로 탐지되거나 수동 입력된 품번(`styleCode`)도 함께 저장합니다.
 */
productRouter.post('/:id/price-research', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      res.status(400).json({ success: false, error: '유효한 상품 ID가 아닙니다.' });
      return;
    }

    const product = await dbStore.findProductById(productId);
    if (!product) {
      res.status(404).json({ success: false, error: '상품을 찾을 수 없습니다.' });
      return;
    }

    // 본인 소유 상품 또는 최고관리자만 추천가격 검색을 실행할 수 있도록 접근을 제어합니다.
    if (product.userId !== req.authUser!.userId && req.authUser!.role !== 'admin') {
      res.status(403).json({ success: false, error: '해당 상품의 추천가격을 조회할 권한이 없습니다.' });
      return;
    }

    const overrideStyleCode = String(req.body?.styleCode || '').trim().slice(0, 100);
    const forceVision = Boolean(req.body?.forceVision);

    const research = await researchProductPriceOnServer({
      product,
      overrideStyleCode: overrideStyleCode || undefined,
      forceVision,
    });

    const resolvedStyleCode = String(
      research.detectedStyleCode || overrideStyleCode || ''
    )
      .trim()
      .slice(0, 100);

    const updatePatch: Partial<Omit<ProductItem, 'id' | 'userId' | 'username' | 'createdAt'>> = {
      priceResearch: research.result,
    };
    if (resolvedStyleCode) {
      updatePatch.styleCode = resolvedStyleCode;
    }

    const updated = await dbStore.updateProduct(product.userId, product.id, updatePatch);

    res.json({
      success: true,
      priceResearch: research.result,
      styleCode: updated?.styleCode || research.detectedStyleCode || product.styleCode || '',
      product: updated,
    });
  } catch (err: any) {
    console.error('[PriceResearch] 추천가격 검색 실패:', err?.message || '알 수 없는 오류');
    const statusCode =
      typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : /유효|필요|필수|부족|없습니다/.test(String(err?.message || ''))
          ? 400
          : 500;
    res.status(statusCode).json({
      success: false,
      error: err?.message || '추천가격 검색 중 오류가 발생했습니다.',
    });
  }
});

// 상품 정보 / 판매가 / 판매상태(판매중·예약중·판매완료) 수정 + 구제로 실시간 동기화 + 주문/배송 자동 생성
productRouter.put('/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const productId = Number(req.params.id);
    const prev = await dbStore.getProductById(userId, productId);
    if (!prev) {
      res.status(404).json({ success: false, error: '상품을 찾을 수 없습니다.' });
      return;
    }

    const patch: Record<string, any> = {};
    const stringFields = [
      'status',
      'gender',
      'targetGroup',
      'color',
      'material',
      'brand',
      'authenticity',
      'category',
      'productName',
      'size',
      'realSize',
      'condition',
      'defect',
      'shortDescription',
      'marketDescription',
      'snsCaption',
      'hashtags',
      'style',
      'season',
      'nameEN',
      'nameTH',
      'descEN',
      'descTH',
    ];
    for (const key of stringFields) {
      if (req.body?.[key] !== undefined) {
        patch[key] = String(req.body[key]);
      }
    }
    // 관리품번(productCode)·케어라벨 품번(styleCode)·4대 오픈마켓 PID는 빈 문자열('')로 지우는 수정도 명시적으로 허용합니다.
    if (req.body?.productCode !== undefined) {
      patch.productCode = String(req.body.productCode ?? '').trim().slice(0, 60);
    }
    if (req.body?.styleCode !== undefined) {
      patch.styleCode = String(req.body.styleCode ?? '').trim().slice(0, 100);
    }
    for (const pidKey of [
      'naverProductNo',
      'bunjangPid',
      'joongnaPid',
      'fruitsPid',
      'charanPid',
    ] as const) {
      if (req.body?.[pidKey] !== undefined) {
        patch[pidKey] = String(req.body[pidKey] ?? '').trim().slice(0, 100);
      }
    }
    if (req.body?.includeCodeInTitle !== undefined) {
      const rawToggle = req.body.includeCodeInTitle;
      patch.includeCodeInTitle =
        typeof rawToggle === 'string'
          ? rawToggle.trim().toLowerCase() !== 'false'
          : Boolean(rawToggle);
    }
    if (req.body?.salePrice !== undefined) {
      patch.salePrice = parseSafeKrwInteger(req.body.salePrice);
    }
    if (req.body?.originalPrice !== undefined) {
      patch.originalPrice = parseSafeKrwInteger(req.body.originalPrice);
    }
    if (Array.isArray(req.body?.images)) {
      patch.images = req.body.images.map((im: ProductImageItem, idx: number) => ({
        ...im,
        isMain: idx === 0,
      }));
    }

    const updated = await dbStore.updateProduct(userId, productId, patch);
    if (!updated) {
      res.status(404).json({ success: false, error: '상품 업데이트에 실패했습니다.' });
      return;
    }

    // 판매완료(sold) 전환 시 배송관리 대기 건 자동 생성, 판매중 복귀 시 대기 건 정리
    if (updated.status === 'sold') {
      const salePlatform = String(req.body?.salePlatform || '번개장터').trim();
      await dbStore.ensureShippingOrderForSoldProduct(userId, updated, salePlatform);
    } else if (prev.status === 'sold') {
      await dbStore.removeShippingOrderByProduct(userId, updated.id);
    }

    // 구제로 · 스마트스토어 등록 상품의 가격 또는 품절 상태가 바뀐 경우 실시간 동기화 호출
    if (prev.salePrice !== updated.salePrice || prev.status !== updated.status) {
      const user = await dbStore.findUserById(userId);
      if (user) {
        void syncProductChangeToGujero({
          user: { ...user },
          product: updated,
        });
      }
      if (isActiveMarketplacePid(updated.naverProductNo)) {
        const connections = await dbStore.getPlatformConnections(userId);
        const naverConn = connections.find((c) => c.platform === 'naver_smartstore');
        if (
          naverConn?.isEnabled &&
          naverConn.credentials?.clientId &&
          naverConn.credentials?.clientSecretEnc
        ) {
          void syncProductChangeToSmartStore({
            connection: naverConn,
            product: updated,
          });
        }
      }
    }

    res.json({ success: true, product: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '상품 수정 실패' });
  }
});

const VALID_WORKSPACE_CHANNELS = new Set<WorkspaceChannelKey>([
  'gujero',
  'smartstore',
  'bunjang',
  'joongna',
  'fruits',
  'charan',
]);

const WORKSPACE_CHANNEL_LABELS: Record<WorkspaceChannelKey, string> = {
  gujero: '구제로',
  smartstore: '스마트스토어',
  bunjang: '번개장터',
  joongna: '중고나라',
  fruits: '후르츠패밀리',
  charan: '차란',
};

const PID_FIELD_BY_AUTO_MARKET: Record<
  AutoUploadMarket,
  'bunjangPid' | 'joongnaPid' | 'fruitsPid' | 'charanPid'
> = {
  bunjang: 'bunjangPid',
  joongna: 'joongnaPid',
  fruits: 'fruitsPid',
  charan: 'charanPid',
};

/**
 * 판매완료 전환 + 타 마켓 교차 정리(구제로 즉시 삭제 · 4대 마켓 PC 헬퍼 삭제 큐 등록) 통합 엔드포인트
 * - 판매가 성사된 채널(`soldChannelKey`)은 거래 분쟁·배송 조회를 위해 삭제 대상에서 서버 측에서 한 번 더 강제 제외합니다.
 */
productRouter.post(
  '/:id/mark-sold-and-cleanup',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.userId;
      const productId = Number(req.params.id);
      if (!Number.isInteger(productId) || productId <= 0) {
        res.status(400).json({ success: false, error: '유효한 상품 ID가 아닙니다.' });
        return;
      }

      const prev = await dbStore.getProductById(userId, productId);
      if (!prev) {
        res.status(404).json({ success: false, error: '상품을 찾을 수 없습니다.' });
        return;
      }

      const cleanupOnly = Boolean(req.body?.cleanupOnly);
      const fruitsMode: FruitsUploadMode =
        req.body?.fruitsMode === 'ldplayer' ? 'ldplayer' : 'web';

      const rawSoldChannel = String(req.body?.soldChannelKey || '').trim();
      const soldChannelKey: WorkspaceChannelKey | 'other' | undefined =
        rawSoldChannel === 'other'
          ? 'other'
          : VALID_WORKSPACE_CHANNELS.has(rawSoldChannel as WorkspaceChannelKey)
            ? (rawSoldChannel as WorkspaceChannelKey)
            : undefined;

      const rawSalePlatform = String(req.body?.salePlatform || '').trim();
      const salePlatform =
        rawSalePlatform ||
        (soldChannelKey && soldChannelKey !== 'other'
          ? WORKSPACE_CHANNEL_LABELS[soldChannelKey]
          : '오픈마켓');

      // 1. 판매완료 전환 및 주문·배송 대기 레코드 자동 생성 (cleanupOnly이면서 이미 sold인 경우 중복 변경 생략)
      let currentProduct: ProductItem = prev;
      if (!cleanupOnly || prev.status !== 'sold') {
        const updated = await dbStore.updateProduct(userId, productId, { status: 'sold' });
        if (!updated) {
          res.status(404).json({ success: false, error: '상품 판매완료 처리에 실패했습니다.' });
          return;
        }
        currentProduct = updated;
        await dbStore.ensureShippingOrderForSoldProduct(userId, currentProduct, salePlatform);
      }

      // 2. 삭제 대상 채널 정제 (중복 제거 + 판매된 채널 실수 삭제 원천 차단)
      const rawDeleteChannels = Array.isArray(req.body?.deleteChannels)
        ? req.body.deleteChannels
        : [];
      const seenChannels = new Set<WorkspaceChannelKey>();
      const deleteChannels: WorkspaceChannelKey[] = [];
      for (const rawCh of rawDeleteChannels) {
        const ch = String(rawCh || '').trim() as WorkspaceChannelKey;
        if (!VALID_WORKSPACE_CHANNELS.has(ch) || seenChannels.has(ch)) continue;
        if (!cleanupOnly && soldChannelKey && soldChannelKey !== 'other' && ch === soldChannelKey) {
          continue;
        }
        seenChannels.add(ch);
        deleteChannels.push(ch);
      }

      let gujeroDeleted = false;
      let smartstoreDeleted = false;
      const queuedDeleteMarkets: AutoUploadMarket[] = [];
      const skippedChannels: WorkspaceChannelKey[] = [];
      const failedChannels: WorkspaceChannelKey[] = [];
      const skippedDetails: string[] = [];

      const user = await dbStore.findUserById(userId);
      const deleteSet = new Set<WorkspaceChannelKey>(deleteChannels);

      // 3. 구제로 처리: 삭제 요청 시 즉시 삭제, 삭제 미선택 + 신규 판매완료 전환 시 기존 품절 동기화 호출
      if (deleteSet.has('gujero')) {
        if (currentProduct.gujeroStatus === '등록완료' && user) {
          const delRes = await deleteProductsFromGujero({
            user: stripUserSecret(user),
            products: [currentProduct],
          });
          if (delRes.success && delRes.deletedIds.includes(currentProduct.id)) {
            await dbStore.updateProduct(userId, productId, { gujeroStatus: '삭제됨' });
            gujeroDeleted = true;
          } else {
            failedChannels.push('gujero');
            skippedDetails.push(
              `구제로: ${delRes.error || delRes.message || '삭제 연동 실패'}`
            );
          }
        } else {
          skippedChannels.push('gujero');
          skippedDetails.push('구제로: 현재 미등록 상태');
        }
      } else if (
        !cleanupOnly &&
        prev.status !== 'sold' &&
        currentProduct.gujeroStatus === '등록완료' &&
        user
      ) {
        void syncProductChangeToGujero({
          user: stripUserSecret(user),
          product: currentProduct,
        });
      }

      // 3-2. 스마트스토어 처리: 삭제 요청 시 즉시 삭제, 판매처이거나 삭제 미선택 + 신규 판매완료 시 품절(재고 0) 동기화
      if (deleteSet.has('smartstore')) {
        if (isActiveMarketplacePid(currentProduct.naverProductNo)) {
          const connections = await dbStore.getPlatformConnections(userId);
          const naverConn = connections.find((c) => c.platform === 'naver_smartstore');
          if (naverConn?.credentials?.clientId && naverConn?.credentials?.clientSecretEnc) {
            const delRes = await deleteProductsFromSmartStore({
              connection: naverConn,
              products: [currentProduct],
            });
            if (delRes.success && delRes.deletedIds.includes(currentProduct.id)) {
              await dbStore.updateProduct(userId, productId, {
                naverProductNo: formatDeletedMarketplacePid(currentProduct.naverProductNo),
              });
              smartstoreDeleted = true;
            } else {
              failedChannels.push('smartstore');
              skippedDetails.push(
                `스마트스토어: ${delRes.error || delRes.message || '삭제 연동 실패'}`
              );
            }
          } else {
            failedChannels.push('smartstore');
            skippedDetails.push(
              '스마트스토어: API 인증 정보(Client ID/Secret)가 설정되지 않았습니다.'
            );
          }
        } else {
          skippedChannels.push('smartstore');
          skippedDetails.push('스마트스토어: 현재 미등록/삭제 상태');
        }
      } else if (
        !cleanupOnly &&
        prev.status !== 'sold' &&
        isActiveMarketplacePid(currentProduct.naverProductNo)
      ) {
        const connections = await dbStore.getPlatformConnections(userId);
        const naverConn = connections.find((c) => c.platform === 'naver_smartstore');
        if (
          naverConn?.isEnabled &&
          naverConn.credentials?.clientId &&
          naverConn.credentials?.clientSecretEnc
        ) {
          void syncProductChangeToSmartStore({
            connection: naverConn,
            product: currentProduct,
          });
        }
      }

      // 4. 4대 오픈마켓 처리: 활성 PID가 있는 마켓만 PC 헬퍼 삭제 큐에 등록
      for (const ch of deleteChannels) {
        if (ch === 'gujero' || ch === 'smartstore') continue;
        const market = ch as AutoUploadMarket;
        const pidField = PID_FIELD_BY_AUTO_MARKET[market];
        if (!isActiveMarketplacePid(currentProduct[pidField])) {
          skippedChannels.push(market);
          skippedDetails.push(`${WORKSPACE_CHANNEL_LABELS[market]}: 현재 미등록/삭제 상태`);
          continue;
        }
        const { job, skippedReasons } = await enqueueMarketHelperJob({
          userId,
          market,
          action: 'delete',
          productIds: [currentProduct.id],
          fruitsMode,
          logPrefix: '[판매완료 타 마켓 정리]',
        });
        if (job) {
          queuedDeleteMarkets.push(market);
        } else {
          skippedChannels.push(market);
          if (skippedReasons.length > 0) {
            skippedDetails.push(...skippedReasons);
          } else {
            skippedDetails.push(`${WORKSPACE_CHANNEL_LABELS[market]}: 삭제 큐 등록 제외`);
          }
        }
      }

      const freshProduct = (await dbStore.getProductById(userId, productId)) || currentProduct;

      const summaryParts: string[] = [];
      if (gujeroDeleted) {
        summaryParts.push('구제로 즉시 삭제');
      }
      if (smartstoreDeleted) {
        summaryParts.push('스마트스토어 즉시 삭제');
      }
      if (queuedDeleteMarkets.length > 0) {
        const labels = queuedDeleteMarkets.map((m) => WORKSPACE_CHANNEL_LABELS[m]).join('·');
        summaryParts.push(`${labels} 삭제 큐 등록`);
      }
      if (failedChannels.length > 0) {
        const labels = failedChannels.map((c) => WORKSPACE_CHANNEL_LABELS[c]).join('·');
        summaryParts.push(`${labels} 삭제 실패`);
      }

      const baseMsg = cleanupOnly ? '타 마켓 정리 처리 완료' : '판매완료 처리 완료';
      const message =
        summaryParts.length > 0
          ? `${baseMsg} (${summaryParts.join(' / ')})`
          : skippedDetails.length > 0
            ? `${baseMsg} (제외: ${skippedDetails[0]})`
            : `${baseMsg} (추가 삭제할 활성 등록 마켓 없음)`;

      res.json({
        success: true,
        product: freshProduct,
        gujeroDeleted,
        smartstoreDeleted,
        queuedDeleteMarkets,
        skippedChannels,
        failedChannels,
        skippedDetails,
        message,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '판매완료 및 타 마켓 정리 처리 중 오류가 발생했습니다.',
      });
    }
  }
);

// Google Cloud Run L4 GPU 최상급 배경 제거(누끼) 프록시 (크레딧 차감 0원 무료)
// - 워커 미연동 시 HTTP 503 + fallbackRecommended: true를 반환해 브라우저 누끼로 즉시 폴백합니다.
productRouter.post('/nukki-gpu', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    if (!isServerlessNukkiConfigured()) {
      res.status(503).json({
        success: false,
        fallbackRecommended: true,
        error: 'GPU 누끼 워커 미연동',
      });
      return;
    }

    const rawImage = String(req.body?.imageBase64 || req.body?.dataUrl || '').trim();
    if (!rawImage) {
      res.status(400).json({
        success: false,
        error: '배경을 제거할 이미지 데이터(imageBase64 또는 dataUrl)가 필요합니다.',
      });
      return;
    }

    const bgColorHex = String(req.body?.bgColorHex || '#FFFFFF').trim() || '#FFFFFF';
    // 수동 [무료 흰배경 누끼] 버튼 요청은 404 쿨다운을 무시하고 Cloud Run 재배포 직후 즉시 재시도합니다.
    const result = await runServerlessNukkiOnServer({
      imageBase64: rawImage,
      bgColorHex,
      forceRetry: true,
    });

    if (!result.success || !result.dataUrl) {
      res.status(502).json({
        success: false,
        fallbackRecommended: true,
        error: result.error || 'GPU 누끼 처리에 실패했습니다.',
        elapsedMs: result.elapsedMs,
      });
      return;
    }

    res.json({
      success: true,
      dataUrl: result.dataUrl,
      engine: result.engine,
      elapsedMs: result.elapsedMs,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      fallbackRecommended: true,
      error: err?.message || 'GPU 누끼 처리 중 서버 오류가 발생했습니다.',
    });
  }
});

// 대량 업로드 썸네일 Gemini AI 정밀 자동 그룹 분류 (크레딧 무과금)
productRouter.post('/ai-group-photos', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const thumbnails = Array.isArray(req.body?.thumbnails) ? req.body.thumbnails : [];
    const result = await aiGroupPhotosOnServer(thumbnails);
    if (!result.success) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'AI 그룹 분류 실패' });
  }
});

// 다중 상품 일괄 삭제
productRouter.post('/bulk-delete', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const ids: number[] = Array.isArray(req.body?.productIds)
      ? req.body.productIds.map((n: any) => Number(n)).filter((n: number) => n > 0)
      : [];
    const deletedCount = await dbStore.deleteProducts(req.authUser!.userId, ids);
    res.json({ success: true, deletedCount });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '일괄 삭제 실패' });
  }
});

/**
 * R2/외부 스토리지가 빈 값이나 `application/octet-stream` 등 비-이미지 MIME으로 응답해도
 * 저장된 메타 MIME(`im.mimeType`) → URL 확장자(`.png`/`.webp`/`.jpg`) 순으로 안전 폴백해
 * ZIP 엔트리 확장자와 `image-proxy` 응답 헤더가 깨지지 않도록 정규화합니다.
 */
function extractValidImageMime(raw?: string): string {
  const cleaned = String(raw || '').split(';')[0].trim().toLowerCase();
  if (!/^image\/[a-z0-9.+-]+$/.test(cleaned)) return '';
  if (cleaned === 'image/jpg') return 'image/jpeg';
  return cleaned;
}

function extractImageMimeFromUrl(imageUrl?: string): string {
  const cleanPath = String(imageUrl || '').trim().split(/[?#]/)[0].toLowerCase();
  if (cleanPath.endsWith('.png')) return 'image/png';
  if (cleanPath.endsWith('.webp')) return 'image/webp';
  if (cleanPath.endsWith('.jpg') || cleanPath.endsWith('.jpeg')) return 'image/jpeg';
  return '';
}

export function resolveImageMimeAndExt(
  fetchedMime?: string,
  storedMime?: string,
  imageUrl?: string
): { mimeType: string; ext: '.png' | '.webp' | '.jpg' } {
  const candidate =
    extractValidImageMime(fetchedMime) ||
    extractValidImageMime(storedMime) ||
    extractImageMimeFromUrl(imageUrl) ||
    'image/jpeg';

  if (candidate.includes('png')) {
    return { mimeType: 'image/png', ext: '.png' };
  }
  if (candidate.includes('webp')) {
    return { mimeType: 'image/webp', ext: '.webp' };
  }
  if (candidate.includes('jpeg')) {
    return { mimeType: 'image/jpeg', ext: '.jpg' };
  }
  return { mimeType: candidate, ext: '.jpg' };
}

/**
 * 당근마켓 등 수동 업로드 시 브라우저 다중 파일 다운로드 차단을 0%로 해결하기 위한
 * 서버 무손실(PKZIP 2.0 STORE) 단일 ZIP 다운로드 API
 * - `?reverse=1` 전달 시 마지막 이미지부터 역순 + `01_`, `02_` 순번 접두어로 묶어
 *   스마트폰 갤러리 역순 임포트에서도 대표컷(1번)이 맨 앞에 오도록 순서를 보장합니다.
 */
productRouter.get('/:id/images-zip', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      res.status(404).json({ success: false, error: '상품을 찾을 수 없습니다.' });
      return;
    }

    const product = await dbStore.getProductById(req.authUser!.userId, productId);
    if (!product || !Array.isArray(product.images) || product.images.length === 0) {
      res.status(404).json({ success: false, error: '다운로드할 상품 이미지를 찾을 수 없습니다.' });
      return;
    }

    const reverse = String(req.query.reverse || '') === '1';
    const indexed = product.images.map((im, origIdx) => ({ im, origIdx }));
    const ordered = reverse ? [...indexed].reverse() : indexed;

    // 일부 외부 이미지가 일시 실패해도 나머지 정상 이미지는 빠짐없이 내려받을 수 있도록 안전 스킵
    const loaded = await Promise.all(
      ordered.map(async ({ im, origIdx }) => {
        try {
          const { buffer, mimeType } = await readImageBufferFromUrl(im.url);
          if (!buffer || buffer.length === 0) return null;
          const resolved = resolveImageMimeAndExt(mimeType, im.mimeType, im.url);
          return {
            origIdx,
            buffer,
            mimeType: resolved.mimeType,
            ext: resolved.ext,
          };
        } catch (err: any) {
          console.warn(
            `[ImagesZip] 이미지 로드 스킵 (productId=${productId}, idx=${origIdx}):`,
            err?.message || '알 수 없는 오류'
          );
          return null;
        }
      })
    );

    const validItems = loaded.filter(
      (item): item is { origIdx: number; buffer: Buffer; mimeType: string; ext: '.png' | '.webp' | '.jpg' } =>
        item !== null
    );
    if (validItems.length === 0) {
      res.status(502).json({
        success: false,
        error: '상품 이미지를 불러오지 못해 ZIP 파일을 생성할 수 없습니다.',
      });
      return;
    }

    const fallbackCode = String(product.seqNum || product.id);
    const rawCode = (product.productCode || '').trim() || fallbackCode;
    const safeCode =
      rawCode
        .replace(/[\x00-\x1f\x7f]/g, '')
        .replace(/[/\\:*?"<>|]/g, '_')
        .replace(/\.{2,}/g, '_')
        .replace(/\s+/g, '_')
        .replace(/^_+|_+$/g, '') || fallbackCode;
    const asciiSafeCode =
      rawCode.replace(/[^a-zA-Z0-9_-]/g, '').replace(/^[-_]+|[-_]+$/g, '') || fallbackCode;

    const zipEntries = validItems.map((item, seq) => {
      const origNum = String(item.origIdx + 1).padStart(2, '0');
      const mainSuffix = item.origIdx === 0 ? '_main' : '';
      const baseName = `gujefit_${safeCode}_${origNum}${mainSuffix}${item.ext}`;
      const name = reverse ? `${String(seq + 1).padStart(2, '0')}_${baseName}` : baseName;
      return { name, data: item.buffer };
    });

    const zipBuf = buildUncompressedZip(zipEntries);
    const utf8FileName = `gujefit_${safeCode}_${zipEntries.length}photos.zip`;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(zipBuf.length));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="gujefit_${asciiSafeCode}_${zipEntries.length}photos.zip"; filename*=UTF-8''${encodeURIComponent(utf8FileName)}`
    );
    // 일부 외부 이미지가 스킵되었을 때 브라우저 fetch에서 부분 누락을 즉시 감지할 수 있도록 장수 헤더 노출
    res.setHeader('X-Gujefit-Zip-Count', String(zipEntries.length));
    res.setHeader('X-Gujefit-Zip-Total', String(product.images.length));
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Disposition, X-Gujefit-Zip-Count, X-Gujefit-Zip-Total'
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(zipBuf);
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'ZIP 파일 생성 중 오류가 발생했습니다.',
    });
  }
});

/**
 * 스마트폰 브라우저에서 R2 등 외부 도메인 이미지도 CORS 제약 없이 `File` 객체로 사전 로드하여
 * 터치 0ms 내에 iOS/Android `navigator.share({ files })`를 호출할 수 있도록 지원하는 동일 출처 프록시
 */
productRouter.get('/:id/image-proxy/:imgIdx', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const product = await dbStore.getProductById(req.authUser!.userId, Number(req.params.id));
    const idx = Number(req.params.imgIdx);
    if (!product || isNaN(idx) || !product.images[idx]) {
      res.status(404).end();
      return;
    }
    const targetImage = product.images[idx];
    const { buffer, mimeType } = await readImageBufferFromUrl(targetImage.url);
    const resolved = resolveImageMimeAndExt(mimeType, targetImage.mimeType, targetImage.url);
    res.setHeader('Content-Type', resolved.mimeType);
    if (String(req.query.download || '') === '1') {
      // 모바일/PC 브라우저에서 즉시 파일로 저장할 수 있도록 안전한 파일명으로 Content-Disposition 지정
      const safeCode =
        (product.productCode || '').trim().replace(/[^a-zA-Z0-9_-]/g, '') ||
        String(product.seqNum || product.id);
      const fname = `gujefit_${safeCode}_${String(idx + 1).padStart(2, '0')}${resolved.ext}`;
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    }
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(buffer);
  } catch {
    res.status(502).end();
  }
});
