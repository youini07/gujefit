import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Check, CheckCircle2, RefreshCw, Store, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { launchPcHelperSync, warmPcHelperPairToken } from '../lib/pcHelperLauncher';
import type {
  AutoUploadMarket,
  FruitsUploadMode,
  ProductItem,
  WorkspaceChannelKey,
} from '../../shared/types';
import { MarketLogo, type MarketLogoKey } from './MarketLogo';
import { PcHelperLaunchModal } from './PcHelperLaunchModal';
import { isProductRegisteredOnChannel, WORKSPACE_CHANNELS } from './WorkspaceChannelBar';
import { useToast } from './ToastContext';

type SoldOriginKey = WorkspaceChannelKey | 'cafe24' | 'other';

const SOLD_ORIGIN_OPTIONS: Array<{
  key: SoldOriginKey;
  label: string;
  shortLabel: string;
  salePlatform: string;
  logoKey?: MarketLogoKey;
}> = [
  { key: 'gujero', label: '구제로', shortLabel: '구제로', salePlatform: '구제로', logoKey: 'gujero' },
  {
    key: 'smartstore',
    label: '스마트스토어',
    shortLabel: '스스',
    salePlatform: '스마트스토어',
    logoKey: 'smartstore',
  },
  { key: 'bunjang', label: '번개장터', shortLabel: '번장', salePlatform: '번개장터', logoKey: 'bunjang' },
  { key: 'joongna', label: '중고나라', shortLabel: '중고', salePlatform: '중고나라', logoKey: 'joongna' },
  { key: 'fruits', label: '후르츠', shortLabel: '후르츠', salePlatform: '후르츠', logoKey: 'fruits' },
  { key: 'charan', label: '차란', shortLabel: '차란', salePlatform: '차란', logoKey: 'charan' },
  { key: 'cafe24', label: '카페24', shortLabel: '카페24', salePlatform: '카페24', logoKey: 'cafe24' },
  { key: 'other', label: '오프라인·기타', shortLabel: '기타', salePlatform: '오프라인·기타' },
];

interface SoldCleanupResponse {
  success: boolean;
  product: ProductItem;
  gujeroDeleted: boolean;
  smartstoreDeleted?: boolean;
  queuedDeleteMarkets: AutoUploadMarket[];
  skippedChannels: string[];
  failedChannels?: string[];
  skippedDetails?: string[];
  message: string;
}

