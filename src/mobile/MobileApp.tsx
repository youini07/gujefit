import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Package,
  Download,
  CheckCircle2,
  Upload,
  UserCheck,
  WifiOff,
  RefreshCw,
  Plus,
  ChevronUp,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  compressImageFileToDataUrl,
  isSupportedImageFile,
  removeBackgroundInBrowser,
} from '../lib/imageTools';
import {
  BRAND_NAME,
  type PcHelperStatusResponse,
  type ProductItem,
  type ShippingOrderItem,
  type UserProfile,
} from '../../shared/types';
import { MobileModeSwitch } from '../components/MobileModeSwitch';
import {
  isProductRegisteredOnChannel,
  WORKSPACE_CHANNELS,
} from '../components/WorkspaceChannelBar';
import { MobileShootStage, type DraftShootPhoto } from './MobileShootStage';
import { UniversalQuickUploadModal } from './UniversalQuickUploadModal';
import { AiFittingModal } from '../components/AiFittingModal';
import { SoldCleanupModal } from '../components/SoldCleanupModal';
import { PwaInstallGuideModal } from '../components/PwaInstallGuideModal';
import { usePwaInstall } from '../lib/usePwaInstall';
import { useToast } from '../components/ToastContext';
import { StorageLocationChip, type StorageLocationInfo } from '../components/StorageLocationChip';
import { MarketLogo, MARKET_LOGO_META } from '../components/MarketLogo';

type RecentUploadFilterKey = 'all' | 'none' | 'uploaded' | 'partial';

const MOBILE_CONDITION_OPTIONS = [
  { value: '새상품', label: '새상품' },
  { value: '사용감 없음', label: '사용감 없음' },
  { value: '사용감 적음', label: '사용감 적음' },
  { value: '사용감 많음', label: '사용감 많음' },
] as const;

function countRegisteredChannels(p: ProductItem): number {
  return WORKSPACE_CHANNELS.reduce(
    (acc, ch) => acc + (isProductRegisteredOnChannel(p, ch.key) ? 1 : 0),
    0
  );
}

interface MobileAppProps {
  user: UserProfile;
  products: ProductItem[];
  orders: ShippingOrderItem[];
  analyzingCount: number;
  onRefreshAll: () => void;
  connectionLost?: boolean;
  onRetryConnection?: () => void;
}

