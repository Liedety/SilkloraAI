import React from 'react';
import { CornerDownRight, Download, Wand2, X } from 'lucide-react';
import { AvatarImage } from '../../components/AvatarImage';
import { ActivityProgressBar } from '../../components/ActivityProgressBar';
import { translations } from '../../i18n';
import type { Character, ChatMessage, Group, Language, SceneAsset } from '../../types';

interface ChatOverlaysProps {
  language: Language;
  type: 'character' | 'group';
  group?: Group;
  allCharacters: Character[];
  personaId?: string | null;
  messages: ChatMessage[];
  guidedRegenTargetMsgId: string | null;
  guidedRegenPrompt: string;
  onChangeGuidedRegenPrompt: (val: string) => void;
  onCloseGuidedRegen: () => void;
  onConfirmGuidedRegen: (msg: ChatMessage, guidance: string) => void;
  showSpeakerModal: boolean;
  onCloseSpeakerModal: () => void;
  onSelectSpeaker: (char: Character) => void;
  summaryModalText: string | null;
  isSummarizing: boolean;
  summaryStartedAt: number;
  onCloseSummaryModal: () => void;
  lightboxAsset: { asset: SceneAsset; msgId: string } | null;
  onCloseLightbox: () => void;
}

export const ChatOverlays: React.FC<ChatOverlaysProps> = ({
  language,
  type,
  group,
  allCharacters,
  personaId,
  messages,
  guidedRegenTargetMsgId,
  guidedRegenPrompt,
  onChangeGuidedRegenPrompt,
  onCloseGuidedRegen,
  onConfirmGuidedRegen,
  showSpeakerModal,
  onCloseSpeakerModal,
  onSelectSpeaker,
  summaryModalText,
  isSummarizing,
  summaryStartedAt,
  onCloseSummaryModal,
  lightboxAsset,
  onCloseLightbox,
}) => {
  const t = translations[language];

  return (
    <>
      {/* Guided Bot Regeneration Modal */}
      {guidedRegenTargetMsgId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
          <div className="w-full max-w-sm bg-silk-900 border hairline-border rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Wand2 className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <h3 className="font-medium text-sm text-[#ededee]">{t.guidedRegenTitle}</h3>
              </div>
              <button
                onClick={onCloseGuidedRegen}
                className="p-1 text-silk-400 hover:text-[#ededee] rounded-lg"
              >
                <X className="w-4 h-4" strokeWidth={1.6} />
              </button>
            </div>

            <textarea
              rows={3}
              value={guidedRegenPrompt}
              onChange={(e) => onChangeGuidedRegenPrompt(e.target.value)}
              placeholder={t.guidedRegenPlaceholder}
              className="w-full px-3 py-2 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] resize-none focus:outline-none focus:border-white/30"
              autoFocus
            />

            <div className="flex justify-end gap-2">
              <button
                onClick={onCloseGuidedRegen}
                type="button"
                className="px-3 py-1.5 text-xs text-silk-400 hover:text-[#ededee]"
              >
                {t.cancel}
              </button>
              <button
                onClick={() => {
                  const targetMsg = messages.find((m) => m.id === guidedRegenTargetMsgId);
                  if (targetMsg) {
                    onConfirmGuidedRegen(targetMsg, guidedRegenPrompt);
                  }
                  onCloseGuidedRegen();
                }}
                type="button"
                className="px-4 py-1.5 btn-primary rounded-lg text-xs font-medium"
              >
                {t.regenerate}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Group Next Speaker Selector Modal */}
      {showSpeakerModal && type === 'group' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
          <div className="w-full max-w-xs bg-silk-900 border hairline-border rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-medium text-sm text-[#ededee]">{t.nextSpeakerModalTitle}</h3>
              <button
                onClick={onCloseSpeakerModal}
                className="p-1 text-silk-400 hover:text-[#ededee] rounded-lg"
              >
                <X className="w-4 h-4" strokeWidth={1.6} />
              </button>
            </div>

            <div className="space-y-1.5 max-h-56 overflow-y-auto">
              {allCharacters
                .filter((c) => group?.characterIds.includes(c.id) && c.id !== personaId)
                .map((c) => (
                  <button
                    key={c.id}
                    onClick={() => {
                      onCloseSpeakerModal();
                      onSelectSpeaker(c);
                    }}
                    type="button"
                    className="w-full flex items-center gap-2.5 p-2 rounded-xl bg-silk-950 hover:bg-silk-850 border hairline-border text-left text-xs text-silk-200"
                  >
                    <div className="w-7 h-7 rounded-lg overflow-hidden bg-silk-850 shrink-0">
                      <AvatarImage src={c.avatar} alt={c.name} className="w-full h-full object-cover" />
                    </div>
                    <span className="font-medium truncate flex-1">{c.name}</span>
                    <CornerDownRight className="w-3.5 h-3.5 text-silk-500" strokeWidth={1.6} />
                  </button>
                ))}
              {allCharacters.filter((c) => group?.characterIds.includes(c.id) && c.id !== personaId).length === 0 && (
                <div className="text-center py-4 text-xs text-silk-400">
                  {language === 'ru' ? 'Все персонажи группы выбраны как персона' : 'All group members are chosen as persona'}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Scene Summary Modal (/summary) */}
      {summaryModalText && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
          <div className="w-full max-w-sm bg-silk-900 border hairline-border rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-medium text-sm text-[#ededee]">{t.summaryModalTitle}</h3>
              <button
                onClick={onCloseSummaryModal}
                className="p-1 text-silk-400 hover:text-[#ededee] rounded-lg"
              >
                <X className="w-4 h-4" strokeWidth={1.6} />
              </button>
            </div>
            {isSummarizing ? (
              <ActivityProgressBar
                accent="emerald"
                language={language}
                label={t.summaryGeneratingProgress}
                startedAt={summaryStartedAt}
              />
            ) : (
              <div className="text-xs text-silk-300 leading-relaxed whitespace-pre-wrap max-h-72 overflow-y-auto">
                {summaryModalText}
              </div>
            )}
            <div className="flex justify-end pt-1">
              <button
                onClick={onCloseSummaryModal}
                type="button"
                className="px-4 py-1.5 btn-primary rounded-lg text-xs font-medium"
              >
                {t.close}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Scene Lightbox Modal */}
      {lightboxAsset && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/95 p-4 sm:p-6"
          onClick={onCloseLightbox}
        >
          <div className="flex items-center justify-between gap-2 pb-3" onClick={(e) => e.stopPropagation()}>
            <div className="min-w-0">
              <div className="text-xs font-medium text-[#ededee] truncate">
                {lightboxAsset.asset.perspective || (language === 'ru' ? 'Сцена' : 'Scene')}
              </div>
              {lightboxAsset.asset.modelUsed && (
                <div className="text-[11px] font-mono text-silk-400 truncate">
                  {lightboxAsset.asset.modelUsed} ({lightboxAsset.asset.backendUsed})
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={lightboxAsset.asset.imageData}
                download={`scene-${lightboxAsset.asset.id}.jpg`}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-silk-850 hover:bg-silk-800 text-xs text-[#ededee] border hairline-border"
              >
                <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
                <span>{t.sceneDownloadBtn}</span>
              </a>
              <button
                type="button"
                onClick={onCloseLightbox}
                className="p-2 rounded-lg bg-silk-850 hover:bg-silk-800 text-silk-300 hover:text-[#ededee]"
              >
                <X className="w-4 h-4" strokeWidth={1.6} />
              </button>
            </div>
          </div>

          <div
            className="flex-1 flex items-center justify-center overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={lightboxAsset.asset.imageData}
              alt={lightboxAsset.asset.perspective || 'Scene'}
              className="max-w-full max-h-full object-contain rounded-xl"
            />
          </div>

          {lightboxAsset.asset.prompt && (
            <div
              className="mt-3 p-3 rounded-xl bg-silk-900 border hairline-border text-[11px] font-mono text-silk-400 max-h-24 overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              {lightboxAsset.asset.prompt}
            </div>
          )}
        </div>
      )}
    </>
  );
};
