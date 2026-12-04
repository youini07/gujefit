/**
 * [src/components/directory/useDirectoryDragDrop.ts]
 * 탐색기 드래그 앤 드롭 상태 · 놓기 가능 여부 사전 판정 훅
 *
 * 왜 별도 훅으로 분리했는가:
 * - 왼쪽 폴더 트리 · 상단 주소줄 브레드크럼 · 가운데 폴더 타일 세 곳 모두 같은
 *   "무엇을 끌고 있는지 / 여기 놓을 수 있는지 / 놓았을 때 이동 실행" 규칙을 써야 합니다.
 * - 자기 자신이나 하위 폴더 위로 끌었을 때 초록 강조를 아예 띄우지 않아
 *   순환 이동이 불가능함을 놓기 전에 바로 알 수 있게 합니다.
 */

import { useCallback, useRef, useState, type DragEvent } from 'react';
import type { ProductFolder, ProductItem } from '../../../shared/types';
import { collectDescendantFolderIds, validateFolderMove } from '../../../shared/productCodeRules';
import {
  effectiveParentId,
  productFolderId,
  splitItemKeys,
  type FolderIndex,
} from './directoryModel';

const DRAG_MIME = 'application/x-gujefit-directory';

interface UseDirectoryDragDropOptions {
  folders: ProductFolder[];
  folderIndex: FolderIndex;
  productsById: Map<number, ProductItem>;
  selected: Set<string>;
  onSelectOnly: (key: string) => void;
  onDropItems: (keys: string[], targetFolderId: number | null) => void;
}

export function useDirectoryDragDrop({
  folders,
  folderIndex,
  productsById,
  selected,
  onSelectOnly,
  onDropItems,
}: UseDirectoryDragDropOptions) {
  const [dropHoverKey, setDropHoverKey] = useState<string | null>(null);
  const dragKeysRef = useRef<string[]>([]);

  const canDropKeysOn = useCallback(
    (keys: string[], targetFolderId: number | null): boolean => {
      if (keys.length === 0) return false;
      const { folderIds, productIds } = splitItemKeys(keys);
      if (folderIds.length === 0 && productIds.length === 0) return false;

      // 폴더를 자기 자신 또는 자기 하위 폴더 안으로 넣는 순환 드롭은 즉시 차단합니다.
      if (targetFolderId !== null && folderIds.length > 0) {
        for (const fid of folderIds) {
          if (collectDescendantFolderIds(folders, fid).includes(targetFolderId)) {
            return false;
          }
        }
      }

      const hasMovableFolder = folderIds.some((id) => {
        const folder = folderIndex.byId.get(id);
        if (!folder) return false;
        if (effectiveParentId(folder, folderIndex.byId) === targetFolderId) return false;
        return validateFolderMove(folders, id, targetFolderId).ok;
      });

      const hasMovableProduct = productIds.some((id) => {
        const product = productsById.get(id);
        return Boolean(product && productFolderId(product, folderIndex.byId) !== targetFolderId);
      });

      return hasMovableFolder || hasMovableProduct;
    },
    [folders, folderIndex.byId, productsById]
  );

  const handleDragStart = useCallback(
    (key: string, e: DragEvent) => {
      // 이미 다중 선택된 항목 중 하나를 끌면 선택 묶음 전체를 함께 이동합니다.
      const keys = selected.has(key) && selected.size > 0 ? Array.from(selected) : [key];
      if (!selected.has(key)) onSelectOnly(key);
      dragKeysRef.current = keys;
      setDropHoverKey(null);
      try {
        e.dataTransfer.setData(DRAG_MIME, JSON.stringify(keys));
        e.dataTransfer.setData('text/plain', String(keys.length));
        e.dataTransfer.effectAllowed = 'move';
      } catch {
        /* 일부 환경의 dataTransfer 제한은 무시하고 ref로 이어갑니다 */
      }
    },
    [selected, onSelectOnly]
  );

  const handleDragEnd = useCallback(() => {
    dragKeysRef.current = [];
    setDropHoverKey(null);
  }, []);

  const handleTargetDragOver = useCallback(
    (hoverKey: string, targetFolderId: number | null, e: DragEvent) => {
      const keys = dragKeysRef.current;
      if (keys.length === 0) return;
      if (!canDropKeysOn(keys, targetFolderId)) {
        setDropHoverKey((prev) => (prev === hoverKey ? null : prev));
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      setDropHoverKey((prev) => (prev === hoverKey ? prev : hoverKey));
    },
    [canDropKeysOn]
  );

  const handleTargetDrop = useCallback(
    (targetFolderId: number | null, e: DragEvent) => {
      let keys = dragKeysRef.current;
      if (keys.length === 0) {
        try {
          const raw = e.dataTransfer.getData(DRAG_MIME);
          const parsed = raw ? JSON.parse(raw) : [];
          if (Array.isArray(parsed)) keys = parsed.filter((v): v is string => typeof v === 'string');
        } catch {
          keys = [];
        }
      }
      dragKeysRef.current = [];
      setDropHoverKey(null);
      if (keys.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      if (canDropKeysOn(keys, targetFolderId)) {
        onDropItems(keys, targetFolderId);
      }
    },
    [canDropKeysOn, onDropItems]
  );

  const handleContainerDragLeave = useCallback((e: DragEvent<HTMLElement>) => {
    const related = e.relatedTarget as Node | null;
    if (!related || !e.currentTarget.contains(related)) {
      setDropHoverKey(null);
    }
  }, []);

  return {
    dropHoverKey,
    handleDragStart,
    handleDragEnd,
    handleTargetDragOver,
    handleTargetDrop,
    handleContainerDragLeave,
  };
}
