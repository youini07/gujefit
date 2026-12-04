/**
 * [src/components/directory/FolderSettingsDialog.tsx]
 * 새 폴더 · 폴더 수정 · 품번 규칙 공용 설정 대화창
 *
 * 왜 이렇게 짰는가:
 * - 이름 · 폴더 코드 · 시작 번호와 계정 공통 품번 규칙(자릿수 · 구분자)이 함께 품번을 결정하므로,
 *   한 화면에서 고치면서 "다음 등록 상품 품번"을 즉시 확인할 수 있게 합니다.
 * - 미리보기는 서버 발급과 같은 previewNextProductCode를 써서 실제 택 품번과 1글자도 어긋나지 않게 합니다.
 */

import { useMemo, useState } from 'react';
import { ChevronDown, Hash } from 'lucide-react';
import type { ProductCodeSettings, ProductFolder } from '../../../shared/types';
import {
  formatAutoProductCode,
  formatFolderPathLabel,
  previewNextProductCode,
  sanitizeFolderCode,
  sanitizeFolderName,
  sanitizeSerialNumber,
} from '../../../shared/productCodeRules';
import { createFolder, saveProductCodeSettings, updateFolder } from '../../lib/folderApi';
import { useToast } from '../ToastContext';
import { DirectoryDialogShell } from './DirectoryDialogShell';
import { BTN_SECONDARY, INPUT_BASE } from './directoryActions';

export type FolderSettingsMode =
  | { kind: 'create'; parentId: number | null }
  | { kind: 'edit'; folderId: number }
  | { kind: 'rules' };

interface FolderSettingsDialogProps {
  mode: FolderSettingsMode;
  folders: ProductFolder[];
  settings: ProductCodeSettings;
  takenCodes: Set<string>;
  onClose: () => void;
  onSaved: (info: { createdFolderId?: number }) => void;
}

const DIGIT_OPTIONS: ProductCodeSettings['serialDigits'][] = [3, 4, 5];
const SEPARATOR_OPTIONS: Array<{ value: ProductCodeSettings['separator']; label: string }> = [
  { value: '', label: '없음' },
  { value: '-', label: '-' },
  { value: '_', label: '_' },
];
const DRAFT_ID = -1;

