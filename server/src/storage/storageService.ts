import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import dotenv from 'dotenv';

dotenv.config();

/**
 * [server/src/storage/storageService.ts]
 * Cloudflare R2 영구 이미지 스토리지 + 로컬 정적 디렉터리 자동 폴백 어댑터
 *
 * 왜 이 구조가 필수적인가:
 * - 번개장터 프로상점, 네이버 스마트스토어, 카페24 일괄등록 엑셀 양식은 모두 `https://...`로 시작하는
 *   외부 공개 이미지 URL을 요구합니다.
 * - 프로덕션에서는 Egress 요금이 $0인 Cloudflare R2에 영구 저장하여 정식 HTTPS URL을 발급하고,
 * - 아직 R2 키를 설정하지 않은 로컬 테스트 단계에서는 `uploads/` 폴더에 저장하여 끊김 없이 검증할 수 있게 합니다.
 */

const R2_ACCOUNT_ID = (process.env.R2_ACCOUNT_ID || '').trim();
const R2_ENDPOINT_ENV = (process.env.R2_ENDPOINT || '').trim().replace(/\/+$/, '');
const R2_ACCESS_KEY_ID = (process.env.R2_ACCESS_KEY_ID || '').trim();
const R2_SECRET_ACCESS_KEY = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
export const R2_BUCKET_NAME = (process.env.R2_BUCKET_NAME || 'gujefit-images').trim();
const R2_PUBLIC_URL = (process.env.R2_PUBLIC_URL || '').trim().replace(/\/+$/, '');

// Cloudflare 대시보드의 S3 API 엔드포인트(R2_ENDPOINT) 또는 Account ID(R2_ACCOUNT_ID) 둘 다 유연하게 지원
const RESOLVED_R2_ENDPOINT =
  R2_ENDPOINT_ENV || (R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '');

export const isR2Configured = Boolean(
  RESOLVED_R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_PUBLIC_URL
);

const r2Client = isR2Configured
  ? new S3Client({
      region: 'auto',
      endpoint: RESOLVED_R2_ENDPOINT,
      credentials: {
        accessKeyId: R2_ACCESS_KEY_ID,
        secretAccessKey: R2_SECRET_ACCESS_KEY,
      },
    })
  : null;

export const LOCAL_UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function getExtensionFromMime(mimeType: string): string {
  const clean = mimeType.toLowerCase();
  if (clean.includes('png')) return 'png';
  if (clean.includes('webp')) return 'webp';
  return 'jpg';
}

export function getPublicBaseUrl(reqOrigin?: string): string {
  const envUrl = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (envUrl) return envUrl;
  if (reqOrigin) return reqOrigin.replace(/\/+$/, '');
  const port = process.env.PORT || '4000';
  return `http://localhost:${port}`;
}

export async function uploadImageBuffer(params: {
  username: string;
  folderKey: string;
  buffer: Buffer;
  mimeType?: string;
  filePrefix?: string;
  reqOrigin?: string;
}): Promise<{ url: string; key: string }> {
  const mimeType = params.mimeType || 'image/jpeg';
  const ext = getExtensionFromMime(mimeType);
  const safeUser = params.username.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeFolder = params.folderKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  const rand = crypto.randomBytes(4).toString('hex');
  const fileName = `${params.filePrefix || 'img'}_${Date.now()}_${rand}.${ext}`;
  const objectKey = `products/${safeUser}/${safeFolder}/${fileName}`;

  if (isR2Configured && r2Client) {
    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET_NAME,
        Key: objectKey,
        Body: params.buffer,
        ContentType: mimeType,
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );
    return {
      key: objectKey,
      url: `${R2_PUBLIC_URL}/${objectKey}`,
    };
  }

  const targetDir = path.join(LOCAL_UPLOADS_DIR, 'products', safeUser, safeFolder);
  ensureDir(targetDir);
  const fullPath = path.join(targetDir, fileName);
  fs.writeFileSync(fullPath, params.buffer);

  const base = getPublicBaseUrl(params.reqOrigin);
  return {
    key: objectKey,
    url: `${base}/uploads/${objectKey}`,
  };
}

export async function uploadBase64Image(params: {
  username: string;
  folderKey: string;
  base64OrDataUrl: string;
  mimeType?: string;
  filePrefix?: string;
  reqOrigin?: string;
}): Promise<{ url: string; key: string; buffer: Buffer; mimeType: string }> {
  let detectedMime = params.mimeType || 'image/jpeg';
  let rawB64 = params.base64OrDataUrl.trim();
  const match = rawB64.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/i);
  if (match) {
    detectedMime = match[1];
    rawB64 = match[2];
  }
  const buffer = Buffer.from(rawB64, 'base64');
  const uploaded = await uploadImageBuffer({
    username: params.username,
    folderKey: params.folderKey,
    buffer,
    mimeType: detectedMime,
    filePrefix: params.filePrefix,
    reqOrigin: params.reqOrigin,
  });
  return { ...uploaded, buffer, mimeType: detectedMime };
}

/**
 * 저장된 이미지 URL(로컬 `/uploads/...` 또는 외부 `https://...` R2 URL)에서 원본 Buffer를 읽어옵니다.
 * - AI 착샷 합성, 8부위 디테일컷 Jimp 생성, 구제로 R2 재전송 시 공통으로 사용합니다.
 */
export async function readImageBufferFromUrl(imageUrl: string): Promise<{
  buffer: Buffer;
  mimeType: string;
}> {
  const trimmed = String(imageUrl || '').trim();
  if (!trimmed) {
    throw new Error('이미지 URL이 비어 있습니다.');
  }

  const uploadsMarker = '/uploads/';
  const markerIdx = trimmed.indexOf(uploadsMarker);
  if (markerIdx >= 0 && !isR2Configured) {
    const relPath = trimmed
      .slice(markerIdx + uploadsMarker.length)
      .split('?')[0]
      .replace(/\.\./g, '');
    const localFile = path.join(LOCAL_UPLOADS_DIR, relPath);
    if (fs.existsSync(localFile)) {
      const ext = path.extname(localFile).toLowerCase();
      const mimeType =
        ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      return { buffer: fs.readFileSync(localFile), mimeType };
    }
  }

  const res = await fetch(trimmed);
  if (!res.ok) {
    throw new Error(`이미지를 불러오지 못했습니다 (HTTP ${res.status}): ${trimmed}`);
  }
  const arrayBuf = await res.arrayBuffer();
  const mimeType = res.headers.get('content-type') || 'image/jpeg';
  return { buffer: Buffer.from(arrayBuf), mimeType };
}
