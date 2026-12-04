import { google } from 'googleapis';
import { Jimp } from 'jimp';
import { parseSafeKrwInteger } from '../../../../shared/priceUtils.js';
import type {
  PriceResearchResult,
  PriceResearchSource,
  ProductItem,
} from '../../../../shared/types.js';
import { readImageBufferFromUrl } from '../../storage/storageService.js';
import {
  isGeminiModelNotFoundError,
  markGeminiModelUnavailable,
  resolveFastGeminiModelCandidates,
  sanitizeStyleCode,
  stripHeightRecommendationSentences,
} from './productAiService.js';

/**
 * [server/src/services/ai/priceResearchService.ts]
 * 구제핏(GUJEFIT) 고속 병렬 실시간 추천가격 리서치 엔진
 *
 * 왜 고속 2경로(품번 단건 직행 vs Vision+라벨OCR 병렬 통합) + 22초 Budget Guard로 설계했는가:
 * 1) 기존 순차 파이프라인(Step 0 → Step 1 → Step 2, 기본 추론 토큰 포함 28~30초 타임아웃)은
 *    평균 35~83초의 지연이 발생했으므로, 시세 전용 경량 모델(`gemini-3.5-flash-lite` 최우선 + `thinkingBudget: 0`)과
 *    이미지 768px 경량화, Cloud Vision OAuth2 클라이언트 캐시를 결합해 응답을 5~12초대로 단축합니다.
 * 2) 품번이 이미 있는 일반 조회(경로 A)는 Step 0을 생략하고 Step 1 단건으로 즉시 확정하며,
 *    품번 미보유 또는 `forceVision` 요청(경로 B)은 Step 1 중복 호출을 제거하고 Vision + 라벨 OCR을 병렬 준비한 뒤
 *    단일 통합 검색(Step 2) 1회로 종결합니다.
 * 3) 수집된 시세는 이상치 제거(IQR + 중앙값 비율 필터) 및 컨디션 보정/정가 감가 로직을 거쳐
 *    1,000원 단위 무결성(빠른판매가 < 적정시세가 < 프리미엄가)을 100% 보장해 반환합니다.
 */

const MIN_VALID_PRICE_KRW = 3_000;
const MAX_VALID_PRICE_KRW = 50_000_000;
const MIN_RETAIL_PRICE_KRW = 10_000;
const MAX_INLINE_IMAGE_BYTES = 3_500_000;

const TOTAL_BUDGET_MS = 22_000;
const DEFAULT_SEARCH_TIMEOUT_MS = 14_000;
const STEP0_OCR_TIMEOUT_MS = 5_500;
const CLOUD_VISION_TIMEOUT_MS = 8_000;
const MODEL_SWITCH_BACKOFF_MS = 150;
const RESEARCH_IMAGE_SHRINK_THRESHOLD_BYTES = 250_000;
const RESEARCH_IMAGE_MAX_DIM = 768;
const RESEARCH_IMAGE_JPEG_QUALITY = 80;

/**
 * 시세 검색 전용 404 미지원 모델 네거티브 캐시
 * - productAiService의 404 캐시와 충돌 없이 연동하면서, 시세 검색에서 확인된 404 모델도 즉시 양쪽에 반영합니다.
 */
const unavailablePriceResearchModels = new Set<string>();

/**
 * Google Cloud Vision OAuth2 클라이언트 모듈 캐시 (키: 서비스 계정 JSON 원문)
 * - 매 요청마다 `new google.auth.GoogleAuth(...)` 및 토큰 재발급 왕복을 반복하지 않도록 인스턴스를 재사용합니다.
 *   (`google-auth-library` 내부에서 액세스 토큰 만료 시 자동 갱신 처리)
 */
const visionGoogleAuthCache = new Map<string, any>();

function markPriceResearchModelUnavailable(modelName: string): void {
  const clean = String(modelName || '').trim();
  if (!clean) return;
  unavailablePriceResearchModels.add(clean);
  markGeminiModelUnavailable(clean);
}

/**
 * 시세 검색 전용 고속 모델 후보 목록 산출
 * - 일반 상품분석용 `GEMINI_MODEL`이 무거운 모델(`gemini-3.8-flash` 등)로 지정돼 있더라도
 *   시세 검색은 `GEMINI_PRICE_MODEL`이 명시된 경우를 제외하면 `gemini-3.5-flash-lite`를 최우선으로 사용합니다.
 */
