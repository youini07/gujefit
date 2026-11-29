/**
 * [pc-helper/src/ldplayerOrchestrator.ts]
 * 후르츠패밀리(fruitsRunner.ts)와 차란(charanRunner.ts)이 공통으로 사용하는
 * LDPlayer 부팅 · 무애니메이션 튜닝 · Watchdog 타임아웃 · Gemini Vision 자가 치유 오케스트레이터
 */

import { spawn, execSync, ChildProcessWithoutNullStreams } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import { app, BrowserWindow, Notification } from 'electron';
import { GoogleGenerativeAI, HarmCategory, HarmBlockThreshold } from '@google/generative-ai';

export type LdRunnerChannel = 'fruits' | 'charan';

interface LdBinaryPaths {
  ldConsole: string;
  adbPath: string;
  installed: boolean;
}

interface VisionAssistRequestPayload {
  id: string;
  imagePath: string;
  responsePath: string;
  appPkg: string;
  appLabel: string;
  goal: string;
  width: number;
  height: number;
}

interface VisionAssistResult {
  screenType: 'POPUP' | 'APP_UPDATE' | 'LOGIN_REQUIRED' | 'NORMAL' | 'UNKNOWN';
  action: 'TAP' | 'BACK' | 'NONE';
  x?: number;
  y?: number;
  reason: string;
}

export interface RunPythonWatchdogOptions {
  channel: LdRunnerChannel;
  scriptName: string;
  args?: string[];
  stdinPayload?: Record<string, unknown>;
  ldIndex?: number;
  timeoutMs?: number;
  parseMode: 'RESULT_JSON_LINE' | 'RESULT_BLOCK';
  onLog?: (msg: string) => void;
}

const activeProcesses = new Map<LdRunnerChannel, ChildProcessWithoutNullStreams>();
const tunedAdbPorts = new Set<number>();
let cachedBinaryPaths: LdBinaryPaths | null = null;
let cachedQuickLdState: {
  at: number;
  installed: boolean;
  running: boolean;
  status: 'ready' | 'ldplayer_off' | 'unknown';
} | null = null;

function broadcastMarketLog(message: string, customLogger?: (msg: string) => void): void {
  const clean = String(message || '').trim();
  if (!clean) return;
  if (customLogger) {
    try {
      customLogger(clean);
      return;
    } catch {}
  }
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('helper:log', clean);
      }
    }
  } catch {}
}

function showDesktopAlertNotification(title: string, body: string): void {
  try {
    if (Notification.isSupported()) {
      const notif = new Notification({ title, body });
      notif.show();
    }
  } catch {}
}

export function resolveLDPlayerPaths(): LdBinaryPaths {
  if (cachedBinaryPaths && cachedBinaryPaths.installed && fs.existsSync(cachedBinaryPaths.adbPath)) {
    return cachedBinaryPaths;
  }

  const candidateDirs: string[] = [
    'C:\\LDPlayer\\LDPlayer9',
    'D:\\LDPlayer\\LDPlayer9',
    'E:\\LDPlayer\\LDPlayer9',
    'C:\\XuanZhi\\LDPlayer9',
    'D:\\XuanZhi\\LDPlayer9',
    'C:\\LDPlayer\\LDPlayer4.0',
    'C:\\LDPlayer\\LDPlayer',
    'D:\\LDPlayer\\LDPlayer',
  ];

  if (process.platform === 'win32') {
    const regKeys = [
      'HKCU\\Software\\XuanZhi\\LDPlayer9',
      'HKLM\\SOFTWARE\\XuanZhi\\LDPlayer9',
      'HKCU\\Software\\leidian\\ldplayer9',
      'HKCU\\Software\\XuanZhi\\LDPlayer',
    ];
    for (const rk of regKeys) {
      try {
        const regOut = execSync(`reg query "${rk}" /v InstallDir`, {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 2000,
        });
        const match = regOut.match(/InstallDir\s+REG_SZ\s+(.+)/i);
        if (match && match[1]) {
          candidateDirs.unshift(match[1].trim());
        }
      } catch {}
    }
  }

  for (const dir of candidateDirs) {
    const ldConsole = path.join(dir, 'ldconsole.exe');
    const adbPath = path.join(dir, 'adb.exe');
    if (fs.existsSync(ldConsole) && fs.existsSync(adbPath)) {
      cachedBinaryPaths = { ldConsole, adbPath, installed: true };
      return cachedBinaryPaths;
    }
  }

  return {
    ldConsole: 'C:\\LDPlayer\\LDPlayer9\\ldconsole.exe',
    adbPath: 'C:\\LDPlayer\\LDPlayer9\\adb.exe',
    installed: false,
  };
}

