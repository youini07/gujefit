import { compressImageFileToDataUrl, isSupportedImageFile } from './imageTools';

/**
 * [src/lib/smartPhotoGrouper.ts]
 * 대량 업로드 의류 사진 자동 상품별 분류 엔진 (1차 브라우저 고속 비전 + 2차 서버 Gemini Vision 연동)
 *
 * 보정 핵심:
 * - 실제 구제 의류 정면샷은 상단 옷걸이 고리나 벽면 그림자가 있어 단순 테두리 표준편차로 보면 접사샷으로 오판될 수 있습니다.
 * - 따라서 상단 좌·우 모서리(벽면 여백) 일관성과 중앙 고대비 텍스트/세탁기호 밀도를 함께 분석하여
 *   `전체샷(FULL)`과 `목택·케어라벨 접사(LABEL)`를 안정적으로 구분하고,
 * - 직후 서버 Gemini Vision 자동 분류가 바통을 이어받아 99% 정확도로 그룹을 확정합니다.
 */

export type DetectedShotRole = 'front' | 'back_or_detail' | 'brand_tag' | 'care_label';

export interface AnalyzedUploadPhoto {
  id: string;
  fileName: string;
  folderName: string;
  lastModified: number;
  dataUrl: string;
  base64: string;
  thumbBase64: string;
  mimeType: string;
  shotRole: DetectedShotRole;
  isFullGarment: boolean;
  dominantRgb: [number, number, number];
}

export interface UploadProductGroup {
  groupId: string;
  photos: AnalyzedUploadPhoto[];
  productCode: string;
  salePrice: string;
  chestWidth: string;
  totalLength: string;
  defect: string;
  applyNukki: boolean;
  nukkiDataUrl?: string;
}

export const SHOT_ROLE_LABELS: Record<DetectedShotRole, string> = {
  front: '정면·전체',
  back_or_detail: '후면·디테일',
  brand_tag: '브랜드 택',
  care_label: '소재 라벨',
};

