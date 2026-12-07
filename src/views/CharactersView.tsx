import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Plus,
  Folder as FolderIcon,
  FolderPlus,
  MoreHorizontal,
  Edit2,
  Trash2,
  Wand2,
  Camera,
  Image as ImageIcon,
  Check,
  ChevronRight,
  AtSign,
  X,
  Smile,
  Upload,
  Download,
  RefreshCw,
  Cpu,
  BookOpen,
  Users,
  Eye,
} from 'lucide-react';
import { db } from '../db';
import type { Character, CharacterEmotion, CharacterImageGenConfig, Folder, Group, ImageCropOffset, Language } from '../types';
import { translations } from '../i18n';
import { ImageCropperModal } from '../components/ImageCropperModal';
import { AvatarImage } from '../components/AvatarImage';
import { ActivityProgressBar } from '../components/ActivityProgressBar';
import { AppSelect } from '../components/AppSelect';
import { SceneGuideModal, SceneHelpButton } from '../components/SceneHelp';
import {
  describeCharacterPhotoWithVision,
  fetchLocalLoras,
  fetchLoraTrainStatus,
  generatePersonaWithAI,
  getEffectiveAiConfig,
  getComponentAiConfig,
  isLoraCompatibleWithModelFamily,
  selectLocalImageModel,
  trainCharacterLoraOnHub,
  type LocalLoraItem,
  type ReadyImageModelItem,
  type TrainableCheckpointItem,
} from '../services/ai';
import { transliterateCyrillicToLatin } from '../services/sceneState';
import { parseCharacterCardFile, exportCharacterCardV2Json } from '../services/characterCard';
import { compressDataUrlToJpeg, fileToCompressedJpeg, isRasterImageDataUrl } from '../utils/imageUtils';

const DEFAULT_IMAGE_GEN: CharacterImageGenConfig = {
  enabled: false,
  mode: 'reference',
  referenceImages: [],
  appearancePrompt: '',
  styleHint: '',
  loraName: '',
  loraTrigger: '',
  loraWeight: 0.85,
};

interface CharactersViewProps {
  language: Language;
  onOpenChat: (characterId: string) => void;
  onDirtyChange: (dirty: boolean, saveAction?: () => Promise<void>) => void;
}

