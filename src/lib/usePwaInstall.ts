import { useCallback, useEffect, useState } from 'react';

/**
 * [src/lib/usePwaInstall.ts]
 * PWA 설치 프롬프트(beforeinstallprompt)를 모듈 레벨에서 전역 캐싱하는 훅입니다.
 * 라우트 전환 후에도 이미 수신된 브라우저 설치 이벤트를 잃어버리지 않고 즉시 호출합니다.
 */

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

export type PwaInstallOutcome = 'accepted' | 'dismissed' | 'guide_required';

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    nav.standalone === true
  );
}

function detectIos(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  return (
    /iPhone|iPad|iPod/i.test(ua) ||
    (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1)
  );
}

function detectInAppBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  return /KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line/i.test(window.navigator.userAgent || '');
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let installedState = detectStandalone();
let globalListenersAttached = false;
const subscribers = new Set<() => void>();

function notifySubscribers() {
  subscribers.forEach((cb) => cb());
}

function attachGlobalPwaListeners() {
  if (globalListenersAttached || typeof window === 'undefined') return;
  globalListenersAttached = true;

  // 브라우저가 설치 준비 이벤트를 발생시키면 기본 배너를 보류하고 전역 캐시에 보관합니다.
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event as BeforeInstallPromptEvent;
    notifySubscribers();
  });

  window.addEventListener('appinstalled', () => {
    installedState = true;
    deferredInstallPrompt = null;
    notifySubscribers();
  });

  const mediaQuery = window.matchMedia?.('(display-mode: standalone)');
  if (mediaQuery?.addEventListener) {
    mediaQuery.addEventListener('change', (e) => {
      if (e.matches) {
        installedState = true;
        deferredInstallPrompt = null;
        notifySubscribers();
      }
    });
  }
}

// 모듈이 로드되는 즉시 리스너를 붙여 초기 진입 이벤트를 놓치지 않도록 합니다.
attachGlobalPwaListeners();

export function usePwaInstall() {
  const [isInstalled, setIsInstalled] = useState<boolean>(() => installedState || detectStandalone());
  const [canNativeInstall, setCanNativeInstall] = useState<boolean>(() => Boolean(deferredInstallPrompt));
  const [isIos] = useState<boolean>(() => detectIos());
  const [isInAppBrowser] = useState<boolean>(() => detectInAppBrowser());

  useEffect(() => {
    attachGlobalPwaListeners();

    const sync = () => {
      setIsInstalled(installedState || detectStandalone());
      setCanNativeInstall(Boolean(deferredInstallPrompt));
    };

    subscribers.add(sync);
    sync();

    return () => {
      subscribers.delete(sync);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<PwaInstallOutcome> => {
    if (!deferredInstallPrompt) {
      return 'guide_required';
    }

    const promptEvent = deferredInstallPrompt;
    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      if (outcome === 'accepted') {
        deferredInstallPrompt = null;
        notifySubscribers();
        return 'accepted';
      }
      return 'dismissed';
    } catch {
      // 이미 소비되었거나 브라우저 정책으로 거부된 이벤트는 정리하고 수동 설치 가이드로 전환합니다.
      deferredInstallPrompt = null;
      notifySubscribers();
      return 'guide_required';
    }
  }, []);

  return {
    isInstalled,
    canNativeInstall,
    isIos,
    isInAppBrowser,
    promptInstall,
  };
}
