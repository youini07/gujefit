import { useCallback, useEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import {
  Truck, Download, MapPin, ExternalLink, Copy, Edit3, X, Save, Search, Users, UserPlus, Trash2, BookUser,
} from 'lucide-react';
import { apiDownloadFile, apiFetch } from '../lib/api';
import { openKakaoPostcode } from '../lib/imageTools';
import { COURIER_NAMES, COURIER_TRACKING_URLS } from '../../shared/courierFormats';
import type { CourierProvider, CustomerRecord, ShippingOrderItem } from '../../shared/types';
import { useToast } from '../components/ToastContext';

interface ShippingPageProps {
  orders: ShippingOrderItem[];
  onRefreshOrders: () => void;
}

type ShippingSubTab = 'pending' | 'shipped' | 'all' | 'customers';

interface CustomerFormState {
  id?: number;
  nickname: string;
  channelHandle: string;
  realName: string;
  phone: string;
  zonecode: string;
  address: string;
  addressDetail: string;
  memo: string;
}

const EMPTY_CUSTOMER_FORM: CustomerFormState = {
  nickname: '', channelHandle: '', realName: '', phone: '', zonecode: '', address: '', addressDetail: '', memo: '',
};

const COURIER_KEYS = Object.keys(COURIER_NAMES) as CourierProvider[];

function toggleSetId(setter: Dispatch<SetStateAction<Set<number>>>, id: number) {
  setter((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
}

function FormField(props: { label: string; value: string; placeholder: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="block text-xs font-bold text-slate-700 mb-1">{props.label}</label>
      <input
        type="text"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={props.placeholder}
        className="w-full min-h-10 px-3 py-2 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
      />
    </div>
  );
}

/**
 * 주문 배송지 모달과 고객 주소록 모달에서 공통으로 쓰는 Clean Studio 모달 껍데기
 * (외부 배경 클릭 닫기는 반드시 e.target === e.currentTarget 가드로 격리합니다.)
 */
function ShippingModalShell(props: {
  title: string; saving: boolean; saveLabel: string; onClose: () => void; onSave: () => void; children: ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={(e) => { if (e.target === e.currentTarget) props.onClose(); }}
    >
      <div
        className="bg-white rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 shadow-xl border border-slate-200 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <h3 className="font-extrabold text-base text-slate-900">{props.title}</h3>
          <button type="button" onClick={props.onClose} aria-label="닫기" className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>
        {props.children}
        <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
          <button
            type="button"
            onClick={props.onClose}
            className="min-h-10 px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-600 hover:bg-slate-50 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            취소
          </button>
          <button
            type="button"
            disabled={props.saving}
            onClick={props.onSave}
            className="min-h-10 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold flex items-center gap-1.5 shadow-2xs whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            <Save className="w-3.5 h-3.5 shrink-0" />
            <span>{props.saving ? '저장 중...' : props.saveLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/** 카카오 우편번호 검색 + 기본/상세 주소 + 배송 요청사항 공통 입력 블록 */
function AddressFieldsGroup(props: {
  zonecode: string;
  address: string;
  addressDetail: string;
  memo: string;
  memoPlaceholder: string;
  onChange: (patch: Partial<{ zonecode: string; address: string; addressDetail: string; memo: string }>) => void;
}) {
  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        <input
          type="text"
          value={props.zonecode}
          onChange={(e) => props.onChange({ zonecode: e.target.value })}
          placeholder="우편번호"
          className="min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
        />
        <button
          type="button"
          onClick={() => openKakaoPostcode(({ zonecode, address }) => props.onChange({ zonecode, address }))}
          className="col-span-2 min-h-10 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
        >
          <Search className="w-3.5 h-3.5 shrink-0" />
          <span>우편번호 · 도로명주소 검색</span>
        </button>
      </div>
      <input type="text" value={props.address} onChange={(e) => props.onChange({ address: e.target.value })} placeholder="기본 주소" className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition" />
      <input type="text" value={props.addressDetail} onChange={(e) => props.onChange({ addressDetail: e.target.value })} placeholder="상세 주소 (동·호수)" className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition" />
      <input type="text" value={props.memo} onChange={(e) => props.onChange({ memo: e.target.value })} placeholder={props.memoPlaceholder} className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition" />
    </>
  );
}

export function ShippingPage({ orders, onRefreshOrders }: ShippingPageProps) {
  const toast = useToast();
  const [subTab, setSubTab] = useState<ShippingSubTab>('pending');
  const [courierProvider, setCourierProvider] = useState<CourierProvider>('CJ');
  const [groupSameBuyer, setGroupSameBuyer] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [editingOrder, setEditingOrder] = useState<ShippingOrderItem | null>(null);
  const [saveToAddressBook, setSaveToAddressBook] = useState(true);
  const [customerPickQuery, setCustomerPickQuery] = useState('');
  const [savingOrderModal, setSavingOrderModal] = useState(false);
  const [trackingDrafts, setTrackingDrafts] = useState<
    Record<number, { provider: CourierProvider; trackingNo: string }>
  >({});

  // 클라우드 고객 주소록 상태
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<Set<number>>(new Set());
  const [editingCustomer, setEditingCustomer] = useState<CustomerFormState | null>(null);
  const [savingCustomer, setSavingCustomer] = useState(false);

  const loadCustomers = useCallback(async () => {
    setLoadingCustomers(true);
    try {
      const res = await apiFetch<{ success: boolean; customers?: CustomerRecord[] }>(
        '/api/shipping/customers'
      );
      setCustomers(Array.isArray(res.customers) ? res.customers : []);
    } catch {
      // 주소록 조회 실패 시에도 주문·배송 화면이 정상 동작하도록 빈 배열 폴백
      setCustomers([]);
    } finally {
      setLoadingCustomers(false);
    }
  }, []);

  useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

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

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter((c) =>
      [c.nickname, c.channelHandle, c.realName, c.phone, c.zonecode, c.address, c.addressDetail, c.memo]
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }, [customers, customerSearch]);

  const pickerCustomers = useMemo(() => {
    const q = customerPickQuery.trim().toLowerCase();
    if (!q) return customers.slice(0, 12);
    return customers
      .filter((c) =>
        [c.nickname, c.channelHandle, c.realName, c.phone, c.address]
          .join(' ')
          .toLowerCase()
          .includes(q)
      )
      .slice(0, 12);
  }, [customers, customerPickQuery]);

  const openOrderAddressModal = (order: ShippingOrderItem) => {
    setEditingOrder({ ...order });
    setSaveToAddressBook(true);
    setCustomerPickQuery('');
  };

  const applyCustomerToOrder = (customer: CustomerRecord) => {
    setEditingOrder((prev) =>
      prev
        ? {
            ...prev,
            buyerNickname: customer.nickname || prev.buyerNickname,
            buyerName: customer.realName || customer.nickname || prev.buyerName,
            buyerPhone: customer.phone || prev.buyerPhone,
            buyerZonecode: customer.zonecode || prev.buyerZonecode,
            buyerAddress: customer.address || prev.buyerAddress,
            buyerAddressDetail: customer.addressDetail || '',
            buyerMemo: customer.memo || prev.buyerMemo,
          }
        : prev
    );
    toast.info(`${customer.nickname || customer.realName} 고객 배송지를 적용했습니다.`);
  };

  const handleExportCourierExcel = async () => {
    if (subTab === 'customers') {
      const ids = Array.from(selectedCustomerIds);
      const targets =
        ids.length > 0 ? filteredCustomers.filter((c) => ids.includes(c.id)) : filteredCustomers;
      if (targets.length === 0) {
        toast.info('내보낼 고객 주소록 대상이 없습니다.');
        return;
      }
      try {
        await apiDownloadFile(
          '/api/shipping/export-courier',
          { courierProvider, groupSameBuyer, customerIds: targets.map((c) => c.id) },
          `택배양식_주소록_${COURIER_NAMES[courierProvider]}.xlsx`
        );
        toast.success(
          `${COURIER_NAMES[courierProvider]} 고객 주소록(${targets.length}명) 엑셀 다운로드 완료`
        );
      } catch (err: any) {
        toast.error('택배 엑셀 생성 실패', err?.message);
      }
      return;
    }

    const ids = Array.from(selectedIds);
    const targets = ids.length > 0 ? displayed.filter((o) => ids.includes(o.id)) : displayed;
    if (targets.length === 0) {
      toast.info('내보낼 발송 대상 주문이 없습니다.');
      return;
    }
    try {
      await apiDownloadFile(
        '/api/shipping/export-courier',
        { courierProvider, groupSameBuyer, orderIds: targets.map((o) => o.id) },
        `택배양식_${COURIER_NAMES[courierProvider]}.xlsx`
      );
      toast.success(`${COURIER_NAMES[courierProvider]} 대량발송 엑셀 다운로드 완료`);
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
    const msg = `안녕하세요 고객님. 구매해주신 [${o.productName}] 상품 발송 완료되었습니다.\n• 택배사: ${provLabel}\n• 운송장번호: ${o.trackingNumber || '발급중'}\n감사합니다.`;
    navigator.clipboard.writeText(msg);
    toast.success('구매자 발송 안내 문구가 복사되었습니다.');
  };

  const handleSaveModal = async () => {
    if (!editingOrder || savingOrderModal) return;
    setSavingOrderModal(true);
    try {
      await apiFetch(`/api/shipping/orders/${editingOrder.id}`, {
        method: 'PUT',
        body: JSON.stringify({ ...editingOrder, saveToAddressBook }),
      });
      toast.success(
        saveToAddressBook
          ? '구매자 배송지가 저장되고 고객 주소록에 반영되었습니다.'
          : '구매자 배송지 정보가 저장되었습니다.'
      );
      setEditingOrder(null);
      onRefreshOrders();
      if (saveToAddressBook) void loadCustomers();
    } catch (err: any) {
      toast.error('저장 실패', err?.message);
    } finally {
      setSavingOrderModal(false);
    }
  };

  const openEditCustomerModal = (customer: CustomerRecord) => {
    setEditingCustomer({
      id: customer.id,
      nickname: customer.nickname || '',
      channelHandle: customer.channelHandle || '',
      realName: customer.realName || '',
      phone: customer.phone || '',
      zonecode: customer.zonecode || '',
      address: customer.address || '',
      addressDetail: customer.addressDetail || '',
      memo: customer.memo || '',
    });
  };

  const handleSaveCustomerModal = async () => {
    if (!editingCustomer || savingCustomer) return;
    const payload = {
      nickname: editingCustomer.nickname.trim(),
      channelHandle: editingCustomer.channelHandle.trim(),
      realName: editingCustomer.realName.trim(),
      phone: editingCustomer.phone.trim(),
      zonecode: editingCustomer.zonecode.trim(),
      address: editingCustomer.address.trim(),
      addressDetail: editingCustomer.addressDetail.trim(),
      memo: editingCustomer.memo.trim(),
    };
    if (!payload.nickname && !payload.realName) {
      toast.error('입력 확인', '고객 닉네임 또는 수취인 성함을 입력해주세요.');
      return;
    }

    setSavingCustomer(true);
    try {
      const endpoint = editingCustomer.id
        ? `/api/shipping/customers/${editingCustomer.id}`
        : '/api/shipping/customers';
      await apiFetch(endpoint, {
        method: editingCustomer.id ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      toast.success(
        editingCustomer.id ? '고객 주소록 정보가 수정되었습니다.' : '새 고객이 주소록에 등록되었습니다.'
      );
      setEditingCustomer(null);
      await loadCustomers();
    } catch (err: any) {
      toast.error('고객 저장 실패', err?.message);
    } finally {
      setSavingCustomer(false);
    }
  };

  const handleDeleteCustomer = async (customer: CustomerRecord) => {
    const label = customer.nickname || customer.realName || `#${customer.id}`;
    if (!window.confirm(`'${label}' 고객을 주소록에서 삭제하시겠습니까?`)) return;
    try {
      await apiFetch(`/api/shipping/customers/${customer.id}`, { method: 'DELETE' });
      setSelectedCustomerIds((prev) => {
        const next = new Set(prev);
        next.delete(customer.id);
        return next;
      });
      toast.success('고객 정보가 삭제되었습니다.');
      await loadCustomers();
    } catch (err: any) {
      toast.error('고객 삭제 실패', err?.message);
    }
  };

  const activeSelectionCount =
    subTab === 'customers' ? selectedCustomerIds.size : selectedIds.size;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900 tracking-tight">
            주문 · 배송 · 5대 택배사 양식 관리
          </h2>
          <p className="text-xs lg:text-sm text-slate-500 mt-0.5">
            수취인 주소와 단골 고객 주소록을 관리하고 5대 택배사 엑셀로 출력합니다.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 bg-white p-2 rounded-2xl border border-slate-200 shadow-2xs">
          <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700 px-2 whitespace-nowrap shrink-0 cursor-pointer">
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
            className="min-h-9 px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-bold bg-slate-50 text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition cursor-pointer"
          >
            {COURIER_KEYS.map((k) => (
              <option key={k} value={k}>
                {COURIER_NAMES[k]} 양식
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void handleExportCourierExcel()}
            className="min-h-9 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-2xs whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>
              택배사 엑셀 다운로드{activeSelectionCount > 0 ? ` (${activeSelectionCount})` : ''}
            </span>
          </button>
        </div>
      </div>

      {/* 서브탭 */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            { key: 'pending', label: `발송 대기 (${pendingOrders.length})` },
            { key: 'shipped', label: `발송 완료 (${shippedOrders.length})` },
            { key: 'all', label: `전체 (${orders.length})` },
            { key: 'customers', label: `고객 주소록 (${customers.length})` },
          ] as Array<{ key: ShippingSubTab; label: string }>
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setSubTab(t.key)}
            className={`min-h-9 px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer ${
              subTab === t.key
                ? 'bg-slate-900 text-white'
                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {t.key === 'customers' && <BookUser className="w-3.5 h-3.5 shrink-0" />}
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      {/* ==================== 고객 주소록 탭 ==================== */}
      {subTab === 'customers' ? (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-3 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1 sm:max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={customerSearch}
                onChange={(e) => setCustomerSearch(e.target.value)}
                placeholder="닉네임, 추가ID, 이름, 연락처, 주소 검색"
                className="w-full min-h-9 pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
            </div>
            <div className="flex items-center justify-between sm:justify-end gap-2">
              {selectedCustomerIds.size > 0 && (
                <span className="text-xs font-bold text-emerald-700 tabular-nums whitespace-nowrap">
                  {selectedCustomerIds.size}명 선택됨 (상단 엑셀 다운로드로 출력)
                </span>
              )}
              <button
                type="button"
                onClick={() => setEditingCustomer({ ...EMPTY_CUSTOMER_FORM })}
                className="min-h-9 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5 shrink-0" />
                <span>+ 새 고객 등록</span>
              </button>
            </div>
          </div>

          {loadingCustomers && customers.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center text-xs text-slate-500 shadow-2xs">
              고객 주소록을 불러오는 중입니다...
            </div>
          ) : filteredCustomers.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-14 text-center shadow-2xs">
              <Users className="w-10 h-10 text-slate-300 mx-auto mb-2" />
              <div className="font-bold text-slate-800">
                {customers.length === 0
                  ? '등록된 고객 주소록이 없습니다'
                  : '검색 조건에 일치하는 고객이 없습니다'}
              </div>
              <p className="text-xs text-slate-500 mt-1 mb-4">
                단골 구매자 주소를 저장해두면 주문 배송지 입력과 택배 양식 출력을 1클릭으로 처리할 수 있습니다.
              </p>
              {customers.length === 0 && (
                <button
                  type="button"
                  onClick={() => setEditingCustomer({ ...EMPTY_CUSTOMER_FORM })}
                  className="min-h-10 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5 shrink-0" />
                  <span>첫 고객 등록하기</span>
                </button>
              )}
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-extrabold text-slate-500">
                      <th className="p-3.5 w-10">
                        <input
                          type="checkbox"
                          checked={
                            filteredCustomers.length > 0 &&
                            filteredCustomers.every((c) => selectedCustomerIds.has(c.id))
                          }
                          onChange={() => {
                            const all = filteredCustomers.every((c) => selectedCustomerIds.has(c.id));
                            setSelectedCustomerIds(
                              all ? new Set() : new Set(filteredCustomers.map((c) => c.id))
                            );
                          }}
                          className="w-4 h-4 accent-emerald-600 cursor-pointer"
                        />
                      </th>
                      <th className="p-3.5 whitespace-nowrap">고객 닉네임 / 채널ID</th>
                      <th className="p-3.5 whitespace-nowrap">수취인 · 연락처</th>
                      <th className="p-3.5 min-w-[240px] whitespace-nowrap">우편번호 · 배송지</th>
                      <th className="p-3.5 whitespace-nowrap">기본 배송메모</th>
                      <th className="p-3.5 text-right whitespace-nowrap">관리</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {filteredCustomers.map((c) => {
                      const isChecked = selectedCustomerIds.has(c.id);
                      return (
                        <tr
                          key={c.id}
                          className={`hover:bg-slate-50/70 transition ${isChecked ? 'bg-emerald-50/30' : ''}`}
                        >
                          <td className="p-3.5">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleSetId(setSelectedCustomerIds, c.id)}
                              className="w-4 h-4 accent-emerald-600 cursor-pointer"
                            />
                          </td>
                          <td className="p-3.5">
                            <div className="font-bold text-slate-900">{c.nickname || '-'}</div>
                            {c.channelHandle && (
                              <div className="text-[11px] text-slate-500 mt-0.5">{c.channelHandle}</div>
                            )}
                          </td>
                          <td className="p-3.5 whitespace-nowrap">
                            <div className="font-bold text-slate-800">{c.realName || '-'}</div>
                            <div className="text-slate-500 font-mono tabular-nums mt-0.5">{c.phone || '-'}</div>
                          </td>
                          <td className="p-3.5 text-slate-700">
                            {c.address ? (
                              <div>
                                {c.zonecode && (
                                  <span className="font-mono tabular-nums text-slate-500 mr-1">[{c.zonecode}]</span>
                                )}
                                <span>{c.address}</span>
                                {c.addressDetail && <span className="text-slate-600"> {c.addressDetail}</span>}
                              </div>
                            ) : (
                              <span className="text-slate-400">주소 미등록</span>
                            )}
                          </td>
                          <td className="p-3.5 text-slate-600 max-w-[200px] truncate">{c.memo || '-'}</td>
                          <td className="p-3.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditCustomerModal(c)}
                                className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-bold text-slate-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5 shrink-0" />
                                <span>수정</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteCustomer(c)}
                                className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-xs font-bold text-rose-600 inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                                <span>삭제</span>
                              </button>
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
        </div>
      ) : displayed.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-14 text-center shadow-2xs">
          <Truck className="w-10 h-10 text-slate-300 mx-auto mb-2" />
          <div className="font-bold text-slate-800">해당 상태의 배송 건이 없습니다</div>
          <p className="text-xs text-slate-500 mt-1">
            상품 워크스페이스에서 [판매완료] 버튼을 누르면 자동으로 발송 대기 목록에 추가됩니다.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-extrabold text-slate-500">
                  <th className="p-3.5 w-10">
                    <input
                      type="checkbox"
                      checked={displayed.length > 0 && displayed.every((o) => selectedIds.has(o.id))}
                      onChange={() => {
                        const all = displayed.every((o) => selectedIds.has(o.id));
                        setSelectedIds(all ? new Set() : new Set(displayed.map((o) => o.id)));
                      }}
                      className="w-4 h-4 accent-emerald-600 cursor-pointer"
                    />
                  </th>
                  <th className="p-3.5 whitespace-nowrap">상품</th>
                  <th className="p-3.5 whitespace-nowrap">구매자 · 배송지</th>
                  <th className="p-3.5 whitespace-nowrap">택배사 · 운송장 번호</th>
                  <th className="p-3.5 text-right whitespace-nowrap">관리</th>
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
                    <tr key={o.id} className="hover:bg-slate-50/70 transition">
                      <td className="p-3.5">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(o.id)}
                          onChange={() => toggleSetId(setSelectedIds, o.id)}
                          className="w-4 h-4 accent-emerald-600 cursor-pointer"
                        />
                      </td>
                      <td className="p-3.5">
                        <div className="flex items-center gap-3">
                          {o.thumbnailUrl && (
                            <img
                              src={o.thumbnailUrl}
                              alt={o.productName}
                              className="w-11 h-14 rounded-lg object-cover border border-slate-200 shrink-0"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="text-[11px] font-mono font-bold text-slate-500 tabular-nums whitespace-nowrap">
                              #{o.productCode} · {o.salePlatform}
                            </div>
                            <div className="font-bold text-slate-900 text-xs sm:text-sm line-clamp-1">
                              {o.productName}
                            </div>
                            <div className="text-xs font-extrabold text-emerald-700 tabular-nums">
                              {(o.soldPrice || 0).toLocaleString()}원
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="p-3.5 text-xs">
                        {hasAddress ? (
                          <div>
                            <div className="font-bold text-slate-900 tabular-nums">
                              {o.buyerName}
                              {o.buyerNickname ? ` (${o.buyerNickname})` : ''} · {o.buyerPhone}
                            </div>
                            <div className="text-slate-600 mt-0.5 tabular-nums">
                              [{o.buyerZonecode}] {o.buyerAddress} {o.buyerAddressDetail}
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openOrderAddressModal(o)}
                            className="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                          >
                            <MapPin className="w-3.5 h-3.5 shrink-0" />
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
                            className="px-2 py-1.5 rounded-lg border border-slate-300 text-xs bg-white text-slate-800 shrink-0 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition cursor-pointer"
                          >
                            {COURIER_KEYS.map((k) => (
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
                            className="w-36 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono tabular-nums text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveInlineTracking(o)}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold whitespace-nowrap shrink-0 transition cursor-pointer"
                          >
                            저장
                          </button>
                        </div>
                      </td>
                      <td className="p-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openOrderAddressModal(o)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5 shrink-0" />
                            <span>주소수정</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopyBuyerNotice(o)}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5 shrink-0" />
                            <span>안내복사</span>
                          </button>
                          {o.trackingNumber && (
                            <a
                              href={COURIER_TRACKING_URLS[o.courierProvider](o.trackingNumber)}
                              target="_blank"
                              rel="noreferrer"
                              className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition"
                            >
                              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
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

      {/* ==================== 구매자 배송지 입력/수정 모달 ==================== */}
      {editingOrder && (
        <ShippingModalShell
          title={`구매자 배송지 입력 (관리코드 #${editingOrder.productCode})`}
          saving={savingOrderModal}
          saveLabel="저장하기"
          onClose={() => setEditingOrder(null)}
          onSave={() => void handleSaveModal()}
        >
          {customers.length > 0 && (
            <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-slate-700 inline-flex items-center gap-1.5 tabular-nums whitespace-nowrap">
                  <BookUser className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>저장된 고객 불러오기 ({customers.length}명)</span>
                </span>
                <div className="relative w-44 sm:w-52">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={customerPickQuery}
                    onChange={(e) => setCustomerPickQuery(e.target.value)}
                    placeholder="닉네임 · 이름 · 연락처"
                    className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-[11px] focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                  />
                </div>
              </div>
              <div className="max-h-28 overflow-y-auto flex flex-wrap gap-1.5">
                {pickerCustomers.length === 0 ? (
                  <span className="text-[11px] text-slate-400 py-1">일치하는 고객이 없습니다.</span>
                ) : (
                  pickerCustomers.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => applyCustomerToOrder(c)}
                      className="px-2.5 py-1 rounded-lg bg-white hover:bg-emerald-50 border border-slate-200 hover:border-emerald-400 text-[11px] font-semibold text-slate-700 hover:text-emerald-800 whitespace-nowrap transition cursor-pointer"
                    >
                      <span className="font-bold text-slate-900">{c.nickname || c.realName}</span>
                      {c.realName && c.nickname && c.realName !== c.nickname && (
                        <span className="text-slate-500"> ({c.realName})</span>
                      )}
                      {c.phone && <span className="text-slate-400 ml-1 tabular-nums">{c.phone.slice(-4)}</span>}
                    </button>
                  ))
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <FormField
              label="수취인 성함"
              value={editingOrder.buyerName}
              placeholder="홍길동"
              onChange={(v) => setEditingOrder({ ...editingOrder, buyerName: v })}
            />
            <FormField
              label="닉네임 (선택)"
              value={editingOrder.buyerNickname || ''}
              placeholder="채널 닉네임"
              onChange={(v) => setEditingOrder({ ...editingOrder, buyerNickname: v })}
            />
            <FormField
              label="연락처"
              value={editingOrder.buyerPhone}
              placeholder="010-0000-0000"
              onChange={(v) => setEditingOrder({ ...editingOrder, buyerPhone: v })}
            />
          </div>

          <AddressFieldsGroup
            zonecode={editingOrder.buyerZonecode}
            address={editingOrder.buyerAddress}
            addressDetail={editingOrder.buyerAddressDetail}
            memo={editingOrder.buyerMemo}
            memoPlaceholder="배송 요청사항 (예: 문 앞에 놓아주세요)"
            onChange={(patch) =>
              setEditingOrder((prev) =>
                prev
                  ? {
                      ...prev,
                      ...(patch.zonecode !== undefined ? { buyerZonecode: patch.zonecode } : {}),
                      ...(patch.address !== undefined ? { buyerAddress: patch.address } : {}),
                      ...(patch.addressDetail !== undefined
                        ? { buyerAddressDetail: patch.addressDetail }
                        : {}),
                      ...(patch.memo !== undefined ? { buyerMemo: patch.memo } : {}),
                    }
                  : prev
              )
            }
          />

          <label className="flex items-center gap-2 pt-1 text-xs font-bold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={saveToAddressBook}
              onChange={(e) => setSaveToAddressBook(e.target.checked)}
              className="w-4 h-4 accent-emerald-600"
            />
            <span>이 배송지 정보를 고객 주소록에 함께 저장/갱신</span>
          </label>
        </ShippingModalShell>
      )}

      {/* ==================== 새 고객 등록 / 수정 모달 ==================== */}
      {editingCustomer && (
        <ShippingModalShell
          title={editingCustomer.id ? '고객 주소록 수정' : '새 고객 주소록 등록'}
          saving={savingCustomer}
          saveLabel={editingCustomer.id ? '고객 정보 저장' : '고객 등록하기'}
          onClose={() => setEditingCustomer(null)}
          onSave={() => void handleSaveCustomerModal()}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField
              label="고객 닉네임 / 아이디"
              value={editingCustomer.nickname}
              placeholder="예: 빈티지러버"
              onChange={(v) => setEditingCustomer({ ...editingCustomer, nickname: v })}
            />
            <FormField
              label="추가 채널 ID (틱톡·번장 등, 선택)"
              value={editingCustomer.channelHandle}
              placeholder="예: @vintage_buyer"
              onChange={(v) => setEditingCustomer({ ...editingCustomer, channelHandle: v })}
            />
            <FormField
              label="수취인 성함"
              value={editingCustomer.realName}
              placeholder="홍길동"
              onChange={(v) => setEditingCustomer({ ...editingCustomer, realName: v })}
            />
            <FormField
              label="연락처"
              value={editingCustomer.phone}
              placeholder="010-0000-0000"
              onChange={(v) => setEditingCustomer({ ...editingCustomer, phone: v })}
            />
          </div>

          <AddressFieldsGroup
            zonecode={editingCustomer.zonecode}
            address={editingCustomer.address}
            addressDetail={editingCustomer.addressDetail}
            memo={editingCustomer.memo}
            memoPlaceholder="기본 배송 요청사항 (예: 문 앞에 놓아주세요)"
            onChange={(patch) =>
              setEditingCustomer((prev) => (prev ? { ...prev, ...patch } : prev))
            }
          />
        </ShippingModalShell>
      )}
    </div>
  );
}
