import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, BookmarkPlus, Check, ChevronDown, ChevronUp, Clock, Layers,
  RefreshCw, SlidersHorizontal, Sparkles, Trash2, UserCheck, X, Zap,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  AiFittingOptions, ArchivedFittingModel, FittingAgeGroupKey, FittingBackgroundKey,
  FittingEthnicityKey, FittingFramingKey, FittingPoseStyleKey, FittingPresetMetadata,
  FittingStatusResponse, FittingStylingMoodKey, FittingTrack, GarmentVolumeTier, ProductItem, VtonRecipeKey,
} from '../../shared/types';
import {
  AGE_GROUP_OPTIONS, BG_LABELS, BG_OPTION_GROUPS, BODY_LEVEL_SHORT, ETHNICITY_OPTIONS,
  FEMALE_BODY_TYPE_OPTIONS, FittingPresetGallery, FRAMING_OPTIONS, MALE_BODY_TYPE_OPTIONS,
  OUTDOOR_BG_KEYS, POSE_STYLE_OPTIONS, type PresetOptionPatch, STYLING_MOOD_OPTIONS,
  VOLUME_TIER_LABELS, ZIPPER_OPTIONS,
} from './FittingPresetGallery';
import { useToast } from './ToastContext';

interface AiFittingModalProps {
  product: ProductItem | null; onClose: () => void; onApplied: (updated: ProductItem) => void;
}
interface FittingTrackResult {
  imageUrl: string; track: FittingTrack; appliedFitSummary: string; appliedBgLabel: string;
  modelUsed: string; elapsedMs: number; creditCost: number;
  baseModelUsed?: { id: number; label: string; imageUrl: string; volumeTier?: GarmentVolumeTier };
  volumeTier?: GarmentVolumeTier;
  appliedOptions?: FittingPresetMetadata;
}

type GenerateFittingResponse = Partial<FittingTrackResult> & { imageUrl: string; fittingCredits?: number };
type BodyTypeKey = AiFittingOptions['bodyType'];

const VTON_RECIPE_OPTIONS: Array<{ value: VtonRecipeKey; label: string }> = [
  { value: 'balanced_flat', label: '기본 균형 (20스텝 · 고속 추천)' },
  { value: 'ultra_detail_50', label: '로고·원단 초정밀 (50스텝)' },
  { value: 'soft_natural_drape', label: '자연 주름·색감 동화 (36스텝)' },
  { value: 'slim_base_clean', label: '슬림 베이스 부피 차단 (40스텝)' },
  { value: 'structured_hanger', label: '옷걸이 촬영 최적화 (36스텝)' },
];

const BANK_BODY_FILTER_ORDER: BodyTypeKey[] = ['level_1', 'level_2', 'level_3', 'level_4', 'level_5'];
const BANK_BODY_FILTER_LABELS: Record<BodyTypeKey, string> = {
  level_1: 'Lv.1 (리니어 슬렌더)', level_2: 'Lv.2 (슬림/슬렌더)', level_3: 'Lv.3 (스탠다드)',
  level_4: 'Lv.4 (세미머슬/세미글래머)', level_5: 'Lv.5 (머슬/글래머)',
};
const LABEL_CLS = 'block text-xs font-bold text-slate-700 mb-1';
const FIELD_CLS =
  'w-full min-h-10 px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white text-slate-800 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed';

const formatElapsedSec = (elapsedMs: number) => `${(Math.max(0, elapsedMs) / 1000).toFixed(1)}초`;
const resolveEffectiveGender = (selected: AiFittingOptions['gender'], productGender?: string): '여성' | '남성' =>
  selected === '여성' || selected === '남성' ? selected : (productGender?.includes('여') ? '여성' : '남성');
const getDefaultHeightCm = (effectiveGender: '여성' | '남성') => (effectiveGender === '여성' ? 160 : 176);

/** 반복되는 드롭다운 옵션 필드를 Clean Studio 공통 스타일로 통일 */
function SelectField<T extends string>({
  label, value, options, onChange, disabled = false,
}: {
  label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (next: T) => void; disabled?: boolean;
}) {
  return (
    <div>
      <label className={LABEL_CLS}>{label}</label>
      <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)} className={FIELD_CLS}>
        {options.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
      </select>
    </div>
  );
}

/** A/B 나란히 비교 화면에서 스탠다드/프리미엄 결과 카드를 동일한 규격으로 렌더링 */
function ComparisonTrackCard({
  title, result, isSelected, onSelect,
}: {
  title: string; result: FittingTrackResult; isSelected: boolean; onSelect: () => void;
}) {
  return (
    <button
      type="button" onClick={onSelect}
      className={`rounded-xl bg-white p-2 text-left flex flex-col transition-colors cursor-pointer ${
        isSelected ? 'border-2 border-emerald-600' : 'border border-slate-200 hover:border-slate-300'
      }`}
    >
      <div className="flex items-center justify-between gap-1 mb-1.5 px-0.5 w-full">
        <span className="text-[11px] font-bold text-slate-800 truncate">{title}</span>
        {isSelected && (
          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-700 whitespace-nowrap shrink-0">
            <Check className="w-2.5 h-2.5 shrink-0" />선택됨
          </span>
        )}
      </div>
      <div className="aspect-[3/4] rounded-lg overflow-hidden bg-slate-100 w-full">
        <img src={result.imageUrl} alt={`${title} 착샷`} className="w-full h-full object-cover" />
      </div>
      <div className="mt-2 px-0.5 space-y-0.5 w-full">
        <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-700 tabular-nums">
          <Clock className="w-3 h-3 text-slate-400 shrink-0" />
          <span>{formatElapsedSec(result.elapsedMs)}</span><span className="text-slate-300">·</span><span>{result.creditCost}크레딧</span>
        </div>
        <div className="text-[10px] text-slate-500 truncate">{result.modelUsed}</div>
      </div>
    </button>
  );
}

