import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * [scripts/check_ui_hygiene.mjs]
 * 구제핏 (GUJEFIT) Clean Studio UI/UX & Anti-AI-Slop 자동 위생 검사기
 *
 * 기능 추가·수정 때마다 화면이 지저분해지거나 전형적인 'AI Slop'이 섞이는 것을 기계적으로 차단합니다:
 * 1) [AI Slop] JSX 내 장식용 이모지(✨, 🚀, 🤖, 💡, 🕺, ⚡, 🛍️ 등) 도배 차단 (ERROR)
 * 2) [AI Slop] 촌스러운 그라데이션 배경(`bg-gradient-to-*`) 및 컬러 네온 그림자(`shadow-emerald-*`) 차단 (ERROR)
 * 3) [Palette] 브랜드 외 무지개 원색(indigo, purple, violet, pink, orange, blue-600 등) 난립 차단 (ERROR)
 * 4) [DOM Safety] 모달 배경(`fixed inset-0`) `e.target === e.currentTarget` 누락 및 파일 인풋 초기화 순서 역전 차단 (ERROR)
 * 5) [Clutter] 단일 파일 내 Primary CTA(`bg-emerald-600`) 과밀 배치 및 파일 비대화 경고 (WARN)
 * 6) 통과 시 `.agents/.cache/last_ui_audit.json` 스탬프를 기록하여 Stop Hook과 연동
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const CACHE_DIR = path.join(ROOT_DIR, '.agents', '.cache');
const STAMP_FILE = path.join(CACHE_DIR, 'last_ui_audit.json');

const noStamp = process.argv.includes('--no-stamp');
const jsonMode = process.argv.includes('--json');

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

const OFF_PALETTE_REGEX =
  /\b(?:bg|text|border|ring|from|to|via)-(?:indigo|purple|violet|fuchsia|pink|orange|lime|cyan|yellow|blue)-(?:50|[1-9]00)\b/g;

// AI가 UI 버튼·배지·헤더에 습관적으로 붙이는 대표적 장식 이모지 패턴
const AI_SLOP_EMOJI_REGEX =
  /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;

const AI_SLOP_GRADIENT_REGEX = /\bbg-gradient-to-(?:r|l|t|b|tr|tl|br|bl)\b/g;
const AI_SLOP_GLOW_SHADOW_REGEX =
  /\bshadow-(?:emerald|rose|amber|sky|teal|green)-[0-9]{2,3}(?:\/[0-9]+)?\b/g;

