import { useEffect, useRef, useState } from 'react';
import {
  Upload,
  FolderOpen,
  Scissors,
  ArrowUp,
  Plus,
  Trash2,
  X,
  CheckCircle2,
  AlertTriangle,
  HelpCircle,
  Bot,
  RefreshCw,
  Shirt,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  extractFilesFromDataTransfer,
  isSupportedImageFile,
} from '../lib/imageTools';
import {
  analyzeFilesForBulkUpload,
  autoGroupAnalyzedPhotos,
  createSampleProductThreePhotos,
  evaluateGroupThreePhotoChecklist,
  makeEmptyGroup,
  regroupByFixedChunkSize,
  SHOT_ROLE_LABELS,
  type AnalyzedUploadPhoto,
  type DetectedShotRole,
  type UploadProductGroup,
} from '../lib/smartPhotoGrouper';
import { useToast } from './ToastContext';
import { StorageLocationChip, type StorageLocationInfo } from './StorageLocationChip';

interface ProductUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUploaded: (createdCount?: number) => void;
  initialMode?: 'checklist' | 'sample';
}

export function ProductUploadModal({
  isOpen,
  onClose,
  onUploaded,
  initialMode = 'checklist',
}: ProductUploadModalProps) {
  const toast = useToast();

  // 사용자가 수동으로 분리/병합을 시작한 경우 진행 중이던 백그라운드 AI 그룹핑이 덮어쓰지 않도록 보호
  const userTouchedGroupsRef = useRef(false);

  const [step, setStep] = useState<'checklist' | 'grouping'>('checklist');
  const [groups, setGroups] = useState<UploadProductGroup[]>([]);
  const [isAnalyzingLocal, setIsAnalyzingLocal] = useState(false);
  const [decodeProgress, setDecodeProgress] = useState({ done: 0, total: 0 });
  const [isAiRegrouping, setIsAiRegrouping] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [showTipBox, setShowTipBox] = useState(false);
  const [autoDetailCuts, setAutoDetailCuts] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitProgress, setSubmitProgress] = useState({ current: 0, total: 0 });
  // 저장 위치 칩이 보여 주는 작업 폴더(null = 불러오기 실패 → 서버 기본값에 맡김)
  const [storageInfo, setStorageInfo] = useState<StorageLocationInfo | null>(null);
  const [storageRefreshKey, setStorageRefreshKey] = useState(0);

  const [draggedSource, setDraggedSource] = useState<{
    fromGroupId: string;
    photoIdx: number;
  } | null>(null);

  // 닫힐 때 이전 저장 위치를 비워 재오픈 로딩 중 옛 folderId가 전송되는 것을 막습니다.
  useEffect(() => {
    if (!isOpen) setStorageInfo(null);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    if (initialMode === 'sample' && step === 'checklist' && groups.length === 0) {
      void handleLoadSampleThreePhotos();
    }
  }, [isOpen, initialMode]);

  if (!isOpen) return null;

  const updateGroupField = <K extends keyof UploadProductGroup>(
    groupIdx: number,
    key: K,
    value: UploadProductGroup[K]
  ) => {
    setGroups((prev) => prev.map((it, idx) => (idx === groupIdx ? { ...it, [key]: value } : it)));
  };

  const resetAndClose = () => {
    if (submitting || isAnalyzingLocal) return;
    userTouchedGroupsRef.current = false;
    setStep('checklist');
    setGroups([]);
    setShowTipBox(false);
    setStorageInfo(null);
    onClose();
  };

  // 서버 Gemini Vision 정밀 자동 그룹 분류 실행 (사진 업로드 시 자동 실행 + 수동 재실행 겸용)
  const runServerAiRegroupOnPhotos = async (
    targetPhotos: AnalyzedUploadPhoto[],
    options: { silentFallback?: boolean; respectUserEdits?: boolean } = {}
  ) => {
    if (targetPhotos.length <= 1) return;
    setIsAiRegrouping(true);
    try {
      const res = await apiFetch<{
        groups: number[][];
        roles: Record<string, string>;
      }>('/api/products/ai-group-photos', {
        method: 'POST',
        body: JSON.stringify({
          thumbnails: targetPhotos.map((p, idx) => ({
            index: idx,
            base64: p.thumbBase64 || p.base64,
            mimeType: 'image/jpeg',
          })),
        }),
      });

      if (options.respectUserEdits && userTouchedGroupsRef.current) {
        return;
      }

      const used = new Set<number>();
      const rebuilt: UploadProductGroup[] = [];
      for (const idxs of res.groups || []) {
        const chunk: AnalyzedUploadPhoto[] = [];
        for (const idx of idxs) {
          if (targetPhotos[idx] && !used.has(idx)) {
            used.add(idx);
            const aiRole = res.roles?.[String(idx)];
            const mappedRole: DetectedShotRole =
              aiRole === 'care_label'
                ? 'care_label'
                : aiRole === 'brand_tag'
                ? 'brand_tag'
                : aiRole === 'front'
                ? 'front'
                : 'back_or_detail';
            chunk.push({
              ...targetPhotos[idx],
              shotRole: mappedRole,
              isFullGarment: mappedRole === 'front' || mappedRole === 'back_or_detail',
            });
          }
        }
        if (chunk.length > 0) rebuilt.push(makeEmptyGroup(chunk));
      }
      const leftovers = targetPhotos.filter((_, idx) => !used.has(idx));
      if (leftovers.length > 0) rebuilt.push(makeEmptyGroup(leftovers));

      if (rebuilt.length > 0) {
        setGroups(rebuilt);
        toast.success(
          `AI가 사진 ${targetPhotos.length}장을 ${rebuilt.length}개 상품으로 자동 분류했습니다.`,
          '확인 후 하단 [업로드 및 AI 데이터 생성 시작] 버튼을 눌러주세요.'
        );
      }
    } catch (err: any) {
      if (!options.silentFallback) {
        toast.info('안내', err?.message || '현재 자동 분류 결과를 유지합니다.');
      }
    } finally {
      setIsAiRegrouping(false);
    }
  };

  /**
   * 중요: 반드시 <input onChange>에서 `Array.from(e.target.files)`로 먼저 배열 복사본을 뜬 뒤 넘겨받습니다.
   */
  const handleLoadFilesIntoGrouping = async (
    pickedFiles: File[],
    mode: 'replace' | 'append_groups' = 'replace'
  ) => {
    if (!pickedFiles || pickedFiles.length === 0) return;

    const imageFiles = pickedFiles.filter(isSupportedImageFile);
    if (imageFiles.length === 0) {
      toast.error(
        '지원되는 이미지 파일을 찾지 못했습니다.',
        'JPG, PNG, WEBP, HEIC(아이폰) 등의 사진 파일을 선택해 주세요.'
      );
      return;
    }

    setIsAnalyzingLocal(true);
    setDecodeProgress({ done: 0, total: imageFiles.length });
    if (mode === 'replace') {
      userTouchedGroupsRef.current = false;
    }

    try {
      const analyzed = await analyzeFilesForBulkUpload(imageFiles, (done, total) => {
        setDecodeProgress({ done, total });
      });

      if (analyzed.length === 0) {
        toast.error('이미지를 읽지 못했습니다.', '파일이 손상되었거나 지원하지 않는 형식입니다.');
        return;
      }

      const fastGrouped = autoGroupAnalyzedPhotos(analyzed);
      const nextGroups =
        mode === 'append_groups' ? [...groups, ...fastGrouped] : fastGrouped;

      setGroups(nextGroups);
      setStep('grouping');

      // 하위 폴더가 이미 명확히 나뉜 경우(2폴더 이상)는 폴더 경계를 그대로 신뢰하고,
      // 낱장 다중 업로드(2장 이상)인 경우 즉시 서버 Gemini AI 그룹 분류를 자동 가동!
      const folderCount = new Set(analyzed.map((p) => p.folderName).filter(Boolean)).size;
      if (mode === 'replace' && analyzed.length >= 2 && folderCount < 2) {
        void runServerAiRegroupOnPhotos(analyzed, {
          silentFallback: true,
          respectUserEdits: true,
        });
      } else {
        toast.success(
          `사진 ${analyzed.length}장이 ${fastGrouped.length}개 상품으로 분류되었습니다.`,
          '하단 [업로드 및 AI 데이터 생성 시작]을 누르면 상품명·브랜드·소재·디테일컷이 생성됩니다.'
        );
      }
    } catch (err: any) {
      toast.error('사진 불러오기 오류', err?.message || '이미지 처리 중 오류가 발생했습니다.');
    } finally {
      setIsAnalyzingLocal(false);
    }
  };

  const handleLoadSampleThreePhotos = async () => {
    setIsAnalyzingLocal(true);
    userTouchedGroupsRef.current = false;
    try {
      const samplePhotos = await createSampleProductThreePhotos();
      setGroups([makeEmptyGroup(samplePhotos)]);
      setStep('grouping');
      toast.info(
        '샘플 상품 3종(정면 · 브랜드택 · 소재라벨)이 로드되었습니다.',
        '하단 [업로드 및 AI 데이터 생성 시작] 버튼을 눌러 확인하세요.'
      );
    } finally {
      setIsAnalyzingLocal(false);
    }
  };

  const handleAppendPhotosToGroup = async (groupId: string, pickedFiles: File[]) => {
    const imageFiles = pickedFiles.filter(isSupportedImageFile);
    if (!imageFiles.length || !groupId) return;
    userTouchedGroupsRef.current = true;
    const analyzed = await analyzeFilesForBulkUpload(imageFiles);
    setGroups((prev) =>
      prev.map((g) =>
        g.groupId === groupId ? { ...g, photos: [...g.photos, ...analyzed].slice(0, 12) } : g
      )
    );
  };

  const handleSplitGroupAt = (groupIdx: number, splitPhotoIdx: number) => {
    userTouchedGroupsRef.current = true;
    setGroups((prev) => {
      const target = prev[groupIdx];
      if (!target || splitPhotoIdx <= 0 || splitPhotoIdx >= target.photos.length) return prev;
      const head = { ...target, photos: target.photos.slice(0, splitPhotoIdx) };
      const tail = makeEmptyGroup(target.photos.slice(splitPhotoIdx));
      const next = [...prev];
      next.splice(groupIdx, 1, head, tail);
      return next;
    });
  };

  const handleMergeWithUpperGroup = (groupIdx: number) => {
    if (groupIdx <= 0) return;
    userTouchedGroupsRef.current = true;
    setGroups((prev) => {
      const upper = prev[groupIdx - 1];
      const current = prev[groupIdx];
      const merged = {
        ...upper,
        photos: [...upper.photos, ...current.photos],
      };
      const next = [...prev];
      next.splice(groupIdx - 1, 2, merged);
      return next;
    });
  };

  const handleDropPhoto = (toGroupId: string, toPhotoIdx?: number) => {
    if (!draggedSource) return;
    userTouchedGroupsRef.current = true;
    const { fromGroupId, photoIdx: fromIdx } = draggedSource;
    setDraggedSource(null);

    setGroups((prev) => {
      const next = prev.map((g) => ({ ...g, photos: [...g.photos] }));
      const srcGroup = next.find((g) => g.groupId === fromGroupId);
      const dstGroup = next.find((g) => g.groupId === toGroupId);
      if (!srcGroup || !dstGroup || !srcGroup.photos[fromIdx]) return prev;

      const [moved] = srcGroup.photos.splice(fromIdx, 1);
      if (toPhotoIdx === undefined || toPhotoIdx < 0 || toPhotoIdx > dstGroup.photos.length) {
        dstGroup.photos.push(moved);
      } else {
        dstGroup.photos.splice(toPhotoIdx, 0, moved);
      }
      return next.filter((g) => g.photos.length > 0 || g.groupId === toGroupId);
    });
  };

  // 전체 그룹 일괄 업로드 및 서버 AI 분석 큐 가동
  const handleUploadAllGroups = async () => {
    const validGroups = groups.filter((g) => g.photos.length > 0);
    if (validGroups.length === 0 || submitting) return;

    setSubmitting(true);
    setSubmitProgress({ current: 0, total: validGroups.length });
    // 업로드 시작 시점의 저장 위치를 고정: 도중에 다른 기기에서 작업 폴더를 바꿔도 이 묶음은 화면에 보이던 위치로 들어갑니다.
    const lockedFolder = storageInfo ? { folderId: storageInfo.activeFolderId } : {};

    let successCount = 0;
    try {
      for (let i = 0; i < validGroups.length; i++) {
        const g = validGroups[i];
        setSubmitProgress({ current: i + 1, total: validGroups.length });

        const realSize = [g.chestWidth.trim(), g.totalLength.trim()].filter(Boolean).join(',');
        const isSample = g.photos[0]?.fileName?.startsWith('sample_');

        // 모달 동기 누끼 대기를 제거하고 applyNukki 플래그를 전달해 서버 백그라운드가 Gemini 분석·디테일컷과 3중 병렬 처리하도록 위임
        await apiFetch('/api/products', {
          method: 'POST',
          body: JSON.stringify({
            ...lockedFolder,
            productCode: g.productCode.trim(),
            base64Photos: g.photos.map((p, idx) => ({
              base64: p.base64,
              mimeType: p.mimeType,
              role: 'original',
              label: SHOT_ROLE_LABELS[p.shotRole] || `원본 ${idx + 1}`,
            })),
            nukkiDataUrl: g.nukkiDataUrl,
            applyNukki: g.applyNukki,
            realSize: realSize || (isSample ? '59,71' : ''),
            salePrice: g.salePrice.replace(/[^0-9]/g, '') || (isSample ? '45000' : ''),
            defect: g.defect,
            autoGenerateDetailCuts: autoDetailCuts,
          }),
        });
        successCount++;
      }

      toast.success(
        `총 ${successCount}개 상품 등록 완료. AI 데이터 생성이 시작되었습니다.`,
        '약 8~15초 내 브랜드·소재·상품명·누끼·8부위 디테일컷이 스튜디오 카드에 자동 반영됩니다.'
      );
      userTouchedGroupsRef.current = false;
      setStep('checklist');
      setGroups([]);
      setStorageInfo(null);
      onUploaded(successCount);
      onClose();
    } catch (err: any) {
      toast.error(
        `업로드 중 오류 (${successCount}/${validGroups.length}건 완료)`,
        err?.message
      );
      if (successCount > 0) onUploaded(successCount);
    } finally {
      setSubmitting(false);
      setStorageRefreshKey((k) => k + 1); // 다음 품번 미리보기 갱신
    }
  };

  const totalPhotosCount = groups.reduce((acc, g) => acc + g.photos.length, 0);
  const validGroupCount = groups.filter((g) => g.photos.length > 0).length;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      onClick={function (e) {
        if (e.target === e.currentTarget) resetAndClose();
      }}
      onDragOver={(e) => {
        e.preventDefault();
        if (!draggedSource) setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        if (draggedSource) return;
        void extractFilesFromDataTransfer(e.dataTransfer).then((files) =>
          handleLoadFilesIntoGrouping(files, step === 'grouping' ? 'append_groups' : 'replace')
        );
      }}
    >
      {/* ==================== STEP 1: 필수 3종 사진 체크 가이드 모달 ==================== */}
      {step === 'checklist' ? (
        <div
          className={`bg-white rounded-3xl max-w-xl w-full p-6 sm:p-8 shadow-2xl border-2 relative text-center transition ${
            isDragOver ? 'border-emerald-500 ring-4 ring-emerald-500/20' : 'border-slate-200'
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            aria-label="닫기"
            onClick={resetAndClose}
            className="absolute top-4 right-4 p-2 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>

          <h3 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
            상품당 3가지 사진을 준비하셨나요?
          </h3>
          <p className="text-xs sm:text-sm text-slate-500 mt-1.5">
            여러 장을 한 번에 올려도 정면·브랜드택·소재 라벨 흐름을 인식해 상품별로 자동 분류합니다.
          </p>

          {/* 3종 필수 사진 시각 카드 */}
          <div className="grid grid-cols-3 gap-3 sm:gap-4 my-5">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 flex flex-col items-center">
              <div className="w-full aspect-square rounded-xl bg-white border border-slate-200 flex flex-col items-center justify-center p-2 relative overflow-hidden">
                <span className="absolute top-1.5 left-1.5 w-5 h-5 rounded-full bg-emerald-600 text-white text-[11px] font-black flex items-center justify-center">
                  1
                </span>
                <Shirt className="w-8 h-8 text-slate-700 stroke-[1.75]" />
                <div className="text-[10px] font-bold text-emerald-700 mt-1.5">상품 시작 기준</div>
              </div>
              <div className="text-xs sm:text-sm font-extrabold text-slate-800 mt-2.5">정면 전체샷</div>
              <div className="text-[11px] text-slate-500">핏 · 색상 · 디테일컷</div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 flex flex-col items-center">
              <div className="w-full aspect-square rounded-xl bg-white border border-slate-200 flex flex-col items-center justify-center p-2 relative">
                <span className="absolute top-1.5 left-1.5 w-5 h-5 rounded-full bg-slate-800 text-white text-[11px] font-black flex items-center justify-center">
                  2
                </span>
                <div className="px-2.5 py-1.5 rounded border-2 border-slate-800 text-[11px] font-black tracking-tight text-slate-900">
                  BRAND
                  <div className="text-[9px] text-rose-600 font-extrabold">LARGE</div>
                </div>
              </div>
              <div className="text-xs sm:text-sm font-extrabold text-slate-800 mt-2.5">브랜드 택</div>
              <div className="text-[11px] text-slate-500">브랜드 · 표기사이즈</div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 flex flex-col items-center">
              <div className="w-full aspect-square rounded-xl bg-white border border-slate-200 flex flex-col items-center justify-center p-2 relative">
                <span className="absolute top-1.5 left-1.5 w-5 h-5 rounded-full bg-slate-800 text-white text-[11px] font-black flex items-center justify-center">
                  3
                </span>
                <div className="px-2 py-1.5 rounded bg-slate-100 border border-slate-300 text-[10px] font-mono font-bold text-slate-800 leading-tight">
                  면 100%
                  <div className="text-[9px] text-slate-500 mt-0.5">30° 중성</div>
                </div>
              </div>
              <div className="text-xs sm:text-sm font-extrabold text-slate-800 mt-2.5">소재 라벨</div>
              <div className="text-[11px] text-slate-500">혼용률 · 상품 끝 구분</div>
            </div>
          </div>

          {/* 업로드 진입 버튼 영역 (브라우저 순정 <label> 직접 연결로 인풋 이벤트 유실 0% 보장) */}
          <div className="space-y-2.5">
            <label
              className={`w-full py-3.5 px-5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-sm sm:text-base shadow-xs flex items-center justify-center gap-2 transition ${
                isAnalyzingLocal ? 'opacity-70 pointer-events-none' : 'cursor-pointer'
              }`}
            >
              <input
                type="file"
                accept="image/*,.heic,.heif,.jfif,.webp,.avif"
                multiple
                disabled={isAnalyzingLocal}
                className="sr-only"
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  const picked = Array.from(e.target.files || []);
                  e.target.value = '';
                  void handleLoadFilesIntoGrouping(picked, 'replace');
                }}
              />
              {isAnalyzingLocal ? (
                <>
                  <RefreshCw className="w-5 h-5 animate-spin" />
                  <span>
                    사진 읽고 자동 분류 중 ({decodeProgress.done}/{decodeProgress.total}장)...
                  </span>
                </>
              ) : (
                <>
                  <Upload className="w-5 h-5" />
                  <span>사진 대량 선택 (또는 여기에 드래그)</span>
                </>
              )}
            </label>

            <label
              className={`w-full py-2.5 px-4 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs flex items-center justify-center gap-1.5 ${
                isAnalyzingLocal ? 'opacity-60 pointer-events-none' : 'cursor-pointer'
              }`}
            >
              <input
                type="file"
                multiple
                disabled={isAnalyzingLocal}
                {...({ webkitdirectory: '', directory: '' } as any)}
                className="sr-only"
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  const picked = Array.from(e.target.files || []);
                  e.target.value = '';
                  void handleLoadFilesIntoGrouping(picked, 'replace');
                }}
              />
              <FolderOpen className="w-4 h-4 text-emerald-600" />
              <span>상품별로 정리된 상위 폴더 통째로 올리기</span>
            </label>
          </div>

          {/* 하단 샘플 상품 체험 영역 */}
          <div className="mt-5 p-3.5 rounded-2xl bg-slate-50 border border-slate-200/90 flex flex-col sm:flex-row items-center justify-between gap-2.5 text-left">
            <span className="text-xs text-slate-600">
              준비된 의류 사진이 없다면 샘플 3종으로 자동 분류와 분석 결과를 확인해 보세요.
            </span>
            <button
              type="button"
              disabled={isAnalyzingLocal}
              onClick={() => void handleLoadSampleThreePhotos()}
              className="px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-slate-800 hover:bg-slate-100 text-xs font-bold whitespace-nowrap transition cursor-pointer shrink-0"
            >
              샘플 이미지(3종) 불러오기
            </button>
          </div>
        </div>
      ) : (
        /* ==================== STEP 2: 대량 이미지 상품별 분류 & 수동 보정 보드 ==================== */
        <div
          className="bg-slate-50 rounded-3xl max-w-6xl w-full h-[90vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden relative"
          onClick={(e) => e.stopPropagation()}
        >
          {/* 업로드 전송 진행 시 명확한 전면 오버레이 */}
          {submitting && (
            <div className="absolute inset-0 z-30 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-6">
              <div className="bg-white rounded-3xl p-7 max-w-md w-full text-center shadow-2xl border border-slate-200 space-y-3">
                <RefreshCw className="w-9 h-9 text-emerald-600 animate-spin mx-auto" />
                <div className="text-lg font-extrabold text-slate-900 tabular-nums">
                  클라우드 업로드 및 AI 분석 시작 중 ({submitProgress.current}/{submitProgress.total}번째 상품)
                </div>
                <p className="text-xs text-slate-500 leading-relaxed">
                  사진을 클라우드에 저장하고 서버 AI 분석 대기열에 등록하고 있습니다.
                </p>
                <div className="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 transition-all duration-300"
                    style={{
                      width: `${Math.round(
                        (submitProgress.current / Math.max(1, submitProgress.total)) * 100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {/* 상단 고정 헤더 바 */}
          <div className="bg-white border-b border-slate-200 px-5 sm:px-7 py-4 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="text-lg font-extrabold text-slate-900 whitespace-nowrap">상품 분류 확인</h3>
              <span className="px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200/70 text-emerald-800 text-xs font-extrabold whitespace-nowrap shrink-0 tabular-nums">
                총 {totalPhotosCount}장 → {validGroupCount}개 상품
              </span>
              {isAiRegrouping && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-900 text-emerald-300 text-xs font-extrabold whitespace-nowrap shrink-0">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>AI 자동 그룹 분류 중...</span>
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowTipBox((v) => !v)}
                className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                <HelpCircle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span>분류 도움말</span>
              </button>

              <div className="hidden sm:inline-flex h-8 items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-bold shrink-0">
                {[3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => {
                      userTouchedGroupsRef.current = true;
                      setGroups((prev) => regroupByFixedChunkSize(prev, n));
                    }}
                    className="h-full px-2 rounded-md hover:bg-white text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer"
                  >
                    {n}장씩
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={isAiRegrouping || totalPhotosCount <= 1}
                onClick={() => {
                  userTouchedGroupsRef.current = false;
                  void runServerAiRegroupOnPhotos(groups.flatMap((g) => g.photos));
                }}
                className="h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                <Bot className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>{isAiRegrouping ? 'AI 분류 중...' : 'AI 정밀 다시묶기'}</span>
              </button>

              <button
                type="button"
                aria-label="닫기"
                disabled={submitting}
                onClick={resetAndClose}
                className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0 transition cursor-pointer"
                title="닫기"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* 안내 배너 & 수정 팁 */}
          <div className="px-5 sm:px-7 pt-4 space-y-2.5 shrink-0">
            <StorageLocationChip tone="light" refreshKey={storageRefreshKey} onChanged={setStorageInfo} />
            <div className="px-4 py-2.5 rounded-2xl bg-slate-100 border border-slate-200 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
              <span>
                같은 상품끼리 묶였는지 확인하세요. 잘못 묶인 사진은 <strong>드래그</strong>하거나 사진 사이 <strong>분리 아이콘</strong>으로 나눌 수 있습니다.
              </span>
              <label className="inline-flex items-center gap-1.5 font-bold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoDetailCuts}
                  onChange={(e) => setAutoDetailCuts(e.target.checked)}
                  className="w-3.5 h-3.5 accent-emerald-600"
                />
                <span>8부위 디테일컷 4장 합본 자동생성(무료)</span>
              </label>
            </div>

            {showTipBox && (
              <div className="p-4 rounded-2xl bg-white border border-slate-200 text-xs text-slate-600 grid grid-cols-1 sm:grid-cols-3 gap-3 shadow-2xs">
                <div>
                  <strong className="text-slate-900">1) 두 상품이 하나로 합쳐졌을 때</strong>
                  <p className="mt-0.5">새 상품이 시작되는 정면 사진 왼쪽의 <strong>[분리] 아이콘</strong>을 누르면 아래 행으로 나뉩니다.</p>
                </div>
                <div>
                  <strong className="text-slate-900">2) 한 상품이 위·아래로 나뉘었을 때</strong>
                  <p className="mt-0.5">아래 행 우측의 <strong>[위 그룹 합치기]</strong> 버튼을 누르거나 사진을 위로 드래그하세요.</p>
                </div>
                <div>
                  <strong className="text-slate-900">3) 대표(1번) 사진 순서를 바꿀 때</strong>
                  <p className="mt-0.5">원하는 정면 사진을 해당 행의 맨 앞(1번 자리)으로 드래그해 이동하세요.</p>
                </div>
              </div>
            )}
          </div>

          {/* 상품 그룹 카드 스크롤 목록 */}
          <div className="flex-1 overflow-y-auto px-5 sm:px-7 py-4 space-y-3.5">
            {groups.map((group, gIdx) => {
              const check = evaluateGroupThreePhotoChecklist(group);

              return (
                <div
                  key={group.groupId}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => handleDropPhoto(group.groupId)}
                  className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-2xs hover:border-emerald-300 transition"
                >
                  <div className="flex items-start gap-4">
                    <div className="w-8 pt-1 text-sm font-black text-slate-800 shrink-0 text-center tabular-nums">
                      {gIdx + 1}
                    </div>

                    <div className="flex-1 min-w-0 space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap shrink-0 ${
                            check.passed
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border border-amber-200'
                          }`}
                        >
                          {check.passed ? (
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                          ) : (
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                          )}
                          <span>{check.badgeText}</span>
                        </span>

                        <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 ml-auto whitespace-nowrap cursor-pointer">
                          <input
                            type="checkbox"
                            checked={group.applyNukki}
                            onChange={(e) =>
                              setGroups((prev) =>
                                prev.map((it, idx) =>
                                  idx === gIdx ? { ...it, applyNukki: e.target.checked } : it
                                )
                              )
                            }
                            className="w-3.5 h-3.5 accent-emerald-600"
                          />
                          <span>1번 사진 흰배경 누끼 자동생성 (백그라운드 병렬)</span>
                        </label>
                      </div>

                      {/* 가로 썸네일 나열 + 사진 사이 분리 버튼 */}
                      <div className="flex flex-wrap items-center gap-2">
                        {group.photos.map((photo, pIdx) => (
                          <div key={photo.id} className="flex items-center gap-1.5">
                            {pIdx > 0 && (
                              <button
                                type="button"
                                onClick={() => handleSplitGroupAt(gIdx, pIdx)}
                                title="여기서부터 다음 상품으로 나누기"
                                className="w-6 h-12 rounded-lg border border-dashed border-slate-300 hover:border-emerald-500 hover:bg-emerald-50 text-slate-400 hover:text-emerald-700 flex items-center justify-center transition cursor-pointer"
                              >
                                <Scissors className="w-3.5 h-3.5" />
                              </button>
                            )}

                            <div
                              draggable
                              onDragStart={() =>
                                setDraggedSource({
                                  fromGroupId: group.groupId,
                                  photoIdx: pIdx,
                                })
                              }
                              onDragOver={(e) => e.preventDefault()}
                              onDrop={(e) => {
                                e.stopPropagation();
                                handleDropPhoto(group.groupId, pIdx);
                              }}
                              className={`relative w-24 h-28 sm:w-28 sm:h-32 rounded-xl overflow-hidden border-2 cursor-grab active:cursor-grabbing group ${
                                pIdx === 0 ? 'border-emerald-500' : 'border-slate-200'
                              }`}
                            >
                              <img
                                src={photo.dataUrl}
                                alt={photo.fileName}
                                className="w-full h-full object-cover pointer-events-none"
                              />
                              <span
                                className={`absolute bottom-1 left-1 px-1.5 py-0.5 rounded text-[10px] font-bold text-white ${
                                  pIdx === 0 ? 'bg-emerald-600' : 'bg-slate-900/75'
                                }`}
                              >
                                {pIdx === 0 ? '정면대표' : SHOT_ROLE_LABELS[photo.shotRole]}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  userTouchedGroupsRef.current = true;
                                  setGroups((prev) =>
                                    prev
                                      .map((it, idx) =>
                                        idx === gIdx
                                          ? {
                                              ...it,
                                              photos: it.photos.filter((_, i) => i !== pIdx),
                                            }
                                          : it
                                      )
                                      .filter((it) => it.photos.length > 0)
                                  );
                                }}
                                className="absolute top-1 right-1 p-1 rounded-md bg-black/65 text-white opacity-0 group-hover:opacity-100 transition cursor-pointer"
                                title="이 사진 제외"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* 그룹별 선택 입력(관리품번 · 판매가 · 실측 · 하자메모) */}
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5 truncate">
                            관리품번 (보관관리 · 선택)
                          </label>
                          <input
                            type="text"
                            value={group.productCode}
                            onChange={(e) => updateGroupField(gIdx, 'productCode', e.target.value)}
                            placeholder={storageInfo?.nextCode ? `비우면 자동 발급 (${storageInfo.nextCode}~)` : '예: A-01, MC9-001 (미입력 시 비움)'}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-mono focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5 truncate">
                            판매가 (원 · 선택)
                          </label>
                          <input
                            type="text"
                            value={group.salePrice}
                            onChange={(e) => updateGroupField(gIdx, 'salePrice', e.target.value)}
                            placeholder="판매가 (원, 선택)"
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs tabular-nums focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5 truncate">
                            가슴/허리 단면 (cm)
                          </label>
                          <input
                            type="number"
                            value={group.chestWidth}
                            onChange={(e) => updateGroupField(gIdx, 'chestWidth', e.target.value)}
                            placeholder="가슴/허리 단면(cm)"
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs tabular-nums focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5 truncate">
                            총장 (cm)
                          </label>
                          <input
                            type="number"
                            value={group.totalLength}
                            onChange={(e) => updateGroupField(gIdx, 'totalLength', e.target.value)}
                            placeholder="총장(cm)"
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs tabular-nums focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5 truncate">
                            하자 메모 (선택)
                          </label>
                          <input
                            type="text"
                            value={group.defect}
                            onChange={(e) => updateGroupField(gIdx, 'defect', e.target.value)}
                            placeholder="하자 메모 (선택)"
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                          />
                        </div>
                      </div>
                    </div>

                    {/* 우측 그룹 액션 아이콘 버튼 열 */}
                    <div className="flex flex-col items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          userTouchedGroupsRef.current = true;
                          setGroups((prev) => prev.filter((_, idx) => idx !== gIdx));
                        }}
                        title="이 상품 그룹 삭제"
                        className="p-2 rounded-xl text-slate-400 hover:bg-rose-50 hover:text-rose-600 transition cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>

                      <label
                        title="이 상품에 사진 추가하기"
                        onClick={(e) => e.stopPropagation()}
                        className="p-2 rounded-xl text-slate-500 hover:bg-emerald-50 hover:text-emerald-700 transition cursor-pointer"
                      >
                        <input
                          type="file"
                          accept="image/*,.heic,.heif,.jfif,.webp,.avif"
                          multiple
                          className="sr-only"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const picked = Array.from(e.target.files || []);
                            e.target.value = '';
                            void handleAppendPhotosToGroup(group.groupId, picked);
                          }}
                        />
                        <Plus className="w-4 h-4" />
                      </label>

                      {gIdx > 0 && (
                        <button
                          type="button"
                          onClick={() => handleMergeWithUpperGroup(gIdx)}
                          title="위 상품 그룹에 합치기"
                          className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition cursor-pointer"
                        >
                          <ArrowUp className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {/* 하단 추가 사진 불러오기 */}
            <div className="flex justify-center pt-2 pb-4">
              <label
                onClick={(e) => e.stopPropagation()}
                className={`px-4 py-2.5 rounded-xl border border-dashed border-slate-300 bg-white hover:border-emerald-500 text-xs font-bold text-slate-600 flex items-center gap-1.5 ${
                  isAnalyzingLocal ? 'opacity-60 pointer-events-none' : 'cursor-pointer'
                }`}
              >
                <input
                  type="file"
                  accept="image/*,.heic,.heif,.jfif,.webp,.avif"
                  multiple
                  disabled={isAnalyzingLocal}
                  className="sr-only"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const picked = Array.from(e.target.files || []);
                    e.target.value = '';
                    void handleLoadFilesIntoGrouping(picked, 'append_groups');
                  }}
                />
                <Plus className="w-4 h-4 text-emerald-600" />
                <span>다른 상품 사진 추가로 더 불러오기</span>
              </label>
            </div>
          </div>

          {/* 하단 고정 메인 실행 바 */}
          <div className="bg-white border-t border-slate-200 px-5 sm:px-7 py-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 shrink-0">
            <div className="text-xs text-slate-600 tabular-nums">
              <strong className="text-slate-900">
                준비 완료: 총 {validGroupCount}개 상품 ({totalPhotosCount}장)
              </strong>{' '}
              · 업로드 시 클라우드 저장과 AI 상품 데이터 생성이 시작됩니다.
            </div>
            <div className="flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                disabled={submitting}
                onClick={resetAndClose}
                className="h-11 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs sm:text-sm font-bold text-slate-700 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                disabled={submitting || validGroupCount === 0}
                onClick={() => void handleUploadAllGroups()}
                className="h-11 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-extrabold shadow-xs inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer"
              >
                <Upload className="w-4 h-4 shrink-0" />
                <span>
                  {submitting
                    ? `업로드 진행 중 (${submitProgress.current}/${submitProgress.total})...`
                    : `${validGroupCount}개 상품 업로드 및 AI 데이터 생성 시작`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
