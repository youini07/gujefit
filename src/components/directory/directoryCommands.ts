/**
 * [src/components/directory/directoryCommands.ts]
 * 디렉토리 뷰 명령(새 폴더 · 잘라내기 · 붙여넣기 · 이름 바꾸기 · 삭제 …) 단일 정의
 *
 * 왜 명령 목록을 한 곳에서 만드는가:
 * - 툴바 · 더보기 메뉴 · 우클릭 메뉴 · 모바일 하단 바 · 단축키가 모두 같은 "사용 가능 여부"와
 *   같은 실행 함수를 써야, 어떤 경로로 눌러도 결과가 같고 비활성 조건이 어긋나지 않습니다.
 */

import {
  CheckCircle2,
  ClipboardPaste,
  FolderInput,
  FolderOpen,
  FolderPlus,
  PencilLine,
  Pin,
  PinOff,
  Scissors,
  Settings2,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { collectDescendantFolderIds, MAX_FOLDER_DEPTH } from '../../../shared/productCodeRules';
import type { ProductFolder, ProductItem } from '../../../shared/types';
import {
  countRegisteredChannels,
  isFolderKey,
  productFolderId,
  splitItemKeys,
  type DirLocation,
} from './directoryModel';

export type DirCommandId =
  | 'open'
  | 'newFolder'
  | 'cut'
  | 'paste'
  | 'rename'
  | 'markSold'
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
  selectedProduct: ProductItem | null;
  canMarkSold: boolean;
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
  // 현재 작업 폴더를 가리키거나 폴더 대상이 없어도 활성 작업 폴더가 있으면 1클릭 해제 모드로 전환합니다.
  const isUnsetMode =
    (folderTarget !== null && folderTarget === ctx.activeFolderId) ||
    (folderTarget === null && ctx.activeFolderId !== null);
  const soldProduct = ctx.canMarkSold ? ctx.selectedProduct : null;
  const remainingMarketCount =
    soldProduct && soldProduct.status === 'sold' ? countRegisteredChannels(soldProduct) : 0;
  const markSoldEnabled = Boolean(
    soldProduct && (soldProduct.status !== 'sold' || remainingMarketCount > 0)
  );
  const markSoldIsCleanup = Boolean(soldProduct && soldProduct.status === 'sold' && remainingMarketCount > 0);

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
    markSold: make(
      'markSold',
      markSoldIsCleanup ? `타 마켓 잔여 삭제 (${remainingMarketCount})` : '판매완료 처리',
      markSoldIsCleanup ? Trash2 : CheckCircle2,
      markSoldEnabled,
      markSoldIsCleanup
    ),
    delete: make('delete', '삭제', Trash2, count > 0, true),
    move: make('move', '이동', FolderInput, count > 0),
    setActive: make(
      'setActive',
      isUnsetMode ? '작업 폴더 해제' : '작업 폴더로 지정',
      isUnsetMode ? PinOff : Pin,
      folderTarget !== null || ctx.activeFolderId !== null
    ),
    // 대상 폴더가 없으면(내 폴더·미분류·전체 상품·여러 개 선택) 계정 공통 품번 규칙 창을 엽니다.
    folderSettings: make('folderSettings', '폴더 설정', Settings2, true),
  };
}

export interface DirectoryUploadScope {
  /** 사용자가 폴더·상품을 1개 이상 명시적으로 선택했는지 여부 (빈 폴더 선택 시 현재 위치 상품 오작동 방지) */
  hasExplicitSelection: boolean;
  /** 선택한 상품 IDs (폴더 선택 시 해당 폴더 및 모든 하위 폴더 내 현재 표시 상품 포함, 중복 제거) */
  selectedProductIds: number[];
  /** 선택 요약 라벨 (예: "선택 2건 (테스트1)", "선택 0건 (빈폴더)", "선택 2건", null = 선택 없음) */
  selectionLabel: string | null;
  /** 선택이 없을 때 현재 폴더/화면의 기본 대상 상품 목록 */
  scopeProducts: ProductItem[];
  /** 현재 위치 이름 (예: "테스트1", "미분류", "내 폴더", "전체 상품") */
  scopeLabel: string;
}

/**
 * 디렉토리 뷰의 현재 선택(상품 + 선택한 폴더와 하위 폴더 포함) 및 현재 위치 범위를
 * 상단 5대 채널 업로드 바 · 번개장터 엑셀 연동용 스코프로 변환합니다.
 */
export function resolveDirectoryUploadScope(params: {
  selected: Set<string>;
  products: ProductItem[];
  folders: ProductFolder[];
  folderById: Map<number, ProductFolder>;
  sortedProducts: ProductItem[];
  scopeLabel: string;
}): DirectoryUploadScope {
  const { selected, products, folders, folderById, sortedProducts, scopeLabel } = params;
  const { folderIds, productIds } = splitItemKeys(selected);

  // 상단 필터로 이미 걸러진 products에 포함된 상품만 선택 대상으로 인정해 숨김 상품 오업로드를 막습니다.
  const visibleProductIds = new Set(products.map((p) => p.id));
  const idSet = new Set<number>();
  for (const pid of productIds) {
    if (visibleProductIds.has(pid)) idSet.add(pid);
  }

  if (folderIds.length > 0) {
    const descendantIds = new Set<number>();
    for (const fid of folderIds) {
      collectDescendantFolderIds(folders, fid).forEach((id) => descendantIds.add(id));
    }
    for (const p of products) {
      const fid = productFolderId(p, folderById);
      if (fid !== null && descendantIds.has(fid)) idSet.add(p.id);
    }
  }

  const hasExplicitSelection = selected.size > 0;
  const selectedProductIds = Array.from(idSet);
  let selectionLabel: string | null = null;
  if (hasExplicitSelection) {
    if (folderIds.length === 1 && productIds.length === 0) {
      const folderName = folderById.get(folderIds[0])?.name;
      selectionLabel = folderName
        ? `선택 ${selectedProductIds.length}건 (${folderName})`
        : `선택 ${selectedProductIds.length}건`;
    } else if (selectedProductIds.length === 0) {
      selectionLabel = '선택 0건';
    } else if (folderIds.length > 0) {
      selectionLabel = `선택 ${selectedProductIds.length}건 (폴더 ${folderIds.length}개 포함)`;
    } else {
      selectionLabel = `선택 ${selectedProductIds.length}건`;
    }
  }

  return {
    hasExplicitSelection,
    selectedProductIds,
    selectionLabel,
    scopeProducts: sortedProducts,
    scopeLabel,
  };
}
