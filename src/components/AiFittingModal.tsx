import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, BookmarkPlus, Check, Clock, Layers,
  RefreshCw, Sparkles, Trash2, UserCheck, X, Zap,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  AiFittingOptions, ArchivedFittingModel, FittingStatusResponse,
  FittingTrack, GarmentVolumeTier, ProductItem, VtonRecipeKey,
} from '../../shared/types';
import { useToast } from './ToastContext';

interface AiFittingModalProps {
  product: ProductItem | null;
  onClose: () => void;
  onApplied: (updated: ProductItem) => void;
}

interface FittingTrackResult {
  imageUrl: string;
  track: FittingTrack;
  appliedFitSummary: string;
  appliedBgLabel: string;
  modelUsed: string;
  elapsedMs: number;
  creditCost: number;
  baseModelUsed?: { id: number; label: string; imageUrl: string; volumeTier?: GarmentVolumeTier };
  volumeTier?: GarmentVolumeTier;
}

type GenerateFittingResponse = Partial<FittingTrackResult> & {
  imageUrl: string;
  fittingCredits?: number;
};

const VTON_RECIPE_OPTIONS: Array<{ value: VtonRecipeKey; label: string }> = [
  { value: 'balanced_flat', label: '기본 균형 (30스텝 · 추천)' },
  { value: 'ultra_detail_50', label: '로고·원단 초정밀 (50스텝)' },
  { value: 'soft_natural_drape', label: '자연 주름·색감 동화 (36스텝)' },
  { value: 'slim_base_clean', label: '슬림 베이스 부피 차단 (40스텝)' },
  { value: 'structured_hanger', label: '옷걸이 촬영 최적화 (36스텝)' },
];

const BODY_TYPE_OPTIONS: Array<{ value: AiFittingOptions['bodyType']; label: string }> = [
  { value: 'level_1', label: '1단계 · 슬렌더 마른 체형' },
  { value: 'level_2', label: '2단계 · 슬림 스탠다드 (추천)' },
  { value: 'level_3', label: '3단계 · 내추럴 표준 체형' },
  { value: 'level_4', label: '4단계 · 탄탄한 세미 애슬레틱' },
  { value: 'level_5', label: '5단계 · 볼륨 / 머슬 체형' },
];

const BG_THEME_OPTIONS: Array<{
  value: AiFittingOptions['backgroundTheme'];
  label: string;
  shortLabel: string;
}> = [
  { value: 'minimal_studio', label: '화이트 미니멀 호리존', shortLabel: '화이트 호리존' },
  { value: 'warm_wood', label: '우드·아이보리 편집샵', shortLabel: '우드 편집샵' },
  { value: 'street_daylight', label: '성수·한남 데이라이트 거리', shortLabel: '데이라이트 거리' },
  { value: 'concrete_loft', label: '모던 콘크리트 로프트', shortLabel: '콘크리트 로프트' },
  { value: 'mirror_room', label: '감성 드레스룸', shortLabel: '드레스룸' },
];

const STYLING_MOOD_OPTIONS: Array<{ value: AiFittingOptions['stylingMood']; label: string }> = [
  { value: 'auto', label: '상의 컬러 맞춤 자동 코디' },
  { value: 'clean_minimal', label: '클린 미니멀 슬랙스' },
  { value: 'street_casual', label: '스트릿 와이드 데님' },
  { value: 'amekaji_vintage', label: '아메카지 치노/생지' },
  { value: 'preppy_classic', label: '프레피 클래식' },
];

const VOLUME_TIER_LABELS: Record<GarmentVolumeTier, string> = {
  inner_light: '이너',
  slim_outer: '슬림아우터',
  mid_outer: '미드아우터',
  heavy_outer: '헤비아우터',
};

const LABEL_CLS = 'block text-xs font-bold text-slate-700 mb-1';
const FIELD_CLS =
  'w-full min-h-10 px-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm bg-white text-slate-800';

function formatElapsedSec(elapsedMs: number): string {
  return `${(Math.max(0, elapsedMs) / 1000).toFixed(1)}초`;
}

