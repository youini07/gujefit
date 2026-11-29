/**
 * [pc-helper/src/uploadLedger.ts]
 * 구제핏 PC 헬퍼 로컬 중복 업로드 방지 원장 (gujefit_upload_ledger.json)
 *
 * 왜 로컬 원장을 함께 유지하는가:
 * - 오픈마켓에는 상품이 실제로 등록되어 PID가 발급되었으나 직후 네트워크 순단으로 서버 보고(report)만 실패한 경우,
 *   다음 작업에서 동일 상품이 중복 업로드되는 사고를 막고 보관된 검증 PID를 즉시 회수하기 위함입니다.
 */

import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { AutoUploadMarket } from './types';
import {
  isDeletedMarketPid,
  isRegisteredMarketPid,
  validateVerifiedMarketPid,
} from './marketCoreUtils';

interface LedgerEntry {
  market: AutoUploadMarket;
  slotKey: string;
  productId: number;
  pid: string;
  uploadedAt: number;
}

let ledgerCache: Record<string, LedgerEntry> | null = null;

function getLedgerPath(): string {
  return path.join(app.getPath('userData'), 'gujefit_upload_ledger.json');
}

function makeKey(market: AutoUploadMarket, slotKey: string): string {
  return `${market}:${String(slotKey || '').trim().toLowerCase()}`;
}

function loadLedger(): Record<string, LedgerEntry> {
  if (ledgerCache) return ledgerCache;
  try {
    const filePath = getLedgerPath();
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      ledgerCache = parsed && typeof parsed === 'object' ? parsed : {};
    } else {
      ledgerCache = {};
    }
  } catch {
    ledgerCache = {};
  }
  return ledgerCache!;
}

function saveLedger(): void {
  try {
    const filePath = getLedgerPath();
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(ledgerCache || {}, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    // 디스크 쓰기 경고 무시
  }
}

export function recordUploadedPidInLedger(
  market: AutoUploadMarket,
  slotKey: string,
  productId: number,
  pid: string
): void {
  const check = validateVerifiedMarketPid(market, pid);
  if (!check.valid) return;
  const ledger = loadLedger();
  ledger[makeKey(market, slotKey)] = {
    market,
    slotKey,
    productId,
    pid: check.normalizedPid,
    uploadedAt: Date.now(),
  };
  saveLedger();
}

export function clearUploadedPidInLedger(market: AutoUploadMarket, slotKey: string): void {
  const ledger = loadLedger();
  const key = makeKey(market, slotKey);
  if (ledger[key]) {
    delete ledger[key];
    saveLedger();
  }
}

/**
 * 업로드 실행 직전 서버의 existingPid와 로컬 원장을 교차 점검합니다.
 * - 서버 PID가 이미 등록 상태면 건너뜀
 * - 서버 PID가 'd...' 삭제 상태면 재업로드 허용 (로컬 원장 잔재도 정리)
 * - 서버 PID는 비어 있으나 로컬 원장에 검증된 PID가 남아 있으면 건너뜀(PID 복구 반환)
 */
export function checkDuplicateBeforeUpload(
  market: AutoUploadMarket,
  slotKey: string,
  serverExistingPid: string
): { skip: boolean; existingPid?: string; reason?: string } {
  const trimmedServerPid = String(serverExistingPid || '').trim();

  if (isRegisteredMarketPid(trimmedServerPid)) {
    const check = validateVerifiedMarketPid(market, trimmedServerPid);
    if (check.valid) {
      return {
        skip: true,
        existingPid: check.normalizedPid,
        reason: `이미 등록된 상품입니다 (PID: ${check.normalizedPid})`,
      };
    }
  }

  if (isDeletedMarketPid(trimmedServerPid)) {
    clearUploadedPidInLedger(market, slotKey);
    return { skip: false };
  }

  const entry = loadLedger()[makeKey(market, slotKey)];
  if (entry) {
    const check = validateVerifiedMarketPid(market, entry.pid);
    if (check.valid) {
      return {
        skip: true,
        existingPid: check.normalizedPid,
        reason: `로컬 원장 기준 이미 등록 완료된 상품입니다 (PID: ${check.normalizedPid})`,
      };
    }
    clearUploadedPidInLedger(market, slotKey);
  }

  return { skip: false };
}
