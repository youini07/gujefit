/**
 * [pc-helper/src/jobExecutor.ts]
 * 구제핏 웹 스튜디오에서 수신한 4대 오픈마켓 작업(upload / bump / delete / update_price) 실행 엔진
 *
 * 설계 원칙:
 * 1) 크롬 포트(9322/9323/9324) 및 LDPlayer 리소스별 상호배제 뮤텍스 직렬화
 * 2) 상품별 R2 이미지 임시 다운로드 후 finally 블록에서 100% 즉시 삭제
 * 3) 차란 번개장터 링크 고속 모드 + 링크 지연 시 R2 직접 사진 등록 자동 폴백(Auto-Fallback)
 * 4) 관리품번 미표기(titleCode === '') 및 필수 앱 식별코드(appRequiredCode) 분리 준수
 */

import type {
  AutoUploadMarket,
  FruitsUploadMode,
  NormalizedMarketPayload,
  PcHelperJob,
} from './types';
import {
  findMatchingPidInLiveStoreScan,
  formatMarketTitleWithCode,
  isDeletedMarketPid,
  isRegisteredMarketPid,
  normalizeConditionForPythonApp,
  parseStrictMarketPrice,
  validateVerifiedMarketPid,
  type LiveStoreScanResult,
} from './marketCoreUtils';
import {
  cleanupTempImageDir,
  downloadProductImagesToTemp,
} from './imageFetcher';
import {
  bumpCancelEpoch,
  getCancelEpoch,
  withMarketResourceLock,
  type MarketResourceKey,
} from './resourceLock';
import {
  checkDuplicateBeforeUpload,
  clearUploadedPidInLedger,
  recordUploadedPidInLedger,
} from './uploadLedger';
import {
  bumpBunjangProduct,
  cancelActiveBunjangUpload,
  checkBunjangSession,
  deleteFromBunjang,
  scanBunjangSellingStore,
  updateBunjangProductPrice,
  uploadToBunjang,
} from './bunjangUploader';
import {
  bumpJoongnaProduct,
  cancelActiveJoongnaUpload,
  checkJoongnaSession,
  deleteFromJoongna,
  scanJoongnaSellingStore,
  updateJoongnaProductPrice,
  uploadToJoongna,
} from './joongnaUploader';
import {
  cancelActiveFruitsWebUpload,
  checkFruitsSession,
  scanFruitsWebSellingStore,
  tryRecoverFruitsPidFromWebSession,
  uploadToFruitsWeb,
} from './fruitsWebUploader';
import {
  cancelActiveFruitsProcess,
  ensureLDPlayerRunning,
  runFruitsBumper,
  runFruitsDeleter,
  runFruitsPriceUpdater,
  runFruitsUploader,
} from './fruitsRunner';
import {
  cancelActiveCharanProcess,
  isCharanLinkFetchFailure,
  runCharanBumper,
  runCharanDeleter,
  runCharanPriceUpdater,
  runCharanUploader,
} from './charanRunner';

export const MARKET_KO_NAMES: Record<AutoUploadMarket, string> = {
  bunjang: '번개장터',
  joongna: '중고나라',
  fruits: '후르츠패밀리',
  charan: '차란',
};

export interface ItemExecutionOutcome {
  status: 'success' | 'failed' | 'skipped';
  pid?: string;
  error?: string;
  limitReached?: boolean;
  recoveredFromLedger?: boolean;
}

/**
 * 진행 중인 모든 크롬 탭 대기 및 LDPlayer 파이썬 자식 프로세스를 즉시 안전 중단합니다.
 */
export async function cancelAllActiveUploads(): Promise<void> {
  bumpCancelEpoch();
  await Promise.allSettled([
    cancelActiveBunjangUpload(),
    cancelActiveJoongnaUpload(),
    cancelActiveFruitsWebUpload(),
  ]);
  cancelActiveFruitsProcess();
  cancelActiveCharanProcess();
}

