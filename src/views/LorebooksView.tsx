import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  BookOpen,
  Download,
  Edit3,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { db } from '../db';
import { appConfirm, appToast } from '../components/AppDialog';
import { translations } from '../i18n';
import type { Language, Lorebook, LorebookEntry, LorebookPosition } from '../types';
import {
  createDefaultLorebook,
  createDefaultLorebookEntry,
} from '../services/lorebook/engine';
import {
  exportStLorebookJson,
  parseStLorebookObject,
} from '../services/lorebook/stFormat';
import { LorebookEntryModal } from './lorebooks/LorebookEntryModal';

interface LorebooksViewProps {
  language: Language;
  onDirtyChange: (dirty: boolean, saveAction?: () => Promise<void>) => void;
}

export const LorebooksView: React.FC<LorebooksViewProps> = ({
  language,
  onDirtyChange,
}) => {
  const t = translations[language];
  const lorebooks = useLiveQuery(() => db.lorebooks.orderBy('updatedAt').reverse().toArray()) || [];
  const allEntries = useLiveQuery(() => db.lorebookEntries.toArray()) || [];

  const [searchQuery, setSearchQuery] = useState('');
  const [editingBookId, setEditingBookId] = useState<string | null>(null);
  const [editorTab, setEditorTab] = useState<'entries' | 'settings'>('entries');
  const [entrySearch, setEntrySearch] = useState('');
  const [editingEntry, setEditingEntry] = useState<LorebookEntry | null>(null);

  const [bookDraft, setBookDraft] = useState<Lorebook | null>(null);
  const bookDraftRef = useRef<Lorebook | null>(null);

  useEffect(() => {
    return () => {
      onDirtyChange(false);
    };
  }, []);

  const entriesByBook = useMemo(() => {
    const map = new Map<string, LorebookEntry[]>();
    for (const e of allEntries) {
      const list = map.get(e.lorebookId) || [];
      list.push(e);
      map.set(e.lorebookId, list);
    }
    for (const [, list] of map.entries()) {
      list.sort((a, b) => (a.order - b.order) || a.id.localeCompare(b.id));
    }
    return map;
  }, [allEntries]);

  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return lorebooks;
    return lorebooks.filter((b) => {
      if (b.name.toLowerCase().includes(q)) return true;
      if ((b.description || '').toLowerCase().includes(q)) return true;
      const list = entriesByBook.get(b.id) || [];
      return list.some(
        (e) =>
          e.comment.toLowerCase().includes(q) ||
          e.keys.some((k) => k.toLowerCase().includes(q))
      );
    });
  }, [lorebooks, entriesByBook, searchQuery]);

  const positionLabel = (pos: LorebookPosition): string => {
    switch (pos) {
      case 'before_char':
        return t.lorebookPosBeforeChar;
      case 'after_char':
        return t.lorebookPosAfterChar;
      case 'em_top':
        return t.lorebookPosEmTop;
      case 'em_bottom':
        return t.lorebookPosEmBottom;
      case 'an_top':
        return t.lorebookPosAnTop;
      case 'an_bottom':
        return t.lorebookPosAnBottom;
      case 'at_depth':
        return t.lorebookPosAtDepth;
      default:
        return pos;
    }
  };

  const handleSaveBook = async () => {
    const draft = bookDraftRef.current;
    if (!draft || !draft.name.trim()) return;
    await db.lorebooks.put({
      ...draft,
      name: draft.name.trim(),
      updatedAt: Date.now(),
    });
    onDirtyChange(false);
  };

  const openBookEditor = (book: Lorebook) => {
    const copy = { ...book };
    setEditingBookId(book.id);
    setBookDraft(copy);
    bookDraftRef.current = copy;
    setEditorTab('entries');
    setEntrySearch('');
    onDirtyChange(false);
  };

  const handleCreateBook = async () => {
    const id = `lb-${Math.random().toString(36).slice(2, 10)}`;
    const defaultName = language === 'ru' ? `Лорбук ${lorebooks.length + 1}` : `Lorebook ${lorebooks.length + 1}`;
    const created = createDefaultLorebook({ id, name: defaultName });
    await db.lorebooks.put(created);
    openBookEditor(created);
  };

  const handleDeleteBook = async (bookId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const ok = await appConfirm(t.confirmDeleteLorebook, { danger: true });
    if (!ok) return;
    await db.lorebookEntries.where('lorebookId').equals(bookId).delete();
    await db.lorebooks.delete(bookId);
    if (editingBookId === bookId) {
      setEditingBookId(null);
      setBookDraft(null);
      onDirtyChange(false);
    }
  };

  const handleExportBook = (book: Lorebook, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const list = entriesByBook.get(book.id) || [];
    const payload = exportStLorebookJson(book, list);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safe = book.name.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'lorebook';
    a.href = url;
    a.download = `${safe}.lorebook.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportBookFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsedJson = JSON.parse(text);
      const baseTitle = file.name.replace(/\.json$/i, '');
      const { book, entries } = parseStLorebookObject(parsedJson, { fallbackName: baseTitle });
      await db.lorebooks.put(book);
      if (entries.length > 0) {
        await db.lorebookEntries.bulkPut(entries);
      }
      openBookEditor(book);
    } catch (err: any) {
      appToast(err?.message || 'Failed to import lorebook JSON', 'error');
    }
  };

  const updateBookDraft = (patch: Partial<Lorebook>) => {
    setBookDraft((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...patch };
      bookDraftRef.current = next;
      return next;
    });
    onDirtyChange(true, handleSaveBook);
  };

  const handleAddEntry = () => {
    if (!editingBookId) return;
    const count = (entriesByBook.get(editingBookId) || []).length;
    const newEntry = createDefaultLorebookEntry(editingBookId, {
      uid: count,
      comment: language === 'ru' ? `Запись ${count + 1}` : `Entry ${count + 1}`,
      order: 100 + count,
    });
    setEditingEntry(newEntry);
  };

  const handleSaveEntry = async (updated: LorebookEntry) => {
    await db.lorebookEntries.put(updated);
    if (bookDraft) {
      await db.lorebooks.update(bookDraft.id, { updatedAt: Date.now() });
    }
    setEditingEntry(null);
  };

  const handleToggleEntry = async (entry: LorebookEntry) => {
    await db.lorebookEntries.update(entry.id, { enabled: !entry.enabled });
  };

  const handleDeleteEntry = async (entryId: string) => {
    await db.lorebookEntries.delete(entryId);
  };

  // Book Editor Screen
  if (editingBookId && bookDraft) {
    const bookEntries = entriesByBook.get(editingBookId) || [];
    const q = entrySearch.trim().toLowerCase();
    const visibleEntries = q
      ? bookEntries.filter(
          (e) =>
            e.comment.toLowerCase().includes(q) ||
            e.content.toLowerCase().includes(q) ||
            e.keys.some((k) => k.toLowerCase().includes(q))
        )
      : bookEntries;

    return (
      <div className="flex flex-col h-full overflow-hidden bg-silk-950 text-[#ededee]">
        {/* Editor Top Header */}
        <div className="px-4 min-[900px]:px-6 py-3 border-b hairline-border bg-silk-900 shrink-0">
          <div className="max-w-4xl mx-auto flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={async () => {
                  await handleSaveBook();
                  setEditingBookId(null);
                  setBookDraft(null);
                }}
                className="p-2 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-silk-300 shrink-0"
              >
                <ArrowLeft className="w-4 h-4" strokeWidth={1.6} />
              </button>
              <div className="min-w-0">
                <h2 className="text-sm font-medium text-[#ededee] truncate">{bookDraft.name}</h2>
                <span className="text-[11px] font-mono text-silk-500 tabular-nums">
                  {t.lorebookEntriesCount.replace('{n}', String(bookEntries.length))}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => handleExportBook(bookDraft)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-xs text-silk-200"
              >
                <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
                <span className="hidden sm:inline">{t.lorebookExportJson}</span>
              </button>
              <button
                type="button"
                onClick={handleSaveBook}
                className="px-3 py-1.5 ui-control-radius btn-primary text-xs font-medium"
              >
                {t.save}
              </button>
            </div>
          </div>
        </div>

        {/* 2-Tab Bar */}
        <div className="border-b hairline-border bg-silk-900 shrink-0">
          <div className="max-w-4xl mx-auto px-4 min-[900px]:px-6 flex items-center gap-1">
            {(
              [
                ['entries', t.lorebookTabEntries],
                ['settings', t.lorebookTabSettings],
              ] as const
            ).map(([tabId, label]) => {
              const active = editorTab === tabId;
              return (
                <button
                  key={tabId}
                  type="button"
                  onClick={() => setEditorTab(tabId)}
                  className={`px-3 py-2.5 text-xs font-medium border-b-2 transition-colors ${
                    active ? 'text-[#ededee]' : 'text-silk-400 hover:text-[#ededee] border-transparent'
                  }`}
                  style={active ? { borderBottomColor: 'var(--theme-accent)' } : undefined}
                >
                  {label}
                  {tabId === 'entries' && (
                    <span className="ml-1.5 font-mono text-[10px] text-silk-500 tabular-nums">
                      {bookEntries.length}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 min-[900px]:px-6 py-4 pb-24">
          <div className="max-w-4xl mx-auto space-y-3">
            {editorTab === 'entries' ? (
              <>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search
                      className="w-3.5 h-3.5 text-silk-500 absolute left-3 top-1/2 -translate-y-1/2"
                      strokeWidth={1.6}
                    />
                    <input
                      type="text"
                      value={entrySearch}
                      onChange={(e) => setEntrySearch(e.target.value)}
                      placeholder={t.lorebooksSearchPlaceholder}
                      className="w-full pl-8 pr-3 py-2 ui-control-radius bg-silk-900 border hairline-border text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddEntry}
                    className="flex items-center gap-1.5 px-3 py-2 ui-control-radius btn-primary text-xs font-medium shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.8} />
                    <span>{t.lorebookAddEntry}</span>
                  </button>
                </div>

                {visibleEntries.length === 0 ? (
                  <div className="p-6 ui-surface-radius bg-silk-900 border hairline-border text-center text-xs text-silk-400">
                    {t.lorebookAddEntry}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {visibleEntries.map((entry) => (
                      <div
                        key={entry.id}
                        className="p-3 ui-surface-radius bg-silk-900 border hairline-border flex items-start justify-between gap-3"
                      >
                        <div
                          className="flex-1 min-w-0 cursor-pointer space-y-1"
                          onClick={() => setEditingEntry(entry)}
                        >
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className={`text-xs font-medium truncate ${
                                entry.enabled ? 'text-[#ededee]' : 'text-silk-500 line-through'
                              }`}
                            >
                              {entry.comment || entry.keys[0] || t.lorebookEntryTitle}
                            </span>
                            {entry.constant && (
                              <span className="px-1.5 py-0.5 ui-control-radius text-[10px] font-mono border border-white/25 bg-silk-850 text-[#ededee]">
                                CONST
                              </span>
                            )}
                            <span className="px-1.5 py-0.5 ui-control-radius text-[10px] font-mono border hairline-border bg-silk-950 text-silk-400">
                              {positionLabel(entry.position)}
                              {entry.position === 'at_depth' ? ` @${entry.depth}` : ''}
                            </span>
                            <span className="text-[10px] font-mono text-silk-500 tabular-nums">
                              #{entry.order}
                            </span>
                          </div>

                          {!entry.constant && entry.keys.length > 0 && (
                            <p className="text-[11px] font-mono text-silk-400 truncate">
                              {entry.keys.slice(0, 6).join(', ')}
                              {entry.keys.length > 6 ? ` +${entry.keys.length - 6}` : ''}
                            </p>
                          )}
                          <p className="text-xs text-silk-400 line-clamp-2 leading-snug">
                            {entry.content}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleToggleEntry(entry)}
                            className={`px-2 py-1 ui-control-radius border text-[10px] font-mono ${
                              entry.enabled
                                ? 'theme-accent-bg text-[var(--theme-on-accent)] border-white/25'
                                : 'bg-silk-950 hairline-border text-silk-500'
                            }`}
                          >
                            {entry.enabled ? 'ON' : 'OFF'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingEntry(entry)}
                            className="p-1.5 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-silk-300"
                          >
                            <Edit3 className="w-3.5 h-3.5" strokeWidth={1.6} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteEntry(entry.id)}
                            className="p-1.5 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-rose-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="space-y-3 ui-card-radius bg-silk-900 border hairline-border p-4">
                <div>
                  <label className="block text-xs font-medium text-silk-300 mb-1">
                    {t.lorebookNameLabel}
                  </label>
                  <input
                    type="text"
                    value={bookDraft.name}
                    onChange={(e) => updateBookDraft({ name: e.target.value })}
                    className="w-full px-3 py-2 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] focus:outline-none focus:border-white/30"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-silk-300 mb-1">
                    {t.lorebookDescLabel}
                  </label>
                  <textarea
                    rows={2}
                    value={bookDraft.description || ''}
                    onChange={(e) => updateBookDraft({ description: e.target.value })}
                    className="w-full px-3 py-2 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] resize-none focus:outline-none focus:border-white/30"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-silk-300 mb-1">
                      {t.lorebookScanDepth}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={64}
                      value={bookDraft.scanDepth}
                      onChange={(e) => updateBookDraft({ scanDepth: Math.max(1, Number(e.target.value) || 4) })}
                      className="w-full px-3 py-2 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-silk-300 mb-1">
                      {t.lorebookBudgetPct}
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={80}
                      value={bookDraft.tokenBudgetPercent}
                      onChange={(e) =>
                        updateBookDraft({
                          tokenBudgetPercent: Math.max(5, Math.min(80, Number(e.target.value) || 25)),
                        })
                      }
                      className="w-full px-3 py-2 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-silk-300 mb-1">
                      {t.lorebookMaxRecSteps}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={bookDraft.maxRecursionSteps}
                      disabled={!bookDraft.recursiveScanning}
                      onChange={(e) =>
                        updateBookDraft({ maxRecursionSteps: Math.max(0, Number(e.target.value) || 0) })
                      }
                      className="w-full px-3 py-2 ui-control-radius bg-silk-950 border hairline-border text-xs text-[#ededee] font-mono tabular-nums disabled:opacity-40"
                    />
                  </div>
                </div>

                <div className="space-y-2 pt-1">
                  <label className="flex items-start gap-2.5 text-xs text-[#ededee] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bookDraft.recursiveScanning}
                      onChange={(e) => updateBookDraft({ recursiveScanning: e.target.checked })}
                      className="mt-0.5 accent-white"
                    />
                    <span>
                      <span className="font-medium block">{t.lorebookRecursive}</span>
                      <span className="text-[11px] text-silk-400">{t.lorebookRecursiveDesc}</span>
                    </span>
                  </label>
                  <label className="flex items-center gap-2.5 text-xs text-silk-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bookDraft.caseSensitive}
                      onChange={(e) => updateBookDraft({ caseSensitive: e.target.checked })}
                      className="accent-white"
                    />
                    <span>{t.lorebookCaseSensitive}</span>
                  </label>
                  <label className="flex items-center gap-2.5 text-xs text-silk-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bookDraft.matchWholeWords}
                      onChange={(e) => updateBookDraft({ matchWholeWords: e.target.checked })}
                      className="accent-white"
                    />
                    <span>{t.lorebookWholeWords}</span>
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>

        {editingEntry && (
          <LorebookEntryModal
            language={language}
            entry={editingEntry}
            onClose={() => setEditingEntry(null)}
            onSave={handleSaveEntry}
          />
        )}
      </div>
    );
  }

  // Lorebook Library List Screen
  return (
    <div className="flex flex-col h-full overflow-hidden bg-silk-950 text-[#ededee]">
      <div className="px-4 min-[900px]:px-6 py-3 border-b hairline-border bg-silk-900 shrink-0">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-2 min-h-9 flex-wrap">
          <h1 className="text-lg font-medium tracking-tight text-[#ededee] flex items-center gap-2">
            <span>{t.navLorebooks}</span>
            <span className="text-xs font-mono text-silk-500 tabular-nums">{lorebooks.length}</span>
          </h1>

          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 px-3 py-1.5 ui-control-radius bg-silk-850 hover:bg-silk-800 border hairline-border text-xs font-medium text-[#ededee] cursor-pointer">
              <Upload className="w-3.5 h-3.5 text-silk-300" strokeWidth={1.6} />
              <span>{t.lorebookImportJson}</span>
              <input
                type="file"
                accept=".json,application/json"
                onChange={handleImportBookFile}
                className="hidden"
              />
            </label>
            <button
              type="button"
              onClick={handleCreateBook}
              className="flex items-center gap-1.5 px-3 py-1.5 ui-control-radius btn-primary text-xs font-medium"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={1.8} />
              <span>{t.lorebookCreate}</span>
            </button>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 min-[900px]:px-6 py-4 pb-24">
        <div className="max-w-6xl mx-auto space-y-4">
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 text-silk-500 absolute left-3 top-1/2 -translate-y-1/2"
              strokeWidth={1.6}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.lorebooksSearchPlaceholder}
              className="w-full pl-8 pr-3 py-2 bg-silk-900 border hairline-border text-xs text-[#ededee] placeholder-silk-500 focus:outline-none focus:border-white/30"
            />
          </div>

          {filteredBooks.length === 0 ? (
            <div className="p-8 ui-card-radius bg-silk-900 border hairline-border flex flex-col items-center justify-center text-center gap-3">
              <BookOpen className="w-7 h-7 text-silk-500" strokeWidth={1.4} />
              <p className="text-xs text-silk-400 max-w-md leading-relaxed">{t.lorebooksEmpty}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredBooks.map((book) => {
                const count = (entriesByBook.get(book.id) || []).length;
                return (
                  <div
                    key={book.id}
                    onClick={() => openBookEditor(book)}
                    className="p-4 ui-card-radius bg-silk-900 border hairline-border hover:border-white/25 cursor-pointer flex flex-col justify-between gap-3 transition-colors"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-medium text-[#ededee] truncate">{book.name}</h3>
                        <span className="px-1.5 py-0.5 ui-control-radius text-[10px] font-mono bg-silk-950 border hairline-border text-silk-300 shrink-0 tabular-nums">
                          {t.lorebookEntriesCount.replace('{n}', String(count))}
                        </span>
                      </div>
                      {book.description && (
                        <p className="text-xs text-silk-400 line-clamp-2 leading-snug">
                          {book.description}
                        </p>
                      )}
                      <div className="text-[11px] font-mono text-silk-500 flex items-center gap-2 pt-0.5">
                        <span>scan {book.scanDepth}</span>
                        <span>|</span>
                        <span>budget {book.tokenBudgetPercent}%</span>
                        {book.recursiveScanning && (
                          <>
                            <span>|</span>
                            <span>rec {book.maxRecursionSteps}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-1.5 pt-2 border-t hairline-border">
                      <button
                        type="button"
                        onClick={(e) => handleExportBook(book, e)}
                        className="p-1.5 bg-silk-850 hover:bg-silk-800 border hairline-border text-silk-300"
                        title={t.lorebookExportJson}
                      >
                        <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openBookEditor(book);
                        }}
                        className="p-1.5 bg-silk-850 hover:bg-silk-800 border hairline-border text-silk-300"
                      >
                        <Edit3 className="w-3.5 h-3.5" strokeWidth={1.6} />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleDeleteBook(book.id, e)}
                        className="p-1.5 bg-silk-850 hover:bg-silk-800 border hairline-border text-rose-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
