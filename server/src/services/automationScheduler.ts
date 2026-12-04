import { dbStore, stripUserSecret } from '../db/store.js';
import { isActiveMarketplacePid } from '../../../shared/autoUploadPayload.js';
import {
  normalizeMarketAutomationConfig,
  type AutoUploadMarket,
  type MarketAutomationConfig,
  type ProductItem,
  type UserProfile,
  type WorkspaceChannelKey,
} from '../../../shared/types.js';
import {
  enqueueMarketHelperJob,
  isHelperConnectedForUser,
} from '../routes/pcHelperRoutes.js';
import { rotateProductsOnGujero } from '../routes/platformRoutes.js';

/**
 * [server/src/services/automationScheduler.ts]
 * 멀티마켓 KST(한국 표준시) 예약 자동화 스케줄러 & 미판매 장기상품 탐지 엔진
 *
 * 왜 외부 cron 패키지 없이 순수 Node 타이머 + KST UTC+9 수학으로 구현했는가:
 * - Railway 컨테이너는 기본 UTC 시간대로 동작하므로, 외부 의존성 없이 KST 날짜·시각을 확정 계산하고
 *   계정별 `lastRunDateKst`를 DB에 영구 기록해 재배포·오프라인 지연 복귀 시에도 하루 1회 정확 실행을 보장합니다.
 * - 타이머에 `.unref()`를 호출해 통합 검증 스크립트(`verify_all.js`)나 CLI 종료를 절대 방해하지 않습니다.
 */

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const SCHEDULER_INTERVAL_MS = 60_000;

const FOUR_MARKETS: readonly AutoUploadMarket[] = ['bunjang', 'joongna', 'fruits', 'charan'];

const PID_FIELD_BY_MARKET: Record<
  AutoUploadMarket,
  'bunjangPid' | 'joongnaPid' | 'fruitsPid' | 'charanPid'
> = {
  bunjang: 'bunjangPid',
  joongna: 'joongnaPid',
  fruits: 'fruitsPid',
  charan: 'charanPid',
};

const CHANNEL_LABELS: Record<WorkspaceChannelKey, string> = {
  gujero: '구제로',
  smartstore: '스마트스토어',
  bunjang: '번개장터',
  joongna: '중고나라',
  fruits: '후르츠패밀리',
  charan: '차란',
};

export interface KstNowParts {
  dateKst: string;
  hhmm: string;
  displayKst: string;
}

export interface StaleProductEntry {
  productId: number;
  seqNum: number;
  productCode: string;
  productName: string;
  thumbnailUrl: string;
  salePrice: number;
  channel: WorkspaceChannelKey;
  uploadedAt: string;
  daysElapsed: number;
  rotatedCount: number;
}

export interface AutomationSnapshot {
  config: MarketAutomationConfig;
  helperConnected: boolean;
  staleSummary: {
    staleDays: number;
    totalStalePairs: number;
    uniqueStaleProductCount: number;
    byChannel: Record<WorkspaceChannelKey, number>;
    preview: StaleProductEntry[];
  };
  bumpEligibleByChannel: Record<AutoUploadMarket, number>;
}

export interface AutomationRunResult {
  executed: boolean;
  skippedReason?: string;
  summary: string;
  queuedJobCount: number;
  gujeroRotatedCount: number;
  targetItemCount: number;
  config: MarketAutomationConfig;
}

let schedulerTimer: NodeJS.Timeout | null = null;
let tickInFlight = false;
// 1분 주기 틱과 PC 헬퍼 재연결(heartbeat) 즉시 점검이 동일 회원에 대해 중복 실행되지 않도록 보호합니다.
const inFlightUserIds = new Set<number>();

/**
 * 외부 라이브러리 없이 UTC 타임스탬프를 한국 표준시(KST, UTC+9) 날짜·시각 문자열로 변환합니다.
 */
export function getKstNowParts(nowMs: number = Date.now()): KstNowParts {
  const kst = new Date(nowMs + KST_OFFSET_MS);
  const yyyy = String(kst.getUTCFullYear());
  const mm = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(kst.getUTCDate()).padStart(2, '0');
  const hh = String(kst.getUTCHours()).padStart(2, '0');
  const mi = String(kst.getUTCMinutes()).padStart(2, '0');
  const dateKst = `${yyyy}-${mm}-${dd}`;
  const hhmm = `${hh}:${mi}`;
  return {
    dateKst,
    hhmm,
    displayKst: `${dateKst} ${hhmm}`,
  };
}

