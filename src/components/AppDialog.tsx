import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, Info, X } from 'lucide-react';
import type { Language } from '../types';

export type ToastTone = 'info' | 'success' | 'error';

export interface ConfirmOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface PendingConfirmState {
  id: number;
  message: string;
  options: ConfirmOptions;
  resolve: (value: boolean) => void;
}

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

type Listener = () => void;

let nextId = 1;
const confirmQueue: PendingConfirmState[] = [];
let toasts: ToastItem[] = [];
const listeners = new Set<Listener>();

function emit() {
  for (const fn of listeners) fn();
}

function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Shows a themed confirmation modal and resolves to true if confirmed. */
export function appConfirm(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    confirmQueue.push({
      id: nextId++,
      message: String(message || ''),
      options,
      resolve,
    });
    emit();
  });
}

/** Shows a compact themed toast notification (used instead of native alert dialogs). */
export function appToast(message: string, tone: ToastTone = 'error'): void {
  const clean = String(message || '').trim();
  if (!clean || typeof window === 'undefined' || typeof document === 'undefined') return;
  const id = nextId++;
  toasts = [...toasts.slice(-2), { id, message: clean, tone }];
  emit();
  const ttl = tone === 'error' ? 6500 : 4000;
  window.setTimeout(() => {
    const prevLen = toasts.length;
    toasts = toasts.filter((item) => item.id !== id);
    if (toasts.length !== prevLen) emit();
  }, ttl);
}

export function dismissToast(id: number): void {
  toasts = toasts.filter((item) => item.id !== id);
  emit();
}

function settleConfirm(approved: boolean): void {
  const current = confirmQueue.shift();
  if (current) {
    current.resolve(approved);
  }
  emit();
}

export const AppDialogHost: React.FC<{ language: Language }> = ({ language }) => {
  const [, setTick] = useState(0);
  useEffect(() => subscribe(() => setTick((n) => n + 1)), []);

  const currentConfirm = confirmQueue[0] || null;
  useEffect(() => {
    if (!currentConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') settleConfirm(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentConfirm?.id]);

  if (typeof document === 'undefined') return null;

  const isRu = language === 'ru';
  const defaultTitle = currentConfirm?.options.danger
    ? isRu
      ? 'Подтвердите действие'
      : 'Confirm action'
    : isRu
      ? 'Подтверждение'
      : 'Confirm';
  const defaultConfirmLabel = currentConfirm?.options.danger
    ? isRu
      ? 'Удалить'
      : 'Delete'
    : isRu
      ? 'Подтвердить'
      : 'Confirm';
  const defaultCancelLabel = isRu ? 'Отмена' : 'Cancel';

  return createPortal(
    <>
      {toasts.length > 0 && (
        <div
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[130] w-[calc(100%-1.5rem)] max-w-md space-y-2 pointer-events-none"
          aria-live="polite"
        >
          {toasts.map((item) => (
            <div
              key={item.id}
              className={`pointer-events-auto flex items-start gap-2.5 p-3 ui-surface-radius bg-silk-900 border shadow-lg animate-fade-in ${
                item.tone === 'error'
                  ? 'border-rose-500/50 text-rose-100'
                  : item.tone === 'success'
                    ? 'border-white/35 text-[#ededee]'
                    : 'hairline-border text-[#ededee]'
              }`}
            >
              <span className="shrink-0 mt-0.5">
                {item.tone === 'error' ? (
                  <AlertTriangle className="w-4 h-4 text-rose-400" strokeWidth={1.7} />
                ) : item.tone === 'success' ? (
                  <Check className="w-4 h-4 theme-accent-text" strokeWidth={1.8} />
                ) : (
                  <Info className="w-4 h-4 text-silk-300" strokeWidth={1.7} />
                )}
              </span>
              <p className="flex-1 min-w-0 text-xs leading-snug break-words max-h-36 overflow-y-auto">
                {item.message}
              </p>
              <button
                type="button"
                onClick={() => dismissToast(item.id)}
                className="shrink-0 p-0.5 text-silk-400 hover:text-[#ededee]"
                aria-label="Close"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.7} />
              </button>
            </div>
          ))}
        </div>
      )}

      {currentConfirm && (
        <div
          className="fixed inset-0 z-[140] flex items-center justify-center bg-black/80 p-4"
          onClick={() => settleConfirm(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full max-w-sm bg-silk-900 border hairline-border ui-card-radius p-4 space-y-4 animate-pop-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  currentConfirm.options.danger ? 'text-rose-400' : 'text-silk-200'
                }`}
                strokeWidth={1.7}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <h3 className="text-sm font-medium text-[#ededee]">
                  {currentConfirm.options.title || defaultTitle}
                </h3>
                <p className="text-xs text-silk-300 leading-relaxed break-words">
                  {currentConfirm.message}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => settleConfirm(false)}
                className="px-3.5 py-2 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-xs font-medium text-silk-200"
              >
                {currentConfirm.options.cancelLabel || defaultCancelLabel}
              </button>
              <button
                type="button"
                onClick={() => settleConfirm(true)}
                className={`px-3.5 py-2 ui-control-radius text-xs font-medium border ${
                  currentConfirm.options.danger
                    ? 'bg-rose-500/20 hover:bg-rose-500/30 border-rose-500/60 text-rose-100'
                    : 'btn-primary'
                }`}
              >
                {currentConfirm.options.confirmLabel || defaultConfirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </>,
    document.body
  );
};
