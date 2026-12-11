import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { X, CheckCircle2, AlertCircle, Info } from 'lucide-react';
import { avatarColorClass, getInitials } from '../lib/format';

/* ---------- Toast System ---------- */

export type ToastTone = 'info' | 'success' | 'error';

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  toast: (message: string, tone?: ToastTone, durationMs?: number) => void;
}

const ToastContext = createContext<ToastContextValue>({ toast: () => {} });

let nextToastId = 1;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const toast = useCallback((message: string, tone: ToastTone = 'info', durationMs = 3200) => {
    const id = nextToastId++;
    setItems((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setItems((prev) => prev.filter((t) => t.id !== id));
    }, durationMs);
  }, []);

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        aria-live="polite"
        className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-[120] flex flex-col items-center gap-2 pointer-events-none px-4 w-full max-w-md"
      >
        {items.map((item) => (
          <div
            key={item.id}
            className={`pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl text-sm font-semibold shadow-xl border transition-all ${
              item.tone === 'success'
                ? 'bg-emerald-950 text-white border-emerald-700 dark:bg-emerald-950 dark:border-emerald-500'
                : item.tone === 'error'
                  ? 'bg-rose-950 text-white border-rose-700 dark:bg-rose-950 dark:border-rose-500'
                  : 'bg-neutral-950 text-white border-neutral-700 dark:bg-neutral-900 dark:border-neutral-600'
            }`}
          >
            {item.tone === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />}
            {item.tone === 'error' && <AlertCircle className="w-4 h-4 text-rose-300 shrink-0" />}
            {item.tone === 'info' && <Info className="w-4 h-4 text-sky-300 shrink-0" />}
            <span>{item.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

/* ---------- Modal (Bottom Sheet on Mobile, Dialog on Desktop) ---------- */

interface ModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  wide?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}

export function Modal({ open, title, subtitle, wide, onClose, children }: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/75 backdrop-blur-[3px] flex items-end sm:items-center justify-center sm:p-6"
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${wide ? 'sm:max-w-2xl' : 'sm:max-w-lg'} max-h-[92dvh] bg-white dark:bg-[#0d0d0d] border-t-2 sm:border-2 border-slate-300 dark:border-neutral-700 rounded-t-3xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden`}
      >
        <div className="sm:hidden flex justify-center pt-2.5 pb-1">
          <div className="w-11 h-1.5 rounded-full bg-slate-400 dark:bg-neutral-600" />
        </div>
        <div className="flex items-start justify-between gap-4 px-5 sm:px-6 pt-3 sm:pt-5 pb-4 border-b border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-[#080808]">
          <div className="min-w-0">
            <h2 className="text-lg font-bold tracking-tight text-slate-950 dark:text-white truncate">
              {title}
            </h2>
            {subtitle && (
              <p className="text-xs font-medium text-slate-600 dark:text-neutral-300 mt-0.5">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="min-w-[40px] min-h-[40px] -mr-2 -mt-1 flex items-center justify-center rounded-lg border border-transparent hover:border-slate-300 dark:hover:border-neutral-700 text-slate-700 hover:text-slate-950 hover:bg-slate-200/70 dark:text-neutral-300 dark:hover:text-white dark:hover:bg-neutral-800 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="px-5 sm:px-6 py-5 overflow-y-auto flex-1">{children}</div>
      </div>
    </div>
  );
}

/* ---------- Confirm Dialog ---------- */

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  details?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  details,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Modal open={open} title={title} onClose={onCancel}>
      <p className="text-sm text-slate-700 dark:text-neutral-200 leading-relaxed">{message}</p>
      {details && details.length > 0 && (
        <ul className="mt-4 space-y-1.5 text-xs text-slate-700 dark:text-neutral-200 bg-slate-100 dark:bg-[#141414] border border-slate-300 dark:border-neutral-700 rounded-xl p-3.5 max-h-44 overflow-y-auto font-mono">
          {details.map((line, i) => (
            <li key={i} className="truncate">
              {line}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-6 flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className={secondaryBtnCls}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className={`min-h-[44px] px-5 py-2 rounded-xl text-sm font-semibold text-white shadow-sm transition-colors whitespace-nowrap disabled:opacity-60 ${
            danger
              ? 'bg-rose-600 hover:bg-rose-700 dark:bg-rose-600 dark:hover:bg-rose-500'
              : 'bg-emerald-600 hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500'
          }`}
        >
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

/* ---------- Avatar ---------- */

export function Avatar({
  name,
  size = 'md',
}: {
  name: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const dims =
    size === 'sm'
      ? 'w-7 h-7 text-[11px]'
      : size === 'lg'
        ? 'w-11 h-11 text-sm'
        : 'w-9 h-9 text-xs';
  return (
    <span
      title={name}
      className={`${dims} ${avatarColorClass(name)} rounded-full inline-flex items-center justify-center font-bold shrink-0 select-none ring-1 ring-black/10 dark:ring-white/15`}
    >
      {getInitials(name)}
    </span>
  );
}

/* ---------- Empty State & Skeletons ---------- */

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-12 px-6">
      <div className="w-12 h-12 rounded-2xl bg-slate-200/80 dark:bg-[#171717] border border-slate-300/80 dark:border-neutral-700 text-slate-700 dark:text-neutral-200 flex items-center justify-center mb-3">
        {icon}
      </div>
      <p className="text-base font-bold text-slate-950 dark:text-white">{title}</p>
      {description && (
        <p className="text-sm text-slate-600 dark:text-neutral-300 max-w-sm mt-1.5 leading-relaxed">
          {description}
        </p>
      )}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function SkeletonList({ rows = 5 }: { rows?: number }) {
  return (
    <div className="divide-y divide-slate-200 dark:divide-neutral-800">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3.5 py-3.5 px-4 animate-pulse">
          <div className="w-10 h-10 rounded-xl bg-slate-300/80 dark:bg-neutral-800 shrink-0" />
          <div className="flex-1 space-y-2">
            <div className="h-3.5 bg-slate-300/80 dark:bg-neutral-800 rounded w-1/3" />
            <div className="h-3 bg-slate-200 dark:bg-neutral-900 rounded w-1/2" />
          </div>
          <div className="h-4 bg-slate-300/80 dark:bg-neutral-800 rounded w-16" />
        </div>
      ))}
    </div>
  );
}

/* ---------- Shared High-Contrast Utility Classes ---------- */

export const cardCls =
  'bg-white dark:bg-[#0d0d0d] border border-slate-300/90 dark:border-neutral-800 rounded-2xl shadow-xs';

export const inputCls =
  'w-full min-h-[44px] px-3.5 py-2 rounded-xl border-[1.5px] border-slate-400/90 dark:border-neutral-600 bg-slate-50/75 dark:bg-[#171717] hover:border-slate-500 dark:hover:border-neutral-500 focus:bg-white dark:focus:bg-[#1f1f1f] text-sm font-medium text-slate-950 dark:text-white placeholder:text-slate-500 dark:placeholder:text-neutral-400 shadow-2xs focus:outline-none focus:border-emerald-600 dark:focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/25 transition-colors disabled:opacity-60 disabled:cursor-not-allowed';

export const labelCls =
  'block text-[13px] font-semibold text-slate-800 dark:text-neutral-200 mb-1.5';

export const primaryBtnCls =
  'min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500 active:scale-[0.99] text-white text-sm font-semibold shadow-sm transition-all whitespace-nowrap shrink-0 disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-black';

export const secondaryBtnCls =
  'min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl border-[1.5px] border-slate-300 dark:border-neutral-700 bg-white dark:bg-[#171717] hover:bg-slate-100 dark:hover:bg-[#242424] hover:border-slate-400 dark:hover:border-neutral-500 text-slate-900 dark:text-neutral-100 text-sm font-semibold shadow-2xs transition-colors whitespace-nowrap shrink-0 disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500';
