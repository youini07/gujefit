/**
 * [pc-helper/src/agentClient.ts]
 * 구제핏 클라우드 서버(https://www.gujefit.com)와의 4초 주기 하트비트 · 작업 클레임(claim) · 실시간 결과 보고(report) 루프
 */

import { app, BrowserWindow } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type {
  HelperConfig,
  HelperRuntimeState,
  PcHelperJob,
  PcHelperJobItemResult,
  PcHelperMarketSessionState,
} from './types';
import { getQuickWebSessionState } from './marketSessionHelper';
import { getQuickLdPlayerState } from './ldplayerOrchestrator';
import { getCancelEpoch, withMarketResourceLock } from './resourceLock';
import { clearUploadedPidInLedger } from './uploadLedger';
import {
  MARKET_KO_NAMES,
  cancelAllActiveUploads,
  executeSingleJobPayload,
  preScanLiveStoreForUploadJob,
  resolveResourceLockForJob,
} from './jobExecutor';

const HELPER_VERSION = '1.0.4';
const POLL_INTERVAL_MS = 4000;
const ITEM_SAFE_DELAY_MS = 2500;

const ACTION_KO_NAMES: Record<string, string> = {
  upload: '자동 업로드',
  bump: '끌어올리기',
  delete: '마켓 상품 삭제',
  update_price: '판매가격 수정',
};

let pollTimer: NodeJS.Timeout | null = null;
let heartbeatInFlight = false;
let jobRunning = false;
let currentJobId = 0;

let runtimeState: HelperRuntimeState = {
  connected: false,
  shopName: '',
  username: '',
  lastHeartbeatAt: '',
  lastError: '',
  busy: false,
  activeJobSummary: '',
  sessions: {
    bunjang: 'unknown',
    joongna: 'unknown',
    fruits: 'unknown',
    charan: 'unknown',
  },
  ldplayerInstalled: false,
  ldplayerRunning: false,
};

function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'helper_config.json');
}

export function loadHelperConfig(): HelperConfig {
  const defaults: HelperConfig = {
    serverUrl: 'https://www.gujefit.com',
    pairToken: '',
    fruitsMode: 'web',
    geminiApiKey: '',
  };
  try {
    const p = getConfigPath();
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, 'utf-8') || '{}');
      const serverUrl = String(raw.serverUrl || defaults.serverUrl).trim().replace(/\/+$/, '') || defaults.serverUrl;
      const pairToken = String(raw.pairToken || '').trim();
      const fruitsMode = raw.fruitsMode === 'ldplayer' ? 'ldplayer' : 'web';
      const geminiApiKey = String(raw.geminiApiKey || '').trim();
      return { serverUrl, pairToken, fruitsMode, geminiApiKey };
    }
  } catch {}
  return defaults;
}

