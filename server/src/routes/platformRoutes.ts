import { Router } from 'express';
import multer from 'multer';
import { dbStore, stripUserSecret } from '../db/store.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import {
  fillUploadedExcelTemplateBuffer,
  generatePlatformExcelBuffer,
  type ExcelExportTarget,
} from '../services/platforms/excelExportService.js';
import {
  deleteProductsFromGujero,
  isGujeroLiveConfigured,
  uploadProductsToGujero,
} from '../services/platforms/gujeroService.js';
import {
  DEFAULT_SMARTSTORE_DELIVERY_COMPANY,
  deleteProductsFromSmartStore,
  encryptSmartStoreSecret,
  getServerOutboundIps,
  maskSmartStoreSecret,
  normalizeSmartStoreDeliveryCompany,
  sanitizePlatformConnectionForClient,
  testSmartStoreConnection,
  updateSmartStorePrices,
  uploadProductsToSmartStore,
} from '../services/platforms/naverSmartStoreService.js';
import {
  cafe24Adapter,
  naverSmartStoreAdapter,
} from '../services/platforms/platformAdapters.js';
import {
  formatDeletedMarketplacePid,
  isActiveMarketplacePid,
} from '../../../shared/autoUploadPayload.js';
import type {
  ExternalPlatformKey,
  PlatformConnectionConfig,
  ProductItem,
  UserProfile,
} from '../../../shared/types.js';

/**
 * 구제로(GUJERO) 등록 상품 순환(삭제 → 재업로드) 공용 실행기
 * - 수동 라우트(`/gujero/rotate`)와 KST 미판매 장기상품 자동 순환 스케줄러가 동일한 검증·상태 갱신·메타 기록 로직을 공유합니다.
 */
export async function rotateProductsOnGujero(
  user: UserProfile,
  products: ProductItem[]
): Promise<{
  success: boolean;
  liveMode: boolean;
  rotatedIds: number[];
  failed: Array<{ productCode: string; reason: string }>;
  message: string;
  error?: string;
}> {
  // 구제로에 현재 등록완료 상태이면서 아직 미판매이고 재업로드 가능한 상품만 안전하게 선별합니다.
  const eligible = products.filter(
    (p) =>
      p.gujeroStatus === '등록완료' &&
      p.status !== 'sold' &&
      p.analysisStatus !== 'analyzing' &&
      p.salePrice > 0 &&
      Array.isArray(p.images) &&
      p.images.length > 0
  );

  if (eligible.length === 0) {
    const errorMessage =
      '구제로에 등록완료된 미판매 상품 중 순환(삭제→재업로드) 가능한 항목이 없습니다.';
    return {
      success: false,
      liveMode: isGujeroLiveConfigured(),
      rotatedIds: [],
      failed: [],
      message: errorMessage,
      error: errorMessage,
    };
  }

  // 1단계: 기존 구제로 시트 행을 삭제 처리해 스토어프론트에서 우선 내립니다.
  const deleteRes = await deleteProductsFromGujero({
    user,
    products: eligible,
  });

  if (!deleteRes.success || deleteRes.deletedIds.length === 0) {
    const errorMessage =
      deleteRes.error || deleteRes.message || '구제로 순환 1단계 삭제에 실패했습니다.';
    return {
      success: false,
      liveMode: deleteRes.liveMode,
      rotatedIds: [],
      failed: [],
      message: errorMessage,
      error: errorMessage,
    };
  }

  // 2단계 재업로드 중 부분 실패가 발생하더라도 실제 삭제된 상태와 DB 정합성이 어긋나지 않도록 먼저 반영합니다.
  for (const pid of deleteRes.deletedIds) {
    await dbStore.updateProduct(user.id, pid, { gujeroStatus: '삭제됨' });
  }

  const deletedIdSet = new Set(deleteRes.deletedIds);
  const toReupload = eligible.filter((p) => deletedIdSet.has(p.id));

  // 2단계: 삭제가 완료된 상품만 최신 등록일·이미지 캐시버스팅으로 재업로드합니다.
  const uploadRes = await uploadProductsToGujero({
    user,
    products: toReupload,
  });

  if (!uploadRes.success || uploadRes.uploadedIds.length === 0) {
    const errorMessage =
      uploadRes.error || uploadRes.message || '구제로 순환 2단계 재업로드에 실패했습니다.';
    return {
      success: false,
      liveMode: uploadRes.liveMode,
      rotatedIds: [],
      failed: uploadRes.failed,
      message: errorMessage,
      error: errorMessage,
    };
  }

  for (const pid of uploadRes.uploadedIds) {
    await dbStore.updateProduct(user.id, pid, { gujeroStatus: '등록완료' });
    await dbStore.recordProductMarketEvent(user.id, pid, 'gujero', 'rotated');
  }

  const failSuffix = uploadRes.failed.length > 0 ? ` (${uploadRes.failed.length}건 제외)` : '';
  return {
    success: true,
    liveMode: uploadRes.liveMode,
    rotatedIds: uploadRes.uploadedIds,
    failed: uploadRes.failed,
    message: `구제로 ${uploadRes.uploadedIds.length}개 상품 순환(삭제→재업로드)이 완료되었습니다.${failSuffix}`,
  };
}

