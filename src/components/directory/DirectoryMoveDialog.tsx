/**
 * [src/components/directory/DirectoryMoveDialog.tsx]
 * 상품(및 함께 고른 폴더) 이동 확인 대화창
 *
 * 왜 확인창을 두는가:
 * - 상품을 옮기면 대상 폴더 규칙으로 관리품번이 새로 발급될 수 있고,
 *   이미 오픈마켓에 올라간 상품은 마켓 상품명의 (No-품번)·실물 택이 자동으로 바뀌지 않습니다.
 *   사장님이 "새로 발급 / 기존 유지"를 매번 직접 고르고 영향 건수를 확인한 뒤 실행하게 합니다.
 */

import { useMemo, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { FolderMoveCodeMode, ProductCodeSettings, ProductFolder, ProductItem } from '../../../shared/types';
import {
  collectDescendantFolderIds,
  formatFolderPathLabel,
  previewNextProductCode,
} from '../../../shared/productCodeRules';
import { moveProductsToFolder } from '../../lib/folderApi';
import { useToast } from '../ToastContext';
import { DirectoryDialogShell } from './DirectoryDialogShell';
import { BTN_SECONDARY, moveFoldersSequentially } from './directoryActions';
import { buildFolderIndex, flattenFolderTree, isMarketRegistered, productFolderId } from './directoryModel';

interface DirectoryMoveDialogProps {
  folders: ProductFolder[];
  settings: ProductCodeSettings;
  allProducts: ProductItem[];
  takenCodes: Set<string>;
  folderIds: number[];
  productIds: number[];
  initialTargetId: number | null;
  /** 모바일 '이동'처럼 대상 폴더를 대화창 안에서 고를 때 true */
  pickTarget: boolean;
  onClose: () => void;
  onMoved: () => void;
}

const ROOT_VALUE = 'root';

export function DirectoryMoveDialog({
  folders,
  settings,
  allProducts,
  takenCodes,
  folderIds,
  productIds,
  initialTargetId,
  pickTarget,
  onClose,
  onMoved,
}: DirectoryMoveDialogProps) {
  const toast = useToast();
  const [targetId, setTargetId] = useState<number | null>(initialTargetId);
  const [codeMode, setCodeMode] = useState<FolderMoveCodeMode>('reissue');
  const [busy, setBusy] = useState(false);

  const folderIndex = useMemo(() => buildFolderIndex(folders), [folders]);

  // 이미 대상 위치에 있는 폴더·상품은 빼서 제자리 이동·불필요한 품번 재발급을 막습니다(대상을 바꿀 때 대비).
  const movingFolderIds = useMemo(
    () =>
      folderIds.filter((id) => {
        const folder = folderIndex.byId.get(id);
        return Boolean(folder && (folder.parentId ?? null) !== targetId);
      }),
    [folderIds, folderIndex, targetId]
  );

  const movingProducts = useMemo(() => {
    const set = new Set(productIds);
    return allProducts.filter((p) => set.has(p.id) && productFolderId(p, folderIndex.byId) !== targetId);
  }, [allProducts, productIds, folderIndex, targetId]);
  const registeredCount = movingProducts.filter(isMarketRegistered).length;

  // 옮기는 폴더 자신과 그 하위 폴더는 대상 후보에서 뺍니다(순환 이동 방지).
  const targetOptions = useMemo(() => {
    const blocked = new Set<number>();
    folderIds.forEach((id) => collectDescendantFolderIds(folders, id).forEach((x) => blocked.add(x)));
    return flattenFolderTree(folderIndex).filter((row) => !blocked.has(row.folder.id));
  }, [folders, folderIds, folderIndex]);

  const targetLabel = targetId === null ? '미분류(최상위)' : formatFolderPathLabel(folders, targetId);
  const nextCode = previewNextProductCode(folders, targetId, settings, takenCodes).code;

  const handleMove = async () => {
    setBusy(true);
    try {
      const messages: string[] = [];
      const errors: string[] = [];

      if (movingFolderIds.length > 0) {
        const res = await moveFoldersSequentially(folders, movingFolderIds, targetId);
        if (res.movedCount > 0) messages.push(`폴더 ${res.movedCount}개 이동`);
        errors.push(...res.errors);
      }

      if (movingProducts.length > 0) {
        try {
          const beforeCodes = new Map(movingProducts.map((p) => [p.id, (p.productCode || '').trim()]));
          const res = await moveProductsToFolder({ productIds: movingProducts.map((p) => p.id), targetFolderId: targetId, codeMode });
          const moved = Number(res?.movedCount ?? movingProducts.length);
          // 서버 집계값을 우선 쓰고, 구버전 응답이면 이동 전후 품번 비교로 대신 셉니다.
          const reissued =
            typeof res?.reissuedCount === 'number'
              ? res.reissuedCount
              : (res?.products || []).filter(
                  (p) => (p.productCode || '').trim() !== (beforeCodes.get(p.id) ?? '')
                ).length;
          const kept = typeof res?.keptCodeCount === 'number' ? res.keptCodeCount : Math.max(0, moved - reissued);
          messages.push(
            !nextCode && reissued > 0
              ? `${moved}건 이동 · 기본 순번 초기화 ${reissued}건${kept > 0 ? ` · 유지 ${kept}건` : ''}`
              : `${moved}건 이동 · 새 품번 ${reissued}건 · 기존 유지 ${kept}건`
          );
        } catch (err: any) {
          errors.push(err?.message || '상품을 옮기지 못했습니다.');
        }
      }

      if (messages.length > 0) toast.success(messages.join(' / '), `대상: ${targetLabel}`);
      if (errors.length > 0) toast.error('일부 항목을 옮기지 못했습니다', errors.slice(0, 3).join(' / '));
      if (messages.length > 0 || errors.length === 0) onMoved();
    } finally {
      setBusy(false);
    }
  };

  const summary = [
    movingFolderIds.length > 0 ? `폴더 ${movingFolderIds.length}개` : '',
    movingProducts.length > 0 ? `상품 ${movingProducts.length}개` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <DirectoryDialogShell
      title="이동"
      subtitle={`${summary || '항목 없음'} → ${targetLabel}`}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className={BTN_SECONDARY}>
            취소
          </button>
          <button
            type="button"
            onClick={() => void handleMove()}
            disabled={busy || (movingFolderIds.length === 0 && movingProducts.length === 0)}
            className="h-10 sm:h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busy ? '옮기는 중' : '이동'}
          </button>
        </>
      }
    >
      {pickTarget && (
        <label className="block space-y-1.5">
          <span className="text-xs font-bold text-slate-700">옮길 위치</span>
          <select
            value={targetId === null ? ROOT_VALUE : String(targetId)}
            onChange={(e) => setTargetId(e.target.value === ROOT_VALUE ? null : Number(e.target.value))}
            className="w-full h-10 px-3 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15"
          >
            <option value={ROOT_VALUE}>미분류(최상위)</option>
            {targetOptions.map(({ folder, depth }) => (
              <option key={folder.id} value={folder.id}>
                {`${'\u00a0\u00a0'.repeat(depth)}${folder.name}${folder.code ? ` (${folder.code})` : ''}`}
              </option>
            ))}
          </select>
        </label>
      )}

      {movingProducts.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="text-xs font-bold text-slate-700 mb-1.5">관리품번</legend>
          {(
            [
              {
                value: 'reissue',
                label: nextCode ? '관리품번 새로 발급' : '기본 순번으로 초기화',
                hint: nextCode
                  ? `${nextCode}부터 차례로 발급`
                  : '이전 품번은 이력에 남기고 기본 순번(#1, #2…)으로 되돌립니다',
              },
              { value: 'keep', label: '기존 관리품번 유지', hint: '품번은 그대로 두고 위치만 옮깁니다' },
            ] as const
          ).map((opt) => (
            <label key={opt.value} className="flex items-start gap-2.5 min-h-10 py-1.5 cursor-pointer">
              <input
                type="radio"
                name="move-code-mode"
                checked={codeMode === opt.value}
                onChange={() => setCodeMode(opt.value)}
                className="mt-0.5 w-4 h-4 accent-emerald-600 cursor-pointer"
              />
              <span className="min-w-0">
                <span className="block text-sm font-bold text-slate-900">{opt.label}</span>
                <span className="block text-xs text-slate-500 font-mono">{opt.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      {codeMode === 'reissue' &&
        registeredCount > 0 &&
        (Boolean(nextCode) || movingProducts.some((p) => Boolean((p.productCode || '').trim()))) && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5">
          <TriangleAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <p className="text-xs text-amber-900 leading-relaxed">
            마켓에 올라간 상품 {registeredCount}건: 마켓 상품명의 (No-품번)과 실물 택은 자동으로 바뀌지 않습니다. 다음
            업로드·순환 때 {nextCode ? '새 품번이' : '변경된 품번이'} 반영됩니다.
          </p>
        </div>
      )}

      {movingProducts.length === 0 && movingFolderIds.length > 0 && (
        <p className="text-xs text-slate-500">폴더 안의 상품과 하위 폴더도 함께 옮겨지며 품번은 바뀌지 않습니다.</p>
      )}
    </DirectoryDialogShell>
  );
}
