import React, { useState } from 'react';
import { Download, Share, WifiOff } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { Modal, secondaryBtnCls } from './UI';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        aria-label="Install SplitSpend app"
        title="Install app on this device"
        className={
          compact
            ? 'min-h-[36px] px-2.5 py-1.5 rounded-xl border border-emerald-600/40 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap'
            : `${secondaryBtnCls} border-emerald-600/50 dark:border-emerald-500/50 text-emerald-800 dark:text-emerald-300`
        }
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span>Install</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          aria-label="Install SplitSpend on iOS"
          title="Install on iPhone or iPad"
          className={
            compact
              ? 'min-h-[36px] px-2.5 py-1.5 rounded-xl border border-emerald-600/40 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap'
              : `${secondaryBtnCls} border-emerald-600/50 dark:border-emerald-500/50 text-emerald-800 dark:text-emerald-300`
          }
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>Install</span>
        </button>

        <Modal
          open={showIOSGuide}
          title="Install on iPhone / iPad"
          onClose={() => setShowIOSGuide(false)}
        >
          <div className="space-y-4 text-sm text-slate-700 dark:text-neutral-200">
            <p>Install SplitSpend on your home screen for a full-screen app experience:</p>
            <ol className="space-y-2.5 list-decimal list-inside">
              <li>
                Tap the{' '}
                <span className="inline-flex items-center gap-1 font-semibold text-slate-950 dark:text-white">
                  <Share className="w-4 h-4 inline" /> Share
                </span>{' '}
                button in Safari&apos;s toolbar.
              </li>
              <li>
                Scroll down and tap{' '}
                <strong className="text-slate-950 dark:text-white">Add to Home Screen</strong>.
              </li>
              <li>
                Tap <strong className="text-slate-950 dark:text-white">Add</strong> in the top right.
              </li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className={`${secondaryBtnCls} w-full`}
            >
              Got it
            </button>
          </div>
        </Modal>
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 lg:bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-600 dark:bg-amber-500 px-3.5 py-2 text-xs font-semibold text-white dark:text-black shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline — reconnect to sync with Google Sheets</span>
    </div>
  );
};
