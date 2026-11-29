/**
 * [pc-helper/src/main.ts]
 * 구제핏 PC 헬퍼 (Gujefit PC Helper v1.0.1) Electron 메인 프로세스 엔트리
 */

import { app, BrowserWindow, ipcMain, Menu, nativeImage, shell, Tray } from 'electron';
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
let isQuitting = false;
let tray: Tray | null = null;
let shownTrayNotice = false;

function showAndFocusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

// 단일 인스턴스 잠금: 중복 실행 시 기존 창을 최상단으로 활성화하여 폴링 충돌 원천 차단
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showAndFocusMainWindow();
  });
}

function resolveWindowIconPath(): string | undefined {
  // 패키징 배포판에서는 asar 외부의 process.resourcesPath 실물 파일을 최우선으로 사용하여 Windows 트레이 아이콘 누락을 방지합니다.
  const candidates = [
    app.isPackaged ? path.join(process.resourcesPath, 'icon.ico') : '',
    app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : '',
    path.join(__dirname, '..', 'build', 'icon.ico'),
    path.join(__dirname, '..', 'build', 'icon.png'),
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

function createSystemTray(): void {
  if (tray) return;

  const iconPath = resolveWindowIconPath();
  const trayImg = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();

  tray = new Tray(trayImg);
  tray.setToolTip('구제핏 PC 헬퍼 v1.0.1 (백그라운드 실행 중)');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '구제핏 PC 헬퍼 창 열기',
      click: () => showAndFocusMainWindow(),
    },
    { type: 'separator' },
    {
      label: '작업 강제 중단',
      click: () => {
        emitUiLog('[트레이] 진행 중 작업 강제 중단 요청');
        void cancelAllActiveUploads();
      },
    },
    { type: 'separator' },
    {
      label: '완전 종료',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('click', () => showAndFocusMainWindow());
  tray.on('double-click', () => showAndFocusMainWindow());
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 880,
    height: 800,
    minWidth: 760,
    minHeight: 680,
    title: '구제핏 PC 헬퍼 v1.0.1',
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
      emitUiLog('구제핏 PC 헬퍼 v1.0.1 준비 완료 — 클라우드 작업 대기열을 실시간 감시합니다.');
    } else {
      emitUiLog('구제핏 PC 헬퍼 v1.0.1 시작됨 — 웹 스튜디오에서 발급받은 연동 코드(Pair Token)를 입력해 연결하세요.');
    }
  });

  // 닫기(X) 버튼 클릭 시 앱을 종료하지 않고 시스템 트레이에 숨겨 자동 업로더 백그라운드 실행을 유지합니다.
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
      emitUiLog(
        '[백그라운드 상주] 창을 닫아도 작업표시줄 트레이에서 오토 업로더가 계속 가동됩니다. 완전 종료는 트레이 아이콘 우클릭 메뉴를 이용하세요.'
      );
      if (!shownTrayNotice && process.platform === 'win32') {
        shownTrayNotice = true;
        try {
          tray?.displayBalloon({
            title: '구제핏 PC 헬퍼 실행 중',
            content: '하단 작업표시줄 트레이에서 백그라운드 가동 중입니다. 우클릭하여 완전 종료할 수 있습니다.',
          });
        } catch {}
      }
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
    const prev = loadHelperConfig();
    const saved = saveHelperConfig({
      serverUrl: partial?.serverUrl !== undefined ? String(partial.serverUrl) : undefined,
      pairToken: partial?.pairToken !== undefined ? String(partial.pairToken) : undefined,
      fruitsMode: partial?.fruitsMode === 'ldplayer' ? 'ldplayer' : partial?.fruitsMode === 'web' ? 'web' : undefined,
      geminiApiKey: partial?.geminiApiKey !== undefined ? String(partial.geminiApiKey) : undefined,
    });
    if (partial?.fruitsMode !== undefined && prev.fruitsMode !== saved.fruitsMode) {
      invalidateQuickLdStateCache();
      const modeText = saved.fruitsMode === 'ldplayer' ? 'LDPlayer 앱' : '사업자 크롬 웹';
      emitUiLog(`[설정 저장] 후르츠패밀리 업로드 모드가 「${modeText}」으로 변경되었습니다.`);
    } else {
      emitUiLog('[설정 저장] 연결 설정이 저장되었습니다. 서버 연동 상태를 확인합니다...');
    }
    const state = await triggerImmediateHeartbeat();
    return { ok: true, config: saved, state };
  });

  ipcMain.handle('helper:getState', async () => {
    return getRuntimeState();
  });

  ipcMain.handle(
    'helper:openSession',
    async (
      _event,
      market: 'bunjang' | 'joongna' | 'fruits' | 'charan',
      options?: { fruitsMode?: 'web' | 'ldplayer' }
    ) => {
      const label = MARKET_KO_NAMES[market] || market;
      const effectiveFruitsMode: 'web' | 'ldplayer' =
        options?.fruitsMode === 'ldplayer'
          ? 'ldplayer'
          : options?.fruitsMode === 'web'
            ? 'web'
            : loadHelperConfig().fruitsMode || 'web';

      try {
        if (market === 'fruits' && effectiveFruitsMode === 'ldplayer') {
          emitUiLog('[후르츠패밀리] LDPlayer 에뮬레이터 실행 및 ADB 연결 상태를 점검합니다...');
          await openMarketLoginSession('fruits', (m) => emitUiLog(m), 'ldplayer');
          invalidateQuickLdStateCache();
          const state = await triggerImmediateHeartbeat();
          emitUiLog(
            '[후르츠패밀리] LDPlayer 부팅 및 ADB 연결 확인이 완료되었습니다. LDPlayer 내 후르츠패밀리 앱 로그인 상태를 확인해주세요.'
          );
          return { ok: true, state };
        }

        if (market === 'charan') {
          emitUiLog(`[${label}] LDPlayer 에뮬레이터 실행 및 ADB 연결 상태를 점검합니다...`);
        } else {
          emitUiLog(`[${label}] 독립 프로필 크롬 창을 열고 로그인 세션을 점검합니다...`);
        }
        await openMarketLoginSession(market, (m) => emitUiLog(m), effectiveFruitsMode);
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
    }
  );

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
    createSystemTray();
    createMainWindow();
    startAgentPollingLoop();

    app.on('activate', () => {
      showAndFocusMainWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    stopAgentPollingLoop();
    void cancelAllActiveUploads();
    if (tray) {
      try {
        tray.destroy();
      } catch {}
      tray = null;
    }
  });

  app.on('window-all-closed', () => {
    // 시스템 트레이 백그라운드 상주 유지: 명시적 완전 종료(isQuitting) 시에만 앱을 종료합니다.
    if (isQuitting && process.platform !== 'darwin') {
      app.quit();
    }
  });
}
