import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { Jimp } from 'jimp';
import { resolvePlatformCategoryCodes } from './categoryMappers.js';
import { buildRichProductDetailHtml } from './excelExportService.js';
import { isActiveMarketplacePid } from '../../../../shared/autoUploadPayload.js';
import { formatMarketTitleWithCode, parseSafeKrwInteger } from '../../../../shared/priceUtils.js';
import { readImageBufferFromUrl } from '../../storage/storageService.js';
import type {
  PlatformConnectionConfig,
  ProductItem,
  SmartStoreAddressBookItem,
  SmartStoreBundleGroupItem,
} from '../../../../shared/types.js';

/**
 * [server/src/services/platforms/naverSmartStoreService.ts]
 * 네이버 스마트스토어 커머스API 직통 연동 서비스
 *
 * 왜 별도 전용 서비스 모듈로 분리하는가:
 * 1) 클라이언트 시크릿을 AES-256-GCM으로 암호화 보관하고 클라이언트 응답에서는 암호문·평문을
 *    완전 제거해 보안 사고를 원천 차단합니다.
 * 2) Bcrypt 전자서명 OAuth2 토큰 캐싱, Railway 고정 아웃바운드 IP 안내, R2→네이버 CDN 이미지 변환,
 *    카테고리별 상품정보제공고시(WEAR/SHOES/BAG/FASHION_ITEMS) 자동 조립, 가격/품절/삭제 동기화를
 *    단일 진입점으로 관리해 라우트·테스트·향후 주문 폴링 2단계가 동일 규격을 공유합니다.
 */

const NAVER_COMMERCE_API_BASE = 'https://api.commerce.naver.com/external';
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const OUTBOUND_IP_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_NAVER_IMAGE_COUNT = 10;
const MAX_NAVER_IMAGE_BYTES = 9 * 1024 * 1024;
export const DEFAULT_SMARTSTORE_DELIVERY_COMPANY = 'CJGLS';

/**
 * 네이버 커머스API 기본 택배사 코드(`deliveryCompany`)를 대문자 영숫자/언더스코어(최대 30자)로 정제하고,
 * 미설정·빈 값이면 기본값(`CJGLS`, CJ대한통운)으로 안전 폴백합니다.
 */
export function normalizeSmartStoreDeliveryCompany(raw?: unknown): string {
  const cleaned = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '')
    .slice(0, 30);
  return cleaned || DEFAULT_SMARTSTORE_DELIVERY_COMPANY;
}

export interface ServerOutboundIpInfo {
  staticConfigured: boolean;
  ips: string[];
  note: string;
}

export interface SmartStoreConnectionTestResult {
  success: boolean;
  addressBooks: SmartStoreAddressBookItem[];
  bundleGroups: SmartStoreBundleGroupItem[];
  message: string;
  error?: string;
}

export interface SmartStoreUploadResult {
  success: boolean;
  uploaded: Array<{ productId: number; originProductNo: string }>;
  skippedCount: number;
  failed: Array<{ productCode: string; reason: string }>;
  message: string;
  error?: string;
}

export interface SmartStoreDeleteResult {
  success: boolean;
  deletedIds: number[];
  failed: Array<{ productCode: string; reason: string }>;
  message: string;
  error?: string;
}

export interface SmartStorePriceUpdateResult {
  success: boolean;
  updatedIds: number[];
  failed: Array<{ productCode: string; reason: string }>;
  message: string;
  error?: string;
}

// clientId 기준 OAuth2 액세스 토큰 인메모리 캐시 (만료 5분 전 자동 갱신)
const tokenCache = new Map<string, { accessToken: string; expiresAtMs: number }>();

// 환경변수 미설정 시 ipify 조회 결과를 10분간 캐시해 불필요한 외부 호출을 줄입니다.
let cachedAutoOutboundIp: { ips: string[]; fetchedAtMs: number } | null = null;

// ============================================================================
// 1. 시크릿 AES-256-GCM 암호화 · 복호화 · 마스킹 · 클라이언트 정제
// ============================================================================

function getSecretEncryptionKey(): Buffer {
  const rawKey = (process.env.JWT_SECRET || '').trim() || 'gujefit-smartstore-fallback-key';
  return crypto.createHash('sha256').update(rawKey).digest();
}

/**
 * 네이버 커머스API Client Secret을 AES-256-GCM으로 암호화합니다.
 * - 형식: `v1:{ivB64}:{tagB64}:{cipherB64}`
 */
