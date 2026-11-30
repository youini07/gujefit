/**
 * [src/lib/api.ts]
 * 프론트엔드 공통 HTTP 클라이언트 (365일 이중 세션 저장 · 상태코드 구분 에러 · 엑셀 다운로드)
 */

const TOKEN_STORAGE_KEY = 'gujefit_auth_token';
const AUTH_COOKIE_NAME = 'gujefit_auth_token';
const AUTH_COOKIE_MAX_AGE_SEC = 31536000; // 365일

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function isAuthInvalidError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 401 || err.status === 403);
}

function readAuthCookie(): string {
  if (typeof document === 'undefined' || !document.cookie) return '';
  const pairs = document.cookie.split(';');
  for (const raw of pairs) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith(`${AUTH_COOKIE_NAME}=`)) continue;
    const rawVal = trimmed.slice(AUTH_COOKIE_NAME.length + 1);
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return rawVal;
    }
  }
  return '';
}

function writeAuthCookie(token: string): void {
  if (typeof document === 'undefined') return;
  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const secureFlag = isHttps ? '; Secure' : '';
  document.cookie = `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}; Max-Age=${AUTH_COOKIE_MAX_AGE_SEC}; Path=/; SameSite=Lax${secureFlag}`;
}

function clearAuthCookie(): void {
  if (typeof document === 'undefined') return;
  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const secureFlag = isHttps ? '; Secure' : '';
  document.cookie = `${AUTH_COOKIE_NAME}=; Max-Age=0; Path=/; SameSite=Lax${secureFlag}`;
}

export function getAuthToken(): string {
  let fromStorage = '';
  try {
    fromStorage = localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    // 프라이빗 브라우징 등 localStorage 접근 제한 환경 방어
  }

  if (fromStorage) {
    // 기존 localStorage 세션을 365일 쿠키에도 미러링해 이중 보관 보장
    if (!readAuthCookie()) {
      writeAuthCookie(fromStorage);
    }
    return fromStorage;
  }

  const fromCookie = readAuthCookie();
  if (fromCookie) {
    try {
      localStorage.setItem(TOKEN_STORAGE_KEY, fromCookie);
    } catch {
      // storage 쓰기 불가 환경에서는 쿠키만으로 정상 동작
    }
    return fromCookie;
  }

  return '';
}

export function setAuthToken(token: string): void {
  if (token) {
    try {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } catch {
      // storage 쓰기 제한 환경에서도 쿠키에 저장 유지
    }
    writeAuthCookie(token);
  } else {
    try {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // ignore
    }
    clearAuthCookie();
    if (typeof fetch === 'function') {
      fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      }).catch(() => {});
    }
  }
}

export async function apiFetch<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getAuthToken();
  const headers = new Headers(options.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(path, {
      cache: 'no-store',
      credentials: 'same-origin',
      ...options,
      headers,
    });
  } catch {
    // 네트워크 단절·타임아웃 등은 status 0으로 구분해 세션을 유지
    throw new ApiError('네트워크 연결이 불안정합니다. 잠시 후 다시 연결됩니다.', 0);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await res.json().catch(() => null);
    if (!res.ok || data?.success === false) {
      throw new ApiError(
        data?.error || data?.message || `요청 처리 실패 (HTTP ${res.status})`,
        res.status
      );
    }
    return data as T;
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ApiError(text || `서버 오류 (HTTP ${res.status})`, res.status);
  }
  return (await res.text()) as unknown as T;
}

/**
 * 동일 출처 이미지 프록시(/api/products/:id/image-proxy/:idx)에서
 * R2 외부 도메인 CORS 제약 없이 안전하게 이미지 Blob을 가져옵니다.
 */
export async function apiFetchBlob(path: string): Promise<Blob> {
  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(path, {
    cache: 'no-store',
    credentials: 'same-origin',
    headers,
  });
  if (!res.ok) {
    throw new ApiError(`이미지를 불러오지 못했습니다 (HTTP ${res.status})`, res.status);
  }
  return res.blob();
}

export async function apiDownloadFile(
  path: string,
  bodyOrFormData: Record<string, unknown> | FormData,
  fallbackFileName: string
): Promise<void> {
  const token = getAuthToken();
  const isForm = bodyOrFormData instanceof FormData;
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (!isForm) headers['Content-Type'] = 'application/json';

  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: isForm ? bodyOrFormData : JSON.stringify(bodyOrFormData),
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    throw new ApiError(
      errJson?.error || `엑셀 파일 다운로드 실패 (HTTP ${res.status})`,
      res.status
    );
  }

  const disposition = res.headers.get('content-disposition') || '';
  let fileName = fallbackFileName;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match && utf8Match[1]) {
    fileName = decodeURIComponent(utf8Match[1]);
  }

  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(blobUrl);
  }, 2500);
}