export const platformRouter = Router();
const uploadTemplate = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

function parseOptionalNonNegativeInt(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.round(num);
}

function parseOptionalPositiveInt(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return Math.floor(num);
}

/**
 * 요청 본문의 상품 ID 배열에서 유효한 양의 정수 ID만 중복 없이 추출합니다.
 * - 엑셀 내보내기 등에서 잘못된 입력이 전체 상품 폴백으로 이어지지 않도록 엄격히 필터링합니다.
 */
function extractValidProductIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const ids: number[] = [];
  for (const item of raw) {
    if (typeof item === 'boolean' || item === null || item === '') continue;
    const num = Number(item);
    if (Number.isInteger(num) && num > 0 && !seen.has(num)) {
      seen.add(num);
      ids.push(num);
    }
  }
  return ids;
}

// 서버 고정 아웃바운드 IP 조회 (네이버 커머스API 허용 IP 등록 안내)
platformRouter.get('/outbound-ip', requireAuth, async (_req: AuthenticatedRequest, res) => {
  try {
    const info = await getServerOutboundIps();
    res.json({ success: true, ...info });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '서버 아웃바운드 IP 조회 실패' });
  }
});

// 플랫폼 연동 설정 목록 및 준비 상태 조회 (시크릿 암호문/평문은 절대 클라이언트 응답에 포함하지 않음)
platformRouter.get('/connections', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const rawConnections = await dbStore.getPlatformConnections(userId);
    const connections = rawConnections.map(sanitizePlatformConnectionForClient);
    const naverCfg = connections.find((c) => c.platform === 'naver_smartstore')!;
    const cafe24Cfg = connections.find((c) => c.platform === 'cafe24')!;

    res.json({
      success: true,
      gujeroLiveServerReady: isGujeroLiveConfigured(),
      connections,
      adapterStatus: {
        naver_smartstore: naverSmartStoreAdapter.checkConnectionReady(naverCfg),
        cafe24: cafe24Adapter.checkConnectionReady(cafe24Cfg),
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '채널 연동 상태 조회 실패' });
  }
});

