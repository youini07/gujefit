/**
 * [shared/types.ts]
 * 프론트엔드(PC 웹 스튜디오 · 모바일 PWA)와 백엔드(Express 서버)가 공유하는 단일 도메인 타입 정의
 *
 * 왜 공유 타입 파일로 관리하는가:
 * - API 요청/응답 스키마와 엑셀·택배 양식 매핑 시 필드명 오타로 인한 런타임 버그를 컴파일 타임에 100% 차단하기 위함입니다.
 */

export const BRAND_NAME = '구제핏';
export const BRAND_NAME_EN = 'GUJEFIT';
export const INITIAL_FREE_ANALYSIS_CREDITS = 100;
export const INITIAL_FREE_FITTING_CREDITS = 10;

export type UserRole = 'user' | 'admin';
export type PlanTier = 'free' | 'starter' | 'pro';
export type ProductStatus = 'onsale' | 'reserved' | 'sold';
export type AnalysisStatus = 'analyzing' | 'done' | 'failed';
export type TargetGroup = '여성' | '남성' | '유니섹스' | '키즈';
export type CourierProvider = 'CJ' | 'HANJIN' | 'LOTTE' | 'EPOST' | 'LOGEN';
export type ShippingStatus = 'pending' | 'shipped' | 'canceled';

export type ImageRole = 'main_nukki' | 'ai_fitting' | 'original' | 'detail_cut';

export interface ProductImageItem {
  id: string;
  url: string;
  role: ImageRole;
  label: string;
  isMain?: boolean;
  mimeType?: string;
}

export interface UserProfile {
  id: number;
  username: string;
  email: string;
  shopName: string;
  role: UserRole;
  planTier: PlanTier;
  analysisCredits: number;
  fittingCredits: number;
  totalAnalyzedCount: number;
  totalFittingCount: number;
  gujeroVendorId: string;
  gujeroDiscountPercent: number;
  customAnalysisPrompt: string;
  customCodeRule: string;
  marketFooterText: string;
  kakaoLinked?: boolean;
  /** 멀티마켓 예약 자동화(매일 상단업 · 미판매 장기상품 자동 순환) 설정 */
  automationConfig?: MarketAutomationConfig;
  /** 새 상품이 연속 저장될 현재 작업 폴더 (null = 미분류) — PC와 모바일이 같은 값을 공유합니다. */
  activeFolderId?: number | null;
  /** 폴더 기반 자동 관리품번 규칙 (일련번호 자릿수 · 구분자) */
  productCodeSettings?: ProductCodeSettings;
  isSuspended: boolean;
  createdAt: string;
}

/**
 * 사장님 맞춤 상품 폴더
 * - code: 관리품번에 붙는 폴더 코드 세그먼트(예: '12', '17'). 비워 두면 품번에 아무것도 붙이지 않습니다.
 * - nextSerial: 이 폴더에서 다음에 발급할 일련번호(1 = 001). 사용자가 시작 번호로 직접 바꿀 수 있습니다.
 */
