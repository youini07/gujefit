/**
 * [pc-helper/src/main.ts]
 * 구제핏 PC 헬퍼 (Gujefit PC Helper v1.0.0) Electron 메인 프로세스 엔트리
 */

import { app, BrowserWindow, ipcMain, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { sweepStaleTempImageDirs } from './imageFetcher';
import { invalidateQuickLdStateCache } from './ldplayerOrchestrator';
import { cancelAllActiveUploads, openMarketLoginSession, MARKET_KO_NAMES } from './jobExecutor';
import {
  emitUiLog,
  getRuntimeState,
  loadHelperConfig,
  saveHelperConfig,
  startAgentPollingLoop,
  stopAgentPollingLoop,
  triggerImmediateHeartbeat,
} from './agentClient';

let mainWindow: BrowserWindow | null = null;

// 단일 인스턴스 잠금: 중복 실행 시 기존 창을 최상단으로 활성화하여 폴링 충돌 원천 차단
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function resolveWindowIconPath(): string | undefined {
  const candidates = [
    path.join(__dirname, '..', 'build', 'icon.ico'),
    path.join(__dirname, '..', 'build', 'icon.png'),
    app.isPackaged ? path.join(process.resourcesPath, 'icon.ico') : '',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 880,
    height: 800,
    minWidth: 760,
    minHeight: 680,
    title: '구제핏 PC 헬퍼 v1.0.0',
    icon: resolveWindowIconPath(),
    autoHideMenuBar: true,
    backgroundColor: '#f8fafc',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const uiHtmlPath = path.join(__dirname, '..', 'ui', 'index.html');
  void mainWindow.loadFile(uiHtmlPath);

  mainWindow.webContents.on('did-finish-load', () => {
    const cfg = loadHelperConfig();
    if (cfg.pairToken) {
      emitUiLog('구제핏 PC 헬퍼 v1.0.0 준비 완료 — 클라우드 작업 대기열을 실시간 감시합니다.');
    } else {
      emitUiLog('구제핏 PC 헬퍼 v1.0.0 시작됨 — 웹 스튜디오에서 발급받은 연동 코드(Pair Token)를 입력해 연결하세요.');
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('helper:getConfig', async () => {
    return loadHelperConfig();
  });

  ipcMain.handle('helper:saveConfig', async (_event, partial: Record<string, unknown>) => {
    const saved = saveHelperConfig({
      serverUrl: partial?.serverUrl !== undefined ? String(partial.serverUrl) : undefined,
      pairToken: partial?.pairToken !== undefined ? String(partial.pairToken) : undefined,
      fruitsMode: partial?.fruitsMode === 'ldplayer' ? 'ldplayer' : partial?.fruitsMode === 'web' ? 'web' : undefined,
      geminiApiKey: partial?.geminiApiKey !== undefined ? String(partial.geminiApiKey) : undefined,
    });
    emitUiLog('[설정 저장] 연결 설정이 저장되었습니다. 서버 연동 상태를 확인합니다...');
    const state = await triggerImmediateHeartbeat();
    return { ok: true, config: saved, state };
  });

  ipcMain.handle('helper:getState', async () => {
    return getRuntimeState();
  });

  ipcMain.handle('helper:openSession', async (_event, market: 'bunjang' | 'joongna' | 'fruits' | 'charan') => {
    const label = MARKET_KO_NAMES[market] || market;
    try {
      if (market === 'charan') {
        emitUiLog(`[${label}] LDPlayer 에뮬레이터 실행 및 ADB 연결 상태를 점검합니다...`);
      } else {
        emitUiLog(`[${label}] 독립 프로필 크롬 창을 열고 로그인 세션을 점검합니다...`);
      }
      await openMarketLoginSession(market, (m) => emitUiLog(m));
      invalidateQuickLdStateCache();
      const state = await triggerImmediateHeartbeat();
      if (market === 'charan') {
        emitUiLog(`[${label}] LDPlayer 부팅 및 ADB 연결 확인이 완료되었습니다. 차란 앱에 로그인이 되어 있는지 확인해주세요.`);
      } else {
        emitUiLog(`[${label}] 전용 크롬 창이 열렸습니다. 로그인이 완료되면 세션이 365일 영구 보존됩니다.`);
      }
      return { ok: true, state };
    } catch (err: any) {
      const msg = err?.message || String(err);
      emitUiLog(`[오류] [${label}] 세션 확인 실패: ${msg}`);
      return { ok: false, error: msg, state: getRuntimeState() };
    }
  });

  ipcMain.handle('helper:cancelAll', async () => {
    emitUiLog('[강제 중단] 사용자의 요청으로 현재 진행 중인 마켓 자동화 작업을 즉시 중단합니다.');
    await cancelAllActiveUploads();
    return { ok: true, state: getRuntimeState() };
  });

  ipcMain.handle('helper:openExternal', async (_event, rawUrl: string) => {
    const trimmed = String(rawUrl || '').trim();
    if (/^https?:\/\//i.test(trimmed)) {
      await shell.openExternal(trimmed);
      return { ok: true };
    }
    return { ok: false };
  });
}

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    sweepStaleTempImageDirs();
    registerIpcHandlers();
    createMainWindow();
    startAgentPollingLoop();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });

  app.on('before-quit', () => {
    stopAgentPollingLoop();
    void cancelAllActiveUploads();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
