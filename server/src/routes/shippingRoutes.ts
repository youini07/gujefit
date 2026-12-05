import { Router, type NextFunction, type Response } from 'express';
import multer from 'multer';
import * as XLSX from 'xlsx';
import { dbStore } from '../db/store.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import {
  COURIER_NAMES,
  bundleOrdersForCourier,
  generateCourierSheetRows,
  getCourierExportFileName,
  mapBundledRowToCustomCourierHeader,
} from '../../../shared/courierFormats.js';
import {
  computeSalesAnalytics,
  toKstDateKey,
  type SalesMarketKey,
} from '../../../shared/salesStats.js';
import {
  dispatchSmartStoreOrder,
  syncSmartStoreOrdersForUser,
} from '../services/platforms/smartstoreOrderSyncService.js';
import type {
  CourierProvider,
  CustomerRecord,
  ProductItem,
  ShippingOrderItem,
} from '../../../shared/types.js';

export const shippingRouter = Router();

// 사장님 자체 택배 양식(.xlsx/.xls) 업로드용 메모리 업로더 (최대 10MB)
const uploadCourierTemplate = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const lowerName = String(file.originalname || '').toLowerCase();
    if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
      cb(null, true);
      return;
    }
    cb(new Error('택배 양식 파일은 .xlsx 또는 .xls 형식만 업로드할 수 있습니다.'));
  },
});

const COURIER_HEADER_KEYWORD_REGEX =
  /보내는|송하인|발송인|받는분|받는사람|수취인|수하인|수령인|성명|전화|핸드폰|휴대|연락처|우편|주소|품명|품목|상품명|수량|박스|운임|배송비|주문번호|메세지|메시지|요청|비고/;

const VALID_SALES_MARKET_KEYS: ReadonlySet<string> = new Set([
  'all',
  'gujero',
  'smartstore',
  'bunjang',
  'joongna',
  'fruits',
  'charan',
  'cafe24',
  'daangn',
  'instagram',
  'other',
]);

function handleCourierTemplateUpload(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  uploadCourierTemplate.single('templateFile')(req, res, (err: any) => {
    if (err) {
      res.status(400).json({
        success: false,
        error: err?.message || '택배 양식 파일 업로드에 실패했습니다.',
      });
      return;
    }
    next();
  });
}

