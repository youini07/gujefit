/**
 * [src/lib/imageTools.ts]
 * 1) 스마트폰(아이폰 HEIC 포함)·PC 대용량 원본 사진을 최대 2048px 고화질 JPEG(0.92)로 압축해 선명도와 업로드 속도를 균형 있게 유지하는 유틸
 * 2) 드래그 앤 드롭 시 파일 및 하위 폴더까지 빠짐없이 추출하는 재귀 스캐너
 * 3) 2단 지능형 배경 제거(누끼) 엔진 (전처리 최대 1600px JPEG 0.92):
 *    - 1순위: Google Cloud Run L4 GPU `birefnet-general` (다림질 SMOOTH + 명암 1.15x + 꽉 찬 스튜디오 배치)
 *    - 2순위: 브라우저 무과금 `@imgly/background-removal` (`isnet` FP32 + 알파 경계 디프린지 + 명암 1.15x + 1200×1600 내 1150×1550 배치)
 * 4) 카카오(다음) 우편번호 검색 팝업 호출 유틸
 */

import { getAuthToken } from './api';

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|bmp|avif|jfif|heic|heif)$/i;
const HEIC_EXT_REGEX = /\.(heic|heif)$/i;

export function isSupportedImageFile(file: File): boolean {
  if (!file || file.size === 0) return false;
  if (file.type && file.type.startsWith('image/')) return true;
  return IMAGE_EXT_REGEX.test(file.name || '');
}

async function normalizeBlobIfHeic(file: File): Promise<Blob> {
  const isHeic =
    HEIC_EXT_REGEX.test(file.name || '') ||
    file.type === 'image/heic' ||
    file.type === 'image/heif';
  if (!isHeic) return file;

  const heic2anyMod = await import('heic2any');
  const heic2any = heic2anyMod.default || (heic2anyMod as any);
  const converted = await heic2any({
    blob: file,
    toType: 'image/jpeg',
    // HEIC → JPEG 2중 압축 손실을 최소화하기 위해 1차 변환 품질을 0.95로 유지
    quality: 0.95,
  });
  return Array.isArray(converted) ? converted[0] : converted;
}

export async function compressImageFileToDataUrl(
  file: File,
  maxSide = 2048,
  quality = 0.92
): Promise<{ dataUrl: string; base64: string; mimeType: string }> {
  const sourceBlob = await normalizeBlobIfHeic(file);

  // 1차: 최신 브라우저 고속 createImageBitmap 경로 (EXIF 회전 자동 보정 포함)
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(sourceBlob);
      try {
        let w = bitmap.width;
        let h = bitmap.height;
        if (w > maxSide || h > maxSide) {
          const ratio = Math.min(maxSide / w, maxSide / h);
          w = Math.max(1, Math.round(w * ratio));
          h = Math.max(1, Math.round(h * ratio));
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 컨텍스트 생성 실패');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        // 축소 시 계단·뭉개짐(aliasing) 현상을 억제하기 위해 고품질 보간 명시
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
        return { dataUrl, base64, mimeType: 'image/jpeg' };
      } finally {
        bitmap.close();
      }
    } catch {
      // 구형 포맷/환경에서는 아래 FileReader + Image 폴백 실행
    }
  }

  // 2차: FileReader + HTMLImageElement 폴백
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`이미지 파일을 읽지 못했습니다 (${file.name})`));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error(`이미지 디코딩에 실패했습니다 (${file.name})`));
      img.onload = () => {
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w > maxSide || h > maxSide) {
          const ratio = Math.min(maxSide / w, maxSide / h);
          w = Math.max(1, Math.round(w * ratio));
          h = Math.max(1, Math.round(h * ratio));
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas 컨텍스트 생성 실패'));
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        // 폴백 경로에서도 동일한 고품질 리사이즈 보간 적용
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
        resolve({ dataUrl, base64, mimeType: 'image/jpeg' });
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(sourceBlob);
  });
}

