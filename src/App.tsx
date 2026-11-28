import { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { apiFetch, getAuthToken, setAuthToken } from './lib/api';
import type { ProductItem, ShippingOrderItem, UserProfile } from '../shared/types';
import { ToastProvider } from './components/ToastContext';
import { AuthPage } from './pages/AuthPage';
import { WorkspaceLayout, type StudioMenuKey } from './components/WorkspaceLayout';
import { ProductListPage } from './pages/ProductListPage';
import { ChannelExportPage } from './pages/ChannelExportPage';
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

  // 초기 부팅 및 QR pairToken 자동 로그인 처리
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const pairToken = params.get('pairToken');
    if (pairToken) {
      setAuthToken(pairToken);
      navigate('/m', { replace: true });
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

  if (!user) {
    return (
      <AuthPage
        onAuthenticated={(u) => {
          setUser(u);
          void loadFullData();
        }}
      />
    );
  }

  const pendingShippingCount = orders.filter((o) => o.shippingStatus !== 'shipped').length;

  return (
    <Routes>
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
              product={fittingProduct}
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
