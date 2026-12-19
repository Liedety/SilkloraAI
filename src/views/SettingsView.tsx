import React, { useState, useEffect, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Key,
  Plus,
  Trash2,
  Check,
  RefreshCw,
  Palette,
  Eye,
  Type,
  Sliders,
  Edit2,
  X,
  Search,
  FileText,
  Download,
  Upload,
  RotateCcw,
  Cloud,
  Monitor,
  Wifi,
  Activity,
  Info,
  Shield,
  Scan,
  Camera,
  ChevronRight,
  ChevronDown,
  ArrowLeft,
  Cpu,
  Globe,
  HardDrive,
  ExternalLink,
  ArrowDownCircle,
  type LucideIcon,
} from 'lucide-react';
import { db, DEFAULT_THEME, APP_THEMES, getLocalizedTextStyle } from '../db';
import type {
  AiBackend,
  AiComponent,
  ApiKeyConfig,
  ApiProvider,
  AppSettings,
  GenerationPreset,
  Language,
  TextStylePreset,
  ThemeConfig,
} from '../types';
import { translations } from '../i18n';
import { ActivityProgressBar } from '../components/ActivityProgressBar';
import { AppSelect } from '../components/AppSelect';
import { appToast } from '../components/AppDialog';
import { StorageAndBackupPanel } from './settings/StorageAndBackupPanel';
import { AutoImageConsoleCard } from './settings/AutoImageConsoleCard';
import {
  fetchAvailableModels,
  fetchVisionModels,
  fetchImageModels,
  pingLocalServer,
  normalizeLocalServerUrl,
  parseHubConnectString,
  normalizeHubKey,
  AI_COMPONENTS,
  getComponentBackend,
  getComponentAiConfig,
  resolveSceneImageApiKey,
  RP_SAMPLER_PRESETS,
  resolveSamplerConfig,
  type ImageModelChoice,
  type RpSamplerPreset,
} from '../services/ai';
import { DEFAULT_CORE_SYSTEM_PROMPT } from '../services/promptBuilder';
import { ChatPreviewCard } from '../components/ChatPreviewCard';
import { fontStack } from '../utils/fonts';
import {
  applyThemeToDocument,
  normalizeThemeConfig,
  readCachedTheme,
  resolveActiveTheme,
  saveCachedTheme,
} from '../utils/themePersistence';
import { QrScannerModal } from '../components/QrScannerModal';
import {
  APP_VERSION,
  checkForAppUpdate,
  downloadAndInstallUpdate,
  isNativeAndroidUpdaterAvailable,
  type UpdateCheckResult,
  type UpdateDownloadProgress,
} from '../services/updater';

type SettingsCategory = 'connection' | 'models' | 'style' | 'appearance' | 'system';

