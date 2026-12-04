/**
 * [src/components/directory/useDirectoryShortcuts.ts]
 * 탐색기 키보드 단축키 핸들러 훅
 *
 * 왜 컨테이너 onKeyDown + 입력 요소 필터 이중 가드를 쓰는가:
 * - 디렉토리 뷰 밖(상품 검색창 · 상세 편집 드로어 · 업로드 모달 등)에서 타이핑할 때
 *   Ctrl+A / Backspace / Delete가 탐색기 명령을 오작동시키지 않게 하기 위함입니다.
 * - 한글 입력기(IME) 조합 중이거나 한글 자판 상태에서도 Ctrl+A/X/V가 동작하도록 e.code까지 확인합니다.
 */

import { useCallback, type KeyboardEvent } from 'react';
import type { DirCommandMap } from './directoryCommands';

interface UseDirectoryShortcutsOptions {
  /** 모달·대화창이 열려 있을 때는 false로 꺼서 단축키 충돌을 막습니다. */
  enabled: boolean;
  commands: DirCommandMap;
  canBack: boolean;
  canForward: boolean;
  canUp: boolean;
  onBack: () => void;
  onForward: () => void;
  onUp: () => void;
  onSelectAll: () => void;
  onEscape: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

export function useDirectoryShortcuts({
  enabled,
  commands,
  canBack,
  canForward,
  canUp,
  onBack,
  onForward,
  onUp,
  onSelectAll,
  onEscape,
}: UseDirectoryShortcutsOptions) {
  return useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (!enabled) return;
      if (e.nativeEvent.isComposing) return;
      if (isEditableTarget(e.target)) return;

      const key = e.key.toLowerCase();
      const ctrlOrMeta = e.ctrlKey || e.metaKey;

      if (ctrlOrMeta && !e.altKey) {
        if (key === 'a' || e.code === 'KeyA') {
          e.preventDefault();
          onSelectAll();
          return;
        }
        if (key === 'x' || e.code === 'KeyX') {
          if (commands.cut.enabled) {
            e.preventDefault();
            commands.cut.run();
          }
          return;
        }
        if (key === 'v' || e.code === 'KeyV') {
          if (commands.paste.enabled) {
            e.preventDefault();
            commands.paste.run();
          }
          return;
        }
        return;
      }

      if (e.altKey && !ctrlOrMeta) {
        if (e.key === 'ArrowLeft' && canBack) {
          e.preventDefault();
          onBack();
          return;
        }
        if (e.key === 'ArrowRight' && canForward) {
          e.preventDefault();
          onForward();
          return;
        }
        if (e.key === 'ArrowUp' && canUp) {
          e.preventDefault();
          onUp();
          return;
        }
        return;
      }

      if (e.key === 'F2') {
        if (commands.rename.enabled) {
          e.preventDefault();
          commands.rename.run();
        }
        return;
      }

      if (e.key === 'Delete') {
        if (commands.delete.enabled) {
          e.preventDefault();
          commands.delete.run();
        }
        return;
      }

      if (e.key === 'Backspace') {
        if (canUp) {
          e.preventDefault();
          onUp();
        }
        return;
      }

      if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
        if (commands.open.enabled) {
          e.preventDefault();
          commands.open.run();
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        onEscape();
      }
    },
    [enabled, commands, canBack, canForward, canUp, onBack, onForward, onUp, onSelectAll, onEscape]
  );
}