const UNSAFE_FILE_RESET_REGEX =
  /[A-Za-z0-9_]+\(\s*e\.target\.files\s*\)[\s\S]{0,140}?e\.target\.value\s*=\s*['"]['"]/g;

function checkSingleFile(absPath) {
  const relPath = path.relative(ROOT_DIR, absPath).replace(/\\/g, '/');
  const content = fs.readFileSync(absPath, 'utf8');
  const lines = content.split(/\r?\n/);
  const errors = [];
  const warnings = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)) continue;
    // 인라인 주석 제거 후 검사
    const codeOnly = line.replace(/\/\/.*$/, '');

    // 1) 비표준 무지개 컬러 검사
    const colorMatches = codeOnly.match(OFF_PALETTE_REGEX);
    if (colorMatches) {
      errors.push(
        `${relPath}:${i + 1} [OFF_PALETTE] 비표준 컬러(${[...new Set(colorMatches)].join(', ')}) 감지. slate/emerald 팔레트로 통일하세요.`
      );
    }

    if (relPath.endsWith('.tsx')) {
      // 2) AI Slop 장식 이모지 검사
      const emojiMatches = codeOnly.match(AI_SLOP_EMOJI_REGEX);
      if (emojiMatches) {
        errors.push(
          `${relPath}:${i + 1} [AI_SLOP_EMOJI] 장식용 이모지(${[...new Set(emojiMatches)].join(' ')}) 감지. 이모지를 제거하고 lucide-react 선형 아이콘 또는 깔끔한 텍스트만 사용하세요.`
        );
      }

      // 3) AI Slop 그라데이션 배너 검사
      if (AI_SLOP_GRADIENT_REGEX.test(codeOnly)) {
        AI_SLOP_GRADIENT_REGEX.lastIndex = 0;
        errors.push(
          `${relPath}:${i + 1} [AI_SLOP_GRADIENT] bg-gradient-to-* 감지. 플랫한 bg-white 또는 bg-slate-50 + border-slate-200 표면으로 정돈하세요.`
        );
      }

      // 4) AI Slop 컬러 글로우 그림자 검사
      const glowMatches = codeOnly.match(AI_SLOP_GLOW_SHADOW_REGEX);
      if (glowMatches) {
        errors.push(
          `${relPath}:${i + 1} [AI_SLOP_GLOW] 컬러 그림자(${[...new Set(glowMatches)].join(', ')}) 감지. 절제된 무채색 shadow-2xs / shadow-xs를 사용하세요.`
        );
      }
    }
  }

  if (relPath.endsWith('.tsx')) {
    // 5) 파일 인풋 초기화 순서 역전 검사
    if (UNSAFE_FILE_RESET_REGEX.test(content)) {
      UNSAFE_FILE_RESET_REGEX.lastIndex = 0;
      errors.push(
        `${relPath} [UNSAFE_FILE_INPUT] <input type="file">에서 Array.from(e.target.files || []) 선복사 전에 e.target.value = ''를 호출하는 패턴이 감지되었습니다.`
      );
    }

    // 6) 모달 백드롭 클릭 버블링 방어 검사 (중괄호 `{ ... }` 내부 화살표 `=>`를 건너뛰며 여는 `<div ...>` 태그 전체 추출)
    const fixedBackdropIdxRegex = /<div\b/g;
    let m;
    while ((m = fixedBackdropIdxRegex.exec(content)) !== null) {
      let pos = m.index + 4;
      let braceDepth = 0;
      while (pos < content.length) {
        const ch = content[pos];
        if (ch === '{') braceDepth++;
        else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
        else if (ch === '>' && braceDepth === 0) break;
        pos++;
      }
      const openTag = content.slice(m.index, pos + 1);
      if (
        /\bfixed\s+inset-0\b/.test(openTag) &&
        openTag.includes('onClick=') &&
        !openTag.includes('e.currentTarget')
      ) {
        const lineNo = content.slice(0, m.index).split(/\r?\n/).length;
        errors.push(
          `${relPath}:${lineNo} [UNSAFE_MODAL_BACKDROP] 모달 배경(fixed inset-0)의 onClick에 \`e.target === e.currentTarget\` 가드가 없습니다.`
        );
      }
    }

    // 7) 솔리드 Primary CTA 과밀 경고
    const primaryBtnMatches =
      content.match(/<(?:button|label|a)\b[^>]*\bbg-emerald-600\b[^>]*>/gs) || [];
    if (primaryBtnMatches.length >= 4) {
      warnings.push(
        `${relPath} — 진한 초록색 메인 버튼(bg-emerald-600)이 ${primaryBtnMatches.length}개 있습니다. 보조 액션은 아웃라인(border-slate-300) 또는 다크(bg-slate-900)로 낮추세요.`
      );
    }

    // 8) 파일 비대화 경고
    if (lines.length > 980) {
      warnings.push(
        `${relPath} — 파일 길이가 ${lines.length}줄입니다. 하위 컴포넌트로 분리를 권장합니다.`
      );
    }
  }

  const stat = fs.statSync(absPath);
  return {
    relPath,
    sig: `${Math.floor(stat.mtimeMs)}_${stat.size}`,
    errors,
    warnings,
  };
}

const files = walkUiFiles(SRC_DIR);
const allErrors = [];
const allWarnings = [];
const fileSignatures = {};

for (const f of files) {
  const res = checkSingleFile(f);
  fileSignatures[res.relPath] = res.sig;
  allErrors.push(...res.errors);
  allWarnings.push(...res.warnings);
}

if (allErrors.length === 0 && !noStamp) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(
    STAMP_FILE,
    JSON.stringify(
      {
        auditedAt: new Date().toISOString(),
        files: fileSignatures,
      },
      null,
      2
    ),
    'utf8'
  );
}

if (jsonMode) {
  console.log(
    JSON.stringify({
      ok: allErrors.length === 0,
      scannedCount: files.length,
      errors: allErrors,
      warnings: allWarnings,
    })
  );
  process.exit(allErrors.length === 0 ? 0 : 1);
}

if (allErrors.length > 0) {
  console.error(
    `\n[GUJEFIT UI Hygiene] 총 ${allErrors.length}건의 AI Slop / UI 규칙 위반이 발견되었습니다:`
  );
  for (const e of allErrors) {
    console.error(`  - ${e}`);
  }
  if (allWarnings.length > 0) {
    console.warn(`\n[UI 정돈 권고 (${allWarnings.length}건)]:`);
    for (const w of allWarnings) {
      console.warn(`  - ${w}`);
    }
  }
  process.exit(1);
}

console.log(
  `[GUJEFIT UI Hygiene] PASS — 프론트엔드 ${files.length}개 파일 검수 통과 (위반 0건, 권고 ${allWarnings.length}건)`
);
for (const w of allWarnings) {
  console.log(`  * 권고: ${w}`);
}
