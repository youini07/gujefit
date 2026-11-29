/**
 * [pc-helper/src/resourceLock.ts]
 * 크롬 디버깅 포트(9322/9323/9324) 및 LDPlayer 단위 상호배제 뮤텍스 & 전역 취소 세대(cancelEpoch) 관리
 *
 * 왜 BandAdmin(9222/9223/9224)과 완전히 다른 포트 번호(9322/9323/9324)를 사용하는가:
 * - 한 매장 PC에서 밴드어드민과 구제핏 PC 헬퍼를 동시에 켜 두더라도 크롬 원격 디버깅 포트와 프로필이
 *   절대 충돌하거나 타 계정 세션을 덮어쓰지 않도록 물리적으로 100% 격리하기 위함입니다.
 */

export type MarketResourceKey = 'chrome-9322' | 'chrome-9323' | 'chrome-9324' | 'ldplayer';

const resourceChains = new Map<MarketResourceKey, Promise<void>>();
let cancelEpoch = 0;

export function getCancelEpoch(): number {
  return cancelEpoch;
}

export function bumpCancelEpoch(): number {
  cancelEpoch += 1;
  return cancelEpoch;
}

export async function withMarketResourceLock<T>(
  resource: MarketResourceKey,
  fn: () => Promise<T>
): Promise<T> {
  const prev = resourceChains.get(resource) || Promise.resolve();
  let release!: () => void;
  const currentGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => currentGate, () => currentGate);
  resourceChains.set(resource, chained);

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    if (resourceChains.get(resource) === chained) {
      resourceChains.delete(resource);
    }
    release();
  }
}
