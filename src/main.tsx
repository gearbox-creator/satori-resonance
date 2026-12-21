import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

const CSS_SELF_HEAL_KEY = 'satori_css_self_heal_href';

function triggerStylesheetSelfHeal(failedHref: string): void {
  const marker = failedHref || 'stylesheet-error';
  try {
    if (window.sessionStorage.getItem(CSS_SELF_HEAL_KEY) === marker) return;
    window.sessionStorage.setItem(CSS_SELF_HEAL_KEY, marker);
  } catch {
    return;
  }
  window.location.reload();
}

// 1. Auto-reload once when a newly deployed Service Worker replaces an existing controller
//    so an active PWA never renders an old index.html against a newly purged CSS precache.
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let swReloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || swReloading) return;
    swReloading = true;
    window.location.reload();
  });
}

// 2. Stylesheet 404 self-heal: capture-phase error listener + post-load verification
//    guarded by sessionStorage so a stale hashed CSS link triggers at most one clean reload.
if (typeof window !== 'undefined') {
  window.addEventListener(
    'error',
    (event) => {
      const target = event.target;
      if (target instanceof HTMLLinkElement && target.rel === 'stylesheet') {
        triggerStylesheetSelfHeal(target.href);
      }
    },
    true
  );

  window.addEventListener('load', () => {
    const links = document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]');
    for (const link of links) {
      if (link.href && link.href.startsWith(window.location.origin) && !link.sheet) {
        triggerStylesheetSelfHeal(link.href);
        return;
      }
    }
    try {
      window.sessionStorage.removeItem(CSS_SELF_HEAL_KEY);
    } catch {
      // ignore storage restrictions
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