function parseTimestampMs(raw?: string, fallbackMs: number = 0): number {
  const ms = Date.parse(String(raw || ''));
  return Number.isFinite(ms) ? ms : fallbackMs;
}

function isProductRegisteredOnChannel(
  product: ProductItem,
  channel: WorkspaceChannelKey
): boolean {
  if (channel === 'gujero') {
    return product.gujeroStatus === '등록완료' && product.salePrice > 0;
  }
  if (channel === 'smartstore') {
    // 스마트스토어는 네이버 정책상 자동 순환(삭제→재업로드) 대상에서 제외합니다.
    return false;
  }
  const pidField = PID_FIELD_BY_MARKET[channel];
  return isActiveMarketplacePid(product[pidField]) && product.salePrice >= 1000;
}

/**
 * 메모리 상의 상품 목록에서 미판매 장기 경과(staleDays 이상) 채널별 항목을 오래된 순으로 추출합니다.
 */
function findStaleEntriesFromProducts(
  products: ProductItem[],
  markets: readonly WorkspaceChannelKey[],
  staleDays: number,
  nowMs: number = Date.now()
): StaleProductEntry[] {
  const safeStaleDays = Math.max(1, Math.min(180, Math.round(Number(staleDays) || 14)));
  const uniqueMarkets = Array.from(new Set(markets));
  if (uniqueMarkets.length === 0) return [];

  const entries: Array<StaleProductEntry & { uploadedAtMs: number }> = [];

  for (const product of products) {
    // 현재 판매 중이고 AI 분석이 완료된 정상 상품만 순환 대상으로 평가합니다.
    if (product.status !== 'onsale' || product.analysisStatus !== 'done') {
      continue;
    }

    for (const channel of uniqueMarkets) {
      if (!isProductRegisteredOnChannel(product, channel)) {
        continue;
      }

      const uploadedAt =
        product.marketMeta?.uploadedAt?.[channel] || product.updatedAt || product.createdAt;
      const uploadedAtMs = parseTimestampMs(
        uploadedAt,
        parseTimestampMs(product.createdAt, nowMs)
      );
      const daysElapsed = Math.floor((nowMs - uploadedAtMs) / DAY_MS);

      if (daysElapsed < safeStaleDays) {
        continue;
      }

      entries.push({
        productId: product.id,
        seqNum: product.seqNum,
        productCode: product.productCode || '',
        productName: product.productName || '',
        thumbnailUrl: product.thumbnailUrl || product.images?.[0]?.url || '',
        salePrice: product.salePrice,
        channel,
        uploadedAt,
        daysElapsed,
        rotatedCount: Math.max(0, Number(product.marketMeta?.rotatedCount?.[channel] || 0)),
        uploadedAtMs,
      });
    }
  }

  // 가장 오래 업로드되어 노출이 식은 상품부터 우선 순환되도록 업로드 시각 오름차순으로 정렬합니다.
  entries.sort(
    (a, b) => a.uploadedAtMs - b.uploadedAtMs || a.seqNum - b.seqNum || a.productId - b.productId
  );

  return entries.map(({ uploadedAtMs: _ignore, ...entry }) => entry);
}

/**
 * 특정 회원의 채널별 장기 미판매(staleDays 이상 경과) 상품 목록을 조회합니다.
 */
export async function findStaleEntriesForUser(
  userId: number,
  markets: readonly WorkspaceChannelKey[],
  staleDays: number,
  nowMs: number = Date.now()
): Promise<StaleProductEntry[]> {
  const products = await dbStore.listProducts(userId);
  return findStaleEntriesFromProducts(products, markets, staleDays, nowMs);
}

/**
 * 웹 스튜디오 자동화 패널에 표시할 설정·PC 헬퍼 연결 여부·장기 미판매 요약·상단업 가능 건수 스냅샷을 생성합니다.
 */