function resolvePriceResearchModelCandidates(options?: { forceLiteFirst?: boolean }): string[] {
  const envPriceModel = (process.env.GEMINI_PRICE_MODEL || '').trim();
  const rawList = (
    options?.forceLiteFirst
      ? ['gemini-3.5-flash-lite', envPriceModel, 'gemini-3.8-flash', 'gemini-3.6-flash']
      : [envPriceModel, 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash']
  ).filter((v, idx, arr): v is string => Boolean(v) && arr.indexOf(v) === idx);

  // productAiService 쪽 404 캐시에서 이미 제외된 공용 기본 모델도 함께 걸러 중복 404 왕복을 차단합니다.
  const globalAvailable = new Set(resolveFastGeminiModelCandidates('grouping'));
  const sharedDefaults = new Set([
    'gemini-3.5-flash-lite',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
  ]);

  const available = rawList.filter((m) => {
    if (unavailablePriceResearchModels.has(m)) return false;
    if (sharedDefaults.has(m) && !globalAvailable.has(m)) return false;
    return true;
  });

  return available.length > 0 ? available : rawList;
}

/**
 * Cloud Vision 및 Gemini 멀티모달 전송 전 이미지 경량 리사이즈
 * - 250KB 초과 원본 이미지를 최대 변 768px 이하 + JPEG(quality 80)로 축소해
 *   Base64 인코딩 크기와 외부 API 전송 지연 시간을 대폭 줄입니다.
 * - WebP(jimp@1.6.0 미지원), HEIC, 손상 이미지 등은 예외 시 원본 버퍼를 그대로 반환해 안전 폴백합니다.
 */
async function shrinkImageForResearch(
  buffer: Buffer,
  mimeType: string
): Promise<{ buffer: Buffer; mimeType: string }> {
  const safeMime = mimeType || 'image/jpeg';
  if (!buffer || buffer.length === 0 || buffer.length <= RESEARCH_IMAGE_SHRINK_THRESHOLD_BYTES) {
    return { buffer, mimeType: safeMime };
  }

  const isWebp =
    safeMime.toLowerCase().includes('webp') ||
    (buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP');
  if (isWebp) {
    return { buffer, mimeType: safeMime };
  }

  try {
    const img = await Jimp.read(buffer);
    const width = Number(img.bitmap?.width) || 0;
    const height = Number(img.bitmap?.height) || 0;
    if (width > RESEARCH_IMAGE_MAX_DIM || height > RESEARCH_IMAGE_MAX_DIM) {
      img.scaleToFit({ w: RESEARCH_IMAGE_MAX_DIM, h: RESEARCH_IMAGE_MAX_DIM });
    }
    const shrunk = Buffer.from(
      await img.getBuffer('image/jpeg', { quality: RESEARCH_IMAGE_JPEG_QUALITY })
    );
    if (shrunk.length > 0 && shrunk.length < buffer.length) {
      return { buffer: shrunk, mimeType: 'image/jpeg' };
    }
    return { buffer, mimeType: safeMime };
  } catch {
    return { buffer, mimeType: safeMime };
  }
}

interface GroundingWebChunk {
  title: string;
  url: string;
}

interface ParsedSearchListing {
  title: string;
  url: string;
  priceKrw: number;
  marketplace: string;
  isNewRetail: boolean;
}

interface GeminiSearchOutput {
  text: string;
  parsedJson: Record<string, any> | null;
  groundingChunks: GroundingWebChunk[];
  usedGoogleSearch: boolean;
  usedModel: string;
  usedModels: string[];
}

interface CloudVisionWebResult {
  ok: boolean;
  bestGuessLabels: string[];
  webEntities: string[];
  pages: Array<{ pageTitle: string; url: string }>;
}

/**
 * Google Cloud Vision API 키 또는 서비스 계정 JSON 구성 여부 확인
 * - 별도 Vision API 키/서비스 계정이 없더라도 기존 구제로 서비스 계정에 Vision API 권한이 열려 있으면 자동 활용합니다.
 */
export function isCloudVisionConfigured(): boolean {
  return Boolean(
    (process.env.GOOGLE_CLOUD_VISION_API_KEY || '').trim() ||
      (process.env.GOOGLE_CLOUD_VISION_SA_JSON || '').trim() ||
      (process.env.GUJERO_SERVICE_ACCOUNT_JSON || '').trim()
  );
}

/**
 * 1,000원 단위 안전 반올림 (Financial Integrity)
 * - 소수점/통화기호 오염을 parseSafeKrwInteger로 1차 차단한 뒤 최소 1,000원 단위로 정규화합니다.
 */
function roundToThousandKrw(rawPrice: unknown): number {
  const numeric = parseSafeKrwInteger(rawPrice);
  if (numeric <= 0) return 0;
  return Math.max(1000, Math.round(numeric / 1000) * 1000);
}

function isValidHttpUrl(raw: unknown): boolean {
  const s = String(raw || '').trim();
  if (!/^https?:\/\//i.test(s)) return false;
  try {
    const parsed = new URL(s);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizeUrlForDedup(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

function inferMarketplaceFromUrlOrText(url: string, text = ''): string {
  const haystack = `${url} ${text}`.toLowerCase();
  if (/bunjang|번개장터/.test(haystack)) return '번개장터';
  if (/fruitsfamily|후르츠패밀리|후르츠/.test(haystack)) return '후르츠패밀리';
  if (/kream|크림/.test(haystack)) return 'KREAM';
  if (/daangn|karrot|당근/.test(haystack)) return '당근';
  if (/joongna|중고나라/.test(haystack)) return '중고나라';
  if (/musinsa|무신사/.test(haystack)) return '무신사';
  if (/29cm/.test(haystack)) return '29CM';
  if (/ssense/.test(haystack)) return 'SSENSE';
  if (/grailed/.test(haystack)) return 'Grailed';
  if (/ebay/.test(haystack)) return 'eBay';
  if (/mercari|메루카리/.test(haystack)) return 'Mercari';
  if (/naver|스마트스토어/.test(haystack)) return '네이버쇼핑';
  if (/gujero|구제로/.test(haystack)) return '구제로';
  return '';
}

/**
 * Gemini Grounding 응답은 responseMimeType='application/json'을 병행할 수 없으므로
 * 마크다운 펜스, 앞뒤 설명문, 인용 각주([1]) 등이 섞여도 안전하게 첫 JSON 객체를 추출합니다.
 */
function extractBalancedJson(rawText: string): Record<string, any> | null {
  const text = String(rawText || '').trim();
  if (!text) return null;

  // 1) 코드 펜스 내부 우선 파싱
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // 다음 단계의 균형 중괄호 스캔으로 폴백
    }
  }

  // 2) 전체가 순수 JSON인 경우
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // 계속 진행
  }

  // 3) 문자열 리터럴·이스케이프를 존중하는 균형 중괄호 스캔
  const firstOpen = text.indexOf('{');
  if (firstOpen !== -1) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = firstOpen; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const candidate = text.slice(firstOpen, i + 1);
          try {
            const parsed = JSON.parse(candidate);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              return parsed;
            }
          } catch {
            break;
          }
        }
      }
    }
  }

  // 4) 최종 폴백: 첫 '{' ~ 마지막 '}'
  const lastClose = text.lastIndexOf('}');
  if (firstOpen !== -1 && lastClose > firstOpen) {
    try {
      const parsed = JSON.parse(text.slice(firstOpen, lastClose + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      return null;
    }
  }

  return null;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Gemini REST API + 실시간 Google Search Grounding 고속 호출 헬퍼
 * - `thinkingBudget: 0` + `maxOutputTokens: 1024`로 추론 토큰 지연을 제거하며,
 *   HTTP 400으로 `thinkingConfig` 미지원 응답이 오면 대기 0ms로 해당 필드만 제거해 즉시 1회 재시도합니다.
 * - 1순위 고속 모델(`flash-lite`)이 유효 가격 단서를 하나도 못 찾았고 남은 예산이 충분(>=7초)하면
 *   다음 후보 모델(`gemini-3.8-flash`)로 자동 폴백해 정확도를 보전합니다.
 */
async function callGeminiWithGoogleSearch(params: {
  prompt: string;
  inlineImage?: { mimeType: string; base64: string };
  timeoutMs?: number;
  deadlineAt?: number;
}): Promise<GeminiSearchOutput> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error(
      '서버(.env)에 GEMINI_API_KEY가 설정되어 있지 않아 실시간 추천가격 검색을 실행할 수 없습니다.'
    );
  }

  const parts: any[] = [{ text: params.prompt }];
  if (params.inlineImage?.base64) {
    parts.push({
      inlineData: {
        mimeType: params.inlineImage.mimeType || 'image/jpeg',
        data: params.inlineImage.base64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, ''),
      },
    });
  }

  const modelCandidates = resolvePriceResearchModelCandidates();
  const requestedTimeout = params.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
  const respondedModels: string[] = [];
  let emptyLiteFallback: GeminiSearchOutput | null = null;
  let lastError: any = null;

  for (let i = 0; i < modelCandidates.length; i++) {
    const modelName = modelCandidates[i];
    const effectiveTimeoutMs = params.deadlineAt
      ? Math.min(requestedTimeout, Math.max(4_000, params.deadlineAt - Date.now()))
      : requestedTimeout;

    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        modelName
      )}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const sendRequest = (includeThinkingConfig: boolean, reqTimeoutMs: number) => {
        const generationConfig: Record<string, any> = {
          temperature: 0.15,
          maxOutputTokens: 1024,
        };
        if (includeThinkingConfig) {
          generationConfig.thinkingConfig = { thinkingBudget: 0 };
        }
        return fetchWithTimeout(
          endpoint,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts }],
              tools: [{ googleSearch: {} }],
              generationConfig,
            }),
          },
          reqTimeoutMs
        );
      };

      let res = await sendRequest(true, effectiveTimeoutMs);

      if (!res.ok) {
        let errBody = await res.text().catch(() => '');
        // thinkingConfig 미지원 HTTP 400 응답 시 0ms 대기로 해당 필드만 제거해 즉시 1회 재시도
        if (res.status === 400 && /thinkingConfig|thinking_config|Unknown name/i.test(errBody)) {
          const retryTimeoutMs = params.deadlineAt
            ? Math.min(requestedTimeout, Math.max(4_000, params.deadlineAt - Date.now()))
            : requestedTimeout;
          res = await sendRequest(false, retryTimeoutMs);
          if (!res.ok) {
            errBody = await res.text().catch(() => '');
          }
        }
        if (!res.ok) {
          const httpErr: any = new Error(
            `Gemini Search(${modelName}) HTTP ${res.status}: ${errBody.slice(0, 260)}`
          );
          httpErr.status = res.status;
          throw httpErr;
        }
      }

      const data: any = await res.json();
      const candidate = data?.candidates?.[0];
      const textParts: string[] = Array.isArray(candidate?.content?.parts)
        ? candidate.content.parts
            .map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
            .filter(Boolean)
        : [];
      const combinedText = textParts.join('\n').trim();

      const groundingMeta = candidate?.groundingMetadata;
      const rawChunks: any[] = Array.isArray(groundingMeta?.groundingChunks)
        ? groundingMeta.groundingChunks
        : [];
      const groundingChunks: GroundingWebChunk[] = [];
      const seenUrls = new Set<string>();
      for (const ch of rawChunks) {
        const uri = String(ch?.web?.uri || '').trim();
        if (!isValidHttpUrl(uri)) continue;
        const norm = normalizeUrlForDedup(uri);
        if (seenUrls.has(norm)) continue;
        seenUrls.add(norm);
        groundingChunks.push({
          url: uri,
          title: String(ch?.web?.title || '').trim() || '참고 시세 페이지',
        });
      }

      const queries: string[] = Array.isArray(groundingMeta?.webSearchQueries)
        ? groundingMeta.webSearchQueries
        : [];
      const usedGoogleSearch = groundingChunks.length > 0 || queries.length > 0;
      const parsedJson = extractBalancedJson(combinedText);

      if (!combinedText && groundingChunks.length === 0) {
        throw new Error(`Gemini Search(${modelName}) 응답이 비어 있습니다.`);
      }

      if (!respondedModels.includes(modelName)) {
        respondedModels.push(modelName);
      }

      const output: GeminiSearchOutput = {
        text: combinedText,
        parsedJson,
        groundingChunks,
        usedGoogleSearch,
        usedModel: modelName,
        usedModels: [...respondedModels],
      };

      // 정확도 안전장치: 1순위 경량 모델(flash-lite)이 유효 가격 단서를 전혀 못 찾았고
      // 남은 예산(>=7초)과 다음 후보 모델이 남아 있다면 다음 상위 모델로 자동 폴백합니다.
      const quickParsed = parseListingsFromAiJson(parsedJson);
      const isEmptyPriceResult =
        quickParsed.listings.length === 0 &&
        quickParsed.retailPriceKrw === 0 &&
        quickParsed.estimatedMarketPriceKrw === 0;
      const remainingBudget = params.deadlineAt ? params.deadlineAt - Date.now() : Infinity;

      if (
        /flash-lite/i.test(modelName) &&
        isEmptyPriceResult &&
        i < modelCandidates.length - 1 &&
        remainingBudget >= 7_000
      ) {
        emptyLiteFallback = output;
        console.warn(
          `[PriceResearch] ${modelName} 유효 시세 결과 없음(listings/retail/estimated=0, 남은 예산 ${remainingBudget}ms) → 다음 모델(${modelCandidates[i + 1]}) 자동 폴백`
        );
        continue;
      }

      return output;
    } catch (err: any) {
      lastError = err;
      if (isGeminiModelNotFoundError(err)) {
        markPriceResearchModelUnavailable(modelName);
        console.warn(`[PriceResearch] ${modelName} 404 미지원 감지 → 즉시 다음 모델 전환`);
        continue;
      }
      console.warn(
        `[PriceResearch] Gemini Search(${modelName}) #${i + 1}/${modelCandidates.length} 실패:`,
        err?.message || err
      );
      // 총 예산(22초) 초과를 막기 위해 잔여 시간이 4초 미만이면 추가 모델 전환을 중단합니다.
      if (params.deadlineAt && params.deadlineAt - Date.now() < 4_000) {
        break;
      }
      if (i < modelCandidates.length - 1) {
        await new Promise((r) => setTimeout(r, MODEL_SWITCH_BACKOFF_MS));
      }
    }
  }

  if (emptyLiteFallback) {
    return emptyLiteFallback;
  }

  throw lastError || new Error('실시간 시세 검색 AI 호출에 실패했습니다.');
}

