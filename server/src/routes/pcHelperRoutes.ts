import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router, type NextFunction, type Response } from 'express';
import {
  S3Client,
  PutObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
} from '@aws-sdk/client-s3';
import { dbStore, type StoredUserRecord } from '../db/store.js';
import {
  requireAdmin,
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/authMiddleware.js';
import {
  LOCAL_UPLOADS_DIR,
  R2_BUCKET_NAME,
  getPublicBaseUrl,
  isR2Configured,
} from '../storage/storageService.js';
import {
  buildNormalizedMarketPayload,
  formatDeletedMarketplacePid,
  isActiveMarketplacePid,
} from '../../../shared/autoUploadPayload.js';
import {
  normalizeMarketAutomationConfig,
  type AutoUploadAction,
  type AutoUploadBatchAction,
  type AutoUploadMarket,
  type FruitsUploadMode,
  type NormalizedMarketPayload,
  type PcHelperJob,
  type PcHelperJobItemResult,
  type PcHelperMarketSessionState,
  type PcHelperStatusResponse,
  type ProductItem,
} from '../../../shared/types.js';
import {
  buildAutomationSnapshotForUser,
  runDailyBumpForUser,
  runStaleRotationForUser,
  triggerAutomationCheckForUser,
} from '../services/automationScheduler.js';

/**
 * [server/src/routes/pcHelperRoutes.ts]
 * 구제핏 웹 스튜디오 <-> 고객 로컬 PC 헬퍼(4대 오픈마켓 자동 업로더) 실시간 브릿지 REST API
 *
 * 왜 서버 중계 큐 구조로 설계했는가:
 * - 고객 PC에 인바운드 포트 개방이나 방화벽 설정을 요구하지 않고, 로컬 PC 헬퍼가 아웃바운드 HTTPS 폴링만으로
 *   번개장터·중고나라·후르츠패밀리·차란 작업을 안전하게 수신·실행·원장 동기화할 수 있게 하기 위함입니다.
 */

export const pcHelperRouter = Router();

const DEFAULT_INSTALLER_VERSION = '1.0.4';
const DEFAULT_DOWNLOAD_URL =
  'https://img.gujefit.com/releases/Gujefit-PC-Helper-Setup-1.0.4.exe';
const HEARTBEAT_TTL_MS = 15_000;
const MAX_RELEASE_BINARY_BYTES = 300 * 1024 * 1024; // 300MB 상한

const VALID_MARKETS = new Set<AutoUploadMarket>(['bunjang', 'joongna', 'fruits', 'charan']);
const VALID_ACTIONS = new Set<AutoUploadAction>(['upload', 'bump', 'delete', 'update_price']);
const VALID_BATCH_ACTIONS = new Set<AutoUploadBatchAction>([
  'upload',
  'bump',
  'delete',
  'update_price',
  'rotate',
]);
const VALID_ITEM_STATUSES = new Set<PcHelperJobItemResult['status']>([
  'pending',
  'running',
  'success',
  'failed',
  'skipped',
]);

const MARKET_LABELS: Record<AutoUploadMarket, string> = {
  bunjang: '번개장터',
  joongna: '중고나라',
  fruits: '후르츠패밀리',
  charan: '차란',
};

const ACTION_LABELS: Record<AutoUploadAction, string> = {
  upload: '자동 업로드',
  bump: '끌어올리기',
  delete: '마켓 상품 삭제',
  update_price: '판매가격 수정',
};

const PID_FIELD_BY_MARKET: Record<
  AutoUploadMarket,
  'bunjangPid' | 'joongnaPid' | 'fruitsPid' | 'charanPid'
> = {
  bunjang: 'bunjangPid',
  joongna: 'joongnaPid',
  fruits: 'fruitsPid',
  charan: 'charanPid',
};

const DEFAULT_SESSIONS: PcHelperMarketSessionState = {
  bunjang: 'unknown',
  joongna: 'unknown',
  fruits: 'unknown',
  charan: 'unknown',
};

interface HelperHeartbeatEntry {
  lastHeartbeatMs: number;
  lastHeartbeatAt: string;
  helperVersion: string;
  pcName: string;
  sessions: PcHelperMarketSessionState;
  cancelRequestedFlag: boolean;
}

// 사용자 ID별 인메모리 하트비트 및 즉시 중단 신호 상태
const helperHeartbeatMap = new Map<number, HelperHeartbeatEntry>();

// 순환(삭제→재업로드) 1단계 삭제 완료 시 중복 report 호출로 2단계 재업로드 큐가 2개 생성되지 않도록 방지합니다.
const handledRotationDeleteJobIds = new Set<number>();

/**
 * 특정 사용자의 로컬 PC 헬퍼가 최근 HEARTBEAT_TTL_MS 이내에 생존 신호를 보냈는지 판별합니다.
 * - 자동화 스케줄러 및 상태 API가 단일 기준으로 온라인 여부를 참조할 수 있도록 export 합니다.
 */
export function isHelperConnectedForUser(userId: number): boolean {
  const hb = helperHeartbeatMap.get(userId);
  return Boolean(hb && Date.now() - hb.lastHeartbeatMs <= HEARTBEAT_TTL_MS);
}

/**
 * 단일 마켓 대상 PC 헬퍼 작업 큐 등록 공용 헬퍼
 * - 단건 큐(`/jobs`), 멀티마켓 일괄 큐(`/jobs/batch`), 판매완료 타 마켓 정리, KST 자동화 스케줄러가
 *   모두 100% 동일한 PID 검증·페이로드 정규화·제외 사유 집계 로직을 공유합니다.
 */
export async function enqueueMarketHelperJob(params: {
  userId: number;
  market: AutoUploadMarket;
  action: AutoUploadAction;
  productIds: number[];
  fruitsMode?: FruitsUploadMode;
  forceReupload?: boolean;
  followUpAction?: '' | 'upload';
  isRotationFollowUp?: boolean;
  logPrefix?: string;
}): Promise<{ job: PcHelperJob | null; skippedReasons: string[] }> {
  const seenIds = new Set<number>();
  const orderedProductIds: number[] = [];
  for (const rawId of params.productIds || []) {
    const id = Number(rawId);
    if (Number.isInteger(id) && id > 0 && !seenIds.has(id)) {
      seenIds.add(id);
      orderedProductIds.push(id);
    }
  }

  if (orderedProductIds.length === 0) {
    return {
      job: null,
      skippedReasons: ['작업을 실행할 상품을 최소 1개 이상 선택해 주세요.'],
    };
  }

  const userProducts = await dbStore.listProducts(params.userId);
  const productById = new Map<number, ProductItem>();
  for (const prod of userProducts) {
    productById.set(prod.id, prod);
  }

  const pidField = PID_FIELD_BY_MARKET[params.market];
  const marketLabel = MARKET_LABELS[params.market];
  const actionLabel = ACTION_LABELS[params.action];
  const fruitsMode: FruitsUploadMode = params.fruitsMode === 'ldplayer' ? 'ldplayer' : 'web';
  const forceReupload = Boolean(params.forceReupload || params.isRotationFollowUp);
  const nowIso = new Date().toISOString();

  const validPayloads: NormalizedMarketPayload[] = [];
  const jobItems: PcHelperJobItemResult[] = [];
  const skippedReasons: string[] = [];

  // 동일 마켓의 대기(queued)·실행(running) 중인 업로드·삭제 큐에 이미 포함된 상품 ID를 사전 수집해 연타 중복 등록을 원천 차단합니다.
  const inflightUploadProductIds = new Set<number>();
  const inflightDeleteProductIds = new Set<number>();
  if (params.action === 'upload' || params.action === 'delete') {
    const recentJobs = await dbStore.listPcHelperJobs(params.userId, 50);
    for (const existingJob of recentJobs) {
      if (
        (existingJob.status === 'queued' || existingJob.status === 'running') &&
        existingJob.market === params.market &&
        existingJob.action === params.action
      ) {
        for (const item of existingJob.items || []) {
          if (item.status === 'pending' || item.status === 'running') {
            if (params.action === 'upload') {
              inflightUploadProductIds.add(item.productId);
            } else {
              inflightDeleteProductIds.add(item.productId);
            }
          }
        }
      }
    }
  }

  for (const productId of orderedProductIds) {
    const product = productById.get(productId);
    if (!product) {
      skippedReasons.push(`상품 #${productId}: 카탈로그에서 상품을 찾을 수 없습니다.`);
      continue;
    }

    const existingPid = String(product[pidField] || '').trim();
    const hasActivePid = isActiveMarketplacePid(existingPid);

    if (params.action === 'upload') {
      // 1차 가드: 판매완료 상품은 어떤 경우에도 재업로드 큐에 진입할 수 없도록 차단합니다.
      if (product.status === 'sold') {
        skippedReasons.push(
          `[#${product.seqNum}] ${product.productName || '상품'}: 판매완료 상태 상품은 재업로드할 수 없습니다`
        );
        continue;
      }
      // 2차 가드: 이미 동일 마켓 업로드 대기·실행 중인 상품은 중복 큐 생성을 차단합니다.
      if (inflightUploadProductIds.has(product.id)) {
        skippedReasons.push(
          `[#${product.seqNum}] ${product.productName || '상품'}: 이미 ${marketLabel} 업로드 대기·실행 중입니다 (중복 차단)`
        );
        continue;
      }
      // 3차 가드: 기등록 활성 PID 보유 상품 차단 (dior-... 등 d-슬러그 포함)
      if (!forceReupload && hasActivePid) {
        skippedReasons.push(
          `[#${product.seqNum}] ${product.productName || '상품'}: 이미 ${marketLabel}에 등록된 상품입니다 (PID: ${existingPid})`
        );
        continue;
      }
    } else if (!hasActivePid) {
      // delete / bump / update_price는 해당 마켓에 활성 등록된 상품만 대상으로 삼고,
      // 미등록 상품은 깔끔히 제외해 멀티마켓 일괄 실행 전체가 실패하지 않도록 보호합니다.
      skippedReasons.push(
        `[#${product.seqNum}] ${product.productName || '상품'}: ${marketLabel}에 이미 미등록/삭제 상태입니다`
      );
      continue;
    } else if (params.action === 'delete' && inflightDeleteProductIds.has(product.id)) {
      // 이미 동일 마켓 삭제 대기·실행 중인 상품은 연타 중복 큐 생성을 차단합니다.
      skippedReasons.push(
        `[#${product.seqNum}] ${product.productName || '상품'}: 이미 ${marketLabel} 삭제 대기·실행 중입니다 (중복 차단)`
      );
      continue;
    }

    const normalized = buildNormalizedMarketPayload(product, {
      mode: params.action === 'delete' ? 'delete' : 'upload',
    });
    if (!normalized.ok) {
      skippedReasons.push(
        `[#${product.seqNum}] ${product.productName || '상품'}: ${normalized.error}`
      );
      continue;
    }

    validPayloads.push(normalized.payload);
    jobItems.push({
      productId: normalized.payload.productId,
      seqNum: normalized.payload.seqNum,
      warehouseCode: normalized.payload.warehouseCode,
      productName: normalized.payload.baseTitle,
      status: 'pending',
      ...(existingPid ? { pid: existingPid } : {}),
      updatedAt: nowIso,
    });
  }

  if (validPayloads.length === 0) {
    return { job: null, skippedReasons };
  }

  const logPrefixText = params.logPrefix ? `${params.logPrefix.trim()} ` : '';
  const initialLogs: string[] = [
    `${logPrefixText}[큐 등록] ${marketLabel} ${actionLabel} (${validPayloads.length}건${
      skippedReasons.length > 0 ? `, 제외 ${skippedReasons.length}건` : ''
    }) 대기열 등록 완료`,
  ];

  const job = await dbStore.createPcHelperJob({
    userId: params.userId,
    market: params.market,
    action: params.action,
    fruitsMode,
    followUpAction: params.followUpAction === 'upload' ? 'upload' : '',
    isRotationFollowUp: Boolean(params.isRotationFollowUp),
    items: jobItems,
    payloads: validPayloads,
    logs: initialLogs,
  });

  return { job, skippedReasons };
}

/**
 * 순환(삭제 → 재업로드) 1단계 삭제 작업이 정상 완료되었을 때,
 * 실제로 삭제에 성공했고 여전히 판매중(비판매완료)인 상품만 모아 2단계 재업로드 큐를 자동 체이닝합니다.
 */
async function enqueueRotationUploadFollowUp(
  userId: number,
  completedDeleteJob: PcHelperJob
): Promise<PcHelperJob | null> {
  if (handledRotationDeleteJobIds.has(completedDeleteJob.id)) {
    return null;
  }
  handledRotationDeleteJobIds.add(completedDeleteJob.id);
  if (handledRotationDeleteJobIds.size > 500) {
    const oldestId = handledRotationDeleteJobIds.values().next().value;
    if (oldestId !== undefined) {
      handledRotationDeleteJobIds.delete(oldestId);
    }
  }

  const succeededIds = completedDeleteJob.items
    .filter((item) => item.status === 'success')
    .map((item) => item.productId);
  if (succeededIds.length === 0) {
    return null;
  }

  // 삭제 진행 도중 판매완료로 바뀐 상품은 재업로드되면 안 되므로 최신 DB 상태로 한 번 더 걸러냅니다.
  const userProducts = await dbStore.listProducts(userId);
  const activeProductMap = new Map<number, ProductItem>();
  for (const prod of userProducts) {
    activeProductMap.set(prod.id, prod);
  }
  const eligibleIds = succeededIds.filter((pid) => {
    const prod = activeProductMap.get(pid);
    return Boolean(prod && prod.status !== 'sold');
  });

  if (eligibleIds.length === 0) {
    return null;
  }

  const { job: followUpJob } = await enqueueMarketHelperJob({
    userId,
    market: completedDeleteJob.market,
    action: 'upload',
    productIds: eligibleIds,
    fruitsMode: completedDeleteJob.fruitsMode,
    forceReupload: true,
    isRotationFollowUp: true,
    logPrefix: '[순환 2단계 재업로드]',
  });

  return followUpJob;
}

function resolveInstallerDownloadUrl(): string {
  return (process.env.PC_HELPER_DOWNLOAD_URL || '').trim() || DEFAULT_DOWNLOAD_URL;
}

function resolveInstallerVersion(): string {
  return (process.env.PC_HELPER_INSTALLER_VERSION || '').trim() || DEFAULT_INSTALLER_VERSION;
}

function resolveServerUrl(req: AuthenticatedRequest): string {
  const envPublic = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (envPublic) return envPublic;
  const clientOrigin = String(req.body?.clientOrigin || '').trim().replace(/\/+$/, '');
  if (clientOrigin && /^https?:\/\//i.test(clientOrigin)) return clientOrigin;
  const host = String(req.get('host') || '').trim();
  if (host) return `${req.protocol}://${host}`;
  return getPublicBaseUrl();
}

function normalizeWebSessionFlag(
  raw: unknown
): 'logged_in' | 'logged_out' | 'unknown' {
  if (raw === 'logged_in' || raw === 'logged_out') return raw;
  return 'unknown';
}

function normalizeCharanSessionFlag(
  raw: unknown
): 'ready' | 'ldplayer_off' | 'unknown' {
  if (raw === 'ready' || raw === 'ldplayer_off') return raw;
  if (raw === 'logged_in') return 'ready';
  if (raw === 'logged_out') return 'ldplayer_off';
  return 'unknown';
}

function sanitizeSessionState(raw: unknown): PcHelperMarketSessionState {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SESSIONS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    bunjang: normalizeWebSessionFlag(obj.bunjang),
    joongna: normalizeWebSessionFlag(obj.joongna),
    fruits: normalizeWebSessionFlag(obj.fruits),
    charan: normalizeCharanSessionFlag(obj.charan),
  };
}

interface HelperAgentRequest extends AuthenticatedRequest {
  helperUser?: StoredUserRecord;
}

/**
 * PC 헬퍼 데스크톱 에이전트 전용 Bearer / x-helper-token 인증 미들웨어
 */
async function requireHelperAgentAuth(
  req: HelperAgentRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = String(req.headers.authorization || '').trim();
    const headerToken = String(req.headers['x-helper-token'] || '').trim();
    const pairToken = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : headerToken;

    if (!pairToken) {
      res.status(401).json({
        success: false,
        error: 'PC 헬퍼 페어링 토큰이 누락되었습니다.',
      });
      return;
    }

    const user = await dbStore.findUserByPcHelperToken(pairToken);
    if (!user) {
      res.status(401).json({
        success: false,
        error: '유효하지 않거나 재발급으로 만료된 PC 헬퍼 페어링 토큰입니다.',
      });
      return;
    }

    if (user.isSuspended) {
      res.status(403).json({
        success: false,
        error: '이용이 일시 정지된 계정입니다. 관리자에게 문의해 주세요.',
      });
      return;
    }

    req.helperUser = user;
    next();
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'PC 헬퍼 인증 확인 중 서버 오류가 발생했습니다.',
    });
  }
}