export interface ProductFolder {
  id: number;
  userId: number;
  parentId: number | null;
  name: string;
  code: string;
  nextSerial: number;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProductCodeSettings {
  serialDigits: 3 | 4 | 5;
  separator: '' | '-' | '_';
}

export const DEFAULT_PRODUCT_CODE_SETTINGS: ProductCodeSettings = {
  serialDigits: 3,
  separator: '',
};

/** GET /api/folders 응답 */
export interface FolderTreeResponse {
  success: boolean;
  folders: ProductFolder[];
  settings: ProductCodeSettings;
  activeFolderId: number | null;
  /** 폴더별 직속 상품 수. 키는 폴더 ID 문자열, 미분류는 'root' */
  counts: Record<string, number>;
}

export type FolderMoveCodeMode = 'reissue' | 'keep';
export type FolderDeleteMode = 'move_up' | 'delete_all';

/**
 * 관리자 페이지용 아이디별 AI 사용량 및 예상 원가 집계 지표
 * - 오늘 기준은 한국 표준시(KST, UTC+9) 자정이며, 착샷 트랙별 단가 차이를 분리해 원가 모니터링에 활용합니다.
 */
export interface AdminUserUsageStats {
  analysisTodayCount: number;
  fittingTodayCount: number;
  fittingPremiumCount: number;
  fittingVtonCount: number;
  estimatedCostKrw: number;
}

export interface AdminUserRow extends UserProfile {
  /** 관리자 콘솔 전용 카카오 연동 로그인 아이디 (예: kakao_5126425441) */
  kakaoLoginId?: string;
  usageStats: AdminUserUsageStats;
}

export interface AdminUsersSummary {
  totalUsers: number;
  activeUsers: number;
  suspendedUsers: number;
  adminUsers: number;
  totalAnalyzedCount: number;
  todayAnalyzedCount: number;
  totalFittingCount: number;
  todayFittingCount: number;
  totalFittingPremiumCount: number;
  totalFittingVtonCount: number;
  totalEstimatedCostKrw: number;
}

/**
 * 2단계 추천가격 검색 시 수집된 참고 시세 출처 항목
 * - 중고거래 플랫폼 실거래가와 신품 정가 참고 출처를 구분해 셀러가 가격 근거를 즉시 확인할 수 있게 합니다.
 */
export interface PriceResearchSource {
  title: string;
  url: string;
  priceKrw?: number;
  marketplace?: string;
  isNewRetail?: boolean;
}

/**
 * 2단계 추천가격 검색(케어라벨 품번 + Google Cloud Vision 웹 탐지 + 검색 그라운딩) 통합 결과
 * - 판매 속도별 3단계 권장가(빠른판매가·적정시세가·프리미엄가)와 탐색 전략·출처를 상품에 영구 캐시합니다.
 */
export interface PriceResearchResult {
  quickSellPrice: number;
  marketPrice: number;
  premiumPrice: number;
  matchStrategy:
    | 'care_label_code'
    | 'cloud_vision_web'
    | 'hybrid_label_and_vision'
    | 'model_keyword_search';
  detectedStyleCode: string;
  visionBestGuess: string;
  usedVisionWebDetection: boolean;
  usedGoogleSearchGrounding: boolean;
  visionConfigured: boolean;
  retailReferencePrice?: number;
  depreciationApplied?: boolean;
  summary: string;
  sources: PriceResearchSource[];
  searchedAt: string;
}

export interface ProductItem {
  id: number;
  userId: number;
  username: string;
  productCode: string;
  /** 마켓 상품명 끝 `(No-관리품번)` 자동 표기 여부 (미설정 시 true, false면 미표기) */
  includeCodeInTitle?: boolean;
  seqNum: number;
  analysisStatus: AnalysisStatus;
  analysisError?: string;
  status: ProductStatus;
  gender: string;
  targetGroup: TargetGroup;
  color: string;
  material: string;
  brand: string;
  /** 케어라벨에서 추출하거나 셀러가 직접 입력한 품번/모델코드 (2단계 시세 검색의 1차 키) */
  styleCode: string;
  authenticity: string;
  category: string;
  productName: string;
  size: string;
  realSize: string; // 예: "58,72" (가슴/허리단면, 총장) 또는 "270" (신발)
  condition: string;
  defect: string;
  originalPrice: number;
  salePrice: number;
  shortDescription: string;
  marketDescription: string;
  snsCaption: string;
  hashtags: string;
  style: string;
  season: string;
  nameEN: string;
  nameTH: string;
  descEN: string;
  descTH: string;
  images: ProductImageItem[];
  thumbnailUrl: string;
  /** 상품별 AI 모델 착샷 생성·적용 이력 (최신순, 마켓 업로드용 images와 분리 보관) */
  fittingHistory?: ProductFittingHistoryItem[];
  /** 캐시된 2단계 추천가격 검색 결과 (재검색 전까지 DB에 영구 보관) */
  priceResearch?: PriceResearchResult | null;
  gujeroStatus: '' | '등록완료' | '삭제됨' | '실패';
  naverProductNo: string;
  cafe24ProductNo: string;
  bunjangExportedAt: string;
  /** 4대 오픈마켓 오토 업로더(PC 헬퍼) 원장 PID (미등록 시 '', 삭제 완료 시 'd_...' 또는 '') */
  bunjangPid?: string;
  joongnaPid?: string;
  fruitsPid?: string;
  charanPid?: string;
  /** 채널별 업로드·상단업·순환 재업로드 시각 및 누적 횟수 메타 */
  marketMeta?: ProductMarketMeta;
  /** 저장된 사장님 맞춤 폴더 ID (null 또는 미설정 = 미분류) */
  folderId?: number | null;
  /** 폴더 이동 등으로 바뀌기 전 관리품번 이력 (옛 품번 검색용, 최신 순) */
  codeHistory?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ShippingOrderItem {
  id: number;
  userId: number;
  productId: number;
  productCode: string;
  productName: string;
  thumbnailUrl: string;
  salePlatform: string;
  soldPrice: number;
  buyerName: string;
  buyerNickname: string;
  buyerPhone: string;
  buyerZonecode: string;
  buyerAddress: string;
  buyerAddressDetail: string;
  buyerMemo: string;
  courierProvider: CourierProvider;
  trackingNumber: string;
  shippingStatus: ShippingStatus;
  soldAt: string;
  shippedAt: string;
  /** 외부 오픈마켓 주문번호 (예: 네이버 스마트스토어 orderId) */
  externalOrderId?: string;
  /** 외부 오픈마켓 상품주문번호 — 중복 수집 방지 멱등키 (예: 네이버 productOrderId) */
  externalProductOrderId?: string;
  /** 외부 오픈마켓 원본 주문 상태 코드 (예: PAYED, DELIVERING, DELIVERED, CANCELED) */
  externalOrderStatus?: string;
  /** 외부 오픈마켓 발송처리 API 완료 시각 (ISO) */
  dispatchedToMarketAt?: string;
}

/**
 * 클라우드 고객 주소록 레코드
 * - 멀티채널 단골·재구매 고객의 연락처와 배송지를 PostgreSQL 및 로컬 JSON DB에 동일 규격으로 영구 보관합니다.
 */
export interface CustomerRecord {
  id: number;
  userId: number;
  nickname: string;
  channelHandle: string;
  realName: string;
  phone: string;
  zonecode: string;
  address: string;
  addressDetail: string;
  memo: string;
  createdAt: string;
  updatedAt: string;
}

export type ExternalPlatformKey = 'gujero' | 'naver_smartstore' | 'cafe24' | 'bunjang';

export interface SmartStoreAddressBookItem {
  addressBookNo: number;
  name: string;
  addressType: string;
  baseAddress: string;
  detailAddress?: string;
}

export interface SmartStoreBundleGroupItem {
  id: number;
  name: string;
  baseFee?: number;
  freeConditionAmount?: number;
}

export interface PlatformConnectionConfig {
  platform: ExternalPlatformKey;
  isEnabled: boolean;
  status: 'connected' | 'ready_for_api' | 'not_configured';
  credentials: {
    vendorId?: string;
    discountPercent?: number;
    clientId?: string;
    clientSecretMasked?: string;
    hasClientSecret?: boolean;
    /** 서버 DB 내부 전용 암호화 시크릿 (클라이언트 응답에서는 항상 제거됨) */
    clientSecretEnc?: string;
    mallId?: string;
    returnAddress?: string;
    shippingFee?: number;
    deliveryCompany?: string;
    returnDeliveryFee?: number;
    exchangeDeliveryFee?: number;
    releaseAddressNo?: number;
    returnAddressNo?: number;
    deliveryFeeBundleGroupId?: number;
    afterServiceTel?: string;
    afterServiceGuide?: string;
    naverShoppingRegistration?: boolean;
    storeChannelUrl?: string;
    /** 스마트스토어 3분 주기 주문·배송지 자동 수집 ON/OFF (미설정 시 true) */
    autoSyncOrders?: boolean;
    /** 스마트스토어 판매 감지 시 타 등록 마켓 자동 삭제 ON/OFF (미설정 시 true) */
    autoCleanupOtherMarketsOnSold?: boolean;
    /** 마지막 스마트스토어 주문 폴링 기준 시각 (ISO) */
    lastOrderSyncedAt?: string;
  };
  lastSyncedAt?: string;
}

/**
 * 네이버 스마트스토어 주문·배송지 자동 수집 및 타 마켓 교차정리 실행 결과 (프론트·백엔드 공용 응답 타입)
 */
export interface SmartStoreOrderSyncResult {
  success: boolean;
  syncedCount: number;
  newOrderCount: number;
  updatedOrderCount: number;
  soldProductCount: number;
  canceledCount: number;
  cleanedGujeroCount: number;
  queuedDeleteMarkets: AutoUploadMarket[];
  syncedAt: string;
  message: string;
  error?: string;
}

/**
 * 투트랙 AI 모델 착샷 엔진 구분
 * - standard_vton: 서버리스 GPU(Modal FASHN VTON v1.5) 기반 고속·저비용 착샷 (베이스 모델 뱅크 활용)
 * - premium_gemini: Gemini 멀티모달 기반 정밀 스타일링·실측 비례 착샷
 */
export type FittingTrack = 'standard_vton' | 'premium_gemini';

/**
 * 의류 부피감(실루엣) 등급
 * - 스탠다드 VTON 합성 시 베이스 모델의 착장 부피와 상품 두께감을 매칭해
 *   어깨선 무너짐이나 부자연스러운 팽창을 방지하기 위해 4단계로 구분합니다.
 */
export type GarmentVolumeTier = 'inner_light' | 'slim_outer' | 'mid_outer' | 'heavy_outer';

/**
 * 서버리스 VTON 워커 추론 레시피 프리셋
 * - 원단 디테일 보존, 드레이프 자연스러움, 행거/바닥컷 보정 등 촬영 특성에 맞는
 *   최적 추론 파라미터 조합을 명시적으로 선택하기 위함입니다.
 */
export type VtonRecipeKey =
  | 'balanced_flat'
  | 'ultra_detail_50'
  | 'soft_natural_drape'
  | 'slim_base_clean'
  | 'structured_hanger';

/**
 * AI 피팅 배경 키 (밴드어드민 정식 13종 + 구제핏 레거시 5종 하위 호환)
 * - 신규 스튜디오 UI는 밴드어드민 13종 정식 키를 직접 전달하고,
 *   구버전 클라이언트/저장 설정의 레거시 별칭도 컴파일·런타임 모두 깨지지 않게 유지합니다.
 */
export type FittingBackgroundKey =
  | 'home_mirror'
  | 'ai_recommend'
  | 'indoor_outdoor_random'
  | 'fitting_room'
  | 'cafe_lounge'
  | 'concrete_studio'
  | 'studio'
  | 'daylight'
  | 'seongsu_concrete'
  | 'hongdae_alley'
  | 'garosugil_wall'
  | 'hannam_terrace'
  | 'outdoor_random'
  | 'minimal_studio'
  | 'warm_wood'
  | 'street_daylight'
  | 'concrete_loft'
  | 'mirror_room';

/**
 * AI 피팅 코디 무드 키 (밴드어드민 정식 5종 + 구제핏 레거시 4종 하위 호환)
 */
export type FittingStylingMoodKey =
  | 'auto'
  | 'street_wide'
  | 'blokecore'
  | 'gorpcore_work'
  | 'modern_classic'
  | 'clean_minimal'
  | 'street_casual'
  | 'amekaji_vintage'
  | 'preppy_classic';

/** AI 피팅 촬영 구도 키 (3인칭 넥다운 스냅 vs 실내 거울 셀카) */
export type FittingFramingKey = 'neck_down' | 'mirror_selfie';

/** AI 피팅 3인칭 포즈 무드 키 (5종) */
export type FittingPoseStyleKey =
  | 'auto'
  | 'calm_lookbook'
  | 'candid_snap'
  | 'relaxed_pocket'
  | 'trendy_street';

/** AI 피팅 모델 인종/스킨톤 키 (4종) */
export type FittingEthnicityKey = 'korean' | 'east_asian' | 'caucasian' | 'black';

/** AI 피팅 모델 연령대 키 (2종) */
export type FittingAgeGroupKey = 'teen20s' | '20s30s';

export interface AiFittingOptions {
  /** 미지정 시 서버 기본 정책을 적용해 기존 클라이언트 호출과의 하위 호환을 유지합니다. */
  track?: FittingTrack;
  gender: '남성' | '여성' | '자동(상품성별)';
  heightCm: number;
  bodyType: 'level_1' | 'level_2' | 'level_3' | 'level_4' | 'level_5';
  backgroundTheme: FittingBackgroundKey;
  /** 밴드어드민 코어 직결 배경 키 (명시 시 backgroundTheme보다 우선 적용) */
  background?: FittingBackgroundKey;
  zipperState: 'auto' | 'closed' | 'open';
  stylingMood: FittingStylingMoodKey;
  /** 촬영 구도 (미지정 시 3인칭 neck_down 기본 적용) */
  framing?: FittingFramingKey;
  /** 포즈 무드 (미지정 시 auto 기본 적용) */
  poseStyle?: FittingPoseStyleKey;
  /** 모델 인종/피부톤 (미지정 시 korean 기본 적용) */
  ethnicity?: FittingEthnicityKey;
  /** 모델 연령대 (미지정 시 20s30s 기본 적용) */
  ageGroup?: FittingAgeGroupKey;
  /** 스탠다드 VTON에서 사용할 베이스 모델 아카이브 ID (개인 또는 공용 모델 뱅크) */
  baseModelId?: number;
  /** 스탠다드 VTON 추론 레시피 키 */
  vtonRecipe?: VtonRecipeKey;
}

/** AI 착샷 프리셋 큐레이션 상태 (대기 · 승인/자동공개 · 관리자 제외/거절 · 개인 전용) */
export type FittingPresetStatus = 'pending' | 'approved' | 'rejected' | 'personal';

/** AI 착샷 모델/프리셋 생성 출처 (생성 즉시 자동수집 · 대표적용 폴백 자동수집 · 수동 저장 · 테스트 시드) */
export type FittingPresetSourceType = 'auto_generated' | 'auto_applied' | 'manual' | 'seed';

/**
 * AI 착샷 생성 시 즉시 자동 수집되어 고객 프리셋 원클릭 복원 및 슈퍼관리자 사후 제외/일괄 관리에 활용되는 스튜디오 옵션 스냅샷
 */
export interface FittingPresetMetadata {
  gender: '남성' | '여성';
  heightCm: number;
  bodyType: AiFittingOptions['bodyType'];
  backgroundTheme: FittingBackgroundKey;
  bgLabel: string;
  framing: FittingFramingKey;
  stylingMood: FittingStylingMoodKey;
  poseStyle: FittingPoseStyleKey;
  zipperState: AiFittingOptions['zipperState'];
  ethnicity: FittingEthnicityKey;
  ageGroup: FittingAgeGroupKey;
  volumeTier: GarmentVolumeTier;
  category?: string;
  fitSummary?: string;
}

/**
 * AI 착샷 스튜디오 트랙 노출 롤아웃 설정 (app_settings.fitting_rollout)
 */
export interface FittingRolloutSettings {
  /** false(기본값)이면 일반 고객에게는 나노바나나(프리미엄 실사)만 오픈하고, 관리자는 테스트용으로 VTON 탭을 볼 수 있습니다. */
  standardVtonPublicEnabled: boolean;
}

export interface ArchivedFittingModel {
  id: number;
  userId: number;
  label: string;
  gender: string;
  heightCm: number;
  bodyType: string;
  volumeTier: GarmentVolumeTier;
  bgLabel: string;
  zipperState: 'closed' | 'open';
  isPublic: boolean;
  imageUrl: string;
  presetStatus?: FittingPresetStatus;
  sourceType?: FittingPresetSourceType;
  optionsMeta?: Partial<FittingPresetMetadata> | null;
  createdAt: string;
}

/**
 * 상품별 AI 모델 착샷 생성·적용 이력 항목
 * - 마켓 업로드용 `ProductItem.images`에는 현재 선택된 1번 대표 착샷 1장만 유지해 중복 업로드를 방지하고,
 *   생성·적용된 모든 착샷 컷은 이 이력 배열에 영구 보관해 언제든 비교·대표 전환·개별 삭제할 수 있게 합니다.
 */
export interface ProductFittingHistoryItem {
  id: string;
  imageUrl: string;
  track: FittingTrack;
  label: string;
  appliedFitSummary?: string;
  appliedBgLabel?: string;
  modelUsed?: string;
  elapsedMs?: number;
  creditCost?: number;
  volumeTier?: GarmentVolumeTier;
  optionsMeta?: Partial<FittingPresetMetadata> | null;
  createdAt: string;
}

/**
 * 착샷 스튜디오 초기 로드 시 엔진 가용성·트랙별 크레딧·모델 뱅크 현황을
 * 단일 응답으로 내려주어 프론트엔드 UI 분기를 일관되게 처리하기 위한 공유 타입입니다.
 */
export interface FittingStatusResponse {
  success: boolean;
  vtonConfigured: boolean;
  geminiConfigured: boolean;
  credits: {
    standard: number;
    premium: number;
  };
  archiveCounts: {
    mine: number;
    publicBank: number;
    total: number;
  };
  userRole: UserRole;
  fittingCredits: number;
  standardVtonVisible?: boolean;
  standardVtonPublicEnabled?: boolean;
  approvedPresetCount?: number;
}

// ============================================================================
// 4대 오픈마켓 오토 업로더 & PC 헬퍼 연동 공유 스키마
// ============================================================================

export type AutoUploadMarket = 'bunjang' | 'joongna' | 'fruits' | 'charan';
export type AutoUploadAction = 'upload' | 'bump' | 'delete' | 'update_price';
export type FruitsUploadMode = 'web' | 'ldplayer';

export interface NormalizedMarketPayload {
  productId: number;
  seqNum: number;
  /** 중복방지 원장 슬롯 키 (예: "prod_12") */
  slotKey: string;
  /** 사용자가 직접 지정한 관리품번 (미입력 시 '') */
  warehouseCode: string;
  /** 번장·중고나라·후르츠 웹 제목 접미어용 코드 (includeCodeInTitle !== false && warehouseCode ? warehouseCode : '') */
  titleCode: string;
  /** 차란·후르츠 앱(LDPlayer main.exe) 전용 필수 검증 코드 (warehouseCode || String(seqNum)) */
  appRequiredCode: string;
  /** 순수 원본 상품명 ((No-...) 제거본) */
  baseTitle: string;
  /** 마켓별 최종 기입 제목 (번장 40자, 중고나라 40자, 후르츠 50자, 차란 50자 규격 반영) */
  titlesByMarket: Record<AutoUploadMarket, string>;
  price: number;
  brand: string;
  category: string;
  categoriesSplit: string[];
  /** 마켓 매퍼 호환 성별 ('여성' | '남성') 및 원본 타겟군 */
  gender: '여성' | '남성';
  targetGroup: TargetGroup;
  size: string;
  realSize: string;
  color: string;
  material: string;
  styleCode: string;
  /** 구제핏 원본 상태값 ('새상품' | '사용감 없음' | '사용감 적음' | '사용감 많음') */
  condition: string;
  /** 마켓별 정규화 상태 라벨 */
  conditionsByMarket: {
    bunjang: '새상품(미사용)' | '사용감 없음' | '사용감 적음' | '사용감 많음';
    joongna: '새상품' | '중고';
    fruits: '새상품' | '아주 좋은 상태' | '약간의 사용감' | '사용감 있음';
    charan: string;
  };
  description: string;
  hashtags: string;
  /** R2 공개 이미지 URL 배열 (product.images 순서 100% 보존: 1번 모델착샷/누끼 -> 원본 -> 디테일컷) */
  imageUrls: string[];
  existingPids: {
    bunjangPid: string;
    joongnaPid: string;
    fruitsPid: string;
    charanPid: string;
  };
}

export interface PcHelperMarketSessionState {
  bunjang: 'logged_in' | 'logged_out' | 'unknown';
  joongna: 'logged_in' | 'logged_out' | 'unknown';
  fruits: 'logged_in' | 'logged_out' | 'unknown';
  charan: 'ready' | 'ldplayer_off' | 'unknown';
}

export interface PcHelperJobItemResult {
  productId: number;
  seqNum: number;
  warehouseCode: string;
  productName: string;
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped';
  pid?: string;
  error?: string;
  updatedAt: string;
}

export interface PcHelperJob {
  id: number;
  userId: number;
  market: AutoUploadMarket;
  action: AutoUploadAction;
  fruitsMode?: FruitsUploadMode;
  /** 순환(삭제→재업로드) 1단계 삭제 작업 완료 시 자동 후속 업로드 큐 생성 여부 */
  followUpAction?: '' | 'upload';
  /** 순환(삭제→재업로드)의 2단계 후속 재업로드 작업 여부 (완료 시 rotated 이벤트 기록용) */
  isRotationFollowUp?: boolean;
  status: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';
  items: PcHelperJobItemResult[];
  payloads: NormalizedMarketPayload[];
  logs: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PcHelperStatusResponse {
  success: boolean;
  connected: boolean;
  lastHeartbeatAt: string;
  helperVersion: string;
  pcName: string;
  sessions: PcHelperMarketSessionState;
  downloadUrl: string;
  installerVersion: string;
  activeJobs: PcHelperJob[];
}

// ============================================================================
// 멀티마켓 일괄 작업 · 판매완료 교차정리 · 매일 상단업 / 미판매 순환 자동화 스키마
// ============================================================================

export type WorkspaceChannelKey = 'gujero' | 'smartstore' | AutoUploadMarket;
export type AutoUploadBatchAction = AutoUploadAction | 'rotate';

export interface ProductMarketMeta {
  /** 채널별 최근 업로드(또는 순환 재업로드) 시각 (ISO string) */
  uploadedAt?: Partial<Record<WorkspaceChannelKey, string>>;
  /** 4대 마켓별 최근 상단업(끌어올리기) 시각 (ISO string) */
  bumpedAt?: Partial<Record<AutoUploadMarket, string>>;
  /** 채널별 누적 순환(삭제→재업로드) 횟수 */
  rotatedCount?: Partial<Record<WorkspaceChannelKey, number>>;
}

export interface DailyBumpScheduleConfig {
  enabled: boolean;
  /** 한국 표준시 HH:MM (예: "10:00") */
  timeKst: string;
  markets: AutoUploadMarket[];
  /** 1일 1회 최대 상단업 건수 (1~50, 기본 10) */
  maxItemsPerRun: number;
  fruitsMode: FruitsUploadMode;
  /** 중복 실행 방지용 최근 실행 KST 날짜 (YYYY-MM-DD) */
  lastRunDateKst?: string;
  /** 최근 실행 결과 요약 문자열 */
  lastRunSummary?: string;
}

export interface StaleRotationScheduleConfig {
  enabled: boolean;
  /** 업로드 후 미판매 경과 일수 기준 (1~180일, 기본 14일) */
  staleDays: number;
  /** 한국 표준시 HH:MM (예: "11:00") */
  timeKst: string;
  markets: WorkspaceChannelKey[];
  /** 1일 1회 최대 순환 건수 (1~30, 기본 5 — 계정 제재 방지) */
  maxItemsPerRun: number;
  fruitsMode: FruitsUploadMode;
  lastRunDateKst?: string;
  lastRunSummary?: string;
}

export interface MarketAutomationConfig {
  dailyBump: DailyBumpScheduleConfig;
  staleRotation: StaleRotationScheduleConfig;
  /** PC 헬퍼 온라인일 때만 4대 마켓 예약 발동 (기본 true — 오프라인 시 연결 즉시 1회 지연 실행) */
  requireHelperOnline: boolean;
}

export const DEFAULT_MARKET_AUTOMATION_CONFIG: MarketAutomationConfig = {
  dailyBump: {
    enabled: false,
    timeKst: '10:00',
    markets: ['bunjang', 'joongna', 'fruits', 'charan'],
    maxItemsPerRun: 10,
    fruitsMode: 'web',
    lastRunDateKst: '',
    lastRunSummary: '',
  },
  staleRotation: {
    enabled: false,
    staleDays: 14,
    timeKst: '11:00',
    markets: ['bunjang', 'joongna', 'fruits', 'charan'],
    maxItemsPerRun: 5,
    fruitsMode: 'web',
    lastRunDateKst: '',
    lastRunSummary: '',
  },
  requireHelperOnline: true,
};

const KST_HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const VALID_AUTO_UPLOAD_MARKETS: ReadonlySet<string> = new Set<AutoUploadMarket>([
  'bunjang',
  'joongna',
  'fruits',
  'charan',
]);
const VALID_WORKSPACE_CHANNELS: ReadonlySet<string> = new Set<WorkspaceChannelKey>([
  'gujero',
  'smartstore',
  'bunjang',
  'joongna',
  'fruits',
  'charan',
]);

function clampAutomationInt(val: unknown, min: number, max: number, fallback: number): number {
  if (val === undefined || val === null || val === '') return fallback;
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function normalizeKstTime(val: unknown, fallback: string): string {
  const trimmed = String(val ?? '').trim();
  return KST_HHMM_REGEX.test(trimmed) ? trimmed : fallback;
}

function filterUniqueMarkets<T extends string>(
  input: unknown,
  validSet: ReadonlySet<string>,
  fallback: readonly T[]
): T[] {
  if (!Array.isArray(input)) {
    return [...fallback];
  }
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of input) {
    const key = String(item ?? '').trim();
    if (validSet.has(key) && !seen.has(key)) {
      seen.add(key);
      result.push(key as T);
    }
  }
  return result;
}

/**
 * DB 저장·API 입출력·프론트 폼 상태가 단일 기준(Single Source of Truth)을 공유하도록
 * 멀티마켓 자동화 예약 설정을 안전하게 정규화·클램핑합니다.
 */
export function normalizeMarketAutomationConfig(
  raw?: Partial<{
    dailyBump: Partial<DailyBumpScheduleConfig> | null;
    staleRotation: Partial<StaleRotationScheduleConfig> | null;
    requireHelperOnline: boolean;
  }> | null
): MarketAutomationConfig {
  const rawDaily =
    raw?.dailyBump && typeof raw.dailyBump === 'object' ? raw.dailyBump : undefined;
  const rawStale =
    raw?.staleRotation && typeof raw.staleRotation === 'object' ? raw.staleRotation : undefined;

  return {
    dailyBump: {
      enabled: Boolean(rawDaily?.enabled),
      timeKst: normalizeKstTime(
        rawDaily?.timeKst,
        DEFAULT_MARKET_AUTOMATION_CONFIG.dailyBump.timeKst
      ),
      markets: filterUniqueMarkets<AutoUploadMarket>(
        rawDaily?.markets,
        VALID_AUTO_UPLOAD_MARKETS,
        DEFAULT_MARKET_AUTOMATION_CONFIG.dailyBump.markets
      ),
      maxItemsPerRun: clampAutomationInt(
        rawDaily?.maxItemsPerRun,
        1,
        50,
        DEFAULT_MARKET_AUTOMATION_CONFIG.dailyBump.maxItemsPerRun
      ),
      fruitsMode: rawDaily?.fruitsMode === 'ldplayer' ? 'ldplayer' : 'web',
      lastRunDateKst:
        typeof rawDaily?.lastRunDateKst === 'string'
          ? rawDaily.lastRunDateKst.trim().slice(0, 20)
          : '',
      lastRunSummary:
        typeof rawDaily?.lastRunSummary === 'string'
          ? rawDaily.lastRunSummary.trim().slice(0, 500)
          : '',
    },
    staleRotation: {
      enabled: Boolean(rawStale?.enabled),
      staleDays: clampAutomationInt(
        rawStale?.staleDays,
        1,
        180,
        DEFAULT_MARKET_AUTOMATION_CONFIG.staleRotation.staleDays
      ),
      timeKst: normalizeKstTime(
        rawStale?.timeKst,
        DEFAULT_MARKET_AUTOMATION_CONFIG.staleRotation.timeKst
      ),
      markets: filterUniqueMarkets<WorkspaceChannelKey>(
        rawStale?.markets,
        VALID_WORKSPACE_CHANNELS,
        DEFAULT_MARKET_AUTOMATION_CONFIG.staleRotation.markets
      ),
      maxItemsPerRun: clampAutomationInt(
        rawStale?.maxItemsPerRun,
        1,
        30,
        DEFAULT_MARKET_AUTOMATION_CONFIG.staleRotation.maxItemsPerRun
      ),
      fruitsMode: rawStale?.fruitsMode === 'ldplayer' ? 'ldplayer' : 'web',
      lastRunDateKst:
        typeof rawStale?.lastRunDateKst === 'string'
          ? rawStale.lastRunDateKst.trim().slice(0, 20)
          : '',
      lastRunSummary:
        typeof rawStale?.lastRunSummary === 'string'
          ? rawStale.lastRunSummary.trim().slice(0, 500)
          : '',
    },
    requireHelperOnline: raw?.requireHelperOnline !== false,
  };
}
