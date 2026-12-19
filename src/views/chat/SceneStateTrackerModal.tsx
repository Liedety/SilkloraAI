import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Lock, MapPin, Unlock, X } from 'lucide-react';
import { translations } from '../../i18n';
import type { Character, Language, SceneActorState, SceneState } from '../../types';

interface SceneStateTrackerModalProps {
  isOpen: boolean;
  onClose: () => void;
  language: Language;
  initialState?: SceneState;
  characters: Character[];
  onSave: (nextState: SceneState) => Promise<void> | void;
}

export const SceneStateTrackerModal: React.FC<SceneStateTrackerModalProps> = ({
  isOpen,
  onClose,
  language,
  initialState,
  characters,
  onSave,
}) => {
  const t = translations[language];
  const [locationName, setLocationName] = useState('');
  const [visualAnchor, setVisualAnchor] = useState('');
  const [lighting, setLighting] = useState('');
  const [weatherOrAtmosphere, setWeatherOrAtmosphere] = useState('');
  const [locked, setLocked] = useState(true);
  const [propsText, setPropsText] = useState('');
  const [actors, setActors] = useState<SceneActorState[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setLocationName(initialState?.location?.locationName || '');
    setVisualAnchor(initialState?.location?.visualAnchor || '');
    setLighting(initialState?.location?.lighting || '');
    setWeatherOrAtmosphere(initialState?.location?.weatherOrAtmosphere || '');
    setLocked(initialState?.location?.locked !== false);
    setPropsText((initialState?.props || []).join(', '));

    const existing = initialState?.actors ? initialState.actors.map((a) => ({ ...a })) : [];
    for (const ch of characters) {
      if (!existing.some((a) => a.characterId === ch.id || a.name.toLowerCase() === ch.name.toLowerCase())) {
        existing.push({
          characterId: ch.id,
          name: ch.name,
          clothing: '',
          poseOrAction: '',
          expression: '',
          positionInScene: '',
        });
      }
    }
    setActors(existing);
  }, [isOpen, initialState, characters]);

  if (!isOpen || typeof document === 'undefined') return null;

  const updateActor = (idx: number, patch: Partial<SceneActorState>) => {
    setActors((prev) => prev.map((a, i) => (i === idx ? { ...a, ...patch } : a)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const nextProps = propsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);
      const nextState: SceneState = {
        location: {
          locationId: initialState?.location?.locationId || `loc_${Date.now()}`,
          locationName: locationName.trim() || (language === 'ru' ? 'Текущая сцена' : 'Current scene'),
          visualAnchor: visualAnchor.trim(),
          lighting: lighting.trim(),
          weatherOrAtmosphere: weatherOrAtmosphere.trim(),
          locked,
        },
        actors: actors.map((a) => ({
          ...a,
          clothing: (a.clothing || '').trim(),
          poseOrAction: (a.poseOrAction || '').trim(),
          expression: (a.expression || '').trim(),
          positionInScene: (a.positionInScene || '').trim(),
        })),
        props: nextProps,
        lastCameraAngle: initialState?.lastCameraAngle || 'medium shot',
        lastCompositionPrompt: initialState?.lastCompositionPrompt,
        lastAnalyzedMsgId: initialState?.lastAnalyzedMsgId,
        updatedAt: Date.now(),
      };
      await onSave(nextState);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/80 p-3 sm:p-5"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[88vh] flex flex-col bg-silk-950 border hairline-border ui-card-radius overflow-hidden animate-pop-in"
      >
        {/* Header */}
        <div className="px-4 py-3 bg-silk-900 border-b hairline-border flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <MapPin className="w-4 h-4 theme-accent-text shrink-0" strokeWidth={1.6} />
            <h3 className="text-sm font-medium text-[#ededee] truncate">{t.sceneTrackerTitle}</h3>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setLocked((v) => !v)}
              className={`px-2 py-1 ui-control-radius border text-[11px] font-medium flex items-center gap-1 ${
                locked
                  ? 'theme-accent-bg text-[var(--theme-on-accent)] border-white/30'
                  : 'bg-silk-850 hairline-border text-silk-300'
              }`}
            >
              {locked ? <Lock className="w-3 h-3" strokeWidth={1.6} /> : <Unlock className="w-3 h-3" strokeWidth={1.6} />}
              <span>{locked ? t.sceneAnchorPinnedBadge : t.scenePinAnchorBtn}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-silk-300"
            >
              <X className="w-4 h-4" strokeWidth={1.6} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          <div className="space-y-2.5 p-3 ui-surface-radius bg-silk-900 border hairline-border">
            <div>
              <label className="block text-[11px] text-silk-400 mb-1">{t.sceneTrackerLocation}</label>
              <input
                type="text"
                value={locationName}
                onChange={(e) => setLocationName(e.target.value)}
                className="w-full px-3 py-2 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] focus:outline-none focus:border-white/30"
              />
            </div>
            <div>
              <label className="block text-[11px] text-silk-400 mb-1">{t.sceneTrackerVisualAnchor}</label>
              <textarea
                rows={2}
                value={visualAnchor}
                onChange={(e) => setVisualAnchor(e.target.value)}
                className="w-full px-3 py-2 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] resize-none focus:outline-none focus:border-white/30"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-silk-400 mb-1">{t.sceneTrackerLighting}</label>
                <input
                  type="text"
                  value={lighting}
                  onChange={(e) => setLighting(e.target.value)}
                  className="w-full px-3 py-2 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] focus:outline-none focus:border-white/30"
                />
              </div>
              <div>
                <label className="block text-[11px] text-silk-400 mb-1">{t.sceneTrackerAtmosphere}</label>
                <input
                  type="text"
                  value={weatherOrAtmosphere}
                  onChange={(e) => setWeatherOrAtmosphere(e.target.value)}
                  className="w-full px-3 py-2 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] focus:outline-none focus:border-white/30"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-silk-400 mb-1">{t.sceneTrackerProps}</label>
              <input
                type="text"
                value={propsText}
                onChange={(e) => setPropsText(e.target.value)}
                className="w-full px-3 py-2 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] focus:outline-none focus:border-white/30"
              />
            </div>
          </div>

          {actors.map((actor, idx) => (
            <div
              key={`${actor.characterId}-${idx}`}
              className="space-y-2.5 p-3 ui-surface-radius bg-silk-900 border hairline-border"
            >
              <div className="text-xs font-medium text-[#ededee]">{actor.name}</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-silk-400 mb-1">{t.sceneTrackerClothing}</label>
                  <input
                    type="text"
                    value={actor.clothing || ''}
                    onChange={(e) => updateActor(idx, { clothing: e.target.value })}
                    className="w-full px-3 py-1.5 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] focus:outline-none focus:border-white/30"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-silk-400 mb-1">{t.sceneTrackerExpression}</label>
                  <input
                    type="text"
                    value={actor.expression || ''}
                    onChange={(e) => updateActor(idx, { expression: e.target.value })}
                    className="w-full px-3 py-1.5 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] focus:outline-none focus:border-white/30"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-silk-400 mb-1">{t.sceneTrackerPose}</label>
                <input
                  type="text"
                  value={actor.poseOrAction || ''}
                  onChange={(e) => updateActor(idx, { poseOrAction: e.target.value })}
                  className="w-full px-3 py-1.5 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] focus:outline-none focus:border-white/30"
                />
              </div>
              <div>
                <label className="block text-[11px] text-silk-400 mb-1">{t.sceneTrackerPosition}</label>
                <input
                  type="text"
                  value={actor.positionInScene || ''}
                  onChange={(e) => updateActor(idx, { positionInScene: e.target.value })}
                  className="w-full px-3 py-1.5 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] focus:outline-none focus:border-white/30"
                />
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 bg-silk-900 border-t hairline-border flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-xs text-silk-300"
          >
            {t.cancel}
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 ui-control-radius btn-primary disabled:opacity-50 text-xs font-medium"
          >
            {t.save}
          </button>
        </div>
      </form>
    </div>,
    document.body
  );
};
