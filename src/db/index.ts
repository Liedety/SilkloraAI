import Dexie, { type Table } from 'dexie';
import type {
  Character,
  Folder,
  Group,
  ChatSession,
  ChatMessage,
  MemoryNode,
  MemoryEdge,
  ApiKeyConfig,
  TextStylePreset,
  AppSettings,
  ThemeConfig,
  SceneAsset,
  Lorebook,
  LorebookEntry,
} from '../types';
import { saveCachedTheme } from '../utils/themePersistence.ts';

export class SilkloraDatabase extends Dexie {
  characters!: Table<Character, string>;
  folders!: Table<Folder, string>;
  groups!: Table<Group, string>;
  chats!: Table<ChatSession, string>;
  messages!: Table<ChatMessage, string>;
  memoryNodes!: Table<MemoryNode, string>;
  memoryEdges!: Table<MemoryEdge, string>;
  apiKeys!: Table<ApiKeyConfig, string>;
  textStyles!: Table<TextStylePreset, string>;
  settings!: Table<AppSettings, string>;
  sceneAssets!: Table<SceneAsset, string>;
  lorebooks!: Table<Lorebook, string>;
  lorebookEntries!: Table<LorebookEntry, string>;

  constructor() {
    super('SilkloraAIDatabase');
    this.version(1).stores({
      characters: 'id, name, folderId, createdAt, updatedAt',
      folders: 'id, name, createdAt',
      groups: 'id, name, createdAt, updatedAt',
      chats: 'id, type, targetId, createdAt, updatedAt',
      messages: 'id, chatId, senderId, createdAt',
      memoryNodes: 'id, chatId, type, createdAt',
      memoryEdges: 'id, chatId, source, target',
      apiKeys: 'id, provider, isActive',
      textStyles: 'id, isCustom',
      settings: 'id',
    });
    this.version(2).stores({
      memoryNodes: 'id, chatId, messageId, type, createdAt',
    });
    this.version(3).stores({
      sceneAssets: 'id, chatId, messageId, createdAt',
    });
    this.version(4).stores({
      lorebooks: 'id, name, updatedAt',
      lorebookEntries: 'id, lorebookId, order',
    });
  }
}

export const db = new SilkloraDatabase();

export interface LocalizedStyleDef {
  name: string;
  description: string;
  instruction: string;
}

export const LOCALIZED_DEFAULT_STYLES: Record<'en' | 'ru', Record<string, LocalizedStyleDef>> = {
  en: {
    literary: {
      name: 'Literary Prose',
      description: 'Rich vocabulary, evocative sensory descriptions of surroundings, gestures, atmosphere, and psychological nuance.',
      instruction: 'Write in an expressive, high-literary prose style. Emphasize sensory details (sounds, scents, textures, gazes), atmosphere, and emotional depth. Avoid clichés and artificial formulas.',
    },
    immersive: {
      name: 'Immersive Roleplay',
      description: 'Dynamic interplay between natural speech, bodily action, and immediate character reactions.',
      instruction: 'Act naturally and unpredictably like a real person. React dynamically to your partner’s every movement. Enclose physical actions and descriptions in asterisks *like this*. Write spoken dialogue directly without quotation marks.',
    },
    concise: {
      name: 'Dynamic & Crisp',
      description: 'Fast narrative pace, sharp dialogue, and lively scene tension without overlong descriptions.',
      instruction: 'Keep dialogue and narration fast-paced and crisp. Focus on sharp exchanges, immediate tension, and decisive physical reactions without overlong exposition.',
    },
    gritty: {
      name: 'Dark & Gritty',
      description: 'Raw realism, unvarnished human nature, psychological intensity, and uncensored dark atmosphere.',
      instruction: 'Embrace unvarnished, gritty realism. Do not soften sharp edges; convey raw human nature, exhaustion, roughness, vulnerability, or hidden passion honestly.',
    },
  },
  ru: {
    literary: {
      name: 'Литературный роман',
      description: 'Богатый словарный запас, глубокие описания окружения, жестов, атмосферы и эмоций.',
      instruction: 'Пиши в выразительном литературном стиле высокого качества. Уделяй внимание сенсорным деталям (звуки, запахи, прикосновения, взгляды), атмосфере и психологизму. Избегай клише и шаблонов.',
    },
    immersive: {
      name: 'Иммерсивный отыгрыш',
      description: 'Баланс между живой речью, физическими действиями и реакциями на действия собеседника.',
      instruction: 'Действуй естественно и непредсказуемо, как живой человек. Реагируй на каждое движение собеседника. Выделяй действия и описания звездочками *вот так*. Реплики пиши без кавычек.',
    },
    concise: {
      name: 'Динамичный и лаконичный',
      description: 'Быстрый темп, острые реплики, акцент на динамике сцены.',
      instruction: 'Держи высокий темп повествования. Не растягивай описания, делай упор на острые реплики, напряжение и непосредственные реакции персонажей.',
    },
    gritty: {
      name: 'Мрачный и реалистичный',
      description: 'Сырой реализм, психологическое напряжение, темная атмосфера без цензуры.',
      instruction: 'Используй жесткий, не идеализированный реализм. Не сглаживай острые углы, передавай темные стороны человеческой натуры, физическую усталость, грубость или скрытую страсть.',
    },
  },
};

