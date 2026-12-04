/**
 * [src/components/directory/directoryModel.ts]
 * 디렉토리 뷰 공용 타입 · 순수 계산 함수 모음
 *
 * 왜 분리했는가:
 * - 폴더 트리 · 가운데 목록 · 세부 정보 패널 · 이동/삭제 대화창이 모두 같은
 *   "현재 위치 / 항목 키 / 정렬 / 미분류 판정" 규칙을 써야 화면끼리 숫자가 어긋나지 않습니다.
 * - React 상태와 무관한 계산만 모아 두어 테스트·재사용이 쉽도록 했습니다.
 */

import type { FolderDeleteMode, ProductFolder, ProductItem } from '../../../shared/types';
import { buildFolderPath, collectDescendantFolderIds } from '../../../shared/productCodeRules';
import { isProductRegisteredOnChannel, WORKSPACE_CHANNELS } from '../WorkspaceChannelBar';

/** 탐색 위치: 내 폴더(최상위 루트) · 미분류 · 전체 상품(평면 모아보기) · 사용자 폴더 */
export type DirLocation =
  | { kind: 'root' }
  | { kind: 'unfiled' }
  | { kind: 'all' }
  | { kind: 'folder'; id: number };

export type DirSortKey = 'name' | 'code' | 'price' | 'updated';
export type DirSortDir = 'asc' | 'desc';
export type DirViewStyle = 'icons' | 'details';

export const ROOT_LOCATION: DirLocation = { kind: 'root' };
export const ALL_LOCATION: DirLocation = { kind: 'all' };
export const UNFILED_LOCATION: DirLocation = { kind: 'unfiled' };

/** 상품 수천 개에서도 버벅이지 않도록 한 번에 그리는 상품 타일 수 */
export const DIRECTORY_PAGE_SIZE = 200;

export const SORT_LABELS: Record<DirSortKey, string> = {
  name: '이름',
  code: '관리품번',
  price: '판매가',
  updated: '수정한 날짜',
};

/* ------------------------------------------------------------------ */
/* 항목 키: 폴더와 상품을 한 선택 목록에서 다루기 위해 접두어로 구분합니다. */
/* ------------------------------------------------------------------ */

export const folderKey = (id: number) => `f:${id}`;
export const productKey = (id: number) => `p:${id}`;
export const isFolderKey = (key: string) => key.startsWith('f:');

export function splitItemKeys(keys: Iterable<string>): { folderIds: number[]; productIds: number[] } {
  const folderIds: number[] = [];
  const productIds: number[] = [];
  for (const key of keys) {
    const id = Number(key.slice(2));
    if (!Number.isFinite(id)) continue;
    if (key.startsWith('f:')) folderIds.push(id);
    else if (key.startsWith('p:')) productIds.push(id);
  }
  return { folderIds, productIds };
}

export function isSameLocation(a: DirLocation, b: DirLocation): boolean {
  if (a.kind === 'folder' && b.kind === 'folder') return a.id === b.id;
  return a.kind === b.kind;
}

/** 위치에 붙여넣을 때의 실제 대상 폴더 ID (내 폴더 · 미분류 · 전체 상품은 최상위 = null) */
export function locationFolderId(loc: DirLocation): number | null {
  return loc.kind === 'folder' ? loc.id : null;
}

/* ------------------------------------------------------------------ */
/* 폴더 인덱스 · 상품 그룹                                              */
/* ------------------------------------------------------------------ */

const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });

export interface FolderIndex {
  byId: Map<number, ProductFolder>;
  /** 키 null = 최상위. 상위 폴더가 사라진 고아 폴더도 최상위로 모아 접근 불가 상태를 막습니다. */
  childrenByParent: Map<number | null, ProductFolder[]>;
}

/** 상위 폴더가 실제로 존재할 때만 parentId를 인정합니다(고아 폴더 = 최상위). */
export function effectiveParentId(folder: ProductFolder, byId: Map<number, ProductFolder>): number | null {
  return folder.parentId !== null && folder.parentId !== undefined && byId.has(folder.parentId)
    ? folder.parentId
    : null;
}