interface SoldCleanupModalProps {
  product: ProductItem | null;
  cleanupOnly?: boolean;
  helperConnected: boolean;
  fruitsMode: FruitsUploadMode;
  isMobileContext?: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

/**
 * 판매완료 처리 및 타 마켓 중복 게시물 일괄 삭제 모달
 * - 판매된 마켓을 선택하면 나머지 등록 채널을 자동으로 삭제 대상에 체크해 오판매를 방지합니다.
 * - 모바일 웹앱(`/m`)에서는 PC 헬퍼 프로토콜 실행 대신 즉시 삭제 대기열 예약 흐름으로 동작합니다.
 */
export function SoldCleanupModal({
  product,
  cleanupOnly = false,
  helperConnected,
  fruitsMode,
  isMobileContext = false,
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

  // 이미 판매완료 상태인 상품은 호출부가 cleanupOnly를 생략해도 잔여 타 마켓 정리 모드로 고정합니다.
  const effectiveCleanupOnly = Boolean(cleanupOnly || product?.status === 'sold');

  // 모달이 열릴 때(PC 환경만) 페어링 토큰을 미리 캐싱하고, 등록된 첫 번째 채널을 판매처 기본값으로 둡니다.
  useEffect(() => {
    if (!product) return;
    if (!isMobileContext) {
      void warmPcHelperPairToken();
    }
    setLaunchModalOpen(false);
    const reg = WORKSPACE_CHANNELS.filter((ch) => isProductRegisteredOnChannel(product, ch.key));
    const initialOrigin: SoldOriginKey = reg.length > 0 ? reg[0].key : 'bunjang';
    setSoldOrigin(initialOrigin);
    setDeleteTargets(
      new Set(
        effectiveCleanupOnly
          ? reg.map((ch) => ch.key)
          : reg.filter((ch) => ch.key !== initialOrigin).map((ch) => ch.key)
      )
    );
  }, [product?.id, effectiveCleanupOnly, isMobileContext]);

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
  const deletableChannels = effectiveCleanupOnly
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

  const checkedChannelsOrdered = WORKSPACE_CHANNELS.filter((ch) => deleteTargets.has(ch.key));
  const checkedList = checkedChannelsOrdered.map((ch) => ch.key);
  const checkedTargetNames = checkedChannelsOrdered.map((ch) => ch.label).join(' · ');
  const soldOriginMeta =
    SOLD_ORIGIN_OPTIONS.find((opt) => opt.key === soldOrigin) || SOLD_ORIGIN_OPTIONS[2];
  const hasFourMarketDelete = checkedList.some((ch) => ch !== 'gujero' && ch !== 'smartstore');
  const fourMarketDeleteNames = checkedChannelsOrdered
    .filter((ch) => ch.key !== 'gujero' && ch.key !== 'smartstore')
    .map((ch) => ch.label)
    .join(' · ');

  const executeCleanup = async () => {
    if (submitting) return;
    const soldChannelKey: WorkspaceChannelKey | 'other' | undefined = effectiveCleanupOnly
      ? undefined
      : soldOrigin === 'cafe24' || soldOrigin === 'other'
        ? 'other'
        : soldOrigin;

    setSubmitting(true);
    try {
      const res = await apiFetch<SoldCleanupResponse>(
        `/api/products/${product.id}/mark-sold-and-cleanup`,
        {
          method: 'POST',
          body: JSON.stringify({
            salePlatform: effectiveCleanupOnly ? '오픈마켓' : soldOriginMeta.salePlatform,
            soldChannelKey,
            deleteChannels: checkedList,
            fruitsMode: checkedList.includes('fruits') ? fruitsMode : undefined,
            cleanupOnly: effectiveCleanupOnly,
          }),
        }
      );

      const extraNotes: string[] = [];
      if (res.gujeroDeleted) extraNotes.push('구제로 즉시 삭제');
      if (res.smartstoreDeleted) extraNotes.push('스마트스토어 즉시 삭제');
      if (res.queuedDeleteMarkets?.length) {
        const names = res.queuedDeleteMarkets
          .map((m) => WORKSPACE_CHANNELS.find((c) => c.key === m)?.label || m)
          .join('·');
        extraNotes.push(`${names} 삭제 대기열 등록`);
      }
      if (res.skippedChannels?.length) {
        extraNotes.push(`제외 ${res.skippedChannels.length}건`);
      }

      const failedCount = res.failedChannels?.length ?? 0;
      const skippedDetails = (res.skippedDetails || []).filter(Boolean);

      // 일부라도 실패·제외가 발생하면 초록 성공으로 덮지 않고 정확한 원인을 경고합니다.
      if (failedCount > 0) {
        toast.error(
          '일부 마켓 삭제에 실패했습니다',
          skippedDetails.join(' / ') || res.message
        );
      } else if (skippedDetails.length > 0) {
        toast.info(
          effectiveCleanupOnly ? '타 마켓 삭제 일부 제외' : '판매완료 처리 (일부 마켓 제외)',
          skippedDetails.join(' / ')
        );
      } else {
        toast.success(
          effectiveCleanupOnly ? '타 마켓 잔여 삭제 요청 완료' : '판매완료 및 마켓 정리 완료',
          res.message || extraNotes.join(' / ')
        );
      }
      onCompleted();
      onClose();
    } catch (err: any) {
      toast.error(effectiveCleanupOnly ? '타 마켓 삭제 실패' : '판매완료 처리 실패', err?.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (effectiveCleanupOnly && checkedList.length === 0) {
      toast.info('삭제할 마켓을 1곳 이상 선택해 주세요.');
      return;
    }

    // PC 환경에서만 오프라인 PC 헬퍼 자동 실행 프로토콜을 발사합니다.
    // 모바일 브라우저에서는 Windows 프로토콜을 실행할 수 없으므로 즉시 삭제 대기열에 예약합니다.
    if (!isMobileContext && hasFourMarketDelete && !helperConnected) {
      launchPcHelperSync();
      setLaunchModalOpen(true);
      return;
    }

    await executeCleanup();
  };

  const primaryCtaLabel = submitting
    ? '처리 중...'
    : effectiveCleanupOnly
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
        className="bg-white text-slate-900 w-full max-w-lg rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 헤더 */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-slate-900 truncate">
              {effectiveCleanupOnly ? '판매완료 상품 — 타 마켓 잔여 삭제' : '판매완료 처리 · 타 마켓 정리'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              {effectiveCleanupOnly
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
          {!effectiveCleanupOnly && (
            <div className="space-y-2">
              <div className="text-xs font-extrabold text-slate-800">어디서 판매되었나요?</div>
              <div className="grid grid-cols-4 gap-1.5 sm:flex sm:flex-wrap">
                {SOLD_ORIGIN_OPTIONS.map((opt) => {
                  const isSelected = soldOrigin === opt.key;
                  const isReg =
                    opt.key !== 'cafe24' &&
                    opt.key !== 'other' &&
                    registeredKeySet.has(opt.key);
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      title={isReg ? `${opt.label} (등록됨)` : opt.label}
                      onClick={() => handleSelectSoldOrigin(opt.key)}
                      className={`relative flex flex-col items-center justify-center gap-1 py-2 px-1 min-h-[52px] min-w-0 sm:inline-flex sm:flex-row sm:gap-1.5 sm:py-0 sm:px-2.5 sm:min-h-0 sm:h-8 rounded-lg text-[11px] sm:text-xs font-bold leading-none whitespace-nowrap shrink-0 border transition cursor-pointer ${
                        isSelected
                          ? 'bg-slate-900 border-slate-900 text-white'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                      }`}
                    >
                      {opt.logoKey ? (
                        <MarketLogo market={opt.logoKey} size="xs" dimmed={!isSelected} />
                      ) : (
                        <Store
                          className={`w-4 h-4 shrink-0 ${
                            isSelected ? 'text-slate-300' : 'text-slate-400'
                          }`}
                        />
                      )}
                      <span className="truncate max-w-full">{opt.shortLabel}</span>
                      {isReg && (
                        <span
                          className={`absolute top-1 right-1 sm:static w-1.5 h-1.5 rounded-full shrink-0 ${
                            isSelected ? 'bg-emerald-400' : 'bg-emerald-500'
                          }`}
                        />
                      )}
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
                  const isSoldOrigin = !effectiveCleanupOnly && ch.key === soldOrigin;
                  const checked = deleteTargets.has(ch.key);
                  if (isSoldOrigin) {
                    return (
                      <div
                        key={ch.key}
                        className="px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-2 opacity-75"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <MarketLogo market={ch.key} size="sm" />
                          <span className="text-xs font-bold text-slate-600 truncate">
                            {ch.label}
                          </span>
                        </div>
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
                      className={`min-h-10 px-3 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition cursor-pointer ${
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
                        <MarketLogo market={ch.key} size="sm" dimmed={!checked} />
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
                  {isMobileContext
                    ? '현재 PC 헬퍼가 오프라인입니다. 완료 버튼을 누르면 삭제 대기열에 즉시 예약되며, PC 헬퍼가 켜질 때 타 마켓 게시물이 자동으로 삭제됩니다.'
                    : '현재 PC 헬퍼가 오프라인입니다. 버튼을 누르면 PC 헬퍼 자동 실행을 먼저 시도하며, 미설치 시 설치 페이지로 안내합니다.'}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* 최종 실행 전 확인 요약 스트립 (푸터 버튼 바로 위) */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 text-xs space-y-1.5 shrink-0">
          {!effectiveCleanupOnly && (
            <div className="flex items-start gap-2 text-slate-700 leading-snug">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <span className="font-bold text-slate-500">유지(판매처): </span>
                <span className="font-extrabold text-slate-900">{soldOriginMeta.label}</span>
              </div>
            </div>
          )}
          <div className="flex items-start gap-2 leading-snug">
            <Trash2
              className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                checkedList.length > 0 ? 'text-rose-600' : 'text-slate-400'
              }`}
            />
            <div className="min-w-0">
              {checkedList.length > 0 ? (
                <>
                  <span className="font-bold text-rose-700 tabular-nums">
                    자동 삭제 예정 ({checkedList.length}곳):{' '}
                  </span>
                  <span className="font-extrabold text-rose-900">{checkedTargetNames}</span>
                </>
              ) : (
                <span className="font-semibold text-slate-500">
                  {effectiveCleanupOnly
                    ? '삭제할 마켓을 1곳 이상 선택해 주세요.'
                    : '삭제할 타 마켓 없음 — 구제핏 판매완료만 기록됩니다'}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 푸터 */}
        <div className="px-4 sm:px-5 py-3.5 border-t border-slate-100 bg-white flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="h-10 px-3.5 sm:px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-55 text-xs font-bold text-slate-700 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            취소
          </button>
          <button
            type="button"
            disabled={submitting || (effectiveCleanupOnly && checkedList.length === 0)}
            onClick={() => void handleSubmit()}
            className="h-10 px-3.5 sm:px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-55 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            {submitting ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : effectiveCleanupOnly ? (
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{primaryCtaLabel}</span>
          </button>
        </div>
      </div>
      </div>

      {!isMobileContext && (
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
      )}
    </>
  );
}
