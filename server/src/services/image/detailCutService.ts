import { Jimp, ResizeStrategy } from 'jimp';
import { DETAIL_CUT_STAMP_BASE64, type DetailCutStampKey } from './detailCutLabelStamps.js';
import { readImageBufferFromUrl, uploadImageBuffer } from '../../storage/storageService.js';
import type { ProductImageItem, ProductItem } from '../../../../shared/types.js';

/**
 * [server/src/services/image/detailCutService.ts]
 * 룩코 AI & 밴드어드민 스타일 무과금($0) 의류 8부위 디테일컷 2분할(상·하) 합본 4장 클라우드 생성기
 *
 * 왜 2분할 합본 4장(1200x1596, 약 3:4 세로형)으로 생성하는가:
 * - 오픈마켓 플랫폼들의 사진 첨부 한도(10~12장)를 초과하지 않으면서도,
 *   단 4장의 이미지 슬롯에 앞 좌/우 상단, 앞 좌/우 하단, 메인라벨·원단 중앙, 뒷면 상/하단 총 8개 부위를
 *   선명한 언샵 마스크(USM)와 부위 스탬프로 한눈에 보여줄 수 있기 때문입니다.
 */

const SLICE_WIDTH = 1200;
const SLICE_HEIGHT = 790;
const DIVIDER_HEIGHT = 16;
const COLLAGE_WIDTH = SLICE_WIDTH;
const COLLAGE_HEIGHT = SLICE_HEIGHT * 2 + DIVIDER_HEIGHT; // 1596px

interface GarmentBox {
  bx: number;
  by: number;
  bw: number;
  bh: number;
  imgW: number;
  imgH: number;
  bgColor: { r: number; g: number; b: number; std: number };
  fgRatio: number;
}

interface SliceSpec {
  stampKey: DetailCutStampKey;
  label: string;
  source: 'front' | 'back';
  rx: number;
  ry: number;
  rw: number;
  rh: number;
  minWidthRatio?: number;
}

const decodedStampCache = new Map<DetailCutStampKey, any>();

async function getStampImage(stampKey: DetailCutStampKey): Promise<any | null> {
  if (decodedStampCache.has(stampKey)) return decodedStampCache.get(stampKey);
  const b64 = DETAIL_CUT_STAMP_BASE64[stampKey];
  if (!b64) return null;
  try {
    const img = await Jimp.read(Buffer.from(b64, 'base64'));
    decodedStampCache.set(stampKey, img);
    return img;
  } catch {
    return null;
  }
}

