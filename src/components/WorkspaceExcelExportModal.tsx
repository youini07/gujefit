import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, FileSpreadsheet, Loader2, Upload, X } from 'lucide-react';
import { apiDownloadFile } from '../lib/api';
import type { ProductItem } from '../../shared/types';
import { MarketLogo, type MarketLogoKey } from './MarketLogo';
import { useToast } from './ToastContext';

type ExcelExportTarget = 'bunjang' | 'naver_smartstore' | 'cafe24';
type BusyTarget = ExcelExportTarget | 'custom' | null;

interface WorkspaceExcelExportModalProps {
  isOpen: boolean;
  selectedProducts: ProductItem[];
  onClose: () => void;
  onExported: () => void;
}

const STANDARD_EXCEL_OPTIONS: ReadonlyArray<{
  target: ExcelExportTarget;
  logo: MarketLogoKey;
  title: string;
  description: string;
  buttonLabel: string;
  iconColorClass: string;
}> = [
  {
    target: 'bunjang',
    logo: 'bunjang',
    title: '번개장터 프로상점',
    description: '9자리 카테고리 코드, 40자 상품명, 해시태그 5개, 이미지 URL 자동 기입',
    buttonLabel: '번개장터 엑셀',
    iconColorClass: 'text-rose-600',
  },
  {
    target: 'naver_smartstore',
    logo: 'smartstore',
    title: '네이버 스마트스토어',
    description: '표준 카테고리 ID, 중고상품 설정, 실측표·상세컷 HTML 상세페이지 조립',
    buttonLabel: '스마트스토어 엑셀',
    iconColorClass: 'text-emerald-600',
  },
  {
    target: 'cafe24',
    logo: 'cafe24',
    title: '카페24 자사몰',
    description: '자체상품코드, 소비자가·판매가, 영문명, 상세페이지 HTML 대량등록 양식',
    buttonLabel: '카페24 엑셀',
    iconColorClass: 'text-slate-700',
  },
];

/**
 * 워크스페이스 체크박스 선택 상품 전용 대량등록 엑셀(.xlsx) 다운로드 모달
 * - 번개장터·스마트스토어·카페24 표준 양식과 셀러 맞춤 양식 자동 매핑을 한곳에서 제공합니다.
 */
