/**
 * [src/lib/folderApi.ts]
 * 사장님 맞춤 폴더 · 자동 관리품번 REST API 클라이언트
 *
 * 왜 별도 모듈로 분리했는가:
 * - 디렉토리 뷰, PC 대량등록 창, 모바일 촬영모드가 같은 폴더 데이터·작업 폴더를 공유하므로
 *   API 경로와 요청 형식을 한 곳에서만 관리해 화면마다 어긋나지 않게 하기 위함입니다.
 */

import { apiFetch } from './api';
import type {
  FolderDeleteMode,
  FolderMoveCodeMode,
  FolderTreeResponse,
  ProductCodeSettings,
  ProductFolder,
  ProductItem,
} from '../../shared/types';

export function fetchFolderTree(): Promise<FolderTreeResponse> {
  return apiFetch<FolderTreeResponse>('/api/folders');
}

export function createFolder(input: {
  name: string;
  parentId: number | null;
  code?: string;
  nextSerial?: number;
}): Promise<{ success: boolean; folder: ProductFolder }> {
  return apiFetch('/api/folders', { method: 'POST', body: JSON.stringify(input) });
}

/** 이름 · 코드 · 상위 폴더(폴더 이동) · 다음 시작 번호를 부분 수정합니다. */
export function updateFolder(
  folderId: number,
  patch: { name?: string; code?: string; parentId?: number | null; nextSerial?: number }
): Promise<{ success: boolean; folder: ProductFolder }> {
  return apiFetch(`/api/folders/${folderId}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export function deleteFolder(
  folderId: number,
  mode: FolderDeleteMode
): Promise<{
  success: boolean;
  deletedFolderIds: number[];
  movedProductCount: number;
  deletedProductCount: number;
}> {
  return apiFetch(`/api/folders/${folderId}`, { method: 'DELETE', body: JSON.stringify({ mode }) });
}

export function saveProductCodeSettings(
  settings: ProductCodeSettings
): Promise<{ success: boolean; settings: ProductCodeSettings }> {
  return apiFetch('/api/folders/settings', { method: 'PUT', body: JSON.stringify(settings) });
}

/** 새 상품이 연속 저장될 작업 폴더를 지정합니다 (null = 미분류). PC · 모바일이 공유합니다. */
export function setActiveFolder(
  folderId: number | null
): Promise<{ success: boolean; activeFolderId: number | null }> {
  return apiFetch('/api/folders/active', { method: 'PUT', body: JSON.stringify({ folderId }) });
}

/** 상품을 다른 폴더로 옮깁니다. codeMode='reissue'면 대상 폴더 규칙으로 새 품번을 발급합니다. */
export function moveProductsToFolder(input: {
  productIds: number[];
  targetFolderId: number | null;
  codeMode: FolderMoveCodeMode;
}): Promise<{
  success: boolean;
  movedCount: number;
  /** 대상 폴더 규칙으로 새 품번을 받은 상품 수 */
  reissuedCount?: number;
  /** keep 선택, 대상 폴더에 코드 없음, 같은 폴더 붙여넣기 등으로 기존 품번을 유지한 상품 수 */
  keptCodeCount?: number;
  products: ProductItem[];
}> {
  return apiFetch('/api/products/move', { method: 'POST', body: JSON.stringify(input) });
}

export function bulkDeleteProducts(productIds: number[]): Promise<{ success: boolean }> {
  return apiFetch('/api/products/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ productIds }),
  });
}