export function saveHelperConfig(partial: Partial<HelperConfig>): HelperConfig {
  const current = loadHelperConfig();
  const next: HelperConfig = {
    serverUrl:
      partial.serverUrl !== undefined
        ? String(partial.serverUrl || 'https://www.gujefit.com').trim().replace(/\/+$/, '') || 'https://www.gujefit.com'
        : current.serverUrl,
    pairToken: partial.pairToken !== undefined ? String(partial.pairToken || '').trim() : current.pairToken,
    fruitsMode:
      partial.fruitsMode !== undefined
        ? partial.fruitsMode === 'ldplayer'
          ? 'ldplayer'
          : 'web'
        : current.fruitsMode,
    geminiApiKey:
      partial.geminiApiKey !== undefined ? String(partial.geminiApiKey || '').trim() : current.geminiApiKey,
  };

  try {
    const cfgPath = getConfigPath();
    const tmpPath = `${cfgPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf-8');
    fs.renameSync(tmpPath, cfgPath);
  } catch (e: any) {
    console.error('[AgentClient] 설정 저장 오류:', e?.message);
  }
  return next;
}

export function getQuickSessionStates(fruitsMode?: 'web' | 'ldplayer'): {
  sessions: PcHelperMarketSessionState;
  ldplayerInstalled: boolean;
  ldplayerRunning: boolean;
} {
  const cfg = loadHelperConfig();
  const effectiveFruitsMode = fruitsMode ?? cfg.fruitsMode ?? 'web';
  const ld = getQuickLdPlayerState(0);
  const bunjang = getQuickWebSessionState('bunjang');
  const joongna = getQuickWebSessionState('joongna');
  // 후르츠패밀리가 LDPlayer 앱 모드일 때는 크롬(9324) 미러를 보지 않고 LDPlayer 준비 상태를 반영합니다.
  const effectiveFruits: 'logged_in' | 'logged_out' | 'unknown' =
    effectiveFruitsMode === 'ldplayer'
      ? ld.status === 'ready'
        ? 'logged_in'
        : 'logged_out'
      : getQuickWebSessionState('fruits');

  return {
    sessions: {
      bunjang,
      joongna,
      fruits: effectiveFruits,
      charan: ld.status,
    },
    ldplayerInstalled: ld.installed,
    ldplayerRunning: ld.running,
  };
}

export function getRuntimeState(): HelperRuntimeState {
  const cfg = loadHelperConfig();
  const quick = getQuickSessionStates(cfg.fruitsMode);
  runtimeState = {
    ...runtimeState,
    busy: jobRunning,
    sessions: quick.sessions,
    ldplayerInstalled: quick.ldplayerInstalled,
    ldplayerRunning: quick.ldplayerRunning,
  };
  return { ...runtimeState };
}

export function emitUiLog(line: string): void {
  const ts = new Date().toLocaleTimeString('ko-KR', { hour12: false });
  const formatted = `[${ts}] ${String(line || '').trim()}`;
  console.log(formatted);
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('helper:log', formatted);
      }
    }
  } catch {}
}

export function emitUiStateUpdate(): void {
  const snap = getRuntimeState();
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('helper:state', snap);
      }
    }
  } catch {}
}

async function postAgentApi(
  cfg: HelperConfig,
  endpoint: string,
  body: Record<string, unknown>,
  timeoutMs: number = 15000
): Promise<any> {
  const url = `${cfg.serverUrl}/api/pc-helper/agent/${endpoint}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.pairToken}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) {
    const errMsg = json?.error || `HTTP ${res.status}`;
    const errorObj: any = new Error(errMsg);
    errorObj.statusCode = res.status;
    throw errorObj;
  }
  return json;
}

async function reportJobProgressSafely(
  cfg: HelperConfig,
  payload: {
    jobId: number;
    productId?: number;
    itemStatus?: PcHelperJobItemResult['status'];
    pid?: string;
    error?: string;
    logLine?: string;
    jobCompleted?: boolean;
    jobStatus?: PcHelperJob['status'];
  }
): Promise<{ ok: boolean; cancelRequested: boolean; pidSaved: boolean }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await postAgentApi(cfg, 'report', payload, 15000);
      return {
        ok: true,
        cancelRequested: Boolean(res?.cancelRequested),
        // 신버전 서버가 pidSaved: false를 내려주면 false로 존중하여 로컬 중복 방지 원장을 보존합니다.
        pidSaved: res?.pidSaved !== false && Boolean(res?.pidSaved ?? true),
      };
    } catch (e: any) {
      if (attempt === 2) {
        console.warn('[AgentClient] report 전송 실패:', e?.message);
      } else {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
  }
  return { ok: false, cancelRequested: false, pidSaved: false };
}