export function WorkspaceExcelExportModal({
  isOpen,
  selectedProducts,
  onClose,
  onExported,
}: WorkspaceExcelExportModalProps) {
  const toast = useToast();
  const [excelShippingFee, setExcelShippingFee] = useState('3500');
  const [customTarget, setCustomTarget] = useState<ExcelExportTarget>('bunjang');
  const [busyTarget, setBusyTarget] = useState<BusyTarget>(null);

  // 서버 엑셀 생성기와 동일하게 분석 진행 중인 상품은 내보내기 대상에서 제외합니다.
  const exportableProducts = useMemo(
    () => selectedProducts.filter((p) => p.analysisStatus !== 'analyzing'),
    [selectedProducts]
  );
  const analyzingSkipped = selectedProducts.length - exportableProducts.length;
  const previewProducts = useMemo(() => exportableProducts.slice(0, 5), [exportableProducts]);
  const extraPreviewCount = Math.max(0, exportableProducts.length - previewProducts.length);

  // 다운로드 진행 중이 아닐 때만 ESC 키로 모달을 닫아 파일 수신 중단을 방지합니다.
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && busyTarget === null) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, busyTarget, onClose]);

  if (!isOpen) return null;

  const isActionDisabled = exportableProducts.length === 0 || busyTarget !== null;

  const handleDownloadStandardExcel = async (target: ExcelExportTarget) => {
    if (isActionDisabled) return;
    setBusyTarget(target);
    try {
      const shippingFee = Math.max(0, Number(excelShippingFee) || 0);
      await apiDownloadFile(
        '/api/platforms/excel-export',
        {
          target,
          productIds: exportableProducts.map((p) => p.id),
          shippingFee,
        },
        `${target}_bulk_export.xlsx`
      );
      const meta = STANDARD_EXCEL_OPTIONS.find((item) => item.target === target);
      toast.success(
        `${meta?.title || '오픈마켓'} 엑셀 다운로드 완료`,
        `선택 상품 ${exportableProducts.length}건이 엑셀 시트로 저장되었습니다.`
      );
      onExported();
    } catch (err: any) {
      toast.error('엑셀 생성 실패', err?.message || '엑셀 파일 생성 중 오류가 발생했습니다.');
    } finally {
      setBusyTarget(null);
    }
  };

  const handleUploadCustomTemplate = async (file: File | undefined) => {
    if (!file || isActionDisabled) return;
    setBusyTarget('custom');
    try {
      // 빈 productIds가 전달되면 서버가 전체 상품으로 폴백하므로 반드시 선별된 ID 배열만 전송합니다.
      const fd = new FormData();
      fd.append('templateFile', file);
      fd.append('target', customTarget);
      fd.append('productIds', JSON.stringify(exportableProducts.map((p) => p.id)));

      await apiDownloadFile('/api/platforms/excel-export-custom', fd, `맞춤양식_${file.name}`);
      toast.success(
        '맞춤 양식 엑셀 다운로드 완료',
        `선택 상품 ${exportableProducts.length}건이 업로드한 양식에 기입되었습니다.`
      );
      onExported();
    } catch (err: any) {
      toast.error('맞춤 양식 변환 실패', err?.message || '맞춤 엑셀 양식 매핑에 실패했습니다.');
    } finally {
      setBusyTarget(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && busyTarget === null) onClose();
      }}
    >
      <div
        className="bg-white text-slate-900 w-full max-w-2xl rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 헤더 */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-slate-900 truncate">
              선택 상품 엑셀 다운로드
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              체크박스로 선택한 상품만 오픈마켓 대량등록 시트(.xlsx)로 생성합니다.
            </p>
          </div>
          <button
            type="button"
            aria-label="닫기"
            disabled={busyTarget !== null}
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 shrink-0 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 본문 */}
        <div className="px-5 py-4 overflow-y-auto space-y-5">
          {/* 선택 상품 요약 & 기본 배송비 */}
          <div className="pb-4 border-b border-slate-100 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className={`inline-flex items-center px-2.5 py-1 rounded-lg border text-xs font-extrabold tabular-nums whitespace-nowrap ${
                    exportableProducts.length > 0
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-slate-100 border-slate-200 text-slate-600'
                  }`}
                >
                  선택 상품 {exportableProducts.length}건
                </span>
                <span className="text-xs text-slate-500">
                  클라우드 이미지 URL과 실측·상세설명 자동 포함
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <label
                  htmlFor="workspace-excel-shipping-fee"
                  className="text-xs font-bold text-slate-600 whitespace-nowrap"
                >
                  기본 배송비(원)
                </label>
                <input
                  id="workspace-excel-shipping-fee"
                  type="number"
                  min={0}
                  disabled={busyTarget !== null}
                  value={excelShippingFee}
                  onChange={(e) => setExcelShippingFee(e.target.value)}
                  className="w-28 min-h-10 sm:min-h-0 sm:h-9 px-3 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900 tabular-nums text-right focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                />
              </div>
            </div>

            {analyzingSkipped > 0 && (
              <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  AI 분석 중인 상품 {analyzingSkipped}건은 제외됩니다.
                  {exportableProducts.length === 0 ? ' 분석 완료 후 다시 시도해 주세요.' : ''}
                </span>
              </div>
            )}

            {previewProducts.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {previewProducts.map((p) => {
                  const codeLabel = (p.productCode || '').trim() || `#${p.seqNum}`;
                  return (
                    <span
                      key={p.id}
                      title={`${codeLabel} ${p.productName}`}
                      className="inline-flex items-center gap-1 max-w-[195px] px-2 py-1 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-700"
                    >
                      <span className="font-mono font-bold text-slate-500 shrink-0 tabular-nums">
                        {codeLabel.startsWith('#') ? codeLabel : `#${codeLabel}`}
                      </span>
                      <span className="truncate font-semibold">{p.productName || '상품명 미입력'}</span>
                    </span>
                  );
                })}
                {extraPreviewCount > 0 && (
                  <span className="inline-flex items-center px-2 py-1 rounded-lg bg-slate-100 text-[11px] font-bold text-slate-600 tabular-nums shrink-0">
                    외 {extraPreviewCount}건
                  </span>
                )}
              </div>
            )}
          </div>

          {/* 3대 오픈마켓 표준 대량등록 엑셀 */}
          <div className="space-y-2.5">
            <div className="text-xs font-extrabold text-slate-800">
              오픈마켓 표준 대량등록 양식
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {STANDARD_EXCEL_OPTIONS.map((item) => {
                const isThisBusy = busyTarget === item.target;
                return (
                  <div
                    key={item.target}
                    className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-3.5"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <MarketLogo market={item.logo} size="md" />
                        <span className="font-extrabold text-xs sm:text-sm text-slate-900">
                          {item.title}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                        {item.description}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isActionDisabled}
                      onClick={() => void handleDownloadStandardExcel(item.target)}
                      className="w-full min-h-10 px-3 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed text-slate-900 text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap transition cursor-pointer"
                    >
                      {isThisBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600 shrink-0" />
                      ) : (
                        <FileSpreadsheet className={`w-3.5 h-3.5 shrink-0 ${item.iconColorClass}`} />
                      )}
                      <span>{isThisBusy ? '생성 중...' : item.buttonLabel}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 맞춤 엑셀 양식(.xlsx) 업로드 자동 매핑 */}
          <div className="pt-4 border-t border-slate-100 space-y-2.5">
            <div>
              <div className="text-xs font-extrabold text-slate-800">
                내 맞춤 엑셀 양식(.xlsx) 자동 매핑
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                판매자센터 빈 양식을 올리면 열 순서를 유지한 채 선택 상품을 채워 내려받습니다.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <select
                aria-label="맞춤 양식 대상 마켓"
                disabled={busyTarget !== null}
                value={customTarget}
                onChange={(e) => setCustomTarget(e.target.value as ExcelExportTarget)}
                className="w-full sm:w-44 min-h-10 px-3 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition cursor-pointer disabled:opacity-50"
              >
                <option value="bunjang">번개장터 양식</option>
                <option value="naver_smartstore">스마트스토어 양식</option>
                <option value="cafe24">카페24 양식</option>
              </select>
              <label
                className={`w-full sm:w-auto min-h-10 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 shadow-2xs transition ${
                  isActionDisabled ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
                }`}
              >
                {busyTarget === 'custom' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Upload className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{busyTarget === 'custom' ? '매핑 중...' : '내 양식 파일에 채워 받기'}</span>
                <input
                  type="file"
                  accept=".xlsx,.xls"
                  disabled={isActionDisabled}
                  className="hidden"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const picked = Array.from(e.target.files || []);
                    e.target.value = '';
                    void handleUploadCustomTemplate(picked[0]);
                  }}
                />
              </label>
            </div>
          </div>
        </div>

        {/* 푸터 */}
        <div className="px-5 py-3 bg-slate-50/70 border-t border-slate-100 flex items-center justify-end">
          <button
            type="button"
            disabled={busyTarget !== null}
            onClick={onClose}
            className="min-h-10 sm:min-h-0 sm:h-9 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-50 text-xs font-bold text-slate-700 whitespace-nowrap transition cursor-pointer"
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
