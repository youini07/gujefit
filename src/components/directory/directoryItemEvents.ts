/**
 * [src/components/directory/directoryItemEvents.ts]
 * 목록 항목(폴더/상품 타일 · 자세히 행) 공용 이벤트 바인딩
 *
 * 왜 분리했는가:
 * - 큰 아이콘 타일과 자세히 목록 행이 클릭 · 더블클릭 · 우클릭 · 드래그 · 길게 누르기를
 *   똑같이 처리해야 하므로, 이벤트 연결을 한 함수로 만들어 두 보기에서 함께 씁니다.
 * - 항목 이벤트는 stopPropagation으로 빈 영역 클릭(선택 해제) · 빈 영역 우클릭 메뉴와 겹치지 않게 합니다.
 */

import type { DragEvent, MouseEvent, PointerEvent } from 'react';

export type ItemClickPart = 'thumb' | 'body';

export interface DirItemEvents {
  draggable: boolean;
  onItemClick: (key: string, e: MouseEvent, part: ItemClickPart) => void;
  onItemDoubleClick: (key: string) => void;
  onItemContextMenu: (key: string, e: MouseEvent) => void;
  onItemDragStart: (key: string, e: DragEvent) => void;
  onItemDragEnd: () => void;
  onItemPointerDown: (key: string, e: PointerEvent) => void;
  onItemPointerMove: (e: PointerEvent) => void;
  onItemPointerEnd: () => void;
  onFolderDragOver: (folderId: number, e: DragEvent) => void;
  onFolderDrop: (folderId: number, e: DragEvent) => void;
}

export function bindItemEvents(key: string, ev: DirItemEvents) {
  return {
    draggable: ev.draggable,
    onClick: (e: MouseEvent) => {
      e.stopPropagation();
      ev.onItemClick(key, e, 'body');
    },
    onDoubleClick: (e: MouseEvent) => {
      e.stopPropagation();
      ev.onItemDoubleClick(key);
    },
    onContextMenu: (e: MouseEvent) => {
      e.stopPropagation();
      ev.onItemContextMenu(key, e);
    },
    onDragStart: (e: DragEvent) => ev.onItemDragStart(key, e),
    onDragEnd: ev.onItemDragEnd,
    onPointerDown: (e: PointerEvent) => ev.onItemPointerDown(key, e),
    onPointerMove: ev.onItemPointerMove,
    onPointerUp: ev.onItemPointerEnd,
    onPointerCancel: ev.onItemPointerEnd,
    onPointerLeave: ev.onItemPointerEnd,
  };
}

/** 폴더 항목은 드래그 놓기 대상도 됩니다. */
export function bindFolderDropEvents(folderId: number, ev: DirItemEvents) {
  return {
    onDragOver: (e: DragEvent) => ev.onFolderDragOver(folderId, e),
    onDrop: (e: DragEvent) => ev.onFolderDrop(folderId, e),
  };
}

/** 썸네일 클릭은 '상세 편집 열기'로 구분하기 위해 별도 part로 전달합니다. */
export function bindThumbClick(key: string, ev: DirItemEvents) {
  return {
    onClick: (e: MouseEvent) => {
      e.stopPropagation();
      ev.onItemClick(key, e, 'thumb');
    },
  };
}
