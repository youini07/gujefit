import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight, Folder, Inbox, Loader2, X } from 'lucide-react';
import type { FolderTreeResponse, ProductFolder } from '../../shared/types';
import {
  buildFolderPath,
  formatFolderPathLabel,
  MAX_SERIAL_NUMBER,
  previewNextProductCode,
  sanitizeSerialNumber,
} from '../../shared/productCodeRules';
import { setActiveFolder, updateFolder } from '../lib/folderApi';
import { useToast } from './ToastContext';

/**
 * [src/components/FolderPickerDialog.tsx]
 * 저장 위치(작업 폴더) 선택 + 시작 번호 지정 대화창 (PC 대량등록 · 모바일 촬영모드 공용)
 *
 * 설계 의도:
 * - 폴더 생성/이름 변경은 디렉토리 뷰 담당이므로 여기서는 "고르기 + 시작 번호"만 다룹니다.
 *   (등록 흐름 중간에 관리 기능이 섞이면 화면이 복잡해지고 실수 삭제 위험이 커지기 때문)
 * - document.body로 포털 렌더링합니다. 부모 모달의 overflow-hidden · backdrop-filter가
 *   fixed 레이어를 잘라내거나, 모바일 <form> 안에서 Enter 키가 상품 등록을 제출하는 사고를 막기 위함입니다.
 */

export type StorageTone = 'light' | 'dark';

interface FolderPickerDialogProps {
  isOpen: boolean;
  tone: StorageTone;
  tree: FolderTreeResponse | null;
  onClose: () => void;
  /** 저장 성공 후 부모가 폴더 트리를 다시 불러오도록 알립니다. */
  onSaved: () => void;
}

interface FlatRow {
  folder: ProductFolder;
  depth: number;
  hasChildren: boolean;
}

const UNCLASSIFIED_KEY = 'root';

/** 톤별 색상 클래스 (팔레트: slate 구조 + emerald 단일 CTA) */
const TONE_CLASS = {
  light: {
    panel: 'bg-white border-slate-200 text-slate-900',
    divider: 'border-slate-100',
    muted: 'text-slate-500',
    rowIdle: 'hover:bg-slate-50 text-slate-700',
    rowActive: 'bg-slate-100 text-slate-900',
    badge: 'bg-slate-100 border-slate-200 text-slate-600',
    input: 'bg-white border-slate-300 text-slate-900 focus:border-emerald-600',
    secondaryBtn: 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50',
    iconBtn: 'text-slate-400 hover:bg-slate-100 hover:text-slate-700',
  },
  dark: {
    panel: 'bg-slate-900 border-slate-800 text-slate-100',
    divider: 'border-slate-800',
    muted: 'text-slate-400',
    rowIdle: 'hover:bg-slate-800/70 text-slate-300',
    rowActive: 'bg-slate-800 text-white',
    badge: 'bg-slate-950 border-slate-700 text-slate-300',
    input: 'bg-slate-950 border-slate-700 text-white focus:border-emerald-500',
    secondaryBtn: 'bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700',
    iconBtn: 'text-slate-400 hover:bg-slate-800 hover:text-slate-100',
  },
} as const;

