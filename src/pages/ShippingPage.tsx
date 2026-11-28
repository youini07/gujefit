import { useMemo, useState } from 'react';
import {
  Truck,
  Download,
  MapPin,
  ExternalLink,
  Copy,
  Edit3,
  X,
  Save,
  Search,
} from 'lucide-react';
import { apiDownloadFile, apiFetch } from '../lib/api';
import { openKakaoPostcode } from '../lib/imageTools';
import { COURIER_NAMES, COURIER_TRACKING_URLS } from '../../shared/courierFormats';
import type { CourierProvider, ShippingOrderItem } from '../../shared/types';
import { useToast } from '../components/ToastContext';

interface ShippingPageProps {
  orders: ShippingOrderItem[];
  onRefreshOrders: () => void;
}

export function ShippingPage({ orders, onRefreshOrders }: ShippingPageProps) {
  const toast = useToast();
  const [subTab, setSubTab] = useState<'pending' | 'shipped' | 'all'>('pending');
  const [courierProvider, setCourierProvider] = useState<CourierProvider>('CJ');
  const [groupSameBuyer, setGroupSameBuyer] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [editingOrder, setEditingOrder] = useState<ShippingOrderItem | null>(null);
  const [trackingDrafts, setTrackingDrafts] = useState<
    Record<number, { provider: CourierProvider; trackingNo: string }>
  >({});

  const pendingOrders = useMemo(
    () => orders.filter((o) => o.shippingStatus !== 'shipped'),
    [orders]
  );
  const shippedOrders = useMemo(
    () => orders.filter((o) => o.shippingStatus === 'shipped'),
    [orders]
  );
  const displayed =
    subTab === 'pending' ? pendingOrders : subTab === 'shipped' ? shippedOrders : orders;

  const handleExportCourierExcel = async () => {
    const ids = Array.from(selectedIds);
    const targets = ids.length > 0 ? displayed.filter((o) => ids.includes(o.id)) : displayed;
    if (targets.length === 0) {
      toast.info('내보낼 발송 대상 주문이 없습니다.');
      return;
    }
    try {
      await apiDownloadFile(
        '/api/shipping/export-courier',
        {
          courierProvider,
          groupSameBuyer,
          orderIds: targets.map((o) => o.id),
        },
        `택배양식_${COURIER_NAMES[courierProvider]}.xlsx`
      );
      toast.success(`${COURIER_NAMES[courierProvider]} 대량발송 엑셀 다운로드 완료!`);
    } catch (err: any) {
      toast.error('택배 엑셀 생성 실패', err?.message);
    }
  };

  const handleSaveInlineTracking = async (order: ShippingOrderItem) => {
    const draft = trackingDrafts[order.id];
    if (!draft) return;
    try {
      await apiFetch(`/api/shipping/orders/${order.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          courierProvider: draft.provider,
          trackingNumber: draft.trackingNo.trim(),
          shippingStatus: draft.trackingNo.trim() ? 'shipped' : 'pending',
        }),
      });
      toast.success(`#${order.productCode} 운송장 번호가 저장되었습니다.`);
      onRefreshOrders();
    } catch (err: any) {
      toast.error('운송장 저장 실패', err?.message);
    }
  };

  const handleCopyBuyerNotice = (o: ShippingOrderItem) => {
    const provLabel = COURIER_NAMES[o.courierProvider] || o.courierProvider;
    const msg = `안녕하세요 고객님! 구매해주신 [${o.productName}] 상품 발송 완료되었습니다 :)\n• 택배사: ${provLabel}\n• 운송장번호: ${o.trackingNumber || '발급중'}\n감사합니다!`;
    navigator.clipboard.writeText(msg);
    toast.success('구매자 발송 안내 문구가 복사되었습니다!');
  };

  const handleSaveModal = async () => {
    if (!editingOrder) return;
    try {
      await apiFetch(`/api/shipping/orders/${editingOrder.id}`, {
        method: 'PUT',
        body: JSON.stringify(editingOrder),
      });
      toast.success('구매자 배송지 정보가 저장되었습니다.');
      setEditingOrder(null);
      onRefreshOrders();
    } catch (err: any) {
      toast.error('저장 실패', err?.message);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900">
            주문 · 배송 · 5대 택배사 양식 관리
          </h2>
          <p className="text-xs lg:text-sm text-slate-500 mt-0.5">
            판매완료 상품의 수취인 주소를 입력하고 5대 택배사 발송 양식으로 출력합니다.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 bg-white p-2 rounded-2xl border border-slate-200">
          <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700 px-2 cursor-pointer">
            <input
              type="checkbox"
              checked={groupSameBuyer}
              onChange={(e) => setGroupSameBuyer(e.target.checked)}
              className="w-4 h-4 accent-emerald-600"
            />
            <span>동일 수취인 합포장</span>
          </label>
          <select
            value={courierProvider}
            onChange={(e) => setCourierProvider(e.target.value as CourierProvider)}
            className="px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-bold bg-slate-50"
          >
            {(Object.keys(COURIER_NAMES) as CourierProvider[]).map((k) => (
              <option key={k} value={k}>
                {COURIER_NAMES[k]} 양식
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void handleExportCourierExcel()}
            className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>택배사 엑셀 다운로드</span>
          </button>
        </div>
      </div>

      {/* 탭 */}
      <div className="flex gap-1.5">
        {[
          { key: 'pending', label: `발송 대기 (${pendingOrders.length})` },
          { key: 'shipped', label: `발송 완료 (${shippedOrders.length})` },
          { key: 'all', label: `전체 (${orders.length})` },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setSubTab(t.key as any)}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer ${
              subTab === t.key
                ? 'bg-slate-900 text-white'
                : 'bg-white border border-slate-200 text-slate-600'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {displayed.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-14 text-center">
          <Truck className="w-10 h-10 text-slate-300 mx-auto mb-2" />
          <div className="font-bold text-slate-800">해당 상태의 배송 건이 없습니다</div>
          <p className="text-xs text-slate-500 mt-1">
            상품 워크스페이스에서 [판매완료] 버튼을 누르면 자동으로 발송 대기 목록에 추가됩니다.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-extrabold text-slate-500">
                  <th className="p-3.5 w-10">
                    <input
                      type="checkbox"
                      checked={
                        displayed.length > 0 && displayed.every((o) => selectedIds.has(o.id))
                      }
                      onChange={() => {
                        const all = displayed.every((o) => selectedIds.has(o.id));
                        setSelectedIds(all ? new Set() : new Set(displayed.map((o) => o.id)));
                      }}
                      className="w-4 h-4 accent-emerald-600"
                    />
                  </th>
                  <th className="p-3.5">상품</th>
                  <th className="p-3.5">구매자 · 배송지</th>
                  <th className="p-3.5">택배사 · 운송장 번호</th>
                  <th className="p-3.5 text-right">관리</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayed.map((o) => {
                  const draft = trackingDrafts[o.id] || {
                    provider: o.courierProvider || 'CJ',
                    trackingNo: o.trackingNumber || '',
                  };
                  const hasAddress = Boolean(o.buyerName && o.buyerPhone && o.buyerAddress);

                  return (
                    <tr key={o.id} className="hover:bg-slate-50/70">
                      <td className="p-3.5">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(o.id)}
                          onChange={() => {
                            const next = new Set(selectedIds);
                            if (next.has(o.id)) next.delete(o.id);
                            else next.add(o.id);
                            setSelectedIds(next);
                          }}
                          className="w-4 h-4 accent-emerald-600"
                        />
                      </td>
                      <td className="p-3.5">
                        <div className="flex items-center gap-3">
                          {o.thumbnailUrl && (
                            <img
                              src={o.thumbnailUrl}
                              alt={o.productName}
                              className="w-11 h-14 rounded-lg object-cover border border-slate-200"
                            />
                          )}
                          <div>
                            <div className="text-[11px] font-mono font-bold text-slate-500">
                              #{o.productCode} · {o.salePlatform}
                            </div>
                            <div className="font-bold text-slate-900 text-xs sm:text-sm">
                              {o.productName}
                            </div>
                            <div className="text-xs font-extrabold text-emerald-700">
                              {(o.soldPrice || 0).toLocaleString()}원
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="p-3.5 text-xs">
                        {hasAddress ? (
                          <div>
                            <div className="font-bold text-slate-900">
                              {o.buyerName} · {o.buyerPhone}
                            </div>
                            <div className="text-slate-600 mt-0.5">
                              [{o.buyerZonecode}] {o.buyerAddress} {o.buyerAddressDetail}
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setEditingOrder({ ...o })}
                            className="px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <MapPin className="w-3.5 h-3.5" />
                            <span>배송지 입력하기</span>
                          </button>
                        )}
                      </td>
                      <td className="p-3.5">
                        <div className="flex items-center gap-1.5">
                          <select
                            value={draft.provider}
                            onChange={(e) =>
                              setTrackingDrafts((prev) => ({
                                ...prev,
                                [o.id]: { ...draft, provider: e.target.value as CourierProvider },
                              }))
                            }
                            className="px-2 py-1.5 rounded-lg border border-slate-300 text-xs bg-white"
                          >
                            {(Object.keys(COURIER_NAMES) as CourierProvider[]).map((k) => (
                              <option key={k} value={k}>
                                {COURIER_NAMES[k]}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={draft.trackingNo}
                            onChange={(e) =>
                              setTrackingDrafts((prev) => ({
                                ...prev,
                                [o.id]: { ...draft, trackingNo: e.target.value },
                              }))
                            }
                            placeholder="운송장 번호 입력"
                            className="w-36 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveInlineTracking(o)}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold cursor-pointer"
                          >
                            저장
                          </button>
                        </div>
                      </td>
                      <td className="p-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingOrder({ ...o })}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>주소수정</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopyBuyerNotice(o)}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            <span>안내복사</span>
                          </button>
                          {o.trackingNumber && (
                            <a
                              href={COURIER_TRACKING_URLS[o.courierProvider](o.trackingNumber)}
                              target="_blank"
                              rel="noreferrer"
                              className="px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 text-xs font-bold inline-flex items-center gap-1"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              <span>배송조회</span>
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 구매자 주소 입력/수정 모달 */}
      {editingOrder && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={function (e) {
            if (e.target === e.currentTarget) setEditingOrder(null);
          }}
        >
          <div
            className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-xl border border-slate-200 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-base text-slate-900">
                구매자 배송지 입력 (#{editingOrder.productCode})
              </h3>
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">수취인 성함</label>
                <input
                  type="text"
                  value={editingOrder.buyerName}
                  onChange={(e) => setEditingOrder({ ...editingOrder, buyerName: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">연락처</label>
                <input
                  type="text"
                  value={editingOrder.buyerPhone}
                  onChange={(e) => setEditingOrder({ ...editingOrder, buyerPhone: e.target.value })}
                  placeholder="010-0000-0000"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                value={editingOrder.buyerZonecode}
                onChange={(e) =>
                  setEditingOrder({ ...editingOrder, buyerZonecode: e.target.value })
                }
                placeholder="우편번호"
                className="px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
              />
              <button
                type="button"
                onClick={() =>
                  openKakaoPostcode(({ zonecode, address }) =>
                    setEditingOrder({
                      ...editingOrder,
                      buyerZonecode: zonecode,
                      buyerAddress: address,
                    })
                  )
                }
                className="col-span-2 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Search className="w-3.5 h-3.5" />
                <span>우편번호 · 도로명주소 검색</span>
              </button>
            </div>

            <input
              type="text"
              value={editingOrder.buyerAddress}
              onChange={(e) => setEditingOrder({ ...editingOrder, buyerAddress: e.target.value })}
              placeholder="기본 주소"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
            />
            <input
              type="text"
              value={editingOrder.buyerAddressDetail}
              onChange={(e) =>
                setEditingOrder({ ...editingOrder, buyerAddressDetail: e.target.value })
              }
              placeholder="상세 주소 (동·호수)"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
            />
            <input
              type="text"
              value={editingOrder.buyerMemo}
              onChange={(e) => setEditingOrder({ ...editingOrder, buyerMemo: e.target.value })}
              placeholder="배송 요청사항 (예: 문 앞에 놓아주세요)"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
            />

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                className="px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => void handleSaveModal()}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>저장하기</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
