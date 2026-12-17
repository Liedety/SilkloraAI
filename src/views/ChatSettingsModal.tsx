import React, { useState, useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  X,
  Brain,
  Sliders,
  History as HistoryIcon,
  Plus,
  Trash2,
  Edit2,
  Check,
  Heart,
  MapPin,
  Lock,
  Unlock,
  BookOpen,
  ChevronDown,
  ChevronUp,
  type LucideIcon,
} from 'lucide-react';
import { db, getLocalizedTextStyle } from '../db';
import type {
  ChatSession,
  Language,
  RelationshipDetail,
} from '../types';
import { translations } from '../i18n';
import { AvatarImage } from '../components/AvatarImage';
import { AppSelect } from '../components/AppSelect';
import { LorebookPicker } from '../components/LorebookPicker';
import { MemoryGraphView } from '../components/MemoryGraphView';
import { SceneGuideModal, SceneHelpButton } from '../components/SceneHelp';
import {
  clampRelationshipScore,
  filterRelationshipTargets,
  getBondRolePresets,
  getRelationshipStage,
  getRelationshipStagePresets,
} from '../utils/relationships';

interface ChatSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  session: ChatSession;
  language: Language;
  onSwitchSession: (sessionId: string) => void;
  onCreateNewSession: () => void;
}

