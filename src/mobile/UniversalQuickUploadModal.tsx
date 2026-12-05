import { useEffect, useState } from 'react';
import {
  Copy,
  Download,
  Check,
  X,
  CheckSquare,
  FileText,
  Ruler,
  Hash,
  Globe,
} from 'lucide-react';
import { getAuthToken } from '../lib/api';
import { formatMarketTitleWithCode } from '../../shared/priceUtils';
import type { ProductItem } from '../../shared/types';
import { useToast } from '../components/ToastContext';
import {
  MarketLogo,
  MARKET_LOGO_META,
  type MarketLogoKey,
} from '../components/MarketLogo';

interface UniversalQuickUploadModalProps {
  product: ProductItem | null;
  onClose: () => void;
}

type MobilePresetPlatform =
  | 'universal'
  | 'daangn'
  | 'bunjang'
  | 'joongna'
  | 'fruits'
  | 'charan'
  | 'instagram';

const PLATFORM_PRESETS: Array<{
  key: MobilePresetPlatform;
  label: string;
  maxTitleLen: number;
}> = [
  { key: 'universal', label: '범용', maxTitleLen: 50 },
  { key: 'daangn', label: '당근', maxTitleLen: 40 },
  { key: 'bunjang', label: '번개장터', maxTitleLen: 40 },
  { key: 'joongna', label: '중고나라', maxTitleLen: 40 },
  { key: 'fruits', label: '후르츠', maxTitleLen: 60 },
  { key: 'charan', label: '차란', maxTitleLen: 50 },
  { key: 'instagram', label: '인스타', maxTitleLen: 60 },
];

interface PreparedPhotoFile {
  idx: number;
  label: string;
  previewUrl: string;
  fileObj: File | null;
  blobUrl: string;
}

/**
 * 당근 등 수동 등록용 실측 + 번호 텍스트를 조합합니다.
 * - 제품번호는 폴더와 무관한 계정 통합 순번(seqNum)으로 고정합니다.
 *   (관리품번은 폴더 이동 시 재발급될 수 있어, 고객 문의용 번호는 바뀌지 않는 순번이 안전하기 때문)
 * - 관리품번(실물 택 번호)은 값이 있을 때만 다음 줄에 덧붙입니다.
 */