export async function openMarketLoginSession(
  market: 'bunjang' | 'joongna' | 'fruits' | 'charan',
  onLog?: (msg: string) => void,
  fruitsMode?: FruitsUploadMode
): Promise<void> {
  if (market === 'bunjang') {
    await withMarketResourceLock('chrome-9322', () => checkBunjangSession(onLog));
    return;
  }
  if (market === 'joongna') {
    await withMarketResourceLock('chrome-9323', () => checkJoongnaSession(onLog));
    return;
  }
  if (market === 'fruits') {
    // 후르츠패밀리 LDPlayer 앱 모드 선택 시 크롬(9324) 대신 LDPlayer 에뮬레이터 부팅·ADB 연결 상태를 점검합니다.
    if (fruitsMode === 'ldplayer') {
      await withMarketResourceLock('ldplayer', () => ensureLDPlayerRunning(0, onLog));
      return;
    }
    await withMarketResourceLock('chrome-9324', () => checkFruitsSession(onLog));
    return;
  }
  if (market === 'charan') {
    await withMarketResourceLock('ldplayer', () => ensureLDPlayerRunning(0, onLog));
  }
}

export function resolveResourceLockForJob(
  job: PcHelperJob,
  defaultFruitsMode: FruitsUploadMode
): MarketResourceKey {
  if (job.market === 'bunjang') return 'chrome-9322';
  if (job.market === 'joongna') return 'chrome-9323';
  if (job.market === 'fruits') {
    const mode = job.fruitsMode || defaultFruitsMode || 'web';
    return job.action === 'upload' && mode === 'web' ? 'chrome-9324' : 'ldplayer';
  }
  return 'ldplayer';
}

function getExistingPidForMarket(payload: NormalizedMarketPayload, market: AutoUploadMarket): string {
  const pids = payload.existingPids || { bunjangPid: '', joongnaPid: '', fruitsPid: '', charanPid: '' };
  if (market === 'bunjang') return String(pids.bunjangPid || '').trim();
  if (market === 'joongna') return String(pids.joongnaPid || '').trim();
  if (market === 'fruits') return String(pids.fruitsPid || '').trim();
  return String(pids.charanPid || '').trim();
}

/**
 * 신규 업로드 작업 진입 직후 실제 오픈마켓 내 상점(판매중)을 1회 사전 스캔합니다.
 * - DB에 PID가 누락(미저장/삭제 마커)되었으나 실제로는 이미 등록돼 있는 상품을 업로드 전에 탐지·복구합니다.
 * - Fail-Open: 스캔 중 예외가 발생해도 null을 반환해 본 업로드 흐름이 막히지 않도록 보호합니다.
 */
export async function preScanLiveStoreForUploadJob(
  job: PcHelperJob,
  defaultFruitsMode: FruitsUploadMode,
  onLog: (msg: string) => void
): Promise<LiveStoreScanResult | null> {
  if (job.action !== 'upload') return null;

  const payloads = Array.isArray(job.payloads) ? job.payloads : [];
  const hasUploadCandidate = payloads.some((p) => {
    const existing = getExistingPidForMarket(p, job.market);
    return !existing || isDeletedMarketPid(existing) || !isRegisteredMarketPid(existing);
  });

  if (!hasUploadCandidate) {
    return null;
  }

  const label = MARKET_KO_NAMES[job.market] || job.market;

  try {
    let res: LiveStoreScanResult | null = null;
    if (job.market === 'bunjang') {
      res = await scanBunjangSellingStore(onLog);
    } else if (job.market === 'joongna') {
      res = await scanJoongnaSellingStore(onLog);
    } else if (job.market === 'fruits') {
      const mode: FruitsUploadMode = job.fruitsMode || defaultFruitsMode || 'web';
      if (mode === 'web') {
        res = await scanFruitsWebSellingStore(onLog);
      }
    }

    if (res) {
      onLog(`[사전 스캔] ${label} 내 상점 판매중 ${res.items.length}건 대조 준비 완료`);
    }
    return res;
  } catch (err: any) {
    onLog(`[사전 스캔] ${label} 상점 사전 스캔 생략(정상 업로드 진행): ${err?.message || String(err)}`);
    return null;
  }
}

/**
 * 단일 상품(NormalizedMarketPayload)에 대해 지정된 마켓 작업을 실행합니다.
 * (상위 호출부가 withMarketResourceLock 안에서 순차 호출합니다.)
 */