// ============================================================================
// 1. 공개 설치파일 다운로드 및 최고관리자 릴리즈 바이너리 R2 업로드
// ============================================================================

pcHelperRouter.get('/download', (_req, res) => {
  res.redirect(302, resolveInstallerDownloadUrl());
});

/**
 * 스트림 요청 바디를 최대 허용 크기 내에서 단일 Buffer로 안전 수집합니다.
 * - Cloudflare R2 S3 호환 엔드포인트는 Content-Length가 확정된 Buffer PutObject 요청에서
 *   청크 서명 오류 없이 100% 안정적으로 업로드됩니다.
 */
async function collectRawRequestBuffer(
  req: AuthenticatedRequest,
  maxBytes: number
): Promise<Buffer> {
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > maxBytes) {
      throw new Error('업로드 파일 용량이 허용 한도(300MB)를 초과했습니다.');
    }
    return req.body;
  }

  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let aborted = false;

    req.on('data', (chunk: Buffer | string) => {
      if (aborted) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        aborted = true;
        reject(new Error('업로드 파일 용량이 허용 한도(300MB)를 초과했습니다.'));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (aborted) return;
      resolve(Buffer.concat(chunks));
    });

    req.on('error', (err) => {
      if (aborted) return;
      aborted = true;
      reject(err);
    });
  });
}