function buildMeasurementWithCodeText(
  realSize: string,
  seqNum: number | string,
  productCode: string | undefined | null
): string {
  const realParts = String(realSize || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const warehouseCode = String(productCode || '').trim();
  const codeLines = [`제품번호 : ${seqNum}`];
  if (warehouseCode) codeLines.push(`관리품번 : ${warehouseCode}`);

  const sizeLines =
    realParts.length >= 2
      ? ['실측사이즈', `가슴(허리)단면 : ${realParts[0]}cm`, `총장 : ${realParts[1]}cm`]
      : realParts.length === 1
        ? [`실측사이즈 : ${realParts[0]}`]
        : [];
  return [...sizeLines, ...codeLines].join('\n');
}

// iOS Safari는 <a download>만으로 사진 앱에 자동 저장되지 않으므로 OS 공유 시트('이미지 저장') 경로를 분기합니다.
const isIosDevice = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// Android / PC에서는 공유 시트를 띄우지 않고 다운로드 폴더(갤러리)로 즉시 저장합니다.
const triggerDirectDownload = (href: string, filename: string) => {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
};

/**
 * [src/mobile/UniversalQuickUploadModal.tsx]
 * 스마트폰 수동 등록 전용 '톡톡 사진 저장 · 텍스트 복사' 허브
 *
 * 왜 모달이 열리자마자 백그라운드에서 Blob/File 객체를 미리 빌드하는가:
 * - Android/PC에서는 개별 썸네일 터치 즉시 네트워크 지연 없이 폰 갤러리로 바로 저장하기 위함이며,
 * - iOS에서는 사용자 터치 직후 0ms 내에 `navigator.share({ files })`를 호출해야 OS 사진 저장 시트가 차단되지 않기 때문입니다.
 */
export function UniversalQuickUploadModal({
  product,
  onClose,
}: UniversalQuickUploadModalProps) {
  const toast = useToast();
  const [preset, setPreset] = useState<MobilePresetPlatform>('universal');
  const [reverseOrderForGallery, setReverseOrderForGallery] = useState(true);
  const [savedIndices, setSavedIndices] = useState<Set<number>>(new Set());
  const [copiedKeys, setCopiedKeys] = useState<Set<string>>(new Set());
  const [preparedFiles, setPreparedFiles] = useState<PreparedPhotoFile[]>([]);
  const [isPreloading, setIsPreloading] = useState(false);

  useEffect(() => {
    if (!product) return;
    setSavedIndices(new Set());
    setCopiedKeys(new Set());
    setPreparedFiles([]);
    setIsPreloading(true);

    const token = getAuthToken();
    const safeCode = (product.productCode || '').trim() || String(product.seqNum || product.id);
    let cancelled = false;
    const createdBlobUrls: string[] = [];

    Promise.all(
      product.images.map(async (im, idx) => {
        try {
          const proxyUrl = `/api/products/${product.id}/image-proxy/${idx}?token=${encodeURIComponent(
            token
          )}`;
          const res = await fetch(proxyUrl);
          if (!res.ok) throw new Error('이미지 로드 실패');
          const blob = await res.blob();
          const blobUrl = URL.createObjectURL(blob);
          createdBlobUrls.push(blobUrl);
          const fname = `gujefit_${safeCode}_${String(idx + 1).padStart(2, '0')}.jpg`;
          const fileObj = new File([blob], fname, { type: blob.type || 'image/jpeg' });
          return {
            idx,
            label: im.label || `#${idx + 1}`,
            previewUrl: im.url,
            fileObj,
            blobUrl,
          };
        } catch {
          return {
            idx,
            label: im.label || `#${idx + 1}`,
            previewUrl: im.url,
            fileObj: null,
            blobUrl: '',
          };
        }
      })
    ).then((list) => {
      if (!cancelled) {
        setPreparedFiles(list);
        setIsPreloading(false);
      }
    });

    return () => {
      cancelled = true;
      createdBlobUrls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [product]);

  if (!product) return null;

  const activePresetInfo =
    PLATFORM_PRESETS.find((p) => p.key === preset) || PLATFORM_PRESETS[0];

  const explicitWarehouseCode = (product.productCode || '').trim();
  const safeCode = explicitWarehouseCode || String(product.seqNum || product.id);
  const includeCodeInTitle = product.includeCodeInTitle !== false;
  // 마켓 제목에는 사용자가 명시 입력한 관리품번과 표기 ON 상태일 때만 (No-관리품번)을 부착합니다.
  const formattedTitle =
    includeCodeInTitle && explicitWarehouseCode
      ? formatMarketTitleWithCode(
          product.productName,
          explicitWarehouseCode,
          activePresetInfo.maxTitleLen
        )
      : product.productName;

  const unifiedSeqNum = product.seqNum || product.id;
  const measurementText = buildMeasurementWithCodeText(
    product.realSize,
    unifiedSeqNum,
    explicitWarehouseCode
  );
  const measurementCopyLabel = explicitWarehouseCode
    ? '실측 · 제품번호 · 관리품번'
    : '실측 · 제품번호';

  const bodyText =
    preset === 'instagram'
      ? `${product.snsCaption || product.shortDescription || product.marketDescription}\n\n${product.hashtags}`.trim()
      : `${product.marketDescription}\n\n${product.hashtags}`.trim();

  const buildPhotoFilename = (idx: number) =>
    `gujefit_${safeCode}_${String(idx + 1).padStart(2, '0')}.jpg`;

  const buildDownloadProxyUrl = (idx: number) =>
    `/api/products/${product.id}/image-proxy/${idx}?download=1&token=${encodeURIComponent(
      getAuthToken()
    )}`;

  const markSaved = (indices: number[]) => {
    setSavedIndices((prev) => {
      const next = new Set(prev);
      indices.forEach((i) => next.add(i));
      return next;
    });
  };

  const copyText = async (key: string, label: string, text: string) => {
    if (!text.trim()) {
      toast.info(`${label} 내용이 비어 있습니다.`);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedKeys((prev) => new Set(prev).add(key));
    toast.success(`[${label}] 복사 완료`);
  };

  // 썸네일 1장 톡 누르면 즉시 폰 저장 (Android/PC: 팝업 없는 다운로드, iOS: 0ms 사진 저장 시트)
  const handleSaveSinglePhoto = async (idx: number) => {
    const fname = buildPhotoFilename(idx);
    const prepared = preparedFiles.find((p) => p.idx === idx);
    const directHref = prepared?.blobUrl || buildDownloadProxyUrl(idx);

    if (isIosDevice()) {
      const nav = navigator as Navigator & {
        canShare?: (data: { files: File[] }) => boolean;
      };
      if (
        prepared?.fileObj &&
        typeof nav.share === 'function' &&
        (!nav.canShare || nav.canShare({ files: [prepared.fileObj] }))
      ) {
        try {
          await nav.share({ files: [prepared.fileObj] });
          markSaved([idx]);
          toast.success('사진 저장 시트를 열었습니다');
          return;
        } catch (err: any) {
          if (String(err?.name || '').includes('Abort')) return;
        }
      }
    }

    triggerDirectDownload(directHref, fname);
    markSaved([idx]);
    toast.success(`#${idx + 1} 사진 저장됨`);
  };

  // 전체 사진 한 번에 저장 (iOS: OS 사진첩 일괄 시트, Android/PC: 260ms 간격 순차 갤러리 직행)
  const handleSaveAllPhotos = async () => {
    const total = product.images.length;
    if (total === 0) {
      toast.info('저장할 사진이 없습니다.');
      return;
    }

    const baseIndices = product.images.map((_, i) => i);
    const orderedIndices = reverseOrderForGallery ? [...baseIndices].reverse() : baseIndices;

    if (isIosDevice()) {
      const allValidFiles = orderedIndices
        .map((idx) => preparedFiles.find((p) => p.idx === idx)?.fileObj)
        .filter((f): f is File => Boolean(f));
      const nav = navigator as Navigator & {
        canShare?: (data: { files: File[] }) => boolean;
      };
      if (
        allValidFiles.length > 0 &&
        typeof nav.share === 'function' &&
        (!nav.canShare || nav.canShare({ files: allValidFiles }))
      ) {
        try {
          await nav.share({ files: allValidFiles });
          markSaved(baseIndices);
          toast.success(`사진 ${allValidFiles.length}장 저장 시트를 열었습니다`);
          return;
        } catch (err: any) {
          if (String(err?.name || '').includes('Abort')) return;
        }
      }
    }

    orderedIndices.forEach((idx, i) => {
      const prepared = preparedFiles.find((p) => p.idx === idx);
      const href = prepared?.blobUrl || buildDownloadProxyUrl(idx);
      const fname = buildPhotoFilename(idx);
      setTimeout(() => {
        triggerDirectDownload(href, fname);
      }, i * 260);
    });
    markSaved(baseIndices);
    toast.success(`전체 ${total}장 저장을 시작했습니다`);
  };

  const iosWaitingPreload = isPreloading && isIosDevice();

  return (
    <div
      className="fixed inset-0 z-[60] bg-slate-950/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={function (e) {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-slate-900 text-slate-100 border-t sm:border border-slate-700 rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-4 sm:p-5 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pb-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] font-bold text-emerald-400 tabular-nums">
              #{safeCode} · 사진 저장 · 텍스트 복사
            </div>
            <h3 className="text-base font-extrabold text-white line-clamp-1">
              {product.productName}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="min-w-10 min-h-10 flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-white shrink-0 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 플랫폼별 제목 글자수·문구 양식 선택 (7개 균등 1줄, 가로 스크롤 제거) */}
        <div
          role="radiogroup"
          aria-label="판매 마켓 양식 선택"
          className="grid grid-cols-7 gap-1"
        >
          {PLATFORM_PRESETS.map((p) => {
            const active = preset === p.key;
            const marketKey: MarketLogoKey | null = p.key === 'universal' ? null : p.key;
            const fullTitle = marketKey ? MARKET_LOGO_META[marketKey].label : '범용';
            const microLabel = marketKey ? MARKET_LOGO_META[marketKey].microLabel : '범용';
            return (
              <button
                key={p.key}
                type="button"
                role="radio"
                aria-checked={active}
                title={fullTitle}
                onClick={() => setPreset(p.key)}
                className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 min-h-[48px] min-w-0 rounded-lg border transition-colors cursor-pointer ${
                  active
                    ? 'bg-slate-800 border-emerald-500 text-emerald-300'
                    : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
                }`}
              >
                {marketKey ? (
                  <MarketLogo market={marketKey} size="sm" dimmed={!active} />
                ) : (
                  <span
                    className={`w-5 h-5 rounded-[5px] inline-flex items-center justify-center shrink-0 border ${
                      active
                        ? 'bg-slate-700 border-emerald-500/60 text-emerald-300'
                        : 'bg-slate-900 border-slate-700 text-slate-400'
                    }`}
                  >
                    <Globe className="w-3.5 h-3.5" />
                  </span>
                )}
                <span className="text-[10px] font-bold leading-none truncate max-w-full">
                  {microLabel}
                </span>
              </button>
            );
          })}
        </div>

        {/* 1단계: 톡톡 개별 사진 저장 & 전체 한 번에 저장 */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-800/80 border border-slate-700 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-white tabular-nums truncate">
              1. 사진 저장 ({savedIndices.size}/{product.images.length})
            </span>
            <label className="min-h-8 flex items-center gap-1.5 text-[11px] text-emerald-300 font-bold whitespace-nowrap shrink-0 cursor-pointer">
              <input
                type="checkbox"
                checked={reverseOrderForGallery}
                onChange={(e) => setReverseOrderForGallery(e.target.checked)}
                className="w-4 h-4 accent-emerald-500"
              />
              <span>역순 저장(대표순)</span>
            </label>
          </div>

          <p className="text-[11px] text-slate-300 leading-snug">
            사진을 누르면 기기에 바로 저장됩니다.
          </p>

          <div className="grid grid-cols-3 gap-2.5">
            {product.images.map((im, idx) => {
              const isSaved = savedIndices.has(idx);
              return (
                <button
                  key={im.id || idx}
                  type="button"
                  onClick={() => void handleSaveSinglePhoto(idx)}
                  aria-label={`${idx === 0 ? '대표' : `${idx + 1}번`} 사진 저장`}
                  className={`relative aspect-[3/4] rounded-xl overflow-hidden border-2 bg-slate-900 active:scale-[0.98] transition cursor-pointer ${
                    isSaved
                      ? 'border-emerald-500'
                      : 'border-slate-700 hover:border-slate-500'
                  }`}
                >
                  <img src={im.url} alt={im.label || `사진 ${idx + 1}`} className="w-full h-full object-cover" />
                  <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-slate-950/80 text-[9px] font-bold text-white tabular-nums">
                    {idx === 0 ? '대표' : `#${idx + 1}`}
                  </span>
                  {isSaved && (
                    <span className="absolute top-1 right-1 px-1 py-0.5 rounded bg-emerald-600 text-[9px] font-bold text-white inline-flex items-center gap-0.5">
                      <Check className="w-2.5 h-2.5 shrink-0" />
                      <span>저장됨</span>
                    </span>
                  )}
                  <span className="absolute inset-x-0 bottom-0 py-1 px-1.5 bg-slate-950/75 text-[10px] font-bold text-slate-100 flex items-center justify-center gap-1">
                    <Download className="w-3 h-3 text-emerald-400 shrink-0" />
                    <span>{isSaved ? '다시 저장' : '톡 저장'}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={iosWaitingPreload || product.images.length === 0}
            onClick={() => void handleSaveAllPhotos()}
            className="w-full min-h-11 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-extrabold flex items-center justify-center gap-2 shadow-2xs whitespace-nowrap tabular-nums transition cursor-pointer"
          >
            {iosWaitingPreload ? (
              <span>고화질 사진 준비 중...</span>
            ) : (
              <>
                <Download className="w-4 h-4 shrink-0" />
                <span>전체 {product.images.length}장 한 번에 저장</span>
              </>
            )}
          </button>
        </div>

        {/* 2단계: 항목별 원터치 복사 패드 */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-800/80 border border-slate-700 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-white inline-flex items-center gap-1.5 min-w-0">
              <span className="shrink-0">2. 항목별 복사</span>
              {preset !== 'universal' && (
                <MarketLogo market={preset} size="2xs" />
              )}
              <span className="text-slate-400 font-bold truncate">
                {activePresetInfo.label}
              </span>
            </span>
            {copiedKeys.size > 0 && (
              <span className="text-[11px] font-bold text-emerald-400 whitespace-nowrap shrink-0 tabular-nums">
                {copiedKeys.size}개 복사됨
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void copyText('title', '제목', formattedTitle)}
              className={`min-w-0 min-h-11 py-2.5 px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap border transition cursor-pointer ${
                copiedKeys.has('title')
                  ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                  : 'bg-slate-700 hover:bg-slate-600 border-transparent text-slate-100'
              }`}
            >
              {copiedKeys.has('title') ? (
                <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              )}
              <span className="truncate">{copiedKeys.has('title') ? '제목 복사됨' : '제목 복사'}</span>
            </button>
            <button
              type="button"
              onClick={() => void copyText('price', '판매가격', String(product.salePrice || ''))}
              className={`min-w-0 min-h-11 py-2.5 px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap tabular-nums border transition cursor-pointer ${
                copiedKeys.has('price')
                  ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                  : 'bg-slate-700 hover:bg-slate-600 border-transparent text-slate-100'
              }`}
            >
              {copiedKeys.has('price') ? (
                <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              )}
              <span className="truncate">
                {copiedKeys.has('price')
                  ? '가격 복사됨'
                  : `가격 ${(product.salePrice || 0).toLocaleString()}원`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void copyText('body', '상세본문', bodyText)}
              className={`min-w-0 min-h-11 py-2.5 px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap border transition cursor-pointer ${
                copiedKeys.has('body')
                  ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                  : 'bg-slate-700 hover:bg-slate-600 border-transparent text-slate-100'
              }`}
            >
              {copiedKeys.has('body') ? (
                <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <FileText className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              )}
              <span className="truncate">{copiedKeys.has('body') ? '본문 복사됨' : '본문 복사'}</span>
            </button>
            <button
              type="button"
              onClick={() => void copyText('size', measurementCopyLabel, measurementText)}
              className={`min-w-0 min-h-11 py-2.5 px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap tabular-nums border transition cursor-pointer ${
                copiedKeys.has('size')
                  ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                  : 'bg-slate-700 hover:bg-slate-600 border-transparent text-slate-100'
              }`}
            >
              {copiedKeys.has('size') ? (
                <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <Ruler className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              )}
              <span className="truncate">
                {copiedKeys.has('size') ? '실측 복사됨' : `실측·#${unifiedSeqNum}`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void copyText('tags', '해시태그', product.hashtags)}
              className={`min-w-0 min-h-11 py-2.5 px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap border transition cursor-pointer ${
                copiedKeys.has('tags')
                  ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                  : 'bg-slate-700 hover:bg-slate-600 border-transparent text-slate-100'
              }`}
            >
              {copiedKeys.has('tags') ? (
                <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <Hash className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              )}
              <span className="truncate">{copiedKeys.has('tags') ? '태그 복사됨' : '해시태그'}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void copyText(
                  'en',
                  '영문 제목+설명',
                  `${product.nameEN}\n\n${product.descEN}`.trim()
                )
              }
              className={`min-w-0 min-h-11 py-2.5 px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap border transition cursor-pointer ${
                copiedKeys.has('en')
                  ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                  : 'bg-slate-700 hover:bg-slate-600 border-transparent text-slate-100'
              }`}
            >
              {copiedKeys.has('en') ? (
                <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <Globe className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              )}
              <span className="truncate">{copiedKeys.has('en') ? '영문 복사됨' : '영문 설명'}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              void copyText(
                'all',
                '통합 글쓰기 묶음',
                `${formattedTitle}\n판매가: ${(product.salePrice || 0).toLocaleString()}원\n\n${bodyText}`
              )
            }
            className={`w-full min-h-11 py-2.5 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
              copiedKeys.has('all')
                ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                : 'border-slate-600 hover:bg-slate-700/60 text-slate-200'
            }`}
          >
            {copiedKeys.has('all') ? (
              <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <CheckSquare className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            )}
            <span>
              {copiedKeys.has('all')
                ? '전체 묶음 복사됨'
                : '전체 복사 (제목·가격·본문)'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