export async function buildAutomationSnapshotForUser(
  userId: number
): Promise<AutomationSnapshot> {
  const user = await dbStore.findUserById(userId);
  if (!user) {
    throw new Error('사용자를 찾을 수 없습니다.');
  }

  const config = normalizeMarketAutomationConfig(user.automationConfig);
  const helperConnected = isHelperConnectedForUser(userId);
  const products = await dbStore.listProducts(userId);

  const staleEntries = findStaleEntriesFromProducts(
    products,
    config.staleRotation.markets,
    config.staleRotation.staleDays
  );

  const byChannel: Record<WorkspaceChannelKey, number> = {
    gujero: 0,
    smartstore: 0,
    bunjang: 0,
    joongna: 0,
    fruits: 0,
    charan: 0,
  };
  const uniqueProductIds = new Set<number>();
  for (const entry of staleEntries) {
    byChannel[entry.channel] += 1;
    uniqueProductIds.add(entry.productId);
  }

  const bumpEligibleByChannel: Record<AutoUploadMarket, number> = {
    bunjang: 0,
    joongna: 0,
    fruits: 0,
    charan: 0,
  };
  for (const product of products) {
    if (
      product.status !== 'onsale' ||
      product.analysisStatus !== 'done' ||
      product.salePrice < 1000
    ) {
      continue;
    }
    for (const market of FOUR_MARKETS) {
      if (isActiveMarketplacePid(product[PID_FIELD_BY_MARKET[market]])) {
        bumpEligibleByChannel[market] += 1;
      }
    }
  }

  return {
    config,
    helperConnected,
    staleSummary: {
      staleDays: config.staleRotation.staleDays,
      totalStalePairs: staleEntries.length,
      uniqueStaleProductCount: uniqueProductIds.size,
      byChannel,
      preview: staleEntries.slice(0, 15),
    },
    bumpEligibleByChannel,
  };
}

/**
 * 자동화 실행 결과(최근 실행일·요약문)만 최신 설정 위에 안전하게 병합 저장합니다.
 * - 실행 도중 사용자가 다른 예약 옵션을 수정했더라도 덮어쓰지 않도록 DB에서 최신 설정을 다시 읽어 병합합니다.
 */
async function persistScheduleRunMeta(
  userId: number,
  section: 'dailyBump' | 'staleRotation',
  patch: { lastRunDateKst?: string; lastRunSummary: string }
): Promise<MarketAutomationConfig> {
  const latestUser = await dbStore.findUserById(userId);
  const latestConfig = normalizeMarketAutomationConfig(latestUser?.automationConfig);

  const nextConfig: MarketAutomationConfig =
    section === 'dailyBump'
      ? {
          ...latestConfig,
          dailyBump: {
            ...latestConfig.dailyBump,
            ...(patch.lastRunDateKst !== undefined
              ? { lastRunDateKst: patch.lastRunDateKst }
              : {}),
            lastRunSummary: patch.lastRunSummary,
          },
        }
      : {
          ...latestConfig,
          staleRotation: {
            ...latestConfig.staleRotation,
            ...(patch.lastRunDateKst !== undefined
              ? { lastRunDateKst: patch.lastRunDateKst }
              : {}),
            lastRunSummary: patch.lastRunSummary,
          },
        };

  const savedUser = await dbStore.updateUserAutomationConfig(userId, nextConfig);
  return normalizeMarketAutomationConfig(savedUser.automationConfig);
}

/**
 * 매일 상단업(끌어올리기) 예약 또는 즉시 수동 실행
 */
