/**
 * [pc-helper/src/charanRunner.ts]
 * 차란(Charan, LDPlayer Flutter 모바일 앱) 자동화 러너 모듈
 * - 번개장터 링크 연동 고속 모드 및 링크 지연 시 로컬 사진 직접 등록 자동 폴백(Auto-Fallback) 지원
 */

import {
  cancelActiveLdProcess,
  runPythonScriptWithWatchdog,
} from './ldplayerOrchestrator';

export function cancelActiveCharanProcess(): void {
  cancelActiveLdProcess('charan');
}

/**
 * 번개장터 등록 직후 CDN/색인 지연으로 차란이 링크를 불러오지 못한 일시 오류인지 판별합니다.
 * - 해당 경우 로컬 R2 사진 다운로드 후 '사진으로 직접 등록하기' 모드로 즉시 자동 전환합니다.
 */
export function isCharanLinkFetchFailure(errMsg?: string): boolean {
  const msg = String(errMsg || '');
  if (!msg) return false;
  if (
    msg.includes('이미 등록된') ||
    msg.includes('로그인이 되어 있지 않') ||
    msg.includes('비로그인') ||
    msg.includes('PLAYSTORE_LOGIN_REQUIRED')
  ) {
    return false;
  }
  return (
    msg.includes('CHARAN_LINK_FETCH_FAILED') ||
    msg.includes('불러올 수 없') ||
    msg.includes('유효하지 않') ||
    msg.includes('삭제된 상품') ||
    msg.includes('존재하지 않') ||
    msg.includes('지원하지 않') ||
    msg.includes('링크를 확인')
  );
}

export async function runCharanUploader(
  productData: any,
  ldIndex: number = 0,
  onLog?: (msg: string) => void
): Promise<any> {
  const result = await runPythonScriptWithWatchdog({
    channel: 'charan',
    scriptName: 'charan_uploader.py',
    stdinPayload: productData,
    ldIndex,
    timeoutMs: 240_000,
    parseMode: 'RESULT_JSON_LINE',
    onLog,
  });

  if (result?.success) {
    const verifiedPid = String(result.pid || '').trim();
    if (!verifiedPid || verifiedPid === '등록됨' || result.verified === false) {
      return {
        success: false,
        error: '차란 업로드 실물 검증 식별자(PID)가 확인되지 않아 완료 처리하지 않았습니다.',
      };
    }
  }
  return result;
}

export async function runCharanDeleter(
  pid: string,
  prodCode: string,
  ldIndex: number = 0,
  onLog?: (msg: string) => void
): Promise<any> {
  const ldPort = String(5555 + ldIndex * 2);
  return await runPythonScriptWithWatchdog({
    channel: 'charan',
    scriptName: 'charan_deleter.py',
    args: [String(prodCode || pid), ldPort],
    ldIndex,
    timeoutMs: 140_000,
    parseMode: 'RESULT_BLOCK',
    onLog,
  });
}

export async function runCharanPidSync(
  ldIndex: number = 0,
  onLog?: (msg: string) => void
): Promise<any> {
  const ldPort = String(5555 + ldIndex * 2);
  return await runPythonScriptWithWatchdog({
    channel: 'charan',
    scriptName: 'charan_pid_sync.py',
    args: [ldPort],
    ldIndex,
    timeoutMs: 240_000,
    parseMode: 'RESULT_JSON_LINE',
    onLog,
  });
}

export async function runCharanPriceUpdater(
  prodCode: string,
  newPrice: string | number,
  ldIndex: number = 0,
  onLog?: (msg: string) => void
): Promise<any> {
  const ldPort = String(5555 + ldIndex * 2);
  const cleanPrice = String(newPrice).replace(/[^0-9]/g, '');
  return await runPythonScriptWithWatchdog({
    channel: 'charan',
    scriptName: 'charan_price_updater.py',
    args: [String(prodCode), cleanPrice, ldPort],
    ldIndex,
    timeoutMs: 150_000,
    parseMode: 'RESULT_BLOCK',
    onLog,
  });
}

export async function runCharanBumper(
  prodCode: string,
  ldIndex: number = 0,
  onLog?: (msg: string) => void
): Promise<any> {
  const ldPort = String(5555 + ldIndex * 2);
  const cleanCode = String(prodCode || '').replace(/^c_/i, '').trim();
  return await runPythonScriptWithWatchdog({
    channel: 'charan',
    scriptName: 'charan_bumper.py',
    args: [cleanCode, ldPort],
    ldIndex,
    timeoutMs: 130_000,
    parseMode: 'RESULT_BLOCK',
    onLog,
  });
}