/**
 * 드래그 앤 드롭 시 일반 파일뿐 아니라 폴더째 드롭한 경우에도 하위 이미지 파일을 모두 추출하며,
 * 폴더명을 `_customRelPath`로 보존해 상품별 폴더 자동 분류가 작동하도록 지원합니다.
 */
export async function extractFilesFromDataTransfer(dt: DataTransfer): Promise<File[]> {
  const directFiles = Array.from(dt.files || []);
  const items = Array.from(dt.items || []);
  const hasEntries = items.some((it) => typeof (it as any).webkitGetAsEntry === 'function');
  if (!hasEntries) {
    return directFiles;
  }

  const collected: File[] = [];
  const readEntry = async (entry: any, parentPath: string): Promise<void> => {
    if (!entry) return;
    if (entry.isFile) {
      await new Promise<void>((resolve) => {
        entry.file(
          (file: File) => {
            try {
              (file as any)._customRelPath = parentPath ? `${parentPath}/${file.name}` : file.name;
            } catch {}
            collected.push(file);
            resolve();
          },
          () => resolve()
        );
      });
      return;
    }
    if (entry.isDirectory) {
      const dirReader = entry.createReader();
      const readAllBatch = async (): Promise<any[]> => {
        const all: any[] = [];
        while (true) {
          const batch: any[] = await new Promise((resolve) =>
            dirReader.readEntries(resolve, () => resolve([]))
          );
          if (!batch || batch.length === 0) break;
          all.push(...batch);
        }
        return all;
      };
      const children = await readAllBatch();
      const nextPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;
      for (const child of children) {
        await readEntry(child, nextPath);
      }
    }
  };

  const rootEntries = items.map((it) => (it as any).webkitGetAsEntry?.()).filter(Boolean);
  for (const entry of rootEntries) {
    await readEntry(entry, '');
  }

  return collected.length > 0 ? collected : directFiles;
}

/**
 * 누끼 처리 전 공통 고화질 전처리:
 * - Blob/File(HEIC 포함) 또는 URL/dataUrl을 EXIF 회전 보정 후 최대 1600px JPEG(0.92)로 변환합니다.
 * - 세밀한 외곽선(니트·지퍼·라벨) 해상도를 살리면서, GPU 워커 전송 속도 및 모바일 OOM 예방을 균형 있게 유지합니다.
 */
async function prepareImageForNukki(
  imageSource: string | Blob,
  maxSide = 1600,
  quality = 0.92
): Promise<{ base64: string; dataUrl: string; blob: Blob } | null> {
  try {
    let sourceBlob: Blob | null = null;

    if (imageSource instanceof File) {
      sourceBlob = await normalizeBlobIfHeic(imageSource);
    } else if (imageSource instanceof Blob) {
      if (imageSource.type === 'image/heic' || imageSource.type === 'image/heif') {
        const heicFile = new File([imageSource], 'photo.heic', { type: imageSource.type });
        sourceBlob = await normalizeBlobIfHeic(heicFile);
      } else {
        sourceBlob = imageSource;
      }
    } else if (typeof imageSource === 'string' && imageSource.trim()) {
      try {
        const res = await fetch(imageSource);
        if (res.ok) {
          sourceBlob = await res.blob();
        }
      } catch {
        sourceBlob = null;
      }
    }

    const drawToNormalizedJpeg = async (
      drawable: CanvasImageSource,
      origW: number,
      origH: number
    ): Promise<{ base64: string; dataUrl: string; blob: Blob }> => {
      let w = Math.max(1, origW);
      let h = Math.max(1, origH);
      if (w > maxSide || h > maxSide) {
        const ratio = Math.min(maxSide / w, maxSide / h);
        w = Math.max(1, Math.round(w * ratio));
        h = Math.max(1, Math.round(h * ratio));
      }

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 컨텍스트 생성 실패');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(drawable, 0, 0, w, h);

      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('JPEG Blob 변환 실패'))),
          'image/jpeg',
          quality
        );
      });
      return { base64, dataUrl, blob };
    };

    // 1차: createImageBitmap 경로 (EXIF 회전 자동 보정 + 고속 디코딩)
    if (sourceBlob && typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(sourceBlob);
        try {
          return await drawToNormalizedJpeg(bitmap, bitmap.width, bitmap.height);
        } finally {
          bitmap.close();
        }
      } catch {
        // 구형 환경에서는 HTMLImageElement 폴백 진행
      }
    }

    // 2차: HTMLImageElement 폴백
    const objectUrl = sourceBlob ? URL.createObjectURL(sourceBlob) : null;
    const targetSrc = objectUrl || (typeof imageSource === 'string' ? imageSource : '');
    if (!targetSrc) return null;

    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('전처리 이미지 로드 실패'));
        im.src = targetSrc;
      });
      return await drawToNormalizedJpeg(
        img,
        img.naturalWidth || img.width,
        img.naturalHeight || img.height
      );
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  } catch (err) {
    console.warn('[GujefitNukki] 전처리 실패 — 원본 소스로 브라우저 엔진에 전달합니다:', err);
    return null;
  }
}

