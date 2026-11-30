import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Check, CheckCircle2, RefreshCw, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { launchPcHelperSync, warmPcHelperPairToken } from '../lib/pcHelperLauncher';
import type {
  AutoUploadMarket,
  FruitsUploadMode,
  ProductItem,
  WorkspaceChannelKey,
} from '../../shared/types';
import { PcHelperLaunchModal } from './PcHelperLaunchModal';
import { isProductRegisteredOnChannel, WORKSPACE_CHANNELS } from './WorkspaceChannelBar';
import { useToast } from './ToastContext';

type SoldOriginKey = WorkspaceChannelKey | 'smartstore_cafe24' | 'other';

const SOLD_ORIGIN_OPTIONS: Array<{
  key: SoldOriginKey;
  label: string;
  salePlatform: string;
}> = [
  { key: 'gujero', label: '구제로', salePlatform: '구제로' },
  { key: 'bunjang', label: '번개장터', salePlatform: '번개장터' },
  { key: 'joongna', label: '중고나라', salePlatform: '중고나라' },
  { key: 'fruits', label: '후르츠', salePlatform: '후르츠' },
  { key: 'charan', label: '차란', salePlatform: '차란' },
  { key: 'smartstore_cafe24', label: '스마트스토어·카페24', salePlatform: '스마트스토어·카페24' },
  { key: 'other', label: '오프라인·기타', salePlatform: '오프라인·기타' },
];

interface SoldCleanupResponse {
  success: boolean;
  product: ProductItem;
  gujeroDeleted: boolean;
  queuedDeleteMarkets: AutoUploadMarket[];
  skippedChannels: string[];
  message: string;
}

interface SoldCleanupModalProps {
  product: ProductItem | null;
  cleanupOnly?: boolean;
  helperConnected: boolean;
  fruitsMode: FruitsUploadMode;
  onClose: () => void;
  onCompleted: () => void;
}

/**
 * 판매완료 처리 및 타 마켓 중복 게시물 일괄 삭제 모달
 * - 판매된 마켓을 선택하면 나머지 등록 채널을 자동으로 삭제 대상에 체크해 오판매를 방지합니다.
 */
