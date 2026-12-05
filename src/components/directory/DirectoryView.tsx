/**
 * [src/components/directory/DirectoryView.tsx]
 * 구제핏 탐색기형 디렉토리 뷰 메인 컨테이너
 *
 * 구조:
 * - 상단: DirectoryAddressBar(뒤로·앞으로·위로·브레드크럼·폴더 내 검색) + DirectoryToolbar(새 폴더·편집·정렬·보기)
 * - 본문: 좌측 FolderTree(lg+) + 가운데 DirectoryItemGrid(큰 아이콘/자세히 + 200개 페이징) + 우측 DirectoryDetailsPanel(xl+)
 * - 하단: DirectoryStatusBar + 모바일 DirectoryMobileSelectionBar
 *
 * 왜 products(필터 적용)와 allProducts(전체)를 둘 다 받는가:
 * - 가운데 목록과 트리 카운트는 상단 판매중/업로드 필터와 일치시켜야 혼란이 없고,
 * - 삭제 영향 계산과 다음 관리품번 중복 회피는 판매완료·숨김 상품까지 포함해 계산해야 안전하기 때문입니다.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import type { ProductFolder, ProductItem } from '../../../shared/types';
import { buildFolderPath, collectDescendantFolderIds, formatFolderPathLabel, getFolderDepth } from '../../../shared/productCodeRules';
import { setActiveFolder } from '../../lib/folderApi';
import { useToast } from '../ToastContext';
import { DirectoryAddressBar, type DirectoryCrumb } from './DirectoryAddressBar';
import { DirectoryContextMenu, type ContextMenuState } from './DirectoryContextMenu';
import { DirectoryDialogs, type DirectoryDialogState } from './DirectoryDialogs';
import { DirectoryDetailsPanel } from './DirectoryDetailsPanel';
import { DirectoryItemGrid } from './DirectoryItemGrid';
import { DirectoryMobileSelectionBar } from './DirectoryMobileSelectionBar';
import { DirectoryEmptyState, DirectoryStatusBar } from './DirectoryStatusBar';
import { DirectoryToolbar } from './DirectoryToolbar';
import { FolderTree } from './FolderTree';
import { BTN_SECONDARY, moveFoldersSequentially } from './directoryActions';
import { buildDirectoryCommands, resolveDirectoryUploadScope, resolveFolderTarget, type DirectoryUploadScope } from './directoryCommands';
import type { DirItemEvents } from './directoryItemEvents';
import {
  ALL_LOCATION,
  buildFolderIndex,
  DIRECTORY_PAGE_SIZE,
  effectiveParentId,
  folderKey,
  groupProductsByFolder,
  isFolderKey,
  locationFolderId,
  matchesDirectoryQuery,
  matchesFolderQuery,
  pickTopLevelFolderIds,
  productFolderId,
  productKey,
  ROOT_LOCATION,
  sortFolders,
  sortProducts,
  splitItemKeys,
  UNFILED_LOCATION,
  type DirSortDir,
  type DirSortKey,
  type DirViewStyle,
} from './directoryModel';
import { useDirectoryDragDrop } from './useDirectoryDragDrop';
import { useDirectoryMarquee } from './useDirectoryMarquee';
import { useDirectoryNavigation } from './useDirectoryNavigation';
import { useLongPress, useMediaQuery } from './useDirectoryPointer';
import { useDirectorySelection } from './useDirectorySelection';
import { useDirectoryShortcuts } from './useDirectoryShortcuts';
import { useFolderTreeData } from './useFolderTreeData';

export type { DirectoryUploadScope };

export interface DirectoryViewProps {
  /** 필터·검색이 적용된 현재 표시용 상품 목록 */
  products: ProductItem[];
  /** 판매완료 등 숨김 상품까지 포함한 전체 상품 목록 (삭제·품번 중복 계산용) */
  allProducts: ProductItem[];
  onRefresh: () => void;
  onEditProduct: (product: ProductItem) => void;
  onUploadScopeChange?: (scope: DirectoryUploadScope) => void;
  onRequestMarkSold?: (product: ProductItem) => void;
}

