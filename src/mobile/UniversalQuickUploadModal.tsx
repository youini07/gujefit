import { useEffect, useRef, useState } from 'react';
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
  Share2,
  FolderDown,
  Loader2,
  RotateCcw,
  Layers,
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
  filename: string;
  fileObj: File | null;
  blobUrl: string;
}

type ShareCapableNavigator = Navigator & {
  canShare?: (data: { files: File[] }) => boolean;
};

/**
 * 응답 MIME 타입(누락 시 원본 URL 확장자)에서 저장 파일 확장자와 정규화 MIME을 결정합니다.
 * - AI 착샷(ai_fitting) PNG나 WebP 이미지를 무조건 .jpg로 명명해 확장자-바이너리가 불일치하던 버그를 방지합니다.
 */
function resolveImageFormat(
  mimeType: string | undefined | null,
  fallbackUrl?: string
): { ext: '.png' | '.webp' | '.jpg'; mime: string } {
  const normalized = String(mimeType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (normalized === 'image/png') return { ext: '.png', mime: 'image/png' };
  if (normalized === 'image/webp') return { ext: '.webp', mime: 'image/webp' };
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }

  const cleanUrl = String(fallbackUrl || '')
    .split(/[?#]/)[0]
    .toLowerCase();
  if (cleanUrl.endsWith('.png')) return { ext: '.png', mime: 'image/png' };
  if (cleanUrl.endsWith('.webp')) return { ext: '.webp', mime: 'image/webp' };
  return { ext: '.jpg', mime: 'image/jpeg' };
}

function getExtensionFromMime(
  mimeType: string | undefined | null,
  fallbackUrl?: string
): '.png' | '.webp' | '.jpg' {
  return resolveImageFormat(mimeType, fallbackUrl).ext;
}

function sanitizeFileToken(raw: string): string {
  return (
    String(raw || '')
      .trim()
      .replace(/[\\/:*?"<>|]/g, '_') || 'item'
  );
}

function parseFilenameFromDisposition(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;\r\n]+)/i);
  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ''));
      if (decoded) return decoded;
    } catch {
      // UTF-8 filename* 디코딩 실패 시 아래 일반 filename 파라미터로 폴백
    }
  }
  const plainMatch = disposition.match(/filename="?([^";\r\n]+)"?/i);
  return plainMatch?.[1]?.trim() || fallback;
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

// iOS Safari는 <a download>만으로 사진 앱에 자동 저장되지 않으므로 단일 사진도 OS 공유 시트로 분기합니다.
const isIosDevice = (): boolean =>
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