function detectGarmentBox(image: any): GarmentBox {
  const imgW = Number(image?.bitmap?.width) || 1000;
  const imgH = Number(image?.bitmap?.height) || 1000;
  const data: Buffer | Uint8Array = image?.bitmap?.data;

  if (!data || imgW < 64 || imgH < 64) {
    return {
      bx: Math.round(imgW * 0.08),
      by: Math.round(imgH * 0.05),
      bw: Math.round(imgW * 0.84),
      bh: Math.round(imgH * 0.9),
      imgW,
      imgH,
      bgColor: { r: 240, g: 240, b: 240, std: 12 },
      fgRatio: 0.55,
    };
  }

  const getPixel = (x: number, y: number) => {
    const cx = Math.min(imgW - 1, Math.max(0, Math.floor(x)));
    const cy = Math.min(imgH - 1, Math.max(0, Math.floor(y)));
    const idx = (cy * imgW + cx) * 4;
    return { r: data[idx], g: data[idx + 1], b: data[idx + 2] };
  };

  const borderSamples: Array<{ r: number; g: number; b: number }> = [];
  const stepB = Math.max(4, Math.floor(Math.min(imgW, imgH) / 50));
  for (let x = 0; x < imgW; x += stepB) borderSamples.push(getPixel(x, 4));
  for (let y = 0; y < imgH; y += stepB) {
    borderSamples.push(getPixel(4, y));
    borderSamples.push(getPixel(imgW - 5, y));
  }

  const cnt = Math.max(1, borderSamples.length);
  const bgR = borderSamples.reduce((s, p) => s + p.r, 0) / cnt;
  const bgG = borderSamples.reduce((s, p) => s + p.g, 0) / cnt;
  const bgB = borderSamples.reduce((s, p) => s + p.b, 0) / cnt;
  const bgStd = Math.sqrt(
    borderSamples.reduce(
      (s, p) => s + (p.r - bgR) ** 2 + (p.g - bgG) ** 2 + (p.b - bgB) ** 2,
      0
    ) / cnt
  );
  const threshold = Math.min(68, Math.max(26, bgStd * 1.65));

  const stepX = Math.max(3, Math.floor(imgW / 140));
  const stepY = Math.max(3, Math.floor(imgH / 140));
  const fgXs: number[] = [];
  const fgYs: number[] = [];
  let totalPts = 0;

  for (let y = 10; y < imgH - 10; y += stepY) {
    for (let x = 10; x < imgW - 10; x += stepX) {
      totalPts++;
      const p = getPixel(x, y);
      const dist = Math.sqrt((p.r - bgR) ** 2 + (p.g - bgG) ** 2 + (p.b - bgB) ** 2);
      if (dist > threshold) {
        fgXs.push(x);
        fgYs.push(y);
      }
    }
  }

  const fgRatio = totalPts > 0 ? fgXs.length / totalPts : 0.5;
  if (fgXs.length < 25 || fgRatio < 0.1 || fgRatio > 0.94) {
    return {
      bx: Math.round(imgW * 0.06),
      by: Math.round(imgH * 0.04),
      bw: Math.round(imgW * 0.88),
      bh: Math.round(imgH * 0.92),
      imgW,
      imgH,
      bgColor: { r: bgR, g: bgG, b: bgB, std: bgStd },
      fgRatio,
    };
  }

  fgXs.sort((a, b) => a - b);
  fgYs.sort((a, b) => a - b);
  const minX = fgXs[Math.floor(fgXs.length * 0.02)];
  const maxX = fgXs[Math.min(fgXs.length - 1, Math.floor(fgXs.length * 0.98))];
  const minY = fgYs[Math.floor(fgYs.length * 0.02)];
  const maxY = fgYs[Math.min(fgYs.length - 1, Math.floor(fgYs.length * 0.98))];

  const padX = Math.round(imgW * 0.025);
  const padY = Math.round(imgH * 0.025);
  const bx = Math.max(0, minX - padX);
  const by = Math.max(0, minY - padY);
  const bw = Math.min(imgW - bx, Math.max(Math.round(imgW * 0.45), maxX + padX - bx));
  const bh = Math.min(imgH - by, Math.max(Math.round(imgH * 0.45), maxY + padY - by));

  return { bx, by, bw, bh, imgW, imgH, bgColor: { r: bgR, g: bgG, b: bgB, std: bgStd }, fgRatio };
}