function getBgShortLabel(theme: AiFittingOptions['backgroundTheme']): string {
  return BG_THEME_OPTIONS.find((item) => item.value === theme)?.shortLabel || '스튜디오';
}

/** 반복되는 드롭다운 옵션 필드를 Clean Studio 공통 스타일로 통일 */
function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
}) {
  return (
    <div>
      <label className={LABEL_CLS}>{label}</label>
      <select value={value} onChange={(e) => onChange(e.target.value as T)} className={FIELD_CLS}>
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>{opt.label}</option>
        ))}
      </select>
    </div>
  );
}

/** A/B 나란히 비교 화면에서 스탠다드/프리미엄 결과 카드를 동일한 규격으로 렌더링 */
function ComparisonTrackCard({
  title,
  result,
  isSelected,
  onSelect,
}: {
  title: string;
  result: FittingTrackResult;
  isSelected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`rounded-xl bg-white p-2 text-left flex flex-col transition-colors cursor-pointer ${
        isSelected ? 'border-2 border-emerald-600' : 'border border-slate-200 hover:border-slate-300'
      }`}
    >
      <div className="flex items-center justify-between gap-1 mb-1.5 px-0.5 w-full">
        <span className="text-[11px] font-bold text-slate-800 truncate">{title}</span>
        {isSelected && (
          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-700 shrink-0">
            <Check className="w-2.5 h-2.5" />선택됨
          </span>
        )}
      </div>
      <div className="aspect-[3/4] rounded-lg overflow-hidden bg-slate-100 w-full">
        <img src={result.imageUrl} alt={`${title} 착샷`} className="w-full h-full object-cover" />
      </div>
      <div className="mt-2 px-0.5 space-y-0.5 w-full">
        <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-700">
          <Clock className="w-3 h-3 text-slate-400 shrink-0" />
          <span>{formatElapsedSec(result.elapsedMs)}</span>
          <span className="text-slate-300">·</span>
          <span>{result.creditCost}크레딧</span>
        </div>
        <div className="text-[10px] text-slate-500 truncate">{result.modelUsed}</div>
      </div>
    </button>
  );
}

