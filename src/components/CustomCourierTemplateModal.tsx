import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Download,
  FileSpreadsheet,
  Loader2,
  Upload,
  X,
} from 'lucide-react';
import { apiDownloadFile } from '../lib/api';
import { useToast } from './ToastContext';

export interface CustomCourierTemplateModalProps {
  isOpen: boolean;
  mode: 'orders' | 'customers';
  targetIds: number[];
  groupSameBuyer: boolean;
  onClose: () => void;
}

function TemplateField(props: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  disabled: boolean;
  className?: string;
  tabular?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className={props.className}>
      <label htmlFor={props.id} className="block text-xs font-bold text-slate-700 mb-1">
        {props.label}
      </label>
      <input
        id={props.id}
        type="text"
        disabled={props.disabled}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={props.placeholder}
        className={`w-full min-h-10 px-3 py-2 rounded-xl border border-slate-300 text-xs text-slate-900 placeholder:text-slate-400 ${props.tabular ? 'tabular-nums ' : ''}focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition`}
      />
    </div>
  );
}

/**
 * 내 택배사 원본 엑셀 양식(.xlsx/.xls) 자동 매칭 다운로드 모달
 * - CJ CNPlus · 롯데 ALPS · 로젠 i-Logen · 인터넷우체국 · 한진 등 각 택배사 프로그램에서
 *   내려받은 원본 양식의 열 구조를 유지한 채 선택 주문 또는 고객 배송지를 채워 내려받습니다.
 */
