import { useMemo, useState } from 'react';
import {
  Building2,
  Check,
  Coffee,
  Compass,
  Home,
  Landmark,
  SlidersHorizontal,
  Store,
  Wand2,
} from 'lucide-react';
import type {
  AiFittingOptions,
  ArchivedFittingModel,
  FittingAgeGroupKey,
  FittingBackgroundKey,
  FittingEthnicityKey,
  FittingFramingKey,
  FittingPoseStyleKey,
  FittingStylingMoodKey,
  GarmentVolumeTier,
} from '../../shared/types';

export interface PresetOptionPatch {
  bodyType: AiFittingOptions['bodyType'];
  heightCm: number;
  backgroundTheme: FittingBackgroundKey;
  framing: FittingFramingKey;
  stylingMood: FittingStylingMoodKey;
  poseStyle: FittingPoseStyleKey;
  zipperState: AiFittingOptions['zipperState'];
  ethnicity?: FittingEthnicityKey;
  ageGroup?: FittingAgeGroupKey;
}

interface FittingPresetGalleryProps {
  resolvedGender: '남성' | '여성';
  presets: ArchivedFittingModel[];
  selectedPresetId: string | null;
  onApplyPreset: (presetId: string, label: string, patch: PresetOptionPatch) => void;
}

type MoodFilterKey = 'all' | 'street_wide' | 'blokecore' | 'gorpcore_work' | 'modern_classic';
type BodyTypeKey = AiFittingOptions['bodyType'];

// 실외 거리 배경에서는 거울 셀카 구도가 성립하지 않으므로 일반 스냅 자동 전환 기준 집합을 공유합니다.
export const OUTDOOR_BG_KEYS = new Set<FittingBackgroundKey>([
  'seongsu_concrete',
  'hongdae_alley',
  'garosugil_wall',
  'hannam_terrace',
  'outdoor_random',
]);

// 스튜디오·프리셋 갤러리·관리자 검수 패널이 동일한 배경 라벨을 사용하도록 단일 소스로 관리합니다.
export const BG_LABELS: Record<FittingBackgroundKey, string> = {
  home_mirror: '개인 옷방',
  ai_recommend: '스타일 맞춤 추천',
  indoor_outdoor_random: '실내외 랜덤',
  fitting_room: '편집샵 쇼룸',
  cafe_lounge: '감성 카페',
  concrete_studio: '콘크리트 스튜디오',
  studio: '화이트/베이지 벽면',
  daylight: '자연광 창가 옷방',
  seongsu_concrete: '성수동 시멘트',
  hongdae_alley: '홍대/연남 골목',
  garosugil_wall: '가로수길 쇼룸',
  hannam_terrace: '한남/청담 거리',
  outdoor_random: '핫플 거리 랜덤',
  minimal_studio: '화이트 호리존',
  warm_wood: '편집샵 쇼룸',
  street_daylight: '데이라이트 거리',
  concrete_loft: '콘크리트 스튜디오',
  mirror_room: '개인 옷방',
};

export const MOOD_SHORT_LABELS: Record<FittingStylingMoodKey, string> = {
  auto: '자동 무드',
  street_wide: '오버핏 스트릿',
  blokecore: '블로코어',
  gorpcore_work: '고프코어·워크',
  modern_classic: '모던 클래식',
  clean_minimal: '클린 미니멀',
  street_casual: '스트릿 캐주얼',
  amekaji_vintage: '아메카지 빈티지',
  preppy_classic: '프레피 클래식',
};

export const POSE_SHORT_LABELS: Record<FittingPoseStyleKey, string> = {
  auto: '자동 포즈',
  calm_lookbook: '정면 룩북',
  candid_snap: '일상 스냅',
  relaxed_pocket: '포켓·뒷짐',
  trendy_street: '스트릿 스냅',
};

export const ZIPPER_SHORT_LABELS: Record<AiFittingOptions['zipperState'], string> = {
  auto: '지퍼 자동',
  closed: '지퍼 잠금',
  open: '지퍼 오픈',
};

export const VOLUME_TIER_LABELS: Record<GarmentVolumeTier, string> = {
  inner_light: '이너',
  slim_outer: '슬림',
  mid_outer: '미드',
  heavy_outer: '헤비',
};

export const BODY_LEVEL_SHORT: Record<string, string> = {
  level_1: 'Lv.1',
  level_2: 'Lv.2',
  level_3: 'Lv.3',
  level_4: 'Lv.4',
  level_5: 'Lv.5',
};