export async function runDailyBumpForUser(
  userId: number,
  opts?: { manual?: boolean }
): Promise<AutomationRunResult> {
  const manual = Boolean(opts?.manual);
  const user = await dbStore.findUserById(userId);
  if (!user) {
    throw new Error('사용자를 찾을 수 없습니다.');
  }

  const config = normalizeMarketAutomationConfig(user.automationConfig);
  const daily = config.dailyBump;
  const { dateKst, displayKst } = getKstNowParts();

  if (!manual && !daily.enabled) {
    return {
      executed: false,
      skippedReason: '매일 상단업 예약이 비활성화 상태입니다.',
      summary: '',
      queuedJobCount: 0,
      gujeroRotatedCount: 0,
      targetItemCount: 0,
      config,
    };
  }

  // 예약 실행 시 PC 헬퍼 오프라인이면 lastRunDateKst를 기록하지 않고 보류해, 당일 헬퍼 재연결 즉시 지연 실행되도록 합니다.
  if (!manual && config.requireHelperOnline && !isHelperConnectedForUser(userId)) {
    return {
      executed: false,
      skippedReason: 'PC 헬퍼 오프라인으로 대기 중입니다.',
      summary: '',
      queuedJobCount: 0,
      gujeroRotatedCount: 0,
      targetItemCount: 0,
      config,
    };
  }

  if (daily.markets.length === 0) {
    const summary = `[${displayKst}${manual ? ' 수동' : ''}] 상단업 대상 마켓이 선택되지 않았습니다.`;
    const savedConfig = await persistScheduleRunMeta(userId, 'dailyBump', {
      ...(!manual ? { lastRunDateKst: dateKst } : {}),
      lastRunSummary: summary,
    });
    return {
      executed: true,
      summary,
      queuedJobCount: 0,
      gujeroRotatedCount: 0,
      targetItemCount: 0,
      config: savedConfig,
    };
  }

  const [products, recentJobs] = await Promise.all([
    dbStore.listProducts(userId),
    dbStore.listPcHelperJobs(userId, 30),
  ]);

  const eligibleBase = products.filter(
    (p) => p.status === 'onsale' && p.analysisStatus === 'done' && p.salePrice >= 1000
  );

  let queuedJobCount = 0;
  let targetItemCount = 0;
  const perMarketNotes: string[] = [];

  for (const market of daily.markets) {
    // 같은 마켓에 이미 대기/진행 중인 상단업 작업이 있으면 중복 큐 적재를 방지합니다.
    const hasActiveBumpJob = recentJobs.some(
      (j) =>
        j.market === market &&
        j.action === 'bump' &&
        (j.status === 'queued' || j.status === 'running')
    );
    if (hasActiveBumpJob) {
      perMarketNotes.push(`${CHANNEL_LABELS[market]} 대기중 생략`);
      continue;
    }

    const pidField = PID_FIELD_BY_MARKET[market];
    const candidates = eligibleBase
      .filter((p) => isActiveMarketplacePid(p[pidField]))
      .sort((a, b) => {
        const tsA = parseTimestampMs(
          a.marketMeta?.bumpedAt?.[market] ||
            a.marketMeta?.uploadedAt?.[market] ||
            a.createdAt
        );
        const tsB = parseTimestampMs(
          b.marketMeta?.bumpedAt?.[market] ||
            b.marketMeta?.uploadedAt?.[market] ||
            b.createdAt
        );
        return tsA - tsB || a.seqNum - b.seqNum || a.id - b.id;
      })
      .slice(0, daily.maxItemsPerRun);

    if (candidates.length === 0) {
      continue;
    }

    const { job } = await enqueueMarketHelperJob({
      userId,
      market,
      action: 'bump',
      productIds: candidates.map((p) => p.id),
      fruitsMode: daily.fruitsMode,
      logPrefix: manual ? '[수동 상단업]' : '[자동 예약 상단업]',
    });

    if (job) {
      queuedJobCount += 1;
      targetItemCount += job.items.length;
      perMarketNotes.push(`${CHANNEL_LABELS[market]} ${job.items.length}건`);
    }
  }

  const prefix = `[${displayKst}${manual ? ' 수동' : ''}] `;
  let summary = '';
  if (queuedJobCount > 0) {
    summary = `${prefix}상단업 ${queuedJobCount}개 큐(${targetItemCount}건) 등록 (${perMarketNotes.join(', ')})`;
  } else if (perMarketNotes.length > 0) {
    summary = `${prefix}상단업 생략 (${perMarketNotes.join(', ')})`;
  } else {
    summary = `${prefix}상단업 대상 등록 상품이 없습니다.`;
  }

  const savedConfig = await persistScheduleRunMeta(userId, 'dailyBump', {
    ...(!manual ? { lastRunDateKst: dateKst } : {}),
    lastRunSummary: summary,
  });

  return {
    executed: true,
    summary,
    queuedJobCount,
    gujeroRotatedCount: 0,
    targetItemCount,
    config: savedConfig,
  };
}

/**
 * 미판매 장기상품 자동 순환(삭제 → 재업로드) 예약 또는 즉시 수동 실행
 */