// 플랫폼 연동 설정 저장 (스마트스토어 시크릿 AES-256-GCM 암호화 보존 / 카페24 몰 아이디 등)
platformRouter.put(
  '/connections/:platform',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.userId;
      const platform = req.params.platform as ExternalPlatformKey;

      if (platform === 'naver_smartstore') {
        const existingConns = await dbStore.getPlatformConnections(userId);
        const existing = existingConns.find((c) => c.platform === 'naver_smartstore');
        const prevCreds = existing?.credentials || {};
        const incoming =
          req.body?.credentials && typeof req.body.credentials === 'object'
            ? (req.body.credentials as Record<string, unknown>)
            : {};

        const hasKey = (k: string) => Object.prototype.hasOwnProperty.call(incoming, k);

        // 새 clientSecret이 입력된 경우에만 AES-256-GCM 재암호화하고, 비워 두면 기존 암호문을 안전 보존합니다.
        const rawIncomingSecret =
          typeof incoming.clientSecret === 'string' ? incoming.clientSecret.trim() : '';
        const clearSecret = Boolean(req.body?.clearClientSecret);

        let nextSecretEnc = prevCreds.clientSecretEnc;
        let nextSecretMasked = prevCreds.clientSecretMasked;
        if (clearSecret) {
          nextSecretEnc = undefined;
          nextSecretMasked = undefined;
        } else if (rawIncomingSecret) {
          nextSecretEnc = encryptSmartStoreSecret(rawIncomingSecret);
          nextSecretMasked = maskSmartStoreSecret(rawIncomingSecret);
        }

        const nextClientId = hasKey('clientId')
          ? String(incoming.clientId ?? '').trim()
          : String(prevCreds.clientId || '').trim();

        const nextCredentials: PlatformConnectionConfig['credentials'] = {
          ...prevCreds,
          clientId: nextClientId || undefined,
          clientSecretEnc: nextSecretEnc,
          clientSecretMasked: nextSecretMasked,
          hasClientSecret: Boolean(nextSecretEnc),
          shippingFee: hasKey('shippingFee')
            ? parseOptionalNonNegativeInt(incoming.shippingFee)
            : prevCreds.shippingFee,
          deliveryCompany: hasKey('deliveryCompany')
            ? normalizeSmartStoreDeliveryCompany(incoming.deliveryCompany)
            : prevCreds.deliveryCompany
              ? normalizeSmartStoreDeliveryCompany(prevCreds.deliveryCompany)
              : DEFAULT_SMARTSTORE_DELIVERY_COMPANY,
          returnDeliveryFee: hasKey('returnDeliveryFee')
            ? parseOptionalNonNegativeInt(incoming.returnDeliveryFee)
            : prevCreds.returnDeliveryFee,
          exchangeDeliveryFee: hasKey('exchangeDeliveryFee')
            ? parseOptionalNonNegativeInt(incoming.exchangeDeliveryFee)
            : prevCreds.exchangeDeliveryFee,
          releaseAddressNo: hasKey('releaseAddressNo')
            ? parseOptionalPositiveInt(incoming.releaseAddressNo)
            : prevCreds.releaseAddressNo,
          returnAddressNo: hasKey('returnAddressNo')
            ? parseOptionalPositiveInt(incoming.returnAddressNo)
            : prevCreds.returnAddressNo,
          deliveryFeeBundleGroupId: hasKey('deliveryFeeBundleGroupId')
            ? parseOptionalPositiveInt(incoming.deliveryFeeBundleGroupId)
            : prevCreds.deliveryFeeBundleGroupId,
          afterServiceTel: hasKey('afterServiceTel')
            ? String(incoming.afterServiceTel ?? '').trim() || undefined
            : prevCreds.afterServiceTel,
          afterServiceGuide: hasKey('afterServiceGuide')
            ? String(incoming.afterServiceGuide ?? '').trim() || undefined
            : prevCreds.afterServiceGuide,
          naverShoppingRegistration: hasKey('naverShoppingRegistration')
            ? Boolean(incoming.naverShoppingRegistration)
            : prevCreds.naverShoppingRegistration ?? true,
          storeChannelUrl: hasKey('storeChannelUrl')
            ? String(incoming.storeChannelUrl ?? '').trim() || undefined
            : prevCreds.storeChannelUrl,
          returnAddress: hasKey('returnAddress')
            ? String(incoming.returnAddress ?? '').trim() || undefined
            : prevCreds.returnAddress,
          autoSyncOrders: hasKey('autoSyncOrders')
            ? Boolean(incoming.autoSyncOrders)
            : prevCreds.autoSyncOrders ?? true,
          autoCleanupOtherMarketsOnSold: hasKey('autoCleanupOtherMarketsOnSold')
            ? Boolean(incoming.autoCleanupOtherMarketsOnSold)
            : prevCreds.autoCleanupOtherMarketsOnSold ?? true,
          // 서버 폴러/동기화가 관리하는 마지막 주문 수집 기준 시각은 일반 설정 저장 시 항상 안전 보존합니다.
          lastOrderSyncedAt: prevCreds.lastOrderSyncedAt,
        };
        // 평문 clientSecret은 DB에 절대 저장하지 않습니다.
        delete (nextCredentials as Record<string, unknown>).clientSecret;

        const isFullyConfigured = Boolean(nextClientId && nextSecretEnc);
        const saved = await dbStore.savePlatformConnection(userId, {
          platform,
          isEnabled:
            req.body?.isEnabled !== undefined ? Boolean(req.body.isEnabled) : isFullyConfigured,
          status: isFullyConfigured ? 'connected' : 'not_configured',
          credentials: nextCredentials,
        });
        res.json({ success: true, connection: sanitizePlatformConnectionForClient(saved) });
        return;
      }

      const saved = await dbStore.savePlatformConnection(userId, {
        platform,
        isEnabled: Boolean(req.body?.isEnabled),
        status: req.body?.credentials?.clientId || req.body?.credentials?.mallId
          ? 'ready_for_api'
          : 'not_configured',
        credentials: req.body?.credentials || {},
      });
      res.json({ success: true, connection: sanitizePlatformConnectionForClient(saved) });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || '연동 설정 저장 실패' });
    }
  }
);

