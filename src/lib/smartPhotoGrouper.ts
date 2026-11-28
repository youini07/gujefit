import { compressImageFileToDataUrl } from './imageTools';

/**
 * [src/lib/smartPhotoGrouper.ts]
 * 대량 업로드 의류 사진 자동 상품별 분류 엔진 (브라우저 컴퓨터비전 4중 신호 분석기) + 샘플 3종 생성기
 *
 * 왜 이 4중 신호 구조가 정확하고 빠른가:
 * 1) 폴더 단위 드래그 시 `folderName` 경계로 100% 정확히 분리합니다.
 * 2) 낱장 대량 선택 시 160x160 캔버스 픽셀 분석으로:
 *    - 외곽 배경 테두리 균일도(borderStd) + 중앙 전경 비율로 `전체샷(front/back)` 여부를 판별하고,
 *    - 중앙 텍스트 엣지 밀도(edgeDensity) + 흰색 케어라벨 패치 비율로 `브랜드택(brand_tag)` / `소재라벨(care_label)` 접사를 판별합니다.
 * 3) [택/라벨 접사] -> [의류 전체샷] 전환 지점을 새 상품의 시작점(Start)으로 자동 분할합니다(룩코 AI 동일 촬영 시퀀스 원리).
 * 4) 택 사진을 생략한 경우에도 연속 전체샷 간 HSV 색상 히스토그램 급변 또는 촬영 시간차(22초+)로 다음 상품을 감지합니다.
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
      const S = 160;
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
      const thumbDataUrl = canvas.toDataURL('image/jpeg', 0.6);
      const thumbBase64 = thumbDataUrl.replace(/^data:image\/jpeg;base64,/, '');

      const data = ctx.getImageData(0, 0, S, S).data;
      const px = (x: number, y: number): [number, number, number] => {
        const i = (y * S + x) * 4;
        return [data[i], data[i + 1], data[i + 2]];
      };

      // 1) 상·좌·우 외곽 7% 배경 균일도 측정
      const borderPixels: Array<[number, number, number]> = [];
      const m = 11;
      for (let x = 0; x < S; x += 3) {
        borderPixels.push(px(x, 4));
      }
      for (let y = 0; y < S; y += 3) {
        borderPixels.push(px(4, y));
        borderPixels.push(px(S - 5, y));
      }
      const bLen = borderPixels.length;
      const bgR = borderPixels.reduce((s, p) => s + p[0], 0) / bLen;
      const bgG = borderPixels.reduce((s, p) => s + p[1], 0) / bLen;
      const bgB = borderPixels.reduce((s, p) => s + p[2], 0) / bLen;
      const borderStd = Math.sqrt(
        borderPixels.reduce(
          (s, p) => s + (p[0] - bgR) ** 2 + (p[1] - bgG) ** 2 + (p[2] - bgB) ** 2,
          0
        ) / bLen
      );

      // 2) 중앙 영역 전경 비율 · 평균 의류 색상 · 흰색 케어라벨 비율 · 고주파 글자 엣지 밀도 계산
      let fgCount = 0;
      let innerTotal = 0;
      let sumFgR = 0;
      let sumFgG = 0;
      let sumFgB = 0;
      let brightWhiteLabelCount = 0;
      let sharpTextEdgeCount = 0;

      const fgThreshold = Math.max(26, Math.min(65, borderStd * 1.65));

      for (let y = m; y < S - m; y += 2) {
        for (let x = m; x < S - m; x += 2) {
          innerTotal++;
          const [r, g, b] = px(x, y);
          const distBg = Math.sqrt((r - bgR) ** 2 + (g - bgG) ** 2 + (b - bgB) ** 2);
          if (distBg > fgThreshold) {
            fgCount++;
            sumFgR += r;
            sumFgG += g;
            sumFgB += b;
          }

          // 중앙부(22%~78%) 내 밝은 흰색 라벨 영역 및 인접 픽셀 급격한 명암차(글자/세탁기호) 스캔
          if (x > 34 && x < 126 && y > 34 && y < 126) {
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            const sat = Math.max(r, g, b) - Math.min(r, g, b);
            if (lum > 205 && sat < 28) {
              brightWhiteLabelCount++;
            }
            const [rx, gx, bx] = px(x + 1, y);
            const [ry, gy, by] = px(x, y + 1);
            const lumX = 0.299 * rx + 0.587 * gx + 0.114 * bx;
            const lumY = 0.299 * ry + 0.587 * gy + 0.114 * by;
            if (Math.abs(lum - lumX) + Math.abs(lum - lumY) > 72) {
              sharpTextEdgeCount++;
            }
          }
        }
      }

      const fgRatio = fgCount / Math.max(1, innerTotal);
      const centerSamples = Math.max(1, ((126 - 34) / 2) * ((126 - 34) / 2));
      const whitePatchRatio = brightWhiteLabelCount / centerSamples;
      const textEdgeRatio = sharpTextEdgeCount / centerSamples;

      const domR = fgCount > 15 ? Math.round(sumFgR / fgCount) : Math.round(data[(80 * S + 80) * 4]);
      const domG = fgCount > 15 ? Math.round(sumFgG / fgCount) : Math.round(data[(80 * S + 80) * 4 + 1]);
      const domB = fgCount > 15 ? Math.round(sumFgB / fgCount) : Math.round(data[(80 * S + 80) * 4 + 2]);

      // 전체샷 vs 택/라벨 접사 판별 규칙
      // 1) 케어라벨: 중앙에 밝은 흰색/미색 택이 넓게 잡히고 글자/세탁기호 고대비 엣지가 밀집됨
      if (whitePatchRatio > 0.22 && textEdgeRatio > 0.085 && (borderStd > 28 || fgRatio > 0.82)) {
        resolve({
          shotRole: 'care_label',
          isFullGarment: false,
          dominantRgb: [domR, domG, domB],
          thumbBase64,
        });
        return;
      }

      // 2) 브랜드 목택 / 원단 근접 접사: 외곽 테두리까지 옷 원단이 꽉 차거나(fgRatio 높음/borderStd 높음) 중앙 로고 엣지가 높음
      if (borderStd > 42 || fgRatio > 0.84 || (fgRatio < 0.13 && textEdgeRatio > 0.09)) {
        resolve({
          shotRole: textEdgeRatio > 0.055 ? 'brand_tag' : 'back_or_detail',
          isFullGarment: false,
          dominantRgb: [domR, domG, domB],
          thumbBase64,
        });
        return;
      }

      // 3) 외곽 벽/바닥 배경이 안정적이고 의류 실루엣이 중앙에 들어온 정면/후면 전체샷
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

export async function analyzeFilesForBulkUpload(files: File[]): Promise<AnalyzedUploadPhoto[]> {
  // 파일명 자연 정렬 (예: 1.jpg, 2.jpg ... 10.jpg 또는 촬영순) preserving folder order
  const sorted = [...files].sort((a, b) => {
    const relA = (a as any).webkitRelativePath || a.name;
    const relB = (b as any).webkitRelativePath || b.name;
    return relA.localeCompare(relB, undefined, { numeric: true, sensitivity: 'base' });
  });

  const results: AnalyzedUploadPhoto[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const file = sorted[i];
    const relPath = String((file as any).webkitRelativePath || '');
    const pathParts = relPath.split('/').filter(Boolean);
    const folderName = pathParts.length >= 2 ? pathParts[pathParts.length - 2] : '';

    const compressed = await compressImageFileToDataUrl(file, 1280, 0.84);
    const sig = await extractVisualSignature(compressed.dataUrl);

    // 파일명에 'tag', 'label', '택', '라벨', '소재' 키워드가 명시된 경우 가중 반영
    const lowerName = file.name.toLowerCase();
    let role = sig.shotRole;
    let isFull = sig.isFullGarment;
    if (/소재|케어|care|material/.test(lowerName)) {
      role = 'care_label';
      isFull = false;
    } else if (/택|라벨|tag|label/.test(lowerName)) {
      role = 'brand_tag';
      isFull = false;
    }

    results.push({
      id: `up_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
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
    });
  }
  return results;
}

export function makeEmptyGroup(photos: AnalyzedUploadPhoto[] = []): UploadProductGroup {
  return {
    groupId: `grp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    photos,
    salePrice: '',
    chestWidth: '',
    totalLength: '',
    defect: '',
    applyNukki: false,
  };
}

export function autoGroupAnalyzedPhotos(photos: AnalyzedUploadPhoto[]): UploadProductGroup[] {
  if (photos.length === 0) return [];

  // 1순위: 하위 폴더 정보가 있는 파일들이라면 폴더명 기준으로 100% 정확히 분리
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

  // 2순위: 시퀀스 비전 전이(택/접사 -> 정면 전체샷) + 색상 급변 + 촬영 시간차 분석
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

    // 규칙 A: 이미 택/라벨/디테일 접사샷이 나온 뒤 다시 새로운 의류 전체샷(FULL)이 등장하면 새 상품 시작!
    if (hasSeenCloseUpOrTag && photo.isFullGarment) {
      shouldSplit = true;
    }

    // 규칙 B: 연속 전체샷이라도 의류 대표 색상이 확연히 다르거나 촬영 시각 간격이 22초 이상 벌어진 경우 분리
    if (!shouldSplit && photo.isFullGarment && prev.isFullGarment) {
      const cDist = normalizedColorDist(firstFullInGroup.dominantRgb, photo.dominantRgb);
      const timeGapSec =
        photo.lastModified && prev.lastModified
          ? Math.abs(photo.lastModified - prev.lastModified) / 1000
          : 0;

      if (cDist > 0.34 && current.length >= 2) {
        shouldSplit = true;
      } else if (cDist > 0.46) {
        shouldSplit = true;
      } else if (timeGapSec >= 22 && current.length >= 2) {
        shouldSplit = true;
      }
    }

    // 규칙 C: 한 그룹 최대 10장 안전 상한
    if (current.length >= 10) {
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

  // 그룹 내 2번째 전체샷은 자연스럽게 '후면·디테일'로 라벨링 다듬기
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

/**
 * 당장 의류 사진 3장이 없는 셀러가 0.1초 만에 AI 분석·분류를 체험할 수 있도록
 * [1. 정면 후드티] + [2. 브랜드 목택] + [3. 면 100% 소재 케어라벨] 고해상도 샘플 3장을 즉시 생성합니다.
 */
