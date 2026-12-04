import {
  DEFAULT_PRODUCT_CODE_SETTINGS,
  type ProductCodeSettings,
  type ProductFolder,
} from './types.js';

/**
 * [shared/productCodeRules.ts]
 * 사장님 맞춤 폴더 구조 기반 자동 관리품번 조합 규칙 (순수 함수 모음)
 *
 * 왜 공유 모듈로 분리했는가:
 * - 서버의 실제 품번 발급과 화면의 "다음 품번 미리보기"가 단 1글자라도 어긋나면
 *   실물 택과 시스템 품번이 달라지는 사고가 나기 때문에, 양쪽이 반드시 같은 함수를 쓰도록 합니다.
 *
 * 규칙 요약:
 * - 품번 = (상위 → 하위 폴더 코드를 구분자로 연결) + 구분자 + (일련번호를 자릿수만큼 0 채움)
 *   예) 12월(12) > 17일(17), 3자리, 구분자 없음 → 1217001
 * - 경로 전체에 폴더 코드가 하나도 없으면 자동 품번을 만들지 않습니다(빈 문자열).
 *   → 코드 없이 '001'만 발급되면 폴더끼리 품번이 겹치기 때문입니다.
 * - 일련번호가 자릿수를 넘으면(3자리에서 1000번째) 자릿수를 자동으로 늘립니다.
 */

export const MAX_FOLDER_DEPTH = 6;
export const MAX_FOLDER_NAME_LENGTH = 40;
export const MAX_FOLDER_CODE_LENGTH = 8;
export const MAX_SERIAL_NUMBER = 99_999;

/** 저장값이 손상되었거나 일부만 있어도 안전한 기본 규칙으로 정규화합니다. */
export function normalizeProductCodeSettings(raw: unknown): ProductCodeSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const digitsNum = Number(obj.serialDigits);
  const serialDigits: ProductCodeSettings['serialDigits'] =
    digitsNum === 4 ? 4 : digitsNum === 5 ? 5 : DEFAULT_PRODUCT_CODE_SETTINGS.serialDigits;
  const sep = String(obj.separator ?? '');
  const separator: ProductCodeSettings['separator'] =
    sep === '-' ? '-' : sep === '_' ? '_' : DEFAULT_PRODUCT_CODE_SETTINGS.separator;
  return { serialDigits, separator };
}

/**
 * 폴더 이름 정리: 앞뒤 공백 제거, 경로 구분 문자(/ \) 제거, 최대 40자
 * - 빈 문자열이 반환되면 호출부에서 저장을 거부해야 합니다.
 */
export function sanitizeFolderName(raw: unknown): string {
  return Array.from(
    String(raw ?? '')
      .replace(/[\\/]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
    .slice(0, MAX_FOLDER_NAME_LENGTH)
    .join('')
    .trim();
}

/**
 * 폴더 코드 정리: 영문 대문자 · 숫자만 허용, 최대 8자
 * - 마켓 상품명 `(No-품번)`과 실물 택에 그대로 찍히므로 특수문자·공백을 막습니다.
 */
export function sanitizeFolderCode(raw: unknown): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, MAX_FOLDER_CODE_LENGTH);
}

/** 시작 번호(일련번호) 정리: 1 ~ 99,999 정수 */
export function sanitizeSerialNumber(raw: unknown, fallback = 1): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, MAX_SERIAL_NUMBER);
}

/**
 * 루트 → 대상 폴더까지의 경로를 반환합니다.
 * - 대상이 없거나(null/삭제됨) 순환 참조가 감지되면 빈 배열을 반환합니다.
 */
export function buildFolderPath(
  folders: ProductFolder[],
  folderId: number | null | undefined
): ProductFolder[] {
  if (folderId === null || folderId === undefined) return [];
  const byId = new Map<number, ProductFolder>();
  for (const f of folders) byId.set(f.id, f);

  const path: ProductFolder[] = [];
  const visited = new Set<number>();
  let cursor = byId.get(Number(folderId));
  while (cursor) {
    if (visited.has(cursor.id)) return [];
    visited.add(cursor.id);
    path.unshift(cursor);
    if (cursor.parentId === null || cursor.parentId === undefined) break;
    cursor = byId.get(cursor.parentId);
  }
  return path;
}

/** 경로의 폴더 코드를 구분자로 연결한 품번 접두어 (코드가 하나도 없으면 '') */
export function buildFolderCodePrefix(
  path: ProductFolder[],
  settings: ProductCodeSettings
): string {
  return path
    .map((f) => sanitizeFolderCode(f.code))
    .filter(Boolean)
    .join(settings.separator);
}

