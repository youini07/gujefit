import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * [.agents/plugins/gujefit-harness/hooks/ui-stop-gate.mjs]
 * Antigravity `Stop` 라이프사이클 자동 UI 클린 게이트
 *
 * 동작 원리:
 * 1) 계획 수립(/plan) 단계나 백엔드 단독 작업에서는 15ms 내 `{}`를 반환하여 전혀 간섭하지 않습니다.
 * 2) 에이전트가 `src/` 하위 UI 파일(.tsx, .css)을 수정한 턴을 종료(`NO_TOOL_CALL`)하려 할 때,
 *    마지막 `npm run check:ui` 스탬프 이후 변경된 UI 파일이 있으면 즉시 `check_ui_hygiene.mjs`를 실행합니다.
 * 3) UI 규칙 위반이 있거나 아직 UI 가디언 검수 스탬프가 찍히지 않았다면 `{"decision": "continue", "reason": "..."}`를 반환하여
 *    완료 보고 전에 에이전트가 스스로 지저분한 UI를 정돈하도록 강제합니다.
 * 4) `continuationActive === true`일 때는 무한 루프 방지를 위해 즉시 통과시킵니다.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// .agents/plugins/gujefit-harness/hooks -> 4단계 상위가 워크스페이스 루트
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const SRC_DIR = path.join(REPO_ROOT, 'src');
const STAMP_FILE = path.join(REPO_ROOT, '.agents', '.cache', 'last_ui_audit.json');
const CHECK_SCRIPT = path.join(REPO_ROOT, 'scripts', 'check_ui_hygiene.mjs');

function walkUiFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkUiFiles(full, out);
    } else if (/\.(tsx|css)$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function readStdinText() {
  try {
    return fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return '';
  }
}

function main() {
  const raw = readStdinText();
  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = {};
  }

  // 이미 Stop 훅에 의해 연장된 턴이거나, 정상 종료가 아닌 경우(취소/에러 등) 즉시 통과
  if (payload.continuationActive === true) {
    process.stdout.write('{}\n');
    return;
  }
  if (payload.terminationReason && payload.terminationReason !== 'NO_TOOL_CALL') {
    process.stdout.write('{}\n');
    return;
  }
  if (!fs.existsSync(SRC_DIR) || !fs.existsSync(CHECK_SCRIPT)) {
    process.stdout.write('{}\n');
    return;
  }

  let stampFiles = null;
  if (fs.existsSync(STAMP_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STAMP_FILE, 'utf8').replace(/^\uFEFF/, ''));
      stampFiles = parsed?.files || null;
    } catch {
      stampFiles = null;
    }
  }

  // 스탬프가 아직 한 번도 없다면(최초 설치 직후) 차단하지 않음
  if (!stampFiles) {
    process.stdout.write('{}\n');
    return;
  }

  const uiFiles = walkUiFiles(SRC_DIR);
  const unauditedChanges = [];

  for (const abs of uiFiles) {
    const rel = path.relative(REPO_ROOT, abs).replace(/\\/g, '/');
    const stat = fs.statSync(abs);
    const sig = `${Math.floor(stat.mtimeMs)}_${stat.size}`;
    if (stampFiles[rel] !== sig) {
      unauditedChanges.push(rel);
    }
  }

  // 프론트엔드 UI 파일이 직전 검수 이후 하나도 바뀌지 않았다면(/plan 단계 또는 서버 단독 작업) 0ms 통과!
  if (unauditedChanges.length === 0) {
    process.stdout.write('{}\n');
    return;
  }

  // 변경된 UI 파일이 있으므로 정적 위생 스캐너(스탬프 미갱신 모드)로 위반 여부 확인
  let checkResult = { ok: true, errors: [], warnings: [] };
  try {
    const out = execFileSync(process.execPath, [CHECK_SCRIPT, '--no-stamp', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 10000,
    });
    checkResult = JSON.parse(out.trim());
  } catch (err) {
    const stdoutStr = String(err?.stdout || '').trim();
    if (stdoutStr) {
      try {
        checkResult = JSON.parse(stdoutStr);
      } catch {
        checkResult = { ok: false, errors: [stdoutStr], warnings: [] };
      }
    } else {
      checkResult = { ok: false, errors: ['UI 위생 스크립트 실행 중 오류가 발생했습니다.'], warnings: [] };
    }
  }

  const changedPreview = unauditedChanges.slice(0, 5).join(', ');
  if (!checkResult.ok && checkResult.errors?.length > 0) {
    const errSummary = checkResult.errors.slice(0, 4).join(' | ');
    process.stdout.write(
      JSON.stringify({
        decision: 'continue',
        reason: `[구제핏 UI/UX 클린 게이트 차단] 수정된 화면(${changedPreview})에서 UI 규칙 위반이 감지되었습니다: ${errSummary}. 완료 보고 전에 gujefit-uiux-guardian 기준으로 즉시 수정하고 \`npm run check:ui\`를 통과시키세요.`,
      }) + '\n'
    );
    return;
  }

  process.stdout.write(
    JSON.stringify({
      decision: 'continue',
      reason: `[구제핏 UI/UX 자동 검수 요청] 프론트엔드 화면 파일(${changedPreview})이 변경되었습니다. 사용자에게 완료 보고하기 전에 \`gujefit-uiux-guardian\` 기준(버튼 과밀 제거, Primary CTA 단일화, 여백·모바일 정돈)으로 화면이 지저분해지지 않았는지 최종 확인하고 \`npm run check:ui\`를 실행해 검수 스탬프를 갱신하세요.`,
    }) + '\n'
  );
}

main();
