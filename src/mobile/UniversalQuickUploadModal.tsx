import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, FolderDown, Loader2, RotateCcw, X } from 'lucide-react';
import { getAuthToken } from '../lib/api';
import { formatDaangnMeasurementText } from '../../shared/priceUtils';
import type { ProductItem } from '../../shared/types';
import { useToast } from '../components/ToastContext';
import { MarketLogo } from '../components/MarketLogo';

interface UniversalQuickUploadModalProps {
  product: ProductItem | null;
  onClose: () => void;
}

type ImageExt = '.png' | '.webp' | '.jpg';

interface PreparedPhotoEntry {
  idx: number;
  status: 'loading' | 'ready' | 'failed';
  ext: ImageExt;
  mime: string;
  blob: Blob | null;
  blobUrl: string;
}

type ShareCapableNavigator = Navigator & {
  canShare?: (data: { files: File[] }) => boolean;
};

interface PendingZipCleanup {
  timerId: number;
  url: string;
}

interface PreloadSession {
  cancelled: boolean;
  blobUrls: string[];
}

// 삼성 인터넷·모바일 브라우저 연속 터치 시 동시 다운로드 얽힘을 방지하는 전역 직렬 잠금 시간(ms)
const SAVE_COOLDOWN_MS = 650;
// 모바일 메모리·대역폭 경합을 줄이고 첫 저장 대상 컷 준비를 앞당기기 위한 동시 프리로드 워커 수
const PRELOAD_CONCURRENCY = 2;
// 일시적 네트워크 끊김에 대비한 개별 이미지 프리로드 자동 재시도 대기 시간(ms)
const PRELOAD_RETRY_DELAY_MS = 500;
// 모바일 저속 환경에서 ZIP 저장 도중 Blob URL이 조기 폐기되지 않도록 60초 유지
const ZIP_BLOB_REVOKE_DELAY_MS = 60_000;

const waitMs = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });

function formatSessionTimeToken(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function parseNonNegativeHeaderInt(raw: string | null): number | null {
  if (!raw || raw.trim() === '') return null;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 0 ? n : null;
}

async function fetchSinglePhotoBlobWithRetry(
  proxyUrl: string,
  fallbackUrl: string,
  headers: Record<string, string>,
  isCancelled: () => boolean
): Promise<{ ext: ImageExt; mime: string; blob: Blob } | null> {
  // 1차 실패 시 500ms 대기 후 1회 자동 재시도하여 모바일 순간 끊김으로 인한 누락 완화
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (isCancelled()) return null;
    try {
      const res = await fetch(proxyUrl, { headers, credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawBlob = await res.blob();
      if (isCancelled()) return null;

      const { ext, mime } = resolveImageFormat(
        rawBlob.type || res.headers.get('content-type') || '',
        fallbackUrl
      );
      const typedBlob = rawBlob.type === mime ? rawBlob : new Blob([rawBlob], { type: mime });
      return { ext, mime, blob: typedBlob };
    } catch {
      if (isCancelled()) return null;
      if (attempt === 0) {
        await waitMs(PRELOAD_RETRY_DELAY_MS);
      }
    }
  }
  return null;
}

/**
 * 응답 MIME(누락 시 URL 확장자)에서 실제 이미지 확장자와 정규화 MIME을 결정합니다.
 * - AI 착샷 PNG나 WebP가 무조건 .jpg로 저장되어 갤러리 인식이 깨지는 문제를 방지합니다.
 */
function resolveImageFormat(mimeType: string | undefined | null, fallbackUrl?: string): {
  ext: ImageExt;
  mime: string;
} {
  const norm = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (norm === 'image/png') return { ext: '.png', mime: 'image/png' };
  if (norm === 'image/webp') return { ext: '.webp', mime: 'image/webp' };
  if (norm === 'image/jpeg' || norm === 'image/jpg') return { ext: '.jpg', mime: 'image/jpeg' };

  const cleanUrl = String(fallbackUrl || '').split(/[?#]/)[0].toLowerCase();
  if (cleanUrl.endsWith('.png')) return { ext: '.png', mime: 'image/png' };
  if (cleanUrl.endsWith('.webp')) return { ext: '.webp', mime: 'image/webp' };
  return { ext: '.jpg', mime: 'image/jpeg' };
}

function sanitizeFileToken(raw: string): string {
  return String(raw || '').trim().replace(/[\\/:*?"<>|]/g, '_') || 'item';
}

function formatPhotoSlotLabel(idx: number): string {
  return idx === 0 ? '대표 #1' : `#${idx + 1}`;
}

function parseFilenameFromDisposition(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;\r\n]+)/i);
  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ''));
      if (decoded) return decoded;
    } catch {
      // UTF-8 filename* 디코딩 실패 시 일반 filename 파라미터로 폴백
    }
  }
  const plainMatch = disposition.match(/filename="?([^";\r\n]+)"?/i);
  return plainMatch?.[1]?.trim() || fallback;
}