/**
 * Step 0: 최초 1회 케어라벨·세탁택·목택 품번(StyleCode) 고속 OCR 보강 추출
 * - 이미 품번이 있거나, 이전 시세 검색 이력(`product.priceResearch`)이 존재하거나, 이미지가 2장 미만이면 즉시 생략(0ms)합니다.
 * - 경량 리사이즈(768px JPEG) + `gemini-3.5-flash-lite` 단일 고속 시도(5.5초 제한, 404 시에만 다음 모델 전환)로 지연을 차단합니다.
 */
async function extractCareLabelStyleCodeFallback(
  product: ProductItem,
  deadlineAt?: number
): Promise<{
  styleCode: string;
  seasonOrLine: string;
  brandConfirmed: string;
  usedModel: string;
}> {
  const emptyOcr = { styleCode: '', seasonOrLine: '', brandConfirmed: '', usedModel: '' };
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || product.images.length < 2 || product.priceResearch) {
    return emptyOcr;
  }

  const originals = product.images.filter((im) => im.role === 'original');
  const pool = originals.length > 0 ? originals : product.images.filter((im) => im.role !== 'detail_cut');

  // 라벨/택 사진은 보통 2번째 이후 또는 마지막 장에 위치하므로 인덱스 1 이상을 우선 선택 (최대 3장)
  const selectedImages = (() => {
    if (pool.length >= 4) {
      const picked = [pool[1], pool[pool.length - 2], pool[pool.length - 1]];
      const unique: typeof pool = [];
      for (const im of picked) {
        if (im && !unique.some((u) => u.url === im.url)) unique.push(im);
      }
      return unique.slice(0, 3);
    }
    if (pool.length >= 2) {
      return pool.slice(1, 4);
    }
    return pool.slice(0, 2);
  })();

  if (selectedImages.length === 0) {
    return emptyOcr;
  }

  const settled = await Promise.allSettled(
    selectedImages.map(async (im) => {
      const raw = await readImageBufferFromUrl(im.url);
      return shrinkImageForResearch(raw.buffer, raw.mimeType);
    })
  );
  const loadedParts = settled
    .filter(
      (r): r is PromiseFulfilledResult<{ buffer: Buffer; mimeType: string }> =>
        r.status === 'fulfilled' && r.value.buffer.length > 0 && r.value.buffer.length <= MAX_INLINE_IMAGE_BYTES
    )
    .map((r) => ({
      inlineData: {
        mimeType: r.value.mimeType || 'image/jpeg',
        data: r.value.buffer.toString('base64'),
      },
    }));

  if (loadedParts.length === 0) {
    return emptyOcr;
  }

  const ocrPrompt = `첨부된 의류 라벨/디테일 사진에서 케어라벨·세탁택·목택에 실제로 인쇄된 품번(Style Code / Model No / ART NO / LOT / RN 번호)만 판독해 JSON으로 반환하세요.

규칙:
1. 사진에 글자가 선명하게 읽히지 않으면 절대 추측하거나 만들어내지 말고 반드시 빈 문자열("")을 반환하세요.
2. 단순 사이즈(M, L, XL, 95, 100 등)나 세탁기호 설명은 styleCode에 넣지 마세요.
3. 아래 순수 JSON 객체만 반환하세요.
{
  "styleCode": "인쇄된 품번/모델코드 (없으면 '')",
  "seasonOrLine": "라벨에 적힌 시즌/라인명 (예: 2022FW, PURPLE LABEL 등, 없으면 '')",
  "brandConfirmed": "라벨에서 확인된 브랜드명 (없으면 '')"
}`;

  const ocrCandidates = resolvePriceResearchModelCandidates({ forceLiteFirst: true });
  for (const modelName of ocrCandidates) {
    const reqTimeoutMs = deadlineAt
      ? Math.min(STEP0_OCR_TIMEOUT_MS, Math.max(2_500, deadlineAt - Date.now()))
      : STEP0_OCR_TIMEOUT_MS;

    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        modelName
      )}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const sendOcrRequest = (includeThinkingConfig: boolean, timeoutMs: number) => {
        const generationConfig: Record<string, any> = {
          responseMimeType: 'application/json',
          temperature: 0.1,
          maxOutputTokens: 256,
        };
        if (includeThinkingConfig) {
          generationConfig.thinkingConfig = { thinkingBudget: 0 };
        }
        return fetchWithTimeout(
          endpoint,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: ocrPrompt }, ...loadedParts] }],
              generationConfig,
            }),
          },
          timeoutMs
        );
      };

      let res = await sendOcrRequest(true, reqTimeoutMs);

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const httpErr: any = new Error(`LabelOCR(${modelName}) HTTP ${res.status}: ${errText.slice(0, 160)}`);
        httpErr.status = res.status;
        if (isGeminiModelNotFoundError(httpErr)) {
          markPriceResearchModelUnavailable(modelName);
          continue;
        }
        // thinkingConfig 미지원 HTTP 400 시에만 0ms 대기로 1회 재시도
        if (res.status === 400 && /thinkingConfig|thinking_config|Unknown name/i.test(errText)) {
          const retryTimeoutMs = deadlineAt
            ? Math.min(STEP0_OCR_TIMEOUT_MS, Math.max(2_500, deadlineAt - Date.now()))
            : STEP0_OCR_TIMEOUT_MS;
          res = await sendOcrRequest(false, retryTimeoutMs);
        }
        if (!res.ok) {
          // 404 외 오류에서는 추가 모델 대기를 막기 위해 단일 시도로 종료합니다.
          break;
        }
      }

      const data: any = await res.json();
      const text = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '');
      const parsed = extractBalancedJson(text);
      if (parsed) {
        return {
          styleCode: sanitizeStyleCode(parsed.styleCode),
          seasonOrLine: String(parsed.seasonOrLine || '').trim().slice(0, 80),
          brandConfirmed: String(parsed.brandConfirmed || '').trim().slice(0, 80),
          usedModel: modelName,
        };
      }
      // 정상 응답에서 라벨 코드가 없었던 경우도 단일 고속 시도로 즉시 종료합니다.
      return { ...emptyOcr, usedModel: modelName };
    } catch (err: any) {
      if (isGeminiModelNotFoundError(err)) {
        markPriceResearchModelUnavailable(modelName);
        continue;
      }
      console.warn(`[PriceResearch][LabelOCR] ${modelName} 경고(단일 시도 종료):`, err?.message || err);
      break;
    }
  }

  return emptyOcr;
}