export function buildFolderIndex(folders: ProductFolder[]): FolderIndex {
  const byId = new Map<number, ProductFolder>();
  for (const f of folders) byId.set(f.id, f);
  const childrenByParent = new Map<number | null, ProductFolder[]>();
  for (const f of folders) {
    const parent = effectiveParentId(f, byId);
    const list = childrenByParent.get(parent) || [];
    list.push(f);
    childrenByParent.set(parent, list);
  }
  childrenByParent.forEach((list) =>
    list.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || collator.compare(a.name, b.name))
  );
  return { byId, childrenByParent };
}

/** 트리 순서(깊이 우선)로 폴더를 펼칩니다. 이동 대상 선택 목록에 사용합니다. */
export function flattenFolderTree(index: FolderIndex): Array<{ folder: ProductFolder; depth: number }> {
  const out: Array<{ folder: ProductFolder; depth: number }> = [];
  const seen = new Set<number>();
  const walk = (parentId: number | null, depth: number) => {
    for (const f of index.childrenByParent.get(parentId) || []) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      out.push({ folder: f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** 상품이 실제로 속한 폴더 ID. 없는 폴더를 가리키면 미분류(null)로 봅니다. */
export function productFolderId(p: ProductItem, byId: Map<number, ProductFolder>): number | null {
  return p.folderId !== null && p.folderId !== undefined && byId.has(p.folderId) ? p.folderId : null;
}

export function groupProductsByFolder(
  products: ProductItem[],
  byId: Map<number, ProductFolder>
): Map<number | null, ProductItem[]> {
  const map = new Map<number | null, ProductItem[]>();
  for (const p of products) {
    const fid = productFolderId(p, byId);
    const list = map.get(fid) || [];
    list.push(p);
    map.set(fid, list);
  }
  return map;
}

/** 위에서 고른 폴더의 하위 폴더가 함께 선택된 경우 하위는 빼서 이중 처리(이중 삭제·이동)를 막습니다. */
export function pickTopLevelFolderIds(folders: ProductFolder[], ids: number[]): number[] {
  const set = new Set(ids);
  return ids.filter(
    (id) => !buildFolderPath(folders, id).slice(0, -1).some((ancestor) => set.has(ancestor.id))
  );
}

/* ------------------------------------------------------------------ */
/* 마켓 등록 · 검색 · 정렬 · 표시 형식                                  */
/* ------------------------------------------------------------------ */

export function countRegisteredChannels(p: ProductItem): number {
  return WORKSPACE_CHANNELS.reduce((acc, ch) => acc + (isProductRegisteredOnChannel(p, ch.key) ? 1 : 0), 0);
}

export function isMarketRegistered(p: ProductItem): boolean {
  return countRegisteredChannels(p) > 0;
}

/** q는 소문자·공백 제거된 값. 옛 품번(codeHistory)으로도 찾을 수 있게 합니다. */
export function matchesDirectoryQuery(p: ProductItem, q: string): boolean {
  const fields = [
    p.productName,
    p.productCode,
    p.brand,
    p.styleCode,
    `#${p.seqNum}`,
    ...(Array.isArray(p.codeHistory) ? p.codeHistory : []),
  ];
  return fields.some((v) => String(v || '').toLowerCase().includes(q));
}

export function matchesFolderQuery(f: ProductFolder, q: string): boolean {
  return f.name.toLowerCase().includes(q) || (f.code || '').toLowerCase().includes(q);
}

function timeOf(iso: string | undefined): number {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? t : 0;
}

export function sortProducts(list: ProductItem[], key: DirSortKey, dir: DirSortDir): ProductItem[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    let diff = 0;
    if (key === 'name') diff = collator.compare(a.productName || '', b.productName || '');
    else if (key === 'code') diff = collator.compare(a.productCode || '\uffff', b.productCode || '\uffff');
    else if (key === 'price') diff = (a.salePrice || 0) - (b.salePrice || 0);
    else diff = timeOf(a.updatedAt) - timeOf(b.updatedAt);
    // 값이 같으면 최근 등록(순번 큰 것) 먼저 고정해 새로고침마다 순서가 흔들리지 않게 합니다.
    return diff !== 0 ? diff * sign : b.seqNum - a.seqNum;
  });
}

export function sortFolders(list: ProductFolder[], key: DirSortKey, dir: DirSortDir): ProductFolder[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    let diff = 0;
    if (key === 'code') diff = collator.compare(a.code || '\uffff', b.code || '\uffff');
    else if (key === 'updated') diff = timeOf(a.updatedAt) - timeOf(b.updatedAt);
    else diff = collator.compare(a.name, b.name);
    return diff * sign || a.id - b.id;
  });
}

