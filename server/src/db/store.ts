import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import { hasPostgresConfig, queryPg } from './pool.js';
import {
  getProtectedSuperAdminUsernames,
  initPostgresSchema,
  isProtectedSuperAdminUsername,
} from './schema.js';
import {
  INITIAL_FREE_ANALYSIS_CREDITS,
  INITIAL_FREE_FITTING_CREDITS,
  normalizeMarketAutomationConfig,
  type AdminUserRow,
  type AdminUsersSummary,
  type AdminUserUsageStats,
  type ArchivedFittingModel,
  type AutoUploadAction,
  type AutoUploadMarket,
  type CourierProvider,
  type CustomerRecord,
  type ExternalPlatformKey,
  type FittingPresetMetadata,
  type FittingPresetSourceType,
  type FittingPresetStatus,
  type FittingRolloutSettings,
  type FittingTrack,
  type FruitsUploadMode,
  type GarmentVolumeTier,
  type MarketAutomationConfig,
  type NormalizedMarketPayload,
  type PcHelperJob,
  type PcHelperJobItemResult,
  type PlatformConnectionConfig,
  type PriceResearchResult,
  type ProductFittingHistoryItem,
  type ProductFolder,
  type ProductCodeSettings,
  type FolderDeleteMode,
  type FolderMoveCodeMode,
  type FolderTreeResponse,
  type ProductImageItem,
  type ProductItem,
  type ProductMarketMeta,
  type ShippingOrderItem,
  type ShippingStatus,
  type UserProfile,
  type WorkspaceChannelKey,
} from '../../../shared/types.js';
import {
  MAX_SERIAL_NUMBER,
  buildFolderCodePrefix,
  buildFolderPath,
  collectDescendantFolderIds,
  formatAutoProductCode,
  getFolderDepth,
  MAX_FOLDER_DEPTH,
  MAX_FOLDER_NAME_LENGTH,
  normalizeProductCodeSettings,
  sanitizeFolderCode,
  sanitizeFolderName,
  sanitizeSerialNumber,
  validateFolderMove,
} from '../../../shared/productCodeRules.js';

export { getProtectedSuperAdminUsernames, isProtectedSuperAdminUsername };

/**
 * [server/src/db/store.ts]
 * PostgreSQL(프로덕션) & 로컬 JSON 영구 DB(무설정 개발용) 듀얼 데이터 저장소
 *
 * 왜 듀얼 어댑터 구조로 작성했는가:
 * 1) Railway 배포 시에는 DATABASE_URL만 넣으면 100% PostgreSQL(트랜잭션·인덱스 완비)로 동작합니다.
 * 2) 로컬 PC에서 PostgreSQL을 별도 설치하지 않은 상태에서도 `npm run dev` 즉시 회원가입·AI분석·엑셀출력·배송관리가
 *    완벽히 구동되고 재시작 시에도 데이터가 보존되도록 `data/gujefit_local_db.json` 폴백을 지원합니다.
 */

export interface StoredUserRecord extends UserProfile {
  passwordHash: string;
  kakaoId?: string;
  pcHelperPairToken?: string;
}

export interface CreditLogRecord {
  id: number;
  userId: number;
  creditType: 'analysis' | 'fitting';
  delta: number;
  balanceAfter: number;
  reason: string;
  createdAt: string;
}

export interface TokenUsageRecord {
  id: number;
  userId: number;
  username: string;
  feature: string;
  modelName: string;
  inputTokens: number;
  outputTokens: number;
  createdAt: string;
}

/**
 * 외부 오픈마켓(네이버 스마트스토어 등) 주문·배송지 자동 수집 멱등 업서트 입력 타입
 */
export interface UpsertExternalShippingOrderInput {
  productId: number;
  productCode: string;
  productName: string;
  thumbnailUrl: string;
  salePlatform: string;
  soldPrice: number;
  buyerName: string;
  buyerNickname?: string;
  buyerPhone: string;
  buyerZonecode: string;
  buyerAddress: string;
  buyerAddressDetail: string;
  buyerMemo: string;
  courierProvider?: CourierProvider;
  trackingNumber?: string;
  shippingStatus: ShippingStatus;
  soldAt?: string;
  shippedAt?: string;
  externalOrderId: string;
  externalProductOrderId: string;
  externalOrderStatus: string;
  dispatchedToMarketAt?: string;
}

interface LocalDbFileShape {
  seq: {
    user: number;
    product: number;
    order: number;
    customer: number;
    archive: number;
    creditLog: number;
    tokenLog: number;
    pcHelperJob: number;
    folder: number;
  };
  users: StoredUserRecord[];
  creditLogs: CreditLogRecord[];
  products: ProductItem[];
  orders: ShippingOrderItem[];
  customers: CustomerRecord[];
  platformConnections: Array<{ userId: number } & PlatformConnectionConfig>;
  modelArchives: ArchivedFittingModel[];
  tokenLogs: TokenUsageRecord[];
  pcHelperJobs: PcHelperJob[];
  folders: ProductFolder[];
  appSettings: Record<string, unknown>;
}

// 고객별 카탈로그 변경 타임스탬프 (Railway Egress 80% 절감용 조건부 폴링 기준값)
const catalogUpdatedMap = new Map<number, number>();
export function markUserCatalogUpdated(userId: number): void {
  catalogUpdatedMap.set(userId, Date.now());
}
export function getUserCatalogUpdatedAt(userId: number): number {
  return catalogUpdatedMap.get(userId) || 1;
}

const LOCAL_DB_DIR = path.resolve(process.cwd(), 'data');
const LOCAL_DB_PATH = path.join(LOCAL_DB_DIR, 'gujefit_local_db.json');

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const UNIT_COST_ANALYSIS_KRW = 3;
const UNIT_COST_FITTING_PREMIUM_KRW = 95;
const UNIT_COST_FITTING_VTON_KRW = 12;
const UNIT_COST_FITTING_LEGACY_KRW = 80;

/**
 * 한국 표준시(KST, UTC+9) 기준 오늘 자정(00:00:00)의 UTC epoch 밀리초를 계산합니다.
 * - 로컬 PC(KST)와 Railway 프로덕션 컨테이너(UTC)의 OS 타임존 차이로 오늘 집계가 어긋나는 문제를 방지합니다.
 */
function getKstTodayStartMs(): number {
  const kstNow = new Date(Date.now() + KST_OFFSET_MS);
  return Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate()) - KST_OFFSET_MS;
}

interface RawTokenUsageAgg {
  analysisTodayCount: number;
  fittingTodayCount: number;
  fittingPremiumCount: number;
  fittingVtonCount: number;
}

function buildAdminUserUsageStats(
  user: UserProfile,
  agg?: RawTokenUsageAgg
): AdminUserUsageStats {
  const analysisTodayCount = Math.max(0, Number(agg?.analysisTodayCount || 0));
  const fittingTodayCount = Math.max(0, Number(agg?.fittingTodayCount || 0));
  const fittingPremiumCount = Math.max(0, Number(agg?.fittingPremiumCount || 0));
  const fittingVtonCount = Math.max(0, Number(agg?.fittingVtonCount || 0));

  const totalAnalyzed = Math.max(0, Number(user.totalAnalyzedCount || 0));
  const totalFitting = Math.max(0, Number(user.totalFittingCount || 0));
  // 트랙별 토큰 로그가 도입되기 전 누적된 착샷 차분 건수는 평균 원가(80원)로 보정해 원가 누락을 막습니다.
  const legacyFittingDiff = Math.max(0, totalFitting - (fittingPremiumCount + fittingVtonCount));

  const estimatedCostKrw =
    totalAnalyzed * UNIT_COST_ANALYSIS_KRW +
    fittingPremiumCount * UNIT_COST_FITTING_PREMIUM_KRW +
    fittingVtonCount * UNIT_COST_FITTING_VTON_KRW +
    legacyFittingDiff * UNIT_COST_FITTING_LEGACY_KRW;

  return {
    analysisTodayCount,
    fittingTodayCount,
    fittingPremiumCount,
    fittingVtonCount,
    estimatedCostKrw,
  };
}

function summarizeAdminUserRows(rows: AdminUserRow[]): AdminUsersSummary {
  const summary: AdminUsersSummary = {
    totalUsers: rows.length,
    activeUsers: 0,
    suspendedUsers: 0,
    adminUsers: 0,
    totalAnalyzedCount: 0,
    todayAnalyzedCount: 0,
    totalFittingCount: 0,
    todayFittingCount: 0,
    totalFittingPremiumCount: 0,
    totalFittingVtonCount: 0,
    totalEstimatedCostKrw: 0,
  };

  for (const row of rows) {
    if (row.isSuspended) summary.suspendedUsers += 1;
    else summary.activeUsers += 1;
    if (row.role === 'admin') summary.adminUsers += 1;

    summary.totalAnalyzedCount += Math.max(0, Number(row.totalAnalyzedCount || 0));
    summary.todayAnalyzedCount += row.usageStats.analysisTodayCount;
    summary.totalFittingCount += Math.max(0, Number(row.totalFittingCount || 0));
    summary.todayFittingCount += row.usageStats.fittingTodayCount;
    summary.totalFittingPremiumCount += row.usageStats.fittingPremiumCount;
    summary.totalFittingVtonCount += row.usageStats.fittingVtonCount;
    summary.totalEstimatedCostKrw += row.usageStats.estimatedCostKrw;
  }

  return summary;
}

let localDbMemory: LocalDbFileShape | null = null;

/**
 * 로컬 JSON DB에 존재하는 보호 대상 슈퍼관리자 아이디(`youini07` 등)를
 * PostgreSQL initPostgresSchema()와 100% 동일한 기준으로 자동 승격합니다.
 */
function promoteProtectedSuperAdminsInLocalDb(db: LocalDbFileShape): boolean {
  let changed = false;
  for (const u of db.users) {
    if (
      isProtectedSuperAdminUsername(u.username) ||
      String(u.kakaoId || '').trim() === '5126425441'
    ) {
      const nextAnalysis = Math.max(Number(u.analysisCredits || 0), 99999);
      const nextFitting = Math.max(Number(u.fittingCredits || 0), 99999);
      if (
        u.role !== 'admin' ||
        u.planTier !== 'pro' ||
        u.isSuspended !== false ||
        u.analysisCredits !== nextAnalysis ||
        u.fittingCredits !== nextFitting
      ) {
        u.role = 'admin';
        u.planTier = 'pro';
        u.isSuspended = false;
        u.analysisCredits = nextAnalysis;
        u.fittingCredits = nextFitting;
        changed = true;
      }
    }
  }
  if (changed) {
    persistLocalDb();
  }
  return changed;
}

function ensureLocalDbLoaded(): LocalDbFileShape {
  if (localDbMemory) return localDbMemory;
  if (!fs.existsSync(LOCAL_DB_DIR)) {
    fs.mkdirSync(LOCAL_DB_DIR, { recursive: true });
  }
  if (fs.existsSync(LOCAL_DB_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_DB_PATH, 'utf8')) as LocalDbFileShape;
      if (!parsed.seq || typeof parsed.seq !== 'object') {
        parsed.seq = {
          user: 0,
          product: 0,
          order: 0,
          customer: 0,
          archive: 0,
          creditLog: 0,
          tokenLog: 0,
          pcHelperJob: 0,
          folder: 0,
        };
      }
      if (!Array.isArray(parsed.creditLogs)) parsed.creditLogs = [];
      if (!Array.isArray(parsed.tokenLogs)) parsed.tokenLogs = [];
      if (!Array.isArray(parsed.orders)) parsed.orders = [];
      if (!Array.isArray(parsed.customers)) parsed.customers = [];
      if (!Array.isArray(parsed.modelArchives)) parsed.modelArchives = [];
      if (!Array.isArray(parsed.pcHelperJobs)) parsed.pcHelperJobs = [];
      // 커스텀 폴더 도입 전 로컬 JSON 파일에는 folders 배열이 없으므로 빈 배열로 보정하고, 레코드도 안전 정규화합니다.
      parsed.folders = Array.isArray(parsed.folders)
        ? parsed.folders
            .filter((f) => f && Number.isInteger(Number(f.id)) && Number(f.id) > 0)
            .map((f) => normalizeLocalFolder(f))
        : [];
      if (
        !parsed.appSettings ||
        typeof parsed.appSettings !== 'object' ||
        Array.isArray(parsed.appSettings)
      ) {
        parsed.appSettings = {};
      }
      // 구버전 로컬 JSON 파일에 customers / pcHelperJobs 시퀀스가 누락되어 있어도 무중단 자동 보정합니다.
      if (typeof parsed.seq.customer !== 'number' || !Number.isFinite(parsed.seq.customer)) {
        parsed.seq.customer = parsed.customers.reduce(
          (acc, c) => Math.max(acc, Number(c?.id || 0)),
          0
        );
      }
      if (typeof parsed.seq.pcHelperJob !== 'number' || !Number.isFinite(parsed.seq.pcHelperJob)) {
        parsed.seq.pcHelperJob = parsed.pcHelperJobs.reduce(
          (acc, j) => Math.max(acc, Number(j?.id || 0)),
          0
        );
      }
      if (typeof parsed.seq.folder !== 'number' || !Number.isFinite(parsed.seq.folder)) {
        parsed.seq.folder = parsed.folders.reduce((acc, f) => Math.max(acc, Number(f?.id || 0)), 0);
      }
      if (Array.isArray(parsed.users)) {
        for (const u of parsed.users) {
          if (typeof u.kakaoId !== 'string') u.kakaoId = '';
          if (typeof u.pcHelperPairToken !== 'string') u.pcHelperPairToken = '';
          u.automationConfig = parseAutomationConfigJson(u.automationConfig);
          u.activeFolderId = parseNullableFolderId(u.activeFolderId);
          u.productCodeSettings = normalizeProductCodeSettings(u.productCodeSettings);
        }
      }
      // 구버전 로컬 JSON 상품 레코드에 신규 필드(styleCode·priceResearch·includeCodeInTitle·4대 마켓 PID·marketMeta·fittingHistory)가 없어도 안전하게 보정합니다.
      if (Array.isArray(parsed.products)) {
        for (const p of parsed.products) {
          if (typeof p.styleCode !== 'string') p.styleCode = '';
          if (p.priceResearch === undefined) p.priceResearch = null;
          if (typeof p.includeCodeInTitle !== 'boolean') p.includeCodeInTitle = true;
          if (typeof p.bunjangPid !== 'string') p.bunjangPid = '';
          if (typeof p.joongnaPid !== 'string') p.joongnaPid = '';
          if (typeof p.fruitsPid !== 'string') p.fruitsPid = '';
          if (typeof p.charanPid !== 'string') p.charanPid = '';
          p.marketMeta = parseProductMarketMeta(p.marketMeta);
          p.fittingHistory = parseProductFittingHistory(p.fittingHistory);
          // 기존 상품은 미분류(null)로 두고, 관리품번(productCode)은 절대 바꾸지 않습니다.
          p.folderId = parseNullableFolderId(p.folderId);
          p.codeHistory = parseCodeHistory(p.codeHistory);
        }
      }
      if (Array.isArray(parsed.pcHelperJobs)) {
        for (const j of parsed.pcHelperJobs) {
          if (j.followUpAction !== 'upload') j.followUpAction = '';
          if (typeof j.isRotationFollowUp !== 'boolean') j.isRotationFollowUp = false;
        }
      }
      if (Array.isArray(parsed.modelArchives)) {
        parsed.modelArchives = parsed.modelArchives.map((a) => normalizeLocalModelArchive(a));
      }
      // 구버전 로컬 JSON 배송 주문 레코드에 외부 오픈마켓 연동 신규 필드가 누락되어 있어도 PG와 동일 규격으로 보정합니다.
      if (Array.isArray(parsed.orders)) {
        parsed.orders = parsed.orders.map((o) => normalizeLocalOrder(o));
      }
      localDbMemory = parsed;
      promoteProtectedSuperAdminsInLocalDb(localDbMemory);
      return localDbMemory;
    } catch (err) {
      console.warn('[LocalDB] 기존 파일 파싱 경고, 초기 구조를 복구합니다:', err);
    }
  }

  const adminPwHash = bcrypt.hashSync(process.env.ADMIN_PASSWORD || 'admin1234!', 10);
  const nowIso = new Date().toISOString();
  localDbMemory = {
    seq: {
      user: 1,
      product: 0,
      order: 0,
      customer: 0,
      archive: 0,
      creditLog: 0,
      tokenLog: 0,
      pcHelperJob: 0,
      folder: 0,
    },
    users: [
      {
        id: 1,
        username: (process.env.ADMIN_USERNAME || 'admin').trim(),
        email: (process.env.ADMIN_EMAIL || 'admin@gujefit.com').trim(),
        passwordHash: adminPwHash,
        shopName: '구제핏 마스터 스토어',
        role: 'admin',
        planTier: 'pro',
        analysisCredits: 99999,
        fittingCredits: 99999,
        totalAnalyzedCount: 0,
        totalFittingCount: 0,
        gujeroVendorId: '',
        gujeroDiscountPercent: 0,
        customAnalysisPrompt: '',
        customCodeRule: '',
        marketFooterText: '',
        kakaoId: '',
        pcHelperPairToken: '',
        automationConfig: normalizeMarketAutomationConfig(null),
        isSuspended: false,
        createdAt: nowIso,
      },
    ],
    creditLogs: [],
    products: [],
    orders: [],
    customers: [],
    platformConnections: [],
    modelArchives: [],
    tokenLogs: [],
    pcHelperJobs: [],
    folders: [],
    appSettings: {},
  };
  persistLocalDb();
  return localDbMemory;
}