// 네이버 스마트스토어 커머스API 연결 테스트 + 주소록·묶음배송그룹 자동 조회
platformRouter.post('/smartstore/test', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const connections = await dbStore.getPlatformConnections(userId);
    const naverCfg = connections.find((c) => c.platform === 'naver_smartstore');

    const rawClientId = String(
      req.body?.clientId ?? req.body?.credentials?.clientId ?? ''
    ).trim();
    const rawClientSecret = String(
      req.body?.clientSecret ?? req.body?.credentials?.clientSecret ?? ''
    ).trim();

    const result = await testSmartStoreConnection({
      connection: naverCfg,
      clientId: rawClientId || undefined,
      clientSecret: rawClientSecret || undefined,
    });

    if (!result.success) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  } catch (err: any) {
    res.status(500).json({
      success: false,
      addressBooks: [],
      bundleGroups: [],
      error: err?.message || '스마트스토어 연결 테스트 처리 실패',
    });
  }
});

// 네이버 스마트스토어 상품 일괄/단건 업로드
platformRouter.post('/smartstore/upload', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const connections = await dbStore.getPlatformConnections(userId);
    const naverCfg = connections.find((c) => c.platform === 'naver_smartstore');

    if (!naverCfg?.credentials?.clientId || !naverCfg?.credentials?.clientSecretEnc) {
      res.status(400).json({
        success: false,
        uploaded: [],
        uploadedIds: [],
        skippedCount: 0,
        failed: [],
        error:
          '네이버 스마트스토어 API 키(Client ID · Client Secret)가 설정되지 않았습니다. [채널 연동]에서 먼저 저장해 주세요.',
      });
      return;
    }

    const hasExplicitIds = Array.isArray(req.body?.productIds);
    const ids: number[] = hasExplicitIds
      ? req.body.productIds.map((n: any) => Number(n)).filter((n: number) => Number.isFinite(n))
      : [];
    const allProducts = await dbStore.listProducts(userId);
    const selected = hasExplicitIds ? allProducts.filter((p) => ids.includes(p.id)) : allProducts;

    if (selected.length === 0) {
      res.status(400).json({
        success: false,
        uploaded: [],
        uploadedIds: [],
        skippedCount: 0,
        failed: [],
        error: '스마트스토어에 업로드할 상품이 선택되지 않았습니다.',
      });
      return;
    }

    const result = await uploadProductsToSmartStore({
      connection: naverCfg,
      products: selected,
    });

    for (const item of result.uploaded) {
      await dbStore.updateProduct(userId, item.productId, {
        naverProductNo: item.originProductNo,
      });
      await dbStore.recordProductMarketEvent(userId, item.productId, 'smartstore', 'uploaded');
    }

    const uploadedIds = result.uploaded.map((u) => u.productId);
    if (!result.success || uploadedIds.length === 0) {
      res.status(400).json({
        ...result,
        success: false,
        uploadedIds,
        error: result.error || result.message || '스마트스토어 업로드에 실패했습니다.',
      });
      return;
    }

    res.json({ ...result, uploadedIds });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '스마트스토어 상품 업로드 처리 실패',
    });
  }
});