export async function runStaleRotationForUser(
  userId: number,
  opts?: { manual?: boolean }
): Promise<AutomationRunResult> {
  const manual = Boolean(opts?.manual);
  const user = await dbStore.findUserById(userId);
  if (!user) {
    throw new Error('사용자를 찾을 수 없습니다.');
  }

  const config = normalizeMarketAutomationConfig(user.automationConfig);
  const staleCfg = config.staleRotation;
  const { dateKst, displayKst } = getKstNowParts();

  if (!manual && !staleCfg.enabled) {
    return {
      executed: false,
      skippedReason: '미판매 장기상품 자동 순환이 비활성화 상태입니다.',
      summary: '',
      queuedJobCount: 0,
      gujeroRotatedCount: 0,
      targetItemCount: 0,
      config,
    };
  }

  if (staleCfg.markets.length === 0) {
    const summary = `[${displayKst}${manual ? ' 수동' : ''}] 순환 대상 마켓이 선택되지 않았습니다.`;
    const savedConfig = await persistScheduleRunMeta(userId, 'staleRotation', {
      ...(!manual ? { lastRunDateKst: dateKst } : {}),
      lastRunSummary: summary,
    });
    return {
      executed: true,
      summary,
      queuedJobCount: 0,
      gujeroRotatedCount: 0,
      targetItemCount: 0,
      config: savedConfig,
    };
  }

  const hasFourMarketChannel = staleCfg.markets.some(
    (ch) => ch !== 'gujero' && ch !== 'smartstore'
  );

  // 4대 마켓이 1개라도 포함된 예약 실행에서 PC 헬퍼가 오프라인이면, 구제로만 먼저 끝내고 lastRunDateKst가 찍혀
  // 4대 마켓이 당일 누락되지 않도록 헬퍼 연결 시점까지 전체 실행을 보류합니다. (구제로 단독 설정이면 서버 직접 실행)
  if (
    !manual &&
    hasFourMarketChannel &&
    config.requireHelperOnline &&
    !isHelperConnectedForUser(userId)
  ) {
    return {
      executed: false,
      skippedReason: 'PC 헬퍼 오프라인으로 대기 중입니다.',
      summary: '',
      queuedJobCount: 0,
      gujeroRotatedCount: 0,
      targetItemCount: 0,
      config,
    };
  }

  const [products, recentJobs] = await Promise.all([
    dbStore.listProducts(userId),
    dbStore.listPcHelperJobs(userId, 30),
  ]);

  const staleEntries = findStaleEntriesFromProducts(
    products,
    staleCfg.markets,
    staleCfg.staleDays
  );

  const productById = new Map<number, ProductItem>();
  for (const product of products) {
    productById.set(product.id, product);
  }

  let queuedJobCount = 0;
  let gujeroRotatedCount = 0;
  let targetItemCount = 0;
  const notes: string[] = [];

  for (const channel of staleCfg.markets) {
    const channelEntries = staleEntries
      .filter((entry) => entry.channel === channel)
      .slice(0, staleCfg.maxItemsPerRun);

    if (channelEntries.length === 0) {
      continue;
    }

    if (channel === 'gujero') {
      const targetProducts = channelEntries
        .map((entry) => productById.get(entry.productId))
        .filter((p): p is ProductItem => Boolean(p));

      if (targetProducts.length === 0) continue;

      const rotRes = await rotateProductsOnGujero(stripUserSecret(user), targetProducts);
      if (rotRes.success && rotRes.rotatedIds.length > 0) {
        gujeroRotatedCount += rotRes.rotatedIds.length;
        targetItemCount += rotRes.rotatedIds.length;
        notes.push(`구제로 ${rotRes.rotatedIds.length}건 순환`);
      } else {
        notes.push(`구제로 실패(${rotRes.error || '처리 오류'})`);
      }
      continue;
    }

    if (channel === 'smartstore') {
      // 스마트스토어는 네이버 정책상 자동 순환(삭제→재업로드) 대상에서 제외합니다.
      continue;
    }

    const market = channel as AutoUploadMarket;
    // 동일 마켓에 이미 진행·대기 중인 작업이 있으면 순환 삭제 충돌을 막기 위해 이번 턴은 건너뜁니다.
    const hasActiveJob = recentJobs.some(
      (j) =>
        j.market === market && (j.status === 'queued' || j.status === 'running')
    );
    if (hasActiveJob) {
      notes.push(`${CHANNEL_LABELS[market]} 기존 작업 진행중 생략`);
      continue;
    }

    const { job } = await enqueueMarketHelperJob({
      userId,
      market,
      action: 'delete',
      productIds: channelEntries.map((entry) => entry.productId),
      fruitsMode: staleCfg.fruitsMode,
      followUpAction: 'upload',
      logPrefix: manual ? '[수동 순환 1단계 삭제]' : '[자동 순환 1단계 삭제]',
    });

    if (job) {
      queuedJobCount += 1;
      targetItemCount += job.items.length;
      notes.push(`${CHANNEL_LABELS[market]} ${job.items.length}건 순환큐`);
    }
  }

  const prefix = `[${displayKst}${manual ? ' 수동' : ''}] `;
  const summary =
    notes.length > 0
      ? `${prefix}${staleCfg.staleDays}일+ 미판매 순환: ${notes.join(', ')}`
      : `${prefix}${staleCfg.staleDays}일 이상 경과한 미판매 대상 상품이 없습니다.`;

  const savedConfig = await persistScheduleRunMeta(userId, 'staleRotation', {
    ...(!manual ? { lastRunDateKst: dateKst } : {}),
    lastRunSummary: summary,
  });

  return {
    executed: true,
    summary,
    queuedJobCount,
    gujeroRotatedCount,
    targetItemCount,
    config: savedConfig,
  };
}