function createReleaseR2Client(): { client: S3Client; publicUrl: string } | null {
  if (!isR2Configured) return null;
  const accountId = (process.env.R2_ACCOUNT_ID || '').trim();
  const endpointEnv = (process.env.R2_ENDPOINT || '').trim().replace(/\/+$/, '');
  const endpoint =
    endpointEnv || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const publicUrl = (process.env.R2_PUBLIC_URL || '').trim().replace(/\/+$/, '');

  if (!endpoint || !accessKeyId || !secretAccessKey || !publicUrl) {
    return null;
  }

  return {
    client: new S3Client({
      region: 'auto',
      endpoint,
      credentials: { accessKeyId, secretAccessKey },
    }),
    publicUrl,
  };
}

/**
 * 최고관리자 전용 PC 헬퍼 설치파일(.exe 등) Cloudflare R2 `releases/` 업로드 엔드포인트
 */
pcHelperRouter.put(
  '/admin/upload-release',
  requireAuth,
  requireAdmin,
  async (req: AuthenticatedRequest, res) => {
    try {
      const rawFilename = String(
        req.query.filename || `Gujefit-PC-Helper-Setup-${DEFAULT_INSTALLER_VERSION}.exe`
      ).trim();
      const safeFilename = path.basename(rawFilename).replace(/[^a-zA-Z0-9._-]/g, '_');
      if (
        !safeFilename ||
        !/\.(exe|msi|zip|dmg|yml|blockmap)$/i.test(safeFilename)
      ) {
        res.status(400).json({
          success: false,
          error: '허용된 설치 패키지 확장자(.exe, .msi, .zip, .dmg, .yml, .blockmap)만 업로드할 수 있습니다.',
        });
        return;
      }

      const fileBuffer = await collectRawRequestBuffer(req, MAX_RELEASE_BINARY_BYTES);
      if (fileBuffer.length === 0) {
        res.status(400).json({
          success: false,
          error: '업로드할 바이너리 데이터가 비어 있습니다.',
        });
        return;
      }

      const objectKey = `releases/${safeFilename}`;
      const contentType = safeFilename.toLowerCase().endsWith('.yml')
        ? 'text/yaml; charset=utf-8'
        : 'application/octet-stream';

      const r2 = createReleaseR2Client();
      if (r2) {
        await r2.client.send(
          new PutObjectCommand({
            Bucket: R2_BUCKET_NAME,
            Key: objectKey,
            Body: fileBuffer,
            ContentLength: fileBuffer.length,
            ContentType: contentType,
            CacheControl: 'public, max-age=300',
          })
        );
        res.json({
          success: true,
          storage: 'cloudflare_r2',
          key: objectKey,
          sizeBytes: fileBuffer.length,
          url: `${r2.publicUrl}/${objectKey}`,
        });
        return;
      }

      // 로컬 개발 환경 폴백 저장
      const localDir = path.join(LOCAL_UPLOADS_DIR, 'releases');
      if (!fs.existsSync(localDir)) {
        fs.mkdirSync(localDir, { recursive: true });
      }
      fs.writeFileSync(path.join(localDir, safeFilename), fileBuffer);
      const baseUrl = resolveServerUrl(req);
      res.json({
        success: true,
        storage: 'local_disk_fallback',
        key: objectKey,
        sizeBytes: fileBuffer.length,
        url: `${baseUrl}/uploads/${objectKey}`,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '릴리즈 설치파일 업로드 중 오류가 발생했습니다.',
      });
    }
  }
);