export function AiFittingModal({ product, onClose, onApplied }: AiFittingModalProps) {
  const toast = useToast();

  // 트랙 선택 및 서버 가용성/모델 뱅크/승인 프리셋 상태
  const [activeTrack, setActiveTrack] = useState<FittingTrack>('premium_gemini');
  const [status, setStatus] = useState<FittingStatusResponse | null>(null);
  const [archives, setArchives] = useState<ArchivedFittingModel[]>([]);
  const [publicPresets, setPublicPresets] = useState<ArchivedFittingModel[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(false);

  // 공통 · 프리미엄 실사 풀옵션 (밴드어드민 100% 복원)
  const [gender, setGender] = useState<AiFittingOptions['gender']>('자동(상품성별)');
  const [heightCm, setHeightCm] = useState<number>(() =>
    getDefaultHeightCm(resolveEffectiveGender('자동(상품성별)', product?.gender))
  );
  const [bodyType, setBodyType] = useState<BodyTypeKey>('level_2');
  const [backgroundTheme, setBackgroundTheme] = useState<FittingBackgroundKey>('home_mirror');
  const [framing, setFraming] = useState<FittingFramingKey>('neck_down');
  const [stylingMood, setStylingMood] = useState<FittingStylingMoodKey>('auto');
  const [zipperState, setZipperState] = useState<AiFittingOptions['zipperState']>('auto');
  const [poseStyle, setPoseStyle] = useState<FittingPoseStyleKey>('auto');
  const [ethnicity, setEthnicity] = useState<FittingEthnicityKey>('korean');
  const [ageGroup, setAgeGroup] = useState<FittingAgeGroupKey>('20s30s');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // 스탠다드 VTON 전용 옵션 · 모델 뱅크 필터 & 독립 A/B 결과 슬롯
  const [vtonRecipe, setVtonRecipe] = useState<VtonRecipeKey>('balanced_flat');
  const [selectedBaseModelId, setSelectedBaseModelId] = useState<number | undefined>(undefined);
  const [bankBodyFilter, setBankBodyFilter] = useState<'all' | BodyTypeKey>('all');
  const [bankBgFilter, setBankBgFilter] = useState<'all' | string>('all');
  const [standardResult, setStandardResult] = useState<FittingTrackResult | null>(null);
  const [premiumResult, setPremiumResult] = useState<FittingTrackResult | null>(null);
  const [selectedTrack, setSelectedTrack] = useState<FittingTrack | null>(null);

  // 비동기 작업 진행 & 원클릭 베이스 모델 저장 상태
  const [generatingTrack, setGeneratingTrack] = useState<FittingTrack | null>(null);
  const [applying, setApplying] = useState(false);
  const [savingArchive, setSavingArchive] = useState(false);
  const [deletingArchiveId, setDeletingArchiveId] = useState<number | null>(null);
  const [archiveLabel, setArchiveLabel] = useState('');
  const [saveAsPublic, setSaveAsPublic] = useState(false);
  const [savedPremiumImageUrl, setSavedPremiumImageUrl] = useState('');

  // 초기 로딩 중 사용자가 수동 탭 전환한 경우 자동 기본 탭 결정이 덮어쓰지 않도록 보호
  const userTouchedTrackRef = useRef(false);

  const refreshStudioMeta = useCallback(async (allowAutoSelectTab: boolean) => {
    setLoadingMeta(true);
    try {
      const [statusRes, archivesRes, presetsRes] = await Promise.allSettled([
        apiFetch<FittingStatusResponse>('/api/fitting/status'),
        apiFetch<{ items: ArchivedFittingModel[] }>('/api/fitting/archives?includePublic=true'),
        apiFetch<{ items: ArchivedFittingModel[] }>('/api/fitting/presets'),
      ]);

      let nextVtonReady = false;
      let nextStandardVisible = false;
      let nextStandardPublicEnabled = false;
      let nextArchives: ArchivedFittingModel[] = [];
      if (statusRes.status === 'fulfilled' && statusRes.value) {
        setStatus(statusRes.value);
        nextVtonReady = Boolean(statusRes.value.vtonConfigured);
        nextStandardPublicEnabled = Boolean(statusRes.value.standardVtonPublicEnabled);
        nextStandardVisible = Boolean(
          statusRes.value.standardVtonVisible || statusRes.value.userRole === 'admin'
        );
      }
      if (archivesRes.status === 'fulfilled' && Array.isArray(archivesRes.value?.items)) {
        nextArchives = archivesRes.value.items;
        setArchives(nextArchives);
      }
      if (presetsRes.status === 'fulfilled' && Array.isArray(presetsRes.value?.items)) {
        setPublicPresets(presetsRes.value.items);
      }

      // 일반 고객에게 VTON 비공개 상태면 항상 나노바나나 단일 트랙으로 고정, 오픈 시에만 조건부 전환
      if (!nextStandardVisible) {
        setActiveTrack('premium_gemini');
      } else if (allowAutoSelectTab && !userTouchedTrackRef.current) {
        setActiveTrack(
          nextStandardPublicEnabled && nextVtonReady && nextArchives.length > 0
            ? 'standard_vton'
            : 'premium_gemini'
        );
      }
    } finally {
      setLoadingMeta(false);
    }
  }, []);

  // 모달이 상시 마운트 구조(App.tsx / MobileApp.tsx)이므로 대상 상품 변경 시 상태를 초기화
  useEffect(() => {
    if (!product) return;
    userTouchedTrackRef.current = false;
    setGender('자동(상품성별)');
    setHeightCm(getDefaultHeightCm(resolveEffectiveGender('자동(상품성별)', product.gender)));
    setSelectedPresetId(null);
    setSelectedBaseModelId(undefined); setBankBodyFilter('all'); setBankBgFilter('all');
    setStandardResult(null); setPremiumResult(null); setSelectedTrack(null);
    setArchiveLabel(''); setSaveAsPublic(false); setSavedPremiumImageUrl('');
    setActiveTrack('premium_gemini');
    void refreshStudioMeta(true);
  }, [product?.id, refreshStudioMeta]);

  const isAdmin = status?.userRole === 'admin';
  const showStandardVton = Boolean(status?.standardVtonVisible || isAdmin);
  const effectiveTrack: FittingTrack = showStandardVton ? activeTrack : 'premium_gemini';
  const standardCreditCost = status?.credits?.standard ?? 1;
  const premiumCreditCost = status?.credits?.premium ?? 2;
  const vtonConfigured = status?.vtonConfigured ?? false;
  // 스탠다드 VTON 워커 미연동 시 불필요한 API 호출과 에러 토스트를 방지하기 위한 가드 상태
  const isStandardUnavailable = effectiveTrack === 'standard_vton' && Boolean(status) && !vtonConfigured;

  // 공용/개인 모델 뱅크에 존재하는 체형(기본 Lv.2·Lv.4 상시 포함)과 배경 목록을 동적으로 구성
  const bankBodyOptions = useMemo(() => {
    const present = new Set(archives.map((item) => item.bodyType));
    return [
      { value: 'all' as const, label: '전체 체형' },
      ...BANK_BODY_FILTER_ORDER.filter((lv) => lv === 'level_2' || lv === 'level_4' || present.has(lv))
        .map((lv) => ({ value: lv, label: BANK_BODY_FILTER_LABELS[lv] })),
    ];
  }, [archives]);

  const bankBgOptions = useMemo(() => {
    const uniqueBgs = Array.from(new Set(archives.map((item) => (item.bgLabel || '').trim()).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b, 'ko'));
    return [{ value: 'all', label: '전체 배경/상황' }, ...uniqueBgs.map((bg) => ({ value: bg, label: bg }))];
  }, [archives]);

  const isBankFilterActive = bankBodyFilter !== 'all' || bankBgFilter !== 'all';

  // 자동(상품성별) 선택 시에도 타겟 성별 모델만 엄격 필터링하고, 해당 성별이 0건일 때만 전체 폴백
  const filteredArchives = useMemo(() => {
    const targetGender = resolveEffectiveGender(gender, product?.gender);
    const genderMatched = archives.filter((item) => item.gender === targetGender);
    let list =
      gender === '남성' || gender === '여성'
        ? genderMatched
        : genderMatched.length > 0
          ? genderMatched
          : [...archives];
    if (bankBodyFilter !== 'all') list = list.filter((item) => item.bodyType === bankBodyFilter);
    if (bankBgFilter !== 'all') list = list.filter((item) => (item.bgLabel || '').trim() === bankBgFilter);
    return list;
  }, [archives, gender, product?.gender, bankBodyFilter, bankBgFilter]);

  // 성별·체형·배경 필터가 좁혀져 선택된 베이스 모델이 목록에서 제외되면 자동 매칭으로 정리
  useEffect(() => {
    if (selectedBaseModelId !== undefined && !filteredArchives.some((m) => m.id === selectedBaseModelId)) {
      setSelectedBaseModelId(undefined);
    }
  }, [filteredArchives, selectedBaseModelId]);

  if (!product) return null;

  // 기존 AI 착샷이 이미 1번에 걸려 있더라도 비교 원본에는 실제 의류 정면 사진을 표시
  const originalGarmentUrl =
    product.images.find((im) => im.role === 'main_nukki')?.url ||
    product.images.find((im) => im.role === 'original')?.url ||
    product.images[0]?.url ||
    product.thumbnailUrl;

  const resolvedGender = resolveEffectiveGender(gender, product.gender);
  const bodyTypeOptions = resolvedGender === '여성' ? FEMALE_BODY_TYPE_OPTIONS : MALE_BODY_TYPE_OPTIONS;
  const isOutdoorBg = OUTDOOR_BG_KEYS.has(backgroundTheme);
  const effectiveFraming: FittingFramingKey = isOutdoorBg ? 'neck_down' : framing;
  const isPoseDisabled = !isOutdoorBg && effectiveFraming === 'mirror_selfie';
  const effectivePoseStyle: FittingPoseStyleKey = isPoseDisabled ? 'auto' : poseStyle;

  const hasBothResults = Boolean(standardResult && premiumResult);
  const singleResult = standardResult || premiumResult;
  const activeResult: FittingTrackResult | null =
    selectedTrack === 'standard_vton' ? standardResult
      : selectedTrack === 'premium_gemini' ? premiumResult
        : singleResult;

  const ethnicitySummary = ETHNICITY_OPTIONS.find((o) => o.value === ethnicity)?.label || '한국인';
  const ageSummary = AGE_GROUP_OPTIONS.find((o) => o.value === ageGroup)?.shortLabel || '20~30대';
  const poseSummary = POSE_STYLE_OPTIONS.find((o) => o.value === effectivePoseStyle)?.shortLabel || '자동 포즈';
  const advancedSummary = `${ethnicitySummary} · ${ageSummary} · ${poseSummary}`;

  const getSafeHeightCm = () =>
    Number.isFinite(heightCm) && heightCm >= 140 && heightCm <= 210
      ? Math.round(heightCm)
      : getDefaultHeightCm(resolvedGender);

  const handleSelectTrackTab = (nextTrack: FittingTrack) => {
    userTouchedTrackRef.current = true;
    setActiveTrack(nextTrack);
  };

  const handleApplyPreset = (presetId: string, _label: string, patch: PresetOptionPatch) => {
    setSelectedPresetId(presetId);
    setHeightCm(patch.heightCm);
    setBodyType(patch.bodyType);
    setBackgroundTheme(patch.backgroundTheme);
    const nextFraming: FittingFramingKey = OUTDOOR_BG_KEYS.has(patch.backgroundTheme) ? 'neck_down' : patch.framing;
    setFraming(nextFraming);
    setStylingMood(patch.stylingMood);
    setPoseStyle(nextFraming === 'mirror_selfie' ? 'auto' : patch.poseStyle);
    setZipperState(patch.zipperState);
    if (patch.ethnicity) setEthnicity(patch.ethnicity);
    if (patch.ageGroup) setAgeGroup(patch.ageGroup);
  };

  const handleGenderChange = (nextGender: AiFittingOptions['gender']) => {
    setSelectedPresetId(null);
    setGender(nextGender);
    setHeightCm(getDefaultHeightCm(resolveEffectiveGender(nextGender, product.gender)));
  };

  const handleBackgroundChange = (nextBg: FittingBackgroundKey) => {
    setSelectedPresetId(null);
    setBackgroundTheme(nextBg);
    if (OUTDOOR_BG_KEYS.has(nextBg)) setFraming('neck_down');
  };

  const handleFramingChange = (nextFraming: FittingFramingKey) => {
    setSelectedPresetId(null);
    setFraming(nextFraming);
    if (nextFraming === 'mirror_selfie') setPoseStyle('auto');
  };

  const handleGenerate = async () => {
    if (generatingTrack) return;
    const trackToRun = effectiveTrack;
    // 워커 미연동 상태에서 스탠다드 요청이 전송되어 에러 토스트가 노출되지 않도록 사전 차단
    if (trackToRun === 'standard_vton' && status && !vtonConfigured) return;
    const startedAt = Date.now();
    const safeHeight = getSafeHeightCm();
    setGeneratingTrack(trackToRun);

    try {
      const optionsPayload: AiFittingOptions = {
        track: trackToRun, gender, heightCm: safeHeight, bodyType, backgroundTheme, background: backgroundTheme,
        framing: effectiveFraming, poseStyle: effectivePoseStyle, ethnicity, ageGroup, zipperState, stylingMood,
        ...(trackToRun === 'standard_vton' ? { baseModelId: selectedBaseModelId, vtonRecipe } : {}),
      };

      const res = await apiFetch<GenerateFittingResponse>('/api/fitting/generate', {
        method: 'POST',
        body: JSON.stringify({
          productId: product.id, track: trackToRun, options: optionsPayload,
          ...(trackToRun === 'standard_vton' ? {
            preferredBodyType: bankBodyFilter !== 'all' ? bankBodyFilter : undefined,
            preferredBgLabel: bankBgFilter !== 'all' ? bankBgFilter : undefined,
          } : {}),
        }),
      });

      const resolvedTrack = res.track || trackToRun;
      const fallbackAppliedOptions: FittingPresetMetadata = {
        gender: resolvedGender, heightCm: safeHeight, bodyType, backgroundTheme,
        bgLabel: res.appliedBgLabel || BG_LABELS[backgroundTheme], framing: effectiveFraming,
        stylingMood, poseStyle: effectivePoseStyle, zipperState, ethnicity, ageGroup,
        volumeTier: res.volumeTier || 'inner_light', category: product.category,
        fitSummary: res.appliedFitSummary || '',
      };

      const resultItem: FittingTrackResult = {
        imageUrl: res.imageUrl, track: resolvedTrack,
        appliedFitSummary: res.appliedFitSummary || '', appliedBgLabel: res.appliedBgLabel || '',
        modelUsed: res.modelUsed || (resolvedTrack === 'standard_vton' ? 'FASHN VTON' : 'Gemini Vision'),
        elapsedMs: typeof res.elapsedMs === 'number' ? res.elapsedMs : Date.now() - startedAt,
        creditCost: typeof res.creditCost === 'number' ? res.creditCost
          : (resolvedTrack === 'standard_vton' ? standardCreditCost : premiumCreditCost),
        baseModelUsed: res.baseModelUsed, volumeTier: res.volumeTier,
        appliedOptions: resolvedTrack === 'premium_gemini' ? (res.appliedOptions || fallbackAppliedOptions) : undefined,
      };

      if (resolvedTrack === 'standard_vton') {
        setStandardResult(resultItem);
      } else {
        setPremiumResult(resultItem);
        setArchiveLabel(`${resolvedGender} ${safeHeight}cm · ${BG_LABELS[backgroundTheme]}`);
        setSavedPremiumImageUrl('');
      }

      setSelectedTrack(resolvedTrack);
      if (typeof res.fittingCredits === 'number') {
        setStatus((prev) => (prev ? { ...prev, fittingCredits: res.fittingCredits as number } : prev));
      }
      toast.success(
        !showStandardVton
          ? 'AI 모델 착샷 생성 완료'
          : resolvedTrack === 'standard_vton'
            ? '스탠다드 VTON 생성 완료'
            : '프리미엄 실사 생성 완료',
        '결과를 확인한 뒤 대표사진으로 적용하세요.'
      );
    } catch (err: unknown) {
      toast.error('착샷 생성 실패', err instanceof Error ? err.message : '오류가 발생했습니다.');
    } finally {
      setGeneratingTrack(null);
    }
  };

  const handleSavePremiumToBank = async () => {
    if (!premiumResult || savingArchive) return;
    setSavingArchive(true);
    try {
      const safeHeight = getSafeHeightCm();
      const defaultBgName = BG_LABELS[backgroundTheme];
      const finalLabel = archiveLabel.trim() || `${resolvedGender} ${safeHeight}cm · ${defaultBgName}`;

      await apiFetch<{ item: ArchivedFittingModel }>('/api/fitting/archives', {
        method: 'POST',
        body: JSON.stringify({
          label: finalLabel, gender: resolvedGender, heightCm: safeHeight, bodyType,
          volumeTier: premiumResult.volumeTier, bgLabel: premiumResult.appliedBgLabel || defaultBgName,
          zipperState: zipperState === 'open' ? 'open' : 'closed',
          isPublic: isAdmin ? saveAsPublic : false, imageUrl: premiumResult.imageUrl,
          category: product.category, productName: product.productName,
        }),
      });

      setSavedPremiumImageUrl(premiumResult.imageUrl);
      await refreshStudioMeta(false);
      toast.success('베이스 모델 저장 완료', '스탠다드 VTON 탭에서 방금 저장한 모델로 바로 비교할 수 있습니다.');
    } catch (err: unknown) {
      toast.error('모델 저장 실패', err instanceof Error ? err.message : '저장에 실패했습니다.');
    } finally {
      setSavingArchive(false);
    }
  };

  const handleDeleteArchive = async (model: ArchivedFittingModel) => {
    if (deletingArchiveId !== null) return;
    setDeletingArchiveId(model.id);
    try {
      await apiFetch(`/api/fitting/archives/${model.id}`, { method: 'DELETE' });
      setArchives((prev) => prev.filter((item) => item.id !== model.id));
      if (selectedBaseModelId === model.id) setSelectedBaseModelId(undefined);
      await refreshStudioMeta(false);
      toast.info('베이스 모델 삭제됨', `${model.label} 모델이 목록에서 제거되었습니다.`);
    } catch (err: unknown) {
      toast.error('삭제 실패', err instanceof Error ? err.message : '삭제에 실패했습니다.');
    } finally {
      setDeletingArchiveId(null);
    }
  };

  const handleApplyAsMain = async () => {
    if (!activeResult || applying) return;
    setApplying(true);
    try {
      const trackPrefix = activeResult.track === 'standard_vton' ? '스탠다드 VTON' : '프리미엄 실사';
      const res = await apiFetch<{ product: ProductItem }>('/api/fitting/apply', {
        method: 'POST',
        body: JSON.stringify({
          productId: product.id, imageUrl: activeResult.imageUrl,
          label: `AI 모델착샷 · ${trackPrefix} (${activeResult.appliedFitSummary || '피팅'})`,
          appliedOptions: activeResult.appliedOptions,
        }),
      });
      toast.success('1번 대표사진으로 반영되었습니다.', '원본 정면 사진은 2번에 보존됩니다.');
      onApplied(res.product);
      onClose();
    } catch (err: unknown) {
      toast.error('반영 실패', err instanceof Error ? err.message : '반영에 실패했습니다.');
    } finally {
      setApplying(false);
    }
  };

  const isSavedCurrentPremium = Boolean(premiumResult) && savedPremiumImageUrl === premiumResult?.imageUrl;
  const genderSelectOptions: Array<{ value: AiFittingOptions['gender']; label: string }> = [
    { value: '자동(상품성별)', label: `자동 (${product.gender || '남성'})` }, { value: '여성', label: '여성' }, { value: '남성', label: '남성' },
  ];

  const trackTabs = [
    {
      key: 'standard_vton' as const, title: '스탠다드 VTON', icon: Zap,
      sub: status && !vtonConfigured
        ? (isAdmin ? '미연동 · 워커 설정 필요' : '연결 준비 중')
        : `${standardCreditCost}크레딧 · 빠름/저원가`,
    },
    { key: 'premium_gemini' as const, title: '프리미엄 실사', icon: Sparkles, sub: `${premiumCreditCost}크레딧 · 실측/오픈 자유` },
  ];

  const generateButtonLabel = !showStandardVton
    ? generatingTrack === 'premium_gemini'
      ? 'AI 모델 착샷 생성 중 (약 10~20초)...'
      : `AI 모델 착샷 ${premiumResult ? '다시 ' : ''}생성하기 (${premiumCreditCost}크레딧)`
    : generatingTrack === 'standard_vton' ? '스탠다드 VTON 합성 중 (약 5~15초)...'
      : generatingTrack === 'premium_gemini' ? '프리미엄 실사 합성 중 (약 10~20초)...'
        : isStandardUnavailable ? (isAdmin ? 'GPU 워커 미연동 (연결 후 생성 가능)' : '스탠다드 VTON 연결 준비 중')
          : effectiveTrack === 'standard_vton'
            ? `스탠다드 VTON ${standardResult ? '다시 ' : ''}생성하기 (${standardCreditCost}크레딧)`
            : `프리미엄 실사 ${premiumResult ? '다시 ' : ''}생성하기 (${premiumCreditCost}크레딧)`;

  const displayCode = (product.productCode || '').trim() || `#${product.seqNum}`;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="bg-white rounded-2xl sm:rounded-3xl max-w-5xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 모달 헤더 */}
        <div className="flex items-start justify-between gap-3 pb-4 mb-5 border-b border-slate-100">
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-extrabold text-slate-900 flex items-center gap-2 flex-wrap">
              <UserCheck className="w-5 h-5 text-emerald-600 shrink-0" />
              <span>AI 모델 착샷 스튜디오</span>
              {!showStandardVton && (
                <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px] font-semibold whitespace-nowrap shrink-0">
                  나노바나나 2.1
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 truncate">[{displayCode}] {product.productName} · 실측({product.realSize || '자동추정'})</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {status && (
              <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-semibold whitespace-nowrap shrink-0 tabular-nums">
                잔여 {status.fittingCredits}크레딧
              </span>
            )}
            <button type="button" onClick={onClose} aria-label="닫기" className="min-h-10 min-w-10 flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition cursor-pointer">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 메인 2열 스튜디오 본문 (좁은 화면은 1열 반응형) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6">
          {/* 좌측: (선택적 투트랙 전환기) + 스타일 프리셋 + 옵션 + 생성 버튼 */}
          <div className="lg:col-span-5 flex flex-col justify-between gap-4">
            <div className="space-y-4">
              {/* 상단 투트랙 세그먼트 전환기 (관리자 또는 VTON 전체 오픈 시에만 노출) */}
              {showStandardVton && (
                <div className="bg-slate-100 p-1 rounded-xl grid grid-cols-2 gap-1">
                  {trackTabs.map((tab) => {
                    const Icon = tab.icon;
                    const active = effectiveTrack === tab.key;
                    const showAdminOnlyTag =
                      tab.key === 'standard_vton' && !status?.standardVtonPublicEnabled && isAdmin;
                    return (
                      <button
                        key={tab.key} type="button" onClick={() => handleSelectTrackTab(tab.key)}
                        className={`min-h-12 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                          active ? 'bg-white text-slate-900 shadow-2xs border border-slate-200' : 'text-slate-600 hover:text-slate-900 border border-transparent'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-bold">
                          <Icon className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span className="truncate">{tab.title}</span>
                          {showAdminOnlyTag && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[9px] font-bold whitespace-nowrap shrink-0">
                              관리자 전용
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 truncate">{tab.sub}</div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* 선택된 트랙별 옵션 컨트롤 */}
              {effectiveTrack === 'standard_vton' ? (
                <div className="space-y-4">
                  {/* 일반 셀러에게는 내부 환경변수·인프라 명칭을 노출하지 않고 역할별로 안내 분리 */}
                  {status && !vtonConfigured && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900 flex items-start gap-2 leading-relaxed">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        {isAdmin
                          ? '서버리스 GPU 워커(VTON_WORKER_URL) 연결 후 활성화됩니다. gpu-worker/cloudrun/README.md를 참고해 Google Cloud Run L4 GPU를 3분 만에 연결할 수 있습니다.'
                          : '스탠다드 VTON 엔진 연결 준비 중입니다. 현재는 [프리미엄 실사] 탭을 이용해 주세요.'}
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <SelectField label="모델 성별 필터" value={gender} options={genderSelectOptions} onChange={handleGenderChange} />
                    <SelectField label="합성 레시피" value={vtonRecipe} options={VTON_RECIPE_OPTIONS} onChange={setVtonRecipe} />
                  </div>

                  {/* 베이스 모델 뱅크 */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-bold text-slate-700 whitespace-nowrap shrink-0">베이스 모델 뱅크</label>
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[11px] text-slate-500 tabular-nums truncate">
                          {loadingMeta
                            ? '불러오는 중...'
                            : isBankFilterActive
                              ? `표시 ${filteredArchives.length} / 전체 ${archives.length}개`
                              : `보유 ${archives.length}개${status?.archiveCounts ? ` (내 모델 ${status.archiveCounts.mine} · 공용 ${status.archiveCounts.publicBank})` : ''}`}
                        </span>
                        {isBankFilterActive && (
                          <button
                            type="button"
                            onClick={() => { setBankBodyFilter('all'); setBankBgFilter('all'); }}
                            className="text-[11px] font-semibold text-emerald-700 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            초기화
                          </button>
                        )}
                      </div>
                    </div>

                    <button
                      type="button" onClick={() => setSelectedBaseModelId(undefined)}
                      className={`w-full min-h-11 px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        selectedBaseModelId === undefined
                          ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Layers className="w-4 h-4 text-emerald-600 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-bold">체급 맞춤 자동 매칭</div>
                          <div className="text-[11px] text-slate-500 truncate">상품 두께·성별{isBankFilterActive ? '·선택 필터' : ''} 기준 최적 모델 자동 선택</div>
                        </div>
                      </div>
                      {selectedBaseModelId === undefined && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
                    </button>

                    {/* 체형 · 배경/상황 2열 콤팩트 필터 */}
                    {archives.length > 0 && (
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          aria-label="모델 뱅크 체형 필터"
                          value={bankBodyFilter}
                          onChange={(e) => setBankBodyFilter(e.target.value as 'all' | BodyTypeKey)}
                          className="w-full min-h-10 px-2.5 py-1.5 rounded-xl border border-slate-300 text-xs bg-white text-slate-800 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                        >
                          {bankBodyOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                        </select>
                        <select
                          aria-label="모델 뱅크 배경/상황 필터"
                          value={bankBgFilter}
                          onChange={(e) => setBankBgFilter(e.target.value)}
                          className="w-full min-h-10 px-2.5 py-1.5 rounded-xl border border-slate-300 text-xs bg-white text-slate-800 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                        >
                          {bankBgOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                        </select>
                      </div>
                    )}

                    {archives.length === 0 && !loadingMeta ? (
                      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3.5 py-4 text-xs text-slate-600 leading-relaxed space-y-2">
                        <p>등록된 베이스 모델이 없습니다. [프리미엄 실사]로 착샷을 1장 생성한 뒤 [베이스 모델 저장]을 누르면 즉시 사용할 수 있습니다.</p>
                        <button type="button" onClick={() => handleSelectTrackTab('premium_gemini')} className="min-h-10 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer">
                          프리미엄 실사 탭으로 이동
                        </button>
                      </div>
                    ) : filteredArchives.length === 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs text-slate-600 flex items-center justify-between gap-2">
                        <span>선택한 조건에 맞는 베이스 모델이 없습니다. (전체 {archives.length}개)</span>
                        {isBankFilterActive && (
                          <button
                            type="button"
                            onClick={() => { setBankBodyFilter('all'); setBankBgFilter('all'); }}
                            className="min-h-9 px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            필터 초기화
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="flex gap-2.5 overflow-x-auto pb-1.5 pt-0.5">
                        {filteredArchives.map((model) => {
                          const isSelected = selectedBaseModelId === model.id;
                          const tierText = (model.volumeTier && VOLUME_TIER_LABELS[model.volumeTier]) || '표준';
                          const bodyShort = BODY_LEVEL_SHORT[model.bodyType] || '';
                          const cardTitle = (model.bgLabel || '').trim() || model.label;
                          const allowDelete = isAdmin || model.userId === product.userId;

                          return (
                            <div
                              key={model.id}
                              className={`relative shrink-0 w-[118px] rounded-xl bg-white overflow-hidden transition-colors ${
                                isSelected ? 'border-2 border-emerald-600' : 'border border-slate-200 hover:border-slate-300'
                              }`}
                            >
                              <button type="button" onClick={() => setSelectedBaseModelId(model.id)} className="w-full text-left cursor-pointer block">
                                <div className="relative h-[124px] w-full bg-slate-100 overflow-hidden">
                                  <img src={model.imageUrl} alt={model.label} className="w-full h-full object-cover" />
                                  {model.isPublic && (
                                    <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-slate-900/80 text-white text-[10px] font-semibold whitespace-nowrap">공용</span>
                                  )}
                                  {isSelected && (
                                    <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold whitespace-nowrap">
                                      <Check className="w-2.5 h-2.5 shrink-0" />선택
                                    </span>
                                  )}
                                </div>
                                <div className="p-2 space-y-1">
                                  <div className="text-[11px] font-bold text-slate-900 truncate" title={model.label}>{cardTitle}</div>
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 whitespace-nowrap shrink-0">{tierText}</span>
                                    <span className="text-[10px] text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                                      {bodyShort ? `${bodyShort} · ` : ''}{model.heightCm}cm
                                    </span>
                                  </div>
                                </div>
                              </button>
                              {allowDelete && (
                                <button
                                  type="button" disabled={deletingArchiveId === model.id}
                                  onClick={(e) => { e.stopPropagation(); void handleDeleteArchive(model); }}
                                  aria-label={`${model.label} 삭제`} title="베이스 모델 삭제"
                                  className="absolute top-1.5 right-1.5 w-7 h-7 rounded-lg bg-white/95 border border-slate-200 text-slate-500 hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 disabled:opacity-50 flex items-center justify-center cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                /* 프리미엄 실사 (나노바나나 2.1) — 원클릭 스타일 프리셋 갤러리 + 풀옵션 */
                <div className="space-y-3.5">
                  <FittingPresetGallery
                    resolvedGender={resolvedGender}
                    presets={publicPresets}
                    selectedPresetId={selectedPresetId}
                    onApplyPreset={handleApplyPreset}
                  />

                  <div className="grid grid-cols-2 gap-3">
                    <SelectField label="모델 성별" value={gender} options={genderSelectOptions} onChange={handleGenderChange} />
                    <div>
                      <label className={LABEL_CLS}>모델 신장 (cm)</label>
                      <input type="number" min={148} max={195} value={heightCm} onChange={(e) => { setSelectedPresetId(null); setHeightCm(Number(e.target.value)); }} className={`${FIELD_CLS} tabular-nums`} />
                    </div>
                  </div>

                  <SelectField label={`모델 체형 5단계 (${resolvedGender})`} value={bodyType} options={bodyTypeOptions} onChange={(v) => { setSelectedPresetId(null); setBodyType(v); }} />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className={LABEL_CLS}>배경 스타일 (13종)</label>
                      <select value={backgroundTheme} onChange={(e) => handleBackgroundChange(e.target.value as FittingBackgroundKey)} className={FIELD_CLS}>
                        {BG_OPTION_GROUPS.map((group) => (
                          <optgroup key={group.groupLabel} label={group.groupLabel}>
                            {group.options.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                          </optgroup>
                        ))}
                      </select>
                    </div>
                    <SelectField label="촬영 구도" value={effectiveFraming} options={FRAMING_OPTIONS} onChange={handleFramingChange} disabled={isOutdoorBg} />
                  </div>

                  <SelectField label="코디 스타일 무드" value={stylingMood} options={STYLING_MOOD_OPTIONS} onChange={(v) => { setSelectedPresetId(null); setStylingMood(v); }} />

                  <div>
                    <label className={LABEL_CLS}>아우터 지퍼/단추 연출</label>
                    <div className="grid grid-cols-3 gap-2">
                      {ZIPPER_OPTIONS.map((opt) => (
                        <button
                          key={opt.value} type="button" onClick={() => { setSelectedPresetId(null); setZipperState(opt.value); }}
                          className={`min-h-10 py-2 px-2 rounded-xl text-xs font-bold border whitespace-nowrap cursor-pointer transition-colors ${
                            zipperState === opt.value ? 'border-emerald-600 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                          }`}
                        >{opt.label}</button>
                      ))}
                    </div>
                  </div>

                  {/* 세부 모델·포즈 설정 (기본 접힘 Disclosure 패널) */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50 overflow-hidden">
                    <button
                      type="button" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((prev) => !prev)}
                      className="w-full min-h-10 px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-slate-100/70 transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 shrink-0">
                        <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" /><span>세부 모델·포즈 설정</span>
                      </span>
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[11px] font-medium text-slate-500 truncate">{advancedSummary}</span>
                        {advancedOpen ? <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />}
                      </span>
                    </button>

                    {advancedOpen && (
                      <div className="px-3 pb-3 pt-2.5 border-t border-slate-200 space-y-3">
                        <div>
                          <SelectField label="포즈 무드" value={effectivePoseStyle} options={POSE_STYLE_OPTIONS} onChange={(v) => { setSelectedPresetId(null); setPoseStyle(v); }} disabled={isPoseDisabled} />
                          {isPoseDisabled && <p className="text-[11px] text-slate-500 mt-1">거울 셀카 구도에서는 포즈가 자동으로 고정됩니다.</p>}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <SelectField label="모델 인종" value={ethnicity} options={ETHNICITY_OPTIONS} onChange={(v) => { setSelectedPresetId(null); setEthnicity(v); }} />
                          <SelectField label="모델 연령대" value={ageGroup} options={AGE_GROUP_OPTIONS} onChange={(v) => { setSelectedPresetId(null); setAgeGroup(v); }} />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 좌측 하단 생성 버튼 (다크 슬레이트 / 워커 미연동 시 안전 비활성화) */}
            <button
              type="button" disabled={generatingTrack !== null || isStandardUnavailable} onClick={() => void handleGenerate()}
              className={`w-full min-h-12 py-3 px-4 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition-colors ${
                isStandardUnavailable ? 'bg-slate-100 border border-slate-200 text-slate-400 cursor-not-allowed' : 'bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white cursor-pointer'
              }`}
            >
              {generatingTrack !== null ? <RefreshCw className="w-4 h-4 animate-spin text-emerald-400 shrink-0" />
                : isStandardUnavailable ? <Clock className="w-4 h-4 text-slate-400 shrink-0" />
                  : effectiveTrack === 'standard_vton' ? <Zap className="w-4 h-4 text-emerald-400 shrink-0" />
                    : <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />}
              <span>{generateButtonLabel}</span>
            </button>
          </div>

          {/* 우측: 결과 & A/B 나란히 비교 패널 */}
          <div className="lg:col-span-7 flex flex-col justify-between bg-slate-50 rounded-2xl border border-slate-200 p-4 gap-4">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-slate-700">{hasBothResults ? 'A/B 트랙 결과 비교 (적용할 컷 선택)' : '원본 의류 및 생성 결과'}</div>
                {activeResult && showStandardVton && (
                  <span className="text-[11px] font-semibold text-emerald-700">
                    선택됨: {activeResult.track === 'standard_vton' ? '스탠다드 VTON' : '프리미엄 실사'}
                  </span>
                )}
              </div>

              {/* 3열 A/B 나란히 비교 vs 2열 기본 뷰 */}
              {hasBothResults && standardResult && premiumResult ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-xl bg-white border border-slate-200 p-2 flex flex-col">
                    <div className="text-[11px] font-bold text-slate-500 mb-1.5 px-0.5">원본 의류</div>
                    <div className="aspect-[3/4] rounded-lg overflow-hidden bg-slate-100">
                      <img src={originalGarmentUrl} alt="원본 의류" className="w-full h-full object-cover" />
                    </div>
                    <div className="mt-2 px-0.5 text-[11px] text-slate-500 truncate">{product.size || '실측 기준'} · 정면 원본</div>
                  </div>
                  <ComparisonTrackCard title="스탠다드 VTON" result={standardResult} isSelected={selectedTrack === 'standard_vton'} onSelect={() => setSelectedTrack('standard_vton')} />
                  <ComparisonTrackCard title="프리미엄 실사" result={premiumResult} isSelected={selectedTrack === 'premium_gemini'} onSelect={() => setSelectedTrack('premium_gemini')} />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="text-[11px] font-bold text-slate-500 mb-1.5">원본 의류</div>
                    <div className="aspect-[3/4] rounded-xl overflow-hidden bg-white border border-slate-200">
                      <img src={originalGarmentUrl} alt="원본 의류" className="w-full h-full object-cover" />
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1.5">
                      <span className="text-[11px] font-bold text-slate-700 truncate">
                        {singleResult && showStandardVton
                          ? (singleResult.track === 'standard_vton' ? '스탠다드 VTON 결과' : '프리미엄 실사 결과')
                          : 'AI 모델 착샷 결과'}
                      </span>
                      {singleResult && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-700 shrink-0">
                          <Check className="w-2.5 h-2.5" />선택됨
                        </span>
                      )}
                    </div>
                    <div className={`aspect-[3/4] rounded-xl overflow-hidden bg-white flex items-center justify-center ${singleResult ? 'border-2 border-emerald-600' : 'border border-dashed border-slate-300'}`}>
                      {singleResult
                        ? <img src={singleResult.imageUrl} alt="AI 모델 착샷" className="w-full h-full object-cover" />
                        : <div className="text-center p-4 text-xs text-slate-400 leading-relaxed">{showStandardVton ? '좌측 트랙과 옵션을 선택하고' : '스타일 프리셋 또는 옵션을 선택하고'}<br />생성 버튼을 눌러주세요.</div>}
                    </div>
                    {singleResult && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-700 tabular-nums shrink-0">
                          <Clock className="w-3 h-3 text-slate-400 shrink-0" />{formatElapsedSec(singleResult.elapsedMs)}
                        </span>
                        <span className="truncate">{singleResult.modelUsed}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activeResult && (activeResult.appliedFitSummary || activeResult.baseModelUsed) && (
                <div className="text-xs text-slate-700 bg-white border border-slate-200 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">적용 정보: {activeResult.appliedFitSummary || activeResult.appliedBgLabel}</span>
                  {activeResult.baseModelUsed && <span className="text-[11px] text-slate-500">베이스 모델: {activeResult.baseModelUsed.label}</span>}
                </div>
              )}

              {showStandardVton && singleResult && !hasBothResults && (vtonConfigured || singleResult.track === 'standard_vton') && (
                <p className="text-[11px] text-slate-500">
                  {singleResult.track === 'premium_gemini'
                    ? '스탠다드 VTON 탭에서도 생성하면 원본과 함께 3열로 나란히 비교할 수 있습니다.'
                    : '프리미엄 실사 탭에서도 생성하면 원본과 함께 3열로 나란히 비교할 수 있습니다.'}
                </p>
              )}
            </div>

            {/* 우측 하단 액션 푸터 */}
            <div className="space-y-3 pt-3 border-t border-slate-200">
              {showStandardVton && premiumResult && (
                <div className="space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <input
                      type="text" value={archiveLabel} onChange={(e) => setArchiveLabel(e.target.value)}
                      placeholder="베이스 모델 이름 (예: 남성 176cm · 성수동 시멘트)"
                      className="flex-1 min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition"
                    />
                    <button
                      type="button" disabled={savingArchive} onClick={() => void handleSavePremiumToBank()}
                      className="min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                    >
                      {savingArchive ? <RefreshCw className="w-3.5 h-3.5 animate-spin text-slate-500" />
                        : isSavedCurrentPremium ? <Check className="w-3.5 h-3.5 text-emerald-600" />
                          : <BookmarkPlus className="w-3.5 h-3.5 text-slate-600" />}
                      <span>{isSavedCurrentPremium ? '베이스 모델 저장됨' : '이 모델을 VTON 베이스로 저장'}</span>
                    </button>
                  </div>
                  {isAdmin && (
                    <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                      <input type="checkbox" checked={saveAsPublic} onChange={(e) => setSaveAsPublic(e.target.checked)} className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-600" />
                      <span>공용 모델 뱅크로 공유 (전체 셀러 VTON에서 사용 가능)</span>
                    </label>
                  )}
                </div>
              )}

              {/* 모달 전체에서 유일한 Primary CTA (bg-emerald-600) */}
              {activeResult && (
                <button
                  type="button" disabled={applying} onClick={() => void handleApplyAsMain()}
                  className="w-full min-h-12 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-xs cursor-pointer transition-colors"
                >
                  <Check className="w-4 h-4 shrink-0" />
                  <span>{applying ? '대표사진 반영 중...' : '선택한 컷을 1번 대표사진으로 적용 (원본 정면 보존)'}</span>
                </button>
              )}

              <p className="text-[11px] text-slate-400">
                얼굴 미노출 착샷의 포즈·배경은 관리자 검수 후 스타일 프리셋으로 활용될 수 있습니다.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
