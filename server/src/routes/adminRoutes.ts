import { Router } from 'express';
import { dbStore, isProtectedSuperAdminUsername } from '../db/store.js';
import {
  requireAdmin,
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/authMiddleware.js';
import { isValidVolumeTier } from '../services/ai/serverlessVtonService.js';
import type {
  FittingPresetStatus,
  GarmentVolumeTier,
  PlanTier,
  UserRole,
} from '../../../shared/types.js';

export const adminRouter = Router();

adminRouter.use(requireAuth, requireAdmin);

const VALID_PLAN_TIERS = new Set<PlanTier>(['free', 'starter', 'pro']);
const VALID_ROLES = new Set<UserRole>(['user', 'admin']);
const VALID_RESET_TARGETS = new Set<'analysis' | 'fitting' | 'all'>(['analysis', 'fitting', 'all']);
const VALID_PRESET_MODERATION_STATUSES = new Set<'pending' | 'approved' | 'rejected'>([
  'pending',
  'approved',
  'rejected',
]);
const VALID_BULK_PRESET_ACTIONS = new Set<'exclude' | 'approve' | 'delete'>([
  'exclude',
  'approve',
  'delete',
]);
const MAX_BULK_PRESET_IDS = 200;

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

// ==================== AI 착샷 롤아웃 설정 & 프리셋 큐레이션 ====================

// AI 착샷 스튜디오 트랙 노출 롤아웃 설정 조회
adminRouter.get('/fitting-rollout', async (_req, res) => {
  try {
    const settings = await dbStore.getFittingRolloutSettings();
    res.json({ success: true, settings });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'AI 착샷 롤아웃 설정을 불러오지 못했습니다.',
    });
  }
});

// AI 착샷 스튜디오 트랙 노출 롤아웃 설정 변경 (일반 고객 VTON 공개 여부 토글)
adminRouter.put('/fitting-rollout', async (req: AuthenticatedRequest, res) => {
  try {
    const rawEnabled = req.body?.standardVtonPublicEnabled;
    const standardVtonPublicEnabled =
      typeof rawEnabled === 'boolean'
        ? rawEnabled
        : rawEnabled === 'true'
          ? true
          : rawEnabled === 'false'
            ? false
            : Boolean(rawEnabled);

    const settings = await dbStore.setFittingRolloutSettings({
      standardVtonPublicEnabled,
    });
    res.json({ success: true, settings });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || 'AI 착샷 롤아웃 설정 저장에 실패했습니다.',
    });
  }
});

// 관리자 프리셋 큐레이션 후보·승인·거절 목록 및 상태별 집계 조회
adminRouter.get('/fitting-presets', async (req, res) => {
  try {
    const rawStatus = String(req.query?.status || 'all').trim();
    const filterStatus: 'all' | 'pending' | 'approved' | 'rejected' =
      rawStatus === 'pending' || rawStatus === 'approved' || rawStatus === 'rejected'
        ? rawStatus
        : 'all';

    // 전체 후보를 한 번 조회해 정확한 상태별 카운트와 필터링 결과를 일관되게 산출합니다.
    const allItems = await dbStore.listPresetCandidatesForAdmin('all');
    const counts = {
      pending: 0,
      approved: 0,
      rejected: 0,
    };

    for (const item of allItems) {
      if (item.presetStatus === 'pending') {
        counts.pending += 1;
      } else if (item.presetStatus === 'approved' || (!item.presetStatus && item.isPublic)) {
        counts.approved += 1;
      } else if (item.presetStatus === 'rejected') {
        counts.rejected += 1;
      }
    }

    const items =
      filterStatus === 'all'
        ? allItems
        : allItems.filter((item) => {
            if (filterStatus === 'approved') {
              return item.presetStatus === 'approved' || (!item.presetStatus && item.isPublic);
            }
            return item.presetStatus === filterStatus;
          });

    res.json({ success: true, items, counts });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'AI 프리셋 큐레이션 목록을 불러오지 못했습니다.',
    });
  }
});

// 기존 테스트 시드 베이스 모델(60종) 일괄 안전 정리 — /:id 파라미터 충돌 방지를 위해 먼저 등록
adminRouter.delete('/fitting-presets/seeded/all', async (_req, res) => {
  try {
    const { deletedCount } = await dbStore.deleteSeededBaseModels();
    res.json({ success: true, deletedCount });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '시드 베이스 모델 일괄 정리 중 오류가 발생했습니다.',
    });
  }
});

