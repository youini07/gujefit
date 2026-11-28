/**
 * [src/lib/imageTools.ts]
 * 1) 스마트폰(아이폰 HEIC 포함)·PC 대용량 원본 사진을 1280px 고속 압축(~200KB)하여 업로드 속도를 극대화하는 유틸
 * 2) 드래그 앤 드롭 시 파일 및 하위 폴더까지 빠짐없이 추출하는 재귀 스캐너
 * 3) 브라우저 WebGPU/WASM 기반 서버비 $0 무과금 배경 제거(누끼) 및 960x1280(3:4) 스튜디오 배경 합성기
 * 4) 카카오(다음) 우편번호 검색 팝업 호출 유틸
 */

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
    quality: 0.88,
  });
  return Array.isArray(converted) ? converted[0] : converted;
}

export async function compressImageFileToDataUrl(
  file: File,
  maxSide = 1280,
  quality = 0.84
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
 * 왜 960x1280(3:4 세로형) 중앙 안전 배치로 합성하는가:
 * - 번개장터·스마트스토어 1:1 정사각형 썸네일 뷰어와 후르츠·구제로 3:4 세로 뷰어 양쪽 모두에서
 *   의류 상·하·좌·우 잘림이 발생하지 않는 최적 비율이기 때문입니다.
 */
export async function removeBackgroundInBrowser(
  imageSourceUrlOrDataUrl: string,
  bgColorHex: string = '#FFFFFF'
): Promise<string> {
  const { removeBackground } = await import('@imgly/background-removal');
  const transparentBlob = await removeBackground(imageSourceUrlOrDataUrl, {
    output: { format: 'image/png' },
  });

  const bmpUrl = URL.createObjectURL(transparentBlob);
  try {
    const fgImg = await new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('배경 제거 결과 로드 실패'));
      im.src = bmpUrl;
    });

    const scanCanvas = document.createElement('canvas');
    scanCanvas.width = fgImg.width;
    scanCanvas.height = fgImg.height;
    const scanCtx = scanCanvas.getContext('2d')!;
    scanCtx.drawImage(fgImg, 0, 0);
    const imgData = scanCtx.getImageData(0, 0, fgImg.width, fgImg.height).data;

    let minX = fgImg.width;
    let minY = fgImg.height;
    let maxX = 0;
    let maxY = 0;
    for (let y = 0; y < fgImg.height; y++) {
      for (let x = 0; x < fgImg.width; x++) {
        const alpha = imgData[(y * fgImg.width + x) * 4 + 3];
        if (alpha > 18) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }

    const cropW = maxX > minX ? maxX - minX + 1 : fgImg.width;
    const cropH = maxY > minY ? maxY - minY + 1 : fgImg.height;
    const sx = maxX > minX ? minX : 0;
    const sy = maxY > minY ? minY : 0;

    const canvasW = 960;
    const canvasH = 1280;
    const maxTargetW = 860;
    const maxTargetH = 1140;
    const scale = Math.min(maxTargetW / cropW, maxTargetH / cropH);
    const drawW = Math.round(cropW * scale);
    const drawH = Math.round(cropH * scale);
    const drawX = Math.round((canvasW - drawW) / 2);
    const drawY = Math.round((canvasH - drawH) / 2);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = canvasW;
    outCanvas.height = canvasH;
    const outCtx = outCanvas.getContext('2d')!;
    outCtx.fillStyle = bgColorHex;
    outCtx.fillRect(0, 0, canvasW, canvasH);
    outCtx.drawImage(fgImg, sx, sy, cropW, cropH, drawX, drawY, drawW, drawH);

    return outCanvas.toDataURL('image/jpeg', 0.94);
  } finally {
    URL.revokeObjectURL(bmpUrl);
  }
}

export function openKakaoPostcode(
  onSelect: (res: { zonecode: string; address: string }) => void
): void {
  const w = window as any;
  if (!w.daum?.Postcode) {
    alert('우편번호 검색 스크립트를 불러오는 중입니다. 잠시 후 다시 눌러주세요.');
    return;
  }
  new w.daum.Postcode({
    oncomplete(data: any) {
      const addr = data.roadAddress || data.jibunAddress || data.address || '';
      onSelect({ zonecode: String(data.zonecode || ''), address: addr });
    },
  }).open();
}