export function encryptSmartStoreSecret(plain: string): string {
  const trimmed = String(plain || '').trim();
  if (!trimmed) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getSecretEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * DB에 저장된 `v1:{iv}:{tag}:{cipher}` 암호문을 복호화해 원본 Client Secret을 복원합니다.
 */
export function decryptSmartStoreSecret(enc: string): string {
  const trimmed = String(enc || '').trim();
  if (!trimmed) return '';
  const parts = trimmed.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('암호화된 스마트스토어 시크릿 형식이 올바르지 않습니다.');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const cipherBuf = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', getSecretEncryptionKey(), iv);
  decipher.setAuthTag(tag);
  const plainBuf = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
  return plainBuf.toString('utf8');
}

/**
 * UI 표시용 시크릿 마스킹 문자열을 생성합니다. (끝 4자리만 노출, 4자 이하는 전체 마스킹)
 */
export function maskSmartStoreSecret(plain: string): string {
  const trimmed = String(plain || '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '••••••••';
  return `••••••••${trimmed.slice(-4)}`;
}

/**
 * 클라이언트 응답 직전에 `PlatformConnectionConfig`에서 시크릿 암호문(`clientSecretEnc`)과
 * 혹시 포함될 수 있는 평문(`clientSecret`)을 완전히 제거한 새 객체를 반환합니다.
 * - 로컬 JSON DB 메모리 객체가 변이되지 않도록 항상 새 credentials 객체를 생성합니다.
 */
export function sanitizePlatformConnectionForClient(
  conn: PlatformConnectionConfig
): PlatformConnectionConfig {
  const raw = (conn.credentials || {}) as Record<string, unknown>;
  const hasSecret = Boolean(raw.clientSecretEnc || raw.hasClientSecret);
  const safeCreds: PlatformConnectionConfig['credentials'] = {};

  for (const [key, value] of Object.entries(raw)) {
    if (key === 'clientSecretEnc' || key === 'clientSecret') {
      continue;
    }
    if (value !== undefined) {
      (safeCreds as Record<string, unknown>)[key] = value;
    }
  }

  if (conn.platform === 'naver_smartstore' || hasSecret) {
    safeCreds.hasClientSecret = hasSecret;
    if (typeof raw.clientSecretMasked === 'string' && raw.clientSecretMasked.trim()) {
      safeCreds.clientSecretMasked = raw.clientSecretMasked.trim();
    } else if (hasSecret) {
      safeCreds.clientSecretMasked = '••••••••';
    } else {
      delete safeCreds.clientSecretMasked;
    }
  }

  if (conn.platform === 'naver_smartstore') {
    safeCreds.autoSyncOrders = raw.autoSyncOrders !== false;
    safeCreds.autoCleanupOtherMarketsOnSold = raw.autoCleanupOtherMarketsOnSold !== false;
    if (typeof raw.lastOrderSyncedAt === 'string' && raw.lastOrderSyncedAt.trim()) {
      safeCreds.lastOrderSyncedAt = raw.lastOrderSyncedAt.trim();
    } else {
      delete safeCreds.lastOrderSyncedAt;
    }
  }

  return {
    ...conn,
    credentials: safeCreds,
  };
}

// ============================================================================
// 2. 서버 고정 아웃바운드 IP 조회 (네이버 API 허용 IP 안내용)
// ============================================================================

export async function getServerOutboundIps(): Promise<ServerOutboundIpInfo> {
  const envRaw = (process.env.NAVER_STATIC_OUTBOUND_IPS || '').trim();
  if (envRaw) {
    const ips = Array.from(
      new Set(
        envRaw
          .split(/[\s,;]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
    if (ips.length > 0) {
      return {
        staticConfigured: true,
        ips,
        note: 'Railway Pro 고정 아웃바운드 IP가 설정되어 있습니다.',
      };
    }
  }

  if (
    cachedAutoOutboundIp &&
    Date.now() - cachedAutoOutboundIp.fetchedAtMs < OUTBOUND_IP_CACHE_TTL_MS
  ) {
    return {
      staticConfigured: false,
      ips: cachedAutoOutboundIp.ips,
      note: '현재 감지된 서버 아웃바운드 IP입니다. Railway Networking에서 Static Outbound IPs 활성화 후 NAVER_STATIC_OUTBOUND_IPS 환경변수를 지정하면 영구 고정됩니다.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch('https://api.ipify.org?format=json', {
      method: 'GET',
      headers: { Connection: 'close' },
      signal: controller.signal,
    });
    if (res.ok) {
      const json: any = await res.json().catch(() => null);
      const detectedIp = String(json?.ip || '').trim();
      if (detectedIp) {
        cachedAutoOutboundIp = { ips: [detectedIp], fetchedAtMs: Date.now() };
        return {
          staticConfigured: false,
          ips: [detectedIp],
          note: '현재 감지된 서버 아웃바운드 IP입니다. Railway Networking에서 Static Outbound IPs 활성화 후 NAVER_STATIC_OUTBOUND_IPS 환경변수를 지정하면 영구 고정됩니다.',
        };
      }
    }
  } catch {
    // 외부 IP 조회 실패 시에도 서버가 절대 중단되지 않도록 빈 배열로 안전 폴백합니다.
  } finally {
    clearTimeout(timer);
  }

  return {
    staticConfigured: false,
    ips: [],
    note: '현재 서버 아웃바운드 IP를 자동 감지하지 못했습니다. Railway Networking에서 Static Outbound IPs 활성화 후 NAVER_STATIC_OUTBOUND_IPS 환경변수를 지정하면 영구 고정됩니다.',
  };
}

// ============================================================================
// 3. 네이버 커머스API 오류 파싱 · Bcrypt 전자서명 · OAuth2 토큰 발급
// ============================================================================

export function parseNaverApiError(status: number, bodyText: string, fallback: string): string {
  let parsed: any = null;
  try {
    parsed = bodyText ? JSON.parse(bodyText) : null;
  } catch {
    parsed = null;
  }

  const parts: string[] = [];
  if (parsed && typeof parsed === 'object') {
    const code = String(parsed.code || '').trim();
    const message = String(parsed.message || parsed.error_description || parsed.error || '').trim();
    if (message) {
      parts.push(code ? `[${code}] ${message}` : message);
    } else if (code) {
      parts.push(`[${code}]`);
    }

    if (Array.isArray(parsed.invalidInputs) && parsed.invalidInputs.length > 0) {
      const detailText = parsed.invalidInputs
        .slice(0, 5)
        .map((item: any) => {
          const field = String(item?.name || item?.type || '').trim();
          const reason = String(item?.message || '').trim();
          if (field && reason) return `${field}: ${reason}`;
          return reason || field;
        })
        .filter(Boolean)
        .join(' / ');
      if (detailText) {
        parts.push(detailText);
      }
    }
  } else if (bodyText.trim()) {
    parts.push(bodyText.trim().slice(0, 240));
  }

  const combined = parts.join(' — ') || `${fallback} (HTTP ${status})`;
  if (
    status === 403 ||
    /IP_NOT_ALLOWED|허용.*IP|ip.*not.*allowed/i.test(combined)
  ) {
    return `허용 IP 미등록 오류(HTTP ${status}): 네이버 커머스API센터에서 구제핏 서버 IP를 등록해 주세요. (${combined})`;
  }
  return combined;
}

/**
 * 네이버 커머스API OAuth2 전자서명(`client_secret_sign`) 생성 순수 함수
 * - `${clientId}_${timestamp}`를 `clientSecret`(Bcrypt salt 형식)으로 해시한 뒤 Base64 인코딩합니다.
 */
export function buildNaverClientSecretSign(
  clientId: string,
  clientSecret: string,
  timestamp: number
): string {
  const cleanId = String(clientId || '').trim();
  const cleanSecret = String(clientSecret || '').trim();
  if (!cleanId || !cleanSecret) {
    throw new Error('애플리케이션 ID와 시크릿이 모두 필요합니다.');
  }
  try {
    const hashed = bcrypt.hashSync(`${cleanId}_${timestamp}`, cleanSecret);
    return Buffer.from(hashed, 'utf-8').toString('base64');
  } catch {
    throw new Error(
      '네이버 애플리케이션 시크릿 형식이 올바르지 않습니다. 커머스API센터의 $2a$... 시크릿 원문을 그대로 입력해 주세요.'
    );
  }
}

export function resolveSmartStoreCredentials(
  connection?: PlatformConnectionConfig | null,
  override?: { clientId?: string; clientSecret?: string }
): { clientId: string; clientSecret: string } {
  const clientId = String(override?.clientId ?? connection?.credentials?.clientId ?? '').trim();
  let clientSecret = String(override?.clientSecret ?? '').trim();

  if (!clientSecret && connection?.credentials?.clientSecretEnc) {
    clientSecret = decryptSmartStoreSecret(connection.credentials.clientSecretEnc);
  }

  if (!clientId || !clientSecret) {
    throw new Error(
      '네이버 스마트스토어 애플리케이션 ID와 시크릿이 설정되지 않았습니다. [채널 연동] 화면에서 먼저 저장해 주세요.'
    );
  }
  return { clientId, clientSecret };
}

export async function issueSmartStoreAccessToken(params: {
  clientId: string;
  clientSecret: string;
  forceRefresh?: boolean;
}): Promise<string> {
  const clientId = params.clientId.trim();
  const clientSecret = params.clientSecret.trim();

  if (!params.forceRefresh) {
    const cached = tokenCache.get(clientId);
    if (cached && cached.expiresAtMs - Date.now() > TOKEN_REFRESH_MARGIN_MS) {
      return cached.accessToken;
    }
  }

  const timestamp = Date.now();
  const clientSecretSign = buildNaverClientSecretSign(clientId, clientSecret, timestamp);
  const body = new URLSearchParams({
    client_id: clientId,
    timestamp: String(timestamp),
    client_secret_sign: clientSecretSign,
    grant_type: 'client_credentials',
    type: 'SELF',
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(`${NAVER_COMMERCE_API_BASE}/v1/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      tokenCache.delete(clientId);
      throw new Error(parseNaverApiError(res.status, text, '네이버 커머스API 인증 토큰 발급 실패'));
    }

    const json: any = text ? JSON.parse(text) : {};
    const accessToken = String(json?.access_token || '').trim();
    if (!accessToken) {
      tokenCache.delete(clientId);
      throw new Error('네이버 커머스API 응답에 액세스 토큰이 포함되지 않았습니다.');
    }
    const expiresInSec = Number(json?.expires_in) > 0 ? Number(json.expires_in) : 10_800;
    tokenCache.set(clientId, {
      accessToken,
      expiresAtMs: Date.now() + expiresInSec * 1000,
    });
    return accessToken;
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('네이버 커머스API 인증 서버 응답 시간이 초과되었습니다.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function naverCommerceFetch(params: {
  clientId: string;
  clientSecret: string;
  path: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: string | FormData;
  contentType?: string;
  timeoutMs?: number;
}): Promise<{ status: number; ok: boolean; text: string; json: any }> {
  const timeoutMs = params.timeoutMs ?? 25_000;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const token = await issueSmartStoreAccessToken({
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      forceRefresh: attempt > 1,
    });

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    if (params.contentType) {
      headers['Content-Type'] = params.contentType;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${NAVER_COMMERCE_API_BASE}${params.path}`, {
        method: params.method,
        headers,
        body: params.body,
        signal: controller.signal,
      });
      const text = await res.text();

      // 401 응답 시 캐시된 토큰을 폐기하고 1회 자동 재발급 재시도합니다.
      if (res.status === 401 && attempt === 1) {
        tokenCache.delete(params.clientId.trim());
        continue;
      }

      let json: any = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      return { status: res.status, ok: res.ok, text, json };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw new Error(`네이버 커머스API 요청 시간 초과 (${params.method} ${params.path})`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('네이버 커머스API 인증 재시도에 실패했습니다.');
}

// ============================================================================
// 4. 연결 테스트 · 주소록 · 묶음배송그룹 자동 조회
// ============================================================================

function parseAddressBooksResponse(json: any): SmartStoreAddressBookItem[] {
  const list = Array.isArray(json?.addressBooks)
    ? json.addressBooks
    : Array.isArray(json?.contents)
      ? json.contents
      : Array.isArray(json)
        ? json
        : [];

  const result: SmartStoreAddressBookItem[] = [];
  for (const item of list) {
    const addressBookNo = Number(item?.addressBookNo ?? item?.id ?? 0);
    if (!Number.isFinite(addressBookNo) || addressBookNo <= 0) continue;
    const baseAddress = String(
      item?.baseAddress ?? item?.address?.baseAddress ?? item?.roadAddress ?? ''
    ).trim();
    const detailAddress = String(
      item?.detailAddress ?? item?.address?.detailAddress ?? ''
    ).trim();
    const name =
      String(item?.name ?? item?.addressBookName ?? '').trim() || `주소지 #${addressBookNo}`;
    const addressType = String(item?.addressType ?? '').trim();

    result.push({
      addressBookNo,
      name,
      addressType,
      baseAddress,
      ...(detailAddress ? { detailAddress } : {}),
    });
  }
  return result;
}

function parseBundleGroupsResponse(json: any): SmartStoreBundleGroupItem[] {
  const list = Array.isArray(json?.contents)
    ? json.contents
    : Array.isArray(json?.bundleGroups)
      ? json.bundleGroups
      : Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json)
          ? json
          : [];

  const result: SmartStoreBundleGroupItem[] = [];
  for (const item of list) {
    const id = Number(item?.id ?? item?.bundleGroupId ?? 0);
    if (!Number.isFinite(id) || id <= 0) continue;
    const name = String(item?.name ?? item?.bundleGroupName ?? '').trim() || `묶음그룹 #${id}`;
    const rawBaseFee = item?.baseFee ?? item?.deliveryFee?.baseFee;
    const rawFreeAmt = item?.freeConditionAmount ?? item?.deliveryFee?.freeConditionAmount;

    result.push({
      id,
      name,
      ...(Number.isFinite(Number(rawBaseFee)) && rawBaseFee !== null && rawBaseFee !== ''
        ? { baseFee: Number(rawBaseFee) }
        : {}),
      ...(Number.isFinite(Number(rawFreeAmt)) && rawFreeAmt !== null && rawFreeAmt !== ''
        ? { freeConditionAmount: Number(rawFreeAmt) }
        : {}),
    });
  }
  return result;
}

export async function testSmartStoreConnection(params: {
  connection?: PlatformConnectionConfig | null;
  clientId?: string;
  clientSecret?: string;
}): Promise<SmartStoreConnectionTestResult> {
  try {
    const { clientId, clientSecret } = resolveSmartStoreCredentials(params.connection, {
      clientId: params.clientId,
      clientSecret: params.clientSecret,
    });

    // 저장 직전 테스트 시 IP·시크릿 유효성을 즉시 검증하기 위해 강제 신규 토큰 발급을 수행합니다.
    await issueSmartStoreAccessToken({ clientId, clientSecret, forceRefresh: true });

    const [addrSettled, bundleSettled] = await Promise.allSettled([
      naverCommerceFetch({
        clientId,
        clientSecret,
        path: '/v1/seller/addressbooks-for-page?page=1',
        method: 'GET',
      }),
      naverCommerceFetch({
        clientId,
        clientSecret,
        path: '/v1/product-delivery-info/bundle-groups?page=1&size=50',
        method: 'GET',
      }),
    ]);

    let addressBooks: SmartStoreAddressBookItem[] = [];
    if (addrSettled.status === 'fulfilled' && addrSettled.value.ok) {
      addressBooks = parseAddressBooksResponse(addrSettled.value.json);
    } else if (addrSettled.status === 'fulfilled' && !addrSettled.value.ok) {
      const errMsg = parseNaverApiError(
        addrSettled.value.status,
        addrSettled.value.text,
        '판매자 주소록 조회 실패'
      );
      return {
        success: false,
        addressBooks: [],
        bundleGroups: [],
        message: errMsg,
        error: errMsg,
      };
    }

    // 묶음배송그룹 조회가 권한/미등록으로 실패하더라도 주소록 조회 결과는 정상 반환합니다.
    let bundleGroups: SmartStoreBundleGroupItem[] = [];
    if (bundleSettled.status === 'fulfilled' && bundleSettled.value.ok) {
      bundleGroups = parseBundleGroupsResponse(bundleSettled.value.json);
    }

    return {
      success: true,
      addressBooks,
      bundleGroups,
      message: `네이버 커머스API 연결 확인 완료! 주소록 ${addressBooks.length}건 · 묶음배송그룹 ${bundleGroups.length}건을 불러왔습니다.`,
    };
  } catch (err: any) {
    const errorMessage = err?.message || '네이버 스마트스토어 연결 테스트 중 오류가 발생했습니다.';
    return {
      success: false,
      addressBooks: [],
      bundleGroups: [],
      message: errorMessage,
      error: errorMessage,
    };
  }
}

// ============================================================================
// 5. 카테고리별 상품정보제공고시 · 중고 의류/잡화 원상품 페이로드 빌더
// ============================================================================

function resolveEffectiveCode(product: ProductItem): string {
  return String(product.productCode || '').trim() || String(product.seqNum || product.id);
}

function sanitizeSmartStoreTitle(raw: string): string {
  return String(raw || '')
    .replace(/[\\*?"<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildBrandFilterTokens(brand?: string): string[] {
  const raw = String(brand || '').trim();
  if (!raw) return [];
  const tokens = new Set<string>();
  const compact = raw.replace(/[^가-힣a-zA-Z0-9]/g, '').toLowerCase();
  if (compact) {
    tokens.add(compact);
  }
  for (const part of raw.split(/[^가-힣a-zA-Z0-9]+/)) {
    const clean = part.trim().toLowerCase();
    if (clean.length >= 2) {
      tokens.add(clean);
    }
  }
  return Array.from(tokens);
}

/**
 * 1차 사전 필터: 스마트스토어 `sellerTags`에서 브랜드명 토큰과 일치·포함되는 태그를 자동 제외합니다.
 * - 네이버 스마트스토어는 상표권/브랜드 키워드가 태그에 들어가면 등록을 거절하므로 사전 정제합니다.
 * - 원본 `product.hashtags`, `productName`, `brandName`은 절대 변형하지 않습니다.
 */
function extractSmartStoreSellerTags(rawHashtags: string, brand?: string): string[] {
  const brandTokens = buildBrandFilterTokens(brand);
  const uniqueTags = Array.from(
    new Set(
      String(rawHashtags || '')
        .split(/[\s,]+/)
        .map((t) => t.replace(/#/g, '').replace(/[^가-힣a-zA-Z0-9]/g, '').trim())
        .filter((t) => t.length >= 1 && t.length <= 20)
    )
  );

  if (brandTokens.length === 0) {
    return uniqueTags.slice(0, 10);
  }

  return uniqueTags
    .filter((tag) => {
      const tagLower = tag.toLowerCase();
      return !brandTokens.some(
        (token) => tagLower === token || (token.length >= 2 && tagLower.includes(token))
      );
    })
    .slice(0, 10);
}

/**
 * 2차 자가복구용 파서: 네이버 커머스API 오류 응답에서 `sellerTags` 등록불가 단어를 전역 추출합니다.
 */
export function extractRestrictedSellerTagWords(errText: string): string[] {
  const sources: string[] = [];
  const raw = String(errText || '');
  if (raw) {
    sources.push(raw);
  }

  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.message === 'string') sources.push(parsed.message);
      if (Array.isArray(parsed.invalidInputs)) {
        for (const item of parsed.invalidInputs) {
          if (typeof item?.message === 'string') sources.push(item.message);
        }
      }
    }
  } catch {
    // 평문 오류 응답은 원문 그대로 정규식 파싱합니다.
  }

  const words = new Set<string>();
  const pattern = /등록불가인\s*단어\(([^)]+)\)/g;
  for (const src of sources) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(src)) !== null) {
      const inside = String(match[1] || '');
      for (const part of inside.split(/[,\s]+/)) {
        const cleaned = part.replace(/^['"`]+|['"`]+$/g, '').trim();
        if (cleaned) {
          words.add(cleaned);
        }
      }
    }
  }
  return Array.from(words);
}

function isSellerTagRestrictionError(resText: string): boolean {
  return /sellerTags|태그\s*항목에\s*등록불가/i.test(String(resText || ''));
}

/**
 * 42종 표준 카테고리에 맞춰 네이버 커머스API 상품정보제공고시(`productInfoProvidedNotice`)를 자동 조립합니다.
 * - 누락 필드는 `'상세설명 참조'`로 채워 필수 항목 누락 `BAD_REQUEST`를 방지합니다.
 */
export function buildSmartStoreProductNotice(
  product: ProductItem,
  afterServiceTel?: string
): Record<string, any> {
  const cat = String(product.category || '').trim();
  const subCat = cat.includes('>') ? cat.split('>')[1]?.trim() || '' : cat;
  const material = String(product.material || '').trim() || '상세설명 참조';
  const color = String(product.color || '').trim() || '상세설명 참조';
  const sizeParts = [String(product.size || '').trim(), String(product.realSize || '').trim()].filter(
    Boolean
  );
  const size = sizeParts.length > 0 ? sizeParts.join(' / ') : '상세설명 참조';
  const manufacturer = String(product.brand || '').trim() || '상세설명 참조';
  const caution = '상세설명 참조';
  const warrantyPolicy = '관련 법령 및 소비자분쟁해결기준에 따름';
  const cleanTel = String(afterServiceTel || '').trim();
  const afterServiceContact = cleanTel ? `판매자 고객센터 (${cleanTel})` : '상세설명 참조';

  // 1) 신발 카테고리 → SHOES (네이버 커머스API v2 공식 필드)
  if (
    cat.startsWith('신발') ||
    /신발|스니커즈|운동화|구두|로퍼|부츠|워커|샌들|슬리퍼/.test(cat)
  ) {
    return {
      productInfoProvidedNoticeType: 'SHOES',
      shoes: {
        material,
        color,
        size,
        height: '상세설명 참조',
        manufacturer,
        caution,
        warrantyPolicy,
        afterServiceDirector: afterServiceContact,
      },
    };
  }

  // 2) 가방 카테고리 → BAG (네이버 커머스API v2 공식 필드)
  if (
    cat.startsWith('가방') ||
    /가방|백팩|크로스백|숄더백|토트백|에코백|클러치|파우치/.test(cat)
  ) {
    return {
      productInfoProvidedNoticeType: 'BAG',
      bag: {
        type: subCat || '가방',
        material,
        color,
        size,
        manufacturer,
        caution,
        warrantyPolicy,
        afterServiceDirector: afterServiceContact,
      },
    };
  }

  // 3) 모자·벨트·액세서리·잡화 → FASHION_ITEMS (네이버 커머스API v2 공식 필드)
  if (
    cat.startsWith('모자') ||
    cat.startsWith('액세서리') ||
    /모자|캡|비니|버킷햇|벨트|지갑|넥타이|안경|선글라스|목걸이|팔찌|반지|액세서리|잡화/.test(cat)
  ) {
    return {
      productInfoProvidedNoticeType: 'FASHION_ITEMS',
      fashionItems: {
        type: subCat || '패션잡화',
        material,
        size,
        manufacturer,
        caution,
        warrantyPolicy,
        afterServiceDirector: afterServiceContact,
      },
    };
  }

  // 4) 기본(의류) → WEAR (네이버 커머스API v2 공식 필드: packDateText / afterServiceDirector)
  return {
    productInfoProvidedNoticeType: 'WEAR',
    wear: {
      material,
      color,
      size,
      manufacturer,
      caution,
      packDateText: '상세설명 참조',
      warrantyPolicy,
      afterServiceDirector: afterServiceContact,
    },
  };
}

function resolveNonNegativeFee(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.round(num);
}

function resolvePositiveInt(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return Math.floor(num);
}

/**
 * 네이버 커머스API `POST /v2/products` 원상품 등록 요청 본문을 조립합니다.
 * - 단위 테스트 및 실전 업로드가 동일한 순수 빌더를 공유합니다.
 */
export function buildSmartStoreOriginProductPayload(params: {
  product: ProductItem;
  credentials?: PlatformConnectionConfig['credentials'];
  naverImageUrls?: string[];
}): {
  originProduct: Record<string, any>;
  smartstoreChannelProduct: Record<string, any>;
} {
  const { product, naverImageUrls } = params;
  const creds = params.credentials || {};

  const effectiveCode = resolveEffectiveCode(product);
  const titleCode =
    product.includeCodeInTitle === false ? '' : String(product.productCode || '').trim();
  const formattedTitle = formatMarketTitleWithCode(product.productName, titleCode, 95);
  const safeName = sanitizeSmartStoreTitle(formattedTitle) || `빈티지 상품 #${effectiveCode}`;

  const rawPrice = parseSafeKrwInteger(product.salePrice);
  const salePrice = Math.max(100, Math.round(rawPrice / 10) * 10);

  const condCompact = String(product.condition || '').replace(/\s+/g, '');
  const saleType: 'NEW' | 'OLD' =
    condCompact.includes('새상품') || condCompact.includes('미사용') ? 'NEW' : 'OLD';

  const catCodes = resolvePlatformCategoryCodes(
    product.category,
    product.gender || product.targetGroup || '남성'
  );

  // 네이버 CDN 업로드 URL이 제공되면 대표/추가 이미지와 상세 HTML 모두 네이버 URL로 통일합니다.
  const fallbackUrls = (product.images || [])
    .map((im) => String(im?.url || '').trim())
    .filter(Boolean);
  if (fallbackUrls.length === 0 && product.thumbnailUrl) {
    fallbackUrls.push(String(product.thumbnailUrl).trim());
  }
  const finalUrls = (
    Array.isArray(naverImageUrls) && naverImageUrls.length > 0 ? naverImageUrls : fallbackUrls
  ).slice(0, MAX_NAVER_IMAGE_COUNT);

  const productForHtml: ProductItem =
    Array.isArray(naverImageUrls) && naverImageUrls.length > 0
      ? {
          ...product,
          images: naverImageUrls.map((url, idx) => ({
            id: `naver_${idx + 1}`,
            url,
            role: product.images?.[idx]?.role || 'original',
            label: product.images?.[idx]?.label || `이미지 ${idx + 1}`,
            isMain: idx === 0,
          })),
        }
      : product;

  const shippingFee = resolveNonNegativeFee(creds.shippingFee, 3500);
  const deliveryCompany = normalizeSmartStoreDeliveryCompany(creds.deliveryCompany);
  const returnDeliveryFee = resolveNonNegativeFee(creds.returnDeliveryFee, 3500);
  const exchangeDeliveryFee = resolveNonNegativeFee(creds.exchangeDeliveryFee, 7000);
  const releaseAddressNo = resolvePositiveInt(creds.releaseAddressNo);
  const returnAddressNo = resolvePositiveInt(creds.returnAddressNo);
  const bundleGroupId = resolvePositiveInt(creds.deliveryFeeBundleGroupId);

  const afterServiceTel = String(creds.afterServiceTel || '').trim() || '010-0000-0000';
  const afterServiceGuide =
    String(creds.afterServiceGuide || '').trim() ||
    '빈티지 의류 특성상 구매 전 실측 사이즈 및 상세 사진을 꼭 확인해 주세요. 문의 사항은 네이버 톡톡으로 연락 주시면 빠르게 안내드리겠습니다.';

  const sellerTags = extractSmartStoreSellerTags(product.hashtags, product.brand);
  const brandLabel = String(product.brand || '').trim() || '빈티지';

  const originProduct: Record<string, any> = {
    statusType: 'SALE',
    saleType,
    leafCategoryId: catCodes.naverCategoryId,
    name: safeName,
    detailContent: buildRichProductDetailHtml(productForHtml),
    images: {
      representativeImage: { url: finalUrls[0] || '' },
      optionalImages: finalUrls.slice(1, MAX_NAVER_IMAGE_COUNT).map((url) => ({ url })),
    },
    salePrice,
    stockQuantity: 1,
    deliveryInfo: {
      deliveryType: 'DELIVERY',
      deliveryAttributeType: 'NORMAL',
      deliveryCompany,
      // 무료배송(FREE) 시 baseFee/deliveryFeePayType을 함께 보내면 네이버 v2 invalidInputs 거절이 발생할 수 있어 분기합니다.
      deliveryFee:
        shippingFee === 0
          ? {
              deliveryFeeType: 'FREE',
            }
          : {
              deliveryFeeType: 'PAID',
              baseFee: shippingFee,
              deliveryFeePayType: 'PREPAID',
            },
      deliveryBundleGroupUsable: Boolean(bundleGroupId),
      ...(bundleGroupId ? { deliveryBundleGroupId: bundleGroupId } : {}),
      claimDeliveryInfo: {
        returnDeliveryCompanyPriorityType: 'PRIMARY',
        returnDeliveryFee,
        exchangeDeliveryFee,
        ...(releaseAddressNo ? { shippingAddressId: releaseAddressNo } : {}),
        ...(returnAddressNo ? { returnAddressId: returnAddressNo } : {}),
      },
    },
    detailAttribute: {
      naverShoppingSearchInfo: {
        brandName: brandLabel,
        manufacturerName: brandLabel,
      },
      afterServiceInfo: {
        afterServiceTelephoneNumber: afterServiceTel,
        afterServiceGuideContent: afterServiceGuide,
      },
      originAreaInfo: {
        originAreaCode: '03',
        content: '상세설명에 표시',
        plural: false,
      },
      sellerCodeInfo: {
        sellerManagementCode: effectiveCode,
      },
      minorPurchasable: true,
      ...(sellerTags.length > 0
        ? {
            seoInfo: {
              sellerTags: sellerTags.map((text) => ({ text })),
            },
          }
        : {}),
      productInfoProvidedNotice: buildSmartStoreProductNotice(product, creds.afterServiceTel),
    },
  };

  const smartstoreChannelProduct: Record<string, any> = {
    naverShoppingRegistration: creds.naverShoppingRegistration !== false,
    channelProductDisplayStatusType: 'ON',
  };

  return { originProduct, smartstoreChannelProduct };
}

// ============================================================================
// 6. R2/로컬 이미지 → 네이버 CDN(`/v1/product-images/upload`) 업로드
// ============================================================================

function isWebpImage(buffer: Buffer, mimeType: string, imageUrl?: string): boolean {
  const lower = String(mimeType || '').toLowerCase();
  if (lower.includes('webp')) return true;
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  const isJpegMagic =
    buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPngMagic =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  if (!isJpegMagic && !isPngMagic && imageUrl && /\.webp(?:[?#]|$)/i.test(imageUrl)) {
    return true;
  }
  return false;
}

/**
 * 네이버 커머스API 이미지 업로드(`/v1/product-images/upload`) 허용 규격(JPG/PNG, 9MB 이하)으로 정규화합니다.
 * - `jimp@1.6.0`은 WebP 디코딩을 지원하지 않으므로, WebP는 Jimp 호출 전 사전 감지해 `null`로 안전 스킵합니다.
 */
export async function normalizeImageForNaver(
  buffer: Buffer,
  mimeType: string,
  imageUrl?: string
): Promise<{ buffer: Buffer; mimeType: string; ext: string } | null> {
  if (isWebpImage(buffer, mimeType, imageUrl)) {
    return null;
  }

  const lower = String(mimeType || '').toLowerCase();
  const isJpegMagic =
    buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPngMagic =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;

  const isNativeJpeg = lower.includes('jpeg') || lower.includes('jpg') || isJpegMagic;
  const isNativePng = lower.includes('png') || isPngMagic;

  if ((isNativeJpeg || isNativePng) && buffer.length <= MAX_NAVER_IMAGE_BYTES) {
    return {
      buffer,
      mimeType: isNativePng && !isNativeJpeg ? 'image/png' : 'image/jpeg',
      ext: isNativePng && !isNativeJpeg ? 'png' : 'jpg',
    };
  }

  // GIF/BMP 등 비표준 형식 또는 9MB 초과 이미지는 Jimp로 표준 JPEG 변환해 업로드 거절을 방지합니다.
  try {
    const img = await Jimp.read(buffer);
    const quality = buffer.length > MAX_NAVER_IMAGE_BYTES ? 82 : 90;
    const jpegBuf = await img.getBuffer('image/jpeg', { quality });
    return {
      buffer: Buffer.from(jpegBuf),
      mimeType: 'image/jpeg',
      ext: 'jpg',
    };
  } catch {
    return null;
  }
}

export async function uploadImagesToNaverCdn(params: {
  clientId: string;
  clientSecret: string;
  imageUrls: string[];
}): Promise<string[]> {
  const candidates = params.imageUrls.map((u) => String(u || '').trim()).filter(Boolean);

  if (candidates.length === 0) {
    throw new Error('네이버 스마트스토어에 업로드할 상품 이미지가 없습니다.');
  }

  const formData = new FormData();
  let attachedCount = 0;
  let skippedWebpCount = 0;

  for (const targetUrl of candidates) {
    if (attachedCount >= MAX_NAVER_IMAGE_COUNT) break;
    const raw = await readImageBufferFromUrl(targetUrl);
    if (isWebpImage(raw.buffer, raw.mimeType, targetUrl)) {
      skippedWebpCount += 1;
      continue;
    }
    const normalized = await normalizeImageForNaver(raw.buffer, raw.mimeType, targetUrl);
    if (!normalized) {
      skippedWebpCount += 1;
      continue;
    }
    attachedCount += 1;
    const blob = new Blob([new Uint8Array(normalized.buffer)], { type: normalized.mimeType });
    formData.append('imageFiles', blob, `gujefit_${attachedCount}.${normalized.ext}`);
  }

  if (attachedCount === 0) {
    if (skippedWebpCount > 0) {
      throw new Error(
        '스마트스토어는 WebP 이미지를 지원하지 않습니다. 대표 이미지를 JPG/PNG로 다시 등록해 주세요.'
      );
    }
    throw new Error('네이버 스마트스토어에 업로드할 수 있는 JPG/PNG 이미지가 없습니다.');
  }

  const res = await naverCommerceFetch({
    clientId: params.clientId,
    clientSecret: params.clientSecret,
    path: '/v1/product-images/upload',
    method: 'POST',
    body: formData,
    timeoutMs: 40_000,
  });

  if (!res.ok) {
    throw new Error(parseNaverApiError(res.status, res.text, '네이버 이미지 업로드 실패'));
  }

  const uploadedList = Array.isArray(res.json?.images) ? res.json.images : [];
  const urls = uploadedList.map((item: any) => String(item?.url || '').trim()).filter(Boolean);
  if (urls.length === 0) {
    throw new Error('네이버 이미지 업로드 응답에서 CDN URL을 받지 못했습니다.');
  }
  return urls;
}

// ============================================================================
// 7. 상품 일괄/단건 업로드 · 삭제 · 가격수정 · 실시간 동기화
// ============================================================================

export async function uploadProductsToSmartStore(params: {
  connection: PlatformConnectionConfig;
  products: ProductItem[];
}): Promise<SmartStoreUploadResult> {
  let creds: { clientId: string; clientSecret: string };
  try {
    creds = resolveSmartStoreCredentials(params.connection);
  } catch (err: any) {
    const msg = err?.message || '스마트스토어 API 인증 정보가 필요합니다.';
    return { success: false, uploaded: [], skippedCount: 0, failed: [], message: msg, error: msg };
  }

  let skippedCount = 0;
  const eligible: ProductItem[] = [];
  const failed: Array<{ productCode: string; reason: string }> = [];

  for (const p of params.products) {
    const effectiveCode = resolveEffectiveCode(p);
    if (p.status === 'sold' || isActiveMarketplacePid(p.naverProductNo)) {
      skippedCount += 1;
      continue;
    }
    if (p.analysisStatus === 'analyzing') {
      failed.push({ productCode: effectiveCode, reason: 'AI 분석이 아직 진행 중인 상품입니다.' });
      continue;
    }
    if (parseSafeKrwInteger(p.salePrice) < 100) {
      failed.push({
        productCode: effectiveCode,
        reason: '판매가격이 100원 이상 설정되어야 등록할 수 있습니다.',
      });
      continue;
    }
    const imageUrls = (p.images || []).map((im) => String(im?.url || '').trim()).filter(Boolean);
    if (imageUrls.length === 0 && !String(p.thumbnailUrl || '').trim()) {
      failed.push({ productCode: effectiveCode, reason: '등록된 상품 이미지가 없습니다.' });
      continue;
    }
    eligible.push(p);
  }

  if (eligible.length === 0) {
    const detail = failed
      .slice(0, 3)
      .map((f) => `[#${f.productCode}] ${f.reason}`)
      .join(' / ');
    const msg =
      detail ||
      (skippedCount > 0
        ? `이미 스마트스토어에 등록되었거나 판매완료된 ${skippedCount}건이 제외되어 신규 업로드할 상품이 없습니다.`
        : '스마트스토어에 업로드할 수 있는 상품이 없습니다.');
    return {
      success: false,
      uploaded: [],
      skippedCount,
      failed,
      message: msg,
      error: msg,
    };
  }

  // 다건 루프 진입 전 인증·IP 허용 여부를 1회 선검증해 동일 인증 오류 반복을 차단합니다.
  try {
    await issueSmartStoreAccessToken(creds);
  } catch (err: any) {
    const msg = err?.message || '네이버 커머스API 인증에 실패했습니다.';
    return { success: false, uploaded: [], skippedCount, failed, message: msg, error: msg };
  }

  const uploaded: Array<{ productId: number; originProductNo: string }> = [];

  for (const p of eligible) {
    const effectiveCode = resolveEffectiveCode(p);
    try {
      const rawUrls = (p.images || []).map((im) => String(im?.url || '').trim()).filter(Boolean);
      if (rawUrls.length === 0 && p.thumbnailUrl) {
        rawUrls.push(String(p.thumbnailUrl).trim());
      }

      const naverImageUrls = await uploadImagesToNaverCdn({
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        imageUrls: rawUrls,
      });

      const payload = buildSmartStoreOriginProductPayload({
        product: p,
        credentials: params.connection.credentials,
        naverImageUrls,
      });

      let res = await naverCommerceFetch({
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        path: '/v2/products',
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify(payload),
        timeoutMs: 30_000,
      });

      // 2차 자가복구(최대 2회): 네이버 금지 태그(sellerTags) 거절 시 기업로드된 naverImageUrls를 재사용해 자동 정제 후 재시도합니다.
      if (
        !res.ok &&
        isSellerTagRestrictionError(res.text) &&
        Array.isArray(payload.originProduct.detailAttribute?.seoInfo?.sellerTags) &&
        payload.originProduct.detailAttribute.seoInfo.sellerTags.length > 0
      ) {
        const currentTags: Array<{ text: string }> =
          payload.originProduct.detailAttribute.seoInfo.sellerTags;
        const restrictedLower = extractRestrictedSellerTagWords(res.text).map((w) =>
          w.toLowerCase()
        );
        const filteredTags =
          restrictedLower.length > 0
            ? currentTags.filter((item) => {
                const tagLower = String(item?.text || '').toLowerCase();
                return !restrictedLower.some(
                  (word) => tagLower === word || (word.length >= 2 && tagLower.includes(word))
                );
              })
            : [];

        if (filteredTags.length > 0 && filteredTags.length < currentTags.length) {
          payload.originProduct.detailAttribute.seoInfo.sellerTags = filteredTags;
        } else {
          delete payload.originProduct.detailAttribute.seoInfo;
        }

        // 재시도 1: 금지 단어 포함 태그만 정제(또는 전부 제외 시 seoInfo 제거)
        res = await naverCommerceFetch({
          clientId: creds.clientId,
          clientSecret: creds.clientSecret,
          path: '/v2/products',
          method: 'POST',
          contentType: 'application/json',
          body: JSON.stringify(payload),
          timeoutMs: 30_000,
        });

        // 재시도 2: 여전히 sellerTags 금지 단어 오류가 남고 seoInfo가 남아 있으면 태그 전체 제외 후 최종 1회 재호출
        if (
          !res.ok &&
          isSellerTagRestrictionError(res.text) &&
          payload.originProduct.detailAttribute?.seoInfo
        ) {
          delete payload.originProduct.detailAttribute.seoInfo;
          res = await naverCommerceFetch({
            clientId: creds.clientId,
            clientSecret: creds.clientSecret,
            path: '/v2/products',
            method: 'POST',
            contentType: 'application/json',
            body: JSON.stringify(payload),
            timeoutMs: 30_000,
          });
        }
      }

      if (!res.ok) {
        throw new Error(parseNaverApiError(res.status, res.text, '스마트스토어 원상품 등록 실패'));
      }

      const originProductNo = String(
        res.json?.originProductNo ?? res.json?.smartstoreChannelProductNo ?? ''
      ).trim();
      if (!originProductNo) {
        throw new Error('네이버 응답에서 원상품 번호(originProductNo)를 확인하지 못했습니다.');
      }

      uploaded.push({ productId: p.id, originProductNo });
    } catch (err: any) {
      failed.push({
        productCode: effectiveCode,
        reason: err?.message || '스마트스토어 업로드 처리 오류',
      });
    }
  }

  if (uploaded.length === 0) {
    const detail = failed
      .slice(0, 3)
      .map((f) => `[#${f.productCode}] ${f.reason}`)
      .join(' / ');
    const msg = detail || '스마트스토어 상품 등록에 실패했습니다.';
    return {
      success: false,
      uploaded: [],
      skippedCount,
      failed,
      message: msg,
      error: msg,
    };
  }

  const extraParts: string[] = [];
  if (skippedCount > 0) extraParts.push(`기등록·판매완료 ${skippedCount}건 자동 제외`);
  if (failed.length > 0) extraParts.push(`실패 ${failed.length}건`);
  const suffix = extraParts.length > 0 ? ` (${extraParts.join(', ')})` : '';

  return {
    success: true,
    uploaded,
    skippedCount,
    failed,
    message: `네이버 스마트스토어 ${uploaded.length}개 상품 등록 완료${suffix}`,
  };
}

export async function deleteProductsFromSmartStore(params: {
  connection: PlatformConnectionConfig;
  products: ProductItem[];
}): Promise<SmartStoreDeleteResult> {
  let creds: { clientId: string; clientSecret: string };
  try {
    creds = resolveSmartStoreCredentials(params.connection);
  } catch (err: any) {
    const msg = err?.message || '스마트스토어 API 인증 정보가 필요합니다.';
    return { success: false, deletedIds: [], failed: [], message: msg, error: msg };
  }

  const targets = params.products.filter((p) => isActiveMarketplacePid(p.naverProductNo));
  if (targets.length === 0) {
    const msg = '스마트스토어에 활성 등록된 삭제 대상 상품이 없습니다.';
    return { success: false, deletedIds: [], failed: [], message: msg, error: msg };
  }

  try {
    await issueSmartStoreAccessToken(creds);
  } catch (err: any) {
    const msg = err?.message || '네이버 커머스API 인증에 실패했습니다.';
    return { success: false, deletedIds: [], failed: [], message: msg, error: msg };
  }

  const deletedIds: number[] = [];
  const failed: Array<{ productCode: string; reason: string }> = [];

  for (const p of targets) {
    const effectiveCode = resolveEffectiveCode(p);
    const originProductNo = String(p.naverProductNo || '').trim();
    try {
      const res = await naverCommerceFetch({
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        path: `/v2/products/origin-products/${encodeURIComponent(originProductNo)}`,
        method: 'DELETE',
      });

      // 이미 스마트스토어에서 삭제된 404 상품도 구제핏 원장을 정상 정리하기 위해 삭제 성공으로 처리합니다.
      if (res.ok || res.status === 404) {
        deletedIds.push(p.id);
      } else {
        throw new Error(parseNaverApiError(res.status, res.text, '스마트스토어 상품 삭제 실패'));
      }
    } catch (err: any) {
      failed.push({
        productCode: effectiveCode,
        reason: err?.message || '스마트스토어 삭제 처리 오류',
      });
    }
  }

  if (deletedIds.length === 0) {
    const detail = failed
      .slice(0, 3)
      .map((f) => `[#${f.productCode}] ${f.reason}`)
      .join(' / ');
    const msg = detail || '스마트스토어 상품 삭제에 실패했습니다.';
    return { success: false, deletedIds: [], failed, message: msg, error: msg };
  }

  const failSuffix = failed.length > 0 ? ` (실패 ${failed.length}건)` : '';
  return {
    success: true,
    deletedIds,
    failed,
    message: `네이버 스마트스토어 ${deletedIds.length}개 상품이 삭제되었습니다.${failSuffix}`,
  };
}

export async function updateSmartStorePrices(params: {
  connection: PlatformConnectionConfig;
  products: ProductItem[];
}): Promise<SmartStorePriceUpdateResult> {
  let creds: { clientId: string; clientSecret: string };
  try {
    creds = resolveSmartStoreCredentials(params.connection);
  } catch (err: any) {
    const msg = err?.message || '스마트스토어 API 인증 정보가 필요합니다.';
    return { success: false, updatedIds: [], failed: [], message: msg, error: msg };
  }

  const targets = params.products.filter((p) => isActiveMarketplacePid(p.naverProductNo));
  if (targets.length === 0) {
    const msg = '스마트스토어에 활성 등록된 가격 동기화 대상 상품이 없습니다.';
    return { success: false, updatedIds: [], failed: [], message: msg, error: msg };
  }

  try {
    await issueSmartStoreAccessToken(creds);
  } catch (err: any) {
    const msg = err?.message || '네이버 커머스API 인증에 실패했습니다.';
    return { success: false, updatedIds: [], failed: [], message: msg, error: msg };
  }

  const updatedIds: number[] = [];
  const failed: Array<{ productCode: string; reason: string }> = [];

  for (const p of targets) {
    const effectiveCode = resolveEffectiveCode(p);
    const originProductNo = String(p.naverProductNo || '').trim();
    const rawPrice = parseSafeKrwInteger(p.salePrice);
    if (rawPrice < 100) {
      failed.push({
        productCode: effectiveCode,
        reason: '판매가격이 100원 미만이라 가격을 동기화할 수 없습니다.',
      });
      continue;
    }

    try {
      const getRes = await naverCommerceFetch({
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        path: `/v2/products/origin-products/${encodeURIComponent(originProductNo)}`,
        method: 'GET',
      });
      if (!getRes.ok || !getRes.json?.originProduct) {
        throw new Error(
          parseNaverApiError(getRes.status, getRes.text, '스마트스토어 기존 원상품 조회 실패')
        );
      }

      const nextSalePrice = Math.max(100, Math.round(rawPrice / 10) * 10);
      const originProduct = {
        ...getRes.json.originProduct,
        salePrice: nextSalePrice,
      };
      const putBody: Record<string, any> = { originProduct };
      if (getRes.json.smartstoreChannelProduct) {
        putBody.smartstoreChannelProduct = getRes.json.smartstoreChannelProduct;
      }

      const putRes = await naverCommerceFetch({
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        path: `/v2/products/origin-products/${encodeURIComponent(originProductNo)}`,
        method: 'PUT',
        contentType: 'application/json',
        body: JSON.stringify(putBody),
      });
      if (!putRes.ok) {
        throw new Error(parseNaverApiError(putRes.status, putRes.text, '스마트스토어 가격 수정 실패'));
      }

      updatedIds.push(p.id);
    } catch (err: any) {
      failed.push({
        productCode: effectiveCode,
        reason: err?.message || '스마트스토어 가격 수정 오류',
      });
    }
  }

  if (updatedIds.length === 0) {
    const detail = failed
      .slice(0, 3)
      .map((f) => `[#${f.productCode}] ${f.reason}`)
      .join(' / ');
    const msg = detail || '스마트스토어 가격 동기화에 실패했습니다.';
    return { success: false, updatedIds: [], failed, message: msg, error: msg };
  }

  const failSuffix = failed.length > 0 ? ` (실패 ${failed.length}건)` : '';
  return {
    success: true,
    updatedIds,
    failed,
    message: `네이버 스마트스토어 ${updatedIds.length}개 상품 가격이 동기화되었습니다.${failSuffix}`,
  };
}

/**
 * 상품 가격 또는 판매상태(`sold`) 변경 시 스마트스토어 원상품을 비동기 실시간 동기화합니다.
 * - `status === 'sold'`인 경우 `stockQuantity: 0`을 반영해 거래 기록을 유지한 채 자동 품절(OUTOFSTOCK) 처리합니다.
 */
export async function syncProductChangeToSmartStore(params: {
  connection: PlatformConnectionConfig;
  product: ProductItem;
}): Promise<void> {
  if (!params.connection?.isEnabled) return;
  if (!isActiveMarketplacePid(params.product.naverProductNo)) return;
  if (
    !params.connection.credentials?.clientId ||
    !params.connection.credentials?.clientSecretEnc
  ) {
    return;
  }

  try {
    const creds = resolveSmartStoreCredentials(params.connection);
    const originProductNo = String(params.product.naverProductNo).trim();

    const getRes = await naverCommerceFetch({
      clientId: creds.clientId,
      clientSecret: creds.clientSecret,
      path: `/v2/products/origin-products/${encodeURIComponent(originProductNo)}`,
      method: 'GET',
    });
    if (!getRes.ok || !getRes.json?.originProduct) {
      console.warn(
        `[NaverSmartStore Live Sync 경고] 원상품(${originProductNo}) 조회 실패:`,
        parseNaverApiError(getRes.status, getRes.text, '조회 실패')
      );
      return;
    }

    const originProduct: Record<string, any> = { ...getRes.json.originProduct };
    const rawPrice = parseSafeKrwInteger(params.product.salePrice);
    if (rawPrice >= 100) {
      originProduct.salePrice = Math.max(100, Math.round(rawPrice / 10) * 10);
    }

    if (params.product.status === 'sold') {
      // 네이버 커머스API는 stockQuantity를 0으로 수정하면 자동으로 OUTOFSTOCK(품절) 상태로 전환합니다.
      originProduct.stockQuantity = 0;
      if (originProduct.statusType === 'OUTOFSTOCK') {
        originProduct.statusType = 'SALE';
      }
    } else if (
      originProduct.statusType === 'OUTOFSTOCK' ||
      Number(originProduct.stockQuantity || 0) <= 0
    ) {
      originProduct.statusType = 'SALE';
      originProduct.stockQuantity = 1;
    }

    const putBody: Record<string, any> = { originProduct };
    if (getRes.json.smartstoreChannelProduct) {
      putBody.smartstoreChannelProduct = getRes.json.smartstoreChannelProduct;
    }

    const putRes = await naverCommerceFetch({
      clientId: creds.clientId,
      clientSecret: creds.clientSecret,
      path: `/v2/products/origin-products/${encodeURIComponent(originProductNo)}`,
      method: 'PUT',
      contentType: 'application/json',
      body: JSON.stringify(putBody),
    });
    if (!putRes.ok) {
      console.warn(
        `[NaverSmartStore Live Sync 경고] 원상품(${originProductNo}) 수정 실패:`,
        parseNaverApiError(putRes.status, putRes.text, '수정 실패')
      );
    }
  } catch (err: any) {
    console.warn('[NaverSmartStore Live Sync 경고]:', err?.message || err);
  }
}
