import React from 'react';
import { AtSign, Camera, Wand2, X } from 'lucide-react';
import { ActivityProgressBar } from '../../components/ActivityProgressBar';
import { translations } from '../../i18n';
import type { Character, Group, Language } from '../../types';

interface CharacterGeneratorModalProps {
  isOpen: boolean;
  language: Language;
  characters: Character[];
  groups: Group[];
  genConcept: string;
  onChangeConcept: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  showMentionDropdown: boolean;
  onSelectMention: (entityName: string) => void;
  genDo: string;
  onChangeDo: (val: string) => void;
  genDont: string;
  onChangeDont: (val: string) => void;
  genPhotoRef: string;
  onChangePhotoRef: (val: string) => void;
  isGenerating: boolean;
  genStartedAt: number;
  onClose: () => void;
  onRunGenerator: () => void;
}

export const CharacterGeneratorModal: React.FC<CharacterGeneratorModalProps> = ({
  isOpen,
  language,
  characters,
  groups,
  genConcept,
  onChangeConcept,
  showMentionDropdown,
  onSelectMention,
  genDo,
  onChangeDo,
  genDont,
  onChangeDont,
  genPhotoRef,
  onChangePhotoRef,
  isGenerating,
  genStartedAt,
  onClose,
  onRunGenerator,
}) => {
  if (!isOpen) return null;
  const t = translations[language];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 animate-fade-in">
      <div className="w-full max-w-sm max-h-[90vh] bg-silk-900 border hairline-border rounded-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b hairline-border">
          <div className="flex items-center gap-2">
            <Wand2 className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
            <h3 className="font-medium text-sm text-[#ededee]">{t.generatorTitle}</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-silk-400 hover:text-[#ededee] rounded-lg"
          >
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Concept textarea with @ mention helper */}
          <div className="relative">
            <label className="block text-xs font-medium text-silk-300 mb-1.5">
              {t.generatorConcept}
            </label>
            <textarea
              rows={3}
              value={genConcept}
              onChange={onChangeConcept}
              placeholder={t.generatorConceptPlaceholder}
              className="w-full px-3 py-2 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30 resize-none"
            />

            {/* @ Mention Autocomplete dropdown */}
            {showMentionDropdown && (
              <div className="absolute left-0 right-0 top-full mt-1 z-20 bg-silk-900 border hairline-border rounded-xl overflow-hidden max-h-36 overflow-y-auto text-xs shadow-xl">
                <div className="px-3 py-2 text-[11px] font-medium text-silk-400 border-b hairline-border">
                  {t.linkLoreHeader}
                </div>
                {characters.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => onSelectMention(c.name)}
                    type="button"
                    className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-silk-850 text-left text-silk-200"
                  >
                    <AtSign className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                    <span className="font-medium">{c.name}</span>
                    <span className="text-[11px] text-silk-500">{t.navCharacters}</span>
                  </button>
                ))}
                {groups.map((g) => (
                  <button
                    key={g.id}
                    onClick={() => onSelectMention(g.name)}
                    type="button"
                    className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-silk-850 text-left text-silk-200"
                  >
                    <AtSign className="w-3.5 h-3.5 theme-accent-text" strokeWidth={1.6} />
                    <span className="font-medium">{g.name}</span>
                    <span className="text-[11px] text-silk-500">{t.navGroups}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-silk-300 mb-1.5">{t.generatorDo}</label>
            <input
              type="text"
              value={genDo}
              onChange={(e) => onChangeDo(e.target.value)}
              placeholder={t.generatorDoPlaceholder}
              className="w-full px-3 py-2 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-silk-300 mb-1.5">{t.generatorDont}</label>
            <input
              type="text"
              value={genDont}
              onChange={(e) => onChangeDont(e.target.value)}
              placeholder={t.generatorDontPlaceholder}
              className="w-full px-3 py-2 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
            />
          </div>

          {/* Photo reference upload */}
          <div>
            <label className="block text-xs font-medium text-silk-300 mb-1.5">{t.referencePhoto}</label>
            <div className="flex items-center gap-3">
              {genPhotoRef ? (
                <div className="relative w-12 h-12 rounded-lg overflow-hidden border hairline-border shrink-0">
                  <img src={genPhotoRef} alt="Ref" className="w-full h-full object-cover" />
                  <button
                    onClick={() => onChangePhotoRef('')}
                    className="absolute top-0 right-0 p-0.5 bg-black/75 text-white"
                  >
                    <X className="w-3 h-3" strokeWidth={1.6} />
                  </button>
                </div>
              ) : (
                <label className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-silk-850 border border-dashed hairline-border text-xs text-silk-200 hover:text-[#ededee] cursor-pointer">
                  <Camera className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                  <span>{t.attachPhotoRef}</span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const r = new FileReader();
                      r.onload = (ev) => onChangePhotoRef(ev.target?.result as string);
                      r.readAsDataURL(file);
                    }}
                    className="hidden"
                  />
                </label>
              )}
            </div>
          </div>
          {isGenerating && (
            <ActivityProgressBar
              accent="violet"
              language={language}
              label={t.generating}
              startedAt={genStartedAt}
            />
          )}
        </div>

        {/* Footer */}
        <div className="p-3 border-t hairline-border flex justify-end gap-2 bg-silk-900">
          <button
            onClick={onClose}
            type="button"
            className="px-3 py-1.5 text-xs text-silk-400 hover:text-[#ededee] rounded-lg"
          >
            {t.cancel}
          </button>
          <button
            onClick={onRunGenerator}
            disabled={isGenerating || !genConcept.trim()}
            type="button"
            className="flex items-center gap-1.5 px-4 py-2 btn-primary disabled:opacity-50 rounded-lg text-xs font-medium"
          >
            <Wand2 className="w-3.5 h-3.5" strokeWidth={1.6} />
            <span>{isGenerating ? t.generating : t.generateButton}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
