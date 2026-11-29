/**
 * [server/src/services/ai/serverlessNukkiService.ts]
 * Google Cloud Run NVIDIA L4 GPU 서버리스 배경 제거(누끼) 워커(`birefnet-general`) 연동 모듈
 *
 * 왜 별도 서버 서비스로 분리했는가:
 * 1) 기존 VTON 워커(VTON_WORKER_URL)와 동일한 Cloud Run 컨테이너의 `/nukki` 엔드포인트를 공유하므로,
 *    Railway에 별도 URL이나 시크릿을 추가하지 않아도 기존 `VTON_WORKER_URL` + `VTON_WORKER_SECRET`으로 즉시 작동합니다.
 * 2) 필요 시 `NUKKI_WORKER_URL` 환경변수를 지정하면 누끼 전용 GPU 워커로 무중단 분리 확장할 수 있습니다.
 * 3) 크레딧 차감 없이 100% 무료로 동작하며, 워커 장애·미연동·타임아웃 시 프론트엔드 브라우저 폴백으로 안전하게 넘깁니다.
 */

// L4 GPU 웜 상태에서는 1~2초 내 응답하며, 콜드스타트(컨테이너 기동 + 모델 적재) 여유를 위해 35초 상한 적용
const NUKKI_TIMEOUT_MS = 35_000;
// Cloud Run 워커에 /nukki 엔드포인트가 아직 미배포(404)된 경우 5분간 불필요한 왕복을 차단하는 회로 차단기
const NUKKI_404_COOLDOWN_MS = 5 * 60 * 1000;
let nukkiNotFoundUntilMs = 0;

export function resetServerlessNukkiCircuitBreaker(): void {
  nukkiNotFoundUntilMs = 0;
}

function stripDataUrlPrefix(raw: string): string {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/i);
  return match ? match[1].trim() : trimmed;
}

/**
 * GPU 누끼 워커 엔드포인트 URL을 결정합니다.
 * - `NUKKI_WORKER_URL`이 명시되어 있으면 최우선 사용합니다.
 * - 없으면 기존 `VTON_WORKER_URL`의 pathname만 `/nukki`로 교체해 동일 Cloud Run 워커를 재사용합니다.
 */
export function resolveServerlessNukkiUrl(): string {
  const dedicatedUrl = (process.env.NUKKI_WORKER_URL || '').trim();
  if (dedicatedUrl) {
    return dedicatedUrl;
  }

  const vtonUrl = (process.env.VTON_WORKER_URL || '').trim();
  if (!vtonUrl) {
    return '';
  }

  try {
    return new URL('/nukki', vtonUrl).toString();
  } catch {
    return '';
  }
}

/**
 * Cloud Run 서버리스 GPU 누끼 워커가 환경변수에 연동되어 있는지 여부를 반환합니다.
 */
export function isServerlessNukkiConfigured(): boolean {
  return Boolean(resolveServerlessNukkiUrl());
}

export interface RunServerlessNukkiParams {
  imageBase64: string;
  bgColorHex?: string;
  forceRetry?: boolean;
}

export interface RunServerlessNukkiResult {
  success: boolean;
  dataUrl?: string;
  engine?: string;
  elapsedMs?: number;
  error?: string;
}

/**
 * Cloud Run L4 GPU `birefnet-general` 워커(`POST /nukki`)를 호출해
 * 다림질(SMOOTH) · 명암(1.15x) · 960×1280(920×1240 꽉 채움) 스튜디오 누끼 이미지를 생성합니다.
 */
