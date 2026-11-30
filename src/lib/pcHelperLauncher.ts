/**
 * [src/lib/pcHelperLauncher.ts]
 * 구제핏 PC 헬퍼 커스텀 프로토콜(`gujefit-helper://`) 자동 실행 및 최신 연결 상태 확인 유틸리티
 *
 * 왜 별도 유틸로 분리하는가:
 * - 워크스페이스, PC 헬퍼 콘솔, 판매완료 정리 모달 등 여러 진입점에서
 *   동일한 최신 상태 조회 · 페어링 토큰 조회 · 프로토콜 트리거 로직을 일관되게 재사용하기 위함입니다.
 */

import { apiFetch } from './api';
import type { PcHelperStatusResponse } from '../../shared/types';

const PAIR_TOKEN_STORAGE_KEY = 'gujefit_helper_pair_token';

// 클릭 제스처 0ms 동기 실행 시 네트워크 대기 없이 토큰을 즉시 포함하기 위한 메모리 캐시
let cachedPairToken = '';
let inFlightTokenPromise: Promise<string> | null = null;

/**
 * 확보한 페어링 토큰을 메모리와 sessionStorage에 함께 기록합니다.
 */
export function setCachedPcHelperPairToken(token: string): void {
  const clean = token.trim();
  cachedPairToken = clean;
  try {
    if (clean) {
      window.sessionStorage.setItem(PAIR_TOKEN_STORAGE_KEY, clean);
    } else {
      window.sessionStorage.removeItem(PAIR_TOKEN_STORAGE_KEY);
    }
  } catch {
    // 프라이빗 브라우징 등 sessionStorage 접근 불가 환경은 메모리 캐시만 유지합니다.
  }
}

/**
 * 인메모리 또는 sessionStorage에서 페어링 토큰을 동기적으로 반환합니다.
 */
export function getCachedPcHelperPairToken(): string {
  if (cachedPairToken) return cachedPairToken;
  try {
    const stored = (window.sessionStorage.getItem(PAIR_TOKEN_STORAGE_KEY) || '').trim();
    if (stored) {
      cachedPairToken = stored;
      return stored;
    }
  } catch {
    // sessionStorage 접근 불가 환경은 빈 문자열을 반환합니다.
  }
  return '';
}

/**
 * PC 헬퍼의 최신 연결 상태를 서버에서 즉시 1회 재조회합니다.
 * 폴링 캐시가 오래된 상태에서 불필요하게 자동 실행 모달이 뜨는 오탐을 방지합니다.
 */
export async function fetchFreshPcHelperStatus(): Promise<PcHelperStatusResponse | null> {
  try {
    return await apiFetch<PcHelperStatusResponse>('/api/pc-helper/status');
  } catch {
    return null;
  }
}

/**
 * 기존 PC 헬퍼 페어링 토큰을 재발급 없이 조회(미존재 시 최초 생성)합니다.
 * 프로토콜 딥링크에 토큰을 함께 실어 보내 PC 헬퍼가 별도 복사·붙여넣기 없이 즉시 자동 연동되게 합니다.
 */
export async function fetchOrCreatePairToken(): Promise<string> {
  try {
    const res = await apiFetch<{ pairToken?: string }>('/api/pc-helper/pair-token', {
      method: 'POST',
      body: JSON.stringify({
        regenerate: false,
        clientOrigin: window.location.origin,
      }),
    });
    const token = (res?.pairToken || '').trim();
    if (token) {
      setCachedPcHelperPairToken(token);
    }
    return token;
  } catch {
    return '';
  }
}

/**
 * 페이지 진입 시점에 페어링 토큰을 미리 캐싱해 둡니다.
 * 버튼 클릭 시 await 없이 0ms 동기 실행이 가능하도록 중복 동시 요청은 단일 Promise로 병합합니다.
 */
export function warmPcHelperPairToken(force = false): Promise<string> {
  if (!force && cachedPairToken) {
    return Promise.resolve(cachedPairToken);
  }
  if (!force && inFlightTokenPromise) {
    return inFlightTokenPromise;
  }

  const request = fetchOrCreatePairToken()
    .then((token) => token || getCachedPcHelperPairToken())
    .finally(() => {
      if (inFlightTokenPromise === request) {
        inFlightTokenPromise = null;
      }
    });

  inFlightTokenPromise = request;
  return request;
}

/**
 * OS 커스텀 프로토콜(`gujefit-helper://start?...`) 실행 URL을 조립합니다.
 */
export function buildPcHelperLaunchUrl(pairToken: string): string {
  const params = new URLSearchParams();
  params.set('serverUrl', window.location.origin);
  if (pairToken.trim()) {
    params.set('pairToken', pairToken.trim());
  }
  return `gujefit-helper://start?${params.toString()}`;
}

/**
 * 캐시된 페어링 토큰으로 커스텀 프로토콜 실행 URL을 동기적으로 조립합니다.
 */
export function getCachedPcHelperLaunchUrl(): string {
  return buildPcHelperLaunchUrl(getCachedPcHelperPairToken());
}

/**
 * 현재 SPA 화면을 이탈시키지 않고 OS 커스텀 프로토콜 핸들러를 호출합니다.
 */
export function triggerPcHelperProtocol(protocolUrl: string): void {
  try {
    const anchor = document.createElement('a');
    anchor.href = protocolUrl;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } catch {
    // 커스텀 프로토콜 미등록 환경 등에서 발생하는 예외는 무시하고 폴링 타임아웃으로 설치 안내로 전환합니다.
  }
}

/**
 * 어떠한 await도 없이 클릭 제스처 0ms 시점에 커스텀 프로토콜을 동기 호출합니다.
 * 크롬/엣지의 userActivation 만료로 OS 앱 실행 팝업이 차단되는 현상을 방지합니다.
 */
export function launchPcHelperSync(): string {
  const url = getCachedPcHelperLaunchUrl();
  try {
    window.location.assign(url);
  } catch {
    triggerPcHelperProtocol(url);
  }
  if (!getCachedPcHelperPairToken()) {
    void warmPcHelperPairToken();
  }
  return url;
}

/**
 * 페어링 토큰을 확보한 뒤 `gujefit-helper://start` 프로토콜 실행 신호를 발사합니다.
 */
export async function attemptAutoLaunchPcHelper(): Promise<{
  protocolUrl: string;
  pairToken: string;
}> {
  const pairToken = await warmPcHelperPairToken();
  const protocolUrl = buildPcHelperLaunchUrl(pairToken);
  triggerPcHelperProtocol(protocolUrl);
  return { protocolUrl, pairToken };
}