// 성별별 체형 라벨 및 스튜디오 풀옵션 카탈로그 (AiFittingModal · 프리셋 갤러리 공용)
export const FEMALE_BODY_TYPE_OPTIONS: Array<{ value: BodyTypeKey; label: string }> = [
  { value: 'level_1', label: 'Lv.1 리니어 슬렌더핏 (마른 모델핏)' },
  { value: 'level_2', label: 'Lv.2 슬렌더 모델핏 (기본)' },
  { value: 'level_3', label: 'Lv.3 슬림 스탠다드핏' },
  { value: 'level_4', label: 'Lv.4 세미 글래머' },
  { value: 'level_5', label: 'Lv.5 글래머 (핫걸 와이드 스트릿 · S라인)' },
];

export const MALE_BODY_TYPE_OPTIONS: Array<{ value: BodyTypeKey; label: string }> = [
  { value: 'level_1', label: 'Lv.1 리니어 슬렌더핏 (마른 모델핏)' },
  { value: 'level_2', label: 'Lv.2 슬림 모델핏 (기본)' },
  { value: 'level_3', label: 'Lv.3 내추럴 스탠다드핏' },
  { value: 'level_4', label: 'Lv.4 애슬레틱 세미머슬핏' },
  { value: 'level_5', label: 'Lv.5 탄탄 머슬핏' },
];

export const BG_OPTION_GROUPS: Array<{
  groupLabel: string;
  options: Array<{ value: FittingBackgroundKey; label: string }>;
}> = [
  {
    groupLabel: '추천 / 랜덤',
    options: [
      { value: 'home_mirror', label: '실내 · 개인 옷방 (기본)' },
      { value: 'ai_recommend', label: '자동 · 의류 스타일 맞춤 추천' },
      { value: 'indoor_outdoor_random', label: '랜덤 · 실내/실외 전체 랜덤' },
    ],
  },
  {
    groupLabel: '실내',
    options: [
      { value: 'fitting_room', label: '실내 · 편집샵 쇼룸' },
      { value: 'cafe_lounge', label: '실내 · 감성 카페' },
      { value: 'concrete_studio', label: '실내 · 콘크리트 스튜디오' },
      { value: 'studio', label: '실내 · 화이트/베이지 벽면' },
      { value: 'daylight', label: '실내 · 자연광 창가 옷방' },
    ],
  },
  {
    groupLabel: '실외 (거리 골목 벽면)',
    options: [
      { value: 'seongsu_concrete', label: '실외 · 성수동 (시멘트 벽면)' },
      { value: 'hongdae_alley', label: '실외 · 홍대/연남 (벽돌 골목)' },
      { value: 'garosugil_wall', label: '실외 · 가로수길 (쇼룸 외벽)' },
      { value: 'hannam_terrace', label: '실외 · 한남/청담 (부티크 거리)' },
      { value: 'outdoor_random', label: '실외 · 핫플 거리 랜덤' },
    ],
  },
];

export const FRAMING_OPTIONS: Array<{ value: FittingFramingKey; label: string }> = [
  { value: 'neck_down', label: '일반 스냅샷 (남이 찍어준 구도)' },
  { value: 'mirror_selfie', label: '거울 셀카샷 (실내 전용)' },
];

export const STYLING_MOOD_OPTIONS: Array<{ value: FittingStylingMoodKey; label: string }> = [
  { value: 'auto', label: '자동 · 오버핏 스트릿 중심 + 클래식 맞춤 (기본)' },
  { value: 'street_wide', label: '오버핏 스트릿 · 힙합 와이드 (배기 데님 · 카고)' },
  { value: 'blokecore', label: '블로코어 (Blokecore) · 스포티 스트릿' },
  { value: 'gorpcore_work', label: '고프코어 · 아메카지 워크 (파라슈트 · 퍼티그)' },
  { value: 'modern_classic', label: '모던 클래식 · 시티보이 (와이드 슬랙스 · 생지)' },
];

export const ZIPPER_OPTIONS: Array<{ value: AiFittingOptions['zipperState']; label: string }> = [
  { value: 'auto', label: '자동 맞춤' },
  { value: 'closed', label: '잠금 유지' },
  { value: 'open', label: '자연 오픈' },
];