// 네이버 스마트스토어 등록 상품 선택/일괄 삭제
platformRouter.post('/smartstore/delete', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const connections = await dbStore.getPlatformConnections(userId);
    const naverCfg = connections.find((c) => c.platform === 'naver_smartstore');

    if (!naverCfg?.credentials?.clientId || !naverCfg?.credentials?.clientSecretEnc) {
      res.status(400).json({
        success: false,
        deletedIds: [],
        failed: [],
        error:
          '네이버 스마트스토어 API 키(Client ID · Client Secret)가 설정되지 않았습니다. [채널 연동]에서 먼저 저장해 주세요.',
      });
      return;
    }

    const hasExplicitIds = Array.isArray(req.body?.productIds);
    const ids: number[] = hasExplicitIds
      ? req.body.productIds.map((n: any) => Number(n)).filter((n: number) => Number.isFinite(n))
      : [];
    const allProducts = await dbStore.listProducts(userId);
    const selected = hasExplicitIds
      ? allProducts.filter((p) => ids.includes(p.id))
      : allProducts.filter((p) => isActiveMarketplacePid(p.naverProductNo));

    if (selected.length === 0) {
      res.status(400).json({
        success: false,
        deletedIds: [],
        failed: [],
        error: '스마트스토어에서 삭제할 등록 상품이 선택되지 않았습니다.',
      });
      return;
    }

    const result = await deleteProductsFromSmartStore({
      connection: naverCfg,
      products: selected,
    });

    const selectedById = new Map<number, ProductItem>(selected.map((p) => [p.id, p]));
    for (const pid of result.deletedIds) {
      const target = selectedById.get(pid);
      await dbStore.updateProduct(userId, pid, {
        naverProductNo: formatDeletedMarketplacePid(target?.naverProductNo),
      });
    }

    if (!result.success) {
      res.status(400).json({
        ...result,
        success: false,
        error: result.error || result.message || '스마트스토어 상품 삭제에 실패했습니다.',
      });
      return;
    }

    res.json(result);
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '스마트스토어 상품 삭제 처리 실패',
    });
  }
});

// 네이버 스마트스토어 등록 상품 가격 일괄/단건 동기화
platformRouter.post(
  '/smartstore/update-price',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.userId;
      const connections = await dbStore.getPlatformConnections(userId);
      const naverCfg = connections.find((c) => c.platform === 'naver_smartstore');

      if (!naverCfg?.credentials?.clientId || !naverCfg?.credentials?.clientSecretEnc) {
        res.status(400).json({
          success: false,
          updatedIds: [],
          failed: [],
          error:
            '네이버 스마트스토어 API 키(Client ID · Client Secret)가 설정되지 않았습니다. [채널 연동]에서 먼저 저장해 주세요.',
        });
        return;
      }

      const hasExplicitIds = Array.isArray(req.body?.productIds);
      const ids: number[] = hasExplicitIds
        ? req.body.productIds.map((n: any) => Number(n)).filter((n: number) => Number.isFinite(n))
        : [];
      const allProducts = await dbStore.listProducts(userId);
      const selected = hasExplicitIds
        ? allProducts.filter((p) => ids.includes(p.id))
        : allProducts.filter((p) => isActiveMarketplacePid(p.naverProductNo));

      if (selected.length === 0) {
        res.status(400).json({
          success: false,
          updatedIds: [],
          failed: [],
          error: '스마트스토어에서 가격을 동기화할 등록 상품이 선택되지 않았습니다.',
        });
        return;
      }

      const result = await updateSmartStorePrices({
        connection: naverCfg,
        products: selected,
      });

      if (!result.success) {
        res.status(400).json({
          ...result,
          success: false,
          error: result.error || result.message || '스마트스토어 가격 동기화에 실패했습니다.',
        });
        return;
      }

      res.json(result);
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '스마트스토어 가격 동기화 처리 실패',
      });
    }
  }
);

