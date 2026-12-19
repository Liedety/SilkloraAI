import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, HardDrive, Trash2, Upload } from 'lucide-react';
import { db } from '../../db';
import { appConfirm, appToast } from '../../components/AppDialog';
import { translations } from '../../i18n';
import type { Language } from '../../types';
import {
  extractBackupTablesFromInput,
  sanitizeSnapshotForExport,
  saveBackupZipToDevice,
} from '../../services/backup/backupService';
import {
  computeStorageBreakdown,
  formatBytesCompact,
  planSceneAssetPrune,
} from '../../services/backup/storageStats';

interface StorageAndBackupPanelProps {
  language: Language;
  appVersion: string;
}

export const StorageAndBackupPanel: React.FC<StorageAndBackupPanelProps> = ({
  language,
  appVersion,
}) => {
  const t = translations[language];
  const [includeScenes, setIncludeScenes] = useState(true);
  const [includeBackgrounds, setIncludeBackgrounds] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [packProgress, setPackProgress] = useState<{ done: number; total: number } | null>(null);

  const characters = useLiveQuery(() => db.characters.toArray()) || [];
  const groups = useLiveQuery(() => db.groups.toArray()) || [];
  const chats = useLiveQuery(() => db.chats.toArray()) || [];
  const messages = useLiveQuery(() => db.messages.toArray()) || [];
  const sceneAssets = useLiveQuery(() => db.sceneAssets.toArray()) || [];

  const breakdown = useMemo(
    () => computeStorageBreakdown({ characters, groups, chats, messages, sceneAssets }),
    [characters, groups, chats, messages, sceneAssets]
  );

  const flashNote = (text: string) => {
    setStatusNote(text);
    setTimeout(() => setStatusNote(null), 3500);
  };

  const handleExportZip = async () => {
    if (isBusy) return;
    setIsBusy(true);
    setPackProgress({ done: 0, total: 1 });
    try {
      const [
        folders,
        memoryNodes,
        memoryEdges,
        apiKeys,
        textStyles,
        settingsRows,
        lorebooks,
        lorebookEntries,
      ] = await Promise.all([
        db.folders.toArray(),
        db.memoryNodes.toArray(),
        db.memoryEdges.toArray(),
        db.apiKeys.toArray(),
        db.textStyles.toArray(),
        db.settings.toArray(),
        db.lorebooks.toArray(),
        db.lorebookEntries.toArray(),
      ]);

      const res = await saveBackupZipToDevice({
        snapshot: sanitizeSnapshotForExport({
          characters,
          folders,
          groups,
          chats,
          messages,
          memoryNodes,
          memoryEdges,
          apiKeys,
          textStyles,
          settings: settingsRows,
          sceneAssets,
          lorebooks,
          lorebookEntries,
        }),
        includeScenes,
        includeBackgrounds,
        appVersion,
        onProgress: (done, total) => setPackProgress({ done, total }),
      });

      flashNote(t.backupSavedSuccess.replace('{file}', res.relativePath || res.fileName));
    } catch (err: any) {
      appToast(err?.message || 'Backup export failed', 'error');
    } finally {
      setIsBusy(false);
      setPackProgress(null);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isBusy) return;

    setIsBusy(true);
    try {
      const restored = await extractBackupTablesFromInput(file);
      await db.transaction('rw', db.tables, async () => {
        if (restored.folders.length) await db.folders.bulkPut(restored.folders);
        if (restored.characters.length) await db.characters.bulkPut(restored.characters);
        if (restored.groups.length) await db.groups.bulkPut(restored.groups);
        if (restored.chats.length) await db.chats.bulkPut(restored.chats);
        if (restored.messages.length) await db.messages.bulkPut(restored.messages);
        if (restored.memoryNodes.length) await db.memoryNodes.bulkPut(restored.memoryNodes);
        if (restored.memoryEdges.length) await db.memoryEdges.bulkPut(restored.memoryEdges);
        if (
          restored.apiKeys.length > 0 &&
          restored.apiKeys.every((k) => Boolean(k.key && k.key.trim()))
        ) {
          await db.apiKeys.bulkPut(restored.apiKeys);
        }
        if (restored.textStyles.length) await db.textStyles.bulkPut(restored.textStyles);
        if (restored.sceneAssets.length) await db.sceneAssets.bulkPut(restored.sceneAssets);
        if (restored.lorebooks.length) await db.lorebooks.bulkPut(restored.lorebooks);
        if (restored.lorebookEntries.length) await db.lorebookEntries.bulkPut(restored.lorebookEntries);
      });
      flashNote(t.backupRestoredSuccess);
    } catch (err: any) {
      appToast(err?.message || 'Restore failed', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const executeSceneCleanup = async (maxAgeDays: number, chatId?: string) => {
    const plan = planSceneAssetPrune({
      assets: sceneAssets,
      messages,
      maxAgeDays,
      chatId,
    });
    if (plan.deleteAssetIds.length === 0) {
      flashNote(t.storageCleanedDone.replace('{count}', '0'));
      return;
    }
    const ok = await appConfirm(
      t.storageConfirmDeleteScenes.replace('{count}', String(plan.deleteAssetIds.length)),
      { danger: true }
    );
    if (!ok) return;

    await db.transaction('rw', [db.sceneAssets, db.messages], async () => {
      await db.sceneAssets.bulkDelete(plan.deleteAssetIds);
      for (const upd of plan.updatedMessages) {
        await db.messages.update(upd.id, {
          sceneAssetIds: upd.sceneAssetIds,
          activeSceneAssetIndex: upd.activeSceneAssetIndex,
        });
      }
    });
    flashNote(t.storageCleanedDone.replace('{count}', String(plan.deleteAssetIds.length)));
  };

  const chatsWithScenes = breakdown.perChat.filter((c) => c.scenesCount > 0 || c.textBytes > 0);

  return (
    <div className="space-y-4">
      {/* Backup Export & Restore */}
      <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-sm font-medium text-[#ededee]">
              <HardDrive className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
              <span>{t.backupSectionTitle}</span>
            </div>
            <p className="text-xs text-silk-400 mt-1">{t.backupSectionDesc}</p>
          </div>
          {statusNote && (
            <span className="text-xs font-medium theme-accent-text shrink-0">{statusNote}</span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
          <label className="flex items-center gap-2 text-xs text-silk-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeScenes}
              onChange={(e) => setIncludeScenes(e.target.checked)}
              className="accent-white"
            />
            <span>{t.backupIncludeScenes}</span>
          </label>
          <label className="flex items-center gap-2 text-xs text-silk-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeBackgrounds}
              onChange={(e) => setIncludeBackgrounds(e.target.checked)}
              className="accent-white"
            />
            <span>{t.backupIncludeBackgrounds}</span>
          </label>
        </div>

        {packProgress && (
          <div className="text-[11px] font-mono text-silk-300 tabular-nums">
            {t.backupStreamingProgress
              .replace('{done}', String(packProgress.done))
              .replace('{total}', String(packProgress.total))}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={handleExportZip}
            className="flex items-center justify-center gap-2 py-2.5 px-3 bg-silk-850 hover:bg-silk-800 disabled:opacity-50 border hairline-border text-[#ededee] rounded-lg text-xs font-medium transition-colors"
          >
            <Download className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
            <span>{t.backupExportBtn} (.zip)</span>
          </button>
          <label className="flex items-center justify-center gap-2 py-2.5 px-3 bg-silk-850 hover:bg-silk-800 border hairline-border text-[#ededee] rounded-lg text-xs font-medium transition-colors cursor-pointer">
            <Upload className="w-4 h-4 text-silk-400" strokeWidth={1.6} />
            <span>{t.backupImportBtn}</span>
            <input
              type="file"
              accept=".zip,.json,application/zip,application/json"
              onChange={handleImportFile}
              className="hidden"
            />
          </label>
        </div>
      </div>

      {/* Storage Breakdown & Scene Cleanup */}
      <div className="p-4 rounded-2xl bg-silk-900 border hairline-border space-y-3">
        <div>
          <div className="text-sm font-medium text-[#ededee]">{t.storageTitle}</div>
          <p className="text-xs text-silk-400 mt-1">{t.storageDesc}</p>
        </div>

        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="p-2.5 bg-silk-950 border hairline-border flex flex-col justify-between">
            <div className="text-[10px] text-silk-400 leading-tight">{t.storageTotalLabel}</div>
            <div className="text-xs font-mono text-[#ededee] tabular-nums mt-1">
              {formatBytesCompact(breakdown.totalBytes)}
            </div>
          </div>
          <div className="p-2.5 bg-silk-950 border hairline-border flex flex-col justify-between">
            <div className="text-[10px] text-silk-400 leading-tight">
              {t.storageScenesLabel} ({breakdown.scenesCount})
            </div>
            <div className="text-xs font-mono text-[#ededee] tabular-nums mt-1">
              {formatBytesCompact(breakdown.scenesBytes)}
            </div>
          </div>
          <div className="p-2.5 bg-silk-950 border hairline-border flex flex-col justify-between">
            <div className="text-[10px] text-silk-400 leading-tight">{t.storageAvatarsLabel}</div>
            <div className="text-xs font-mono text-[#ededee] tabular-nums mt-1">
              {formatBytesCompact(breakdown.avatarsAndBgBytes)}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={breakdown.scenesCount === 0}
            onClick={() => executeSceneCleanup(30)}
            className="px-2.5 py-1.5 bg-silk-850 hover:bg-silk-800 disabled:opacity-40 border hairline-border text-xs text-silk-200"
          >
            {t.storageClean30Days}
          </button>
          <button
            type="button"
            disabled={breakdown.scenesCount === 0}
            onClick={() => executeSceneCleanup(90)}
            className="px-2.5 py-1.5 bg-silk-850 hover:bg-silk-800 disabled:opacity-40 border hairline-border text-xs text-silk-200"
          >
            {t.storageClean90Days}
          </button>
          <button
            type="button"
            disabled={breakdown.scenesCount === 0}
            onClick={() => executeSceneCleanup(0)}
            className="px-2.5 py-1.5 bg-silk-850 hover:bg-silk-800 disabled:opacity-40 border hairline-border text-xs text-rose-300"
          >
            {t.storageCleanAllScenes}
          </button>
        </div>

        {chatsWithScenes.length > 0 && (
          <div className="space-y-1.5 max-h-56 overflow-y-auto pt-1">
            {chatsWithScenes.map((c) => (
              <div
                key={c.chatId}
                className="flex items-center justify-between gap-2 px-3 py-2 bg-silk-950 border hairline-border text-xs"
              >
                <div className="min-w-0">
                  <div className="text-[#ededee] truncate">{c.title}</div>
                  <div className="text-[10px] font-mono text-silk-500 tabular-nums">
                    {formatBytesCompact(c.scenesBytes + c.textBytes)} ({c.scenesCount} img)
                  </div>
                </div>
                {c.scenesCount > 0 && (
                  <button
                    type="button"
                    onClick={() => executeSceneCleanup(0, c.chatId)}
                    className="flex items-center gap-1 px-2 py-1 bg-silk-850 hover:bg-silk-800 border hairline-border text-[11px] text-rose-300 shrink-0"
                  >
                    <Trash2 className="w-3 h-3" strokeWidth={1.6} />
                    <span>{t.storageCleanChatBtn}</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
