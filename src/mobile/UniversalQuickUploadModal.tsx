import { useEffect, useState } from 'react';
import {
  Copy,
  Share2,
  X,
  ExternalLink,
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
  deepLink?: string;
}> = [
  { key: 'universal', label: '범용', maxTitleLen: 50 },
  { key: 'daangn', label: '당근', maxTitleLen: 40, deepLink: 'daangn://' },
  { key: 'bunjang', label: '번개장터', maxTitleLen: 40, deepLink: 'bunjang://' },
  { key: 'joongna', label: '중고나라', maxTitleLen: 40, deepLink: 'joongna://' },
  { key: 'fruits', label: '후르츠', maxTitleLen: 60, deepLink: 'https://fruitsfamily.com' },
  { key: 'charan', label: '차란', maxTitleLen: 50 },
  { key: 'instagram', label: '인스타그램', maxTitleLen: 60, deepLink: 'instagram://' },
];

interface PreparedPhotoFile {
  idx: number;
  label: string;
  previewUrl: string;
  fileObj: File | null;
  blobUrl: string;
}

/**
 * [src/mobile/UniversalQuickUploadModal.tsx]
 * 스마트폰 모든 오픈마켓 앱 수동 업로드 전용 '원클릭 복사 + 사진첩 일괄저장' 허브
 *
 * 왜 모달이 열리자마자 백그라운드에서 File 객체를 메모리에 미리 빌드하는가:
 * - iOS Safari 및 Android Chrome의 `navigator.share({ files })`는 사용자 터치 직후 0ms 내에
 *   비동기 네트워크 대기 없이 즉시 호출되어야 OS 공유 시트('이미지 N개 저장')가 차단되지 않고 열리기 때문입니다.
 */
