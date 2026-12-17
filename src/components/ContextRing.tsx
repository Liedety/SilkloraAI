import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { translations } from '../i18n';
import type { ContextUsageBreakdown, Language, Lorebook, LorebookEntry } from '../types';

interface ContextRingProps {
  usage?: ContextUsageBreakdown | null;
  fallbackWindow?: number;
  language: Language;
  visible?: boolean;
  lorebooks?: Lorebook[];
  loreEntries?: LorebookEntry[];
}

function formatCompactTokens(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n >= 1000) {
    const k = n / 1000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(n);
}

export const ContextRing: React.FC<ContextRingProps> = ({
  usage,
  fallbackWindow = 8192,
  language,
  visible = true,
  lorebooks = [],
  loreEntries = [],
}) => {
  const [open, setOpen] = useState(false);

  if (!visible) return null;

  const t = translations[language];
  const windowSize = Math.max(512, usage?.window || fallbackWindow || 8192);
  const total = Math.max(0, usage?.total || 0);
  const ratio = Math.min(1, total / windowSize);
  const pct = Math.round(ratio * 100);

  const size = 26;
  const stroke = 3;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);

  const bookNameMap = new Map<string, string>();
  for (const b of lorebooks) bookNameMap.set(b.id, b.name);
  const entryMap = new Map<string, LorebookEntry>();
  for (const e of loreEntries) entryMap.set(e.id, e);

  const renderEntryLabel = (id: string): { label: string; book: string } => {
    const e = entryMap.get(id);
    if (!e) return { label: id, book: '' };
    const label = (e.comment || e.keys[0] || t.lorebookEntryTitle).trim();
    const book = bookNameMap.get(e.lorebookId) || '';
    return { label, book };
  };

  const rows = [
    { key: 'system', label: t.contextCatSystem, value: usage?.system || 0 },
    { key: 'character', label: t.contextCatChar, value: usage?.character || 0 },
    { key: 'memory', label: t.contextCatMemory, value: usage?.memory || 0 },
    { key: 'lorebook', label: t.contextCatLore, value: usage?.lorebook || 0 },
    { key: 'summary', label: t.contextCatSummary, value: usage?.summary || 0 },
    { key: 'history', label: t.contextCatHistory, value: usage?.history || 0 },
    { key: 'sceneNote', label: t.contextCatSceneNote, value: usage?.sceneNote || 0 },
  ];

  const activatedIds = usage?.activatedLoreIds || [];
  const droppedIds = usage?.droppedLoreIds || [];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 px-2 py-1 bg-silk-850 hover:bg-silk-800 border hairline-border text-silk-300 hover:text-[#ededee] transition-colors shrink-0"
        title={`${t.contextSheetTitle} (${total} / ${windowSize})`}
      >
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="-rotate-90 shrink-0"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="rgba(255,255,255,0.16)"
            strokeWidth={stroke}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={ratio > 0.9 ? '#f43f5e' : 'var(--theme-accent)'}
            strokeWidth={stroke}
            strokeLinecap="butt"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            style={{ transition: 'stroke-dashoffset 200ms linear' }}
          />
        </svg>
        <span className="font-mono text-[11px] tabular-nums leading-none">
          {usage ? `${formatCompactTokens(total)} (${pct}%)` : formatCompactTokens(windowSize)}
        </span>
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/80 p-3 sm:p-4"
            onClick={() => setOpen(false)}
          >
            <div
              className="w-full max-w-md bg-silk-950 border border-white/25 overflow-hidden max-h-[85vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-4 py-3 bg-silk-900 border-b hairline-border flex items-center justify-between gap-2 shrink-0">
                <div className="min-w-0">
                  <h3 className="text-sm font-medium text-[#ededee] truncate">
                    {t.contextSheetTitle}
                  </h3>
                  <p className="text-[11px] font-mono text-silk-400 tabular-nums mt-0.5">
                    {total} / {windowSize} ({pct}%)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="p-1.5 bg-silk-850 hover:bg-silk-800 border hairline-border text-silk-300"
                >
                  <X className="w-4 h-4" strokeWidth={1.6} />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {/* Summary Strip */}
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="p-2 bg-silk-900 border hairline-border">
                    <div className="text-[10px] text-silk-400">{t.contextWindowLabel}</div>
                    <div className="text-xs font-mono text-[#ededee] tabular-nums mt-0.5">
                      {formatCompactTokens(windowSize)}
                    </div>
                  </div>
                  <div className="p-2 bg-silk-900 border hairline-border">
                    <div className="text-[10px] text-silk-400">{t.contextTargetBudget}</div>
                    <div className="text-xs font-mono text-[#ededee] tabular-nums mt-0.5">
                      {formatCompactTokens(usage?.targetBudget || windowSize)}
                    </div>
                  </div>
                  <div className="p-2 bg-silk-900 border hairline-border">
                    <div className="text-[10px] text-silk-400">{t.contextCatReserve}</div>
                    <div className="text-xs font-mono text-[#ededee] tabular-nums mt-0.5">
                      {formatCompactTokens(usage?.reserve || 0)}
                    </div>
                  </div>
                </div>

                {/* Breakdown Rows */}
                <div className="space-y-2 border hairline-border bg-silk-900 p-3">
                  {rows.map((r) => {
                    const barPct = windowSize > 0 ? Math.min(100, (r.value / windowSize) * 100) : 0;
                    return (
                      <div key={r.key} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-silk-300">{r.label}</span>
                          <span className="font-mono text-[#ededee] tabular-nums">
                            {r.value}
                          </span>
                        </div>
                        <div className="h-1.5 w-full bg-silk-950 border hairline-border overflow-hidden">
                          <div
                            className="h-full theme-accent-bg"
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Lorebook Activations */}
                <div className="space-y-2 border hairline-border bg-silk-900 p-3">
                  <div className="text-xs font-medium text-[#ededee] flex items-center justify-between">
                    <span>{t.contextActivatedLore}</span>
                    <span className="font-mono text-[11px] text-silk-400 tabular-nums">
                      {activatedIds.length}
                    </span>
                  </div>

                  {activatedIds.length === 0 ? (
                    <p className="text-xs text-silk-500">{t.contextNoLoreActive}</p>
                  ) : (
                    <div className="space-y-1">
                      {activatedIds.map((id) => {
                        const info = renderEntryLabel(id);
                        return (
                          <div
                            key={id}
                            className="flex items-center justify-between gap-2 text-xs px-2 py-1 bg-silk-950 border hairline-border"
                          >
                            <span className="text-[#ededee] truncate">{info.label}</span>
                            {info.book && (
                              <span className="font-mono text-[10px] text-silk-500 shrink-0 truncate max-w-[120px]">
                                {info.book}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {droppedIds.length > 0 && (
                    <div className="pt-2 border-t hairline-border space-y-1">
                      <div className="text-[11px] text-silk-400">
                        {t.contextDroppedLore} ({droppedIds.length})
                      </div>
                      {droppedIds.map((id) => {
                        const info = renderEntryLabel(id);
                        return (
                          <div
                            key={id}
                            className="flex items-center justify-between gap-2 text-[11px] px-2 py-1 bg-silk-950 border hairline-border text-silk-500"
                          >
                            <span className="truncate">{info.label}</span>
                            {info.book && (
                              <span className="font-mono text-[10px] shrink-0">{info.book}</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