/**
 * 1순위 — Google Cloud Run L4 GPU `birefnet-general` 서버리스 누끼 호출 (`/api/products/nukki-gpu`)
 * - 실패·미연동·오프라인·타임아웃 시 절대 예외를 던지지 않고 null을 반환해 즉시 2순위 브라우저 폴백을 실행합니다.
 */
async function tryServerGpuNukki(
  imageBase64: string,
  bgColorHex: string
): Promise<string | null> {
  const token = getAuthToken();
  if (!token) return null;

  // 서버 22초 타임아웃보다 2초 여유를 두어 서버의 JSON 응답을 먼저 수신하도록 24초로 정렬
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), 24_000);
  try {
    const res = await fetch('/api/products/nukki-gpu', {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        imageBase64,
        bgColorHex,
      }),
      signal: controller.signal,
    });

    const json = await res.json().catch(() => null);
    if (
      res.ok &&
      json?.success &&
      typeof json.dataUrl === 'string' &&
      json.dataUrl.startsWith('data:image/')
    ) {
      return json.dataUrl;
    }

    console.warn(
      '[GujefitNukki] GPU 누끼 워커 응답 불가 — 2순위 브라우저 엔진으로 자동 전환합니다:',
      json?.error || `HTTP ${res.status}`
    );
    return null;
  } catch (err: any) {
    console.warn(
      '[GujefitNukki] GPU 누끼 통신 실패 — 2순위 브라우저 엔진으로 자동 전환합니다:',
      err?.name === 'AbortError' ? '요청 시간 초과(24초)' : err?.message || err
    );
    return null;
  } finally {
    clearTimeout(timeoutHandle);
  }
}

/**
 * 2순위 — 보강된 브라우저 무과금 누끼 (`@imgly/background-removal` + `isnet` FP32)
 * - 알파 경계 정제(Alpha Edge Cleanup & Defringe)로 반투명 외곽의 어두운 배경 번짐을 억제합니다.
 * - 명암 강화(1.15x) + 1200×1600(3:4) 캔버스 내 1150×1550(약 96% 꽉 채움) 정중앙 배치 + JPEG 0.95로 출력합니다.
 */