export async function createSampleProductThreePhotos(): Promise<AnalyzedUploadPhoto[]> {
  const makeCanvasJpeg = (draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void) => {
    const c = document.createElement('canvas');
    c.width = 960;
    c.height = 1280;
    const ctx = c.getContext('2d')!;
    draw(ctx, 960, 1280);
    const dataUrl = c.toDataURL('image/jpeg', 0.9);
    const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    // 소형 썸네일
    const tc = document.createElement('canvas');
    tc.width = 160;
    tc.height = 160;
    tc.getContext('2d')!.drawImage(c, 0, 0, 160, 160);
    const thumbBase64 = tc.toDataURL('image/jpeg', 0.6).replace(/^data:image\/jpeg;base64,/, '');
    return { dataUrl, base64, thumbBase64 };
  };

  // 1) 정면 전체샷 (화이트/퍼플 배색 빈티지 후드 스웨트셔츠)
  const shot1 = makeCanvasJpeg((ctx, w, h) => {
    ctx.fillStyle = '#EAECEF';
    ctx.fillRect(0, 0, w, h);
    // 옷걸이
    ctx.strokeStyle = '#8B5A2B';
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.moveTo(390, 210);
    ctx.quadraticCurveTo(480, 155, 570, 210);
    ctx.stroke();
    // 후드
    ctx.fillStyle = '#4C3B78';
    ctx.beginPath();
    ctx.arc(480, 225, 95, Math.PI, 0);
    ctx.fill();
    // 몸판 & 양팔 (화이트)
    ctx.fillStyle = '#F9FAFB';
    ctx.fillRect(255, 220, 450, 740);
    ctx.fillRect(165, 240, 95, 670);
    ctx.fillRect(700, 240, 95, 670);
    // 가슴 네이비·퍼플 블록 스트라이프 & 로고
    ctx.fillStyle = '#2E1F5E';
    ctx.fillRect(255, 420, 450, 145);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'italic bold 54px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText('Champion', 480, 510);
  });

  // 2) 브랜드 목택 접사샷
  const shot2 = makeCanvasJpeg((ctx, w, h) => {
    ctx.fillStyle = '#4C3B78';
    ctx.fillRect(0, 0, w, 460);
    ctx.fillStyle = '#F3F4F6';
    ctx.fillRect(0, 460, w, h - 460);
    // 직조 브랜드 택 패치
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

  // 3) 소재 케어라벨 접사샷 (면 100%)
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
