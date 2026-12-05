/**
 * [server/src/services/image/zipStore.ts]
 * 외부 npm 패키지 없이 순수 TypeScript + Node Buffer로 구현한 PKZIP 2.0 STORE(무압축) ZIP 생성기
 *
 * 왜 STORE(compression method = 0) 방식을 사용하는가:
 * - JPEG/PNG/WebP 상품 이미지는 이미 압축된 바이너리라 DEFLATE 재압축 이득이 거의 없고 CPU만 소모합니다.
 * - STORE 방식은 화질 손실 0%(원본 바이트 100% 보존)와 수 ms 수준의 초고속 생성을 보장하며,
 *   Windows 탐색기 · macOS Finder · Android 내파일 · iOS 파일 앱에서 표준 호환됩니다.
 */

export interface ZipStoreEntry {
  name: string;
  data: Buffer;
}

const SIG_LOCAL_FILE_HEADER = 0x04034b50;
const SIG_CENTRAL_DIR_HEADER = 0x02014b50;
const SIG_END_OF_CENTRAL_DIR = 0x06054b50;
const ZIP_VERSION_20 = 20;
const FLAG_UTF8_FILENAME = 0x0800;
const METHOD_STORE = 0;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

// 모든 Node.js 버전에서 동일하게 동작하도록 IEEE 802.3 CRC-32 조회 테이블을 사전 생성합니다.
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let bit = 0; bit < 8; bit++) {
    c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

/** 표준 IEEE 802.3 CRC-32 체크섬을 unsigned 32-bit 정수로 계산합니다. */
export function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 현재 KST 시각을 PKZIP 표준 MS-DOS 날짜/시간(16-bit 각 1개)으로 변환합니다. */
function getDosDateTimeKst(now: Date = new Date()): { dosTime: number; dosDate: number } {
  const kst = new Date(now.getTime() + KST_OFFSET_MS);
  const yearOffset = Math.min(127, Math.max(0, kst.getUTCFullYear() - 1980));
  const month = kst.getUTCMonth() + 1;
  const day = kst.getUTCDate();
  const hours = kst.getUTCHours();
  const minutes = kst.getUTCMinutes();
  const seconds = kst.getUTCSeconds();

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f);
  const dosDate = ((yearOffset & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * 경로 순회(`/`, `\`, `..`, NUL) 및 OS 금지 문자를 제거해 루트 단일 파일명으로 정제합니다.
 * - Windows/macOS 대소문자 비구분 파일시스템 충돌을 막기 위해 소문자 키로 중복을 회피(`_2`, `_3`)합니다.
 */
function buildSafeUniqueFileName(rawName: string, index: number, usedLower: Set<string>): string {
  const cleaned = String(rawName || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[/\\<>:"|?*]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '');

  const safeBase = !cleaned || /^_+$/.test(cleaned) ? `file_${index + 1}` : cleaned;
  const dotIdx = safeBase.lastIndexOf('.');
  const stem = dotIdx > 0 ? safeBase.slice(0, dotIdx).slice(0, 180) : safeBase.slice(0, 180);
  const ext = dotIdx > 0 ? safeBase.slice(dotIdx).slice(0, 20) : '';

  let candidate = `${stem}${ext}`;
  let suffix = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    candidate = `${stem}_${suffix}${ext}`;
    suffix++;
  }
  usedLower.add(candidate.toLowerCase());
  return candidate;
}

/**
 * 입력 파일 목록을 표준 PKZIP 2.0 STORE(무압축) 단일 ZIP Buffer로 조립합니다.
 */
export function buildUncompressedZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  if (entries.length > MAX_UINT16) {
    throw new Error(`ZIP 엔트리 개수 상한(${MAX_UINT16})을 초과했습니다.`);
  }

  const { dosTime, dosDate } = getDosDateTimeKst();
  const usedLower = new Set<string>();
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (let i = 0; i < entries.length; i++) {
    const data = Buffer.isBuffer(entries[i].data) ? entries[i].data : Buffer.from(entries[i].data);
    if (data.length > MAX_UINT32) {
      throw new Error(`단일 파일 크기가 PKZIP 2.0 한도(4GB)를 초과했습니다: ${entries[i].name}`);
    }

    const safeName = buildSafeUniqueFileName(entries[i].name, i, usedLower);
    const nameBuf = Buffer.from(safeName, 'utf8');
    if (nameBuf.length > MAX_UINT16) {
      throw new Error(`파일명 길이가 ZIP 한도를 초과했습니다: ${safeName}`);
    }

    const checksum = crc32(data);
    const size = data.length;

    // 1. Local File Header (30 bytes + UTF-8 파일명)
    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(SIG_LOCAL_FILE_HEADER, 0);
    localHeader.writeUInt16LE(ZIP_VERSION_20, 4);
    localHeader.writeUInt16LE(FLAG_UTF8_FILENAME, 6);
    localHeader.writeUInt16LE(METHOD_STORE, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    // 2. Central Directory Header (46 bytes + UTF-8 파일명)
    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(SIG_CENTRAL_DIR_HEADER, 0);
    centralHeader.writeUInt16LE(ZIP_VERSION_20, 4);
    centralHeader.writeUInt16LE(ZIP_VERSION_20, 6);
    centralHeader.writeUInt16LE(FLAG_UTF8_FILENAME, 8);
    centralHeader.writeUInt16LE(METHOD_STORE, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);
    nameBuf.copy(centralHeader, 46);

    localParts.push(localHeader, data);
    centralParts.push(centralHeader);

    localOffset += localHeader.length + size;
    if (localOffset > MAX_UINT32) {
      throw new Error('ZIP 아카이브 크기가 PKZIP 2.0 한도(4GB)를 초과했습니다.');
    }
  }

  const centralDirSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  if (localOffset + centralDirSize + 22 > MAX_UINT32) {
    throw new Error('ZIP 전체 크기가 PKZIP 2.0 한도(4GB)를 초과했습니다.');
  }

  // 3. End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_END_OF_CENTRAL_DIR, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd], localOffset + centralDirSize + 22);
}