/**
 * 배포 자동화 시크릿(x-release-secret) 또는 최고관리자 JWT(requireAuth + requireAdmin) 인증 미들웨어
 * - Cloudflare 프록시의 단일 요청 100MB 제한을 우회하기 위해 20MB 청크 멀티파트 업로드를 지원합니다.
 */
function requireReleaseUploadAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const configuredSecret = (process.env.RELEASE_UPLOAD_SECRET || '').trim();
  const providedSecret = String(req.headers['x-release-secret'] || '').trim();
  if (configuredSecret.length >= 24 && providedSecret.length === configuredSecret.length) {
    const a = Buffer.from(configuredSecret, 'utf8');
    const b = Buffer.from(providedSecret, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      next();
      return;
    }
  }
  requireAuth(req, res, () => {
    requireAdmin(req, res, next);
  });
}

pcHelperRouter.post(
  '/admin/release-multipart/init',
  requireReleaseUploadAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const rawFilename = String(
        req.body?.filename || `Gujefit-PC-Helper-Setup-${DEFAULT_INSTALLER_VERSION}.exe`
      ).trim();
      const safeFilename = path.basename(rawFilename).replace(/[^a-zA-Z0-9._-]/g, '_');
      if (!safeFilename || !/\.(exe|msi|zip|dmg|yml|blockmap)$/i.test(safeFilename)) {
        res.status(400).json({ success: false, error: '허용된 설치 패키지 확장자만 업로드 가능합니다.' });
        return;
      }
      const r2 = createReleaseR2Client();
      if (!r2) {
        res.status(400).json({ success: false, error: 'Cloudflare R2가 설정되지 않았습니다.' });
        return;
      }
      const objectKey = `releases/${safeFilename}`;
      const contentType = safeFilename.toLowerCase().endsWith('.yml')
        ? 'text/yaml; charset=utf-8'
        : 'application/octet-stream';
      const created = await r2.client.send(
        new CreateMultipartUploadCommand({
          Bucket: R2_BUCKET_NAME,
          Key: objectKey,
          ContentType: contentType,
          CacheControl: 'public, max-age=300',
        })
      );
      res.json({ success: true, uploadId: created.UploadId, key: objectKey });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || '멀티파트 초기화 실패' });
    }
  }
);