// PC 데스크톱에서는 Windows 공유창 대신 무손실 ZIP 원클릭 다운로드를 기본 CTA로 제공하기 위해 모바일 터치 기기를 판별합니다.
const isMobileTouchDevice = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile|SamsungBrowser|CriOS|FxiOS/i.test(ua)) return true;
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return true;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(pointer: coarse)').matches && navigator.maxTouchPoints > 0;
  }
  return false;
};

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
 * - 모바일(iOS + Android)에서 사용자 터치 직후 0ms 내에 `navigator.share({ files })`를 호출해야 OS 공유/저장 시트가 차단되지 않으며,
 * - 개별 썸네일 / '다음 1장 저장' 탭 시 네트워크 지연 없이 즉시 저장하기 위함입니다.
 * - 3.5초 폴링으로 부모 `product` 참조만 갱신될 때 `blobUrl`이 폐기되지 않도록 `[productId, imagesSignature]`만 의존성으로 둡니다.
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
  const [preloadDone, setPreloadDone] = useState(0);
  const [isPreloading, setIsPreloading] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);

  const productRef = useRef<ProductItem | null>(product);
  productRef.current = product;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const sequentialTimersRef = useRef<number[]>([]);
  const clearSequentialTimers = () => {
    sequentialTimersRef.current.forEach((id) => window.clearTimeout(id));
    sequentialTimersRef.current = [];
  };

  const productId = product?.id ?? null;
  const imagesSignature = product ? product.images.map((im) => im.url).join('|') : '';

  // 모달 열려 있을 때 Escape 키 닫기 지원
  useEffect(() => {
    if (!productId) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [productId]);

  // 다른 상품으로 전환될 때만 텍스트 복사 기록 초기화
  useEffect(() => {
    setCopiedKeys(new Set());
  }, [productId]);

  // 원본 이미지 프리로드: 상품 ID 또는 이미지 URL 시그니처가 실제 바뀔 때만 실행
  useEffect(() => {
    clearSequentialTimers();
    if (!productId) {
      setSavedIndices(new Set());
      setPreparedFiles([]);
      setPreloadDone(0);
      setIsPreloading(false);
      setDownloadingZip(false);
      return;
    }

    const activeProduct = productRef.current;
    if (!activeProduct) return;

    setSavedIndices(new Set());
    setPreparedFiles([]);
    setPreloadDone(0);

    const imagesSnapshot = activeProduct.images;
    if (imagesSnapshot.length === 0) {
      setIsPreloading(false);
      return;
    }

    setIsPreloading(true);
    const token = getAuthToken();
    const safeFileCode = sanitizeFileToken(
      (activeProduct.productCode || '').trim() || String(activeProduct.seqNum || activeProduct.id)
    );
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    let cancelled = false;
    const createdBlobUrls: string[] = [];

    Promise.all(
      imagesSnapshot.map(async (im, idx) => {
        const fallbackExt = getExtensionFromMime(undefined, im.url);
        const emptyEntry: PreparedPhotoFile = {
          idx,
          label: im.label || `#${idx + 1}`,
          previewUrl: im.url,
          filename: `gujefit_${safeFileCode}_${String(idx + 1).padStart(2, '0')}${fallbackExt}`,
          fileObj: null,
          blobUrl: '',
        };
        try {
          const proxyUrl = `/api/products/${activeProduct.id}/image-proxy/${idx}?token=${encodeURIComponent(token)}`;
          const res = await fetch(proxyUrl, {
            headers,
            credentials: 'same-origin',
            cache: 'no-store',
          });
          if (!res.ok) throw new Error('이미지 로드 실패');
          const rawBlob = await res.blob();
          if (cancelled) return emptyEntry;

          const rawMime = rawBlob.type || res.headers.get('content-type') || '';
          const { ext, mime: resolvedMime } = resolveImageFormat(rawMime, im.url);
          const typedBlob =
            rawBlob.type === resolvedMime ? rawBlob : new Blob([rawBlob], { type: resolvedMime });
          const blobUrl = URL.createObjectURL(typedBlob);
          createdBlobUrls.push(blobUrl);
          const fname = `gujefit_${safeFileCode}_${String(idx + 1).padStart(2, '0')}${ext}`;
          return {
            ...emptyEntry,
            filename: fname,
            fileObj: new File([typedBlob], fname, { type: resolvedMime }),
            blobUrl,
          };
        } catch {
          return emptyEntry;
        } finally {
          if (!cancelled) setPreloadDone((prev) => prev + 1);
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
      clearSequentialTimers();
      createdBlobUrls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [productId, imagesSignature]);

  if (!product) return null;

  const total = product.images.length;
  const activePresetInfo =
    PLATFORM_PRESETS.find((p) => p.key === preset) || PLATFORM_PRESETS[0];

  const explicitWarehouseCode = (product.productCode || '').trim();
  const safeCode = explicitWarehouseCode || String(product.seqNum || product.id);
  const safeFileCode = sanitizeFileToken(safeCode);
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

  const buildPhotoFilename = (idx: number, mimeType?: string | null) =>
    `gujefit_${safeFileCode}_${String(idx + 1).padStart(2, '0')}${getExtensionFromMime(mimeType, product.images[idx]?.url)}`;

  const buildDownloadProxyUrl = (idx: number) =>
    `/api/products/${product.id}/image-proxy/${idx}?download=1&token=${encodeURIComponent(getAuthToken())}`;

  const markSaved = (indices: number[]) => {
    setSavedIndices((prev) => {
      const next = new Set(prev);
      indices.forEach((i) => next.add(i));
      return next;
    });
  };

  const baseIndices = product.images.map((_, i) => i);
  const orderedIndices = reverseOrderForGallery ? [...baseIndices].reverse() : baseIndices;
  const nextUnsavedIdx = orderedIndices.find((idx) => !savedIndices.has(idx));
  const remainingCount = Math.max(0, total - savedIndices.size);
  const allPhotosSaved = total > 0 && remainingCount === 0;

  const nav: ShareCapableNavigator | null =
    typeof navigator !== 'undefined' ? (navigator as ShareCapableNavigator) : null;
  const isMobileTouch = isMobileTouchDevice();
  const hasNavigatorShare = Boolean(nav && typeof nav.share === 'function');

  const validSharedEntries = orderedIndices
    .map((idx) => preparedFiles.find((p) => p.idx === idx))
    .filter((p): p is PreparedPhotoFile & { fileObj: File } => Boolean(p?.fileObj));
  const validFiles = validSharedEntries.map((p) => p.fileObj);

  let canUseMultiFileShare = false;
  if (isMobileTouch && hasNavigatorShare && validFiles.length > 0 && nav) {
    try {
      canUseMultiFileShare = !nav.canShare || nav.canShare({ files: validFiles });
    } catch {
      canUseMultiFileShare = false;
    }
  }
  const waitingSharePreload = isMobileTouch && hasNavigatorShare && isPreloading && total > 0;
  const useSharePrimaryCta = waitingSharePreload || canUseMultiFileShare;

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

  // 썸네일 1장 톡 누르면 즉시 폰 저장 (Android/PC: 팝업 없는 단일 다운로드, iOS: 0ms 사진 저장 시트)
  const handleSaveSinglePhoto = async (idx: number) => {
    const prepared = preparedFiles.find((p) => p.idx === idx);
    const fname = prepared?.filename || buildPhotoFilename(idx);
    const directHref = prepared?.blobUrl || buildDownloadProxyUrl(idx);

    if (
      isIosDevice() &&
      nav &&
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

    triggerDirectDownload(directHref, fname);
    markSaved([idx]);
    toast.success(`#${idx + 1} 사진 저장됨`);
  };

  // 서버 무손실 단일 ZIP 다운로드 (단 1개 다운로드이므로 브라우저 다중 다운로드 차단 0%)
  const handleDownloadZip = async () => {
    if (total === 0) {
      toast.info('저장할 사진이 없습니다.');
      return;
    }
    if (downloadingZip) return;
    setDownloadingZip(true);
    try {
      const token = getAuthToken();
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const zipUrl = `/api/products/${product.id}/images-zip?reverse=${reverseOrderForGallery ? '1' : '0'}`;
      const res = await fetch(zipUrl, {
        method: 'GET',
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        toast.error(
          errJson?.error || errJson?.message || `ZIP 다운로드에 실패했습니다 (HTTP ${res.status})`
        );
        return;
      }

      const blob = await res.blob();
      const filename = parseFilenameFromDisposition(
        res.headers.get('content-disposition'),
        `gujefit_${safeFileCode}_${total}장.zip`
      );
      const blobUrl = URL.createObjectURL(blob);
      triggerDirectDownload(blobUrl, filename);
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);

      markSaved(baseIndices);
      toast.success(`전체 ${total}장 무손실 ZIP 파일 저장을 시작했습니다`);
    } catch (err: any) {
      toast.error(err?.message || 'ZIP 파일 다운로드 중 오류가 발생했습니다.');
    } finally {
      setDownloadingZip(false);
    }
  };

  // 모바일(iOS + Android) 공용 Web Share 다중 파일 공유 (실패 시 무손실 ZIP 자동 폴백)
  const handleShareAllPhotos = async () => {
    if (total === 0) {
      toast.info('저장할 사진이 없습니다.');
      return;
    }
    if (validFiles.length === 0 || !nav || typeof nav.share !== 'function') {
      toast.info('일괄 공유를 지원하지 않아 ZIP 파일로 다운로드합니다.');
      await handleDownloadZip();
      return;
    }
    try {
      await nav.share({ files: validFiles });
      markSaved(validSharedEntries.map((p) => p.idx));
      toast.success(`사진 ${validFiles.length}장 저장 · 공유 시트를 열었습니다`);
    } catch (err: any) {
      // 사용자가 공유 시트를 직접 닫은 취소(AbortError)는 무음 종료합니다.
      if (String(err?.name || '').includes('Abort')) return;
      toast.info('일괄 공유에 실패해 ZIP 파일로 다운로드합니다.');
      await handleDownloadZip();
    }
  };

  // 같은 자리를 톡톡 탭해 매번 새 User Activation으로 1장씩 차단 없이 저장 (완료 후 초기화)
  const handleSaveNextSinglePhoto = async () => {
    if (total === 0) {
      toast.info('저장할 사진이 없습니다.');
      return;
    }
    if (nextUnsavedIdx === undefined) {
      setSavedIndices(new Set());
      toast.info('저장 표시를 초기화했습니다.');
      return;
    }
    await handleSaveSinglePhoto(nextUnsavedIdx);
  };

  // ZIP 없이 개별 <a download> 연속 시도 (거짓 일괄 완료 금지: 실제 트리거된 인덱스만 순차 마킹)
  const handleSequentialDirectDownload = () => {
    if (total === 0) {
      toast.info('저장할 사진이 없습니다.');
      return;
    }
    clearSequentialTimers();
    toast.info(
      '브라우저에서 여러 파일 다운로드 허용을 눌러주세요. 1장만 받아지면 ZIP 받기를 이용하세요.'
    );
    orderedIndices.forEach((idx, i) => {
      const prepared = preparedFiles.find((p) => p.idx === idx);
      const href = prepared?.blobUrl || buildDownloadProxyUrl(idx);
      const fname = prepared?.filename || buildPhotoFilename(idx);
      if (i === 0) {
        triggerDirectDownload(href, fname);
        markSaved([idx]);
        return;
      }
      const timerId = window.setTimeout(() => {
        triggerDirectDownload(href, fname);
        markSaved([idx]);
      }, i * 260);
      sequentialTimersRef.current.push(timerId);
    });
  };

  const secondaryBtnCls =
    'min-w-0 min-h-10 py-2.5 px-2.5 rounded-xl bg-slate-900 hover:bg-slate-700 border border-slate-600 disabled:opacity-50 text-slate-100 text-[11px] font-bold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer';

  const nextSinglePhotoBtn = (
    <button
      type="button"
      disabled={total === 0}
      onClick={() => void handleSaveNextSinglePhoto()}
      className={secondaryBtnCls}
    >
      {allPhotosSaved ? (
        <>
          <RotateCcw className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="truncate">저장 표시 초기화</span>
        </>
      ) : (
        <>
          <Download className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="truncate">
            다음 1장 저장 ({savedIndices.size}/{total})
          </span>
        </>
      )}
    </button>
  );

  const copyButtons = [
    {
      key: 'title',
      toastLabel: '제목',
      text: formattedTitle,
      label: '제목 복사',
      copiedLabel: '제목 복사됨',
      icon: Copy,
      accent: true,
      tabular: false,
    },
    {
      key: 'price',
      toastLabel: '판매가격',
      text: String(product.salePrice || ''),
      label: `가격 ${(product.salePrice || 0).toLocaleString()}원`,
      copiedLabel: '가격 복사됨',
      icon: Copy,
      accent: false,
      tabular: true,
    },
    {
      key: 'body',
      toastLabel: '상세본문',
      text: bodyText,
      label: '본문 복사',
      copiedLabel: '본문 복사됨',
      icon: FileText,
      accent: false,
      tabular: false,
    },
    {
      key: 'size',
      toastLabel: measurementCopyLabel,
      text: measurementText,
      label: `실측·#${unifiedSeqNum}`,
      copiedLabel: '실측 복사됨',
      icon: Ruler,
      accent: false,
      tabular: true,
    },
    {
      key: 'tags',
      toastLabel: '해시태그',
      text: product.hashtags,
      label: '해시태그',
      copiedLabel: '태그 복사됨',
      icon: Hash,
      accent: false,
      tabular: false,
    },
    {
      key: 'en',
      toastLabel: '영문 제목+설명',
      text: `${product.nameEN}\n\n${product.descEN}`.trim(),
      label: '영문 설명',
      copiedLabel: '영문 복사됨',
      icon: Globe,
      accent: false,
      tabular: false,
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${safeCode} 사진 저장 및 텍스트 복사`}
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
            className="min-w-10 min-h-10 flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-white whitespace-nowrap shrink-0 transition cursor-pointer"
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
                className={`flex flex-col items-center justify-center gap-1 py-1.5 px-0.5 min-h-[48px] min-w-0 rounded-lg border whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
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
              1. 사진 저장 ({savedIndices.size}/{total})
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
            썸네일을 누르면 1장씩, 아래 버튼으로 전체를 한 번에 저장합니다.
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
                  className={`relative aspect-[3/4] rounded-xl overflow-hidden border-2 bg-slate-900 whitespace-nowrap shrink-0 active:scale-[0.98] transition cursor-pointer ${
                    isSaved
                      ? 'border-emerald-500'
                      : 'border-slate-700 hover:border-slate-500'
                  }`}
                >
                  <img
                    src={im.url}
                    alt={im.label || `사진 ${idx + 1}`}
                    className="w-full h-full object-cover"
                  />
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

          {/* 모달 내 유일한 Primary CTA (bg-emerald-600) */}
          <button
            type="button"
            disabled={total === 0 || waitingSharePreload || downloadingZip}
            onClick={() =>
              void (useSharePrimaryCta ? handleShareAllPhotos() : handleDownloadZip())
            }
            className="w-full min-h-11 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-extrabold flex items-center justify-center gap-2 shadow-2xs whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer"
          >
            {waitingSharePreload ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>
                  원본 사진 준비 중 ({Math.min(preloadDone, total)}/{total})...
                </span>
              </>
            ) : downloadingZip ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>ZIP 파일 준비 중...</span>
              </>
            ) : useSharePrimaryCta ? (
              <>
                <Share2 className="w-4 h-4 shrink-0" />
                <span>전체 {total}장 한 번에 저장 · 공유</span>
              </>
            ) : (
              <>
                <FolderDown className="w-4 h-4 shrink-0" />
                <span>전체 {total}장 ZIP 한 번에 받기</span>
              </>
            )}
          </button>

          {/* 하단 보조 2버튼: 모바일은 ZIP + 다음 1장, PC/인앱은 다음 1장 + 개별 연속 */}
          <div className="grid grid-cols-2 gap-2">
            {useSharePrimaryCta ? (
              <>
                <button
                  type="button"
                  disabled={total === 0 || downloadingZip}
                  onClick={() => void handleDownloadZip()}
                  className={secondaryBtnCls}
                >
                  {downloadingZip ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <FolderDown className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                  )}
                  <span className="truncate">
                    {downloadingZip ? 'ZIP 준비 중...' : 'ZIP 1파일 받기'}
                  </span>
                </button>
                {nextSinglePhotoBtn}
              </>
            ) : (
              <>
                {nextSinglePhotoBtn}
                <button
                  type="button"
                  disabled={total === 0}
                  onClick={handleSequentialDirectDownload}
                  className={secondaryBtnCls}
                >
                  <Layers className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                  <span className="truncate">개별 연속 저장</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* 2단계: 항목별 원터치 복사 패드 */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-800/80 border border-slate-700 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-white inline-flex items-center gap-1.5 min-w-0">
              <span className="shrink-0">2. 항목별 복사</span>
              {preset !== 'universal' && <MarketLogo market={preset} size="2xs" />}
              <span className="text-slate-400 font-bold truncate">{activePresetInfo.label}</span>
            </span>
            {copiedKeys.size > 0 && (
              <span className="text-[11px] font-bold text-emerald-400 whitespace-nowrap shrink-0 tabular-nums">
                {copiedKeys.size}개 복사됨
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            {copyButtons.map((item) => {
              const copied = copiedKeys.has(item.key);
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => void copyText(item.key, item.toastLabel, item.text)}
                  className={`min-w-0 min-h-11 py-2.5 px-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 border transition cursor-pointer ${
                    item.tabular ? 'tabular-nums ' : ''
                  }${
                    copied
                      ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                      : 'bg-slate-700 hover:bg-slate-600 border-transparent text-slate-100'
                  }`}
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Icon
                      className={`w-3.5 h-3.5 shrink-0 ${
                        item.accent ? 'text-emerald-400' : 'text-slate-300'
                      }`}
                    />
                  )}
                  <span className="truncate">{copied ? item.copiedLabel : item.label}</span>
                </button>
              );
            })}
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
            className={`w-full min-h-11 py-2.5 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer ${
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
              {copiedKeys.has('all') ? '전체 묶음 복사됨' : '전체 복사 (제목·가격·본문)'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