export const POSE_STYLE_OPTIONS: Array<{ value: FittingPoseStyleKey; label: string; shortLabel: string }> = [
  { value: 'auto', label: '자동 · 스트릿/일상 스냅 순환', shortLabel: '자동 포즈' },
  { value: 'calm_lookbook', label: '차분한 정면 룩북', shortLabel: '정면 룩북' },
  { value: 'candid_snap', label: '자연스러운 일상 스냅', shortLabel: '일상 스냅' },
  { value: 'relaxed_pocket', label: '여유로운 포켓·뒷짐', shortLabel: '포켓·뒷짐' },
  { value: 'trendy_street', label: '감각적인 스트릿 스냅', shortLabel: '스트릿 스냅' },
];

export const ETHNICITY_OPTIONS: Array<{ value: FittingEthnicityKey; label: string }> = [
  { value: 'korean', label: '한국인' },
  { value: 'east_asian', label: '동아시아인' },
  { value: 'caucasian', label: '서양인' },
  { value: 'black', label: '흑인' },
];

export const AGE_GROUP_OPTIONS: Array<{ value: FittingAgeGroupKey; label: string; shortLabel: string }> = [
  { value: '20s30s', label: '20~30대 · 세련/데일리', shortLabel: '20~30대' },
  { value: 'teen20s', label: '10~20대 · 캐주얼/스트릿', shortLabel: '10~20대' },
];

const VALID_BODY_TYPES = new Set<BodyTypeKey>(['level_1', 'level_2', 'level_3', 'level_4', 'level_5']);

const MOOD_FILTER_PILLS: Array<{ key: MoodFilterKey; label: string }> = [
  { key: 'all', label: '전체' },
  { key: 'street_wide', label: '오버핏 스트릿' },
  { key: 'blokecore', label: '블로코어' },
  { key: 'gorpcore_work', label: '고프코어·워크' },
  { key: 'modern_classic', label: '모던 클래식' },
];

interface BuiltinStylePreset {
  id: string;
  label: string;
  backgroundTheme: FittingBackgroundKey;
  stylingMood: FittingStylingMoodKey;
  poseStyle: FittingPoseStyleKey;
  bodyType: BodyTypeKey;
  framing: FittingFramingKey;
  zipperState: AiFittingOptions['zipperState'];
  icon: typeof Building2;
}

const BUILTIN_STYLE_PRESETS: BuiltinStylePreset[] = [
  {
    id: 'seongsu_street',
    label: '성수동 오버핏 스트릿',
    backgroundTheme: 'seongsu_concrete',
    stylingMood: 'street_wide',
    poseStyle: 'trendy_street',
    bodyType: 'level_2',
    framing: 'neck_down',
    zipperState: 'auto',
    icon: Building2,
  },
  {
    id: 'hongdae_amekaji',
    label: '홍대 빈티지 아메카지',
    backgroundTheme: 'hongdae_alley',
    stylingMood: 'gorpcore_work',
    poseStyle: 'relaxed_pocket',
    bodyType: 'level_3',
    framing: 'neck_down',
    zipperState: 'auto',
    icon: Compass,
  },
  {
    id: 'hannam_classic',
    label: '한남 모던 클래식',
    backgroundTheme: 'hannam_terrace',
    stylingMood: 'modern_classic',
    poseStyle: 'calm_lookbook',
    bodyType: 'level_2',
    framing: 'neck_down',
    zipperState: 'closed',
    icon: Landmark,
  },
  {
    id: 'showroom_lookbook',
    label: '편집샵 쇼룸 룩북',
    backgroundTheme: 'fitting_room',
    stylingMood: 'modern_classic',
    poseStyle: 'calm_lookbook',
    bodyType: 'level_2',
    framing: 'neck_down',
    zipperState: 'auto',
    icon: Store,
  },
  {
    id: 'home_daily',
    label: '개인 옷방 데일리',
    backgroundTheme: 'home_mirror',
    stylingMood: 'auto',
    poseStyle: 'candid_snap',
    bodyType: 'level_2',
    framing: 'neck_down',
    zipperState: 'auto',
    icon: Home,
  },
  {
    id: 'cafe_sporty',
    label: '감성 카페 스포티',
    backgroundTheme: 'cafe_lounge',
    stylingMood: 'blokecore',
    poseStyle: 'relaxed_pocket',
    bodyType: 'level_4',
    framing: 'neck_down',
    zipperState: 'auto',
    icon: Coffee,
  },
];

function resolveDefaultHeight(gender: '남성' | '여성'): number {
  return gender === '여성' ? 160 : 176;
}