pcHelperRouter.put(
  '/admin/release-multipart/part',
  requireReleaseUploadAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const uploadId = String(req.query.uploadId || '').trim();
      const objectKey = String(req.query.key || '').trim();
      const partNumber = Number(req.query.partNumber || 0);
      if (!uploadId || !objectKey.startsWith('releases/') || !Number.isInteger(partNumber) || partNumber < 1) {
        res.status(400).json({ success: false, error: '유효한 uploadId, key, partNumber가 필요합니다.' });
        return;
      }
      const r2 = createReleaseR2Client();
      if (!r2) {
        res.status(400).json({ success: false, error: 'Cloudflare R2가 설정되지 않았습니다.' });
        return;
      }
      const chunkBuf = await collectRawRequestBuffer(req, 60 * 1024 * 1024);
      if (chunkBuf.length === 0) {
        res.status(400).json({ success: false, error: '청크 데이터가 비어 있습니다.' });
        return;
      }
      const partRes = await r2.client.send(
        new UploadPartCommand({
          Bucket: R2_BUCKET_NAME,
          Key: objectKey,
          UploadId: uploadId,
          PartNumber: partNumber,
          Body: chunkBuf,
          ContentLength: chunkBuf.length,
        })
      );
      res.json({ success: true, partNumber, etag: partRes.ETag });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || '멀티파트 청크 전송 실패' });
    }
  }
);

pcHelperRouter.post(
  '/admin/release-multipart/complete',
  requireReleaseUploadAuth,
  async (req: AuthenticatedRequest, res) => {
    try {
      const uploadId = String(req.body?.uploadId || '').trim();
      const objectKey = String(req.body?.key || '').trim();
      const parts = Array.isArray(req.body?.parts) ? req.body.parts : [];
      if (!uploadId || !objectKey.startsWith('releases/') || parts.length === 0) {
        res.status(400).json({ success: false, error: '유효한 uploadId, key, parts 배열이 필요합니다.' });
        return;
      }
      const r2 = createReleaseR2Client();
      if (!r2) {
        res.status(400).json({ success: false, error: 'Cloudflare R2가 설정되지 않았습니다.' });
        return;
      }
      await r2.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: R2_BUCKET_NAME,
          Key: objectKey,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: parts.map((p: any) => ({
              PartNumber: Number(p.PartNumber),
              ETag: String(p.ETag),
            })),
          },
        })
      );
      res.json({
        success: true,
        key: objectKey,
        url: `${r2.publicUrl}/${objectKey}`,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || '멀티파트 완료 처리 실패' });
    }
  }
);

// ============================================================================
// 2. 웹 스튜디오 클라이언트 전용 라우트 (JWT requireAuth)
// ============================================================================

pcHelperRouter.get('/status', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const hb = helperHeartbeatMap.get(userId);
    const connected = isHelperConnectedForUser(userId);
    const activeJobs = await dbStore.listPcHelperJobs(userId, 15);

    const payload: PcHelperStatusResponse = {
      success: true,
      connected,
      lastHeartbeatAt: hb?.lastHeartbeatAt || '',
      helperVersion: hb?.helperVersion || '',
      pcName: hb?.pcName || '',
      sessions: hb ? { ...hb.sessions } : { ...DEFAULT_SESSIONS },
      downloadUrl: resolveInstallerDownloadUrl(),
      installerVersion: resolveInstallerVersion(),
      activeJobs,
    };

    res.json(payload);
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'PC 헬퍼 연결 상태 조회에 실패했습니다.',
    });
  }
});

pcHelperRouter.post('/pair-token', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const regenerate = Boolean(req.body?.regenerate);
    const pairToken = await dbStore.getOrCreatePcHelperPairToken(userId, regenerate);
    if (regenerate) {
      helperHeartbeatMap.delete(userId);
    }

    res.json({
      success: true,
      pairToken,
      serverUrl: resolveServerUrl(req),
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '페어링 토큰 발급에 실패했습니다.',
    });
  }
});

pcHelperRouter.post('/jobs', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const rawMarket = String(req.body?.market || '').trim() as AutoUploadMarket;
    const rawAction = String(req.body?.action || '').trim() as AutoUploadAction;

    if (!VALID_MARKETS.has(rawMarket)) {
      res.status(400).json({
        success: false,
        error: '지원하지 않는 오픈마켓 대상입니다. (bunjang, joongna, fruits, charan)',
      });
      return;
    }

    if (!VALID_ACTIONS.has(rawAction)) {
      res.status(400).json({
        success: false,
        error: '지원하지 않는 작업 유형입니다. (upload, bump, delete, update_price)',
      });
      return;
    }

    const fruitsMode: FruitsUploadMode =
      req.body?.fruitsMode === 'ldplayer' ? 'ldplayer' : 'web';
    const forceReupload = Boolean(req.body?.forceReupload);

    const rawIds = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
    const orderedProductIds = rawIds
      .map((n: any) => Number(n))
      .filter((n: number) => Number.isInteger(n) && n > 0);

    if (orderedProductIds.length === 0) {
      res.status(400).json({
        success: false,
        error: '작업을 실행할 상품을 최소 1개 이상 선택해 주세요.',
      });
      return;
    }

    const { job, skippedReasons } = await enqueueMarketHelperJob({
      userId,
      market: rawMarket,
      action: rawAction,
      productIds: orderedProductIds,
      fruitsMode,
      forceReupload,
    });

    if (!job) {
      res.status(400).json({
        success: false,
        error:
          skippedReasons[0] ||
          '선택한 상품 중 현재 작업을 실행할 수 있는 상품이 없습니다.',
        skippedReasons,
      });
      return;
    }

    res.status(201).json({
      success: true,
      job,
      skippedReasons,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '원격 작업 큐 생성 중 오류가 발생했습니다.',
    });
  }
});

