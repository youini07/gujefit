import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Play,
  RefreshCw,
  RotateCw,
  Save,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  DEFAULT_MARKET_AUTOMATION_CONFIG,
  normalizeMarketAutomationConfig,
  type AutoUploadMarket,
  type MarketAutomationConfig,
  type WorkspaceChannelKey,
} from '../../shared/types';
import { WORKSPACE_CHANNELS } from './WorkspaceChannelBar';
import { useToast } from './ToastContext';

const FOUR_MARKETS: Array<{ key: AutoUploadMarket; label: string }> = [
  { key: 'bunjang', label: '번개장터' },
  { key: 'joongna', label: '중고나라' },
  { key: 'fruits', label: '후르츠' },
  { key: 'charan', label: '차란' },
];

interface StalePreviewItem {
  productId: number;
  seqNum: number;
  productCode: string;
  productName: string;
  channel: WorkspaceChannelKey;
  daysElapsed: number;
  uploadedAt: string;
}

interface AutomationApiResponse {
  success: boolean;
  config: MarketAutomationConfig;
  helperConnected: boolean;
  staleSummary: {
    staleDays: number;
    totalStalePairs: number;
    uniqueStaleProductCount: number;
    byChannel: Record<WorkspaceChannelKey, number>;
    preview: StalePreviewItem[];
  };
  bumpEligibleByChannel: Record<AutoUploadMarket, number>;
}

interface AutomationRunNowResponse {
  success: boolean;
  summary: string;
  queuedJobCount: number;
  gujeroRotatedCount: number;
  targetItemCount: number;
  config: MarketAutomationConfig;
}

const EMPTY_STALE_SUMMARY: AutomationApiResponse['staleSummary'] = {
  staleDays: 14,
  totalStalePairs: 0,
  uniqueStaleProductCount: 0,
  byChannel: { gujero: 0, smartstore: 0, bunjang: 0, joongna: 0, fruits: 0, charan: 0 },
  preview: [],
};

const EMPTY_BUMP_ELIGIBLE: Record<AutoUploadMarket, number> = {
  bunjang: 0,
  joongna: 0,
  fruits: 0,
  charan: 0,
};

/**
 * 상점 설정 화면의 멀티마켓 자동 상단업 · 미판매 장기상품 순환 예약 카드
 */