export function CustomCourierTemplateModal({
  isOpen,
  mode,
  targetIds,
  groupSameBuyer,
  onClose,
}: CustomCourierTemplateModalProps) {
  const toast = useToast();
  const [templateFile, setTemplateFile] = useState<File | null>(null);
  const [boxType, setBoxType] = useState('극소');
  const [fareType, setFareType] = useState('신용');
  const [senderName, setSenderName] = useState('');
  const [senderPhone, setSenderPhone] = useState('');
  const [senderAddress, setSenderAddress] = useState('');
  const [showSenderFields, setShowSenderFields] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // 파일 생성·다운로드 진행 중에는 ESC 닫기를 막아 수신 중단을 방지합니다.
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, submitting, onClose]);

  if (!isOpen) return null;

  const hasSenderValues = Boolean(
    senderName.trim() || senderPhone.trim() || senderAddress.trim()
  );
  const canDownload = Boolean(templateFile) && targetIds.length > 0 && !submitting;

  const handleDownload = async () => {
    if (!canDownload || !templateFile) return;
    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('templateFile', templateFile);
      formData.append(mode === 'orders' ? 'orderIds' : 'customerIds', JSON.stringify(targetIds));
      formData.append('groupSameBuyer', String(groupSameBuyer));
      formData.append('boxType', boxType.trim());
      formData.append('fareType', fareType.trim());
      formData.append('senderName', senderName.trim());
      formData.append('senderPhone', senderPhone.trim());
      formData.append('senderAddress', senderAddress.trim());

      await apiDownloadFile('/api/shipping/export-courier-custom', formData, 'custom_courier.xlsx');
      toast.success(
        '내 택배 양식 매칭 다운로드 완료',
        `${mode === 'orders' ? '주문' : '고객'} ${targetIds.length}건을 양식에 기입했습니다.`
      );
      setTemplateFile(null);
      onClose();
    } catch (err: any) {
      toast.error('택배 양식 매칭 실패', err?.message || '양식 파일 매칭 중 오류가 발생했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        className="bg-white text-slate-900 w-full max-w-lg rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 헤더 */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-slate-900 truncate">
              내 택배사 양식 파일 자동 매칭
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              원본 양식(.xlsx/.xls)의 열 순서를 유지한 채 배송지를 채워 내려받습니다.
            </p>
          </div>
          <button
            type="button"
            aria-label="닫기"
            disabled={submitting}
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 shrink-0 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 본문 */}
        <div className="px-5 py-4 overflow-y-auto space-y-4">
          {/* 대상 요약 */}
          <div className="flex flex-wrap items-center gap-2 pb-3 border-b border-slate-100">
            <span
              className={`inline-flex items-center px-2.5 py-1 rounded-lg border text-xs font-extrabold tabular-nums whitespace-nowrap ${
                targetIds.length > 0
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-slate-100 border-slate-200 text-slate-600'
              }`}
            >
              {mode === 'orders' ? '발송 대상 주문' : '고객 주소록'} {targetIds.length}건
            </span>
            <span className="text-xs text-slate-500">
              {groupSameBuyer ? '동일 수취인 합포장 적용' : '건별 개별 행 출력'}
            </span>
          </div>

          {targetIds.length === 0 && (
            <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                내보낼 유효 대상이 없습니다. 발송 가능한 주문이나 고객을 선택한 뒤 진행해 주세요.
              </span>
            </div>
          )}

          {/* 원본 택배 양식 업로드 */}
          <div className="space-y-2">
            <div>
              <div className="text-xs font-extrabold text-slate-800">
                1. 택배사 원본 양식 파일 (.xlsx / .xls)
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                CJ CNPlus · 롯데 ALPS · 로젠 i-Logen · 인터넷우체국 · 한진 양식을 지원합니다.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <label
                className={`min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition ${
                  submitting ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
                }`}
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span>{templateFile ? '양식 파일 변경' : '원본 양식 파일 선택'}</span>
                <input
                  type="file"
                  accept=".xlsx,.xls"
                  disabled={submitting}
                  className="hidden"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const picked = Array.from(e.target.files || []);
                    e.target.value = '';
                    if (picked[0]) setTemplateFile(picked[0]);
                  }}
                />
              </label>

              {templateFile ? (
                <div className="flex items-center justify-between gap-2 min-w-0 flex-1 px-3 py-2 rounded-xl bg-emerald-50/70 border border-emerald-200">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <FileSpreadsheet className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span className="text-xs font-bold text-slate-800 truncate" title={templateFile.name}>
                      {templateFile.name}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label="선택 파일 제거"
                    disabled={submitting}
                    onClick={() => setTemplateFile(null)}
                    className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-white disabled:opacity-40 whitespace-nowrap shrink-0 transition cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <span className="text-xs text-slate-400 truncate">선택된 파일 없음</span>
              )}
            </div>
          </div>

          {/* 기본 매핑 옵션 (2열 컴팩트 그리드) */}
          <div className="pt-3 border-t border-slate-100 space-y-3">
            <div className="text-xs font-extrabold text-slate-800">2. 선택 기본값 입력</div>
            <div className="grid grid-cols-2 gap-2.5">
              <TemplateField
                id="custom-courier-box"
                label="박스타입"
                value={boxType}
                placeholder="극소 / A"
                disabled={submitting}
                onChange={setBoxType}
              />
              <TemplateField
                id="custom-courier-fare"
                label="운임구분"
                value={fareType}
                placeholder="신용 / 030 / 선불"
                disabled={submitting}
                onChange={setFareType}
              />
            </div>

            {/* 보내는분 정보 (접이식) */}
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowSenderFields((prev) => !prev)}
                className="min-h-9 px-2.5 py-1.5 -ml-2.5 rounded-lg hover:bg-slate-100 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                {showSenderFields ? (
                  <ChevronUp className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                )}
                <span>보내는분 정보 입력 (선택)</span>
                {hasSenderValues && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-700">
                    입력됨
                  </span>
                )}
              </button>
              <p className="text-[11px] text-slate-500 mt-0.5">
                원본 양식에 보내는분 열이 있는 경우 입력한 값이 자동으로 채워집니다.
              </p>

              {showSenderFields && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-2.5">
                  <TemplateField
                    id="custom-sender-name"
                    label="보내는분 성함"
                    value={senderName}
                    placeholder="상호명 또는 성함"
                    disabled={submitting}
                    onChange={setSenderName}
                  />
                  <TemplateField
                    id="custom-sender-phone"
                    label="보내는분 연락처"
                    value={senderPhone}
                    placeholder="010-0000-0000"
                    disabled={submitting}
                    tabular
                    onChange={setSenderPhone}
                  />
                  <TemplateField
                    id="custom-sender-address"
                    label="보내는분 주소"
                    value={senderAddress}
                    placeholder="출고지 도로명 주소"
                    disabled={submitting}
                    className="sm:col-span-2"
                    onChange={setSenderAddress}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 푸터 */}
        <div className="px-5 py-3 bg-slate-50/70 border-t border-slate-100 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="min-h-10 sm:min-h-9 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-50 text-xs font-bold text-slate-700 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            취소
          </button>
          <button
            type="button"
            disabled={!canDownload}
            onClick={() => void handleDownload()}
            className="min-h-10 sm:min-h-9 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Download className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{submitting ? '매칭 생성 중...' : '내 양식으로 다운로드'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