export async function runServerlessNukkiOnServer(
  params: RunServerlessNukkiParams
): Promise<RunServerlessNukkiResult> {
  const startedAt = Date.now();
  const workerUrl = resolveServerlessNukkiUrl();
  if (!workerUrl) {
    return {
      success: false,
      elapsedMs: Date.now() - startedAt,
      error: 'GPU 누끼 워커 주소(NUKKI_WORKER_URL 또는 VTON_WORKER_URL)가 설정되지 않았습니다.',
    };
  }

  // 최근 404(미배포) 감지 쿨다운 중이면 네트워크 요청 없이 0ms 만에 즉시 차단(단, 수동 forceRetry 요청은 예외)
  if (!params.forceRetry && Date.now() < nukkiNotFoundUntilMs) {
    return {
      success: false,
      elapsedMs: 0,
      error: 'GPU 누끼 엔드포인트 미배포 쿨다운 중입니다.',
    };
  }

  const cleanBase64 = stripDataUrlPrefix(params.imageBase64);
  if (!cleanBase64) {
    return {
      success: false,
      elapsedMs: Date.now() - startedAt,
      error: '배경을 제거할 이미지 데이터가 비어 있습니다.',
    };
  }

  const bgColorHex = String(params.bgColorHex || '#FFFFFF').trim() || '#FFFFFF';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const workerSecret = (
    process.env.NUKKI_WORKER_SECRET ||
    process.env.VTON_WORKER_SECRET ||
    ''
  ).trim();
  if (workerSecret) {
    headers.Authorization = `Bearer ${workerSecret}`;
  }

  // L4 GPU 웜 상태에서는 1~2초 내 응답하며, 콜드스타트 여유를 위해 35초 타임아웃으로 제어
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), NUKKI_TIMEOUT_MS);

  try {
    const response = await fetch(workerUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        imageBase64: cleanBase64,
        bgColorHex,
      }),
      signal: controller.signal,
    });

    const rawText = await response.text();
    let parsed: any = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }

    if (response.status === 404) {
      nukkiNotFoundUntilMs = Date.now() + NUKKI_404_COOLDOWN_MS;
      const elapsedMs = Date.now() - startedAt;
      console.warn(`[ServerlessNukki] HTTP 404 미배포 감지 (${elapsedMs}ms) — 5분 쿨다운 활성화`);
      return {
        success: false,
        elapsedMs,
        error:
          parsed?.error ||
          'GPU 누끼 엔드포인트(/nukki)가 아직 배포되지 않았습니다 (HTTP 404). 5분간 자동 호출을 일시 중단합니다.',
      };
    }

    if (response.status === 401 || response.status === 403) {
      const elapsedMs = Date.now() - startedAt;
      console.warn(`[ServerlessNukki] 인증 실패 HTTP ${response.status} (${elapsedMs}ms)`);
      return {
        success: false,
        elapsedMs,
        error:
          parsed?.error ||
          'GPU 누끼 워커 인증 시크릿(VTON_WORKER_SECRET)이 일치하지 않습니다.',
      };
    }

    if (response.ok && parsed?.success) {
      nukkiNotFoundUntilMs = 0;
    }

    if (!response.ok || !parsed?.success || !parsed?.imageBase64) {
      const elapsedMs = Date.now() - startedAt;
      const detail =
        parsed?.error ||
        (rawText ? rawText.slice(0, 220) : `HTTP ${response.status} 응답 오류`);
      console.warn(`[ServerlessNukki] 실패 HTTP ${response.status} (${elapsedMs}ms): ${detail}`);
      return {
        success: false,
        elapsedMs,
        error: `GPU 누끼 처리 실패: ${detail}`,
      };
    }

    const mimeType = String(parsed.mimeType || 'image/jpeg').trim() || 'image/jpeg';
    const outBase64 = stripDataUrlPrefix(String(parsed.imageBase64));
    const elapsedMs = Date.now() - startedAt;
    const engine = String(parsed.engine || 'birefnet-general-gpu');
    console.log(
      `[ServerlessNukki] 성공 (${elapsedMs}ms, worker=${parsed.elapsedSec ?? '?'}s) | engine=${engine} | gpu=${parsed.gpu ?? '?'}`
    );

    return {
      success: true,
      dataUrl: `data:${mimeType};base64,${outBase64}`,
      engine,
      elapsedMs,
    };
  } catch (err: any) {
    const elapsedMs = Date.now() - startedAt;
    const isAbort = err?.name === 'AbortError' || /abort/i.test(String(err?.message || ''));
    console.warn(
      `[ServerlessNukki] ${isAbort ? '타임아웃(35초)' : '통신 오류'} (${elapsedMs}ms): ${err?.message || err}`
    );
    return {
      success: false,
      elapsedMs,
      error: isAbort
        ? 'GPU 누끼 워커 응답 시간이 초과되었습니다(35초). 브라우저 엔진으로 자동 전환됩니다.'
        : `GPU 누끼 워커 통신 오류: ${err?.message || '알 수 없는 네트워크 오류'}`,
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
}