export function invalidateQuickLdStateCache(): void {
  cachedQuickLdState = null;
}

/**
 * 하트비트 보고용 비침습 LDPlayer 설치/구동 상태 조회 (12초 캐시로 메인 프로세스 블로킹 방지)
 */
export function getQuickLdPlayerState(ldIndex: number = 0): {
  installed: boolean;
  running: boolean;
  status: 'ready' | 'ldplayer_off' | 'unknown';
} {
  if (cachedQuickLdState && Date.now() - cachedQuickLdState.at < 12000) {
    return {
      installed: cachedQuickLdState.installed,
      running: cachedQuickLdState.running,
      status: cachedQuickLdState.status,
    };
  }

  const { ldConsole, adbPath, installed } = resolveLDPlayerPaths();
  if (!installed) {
    cachedQuickLdState = { at: Date.now(), installed: false, running: false, status: 'ldplayer_off' };
    return { installed: false, running: false, status: 'ldplayer_off' };
  }

  let running = false;
  try {
    const out = execSync(`"${ldConsole}" isrunning --index ${ldIndex}`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1500,
    }).trim();
    if (out === 'running') {
      running = true;
    }
  } catch {}

  if (!running) {
    const port = 5555 + ldIndex * 2;
    try {
      const devOut = execSync(`"${adbPath}" devices`, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 1500,
      });
      if (new RegExp(`(127\\.0\\.0\\.1:${port}|emulator-${port - 1})\\s+device`).test(devOut)) {
        running = true;
      }
    } catch {}
  }

  const status: 'ready' | 'ldplayer_off' = running ? 'ready' : 'ldplayer_off';
  cachedQuickLdState = { at: Date.now(), installed: true, running, status };
  return { installed: true, running, status };
}

/**
 * 패키징 배포판(process.resourcesPath/python/dist/main.exe)과
 * 로컬 개발 환경(__dirname/../resources/python/dist/main.exe) 양쪽 모두에서
 * PyInstaller 실행 파일(main.exe)을 1순위로 탐색합니다.
 */
export function getPythonCommand(scriptName: string): { cmd: string; args: string[]; cwd: string } {
  const packagedExe = app.isPackaged
    ? path.join(process.resourcesPath, 'python', 'dist', 'main.exe')
    : '';
  const devExe = path.join(__dirname, '..', 'resources', 'python', 'dist', 'main.exe');

  if (packagedExe && fs.existsSync(packagedExe)) {
    return { cmd: packagedExe, args: [scriptName], cwd: path.dirname(packagedExe) };
  }
  if (fs.existsSync(devExe)) {
    return { cmd: devExe, args: [scriptName], cwd: path.dirname(devExe) };
  }

  const devPyDir = app.isPackaged
    ? path.join(process.resourcesPath, 'python')
    : path.join(__dirname, '..', 'resources', 'python');
  const pythonExecutable = process.platform === 'win32' ? 'py' : 'python';
  return { cmd: pythonExecutable, args: [path.join(devPyDir, scriptName)], cwd: devPyDir };
}

export function cancelActiveLdProcess(channel: LdRunnerChannel): void {
  const proc = activeProcesses.get(channel);
  if (!proc) return;
  killProcessTreeSafely(proc);
  activeProcesses.delete(channel);
}

function killProcessTreeSafely(proc: ChildProcessWithoutNullStreams): void {
  try {
    if (process.platform === 'win32' && proc.pid) {
      try {
        execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: 'ignore', timeout: 5000 });
      } catch {}
    }
    proc.kill('SIGKILL');
  } catch {}
}

function resolveLocalGeminiApiKey(): string {
  try {
    const cfgPath = path.join(app.getPath('userData'), 'helper_config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8') || '{}');
      const key = String(parsed.geminiApiKey || '').trim();
      if (key && key.startsWith('AIza')) {
        return key;
      }
    }
  } catch {}
  return '';
}

