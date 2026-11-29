import { Router } from 'express';
import * as XLSX from 'xlsx';
import { dbStore } from '../db/store.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import { COURIER_NAMES, generateCourierSheetRows } from '../../../shared/courierFormats.js';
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

// 구매자 배송지 정보 / 택배사 / 운송장번호 저장 (+ 선택 시 고객 주소록 자동 저장/갱신)
shippingRouter.put('/orders/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const { saveToAddressBook, ...orderPatch } = req.body || {};
    const updated = await dbStore.updateShippingOrder(
      userId,
      Number(req.params.id),
      orderPatch
    );
    if (!updated) {
      res.status(404).json({ success: false, error: '주문 내역을 찾을 수 없습니다.' });
      return;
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

    res.json({ success: true, order: updated, savedCustomer });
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
      targetOrders =
        orderIds.length > 0 ? allOrders.filter((o) => orderIds.includes(o.id)) : allOrders;
    }

    if (targetOrders.length === 0) {
      res.status(400).json({
        success: false,
        error:
          customerIds.length > 0
            ? '택배 양식으로 내보낼 선택 고객이 없습니다.'
            : '택배 양식으로 내보낼 주문이 없습니다.',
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
