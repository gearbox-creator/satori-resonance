import { useEffect, useState, useCallback } from 'react';
import { registerSW } from 'virtual:pwa-register';

export interface PwaLifecycleState {
  isStandalone: boolean;
  canInstall: boolean;
  canShowIosInstallHint: boolean;
  installApp: () => Promise<void>;
  updateReady: boolean;
  applyUpdate: () => void;
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    nav.standalone === true
  );
}

function detectIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|OPiOS|EdgiOS/i.test(ua);
  return isIos && isSafari;
}

export function usePwaLifecycle(): PwaLifecycleState {
  const [isStandalone, setIsStandalone] = useState<boolean>(() => detectStandalone());
  const [hasDeferredPrompt, setHasDeferredPrompt] = useState<boolean>(() =>
    Boolean(window.__deferredInstallPrompt)
  );
  const [isIosSafari] = useState<boolean>(() => detectIosSafari());
  const [updateReady, setUpdateReady] = useState(false);
  const [updateFn, setUpdateFn] = useState<(() => Promise<void>) | null>(null);

  useEffect(() => {
    const onAvailable = () => setHasDeferredPrompt(Boolean(window.__deferredInstallPrompt));
    const onInstalled = () => {
      window.__deferredInstallPrompt = null;
      setHasDeferredPrompt(false);
      setIsStandalone(true);
    };

    const standaloneMql = window.matchMedia?.('(display-mode: standalone)');
    const onDisplayModeChange = () => setIsStandalone(detectStandalone());

    window.addEventListener('pwa-install-available', onAvailable);
    window.addEventListener('appinstalled', onInstalled);
    standaloneMql?.addEventListener?.('change', onDisplayModeChange);

    let updateSW: ((reloadPage?: boolean) => Promise<void>) | undefined;
    try {
      updateSW = registerSW({
        immediate: true,
        onNeedRefresh() {
          setUpdateReady(true);
        },
        onOfflineReady() {
          // App cached cleanly for offline use
        },
      });
      setUpdateFn(() => () => (updateSW ? updateSW(true) : Promise.resolve()));
    } catch {
      // Dev mode or non-SW environment
    }

    return () => {
      window.removeEventListener('pwa-install-available', onAvailable);
      window.removeEventListener('appinstalled', onInstalled);
      standaloneMql?.removeEventListener?.('change', onDisplayModeChange);
    };
  }, []);

  const installApp = useCallback(async () => {
    const promptEvt = window.__deferredInstallPrompt;
    if (!promptEvt) return;
    await promptEvt.prompt();
    await promptEvt.userChoice.catch(() => {});
    window.__deferredInstallPrompt = null;
    setHasDeferredPrompt(false);
  }, []);

  const applyUpdate = useCallback(() => {
    if (updateFn) {
      void updateFn();
    } else {
      window.location.reload();
    }
  }, [updateFn]);

  const canInstall = !isStandalone && hasDeferredPrompt;
  const canShowIosInstallHint = !isStandalone && !hasDeferredPrompt && isIosSafari;

  return {
    isStandalone,
    canInstall,
    canShowIosInstallHint,
    installApp,
    updateReady,
    applyUpdate,
  };
}