async function handleVisionAssistRequest(req: VisionAssistRequestPayload): Promise<void> {
  const writeSafeResponse = (resObj: VisionAssistResult) => {
    try {
      fs.writeFileSync(req.responsePath, JSON.stringify(resObj), 'utf-8');
    } catch {}
  };

  if (!req.imagePath || !fs.existsSync(req.imagePath)) {
    writeSafeResponse({ screenType: 'UNKNOWN', action: 'NONE', reason: '스크린샷 파일 없음' });
    return;
  }

  const apiKey = resolveLocalGeminiApiKey();
  if (!apiKey) {
    writeSafeResponse({ screenType: 'UNKNOWN', action: 'NONE', reason: '로컬 Gemini API 키 미설정' });
    return;
  }

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: 'gemini-2.5-flash',
      safetySettings: [
        { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE },
      ],
    });

    const imgBase64 = fs.readFileSync(req.imagePath).toString('base64');
    const prompt = `당신은 안드로이드 앱 UI 자동화 복구 전문가입니다.
현재 대상 앱: ${req.appLabel} (${req.appPkg})
화면 해상도: 가로 ${req.width}px x 세로 ${req.height}px
현재 목표 단계: ${req.goal}

첨부된 스크린샷을 보고 현재 화면이 왜 막혀 있는지 판별하여 순수 JSON으로만 응답하세요 (마크다운 백틱 금지).
절대 이벤트 배너의 본문을 누르지 말고, 팝업이라면 반드시 '닫기(X)', '오늘 그만 보기', '나중에' 버튼의 정확한 픽셀 중심 좌표(x, y)를 반환하세요.

응답 JSON 스키마:
{
  "screenType": "POPUP" | "APP_UPDATE" | "LOGIN_REQUIRED" | "NORMAL" | "UNKNOWN",
  "action": "TAP" | "BACK" | "NONE",
  "x": 숫자(정수 픽셀 X좌표, TAP일 때만),
  "y": 숫자(정수 픽셀 Y좌표, TAP일 때만),
  "reason": "판단 근거 한 줄 요약"
}`;

    const result = await model.generateContent([
      prompt,
      { inlineData: { data: imgBase64, mimeType: 'image/png' } },
    ]);
    const rawText = result.response.text().replace(/```json/gi, '').replace(/```/g, '').trim();
    const parsed = JSON.parse(rawText) as VisionAssistResult;
    writeSafeResponse({
      screenType: parsed.screenType || 'UNKNOWN',
      action: parsed.action || 'NONE',
      x: typeof parsed.x === 'number' ? Math.round(parsed.x) : 0,
      y: typeof parsed.y === 'number' ? Math.round(parsed.y) : 0,
      reason: String(parsed.reason || ''),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    writeSafeResponse({ screenType: 'UNKNOWN', action: 'NONE', reason: msg.slice(0, 80) });
  }
}