async function removeBackgroundWithBrowserFallback(
  inputSource: string | Blob,
  bgColorHex: string
): Promise<string> {
  const { removeBackground } = await import('@imgly/background-removal');
  let transparentBlob: Blob;
  try {
    transparentBlob = await removeBackground(inputSource, {
      model: 'isnet',
      output: { format: 'image/png' },
    });
  } catch (isnetErr) {
    console.warn(
      '[GujefitNukki] isnet FP32 모델 실행 실패 — 기본 모델로 폴백합니다:',
      isnetErr
    );
    transparentBlob = await removeBackground(inputSource, {
      output: { format: 'image/png' },
    });
  }

  const bmpUrl = URL.createObjectURL(transparentBlob);
  try {
    const fgImg = await new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('배경 제거 결과 로드 실패'));
      im.src = bmpUrl;
    });

    const w = fgImg.naturalWidth || fgImg.width;
    const h = fgImg.naturalHeight || fgImg.height;
    const scanCanvas = document.createElement('canvas');
    scanCanvas.width = w;
    scanCanvas.height = h;
    const scanCtx = scanCanvas.getContext('2d');
    if (!scanCtx) throw new Error('배경 제거 스캔 캔버스 생성 실패');
    scanCtx.drawImage(fgImg, 0, 0, w, h);

    const imageData = scanCtx.getImageData(0, 0, w, h);
    const data = imageData.data;
    const origData = new Uint8ClampedArray(data);

    const outCanvas = document.createElement('canvas');
    const canvasW = 1200;
    const canvasH = 1600;
    outCanvas.width = canvasW;
    outCanvas.height = canvasH;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) throw new Error('배경 제거 출력 캔버스 생성 실패');

    // 브라우저 ctx.filter('contrast(1.15)') 지원 여부 판별 (구형 Safari 등 미지원 환경 안전 폴백)
    let supportsCanvasFilter = false;
    try {
      if ('filter' in outCtx) {
        outCtx.filter = 'contrast(1.15)';
        supportsCanvasFilter = outCtx.filter === 'contrast(1.15)';
        outCtx.filter = 'none';
      }
    } catch {
      supportsCanvasFilter = false;
    }

    // 1) 알파 경계 정제(Alpha Edge Cleanup & Defringe) + 타이트 크롭 바운딩 박스 산출
    // - 어두운 후드 목선·지퍼 틈새가 과도하게 뚫리거나 깎이지 않도록 임계값(14) 및 선형 보간으로 완화
    // - alpha < 14: 미세 배경 잔상 완전 제거
    // - alpha > 235: 의류 내부 완전 불투명 고정
    // - 14 <= alpha <= 235: 인접 불투명 전경 픽셀 색으로 디프린지해 어두운 바닥·벽면 번짐 억제
    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const a = origData[idx + 3];

        let nextA: number;
        if (a < 14) {
          nextA = 0;
        } else if (a > 235) {
          nextA = 255;
        } else {
          const normA = (a - 14) / (235 - 14);
          let cleanedA = Math.round(normA * 255);

          // 3x3 인접 불투명 전경 픽셀 평균 색으로 반투명 경계의 어두운 배경 번짐(fringe) 억제
          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          let solidCount = 0;
          const y0 = y > 0 ? y - 1 : 0;
          const y1 = y < h - 1 ? y + 1 : h - 1;
          const x0 = x > 0 ? x - 1 : 0;
          const x1 = x < w - 1 ? x + 1 : w - 1;

          for (let ny = y0; ny <= y1; ny++) {
            const rowOffset = ny * w;
            for (let nx = x0; nx <= x1; nx++) {
              const nIdx = (rowOffset + nx) * 4;
              if (origData[nIdx + 3] > 235) {
                sumR += origData[nIdx];
                sumG += origData[nIdx + 1];
                sumB += origData[nIdx + 2];
                solidCount++;
              }
            }
          }

          if (solidCount > 0) {
            const avgR = sumR / solidCount;
            const avgG = sumG / solidCount;
            const avgB = sumB / solidCount;
            const mix = (1 - normA) * 0.78;
            data[idx] = Math.round(origData[idx] * (1 - mix) + avgR * mix);
            data[idx + 1] = Math.round(origData[idx + 1] * (1 - mix) + avgG * mix);
            data[idx + 2] = Math.round(origData[idx + 2] * (1 - mix) + avgB * mix);
          } else {
            // 인접한 전경 본체가 없는 고립된 반투명 먼지·헤이즈는 알파를 추가 감쇠
            cleanedA = Math.round(cleanedA * 0.35);
          }
          nextA = cleanedA;
        }

        data[idx + 3] = nextA;

        // ctx.filter 미지원 브라우저에서는 픽셀 RGB에만 직접 명암 1.15x 보정 적용 (알파 보존)
        if (!supportsCanvasFilter && nextA > 0) {
          data[idx] = Math.min(255, Math.max(0, Math.round((data[idx] - 128) * 1.15 + 128)));
          data[idx + 1] = Math.min(
            255,
            Math.max(0, Math.round((data[idx + 1] - 128) * 1.15 + 128))
          );
          data[idx + 2] = Math.min(
            255,
            Math.max(0, Math.round((data[idx + 2] - 128) * 1.15 + 128))
          );
        }

        if (nextA > 18) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }

    scanCtx.putImageData(imageData, 0, 0);

    const cropW = maxX > minX ? maxX - minX + 1 : w;
    const cropH = maxY > minY ? maxY - minY + 1 : h;
    const sx = maxX > minX ? minX : 0;
    const sy = maxY > minY ? minY : 0;

    // 2) 1200×1600(3:4) 캔버스 내 1150×1550 (기존 920/960·1240/1280 ≈ 96% 꽉 채움 비율 유지) 정중앙 배치
    const maxTargetW = 1150;
    const maxTargetH = 1550;
    const scale = Math.min(maxTargetW / cropW, maxTargetH / cropH);
    const drawW = Math.max(1, Math.round(cropW * scale));
    const drawH = Math.max(1, Math.round(cropH * scale));
    const drawX = Math.round((canvasW - drawW) / 2);
    const drawY = Math.round((canvasH - drawH) / 2);

    outCtx.filter = 'none';
    outCtx.fillStyle = bgColorHex;
    outCtx.fillRect(0, 0, canvasW, canvasH);
    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = 'high';
    if (supportsCanvasFilter) {
      outCtx.filter = 'contrast(1.15)';
    }
    outCtx.drawImage(scanCanvas, sx, sy, cropW, cropH, drawX, drawY, drawW, drawH);
    outCtx.filter = 'none';

    return outCanvas.toDataURL('image/jpeg', 0.95);
  } finally {
    URL.revokeObjectURL(bmpUrl);
  }
}