function buildCollageSpecs(hasBack: boolean): Array<{ label: string; top: SliceSpec; bottom: SliceSpec }> {
  return [
    {
      label: '디테일 합본 1 (앞면 좌·우 상단)',
      top: { stampKey: 'front_upper_left', label: '앞면 좌상단', source: 'front', rx: 0.0, ry: 0.02, rw: 0.58, rh: 0.35, minWidthRatio: 0.34 },
      bottom: { stampKey: 'front_upper_right', label: '앞면 우상단', source: 'front', rx: 0.42, ry: 0.02, rw: 0.58, rh: 0.35, minWidthRatio: 0.34 },
    },
    {
      label: '디테일 합본 2 (앞면 좌·우 하단)',
      top: { stampKey: 'front_lower_left', label: '앞면 좌하단', source: 'front', rx: -0.02, ry: 0.64, rw: 0.62, rh: 0.36, minWidthRatio: 0.36 },
      bottom: { stampKey: 'front_lower_right', label: '앞면 우하단', source: 'front', rx: 0.4, ry: 0.64, rw: 0.62, rh: 0.36, minWidthRatio: 0.36 },
    },
    {
      label: '디테일 합본 3 (메인라벨 · 원단 중앙)',
      top: { stampKey: 'neck_label', label: '메인라벨·목택', source: 'front', rx: 0.25, ry: 0.0, rw: 0.5, rh: 0.3, minWidthRatio: 0.3 },
      bottom: { stampKey: 'center_fabric', label: '원단·가슴 중앙', source: 'front', rx: 0.2, ry: 0.23, rw: 0.6, rh: 0.32, minWidthRatio: 0.34 },
    },
    hasBack
      ? {
          label: '디테일 합본 4 (뒷면 상·하단)',
          top: { stampKey: 'back_upper', label: '뒷면 상단', source: 'back', rx: 0.16, ry: 0.0, rw: 0.68, rh: 0.34, minWidthRatio: 0.36 },
          bottom: { stampKey: 'back_lower', label: '뒷면 하단', source: 'back', rx: 0.16, ry: 0.62, rw: 0.68, rh: 0.34, minWidthRatio: 0.36 },
        }
      : {
          label: '디테일 합본 4 (어깨 봉제 · 밑단 시보리)',
          top: { stampKey: 'shoulder_stitch', label: '어깨선·봉제', source: 'front', rx: 0.12, ry: 0.02, rw: 0.54, rh: 0.32, minWidthRatio: 0.32 },
          bottom: { stampKey: 'lower_fit', label: '밑단 시보리', source: 'front', rx: 0.2, ry: 0.6, rw: 0.6, rh: 0.34, minWidthRatio: 0.34 },
        },
  ];
}

async function renderSlice(sourceImg: any, box: GarmentBox, spec: SliceSpec): Promise<any> {
  const { bx, by, bw, bh, imgW, imgH } = box;
  const desiredAspect = SLICE_WIDTH / SLICE_HEIGHT;
  const centerX = Math.round(bx + bw * (spec.rx + spec.rw / 2));
  const centerY = Math.round(by + bh * (spec.ry + spec.rh / 2));

  let targetW = Math.round(bw * spec.rw);
  targetW = Math.min(imgW, Math.max(Math.round(imgW * (spec.minWidthRatio || 0.28)), targetW));
  let targetH = Math.round(targetW / desiredAspect);
  if (targetH > imgH) {
    targetH = imgH;
    targetW = Math.min(imgW, Math.round(targetH * desiredAspect));
  }

  const cropX = Math.max(0, Math.min(imgW - targetW, Math.round(centerX - targetW / 2)));
  const cropY = Math.max(0, Math.min(imgH - targetH, Math.round(centerY - targetH / 2)));
  const safeW = Math.max(32, Math.min(imgW - cropX, targetW));
  const safeH = Math.max(32, Math.min(imgH - cropY, targetH));

  const slice = sourceImg.clone();
  slice.crop({ x: cropX, y: cropY, w: safeW, h: safeH });
  slice.resize({ w: SLICE_WIDTH, h: SLICE_HEIGHT, mode: ResizeStrategy.BICUBIC });
  try {
    slice.contrast(0.04);
  } catch {}

  const stamp = await getStampImage(spec.stampKey);
  if (stamp) {
    try {
      slice.composite(stamp, 28, 22);
    } catch {}
  }
  return slice;
}

