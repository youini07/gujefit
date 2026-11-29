import { useEffect, useState } from 'react';
import {
  AlertCircle,
  FileSpreadsheet,
  Trash2,
  Upload,
  Link2,
  Clock,
  Settings2,
  Store,
} from 'lucide-react';
import { apiDownloadFile, apiFetch } from '../lib/api';
import { computeSafeGujeroDiscountedPrice } from '../../shared/priceUtils';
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

  const [shippingFee, setShippingFee] = useState('3500');
  const [customTarget, setCustomTarget] = useState<'bunjang' | 'naver_smartstore' | 'cafe24'>('bunjang');

  const [gujeroVendorId, setGujeroVendorId] = useState(user.gujeroVendorId || user.username);
  const [gujeroDiscount, setGujeroDiscount] = useState(String(user.gujeroDiscountPercent || 0));
  const [gujeroLiveServerReady, setGujeroLiveServerReady] = useState<boolean | null>(null);
  const [uploadingGujero, setUploadingGujero] = useState(false);
  const [deletingGujero, setDeletingGujero] = useState(false);

  const [naverClientId, setNaverClientId] = useState('');
  const [cafe24MallId, setCafe24MallId] = useState('');

  const onsaleProducts = products.filter((p) => p.status !== 'sold' && p.analysisStatus === 'done');
  const unpricedOnsaleCount = onsaleProducts.filter((p) => !p.salePrice || p.salePrice <= 0).length;
  const registeredGujeroProducts = products.filter((p) => p.gujeroStatus === '등록완료');

  useEffect(() => {
    setGujeroVendorId(user.gujeroVendorId || user.username);
    setGujeroDiscount(String(user.gujeroDiscountPercent || 0));
  }, [user.gujeroVendorId, user.username, user.gujeroDiscountPercent]);

  useEffect(() => {
    apiFetch<{
      gujeroLiveServerReady?: boolean;
      connections: PlatformConnectionConfig[];
    }>('/api/platforms/connections')
      .then((res) => {
        setGujeroLiveServerReady(Boolean(res.gujeroLiveServerReady));
        const naver = res.connections.find((c) => c.platform === 'naver_smartstore');
        const cafe24 = res.connections.find((c) => c.platform === 'cafe24');
        if (naver?.credentials?.clientId) setNaverClientId(naver.credentials.clientId);
        if (cafe24?.credentials?.mallId) setCafe24MallId(cafe24.credentials.mallId);
      })
      .catch(() => {
        setGujeroLiveServerReady(false);
      });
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
      toast.success('대량등록 엑셀 파일이 다운로드되었습니다.');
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
      toast.success('업로드한 양식 컬럼에 맞춰 상품 데이터가 기입되었습니다.');
    } catch (err: any) {
      toast.error('맞춤 양식 변환 실패', err?.message);
    }
  };

  const handleSaveGujeroAndUploadAll = async (uploadNow: boolean) => {
    if (uploadNow && onsaleProducts.length === 0) {
      toast.info('업로드할 판매중 상품이 없습니다.');
      return;
    }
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

  // 구제로에 등록된 상품을 단건 또는 일괄 삭제 요청하고 카탈로그 상태를 즉시 갱신합니다.
  const handleDeleteGujeroProducts = async (productIds: number[], confirmMsg: string) => {
    if (productIds.length === 0 || deletingGujero) return;
    if (!window.confirm(confirmMsg)) return;
    setDeletingGujero(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/platforms/gujero/delete', {
        method: 'POST',
        body: JSON.stringify({ productIds }),
      });
      toast.success('구제로 삭제 완료', res.message);
      onRefreshProducts();
    } catch (err: any) {
      toast.error('구제로 삭제 실패', err?.message);
    } finally {
      setDeletingGujero(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900 tracking-tight">
          멀티채널 연동 · 대량등록 엑셀 출력
        </h2>
        <p className="text-xs lg:text-sm text-slate-500 mt-0.5">
          분석 완료된 판매중 상품{' '}
          <strong className="text-slate-900 tabular-nums">{onsaleProducts.length}개</strong>를 마켓별 엑셀로 내보내거나 구제로에 업로드합니다.
        </p>
      </div>

      {/* 1. 대량등록 엑셀 내보내기 */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-2xs space-y-5">
        <div className="pb-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
              오픈마켓 대량등록 엑셀(.xlsx) 다운로드
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              번개장터·스마트스토어·카페24 일괄등록 표준 양식에 클라우드 이미지 URL을 포함해 생성합니다.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <label className="text-xs font-bold text-slate-600 whitespace-nowrap">기본 배송비(원)</label>
            <input
              type="number"
              value={shippingFee}
              onChange={(e) => setShippingFee(e.target.value)}
              className="w-28 min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-5 rounded-2xl border border-slate-200 bg-slate-50/60 flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <Store className="w-4 h-4 text-rose-600 shrink-0" />
                <span className="font-extrabold text-sm text-slate-900">번개장터 프로상점</span>
              </div>
              <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                9자리 카테고리 코드, 40자 상품명, 해시태그 5개, 이미지 URL(
                <code className="px-1 py-0.5 rounded bg-slate-200/70 font-mono text-[11px] text-slate-700">
                  ||
                </code>{' '}
                구분) 자동 기입
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadStandardExcel('bunjang')}
              className="w-full min-h-10 py-2.5 px-4 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900 text-xs font-bold flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap transition cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4 text-rose-600 shrink-0" />
              <span>번개장터 엑셀 다운로드</span>
            </button>
          </div>

          <div className="p-5 rounded-2xl border border-slate-200 bg-slate-50/60 flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <Store className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="font-extrabold text-sm text-slate-900">네이버 스마트스토어</span>
              </div>
              <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                표준 카테고리 ID, 중고상품 설정, 실측표·상세컷 HTML 상세페이지 자동 조립
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadStandardExcel('naver_smartstore')}
              className="w-full min-h-10 py-2.5 px-4 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900 text-xs font-bold flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap transition cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>스마트스토어 엑셀 다운로드</span>
            </button>
          </div>

          <div className="p-5 rounded-2xl border border-slate-200 bg-slate-50/60 flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <Store className="w-4 h-4 text-slate-700 shrink-0" />
                <span className="font-extrabold text-sm text-slate-900">카페24 자사몰</span>
              </div>
              <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                자체상품코드, 소비자가·판매가, 영문명, 상세페이지 HTML 포함 대량등록 양식
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadStandardExcel('cafe24')}
              className="w-full min-h-10 py-2.5 px-4 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900 text-xs font-bold flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap transition cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4 text-slate-700 shrink-0" />
              <span>카페24 엑셀 다운로드</span>
            </button>
          </div>
        </div>

        {/* 최신 원본 양식 파일 업로드 자동 매핑 */}
        <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-600 leading-relaxed">
            <strong className="text-slate-800">맞춤 양식 매핑:</strong> 판매자센터에서 받은 최신 빈 양식(
            <code className="px-1 py-0.5 rounded bg-slate-200/70 font-mono text-[11px] text-slate-700">
              .xlsx
            </code>
            )을 선택하면 열 순서를 유지한 채 데이터를 채워 내려받습니다.
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={customTarget}
              onChange={(e) => setCustomTarget(e.target.value as any)}
              className="min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition cursor-pointer"
            >
              <option value="bunjang">번개장터 양식</option>
              <option value="naver_smartstore">스마트스토어 양식</option>
              <option value="cafe24">카페24 양식</option>
            </select>
            <label className="min-h-10 px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-xs font-bold text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer shadow-2xs transition">
              <Upload className="w-3.5 h-3.5 text-slate-600 shrink-0" />
              <span>내 양식 파일에 채워 받기</span>
              <input
                type="file"
                accept=".xlsx,.xls"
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

      {/* 2. 구제로(GUJERO) 실시간 자동 업로드 */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-2xs space-y-5">
        <div className="pb-4 border-b border-slate-100">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
              구제로 (GUJERO) 자동 업로드 · 품절 연동
            </h3>
            {gujeroLiveServerReady === true ? (
              <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold whitespace-nowrap shrink-0">
                실시간 서버 연동
              </span>
            ) : gujeroLiveServerReady === false ? (
              <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-bold whitespace-nowrap shrink-0">
                연동 키 미설정
              </span>
            ) : (
              <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-600 text-[11px] font-bold whitespace-nowrap shrink-0">
                연동 상태 확인 중
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            지정 할인율(1,000원 단위 반올림 · 원가 역전 방지)을 적용해 구제로 입점몰에 일괄 업로드합니다.
          </p>
        </div>

        {unpricedOnsaleCount > 0 && (
          <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              판매가가 미입력된 상품{' '}
              <strong className="tabular-nums">{unpricedOnsaleCount}건</strong>은 제외됩니다. 상품 워크스페이스에서 판매가를 저장해 주세요.
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">구제로 입점 매장 아이디</label>
            <input
              type="text"
              value={gujeroVendorId}
              onChange={(e) => setGujeroVendorId(e.target.value)}
              className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              오픈마켓 대비 자동 할인율 (0~90%)
            </label>
            <input
              type="number"
              min={0}
              max={90}
              value={gujeroDiscount}
              onChange={(e) => setGujeroDiscount(e.target.value)}
              className="w-full min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void handleSaveGujeroAndUploadAll(false)}
              className="min-h-10 px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              설정 저장
            </button>
            <button
              type="button"
              disabled={uploadingGujero}
              onClick={() => void handleSaveGujeroAndUploadAll(true)}
              className="flex-1 min-h-10 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap tabular-nums transition cursor-pointer"
            >
              <Upload className="w-4 h-4 shrink-0" />
              <span>판매중 {onsaleProducts.length}건 업로드</span>
            </button>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-100 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h4 className="text-sm font-extrabold text-slate-900 tabular-nums">
              구제로 등록중 상품 관리 ({registeredGujeroProducts.length}건)
            </h4>
            {registeredGujeroProducts.length > 0 && (
              <button
                type="button"
                disabled={deletingGujero}
                onClick={() =>
                  void handleDeleteGujeroProducts(
                    registeredGujeroProducts.map((p) => p.id),
                    `구제로에 등록된 상품 ${registeredGujeroProducts.length}건을 일괄 삭제하시겠습니까?`
                  )
                }
                className="min-h-9 px-3 py-1.5 rounded-xl bg-white border border-rose-200 hover:bg-rose-50 disabled:opacity-60 text-rose-600 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>등록 상품 일괄 구제로 삭제</span>
              </button>
            )}
          </div>

          {registeredGujeroProducts.length === 0 ? (
            <p className="text-xs text-slate-500">현재 구제로에 등록완료 상태인 상품이 없습니다.</p>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-2xl">
              {registeredGujeroProducts.map((p) => {
                const discounted = computeSafeGujeroDiscountedPrice(p.salePrice, Number(gujeroDiscount) || 0);
                return (
                  <div
                    key={p.id}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-slate-50/70 transition"
                  >
                    <div className="min-w-0 flex items-center gap-2.5">
                      <span className="font-mono font-extrabold text-slate-900 tabular-nums whitespace-nowrap shrink-0">
                        코드 #{p.seqNum}
                      </span>
                      {p.productCode && (
                        <span className="font-mono text-slate-500 whitespace-nowrap shrink-0">
                          {p.productCode}
                        </span>
                      )}
                      <div className="w-9 h-11 rounded-lg overflow-hidden bg-slate-100 border border-slate-200 shrink-0">
                        {p.thumbnailUrl && (
                          <img src={p.thumbnailUrl} alt={p.productName} className="w-full h-full object-cover" />
                        )}
                      </div>
                      <span className="font-bold text-slate-900 truncate">{p.productName}</span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-extrabold text-slate-800 tabular-nums whitespace-nowrap">
                        {discounted.toLocaleString()}원
                      </span>
                      <button
                        type="button"
                        disabled={deletingGujero}
                        onClick={() =>
                          void handleDeleteGujeroProducts(
                            [p.id],
                            `코드 #${p.seqNum} (${p.productName}) 상품을 구제로에서 삭제하시겠습니까?`
                          )
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-rose-200 hover:bg-rose-50 disabled:opacity-60 text-rose-600 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3 shrink-0" />
                        <span>구제로 삭제</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 3. 네이버 스마트스토어 & 카페24 API 사전 설정 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div className="bg-white rounded-3xl border border-slate-200 p-6 space-y-4 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <h4 className="font-extrabold text-base text-slate-900">
                스마트스토어 API 연동 설정
              </h4>
              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md whitespace-nowrap shrink-0">
                <Clock className="w-3 h-3 shrink-0" />
                <span>추후 개통</span>
              </span>
            </div>
            <Link2 className="w-4 h-4 text-slate-400 shrink-0" />
          </div>
          <p className="text-xs text-slate-500 leading-relaxed">
            커머스 API 개통 전까지는 상단의 스마트스토어 엑셀 다운로드를 이용해 주세요.
          </p>
          <div className="flex gap-2">
            <input
              type="text"
              value={naverClientId}
              onChange={(e) => setNaverClientId(e.target.value)}
              placeholder="애플리케이션 ID 사전 등록 (선택)"
              className="flex-1 min-w-0 min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
            />
            <button
              type="button"
              onClick={() => void handleSaveFutureApiConfig('naver_smartstore')}
              className="min-h-10 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5 shrink-0" />
              <span>저장</span>
            </button>
          </div>
        </div>

        <div className="bg-white rounded-3xl border border-slate-200 p-6 space-y-4 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <h4 className="font-extrabold text-base text-slate-900">
                카페24 Open API 연동 설정
              </h4>
              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md whitespace-nowrap shrink-0">
                <Clock className="w-3 h-3 shrink-0" />
                <span>추후 개통</span>
              </span>
            </div>
            <Link2 className="w-4 h-4 text-slate-400 shrink-0" />
          </div>
          <p className="text-xs text-slate-500 leading-relaxed">
            카페24 OAuth 연동 개통 전까지는 상단의 카페24 엑셀 다운로드를 이용해 주세요.
          </p>
          <div className="flex gap-2">
            <input
              type="text"
              value={cafe24MallId}
              onChange={(e) => setCafe24MallId(e.target.value)}
              placeholder="카페24 몰 아이디 (예: myvintageshop)"
              className="flex-1 min-w-0 min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
            />
            <button
              type="button"
              onClick={() => void handleSaveFutureApiConfig('cafe24')}
              className="min-h-10 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5 shrink-0" />
              <span>저장</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
