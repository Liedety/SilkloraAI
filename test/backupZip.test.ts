import test from 'node:test';
import assert from 'node:assert/strict';

import {
  crc32,
  listZipEntries,
  readZipEntryBytes,
} from '../src/services/backup/zip.ts';
import {
  extractBackupTablesFromInput,
  sanitizeSnapshotForExport,
  streamBackupSnapshotToZip,
  type BackupTablesSnapshot,
} from '../src/services/backup/backupService.ts';
import {
  computeStorageBreakdown,
  planSceneAssetPrune,
} from '../src/services/backup/storageStats.ts';

test('crc32 matches standard IEEE 802.3 vector', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(crc32(bytes), 0xcbf43926);
});

test('listZipEntries and readZipEntryBytes extract Python DEFLATE fixture cleanly', async () => {
  const fixtureB64 =
    'UEsDBBQAAAAIAKcRjV2gE+dlIwAAACAAAAAJAAAAaGVsbG8udHh0uzD/YsOFHRc2Xdh6sUkhODMnOye/KNHRU8HF1c3HMcRVEQBQSwMEFAAAAAgApxGNXZBf1KcNAAAACwAAABAAAABuZXN0ZWQvZGF0YS5qc29uq1bKz1ayKikqTa0FAFBLAQIUAxQAAAAIAKcRjV2gE+dlIwAAACAAAAAJAAAAAAAAAAAAAACAAQAAAABoZWxsby50eHRQSwECFAMUAAAACACnEY1dkF/Upw0AAAALAAAAEAAAAAAAAAAAAAAAgAFKAAAAbmVzdGVkL2RhdGEuanNvblBLBQYAAAAAAgACAHUAAACFAAAAAAA=';
  const bin = Uint8Array.from(atob(fixtureB64), (c) => c.charCodeAt(0));

  const { source, entries } = await listZipEntries(bin);
  assert.equal(entries.size, 2);

  const hello = await readZipEntryBytes(source, entries.get('hello.txt')!);
  assert.equal(new TextDecoder().decode(hello), 'Привет SilkloraAI DEFLATE!');

  const nested = await readZipEntryBytes(source, entries.get('nested/data.json')!);
  assert.equal(new TextDecoder().decode(nested), '{"ok":true}');
});