export function AutomationScheduleCard() {
  const toast = useToast();
  const [config, setConfig] = useState<MarketAutomationConfig>(DEFAULT_MARKET_AUTOMATION_CONFIG);
  const [helperConnected, setHelperConnected] = useState(false);
  const [staleSummary, setStaleSummary] =
    useState<AutomationApiResponse['staleSummary']>(EMPTY_STALE_SUMMARY);
  const [bumpEligible, setBumpEligible] =
    useState<Record<AutoUploadMarket, number>>(EMPTY_BUMP_ELIGIBLE);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [runningMode, setRunningMode] = useState<'dailyBump' | 'staleRotation' | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [dirty, setDirty] = useState(false);

  const loadAutomation = useCallback(async () => {
    try {
      const res = await apiFetch<AutomationApiResponse>('/api/pc-helper/automation');
      setConfig(normalizeMarketAutomationConfig(res.config));
      setHelperConnected(Boolean(res.helperConnected));
      setStaleSummary(res.staleSummary || EMPTY_STALE_SUMMARY);
      setBumpEligible(res.bumpEligibleByChannel || EMPTY_BUMP_ELIGIBLE);
      setDirty(false);
    } catch {
      // 초기 조회 실패 시 기본값으로 폼을 표시합니다.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAutomation();
  }, [loadAutomation]);

  const updateConfig = (updater: (prev: MarketAutomationConfig) => MarketAutomationConfig) => {
    setConfig((prev) => updater(prev));
    setDirty(true);
  };

  const handleSave = async (silent = false): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    try {
      const normalized = normalizeMarketAutomationConfig(config);
      const res = await apiFetch<AutomationApiResponse>('/api/pc-helper/automation', {
        method: 'PUT',
        body: JSON.stringify(normalized),
      });
      setConfig(normalizeMarketAutomationConfig(res.config));
      setHelperConnected(Boolean(res.helperConnected));
      setStaleSummary(res.staleSummary || EMPTY_STALE_SUMMARY);
      setBumpEligible(res.bumpEligibleByChannel || EMPTY_BUMP_ELIGIBLE);
      setDirty(false);
      if (!silent) {
        toast.success('자동 상단업 · 순환 예약 설정이 저장되었습니다.');
      }
      return true;
    } catch (err: any) {
      toast.error('예약 설정 저장 실패', err?.message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async (mode: 'dailyBump' | 'staleRotation') => {
    if (runningMode) return;
    // 미저장 변경사항이 있으면 먼저 저장해 화면에 보이는 기준 그대로 1회 실행합니다.
    if (dirty) {
      const saved = await handleSave(true);
      if (!saved) return;
    }
    setRunningMode(mode);
    try {
      const res = await apiFetch<AutomationRunNowResponse>('/api/pc-helper/automation/run-now', {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      if (res.config) {
        setConfig(normalizeMarketAutomationConfig(res.config));
      }
      toast.success(
        mode === 'dailyBump' ? '상단업 1회 실행 완료' : '미판매 상품 순환 1회 실행 완료',
        res.summary
      );
      await loadAutomation();
    } catch (err: any) {
      toast.error(
        mode === 'dailyBump' ? '상단업 실행 실패' : '순환 실행 실패',
        err?.message
      );
    } finally {
      setRunningMode(null);
    }
  };

  const toggleDailyBumpMarket = (market: AutoUploadMarket) => {
    updateConfig((prev) => {
      const exists = prev.dailyBump.markets.includes(market);
      const next = exists
        ? prev.dailyBump.markets.filter((m) => m !== market)
        : FOUR_MARKETS.map((m) => m.key).filter(
            (k) => prev.dailyBump.markets.includes(k) || k === market
          );
      return { ...prev, dailyBump: { ...prev.dailyBump, markets: next } };
    });
  };

  const toggleStaleMarket = (channel: WorkspaceChannelKey) => {
    updateConfig((prev) => {
      const exists = prev.staleRotation.markets.includes(channel);
      const next = exists
        ? prev.staleRotation.markets.filter((c) => c !== channel)
        : WORKSPACE_CHANNELS.map((c) => c.key).filter(
            (k) => prev.staleRotation.markets.includes(k) || k === channel
          );
      return { ...prev, staleRotation: { ...prev.staleRotation, markets: next } };
    });
  };

  const inputCls =
    'w-full min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900 tabular-nums focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 transition';

  return (
    <section className="bg-white rounded-3xl border border-slate-200 p-6 shadow-2xs space-y-5">
      {/* 카드 헤더 */}
      <div className="pb-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Clock className="w-4 h-4 text-slate-700 shrink-0" />
            <h3 className="text-base font-extrabold text-slate-900">
              자동 상단업 · 오래된 상품 순환 예약
            </h3>
            {helperConnected ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold whitespace-nowrap shrink-0">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>헬퍼 연결됨</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-xs font-bold whitespace-nowrap shrink-0">
                <AlertCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>헬퍼 오프라인</span>
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">
            정해진 KST 시각에 4대 마켓 상단업과 장기 미판매 상품 순환 재등록을 자동 실행합니다.
          </p>
        </div>

        <button
          type="button"
          disabled={saving || loading}
          onClick={() => void handleSave(false)}
          className={`min-h-10 px-4 py-2 rounded-xl disabled:opacity-60 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer ${
            dirty
              ? 'bg-slate-900 hover:bg-slate-800 text-white'
              : 'bg-white border border-slate-300 hover:bg-slate-50 text-slate-700'
          }`}
        >
          {saving ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
          ) : (
            <Save className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{saving ? '저장 중...' : dirty ? '예약 설정 저장' : '설정 저장됨'}</span>
        </button>
      </div>

      {/* 패널 1: 매일 상단업 (끌어올리기) 자동 예약 */}
      <div className="space-y-3.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <ArrowUpCircle className="w-4 h-4 text-slate-700 shrink-0" />
            <h4 className="text-sm font-extrabold text-slate-900">
              매일 상단업 (끌어올리기) 자동 예약
            </h4>
          </div>
          <button
            type="button"
            onClick={() =>
              updateConfig((prev) => ({
                ...prev,
                dailyBump: { ...prev.dailyBump, enabled: !prev.dailyBump.enabled },
              }))
            }
            className={`h-8 px-3 rounded-lg border text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer ${
              config.dailyBump.enabled
                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                : 'bg-white border-slate-300 text-slate-500 hover:text-slate-800'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                config.dailyBump.enabled ? 'bg-emerald-500' : 'bg-slate-300'
              }`}
            />
            <span>{config.dailyBump.enabled ? '활성' : '꺼짐'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1">
              실행 시각 (KST)
            </label>
            <input
              type="time"
              value={config.dailyBump.timeKst}
              onChange={(e) =>
                updateConfig((prev) => ({
                  ...prev,
                  dailyBump: { ...prev.dailyBump, timeKst: e.target.value },
                }))
              }
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1">
              1일 최대 상단업 건수 (1~50)
            </label>
            <input
              type="number"
              min={1}
              max={50}
              value={config.dailyBump.maxItemsPerRun || ''}
              onChange={(e) =>
                updateConfig((prev) => ({
                  ...prev,
                  dailyBump: {
                    ...prev.dailyBump,
                    maxItemsPerRun: e.target.value === '' ? 0 : Number(e.target.value),
                  },
                }))
              }
              onBlur={() => setConfig((prev) => normalizeMarketAutomationConfig(prev))}
              className={inputCls}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-bold text-slate-700">대상 4대 마켓</div>
          <div className="flex flex-wrap items-center gap-1.5">
            {FOUR_MARKETS.map((m) => {
              const selected = config.dailyBump.markets.includes(m.key);
              const eligibleCnt = bumpEligible[m.key] || 0;
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => toggleDailyBumpMarket(m.key)}
                  className={`h-8 px-2.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 border transition cursor-pointer ${
                    selected
                      ? 'bg-slate-900 border-slate-900 text-white'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {selected && <Check className="w-3 h-3 text-emerald-400 shrink-0" />}
                  <span>{m.label}</span>
                  <span
                    className={`text-[10px] font-extrabold tabular-nums ${
                      selected ? 'text-emerald-300' : 'text-slate-400'
                    }`}
                  >
                    {eligibleCnt}
                  </span>
                </button>
              );
            })}

            {config.dailyBump.markets.includes('fruits') && (
              <div className="h-8 inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 ml-0.5 shrink-0">
                {(
                  [
                    { key: 'web', label: '웹' },
                    { key: 'ldplayer', label: 'LDPlayer' },
                  ] as const
                ).map((fm) => (
                  <button
                    key={fm.key}
                    type="button"
                    onClick={() =>
                      updateConfig((prev) => ({
                        ...prev,
                        dailyBump: { ...prev.dailyBump, fruitsMode: fm.key },
                      }))
                    }
                    className={`h-full px-2 rounded-md text-[11px] font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
                      config.dailyBump.fruitsMode === fm.key
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {fm.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-slate-500 min-w-0 truncate">
            {config.dailyBump.lastRunSummary ? (
              <span>
                최근 실행{config.dailyBump.lastRunDateKst ? ` (${config.dailyBump.lastRunDateKst})` : ''}:{' '}
                <strong className="text-slate-700">{config.dailyBump.lastRunSummary}</strong>
              </span>
            ) : (
              <span>아직 자동 상단업 실행 이력이 없습니다.</span>
            )}
          </div>
          <button
            type="button"
            disabled={Boolean(runningMode) || loading}
            onClick={() => void handleRunNow('dailyBump')}
            className="h-8 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-55 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            {runningMode === 'dailyBump' ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Play className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            )}
            <span>지금 1회 실행</span>
          </button>
        </div>
      </div>

      {/* 패널 2: 오래된 미판매 상품 자동 순환 (삭제 후 재업로드) */}
      <div className="pt-5 border-t border-slate-100 space-y-3.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <RotateCw className="w-4 h-4 text-slate-700 shrink-0" />
            <h4 className="text-sm font-extrabold text-slate-900">
              오래된 미판매 상품 자동 순환 (삭제→재업로드)
            </h4>
          </div>
          <button
            type="button"
            onClick={() =>
              updateConfig((prev) => ({
                ...prev,
                staleRotation: { ...prev.staleRotation, enabled: !prev.staleRotation.enabled },
              }))
            }
            className={`h-8 px-3 rounded-lg border text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer ${
              config.staleRotation.enabled
                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                : 'bg-white border-slate-300 text-slate-500 hover:text-slate-800'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                config.staleRotation.enabled ? 'bg-emerald-500' : 'bg-slate-300'
              }`}
            />
            <span>{config.staleRotation.enabled ? '활성' : '꺼짐'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1">
              미판매 경과 기준 (일)
            </label>
            <input
              type="number"
              min={1}
              max={180}
              value={config.staleRotation.staleDays || ''}
              onChange={(e) =>
                updateConfig((prev) => ({
                  ...prev,
                  staleRotation: {
                    ...prev.staleRotation,
                    staleDays: e.target.value === '' ? 0 : Number(e.target.value),
                  },
                }))
              }
              onBlur={() => setConfig((prev) => normalizeMarketAutomationConfig(prev))}
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1">
              매일 실행 시각 (KST)
            </label>
            <input
              type="time"
              value={config.staleRotation.timeKst}
              onChange={(e) =>
                updateConfig((prev) => ({
                  ...prev,
                  staleRotation: { ...prev.staleRotation, timeKst: e.target.value },
                }))
              }
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1">
              1일 최대 순환 건수 (1~30)
            </label>
            <input
              type="number"
              min={1}
              max={30}
              value={config.staleRotation.maxItemsPerRun || ''}
              onChange={(e) =>
                updateConfig((prev) => ({
                  ...prev,
                  staleRotation: {
                    ...prev.staleRotation,
                    maxItemsPerRun: e.target.value === '' ? 0 : Number(e.target.value),
                  },
                }))
              }
              onBlur={() => setConfig((prev) => normalizeMarketAutomationConfig(prev))}
              className={inputCls}
            />
          </div>
        </div>
        <p className="text-[11px] text-slate-500">
          업로드 후 {config.staleRotation.staleDays}일 이상 미판매 상품을 삭제 후 최신순으로
          재등록합니다. 계정 제재 방지를 위해 1일 5~10건 이내를 권장합니다.
        </p>

        <div className="space-y-1.5">
          <div className="text-[11px] font-bold text-slate-700">대상 5대 채널 (현재 경과 건수)</div>
          <div className="flex flex-wrap items-center gap-1.5">
            {WORKSPACE_CHANNELS.filter((ch) => ch.key !== 'smartstore').map((ch) => {
              const selected = config.staleRotation.markets.includes(ch.key);
              const staleCnt = staleSummary.byChannel[ch.key] || 0;
              return (
                <button
                  key={ch.key}
                  type="button"
                  onClick={() => toggleStaleMarket(ch.key)}
                  className={`h-8 px-2.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 border transition cursor-pointer ${
                    selected
                      ? 'bg-slate-900 border-slate-900 text-white'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {selected && <Check className="w-3 h-3 text-emerald-400 shrink-0" />}
                  <span>{ch.label}</span>
                  <span
                    className={`text-[10px] font-extrabold tabular-nums ${
                      selected
                        ? staleCnt > 0
                          ? 'text-amber-300'
                          : 'text-emerald-300'
                        : staleCnt > 0
                          ? 'text-amber-700'
                          : 'text-slate-400'
                    }`}
                  >
                    {staleCnt}
                  </span>
                </button>
              );
            })}

            {config.staleRotation.markets.includes('fruits') && (
              <div className="h-8 inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 ml-0.5 shrink-0">
                {(
                  [
                    { key: 'web', label: '웹' },
                    { key: 'ldplayer', label: 'LDPlayer' },
                  ] as const
                ).map((fm) => (
                  <button
                    key={fm.key}
                    type="button"
                    onClick={() =>
                      updateConfig((prev) => ({
                        ...prev,
                        staleRotation: { ...prev.staleRotation, fruitsMode: fm.key },
                      }))
                    }
                    className={`h-full px-2 rounded-md text-[11px] font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
                      config.staleRotation.fruitsMode === fm.key
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {fm.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 실시간 경과 대상 요약 + 미리보기 접기/펼치기 + 1회 실행 */}
        <div className="pt-2 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-slate-700 tabular-nums">
              현재 <strong>{staleSummary.staleDays}일</strong> 경과 대상:{' '}
              <strong className="text-slate-900">
                상품 {staleSummary.uniqueStaleProductCount}개
              </strong>{' '}
              (총 {staleSummary.totalStalePairs}건)
              {staleSummary.staleDays !== config.staleRotation.staleDays && (
                <span className="ml-1.5 text-[11px] text-amber-700">
                  (저장 시 {config.staleRotation.staleDays}일 기준 재집계)
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowPreview((v) => !v)}
                className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                <span>대상 미리보기</span>
                {showPreview ? (
                  <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                )}
              </button>
              <button
                type="button"
                disabled={Boolean(runningMode) || loading}
                onClick={() => void handleRunNow('staleRotation')}
                className="h-8 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-55 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                {runningMode === 'staleRotation' ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Play className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                )}
                <span>지금 1회 실행</span>
              </button>
            </div>
          </div>

          {showPreview && (
            <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 max-h-56 overflow-y-auto">
              {staleSummary.preview.length === 0 ? (
                <div className="px-3.5 py-3 text-xs text-slate-500">
                  현재 {staleSummary.staleDays}일을 경과한 미판매 대상 상품이 없습니다.
                </div>
              ) : (
                staleSummary.preview.slice(0, 15).map((item) => {
                  const chLabel =
                    WORKSPACE_CHANNELS.find((c) => c.key === item.channel)?.label || item.channel;
                  return (
                    <div
                      key={`${item.productId}-${item.channel}`}
                      className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono font-bold text-slate-700 tabular-nums whitespace-nowrap shrink-0">
                          {item.productCode || `#${item.seqNum}`}
                        </span>
                        <span className="text-slate-800 font-semibold truncate">
                          {item.productName}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[10px] font-bold whitespace-nowrap">
                          {chLabel}
                        </span>
                        <span className="text-[11px] font-bold text-amber-800 tabular-nums whitespace-nowrap">
                          {item.daysElapsed}일 경과
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {config.staleRotation.lastRunSummary && (
            <div className="text-[11px] text-slate-500">
              최근 순환
              {config.staleRotation.lastRunDateKst
                ? ` (${config.staleRotation.lastRunDateKst})`
                : ''}
              : <strong className="text-slate-700">{config.staleRotation.lastRunSummary}</strong>
            </div>
          )}
        </div>
      </div>

      {/* 하단 공통 안전 옵션 + 저장 */}
      <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <label className="inline-flex items-start gap-2 text-xs text-slate-600 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={config.requireHelperOnline}
            onChange={(e) =>
              updateConfig((prev) => ({ ...prev, requireHelperOnline: e.target.checked }))
            }
            className="mt-0.5 w-4 h-4 accent-emerald-600 cursor-pointer shrink-0"
          />
          <span>
            PC 헬퍼가 온라인일 때만 4대 마켓 예약 실행 (오프라인 시 PC 연결 즉시 당일 1회 자동
            실행)
          </span>
        </label>

        <button
          type="button"
          disabled={saving || loading}
          onClick={() => void handleSave(false)}
          className="min-h-10 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
        >
          <Save className="w-3.5 h-3.5 shrink-0" />
          <span>{saving ? '저장 중...' : '예약 설정 저장'}</span>
        </button>
      </div>
    </section>
  );
}
