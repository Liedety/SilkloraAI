import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  ApiKeyConfig,
  AppSettings,
  Character,
  ChatMessage,
  ChatSession,
  Folder,
  Group,
  Lorebook,
  LorebookEntry,
  MemoryEdge,
  MemoryNode,
  SceneAsset,
  TextStylePreset,
} from '../../types/index.ts';
import { bytesToBase64 } from '../../utils/imageUtils.ts';
import {
  StreamingZipWriter,
  crc32,
  listZipEntries,
  readZipEntryBytes,
} from './zip.ts';

export interface BackupTablesSnapshot {
  characters: Character[];
  folders: Folder[];
  groups: Group[];
  chats: ChatSession[];
  messages: ChatMessage[];
  memoryNodes: MemoryNode[];
  memoryEdges: MemoryEdge[];
  apiKeys: ApiKeyConfig[];
  textStyles: TextStylePreset[];
  settings: AppSettings[];
  sceneAssets: SceneAsset[];
  lorebooks: Lorebook[];
  lorebookEntries: LorebookEntry[];
}

export interface BackupManifest {
  formatVersion: 2;
  appVersion: string;
  createdAt: number;
  includeScenes: boolean;
  includeBackgrounds: boolean;
  counts: Record<string, number>;
}

interface BackupFileNativePlugin {
  begin(options: { fileName: string; mimeType?: string }): Promise<{ sessionId: string }>;
  append(options: { sessionId: string; data: string }): Promise<void>;
  finish(options: { sessionId: string }): Promise<{ uri: string; relativePath: string }>;
  abort(options: { sessionId: string }): Promise<void>;
}

const BackupFileNative = registerPlugin<BackupFileNativePlugin>('BackupFile');

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder('utf-8');

const DATA_URL_RE = /^data:([^;]+);base64,(.+)$/i;

function mimeToExt(mime: string): string {
  const m = mime.toLowerCase();
  if (m.includes('webp')) return 'webp';
  if (m.includes('png')) return 'png';
  if (m.includes('gif')) return 'gif';
  if (m.includes('bmp')) return 'bmp';
  return 'jpg';
}