/**
 * 왜 2단 지능형 누끼 파이프라인(L4 GPU birefnet-general → 브라우저 isnet 폴백)과 1200×1600(1150×1550 꽉 채움) 배치를 쓰는가:
 * - 1순위 Cloud Run L4 GPU `birefnet-general`에 최대 1600px JPEG(0.92) 입력을 전달해 최상급 다림질·명암·선명도 누끼를 1~2초 만에 생성합니다.
 * - GPU 워커 미연동·장애·오프라인 환경에서도 절대 실패하지 않고 2순위 보강된 브라우저 엔진으로 매끄럽게 폴백합니다.
 * - 브라우저 폴백은 1200×1600(3:4) 캔버스 안에 1150×1550(약 96% 채움) 정중앙 배치해 번개장터·스마트스토어·후르츠·구제로 어디서나 의류가 크고 선명하게 보입니다.
 */
export async function removeBackgroundInBrowser(
  imageSource: string | Blob,
  bgColorHex: string = '#FFFFFF'
): Promise<string> {
  const prepared = await prepareImageForNukki(imageSource);

  // 1순위: Cloud Run L4 GPU `birefnet-general` (크레딧 0원 무료)
  if (prepared?.base64) {
    const gpuResult = await tryServerGpuNukki(prepared.base64, bgColorHex);
    if (gpuResult) {
      return gpuResult;
    }
  }

  // 2순위: 보강된 브라우저 무과금 엔진 (`isnet` FP32 + 알파 경계 디프린지 + 명암 1.15x + 1200×1600 내 1150×1550)
  return removeBackgroundWithBrowserFallback(prepared?.blob ?? imageSource, bgColorHex);
}

const KAKAO_POSTCODE_SCRIPT_URL =
  'https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
let kakaoPostcodeLoadPromise: Promise<any> | null = null;