export function getLocalizedTextStyle(style: TextStylePreset, language: 'en' | 'ru'): TextStylePreset {
  if (style.isCustom) return style;
  const loc = LOCALIZED_DEFAULT_STYLES[language]?.[style.id];
  if (!loc) return style;
  return {
    ...style,
    name: loc.name,
    description: loc.description,
    instruction: loc.instruction,
  };
}

export const DEFAULT_STYLES: TextStylePreset[] = [
  {
    id: 'literary',
    name: 'Literary Prose',
    description: 'Rich vocabulary, evocative sensory descriptions of surroundings, gestures, atmosphere, and psychological nuance.',
    instruction:
      'Write in an expressive, high-literary prose style. Emphasize sensory details (sounds, scents, textures, gazes), atmosphere, and emotional depth. Avoid clichés and artificial formulas.',
    isCustom: false,
  },
  {
    id: 'immersive',
    name: 'Immersive Roleplay',
    description: 'Dynamic interplay between natural speech, bodily action, and immediate character reactions.',
    instruction:
      'Act naturally and unpredictably like a real person. React dynamically to your partner’s every movement. Enclose physical actions and descriptions in asterisks *like this*. Write spoken dialogue directly without quotation marks.',
    isCustom: false,
  },
  {
    id: 'concise',
    name: 'Dynamic & Crisp',
    description: 'Fast narrative pace, sharp dialogue, and lively scene tension without overlong descriptions.',
    instruction:
      'Keep dialogue and narration fast-paced and crisp. Focus on sharp exchanges, immediate tension, and decisive physical reactions without overlong exposition.',
    isCustom: false,
  },
  {
    id: 'gritty',
    name: 'Dark & Gritty',
    description: 'Raw realism, unvarnished human nature, psychological intensity, and uncensored dark atmosphere.',
    instruction:
      'Embrace unvarnished, gritty realism. Do not soften sharp edges; convey raw human nature, exhaustion, roughness, vulnerability, or hidden passion honestly.',
    isCustom: false,
  },
];

export const APP_THEMES: Array<{ id: string; name: string; theme: ThemeConfig }> = [
  {
    id: 'pixel-monochrome',
    name: 'Пиксельный монохром (Pixel Monochrome)',
    theme: {
      id: 'pixel-monochrome',
      name: 'Pixel Monochrome',
      accentColor: '#ffffff',
      actionColor: '#a3a3a3',
      appBgColor: '#000000',
      appSurfaceColor: '#0a0a0a',
      bubbleUserBg: '#141414',
      bubbleBotBg: '#0a0a0a',
      bubbleRadius: 0,
      bubbleOpacity: 1.0,
      fontSize: 15,
      backgroundTint: 0.85,
      fontFamily: 'mono',
      usePixelUiFont: true,
      lineHeight: 'relaxed',
    },
  },
  {
    id: 'graphite-pixel',
    name: 'Графитовый (Graphite Pixel)',
    theme: {
      id: 'graphite-pixel',
      name: 'Graphite Pixel',
      accentColor: '#e5e5e5',
      actionColor: '#a3a3a3',
      appBgColor: '#111111',
      appSurfaceColor: '#181818',
      bubbleUserBg: '#222222',
      bubbleBotBg: '#161616',
      bubbleRadius: 2,
      bubbleOpacity: 0.96,
      fontSize: 15,
      backgroundTint: 0.82,
      fontFamily: 'mono',
      usePixelUiFont: true,
      lineHeight: 'relaxed',
    },
  },
  {
    id: 'amber-crt',
    name: 'Янтарный CRT (Amber CRT)',
    theme: {
      id: 'amber-crt',
      name: 'Amber CRT',
      accentColor: '#e6a957',
      actionColor: '#c49556',
      appBgColor: '#0d0b08',
      appSurfaceColor: '#16120d',
      bubbleUserBg: '#1f1911',
      bubbleBotBg: '#14100b',
      bubbleRadius: 0,
      bubbleOpacity: 0.96,
      fontSize: 15,
      backgroundTint: 0.84,
      fontFamily: 'mono',
      usePixelUiFont: true,
      lineHeight: 'relaxed',
    },
  },
  {
    id: 'phosphor-green',
    name: 'Фосфорный CRT (Phosphor CRT)',
    theme: {
      id: 'phosphor-green',
      name: 'Phosphor CRT',
      accentColor: '#86d993',
      actionColor: '#69ad74',
      appBgColor: '#070c08',
      appSurfaceColor: '#0d150f',
      bubbleUserBg: '#132016',
      bubbleBotBg: '#0b120d',
      bubbleRadius: 0,
      bubbleOpacity: 0.96,
      fontSize: 15,
      backgroundTint: 0.84,
      fontFamily: 'mono',
      usePixelUiFont: true,
      lineHeight: 'relaxed',
    },
  },
];

