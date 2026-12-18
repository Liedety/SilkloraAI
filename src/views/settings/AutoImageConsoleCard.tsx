import React, { useRef, useState } from 'react';
import { Cpu } from 'lucide-react';
import { db } from '../../db';
import { AutopilotLogPanel } from '../../components/AutopilotLogPanel';
import { translations } from '../../i18n';
import type { ApiKeyConfig, AppSettings, Language } from '../../types';
import {
  runImageAutopilot,
  type AutopilotConfirmationRequest,
  type AutopilotStepEntry,
} from '../../services/ai/imageAutopilot';

interface AutoImageConsoleCardProps {
  language: Language;
  settings?: AppSettings;
  activeApiKey?: ApiKeyConfig;
}

export const AutoImageConsoleCard: React.FC<AutoImageConsoleCardProps> = ({
  language,
  settings,
  activeApiKey,
}) => {
  const t = translations[language];
  const autoEnabled = Boolean(settings?.autoImageManager);
  const confirmEnabled = settings?.autoImageConfirmActions !== false;

  const [command, setCommand] = useState('');
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<AutopilotStepEntry[]>([]);
  const [summary, setSummary] = useState<string | null>(null);
  const [summaryOk, setSummaryOk] = useState<boolean | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<AutopilotConfirmationRequest | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const confirmResolverRef = useRef<((ok: boolean) => void) | null>(null);

  const handleConfirmDecision = (approved: boolean) => {
    setPendingConfirm(null);
    confirmResolverRef.current?.(approved);
    confirmResolverRef.current = null;
  };

  const runGoal = async (goalText: string) => {
    const clean = goalText.trim();
    if (!clean || running) return;
    if (!settings?.localHubUrl?.trim()) {
      alert(t.autoImgNoLocalHubUrl);
      return;
    }

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    setSteps([]);
    setSummary(null);
    setSummaryOk(null);
    setPendingConfirm(null);

    try {
      const res = await runImageAutopilot({
        goal: clean,
        settings,
        activeApiKey,
        language,
        signal: ctrl.signal,
        callbacks: {
          onStepsChange: (next) => setSteps(next),
          onConfirm: (req) =>
            new Promise<boolean>((resolve) => {
              confirmResolverRef.current = resolve;
              setPendingConfirm(req);
            }),
        },
      });
      setSummary(res.summary);
      setSummaryOk(res.ok);
    } catch (err: any) {
      setSummary(err?.message || String(err));
      setSummaryOk(false);
    } finally {
      setRunning(false);
      setPendingConfirm(null);
      abortRef.current = null;
    }
  };

  return (
    <div className="space-y-3">
      {/* Master Toggle */}
      <div className="flex items-center justify-between gap-3 p-3 bg-silk-950 border hairline-border">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#ededee]">
            <Cpu className="w-3.5 h-3.5 theme-accent-text shrink-0" strokeWidth={1.6} />
            <span>{t.autoImgToggleTitle}</span>
          </div>
          <p className="text-[11px] text-silk-400 mt-0.5 leading-snug">{t.autoImgToggleDesc}</p>
        </div>
        <button
          type="button"
          onClick={() => db.settings.update('default', { autoImageManager: !autoEnabled })}
          className={`relative w-11 h-6 shrink-0 border border-white/25 transition-colors ${
            autoEnabled ? 'theme-accent-bg' : 'bg-silk-850'
          }`}
        >
          <span
            className={`absolute top-1 left-1 w-4 h-4 transition-transform ${
              autoEnabled
                ? 'translate-x-5 bg-[var(--theme-on-accent)]'
                : 'translate-x-0 bg-[#ededee]'
            }`}
          />
        </button>
      </div>

      {/* Confirmation Guardrail Toggle + Console (when enabled) */}
      {autoEnabled && (
        <div className="space-y-3 pt-1">
          <div className="flex items-center justify-between gap-3 p-3 bg-silk-950 border hairline-border">
            <div className="min-w-0">
              <div className="text-xs font-medium text-[#ededee]">{t.autoImgConfirmTitle}</div>
              <p className="text-[11px] text-silk-400 mt-0.5 leading-snug">{t.autoImgConfirmDesc}</p>
            </div>
            <button
              type="button"
              onClick={() =>
                db.settings.update('default', { autoImageConfirmActions: !confirmEnabled })
              }
              className={`relative w-11 h-6 shrink-0 border border-white/25 transition-colors ${
                confirmEnabled ? 'theme-accent-bg' : 'bg-silk-850'
              }`}
            >
              <span
                className={`absolute top-1 left-1 w-4 h-4 transition-transform ${
                  confirmEnabled
                    ? 'translate-x-5 bg-[var(--theme-on-accent)]'
                    : 'translate-x-0 bg-[#ededee]'
                }`}
              />
            </button>
          </div>

          <div>
            <label className="block text-xs font-medium text-silk-300 mb-1">
              {t.autoImgStyleHintLabel}
            </label>
            <input
              type="text"
              value={settings?.autoImageStyleHint || ''}
              onChange={(e) => db.settings.update('default', { autoImageStyleHint: e.target.value })}
              placeholder={t.autoImgStyleHintPlaceholder}
              className="w-full px-3 py-2 bg-silk-950 border hairline-border text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
            />
          </div>

          {/* Mini AI Hub Console */}
          <div className="p-3 bg-silk-950 border hairline-border space-y-2.5">
            <div>
              <div className="text-xs font-medium text-[#ededee]">{t.autoImgConsoleTitle}</div>
              <p className="text-[11px] text-silk-400 mt-0.5 leading-snug">{t.autoImgConsoleDesc}</p>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={running}
                onClick={() =>
                  runGoal(
                    language === 'ru'
                      ? 'Проверь состояние ПК-хаба (железо, место на диске, модели, компаньоны, движки) и дай краткий отчёт.'
                      : 'Inspect the PC hub (hardware, disk space, models, companions, engines) and give a concise readiness report.'
                  )
                }
                className="px-2.5 py-1 bg-silk-850 hover:bg-silk-800 disabled:opacity-40 border hairline-border text-[11px] text-silk-200"
              >
                {t.autoImgQuickCheck}
              </button>
              <button
                type="button"
                disabled={running}
                onClick={() =>
                  runGoal(
                    language === 'ru'
                      ? 'Проверь активную модель сцен и докачай недостающие модули-компаньоны (VAE/CLIP/T5), если их не хватает.'
                      : 'Check the active scene image model and repair any missing companion files (VAE/CLIP/T5).'
                  )
                }
                className="px-2.5 py-1 bg-silk-850 hover:bg-silk-800 disabled:opacity-40 border hairline-border text-[11px] text-silk-200"
              >
                {t.autoImgQuickFix}
              </button>
              <button
                type="button"
                disabled={running}
                onClick={() =>
                  runGoal(
                    language === 'ru'
                      ? 'Подбери под мою видеокарту и свободное место лучшую аниме-модель (SDXL/Flux) с Hugging Face, установи её и настрой качество balanced.'
                      : 'Find and install the best anime image generation model (SDXL/Flux) that fits my GPU and disk space, and set quality to balanced.'
                  )
                }
                className="px-2.5 py-1 bg-silk-850 hover:bg-silk-800 disabled:opacity-40 border hairline-border text-[11px] text-silk-200"
              >
                {t.autoImgQuickAnime}
              </button>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder={t.autoImgConsolePlaceholder}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && command.trim()) {
                    e.preventDefault();
                    const g = command;
                    setCommand('');
                    runGoal(g);
                  }
                }}
                className="flex-1 min-w-0 w-full px-3 py-2 bg-silk-900 border hairline-border text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
              />
              <button
                type="button"
                disabled={running || !command.trim()}
                onClick={() => {
                  const g = command;
                  setCommand('');
                  runGoal(g);
                }}
                className="px-3 py-2 btn-primary disabled:opacity-40 text-xs font-medium shrink-0 w-full sm:w-auto"
              >
                {t.autoImgRunBtn}
              </button>
            </div>

            <AutopilotLogPanel
              language={language}
              running={running}
              steps={steps}
              summary={summary}
              summaryOk={summaryOk}
              pendingConfirm={pendingConfirm}
              onConfirm={handleConfirmDecision}
              onCancel={() => abortRef.current?.abort()}
            />
          </div>
        </div>
      )}
    </div>
  );
};