async function runClaimedJob(job: PcHelperJob, cfg: HelperConfig): Promise<void> {
  if (jobRunning) return;
  jobRunning = true;
  currentJobId = job.id;

  const marketLabel = MARKET_KO_NAMES[job.market] || job.market;
  const actionLabel = ACTION_KO_NAMES[job.action] || job.action;
  const payloads = Array.isArray(job.payloads) ? job.payloads : [];
  runtimeState.busy = true;
  runtimeState.activeJobSummary = `${marketLabel} ${actionLabel} (${payloads.length}건)`;
  emitUiStateUpdate();

  const startEpoch = getCancelEpoch();
  const lockKey = resolveResourceLockForJob(job, cfg.fruitsMode);

  emitUiLog(`[작업 수신] #${job.id} ${marketLabel} ${actionLabel} — 총 ${payloads.length}건 실행을 시작합니다.`);

  let successCount = 0;
  let failCount = 0;
  let skipCount = 0;
  let bumpDailyLimitHit = false;

  try {
    await withMarketResourceLock(lockKey, async () => {
      const liveStoreScan = await preScanLiveStoreForUploadJob(job, cfg.fruitsMode, (m) => emitUiLog(m));

      for (let idx = 0; idx < payloads.length; idx++) {
        const item = payloads[idx];
        const codeTag = item.warehouseCode ? `#${item.seqNum}(${item.warehouseCode})` : `#${item.seqNum}`;

        if (getCancelEpoch() !== startEpoch) {
          emitUiLog(`[중단됨] 사용자 중단 요청으로 남은 상품 처리를 취소합니다.`);
          break;
        }

        runtimeState.activeJobSummary = `${marketLabel} ${actionLabel} (${idx + 1}/${payloads.length})`;
        emitUiStateUpdate();

        if (job.action === 'bump' && bumpDailyLimitHit && job.market !== 'charan') {
          skipCount++;
          await reportJobProgressSafely(cfg, {
            jobId: job.id,
            productId: item.productId,
            itemStatus: 'skipped',
            error: '일일 상단업 한도 도달로 자동 건너뜀',
          });
          continue;
        }

        const startReport = await reportJobProgressSafely(cfg, {
          jobId: job.id,
          productId: item.productId,
          itemStatus: 'running',
          logLine: `[${marketLabel}] (${idx + 1}/${payloads.length}) ${codeTag} ${item.baseTitle.slice(0, 22)} 처리 시작...`,
        });

        if (startReport.cancelRequested) {
          emitUiLog(`[원격 중단] 웹 스튜디오에서 작업 취소 신호를 수신했습니다.`);
          await cancelAllActiveUploads();
          break;
        }

        emitUiLog(`[${marketLabel}] (${idx + 1}/${payloads.length}) ${codeTag} ${item.baseTitle.slice(0, 26)} 진행 중...`);

        const outcome = await executeSingleJobPayload({
          job,
          payload: item,
          serverUrl: cfg.serverUrl,
          defaultFruitsMode: cfg.fruitsMode,
          startEpoch,
          liveStoreScan,
          onLog: (m) => emitUiLog(m),
        });

        if (outcome.limitReached) {
          bumpDailyLimitHit = true;
        }

        if (outcome.status === 'success') {
          successCount++;
          const doneMsg = outcome.recoveredFromLedger
            ? `[원장 복원] [${marketLabel}] ${codeTag} 로컬 원장 PID(${outcome.pid}) 서버 동기화 완료`
            : `[완료] [${marketLabel}] ${codeTag} ${actionLabel} 성공${outcome.pid ? ` (PID: ${outcome.pid})` : ''}`;
          emitUiLog(doneMsg);

          const rep = await reportJobProgressSafely(cfg, {
            jobId: job.id,
            productId: item.productId,
            itemStatus: 'success',
            pid: outcome.pid,
            logLine: doneMsg,
          });
          // 서버 DB 반영(pidSaved)이 최종 확정된 경우에만 로컬 안전망 원장을 정리합니다.
          if (rep.ok && rep.pidSaved && job.action === 'upload') {
            clearUploadedPidInLedger(job.market, item.slotKey);
          } else if (rep.ok && !rep.pidSaved && job.action === 'upload' && outcome.pid) {
            emitUiLog(
              `[원장 보존] [${marketLabel}] ${codeTag} 서버 DB PID 저장 미확정(pidSaved=false) → 중복 업로드 방지 원장을 유지합니다.`
            );
          }
          if (rep.cancelRequested) {
            await cancelAllActiveUploads();
            break;
          }
        } else if (outcome.status === 'skipped') {
          skipCount++;
          const skipMsg = `[건너뜀] [${marketLabel}] ${codeTag} — ${outcome.error || '조건 미충족'}`;
          emitUiLog(skipMsg);

          const rep = await reportJobProgressSafely(cfg, {
            jobId: job.id,
            productId: item.productId,
            itemStatus: 'skipped',
            pid: outcome.pid,
            error: outcome.error,
            logLine: skipMsg,
          });
          if (rep.cancelRequested) {
            await cancelAllActiveUploads();
            break;
          }
        } else {
          failCount++;
          const failMsg = `[실패] [${marketLabel}] ${codeTag} — ${outcome.error || '알 수 없는 오류'}`;
          emitUiLog(failMsg);

          const rep = await reportJobProgressSafely(cfg, {
            jobId: job.id,
            productId: item.productId,
            itemStatus: 'failed',
            error: outcome.error || '실행 실패',
            logLine: failMsg,
          });
          if (rep.cancelRequested) {
            await cancelAllActiveUploads();
            break;
          }
        }

        if (idx < payloads.length - 1 && getCancelEpoch() === startEpoch) {
          await new Promise((r) => setTimeout(r, ITEM_SAFE_DELAY_MS));
        }
      }
    });

    const wasCancelled = getCancelEpoch() !== startEpoch;
    const finalStatus: PcHelperJob['status'] = wasCancelled
      ? 'cancelled'
      : failCount > 0 && successCount === 0 && skipCount === 0
        ? 'failed'
        : 'completed';

    const summaryLine = wasCancelled
      ? `[작업 중단] ${marketLabel} ${actionLabel} 중단됨 (성공 ${successCount}건 / 실패 ${failCount}건 / 건너뜀 ${skipCount}건)`
      : `[작업 종료] ${marketLabel} ${actionLabel} 완료 — 성공 ${successCount}건 / 실패 ${failCount}건 / 건너뜀 ${skipCount}건`;

    emitUiLog(summaryLine);
    await reportJobProgressSafely(cfg, {
      jobId: job.id,
      jobCompleted: true,
      jobStatus: finalStatus,
      logLine: summaryLine,
    });
  } catch (fatalErr: any) {
    const errMsg = `[작업 오류] #${job.id} 실행 중 예외 발생: ${fatalErr?.message || String(fatalErr)}`;
    emitUiLog(errMsg);
    await reportJobProgressSafely(cfg, {
      jobId: job.id,
      jobCompleted: true,
      jobStatus: 'failed',
      error: fatalErr?.message || String(fatalErr),
      logLine: errMsg,
    });
  } finally {
    jobRunning = false;
    currentJobId = 0;
    runtimeState.busy = false;
    runtimeState.activeJobSummary = '';
    emitUiStateUpdate();
  }
}