function persistLocalDb(): void {
  if (!localDbMemory) return;
  if (!fs.existsSync(LOCAL_DB_DIR)) {
    fs.mkdirSync(LOCAL_DB_DIR, { recursive: true });
  }
  const tmpPath = `${LOCAL_DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(localDbMemory, null, 2), 'utf8');
  fs.renameSync(tmpPath, LOCAL_DB_PATH);
}

const VALID_WORKSPACE_CHANNELS = new Set<WorkspaceChannelKey>([
  'gujero',
  'smartstore',
  'bunjang',
  'joongna',
  'fruits',
  'charan',
]);

const VALID_AUTO_UPLOAD_MARKETS = new Set<AutoUploadMarket>([
  'bunjang',
  'joongna',
  'fruits',
  'charan',
]);

/**
 * PostgreSQL `automation_config_json` 문자열 또는 로컬 JSON 객체를 안전하게 정규화된 MarketAutomationConfig로 복원합니다.
 */
function parseAutomationConfigJson(raw: unknown): MarketAutomationConfig {
  if (!raw) return normalizeMarketAutomationConfig(null);
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return normalizeMarketAutomationConfig(raw as Partial<MarketAutomationConfig>);
  }
  const text = String(raw).trim();
  if (!text) return normalizeMarketAutomationConfig(null);
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return normalizeMarketAutomationConfig(parsed as Partial<MarketAutomationConfig>);
    }
    return normalizeMarketAutomationConfig(null);
  } catch {
    return normalizeMarketAutomationConfig(null);
  }
}

/**
 * PostgreSQL `market_meta_json` 문자열 또는 로컬 JSON 객체를 안전하게 ProductMarketMeta로 복원합니다.
 * - 손상된 JSON이나 비정상 키가 들어와도 상품 목록 조회가 실패하지 않도록 방어합니다.
 */
function parseProductMarketMeta(raw: unknown): ProductMarketMeta {
  let source: Record<string, any> | null = null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    source = raw as Record<string, any>;
  } else if (typeof raw === 'string') {
    const text = raw.trim();
    if (text) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          source = parsed as Record<string, any>;
        }
      } catch {
        source = null;
      }
    }
  }
  if (!source) return {};

  const result: ProductMarketMeta = {};

  if (source.uploadedAt && typeof source.uploadedAt === 'object' && !Array.isArray(source.uploadedAt)) {
    const uploadedAt: Partial<Record<WorkspaceChannelKey, string>> = {};
    for (const [k, v] of Object.entries(source.uploadedAt)) {
      if (VALID_WORKSPACE_CHANNELS.has(k as WorkspaceChannelKey) && typeof v === 'string' && v.trim()) {
        uploadedAt[k as WorkspaceChannelKey] = v.trim();
      }
    }
    if (Object.keys(uploadedAt).length > 0) {
      result.uploadedAt = uploadedAt;
    }
  }

  if (source.bumpedAt && typeof source.bumpedAt === 'object' && !Array.isArray(source.bumpedAt)) {
    const bumpedAt: Partial<Record<AutoUploadMarket, string>> = {};
    for (const [k, v] of Object.entries(source.bumpedAt)) {
      if (VALID_AUTO_UPLOAD_MARKETS.has(k as AutoUploadMarket) && typeof v === 'string' && v.trim()) {
        bumpedAt[k as AutoUploadMarket] = v.trim();
      }
    }
    if (Object.keys(bumpedAt).length > 0) {
      result.bumpedAt = bumpedAt;
    }
  }

  if (source.rotatedCount && typeof source.rotatedCount === 'object' && !Array.isArray(source.rotatedCount)) {
    const rotatedCount: Partial<Record<WorkspaceChannelKey, number>> = {};
    for (const [k, v] of Object.entries(source.rotatedCount)) {
      const count = Number(v);
      if (VALID_WORKSPACE_CHANNELS.has(k as WorkspaceChannelKey) && Number.isFinite(count) && count >= 0) {
        rotatedCount[k as WorkspaceChannelKey] = Math.floor(count);
      }
    }
    if (Object.keys(rotatedCount).length > 0) {
      result.rotatedCount = rotatedCount;
    }
  }

  return result;
}

/**
 * ProductMarketMeta 객체를 PostgreSQL TEXT 컬럼 저장용 JSON 문자열로 직렬화합니다.
 */
function serializeProductMarketMeta(value: ProductMarketMeta | null | undefined): string {
  try {
    return JSON.stringify(parseProductMarketMeta(value));
  } catch {
    return '{}';
  }
}

function mapPgRowToUser(row: any): StoredUserRecord {
  return {
    id: Number(row.id),
    username: String(row.username || ''),
    email: String(row.email || ''),
    passwordHash: String(row.password_hash || ''),
    shopName: String(row.shop_name || ''),
    role: row.role === 'admin' ? 'admin' : 'user',
    planTier: (row.plan_tier as any) || 'free',
    analysisCredits: Number(row.analysis_credits ?? 0),
    fittingCredits: Number(row.fitting_credits ?? 0),
    totalAnalyzedCount: Number(row.total_analyzed_count ?? 0),
    totalFittingCount: Number(row.total_fitting_count ?? 0),
    gujeroVendorId: String(row.gujero_vendor_id || ''),
    gujeroDiscountPercent: Number(row.gujero_discount_percent ?? 0),
    customAnalysisPrompt: String(row.custom_analysis_prompt || ''),
    customCodeRule: String(row.custom_code_rule || ''),
    marketFooterText: String(row.market_footer_text || ''),
    kakaoId: String(row.kakao_id || ''),
    pcHelperPairToken: String(row.pc_helper_pair_token || ''),
    automationConfig: parseAutomationConfigJson(row.automation_config_json),
    activeFolderId: parseNullableFolderId(row.active_folder_id),
    productCodeSettings: parseProductCodeSettingsJson(row.product_code_settings_json),
    isSuspended: Boolean(row.is_suspended),
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
  };
}

/**
 * 클라이언트에 내려줄 공개 사용자 프로필을 반환합니다.
 * - 비밀번호 해시, 카카오 고유 식별자 원문(`kakaoId`), PC 헬퍼 페어링 토큰 원문(`pcHelperPairToken`)은 제거하고
 *   연동 여부(`kakaoLinked`)만 노출해 시크릿 유출을 차단합니다.
 */
export function stripUserSecret(u: StoredUserRecord): UserProfile {
  const { passwordHash: _pw, kakaoId, pcHelperPairToken: _pairToken, ...publicProfile } = u;
  return {
    ...publicProfile,
    automationConfig: normalizeMarketAutomationConfig(u.automationConfig),
    activeFolderId: parseNullableFolderId(u.activeFolderId),
    productCodeSettings: normalizeProductCodeSettings(u.productCodeSettings),
    kakaoLinked: Boolean(kakaoId && kakaoId.trim()),
  };
}

/**
 * PostgreSQL `price_research_json` 문자열 또는 로컬 JSON 객체를 안전하게 PriceResearchResult | null로 복원합니다.
 * - 손상된 JSON 문자열이 들어와도 상품 목록 전체 조회가 실패하지 않도록 null로 방어합니다.
 */
function parsePriceResearchJson(raw: unknown): PriceResearchResult | null {
  if (!raw) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as PriceResearchResult;
  }
  const text = String(raw).trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as PriceResearchResult;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * PriceResearchResult 객체를 PostgreSQL TEXT 컬럼 저장용 JSON 문자열로 직렬화합니다.
 */
function serializePriceResearch(value: PriceResearchResult | null | undefined): string {
  if (!value || typeof value !== 'object') return '';
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

/**
 * 구버전 로컬 JSON 상품 레코드에 신규 필드(styleCode, priceResearch, includeCodeInTitle, 4대 마켓 PID)가 누락된 경우
 * PostgreSQL 응답과 100% 동일한 스키마로 읽히도록 안전 정규화합니다.
 */
function normalizeLocalProduct(product: ProductItem): ProductItem {
  return {
    ...product,
    includeCodeInTitle: product.includeCodeInTitle !== false,
    styleCode: typeof product.styleCode === 'string' ? product.styleCode : '',
    fittingHistory: parseProductFittingHistory(product.fittingHistory),
    priceResearch: parsePriceResearchJson(product.priceResearch),
    bunjangPid: typeof product.bunjangPid === 'string' ? product.bunjangPid : '',
    joongnaPid: typeof product.joongnaPid === 'string' ? product.joongnaPid : '',
    fruitsPid: typeof product.fruitsPid === 'string' ? product.fruitsPid : '',
    charanPid: typeof product.charanPid === 'string' ? product.charanPid : '',
    marketMeta: parseProductMarketMeta(product.marketMeta),
    folderId: parseNullableFolderId(product.folderId),
    codeHistory: parseCodeHistory(product.codeHistory),
  };
}

function mapPgRowToProduct(row: any): ProductItem {
  let images: ProductImageItem[] = [];
  try {
    images = JSON.parse(String(row.images_json || '[]'));
    if (!Array.isArray(images)) images = [];
  } catch {
    images = [];
  }
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    username: String(row.username || ''),
    productCode: String(row.product_code || ''),
    includeCodeInTitle: row.include_code_in_title !== false,
    seqNum: Number(row.seq_num || 1),
    analysisStatus: (row.analysis_status as any) || 'done',
    analysisError: String(row.analysis_error || ''),
    status: (row.status as any) || 'onsale',
    gender: String(row.gender || '남성'),
    targetGroup: (row.target_group as any) || (String(row.gender || '').includes('여') ? '여성' : '남성'),
    color: String(row.color || ''),
    material: String(row.material || ''),
    brand: String(row.brand || ''),
    styleCode: String(row.style_code || ''),
    authenticity: String(row.authenticity || '정가품모름'),
    category: String(row.category || ''),
    productName: String(row.product_name || ''),
    size: String(row.size || ''),
    realSize: String(row.real_size || ''),
    condition: String(row.condition || '사용감 적음'),
    defect: String(row.defect || ''),
    originalPrice: Number(row.original_price || 0),
    salePrice: Number(row.sale_price || 0),
    shortDescription: String(row.short_description || ''),
    marketDescription: String(row.market_description || ''),
    snsCaption: String(row.sns_caption || ''),
    hashtags: String(row.hashtags || ''),
    style: String(row.style || ''),
    season: String(row.season || 'sl'),
    nameEN: String(row.name_en || ''),
    nameTH: String(row.name_th || ''),
    descEN: String(row.desc_en || ''),
    descTH: String(row.desc_th || ''),
    images,
    thumbnailUrl: String(row.thumbnail_url || images[0]?.url || ''),
    fittingHistory: parseProductFittingHistory(row.fitting_history_json),
    priceResearch: parsePriceResearchJson(row.price_research_json),
    gujeroStatus: (row.gujero_status as any) || '',
    naverProductNo: String(row.naver_product_no || ''),
    cafe24ProductNo: String(row.cafe24_product_no || ''),
    bunjangExportedAt: String(row.bunjang_exported_at || ''),
    bunjangPid: String(row.bunjang_pid || ''),
    joongnaPid: String(row.joongna_pid || ''),
    fruitsPid: String(row.fruits_pid || ''),
    charanPid: String(row.charan_pid || ''),
    marketMeta: parseProductMarketMeta(row.market_meta_json),
    folderId: parseNullableFolderId(row.folder_id),
    codeHistory: parseCodeHistory(row.code_history_json),
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };
}

// ==================== 커스텀 폴더 · 자동 관리품번 보조 함수 ====================

/** 사용자당 폴더 최대 개수 (트리 렌더링·목록 응답 크기 폭주 방지) */
const MAX_FOLDERS_PER_USER = 2_000;
/** 품번 이력 보관 최대 개수 (최신 순) */
const MAX_CODE_HISTORY = 10;
/** 자동 품번 발급 시 기존 품번과 겹쳐 건너뛸 수 있는 최대 횟수 (무한 루프 방지) */
const MAX_SERIAL_SKIP_ATTEMPTS = 10_000;

/**
 * 폴더/품번 작업에서 발생하는 검증 오류
 * - statusCode를 함께 담아 라우트가 400(검증) / 404(없음)을 정확히 구분해 응답하도록 합니다.
 */
export class FolderStoreError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'FolderStoreError';
    this.statusCode = statusCode;
  }
}

/** 양의 정수 폴더 ID만 인정하고, 그 외(null·빈값·문자·0 이하)는 모두 null(=미분류)로 취급합니다. */
function parseNullableFolderId(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** PostgreSQL TEXT / 로컬 객체에 저장된 품번 규칙을 안전하게 복원합니다 (손상 시 기본값). */
function parseProductCodeSettingsJson(raw: unknown): ProductCodeSettings {
  if (raw && typeof raw === 'object') return normalizeProductCodeSettings(raw);
  const text = String(raw ?? '').trim();
  if (!text) return normalizeProductCodeSettings(null);
  try {
    return normalizeProductCodeSettings(JSON.parse(text));
  } catch {
    return normalizeProductCodeSettings(null);
  }
}

/**
 * 품번 이력(JSON 문자열 또는 배열)을 문자열 배열로 복원합니다.
 * - 파싱 실패·비정상 항목이 있어도 상품 목록 조회가 실패하지 않도록 빈 배열로 방어합니다.
 */
function parseCodeHistory(raw: unknown): string[] {
  let source: unknown = raw;
  if (typeof raw === 'string') {
    try {
      source = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(source)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of source) {
    const code = String(item ?? '').trim().slice(0, 60);
    if (!code || seen.has(code.toUpperCase())) continue;
    seen.add(code.toUpperCase());
    result.push(code);
    if (result.length >= MAX_CODE_HISTORY) break;
  }
  return result;
}

/** 이전 품번을 이력 맨 앞에 추가합니다 (중복 제거 · 새 품번 제외 · 최대 10개). */
function prependCodeHistory(history: string[] | undefined, oldCode: string, newCode: string): string[] {
  const cleanOld = String(oldCode || '').trim();
  const base = parseCodeHistory(history || []);
  if (!cleanOld || cleanOld.toUpperCase() === String(newCode || '').trim().toUpperCase()) {
    return base;
  }
  const filtered = base.filter(
    (c) => c.toUpperCase() !== cleanOld.toUpperCase() && c.toUpperCase() !== newCode.toUpperCase()
  );
  return [cleanOld, ...filtered].slice(0, MAX_CODE_HISTORY);
}

function mapPgRowToFolder(row: any): ProductFolder {
  const nowIso = new Date().toISOString();
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    parentId: parseNullableFolderId(row.parent_id),
    name: String(row.name || ''),
    code: sanitizeFolderCode(row.code),
    nextSerial: sanitizeSerialNumber(row.next_serial),
    sortOrder: Number(row.sort_order || 0),
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : nowIso,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : nowIso,
  };
}

/** 로컬 JSON 폴더 레코드를 PostgreSQL 응답과 동일한 규격으로 정규화합니다. */
function normalizeLocalFolder(f: ProductFolder): ProductFolder {
  const nowIso = new Date().toISOString();
  return {
    id: Number(f.id),
    userId: Number(f.userId),
    parentId: parseNullableFolderId(f.parentId),
    name: String(f.name || ''),
    code: sanitizeFolderCode(f.code),
    nextSerial: sanitizeSerialNumber(f.nextSerial),
    sortOrder: Number(f.sortOrder || 0),
    createdAt: typeof f.createdAt === 'string' && f.createdAt ? f.createdAt : nowIso,
    updatedAt: typeof f.updatedAt === 'string' && f.updatedAt ? f.updatedAt : nowIso,
  };
}

function sortFolders(a: ProductFolder, b: ProductFolder): number {
  return a.sortOrder - b.sortOrder || a.id - b.id;
}

/** 같은 상위 폴더 안에 같은 이름(대소문자 무시)이 있는지 검사합니다. */
function hasSiblingNameConflict(
  folders: ProductFolder[],
  parentId: number | null,
  name: string,
  excludeId?: number
): boolean {
  const lower = name.toLowerCase();
  return folders.some(
    (f) => f.parentId === parentId && f.id !== excludeId && f.name.toLowerCase() === lower
  );
}

/**
 * 같은 위치에 이름이 겹치면 ` (2)`, ` (3)` 접미를 붙여 고유한 이름을 만듭니다.
 * - 폴더 삭제(move_up)로 하위 폴더가 한 단계 올라갈 때 기존 폴더와 충돌하지 않게 하기 위함입니다.
 */
function makeUniqueFolderName(baseName: string, takenLower: Set<string>): string {
  if (!takenLower.has(baseName.toLowerCase())) return baseName;
  for (let n = 2; n < 10_000; n++) {
    const suffix = ` (${n})`;
    const trimmedBase = Array.from(baseName)
      .slice(0, Math.max(1, MAX_FOLDER_NAME_LENGTH - suffix.length))
      .join('')
      .trim();
    const candidate = `${trimmedBase}${suffix}`;
    if (!takenLower.has(candidate.toLowerCase())) return candidate;
  }
  return `${baseName} (${Date.now()})`;
}

/** 폴더 ID 입력값(null = 미분류)이 현재 사용자 폴더 목록에 존재하는지 확인합니다. */
function findOwnedFolder(folders: ProductFolder[], folderId: number | null): ProductFolder | null {
  if (folderId === null) return null;
  return folders.find((f) => f.id === folderId) || null;
}

/**
 * PostgreSQL pc_helper_jobs 행을 공유 PcHelperJob 스키마로 안전 복원합니다.
 */
function mapPgRowToPcHelperJob(row: any): PcHelperJob {
  let items: PcHelperJobItemResult[] = [];
  let payloads: NormalizedMarketPayload[] = [];
  let logs: string[] = [];
  try {
    const parsed = JSON.parse(String(row.items_json || '[]'));
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    items = [];
  }
  try {
    const parsed = JSON.parse(String(row.payloads_json || '[]'));
    if (Array.isArray(parsed)) payloads = parsed;
  } catch {
    payloads = [];
  }
  try {
    const parsed = JSON.parse(String(row.logs_json || '[]'));
    if (Array.isArray(parsed)) logs = parsed.map((line) => String(line));
  } catch {
    logs = [];
  }

  const nowIso = new Date().toISOString();
  const rawMarket = String(row.market || 'bunjang');
  const market: AutoUploadMarket =
    rawMarket === 'joongna' || rawMarket === 'fruits' || rawMarket === 'charan'
      ? rawMarket
      : 'bunjang';
  const rawAction = String(row.action || 'upload');
  const action: AutoUploadAction =
    rawAction === 'bump' || rawAction === 'delete' || rawAction === 'update_price'
      ? rawAction
      : 'upload';
  const fruitsMode: FruitsUploadMode = row.fruits_mode === 'ldplayer' ? 'ldplayer' : 'web';
  const followUpAction: '' | 'upload' =
    String(row.follow_up_action || '').trim() === 'upload' ? 'upload' : '';
  const isRotationFollowUp = Boolean(row.is_rotation_follow_up);
  const rawStatus = String(row.status || 'queued');
  const status: PcHelperJob['status'] =
    rawStatus === 'running' ||
    rawStatus === 'completed' ||
    rawStatus === 'cancelled' ||
    rawStatus === 'failed'
      ? rawStatus
      : 'queued';

  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    market,
    action,
    fruitsMode,
    followUpAction,
    isRotationFollowUp,
    status,
    items,
    payloads,
    logs,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : nowIso,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : nowIso,
  };
}

/**
 * 로컬 JSON 작업 레코드를 외부 참조 오염 없이 복사해 반환합니다.
 */
function cloneLocalPcHelperJob(job: PcHelperJob): PcHelperJob {
  return {
    ...job,
    fruitsMode: job.fruitsMode === 'ldplayer' ? 'ldplayer' : 'web',
    followUpAction: job.followUpAction === 'upload' ? 'upload' : '',
    isRotationFollowUp: Boolean(job.isRotationFollowUp),
    items: Array.isArray(job.items) ? job.items.map((it) => ({ ...it })) : [],
    payloads: Array.isArray(job.payloads)
      ? job.payloads.map((pl) => ({
          ...pl,
          titlesByMarket: { ...pl.titlesByMarket },
          categoriesSplit: [...pl.categoriesSplit],
          conditionsByMarket: { ...pl.conditionsByMarket },
          imageUrls: [...pl.imageUrls],
          existingPids: { ...pl.existingPids },
        }))
      : [],
    logs: Array.isArray(job.logs) ? [...job.logs] : [],
  };
}

/**
 * DB 타임스탬프·문자열을 ISO 8601 문자열로 안전 변환합니다. (빈 값이나 잘못된 날짜면 '')
 */
function toOptionalIso(raw: unknown): string {
  if (!raw) return '';
  const date = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/**
 * PostgreSQL TIMESTAMP 파라미터 전달용 헬퍼 (빈 문자열 전달 시 타입 에러가 나지 않도록 null로 변환)
 */
function toPgTimestampOrNull(raw: unknown): string | null {
  const iso = toOptionalIso(raw);
  return iso || null;
}

/**
 * 주문 배송 상태를 허용된 3단계('pending' | 'shipped' | 'canceled')로 정규화합니다.
 */
function normalizeShippingStatus(raw: unknown): ShippingStatus {
  if (raw === 'shipped') return 'shipped';
  if (raw === 'canceled') return 'canceled';
  return 'pending';
}

/**
 * 로컬 JSON 배송 주문 레코드를 PostgreSQL `mapPgRowToOrder`와 100% 동일한 스키마로 정규화합니다.
 */
function normalizeLocalOrder(order: ShippingOrderItem): ShippingOrderItem {
  return {
    ...order,
    productId: Number.isFinite(Number(order.productId)) ? Number(order.productId) : 0,
    productCode: String(order.productCode || ''),
    productName: String(order.productName || ''),
    thumbnailUrl: String(order.thumbnailUrl || ''),
    salePlatform: String(order.salePlatform || '번개장터'),
    soldPrice: Number.isFinite(Number(order.soldPrice)) ? Number(order.soldPrice) : 0,
    buyerName: String(order.buyerName || ''),
    buyerNickname: String(order.buyerNickname || ''),
    buyerPhone: String(order.buyerPhone || ''),
    buyerZonecode: String(order.buyerZonecode || ''),
    buyerAddress: String(order.buyerAddress || ''),
    buyerAddressDetail: String(order.buyerAddressDetail || ''),
    buyerMemo: String(order.buyerMemo || ''),
    courierProvider: (order.courierProvider as CourierProvider) || 'CJ',
    trackingNumber: String(order.trackingNumber || ''),
    shippingStatus: normalizeShippingStatus(order.shippingStatus),
    soldAt: toOptionalIso(order.soldAt) || new Date().toISOString(),
    shippedAt: toOptionalIso(order.shippedAt),
    externalOrderId: String(order.externalOrderId || ''),
    externalProductOrderId: String(order.externalProductOrderId || ''),
    externalOrderStatus: String(order.externalOrderStatus || ''),
    dispatchedToMarketAt: toOptionalIso(order.dispatchedToMarketAt),
  };
}

/**
 * `updateShippingOrder`의 상태 전이·타임스탬프 규칙을 PostgreSQL과 로컬 JSON이 단일 진실(SSOT)로 공유하기 위한 순수 병합기입니다.
 * - 취소 상태('canceled')는 운송장 입력 여부와 무관하게 절대 발송완료로 덮어쓰지 않고 유지합니다.
 * - `shippedAt`은 최종 상태가 'shipped'일 때만 보존/설정하고, pending/canceled이면 비웁니다.
 */
function applyShippingOrderPatch(
  cur: ShippingOrderItem,
  patch: Partial<ShippingOrderItem>
): ShippingOrderItem {
  const base = normalizeLocalOrder(cur);
  const nextSoldPrice =
    patch.soldPrice !== undefined && Number.isFinite(Number(patch.soldPrice))
      ? Number(patch.soldPrice)
      : base.soldPrice;

  const next: ShippingOrderItem = {
    ...base,
    salePlatform:
      patch.salePlatform !== undefined ? String(patch.salePlatform) : base.salePlatform,
    soldPrice: nextSoldPrice,
    buyerName: patch.buyerName !== undefined ? String(patch.buyerName) : base.buyerName,
    buyerNickname:
      patch.buyerNickname !== undefined ? String(patch.buyerNickname) : base.buyerNickname,
    buyerPhone: patch.buyerPhone !== undefined ? String(patch.buyerPhone) : base.buyerPhone,
    buyerZonecode:
      patch.buyerZonecode !== undefined ? String(patch.buyerZonecode) : base.buyerZonecode,
    buyerAddress:
      patch.buyerAddress !== undefined ? String(patch.buyerAddress) : base.buyerAddress,
    buyerAddressDetail:
      patch.buyerAddressDetail !== undefined
        ? String(patch.buyerAddressDetail)
        : base.buyerAddressDetail,
    buyerMemo: patch.buyerMemo !== undefined ? String(patch.buyerMemo) : base.buyerMemo,
    courierProvider:
      patch.courierProvider !== undefined
        ? ((patch.courierProvider as CourierProvider) || 'CJ')
        : base.courierProvider,
    trackingNumber:
      patch.trackingNumber !== undefined ? String(patch.trackingNumber) : base.trackingNumber,
    shippingStatus:
      patch.shippingStatus !== undefined
        ? normalizeShippingStatus(patch.shippingStatus)
        : base.shippingStatus,
    externalOrderId:
      patch.externalOrderId !== undefined
        ? String(patch.externalOrderId || '').trim().slice(0, 80)
        : base.externalOrderId || '',
    externalProductOrderId:
      patch.externalProductOrderId !== undefined
        ? String(patch.externalProductOrderId || '').trim().slice(0, 80)
        : base.externalProductOrderId || '',
    externalOrderStatus:
      patch.externalOrderStatus !== undefined
        ? String(patch.externalOrderStatus || '').trim().slice(0, 40)
        : base.externalOrderStatus || '',
    dispatchedToMarketAt:
      patch.dispatchedToMarketAt !== undefined
        ? toOptionalIso(patch.dispatchedToMarketAt)
        : toOptionalIso(base.dispatchedToMarketAt),
  };

  if (
    next.shippingStatus !== 'canceled' &&
    patch.trackingNumber !== undefined &&
    String(patch.trackingNumber).trim() &&
    !patch.shippingStatus
  ) {
    next.shippingStatus = 'shipped';
  }

  next.shippedAt =
    next.shippingStatus === 'shipped'
      ? toOptionalIso(patch.shippedAt !== undefined ? patch.shippedAt : base.shippedAt) ||
        new Date().toISOString()
      : '';

  return next;
}

/**
 * 외부 오픈마켓 주문 동기화 시 기존 배송 주문과 안전하게 병합합니다.
 * - 사용자가 수동 입력한 운송장(`trackingNumber`)이 이미 있는데 신규 수집값에 운송장이 비어 있으면
 *   기존 `trackingNumber`, `courierProvider`, `dispatchedToMarketAt`(및 발송완료 상태)을 절대 지우지 않고 보존합니다.
 * - 단, 외부 주문이 취소(`canceled`)로 내려오면 반드시 `canceled`로 갱신합니다.
 * - 기존 `productId > 0`인데 신규 `input.productId === 0`이면 기존 내부 상품 연결(`productId`)을 보존합니다.
 */
function mergeExternalShippingOrder(
  cur: ShippingOrderItem,
  input: UpsertExternalShippingOrderInput
): ShippingOrderItem {
  const base = normalizeLocalOrder(cur);
  const inProductId = Number.isFinite(Number(input.productId)) ? Math.max(0, Number(input.productId)) : 0;
  const nextProductId = inProductId > 0 ? inProductId : base.productId > 0 ? base.productId : 0;

  const curTracking = String(base.trackingNumber || '').trim();
  const inTracking = String(input.trackingNumber || '').trim();
  const preserveExistingTracking = Boolean(curTracking && !inTracking);

  const nextTrackingNumber = preserveExistingTracking ? curTracking : inTracking || curTracking;
  const nextCourierProvider: CourierProvider = preserveExistingTracking
    ? base.courierProvider
    : ((input.courierProvider as CourierProvider) || base.courierProvider || 'CJ');
  const nextDispatchedToMarketAt = preserveExistingTracking
    ? toOptionalIso(base.dispatchedToMarketAt) || toOptionalIso(input.dispatchedToMarketAt)
    : toOptionalIso(input.dispatchedToMarketAt) || toOptionalIso(base.dispatchedToMarketAt);

  const inStatus = normalizeShippingStatus(input.shippingStatus);
  const nextShippingStatus: ShippingStatus =
    inStatus === 'canceled'
      ? 'canceled'
      : inStatus === 'shipped'
        ? 'shipped'
        : preserveExistingTracking && base.shippingStatus === 'shipped'
          ? 'shipped'
          : inStatus;

  const nextShippedAt =
    nextShippingStatus === 'shipped'
      ? toOptionalIso(input.shippedAt) || toOptionalIso(base.shippedAt) || new Date().toISOString()
      : '';

  const inAddress = String(input.buyerAddress || '').trim();
  const inAddressDetail = String(input.buyerAddressDetail || '').trim();
  const nextAddressDetail =
    inAddressDetail || (inAddress && inAddress !== base.buyerAddress ? '' : base.buyerAddressDetail);

  const inSoldPrice = Number(input.soldPrice);

  return {
    ...base,
    productId: nextProductId,
    productCode: String(input.productCode || '').trim().slice(0, 80) || base.productCode,
    productName: String(input.productName || '').trim() || base.productName,
    thumbnailUrl: String(input.thumbnailUrl || '').trim() || base.thumbnailUrl,
    salePlatform: String(input.salePlatform || '').trim() || base.salePlatform || '스마트스토어',
    soldPrice: Number.isFinite(inSoldPrice) && inSoldPrice > 0 ? inSoldPrice : base.soldPrice,
    buyerName: String(input.buyerName || '').trim() || base.buyerName,
    buyerNickname: String(input.buyerNickname || '').trim() || base.buyerNickname,
    buyerPhone: String(input.buyerPhone || '').trim() || base.buyerPhone,
    buyerZonecode: String(input.buyerZonecode || '').trim() || base.buyerZonecode,
    buyerAddress: inAddress || base.buyerAddress,
    buyerAddressDetail: nextAddressDetail,
    buyerMemo: String(input.buyerMemo || '').trim() || base.buyerMemo,
    courierProvider: nextCourierProvider,
    trackingNumber: nextTrackingNumber,
    shippingStatus: nextShippingStatus,
    soldAt: toOptionalIso(input.soldAt) || base.soldAt || new Date().toISOString(),
    shippedAt: nextShippedAt,
    externalOrderId:
      String(input.externalOrderId || '').trim().slice(0, 80) || base.externalOrderId || '',
    externalProductOrderId:
      String(input.externalProductOrderId || '').trim().slice(0, 80) ||
      base.externalProductOrderId ||
      '',
    externalOrderStatus:
      String(input.externalOrderStatus || '').trim().slice(0, 40) ||
      base.externalOrderStatus ||
      '',
    dispatchedToMarketAt: nextDispatchedToMarketAt,
  };
}

/**
 * 신규 외부 오픈마켓 배송 주문 레코드 초안을 생성합니다. (id 제외)
 */
function buildNewExternalShippingOrder(
  userId: number,
  input: UpsertExternalShippingOrderInput
): Omit<ShippingOrderItem, 'id'> {
  const shippingStatus = normalizeShippingStatus(input.shippingStatus);
  const soldPrice = Number(input.soldPrice);
  const productId = Number(input.productId);
  return {
    userId,
    productId: Number.isFinite(productId) && productId > 0 ? Math.floor(productId) : 0,
    productCode: String(input.productCode || '').trim().slice(0, 80),
    productName: String(input.productName || '').trim(),
    thumbnailUrl: String(input.thumbnailUrl || '').trim(),
    salePlatform: String(input.salePlatform || '').trim() || '스마트스토어',
    soldPrice: Number.isFinite(soldPrice) ? soldPrice : 0,
    buyerName: String(input.buyerName || '').trim(),
    buyerNickname: String(input.buyerNickname || '').trim(),
    buyerPhone: String(input.buyerPhone || '').trim(),
    buyerZonecode: String(input.buyerZonecode || '').trim(),
    buyerAddress: String(input.buyerAddress || '').trim(),
    buyerAddressDetail: String(input.buyerAddressDetail || '').trim(),
    buyerMemo: String(input.buyerMemo || '').trim(),
    courierProvider: (input.courierProvider as CourierProvider) || 'CJ',
    trackingNumber: String(input.trackingNumber || '').trim(),
    shippingStatus,
    soldAt: toOptionalIso(input.soldAt) || new Date().toISOString(),
    shippedAt:
      shippingStatus === 'shipped'
        ? toOptionalIso(input.shippedAt) || new Date().toISOString()
        : '',
    externalOrderId: String(input.externalOrderId || '').trim().slice(0, 80),
    externalProductOrderId: String(input.externalProductOrderId || '').trim().slice(0, 80),
    externalOrderStatus: String(input.externalOrderStatus || '').trim().slice(0, 40),
    dispatchedToMarketAt: toOptionalIso(input.dispatchedToMarketAt),
  };
}

/**
 * 스마트스토어 3분 주기 주문 자동 수집 대상 연동인지 판별합니다. (PG·로컬 JSON 공통 기준)
 */
function isSmartStoreAutoSyncEligible(conn: PlatformConnectionConfig): boolean {
  if (conn.platform !== 'naver_smartstore') return false;
  if (!conn.isEnabled) return false;
  const creds = conn.credentials || {};
  const clientId = String(creds.clientId || '').trim();
  const clientSecretEnc = String(creds.clientSecretEnc || '').trim();
  if (!clientId || !clientSecretEnc) return false;
  if (creds.autoSyncOrders === false) return false;
  return true;
}

function mapPgRowToOrder(row: any): ShippingOrderItem {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    productId: Number(row.product_id),
    productCode: String(row.product_code || ''),
    productName: String(row.product_name || ''),
    thumbnailUrl: String(row.thumbnail_url || ''),
    salePlatform: String(row.sale_platform || '번개장터'),
    soldPrice: Number(row.sold_price || 0),
    buyerName: String(row.buyer_name || ''),
    buyerNickname: String(row.buyer_nickname || ''),
    buyerPhone: String(row.buyer_phone || ''),
    buyerZonecode: String(row.buyer_zonecode || ''),
    buyerAddress: String(row.buyer_address || ''),
    buyerAddressDetail: String(row.buyer_address_detail || ''),
    buyerMemo: String(row.buyer_memo || ''),
    courierProvider: (row.courier_provider as CourierProvider) || 'CJ',
    trackingNumber: String(row.tracking_number || ''),
    shippingStatus: normalizeShippingStatus(row.shipping_status),
    soldAt: toOptionalIso(row.sold_at) || new Date().toISOString(),
    shippedAt: toOptionalIso(row.shipped_at),
    externalOrderId: String(row.external_order_id || ''),
    externalProductOrderId: String(row.external_product_order_id || ''),
    externalOrderStatus: String(row.external_order_status || ''),
    dispatchedToMarketAt: toOptionalIso(row.dispatched_to_market_at),
  };
}

/**
 * PostgreSQL customers 행을 공유 CustomerRecord 타입으로 변환합니다.
 */
function mapPgRowToCustomer(row: any): CustomerRecord {
  const nowIso = new Date().toISOString();
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    nickname: String(row.nickname || ''),
    channelHandle: String(row.channel_handle || ''),
    realName: String(row.real_name || ''),
    phone: String(row.phone || ''),
    zonecode: String(row.zonecode || ''),
    address: String(row.address || ''),
    addressDetail: String(row.address_detail || ''),
    memo: String(row.memo || ''),
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : nowIso,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : nowIso,
  };
}

/**
 * 연락처에서 숫자만 추출해 하이픈 유무(`010-1234-5678` vs `01012345678`)와 무관하게 동일 고객을 매칭합니다.
 */
function extractPhoneDigits(phone: string): string {
  return String(phone || '').replace(/[^0-9]/g, '');
}

/**
 * PostgreSQL ILIKE 검색 시 사용자 입력의 와일드카드 문자(`%`, `_`, `!`)가 의도치 않게 동작하지 않도록 이스케이프합니다.
 */
function escapeSqlLikePattern(raw: string): string {
  return raw.replace(/[!%_]/g, (ch) => `!${ch}`);
}

/**
 * 로컬 JSON 고객 목록을 PostgreSQL(`ORDER BY updated_at DESC, id DESC`)과 동일 기준으로 정렬합니다.
 */
function compareCustomersDesc(a: CustomerRecord, b: CustomerRecord): number {
  const timeDiff = Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || '');
  if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
  return b.id - a.id;
}

const VALID_VOLUME_TIERS = new Set<GarmentVolumeTier>([
  'inner_light',
  'slim_outer',
  'mid_outer',
  'heavy_outer',
]);

const VALID_PRESET_STATUSES = new Set<FittingPresetStatus>([
  'pending',
  'approved',
  'rejected',
  'personal',
]);

const VALID_PRESET_SOURCE_TYPES = new Set<FittingPresetSourceType>([
  'auto_generated',
  'auto_applied',
  'manual',
  'seed',
]);

const SEEDED_BASE_MODEL_LABEL_PREFIXES = [
  '기본흰티 · ',
  '슬림아우터 · ',
  '미드아우터 · ',
  '헤비패딩 · ',
];

/**
 * 구버전 레코드나 외부 입력에 예상치 못한 값이 들어와도 허용된 4단계 부피감 등급으로 안전 정규화합니다.
 */
function normalizeVolumeTier(value: unknown): GarmentVolumeTier {
  const candidate = String(value || '') as GarmentVolumeTier;
  return VALID_VOLUME_TIERS.has(candidate) ? candidate : 'slim_outer';
}

/**
 * 모델 아카이브의 프리셋 승인 상태를 안전하게 정규화합니다.
 * - 기존 구버전 레코드(NULL/미지정)는 공용 모델이면 'approved', 개인 모델이면 'personal'로 매핑합니다.
 */
function normalizePresetStatus(value: unknown, isPublic: boolean): FittingPresetStatus {
  const candidate = String(value || '').trim() as FittingPresetStatus;
  if (VALID_PRESET_STATUSES.has(candidate)) {
    return candidate;
  }
  return isPublic ? 'approved' : 'personal';
}

/**
 * 모델 아카이브의 생성 출처(auto_generated / auto_applied / manual / seed)를 안전 정규화합니다.
 */
function normalizePresetSourceType(value: unknown): FittingPresetSourceType {
  const candidate = String(value || '').trim() as FittingPresetSourceType;
  return VALID_PRESET_SOURCE_TYPES.has(candidate) ? candidate : 'manual';
}

/**
 * PostgreSQL `options_json` 문자열 또는 로컬 JSON 객체를 안전하게 FittingPresetMetadata 부분 객체로 복원합니다.
 * - 빈 객체('{}')나 손상된 JSON이 들어와도 목록 조회가 실패하지 않도록 null로 방어합니다.
 */
function parsePresetOptionsMeta(raw: unknown): Partial<FittingPresetMetadata> | null {
  if (!raw) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const keys = Object.keys(raw as Record<string, unknown>);
    return keys.length > 0 ? { ...(raw as Partial<FittingPresetMetadata>) } : null;
  }
  const text = String(raw).trim();
  if (!text || text === '{}') return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const keys = Object.keys(parsed as Record<string, unknown>);
      return keys.length > 0 ? (parsed as Partial<FittingPresetMetadata>) : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * FittingPresetMetadata 부분 객체를 PostgreSQL TEXT 컬럼 저장용 JSON 문자열로 직렬화합니다.
 */
function serializePresetOptionsMeta(
  value: Partial<FittingPresetMetadata> | null | undefined
): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '{}';
  try {
    return JSON.stringify(value);
  } catch {
    return '{}';
  }
}

/**
 * PostgreSQL `fitting_history_json` 문자열 또는 로컬 JSON 배열을 안전하게 ProductFittingHistoryItem[]으로 복원합니다.
 * - 손상된 JSON 문자열이나 비정상 항목이 들어와도 상품 목록 전체 조회가 실패하지 않도록 방어합니다.
 */
function parseProductFittingHistory(raw: unknown): ProductFittingHistoryItem[] {
  let sourceArr: unknown[] | null = null;
  if (Array.isArray(raw)) {
    sourceArr = raw;
  } else if (typeof raw === 'string') {
    const text = raw.trim();
    if (text) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) sourceArr = parsed;
      } catch {
        sourceArr = null;
      }
    }
  }
  if (!sourceArr || sourceArr.length === 0) return [];

  const result: ProductFittingHistoryItem[] = [];
  for (let idx = 0; idx < sourceArr.length; idx++) {
    const entry = sourceArr[idx];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const src = entry as Record<string, unknown>;
    const imageUrl = String(src.imageUrl || '').trim();
    if (!imageUrl) continue;

    const track: FittingTrack =
      String(src.track || '').trim() === 'standard_vton' ? 'standard_vton' : 'premium_gemini';
    const id = String(src.id || '').trim() || `fh_restored_${idx}`;
    const label =
      String(src.label || '').trim() ||
      (track === 'standard_vton' ? '스탠다드 VTON' : '프리미엄 실사');
    const createdAt =
      typeof src.createdAt === 'string' && src.createdAt.trim()
        ? src.createdAt.trim()
        : new Date().toISOString();

    const item: ProductFittingHistoryItem = {
      id,
      imageUrl,
      track,
      label,
      createdAt,
    };
    if (typeof src.appliedFitSummary === 'string' && src.appliedFitSummary.trim()) {
      item.appliedFitSummary = src.appliedFitSummary.trim();
    }
    if (typeof src.appliedBgLabel === 'string' && src.appliedBgLabel.trim()) {
      item.appliedBgLabel = src.appliedBgLabel.trim();
    }
    if (typeof src.modelUsed === 'string' && src.modelUsed.trim()) {
      item.modelUsed = src.modelUsed.trim();
    }
    if (src.elapsedMs !== undefined && src.elapsedMs !== null && src.elapsedMs !== '') {
      const elapsedMs = Number(src.elapsedMs);
      if (Number.isFinite(elapsedMs) && elapsedMs >= 0) {
        item.elapsedMs = Math.round(elapsedMs);
      }
    }
    if (src.creditCost !== undefined && src.creditCost !== null && src.creditCost !== '') {
      const creditCost = Number(src.creditCost);
      if (Number.isFinite(creditCost) && creditCost >= 0) {
        item.creditCost = Math.round(creditCost);
      }
    }
    if (
      src.volumeTier !== undefined &&
      VALID_VOLUME_TIERS.has(String(src.volumeTier) as GarmentVolumeTier)
    ) {
      item.volumeTier = String(src.volumeTier) as GarmentVolumeTier;
    }
    if (src.optionsMeta !== undefined) {
      item.optionsMeta = parsePresetOptionsMeta(src.optionsMeta);
    }
    result.push(item);
  }
  return result;
}

/**
 * ProductFittingHistoryItem[] 배열을 PostgreSQL TEXT 컬럼 저장용 JSON 문자열로 직렬화합니다.
 */
function serializeProductFittingHistory(
  value: ProductFittingHistoryItem[] | null | undefined
): string {
  try {
    return JSON.stringify(parseProductFittingHistory(value));
  } catch {
    return '[]';
  }
}

/**
 * PostgreSQL ai_model_archives 행을 공유 도메인 타입으로 변환합니다.
 * 무중단 컬럼 추가 직후 NULL이 남아 있을 수 있으므로 모든 신규 필드에 안전 기본값을 적용합니다.
 */
function mapPgRowToModelArchive(r: any): ArchivedFittingModel {
  const isPublic = Boolean(r.is_public);
  return {
    id: Number(r.id),
    userId: Number(r.user_id),
    label: String(r.label || ''),
    gender: String(r.gender || '남성'),
    heightCm: Number(r.height_cm || 176),
    bodyType: String(r.body_type || 'level_2'),
    volumeTier: normalizeVolumeTier(r.volume_tier),
    bgLabel: String(r.bg_label || ''),
    zipperState: r.zipper_state === 'open' ? 'open' : 'closed',
    isPublic,
    imageUrl: String(r.image_url || ''),
    presetStatus: normalizePresetStatus(r.preset_status, isPublic),
    sourceType: normalizePresetSourceType(r.source_type),
    optionsMeta: parsePresetOptionsMeta(r.options_json),
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
  };
}

/**
 * 기존 로컬 JSON DB에 저장된 구버전 모델 아카이브(신규 필드 누락 포함)를
 * 별도 마이그레이션 스크립트 없이도 PostgreSQL과 100% 동일한 스키마로 읽히도록 보정합니다.
 */
function normalizeLocalModelArchive(
  r: Partial<ArchivedFittingModel> & { id: number; userId: number }
): ArchivedFittingModel {
  const isPublic = Boolean(r.isPublic);
  return {
    id: Number(r.id),
    userId: Number(r.userId),
    label: String(r.label || ''),
    gender: String(r.gender || '남성'),
    heightCm: Number(r.heightCm || 176),
    bodyType: String(r.bodyType || 'level_2'),
    volumeTier: normalizeVolumeTier(r.volumeTier),
    bgLabel: String(r.bgLabel || ''),
    zipperState: r.zipperState === 'open' ? 'open' : 'closed',
    isPublic,
    imageUrl: String(r.imageUrl || ''),
    presetStatus: normalizePresetStatus(r.presetStatus, isPublic),
    sourceType: normalizePresetSourceType(r.sourceType),
    optionsMeta: parsePresetOptionsMeta(r.optionsMeta),
    createdAt: r.createdAt ? String(r.createdAt) : new Date().toISOString(),
  };
}

export const dbStore = {
  async init(): Promise<void> {
    if (hasPostgresConfig) {
      await initPostgresSchema();
      console.log('✅ [DB] PostgreSQL 프로덕션 모드로 초기화되었습니다.');
    } else {
      const db = ensureLocalDbLoaded();
      promoteProtectedSuperAdminsInLocalDb(db);
      console.log(`✅ [DB] 로컬 영구 파일 모드(${LOCAL_DB_PATH})로 초기화되었습니다.`);
    }
  },

  // ==================== USERS & CREDITS ====================
  async findUserByLogin(loginIdOrEmail: string): Promise<StoredUserRecord | null> {
    const clean = loginIdOrEmail.trim().toLowerCase();
    if (!clean) return null;
    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT * FROM users WHERE LOWER(username) = $1 OR LOWER(email) = $1 LIMIT 1',
        [clean]
      );
      return res.rows[0] ? mapPgRowToUser(res.rows[0]) : null;
    }
    const db = ensureLocalDbLoaded();
    return (
      db.users.find(
        (u) => u.username.toLowerCase() === clean || u.email.toLowerCase() === clean
      ) || null
    );
  },

  async findUserById(userId: number): Promise<StoredUserRecord | null> {
    if (hasPostgresConfig) {
      const res = await queryPg('SELECT * FROM users WHERE id = $1 LIMIT 1', [userId]);
      return res.rows[0] ? mapPgRowToUser(res.rows[0]) : null;
    }
    const db = ensureLocalDbLoaded();
    return db.users.find((u) => u.id === userId) || null;
  },

  async createUser(params: {
    username: string;
    email: string;
    passwordHash: string;
    shopName: string;
  }): Promise<UserProfile> {
    const username = params.username.trim();
    const email = params.email.trim().toLowerCase();
    const shopName = params.shopName.trim() || `${username} 빈티지샵`;

    // 보호된 슈퍼관리자 아이디(youini07 등)로 신규 가입 시 즉시 최고관리자·Pro·무제한급 크레딧으로 생성
    const isSuperAdmin = isProtectedSuperAdminUsername(username);
    const initialRole: 'user' | 'admin' = isSuperAdmin ? 'admin' : 'user';
    const initialPlanTier: 'free' | 'starter' | 'pro' = isSuperAdmin ? 'pro' : 'free';
    const initialAnalysisCredits = isSuperAdmin ? 99999 : INITIAL_FREE_ANALYSIS_CREDITS;
    const initialFittingCredits = isSuperAdmin ? 99999 : INITIAL_FREE_FITTING_CREDITS;
    const analysisGrantReason = isSuperAdmin
      ? '슈퍼관리자 기본 분석 크레딧 지급'
      : '신규 가입 무료 체험 지급';
    const fittingGrantReason = isSuperAdmin
      ? '슈퍼관리자 기본 착샷 크레딧 지급'
      : '신규 가입 무료 착샷 지급';

    if (hasPostgresConfig) {
      const res = await queryPg(
        `INSERT INTO users (username, email, password_hash, shop_name, role, plan_tier, analysis_credits, fitting_credits, gujero_vendor_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $1)
         RETURNING *`,
        [
          username,
          email,
          params.passwordHash,
          shopName,
          initialRole,
          initialPlanTier,
          initialAnalysisCredits,
          initialFittingCredits,
        ]
      );
      const created = mapPgRowToUser(res.rows[0]);
      await queryPg(
        `INSERT INTO credit_logs (user_id, credit_type, delta, balance_after, reason)
         VALUES ($1, 'analysis', $2, $2, $4),
                ($1, 'fitting', $3, $3, $5)`,
        [
          created.id,
          initialAnalysisCredits,
          initialFittingCredits,
          analysisGrantReason,
          fittingGrantReason,
        ]
      );
      return stripUserSecret(created);
    }

    const db = ensureLocalDbLoaded();
    if (db.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      throw new Error('이미 사용 중인 아이디입니다.');
    }
    if (db.users.some((u) => u.email.toLowerCase() === email)) {
      throw new Error('이미 가입된 이메일 주소입니다.');
    }
    const newId = ++db.seq.user;
    const nowIso = new Date().toISOString();
    const rec: StoredUserRecord = {
      id: newId,
      username,
      email,
      passwordHash: params.passwordHash,
      shopName,
      role: initialRole,
      planTier: initialPlanTier,
      analysisCredits: initialAnalysisCredits,
      fittingCredits: initialFittingCredits,
      totalAnalyzedCount: 0,
      totalFittingCount: 0,
      gujeroVendorId: username,
      gujeroDiscountPercent: 0,
      customAnalysisPrompt: '',
      customCodeRule: '',
      marketFooterText: '',
      kakaoId: '',
      pcHelperPairToken: '',
      automationConfig: normalizeMarketAutomationConfig(null),
      isSuspended: false,
      createdAt: nowIso,
    };
    db.users.push(rec);
    db.creditLogs.push(
      {
        id: ++db.seq.creditLog,
        userId: newId,
        creditType: 'analysis',
        delta: initialAnalysisCredits,
        balanceAfter: initialAnalysisCredits,
        reason: analysisGrantReason,
        createdAt: nowIso,
      },
      {
        id: ++db.seq.creditLog,
        userId: newId,
        creditType: 'fitting',
        delta: initialFittingCredits,
        balanceAfter: initialFittingCredits,
        reason: fittingGrantReason,
        createdAt: nowIso,
      }
    );
    persistLocalDb();
    return stripUserSecret(rec);
  },

  /**
   * 카카오 고유 ID 또는 구제로 호환 규칙(`kakao_${kakaoId}`) 아이디로 회원을 조회합니다.
   * - PostgreSQL과 로컬 JSON DB 양쪽에서 100% 동일한 매칭 기준을 적용합니다.
   */
  async findUserByKakaoId(kakaoId: string): Promise<StoredUserRecord | null> {
    const cleanId = String(kakaoId || '').replace(/[^0-9a-zA-Z_-]/g, '').trim();
    if (!cleanId) return null;
    const loginUsername = `kakao_${cleanId}`;

    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT * FROM users WHERE kakao_id = $1 OR LOWER(username) = LOWER($2) LIMIT 1',
        [cleanId, loginUsername]
      );
      return res.rows[0] ? mapPgRowToUser(res.rows[0]) : null;
    }

    const db = ensureLocalDbLoaded();
    const targetLower = loginUsername.toLowerCase();
    return (
      db.users.find(
        (u) =>
          String(u.kakaoId || '').trim() === cleanId ||
          u.username.toLowerCase() === targetLower
      ) || null
    );
  },

  /**
   * 카카오 OAuth 인증 성공 시 기존 회원을 안전 보정하거나 신규 회원을 생성합니다.
   * - 아이디와 `gujeroVendorId`를 `kakao_${kakaoId}`로 자동 일치시켜 구제로(GUJERO) 입점 계정과 1:1 통합합니다.
   * - 보호된 슈퍼관리자(`kakao_5126425441` 등)는 로그인·신규가입 모든 경로에서 최고관리자·Pro 권한을 보장합니다.
   */
  async upsertKakaoUser(params: {
    kakaoId: string;
    nickname?: string;
    email?: string;
  }): Promise<{ user: UserProfile; isNew: boolean }> {
    const cleanKakaoId = String(params.kakaoId || '').replace(/[^0-9a-zA-Z_-]/g, '').trim();
    if (!cleanKakaoId) {
      throw new Error('유효한 카카오 사용자 식별자(ID)를 확인할 수 없습니다.');
    }

    const loginUsername = `kakao_${cleanKakaoId}`;
    const nickname = String(params.nickname || '').trim();
    const rawEmail = String(params.email || '').trim().toLowerCase();

    // 1) 기존 카카오 계정(또는 kakao_${id} 동일 아이디) 탐색 및 누락 필드 자동 보정
    const existing = await this.findUserByKakaoId(cleanKakaoId);
    if (existing) {
      const isSuperAdmin =
        isProtectedSuperAdminUsername(existing.username) ||
        isProtectedSuperAdminUsername(loginUsername);
      const nextKakaoId = String(existing.kakaoId || '').trim() || cleanKakaoId;
      const nextGujeroVendorId = String(existing.gujeroVendorId || '').trim() || loginUsername;
      const nextRole: 'user' | 'admin' = isSuperAdmin ? 'admin' : existing.role;
      const nextPlanTier: 'free' | 'starter' | 'pro' = isSuperAdmin ? 'pro' : existing.planTier;
      const nextIsSuspended = isSuperAdmin ? false : existing.isSuspended;
      const nextAnalysisCredits = isSuperAdmin
        ? Math.max(Number(existing.analysisCredits || 0), 99999)
        : existing.analysisCredits;
      const nextFittingCredits = isSuperAdmin
        ? Math.max(Number(existing.fittingCredits || 0), 99999)
        : existing.fittingCredits;

      const needsPatch =
        String(existing.kakaoId || '').trim() !== nextKakaoId ||
        String(existing.gujeroVendorId || '').trim() !== nextGujeroVendorId ||
        existing.role !== nextRole ||
        existing.planTier !== nextPlanTier ||
        existing.isSuspended !== nextIsSuspended ||
        existing.analysisCredits !== nextAnalysisCredits ||
        existing.fittingCredits !== nextFittingCredits;

      if (!needsPatch) {
        return { user: stripUserSecret(existing), isNew: false };
      }

      if (hasPostgresConfig) {
        const updatedRes = await queryPg(
          `UPDATE users
              SET kakao_id = $1,
                  gujero_vendor_id = $2,
                  role = $3,
                  plan_tier = $4,
                  is_suspended = $5,
                  analysis_credits = $6,
                  fitting_credits = $7
            WHERE id = $8
            RETURNING *`,
          [
            nextKakaoId,
            nextGujeroVendorId,
            nextRole,
            nextPlanTier,
            nextIsSuspended,
            nextAnalysisCredits,
            nextFittingCredits,
            existing.id,
          ]
        );
        const updatedUser = updatedRes.rows[0] ? mapPgRowToUser(updatedRes.rows[0]) : existing;
        return { user: stripUserSecret(updatedUser), isNew: false };
      }

      const db = ensureLocalDbLoaded();
      const target = db.users.find((u) => u.id === existing.id);
      if (target) {
        target.kakaoId = nextKakaoId;
        target.gujeroVendorId = nextGujeroVendorId;
        target.role = nextRole;
        target.planTier = nextPlanTier;
        target.isSuspended = nextIsSuspended;
        target.analysisCredits = nextAnalysisCredits;
        target.fittingCredits = nextFittingCredits;
        persistLocalDb();
        return { user: stripUserSecret(target), isNew: false };
      }
      return { user: stripUserSecret(existing), isNew: false };
    }

    // 2) 신규 카카오 회원 생성 (이메일 중복/미제공 시 안전 내부 이메일 자동 부여)
    const fallbackEmail = `${loginUsername}@kakao.gujefit.local`;
    const looksLikeValidEmail = Boolean(rawEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail));
    let resolvedEmail = fallbackEmail;
    if (looksLikeValidEmail) {
      const dupEmail = await this.findUserByLogin(rawEmail);
      if (!dupEmail) {
        resolvedEmail = rawEmail;
      }
    }

    // 소셜 전용 계정은 직접 비밀번호 로그인을 사용하지 않으므로 24바이트 난수로 안전 해시를 생성합니다.
    const passwordHash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
    const shopName = (nickname ? `${nickname} 스토어` : `${loginUsername} 스토어`).slice(0, 100);
    const isSuperAdmin = isProtectedSuperAdminUsername(loginUsername);
    const initialRole: 'user' | 'admin' = isSuperAdmin ? 'admin' : 'user';
    const initialPlanTier: 'free' | 'starter' | 'pro' = isSuperAdmin ? 'pro' : 'free';
    const initialAnalysisCredits = isSuperAdmin ? 99999 : INITIAL_FREE_ANALYSIS_CREDITS;
    const initialFittingCredits = isSuperAdmin ? 99999 : INITIAL_FREE_FITTING_CREDITS;
    const analysisGrantReason = isSuperAdmin
      ? '슈퍼관리자 기본 분석 크레딧 지급'
      : '신규 가입 무료 체험 지급';
    const fittingGrantReason = isSuperAdmin
      ? '슈퍼관리자 기본 착샷 크레딧 지급'
      : '신규 가입 무료 착샷 지급';

    if (hasPostgresConfig) {
      try {
        const res = await queryPg(
          `INSERT INTO users (
             username, email, password_hash, shop_name, role, plan_tier,
             analysis_credits, fitting_credits, gujero_vendor_id, kakao_id
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING *`,
          [
            loginUsername,
            resolvedEmail,
            passwordHash,
            shopName,
            initialRole,
            initialPlanTier,
            initialAnalysisCredits,
            initialFittingCredits,
            loginUsername,
            cleanKakaoId,
          ]
        );
        const created = mapPgRowToUser(res.rows[0]);
        await queryPg(
          `INSERT INTO credit_logs (user_id, credit_type, delta, balance_after, reason)
           VALUES ($1, 'analysis', $2, $2, $4),
                  ($1, 'fitting', $3, $3, $5)`,
          [
            created.id,
            initialAnalysisCredits,
            initialFittingCredits,
            analysisGrantReason,
            fittingGrantReason,
          ]
        );
        return { user: stripUserSecret(created), isNew: true };
      } catch (err: any) {
        // 중복 클릭 등으로 동시에 가입 요청이 들어온 경우 기존 계정을 안전하게 재조회해 반환합니다.
        if (err?.code === '23505') {
          const retry = await this.findUserByKakaoId(cleanKakaoId);
          if (retry) {
            return { user: stripUserSecret(retry), isNew: false };
          }
        }
        throw err;
      }
    }

    const db = ensureLocalDbLoaded();
    const newId = ++db.seq.user;
    const nowIso = new Date().toISOString();
    const rec: StoredUserRecord = {
      id: newId,
      username: loginUsername,
      email: resolvedEmail,
      passwordHash,
      shopName,
      role: initialRole,
      planTier: initialPlanTier,
      analysisCredits: initialAnalysisCredits,
      fittingCredits: initialFittingCredits,
      totalAnalyzedCount: 0,
      totalFittingCount: 0,
      gujeroVendorId: loginUsername,
      gujeroDiscountPercent: 0,
      customAnalysisPrompt: '',
      customCodeRule: '',
      marketFooterText: '',
      kakaoId: cleanKakaoId,
      pcHelperPairToken: '',
      automationConfig: normalizeMarketAutomationConfig(null),
      isSuspended: false,
      createdAt: nowIso,
    };
    db.users.push(rec);
    db.creditLogs.push(
      {
        id: ++db.seq.creditLog,
        userId: newId,
        creditType: 'analysis',
        delta: initialAnalysisCredits,
        balanceAfter: initialAnalysisCredits,
        reason: analysisGrantReason,
        createdAt: nowIso,
      },
      {
        id: ++db.seq.creditLog,
        userId: newId,
        creditType: 'fitting',
        delta: initialFittingCredits,
        balanceAfter: initialFittingCredits,
        reason: fittingGrantReason,
        createdAt: nowIso,
      }
    );
    persistLocalDb();
    return { user: stripUserSecret(rec), isNew: true };
  },

  /**
   * 직원·타 PC 공용 로그인용 아이디(선택)와 비밀번호를 설정·변경합니다.
   * - 카카오 연동 정보(`kakao_id`)와 구제로 연동 식별자(`gujero_vendor_id`)는 절대 덮어쓰지 않고 100% 보존합니다.
   * - 아이디가 변경된 경우 상품 테이블의 `username`도 함께 동기화해 데이터 일관성을 유지합니다.
   */
  async updateLoginCredentials(params: {
    userId: number;
    loginId?: string;
    passwordHash: string;
  }): Promise<UserProfile> {
    const current = await this.findUserById(params.userId);
    if (!current) {
      throw new Error('계정 정보를 찾을 수 없습니다.');
    }

    const trimmedLoginId = typeof params.loginId === 'string' ? params.loginId.trim() : '';
    const nextUsername = trimmedLoginId ? trimmedLoginId : current.username;
    const isChangingUsername = nextUsername.toLowerCase() !== current.username.toLowerCase();
    const resolvedUsername = isChangingUsername ? nextUsername : current.username;

    if (isChangingUsername) {
      if (isProtectedSuperAdminUsername(current.username)) {
        throw new Error(
          '보호된 슈퍼관리자 아이디는 변경할 수 없습니다. 비밀번호만 변경해 주세요.'
        );
      }
      if (!/^[a-zA-Z0-9_]{3,24}$/.test(nextUsername)) {
        throw new Error('로그인 아이디는 영문, 숫자, 밑줄(_) 조합 3~24자로 입력해 주세요.');
      }
      if (/^kakao_/i.test(nextUsername)) {
        throw new Error('kakao_로 시작하는 아이디는 시스템 예약 형식이라 사용할 수 없습니다.');
      }
      if (isProtectedSuperAdminUsername(nextUsername) && current.role !== 'admin') {
        throw new Error('사용할 수 없는 예약 로그인 아이디입니다.');
      }
    }

    if (hasPostgresConfig) {
      if (isChangingUsername) {
        const dupRes = await queryPg(
          'SELECT id FROM users WHERE LOWER(username) = LOWER($1) AND id <> $2 LIMIT 1',
          [resolvedUsername, params.userId]
        );
        if (dupRes.rows.length > 0) {
          throw new Error('이미 사용 중인 로그인 아이디입니다.');
        }
      }

      try {
        const updatedRes = await queryPg(
          `UPDATE users
              SET username = $1,
                  password_hash = $2
            WHERE id = $3
            RETURNING *`,
          [resolvedUsername, params.passwordHash, params.userId]
        );
        const updated = updatedRes.rows[0] ? mapPgRowToUser(updatedRes.rows[0]) : null;
        if (!updated) {
          throw new Error('계정 정보를 찾을 수 없습니다.');
        }
        if (isChangingUsername) {
          await queryPg('UPDATE products SET username = $1 WHERE user_id = $2', [
            resolvedUsername,
            params.userId,
          ]);
          markUserCatalogUpdated(params.userId);
        }
        return stripUserSecret(updated);
      } catch (err: any) {
        if (err?.code === '23505') {
          throw new Error('이미 사용 중인 로그인 아이디입니다.');
        }
        throw err;
      }
    }

    const db = ensureLocalDbLoaded();
    const target = db.users.find((u) => u.id === params.userId);
    if (!target) {
      throw new Error('계정 정보를 찾을 수 없습니다.');
    }

    if (isChangingUsername) {
      const targetLower = resolvedUsername.toLowerCase();
      const dup = db.users.some(
        (u) => u.id !== params.userId && u.username.toLowerCase() === targetLower
      );
      if (dup) {
        throw new Error('이미 사용 중인 로그인 아이디입니다.');
      }
    }

    // kakaoId, gujeroVendorId는 절대 건드리지 않고 username/passwordHash만 갱신합니다.
    target.username = resolvedUsername;
    target.passwordHash = params.passwordHash;

    if (isChangingUsername) {
      for (const product of db.products) {
        if (product.userId === params.userId) {
          product.username = resolvedUsername;
        }
      }
      markUserCatalogUpdated(params.userId);
    }

    persistLocalDb();
    return stripUserSecret(target);
  },

  /**
   * 기존 일반 계정에 카카오 계정을 연결합니다.
   * - 같은 카카오 ID를 가진 타 계정이 상품·주문 0건의 빈 껍데기 계정이라면 안전하게 삭제해 병합 충돌을 해소합니다.
   * - 상품·주문이 1건 이상 있거나, 비슈퍼관리자가 관리자 계정을 덮어쓰려는 경우는 에러로 차단합니다.
   * - 기존 `gujero_vendor_id`가 비어 있거나 일반 가입 시 자동 채워진 username 기본값과 같으면
   *   `kakao_${cleanKakaoId}`로 자동 정렬하고, 별도 지정한 입점자 ID가 있으면 보존합니다.
   */
  async linkKakaoToUser(userId: number, kakaoId: string): Promise<UserProfile> {
    const cleanKakaoId = String(kakaoId || '').replace(/[^0-9a-zA-Z_-]/g, '').trim();
    if (!cleanKakaoId) {
      throw new Error('유효한 카카오 사용자 식별자(ID)를 확인할 수 없습니다.');
    }

    const current = await this.findUserById(userId);
    if (!current) {
      throw new Error('계정 정보를 찾을 수 없습니다.');
    }

    const kakaoUsername = `kakao_${cleanKakaoId}`;
    const existingGujero = String(current.gujeroVendorId || '').trim();
    // 기존 구제로 입점자 ID가 미설정이거나 일반 회원가입 기본값(username) 그대로라면 카카오 연동 규칙으로 자동 정렬합니다.
    const nextGujeroVendorId =
      !existingGujero || existingGujero.toLowerCase() === current.username.toLowerCase()
        ? kakaoUsername
        : existingGujero;
    const isCurrentSuperAdmin = isProtectedSuperAdminUsername(current.username);

    if (hasPostgresConfig) {
      const otherRes = await queryPg(
        `SELECT * FROM users
          WHERE id <> $1
            AND (kakao_id = $2 OR LOWER(username) = LOWER($3))`,
        [userId, cleanKakaoId, kakaoUsername]
      );

      const removableOtherIds: number[] = [];
      for (const row of otherRes.rows) {
        const other = mapPgRowToUser(row);
        const [prodCountRes, orderCountRes] = await Promise.all([
          queryPg('SELECT COUNT(*)::int AS cnt FROM products WHERE user_id = $1', [other.id]),
          queryPg('SELECT COUNT(*)::int AS cnt FROM orders_shipping WHERE user_id = $1', [
            other.id,
          ]),
        ]);
        const otherProductCount = Number(prodCountRes.rows[0]?.cnt || 0);
        const otherOrderCount = Number(orderCountRes.rows[0]?.cnt || 0);
        const isOtherProtectedOrAdmin =
          other.role === 'admin' || isProtectedSuperAdminUsername(other.username);

        if (
          (isOtherProtectedOrAdmin && !isCurrentSuperAdmin) ||
          otherProductCount > 0 ||
          otherOrderCount > 0
        ) {
          throw new Error(
            '이미 상품이나 주문이 등록된 다른 구제핏 계정에 연결된 카카오 계정입니다.'
          );
        }
        removableOtherIds.push(other.id);
      }

      for (const otherId of removableOtherIds) {
        await queryPg('DELETE FROM users WHERE id = $1', [otherId]);
      }

      const updatedRes = await queryPg(
        `UPDATE users
            SET kakao_id = $1,
                gujero_vendor_id = $2
          WHERE id = $3
          RETURNING *`,
        [cleanKakaoId, nextGujeroVendorId, userId]
      );
      const updated = updatedRes.rows[0] ? mapPgRowToUser(updatedRes.rows[0]) : null;
      if (!updated) {
        throw new Error('계정 정보를 찾을 수 없습니다.');
      }
      return stripUserSecret(updated);
    }

    const db = ensureLocalDbLoaded();
    const target = db.users.find((u) => u.id === userId);
    if (!target) {
      throw new Error('계정 정보를 찾을 수 없습니다.');
    }

    const kakaoUsernameLower = kakaoUsername.toLowerCase();
    const others = db.users.filter(
      (u) =>
        u.id !== userId &&
        (String(u.kakaoId || '').trim() === cleanKakaoId ||
          u.username.toLowerCase() === kakaoUsernameLower)
    );

    const removableOtherIdSet = new Set<number>();
    for (const other of others) {
      const otherProductCount = db.products.filter((p) => p.userId === other.id).length;
      const otherOrderCount = db.orders.filter((o) => o.userId === other.id).length;
      const isOtherProtectedOrAdmin =
        other.role === 'admin' || isProtectedSuperAdminUsername(other.username);

      if (
        (isOtherProtectedOrAdmin && !isCurrentSuperAdmin) ||
        otherProductCount > 0 ||
        otherOrderCount > 0
      ) {
        throw new Error(
          '이미 상품이나 주문이 등록된 다른 구제핏 계정에 연결된 카카오 계정입니다.'
        );
      }
      removableOtherIdSet.add(other.id);
    }

    if (removableOtherIdSet.size > 0) {
      db.users = db.users.filter((u) => !removableOtherIdSet.has(u.id));
      db.creditLogs = db.creditLogs.filter((c) => !removableOtherIdSet.has(c.userId));
      db.platformConnections = db.platformConnections.filter(
        (c) => !removableOtherIdSet.has(c.userId)
      );
      db.modelArchives = (db.modelArchives || []).filter(
        (a) => !removableOtherIdSet.has(a.userId)
      );
      db.customers = (db.customers || []).filter(
        (c) => !removableOtherIdSet.has(c.userId)
      );
      db.pcHelperJobs = (db.pcHelperJobs || []).filter(
        (j) => !removableOtherIdSet.has(j.userId)
      );
      // PostgreSQL의 product_folders(user_id ON DELETE CASCADE)와 대칭이 되도록 삭제 계정의 폴더를 함께 정리합니다.
      db.folders = (db.folders || []).filter(
        (f) => !removableOtherIdSet.has(f.userId)
      );
    }

    target.kakaoId = cleanKakaoId;
    target.gujeroVendorId = nextGujeroVendorId;
    persistLocalDb();
    return stripUserSecret(target);
  },

  async updateUserSettings(
    userId: number,
    patch: Partial<{
      shopName: string;
      gujeroVendorId: string;
      gujeroDiscountPercent: number;
      customAnalysisPrompt: string;
      customCodeRule: string;
      marketFooterText: string;
      planTier: 'free' | 'starter' | 'pro';
      isSuspended: boolean;
      role: 'user' | 'admin';
    }>
  ): Promise<UserProfile | null> {
    if (hasPostgresConfig) {
      const current = await this.findUserById(userId);
      if (!current) return null;
      // undefined가 전달된 미수정 필드가 기존 DB 값을 덮어쓰지 않도록 명시적으로 병합합니다.
      const merged = {
        shopName: patch.shopName !== undefined ? patch.shopName : current.shopName,
        gujeroVendorId:
          patch.gujeroVendorId !== undefined ? patch.gujeroVendorId : current.gujeroVendorId,
        gujeroDiscountPercent:
          patch.gujeroDiscountPercent !== undefined
            ? patch.gujeroDiscountPercent
            : current.gujeroDiscountPercent,
        customAnalysisPrompt:
          patch.customAnalysisPrompt !== undefined
            ? patch.customAnalysisPrompt
            : current.customAnalysisPrompt,
        customCodeRule:
          patch.customCodeRule !== undefined ? patch.customCodeRule : current.customCodeRule,
        marketFooterText:
          patch.marketFooterText !== undefined ? patch.marketFooterText : current.marketFooterText,
        planTier: patch.planTier !== undefined ? patch.planTier : current.planTier,
        isSuspended:
          patch.isSuspended !== undefined ? Boolean(patch.isSuspended) : current.isSuspended,
        role: patch.role === 'admin' || patch.role === 'user' ? patch.role : current.role,
      };
      const res = await queryPg(
        `UPDATE users SET
           shop_name = $1,
           gujero_vendor_id = $2,
           gujero_discount_percent = $3,
           custom_analysis_prompt = $4,
           custom_code_rule = $5,
           market_footer_text = $6,
           plan_tier = $7,
           is_suspended = $8,
           role = $9
         WHERE id = $10 RETURNING *`,
        [
          merged.shopName,
          merged.gujeroVendorId,
          Math.max(0, Math.min(90, Math.round(Number(merged.gujeroDiscountPercent) || 0))),
          merged.customAnalysisPrompt,
          merged.customCodeRule,
          merged.marketFooterText,
          merged.planTier,
          merged.isSuspended,
          merged.role,
          userId,
        ]
      );
      return res.rows[0] ? stripUserSecret(mapPgRowToUser(res.rows[0])) : null;
    }

    const db = ensureLocalDbLoaded();
    const target = db.users.find((u) => u.id === userId);
    if (!target) return null;
    if (patch.shopName !== undefined) target.shopName = patch.shopName;
    if (patch.gujeroVendorId !== undefined) target.gujeroVendorId = patch.gujeroVendorId;
    if (patch.gujeroDiscountPercent !== undefined) {
      target.gujeroDiscountPercent = Math.max(
        0,
        Math.min(90, Math.round(Number(patch.gujeroDiscountPercent) || 0))
      );
    }
    if (patch.customAnalysisPrompt !== undefined) {
      target.customAnalysisPrompt = patch.customAnalysisPrompt;
    }
    if (patch.customCodeRule !== undefined) target.customCodeRule = patch.customCodeRule;
    if (patch.marketFooterText !== undefined) target.marketFooterText = patch.marketFooterText;
    if (patch.planTier !== undefined) target.planTier = patch.planTier;
    if (patch.isSuspended !== undefined) target.isSuspended = Boolean(patch.isSuspended);
    if (patch.role === 'admin' || patch.role === 'user') target.role = patch.role;
    persistLocalDb();
    return stripUserSecret(target);
  },

  /**
   * 멀티마켓 예약 자동화(매일 상단업 · 미판매 장기상품 자동 순환) 설정 저장
   * - 입력값을 단일 정규화 함수로 검증·클램핑한 뒤 PostgreSQL과 로컬 JSON에 동일 규격으로 영구 저장합니다.
   */
  async updateUserAutomationConfig(
    userId: number,
    config: MarketAutomationConfig
  ): Promise<UserProfile> {
    const normalized = normalizeMarketAutomationConfig(config);

    if (hasPostgresConfig) {
      const res = await queryPg(
        `UPDATE users
            SET automation_config_json = $1
          WHERE id = $2
          RETURNING *`,
        [JSON.stringify(normalized), userId]
      );
      if (!res.rows[0]) {
        throw new Error('계정 정보를 찾을 수 없습니다.');
      }
      return stripUserSecret(mapPgRowToUser(res.rows[0]));
    }

    const db = ensureLocalDbLoaded();
    const target = db.users.find((u) => u.id === userId);
    if (!target) {
      throw new Error('계정 정보를 찾을 수 없습니다.');
    }
    target.automationConfig = normalized;
    persistLocalDb();
    return stripUserSecret(target);
  },

  /**
   * 매일 상단업 또는 미판매 장기상품 자동 순환 스케줄이 1개 이상 활성화된 정상(비정지) 회원 목록을 조회합니다.
   * - 백그라운드 자동화 스케줄러가 매 틱(1분)마다 실행 대상을 탐색할 때 사용합니다.
   */
  async listUsersWithAutomationEnabled(): Promise<UserProfile[]> {
    if (hasPostgresConfig) {
      const res = await queryPg(
        `SELECT * FROM users
          WHERE COALESCE(is_suspended, false) = false
            AND automation_config_json IS NOT NULL
            AND automation_config_json <> ''
            AND automation_config_json <> '{}'
          ORDER BY id ASC`
      );
      return res.rows
        .map(mapPgRowToUser)
        .filter((u) => {
          const cfg = normalizeMarketAutomationConfig(u.automationConfig);
          return cfg.dailyBump.enabled === true || cfg.staleRotation.enabled === true;
        })
        .map(stripUserSecret);
    }

    const db = ensureLocalDbLoaded();
    return db.users
      .filter((u) => {
        if (u.isSuspended) return false;
        const cfg = normalizeMarketAutomationConfig(u.automationConfig);
        return cfg.dailyBump.enabled === true || cfg.staleRotation.enabled === true;
      })
      .sort((a, b) => a.id - b.id)
      .map(stripUserSecret);
  },

  /**
   * 크레딧 차감·환불·충전 원자적 처리
   * - delta가 음수일 때 잔액이 부족하면 에러를 던져 초과 차감을 원천 방지합니다.
   * - 선차감 시 incrementUsage=true로 올린 누적 사용량은 실패 자동 환불 시 decrementUsage=true로 정확히 원복합니다.
   */
  async adjustCredits(params: {
    userId: number;
    creditType: 'analysis' | 'fitting';
    delta: number;
    reason: string;
    incrementUsage?: boolean;
    decrementUsage?: boolean;
  }): Promise<{ analysisCredits: number; fittingCredits: number }> {
    const { userId, creditType, delta, reason, incrementUsage, decrementUsage } = params;
    const usageInc = incrementUsage ? 1 : decrementUsage ? -1 : 0;

    if (hasPostgresConfig) {
      const col = creditType === 'analysis' ? 'analysis_credits' : 'fitting_credits';
      const usageCol = creditType === 'analysis' ? 'total_analyzed_count' : 'total_fitting_count';
      const user = await this.findUserById(userId);
      if (!user) throw new Error('사용자를 찾을 수 없습니다.');

      if (user.role !== 'admin') {
        const currentBal = creditType === 'analysis' ? user.analysisCredits : user.fittingCredits;
        if (delta < 0 && currentBal + delta < 0) {
          throw new Error(
            creditType === 'analysis'
              ? '잔여 AI 상품분석 크레딧이 부족합니다. 상단 플랜/충전 안내를 확인해 주세요.'
              : '잔여 AI 모델착샷 크레딧이 부족합니다. 상단 플랜/충전 안내를 확인해 주세요.'
          );
        }
      }

      const effectiveDelta = user.role === 'admin' && delta < 0 ? 0 : delta;
      const res = await queryPg(
        `UPDATE users
         SET ${col} = GREATEST(0, ${col} + $1),
             ${usageCol} = GREATEST(0, ${usageCol} + $2)
         WHERE id = $3
         RETURNING analysis_credits, fitting_credits`,
        [effectiveDelta, usageInc, userId]
      );
      const updated = res.rows[0];
      const balAfter =
        creditType === 'analysis'
          ? Number(updated.analysis_credits)
          : Number(updated.fitting_credits);
      await queryPg(
        `INSERT INTO credit_logs (user_id, credit_type, delta, balance_after, reason)
         VALUES ($1, $2, $3, $4, $5)`,
        [userId, creditType, effectiveDelta, balAfter, reason]
      );
      return {
        analysisCredits: Number(updated.analysis_credits),
        fittingCredits: Number(updated.fitting_credits),
      };
    }

    const db = ensureLocalDbLoaded();
    const user = db.users.find((u) => u.id === userId);
    if (!user) throw new Error('사용자를 찾을 수 없습니다.');

    if (user.role !== 'admin') {
      const currentBal = creditType === 'analysis' ? user.analysisCredits : user.fittingCredits;
      if (delta < 0 && currentBal + delta < 0) {
        throw new Error(
          creditType === 'analysis'
            ? '잔여 AI 상품분석 크레딧이 부족합니다.'
            : '잔여 AI 모델착샷 크레딧이 부족합니다.'
        );
      }
    }

    const effectiveDelta = user.role === 'admin' && delta < 0 ? 0 : delta;
    if (creditType === 'analysis') {
      user.analysisCredits = Math.max(0, user.analysisCredits + effectiveDelta);
      if (usageInc !== 0) {
        user.totalAnalyzedCount = Math.max(0, Number(user.totalAnalyzedCount || 0) + usageInc);
      }
    } else {
      user.fittingCredits = Math.max(0, user.fittingCredits + effectiveDelta);
      if (usageInc !== 0) {
        user.totalFittingCount = Math.max(0, Number(user.totalFittingCount || 0) + usageInc);
      }
    }
    const balanceAfter =
      creditType === 'analysis' ? user.analysisCredits : user.fittingCredits;
    db.creditLogs.push({
      id: ++db.seq.creditLog,
      userId,
      creditType,
      delta: effectiveDelta,
      balanceAfter,
      reason,
      createdAt: new Date().toISOString(),
    });
    persistLocalDb();
    return {
      analysisCredits: user.analysisCredits,
      fittingCredits: user.fittingCredits,
    };
  },

  async listAllUsers(): Promise<UserProfile[]> {
    if (hasPostgresConfig) {
      const res = await queryPg('SELECT * FROM users ORDER BY id DESC');
      return res.rows.map((r) => stripUserSecret(mapPgRowToUser(r)));
    }
    const db = ensureLocalDbLoaded();
    return [...db.users].sort((a, b) => b.id - a.id).map(stripUserSecret);
  },

  /**
   * 관리자 대시보드용 전체 회원 목록 + 아이디별 AI 사용량(오늘·프리미엄·스탠다드·예상 원가) 및 요약 합계 조회
   * - PostgreSQL과 로컬 JSON 모두 한국 표준시(KST, UTC+9) 자정 기준으로 오늘 사용량을 산출합니다.
   */
  async listAllUsersWithUsageStats(): Promise<{
    users: AdminUserRow[];
    summary: AdminUsersSummary;
  }> {
    if (hasPostgresConfig) {
      const [usersRes, usageRes] = await Promise.all([
        queryPg('SELECT * FROM users ORDER BY id DESC'),
        queryPg(
          `SELECT
             user_id,
             COUNT(*) FILTER (
               WHERE feature IN ('product_analysis', 'analysis')
                 AND created_at::timestamptz >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Seoul') AT TIME ZONE 'Asia/Seoul')
             )::int AS analysis_today_count,
             COUNT(*) FILTER (
               WHERE feature = 'ai_fitting'
             )::int AS fitting_premium_count,
             COUNT(*) FILTER (
               WHERE feature = 'ai_fitting_vton'
             )::int AS fitting_vton_count,
             COUNT(*) FILTER (
               WHERE feature IN ('ai_fitting', 'ai_fitting_vton')
                 AND created_at::timestamptz >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Seoul') AT TIME ZONE 'Asia/Seoul')
             )::int AS fitting_today_count
           FROM ai_token_usage
           WHERE user_id > 0
           GROUP BY user_id`
        ),
      ]);

      const aggByUserId = new Map<number, RawTokenUsageAgg>();
      for (const r of usageRes.rows) {
        aggByUserId.set(Number(r.user_id), {
          analysisTodayCount: Number(r.analysis_today_count || 0),
          fittingTodayCount: Number(r.fitting_today_count || 0),
          fittingPremiumCount: Number(r.fitting_premium_count || 0),
          fittingVtonCount: Number(r.fitting_vton_count || 0),
        });
      }

      const rows: AdminUserRow[] = usersRes.rows.map((r) => {
        const rawUser = mapPgRowToUser(r);
        const profile = stripUserSecret(rawUser);
        const rawKakaoId = String(rawUser.kakaoId || '').trim();
        return {
          ...profile,
          ...(rawKakaoId ? { kakaoLoginId: `kakao_${rawKakaoId}` } : {}),
          usageStats: buildAdminUserUsageStats(profile, aggByUserId.get(profile.id)),
        };
      });

      return { users: rows, summary: summarizeAdminUserRows(rows) };
    }

    const db = ensureLocalDbLoaded();
    const kstTodayStartMs = getKstTodayStartMs();
    const aggByUserId = new Map<number, RawTokenUsageAgg>();

    for (const log of db.tokenLogs || []) {
      const uid = Number(log.userId || 0);
      if (uid <= 0) continue;
      let agg = aggByUserId.get(uid);
      if (!agg) {
        agg = {
          analysisTodayCount: 0,
          fittingTodayCount: 0,
          fittingPremiumCount: 0,
          fittingVtonCount: 0,
        };
        aggByUserId.set(uid, agg);
      }

      const createdMs = Date.parse(String(log.createdAt || ''));
      const isToday = Number.isFinite(createdMs) && createdMs >= kstTodayStartMs;
      const feature = String(log.feature || '').trim();

      if (feature === 'product_analysis' || feature === 'analysis') {
        if (isToday) agg.analysisTodayCount += 1;
      } else if (feature === 'ai_fitting') {
        agg.fittingPremiumCount += 1;
        if (isToday) agg.fittingTodayCount += 1;
      } else if (feature === 'ai_fitting_vton') {
        agg.fittingVtonCount += 1;
        if (isToday) agg.fittingTodayCount += 1;
      }
    }

    const rows: AdminUserRow[] = [...db.users]
      .sort((a, b) => b.id - a.id)
      .map((u) => {
        const profile = stripUserSecret(u);
        const rawKakaoId = String(u.kakaoId || '').trim();
        return {
          ...profile,
          ...(rawKakaoId ? { kakaoLoginId: `kakao_${rawKakaoId}` } : {}),
          usageStats: buildAdminUserUsageStats(profile, aggByUserId.get(profile.id)),
        };
      });

    return { users: rows, summary: summarizeAdminUserRows(rows) };
  },

  /**
   * 특정 회원의 누적 AI 분석·착샷 카운트를 0으로 초기화합니다.
   * - 감사 추적 무결성을 위해 credit_logs 및 ai_token_usage 원장은 삭제하지 않고 보존합니다.
   */
  async resetUserUsageCounts(
    userId: number,
    target: 'analysis' | 'fitting' | 'all'
  ): Promise<UserProfile | null> {
    if (hasPostgresConfig) {
      const setClause =
        target === 'analysis'
          ? 'total_analyzed_count = 0'
          : target === 'fitting'
            ? 'total_fitting_count = 0'
            : 'total_analyzed_count = 0, total_fitting_count = 0';
      const res = await queryPg(`UPDATE users SET ${setClause} WHERE id = $1 RETURNING *`, [
        userId,
      ]);
      return res.rows[0] ? stripUserSecret(mapPgRowToUser(res.rows[0])) : null;
    }

    const db = ensureLocalDbLoaded();
    const user = db.users.find((u) => u.id === userId);
    if (!user) return null;
    if (target === 'analysis' || target === 'all') {
      user.totalAnalyzedCount = 0;
    }
    if (target === 'fitting' || target === 'all') {
      user.totalFittingCount = 0;
    }
    persistLocalDb();
    return stripUserSecret(user);
  },

  // ==================== PRODUCTS ====================
  async createDraftProduct(params: {
    userId: number;
    username: string;
    images: ProductImageItem[];
    realSize: string;
    condition: string;
    defect: string;
    authenticity: string;
    salePrice: number;
    manualCodePrefix?: string;
    manualProductCode?: string;
    includeCodeInTitle?: boolean;
    /**
     * 저장할 폴더
     * - undefined: 사용자의 작업 폴더(activeFolderId)에 저장
     * - number: 해당 폴더 (본인 소유가 아니거나 없는 폴더면 미분류로 안전 처리)
     * - null: 미분류
     */
    folderId?: number | null;
  }): Promise<ProductItem> {
    const nowIso = new Date().toISOString();
    const cleanManualCode = String(params.manualProductCode || '').trim().slice(0, 60);
    const includeCodeInTitle = params.includeCodeInTitle !== false;
    const targetFolderId = await this.resolveDraftFolderId(params.userId, params.folderId);

    /**
     * 관리품번 결정 우선순위: 직접 입력 > (레거시) 접두사 + 순번 > 폴더 규칙 자동 발급 > 빈 문자열
     * - 직접 입력이 있으면 폴더 일련번호를 소모하지 않도록 자동 발급을 아예 호출하지 않습니다.
     */
    const resolveProductCode = async (nextSeq: number): Promise<string> => {
      if (cleanManualCode) return cleanManualCode;
      if (params.manualCodePrefix) {
        return `${params.manualCodePrefix}-${String(nextSeq).padStart(4, '0')}`;
      }
      try {
        return await this.issueNextFolderSerialCode(params.userId, targetFolderId);
      } catch (err: any) {
        // 일련번호 최대치 도달 등으로 자동 발급이 실패해도 상품 등록 자체(선차감 크레딧 포함)는 막지 않고
        // 관리품번만 비워 둡니다. 사장님은 상세 화면에서 직접 입력하거나 폴더 시작 번호를 바꿀 수 있습니다.
        console.warn('[FolderCode] 자동 관리품번 발급 실패, 빈 품번으로 등록합니다:', err?.message || err);
        return '';
      }
    };

    if (hasPostgresConfig) {
      const seqRes = await queryPg(
        'SELECT COALESCE(MAX(seq_num), 0) AS max_seq FROM products WHERE user_id = $1',
        [params.userId]
      );
      const nextSeq = Number(seqRes.rows[0]?.max_seq || 0) + 1;
      // 관리품번(productCode)은 직접 입력 · 접두사 · 폴더 자동 발급 중 하나로 채우고, 모두 없으면 빈 문자열로 유지합니다.
      const tempCode = await resolveProductCode(nextSeq);
      const thumb = params.images[0]?.url || '';
      const ins = await queryPg(
        `INSERT INTO products (
           user_id, username, product_code, seq_num, analysis_status, status,
           product_name, real_size, condition, defect, authenticity, sale_price,
           images_json, thumbnail_url, style_code, price_research_json, include_code_in_title, market_meta_json, fitting_history_json,
           folder_id, code_history_json
         ) VALUES ($1,$2,$3,$4,'analyzing','onsale',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         RETURNING *`,
        [
          params.userId,
          params.username,
          tempCode,
          nextSeq,
          `AI 분석 대기 중... (#${nextSeq})`,
          params.realSize,
          params.condition || '사용감 적음',
          params.defect,
          params.authenticity || '정가품모름',
          params.salePrice || 0,
          JSON.stringify(params.images),
          thumb,
          '',
          '',
          includeCodeInTitle,
          '{}',
          '[]',
          targetFolderId,
          '[]',
        ]
      );
      markUserCatalogUpdated(params.userId);
      return mapPgRowToProduct(ins.rows[0]);
    }

    const db = ensureLocalDbLoaded();
    const userProducts = db.products.filter((p) => p.userId === params.userId);
    const maxSeq = userProducts.reduce((acc, p) => Math.max(acc, p.seqNum || 0), 0);
    const nextSeq = maxSeq + 1;
    // PostgreSQL 경로와 100% 동일한 우선순위(직접 입력 > 접두사 > 폴더 자동 발급 > '')로 관리품번을 정합니다.
    const tempCode = await resolveProductCode(nextSeq);

    const draft: ProductItem = {
      id: ++db.seq.product,
      userId: params.userId,
      username: params.username,
      productCode: tempCode,
      includeCodeInTitle,
      seqNum: nextSeq,
      analysisStatus: 'analyzing',
      analysisError: '',
      status: 'onsale',
      gender: '남성',
      targetGroup: '남성',
      color: '',
      material: '',
      brand: '',
      styleCode: '',
      authenticity: params.authenticity || '정가품모름',
      category: '',
      productName: `AI 분석 대기 중... (#${nextSeq})`,
      size: '',
      realSize: params.realSize || '',
      condition: params.condition || '사용감 적음',
      defect: params.defect || '',
      originalPrice: 0,
      salePrice: params.salePrice || 0,
      shortDescription: '',
      marketDescription: '',
      snsCaption: '',
      hashtags: '',
      style: '',
      season: 'sl',
      nameEN: '',
      nameTH: '',
      descEN: '',
      descTH: '',
      images: params.images,
      thumbnailUrl: params.images[0]?.url || '',
      fittingHistory: [],
      priceResearch: null,
      gujeroStatus: '',
      naverProductNo: '',
      cafe24ProductNo: '',
      bunjangExportedAt: '',
      bunjangPid: '',
      joongnaPid: '',
      fruitsPid: '',
      charanPid: '',
      marketMeta: {},
      folderId: targetFolderId,
      codeHistory: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    db.products.push(draft);
    persistLocalDb();
    markUserCatalogUpdated(params.userId);
    return draft;
  },

  /**
   * 상품 ID만으로 단건 조회 (관리자 권한 확인이 필요한 라우트에서 소유자 검증 전에 사용)
   */
  async findProductById(productId: number): Promise<ProductItem | null> {
    if (!Number.isInteger(productId) || productId <= 0) return null;
    if (hasPostgresConfig) {
      const res = await queryPg('SELECT * FROM products WHERE id = $1 LIMIT 1', [productId]);
      return res.rows[0] ? mapPgRowToProduct(res.rows[0]) : null;
    }
    const db = ensureLocalDbLoaded();
    const found = db.products.find((p) => p.id === productId);
    return found ? normalizeLocalProduct(found) : null;
  },

  async getProductById(userId: number, productId: number): Promise<ProductItem | null> {
    if (hasPostgresConfig) {
      const res = await queryPg('SELECT * FROM products WHERE id = $1 AND user_id = $2 LIMIT 1', [
        productId,
        userId,
      ]);
      return res.rows[0] ? mapPgRowToProduct(res.rows[0]) : null;
    }
    const db = ensureLocalDbLoaded();
    const found = db.products.find((p) => p.id === productId && p.userId === userId);
    return found ? normalizeLocalProduct(found) : null;
  },

  async listProducts(userId: number): Promise<ProductItem[]> {
    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT * FROM products WHERE user_id = $1 ORDER BY seq_num DESC, id DESC',
        [userId]
      );
      return res.rows.map(mapPgRowToProduct);
    }
    const db = ensureLocalDbLoaded();
    return db.products
      .filter((p) => p.userId === userId)
      .sort((a, b) => b.seqNum - a.seqNum || b.id - a.id)
      .map(normalizeLocalProduct);
  },

  async updateProduct(
    userId: number,
    productId: number,
    patch: Partial<Omit<ProductItem, 'id' | 'userId' | 'username' | 'createdAt'>>
  ): Promise<ProductItem | null> {
    const existing = await this.getProductById(userId, productId);
    if (!existing) return null;

    const merged: ProductItem = {
      ...existing,
      ...patch,
      // 관리품번을 빈 문자열('')로 명시적으로 비우는 수정도 허용해 기존 값이 되살아나지 않도록 합니다.
      productCode:
        patch.productCode !== undefined
          ? String(patch.productCode ?? '').trim().slice(0, 60)
          : String(existing.productCode || ''),
      // false를 명시적으로 저장할 수 있도록 || 연산자 대신 엄격 비교(!== false)를 사용합니다.
      includeCodeInTitle:
        patch.includeCodeInTitle !== undefined
          ? Boolean(patch.includeCodeInTitle)
          : existing.includeCodeInTitle !== false,
      styleCode:
        patch.styleCode !== undefined
          ? String(patch.styleCode ?? '').trim().slice(0, 120)
          : String(existing.styleCode || ''),
      priceResearch:
        patch.priceResearch !== undefined
          ? patch.priceResearch
          : existing.priceResearch ?? null,
      bunjangPid:
        patch.bunjangPid !== undefined
          ? String(patch.bunjangPid ?? '').trim().slice(0, 100)
          : String(existing.bunjangPid || ''),
      joongnaPid:
        patch.joongnaPid !== undefined
          ? String(patch.joongnaPid ?? '').trim().slice(0, 100)
          : String(existing.joongnaPid || ''),
      fruitsPid:
        patch.fruitsPid !== undefined
          ? String(patch.fruitsPid ?? '').trim().slice(0, 100)
          : String(existing.fruitsPid || ''),
      charanPid:
        patch.charanPid !== undefined
          ? String(patch.charanPid ?? '').trim().slice(0, 100)
          : String(existing.charanPid || ''),
      marketMeta:
        patch.marketMeta !== undefined
          ? parseProductMarketMeta(patch.marketMeta)
          : parseProductMarketMeta(existing.marketMeta),
      fittingHistory:
        patch.fittingHistory !== undefined
          ? parseProductFittingHistory(patch.fittingHistory)
          : parseProductFittingHistory(existing.fittingHistory),
      thumbnailUrl:
        patch.thumbnailUrl !== undefined
          ? patch.thumbnailUrl
          : patch.images
          ? patch.images[0]?.url || existing.thumbnailUrl
          : existing.thumbnailUrl,
      updatedAt: new Date().toISOString(),
    };

    if (hasPostgresConfig) {
      const res = await queryPg(
        `UPDATE products SET
           product_code = $1,
           analysis_status = $2,
           analysis_error = $3,
           status = $4,
           gender = $5,
           brand = $6,
           authenticity = $7,
           category = $8,
           product_name = $9,
           size = $10,
           real_size = $11,
           condition = $12,
           defect = $13,
           original_price = $14,
           sale_price = $15,
           short_description = $16,
           market_description = $17,
           sns_caption = $18,
           hashtags = $19,
           style = $20,
           season = $21,
           name_en = $22,
           name_th = $23,
           desc_en = $24,
           desc_th = $25,
           images_json = $26,
           thumbnail_url = $27,
           gujero_status = $28,
           naver_product_no = $29,
           cafe24_product_no = $30,
           bunjang_exported_at = $31,
           target_group = $32,
           color = $33,
           material = $34,
           style_code = $35,
           price_research_json = $36,
           include_code_in_title = $37,
           bunjang_pid = $38,
           joongna_pid = $39,
           fruits_pid = $40,
           charan_pid = $41,
           market_meta_json = $42,
           fitting_history_json = $43,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $44 AND user_id = $45
         RETURNING *`,
        [
          merged.productCode,
          merged.analysisStatus,
          merged.analysisError || '',
          merged.status,
          merged.gender,
          merged.brand,
          merged.authenticity,
          merged.category,
          merged.productName,
          merged.size,
          merged.realSize,
          merged.condition,
          merged.defect,
          merged.originalPrice,
          merged.salePrice,
          merged.shortDescription,
          merged.marketDescription,
          merged.snsCaption,
          merged.hashtags,
          merged.style,
          merged.season,
          merged.nameEN,
          merged.nameTH,
          merged.descEN,
          merged.descTH,
          JSON.stringify(merged.images),
          merged.thumbnailUrl,
          merged.gujeroStatus,
          merged.naverProductNo,
          merged.cafe24ProductNo,
          merged.bunjangExportedAt,
          merged.targetGroup || '남성',
          merged.color || '',
          merged.material || '',
          merged.styleCode || '',
          serializePriceResearch(merged.priceResearch),
          merged.includeCodeInTitle !== false,
          merged.bunjangPid || '',
          merged.joongnaPid || '',
          merged.fruitsPid || '',
          merged.charanPid || '',
          serializeProductMarketMeta(merged.marketMeta),
          serializeProductFittingHistory(merged.fittingHistory),
          productId,
          userId,
        ]
      );
      markUserCatalogUpdated(userId);
      return res.rows[0] ? mapPgRowToProduct(res.rows[0]) : null;
    }

    const db = ensureLocalDbLoaded();
    const idx = db.products.findIndex((p) => p.id === productId && p.userId === userId);
    if (idx === -1) return null;
    db.products[idx] = merged;
    persistLocalDb();
    markUserCatalogUpdated(userId);
    return normalizeLocalProduct(merged);
  },

  /**
   * 상품의 채널별 업로드·상단업·순환(삭제→재업로드) 이벤트 시각 및 누적 순환 횟수를 안전하게 병합 기록합니다.
   * - 다른 채널의 기존 메타데이터를 덮어쓰지 않고 해당 채널 키만 원자적으로 갱신하며,
   *   PostgreSQL에서는 `market_meta_json` 컬럼만 선택 갱신해 동시 상품 편집과 충돌하지 않도록 보호합니다.
   */
  async recordProductMarketEvent(
    userId: number,
    productId: number,
    channel: WorkspaceChannelKey,
    event: 'uploaded' | 'bumped' | 'rotated',
    timestampIso?: string
  ): Promise<ProductItem | null> {
    if (!Number.isInteger(productId) || productId <= 0) return null;
    if (!VALID_WORKSPACE_CHANNELS.has(channel)) return null;

    const existing = await this.getProductById(userId, productId);
    if (!existing) return null;

    const ts =
      typeof timestampIso === 'string' && timestampIso.trim()
        ? timestampIso.trim()
        : new Date().toISOString();
    const prevMeta = parseProductMarketMeta(existing.marketMeta);

    const uploadedAt: Partial<Record<WorkspaceChannelKey, string>> = {
      ...(prevMeta.uploadedAt || {}),
    };
    const bumpedAt: Partial<Record<AutoUploadMarket, string>> = {
      ...(prevMeta.bumpedAt || {}),
    };
    const rotatedCount: Partial<Record<WorkspaceChannelKey, number>> = {
      ...(prevMeta.rotatedCount || {}),
    };

    if (event === 'uploaded') {
      uploadedAt[channel] = ts;
    } else if (event === 'bumped') {
      if (VALID_AUTO_UPLOAD_MARKETS.has(channel as AutoUploadMarket)) {
        bumpedAt[channel as AutoUploadMarket] = ts;
      }
    } else if (event === 'rotated') {
      // 순환(삭제→재업로드) 완료 시 업로드 기준 시각을 갱신해 다음날 즉시 재순환되는 무한 루프를 방지합니다.
      uploadedAt[channel] = ts;
      rotatedCount[channel] = Math.max(0, Number(rotatedCount[channel] || 0)) + 1;
    }

    const nextMeta: ProductMarketMeta = {};
    if (Object.keys(uploadedAt).length > 0) nextMeta.uploadedAt = uploadedAt;
    if (Object.keys(bumpedAt).length > 0) nextMeta.bumpedAt = bumpedAt;
    if (Object.keys(rotatedCount).length > 0) nextMeta.rotatedCount = rotatedCount;

    if (hasPostgresConfig) {
      const res = await queryPg(
        `UPDATE products
            SET market_meta_json = $1,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = $2 AND user_id = $3
          RETURNING *`,
        [serializeProductMarketMeta(nextMeta), productId, userId]
      );
      markUserCatalogUpdated(userId);
      return res.rows[0] ? mapPgRowToProduct(res.rows[0]) : null;
    }

    const db = ensureLocalDbLoaded();
    const target = db.products.find((p) => p.id === productId && p.userId === userId);
    if (!target) return null;
    target.marketMeta = nextMeta;
    target.updatedAt = new Date().toISOString();
    persistLocalDb();
    markUserCatalogUpdated(userId);
    return normalizeLocalProduct(target);
  },

  async deleteProducts(userId: number, productIds: number[]): Promise<number> {
    if (!productIds.length) return 0;
    if (hasPostgresConfig) {
      const res = await queryPg(
        'DELETE FROM products WHERE user_id = $1 AND id = ANY($2::int[])',
        [userId, productIds]
      );
      markUserCatalogUpdated(userId);
      return res.rowCount || 0;
    }
    const db = ensureLocalDbLoaded();
    const idSet = new Set(productIds);
    const before = db.products.length;
    db.products = db.products.filter((p) => !(p.userId === userId && idSet.has(p.id)));
    persistLocalDb();
    markUserCatalogUpdated(userId);
    return before - db.products.length;
  },

  // ==================== CUSTOM FOLDERS & AUTO PRODUCT CODE ====================
  /**
   * 사장님 맞춤 폴더 목록 (정렬: sortOrder → id)
   */
  async listFolders(userId: number): Promise<ProductFolder[]> {
    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT * FROM product_folders WHERE user_id = $1 ORDER BY sort_order ASC, id ASC',
        [userId]
      );
      return res.rows.map(mapPgRowToFolder);
    }
    const db = ensureLocalDbLoaded();
    return db.folders
      .filter((f) => f.userId === userId)
      .map(normalizeLocalFolder)
      .sort(sortFolders);
  },

  /**
   * GET /api/folders 응답 본문 (폴더 · 품번 규칙 · 작업 폴더 · 폴더별 직속 상품 수)
   * - 작업 폴더가 이미 삭제된 폴더를 가리키면 null(미분류)로 내려 화면이 깨지지 않게 합니다.
   */
  async getFolderTree(userId: number): Promise<Omit<FolderTreeResponse, 'success'>> {
    const [folders, user, counts] = await Promise.all([
      this.listFolders(userId),
      this.findUserById(userId),
      this.countProductsByFolder(userId),
    ]);
    if (!user) throw new FolderStoreError('계정 정보를 찾을 수 없습니다.', 404);
    const activeId = parseNullableFolderId(user.activeFolderId);
    return {
      folders,
      settings: normalizeProductCodeSettings(user.productCodeSettings),
      activeFolderId: findOwnedFolder(folders, activeId)?.id ?? null,
      counts,
    };
  },

  /**
   * 폴더별 직속 상품 수 (키: 폴더 ID 문자열, 미분류 또는 사라진 폴더를 가리키는 상품은 'root')
   */
  async countProductsByFolder(userId: number): Promise<Record<string, number>> {
    const folders = await this.listFolders(userId);
    const folderIdSet = new Set(folders.map((f) => f.id));
    const counts: Record<string, number> = { root: 0 };
    const addCount = (rawFolderId: unknown, amount: number) => {
      const fid = parseNullableFolderId(rawFolderId);
      const key = fid !== null && folderIdSet.has(fid) ? String(fid) : 'root';
      counts[key] = (counts[key] || 0) + amount;
    };

    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT folder_id, COUNT(*)::int AS cnt FROM products WHERE user_id = $1 GROUP BY folder_id',
        [userId]
      );
      for (const row of res.rows) addCount(row.folder_id, Number(row.cnt || 0));
      return counts;
    }
    const db = ensureLocalDbLoaded();
    for (const p of db.products) {
      if (p.userId === userId) addCount(p.folderId, 1);
    }
    return counts;
  },

  /**
   * 새 폴더 생성
   * - 이름 필수 · 같은 위치 이름 중복 금지(대소문자 무시) · 최대 6단계 · 사용자당 최대 2,000개
   */
  async createFolder(
    userId: number,
    input: { name: unknown; parentId: number | null; code?: unknown; nextSerial?: unknown }
  ): Promise<ProductFolder> {
    const name = sanitizeFolderName(input.name);
    if (!name) throw new FolderStoreError('폴더 이름을 입력해 주세요.');
    const parentId = parseNullableFolderId(input.parentId);

    const folders = await this.listFolders(userId);
    if (folders.length >= MAX_FOLDERS_PER_USER) {
      throw new FolderStoreError(
        `폴더는 계정당 최대 ${MAX_FOLDERS_PER_USER.toLocaleString('ko-KR')}개까지 만들 수 있습니다.`
      );
    }
    if (parentId !== null && !findOwnedFolder(folders, parentId)) {
      throw new FolderStoreError('상위 폴더를 찾을 수 없습니다.', 404);
    }
    if (getFolderDepth(folders, parentId) + 1 > MAX_FOLDER_DEPTH) {
      throw new FolderStoreError(`폴더는 최대 ${MAX_FOLDER_DEPTH}단계까지 만들 수 있습니다.`);
    }
    if (hasSiblingNameConflict(folders, parentId, name)) {
      throw new FolderStoreError('같은 위치에 같은 이름의 폴더가 이미 있습니다.');
    }

    const code = sanitizeFolderCode(input.code);
    const nextSerial = sanitizeSerialNumber(input.nextSerial, 1);
    const sortOrder =
      folders
        .filter((f) => f.parentId === parentId)
        .reduce((acc, f) => Math.max(acc, f.sortOrder), 0) + 1;

    if (hasPostgresConfig) {
      const res = await queryPg(
        `INSERT INTO product_folders (user_id, parent_id, name, code, next_serial, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [userId, parentId, name, code, nextSerial, sortOrder]
      );
      markUserCatalogUpdated(userId);
      return mapPgRowToFolder(res.rows[0]);
    }

    const db = ensureLocalDbLoaded();
    const nowIso = new Date().toISOString();
    const folder: ProductFolder = {
      id: ++db.seq.folder,
      userId,
      parentId,
      name,
      code,
      nextSerial,
      sortOrder,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    db.folders.push(folder);
    persistLocalDb();
    markUserCatalogUpdated(userId);
    return normalizeLocalFolder(folder);
  },

  /**
   * 폴더 부분 수정 (이름 · 코드 · 상위 폴더 이동 · 다음 시작 번호)
   * - 상위 폴더 변경 시 순환(자기 하위로 이동)과 깊이 6단계 초과를 validateFolderMove로 차단합니다.
   * - nextSerial을 보내지 않으면 PostgreSQL에서 COALESCE로 현재 카운터를 그대로 유지해
   *   이름만 바꾸는 사이 다른 기기에서 발급된 번호가 되돌아가지 않게 합니다.
   */
  async updateFolder(
    userId: number,
    folderId: number,
    patch: { name?: unknown; code?: unknown; parentId?: number | null; nextSerial?: unknown }
  ): Promise<ProductFolder> {
    const folders = await this.listFolders(userId);
    const target = findOwnedFolder(folders, folderId);
    if (!target) throw new FolderStoreError('폴더를 찾을 수 없습니다.', 404);

    let name = target.name;
    if (patch.name !== undefined) {
      name = sanitizeFolderName(patch.name);
      if (!name) throw new FolderStoreError('폴더 이름을 입력해 주세요.');
    }
    const code = patch.code !== undefined ? sanitizeFolderCode(patch.code) : target.code;
    const nextSerial =
      patch.nextSerial !== undefined
        ? sanitizeSerialNumber(patch.nextSerial, target.nextSerial)
        : null;

    let parentId = target.parentId;
    let sortOrder = target.sortOrder;
    if (patch.parentId !== undefined) {
      const requestedParent = parseNullableFolderId(patch.parentId);
      if (requestedParent !== null && !findOwnedFolder(folders, requestedParent)) {
        throw new FolderStoreError('옮길 상위 폴더를 찾을 수 없습니다.', 404);
      }
      const moveCheck = validateFolderMove(folders, target.id, requestedParent);
      if (!moveCheck.ok) throw new FolderStoreError(moveCheck.error);
      if (requestedParent !== target.parentId) {
        parentId = requestedParent;
        sortOrder =
          folders
            .filter((f) => f.parentId === requestedParent && f.id !== target.id)
            .reduce((acc, f) => Math.max(acc, f.sortOrder), 0) + 1;
      }
    }

    if (hasSiblingNameConflict(folders, parentId, name, target.id)) {
      throw new FolderStoreError('같은 위치에 같은 이름의 폴더가 이미 있습니다.');
    }

    if (hasPostgresConfig) {
      const res = await queryPg(
        `UPDATE product_folders
            SET name = $1,
                code = $2,
                parent_id = $3,
                sort_order = $4,
                next_serial = COALESCE($5::int, next_serial),
                updated_at = NOW()
          WHERE id = $6 AND user_id = $7
          RETURNING *`,
        [name, code, parentId, sortOrder, nextSerial, target.id, userId]
      );
      if (!res.rows[0]) throw new FolderStoreError('폴더를 찾을 수 없습니다.', 404);
      markUserCatalogUpdated(userId);
      return mapPgRowToFolder(res.rows[0]);
    }

    const db = ensureLocalDbLoaded();
    const record = db.folders.find((f) => f.id === target.id && f.userId === userId);
    if (!record) throw new FolderStoreError('폴더를 찾을 수 없습니다.', 404);
    record.name = name;
    record.code = code;
    record.parentId = parentId;
    record.sortOrder = sortOrder;
    if (nextSerial !== null) record.nextSerial = nextSerial;
    record.updatedAt = new Date().toISOString();
    persistLocalDb();
    markUserCatalogUpdated(userId);
    return normalizeLocalFolder(record);
  },

  /**
   * 폴더 삭제
   * - move_up: 이 폴더 1개만 삭제. 직속 하위 폴더는 한 단계 위(없으면 루트)로 재배치(이름 겹치면 ` (2)` 접미),
   *            직속 상품은 상위 폴더(없으면 미분류)로 이동하며 관리품번은 그대로 유지합니다.
   * - delete_all: 하위 폴더 전체와 그 안의 상품을 모두 삭제합니다(기존 상품 일괄삭제 로직 재사용).
   * - 작업 폴더가 삭제된 폴더를 가리키면 상위 폴더(없으면 미분류)로 자동 보정합니다.
   */
  async deleteFolder(
    userId: number,
    folderId: number,
    mode: FolderDeleteMode
  ): Promise<{ deletedFolderIds: number[]; movedProductCount: number; deletedProductCount: number }> {
    const folders = await this.listFolders(userId);
    const target = findOwnedFolder(folders, folderId);
    if (!target) throw new FolderStoreError('폴더를 찾을 수 없습니다.', 404);
    const parentId = findOwnedFolder(folders, target.parentId)?.id ?? null;

    let deletedFolderIds: number[] = [];
    let movedProductCount = 0;
    let deletedProductCount = 0;

    if (mode === 'delete_all') {
      deletedFolderIds = collectDescendantFolderIds(folders, target.id);
      const idSet = new Set(deletedFolderIds);
      let productIds: number[];
      if (hasPostgresConfig) {
        const res = await queryPg(
          'SELECT id FROM products WHERE user_id = $1 AND folder_id = ANY($2::int[])',
          [userId, deletedFolderIds]
        );
        productIds = res.rows.map((r) => Number(r.id));
      } else {
        const db = ensureLocalDbLoaded();
        productIds = db.products
          .filter((p) => p.userId === userId && idSet.has(parseNullableFolderId(p.folderId) ?? -1))
          .map((p) => p.id);
      }
      // 상품 삭제는 기존 일괄삭제(deleteProducts)와 동일 경로를 사용해 부수효과를 하나로 유지합니다.
      deletedProductCount = await this.deleteProducts(userId, productIds);

      if (hasPostgresConfig) {
        await queryPg('DELETE FROM product_folders WHERE user_id = $1 AND id = ANY($2::int[])', [
          userId,
          deletedFolderIds,
        ]);
      } else {
        const db = ensureLocalDbLoaded();
        db.folders = db.folders.filter((f) => !(f.userId === userId && idSet.has(f.id)));
        persistLocalDb();
      }
    } else {
      deletedFolderIds = [target.id];
      // 한 단계 위로 올라갈 하위 폴더의 이름 충돌을 피하기 위해, 도착 위치의 기존 이름을 먼저 수집합니다.
      const takenLower = new Set(
        folders
          .filter((f) => f.parentId === parentId && f.id !== target.id)
          .map((f) => f.name.toLowerCase())
      );
      const children = folders.filter((f) => f.parentId === target.id);
      const renamedChildren = children.map((child) => {
        const uniqueName = makeUniqueFolderName(child.name, takenLower);
        takenLower.add(uniqueName.toLowerCase());
        return { id: child.id, name: uniqueName };
      });

      if (hasPostgresConfig) {
        // 순서: 상품 이동 → 하위 폴더 재배치 → 폴더 삭제 (중간 실패 시에도 상품이 사라진 폴더에 묶이지 않도록)
        const moved = await queryPg(
          `UPDATE products SET folder_id = $1, updated_at = CURRENT_TIMESTAMP
            WHERE user_id = $2 AND folder_id = $3`,
          [parentId, userId, target.id]
        );
        movedProductCount = moved.rowCount || 0;
        for (const child of renamedChildren) {
          await queryPg(
            `UPDATE product_folders SET parent_id = $1, name = $2, updated_at = NOW()
              WHERE id = $3 AND user_id = $4`,
            [parentId, child.name, child.id, userId]
          );
        }
        await queryPg('DELETE FROM product_folders WHERE id = $1 AND user_id = $2', [
          target.id,
          userId,
        ]);
      } else {
        const db = ensureLocalDbLoaded();
        const nowIso = new Date().toISOString();
        for (const p of db.products) {
          if (p.userId === userId && parseNullableFolderId(p.folderId) === target.id) {
            p.folderId = parentId;
            p.updatedAt = nowIso;
            movedProductCount += 1;
          }
        }
        const renameMap = new Map(renamedChildren.map((c) => [c.id, c.name]));
        for (const f of db.folders) {
          if (f.userId === userId && renameMap.has(f.id)) {
            f.parentId = parentId;
            f.name = renameMap.get(f.id)!;
            f.updatedAt = nowIso;
          }
        }
        db.folders = db.folders.filter((f) => !(f.userId === userId && f.id === target.id));
        persistLocalDb();
      }
    }

    // 작업 폴더 자동 보정: 삭제된 폴더를 가리키면 상위 폴더(없으면 미분류)로 옮깁니다.
    const user = await this.findUserById(userId);
    const activeId = parseNullableFolderId(user?.activeFolderId);
    if (activeId !== null && deletedFolderIds.includes(activeId)) {
      await this.writeActiveFolderId(userId, parentId);
    }

    markUserCatalogUpdated(userId);
    return { deletedFolderIds, movedProductCount, deletedProductCount };
  },

  /** 품번 규칙(일련번호 자릿수 · 구분자) 조회 — 저장값이 없거나 손상되면 기본값(3자리 · 구분자 없음) */
  async getProductCodeSettings(userId: number): Promise<ProductCodeSettings> {
    const user = await this.findUserById(userId);
    return normalizeProductCodeSettings(user?.productCodeSettings);
  },

  async saveProductCodeSettings(userId: number, raw: unknown): Promise<ProductCodeSettings> {
    const settings = normalizeProductCodeSettings(raw);
    if (hasPostgresConfig) {
      const res = await queryPg(
        'UPDATE users SET product_code_settings_json = $1 WHERE id = $2 RETURNING id',
        [JSON.stringify(settings), userId]
      );
      if (!res.rows[0]) throw new FolderStoreError('계정 정보를 찾을 수 없습니다.', 404);
    } else {
      const db = ensureLocalDbLoaded();
      const target = db.users.find((u) => u.id === userId);
      if (!target) throw new FolderStoreError('계정 정보를 찾을 수 없습니다.', 404);
      target.productCodeSettings = settings;
      persistLocalDb();
    }
    markUserCatalogUpdated(userId);
    return settings;
  },

  /**
   * 작업 폴더 지정 (null = 미분류). PC와 모바일이 서버의 같은 값을 공유합니다.
   */
  async setActiveFolder(userId: number, folderId: number | null): Promise<number | null> {
    const cleanId = parseNullableFolderId(folderId);
    if (cleanId !== null) {
      const folders = await this.listFolders(userId);
      if (!findOwnedFolder(folders, cleanId)) {
        throw new FolderStoreError('작업 폴더로 지정할 폴더를 찾을 수 없습니다.', 404);
      }
    }
    await this.writeActiveFolderId(userId, cleanId);
    markUserCatalogUpdated(userId);
    return cleanId;
  },

  /** 작업 폴더 값 저장 (소유권 검증은 호출부 책임) */
  async writeActiveFolderId(userId: number, folderId: number | null): Promise<void> {
    if (hasPostgresConfig) {
      const res = await queryPg('UPDATE users SET active_folder_id = $1 WHERE id = $2 RETURNING id', [
        folderId,
        userId,
      ]);
      if (!res.rows[0]) throw new FolderStoreError('계정 정보를 찾을 수 없습니다.', 404);
      return;
    }
    const db = ensureLocalDbLoaded();
    const target = db.users.find((u) => u.id === userId);
    if (!target) throw new FolderStoreError('계정 정보를 찾을 수 없습니다.', 404);
    target.activeFolderId = folderId;
    persistLocalDb();
  },

  /**
   * 새 상품을 저장할 폴더를 결정합니다.
   * - undefined면 작업 폴더, 숫자면 그 폴더, null이면 미분류.
   * - 본인 소유가 아니거나 사라진 폴더는 오류 대신 미분류(null)로 안전하게 처리해 등록 자체가 막히지 않게 합니다.
   */
  async resolveDraftFolderId(
    userId: number,
    requested: number | null | undefined
  ): Promise<number | null> {
    let candidate: number | null;
    if (requested === undefined) {
      const user = await this.findUserById(userId);
      candidate = parseNullableFolderId(user?.activeFolderId);
    } else {
      candidate = parseNullableFolderId(requested);
    }
    if (candidate === null) return null;
    const folders = await this.listFolders(userId);
    return findOwnedFolder(folders, candidate)?.id ?? null;
  },

  /**
   * 폴더 규칙에 따른 다음 관리품번을 원자적으로 발급합니다.
   * - 경로에 폴더 코드가 하나도 없으면 ''(자동 품번 없음)을 반환합니다.
   * - PostgreSQL: `UPDATE ... SET next_serial = next_serial + 1 RETURNING` 한 문장으로 카운터를 올려
   *   PC와 폰이 동시에 등록해도 같은 일련번호를 두 번 받지 않습니다.
   * - 같은 계정에 이미 같은 품번(대소문자 무시)이 있으면 다음 번호로 건너뜁니다(최대 10,000회).
   * - 품번 문자열 조합은 화면 미리보기와 같은 shared/productCodeRules 함수만 사용합니다.
   */
  async issueNextFolderSerialCode(userId: number, folderId: number | null): Promise<string> {
    if (folderId === null) return '';
    const folders = await this.listFolders(userId);
    const folderPath = buildFolderPath(folders, folderId);
    const leaf = folderPath[folderPath.length - 1];
    if (!leaf) return '';
    const settings = await this.getProductCodeSettings(userId);
    const prefix = buildFolderCodePrefix(folderPath, settings);
    if (!prefix) return '';

    const overflowError = () =>
      new FolderStoreError(
        `폴더 '${leaf.name}'의 일련번호가 최대치(${MAX_SERIAL_NUMBER.toLocaleString('ko-KR')})에 도달했습니다. 새 폴더를 만들어 주세요.`
      );

    if (hasPostgresConfig) {
      // 접두어로 시작하는 기존 품번만 미리 모아 두고, 건너뛰기 판정은 메모리에서 수행해 왕복 쿼리를 줄입니다.
      const takenRes = await queryPg(
        `SELECT UPPER(product_code) AS code FROM products
          WHERE user_id = $1 AND UPPER(product_code) LIKE $2 ESCAPE '!'`,
        [userId, `${escapeSqlLikePattern(prefix.toUpperCase())}%`]
      );
      const taken = new Set<string>(
        takenRes.rows.map((r) => String(r.code || '').trim()).filter(Boolean)
      );
      for (let attempt = 0; attempt < MAX_SERIAL_SKIP_ATTEMPTS; attempt++) {
        const res = await queryPg(
          `UPDATE product_folders
              SET next_serial = next_serial + 1, updated_at = NOW()
            WHERE id = $1 AND user_id = $2
            RETURNING next_serial - 1 AS issued`,
          [leaf.id, userId]
        );
        if (!res.rows[0]) return '';
        const issued = Math.floor(Number(res.rows[0].issued));
        if (!Number.isFinite(issued) || issued > MAX_SERIAL_NUMBER) throw overflowError();
        const code = formatAutoProductCode(prefix, Math.max(1, issued), settings);
        if (code && !taken.has(code.toUpperCase())) return code;
      }
      throw new FolderStoreError('사용 가능한 관리품번을 찾지 못했습니다. 시작 번호를 바꿔 주세요.');
    }

    // 로컬 JSON: Node 단일 스레드에서 await 없이 동기로 처리되므로 발급 도중 다른 요청이 끼어들 수 없습니다.
    const db = ensureLocalDbLoaded();
    const record = db.folders.find((f) => f.id === leaf.id && f.userId === userId);
    if (!record) return '';
    const taken = new Set<string>(
      db.products
        .filter((p) => p.userId === userId)
        .map((p) => String(p.productCode || '').trim().toUpperCase())
        .filter(Boolean)
    );
    for (let attempt = 0; attempt < MAX_SERIAL_SKIP_ATTEMPTS; attempt++) {
      const rawSerial = Math.floor(Number(record.nextSerial));
      const serial = Number.isFinite(rawSerial) && rawSerial >= 1 ? rawSerial : 1;
      if (serial > MAX_SERIAL_NUMBER) {
        persistLocalDb();
        throw overflowError();
      }
      record.nextSerial = serial + 1;
      record.updatedAt = new Date().toISOString();
      const code = formatAutoProductCode(prefix, serial, settings);
      if (code && !taken.has(code.toUpperCase())) {
        persistLocalDb();
        return code;
      }
    }
    persistLocalDb();
    throw new FolderStoreError('사용 가능한 관리품번을 찾지 못했습니다. 시작 번호를 바꿔 주세요.');
  },

  /**
   * 상품을 다른 폴더(null = 미분류)로 옮깁니다.
   * - keep: 폴더만 바꾸고 관리품번은 그대로 두며 keptCodeCount로 집계합니다.
   * - reissue: 대상 폴더 규칙으로 새 품번을 발급하고 이전 품번은 codeHistory 맨 앞에 보관합니다.
   *   대상 위치가 미분류(null)이거나 폴더 경로에 코드가 없으면 기존 품번을 codeHistory 맨 앞에 보관한 뒤
   *   기본 순번 표시용 빈 품번('')으로 초기화해 reissuedCount로 집계합니다(이미 품번이 비어 있으면 keptCodeCount).
   * - 이미 대상 폴더에 있는 상품은 일련번호를 낭비하지 않도록 품번을 다시 발급하지 않습니다(탐색기의 같은 폴더 붙여넣기와 동일).
   * - 통합 순번(seqNum) 오름차순으로 처리해 새 품번도 등록 순서대로 매겨지게 합니다.
   */
  async moveProductsToFolder(
    userId: number,
    productIds: number[],
    targetFolderId: number | null,
    codeMode: FolderMoveCodeMode
  ): Promise<{
    movedCount: number;
    reissuedCount: number;
    keptCodeCount: number;
    products: ProductItem[];
  }> {
    const ids = Array.from(
      new Set(productIds.map((n) => Math.floor(Number(n))).filter((n) => Number.isInteger(n) && n > 0))
    );
    if (ids.length === 0) throw new FolderStoreError('이동할 상품을 선택해 주세요.');

    const cleanTarget = parseNullableFolderId(targetFolderId);
    if (cleanTarget !== null) {
      const folders = await this.listFolders(userId);
      if (!findOwnedFolder(folders, cleanTarget)) {
        throw new FolderStoreError('옮길 폴더를 찾을 수 없습니다.', 404);
      }
    }

    // 본인 상품만, 통합 순번 오름차순으로 가져옵니다.
    let ownedProducts: ProductItem[];
    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT * FROM products WHERE user_id = $1 AND id = ANY($2::int[]) ORDER BY seq_num ASC, id ASC',
        [userId, ids]
      );
      ownedProducts = res.rows.map(mapPgRowToProduct);
    } else {
      const idSet = new Set(ids);
      const db = ensureLocalDbLoaded();
      ownedProducts = db.products
        .filter((p) => p.userId === userId && idSet.has(p.id))
        .sort((a, b) => a.seqNum - b.seqNum || a.id - b.id)
        .map(normalizeLocalProduct);
    }

    let reissuedCount = 0;
    let keptCodeCount = 0;
    const resultProducts: ProductItem[] = [];

    for (const product of ownedProducts) {
      const currentFolderId = parseNullableFolderId(product.folderId);
      let nextCode = String(product.productCode || '');
      let nextHistory = parseCodeHistory(product.codeHistory);

      if (codeMode === 'reissue') {
        if (currentFolderId === cleanTarget) {
          keptCodeCount += 1;
        } else {
          const issued = await this.issueNextFolderSerialCode(userId, cleanTarget);
          if (issued) {
            nextHistory = prependCodeHistory(nextHistory, nextCode, issued);
            nextCode = issued;
            reissuedCount += 1;
          } else if (nextCode.trim()) {
            // 대상 위치가 미분류(null)이거나 코드 없는 폴더이면 이전 품번을 이력에 남기고 기본 순번(빈 품번)으로 초기화합니다.
            nextHistory = prependCodeHistory(nextHistory, nextCode, '');
            nextCode = '';
            reissuedCount += 1;
          } else {
            keptCodeCount += 1;
          }
        }
      } else {
        // codeMode === 'keep'인 경우에도 기존 품번 유지 건수가 누락되지 않도록 keptCodeCount를 집계합니다.
        keptCodeCount += 1;
      }

      if (hasPostgresConfig) {
        const res = await queryPg(
          `UPDATE products
              SET folder_id = $1,
                  product_code = $2,
                  code_history_json = $3,
                  updated_at = CURRENT_TIMESTAMP
            WHERE id = $4 AND user_id = $5
            RETURNING *`,
          [cleanTarget, nextCode, JSON.stringify(nextHistory), product.id, userId]
        );
        if (res.rows[0]) resultProducts.push(mapPgRowToProduct(res.rows[0]));
      } else {
        const db = ensureLocalDbLoaded();
        const record = db.products.find((p) => p.id === product.id && p.userId === userId);
        if (!record) continue;
        record.folderId = cleanTarget;
        record.productCode = nextCode;
        record.codeHistory = nextHistory;
        record.updatedAt = new Date().toISOString();
        resultProducts.push(normalizeLocalProduct(record));
      }
    }

    if (!hasPostgresConfig) persistLocalDb();
    markUserCatalogUpdated(userId);
    return {
      movedCount: resultProducts.length,
      reissuedCount,
      keptCodeCount,
      products: resultProducts,
    };
  },

  // ==================== SHIPPING ORDERS ====================
  async ensureShippingOrderForSoldProduct(
    userId: number,
    product: ProductItem,
    salePlatform: string = '번개장터'
  ): Promise<ShippingOrderItem> {
    // 관리품번(productCode)이 비어 있는 상품도 배송 주문에서 식별 코드가 비지 않도록 순번 코드(seqNum)로 폴백합니다.
    const orderProductCode =
      String(product.productCode || '').trim() || String(product.seqNum || product.id);

    if (hasPostgresConfig) {
      const existing = await queryPg(
        'SELECT * FROM orders_shipping WHERE user_id = $1 AND product_id = $2 LIMIT 1',
        [userId, product.id]
      );
      if (existing.rows[0]) {
        const upd = await queryPg(
          `UPDATE orders_shipping SET product_code = $1, product_name = $2, thumbnail_url = $3, sold_price = $4
           WHERE id = $5 RETURNING *`,
          [
            orderProductCode,
            product.productName,
            product.thumbnailUrl,
            product.salePrice,
            existing.rows[0].id,
          ]
        );
        return mapPgRowToOrder(upd.rows[0]);
      }
      const ins = await queryPg(
        `INSERT INTO orders_shipping (
           user_id, product_id, product_code, product_name, thumbnail_url, sale_platform, sold_price
         ) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [
          userId,
          product.id,
          orderProductCode,
          product.productName,
          product.thumbnailUrl,
          salePlatform,
          product.salePrice,
        ]
      );
      return mapPgRowToOrder(ins.rows[0]);
    }

    const db = ensureLocalDbLoaded();
    const existing = db.orders.find((o) => o.userId === userId && o.productId === product.id);
    if (existing) {
      existing.productCode = orderProductCode;
      existing.productName = product.productName;
      existing.thumbnailUrl = product.thumbnailUrl;
      existing.soldPrice = product.salePrice;
      persistLocalDb();
      return normalizeLocalOrder(existing);
    }
    const created: ShippingOrderItem = {
      id: ++db.seq.order,
      userId,
      productId: product.id,
      productCode: orderProductCode,
      productName: product.productName,
      thumbnailUrl: product.thumbnailUrl,
      salePlatform,
      soldPrice: product.salePrice,
      buyerName: '',
      buyerNickname: '',
      buyerPhone: '',
      buyerZonecode: '',
      buyerAddress: '',
      buyerAddressDetail: '',
      buyerMemo: '',
      courierProvider: 'CJ',
      trackingNumber: '',
      shippingStatus: 'pending',
      soldAt: new Date().toISOString(),
      shippedAt: '',
      externalOrderId: '',
      externalProductOrderId: '',
      externalOrderStatus: '',
      dispatchedToMarketAt: '',
    };
    db.orders.push(created);
    persistLocalDb();
    return normalizeLocalOrder(created);
  },

  async listShippingOrders(userId: number): Promise<ShippingOrderItem[]> {
    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT * FROM orders_shipping WHERE user_id = $1 ORDER BY sold_at DESC, id DESC',
        [userId]
      );
      return res.rows.map(mapPgRowToOrder);
    }
    const db = ensureLocalDbLoaded();
    return db.orders
      .filter((o) => o.userId === userId)
      .sort((a, b) => {
        const timeDiff = new Date(b.soldAt || 0).getTime() - new Date(a.soldAt || 0).getTime();
        if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
        return b.id - a.id;
      })
      .map((o) => normalizeLocalOrder(o));
  },

  async getShippingOrderById(userId: number, orderId: number): Promise<ShippingOrderItem | null> {
    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT * FROM orders_shipping WHERE id = $1 AND user_id = $2 LIMIT 1',
        [orderId, userId]
      );
      return res.rows[0] ? mapPgRowToOrder(res.rows[0]) : null;
    }
    const db = ensureLocalDbLoaded();
    const found = db.orders.find((o) => o.id === orderId && o.userId === userId);
    return found ? normalizeLocalOrder(found) : null;
  },

  async updateShippingOrder(
    userId: number,
    orderId: number,
    patch: Partial<ShippingOrderItem>
  ): Promise<ShippingOrderItem | null> {
    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT * FROM orders_shipping WHERE id = $1 AND user_id = $2 LIMIT 1',
        [orderId, userId]
      );
      if (!res.rows[0]) return null;
      const cur = mapPgRowToOrder(res.rows[0]);
      const next = applyShippingOrderPatch(cur, patch);
      const upd = await queryPg(
        `UPDATE orders_shipping SET
           sale_platform = $1, sold_price = $2, buyer_name = $3, buyer_nickname = $4,
           buyer_phone = $5, buyer_zonecode = $6, buyer_address = $7, buyer_address_detail = $8,
           buyer_memo = $9, courier_provider = $10, tracking_number = $11, shipping_status = $12,
           shipped_at = $13, external_order_id = $14, external_product_order_id = $15,
           external_order_status = $16, dispatched_to_market_at = $17
         WHERE id = $18 AND user_id = $19 RETURNING *`,
        [
          next.salePlatform,
          next.soldPrice,
          next.buyerName,
          next.buyerNickname,
          next.buyerPhone,
          next.buyerZonecode,
          next.buyerAddress,
          next.buyerAddressDetail,
          next.buyerMemo,
          next.courierProvider,
          next.trackingNumber,
          next.shippingStatus,
          toPgTimestampOrNull(next.shippedAt),
          next.externalOrderId || '',
          next.externalProductOrderId || '',
          next.externalOrderStatus || '',
          toPgTimestampOrNull(next.dispatchedToMarketAt),
          orderId,
          userId,
        ]
      );
      return upd.rows[0] ? mapPgRowToOrder(upd.rows[0]) : null;
    }

    const db = ensureLocalDbLoaded();
    const target = db.orders.find((o) => o.id === orderId && o.userId === userId);
    if (!target) return null;
    const next = applyShippingOrderPatch(target, patch);
    Object.assign(target, next);
    persistLocalDb();
    return normalizeLocalOrder(target);
  },

  /**
   * 외부 오픈마켓(네이버 스마트스토어 등) 주문을 멱등 업서트합니다. (PG + 로컬 JSON 100% 대칭)
   * - 1순위: (userId, externalProductOrderId) 일치 행 병합 UPDATE
   * - 2순위: productId > 0이고 (userId, productId) 일치 & externalProductOrderId가 빈 수동 주문 행 병합 UPDATE
   * - 신규: 위 둘 다 없으면 INSERT (PG 동시 수집 경합 23505 발생 시 재조회 후 병합으로 복구)
   */
  async upsertExternalShippingOrder(
    userId: number,
    input: UpsertExternalShippingOrderInput
  ): Promise<{ order: ShippingOrderItem; isNew: boolean }> {
    const extPoid = String(input.externalProductOrderId || '').trim().slice(0, 80);

    if (hasPostgresConfig) {
      const updatePgRow = async (existingRow: any): Promise<{ order: ShippingOrderItem; isNew: boolean }> => {
        const cur = mapPgRowToOrder(existingRow);
        const merged = mergeExternalShippingOrder(cur, input);
        const upd = await queryPg(
          `UPDATE orders_shipping SET
             product_id = $1,
             product_code = $2,
             product_name = $3,
             thumbnail_url = $4,
             sale_platform = $5,
             sold_price = $6,
             buyer_name = $7,
             buyer_nickname = $8,
             buyer_phone = $9,
             buyer_zonecode = $10,
             buyer_address = $11,
             buyer_address_detail = $12,
             buyer_memo = $13,
             courier_provider = $14,
             tracking_number = $15,
             shipping_status = $16,
             sold_at = $17,
             shipped_at = $18,
             external_order_id = $19,
             external_product_order_id = $20,
             external_order_status = $21,
             dispatched_to_market_at = $22
           WHERE id = $23 AND user_id = $24
           RETURNING *`,
          [
            merged.productId,
            merged.productCode,
            merged.productName,
            merged.thumbnailUrl,
            merged.salePlatform,
            merged.soldPrice,
            merged.buyerName,
            merged.buyerNickname,
            merged.buyerPhone,
            merged.buyerZonecode,
            merged.buyerAddress,
            merged.buyerAddressDetail,
            merged.buyerMemo,
            merged.courierProvider,
            merged.trackingNumber,
            merged.shippingStatus,
            toPgTimestampOrNull(merged.soldAt) || new Date().toISOString(),
            toPgTimestampOrNull(merged.shippedAt),
            merged.externalOrderId || '',
            merged.externalProductOrderId || '',
            merged.externalOrderStatus || '',
            toPgTimestampOrNull(merged.dispatchedToMarketAt),
            cur.id,
            userId,
          ]
        );
        return { order: mapPgRowToOrder(upd.rows[0]), isNew: false };
      };

      // 1순위 매칭: (userId, externalProductOrderId)
      if (extPoid) {
        const byExtRes = await queryPg(
          `SELECT * FROM orders_shipping
            WHERE user_id = $1 AND external_product_order_id = $2
            LIMIT 1`,
          [userId, extPoid]
        );
        if (byExtRes.rows[0]) {
          return updatePgRow(byExtRes.rows[0]);
        }
      }

      // 2순위 매칭: (userId, productId) 중 아직 외부 주문번호가 묶이지 않은 기존 수동 주문
      if (input.productId > 0) {
        const byProdRes = await queryPg(
          `SELECT * FROM orders_shipping
            WHERE user_id = $1
              AND product_id = $2
              AND COALESCE(external_product_order_id, '') = ''
            ORDER BY id DESC
            LIMIT 1`,
          [userId, input.productId]
        );
        if (byProdRes.rows[0]) {
          return updatePgRow(byProdRes.rows[0]);
        }
      }

      // 신규 생성 (부분 유니크 인덱스 동시 경합 23505 시 1순위 재조회 후 병합으로 안전 복구)
      const createdData = buildNewExternalShippingOrder(userId, input);
      try {
        const ins = await queryPg(
          `INSERT INTO orders_shipping (
             user_id, product_id, product_code, product_name, thumbnail_url,
             sale_platform, sold_price, buyer_name, buyer_nickname, buyer_phone,
             buyer_zonecode, buyer_address, buyer_address_detail, buyer_memo,
             courier_provider, tracking_number, shipping_status, sold_at, shipped_at,
             external_order_id, external_product_order_id, external_order_status, dispatched_to_market_at
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9, $10,
             $11, $12, $13, $14,
             $15, $16, $17, $18, $19,
             $20, $21, $22, $23
           )
           RETURNING *`,
          [
            userId,
            createdData.productId,
            createdData.productCode,
            createdData.productName,
            createdData.thumbnailUrl,
            createdData.salePlatform,
            createdData.soldPrice,
            createdData.buyerName,
            createdData.buyerNickname,
            createdData.buyerPhone,
            createdData.buyerZonecode,
            createdData.buyerAddress,
            createdData.buyerAddressDetail,
            createdData.buyerMemo,
            createdData.courierProvider,
            createdData.trackingNumber,
            createdData.shippingStatus,
            toPgTimestampOrNull(createdData.soldAt) || new Date().toISOString(),
            toPgTimestampOrNull(createdData.shippedAt),
            createdData.externalOrderId || '',
            createdData.externalProductOrderId || '',
            createdData.externalOrderStatus || '',
            toPgTimestampOrNull(createdData.dispatchedToMarketAt),
          ]
        );
        return { order: mapPgRowToOrder(ins.rows[0]), isNew: true };
      } catch (err: any) {
        if (err?.code === '23505' && extPoid) {
          const retryRes = await queryPg(
            `SELECT * FROM orders_shipping
              WHERE user_id = $1 AND external_product_order_id = $2
              LIMIT 1`,
            [userId, extPoid]
          );
          if (retryRes.rows[0]) {
            return updatePgRow(retryRes.rows[0]);
          }
        }
        throw err;
      }
    }

    // 로컬 JSON DB 브랜치
    const db = ensureLocalDbLoaded();

    // 1순위 매칭: (userId, externalProductOrderId)
    let existing = extPoid
      ? db.orders.find(
          (o) =>
            o.userId === userId && String(o.externalProductOrderId || '').trim() === extPoid
        )
      : undefined;

    // 2순위 매칭: (userId, productId) 중 외부 주문번호가 비어 있는 최근 수동 주문
    if (!existing && input.productId > 0) {
      const candidates = db.orders.filter(
        (o) =>
          o.userId === userId &&
          o.productId === input.productId &&
          !String(o.externalProductOrderId || '').trim()
      );
      if (candidates.length > 0) {
        candidates.sort((a, b) => b.id - a.id);
        existing = candidates[0];
      }
    }

    if (existing) {
      const merged = mergeExternalShippingOrder(existing, input);
      Object.assign(existing, merged);
      persistLocalDb();
      return { order: normalizeLocalOrder(existing), isNew: false };
    }

    const created: ShippingOrderItem = {
      id: ++db.seq.order,
      ...buildNewExternalShippingOrder(userId, input),
    };
    db.orders.push(created);
    persistLocalDb();
    return { order: normalizeLocalOrder(created), isNew: true };
  },

  async removeShippingOrderByProduct(userId: number, productId: number): Promise<void> {
    if (hasPostgresConfig) {
      await queryPg('DELETE FROM orders_shipping WHERE user_id = $1 AND product_id = $2', [
        userId,
        productId,
      ]);
      return;
    }
    const db = ensureLocalDbLoaded();
    db.orders = db.orders.filter((o) => !(o.userId === userId && o.productId === productId));
    persistLocalDb();
  },

  // ==================== CUSTOMERS (CLOUD ADDRESS BOOK) ====================
  /**
   * 클라우드 고객 주소록 목록 조회 (최신 수정순 정렬 + 대소문자 무시 다중 필드 부분 일치 검색)
   * - PostgreSQL과 로컬 JSON DB가 검색 기준·정렬 우선순위 모두 100% 동일하게 동작하도록 구현합니다.
   */
  async listCustomers(userId: number, searchQuery?: string): Promise<CustomerRecord[]> {
    const q = String(searchQuery || '').trim();

    if (hasPostgresConfig) {
      if (!q) {
        const res = await queryPg(
          'SELECT * FROM customers WHERE user_id = $1 ORDER BY updated_at DESC, id DESC',
          [userId]
        );
        return res.rows.map(mapPgRowToCustomer);
      }

      const likePattern = `%${escapeSqlLikePattern(q)}%`;
      const qDigits = extractPhoneDigits(q);
      const phoneDigitsPattern =
        qDigits.length >= 3 && /^[0-9\s-]+$/.test(q) ? `%${qDigits}%` : '';

      const res = await queryPg(
        `SELECT * FROM customers
          WHERE user_id = $1
            AND (
              nickname ILIKE $2 ESCAPE '!'
              OR channel_handle ILIKE $2 ESCAPE '!'
              OR real_name ILIKE $2 ESCAPE '!'
              OR phone ILIKE $2 ESCAPE '!'
              OR address ILIKE $2 ESCAPE '!'
              OR address_detail ILIKE $2 ESCAPE '!'
              OR memo ILIKE $2 ESCAPE '!'
              OR ($3 <> '' AND REGEXP_REPLACE(phone, '[^0-9]', '', 'g') LIKE $3)
            )
          ORDER BY updated_at DESC, id DESC`,
        [userId, likePattern, phoneDigitsPattern]
      );
      return res.rows.map(mapPgRowToCustomer);
    }

    const db = ensureLocalDbLoaded();
    const lowerQ = q.toLowerCase();
    const qDigits = extractPhoneDigits(q);
    const matchPhoneDigits = qDigits.length >= 3 && /^[0-9\s-]+$/.test(q);

    return (db.customers || [])
      .filter((c) => {
        if (c.userId !== userId) return false;
        if (!lowerQ) return true;
        return (
          String(c.nickname || '').toLowerCase().includes(lowerQ) ||
          String(c.channelHandle || '').toLowerCase().includes(lowerQ) ||
          String(c.realName || '').toLowerCase().includes(lowerQ) ||
          String(c.phone || '').toLowerCase().includes(lowerQ) ||
          String(c.address || '').toLowerCase().includes(lowerQ) ||
          String(c.addressDetail || '').toLowerCase().includes(lowerQ) ||
          String(c.memo || '').toLowerCase().includes(lowerQ) ||
          (matchPhoneDigits && extractPhoneDigits(c.phone).includes(qDigits))
        );
      })
      .sort(compareCustomersDesc);
  },

  /**
   * 고객 주소록 안전 저장(Upsert)
   * - 동일 사용자 내에서 ① 닉네임(대소문자 무시) 일치 또는 ② 성함+숫자연락처 모두 비어 있지 않고 일치하는
   *   기존 고객이 있으면 빈 입력값은 기존 데이터를 보존하면서 최신 정보만 병합 갱신하고, 없으면 신규 등록합니다.
   */
  async upsertCustomer(
    userId: number,
    data: {
      nickname?: string;
      channelHandle?: string;
      realName?: string;
      phone?: string;
      zonecode?: string;
      address?: string;
      addressDetail?: string;
      memo?: string;
    }
  ): Promise<CustomerRecord> {
    const rawNickname = String(data.nickname || '').trim().slice(0, 100);
    const realName = String(data.realName || '').trim().slice(0, 100);
    if (!rawNickname && !realName) {
      throw new Error('고객 닉네임 또는 성함 중 최소 1개는 입력해 주세요.');
    }

    const nickname = rawNickname || realName;
    const channelHandle = String(data.channelHandle || '').trim().slice(0, 120);
    const phone = String(data.phone || '').trim().slice(0, 50);
    const zonecode = String(data.zonecode || '').trim().slice(0, 20);
    const address = String(data.address || '').trim();
    const addressDetail = String(data.addressDetail || '').trim();
    const memo = String(data.memo || '').trim();
    const phoneDigits = extractPhoneDigits(phone);

    if (hasPostgresConfig) {
      const foundRes = await queryPg(
        `SELECT * FROM customers
          WHERE user_id = $1
            AND (
              LOWER(TRIM(nickname)) = LOWER($2)
              OR (
                $3 <> ''
                AND $4 <> ''
                AND LOWER(TRIM(real_name)) = LOWER($3)
                AND REGEXP_REPLACE(phone, '[^0-9]', '', 'g') = $4
              )
            )
          ORDER BY
            CASE WHEN LOWER(TRIM(nickname)) = LOWER($2) THEN 0 ELSE 1 END,
            updated_at DESC,
            id DESC
          LIMIT 1`,
        [userId, nickname, realName, phoneDigits]
      );

      if (foundRes.rows[0]) {
        const existing = mapPgRowToCustomer(foundRes.rows[0]);
        const matchedByNickname =
          existing.nickname.trim().toLowerCase() === nickname.toLowerCase();
        // 성함+연락처로 기존 단골을 찾았을 때 별도 닉네임 미입력(또는 실명 폴백)으로 기존 닉네임이 덮이지 않도록 보호합니다.
        const nextNickname = matchedByNickname
          ? rawNickname || existing.nickname || nickname
          : rawNickname && rawNickname !== realName
            ? rawNickname
            : existing.nickname || nickname;

        const updRes = await queryPg(
          `UPDATE customers SET
             nickname = $1,
             channel_handle = $2,
             real_name = $3,
             phone = $4,
             zonecode = $5,
             address = $6,
             address_detail = $7,
             memo = $8,
             updated_at = CURRENT_TIMESTAMP
           WHERE id = $9 AND user_id = $10
           RETURNING *`,
          [
            nextNickname,
            channelHandle || existing.channelHandle,
            realName || existing.realName,
            phone || existing.phone,
            zonecode || existing.zonecode,
            address || existing.address,
            addressDetail || existing.addressDetail,
            memo || existing.memo,
            existing.id,
            userId,
          ]
        );
        return mapPgRowToCustomer(updRes.rows[0]);
      }

      const insRes = await queryPg(
        `INSERT INTO customers (
           user_id, nickname, channel_handle, real_name, phone,
           zonecode, address, address_detail, memo
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING *`,
        [
          userId,
          nickname,
          channelHandle,
          realName,
          phone,
          zonecode,
          address,
          addressDetail,
          memo,
        ]
      );
      return mapPgRowToCustomer(insRes.rows[0]);
    }

    const db = ensureLocalDbLoaded();
    if (!Array.isArray(db.customers)) db.customers = [];
    const nowIso = new Date().toISOString();
    const nickLower = nickname.toLowerCase();
    const realNameLower = realName.toLowerCase();

    const byNickname = db.customers
      .filter((c) => c.userId === userId && c.nickname.trim().toLowerCase() === nickLower)
      .sort(compareCustomersDesc)[0];
    const byRealNamePhone =
      !byNickname && realNameLower && phoneDigits
        ? db.customers
            .filter(
              (c) =>
                c.userId === userId &&
                c.realName.trim().toLowerCase() === realNameLower &&
                extractPhoneDigits(c.phone) === phoneDigits
            )
            .sort(compareCustomersDesc)[0]
        : undefined;

    const existing = byNickname || byRealNamePhone;
    if (existing) {
      const matchedByNickname = Boolean(byNickname);
      existing.nickname = matchedByNickname
        ? rawNickname || existing.nickname || nickname
        : rawNickname && rawNickname !== realName
          ? rawNickname
          : existing.nickname || nickname;
      existing.channelHandle = channelHandle || existing.channelHandle;
      existing.realName = realName || existing.realName;
      existing.phone = phone || existing.phone;
      existing.zonecode = zonecode || existing.zonecode;
      existing.address = address || existing.address;
      existing.addressDetail = addressDetail || existing.addressDetail;
      existing.memo = memo || existing.memo;
      existing.updatedAt = nowIso;
      persistLocalDb();
      return existing;
    }

    const created: CustomerRecord = {
      id: ++db.seq.customer,
      userId,
      nickname,
      channelHandle,
      realName,
      phone,
      zonecode,
      address,
      addressDetail,
      memo,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    db.customers.push(created);
    persistLocalDb();
    return created;
  },

  /**
   * 고객 주소록 단건 수정 (명시적으로 빈 문자열을 전달하면 해당 선택 항목 비우기도 허용합니다.)
   */
  async updateCustomer(
    userId: number,
    customerId: number,
    patch: Partial<Omit<CustomerRecord, 'id' | 'userId' | 'createdAt' | 'updatedAt'>>
  ): Promise<CustomerRecord | null> {
    if (!Number.isInteger(customerId) || customerId <= 0) return null;

    const mergeFields = (cur: CustomerRecord) => {
      const rawNickname =
        patch.nickname !== undefined ? String(patch.nickname).trim().slice(0, 100) : cur.nickname;
      const nextRealName =
        patch.realName !== undefined ? String(patch.realName).trim().slice(0, 100) : cur.realName;
      if (!rawNickname && !nextRealName) {
        throw new Error('고객 닉네임 또는 성함 중 최소 1개는 입력해 주세요.');
      }
      return {
        nickname: rawNickname || nextRealName,
        channelHandle:
          patch.channelHandle !== undefined
            ? String(patch.channelHandle).trim().slice(0, 120)
            : cur.channelHandle,
        realName: nextRealName,
        phone: patch.phone !== undefined ? String(patch.phone).trim().slice(0, 50) : cur.phone,
        zonecode:
          patch.zonecode !== undefined ? String(patch.zonecode).trim().slice(0, 20) : cur.zonecode,
        address: patch.address !== undefined ? String(patch.address).trim() : cur.address,
        addressDetail:
          patch.addressDetail !== undefined
            ? String(patch.addressDetail).trim()
            : cur.addressDetail,
        memo: patch.memo !== undefined ? String(patch.memo).trim() : cur.memo,
      };
    };

    if (hasPostgresConfig) {
      const curRes = await queryPg(
        'SELECT * FROM customers WHERE id = $1 AND user_id = $2 LIMIT 1',
        [customerId, userId]
      );
      if (!curRes.rows[0]) return null;
      const merged = mergeFields(mapPgRowToCustomer(curRes.rows[0]));
      const updRes = await queryPg(
        `UPDATE customers SET
           nickname = $1,
           channel_handle = $2,
           real_name = $3,
           phone = $4,
           zonecode = $5,
           address = $6,
           address_detail = $7,
           memo = $8,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $9 AND user_id = $10
         RETURNING *`,
        [
          merged.nickname,
          merged.channelHandle,
          merged.realName,
          merged.phone,
          merged.zonecode,
          merged.address,
          merged.addressDetail,
          merged.memo,
          customerId,
          userId,
        ]
      );
      return updRes.rows[0] ? mapPgRowToCustomer(updRes.rows[0]) : null;
    }

    const db = ensureLocalDbLoaded();
    const target = (db.customers || []).find((c) => c.id === customerId && c.userId === userId);
    if (!target) return null;
    const merged = mergeFields(target);
    Object.assign(target, merged, { updatedAt: new Date().toISOString() });
    persistLocalDb();
    return target;
  },

  /**
   * 고객 주소록 단건 삭제 (본인 소유 레코드만 삭제 가능)
   */
  async deleteCustomer(userId: number, customerId: number): Promise<boolean> {
    if (!Number.isInteger(customerId) || customerId <= 0) return false;

    if (hasPostgresConfig) {
      const res = await queryPg('DELETE FROM customers WHERE id = $1 AND user_id = $2', [
        customerId,
        userId,
      ]);
      return (res.rowCount || 0) > 0;
    }

    const db = ensureLocalDbLoaded();
    if (!Array.isArray(db.customers)) return false;
    const before = db.customers.length;
    db.customers = db.customers.filter((c) => !(c.id === customerId && c.userId === userId));
    if (db.customers.length === before) return false;
    persistLocalDb();
    return true;
  },

  // ==================== PLATFORM CONNECTIONS ====================
  async getPlatformConnections(userId: number): Promise<PlatformConnectionConfig[]> {
    const defaults: PlatformConnectionConfig[] = [
      { platform: 'gujero', isEnabled: true, status: 'connected', credentials: {} },
      { platform: 'naver_smartstore', isEnabled: false, status: 'ready_for_api', credentials: {} },
      { platform: 'cafe24', isEnabled: false, status: 'ready_for_api', credentials: {} },
      { platform: 'bunjang', isEnabled: true, status: 'connected', credentials: {} },
    ];

    if (hasPostgresConfig) {
      const res = await queryPg('SELECT * FROM platform_connections WHERE user_id = $1', [userId]);
      const byKey = new Map<string, PlatformConnectionConfig>();
      for (const r of res.rows) {
        let creds = {};
        try {
          creds = JSON.parse(String(r.credentials_json || '{}'));
        } catch {}
        byKey.set(String(r.platform), {
          platform: r.platform as ExternalPlatformKey,
          isEnabled: Boolean(r.is_enabled),
          status: (r.status as any) || 'ready_for_api',
          credentials: creds,
          lastSyncedAt: r.last_synced_at ? new Date(r.last_synced_at).toISOString() : undefined,
        });
      }
      return defaults.map((d) => byKey.get(d.platform) || d);
    }

    const db = ensureLocalDbLoaded();
    return defaults.map((d) => {
      const found = db.platformConnections.find(
        (c) => c.userId === userId && c.platform === d.platform
      );
      if (!found) return d;
      const { userId: _u, ...rest } = found;
      return rest;
    });
  },

  async savePlatformConnection(
    userId: number,
    config: PlatformConnectionConfig
  ): Promise<PlatformConnectionConfig> {
    if (hasPostgresConfig) {
      await queryPg(
        `INSERT INTO platform_connections (user_id, platform, is_enabled, status, credentials_json, last_synced_at)
         VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
         ON CONFLICT (user_id, platform) DO UPDATE SET
           is_enabled = EXCLUDED.is_enabled,
           status = EXCLUDED.status,
           credentials_json = EXCLUDED.credentials_json,
           last_synced_at = CURRENT_TIMESTAMP`,
        [
          userId,
          config.platform,
          config.isEnabled,
          config.status,
          JSON.stringify(config.credentials || {}),
        ]
      );
      return config;
    }

    const db = ensureLocalDbLoaded();
    const idx = db.platformConnections.findIndex(
      (c) => c.userId === userId && c.platform === config.platform
    );
    const entry = { userId, ...config, lastSyncedAt: new Date().toISOString() };
    if (idx >= 0) db.platformConnections[idx] = entry;
    else db.platformConnections.push(entry);
    persistLocalDb();
    return config;
  },

  /**
   * 네이버 스마트스토어 3분 주기 주문·배송지 자동 수집 대상 회원 목록을 반환합니다. (PG + 로컬 JSON 100% 대칭)
   * - `platform === 'naver_smartstore'`, `isEnabled === true`, `clientId`·`clientSecretEnc` 모두 존재, `autoSyncOrders !== false`
   */
  async listSmartStoreAutoSyncTargets(): Promise<
    Array<{ userId: number; connection: PlatformConnectionConfig }>
  > {
    if (hasPostgresConfig) {
      const res = await queryPg(
        `SELECT user_id, platform, is_enabled, status, credentials_json, last_synced_at
           FROM platform_connections
          WHERE platform = 'naver_smartstore' AND is_enabled = true
          ORDER BY user_id ASC`
      );
      const targets: Array<{ userId: number; connection: PlatformConnectionConfig }> = [];
      for (const r of res.rows) {
        let creds: PlatformConnectionConfig['credentials'] = {};
        try {
          const parsed = JSON.parse(String(r.credentials_json || '{}'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            creds = parsed;
          }
        } catch {
          creds = {};
        }
        const connection: PlatformConnectionConfig = {
          platform: 'naver_smartstore',
          isEnabled: Boolean(r.is_enabled),
          status: (r.status as PlatformConnectionConfig['status']) || 'ready_for_api',
          credentials: creds,
          lastSyncedAt: toOptionalIso(r.last_synced_at) || undefined,
        };
        if (isSmartStoreAutoSyncEligible(connection)) {
          targets.push({ userId: Number(r.user_id), connection });
        }
      }
      return targets;
    }

    const db = ensureLocalDbLoaded();
    const targets: Array<{ userId: number; connection: PlatformConnectionConfig }> = [];
    for (const item of db.platformConnections) {
      const { userId, ...rest } = item;
      const connection: PlatformConnectionConfig = {
        ...rest,
        credentials: { ...(rest.credentials || {}) },
      };
      if (isSmartStoreAutoSyncEligible(connection)) {
        targets.push({ userId: Number(userId), connection });
      }
    }
    return targets.sort((a, b) => a.userId - b.userId);
  },

  // ==================== APP SETTINGS ====================
  /**
   * 전역 앱 설정(app_settings) 키-값 조회 (PG + 로컬 JSON 듀얼 지원)
   * - 키가 없거나 JSON 파싱이 실패하면 호출자가 지정한 fallback 기본값을 안전하게 반환합니다.
   */
  async getAppSetting<T>(key: string, fallback: T): Promise<T> {
    const cleanKey = String(key || '').trim().slice(0, 80);
    if (!cleanKey) return fallback;

    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT value_json FROM app_settings WHERE setting_key = $1 LIMIT 1',
        [cleanKey]
      );
      if (!res.rows[0]) return fallback;
      try {
        const raw = String(res.rows[0].value_json ?? '').trim();
        if (!raw) return fallback;
        return JSON.parse(raw) as T;
      } catch {
        return fallback;
      }
    }

    const db = ensureLocalDbLoaded();
    if (
      !db.appSettings ||
      typeof db.appSettings !== 'object' ||
      !Object.prototype.hasOwnProperty.call(db.appSettings, cleanKey)
    ) {
      return fallback;
    }
    const stored = db.appSettings[cleanKey];
    if (stored === undefined) return fallback;
    try {
      return JSON.parse(JSON.stringify(stored)) as T;
    } catch {
      return fallback;
    }
  },

  /**
   * 전역 앱 설정(app_settings) 키-값 업서트 (PG + 로컬 JSON 듀얼 지원)
   */
  async setAppSetting<T>(key: string, value: T): Promise<T> {
    const cleanKey = String(key || '').trim().slice(0, 80);
    if (!cleanKey) {
      throw new Error('설정 키(setting_key)가 비어 있습니다.');
    }

    const serialized = JSON.stringify(value ?? null);
    if (hasPostgresConfig) {
      await queryPg(
        `INSERT INTO app_settings (setting_key, value_json, updated_at)
         VALUES ($1, $2, CURRENT_TIMESTAMP)
         ON CONFLICT (setting_key) DO UPDATE SET
           value_json = EXCLUDED.value_json,
           updated_at = CURRENT_TIMESTAMP`,
        [cleanKey, serialized]
      );
      return value;
    }

    const db = ensureLocalDbLoaded();
    if (!db.appSettings || typeof db.appSettings !== 'object' || Array.isArray(db.appSettings)) {
      db.appSettings = {};
    }
    db.appSettings[cleanKey] = JSON.parse(serialized);
    persistLocalDb();
    return value;
  },

  /**
   * AI 착샷 스튜디오 트랙 노출 롤아웃 설정 조회 (기본값: 일반 고객 VTON 비공개)
   */
  async getFittingRolloutSettings(): Promise<FittingRolloutSettings> {
    const raw = await this.getAppSetting<Partial<FittingRolloutSettings> | null>(
      'fitting_rollout',
      null
    );
    return {
      standardVtonPublicEnabled: Boolean(raw?.standardVtonPublicEnabled),
    };
  },

  /**
   * AI 착샷 스튜디오 트랙 노출 롤아웃 설정 저장
   */
  async setFittingRolloutSettings(
    settings: FittingRolloutSettings
  ): Promise<FittingRolloutSettings> {
    const normalized: FittingRolloutSettings = {
      standardVtonPublicEnabled: Boolean(settings?.standardVtonPublicEnabled),
    };
    return this.setAppSetting<FittingRolloutSettings>('fitting_rollout', normalized);
  },

  // ==================== AI MODEL ARCHIVES & PRESETS ====================
  /**
   * 모델 아카이브 목록 조회
   * - 개인 모델은 자동 수집된 검수 대기('pending')·거절('rejected') 후보를 제외해 고객 보관함 오염을 방지합니다.
   * - includePublic=true이면 승인된 공용 프리셋/모델 뱅크를 함께 반환하되 개인 모델이 최상단에 오도록 정렬합니다.
   */
  async listModelArchives(userId: number, includePublic = false): Promise<ArchivedFittingModel[]> {
    if (hasPostgresConfig) {
      const res = includePublic
        ? await queryPg(
            `SELECT * FROM ai_model_archives
              WHERE (user_id = $1 AND (preset_status IS NULL OR preset_status NOT IN ('pending', 'rejected')))
                 OR (is_public = true AND (preset_status IS NULL OR preset_status = 'approved'))
              ORDER BY CASE WHEN user_id = $1 THEN 0 ELSE 1 END, id DESC`,
            [userId]
          )
        : await queryPg(
            `SELECT * FROM ai_model_archives
              WHERE user_id = $1
                AND (preset_status IS NULL OR preset_status NOT IN ('pending', 'rejected'))
              ORDER BY id DESC`,
            [userId]
          );
      return res.rows.map(mapPgRowToModelArchive);
    }

    const db = ensureLocalDbLoaded();
    const normalized = (db.modelArchives || []).map(normalizeLocalModelArchive);
    const filtered = normalized.filter((a) => {
      const isOwnActive =
        a.userId === userId && a.presetStatus !== 'pending' && a.presetStatus !== 'rejected';
      if (!includePublic) return isOwnActive;
      const isApprovedPublic = a.isPublic && a.presetStatus === 'approved';
      return isOwnActive || isApprovedPublic;
    });
    const sorted = includePublic
      ? filtered.sort((a, b) => {
          const ownDiff = (a.userId === userId ? 0 : 1) - (b.userId === userId ? 0 : 1);
          return ownDiff !== 0 ? ownDiff : b.id - a.id;
        })
      : filtered.sort((a, b) => b.id - a.id);
    return sorted;
  },

  /**
   * 고객 프리셋 갤러리용 승인 완료 공용 프리셋 목록 조회 (최신순)
   */
  async listApprovedPublicPresets(): Promise<ArchivedFittingModel[]> {
    if (hasPostgresConfig) {
      const res = await queryPg(
        `SELECT * FROM ai_model_archives
          WHERE is_public = true
            AND (preset_status IS NULL OR preset_status = 'approved')
          ORDER BY id DESC`
      );
      return res.rows.map(mapPgRowToModelArchive);
    }

    const db = ensureLocalDbLoaded();
    return (db.modelArchives || [])
      .map(normalizeLocalModelArchive)
      .filter((a) => a.isPublic && a.presetStatus === 'approved')
      .sort((a, b) => b.id - a.id);
  },

  /**
   * 이미지 URL 기준 기존 모델 아카이브 조회 (고객 착샷 적용 자동수집 중복 적재 방지용)
   */
  async findModelArchiveByImageUrl(imageUrl: string): Promise<ArchivedFittingModel | null> {
    const cleanUrl = String(imageUrl || '').trim();
    if (!cleanUrl) return null;

    if (hasPostgresConfig) {
      const res = await queryPg(
        `SELECT * FROM ai_model_archives
          WHERE image_url = $1
          ORDER BY id DESC
          LIMIT 1`,
        [cleanUrl]
      );
      return res.rows[0] ? mapPgRowToModelArchive(res.rows[0]) : null;
    }

    const db = ensureLocalDbLoaded();
    const found = [...(db.modelArchives || [])]
      .sort((a, b) => b.id - a.id)
      .find((a) => String(a.imageUrl || '').trim() === cleanUrl);
    return found ? normalizeLocalModelArchive(found) : null;
  },

  /**
   * 관리자 프리셋 큐레이션 패널용 후보·승인·거절 목록 조회 (소유자 아이디 포함, 최신순)
   * - 일반 고객의 순수 비공개 개인 모델('personal' & isPublic=false)은 제외하고 검수 대상 및 공용 프리셋만 노출합니다.
   */
  async listPresetCandidatesForAdmin(
    status?: 'all' | 'pending' | 'approved' | 'rejected'
  ): Promise<Array<ArchivedFittingModel & { ownerUsername?: string }>> {
    const filterStatus = status && status !== 'all' ? status : 'all';

    if (hasPostgresConfig) {
      let whereClause =
        "a.preset_status IN ('pending', 'approved', 'rejected') OR a.is_public = true";
      if (filterStatus === 'pending') {
        whereClause = "a.preset_status = 'pending'";
      } else if (filterStatus === 'approved') {
        whereClause =
          "a.preset_status = 'approved' OR (a.preset_status IS NULL AND a.is_public = true)";
      } else if (filterStatus === 'rejected') {
        whereClause = "a.preset_status = 'rejected'";
      }

      const res = await queryPg(
        `SELECT a.*, u.username AS owner_username
           FROM ai_model_archives a
           LEFT JOIN users u ON u.id = a.user_id
          WHERE ${whereClause}
          ORDER BY a.id DESC`
      );
      return res.rows.map((r) => ({
        ...mapPgRowToModelArchive(r),
        ownerUsername: r.owner_username ? String(r.owner_username) : undefined,
      }));
    }

    const db = ensureLocalDbLoaded();
    const userMap = new Map<number, string>(
      (db.users || []).map((u) => [u.id, String(u.username || '')])
    );

    return (db.modelArchives || [])
      .map(normalizeLocalModelArchive)
      .filter((a) => {
        if (filterStatus === 'pending') return a.presetStatus === 'pending';
        if (filterStatus === 'approved') return a.presetStatus === 'approved';
        if (filterStatus === 'rejected') return a.presetStatus === 'rejected';
        return (
          a.presetStatus === 'pending' ||
          a.presetStatus === 'approved' ||
          a.presetStatus === 'rejected' ||
          a.isPublic
        );
      })
      .sort((a, b) => b.id - a.id)
      .map((a) => ({
        ...a,
        ownerUsername: userMap.get(a.userId) || undefined,
      }));
  },

  async createModelArchive(
    params: Omit<ArchivedFittingModel, 'id' | 'createdAt'>
  ): Promise<ArchivedFittingModel> {
    // PG와 로컬 JSON 모두 동일한 정규화 값을 저장해 듀얼 DB 간 데이터 일관성을 유지합니다.
    const volumeTier = normalizeVolumeTier(params.volumeTier);
    const bgLabel = String(params.bgLabel || '');
    const zipperState: 'closed' | 'open' = params.zipperState === 'open' ? 'open' : 'closed';
    const isPublic = Boolean(params.isPublic);
    const presetStatus = normalizePresetStatus(params.presetStatus, isPublic);
    const sourceType = normalizePresetSourceType(params.sourceType);
    const optionsMeta = parsePresetOptionsMeta(params.optionsMeta);
    const optionsJson = serializePresetOptionsMeta(optionsMeta);

    if (hasPostgresConfig) {
      const res = await queryPg(
        `INSERT INTO ai_model_archives (
           user_id, label, gender, height_cm, body_type,
           volume_tier, bg_label, zipper_state, is_public, image_url,
           preset_status, source_type, options_json
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [
          params.userId,
          params.label,
          params.gender,
          params.heightCm,
          params.bodyType,
          volumeTier,
          bgLabel,
          zipperState,
          isPublic,
          params.imageUrl,
          presetStatus,
          sourceType,
          optionsJson,
        ]
      );
      return mapPgRowToModelArchive(res.rows[0]);
    }
    const db = ensureLocalDbLoaded();
    if (!Array.isArray(db.modelArchives)) db.modelArchives = [];
    const rec: ArchivedFittingModel = {
      id: ++db.seq.archive,
      userId: params.userId,
      label: params.label,
      gender: params.gender,
      heightCm: params.heightCm,
      bodyType: params.bodyType,
      volumeTier,
      bgLabel,
      zipperState,
      isPublic,
      imageUrl: params.imageUrl,
      presetStatus,
      sourceType,
      optionsMeta,
      createdAt: new Date().toISOString(),
    };
    db.modelArchives.push(rec);
    persistLocalDb();
    return normalizeLocalModelArchive(rec);
  },

  /**
   * 관리자 프리셋 큐레이션 승인/거절/공개여부 및 표시 메타데이터 수정 (PG + 로컬 JSON 대칭)
   */
  async updateModelArchiveModeration(
    id: number,
    patch: {
      presetStatus?: FittingPresetStatus;
      isPublic?: boolean;
      label?: string;
      bgLabel?: string;
      volumeTier?: GarmentVolumeTier;
    }
  ): Promise<ArchivedFittingModel | null> {
    if (!Number.isInteger(id) || id <= 0) return null;

    const mergeModeration = (cur: ArchivedFittingModel) => {
      const nextIsPublic = patch.isPublic !== undefined ? Boolean(patch.isPublic) : cur.isPublic;
      const nextPresetStatus =
        patch.presetStatus !== undefined
          ? normalizePresetStatus(patch.presetStatus, nextIsPublic)
          : normalizePresetStatus(cur.presetStatus, nextIsPublic);
      const nextLabel =
        patch.label !== undefined
          ? String(patch.label).trim().slice(0, 100) || cur.label
          : cur.label;
      const nextBgLabel =
        patch.bgLabel !== undefined ? String(patch.bgLabel).trim().slice(0, 100) : cur.bgLabel;
      const nextVolumeTier =
        patch.volumeTier !== undefined ? normalizeVolumeTier(patch.volumeTier) : cur.volumeTier;

      return {
        presetStatus: nextPresetStatus,
        isPublic: nextIsPublic,
        label: nextLabel,
        bgLabel: nextBgLabel,
        volumeTier: nextVolumeTier,
      };
    };

    if (hasPostgresConfig) {
      const curRes = await queryPg('SELECT * FROM ai_model_archives WHERE id = $1 LIMIT 1', [id]);
      if (!curRes.rows[0]) return null;
      const merged = mergeModeration(mapPgRowToModelArchive(curRes.rows[0]));
      const updRes = await queryPg(
        `UPDATE ai_model_archives
            SET preset_status = $1,
                is_public = $2,
                label = $3,
                bg_label = $4,
                volume_tier = $5
          WHERE id = $6
          RETURNING *`,
        [
          merged.presetStatus,
          merged.isPublic,
          merged.label,
          merged.bgLabel,
          merged.volumeTier,
          id,
        ]
      );
      return updRes.rows[0] ? mapPgRowToModelArchive(updRes.rows[0]) : null;
    }

    const db = ensureLocalDbLoaded();
    const target = (db.modelArchives || []).find((a) => a.id === id);
    if (!target) return null;
    const merged = mergeModeration(normalizeLocalModelArchive(target));
    target.presetStatus = merged.presetStatus;
    target.isPublic = merged.isPublic;
    target.label = merged.label;
    target.bgLabel = merged.bgLabel;
    target.volumeTier = merged.volumeTier;
    persistLocalDb();
    return normalizeLocalModelArchive(target);
  },

  /**
   * 슈퍼관리자 모델핏 프리셋 일괄 상태 변경 (승인/복구 또는 사후 제외) — PG + 로컬 JSON 100% 대칭
   * - is_public을 presetStatus === 'approved'와 항상 동기화해 고객 공용 프리셋/모델 뱅크 노출 정합성을 보장합니다.
   */
  async bulkUpdateModelArchiveStatus(
    ids: number[],
    presetStatus: 'approved' | 'rejected'
  ): Promise<{ updatedCount: number }> {
    const cleanIds = Array.from(
      new Set(
        (Array.isArray(ids) ? ids : [])
          .map((v) => Number(v))
          .filter((n) => Number.isInteger(n) && n > 0)
      )
    );
    if (cleanIds.length === 0) {
      return { updatedCount: 0 };
    }

    const normalizedStatus: 'approved' | 'rejected' =
      presetStatus === 'approved' ? 'approved' : 'rejected';
    const isPublic = normalizedStatus === 'approved';

    if (hasPostgresConfig) {
      const res = await queryPg(
        `UPDATE ai_model_archives
            SET preset_status = $1,
                is_public = $2
          WHERE id = ANY($3::int[])`,
        [normalizedStatus, isPublic, cleanIds]
      );
      return { updatedCount: Number(res.rowCount || 0) };
    }

    const db = ensureLocalDbLoaded();
    if (!Array.isArray(db.modelArchives)) return { updatedCount: 0 };
    const idSet = new Set(cleanIds);
    let updatedCount = 0;
    for (const archive of db.modelArchives) {
      if (!idSet.has(archive.id)) continue;
      archive.presetStatus = normalizedStatus;
      archive.isPublic = isPublic;
      updatedCount += 1;
    }
    if (updatedCount > 0) {
      persistLocalDb();
    }
    return { updatedCount };
  },

  /**
   * 슈퍼관리자 모델핏 프리셋 일괄 영구 삭제 — PG + 로컬 JSON 100% 대칭
   */
  async bulkDeleteModelArchives(ids: number[]): Promise<{ deletedCount: number }> {
    const cleanIds = Array.from(
      new Set(
        (Array.isArray(ids) ? ids : [])
          .map((v) => Number(v))
          .filter((n) => Number.isInteger(n) && n > 0)
      )
    );
    if (cleanIds.length === 0) {
      return { deletedCount: 0 };
    }

    if (hasPostgresConfig) {
      const res = await queryPg('DELETE FROM ai_model_archives WHERE id = ANY($1::int[])', [
        cleanIds,
      ]);
      return { deletedCount: Number(res.rowCount || 0) };
    }

    const db = ensureLocalDbLoaded();
    if (!Array.isArray(db.modelArchives)) return { deletedCount: 0 };
    const idSet = new Set(cleanIds);
    const before = db.modelArchives.length;
    db.modelArchives = db.modelArchives.filter((a) => !idSet.has(a.id));
    const deletedCount = before - db.modelArchives.length;
    if (deletedCount > 0) {
      persistLocalDb();
    }
    return { deletedCount };
  },

  /**
   * 기존 테스트용 시드 베이스 모델(60종) 일괄 안전 정리 (PG + 로컬 JSON 대칭)
   * - source_type='seed', vton_base_v1 공용 경로, 4개 테스트 접두어 라벨에 해당하는 항목만 정확히 제거합니다.
   */
  async deleteSeededBaseModels(): Promise<{ deletedCount: number }> {
    if (hasPostgresConfig) {
      const res = await queryPg(
        `DELETE FROM ai_model_archives
          WHERE source_type = 'seed'
             OR image_url LIKE '%/public_bank/vton_base_v1/%'
             OR label LIKE '기본흰티 · %'
             OR label LIKE '슬림아우터 · %'
             OR label LIKE '미드아우터 · %'
             OR label LIKE '헤비패딩 · %'`
      );
      return { deletedCount: Number(res.rowCount || 0) };
    }

    const db = ensureLocalDbLoaded();
    if (!Array.isArray(db.modelArchives)) return { deletedCount: 0 };
    const before = db.modelArchives.length;
    db.modelArchives = db.modelArchives.filter((a) => {
      const sourceType = normalizePresetSourceType(a.sourceType);
      const imageUrl = String(a.imageUrl || '');
      const label = String(a.label || '');
      const isSeeded =
        sourceType === 'seed' ||
        imageUrl.includes('/public_bank/vton_base_v1/') ||
        SEEDED_BASE_MODEL_LABEL_PREFIXES.some((prefix) => label.startsWith(prefix));
      return !isSeeded;
    });
    const deletedCount = before - db.modelArchives.length;
    if (deletedCount > 0) {
      persistLocalDb();
    }
    return { deletedCount };
  },

  /**
   * 모델 아카이브 삭제
   * - 일반 사용자는 본인 소유 모델만 삭제 가능하며, 관리자가 공용 모델 뱅크를 정리할 때만
   *   allowAdminDelete=true로 user_id 제약을 우회합니다.
   */
  async deleteModelArchive(
    userId: number,
    archiveId: number,
    allowAdminDelete = false
  ): Promise<void> {
    if (hasPostgresConfig) {
      if (allowAdminDelete) {
        await queryPg('DELETE FROM ai_model_archives WHERE id = $1', [archiveId]);
      } else {
        await queryPg('DELETE FROM ai_model_archives WHERE id = $1 AND user_id = $2', [
          archiveId,
          userId,
        ]);
      }
      return;
    }
    const db = ensureLocalDbLoaded();
    db.modelArchives = (db.modelArchives || []).filter((a) =>
      allowAdminDelete ? a.id !== archiveId : !(a.id === archiveId && a.userId === userId)
    );
    persistLocalDb();
  },

  async recordTokenUsage(params: {
    userId: number;
    username: string;
    feature: string;
    modelName: string;
    inputTokens: number;
    outputTokens: number;
  }): Promise<void> {
    try {
      if (hasPostgresConfig) {
        await queryPg(
          `INSERT INTO ai_token_usage (user_id, username, feature, model_name, input_tokens, output_tokens)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            params.userId,
            params.username,
            params.feature,
            params.modelName,
            params.inputTokens,
            params.outputTokens,
          ]
        );
        return;
      }
      const db = ensureLocalDbLoaded();
      db.tokenLogs.push({
        id: ++db.seq.tokenLog,
        ...params,
        createdAt: new Date().toISOString(),
      });
      if (db.tokenLogs.length > 2000) {
        db.tokenLogs.splice(0, db.tokenLogs.length - 2000);
      }
      persistLocalDb();
    } catch (err) {
      console.warn('[TokenTracker] 기록 생략:', err);
    }
  },

  // ==================== PC HELPER PAIRING & JOB QUEUE ====================
  /**
   * 사용자별 영구 PC 헬퍼 페어링 토큰 조회 또는 재발급
   * - DB에 영구 저장되므로 Railway 서버 재배포·재시작 후에도 고객 PC 헬퍼의 연결이 끊기지 않습니다.
   */
  async getOrCreatePcHelperPairToken(
    userId: number,
    regenerate: boolean = false
  ): Promise<string> {
    const existing = await this.findUserById(userId);
    if (!existing) {
      throw new Error('사용자 계정을 찾을 수 없습니다.');
    }

    const currentToken = String(existing.pcHelperPairToken || '').trim();
    if (!regenerate && currentToken.length >= 16) {
      return currentToken;
    }

    const nextToken = `gf_pair_${userId}_${crypto.randomBytes(24).toString('hex')}`;
    if (hasPostgresConfig) {
      await queryPg('UPDATE users SET pc_helper_pair_token = $1 WHERE id = $2', [
        nextToken,
        userId,
      ]);
      return nextToken;
    }

    const db = ensureLocalDbLoaded();
    const target = db.users.find((u) => u.id === userId);
    if (!target) {
      throw new Error('사용자 계정을 찾을 수 없습니다.');
    }
    target.pcHelperPairToken = nextToken;
    persistLocalDb();
    return nextToken;
  },

  /**
   * PC 헬퍼 에이전트가 전송한 Bearer/헤더 페어링 토큰으로 소유자 계정을 조회합니다.
   */
  async findUserByPcHelperToken(token: string): Promise<StoredUserRecord | null> {
    const cleanToken = String(token || '').trim();
    if (cleanToken.length < 16) return null;

    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT * FROM users WHERE pc_helper_pair_token = $1 LIMIT 1',
        [cleanToken]
      );
      return res.rows[0] ? mapPgRowToUser(res.rows[0]) : null;
    }

    const db = ensureLocalDbLoaded();
    return (
      db.users.find(
        (u) => Boolean(u.pcHelperPairToken) && u.pcHelperPairToken === cleanToken
      ) || null
    );
  },

  /**
   * 4대 마켓 원격 작업(업로드·끌어올리기·삭제·가격수정) 큐 레코드 생성
   */
  async createPcHelperJob(params: {
    userId: number;
    market: AutoUploadMarket;
    action: AutoUploadAction;
    fruitsMode?: FruitsUploadMode;
    followUpAction?: '' | 'upload';
    isRotationFollowUp?: boolean;
    items: PcHelperJobItemResult[];
    payloads: NormalizedMarketPayload[];
    logs?: string[];
  }): Promise<PcHelperJob> {
    const fruitsMode: FruitsUploadMode = params.fruitsMode === 'ldplayer' ? 'ldplayer' : 'web';
    const followUpAction: '' | 'upload' = params.followUpAction === 'upload' ? 'upload' : '';
    const isRotationFollowUp = Boolean(params.isRotationFollowUp);
    const initialLogs = Array.isArray(params.logs) ? params.logs.slice(-80) : [];

    if (hasPostgresConfig) {
      const ins = await queryPg(
        `INSERT INTO pc_helper_jobs (
           user_id, market, action, fruits_mode, follow_up_action, is_rotation_follow_up, status,
           items_json, payloads_json, logs_json
         )
         VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7, $8, $9)
         RETURNING *`,
        [
          params.userId,
          params.market,
          params.action,
          fruitsMode,
          followUpAction,
          isRotationFollowUp,
          JSON.stringify(params.items || []),
          JSON.stringify(params.payloads || []),
          JSON.stringify(initialLogs),
        ]
      );
      // 완료·취소·실패된 오래된 작업 이력은 계정당 최근 50건까지만 유지해 DB 비대화를 방지합니다.
      await queryPg(
        `DELETE FROM pc_helper_jobs
          WHERE user_id = $1
            AND status IN ('completed', 'cancelled', 'failed')
            AND id NOT IN (
              SELECT id FROM pc_helper_jobs
               WHERE user_id = $1
               ORDER BY id DESC
               LIMIT 50
            )`,
        [params.userId]
      ).catch(() => {});
      return mapPgRowToPcHelperJob(ins.rows[0]);
    }

    const db = ensureLocalDbLoaded();
    if (!Array.isArray(db.pcHelperJobs)) db.pcHelperJobs = [];
    const nowIso = new Date().toISOString();
    const created: PcHelperJob = {
      id: ++db.seq.pcHelperJob,
      userId: params.userId,
      market: params.market,
      action: params.action,
      fruitsMode,
      followUpAction,
      isRotationFollowUp,
      status: 'queued',
      items: (params.items || []).map((it) => ({ ...it })),
      payloads: (params.payloads || []).map((pl) => ({ ...pl })),
      logs: [...initialLogs],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    db.pcHelperJobs.push(created);

    const userJobsSorted = db.pcHelperJobs
      .filter((j) => j.userId === params.userId)
      .sort((a, b) => b.id - a.id);
    if (userJobsSorted.length > 50) {
      const dropIds = new Set(
        userJobsSorted
          .slice(50)
          .filter((j) => j.status === 'completed' || j.status === 'cancelled' || j.status === 'failed')
          .map((j) => j.id)
      );
      if (dropIds.size > 0) {
        db.pcHelperJobs = db.pcHelperJobs.filter((j) => !dropIds.has(j.id));
      }
    }

    persistLocalDb();
    return cloneLocalPcHelperJob(created);
  },

  async getPcHelperJobById(userId: number, jobId: number): Promise<PcHelperJob | null> {
    if (!Number.isInteger(jobId) || jobId <= 0) return null;
    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT * FROM pc_helper_jobs WHERE id = $1 AND user_id = $2 LIMIT 1',
        [jobId, userId]
      );
      return res.rows[0] ? mapPgRowToPcHelperJob(res.rows[0]) : null;
    }
    const db = ensureLocalDbLoaded();
    const found = (db.pcHelperJobs || []).find((j) => j.id === jobId && j.userId === userId);
    return found ? cloneLocalPcHelperJob(found) : null;
  },

  async listPcHelperJobs(userId: number, limit: number = 15): Promise<PcHelperJob[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 15)));
    if (hasPostgresConfig) {
      const res = await queryPg(
        'SELECT * FROM pc_helper_jobs WHERE user_id = $1 ORDER BY id DESC LIMIT $2',
        [userId, safeLimit]
      );
      return res.rows.map(mapPgRowToPcHelperJob);
    }

    const db = ensureLocalDbLoaded();
    return (db.pcHelperJobs || [])
      .filter((j) => j.userId === userId)
      .sort((a, b) => b.id - a.id)
      .slice(0, safeLimit)
      .map(cloneLocalPcHelperJob);
  },

  /**
   * 대기 중인 가장 오래된(FIFO) 작업을 원자적으로 선점하여 'running' 상태로 전환합니다.
   */
  async claimNextPcHelperJob(userId: number): Promise<PcHelperJob | null> {
    if (hasPostgresConfig) {
      const res = await queryPg(
        `UPDATE pc_helper_jobs
            SET status = 'running',
                updated_at = CURRENT_TIMESTAMP
          WHERE id = (
            SELECT id FROM pc_helper_jobs
             WHERE user_id = $1 AND status = 'queued'
             ORDER BY id ASC
             FOR UPDATE SKIP LOCKED
             LIMIT 1
          )
          RETURNING *`,
        [userId]
      );
      return res.rows[0] ? mapPgRowToPcHelperJob(res.rows[0]) : null;
    }

    const db = ensureLocalDbLoaded();
    const nextQueued = (db.pcHelperJobs || [])
      .filter((j) => j.userId === userId && j.status === 'queued')
      .sort((a, b) => a.id - b.id)[0];
    if (!nextQueued) return null;

    nextQueued.status = 'running';
    nextQueued.updatedAt = new Date().toISOString();
    persistLocalDb();
    return cloneLocalPcHelperJob(nextQueued);
  },

  /**
   * PC 헬퍼 에이전트의 상품별 진행 상태·PID·실시간 로그(최근 80줄 유지)·완료 상태를 반영합니다.
   */
  async updatePcHelperJobProgress(params: {
    userId: number;
    jobId: number;
    productId?: number;
    itemStatus?: PcHelperJobItemResult['status'];
    pid?: string;
    error?: string;
    logLine?: string;
    jobCompleted?: boolean;
    jobStatus?: PcHelperJob['status'];
  }): Promise<PcHelperJob | null> {
    const existing = await this.getPcHelperJobById(params.userId, params.jobId);
    if (!existing) return null;

    const nowIso = new Date().toISOString();
    const nextItems = existing.items.map((it) => ({ ...it }));
    if (
      typeof params.productId === 'number' &&
      Number.isInteger(params.productId) &&
      params.productId > 0 &&
      params.itemStatus
    ) {
      const targetItem = nextItems.find((it) => it.productId === params.productId);
      if (targetItem) {
        targetItem.status = params.itemStatus;
        if (params.pid !== undefined) {
          targetItem.pid = String(params.pid).trim();
        }
        if (params.error !== undefined) {
          targetItem.error = String(params.error).trim();
        } else if (params.itemStatus === 'success') {
          targetItem.error = undefined;
        }
        targetItem.updatedAt = nowIso;
      }
    }

    let nextLogs = [...existing.logs];
    if (typeof params.logLine === 'string' && params.logLine.trim()) {
      const lines = params.logLine
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      nextLogs.push(...lines);
      if (nextLogs.length > 80) {
        nextLogs = nextLogs.slice(-80);
      }
    }

    let nextStatus: PcHelperJob['status'] = existing.status;
    if (existing.status === 'cancelled') {
      // 웹에서 이미 취소된 작업은 에이전트의 지연 보고로 다시 완료/진행 상태로 되살아나지 않도록 고정합니다.
      nextStatus = 'cancelled';
    } else if (params.jobStatus) {
      nextStatus = params.jobStatus;
    } else if (params.jobCompleted) {
      const allFailed =
        nextItems.length > 0 && nextItems.every((item) => item.status === 'failed');
      nextStatus = allFailed ? 'failed' : 'completed';
    } else if (existing.status === 'queued') {
      nextStatus = 'running';
    }

    if (hasPostgresConfig) {
      const upd = await queryPg(
        `UPDATE pc_helper_jobs
            SET status = $1,
                items_json = $2,
                logs_json = $3,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = $4 AND user_id = $5
          RETURNING *`,
        [
          nextStatus,
          JSON.stringify(nextItems),
          JSON.stringify(nextLogs),
          params.jobId,
          params.userId,
        ]
      );
      return upd.rows[0] ? mapPgRowToPcHelperJob(upd.rows[0]) : null;
    }

    const db = ensureLocalDbLoaded();
    const target = (db.pcHelperJobs || []).find(
      (j) => j.id === params.jobId && j.userId === params.userId
    );
    if (!target) return null;
    target.status = nextStatus;
    target.items = nextItems;
    target.logs = nextLogs;
    target.updatedAt = nowIso;
    persistLocalDb();
    return cloneLocalPcHelperJob(target);
  },

  /**
   * 사용자의 대기 중('queued') 또는 실행 중('running') PC 헬퍼 작업을 중단 처리합니다.
   */
  async cancelPcHelperJobs(
    userId: number,
    jobId?: number
  ): Promise<{ cancelledCount: number; cancelledRunningCount: number }> {
    const cancelLogLine = `[중단] 웹 스튜디오에서 작업 중단을 요청했습니다. (${new Date().toLocaleTimeString('ko-KR', { hour12: false })})`;
    const validJobId =
      typeof jobId === 'number' && Number.isInteger(jobId) && jobId > 0 ? jobId : undefined;

    if (hasPostgresConfig) {
      const targetRes = validJobId
        ? await queryPg(
            `SELECT * FROM pc_helper_jobs
              WHERE user_id = $1 AND id = $2 AND status IN ('queued', 'running')`,
            [userId, validJobId]
          )
        : await queryPg(
            `SELECT * FROM pc_helper_jobs
              WHERE user_id = $1 AND status IN ('queued', 'running')`,
            [userId]
          );

      let cancelledRunningCount = 0;
      const nowIso = new Date().toISOString();
      for (const row of targetRes.rows) {
        const parsed = mapPgRowToPcHelperJob(row);
        if (parsed.status === 'running') {
          cancelledRunningCount += 1;
        }
        const updatedItems = parsed.items.map((it) =>
          it.status === 'pending' || it.status === 'running'
            ? { ...it, status: 'skipped' as const, updatedAt: nowIso }
            : it
        );
        const updatedLogs = [...parsed.logs, cancelLogLine].slice(-80);
        await queryPg(
          `UPDATE pc_helper_jobs
              SET status = 'cancelled',
                  items_json = $1,
                  logs_json = $2,
                  updated_at = CURRENT_TIMESTAMP
            WHERE id = $3 AND user_id = $4`,
          [JSON.stringify(updatedItems), JSON.stringify(updatedLogs), parsed.id, userId]
        );
      }

      return {
        cancelledCount: targetRes.rows.length,
        cancelledRunningCount,
      };
    }

    const db = ensureLocalDbLoaded();
    const nowIso = new Date().toISOString();
    let cancelledCount = 0;
    let cancelledRunningCount = 0;

    for (const job of db.pcHelperJobs || []) {
      if (job.userId !== userId) continue;
      if (validJobId && job.id !== validJobId) continue;
      if (job.status !== 'queued' && job.status !== 'running') continue;

      if (job.status === 'running') {
        cancelledRunningCount += 1;
      }
      job.status = 'cancelled';
      job.items = (job.items || []).map((it) =>
        it.status === 'pending' || it.status === 'running'
          ? { ...it, status: 'skipped', updatedAt: nowIso }
          : it
      );
      job.logs = [...(job.logs || []), cancelLogLine].slice(-80);
      job.updatedAt = nowIso;
      cancelledCount += 1;
    }

    if (cancelledCount > 0) {
      persistLocalDb();
    }
    return { cancelledCount, cancelledRunningCount };
  },
};
