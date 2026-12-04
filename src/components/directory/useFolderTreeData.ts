/**
 * [src/components/directory/useFolderTreeData.ts]
 * 폴더 트리 · 품번 규칙 · 작업 폴더를 서버에서 받아 상태로 보관하는 훅
 *
 * 왜 이렇게 짰는가:
 * - 이동·생성·삭제 직후 여러 번 다시 불러올 수 있어, 늦게 도착한 옛 응답이
 *   최신 상태를 덮어쓰지 않도록 요청 번호(reqId)로 마지막 요청만 반영합니다.
 * - 서버 응답 일부가 비어 있어도 화면이 깨지지 않게 기본값으로 정규화합니다.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_PRODUCT_CODE_SETTINGS,
  type ProductCodeSettings,
  type ProductFolder,
} from '../../../shared/types';
import { normalizeProductCodeSettings } from '../../../shared/productCodeRules';
import { fetchFolderTree } from '../../lib/folderApi';

interface FolderTreeState {
  folders: ProductFolder[];
  settings: ProductCodeSettings;
  activeFolderId: number | null;
}

export function useFolderTreeData() {
  const [data, setData] = useState<FolderTreeState>({
    folders: [],
    settings: DEFAULT_PRODUCT_CODE_SETTINGS,
    activeFolderId: null,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const reqIdRef = useRef(0);

  const reload = useCallback(async () => {
    const reqId = ++reqIdRef.current;
    setLoading(true);
    try {
      const res = await fetchFolderTree();
      if (reqId !== reqIdRef.current) return;
      setData({
        folders: Array.isArray(res?.folders) ? res.folders : [],
        settings: normalizeProductCodeSettings(res?.settings),
        activeFolderId: res?.activeFolderId ?? null,
      });
      setError('');
    } catch (err: any) {
      if (reqId === reqIdRef.current) setError(err?.message || '폴더 정보를 불러오지 못했습니다.');
    } finally {
      if (reqId === reqIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** 작업 폴더 지정 성공 직후 전체 재조회 없이 표시만 즉시 바꿉니다. */
  const setActiveFolderIdLocal = useCallback((id: number | null) => {
    setData((prev) => ({ ...prev, activeFolderId: id }));
  }, []);

  return { ...data, loading, error, reload, setActiveFolderIdLocal };
}
