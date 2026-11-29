import { Router } from 'express';
import { dbStore, isProtectedSuperAdminUsername } from '../db/store.js';
import {
  requireAdmin,
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/authMiddleware.js';
import type { PlanTier, UserRole } from '../../../shared/types.js';

export const adminRouter = Router();

adminRouter.use(requireAuth, requireAdmin);

const VALID_PLAN_TIERS = new Set<PlanTier>(['free', 'starter', 'pro']);
const VALID_ROLES = new Set<UserRole>(['user', 'admin']);
const VALID_RESET_TARGETS = new Set<'analysis' | 'fitting' | 'all'>(['analysis', 'fitting', 'all']);

// 전체 가입 셀러 목록 + 아이디별 AI 사용량/예상 원가 집계 및 전체 요약 조회
adminRouter.get('/users', async (_req, res) => {
  try {
    const { users, summary } = await dbStore.listAllUsersWithUsageStats();
    res.json({ success: true, users, summary });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '회원 목록 조회 실패' });
  }
});

// 셀러별 AI 상품분석 / 모델착샷 크레딧 수동 지급·차감 (PG 연동 전/후 고객 관리용)
adminRouter.post('/users/:id/credits', async (req: AuthenticatedRequest, res) => {
  try {
    const targetUserId = Number(req.params.id);
    if (!Number.isFinite(targetUserId) || targetUserId <= 0) {
      res.status(400).json({ success: false, error: '유효한 회원 ID가 아닙니다.' });
      return;
    }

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

// 셀러별 누적 AI 분석 / 모델착샷 사용량 카운트 초기화 (감사 원장은 보존)
adminRouter.post('/users/:id/reset-usage', async (req: AuthenticatedRequest, res) => {
  try {
    const targetUserId = Number(req.params.id);
    if (!Number.isFinite(targetUserId) || targetUserId <= 0) {
      res.status(400).json({ success: false, error: '유효한 회원 ID가 아닙니다.' });
      return;
    }

    const rawTarget = String(req.body?.target || '').trim() as 'analysis' | 'fitting' | 'all';
    if (!VALID_RESET_TARGETS.has(rawTarget)) {
      res.status(400).json({
        success: false,
        error: "초기화 대상(target)은 'analysis', 'fitting', 'all' 중 하나여야 합니다.",
      });
      return;
    }

    const updated = await dbStore.resetUserUsageCounts(targetUserId, rawTarget);
    if (!updated) {
      res.status(404).json({ success: false, error: '대상 회원을 찾을 수 없습니다.' });
      return;
    }

    res.json({ success: true, target: rawTarget, user: updated });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || '사용량 카운트 초기화 실패' });
  }
});

// 셀러 요금제 등급 · 계정 정지 상태 · 관리자 권한 변경 (본인 및 보호 슈퍼관리자 정지/강등 원천 차단)
adminRouter.put('/users/:id/plan', async (req: AuthenticatedRequest, res) => {
  try {
    const targetUserId = Number(req.params.id);
    if (!Number.isFinite(targetUserId) || targetUserId <= 0) {
      res.status(400).json({ success: false, error: '유효한 회원 ID가 아닙니다.' });
      return;
    }

    const target = await dbStore.findUserById(targetUserId);
    if (!target) {
      res.status(404).json({ success: false, error: '대상 회원을 찾을 수 없습니다.' });
      return;
    }

    const patch: {
      planTier?: PlanTier;
      isSuspended?: boolean;
      role?: UserRole;
    } = {};

    if (req.body?.planTier !== undefined) {
      const candidatePlan = String(req.body.planTier).trim() as PlanTier;
      if (!VALID_PLAN_TIERS.has(candidatePlan)) {
        res.status(400).json({
          success: false,
          error: "유효하지 않은 요금제(planTier)입니다. ('free' | 'starter' | 'pro')",
        });
        return;
      }
      patch.planTier = candidatePlan;
    }

    if (req.body?.isSuspended !== undefined) {
      const rawSuspended = req.body.isSuspended;
      patch.isSuspended =
        typeof rawSuspended === 'boolean'
          ? rawSuspended
          : rawSuspended === 'true'
            ? true
            : rawSuspended === 'false'
              ? false
              : Boolean(rawSuspended);
    }

    if (req.body?.role !== undefined) {
      const candidateRole = String(req.body.role).trim() as UserRole;
      if (!VALID_ROLES.has(candidateRole)) {
        res.status(400).json({
          success: false,
          error: "유효하지 않은 권한(role)입니다. ('user' | 'admin')",
        });
        return;
      }
      patch.role = candidateRole;
    }

    // 보안 가드: 본인 계정 또는 보호된 슈퍼관리자(youini07 등)는 정지하거나 일반 회원으로 강등할 수 없습니다.
    const isSelf = targetUserId === req.authUser!.userId;
    const isProtected = isProtectedSuperAdminUsername(target.username);
    if (isSelf || isProtected) {
      if (patch.isSuspended === true) {
        res.status(400).json({
          success: false,
          error: isSelf
            ? '본인 계정은 정지할 수 없습니다.'
            : '보호된 슈퍼관리자 계정은 정지할 수 없습니다.',
        });
        return;
      }
      if (patch.role === 'user') {
        res.status(400).json({
          success: false,
          error: isSelf
            ? '본인 계정의 관리자 권한은 해제할 수 없습니다.'
            : '보호된 슈퍼관리자 계정의 권한은 강등할 수 없습니다.',
        });
        return;
      }
    }

    const updated = await dbStore.updateUserSettings(targetUserId, patch);
    res.json({ success: true, user: updated });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || '회원 상태 변경 실패' });
  }
});
