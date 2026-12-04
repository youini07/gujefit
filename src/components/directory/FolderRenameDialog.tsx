/**
 * [src/components/directory/FolderRenameDialog.tsx]
 * 폴더 이름 바꾸기 작은 대화창 (F2 · 우클릭 · 툴바)
 *
 * 왜 별도로 두었는가:
 * - 이름만 빠르게 바꾸는 일이 가장 잦으므로, 코드·번호까지 보이는 폴더 설정 창보다
 *   입력창 하나 + Enter로 끝나는 가벼운 흐름을 제공합니다.
 */

import { useState } from 'react';
import type { ProductFolder } from '../../../shared/types';
import { sanitizeFolderName } from '../../../shared/productCodeRules';
import { updateFolder } from '../../lib/folderApi';
import { useToast } from '../ToastContext';
import { DirectoryDialogShell } from './DirectoryDialogShell';
import { BTN_SECONDARY, INPUT_BASE } from './directoryActions';

interface FolderRenameDialogProps {
  folder: ProductFolder;
  folders: ProductFolder[];
  onClose: () => void;
  onSaved: () => void;
}

export function FolderRenameDialog({ folder, folders, onClose, onSaved }: FolderRenameDialogProps) {
  const toast = useToast();
  const [name, setName] = useState(folder.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const cleanName = sanitizeFolderName(name);
  const duplicate = folders.some(
    (f) =>
      f.id !== folder.id &&
      (f.parentId ?? null) === (folder.parentId ?? null) &&
      f.name.trim().toLowerCase() === cleanName.toLowerCase()
  );
  const canSave = !busy && cleanName !== '' && !duplicate;

  const handleSave = async () => {
    if (!canSave) return;
    if (cleanName === folder.name) {
      onClose();
      return;
    }
    setBusy(true);
    setError('');
    try {
      await updateFolder(folder.id, { name: cleanName });
      toast.success(`폴더 이름을 '${cleanName}'(으)로 바꿨습니다.`);
      onSaved();
    } catch (err: any) {
      setError(err?.message || '이름을 바꾸지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <DirectoryDialogShell
      title="이름 바꾸기"
      subtitle={folder.name}
      size="sm"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className={BTN_SECONDARY}>
            취소
          </button>
          <button
            type="submit"
            form="folder-rename-form"
            disabled={!canSave}
            className="h-10 sm:h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busy ? '저장 중' : '저장'}
          </button>
        </>
      }
    >
      <form
        id="folder-rename-form"
        className="space-y-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSave();
        }}
      >
        <input
          autoFocus
          aria-label="새 폴더 이름"
          value={name}
          maxLength={40}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setName(e.target.value)}
          className={INPUT_BASE}
        />
        {duplicate && <p className="text-xs text-rose-600">같은 위치에 같은 이름의 폴더가 있습니다.</p>}
        {error && <p className="text-xs font-bold text-rose-600">{error}</p>}
      </form>
    </DirectoryDialogShell>
  );
}
