import { Camera, Check, ImagePlus, RotateCcw, Wand2, X } from 'lucide-react';

export interface DraftShootPhoto {
  dataUrl: string;
  base64: string;
  mimeType: string;
}

interface MobileShootStageProps {
  photos: DraftShootPhoto[];
  nukkiDataUrl: string;
  isRemovingBg: boolean;
  onPickFiles: (files: File[]) => void;
  onRemovePhoto: (idx: number) => void;
  onSetMainPhoto: (idx: number) => void;
  onGenerateNukki: () => void;
  onClearNukki: () => void;
}

const GUIDE_STEPS = ['정면', '뒷면', '브랜드택', '케어라벨'] as const;
const MAX_PHOTOS = 10;

/**
 * [MobileShootStage]
 * 모바일 촬영모드(/m) 전용 카메라 뷰파인더 · 필름스트립 스테이지
 *
 * 왜 0장/1장 이상 2단계로 분리하는가:
 * - 옷을 처음 놓았을 때는 시선을 중앙 셔터 한 곳에 집중시켜 1초 안에 촬영을 시작하고,
 * - 1장 이상 찍힌 뒤에는 대표 썸네일·추가 촬영·누끼·순서 변경을 한 손으로 즉시 처리할 수 있게 하기 위함입니다.
 */