export async function executeSingleJobPayload(params: {
  job: PcHelperJob;
  payload: NormalizedMarketPayload;
  serverUrl: string;
  defaultFruitsMode: FruitsUploadMode;
  startEpoch: number;
  liveStoreScan?: LiveStoreScanResult | null;
  onLog: (msg: string) => void;
}): Promise<ItemExecutionOutcome> {
  const { job, payload, serverUrl, defaultFruitsMode, startEpoch, liveStoreScan, onLog } = params;
  const { market, action } = job;
  const existingPid = getExistingPidForMarket(payload, market);
  const displayLabel = payload.warehouseCode ? `#${payload.seqNum}(${payload.warehouseCode})` : `#${payload.seqNum}`;

  if (getCancelEpoch() !== startEpoch) {
    return { status: 'failed', error: '작업이 중단되었습니다.' };
  }

  // --------------------------------------------------------------------------
  // 1. 신규 업로드 (upload)
  // --------------------------------------------------------------------------
  if (action === 'upload') {
    const dup = checkDuplicateBeforeUpload(market, payload.slotKey, existingPid);
    if (dup.skip) {
      if (!existingPid && dup.existingPid) {
        return {
          status: 'success',
          pid: dup.existingPid,
          recoveredFromLedger: true,
        };
      }
      return {
        status: 'skipped',
        pid: dup.existingPid,
        error: dup.reason || '이미 등록된 상품입니다.',
      };
    }

    if (liveStoreScan && liveStoreScan.items.length > 0) {
      const foundPid = findMatchingPidInLiveStoreScan(
        market,
        liveStoreScan,
        payload.titleCode,
        payload.baseTitle
      );
      if (foundPid) {
        recordUploadedPidInLedger(market, payload.slotKey, payload.productId, foundPid);
        onLog(
          `[사전 스캔 복구] [${MARKET_KO_NAMES[market]}] ${displayLabel} 실제 상점에 이미 등록됨(PID: ${foundPid}) → 중복 등록 차단 및 DB 복구`
        );
        return {
          status: 'success',
          pid: foundPid,
          recoveredFromLedger: true,
        };
      }
    }

    let tempDir = '';
    try {
      if (market === 'bunjang') {
        const dl = await downloadProductImagesToTemp({
          jobId: job.id,
          productId: payload.productId,
          imageUrls: payload.imageUrls,
          maxCount: 12,
          serverUrl,
        });
        tempDir = dl.tempDir;

        const rawPid = await uploadToBunjang({
          titleCode: payload.titleCode,
          priceLabelCode: payload.appRequiredCode,
          title: payload.titlesByMarket?.bunjang || formatMarketTitleWithCode(payload.baseTitle, payload.titleCode, 40),
          baseTitle: payload.baseTitle,
          imagePaths: dl.imagePaths,
          categories: payload.categoriesSplit,
          gender: payload.gender,
          price: payload.price,
          description: payload.description,
          condition: payload.conditionsByMarket?.bunjang || payload.condition,
          isExchangeable: false,
          size: payload.size,
          hashtags: payload.hashtags,
          onLog,
        });

        const check = validateVerifiedMarketPid('bunjang', rawPid);
        if (!check.valid) {
          throw new Error(check.reason || '번개장터 실물 PID 검증 실패');
        }
        recordUploadedPidInLedger('bunjang', payload.slotKey, payload.productId, check.normalizedPid);
        return { status: 'success', pid: check.normalizedPid };
      }

      if (market === 'joongna') {
        const dl = await downloadProductImagesToTemp({
          jobId: job.id,
          productId: payload.productId,
          imageUrls: payload.imageUrls,
          maxCount: 10,
          serverUrl,
        });
        tempDir = dl.tempDir;

        const rawPid = await uploadToJoongna({
          titleCode: payload.titleCode,
          priceLabelCode: payload.appRequiredCode,
          title: payload.titlesByMarket?.joongna || formatMarketTitleWithCode(payload.baseTitle, payload.titleCode, 40),
          baseTitle: payload.baseTitle,
          imagePaths: dl.imagePaths,
          price: payload.price,
          description: payload.description,
          condition: payload.conditionsByMarket?.joongna || payload.condition,
          onLog,
        });

        const check = validateVerifiedMarketPid('joongna', rawPid);
        if (!check.valid) {
          throw new Error(check.reason || '중고나라 실물 PID 검증 실패');
        }
        recordUploadedPidInLedger('joongna', payload.slotKey, payload.productId, check.normalizedPid);
        return { status: 'success', pid: check.normalizedPid };
      }

      if (market === 'fruits') {
        const fruitsMode: FruitsUploadMode = job.fruitsMode || defaultFruitsMode || 'web';
        if (fruitsMode === 'web') {
          const dl = await downloadProductImagesToTemp({
            jobId: job.id,
            productId: payload.productId,
            imageUrls: payload.imageUrls,
            maxCount: 10,
            serverUrl,
          });
          tempDir = dl.tempDir;

          const res = await uploadToFruitsWeb({
            titleCode: payload.titleCode,
            priceLabelCode: payload.appRequiredCode,
            title: payload.titlesByMarket?.fruits || formatMarketTitleWithCode(payload.baseTitle, payload.titleCode, 50),
            baseTitle: payload.baseTitle,
            price: payload.price,
            description: payload.description,
            category: payload.category,
            gender: payload.gender,
            size: payload.size,
            realSize: payload.realSize,
            condition: payload.conditionsByMarket?.fruits || payload.condition,
            brand: payload.brand,
            imagePaths: dl.imagePaths,
            onLog,
          });

          if (!res.success) {
            throw new Error(res.error || '후르츠패밀리 웹 업로드 실패');
          }
          const check = validateVerifiedMarketPid('fruits', res.pid);
          if (!check.valid) {
            throw new Error(check.reason || '후르츠패밀리 웹 실물 PID 검증 실패');
          }
          recordUploadedPidInLedger('fruits', payload.slotKey, payload.productId, check.normalizedPid);
          return { status: 'success', pid: check.normalizedPid };
        } else {
          const dl = await downloadProductImagesToTemp({
            jobId: job.id,
            productId: payload.productId,
            imageUrls: payload.imageUrls,
            maxCount: 7,
            serverUrl,
          });
          tempDir = dl.tempDir;

          const appCode = payload.appRequiredCode || String(payload.seqNum);
          const appTitle = formatMarketTitleWithCode(payload.baseTitle, appCode, 60);
          const appPrice = parseStrictMarketPrice(payload.price, 'fruits', appCode);

          let res = await runFruitsUploader(
            {
              prodCode: appCode,
              title: appTitle,
              price: appPrice,
              description: payload.description,
              category: payload.category,
              gender: payload.gender,
              size: payload.size,
              condition: normalizeConditionForPythonApp(payload, 'fruits'),
              imagePaths: dl.imagePaths,
            },
            0,
            onLog
          );

          if (!res?.success && res?.needsPidRecovery && getCancelEpoch() === startEpoch) {
            onLog(`[후르츠 앱] ${displayLabel} 등록 제출 후 링크 복사 미확인 -> 웹 내 상점에서 슬러그 2차 회수 시도...`);
            const recovered = await withMarketResourceLock('chrome-9324', () =>
              tryRecoverFruitsPidFromWebSession(appCode, payload.baseTitle)
            );
            if (recovered) {
              res = { success: true, pid: recovered };
            }
          }

          if (!res?.success) {
            throw new Error(res?.error || '후르츠패밀리 앱 업로드 실패');
          }
          const check = validateVerifiedMarketPid('fruits', res.pid);
          if (!check.valid) {
            throw new Error(check.reason || '후르츠패밀리 앱 실물 PID 검증 실패');
          }
          recordUploadedPidInLedger('fruits', payload.slotKey, payload.productId, check.normalizedPid);
          return { status: 'success', pid: check.normalizedPid };
        }
      }

      if (market === 'charan') {
        const appCode = payload.appRequiredCode || String(payload.seqNum);
        const appTitle = formatMarketTitleWithCode(payload.baseTitle, appCode, 50);
        const appPrice = parseStrictMarketPrice(payload.price, 'charan', appCode);

        const rawBunjangPid = String(payload.existingPids?.bunjangPid || '').trim();
        const bunjangCheck = validateVerifiedMarketPid('bunjang', rawBunjangPid);
        const validBunjangPid = bunjangCheck.valid ? bunjangCheck.normalizedPid : '';

        let imagePaths: string[] = [];
        if (!validBunjangPid) {
          const dl = await downloadProductImagesToTemp({
            jobId: job.id,
            productId: payload.productId,
            imageUrls: payload.imageUrls,
            maxCount: 10,
            serverUrl,
          });
          tempDir = dl.tempDir;
          imagePaths = dl.imagePaths;
        } else {
          onLog(`[차란] ${displayLabel} 번개장터 연동 고속 모드 시작 (PID: ${validBunjangPid})`);
        }

        const baseCharanData = {
          prodCode: appCode,
          title: appTitle,
          price: appPrice,
          description: payload.description,
          category: payload.category,
          gender: payload.gender,
          size: payload.size,
          realSize: payload.realSize,
          condition: normalizeConditionForPythonApp(payload, 'charan'),
          imagePaths,
          bunjangPid: validBunjangPid,
        };

        let res = await runCharanUploader(baseCharanData, 0, onLog);

        if (!res?.success && validBunjangPid && getCancelEpoch() === startEpoch && isCharanLinkFetchFailure(res?.error)) {
          onLog(`[차란] ${displayLabel} 번개장터 링크 지연 감지 -> R2 원본 사진 직접 등록 모드로 자동 전환합니다...`);
          const fallbackDl = await downloadProductImagesToTemp({
            jobId: job.id,
            productId: payload.productId,
            imageUrls: payload.imageUrls,
            maxCount: 10,
            serverUrl,
          });
          tempDir = fallbackDl.tempDir;

          res = await runCharanUploader(
            {
              ...baseCharanData,
              imagePaths: fallbackDl.imagePaths,
              bunjangPid: '',
            },
            0,
            onLog
          );
        }

        if (!res?.success) {
          throw new Error(res?.error || '차란 업로드 실패');
        }
        const check = validateVerifiedMarketPid('charan', res.pid);
        if (!check.valid) {
          throw new Error(check.reason || '차란 실물 PID 검증 실패');
        }
        recordUploadedPidInLedger('charan', payload.slotKey, payload.productId, check.normalizedPid);
        return { status: 'success', pid: check.normalizedPid };
      }

      throw new Error(`지원하지 않는 마켓입니다: ${market}`);
    } catch (err: any) {
      return {
        status: 'failed',
        error: err?.message || String(err),
      };
    } finally {
      if (tempDir) {
        cleanupTempImageDir(tempDir);
      }
    }
  }

  // --------------------------------------------------------------------------
  // 2. 끌어올리기 / 상단업 (bump)
  // --------------------------------------------------------------------------
  if (action === 'bump') {
    if (!existingPid && market !== 'charan') {
      return { status: 'skipped', error: `${MARKET_KO_NAMES[market]} 등록 PID가 없어 상단업을 건너뜁니다.` };
    }
    try {
      if (market === 'bunjang') {
        const res = await bumpBunjangProduct(existingPid);
        if (res.limitReached) {
          return { status: 'skipped', limitReached: true, error: res.error || '일일 상단업 한도 초과' };
        }
        if (!res.success) throw new Error(res.error || '번개장터 상단업 실패');
        return { status: 'success', pid: existingPid };
      }

      if (market === 'joongna') {
        const res = await bumpJoongnaProduct(existingPid);
        if (res.limitReached) {
          return { status: 'skipped', limitReached: true, error: res.error || '일일 끌어올리기 한도 초과' };
        }
        if (!res.success) throw new Error(res.error || '중고나라 끌어올리기 실패');
        return { status: 'success', pid: existingPid };
      }

      if (market === 'fruits') {
        const res = await runFruitsBumper(existingPid, 0, onLog);
        if (res?.limitReached) {
          return { status: 'skipped', limitReached: true, error: res.error || '후르츠패밀리 상단업 한도 초과' };
        }
        if (!res?.success) throw new Error(res?.error || '후르츠패밀리 상단업 실패');
        return { status: 'success', pid: existingPid };
      }

      if (market === 'charan') {
        const targetCode = payload.appRequiredCode || existingPid.replace(/^c_/i, '');
        const res = await runCharanBumper(targetCode, 0, onLog);
        if (res?.cooldown) {
          return { status: 'skipped', error: res.error || '차란 끌어올리기 대기시간 중' };
        }
        if (!res?.success) throw new Error(res?.error || '차란 끌어올리기 실패');
        return { status: 'success', pid: existingPid || `c_${targetCode}` };
      }
    } catch (err: any) {
      return { status: 'failed', error: err?.message || String(err) };
    }
  }

  // --------------------------------------------------------------------------
  // 3. 마켓 상품 삭제 (delete)
  // --------------------------------------------------------------------------
  if (action === 'delete') {
    if (isDeletedMarketPid(existingPid)) {
      clearUploadedPidInLedger(market, payload.slotKey);
      return { status: 'success', pid: existingPid };
    }
    if (!existingPid && market !== 'charan') {
      return { status: 'skipped', error: `${MARKET_KO_NAMES[market]} 등록 PID가 없습니다.` };
    }

    try {
      if (market === 'bunjang') {
        const deletedPid = await deleteFromBunjang(existingPid);
        clearUploadedPidInLedger('bunjang', payload.slotKey);
        return { status: 'success', pid: deletedPid || existingPid };
      }

      if (market === 'joongna') {
        const deletedPid = await deleteFromJoongna(existingPid);
        clearUploadedPidInLedger('joongna', payload.slotKey);
        return { status: 'success', pid: deletedPid || existingPid };
      }

      if (market === 'fruits') {
        const res = await runFruitsDeleter(existingPid, 0, onLog);
        if (!res?.success) throw new Error(res?.error || '후르츠패밀리 삭제 실패');
        clearUploadedPidInLedger('fruits', payload.slotKey);
        return { status: 'success', pid: res.pid || existingPid };
      }

      if (market === 'charan') {
        const appCode = payload.appRequiredCode || String(payload.seqNum);
        const targetPid = existingPid || `c_${appCode}`;
        const res = await runCharanDeleter(targetPid, appCode, 0, onLog);
        if (!res?.success) throw new Error(res?.error || '차란 삭제 실패');
        clearUploadedPidInLedger('charan', payload.slotKey);
        return { status: 'success', pid: targetPid };
      }
    } catch (err: any) {
      return { status: 'failed', error: err?.message || String(err) };
    }
  }

  // --------------------------------------------------------------------------
  // 4. 판매가격 수정 (update_price)
  // --------------------------------------------------------------------------
  if (action === 'update_price') {
    if (!existingPid && market !== 'charan') {
      return { status: 'skipped', error: `${MARKET_KO_NAMES[market]} 등록 PID가 없어 가격 수정을 건너뜁니다.` };
    }

    try {
      if (market === 'bunjang') {
        const res = await updateBunjangProductPrice(existingPid, payload.price, payload.appRequiredCode);
        if (!res.success) throw new Error(res.error || '번개장터 가격 수정 실패');
        return { status: 'success', pid: res.pid || existingPid };
      }

      if (market === 'joongna') {
        const res = await updateJoongnaProductPrice(existingPid, payload.price, payload.appRequiredCode);
        if (!res.success) throw new Error(res.error || '중고나라 가격 수정 실패');
        return { status: 'success', pid: res.pid || existingPid };
      }

      if (market === 'fruits') {
        const validPrice = parseStrictMarketPrice(payload.price, 'fruits', payload.appRequiredCode);
        const res = await runFruitsPriceUpdater(existingPid, validPrice, 0, onLog);
        if (!res?.success) throw new Error(res?.error || '후르츠패밀리 가격 수정 실패');
        return { status: 'success', pid: existingPid };
      }

      if (market === 'charan') {
        const appCode = payload.appRequiredCode || String(payload.seqNum);
        const validPrice = parseStrictMarketPrice(payload.price, 'charan', appCode);
        const res = await runCharanPriceUpdater(appCode, validPrice, 0, onLog);
        if (!res?.success) throw new Error(res?.error || '차란 가격 수정 실패');
        return { status: 'success', pid: existingPid || `c_${appCode}` };
      }
    } catch (err: any) {
      return { status: 'failed', error: err?.message || String(err) };
    }
  }

  return { status: 'failed', error: `지원하지 않는 작업 유형입니다: ${action}` };
}
