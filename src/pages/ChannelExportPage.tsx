import { useEffect, useRef, useState } from 'react';
import {
  FileSpreadsheet,
  Upload,
  Link2,
  CheckCircle2,
  Clock,
  Settings2,
} from 'lucide-react';
import { apiDownloadFile, apiFetch } from '../lib/api';
import type { PlatformConnectionConfig, ProductItem, UserProfile } from '../../shared/types';
import { useToast } from '../components/ToastContext';

interface ChannelExportPageProps {
  user: UserProfile;
  products: ProductItem[];
  onRefreshUser: () => void;
  onRefreshProducts: () => void;
}

export function ChannelExportPage({
  user,
  products,
  onRefreshUser,
  onRefreshProducts,
}: ChannelExportPageProps) {
  const toast = useToast();
  const customTemplateInputRef = useRef<HTMLInputElement>(null);

  const [shippingFee, setShippingFee] = useState('3500');
  const [customTarget, setCustomTarget] = useState<'bunjang' | 'naver_smartstore' | 'cafe24'>('bunjang');

  const [gujeroVendorId, setGujeroVendorId] = useState(user.gujeroVendorId || user.username);
  const [gujeroDiscount, setGujeroDiscount] = useState(String(user.gujeroDiscountPercent || 0));
  const [uploadingGujero, setUploadingGujero] = useState(false);

  const [naverClientId, setNaverClientId] = useState('');
  const [cafe24MallId, setCafe24MallId] = useState('');

  const onsaleProducts = products.filter((p) => p.status !== 'sold' && p.analysisStatus === 'done');

  useEffect(() => {
    apiFetch<{ connections: PlatformConnectionConfig[] }>('/api/platforms/connections')
      .then((res) => {
        const naver = res.connections.find((c) => c.platform === 'naver_smartstore');
        const cafe24 = res.connections.find((c) => c.platform === 'cafe24');
        if (naver?.credentials?.clientId) setNaverClientId(naver.credentials.clientId);
        if (cafe24?.credentials?.mallId) setCafe24MallId(cafe24.credentials.mallId);
      })
      .catch(() => {});
  }, []);

  const handleDownloadStandardExcel = async (
    target: 'bunjang' | 'naver_smartstore' | 'cafe24'
  ) => {
    if (onsaleProducts.length === 0) {
      toast.info('내보낼 판매중 상품이 없습니다.');
      return;
    }
    try {
      await apiDownloadFile(
        '/api/platforms/excel-export',
        {
          target,
          productIds: onsaleProducts.map((p) => p.id),
          shippingFee: Number(shippingFee) || 0,
        },
        `${target}_bulk_export.xlsx`
      );
      toast.success('대량등록 엑셀 다운로드 완료!');
      onRefreshProducts();
    } catch (err: any) {
      toast.error('엑셀 생성 실패', err?.message);
    }
  };

  const handleUploadCustomTemplate = async (file: File | undefined) => {
    if (!file) return;
    const fd = new FormData();
    fd.append('templateFile', file);
    fd.append('target', customTarget);
    fd.append('productIds', JSON.stringify(onsaleProducts.map((p) => p.id)));

    try {
      await apiDownloadFile('/api/platforms/excel-export-custom', fd, `맞춤양식_${file.name}`);
      toast.success('업로드하신 최신 양식 컬럼에 맞춰 상품 데이터가 자동 기입되었습니다!');
    } catch (err: any) {
      toast.error('맞춤 양식 변환 실패', err?.message);
    }
  };

  const handleSaveGujeroAndUploadAll = async (uploadNow: boolean) => {
    setUploadingGujero(true);
    try {
      await apiFetch('/api/auth/settings', {
        method: 'PUT',
        body: JSON.stringify({
          gujeroVendorId: gujeroVendorId.trim(),
          gujeroDiscountPercent: Number(gujeroDiscount) || 0,
        }),
      });
      onRefreshUser();

      if (uploadNow) {
        const res = await apiFetch<{ message: string }>('/api/platforms/gujero/upload', {
          method: 'POST',
          body: JSON.stringify({ productIds: onsaleProducts.map((p) => p.id) }),
        });
        toast.success('구제로 연동 완료', res.message);
        onRefreshProducts();
      } else {
        toast.success('구제로 입점 설정이 저장되었습니다.');
      }
    } catch (err: any) {
      toast.error('구제로 처리 실패', err?.message);
    } finally {
      setUploadingGujero(false);
    }
  };

  const handleSaveFutureApiConfig = async (platform: 'naver_smartstore' | 'cafe24') => {
    try {
      await apiFetch(`/api/platforms/connections/${platform}`, {
        method: 'PUT',
        body: JSON.stringify({
          isEnabled: true,
          credentials:
            platform === 'naver_smartstore'
              ? { clientId: naverClientId.trim() }
              : { mallId: cafe24MallId.trim() },
        }),
      });
      const check = await apiFetch<{ message: string }>('/api/platforms/api-upload-check', {
        method: 'POST',
        body: JSON.stringify({ platform }),
      });
      toast.info('연동 설정 저장됨', check.message);
    } catch (err: any) {
      toast.error('연동 설정 오류', err?.message);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900">
          멀티채널 연동 · 대량등록 엑셀 출력
        </h2>
        <p className="text-xs lg:text-sm text-slate-500 mt-0.5">
          현재 판매중인 완료 상품 <strong>{onsaleProducts.length}개</strong>를 번개장터·스마트스토어·자사몰 엑셀로 내보내거나 구제로에 자동 업로드합니다.
        </p>
      </div>

      {/* 1. 대량등록 엑셀 내보내기 (룩코 AI 핵심 벤치마킹 + 스마트스토어/카페24 확장) */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-2xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <span className="text-[11px] font-extrabold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full">
              즉시 사용 가능 · 클라우드 이미지 URL 자동 삽입
            </span>
            <h3 className="text-lg font-extrabold text-slate-900 mt-2">
              오픈마켓 대량등록 엑셀(.xlsx) 원클릭 다운로드
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              번개장터 프로상점 [상품 일괄등록], 스마트스토어, 카페24에 바로 올릴 수 있는 표준 엑셀 서식을 생성합니다.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs font-bold text-slate-600">기본 배송비(원)</label>
            <input
              type="number"
              value={shippingFee}
              onChange={(e) => setShippingFee(e.target.value)}
              className="w-24 px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-bold"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/60 flex flex-col justify-between gap-4">
            <div>
              <div className="font-extrabold text-slate-900">⚡ 번개장터 프로상점 엑셀</div>
              <p className="text-xs text-slate-500 mt-1">
                번개장터 9자리 카테고리 코드, 40자 맞춤 상품명, 해시태그 5개, 클라우드 이미지 URL(`||` 구분) 자동 입력
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadStandardExcel('bunjang')}
              className="w-full py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>번개장터 일괄등록 엑셀 받기</span>
            </button>
          </div>

          <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/60 flex flex-col justify-between gap-4">
            <div>
              <div className="font-extrabold text-slate-900">🟢 네이버 스마트스토어 엑셀</div>
              <p className="text-xs text-slate-500 mt-1">
                스마트스토어 카테고리 ID, 중고상품 설정, 실측표+상세컷 반응형 HTML 상세페이지 자동 조립
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadStandardExcel('naver_smartstore')}
              className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>스마트스토어 일괄등록 엑셀 받기</span>
            </button>
          </div>

          <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/60 flex flex-col justify-between gap-4">
            <div>
              <div className="font-extrabold text-slate-900">🛍️ 카페24 자사몰 엑셀</div>
              <p className="text-xs text-slate-500 mt-1">
                자체상품코드, 소비자가·판매가, 영문명, 상세페이지 HTML이 포함된 자사몰 대량등록 양식
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadStandardExcel('cafe24')}
              className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>카페24 일괄등록 엑셀 받기</span>
            </button>
          </div>
        </div>

        {/* 최신 원본 양식 파일 업로드 자동 매핑 */}
        <div className="p-4 rounded-2xl bg-slate-100/80 border border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-700">
            <strong>💡 마켓 엑셀 양식이 개편되었나요?</strong> 판매자센터에서 방금 받은 최신 빈 양식(<code>.xlsx</code>) 파일을 올리시면 열 순서를 그대로 유지한 채 데이터만 정확히 채워드립니다.
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <select
              value={customTarget}
              onChange={(e) => setCustomTarget(e.target.value as any)}
              className="px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold"
            >
              <option value="bunjang">번개장터 양식</option>
              <option value="naver_smartstore">스마트스토어 양식</option>
              <option value="cafe24">카페24 양식</option>
            </select>
            <input
              ref={customTemplateInputRef}
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                const picked = e.target.files?.[0];
                e.target.value = '';
                void handleUploadCustomTemplate(picked);
              }}
            />
            <button
              type="button"
              onClick={() => customTemplateInputRef.current?.click()}
              className="px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-xs font-bold text-slate-800 cursor-pointer"
            >
              내 양식 파일에 채워 받기
            </button>
          </div>
        </div>
      </div>

      {/* 2. 구제로(GUJERO) 실시간 자동 업로드 */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-2xs space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full">
              <CheckCircle2 className="w-3.5 h-3.5" />
              클라우드 API 실시간 자동 업로드 지원
            </span>
            <h3 className="text-lg font-extrabold text-slate-900 mt-2">
              구제로 (GUJERO) 자동 업로드 & 실시간 가격·품절 연동
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              수수료 없는 구제로 입점몰에 지정 할인율(1,000원 단위 반올림 · 원가 역전 방지)을 자동 적용하여 업로드합니다.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">구제로 입점 매장 아이디</label>
            <input
              type="text"
              value={gujeroVendorId}
              onChange={(e) => setGujeroVendorId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              오픈마켓 대비 자동 할인율 (0~90%)
            </label>
            <input
              type="number"
              min={0}
              max={90}
              value={gujeroDiscount}
              onChange={(e) => setGujeroDiscount(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void handleSaveGujeroAndUploadAll(false)}
              className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              설정만 저장
            </button>
            <button
              type="button"
              disabled={uploadingGujero}
              onClick={() => void handleSaveGujeroAndUploadAll(true)}
              className="flex-1 py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              <span>판매중 {onsaleProducts.length}건 구제로 일괄 업로드</span>
            </button>
          </div>
        </div>
      </div>

      {/* 3. 네이버 스마트스토어 & 카페24 API 자동 업로드 연동 준비 (추후 B2B/API 연결용 선구축) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div className="bg-white rounded-3xl border border-slate-200 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-full">
              <Clock className="w-3 h-3" />
              API 직통 연동 준비 완료 (추후 개통)
            </span>
            <Link2 className="w-4 h-4 text-slate-400" />
          </div>
          <div>
            <h4 className="font-extrabold text-base text-slate-900">
              네이버 스마트스토어 API 자동 업로드
            </h4>
            <p className="text-xs text-slate-500 mt-1">
              추후 커머스솔루션마켓(B2B) 제휴 또는 커머스 API 연결 시 버튼 하나로 스마트스토어에 직통 등록됩니다. 지금은 상단 엑셀 일괄등록을 이용해 주세요.
            </p>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={naverClientId}
              onChange={(e) => setNaverClientId(e.target.value)}
              placeholder="스토어 애플리케이션 ID 사전 등록 (선택)"
              className="flex-1 px-3 py-2 rounded-xl border border-slate-300 text-xs"
            />
            <button
              type="button"
              onClick={() => void handleSaveFutureApiConfig('naver_smartstore')}
              className="px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>연동정보 저장</span>
            </button>
          </div>
        </div>

        <div className="bg-white rounded-3xl border border-slate-200 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-full">
              <Clock className="w-3 h-3" />
              OAuth API 연동 준비 완료 (추후 개통)
            </span>
            <Link2 className="w-4 h-4 text-slate-400" />
          </div>
          <div>
            <h4 className="font-extrabold text-base text-slate-900">
              자사몰 (카페24) Open API 자동 업로드
            </h4>
            <p className="text-xs text-slate-500 mt-1">
              카페24 앱스토어 OAuth 연결 시 내 자사몰 상품과 재고가 실시간 동기화됩니다. 개통 전까지는 상단 카페24 엑셀 다운로드를 바로 사용하실 수 있습니다.
            </p>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={cafe24MallId}
              onChange={(e) => setCafe24MallId(e.target.value)}
              placeholder="카페24 몰 아이디 (예: myvintageshop)"
              className="flex-1 px-3 py-2 rounded-xl border border-slate-300 text-xs"
            />
            <button
              type="button"
              onClick={() => void handleSaveFutureApiConfig('cafe24')}
              className="px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>연동정보 저장</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
