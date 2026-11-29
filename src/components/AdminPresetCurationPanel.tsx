import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  EyeOff,
  Images,
  RefreshCw,
  SlidersHorizontal,
  ToggleLeft,
  ToggleRight,
  Trash2,
  XCircle,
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

type ModerationTab = 'pending' | 'approved' | 'rejected' | 'all';

type AdminPresetRow = ArchivedFittingModel & {
  ownerUsername?: string;
};

interface PresetCounts {
  pending: number;
  approved: number;
  rejected: number;
}

const EMPTY_COUNTS: PresetCounts = { pending: 0, approved: 0, rejected: 0 };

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

function getStatusBadge(status?: FittingPresetStatus): { label: string; cls: string } {
  if (status === 'approved') {
    return { label: '공개 중', cls: 'bg-emerald-50 border-emerald-200 text-emerald-800' };
  }
  if (status === 'rejected') {
    return { label: '반려됨', cls: 'bg-slate-100 border-slate-200 text-slate-600' };
  }
  if (status === 'personal') {
    return { label: '개인 전용', cls: 'bg-slate-100 border-slate-200 text-slate-600' };
  }
  return { label: '검수 대기', cls: 'bg-amber-50 border-amber-200 text-amber-800' };
}

function getSourceTag(sourceType?: ArchivedFittingModel['sourceType']): string {
  if (sourceType === 'auto_applied') return '자동 수집';
  if (sourceType === 'seed') return '시드';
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

  const [rollout, setRollout] = useState<FittingRolloutSettings>({
    standardVtonPublicEnabled: false,
  });
  const [savingRollout, setSavingRollout] = useState(false);
  const [cleaningSeeds, setCleaningSeeds] = useState(false);

  const [statusTab, setStatusTab] = useState<ModerationTab>('pending');
  const [items, setItems] = useState<AdminPresetRow[]>([]);
  const [counts, setCounts] = useState<PresetCounts>(EMPTY_COUNTS);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [draftLabels, setDraftLabels] = useState<Record<number, string>>({});

  const loadRollout = useCallback(async () => {
    try {
      const res = await apiFetch<{ settings?: FittingRolloutSettings }>('/api/admin/fitting-rollout');
      if (res.settings) {
        setRollout({
          standardVtonPublicEnabled: Boolean(res.settings.standardVtonPublicEnabled),
        });
      }
    } catch (err: unknown) {
      toastRef.current.error(
        '오픈 설정 조회 실패',
        err instanceof Error ? err.message : '설정을 불러오지 못했습니다.'
      );
    }
  }, []);

  const loadPresets = useCallback(async (tab: ModerationTab) => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        items?: AdminPresetRow[];
        counts?: PresetCounts;
      }>(`/api/admin/fitting-presets?status=${tab}`);
      setItems(Array.isArray(res.items) ? res.items : []);
      if (res.counts) {
        setCounts({
          pending: Number(res.counts.pending || 0),
          approved: Number(res.counts.approved || 0),
          rejected: Number(res.counts.rejected || 0),
        });
      }
    } catch (err: unknown) {
      toastRef.current.error(
        '프리셋 목록 로드 실패',
        err instanceof Error ? err.message : '목록을 불러오지 못했습니다.'
      );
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

  const handleToggleRollout = async () => {
    if (savingRollout) return;
    const nextEnabled = !rollout.standardVtonPublicEnabled;
    const confirmed = window.confirm(
      nextEnabled
        ? '스탠다드 VTON 탭을 전체 일반 고객에게 오픈하시겠습니까?\n검수 완료된 공용 모델 뱅크가 충분한지 먼저 확인해 주세요.'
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
      toastRef.current.error(
        '오픈 설정 변경 실패',
        err instanceof Error ? err.message : '설정을 변경하지 못했습니다.'
      );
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
      toastRef.current.error(
        '시드 모델 정리 실패',
        err instanceof Error ? err.message : '정리에 실패했습니다.'
      );
    } finally {
      setCleaningSeeds(false);
    }
  };

  const handleUpdatePreset = async (
    item: AdminPresetRow,
    nextStatus: 'pending' | 'approved' | 'rejected'
  ) => {
    if (busyId !== null) return;
    setBusyId(item.id);
    try {
      const editedLabel = (draftLabels[item.id] ?? item.label).trim() || item.label;
      await apiFetch(`/api/admin/fitting-presets/${item.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          presetStatus: nextStatus,
          label: editedLabel,
        }),
      });
      setDraftLabels((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      const statusMsg =
        nextStatus === 'approved'
          ? '프리셋이 승인되어 고객 갤러리에 공개되었습니다.'
          : nextStatus === 'rejected'
            ? '프리셋이 반려·비공개 처리되었습니다.'
            : '프리셋 상태가 검수 대기로 변경되었습니다.';
      toastRef.current.success(statusMsg);
      await loadPresets(statusTab);
    } catch (err: unknown) {
      toastRef.current.error(
        '프리셋 상태 변경 실패',
        err instanceof Error ? err.message : '처리에 실패했습니다.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDeletePreset = async (item: AdminPresetRow) => {
    if (busyId !== null) return;
    const confirmed = window.confirm(
      `[${item.label}] 프리셋을 영구 삭제하시겠습니까?\n삭제 후에는 복구할 수 없습니다.`
    );
    if (!confirmed) return;

    setBusyId(item.id);
    try {
      await apiFetch(`/api/admin/fitting-presets/${item.id}`, { method: 'DELETE' });
      toastRef.current.info('프리셋 삭제 완료', `${item.label} 항목이 제거되었습니다.`);
      await loadPresets(statusTab);
    } catch (err: unknown) {
      toastRef.current.error(
        '프리셋 삭제 실패',
        err instanceof Error ? err.message : '삭제에 실패했습니다.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const subTabs: Array<{ key: ModerationTab; label: string }> = [
    { key: 'pending', label: `검수 대기 (${counts.pending})` },
    { key: 'approved', label: `승인·공개 (${counts.approved})` },
    { key: 'rejected', label: `반려 (${counts.rejected})` },
    { key: 'all', label: '전체' },
  ];

  const emptyMessage =
    statusTab === 'pending'
      ? '검수 대기 중인 프리셋이 없습니다.'
      : statusTab === 'approved'
        ? '승인되어 공개 중인 프리셋이 없습니다.'
        : statusTab === 'rejected'
          ? '반려 처리된 프리셋이 없습니다.'
          : '등록된 프리셋이 없습니다.';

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

      {/* 2. 검수 상태 서브 탭 + 새로고침 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {subTabs.map((tab) => {
            const active = statusTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setStatusTab(tab.key)}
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

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadPresets(statusTab)}
          className="min-h-9 px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
          <span>새로고침</span>
        </button>
      </div>

      {/* 3. 비주얼 프리셋 검수 카드 그리드 */}
      {loading && items.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 py-14 text-center text-xs font-semibold text-slate-500">
          프리셋 검수 목록을 불러오는 중입니다...
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 py-14 px-6 text-center">
          <Images className="w-8 h-8 text-slate-300 mx-auto mb-2" />
          <div className="text-xs font-bold text-slate-700">{emptyMessage}</div>
          <p className="text-[11px] text-slate-400 mt-1">
            셀러가 얼굴 미노출 착샷을 대표사진으로 적용하면 검수 대기열에 자동 수집됩니다.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {items.map((item) => {
            const statusBadge = getStatusBadge(item.presetStatus);
            const sourceTag = getSourceTag(item.sourceType);
            const metaChips = buildMetadataChips(item);
            const isBusy = busyId === item.id;
            const currentLabel = draftLabels[item.id] ?? item.label;
            const isApproved = item.presetStatus === 'approved';
            const hasLabelChanged = currentLabel.trim() !== '' && currentLabel.trim() !== item.label.trim();
            const canReject = item.presetStatus === 'pending' || item.presetStatus === 'approved';

            return (
              <div
                key={item.id}
                className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs flex flex-col"
              >
                {/* 3:4 실사 썸네일 + 상태·출처 태그 */}
                <div className="relative aspect-[3/4] bg-slate-100 overflow-hidden">
                  <img
                    src={item.imageUrl}
                    alt={item.label}
                    className="w-full h-full object-cover"
                    loading="lazy"
                  />
                  <span
                    className={`absolute top-2 left-2 px-2 py-0.5 rounded-md border text-[10px] font-bold whitespace-nowrap shrink-0 ${statusBadge.cls}`}
                  >
                    {statusBadge.label}
                  </span>
                  <span className="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-bold whitespace-nowrap shrink-0">
                    {sourceTag}
                  </span>
                </div>

                {/* 카드 정보 + 9옵션 메타 칩 + 승인/반려/삭제 액션 */}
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
                        <span className="truncate">
                          {item.ownerUsername || `UID #${item.userId}`}
                        </span>
                        <span className="shrink-0">{formatDateYmd(item.createdAt)}</span>
                      </div>
                    </div>

                    {/* 수집된 9옵션 메타데이터 칩 */}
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
                  <div className="pt-2.5 border-t border-slate-100 flex items-center gap-1.5">
                    {(!isApproved || hasLabelChanged) && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleUpdatePreset(item, 'approved')}
                        className="flex-1 min-h-9 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5 shrink-0" />
                        <span>{isApproved ? '이름 저장' : '프리셋 승인 (공개)'}</span>
                      </button>
                    )}

                    {canReject && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleUpdatePreset(item, 'rejected')}
                        className={`${isApproved && !hasLabelChanged ? 'flex-1' : ''} min-h-9 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50`}
                      >
                        {isApproved ? (
                          <EyeOff className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>{isApproved ? '비공개' : '반려'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDeletePreset(item)}
                      aria-label={`${item.label} 삭제`}
                      title="프리셋 영구 삭제"
                      className="min-h-9 px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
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
    </div>
  );
}
