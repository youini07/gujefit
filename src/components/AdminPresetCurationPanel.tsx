import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  EyeOff,
  Images,
  Maximize2,
  RefreshCw,
  SlidersHorizontal,
  ToggleLeft,
  ToggleRight,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  ArchivedFittingModel,
  FittingPresetStatus,
  FittingRolloutSettings,
} from '../../shared/types';
import {
  BG_LABELS,
  BODY_LEVEL_SHORT,
  MOOD_SHORT_LABELS,
  POSE_SHORT_LABELS,
  VOLUME_TIER_LABELS,
  ZIPPER_SHORT_LABELS,
} from './FittingPresetGallery';
import { useToast } from './ToastContext';

type ModerationTab = 'approved' | 'rejected' | 'all' | 'pending';
type BulkActionType = 'exclude' | 'approve' | 'delete';
type AdminPresetRow = ArchivedFittingModel & { ownerUsername?: string };

interface PresetCounts {
  pending: number;
  approved: number;
  rejected: number;
}

const EMPTY_COUNTS: PresetCounts = { pending: 0, approved: 0, rejected: 0 };
const MAX_BULK_CHUNK_SIZE = 200;

// Clean Studio 공통 버튼 토큰 (긴 클래스 중복을 줄이고 일관된 높이와 줄바꿈 방지를 보장합니다)
const BTN_CARD_DARK =
  'min-h-9 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50';
const BTN_CARD_OUTLINE =
  'min-h-9 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50';
const BTN_CARD_DANGER =
  'min-h-9 px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50';
const BTN_MODAL_DARK =
  'min-h-10 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50';
const BTN_MODAL_OUTLINE =
  'min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50';
const BTN_MODAL_DANGER =
  'min-h-10 px-3.5 py-2 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50';

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

