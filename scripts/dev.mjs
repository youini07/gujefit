import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import http from 'node:http';

/**
 * [scripts/dev.mjs]
 * Windows 한글 경로(OneDrive 바탕 화면) 및 Node v24 환경에서
 * cmd.exe 인용부호 깨짐이나 프록시 경쟁 상태(ECONNREFUSED) 없이
 * 1) 백엔드 TS 컴파일 -> 2) Express 서버(4000) 기동 확인 -> 3) Vite 웹 서버(5173) 기동 확인 -> 4) 브라우저 오픈을
 * 순차 보장하는 순수 Node 개발자모드 오케스트레이터입니다.
 */

const rootDir = process.cwd();
const nodeBin = process.execPath;
const tscCli = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
const viteCli = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');
const shouldOpenBrowser = process.argv.includes('--open');

function waitHttpReady(url, timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve(true);
        } else if (Date.now() - start > timeoutMs) {
          reject(new Error(`Timeout waiting for ${url}`));
        } else {
          setTimeout(check, 250);
        }
      });
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Timeout waiting for ${url}`));
        } else {
          setTimeout(check, 250);
        }
      });
      req.setTimeout(1500, () => {
        req.destroy();
      });
    };
    check();
  });
}

console.log('🔨 [1/3] 구제핏 백엔드 서버 TypeScript 빌드 점검 중...');
const initialCompile = spawnSync(nodeBin, [tscCli, '-p', 'tsconfig.server.json'], {
  cwd: rootDir,
  stdio: 'inherit',
});
if (initialCompile.status !== 0) {
  console.error('❌ 백엔드 컴파일 오류가 발생했습니다.');
  process.exit(1);
}

const children = [];
function cleanupAndExit(code = 0) {
  for (const child of children) {
    try {
      child.kill();
    } catch {}
  }
  process.exit(code);
}
process.on('SIGINT', () => cleanupAndExit(0));
process.on('SIGTERM', () => cleanupAndExit(0));

// 백그라운드 TS 변경 감시 컴파일러
const tscWatch = spawn(
  nodeBin,
  [tscCli, '-w', '-p', 'tsconfig.server.json', '--preserveWatchOutput'],
  { cwd: rootDir, stdio: 'ignore' }
);
children.push(tscWatch);

console.log('🚀 [2/3] 구제핏 API 서버(포트 4000) 시작 중...');
const serverEntry = path.join(rootDir, 'dist-server', 'server', 'src', 'index.js');
const serverProc = spawn(nodeBin, ['--watch', serverEntry], {
  cwd: rootDir,
  stdio: 'inherit',
});
children.push(serverProc);

await waitHttpReady('http://127.0.0.1:4000/api/health', 15000);

console.log('🌐 [3/3] 구제핏 웹 스튜디오(포트 5173) 시작 중...');
const viteProc = spawn(nodeBin, [viteCli, '--host'], {
  cwd: rootDir,
  stdio: 'inherit',
});
children.push(viteProc);

await waitHttpReady('http://127.0.0.1:5173/', 15000);
console.log('\n✅ 구제핏 개발자모드가 완벽하게 준비되었습니다! -> http://localhost:5173\n');

if (shouldOpenBrowser && process.platform === 'win32') {
  spawn('cmd.exe', ['/c', 'start', '', 'http://localhost:5173'], {
    detached: true,
    stdio: 'ignore',
  }).unref();
}