export async function ensureLDPlayerRunning(
  ldIndex: number = 0,
  onLog?: (msg: string) => void
): Promise<void> {
  const { ldConsole, adbPath, installed } = resolveLDPlayerPaths();
  if (!installed) {
    throw new Error('PC에서 LDPlayer 9 설치 경로를 찾을 수 없습니다. 차란/후르츠 앱 모드를 사용하려면 LDPlayer 9를 설치해주세요.');
  }

  const port = 5555 + ldIndex * 2;
  let newlyLaunched = false;

  let alreadyBootedViaAdb = false;
  if (fs.existsSync(adbPath)) {
    try {
      execSync(`"${adbPath}" connect 127.0.0.1:${port}`, { encoding: 'utf8', timeout: 2500 });
      const quickBoot = execSync(
        `"${adbPath}" -s 127.0.0.1:${port} shell getprop sys.boot_completed`,
        { encoding: 'utf8', timeout: 2500 }
      ).trim();
      if (quickBoot === '1') {
        alreadyBootedViaAdb = true;
      }
    } catch {
      alreadyBootedViaAdb = false;
    }
  }

  if (!alreadyBootedViaAdb) {
    try {
      if (fs.existsSync(ldConsole)) {
        const status = execSync(`"${ldConsole}" isrunning --index ${ldIndex}`, {
          encoding: 'utf8',
          timeout: 5000,
        }).trim();
        if (status !== 'running') {
          broadcastMarketLog(`[LDPlayer] 에뮬레이터(index ${ldIndex}) 자동 부팅을 시작합니다...`, onLog);
          execSync(`"${ldConsole}" launch --index ${ldIndex}`, { timeout: 10000 });
          newlyLaunched = true;
          tunedAdbPorts.delete(port);
        }
      }
    } catch (e) {
      console.error('[LDPlayer] Auto-launch 확인 중 경고:', e);
    }
  }

  const maxAttempts = 32;
  let consecutiveFailures = 0;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      if (fs.existsSync(adbPath)) {
        execSync(`"${adbPath}" connect 127.0.0.1:${port}`, { encoding: 'utf8', timeout: 5000 });
        const devicesOut = execSync(`"${adbPath}" devices`, { encoding: 'utf8', timeout: 5000 });
        const isOffline = new RegExp(`127\\.0\\.0\\.1:${port}\\s+offline`).test(devicesOut);
        if (isOffline || consecutiveFailures >= 2) {
          try {
            execSync(`"${adbPath}" disconnect 127.0.0.1:${port}`, { encoding: 'utf8', timeout: 5000 });
          } catch {}
          execSync(`"${adbPath}" connect 127.0.0.1:${port}`, { encoding: 'utf8', timeout: 5000 });
          consecutiveFailures = 0;
        }

        const bootStatus = execSync(
          `"${adbPath}" -s 127.0.0.1:${port} shell getprop sys.boot_completed`,
          { encoding: 'utf8', timeout: 5000 }
        ).trim();

        if (bootStatus === '1') {
          if (newlyLaunched) {
            for (let m = 0; m < 6; m++) {
              try {
                const queryOut = execSync(
                  `"${adbPath}" -s 127.0.0.1:${port} shell "timeout 3 content query --uri content://media/external/images/media --projection _id 2>&1"`,
                  { encoding: 'utf8', timeout: 5000 }
                );
                if (/Error while accessing provider|Could not find provider|Exception/i.test(queryOut)) {
                  throw new Error(queryOut.trim());
                }
                break;
              } catch {
                await new Promise((r) => setTimeout(r, 2000));
              }
            }
          }

          if (!tunedAdbPorts.has(port)) {
            try {
              execSync(
                `"${adbPath}" -s 127.0.0.1:${port} shell "settings put global window_animation_scale 0.0; settings put global transition_animation_scale 0.0; settings put global animator_duration_scale 1.0"`,
                { encoding: 'utf8', timeout: 5000 }
              );
              tunedAdbPorts.add(port);
            } catch {}
          }
          invalidateQuickLdStateCache();
          return;
        }
        consecutiveFailures++;
      }
    } catch {
      consecutiveFailures++;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }

  invalidateQuickLdStateCache();
  throw new Error(`LDPlayer 부팅 또는 ADB 연결에 실패했습니다 (포트 ${port}). LDPlayer 실행 상태를 확인해주세요.`);
}