export function MobileApp({
  user,
  products,
  analyzingCount,
  onRefreshAll,
  connectionLost = false,
  onRetryConnection,
}: MobileAppProps) {
  const toast = useToast();
  const { isInstalled, isIos, isInAppBrowser, promptInstall } = usePwaInstall();

  const [tab, setTab] = useState<'shoot' | 'recent'>('shoot');
  const [recentUploadFilter, setRecentUploadFilter] = useState<RecentUploadFilterKey>('all');
  const [draftPhotos, setDraftPhotos] = useState<DraftShootPhoto[]>([]);
  const [nukkiDataUrl, setNukkiDataUrl] = useState('');
  const [isRemovingBg, setIsRemovingBg] = useState(false);

  const [productCode, setProductCode] = useState('');
  const [salePrice, setSalePrice] = useState('');
  const [widthCm, setWidthCm] = useState('');
  const [lengthCm, setLengthCm] = useState('');
  const [condition, setCondition] = useState<string>('사용감 적음');
  const [defect, setDefect] = useState('');
  const [defectOpen, setDefectOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [sessionRegisteredCount, setSessionRegisteredCount] = useState(0);
  // 저장 위치 칩이 보여 주는 작업 폴더 (null = 불러오기 실패 → 서버 기본값에 맡김)
  const [storageInfo, setStorageInfo] = useState<StorageLocationInfo | null>(null);
  const [storageRefreshKey, setStorageRefreshKey] = useState(0);

  const [quickUploadItem, setQuickUploadItem] = useState<ProductItem | null>(null);
  const [fittingItem, setFittingItem] = useState<ProductItem | null>(null);
  const [soldModalProduct, setSoldModalProduct] = useState<ProductItem | null>(null);
  const [helperConnected, setHelperConnected] = useState(false);
  const [installGuideOpen, setInstallGuideOpen] = useState(false);

  // 최근 상품 탭 진입 또는 판매완료 정리 모달 오픈 시 PC 헬퍼 연결 상태를 경량 조회합니다.
  useEffect(() => {
    if (tab !== 'recent' && !soldModalProduct) return;
    let cancelled = false;
    apiFetch<PcHelperStatusResponse>('/api/pc-helper/status')
      .then((res) => {
        if (!cancelled) setHelperConnected(Boolean(res?.connected));
      })
      .catch(() => {
        if (!cancelled) setHelperConnected(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, soldModalProduct?.id]);

  const handlePwaInstall = async () => {
    const res = await promptInstall();
    if (res === 'accepted') {
      toast.success('구제핏 모바일 앱이 설치되었습니다.');
    } else if (res === 'guide_required') {
      setInstallGuideOpen(true);
    }
  };

  const handleAddFiles = async (pickedFiles: File[]) => {
    const remainingSlots = Math.max(0, 10 - draftPhotos.length);
    if (remainingSlots === 0) {
      toast.error('사진은 최대 10장까지 첨부할 수 있습니다.');
      return;
    }
    const valid = pickedFiles.filter(isSupportedImageFile).slice(0, remainingSlots);
    if (valid.length === 0) return;

    const compressed: DraftShootPhoto[] = [];
    for (const f of valid) {
      try {
        compressed.push(await compressImageFileToDataUrl(f));
      } catch (err: any) {
        toast.error('사진 변환 실패', err?.message);
      }
    }
    if (compressed.length > 0) {
      setDraftPhotos((prev) => [...prev, ...compressed].slice(0, 10));
    }
  };

  const handleRemovePhoto = (idx: number) => {
    setDraftPhotos((prev) => prev.filter((_, i) => i !== idx));
    // 1번 대표 사진이 삭제되면 기존 1번 기준 누끼 결과도 함께 초기화
    if (idx === 0 && nukkiDataUrl) {
      setNukkiDataUrl('');
    }
  };

  const handleSetMainPhoto = (idx: number) => {
    if (idx <= 0) return;
    setDraftPhotos((prev) => {
      if (idx >= prev.length) return prev;
      const target = prev[idx];
      return [target, ...prev.filter((_, i) => i !== idx)];
    });
    if (nukkiDataUrl) {
      setNukkiDataUrl('');
    }
    toast.success('1번 대표 사진으로 변경되었습니다.');
  };

  const handleMobileNukki = async () => {
    if (draftPhotos.length === 0 || isRemovingBg) return;
    setIsRemovingBg(true);
    try {
      const resUrl = await removeBackgroundInBrowser(draftPhotos[0].dataUrl, '#FFFFFF');
      setNukkiDataUrl(resUrl);
      toast.success('흰배경 대표 사진이 생성되었습니다.');
    } catch (err: any) {
      toast.error('배경제거 실패', err?.message);
    } finally {
      setIsRemovingBg(false);
    }
  };

  const handleMobileRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (draftPhotos.length === 0 || uploading) return;
    setUploading(true);
    try {
      const realSize = [widthCm.trim(), lengthCm.trim()].filter(Boolean).join(',');
      await apiFetch('/api/products', {
        method: 'POST',
        body: JSON.stringify({
          // 화면에 보이던 저장 위치를 명시해, PC에서 작업 폴더를 바꾼 직후에도 이 상품은 확인한 위치로 저장합니다.
          ...(storageInfo ? { folderId: storageInfo.activeFolderId } : {}),
          base64Photos: draftPhotos.map((p, i) => ({
            base64: p.base64,
            mimeType: p.mimeType,
            role: 'original',
            label: `촬영 ${i + 1}`,
          })),
          nukkiDataUrl: nukkiDataUrl || undefined,
          productCode: productCode.trim() || undefined,
          realSize,
          condition,
          defect: defect.trim(),
          salePrice: salePrice.replace(/[^0-9]/g, ''),
          autoGenerateDetailCuts: true,
        }),
      });
      setProductCode('');
      setDraftPhotos([]);
      setNukkiDataUrl('');
      setWidthCm('');
      setLengthCm('');
      setCondition('사용감 적음');
      setSalePrice('');
      setDefect('');
      setDefectOpen(false);
      setSessionRegisteredCount((prev) => prev + 1);
      setStorageRefreshKey((k) => k + 1); // 다음 품번 미리보기 갱신
      toast.success('클라우드 등록 완료. 다음 상품을 촬영하세요.');
      onRefreshAll();
    } catch (err: any) {
      toast.error('등록 실패', err?.message);
    } finally {
      setUploading(false);
    }
  };

  const onsaleItems = useMemo(
    () => products.filter((p) => p.status !== 'sold'),
    [products]
  );

  const recentUploadCounts = useMemo(() => {
    let none = 0;
    let uploaded = 0;
    let partial = 0;
    const totalChannels = WORKSPACE_CHANNELS.length;
    for (const p of onsaleItems) {
      const cnt = countRegisteredChannels(p);
      if (cnt === 0) none += 1;
      else {
        uploaded += 1;
        if (cnt < totalChannels) partial += 1;
      }
    }
    return { all: onsaleItems.length, none, uploaded, partial };
  }, [onsaleItems]);

  const filteredRecentItems = useMemo(() => {
    if (recentUploadFilter === 'all') return onsaleItems;
    const totalChannels = WORKSPACE_CHANNELS.length;
    return onsaleItems.filter((p) => {
      const cnt = countRegisteredChannels(p);
      if (recentUploadFilter === 'none') return cnt === 0;
      if (recentUploadFilter === 'uploaded') return cnt >= 1;
      return cnt >= 1 && cnt < totalChannels;
    });
  }, [onsaleItems, recentUploadFilter]);

  const creditLabel = user.role === 'admin' ? '무제한' : `${user.analysisCredits}`;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 pb-[calc(5.5rem+env(safe-area-inset-bottom))]">
      {/* 상단 촬영모드 헤더 */}
      <header className="sticky top-0 z-30 bg-slate-950/95 backdrop-blur border-b border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-extrabold text-white flex items-center gap-1.5 min-w-0">
            <span className="shrink-0">{BRAND_NAME}</span>
            <span className="text-xs font-semibold text-slate-400 truncate">
              {user.shopName}
            </span>
          </div>
          <div className="text-[11px] text-slate-400 flex items-center gap-1.5 tabular-nums truncate mt-0.5">
            {analyzingCount > 0 && (
              <span className="inline-flex items-center gap-1 text-emerald-400 font-bold shrink-0">
                <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                <span>분석중 {analyzingCount}건</span>
              </span>
            )}
            {analyzingCount > 0 && <span className="text-slate-600 shrink-0">·</span>}
            <span className="truncate">잔여 {creditLabel}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <MobileModeSwitch activeMode="shoot" tone="dark" />
          {!isInstalled && (
            <button
              type="button"
              onClick={() => void handlePwaInstall()}
              className="min-h-10 px-2 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-emerald-300 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>앱 설치</span>
            </button>
          )}
        </div>
      </header>

      {connectionLost && (
        <div
          role="status"
          className="bg-amber-500/15 border-b border-amber-500/30 text-amber-200 px-4 py-1.5 flex items-center justify-between gap-2 text-xs"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <WifiOff className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            <span className="font-semibold leading-snug">
              네트워크 재연결 중... (촬영 중인 사진과 로그인은 유지됩니다)
            </span>
          </div>
          {onRetryConnection && (
            <button
              type="button"
              onClick={onRetryConnection}
              className="min-h-10 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <RefreshCw className="w-3 h-3 shrink-0" />
              <span>재시도</span>
            </button>
          )}
        </div>
      )}

      {/* 탭 1: 연속 촬영 & AI 분석 등록 */}
      {tab === 'shoot' && (
        <form onSubmit={handleMobileRegister} className="p-3.5 space-y-3.5 max-w-lg mx-auto">
          <StorageLocationChip tone="dark" refreshKey={storageRefreshKey} onChanged={setStorageInfo} />
          {sessionRegisteredCount > 0 && (
            <div className="px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center justify-between gap-2 tabular-nums">
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  이번 촬영 세션 {sessionRegisteredCount}벌 등록 완료
                </span>
              </span>
              <button
                type="button"
                onClick={() => setTab('recent')}
                className="text-[11px] font-extrabold text-emerald-200 underline underline-offset-2 whitespace-nowrap shrink-0 cursor-pointer"
              >
                목록 보기
              </button>
            </div>
          )}

          <MobileShootStage
            photos={draftPhotos}
            nukkiDataUrl={nukkiDataUrl}
            isRemovingBg={isRemovingBg}
            onPickFiles={(files) => void handleAddFiles(files)}
            onRemovePhoto={handleRemovePhoto}
            onSetMainPhoto={handleSetMainPhoto}
            onGenerateNukki={() => void handleMobileNukki()}
            onClearNukki={() => setNukkiDataUrl('')}
          />

          {/* 초고속 필수 입력 패널 */}
          <div className="rounded-2xl bg-slate-900 border border-slate-800 p-3.5 space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={productCode}
                onChange={(e) => setProductCode(e.target.value)}
                placeholder={storageInfo?.nextCode ? `비우면 자동 발급 · ${storageInfo.nextCode}` : '관리품번 (예: A-12)'}
                maxLength={60}
                className="min-w-0 min-h-11 px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-500 transition"
              />
              <input
                type="text"
                inputMode="numeric"
                value={salePrice}
                onChange={(e) => setSalePrice(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="판매가(원)"
                className="min-w-0 min-h-11 px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white placeholder:text-slate-500 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-500 transition"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                inputMode="decimal"
                value={widthCm}
                onChange={(e) => setWidthCm(e.target.value.replace(/[^0-9.]/g, ''))}
                placeholder="단면(cm)"
                className="min-w-0 min-h-11 px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white placeholder:text-slate-500 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-500 transition"
              />
              <input
                type="text"
                inputMode="decimal"
                value={lengthCm}
                onChange={(e) => setLengthCm(e.target.value.replace(/[^0-9.]/g, ''))}
                placeholder="총장(cm)"
                className="min-w-0 min-h-11 px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white placeholder:text-slate-500 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-500 transition"
              />
            </div>

            {/* 제품상태 4종 원터치 세그먼트 (ProductEditDrawer와 동일 기준) */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-bold text-slate-400">제품상태</div>
              <div
                role="radiogroup"
                aria-label="제품상태 선택"
                className="grid grid-cols-4 gap-1.5"
              >
                {MOBILE_CONDITION_OPTIONS.map((opt) => {
                  const active = condition === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setCondition(opt.value)}
                      className={`min-w-0 min-h-10 px-1 rounded-xl border text-[11px] font-bold tracking-tight whitespace-nowrap shrink-0 transition cursor-pointer ${
                        active
                          ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-300'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 접이식 하자 메모 */}
            {defectOpen || defect.length > 0 ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={defect}
                  onChange={(e) => setDefect(e.target.value)}
                  placeholder="하자 메모 (예: 왼쪽 소매 미세 오염)"
                  className="flex-1 min-w-0 min-h-11 px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-500 transition"
                />
                {defect.length === 0 && (
                  <button
                    type="button"
                    onClick={() => setDefectOpen(false)}
                    aria-label="하자 메모 접기"
                    className="min-h-11 min-w-10 px-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 inline-flex items-center justify-center shrink-0 transition cursor-pointer"
                  >
                    <ChevronUp className="w-4 h-4" />
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setDefectOpen(true)}
                className="w-full min-h-10 px-3 py-2 rounded-xl bg-slate-950/60 hover:bg-slate-800 border border-dashed border-slate-800 text-slate-400 hover:text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span>하자 메모 추가</span>
              </button>
            )}
          </div>

          {/* 고정 감각의 대형 등록 CTA */}
          <div className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-20 pt-1">
            <button
              type="submit"
              disabled={draftPhotos.length === 0 || uploading}
              className="w-full min-h-12 py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-extrabold text-sm flex items-center justify-center gap-2 shadow-xs whitespace-nowrap tabular-nums transition cursor-pointer"
            >
              <Upload className="w-4 h-4 shrink-0" />
              <span>{uploading ? '등록 중...' : `AI 분석 등록 (${draftPhotos.length}장)`}</span>
            </button>
          </div>
        </form>
      )}

      {/* 탭 2: 최근 상품 · 저장 */}
      {tab === 'recent' && (
        <div className="p-3.5 space-y-3 max-w-lg mx-auto">
          <div className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-[11px] text-slate-400 leading-snug">
            상세 편집 · 6대 마켓 업로드 · 배송 관리는 상단 [스튜디오]에서 이용하세요.
          </div>

          {/* 6대 채널 업로드 여부 4단 필터 */}
          <div
            role="tablist"
            aria-label="업로드 상태 필터"
            className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-900 border border-slate-800"
          >
            {(
              [
                { key: 'all', label: '전체', count: recentUploadCounts.all },
                { key: 'none', label: '미등록', count: recentUploadCounts.none },
                { key: 'uploaded', label: '등록됨', count: recentUploadCounts.uploaded },
                { key: 'partial', label: '일부누락', count: recentUploadCounts.partial },
              ] as const
            ).map((opt) => {
              const active = recentUploadFilter === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setRecentUploadFilter(opt.key)}
                  className={`min-h-10 px-1 rounded-lg text-[11px] font-bold flex flex-col items-center justify-center leading-tight whitespace-nowrap tabular-nums transition cursor-pointer ${
                    active
                      ? 'bg-white text-slate-950'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
                  }`}
                >
                  <span>{opt.label}</span>
                  <span
                    className={`text-[10px] font-extrabold mt-0.5 ${
                      active ? 'text-emerald-700' : 'text-slate-500'
                    }`}
                  >
                    {opt.count}
                  </span>
                </button>
              );
            })}
          </div>

          {onsaleItems.length === 0 ? (
            <div className="p-10 rounded-2xl bg-slate-900 border border-slate-800 text-center">
              <Package className="w-8 h-8 text-slate-600 mx-auto mb-2" />
              <div className="text-sm font-bold text-slate-200">등록된 판매중 상품이 없습니다</div>
              <p className="text-xs text-slate-500 mt-1">
                [연속 촬영] 탭에서 사진을 올려 상품을 추가하세요.
              </p>
            </div>
          ) : filteredRecentItems.length === 0 ? (
            <div className="p-8 rounded-2xl bg-slate-900 border border-slate-800 text-center space-y-2.5">
              <div className="text-sm font-bold text-slate-200">
                해당 업로드 상태의 상품이 없습니다
              </div>
              <button
                type="button"
                onClick={() => setRecentUploadFilter('all')}
                className="min-h-10 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 transition cursor-pointer"
              >
                전체 보기 ({recentUploadCounts.all})
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredRecentItems.map((p) => {
                const isAnalyzing = p.analysisStatus === 'analyzing';
                const isFailed = p.analysisStatus === 'failed';
                const regCount = countRegisteredChannels(p);
                const totalChannels = WORKSPACE_CHANNELS.length;
                const channelBadgeCls =
                  regCount === 0
                    ? 'bg-slate-800 border-slate-700 text-slate-400'
                    : regCount >= totalChannels
                      ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                      : 'bg-amber-500/15 border-amber-500/30 text-amber-300';
                return (
                  <div
                    key={p.id}
                    className="p-3.5 rounded-2xl bg-slate-900 border border-slate-800 flex gap-3"
                  >
                    <div className="w-20 h-28 rounded-xl overflow-hidden bg-slate-800 border border-slate-800 shrink-0 relative self-start">
                      {p.thumbnailUrl && (
                        <img src={p.thumbnailUrl} alt="" className="w-full h-full object-cover" />
                      )}
                    </div>

                    <div className="flex-1 min-w-0 flex flex-col justify-between">
                      <div>
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="text-[11px] text-slate-300 font-bold truncate tabular-nums">
                            #{p.seqNum}
                            {p.productCode?.trim() ? ` · ${p.productCode.trim()}` : ''} ·{' '}
                            {p.brand || 'VINTAGE'} · {p.size || 'FREE'}
                          </div>
                          {isAnalyzing ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-bold whitespace-nowrap shrink-0">
                              <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                              <span>분석중</span>
                            </span>
                          ) : isFailed ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[10px] font-bold whitespace-nowrap shrink-0">
                              <AlertCircle className="w-2.5 h-2.5 shrink-0" />
                              <span>분석실패</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-slate-300 text-[10px] font-bold whitespace-nowrap shrink-0">
                              분석완료
                            </span>
                          )}
                        </div>

                        <div className="text-sm font-bold text-white line-clamp-1 mt-1">
                          {p.productName || (isAnalyzing ? 'AI 분석 중...' : '상품명 미입력')}
                        </div>

                        <div className="text-xs font-extrabold text-slate-300 tabular-nums truncate mt-0.5">
                          {p.salePrice > 0 ? `${p.salePrice.toLocaleString()}원` : '가격 미입력'}
                        </div>

                        {/* 6대 지원 마켓 미니 로고 스트립 (가로 스크롤 없이 1줄 고정 표시) */}
                        <div
                          className="flex items-center justify-between gap-1.5 mt-1.5"
                          aria-label={`6대 마켓 등록 현황 ${regCount}/${totalChannels}`}
                        >
                          <div className="flex items-center gap-1 min-w-0">
                            {WORKSPACE_CHANNELS.map((ch) => {
                              const registered = isProductRegisteredOnChannel(p, ch.key);
                              const marketLabel = MARKET_LOGO_META[ch.key].label;
                              return (
                                <span
                                  key={ch.key}
                                  title={`${marketLabel} ${registered ? '등록됨' : '미등록'}`}
                                  className={`inline-flex items-center justify-center p-0.5 rounded-[6px] shrink-0 ${
                                    registered
                                      ? 'bg-emerald-500/15 ring-1 ring-emerald-500/70'
                                      : 'bg-slate-900/60 ring-1 ring-slate-800'
                                  }`}
                                >
                                  <MarketLogo market={ch.key} size="xs" dimmed={!registered} />
                                </span>
                              );
                            })}
                          </div>
                          <span
                            className={`px-1.5 py-0.5 rounded-md border text-[10px] font-bold whitespace-nowrap shrink-0 tabular-nums ${channelBadgeCls}`}
                          >
                            {regCount}/{totalChannels}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 mt-2">
                        <button
                          type="button"
                          onClick={() => setQuickUploadItem(p)}
                          title="당근 사진 저장 · 실측 복사"
                          className="flex-1 min-w-0 min-h-10 py-2 px-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
                        >
                          <MarketLogo market="daangn" size="2xs" />
                          <span className="truncate">당근 저장</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setFittingItem(p)}
                          className="min-h-10 py-2 px-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                        >
                          <UserCheck className="w-3.5 h-3.5 shrink-0" />
                          <span>착샷</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSoldModalProduct(p)}
                          aria-label="판매완료 처리"
                          title="판매완료 · 타 마켓 정리"
                          className="min-h-10 min-w-10 py-2 px-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 text-xs font-bold inline-flex items-center justify-center shrink-0 transition cursor-pointer"
                        >
                          <CheckCircle2 className="w-4 h-4 shrink-0" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 하단 2탭 촬영모드 내비게이션 */}
      <nav
        aria-label="촬영모드 하단 탭"
        className="fixed bottom-0 inset-x-0 z-40 bg-slate-900/95 backdrop-blur border-t border-slate-800 grid grid-cols-2 pt-1.5 pb-[calc(0.5rem+env(safe-area-inset-bottom))] px-3 gap-2"
      >
        <button
          type="button"
          onClick={() => setTab('shoot')}
          className={`min-h-12 flex flex-col items-center justify-center gap-1 py-1.5 rounded-xl text-[11px] font-bold whitespace-nowrap transition cursor-pointer ${
            tab === 'shoot' ? 'text-emerald-400 bg-slate-800/70' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Camera className="w-5 h-5 shrink-0" />
          <span>연속 촬영</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('recent')}
          className={`min-h-12 flex flex-col items-center justify-center gap-1 py-1.5 rounded-xl text-[11px] font-bold whitespace-nowrap transition cursor-pointer ${
            tab === 'recent' ? 'text-emerald-400 bg-slate-800/70' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <span className="relative inline-flex items-center justify-center">
            <Package className="w-5 h-5 shrink-0" />
            {analyzingCount > 0 && (
              <span className="absolute -top-1.5 -right-3.5 min-w-4 h-4 px-1 rounded-full bg-emerald-500 text-slate-950 text-[10px] font-extrabold leading-none flex items-center justify-center tabular-nums">
                {analyzingCount}
              </span>
            )}
          </span>
          <span>최근 상품 · 저장</span>
        </button>
      </nav>

      <UniversalQuickUploadModal
        product={
          quickUploadItem
            ? products.find((p) => p.id === quickUploadItem.id) || quickUploadItem
            : null
        }
        onClose={() => setQuickUploadItem(null)}
      />
      <AiFittingModal
        product={fittingItem ? products.find((p) => p.id === fittingItem.id) || fittingItem : null}
        onClose={() => setFittingItem(null)}
        onApplied={() => onRefreshAll()}
      />
      <SoldCleanupModal
        product={
          soldModalProduct
            ? products.find((p) => p.id === soldModalProduct.id) || soldModalProduct
            : null
        }
        cleanupOnly={
          (soldModalProduct
            ? products.find((p) => p.id === soldModalProduct.id) || soldModalProduct
            : null
          )?.status === 'sold'
        }
        helperConnected={helperConnected}
        fruitsMode="web"
        isMobileContext
        onClose={() => setSoldModalProduct(null)}
        onCompleted={() => onRefreshAll()}
      />
      <PwaInstallGuideModal
        isOpen={installGuideOpen}
        isIos={isIos}
        isInAppBrowser={isInAppBrowser}
        onClose={() => setInstallGuideOpen(false)}
      />
    </div>
  );
}
