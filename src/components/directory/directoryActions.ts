/**
 * [src/components/directory/directoryActions.ts]
 * 디렉토리 뷰의 서버 변경 작업(폴더 이동) 공용 헬퍼 + 공용 버튼 스타일
 *
 * 왜 분리했는가:
 * - 폴더 이동은 붙여넣기 · 드래그 · 이동 대화창 세 곳에서 똑같이 일어나므로
 *   "사전 검사 → 순차 요청 → 결과 집계" 흐름을 한 함수로 통일했습니다.
 */

import type { ProductFolder } from '../../../shared/types';
import { validateFolderMove } from '../../../shared/productCodeRules';
import { updateFolder } from '../../lib/folderApi';

export interface FolderMoveResult {
  movedCount: number;
  errors: string[];
}

/**
 * 폴더들을 대상 상위 폴더 아래로 하나씩 옮깁니다.
 * - 서버에 보내기 전에 validateFolderMove로 순환(자기 하위로 이동)·깊이 초과를 먼저 막습니다.
 * - 앞선 이동 결과를 작업용 사본에 반영해야 두 번째 폴더 검사가 정확하므로 사본을 갱신하며 진행합니다.
 * - 같은 이름 충돌 등 서버 거절은 폴더 이름과 함께 모아 호출부에서 토스트로 보여줍니다.
 */
export async function moveFoldersSequentially(
  folders: ProductFolder[],
  folderIds: number[],
  targetParentId: number | null
): Promise<FolderMoveResult> {
  const working = folders.map((f) => ({ ...f }));
  const result: FolderMoveResult = { movedCount: 0, errors: [] };

  for (const id of folderIds) {
    const folder = working.find((f) => f.id === id);
    if (!folder) continue;
    if ((folder.parentId ?? null) === targetParentId) continue;

    const check = validateFolderMove(working, id, targetParentId);
    if (!check.ok) {
      result.errors.push(`${folder.name}: ${check.error}`);
      continue;
    }
    try {
      await updateFolder(id, { parentId: targetParentId });
      folder.parentId = targetParentId;
      result.movedCount += 1;
    } catch (err: any) {
      result.errors.push(`${folder.name}: ${err?.message || '이동하지 못했습니다.'}`);
    }
  }
  return result;
}

/* 대화창 · 툴바 공용 버튼 스타일 (메인 초록 버튼은 각 화면에서 1개만 직접 지정) */
export const BTN_SECONDARY =
  'h-10 sm:h-9 px-3.5 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

export const BTN_DANGER =
  'h-10 sm:h-9 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

export const INPUT_BASE =
  'w-full h-10 px-3 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition';
