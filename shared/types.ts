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
export type ShippingStatus = 'pending' | 'shipped';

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
  isSuspended: boolean;
  createdAt: string;
}

export interface ProductItem {
  id: number;
  userId: number;
  username: string;
  productCode: string;
  seqNum: number;
  analysisStatus: AnalysisStatus;
  analysisError?: string;
  status: ProductStatus;
  gender: string;
  targetGroup: TargetGroup;
  color: string;
  material: string;
  brand: string;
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
  gujeroStatus: '' | '등록완료' | '삭제됨' | '실패';
  naverProductNo: string;
  cafe24ProductNo: string;
  bunjangExportedAt: string;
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
}

export type ExternalPlatformKey = 'gujero' | 'naver_smartstore' | 'cafe24' | 'bunjang';

export interface PlatformConnectionConfig {
  platform: ExternalPlatformKey;
  isEnabled: boolean;
  status: 'connected' | 'ready_for_api' | 'not_configured';
  credentials: {
    vendorId?: string;
    discountPercent?: number;
    clientId?: string;
    clientSecretMasked?: string;
    mallId?: string;
    returnAddress?: string;
    shippingFee?: number;
  };
  lastSyncedAt?: string;
}

export interface AiFittingOptions {
  gender: '남성' | '여성' | '자동(상품성별)';
  heightCm: number;
  bodyType: 'level_1' | 'level_2' | 'level_3' | 'level_4' | 'level_5';
  backgroundTheme: 'minimal_studio' | 'warm_wood' | 'street_daylight' | 'concrete_loft' | 'mirror_room';
  zipperState: 'auto' | 'closed' | 'open';
  stylingMood: 'auto' | 'clean_minimal' | 'street_casual' | 'amekaji_vintage' | 'preppy_classic';
}

export interface ArchivedFittingModel {
  id: number;
  userId: number;
  label: string;
  gender: string;
  heightCm: number;
  bodyType: string;
  imageUrl: string;
  createdAt: string;
}