/**
 * 단일 하트비트 + 작업 클레임 사이클을 수행합니다.
 */
export async function triggerImmediateHeartbeat(): Promise<HelperRuntimeState> {
  const cfg = loadHelperConfig();
  const quick = getQuickSessionStates(cfg.fruitsMode);
  runtimeState.sessions = quick.sessions;
  runtimeState.ldplayerInstalled = quick.ldplayerInstalled;
  runtimeState.ldplayerRunning = quick.ldplayerRunning;

  if (!cfg.pairToken) {
    runtimeState.connected = false;
    runtimeState.shopName = '';
    runtimeState.username = '';
    runtimeState.lastError = '';
    emitUiStateUpdate();
    return getRuntimeState();
  }

  if (heartbeatInFlight) {
    return getRuntimeState();
  }

  heartbeatInFlight = true;
  try {
    const hbRes = await postAgentApi(
      cfg,
      'heartbeat',
      {
        helperVersion: HELPER_VERSION,
        pcName: os.hostname(),
        sessions: quick.sessions,
        currentJobId: jobRunning ? currentJobId : 0,
      },
      10000
    );

    const wasDisconnected = !runtimeState.connected;
    runtimeState.connected = true;
    runtimeState.shopName = String(hbRes?.user?.shopName || hbRes?.user?.username || '');
    runtimeState.username = String(hbRes?.user?.username || '');
    runtimeState.lastHeartbeatAt = new Date().toISOString();
    runtimeState.lastError = '';
    emitUiStateUpdate();

    if (wasDisconnected) {
      emitUiLog(
        `[서버 연결됨] 구제핏 계정(${runtimeState.shopName || runtimeState.username})과 실시간 연동이 활성화되었습니다.`
      );
    }

    if (hbRes?.cancelRequested && jobRunning) {
      emitUiLog('[긴급 중단] 웹 콘솔에서 작업 강제 중단 요청이 수신되어 즉시 중단합니다.');
      await cancelAllActiveUploads();
      return getRuntimeState();
    }

    if (!jobRunning && hbRes?.hasQueuedJob) {
      const claimRes = await postAgentApi(cfg, 'claim', {}, 12000);
      if (claimRes?.job && claimRes.job.id) {
        void runClaimedJob(claimRes.job as PcHelperJob, cfg);
      }
    }
  } catch (err: any) {
    runtimeState.connected = false;
    runtimeState.lastError = err?.message || '서버 통신 실패';
    emitUiStateUpdate();
  } finally {
    heartbeatInFlight = false;
  }

  return getRuntimeState();
}

export function startAgentPollingLoop(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
  }
  void triggerImmediateHeartbeat();
  pollTimer = setInterval(() => {
    void triggerImmediateHeartbeat();
  }, POLL_INTERVAL_MS);
}

export function stopAgentPollingLoop(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/**
 * 앱 완전 종료 직전에 서버에 오프라인 신호를 전송해 웹 스튜디오가 즉시 연결 해제를 감지하도록 합니다.
 * - 종료 지연을 방지하기 위해 짧은 타임아웃(2.2초)을 두고 네트워크 오류는 조용히 무시합니다.
 */
export async function notifyAgentOffline(): Promise<void> {
  const cfg = loadHelperConfig();
  if (!cfg.pairToken) return;
  try {
    await postAgentApi(cfg, 'offline', {}, 2200);
  } catch {}
}