function extToMime(ext: string): string {
  const e = ext.toLowerCase();
  if (e === 'webp') return 'image/webp';
  if (e === 'png') return 'image/png';
  if (e === 'gif') return 'image/gif';
  if (e === 'bmp') return 'image/bmp';
  return 'image/jpeg';
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function hashMediaBytes(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const digest = await globalThis.crypto.subtle.digest('SHA-1', bytes as unknown as BufferSource);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  const c = crc32(bytes).toString(16).padStart(8, '0');
  const lenHex = bytes.byteLength.toString(16).padStart(8, '0');
  return `${c}${lenHex}`;
}

export function sanitizeSnapshotForExport(snapshot: BackupTablesSnapshot): BackupTablesSnapshot {
  return {
    ...snapshot,
    apiKeys: [],
    settings: (snapshot.settings || []).map((row) => {
      const { localHubKey: _omitKey, ...rest } = row;
      return rest as AppSettings;
    }),
  };
}

export async function streamBackupSnapshotToZip(params: {
  snapshot: BackupTablesSnapshot;
  includeScenes?: boolean;
  includeBackgrounds?: boolean;
  appVersion: string;
  onChunk: (chunk: Uint8Array) => Promise<void> | void;
  onProgress?: (done: number, total: number) => void;
}): Promise<{ manifest: BackupManifest; uniqueMediaCount: number }> {
  const {
    snapshot: rawSnapshot,
    includeScenes = true,
    includeBackgrounds = true,
    appVersion,
    onChunk,
    onProgress,
  } = params;
  const snapshot = sanitizeSnapshotForExport(rawSnapshot);

  const mediaQueue: Array<{ path: string; bytes: Uint8Array }> = [];
  const dataUrlToZipRef = new Map<string, string>();
  const seenPaths = new Set<string>();

  const registerDataUrl = async (val?: string | null): Promise<string | undefined> => {
    if (!val || typeof val !== 'string') return val || undefined;
    const trimmed = val.trim();
    const match = trimmed.match(DATA_URL_RE);
    if (!match) return val;
    const mime = match[1].toLowerCase();
    if (mime.includes('svg')) return val;
    const cached = dataUrlToZipRef.get(trimmed);
    if (cached) return cached;

    const bytes = base64ToUint8Array(match[2]);
    const digest = await hashMediaBytes(bytes);
    const ext = mimeToExt(mime);
    const relPath = `media/${digest}.${ext}`;
    const ref = `zip://${relPath}`;
    dataUrlToZipRef.set(trimmed, ref);
    if (!seenPaths.has(relPath)) {
      seenPaths.add(relPath);
      mediaQueue.push({ path: relPath, bytes });
    }
    return ref;
  };

  const characters: Character[] = [];
  for (const ch of snapshot.characters) {
    const copy: Character = {
      ...ch,
      avatar: (await registerDataUrl(ch.avatar)) || ch.avatar,
      chatBackground: includeBackgrounds ? await registerDataUrl(ch.chatBackground) : undefined,
      chatBackgroundOffset: includeBackgrounds ? ch.chatBackgroundOffset : undefined,
      emotions: ch.emotions
        ? await Promise.all(
            ch.emotions.map(async (em) => ({
              ...em,
              avatar: (await registerDataUrl(em.avatar)) || em.avatar,
            }))
          )
        : undefined,
      imageGen: ch.imageGen
        ? {
            ...ch.imageGen,
            referenceImages: ch.imageGen.referenceImages
              ? await Promise.all(
                  ch.imageGen.referenceImages.map(async (r) => (await registerDataUrl(r)) || r)
                )
              : undefined,
          }
        : undefined,
    };
    characters.push(copy);
  }

  const groups: Group[] = [];
  for (const grp of snapshot.groups) {
    groups.push({
      ...grp,
      avatar: grp.avatar ? await registerDataUrl(grp.avatar) : undefined,
      chatBackground: includeBackgrounds ? await registerDataUrl(grp.chatBackground) : undefined,
      chatBackgroundOffset: includeBackgrounds ? grp.chatBackgroundOffset : undefined,
    });
  }

  const messages: ChatMessage[] = [];
  for (const msg of snapshot.messages) {
    messages.push({
      ...msg,
      senderAvatar: msg.senderAvatar ? await registerDataUrl(msg.senderAvatar) : undefined,
      image: msg.image ? await registerDataUrl(msg.image) : undefined,
      ...(includeScenes ? {} : { sceneAssetIds: undefined, activeSceneAssetIndex: undefined }),
    });
  }

  const sceneAssets: SceneAsset[] = [];
  if (includeScenes) {
    for (const asset of snapshot.sceneAssets) {
      sceneAssets.push({
        ...asset,
        imageData: (await registerDataUrl(asset.imageData)) || asset.imageData,
      });
    }
  }

  const tableFiles: Array<[string, unknown]> = [
    ['data/characters.json', characters],
    ['data/folders.json', snapshot.folders],
    ['data/groups.json', groups],
    ['data/chats.json', snapshot.chats],
    ['data/messages.json', messages],
    ['data/memoryNodes.json', snapshot.memoryNodes],
    ['data/memoryEdges.json', snapshot.memoryEdges],
    ['data/apiKeys.json', snapshot.apiKeys],
    ['data/textStyles.json', snapshot.textStyles],
    ['data/settings.json', snapshot.settings],
    ['data/sceneAssets.json', sceneAssets],
    ['data/lorebooks.json', snapshot.lorebooks],
    ['data/lorebookEntries.json', snapshot.lorebookEntries],
  ];

  const manifest: BackupManifest = {
    formatVersion: 2,
    appVersion,
    createdAt: Date.now(),
    includeScenes,
    includeBackgrounds,
    counts: {
      characters: characters.length,
      folders: snapshot.folders.length,
      groups: groups.length,
      chats: snapshot.chats.length,
      messages: messages.length,
      memoryNodes: snapshot.memoryNodes.length,
      memoryEdges: snapshot.memoryEdges.length,
      apiKeys: snapshot.apiKeys.length,
      textStyles: snapshot.textStyles.length,
      settings: snapshot.settings.length,
      sceneAssets: sceneAssets.length,
      lorebooks: snapshot.lorebooks.length,
      lorebookEntries: snapshot.lorebookEntries.length,
    },
  };

  const totalSteps = 1 + tableFiles.length + mediaQueue.length;
  let doneSteps = 0;

  // Buffer chunks up to ~512KB so native bridges are not spammed with tiny writes
  let pendingChunks: Uint8Array[] = [];
  let pendingBytes = 0;
  const FLUSH_THRESHOLD = 512 * 1024;

  const flushBuffered = async () => {
    if (pendingBytes === 0) return;
    if (pendingChunks.length === 1) {
      await onChunk(pendingChunks[0]);
    } else {
      const merged = new Uint8Array(pendingBytes);
      let off = 0;
      for (const c of pendingChunks) {
        merged.set(c, off);
        off += c.byteLength;
      }
      await onChunk(merged);
    }
    pendingChunks = [];
    pendingBytes = 0;
  };

  const writer = new StreamingZipWriter(async (chunk) => {
    pendingChunks.push(chunk);
    pendingBytes += chunk.byteLength;
    if (pendingBytes >= FLUSH_THRESHOLD) {
      await flushBuffered();
    }
  });

  await writer.addFile('manifest.json', utf8Enc.encode(JSON.stringify(manifest, null, 2)));
  onProgress?.(++doneSteps, totalSteps);

  for (const [path, payload] of tableFiles) {
    await writer.addFile(path, utf8Enc.encode(JSON.stringify(payload)));
    onProgress?.(++doneSteps, totalSteps);
  }

  for (const m of mediaQueue) {
    await writer.addFile(m.path, m.bytes);
    onProgress?.(++doneSteps, totalSteps);
  }

  await writer.finish();
  await flushBuffered();

  return { manifest, uniqueMediaCount: mediaQueue.length };
}

export async function extractBackupTablesFromInput(
  input: Blob | Uint8Array
): Promise<BackupTablesSnapshot> {
  const sliceHead = async (): Promise<Uint8Array> => {
    if (input instanceof Uint8Array) return input.subarray(0, 4);
    return new Uint8Array(await input.slice(0, 4).arrayBuffer());
  };
  const head = await sliceHead();
  const isZip =
    head.byteLength >= 4 &&
    head[0] === 0x50 &&
    head[1] === 0x4b &&
    (head[2] === 0x03 || head[2] === 0x05);

  if (!isZip) {
    const rawText =
      input instanceof Uint8Array
        ? utf8Dec.decode(input)
        : await input.text();
    const parsed = JSON.parse(rawText);
    const data =
      parsed?.data && typeof parsed.data === 'object'
        ? parsed.data
        : parsed;
    if (!data || typeof data !== 'object' || !Array.isArray(data.characters)) {
      throw new Error('Invalid legacy JSON backup format');
    }
    return {
      characters: Array.isArray(data.characters) ? data.characters : [],
      folders: Array.isArray(data.folders) ? data.folders : [],
      groups: Array.isArray(data.groups) ? data.groups : [],
      chats: Array.isArray(data.chats) ? data.chats : [],
      messages: Array.isArray(data.messages) ? data.messages : [],
      memoryNodes: Array.isArray(data.memoryNodes) ? data.memoryNodes : [],
      memoryEdges: Array.isArray(data.memoryEdges) ? data.memoryEdges : [],
      apiKeys: Array.isArray(data.apiKeys) ? data.apiKeys : [],
      textStyles: Array.isArray(data.textStyles) ? data.textStyles : [],
      settings: Array.isArray(data.settings)
        ? data.settings
        : (data.settings && typeof data.settings === 'object' ? [data.settings] : []),
      sceneAssets: Array.isArray(data.sceneAssets) ? data.sceneAssets : [],
      lorebooks: Array.isArray(data.lorebooks) ? data.lorebooks : [],
      lorebookEntries: Array.isArray(data.lorebookEntries) ? data.lorebookEntries : [],
    };
  }

  const { source, entries } = await listZipEntries(input);
  const mediaCache = new Map<string, string>();

  const readJsonTable = async <T>(path: string): Promise<T[]> => {
    const meta = entries.get(path);
    if (!meta) return [];
    const bytes = await readZipEntryBytes(source, meta);
    const parsed = JSON.parse(utf8Dec.decode(bytes));
    return Array.isArray(parsed) ? parsed : [];
  };

  const resolveMediaRef = async (val?: string | null): Promise<string | undefined> => {
    if (!val || typeof val !== 'string') return val || undefined;
    if (!val.startsWith('zip://')) return val;
    const cached = mediaCache.get(val);
    if (cached) return cached;
    const relPath = val.slice(6);
    const meta = entries.get(relPath);
    if (!meta) return val;
    const bytes = await readZipEntryBytes(source, meta);
    const ext = relPath.split('.').pop() || 'jpg';
    const dataUrl = `data:${extToMime(ext)};base64,${bytesToBase64(bytes)}`;
    mediaCache.set(val, dataUrl);
    return dataUrl;
  };

  const characters = await readJsonTable<Character>('data/characters.json');
  for (const ch of characters) {
    ch.avatar = (await resolveMediaRef(ch.avatar)) || ch.avatar;
    if (ch.chatBackground) ch.chatBackground = await resolveMediaRef(ch.chatBackground);
    if (Array.isArray(ch.emotions)) {
      for (const em of ch.emotions) {
        em.avatar = (await resolveMediaRef(em.avatar)) || em.avatar;
      }
    }
    if (ch.imageGen?.referenceImages) {
      ch.imageGen.referenceImages = await Promise.all(
        ch.imageGen.referenceImages.map(async (r) => (await resolveMediaRef(r)) || r)
      );
    }
  }

  const groups = await readJsonTable<Group>('data/groups.json');
  for (const grp of groups) {
    if (grp.avatar) grp.avatar = await resolveMediaRef(grp.avatar);
    if (grp.chatBackground) grp.chatBackground = await resolveMediaRef(grp.chatBackground);
  }

  const messages = await readJsonTable<ChatMessage>('data/messages.json');
  for (const msg of messages) {
    if (msg.senderAvatar) msg.senderAvatar = await resolveMediaRef(msg.senderAvatar);
    if (msg.image) msg.image = await resolveMediaRef(msg.image);
  }

  const sceneAssets = await readJsonTable<SceneAsset>('data/sceneAssets.json');
  for (const asset of sceneAssets) {
    asset.imageData = (await resolveMediaRef(asset.imageData)) || asset.imageData;
  }

  return {
    characters,
    folders: await readJsonTable<Folder>('data/folders.json'),
    groups,
    chats: await readJsonTable<ChatSession>('data/chats.json'),
    messages,
    memoryNodes: await readJsonTable<MemoryNode>('data/memoryNodes.json'),
    memoryEdges: await readJsonTable<MemoryEdge>('data/memoryEdges.json'),
    apiKeys: await readJsonTable<ApiKeyConfig>('data/apiKeys.json'),
    textStyles: await readJsonTable<TextStylePreset>('data/textStyles.json'),
    settings: await readJsonTable<AppSettings>('data/settings.json'),
    sceneAssets,
    lorebooks: await readJsonTable<Lorebook>('data/lorebooks.json'),
    lorebookEntries: await readJsonTable<LorebookEntry>('data/lorebookEntries.json'),
  };
}

export async function saveBackupZipToDevice(params: {
  snapshot: BackupTablesSnapshot;
  includeScenes: boolean;
  includeBackgrounds: boolean;
  appVersion: string;
  onProgress?: (done: number, total: number) => void;
}): Promise<{ fileName: string; relativePath?: string }> {
  const stamp = new Date().toISOString().slice(0, 10);
  const fileName = `silklora-backup-${stamp}.zip`;
  const isAndroidNative =
    typeof Capacitor?.isNativePlatform === 'function' &&
    Capacitor.isNativePlatform() &&
    Capacitor.getPlatform() === 'android';

  if (isAndroidNative) {
    const { sessionId } = await BackupFileNative.begin({
      fileName,
      mimeType: 'application/zip',
    });
    try {
      await streamBackupSnapshotToZip({
        snapshot: params.snapshot,
        includeScenes: params.includeScenes,
        includeBackgrounds: params.includeBackgrounds,
        appVersion: params.appVersion,
        onProgress: params.onProgress,
        onChunk: async (chunk) => {
          await BackupFileNative.append({
            sessionId,
            data: bytesToBase64(chunk),
          });
        },
      });
      const res = await BackupFileNative.finish({ sessionId });
      return { fileName, relativePath: res?.relativePath };
    } catch (err) {
      await BackupFileNative.abort({ sessionId }).catch(() => {});
      throw err;
    }
  }

  const blobParts: BlobPart[] = [];
  await streamBackupSnapshotToZip({
    snapshot: params.snapshot,
    includeScenes: params.includeScenes,
    includeBackgrounds: params.includeBackgrounds,
    appVersion: params.appVersion,
    onProgress: params.onProgress,
    onChunk: (chunk) => {
      blobParts.push(chunk as unknown as BlobPart);
    },
  });
  const blob = new Blob(blobParts, { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { fileName };
}