/**
 * 멀티마켓 일괄 작업 큐 생성 (업로드 · 끌어올리기 · 삭제 · 가격수정 · 2단계 순환)
 * - 마켓별로 독립된 큐를 생성하므로 일부 마켓에 미등록 상품이 섞여 있어도 가능한 마켓 작업은 중단 없이 정상 등록됩니다.
 */
pcHelperRouter.post('/jobs/batch', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const rawAction = String(req.body?.action || '').trim() as AutoUploadBatchAction;

    if (!VALID_BATCH_ACTIONS.has(rawAction)) {
      res.status(400).json({
        success: false,
        error:
          '지원하지 않는 일괄 작업 유형입니다. (upload, bump, delete, update_price, rotate)',
      });
      return;
    }

    const rawMarkets = Array.isArray(req.body?.markets) ? req.body.markets : [];
    const seenMarkets = new Set<AutoUploadMarket>();
    const uniqueMarkets: AutoUploadMarket[] = [];
    for (const rawMarket of rawMarkets) {
      const m = String(rawMarket || '').trim() as AutoUploadMarket;
      if (VALID_MARKETS.has(m) && !seenMarkets.has(m)) {
        seenMarkets.add(m);
        uniqueMarkets.push(m);
      }
    }

    if (uniqueMarkets.length === 0) {
      res.status(400).json({
        success: false,
        error: '작업할 오픈마켓을 최소 1개 이상 선택해 주세요.',
      });
      return;
    }

    const rawIds = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
    const seenIds = new Set<number>();
    const orderedProductIds: number[] = [];
    for (const rawId of rawIds) {
      const id = Number(rawId);
      if (Number.isInteger(id) && id > 0 && !seenIds.has(id)) {
        seenIds.add(id);
        orderedProductIds.push(id);
      }
    }

    if (orderedProductIds.length === 0) {
      res.status(400).json({
        success: false,
        error: '작업을 실행할 상품을 최소 1개 이상 선택해 주세요.',
      });
      return;
    }

    const fruitsMode: FruitsUploadMode =
      req.body?.fruitsMode === 'ldplayer' ? 'ldplayer' : 'web';
    const forceReupload = Boolean(req.body?.forceReupload);

    const jobs: PcHelperJob[] = [];
    const skippedByMarket: Partial<Record<AutoUploadMarket, string[]>> = {};
    let totalQueuedItems = 0;

    for (const market of uniqueMarkets) {
      const result =
        rawAction === 'rotate'
          ? await enqueueMarketHelperJob({
              userId,
              market,
              action: 'delete',
              productIds: orderedProductIds,
              fruitsMode,
              followUpAction: 'upload',
              logPrefix: '[순환 1단계 삭제]',
            })
          : await enqueueMarketHelperJob({
              userId,
              market,
              action: rawAction,
              productIds: orderedProductIds,
              fruitsMode,
              forceReupload,
            });

      if (result.job) {
        jobs.push(result.job);
        totalQueuedItems += result.job.items.length;
      }
      if (result.skippedReasons.length > 0) {
        skippedByMarket[market] = result.skippedReasons;
      }
    }

    if (jobs.length === 0) {
      const firstSkipReason =
        Object.values(skippedByMarket).find((arr) => Array.isArray(arr) && arr.length > 0)?.[0] ||
        '실행 가능한 상품이 없습니다.';
      res.status(400).json({
        success: false,
        error: firstSkipReason,
        skippedByMarket,
      });
      return;
    }

    res.status(201).json({
      success: true,
      jobs,
      totalQueuedItems,
      skippedByMarket,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '멀티마켓 일괄 작업 큐 생성 중 오류가 발생했습니다.',
    });
  }
});

pcHelperRouter.post('/jobs/cancel', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const rawJobId = req.body?.jobId !== undefined ? Number(req.body.jobId) : undefined;
    const jobId =
      rawJobId !== undefined && Number.isInteger(rawJobId) && rawJobId > 0
        ? rawJobId
        : undefined;

    const { cancelledCount, cancelledRunningCount } = await dbStore.cancelPcHelperJobs(
      userId,
      jobId
    );

    if (cancelledRunningCount > 0 || cancelledCount > 0) {
      const existingHb = helperHeartbeatMap.get(userId);
      if (existingHb) {
        existingHb.cancelRequestedFlag = true;
      }
    }

    res.json({
      success: true,
      cancelledCount,
      cancelledRunningCount,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '작업 중단 요청 처리에 실패했습니다.',
    });
  }
});

// ============================================================================
// 2-1. 멀티마켓 예약 자동화 (매일 상단업 · 미판매 장기상품 자동 순환) API
// ============================================================================

pcHelperRouter.get('/automation', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const snapshot = await buildAutomationSnapshotForUser(req.authUser!.userId);
    res.json({
      success: true,
      ...snapshot,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '자동화 예약 설정 조회에 실패했습니다.',
    });
  }
});

