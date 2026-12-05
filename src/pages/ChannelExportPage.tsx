import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileSpreadsheet,
  Globe,
  Link2,
  RefreshCw,
  Settings2,
  Upload,
} from 'lucide-react';
import { apiDownloadFile, apiFetch } from '../lib/api';
import type {
  PlatformConnectionConfig,
  ProductItem,
  SmartStoreAddressBookItem,
  SmartStoreBundleGroupItem,
  UserProfile,
} from '../../shared/types';
import { MarketLogo } from '../components/MarketLogo';
import { useToast } from '../components/ToastContext';

interface ChannelExportPageProps {
  user?: UserProfile;
  products: ProductItem[];
  onRefreshUser?: () => void;
  onRefreshProducts: () => void;
}

interface OutboundIpResponse {
  success: boolean;
  staticConfigured: boolean;
  ips: string[];
  note: string;
}

interface SmartStoreTestResponse {
  success: boolean;
  message?: string;
  error?: string;
  addressBooks?: SmartStoreAddressBookItem[];
  bundleGroups?: SmartStoreBundleGroupItem[];
}

const SMARTSTORE_DELIVERY_COMPANIES: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'CJGLS', label: 'CJ대한통운 (기본)' },
  { code: 'HANJIN', label: '한진택배' },
  { code: 'HYUNDAI', label: '롯데택배' },
  { code: 'KGB', label: '로젠택배' },
  { code: 'EPOST', label: '우체국택배' },
  { code: 'CVSNET', label: 'GS25편의점택배' },
  { code: 'CUPOST', label: 'CU편의점택배' },
];

function parseNonNegativeInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : undefined;
}

function parsePositiveInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : undefined;
}