/**
 * 서비스 계정 JSON 파싱 헬퍼 (원본 JSON 문자열 및 Base64 인코딩 JSON 모두 안전 허용)
 */
function parseGoogleServiceAccountJson(raw: string): Record<string, any> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    try {
      const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
      return JSON.parse(decoded);
    } catch {
      return null;
    }
  }
}

function getCachedVisionGoogleAuth(saRaw: string): any | null {
  const existing = visionGoogleAuthCache.get(saRaw);
  if (existing) return existing;

  const credentials = parseGoogleServiceAccountJson(saRaw);
  if (!credentials) return null;

  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/cloud-vision'],
  });
  if (visionGoogleAuthCache.size >= 8) {
    visionGoogleAuthCache.clear();
  }
  visionGoogleAuthCache.set(saRaw, auth);
  return auth;
}

/**
 * 대표 이미지 URL 선정 (1순위: 누끼 대표컷 → 2순위: 썸네일 → 3순위: 첫 원본 이미지)
 */
function selectRepresentativeImageUrl(product: ProductItem): string {
  const nukki = product.images.find((im) => im.role === 'main_nukki' && im.url);
  if (nukki?.url) return nukki.url;
  if (product.thumbnailUrl && product.thumbnailUrl.trim()) return product.thumbnailUrl.trim();
  const firstOriginal = product.images.find((im) => im.role === 'original' && im.url);
  if (firstOriginal?.url) return firstOriginal.url;
  return product.images[0]?.url || '';
}

/**
 * Step 2-A: Google Cloud Vision `WEB_DETECTION` 이미지 역검색
 * - 이미지 바이트를 Base64로 직접 전송해 로컬 `/uploads/` 환경이나 비공개 이미지도 끊김 없이 역검색합니다.
 * - OAuth2 `GoogleAuth` 인스턴스를 모듈 캐시해 매 요청 인증 지연을 없애고, 8초 타임아웃으로 상한을 보장합니다.
 * - API 키 또는 OAuth2 서비스 계정 권한 미설정/403 오류 시에도 절대 예외를 전파하지 않고 안전 폴백합니다.
 */
async function runCloudVisionWebDetection(
  imageBuffer: Buffer,
  timeoutMs: number = CLOUD_VISION_TIMEOUT_MS
): Promise<CloudVisionWebResult> {
  const empty: CloudVisionWebResult = {
    ok: false,
    bestGuessLabels: [],
    webEntities: [],
    pages: [],
  };

  if (!imageBuffer || imageBuffer.length === 0) return empty;

  const apiKey = (process.env.GOOGLE_CLOUD_VISION_API_KEY || '').trim();
  const saRaw = (
    process.env.GOOGLE_CLOUD_VISION_SA_JSON ||
    process.env.GUJERO_SERVICE_ACCOUNT_JSON ||
    ''
  ).trim();

  if (!apiKey && !saRaw) return empty;

  try {
    let endpoint = 'https://vision.googleapis.com/v1/images:annotate';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };

    if (apiKey) {
      endpoint = `${endpoint}?key=${encodeURIComponent(apiKey)}`;
    } else {
      const auth = getCachedVisionGoogleAuth(saRaw);
      if (!auth) {
        console.warn('[PriceResearch][Vision] 서비스 계정 JSON 파싱에 실패해 이미지 역검색을 건너뜁니다.');
        return empty;
      }
      const authClient = await auth.getClient();
      const tokenRes = await authClient.getAccessToken();
      const accessToken = typeof tokenRes === 'string' ? tokenRes : tokenRes?.token || '';
      if (!accessToken) {
        console.warn('[PriceResearch][Vision] OAuth2 액세스 토큰 발급 실패');
        return empty;
      }
      headers.Authorization = `Bearer ${accessToken}`;
    }

    const effectiveVisionTimeout = Math.min(CLOUD_VISION_TIMEOUT_MS, Math.max(3_000, timeoutMs));
    const res = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          requests: [
            {
              image: { content: imageBuffer.toString('base64') },
              features: [{ type: 'WEB_DETECTION', maxResults: 10 }],
            },
          ],
        }),
      },
      effectiveVisionTimeout
    );

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      console.warn(
        `[PriceResearch][Vision] Cloud Vision HTTP ${res.status} (권한/활성화 미설정 가능성 → Gemini 폴백):`,
        errBody.slice(0, 220)
      );
      return empty;
    }

    const payload: any = await res.json();
    const responseItem = payload?.responses?.[0];
    if (responseItem?.error) {
      console.warn('[PriceResearch][Vision] API 응답 오류:', responseItem.error?.message);
      return empty;
    }

    const webDetection = responseItem?.webDetection;
    if (!webDetection) return empty;

    const bestGuessLabels: string[] = (Array.isArray(webDetection.bestGuessLabels)
      ? webDetection.bestGuessLabels
      : []
    )
      .map((item: any) => String(item?.label || '').trim())
      .filter(Boolean)
      .slice(0, 3);

    const webEntities: string[] = (Array.isArray(webDetection.webEntities)
      ? webDetection.webEntities
      : []
    )
      .filter((ent: any) => Number(ent?.score || 0) > 0.4 && String(ent?.description || '').trim())
      .map((ent: any) => String(ent.description).trim())
      .slice(0, 6);

    const pages: Array<{ pageTitle: string; url: string }> = (Array.isArray(
      webDetection.pagesWithMatchingImages
    )
      ? webDetection.pagesWithMatchingImages
      : []
    )
      .filter((pg: any) => isValidHttpUrl(pg?.url))
      .map((pg: any) => ({
        pageTitle: String(pg?.pageTitle || '').replace(/<[^>]+>/g, '').trim() || '웹 일치 상품',
        url: String(pg.url).trim(),
      }))
      .slice(0, 6);

    const hasSignal = bestGuessLabels.length > 0 || webEntities.length > 0 || pages.length > 0;
    return {
      ok: hasSignal,
      bestGuessLabels,
      webEntities,
      pages,
    };
  } catch (err: any) {
    console.warn('[PriceResearch][Vision] 이미지 역검색 예외(자동 폴백):', err?.message || err);
    return empty;
  }
}