interface SettingsViewProps {
  language: Language;
  onLanguageChange: (lang: Language) => void;
  onDirtyChange: (dirty: boolean, saveAction?: () => Promise<void>) => void;
  updateInfo?: UpdateCheckResult | null;
  onUpdateInfoChange?: (info: UpdateCheckResult) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  language,
  onLanguageChange,
  updateInfo: propUpdateInfo = null,
  onUpdateInfoChange,
}) => {
  const t = translations[language];

  // Queries
  const settings = useLiveQuery(() => db.settings.get('default'));
  const apiKeys = useLiveQuery(() => db.apiKeys.toArray()) || [];
  const textStyles = useLiveQuery(() => db.textStyles.toArray()) || [];

  // Native 5-category navigation (mobile drilldown + desktop 2-pane)
  const [activeCategory, setActiveCategory] = useState<SettingsCategory>('connection');
  const [mobileInCategory, setMobileInCategory] = useState(false);

  // Collapsible expert disclosures
  const [showRouting, setShowRouting] = useState(false);
  const [showSamplers, setShowSamplers] = useState(false);
  const [showSystemPrompt, setShowSystemPrompt] = useState(false);
  const [showCustomPalette, setShowCustomPalette] = useState(false);

  // Local update state mirror
  const [localUpdateInfo, setLocalUpdateInfo] = useState<UpdateCheckResult | null>(propUpdateInfo);
  const effectiveUpdateInfo = propUpdateInfo || localUpdateInfo;
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<UpdateDownloadProgress | null>(null);
  const [isDownloadingApk, setIsDownloadingApk] = useState(false);
  const [updateActionNote, setUpdateActionNote] = useState<string | null>(null);

  useEffect(() => {
    if (propUpdateInfo) {
      setLocalUpdateInfo(propUpdateInfo);
    }
  }, [propUpdateInfo]);

  const setComponentBackend = async (component: AiComponent, backend: AiBackend) => {
    await db.settings.update('default', { aiRouting: { ...(settings?.aiRouting || {}), [component]: backend } });
  };
  const setAllComponentsBackend = async (backend: AiBackend) => {
    const nextRouting: Partial<Record<AiComponent, AiBackend>> = {};
    for (const c of AI_COMPONENTS) nextRouting[c] = backend;
    await db.settings.update('default', { aiRouting: nextRouting });
  };
  const hasActiveCloudKey = apiKeys.some((k) => k.isActive && k.key.trim().length > 0);

  // Local AI Hub State
  const aiEngineMode = settings?.aiEngineMode || 'cloud';
  const [localServerUrl, setLocalServerUrl] = useState(
    settings?.localHubUrl || 'http://192.168.1.55:8080/v1'
  );
  const [localHubKeyInput, setLocalHubKeyInput] = useState(settings?.localHubKey || '');
  const [isPinging, setIsPinging] = useState(false);
  const [pingResult, setPingResult] = useState<{
    ok: boolean;
    pingMs: number;
    activeModel?: string;
    authRequired?: boolean;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (settings?.localHubUrl) {
      setLocalServerUrl(settings.localHubUrl);
    }
  }, [settings?.localHubUrl]);

  useEffect(() => {
    setLocalHubKeyInput(settings?.localHubKey || '');
  }, [settings?.localHubKey]);

  const handleSetAiEngineMode = async (mode: 'cloud' | 'local') => {
    await db.settings.update('default', { aiEngineMode: mode });
  };

  const handleUpdateLocalServerUrl = async (val: string) => {
    const parsed = parseHubConnectString(val);
    if (parsed.key && /[?&]key=/i.test(val)) {
      setLocalServerUrl(parsed.baseUrl);
      setLocalHubKeyInput(parsed.key);
      await db.settings.update('default', { localHubUrl: parsed.baseUrl, localHubKey: parsed.key });
      return;
    }
    setLocalServerUrl(val);
    await db.settings.update('default', { localHubUrl: val });
  };

  const handleUpdateLocalHubKey = async (val: string) => {
    setLocalHubKeyInput(val);
    await db.settings.update('default', { localHubKey: normalizeHubKey(val) });
  };

  const handlePingServer = async () => {
    setIsPinging(true);
    setPingResult(null);
    try {
      const res = await pingLocalServer(localServerUrl, localHubKeyInput);
      setPingResult(res);
      if (res.ok) {
        const parsed = parseHubConnectString(localServerUrl);
        const normalized = parsed.baseUrl;
        const cleanKey = normalizeHubKey(localHubKeyInput || parsed.key);
        if (normalized !== localServerUrl || (cleanKey && cleanKey !== settings?.localHubKey)) {
          setLocalServerUrl(normalized);
          if (cleanKey) setLocalHubKeyInput(cleanKey);
          await db.settings.update('default', {
            localHubUrl: normalized,
            ...(cleanKey ? { localHubKey: cleanKey } : {}),
          });
        }
      }
    } catch (err: any) {
      setPingResult({
        ok: false,
        pingMs: 0,
        error: err.message || 'Error',
      });
    } finally {
      setIsPinging(false);
    }
  };

  const [showQrScanner, setShowQrScanner] = useState(false);

  const handleQrScanSuccess = async (scannedUrl: string) => {
    const parsed = parseHubConnectString(scannedUrl);
    const normalized = parsed.baseUrl;
    const effectiveKey = parsed.key || normalizeHubKey(localHubKeyInput);
    setLocalServerUrl(normalized);
    if (parsed.key) {
      setLocalHubKeyInput(parsed.key);
    }
    await db.settings.update('default', {
      localHubUrl: normalized,
      ...(parsed.key ? { localHubKey: parsed.key } : {}),
    });
    setIsPinging(true);
    setPingResult(null);
    try {
      const res = await pingLocalServer(normalized, effectiveKey);
      setPingResult(res);
    } catch (err: any) {
      setPingResult({
        ok: false,
        pingMs: 0,
        error: err.message || 'Error',
      });
    } finally {
      setIsPinging(false);
    }
  };

  // API Key Form State
  const [showAddKey, setShowAddKey] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [keyProvider, setKeyProvider] = useState<ApiProvider>('openrouter');
  const [keyValue, setKeyValue] = useState('');
  const [keyBaseUrl, setKeyBaseUrl] = useState('');

  // Text Model Selector State
  const [modelFilter, setModelFilter] = useState<'all' | 'free' | 'paid'>('all');
  const [textModelSearch, setTextModelSearch] = useState('');
  const [customModelInput, setCustomModelInput] = useState('');
  const [availableModels, setAvailableModels] = useState<
    Array<{ id: string; name: string; pricing?: { prompt: number } }>
  >([]);
  const [isLoadingModels, setIsLoadingModels] = useState(false);

  // Vision Model Selector State
  const [visionModelSearch, setVisionModelSearch] = useState('');
  const [visionModelFilter, setVisionModelFilter] = useState<'all' | 'free' | 'paid'>('all');
  const [availableVisionModels, setAvailableVisionModels] = useState<
    Array<{ id: string; name: string; pricing?: { prompt: number } }>
  >([]);
  const [isLoadingVisionModels, setIsLoadingVisionModels] = useState(false);
  const [customVisionInput, setCustomVisionInput] = useState('');

  // Scene Image Model Selector State
  const [imageModelsList, setImageModelsList] = useState<ImageModelChoice[]>([]);
  const [isLoadingImageModels, setIsLoadingImageModels] = useState(false);
  const [customSceneImageInput, setCustomSceneImageInput] = useState('');

  // Text Style Modal State
  const [showStyleModal, setShowStyleModal] = useState(false);
  const [editingStyleId, setEditingStyleId] = useState<string | null>(null);
  const [styleName, setStyleName] = useState('');
  const [styleDesc, setStyleDesc] = useState('');
  const [styleInstruction, setStyleInstruction] = useState('');

  // System Prompt Customization State
  const [customPrompt, setCustomPrompt] = useState(settings?.customSystemPrompt ?? '');
  const [promptFeedback, setPromptFeedback] = useState<string | null>(null);
  const promptFileInputRef = useRef<HTMLInputElement | null>(null);

  // Backup feedback
  const [backupStatus, setBackupStatus] = useState<string | null>(null);

  useEffect(() => {
    if (settings) {
      setCustomPrompt(settings.customSystemPrompt || '');
    }
  }, [settings?.customSystemPrompt]);

  const handleDownloadPrompt = () => {
    const content = customPrompt || DEFAULT_CORE_SYSTEM_PROMPT;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'silklora-system-prompt.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setPromptFeedback(language === 'ru' ? 'Файл silklora-system-prompt.txt скачан' : 'silklora-system-prompt.txt downloaded');
    setTimeout(() => setPromptFeedback(null), 2500);
  };

  const handleUploadPromptFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 1024 * 1024) {
      appToast(language === 'ru' ? 'Файл слишком большой (максимум 1 МБ)' : 'File is too large (maximum 1 MB)', 'info');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => {
      setPromptFeedback(language === 'ru' ? 'Ошибка чтения файла' : 'Failed to read file');
      setTimeout(() => setPromptFeedback(null), 2500);
    };
    reader.onload = async (ev) => {
      const text = ev.target?.result;
      if (typeof text === 'string' && text.trim()) {
        let contentToUse = text;
        try {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object') {
            if (typeof parsed.customSystemPrompt === 'string') {
              contentToUse = parsed.customSystemPrompt;
            } else if (typeof parsed.prompt === 'string') {
              contentToUse = parsed.prompt;
            }
          }
        } catch {
          // Plain text format
        }

        setCustomPrompt(contentToUse);
        await db.settings.update('default', {
          customSystemPrompt: contentToUse,
          customSystemPromptMode: 'override',
        });
        setPromptFeedback(language === 'ru' ? 'Шаблон .txt загружен' : 'Custom .txt prompt loaded');
        setTimeout(() => setPromptFeedback(null), 2500);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleResetPromptToDefault = async () => {
    setCustomPrompt('');
    await db.settings.update('default', {
      customSystemPrompt: '',
      customSystemPromptMode: 'augment',
    });
    setPromptFeedback(t.promptResetSuccess);
    setTimeout(() => setPromptFeedback(null), 2500);
  };

  // Theme settings local state (backed by synchronous localStorage mirror)
  const currentTheme = resolveActiveTheme({
    dbTheme: settings?.theme,
    cachedTheme: readCachedTheme(undefined, DEFAULT_THEME),
    fallback: DEFAULT_THEME,
  });
  const themeWriteChainRef = useRef<Promise<void>>(Promise.resolve());

  const writeTheme = async (build: (stored: ThemeConfig) => ThemeConfig) => {
    const run = themeWriteChainRef.current.then(async () => {
      await db.transaction('rw', db.settings, async () => {
        const row = await db.settings.get('default');
        const baseStored = normalizeThemeConfig(row?.theme || readCachedTheme(undefined, DEFAULT_THEME), DEFAULT_THEME);
        const nextTheme = normalizeThemeConfig(build(baseStored), DEFAULT_THEME);
        saveCachedTheme(nextTheme, undefined, DEFAULT_THEME);
        applyThemeToDocument(nextTheme);
        if (row) {
          await db.settings.update('default', { theme: nextTheme });
        }
      });
    });
    themeWriteChainRef.current = run.catch(() => {});
    await run;
  };

  const handleUpdateTheme = async (updates: Partial<ThemeConfig>, markCustomColor = false) => {
    await writeTheme((stored) => ({
      ...stored,
      ...updates,
      ...(markCustomColor ? { id: 'custom', name: 'Custom' } : {}),
    }));
  };

  const handleSelectAppTheme = async (themePreset: ThemeConfig) => {
    await writeTheme((stored) => ({
      ...themePreset,
      fontSize: stored.fontSize,
      fontFamily: stored.fontFamily,
      usePixelUiFont: stored.usePixelUiFont,
      lineHeight: stored.lineHeight,
    }));
  };

  const handleResetThemeToDefault = async () => {
    await writeTheme(() => ({ ...DEFAULT_THEME }));
    setShowCustomPalette(false);
  };

  // API Key actions
  const handleSaveApiKey = async () => {
    if (!keyValue.trim()) return;
    const isFirst = apiKeys.length === 0;
    const newConfig: ApiKeyConfig = {
      id: 'key-' + Math.random().toString(36).substring(2, 9),
      name: keyName.trim() || `${keyProvider.toUpperCase()} Key`,
      provider: keyProvider,
      key: keyValue.trim(),
      baseUrl: keyBaseUrl.trim() || undefined,
      isActive: isFirst,
    };
    await db.apiKeys.put(newConfig);
    setKeyName('');
    setKeyValue('');
    setKeyBaseUrl('');
    setShowAddKey(false);
  };

  const handleSetActiveKey = async (id: string) => {
    for (const k of apiKeys) {
      await db.apiKeys.update(k.id, { isActive: k.id === id });
    }
  };

  const handleDeleteKey = async (id: string) => {
    await db.apiKeys.delete(id);
  };

  // Fetch Models
  const handleRefreshModels = async () => {
    const activeKey = apiKeys.find((k) => k.isActive);
    if (!activeKey) {
      appToast(t.activateKeyFirst, 'info');
      return;
    }
    setIsLoadingModels(true);
    try {
      const list = await fetchAvailableModels(activeKey);
      setAvailableModels(list);
    } catch (err: any) {
      appToast(`${t.failedLoadModels}: ${err.message}`, 'error');
    } finally {
      setIsLoadingModels(false);
    }
  };

  const handleSelectTextModel = async (modelId: string) => {
    await db.settings.update('default', { textModel: modelId });
  };

  const handleSelectVisionModel = async (modelId: string) => {
    await db.settings.update('default', { visionModel: modelId });
  };

  const handleRefreshVisionModels = async () => {
    const activeKey = apiKeys.find((k) => k.isActive);
    if (!activeKey) {
      appToast(t.activateKeyFirst, 'info');
      return;
    }
    setIsLoadingVisionModels(true);
    try {
      const list = await fetchVisionModels(activeKey);
      setAvailableVisionModels(list);
    } catch (err: any) {
      appToast(`${t.failedLoadVisionModels}: ${err.message}`, 'error');
    } finally {
      setIsLoadingVisionModels(false);
    }
  };

  const textUsesCloud = (
    ['chat', 'ghostwriter', 'memory', 'summary', 'characterGen', 'groupGen', 'sceneAnalysis'] as AiComponent[]
  ).some((c) => getComponentBackend(settings, c) === 'cloud');
  const visionUsesCloud = getComponentBackend(settings, 'vision') === 'cloud';
  const sceneImageIsLocal = getComponentBackend(settings, 'sceneImage') === 'local';

  const sceneImageApiKey = resolveSceneImageApiKey(settings, apiKeys.find((k) => k.isActive), apiKeys);

  const handleRefreshImageModels = async () => {
    if (sceneImageIsLocal) return;
    if (!sceneImageApiKey) {
      appToast(t.activateKeyFirst, 'info');
      return;
    }
    setIsLoadingImageModels(true);
    try {
      const list = await fetchImageModels({
        apiKeyConfig: sceneImageApiKey,
        isLocal: false,
      });
      setImageModelsList(list);
    } catch (err: any) {
      appToast(`${t.failedLoadModels}: ${err.message}`, 'error');
    } finally {
      setIsLoadingImageModels(false);
    }
  };

  useEffect(() => {
    if (activeCategory !== 'models' || sceneImageIsLocal) {
      setImageModelsList([]);
      return;
    }
    fetchImageModels({
      apiKeyConfig: sceneImageApiKey,
      isLocal: false,
    })
      .then((list) => setImageModelsList(list))
      .catch(() => {});
  }, [activeCategory, sceneImageIsLocal, sceneImageApiKey?.id, sceneImageApiKey?.provider, sceneImageApiKey?.key]);

  // Text Style Actions
  const handleOpenCreateStyle = () => {
    setEditingStyleId(null);
    setStyleName('');
    setStyleDesc('');
    setStyleInstruction('');
    setShowStyleModal(true);
  };

  const handleOpenEditStyle = (st: TextStylePreset) => {
    setEditingStyleId(st.id);
    setStyleName(st.name);
    setStyleDesc(st.description);
    setStyleInstruction(st.instruction);
    setShowStyleModal(true);
  };

  const handleSaveStyle = async () => {
    if (!styleName.trim() || !styleInstruction.trim()) return;
    const styleData: TextStylePreset = {
      id: editingStyleId || 'style-' + Math.random().toString(36).substring(2, 9),
      name: styleName.trim(),
      description: styleDesc.trim(),
      instruction: styleInstruction.trim(),
      isCustom: true,
    };
    await db.textStyles.put(styleData);
    setShowStyleModal(false);
  };

  const handleDeleteStyle = async (id: string) => {
    await db.textStyles.delete(id);
    if (settings?.textStyleId === id) {
      await db.settings.update('default', { textStyleId: 'immersive' });
    }
  };

  // GitHub Updates handlers
  const handleCheckUpdates = async () => {
    setIsCheckingUpdates(true);
    setUpdateActionNote(null);
    try {
      const res = await checkForAppUpdate({ force: true });
      setLocalUpdateInfo(res);
      onUpdateInfoChange?.(res);
      if (!res.error) {
        await db.settings.update('default', { lastUpdateCheckAt: res.checkedAt }).catch(() => {});
      }
    } finally {
      setIsCheckingUpdates(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!effectiveUpdateInfo?.apkUrl) return;
    setIsDownloadingApk(true);
    setUpdateActionNote(null);
    setDownloadProgress({
      stage: 'downloading',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: effectiveUpdateInfo.apkSize || 0,
    });
    try {
      const res = await downloadAndInstallUpdate(
        effectiveUpdateInfo.apkUrl,
        effectiveUpdateInfo.apkName || 'silklora-ai.apk',
        (ev) => setDownloadProgress(ev)
      );
      if (res.status === 'permission_required') {
        setUpdateActionNote(t.updatesPermissionNeeded);
      } else if (res.status === 'error' && res.message) {
        setUpdateActionNote(res.message);
      }
    } finally {
      setIsDownloadingApk(false);
    }
  };

  // Backup Export / Import handlers
  const handleExportBackup = async () => {
    const [characters, folders, groups, chats, messages, memoryNodes, memoryEdges, styles] = await Promise.all([
      db.characters.toArray(),
      db.folders.toArray(),
      db.groups.toArray(),
      db.chats.toArray(),
      db.messages.toArray(),
      db.memoryNodes.toArray(),
      db.memoryEdges.toArray(),
      db.textStyles.toArray(),
    ]);
    const payload = {
      app: 'SilkloraAI',
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      characters,
      folders,
      groups,
      chats,
      messages,
      memoryNodes,
      memoryEdges,
      textStyles: styles,
      settings: settings
        ? {
            language: settings.language,
            textStyleId: settings.textStyleId,
            theme: settings.theme,
            userName: settings.userName,
            customSystemPrompt: settings.customSystemPrompt,
            customSystemPromptMode: settings.customSystemPromptMode,
            sceneAspectRatio: settings.sceneAspectRatio,
          }
        : undefined,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `silklora-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setBackupStatus(language === 'ru' ? 'Резервная копия сохранена' : 'Backup exported');
    setTimeout(() => setBackupStatus(null), 2500);
  };

  const handleImportBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const parsed = JSON.parse(String(ev.target?.result || '{}'));
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.characters)) {
          throw new Error(language === 'ru' ? 'Неверный формат файла' : 'Invalid backup format');
        }
        await db.transaction(
          'rw',
          [db.characters, db.folders, db.groups, db.chats, db.messages, db.memoryNodes, db.memoryEdges, db.textStyles],
          async () => {
            if (Array.isArray(parsed.folders) && parsed.folders.length) await db.folders.bulkPut(parsed.folders);
            if (Array.isArray(parsed.characters) && parsed.characters.length) await db.characters.bulkPut(parsed.characters);
            if (Array.isArray(parsed.groups) && parsed.groups.length) await db.groups.bulkPut(parsed.groups);
            if (Array.isArray(parsed.chats) && parsed.chats.length) await db.chats.bulkPut(parsed.chats);
            if (Array.isArray(parsed.messages) && parsed.messages.length) await db.messages.bulkPut(parsed.messages);
            if (Array.isArray(parsed.memoryNodes) && parsed.memoryNodes.length) await db.memoryNodes.bulkPut(parsed.memoryNodes);
            if (Array.isArray(parsed.memoryEdges) && parsed.memoryEdges.length) await db.memoryEdges.bulkPut(parsed.memoryEdges);
            if (Array.isArray(parsed.textStyles) && parsed.textStyles.length) await db.textStyles.bulkPut(parsed.textStyles);
          }
        );
        setBackupStatus(language === 'ru' ? 'Данные восстановлены' : 'Backup restored');
        setTimeout(() => setBackupStatus(null), 2500);
      } catch (err: any) {
        appToast(err?.message || 'Restore failed', 'error');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Filter text models
  const rawTextModels = (availableModels.length > 0 ? availableModels : [
    { id: 'deepseek/deepseek-chat', name: 'DeepSeek V3 (Uncensored & Fast)', pricing: { prompt: 0.0001 } },
    { id: 'deepseek/deepseek-r1', name: 'DeepSeek R1 (Reasoning)', pricing: { prompt: 0.0005 } },
    { id: 'anthropic/claude-3.5-sonnet', name: 'Claude 3.5 Sonnet', pricing: { prompt: 0.003 } },
    { id: 'openai/gpt-4o', name: 'GPT-4o (Vision & Fast)', pricing: { prompt: 0.0025 } },
    { id: 'openai/gpt-4o-mini', name: 'GPT-4o Mini', pricing: { prompt: 0 } },
    { id: 'google/gemini-2.0-flash-exp:free', name: 'Gemini 2.0 Flash (Free)', pricing: { prompt: 0 } },
    { id: 'meta-llama/llama-3.3-70b-instruct', name: 'Llama 3.3 70B', pricing: { prompt: 0.0002 } },
    { id: 'nousresearch/hermes-3-llama-3.1-405b', name: 'Hermes 3 405B (Uncensored)', pricing: { prompt: 0.001 } },
  ]);

  const filteredTextModels = rawTextModels.filter((m) => {
    if (modelFilter === 'free' && (m.pricing?.prompt || 0) > 0) return false;
    if (modelFilter === 'paid' && (m.pricing?.prompt || 0) === 0) return false;
    if (textModelSearch.trim()) {
      const q = textModelSearch.toLowerCase();
      return m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q);
    }
    return true;
  });

  // Filter vision models
  const rawVisionModels = (availableVisionModels.length > 0 ? availableVisionModels : [
    { id: 'google/gemini-2.0-flash-exp:free', name: 'Gemini 2.0 Flash Vision (Free)', pricing: { prompt: 0 } },
    { id: 'google/gemini-flash-1.5', name: 'Gemini 1.5 Flash (Fast Multimodal)', pricing: { prompt: 0.0001 } },
    { id: 'google/gemini-pro-1.5', name: 'Gemini 1.5 Pro (Deep Multimodal)', pricing: { prompt: 0.00125 } },
    { id: 'openai/gpt-4o-mini', name: 'GPT-4o Mini Vision (Budget)', pricing: { prompt: 0.00015 } },
    { id: 'openai/gpt-4o', name: 'GPT-4o (High Detail Vision)', pricing: { prompt: 0.0025 } },
    { id: 'anthropic/claude-3.5-sonnet', name: 'Claude 3.5 Sonnet (Vision)', pricing: { prompt: 0.003 } },
    { id: 'qwen/qwen-2-vl-72b-instruct', name: 'Qwen 2 VL 72B (Open Weights)', pricing: { prompt: 0.0004 } },
    { id: 'meta-llama/llama-3.2-11b-vision-instruct', name: 'Llama 3.2 11B Vision (Free/Budget)', pricing: { prompt: 0 } },
  ]);

  const filteredVisionModels = rawVisionModels.filter((m) => {
    if (visionModelFilter === 'free' && (m.pricing?.prompt || 0) > 0) return false;
    if (visionModelFilter === 'paid' && (m.pricing?.prompt || 0) === 0) return false;
    if (visionModelSearch.trim()) {
      const q = visionModelSearch.toLowerCase();
      return m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q);
    }
    return true;
  });

  const routingItems: Array<[AiComponent, string, string]> = [
    ['chat', t.routingChat, t.routingChatDesc],
    ['ghostwriter', t.routingGhost, t.routingGhostDesc],
    ['memory', t.routingMemory, t.routingMemoryDesc],
    ['summary', t.routingSummary, t.routingSummaryDesc],
    ['characterGen', t.routingCharGen, t.routingCharGenDesc],
    ['groupGen', t.routingGroupGen, t.routingGroupGenDesc],
    ['vision', t.routingVision, t.routingVisionDesc],
    ['sceneAnalysis', t.routingSceneAnalysis, t.routingSceneAnalysisDesc],
    ['sceneImage', t.routingSceneImage, t.routingSceneImageDesc],
  ];

  const resolveRoutingModelLabel = (id: AiComponent, current: AiBackend): string => {
    if (current === 'local') {
      if (id === 'sceneImage') return `${t.routingLocal}: sd-server`;
      if (id === 'vision') return `${t.routingLocal}: mmproj`;
      return `${t.routingLocal}: ${pingResult?.activeModel || (language === 'ru' ? 'активная модель' : 'active model')}`;
    }
    const activeKey = apiKeys.find((k) => k.isActive);
    const keyForComp = id === 'sceneImage' ? sceneImageApiKey : activeKey;
    const cfg = getComponentAiConfig(settings, keyForComp, id);
    const providerTag = keyForComp?.name || keyForComp?.provider || '';
    const modelName = cfg.textModel || '';
    return providerTag ? `${t.routingCloud} (${providerTag}): ${modelName}` : `${t.routingCloud}: ${modelName}`;
  };

  const renderRoutingBody = () => {
    const backends = AI_COMPONENTS.map((c) => getComponentBackend(settings, c));
    const usesCloud = backends.includes('cloud');
    const usesLocal = backends.includes('local');
    const allCloud = backends.every((b) => b === 'cloud');
    const allLocal = backends.every((b) => b === 'local');
    return (
      <div className="space-y-3 pt-3 border-t hairline-border">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-silk-400 leading-relaxed flex-1 min-w-[180px]">{t.routingDesc}</p>
          <div className="flex shrink-0 rounded-lg border hairline-border overflow-hidden text-[11px] bg-silk-950">
            <button
              type="button"
              onClick={() => setAllComponentsBackend('cloud')}
              className={`px-2.5 py-1.5 font-medium transition-colors ${
                allCloud ? 'btn-primary' : 'text-silk-300 hover:text-[#ededee]'
              }`}
            >
              {t.routingAllCloud}
            </button>
            <button
              type="button"
              onClick={() => setAllComponentsBackend('local')}
              className={`px-2.5 py-1.5 font-medium transition-colors ${
                allLocal ? 'btn-primary' : 'text-silk-300 hover:text-[#ededee]'
              }`}
            >
              {t.routingAllLocal}
            </button>
          </div>
        </div>
        <div className="divide-y hairline-border">
          {routingItems.map(([id, label, desc]) => {
            const current = getComponentBackend(settings, id);
            const activeLabel = resolveRoutingModelLabel(id, current);
            return (
              <div key={id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[#ededee]">{label}</div>
                  <div className="text-[11px] text-silk-400 leading-snug">{desc}</div>
                  <div className="text-[10px] font-mono text-silk-500 mt-0.5 break-all">
                    {activeLabel}
                  </div>
                </div>
                <div className="flex shrink-0 rounded-lg border hairline-border overflow-hidden text-xs bg-silk-950">
                  {(['cloud', 'local'] as AiBackend[]).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setComponentBackend(id, b)}
                      className={`px-2.5 py-1 font-medium transition-colors ${
                        current === b ? 'btn-primary' : 'text-silk-400 hover:text-[#ededee]'
                      }`}
                    >
                      {b === 'cloud' ? t.routingCloud : t.routingLocal}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        {usesCloud && !hasActiveCloudKey && (
          <div className="p-3 rounded-xl bg-silk-900 border border-white/25 text-xs text-silk-300">{t.routingNoCloud}</div>
        )}
        {usesLocal && aiEngineMode !== 'local' && !settings?.localHubUrl && (
          <div className="p-3 rounded-xl bg-silk-900 border border-white/25 text-xs text-silk-300">{t.routingNoLocal}</div>
        )}
      </div>
    );
  };

  // Summary helpers for the 5-row Settings Index
  const getThemeLabel = (preset: (typeof APP_THEMES)[number]) =>
    language === 'ru' ? preset.name : preset.theme.name;
  const activeStyleObj = textStyles.find((s) => s.id === (settings?.textStyleId || 'immersive'));
  const activeStyleLabel = activeStyleObj ? getLocalizedTextStyle(activeStyleObj, language).name : '';
  const activeThemeObj = APP_THEMES.find((p) => p.id === currentTheme.id);
  const activeThemeLabel = activeThemeObj
    ? getThemeLabel(activeThemeObj)
    : currentTheme.id === 'custom'
      ? t.customColorsToggle
      : currentTheme.name;

  const categories: Array<{
    id: SettingsCategory;
    title: string;
    desc: string;
    summary: string;
    icon: LucideIcon;
    badge?: string;
  }> = [
    {
      id: 'connection',
      title: t.settingsCatConnection,
      desc: t.settingsDescConnection,
      summary: aiEngineMode === 'local' ? `Local Hub (${localServerUrl.replace(/^https?:\/\//, '').replace(/\/v1$/, '')})` : t.aiModeCloud,
      icon: Wifi,
    },
    {
      id: 'models',
      title: t.settingsCatModels,
      desc: t.settingsDescModels,
      summary: textUsesCloud ? settings?.textModel || 'deepseek-chat' : 'Local Hub',
      icon: Cpu,
    },
    {
      id: 'style',
      title: t.settingsCatStyle,
      desc: t.settingsDescStyle,
      summary: activeStyleLabel || t.settingsCatStyle,
      icon: Type,
    },
    {
      id: 'appearance',
      title: t.settingsCatLook,
      desc: t.settingsDescLook,
      summary: activeThemeLabel,
      icon: Palette,
    },
    {
      id: 'system',
      title: t.settingsCatSystem,
      desc: t.settingsDescSystem,
      summary: `v${APP_VERSION} · ${language.toUpperCase()}`,
      icon: HardDrive,
      badge: effectiveUpdateInfo?.hasUpdate ? t.updatesBadgeNew : undefined,
    },
  ];

  const activeCategoryMeta = categories.find((c) => c.id === activeCategory) || categories[0];

  const handleSelectCategory = (id: SettingsCategory) => {
    setActiveCategory(id);
    setMobileInCategory(true);
  };

  const renderCategoryContent = () => {
    if (activeCategory === 'connection') {
      return (
        <div className="space-y-4">
          {/* AI Engine Mode Switcher */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                <Monitor className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <span>{t.sectionAiEngineMode}</span>
              </div>
              <span className="text-xs font-mono px-2 py-0.5 rounded bg-silk-850 border hairline-border text-silk-300">
                {aiEngineMode === 'local' ? 'Local Hub' : 'Cloud'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleSetAiEngineMode('cloud')}
                className={`py-2.5 px-3 rounded-lg text-xs font-medium border flex items-center justify-center gap-2 transition-colors ${
                  aiEngineMode === 'cloud'
                    ? 'bg-silk-850 border-white/25 text-[#ededee]'
                    : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee]'
                }`}
              >
                <Cloud className="w-4 h-4" strokeWidth={1.6} />
                <span>{t.aiModeCloud}</span>
              </button>
              <button
                type="button"
                onClick={() => handleSetAiEngineMode('local')}
                className={`py-2.5 px-3 rounded-lg text-xs font-medium border flex items-center justify-center gap-2 transition-colors ${
                  aiEngineMode === 'local'
                    ? 'bg-silk-850 border-white/25 text-[#ededee]'
                    : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee]'
                }`}
              >
                <Monitor className="w-4 h-4" strokeWidth={1.6} />
                <span>{t.aiModeLocal}</span>
              </button>
            </div>
          </div>

          {aiEngineMode === 'local' ? (
            <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-4">
              <div>
                <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                  <Wifi className="w-4 h-4 theme-accent-text shrink-0" strokeWidth={1.6} />
                  <span>{t.localHubTitle}</span>
                </div>
                <p className="text-xs text-silk-400 leading-relaxed mt-1">{t.localHubDesc}</p>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-silk-300">
                    {t.localServerUrlLabel}
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowQrScanner(true)}
                    className="flex items-center gap-1.5 px-2.5 py-1 bg-silk-850 hover:bg-silk-800 border hairline-border text-[#ededee] rounded-lg text-xs font-medium transition-colors"
                  >
                    <Scan className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                    <span>{t.scanQrCode}</span>
                  </button>
                </div>

                <input
                  type="text"
                  value={localServerUrl}
                  onChange={(e) => handleUpdateLocalServerUrl(e.target.value)}
                  placeholder={t.localServerUrlPlaceholder}
                  className="w-full px-3.5 py-2.5 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] font-mono placeholder-silk-500 focus:outline-none focus:border-white/30"
                />

                <div>
                  <label className="block text-xs font-medium text-silk-300 mb-1">
                    {t.localHubKeyLabel}
                  </label>
                  <input
                    type="text"
                    value={localHubKeyInput}
                    onChange={(e) => handleUpdateLocalHubKey(e.target.value)}
                    placeholder={t.localHubKeyPlaceholder}
                    autoCapitalize="characters"
                    spellCheck={false}
                    className="w-full px-3.5 py-2.5 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] font-mono tracking-wider uppercase placeholder-silk-500 focus:outline-none focus:border-white/30"
                  />
                  <p className="text-[11px] text-silk-500 mt-1 leading-snug">{t.localHubKeyHint}</p>
                </div>
                <button
                  type="button"
                  onClick={handlePingServer}
                  disabled={isPinging}
                  className="w-full py-2.5 px-4 btn-primary disabled:opacity-50 rounded-lg text-xs font-medium flex items-center justify-center gap-2 transition-colors"
                >
                  <Activity className={`w-4 h-4 ${isPinging ? 'animate-spin' : ''}`} strokeWidth={1.6} />
                  <span>{isPinging ? t.checkingConnection : t.checkConnection}</span>
                </button>
                {isPinging && (
                  <ActivityProgressBar
                    compact
                    accent="emerald"
                    language={language}
                    label={t.hubCheckingProgress}
                  />
                )}
              </div>

              {pingResult && (
                <div
                  className={`p-3 rounded-xl border transition-colors ${
                    pingResult.ok
                      ? 'bg-silk-950 border-white/25 text-[#ededee]'
                      : 'bg-rose-950/35 border-rose-700/50 text-rose-200'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <div
                      className={`w-2 h-2 mt-1.5 shrink-0 ${
                        pingResult.ok ? 'theme-accent-bg' : 'bg-rose-400'
                      }`}
                    />
                    <div className="flex-1 text-xs space-y-1">
                      <div className="font-medium flex items-center justify-between gap-2">
                        <span>
                          {pingResult.ok
                            ? t.connectionSuccess.replace('{ms}', String(pingResult.pingMs))
                            : t.connectionFailed}
                        </span>
                        {pingResult.ok && (
                          <span className="font-mono text-[11px] px-1.5 py-0.5 bg-silk-850 border border-white/20 text-[#ededee] tabular-nums">
                            {pingResult.pingMs} ms
                          </span>
                        )}
                      </div>
                      {pingResult.ok && pingResult.activeModel && (
                        <div className="text-xs theme-accent-text font-mono">
                          {t.activeModelPc.replace('{model}', pingResult.activeModel)}
                        </div>
                      )}
                      {!pingResult.ok && (
                        <p className="text-xs text-rose-300 leading-snug">
                          {pingResult.authRequired
                            ? t.localHubUnauthorizedHint
                            : t.connectionFailedHint.replace('{url}', localServerUrl)}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="p-3 rounded-xl bg-silk-950 border hairline-border text-xs text-silk-400 flex items-start gap-2">
                <Info className="w-4 h-4 text-silk-400 shrink-0 mt-0.5" strokeWidth={1.6} />
                <p className="leading-relaxed">{t.localModelManagedOnPc}</p>
              </div>

              <details className="rounded-xl bg-silk-950 border hairline-border p-3">
                <summary className="text-xs font-medium text-[#ededee] cursor-pointer flex items-center gap-2 select-none">
                  <Wifi className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                  <span>{t.wifiGuideTitle}</span>
                </summary>
                <div className="pt-3 mt-2 border-t hairline-border space-y-2 text-xs text-silk-400 leading-relaxed">
                  <div className="flex items-start gap-2">
                    <span className="font-mono text-silk-300 shrink-0 tabular-nums">1.</span>
                    <span>{t.wifiStep1}</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="font-mono text-silk-300 shrink-0 tabular-nums">2.</span>
                    <span>{t.wifiStep2}</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="font-mono text-silk-300 shrink-0 tabular-nums">3.</span>
                    <span>{t.wifiStep3}</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="font-mono text-silk-300 shrink-0 tabular-nums">4.</span>
                    <span>{t.wifiStep4}</span>
                  </div>
                  <div className="flex items-start gap-1.5 pt-2 border-t hairline-border text-[11px] text-silk-500">
                    <Shield className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.6} />
                    <span>{t.wifiFirewallTip}</span>
                  </div>
                </div>
              </details>
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                  <Key className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                  <span>{t.sectionApiKeys}</span>
                </div>
                <button
                  onClick={() => setShowAddKey(true)}
                  type="button"
                  className="flex items-center gap-1 px-2.5 py-1.5 bg-silk-850 hover:bg-silk-800 border hairline-border rounded-lg text-xs text-[#ededee] font-medium"
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={1.6} />
                  <span>{t.addApiKey}</span>
                </button>
              </div>

              <div className="space-y-2">
                {apiKeys.length === 0 ? (
                  <p className="text-xs text-silk-400 py-2">{t.noApiKeysPrompt}</p>
                ) : (
                  apiKeys.map((k) => (
                    <div
                      key={k.id}
                      className={`flex items-center justify-between p-3 rounded-xl border transition-colors ${
                        k.isActive
                          ? 'bg-silk-850 border-white/25'
                          : 'bg-silk-950 hairline-border'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-xs text-[#ededee] truncate">{k.name}</span>
                          <span className="text-[11px] px-1.5 py-0.5 rounded bg-silk-900 border hairline-border text-silk-400 font-mono">
                            {k.provider}
                          </span>
                          {k.isActive && (
                            <span className="text-[11px] px-1.5 py-0.5 theme-accent-bg text-[var(--theme-on-accent)] font-medium">
                              {t.activeKeyBadge}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] font-mono text-silk-500 mt-0.5">
                          {k.key ? `••••••••${k.key.slice(-4)}` : '(Empty)'}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {!k.isActive && (
                          <button
                            onClick={() => handleSetActiveKey(k.id)}
                            type="button"
                            className="p-1.5 text-silk-400 hover:text-[#ededee] rounded-lg hover:bg-silk-800"
                            title={t.setAsActive}
                          >
                            <Check className="w-4 h-4" strokeWidth={1.6} />
                          </button>
                        )}
                        <button
                          onClick={() => handleDeleteKey(k.id)}
                          type="button"
                          className="p-1.5 text-silk-400 hover:text-rose-400 rounded-lg hover:bg-silk-800"
                          title={t.deleteKey}
                        >
                          <Trash2 className="w-4 h-4" strokeWidth={1.6} />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {showAddKey && (
                <div className="p-3.5 rounded-xl bg-silk-950 border hairline-border space-y-3 mt-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#ededee]">{t.addApiKey}</span>
                    <button
                      onClick={() => setShowAddKey(false)}
                      className="text-silk-400 hover:text-[#ededee]"
                    >
                      <X className="w-4 h-4" strokeWidth={1.6} />
                    </button>
                  </div>

                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.apiKeyName}</label>
                    <input
                      type="text"
                      value={keyName}
                      onChange={(e) => setKeyName(e.target.value)}
                      placeholder="OpenRouter"
                      className="w-full px-3 py-1.5 bg-silk-900 border hairline-border rounded-lg text-xs text-[#ededee]"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.apiProvider}</label>
                    <AppSelect
                      value={keyProvider}
                      title={t.apiProvider}
                      searchPlaceholder={t.selectSearchPlaceholder}
                      emptyLabel={t.selectNoMatches}
                      options={[
                        { value: 'openrouter', label: 'OpenRouter' },
                        { value: 'openai', label: 'OpenAI' },
                        { value: 'anthropic', label: 'Anthropic (Claude)' },
                        { value: 'gemini', label: 'Google Gemini' },
                        { value: 'groq', label: 'Groq' },
                        { value: 'deepseek', label: 'DeepSeek' },
                        { value: 'custom', label: 'Custom (Local / vLLM / Ollama)' },
                      ]}
                      onChange={(val) => setKeyProvider(val as ApiProvider)}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.apiKeyValue}</label>
                    <input
                      type="password"
                      value={keyValue}
                      onChange={(e) => setKeyValue(e.target.value)}
                      placeholder="sk-..."
                      className="w-full px-3 py-1.5 bg-silk-900 border hairline-border rounded-lg text-xs text-[#ededee] font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] text-silk-400 mb-1">{t.baseUrlOptional}</label>
                    <input
                      type="text"
                      value={keyBaseUrl}
                      onChange={(e) => setKeyBaseUrl(e.target.value)}
                      placeholder="http://localhost:11434/v1"
                      className="w-full px-3 py-1.5 bg-silk-900 border hairline-border rounded-lg text-xs text-[#ededee]"
                    />
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      onClick={() => setShowAddKey(false)}
                      type="button"
                      className="px-3 py-1.5 text-xs text-silk-400 hover:text-[#ededee]"
                    >
                      {t.cancel}
                    </button>
                    <button
                      onClick={handleSaveApiKey}
                      type="button"
                      className="px-4 py-1.5 text-xs font-medium btn-primary rounded-lg"
                    >
                      {t.saveKey}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Expert Disclosure: Per-Feature Routing */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border">
            <button
              type="button"
              onClick={() => setShowRouting((v) => !v)}
              className="w-full flex items-center justify-between gap-2 text-left"
            >
              <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                <Sliders className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <span>{t.settingsRoutingToggle}</span>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-silk-400 transition-transform ${showRouting ? 'rotate-180' : ''}`}
                strokeWidth={1.6}
              />
            </button>
            {showRouting && renderRoutingBody()}
          </div>
        </div>
      );
    }

    if (activeCategory === 'models') {
      const activePreset: GenerationPreset = settings?.generationPreset || 'roleplay';
      const effectiveSamplers = resolveSamplerConfig(settings, settings?.aiEngineMode === 'local');
      const applyPreset = async (preset: RpSamplerPreset) => {
        const p = RP_SAMPLER_PRESETS[preset];
        await db.settings.update('default', {
          generationPreset: preset,
          temperature: p.temperature,
          topP: p.topP,
          minP: p.minP,
          repeatPenalty: p.repeatPenalty,
          frequencyPenalty: p.frequencyPenalty,
          presencePenalty: p.presencePenalty,
          maxResponseTokens: p.maxTokens,
        });
      };
      const updateSampler = async (patch: Partial<AppSettings>) => {
        await db.settings.update('default', {
          generationPreset: 'custom',
          temperature: effectiveSamplers.temperature,
          topP: effectiveSamplers.topP,
          minP: effectiveSamplers.minP,
          repeatPenalty: effectiveSamplers.repeatPenalty,
          frequencyPenalty: effectiveSamplers.frequencyPenalty,
          presencePenalty: effectiveSamplers.presencePenalty,
          maxResponseTokens: effectiveSamplers.maxTokens,
          ...patch,
        });
      };
      const presetButtons: Array<{ id: RpSamplerPreset; label: string }> = [
        { id: 'roleplay', label: t.presetRoleplay },
        { id: 'balanced', label: t.presetBalanced },
        { id: 'creative', label: t.presetCreative },
        { id: 'precise', label: t.presetPrecise },
      ];

      return (
        <div className="space-y-4">
          {/* Roleplay Text Model */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                <Cpu className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <span>{t.sectionTextModel}</span>
              </div>
              {textUsesCloud && (
                <button
                  onClick={handleRefreshModels}
                  disabled={isLoadingModels}
                  type="button"
                  className="flex items-center gap-1.5 text-xs font-medium text-silk-300 hover:text-[#ededee]"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingModels ? 'animate-spin' : ''}`} strokeWidth={1.6} />
                  <span>{t.fetchModels}</span>
                </button>
              )}
            </div>

            {!textUsesCloud ? (
              <p className="text-xs text-silk-400 leading-relaxed bg-silk-950 border hairline-border rounded-xl p-3">
                {t.localTextManagedOnServer}
              </p>
            ) : (
              <>
                {isLoadingModels && (
                  <ActivityProgressBar
                    compact
                    accent="violet"
                    language={language}
                    label={t.fetchingModelsProgress}
                  />
                )}
                <div className="text-xs text-silk-300">
                  {t.selectedModel}: <span className="font-mono font-medium" style={{ color: 'var(--theme-accent-light)' }}>{settings?.textModel}</span>
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customModelInput}
                    onChange={(e) => setCustomModelInput(e.target.value)}
                    placeholder="deepseek/deepseek-chat"
                    className="flex-1 px-3 py-1.5 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] font-mono"
                  />
                  <button
                    onClick={() => {
                      if (customModelInput.trim()) {
                        handleSelectTextModel(customModelInput.trim());
                        setCustomModelInput('');
                      }
                    }}
                    type="button"
                    className="px-3 py-1.5 btn-primary rounded-lg text-xs font-medium"
                  >
                    {t.applyModel}
                  </button>
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-silk-400" strokeWidth={1.6} />
                  <input
                    type="text"
                    value={textModelSearch}
                    onChange={(e) => setTextModelSearch(e.target.value)}
                    placeholder={t.searchModelsPlaceholder}
                    className="w-full pl-8 pr-3 py-1.5 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  {(['all', 'free', 'paid'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setModelFilter(f)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                        modelFilter === f
                          ? 'btn-primary'
                          : 'bg-silk-950 border hairline-border text-silk-400 hover:text-[#ededee]'
                      }`}
                    >
                      {f === 'all' ? t.modelFilterAll : f === 'free' ? t.modelFilterFree : t.modelFilterPaid}
                    </button>
                  ))}
                </div>

                <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                  {filteredTextModels.length === 0 ? (
                    <div className="text-xs text-silk-500 p-2 text-center">{t.noMatchingModels}</div>
                  ) : (
                    filteredTextModels.map((m) => {
                      const isSelected = settings?.textModel === m.id;
                      return (
                        <button
                          key={m.id}
                          onClick={() => handleSelectTextModel(m.id)}
                          type="button"
                          className={`w-full flex items-center justify-between p-2.5 rounded-xl border text-left transition-colors ${
                            isSelected
                              ? 'bg-silk-850 border-white/25 text-[#ededee]'
                              : 'bg-silk-950 hairline-border text-silk-300 hover:text-[#ededee]'
                          }`}
                        >
                          <div className="truncate pr-2">
                            <div className="text-xs font-medium truncate">{m.name}</div>
                            <div className="text-[11px] font-mono text-silk-500 truncate">{m.id}</div>
                          </div>
                          {isSelected && <Check className="w-4 h-4 shrink-0" style={{ color: 'var(--theme-accent-light)' }} strokeWidth={1.75} />}
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>

          {/* Vision Model */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                <Eye className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <span>{t.sectionVisionModel}</span>
              </div>
              {visionUsesCloud && (
                <button
                  onClick={handleRefreshVisionModels}
                  disabled={isLoadingVisionModels}
                  type="button"
                  className="flex items-center gap-1.5 text-xs font-medium text-silk-300 hover:text-[#ededee]"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingVisionModels ? 'animate-spin' : ''}`} strokeWidth={1.6} />
                  <span>{t.fetchVisionModels}</span>
                </button>
              )}
            </div>
            <p className="text-xs text-silk-400 leading-snug">{t.visionModelDesc}</p>

            {!visionUsesCloud ? (
              <p className="text-xs text-silk-400 leading-relaxed bg-silk-950 border hairline-border rounded-xl p-3">
                {t.localVisionManagedOnServer}
              </p>
            ) : (
              <>
                {isLoadingVisionModels && (
                  <ActivityProgressBar
                    compact
                    accent="violet"
                    language={language}
                    label={t.fetchingModelsProgress}
                  />
                )}
                <div className="text-xs text-silk-300">
                  {t.selectedModel}: <span className="font-mono font-medium" style={{ color: 'var(--theme-accent-light)' }}>{settings?.visionModel}</span>
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customVisionInput}
                    onChange={(e) => setCustomVisionInput(e.target.value)}
                    placeholder="google/gemini-flash-1.5"
                    className="flex-1 px-3 py-1.5 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] font-mono"
                  />
                  <button
                    onClick={() => {
                      if (customVisionInput.trim()) {
                        handleSelectVisionModel(customVisionInput.trim());
                        setCustomVisionInput('');
                      }
                    }}
                    type="button"
                    className="px-3 py-1.5 btn-primary rounded-lg text-xs font-medium"
                  >
                    {t.applyModel}
                  </button>
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-silk-400" strokeWidth={1.6} />
                  <input
                    type="text"
                    value={visionModelSearch}
                    onChange={(e) => setVisionModelSearch(e.target.value)}
                    placeholder={t.searchVisionPlaceholder}
                    className="w-full pl-8 pr-3 py-1.5 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  {(['all', 'free', 'paid'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setVisionModelFilter(f)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                        visionModelFilter === f
                          ? 'btn-primary'
                          : 'bg-silk-950 border hairline-border text-silk-400 hover:text-[#ededee]'
                      }`}
                    >
                      {f === 'all' ? t.modelFilterAll : f === 'free' ? t.modelFilterFree : t.modelFilterPaid}
                    </button>
                  ))}
                </div>

                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {filteredVisionModels.length === 0 ? (
                    <div className="text-xs text-silk-500 p-2 text-center">{t.noMatchingModels}</div>
                  ) : (
                    filteredVisionModels.map((m) => {
                      const isSelected = settings?.visionModel === m.id;
                      return (
                        <button
                          key={m.id}
                          onClick={() => handleSelectVisionModel(m.id)}
                          type="button"
                          className={`w-full flex items-center justify-between p-2.5 rounded-xl border text-left transition-colors ${
                            isSelected
                              ? 'bg-silk-850 border-white/25 text-[#ededee]'
                              : 'bg-silk-950 hairline-border text-silk-300 hover:text-[#ededee]'
                          }`}
                        >
                          <div className="truncate pr-2">
                            <div className="text-xs font-medium truncate">{m.name}</div>
                            <div className="text-[11px] font-mono text-silk-500 truncate">{m.id}</div>
                          </div>
                          {isSelected && <Check className="w-4 h-4 shrink-0" style={{ color: 'var(--theme-accent-light)' }} strokeWidth={1.75} />}
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>

          {/* Scene Image Generation */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                <Camera className="w-4 h-4 theme-accent-text" strokeWidth={1.6} />
                <span>{t.sceneGenSettingsTitle}</span>
              </div>
              <div className="flex items-center gap-2">
                {!sceneImageIsLocal && !settings?.autoImageManager && (
                  <button
                    onClick={handleRefreshImageModels}
                    disabled={isLoadingImageModels}
                    type="button"
                    className="flex items-center gap-1.5 text-xs font-medium text-silk-300 hover:text-[#ededee]"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingImageModels ? 'animate-spin' : ''}`} strokeWidth={1.6} />
                    <span>{t.fetchModels}</span>
                  </button>
                )}
              </div>
            </div>
            <p className="text-xs text-silk-400 leading-snug">{t.sceneGenSettingsDesc}</p>

            <AutoImageConsoleCard
              language={language}
              settings={settings}
              activeApiKey={apiKeys.find((k) => k.isActive)}
            />

            {!settings?.autoImageManager && (
              <>
            <div className="space-y-1.5">
              <div className="text-xs text-silk-300 font-medium">{t.sceneAspectLabel}</div>
              <div className="grid grid-cols-3 gap-2">
                {([
                  ['portrait', t.aspectPortrait],
                  ['square', t.aspectSquare],
                  ['landscape', t.aspectLandscape],
                ] as const).map(([ratio, label]) => {
                  const active = (settings?.sceneAspectRatio || 'portrait') === ratio;
                  return (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => db.settings.update('default', { sceneAspectRatio: ratio })}
                      className={`py-2 px-2 rounded-lg text-xs font-medium border transition-colors ${
                        active
                          ? 'bg-silk-850 border-white/30 text-[#ededee]'
                          : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee]'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            {sceneImageIsLocal ? (
              <p className="text-xs text-silk-400 leading-relaxed bg-silk-950 border hairline-border rounded-xl p-3">
                {t.localImageManagedOnServer}
              </p>
            ) : (
              <>
                <div className="space-y-1.5">
                  <label className="block text-xs text-silk-300 font-medium">
                    {t.sceneImageApiKeyLabel}
                  </label>
                  <AppSelect
                    value={settings?.sceneImageApiKeyId || ''}
                    title={t.sceneImageApiKeyLabel}
                    placeholder={t.sceneImageApiKeyAuto}
                    searchPlaceholder={t.selectSearchPlaceholder}
                    emptyLabel={t.selectNoMatches}
                    options={[
                      { value: '', label: t.sceneImageApiKeyAuto },
                      ...apiKeys.map((k) => ({
                        value: k.id,
                        label: k.name || k.provider,
                        sublabel: k.provider,
                      })),
                    ]}
                    onChange={(val) => db.settings.update('default', { sceneImageApiKeyId: val })}
                  />
                </div>
                {isLoadingImageModels && (
                  <ActivityProgressBar
                    compact
                    accent="emerald"
                    language={language}
                    label={t.fetchingModelsProgress}
                  />
                )}
                <div className="flex items-center justify-between gap-2 text-xs text-silk-300">
                  <span className="truncate">
                    {t.sceneImageModelLabel}:{' '}
                    <span className="font-mono theme-accent-text font-medium">
                      {settings?.sceneImageModel || (language === 'ru' ? 'Авто по провайдеру' : 'Provider default')}
                    </span>
                  </span>
                  {settings?.sceneImageModel && (
                    <button
                      type="button"
                      onClick={() => db.settings.update('default', { sceneImageModel: '' })}
                      className="text-xs text-silk-400 hover:text-[#ededee] shrink-0 underline"
                    >
                      {language === 'ru' ? 'Сброс' : 'Auto'}
                    </button>
                  )}
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customSceneImageInput}
                    onChange={(e) => setCustomSceneImageInput(e.target.value)}
                    placeholder="google/gemini-2.5-flash-image"
                    className="flex-1 px-3 py-1.5 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] font-mono"
                  />
                  <button
                    onClick={() => {
                      if (customSceneImageInput.trim()) {
                        db.settings.update('default', { sceneImageModel: customSceneImageInput.trim() });
                        setCustomSceneImageInput('');
                      }
                    }}
                    type="button"
                    className="px-3 py-1.5 btn-primary rounded-lg text-xs font-medium"
                  >
                    {t.applyModel}
                  </button>
                </div>

                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {imageModelsList.length === 0 ? (
                    <div className="text-xs text-silk-500 p-2 text-center">{t.noMatchingModels}</div>
                  ) : (
                    imageModelsList.map((m) => {
                      const isSelected = settings?.sceneImageModel === m.id;
                      return (
                        <button
                          key={m.id}
                          onClick={() => db.settings.update('default', { sceneImageModel: m.id })}
                          type="button"
                          className={`w-full flex items-center justify-between p-2.5 rounded-xl border text-left transition-colors ${
                            isSelected
                              ? 'bg-silk-850 border-white/30 text-[#ededee]'
                              : 'bg-silk-950 hairline-border text-silk-300 hover:text-[#ededee]'
                          }`}
                        >
                          <div className="truncate pr-2 min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-medium truncate">
                              <span className="truncate">{m.name}</span>
                              {m.supportsRefs && (
                                <span className="text-[10px] px-1.5 py-0.5 bg-silk-850 text-[#ededee] border border-white/25 shrink-0">
                                  Refs
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-silk-500 truncate">{m.id}</div>
                          </div>
                          {isSelected && <Check className="w-4 h-4 theme-accent-text shrink-0" strokeWidth={1.75} />}
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            )}
              </>
            )}
          </div>

          {/* Expert Disclosure: RP Generation & Samplers */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border">
            <button
              type="button"
              onClick={() => setShowSamplers((v) => !v)}
              className="w-full flex items-center justify-between gap-2 text-left"
            >
              <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                <Sliders className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <span>{t.generationSamplersTitle}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono text-silk-400">{activePreset}</span>
                <ChevronDown
                  className={`w-4 h-4 text-silk-400 transition-transform ${showSamplers ? 'rotate-180' : ''}`}
                  strokeWidth={1.6}
                />
              </div>
            </button>

            {showSamplers && (
              <div className="pt-3 mt-3 border-t hairline-border space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-silk-400 leading-snug">{t.generationSamplersDesc}</p>
                  <button
                    type="button"
                    onClick={() => applyPreset('roleplay')}
                    className="text-xs text-silk-300 hover:text-[#ededee] shrink-0 underline"
                  >
                    {t.resetSamplers}
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {presetButtons.map((p) => {
                    const isActive = activePreset === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => applyPreset(p.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                          isActive
                            ? 'btn-primary border-transparent'
                            : 'bg-silk-950 text-silk-300 hairline-border hover:text-[#ededee]'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                  {activePreset === 'custom' && (
                    <span className="px-3 py-1.5 rounded-lg text-xs font-medium bg-silk-850 text-silk-200 border hairline-border">
                      {t.presetCustom}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <label className="block space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-silk-300">{t.samplerTemp}</span>
                      <span className="font-mono text-silk-200 tabular-nums">{effectiveSamplers.temperature.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min="0.1"
                      max="1.4"
                      step="0.02"
                      value={effectiveSamplers.temperature}
                      onChange={(e) => updateSampler({ temperature: parseFloat(e.target.value) })}
                      className="w-full accent-slate-300"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-silk-300">{t.samplerMinP}</span>
                      <span className="font-mono text-silk-200 tabular-nums">{effectiveSamplers.minP.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="0.3"
                      step="0.01"
                      value={effectiveSamplers.minP}
                      onChange={(e) => updateSampler({ minP: parseFloat(e.target.value) })}
                      className="w-full accent-slate-300"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-silk-300">{t.samplerTopP}</span>
                      <span className="font-mono text-silk-200 tabular-nums">{effectiveSamplers.topP.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min="0.5"
                      max="1.0"
                      step="0.02"
                      value={effectiveSamplers.topP}
                      onChange={(e) => updateSampler({ topP: parseFloat(e.target.value) })}
                      className="w-full accent-slate-300"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-silk-300">{t.samplerRepeatPenalty}</span>
                      <span className="font-mono text-silk-200 tabular-nums">{effectiveSamplers.repeatPenalty.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min="1.0"
                      max="1.35"
                      step="0.01"
                      value={effectiveSamplers.repeatPenalty}
                      onChange={(e) => updateSampler({ repeatPenalty: parseFloat(e.target.value) })}
                      className="w-full accent-slate-300"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-silk-300">{t.samplerFrequencyPenalty}</span>
                      <span className="font-mono text-silk-200 tabular-nums">{effectiveSamplers.frequencyPenalty.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="1.0"
                      step="0.02"
                      value={effectiveSamplers.frequencyPenalty}
                      onChange={(e) => updateSampler({ frequencyPenalty: parseFloat(e.target.value) })}
                      className="w-full accent-slate-300"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-silk-300">{t.samplerPresencePenalty}</span>
                      <span className="font-mono text-silk-200 tabular-nums">{effectiveSamplers.presencePenalty.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="1.0"
                      step="0.02"
                      value={effectiveSamplers.presencePenalty}
                      onChange={(e) => updateSampler({ presencePenalty: parseFloat(e.target.value) })}
                      className="w-full accent-slate-300"
                    />
                  </label>

                  <label className="block space-y-1 sm:col-span-2">
                    <div className="flex justify-between text-xs">
                      <span className="text-silk-300">{t.samplerMaxTokens}</span>
                      <span className="font-mono text-silk-200 tabular-nums">{effectiveSamplers.maxTokens}</span>
                    </div>
                    <input
                      type="range"
                      min="200"
                      max="2048"
                      step="50"
                      value={effectiveSamplers.maxTokens}
                      onChange={(e) => updateSampler({ maxResponseTokens: parseInt(e.target.value, 10) })}
                      className="w-full accent-slate-300"
                    />
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>
      );
    }

    if (activeCategory === 'style') {
      return (
        <div className="space-y-4">
          {/* User Name */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-2">
            <label className="block text-sm font-medium text-[#ededee]">{t.userNameTitle}</label>
            <p className="text-xs text-silk-400 leading-snug">{t.userNameDesc}</p>
            <input
              type="text"
              value={settings?.userName || ''}
              placeholder={t.userNamePlaceholder}
              onChange={(e) => db.settings.update('default', { userName: e.target.value })}
              className="w-full px-3.5 py-2.5 bg-silk-950 border hairline-border rounded-lg text-sm text-[#ededee]"
            />
          </div>

          {/* Text & RP Styles */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                <Type className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <span>{t.sectionStyles}</span>
              </div>
              <button
                onClick={handleOpenCreateStyle}
                type="button"
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-xs font-medium text-[#ededee]"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={1.6} />
                <span>{t.createStyle}</span>
              </button>
            </div>

            <div className="space-y-2">
              {textStyles.map((rawSt) => {
                const st = getLocalizedTextStyle(rawSt, language);
                const isSelected = settings?.textStyleId === rawSt.id;
                return (
                  <div
                    key={rawSt.id}
                    onClick={() => db.settings.update('default', { textStyleId: rawSt.id })}
                    className={`p-3 rounded-xl border transition-colors cursor-pointer select-none ${
                      isSelected
                        ? 'bg-silk-850 border-white/25'
                        : 'bg-silk-950 hairline-border hover:border-white/15'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-medium text-[#ededee] truncate">{st.name}</span>
                        {st.isCustom && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-silk-850 border hairline-border text-silk-300 font-medium">
                            {t.customStyleBadge}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {st.isCustom && (
                          <>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenEditStyle(st);
                              }}
                              type="button"
                              className="p-1 text-silk-400 hover:text-[#ededee]"
                            >
                              <Edit2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteStyle(st.id);
                              }}
                              type="button"
                              className="p-1 text-silk-400 hover:text-rose-400"
                            >
                              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                            </button>
                          </>
                        )}
                        {isSelected && <Check className="w-4 h-4 shrink-0 ml-1" style={{ color: 'var(--theme-accent-light)' }} strokeWidth={1.75} />}
                      </div>
                    </div>
                    <p className="text-xs text-silk-400 mt-1 line-clamp-2 leading-relaxed">
                      {st.description}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Expert Disclosure: System Prompt Template */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border">
            <button
              type="button"
              onClick={() => setShowSystemPrompt((v) => !v)}
              className="w-full flex items-center justify-between gap-2 text-left"
            >
              <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                <FileText className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <span>{t.settingsPromptToggle}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono text-silk-400">
                  {customPrompt ? (language === 'ru' ? 'custom' : 'custom') : (language === 'ru' ? 'standard' : 'standard')}
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-silk-400 transition-transform ${showSystemPrompt ? 'rotate-180' : ''}`}
                  strokeWidth={1.6}
                />
              </div>
            </button>

            {showSystemPrompt && (
              <div className="pt-3 mt-3 border-t hairline-border space-y-3">
                {promptFeedback && (
                  <div className="text-xs font-medium theme-accent-text animate-fade-in flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
                    <span>{promptFeedback}</span>
                  </div>
                )}

                <div className="rounded-xl border hairline-border bg-silk-950 overflow-hidden">
                  <div className="px-3 py-2 bg-silk-900 border-b hairline-border flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-silk-400 shrink-0" strokeWidth={1.6} />
                      <span className="text-xs font-mono text-silk-200 truncate">silklora-system-prompt.txt</span>
                    </div>
                    {customPrompt && (
                      <button
                        type="button"
                        onClick={handleResetPromptToDefault}
                        className="px-2 py-0.5 text-xs text-silk-300 hover:text-[#ededee] bg-silk-850 hover:bg-silk-800 rounded border hairline-border flex items-center gap-1 shrink-0"
                        title={t.resetToDefaultPrompt}
                      >
                        <RotateCcw className="w-3 h-3" strokeWidth={1.6} />
                        <span>{language === 'ru' ? 'Сброс' : 'Reset'}</span>
                      </button>
                    )}
                  </div>
                  <div className="p-3 max-h-40 overflow-y-auto text-[11px] font-mono text-silk-300 whitespace-pre-wrap leading-relaxed select-text">
                    {customPrompt || DEFAULT_CORE_SYSTEM_PROMPT}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadPrompt}
                    className="flex items-center justify-center gap-2 py-2.5 px-3 bg-silk-850 hover:bg-silk-800 text-[#ededee] rounded-lg text-xs font-medium border hairline-border transition-colors"
                  >
                    <Download className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                    <span>{t.downloadPrompt}</span>
                  </button>

                  <label className="flex items-center justify-center gap-2 py-2.5 px-3 btn-primary rounded-lg text-xs font-medium transition-colors cursor-pointer">
                    <Upload className="w-4 h-4" strokeWidth={1.6} />
                    <span>{t.uploadPrompt}</span>
                    <input
                      ref={promptFileInputRef}
                      type="file"
                      accept=".txt"
                      onChange={handleUploadPromptFile}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>
      );
    }

    if (activeCategory === 'appearance') {
      return (
        <div className="space-y-4">
          <ChatPreviewCard theme={currentTheme} language={language} />

          {/* 4 Crafted Themes */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                  <Palette className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                  <span>{t.sectionAppThemes}</span>
                </div>
                <p className="text-xs text-silk-400 mt-1 leading-snug">{t.sectionAppThemesDesc}</p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowCustomPalette((v) => !v)}
                  className={`px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors ${
                    showCustomPalette || currentTheme.id === 'custom'
                      ? 'bg-silk-850 border-white/25 text-[#ededee]'
                      : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee]'
                  }`}
                >
                  {t.customColorsToggle}
                </button>
                <button
                  type="button"
                  onClick={handleResetThemeToDefault}
                  title={t.resetThemeBtn}
                  className="p-1.5 rounded-lg border hairline-border bg-silk-950 text-silk-400 hover:text-[#ededee] transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.6} />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {APP_THEMES.map((pt) => {
                const isSelected = currentTheme.id === pt.id;
                const isOled = pt.id === 'pixel-monochrome';
                return (
                  <button
                    key={pt.id}
                    onClick={() => handleSelectAppTheme(pt.theme)}
                    type="button"
                    className={`p-3 rounded-xl border text-left transition-colors ${
                      isSelected
                        ? 'bg-silk-850 border-white/25 text-[#ededee]'
                        : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee] hover:border-white/15'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div className="flex items-center gap-1">
                        {[
                          pt.theme.appBgColor || '#0d0d0f',
                          pt.theme.appSurfaceColor || '#141417',
                          pt.theme.bubbleUserBg,
                          pt.theme.accentColor,
                          pt.theme.actionColor,
                        ].map((hex, idx) => (
                          <span
                            key={idx}
                            className="w-3.5 h-3.5 rounded-sm border border-white/15 shrink-0"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </div>
                      {isOled && (
                        <span className="px-1.5 py-0.5 rounded bg-black border border-white/20 text-[10px] font-mono text-silk-200">
                          {t.oledBadge}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-medium truncate">{getThemeLabel(pt)}</span>
                      {isSelected && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--theme-accent-light)' }} strokeWidth={1.75} />}
                    </div>
                  </button>
                );
              })}
            </div>

            {(showCustomPalette || currentTheme.id === 'custom') && (
              <div className="pt-3 border-t hairline-border space-y-2.5">
                <div className="grid grid-cols-2 gap-2.5">
                  {[
                    { label: t.accentColor, key: 'accentColor' as const, val: currentTheme.accentColor },
                    { label: t.actionColor, key: 'actionColor' as const, val: currentTheme.actionColor },
                    { label: t.appBgColor, key: 'appBgColor' as const, val: currentTheme.appBgColor || '#0d0d0f' },
                    { label: t.appSurfaceColor, key: 'appSurfaceColor' as const, val: currentTheme.appSurfaceColor || '#141417' },
                    { label: t.bubbleUserBg, key: 'bubbleUserBg' as const, val: currentTheme.bubbleUserBg },
                    { label: t.bubbleBotBg, key: 'bubbleBotBg' as const, val: currentTheme.bubbleBotBg },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center gap-2.5 p-2 rounded-lg bg-silk-950 border hairline-border cursor-pointer hover:border-white/20"
                    >
                      <input
                        type="color"
                        value={item.val}
                        onChange={(e) => handleUpdateTheme({ [item.key]: e.target.value }, true)}
                        className="w-6 h-6 rounded border-0 cursor-pointer bg-transparent shrink-0"
                      />
                      <div className="min-w-0">
                        <span className="block text-[11px] text-silk-400 truncate">{item.label}</span>
                        <span className="block text-[11px] font-mono text-silk-200">{item.val}</span>
                      </div>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Typography */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-4">
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                <Type className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <span>{t.sectionTypography}</span>
              </div>
              <p className="text-xs text-silk-400 mt-1 leading-snug">{t.sectionTypographyDesc}</p>
            </div>

            {/* Pixel Chrome Toggle */}
            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-silk-950 border hairline-border">
              <div className="min-w-0">
                <div className="text-xs font-medium text-[#ededee]">{t.pixelUiChromeToggle}</div>
                <div className="text-[11px] text-silk-400 mt-0.5 leading-snug">{t.pixelUiChromeDesc}</div>
              </div>
              <button
                type="button"
                onClick={() => handleUpdateTheme({ usePixelUiFont: !currentTheme.usePixelUiFont })}
                className={`relative w-11 h-6 shrink-0 border border-white/25 transition-colors ${
                  currentTheme.usePixelUiFont ? 'theme-accent-bg' : 'bg-silk-850'
                }`}
              >
                <span
                  className={`absolute top-1 left-1 w-4 h-4 transition-transform ${
                    currentTheme.usePixelUiFont
                      ? 'translate-x-5 bg-[var(--theme-on-accent)]'
                      : 'translate-x-0 bg-[#ededee]'
                  }`}
                />
              </button>
            </div>

            {/* Context Ring Indicator Toggle */}
            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-silk-950 border hairline-border">
              <div className="min-w-0">
                <div className="text-xs font-medium text-[#ededee]">{t.contextIndicatorToggle}</div>
                <div className="text-[11px] text-silk-400 mt-0.5 leading-snug">{t.contextIndicatorDesc}</div>
              </div>
              <button
                type="button"
                onClick={() =>
                  db.settings.update('default', {
                    showContextIndicator: settings?.showContextIndicator === false,
                  })
                }
                className={`relative w-11 h-6 shrink-0 border border-white/25 transition-colors ${
                  settings?.showContextIndicator !== false ? 'theme-accent-bg' : 'bg-silk-850'
                }`}
              >
                <span
                  className={`absolute top-1 left-1 w-4 h-4 transition-transform ${
                    settings?.showContextIndicator !== false
                      ? 'translate-x-5 bg-[var(--theme-on-accent)]'
                      : 'translate-x-0 bg-[#ededee]'
                  }`}
                />
              </button>
            </div>

            <div>
              <label className="block text-xs text-silk-400 mb-2 font-medium">{t.fontFamily}</label>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { id: 'sans', label: t.fontFamilySans, sample: 'Аа Aa' },
                  { id: 'serif', label: t.fontFamilySerif, sample: 'Аа Aa' },
                  { id: 'mono', label: t.fontFamilyMono, sample: 'Аа Aa' },
                  { id: 'pixel', label: t.fontFamilyPixel, sample: 'Аа Aa' },
                ].map((f) => {
                  const isSelected = (currentTheme.fontFamily || 'mono') === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => handleUpdateTheme({ fontFamily: f.id as ThemeConfig['fontFamily'] })}
                      className={`p-3 rounded-xl border text-left transition-colors ${
                        isSelected
                          ? 'bg-silk-850 border-white/25 text-[#ededee]'
                          : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee]'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-base leading-none text-[#ededee]" style={{ fontFamily: fontStack(f.id) }}>
                          {f.sample}
                        </span>
                        {isSelected && <Check className="w-3.5 h-3.5" style={{ color: 'var(--theme-accent-light)' }} strokeWidth={1.75} />}
                      </div>
                      <span className={`text-xs block truncate ${isSelected ? 'text-[#ededee]' : 'text-silk-400'}`}>
                        {f.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-3 pt-1">
              <div>
                <div className="flex justify-between text-xs text-silk-400 mb-1">
                  <span>{t.fontSize}</span>
                  <span className="font-mono text-[#ededee] tabular-nums">{currentTheme.fontSize}px</span>
                </div>
                <input
                  type="range"
                  min={12}
                  max={20}
                  value={currentTheme.fontSize}
                  onChange={(e) => handleUpdateTheme({ fontSize: parseInt(e.target.value, 10) })}
                  className="w-full accent-slate-300 h-1.5 bg-silk-800 rounded-lg cursor-pointer"
                />
              </div>

              <div>
                <label className="block text-xs text-silk-400 mb-1.5 font-medium">{t.lineHeight}</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'normal', label: t.lineHeightNormal },
                    { id: 'relaxed', label: t.lineHeightRelaxed },
                    { id: 'loose', label: t.lineHeightLoose },
                  ].map((lh) => {
                    const isSelected = (currentTheme.lineHeight || 'relaxed') === lh.id;
                    return (
                      <button
                        key={lh.id}
                        type="button"
                        onClick={() => handleUpdateTheme({ lineHeight: lh.id as ThemeConfig['lineHeight'] })}
                        className={`py-2 px-2 rounded-lg border text-center text-xs transition-colors ${
                          isSelected
                            ? 'bg-silk-850 border-white/25 text-[#ededee] font-medium'
                            : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee]'
                        }`}
                      >
                        {lh.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Message Bubble Geometry & Backdrop */}
          <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-3.5">
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                <Sliders className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
                <span>{t.sectionChatStyling}</span>
              </div>
              <p className="text-xs text-silk-400 mt-1 leading-snug">{t.sectionChatStylingDesc}</p>
            </div>

            <div className="space-y-3">
              <div>
                <div className="flex justify-between text-xs text-silk-400 mb-1">
                  <span>{t.bubbleRadius}</span>
                  <span className="font-mono text-[#ededee] tabular-nums">{currentTheme.bubbleRadius}px</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={24}
                  value={currentTheme.bubbleRadius}
                  onChange={(e) => handleUpdateTheme({ bubbleRadius: parseInt(e.target.value, 10) })}
                  className="w-full accent-slate-300 h-1.5 bg-silk-800 rounded-lg cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs text-silk-400 mb-1">
                  <span>{t.bubbleOpacity}</span>
                  <span className="font-mono text-[#ededee] tabular-nums">{Math.round(currentTheme.bubbleOpacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.35}
                  max={1.0}
                  step={0.05}
                  value={currentTheme.bubbleOpacity}
                  onChange={(e) => handleUpdateTheme({ bubbleOpacity: parseFloat(e.target.value) })}
                  className="w-full accent-slate-300 h-1.5 bg-silk-800 rounded-lg cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs text-silk-400 mb-1">
                  <span>{t.backgroundTint}</span>
                  <span className="font-mono text-[#ededee] tabular-nums">{Math.round(currentTheme.backgroundTint * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={0.98}
                  step={0.05}
                  value={currentTheme.backgroundTint}
                  onChange={(e) => handleUpdateTheme({ backgroundTint: parseFloat(e.target.value) })}
                  className="w-full accent-slate-300 h-1.5 bg-silk-800 rounded-lg cursor-pointer"
                />
              </div>
            </div>
          </div>
        </div>
      );
    }

    // 'system' category: GitHub Auto-Updates, Language, Data Backup
    const autoCheckOn = settings?.autoCheckUpdates !== false;
    const isNativeAndroid = isNativeAndroidUpdaterAvailable();

    return (
      <div className="space-y-4">
        {/* GitHub Auto-Updates */}
        <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
                <ArrowDownCircle className="w-4 h-4 text-silk-400 shrink-0" strokeWidth={1.6} />
                <span className="break-words">{t.updatesSectionTitle}</span>
              </div>
              <p className="text-xs text-silk-400 mt-1 leading-snug break-words">{t.updatesSectionDesc}</p>
            </div>
            <button
              type="button"
              onClick={handleCheckUpdates}
              disabled={isCheckingUpdates || isDownloadingApk}
              className="min-h-8 py-1.5 px-3 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-xs font-medium text-[#ededee] flex items-center justify-center gap-1.5 max-w-full sm:w-auto disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isCheckingUpdates ? 'animate-spin' : ''}`} strokeWidth={1.6} />
              <span className="truncate">{isCheckingUpdates ? t.updatesChecking : t.updatesCheckNow}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="p-3 rounded-xl bg-silk-950 border hairline-border">
              <div className="text-[11px] text-silk-400">{t.updatesCurrentVersion}</div>
              <div className="font-mono text-sm text-[#ededee] mt-0.5 tabular-nums">v{APP_VERSION}</div>
            </div>
            <div className="p-3 rounded-xl bg-silk-950 border hairline-border">
              <div className="text-[11px] text-silk-400">{t.updatesLatestVersion}</div>
              <div className="font-mono text-sm text-[#ededee] mt-0.5 tabular-nums">
                {effectiveUpdateInfo?.latestVersion ? `v${effectiveUpdateInfo.latestVersion}` : '—'}
              </div>
            </div>
          </div>

          {/* Auto-check toggle */}
          <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-silk-950 border hairline-border">
            <div className="min-w-0">
              <div className="text-xs font-medium text-[#ededee]">{t.updatesAutoCheck}</div>
              <div className="text-[11px] text-silk-400 mt-0.5">{t.updatesAutoCheckDesc}</div>
            </div>
            <button
              type="button"
              onClick={() => db.settings.update('default', { autoCheckUpdates: !autoCheckOn })}
              className={`relative w-11 h-6 shrink-0 border border-white/25 transition-colors ${
                autoCheckOn ? 'theme-accent-bg' : 'bg-silk-850'
              }`}
            >
              <span
                className={`absolute top-1 left-1 w-4 h-4 transition-transform ${
                  autoCheckOn ? 'translate-x-5 bg-[var(--theme-on-accent)]' : 'translate-x-0 bg-[#ededee]'
                }`}
              />
            </button>
          </div>

          {/* Status & Action */}
          {effectiveUpdateInfo && (
            <div className="space-y-3">
              {effectiveUpdateInfo.error ? (
                <div className="p-3 rounded-xl bg-rose-950/35 border border-rose-700/50 text-xs text-rose-200">
                  {t.updatesCheckError.replace('{err}', effectiveUpdateInfo.error)}
                </div>
              ) : effectiveUpdateInfo.hasUpdate ? (
                <div className="p-3.5 rounded-xl bg-silk-950 border border-white/30 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[#ededee]">
                      {t.updatesAvailable.replace('{v}', effectiveUpdateInfo.latestVersion)}
                    </span>
                    {effectiveUpdateInfo.publishedAt && (
                      <span className="text-[11px] font-mono text-silk-400 tabular-nums">
                        {effectiveUpdateInfo.publishedAt.slice(0, 10)}
                      </span>
                    )}
                  </div>

                  {effectiveUpdateInfo.notes && (
                    <div className="p-2.5 rounded-lg bg-black/40 border border-white/15 max-h-36 overflow-y-auto">
                      <div className="text-[11px] font-medium text-silk-300 mb-1">{t.updatesReleaseNotes}</div>
                      <pre className="text-[11px] font-mono text-silk-300 whitespace-pre-wrap leading-relaxed">
                        {effectiveUpdateInfo.notes}
                      </pre>
                    </div>
                  )}

                  {isDownloadingApk && downloadProgress && (
                    <ActivityProgressBar
                      compact
                      accent="slate"
                      language={language}
                      label={t.updatesDownloadingApk}
                      progress={downloadProgress.percent}
                    />
                  )}

                  {updateActionNote && (
                    <p className="text-xs text-silk-300 leading-snug">{updateActionNote}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    {effectiveUpdateInfo.apkUrl && (
                      <button
                        type="button"
                        disabled={isDownloadingApk}
                        onClick={handleInstallUpdate}
                        className="h-9 px-3.5 rounded-lg btn-primary text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" strokeWidth={1.75} />
                        <span>{isNativeAndroid ? t.updatesInstallApk : t.updatesDownloadApk}</span>
                      </button>
                    )}
                    <a
                      href={effectiveUpdateInfo.releaseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-9 px-3 rounded-lg bg-silk-850 hover:bg-silk-800 border hairline-border text-xs font-medium text-[#ededee] inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5 text-silk-400" strokeWidth={1.6} />
                      <span>{t.updatesOpenRelease}</span>
                    </a>
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-silk-950 border hairline-border text-xs text-silk-300 flex items-center gap-2">
                  <Check className="w-4 h-4 theme-accent-text shrink-0" strokeWidth={1.75} />
                  <span>{t.updatesUpToDate}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Language */}
        <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-3">
          <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
            <Globe className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
            <span>{t.sectionLanguage}</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onLanguageChange('en')}
              className={`py-2 px-3 rounded-lg text-xs font-medium border transition-colors ${
                language === 'en'
                  ? 'bg-silk-850 border-white/25 text-[#ededee]'
                  : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee]'
              }`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => onLanguageChange('ru')}
              className={`py-2 px-3 rounded-lg text-xs font-medium border transition-colors ${
                language === 'ru'
                  ? 'bg-silk-850 border-white/25 text-[#ededee]'
                  : 'bg-silk-950 hairline-border text-silk-400 hover:text-[#ededee]'
              }`}
            >
              Русский
            </button>
          </div>
        </div>

        {/* Data Backup & Storage Cleanup */}
        <StorageAndBackupPanel language={language} appVersion={APP_VERSION} />
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full overflow-hidden bg-silk-950 text-[#ededee]">
      {/* Top Header */}
      <div className="px-4 min-[900px]:px-6 py-3 border-b hairline-border bg-silk-900 shrink-0">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-3 h-9">
          <div className="flex items-center gap-2 min-w-0">
            {mobileInCategory && (
              <button
                type="button"
                onClick={() => setMobileInCategory(false)}
                className="min-[900px]:hidden p-1.5 -ml-1.5 rounded-lg text-silk-400 hover:text-[#ededee] hover:bg-silk-850"
                aria-label={t.settingsBack}
              >
                <ArrowLeft className="w-5 h-5" strokeWidth={1.6} />
              </button>
            )}
            <h1 className="text-lg font-medium tracking-tight text-[#ededee] truncate">
              <span className="min-[900px]:hidden">
                {mobileInCategory ? activeCategoryMeta.title : t.settingsTitle}
              </span>
              <span className="hidden min-[900px]:inline">{t.settingsTitle}</span>
            </h1>
          </div>
          <span className="text-xs font-mono px-2 py-0.5 rounded bg-silk-850 text-silk-300 border hairline-border tabular-nums shrink-0">
            {t.appVersionLabel}{APP_VERSION}
          </span>
        </div>
      </div>

      {/* Main Content: Mobile 5-row index OR drilldown; Desktop 2-pane */}
      <div className="flex-1 overflow-y-auto px-4 min-[900px]:px-6 py-4 pb-24 min-[900px]:pb-8">
        <div className="max-w-6xl mx-auto min-[900px]:grid min-[900px]:grid-cols-[280px_minmax(0,1fr)] min-[900px]:gap-6 items-start">
          {/* Category List (Visible on mobile index OR always on desktop) */}
          <div className={`${mobileInCategory ? 'hidden min-[900px]:block' : 'block'} space-y-2`}>
            {categories.map((cat) => {
              const Icon = cat.icon;
              const isSelected = activeCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => handleSelectCategory(cat.id)}
                  className={`w-full flex items-center gap-3 p-3 rounded-xl border text-left transition-colors ${
                    isSelected
                      ? 'bg-silk-900 min-[900px]:bg-silk-850 hairline-border min-[900px]:border-white/20'
                      : 'bg-silk-900 hairline-border hover:border-white/15'
                  }`}
                >
                  <div className="w-9 h-9 rounded-lg bg-silk-950 border hairline-border flex items-center justify-center shrink-0 text-silk-300">
                    <Icon className="w-[18px] h-[18px]" strokeWidth={1.6} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-[#ededee] truncate">{cat.title}</span>
                      {cat.badge && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 theme-accent-bg text-[var(--theme-on-accent)] border border-white/20 shrink-0">
                          {cat.badge}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-silk-400 truncate mt-0.5">{cat.summary}</div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-silk-500 shrink-0 min-[900px]:hidden" strokeWidth={1.6} />
                </button>
              );
            })}
          </div>

          {/* Category Detail Panel (Visible on mobile drilldown OR always on desktop) */}
          <div className={`${mobileInCategory ? 'block' : 'hidden min-[900px]:block'} max-w-3xl`}>
            {renderCategoryContent()}
          </div>
        </div>
      </div>

      {/* Style Modal */}
      {showStyleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80">
          <div className="w-full max-w-sm bg-silk-900 border hairline-border rounded-2xl p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-medium text-sm text-[#ededee]">
                {editingStyleId ? t.editStyle : t.createStyle}
              </h3>
              <button
                onClick={() => setShowStyleModal(false)}
                className="p-1 text-silk-400 hover:text-[#ededee] rounded-lg"
              >
                <X className="w-4 h-4" strokeWidth={1.6} />
              </button>
            </div>

            <div>
              <label className="block text-xs text-silk-400 mb-1">{t.styleName}</label>
              <input
                type="text"
                value={styleName}
                onChange={(e) => setStyleName(e.target.value)}
                placeholder={t.styleNamePlaceholder}
                className="w-full px-3 py-2 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee]"
              />
            </div>

            <div>
              <label className="block text-xs text-silk-400 mb-1">{t.styleDesc}</label>
              <input
                type="text"
                value={styleDesc}
                onChange={(e) => setStyleDesc(e.target.value)}
                placeholder={t.styleDescPlaceholder}
                className="w-full px-3 py-2 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee]"
              />
            </div>

            <div>
              <label className="block text-xs text-silk-400 mb-1">{t.styleInstruction}</label>
              <textarea
                rows={4}
                value={styleInstruction}
                onChange={(e) => setStyleInstruction(e.target.value)}
                placeholder={t.styleInstructionPlaceholder}
                className="w-full px-3 py-2 bg-silk-950 border hairline-border rounded-lg text-xs text-[#ededee] resize-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={() => setShowStyleModal(false)}
                type="button"
                className="px-3 py-1.5 text-xs text-silk-400 hover:text-[#ededee] rounded-lg"
              >
                {t.cancel}
              </button>
              <button
                onClick={handleSaveStyle}
                type="button"
                className="px-4 py-1.5 text-xs font-medium btn-primary rounded-lg"
              >
                {t.save}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* QR Code Camera Scanner Modal */}
      <QrScannerModal
        isOpen={showQrScanner}
        onClose={() => setShowQrScanner(false)}
        onScanSuccess={handleQrScanSuccess}
        title={t.scanQrTitle}
        hint={t.scanQrHint}
      />
    </div>
  );
};