function toSafeBodyType(raw?: string): BodyTypeKey {
  return raw && VALID_BODY_TYPES.has(raw as BodyTypeKey) ? (raw as BodyTypeKey) : 'level_2';
}

function buildEditorialPatch(item: ArchivedFittingModel, resolvedGender: '남성' | '여성'): PresetOptionPatch {
  const meta = item.optionsMeta || {};
  const defaultHeight = resolveDefaultHeight(resolvedGender);
  const rawHeight = item.gender === resolvedGender ? Number(meta.heightCm || item.heightCm) : defaultHeight;
  const safeHeight =
    Number.isFinite(rawHeight) && rawHeight >= 148 && rawHeight <= 195 ? Math.round(rawHeight) : defaultHeight;
  const bgKey: FittingBackgroundKey = meta.backgroundTheme || 'home_mirror';
  const framing: FittingFramingKey = OUTDOOR_BG_KEYS.has(bgKey)
    ? 'neck_down'
    : meta.framing === 'mirror_selfie'
      ? 'mirror_selfie'
      : 'neck_down';
  const poseStyle: FittingPoseStyleKey = framing === 'mirror_selfie' ? 'auto' : meta.poseStyle || 'auto';

  return {
    bodyType: toSafeBodyType(meta.bodyType || item.bodyType),
    heightCm: safeHeight,
    backgroundTheme: bgKey,
    framing,
    stylingMood: meta.stylingMood || 'auto',
    poseStyle,
    zipperState: meta.zipperState || item.zipperState || 'auto',
    ethnicity: meta.ethnicity || 'korean',
    ageGroup: meta.ageGroup || '20s30s',
  };
}