export async function generateDetailCutsForCloudProduct(params: {
  product: ProductItem;
  reqOrigin?: string;
  preloadedOriginalBuffers?: Buffer[];
}): Promise<ProductImageItem[]> {
  const hasPreloaded =
    Array.isArray(params.preloadedOriginalBuffers) && params.preloadedOriginalBuffers.length > 0;

  let frontBuf: Buffer;
  let secondBuf: Buffer | null = null;

  if (hasPreloaded) {
    // 업로드/분석 큐 메모리에 이미 적재된 원본 버퍼를 직결 사용해 R2 재다운로드를 0ms로 제거합니다.
    frontBuf = params.preloadedOriginalBuffers![0];
    secondBuf = params.preloadedOriginalBuffers![1] || null;
  } else {
    const originals = params.product.images.filter(
      (img) => img.role === 'original' || img.role === 'main_nukki'
    );
    const sourceList = originals.length > 0 ? originals : params.product.images;
    if (sourceList.length === 0) {
      throw new Error('디테일컷을 생성할 원본 이미지가 없습니다.');
    }

    // 대표 누끼 또는 1번 정면 원본 우선 사용 (미전달 폴백 시에도 앞·뒷면 후보 병렬 다운로드)
    const frontCandidate =
      params.product.images.find((i) => i.role === 'original') || sourceList[0];
    const originalOnly = params.product.images.filter((i) => i.role === 'original');

    const [frontRes, secondRes] = await Promise.all([
      readImageBufferFromUrl(frontCandidate.url),
      originalOnly.length >= 2
        ? readImageBufferFromUrl(originalOnly[1].url).catch(() => null)
        : Promise.resolve(null),
    ]);
    frontBuf = frontRes.buffer;
    secondBuf = secondRes?.buffer || null;
  }

  const frontImg = await Jimp.read(frontBuf);
  const frontBox = detectGarmentBox(frontImg);

  let backImg: any | null = null;
  let backBox: GarmentBox | null = null;
  if (secondBuf) {
    try {
      const candImg = await Jimp.read(secondBuf);
      const candBox = detectGarmentBox(candImg);
      if (candBox.fgRatio >= 0.14 && candBox.fgRatio <= 0.89 && candBox.bgColor.std <= 64) {
        backImg = candImg;
        backBox = candBox;
      }
    } catch {}
  }

  const specs = buildCollageSpecs(Boolean(backImg && backBox));
  const batchTs = Date.now();

  // 4장 디테일컷 합본 렌더링과 R2 업로드를 병렬 처리하되 specs 배열 순서를 그대로 유지합니다.
  const createdItems: ProductImageItem[] = await Promise.all(
    specs.map(async (pair, i) => {
      const topSrc = pair.top.source === 'back' && backImg ? backImg : frontImg;
      const topBox = pair.top.source === 'back' && backBox ? backBox : frontBox;
      const botSrc = pair.bottom.source === 'back' && backImg ? backImg : frontImg;
      const botBox = pair.bottom.source === 'back' && backBox ? backBox : frontBox;

      const [topSlice, botSlice] = await Promise.all([
        renderSlice(topSrc, topBox, pair.top),
        renderSlice(botSrc, botBox, pair.bottom),
      ]);

      const canvas = new Jimp({
        width: COLLAGE_WIDTH,
        height: COLLAGE_HEIGHT,
        color: 0xffffffff,
      });
      canvas.composite(topSlice, 0, 0);
      canvas.composite(botSlice, 0, SLICE_HEIGHT + DIVIDER_HEIGHT);

      const jpegBuf = await canvas.getBuffer('image/jpeg', { quality: 92 });
      const uploaded = await uploadImageBuffer({
        username: params.product.username,
        folderKey: params.product.productCode.trim() || `seq_${params.product.seqNum}`,
        buffer: jpegBuf,
        mimeType: 'image/jpeg',
        filePrefix: `detail_cut_${i + 1}`,
        reqOrigin: params.reqOrigin,
      });

      return {
        id: `detail_${batchTs}_${i + 1}`,
        url: uploaded.url,
        role: 'detail_cut' as const,
        label: pair.label,
        isMain: false,
        mimeType: 'image/jpeg',
      };
    })
  );

  return createdItems;
}