export function FolderSettingsDialog({
  mode,
  folders,
  settings,
  takenCodes,
  onClose,
  onSaved,
}: FolderSettingsDialogProps) {
  const toast = useToast();
  const editing = mode.kind === 'edit' ? folders.find((f) => f.id === mode.folderId) : undefined;
  const parentId = mode.kind === 'create' ? mode.parentId : editing ? editing.parentId : null;

  const [name, setName] = useState(editing?.name || '');
  const [code, setCode] = useState(editing?.code || '');
  const [serialText, setSerialText] = useState(String(editing?.nextSerial || 1));
  const [digits, setDigits] = useState(settings.serialDigits);
  const [separator, setSeparator] = useState(settings.separator);
  const [rulesOpen, setRulesOpen] = useState(mode.kind === 'rules');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const cleanName = sanitizeFolderName(name);
  const serial = sanitizeSerialNumber(serialText || 1);
  const draftSettings: ProductCodeSettings = { serialDigits: digits, separator };
  const selfId = mode.kind === 'edit' ? mode.folderId : DRAFT_ID;

  // 같은 위치에 같은 이름 폴더를 미리 막습니다(서버도 한 번 더 검사).
  const duplicateName =
    mode.kind !== 'rules' &&
    cleanName !== '' &&
    folders.some(
      (f) =>
        f.id !== selfId &&
        (f.parentId ?? null) === (parentId ?? null) &&
        f.name.trim().toLowerCase() === cleanName.toLowerCase()
    );

  const preview = useMemo(() => {
    if (mode.kind === 'rules') {
      return { code: formatAutoProductCode(['12', '17'].join(separator), 1, draftSettings), serial: 1 };
    }
    const now = new Date().toISOString();
    const draft: ProductFolder = {
      id: selfId,
      userId: editing?.userId ?? 0,
      parentId: parentId ?? null,
      name: cleanName || '새 폴더',
      code: sanitizeFolderCode(code),
      nextSerial: serial,
      sortOrder: editing?.sortOrder ?? 0,
      createdAt: editing?.createdAt ?? now,
      updatedAt: now,
    };
    const virtual = mode.kind === 'edit' ? folders.map((f) => (f.id === selfId ? draft : f)) : [...folders, draft];
    return previewNextProductCode(virtual, selfId, draftSettings, takenCodes);
    // draftSettings는 digits/separator로부터 매번 새로 만들어지므로 두 원시값을 의존성으로 둡니다.
  }, [mode.kind, selfId, parentId, cleanName, code, serial, digits, separator, folders, takenCodes, editing]);

  const title =
    mode.kind === 'create' ? '새 폴더' : mode.kind === 'edit' ? '폴더 설정' : '품번 규칙';
  const locationLabel =
    mode.kind === 'rules'
      ? '계정 전체 폴더에 공통 적용'
      : parentId === null || parentId === undefined
        ? '위치: 전체 상품'
        : `위치: 전체 상품 > ${formatFolderPathLabel(folders, parentId)}`;
  const canSave = !busy && (mode.kind === 'rules' || (cleanName !== '' && !duplicateName));

  const handleSave = async () => {
    if (!canSave) return;
    setBusy(true);
    setError('');
    try {
      let createdFolderId: number | undefined;
      if (mode.kind === 'create') {
        const res = await createFolder({
          name: cleanName,
          parentId: mode.parentId,
          code: sanitizeFolderCode(code),
          nextSerial: serial,
        });
        createdFolderId = res?.folder?.id;
      } else if (mode.kind === 'edit' && editing) {
        const patch: { name?: string; code?: string; nextSerial?: number } = {};
        if (cleanName !== editing.name) patch.name = cleanName;
        if (sanitizeFolderCode(code) !== (editing.code || '')) patch.code = sanitizeFolderCode(code);
        if (serial !== editing.nextSerial) patch.nextSerial = serial;
        if (Object.keys(patch).length > 0) await updateFolder(editing.id, patch);
      }
      if (digits !== settings.serialDigits || separator !== settings.separator) {
        await saveProductCodeSettings(draftSettings);
      }
      toast.success(mode.kind === 'create' ? `'${cleanName}' 폴더를 만들었습니다.` : `${title}을 저장했습니다.`);
      onSaved({ createdFolderId });
    } catch (err: any) {
      setError(err?.message || '저장하지 못했습니다. 잠시 후 다시 시도하세요.');
    } finally {
      setBusy(false);
    }
  };

  const segmentClass = (active: boolean) =>
    `h-10 sm:h-9 flex-1 rounded-lg text-xs font-bold tabular-nums transition cursor-pointer ${
      active ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
    }`;

  return (
    <DirectoryDialogShell
      title={title}
      subtitle={locationLabel}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className={BTN_SECONDARY}>
            취소
          </button>
          <button
            type="submit"
            form="folder-settings-form"
            disabled={!canSave}
            className="h-10 sm:h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busy ? '저장 중' : mode.kind === 'create' ? '만들기' : '저장'}
          </button>
        </>
      }
    >
      <form
        id="folder-settings-form"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSave();
        }}
      >
        {mode.kind !== 'rules' && (
          <>
            <label className="block space-y-1.5">
              <span className="text-xs font-bold text-slate-700">폴더 이름</span>
              <input
                autoFocus
                value={name}
                maxLength={40}
                onChange={(e) => setName(e.target.value)}
                placeholder="예: 12월"
                className={INPUT_BASE}
              />
              {duplicateName && <span className="block text-xs text-rose-600">같은 위치에 같은 이름의 폴더가 있습니다.</span>}
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-bold text-slate-700">폴더 코드</span>
                <input
                  value={code}
                  onChange={(e) => setCode(sanitizeFolderCode(e.target.value))}
                  placeholder="예: 12"
                  className={`${INPUT_BASE} font-mono uppercase`}
                />
                <span className="block text-[11px] text-slate-500">영문 대문자·숫자 8자 · 비우면 생략</span>
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs font-bold text-slate-700">{mode.kind === 'create' ? '시작 번호' : '다음 발급 번호'}</span>
                <input
                  value={serialText}
                  inputMode="numeric"
                  onChange={(e) => setSerialText(e.target.value.replace(/[^0-9]/g, '').slice(0, 5))}
                  onBlur={() => setSerialText(String(serial))}
                  className={`${INPUT_BASE} tabular-nums`}
                />
                <span className="block text-[11px] text-slate-500">기본 1 · 겹치면 다음 번호로</span>
              </label>
            </div>
          </>
        )}

        <div className="border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => setRulesOpen((v) => !v)}
            aria-expanded={rulesOpen}
            className="w-full min-h-10 flex items-center justify-between gap-2 text-left cursor-pointer"
          >
            <span className="text-xs font-bold text-slate-700">
              품번 규칙 <span className="font-normal text-slate-500">· {digits}자리 · 구분자 {separator || '없음'}</span>
            </span>
            <ChevronDown className={`w-4 h-4 text-slate-400 transition ${rulesOpen ? 'rotate-180' : ''}`} />
          </button>
          {rulesOpen && (
            <div className="pt-2 space-y-3">
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold text-slate-500">일련번호 자릿수</span>
                <div className="flex gap-1 p-0.5 rounded-xl bg-slate-100">
                  {DIGIT_OPTIONS.map((d) => (
                    <button key={d} type="button" onClick={() => setDigits(d)} className={segmentClass(digits === d)}>
                      {d}자리
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold text-slate-500">구분자</span>
                <div className="flex gap-1 p-0.5 rounded-xl bg-slate-100">
                  {SEPARATOR_OPTIONS.map((opt) => (
                    <button key={opt.label} type="button" onClick={() => setSeparator(opt.value)} className={segmentClass(separator === opt.value)}>
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[11px] text-slate-500">규칙은 모든 폴더에 공통 적용됩니다.</p>
            </div>
          )}
        </div>

        <div className="flex items-start gap-2 rounded-xl bg-slate-50 border border-slate-200 px-3 py-2.5">
          <Hash className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
          {preview.code ? (
            <p className="text-xs text-slate-600 leading-relaxed">
              {mode.kind === 'rules' ? '예시(12 > 17 폴더): ' : '이 폴더에서 다음 등록 상품 품번: '}
              <span className="font-mono font-extrabold text-slate-900">{preview.code}</span>
            </p>
          ) : (
            <p className="text-xs text-slate-600 leading-relaxed">폴더 코드가 없어 자동 품번이 붙지 않습니다.</p>
          )}
        </div>

        {error && <p className="text-xs font-bold text-rose-600">{error}</p>}
      </form>
    </DirectoryDialogShell>
  );
}
