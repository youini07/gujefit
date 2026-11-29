/**
 * [pc-helper/src/fruitsRunner.ts]
 * 후르츠패밀리(LDPlayer 모바일 앱) 자동화 러너 모듈
 * - 일반 회원 앱 모드 업로드(최대 7장) 및 사업자 웹에서 미지원되는 삭제·상단업·가격수정을 수행합니다.
 */

import {
  cancelActiveLdProcess,
  ensureLDPlayerRunning as ensureLdCommonRunning,
  runPythonScriptWithWatchdog,
} from './ldplayerOrchestrator';

export function cancelActiveFruitsProcess(): void {
  cancelActiveLdProcess('fruits');
}

export async function ensureLDPlayerRunning(ldIndex: number = 0, onLog?: (msg: string) => void): Promise<void> {
  await ensureLdCommonRunning(ldIndex, onLog);
}

export async function runFruitsUploader(
  productData: any,
  ldIndex: number = 0,
  onLog?: (msg: string) => void
): Promise<any> {
  const result = await runPythonScriptWithWatchdog({
    channel: 'fruits',
    scriptName: 'fruits_uploader.py',
    stdinPayload: productData,
    ldIndex,
    timeoutMs: 210_000,
    parseMode: 'RESULT_JSON_LINE',
    onLog,
  });

  if (result?.success) {
    const verifiedPid = String(result.pid || '').trim();
    if (!/^f_(?!dummy_)[a-z0-9_-]{2,}$/i.test(verifiedPid)) {
      return {
        success: false,
        needsPidRecovery: Boolean(result.needsPidRecovery),
        error: `후르츠패밀리 실물 PID가 확인되지 않았습니다 (${verifiedPid || '빈 값'}).`,
      };
    }
  }
  return result;
}

export async function runFruitsDeleter(
  pid: string,
  ldIndex: number = 0,
  onLog?: (msg: string) => void
): Promise<any> {
  const ldPort = String(5555 + ldIndex * 2);
  return await runPythonScriptWithWatchdog({
    channel: 'fruits',
    scriptName: 'fruits_deleter.py',
    args: [String(pid), ldPort],
    ldIndex,
    timeoutMs: 130_000,
    parseMode: 'RESULT_BLOCK',
    onLog,
  });
}

export async function runFruitsBumper(
  pid: string,
  ldIndex: number = 0,
  onLog?: (msg: string) => void
): Promise<any> {
  const ldPort = String(5555 + ldIndex * 2);
  return await runPythonScriptWithWatchdog({
    channel: 'fruits',
    scriptName: 'fruits_bumper.py',
    args: [String(pid), ldPort],
    ldIndex,
    timeoutMs: 120_000,
    parseMode: 'RESULT_BLOCK',
    onLog,
  });
}

export async function runFruitsPriceUpdater(
  pid: string,
  newPrice: number,
  ldIndex: number = 0,
  onLog?: (msg: string) => void
): Promise<any> {
  const ldPort = String(5555 + ldIndex * 2);
  return await runPythonScriptWithWatchdog({
    channel: 'fruits',
    scriptName: 'fruits_price_updater.py',
    args: [String(pid), String(newPrice), ldPort],
    ldIndex,
    timeoutMs: 150_000,
    parseMode: 'RESULT_BLOCK',
    onLog,
  });
}