function getKstDateStamp(): string {
  const kst = toKstDateKey(new Date());
  return (kst || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
}

function setExcelDownloadHeaders(res: Response, fileName: string): void {
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  // 인터넷우체국 등 영문 ASCII 파일명은 표준 filename과 filename*를 함께 제공해 호환성을 보장합니다.
  const isAscii = /^[\x20-\x7E]+$/.test(fileName);
  res.setHeader(
    'Content-Disposition',
    isAscii
      ? `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
      : `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`
  );
}

function parseOptionalIdArrayField(
  raw: unknown,
  fieldLabel: string
): { ok: true; ids: number[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, ids: [] };
  }
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, ids: [] };
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { ok: false, error: `${fieldLabel} 형식이 올바르지 않습니다.` };
    }
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: `${fieldLabel}은(는) 배열 형식이어야 합니다.` };
  }
  const ids = parsed
    .map((n) => Number(n))
    .filter((n) => Number.isInteger(n) && n > 0);
  return { ok: true, ids };
}

async function resolveCourierTargetOrders(params: {
  userId: number;
  provider: CourierProvider;
  orderIds: number[];
  customerIds: number[];
}): Promise<ShippingOrderItem[]> {
  if (params.customerIds.length > 0) {
    const customerIdSet = new Set(params.customerIds);
    const allCustomers = await dbStore.listCustomers(params.userId);
    return allCustomers
      .filter((c) => customerIdSet.has(c.id))
      .map((c) => ({
        id: c.id,
        userId: params.userId,
        productId: 0,
        productCode: '고객발송',
        productName: '빈티지 의류',
        thumbnailUrl: '',
        salePlatform: '고객주소록',
        soldPrice: 0,
        buyerName: c.realName || c.nickname,
        buyerNickname: c.nickname,
        buyerPhone: c.phone,
        buyerZonecode: c.zonecode,
        buyerAddress: c.address,
        buyerAddressDetail: c.addressDetail,
        buyerMemo: c.memo,
        courierProvider: params.provider,
        trackingNumber: '',
        shippingStatus: 'pending',
        soldAt: c.updatedAt || c.createdAt,
        shippedAt: '',
      }));
  }

  const allOrders = await dbStore.listShippingOrders(params.userId);
  const selectedOrders =
    params.orderIds.length > 0
      ? allOrders.filter((o) => params.orderIds.includes(o.id))
      : allOrders;
  // 취소·반품 주문이 택배 엑셀에 섞여 오발송되지 않도록 항상 필터링 제외합니다.
  return selectedOrders.filter((o) => o.shippingStatus !== 'canceled');
}

function detectCourierTemplateHeaderRowIndex(aoa: unknown[][]): number {
  let bestRowIdx = 0;
  let bestScore = 0;
  const maxScanRows = Math.min(5, aoa.length);
  for (let r = 0; r < maxScanRows; r++) {
    const row = Array.isArray(aoa[r]) ? aoa[r] : [];
    const score = row.filter((cell) =>
      COURIER_HEADER_KEYWORD_REGEX.test(String(cell ?? '').trim())
    ).length;
    if (score >= 2 && score > bestScore) {
      bestScore = score;
      bestRowIdx = r;
    }
  }
  return bestRowIdx;
}

function formatShippingStatusKorean(status: ShippingOrderItem['shippingStatus']): string {
  if (status === 'shipped') return '발송완료';
  if (status === 'canceled') return '취소·환불';
  return '발송대기';
}

// ==================== 클라우드 고객 주소록 CRUD ====================

// 내 고객 주소록 목록 조회 (선택 검색 쿼리 ?q=)
shippingRouter.get('/customers', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const q = typeof req.query?.q === 'string' ? req.query.q : '';
    const customers = await dbStore.listCustomers(req.authUser!.userId, q);
    res.json({ success: true, customers });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '고객 주소록 조회 실패' });
  }
});

// 고객 주소록 등록 또는 동일 고객(닉네임 / 성함+연락처) 자동 병합 저장
shippingRouter.post('/customers', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const body = req.body || {};
    const customer = await dbStore.upsertCustomer(req.authUser!.userId, {
      nickname: body.nickname,
      channelHandle: body.channelHandle,
      realName: body.realName,
      phone: body.phone,
      zonecode: body.zonecode,
      address: body.address,
      addressDetail: body.addressDetail,
      memo: body.memo,
    });
    res.status(201).json({ success: true, customer });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || '고객 정보 저장 실패' });
  }
});

// 고객 주소록 단건 수정
shippingRouter.put('/customers/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const customerId = Number(req.params.id);
    if (!Number.isInteger(customerId) || customerId <= 0) {
      res.status(400).json({ success: false, error: '유효하지 않은 고객 ID입니다.' });
      return;
    }

    const body = req.body || {};
    const patch: Partial<Omit<CustomerRecord, 'id' | 'userId' | 'createdAt' | 'updatedAt'>> = {};
    const allowedFields = [
      'nickname',
      'channelHandle',
      'realName',
      'phone',
      'zonecode',
      'address',
      'addressDetail',
      'memo',
    ] as const;
    for (const key of allowedFields) {
      if (body[key] !== undefined) {
        patch[key] = String(body[key]);
      }
    }

    const updated = await dbStore.updateCustomer(req.authUser!.userId, customerId, patch);
    if (!updated) {
      res.status(404).json({ success: false, error: '고객 정보를 찾을 수 없습니다.' });
      return;
    }
    res.json({ success: true, customer: updated });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || '고객 정보 수정 실패' });
  }
});

// 고객 주소록 단건 삭제
shippingRouter.delete('/customers/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const customerId = Number(req.params.id);
    if (!Number.isInteger(customerId) || customerId <= 0) {
      res.status(400).json({ success: false, error: '유효하지 않은 고객 ID입니다.' });
      return;
    }

    const deleted = await dbStore.deleteCustomer(req.authUser!.userId, customerId);
    if (!deleted) {
      res.status(404).json({ success: false, error: '고객 정보를 찾을 수 없습니다.' });
      return;
    }
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '고객 정보 삭제 실패' });
  }
});

// ==================== 판매완료 주문 · 배송 관리 ====================

// 내 판매완료 주문 · 배송 목록 조회
shippingRouter.get('/orders', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const orders = await dbStore.listShippingOrders(req.authUser!.userId);
    res.json({ success: true, orders });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '배송 목록 조회 실패' });
  }
});

// 네이버 스마트스토어 변경 주문·배송지 즉시 동기화 (+ 판매완료 전환 · 타 마켓 자동 정리)
shippingRouter.post('/sync-smartstore', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const connections = await dbStore.getPlatformConnections(userId);
    const naverCfg = connections.find((c) => c.platform === 'naver_smartstore');

    if (!naverCfg?.credentials?.clientId || !naverCfg?.credentials?.clientSecretEnc) {
      res.status(400).json({
        success: false,
        error:
          '네이버 스마트스토어 API 키(Client ID · Client Secret)가 설정되지 않았습니다. [채널 연동] 화면에서 먼저 저장해 주세요.',
      });
      return;
    }

    const rawLookback = req.body?.lookbackDays;
    const lookbackDays =
      rawLookback !== undefined && rawLookback !== null && rawLookback !== ''
        ? Number(rawLookback)
        : undefined;

    const result = await syncSmartStoreOrdersForUser({
      userId,
      connection: naverCfg,
      lookbackDays: Number.isFinite(lookbackDays) ? lookbackDays : undefined,
      trigger: 'manual',
    });

    const orders = await dbStore.listShippingOrders(userId);
    if (!result.success) {
      res.status(400).json({ ...result, orders });
      return;
    }

    res.json({ ...result, orders });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '스마트스토어 주문 동기화 처리 실패',
    });
  }
});

// 네이버 스마트스토어 단건 주문 송장 발송처리 (수동 재전송/즉시 발송처리 버튼용)
shippingRouter.post(
  '/orders/:id/dispatch-smartstore',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.userId;
      const orderId = Number(req.params.id);
      if (!Number.isInteger(orderId) || orderId <= 0) {
        res.status(400).json({ success: false, error: '유효하지 않은 주문 ID입니다.' });
        return;
      }

      const order = await dbStore.getShippingOrderById(userId, orderId);
      if (!order) {
        res.status(404).json({ success: false, error: '주문 내역을 찾을 수 없습니다.' });
        return;
      }

      if (order.shippingStatus === 'canceled') {
        res.status(400).json({
          success: false,
          error: '취소·반품 상태의 주문은 스마트스토어 발송처리를 진행할 수 없습니다.',
        });
        return;
      }

      const productOrderId = String(order.externalProductOrderId || '').trim();
      if (!productOrderId) {
        res.status(400).json({
          success: false,
          error: '스마트스토어 상품주문번호가 없는 주문입니다.',
        });
        return;
      }

      const rawCourier = String(req.body?.courierProvider || order.courierProvider || 'CJ')
        .trim()
        .toUpperCase() as CourierProvider;
      const courierProvider: CourierProvider = rawCourier in COURIER_NAMES ? rawCourier : 'CJ';
      const trackingNumber = String(req.body?.trackingNumber ?? order.trackingNumber ?? '').trim();

      if (!trackingNumber) {
        res.status(400).json({
          success: false,
          error: '운송장번호를 먼저 입력해 주세요.',
        });
        return;
      }

      const connections = await dbStore.getPlatformConnections(userId);
      const naverCfg = connections.find((c) => c.platform === 'naver_smartstore');
      if (!naverCfg?.credentials?.clientId || !naverCfg?.credentials?.clientSecretEnc) {
        res.status(400).json({
          success: false,
          error:
            '네이버 스마트스토어 API 키(Client ID · Client Secret)가 설정되지 않았습니다. [채널 연동] 화면에서 먼저 저장해 주세요.',
        });
        return;
      }

      const dispatchRes = await dispatchSmartStoreOrder({
        connection: naverCfg,
        productOrderId,
        courierProvider,
        trackingNumber,
      });

      if (!dispatchRes.success) {
        res.status(400).json({
          success: false,
          error: dispatchRes.error || dispatchRes.message,
          message: dispatchRes.message,
        });
        return;
      }

      const dispatchedAt = dispatchRes.dispatchedAt || new Date().toISOString();
      const updated = await dbStore.updateShippingOrder(userId, orderId, {
        courierProvider,
        trackingNumber,
        shippingStatus: 'shipped',
        shippedAt: order.shippedAt || dispatchedAt,
        dispatchedToMarketAt: dispatchedAt,
        externalOrderStatus: 'DELIVERING',
      });

      res.json({
        success: true,
        order: updated || order,
        message: dispatchRes.message,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '스마트스토어 발송처리 요청 실패',
      });
    }
  }
);

// 구매자 배송지 정보 / 택배사 / 운송장번호 저장 (+ 선택 시 고객 주소록 자동 저장/갱신 · 스마트스토어 자동 발송처리)
shippingRouter.put('/orders/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      res.status(400).json({ success: false, error: '유효하지 않은 주문 ID입니다.' });
      return;
    }

    const prev = await dbStore.getShippingOrderById(userId, orderId);
    if (!prev) {
      res.status(404).json({ success: false, error: '주문 내역을 찾을 수 없습니다.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { saveToAddressBook, syncDispatchToSmartStore } = body;

    // 시스템 관리 필드(externalOrderId, externalProductOrderId, externalOrderStatus, dispatchedToMarketAt 등)가
    // 클라이언트 요청으로 덮어쓰이지 않도록 편집 허용 필드만 화이트리스트로 추출합니다.
    const allowedOrderFields = [
      'salePlatform',
      'soldPrice',
      'buyerName',
      'buyerNickname',
      'buyerPhone',
      'buyerZonecode',
      'buyerAddress',
      'buyerAddressDetail',
      'buyerMemo',
      'courierProvider',
      'trackingNumber',
      'shippingStatus',
    ] as const;

    const orderPatch: Partial<ShippingOrderItem> = {};
    for (const key of allowedOrderFields) {
      if (body[key] !== undefined) {
        (orderPatch as Record<string, unknown>)[key] = body[key];
      }
    }

    // 취소·반품 주문에 운송장을 입력하거나 발송·대기 상태로 되돌리려는 요청은 서버에서 원천 차단합니다.
    if (prev.shippingStatus === 'canceled') {
      const triesTrackingInput =
        orderPatch.trackingNumber !== undefined &&
        String(orderPatch.trackingNumber).trim() !== '';
      const triesStatusChange =
        orderPatch.shippingStatus !== undefined &&
        String(orderPatch.shippingStatus).trim() !== 'canceled';
      if (triesTrackingInput || triesStatusChange) {
        res.status(400).json({
          success: false,
          error: '취소된 주문은 운송장을 입력하거나 발송 상태로 변경할 수 없습니다.',
        });
        return;
      }
    }

    let updated = await dbStore.updateShippingOrder(userId, orderId, orderPatch);
    if (!updated) {
      res.status(404).json({ success: false, error: '주문 내역을 찾을 수 없습니다.' });
      return;
    }

    // 스마트스토어 연동 주문에 운송장이 최초 입력되거나 택배사·운송장이 변경되면 자동 발송처리(배송중)를 시도합니다.
    // - 네이버 API 발송처리가 실패하더라도 구제핏 DB 운송장 저장은 유지(HTTP 200)하고 실패 사유를 안내합니다.
    let smartstoreDispatch:
      | { attempted: boolean; success: boolean; message: string }
      | undefined;

    const trackingChanged =
      updated.trackingNumber.trim() !== prev.trackingNumber.trim() ||
      updated.courierProvider !== prev.courierProvider;

    if (
      updated.externalProductOrderId &&
      updated.trackingNumber.trim() &&
      updated.shippingStatus !== 'canceled' &&
      syncDispatchToSmartStore !== false &&
      (!prev.dispatchedToMarketAt || trackingChanged)
    ) {
      const connections = await dbStore.getPlatformConnections(userId);
      const naverCfg = connections.find((c) => c.platform === 'naver_smartstore');
      if (naverCfg?.credentials?.clientId && naverCfg?.credentials?.clientSecretEnc) {
        const dispatchRes = await dispatchSmartStoreOrder({
          connection: naverCfg,
          productOrderId: updated.externalProductOrderId,
          courierProvider: updated.courierProvider,
          trackingNumber: updated.trackingNumber,
        });

        if (dispatchRes.success) {
          const dispatchedAt = dispatchRes.dispatchedAt || new Date().toISOString();
          const refreshed = await dbStore.updateShippingOrder(userId, orderId, {
            shippingStatus: 'shipped',
            dispatchedToMarketAt: dispatchedAt,
            externalOrderStatus: 'DELIVERING',
          });
          if (refreshed) {
            updated = refreshed;
          }
          smartstoreDispatch = {
            attempted: true,
            success: true,
            message: '스마트스토어 발송처리 완료',
          };
        } else {
          smartstoreDispatch = {
            attempted: true,
            success: false,
            message: dispatchRes.message || dispatchRes.error || '스마트스토어 발송처리 실패',
          };
        }
      }
    }

    let savedCustomer: CustomerRecord | null = null;
    if (
      saveToAddressBook === true &&
      (updated.buyerName.trim() || updated.buyerNickname.trim())
    ) {
      savedCustomer = await dbStore.upsertCustomer(userId, {
        nickname: updated.buyerNickname || updated.buyerName,
        realName: updated.buyerName,
        phone: updated.buyerPhone,
        zonecode: updated.buyerZonecode,
        address: updated.buyerAddress,
        addressDetail: updated.buyerAddressDetail,
        memo: updated.buyerMemo,
      });
    }

    res.json({
      success: true,
      order: updated,
      savedCustomer,
      ...(smartstoreDispatch ? { smartstoreDispatch } : {}),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '배송정보 저장 실패' });
  }
});

// 판매완료 주문 취소·환불 처리 (+ 다른 유효 주문이 없을 때 연결 상품만 로컬 판매중 상태로 복귀)
// - 주문 레코드는 삭제하지 않고 `shippingStatus: 'canceled'`로 보존해 매출/환불 이력 무결성을 유지합니다.
// - 외부 오픈마켓 자동 재업로드는 의도치 않은 오등록을 막기 위해 절대 자동 실행하지 않습니다.
shippingRouter.post(
  '/orders/:id/cancel-refund',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.userId;
      const orderId = Number(req.params.id);
      if (!Number.isInteger(orderId) || orderId <= 0) {
        res.status(400).json({ success: false, error: '유효하지 않은 주문 ID입니다.' });
        return;
      }

      const order = await dbStore.getShippingOrderById(userId, orderId);
      if (!order) {
        res.status(404).json({ success: false, error: '주문 내역을 찾을 수 없습니다.' });
        return;
      }

      if (order.shippingStatus === 'canceled') {
        res.status(400).json({
          success: false,
          error: '이미 취소·환불 처리된 주문입니다.',
        });
        return;
      }

      const canceledOrder = await dbStore.updateShippingOrder(userId, orderId, {
        shippingStatus: 'canceled',
        externalOrderStatus: order.externalOrderStatus || 'MANUAL_CANCELED',
      });

      let restoredProduct: ProductItem | null = null;
      if (order.productId > 0) {
        const allOrders = await dbStore.listShippingOrders(userId);
        const hasOtherActiveOrder = allOrders.some(
          (o) =>
            o.id !== orderId &&
            o.productId === order.productId &&
            o.shippingStatus !== 'canceled'
        );

        if (!hasOtherActiveOrder) {
          const linkedProduct = await dbStore.getProductById(userId, order.productId);
          if (linkedProduct && linkedProduct.status === 'sold') {
            restoredProduct = await dbStore.updateProduct(userId, order.productId, {
              status: 'onsale',
            });
          }
        }
      }

      const message = restoredProduct
        ? '주문이 취소·환불 처리되었으며, 연결 상품이 판매중 상태로 복귀되었습니다. (외부 마켓 재등록은 상품 목록에서 직접 진행해 주세요.)'
        : '주문이 취소·환불 처리되었습니다.';

      res.json({
        success: true,
        order: canceledOrder || order,
        restoredProduct,
        message,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '주문 취소·환불 처리 실패',
      });
    }
  }
);

// 5대 택배사(CJ · 한진 · 롯데 · 우체국 · 로젠) 공식 실무 대량등록 엑셀(.xlsx) 다운로드
// - orderIds(주문 발송) 또는 customerIds(고객 주소록 직접 발송) 모두 동일한 5대 택배사 규격으로 출력합니다.
shippingRouter.post('/export-courier', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const rawProvider = String(req.body?.courierProvider || 'CJ').toUpperCase() as CourierProvider;
    const provider: CourierProvider = rawProvider in COURIER_NAMES ? rawProvider : 'CJ';
    const groupSameBuyer = req.body?.groupSameBuyer !== false;
    const orderIds: number[] = Array.isArray(req.body?.orderIds)
      ? req.body.orderIds
          .map((n: any) => Number(n))
          .filter((n: number) => Number.isInteger(n) && n > 0)
      : [];
    const customerIds: number[] = Array.isArray(req.body?.customerIds)
      ? req.body.customerIds
          .map((n: any) => Number(n))
          .filter((n: number) => Number.isInteger(n) && n > 0)
      : [];

    const targetOrders = await resolveCourierTargetOrders({
      userId,
      provider,
      orderIds,
      customerIds,
    });

    if (targetOrders.length === 0) {
      res.status(400).json({
        success: false,
        error:
          customerIds.length > 0
            ? '택배 양식으로 내보낼 선택 고객이 없습니다.'
            : '택배 양식으로 내보낼 유효한(취소 제외) 주문이 없습니다.',
      });
      return;
    }

    const sheetRows = generateCourierSheetRows(provider, targetOrders, groupSameBuyer);
    const ws = XLSX.utils.aoa_to_sheet(sheetRows);
    const wb = XLSX.utils.book_new();
    const courierLabel = COURIER_NAMES[provider] || provider;
    XLSX.utils.book_append_sheet(wb, ws, courierLabel);

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const dateStamp = getKstDateStamp();
    const fileName = getCourierExportFileName(provider, dateStamp, customerIds.length > 0);

    setExcelDownloadHeaders(res, fileName);
    res.send(buf);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '택배 양식 엑셀 생성 실패' });
  }
});

// 사장님 자체 택배 양식(.xlsx/.xls) 업로드 -> 헤더 행 자동 탐지 및 수취인 정보 자동 매핑 다운로드
shippingRouter.post(
  '/export-courier-custom',
  requireAuth,
  handleCourierTemplateUpload,
  async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.file) {
        res.status(400).json({
          success: false,
          error: '기준 택배 양식 파일(.xlsx 또는 .xls)을 첨부해 주세요.',
        });
        return;
      }

      const userId = req.authUser!.userId;
      const parsedOrderIds = parseOptionalIdArrayField(req.body?.orderIds, '주문 ID 목록');
      if (!parsedOrderIds.ok) {
        res.status(400).json({ success: false, error: parsedOrderIds.error });
        return;
      }
      const parsedCustomerIds = parseOptionalIdArrayField(req.body?.customerIds, '고객 ID 목록');
      if (!parsedCustomerIds.ok) {
        res.status(400).json({ success: false, error: parsedCustomerIds.error });
        return;
      }

      const groupSameBuyer = String(req.body?.groupSameBuyer ?? 'true').trim().toLowerCase() !== 'false';
      const targetOrders = await resolveCourierTargetOrders({
        userId,
        provider: 'CJ',
        orderIds: parsedOrderIds.ids,
        customerIds: parsedCustomerIds.ids,
      });

      if (targetOrders.length === 0) {
        res.status(400).json({
          success: false,
          error:
            parsedCustomerIds.ids.length > 0
              ? '맞춤 택배 양식으로 내보낼 선택 고객이 없습니다.'
              : '맞춤 택배 양식으로 내보낼 유효한(취소 제외) 주문이 없습니다.',
        });
        return;
      }

      let wb: XLSX.WorkBook;
      try {
        wb = XLSX.read(req.file.buffer, { type: 'buffer' });
      } catch {
        res.status(400).json({
          success: false,
          error: '업로드한 엑셀 양식 파일을 읽을 수 없습니다. 정상적인 .xlsx/.xls 파일인지 확인해 주세요.',
        });
        return;
      }

      const firstSheetName = wb.SheetNames[0];
      if (!firstSheetName || !wb.Sheets[firstSheetName]) {
        res.status(400).json({
          success: false,
          error: '업로드한 택배 양식 파일에 시트가 존재하지 않습니다.',
        });
        return;
      }

      const ws = wb.Sheets[firstSheetName];
      const aoa: unknown[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      if (aoa.length === 0) {
        res.status(400).json({
          success: false,
          error: '업로드한 택배 양식 시트가 비어 있습니다.',
        });
        return;
      }

      const headerRowIdx = detectCourierTemplateHeaderRowIndex(aoa);
      const preservedTopRows = aoa.slice(0, headerRowIdx + 1);
      const headerCells = (aoa[headerRowIdx] || []).map((cell) => String(cell ?? '').trim());

      const defaults = {
        boxType: typeof req.body?.boxType === 'string' ? req.body.boxType.trim() : '',
        fareType: typeof req.body?.fareType === 'string' ? req.body.fareType.trim() : '',
        senderName: typeof req.body?.senderName === 'string' ? req.body.senderName.trim() : '',
        senderPhone: typeof req.body?.senderPhone === 'string' ? req.body.senderPhone.trim() : '',
        senderAddress:
          typeof req.body?.senderAddress === 'string' ? req.body.senderAddress.trim() : '',
      };

      const bundled = bundleOrdersForCourier(targetOrders, groupSameBuyer);
      const mappedDataRows = bundled.map((row) =>
        headerCells.map((header) => mapBundledRowToCustomCourierHeader(header, row, defaults))
      );

      wb.Sheets[firstSheetName] = XLSX.utils.aoa_to_sheet([...preservedTopRows, ...mappedDataRows]);
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      const dateStamp = getKstDateStamp();
      const fileName = `custom_courier_${dateStamp}.xlsx`;

      setExcelDownloadHeaders(res, fileName);
      res.send(buf);
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '맞춤 택배 양식 엑셀 생성 실패',
      });
    }
  }
);

// 매출·마켓 통계 2시트 엑셀 리포트(.xlsx) 다운로드 (SSOT `computeSalesAnalytics` 기반)
shippingRouter.post(
  '/export-sales-report',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.userId;
      const startDate = typeof req.body?.startDate === 'string' ? req.body.startDate.trim() : '';
      const endDate = typeof req.body?.endDate === 'string' ? req.body.endDate.trim() : '';
      const rawMarketKey = typeof req.body?.marketKey === 'string' ? req.body.marketKey.trim() : 'all';
      const marketKey: SalesMarketKey | 'all' = VALID_SALES_MARKET_KEYS.has(rawMarketKey)
        ? (rawMarketKey as SalesMarketKey | 'all')
        : 'all';

      const [orders, products] = await Promise.all([
        dbStore.listShippingOrders(userId),
        dbStore.listProducts(userId),
      ]);

      const analytics = computeSalesAnalytics({
        orders,
        products,
        startDate,
        endDate,
        marketKey,
      });

      const wb = XLSX.utils.book_new();

      // 시트 1: 마켓별 매출 요약 (선택 마켓 드릴다운 시 해당 마켓 행만 표기해 최하단 합계와 정합성 유지)
      const summaryMarkets =
        marketKey !== 'all'
          ? analytics.byMarket.filter((m) => m.marketKey === marketKey)
          : analytics.byMarket;

      const totalSharePct =
        marketKey === 'all'
          ? analytics.summary.netRevenue > 0
            ? 100
            : 0
          : summaryMarkets.reduce((sum, m) => sum + m.sharePct, 0);

      const summarySheetRows: unknown[][] = [
        ['마켓명', '판매건수', '순매출(원)', '점유율(%)', '객단가(원)', '취소건수', '취소금액(원)'],
        ...summaryMarkets.map((m) => [
          m.label,
          m.orderCount,
          m.netRevenue,
          m.sharePct,
          m.avgOrderValue,
          m.canceledCount,
          m.canceledRevenue,
        ]),
        [
          '합계',
          analytics.summary.orderCount,
          analytics.summary.netRevenue,
          Math.round(totalSharePct * 10) / 10,
          analytics.summary.avgOrderValue,
          analytics.summary.canceledCount,
          analytics.summary.canceledRevenue,
        ],
      ];

      const summaryWs = XLSX.utils.aoa_to_sheet(summarySheetRows);
      XLSX.utils.book_append_sheet(wb, summaryWs, '마켓별 매출 요약');

      // 시트 2: 주문별 판매 내역 (취소·환불 주문은 상태 표기 + 판매금액 0원으로 순매출 합계와 100% 일치)
      const orderSheetRows: unknown[][] = [
        [
          '판매일시(KST)',
          '마켓',
          '주문상태',
          '관리품번',
          '상품명',
          '브랜드',
          '카테고리',
          '판매금액(원)',
          '구매자명',
        ],
        ...analytics.filteredOrders.map((row) => [
          row.soldDateTimeKst,
          row.marketLabel,
          formatShippingStatusKorean(row.order.shippingStatus),
          row.order.productCode || '',
          row.order.productName || '',
          row.brand || '',
          row.category || '',
          row.netAmount,
          row.order.buyerName || row.order.buyerNickname || '',
        ]),
      ];

      const ordersWs = XLSX.utils.aoa_to_sheet(orderSheetRows);
      XLSX.utils.book_append_sheet(wb, ordersWs, '주문별 판매 내역');

      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      const dateStamp = getKstDateStamp();
      const fileName = `매출통계_리포트_${dateStamp}.xlsx`;

      setExcelDownloadHeaders(res, fileName);
      res.send(buf);
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '매출 통계 리포트 엑셀 생성 실패',
      });
    }
  }
);