/** 접두어 + 일련번호로 최종 관리품번을 조합합니다. 접두어가 비어 있으면 ''를 반환합니다. */
export function formatAutoProductCode(
  prefix: string,
  serial: number,
  settings: ProductCodeSettings
): string {
  if (!prefix) return '';
  const safeSerial = sanitizeSerialNumber(serial);
  const digits = Math.max(settings.serialDigits, String(safeSerial).length);
  return `${prefix}${settings.separator}${String(safeSerial).padStart(digits, '0')}`;
}

/** 화면 표시용 폴더 경로 문자열 (예: '12월 > 17일', 미분류는 '미분류') */
export function formatFolderPathLabel(
  folders: ProductFolder[],
  folderId: number | null | undefined
): string {
  const path = buildFolderPath(folders, folderId);
  return path.length > 0 ? path.map((f) => f.name).join(' > ') : '미분류';
}

/**
 * 다음 발급 예정 품번 미리보기
 * - takenCodes를 넘기면 이미 존재하는 품번은 건너뛴 실제 발급 예정값을 계산합니다.
 */
export function previewNextProductCode(
  folders: ProductFolder[],
  folderId: number | null | undefined,
  settings: ProductCodeSettings,
  takenCodes?: Set<string>
): { code: string; serial: number } {
  const path = buildFolderPath(folders, folderId);
  const leaf = path[path.length - 1];
  if (!leaf) return { code: '', serial: 0 };
  const prefix = buildFolderCodePrefix(path, settings);
  if (!prefix) return { code: '', serial: 0 };

  let serial = sanitizeSerialNumber(leaf.nextSerial);
  let code = formatAutoProductCode(prefix, serial, settings);
  if (takenCodes) {
    let guard = 0;
    while (takenCodes.has(code.toUpperCase()) && serial < MAX_SERIAL_NUMBER && guard < 10_000) {
      serial += 1;
      guard += 1;
      code = formatAutoProductCode(prefix, serial, settings);
    }
  }
  return { code, serial };
}

/** 폴더 깊이(루트 = 1) */
export function getFolderDepth(folders: ProductFolder[], folderId: number | null | undefined): number {
  return buildFolderPath(folders, folderId).length;
}

/** 대상 폴더와 그 하위 폴더 ID 전체 (삭제·이동 범위 계산용) */
export function collectDescendantFolderIds(folders: ProductFolder[], rootId: number): number[] {
  const childrenByParent = new Map<number, number[]>();
  for (const f of folders) {
    if (f.parentId === null || f.parentId === undefined) continue;
    const list = childrenByParent.get(f.parentId) || [];
    list.push(f.id);
    childrenByParent.set(f.parentId, list);
  }
  const result: number[] = [];
  const stack = [rootId];
  const seen = new Set<number>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    for (const child of childrenByParent.get(id) || []) stack.push(child);
  }
  return result;
}

/**
 * 폴더를 새 상위 폴더 아래로 옮겨도 되는지 검사합니다.
 * - 자기 자신 또는 자기 하위 폴더 안으로 넣는 순환 이동을 막습니다.
 * - 이동 후 가장 깊은 하위 폴더가 MAX_FOLDER_DEPTH를 넘으면 막습니다.
 */
export function validateFolderMove(
  folders: ProductFolder[],
  movingId: number,
  newParentId: number | null
): { ok: true } | { ok: false; error: string } {
  if (newParentId === null) {
    const subtreeDepth = measureSubtreeDepth(folders, movingId);
    return subtreeDepth <= MAX_FOLDER_DEPTH
      ? { ok: true }
      : { ok: false, error: `폴더는 최대 ${MAX_FOLDER_DEPTH}단계까지 만들 수 있습니다.` };
  }
  const descendants = new Set(collectDescendantFolderIds(folders, movingId));
  if (descendants.has(newParentId)) {
    return { ok: false, error: '폴더를 자기 자신 또는 하위 폴더 안으로 옮길 수 없습니다.' };
  }
  const parentDepth = getFolderDepth(folders, newParentId);
  const subtreeDepth = measureSubtreeDepth(folders, movingId);
  if (parentDepth + subtreeDepth > MAX_FOLDER_DEPTH) {
    return { ok: false, error: `폴더는 최대 ${MAX_FOLDER_DEPTH}단계까지 만들 수 있습니다.` };
  }
  return { ok: true };
}

function measureSubtreeDepth(folders: ProductFolder[], rootId: number): number {
  const childrenByParent = new Map<number, number[]>();
  for (const f of folders) {
    if (f.parentId === null || f.parentId === undefined) continue;
    const list = childrenByParent.get(f.parentId) || [];
    list.push(f.id);
    childrenByParent.set(f.parentId, list);
  }
  const walk = (id: number, seen: Set<number>): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    const kids = childrenByParent.get(id) || [];
    let deepest = 0;
    for (const k of kids) deepest = Math.max(deepest, walk(k, seen));
    return 1 + deepest;
  };
  return walk(rootId, new Set());
}