export function AiFittingModal({ product, onClose, onApplied }: AiFittingModalProps) {
  const toast = useToast();

  // 트랙 선택 및 서버 가용성/모델 뱅크 상태
  const [activeTrack, setActiveTrack] = useState<FittingTrack>('premium_gemini');
  const [status, setStatus] = useState<FittingStatusResponse | null>(null);
  const [archives, setArchives] = useState<ArchivedFittingModel[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(false);

  // 공통 · 프리미엄 실사 옵션
  const [gender, setGender] = useState<AiFittingOptions['gender']>('자동(상품성별)');
  const [heightCm, setHeightCm] = useState<number>(product?.gender === '여성' ? 163 : 177);
  const [bodyType, setBodyType] = useState<AiFittingOptions['bodyType']>('level_2');
  const [backgroundTheme, setBackgroundTheme] =
    useState<AiFittingOptions['backgroundTheme']>('minimal_studio');
  const [zipperState, setZipperState] = useState<AiFittingOptions['zipperState']>('closed');
  const [stylingMood, setStylingMood] = useState<AiFittingOptions['stylingMood']>('auto');

  // 스탠다드 VTON 전용 옵션
  const [vtonRecipe, setVtonRecipe] = useState<VtonRecipeKey>('balanced_flat');
  const [selectedBaseModelId, setSelectedBaseModelId] = useState<number | undefined>(undefined);

  // 트랙별 독립 결과 슬롯 (스탠다드/프리미엄이 서로 덮어쓰지 않고 한 화면 A/B 비교)
  const [standardResult, setStandardResult] = useState<FittingTrackResult | null>(null);
  const [premiumResult, setPremiumResult] = useState<FittingTrackResult | null>(null);
  const [selectedTrack, setSelectedTrack] = useState<FittingTrack | null>(null);

  // 비동기 작업 진행 상태
  const [generatingTrack, setGeneratingTrack] = useState<FittingTrack | null>(null);
  const [applying, setApplying] = useState(false);
  const [savingArchive, setSavingArchive] = useState(false);
  const [deletingArchiveId, setDeletingArchiveId] = useState<number | null>(null);

  // 프리미엄 결과 → 베이스 모델 뱅크 원클릭 저장 상태
  const [archiveLabel, setArchiveLabel] = useState('');
  const [saveAsPublic, setSaveAsPublic] = useState(false);
  const [savedPremiumImageUrl, setSavedPremiumImageUrl] = useState('');

  // 초기 로딩 중 사용자가 수동 탭 전환한 경우 자동 기본 탭 결정이 덮어쓰지 않도록 보호
  const userTouchedTrackRef = useRef(false);

  const refreshStudioMeta = useCallback(async (allowAutoSelectTab: boolean) => {
    setLoadingMeta(true);
    try {
      const [statusRes, archivesRes] = await Promise.allSettled([
        apiFetch<FittingStatusResponse>('/api/fitting/status'),
        apiFetch<{ items: ArchivedFittingModel[] }>('/api/fitting/archives?includePublic=true'),
      ]);

      let nextVtonReady = false;
      let nextArchives: ArchivedFittingModel[] = [];

      if (statusRes.status === 'fulfilled' && statusRes.value) {
        setStatus(statusRes.value);
        nextVtonReady = Boolean(statusRes.value.vtonConfigured);
      }
      if (archivesRes.status === 'fulfilled' && Array.isArray(archivesRes.value?.items)) {
        nextArchives = archivesRes.value.items;
        setArchives(nextArchives);
      }

      // VTON 워커 연결 + 보유 베이스 모델 1개 이상일 때만 스탠다드를 기본 진입 탭으로 설정
      if (allowAutoSelectTab && !userTouchedTrackRef.current) {
        setActiveTrack(nextVtonReady && nextArchives.length > 0 ? 'standard_vton' : 'premium_gemini');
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
    setHeightCm(product.gender === '여성' ? 163 : 177);
    setSelectedBaseModelId(undefined);
    setStandardResult(null);
    setPremiumResult(null);
    setSelectedTrack(null);
    setArchiveLabel('');
    setSaveAsPublic(false);
    setSavedPremiumImageUrl('');
    setActiveTrack('premium_gemini');

    void refreshStudioMeta(true);
  }, [product?.id, refreshStudioMeta]);

  const isAdmin = status?.userRole === 'admin';
  const standardCreditCost = status?.credits?.standard ?? 1;
  const premiumCreditCost = status?.credits?.premium ?? 2;
  const vtonConfigured = status?.vtonConfigured ?? false;
  // 스탠다드 VTON 워커 미연동 시 불필요한 API 호출과 에러 토스트를 방지하기 위한 가드 상태
  const isStandardUnavailable =
    activeTrack === 'standard_vton' && Boolean(status) && !vtonConfigured;

  const filteredArchives = useMemo(() => {
    if (gender === '남성' || gender === '여성') {
      return archives.filter((item) => item.gender === gender);
    }
    const targetGender = product?.gender === '여성' ? '여성' : '남성';
    return [...archives].sort(
      (a, b) => (a.gender === targetGender ? 0 : 1) - (b.gender === targetGender ? 0 : 1)
    );
  }, [archives, gender, product?.gender]);

  if (!product) return null;

  // 기존 AI 착샷이 이미 1번에 걸려 있더라도 비교 원본에는 실제 의류 정면 사진을 표시
  const originalGarmentUrl =
    product.images.find((im) => im.role === 'main_nukki')?.url ||
    product.images.find((im) => im.role === 'original')?.url ||
    product.images[0]?.url ||
    product.thumbnailUrl;

  const hasBothResults = Boolean(standardResult && premiumResult);
  const singleResult = standardResult || premiumResult;
  const activeResult: FittingTrackResult | null =
    selectedTrack === 'standard_vton'
      ? standardResult
      : selectedTrack === 'premium_gemini'
        ? premiumResult
        : singleResult;

  const resolveEffectiveGender = () =>
    gender === '자동(상품성별)' ? (product.gender === '여성' ? '여성' : '남성') : gender;

  const handleSelectTrackTab = (nextTrack: FittingTrack) => {
    userTouchedTrackRef.current = true;
    setActiveTrack(nextTrack);
  };

  const handleGenderChange = (nextGender: AiFittingOptions['gender']) => {
    setGender(nextGender);
    if (nextGender === '여성') setHeightCm(163);
    else if (nextGender === '남성') setHeightCm(177);

    // 성별 필터 변경 시 호환되지 않는 베이스 모델 선택을 자동 매칭으로 정리
    if (selectedBaseModelId && (nextGender === '남성' || nextGender === '여성')) {
      const current = archives.find((m) => m.id === selectedBaseModelId);
      if (current && current.gender !== nextGender) setSelectedBaseModelId(undefined);
    }
  };

  const handleGenerate = async () => {
    if (generatingTrack) return;
    const trackToRun = activeTrack;
    // 워커 미연동 상태에서 스탠다드 요청이 전송되어 에러 토스트가 노출되지 않도록 사전 차단
    if (trackToRun === 'standard_vton' && status && !vtonConfigured) return;
    const startedAt = Date.now();
    setGeneratingTrack(trackToRun);

    try {
      const optionsPayload: AiFittingOptions = {
        track: trackToRun,
        gender,
        heightCm,
        bodyType,
        backgroundTheme,
        zipperState,
        stylingMood,
        ...(trackToRun === 'standard_vton' ? { baseModelId: selectedBaseModelId, vtonRecipe } : {}),
      };

      const res = await apiFetch<GenerateFittingResponse>('/api/fitting/generate', {
        method: 'POST',
        body: JSON.stringify({ productId: product.id, track: trackToRun, options: optionsPayload }),
      });

      const resolvedTrack = res.track || trackToRun;
      const resultItem: FittingTrackResult = {
        imageUrl: res.imageUrl,
        track: resolvedTrack,
        appliedFitSummary: res.appliedFitSummary || '',
        appliedBgLabel: res.appliedBgLabel || '',
        modelUsed:
          res.modelUsed || (resolvedTrack === 'standard_vton' ? 'FASHN VTON' : 'Gemini Vision'),
        elapsedMs: typeof res.elapsedMs === 'number' ? res.elapsedMs : Date.now() - startedAt,
        creditCost:
          typeof res.creditCost === 'number'
            ? res.creditCost
            : resolvedTrack === 'standard_vton'
              ? standardCreditCost
              : premiumCreditCost,
        baseModelUsed: res.baseModelUsed,
        volumeTier: res.volumeTier,
      };

      if (resolvedTrack === 'standard_vton') {
        setStandardResult(resultItem);
      } else {
        setPremiumResult(resultItem);
        setArchiveLabel(`${resolveEffectiveGender()} ${heightCm}cm · ${getBgShortLabel(backgroundTheme)}`);
        setSavedPremiumImageUrl('');
      }

      setSelectedTrack(resolvedTrack);
      if (typeof res.fittingCredits === 'number') {
        setStatus((prev) => (prev ? { ...prev, fittingCredits: res.fittingCredits as number } : prev));
      }

      toast.success(
        resolvedTrack === 'standard_vton' ? '스탠다드 VTON 생성 완료' : '프리미엄 실사 생성 완료',
        '결과를 비교한 뒤 대표사진으로 적용하세요.'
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
      const resolvedGender = resolveEffectiveGender();
      const finalLabel =
        archiveLabel.trim() || `${resolvedGender} ${heightCm}cm · ${getBgShortLabel(backgroundTheme)}`;

      await apiFetch<{ item: ArchivedFittingModel }>('/api/fitting/archives', {
        method: 'POST',
        body: JSON.stringify({
          label: finalLabel,
          gender: resolvedGender,
          heightCm,
          bodyType,
          volumeTier: premiumResult.volumeTier,
          bgLabel: premiumResult.appliedBgLabel || getBgShortLabel(backgroundTheme),
          zipperState: zipperState === 'open' ? 'open' : 'closed',
          isPublic: isAdmin ? saveAsPublic : false,
          imageUrl: premiumResult.imageUrl,
          category: product.category,
          productName: product.productName,
        }),
      });

      setSavedPremiumImageUrl(premiumResult.imageUrl);
      await refreshStudioMeta(false);
      toast.success(
        '베이스 모델 저장 완료',
        '스탠다드 VTON 탭에서 방금 저장한 모델로 바로 비교할 수 있습니다.'
      );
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
      const trackPrefix =
        activeResult.track === 'standard_vton' ? '스탠다드 VTON' : '프리미엄 실사';
      const res = await apiFetch<{ product: ProductItem }>('/api/fitting/apply', {
        method: 'POST',
        body: JSON.stringify({
          productId: product.id,
          imageUrl: activeResult.imageUrl,
          label: `AI 모델착샷 · ${trackPrefix} (${activeResult.appliedFitSummary || '피팅'})`,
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

  const isSavedCurrentPremium =
    Boolean(premiumResult) && savedPremiumImageUrl === premiumResult?.imageUrl;

  const genderSelectOptions: Array<{ value: AiFittingOptions['gender']; label: string }> = [
    { value: '자동(상품성별)', label: `자동 (${product.gender || '남성'})` },
    { value: '남성', label: activeTrack === 'standard_vton' ? '남성' : '남성 모델' },
    { value: '여성', label: activeTrack === 'standard_vton' ? '여성' : '여성 모델 (오버핏 지원)' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4"
      onClick={function (e) {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-white rounded-2xl sm:rounded-3xl max-w-5xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 모달 헤더 */}
        <div className="flex items-start justify-between gap-3 pb-4 mb-5 border-b border-slate-100">
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-extrabold text-slate-900 flex items-center gap-2">
              <UserCheck className="w-5 h-5 text-emerald-600 shrink-0" />
              <span>AI 모델 착샷 스튜디오</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              [{product.productCode}] {product.productName} · 실측({product.realSize || '자동추정'})
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {status && (
              <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-semibold">
                잔여 {status.fittingCredits}크레딧
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="닫기"
              className="min-h-10 min-w-10 flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 메인 2열 스튜디오 본문 (좁은 화면은 1열 반응형) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6">
          {/* 좌측: 투트랙 전환기 + 옵션 + 생성 버튼 */}
          <div className="lg:col-span-5 flex flex-col justify-between gap-4">
            <div className="space-y-4">
              {/* 상단 투트랙 세그먼트 전환기 */}
              <div className="bg-slate-100 p-1 rounded-xl grid grid-cols-2 gap-1">
                {(
                  [
                    {
                      key: 'standard_vton' as const,
                      title: '스탠다드 VTON',
                      sub:
                        status && !vtonConfigured
                          ? isAdmin
                            ? '미연동 · 워커 설정 필요'
                            : '연결 준비 중'
                          : `${standardCreditCost}크레딧 · 빠름/저원가`,
                      icon: Zap,
                    },
                    {
                      key: 'premium_gemini' as const,
                      title: '프리미엄 실사',
                      sub: `${premiumCreditCost}크레딧 · 실측/오픈 자유`,
                      icon: Sparkles,
                    },
                  ] as const
                ).map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTrack === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => handleSelectTrackTab(tab.key)}
                      className={`min-h-12 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                        active
                          ? 'bg-white text-slate-900 shadow-2xs border border-slate-200'
                          : 'text-slate-600 hover:text-slate-900 border border-transparent'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-bold">
                        <Icon className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span className="truncate">{tab.title}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 truncate">{tab.sub}</div>
                    </button>
                  );
                })}
              </div>

              {/* 선택된 트랙별 옵션 컨트롤 */}
              {activeTrack === 'standard_vton' ? (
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
                    <SelectField
                      label="모델 성별 필터"
                      value={gender}
                      options={genderSelectOptions}
                      onChange={handleGenderChange}
                    />
                    <SelectField
                      label="합성 레시피"
                      value={vtonRecipe}
                      options={VTON_RECIPE_OPTIONS}
                      onChange={setVtonRecipe}
                    />
                  </div>

                  {/* 베이스 모델 뱅크 */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-bold text-slate-700">베이스 모델 뱅크</label>
                      <span className="text-[11px] text-slate-500">
                        {loadingMeta
                          ? '불러오는 중...'
                          : `보유 ${archives.length}개${
                              status?.archiveCounts
                                ? ` (내 모델 ${status.archiveCounts.mine} · 공용 ${status.archiveCounts.publicBank})`
                                : ''
                            }`}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setSelectedBaseModelId(undefined)}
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
                          <div className="text-[11px] text-slate-500 truncate">
                            상품 두께·성별 기준 최적 베이스 모델 자동 선택
                          </div>
                        </div>
                      </div>
                      {selectedBaseModelId === undefined && (
                        <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                      )}
                    </button>

                    {archives.length === 0 && !loadingMeta ? (
                      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3.5 py-4 text-xs text-slate-600 leading-relaxed space-y-2">
                        <p>
                          등록된 베이스 모델이 없습니다. [프리미엄 실사]로 착샷을 1장 생성한 뒤
                          [베이스 모델 저장]을 누르면 즉시 사용할 수 있습니다.
                        </p>
                        <button
                          type="button"
                          onClick={() => handleSelectTrackTab('premium_gemini')}
                          className="min-h-10 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-xs font-semibold cursor-pointer"
                        >
                          프리미엄 실사 탭으로 이동
                        </button>
                      </div>
                    ) : filteredArchives.length === 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs text-slate-600">
                        선택한 성별({gender})의 베이스 모델이 없습니다. 성별 필터를 자동(상품성별)로
                        두면 전체 {archives.length}개를 확인할 수 있습니다.
                      </div>
                    ) : (
                      <div className="flex gap-2.5 overflow-x-auto pb-1.5 pt-0.5">
                        {filteredArchives.map((model) => {
                          const isSelected = selectedBaseModelId === model.id;
                          const tierText =
                            (model.volumeTier && VOLUME_TIER_LABELS[model.volumeTier]) || '표준';
                          const allowDelete = isAdmin || model.userId === product.userId;

                          return (
                            <div
                              key={model.id}
                              className={`relative shrink-0 w-[112px] rounded-xl bg-white overflow-hidden transition-colors ${
                                isSelected
                                  ? 'border-2 border-emerald-600'
                                  : 'border border-slate-200 hover:border-slate-300'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => setSelectedBaseModelId(model.id)}
                                className="w-full text-left cursor-pointer block"
                              >
                                <div className="relative h-[120px] w-full bg-slate-100 overflow-hidden">
                                  <img
                                    src={model.imageUrl}
                                    alt={model.label}
                                    className="w-full h-full object-cover"
                                  />
                                  {model.isPublic && (
                                    <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-slate-900/80 text-white text-[10px] font-semibold">
                                      공용
                                    </span>
                                  )}
                                  {isSelected && (
                                    <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold">
                                      <Check className="w-2.5 h-2.5" />선택
                                    </span>
                                  )}
                                </div>
                                <div className="p-2 space-y-1">
                                  <div className="text-[11px] font-bold text-slate-900 truncate">
                                    {model.label}
                                  </div>
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 truncate">
                                      {tierText}
                                    </span>
                                    <span className="text-[10px] text-slate-400 shrink-0">
                                      {model.heightCm}cm
                                    </span>
                                  </div>
                                </div>
                              </button>

                              {allowDelete && (
                                <button
                                  type="button"
                                  disabled={deletingArchiveId === model.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleDeleteArchive(model);
                                  }}
                                  aria-label={`${model.label} 삭제`}
                                  title="베이스 모델 삭제"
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
                /* 프리미엄 실사 기존 5개 컨트롤 유지 */
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    <SelectField label="모델 성별" value={gender} options={genderSelectOptions} onChange={handleGenderChange} />
                    <div>
                      <label className={LABEL_CLS}>모델 신장 (cm)</label>
                      <input type="number" min={148} max={195} value={heightCm} onChange={(e) => setHeightCm(Number(e.target.value))} className={FIELD_CLS} />
                    </div>
                  </div>
                  <SelectField label="체형 레벨 (5단계)" value={bodyType} options={BODY_TYPE_OPTIONS} onChange={setBodyType} />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <SelectField label="배경 무드" value={backgroundTheme} options={BG_THEME_OPTIONS} onChange={setBackgroundTheme} />
                    <SelectField label="하의 코디 스타일" value={stylingMood} options={STYLING_MOOD_OPTIONS} onChange={setStylingMood} />
                  </div>
                  <div>
                    <label className={LABEL_CLS}>아우터 지퍼/단추 연출</label>
                    <div className="grid grid-cols-2 gap-2">
                      {([['closed', '잠금 상태 유지'], ['open', '자연스럽게 오픈']] as const).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setZipperState(key)}
                          className={`min-h-10 py-2 px-2.5 rounded-xl text-xs font-bold border cursor-pointer transition-colors ${
                            zipperState === key
                              ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 좌측 하단 생성 버튼 (다크 슬레이트 / 워커 미연동 시 안전 비활성화) */}
            <button
              type="button"
              disabled={generatingTrack !== null || isStandardUnavailable}
              onClick={() => void handleGenerate()}
              className={`w-full min-h-12 py-3 px-4 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition-colors ${
                isStandardUnavailable
                  ? 'bg-slate-100 border border-slate-200 text-slate-400 cursor-not-allowed'
                  : 'bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white cursor-pointer'
              }`}
            >
              {generatingTrack !== null ? (
                <RefreshCw className="w-4 h-4 animate-spin text-emerald-400 shrink-0" />
              ) : isStandardUnavailable ? (
                <Clock className="w-4 h-4 text-slate-400 shrink-0" />
              ) : activeTrack === 'standard_vton' ? (
                <Zap className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
              )}
              <span>
                {generatingTrack === 'standard_vton'
                  ? '스탠다드 VTON 합성 중 (약 5~15초)...'
                  : generatingTrack === 'premium_gemini'
                    ? '프리미엄 실사 합성 중 (약 10~20초)...'
                    : isStandardUnavailable
                      ? isAdmin
                        ? 'GPU 워커 미연동 (연결 후 생성 가능)'
                        : '스탠다드 VTON 연결 준비 중'
                      : activeTrack === 'standard_vton'
                        ? `스탠다드 VTON ${standardResult ? '다시 ' : ''}생성하기 (${standardCreditCost}크레딧)`
                        : `프리미엄 실사 ${premiumResult ? '다시 ' : ''}생성하기 (${premiumCreditCost}크레딧)`}
              </span>
            </button>
          </div>

          {/* 우측: 결과 & A/B 나란히 비교 패널 */}
          <div className="lg:col-span-7 flex flex-col justify-between bg-slate-50 rounded-2xl border border-slate-200 p-4 gap-4">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-slate-700">
                  {hasBothResults ? 'A/B 트랙 결과 비교 (적용할 컷 선택)' : '원본 의류 및 생성 결과'}
                </div>
                {activeResult && (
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
                    <div className="mt-2 px-0.5 text-[11px] text-slate-500 truncate">
                      {product.size || '실측 기준'} · 정면 원본
                    </div>
                  </div>
                  <ComparisonTrackCard
                    title="스탠다드 VTON"
                    result={standardResult}
                    isSelected={selectedTrack === 'standard_vton'}
                    onSelect={() => setSelectedTrack('standard_vton')}
                  />
                  <ComparisonTrackCard
                    title="프리미엄 실사"
                    result={premiumResult}
                    isSelected={selectedTrack === 'premium_gemini'}
                    onSelect={() => setSelectedTrack('premium_gemini')}
                  />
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
                        {singleResult
                          ? singleResult.track === 'standard_vton'
                            ? '스탠다드 VTON 결과'
                            : '프리미엄 실사 결과'
                          : 'AI 모델 착샷 결과'}
                      </span>
                      {singleResult && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-700 shrink-0">
                          <Check className="w-2.5 h-2.5" />선택됨
                        </span>
                      )}
                    </div>

                    <div
                      className={`aspect-[3/4] rounded-xl overflow-hidden bg-white flex items-center justify-center ${
                        singleResult ? 'border-2 border-emerald-600' : 'border border-dashed border-slate-300'
                      }`}
                    >
                      {singleResult ? (
                        <img src={singleResult.imageUrl} alt="AI 모델 착샷" className="w-full h-full object-cover" />
                      ) : (
                        <div className="text-center p-4 text-xs text-slate-400 leading-relaxed">
                          좌측 트랙과 옵션을 선택하고
                          <br />
                          생성 버튼을 눌러주세요.
                        </div>
                      )}
                    </div>

                    {singleResult && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-700 shrink-0">
                          <Clock className="w-3 h-3 text-slate-400" />
                          {formatElapsedSec(singleResult.elapsedMs)}
                        </span>
                        <span className="truncate">{singleResult.modelUsed}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activeResult && (activeResult.appliedFitSummary || activeResult.baseModelUsed) && (
                <div className="text-xs text-slate-700 bg-white border border-slate-200 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    적용 정보: {activeResult.appliedFitSummary || activeResult.appliedBgLabel}
                  </span>
                  {activeResult.baseModelUsed && (
                    <span className="text-[11px] text-slate-500">
                      베이스 모델: {activeResult.baseModelUsed.label}
                    </span>
                  )}
                </div>
              )}

              {singleResult &&
                !hasBothResults &&
                (vtonConfigured || singleResult.track === 'standard_vton') && (
                  <p className="text-[11px] text-slate-500">
                    {singleResult.track === 'premium_gemini'
                      ? '스탠다드 VTON 탭에서도 생성하면 원본과 함께 3열로 나란히 비교할 수 있습니다.'
                      : '프리미엄 실사 탭에서도 생성하면 원본과 함께 3열로 나란히 비교할 수 있습니다.'}
                  </p>
                )}
            </div>

            {/* 우측 하단 액션 푸터 */}
            {(premiumResult || activeResult) && (
              <div className="space-y-3 pt-3 border-t border-slate-200">
                {premiumResult && (
                  <div className="space-y-2">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <input
                        type="text"
                        value={archiveLabel}
                        onChange={(e) => setArchiveLabel(e.target.value)}
                        placeholder="베이스 모델 이름 (예: 남성 177 화이트 호리존)"
                        className="flex-1 min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-800"
                      />
                      <button
                        type="button"
                        disabled={savingArchive}
                        onClick={() => void handleSavePremiumToBank()}
                        className="min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-60 text-xs font-bold flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors"
                      >
                        {savingArchive ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin text-slate-500" />
                        ) : isSavedCurrentPremium ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <BookmarkPlus className="w-3.5 h-3.5 text-slate-600" />
                        )}
                        <span>
                          {isSavedCurrentPremium ? '베이스 모델 저장됨' : '이 모델을 VTON 베이스로 저장'}
                        </span>
                      </button>
                    </div>

                    {isAdmin && (
                      <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={saveAsPublic}
                          onChange={(e) => setSaveAsPublic(e.target.checked)}
                          className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                        />
                        <span>공용 모델 뱅크로 공유 (전체 셀러 VTON에서 사용 가능)</span>
                      </label>
                    )}
                  </div>
                )}

                {/* 모달 전체에서 유일한 Primary CTA (bg-emerald-600) */}
                {activeResult && (
                  <button
                    type="button"
                    disabled={applying}
                    onClick={() => void handleApplyAsMain()}
                    className="w-full min-h-12 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-xs cursor-pointer transition-colors"
                  >
                    <Check className="w-4 h-4 shrink-0" />
                    <span>
                      {applying
                        ? '대표사진 반영 중...'
                        : '선택한 컷을 1번 대표사진으로 적용 (원본 정면 보존)'}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
