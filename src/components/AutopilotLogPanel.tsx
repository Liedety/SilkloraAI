import React from 'react';
import { AlertTriangle, Check, Loader2, Minus, Square, X } from 'lucide-react';
import { translations } from '../i18n';
import type { Language } from '../types';
import {
  formatBytesGb,
  type AutopilotConfirmationRequest,
  type AutopilotStepEntry,
} from '../services/ai/imageAutopilot';

interface AutopilotLogPanelProps {
  language: Language;
  running: boolean;
  steps: AutopilotStepEntry[];
  summary?: string | null;
  summaryOk?: boolean | null;
  pendingConfirm?: AutopilotConfirmationRequest | null;
  onConfirm?: (approved: boolean) => void;
  onCancel?: () => void;
}

export const AutopilotLogPanel: React.FC<AutopilotLogPanelProps> = ({
  language,
  running,
  steps,
  summary,
  summaryOk,
  pendingConfirm,
  onConfirm,
  onCancel,
}) => {
  const t = translations[language];
  if (!running && steps.length === 0 && !summary && !pendingConfirm) {
    return null;
  }

  return (
    <div className="space-y-2.5 p-3 ui-surface-radius bg-silk-950 border hairline-border">
      {/* Header status strip */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 text-xs font-medium text-[#ededee]">
          {running ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-silk-300 shrink-0" strokeWidth={1.6} />
          ) : summaryOk === false ? (
            <X className="w-3.5 h-3.5 text-rose-400 shrink-0" strokeWidth={1.8} />
          ) : (
            <Check className="w-3.5 h-3.5 theme-accent-text shrink-0" strokeWidth={1.8} />
          )}
          <span className="truncate">
            {running
              ? t.autoImgPreparing
              : summaryOk === false
                ? t.autoImgFailedBadge
                : t.autoImgReadyBadge}
          </span>
        </div>
        {running && onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="flex items-center gap-1 px-2 py-1 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-[11px] text-silk-200 shrink-0"
          >
            <Square className="w-3 h-3" strokeWidth={1.6} />
            <span>{t.autoImgCancelBtn}</span>
          </button>
        )}
      </div>

      {/* Inline Guardrail Confirmation Card */}
      {pendingConfirm && onConfirm && (
        <div className="p-3 ui-surface-radius bg-silk-900 border border-white/30 space-y-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-silk-200 shrink-0 mt-0.5" strokeWidth={1.6} />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="text-xs font-medium text-[#ededee]">{pendingConfirm.title}</div>
              <div className="text-[11px] font-mono text-silk-300 break-all">
                {pendingConfirm.target}
                {pendingConfirm.sizeBytes && pendingConfirm.sizeBytes > 0
                  ? ` (${formatBytesGb(pendingConfirm.sizeBytes)})`
                  : ''}
              </div>
              {pendingConfirm.reason && (
                <p className="text-[11px] text-silk-400 leading-snug">{pendingConfirm.reason}</p>
              )}
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => onConfirm(false)}
              className="px-3 py-1.5 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-xs text-silk-300"
            >
              {t.autoImgConfirmDeny}
            </button>
            <button
              type="button"
              onClick={() => onConfirm(true)}
              className="px-3 py-1.5 ui-control-radius btn-primary text-xs font-medium"
            >
              {t.autoImgConfirmAllow}
            </button>
          </div>
        </div>
      )}

      {/* Step Timeline */}
      {steps.length > 0 && (
        <div className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5">
          {steps.map((s) => (
            <div
              key={s.id}
              className="flex items-start gap-2 text-[11px] px-2 py-1.5 ui-control-radius bg-silk-900 border hairline-border"
            >
              <span className="mt-0.5 shrink-0">
                {s.status === 'running' ? (
                  <Loader2 className="w-3 h-3 animate-spin text-silk-300" strokeWidth={1.7} />
                ) : s.status === 'ok' ? (
                  <Check className="w-3 h-3 theme-accent-text" strokeWidth={1.9} />
                ) : s.status === 'error' ? (
                  <X className="w-3 h-3 text-rose-400" strokeWidth={1.9} />
                ) : (
                  <Minus className="w-3 h-3 text-silk-500" strokeWidth={1.9} />
                )}
              </span>
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#ededee] break-words min-w-0">{s.label}</span>
                  {typeof s.progress === 'number' && s.status === 'running' && (
                    <span className="font-mono text-[10px] text-silk-400 tabular-nums shrink-0">
                      {s.progress}%
                    </span>
                  )}
                </div>
                {s.detail && (
                  <p className="text-[10px] text-silk-400 leading-snug break-words">{s.detail}</p>
                )}
                {typeof s.progress === 'number' && s.status === 'running' && (
                  <div className="h-1 w-full bg-silk-950 border hairline-border overflow-hidden">
                    <div className="h-full theme-accent-bg" style={{ width: `${Math.min(100, s.progress)}%` }} />
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Summary */}
      {!running && summary && (
        <p
          className={`text-xs leading-relaxed border-t hairline-border pt-2 ${
            summaryOk === false ? 'text-rose-300' : 'text-silk-200'
          }`}
        >
          {summary}
        </p>
      )}
    </div>
  );
};