/**
 * 단일 회원의 예약 자동화 조건(KST 실행 시각 도달 + 금일 미실행)을 평가하고 해당 시 실행합니다.
 */
async function evaluateAutomationForUser(user: UserProfile): Promise<void> {
  if (inFlightUserIds.has(user.id)) {
    return;
  }
  inFlightUserIds.add(user.id);

  try {
    const cfg = normalizeMarketAutomationConfig(user.automationConfig);
    const { dateKst, hhmm } = getKstNowParts();

    if (
      cfg.dailyBump.enabled &&
      hhmm >= cfg.dailyBump.timeKst &&
      cfg.dailyBump.lastRunDateKst !== dateKst
    ) {
      try {
        const res = await runDailyBumpForUser(user.id, { manual: false });
        if (res.executed && res.targetItemCount > 0) {
          console.log(`[AutomationScheduler] user#${user.id} ${res.summary}`);
        }
      } catch (err: any) {
        console.warn(
          `[AutomationScheduler] user#${user.id} 매일 상단업 실행 오류:`,
          err?.message || err
        );
      }
    }

    if (
      cfg.staleRotation.enabled &&
      hhmm >= cfg.staleRotation.timeKst &&
      cfg.staleRotation.lastRunDateKst !== dateKst
    ) {
      try {
        const res = await runStaleRotationForUser(user.id, { manual: false });
        if (res.executed && res.targetItemCount > 0) {
          console.log(`[AutomationScheduler] user#${user.id} ${res.summary}`);
        }
      } catch (err: any) {
        console.warn(
          `[AutomationScheduler] user#${user.id} 미판매 자동 순환 실행 오류:`,
          err?.message || err
        );
      }
    }
  } finally {
    inFlightUserIds.delete(user.id);
  }
}

async function runSchedulerTick(): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;

  try {
    const users = await dbStore.listUsersWithAutomationEnabled();
    for (const user of users) {
      await evaluateAutomationForUser(user);
    }
  } catch (err: any) {
    console.warn('[AutomationScheduler] 정기 틱 실행 오류:', err?.message || err);
  } finally {
    tickInFlight = false;
  }
}

/**
 * 오프라인이었던 PC 헬퍼가 방금 온라인으로 복귀했을 때, 당일 보류 중이던 예약 자동화를 즉시 1회 점검합니다.
 */
export async function triggerAutomationCheckForUser(userId: number): Promise<void> {
  try {
    const user = await dbStore.findUserById(userId);
    if (!user || user.isSuspended) return;
    const cfg = normalizeMarketAutomationConfig(user.automationConfig);
    if (!cfg.dailyBump.enabled && !cfg.staleRotation.enabled) return;
    await evaluateAutomationForUser(stripUserSecret(user));
  } catch (err: any) {
    console.warn(
      `[AutomationScheduler] user#${userId} 헬퍼 복귀 즉시 점검 오류:`,
      err?.message || err
    );
  }
}

/**
 * KST 멀티마켓 자동화 백그라운드 스케줄러(1분 주기)를 단일 인스턴스로 기동합니다.
 * - `.unref()`를 반드시 호출해 통합 검증 스크립트(`verify_all.js`)와 CLI 프로세스가 타이머 때문에 멈추지 않도록 보장합니다.
 */
export function startAutomationScheduler(): void {
  if (schedulerTimer) {
    return;
  }
  schedulerTimer = setInterval(() => {
    void runSchedulerTick();
  }, SCHEDULER_INTERVAL_MS);
  schedulerTimer.unref();
}
