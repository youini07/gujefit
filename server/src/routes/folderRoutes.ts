import { Router, type Response } from 'express';
import { dbStore, FolderStoreError } from '../db/store.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/authMiddleware.js';
import type { FolderDeleteMode } from '../../../shared/types.js';

/**
 * [server/src/routes/folderRoutes.ts]
 * 사장님 맞춤 폴더 · 폴더 기반 자동 관리품번 REST API (`/api/folders`)
 *
 * 왜 상품 라우터와 분리했는가:
 * - 폴더 트리 · 품번 규칙 · 작업 폴더는 상품 1건이 아니라 "계정 전체 분류 체계"를 다루므로,
 *   상품 CRUD와 섞이지 않게 독립 라우터로 두어 경로 충돌(`/:id`)과 파일 비대화를 막습니다.
 * - 요청 형식은 프론트 `src/lib/folderApi.ts` 계약과 1:1로 맞춥니다.
 */

export const folderRouter = Router();

/**
 * 폴더 ID 입력 파싱 (null / '' / 'null' = 미분류·루트)
 * - 그 외 값이 양의 정수가 아니면 잘못된 요청으로 판단해 FolderStoreError(400)를 던집니다.
 */
export function parseFolderIdInput(raw: unknown, fieldLabel = '폴더'): number | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text || text.toLowerCase() === 'null') return null;
  const n = Number(text);
  if (!Number.isInteger(n) || n <= 0) {
    throw new FolderStoreError(`${fieldLabel} ID가 올바르지 않습니다.`);
  }
  return n;
}

/** URL 경로의 `:id`를 양의 정수로 파싱합니다. */
function parsePathFolderId(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new FolderStoreError('폴더 ID가 올바르지 않습니다.');
  }
  return n;
}

/**
 * 저장소 오류를 한국어 메시지 + 적절한 상태코드로 응답합니다.
 * - FolderStoreError: 400(검증) / 404(없음)
 * - 그 외 예기치 못한 오류: 500 (내부 오류 원문 대신 안내 문구를 우선 노출)
 */
export function sendFolderError(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof FolderStoreError) {
    res.status(err.statusCode).json({ success: false, error: err.message });
    return;
  }
  console.error(`[FolderRoutes] ${fallbackMessage}:`, (err as any)?.message || err);
  res.status(500).json({ success: false, error: fallbackMessage });
}

// 폴더 트리 + 품번 규칙 + 작업 폴더 + 폴더별 직속 상품 수
folderRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const tree = await dbStore.getFolderTree(req.authUser!.userId);
    res.json({ success: true, ...tree });
  } catch (err) {
    sendFolderError(res, err, '폴더 목록을 불러오지 못했습니다.');
  }
});

// 새 폴더 생성
folderRouter.post('/', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const parentId = parseFolderIdInput(req.body?.parentId, '상위 폴더');
    const folder = await dbStore.createFolder(req.authUser!.userId, {
      name: req.body?.name,
      parentId,
      code: req.body?.code,
      nextSerial: req.body?.nextSerial,
    });
    res.status(201).json({ success: true, folder });
  } catch (err) {
    sendFolderError(res, err, '폴더를 만들지 못했습니다.');
  }
});

// 품번 규칙 저장 (일련번호 자릿수 · 구분자) — `/:id`보다 먼저 등록해 경로 충돌을 원천 차단합니다.
folderRouter.put('/settings', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const settings = await dbStore.saveProductCodeSettings(req.authUser!.userId, {
      serialDigits: req.body?.serialDigits,
      separator: req.body?.separator,
    });
    res.json({ success: true, settings });
  } catch (err) {
    sendFolderError(res, err, '품번 규칙을 저장하지 못했습니다.');
  }
});

// 작업 폴더 지정 (null = 미분류) — PC와 모바일이 같은 값을 공유합니다.
folderRouter.put('/active', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const folderId = parseFolderIdInput(req.body?.folderId, '작업 폴더');
    const activeFolderId = await dbStore.setActiveFolder(req.authUser!.userId, folderId);
    res.json({ success: true, activeFolderId });
  } catch (err) {
    sendFolderError(res, err, '작업 폴더를 지정하지 못했습니다.');
  }
});

// 폴더 부분 수정 (이름 · 코드 · 상위 폴더 이동 · 다음 시작 번호)
folderRouter.patch('/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const folderId = parsePathFolderId(req.params.id);
    const body = req.body || {};
    const patch: { name?: unknown; code?: unknown; parentId?: number | null; nextSerial?: unknown } = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.code !== undefined) patch.code = body.code;
    if (body.nextSerial !== undefined) patch.nextSerial = body.nextSerial;
    // parentId 키가 아예 없으면 이동하지 않고, null이면 루트로 이동합니다.
    if (Object.prototype.hasOwnProperty.call(body, 'parentId')) {
      patch.parentId = parseFolderIdInput(body.parentId, '상위 폴더');
    }
    const folder = await dbStore.updateFolder(req.authUser!.userId, folderId, patch);
    res.json({ success: true, folder });
  } catch (err) {
    sendFolderError(res, err, '폴더를 수정하지 못했습니다.');
  }
});

// 폴더 삭제 (바디 없으면 기본 move_up: 폴더만 지우고 상품은 상위 폴더로 이동)
folderRouter.delete('/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const folderId = parsePathFolderId(req.params.id);
    const rawMode = String(req.body?.mode ?? '').trim();
    if (rawMode && rawMode !== 'move_up' && rawMode !== 'delete_all') {
      throw new FolderStoreError('삭제 방식이 올바르지 않습니다.');
    }
    const mode: FolderDeleteMode = rawMode === 'delete_all' ? 'delete_all' : 'move_up';
    const result = await dbStore.deleteFolder(req.authUser!.userId, folderId, mode);
    res.json({ success: true, ...result });
  } catch (err) {
    sendFolderError(res, err, '폴더를 삭제하지 못했습니다.');
  }
});