// 슈퍼관리자 모델핏 프리셋 일괄 관리(사후 제외 · 재승인 · 영구 삭제) — /:id 파라미터 충돌 방지를 위해 먼저 등록
adminRouter.post('/fitting-presets/bulk', async (req: AuthenticatedRequest, res) => {
  try {
    const action = String(req.body?.action || '').trim() as 'exclude' | 'approve' | 'delete';
    if (!VALID_BULK_PRESET_ACTIONS.has(action)) {
      res.status(400).json({
        success: false,
        error: "유효하지 않은 일괄 작업(action)입니다. ('exclude' | 'approve' | 'delete')",
      });
      return;
    }

    const rawIds = req.body?.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > MAX_BULK_PRESET_IDS) {
      res.status(400).json({
        success: false,
        error: `처리할 프리셋 ID 배열(ids)은 최소 1건 이상, 최대 ${MAX_BULK_PRESET_IDS}건 이하로 전달해 주세요.`,
      });
      return;
    }

    const parsedIds: number[] = [];
    for (const raw of rawIds) {
      if (typeof raw === 'boolean' || raw === null || raw === '') {
        res.status(400).json({
          success: false,
          error: 'ids 배열에는 양의 정수 ID만 포함되어야 합니다.',
        });
        return;
      }
      const n = Number(raw);
      if (!Number.isInteger(n) || n <= 0) {
        res.status(400).json({
          success: false,
          error: 'ids 배열에는 양의 정수 ID만 포함되어야 합니다.',
        });
        return;
      }
      parsedIds.push(n);
    }

    const uniqueIds = Array.from(new Set(parsedIds));
    let affectedCount = 0;
    if (action === 'exclude') {
      const { updatedCount } = await dbStore.bulkUpdateModelArchiveStatus(uniqueIds, 'rejected');
      affectedCount = updatedCount;
    } else if (action === 'approve') {
      const { updatedCount } = await dbStore.bulkUpdateModelArchiveStatus(uniqueIds, 'approved');
      affectedCount = updatedCount;
    } else {
      const { deletedCount } = await dbStore.bulkDeleteModelArchives(uniqueIds);
      affectedCount = deletedCount;
    }

    res.json({ success: true, action, affectedCount });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || '프리셋 일괄 작업 처리에 실패했습니다.',
    });
  }
});

// 관리자 프리셋 검수 상태(승인/거절/대기) 및 표시 메타데이터(라벨·배경·체급) 수정
adminRouter.put('/fitting-presets/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const presetId = Number(req.params.id);
    if (!Number.isInteger(presetId) || presetId <= 0) {
      res.status(400).json({ success: false, error: '유효한 프리셋 ID가 아닙니다.' });
      return;
    }

    const patch: {
      presetStatus?: FittingPresetStatus;
      isPublic?: boolean;
      label?: string;
      bgLabel?: string;
      volumeTier?: GarmentVolumeTier;
    } = {};

    if (req.body?.presetStatus !== undefined) {
      const candidateStatus = String(req.body.presetStatus).trim() as
        | 'pending'
        | 'approved'
        | 'rejected';
      if (!VALID_PRESET_MODERATION_STATUSES.has(candidateStatus)) {
        res.status(400).json({
          success: false,
          error: "유효하지 않은 검수 상태(presetStatus)입니다. ('pending' | 'approved' | 'rejected')",
        });
        return;
      }
      patch.presetStatus = candidateStatus;
      // 승인(approved) 상태일 때만 고객 공용 프리셋 갤러리에 노출되도록 isPublic을 자동 동기화합니다.
      patch.isPublic = candidateStatus === 'approved';
    }

    if (req.body?.label !== undefined) {
      const cleanLabel = String(req.body.label).trim().slice(0, 100);
      if (cleanLabel) {
        patch.label = cleanLabel;
      }
    }

    if (req.body?.bgLabel !== undefined) {
      patch.bgLabel = String(req.body.bgLabel).trim().slice(0, 100);
    }

    if (req.body?.volumeTier !== undefined) {
      if (!isValidVolumeTier(req.body.volumeTier)) {
        res.status(400).json({
          success: false,
          error: "유효하지 않은 의류 체급(volumeTier)입니다. ('inner_light' | 'slim_outer' | 'mid_outer' | 'heavy_outer')",
        });
        return;
      }
      patch.volumeTier = req.body.volumeTier;
    }

    const item = await dbStore.updateModelArchiveModeration(presetId, patch);
    if (!item) {
      res.status(404).json({ success: false, error: '대상 프리셋을 찾을 수 없습니다.' });
      return;
    }

    res.json({ success: true, item });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || '프리셋 검수 정보 수정에 실패했습니다.',
    });
  }
});

// 관리자 프리셋 개별 영구 삭제
adminRouter.delete('/fitting-presets/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const presetId = Number(req.params.id);
    if (!Number.isInteger(presetId) || presetId <= 0) {
      res.status(400).json({ success: false, error: '유효한 프리셋 ID가 아닙니다.' });
      return;
    }

    await dbStore.deleteModelArchive(req.authUser!.userId, presetId, true);
    res.json({ success: true });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || '프리셋 삭제에 실패했습니다.',
    });
  }
});