export function FolderPickerDialog({ isOpen, tone, tree, onClose, onSaved }: FolderPickerDialogProps) {
  const toast = useToast();
  const cls = TONE_CLASS[tone];
  const folders = tree?.folders ?? [];

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
  const [serialInput, setSerialInput] = useState('');
  const [saving, setSaving] = useState(false);
  // 사용자가 이미 고르거나 입력했다면, 뒤늦게 도착한 최신 트리로 입력값을 덮어쓰지 않기 위한 표시
  const touchedRef = useRef(false);

  const selectedFolder = useMemo(
    () => (selectedId === null ? null : folders.find((f) => f.id === selectedId) ?? null),
    [folders, selectedId]
  );

  // 열릴 때(또는 아직 손대지 않은 상태에서 최신 트리가 도착했을 때) 현재 작업 폴더 기준으로 초기화
  useEffect(() => {
    if (!isOpen) {
      touchedRef.current = false;
      return;
    }
    if (touchedRef.current || !tree) return;
    const activePath = buildFolderPath(tree.folders, tree.activeFolderId);
    const activeLeaf = activePath[activePath.length - 1] ?? null;
    setSelectedId(activeLeaf ? activeLeaf.id : null);
    setSerialInput(activeLeaf ? String(activeLeaf.nextSerial) : '');
    // 작업 폴더까지의 상위 폴더를 펼쳐 둬야 현재 위치가 바로 보입니다.
    setExpandedIds(new Set(activePath.slice(0, -1).map((f) => f.id)));
  }, [isOpen, tree]);

  // ESC 닫기 (저장 중에는 요청 결과를 놓치지 않도록 막음)
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, saving, onClose]);

  // 펼침 상태를 반영한 트리 → 들여쓰기 목록 (sortOrder → 이름 순)
  const visibleRows = useMemo<FlatRow[]>(() => {
    const childrenByParent = new Map<number | null, ProductFolder[]>();
    for (const f of folders) {
      const key = f.parentId ?? null;
      const list = childrenByParent.get(key) || [];
      list.push(f);
      childrenByParent.set(key, list);
    }
    for (const list of childrenByParent.values()) {
      list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ko'));
    }
    const rows: FlatRow[] = [];
    const seen = new Set<number>();
    const walk = (parentId: number | null, depth: number) => {
      for (const f of childrenByParent.get(parentId) || []) {
        if (seen.has(f.id)) continue; // 손상된 순환 데이터 방어
        seen.add(f.id);
        const kids = childrenByParent.get(f.id) || [];
        rows.push({ folder: f, depth, hasChildren: kids.length > 0 });
        if (kids.length > 0 && expandedIds.has(f.id)) walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return rows;
  }, [folders, expandedIds]);

  if (!isOpen || typeof document === 'undefined') return null;

  const settings = tree?.settings ?? { serialDigits: 3 as const, separator: '' as const };
  const fallbackSerial = selectedFolder?.nextSerial ?? 1;
  const typedSerial = sanitizeSerialNumber(serialInput, fallbackSerial);

  // 입력 중인 시작 번호를 반영한 미리보기 (서버 발급과 같은 공용 함수 사용)
  const previewCode = selectedFolder
    ? previewNextProductCode(
        folders.map((f) => (f.id === selectedFolder.id ? { ...f, nextSerial: typedSerial } : f)),
        selectedFolder.id,
        settings
      ).code
    : '';

  const selectRow = (id: number | null) => {
    touchedRef.current = true;
    setSelectedId(id);
    const folder = id === null ? null : folders.find((f) => f.id === id);
    setSerialInput(folder ? String(folder.nextSerial) : '');
  };

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      // 시작 번호를 먼저 저장해야, 작업 폴더 전환 직후 다른 기기에서 등록해도 새 번호부터 발급됩니다.
      if (selectedFolder && previewCode && typedSerial !== selectedFolder.nextSerial) {
        await updateFolder(selectedFolder.id, { nextSerial: typedSerial });
      }
      await setActiveFolder(selectedFolder ? selectedFolder.id : null);
      toast.success(
        `저장 위치가 ${formatFolderPathLabel(folders, selectedFolder?.id ?? null)}로 바뀌었습니다`
      );
      onSaved();
      onClose();
    } catch (err: any) {
      toast.error('저장 위치를 바꾸지 못했습니다', err?.message || '잠시 후 다시 시도해 주세요.');
    } finally {
      setSaving(false);
    }
  };

  const hasFolders = folders.length > 0;
  const unclassifiedCount = tree?.counts?.[UNCLASSIFIED_KEY];

  const dialog = (
    <div
      className="fixed inset-0 z-[70] bg-slate-950/60 flex items-end sm:items-center justify-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="저장 위치 선택"
        className={`w-full sm:max-w-md max-h-[85vh] flex flex-col rounded-t-2xl sm:rounded-2xl border shadow-2xl pb-[env(safe-area-inset-bottom)] ${cls.panel}`}
      >
        {/* 헤더 */}
        <div className={`flex items-center justify-between gap-2 px-4 py-3 border-b ${cls.divider}`}>
          <div className="min-w-0">
            <h3 className="text-sm font-extrabold">저장 위치</h3>
            <p className={`text-[11px] mt-0.5 truncate ${cls.muted}`}>
              새로 등록하는 상품이 이 폴더에 저장되고 품번이 발급됩니다.
            </p>
          </div>
          <button
            type="button"
            aria-label="닫기"
            disabled={saving}
            onClick={onClose}
            className={`min-w-10 min-h-10 rounded-lg inline-flex items-center justify-center shrink-0 transition cursor-pointer ${cls.iconBtn}`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!hasFolders ? (
          <div className={`px-5 py-8 text-center text-xs leading-relaxed ${cls.muted}`}>
            <Folder className="w-6 h-6 mx-auto mb-2 opacity-60" />
            상품 화면의 [디렉토리 뷰]에서 폴더를 먼저 만들어 주세요
          </div>
        ) : (
          <>
            {/* 폴더 트리 목록 */}
            <div className="flex-1 min-h-0 overflow-y-auto px-2 py-2" role="listbox" aria-label="폴더 목록">
              <button
                type="button"
                role="option"
                aria-selected={selectedId === null}
                onClick={() => selectRow(null)}
                className={`w-full min-h-10 px-2 rounded-lg flex items-center gap-2 text-left text-sm transition cursor-pointer ${
                  selectedId === null ? cls.rowActive : cls.rowIdle
                }`}
              >
                <span className="w-6 shrink-0" />
                <Inbox className="w-4 h-4 shrink-0 opacity-70" />
                <span className="flex-1 min-w-0 truncate font-semibold">미분류</span>
                {typeof unclassifiedCount === 'number' && (
                  <span className={`text-[11px] tabular-nums shrink-0 ${cls.muted}`}>{unclassifiedCount}</span>
                )}
                {selectedId === null && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
              </button>

              {visibleRows.map(({ folder, depth, hasChildren }) => {
                const isSelected = selectedId === folder.id;
                const count = tree?.counts?.[String(folder.id)];
                return (
                  <div
                    key={folder.id}
                    className={`w-full min-h-10 rounded-lg flex items-center gap-1 text-sm transition ${
                      isSelected ? cls.rowActive : cls.rowIdle
                    }`}
                    style={{ paddingLeft: `${8 + depth * 16}px` }}
                  >
                    {hasChildren ? (
                      <button
                        type="button"
                        aria-label={expandedIds.has(folder.id) ? '접기' : '펼치기'}
                        onClick={() => toggleExpand(folder.id)}
                        className={`w-6 h-8 rounded inline-flex items-center justify-center shrink-0 cursor-pointer ${cls.muted}`}
                      >
                        {expandedIds.has(folder.id) ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </button>
                    ) : (
                      <span className="w-6 shrink-0" />
                    )}
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => selectRow(folder.id)}
                      onDoubleClick={() => hasChildren && toggleExpand(folder.id)}
                      className="flex-1 min-w-0 min-h-10 pr-2 flex items-center gap-2 text-left cursor-pointer"
                    >
                      <Folder className="w-4 h-4 shrink-0 opacity-70" />
                      <span className="flex-1 min-w-0 truncate font-semibold">{folder.name}</span>
                      {folder.code && (
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-mono font-bold shrink-0 ${cls.badge}`}
                        >
                          {folder.code}
                        </span>
                      )}
                      {typeof count === 'number' && (
                        <span className={`text-[11px] tabular-nums shrink-0 ${cls.muted}`}>{count}</span>
                      )}
                      {isSelected && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* 선택한 폴더의 시작 번호 + 다음 품번 미리보기 */}
            <div className={`px-4 py-3 border-t space-y-2 ${cls.divider}`}>
              <div className={`text-[11px] truncate ${cls.muted}`}>
                선택: <span className="font-bold">{formatFolderPathLabel(folders, selectedId)}</span>
              </div>
              {selectedFolder && previewCode ? (
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-2 text-xs font-bold shrink-0">
                    <span>시작 번호</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={String(MAX_SERIAL_NUMBER).length}
                      value={serialInput}
                      onChange={(e) => {
                        touchedRef.current = true;
                        setSerialInput(e.target.value.replace(/[^0-9]/g, ''));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSave();
                        }
                      }}
                      className={`w-20 min-h-10 px-2.5 rounded-lg border text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/15 transition ${cls.input}`}
                    />
                  </label>
                  <div className="min-w-0 text-xs truncate">
                    <span className={cls.muted}>다음 품번 </span>
                    <span className="font-mono font-extrabold tabular-nums">{previewCode}</span>
                  </div>
                </div>
              ) : (
                <p className={`text-[11px] ${cls.muted}`}>
                  {selectedFolder
                    ? '경로에 폴더 코드가 없어 자동 품번을 만들지 않습니다.'
                    : '미분류는 자동 품번 없이 저장됩니다.'}
                </p>
              )}
              {selectedFolder && previewCode && (
                <p className={`text-[11px] ${cls.muted}`}>이미 있는 품번이면 다음 번호로 넘어갑니다.</p>
              )}
            </div>
          </>
        )}

        {/* 푸터: 이 대화창의 유일한 Primary CTA */}
        <div className={`flex items-center justify-end gap-2 px-4 py-3 border-t ${cls.divider}`}>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className={`min-h-10 px-4 rounded-xl text-xs font-bold transition cursor-pointer ${cls.secondaryBtn}`}
          >
            {hasFolders ? '취소' : '닫기'}
          </button>
          {hasFolders && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="min-h-10 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>이 위치로 저장</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(dialog, document.body);
}