pcHelperRouter.put('/automation', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const user = await dbStore.findUserById(userId);
    if (!user) {
      res.status(404).json({ success: false, error: '사용자를 찾을 수 없습니다.' });
      return;
    }

    const currentConfig = normalizeMarketAutomationConfig(user.automationConfig);
    const rawInput =
      req.body?.config && typeof req.body.config === 'object' ? req.body.config : req.body;
    const rawDaily =
      rawInput?.dailyBump && typeof rawInput.dailyBump === 'object'
        ? rawInput.dailyBump
        : undefined;
    const rawStale =
      rawInput?.staleRotation && typeof rawInput.staleRotation === 'object'
        ? rawInput.staleRotation
        : undefined;

    // 실행 이력(lastRunDateKst, lastRunSummary)은 서버 스케줄러가 관리하는 읽기 전용 감사 필드이므로
    // 설정 화면을 오래 열어둔 뒤 저장하더라도 당일 실행 기록이 덮어쓰이지 않도록 DB 기존값을 항상 보존합니다.
    const nextConfig = normalizeMarketAutomationConfig({
      dailyBump: {
        ...currentConfig.dailyBump,
        ...(rawDaily || {}),
        lastRunDateKst: currentConfig.dailyBump.lastRunDateKst,
        lastRunSummary: currentConfig.dailyBump.lastRunSummary,
      },
      staleRotation: {
        ...currentConfig.staleRotation,
        ...(rawStale || {}),
        lastRunDateKst: currentConfig.staleRotation.lastRunDateKst,
        lastRunSummary: currentConfig.staleRotation.lastRunSummary,
      },
      requireHelperOnline:
        rawInput?.requireHelperOnline !== undefined
          ? Boolean(rawInput.requireHelperOnline)
          : currentConfig.requireHelperOnline,
    });

    await dbStore.updateUserAutomationConfig(userId, nextConfig);
    const snapshot = await buildAutomationSnapshotForUser(userId);

    res.json({
      success: true,
      ...snapshot,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '자동화 예약 설정 저장에 실패했습니다.',
    });
  }
});

pcHelperRouter.post('/automation/run-now', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.authUser!.userId;
    const mode = String(req.body?.mode || '').trim();
    if (mode !== 'dailyBump' && mode !== 'staleRotation') {
      res.status(400).json({
        success: false,
        error: '실행할 자동화 모드(dailyBump 또는 staleRotation)를 선택해 주세요.',
      });
      return;
    }

    const result =
      mode === 'dailyBump'
        ? await runDailyBumpForUser(userId, { manual: true })
        : await runStaleRotationForUser(userId, { manual: true });

    res.json({
      success: true,
      summary: result.summary,
      queuedJobCount: result.queuedJobCount,
      gujeroRotatedCount: result.gujeroRotatedCount,
      targetItemCount: result.targetItemCount,
      config: result.config,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '자동화 즉시 실행 중 오류가 발생했습니다.',
    });
  }
});

// ============================================================================
// 3. PC 헬퍼 데스크톱 에이전트 전용 라우트 (Bearer pairToken / x-helper-token)
// ============================================================================

pcHelperRouter.post(
  '/agent/heartbeat',
  requireHelperAgentAuth,
  async (req: HelperAgentRequest, res) => {
    try {
      const user = req.helperUser!;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const prevHb = helperHeartbeatMap.get(user.id);
      const wasConnected = Boolean(prevHb && nowMs - prevHb.lastHeartbeatMs <= HEARTBEAT_TTL_MS);

      const helperVersion = String(
        req.body?.helperVersion || prevHb?.helperVersion || DEFAULT_INSTALLER_VERSION
      )
        .trim()
        .slice(0, 40);
      const pcName = String(req.body?.pcName ?? prevHb?.pcName ?? '')
        .trim()
        .slice(0, 100);
      const sessions =
        req.body?.sessions !== undefined
          ? sanitizeSessionState(req.body.sessions)
          : prevHb
            ? { ...prevHb.sessions }
            : { ...DEFAULT_SESSIONS };

      const recentJobs = await dbStore.listPcHelperJobs(user.id, 15);
      const hasQueuedJob = recentJobs.some((j) => j.status === 'queued');

      const currentJobId = Number(req.body?.currentJobId || 0);
      const currentJobCancelled =
        currentJobId > 0 &&
        recentJobs.some((j) => j.id === currentJobId && j.status === 'cancelled');
      const cancelRequested = Boolean(prevHb?.cancelRequestedFlag || currentJobCancelled);

      helperHeartbeatMap.set(user.id, {
        lastHeartbeatMs: nowMs,
        lastHeartbeatAt: nowIso,
        helperVersion,
        pcName,
        sessions,
        // 1회 전달 후 메모리 플래그는 해제하되, currentJobId가 취소된 작업이면 계속 true를 반환합니다.
        cancelRequestedFlag: false,
      });

      // 오프라인 상태였던 PC 헬퍼가 방금 온라인으로 복귀했다면, 보류 중이던 당일 예약 자동화를 비동기로 즉시 점검합니다.
      if (!wasConnected) {
        void triggerAutomationCheckForUser(user.id);
      }

      res.json({
        success: true,
        user: {
          id: user.id,
          username: user.username,
          shopName: user.shopName,
        },
        hasQueuedJob,
        cancelRequested,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '하트비트 처리 실패',
      });
    }
  }
);

/**
 * PC 헬퍼 완전 종료 시 즉시 오프라인 신호를 수신해 웹 스튜디오가 TTL 만료를 기다리지 않고
 * 곧바로 오프라인 상태로 전환되도록 인메모리 하트비트 엔트리를 제거합니다.
 */
pcHelperRouter.post(
  '/agent/offline',
  requireHelperAgentAuth,
  async (req: HelperAgentRequest, res) => {
    try {
      const user = req.helperUser!;
      helperHeartbeatMap.delete(user.id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '오프라인 처리 실패',
      });
    }
  }
);

