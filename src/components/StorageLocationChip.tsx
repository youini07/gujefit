import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ChevronDown, FolderOpen, Loader2 } from 'lucide-react';
import type { FolderTreeResponse } from '../../shared/types';
import {
  buildFolderPath,
  formatFolderPathLabel,
  previewNextProductCode,
} from '../../shared/productCodeRules';
import { fetchFolderTree } from '../lib/folderApi';
import { FolderPickerDialog, type StorageTone } from './FolderPickerDialog';

/**
 * [src/components/StorageLocationChip.tsx]
 * "저장 위치: 12월 > 17일 · 다음 품번 1217001" 칩 (PC 대량등록 · 모바일 촬영모드 공용)
 *
 * 왜 필요한가:
 * - 작업 폴더는 서버에 저장되어 PC와 폰이 공유하므로, 다른 기기에서 바꾼 위치를
 *   등록 직전에 눈으로 확인하지 못하면 엉뚱한 폴더/품번으로 대량 등록되는 사고가 납니다.
 * - 부모는 onChanged로 받은 activeFolderId를 등록 요청에 명시해, 업로드 도중
 *   다른 기기에서 작업 폴더를 바꿔도 이번 묶음은 화면에 보이던 위치로 들어가게 합니다.
 */

export interface StorageLocationInfo {
  /** 현재 작업 폴더 (삭제된 폴더를 가리키면 null = 미분류로 정규화) */
  activeFolderId: number | null;
  /** 다음 자동 발급 예정 품번 ('' = 자동 품번 없음) */
  nextCode: string;
  /** 화면 표시용 경로 (예: '12월 > 17일', '미분류') */
  pathLabel: string;
}

interface StorageLocationChipProps {
  tone: StorageTone;
  /** 불러오기 성공 시 정보, 실패 시 null (부모는 null이면 folderId를 생략해 서버 기본값에 맡깁니다) */
  onChanged?: (info: StorageLocationInfo | null) => void;
  /** 값이 바뀔 때마다 다시 불러옵니다 (등록 완료 후 다음 품번 갱신용) */
  refreshKey?: number;
  className?: string;
}

function summarizeTree(tree: FolderTreeResponse): StorageLocationInfo {
  const path = buildFolderPath(tree.folders, tree.activeFolderId);
  const activeFolderId = path.length > 0 ? path[path.length - 1].id : null;
  return {
    activeFolderId,
    nextCode: previewNextProductCode(tree.folders, activeFolderId, tree.settings).code,
    pathLabel: formatFolderPathLabel(tree.folders, activeFolderId),
  };
}

const CHIP_TONE = {
  light: {
    chip: 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50',
    muted: 'text-slate-500',
    icon: 'text-slate-500',
  },
  dark: {
    chip: 'bg-slate-900 border-slate-800 text-slate-100 hover:bg-slate-800',
    muted: 'text-slate-400',
    icon: 'text-slate-400',
  },
} as const;

export function StorageLocationChip({ tone, onChanged, refreshKey = 0, className = '' }: StorageLocationChipProps) {
  const [tree, setTree] = useState<FolderTreeResponse | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [pickerOpen, setPickerOpen] = useState(false);

  // 부모가 매 렌더 새 콜백을 넘겨도 불필요한 재요청 루프가 생기지 않도록 ref로 보관
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  // 늦게 도착한 이전 응답이 최신 결과를 덮어쓰지 않도록 요청 순번으로 구분
  const requestSeqRef = useRef(0);

  const loadTree = useCallback(async (silent = false) => {
    const seq = ++requestSeqRef.current;
    if (!silent) setLoadState('loading');
    try {
      const res = await fetchFolderTree();
      if (seq !== requestSeqRef.current) return;
      setTree(res);
      setLoadState('ready');
      onChangedRef.current?.(summarizeTree(res));
    } catch {
      if (seq !== requestSeqRef.current) return;
      // 조용한 갱신 실패는 기존 표시를 유지하고, 첫 로드 실패만 오류 상태로 보여 줍니다.
      if (!silent) {
        setLoadState('error');
        onChangedRef.current?.(null);
      }
    }
  }, []);

  useEffect(() => {
    void loadTree(tree !== null);
    // refreshKey가 바뀔 때만 다시 불러옵니다. tree는 "첫 로드인지"만 보려는 값이라 의도적으로 의존성에서 제외합니다
    // (넣으면 응답이 올 때마다 다시 요청하는 무한 루프가 됩니다).
  }, [refreshKey, loadTree]);

  // 같은 함수 참조를 유지해야 대화창의 ESC 리스너가 매 렌더마다 재등록되지 않습니다.
  const closePicker = useCallback(() => setPickerOpen(false), []);
  const reloadAfterSave = useCallback(() => void loadTree(true), [loadTree]);

  const t = CHIP_TONE[tone];
  const info = tree ? summarizeTree(tree) : null;

  const handleClick = () => {
    if (loadState === 'error') {
      void loadTree();
      return;
    }
    // 다른 기기에서 바뀐 작업 폴더·시작 번호를 반영하도록 열 때마다 조용히 최신화합니다.
    setPickerOpen(true);
    void loadTree(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        disabled={loadState === 'loading' && !tree}
        title={info ? `저장 위치: ${info.pathLabel}` : undefined}
        className={`w-full sm:w-auto max-w-full min-h-10 sm:min-h-9 px-3 rounded-lg border text-xs inline-flex items-center gap-2 text-left transition cursor-pointer disabled:cursor-default ${t.chip} ${className}`}
      >
        {loadState === 'error' ? (
          <>
            <AlertCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            <span className="flex-1 min-w-0 truncate font-semibold">저장 위치를 불러오지 못했습니다</span>
            <span className={`shrink-0 font-bold underline underline-offset-2 ${t.muted}`}>다시 시도</span>
          </>
        ) : !info ? (
          <>
            <Loader2 className={`w-3.5 h-3.5 animate-spin shrink-0 ${t.icon}`} />
            <span className={`truncate ${t.muted}`}>저장 위치 불러오는 중</span>
          </>
        ) : (
          <>
            <FolderOpen className={`w-3.5 h-3.5 shrink-0 ${t.icon}`} />
            <span className={`shrink-0 ${t.muted}`}>저장 위치</span>
            <span className="min-w-0 truncate font-bold">{info.pathLabel}</span>
            <span className={`shrink-0 ${t.muted}`}>·</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">
              {info.nextCode ? (
                <>
                  <span className={t.muted}>다음 품번 </span>
                  <span className="font-mono font-bold">{info.nextCode}</span>
                </>
              ) : (
                <span className={t.muted}>자동 품번 없음</span>
              )}
            </span>
            <ChevronDown className={`w-3.5 h-3.5 shrink-0 ml-auto ${t.icon}`} />
          </>
        )}
      </button>

      <FolderPickerDialog
        isOpen={pickerOpen}
        tone={tone}
        tree={tree}
        onClose={closePicker}
        onSaved={reloadAfterSave}
      />
    </>
  );
}
