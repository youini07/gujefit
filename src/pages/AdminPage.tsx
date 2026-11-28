import { useEffect, useState } from 'react';
import { PlusCircle, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { UserProfile } from '../../shared/types';
import { useToast } from '../components/ToastContext';

export function AdminPage() {
  const toast = useToast();
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(false);

  const loadUsers = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ users: UserProfile[] }>('/api/admin/users');
      setUsers(res.users);
    } catch (err: any) {
      toast.error('회원 목록 로드 실패', err?.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadUsers();
  }, []);

  const handleGrantCredit = async (
    targetUser: UserProfile,
    creditType: 'analysis' | 'fitting',
    delta: number
  ) => {
    try {
      await apiFetch(`/api/admin/users/${targetUser.id}/credits`, {
        method: 'POST',
        body: JSON.stringify({
          creditType,
          delta,
          reason: '관리자 콘솔 수동 지급',
        }),
      });
      toast.success(`${targetUser.username}님에게 크레딧 ${delta > 0 ? `+${delta}` : delta}건 반영됨`);
      void loadUsers();
    } catch (err: any) {
      toast.error('크레딧 지급 실패', err?.message);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900">
            관리자 회원 · 크레딧 운영 콘솔
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            가입 셀러의 계정 현황과 AI 분석·착샷 크레딧을 조회하고 관리합니다.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadUsers()}
          className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>새로고침</span>
        </button>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-extrabold text-slate-500">
                <th className="p-3.5">ID / 아이디</th>
                <th className="p-3.5">상점명 / 이메일</th>
                <th className="p-3.5">누적 사용량</th>
                <th className="p-3.5">잔여 AI 분석 크레딧</th>
                <th className="p-3.5">잔여 AI 착샷 크레딧</th>
                <th className="p-3.5 text-right">즉시 충전</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="p-3.5 font-bold text-slate-900">
                    #{u.id} · {u.username}{' '}
                    {u.role === 'admin' && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px]">
                        ADMIN
                      </span>
                    )}
                  </td>
                  <td className="p-3.5 text-xs">
                    <div className="font-semibold text-slate-800">{u.shopName}</div>
                    <div className="text-slate-500">{u.email}</div>
                  </td>
                  <td className="p-3.5 text-xs text-slate-600">
                    분석 {u.totalAnalyzedCount}건 / 착샷 {u.totalFittingCount}건
                  </td>
                  <td className="p-3.5 font-extrabold text-emerald-700">
                    {u.role === 'admin' ? '무제한' : `${u.analysisCredits.toLocaleString()}회`}
                  </td>
                  <td className="p-3.5 font-extrabold text-slate-900">
                    {u.role === 'admin' ? '무제한' : `${u.fittingCredits.toLocaleString()}회`}
                  </td>
                  <td className="p-3.5 text-right whitespace-nowrap space-x-1.5">
                    <button
                      type="button"
                      onClick={() => void handleGrantCredit(u, 'analysis', 100)}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <PlusCircle className="w-3.5 h-3.5" />
                      <span>분석 +100</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleGrantCredit(u, 'fitting', 30)}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <PlusCircle className="w-3.5 h-3.5" />
                      <span>착샷 +30</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
