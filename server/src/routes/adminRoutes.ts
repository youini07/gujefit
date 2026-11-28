import { Router } from 'express';
import { dbStore } from '../db/store.js';
import {
  requireAdmin,
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/authMiddleware.js';

export const adminRouter = Router();

adminRouter.use(requireAuth, requireAdmin);

// 전체 가입 셀러 목록 조회
adminRouter.get('/users', async (_req, res) => {
  try {
    const users = await dbStore.listAllUsers();
    res.json({ success: true, users });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '회원 목록 조회 실패' });
  }
});

// 셀러별 AI 상품분석 / 모델착샷 크레딧 수동 지급·차감 (PG 연동 전/후 고객 관리용)
adminRouter.post('/users/:id/credits', async (req: AuthenticatedRequest, res) => {
  try {
    const targetUserId = Number(req.params.id);
    const creditType = req.body?.creditType === 'fitting' ? 'fitting' : 'analysis';
    const delta = Math.round(Number(req.body?.delta || 0));
    const reason = String(req.body?.reason || '관리자 크레딧 조정').trim();

    if (!delta) {
      res.status(400).json({ success: false, error: '조정할 크레딧 수량을 입력해 주세요.' });
      return;
    }

    const balances = await dbStore.adjustCredits({
      userId: targetUserId,
      creditType,
      delta,
      reason,
    });
    res.json({ success: true, ...balances });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || '크레딧 조정 실패' });
  }
});

// 셀러 요금제 등급 또는 계정 정지 상태 변경
adminRouter.put('/users/:id/plan', async (req, res) => {
  try {
    const targetUserId = Number(req.params.id);
    const updated = await dbStore.updateUserSettings(targetUserId, {
      planTier: req.body?.planTier,
      isSuspended: req.body?.isSuspended,
    });
    res.json({ success: true, user: updated });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || '회원 상태 변경 실패' });
  }
});
