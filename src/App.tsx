import { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { WifiOff, RefreshCw, LogOut } from 'lucide-react';
import { apiFetch, getAuthToken, isAuthInvalidError, setAuthToken } from './lib/api';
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
import { ProductListPage, type ProductViewMode } from './pages/ProductListPage';
import { PcHelperPage } from './pages/PcHelperPage';
import { ShippingPage } from './pages/ShippingPage';
import { SalesStatsPage } from './pages/SalesStatsPage';
import { SettingsPage, type SettingsTabKey } from './pages/SettingsPage';
import { AdminPage } from './pages/AdminPage';
import { ProductUploadModal } from './components/ProductUploadModal';
import { ProductEditDrawer } from './components/ProductEditDrawer';
import { AiFittingModal } from './components/AiFittingModal';
import { QrPairingModal } from './components/QrPairingModal';
import { MobileApp } from './mobile/MobileApp';
import { UniversalQuickUploadModal } from './mobile/UniversalQuickUploadModal';

function RootController() {
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();

  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [connectionLost, setConnectionLost] = useState(false);
  const [activeMenu, setActiveMenu] = useState<StudioMenuKey>('products');
  const [settingsTab, setSettingsTab] = useState<SettingsTabKey>('channels');
  const [settingsTabTick, setSettingsTabTick] = useState(0);

  const [products, setProducts] = useState<ProductItem[]>([]);
  const [orders, setOrders] = useState<ShippingOrderItem[]>([]);
  const [analyzingCount, setAnalyzingCount] = useState(0);

  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadModalMode, setUploadModalMode] = useState<'checklist' | 'sample'>('checklist');
  const [productViewMode, setProductViewMode] = useState<ProductViewMode>('table');
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductItem | null>(null);
  const [fittingProduct, setFittingProduct] = useState<ProductItem | null>(null);
  const [quickSaveProduct, setQuickSaveProduct] = useState<ProductItem | null>(null);

  const lastCatalogTsRef = useRef<number>(0);
  const loadInFlightRef = useRef<Promise<void> | null>(null);

  const loadFullData = useCallback(async () => {
    if (!getAuthToken()) return;
    // 동시 중복 호출 시 진행 중인 요청을 재사용해 불필요한 트래픽과 상태 경합을 방지합니다.
    if (loadInFlightRef.current) return loadInFlightRef.current;

    const task = (async () => {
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
        setConnectionLost(false);
      } catch (err) {
        if (isAuthInvalidError(err)) {
          // 401/403으로 명확한 인증 무효가 반환된 경우에만 세션을 종료합니다.
          setAuthToken('');
          setUser(null);
          setConnectionLost(false);
        } else {
          // 네트워크 단절(0)·배포 중(502/503/504)·일시 오류(500)에서는 세션을 유지합니다.
          setConnectionLost(true);
        }
      } finally {
        loadInFlightRef.current = null;
      }
    })();

    loadInFlightRef.current = task;
    return task;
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
        setSettingsTab('general');
        setSettingsTabTick((n) => n + 1);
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

  // 일시 장애 자동 재연결 타이머 (토큰 유지 상태에서 4초 간격 재시도)
  useEffect(() => {
    if (!connectionLost) return;
    if (!getAuthToken()) return;
    const timer = setInterval(() => {
      if (!getAuthToken()) return;
      void loadFullData();
    }, 4000);
    return () => clearInterval(timer);
  }, [connectionLost, loadFullData]);

  // 화면 복귀(visibilitychange) · 온라인 복구(online) 시 즉시 재동기화
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (!getAuthToken()) return;
      void loadFullData();
    };
    const handleOnline = () => {
      if (!getAuthToken()) return;
      void loadFullData();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, [loadFullData]);

  // 변경 감지 조건부 경량 폴링 (catalogUpdatedAt 변경 또는 AI 분석 중일 때만 목록 재조회)
  const isLoggedIn = Boolean(user);
  useEffect(() => {
    if (!isLoggedIn) return;
    const timer = setInterval(async () => {
      try {
        const sync = await apiFetch<{
          catalogUpdatedAt: number;
          analyzingCount: number;
          analysisCredits: number;
          fittingCredits: number;
        }>('/api/products/sync-state');

        setConnectionLost(false);
        setAnalyzingCount(sync.analyzingCount);
        setUser((prev) => {
          if (!prev) return prev;
          if (
            prev.analysisCredits === sync.analysisCredits &&
            prev.fittingCredits === sync.fittingCredits
          ) {
            return prev;
          }
          return {
            ...prev,
            analysisCredits: sync.analysisCredits,
            fittingCredits: sync.fittingCredits,
          };
        });

        if (sync.catalogUpdatedAt !== lastCatalogTsRef.current) {
          lastCatalogTsRef.current = sync.catalogUpdatedAt;
          const prodRes = await apiFetch<{ items: ProductItem[] }>('/api/products');
          setProducts(prodRes.items);
        }
      } catch (err) {
        if (isAuthInvalidError(err)) {
          setAuthToken('');
          setUser(null);
          setConnectionLost(false);
        } else {
          setConnectionLost(true);
        }
      }
    }, 3500);
    return () => clearInterval(timer);
  }, [isLoggedIn]);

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
    setConnectionLost(false);
    setUser(u);
    void loadFullData();
  };

  // 부팅 중 일시 단절로 user가 아직 비어 있더라도 토큰이 존재하면 랜딩 화면으로 튕기지 않고 재연결 대기
  if (!user && Boolean(getAuthToken()) && connectionLost) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl shadow-2xs p-6 text-center space-y-4">
          <div className="w-11 h-11 rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center mx-auto">
            <WifiOff className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-extrabold text-slate-900">
              서버에 다시 연결하는 중입니다
            </h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              로그인은 유지되며 연결이 복구되면 자동으로 입장합니다.
            </p>
          </div>
          <div className="flex flex-col gap-2 pt-1">
            <button
              type="button"
              onClick={() => void loadFullData()}
              className="w-full min-h-10 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
            >
              <RefreshCw className="w-4 h-4 shrink-0" />
              <span>지금 다시 시도</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthToken('');
                setUser(null);
                setConnectionLost(false);
              }}
              className="w-full min-h-10 px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap transition cursor-pointer"
            >
              <LogOut className="w-4 h-4 shrink-0" />
              <span>로그아웃</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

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

  // 취소 주문(canceled)은 발송대기 배지 숫자에 포함되지 않도록 pending 상태만 집계합니다.
  const pendingShippingCount = orders.filter((o) => o.shippingStatus === 'pending').length;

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
            connectionLost={connectionLost}
            onRetryConnection={() => void loadFullData()}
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
              onSelectMenu={(menu) => {
                if (menu === 'settings') {
                  setSettingsTab('channels');
                  setSettingsTabTick((n) => n + 1);
                }
                if (menu === 'shipping' || menu === 'analytics') {
                  void loadFullData();
                }
                setActiveMenu(menu);
              }}
              onOpenUploadModal={() => {
                setUploadModalMode('checklist');
                setUploadModalOpen(true);
              }}
              onOpenQrModal={() => setQrModalOpen(true)}
              onLogout={() => {
                setAuthToken('');
                setUser(null);
                setConnectionLost(false);
              }}
            >
              {activeMenu === 'products' && (
                <ProductListPage
                  products={products}
                  viewMode={productViewMode}
                  onChangeViewMode={setProductViewMode}
                  onRefresh={() => void loadFullData()}
                  onOpenUploadModal={(mode = 'checklist') => {
                    setUploadModalMode(mode);
                    setUploadModalOpen(true);
                  }}
                  onEditProduct={(p) => setEditingProduct(p)}
                  onFittingProduct={(p) => setFittingProduct(p)}
                  onQuickShareDaangn={(p) => setQuickSaveProduct(p)}
                  onNavigateSettings={() => {
                    setSettingsTab('helper');
                    setSettingsTabTick((n) => n + 1);
                    setActiveMenu('settings');
                  }}
                />
              )}
              {activeMenu === 'shipping' && (
                <ShippingPage
                  orders={orders}
                  onRefreshOrders={() => void loadFullData()}
                />
              )}
              {activeMenu === 'analytics' && (
                <SalesStatsPage
                  orders={orders}
                  products={products}
                  onRefresh={() => void loadFullData()}
                />
              )}
              {activeMenu === 'settings' && (
                <SettingsPage
                  user={user}
                  initialTab={settingsTab}
                  initialTabVersion={settingsTabTick}
                  onSaved={(next) => setUser(next)}
                />
              )}
              {activeMenu === 'admin' && user.role === 'admin' && <AdminPage />}
            </WorkspaceLayout>

            <ProductUploadModal
              isOpen={uploadModalOpen}
              initialMode={uploadModalMode}
              onClose={() => setUploadModalOpen(false)}
              onUploaded={(createdCount = 1) => {
                setActiveMenu('products');
                setProductViewMode((prev) => (prev === 'directory' ? 'directory' : 'table'));
                setAnalyzingCount((prev) => Math.max(prev, createdCount));
                void loadFullData();
              }}
            />

            <ProductEditDrawer
              product={editingProduct ? products.find((p) => p.id === editingProduct.id) || editingProduct : null}
              onClose={() => setEditingProduct(null)}
              onSaved={(updated) => {
                setProducts((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
                void loadFullData();
              }}
              onOpenFitting={(p) => {
                setEditingProduct(null);
                setFittingProduct(p);
              }}
              onOpenQuickSave={(p) => setQuickSaveProduct(p)}
            />

            <AiFittingModal
              product={fittingProduct ? products.find((p) => p.id === fittingProduct.id) || fittingProduct : null}
              onClose={() => setFittingProduct(null)}
              onApplied={() => void loadFullData()}
            />

            <UniversalQuickUploadModal
              product={quickSaveProduct ? products.find((p) => p.id === quickSaveProduct.id) || quickSaveProduct : null}
              onClose={() => setQuickSaveProduct(null)}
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
