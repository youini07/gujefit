import React, { useState } from 'react';
import { Save } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { UserProfile } from '../../shared/types';
import { useToast } from '../components/ToastContext';

export function SettingsPage({
  user,
  onSaved,
}: {
  user: UserProfile;
  onSaved: (next: UserProfile) => void;
}) {
  const toast = useToast();
  const [shopName, setShopName] = useState(user.shopName || '');
  const [customCodeRule, setCustomCodeRule] = useState(user.customCodeRule || '');
  const [marketFooterText, setMarketFooterText] = useState(user.marketFooterText || '');
  const [customAnalysisPrompt, setCustomAnalysisPrompt] = useState(
    user.customAnalysisPrompt || ''
  );
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/settings', {
        method: 'PUT',
        body: JSON.stringify({
          shopName,
          customCodeRule,
          marketFooterText,
          customAnalysisPrompt,
        }),
      });
      toast.success('상점 및 AI 맞춤 설정이 저장되었습니다.');
      onSaved(res.user);
    } catch (err: any) {
      toast.error('설정 저장 실패', err?.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="max-w-3xl space-y-6">
      <div>
        <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900">
          상점 · AI 프롬프트 맞춤 설정
        </h2>
        <p className="text-xs lg:text-sm text-slate-500 mt-0.5">
          내 상점만의 상품코드 채번 규칙, 하단 필독 공지문, AI 말투/분석 규칙을 설정하면 이후 등록되는 모든 상품에 자동 적용됩니다.
        </p>
      </div>

      <div className="bg-white rounded-3xl border border-slate-200 p-6 space-y-5 shadow-2xs">
        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1.5">상점명</label>
          <input
            type="text"
            value={shopName}
            onChange={(e) => setShopName(e.target.value)}
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1.5">
            커스텀 상품코드 자동 채번 규칙 (선택)
          </label>
          <textarea
            rows={3}
            value={customCodeRule}
            onChange={(e) => setCustomCodeRule(e.target.value)}
            placeholder="예: 남성 아우터는 MO-0001, 남성 상의는 MT-0001, 여성 의류는 W-0001 형식으로 앞자리를 분류해줘. (비워두면 1, 2, 3... 순차 번호 부여)"
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1.5">
            오픈마켓 공통 하단 안내문 ([구매전 필독] 등)
          </label>
          <textarea
            rows={4}
            value={marketFooterText}
            onChange={(e) => setMarketFooterText(e.target.value)}
            placeholder="비워두면 기본 빈티지 안내 문구가 1회 자동 삽입되며, 영문·태국어 본문에도 자동 완역되어 들어갑니다."
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1.5">
            고급: 나만의 AI 상품분석 커스텀 프롬프트 (선택)
          </label>
          <textarea
            rows={5}
            value={customAnalysisPrompt}
            onChange={(e) => setCustomAnalysisPrompt(e.target.value)}
            placeholder="비워두면 검증된 표준 빈티지 전문가 프롬프트가 사용됩니다. 특별한 말투나 강조 키워드가 필요할 때만 작성해 주세요."
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
          />
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold flex items-center gap-2 cursor-pointer"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? '저장 중...' : '맞춤 설정 저장하기'}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
