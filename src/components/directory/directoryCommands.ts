/**
 * [src/components/directory/directoryCommands.ts]
 * 디렉토리 뷰 명령(새 폴더 · 잘라내기 · 붙여넣기 · 이름 바꾸기 · 삭제 …) 단일 정의
 *
 * 왜 명령 목록을 한 곳에서 만드는가:
 * - 툴바 · 더보기 메뉴 · 우클릭 메뉴 · 모바일 하단 바 · 단축키가 모두 같은 "사용 가능 여부"와
 *   같은 실행 함수를 써야, 어떤 경로로 눌러도 결과가 같고 비활성 조건이 어긋나지 않습니다.
 */

import {
  ClipboardPaste,
  FolderInput,
  FolderOpen,
  FolderPlus,
  PencilLine,
  Pin,
  Scissors,
  Settings2,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { MAX_FOLDER_DEPTH } from '../../../shared/productCodeRules';
import { isFolderKey, splitItemKeys, type DirLocation } from './directoryModel';

export type DirCommandId =
  | 'open'
  | 'newFolder'
  | 'cut'
  | 'paste'
  | 'rename'
  | 'delete'
  | 'move'
  | 'setActive'
  | 'folderSettings';

export interface DirCommand {
  id: DirCommandId;
  label: string;
  icon: LucideIcon;
  enabled: boolean;
  danger?: boolean;
  run: () => void;
}

export type DirCommandMap = Record<DirCommandId, DirCommand>;

interface CommandContext {
  location: DirLocation;
  selectedKeys: Set<string>;
  clipboardCount: number;
  currentDepth: number;
  activeFolderId: number | null;
  handlers: Record<DirCommandId, () => void>;
}

/** 작업 폴더 · 폴더 설정 대상: 폴더 1개를 골랐으면 그 폴더, 아니면 현재 폴더 */
export function resolveFolderTarget(location: DirLocation, selectedKeys: Set<string>): number | null {
  const { folderIds } = splitItemKeys(selectedKeys);
  if (selectedKeys.size === 1 && folderIds.length === 1) return folderIds[0];
  if (selectedKeys.size === 0 && location.kind === 'folder') return location.id;
  return null;
}

export function buildDirectoryCommands(ctx: CommandContext): DirCommandMap {
  const count = ctx.selectedKeys.size;
  const single = count === 1 ? Array.from(ctx.selectedKeys)[0] : null;
  const folderTarget = resolveFolderTarget(ctx.location, ctx.selectedKeys);

  const make = (
    id: DirCommandId,
    label: string,
    icon: LucideIcon,
    enabled: boolean,
    danger = false
  ): DirCommand => ({ id, label, icon, enabled, danger, run: () => enabled && ctx.handlers[id]() });

  return {
    open: make('open', '열기', FolderOpen, single !== null),
    newFolder: make(
      'newFolder',
      '새 폴더',
      FolderPlus,
      // 미분류·전체 상품(평면 보기)은 폴더를 담지 않고, 최대 깊이에서는 하위 폴더를 만들 수 없습니다.
      ctx.location.kind !== 'unfiled' &&
        ctx.location.kind !== 'all' &&
        ctx.currentDepth < MAX_FOLDER_DEPTH
    ),
    cut: make('cut', '잘라내기', Scissors, count > 0),
    // 전체 상품은 폴더 구분 없는 평면 모아보기이므로 붙여넣기를 비활성화합니다.
    paste: make('paste', '붙여넣기', ClipboardPaste, ctx.location.kind !== 'all' && ctx.clipboardCount > 0),
    rename: make('rename', single && !isFolderKey(single) ? '상세 편집' : '이름 바꾸기', PencilLine, single !== null),
    delete: make('delete', '삭제', Trash2, count > 0, true),
    move: make('move', '이동', FolderInput, count > 0),
    setActive: make(
      'setActive',
      '작업 폴더로 지정',
      Pin,
      folderTarget !== null && folderTarget !== ctx.activeFolderId
    ),
    // 대상 폴더가 없으면(내 폴더·미분류·전체 상품·여러 개 선택) 계정 공통 품번 규칙 창을 엽니다.
    folderSettings: make('folderSettings', '폴더 설정', Settings2, true),
  };
}
