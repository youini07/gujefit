import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  Coins,
  Images,
  Link2,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  AdminUserRow,
  AdminUsersSummary,
  AdminUserUsageStats,
  UserProfile,
} from '../../shared/types';
import { AdminPresetCurationPanel } from '../components/AdminPresetCurationPanel';
import { useToast } from '../components/ToastContext';

type SortKey = 'latest' | 'analysis' | 'fitting' | 'cost';
type AdminConsoleTab = 'users' | 'presets';

const EMPTY_USAGE_STATS: AdminUserUsageStats = {
  analysisTodayCount: 0,
  fittingTodayCount: 0,
  fittingPremiumCount: 0,
  fittingVtonCount: 0,
  estimatedCostKrw: 0,
};

const EMPTY_SUMMARY: AdminUsersSummary = {
  totalUsers: 0,
  activeUsers: 0,
  suspendedUsers: 0,
  adminUsers: 0,
  totalAnalyzedCount: 0,
  todayAnalyzedCount: 0,
  totalFittingCount: 0,
  todayFittingCount: 0,
  totalFittingPremiumCount: 0,
  totalFittingVtonCount: 0,
  totalEstimatedCostKrw: 0,
};

// 백엔드 schema.ts와 동일한 슈퍼관리자 보호 계정 목록 (정지 처리 차단)
const PROTECTED_ADMIN_USERNAMES = new Set(['youini07', 'kakao_5126425441']);

function normalizeUserRow(raw: Partial<AdminUserRow>): AdminUserRow {
  const stats = raw.usageStats;
  const kakaoLoginId =
    typeof raw.kakaoLoginId === 'string' && raw.kakaoLoginId.trim()
      ? raw.kakaoLoginId.trim()
      : undefined;
  return {
    ...(raw as UserProfile),
    // 카카오 연동 여부와 묶인 카카오 로그인 ID를 누락 없이 보존해 테이블 1행에 함께 표시합니다.
    kakaoLinked: Boolean(raw.kakaoLinked),
    kakaoLoginId,
    totalAnalyzedCount: Number(raw.totalAnalyzedCount || 0),
    totalFittingCount: Number(raw.totalFittingCount || 0),
    analysisCredits: Number(raw.analysisCredits || 0),
    fittingCredits: Number(raw.fittingCredits || 0),
    usageStats: {
      analysisTodayCount: Number(stats?.analysisTodayCount || 0),
      fittingTodayCount: Number(stats?.fittingTodayCount || 0),
      fittingPremiumCount: Number(stats?.fittingPremiumCount || 0),
      fittingVtonCount: Number(stats?.fittingVtonCount || 0),
      estimatedCostKrw: Number(stats?.estimatedCostKrw || 0),
    },
  };
}

/**
 * 서버 응답에 summary 객체가 누락된 예외 상황에서도 KPI 카드가 깨지지 않도록
 * 현재 계정 목록 기준으로 동일한 합계를 안전하게 계산합니다.
 */
function buildFallbackSummary(rows: AdminUserRow[]): AdminUsersSummary {
  return rows.reduce<AdminUsersSummary>(
    (acc, u) => {
      acc.totalUsers += 1;
      if (u.isSuspended) acc.suspendedUsers += 1;
      else acc.activeUsers += 1;
      if (u.role === 'admin') acc.adminUsers += 1;
      acc.totalAnalyzedCount += u.totalAnalyzedCount;
      acc.todayAnalyzedCount += u.usageStats.analysisTodayCount;
      acc.totalFittingCount += u.totalFittingCount;
      acc.todayFittingCount += u.usageStats.fittingTodayCount;
      acc.totalFittingPremiumCount += u.usageStats.fittingPremiumCount;
      acc.totalFittingVtonCount += u.usageStats.fittingVtonCount;
      acc.totalEstimatedCostKrw += u.usageStats.estimatedCostKrw;
      return acc;
    },
    { ...EMPTY_SUMMARY }
  );
}