export function UniversalQuickUploadModal({
  product,
  onClose,
}: UniversalQuickUploadModalProps) {
  const toast = useToast();
  const [preset, setPreset] = useState<MobilePresetPlatform>('daangn');
  const [reverseOrderForGallery, setReverseOrderForGallery] = useState(true);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  const [preparedFiles, setPreparedFiles] = useState<PreparedPhotoFile[]>([]);
  const [isPreloading, setIsPreloading] = useState(false);

  useEffect(() => {
    if (!product) return;
    const allIdx = new Set(product.images.map((_, i) => i));
    setSelectedIndices(allIdx);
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
          const blob = await res.blob();
          const blobUrl = URL.createObjectURL(blob);
          createdBlobUrls.push(blobUrl);
          const fname = `item_${safeCode}_${String(idx + 1).padStart(2, '0')}.jpg`;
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

  const realParts = product.realSize
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const measurementText =
    realParts.length >= 2
      ? `가슴(허리)단면 : ${realParts[0]}cm / 총장 : ${realParts[1]}cm`
      : realParts[0] || '';

  const copyText = async (label: string, text: string) => {
    if (!text.trim()) {
      toast.info(`${label} 내용이 비어 있습니다.`);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`[${label}] 복사 완료`, '마켓 앱 입력칸에 붙여넣으세요.');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      toast.success(`[${label}] 복사 완료`);
    }
  };

  // 터치 즉시 0ms 동기적 OS 공유/사진첩 저장 호출
  const handleSavePhotosToGallery = async () => {
    let chosen = preparedFiles.filter((p) => selectedIndices.has(p.idx));
    if (chosen.length === 0) {
      toast.info('저장할 사진을 1장 이상 선택해 주세요.');
      return;
    }
    if (reverseOrderForGallery) {
      chosen = [...chosen].reverse();
    }

    const validFiles = chosen.map((c) => c.fileObj).filter((f): f is File => Boolean(f));
    const nav = navigator as any;
    if (validFiles.length > 0 && nav.share && (!nav.canShare || nav.canShare({ files: validFiles }))) {
      try {
        await nav.share({ files: validFiles });
        toast.success(`사진 ${validFiles.length}장 공유 시트를 열었습니다.`);
        return;
      } catch (err: any) {
        if (String(err?.name || '').includes('Abort')) return;
      }
    }

    // PC 브라우저 또는 구형 브라우저 폴백: 순차 다운로드
    chosen.forEach((item, i) => {
      if (!item.blobUrl) return;
      setTimeout(() => {
        const a = document.createElement('a');
        a.href = item.blobUrl;
        a.download = `gujefit_${safeCode}_${i + 1}.jpg`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }, i * 280);
    });
    toast.success(`사진 ${chosen.length}장 다운로드를 시작했습니다.`);
  };

  const handleCopyBodyAndOpenApp = async () => {
    const bodyToCopy =
      preset === 'instagram'
        ? `${product.snsCaption || product.shortDescription}\n\n${product.hashtags}`
        : `${product.marketDescription}\n\n${product.hashtags}`.trim();
    await copyText('상세 본문', bodyToCopy);
    if (activePresetInfo.deepLink) {
      window.location.href = activePresetInfo.deepLink;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={function (e) {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-slate-900 text-slate-100 border-t sm:border border-slate-700 rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] font-bold text-emerald-400 tabular-nums">
              #{safeCode} · 모바일 수동 업로드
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

        {/* 플랫폼 프리셋 선택 */}
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {PLATFORM_PRESETS.map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => setPreset(p.key)}
              className={`min-h-10 px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
                preset === p.key
                  ? 'bg-white text-slate-950'
                  : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* 1단계: 사진첩 일괄 저장 */}
        <div className="p-4 rounded-2xl bg-slate-800/80 border border-slate-700 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-extrabold text-white tabular-nums">
              1. 사진 일괄 저장 ({selectedIndices.size}장)
            </span>
            <label className="min-h-8 flex items-center gap-1.5 text-[11px] text-emerald-300 font-bold whitespace-nowrap cursor-pointer">
              <input
                type="checkbox"
                checked={reverseOrderForGallery}
                onChange={(e) => setReverseOrderForGallery(e.target.checked)}
                className="w-4 h-4 accent-emerald-500"
              />
              <span>대표순 정렬(역순 저장)</span>
            </label>
          </div>

          <div className="grid grid-cols-4 gap-2">
            {product.images.map((im, idx) => {
              const checked = selectedIndices.has(idx);
              return (
                <div
                  key={im.id || idx}
                  onClick={() => {
                    const next = new Set(selectedIndices);
                    if (next.has(idx)) next.delete(idx);
                    else next.add(idx);
                    setSelectedIndices(next);
                  }}
                  className={`relative aspect-[3/4] rounded-xl overflow-hidden border-2 cursor-pointer transition ${
                    checked ? 'border-emerald-500' : 'border-slate-700 opacity-45'
                  }`}
                >
                  <img src={im.url} alt={im.label} className="w-full h-full object-cover" />
                  <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-slate-950/75 text-[9px] font-bold text-white tabular-nums">
                    {idx === 0 ? '대표' : `#${idx + 1}`}
                  </span>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            disabled={isPreloading}
            onClick={() => void handleSavePhotosToGallery()}
            className="w-full min-h-11 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-extrabold flex items-center justify-center gap-2 shadow-2xs whitespace-nowrap tabular-nums transition cursor-pointer"
          >
            {isPreloading ? (
              <span>고화질 사진 준비 중...</span>
            ) : (
              <>
                <Share2 className="w-4 h-4 shrink-0" />
                <span>사진 {selectedIndices.size}장 갤러리 저장 · 공유</span>
              </>
            )}
          </button>
        </div>

        {/* 2단계: 항목별 원클릭 복사 패드 */}
        <div className="p-4 rounded-2xl bg-slate-800/80 border border-slate-700 space-y-2.5">
          <div className="text-xs font-extrabold text-white">
            2. 항목별 복사 ({activePresetInfo.label} 기준)
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void copyText('제목', formattedTitle)}
              className="min-w-0 min-h-11 py-2.5 px-3 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>제목 복사</span>
            </button>
            <button
              type="button"
              onClick={() => void copyText('판매가격', String(product.salePrice || ''))}
              className="min-w-0 min-h-11 py-2.5 px-3 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap tabular-nums transition cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              <span className="truncate">가격 ({(product.salePrice || 0).toLocaleString()}원)</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void copyText(
                  '마켓 상세본문',
                  `${product.marketDescription}\n\n${product.hashtags}`.trim()
                )
              }
              className="min-w-0 min-h-11 py-2.5 px-3 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              <span>상세본문 복사</span>
            </button>
            <button
              type="button"
              onClick={() => void copyText('실측 사이즈', measurementText)}
              className="min-w-0 min-h-11 py-2.5 px-3 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
            >
              <Ruler className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              <span>실측 복사</span>
            </button>
            <button
              type="button"
              onClick={() => void copyText('해시태그', product.hashtags)}
              className="min-w-0 min-h-11 py-2.5 px-3 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
            >
              <Hash className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              <span>해시태그 복사</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void copyText(
                  '영문 제목+설명',
                  `${product.nameEN}\n\n${product.descEN}`.trim()
                )
              }
              className="min-w-0 min-h-11 py-2.5 px-3 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
            >
              <Globe className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              <span>영문 설명 복사</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              void copyText(
                '통합 글쓰기 묶음',
                `${formattedTitle}\n판매가: ${(product.salePrice || 0).toLocaleString()}원\n\n${
                  product.marketDescription
                }\n\n${product.hashtags}`
              )
            }
            className="w-full min-h-11 py-2.5 px-3 rounded-xl border border-slate-600 hover:bg-slate-700/60 text-xs font-bold text-slate-200 flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
          >
            <CheckSquare className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>제목 + 가격 + 본문 전체 복사</span>
          </button>

          {activePresetInfo.deepLink && (
            <button
              type="button"
              onClick={() => void handleCopyBodyAndOpenApp()}
              className="w-full min-h-11 py-3 px-4 rounded-xl bg-white hover:bg-slate-100 text-slate-950 text-xs font-extrabold flex items-center justify-center gap-1.5 mt-1 whitespace-nowrap transition cursor-pointer"
            >
              <ExternalLink className="w-4 h-4 shrink-0" />
              <span>본문 복사 후 {activePresetInfo.label} 열기</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
