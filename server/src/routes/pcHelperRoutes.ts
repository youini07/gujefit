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
  isActiveMarketplacePid,
} from '../../../shared/autoUploadPayload.js';
import type {
  AutoUploadAction,
  AutoUploadMarket,
  FruitsUploadMode,
  NormalizedMarketPayload,
  PcHelperJob,
  PcHelperJobItemResult,
  PcHelperMarketSessionState,
  PcHelperStatusResponse,
  ProductItem,
} from '../../../shared/types.js';

/**
 * [server/src/routes/pcHelperRoutes.ts]
 * 구제핏 웹 스튜디오 <-> 고객 로컬 PC 헬퍼(4대 오픈마켓 자동 업로더) 실시간 브릿지 REST API
 *
 * 왜 서버 중계 큐 구조로 설계했는가:
 * - 고객 PC에 인바운드 포트 개방이나 방화벽 설정을 요구하지 않고, 로컬 PC 헬퍼가 아웃바운드 HTTPS 폴링만으로
 *   번개장터·중고나라·후르츠패밀리·차란 작업을 안전하게 수신·실행·원장 동기화할 수 있게 하기 위함입니다.
 */

export const pcHelperRouter = Router();

const DEFAULT_INSTALLER_VERSION = '1.0.0';
const DEFAULT_DOWNLOAD_URL =
  'https://img.gujefit.com/releases/Gujefit-PC-Helper-Setup-1.0.0.exe';
const HEARTBEAT_TTL_MS = 45_000;
const MAX_RELEASE_BINARY_BYTES = 300 * 1024 * 1024; // 300MB 상한

const VALID_MARKETS = new Set<AutoUploadMarket>(['bunjang', 'joongna', 'fruits', 'charan']);
const VALID_ACTIONS = new Set<AutoUploadAction>(['upload', 'bump', 'delete', 'update_price']);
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
    const connected = Boolean(hb && Date.now() - hb.lastHeartbeatMs <= HEARTBEAT_TTL_MS);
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

    const userProducts = await dbStore.listProducts(userId);
    const productById = new Map<number, ProductItem>();
    for (const prod of userProducts) {
      productById.set(prod.id, prod);
    }

    const pidField = PID_FIELD_BY_MARKET[rawMarket];
    const marketLabel = MARKET_LABELS[rawMarket];
    const actionLabel = ACTION_LABELS[rawAction];
    const nowIso = new Date().toISOString();

    const validPayloads: NormalizedMarketPayload[] = [];
    const jobItems: PcHelperJobItemResult[] = [];
    const skippedReasons: string[] = [];

    for (const productId of orderedProductIds) {
      const product = productById.get(productId);
      if (!product) {
        skippedReasons.push(`상품 #${productId}: 카탈로그에서 상품을 찾을 수 없습니다.`);
        continue;
      }

      const existingPid = String(product[pidField] || '').trim();
      if (rawAction === 'upload' && !forceReupload && isActiveMarketplacePid(existingPid)) {
        skippedReasons.push(
          `[#${product.seqNum}] ${product.productName || '상품'}: 이미 ${marketLabel}에 등록된 상품입니다 (PID: ${existingPid})`
        );
        continue;
      }

      const normalized = buildNormalizedMarketPayload(product);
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
      res.status(400).json({
        success: false,
        error:
          skippedReasons[0] ||
          '선택한 상품 중 현재 작업을 실행할 수 있는 상품이 없습니다.',
        skippedReasons,
      });
      return;
    }

    const initialLogs: string[] = [
      `[큐 등록] ${marketLabel} ${actionLabel} (${validPayloads.length}건${
        skippedReasons.length > 0 ? `, 제외 ${skippedReasons.length}건` : ''
      }) 대기열 등록 완료`,
    ];

    const job = await dbStore.createPcHelperJob({
      userId,
      market: rawMarket,
      action: rawAction,
      fruitsMode,
      items: jobItems,
      payloads: validPayloads,
      logs: initialLogs,
    });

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

      // 업로드 성공 시 즉시 상품 테이블에 마켓별 PID를 영구 기록하고, 삭제 성공 시 'd_...' 삭제 마커로 전환합니다.
      if (productId && itemStatus === 'success') {
        const pidField = PID_FIELD_BY_MARKET[updatedJob.market];
        if (updatedJob.action === 'upload' && pid) {
          await dbStore.updateProduct(user.id, productId, {
            [pidField]: pid,
          });
        } else if (updatedJob.action === 'delete') {
          if (pid) {
            const deletedPid = /^d/i.test(pid) ? pid : `d_${pid}`;
            await dbStore.updateProduct(user.id, productId, {
              [pidField]: deletedPid,
            });
          } else {
            const currentProd = await dbStore.getProductById(user.id, productId);
            const prevPid = String(currentProd?.[pidField] || '').trim();
            const deletedPid = prevPid
              ? /^d/i.test(prevPid)
                ? prevPid
                : `d_${prevPid}`
              : '';
            await dbStore.updateProduct(user.id, productId, {
              [pidField]: deletedPid,
            });
          }
        }
      }

      res.json({
        success: true,
        job: updatedJob,
        cancelRequested: updatedJob.status === 'cancelled',
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || '작업 진행 보고(report) 처리 실패',
      });
    }
  }
);
