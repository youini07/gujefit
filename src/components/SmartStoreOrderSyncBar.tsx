import { useEffect, useState } from 'react';
import { CheckCircle2, Copy, Edit3, ExternalLink, MapPin, RefreshCw, RotateCcw, Send } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { COURIER_NAMES, COURIER_TRACKING_URLS } from '../../shared/courierFormats';
import type {
  CourierProvider,
  PlatformConnectionConfig,
  ShippingOrderItem,
  SmartStoreOrderSyncResult,
} from '../../shared/types';
import { MarketLogo } from './MarketLogo';
import { useToast } from './ToastContext';

const COURIER_KEYS = Object.keys(COURIER_NAMES) as CourierProvider[];

interface SmartStoreOrderSyncBarProps {
  onSynced: () => void;
}

type LookbackDays = 1 | 3 | 7;

/** ISO 시각 문자열을 실무 가독성이 높은 MM/DD HH:mm 형식으로 변환합니다. */
function formatSyncTimestamp(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

/**
 * 배송 관리 상단 스마트스토어 주문 연동 바
 * - 스마트스토어 API 인증 정보(Client ID + Secret)가 설정된 회원에게만 표시해
 *   미연동 회원의 화면 복잡도를 늘리지 않습니다.
 */
export function SmartStoreOrderSyncBar({ onSynced }: SmartStoreOrderSyncBarProps) {
  const toast = useToast();
  const [configured, setConfigured] = useState(false);
  const [autoSyncOrders, setAutoSyncOrders] = useState(true);
  const [lastOrderSyncedAt, setLastOrderSyncedAt] = useState('');
  const [lookbackDays, setLookbackDays] = useState<LookbackDays>(3);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    let active = true;
    // 실제 Express 라우트(GET /api/platforms/connections)에서 스마트스토어 설정 상태를 확인합니다.
    apiFetch<{ success?: boolean; connections?: PlatformConnectionConfig[] }>(
      '/api/platforms/connections'
    )
      .then((res) => {
        if (!active) return;
        const naver = res.connections?.find((c) => c.platform === 'naver_smartstore');
        const creds = naver?.credentials;
        const isReady = Boolean(creds?.clientId && creds?.hasClientSecret);
        setConfigured(isReady);
        if (isReady && creds) {
          setAutoSyncOrders(creds.autoSyncOrders !== false);
          setLastOrderSyncedAt(creds.lastOrderSyncedAt || '');
        }
      })
      .catch(() => {
        // 연동 상태 조회 실패 시 배송 화면 본문은 정상 유지하고 바만 숨깁니다.
        if (active) setConfigured(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (!configured) return null;

  const formattedLastSync = formatSyncTimestamp(lastOrderSyncedAt);

  const handleSyncOrders = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await apiFetch<SmartStoreOrderSyncResult>('/api/shipping/sync-smartstore', {
        method: 'POST',
        body: JSON.stringify({ lookbackDays }),
      });
      if (res.syncedAt) {
        setLastOrderSyncedAt(res.syncedAt);
      }
      toast.success(res.message || '스마트스토어 주문을 동기화했습니다.');
      onSynced();
    } catch (err: any) {
      toast.error('스마트스토어 주문 동기화 실패', err?.message);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 px-3.5 py-2.5 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <MarketLogo market="smartstore" size="sm" />
        <span className="text-xs sm:text-sm font-extrabold text-slate-900 whitespace-nowrap">
          스마트스토어 주문 연동
        </span>
        {autoSyncOrders ? (
          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-50 border border-emerald-200 text-emerald-700 whitespace-nowrap shrink-0">
            3분 자동수집 ON
          </span>
        ) : (
          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 border border-slate-200 text-slate-600 whitespace-nowrap shrink-0">
            수동수집
          </span>
        )}
        {formattedLastSync && (
          <span className="text-[11px] font-medium text-slate-500 tabular-nums whitespace-nowrap">
            최근 동기화 {formattedLastSync}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <select
          aria-label="스마트스토어 주문 조회 기간"
          value={lookbackDays}
          onChange={(e) => setLookbackDays(Number(e.target.value) as LookbackDays)}
          disabled={syncing}
          className="min-h-10 sm:min-h-9 px-2.5 py-1.5 rounded-xl border border-slate-300 text-xs font-bold bg-slate-50 text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition cursor-pointer"
        >
          <option value={1}>최근 1일</option>
          <option value={3}>최근 3일</option>
          <option value={7}>최근 7일</option>
        </select>
        <button
          type="button"
          disabled={syncing}
          onClick={() => void handleSyncOrders()}
          className="min-h-10 sm:min-h-9 px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-55 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${syncing ? 'animate-spin' : ''}`} />
          <span>{syncing ? '불러오는 중...' : '주문 불러오기'}</span>
        </button>
      </div>
    </div>
  );
}

/**
 * 주문 행(모바일 카드 · PC 테이블 공용)의 품번 · 판매채널 로고 · 짧은 외부 주문번호 · 취소 배지 블록
 */
export function SmartStoreOrderMeta({ order }: { order: ShippingOrderItem }) {
  const isSmartStore = order.salePlatform === '스마트스토어';
  const isCanceled = order.shippingStatus === 'canceled';

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono font-bold text-slate-500 tabular-nums">
      <span className="whitespace-nowrap">#{order.productCode}</span>
      <span aria-hidden="true">·</span>
      <span className="inline-flex items-center gap-1 font-sans font-bold text-slate-600 whitespace-nowrap">
        {isSmartStore && <MarketLogo market="smartstore" size="2xs" />}
        <span>{order.salePlatform}</span>
      </span>
      {order.externalProductOrderId && (
        <span
          title={order.externalProductOrderId}
          className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-mono font-bold text-slate-600 tabular-nums whitespace-nowrap"
        >
          주문 {order.externalProductOrderId.slice(-8)}
        </span>
      )}
      {isCanceled && (
        <span className="px-1.5 py-0.5 rounded bg-rose-50 border border-rose-200 text-[10px] font-sans font-bold text-rose-700 whitespace-nowrap">
          취소됨
        </span>
      )}
    </div>
  );
}

/**
 * 스마트스토어 주문의 마켓 발송처리 완료 배지 및 미전송 운송장 재시도 버튼
 * - 취소 주문이나 일반 수기 주문에서는 노출하지 않습니다.
 */
export function SmartStoreDispatchStatus({
  order,
  dispatching,
  onDispatch,
}: {
  order: ShippingOrderItem;
  dispatching: boolean;
  onDispatch: (order: ShippingOrderItem) => void;
}) {
  if (!order.externalProductOrderId || order.shippingStatus === 'canceled') {
    return null;
  }

  if (order.dispatchedToMarketAt) {
    const dispatchedLabel = formatSyncTimestamp(order.dispatchedToMarketAt);
    return (
      <span
        title={dispatchedLabel ? `스마트스토어 발송처리 (${dispatchedLabel})` : '스마트스토어 발송처리 완료'}
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold whitespace-nowrap shrink-0"
      >
        <CheckCircle2 className="w-3 h-3 shrink-0" />
        <span>스토어 발송됨</span>
      </span>
    );
  }

  if (!order.trackingNumber) {
    return null;
  }

  return (
    <button
      type="button"
      disabled={dispatching}
      onClick={() => onDispatch(order)}
      className="min-h-8 px-2 py-1 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 disabled:opacity-55 text-slate-800 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
    >
      {dispatching ? (
        <RefreshCw className="w-3 h-3 shrink-0 animate-spin" />
      ) : (
        <Send className="w-3 h-3 shrink-0" />
      )}
      <span>{dispatching ? '발송 중...' : '스토어 발송'}</span>
    </button>
  );
}

/**
 * 주문 행(모바일 카드 · PC 테이블 공용)의 택배사·운송장 인라인 입력 + 스마트스토어 발송 상태 블록
 * - 취소 주문(canceled)은 오발송 방지를 위해 택배사·운송장 입력 및 저장 버튼을 모두 비활성화합니다.
 */
export function ShippingOrderTrackingControl(props: {
  order: ShippingOrderItem;
  draft: { provider: CourierProvider; trackingNo: string };
  dispatching: boolean;
  compact?: boolean;
  onChangeDraft: (next: { provider: CourierProvider; trackingNo: string }) => void;
  onSaveTracking: (order: ShippingOrderItem) => void;
  onDispatchSmartStore: (order: ShippingOrderItem) => void;
}) {
  const { order, draft, dispatching, compact = false } = props;
  const isCanceled = order.shippingStatus === 'canceled';
  const controlHeight = compact ? 'py-1.5' : 'min-h-10 sm:min-h-9 py-1.5';

  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${compact ? '' : 'flex-wrap sm:flex-nowrap'}`}>
        <select
          aria-label="택배사 선택"
          disabled={isCanceled}
          value={draft.provider}
          onChange={(e) =>
            props.onChangeDraft({ ...draft, provider: e.target.value as CourierProvider })
          }
          className={`${controlHeight} px-2 rounded-lg border border-slate-300 text-xs bg-white text-slate-800 shrink-0 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition cursor-pointer`}
        >
          {COURIER_KEYS.map((k) => (
            <option key={k} value={k}>
              {COURIER_NAMES[k]}
            </option>
          ))}
        </select>
        <input
          type="text"
          disabled={isCanceled}
          value={draft.trackingNo}
          onChange={(e) => props.onChangeDraft({ ...draft, trackingNo: e.target.value })}
          placeholder={isCanceled ? '취소된 주문' : '운송장 번호 입력'}
          className={`${controlHeight} ${compact ? 'w-36' : 'flex-1 min-w-[130px]'} px-2.5 rounded-lg border border-slate-300 text-xs font-mono tabular-nums text-slate-900 placeholder:text-slate-400 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition`}
        />
        <button
          type="button"
          disabled={isCanceled}
          onClick={() => props.onSaveTracking(order)}
          className={`${controlHeight} px-3 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed text-white text-xs font-bold whitespace-nowrap shrink-0 transition cursor-pointer`}
        >
          저장
        </button>
      </div>
      <SmartStoreDispatchStatus
        order={order}
        dispatching={dispatching}
        onDispatch={props.onDispatchSmartStore}
      />
    </div>
  );
}

/**
 * 주문 행(모바일 카드 · PC 테이블 공용)의 주소수정 · 안내복사 · 배송조회 · 취소·환불 액션 버튼 그룹
 */
export function ShippingOrderActionButtons(props: {
  order: ShippingOrderItem;
  fullTouch?: boolean;
  cancelingIds?: Set<number>;
  onEditAddress: (order: ShippingOrderItem) => void;
  onCopyNotice: (order: ShippingOrderItem) => void;
  onCancelRefundOrder?: (order: ShippingOrderItem) => void;
}) {
  const { order, fullTouch = false, cancelingIds, onCancelRefundOrder } = props;
  const btnHeight = fullTouch ? 'min-h-10 sm:min-h-8 py-1.5' : 'py-1.5';
  const isCanceling = Boolean(cancelingIds?.has(order.id));

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => props.onEditAddress(order)}
        className={`${btnHeight} px-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer`}
      >
        <Edit3 className="w-3.5 h-3.5 shrink-0" />
        <span>주소수정</span>
      </button>
      <button
        type="button"
        onClick={() => props.onCopyNotice(order)}
        className={`${btnHeight} px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer`}
      >
        <Copy className="w-3.5 h-3.5 shrink-0" />
        <span>안내복사</span>
      </button>
      {order.trackingNumber && order.shippingStatus !== 'canceled' && (
        <a
          href={COURIER_TRACKING_URLS[order.courierProvider](order.trackingNumber)}
          target="_blank"
          rel="noreferrer"
          className={`${btnHeight} px-2.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition`}
        >
          <ExternalLink className="w-3.5 h-3.5 shrink-0" />
          <span>배송조회</span>
        </a>
      )}
      {order.shippingStatus !== 'canceled' && onCancelRefundOrder && (
        <button
          type="button"
          disabled={isCanceling}
          onClick={() => onCancelRefundOrder(order)}
          className={`${btnHeight} px-2.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 disabled:opacity-55 disabled:cursor-not-allowed text-rose-600 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer`}
        >
          <RotateCcw className={`w-3.5 h-3.5 shrink-0 ${isCanceling ? 'animate-spin' : ''}`} />
          <span>{isCanceling ? '처리중...' : '취소·환불'}</span>
        </button>
      )}
    </div>
  );
}

/** 수취인 배송지 표시 또는 미입력 시 배송지 입력 버튼 (모바일 카드 · PC 테이블 공용) */
function OrderBuyerAddressBlock(props: {
  order: ShippingOrderItem;
  mobileTouch?: boolean;
  onEditAddress: (order: ShippingOrderItem) => void;
}) {
  const { order, mobileTouch = false } = props;
  const hasAddress = Boolean(order.buyerName && order.buyerPhone && order.buyerAddress);
  if (hasAddress) {
    return (
      <div>
        <div className="font-bold text-slate-900 tabular-nums">
          {order.buyerName}
          {order.buyerNickname ? ` (${order.buyerNickname})` : ''} · {order.buyerPhone}
        </div>
        <div className="text-slate-600 mt-0.5 tabular-nums">
          [{order.buyerZonecode}] {order.buyerAddress} {order.buyerAddressDetail}
        </div>
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => props.onEditAddress(order)}
      className={`${mobileTouch ? 'min-h-10' : ''} px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer`}
    >
      <MapPin className="w-3.5 h-3.5 shrink-0" />
      <span>배송지 입력하기</span>
    </button>
  );
}

export interface ShippingOrdersListProps {
  orders: ShippingOrderItem[];
  selectedIds: Set<number>;
  trackingDrafts: Record<number, { provider: CourierProvider; trackingNo: string }>;
  dispatchingIds: Set<number>;
  cancelingIds?: Set<number>;
  onToggleSelect: (id: number) => void;
  onToggleSelectAll: () => void;
  onChangeTrackingDraft: (
    orderId: number,
    next: { provider: CourierProvider; trackingNo: string }
  ) => void;
  onSaveTracking: (order: ShippingOrderItem) => void;
  onDispatchSmartStore: (order: ShippingOrderItem) => void;
  onEditAddress: (order: ShippingOrderItem) => void;
  onCopyNotice: (order: ShippingOrderItem) => void;
  onCancelRefundOrder?: (order: ShippingOrderItem) => void;
}

/**
 * 주문·배송 목록 반응형 렌더러 (모바일 카드 + PC 테이블 공용)
 * - 두 뷰 모두 동일한 스마트스토어 로고/주문번호, 취소 배지·오발송 방지 가드, 발송처리 배지/재시도를 제공합니다.
 */
export function ShippingOrdersList(props: ShippingOrdersListProps) {
  const { orders, selectedIds, trackingDrafts, dispatchingIds } = props;
  const allSelected = orders.length > 0 && orders.every((o) => selectedIds.has(o.id));

  return (
    <>
      {/* 모바일 카드 목록 (375px 폭 대응) */}
      <div className="md:hidden space-y-3">
        <div className="flex items-center justify-between px-1">
          <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={props.onToggleSelectAll}
              className="w-4 h-4 accent-emerald-600 cursor-pointer"
            />
            <span>전체 선택 ({orders.length}건)</span>
          </label>
        </div>

        {orders.map((o) => {
          const draft = trackingDrafts[o.id] || {
            provider: o.courierProvider || 'CJ',
            trackingNo: o.trackingNumber || '',
          };
          const isCanceled = o.shippingStatus === 'canceled';
          return (
            <div
              key={o.id}
              className={`rounded-2xl border p-3.5 shadow-2xs space-y-3 ${
                isCanceled ? 'bg-rose-50/30 border-rose-200/80' : 'bg-white border-slate-200'
              }`}
            >
              <div className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={selectedIds.has(o.id)}
                  onChange={() => props.onToggleSelect(o.id)}
                  className="w-4 h-4 mt-1 accent-emerald-600 shrink-0 cursor-pointer"
                />
                {o.thumbnailUrl && (
                  <img
                    src={o.thumbnailUrl}
                    alt={o.productName}
                    className="w-12 h-14 rounded-lg object-cover border border-slate-200 shrink-0"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <SmartStoreOrderMeta order={o} />
                  <div className="font-bold text-slate-900 text-sm line-clamp-1">{o.productName}</div>
                  <div className="text-xs font-extrabold text-emerald-700 tabular-nums">
                    {(o.soldPrice || 0).toLocaleString()}원
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 text-xs">
                <OrderBuyerAddressBlock order={o} mobileTouch onEditAddress={props.onEditAddress} />
              </div>

              <ShippingOrderTrackingControl
                order={o}
                draft={draft}
                dispatching={dispatchingIds.has(o.id)}
                onChangeDraft={(next) => props.onChangeTrackingDraft(o.id, next)}
                onSaveTracking={props.onSaveTracking}
                onDispatchSmartStore={props.onDispatchSmartStore}
              />

              <div className="pt-2 border-t border-slate-100">
                <ShippingOrderActionButtons
                  order={o}
                  fullTouch
                  cancelingIds={props.cancelingIds}
                  onEditAddress={props.onEditAddress}
                  onCopyNotice={props.onCopyNotice}
                  onCancelRefundOrder={props.onCancelRefundOrder}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* PC 테이블 목록 */}
      <div className="hidden md:block bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-extrabold text-slate-500">
                <th className="p-3.5 w-10">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={props.onToggleSelectAll}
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
              {orders.map((o) => {
                const draft = trackingDrafts[o.id] || {
                  provider: o.courierProvider || 'CJ',
                  trackingNo: o.trackingNumber || '',
                };
                const isCanceled = o.shippingStatus === 'canceled';
                return (
                  <tr
                    key={o.id}
                    className={`hover:bg-slate-50/70 transition ${isCanceled ? 'bg-rose-50/25' : ''}`}
                  >
                    <td className="p-3.5">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(o.id)}
                        onChange={() => props.onToggleSelect(o.id)}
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
                          <SmartStoreOrderMeta order={o} />
                          <div className="font-bold text-slate-900 text-xs sm:text-sm line-clamp-1 mt-0.5">
                            {o.productName}
                          </div>
                          <div className="text-xs font-extrabold text-emerald-700 tabular-nums">
                            {(o.soldPrice || 0).toLocaleString()}원
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="p-3.5 text-xs">
                      <OrderBuyerAddressBlock order={o} onEditAddress={props.onEditAddress} />
                    </td>
                    <td className="p-3.5">
                      <ShippingOrderTrackingControl
                        order={o}
                        draft={draft}
                        compact
                        dispatching={dispatchingIds.has(o.id)}
                        onChangeDraft={(next) => props.onChangeTrackingDraft(o.id, next)}
                        onSaveTracking={props.onSaveTracking}
                        onDispatchSmartStore={props.onDispatchSmartStore}
                      />
                    </td>
                    <td className="p-3.5 text-right whitespace-nowrap">
                      <ShippingOrderActionButtons
                        order={o}
                        cancelingIds={props.cancelingIds}
                        onEditAddress={props.onEditAddress}
                        onCopyNotice={props.onCopyNotice}
                        onCancelRefundOrder={props.onCancelRefundOrder}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
