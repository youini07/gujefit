/**
 * [src/components/directory/DirectoryDeleteDialog.tsx]
 * 폴더 · 상품 삭제 이중 확인 대화창
 *
 * 왜 이렇게 엄격하게 막는가:
 * - 상품 삭제는 되돌릴 수 없고, 폴더째 지우면 화면에 안 보이는(판매완료 등) 상품까지 사라질 수 있습니다.
 * - 그래서 전체 상품 기준으로 정확한 영향 건수를 보여주고,
 *   상품 10개 이상 또는 "폴더와 상품 모두 삭제"일 때는 '삭제'를 직접 입력해야 실행되게 합니다.
 * - 기본값은 가장 안전한 "폴더만 삭제하고 안의 항목은 상위로 이동"입니다.
 */

import { useMemo, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { FolderDeleteMode, ProductFolder, ProductItem } from '../../../shared/types';
import { bulkDeleteProducts, deleteFolder } from '../../lib/folderApi';
import { useToast } from '../ToastContext';
import { DirectoryDialogShell } from './DirectoryDialogShell';
import { BTN_DANGER, BTN_SECONDARY, INPUT_BASE } from './directoryActions';
import { computeDeleteImpact } from './directoryModel';

interface DirectoryDeleteDialogProps {
  folders: ProductFolder[];
  allProducts: ProductItem[];
  folderIds: number[];
  productIds: number[];
  onClose: () => void;
  onDeleted: () => void;
}

const CONFIRM_WORD = '삭제';
const TYPING_THRESHOLD = 10;

export function DirectoryDeleteDialog({
  folders,
  allProducts,
  folderIds,
  productIds,
  onClose,
  onDeleted,
}: DirectoryDeleteDialogProps) {
  const toast = useToast();
  const [mode, setMode] = useState<FolderDeleteMode>('move_up');
  const [confirmText, setConfirmText] = useState('');
  const [busy, setBusy] = useState(false);

  const impact = useMemo(
    () => computeDeleteImpact(folders, allProducts, folderIds, productIds, mode),
    [folders, allProducts, folderIds, productIds, mode]
  );
  const hasFolders = impact.topFolderIds.length > 0;
  const requiresTyping = impact.deletedProductCount >= TYPING_THRESHOLD || (hasFolders && mode === 'delete_all');
  const hasWork = hasFolders || impact.bulkProductIds.length > 0;
  const canDelete = !busy && hasWork && (!requiresTyping || confirmText.trim() === CONFIRM_WORD);

  const handleDelete = async () => {
    if (!canDelete) return;
    setBusy(true);
    let deletedProducts = 0;
    let deletedFolders = 0;
    let movedProducts = 0;
    const errors: string[] = [];
    try {
      if (impact.bulkProductIds.length > 0) {
        try {
          await bulkDeleteProducts(impact.bulkProductIds);
          deletedProducts += impact.bulkProductIds.length;
        } catch (err: any) {
          errors.push(`상품 삭제 실패: ${err?.message || '서버 오류'}`);
        }
      }
      for (const id of impact.topFolderIds) {
        const name = folders.find((f) => f.id === id)?.name || `폴더 ${id}`;
        try {
          const res = await deleteFolder(id, mode);
          deletedFolders += res?.deletedFolderIds?.length ?? 1;
          movedProducts += res?.movedProductCount ?? 0;
          deletedProducts += res?.deletedProductCount ?? 0;
        } catch (err: any) {
          errors.push(`${name}: ${err?.message || '삭제 실패'}`);
        }
      }

      const parts = [
        deletedFolders > 0 ? `폴더 ${deletedFolders}개` : '',
        deletedProducts > 0 ? `상품 ${deletedProducts}개` : '',
      ].filter(Boolean);
      if (parts.length > 0) {
        toast.success(`${parts.join(' · ')} 삭제`, movedProducts > 0 ? `상품 ${movedProducts}개는 상위로 옮겼습니다.` : undefined);
      }
      if (errors.length > 0) toast.error('일부 항목을 삭제하지 못했습니다', errors.slice(0, 3).join(' / '));
      onDeleted();
    } finally {
      setBusy(false);
    }
  };

  const rows: Array<{ label: string; value: string; tone?: 'amber' }> = [];
  if (hasFolders && mode === 'delete_all') {
    rows.push({
      label: '삭제할 폴더',
      value: `${impact.folderTotal}개${impact.subfolderCount > 0 ? ` (하위 폴더 ${impact.subfolderCount}개 포함)` : ''}`,
    });
  }
  if (hasFolders && mode === 'move_up') {
    // 폴더만 지우는 경우 하위 폴더는 통째로 한 단계 위로 올라가므로 지워지는 폴더는 선택한 폴더뿐입니다.
    rows.push({ label: '삭제할 폴더', value: `${impact.topFolderIds.length}개` });
    if (impact.movedUpFolderCount > 0) rows.push({ label: '상위로 옮겨질 하위 폴더', value: `${impact.movedUpFolderCount}개` });
    if (impact.movedUpProductCount > 0) rows.push({ label: '상위로 옮겨질 상품', value: `${impact.movedUpProductCount}개` });
  }
  rows.push({ label: '삭제되는 상품', value: `${impact.deletedProductCount}개` });
  rows.push({
    label: '오픈마켓 등록 상품',
    value: `${impact.registeredCount}개`,
    tone: impact.registeredCount > 0 ? 'amber' : undefined,
  });

  return (
    <DirectoryDialogShell
      title="삭제"
      subtitle="삭제 범위를 확인하세요"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className={BTN_SECONDARY}>
            취소
          </button>
          <button type="button" onClick={() => void handleDelete()} disabled={!canDelete} className={BTN_DANGER}>
            {busy ? '삭제 중' : '삭제'}
          </button>
        </>
      }
    >
      <dl className="divide-y divide-slate-100">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-3 py-2">
            <dt className="text-xs text-slate-500">{row.label}</dt>
            <dd className={`text-sm font-extrabold tabular-nums ${row.tone === 'amber' ? 'text-amber-700' : 'text-slate-900'}`}>
              {row.value}
            </dd>
          </div>
        ))}
      </dl>

      {hasFolders && (
        <fieldset className="space-y-1">
          <legend className="text-xs font-bold text-slate-700 mb-1.5">폴더 삭제 방식</legend>
          {(
            [
              { value: 'move_up', label: '폴더만 삭제하고 안의 상품·하위 폴더는 상위로 이동', hint: '기본 · 상품은 지워지지 않습니다' },
              { value: 'delete_all', label: '폴더와 안의 상품 모두 삭제', hint: '하위 폴더의 상품까지 함께 삭제됩니다' },
            ] as const
          ).map((opt) => (
            <label key={opt.value} className="flex items-start gap-2.5 min-h-10 py-1.5 cursor-pointer">
              <input
                type="radio"
                name="folder-delete-mode"
                checked={mode === opt.value}
                onChange={() => {
                  setMode(opt.value);
                  setConfirmText('');
                }}
                className="mt-0.5 w-4 h-4 accent-rose-600 cursor-pointer"
              />
              <span className="min-w-0">
                <span className="block text-sm font-bold text-slate-900">{opt.label}</span>
                <span className="block text-xs text-slate-500">{opt.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5">
        <TriangleAlert className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
        <p className="text-xs font-bold text-rose-700 leading-relaxed">
          구제핏에서만 삭제되며 오픈마켓 게시물은 남습니다. 삭제한 상품은 되돌릴 수 없습니다.
        </p>
      </div>

      {requiresTyping && (
        <label className="block space-y-1.5">
          <span className="text-xs font-bold text-slate-700">
            확인을 위해 <span className="text-rose-600">{CONFIRM_WORD}</span>를 입력하세요
          </span>
          <input
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder={CONFIRM_WORD}
            autoComplete="off"
            className={INPUT_BASE}
          />
        </label>
      )}
    </DirectoryDialogShell>
  );
}