export const DEFAULT_THEME: ThemeConfig = APP_THEMES[0].theme;

const LEGACY_THEME_MAP: Record<string, string> = {
  'editorial-noir': 'pixel-monochrome',
  'oled-obsidian': 'pixel-monochrome',
  'oled-black': 'pixel-monochrome',
  graphite: 'pixel-monochrome',
  'violet-dark': 'pixel-monochrome',
  'cyberpunk-neon': 'pixel-monochrome',
  'studio-instrument': 'graphite-pixel',
  'sapphire-ocean': 'graphite-pixel',
  'warm-archival': 'amber-crt',
  'amber-sunset': 'amber-crt',
  'crimson-noir': 'amber-crt',
  'emerald-abyss': 'phosphor-green',
};

export async function initDatabaseDefaults() {
  // Upgrade legacy preset IDs onto readable mono + pixel UI geometry while keeping custom user themes intact.
  const existing = await db.settings.get('default');
  if (existing && existing.themeMigration !== 'pixel-monochrome-v5') {
    const curId = existing.theme?.id || '';
    const mappedId = LEGACY_THEME_MAP[curId] || curId;
    const matchingPreset = APP_THEMES.find((p) => p.id === mappedId)?.theme;
    const migratedTheme = matchingPreset
      ? {
          ...matchingPreset,
          fontSize: existing.theme?.fontSize ?? matchingPreset.fontSize,
          backgroundTint: existing.theme?.backgroundTint ?? matchingPreset.backgroundTint,
          lineHeight: existing.theme?.lineHeight ?? matchingPreset.lineHeight,
        }
      : existing.theme;

    await db.settings.update('default', {
      themeMigration: 'pixel-monochrome-v5',
      autoCheckUpdates: existing.autoCheckUpdates ?? true,
      ...(migratedTheme ? { theme: migratedTheme } : {}),
    });
    if (migratedTheme) {
      saveCachedTheme(migratedTheme, undefined, DEFAULT_THEME);
    }
  } else if (existing?.theme) {
    saveCachedTheme(existing.theme, undefined, DEFAULT_THEME);
  }

  const settingsCount = await db.settings.count();
  if (settingsCount === 0) {
    await db.settings.put({
      id: 'default',
      language: 'en',
      textModel: 'deepseek/deepseek-chat',
      visionModel: 'google/gemini-flash-1.5',
      sceneImageModel: '',
      sceneAspectRatio: 'portrait',
      textStyleId: 'immersive',
      theme: DEFAULT_THEME,
      themeMigration: 'pixel-monochrome-v5',
      autoCheckUpdates: true,
      contextWindowSize: 20,
      customSystemPrompt: '',
      customSystemPromptMode: 'augment',
      aiEngineMode: 'cloud',
      localHubUrl: 'http://192.168.1.55:8080/v1',
      showContextIndicator: true,
    });
    saveCachedTheme(DEFAULT_THEME, undefined, DEFAULT_THEME);
  }

  const stylesCount = await db.textStyles.count();
  if (stylesCount === 0) {
    await db.textStyles.bulkPut(DEFAULT_STYLES);
  }

  // Pre-seed default API provider config if empty
  const keysCount = await db.apiKeys.count();
  if (keysCount === 0) {
    await db.apiKeys.put({
      id: 'openrouter-default',
      provider: 'openrouter',
      name: 'OpenRouter (Default)',
      key: '',
      isActive: true,
    });
  }

  // Clean up any previously seeded starter character & starter folder
  try {
    const evelyn = await db.characters.get('char-evelyn');
    if (evelyn) {
      await db.characters.delete('char-evelyn');
      await db.chats.where('targetId').equals('char-evelyn').delete();
    }
    const starterFld = await db.folders.get('fld-starter');
    if (starterFld) {
      await db.folders.delete('fld-starter');
    }
  } catch {
    // ignore
  }
}
