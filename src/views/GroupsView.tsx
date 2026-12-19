import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Plus,
  Folder as FolderIcon,
  MoreHorizontal,
  Edit2,
  Trash2,
  Users,
  X,
  Check,
  Wand2,
  Camera,
  Image as ImageIcon,
  ChevronRight,
  Shield,
} from 'lucide-react';
import { db } from '../db';
import { appConfirm, appToast } from '../components/AppDialog';
import type { Group, ImageCropOffset, Language } from '../types';
import { translations } from '../i18n';
import { ImageCropperModal } from '../components/ImageCropperModal';
import { AvatarImage } from '../components/AvatarImage';
import { ActivityProgressBar } from '../components/ActivityProgressBar';
import { LorebookPicker } from '../components/LorebookPicker';
import { generateGroupWithAI, generateGroupRolesWithAI, getEffectiveAiConfig, getComponentAiConfig } from '../services/ai';

interface GroupsViewProps {
  language: Language;
  onOpenGroupChat: (groupId: string) => void;
  onDirtyChange: (dirty: boolean, saveAction?: () => Promise<void>) => void;
}

export const GroupsView: React.FC<GroupsViewProps> = ({
  language,
  onOpenGroupChat,
  onDirtyChange,
}) => {
  const t = translations[language];

  const groups = useLiveQuery(() => db.groups.orderBy('createdAt').reverse().toArray()) || [];
  const characters = useLiveQuery(() => db.characters.toArray()) || [];
  const folders = useLiveQuery(() => db.folders.toArray()) || [];
  const activeApiKey = useLiveQuery(() => db.apiKeys.filter((k) => k.isActive).first());
  const settings = useLiveQuery(() => db.settings.get('default'));
  const { apiKeyConfig: effectiveApiKey, textModel: effectiveModel, isLocal } = getEffectiveAiConfig(settings, activeApiKey);

  const [showEditModal, setShowEditModal] = useState(false);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editorTab, setEditorTab] = useState<'basic' | 'members'>('basic');
  const [openMenuGroupId, setOpenMenuGroupId] = useState<string | null>(null);

  useEffect(() => {
    if (!openMenuGroupId) return;
    const close = () => setOpenMenuGroupId(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [openMenuGroupId]);

  // Form fields
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [backstory, setBackstory] = useState('');
  const [backstoryEnabled, setBackstoryEnabled] = useState(true);
  const [avatar, setAvatar] = useState('');
  const [avatarOffset, setAvatarOffset] = useState<ImageCropOffset>({ x: 0, y: 0, scale: 1 });
  const [chatBackground, setChatBackground] = useState('');
  const [chatBackgroundOffset, setChatBackgroundOffset] = useState<ImageCropOffset>({ x: 0, y: 0, scale: 1 });
  const [selectedCharIds, setSelectedCharIds] = useState<string[]>([]);
  const [characterRoles, setCharacterRoles] = useState<Record<string, string>>({});
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([]);
  const [selectedLorebookIds, setSelectedLorebookIds] = useState<string[]>([]);

  // Synchronous form ref to prevent stale closures
  const currentFormRef = useRef({
    name: '',
    description: '',
    backstory: '',
    backstoryEnabled: true,
    avatar: '',
    avatarOffset: { x: 0, y: 0, scale: 1 } as ImageCropOffset,
    chatBackground: '',
    chatBackgroundOffset: { x: 0, y: 0, scale: 1 } as ImageCropOffset,
    characterIds: [] as string[],
    characterRoles: {} as Record<string, string>,
    folderIds: [] as string[],
    lorebookIds: [] as string[],
  });

  const syncFormRef = (updates: Partial<typeof currentFormRef.current>) => {
    currentFormRef.current = { ...currentFormRef.current, ...updates };
  };

  useEffect(() => {
    return () => {
      onDirtyChange(false);
    };
  }, []);

  // Cropper modal state
  const [cropperOpen, setCropperOpen] = useState(false);
  const [cropperIsAvatar, setCropperIsAvatar] = useState(true);
  const [cropperRawSrc, setCropperRawSrc] = useState<string>('');

  // AI Group Generator modal state
  const [showGenModal, setShowGenModal] = useState(false);
  const [genConcept, setGenConcept] = useState('');
  const [isGeneratingGroup, setIsGeneratingGroup] = useState(false);
  const [isGeneratingRoles, setIsGeneratingRoles] = useState(false);
  const [showRolesModal, setShowRolesModal] = useState(false);
  const [rolesConcept, setRolesConcept] = useState('');

  const handleOpenCreate = () => {
    setEditingGroupId(null);
    setName('');
    setDescription('');
    setBackstory('');
    setBackstoryEnabled(true);
    setAvatar('');
    setAvatarOffset({ x: 0, y: 0, scale: 1 });
    setChatBackground('');
    setChatBackgroundOffset({ x: 0, y: 0, scale: 1 });
    setSelectedCharIds([]);
    setCharacterRoles({});
    setSelectedFolderIds([]);
    setSelectedLorebookIds([]);
    setEditorTab('basic');
    syncFormRef({
      name: '',
      description: '',
      backstory: '',
      backstoryEnabled: true,
      avatar: '',
      avatarOffset: { x: 0, y: 0, scale: 1 },
      chatBackground: '',
      chatBackgroundOffset: { x: 0, y: 0, scale: 1 },
      characterIds: [],
      characterRoles: {},
      folderIds: [],
      lorebookIds: [],
    });
    setShowEditModal(true);
  };

  const handleOpenEdit = (grp: Group) => {
    setEditingGroupId(grp.id);
    setName(grp.name);
    setDescription(grp.description);
    setBackstory(grp.backstory || '');
    setBackstoryEnabled(grp.backstoryEnabled);
    setAvatar(grp.avatar || '');
    setAvatarOffset(grp.avatarOffset || { x: 0, y: 0, scale: 1 });
    setChatBackground(grp.chatBackground || '');
    setChatBackgroundOffset(grp.chatBackgroundOffset || { x: 0, y: 0, scale: 1 });
    setSelectedCharIds(grp.characterIds || []);
    setCharacterRoles(grp.characterRoles || {});
    setSelectedFolderIds(grp.folderIds || []);
    setSelectedLorebookIds(grp.lorebookIds || []);
    setEditorTab('basic');
    syncFormRef({
      name: grp.name,
      description: grp.description,
      backstory: grp.backstory || '',
      backstoryEnabled: grp.backstoryEnabled,
      avatar: grp.avatar || '',
      avatarOffset: grp.avatarOffset || { x: 0, y: 0, scale: 1 },
      chatBackground: grp.chatBackground || '',
      chatBackgroundOffset: grp.chatBackgroundOffset || { x: 0, y: 0, scale: 1 },
      characterIds: grp.characterIds || [],
      characterRoles: grp.characterRoles || {},
      folderIds: grp.folderIds || [],
      lorebookIds: grp.lorebookIds || [],
    });
    setShowEditModal(true);
  };

  const handleCloseModal = () => {
    setShowEditModal(false);
    onDirtyChange(false);
  };

  const handleToggleChar = (charId: string) => {
    setSelectedCharIds((prev) => {
      const next = prev.includes(charId) ? prev.filter((id) => id !== charId) : [...prev, charId];
      syncFormRef({ characterIds: next });
      return next;
    });
  };

  const handleToggleFolder = (fldId: string) => {
    setSelectedFolderIds((prevFolders) => {
      const isSelected = prevFolders.includes(fldId);
      const nextFolders = isSelected ? prevFolders.filter((id) => id !== fldId) : [...prevFolders, fldId];
      const charsInFolder = characters.filter((c) => c.folderId === fldId).map((c) => c.id);

      setSelectedCharIds((prevChars) => {
        const nextChars = isSelected
          ? prevChars
          : Array.from(new Set([...prevChars, ...charsInFolder]));
        syncFormRef({ folderIds: nextFolders, characterIds: nextChars });
        return nextChars;
      });

      return nextFolders;
    });
  };

  const handleRoleChange = (charId: string, role: string) => {
    setCharacterRoles((prev) => {
      const next = { ...prev, [charId]: role };
      syncFormRef({ characterRoles: next });
      return next;
    });
  };

  const handleOpenRolesModal = () => {
    if (!effectiveApiKey || (!effectiveApiKey.key.trim() && !isLocal)) {
      appToast(language === 'ru' ? 'Настройте подключение к ИИ в Настройках.' : 'Configure AI connection in Settings.', 'error');
      return;
    }
    const selectedChars = characters.filter((c) => currentFormRef.current.characterIds.includes(c.id));
    if (selectedChars.length === 0) {
      appToast(language === 'ru' ? 'Сначала выберите участников группы.' : 'Select group members first.', 'info');
      return;
    }
    setRolesConcept('');
    setShowRolesModal(true);
  };

  const handleRunRolesGen = async () => {
    const selectedChars = characters.filter((c) => currentFormRef.current.characterIds.includes(c.id));
    setIsGeneratingRoles(true);
    try {
      const groupCfg = getComponentAiConfig(settings, activeApiKey, 'groupGen');
      const generated = await generateGroupRolesWithAI(
        groupCfg.apiKeyConfig as any,
        groupCfg.textModel,
        currentFormRef.current.name || 'Group',
        currentFormRef.current.description || '',
        selectedChars,
        rolesConcept,
        language
      );
      setCharacterRoles(generated);
      syncFormRef({ characterRoles: generated });
      setShowRolesModal(false);
    } catch (err: any) {
      appToast(language === 'ru' ? `Ошибка генерации ролей: ${err.message}` : `AI Roles error: ${err.message}`, 'error');
    } finally {
      setIsGeneratingRoles(false);
    }
  };

  const handleRunAiGroupGen = async () => {
    if (!effectiveApiKey || (!effectiveApiKey.key.trim() && !isLocal)) {
      appToast(language === 'ru' ? 'Настройте подключение к ИИ в Настройках.' : 'Configure AI connection in Settings.', 'error');
      return;
    }
    if (!genConcept.trim()) return;
    setIsGeneratingGroup(true);
    try {
      const groupCfg = getComponentAiConfig(settings, activeApiKey, 'groupGen');
      const res = await generateGroupWithAI(
        groupCfg.apiKeyConfig as any,
        groupCfg.textModel,
        genConcept,
        language
      );
      setName(res.name);
      setDescription(res.description);
      setBackstory(res.backstory);
      setBackstoryEnabled(true);
      syncFormRef({
        name: res.name,
        description: res.description,
        backstory: res.backstory,
        backstoryEnabled: true,
      });
      setShowGenModal(false);
    } catch (err: any) {
      appToast(language === 'ru' ? `Ошибка генерации группы: ${err.message}` : `Group generation error: ${err.message}`, 'error');
    } finally {
      setIsGeneratingGroup(false);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>, isAvatarTarget: boolean) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const result = event.target?.result as string;
      setCropperRawSrc(result);
      setCropperIsAvatar(isAvatarTarget);
      if (isAvatarTarget) {
        setAvatarOffset({ x: 0, y: 0, scale: 1 });
      } else {
        setChatBackgroundOffset({ x: 0, y: 0, scale: 1 });
      }
      setCropperOpen(true);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleRepositionExisting = (isAvatarTarget: boolean) => {
    const src = isAvatarTarget ? avatar : chatBackground;
    if (!src) return;
    setCropperRawSrc(src);
    setCropperIsAvatar(isAvatarTarget);
    setCropperOpen(true);
  };

  const handleSaveGroup = async () => {
    const data = currentFormRef.current;
    if (!data.name.trim()) return;

    const groupData: Group = {
      id: editingGroupId || 'group-' + Math.random().toString(36).substring(2, 10),
      name: data.name.trim(),
      description: data.description.trim(),
      backstory: data.backstory.trim(),
      backstoryEnabled: data.backstoryEnabled,
      avatar: data.avatar,
      avatarOffset: data.avatarOffset,
      chatBackground: data.chatBackground,
      chatBackgroundOffset: data.chatBackgroundOffset,
      characterIds: data.characterIds,
      characterRoles: data.characterRoles,
      folderIds: data.folderIds,
      lorebookIds: data.lorebookIds,
      createdAt: editingGroupId ? (await db.groups.get(editingGroupId))?.createdAt || Date.now() : Date.now(),
      updatedAt: Date.now(),
    };

    await db.groups.put(groupData);
    setShowEditModal(false);
    onDirtyChange(false);
  };

  const handleDeleteGroup = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (await appConfirm(t.confirmDeleteGroup, { danger: true })) {
      const associatedChats = await db.chats.where('targetId').equals(id).toArray();
      for (const chat of associatedChats) {
        await db.messages.where('chatId').equals(chat.id).delete();
        await db.memoryNodes.where('chatId').equals(chat.id).delete();
        await db.memoryEdges.where('chatId').equals(chat.id).delete();
        await db.chats.delete(chat.id);
      }
      await db.groups.delete(id);
    }
  };

  return (
    <div className="flex flex-col h-full overflow-hidden bg-silk-950 text-[#ededee]">
      {/* Top Header */}
      <div className="px-4 min-[900px]:px-6 py-3 border-b hairline-border bg-silk-900 shrink-0">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-3 h-9">
          <h1 className="text-lg font-medium tracking-tight text-[#ededee] flex items-center gap-2">
            <span>{t.navGroups}</span>
            <span className="text-xs font-mono text-silk-500 tabular-nums">
              {groups.length}
            </span>
          </h1>

          <button
            onClick={handleOpenCreate}
            type="button"
            className="h-9 flex items-center gap-1.5 px-3.5 btn-primary rounded-lg text-xs font-medium transition-colors"
          >
            <Plus className="w-4 h-4" strokeWidth={1.75} />
            <span>{t.createGroup}</span>
          </button>
        </div>
      </div>

      {/* Group Cards Grid */}
      <div className="flex-1 overflow-y-auto px-4 min-[900px]:px-6 py-4 pb-24 min-[900px]:pb-8">
        <div className="max-w-6xl mx-auto">
          {groups.length === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center text-center p-6 border border-dashed hairline-border rounded-2xl bg-silk-900">
              <Users className="w-6 h-6 text-silk-500 mb-3" strokeWidth={1.5} />
              <h3 className="font-medium text-[#ededee] text-sm">{t.emptyGroupsTitle}</h3>
              <p className="text-xs text-silk-400 mt-1 max-w-xs leading-relaxed">{t.emptyGroupsSubtitle}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {groups.map((grp) => {
                const memberChars = characters.filter((c) => grp.characterIds.includes(c.id));
                const menuOpen = openMenuGroupId === grp.id;
                return (
                  <div
                    key={grp.id}
                    onClick={() => onOpenGroupChat(grp.id)}
                    className="group relative flex flex-col p-4 rounded-2xl bg-silk-900 border hairline-border hover:border-white/20 transition-colors cursor-pointer select-none space-y-3"
                  >
                    {/* Header row */}
                    <div className="flex items-start gap-3">
                      <div className="relative w-12 h-12 rounded-xl overflow-hidden bg-silk-850 border hairline-border shrink-0">
                        <AvatarImage
                          src={grp.avatar}
                          alt={grp.name}
                          isGroup
                          className="w-full h-full object-cover"
                        />
                      </div>

                      <div className="flex-1 min-w-0">
                        <h3 className="font-medium text-sm text-[#ededee] truncate">{grp.name}</h3>
                        <p className="text-xs text-silk-400 line-clamp-2 mt-0.5 leading-snug">
                          {grp.description}
                        </p>
                      </div>

                      <div className="relative shrink-0">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenMenuGroupId(menuOpen ? null : grp.id);
                          }}
                          type="button"
                          title={t.moreActions}
                          className="p-1.5 text-silk-400 hover:text-[#ededee] rounded-lg hover:bg-silk-850 transition-colors"
                        >
                          <MoreHorizontal className="w-4 h-4" strokeWidth={1.6} />
                        </button>
                      </div>
                    </div>

                    {/* Member avatars row */}
                    <div className="flex items-center justify-between pt-2.5 border-t hairline-border">
                      <div className="flex items-center -space-x-2 overflow-hidden">
                        {memberChars.slice(0, 5).map((m) => (
                          <div
                            key={m.id}
                            className="w-7 h-7 rounded-full overflow-hidden border-2 border-silk-900 bg-silk-850 shrink-0"
                          >
                            <AvatarImage src={m.avatar} alt={m.name} className="w-full h-full object-cover" />
                          </div>
                        ))}
                        {memberChars.length > 5 && (
                          <div className="w-7 h-7 rounded-full bg-silk-850 border-2 border-silk-900 flex items-center justify-center text-[10px] font-mono text-silk-300 tabular-nums">
                            +{memberChars.length - 5}
                          </div>
                        )}
                        {memberChars.length === 0 && (
                          <span className="text-xs text-silk-500">{t.noMembersSelected}</span>
                        )}
                      </div>

                      <span className="text-xs font-mono text-silk-400 tabular-nums">
                        {memberChars.length} {t.membersCount}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Group Card Action Sheet Overlay */}
      {openMenuGroupId &&
        typeof document !== 'undefined' &&
        (() => {
          const menuGroup = groups.find((g) => g.id === openMenuGroupId);
          if (!menuGroup) return null;
          return createPortal(
            <div
              onClick={() => setOpenMenuGroupId(null)}
              className="fixed inset-0 z-[80] bg-black/80 flex items-end sm:items-center justify-center p-3 pb-safe animate-fade-in"
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={menuGroup.name}
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-sm bg-silk-950 border border-white/25 overflow-hidden"
              >
                <div className="px-4 py-3 border-b hairline-border bg-silk-900 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 shrink-0 overflow-hidden bg-silk-850 border hairline-border">
                      <AvatarImage src={menuGroup.avatar} alt={menuGroup.name} isGroup className="w-full h-full object-cover" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[#ededee] truncate">{menuGroup.name}</div>
                      <div className="text-[11px] font-mono text-silk-400 tabular-nums">
                        {menuGroup.characterIds.length} {t.membersCount}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOpenMenuGroupId(null)}
                    className="p-1.5 bg-silk-850 border hairline-border text-silk-400 hover:text-[#ededee]"
                  >
                    <X className="w-4 h-4" strokeWidth={1.6} />
                  </button>
                </div>
                <div className="p-2 space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenuGroupId(null);
                      handleOpenEdit(menuGroup);
                    }}
                    className="w-full min-h-[44px] flex items-center gap-3 px-3 py-2.5 text-xs font-medium text-[#ededee] hover:bg-silk-850 text-left"
                  >
                    <Edit2 className="w-4 h-4 text-silk-400 shrink-0" strokeWidth={1.6} />
                    <span>{t.editGroup}</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      setOpenMenuGroupId(null);
                      handleDeleteGroup(menuGroup.id, e);
                    }}
                    className="w-full min-h-[44px] flex items-center gap-3 px-3 py-2.5 text-xs font-medium text-[#e57373] hover:bg-[#1a0b0b] text-left"
                  >
                    <Trash2 className="w-4 h-4 shrink-0" strokeWidth={1.6} />
                    <span>{t.delete}</span>
                  </button>
                </div>
                <div className="px-2 pb-2 pt-1 border-t hairline-border">
                  <button
                    type="button"
                    onClick={() => setOpenMenuGroupId(null)}
                    className="w-full min-h-[42px] bg-silk-900 hover:bg-silk-850 border hairline-border text-xs font-medium text-silk-300"
                  >
                    {t.cancel}
                  </button>
                </div>
              </div>
            </div>,
            document.body
          );
        })()}

      {/* Group Create/Edit Modal (2 Tabs) */}
      {showEditModal && (
        <div className="fixed inset-0 z-40 bg-silk-950 flex flex-col overflow-hidden animate-fade-in">
          {/* Header */}
          <div className="h-14 px-4 min-[900px]:px-6 border-b hairline-border bg-silk-900 shrink-0 flex items-center">
            <div className="max-w-3xl mx-auto w-full flex items-center justify-between gap-2">
              <h2 className="text-base font-medium text-[#ededee] truncate">
                {editingGroupId ? t.editGroup : t.createGroup}
              </h2>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={handleSaveGroup}
                  type="button"
                  className="h-8 flex items-center gap-1.5 px-3 btn-primary rounded-lg text-xs font-medium transition-colors"
                >
                  <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>{t.save}</span>
                </button>
                <button
                  onClick={handleCloseModal}
                  type="button"
                  className="p-1.5 text-silk-400 hover:text-[#ededee] rounded-lg hover:bg-silk-850"
                >
                  <X className="w-5 h-5" strokeWidth={1.6} />
                </button>
              </div>
            </div>
          </div>

          {/* 2-Tab Bar */}
          <div className="border-b hairline-border bg-silk-900 shrink-0">
            <div className="max-w-3xl mx-auto w-full px-4 min-[900px]:px-6 flex items-center gap-1">
              {([
                ['basic', t.groupTabBasic],
                ['members', t.groupTabMembers],
              ] as const).map(([tabId, tabLabel]) => {
                const isActive = editorTab === tabId;
                return (
                  <button
                    key={tabId}
                    type="button"
                    onClick={() => setEditorTab(tabId)}
                    className={`px-3 py-2.5 text-xs font-medium whitespace-nowrap transition-colors border-b-2 ${
                      isActive
                        ? 'text-[#ededee]'
                        : 'text-silk-400 hover:text-[#ededee] border-transparent'
                    }`}
                    style={isActive ? { borderBottomColor: 'var(--theme-accent)' } : undefined}
                  >
                    <span>{tabLabel}</span>
                    {tabId === 'members' && selectedCharIds.length > 0 && (
                      <span className="ml-1.5 font-mono text-[10px] text-silk-400 tabular-nums">
                        {selectedCharIds.length}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Form */}
          <div className="flex-1 overflow-y-auto px-4 min-[900px]:px-6 py-4 pb-28">
            <div className="max-w-3xl mx-auto space-y-4">
              {editorTab === 'basic' && (
                <>
                  {/* Visual Media Section (Avatar & Group Background) */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="flex flex-col items-center p-3 rounded-xl bg-silk-900 border hairline-border">
                      <span className="text-xs font-medium text-silk-400 mb-2">{t.groupAvatar}</span>
                      <div className="relative w-20 h-20 rounded-xl overflow-hidden border hairline-border bg-silk-850 mb-2">
                        {avatar ? (
                          <img src={avatar} alt="Avatar" className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-silk-500">
                            <Camera className="w-5 h-5" strokeWidth={1.6} />
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap justify-center">
                        <label className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-[11px] text-[#ededee] font-medium cursor-pointer">
                          <span>{avatar ? (language === 'ru' ? 'Сменить' : 'Change') : t.uploadAndPosition}</span>
                          <input
                            type="file"
                            accept="image/*"
                            onChange={(e) => handleFileSelect(e, true)}
                            className="hidden"
                          />
                        </label>
                        {avatar && (
                          <button
                            type="button"
                            onClick={() => handleRepositionExisting(true)}
                            className="px-2 py-1 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-[11px] text-silk-300 font-medium"
                          >
                            {t.reposition}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col items-center p-3 rounded-xl bg-silk-900 border hairline-border">
                      <span className="text-xs font-medium text-silk-400 mb-2">{t.groupBackground}</span>
                      <div className="relative w-20 h-20 rounded-xl overflow-hidden border hairline-border bg-silk-850 mb-2">
                        {chatBackground ? (
                          <img src={chatBackground} alt="Background" className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-silk-500">
                            <ImageIcon className="w-5 h-5" strokeWidth={1.6} />
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap justify-center">
                        <label className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-[11px] text-[#ededee] font-medium cursor-pointer">
                          <span>{chatBackground ? (language === 'ru' ? 'Сменить' : 'Change') : t.uploadAndPosition}</span>
                          <input
                            type="file"
                            accept="image/*"
                            onChange={(e) => handleFileSelect(e, false)}
                            className="hidden"
                          />
                        </label>
                        {chatBackground && (
                          <button
                            type="button"
                            onClick={() => handleRepositionExisting(false)}
                            className="px-2 py-1 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-[11px] text-silk-300 font-medium"
                          >
                            {t.reposition}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* AI Generator trigger */}
                  <button
                    onClick={() => setShowGenModal(true)}
                    type="button"
                    className="w-full flex items-center justify-between p-3.5 rounded-xl bg-silk-900 hover:bg-silk-850 border hairline-border text-left group transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 rounded-lg bg-silk-850 text-silk-300 border hairline-border shrink-0">
                        <Wand2 className="w-4 h-4" strokeWidth={1.6} />
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-xs font-medium text-[#ededee]">{t.generateGroupAI}</h4>
                        <p className="text-[11px] text-silk-400 truncate">
                          {t.groupConceptPlaceholder}
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-silk-400 shrink-0" strokeWidth={1.6} />
                  </button>

                  <div>
                    <label className="block text-xs font-medium text-silk-300 mb-1.5">{t.groupName}</label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        syncFormRef({ name: e.target.value });
                        onDirtyChange(true, handleSaveGroup);
                      }}
                      placeholder={t.groupNamePlaceholder}
                      className="w-full px-3.5 py-2.5 bg-silk-900 border hairline-border rounded-lg text-sm text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-silk-300 mb-1.5">{t.groupDescription}</label>
                    <textarea
                      rows={5}
                      value={description}
                      onChange={(e) => {
                        setDescription(e.target.value);
                        syncFormRef({ description: e.target.value });
                        onDirtyChange(true, handleSaveGroup);
                      }}
                      placeholder={t.groupDescriptionPlaceholder}
                      className="w-full px-3.5 py-2.5 bg-silk-900 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30 leading-relaxed resize-none"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-xs font-medium text-silk-300">{t.groupBackstory}</label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={backstoryEnabled}
                          onChange={(e) => {
                            setBackstoryEnabled(e.target.checked);
                            syncFormRef({ backstoryEnabled: e.target.checked });
                            onDirtyChange(true, handleSaveGroup);
                          }}
                          className="accent-[var(--theme-accent)]"
                        />
                        <span className="text-[11px] text-silk-400">{t.backstoryEnabled}</span>
                      </label>
                    </div>
                    <textarea
                      rows={3}
                      disabled={!backstoryEnabled}
                      value={backstory}
                      onChange={(e) => {
                        setBackstory(e.target.value);
                        syncFormRef({ backstory: e.target.value });
                        onDirtyChange(true, handleSaveGroup);
                      }}
                      placeholder={t.groupBackstoryPlaceholder}
                      className={`w-full px-3.5 py-2.5 bg-silk-900 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30 leading-relaxed resize-none ${
                        !backstoryEnabled ? 'opacity-40 cursor-not-allowed' : ''
                      }`}
                    />
                  </div>

                  <LorebookPicker
                    language={language}
                    selectedIds={selectedLorebookIds}
                    onChange={(nextIds) => {
                      setSelectedLorebookIds(nextIds);
                      syncFormRef({ lorebookIds: nextIds });
                      onDirtyChange(true, handleSaveGroup);
                    }}
                  />
                </>
              )}

              {editorTab === 'members' && (
                <>
                  {/* Folder selection */}
                  {folders.length > 0 && (
                    <div>
                      <label className="block text-xs font-medium text-silk-300 mb-2">
                        {t.selectFolderForGroup}
                      </label>
                      <div className="flex flex-wrap gap-2">
                        {folders.map((f) => {
                          const isSelected = selectedFolderIds.includes(f.id);
                          return (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => handleToggleFolder(f.id)}
                              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                                isSelected
                                  ? 'bg-silk-850 border-white/25 text-[#ededee]'
                                  : 'bg-silk-900 hairline-border text-silk-400 hover:text-[#ededee]'
                              }`}
                            >
                              <FolderIcon className="w-3.5 h-3.5" strokeWidth={1.6} />
                              <span>{f.name}</span>
                              {isSelected && <Check className="w-3 h-3" style={{ color: 'var(--theme-accent-light)' }} strokeWidth={1.75} />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Character selection */}
                  <div>
                    <label className="block text-xs font-medium text-silk-300 mb-2 tabular-nums">
                      {t.selectGroupMembers} ({selectedCharIds.length})
                    </label>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-64 overflow-y-auto p-1">
                      {characters.map((c) => {
                        const isSelected = selectedCharIds.includes(c.id);
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => handleToggleChar(c.id)}
                            className={`flex items-center gap-2 p-2 rounded-xl border text-left transition-colors ${
                              isSelected
                                ? 'bg-silk-850 border-white/25 text-[#ededee]'
                                : 'bg-silk-900 hairline-border text-silk-400 hover:text-[#ededee]'
                            }`}
                          >
                            <div className="w-8 h-8 rounded-lg overflow-hidden bg-silk-850 shrink-0">
                              <AvatarImage src={c.avatar} alt={c.name} className="w-full h-full object-cover" />
                            </div>
                            <span className="text-xs font-medium truncate flex-1">{c.name}</span>
                            {isSelected && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--theme-accent-light)' }} strokeWidth={1.75} />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Character Roles in Group */}
                  {selectedCharIds.length > 0 && (
                    <div className="p-4 rounded-xl bg-silk-900 border hairline-border space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <h3 className="text-xs font-medium text-[#ededee] flex items-center gap-1.5">
                            <Shield className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                            <span>{t.groupRoles}</span>
                          </h3>
                          <p className="text-[11px] text-silk-400 mt-0.5">{t.groupRolesDesc}</p>
                        </div>

                        <button
                          onClick={handleOpenRolesModal}
                          disabled={isGeneratingRoles}
                          type="button"
                          className="self-start sm:self-auto flex items-center gap-1.5 px-3 py-1.5 bg-silk-850 hover:bg-silk-800 border hairline-border text-[#ededee] rounded-lg text-xs font-medium transition-colors"
                        >
                          <Wand2 className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                          <span>{isGeneratingRoles ? t.generatingRoles : t.generateRolesAI}</span>
                        </button>
                      </div>

                      <div className="space-y-2 pt-1">
                        {selectedCharIds.map((charId) => {
                          const char = characters.find((c) => c.id === charId);
                          if (!char) return null;
                          return (
                            <div
                              key={charId}
                              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 p-2.5 rounded-xl bg-silk-950 border hairline-border w-full min-w-0"
                            >
                              <div className="flex items-center gap-2 min-w-0 shrink-0">
                                <div className="w-8 h-8 rounded-lg overflow-hidden bg-silk-850 shrink-0 border hairline-border">
                                  <AvatarImage src={char.avatar} alt={char.name} className="w-full h-full object-cover" />
                                </div>
                                <span className="text-xs font-medium text-[#ededee] truncate max-w-[140px]">
                                  {char.name}
                                </span>
                              </div>
                              <input
                                type="text"
                                value={characterRoles[charId] || ''}
                                onChange={(e) => handleRoleChange(charId, e.target.value)}
                                placeholder={t.charRolePlaceholder}
                                className="w-full min-w-0 flex-1 px-3 py-1.5 bg-silk-900 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
                              />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* AI Roles Generator Modal */}
      {showRolesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 animate-fade-in">
          <div className="w-full max-w-sm bg-silk-900 border hairline-border rounded-2xl flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b hairline-border">
              <div className="flex items-center gap-2">
                <Wand2 className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <h3 className="font-medium text-sm text-[#ededee]">
                  {language === 'ru' ? 'Назначение ролей с ИИ' : 'AI Role Assignment'}
                </h3>
              </div>
              <button
                onClick={() => setShowRolesModal(false)}
                className="p-1.5 text-silk-400 hover:text-[#ededee] rounded-lg"
              >
                <X className="w-4 h-4" strokeWidth={1.6} />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <label className="block text-xs font-medium text-silk-300">
                {language === 'ru'
                  ? 'Опишите сюжет и кто кем должен быть:'
                  : 'Describe the scenario and who should be what:'}
              </label>
              <textarea
                rows={4}
                value={rolesConcept}
                onChange={(e) => setRolesConcept(e.target.value)}
                placeholder={
                  language === 'ru'
                    ? 'например: Капитан звездолета, мятежный пилот, хакер и андроид-медик...'
                    : 'e.g. Starship captain, rebellious pilot, rogue hacker and android medic...'
                }
                className="w-full px-3 py-2 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30 resize-none"
                autoFocus
              />
              {isGeneratingRoles && (
                <ActivityProgressBar
                  accent="violet"
                  language={language}
                  label={t.generatingRoles}
                />
              )}
            </div>

            <div className="p-3 border-t hairline-border flex justify-end gap-2 bg-silk-900">
              <button
                onClick={() => setShowRolesModal(false)}
                type="button"
                className="px-3 py-1.5 text-xs text-silk-400 hover:text-[#ededee] rounded-lg"
              >
                {t.cancel}
              </button>
              <button
                onClick={handleRunRolesGen}
                disabled={isGeneratingRoles}
                type="button"
                className="flex items-center gap-1.5 px-4 py-2 btn-primary disabled:opacity-50 rounded-lg text-xs font-medium"
              >
                <Wand2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                <span>{isGeneratingRoles ? t.generatingRoles : t.generateRolesAI}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AI Group Generator Modal */}
      {showGenModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 animate-fade-in">
          <div className="w-full max-w-sm bg-silk-900 border hairline-border rounded-2xl flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b hairline-border">
              <div className="flex items-center gap-2">
                <Wand2 className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <h3 className="font-medium text-sm text-[#ededee]">{t.generateGroupAI}</h3>
              </div>
              <button
                onClick={() => setShowGenModal(false)}
                className="p-1.5 text-silk-400 hover:text-[#ededee] rounded-lg"
              >
                <X className="w-4 h-4" strokeWidth={1.6} />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <label className="block text-xs font-medium text-silk-300">
                {t.groupConcept}
              </label>
              <textarea
                rows={4}
                value={genConcept}
                onChange={(e) => setGenConcept(e.target.value)}
                placeholder={t.groupConceptPlaceholder}
                className="w-full px-3 py-2 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30 resize-none"
                autoFocus
              />
              {isGeneratingGroup && (
                <ActivityProgressBar
                  accent="violet"
                  language={language}
                  label={t.generatingGroup}
                />
              )}
            </div>

            <div className="p-3 border-t hairline-border flex justify-end gap-2 bg-silk-900">
              <button
                onClick={() => setShowGenModal(false)}
                type="button"
                className="px-3 py-1.5 text-xs text-silk-400 hover:text-[#ededee] rounded-lg"
              >
                {t.cancel}
              </button>
              <button
                onClick={handleRunAiGroupGen}
                disabled={isGeneratingGroup || !genConcept.trim()}
                type="button"
                className="flex items-center gap-1.5 px-4 py-2 btn-primary disabled:opacity-50 rounded-lg text-xs font-medium"
              >
                <Wand2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                <span>{isGeneratingGroup ? t.generatingGroup : t.generateButton}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Image Cropper Modal */}
      <ImageCropperModal
        isOpen={cropperOpen}
        imageSrc={cropperRawSrc}
        isAvatar={cropperIsAvatar}
        initialOffset={cropperIsAvatar ? avatarOffset : chatBackgroundOffset}
        language={language}
        onConfirm={(croppedUrl, offset) => {
          if (cropperIsAvatar) {
            setAvatar(croppedUrl);
            setAvatarOffset(offset);
            syncFormRef({ avatar: croppedUrl, avatarOffset: offset });
          } else {
            setChatBackground(croppedUrl);
            setChatBackgroundOffset(offset);
            syncFormRef({ chatBackground: croppedUrl, chatBackgroundOffset: offset });
          }
          onDirtyChange(true, handleSaveGroup);
        }}
        onClose={() => setCropperOpen(false)}
      />
    </div>
  );
};