// iOS Safari는 <a download>가 '파일' 앱으로 저장되므로 단일 파일 Web Share 예외만 유지
const isIosDevice = (): boolean =>
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

// 삼성 인터넷에서 클릭 직후 <a> 노드를 즉시 제거하면 다운로드가 취소되는 레이스를 막기 위해 150ms 지연 제거
const triggerDirectDownload = (href: string, filename: string) => {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    a.remove();
  }, 150);
};

async function writeClipboardText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 권한 제한·비보안 컨텍스트에서는 textarea + execCommand 폴백으로 복사 시도
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '0';
  ta.style.opacity = '0';
  ta.style.pointerEvents = 'none';
  document.body.appendChild(ta);
  try {
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    return Boolean(ok);
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

/**
 * [src/mobile/UniversalQuickUploadModal.tsx]
 * 당근마켓 전용 초간단 업로드 도우미 (1자리 순차 연속 클릭 갤러리 저장 · 실측/번호/코드 일괄 복사)
 *
 * - Android/PC는 OS 공유 시트(`navigator.share`) 없이 직접 `<a download>`로 Download 폴더에 즉시 저장합니다.
 * - 연타 중 다운로드 얽힘·누락·중복 `-2.jpg` 확인창을 막기 위해 전역 650ms 직렬 잠금,
 *   세션 타임스탬프(`HHmmss`) + 재저장 접미어(`_r2`), 150ms `<a>` 지연 제거, 2-워커 우선순위 프리로드를 적용합니다.
 * - 3.5초 폴링 시 `blobUrl` 폐기를 막기 위해 프리로드 의존성을 `[productId, imagesSignature]`로 고정합니다.
 */
export function UniversalQuickUploadModal({ product, onClose }: UniversalQuickUploadModalProps) {
  const toast = useToast();
  const [reverseOrderForGallery, setReverseOrderForGallery] = useState(true);
  const [savedIndices, setSavedIndices] = useState<Set<number>>(() => new Set());
  const [preparedFiles, setPreparedFiles] = useState<PreparedPhotoEntry[]>([]);
  const [preloadDone, setPreloadDone] = useState(0);
  const [savingSlotIdx, setSavingSlotIdx] = useState<number | null>(null);
  const [lastSavedIdx, setLastSavedIdx] = useState<number | null>(null);
  const [lastSavedNote, setLastSavedNote] = useState('');
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [copied, setCopied] = useState(false);

  const productRef = useRef<ProductItem | null>(product);
  productRef.current = product;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const reverseOrderRef = useRef(reverseOrderForGallery);
  reverseOrderRef.current = reverseOrderForGallery;

  const mountedRef = useRef(true);
  const savedSetRef = useRef<Set<number>>(new Set());
  const preparedRef = useRef<PreparedPhotoEntry[]>([]);
  const saveLockRef = useRef(false);
  const saveCooldownTimerRef = useRef<number | null>(null);
  const sessionStampRef = useRef<string>(formatSessionTimeToken());
  const slotAttemptRef = useRef<Record<number, number>>({});
  const lastActiveProductIdRef = useRef<number | null>(null);
  const preloadSessionRef = useRef<PreloadSession>({ cancelled: true, blobUrls: [] });
  const iosSharingRef = useRef(false);
  const zipCleanupRef = useRef<PendingZipCleanup[]>([]);

  const productId = product?.id ?? null;
  const imagesSignature = product ? product.images.map((im) => im.url).join('|') : '';
  const copyBlockText = product
    ? formatDaangnMeasurementText(product.realSize, product.seqNum || product.id, product.productCode)
    : '';

  const clearSaveCooldown = () => {
    if (saveCooldownTimerRef.current !== null) {
      window.clearTimeout(saveCooldownTimerRef.current);
      saveCooldownTimerRef.current = null;
    }
    saveLockRef.current = false;
    if (mountedRef.current) setSavingSlotIdx(null);
  };

  const startSaveCooldown = (targetIdx: number) => {
    if (saveCooldownTimerRef.current !== null) window.clearTimeout(saveCooldownTimerRef.current);
    saveLockRef.current = true;
    setSavingSlotIdx(targetIdx);
    saveCooldownTimerRef.current = window.setTimeout(() => {
      saveCooldownTimerRef.current = null;
      saveLockRef.current = false;
      if (mountedRef.current) setSavingSlotIdx(null);
    }, SAVE_COOLDOWN_MS);
  };

  // 같은 초(HHmmss 동일) 안에 모달 재오픈·리셋 시 동일 파일명 충돌을 막기 위해 시도 횟수 보존
  const refreshSessionFileToken = (nextProductId: number | null) => {
    const nextStamp = formatSessionTimeToken();
    const isDiff =
      nextProductId !== null &&
      lastActiveProductIdRef.current !== null &&
      lastActiveProductIdRef.current !== nextProductId;
    if (nextStamp !== sessionStampRef.current) {
      sessionStampRef.current = nextStamp;
      slotAttemptRef.current = {};
    } else if (isDiff) {
      slotAttemptRef.current = {};
    }
    if (nextProductId !== null) lastActiveProductIdRef.current = nextProductId;
  };

  // 지정한 슬롯 목록을 최대 PRELOAD_CONCURRENCY(2)개 워커로 순차 선로드
  const runPreloadQueue = async (
    targetIndices: number[],
    activeProductId: number,
    imagesSnapshot: ProductItem['images'],
    session: PreloadSession
  ) => {
    if (targetIndices.length === 0) return;
    const token = getAuthToken();
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const isCancelled = () => session.cancelled || !mountedRef.current;
    let cursor = 0;

    const worker = async () => {
      while (!isCancelled()) {
        const pos = cursor++;
        if (pos >= targetIndices.length) return;
        const idx = targetIndices[pos];
        const im = imagesSnapshot[idx];
        if (!im) continue;

        const fb = resolveImageFormat(undefined, im.url);
        const proxyUrl = `/api/products/${activeProductId}/image-proxy/${idx}?token=${encodeURIComponent(token)}`;
        const fetched = await fetchSinglePhotoBlobWithRetry(proxyUrl, im.url, headers, isCancelled);
        if (isCancelled()) return;

        let nextEntry: PreparedPhotoEntry = {
          idx, status: 'failed', ext: fb.ext, mime: fb.mime, blob: null, blobUrl: '',
        };
        if (fetched) {
          const blobUrl = URL.createObjectURL(fetched.blob);
          session.blobUrls.push(blobUrl);
          nextEntry = { idx, status: 'ready', ext: fetched.ext, mime: fetched.mime, blob: fetched.blob, blobUrl };
        }

        const prevUrl = preparedRef.current[idx]?.blobUrl;
        if (prevUrl && prevUrl !== nextEntry.blobUrl) URL.revokeObjectURL(prevUrl);
        preparedRef.current[idx] = nextEntry;
        setPreparedFiles([...preparedRef.current]);
        // 수동 재시도 시에도 진행 카운트가 중복 누적되지 않도록 완료/실패 확정 슬롯 수로 계산
        setPreloadDone(preparedRef.current.filter((it) => it.status !== 'loading').length);
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(PRELOAD_CONCURRENCY, targetIndices.length) }, () => worker())
    );
  };

  // 언마운트 시 직렬 저장 타이머 및 보류 중인 ZIP Blob URL 일괄 정리
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (saveCooldownTimerRef.current !== null) {
        window.clearTimeout(saveCooldownTimerRef.current);
        saveCooldownTimerRef.current = null;
      }
      saveLockRef.current = false;
      zipCleanupRef.current.forEach(({ timerId, url }) => {
        window.clearTimeout(timerId);
        URL.revokeObjectURL(url);
      });
      zipCleanupRef.current = [];
    };
  }, []);

  // 모달 열려 있을 때 Escape 키 닫기
  useEffect(() => {
    if (!productId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [productId]);

  // 상품 전환 또는 실측·번호·품번 갱신 시 복사 완료 표시 초기화
  useEffect(() => {
    setCopied(false);
  }, [productId, copyBlockText]);

  // 고화질 이미지 선로드 (상품 ID 또는 이미지 URL 시그니처 변경 시에만 실행 — 3.5초 폴링 시 blobUrl 유지)
  useEffect(() => {
    clearSaveCooldown();
    savedSetRef.current = new Set();
    setSavedIndices(new Set());
    setLastSavedIdx(null);
    setLastSavedNote('');
    iosSharingRef.current = false;
    refreshSessionFileToken(productId);

    const activeProduct = productId ? productRef.current : null;
    if (!activeProduct || activeProduct.images.length === 0) {
      preloadSessionRef.current = { cancelled: true, blobUrls: [] };
      preparedRef.current = [];
      setPreparedFiles([]);
      setPreloadDone(0);
      if (!productId) setDownloadingZip(false);
      return;
    }

    const imagesSnapshot = activeProduct.images;
    const initial: PreparedPhotoEntry[] = imagesSnapshot.map((im, idx) => {
      const fb = resolveImageFormat(undefined, im.url);
      return { idx, status: 'loading', ext: fb.ext, mime: fb.mime, blob: null, blobUrl: '' };
    });
    preparedRef.current = initial;
    setPreparedFiles(initial);
    setPreloadDone(0);

    const session: PreloadSession = { cancelled: false, blobUrls: [] };
    preloadSessionRef.current = session;

    // 초기 저장 순서(기본 역순 #9 → #8 → ... → #1)대로 2장씩 안정 선로드
    const base = imagesSnapshot.map((_, i) => i);
    const initialQueue = reverseOrderRef.current ? [...base].reverse() : base;
    void runPreloadQueue(initialQueue, activeProduct.id, imagesSnapshot, session);

    return () => {
      session.cancelled = true;
      session.blobUrls.forEach((u) => URL.revokeObjectURL(u));
      session.blobUrls = [];
    };
  }, [productId, imagesSignature]);

  if (!product) return null;

  const total = product.images.length;
  const unifiedSeqNum = product.seqNum || product.id;
  const explicitWarehouseCode = (product.productCode || '').trim();
  const headerCodeLabel = explicitWarehouseCode
    ? `#${unifiedSeqNum} · ${explicitWarehouseCode}`
    : `#${unifiedSeqNum}`;
  const hasRealSize = String(product.realSize || '')
    .split(',')
    .some((s) => s.trim().length > 0);

  const baseIndices = product.images.map((_, i) => i);
  const orderedIndices = reverseOrderForGallery ? [...baseIndices].reverse() : baseIndices;
  const nextPendingIdx = orderedIndices.find((idx) => !savedIndices.has(idx)) ?? null;
  const allPhotosSaved = total > 0 && nextPendingIdx === null;
  const progressPercent = total > 0 ? Math.min(100, Math.round((savedIndices.size / total) * 100)) : 0;

  const nextPreparedEntry = nextPendingIdx !== null ? preparedFiles[nextPendingIdx] ?? null : null;
  const isNextPhotoLoading =
    nextPendingIdx !== null && (!nextPreparedEntry || nextPreparedEntry.status === 'loading');
  const failedPreloadCount = preparedFiles.filter((entry) => entry.status === 'failed').length;
  const isPartialZipNote = lastSavedNote.startsWith('ZIP 일부 포함');

  // 세션 타임스탬프(HHmmss) + 슬롯별 재저장 횟수(_r2, _r3)로 중복 파일명 확인창 충돌 방지
  const buildPhotoFilename = (idx: number, ext: ImageExt): string => {
    const latest = productRef.current || product;
    const token = sanitizeFileToken((latest.productCode || '').trim() || String(latest.seqNum || latest.id));
    const stamp = sessionStampRef.current || formatSessionTimeToken();
    const attempt = (slotAttemptRef.current[idx] ?? 0) + 1;
    slotAttemptRef.current[idx] = attempt;
    const slotNum = String(idx + 1).padStart(2, '0');
    const attemptSuffix = attempt > 1 ? `_r${attempt}` : '';
    return `gujefit_${token}_${stamp}_${slotNum}${attemptSuffix}${ext}`;
  };

  const buildDownloadProxyUrl = (idx: number): string =>
    `/api/products/${product.id}/image-proxy/${idx}?download=1&token=${encodeURIComponent(getAuthToken())}`;

  const commitSavedMark = (targetIdx: number, wasAlreadySaved: boolean) => {
    savedSetRef.current.add(targetIdx);
    const nextCount = savedSetRef.current.size;
    setSavedIndices(new Set(savedSetRef.current));
    setLastSavedIdx(targetIdx);
    setLastSavedNote(
      `${wasAlreadySaved ? '다시 저장' : '방금 저장'}: ${formatPhotoSlotLabel(targetIdx)} (${nextCount}/${total})`
    );
    return nextCount;
  };

  const executeSinglePhotoSave = async (targetIdx: number, allowResave: boolean) => {
    // 메인 CTA · 개별 썸네일 · 직전 다시 저장 모두 650ms 직렬 잠금으로 동시 다운로드 차단
    if (saveLockRef.current) return;

    const activeProductId = product.id;
    const entry = preparedRef.current[targetIdx];
    const slotLabel = formatPhotoSlotLabel(targetIdx);

    // 대상 컷 프리로드 진행 중에는 건너뛰지 않고 대기 안내 (순서 역전 방지)
    if (!entry || entry.status === 'loading') {
      setLastSavedNote(`${slotLabel} 준비 중... (${Math.min(preloadDone, total)}/${total})`);
      return;
    }

    const wasAlreadySaved = savedSetRef.current.has(targetIdx);
    if (wasAlreadySaved && !allowResave) return;

    const fname = buildPhotoFilename(targetIdx, entry.ext);
    const nav: ShareCapableNavigator | null =
      typeof navigator !== 'undefined' ? (navigator as ShareCapableNavigator) : null;

    // iOS Safari 한정 단일 파일 공유 시트 예외 (Android/PC는 절대 navigator.share 미호출)
    if (isIosDevice() && entry.blob && nav && typeof nav.share === 'function') {
      if (iosSharingRef.current) return;
      const singleFile = new File([entry.blob], fname, { type: entry.mime });
      let canShareSingle = true;
      try {
        canShareSingle = !nav.canShare || nav.canShare({ files: [singleFile] });
      } catch {
        canShareSingle = false;
      }
      if (canShareSingle) {
        iosSharingRef.current = true;
        saveLockRef.current = true;
        setSavingSlotIdx(targetIdx);
        try {
          await nav.share({ files: [singleFile] });
          if (!mountedRef.current || productRef.current?.id !== activeProductId) return;
          startSaveCooldown(targetIdx);
          const nextCount = commitSavedMark(targetIdx, wasAlreadySaved);
          if (!wasAlreadySaved && nextCount >= total) {
            toast.success(`전체 ${total}장 순차 저장 완료`);
          }
          return;
        } catch (err: any) {
          if (String(err?.name || '').includes('Abort')) {
            if (mountedRef.current && productRef.current?.id === activeProductId) {
              clearSaveCooldown();
            }
            return;
          }
        } finally {
          iosSharingRef.current = false;
        }
      }
    }

    if (!mountedRef.current || productRef.current?.id !== activeProductId) return;

    // Android / PC: 공유 시트 없이 즉시 Download 폴더 저장 + 650ms 직렬 잠금
    startSaveCooldown(targetIdx);
    const nextCount = commitSavedMark(targetIdx, wasAlreadySaved);
    triggerDirectDownload(entry.blobUrl || buildDownloadProxyUrl(targetIdx), fname);
    if (!wasAlreadySaved && nextCount >= total) {
      toast.success(`전체 ${total}장 순차 저장 완료`);
    }
  };

  // 메인 순차 저장 CTA: savedSetRef 동기 커서 + 전역 650ms 직렬 잠금
  const handleSaveNextSequential = () => {
    if (total === 0 || saveLockRef.current) return;

    const targetIdx = orderedIndices.find((idx) => !savedSetRef.current.has(idx)) ?? null;
    if (targetIdx === null) return;

    void executeSinglePhotoSave(targetIdx, false);
  };

  // 직전 1장 즉시 재저장 (삼성 인터넷 확인창에서 실수로 취소했을 때 바로 복구)
  const handleResaveLastPhoto = () => {
    if (saveLockRef.current || lastSavedIdx === null) return;
    void executeSinglePhotoSave(lastSavedIdx, true);
  };

  // 자동 재시도 후에도 실패한 슬롯만 선택해 기존 blobUrl 유지 상태로 재프리로드
  const handleRetryFailedPreloads = () => {
    const session = preloadSessionRef.current;
    const latest = productRef.current;
    if (session.cancelled || !latest) return;

    const failedIndices = orderedIndices.filter(
      (idx) => preparedRef.current[idx]?.status === 'failed'
    );
    if (failedIndices.length === 0) return;

    failedIndices.forEach((idx) => {
      const cur = preparedRef.current[idx];
      if (cur) preparedRef.current[idx] = { ...cur, status: 'loading' };
    });
    setPreparedFiles([...preparedRef.current]);
    setPreloadDone(preparedRef.current.filter((it) => it.status !== 'loading').length);

    void runPreloadQueue(failedIndices, latest.id, latest.images, session);
  };

  const handleResetSavedProgress = () => {
    clearSaveCooldown();
    savedSetRef.current = new Set();
    setSavedIndices(new Set());
    setLastSavedIdx(null);
    setLastSavedNote('');
    refreshSessionFileToken(product.id);
  };

  // 무손실 단일 ZIP 다운로드 (부분 누락 헤더 감지 + Blob URL 60초 유지 후 해제)
  const handleDownloadZip = async () => {
    if (total === 0 || downloadingZip) return;
    setDownloadingZip(true);
    try {
      const latest = productRef.current || product;
      const token = getAuthToken();
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      const zipUrl = `/api/products/${latest.id}/images-zip?reverse=${reverseOrderForGallery ? '1' : '0'}`;
      const res = await fetch(zipUrl, { headers, credentials: 'same-origin', cache: 'no-store' });

      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        toast.error(errJson?.error || errJson?.message || `ZIP 다운로드 실패 (HTTP ${res.status})`);
        return;
      }

      const zipCount = parseNonNegativeHeaderInt(res.headers.get('X-Gujefit-Zip-Count'));
      const zipTotal = parseNonNegativeHeaderInt(res.headers.get('X-Gujefit-Zip-Total'));
      const isPartialZip =
        zipCount !== null && zipTotal !== null && zipTotal > 0 && zipCount < zipTotal;

      const blob = await res.blob();
      const safeToken = sanitizeFileToken(
        (latest.productCode || '').trim() || String(latest.seqNum || latest.id)
      );
      const filename = parseFilenameFromDisposition(
        res.headers.get('content-disposition'),
        `gujefit_${safeToken}_${latest.images.length}장.zip`
      );
      const blobUrl = URL.createObjectURL(blob);
      triggerDirectDownload(blobUrl, filename);

      zipCleanupRef.current.push({
        url: blobUrl,
        timerId: window.setTimeout(() => {
          URL.revokeObjectURL(blobUrl);
          zipCleanupRef.current = zipCleanupRef.current.filter((it) => it.url !== blobUrl);
        }, ZIP_BLOB_REVOKE_DELAY_MS),
      });

      if (!mountedRef.current) return;
      if (isPartialZip) {
        if (productRef.current?.id === latest.id) {
          setLastSavedNote(`ZIP 일부 포함 (${zipCount}/${zipTotal})`);
        }
        toast.error(
          `전체 ${zipTotal}장 중 ${zipCount}장만 ZIP에 포함되었습니다. 누락 컷은 개별 저장해 주세요.`
        );
        return;
      }

      if (productRef.current?.id === latest.id) {
        const allSet = new Set(latest.images.map((_, i) => i));
        savedSetRef.current = allSet;
        setSavedIndices(new Set(allSet));
        setLastSavedIdx(null);
        setLastSavedNote(`ZIP 저장 시작 (${latest.images.length}/${latest.images.length})`);
      }
      toast.success(`전체 ${latest.images.length}장 ZIP 다운로드를 시작했습니다`);
    } catch (err: any) {
      if (mountedRef.current) {
        toast.error(err?.message || 'ZIP 파일 다운로드 중 오류가 발생했습니다.');
      }
    } finally {
      if (mountedRef.current) setDownloadingZip(false);
    }
  };

  const handleCopyMeasurementBlock = async () => {
    if (!copyBlockText.trim()) return;
    const ok = await writeClipboardText(copyBlockText);
    if (!mountedRef.current) return;
    if (!ok) {
      setCopied(false);
      toast.error('복사에 실패했습니다. 위 텍스트를 길게 눌러 직접 복사해 주세요.');
      return;
    }
    setCopied(true);
    toast.success('실측 · 번호 · 코드 복사 완료');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${headerCodeLabel} 당근 업로드 도우미`}
      className="fixed inset-0 z-[60] bg-slate-950/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-slate-900 text-slate-100 border-t sm:border border-slate-700 rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-4 sm:p-5 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pb-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 헤더 */}
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-start gap-2.5 min-w-0">
            <MarketLogo market="daangn" size="sm" className="mt-0.5" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                <h3 className="text-sm font-extrabold text-white whitespace-nowrap">
                  당근 업로드 도우미
                </h3>
                <span className="text-[11px] font-bold text-slate-400 tabular-nums truncate">
                  {headerCodeLabel}
                </span>
              </div>
              <p className="text-xs text-slate-300 line-clamp-1 mt-0.5">
                {product.productName || '상품명 미입력'}
              </p>
            </div>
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

        {/* 1단계: 1장씩 순차 연속 클릭 갤러리 저장 */}
        <section className="border-t border-slate-800 pt-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-white tabular-nums truncate">
              1. 사진 순차 저장 ({savedIndices.size}/{total})
            </span>
            <label className="min-h-8 inline-flex items-center gap-1.5 text-[11px] text-slate-200 font-bold whitespace-nowrap shrink-0 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={reverseOrderForGallery}
                onChange={(e) => setReverseOrderForGallery(e.target.checked)}
                className="w-4 h-4 accent-emerald-500 cursor-pointer"
              />
              <span>역순 저장(대표 1번)</span>
            </label>
          </div>

          {total === 0 ? (
            <div className="py-8 px-4 rounded-xl bg-slate-950/60 border border-slate-800 text-center text-xs text-slate-400">
              등록된 상품 사진이 없습니다.
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {product.images.map((im, idx) => {
                const isSaved = savedIndices.has(idx);
                const isNext = idx === nextPendingIdx;
                const isSavingThis = savingSlotIdx === idx;
                const isPreloadFailed = preparedFiles[idx]?.status === 'failed';
                return (
                  <button
                    key={im.id || idx}
                    type="button"
                    disabled={savingSlotIdx !== null}
                    onClick={() => void executeSinglePhotoSave(idx, true)}
                    aria-label={`${formatPhotoSlotLabel(idx)} 사진 저장`}
                    className={`relative aspect-[3/4] rounded-xl overflow-hidden border-2 bg-slate-950 whitespace-nowrap shrink-0 active:scale-[0.98] disabled:opacity-70 disabled:cursor-not-allowed transition cursor-pointer ${
                      isSavingThis
                        ? 'border-emerald-400 ring-2 ring-emerald-400/50'
                        : isSaved
                          ? 'border-emerald-500'
                          : isNext
                            ? 'border-emerald-400 ring-2 ring-emerald-400/40'
                            : isPreloadFailed
                              ? 'border-amber-500/70 hover:border-amber-400'
                              : 'border-slate-700 hover:border-slate-500'
                    }`}
                  >
                    <img src={im.url} alt={im.label || `사진 ${idx + 1}`} className="w-full h-full object-cover" />
                    <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-slate-950/80 text-[9px] font-bold text-white tabular-nums">
                      {idx === 0 ? '대표' : `#${idx + 1}`}
                    </span>
                    {isSaved ? (
                      <span className="absolute top-1 right-1 px-1 py-0.5 rounded bg-emerald-600 text-[9px] font-bold text-white inline-flex items-center gap-0.5">
                        <Check className="w-2.5 h-2.5 shrink-0" />
                        <span>저장됨</span>
                      </span>
                    ) : isNext ? (
                      <span className="absolute top-1 right-1 px-1.5 py-0.5 rounded bg-emerald-400 text-[9px] font-extrabold text-slate-950">
                        다음
                      </span>
                    ) : null}
                    <span className="absolute inset-x-0 bottom-0 py-1 px-1 bg-slate-950/75 text-[10px] font-bold text-slate-100 flex items-center justify-center gap-1">
                      {isSavingThis ? (
                        <>
                          <Loader2 className="w-2.5 h-2.5 text-emerald-400 animate-spin shrink-0" />
                          <span>전달 중...</span>
                        </>
                      ) : (
                        <>
                          <Download className={`w-2.5 h-2.5 shrink-0 ${!isSaved && isPreloadFailed ? 'text-amber-400' : 'text-emerald-400'}`} />
                          <span>{isSaved ? '다시 저장' : '개별 저장'}</span>
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* 얇은 진행률 바 + 인라인 상태 문구 + 실패 재시도/직전 복구 (연타 중 토스트 도배 차단) */}
          <div className="space-y-1.5">
            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-emerald-500 transition-[width] duration-200"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 text-[11px] leading-snug tabular-nums">
              <span
                role="status"
                aria-live="polite"
                className={`min-w-0 flex-1 truncate ${
                  isPartialZipNote
                    ? 'text-amber-300 font-bold'
                    : lastSavedNote
                      ? 'text-emerald-300 font-bold'
                      : 'text-slate-400'
                }`}
              >
                {lastSavedNote ||
                  (total > 0
                    ? '아래 버튼을 연속으로 누르면 1장씩 갤러리에 저장됩니다.'
                    : '사진을 등록한 뒤 저장할 수 있습니다.')}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {total > 0 && preloadDone < total && (
                  <span className="text-slate-400 whitespace-nowrap shrink-0">
                    준비 {Math.min(preloadDone, total)}/{total}
                  </span>
                )}
                {failedPreloadCount > 0 && (
                  <button
                    type="button"
                    onClick={handleRetryFailedPreloads}
                    className="min-h-8 px-2 py-1 rounded-lg bg-amber-950/70 hover:bg-amber-900/70 border border-amber-500/50 text-amber-200 text-[10px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                  >
                    <RotateCcw className="w-2.5 h-2.5 shrink-0" />
                    <span>실패 {failedPreloadCount}장 재시도</span>
                  </button>
                )}
                {lastSavedIdx !== null && savingSlotIdx === null && (
                  <button
                    type="button"
                    onClick={handleResaveLastPhoto}
                    className="min-h-8 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 text-[10px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                  >
                    <RotateCcw className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                    <span>직전 {formatPhotoSlotLabel(lastSavedIdx)} 다시</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 모달 내 유일한 Primary CTA (bg-emerald-600) */}
          {allPhotosSaved && savingSlotIdx === null ? (
            <div
              role="status"
              className="w-full min-h-13 py-3.5 px-4 rounded-xl bg-emerald-950/60 border border-emerald-500/50 text-emerald-200 text-sm font-extrabold flex items-center justify-center gap-2 tabular-nums"
            >
              <Check className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>전체 {total}장 순차 저장 완료</span>
            </div>
          ) : (
            <button
              type="button"
              disabled={total === 0 || isNextPhotoLoading || savingSlotIdx !== null}
              onClick={handleSaveNextSequential}
              className="w-full min-h-13 py-3.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-extrabold flex items-center justify-center gap-2 shadow-2xs whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer"
            >
              {savingSlotIdx !== null ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span className="truncate">
                    {formatPhotoSlotLabel(savingSlotIdx)} 저장 전달 중...
                  </span>
                </>
              ) : total === 0 ? (
                <span>저장할 사진이 없습니다</span>
              ) : isNextPhotoLoading || nextPendingIdx === null ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span className="truncate">
                    고화질 사진 준비 중 ({Math.min(preloadDone, total)}/{total})...
                  </span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4 shrink-0" />
                  <span className="truncate">
                    다음 사진 저장 · {formatPhotoSlotLabel(nextPendingIdx)} ({savedIndices.size + 1}/{total})
                  </span>
                </>
              )}
            </button>
          )}

          {/* 하단 보조 버튼 2개 + 삼성 인터넷 확인창 간결 안내 */}
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={savedIndices.size === 0}
                onClick={handleResetSavedProgress}
                className="min-w-0 min-h-10 py-2 px-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-45 text-slate-100 text-[11px] font-bold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                <span className="truncate">처음부터 다시 저장</span>
              </button>
              <button
                type="button"
                disabled={total === 0 || downloadingZip}
                onClick={() => void handleDownloadZip()}
                title="확인창 1번으로 전체 원본 ZIP 다운로드 (압축 해제 후 갤러리 표시)"
                className="min-w-0 min-h-10 py-2 px-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-45 text-slate-100 text-[11px] font-bold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                {downloadingZip ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <FolderDown className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                )}
                <span className="truncate">{downloadingZip ? 'ZIP 준비 중...' : 'ZIP 1파일 받기'}</span>
              </button>
            </div>
            <p className="text-[10px] text-slate-400 leading-snug">
              삼성 인터넷 확인창 줄이기: 메뉴(≡) → 설정 → 사이트 및 다운로드 → '다운로드 전에 묻기' 끄기
            </p>
          </div>
        </section>

        {/* 2단계: 실측 · 제품번호 · 관리코드 한 번에 복사 */}
        <section className="border-t border-slate-800 pt-3.5 space-y-2.5">
          <span className="block text-xs font-extrabold text-white truncate">
            2. 실측 · 번호 · 코드 복사
          </span>

          {!hasRealSize && (
            <p className="text-[11px] font-semibold text-amber-300 leading-snug">
              실측 미입력 · 번호/코드만 복사됩니다
            </p>
          )}

          <pre className="whitespace-pre-wrap font-sans text-xs text-slate-100 leading-relaxed bg-slate-950/80 border border-slate-700/80 rounded-xl p-3 select-all">
            {copyBlockText}
          </pre>

          <button
            type="button"
            onClick={() => void handleCopyMeasurementBlock()}
            className={`w-full min-h-11 py-3 px-3 rounded-xl border text-xs font-extrabold flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition cursor-pointer ${
              copied
                ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                : 'bg-slate-100 hover:bg-white border-transparent text-slate-950'
            }`}
          >
            {copied ? (
              <>
                <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="truncate">복사 완료 — 당근에 붙여넣기 하세요</span>
              </>
            ) : (
              <>
                <Copy className="w-4 h-4 shrink-0" />
                <span className="truncate">실측 · 번호 · 코드 한 번에 복사</span>
              </>
            )}
          </button>
        </section>
      </div>
    </div>
  );
}