function formatDateYmd(value?: string): string {
  if (!value) return '-';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    const prefix = value.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(prefix) ? prefix : '-';
  }
  const yyyy = parsed.getFullYear();
  const mm = String(parsed.getMonth() + 1).padStart(2, '0');
  const dd = String(parsed.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function isProtectedAdminAccount(u: AdminUserRow): boolean {
  return (
    u.role === 'admin' ||
    PROTECTED_ADMIN_USERNAMES.has(u.username.trim().toLowerCase()) ||
    Boolean(u.kakaoLoginId && PROTECTED_ADMIN_USERNAMES.has(u.kakaoLoginId.trim().toLowerCase()))
  );
}

export function AdminPage() {
  const toast = useToast();
  // ToastContext가 매 렌더마다 새 toast 객체를 생성하므로 ref로 고정해 불필요한 재조회 루프를 방지합니다.
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [activeTab, setActiveTab] = useState<AdminConsoleTab>('users');
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [summary, setSummary] = useState<AdminUsersSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(false);
  const [busyUserId, setBusyUserId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('latest');

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        users?: Partial<AdminUserRow>[];
        summary?: AdminUsersSummary;
      }>('/api/admin/users');
      const normalized = Array.isArray(res.users) ? res.users.map(normalizeUserRow) : [];
      setUsers(normalized);
      setSummary(res.summary ?? buildFallbackSummary(normalized));
    } catch (err: any) {
      toastRef.current.error('계정 목록 로드 실패', err?.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = q
      ? users.filter((u) => {
          const idText = String(u.id);
          return (
            idText.includes(q) ||
            (u.username || '').toLowerCase().includes(q) ||
            (u.kakaoLoginId || '').toLowerCase().includes(q) ||
            (u.gujeroVendorId || '').toLowerCase().includes(q) ||
            (u.shopName || '').toLowerCase().includes(q) ||
            (u.email || '').toLowerCase().includes(q)
          );
        })
      : [...users];

    matched.sort((a, b) => {
      if (sortBy === 'analysis') {
        const diff = b.totalAnalyzedCount - a.totalAnalyzedCount;
        return diff !== 0 ? diff : b.id - a.id;
      }
      if (sortBy === 'fitting') {
        const diff = b.totalFittingCount - a.totalFittingCount;
        return diff !== 0 ? diff : b.id - a.id;
      }
      if (sortBy === 'cost') {
        const diff = b.usageStats.estimatedCostKrw - a.usageStats.estimatedCostKrw;
        return diff !== 0 ? diff : b.id - a.id;
      }
      // 최신 가입순: createdAt 타임스탬프 우선, 동일 시 ID 역순
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeB !== timeA) {
        return timeB - timeA;
      }
      return b.id - a.id;
    });

    return matched;
  }, [users, searchQuery, sortBy]);

  const handleGrantCredit = async (
    targetUser: AdminUserRow,
    creditType: 'analysis' | 'fitting',
    delta: number
  ) => {
    setBusyUserId(targetUser.id);
    try {
      await apiFetch(`/api/admin/users/${targetUser.id}/credits`, {
        method: 'POST',
        body: JSON.stringify({
          creditType,
          delta,
          reason: '관리자 콘솔 수동 지급',
        }),
      });
      const label = creditType === 'analysis' ? 'AI 분석' : 'AI 착샷';
      toast.success(
        `${targetUser.username} 계정에 ${label} 크레딧 ${delta > 0 ? `+${delta}` : delta}건 반영됨`
      );
      await loadUsers();
    } catch (err: any) {
      toast.error('크레딧 지급 실패', err?.message);
    } finally {
      setBusyUserId(null);
    }
  };

  const handleResetUsage = async (targetUser: AdminUserRow) => {
    const confirmed = window.confirm(
      `[${targetUser.username}] 계정의 누적 AI 분석·착샷 사용 횟수를 초기화하시겠습니까?\n정산 완료 후 사용량 카운트를 0으로 되돌릴 때 사용합니다.`
    );
    if (!confirmed) return;

    setBusyUserId(targetUser.id);
    try {
      await apiFetch(`/api/admin/users/${targetUser.id}/reset-usage`, {
        method: 'POST',
        body: JSON.stringify({ target: 'all' }),
      });
      toast.success(`${targetUser.username} 계정의 AI 사용 횟수가 초기화되었습니다.`);
      await loadUsers();
    } catch (err: any) {
      toast.error('사용 횟수 초기화 실패', err?.message);
    } finally {
      setBusyUserId(null);
    }
  };

  const handleToggleSuspend = async (targetUser: AdminUserRow) => {
    if (isProtectedAdminAccount(targetUser)) return;
    const nextSuspended = !targetUser.isSuspended;
    const actionLabel = nextSuspended ? '정지' : '복구';
    const confirmed = window.confirm(
      nextSuspended
        ? `[${targetUser.username}] 계정을 정지하시겠습니까?\n정지된 계정은 로그인 및 AI 기능 사용이 제한됩니다.`
        : `[${targetUser.username}] 계정의 정지를 해제하고 복구하시겠습니까?`
    );
    if (!confirmed) return;

    setBusyUserId(targetUser.id);
    try {
      await apiFetch(`/api/admin/users/${targetUser.id}/plan`, {
        method: 'PUT',
        body: JSON.stringify({ isSuspended: nextSuspended }),
      });
      toast.success(`${targetUser.username} 계정이 ${actionLabel} 처리되었습니다.`);
      await loadUsers();
    } catch (err: any) {
      toast.error(`계정 ${actionLabel} 실패`, err?.message);
    } finally {
      setBusyUserId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* 상단 헤더 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900 tracking-tight">
            계정관리 · AI 사용량 콘솔
          </h2>
          <p className="text-xs lg:text-sm text-slate-500 mt-0.5">
            아이디별 AI 사용량·크레딧 관리 및 수집된 AI 모델핏 관리·트랙 오픈 설정을 운영합니다.
          </p>
        </div>
        {activeTab === 'users' && (
          <button
            type="button"
            onClick={() => void loadUsers()}
            disabled={loading}
            className="min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 self-start sm:self-auto whitespace-nowrap shrink-0 shadow-2xs transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
            <span>새로고침</span>
          </button>
        )}
      </div>

      {/* 관리자 콘솔 2탭 전환 바 */}
      <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200 gap-1 max-w-full overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab('users')}
          className={`min-h-10 px-3.5 py-2 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer ${
            activeTab === 'users'
              ? 'bg-white text-slate-900 shadow-2xs border border-slate-200'
              : 'text-slate-600 hover:text-slate-900 border border-transparent'
          }`}
        >
          <Users className="w-3.5 h-3.5 shrink-0" />
          <span>회원 · 크레딧 관리</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('presets')}
          className={`min-h-10 px-3.5 py-2 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer ${
            activeTab === 'presets'
              ? 'bg-white text-slate-900 shadow-2xs border border-slate-200'
              : 'text-slate-600 hover:text-slate-900 border border-transparent'
          }`}
        >
          <Images className="w-3.5 h-3.5 shrink-0" />
          <span>AI 모델핏 수집 관리 · 오픈 설정</span>
        </button>
      </div>

      {activeTab === 'presets' ? (
        <AdminPresetCurationPanel />
      ) : (
        <>
          {/* 핵심 요약 KPI 카드 4종 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">전체 가입 계정</span>
            <Users className="w-4 h-4 text-slate-400 shrink-0" />
          </div>
          <div className="mt-2 text-xl lg:text-2xl font-extrabold text-slate-900 tabular-nums tracking-tight">
            {summary.totalUsers.toLocaleString()}명
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            활성 {summary.activeUsers.toLocaleString()} · 정지{' '}
            {summary.suspendedUsers.toLocaleString()} · 관리자 {summary.adminUsers.toLocaleString()}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">누적 AI 분석 횟수</span>
            <Sparkles className="w-4 h-4 text-emerald-600 shrink-0" />
          </div>
          <div className="mt-2 text-xl lg:text-2xl font-extrabold text-slate-900 tabular-nums tracking-tight">
            {summary.totalAnalyzedCount.toLocaleString()}회
          </div>
          <div
            className={`mt-1 text-[11px] tabular-nums ${
              summary.todayAnalyzedCount > 0
                ? 'text-emerald-700 font-semibold'
                : 'text-slate-500'
            }`}
          >
            오늘 +{summary.todayAnalyzedCount.toLocaleString()}회
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">누적 AI 착샷 생성</span>
            <UserCheck className="w-4 h-4 text-emerald-600 shrink-0" />
          </div>
          <div className="mt-2 text-xl lg:text-2xl font-extrabold text-slate-900 tabular-nums tracking-tight">
            {summary.totalFittingCount.toLocaleString()}회
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            프리미엄 {summary.totalFittingPremiumCount.toLocaleString()} · VTON{' '}
            {summary.totalFittingVtonCount.toLocaleString()} · 오늘 +
            {summary.todayFittingCount.toLocaleString()}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-500">예상 누적 API 원가</span>
            <Coins className="w-4 h-4 text-slate-400 shrink-0" />
          </div>
          <div className="mt-2 text-xl lg:text-2xl font-extrabold text-slate-900 tabular-nums tracking-tight">
            약 {summary.totalEstimatedCostKrw.toLocaleString()}원
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            분석 3원 · 프리미엄 95원 · VTON 12원 기준
          </div>
        </div>
      </div>

      {/* 검색 및 정렬 바 (1줄 컴팩트) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="relative flex-1 sm:max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="아이디, 카카오 ID, 상점명, 이메일 검색"
            aria-label="아이디, 카카오 ID, 상점명, 이메일 검색"
            className="w-full h-10 pl-10 pr-9 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="검색어 지우기"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2.5">
          <span className="text-xs font-semibold text-slate-500 tabular-nums whitespace-nowrap shrink-0">
            {filteredUsers.length.toLocaleString()} / {users.length.toLocaleString()}계정
          </span>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            aria-label="계정 정렬 기준"
            className="h-10 px-3 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-700 shrink-0 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition cursor-pointer"
          >
            <option value="latest">최신 가입순</option>
            <option value="analysis">분석 횟수 많은순</option>
            <option value="fitting">착샷 생성 많은순</option>
            <option value="cost">예상 원가 높은순</option>
          </select>
        </div>
      </div>

      {/* 계정별 사용량 및 관리 테이블 */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-extrabold text-slate-500">
                <th className="px-4 py-3 whitespace-nowrap">아이디 / 연동 계정</th>
                <th className="px-4 py-3 whitespace-nowrap">상점명 / 이메일</th>
                <th className="px-4 py-3 whitespace-nowrap">AI 분석 횟수</th>
                <th className="px-4 py-3 whitespace-nowrap">AI 착샷 생성 횟수</th>
                <th className="px-4 py-3 whitespace-nowrap">잔여 크레딧</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">관리</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && users.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-xs font-semibold text-slate-500">
                    계정 사용량 데이터를 불러오는 중입니다...
                  </td>
                </tr>
              ) : filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-14 text-center">
                    <Users className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    <div className="text-xs font-bold text-slate-700">
                      {searchQuery.trim()
                        ? '검색 조건에 일치하는 계정이 없습니다.'
                        : '등록된 계정이 없습니다.'}
                    </div>
                  </td>
                </tr>
              ) : (
                filteredUsers.map((u) => {
                  const stats = u.usageStats ?? EMPTY_USAGE_STATS;
                  const isProtected = isProtectedAdminAccount(u);
                  const isBusy = busyUserId === u.id;

                  return (
                    <tr
                      key={u.id}
                      className={`transition ${
                        u.isSuspended ? 'bg-rose-50/40' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      {/* 1. 아이디 / 연동 계정 */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-slate-900 tabular-nums">
                            #{u.id} · {u.username}
                          </span>
                          {u.role === 'admin' && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-bold whitespace-nowrap shrink-0">
                              슈퍼관리자
                            </span>
                          )}
                          {u.kakaoLinked && (
                            <span className="px-1.5 py-0.5 rounded bg-[#FEE500]/50 border border-[#E5CE00] text-[#191919] text-[10px] font-bold whitespace-nowrap shrink-0">
                              카카오 연동
                            </span>
                          )}
                          {u.isSuspended && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-bold whitespace-nowrap shrink-0">
                              정지됨
                            </span>
                          )}
                        </div>
                        {/* 공용/기존 아이디와 카카오 계정이 한 행에 묶인 연동 상태를 직관적으로 표시 */}
                        {u.kakaoLinked &&
                        u.kakaoLoginId &&
                        u.kakaoLoginId.toLowerCase() !== u.username.toLowerCase() ? (
                          <div className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                            <Link2 className="w-3 h-3 text-slate-500 shrink-0" />
                            <span>카카오 {u.kakaoLoginId}</span>
                          </div>
                        ) : u.kakaoLinked && u.username.toLowerCase().startsWith('kakao_') ? (
                          <div className="mt-1 text-[11px] text-slate-500">
                            공용 로그인 ID 미설정
                          </div>
                        ) : !u.kakaoLinked ? (
                          <div className="mt-1 text-[11px] text-slate-400">카카오 미연동</div>
                        ) : null}
                        <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
                          가입 {formatDateYmd(u.createdAt)}
                        </div>
                      </td>

                      {/* 2. 상점명 / 이메일 */}
                      <td className="px-4 py-3.5 align-middle">
                        <div className="font-semibold text-slate-800 text-xs sm:text-sm">
                          {u.shopName || '-'}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">{u.email || '-'}</div>
                      </td>

                      {/* 3. AI 분석 횟수 */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <div className="text-base font-extrabold text-slate-900 tabular-nums">
                          {u.totalAnalyzedCount.toLocaleString()}회
                        </div>
                        <div
                          className={`text-[11px] mt-0.5 tabular-nums ${
                            stats.analysisTodayCount > 0
                              ? 'text-emerald-700 font-semibold'
                              : 'text-slate-400'
                          }`}
                        >
                          오늘 +{stats.analysisTodayCount.toLocaleString()}회
                        </div>
                      </td>

                      {/* 4. AI 착샷 생성 횟수 */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        <div className="text-base font-extrabold text-slate-900 tabular-nums">
                          {u.totalFittingCount.toLocaleString()}회
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                          프리미엄 {stats.fittingPremiumCount.toLocaleString()} · VTON{' '}
                          {stats.fittingVtonCount.toLocaleString()}
                          {stats.fittingTodayCount > 0 && (
                            <span className="text-emerald-700 font-semibold">
                              {' '}
                              · 오늘 +{stats.fittingTodayCount.toLocaleString()}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-600 tabular-nums">
                          예상 약 {stats.estimatedCostKrw.toLocaleString()}원
                        </div>
                      </td>

                      {/* 5. 잔여 크레딧 */}
                      <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                        {u.role === 'admin' ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold whitespace-nowrap shrink-0">
                            무제한
                          </span>
                        ) : (
                          <div className="text-xs font-semibold text-slate-700 tabular-nums">
                            분석{' '}
                            <span className="font-extrabold text-emerald-700">
                              {u.analysisCredits.toLocaleString()}
                            </span>{' '}
                            / 착샷{' '}
                            <span className="font-extrabold text-slate-900">
                              {u.fittingCredits.toLocaleString()}
                            </span>
                          </div>
                        )}
                      </td>

                      {/* 6. 관리 (2행 컴팩트 액션) */}
                      <td className="px-4 py-3.5 align-middle text-right whitespace-nowrap">
                        <div className="flex flex-col items-end gap-1.5">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleGrantCredit(u, 'analysis', 100)}
                              className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer disabled:opacity-50"
                            >
                              <PlusCircle className="w-3.5 h-3.5 shrink-0" />
                              <span>분석 +100</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleGrantCredit(u, 'fitting', 30)}
                              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-800 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 tabular-nums transition cursor-pointer disabled:opacity-50"
                            >
                              <PlusCircle className="w-3.5 h-3.5 shrink-0" />
                              <span>착샷 +30</span>
                            </button>
                          </div>

                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleResetUsage(u)}
                              className="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
                            >
                              <RotateCcw className="w-3 h-3 shrink-0" />
                              <span>초기화</span>
                            </button>

                            {isProtected ? (
                              <span className="px-2 py-1 rounded-lg bg-slate-50 border border-slate-200 text-slate-400 text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                                <ShieldCheck className="w-3 h-3 shrink-0" />
                                <span>보호 계정</span>
                              </span>
                            ) : u.isSuspended ? (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleToggleSuspend(u)}
                                className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
                              >
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                                <span>복구</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleToggleSuspend(u)}
                                className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
                              >
                                <Ban className="w-3 h-3 shrink-0" />
                                <span>정지</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
        </>
      )}
    </div>
  );
}