// 구제로(GUJERO) 선택 상품 자동 업로드
platformRouter.post('/gujero/upload', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const user = await dbStore.findUserById(userId);
    if (!user) {
      res.status(404).json({ success: false, error: '사용자를 찾을 수 없습니다.' });
      return;
    }

    const ids: number[] = Array.isArray(req.body?.productIds)
      ? req.body.productIds.map((n: any) => Number(n))
      : [];
    const allProducts = await dbStore.listProducts(userId);
    const selected = ids.length > 0 ? allProducts.filter((p) => ids.includes(p.id)) : allProducts;

    // 최신 DB 상태 기준으로 판매완료·기등록 상품을 사전 제외해 중복 업로드 및 품절 상품 재등록을 차단합니다.
    const soldSkipped: ProductItem[] = [];
    const alreadyRegisteredSkipped: ProductItem[] = [];
    const eligible: ProductItem[] = [];

    for (const p of selected) {
      if (p.status === 'sold') {
        soldSkipped.push(p);
      } else if (p.gujeroStatus === '등록완료') {
        alreadyRegisteredSkipped.push(p);
      } else {
        eligible.push(p);
      }
    }

    const skippedTotal = soldSkipped.length + alreadyRegisteredSkipped.length;
    if (eligible.length === 0) {
      const reasonParts: string[] = [];
      if (alreadyRegisteredSkipped.length > 0) {
        reasonParts.push(`이미 구제로에 등록된 상품 ${alreadyRegisteredSkipped.length}건`);
      }
      if (soldSkipped.length > 0) {
        reasonParts.push(`판매완료 ${soldSkipped.length}건`);
      }
      const errorMessage =
        reasonParts.length > 0
          ? `${reasonParts.join(', ')}이 제외되어 업로드할 상품이 없습니다.`
          : '구제로 업로드 가능한 상품이 없습니다.';
      res.status(400).json({
        success: false,
        uploadedIds: [],
        skippedCount: selected.length,
        error: errorMessage,
      });
      return;
    }

    const result = await uploadProductsToGujero({
      user: stripUserSecret(user),
      products: eligible,
    });

    if (!result.success || result.uploadedIds.length === 0) {
      res.status(400).json({
        ...result,
        success: false,
        error: result.error || result.message || '구제로 업로드 가능한 상품이 없습니다.',
      });
      return;
    }

    for (const pid of result.uploadedIds) {
      await dbStore.updateProduct(userId, pid, { gujeroStatus: '등록완료' });
      // 장기 미판매 자동 순환 기준 시각 계산을 위해 구제로 업로드 시각을 함께 기록합니다.
      await dbStore.recordProductMarketEvent(userId, pid, 'gujero', 'uploaded');
    }

    const finalMessage =
      skippedTotal > 0
        ? `${result.message} (이미 등록·판매완료 ${skippedTotal}건 자동 패스)`
        : result.message;

    res.json({
      ...result,
      message: finalMessage,
      skippedCount: skippedTotal,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '구제로 업로드 처리 실패' });
  }
});

