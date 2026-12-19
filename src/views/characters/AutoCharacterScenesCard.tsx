import React, { useRef, useState } from 'react';
import { Camera, Cpu, Upload, X } from 'lucide-react';
import { AutopilotLogPanel } from '../../components/AutopilotLogPanel';
import { appToast } from '../../components/AppDialog';
import { translations } from '../../i18n';
import type { ApiKeyConfig, AppSettings, CharacterImageGenConfig, Language } from '../../types';
import {
  runImageAutopilot,
  type AutopilotConfirmationRequest,
  type AutopilotStepEntry,
} from '../../services/ai/imageAutopilot';
import { isRasterImageDataUrl } from '../../utils/imageUtils';

interface AutoCharacterScenesCardProps {
  language: Language;
  settings?: AppSettings;
  activeApiKey?: ApiKeyConfig;
  characterName: string;
  characterDescription: string;
  characterScenario: string;
  avatar: string;
  imageGen: CharacterImageGenConfig;
  isUploadingRefs: boolean;
  onUpdateImageGen: (patch: Partial<CharacterImageGenConfig>) => void;
  onUploadRefPhotos: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onUseAvatarAsRef: () => void;
}

export const AutoCharacterScenesCard: React.FC<AutoCharacterScenesCardProps> = ({
  language,
  settings,
  activeApiKey,
  characterName,
  characterDescription,
  characterScenario,
  avatar,
  imageGen,
  isUploadingRefs,
  onUpdateImageGen,
  onUploadRefPhotos,
  onUseAvatarAsRef,
}) => {
  const t = translations[language];
  const [wish, setWish] = useState(imageGen.styleHint || '');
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

  const handlePrepare = async () => {
    if (running) return;
    if (!settings?.localHubUrl?.trim()) {
      appToast(t.autoImgNoLocalHubUrl, 'info');
      return;
    }

    const mode = imageGen.mode === 'lora' ? 'lora' : 'reference';
    const hasPhoto = (imageGen.referenceImages || []).some((u) => isRasterImageDataUrl(u)) || isRasterImageDataUrl(avatar);
    if (mode === 'lora' && !hasPhoto) {
      appToast(t.autoImgNoPhotosHint, 'info');
      return;
    }

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    setSteps([]);
    setSummary(null);
    setSummaryOk(null);
    setPendingConfirm(null);

    const goal =
      mode === 'lora'
        ? `Prepare the PC hub and train a LoRA adapter for character "${characterName || 'character'}". Check installed engines, VRAM/RAM, disk reserve (5 GB), select or download a compatible full .safetensors/.ckpt base checkpoint + missing companions, ensure the CUDA LoRA trainer is installed, generate appearance prompt & trigger word, run training with uploaded photos, and save the LoRA config back to the character.${wish.trim() ? ` Style/wish: ${wish.trim()}` : ''}`
        : `Prepare the PC hub for reference-based scene generation for character "${characterName || 'character'}". Check installed engine, VRAM/RAM, disk reserve (5 GB), pick or download the best matching ready model + missing companions for this character's style, tune quality settings, and save the character appearance prompt.${wish.trim() ? ` Style/wish: ${wish.trim()}` : ''}`;

    try {
      const res = await runImageAutopilot({
        goal,
        settings,
        activeApiKey,
        language,
        character: {
          name: characterName || 'Character',
          description: characterDescription,
          scenario: characterScenario,
          mode,
          referenceImages: imageGen.referenceImages,
          avatar,
          appearancePrompt: imageGen.appearancePrompt,
          styleHint: wish.trim() || imageGen.styleHint,
          loraName: imageGen.loraName,
          loraTrigger: imageGen.loraTrigger,
        },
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
      if (res.updatedImageGen) {
        onUpdateImageGen({ ...res.updatedImageGen, ...(wish.trim() ? { styleHint: wish.trim() } : {}) });
      } else if (wish.trim()) {
        onUpdateImageGen({ styleHint: wish.trim() });
      }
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
    <div className="p-4 ui-card-radius bg-silk-900 border hairline-border space-y-4">
      {/* Header Enable Switch */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-start gap-2 text-sm font-medium text-[#ededee] leading-snug">
            <Cpu className="w-4 h-4 theme-accent-text shrink-0 mt-0.5" strokeWidth={1.6} />
            <span>{t.enableSceneImageGen}</span>
          </div>
          <p className="text-xs text-silk-400 mt-1 leading-snug">{t.autoImgCharMinimalDesc}</p>
        </div>
        <button
          type="button"
          onClick={() => onUpdateImageGen({ enabled: !imageGen.enabled })}
          className={`relative w-11 h-6 shrink-0 border border-white/25 transition-colors ${
            imageGen.enabled ? 'theme-accent-bg' : 'bg-silk-850'
          }`}
        >
          <span
            className={`absolute top-1 left-1 w-4 h-4 transition-transform ${
              imageGen.enabled
                ? 'translate-x-5 bg-[var(--theme-on-accent)]'
                : 'translate-x-0 bg-[#ededee]'
            }`}
          />
        </button>
      </div>

      {imageGen.enabled && (
        <div className="space-y-4 pt-3 border-t hairline-border">
          {/* Compact Mode Switcher: Reference / LoRA */}
          <div className="grid grid-cols-2 gap-1.5 p-1 ui-surface-radius bg-silk-950 border hairline-border">
            <button
              type="button"
              onClick={() => onUpdateImageGen({ mode: 'reference' })}
              className={`py-2 px-2.5 ui-control-radius text-xs font-medium transition-colors ${
                imageGen.mode !== 'lora'
                  ? 'btn-primary'
                  : 'text-silk-400 hover:text-[#ededee]'
              }`}
            >
              {t.autoImgModeRef}
            </button>
            <button
              type="button"
              onClick={() => onUpdateImageGen({ mode: 'lora' })}
              className={`py-2 px-2.5 ui-control-radius text-xs font-medium transition-colors ${
                imageGen.mode === 'lora'
                  ? 'btn-primary'
                  : 'text-silk-400 hover:text-[#ededee]'
              }`}
            >
              {t.autoImgModeLora}
            </button>
          </div>

          {/* Photo Upload (1..4) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-medium text-silk-300">
                {t.refPhotosLabel} ({(imageGen.referenceImages || []).length}/4)
              </span>
              <div className="flex items-center gap-1.5">
                {isRasterImageDataUrl(avatar) && (imageGen.referenceImages || []).length < 4 && (
                  <button
                    type="button"
                    onClick={onUseAvatarAsRef}
                    className="px-2.5 py-1.5 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-xs text-silk-200 flex items-center gap-1.5"
                  >
                    <Camera className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                    <span>{t.useAvatarAsRefBtn}</span>
                  </button>
                )}
                <label className="px-2.5 py-1.5 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-xs text-[#ededee] cursor-pointer flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                  <span>{isUploadingRefs ? '...' : t.addRefPhotos}</span>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={onUploadRefPhotos}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {(imageGen.referenceImages || []).length > 0 && (
              <div className="grid grid-cols-4 gap-2">
                {(imageGen.referenceImages || []).map((src, idx) => (
                  <div key={idx} className="relative aspect-square ui-control-radius overflow-hidden border hairline-border bg-silk-950">
                    <img src={src} alt="" className="w-full h-full object-cover" />
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateImageGen({
                          referenceImages: (imageGen.referenceImages || []).filter((_, i) => i !== idx),
                        })
                      }
                      className="absolute top-1 right-1 p-0.5 bg-black/80 text-white"
                    >
                      <X className="w-3 h-3" strokeWidth={1.6} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Optional Wish / Style Hint */}
          <div>
            <label className="block text-xs font-medium text-silk-300 mb-1">
              {t.autoImgWishLabel}
            </label>
            <input
              type="text"
              value={wish}
              onChange={(e) => {
                setWish(e.target.value);
                onUpdateImageGen({ styleHint: e.target.value });
              }}
              placeholder={t.autoImgWishPlaceholder}
              className="w-full px-3 py-2 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
            />
          </div>

          {/* Summary of AI-prepared LoRA / Prompt */}
          {(imageGen.loraName || imageGen.appearancePrompt) && (
            <div className="p-2.5 ui-surface-radius bg-silk-950 border hairline-border text-[11px] space-y-1">
              <div className="font-mono text-silk-400">{t.autoImgActiveModelLabel}</div>
              {imageGen.loraName && (
                <div className="font-mono text-[#ededee] truncate">
                  LoRA: {imageGen.loraName} {imageGen.loraTrigger ? `(${imageGen.loraTrigger})` : ''}
                </div>
              )}
              {imageGen.appearancePrompt && (
                <p className="text-silk-300 line-clamp-2 leading-snug">{imageGen.appearancePrompt}</p>
              )}
            </div>
          )}

          {/* Primary Action Button */}
          <button
            type="button"
            disabled={running}
            onClick={handlePrepare}
            className="w-full py-2.5 px-4 ui-control-radius btn-primary disabled:opacity-50 text-xs font-medium flex items-center justify-center gap-2"
          >
            <Cpu className="w-4 h-4" strokeWidth={1.6} />
            <span>{running ? t.autoImgPreparing : t.autoImgPrepareBtn}</span>
          </button>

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
      )}
    </div>
  );
};
