import { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { apiFetch, getAuthToken, setAuthToken } from './lib/api';
import {
  INITIAL_FREE_ANALYSIS_CREDITS,
  INITIAL_FREE_FITTING_CREDITS,
  type ProductItem,
  type ShippingOrderItem,
  type UserProfile,
} from '../shared/types';
import { ToastProvider, useToast } from './components/ToastContext';
import { AuthPage } from './pages/AuthPage';
import { LandingPage } from './pages/LandingPage';
import { WorkspaceLayout, type StudioMenuKey } from './components/WorkspaceLayout';
import { ProductListPage } from './pages/ProductListPage';
import { ChannelExportPage } from './pages/ChannelExportPage';
import { PcHelperPage } from './pages/PcHelperPage';
import { ShippingPage } from './pages/ShippingPage';
import { SettingsPage } from './pages/SettingsPage';
import { AdminPage } from './pages/AdminPage';
import { ProductUploadModal } from './components/ProductUploadModal';
import { ProductEditDrawer } from './components/ProductEditDrawer';
import { AiFittingModal } from './components/AiFittingModal';
import { QrPairingModal } from './components/QrPairingModal';
import { MobileApp } from './mobile/MobileApp';

function RootController() {
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();

  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [activeMenu, setActiveMenu] = useState<StudioMenuKey>('products');

  const [products, setProducts] = useState<ProductItem[]>([]);
  const [orders, setOrders] = useState<ShippingOrderItem[]>([]);
  const [analyzingCount, setAnalyzingCount] = useState(0);

  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadModalMode, setUploadModalMode] = useState<'checklist' | 'sample'>('checklist');
  const [productViewMode, setProductViewMode] = useState<'studio' | 'table'>('studio');
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductItem | null>(null);
  const [fittingProduct, setFittingProduct] = useState<ProductItem | null>(null);

  const lastCatalogTsRef = useRef<number>(0);

  const loadFullData = useCallback(async () => {
    if (!getAuthToken()) return;
    try {
      const [meRes, prodRes, shipRes] = await Promise.all([
        apiFetch<{ user: UserProfile }>('/api/auth/me'),
        apiFetch<{ items: ProductItem[]; catalogUpdatedAt: number }>('/api/products'),
        apiFetch<{ orders: ShippingOrderItem[] }>('/api/shipping/orders'),
      ]);
      setUser(meRes.user);
      setProducts(prodRes.items);
      setOrders(shipRes.orders);
      lastCatalogTsRef.current = prodRes.catalogUpdatedAt || Date.now();
    } catch {
      setAuthToken('');
      setUser(null);
    }
  }, []);

  // 초기 부팅 및 QR pairToken · 카카오 OAuth 해시 콜백 자동 로그인 처리
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const pairToken = params.get('pairToken');
    if (pairToken) {
      setAuthToken(pairToken);
      navigate('/m', { replace: true });
    }

    // 카카오 OAuth 콜백이 URL 해시(#kakaoToken=... / #kakaoLinked=1 / #kakaoError=...)로 전달된 경우
    // 토큰이 브라우저 히스토리나 Referer에 남지 않도록 즉시 추출 후 주소창에서 제거합니다.
    const rawHash = window.location.hash.replace(/^#/, '');
    if (rawHash) {
      const hashParams = new URLSearchParams(rawHash);
      const kakaoToken = hashParams.get('kakaoToken');
      const kakaoNew = hashParams.get('kakaoNew') === '1';
      const kakaoLinked = hashParams.get('kakaoLinked') === '1';
      const kakaoError = hashParams.get('kakaoError');

      if (kakaoLinked) {
        if (kakaoToken) {
          setAuthToken(kakaoToken);
        }
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        setActiveMenu('settings');
        toast.success(
          '카카오 계정이 연결되었습니다.',
          '이제 카카오 로그인과 아이디 로그인으로 동일한 매장에 입장할 수 있습니다.'
        );
      } else if (kakaoToken) {
        setAuthToken(kakaoToken);
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        if (kakaoNew) {
          toast.success(
            '카카오 계정으로 간편 가입 완료',
            `AI 상품분석 ${INITIAL_FREE_ANALYSIS_CREDITS}회 · 모델착샷 ${INITIAL_FREE_FITTING_CREDITS}회 무료 크레딧 지급, 구제로 계정 자동 연동`
          );
        } else {
          toast.success('카카오 계정으로 로그인되었습니다.');
        }
      } else if (kakaoError) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        toast.error('카카오 로그인 실패', kakaoError);
      }
    }

    if (!getAuthToken()) {
      setBooting(false);
      return;
    }

    loadFullData().finally(() => setBooting(false));
  }, []);

  // 변경 감지 조건부 경량 폴링 (catalogUpdatedAt 변경 또는 AI 분석 중일 때만 목록 재조회)
  useEffect(() => {
    if (!user) return;
    const timer = setInterval(async () => {
      try {
        const sync = await apiFetch<{
          catalogUpdatedAt: number;
          analyzingCount: number;
          analysisCredits: number;
          fittingCredits: number;
        }>('/api/products/sync-state');

        setAnalyzingCount(sync.analyzingCount);
        setUser((prev) =>
          prev
            ? {
                ...prev,
                analysisCredits: sync.analysisCredits,
                fittingCredits: sync.fittingCredits,
              }
            : prev
        );

        if (sync.catalogUpdatedAt !== lastCatalogTsRef.current) {
          lastCatalogTsRef.current = sync.catalogUpdatedAt;
          const prodRes = await apiFetch<{ items: ProductItem[] }>('/api/products');
          setProducts(prodRes.items);
        }
      } catch {}
    }, 3500);
    return () => clearInterval(timer);
  }, [user]);

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm font-bold text-slate-500">
        구제핏 워크스페이스 불러오는 중...
      </div>
    );
  }

  const handleAuthenticated = (u: UserProfile) => {
    // /login 단독 페이지에서 로그인한 경우 스튜디오 루트 주소로 정리합니다.
    if (window.location.pathname === '/login') {
      window.history.replaceState({}, '', '/');
      navigate('/', { replace: true });
    }
    setUser(u);
    void loadFullData();
  };

  if (!user) {
    return (
      <Routes>
        <Route
          path="/download"
          element={
            <div className="min-h-screen bg-slate-50 p-4 sm:p-8">
              <div className="max-w-4xl mx-auto">
                <PcHelperPage products={[]} onRefresh={() => {}} publicDownloadOnly />
              </div>
            </div>
          }
        />
        <Route
          path="/login"
          element={<AuthPage onAuthenticated={handleAuthenticated} />}
        />
        <Route
          path="*"
          element={<LandingPage onAuthenticated={handleAuthenticated} />}
        />
      </Routes>
    );
  }

  const pendingShippingCount = orders.filter((o) => o.shippingStatus !== 'shipped').length;

  return (
    <Routes>
      <Route
        path="/download"
        element={
          <div className="min-h-screen bg-slate-50 p-4 sm:p-8">
            <div className="max-w-4xl mx-auto">
              <PcHelperPage products={[]} onRefresh={() => {}} publicDownloadOnly />
            </div>
          </div>
        }
      />
      <Route
        path="/m"
        element={
          <MobileApp
            user={user}
            products={products}
            orders={orders}
            analyzingCount={analyzingCount}
            onRefreshAll={() => void loadFullData()}
          />
        }
      />
      <Route
        path="*"
        element={
          <>
            <WorkspaceLayout
              user={user}
              activeMenu={activeMenu}
              analyzingCount={analyzingCount}
              pendingShippingCount={pendingShippingCount}
              onSelectMenu={setActiveMenu}
              onOpenUploadModal={() => {
                setUploadModalMode('checklist');
                setUploadModalOpen(true);
              }}
              onOpenQrModal={() => setQrModalOpen(true)}
              onLogout={() => {
                setAuthToken('');
                setUser(null);
              }}
            >
              {activeMenu === 'products' && (
                <ProductListPage
                  products={products}
                  analyzingCount={analyzingCount}
                  viewMode={productViewMode}
                  onChangeViewMode={setProductViewMode}
                  onRefresh={() => void loadFullData()}
                  onOpenUploadModal={(mode = 'checklist') => {
                    setUploadModalMode(mode);
                    setUploadModalOpen(true);
                  }}
                  onEditProduct={(p) => setEditingProduct(p)}
                  onFittingProduct={(p) => setFittingProduct(p)}
                  onNavigateSettings={() => setActiveMenu('settings')}
                />
              )}
              {activeMenu === 'channels' && (
                <ChannelExportPage
                  user={user}
                  products={products}
                  onRefreshUser={() => void loadFullData()}
                  onRefreshProducts={() => void loadFullData()}
                />
              )}
              {activeMenu === 'shipping' && (
                <ShippingPage
                  orders={orders}
                  onRefreshOrders={() => void loadFullData()}
                />
              )}
              {activeMenu === 'settings' && (
                <SettingsPage user={user} onSaved={(next) => setUser(next)} />
              )}
              {activeMenu === 'admin' && user.role === 'admin' && <AdminPage />}
            </WorkspaceLayout>

            <ProductUploadModal
              isOpen={uploadModalOpen}
              initialMode={uploadModalMode}
              onClose={() => setUploadModalOpen(false)}
              onUploaded={(createdCount = 1) => {
                setActiveMenu('products');
                setProductViewMode('studio');
                setAnalyzingCount((prev) => Math.max(prev, createdCount));
                void loadFullData();
              }}
            />

            <ProductEditDrawer
              product={editingProduct}
              onClose={() => setEditingProduct(null)}
              onSaved={() => void loadFullData()}
              onOpenFitting={(p) => {
                setEditingProduct(null);
                setFittingProduct(p);
              }}
            />

            <AiFittingModal
              product={fittingProduct ? products.find((p) => p.id === fittingProduct.id) || fittingProduct : null}
              onClose={() => setFittingProduct(null)}
              onApplied={() => void loadFullData()}
            />

            <QrPairingModal isOpen={qrModalOpen} onClose={() => setQrModalOpen(false)} />
          </>
        }
      />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <RootController />
      </ToastProvider>
    </BrowserRouter>
  );
}
