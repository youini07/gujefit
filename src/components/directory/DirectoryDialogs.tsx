/**
 * [src/components/directory/DirectoryDialogs.tsx]
 * 디렉토리 뷰 대화창 묶음 (폴더 설정 · 이름 바꾸기 · 이동 · 삭제)
 *
 * 왜 분리했는가:
 * - DirectoryView가 레이아웃·탐색·명령 조율에 집중하고, 4개 대화창의 분기 렌더링과
 *   닫힘/저장 후 포커스 복귀 처리를 한 곳에서 관리하도록 분리했습니다.
 */

import type { ProductCodeSettings, ProductFolder, ProductItem } from '../../../shared/types';
import { DirectoryDeleteDialog } from './DirectoryDeleteDialog';
import { DirectoryMoveDialog } from './DirectoryMoveDialog';
import { FolderRenameDialog } from './FolderRenameDialog';
import { FolderSettingsDialog, type FolderSettingsMode } from './FolderSettingsDialog';

export type DirectoryDialogState =
  | null
  | { kind: 'settings'; mode: FolderSettingsMode }
  | { kind: 'rename'; folder: ProductFolder }
  | {
      kind: 'move';
      folderIds: number[];
      productIds: number[];
      targetId: number | null;
      pickTarget: boolean;
      fromClipboard: boolean;
    }
  | { kind: 'delete'; folderIds: number[]; productIds: number[] };

interface DirectoryDialogsProps {
  dialog: DirectoryDialogState;
  folders: ProductFolder[];
  settings: ProductCodeSettings;
  allProducts: ProductItem[];
  takenCodes: Set<string>;
  onClose: () => void;
  onFolderSaved: () => void;
  onMoved: (fromClipboard: boolean) => void;
  onDeleted: () => void;
}

export function DirectoryDialogs({
  dialog,
  folders,
  settings,
  allProducts,
  takenCodes,
  onClose,
  onFolderSaved,
  onMoved,
  onDeleted,
}: DirectoryDialogsProps) {
  if (!dialog) return null;

  if (dialog.kind === 'settings') {
    return (
      <FolderSettingsDialog
        mode={dialog.mode}
        folders={folders}
        settings={settings}
        takenCodes={takenCodes}
        onClose={onClose}
        onSaved={onFolderSaved}
      />
    );
  }

  if (dialog.kind === 'rename') {
    return (
      <FolderRenameDialog
        folder={dialog.folder}
        folders={folders}
        onClose={onClose}
        onSaved={onFolderSaved}
      />
    );
  }

  if (dialog.kind === 'move') {
    return (
      <DirectoryMoveDialog
        folders={folders}
        settings={settings}
        allProducts={allProducts}
        takenCodes={takenCodes}
        folderIds={dialog.folderIds}
        productIds={dialog.productIds}
        initialTargetId={dialog.targetId}
        pickTarget={dialog.pickTarget}
        onClose={onClose}
        onMoved={() => onMoved(dialog.fromClipboard)}
      />
    );
  }

  return (
    <DirectoryDeleteDialog
      folders={folders}
      allProducts={allProducts}
      folderIds={dialog.folderIds}
      productIds={dialog.productIds}
      onClose={onClose}
      onDeleted={onDeleted}
    />
  );
}