export function DirectoryView({
  products,
  allProducts,
  onRefresh,
  onEditProduct,
  onUploadScopeChange,
  onRequestMarkSold,
}: DirectoryViewProps) {
  const toast = useToast();
  const containerRef = useRef<HTMLElement>(null);
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const compact = useMediaQuery('(max-width: 1023px)');

  const { folders, settings, activeFolderId, loading, error, reload, setActiveFolderIdLocal } =
    useFolderTreeData();
  const { location, navigate, replace, back, forward, canBack, canForward } =
    useDirectoryNavigation(ROOT_LOCATION);

  const [inFolderQuery, setInFolderQuery] = useState('');
  const [sortKey, setSortKey] = useState<DirSortKey>('updated');
  const [sortDir, setSortDir] = useState<DirSortDir>('desc');
  const [viewStyle, setViewStyle] = useState<DirViewStyle>('icons');
  const [showDetailsPanel, setShowDetailsPanel] = useState(true);
  const [visibleLimit, setVisibleLimit] = useState(DIRECTORY_PAGE_SIZE);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [clipboardKeys, setClipboardKeys] = useState<string[]>([]);
  const [selectionMode, setSelectionMode] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dialog, setDialog] = useState<DirectoryDialogState>(null);

  const movingFoldersRef = useRef(false);
  const lastReloadAtRef = useRef(Date.now());
  const initializedActiveExpandRef = useRef(false);
  const prevCatalogCountRef = useRef(allProducts.length);

  const reloadFoldersAndCatalog = useCallback(async () => {
    lastReloadAtRef.current = Date.now();
    await reload();
    onRefresh();
  }, [reload, onRefresh]);

  // PC 대량등록 모달 등 외부에서 새 상품이 추가되면 작업 폴더·다음 일련번호도 최신화합니다.
  useEffect(() => {
    if (prevCatalogCountRef.current === allProducts.length) return;
    prevCatalogCountRef.current = allProducts.length;
    if (Date.now() - lastReloadAtRef.current < 1500) return;
    lastReloadAtRef.current = Date.now();
    void reload();
  }, [allProducts.length, reload]);

  const folderIndex = useMemo(() => buildFolderIndex(folders), [folders]);

  const productsById = useMemo(() => {
    const map = new Map<number, ProductItem>();
    for (const p of allProducts) map.set(p.id, p);
    return map;
  }, [allProducts]);

  const productsByFolder = useMemo(
    () => groupProductsByFolder(products, folderIndex.byId),
    [products, folderIndex.byId]
  );

  const folderCounts = useMemo(() => {
    const map = new Map<number | null, number>();
    productsByFolder.forEach((list, fid) => map.set(fid, list.length));
    return map;
  }, [productsByFolder]);

  const takenCodes = useMemo(() => {
    const set = new Set<string>();
    for (const p of allProducts) {
      const code = (p.productCode || '').trim().toUpperCase();
      if (code) set.add(code);
    }
    return set;
  }, [allProducts]);

  // 현재 보고 있던 폴더가 삭제되었으면 최상위(내 폴더)로 안전하게 복귀합니다.
  useEffect(() => {
    if (loading) return;
    if (location.kind === 'folder' && !folderIndex.byId.has(location.id)) {
      replace(ROOT_LOCATION);
    }
  }, [loading, location, replace, folderIndex.byId]);

  // 현재 폴더 또는 첫 로드 시 작업 폴더까지의 상위 트리를 자동으로 펼쳐 위치를 바로 보이게 합니다.
  useEffect(() => {
    if (location.kind !== 'folder') return;
    const ancestors = buildFolderPath(folders, location.id).slice(0, -1);
    if (ancestors.length === 0) return;
    setExpanded((prev) => {
      if (ancestors.every((a) => prev.has(a.id))) return prev;
      const next = new Set(prev);
      ancestors.forEach((a) => next.add(a.id));
      return next;
    });
  }, [location, folders]);

  useEffect(() => {
    if (initializedActiveExpandRef.current || folders.length === 0) return;
    initializedActiveExpandRef.current = true;
    if (activeFolderId === null) return;
    const ancestors = buildFolderPath(folders, activeFolderId).slice(0, -1);
    if (ancestors.length === 0) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      ancestors.forEach((a) => next.add(a.id));
      return next;
    });
  }, [folders, activeFolderId]);

  // 삭제·사라진 항목이 잘라내기 클립보드에 유령 키로 남지 않게 정리합니다.
  useEffect(() => {
    setClipboardKeys((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((k) => {
        const id = Number(k.slice(2));
        return isFolderKey(k) ? folderIndex.byId.has(id) : productsById.has(id);
      });
      return next.length === prev.length ? prev : next;
    });
  }, [folderIndex.byId, productsById]);

  // 현재 위치의 하위 폴더 · 상품 계산 (검색어가 있으면 현재 위치와 하위 폴더까지 검색)
  const { sortedFolders, sortedProducts } = useMemo(() => {
    const q = inFolderQuery.trim().toLowerCase();
    let rawFolders: ProductFolder[] = [];
    let rawProducts: ProductItem[] = [];

    if (location.kind === 'root') {
      if (q) {
        rawFolders = folders;
        rawProducts = products;
      } else {
        // 기본 루트(내 폴더): 최상위 폴더 + 아직 어떤 폴더에도 넣지 않은 미분류 상품만 표시
        rawFolders = folderIndex.childrenByParent.get(null) || [];
        rawProducts = productsByFolder.get(null) || [];
      }
    } else if (location.kind === 'folder') {
      if (q) {
        const subtreeIds = new Set(collectDescendantFolderIds(folders, location.id));
        rawFolders = folders.filter((f) => f.id !== location.id && subtreeIds.has(f.id));
        rawProducts = products.filter((p) => {
          const fid = productFolderId(p, folderIndex.byId);
          return fid !== null && subtreeIds.has(fid);
        });
      } else {
        rawFolders = folderIndex.childrenByParent.get(location.id) || [];
        rawProducts = productsByFolder.get(location.id) || [];
      }
    } else if (location.kind === 'unfiled') {
      rawFolders = [];
      rawProducts = productsByFolder.get(null) || [];
    } else {
      // 전체 상품(평면 모아보기): 폴더 카드를 옆에 중복 노출하지 않고 전체 상품만 표시
      rawFolders = [];
      rawProducts = products;
    }

    const filteredFolders = q ? rawFolders.filter((f) => matchesFolderQuery(f, q)) : rawFolders;
    const filteredProducts = q ? rawProducts.filter((p) => matchesDirectoryQuery(p, q)) : rawProducts;

    return {
      sortedFolders: sortFolders(filteredFolders, sortKey, sortDir),
      sortedProducts: sortProducts(filteredProducts, sortKey, sortDir),
    };
  }, [
    location,
    folders,
    folderIndex.byId,
    folderIndex.childrenByParent,
    products,
    productsByFolder,
    inFolderQuery,
    sortKey,
    sortDir,
  ]);

  const visibleProducts = useMemo(
    () => sortedProducts.slice(0, visibleLimit),
    [sortedProducts, visibleLimit]
  );
  const remainingProducts = Math.max(0, sortedProducts.length - visibleProducts.length);

  const orderedKeys = useMemo(
    () => [...sortedFolders.map((f) => folderKey(f.id)), ...sortedProducts.map((p) => productKey(p.id))],
    [sortedFolders, sortedProducts]
  );

  const { selected, selectWithModifiers, toggle, selectOnly, setSelectionKeys, selectAll, clear: clearSelection } =
    useDirectorySelection(orderedKeys);
  const cutKeysSet = useMemo(() => new Set(clipboardKeys), [clipboardKeys]);

  // 위치가 바뀌면 검색어 · 페이징 · 선택 · 메뉴를 초기화합니다(잘라내기 클립보드는 이동 목적이라 유지).
  const locationSig = location.kind === 'folder' ? `f:${location.id}` : location.kind;
  useEffect(() => {
    setInFolderQuery('');
    setVisibleLimit(DIRECTORY_PAGE_SIZE);
    clearSelection();
    setSelectionMode(false);
    setContextMenu(null);
  }, [locationSig, clearSelection]);

  useEffect(() => {
    setVisibleLimit(DIRECTORY_PAGE_SIZE);
  }, [inFolderQuery, sortKey, sortDir]);

  useEffect(() => {
    if (!compact) setSelectionMode(false);
  }, [compact]);

  const crumbs = useMemo<DirectoryCrumb[]>(() => {
    const list: DirectoryCrumb[] = [
      { key: 'root', label: '내 폴더', location: ROOT_LOCATION, dropFolderId: null },
    ];
    if (location.kind === 'unfiled') {
      list.push({ key: 'unfiled', label: '미분류', location: UNFILED_LOCATION, dropFolderId: null });
    } else if (location.kind === 'all') {
      list.push({ key: 'all', label: '전체 상품', location: ALL_LOCATION });
    } else if (location.kind === 'folder') {
      for (const f of buildFolderPath(folders, location.id)) {
        list.push({
          key: folderKey(f.id),
          label: f.name,
          location: { kind: 'folder', id: f.id },
          dropFolderId: f.id,
        });
      }
    }
    return list;
  }, [location, folders]);

  const canUp = location.kind !== 'root';

  // 현재 선택(상품·폴더+하위 폴더 포함) 및 현재 위치 상품 범위를 상단 5대 채널 업로드 바·엑셀과 동기화합니다.
  const uploadScope = useMemo<DirectoryUploadScope>(
    () =>
      resolveDirectoryUploadScope({
        selected,
        products,
        folders,
        folderById: folderIndex.byId,
        sortedProducts,
        scopeLabel: crumbs[crumbs.length - 1]?.label || '내 폴더',
      }),
    [selected, products, folders, folderIndex.byId, sortedProducts, crumbs]
  );

  const onUploadScopeChangeRef = useRef(onUploadScopeChange);
  onUploadScopeChangeRef.current = onUploadScopeChange;
  const lastEmittedScopeRef = useRef<DirectoryUploadScope | null>(null);

  useEffect(() => {
    const prev = lastEmittedScopeRef.current;
    const sameIds =
      prev !== null &&
      prev.selectedProductIds.length === uploadScope.selectedProductIds.length &&
      prev.selectedProductIds.every((id, idx) => id === uploadScope.selectedProductIds[idx]);
    if (
      prev &&
      sameIds && prev.hasExplicitSelection === uploadScope.hasExplicitSelection &&
      prev.selectionLabel === uploadScope.selectionLabel &&
      prev.scopeLabel === uploadScope.scopeLabel &&
      prev.scopeProducts === uploadScope.scopeProducts
    ) {
      return;
    }
    lastEmittedScopeRef.current = uploadScope;
    onUploadScopeChangeRef.current?.(uploadScope);
  }, [uploadScope]);
  const handleUp = useCallback(() => {
    if (location.kind === 'root') return;
    if (location.kind === 'unfiled' || location.kind === 'all') {
      navigate(ROOT_LOCATION);
      return;
    }
    const current = folderIndex.byId.get(location.id);
    const parentId = current ? effectiveParentId(current, folderIndex.byId) : null;
    navigate(parentId !== null ? { kind: 'folder', id: parentId } : ROOT_LOCATION);
  }, [location, navigate, folderIndex.byId]);

  const currentDepth = location.kind === 'folder' ? getFolderDepth(folders, location.id) : 0;

  const focusContainer = useCallback(() => {
    const el = containerRef.current;
    if (el && document.activeElement !== el) el.focus({ preventScroll: true });
  }, []);

  /** 붙여넣기 · 드래그 · 이동 메뉴 공통 이동 실행기 */
  const requestMove = useCallback(
    async (
      keys: string[],
      targetFolderId: number | null,
      opts: { pickTarget: boolean; fromClipboard: boolean }
    ) => {
      const { folderIds, productIds } = splitItemKeys(keys);
      const topFolderIds = pickTopLevelFolderIds(folders, folderIds);

      if (opts.pickTarget) {
        if (topFolderIds.length === 0 && productIds.length === 0) return;
        setDialog({
          kind: 'move',
          folderIds: topFolderIds,
          productIds,
          targetId: targetFolderId,
          pickTarget: true,
          fromClipboard: opts.fromClipboard,
        });
        return;
      }

      const productIdSet = new Set(productIds);
      const movingProducts = allProducts.filter(
        (p) => productIdSet.has(p.id) && productFolderId(p, folderIndex.byId) !== targetFolderId
      );
      const movingFolderIds = topFolderIds.filter((id) => {
        const f = folderIndex.byId.get(id);
        return Boolean(f && effectiveParentId(f, folderIndex.byId) !== targetFolderId);
      });

      if (movingProducts.length === 0 && movingFolderIds.length === 0) {
        toast.info('이미 같은 위치에 있습니다.');
        return;
      }

      // 상품이 1건이라도 포함되면 품번 재발급/유지 선택 확인창을 엽니다.
      if (movingProducts.length > 0) {
        setDialog({
          kind: 'move',
          folderIds: movingFolderIds,
          productIds: movingProducts.map((p) => p.id),
          targetId: targetFolderId,
          pickTarget: false,
          fromClipboard: opts.fromClipboard,
        });
        return;
      }

      // 폴더만 이동할 때는 순환·깊이 사전 검사 후 바로 실행합니다.
      if (movingFoldersRef.current) return;
      movingFoldersRef.current = true;
      try {
        const res = await moveFoldersSequentially(folders, movingFolderIds, targetFolderId);
        const targetLabel =
          targetFolderId === null ? '내 폴더(최상위)' : formatFolderPathLabel(folders, targetFolderId);
        if (res.movedCount > 0) {
          toast.success(`폴더 ${res.movedCount}개 이동`, `대상: ${targetLabel}`);
        }
        if (res.errors.length > 0) {
          toast.error('일부 폴더를 옮기지 못했습니다', res.errors.slice(0, 3).join(' / '));
        }
        if (res.movedCount > 0) {
          if (opts.fromClipboard) setClipboardKeys([]);
          clearSelection();
          setSelectionMode(false);
          await reloadFoldersAndCatalog();
        }
      } finally {
        movingFoldersRef.current = false;
      }
    },
    [folders, allProducts, folderIndex.byId, toast, clearSelection, reloadFoldersAndCatalog]
  );

  const openSingleKey = useCallback(
    (key: string) => {
      const id = Number(key.slice(2));
      if (!Number.isFinite(id)) return;
      if (isFolderKey(key)) {
        navigate({ kind: 'folder', id });
        return;
      }
      const product = productsById.get(id);
      if (product) onEditProduct(product);
    },
    [navigate, productsById, onEditProduct]
  );

  const singleSelectedProduct = useMemo(() => {
    if (selected.size !== 1) return null;
    const single = Array.from(selected)[0];
    if (!single || isFolderKey(single)) return null;
    return productsById.get(Number(single.slice(2))) || null;
  }, [selected, productsById]);

  const commands = useMemo(
    () =>
      buildDirectoryCommands({
        location,
        selectedKeys: selected,
        selectedProduct: singleSelectedProduct,
        canMarkSold: Boolean(onRequestMarkSold),
        clipboardCount: clipboardKeys.length,
        currentDepth,
        activeFolderId,
        handlers: {
          open: () => {
            const single = Array.from(selected)[0];
            if (single) openSingleKey(single);
          },
          newFolder: () => {
            const parentId = location.kind === 'folder' ? location.id : null;
            setDialog({ kind: 'settings', mode: { kind: 'create', parentId } });
          },
          cut: () => {
            if (selected.size === 0) return;
            const keys = Array.from(selected);
            setClipboardKeys(keys);
            toast.info(
              `${keys.length}개 항목을 잘라냈습니다.`,
              compact ? '옮길 폴더에서 붙여넣기하세요.' : '옮길 폴더에서 Ctrl+V로 붙여넣기하세요.'
            );
            if (compact) {
              setSelectionMode(false);
              clearSelection();
            }
          },
          paste: () => {
            if (clipboardKeys.length === 0 || location.kind === 'all') return;
            void requestMove(clipboardKeys, locationFolderId(location), {
              pickTarget: false,
              fromClipboard: true,
            });
          },
          rename: () => {
            const single = Array.from(selected)[0];
            if (!single) return;
            const id = Number(single.slice(2));
            if (isFolderKey(single)) {
              const folder = folderIndex.byId.get(id);
              if (folder) setDialog({ kind: 'rename', folder });
            } else {
              const product = productsById.get(id);
              if (product) onEditProduct(product);
            }
          },
          markSold: () => {
            if (singleSelectedProduct && onRequestMarkSold) {
              onRequestMarkSold(singleSelectedProduct);
            }
          },
          delete: () => {
            const { folderIds, productIds } = splitItemKeys(selected);
            if (folderIds.length === 0 && productIds.length === 0) return;
            setDialog({
              kind: 'delete',
              folderIds: pickTopLevelFolderIds(folders, folderIds),
              productIds,
            });
          },
          move: () => {
            const keys = Array.from(selected);
            if (keys.length === 0) return;
            void requestMove(keys, locationFolderId(location), {
              pickTarget: true,
              fromClipboard: false,
            });
          },
          setActive: () => {
            const targetId = resolveFolderTarget(location, selected);
            const nextId = targetId !== null && targetId !== activeFolderId ? targetId : null;
            if (nextId === activeFolderId) return;
            void (async () => {
              try {
                await setActiveFolder(nextId);
                setActiveFolderIdLocal(nextId);
                toast.success(
                  nextId !== null ? `작업 폴더를 '${formatFolderPathLabel(folders, nextId)}'(으)로 지정했습니다.` : '작업 폴더 지정을 해제했습니다.',
                  nextId !== null ? '새 상품 등록 시 이 폴더에 자동 저장됩니다.' : '새 상품 등록 시 미분류(기본)로 저장됩니다.'
                );
                await reloadFoldersAndCatalog();
              } catch (err: any) {
                toast.error('작업 폴더를 변경하지 못했습니다', err?.message || '잠시 후 다시 시도하세요.');
              }
            })();
          },
          folderSettings: () => {
            const targetId = resolveFolderTarget(location, selected);
            setDialog({
              kind: 'settings',
              mode: targetId !== null ? { kind: 'edit', folderId: targetId } : { kind: 'rules' },
            });
          },
        },
      }),
    [
      location,
      selected,
      singleSelectedProduct,
      onRequestMarkSold,
      clipboardKeys,
      currentDepth,
      activeFolderId,
      openSingleKey,
      toast,
      compact,
      clearSelection,
      requestMove,
      folderIndex.byId,
      productsById,
      onEditProduct,
      folders,
      setActiveFolderIdLocal,
      reloadFoldersAndCatalog,
    ]
  );

  const handleDropItems = useCallback(
    (keys: string[], targetFolderId: number | null) => {
      void requestMove(keys, targetFolderId, { pickTarget: false, fromClipboard: false });
    },
    [requestMove]
  );

  const drag = useDirectoryDragDrop({
    folders,
    folderIndex,
    productsById,
    selected,
    onSelectOnly: selectOnly,
    onDropItems: handleDropItems,
  });

  const longPress = useLongPress((key) => {
    setSelectionMode(true);
    toggle(key);
  });

  const handleMarqueeChange = useCallback(
    (keys: Iterable<string>) => {
      setContextMenu(null);
      focusContainer();
      setSelectionKeys(keys);
    },
    [focusContainer, setSelectionKeys]
  );

  const marquee = useDirectoryMarquee({
    containerRef: contentScrollRef,
    enabled: !compact && !selectionMode && dialog === null,
    selected,
    onChangeSelection: handleMarqueeChange,
  });

  const handleEscape = useCallback(() => {
    if (contextMenu) {
      setContextMenu(null);
      return;
    }
    if (clipboardKeys.length > 0) {
      setClipboardKeys([]);
      return;
    }
    if (selected.size > 0 || selectionMode) {
      clearSelection();
      setSelectionMode(false);
    }
  }, [contextMenu, clipboardKeys.length, selected.size, selectionMode, clearSelection]);

  const handleKeyDown = useDirectoryShortcuts({
    enabled: dialog === null,
    commands,
    canBack,
    canForward,
    canUp,
    onBack: back,
    onForward: forward,
    onUp: handleUp,
    onSelectAll: selectAll,
    onEscape: handleEscape,
  });

  const handleItemClick = useCallback(
    (key: string, e: ReactMouseEvent) => {
      setContextMenu(null);
      focusContainer();
      if (longPress.consumeFired()) return;

      if (selectionMode) {
        toggle(key);
        return;
      }

      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        selectWithModifiers(key, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey });
        return;
      }

      // 모바일·터치 일반 모드에서는 탭 한 번으로 폴더 진입 / 상품 상세 편집을 엽니다.
      if (compact || longPress.isTouch()) {
        openSingleKey(key);
        return;
      }

      // PC에서는 썸네일·본문 어디를 클릭해도 선택만 수행하고, 상세 편집은 더블클릭으로 엽니다.
      selectOnly(key);
    },
    [focusContainer, longPress, selectionMode, toggle, selectWithModifiers, compact, openSingleKey, selectOnly]
  );

  const handleItemDoubleClick = useCallback(
    (key: string) => {
      if (selectionMode) return;
      openSingleKey(key);
    },
    [selectionMode, openSingleKey]
  );

  const handleItemContextMenu = useCallback(
    (key: string, e: ReactMouseEvent) => {
      e.preventDefault();
      focusContainer();
      if (!selected.has(key)) selectOnly(key);
      setContextMenu({ x: e.clientX, y: e.clientY, kind: 'item' });
    },
    [focusContainer, selected, selectOnly]
  );

  const itemEvents = useMemo<DirItemEvents>(
    () => ({
      draggable: !compact && !selectionMode,
      onItemClick: handleItemClick,
      onItemDoubleClick: handleItemDoubleClick,
      onItemContextMenu: handleItemContextMenu,
      onItemDragStart: drag.handleDragStart,
      onItemDragEnd: drag.handleDragEnd,
      onItemPointerDown: longPress.start,
      onItemPointerMove: longPress.move,
      onItemPointerEnd: longPress.cancel,
      onFolderDragOver: (folderId, e) => drag.handleTargetDragOver(folderKey(folderId), folderId, e),
      onFolderDrop: drag.handleTargetDrop,
    }),
    [compact, selectionMode, handleItemClick, handleItemDoubleClick, handleItemContextMenu, drag, longPress]
  );

  const handleSortHeader = useCallback(
    (nextKey: DirSortKey) => {
      if (sortKey === nextKey) {
        setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      } else {
        setSortKey(nextKey);
        setSortDir(nextKey === 'name' || nextKey === 'code' ? 'asc' : 'desc');
      }
    },
    [sortKey]
  );

  const handleToggleTree = useCallback((id: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const totalItemsInView = sortedFolders.length + sortedProducts.length;
  const hasFolderTarget = resolveFolderTarget(location, selected) !== null;
  const showMobileBarSpace = compact && (selectionMode || clipboardKeys.length > 0);

  return (
    <section
      ref={containerRef}
      tabIndex={-1}
      aria-label="디렉토리 탐색기"
      onKeyDown={handleKeyDown}
      onDragLeave={drag.handleContainerDragLeave}
      className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden flex flex-col focus:outline-none"
    >
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 px-3 py-2 bg-rose-50 border-b border-rose-200 text-xs text-rose-700"
        >
          <span className="flex items-center gap-2 min-w-0 font-bold">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="truncate">{error}</span>
          </span>
          <button
            type="button"
            onClick={() => void reload()}
            className="h-8 px-2.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-100 text-rose-700 font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
            <span>다시 시도</span>
          </button>
        </div>
      )}

      <DirectoryAddressBar
        crumbs={crumbs}
        canBack={canBack}
        canForward={canForward}
        canUp={canUp}
        onBack={back}
        onForward={forward}
        onUp={handleUp}
        onNavigate={navigate}
        query={inFolderQuery}
        onQueryChange={setInFolderQuery}
        dropHoverKey={drag.dropHoverKey}
        onCrumbDragOver={drag.handleTargetDragOver}
        onCrumbDrop={drag.handleTargetDrop}
      />

      <DirectoryToolbar
        commands={commands}
        sortKey={sortKey}
        sortDir={sortDir}
        onSortKey={setSortKey}
        onSortDir={setSortDir}
        viewStyle={viewStyle}
        onViewStyle={setViewStyle}
        detailsOpen={showDetailsPanel}
        onToggleDetails={() => setShowDetailsPanel((v) => !v)}
      />

      <div className="flex min-h-[480px] lg:h-[calc(100vh-12.5rem)] lg:min-h-[540px] lg:max-h-[900px]">
        <aside className="hidden lg:flex flex-col w-48 xl:w-52 shrink-0 border-r border-slate-200 bg-slate-50/40">
          <FolderTree
            index={folderIndex}
            counts={folderCounts}
            totalCount={products.length}
            location={location}
            activeFolderId={activeFolderId}
            expanded={expanded}
            loading={loading}
            dropHoverKey={drag.dropHoverKey}
            onToggle={handleToggleTree}
            onNavigate={navigate}
            onNodeDragOver={drag.handleTargetDragOver}
            onNodeDrop={drag.handleTargetDrop}
          />
        </aside>

        <div
          ref={contentScrollRef}
          onMouseDown={marquee.handleMouseDown}
          onClick={() => {
            if (marquee.consumeMarqueeClick()) return;
            setContextMenu(null);
            focusContainer();
            if (!selectionMode) clearSelection();
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            focusContainer();
            clearSelection();
            setContextMenu({ x: e.clientX, y: e.clientY, kind: 'background' });
          }}
          className={`flex-1 min-w-0 overflow-auto p-2.5 sm:p-3 ${showMobileBarSpace ? 'pb-28' : ''}`}
        >
          {loading && folders.length === 0 && products.length === 0 ? (
            <div className="h-full min-h-[260px] flex items-center justify-center text-xs font-semibold text-slate-400">
              폴더와 상품을 불러오는 중...
            </div>
          ) : totalItemsInView === 0 ? (
            <DirectoryEmptyState
              location={location}
              query={inFolderQuery}
              canCreateFolder={commands.newFolder.enabled}
              onClearQuery={() => setInFolderQuery('')}
              onCreateFolder={commands.newFolder.run}
            />
          ) : (
            <>
              <DirectoryItemGrid
                folders={sortedFolders}
                products={visibleProducts}
                viewStyle={viewStyle}
                compact={compact}
                selected={selected}
                cutKeys={cutKeysSet}
                selectionMode={selectionMode}
                activeFolderId={activeFolderId}
                folderCounts={folderCounts}
                dropHoverKey={drag.dropHoverKey}
                sortKey={sortKey}
                sortDir={sortDir}
                onSortHeader={handleSortHeader}
                events={itemEvents}
              />

              {remainingProducts > 0 && (
                <div className="pt-4 pb-2 flex justify-center">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setVisibleLimit((prev) => prev + DIRECTORY_PAGE_SIZE);
                    }}
                    className={BTN_SECONDARY}
                  >
                    <span>더 보기 (남은 상품 {remainingProducts.toLocaleString()}개)</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {showDetailsPanel && (
          <DirectoryDetailsPanel
            location={location}
            selected={selected}
            folders={folders}
            folderIndex={folderIndex}
            folderCounts={folderCounts}
            allProducts={allProducts}
            productsById={productsById}
            totalVisibleProducts={products.length}
            settings={settings}
            activeFolderId={activeFolderId}
            takenCodes={takenCodes}
            commands={commands}
            onEditProduct={onEditProduct}
            onOpenFolder={(id) => navigate({ kind: 'folder', id })}
            onRequestMarkSold={onRequestMarkSold}
          />
        )}
      </div>

      <DirectoryStatusBar
        totalCount={totalItemsInView}
        selectedCount={selected.size}
        clipboardCount={clipboardKeys.length}
        viewStyle={viewStyle}
        onViewStyle={setViewStyle}
        onClearClipboard={() => setClipboardKeys([])}
      />

      {marquee.marqueeRect && (
        <div
          aria-hidden="true"
          style={marquee.marqueeRect}
          className="fixed pointer-events-none z-30 rounded border border-emerald-600 bg-emerald-500/15"
        />
      )}

      {contextMenu && (
        <DirectoryContextMenu
          state={contextMenu}
          commands={commands}
          hasFolderTarget={hasFolderTarget}
          hasVisibleItems={totalItemsInView > 0}
          onSelectAll={selectAll}
          onClose={() => setContextMenu(null)}
        />
      )}

      <DirectoryMobileSelectionBar
        selectionMode={selectionMode}
        selectedCount={selected.size}
        totalSelectableCount={totalItemsInView}
        clipboardCount={clipboardKeys.length}
        commands={commands}
        onSelectAll={selectAll}
        onCancelSelection={() => {
          clearSelection();
          setSelectionMode(false);
        }}
        onClearClipboard={() => setClipboardKeys([])}
      />

      <DirectoryDialogs
        dialog={dialog}
        folders={folders}
        settings={settings}
        allProducts={allProducts}
        takenCodes={takenCodes}
        onClose={() => {
          setDialog(null);
          focusContainer();
        }}
        onFolderSaved={() => {
          setDialog(null);
          void reloadFoldersAndCatalog();
          focusContainer();
        }}
        onMoved={(fromClipboard) => {
          if (fromClipboard) setClipboardKeys([]);
          setDialog(null);
          clearSelection();
          setSelectionMode(false);
          void reloadFoldersAndCatalog();
          focusContainer();
        }}
        onDeleted={() => {
          setDialog(null);
          clearSelection();
          setSelectionMode(false);
          void reloadFoldersAndCatalog();
          focusContainer();
        }}
      />
    </section>
  );
}