export function ChannelExportPage({
  products,
  onRefreshProducts,
}: ChannelExportPageProps) {
  const toast = useToast();

  // 대량등록 엑셀 출력 상태
  const [excelShippingFee, setExcelShippingFee] = useState('3500');
  const [customTarget, setCustomTarget] = useState<'bunjang' | 'naver_smartstore' | 'cafe24'>('bunjang');

  // 서버 고정 아웃바운드 IP 상태
  const [outboundIp, setOutboundIp] = useState<OutboundIpResponse | null>(null);
  const [copiedIp, setCopiedIp] = useState<string | null>(null);

  // 네이버 스마트스토어 커머스API 설정 상태
  const [naverStatus, setNaverStatus] =
    useState<PlatformConnectionConfig['status']>('not_configured');
  const [naverHasSecret, setNaverHasSecret] = useState(false);
  const [naverSecretMasked, setNaverSecretMasked] = useState('');
  const [naverClientId, setNaverClientId] = useState('');
  const [naverClientSecret, setNaverClientSecret] = useState('');
  const [naverDeliveryCompany, setNaverDeliveryCompany] = useState('CJGLS');
  const [naverShippingFee, setNaverShippingFee] = useState('3500');
  const [naverReturnFee, setNaverReturnFee] = useState('3500');
  const [naverExchangeFee, setNaverExchangeFee] = useState('7000');
  const [releaseAddressNo, setReleaseAddressNo] = useState('');
  const [returnAddressNo, setReturnAddressNo] = useState('');
  const [bundleGroupId, setBundleGroupId] = useState('');
  const [afterServiceTel, setAfterServiceTel] = useState('');
  const [afterServiceGuide, setAfterServiceGuide] = useState('');
  const [naverShoppingRegistration, setNaverShoppingRegistration] = useState(true);
  const [storeChannelUrl, setStoreChannelUrl] = useState('');
  const [naverAutoSyncOrders, setNaverAutoSyncOrders] = useState(true);
  const [naverAutoCleanupOnSold, setNaverAutoCleanupOnSold] = useState(true);

  const [addressBooks, setAddressBooks] = useState<SmartStoreAddressBookItem[]>([]);
  const [bundleGroups, setBundleGroups] = useState<SmartStoreBundleGroupItem[]>([]);
  const [testingNaver, setTestingNaver] = useState(false);
  const [savingNaver, setSavingNaver] = useState(false);
  const [naverTestFeedback, setNaverTestFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  // 카페24 사전 설정 상태
  const [cafe24MallId, setCafe24MallId] = useState('');

  const onsaleProducts = products.filter((p) => p.status !== 'sold' && p.analysisStatus === 'done');
  const isNaverConnected = naverStatus === 'connected';

  const loadConnections = useCallback(async () => {
    try {
      const res = await apiFetch<{ connections: PlatformConnectionConfig[] }>(
        '/api/platforms/connections'
      );
      const naver = res.connections.find((c) => c.platform === 'naver_smartstore');
      const cafe24 = res.connections.find((c) => c.platform === 'cafe24');

      if (naver) {
        setNaverStatus(naver.status);
        const cred = naver.credentials || {};
        setNaverHasSecret(Boolean(cred.hasClientSecret));
        setNaverSecretMasked(cred.clientSecretMasked || '');
        setNaverClientId(cred.clientId || '');
        setNaverDeliveryCompany(cred.deliveryCompany || 'CJGLS');
        setNaverShippingFee(cred.shippingFee !== undefined ? String(cred.shippingFee) : '3500');
        setNaverReturnFee(
          cred.returnDeliveryFee !== undefined ? String(cred.returnDeliveryFee) : '3500'
        );
        setNaverExchangeFee(
          cred.exchangeDeliveryFee !== undefined ? String(cred.exchangeDeliveryFee) : '7000'
        );
        setReleaseAddressNo(cred.releaseAddressNo ? String(cred.releaseAddressNo) : '');
        setReturnAddressNo(cred.returnAddressNo ? String(cred.returnAddressNo) : '');
        setBundleGroupId(cred.deliveryFeeBundleGroupId ? String(cred.deliveryFeeBundleGroupId) : '');
        setAfterServiceTel(cred.afterServiceTel || '');
        setAfterServiceGuide(cred.afterServiceGuide || '');
        setNaverShoppingRegistration(cred.naverShoppingRegistration ?? true);
        setStoreChannelUrl(cred.storeChannelUrl || '');
        setNaverAutoSyncOrders(cred.autoSyncOrders !== false);
        setNaverAutoCleanupOnSold(cred.autoCleanupOtherMarketsOnSold !== false);
      }

      if (cafe24?.credentials?.mallId) {
        setCafe24MallId(cafe24.credentials.mallId);
      }
    } catch {
      // 일시적 조회 오류 시 기존 입력값을 유지합니다.
    }
  }, []);

  useEffect(() => {
    void loadConnections();
    apiFetch<OutboundIpResponse>('/api/platforms/outbound-ip')
      .then((res) => setOutboundIp(res))
      .catch(() => {
        // 고정 IP 조회 실패 시 안내만 숨기고 나머지 설정을 정상 표시합니다.
      });
  }, [loadConnections]);

  const handleCopyIp = async (ip: string) => {
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedIp(ip);
      toast.success(`서버 IP(${ip})가 복사되었습니다.`);
      setTimeout(() => {
        setCopiedIp((prev) => (prev === ip ? null : prev));
      }, 1800);
    } catch {
      toast.error('클립보드 복사에 실패했습니다. IP를 직접 선택해 복사해 주세요.');
    }
  };

  const handleTestSmartStore = async () => {
    const trimmedId = naverClientId.trim();
    const trimmedSecret = naverClientSecret.trim();
    if (!trimmedId) {
      toast.info('애플리케이션 ID (Client ID)를 먼저 입력해 주세요.');
      return;
    }
    if (!trimmedSecret && !naverHasSecret) {
      toast.info('애플리케이션 시크릿 (Client Secret)을 입력해 주세요.');
      return;
    }

    setTestingNaver(true);
    setNaverTestFeedback(null);
    try {
      // 미입력 시크릿은 전송하지 않아 서버에 암호화 보관된 기존 시크릿으로 테스트합니다.
      const res = await apiFetch<SmartStoreTestResponse>('/api/platforms/smartstore/test', {
        method: 'POST',
        body: JSON.stringify({
          clientId: trimmedId,
          clientSecret: trimmedSecret || undefined,
        }),
      });

      const books = Array.isArray(res.addressBooks) ? res.addressBooks : [];
      const groups = Array.isArray(res.bundleGroups) ? res.bundleGroups : [];
      setAddressBooks(books);
      setBundleGroups(groups);

      // 출고지·반품지가 비어 있으면 조회된 첫 번째 적합 주소록을 자동 추천합니다.
      if (books.length > 0) {
        if (!releaseAddressNo.trim()) {
          const firstRelease =
            books.find((b) => /release|both|출고/i.test(b.addressType || '')) || books[0];
          if (firstRelease) setReleaseAddressNo(String(firstRelease.addressBookNo));
        }
        if (!returnAddressNo.trim()) {
          const firstReturn =
            books.find((b) => /refund|return|exchange|both|반품|교환/i.test(b.addressType || '')) ||
            books[0];
          if (firstReturn) setReturnAddressNo(String(firstReturn.addressBookNo));
        }
      }

      const summary =
        res.message ||
        `연결 확인됨 (주소록 ${books.length}건 · 묶음그룹 ${groups.length}건)`;
      setNaverTestFeedback({ ok: true, text: summary });
      toast.success('스마트스토어 연결 테스트 성공', summary);
    } catch (err: any) {
      const msg = err?.message || '스마트스토어 연결 테스트에 실패했습니다.';
      setNaverTestFeedback({ ok: false, text: msg });
      toast.error('스마트스토어 연결 실패', msg);
    } finally {
      setTestingNaver(false);
    }
  };

  const handleSaveSmartStore = async () => {
    const trimmedId = naverClientId.trim();
    const trimmedSecret = naverClientSecret.trim();
    if (!trimmedId) {
      toast.info('애플리케이션 ID (Client ID)를 입력해 주세요.');
      return;
    }
    if (!trimmedSecret && !naverHasSecret) {
      toast.info('애플리케이션 시크릿 (Client Secret)을 입력해 주세요.');
      return;
    }

    setSavingNaver(true);
    try {
      const credentials: Record<string, unknown> = {
        clientId: trimmedId,
        deliveryCompany: naverDeliveryCompany || 'CJGLS',
        shippingFee: parseNonNegativeInt(naverShippingFee) ?? null,
        returnDeliveryFee: parseNonNegativeInt(naverReturnFee) ?? null,
        exchangeDeliveryFee: parseNonNegativeInt(naverExchangeFee) ?? null,
        releaseAddressNo: parsePositiveInt(releaseAddressNo) ?? null,
        returnAddressNo: parsePositiveInt(returnAddressNo) ?? null,
        deliveryFeeBundleGroupId: parsePositiveInt(bundleGroupId) ?? null,
        afterServiceTel: afterServiceTel.trim(),
        afterServiceGuide: afterServiceGuide.trim(),
        naverShoppingRegistration,
        storeChannelUrl: storeChannelUrl.trim(),
        autoSyncOrders: naverAutoSyncOrders,
        autoCleanupOtherMarketsOnSold: naverAutoCleanupOnSold,
      };
      if (trimmedSecret) {
        credentials.clientSecret = trimmedSecret;
      }

      await apiFetch('/api/platforms/connections/naver_smartstore', {
        method: 'PUT',
        body: JSON.stringify({
          isEnabled: true,
          credentials,
        }),
      });

      setNaverClientSecret('');
      await loadConnections();
      toast.success('스마트스토어 연동 설정이 저장되었습니다.');
    } catch (err: any) {
      toast.error('스마트스토어 저장 실패', err?.message);
    } finally {
      setSavingNaver(false);
    }
  };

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
          shippingFee: Number(excelShippingFee) || 0,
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

  const handleSaveCafe24Config = async () => {
    try {
      await apiFetch('/api/platforms/connections/cafe24', {
        method: 'PUT',
        body: JSON.stringify({
          isEnabled: true,
          credentials: { mallId: cafe24MallId.trim() },
        }),
      });
      const check = await apiFetch<{ message: string }>('/api/platforms/api-upload-check', {
        method: 'POST',
        body: JSON.stringify({ platform: 'cafe24' }),
      });
      toast.info('연동 설정 저장됨', check.message);
    } catch (err: any) {
      toast.error('연동 설정 오류', err?.message);
    }
  };

  const releaseBookOptions = addressBooks.filter((b) =>
    /release|both|출고/i.test(b.addressType || '')
  );
  const returnBookOptions = addressBooks.filter((b) =>
    /refund|return|exchange|both|반품|교환/i.test(b.addressType || '')
  );
  const effectiveReleaseBooks = releaseBookOptions.length > 0 ? releaseBookOptions : addressBooks;
  const effectiveReturnBooks = returnBookOptions.length > 0 ? returnBookOptions : addressBooks;

  const hasSavedReleaseInList =
    !releaseAddressNo ||
    effectiveReleaseBooks.some((b) => String(b.addressBookNo) === releaseAddressNo);
  const hasSavedReturnInList =
    !returnAddressNo ||
    effectiveReturnBooks.some((b) => String(b.addressBookNo) === returnAddressNo);
  const hasSavedBundleInList =
    !bundleGroupId || bundleGroups.some((g) => String(g.id) === bundleGroupId);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl lg:text-2xl font-extrabold text-slate-900 tracking-tight">
          멀티채널 연동 · 대량등록 엑셀 출력
        </h2>
        <p className="text-xs lg:text-sm text-slate-500 mt-0.5">
          판매중 상품{' '}
          <strong className="text-slate-900 tabular-nums">{onsaleProducts.length}개</strong>를
          스마트스토어 API 직통 등록하거나 오픈마켓 엑셀로 출력합니다.
        </p>
      </div>

      {/* 1. 네이버 스마트스토어 커머스API 실전 연동 설정 */}
      <div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-2xs space-y-5">
        <div className="pb-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <MarketLogo market="smartstore" size="md" />
              <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                네이버 스마트스토어 커머스API 연동
              </h3>
              {isNaverConnected ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md whitespace-nowrap shrink-0">
                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                  <span>연동 완료</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md whitespace-nowrap shrink-0">
                  <span>미설정</span>
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              PC 헬퍼 없이 서버 직통으로 상품 등록 · 가격동기화 · 삭제를 실행합니다.
            </p>
          </div>
        </div>

        {/* 구제핏 서버 고정 IP 복사 스트립 */}
        <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
              <Globe className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>
                {outboundIp?.staticConfigured
                  ? '구제핏 공식 API 호출 고정 IP'
                  : '구제핏 서버 아웃바운드 IP'}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              네이버 커머스API센터 &gt; 내스토어 앱 &gt; API 호출 IP에 등록하세요.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {outboundIp && outboundIp.ips.length > 0 ? (
              outboundIp.ips.map((ip) => (
                <div key={ip} className="inline-flex items-center gap-2">
                  <code className="font-mono text-xs font-extrabold text-slate-900 tabular-nums">
                    {ip}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyIp(ip)}
                    className="min-h-10 sm:min-h-0 sm:h-8 px-2.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 shadow-2xs transition cursor-pointer"
                  >
                    {copiedIp === ip ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span>복사됨</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>복사</span>
                      </>
                    )}
                  </button>
                </div>
              ))
            ) : (
              <span className="text-xs text-slate-500">
                {outboundIp?.note || '서버 IP를 확인하는 중입니다.'}
              </span>
            )}
          </div>
        </div>

        {/* 애플리케이션 인증 정보 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-1.5">
            <label
              htmlFor="ss-client-id"
              className="block text-xs font-bold text-slate-700"
            >
              애플리케이션 ID (Client ID)
            </label>
            <input
              id="ss-client-id"
              type="text"
              value={naverClientId}
              onChange={(e) => setNaverClientId(e.target.value)}
              placeholder="네이버 커머스 애플리케이션 ID"
              className="w-full min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="ss-client-secret"
                className="block text-xs font-bold text-slate-700"
              >
                애플리케이션 시크릿 (Client Secret)
              </label>
              {naverHasSecret && naverSecretMasked && (
                <span className="text-[11px] font-mono font-semibold text-emerald-700 tabular-nums shrink-0">
                  저장됨 {naverSecretMasked}
                </span>
              )}
            </div>
            <input
              id="ss-client-secret"
              type="password"
              autoComplete="new-password"
              value={naverClientSecret}
              onChange={(e) => setNaverClientSecret(e.target.value)}
              placeholder={
                naverHasSecret
                  ? '저장됨 (변경 시에만 새 시크릿 입력)'
                  : '애플리케이션 시크릿 입력'
              }
              className="w-full min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
            />
          </div>
        </div>

        {/* 연결 테스트 · 주소록 불러오기 */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <button
            type="button"
            disabled={testingNaver}
            onClick={() => void handleTestSmartStore()}
            className="min-h-10 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-55 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${testingNaver ? 'animate-spin' : ''}`} />
            <span>{testingNaver ? '연결 확인 중...' : '연결 테스트 · 주소록 불러오기'}</span>
          </button>
          {naverTestFeedback && (
            <span
              className={`text-xs font-semibold leading-snug ${
                naverTestFeedback.ok ? 'text-emerald-700' : 'text-rose-600'
              }`}
            >
              {naverTestFeedback.text}
            </span>
          )}
        </div>

        {/* 출고지 · 반품지 · 묶음배송 · 배송비 · A/S 설정 */}
        <div className="pt-4 border-t border-slate-100 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="space-y-1.5">
              <label
                htmlFor="ss-release-addr"
                className="block text-xs font-bold text-slate-700"
              >
                출고지 주소록
              </label>
              {addressBooks.length > 0 ? (
                <select
                  id="ss-release-addr"
                  value={releaseAddressNo}
                  onChange={(e) => setReleaseAddressNo(e.target.value)}
                  className="w-full min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition cursor-pointer"
                >
                  <option value="">출고지 선택</option>
                  {!hasSavedReleaseInList && (
                    <option value={releaseAddressNo}>저장된 주소록 (#{releaseAddressNo})</option>
                  )}
                  {effectiveReleaseBooks.map((b) => (
                    <option key={b.addressBookNo} value={String(b.addressBookNo)}>
                      {b.name} — {b.baseAddress}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="ss-release-addr"
                  type="number"
                  value={releaseAddressNo}
                  onChange={(e) => setReleaseAddressNo(e.target.value)}
                  placeholder="연결 테스트로 자동 불러오기"
                  className="w-full min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900 tabular-nums placeholder:text-slate-400 placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                />
              )}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="ss-return-addr"
                className="block text-xs font-bold text-slate-700"
              >
                반품지 주소록
              </label>
              {addressBooks.length > 0 ? (
                <select
                  id="ss-return-addr"
                  value={returnAddressNo}
                  onChange={(e) => setReturnAddressNo(e.target.value)}
                  className="w-full min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition cursor-pointer"
                >
                  <option value="">반품지 선택</option>
                  {!hasSavedReturnInList && (
                    <option value={returnAddressNo}>저장된 주소록 (#{returnAddressNo})</option>
                  )}
                  {effectiveReturnBooks.map((b) => (
                    <option key={b.addressBookNo} value={String(b.addressBookNo)}>
                      {b.name} — {b.baseAddress}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="ss-return-addr"
                  type="number"
                  value={returnAddressNo}
                  onChange={(e) => setReturnAddressNo(e.target.value)}
                  placeholder="연결 테스트로 자동 불러오기"
                  className="w-full min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900 tabular-nums placeholder:text-slate-400 placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                />
              )}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="ss-bundle-group"
                className="block text-xs font-bold text-slate-700"
              >
                배송비 묶음그룹 (선택)
              </label>
              {bundleGroups.length > 0 ? (
                <select
                  id="ss-bundle-group"
                  value={bundleGroupId}
                  onChange={(e) => setBundleGroupId(e.target.value)}
                  className="w-full min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition cursor-pointer"
                >
                  <option value="">사용 안 함 (개별 배송)</option>
                  {!hasSavedBundleInList && (
                    <option value={bundleGroupId}>저장된 그룹 (#{bundleGroupId})</option>
                  )}
                  {bundleGroups.map((g) => (
                    <option key={g.id} value={String(g.id)}>
                      {g.name}
                      {g.baseFee !== undefined ? ` (${g.baseFee.toLocaleString()}원)` : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="ss-bundle-group"
                  type="number"
                  value={bundleGroupId}
                  onChange={(e) => setBundleGroupId(e.target.value)}
                  placeholder="미사용 시 비워두기"
                  className="w-full min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900 tabular-nums placeholder:text-slate-400 placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
                />
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="ss-delivery-company" className="block text-xs font-bold text-slate-700">
                기본 택배사
              </label>
              <select
                id="ss-delivery-company"
                value={naverDeliveryCompany}
                onChange={(e) => setNaverDeliveryCompany(e.target.value)}
                className="w-full min-h-10 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition cursor-pointer"
              >
                {!SMARTSTORE_DELIVERY_COMPANIES.some((c) => c.code === naverDeliveryCompany) && (
                  <option value={naverDeliveryCompany}>{naverDeliveryCompany}</option>
                )}
                {SMARTSTORE_DELIVERY_COMPANIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ss-ship-fee" className="block text-xs font-bold text-slate-700">
                기본 배송비 (원)
              </label>
              <input
                id="ss-ship-fee"
                type="number"
                min={0}
                value={naverShippingFee}
                onChange={(e) => setNaverShippingFee(e.target.value)}
                className="w-full min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ss-return-fee" className="block text-xs font-bold text-slate-700">
                반품 배송비 (원)
              </label>
              <input
                id="ss-return-fee"
                type="number"
                min={0}
                value={naverReturnFee}
                onChange={(e) => setNaverReturnFee(e.target.value)}
                className="w-full min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ss-exchange-fee" className="block text-xs font-bold text-slate-700">
                교환 배송비 (원)
              </label>
              <input
                id="ss-exchange-fee"
                type="number"
                min={0}
                value={naverExchangeFee}
                onChange={(e) => setNaverExchangeFee(e.target.value)}
                className="w-full min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="ss-as-tel" className="block text-xs font-bold text-slate-700">
                A/S 전화번호
              </label>
              <input
                id="ss-as-tel"
                type="text"
                value={afterServiceTel}
                onChange={(e) => setAfterServiceTel(e.target.value)}
                placeholder="예: 010-1234-5678"
                className="w-full min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ss-store-url" className="block text-xs font-bold text-slate-700">
                내 스토어 주소 (바로가기용, 선택)
              </label>
              <input
                id="ss-store-url"
                type="url"
                value={storeChannelUrl}
                onChange={(e) => setStoreChannelUrl(e.target.value)}
                placeholder="예: https://smartstore.naver.com/myshop"
                className="w-full min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-end">
            <div className="space-y-1.5">
              <label htmlFor="ss-as-guide" className="block text-xs font-bold text-slate-700">
                A/S 안내 문구 (선택)
              </label>
              <input
                id="ss-as-guide"
                type="text"
                value={afterServiceGuide}
                onChange={(e) => setAfterServiceGuide(e.target.value)}
                placeholder="예: 빈티지 특성상 구매 전 실측을 확인해 주세요."
                className="w-full min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
              />
            </div>

            <label className="min-h-10 px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50/70 inline-flex items-center gap-2.5 text-xs font-bold text-slate-800 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={naverShoppingRegistration}
                onChange={(e) => setNaverShoppingRegistration(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 cursor-pointer shrink-0"
              />
              <span>네이버쇼핑 검색 노출</span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="min-h-10 px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50/70 inline-flex items-center gap-2.5 text-xs font-bold text-slate-800 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={naverAutoSyncOrders}
                onChange={(e) => setNaverAutoSyncOrders(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 cursor-pointer shrink-0"
              />
              <span>결제완료 주문·배송지 자동 수집 (3분 주기)</span>
            </label>
            <label className="min-h-10 px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50/70 inline-flex items-center gap-2.5 text-xs font-bold text-slate-800 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={naverAutoCleanupOnSold}
                onChange={(e) => setNaverAutoCleanupOnSold(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 cursor-pointer shrink-0"
              />
              <span>스마트스토어 판매 감지 시 타 마켓 자동 삭제</span>
            </label>
          </div>
        </div>

        {/* 저장 푸터 */}
        <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs text-slate-500">
            저장 후 워크스페이스 상단 바에서 스마트스토어 등록 · 가격동기화 · 삭제를 바로 실행합니다.
          </p>
          <button
            type="button"
            disabled={savingNaver}
            onClick={() => void handleSaveSmartStore()}
            className="min-h-10 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-55 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 shadow-2xs transition cursor-pointer"
          >
            <Settings2 className="w-3.5 h-3.5 shrink-0" />
            <span>{savingNaver ? '저장 중...' : '스마트스토어 연동 저장'}</span>
          </button>
        </div>
      </div>

      {/* 2. 대량등록 엑셀 내보내기 */}
      <div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-2xs space-y-5">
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
              value={excelShippingFee}
              onChange={(e) => setExcelShippingFee(e.target.value)}
              className="w-28 min-h-10 px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-5 rounded-2xl border border-slate-200 bg-slate-50/60 flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <MarketLogo market="bunjang" size="md" />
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
                <MarketLogo market="smartstore" size="md" />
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
                <MarketLogo market="cafe24" size="md" />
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

      {/* 3. 카페24 Open API 사전 설정 */}
      <div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 space-y-3.5 shadow-2xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <MarketLogo market="cafe24" size="md" />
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
        <div className="flex flex-col sm:flex-row gap-2 max-w-xl">
          <input
            type="text"
            value={cafe24MallId}
            onChange={(e) => setCafe24MallId(e.target.value)}
            placeholder="카페24 몰 아이디 (예: myvintageshop)"
            className="flex-1 min-w-0 min-h-10 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/15 focus:border-emerald-600 transition"
          />
          <button
            type="button"
            onClick={() => void handleSaveCafe24Config()}
            className="min-h-10 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            <Settings2 className="w-3.5 h-3.5 shrink-0" />
            <span>저장</span>
          </button>
        </div>
      </div>
    </div>
  );
}
