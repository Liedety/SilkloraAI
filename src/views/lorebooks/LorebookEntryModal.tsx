import React, { useState } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { AppSelect } from '../../components/AppSelect';
import { translations } from '../../i18n';
import type {
  Language,
  LorebookEntry,
  LorebookPosition,
  LorebookRole,
  LorebookSelectiveLogic,
} from '../../types';

interface LorebookEntryModalProps {
  language: Language;
  entry: LorebookEntry;
  onClose: () => void;
  onSave: (updated: LorebookEntry) => void;
}

function joinKeys(keys: string[]): string {
  return (keys || []).join(', ');
}

function splitKeys(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const LorebookEntryModal: React.FC<LorebookEntryModalProps> = ({
  language,
  entry,
  onClose,
  onSave,
}) => {
  const t = translations[language];
  const [draft, setDraft] = useState<LorebookEntry>({ ...entry });
  const [keysText, setKeysText] = useState(joinKeys(entry.keys));
  const [secondaryText, setSecondaryText] = useState(joinKeys(entry.secondaryKeys));
  const [showAdvanced, setShowAdvanced] = useState(
    Boolean(
      entry.group ||
        entry.preventRecursion ||
        entry.excludeRecursion ||
        entry.delayUntilRecursion > 0 ||
        entry.sticky > 0 ||
        entry.cooldown > 0 ||
        entry.delay > 0 ||
        entry.scanDepth !== null && entry.scanDepth !== undefined ||
        entry.caseSensitive !== null && entry.caseSensitive !== undefined ||
        entry.matchWholeWords !== null && entry.matchWholeWords !== undefined
    )
  );

  const handleConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      ...draft,
      keys: splitKeys(keysText),
      secondaryKeys: splitKeys(secondaryText),
      order: Number.isFinite(Number(draft.order)) ? Number(draft.order) : 100,
      depth: Math.max(0, Number(draft.depth) || 0),
      probability: Math.max(0, Math.min(100, Number(draft.probability) || 0)),
      groupWeight: Math.max(1, Number(draft.groupWeight) || 100),
      delayUntilRecursion: Math.max(0, Number(draft.delayUntilRecursion) || 0),
      sticky: Math.max(0, Number(draft.sticky) || 0),
      cooldown: Math.max(0, Number(draft.cooldown) || 0),
      delay: Math.max(0, Number(draft.delay) || 0),
    });
  };

  const triStateValue = (v?: boolean | null) =>
    v === true ? 'yes' : v === false ? 'no' : 'inherit';

  const parseTriState = (v: string): boolean | null =>
    v === 'yes' ? true : v === 'no' ? false : null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-3 sm:p-5">
      <form
        onSubmit={handleConfirm}
        className="w-full max-w-2xl max-h-[90vh] flex flex-col ui-card-radius bg-silk-950 border border-white/25 overflow-hidden"
      >
        <div className="px-4 py-3 bg-silk-900 border-b hairline-border flex items-center justify-between gap-3 shrink-0">
          <h3 className="text-sm font-medium text-[#ededee] truncate">{t.lorebookEntryTitle}</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-silk-300"
          >
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
          {/* Comment & Quick flags */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-silk-300 mb-1">
                {t.lorebookEntryComment}
              </label>
              <input
                type="text"
                value={draft.comment}
                onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
                className="w-full px-3 py-2 ui-control-radius bg-silk-900 border hairline-border text-xs text-[#ededee] focus:outline-none focus:border-white/30"
              />
            </div>

            <div className="flex items-end gap-2">
              <button
                type="button"
                onClick={() => setDraft({ ...draft, enabled: !draft.enabled })}
                className={`flex-1 py-2 px-3 ui-control-radius border text-xs font-medium transition-colors ${
                  draft.enabled
                    ? 'theme-accent-bg text-[var(--theme-on-accent)] border-white/30'
                    : 'bg-silk-900 hairline-border text-silk-400'
                }`}
              >
                {draft.enabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                onClick={() => setDraft({ ...draft, constant: !draft.constant })}
                className={`flex-[2] py-2 px-3 ui-control-radius border text-xs font-medium transition-colors ${
                  draft.constant
                    ? 'bg-silk-850 border-white/30 text-[#ededee]'
                    : 'bg-silk-900 hairline-border text-silk-400'
                }`}
              >
                {t.lorebookConstant}
              </button>
            </div>
          </div>

          {/* Keys */}
          <div>
            <label className="block text-xs font-medium text-silk-300 mb-1">
              {t.lorebookEntryKeys}
            </label>
            <input
              type="text"
              value={keysText}
              onChange={(e) => setKeysText(e.target.value)}
              placeholder="Академия, /север(н|а)/i"
              disabled={draft.constant}
              className="w-full px-3 py-2 bg-silk-900 border hairline-border text-xs text-[#ededee] font-mono disabled:opacity-40 focus:outline-none focus:border-white/30"
            />
          </div>

          {/* Secondary Keys + Selective Logic */}
          {!draft.constant && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-silk-300 mb-1">
                  {t.lorebookEntrySecondaryKeys}
                </label>
                <input
                  type="text"
                  value={secondaryText}
                  onChange={(e) => setSecondaryText(e.target.value)}
                  className="w-full px-3 py-2 bg-silk-900 border hairline-border text-xs text-[#ededee] font-mono focus:outline-none focus:border-white/30"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-silk-300 mb-1">
                  {t.lorebookSelectiveLogic}
                </label>
                <AppSelect
                  value={draft.selectiveLogic}
                  onChange={(v) => setDraft({ ...draft, selectiveLogic: v as LorebookSelectiveLogic })}
                  options={[
                    { value: 'and_any', label: t.lorebookLogicAndAny },
                    { value: 'and_all', label: t.lorebookLogicAndAll },
                    { value: 'not_all', label: t.lorebookLogicNotAll },
                    { value: 'not_any', label: t.lorebookLogicNotAny },
                  ]}
                />
              </div>
            </div>
          )}

          {/* Content */}
          <div>
            <label className="block text-xs font-medium text-silk-300 mb-1">
              {t.lorebookEntryContent}
            </label>
            <textarea
              rows={5}
              value={draft.content}
              onChange={(e) => setDraft({ ...draft, content: e.target.value })}
              className="w-full px-3 py-2 bg-silk-900 border hairline-border text-xs text-[#ededee] leading-relaxed resize-y focus:outline-none focus:border-white/30"
            />
          </div>

          {/* Position, Depth/Role, Order, Probability */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-silk-300 mb-1">
                {t.lorebookPosition}
              </label>
              <AppSelect
                value={draft.position}
                onChange={(v) => setDraft({ ...draft, position: v as LorebookPosition })}
                options={[
                  { value: 'before_char', label: t.lorebookPosBeforeChar },
                  { value: 'after_char', label: t.lorebookPosAfterChar },
                  { value: 'em_top', label: t.lorebookPosEmTop },
                  { value: 'em_bottom', label: t.lorebookPosEmBottom },
                  { value: 'an_top', label: t.lorebookPosAnTop },
                  { value: 'an_bottom', label: t.lorebookPosAnBottom },
                  { value: 'at_depth', label: t.lorebookPosAtDepth },
                ]}
              />
            </div>

            <div className="grid grid-cols-2 gap-2 items-end">
              <div>
                <label className="block text-xs font-medium text-silk-300 mb-1">
                  {t.lorebookOrderLabel}
                </label>
                <input
                  type="number"
                  value={draft.order}
                  onChange={(e) => setDraft({ ...draft, order: Number(e.target.value) })}
                  className="w-full px-3 py-2 bg-silk-900 border hairline-border text-xs text-[#ededee] font-mono tabular-nums focus:outline-none focus:border-white/30"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-silk-300 mb-1">
                  {t.lorebookProbabilityLabel}
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={draft.probability}
                  onChange={(e) => setDraft({ ...draft, probability: Number(e.target.value) })}
                  disabled={!draft.useProbability}
                  className="w-full px-3 py-2 bg-silk-900 border hairline-border text-xs text-[#ededee] font-mono tabular-nums disabled:opacity-40 focus:outline-none focus:border-white/30"
                />
              </div>
            </div>
          </div>

          {draft.position === 'at_depth' && (
            <div className="grid grid-cols-2 gap-3 p-3 bg-silk-900 border hairline-border">
              <div>
                <label className="block text-xs font-medium text-silk-300 mb-1">
                  {t.lorebookDepthLabel}
                </label>
                <input
                  type="number"
                  min={0}
                  max={50}
                  value={draft.depth}
                  onChange={(e) => setDraft({ ...draft, depth: Number(e.target.value) })}
                  className="w-full px-3 py-2 bg-silk-950 border hairline-border text-xs text-[#ededee] font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-silk-300 mb-1">
                  {t.lorebookRoleLabel}
                </label>
                <AppSelect
                  value={draft.role}
                  onChange={(v) => setDraft({ ...draft, role: v as LorebookRole })}
                  options={[
                    { value: 'system', label: 'System' },
                    { value: 'user', label: 'User' },
                    { value: 'assistant', label: 'Assistant' },
                  ]}
                />
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-silk-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={draft.useProbability}
              onChange={(e) => setDraft({ ...draft, useProbability: e.target.checked })}
              className="accent-white"
            />
            <span>{t.lorebookUseProbability}</span>
          </label>

          {/* Collapsible Advanced ST Rules */}
          <div className="border hairline-border bg-silk-900">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="w-full px-3 py-2.5 flex items-center justify-between text-xs font-medium text-[#ededee]"
            >
              <span>{t.lorebookAdvancedRules}</span>
              {showAdvanced ? (
                <ChevronDown className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
              ) : (
                <ChevronRight className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
              )}
            </button>

            {showAdvanced && (
              <div className="px-3 pb-3 pt-1 space-y-3 border-t hairline-border">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.lorebookGroupLabel}</label>
                    <input
                      type="text"
                      value={draft.group}
                      onChange={(e) => setDraft({ ...draft, group: e.target.value })}
                      className="w-full px-2.5 py-1.5 bg-silk-950 border hairline-border text-xs text-[#ededee]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.lorebookGroupWeight}</label>
                    <input
                      type="number"
                      min={1}
                      value={draft.groupWeight}
                      onChange={(e) => setDraft({ ...draft, groupWeight: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 bg-silk-950 border hairline-border text-xs text-[#ededee] font-mono tabular-nums"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-silk-300 pt-4 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.groupOverride}
                      onChange={(e) => setDraft({ ...draft, groupOverride: e.target.checked })}
                      className="accent-white"
                    />
                    <span>{t.lorebookGroupOverride}</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.lorebookSticky}</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.sticky}
                      onChange={(e) => setDraft({ ...draft, sticky: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 bg-silk-950 border hairline-border text-xs text-[#ededee] font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.lorebookCooldown}</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.cooldown}
                      onChange={(e) => setDraft({ ...draft, cooldown: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 bg-silk-950 border hairline-border text-xs text-[#ededee] font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.lorebookDelay}</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.delay}
                      onChange={(e) => setDraft({ ...draft, delay: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 bg-silk-950 border hairline-border text-xs text-[#ededee] font-mono tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <label className="flex items-center gap-2 text-xs text-silk-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.preventRecursion}
                      onChange={(e) => setDraft({ ...draft, preventRecursion: e.target.checked })}
                      className="accent-white"
                    />
                    <span>{t.lorebookPreventRecursion}</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs text-silk-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.excludeRecursion}
                      onChange={(e) => setDraft({ ...draft, excludeRecursion: e.target.checked })}
                      className="accent-white"
                    />
                    <span>{t.lorebookExcludeRecursion}</span>
                  </label>
                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.lorebookDelayUntilRec}</label>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={draft.delayUntilRecursion}
                      onChange={(e) => setDraft({ ...draft, delayUntilRecursion: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 bg-silk-950 border hairline-border text-xs text-[#ededee] font-mono tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.lorebookScanOverride}</label>
                    <input
                      type="number"
                      min={0}
                      max={64}
                      value={draft.scanDepth ?? ''}
                      placeholder={t.lorebookInherit}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          scanDepth: e.target.value === '' ? null : Number(e.target.value),
                        })
                      }
                      className="w-full px-2.5 py-1.5 bg-silk-950 border hairline-border text-xs text-[#ededee] font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.lorebookCaseSensitive}</label>
                    <AppSelect
                      value={triStateValue(draft.caseSensitive)}
                      onChange={(v) => setDraft({ ...draft, caseSensitive: parseTriState(v) })}
                      options={[
                        { value: 'inherit', label: t.lorebookInherit },
                        { value: 'yes', label: t.lorebookYes },
                        { value: 'no', label: t.lorebookNo },
                      ]}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.lorebookWholeWords}</label>
                    <AppSelect
                      value={triStateValue(draft.matchWholeWords)}
                      onChange={(v) => setDraft({ ...draft, matchWholeWords: parseTriState(v) })}
                      options={[
                        { value: 'inherit', label: t.lorebookInherit },
                        { value: 'yes', label: t.lorebookYes },
                        { value: 'no', label: t.lorebookNo },
                      ]}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="px-4 py-3 bg-silk-900 border-t hairline-border flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-xs text-silk-300"
          >
            {t.cancel}
          </button>
          <button type="submit" className="px-4 py-2 ui-control-radius btn-primary text-xs font-medium">
            {t.save}
          </button>
        </div>
      </form>
    </div>
  );
};
