import type {
  Character,
  ChatMessage,
  ChatSession,
  Group,
  SceneAsset,
} from '../../types/index.ts';

export interface ChatStorageEntry {
  chatId: string;
  title: string;
  type: 'character' | 'group';
  scenesCount: number;
  scenesBytes: number;
  textBytes: number;
}

export interface StorageBreakdown {
  totalBytes: number;
  scenesBytes: number;
  avatarsAndBgBytes: number;
  textBytes: number;
  scenesCount: number;
  perChat: ChatStorageEntry[];
}

function byteLen(str?: string | null): number {
  if (!str) return 0;
  return str.length;
}

export function computeStorageBreakdown(params: {
  characters: Character[];
  groups: Group[];
  chats: ChatSession[];
  messages: ChatMessage[];
  sceneAssets: SceneAsset[];
}): StorageBreakdown {
  const { characters, groups, chats, messages, sceneAssets } = params;

  let avatarsAndBgBytes = 0;
  for (const c of characters) {
    avatarsAndBgBytes += byteLen(c.avatar) + byteLen(c.chatBackground);
    for (const em of c.emotions || []) avatarsAndBgBytes += byteLen(em.avatar);
    for (const r of c.imageGen?.referenceImages || []) avatarsAndBgBytes += byteLen(r);
  }
  for (const g of groups) {
    avatarsAndBgBytes += byteLen(g.avatar) + byteLen(g.chatBackground);
  }

  const perChatMap = new Map<string, ChatStorageEntry>();
  for (const chat of chats) {
    perChatMap.set(chat.id, {
      chatId: chat.id,
      title: chat.title || chat.targetId,
      type: chat.type,
      scenesCount: 0,
      scenesBytes: 0,
      textBytes: byteLen(chat.rollingSummary) + byteLen(chat.chatDirectives),
    });
  }

  let totalTextBytes = 0;
  for (const msg of messages) {
    const msgSize =
      byteLen(msg.image) +
      (msg.variants || []).reduce(
        (s, v) => s + byteLen(v.text) + byteLen(v.thought),
        0
      );
    totalTextBytes += msgSize;
    const entry = perChatMap.get(msg.chatId);
    if (entry) {
      entry.textBytes += msgSize;
    }
  }

  let scenesBytes = 0;
  for (const asset of sceneAssets) {
    const sz = byteLen(asset.imageData) + byteLen(asset.prompt);
    scenesBytes += sz;
    const entry = perChatMap.get(asset.chatId);
    if (entry) {
      entry.scenesCount += 1;
      entry.scenesBytes += sz;
    }
  }

  const perChat = [...perChatMap.values()].sort(
    (a, b) => (b.scenesBytes + b.textBytes) - (a.scenesBytes + a.textBytes)
  );

  return {
    totalBytes: scenesBytes + avatarsAndBgBytes + totalTextBytes,
    scenesBytes,
    avatarsAndBgBytes,
    textBytes: totalTextBytes,
    scenesCount: sceneAssets.length,
    perChat,
  };
}

export function planSceneAssetPrune(params: {
  assets: SceneAsset[];
  messages: ChatMessage[];
  maxAgeDays: number; // 0 = all matching assets
  chatId?: string;
  now?: number;
}): {
  deleteAssetIds: string[];
  updatedMessages: Array<{
    id: string;
    sceneAssetIds: string[] | undefined;
    activeSceneAssetIndex: number | undefined;
  }>;
} {
  const { assets, messages, maxAgeDays, chatId, now = Date.now() } = params;
  const cutoff = maxAgeDays > 0 ? now - maxAgeDays * 86_400_000 : Infinity;

  const deleteSet = new Set<string>();
  for (const a of assets) {
    if (chatId && a.chatId !== chatId) continue;
    if (maxAgeDays === 0 || (a.createdAt || 0) < cutoff) {
      deleteSet.add(a.id);
    }
  }

  if (deleteSet.size === 0) {
    return { deleteAssetIds: [], updatedMessages: [] };
  }

  const updatedMessages: Array<{
    id: string;
    sceneAssetIds: string[] | undefined;
    activeSceneAssetIndex: number | undefined;
  }> = [];

  for (const m of messages) {
    if (!m.sceneAssetIds || m.sceneAssetIds.length === 0) continue;
    if (!m.sceneAssetIds.some((id) => deleteSet.has(id))) continue;

    const nextIds = m.sceneAssetIds.filter((id) => !deleteSet.has(id));
    if (nextIds.length === 0) {
      updatedMessages.push({
        id: m.id,
        sceneAssetIds: undefined,
        activeSceneAssetIndex: undefined,
      });
    } else {
      const prevIdx = Number.isFinite(Number(m.activeSceneAssetIndex))
        ? Number(m.activeSceneAssetIndex)
        : 0;
      const clampedIdx = Math.max(0, Math.min(prevIdx, nextIds.length - 1));
      updatedMessages.push({
        id: m.id,
        sceneAssetIds: nextIds,
        activeSceneAssetIndex: clampedIdx,
      });
    }
  }

  return {
    deleteAssetIds: [...deleteSet],
    updatedMessages,
  };
}

export function formatBytesCompact(bytes: number): string {
  const b = Math.max(0, bytes);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}