export function formatDateTime(iso: string | undefined): string {
  const t = timeOf(iso);
  if (!t) return '-';
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatPrice(n: number | undefined): string {
  return n && n > 0 ? `${n.toLocaleString()}원` : '-';
}

/* ------------------------------------------------------------------ */
/* 삭제 영향 계산                                                      */
/* ------------------------------------------------------------------ */

export interface DeleteImpact {
  topFolderIds: number[];
  folderTotal: number;
  subfolderCount: number;
  productsInFoldersCount: number;
  /** move_up 모드에서 상위로 옮겨질 직속 하위 폴더 수 / 직속 상품 수 */
  movedUpFolderCount: number;
  movedUpProductCount: number;
  deletedProductCount: number;
  registeredCount: number;
  /** bulkDeleteProducts로 직접 지울 상품 ID (폴더째 지워지는 상품은 중복 요청하지 않음) */
  bulkProductIds: number[];
}

/**
 * 삭제 확인창에 보여줄 정확한 수치를 계산합니다.
 * - 판매완료 등 화면 필터로 숨겨진 상품도 폴더와 함께 지워지므로 반드시 전체 상품 목록으로 계산합니다.
 */
export function computeDeleteImpact(
  folders: ProductFolder[],
  allProducts: ProductItem[],
  folderIds: number[],
  productIds: number[],
  mode: FolderDeleteMode
): DeleteImpact {
  const topFolderIds = pickTopLevelFolderIds(folders, folderIds);
  const subtree = new Set<number>();
  for (const id of topFolderIds) collectDescendantFolderIds(folders, id).forEach((x) => subtree.add(x));

  const inFolders = allProducts.filter(
    (p) => p.folderId !== null && p.folderId !== undefined && subtree.has(p.folderId)
  );
  const inFolderIds = new Set(inFolders.map((p) => p.id));
  const selectedSet = new Set(productIds);
  const selected = allProducts.filter((p) => selectedSet.has(p.id));
  const topSet = new Set(topFolderIds);
  const movedUpFolderCount = folders.filter(
    (f) => f.parentId !== null && topSet.has(f.parentId) && !topSet.has(f.id)
  ).length;
  const movedUpProductCount = allProducts.filter(
    (p) => p.folderId !== null && p.folderId !== undefined && topSet.has(p.folderId) && !selectedSet.has(p.id)
  ).length;

  const deleted =
    mode === 'delete_all'
      ? [...inFolders, ...selected.filter((p) => !inFolderIds.has(p.id))]
      : selected;
  const bulkProductIds =
    mode === 'delete_all'
      ? selected.filter((p) => !inFolderIds.has(p.id)).map((p) => p.id)
      : selected.map((p) => p.id);

  return {
    topFolderIds,
    folderTotal: subtree.size,
    subfolderCount: Math.max(0, subtree.size - topFolderIds.length),
    productsInFoldersCount: inFolders.length,
    movedUpFolderCount,
    movedUpProductCount,
    deletedProductCount: deleted.length,
    registeredCount: deleted.filter(isMarketRegistered).length,
    bulkProductIds,
  };
}