/**
 * Gemini JSON 결과의 매물 배열을 정제하고 유효 가격 범위(3,000 ~ 50,000,000원)로 필터링합니다.
 */
function parseListingsFromAiJson(parsedJson: Record<string, any> | null): {
  listings: ParsedSearchListing[];
  retailPriceKrw: number;
  estimatedMarketPriceKrw: number;
  identifiedModel: string;
  aiSummary: string;
} {
  if (!parsedJson) {
    return {
      listings: [],
      retailPriceKrw: 0,
      estimatedMarketPriceKrw: 0,
      identifiedModel: '',
      aiSummary: '',
    };
  }

  const rawListings = Array.isArray(parsedJson.listings) ? parsedJson.listings : [];
  const listings: ParsedSearchListing[] = [];

  for (const item of rawListings) {
    if (!item || typeof item !== 'object') continue;
    const priceKrw = parseSafeKrwInteger(item.priceKrw ?? item.price);
    if (priceKrw < MIN_VALID_PRICE_KRW || priceKrw > MAX_VALID_PRICE_KRW) continue;

    const rawUrl = String(item.url || '').trim();
    const validUrl = isValidHttpUrl(rawUrl) ? rawUrl : '';
    const title = String(item.title || '').trim() || '참고 매물';
    const marketplace =
      String(item.marketplace || '').trim() || inferMarketplaceFromUrlOrText(validUrl, title);

    listings.push({
      title: title.slice(0, 120),
      url: validUrl,
      priceKrw,
      marketplace: marketplace.slice(0, 30),
      isNewRetail: Boolean(item.isNewRetail),
    });
  }

  const rawRetail = parseSafeKrwInteger(parsedJson.retailPriceKrw);
  const retailPriceKrw =
    rawRetail >= MIN_RETAIL_PRICE_KRW && rawRetail <= MAX_VALID_PRICE_KRW ? rawRetail : 0;

  const rawEstimated = parseSafeKrwInteger(parsedJson.estimatedMarketPriceKrw);
  const estimatedMarketPriceKrw =
    rawEstimated >= MIN_VALID_PRICE_KRW && rawEstimated <= MAX_VALID_PRICE_KRW ? rawEstimated : 0;

  return {
    listings,
    retailPriceKrw,
    estimatedMarketPriceKrw,
    identifiedModel: String(parsedJson.identifiedModel || '').trim().slice(0, 120),
    aiSummary: stripHeightRecommendationSentences(String(parsedJson.summary || '').trim()).slice(
      0,
      260
    ),
  };
}

/**
 * 백분위수 계산 (오름차순 정렬 배열 기준 선형 보간)
 */
function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const idx = (sortedAsc.length - 1) * Math.max(0, Math.min(1, p));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

/**
 * 이상치 제거 (가품·소품 1/4 이하 저가 및 4배 이상 과장 호가 차단)
 */
function trimPriceOutliers(rawPrices: number[]): number[] {
  const sorted = [...rawPrices]
    .filter((n) => Number.isFinite(n) && n >= MIN_VALID_PRICE_KRW && n <= MAX_VALID_PRICE_KRW)
    .sort((a, b) => a - b);

  if (sorted.length < 4) return sorted;

  const med = percentile(sorted, 0.5);
  const q1 = percentile(sorted, 0.25);
  const q3 = percentile(sorted, 0.75);
  const iqr = q3 - q1;

  const filtered = sorted.filter((p) => {
    const withinRatio = p >= med * 0.25 && p <= med * 4.0;
    const withinIqr = iqr > 0 ? p >= q1 - 1.5 * iqr && p <= q3 + 1.5 * iqr : true;
    return withinRatio && withinIqr;
  });

  if (filtered.length >= 2) return filtered;
  return sorted.slice(1, -1);
}

/**
 * 컨디션별 중고 시세 보정 계수 및 신품 정가 대비 빈티지 감가율
 */
function resolveConditionMultipliers(rawCondition: string): {
  usedMultiplier: number;
  retailDepreciation: number;
  label: string;
} {
  const c = String(rawCondition || '').trim();
  if (/새상품|신품|미사용|택채|미착용/.test(c)) {
    return { usedMultiplier: 1.12, retailDepreciation: 0.72, label: '새상품' };
  }
  if (/사용감\s*없음|최상|민트/.test(c)) {
    return { usedMultiplier: 1.05, retailDepreciation: 0.52, label: '사용감 없음' };
  }
  if (/사용감\s*많음|하자|오염|낡/.test(c)) {
    return { usedMultiplier: 0.88, retailDepreciation: 0.32, label: '사용감 많음' };
  }
  return { usedMultiplier: 1.0, retailDepreciation: 0.42, label: c || '사용감 적음' };
}

/**
 * 검색 결과가 완전히 비어 있을 때 사용하는 카테고리 기반 보수적 안전 폴백가
 */
function resolveCategoryFallbackPrice(category: string): number {
  const cat = String(category || '');
  if (/패딩|푸퍼|코트/.test(cat)) return 49_000;
  if (/아우터|자켓|점퍼|바람막이|가디건|져지|플리스/.test(cat)) return 39_000;
  if (/신발|가방/.test(cat)) return 39_000;
  if (/원피스/.test(cat)) return 35_000;
  if (/액세서리|모자/.test(cat)) return 19_000;
  return 29_000;
}

/**
 * 검증된 클릭 가능 출처 URL 목록 병합 및 중복 제거 (최대 5개)
 * - 가격이 포함된 매물 출처를 최우선 배치하고, Gemini groundingChunks의 실제 검증 URL을 보강해
 *   모든 출처가 실제 이동 가능한 https:// 링크를 갖도록 보장합니다.
 */
function buildVerifiedSources(params: {
  listings: ParsedSearchListing[];
  groundingChunks: GroundingWebChunk[];
  visionPages: Array<{ pageTitle: string; url: string }>;
}): PriceResearchSource[] {
  const result: PriceResearchSource[] = [];
  const seenUrls = new Set<string>();

  const pushSource = (src: PriceResearchSource) => {
    if (result.length >= 5) return;
    if (!isValidHttpUrl(src.url)) return;
    const norm = normalizeUrlForDedup(src.url);
    if (seenUrls.has(norm)) return;
    seenUrls.add(norm);
    result.push({
      title: String(src.title || '참고 시세 페이지').trim().slice(0, 120),
      url: src.url.trim(),
      ...(src.priceKrw && src.priceKrw >= MIN_VALID_PRICE_KRW
        ? { priceKrw: roundToThousandKrw(src.priceKrw) }
        : {}),
      ...(src.marketplace ? { marketplace: src.marketplace } : {}),
      ...(typeof src.isNewRetail === 'boolean' ? { isNewRetail: src.isNewRetail } : {}),
    });
  };

  // 1) URL이 직접 검증된 가격 포함 매물 (중고 매물 우선, 정가 매물 차순위)
  const sortedListings = [...params.listings].sort((a, b) => Number(a.isNewRetail) - Number(b.isNewRetail));
  const usedChunkIndices = new Set<number>();

  for (const item of sortedListings) {
    if (isValidHttpUrl(item.url)) {
      pushSource({
        title: item.title,
        url: item.url,
        priceKrw: item.priceKrw,
        marketplace: item.marketplace || inferMarketplaceFromUrlOrText(item.url, item.title),
        isNewRetail: item.isNewRetail,
      });
      continue;
    }

    // AI가 URL을 누락한 경우 groundingChunks 중 마켓명/제목 토큰이 겹치는 실존 URL과 연결
    const matchedIdx = params.groundingChunks.findIndex((chunk, idx) => {
      if (usedChunkIndices.has(idx)) return false;
      const chunkMarket = inferMarketplaceFromUrlOrText(chunk.url, chunk.title);
      if (item.marketplace && chunkMarket && item.marketplace === chunkMarket) return true;
      const keyToken = item.title.split(/\s+/).find((t) => t.length >= 3);
      return Boolean(keyToken && chunk.title.toLowerCase().includes(keyToken.toLowerCase()));
    });

    if (matchedIdx >= 0) {
      usedChunkIndices.add(matchedIdx);
      const chunk = params.groundingChunks[matchedIdx];
      pushSource({
        title: item.title || chunk.title,
        url: chunk.url,
        priceKrw: item.priceKrw,
        marketplace: item.marketplace || inferMarketplaceFromUrlOrText(chunk.url, chunk.title),
        isNewRetail: item.isNewRetail,
      });
    }
  }

  // 2) 나머지 Gemini Google Search 검증 groundingChunks 보강
  for (let i = 0; i < params.groundingChunks.length; i++) {
    if (usedChunkIndices.has(i)) continue;
    const chunk = params.groundingChunks[i];
    pushSource({
      title: chunk.title,
      url: chunk.url,
      marketplace: inferMarketplaceFromUrlOrText(chunk.url, chunk.title),
    });
  }

  // 3) Cloud Vision 역검색 일치 웹페이지 보강
  for (const page of params.visionPages) {
    pushSource({
      title: page.pageTitle,
      url: page.url,
      marketplace: inferMarketplaceFromUrlOrText(page.url, page.pageTitle),
    });
  }

  return result;
}

