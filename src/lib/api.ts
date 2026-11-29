/**
 * [src/lib/api.ts]
 * 프론트엔드 공통 HTTP 클라이언트 (JWT 자동 첨부 · 엑셀 파일 다운로드 · 한국어 에러 정제)
 */

const TOKEN_STORAGE_KEY = 'gujefit_auth_token';

export function getAuthToken(): string {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function setAuthToken(token: string): void {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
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

  const res = await fetch(path, {
    cache: 'no-store',
    ...options,
    headers,
  });

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await res.json();
    if (!res.ok || data?.success === false) {
      throw new Error(data?.error || data?.message || `요청 처리 실패 (HTTP ${res.status})`);
    }
    return data as T;
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `서버 오류 (HTTP ${res.status})`);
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
    headers,
  });
  if (!res.ok) {
    throw new Error(`이미지를 불러오지 못했습니다 (HTTP ${res.status})`);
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
    headers,
    body: isForm ? bodyOrFormData : JSON.stringify(bodyOrFormData),
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    throw new Error(errJson?.error || `엑셀 파일 다운로드 실패 (HTTP ${res.status})`);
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