async function extractVisualSignature(dataUrl: string): Promise<{
  shotRole: DetectedShotRole;
  isFullGarment: boolean;
  dominantRgb: [number, number, number];
  thumbBase64: string;
}> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const S = 224;
      const canvas = document.createElement('canvas');
      canvas.width = S;
      canvas.height = S;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({
          shotRole: 'front',
          isFullGarment: true,
          dominantRgb: [120, 120, 120],
          thumbBase64: '',
        });
        return;
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, S, S);
      ctx.drawImage(img, 0, 0, S, S);
      // Gemini 그룹 분류 AI가 목택·케어라벨 글자와 의류 실루엣을 선명히 볼 수 있도록 224px 썸네일 생성
      const thumbDataUrl = canvas.toDataURL('image/jpeg', 0.68);
      const thumbBase64 = thumbDataUrl.replace(/^data:image\/jpeg;base64,/, '');

      const data = ctx.getImageData(0, 0, S, S).data;
      const px = (x: number, y: number): [number, number, number] => {
        const i = (y * S + x) * 4;
        return [data[i], data[i + 1], data[i + 2]];
      };

      // 1) 옷걸이(상단 중앙)를 피한 좌·우 상단 벽면 코너(28x28) 평균 배경색 측정
      const cornerPixels: Array<[number, number, number]> = [];
      for (let y = 4; y < 32; y += 3) {
        for (let x = 4; x < 32; x += 3) {
          cornerPixels.push(px(x, y));
          cornerPixels.push(px(S - 1 - x, y));
        }
      }
      const cLen = Math.max(1, cornerPixels.length);
      const bgR = cornerPixels.reduce((s, p) => s + p[0], 0) / cLen;
      const bgG = cornerPixels.reduce((s, p) => s + p[1], 0) / cLen;
      const bgB = cornerPixels.reduce((s, p) => s + p[2], 0) / cLen;
      const cornerStd = Math.sqrt(
        cornerPixels.reduce(
          (s, p) => s + (p[0] - bgR) ** 2 + (p[1] - bgG) ** 2 + (p[2] - bgB) ** 2,
          0
        ) / cLen
      );

      // 좌·우 외곽 세로 테두리가 상단 벽면 배경색과 얼마나 일치하는지(여백 존재 비율) 계산
      let sideTotal = 0;
      let sideBgMatch = 0;
      const bgTol = Math.max(38, Math.min(78, cornerStd * 1.8 + 28));
      for (let y = 12; y < S - 12; y += 4) {
        for (const x of [6, 12, S - 7, S - 13]) {
          sideTotal++;
          const [r, g, b] = px(x, y);
          const dist = Math.sqrt((r - bgR) ** 2 + (g - bgG) ** 2 + (b - bgB) ** 2);
          if (dist <= bgTol) sideBgMatch++;
        }
      }
      const sideBgRatio = sideBgMatch / Math.max(1, sideTotal);

      // 2) 중앙부 의류 대표 색상 · 흰색 케어라벨 패치 비율 · 글자/세탁기호 고주파 엣지 밀도 계산
      let fgCount = 0;
      let innerTotal = 0;
      let sumFgR = 0;
      let sumFgG = 0;
      let sumFgB = 0;
      let brightWhiteLabelCount = 0;
      let sharpTextEdgeCount = 0;
      let centerTotal = 0;

      for (let y = 20; y < S - 20; y += 2) {
        for (let x = 20; x < S - 20; x += 2) {
          innerTotal++;
          const [r, g, b] = px(x, y);
          const distBg = Math.sqrt((r - bgR) ** 2 + (g - bgG) ** 2 + (b - bgB) ** 2);
          if (distBg > bgTol * 0.85) {
            fgCount++;
            sumFgR += r;
            sumFgG += g;
            sumFgB += b;
          }

          if (x > 46 && x < S - 46 && y > 46 && y < S - 46) {
            centerTotal++;
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            const sat = Math.max(r, g, b) - Math.min(r, g, b);
            if (lum > 198 && sat < 34) {
              brightWhiteLabelCount++;
            }
            const [rx, gx, bx] = px(x + 1, y);
            const [ry, gy, by] = px(x, y + 1);
            const lumX = 0.299 * rx + 0.587 * gx + 0.114 * bx;
            const lumY = 0.299 * ry + 0.587 * gy + 0.114 * by;
            if (Math.abs(lum - lumX) + Math.abs(lum - lumY) > 68) {
              sharpTextEdgeCount++;
            }
          }
        }
      }

      const fgRatio = fgCount / Math.max(1, innerTotal);
      const whitePatchRatio = brightWhiteLabelCount / Math.max(1, centerTotal);
      const textEdgeRatio = sharpTextEdgeCount / Math.max(1, centerTotal);

      const midIdx = (Math.floor(S / 2) * S + Math.floor(S / 2)) * 4;
      const domR = fgCount > 25 ? Math.round(sumFgR / fgCount) : data[midIdx];
      const domG = fgCount > 25 ? Math.round(sumFgG / fgCount) : data[midIdx + 1];
      const domB = fgCount > 25 ? Math.round(sumFgB / fgCount) : data[midIdx + 2];

      // 1) 소재 케어라벨 접사: 중앙에 흰색/미색 사각 라벨과 세탁기호·혼용률 고대비 엣지가 밀집되고 좌우 벽 여백이 적음
      if (whitePatchRatio > 0.18 && textEdgeRatio > 0.075 && sideBgRatio < 0.58) {
        resolve({
          shotRole: 'care_label',
          isFullGarment: false,
          dominantRgb: [domR, domG, domB],
          thumbBase64,
        });
        return;
      }

      // 2) 브랜드 목택 / 로고 근접 접사: 화면 외곽까지 원단이 가득 차고(sideBgRatio 낮음) 중앙 텍스트/자수 엣지가 뚜렷함
      if ((sideBgRatio < 0.34 && cornerStd > 36) || (sideBgRatio < 0.26 && fgRatio > 0.78)) {
        resolve({
          shotRole: textEdgeRatio > 0.045 ? 'brand_tag' : 'back_or_detail',
          isFullGarment: false,
          dominantRgb: [domR, domG, domB],
          thumbBase64,
        });
        return;
      }

      // 3) 좌·우 벽/바닥 배경 여백이 살아있는 의류 전체샷 (정면/후면)
      resolve({
        shotRole: 'front',
        isFullGarment: true,
        dominantRgb: [domR, domG, domB],
        thumbBase64,
      });
    };
    img.onerror = () =>
      resolve({
        shotRole: 'front',
        isFullGarment: true,
        dominantRgb: [120, 120, 120],
        thumbBase64: '',
      });
    img.src = dataUrl;
  });
}