// 구제로(GUJERO) 등록 상품 순환(삭제 → 재업로드) 수동 실행
platformRouter.post('/gujero/rotate', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const user = await dbStore.findUserById(userId);
    if (!user) {
      res.status(404).json({ success: false, error: '사용자를 찾을 수 없습니다.' });
      return;
    }

    const hasExplicitIds = Array.isArray(req.body?.productIds);
    const ids: number[] = hasExplicitIds
      ? req.body.productIds
          .map((n: any) => Number(n))
          .filter((n: number) => Number.isInteger(n) && n > 0)
      : [];

    if (hasExplicitIds && ids.length === 0) {
      res.status(400).json({
        success: false,
        error: '순환할 상품을 최소 1개 이상 선택해 주세요.',
      });
      return;
    }

    const allProducts = await dbStore.listProducts(userId);
    const selected = hasExplicitIds
      ? allProducts.filter((p) => ids.includes(p.id))
      : allProducts.filter((p) => p.gujeroStatus === '등록완료' && p.status !== 'sold');

    const result = await rotateProductsOnGujero(stripUserSecret(user), selected);
    if (!result.success) {
      res.status(400).json({
        ...result,
        success: false,
        error: result.error || result.message || '구제로 순환 처리에 실패했습니다.',
      });
      return;
    }

    res.json({
      success: true,
      liveMode: result.liveMode,
      rotatedIds: result.rotatedIds,
      failed: result.failed,
      message: result.message,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '구제로 순환(삭제→재업로드) 처리 실패',
    });
  }
});

// 구제로(GUJERO) 등록 상품 선택 삭제 또는 등록완료 전체 일괄 삭제
platformRouter.post('/gujero/delete', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const user = await dbStore.findUserById(userId);
    if (!user) {
      res.status(404).json({ success: false, error: '사용자를 찾을 수 없습니다.' });
      return;
    }

    const hasExplicitIds = Array.isArray(req.body?.productIds);
    const ids: number[] = hasExplicitIds
      ? req.body.productIds.map((n: any) => Number(n)).filter((n: number) => Number.isFinite(n))
      : [];
    const allProducts = await dbStore.listProducts(userId);
    const selected = hasExplicitIds
      ? allProducts.filter((p) => ids.includes(p.id))
      : allProducts.filter((p) => p.gujeroStatus === '등록완료');

    if (selected.length === 0) {
      res.status(400).json({
        success: false,
        error: '구제로에서 삭제할 등록 상품이 선택되지 않았습니다.',
      });
      return;
    }

    const result = await deleteProductsFromGujero({
      user: stripUserSecret(user),
      products: selected,
    });

    if (!result.success) {
      res.status(400).json({
        ...result,
        success: false,
        error: result.error || result.message || '구제로 상품 삭제 처리에 실패했습니다.',
      });
      return;
    }

    for (const pid of result.deletedIds) {
      await dbStore.updateProduct(userId, pid, { gujeroStatus: '삭제됨' });
    }

    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '구제로 상품 삭제 처리 실패' });
  }
});