export function FittingPresetGallery({
  resolvedGender,
  presets,
  selectedPresetId,
  onApplyPreset,
}: FittingPresetGalleryProps) {
  const [moodFilter, setMoodFilter] = useState<MoodFilterKey>('all');
  const [showBuiltinWhenFull, setShowBuiltinWhenFull] = useState(false);

  const defaultHeight = resolveDefaultHeight(resolvedGender);

  // 승인된 공개 화보 프리셋은 현재 선택 성별을 엄격 우선 필터링하고, 해당 성별 0건일 때만 전체 폴백
  const filteredPhotoPresets = useMemo(() => {
    const genderMatched = presets.filter((item) => item.gender === resolvedGender);
    const baseList = genderMatched.length > 0 ? genderMatched : presets;
    if (moodFilter === 'all') return baseList;
    return baseList.filter((item) => item.optionsMeta?.stylingMood === moodFilter);
  }, [presets, resolvedGender, moodFilter]);

  const filteredBuiltinPresets = useMemo(() => {
    if (moodFilter === 'all') return BUILTIN_STYLE_PRESETS;
    return BUILTIN_STYLE_PRESETS.filter((item) => item.stylingMood === moodFilter);
  }, [moodFilter]);

  // 승인 화보가 4개 미만이면 기본 추천 프리셋을 항상 함께 노출해 빈 화면을 원천 차단합니다.
  const shouldShowBuiltin = filteredPhotoPresets.length < 4 || showBuiltinWhenFull;

  const activePresetLabel = useMemo(() => {
    if (!selectedPresetId) return '';
    if (selectedPresetId.startsWith('editorial:')) {
      const targetId = Number(selectedPresetId.slice('editorial:'.length));
      return presets.find((p) => p.id === targetId)?.label || '';
    }
    if (selectedPresetId.startsWith('builtin:')) {
      const targetKey = selectedPresetId.slice('builtin:'.length);
      return BUILTIN_STYLE_PRESETS.find((b) => b.id === targetKey)?.label || '';
    }
    return '';
  }, [selectedPresetId, presets]);

  return (
    <div className="space-y-2.5 pb-3.5 border-b border-slate-100">
      {/* 섹션 헤더 + 기본 프리셋 토글 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Wand2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span className="text-xs font-extrabold text-slate-800 whitespace-nowrap shrink-0">원클릭 스타일 프리셋</span>
          <span className="text-[11px] text-slate-500 truncate">({resolvedGender} 맞춤)</span>
        </div>
        {filteredPhotoPresets.length >= 4 && (
          <button
            type="button"
            onClick={() => setShowBuiltinWhenFull((prev) => !prev)}
            className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-3 h-3 shrink-0" />
            <span>{showBuiltinWhenFull ? '기본 프리셋 접기' : '기본 추천 보기'}</span>
          </button>
        )}
      </div>

      {/* 무드 필터 필 */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
        {MOOD_FILTER_PILLS.map((pill) => {
          const active = moodFilter === pill.key;
          return (
            <button
              key={pill.key}
              type="button"
              onClick={() => setMoodFilter(pill.key)}
              className={`h-7 px-2.5 rounded-lg text-[11px] font-bold border whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-800'
              }`}
            >
              {pill.label}
            </button>
          );
        })}
      </div>

      {/* 1. 승인된 화보 프리셋 가로 레일 (3:4 실사 카드) */}
      {filteredPhotoPresets.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1 pt-0.5">
          {filteredPhotoPresets.map((item) => {
            const presetId = `editorial:${item.id}`;
            const isSelected = selectedPresetId === presetId;
            const moodText = MOOD_SHORT_LABELS[item.optionsMeta?.stylingMood || 'auto'] || '자동 무드';
            const bgText =
              item.optionsMeta?.bgLabel ||
              (item.optionsMeta?.backgroundTheme ? BG_LABELS[item.optionsMeta.backgroundTheme] : '') ||
              item.bgLabel ||
              '스튜디오';

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onApplyPreset(presetId, item.label, buildEditorialPatch(item, resolvedGender))}
                className={`shrink-0 w-[104px] rounded-xl bg-white overflow-hidden text-left transition-colors cursor-pointer ${
                  isSelected ? 'border-2 border-emerald-600' : 'border border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="relative aspect-[3/4] w-full bg-slate-100 overflow-hidden">
                  <img src={item.imageUrl} alt={item.label} className="w-full h-full object-cover" loading="lazy" />
                  <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-slate-900/80 text-white text-[9px] font-bold whitespace-nowrap shrink-0">
                    화보 프리셋
                  </span>
                  {isSelected && (
                    <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[9px] font-bold whitespace-nowrap shrink-0">
                      <Check className="w-2.5 h-2.5 shrink-0" />적용
                    </span>
                  )}
                </div>
                <div className="p-1.5 space-y-0.5">
                  <div className="text-[11px] font-bold text-slate-900 truncate" title={item.label}>
                    {item.label}
                  </div>
                  <div className="text-[10px] text-slate-500 truncate">
                    {moodText} · {bgText}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* 2. 기본 추천 스타일 프리셋 6종 (신규 셀러·빈 필터 방지용 즉시 선택 카드) */}
      {shouldShowBuiltin && (
        <div className="flex gap-2 overflow-x-auto pb-1 pt-0.5">
          {filteredBuiltinPresets.map((preset) => {
            const presetId = `builtin:${preset.id}`;
            const isSelected = selectedPresetId === presetId;
            const Icon = preset.icon;
            const moodText = MOOD_SHORT_LABELS[preset.stylingMood];
            const bgText = BG_LABELS[preset.backgroundTheme];
            const bodyShort = BODY_LEVEL_SHORT[preset.bodyType] || 'Lv.2';

            return (
              <button
                key={preset.id}
                type="button"
                onClick={() =>
                  onApplyPreset(presetId, preset.label, {
                    bodyType: preset.bodyType,
                    heightCm: defaultHeight,
                    backgroundTheme: preset.backgroundTheme,
                    framing: preset.framing,
                    stylingMood: preset.stylingMood,
                    poseStyle: preset.poseStyle,
                    zipperState: preset.zipperState,
                    ethnicity: 'korean',
                    ageGroup: '20s30s',
                  })
                }
                className={`shrink-0 w-[140px] rounded-xl p-2.5 text-left transition-colors cursor-pointer flex flex-col justify-between gap-1.5 ${
                  isSelected
                    ? 'border-2 border-emerald-600 bg-emerald-50/50'
                    : 'border border-slate-200 bg-slate-50/70 hover:bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${
                      isSelected
                        ? 'bg-emerald-100 border border-emerald-200 text-emerald-700'
                        : 'bg-white border border-slate-200 text-slate-600'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </span>
                  <span className="text-[10px] font-semibold text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                    {bodyShort} · {defaultHeight}cm
                  </span>
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] font-bold text-slate-900 truncate">{preset.label}</div>
                  <div className="text-[10px] text-slate-500 truncate mt-0.5">
                    {moodText} · {bgText}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* 선택 적용 확인 라인 */}
      {activePresetLabel && (
        <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-800">
          <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span className="truncate">적용 프리셋: {activePresetLabel} — 아래 옵션에서 미세 조정 가능</span>
        </div>
      )}
    </div>
  );
}