export function SoldCleanupModal({
  product,
  cleanupOnly = false,
  helperConnected,
  fruitsMode,
  onClose,
  onCompleted,
}: SoldCleanupModalProps) {
  const toast = useToast();
  const [soldOrigin, setSoldOrigin] = useState<SoldOriginKey>('bunjang');
  const [deleteTargets, setDeleteTargets] = useState<Set<WorkspaceChannelKey>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [launchModalOpen, setLaunchModalOpen] = useState(false);

  const registeredChannels = useMemo(
    () =>
      product
        ? WORKSPACE_CHANNELS.filter((ch) => isProductRegisteredOnChannel(product, ch.key))
        : [],
    [product]
  );

  // 모달이 열릴 때 페어링 토큰을 미리 캐싱하고, 등록된 첫 번째 채널을 판매처 기본값으로 둡니다.
  useEffect(() => {
    if (!product) return;
    void warmPcHelperPairToken();
    setLaunchModalOpen(false);
    const reg = WORKSPACE_CHANNELS.filter((ch) => isProductRegisteredOnChannel(product, ch.key));
    const initialOrigin: SoldOriginKey = reg.length > 0 ? reg[0].key : 'bunjang';
    setSoldOrigin(initialOrigin);
    setDeleteTargets(
      new Set(
        cleanupOnly
          ? reg.map((ch) => ch.key)
          : reg.filter((ch) => ch.key !== initialOrigin).map((ch) => ch.key)
      )
    );
  }, [product?.id, cleanupOnly]);

  useEffect(() => {
    if (!product) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting && !launchModalOpen) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [product, submitting, launchModalOpen, onClose]);

  if (!product) return null;

  const registeredKeySet = new Set<WorkspaceChannelKey>(registeredChannels.map((c) => c.key));
  const deletableChannels = cleanupOnly
    ? registeredChannels
    : registeredChannels.filter((ch) => ch.key !== soldOrigin);

  const handleSelectSoldOrigin = (nextOrigin: SoldOriginKey) => {
    setSoldOrigin(nextOrigin);
    setDeleteTargets(
      new Set(registeredChannels.filter((ch) => ch.key !== nextOrigin).map((ch) => ch.key))
    );
  };

  const toggleDeleteTarget = (key: WorkspaceChannelKey) => {
    setDeleteTargets((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const checkedList = Array.from(deleteTargets);
  const hasFourMarketDelete = checkedList.some((ch) => ch !== 'gujero');
  const fourMarketDeleteNames = checkedList
    .filter((ch) => ch !== 'gujero')
    .map((ch) => WORKSPACE_CHANNELS.find((c) => c.key === ch)?.label || ch)
    .join(' · ');

  const executeCleanup = async () => {
    if (submitting) return;
    const originMeta =
      SOLD_ORIGIN_OPTIONS.find((opt) => opt.key === soldOrigin) || SOLD_ORIGIN_OPTIONS[1];
    const soldChannelKey: WorkspaceChannelKey | 'other' | undefined = cleanupOnly
      ? undefined
      : soldOrigin === 'smartstore_cafe24' || soldOrigin === 'other'
        ? 'other'
        : soldOrigin;

    setSubmitting(true);
    try {
      const res = await apiFetch<SoldCleanupResponse>(
        `/api/products/${product.id}/mark-sold-and-cleanup`,
        {
          method: 'POST',
          body: JSON.stringify({
            salePlatform: cleanupOnly ? '오픈마켓' : originMeta.salePlatform,
            soldChannelKey,
            deleteChannels: checkedList,
            fruitsMode: checkedList.includes('fruits') ? fruitsMode : undefined,
            cleanupOnly,
          }),
        }
      );

      const extraNotes: string[] = [];
      if (res.gujeroDeleted) extraNotes.push('구제로 즉시 삭제');
      if (res.queuedDeleteMarkets?.length) {
        const names = res.queuedDeleteMarkets
          .map((m) => WORKSPACE_CHANNELS.find((c) => c.key === m)?.label || m)
          .join('·');
        extraNotes.push(`${names} 삭제 대기열 등록`);
      }
      if (res.skippedChannels?.length) {
        extraNotes.push(`제외 ${res.skippedChannels.length}건`);
      }

      toast.success(
        cleanupOnly ? '타 마켓 잔여 삭제 요청 완료' : '판매완료 및 마켓 정리 완료',
        res.message || extraNotes.join(' / ')
      );
      onCompleted();
      onClose();
    } catch (err: any) {
      toast.error(cleanupOnly ? '타 마켓 삭제 실패' : '판매완료 처리 실패', err?.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (cleanupOnly && checkedList.length === 0) {
      toast.info('삭제할 마켓을 1곳 이상 선택해 주세요.');
      return;
    }

    // 4대 마켓 삭제가 포함되어 있고 PC 헬퍼가 오프라인이면 await 없이 클릭 0ms 시점에 즉시 프로토콜을 발사합니다.
    if (hasFourMarketDelete && !helperConnected) {
      launchPcHelperSync();
      setLaunchModalOpen(true);
      return;
    }

    await executeCleanup();
  };

  const primaryCtaLabel = submitting
    ? '처리 중...'
    : cleanupOnly
      ? `선택 마켓 ${checkedList.length}곳 일괄 삭제`
      : checkedList.length > 0
        ? `판매완료 + 타 마켓 ${checkedList.length}곳 삭제`
        : '판매완료 처리';

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget && !submitting && !launchModalOpen) onClose();
        }}
      >
      <div
        className="bg-white w-full max-w-lg rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 헤더 */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-slate-900 truncate">
              {cleanupOnly ? '판매완료 상품 — 타 마켓 잔여 삭제' : '판매완료 처리 · 타 마켓 정리'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              {cleanupOnly
                ? '남아 있는 타 마켓 등록 게시물을 선택해 일괄 삭제합니다.'
                : '판매 마켓을 기록하고 다른 마켓 중복 게시물을 정리합니다.'}
            </p>
          </div>
          <button
            type="button"
            aria-label="닫기"
            disabled={submitting}
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 본문 */}
        <div className="px-5 py-4 overflow-y-auto space-y-5">
          {/* 상품 요약 스트립 */}
          <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200">
            <div className="w-12 h-15 rounded-lg overflow-hidden bg-slate-200 border border-slate-200 shrink-0">
              {product.thumbnailUrl && (
                <img
                  src={product.thumbnailUrl}
                  alt={product.productName}
                  className="w-full h-full object-cover"
                />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[11px] font-mono font-bold text-slate-600 tabular-nums">
                <span>#{product.seqNum}</span>
                {(product.productCode || '').trim() && (
                  <>
                    <span className="text-slate-300">·</span>
                    <span>{(product.productCode || '').trim()}</span>
                  </>
                )}
              </div>
              <div className="text-sm font-extrabold text-slate-900 truncate mt-0.5">
                {product.productName}
              </div>
              <div className="text-xs font-bold text-emerald-700 tabular-nums mt-0.5">
                {product.salePrice > 0 ? `${product.salePrice.toLocaleString()}원` : '가격 미입력'}
              </div>
            </div>
          </div>

          {/* 섹션 1: 판매처 선택 (cleanupOnly 모드에서는 숨김) */}
          {!cleanupOnly && (
            <div className="space-y-2">
              <div className="text-xs font-extrabold text-slate-800">어디서 판매되었나요?</div>
              <div className="flex flex-wrap gap-1.5">
                {SOLD_ORIGIN_OPTIONS.map((opt) => {
                  const isSelected = soldOrigin === opt.key;
                  const isReg =
                    opt.key !== 'smartstore_cafe24' &&
                    opt.key !== 'other' &&
                    registeredKeySet.has(opt.key);
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => handleSelectSoldOrigin(opt.key)}
                      className={`h-8 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 border transition cursor-pointer ${
                        isSelected
                          ? 'bg-slate-900 border-slate-900 text-white'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                      }`}
                    >
                      {isReg && (
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            isSelected ? 'bg-emerald-400' : 'bg-emerald-500'
                          }`}
                        />
                      )}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 섹션 2: 타 마켓 일괄 삭제 선택 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-slate-800">
                다른 마켓 등록 상품 일괄 삭제
              </span>
              {deletableChannels.length > 0 && (
                <span className="text-[11px] font-bold text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                  삭제 선택 {checkedList.length}/{deletableChannels.length}곳
                </span>
              )}
            </div>

            {deletableChannels.length === 0 ? (
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-3 text-xs text-slate-500">
                다른 마켓에 등록된 중복 게시물이 없습니다.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {registeredChannels.map((ch) => {
                  const isSoldOrigin = !cleanupOnly && ch.key === soldOrigin;
                  const checked = deleteTargets.has(ch.key);
                  if (isSoldOrigin) {
                    return (
                      <div
                        key={ch.key}
                        className="px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-2 opacity-75"
                      >
                        <span className="text-xs font-bold text-slate-600 whitespace-nowrap">
                          {ch.label}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-bold whitespace-nowrap shrink-0">
                          판매된 마켓
                        </span>
                      </div>
                    );
                  }
                  return (
                    <button
                      key={ch.key}
                      type="button"
                      onClick={() => toggleDeleteTarget(ch.key)}
                      className={`px-3 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition cursor-pointer ${
                        checked
                          ? 'bg-rose-50/70 border-rose-300 text-rose-900'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition ${
                            checked
                              ? 'bg-rose-600 border-rose-600 text-white'
                              : 'bg-white border-slate-300'
                          }`}
                        >
                          {checked && <Check className="w-3 h-3" />}
                        </span>
                        <span className="text-xs font-bold truncate">{ch.label}</span>
                      </div>
                      <span
                        className={`text-[10px] font-bold whitespace-nowrap shrink-0 ${
                          checked ? 'text-rose-700' : 'text-slate-400'
                        }`}
                      >
                        {checked ? '삭제 예정' : '유지'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {hasFourMarketDelete && !helperConnected && (
              <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-snug">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  현재 PC 헬퍼가 오프라인입니다. 버튼을 누르면 PC 헬퍼 자동 실행을 먼저 시도하며,
                  미설치 시 설치 페이지로 안내합니다.
                </span>
              </div>
            )}
          </div>
        </div>

        {/* 푸터 */}
        <div className="px-5 py-3.5 border-t border-slate-100 bg-white flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="h-10 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-55 text-xs font-bold text-slate-700 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            취소
          </button>
          <button
            type="button"
            disabled={submitting || (cleanupOnly && checkedList.length === 0)}
            onClick={() => void handleSubmit()}
            className="h-10 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-55 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            {submitting ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : cleanupOnly ? (
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{primaryCtaLabel}</span>
          </button>
        </div>
      </div>
      </div>

      <PcHelperLaunchModal
        isOpen={launchModalOpen}
        actionTitle={`${fourMarketDeleteNames || '4대 마켓'} 중복 게시물 삭제`}
        alreadyLaunched
        onClose={() => setLaunchModalOpen(false)}
        onConnected={() => {
          setLaunchModalOpen(false);
          void executeCleanup();
        }}
        onProceedQueued={() => {
          setLaunchModalOpen(false);
          void executeCleanup();
        }}
      />
    </>
  );
}
