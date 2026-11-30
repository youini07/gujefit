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
    return (res?.pairToken || '').trim();
  } catch {
    return '';
  }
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
 * 현재 SPA 화면을 이탈시키지 않고 OS 커스텀 프로토콜 핸들러를 호출합니다.
 * `window.location.href` 직접 대입은 일부 브라우저에서 진행 중 요청을 취소시킬 수 있어 숨김 앵커 클릭을 사용합니다.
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
 * 페어링 토큰을 확보한 뒤 `gujefit-helper://start` 프로토콜 실행 신호를 발사합니다.
 */
export async function attemptAutoLaunchPcHelper(): Promise<{
  protocolUrl: string;
  pairToken: string;
}> {
  const pairToken = await fetchOrCreatePairToken();
  const protocolUrl = buildPcHelperLaunchUrl(pairToken);
  triggerPcHelperProtocol(protocolUrl);
  return { protocolUrl, pairToken };
}