pcHelperRouter.post(
  '/agent/claim',
  requireHelperAgentAuth,
  async (req: HelperAgentRequest, res) => {
    try {
      const user = req.helperUser!;
      const existingHb = helperHeartbeatMap.get(user.id);
      if (existingHb) {
        existingHb.lastHeartbeatMs = Date.now();
        existingHb.lastHeartbeatAt = new Date().toISOString();
        existingHb.cancelRequestedFlag = false;
      }

      const job: PcHelperJob | null = await dbStore.claimNextPcHelperJob(user.id);
      res.json({
        success: true,
        job,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '대기 작업 수신(claim) 처리 실패',
      });
    }
  }
);

pcHelperRouter.post(
  '/agent/report',
  requireHelperAgentAuth,
  async (req: HelperAgentRequest, res) => {
    try {
      const user = req.helperUser!;
      const existingHb = helperHeartbeatMap.get(user.id);
      if (existingHb) {
        existingHb.lastHeartbeatMs = Date.now();
        existingHb.lastHeartbeatAt = new Date().toISOString();
      }

      const jobId = Number(req.body?.jobId);
      if (!Number.isInteger(jobId) || jobId <= 0) {
        res.status(400).json({
          success: false,
          error: '유효한 jobId가 필요합니다.',
        });
        return;
      }

      const rawProductId =
        req.body?.productId !== undefined ? Number(req.body.productId) : undefined;
      const productId =
        rawProductId !== undefined && Number.isInteger(rawProductId) && rawProductId > 0
          ? rawProductId
          : undefined;

      const rawItemStatus = String(req.body?.itemStatus || '').trim();
      const itemStatus = VALID_ITEM_STATUSES.has(
        rawItemStatus as PcHelperJobItemResult['status']
      )
        ? (rawItemStatus as PcHelperJobItemResult['status'])
        : undefined;

      const pid = req.body?.pid !== undefined ? String(req.body.pid).trim() : undefined;
      const error =
        req.body?.error !== undefined ? String(req.body.error).trim() : undefined;
      const logLine =
        req.body?.logLine !== undefined ? String(req.body.logLine) : undefined;
      const jobCompleted = Boolean(req.body?.jobCompleted);
      const rawJobStatus = String(req.body?.jobStatus || '').trim();
      const jobStatus: PcHelperJob['status'] | undefined =
        rawJobStatus === 'failed' ||
        rawJobStatus === 'completed' ||
        rawJobStatus === 'cancelled'
          ? rawJobStatus
          : undefined;

      const updatedJob = await dbStore.updatePcHelperJobProgress({
        userId: user.id,
        jobId,
        productId,
        itemStatus,
        pid,
        error,
        logLine,
        jobCompleted,
        jobStatus,
      });

      if (!updatedJob) {
        res.status(404).json({
          success: false,
          error: '해당 작업 레코드를 찾을 수 없습니다.',
        });
        return;
      }

      // 업로드·상단업·삭제 성공 시 상품 원장(PID 및 채널별 이벤트 메타)을 먼저 확정 반영합니다.
      // (마지막 상품 보고와 jobCompleted=true가 한 요청으로 함께 들어와도 2단계 순환 큐가 최신 'd_...' PID를 읽도록 선행 실행)
      let pidSaved = false;
      if (productId && itemStatus === 'success') {
        const pidField = PID_FIELD_BY_MARKET[updatedJob.market];
        if (updatedJob.action === 'upload' && pid) {
          const savedProd = await dbStore.updateProduct(user.id, productId, {
            [pidField]: pid,
          });
          pidSaved = Boolean(savedProd);
          if (!savedProd) {
            console.warn(
              `[PcHelper] 업로드 PID 원장 저장 실패 (user#${user.id}, product#${productId}, market=${updatedJob.market}, pid=${pid})`
            );
          } else {
            await dbStore.recordProductMarketEvent(
              user.id,
              productId,
              updatedJob.market,
              updatedJob.isRotationFollowUp ? 'rotated' : 'uploaded'
            );
          }
        } else if (updatedJob.action === 'bump') {
          await dbStore.recordProductMarketEvent(
            user.id,
            productId,
            updatedJob.market,
            'bumped'
          );
        } else if (updatedJob.action === 'delete') {
          if (pid) {
            // d-시작 실물 슬러그(예: dior-...)가 삭제 마커로 오인되지 않도록 공용 포매터로 'd_' 접두어를 통일합니다.
            const deletedPid = formatDeletedMarketplacePid(pid);
            await dbStore.updateProduct(user.id, productId, {
              [pidField]: deletedPid,
            });
          } else {
            const currentProd = await dbStore.getProductById(user.id, productId);
            const prevPid = String(currentProd?.[pidField] || '').trim();
            const deletedPid = prevPid ? formatDeletedMarketplacePid(prevPid) : '';
            await dbStore.updateProduct(user.id, productId, {
              [pidField]: deletedPid,
            });
          }
        }
      }

      // 순환(삭제 → 재업로드) 1단계 삭제 작업 완료 시 성공 항목에 한해 2단계 재업로드 큐를 자동 체이닝합니다.
      let followUpJob: PcHelperJob | null = null;
      if (
        jobCompleted &&
        updatedJob.action === 'delete' &&
        updatedJob.followUpAction === 'upload' &&
        updatedJob.status !== 'cancelled'
      ) {
        try {
          followUpJob = await enqueueRotationUploadFollowUp(user.id, updatedJob);
        } catch (followErr: any) {
          console.warn(
            `[PcHelper] 순환 2단계 재업로드 자동 생성 실패 (deleteJob#${updatedJob.id}):`,
            followErr?.message || followErr
          );
        }
      }

      res.json({
        success: true,
        job: updatedJob,
        cancelRequested: updatedJob.status === 'cancelled',
        pidSaved,
        ...(followUpJob ? { followUpJobId: followUpJob.id } : {}),
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '작업 진행 보고(report) 처리 실패',
      });
    }
  }
);
