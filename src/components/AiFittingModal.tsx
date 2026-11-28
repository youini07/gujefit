import { useState } from 'react';
import { Sparkles, Check, X, RefreshCw, UserCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { AiFittingOptions, ProductItem } from '../../shared/types';
import { useToast } from './ToastContext';

interface AiFittingModalProps {
  product: ProductItem | null;
  onClose: () => void;
  onApplied: (updated: ProductItem) => void;
}

export function AiFittingModal({ product, onClose, onApplied }: AiFittingModalProps) {
  const toast = useToast();
  const [gender, setGender] = useState<AiFittingOptions['gender']>('자동(상품성별)');
  const [heightCm, setHeightCm] = useState<number>(
    product?.gender === '여성' ? 163 : 177
  );
  const [bodyType, setBodyType] = useState<AiFittingOptions['bodyType']>('level_2');
  const [backgroundTheme, setBackgroundTheme] =
    useState<AiFittingOptions['backgroundTheme']>('minimal_studio');
  const [zipperState, setZipperState] = useState<AiFittingOptions['zipperState']>('closed');
  const [stylingMood, setStylingMood] = useState<AiFittingOptions['stylingMood']>('auto');

  const [generating, setGenerating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [previewUrl, setPreviewUrl] = useState('');
  const [fitSummary, setFitSummary] = useState('');

  if (!product) return null;

  const handleGenerate = async () => {
    if (generating) return;
    setGenerating(true);
    try {
      const res = await apiFetch<{
        imageUrl: string;
        appliedFitSummary: string;
        appliedBgLabel: string;
      }>('/api/fitting/generate', {
        method: 'POST',
        body: JSON.stringify({
          productId: product.id,
          options: {
            gender,
            heightCm,
            bodyType,
            backgroundTheme,
            zipperState,
            stylingMood,
          },
        }),
      });
      setPreviewUrl(res.imageUrl);
      setFitSummary(res.appliedFitSummary || '');
      toast.success('AI 모델 착샷 생성 완료', '확인 후 [1번 대표사진으로 즉시 적용]을 눌러주세요.');
    } catch (err: any) {
      toast.error('착샷 생성 실패', err?.message);
    } finally {
      setGenerating(false);
    }
  };

  const handleApplyAsMain = async () => {
    if (!previewUrl || applying) return;
    setApplying(true);
    try {
      const res = await apiFetch<{ product: ProductItem }>('/api/fitting/apply', {
        method: 'POST',
        body: JSON.stringify({
          productId: product.id,
          imageUrl: previewUrl,
          label: `AI 모델착샷 (${fitSummary || '피팅'})`,
        }),
      });
      toast.success('1번 대표사진으로 반영되었습니다. (원본 정면 사진은 2번에 보존됩니다)');
      onApplied(res.product);
      onClose();
    } catch (err: any) {
      toast.error('반영 실패', err?.message);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={function (e) {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-white rounded-3xl max-w-4xl w-full max-h-[92vh] overflow-y-auto p-6 lg:p-7 shadow-2xl border border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-5">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900 flex items-center gap-2">
              <UserCheck className="w-5 h-5 text-emerald-600 shrink-0" />
              <span>AI 모델 착샷 스튜디오</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              [{product.productCode}] {product.productName} · 실측({product.realSize || '자동추정'}) 비례 기준 모델 핏 합성
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* 좌측 옵션 컨트롤 */}
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">모델 성별</label>
                <select
                  value={gender}
                  onChange={(e) => {
                    const val = e.target.value as AiFittingOptions['gender'];
                    setGender(val);
                    if (val === '여성') setHeightCm(163);
                    else if (val === '남성') setHeightCm(177);
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
                >
                  <option value="자동(상품성별)">자동 ({product.gender || '남성'})</option>
                  <option value="남성">남성 모델</option>
                  <option value="여성">여성 모델 (남친룩 오버핏 지원)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">모델 신장 (cm)</label>
                <input
                  type="number"
                  min={148}
                  max={195}
                  value={heightCm}
                  onChange={(e) => setHeightCm(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">체형 레벨 (5단계)</label>
              <select
                value={bodyType}
                onChange={(e) => setBodyType(e.target.value as AiFittingOptions['bodyType'])}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
              >
                <option value="level_1">1단계 · 슬렌더 마른 체형</option>
                <option value="level_2">2단계 · 슬림 스탠다드 (추천)</option>
                <option value="level_3">3단계 · 내추럴 표준 체형</option>
                <option value="level_4">4단계 · 탄탄한 세미 애슬레틱</option>
                <option value="level_5">5단계 · 볼륨 / 머슬 체형</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">배경 무드</label>
                <select
                  value={backgroundTheme}
                  onChange={(e) =>
                    setBackgroundTheme(e.target.value as AiFittingOptions['backgroundTheme'])
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
                >
                  <option value="minimal_studio">화이트 미니멀 호리존</option>
                  <option value="warm_wood">우드·아이보리 편집샵</option>
                  <option value="street_daylight">성수·한남 데이라이트 거리</option>
                  <option value="concrete_loft">모던 콘크리트 로프트</option>
                  <option value="mirror_room">감성 드레스룸</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">하의 코디 스타일</label>
                <select
                  value={stylingMood}
                  onChange={(e) =>
                    setStylingMood(e.target.value as AiFittingOptions['stylingMood'])
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
                >
                  <option value="auto">상의 컬러 맞춤 자동 코디</option>
                  <option value="clean_minimal">클린 미니멀 슬랙스</option>
                  <option value="street_casual">스트릿 와이드 데님</option>
                  <option value="amekaji_vintage">아메카지 치노/생지</option>
                  <option value="preppy_classic">프레피 클래식</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">아우터 지퍼/단추 연출</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setZipperState('closed')}
                  className={`py-2 rounded-xl text-xs font-bold border cursor-pointer ${
                    zipperState === 'closed'
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  잠금 상태 유지 (전면 디테일 강조)
                </button>
                <button
                  type="button"
                  onClick={() => setZipperState('open')}
                  className={`py-2 rounded-xl text-xs font-bold border cursor-pointer ${
                    zipperState === 'open'
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  자연스럽게 오픈 (화이트 이너 매칭)
                </button>
              </div>
            </div>

            <button
              type="button"
              disabled={generating}
              onClick={() => void handleGenerate()}
              className="w-full py-3 px-4 rounded-2xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer"
            >
              {generating ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
                  <span>실사 피팅 화보 합성 중 (약 10~20초)...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  <span>{previewUrl ? '다른 컷으로 다시 생성하기 (1크레딧)' : 'AI 모델 착샷 생성하기 (1크레딧)'}</span>
                </>
              )}
            </button>
          </div>

          {/* 우측 비교/결과 프리뷰 */}
          <div className="flex flex-col justify-between bg-slate-50 rounded-2xl border border-slate-200 p-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="text-[11px] font-bold text-slate-500 mb-1.5">원본 의류</div>
                <div className="aspect-[3/4] rounded-xl overflow-hidden bg-white border border-slate-200">
                  <img
                    src={product.images[0]?.url || product.thumbnailUrl}
                    alt="원본"
                    className="w-full h-full object-cover"
                  />
                </div>
              </div>
              <div>
                <div className="text-[11px] font-bold text-emerald-700 mb-1.5">AI 모델 착샷 결과</div>
                <div className="aspect-[3/4] rounded-xl overflow-hidden bg-white border-2 border-dashed border-emerald-300 flex items-center justify-center">
                  {previewUrl ? (
                    <img src={previewUrl} alt="AI 착샷" className="w-full h-full object-cover" />
                  ) : (
                    <div className="text-center p-4 text-xs text-slate-400">
                      좌측 옵션을 선택하고
                      <br />
                      [AI 모델 착샷 생성하기]를 눌러주세요
                    </div>
                  )}
                </div>
              </div>
            </div>

            {previewUrl && (
              <div className="mt-4 space-y-2.5">
                {fitSummary && (
                  <div className="text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>적용된 비례: {fitSummary}</span>
                  </div>
                )}
                <button
                  type="button"
                  disabled={applying}
                  onClick={() => void handleApplyAsMain()}
                  className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-extrabold flex items-center justify-center gap-2 shadow-xs cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  <span>1번 대표사진으로 즉시 적용 (원본 정면 보존)</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