export async function runPythonScriptWithWatchdog(opts: RunPythonWatchdogOptions): Promise<any> {
  const ldIndex = opts.ldIndex ?? 0;
  try {
    await ensureLDPlayerRunning(ldIndex, opts.onLog);
  } catch (bootErr: unknown) {
    const msg = bootErr instanceof Error ? bootErr.message : String(bootErr);
    return { success: false, error: msg };
  }

  return new Promise((resolve) => {
    let pyCmd: { cmd: string; args: string[]; cwd: string };
    try {
      pyCmd = getPythonCommand(opts.scriptName);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return resolve({ success: false, error: msg });
    }

    const fullArgs = [...pyCmd.args, ...(opts.args || [])];
    const proc = spawn(pyCmd.cmd, fullArgs, {
      cwd: pyCmd.cwd,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
    });
    activeProcesses.set(opts.channel, proc);

    let settled = false;
    let timedOut = false;
    let outputData = '';
    let lineBuffer = '';
    let watchdogTimer: NodeJS.Timeout | null = null;
    const baseTimeoutMs = opts.timeoutMs ?? 210_000;
    let currentDeadlineTs = Date.now() + baseTimeoutMs;
    const trackedVisionTempPaths = new Set<string>();

    const cleanupTrackedVisionFiles = () => {
      for (const fp of trackedVisionTempPaths) {
        try {
          fs.rmSync(fp, { force: true });
        } catch {}
      }
      trackedVisionTempPaths.clear();
    };

    const finishOnce = (resultObj: any) => {
      if (settled) return;
      settled = true;
      if (watchdogTimer) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
      if (activeProcesses.get(opts.channel) === proc) {
        activeProcesses.delete(opts.channel);
      }
      cleanupTrackedVisionFiles();

      if (resultObj && !resultObj.success && typeof resultObj.error === 'string') {
        if (resultObj.error.includes('PLAYSTORE_LOGIN_REQUIRED:')) {
          const cleanErr = resultObj.error.replace('PLAYSTORE_LOGIN_REQUIRED:', '').trim();
          resultObj.error = cleanErr;
          resultObj.playstoreLoginRequired = true;
          showDesktopAlertNotification('LDPlayer 플레이스토어 로그인 필요', cleanErr);
        }
      }
      resolve(resultObj);
    };

    const armWatchdog = (ms: number) => {
      if (watchdogTimer) clearTimeout(watchdogTimer);
      currentDeadlineTs = Date.now() + ms;
      watchdogTimer = setTimeout(() => {
        timedOut = true;
        killProcessTreeSafely(proc);
        finishOnce({
          success: false,
          timedOut: true,
          error: `LDPlayer 앱 응답 지연(제한시간 ${Math.round(ms / 1000)}초 초과)으로 작업을 안전 종료했습니다.`,
        });
      }, ms);
    };

    armWatchdog(baseTimeoutMs);

    const processStdoutLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;

      if (line.startsWith('EVENT:EXTEND_TIMEOUT:')) {
        const extraSec = parseInt(line.slice('EVENT:EXTEND_TIMEOUT:'.length).trim(), 10);
        if (!isNaN(extraSec) && extraSec > 0) {
          const remainingMs = Math.max(baseTimeoutMs, currentDeadlineTs - Date.now());
          const nextTimeoutMs = Math.min(600_000, remainingMs + extraSec * 1000);
          armWatchdog(nextTimeoutMs);
        }
        return;
      }

      if (line.startsWith('EVENT:USER_LOG:')) {
        const userMsg = line.slice('EVENT:USER_LOG:'.length).trim();
        if (userMsg) {
          broadcastMarketLog(userMsg, opts.onLog);
        }
        return;
      }

      if (line.startsWith('VISION_ASSIST_REQ:')) {
        const jsonPart = line.slice('VISION_ASSIST_REQ:'.length).trim();
        try {
          const parsedReq = JSON.parse(jsonPart) as VisionAssistRequestPayload;
          if (parsedReq.imagePath) trackedVisionTempPaths.add(parsedReq.imagePath);
          if (parsedReq.responsePath) trackedVisionTempPaths.add(parsedReq.responsePath);
          void handleVisionAssistRequest(parsedReq).finally(() => {
            if (settled) cleanupTrackedVisionFiles();
          });
        } catch {}
      }
    };

    proc.stdout.on('data', (data: Buffer) => {
      const text = data.toString('utf8');
      outputData += text;
      lineBuffer += text;
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() || '';
      for (const ln of lines) {
        processStdoutLine(ln);
      }
    });

    proc.stderr.on('data', (data: Buffer) => {
      console.error(`[${opts.channel} Python Error] ${data.toString('utf8')}`);
    });

    proc.on('close', (code: number | null) => {
      if (lineBuffer.trim()) {
        processStdoutLine(lineBuffer);
        lineBuffer = '';
      }
      if (timedOut || settled) return;

      if (opts.parseMode === 'RESULT_JSON_LINE') {
        const matches = [...outputData.matchAll(/RESULT_JSON:(.*)/g)];
        const lastMatch = matches.length > 0 ? matches[matches.length - 1] : null;
        if (lastMatch && lastMatch[1]) {
          try {
            return finishOnce(JSON.parse(lastMatch[1].trim()));
          } catch {}
        }
      } else {
        const blockMatch = outputData.match(/###RESULT_START###\s*(\{[\s\S]*?\})\s*###RESULT_END###/);
        if (blockMatch && blockMatch[1]) {
          try {
            return finishOnce(JSON.parse(blockMatch[1]));
          } catch {}
        }
        const fallbackMatches = [...outputData.matchAll(/RESULT_JSON:(.*)/g)];
        const lastFallback = fallbackMatches.length > 0 ? fallbackMatches[fallbackMatches.length - 1] : null;
        if (lastFallback && lastFallback[1]) {
          try {
            return finishOnce(JSON.parse(lastFallback[1].trim()));
          } catch {}
        }
      }

      if (code !== 0) {
        return finishOnce({
          success: false,
          error: `LDPlayer 자동화 프로세스가 종료되었습니다 (코드 ${code}).`,
        });
      }

      return finishOnce({
        success: false,
        error: 'LDPlayer 자동화 스크립트에서 결과(RESULT_JSON)를 수신하지 못했습니다.',
      });
    });

    proc.on('error', (err: Error) => {
      finishOnce({
        success: false,
        error: `LDPlayer 자동화 실행 파일 구동 실패: ${err.message}`,
      });
    });

    if (opts.stdinPayload) {
      try {
        proc.stdin.write(
          JSON.stringify({
            ...opts.stdinPayload,
            ldPort: 5555 + ldIndex * 2,
          })
        );
      } catch {}
    }
    try {
      proc.stdin.end();
    } catch {}
  });
}