function formatDateYmd(value?: string): string {
  if (!value) return '-';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    const prefix = value.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(prefix) ? prefix : '-';
  }
  const yyyy = parsed.getFullYear();
  const mm = String(parsed.getMonth() + 1).padStart(2, '0');
  const dd = String(parsed.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getEffectiveStatus(item: AdminPresetRow): FittingPresetStatus {
  // 구버전 레코드(presetStatus 미기록 + isPublic=true)도 백엔드 목록 필터와 동일하게 'approved'로 해석합니다.
  if (item.presetStatus) return item.presetStatus;
  return item.isPublic ? 'approved' : 'pending';
}

function getStatusBadge(status?: FittingPresetStatus): { label: string; cls: string } {
  if (status === 'approved') {
    return { label: '사용 중', cls: 'bg-emerald-50 border-emerald-200 text-emerald-800' };
  }
  if (status === 'rejected') {
    return { label: '제외됨', cls: 'bg-slate-100 border-slate-200 text-slate-600' };
  }
  if (status === 'personal') {
    return { label: '개인 전용', cls: 'bg-slate-100 border-slate-200 text-slate-600' };
  }
  return { label: '기존 대기', cls: 'bg-amber-50 border-amber-200 text-amber-800' };
}

function getSourceTag(sourceType?: ArchivedFittingModel['sourceType']): string {
  // 병렬 스키마 전환 중에도 타입 에러 없이 신규 'auto_generated' 값을 안전하게 판별합니다.
  const raw: string | undefined = sourceType;
  if (raw === 'auto_generated') return '생성 자동수집';
  if (raw === 'auto_applied') return '적용 자동수집';
  if (raw === 'seed') return '시드';
  return '수동';
}

function buildMetadataChips(item: AdminPresetRow): string[] {
  const meta = item.optionsMeta || {};
  const genderText = meta.gender || item.gender || '남성';
  const heightVal = Number(meta.heightCm || item.heightCm || 0);
  const heightText = heightVal > 0 ? `${heightVal}cm` : '';
  const bodyKey = meta.bodyType || item.bodyType;
  const bodyText = BODY_LEVEL_SHORT[bodyKey] || bodyKey || '';
  const tierKey = meta.volumeTier || item.volumeTier;
  const tierText = (tierKey && VOLUME_TIER_LABELS[tierKey]) || '표준';
  const moodText = MOOD_SHORT_LABELS[meta.stylingMood || 'auto'] || '자동 무드';
  const poseText =
    meta.framing === 'mirror_selfie'
      ? '거울 셀카'
      : POSE_SHORT_LABELS[meta.poseStyle || 'auto'] || '자동 포즈';
  const bgText =
    meta.bgLabel ||
    (meta.backgroundTheme ? BG_LABELS[meta.backgroundTheme] : '') ||
    item.bgLabel ||
    '기본 배경';
  const zipperText =
    ZIPPER_SHORT_LABELS[meta.zipperState || item.zipperState || 'auto'] || '지퍼 자동';
  const categoryText = (meta.category || '').trim();

  return [
    genderText,
    heightText,
    bodyText,
    tierText,
    moodText,
    poseText,
    bgText,
    zipperText,
    categoryText,
  ].filter(Boolean);
}

export function AdminPresetCurationPanel() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const selectAllRef = useRef<HTMLInputElement | null>(null);

  const [rollout, setRollout] = useState<FittingRolloutSettings>({
    standardVtonPublicEnabled: false,
  });
  const [savingRollout, setSavingRollout] = useState(false);
  const [cleaningSeeds, setCleaningSeeds] = useState(false);

  // Opt-Out 정책: 진입 즉시 자동 수집·사용 중인 최신 AI 모델핏을 바로 검수·제외할 수 있게 합니다.
  const [statusTab, setStatusTab] = useState<ModerationTab>('approved');
  const [items, setItems] = useState<AdminPresetRow[]>([]);
  const [counts, setCounts] = useState<PresetCounts>(EMPTY_COUNTS);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [draftLabels, setDraftLabels] = useState<Record<number, string>>({});
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [previewItem, setPreviewItem] = useState<AdminPresetRow | null>(null);

  const removeSelectedId = useCallback((id: number) => {
    setSelectedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const loadRollout = useCallback(async () => {
    try {
      const res = await apiFetch<{ settings?: FittingRolloutSettings }>('/api/admin/fitting-rollout');
      if (res.settings) {
        setRollout({ standardVtonPublicEnabled: Boolean(res.settings.standardVtonPublicEnabled) });
      }
    } catch (err: unknown) {
      toastRef.current.error('오픈 설정 조회 실패', getErrorMessage(err, '설정을 불러오지 못했습니다.'));
    }
  }, []);

  const loadPresets = useCallback(async (tab: ModerationTab) => {
    setLoading(true);
    try {
      const res = await apiFetch<{ items?: AdminPresetRow[]; counts?: PresetCounts }>(
        `/api/admin/fitting-presets?status=${tab}`
      );
      const nextItems = Array.isArray(res.items) ? res.items : [];
      setItems(nextItems);

      // 새로고침 후 현재 목록에서 사라진 항목이 선택 상태에 남지 않도록 정리합니다.
      const visibleIdSet = new Set(nextItems.map((row) => row.id));
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set<number>();
        prev.forEach((id) => {
          if (visibleIdSet.has(id)) next.add(id);
        });
        return next.size === prev.size ? prev : next;
      });

      if (res.counts) {
        const nextCounts: PresetCounts = {
          pending: Number(res.counts.pending || 0),
          approved: Number(res.counts.approved || 0),
          rejected: Number(res.counts.rejected || 0),
        };
        setCounts(nextCounts);
        // 기존 대기 탭이 모두 비워지면 조건부 탭이 사라지므로 기본 '수집 · 사용 중' 탭으로 복귀합니다.
        if (tab === 'pending' && nextCounts.pending === 0) {
          setStatusTab('approved');
        }
      }
    } catch (err: unknown) {
      toastRef.current.error('수집 목록 로드 실패', getErrorMessage(err, '목록을 불러오지 못했습니다.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRollout();
  }, [loadRollout]);

  useEffect(() => {
    void loadPresets(statusTab);
  }, [statusTab, loadPresets]);

  // 확대 보기 모달이 열린 동안 Escape 키로 즉시 닫을 수 있게 지원합니다.
  useEffect(() => {
    if (!previewItem) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewItem(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [previewItem]);

  const visibleIds = items.map((item) => item.id);
  const selectedCount = selectedIds.size;
  const allVisibleSelected = items.length > 0 && visibleIds.every((id) => selectedIds.has(id));
  const someVisibleSelected = selectedCount > 0 && !allVisibleSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const handleSwitchTab = (nextTab: ModerationTab) => {
    if (nextTab === statusTab) return;
    setSelectedIds(new Set());
    setStatusTab(nextTab);
  };

  const handleToggleSelectItem = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    setSelectedIds(allVisibleSelected ? new Set() : new Set(visibleIds));
  };

  const handleToggleRollout = async () => {
    if (savingRollout) return;
    const nextEnabled = !rollout.standardVtonPublicEnabled;
    const confirmed = window.confirm(
      nextEnabled
        ? '스탠다드 VTON 탭을 전체 일반 고객에게 오픈하시겠습니까?\n수집·사용 중인 공용 모델 뱅크가 충분한지 먼저 확인해 주세요.'
        : '스탠다드 VTON 탭을 일반 고객에게서 숨기고 나노바나나 2.1 단독 운영으로 전환하시겠습니까?'
    );
    if (!confirmed) return;

    setSavingRollout(true);
    try {
      const res = await apiFetch<{ settings?: FittingRolloutSettings }>('/api/admin/fitting-rollout', {
        method: 'PUT',
        body: JSON.stringify({ standardVtonPublicEnabled: nextEnabled }),
      });
      const applied = Boolean(res.settings?.standardVtonPublicEnabled ?? nextEnabled);
      setRollout({ standardVtonPublicEnabled: applied });
      toastRef.current.success(
        applied ? '스탠다드 VTON 전체 오픈됨' : '나노바나나 2.1 단독 운영으로 전환됨'
      );
    } catch (err: unknown) {
      toastRef.current.error('오픈 설정 변경 실패', getErrorMessage(err, '설정을 변경하지 못했습니다.'));
    } finally {
      setSavingRollout(false);
    }
  };

  const handleCleanSeededModels = async () => {
    if (cleaningSeeds) return;
    const confirmed = window.confirm(
      '테스트용 시드(seed) 베이스 모델을 모두 삭제하시겠습니까?\n고객 착샷으로 수집된 프리셋과 수동 저장 모델은 유지됩니다.'
    );
    if (!confirmed) return;

    setCleaningSeeds(true);
    try {
      const res = await apiFetch<{ deletedCount?: number }>('/api/admin/fitting-presets/seeded/all', {
        method: 'DELETE',
      });
      const deletedCount = Number(res.deletedCount || 0);
      toastRef.current.success(
        deletedCount > 0 ? `기존 시드 모델 ${deletedCount}건 정리 완료` : '정리할 시드 모델이 없습니다.'
      );
      await loadPresets(statusTab);
    } catch (err: unknown) {
      toastRef.current.error('시드 모델 정리 실패', getErrorMessage(err, '정리에 실패했습니다.'));
    } finally {
      setCleaningSeeds(false);
    }
  };

  const handleUpdatePreset = async (
    item: AdminPresetRow,
    nextStatus: 'pending' | 'approved' | 'rejected',
    options?: { labelOnly?: boolean }
  ) => {
    if (busyId !== null || bulkBusy) return;
    setBusyId(item.id);
    try {
      const editedLabel = (draftLabels[item.id] ?? item.label).trim() || item.label;
      await apiFetch(`/api/admin/fitting-presets/${item.id}`, {
        method: 'PUT',
        body: JSON.stringify({ presetStatus: nextStatus, label: editedLabel }),
      });
      setDraftLabels((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      if (!options?.labelOnly) {
        removeSelectedId(item.id);
        if (previewItem?.id === item.id) setPreviewItem(null);
      } else if (previewItem?.id === item.id) {
        setPreviewItem({ ...previewItem, label: editedLabel });
      }

      const statusMsg = options?.labelOnly
        ? '모델핏 이름이 저장되었습니다.'
        : nextStatus === 'rejected'
          ? '제외 처리되었습니다. (제외됨 탭에서 언제든 복구 가능)'
          : item.presetStatus === 'rejected'
            ? '다시 포함되어 공용 모델핏으로 사용됩니다.'
            : '공개 전환되어 공용 모델핏으로 사용됩니다.';
      toastRef.current.success(statusMsg);
      await loadPresets(statusTab);
    } catch (err: unknown) {
      toastRef.current.error('상태 변경 실패', getErrorMessage(err, '처리에 실패했습니다.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeletePreset = async (item: AdminPresetRow) => {
    if (busyId !== null || bulkBusy) return;
    const confirmed = window.confirm(
      `[${item.label}] 모델핏을 영구 삭제하시겠습니까?\n삭제 후에는 복구할 수 없습니다.`
    );
    if (!confirmed) return;

    setBusyId(item.id);
    try {
      await apiFetch(`/api/admin/fitting-presets/${item.id}`, { method: 'DELETE' });
      removeSelectedId(item.id);
      if (previewItem?.id === item.id) setPreviewItem(null);
      toastRef.current.info('영구 삭제 완료', `${item.label} 항목이 제거되었습니다.`);
      await loadPresets(statusTab);
    } catch (err: unknown) {
      toastRef.current.error('영구 삭제 실패', getErrorMessage(err, '삭제에 실패했습니다.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleBulkAction = async (
    action: BulkActionType,
    targetIds?: number[],
    customSuccessMsg?: (affected: number) => string
  ) => {
    if (busyId !== null || bulkBusy) return;
    const ids = targetIds ?? Array.from(selectedIds);
    if (ids.length === 0) return;

    if (action === 'delete') {
      const confirmed = window.confirm(
        `선택한 ${ids.length}건의 모델핏을 영구 삭제하시겠습니까?\n삭제 후에는 복구할 수 없습니다.`
      );
      if (!confirmed) return;
    }

    setBulkBusy(true);
    try {
      // 서버 일괄 처리 상한(200건/요청)을 초과해도 끊김 없이 처리되도록 200건 단위로 분할 전송합니다.
      let affected = 0;
      for (let i = 0; i < ids.length; i += MAX_BULK_CHUNK_SIZE) {
        const chunk = ids.slice(i, i + MAX_BULK_CHUNK_SIZE);
        const res = await apiFetch<{ affectedCount?: number }>('/api/admin/fitting-presets/bulk', {
          method: 'POST',
          body: JSON.stringify({ action, ids: chunk }),
        });
        affected += Number(res.affectedCount ?? chunk.length);
      }
      setSelectedIds(new Set());
      if (previewItem && ids.includes(previewItem.id)) setPreviewItem(null);

      if (customSuccessMsg) {
        toastRef.current.success(customSuccessMsg(affected));
      } else if (action === 'exclude') {
        toastRef.current.success(
          `선택 ${affected}건이 제외 처리되었습니다. (제외됨 탭에서 언제든 복구 가능)`
        );
      } else if (action === 'approve') {
        toastRef.current.success(`선택 ${affected}건이 공개 포함되었습니다.`);
      } else {
        toastRef.current.info('일괄 영구 삭제 완료', `${affected}건의 항목이 제거되었습니다.`);
      }

      await loadPresets(statusTab);
    } catch (err: unknown) {
      toastRef.current.error('일괄 처리 실패', getErrorMessage(err, '일괄 작업에 실패했습니다.'));
    } finally {
      setBulkBusy(false);
    }
  };

  const totalCount = counts.approved + counts.rejected + counts.pending;
  const subTabs: Array<{ key: ModerationTab; label: string }> = [
    { key: 'approved', label: `수집 · 사용 중 (${counts.approved})` },
    { key: 'rejected', label: `제외됨 (${counts.rejected})` },
    { key: 'all', label: `전체 (${totalCount})` },
    ...(counts.pending > 0
      ? [{ key: 'pending' as const, label: `기존 대기 (${counts.pending})` }]
      : []),
  ];

  const emptyMessage =
    statusTab === 'approved'
      ? '수집되어 사용 중인 AI 모델핏이 없습니다.'
      : statusTab === 'rejected'
        ? '제외 처리된 AI 모델핏이 없습니다.'
        : statusTab === 'pending'
          ? '기존 대기 중인 AI 모델핏이 없습니다.'
          : '수집된 AI 모델핏이 없습니다.';

  const previewStatus = previewItem ? getEffectiveStatus(previewItem) : null;
  const previewBadge = previewStatus ? getStatusBadge(previewStatus) : null;
  const previewSource = previewItem ? getSourceTag(previewItem.sourceType) : '';
  const previewChips = previewItem ? buildMetadataChips(previewItem) : [];
  const isPreviewBusy = previewItem !== null && (busyId === previewItem.id || bulkBusy);

  return (
    <div className="space-y-4">
      {/* 1. 상단 스탠다드 VTON 일반 고객 오픈 설정 스트립 */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
            <SlidersHorizontal className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>스탠다드 VTON 일반 고객 오픈 설정</span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            꺼짐 상태에서는 일반 고객에게 나노바나나 2.1 스튜디오만 노출되며, 관리자만 테스트용으로 VTON 탭을 볼 수 있습니다.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={savingRollout}
            onClick={() => void handleToggleRollout()}
            className={`min-h-10 px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50 ${
              rollout.standardVtonPublicEnabled
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs'
                : 'bg-slate-900 hover:bg-slate-800 text-white'
            }`}
          >
            {rollout.standardVtonPublicEnabled ? (
              <ToggleRight className="w-4 h-4 shrink-0" />
            ) : (
              <ToggleLeft className="w-4 h-4 shrink-0" />
            )}
            <span>
              {rollout.standardVtonPublicEnabled
                ? '현재: VTON 전체 오픈'
                : '현재: 나노바나나 단독 운영'}
            </span>
          </button>

          <button
            type="button"
            disabled={cleaningSeeds}
            onClick={() => void handleCleanSeededModels()}
            className="min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>{cleaningSeeds ? '정리 중...' : '기존 시드 모델 정리'}</span>
          </button>
        </div>
      </div>

      {/* 2. 수집 상태 서브 탭 + 기존 대기 전체 공개 + 새로고침 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {subTabs.map((tab) => {
            const active = statusTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleSwitchTab(tab.key)}
                className={`min-h-9 px-3 py-1.5 rounded-xl text-xs font-bold border whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {statusTab === 'pending' && items.length > 0 && (
            <button
              type="button"
              disabled={bulkBusy || busyId !== null}
              onClick={() =>
                void handleBulkAction(
                  'approve',
                  visibleIds,
                  (affected) => `기존 대기 ${affected}건이 모두 공개 전환되었습니다.`
                )
              }
              className="min-h-9 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>기존 대기 전체 공개</span>
            </button>
          )}

          <button
            type="button"
            disabled={loading || bulkBusy}
            onClick={() => void loadPresets(statusTab)}
            className="min-h-9 px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
            <span>새로고침</span>
          </button>
        </div>
      </div>

      {/* 3. 다중 선택 및 일괄 정리 바 */}
      {items.length > 0 && (
        <div className="bg-white rounded-xl border border-slate-200 px-3.5 py-2.5 shadow-2xs flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 min-h-8 text-xs font-bold text-slate-700 cursor-pointer select-none">
              <input
                ref={selectAllRef}
                type="checkbox"
                checked={allVisibleSelected}
                onChange={handleToggleSelectAll}
                aria-label="현재 목록 전체 선택"
                className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600 cursor-pointer"
              />
              <span>현재 목록 전체 선택</span>
            </label>
            <span className="text-xs text-slate-500 tabular-nums">
              {selectedCount > 0 ? (
                <>
                  <strong className="font-bold text-emerald-700">{selectedCount}건 선택됨</strong>
                  {' / '}총 {items.length}건
                </>
              ) : (
                <>총 {items.length}건</>
              )}
            </span>
          </div>

          {selectedCount > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {statusTab !== 'rejected' && (
                <button
                  type="button"
                  disabled={bulkBusy || busyId !== null}
                  onClick={() => void handleBulkAction('exclude')}
                  className="min-h-9 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer disabled:opacity-50"
                >
                  <EyeOff className="w-3.5 h-3.5 shrink-0" />
                  <span>선택 {selectedCount}건 일괄 제외</span>
                </button>
              )}

              {statusTab !== 'approved' && (
                <button
                  type="button"
                  disabled={bulkBusy || busyId !== null}
                  onClick={() => void handleBulkAction('approve')}
                  className="min-h-9 px-3 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>선택 {selectedCount}건 공개 포함</span>
                </button>
              )}

              <button
                type="button"
                disabled={bulkBusy || busyId !== null}
                onClick={() => void handleBulkAction('delete')}
                className="min-h-9 px-3 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>선택 {selectedCount}건 영구 삭제</span>
              </button>

              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setSelectedIds(new Set())}
                className="min-h-9 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-xs font-bold whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
              >
                선택 해제
              </button>
            </div>
          )}
        </div>
      )}

      {/* 4. 수집된 AI 모델핏 카드 그리드 */}
      {loading && items.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 py-14 text-center text-xs font-semibold text-slate-500">
          수집된 AI 모델핏 목록을 불러오는 중입니다...
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 py-14 px-6 text-center">
          <Images className="w-8 h-8 text-slate-300 mx-auto mb-2" />
          <div className="text-xs font-bold text-slate-700">{emptyMessage}</div>
          <p className="text-[11px] text-slate-400 mt-1">
            고객이 프리미엄 AI 모델 착샷을 생성하면 자동으로 수집되어 이곳에 표시됩니다.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {items.map((item) => {
            const effectiveStatus = getEffectiveStatus(item);
            const statusBadge = getStatusBadge(effectiveStatus);
            const sourceTag = getSourceTag(item.sourceType);
            const metaChips = buildMetadataChips(item);
            const isBusy = busyId === item.id || bulkBusy;
            const isSelected = selectedIds.has(item.id);
            const currentLabel = draftLabels[item.id] ?? item.label;
            const isApproved = effectiveStatus === 'approved';
            const isRejected = effectiveStatus === 'rejected';
            const isPending = effectiveStatus === 'pending';
            const hasLabelChanged =
              currentLabel.trim() !== '' && currentLabel.trim() !== item.label.trim();

            return (
              <div
                key={item.id}
                className={`bg-white rounded-2xl border overflow-hidden shadow-2xs flex flex-col transition ${
                  isSelected ? 'border-emerald-600 ring-2 ring-emerald-600/20' : 'border-slate-200'
                }`}
              >
                {/* 3:4 실사 썸네일(클릭 시 원본 확대) + 좌상단 체크박스·상태 배지 + 우상단 출처 태그 */}
                <div className="relative aspect-[3/4] bg-slate-100 overflow-hidden group">
                  <button
                    type="button"
                    onClick={() => setPreviewItem(item)}
                    aria-label={`${item.label} 원본 크게 보기`}
                    className="block w-full h-full cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-inset focus:ring-emerald-600"
                  >
                    <img
                      src={item.imageUrl}
                      alt={item.label}
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                    <span className="pointer-events-none absolute bottom-2 right-2 w-7 h-7 rounded-lg bg-slate-900/75 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                      <Maximize2 className="w-3.5 h-3.5" />
                    </span>
                  </button>

                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute top-2 left-2 z-10 flex items-center gap-1.5"
                  >
                    <label
                      onClick={(e) => e.stopPropagation()}
                      className="w-7 h-7 rounded-lg bg-white/95 border border-slate-200 shadow-2xs flex items-center justify-center cursor-pointer hover:border-slate-400 transition shrink-0"
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleToggleSelectItem(item.id)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`${item.label} 선택`}
                        className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600 cursor-pointer"
                      />
                    </label>
                    <span
                      className={`px-2 py-0.5 rounded-md border text-[10px] font-bold whitespace-nowrap shrink-0 ${statusBadge.cls}`}
                    >
                      {statusBadge.label}
                    </span>
                  </div>

                  <span className="pointer-events-none absolute top-2 right-2 z-10 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-bold whitespace-nowrap shrink-0">
                    {sourceTag}
                  </span>
                </div>

                {/* 카드 정보 + 9옵션 메타 칩 + 원클릭 제외/복구/삭제 액션 */}
                <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                  <div className="space-y-2.5">
                    <div>
                      <input
                        type="text"
                        aria-label="프리셋 이름"
                        value={currentLabel}
                        onChange={(e) =>
                          setDraftLabels((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        className="w-full min-h-9 px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                      />
                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                        <span className="truncate">{item.ownerUsername || `UID #${item.userId}`}</span>
                        <span className="shrink-0">{formatDateYmd(item.createdAt)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1">
                      {metaChips.map((chip, idx) => (
                        <span
                          key={`${item.id}-chip-${idx}`}
                          className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[10px] font-semibold whitespace-nowrap shrink-0 tabular-nums"
                        >
                          {chip}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* 하단 액션 버튼 */}
                  <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-1.5">
                    {isApproved ? (
                      <>
                        {hasLabelChanged && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleUpdatePreset(item, 'approved', { labelOnly: true })}
                            className={`flex-1 ${BTN_CARD_DARK}`}
                          >
                            <Check className="w-3.5 h-3.5 shrink-0" />
                            <span>이름 저장</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleUpdatePreset(item, 'rejected')}
                          className={`${hasLabelChanged ? '' : 'flex-1'} ${BTN_CARD_OUTLINE}`}
                        >
                          <EyeOff className="w-3.5 h-3.5 shrink-0" />
                          <span>제외</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleUpdatePreset(item, 'approved')}
                          className={`flex-1 ${BTN_CARD_DARK}`}
                        >
                          <Check className="w-3.5 h-3.5 shrink-0" />
                          <span>{isRejected ? '다시 포함' : '공개 전환'}</span>
                        </button>

                        {isRejected && hasLabelChanged && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleUpdatePreset(item, 'rejected', { labelOnly: true })}
                            className={BTN_CARD_OUTLINE}
                          >
                            <Check className="w-3.5 h-3.5 shrink-0" />
                            <span>이름 저장</span>
                          </button>
                        )}

                        {isPending && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleUpdatePreset(item, 'rejected')}
                            className={BTN_CARD_OUTLINE}
                          >
                            <EyeOff className="w-3.5 h-3.5 shrink-0" />
                            <span>제외</span>
                          </button>
                        )}
                      </>
                    )}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDeletePreset(item)}
                      aria-label={`${item.label} 삭제`}
                      title="영구 삭제"
                      className={BTN_CARD_DANGER}
                    >
                      <Trash2 className="w-3.5 h-3.5 shrink-0" />
                      <span>삭제</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 5. 원본 크게 보기 라이트박스 모달 */}
      {previewItem && previewBadge && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${previewItem.label} 원본 상세 보기`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setPreviewItem(null);
          }}
          className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0 flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-extrabold text-slate-900 truncate">{previewItem.label}</h3>
                <span
                  className={`px-2 py-0.5 rounded-md border text-[10px] font-bold whitespace-nowrap shrink-0 ${previewBadge.cls}`}
                >
                  {previewBadge.label}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[10px] font-bold whitespace-nowrap shrink-0">
                  {previewSource}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                aria-label="닫기"
                className="min-h-9 min-w-9 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 flex items-center justify-center whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto space-y-4">
              <div className="bg-slate-100 rounded-xl overflow-hidden flex items-center justify-center">
                <img
                  src={previewItem.imageUrl}
                  alt={previewItem.label}
                  className="max-h-[70vh] w-full object-contain"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
                <span className="font-semibold text-slate-800">
                  생성자: {previewItem.ownerUsername || `UID #${previewItem.userId}`}
                </span>
                <span>수집일: {formatDateYmd(previewItem.createdAt)}</span>
              </div>

              {previewChips.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {previewChips.map((chip, idx) => (
                    <span
                      key={`preview-chip-${idx}`}
                      className="px-2 py-1 rounded-md bg-slate-100 text-slate-700 text-[11px] font-semibold whitespace-nowrap shrink-0 tabular-nums"
                    >
                      {chip}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="px-4 sm:px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {previewStatus === 'approved' ? (
                  <button
                    type="button"
                    disabled={isPreviewBusy}
                    onClick={() => void handleUpdatePreset(previewItem, 'rejected')}
                    className={BTN_MODAL_DARK}
                  >
                    <EyeOff className="w-3.5 h-3.5 shrink-0" />
                    <span>제외</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={isPreviewBusy}
                      onClick={() => void handleUpdatePreset(previewItem, 'approved')}
                      className={BTN_MODAL_DARK}
                    >
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>{previewStatus === 'rejected' ? '다시 포함' : '공개 전환'}</span>
                    </button>
                    {previewStatus === 'pending' && (
                      <button
                        type="button"
                        disabled={isPreviewBusy}
                        onClick={() => void handleUpdatePreset(previewItem, 'rejected')}
                        className={BTN_MODAL_OUTLINE}
                      >
                        <EyeOff className="w-3.5 h-3.5 shrink-0" />
                        <span>제외</span>
                      </button>
                    )}
                  </>
                )}

                <button
                  type="button"
                  disabled={isPreviewBusy}
                  onClick={() => void handleDeletePreset(previewItem)}
                  className={BTN_MODAL_DANGER}
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span>영구 삭제</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className={BTN_MODAL_OUTLINE}
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
