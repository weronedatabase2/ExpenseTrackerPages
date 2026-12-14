import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import './index.css';

// Register Service Worker in production builds (GitHub Pages & AI Studio prod)
// with automatic background update checks and seamless reload
if (import.meta.env.PROD && typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let reloading = false;
  const hadController = Boolean(navigator.serviceWorker.controller);

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Only auto-reload when upgrading from an existing SW version (not on first install)
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });

  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      void updateSW(true);
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;

      const checkForUpdate = () => {
        if (navigator.onLine === false) return;
        void registration.update().catch(() => {
          // Ignore transient offline/network update check failures
        });
      };

      // Check for new deployed versions periodically (every 5 minutes)
      window.setInterval(checkForUpdate, 5 * 60 * 1000);

      // Also check whenever the user returns to the app or reconnects
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkForUpdate();
      });
      window.addEventListener('online', checkForUpdate);
    },
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