export function MobileShootStage({
  photos,
  nukkiDataUrl,
  isRemovingBg,
  onPickFiles,
  onRemovePhoto,
  onSetMainPhoto,
  onGenerateNukki,
  onClearNukki,
}: MobileShootStageProps) {
  const canAddMore = photos.length < MAX_PHOTOS;

  return (
    <section className="space-y-3" aria-label="상품 촬영 스테이지">
      {/* 상단 4컷 촬영 가이드 바 */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
          {GUIDE_STEPS.map((label, idx) => {
            const done = photos.length > idx;
            return (
              <span
                key={label}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-bold whitespace-nowrap shrink-0 transition ${
                  done
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-900 border-slate-800 text-slate-500'
                }`}
              >
                {done ? (
                  <Check className="w-3 h-3 shrink-0" />
                ) : (
                  <span className="text-[10px] tabular-nums">{idx + 1}</span>
                )}
                <span>{label}</span>
              </span>
            );
          })}
        </div>
        <span className="text-xs font-extrabold text-slate-300 tabular-nums whitespace-nowrap shrink-0">
          <span className={photos.length > 0 ? 'text-emerald-400' : 'text-slate-400'}>
            {photos.length}
          </span>
          <span className="text-slate-500"> / {MAX_PHOTOS}</span>
        </span>
      </div>

      {/* Case 1: 사진 0장 — 카메라 뷰파인더 스테이지 */}
      {photos.length === 0 ? (
        <div className="relative rounded-3xl bg-slate-900 border border-slate-800 p-6 flex flex-col items-center gap-5">
          {/* 4모서리 뷰파인더 코너 브래킷 */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-3.5 left-3.5 w-5 h-5 border-t-2 border-l-2 border-emerald-400/70 rounded-tl-md"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-3.5 right-3.5 w-5 h-5 border-t-2 border-r-2 border-emerald-400/70 rounded-tr-md"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-3.5 left-3.5 w-5 h-5 border-b-2 border-l-2 border-emerald-400/70 rounded-bl-md"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-3.5 right-3.5 w-5 h-5 border-b-2 border-r-2 border-emerald-400/70 rounded-br-md"
          />

          {/* 중앙 이중 링 카메라 셔터 */}
          <label className="w-full py-4 flex flex-col items-center justify-center gap-3 cursor-pointer select-none">
            <span className="w-20 h-20 rounded-full border-4 border-slate-700 p-1.5 flex items-center justify-center">
              <span className="w-full h-full rounded-full bg-white active:scale-95 text-slate-950 flex items-center justify-center transition-transform">
                <Camera className="w-8 h-8" />
              </span>
            </span>
            <span className="text-center space-y-0.5">
              <span className="block text-base font-extrabold text-white">
                카메라로 촬영하기
              </span>
              <span className="block text-xs text-slate-400">
                1장씩 연속 촬영 · 정면부터 찍으세요
              </span>
            </span>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                const picked = Array.from(e.target.files || []);
                e.target.value = '';
                if (picked.length > 0) onPickFiles(picked);
              }}
            />
          </label>

          {/* 하단 앨범 다중 선택 보조 버튼 */}
          <label className="w-full min-h-11 px-4 py-2.5 rounded-2xl bg-slate-950/70 hover:bg-slate-800 active:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer">
            <ImagePlus className="w-4 h-4 text-slate-300 shrink-0" />
            <span>앨범에서 여러 장 불러오기</span>
            <input
              type="file"
              accept="image/*,.heic,.heif,.jfif,.webp"
              multiple
              className="hidden"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                const picked = Array.from(e.target.files || []);
                e.target.value = '';
                if (picked.length > 0) onPickFiles(picked);
              }}
            />
          </label>
        </div>
      ) : (
        /* Case 2: 사진 1장 이상 — 대표 프리뷰 + 가로 필름스트립 */
        <div className="space-y-2.5">
          <div className="rounded-2xl bg-slate-900 border border-slate-800 p-3 flex items-stretch gap-3">
            {/* 좌측 대표 썸네일 */}
            <div
              className={`aspect-[3/4] w-32 sm:w-36 shrink-0 rounded-xl overflow-hidden border relative ${
                nukkiDataUrl
                  ? 'border-emerald-500/70 bg-white'
                  : 'border-slate-700 bg-slate-950'
              }`}
            >
              <img
                src={nukkiDataUrl || photos[0].dataUrl}
                alt={nukkiDataUrl ? '흰배경 누끼 대표 사진' : '1번 대표 사진'}
                className="w-full h-full object-cover"
              />
              <span
                className={`absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-extrabold whitespace-nowrap ${
                  nukkiDataUrl
                    ? 'bg-emerald-500 text-slate-950'
                    : 'bg-slate-950/85 text-emerald-300 border border-emerald-500/40'
                }`}
              >
                {nukkiDataUrl ? '누끼 대표' : '1번 대표'}
              </span>
            </div>

            {/* 우측 액션 스택 */}
            <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
              <label
                className={`w-full min-h-11 px-3 py-2 rounded-xl border text-xs font-extrabold flex items-center justify-center gap-1.5 whitespace-nowrap transition ${
                  canAddMore
                    ? 'bg-slate-800 hover:bg-slate-700 active:bg-slate-700 border-slate-700 text-white cursor-pointer'
                    : 'bg-slate-900 border-slate-800 text-slate-500 opacity-60 pointer-events-none'
                }`}
              >
                <Camera className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>카메라 추가 촬영</span>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={!canAddMore}
                  className="hidden"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const picked = Array.from(e.target.files || []);
                    e.target.value = '';
                    if (picked.length > 0) onPickFiles(picked);
                  }}
                />
              </label>

              <label
                className={`w-full min-h-11 px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition ${
                  canAddMore
                    ? 'bg-slate-950/70 hover:bg-slate-800 active:bg-slate-800 border-slate-700 text-slate-200 cursor-pointer'
                    : 'bg-slate-900 border-slate-800 text-slate-500 opacity-60 pointer-events-none'
                }`}
              >
                <ImagePlus className="w-4 h-4 text-slate-300 shrink-0" />
                <span>앨범 추가 선택</span>
                <input
                  type="file"
                  accept="image/*,.heic,.heif,.jfif,.webp"
                  multiple
                  disabled={!canAddMore}
                  className="hidden"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const picked = Array.from(e.target.files || []);
                    e.target.value = '';
                    if (picked.length > 0) onPickFiles(picked);
                  }}
                />
              </label>

              {nukkiDataUrl ? (
                <button
                  type="button"
                  disabled={isRemovingBg}
                  onClick={onClearNukki}
                  className="w-full min-h-11 px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-50 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                  <span>누끼 해제</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isRemovingBg}
                  onClick={onGenerateNukki}
                  className="w-full min-h-11 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-emerald-300 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                >
                  <Wand2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{isRemovingBg ? '배경 분리 중...' : '1번 흰배경 누끼'}</span>
                </button>
              )}
            </div>
          </div>

          {/* 하단 가로 필름스트립 */}
          <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
            {photos.map((photo, idx) => {
              const isMain = idx === 0;
              return (
                <div
                  key={`${idx}_${photo.dataUrl.slice(0, 24)}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (!isMain) onSetMainPhoto(idx);
                  }}
                  onKeyDown={(e) => {
                    if (!isMain && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      onSetMainPhoto(idx);
                    }
                  }}
                  aria-label={isMain ? '1번 대표 사진' : `${idx + 1}번 사진을 1번 대표로 올리기`}
                  className={`w-16 aspect-[3/4] shrink-0 rounded-xl overflow-hidden relative bg-slate-900 transition ${
                    isMain
                      ? 'border-2 border-emerald-500'
                      : 'border border-slate-700 hover:border-slate-500 cursor-pointer'
                  }`}
                >
                  <img
                    src={photo.dataUrl}
                    alt={`촬영 컷 ${idx + 1}`}
                    className="w-full h-full object-cover"
                  />
                  <span className="absolute top-1 left-1 px-1 py-0.5 rounded bg-slate-950/80 text-[9px] font-extrabold text-white tabular-nums">
                    #{idx + 1}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemovePhoto(idx);
                    }}
                    aria-label={`${idx + 1}번 사진 삭제`}
                    className="absolute top-1 right-1 w-5 h-5 rounded-md bg-slate-950/80 hover:bg-rose-600 text-white flex items-center justify-center transition cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                  <span
                    className={`absolute bottom-0 inset-x-0 py-0.5 text-center text-[9px] font-bold ${
                      isMain
                        ? 'bg-emerald-500/90 text-slate-950'
                        : 'bg-slate-950/75 text-slate-300'
                    }`}
                  >
                    {isMain ? '대표' : '대표로'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