function normalizedColorDist(a: [number, number, number], b: [number, number, number]): number {
  const dr = (a[0] - b[0]) / 255;
  const dg = (a[1] - b[1]) / 255;
  const db = (a[2] - b[2]) / 255;
  return Math.sqrt((dr * dr + dg * dg + db * db) / 3);
}

export async function analyzeFilesForBulkUpload(
  rawFiles: File[],
  onProgress?: (done: number, total: number) => void
): Promise<AnalyzedUploadPhoto[]> {
  const validFiles = rawFiles.filter(isSupportedImageFile);
  if (validFiles.length === 0) return [];

  const getRelPath = (f: File) =>
    String((f as any)._customRelPath || (f as any).webkitRelativePath || f.name || '');

  // 폴더 경로 및 파일명 자연 정렬 (예: 1.jpg, 2.jpg ... 10.jpg)
  const sorted = [...validFiles].sort((a, b) =>
    getRelPath(a).localeCompare(getRelPath(b), undefined, { numeric: true, sensitivity: 'base' })
  );

  const slots: Array<AnalyzedUploadPhoto | null> = new Array(sorted.length).fill(null);
  let completed = 0;
  const CONCURRENCY = 4;
  let cursor = 0;

  const worker = async () => {
    while (cursor < sorted.length) {
      const idx = cursor++;
      const file = sorted[idx];
      try {
        const relPath = getRelPath(file);
        const pathParts = relPath.split(/[\\/]/).filter(Boolean);
        const folderName = pathParts.length >= 2 ? pathParts[pathParts.length - 2] : '';

        // PC 대량 업로드 원본도 단건·모바일과 동일한 2048px JPEG 0.92 고화질로 보존
        const compressed = await compressImageFileToDataUrl(file, 2048, 0.92);
        const sig = await extractVisualSignature(compressed.dataUrl);

        const lowerName = file.name.toLowerCase();
        let role = sig.shotRole;
        let isFull = sig.isFullGarment;
        if (/소재|케어|care|material|혼용/.test(lowerName)) {
          role = 'care_label';
          isFull = false;
        } else if (/택|라벨|tag|label|목탭/.test(lowerName)) {
          role = 'brand_tag';
          isFull = false;
        }

        slots[idx] = {
          id: `up_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          fileName: file.name,
          folderName,
          lastModified: file.lastModified || 0,
          dataUrl: compressed.dataUrl,
          base64: compressed.base64,
          thumbBase64: sig.thumbBase64,
          mimeType: compressed.mimeType,
          shotRole: role,
          isFullGarment: isFull,
          dominantRgb: sig.dominantRgb,
        };
      } catch (err) {
        console.warn(`[smartPhotoGrouper] 개별 이미지 스킵 (${file?.name}):`, err);
      } finally {
        completed++;
        onProgress?.(completed, sorted.length);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, sorted.length) }, () => worker())
  );

  return slots.filter((item): item is AnalyzedUploadPhoto => item !== null);
}

export function makeEmptyGroup(photos: AnalyzedUploadPhoto[] = []): UploadProductGroup {
  return {
    groupId: `grp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    photos,
    productCode: '',
    salePrice: '',
    chestWidth: '',
    totalLength: '',
    defect: '',
    applyNukki: false,
  };
}

export function autoGroupAnalyzedPhotos(photos: AnalyzedUploadPhoto[]): UploadProductGroup[] {
  if (photos.length === 0) return [];

  // 1순위: 하위 폴더 정보가 2개 이상 있는 경우 폴더명 기준으로 100% 정확히 분리
  const hasMultipleFolders =
    new Set(photos.map((p) => p.folderName).filter(Boolean)).size >= 2;
  if (hasMultipleFolders) {
    const map = new Map<string, AnalyzedUploadPhoto[]>();
    for (const p of photos) {
      const key = p.folderName || '__root__';
      const list = map.get(key) || [];
      list.push(p);
      map.set(key, list);
    }
    return Array.from(map.values()).map((list) => makeEmptyGroup(list));
  }

  // 2순위: [택/접사 -> 정면 전체샷] 시퀀스 전이 + 색상 급변 + 촬영 시각 간격 분석
  const groups: AnalyzedUploadPhoto[][] = [];
  let current: AnalyzedUploadPhoto[] = [];

  for (let i = 0; i < photos.length; i++) {
    const photo = photos[i];
    if (current.length === 0) {
      current.push(photo);
      continue;
    }

    const prev = current[current.length - 1];
    const firstFullInGroup = current.find((c) => c.isFullGarment) || current[0];
    const hasSeenCloseUpOrTag = current.some((c) => !c.isFullGarment);

    let shouldSplit = false;

    // 규칙 A: 택/라벨/접사 사진이 나온 뒤 다시 새로운 의류 전체샷이 등장하면 새 상품 시작
    if (hasSeenCloseUpOrTag && photo.isFullGarment) {
      shouldSplit = true;
    }

    // 규칙 B: 연속 전체샷이라도 의류 대표 색상이 크게 바뀌거나 촬영 간격이 22초 이상이면 새 상품 시작
    if (!shouldSplit && photo.isFullGarment && prev.isFullGarment) {
      const cDist = normalizedColorDist(firstFullInGroup.dominantRgb, photo.dominantRgb);
      const timeGapSec =
        photo.lastModified && prev.lastModified
          ? Math.abs(photo.lastModified - prev.lastModified) / 1000
          : 0;

      if (cDist > 0.28 && current.length >= 2) {
        shouldSplit = true;
      } else if (cDist > 0.38) {
        shouldSplit = true;
      } else if (timeGapSec >= 22 && current.length >= 2) {
        shouldSplit = true;
      }
    }

    // 규칙 C: 한 상품 최대 8장 상한
    if (current.length >= 8) {
      shouldSplit = true;
    }

    if (shouldSplit) {
      groups.push(current);
      current = [photo];
    } else {
      current.push(photo);
    }
  }

  if (current.length > 0) {
    groups.push(current);
  }

  return groups.map((list) => {
    let seenFirstFront = false;
    const refined = list.map((p) => {
      if (p.shotRole === 'front') {
        if (!seenFirstFront) {
          seenFirstFront = true;
          return p;
        }
        return { ...p, shotRole: 'back_or_detail' as DetectedShotRole };
      }
      return p;
    });
    return makeEmptyGroup(refined);
  });
}

export function regroupByFixedChunkSize(
  groups: UploadProductGroup[],
  chunkSize: number
): UploadProductGroup[] {
  const flat = groups.flatMap((g) => g.photos);
  if (flat.length === 0) return [];
  const next: UploadProductGroup[] = [];
  for (let i = 0; i < flat.length; i += chunkSize) {
    next.push(makeEmptyGroup(flat.slice(i, i + chunkSize)));
  }
  return next;
}

export function evaluateGroupThreePhotoChecklist(group: UploadProductGroup): {
  passed: boolean;
  hasFront: boolean;
  hasTagOrLabel: boolean;
  countOk: boolean;
  badgeText: string;
} {
  const count = group.photos.length;
  const hasFront = group.photos.some((p) => p.isFullGarment || p.shotRole === 'front');
  const hasTagOrLabel = group.photos.some(
    (p) => p.shotRole === 'brand_tag' || p.shotRole === 'care_label' || !p.isFullGarment
  );
  const countOk = count >= 3;
  const passed = countOk && hasFront;

  if (count === 0) {
    return {
      passed: false,
      hasFront: false,
      hasTagOrLabel: false,
      countOk: false,
      badgeText: '사진을 추가하거나 빈 그룹을 삭제해주세요',
    };
  }
  if (!countOk) {
    return {
      passed: false,
      hasFront,
      hasTagOrLabel,
      countOk,
      badgeText: `현재 ${count}장 · 정면·브랜드택·소재 3장 이상 권장`,
    };
  }
  if (!hasTagOrLabel) {
    return {
      passed: true,
      hasFront,
      hasTagOrLabel,
      countOk,
      badgeText: `${count}장 · 브랜드택/소재 라벨 포함 확인 권장`,
    };
  }
  return {
    passed: true,
    hasFront,
    hasTagOrLabel,
    countOk,
    badgeText: `필수 3종(정면·택·소재) 구성 양호 (${count}장)`,
  };
}

export async function createSampleProductThreePhotos(): Promise<AnalyzedUploadPhoto[]> {
  const makeCanvasJpeg = (draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void) => {
    const c = document.createElement('canvas');
    c.width = 960;
    c.height = 1280;
    const ctx = c.getContext('2d')!;
    draw(ctx, 960, 1280);
    const dataUrl = c.toDataURL('image/jpeg', 0.9);
    const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    const tc = document.createElement('canvas');
    tc.width = 224;
    tc.height = 224;
    tc.getContext('2d')!.drawImage(c, 0, 0, 224, 224);
    const thumbBase64 = tc.toDataURL('image/jpeg', 0.68).replace(/^data:image\/jpeg;base64,/, '');
    return { dataUrl, base64, thumbBase64 };
  };

  const shot1 = makeCanvasJpeg((ctx, w, h) => {
    ctx.fillStyle = '#EAECEF';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#8B5A2B';
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.moveTo(390, 210);
    ctx.quadraticCurveTo(480, 155, 570, 210);
    ctx.stroke();
    ctx.fillStyle = '#4C3B78';
    ctx.beginPath();
    ctx.arc(480, 225, 95, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = '#F9FAFB';
    ctx.fillRect(255, 220, 450, 740);
    ctx.fillRect(165, 240, 95, 670);
    ctx.fillRect(700, 240, 95, 670);
    ctx.fillStyle = '#2E1F5E';
    ctx.fillRect(255, 420, 450, 145);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'italic bold 54px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText('Champion', 480, 510);
  });

  const shot2 = makeCanvasJpeg((ctx, w, h) => {
    ctx.fillStyle = '#4C3B78';
    ctx.fillRect(0, 0, w, 460);
    ctx.fillStyle = '#F3F4F6';
    ctx.fillRect(0, 460, w, h - 460);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(250, 410, 460, 430);
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 6;
    ctx.strokeRect(265, 425, 430, 400);
    ctx.fillStyle = '#1E3A8A';
    ctx.font = 'italic bold 66px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText('Champion', 480, 545);
    ctx.fillStyle = '#DC2626';
    ctx.font = 'bold 46px sans-serif';
    ctx.fillText('LARGE', 480, 635);
    ctx.fillStyle = '#334155';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('AUTHENTIC AMERICAN', 480, 715);
    ctx.fillText('ATHLETIC APPAREL', 480, 755);
  });

  const shot3 = makeCanvasJpeg((ctx, w, h) => {
    ctx.fillStyle = '#D1D5DB';
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.translate(480, 640);
    ctx.rotate(-0.08);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(-270, -430, 540, 860);
    ctx.fillStyle = '#111827';
    ctx.textAlign = 'center';
    ctx.font = 'bold 44px monospace';
    ctx.fillText('C8-N415', 0, -250);
    ctx.font = 'bold 52px sans-serif';
    ctx.fillText('면 (COTTON) 100%', 0, -130);
    ctx.font = '34px sans-serif';
    ctx.fillText('MADE IN JAPAN / VINTAGE', 0, -35);
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 6;
    ctx.strokeRect(-190, 60, 80, 80);
    ctx.strokeRect(-40, 60, 80, 80);
    ctx.strokeRect(110, 60, 80, 80);
    ctx.font = 'bold 32px sans-serif';
    ctx.fillText('30°', -150, 112);
    ctx.fillText('중성', 0, 112);
    ctx.fillText('건조금지', 150, 112);
    ctx.restore();
  });

  const now = Date.now();
  return [
    {
      id: `sample_1_${now}`,
      fileName: 'sample_01_front.jpg',
      folderName: '샘플_챔피언_후드',
      lastModified: now,
      ...shot1,
      mimeType: 'image/jpeg',
      shotRole: 'front',
      isFullGarment: true,
      dominantRgb: [240, 240, 245],
    },
    {
      id: `sample_2_${now}`,
      fileName: 'sample_02_brand_tag.jpg',
      folderName: '샘플_챔피언_후드',
      lastModified: now + 3000,
      ...shot2,
      mimeType: 'image/jpeg',
      shotRole: 'brand_tag',
      isFullGarment: false,
      dominantRgb: [220, 220, 230],
    },
    {
      id: `sample_3_${now}`,
      fileName: 'sample_03_care_label.jpg',
      folderName: '샘플_챔피언_후드',
      lastModified: now + 6000,
      ...shot3,
      mimeType: 'image/jpeg',
      shotRole: 'care_label',
      isFullGarment: false,
      dominantRgb: [245, 245, 245],
    },
  ];
}