test('streamBackupSnapshotToZip round-trips media deduplication, lorebooks, options, and legacy JSON', async () => {
  const sharedImg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
  const sceneImg = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
  const snapshot: BackupTablesSnapshot = {
    characters: [
      {
        id: 'c1',
        name: 'Alice',
        description: 'Bio',
        avatar: sharedImg,
        chatBackground: sharedImg,
        greetingEnabled: true,
        emotions: [{ id: 'e1', name: 'happy', avatar: sharedImg }],
        lorebookIds: ['lb1'],
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    folders: [],
    groups: [],
    chats: [
      {
        id: 'ch1',
        title: 'Alice Chat',
        type: 'character',
        targetId: 'c1',
        thoughtsEnabled: false,
        relationships: {},
        lorebookIds: ['lb1'],
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    messages: [
      {
        id: 'm1',
        chatId: 'ch1',
        senderId: 'c1',
        senderName: 'Alice',
        variants: [{ text: 'Hello', timestamp: 1 }],
        activeVariantIndex: 0,
        sceneAssetIds: ['sa1'],
        activeSceneAssetIndex: 0,
        createdAt: 1,
      },
    ],
    memoryNodes: [],
    memoryEdges: [],
    apiKeys: [
      {
        id: 'k1',
        provider: 'openrouter',
        name: 'Secret',
        key: 'sk-secret-value',
        isActive: true,
      },
    ],
    textStyles: [],
    settings: [
      {
        id: 'default',
        language: 'ru',
        textModel: 'deepseek/deepseek-chat',
        visionModel: 'google/gemini-flash-1.5',
        textStyleId: 'immersive',
        theme: {} as any,
        contextWindowSize: 20,
        localHubUrl: 'http://192.168.1.10:8080/v1',
        localHubKey: 'ABCD-EFGH-JKLM',
      },
    ],
    sceneAssets: [
      {
        id: 'sa1',
        chatId: 'ch1',
        messageId: 'm1',
        imageData: sceneImg,
        prompt: 'portrait',
        createdAt: 100,
      },
    ],
    lorebooks: [
      {
        id: 'lb1',
        name: 'World Lore',
        scanDepth: 4,
        tokenBudgetPercent: 25,
        recursiveScanning: true,
        maxRecursionSteps: 3,
        caseSensitive: false,
        matchWholeWords: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    lorebookEntries: [
      {
        id: 'le1',
        lorebookId: 'lb1',
        keys: ['magic'],
        secondaryKeys: [],
        selectiveLogic: 'and_any',
        comment: 'Magic',
        content: 'Magic costs stamina.',
        enabled: true,
        constant: false,
        order: 100,
        position: 'after_char',
        depth: 4,
        role: 'system',
        probability: 100,
        useProbability: true,
        group: '',
        groupOverride: false,
        groupWeight: 100,
        preventRecursion: false,
        excludeRecursion: false,
        delayUntilRecursion: 0,
        sticky: 0,
        cooldown: 0,
        delay: 0,
      },
    ],
  };

  // Full export deduplicates sharedImg across avatar, chatBackground, and emotion
  const chunksFull: Uint8Array[] = [];
  const resFull = await streamBackupSnapshotToZip({
    snapshot,
    includeScenes: true,
    includeBackgrounds: true,
    appVersion: '2.2.0',
    onChunk: (c) => {
      chunksFull.push(c);
    },
  });
  assert.equal(resFull.uniqueMediaCount, 2); // sharedImg + sceneImg
  const totalLen = chunksFull.reduce((s, c) => s + c.byteLength, 0);
  const fullBytes = new Uint8Array(totalLen);
  let off = 0;
  for (const c of chunksFull) {
    fullBytes.set(c, off);
    off += c.byteLength;
  }

  const sanitized = sanitizeSnapshotForExport(snapshot);
  assert.deepEqual(sanitized.apiKeys, []);
  assert.equal(sanitized.settings[0].localHubKey, undefined);

  const restored = await extractBackupTablesFromInput(fullBytes);
  assert.deepEqual(restored.apiKeys, []);
  assert.equal(restored.settings[0].localHubKey, undefined);
  assert.equal(restored.characters[0].avatar, sharedImg);
  assert.equal(restored.characters[0].emotions?.[0].avatar, sharedImg);
  assert.equal(restored.sceneAssets[0].imageData, sceneImg);
  assert.equal(restored.lorebooks.length, 1);
  assert.equal(restored.lorebookEntries.length, 1);

  // Exclude scenes & backgrounds
  const chunksTrimmed: Uint8Array[] = [];
  const resTrimmed = await streamBackupSnapshotToZip({
    snapshot,
    includeScenes: false,
    includeBackgrounds: false,
    appVersion: '2.2.0',
    onChunk: (c) => {
      chunksTrimmed.push(c);
    },
  });
  assert.equal(resTrimmed.uniqueMediaCount, 1); // only sharedImg avatar/emotion, no sceneImg
  const tBytes = new Uint8Array(chunksTrimmed.reduce((s, c) => s + c.byteLength, 0));
  let toff = 0;
  for (const c of chunksTrimmed) {
    tBytes.set(c, toff);
    toff += c.byteLength;
  }
  const restoredTrimmed = await extractBackupTablesFromInput(tBytes);
  assert.equal(restoredTrimmed.sceneAssets.length, 0);
  assert.equal(restoredTrimmed.characters[0].chatBackground, undefined);
  assert.equal(restoredTrimmed.messages[0].sceneAssetIds, undefined);

  // Legacy JSON compatibility (v2.1.1 top-level backup without lorebooks tables)
  const legacyJson = new TextEncoder().encode(
    JSON.stringify({
      app: 'SilkloraAI',
      version: '2.1.1',
      exportedAt: new Date().toISOString(),
      characters: snapshot.characters,
      chats: snapshot.chats,
      messages: snapshot.messages,
    })
  );
  const restoredLegacy = await extractBackupTablesFromInput(legacyJson);
  assert.equal(restoredLegacy.characters.length, 1);
  assert.deepEqual(restoredLegacy.lorebooks, []);
});

test('planSceneAssetPrune and computeStorageBreakdown keep ChatMessage sceneAssetIds consistent', () => {
  const now = 200 * 86_400_000;
  const oldAsset = {
    id: 'sa-old',
    chatId: 'ch1',
    messageId: 'm1',
    imageData: 'x'.repeat(1000),
    prompt: 'old',
    createdAt: now - 40 * 86_400_000,
  };
  const freshAsset = {
    id: 'sa-new',
    chatId: 'ch1',
    messageId: 'm1',
    imageData: 'y'.repeat(500),
    prompt: 'new',
    createdAt: now - 5 * 86_400_000,
  };
  const msg = {
    id: 'm1',
    chatId: 'ch1',
    senderId: 'c1',
    senderName: 'Alice',
    variants: [{ text: 'hi', timestamp: 1 }],
    activeVariantIndex: 0,
    sceneAssetIds: ['sa-old', 'sa-new'],
    activeSceneAssetIndex: 1,
    createdAt: 1,
  };

  const stats = computeStorageBreakdown({
    characters: [],
    groups: [],
    chats: [
      {
        id: 'ch1',
        title: 'Alice',
        type: 'character',
        targetId: 'c1',
        thoughtsEnabled: false,
        relationships: {},
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    messages: [msg],
    sceneAssets: [oldAsset, freshAsset],
  });
  assert.equal(stats.scenesCount, 2);
  assert.equal(stats.scenesBytes, 1506);

  const plan = planSceneAssetPrune({
    assets: [oldAsset, freshAsset],
    messages: [msg],
    maxAgeDays: 30,
    now,
  });
  assert.deepEqual(plan.deleteAssetIds, ['sa-old']);
  assert.equal(plan.updatedMessages.length, 1);
  assert.deepEqual(plan.updatedMessages[0].sceneAssetIds, ['sa-new']);
  assert.equal(plan.updatedMessages[0].activeSceneAssetIndex, 0);
});