// 번개장터 프로상점 / 네이버 스마트스토어 / 카페24 표준 대량등록 엑셀(.xlsx) 다운로드
platformRouter.post('/excel-export', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const target = (req.body?.target || 'bunjang') as ExcelExportTarget;
    const shippingFee = Number(req.body?.shippingFee ?? 3500);
    const ids = extractValidProductIds(req.body?.productIds);

    // 선택된 상품 ID 없이 전체 재고가 의도치 않게 엑셀로 내려가는 사고를 원천 차단합니다.
    if (ids.length === 0) {
      res
        .status(400)
        .json({ success: false, error: '엑셀로 내보낼 상품을 1개 이상 선택해 주세요.' });
      return;
    }

    const idSet = new Set(ids);
    const allProducts = await dbStore.listProducts(userId);
    const selected = allProducts.filter(
      (p) => idSet.has(p.id) && p.analysisStatus !== 'analyzing'
    );

    if (selected.length === 0) {
      res.status(400).json({
        success: false,
        error: '선택한 상품 중 분석이 완료된 내보내기 대상이 없습니다.',
      });
      return;
    }

    const { buffer, fileName } = generatePlatformExcelBuffer({
      target,
      products: selected,
      shippingFee: Number.isFinite(shippingFee) && shippingFee >= 0 ? shippingFee : 3500,
    });

    if (target === 'bunjang') {
      const nowIso = new Date().toISOString();
      for (const p of selected) {
        await dbStore.updateProduct(userId, p.id, { bunjangExportedAt: nowIso });
      }
    }

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`
    );
    res.send(buffer);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '엑셀 생성 실패' });
  }
});

// 셀러가 업로드한 최신 공식 엑셀 양식(.xlsx)에 맞춰 컬럼 자동 채우기 다운로드
platformRouter.post(
  '/excel-export-custom',
  requireAuth,
  uploadTemplate.single('templateFile'),
  async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ success: false, error: '기준 엑셀 양식 파일(.xlsx)을 첨부해 주세요.' });
        return;
      }
      const userId = req.authUser!.userId;
      const target = (req.body?.target || 'bunjang') as ExcelExportTarget;

      // multipart/form-data로 전달된 productIds를 엄격하게 파싱해 형식 오류 시 즉시 400을 반환합니다.
      const rawProductIds = req.body?.productIds;
      let parsedProductIds: unknown = [];
      if (
        rawProductIds !== undefined &&
        rawProductIds !== null &&
        !(typeof rawProductIds === 'string' && rawProductIds.trim() === '')
      ) {
        if (Array.isArray(rawProductIds)) {
          parsedProductIds = rawProductIds;
        } else if (typeof rawProductIds === 'string') {
          try {
            const parsed = JSON.parse(rawProductIds);
            if (!Array.isArray(parsed)) {
              res
                .status(400)
                .json({ success: false, error: '선택 상품 목록 형식이 올바르지 않습니다.' });
              return;
            }
            parsedProductIds = parsed;
          } catch {
            res
              .status(400)
              .json({ success: false, error: '선택 상품 목록 형식이 올바르지 않습니다.' });
            return;
          }
        } else {
          res
            .status(400)
            .json({ success: false, error: '선택 상품 목록 형식이 올바르지 않습니다.' });
          return;
        }
      }

      const ids = extractValidProductIds(parsedProductIds);
      // 맞춤 엑셀 양식에서도 전체 상품 폴백을 완전 제거하고 선택 ID만 허용합니다.
      if (ids.length === 0) {
        res
          .status(400)
          .json({ success: false, error: '엑셀로 내보낼 상품을 1개 이상 선택해 주세요.' });
        return;
      }

      const idSet = new Set(ids);
      const allProducts = await dbStore.listProducts(userId);
      const selected = allProducts.filter(
        (p) => idSet.has(p.id) && p.analysisStatus !== 'analyzing'
      );

      if (selected.length === 0) {
        res.status(400).json({
          success: false,
          error: '선택한 상품 중 분석이 완료된 내보내기 대상이 없습니다.',
        });
        return;
      }

      const filledBuf = fillUploadedExcelTemplateBuffer({
        templateBuffer: req.file.buffer,
        target,
        products: selected,
      });

      const outName = `맞춤양식완료_${req.file.originalname || 'bulk_upload.xlsx'}`;
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(outName)}`
      );
      res.send(filledBuf);
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || '맞춤 엑셀 양식 매핑 실패' });
    }
  }
);

// 스마트스토어 / 카페24 API 직통 업로드 어댑터 호출 (현재 준비 상태 안내 반환)
platformRouter.post('/api-upload-check', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const platform = req.body?.platform as 'naver_smartstore' | 'cafe24';
    const connections = await dbStore.getPlatformConnections(userId);
    const cfg = connections.find((c) => c.platform === platform);
    const products = await dbStore.listProducts(userId);
    const adapter = platform === 'cafe24' ? cafe24Adapter : naverSmartStoreAdapter;
    const result = await adapter.uploadBatch(cfg!, products);
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'API 연동 점검 실패' });
  }
});