function getKakaoPostcodeConstructor(): any {
  const w = window as any;
  return w.kakao?.Postcode || w.daum?.Postcode || null;
}

/**
 * 왜 자가복구(Self-healing) 동적 로더를 사용하는가:
 * - 구 다음 CDN(t1.daumcdn.net) 종료 대응 및 초기 defer 스크립트 로드 지연·일시 네트워크 실패 시
 *   공식 카카오 CDN(t1.kakaocdn.net)으로 자동 재로드해 우편번호 검색 팝업이 멈추지 않도록 보장합니다.
 * - 중복 클릭 시 동일 Promise를 공유하고 8초 타임아웃 후 실패 상태를 초기화해 재시도를 허용합니다.
 */
function ensureKakaoPostcodeLoaded(): Promise<any> {
  const readyCtor = getKakaoPostcodeConstructor();
  if (readyCtor) return Promise.resolve(readyCtor);
  if (kakaoPostcodeLoadPromise) return kakaoPostcodeLoadPromise;

  kakaoPostcodeLoadPromise = new Promise((resolve, reject) => {
    let settled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
    };

    const finishSuccess = (ctor: any) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(ctor);
    };

    const finishError = (message: string, failedScript?: HTMLScriptElement) => {
      if (settled) return;
      settled = true;
      cleanup();
      kakaoPostcodeLoadPromise = null;
      if (failedScript && failedScript.parentNode) {
        failedScript.parentNode.removeChild(failedScript);
      }
      reject(new Error(message));
    };

    // 구 도메인 또는 직전 동적 로드 실패 스크립트 정리
    document
      .querySelectorAll(
        'script[src*="daumcdn.net"][src*="postcode"], script[data-gujefit-postcode="dynamic"]'
      )
      .forEach((el) => el.parentNode?.removeChild(el));

    const script = document.createElement('script');
    script.src = KAKAO_POSTCODE_SCRIPT_URL;
    script.async = true;
    script.dataset.gujefitPostcode = 'dynamic';

    timeoutTimer = setTimeout(() => {
      const ctor = getKakaoPostcodeConstructor();
      if (ctor) {
        finishSuccess(ctor);
      } else {
        finishError(
          '우편번호 검색 서비스 응답이 지연되고 있습니다. 네트워크 상태를 확인한 뒤 다시 눌러주세요.',
          script
        );
      }
    }, 8000);

    script.onload = () => {
      const ctor = getKakaoPostcodeConstructor();
      if (ctor) {
        finishSuccess(ctor);
        return;
      }
      pollTimer = setInterval(() => {
        const delayedCtor = getKakaoPostcodeConstructor();
        if (delayedCtor) {
          finishSuccess(delayedCtor);
        }
      }, 100);
    };

    script.onerror = () => {
      finishError(
        '카카오 우편번호 검색 스크립트를 불러오지 못했습니다. 네트워크 또는 광고 차단 설정을 확인해주세요.',
        script
      );
    };

    document.head.appendChild(script);
  });

  return kakaoPostcodeLoadPromise;
}

export function openKakaoPostcode(
  onSelect: (res: { zonecode: string; address: string }) => void
): void {
  const openPopup = (PostcodeCtor: any) => {
    new PostcodeCtor({
      oncomplete(data: any) {
        const addr = data.roadAddress || data.jibunAddress || data.address || '';
        onSelect({ zonecode: String(data.zonecode || ''), address: addr });
      },
    }).open();
  };

  // 이미 로드된 경우 클릭 이벤트 컨텍스트 안에서 동기 실행해 브라우저 팝업 차단을 방지합니다.
  const immediateCtor = getKakaoPostcodeConstructor();
  if (immediateCtor) {
    openPopup(immediateCtor);
    return;
  }

  void ensureKakaoPostcodeLoaded()
    .then((PostcodeCtor) => {
      openPopup(PostcodeCtor);
    })
    .catch((err: any) => {
      alert(
        err?.message ||
          '우편번호 검색 스크립트를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.'
      );
    });
}
