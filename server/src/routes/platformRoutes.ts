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
  cafe24Adapter,
  naverSmartStoreAdapter,
} from '../services/platforms/platformAdapters.js';
import type { ExternalPlatformKey } from '../../../shared/types.js';

export const platformRouter = Router();
const uploadTemplate = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

// 플랫폼 연동 설정 목록 및 준비 상태 조회
platformRouter.get('/connections', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const connections = await dbStore.getPlatformConnections(userId);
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

// 플랫폼 연동 설정 저장 (스마트스토어 API 사전 설정 / 카페24 몰 아이디 등)
platformRouter.put(
  '/connections/:platform',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const platform = req.params.platform as ExternalPlatformKey;
      const saved = await dbStore.savePlatformConnection(req.authUser!.userId, {
        platform,
        isEnabled: Boolean(req.body?.isEnabled),
        status: req.body?.credentials?.clientId || req.body?.credentials?.mallId
          ? 'ready_for_api'
          : 'not_configured',
        credentials: req.body?.credentials || {},
      });
      res.json({ success: true, connection: saved });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || '연동 설정 저장 실패' });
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

    const result = await uploadProductsToGujero({
      user: stripUserSecret(user),
      products: selected,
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
    }

    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '구제로 업로드 처리 실패' });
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
    const ids: number[] = Array.isArray(req.body?.productIds)
      ? req.body.productIds.map((n: any) => Number(n))
      : [];

    const allProducts = await dbStore.listProducts(userId);
    const selected = (ids.length > 0 ? allProducts.filter((p) => ids.includes(p.id)) : allProducts)
      .filter((p) => p.analysisStatus !== 'analyzing');

    if (selected.length === 0) {
      res.status(400).json({ success: false, error: '내보낼 상품이 선택되지 않았습니다.' });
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
      const ids: number[] = req.body?.productIds
        ? JSON.parse(String(req.body.productIds))
        : [];

      const allProducts = await dbStore.listProducts(userId);
      const selected = ids.length > 0 ? allProducts.filter((p) => ids.includes(p.id)) : allProducts;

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
