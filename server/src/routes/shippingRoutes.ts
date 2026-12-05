import { Router } from 'express';
import * as XLSX from 'xlsx';
import { dbStore } from '../db/store.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import { COURIER_NAMES, generateCourierSheetRows } from '../../../shared/courierFormats.js';
import {
  dispatchSmartStoreOrder,
  syncSmartStoreOrdersForUser,
} from '../services/platforms/smartstoreOrderSyncService.js';
import type {
  CourierProvider,
  CustomerRecord,
  ShippingOrderItem,
} from '../../../shared/types.js';

export const shippingRouter = Router();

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

// 5대 택배사(CJ · 한진 · 롯데 · 우체국 · 로젠) 대량등록 엑셀(.xlsx) 다운로드
// - orderIds(주문 발송) 또는 customerIds(고객 주소록 직접 발송) 모두 동일한 5대 택배사 규격으로 출력합니다.
shippingRouter.post('/export-courier', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const rawProvider = String(req.body?.courierProvider || 'CJ').toUpperCase() as CourierProvider;
    const provider: CourierProvider = rawProvider in COURIER_NAMES ? rawProvider : 'CJ';
    const groupSameBuyer = req.body?.groupSameBuyer !== false;
    const orderIds: number[] = Array.isArray(req.body?.orderIds)
      ? req.body.orderIds.map((n: any) => Number(n))
      : [];
    const customerIds: number[] = Array.isArray(req.body?.customerIds)
      ? req.body.customerIds
          .map((n: any) => Number(n))
          .filter((n: number) => Number.isInteger(n) && n > 0)
      : [];

    let targetOrders: ShippingOrderItem[] = [];
    if (customerIds.length > 0) {
      const customerIdSet = new Set(customerIds);
      const allCustomers = await dbStore.listCustomers(userId);
      targetOrders = allCustomers
        .filter((c) => customerIdSet.has(c.id))
        .map((c) => ({
          id: c.id,
          userId,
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
          courierProvider: provider,
          trackingNumber: '',
          shippingStatus: 'pending',
          soldAt: c.updatedAt || c.createdAt,
          shippedAt: '',
        }));
    } else {
      const allOrders = await dbStore.listShippingOrders(userId);
      const selectedOrders =
        orderIds.length > 0 ? allOrders.filter((o) => orderIds.includes(o.id)) : allOrders;
      // 취소·반품 주문이 택배 엑셀에 섞여 오발송되지 않도록 항상 필터링 제외합니다.
      targetOrders = selectedOrders.filter((o) => o.shippingStatus !== 'canceled');
    }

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
    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const fileName = `택배발송_${courierLabel}_${dateStamp}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`
    );
    res.send(buf);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '택배 양식 엑셀 생성 실패' });
  }
});