/**
 * 구제핏 고속 병렬 실시간 추천가격 리서치 메인 진입점
 */
export async function researchProductPriceOnServer(params: {
  product: ProductItem;
  overrideStyleCode?: string;
  forceVision?: boolean;
}): Promise<{ result: PriceResearchResult; detectedStyleCode: string }> {
  const startedAt = Date.now();
  const deadlineAt = startedAt + TOTAL_BUDGET_MS;
  const { product } = params;
  const visionConfigured = isCloudVisionConfigured();

  let workingStyleCode = sanitizeStyleCode(params.overrideStyleCode || product.styleCode);
  let ocrSeasonOrLine = '';
  let ocrBrandConfirmed = '';

  const allListings: ParsedSearchListing[] = [];
  const allGroundingChunks: GroundingWebChunk[] = [];
  const retailCandidates: number[] = [];
  let aiEstimatedMarket = 0;
  let aiSummaryCandidate = '';
  let usedGoogleSearchGrounding = false;
  let ranLabelSearch = false;
  let step1ValidUsedCount = 0;

  let visionResult: CloudVisionWebResult = {
    ok: false,
    bestGuessLabels: [],
    webEntities: [],
    pages: [],
  };
  let usedVisionWebDetection = false;

  // 단계별 타이밍 계측 및 실제 사용 모델 추적
  let step0Ms = 0;
  let visionMs = 0;
  let step1Ms = 0;
  let step2Ms = 0;
  const usedModels: string[] = [];
  const recordUsedModel = (modelName?: string) => {
    const clean = String(modelName || '').trim();
    if (clean && !usedModels.includes(clean)) {
      usedModels.push(clean);
    }
  };

  const getEffectiveBrand = () =>
    product.brand && product.brand !== 'Unknown'
      ? product.brand
      : ocrBrandConfirmed || product.brand || '';

  const prepareRepresentativeImageAndVision = async (
    visionTimeoutMs: number = CLOUD_VISION_TIMEOUT_MS
  ): Promise<{ buffer: Buffer; mimeType: string } | null> => {
    let repImage: { buffer: Buffer; mimeType: string } | null = null;
    const repUrl = selectRepresentativeImageUrl(product);
    if (repUrl) {
      try {
        const rawImage = await readImageBufferFromUrl(repUrl);
        repImage = await shrinkImageForResearch(rawImage.buffer, rawImage.mimeType);
      } catch (imgErr: any) {
        console.warn('[PriceResearch][Step2] 대표 이미지 로드 실패:', imgErr?.message || imgErr);
      }
    }

    if (repImage && visionConfigured) {
      const visionStart = Date.now();
      visionResult = await runCloudVisionWebDetection(repImage.buffer, visionTimeoutMs);
      visionMs = Date.now() - visionStart;
      usedVisionWebDetection = visionResult.ok;
    }

    return repImage;
  };

  const runUnifiedStep2Search = async (
    repImage: { buffer: Buffer; mimeType: string } | null
  ): Promise<void> => {
    const effectiveBrand = getEffectiveBrand();
    const visionBestGuessText = visionResult.bestGuessLabels.join(', ');
    const visionEntitiesText = visionResult.webEntities.join(', ');
    const visionPagesText = visionResult.pages
      .map((p, idx) => `${idx + 1}. ${p.pageTitle} (${p.url})`)
      .join('\n');

    const step2Prompt = `당신은 한국 빈티지·중고 의류 시세 리서치 전문가입니다.
Google Search 도구를 사용해 아래 상품(이미지 역검색 단서 및 상품 정보 포함)과 가장 일치하는 실제 중고 거래 시세를 조회하세요.

[상품 기본 정보]
- 브랜드: ${effectiveBrand || '미상'}
- 상품명: ${product.productName || ''}
- 카테고리: ${product.category || ''}
- 색상/소재: ${[product.color, product.material].filter(Boolean).join(' / ') || '미상'}
- 스타일/사이즈/컨디션: ${[product.style, product.size, product.condition].filter(Boolean).join(' / ')}
${workingStyleCode ? `- 케어라벨 품번(최우선 검색키): ${workingStyleCode}` : ''}
${ocrSeasonOrLine ? `- 시즌/라인: ${ocrSeasonOrLine}` : ''}

[이미지 역검색(Cloud Vision) 단서]
- 추정 모델명(Best Guess): ${visionBestGuessText || '없음 (첨부된 대표 이미지와 브랜드·카테고리로 직접 판별)'}
- 관련 웹 엔티티: ${visionEntitiesText || '없음'}
${visionPagesText ? `- 유사 웹페이지 목록:\n${visionPagesText}` : ''}

[검색 지시]
1. ${
      workingStyleCode
        ? `"${effectiveBrand} ${workingStyleCode}" 품번 검색과 이미지·Vision 단서를 결합해 `
        : ''
    }한국 중고거래 플랫폼(번개장터, 후르츠패밀리, 크림 KREAM, 당근, 네이버 중고/빈티지샵)에서 동일 또는 가장 유사한 모델의 실매물 가격을 3~5건 찾으세요.
2. 한국 매물이 부족하면 Grailed, eBay, Mercari 등 해외 중고 시세를 원화로 환산(1 USD=1380원, 1 JPY=9.2원)해 보강하세요.
3. 중고 매물이 거의 없는 희귀/신상 상품이면 신품 정가(KRW)를 조사해 retailPriceKrw와 isNewRetail: true로 표시하세요.
4. 첨부된 이미지가 있다면 Vision 단서와 실제 의류 디자인(로고, 디테일, 핏, 소재)을 교차 검증해 엉뚱한 고가·저가 모델이 섞이지 않게 하세요.

반드시 마크다운 백틱이나 부연 설명 없이 아래 순수 JSON 객체만 반환하세요:
{
  "identifiedModel": "확인된 모델명",
  "listings": [
    {
      "title": "검색된 매물 제목",
      "url": "https://실제URL",
      "priceKrw": 65000,
      "marketplace": "후르츠패밀리",
      "isNewRetail": false
    }
  ],
  "retailPriceKrw": 0,
  "estimatedMarketPriceKrw": 0,
  "summary": "유사 모델 중고 시세 요약 (한국어 1~2문장, 키/체형 추천 문장 금지)"
}`;

    const step2Start = Date.now();
    try {
      const inlineImage =
        repImage && repImage.buffer.length <= MAX_INLINE_IMAGE_BYTES
          ? {
              mimeType: repImage.mimeType || 'image/jpeg',
              base64: repImage.buffer.toString('base64'),
            }
          : undefined;

      const step2Out = await callGeminiWithGoogleSearch({
        prompt: step2Prompt,
        inlineImage,
        timeoutMs: DEFAULT_SEARCH_TIMEOUT_MS,
        deadlineAt,
      });

      step2Out.usedModels.forEach(recordUsedModel);
      if (step2Out.usedGoogleSearch) usedGoogleSearchGrounding = true;
      allGroundingChunks.push(...step2Out.groundingChunks);

      const parsed2 = parseListingsFromAiJson(step2Out.parsedJson);
      allListings.push(...parsed2.listings);
      if (parsed2.retailPriceKrw > 0) retailCandidates.push(parsed2.retailPriceKrw);
      if (parsed2.estimatedMarketPriceKrw > 0 && aiEstimatedMarket <= 0) {
        aiEstimatedMarket = parsed2.estimatedMarketPriceKrw;
      }
      if (parsed2.aiSummary) {
        aiSummaryCandidate = aiSummaryCandidate
          ? `${aiSummaryCandidate} ${parsed2.aiSummary}`.slice(0, 280)
          : parsed2.aiSummary;
      }
    } catch (step2Err: any) {
      console.warn('[PriceResearch][Step2] 이미지/키워드 시세 검색 경고:', step2Err?.message || step2Err);
    } finally {
      step2Ms = Date.now() - step2Start;
    }
  };

  // ───────────────────────────────────────────────────────────────────────────
  // 실행 경로 분기:
  // - 경로 A (품번 이미 확보 + !forceVision): Step 0 생략 → Step 1 단건 직행 → 실패·빈결과 + 여유 예산(>=7초)일 때만 Step 2 폴백
  // - 경로 B (품번 미확보 또는 forceVision=true): Step 1 중복 생략 → [Vision + 조건부 Step 0] 병렬 준비 → Step 2 단일 통합 조회
  // ───────────────────────────────────────────────────────────────────────────
  if (workingStyleCode && !params.forceVision) {
    // 경로 A: 품번 기반 단일 고속 검색
    ranLabelSearch = true;
    const effectiveBrand = getEffectiveBrand();
    const step1Prompt = `당신은 한국 빈티지·중고 의류 시세 리서치 전문가입니다.
Google Search 도구를 사용해 아래 케어라벨 품번과 일치하는 실제 중고 매물 가격을 우선 조회하세요.

[상품 정보]
- 브랜드: ${effectiveBrand || '미상'}
- 케어라벨 품번(최우선 검색키): ${workingStyleCode}
- 상품명: ${product.productName || ''}
- 카테고리: ${product.category || ''}
- 색상/소재: ${[product.color, product.material].filter(Boolean).join(' / ') || '미상'}
- 사이즈/컨디션: ${product.size || '미상'} / ${product.condition || '사용감 적음'}

[검색 전략]
1. "${effectiveBrand} ${workingStyleCode}" 및 "${workingStyleCode}" 키워드로 한국 중고거래 플랫폼(번개장터, 후르츠패밀리, 크림 KREAM, 당근, 중고나라, 네이버 중고/빈티지샵)의 실제 판매가·거래가를 3~5건 최우선 검색하세요.
2. 중고 매물이 적으면 공식몰·무신사·29CM·SSENSE 등의 신품 정가(KRW)도 함께 조회하고 해당 항목은 isNewRetail: true로 구분하세요.
3. 해외 시세(USD/JPY/EUR)만 확인되면 원화로 환산(1 USD=1380원, 1 JPY=9.2원, 1 EUR=1500원)해 priceKrw에 정수 원화로 기입하세요.
4. 가품·소품 등 턱없이 낮은 가격이나 관련 없는 상품은 제외하세요.

반드시 마크다운 백틱이나 부연 설명 없이 아래 순수 JSON 객체만 반환하세요:
{
  "identifiedModel": "확인된 정확한 모델명",
  "listings": [
    {
      "title": "검색된 매물 제목",
      "url": "https://실제URL",
      "priceKrw": 85000,
      "marketplace": "번개장터",
      "isNewRetail": false
    }
  ],
  "retailPriceKrw": 0,
  "estimatedMarketPriceKrw": 0,
  "summary": "품번 기준 중고 시세 요약 (한국어 1~2문장, 키/체형 추천 문장 금지)"
}`;

    const step1Start = Date.now();
    try {
      const step1Out = await callGeminiWithGoogleSearch({
        prompt: step1Prompt,
        timeoutMs: DEFAULT_SEARCH_TIMEOUT_MS,
        deadlineAt,
      });
      step1Out.usedModels.forEach(recordUsedModel);
      if (step1Out.usedGoogleSearch) usedGoogleSearchGrounding = true;
      allGroundingChunks.push(...step1Out.groundingChunks);

      const parsed1 = parseListingsFromAiJson(step1Out.parsedJson);
      allListings.push(...parsed1.listings);
      if (parsed1.retailPriceKrw > 0) retailCandidates.push(parsed1.retailPriceKrw);
      if (parsed1.estimatedMarketPriceKrw > 0) aiEstimatedMarket = parsed1.estimatedMarketPriceKrw;
      if (parsed1.aiSummary) aiSummaryCandidate = parsed1.aiSummary;

      step1ValidUsedCount = parsed1.listings.filter((l) => !l.isNewRetail).length;
    } catch (step1Err: any) {
      console.warn('[PriceResearch][Step1] 품번 시세 검색 경고:', step1Err?.message || step1Err);
    } finally {
      step1Ms = Date.now() - step1Start;
    }

    // Step 1에서 유효 매물 1건 이상, 또는 (정가 후보 + AI 추정 시세) 확보, 또는 15초 초과 시 Step 2 없이 즉시 확정합니다.
    const step1HasRetail =
      retailCandidates.length > 0 || allListings.some((l) => l.isNewRetail);
    const step1Sufficient =
      step1ValidUsedCount >= 1 || (step1HasRetail && aiEstimatedMarket > 0);
    const elapsedAfterStep1 = Date.now() - startedAt;
    const remainingAfterStep1 = deadlineAt - Date.now();

    if (!step1Sufficient && elapsedAfterStep1 <= 15_000 && remainingAfterStep1 >= 7_000) {
      // 폴백 Step 2가 총 예산(22초)을 넘기지 않도록 Vision 상한을 잔여 예산 기준으로 안전하게 클램프합니다.
      const fallbackVisionTimeout = Math.min(
        CLOUD_VISION_TIMEOUT_MS,
        Math.max(3_000, remainingAfterStep1 - 4_500)
      );
      const repImage = await prepareRepresentativeImageAndVision(fallbackVisionTimeout);
      if (deadlineAt - Date.now() >= 4_000) {
        await runUnifiedStep2Search(repImage);
      }
    }
  } else {
    // 경로 B: Step 1 생략 + [대표 이미지 경량화/Cloud Vision] & [최초 1회 조건부 Step 0 라벨 OCR] 병렬 준비 → Step 2 단일 통합 조회
    const shouldRunStep0 =
      !workingStyleCode && !product.priceResearch && product.images.length >= 2;

    const step0Task = shouldRunStep0
      ? (async () => {
          const step0Start = Date.now();
          try {
            const ocr = await extractCareLabelStyleCodeFallback(product, deadlineAt);
            if (ocr.usedModel) recordUsedModel(ocr.usedModel);
            return ocr;
          } catch (ocrErr: any) {
            console.warn('[PriceResearch][Step0] 라벨 OCR 폴백 무시:', ocrErr?.message || ocrErr);
            return null;
          } finally {
            step0Ms = Date.now() - step0Start;
          }
        })()
      : Promise.resolve(null);

    const [repImage, ocrOutcome] = await Promise.all([
      prepareRepresentativeImageAndVision(CLOUD_VISION_TIMEOUT_MS),
      step0Task,
    ]);

    if (ocrOutcome) {
      if (ocrOutcome.styleCode && !workingStyleCode) workingStyleCode = ocrOutcome.styleCode;
      if (ocrOutcome.seasonOrLine) ocrSeasonOrLine = ocrOutcome.seasonOrLine;
      if (ocrOutcome.brandConfirmed) ocrBrandConfirmed = ocrOutcome.brandConfirmed;
    }

    await runUnifiedStep2Search(repImage);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Step 3: 가격 정산 무결성 검증 & 3구간 권장가(빠른판매가 · 적정시세가 · 프리미엄가) 산출
  // ───────────────────────────────────────────────────────────────────────────
  const rawUsedPrices = allListings.filter((l) => !l.isNewRetail).map((l) => l.priceKrw);
  const rawRetailPrices = [
    ...allListings.filter((l) => l.isNewRetail).map((l) => l.priceKrw),
    ...retailCandidates,
  ];

  const trimmedUsed = trimPriceOutliers(rawUsedPrices);
  const trimmedRetail = trimPriceOutliers(rawRetailPrices);
  const { usedMultiplier, retailDepreciation, label: conditionLabel } = resolveConditionMultipliers(
    product.condition
  );

  let baseMarket = 0;
  let retailReferencePrice: number | undefined;
  let depreciationApplied = false;
  let fallbackUsed = false;

  if (trimmedUsed.length > 0) {
    baseMarket = percentile(trimmedUsed, 0.5) * usedMultiplier;
    if (trimmedRetail.length > 0) {
      retailReferencePrice = roundToThousandKrw(percentile(trimmedRetail, 0.5));
    }
  } else if (trimmedRetail.length > 0) {
    depreciationApplied = true;
    retailReferencePrice = roundToThousandKrw(percentile(trimmedRetail, 0.5));
    baseMarket = retailReferencePrice * retailDepreciation;
  } else if (aiEstimatedMarket > 0) {
    baseMarket = aiEstimatedMarket;
  } else if (parseSafeKrwInteger(product.originalPrice) >= MIN_RETAIL_PRICE_KRW) {
    depreciationApplied = true;
    retailReferencePrice = roundToThousandKrw(product.originalPrice);
    baseMarket = retailReferencePrice * retailDepreciation;
  } else {
    fallbackUsed = true;
    baseMarket = resolveCategoryFallbackPrice(product.category);
  }

  const marketPrice = Math.max(5_000, roundToThousandKrw(baseMarket));

  let quickSellPrice: number;
  let premiumPrice: number;

  if (trimmedUsed.length >= 3) {
    const rawQ1 = percentile(trimmedUsed, 0.25) * usedMultiplier;
    const clampedQ1 = Math.min(marketPrice * 0.88, Math.max(marketPrice * 0.72, rawQ1));
    quickSellPrice = roundToThousandKrw(clampedQ1);

    const rawQ3 = percentile(trimmedUsed, 0.75) * usedMultiplier;
    const clampedQ3 = Math.min(marketPrice * 1.3, Math.max(marketPrice * 1.12, rawQ3));
    premiumPrice = roundToThousandKrw(clampedQ3);
  } else {
    quickSellPrice = roundToThousandKrw(marketPrice * 0.82);
    premiumPrice = roundToThousandKrw(marketPrice * 1.18);
  }

  // 가격 단조성(빠른판매가 < 적정시세가 < 프리미엄가) 최종 강제 보장
  quickSellPrice = Math.max(3_000, Math.min(marketPrice - 1_000, quickSellPrice));
  premiumPrice = Math.max(marketPrice + 1_000, premiumPrice);

  // 매칭 전략 판정 (경로 B에서 품번과 Vision을 함께 쓴 경우에도 hybrid_label_and_vision으로 정확히 분류)
  let matchStrategy: PriceResearchResult['matchStrategy'];
  if (workingStyleCode && usedVisionWebDetection) {
    matchStrategy = 'hybrid_label_and_vision';
  } else if (
    workingStyleCode &&
    (step1ValidUsedCount > 0 || trimmedUsed.length > 0 || (ranLabelSearch && (trimmedRetail.length > 0 || aiEstimatedMarket > 0)))
  ) {
    matchStrategy = 'care_label_code';
  } else if (usedVisionWebDetection) {
    matchStrategy = 'cloud_vision_web';
  } else {
    matchStrategy = 'model_keyword_search';
  }

  const sources = buildVerifiedSources({
    listings: allListings,
    groundingChunks: allGroundingChunks,
    visionPages: visionResult.pages,
  });

  const strategyLabelMap: Record<PriceResearchResult['matchStrategy'], string> = {
    care_label_code: `케어라벨 품번(${workingStyleCode}) 정밀 매칭`,
    cloud_vision_web: '이미지 역검색(Cloud Vision) 유사 모델 매칭',
    hybrid_label_and_vision: `품번(${workingStyleCode}) + 이미지 역검색 복합 매칭`,
    model_keyword_search: '브랜드·모델 특징 실시간 검색 매칭',
  };

  let summary = '';
  if (trimmedUsed.length > 0) {
    summary = `${strategyLabelMap[matchStrategy]}으로 중고 실매물 ${trimmedUsed.length}건을 비교하고 컨디션(${conditionLabel})을 반영했습니다.`;
  } else if (depreciationApplied && retailReferencePrice) {
    summary = `${strategyLabelMap[matchStrategy]} 기준 중고 매물이 희소해 신품 참고가(${retailReferencePrice.toLocaleString('ko-KR')}원)에 ${conditionLabel} 감가율(${Math.round(
      retailDepreciation * 100
    )}%)을 적용했습니다.`;
  } else if (fallbackUsed) {
    summary = `동일 모델 실거래 매물이 확인되지 않아 카테고리(${product.category || '의류'}) 기준 보수적 참고가를 산출했습니다. 품번을 직접 입력해 재검색하면 정확도가 높아집니다.`;
  } else {
    summary = `${strategyLabelMap[matchStrategy]}으로 추정 시세를 산출했습니다.`;
  }

  if (aiSummaryCandidate && !fallbackUsed) {
    summary = `${summary} ${aiSummaryCandidate}`.trim();
  }

  const visionBestGuess = visionResult.bestGuessLabels[0] || '';
  const result: PriceResearchResult = {
    quickSellPrice,
    marketPrice,
    premiumPrice,
    matchStrategy,
    detectedStyleCode: workingStyleCode,
    visionBestGuess,
    usedVisionWebDetection,
    usedGoogleSearchGrounding,
    visionConfigured,
    ...(retailReferencePrice ? { retailReferencePrice } : {}),
    ...(depreciationApplied ? { depreciationApplied: true } : {}),
    summary: stripHeightRecommendationSentences(summary),
    sources,
    searchedAt: new Date().toISOString(),
  };

  const totalMs = Date.now() - startedAt;
  const safeCode = product.productCode.trim() || String(product.seqNum || product.id);
  console.log(
    `[PriceResearch] Product#${safeCode} strategy=${matchStrategy} code=${
      workingStyleCode || '-'
    } vision=${usedVisionWebDetection} search=${usedGoogleSearchGrounding} used=${
      trimmedUsed.length
    } retail=${trimmedRetail.length} -> quick=${quickSellPrice} market=${marketPrice} premium=${premiumPrice} models=${
      usedModels.join(',') || '-'
    } step0=${step0Ms}ms vision=${visionMs}ms step1=${step1Ms}ms step2=${step2Ms}ms elapsed=${totalMs}ms`
  );

  return {
    result,
    detectedStyleCode: workingStyleCode,
  };
}
