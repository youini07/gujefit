import { Router } from 'express';
import * as XLSX from 'xlsx';
import { dbStore } from '../db/store.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import { COURIER_NAMES, generateCourierSheetRows } from '../../../shared/courierFormats.js';
import type { CourierProvider } from '../../../shared/types.js';

export const shippingRouter = Router();

// 내 판매완료 주문 · 배송 목록 조회
shippingRouter.get('/orders', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const orders = await dbStore.listShippingOrders(req.authUser!.userId);
    res.json({ success: true, orders });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '배송 목록 조회 실패' });
  }
});

// 구매자 배송지 정보 / 택배사 / 운송장번호 저장
shippingRouter.put('/orders/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const updated = await dbStore.updateShippingOrder(
      req.authUser!.userId,
      Number(req.params.id),
      req.body || {}
    );
    if (!updated) {
      res.status(404).json({ success: false, error: '주문 내역을 찾을 수 없습니다.' });
      return;
    }
    res.json({ success: true, order: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '배송정보 저장 실패' });
  }
});

// 5대 택배사(CJ · 한진 · 롯데 · 우체국 · 로젠) 대량등록 엑셀(.xlsx) 다운로드
shippingRouter.post('/export-courier', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const provider = (req.body?.courierProvider || 'CJ') as CourierProvider;
    const groupSameBuyer = req.body?.groupSameBuyer !== false;
    const orderIds: number[] = Array.isArray(req.body?.orderIds)
      ? req.body.orderIds.map((n: any) => Number(n))
      : [];

    const allOrders = await dbStore.listShippingOrders(userId);
    const targetOrders =
      orderIds.length > 0 ? allOrders.filter((o) => orderIds.includes(o.id)) : allOrders;

    if (targetOrders.length === 0) {
      res.status(400).json({ success: false, error: '택배 양식으로 내보낼 주문이 없습니다.' });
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