export const ChatSettingsModal: React.FC<ChatSettingsModalProps> = ({
  isOpen,
  onClose,
  session,
  language,
  onSwitchSession,
  onCreateNewSession,
}) => {
  const t = translations[language];
  const [activeTab, setActiveTab] = useState<'roleplay' | 'relations' | 'memory' | 'history'>('roleplay');
  const [showSceneGuide, setShowSceneGuide] = useState(false);

  const allCharacters = useLiveQuery(() => db.characters.toArray()) || [];
  const allSessions = useLiveQuery(
    async () =>
      (await db.chats.where('targetId').equals(session.targetId).toArray()).sort(
        (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
      ),
    [session.targetId]
  ) || [];
  const memoryNodes = useLiveQuery(
    () => db.memoryNodes.where('chatId').equals(session.id).toArray(),
    [session.id]
  ) || [];
  const memoryEdges = useLiveQuery(
    () => db.memoryEdges.where('chatId').equals(session.id).toArray(),
    [session.id]
  ) || [];
  const textStyles = useLiveQuery(() => db.textStyles.toArray()) || [];
  const settings = useLiveQuery(() => db.settings.get('default'));
  const activeDefaultStyle = textStyles.find((st) => st.id === settings?.textStyleId);

  const group = useLiveQuery(
    () => (session.type === 'group' ? db.groups.get(session.targetId) : undefined),
    [session]
  );

  const [personaId, setPersonaId] = useState<string | null>(session.personaId || null);
  const [thoughtsEnabled, setThoughtsEnabled] = useState(session.thoughtsEnabled === true);
  const [chatDirectives, setChatDirectives] = useState(session.chatDirectives || '');
  const [relationships, setRelationships] = useState<Record<string, number>>(session.relationships || {});
  const [relationshipDetails, setRelationshipDetails] = useState<Record<string, RelationshipDetail>>(
    session.relationshipDetails || {}
  );
  const [expandedBondIds, setExpandedBondIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setPersonaId(session.personaId || null);
    setThoughtsEnabled(session.thoughtsEnabled === true);
    setChatDirectives(session.chatDirectives || '');
    setRelationships(session.relationships || {});
    setRelationshipDetails(session.relationshipDetails || {});
  }, [
    session.id,
    session.personaId,
    session.thoughtsEnabled,
    session.chatDirectives,
    session.relationships,
    session.relationshipDetails,
  ]);

  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  if (!isOpen) return null;

  const availablePersonas = allCharacters.filter(
    (c) => session.type === 'group' || c.id !== session.targetId
  );

  const relationshipTargets = filterRelationshipTargets({
    sessionType: session.type,
    targetId: session.targetId,
    personaId,
    allCharacters,
    groupCharacterIds: group?.characterIds,
  });
  const stagePresets = getRelationshipStagePresets(language);
  const bondRolePresets = getBondRolePresets(language);

  const handleSaveRoleplay = async () => {
    const fresh = await db.chats.get(session.id);
    await db.chats.update(session.id, {
      personaId,
      thoughtsEnabled,
      chatDirectives,
      relationships: { ...(fresh?.relationships || {}), ...relationships },
      relationshipDetails: { ...(fresh?.relationshipDetails || {}), ...relationshipDetails },
    });
  };

  const handleAffinityChange = async (charId: string, rawVal: number) => {
    const val = clampRelationshipScore(rawVal);
    const fresh = await db.chats.get(session.id);
    const updated = { ...(fresh?.relationships || {}), ...relationships, [charId]: val };
    setRelationships(updated);
    await db.chats.update(session.id, { relationships: updated });
  };

  const handleRelationshipDetailChange = async (charId: string, patch: Partial<RelationshipDetail>) => {
    const fresh = await db.chats.get(session.id);
    const prevMap = { ...(fresh?.relationshipDetails || {}), ...relationshipDetails };
    const nextDetail: RelationshipDetail = {
      ...(prevMap[charId] || {}),
      ...patch,
    };
    const updated = { ...prevMap, [charId]: nextDetail };
    setRelationshipDetails(updated);
    await db.chats.update(session.id, { relationshipDetails: updated });
  };

  const handleStartRename = (s: ChatSession) => {
    setEditingSessionId(s.id);
    setRenameText(s.title);
  };

  const handleSaveRename = async (id: string) => {
    if (renameText.trim()) {
      await db.chats.update(id, { title: renameText.trim() });
    }
    setEditingSessionId(null);
  };

  const handleDeleteSession = async (id: string) => {
    if (allSessions.length <= 1) {
      alert(language === 'ru' ? 'Нельзя удалить единственную сессию.' : 'Cannot delete the only remaining session.');
      return;
    }
    await db.chats.delete(id);
    await db.messages.where('chatId').equals(id).delete();
    await db.sceneAssets.where('chatId').equals(id).delete().catch(() => {});
    await db.memoryNodes.where('chatId').equals(id).delete();
    await db.memoryEdges.where('chatId').equals(id).delete();
    if (session.id === id) {
      const remaining = allSessions.find((s) => s.id !== id);
      if (remaining) onSwitchSession(remaining.id);
    }
  };

  const personaOptions = [
    { value: '', label: t.noPersona },
    ...availablePersonas.map((p) => ({
      value: p.id,
      label: p.name,
      avatar: p.avatar || '',
    })),
  ];

  const defaultStyleName = activeDefaultStyle
    ? getLocalizedTextStyle(activeDefaultStyle, language).name
    : language === 'ru'
      ? 'Иммерсивный'
      : 'Immersive';

  const styleOptions = [
    {
      value: '',
      label: language === 'ru' ? `Из настроек (${defaultStyleName})` : `Global (${defaultStyleName})`,
    },
    ...textStyles.map((st) => ({
      value: st.id,
      label: getLocalizedTextStyle(st, language).name,
    })),
  ];

  const tabs: Array<{
    id: 'roleplay' | 'relations' | 'memory' | 'history';
    label: string;
    icon: LucideIcon;
  }> = [
    { id: 'roleplay', label: t.tabRoleplay, icon: Sliders },
    { id: 'relations', label: t.tabRelations, icon: Heart },
    { id: 'memory', label: t.tabMemory, icon: Brain },
    { id: 'history', label: t.tabHistory, icon: HistoryIcon },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/80 animate-fade-in"
      onClick={() => {
        handleSaveRoleplay();
        onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-xl h-[92vh] sm:h-[86vh] bg-silk-950 border border-white/20 flex flex-col overflow-hidden"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b hairline-border bg-silk-900 shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-[#ededee] truncate">{t.chatSettings}</h2>
            <p className="text-[11px] font-mono text-silk-400 truncate mt-0.5">{session.title}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              handleSaveRoleplay();
              onClose();
            }}
            className="p-1.5 text-silk-400 hover:text-[#ededee] bg-silk-850 border hairline-border shrink-0"
          >
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </div>

        {/* 4-Tab Bar */}
        <div className="grid grid-cols-4 border-b hairline-border bg-silk-900 p-1.5 gap-1 shrink-0">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 py-2 px-1 border text-[11px] sm:text-xs font-medium transition-colors min-w-0 ${
                  isActive
                    ? 'bg-silk-850 border-white/30 text-[#ededee]'
                    : 'border-transparent text-silk-400 hover:text-[#ededee]'
                }`}
              >
                <Icon
                  className="w-3.5 h-3.5 shrink-0"
                  strokeWidth={1.6}
                />
                <span className="truncate max-w-full">{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* 1. ROLEPLAY TAB */}
          {activeTab === 'roleplay' && (
            <div className="space-y-4">
              {/* Persona + Writing Style Grid */}
              <div className="p-3.5 bg-silk-900 border hairline-border space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5 min-w-0">
                    <label className="block text-xs font-medium text-[#ededee]">
                      {t.userPersonaTitle}
                    </label>
                    <AppSelect
                      value={personaId || ''}
                      title={t.userPersonaTitle}
                      searchPlaceholder={t.selectSearchPlaceholder}
                      emptyLabel={t.selectNoMatches}
                      options={personaOptions}
                      onChange={(val) => {
                        const next = val || null;
                        setPersonaId(next);
                        db.chats.update(session.id, { personaId: next });
                      }}
                    />
                  </div>

                  <div className="space-y-1.5 min-w-0">
                    <label className="block text-xs font-medium text-[#ededee]">
                      {language === 'ru' ? 'Стиль текста' : 'Writing style'}
                    </label>
                    <AppSelect
                      value={session.textStyleId || ''}
                      title={language === 'ru' ? 'Стиль текста' : 'Writing style'}
                      searchPlaceholder={t.selectSearchPlaceholder}
                      emptyLabel={t.selectNoMatches}
                      options={styleOptions}
                      onChange={(val) => {
                        db.chats.update(session.id, { textStyleId: val || null });
                      }}
                    />
                  </div>
                </div>
                <p className="text-[11px] text-silk-400 leading-snug">{t.userPersonaDesc}</p>
              </div>

              {/* Inner Thoughts Switch */}
              <div className="flex items-center justify-between gap-3 p-3.5 bg-silk-900 border hairline-border">
                <div className="min-w-0">
                  <span className="text-xs font-medium text-[#ededee] block">{t.thoughtsToggle}</span>
                  <p className="text-[11px] text-silk-400 mt-0.5 leading-snug">{t.thoughtsToggleDesc}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const next = !thoughtsEnabled;
                    setThoughtsEnabled(next);
                    db.chats.update(session.id, { thoughtsEnabled: next });
                  }}
                  className={`relative w-11 h-6 shrink-0 border border-white/25 transition-colors ${
                    thoughtsEnabled ? 'theme-accent-bg' : 'bg-silk-850'
                  }`}
                >
                  <span
                    className={`absolute top-1 left-1 w-4 h-4 transition-transform ${
                      thoughtsEnabled
                        ? 'translate-x-5 bg-[var(--theme-on-accent)]'
                        : 'translate-x-0 bg-[#ededee]'
                    }`}
                  />
                </button>
              </div>

              {/* Chat Directives */}
              <div className="p-3.5 bg-silk-900 border hairline-border space-y-2">
                <label className="block text-xs font-medium text-[#ededee]">{t.chatDirectivesTitle}</label>
                <textarea
                  rows={3}
                  value={chatDirectives}
                  onChange={(e) => {
                    setChatDirectives(e.target.value);
                    db.chats.update(session.id, { chatDirectives: e.target.value });
                  }}
                  placeholder={t.chatDirectivesPlaceholder}
                  className="w-full px-3 py-2 bg-silk-950 border hairline-border text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/35 resize-none leading-relaxed"
                />
              </div>

              <LorebookPicker
                language={language}
                selectedIds={session.lorebookIds || []}
                onChange={(nextIds) => {
                  db.chats.update(session.id, { lorebookIds: nextIds });
                }}
              />

              {/* Scene State & Location Anchor */}
              <div className="p-3.5 bg-silk-900 border hairline-border space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-[#ededee]">
                    <MapPin className="w-3.5 h-3.5 theme-accent-text shrink-0" strokeWidth={1.6} />
                    <span>{t.sceneAnchorSectionTitle}</span>
                    <SceneHelpButton
                      topic="locationAnchor"
                      language={language}
                      onOpenGuide={() => setShowSceneGuide(true)}
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowSceneGuide(true)}
                      className="px-2.5 py-1 bg-silk-850 hover:bg-silk-800 border hairline-border text-[11px] font-medium text-silk-200 flex items-center gap-1"
                    >
                      <BookOpen className="w-3 h-3 text-silk-400" strokeWidth={1.6} />
                      <span>{t.sceneOpenGuideBtn}</span>
                    </button>
                    {session.sceneState && (
                      <button
                        type="button"
                        onClick={() =>
                          db.chats.update(session.id, {
                            sceneState: {
                              ...session.sceneState!,
                              location: {
                                ...session.sceneState!.location,
                                locked: !session.sceneState!.location.locked,
                              },
                            },
                          })
                        }
                        className={`px-2.5 py-1 border text-[11px] font-medium flex items-center gap-1 ${
                          session.sceneState.location.locked
                            ? 'theme-accent-bg text-[var(--theme-on-accent)] border-white/30'
                            : 'bg-silk-850 hairline-border text-silk-300'
                        }`}
                      >
                        {session.sceneState.location.locked ? (
                          <Lock className="w-3 h-3" strokeWidth={1.6} />
                        ) : (
                          <Unlock className="w-3 h-3" strokeWidth={1.6} />
                        )}
                        <span>
                          {session.sceneState.location.locked
                            ? t.sceneUnpinAnchorBtn
                            : t.scenePinAnchorBtn}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                {!session.sceneState ? (
                  <p className="text-[11px] text-silk-500">{t.sceneAnchorEmpty}</p>
                ) : (
                  <div className="space-y-1.5 text-[11px] text-silk-300">
                    <div>
                      <span className="text-silk-500">{t.sceneAnchorLocation}: </span>
                      <span className="font-medium text-[#ededee]">
                        {session.sceneState.location.locationName}
                      </span>
                    </div>
                    <p className="text-silk-400 leading-relaxed">
                      {session.sceneState.location.visualAnchor}
                    </p>
                    <div>
                      <span className="text-silk-500">{t.sceneAnchorLighting}: </span>
                      <span>{session.sceneState.location.lighting}</span>
                    </div>
                    {session.sceneState.actors.length > 0 && (
                      <div>
                        <span className="text-silk-500">{t.sceneAnchorClothes}: </span>
                        <span>
                          {session.sceneState.actors
                            .map((a) => `${a.name}${a.clothing ? ` (${a.clothing})` : ''}`)
                            .join(', ')}
                        </span>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => db.chats.update(session.id, { sceneState: undefined })}
                      className="mt-1 px-2.5 py-1 bg-silk-850 hover:bg-[#1a0b0b] border hairline-border hover:border-[#d9534f]/60 text-[11px] text-silk-300 hover:text-[#e57373] transition-colors"
                    >
                      {t.sceneAnchorReset}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 2. RELATIONS TAB */}
          {activeTab === 'relations' && (
            <div className="space-y-3">
              <div className="p-3 bg-silk-900 border hairline-border">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[#ededee]">
                  <Heart className="w-3.5 h-3.5 theme-accent-text" strokeWidth={1.6} />
                  <span>{t.relationshipMeterTitle}</span>
                </div>
                <p className="text-[11px] text-silk-400 mt-1 leading-snug">{t.relationshipMeterDesc}</p>
              </div>

              {relationshipTargets.length === 0 ? (
                <div className="p-6 text-center bg-silk-900 border hairline-border text-xs text-silk-500">
                  {t.relationshipNoTargets}
                </div>
              ) : (
                <div className="space-y-3">
                  {relationshipTargets.map((targetChar) => {
                    const charId = targetChar.id;
                    const score = clampRelationshipScore(relationships[charId] ?? 0);
                    const stage = getRelationshipStage(score, language);
                    const detail = relationshipDetails[charId] || {};
                    const isLocked = Boolean(detail.locked);
                    const hasCustomBond = Boolean(detail.customTitle?.trim() || detail.note?.trim());
                    const isExpanded = Boolean(expandedBondIds[charId]);
                    const fillLeftPct = score < 0 ? 50 + score / 2 : 50;
                    const fillWidthPct = Math.abs(score) / 2;

                    return (
                      <div
                        key={charId}
                        className="p-3.5 bg-silk-900 border hairline-border space-y-3"
                      >
                        {/* Header row */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-9 h-9 overflow-hidden bg-silk-850 border hairline-border shrink-0">
                              <AvatarImage
                                src={targetChar.avatar}
                                alt={targetChar.name}
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-[#ededee] truncate">
                                {targetChar.name}
                              </div>
                              <div className="flex items-center gap-1.5 flex-wrap mt-1">
                                <span
                                  className={`px-1.5 py-0.5 border text-[10px] font-medium leading-none ${stage.badgeClass}`}
                                >
                                  {stage.label}
                                </span>
                                {detail.customTitle?.trim() && (
                                  <span className="px-1.5 py-0.5 bg-silk-850 border hairline-border text-[10px] text-silk-200 truncate max-w-[140px] leading-none">
                                    {detail.customTitle.trim()}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className={`font-mono text-xs font-semibold tabular-nums px-1 ${stage.textColor}`}>
                              {score > 0 ? `+${score}` : score}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleRelationshipDetailChange(charId, { locked: !isLocked })}
                              title={isLocked ? t.relationshipUnlockTitle : t.relationshipLockTitle}
                              className={`p-1.5 border text-[10px] transition-colors ${
                                isLocked
                                  ? 'theme-accent-bg text-[var(--theme-on-accent)] border-white/35'
                                  : 'bg-silk-850 hairline-border text-silk-400 hover:text-[#ededee]'
                              }`}
                            >
                              {isLocked ? (
                                <Lock className="w-3.5 h-3.5" strokeWidth={1.6} />
                              ) : (
                                <Unlock className="w-3.5 h-3.5" strokeWidth={1.6} />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedBondIds((prev) => ({ ...prev, [charId]: !prev[charId] }))
                              }
                              title={t.relationshipCustomizeBtn}
                              className={`p-1.5 border transition-colors ${
                                isExpanded || hasCustomBond
                                  ? 'bg-silk-850 border-white/35 text-[#ededee]'
                                  : 'bg-silk-850 hairline-border text-silk-400 hover:text-[#ededee]'
                              }`}
                            >
                              {isExpanded ? (
                                <ChevronUp className="w-3.5 h-3.5" strokeWidth={1.6} />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.6} />
                              )}
                            </button>
                          </div>
                        </div>

                        <p className="text-[11px] text-silk-400 leading-snug">
                          {detail.note?.trim() && !isExpanded ? detail.note.trim() : stage.behaviorHint}
                        </p>

                        {/* Monochrome bipolar meter */}
                        <div className="space-y-2">
                          <div className="relative h-2 w-full bg-silk-950 border hairline-border overflow-hidden">
                            <div className="absolute left-1/2 top-0 bottom-0 w-px bg-white/30 z-10" />
                            {fillWidthPct > 0 && (
                              <div
                                className="absolute top-0 bottom-0 transition-[left,width] duration-150"
                                style={{
                                  left: `${fillLeftPct}%`,
                                  width: `${fillWidthPct}%`,
                                  backgroundColor: stage.barColor,
                                }}
                              />
                            )}
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleAffinityChange(charId, score - 5)}
                              className="px-2.5 py-1 bg-silk-850 hover:bg-silk-800 border hairline-border text-[11px] font-mono text-silk-300 shrink-0"
                            >
                              -5
                            </button>
                            <input
                              type="range"
                              min={-100}
                              max={100}
                              value={score}
                              onChange={(e) => handleAffinityChange(charId, parseInt(e.target.value, 10))}
                              className="flex-1 accent-[var(--theme-accent)] h-1.5 bg-silk-800 cursor-pointer"
                            />
                            <button
                              type="button"
                              onClick={() => handleAffinityChange(charId, score + 5)}
                              className="px-2.5 py-1 bg-silk-850 hover:bg-silk-800 border hairline-border text-[11px] font-mono text-silk-300 shrink-0"
                            >
                              +5
                            </button>
                          </div>

                          {/* 3x2 Readable Stage Jump Grid */}
                          <div className="grid grid-cols-3 gap-1.5 pt-0.5">
                            {stagePresets.map((preset) => {
                              const isNear = Math.abs(score - preset.score) <= 6;
                              return (
                                <button
                                  key={preset.score}
                                  type="button"
                                  onClick={() => handleAffinityChange(charId, preset.score)}
                                  className={`py-1.5 px-2 border text-[11px] font-medium truncate transition-colors ${
                                    isNear
                                      ? 'bg-silk-850 border-white/40 text-[#ededee]'
                                      : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee]'
                                  }`}
                                >
                                  {preset.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Expandable Bond Details */}
                        {isExpanded && (
                          <div className="pt-3 border-t hairline-border space-y-2.5">
                            <div className="space-y-1.5">
                              <label className="block text-[11px] font-medium text-silk-300">
                                {t.relationshipBondLabel}
                              </label>
                              <div className="flex flex-wrap gap-1.5">
                                {bondRolePresets.map((role) => {
                                  const activeRole =
                                    (detail.customTitle || '').trim().toLowerCase() === role.label.toLowerCase();
                                  return (
                                    <button
                                      key={role.id}
                                      type="button"
                                      onClick={() =>
                                        handleRelationshipDetailChange(charId, {
                                          customTitle: activeRole ? '' : role.label,
                                        })
                                      }
                                      className={`px-2 py-1 border text-[11px] font-medium transition-colors ${
                                        activeRole
                                          ? 'theme-accent-bg text-[var(--theme-on-accent)] border-white/35'
                                          : 'bg-silk-950 hairline-border text-silk-300 hover:text-[#ededee]'
                                      }`}
                                    >
                                      {role.label}
                                    </button>
                                  );
                                })}
                              </div>
                              <input
                                type="text"
                                value={detail.customTitle || ''}
                                onChange={(e) =>
                                  handleRelationshipDetailChange(charId, { customTitle: e.target.value })
                                }
                                placeholder={t.relationshipBondPlaceholder}
                                className="w-full px-3 py-2 bg-silk-950 border hairline-border text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/35"
                              />
                            </div>

                            <div className="space-y-1.5">
                              <label className="block text-[11px] font-medium text-silk-300">
                                {t.relationshipNoteLabel}
                              </label>
                              <textarea
                                rows={2}
                                value={detail.note || ''}
                                onChange={(e) =>
                                  handleRelationshipDetailChange(charId, { note: e.target.value })
                                }
                                placeholder={t.relationshipNotePlaceholder}
                                className="w-full px-3 py-2 bg-silk-950 border hairline-border text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/35 resize-none"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 3. MEMORY TAB */}
          {activeTab === 'memory' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3 p-3 bg-silk-900 border hairline-border">
                <div className="min-w-0">
                  <h3 className="text-xs font-medium text-[#ededee]">{t.memoryGraphTitle}</h3>
                  <p className="text-[11px] text-silk-400 mt-0.5 leading-snug">{t.memoryGraphDesc}</p>
                </div>
                <div className="text-[11px] font-mono theme-accent-text bg-silk-950 border hairline-border px-2 py-1 shrink-0 tabular-nums">
                  {memoryNodes.length} {t.nodesCount}
                </div>
              </div>

              <MemoryGraphView nodes={memoryNodes} edges={memoryEdges} language={language} />
            </div>
          )}

          {/* 4. HISTORY TAB */}
          {activeTab === 'history' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-medium text-[#ededee]">{t.sessionsTitle}</h3>
                <button
                  onClick={onCreateNewSession}
                  type="button"
                  className="flex items-center gap-1.5 px-3 py-1.5 btn-primary text-xs font-medium shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>{t.newSession}</span>
                </button>
              </div>

              <div className="space-y-2">
                {allSessions.map((s) => {
                  const isActive = s.id === session.id;
                  const isEditing = editingSessionId === s.id;
                  return (
                    <div
                      key={s.id}
                      className={`p-3 border transition-colors ${
                        isActive
                          ? 'bg-silk-850 border-white/30'
                          : 'bg-silk-900 hairline-border'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5 flex-1">
                            <input
                              type="text"
                              value={renameText}
                              onChange={(e) => setRenameText(e.target.value)}
                              className="w-full px-2.5 py-1.5 bg-silk-950 border hairline-border text-xs text-[#ededee] focus:outline-none focus:border-white/35"
                              autoFocus
                            />
                            <button
                              type="button"
                              onClick={() => handleSaveRename(s.id)}
                              className="p-1.5 theme-accent-text bg-silk-950 border hairline-border"
                            >
                              <Check className="w-4 h-4" strokeWidth={1.75} />
                            </button>
                          </div>
                        ) : (
                          <div
                            onClick={() => !isActive && onSwitchSession(s.id)}
                            className="flex-1 cursor-pointer min-w-0"
                          >
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-medium text-[#ededee] truncate">
                                {s.title}
                              </span>
                              {isActive && (
                                <span className="text-[10px] px-1.5 py-0.5 theme-accent-bg text-[var(--theme-on-accent)] border border-white/25 font-medium">
                                  {t.activeSession}
                                </span>
                              )}
                              {s.title.includes('Fork') && (
                                <span className="text-[10px] px-1.5 py-0.5 bg-silk-950 border hairline-border text-silk-300 font-medium">
                                  {t.forkedBadge}
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] font-mono text-silk-500 block mt-0.5 tabular-nums">
                              {new Date(s.updatedAt).toLocaleString()}
                            </span>
                          </div>
                        )}

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            onClick={() => handleStartRename(s)}
                            type="button"
                            className="p-1.5 text-silk-400 hover:text-[#ededee]"
                            title={t.renameSession}
                          >
                            <Edit2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                          </button>
                          <button
                            onClick={() => handleDeleteSession(s.id)}
                            type="button"
                            className="p-1.5 text-silk-400 hover:text-[#e57373]"
                            title={t.deleteSession}
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      <SceneGuideModal
        isOpen={showSceneGuide}
        onClose={() => setShowSceneGuide(false)}
        language={language}
      />
    </div>
  );
};