export const CharactersView: React.FC<CharactersViewProps> = ({
  language,
  onOpenChat,
  onDirtyChange,
}) => {
  const t = translations[language];

  // Dexie live queries
  const characters = useLiveQuery(() => db.characters.orderBy('createdAt').reverse().toArray()) || [];
  const folders = useLiveQuery(() => db.folders.orderBy('name').toArray()) || [];
  const groups = useLiveQuery(() => db.groups.toArray()) || [];
  const activeApiKey = useLiveQuery(() => db.apiKeys.filter((k) => k.isActive).first());
  const settings = useLiveQuery(() => db.settings.get('default'));
  const { apiKeyConfig: effectiveApiKey, isLocal } = getEffectiveAiConfig(settings, activeApiKey);

  // Active folder filter: null = all, 'none' = no folder, or folderId
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);

  // Folder creation modal state
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  // Character editor modal state
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingCharacterId, setEditingCharacterId] = useState<string | null>(null);
  const [editorTab, setEditorTab] = useState<'basic' | 'lore' | 'emotions' | 'scenes'>('basic');
  const [openMenuCharId, setOpenMenuCharId] = useState<string | null>(null);

  useEffect(() => {
    if (!openMenuCharId) return;
    const close = () => setOpenMenuCharId(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [openMenuCharId]);

  // Form fields
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [scenario, setScenario] = useState('');
  const [exampleDialogue, setExampleDialogue] = useState('');
  const [greeting, setGreeting] = useState('');
  const [greetingEnabled, setGreetingEnabled] = useState(true);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [avatar, setAvatar] = useState<string>('');
  const [avatarOffset, setAvatarOffset] = useState<ImageCropOffset>({ x: 0, y: 0, scale: 1 });
  const [chatBackground, setChatBackground] = useState<string>('');
  const [chatBackgroundOffset, setChatBackgroundOffset] = useState<ImageCropOffset>({ x: 0, y: 0, scale: 1 });
  const [emotions, setEmotions] = useState<CharacterEmotion[]>([]);
  const [imageGen, setImageGen] = useState<CharacterImageGenConfig>(DEFAULT_IMAGE_GEN);
  const [availableLoras, setAvailableLoras] = useState<LocalLoraItem[]>([]);
  const [activeHubImageModel, setActiveHubImageModel] = useState<{ filename: string; family: string; variant?: string; format?: string } | null>(null);
  const [trainableCheckpoints, setTrainableCheckpoints] = useState<TrainableCheckpointItem[]>([]);
  const [inferenceOnlyModels, setInferenceOnlyModels] = useState<Array<{ filename: string; family: string; format?: string }>>([]);
  const [readyHubModels, setReadyHubModels] = useState<ReadyImageModelItem[]>([]);
  const [switchingHubModel, setSwitchingHubModel] = useState(false);
  const [selectedTrainBaseModel, setSelectedTrainBaseModel] = useState<string>('');
  const [loraTrainerInfo, setLoraTrainerInfo] = useState<{ installed: boolean; gpu_ok: boolean; warning?: string } | null>(null);
  const [isUploadingRefs, setIsUploadingRefs] = useState(false);
  const [RefsStartedAt, setRefsStartedAt] = useState(0);
  const [describingPhoto, setDescribingPhoto] = useState(false);
  const [visionStartedAt, setVisionStartedAt] = useState(0);
  const [visionChars, setVisionChars] = useState(0);
  const [isLoadingLoras, setIsLoadingLoras] = useState(false);
  const [lorasStartedAt, setLorasStartedAt] = useState(0);
  const [loraTrainStartedAt, setLoraTrainStartedAt] = useState(0);
  const [loraTrainJob, setLoraTrainJob] = useState<{
    status: string;
    stage?: string;
    progress?: number;
    step?: number;
    total_steps?: number;
    started_at?: number;
    elapsed_sec?: number;
    logs?: string[];
    error?: string;
    output_file?: string;
  } | null>(null);
  const loraPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [activeEmotionCropperId, setActiveEmotionCropperId] = useState<string | null>(null);

  // Synchronous form ref to prevent stale closures during save
  const currentFormRef = useRef({
    name: '',
    description: '',
    scenario: '',
    exampleDialogue: '',
    greeting: '',
    greetingEnabled: true,
    folderId: null as string | null,
    avatar: '',
    avatarOffset: { x: 0, y: 0, scale: 1 } as ImageCropOffset,
    chatBackground: '',
    chatBackgroundOffset: { x: 0, y: 0, scale: 1 } as ImageCropOffset,
    emotions: [] as CharacterEmotion[],
    imageGen: DEFAULT_IMAGE_GEN as CharacterImageGenConfig,
  });

  const syncFormRef = (updates: Partial<typeof currentFormRef.current>) => {
    currentFormRef.current = { ...currentFormRef.current, ...updates };
  };

  const stopLoraPolling = () => {
    if (loraPollTimerRef.current) {
      clearInterval(loraPollTimerRef.current);
      loraPollTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopLoraPolling();
      onDirtyChange(false);
    };
  }, []);

  // Cropper modal state
  const [cropperOpen, setCropperOpen] = useState(false);
  const [cropperIsAvatar, setCropperIsAvatar] = useState(true);
  const [cropperRawSrc, setCropperRawSrc] = useState<string>('');

  // AI Generator modal state
  const [showGeneratorModal, setShowGeneratorModal] = useState(false);
  const [genConcept, setGenConcept] = useState('');
  const [genDo, setGenDo] = useState('');
  const [genDont, setGenDont] = useState('');
  const [genPhotoRef, setGenPhotoRef] = useState<string>('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [genStartedAt, setGenStartedAt] = useState(0);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [showMentionDropdown, setShowMentionDropdown] = useState(false);

  // Open Create Character
  const handleOpenCreate = () => {
    setEditingCharacterId(null);
    setName('');
    setDescription('');
    setScenario('');
    setExampleDialogue('');
    setGreeting('');
    setGreetingEnabled(true);
    const initialFolder = selectedFolderId && selectedFolderId !== 'none' ? selectedFolderId : null;
    setFolderId(initialFolder);
    setAvatar('');
    setAvatarOffset({ x: 0, y: 0, scale: 1 });
    setChatBackground('');
    setChatBackgroundOffset({ x: 0, y: 0, scale: 1 });
    setEmotions([]);
    setImageGen(DEFAULT_IMAGE_GEN);
    setEditorTab('basic');
    setLoraTrainJob(null);
    syncFormRef({
      name: '',
      description: '',
      scenario: '',
      exampleDialogue: '',
      greeting: '',
      greetingEnabled: true,
      folderId: initialFolder,
      avatar: '',
      avatarOffset: { x: 0, y: 0, scale: 1 },
      chatBackground: '',
      chatBackgroundOffset: { x: 0, y: 0, scale: 1 },
      emotions: [],
      imageGen: DEFAULT_IMAGE_GEN,
    });
    setShowEditModal(true);
  };

  // Open Edit Character
  const handleOpenEdit = (char: Character) => {
    setEditingCharacterId(char.id);
    setName(char.name);
    setDescription(char.description);
    setScenario(char.scenario || '');
    setExampleDialogue(char.exampleDialogue || '');
    setGreeting(char.greeting || '');
    setGreetingEnabled(char.greetingEnabled);
    setFolderId(char.folderId || null);
    setAvatar(char.avatar);
    setAvatarOffset(char.avatarOffset || { x: 0, y: 0, scale: 1 });
    setChatBackground(char.chatBackground || '');
    setChatBackgroundOffset(char.chatBackgroundOffset || { x: 0, y: 0, scale: 1 });
    const loadedEmotions = char.emotions || [];
    const loadedImgGen: CharacterImageGenConfig = { ...DEFAULT_IMAGE_GEN, ...(char.imageGen || {}) };
    setEmotions(loadedEmotions);
    setImageGen(loadedImgGen);
    setEditorTab('basic');
    setLoraTrainJob(null);
    syncFormRef({
      name: char.name,
      description: char.description,
      scenario: char.scenario || '',
      exampleDialogue: char.exampleDialogue || '',
      greeting: char.greeting || '',
      greetingEnabled: char.greetingEnabled,
      folderId: char.folderId || null,
      avatar: char.avatar,
      avatarOffset: char.avatarOffset || { x: 0, y: 0, scale: 1 },
      chatBackground: char.chatBackground || '',
      chatBackgroundOffset: char.chatBackgroundOffset || { x: 0, y: 0, scale: 1 },
      emotions: loadedEmotions,
      imageGen: loadedImgGen,
    });
    setShowEditModal(true);
  };

  // Close Character Modal
  const handleCloseModal = () => {
    stopLoraPolling();
    setShowEditModal(false);
    onDirtyChange(false);
  };

  // Save Character
  const handleSaveCharacter = async () => {
    const data = currentFormRef.current;
    if (!data.name.trim()) return;

    const charData: Character = {
      id: editingCharacterId || 'char-' + Math.random().toString(36).substring(2, 10),
      name: data.name.trim(),
      description: data.description.trim(),
      scenario: data.scenario.trim(),
      exampleDialogue: data.exampleDialogue.trim(),
      greeting: data.greeting.trim(),
      greetingEnabled: data.greetingEnabled,
      folderId: data.folderId,
      avatar: data.avatar || 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 24 24" fill="%2352525b"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 4-6 8-6s8 2 8 6"/></svg>',
      avatarOffset: data.avatarOffset,
      chatBackground: data.chatBackground,
      chatBackgroundOffset: data.chatBackgroundOffset,
      emotions: data.emotions,
      imageGen: data.imageGen,
      createdAt: editingCharacterId ? (await db.characters.get(editingCharacterId))?.createdAt || Date.now() : Date.now(),
      updatedAt: Date.now(),
    };

    await db.characters.put(charData);
    stopLoraPolling();
    setShowEditModal(false);
    onDirtyChange(false);
  };

  const updateImageGen = (patch: Partial<CharacterImageGenConfig>) => {
    setImageGen((prev) => {
      const next = { ...prev, ...patch };
      syncFormRef({ imageGen: next });
      return next;
    });
    onDirtyChange(true, handleSaveCharacter);
  };

  const handleUploadRefPhotos = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files || []);
    e.target.value = '';
    if (fileList.length === 0) return;
    setRefsStartedAt(Date.now());
    setIsUploadingRefs(true);
    try {
      const current = [...(imageGen.referenceImages || [])];
      for (const f of fileList) {
        if (current.length >= 4) break;
        try {
          const jpg = await fileToCompressedJpeg(f, 896, 0.88);
          current.push(jpg);
        } catch {
          // skip unreadable image
        }
      }
      updateImageGen({ referenceImages: current });
    } finally {
      setIsUploadingRefs(false);
    }
  };

  const [showSceneGuide, setShowSceneGuide] = useState(false);

  const handleUseAvatarAsRef = async () => {
    if (!isRasterImageDataUrl(avatar)) return;
    const current = [...(imageGen.referenceImages || [])];
    if (current.length >= 4) return;
    setRefsStartedAt(Date.now());
    setIsUploadingRefs(true);
    try {
      const normalized = (await compressDataUrlToJpeg(avatar, 896, 0.9)) || avatar;
      if (!current.includes(normalized)) {
        updateImageGen({ referenceImages: [normalized, ...current].slice(0, 4) });
      }
    } finally {
      setIsUploadingRefs(false);
    }
  };

  const handleAutoDescribeAppearance = async () => {
    const validRef = (imageGen.referenceImages || []).find((p) => isRasterImageDataUrl(p));
    const sample = validRef || (isRasterImageDataUrl(avatar) ? avatar : '');
    if (!sample) return;
    setVisionStartedAt(Date.now());
    setVisionChars(0);
    setDescribingPhoto(true);
    try {
      const desc = await describeCharacterPhotoWithVision({
        settings,
        activeApiKey,
        photoDataUrl: sample,
        characterName: name || 'Character',
        onProgress: (chars) => setVisionChars(chars),
      });
      if (desc && desc.trim()) {
        updateImageGen({ appearancePrompt: desc.trim() });
      } else {
        alert(
          language === 'ru'
            ? 'Vision-модель вернула пустой ответ. Убедитесь, что на ПК загружена Vision-модель с mmproj или выбрана облачная Vision-модель.'
            : 'Vision AI returned an empty description. Ensure a Vision model with mmproj is active on PC or configure a Cloud Vision model.'
        );
      }
    } catch (err: any) {
      alert(err?.message || 'Vision error');
    } finally {
      setDescribingPhoto(false);
      setVisionChars(0);
    }
  };

  const startLoraStatusPolling = (hubUrl: string, trigOnComplete?: string) => {
    stopLoraPolling();
    loraPollTimerRef.current = setInterval(async () => {
      try {
        const st = await fetchLoraTrainStatus(hubUrl);
        if (st?.job) {
          setLoraTrainJob(st.job);
          if (st.job.status === 'done') {
            stopLoraPolling();
            if (trigOnComplete) {
              updateImageGen({
                loraName: st.job.output_file,
                loraTrigger: trigOnComplete,
                enabled: true,
                mode: 'lora',
              });
            }
            loadLocalLoras(false);
          } else if (st.job.status === 'error') {
            stopLoraPolling();
          }
        }
      } catch {
        stopLoraPolling();
      }
    }, 1500);
  };

  const loadLocalLoras = async (checkActiveJob = true) => {
    const hubUrl = settings?.localHubUrl;
    setLorasStartedAt(Date.now());
    setIsLoadingLoras(true);
    try {
      const res = await fetchLocalLoras(hubUrl);
      setAvailableLoras((res.loras || []).filter((l) => !l.is_full_model));
      setLoraTrainerInfo(res.trainer || null);
      setActiveHubImageModel(res.active_image_model || null);
      setTrainableCheckpoints(res.trainable_checkpoints || []);
      setInferenceOnlyModels(res.inference_only_models || []);
      setReadyHubModels(res.ready_models || []);
      if (checkActiveJob && hubUrl) {
        const st = await fetchLoraTrainStatus(hubUrl).catch(() => null);
        if (st?.job && (st.job.status === 'preparing' || st.job.status === 'training')) {
          setLoraTrainStartedAt(st.job.started_at ? st.job.started_at * 1000 : Date.now());
          setLoraTrainJob(st.job);
          startLoraStatusPolling(hubUrl);
        }
      }
    } catch {
      setAvailableLoras([]);
      setLoraTrainerInfo(null);
      setActiveHubImageModel(null);
      setTrainableCheckpoints([]);
      setInferenceOnlyModels([]);
      setReadyHubModels([]);
    } finally {
      setIsLoadingLoras(false);
    }
  };

  const handleTrainLoraOnHub = async () => {
    const validRefs = (imageGen.referenceImages || []).filter((p) => isRasterImageDataUrl(p));
    const samples = validRefs.length > 0
      ? validRefs
      : isRasterImageDataUrl(avatar) ? [avatar] : [];
    if (samples.length === 0) return;
    const hubUrl = settings?.localHubUrl || 'http://192.168.1.55:8080/v1';
    const latinSlug = transliterateCyrillicToLatin(name || 'char').toLowerCase().replace(/[^a-z0-9]/g, '') || 'char';
    const trig = (imageGen.loraTrigger || `slx_${latinSlug}`).trim();
    setLoraTrainStartedAt(Date.now());
    setLoraTrainJob({ status: 'preparing', stage: 'preparing_dataset', progress: 4 });
    try {
      const job = await trainCharacterLoraOnHub(hubUrl, {
        character_name: name || 'character',
        trigger_word: trig,
        images: samples.map((dataUrl) => ({ dataUrl, caption: imageGen.appearancePrompt || '' })),
        base_model: selectedTrainBaseModel || undefined,
        caption: imageGen.appearancePrompt || '',
      });
      setLoraTrainJob(job);
      startLoraStatusPolling(hubUrl, trig);
    } catch (err: any) {
      setLoraTrainJob({ status: 'error', error: err?.message || 'Train failed' });
    }
  };

  const handleImportCardFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const card = parseCharacterCardFile(file.name, new Uint8Array(buf), file.type);
      const initialFolder = selectedFolderId && selectedFolderId !== 'none' ? selectedFolderId : null;
      const importedImgGen: CharacterImageGenConfig = { ...DEFAULT_IMAGE_GEN, ...(card.imageGen || {}) };
      setEditingCharacterId(null);
      setName(card.name);
      setDescription(card.description);
      setScenario(card.scenario);
      setExampleDialogue(card.exampleDialogue);
      setGreeting(card.greeting);
      setGreetingEnabled(card.greetingEnabled);
      setFolderId(initialFolder);
      setAvatar(card.avatar || '');
      setAvatarOffset({ x: 0, y: 0, scale: 1 });
      setChatBackground('');
      setChatBackgroundOffset({ x: 0, y: 0, scale: 1 });
      setEmotions([]);
      setImageGen(importedImgGen);
      syncFormRef({
        name: card.name,
        description: card.description,
        scenario: card.scenario,
        exampleDialogue: card.exampleDialogue,
        greeting: card.greeting,
        greetingEnabled: card.greetingEnabled,
        folderId: initialFolder,
        avatar: card.avatar || '',
        avatarOffset: { x: 0, y: 0, scale: 1 },
        chatBackground: '',
        chatBackgroundOffset: { x: 0, y: 0, scale: 1 },
        emotions: [],
        imageGen: importedImgGen,
      });
      onDirtyChange(true, handleSaveCharacter);
      setShowEditModal(true);
    } catch (err: any) {
      alert(t.importCardError + (err?.message || err));
    }
  };

  const exportCharacterRecord = (tempChar: Character) => {
    const json = exportCharacterCardV2Json(tempChar);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = tempChar.name.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'character';
    a.href = url;
    a.download = `${safeName}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportCurrentCard = () => {
    const data = currentFormRef.current;
    if (!data.name.trim()) return;
    exportCharacterRecord({
      id: editingCharacterId || 'export',
      name: data.name.trim(),
      description: data.description.trim(),
      scenario: data.scenario.trim(),
      exampleDialogue: data.exampleDialogue.trim(),
      greeting: data.greeting.trim(),
      greetingEnabled: data.greetingEnabled,
      avatar: data.avatar,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  };

  // Delete Character
  const handleDeleteCharacter = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (window.confirm(t.confirmDeleteCharacter)) {
      const associatedChats = await db.chats.where('targetId').equals(id).toArray();
      for (const chat of associatedChats) {
        await db.messages.where('chatId').equals(chat.id).delete();
        await db.memoryNodes.where('chatId').equals(chat.id).delete();
        await db.memoryEdges.where('chatId').equals(chat.id).delete();
        await db.chats.delete(chat.id);
      }
      await db.characters.delete(id);
    }
  };

  // Create Folder
  const handleCreateFolder = async () => {
    if (!newFolderName.trim()) return;
    const folder: Folder = {
      id: 'fld-' + Math.random().toString(36).substring(2, 9),
      name: newFolderName.trim(),
      createdAt: Date.now(),
    };
    await db.folders.put(folder);
    setNewFolderName('');
    setShowFolderModal(false);
    setSelectedFolderId(folder.id);
  };

  // Delete Folder
  const handleDeleteFolder = async (folderId: string, folderName: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (window.confirm(t.confirmDeleteFolder.replace('{name}', folderName))) {
      const charsInFolder = await db.characters.where('folderId').equals(folderId).toArray();
      for (const c of charsInFolder) {
        await db.characters.update(c.id, { folderId: null });
      }
      const allGroups = await db.groups.toArray();
      for (const g of allGroups) {
        if (g.folderIds && g.folderIds.includes(folderId)) {
          await db.groups.update(g.id, {
            folderIds: g.folderIds.filter((id) => id !== folderId),
          });
        }
      }
      await db.folders.delete(folderId);
      if (selectedFolderId === folderId) {
        setSelectedFolderId(null);
      }
    }
  };

  // Emotion handlers
  const handleAddEmotionPreset = (name: string, label: string) => {
    const newEm: CharacterEmotion = {
      id: 'emo-' + Math.random().toString(36).substring(2, 9),
      name,
      label,
      avatar: '',
    };
    const next = [...emotions, newEm];
    setEmotions(next);
    syncFormRef({ emotions: next });
  };

  const handleRemoveEmotion = (id: string) => {
    const next = emotions.filter((e) => e.id !== id);
    setEmotions(next);
    syncFormRef({ emotions: next });
  };

  const handleEmotionFileSelect = (e: React.ChangeEvent<HTMLInputElement>, emotionId: string) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const result = event.target?.result as string;
      setCropperRawSrc(result);
      setCropperIsAvatar(true);
      setActiveEmotionCropperId(emotionId);
      setCropperOpen(true);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleRepositionEmotion = (em: CharacterEmotion) => {
    if (!em.avatar) return;
    setCropperRawSrc(em.avatar);
    setCropperIsAvatar(true);
    setActiveEmotionCropperId(em.id);
    setCropperOpen(true);
  };

  // Image Upload handler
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
      setActiveEmotionCropperId(null);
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
    setActiveEmotionCropperId(null);
    setCropperOpen(true);
  };

  // AI Generator with @ mentions
  const handleConceptChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setGenConcept(val);

    const lastAt = val.lastIndexOf('@');
    if (lastAt !== -1 && lastAt >= val.length - 15) {
      const query = val.slice(lastAt + 1);
      setMentionQuery(query);
      setShowMentionDropdown(true);
    } else {
      setShowMentionDropdown(false);
    }
  };

  const handleSelectMention = (entityName: string) => {
    if (!mentionQuery && mentionQuery !== '') return;
    const lastAt = genConcept.lastIndexOf('@');
    const before = genConcept.slice(0, lastAt);
    setGenConcept(`${before}@${entityName} `);
    setShowMentionDropdown(false);
  };

  const handleRunAiGenerator = async () => {
    if (!effectiveApiKey || (!effectiveApiKey.key.trim() && !isLocal)) {
      alert(language === 'ru' ? 'Сначала настройте подключение к ИИ во вкладке Настройки.' : 'Please configure AI connection in the Settings tab first.');
      return;
    }
    setGenStartedAt(Date.now());
    setIsGenerating(true);

    try {
      // Gather lore of any @mentioned characters or groups
      let contextLore = '';
      for (const c of characters) {
        if (genConcept.includes(`@${c.name}`)) {
          contextLore += `Character [${c.name}]: ${c.description}\n`;
        }
      }
      for (const g of groups) {
        if (genConcept.includes(`@${g.name}`)) {
          contextLore += `Group [${g.name}]: ${g.description}\n`;
        }
      }

      // A reference photo goes to the vision backend, the rest to the character generator backend
      const genCfg = getComponentAiConfig(settings, activeApiKey, genPhotoRef ? 'vision' : 'characterGen');
      const generated = await generatePersonaWithAI(
        genCfg.apiKeyConfig as any,
        genCfg.textModel,
        genConcept,
        genDo,
        genDont,
        genPhotoRef,
        contextLore,
        language
      );

      setName(generated.name);
      setDescription(generated.description);
      if (generated.scenario) setScenario(generated.scenario);
      if (generated.exampleDialogue) setExampleDialogue(generated.exampleDialogue);
      setGreeting(generated.greeting);
      setGreetingEnabled(true);
      syncFormRef({
        name: generated.name,
        description: generated.description,
        ...(generated.scenario ? { scenario: generated.scenario } : {}),
        ...(generated.exampleDialogue ? { exampleDialogue: generated.exampleDialogue } : {}),
        greeting: generated.greeting,
        greetingEnabled: true,
      });

      if (genPhotoRef && !avatar) {
        setAvatar(genPhotoRef);
        syncFormRef({ avatar: genPhotoRef });
      }
      setShowGeneratorModal(false);
    } catch (err: any) {
      alert(language === 'ru' ? `Ошибка генерации: ${err.message}` : `Generation failed: ${err.message}`);
    } finally {
      setIsGenerating(false);
    }
  };

  // Filtered list
  const filteredCharacters = characters.filter((c) => {
    if (!selectedFolderId) return true;
    if (selectedFolderId === 'none') return !c.folderId;
    return c.folderId === selectedFolderId;
  });

  return (
    <div className="flex flex-col h-full overflow-hidden bg-silk-950 text-[#ededee]">
      {/* Top Action Header */}
      <div className="px-4 min-[900px]:px-6 py-3 border-b hairline-border bg-silk-900 shrink-0">
        <div className="max-w-6xl mx-auto space-y-3">
          <div className="flex items-center justify-between gap-3 h-9">
            <h1 className="text-lg font-medium tracking-tight text-[#ededee] flex items-center gap-2 min-w-0">
              <span className="truncate">{t.navCharacters}</span>
              <span className="text-xs font-mono text-silk-500 tabular-nums shrink-0">
                {characters.length}
              </span>
            </h1>

            <div className="flex items-center gap-2 shrink-0">
              <label
                title={t.importCharacterCard}
                className="h-9 flex items-center gap-1.5 px-3 bg-silk-850 hover:bg-silk-800 border hairline-border text-silk-200 rounded-lg text-xs font-medium cursor-pointer transition-colors"
              >
                <Upload className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <span className="hidden sm:inline">{t.importCharacterCard}</span>
                <input
                  type="file"
                  accept=".json,.png,application/json,image/png"
                  onChange={handleImportCardFile}
                  className="hidden"
                />
              </label>
              <button
                onClick={handleOpenCreate}
                type="button"
                className="h-9 flex items-center gap-1.5 px-3.5 btn-primary rounded-lg text-xs font-medium transition-colors"
              >
                <Plus className="w-4 h-4" strokeWidth={1.75} />
                <span>{t.createCharacter}</span>
              </button>
            </div>
          </div>

          {/* Folder Navigation Chips */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            <button
              onClick={() => setSelectedFolderId(null)}
              type="button"
              className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap border transition-colors ${
                selectedFolderId === null
                  ? 'bg-silk-850 border-white/15 text-[#ededee]'
                  : 'bg-transparent hairline-border text-silk-400 hover:text-[#ededee]'
              }`}
            >
              {t.allFolders}
            </button>

            <button
              onClick={() => setSelectedFolderId('none')}
              type="button"
              className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap border transition-colors ${
                selectedFolderId === 'none'
                  ? 'bg-silk-850 border-white/15 text-[#ededee]'
                  : 'bg-transparent hairline-border text-silk-400 hover:text-[#ededee]'
              }`}
            >
              {t.noFolder}
            </button>

            {folders.map((f) => (
              <div
                key={f.id}
                className={`h-8 flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium whitespace-nowrap border transition-colors ${
                  selectedFolderId === f.id
                    ? 'bg-silk-850 border-white/15 text-[#ededee]'
                    : 'bg-transparent hairline-border text-silk-400 hover:text-[#ededee]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedFolderId(f.id)}
                  className="flex items-center gap-1.5"
                >
                  <FolderIcon className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                  <span>{f.name}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => handleDeleteFolder(f.id, f.name, e)}
                  title={t.deleteFolder}
                  className="ml-0.5 p-0.5 rounded hover:bg-black/30 text-silk-500 hover:text-rose-400"
                >
                  <X className="w-3 h-3" strokeWidth={1.6} />
                </button>
              </div>
            ))}

            <button
              onClick={() => setShowFolderModal(true)}
              type="button"
              className="h-8 flex items-center gap-1.5 px-3 rounded-lg text-xs font-medium border border-dashed hairline-border text-silk-400 hover:text-[#ededee] hover:border-white/20 whitespace-nowrap transition-colors"
            >
              <FolderPlus className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>{t.newFolder}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Portrait Cards Grid */}
      <div className="flex-1 overflow-y-auto px-4 min-[900px]:px-6 py-4 pb-24 min-[900px]:pb-8">
        <div className="max-w-6xl mx-auto">
          {filteredCharacters.length === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center text-center p-6 border border-dashed hairline-border rounded-2xl bg-silk-900">
              <Users className="w-6 h-6 text-silk-500 mb-3" strokeWidth={1.5} />
              <h3 className="font-medium text-[#ededee] text-sm">{t.emptyCharactersTitle}</h3>
              <p className="text-xs text-silk-400 mt-1 max-w-xs leading-relaxed">{t.emptyCharactersSubtitle}</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
              {filteredCharacters.map((char) => {
                const folder = folders.find((f) => f.id === char.folderId);
                const menuOpen = openMenuCharId === char.id;
                return (
                  <div
                    key={char.id}
                    onClick={() => onOpenChat(char.id)}
                    className="group relative flex flex-col rounded-2xl bg-silk-900 border hairline-border hover:border-white/20 overflow-hidden cursor-pointer select-none transition-colors"
                  >
                    {/* Portrait Media */}
                    <div className="relative aspect-[4/5] w-full bg-silk-850 overflow-hidden">
                      <AvatarImage
                        src={char.avatar}
                        alt={char.name}
                        className="w-full h-full object-cover"
                      />

                      {/* Overflow Menu Trigger */}
                      <button
                        type="button"
                        title={t.moreActions}
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenMenuCharId(menuOpen ? null : char.id);
                        }}
                        className="absolute top-2 right-2 p-1.5 rounded-lg bg-black/75 hover:bg-black/95 text-[#ededee] border border-white/25 transition-colors"
                      >
                        <MoreHorizontal className="w-4 h-4" strokeWidth={1.6} />
                      </button>
                    </div>

                    {/* Portrait Footer */}
                    <div className="p-3 space-y-1 flex-1 flex flex-col justify-start">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-medium text-sm text-[#ededee] truncate">{char.name}</h3>
                        {folder && (
                          <span className="text-[10px] font-mono text-silk-400 truncate max-w-[76px] shrink-0">
                            {folder.name}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-silk-400 line-clamp-2 leading-snug">
                        {char.description}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Character Card Action Sheet Overlay */}
      {openMenuCharId &&
        typeof document !== 'undefined' &&
        (() => {
          const menuChar = characters.find((c) => c.id === openMenuCharId);
          if (!menuChar) return null;
          const menuFolder = folders.find((f) => f.id === menuChar.folderId);
          return createPortal(
            <div
              onClick={() => setOpenMenuCharId(null)}
              className="fixed inset-0 z-[80] bg-black/80 flex items-end sm:items-center justify-center p-3 pb-safe animate-fade-in"
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={menuChar.name}
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-sm bg-silk-950 border border-white/25 overflow-hidden"
              >
                <div className="px-4 py-3 border-b hairline-border bg-silk-900 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 shrink-0 overflow-hidden bg-silk-850 border hairline-border">
                      <AvatarImage src={menuChar.avatar} alt={menuChar.name} className="w-full h-full object-cover" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[#ededee] truncate">{menuChar.name}</div>
                      {menuFolder && (
                        <div className="text-[11px] font-mono text-silk-400 truncate">{menuFolder.name}</div>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOpenMenuCharId(null)}
                    className="p-1.5 bg-silk-850 border hairline-border text-silk-400 hover:text-[#ededee]"
                  >
                    <X className="w-4 h-4" strokeWidth={1.6} />
                  </button>
                </div>
                <div className="p-2 space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenuCharId(null);
                      handleOpenEdit(menuChar);
                    }}
                    className="w-full min-h-[44px] flex items-center gap-3 px-3 py-2.5 text-xs font-medium text-[#ededee] hover:bg-silk-850 text-left"
                  >
                    <Edit2 className="w-4 h-4 text-silk-400 shrink-0" strokeWidth={1.6} />
                    <span>{t.editCharacter}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenuCharId(null);
                      exportCharacterRecord(menuChar);
                    }}
                    className="w-full min-h-[44px] flex items-center gap-3 px-3 py-2.5 text-xs font-medium text-[#ededee] hover:bg-silk-850 text-left"
                  >
                    <Download className="w-4 h-4 text-silk-400 shrink-0" strokeWidth={1.6} />
                    <span>{t.exportCharacterCard}</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      setOpenMenuCharId(null);
                      handleDeleteCharacter(menuChar.id, e);
                    }}
                    className="w-full min-h-[44px] flex items-center gap-3 px-3 py-2.5 text-xs font-medium text-[#e57373] hover:bg-[#1a0b0b] text-left"
                  >
                    <Trash2 className="w-4 h-4 shrink-0" strokeWidth={1.6} />
                    <span>{t.deleteCharacter}</span>
                  </button>
                </div>
                <div className="px-2 pb-2 pt-1 border-t hairline-border">
                  <button
                    type="button"
                    onClick={() => setOpenMenuCharId(null)}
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

      {/* Folder Creation Modal */}
      {showFolderModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
          <div className="w-full max-w-xs bg-silk-900 border hairline-border rounded-2xl p-4 space-y-4">
            <h3 className="text-sm font-medium text-[#ededee]">{t.newFolder}</h3>
            <input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={t.folderNamePlaceholder}
              className="w-full px-3 py-2 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowFolderModal(false)}
                type="button"
                className="px-3 py-1.5 text-xs text-silk-400 hover:text-[#ededee] rounded-lg"
              >
                {t.cancel}
              </button>
              <button
                onClick={handleCreateFolder}
                type="button"
                className="px-3.5 py-1.5 text-xs font-medium btn-primary rounded-lg"
              >
                {t.save}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Character Create/Edit Full Modal (4 Tabs) */}
      {showEditModal && (
        <div className="fixed inset-0 z-40 bg-silk-950 flex flex-col overflow-hidden animate-fade-in">
          {/* Header */}
          <div className="h-14 px-4 min-[900px]:px-6 border-b hairline-border bg-silk-900 shrink-0 flex items-center">
            <div className="max-w-3xl mx-auto w-full flex items-center justify-between gap-2">
              <h2 className="text-base font-medium text-[#ededee] truncate">
                {editingCharacterId ? t.editCharacter : t.createCharacter}
              </h2>
              <div className="flex items-center gap-2 shrink-0">
                {name.trim() && (
                  <button
                    onClick={handleExportCurrentCard}
                    type="button"
                    title={t.exportCharacterCard}
                    className="h-8 flex items-center gap-1.5 px-2.5 bg-silk-850 hover:bg-silk-800 border hairline-border text-silk-200 rounded-lg text-xs font-medium transition-colors"
                  >
                    <Download className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                    <span className="hidden sm:inline">{t.exportCharacterCard}</span>
                  </button>
                )}
                <button
                  onClick={handleSaveCharacter}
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

          {/* 4-Tab Bar */}
          <div className="border-b hairline-border bg-silk-900 shrink-0">
            <div className="max-w-3xl mx-auto w-full px-4 min-[900px]:px-6 flex items-center gap-1 overflow-x-auto no-scrollbar">
              {([
                ['basic', t.charTabBasic],
                ['lore', t.charTabLore],
                ['emotions', t.charTabEmotions],
                ['scenes', t.charTabScenes],
              ] as const).map(([tabId, tabLabel]) => {
                const isActive = editorTab === tabId;
                return (
                  <button
                    key={tabId}
                    type="button"
                    onClick={() => {
                      setEditorTab(tabId);
                      if (tabId === 'scenes') loadLocalLoras();
                    }}
                    className={`relative px-3 py-2.5 text-xs font-medium whitespace-nowrap transition-colors border-b-2 ${
                      isActive
                        ? 'text-[#ededee]'
                        : 'text-silk-400 hover:text-[#ededee] border-transparent'
                    }`}
                    style={isActive ? { borderBottomColor: 'var(--theme-accent)' } : undefined}
                  >
                    <span>{tabLabel}</span>
                    {tabId === 'emotions' && emotions.length > 0 && (
                      <span className="ml-1.5 font-mono text-[10px] text-silk-400 tabular-nums">
                        {emotions.length}
                      </span>
                    )}
                    {tabId === 'scenes' && imageGen.enabled && (
                      <span
                        className="ml-1.5 w-1.5 h-1.5 rounded-full inline-block align-middle"
                        style={{ backgroundColor: 'var(--theme-accent-light)' }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tab Body */}
          <div className="flex-1 overflow-y-auto px-4 min-[900px]:px-6 py-4 pb-28">
            <div className="max-w-3xl mx-auto space-y-4">
              {editorTab === 'basic' && (
                <>
                  {/* Visual Media Section (Avatar & Chat Background) */}
                  <div className="grid grid-cols-2 gap-3">
                    {/* Avatar Box */}
                    <div className="flex flex-col items-center p-3 rounded-xl bg-silk-900 border hairline-border">
                      <span className="text-xs font-medium text-silk-400 mb-2">{t.avatarImage}</span>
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

                    {/* Chat Background Box */}
                    <div className="flex flex-col items-center p-3 rounded-xl bg-silk-900 border hairline-border">
                      <span className="text-xs font-medium text-silk-400 mb-2">{t.chatBackgroundImage}</span>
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
                    onClick={() => setShowGeneratorModal(true)}
                    type="button"
                    className="w-full flex items-center justify-between p-3.5 rounded-xl bg-silk-900 hover:bg-silk-850 border hairline-border text-left group transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 rounded-lg bg-silk-850 text-silk-300 border hairline-border shrink-0">
                        <Wand2 className="w-4 h-4" strokeWidth={1.6} />
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-xs font-medium text-[#ededee]">{t.generateWithAI}</h4>
                        <p className="text-[11px] text-silk-400 truncate">
                          {language === 'ru'
                            ? 'Создание характера, лора и первой реплики с @ упоминаниями'
                            : 'Draft personality, lore, and opening greeting with @ mentions'}
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-silk-400 shrink-0" strokeWidth={1.6} />
                  </button>

                  <div>
                    <label className="block text-xs font-medium text-silk-300 mb-1.5">{t.charName}</label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        syncFormRef({ name: e.target.value });
                      }}
                      placeholder={t.charNamePlaceholder}
                      className="w-full px-3.5 py-2.5 bg-silk-900 border hairline-border rounded-lg text-sm text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-silk-300 mb-1.5">{t.charFolder}</label>
                    <AppSelect
                      value={folderId || ''}
                      title={t.charFolder}
                      searchPlaceholder={t.selectSearchPlaceholder}
                      emptyLabel={t.selectNoMatches}
                      options={[
                        { value: '', label: t.noFolder },
                        ...folders.map((f) => ({ value: f.id, label: f.name })),
                      ]}
                      onChange={(val) => {
                        const fVal = val || null;
                        setFolderId(fVal);
                        syncFormRef({ folderId: fVal });
                      }}
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-xs font-medium text-silk-300">{t.charGreeting}</label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={greetingEnabled}
                          onChange={(e) => {
                            setGreetingEnabled(e.target.checked);
                            syncFormRef({ greetingEnabled: e.target.checked });
                          }}
                          className="accent-[var(--theme-accent)]"
                        />
                        <span className="text-[11px] text-silk-400">{t.greetingEnabled}</span>
                      </label>
                    </div>
                    <textarea
                      rows={4}
                      disabled={!greetingEnabled}
                      value={greeting}
                      onChange={(e) => {
                        setGreeting(e.target.value);
                        syncFormRef({ greeting: e.target.value });
                      }}
                      placeholder={t.charGreetingPlaceholder}
                      className={`w-full px-3.5 py-2.5 bg-silk-900 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30 leading-relaxed resize-none ${
                        !greetingEnabled ? 'opacity-40 cursor-not-allowed' : ''
                      }`}
                    />
                  </div>
                </>
              )}

              {editorTab === 'lore' && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-silk-300 mb-1.5">{t.charDescription}</label>
                    <textarea
                      rows={8}
                      value={description}
                      onChange={(e) => {
                        setDescription(e.target.value);
                        syncFormRef({ description: e.target.value });
                      }}
                      placeholder={t.charDescriptionPlaceholder}
                      className="w-full px-3.5 py-2.5 bg-silk-900 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30 leading-relaxed resize-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-silk-300 mb-1.5">{t.charScenario}</label>
                    <textarea
                      rows={4}
                      value={scenario}
                      onChange={(e) => {
                        setScenario(e.target.value);
                        syncFormRef({ scenario: e.target.value });
                      }}
                      placeholder={t.charScenarioPlaceholder}
                      className="w-full px-3.5 py-2.5 bg-silk-900 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30 leading-relaxed resize-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-silk-300 mb-1.5">{t.charExampleDialogue}</label>
                    <textarea
                      rows={5}
                      value={exampleDialogue}
                      onChange={(e) => {
                        setExampleDialogue(e.target.value);
                        syncFormRef({ exampleDialogue: e.target.value });
                      }}
                      placeholder={t.charExampleDialoguePlaceholder}
                      className="w-full px-3.5 py-2.5 bg-silk-900 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30 leading-relaxed resize-none font-mono"
                    />
                  </div>
                </>
              )}

              {editorTab === 'emotions' && (
                <div className="p-4 rounded-xl bg-silk-900 border hairline-border space-y-4">
                  <div>
                    <h3 className="text-sm font-medium text-[#ededee] flex items-center gap-2">
                      <Smile className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                      <span>{t.emotionsSection}</span>
                    </h3>
                    <p className="text-xs text-silk-400 mt-1">{t.emotionsSectionDesc}</p>
                  </div>

                  {/* Preset Buttons */}
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { name: 'neutral', label: t.emotionNeutral },
                      { name: 'happy', label: t.emotionHappy },
                      { name: 'angry', label: t.emotionAngry },
                      { name: 'sad', label: t.emotionSad },
                      { name: 'blushing', label: t.emotionBlushing },
                      { name: 'smirk', label: t.emotionSmirk },
                      { name: 'surprised', label: t.emotionSurprised },
                      { name: 'thoughtful', label: t.emotionThoughtful },
                    ].map((preset) => {
                      const alreadyAdded = emotions.some((e) => e.name === preset.name);
                      return (
                        <button
                          key={preset.name}
                          type="button"
                          disabled={alreadyAdded}
                          onClick={() => handleAddEmotionPreset(preset.name, preset.label)}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                            alreadyAdded
                              ? 'opacity-40 hairline-border text-silk-500 cursor-default'
                              : 'bg-silk-850 hover:bg-silk-800 hairline-border text-silk-200 hover:text-[#ededee]'
                          }`}
                        >
                          + {preset.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Emotion Sprites List */}
                  {emotions.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      {emotions.map((em) => (
                        <div
                          key={em.id}
                          className="p-3 rounded-xl bg-silk-950 border hairline-border space-y-2.5"
                        >
                          <div className="flex items-center gap-3">
                            <div className="relative w-12 h-12 rounded-lg overflow-hidden bg-silk-850 border hairline-border shrink-0">
                              {em.avatar ? (
                                <img src={em.avatar} alt={em.label || em.name} className="w-full h-full object-cover" />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center text-silk-500">
                                  <Smile className="w-5 h-5" strokeWidth={1.6} />
                                </div>
                              )}
                            </div>

                            <div className="flex-1 min-w-0">
                              <span className="text-xs font-medium text-[#ededee] truncate block">
                                {em.label || em.name}
                              </span>
                              <span className="text-[11px] font-mono text-silk-400 truncate block mt-0.5">
                                &lt;emotion&gt;{em.name}&lt;/emotion&gt;
                              </span>
                            </div>

                            <button
                              onClick={() => handleRemoveEmotion(em.id)}
                              type="button"
                              className="p-1.5 text-silk-400 hover:text-rose-400 rounded-lg hover:bg-silk-850 shrink-0 transition-colors"
                              title={t.removeEmotion}
                            >
                              <Trash2 className="w-4 h-4" strokeWidth={1.6} />
                            </button>
                          </div>

                          <div className="flex items-center gap-2 pt-2 border-t hairline-border">
                            <label className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-xs text-[#ededee] font-medium cursor-pointer transition-colors">
                              <Camera className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                              <span>{em.avatar ? (language === 'ru' ? 'Сменить фото' : 'Change Image') : t.uploadEmotionAvatar}</span>
                              <input
                                type="file"
                                accept="image/*"
                                onChange={(e) => handleEmotionFileSelect(e, em.id)}
                                className="hidden"
                              />
                            </label>
                            {em.avatar && (
                              <button
                                type="button"
                                onClick={() => handleRepositionEmotion(em)}
                                className="px-3 py-1.5 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-xs text-silk-300 font-medium transition-colors shrink-0"
                              >
                                {t.reposition}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {editorTab === 'scenes' && (
                <div className="p-4 rounded-xl bg-silk-900 border hairline-border space-y-4">
                  {/* Enable Switch + Full Guide Button */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-medium text-[#ededee]">{t.enableSceneImageGen}</span>
                      <SceneHelpButton
                        topic="enableScene"
                        language={language}
                        onOpenGuide={() => setShowSceneGuide(true)}
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowSceneGuide(true)}
                        className="px-2.5 py-1.5 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-xs text-silk-200 font-medium flex items-center gap-1.5 transition-colors"
                      >
                        <BookOpen className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                        <span>{t.sceneOpenGuideBtn}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => updateImageGen({ enabled: !imageGen.enabled })}
                        className={`relative w-11 h-6 border border-white/25 transition-colors ${
                          imageGen.enabled ? 'theme-accent-bg' : 'bg-silk-850'
                        }`}
                      >
                        <div
                          className={`absolute top-1 left-1 w-4 h-4 transition-transform ${
                            imageGen.enabled
                              ? 'translate-x-5 bg-[var(--theme-on-accent)]'
                              : 'translate-x-0 bg-[#ededee]'
                          }`}
                        />
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-silk-400">{t.advancedSettingsHint}</p>

                  {imageGen.enabled && (
                    <div className="space-y-4 pt-3 border-t hairline-border">
                      {/* Likeness Mode Segmented Switcher */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-silk-300">
                            {language === 'ru' ? 'Способ сохранения внешности' : 'Character likeness mode'}
                          </span>
                          <SceneHelpButton
                            topic="modeSelect"
                            language={language}
                            onOpenGuide={() => setShowSceneGuide(true)}
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-silk-950 border hairline-border">
                          <button
                            type="button"
                            onClick={() => updateImageGen({ mode: 'reference' })}
                            className={`px-2.5 py-2 rounded-lg text-xs font-medium transition-colors text-center ${
                              imageGen.mode !== 'lora'
                                ? 'btn-primary'
                                : 'text-silk-400 hover:text-[#ededee]'
                            }`}
                          >
                            {t.sceneModeOptionA}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              updateImageGen({ mode: 'lora' });
                              loadLocalLoras();
                            }}
                            className={`px-2.5 py-2 rounded-lg text-xs font-medium transition-colors text-center ${
                              imageGen.mode === 'lora'
                                ? 'btn-primary'
                                : 'text-silk-400 hover:text-[#ededee]'
                            }`}
                          >
                            {t.sceneModeOptionB}
                          </button>
                        </div>
                        <p className="text-[11px] text-silk-400 leading-relaxed">
                          {imageGen.mode === 'lora' ? t.sceneModeOptionBDesc : t.sceneModeOptionADesc}
                        </p>
                      </div>

                      {/* Reference Photo Pack */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-medium text-silk-300">{t.refPhotosLabel}</span>
                            <SceneHelpButton
                              topic="refPhotos"
                              language={language}
                              onOpenGuide={() => setShowSceneGuide(true)}
                            />
                          </div>
                          <div className="flex items-center gap-1.5">
                            {isRasterImageDataUrl(avatar) && (imageGen.referenceImages || []).length < 4 && (
                              <button
                                type="button"
                                onClick={handleUseAvatarAsRef}
                                className="px-2.5 py-1.5 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-xs text-silk-200 font-medium flex items-center gap-1.5 transition-colors"
                              >
                                <Camera className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                                <span>{t.useAvatarAsRefBtn}</span>
                              </button>
                            )}
                            <label className="px-2.5 py-1.5 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-xs text-[#ededee] font-medium cursor-pointer flex items-center gap-1.5 transition-colors">
                              <Upload className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                              <span>{t.addRefPhotos}</span>
                              <input
                                type="file"
                                accept="image/*"
                                multiple
                                onChange={handleUploadRefPhotos}
                                className="hidden"
                              />
                            </label>
                          </div>
                        </div>

                        {isUploadingRefs && (
                          <ActivityProgressBar
                            compact
                            accent="violet"
                            language={language}
                            label={t.uploadingRefPhotosProgress}
                            startedAt={RefsStartedAt}
                          />
                        )}

                        {(imageGen.referenceImages || []).length > 0 && (
                          <div className="grid grid-cols-4 gap-2">
                            {(imageGen.referenceImages || []).map((src, idx) => (
                              <div key={idx} className="relative aspect-square rounded-lg overflow-hidden border hairline-border bg-silk-950">
                                <img src={src} alt="" className="w-full h-full object-cover" />
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateImageGen({
                                      referenceImages: (imageGen.referenceImages || []).filter((_, i) => i !== idx),
                                    })
                                  }
                                  className="absolute top-1 right-1 p-0.5 rounded-md bg-black/75 text-white hover:bg-rose-600"
                                >
                                  <X className="w-3 h-3" strokeWidth={1.6} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Visual Appearance & Style Hint */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-1.5">
                            <label className="text-xs font-medium text-silk-300">{t.appearancePromptLabel}</label>
                            <SceneHelpButton
                              topic="appearancePrompt"
                              language={language}
                              onOpenGuide={() => setShowSceneGuide(true)}
                            />
                          </div>
                          <button
                            type="button"
                            disabled={
                              describingPhoto ||
                              (!(imageGen.referenceImages || []).some((p) => isRasterImageDataUrl(p)) &&
                                !isRasterImageDataUrl(avatar))
                            }
                            onClick={handleAutoDescribeAppearance}
                            className="px-2.5 py-1 rounded-lg bg-silk-850 hover:bg-silk-800 disabled:opacity-40 border hairline-border text-xs text-silk-200 flex items-center gap-1.5"
                          >
                            <Eye className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                            <span>{describingPhoto ? t.describingAppearance : t.autoDescribeAppearance}</span>
                          </button>
                        </div>
                        {describingPhoto && (
                          <ActivityProgressBar
                            compact
                            accent="violet"
                            language={language}
                            label={t.visionExtractingProgress}
                            sublabel={visionChars > 0 ? t.visionStreamingSub.replace('{n}', String(visionChars)) : undefined}
                            startedAt={visionStartedAt}
                          />
                        )}
                        <textarea
                          rows={2}
                          value={imageGen.appearancePrompt || ''}
                          onChange={(e) => updateImageGen({ appearancePrompt: e.target.value })}
                          placeholder={t.appearancePromptPlaceholder}
                          className="w-full bg-silk-950 border hairline-border rounded-lg px-3 py-2 text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30 resize-none"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center gap-1.5">
                          <label className="text-xs font-medium text-silk-300">{t.styleHintLabel}</label>
                          <SceneHelpButton
                            topic="styleHint"
                            language={language}
                            onOpenGuide={() => setShowSceneGuide(true)}
                          />
                        </div>
                        <input
                          type="text"
                          value={imageGen.styleHint || ''}
                          onChange={(e) => updateImageGen({ styleHint: e.target.value })}
                          placeholder={t.styleHintPlaceholder}
                          className="w-full bg-silk-950 border hairline-border rounded-lg px-3 py-2 text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
                        />
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {([
                            [t.stylePresetPhoto, 'cinematic realistic photography, natural film grain, dramatic lighting'],
                            [t.stylePresetAnime, 'high-detail anime key visual illustration, crisp cel shading, expressive lighting'],
                            [t.stylePresetFantasy, 'atmospheric dark fantasy digital painting, rich textures, moody chiaroscuro'],
                            [t.stylePresetPainterly, 'soft semi-realistic painterly illustration, warm atmospheric brushwork'],
                            [t.stylePresetScifi, 'futuristic sci-fi cyberpunk illustration, atmospheric neon rim light, intricate tech details'],
                            [t.stylePresetAnthro, 'detailed anthropomorphic character illustration, expressive fur and species anatomy, vibrant lighting'],
                            [t.stylePresetComic, 'stylized graphic novel illustration, bold ink linework, dramatic cel-shaded lighting'],
                          ] as const).map(([label, presetVal]) => {
                            const isCurrent = (imageGen.styleHint || '').trim() === presetVal;
                            return (
                              <button
                                key={label}
                                type="button"
                                onClick={() => updateImageGen({ styleHint: isCurrent ? '' : presetVal })}
                                className={`px-2.5 py-1 rounded-lg text-[11px] border transition-colors ${
                                  isCurrent
                                    ? 'bg-silk-850 border-white/25 text-[#ededee]'
                                    : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee]'
                                }`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* LoRA Adapter Picker & Dataset Trainer */}
                      {imageGen.mode === 'lora' && (() => {
                        const selectedLoraItem = availableLoras.find((l) => l.filename === imageGen.loraName);
                        const hasArchMismatch = Boolean(
                          selectedLoraItem?.base_arch &&
                            activeHubImageModel?.family &&
                            !isLoraCompatibleWithModelFamily(selectedLoraItem.base_arch, activeHubImageModel.family)
                        );
                        const isTrainingActive =
                          loraTrainJob?.status === 'preparing' || loraTrainJob?.status === 'training';
                        const loraStageLabel = (() => {
                          const st = loraTrainJob?.stage || loraTrainJob?.status || '';
                          if (st === 'preparing_dataset' || st === 'preparing') return t.loraStageDataset;
                          if (st === 'loading_checkpoint') return t.loraStageLoad;
                          if (st === 'encoding_latents') return t.loraStageEncode;
                          if (st === 'saving_weights') return t.loraStageSave;
                          if (st === 'training_steps' || st === 'training') return t.loraStageSteps;
                          return t.loraTrainingProgress;
                        })();
                        const lastLoraLog =
                          loraTrainJob?.logs && loraTrainJob.logs.length > 0
                            ? loraTrainJob.logs[loraTrainJob.logs.length - 1]
                            : undefined;
                        const effLoraStartMs = loraTrainJob?.started_at
                          ? loraTrainJob.started_at * 1000
                          : loraTrainStartedAt;

                        return (
                          <div className="pt-3 border-t hairline-border space-y-3">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <label className="text-xs font-medium text-silk-300">{t.loraFileLabel}</label>
                                <SceneHelpButton
                                  topic="loraAdapter"
                                  language={language}
                                  onOpenGuide={() => setShowSceneGuide(true)}
                                />
                              </div>
                              <button
                                type="button"
                                disabled={isLoadingLoras}
                                onClick={() => loadLocalLoras()}
                                className="text-xs text-silk-400 hover:text-[#ededee] disabled:opacity-50 flex items-center gap-1"
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLoras ? 'animate-spin' : ''}`} strokeWidth={1.6} />
                                <span>{t.loraRefreshList}</span>
                              </button>
                            </div>
                            {isLoadingLoras && (
                              <ActivityProgressBar
                                compact
                                accent="slate"
                                language={language}
                                label={t.loadingLoraListProgress}
                                startedAt={lorasStartedAt}
                              />
                            )}
                            <AppSelect
                              value={imageGen.loraName || ''}
                              title={t.loraFileLabel}
                              placeholder={t.loraSelectPlaceholder}
                              searchPlaceholder={t.selectSearchPlaceholder}
                              emptyLabel={t.selectNoMatches}
                              options={[
                                { value: '', label: t.loraSelectPlaceholder },
                                ...availableLoras.map((l) => ({
                                  value: l.filename,
                                  label: l.filename,
                                  sublabel: [
                                    l.base_arch ? l.base_arch.toUpperCase() : '',
                                    l.trigger_word || '',
                                  ]
                                    .filter(Boolean)
                                    .join(' · '),
                                })),
                              ]}
                              onChange={(val) => {
                                const picked = availableLoras.find((l) => l.filename === val);
                                updateImageGen({
                                  loraName: val,
                                  loraTrigger: picked?.trigger_word || imageGen.loraTrigger || '',
                                });
                              }}
                            />
                            {hasArchMismatch && selectedLoraItem && activeHubImageModel && (() => {
                              const compatReady = readyHubModels.find((m) =>
                                isLoraCompatibleWithModelFamily(selectedLoraItem.base_arch, m.family)
                              );
                              return (
                                <div className="space-y-1.5 bg-silk-900 border border-white/25 rounded-lg px-3 py-2">
                                  <p className="text-[11px] text-[#ededee] leading-relaxed">
                                    {t.loraArchMismatchHint
                                      .replace('{lora}', selectedLoraItem.base_arch.toUpperCase())
                                      .replace('{model}', activeHubImageModel.family.toUpperCase())}
                                  </p>
                                  {compatReady && (
                                    <button
                                      type="button"
                                      disabled={switchingHubModel}
                                      onClick={async () => {
                                        setSwitchingHubModel(true);
                                        try {
                                          await selectLocalImageModel(settings?.localHubUrl, compatReady.filename);
                                          await loadLocalLoras(false);
                                        } catch (err: any) {
                                          alert(err?.message || 'Switch failed');
                                        } finally {
                                          setSwitchingHubModel(false);
                                        }
                                      }}
                                      className="px-2.5 py-1 rounded-lg bg-silk-850 hover:bg-silk-800 disabled:opacity-50 border border-white/30 text-xs font-medium text-[#ededee]"
                                    >
                                      {t.loraSwitchModelBtn.replace('{model}', compatReady.filename)}
                                    </button>
                                  )}
                                </div>
                              );
                            })()}

                            <div className="grid grid-cols-2 gap-3">
                              <div>
                                <div className="flex items-center justify-between gap-1 mb-1">
                                  <label className="text-[11px] text-silk-400">{t.loraTriggerLabel}</label>
                                  <SceneHelpButton
                                    topic="loraTrigger"
                                    language={language}
                                    onOpenGuide={() => setShowSceneGuide(true)}
                                  />
                                </div>
                                <input
                                  type="text"
                                  value={imageGen.loraTrigger || ''}
                                  onChange={(e) => updateImageGen({ loraTrigger: e.target.value })}
                                  placeholder="slx_char"
                                  className="w-full bg-silk-950 border hairline-border rounded-lg px-2.5 py-1.5 text-xs text-[#ededee]"
                                />
                              </div>
                              <div>
                                <div className="flex items-center justify-between gap-1 mb-1">
                                  <label className="text-[11px] text-silk-400 tabular-nums">
                                    {t.loraWeightLabel}: {(imageGen.loraWeight ?? 0.85).toFixed(2)}
                                  </label>
                                  <SceneHelpButton
                                    topic="loraStrength"
                                    language={language}
                                    onOpenGuide={() => setShowSceneGuide(true)}
                                  />
                                </div>
                                <input
                                  type="range"
                                  min="0.2"
                                  max="1.2"
                                  step="0.05"
                                  value={imageGen.loraWeight ?? 0.85}
                                  onChange={(e) => updateImageGen({ loraWeight: parseFloat(e.target.value) })}
                                  className="w-full accent-[var(--theme-accent)] mt-1.5"
                                />
                              </div>
                            </div>

                            {/* Train on Hub from uploaded refs */}
                            <div className="pt-2 border-t hairline-border space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] text-silk-400">{t.loraTrainBaseLabel}</span>
                                <SceneHelpButton
                                  topic="loraTrain"
                                  language={language}
                                  onOpenGuide={() => setShowSceneGuide(true)}
                                />
                              </div>
                              <AppSelect
                                disabled={trainableCheckpoints.length === 0}
                                value={trainableCheckpoints.length > 0 ? selectedTrainBaseModel : ''}
                                title={t.loraTrainBaseLabel}
                                placeholder={
                                  trainableCheckpoints.length > 0
                                    ? t.loraTrainBaseAuto
                                    : t.loraTrainNoSafetensorsOption
                                }
                                searchPlaceholder={t.selectSearchPlaceholder}
                                emptyLabel={t.selectNoMatches}
                                options={
                                  trainableCheckpoints.length > 0
                                    ? [
                                        { value: '', label: t.loraTrainBaseAuto },
                                        ...trainableCheckpoints.map((ck) => ({
                                          value: ck.filename,
                                          label: ck.filename,
                                          sublabel: `${ck.family.toUpperCase()}${ck.variant ? `/${ck.variant}` : ''}${ck.is_active ? ' · active' : ''}`,
                                        })),
                                      ]
                                    : [{ value: '', label: t.loraTrainNoSafetensorsOption }]
                                }
                                onChange={(val) => setSelectedTrainBaseModel(val)}
                              />
                              {(() => {
                                if (trainableCheckpoints.length > 0) {
                                  const chosenCkpt =
                                    trainableCheckpoints.find((ck) => ck.filename === selectedTrainBaseModel) ||
                                    trainableCheckpoints.find((ck) => ck.is_active) ||
                                    trainableCheckpoints[0];
                                  if (
                                    chosenCkpt &&
                                    activeHubImageModel?.family &&
                                    !isLoraCompatibleWithModelFamily(chosenCkpt.family, activeHubImageModel.family)
                                  ) {
                                    return (
                                      <p className="text-[11px] leading-relaxed text-[#ededee] bg-silk-900 border border-white/25 rounded-lg px-3 py-2">
                                        {t.loraTrainArchDiffHint
                                          .replace('{trainArch}', chosenCkpt.family.toUpperCase())
                                          .replace('{activeModel}', activeHubImageModel.filename)
                                          .replace(/\{activeArch\}/g, activeHubImageModel.family.toUpperCase())}
                                      </p>
                                    );
                                  }
                                  return null;
                                }
                                if (loraTrainerInfo && !isLoadingLoras) {
                                  const ggufNames = inferenceOnlyModels.map((m) => m.filename);
                                  const fallbackActive =
                                    activeHubImageModel && activeHubImageModel.filename.toLowerCase().endsWith('.gguf')
                                      ? [activeHubImageModel.filename]
                                      : [];
                                  const modelNames = ggufNames.length > 0 ? ggufNames : fallbackActive;
                                  return (
                                    <p className="text-[11px] leading-relaxed text-silk-300 bg-silk-950 border hairline-border rounded-lg px-3 py-2">
                                      {modelNames.length > 0
                                        ? t.loraTrainGgufOnlyHint.replace('{models}', modelNames.slice(0, 3).join(', '))
                                        : t.loraTrainEmptyModelsHint}
                                    </p>
                                  );
                                }
                                return null;
                              })()}
                              {isTrainingActive && (
                                <ActivityProgressBar
                                  accent="violet"
                                  language={language}
                                  label={loraStageLabel}
                                  sublabel={lastLoraLog}
                                  progress={loraTrainJob?.progress ?? null}
                                  stepInfo={
                                    loraTrainJob?.total_steps && loraTrainJob?.step
                                      ? { step: loraTrainJob.step, totalSteps: loraTrainJob.total_steps }
                                      : null
                                  }
                                  startedAt={effLoraStartMs}
                                />
                              )}
                              <button
                                type="button"
                                disabled={
                                  isTrainingActive ||
                                  (Boolean(loraTrainerInfo) && trainableCheckpoints.length === 0) ||
                                  (!(imageGen.referenceImages || []).some((p) => isRasterImageDataUrl(p)) &&
                                    !isRasterImageDataUrl(avatar))
                                }
                                onClick={handleTrainLoraOnHub}
                                className="w-full px-3 py-2 rounded-lg bg-silk-850 hover:bg-silk-800 disabled:opacity-45 border hairline-border text-xs font-medium text-[#ededee] flex items-center justify-center gap-1.5"
                              >
                                <Cpu className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                                <span className="tabular-nums">
                                  {isTrainingActive
                                    ? `${t.loraTrainingProgress} ${Math.round(loraTrainJob?.progress || 0)}%`
                                    : t.loraTrainDatasetBtn}
                                </span>
                              </button>
                              {loraTrainerInfo?.warning && (
                                <p className="text-[11px] text-silk-300 mt-1">
                                  {loraTrainerInfo.warning.includes('>= 6 GB VRAM')
                                    ? t.loraTrainWarnLowVram
                                    : loraTrainerInfo.warning}
                                </p>
                              )}
                              {loraTrainJob?.error && (
                                <p className="text-[11px] text-rose-400 mt-1">
                                  {loraTrainJob.error.includes('Compressed .gguf files are inference-only') ||
                                  loraTrainJob.error.includes('requires a full .safetensors/.ckpt base checkpoint')
                                    ? t.loraTrainErrNoCheckpoint
                                    : loraTrainJob.error.includes('LoRA trainer environment is not installed')
                                      ? t.loraTrainErrEnvMissing
                                      : loraTrainJob.error.includes('CPU-only PyTorch') || loraTrainJob.error.includes('CUDA GPU')
                                        ? t.loraTrainErrCudaMissing
                                        : loraTrainJob.error}
                                </p>
                              )}
                              {!loraTrainerInfo && !availableLoras.length && !isLoadingLoras && (
                                <p className="text-[11px] text-silk-500 mt-1">{t.loraTrainNoHub}</p>
                              )}
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* AI Generator Modal */}
      {showGeneratorModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 animate-fade-in">
          <div className="w-full max-w-sm max-h-[90vh] bg-silk-900 border hairline-border rounded-2xl flex flex-col overflow-hidden">
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b hairline-border">
              <div className="flex items-center gap-2">
                <Wand2 className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <h3 className="font-medium text-sm text-[#ededee]">{t.generatorTitle}</h3>
              </div>
              <button
                onClick={() => setShowGeneratorModal(false)}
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
                  onChange={handleConceptChange}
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
                        onClick={() => handleSelectMention(c.name)}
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
                        onClick={() => handleSelectMention(g.name)}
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
                  onChange={(e) => setGenDo(e.target.value)}
                  placeholder={t.generatorDoPlaceholder}
                  className="w-full px-3 py-2 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-silk-300 mb-1.5">{t.generatorDont}</label>
                <input
                  type="text"
                  value={genDont}
                  onChange={(e) => setGenDont(e.target.value)}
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
                        onClick={() => setGenPhotoRef('')}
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
                          r.onload = (ev) => setGenPhotoRef(ev.target?.result as string);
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
                onClick={() => setShowGeneratorModal(false)}
                type="button"
                className="px-3 py-1.5 text-xs text-silk-400 hover:text-[#ededee] rounded-lg"
              >
                {t.cancel}
              </button>
              <button
                onClick={handleRunAiGenerator}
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
      )}

      {/* Image Cropper Modal */}
      <ImageCropperModal
        isOpen={cropperOpen}
        imageSrc={cropperRawSrc}
        isAvatar={cropperIsAvatar}
        initialOffset={cropperIsAvatar ? avatarOffset : chatBackgroundOffset}
        language={language}
        onConfirm={(croppedUrl, offset) => {
          if (activeEmotionCropperId) {
            const next = emotions.map((em) =>
              em.id === activeEmotionCropperId ? { ...em, avatar: croppedUrl } : em
            );
            setEmotions(next);
            syncFormRef({ emotions: next });
            setActiveEmotionCropperId(null);
          } else if (cropperIsAvatar) {
            setAvatar(croppedUrl);
            setAvatarOffset(offset);
            syncFormRef({ avatar: croppedUrl, avatarOffset: offset });
          } else {
            setChatBackground(croppedUrl);
            setChatBackgroundOffset(offset);
            syncFormRef({ chatBackground: croppedUrl, chatBackgroundOffset: offset });
          }
        }}
        onClose={() => setCropperOpen(false)}
      />

      <SceneGuideModal
        isOpen={showSceneGuide}
        onClose={() => setShowSceneGuide(false)}
        language={language}
      />
    </div>
  );
};
