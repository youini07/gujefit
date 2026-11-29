/**
 * [pc-helper/src/imageFetcher.ts]
 * 구제핏 클라우드(Cloudflare R2: img.gujefit.com / 로컬 개발 서버) 이미지 다운로드 및 임시 폴더 관리 모듈
 *
 * 왜 배열 인덱스 순서(01.jpg, 02.jpg, ...)를 엄격히 고정하는가:
 * - 구제핏 스튜디오에서 셀러가 정렬한 [1번 모델착샷/누끼 -> 원본 상세컷 -> 8부위 디테일 합본컷] 순서가
 *   오픈마켓 대표 썸네일(1번 사진)에 그대로 반영되어야 전환율 손실과 썸네일 뒤바뀜이 발생하지 않기 때문입니다.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const TEMP_ROOT_DIR = path.join(os.tmpdir(), 'gujefit-helper-images');

export interface DownloadedImagesBundle {
  tempDir: string;
  imagePaths: string[];
}

function inferImageExtension(url: string, contentType: string): string {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('png')) return '.png';
  if (ct.includes('webp')) return '.webp';
  if (ct.includes('jpeg') || ct.includes('jpg')) return '.jpg';

  const cleanPath = String(url || '').split('?')[0].toLowerCase();
  if (cleanPath.endsWith('.png')) return '.png';
  if (cleanPath.endsWith('.webp')) return '.webp';
  return '.jpg';
}

function resolveFullImageUrl(rawUrl: string, serverUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const base = String(serverUrl || 'https://www.gujefit.com').replace(/\/+$/, '');
  return trimmed.startsWith('/') ? `${base}${trimmed}` : `${base}/${trimmed}`;
}

async function fetchBufferWithRetry(fullUrl: string, retries: number = 2): Promise<{ buffer: Buffer; contentType: string }> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(fullUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Gujefit-PC-Helper/1.0.1',
          'Accept': 'image/*,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(25000),
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${fullUrl})`);
      }

      const arrayBuf = await res.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      if (buffer.length === 0) {
        throw new Error(`빈 이미지 파일 응답 (0 bytes): ${fullUrl}`);
      }

      return {
        buffer,
        contentType: res.headers.get('content-type') || 'image/jpeg',
      };
    } catch (err: any) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
      }
    }
  }

  throw lastError || new Error(`이미지 다운로드 실패: ${fullUrl}`);
}

/**
 * 지정된 상한 매수(번장 12장, 중고나라·후르츠웹·차란 10장, 후르츠앱 7장)만큼
 * 정확한 순서(01.jpg, 02.jpg, ...)로 임시 폴더에 다운로드합니다.
 */
export async function downloadProductImagesToTemp(params: {
  jobId: number | string;
  productId: number;
  imageUrls: string[];
  maxCount: number;
  serverUrl: string;
}): Promise<DownloadedImagesBundle> {
  const urls = Array.isArray(params.imageUrls)
    ? params.imageUrls.map((u) => resolveFullImageUrl(u, params.serverUrl)).filter(Boolean).slice(0, params.maxCount)
    : [];

  if (urls.length === 0) {
    throw new Error('상품에 등록된 이미지 URL이 없어 오픈마켓 업로드를 진행할 수 없습니다.');
  }

  const tempDir = path.join(
    TEMP_ROOT_DIR,
    `job_${params.jobId}_prod_${params.productId}_${Date.now()}`
  );
  fs.mkdirSync(tempDir, { recursive: true });

  const imagePaths: string[] = [];
  try {
    for (let i = 0; i < urls.length; i++) {
      const targetUrl = urls[i];
      const { buffer, contentType } = await fetchBufferWithRetry(targetUrl, 2);
      const ext = inferImageExtension(targetUrl, contentType);
      const fileName = `${String(i + 1).padStart(2, '0')}${ext}`;
      const filePath = path.join(tempDir, fileName);

      fs.writeFileSync(filePath, buffer);
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size <= 0) {
        throw new Error(`다운로드된 임시 이미지 무결성 검증 실패: ${fileName}`);
      }
      imagePaths.push(filePath);
    }

    return { tempDir, imagePaths };
  } catch (err) {
    cleanupTempImageDir(tempDir);
    throw err;
  }
}

/**
 * 단일 상품 업로드 종료 직후 임시 이미지 폴더를 즉시 정리합니다.
 */
export function cleanupTempImageDir(tempDir?: string): void {
  if (!tempDir) return;
  try {
    if (tempDir.startsWith(TEMP_ROOT_DIR) && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  } catch {
    // 파일 핸들 해제 지연 시 다음 실행 청소 루틴에서 회수
  }
}

/**
 * 헬퍼 부팅 시 비정상 종료로 남아 있을 수 있는 6시간 경과 임시 폴더를 일괄 청소합니다.
 */
export function sweepStaleTempImageDirs(): void {
  try {
    if (!fs.existsSync(TEMP_ROOT_DIR)) return;
    const cutoff = Date.now() - 6 * 60 * 60 * 1000;
    for (const entry of fs.readdirSync(TEMP_ROOT_DIR)) {
      const fullPath = path.join(TEMP_ROOT_DIR, entry);
      try {
        const st = fs.statSync(fullPath);
        if (st.isDirectory() && st.mtimeMs < cutoff) {
          fs.rmSync(fullPath, { recursive: true, force: true });
        }
      } catch {
        // 무시
      }
    }
  } catch {
    // 무시
  }
}
