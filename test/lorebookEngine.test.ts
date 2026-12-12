import test from 'node:test';
import assert from 'node:assert/strict';

import type { ChatMessage, Lorebook, LorebookEntry } from '../src/types/index.ts';
import {
  activateEntries,
  collectActiveLorebooks,
  createDefaultLorebook,
  createDefaultLorebookEntry,
  matchLoreKey,
} from '../src/services/lorebook/engine.ts';

function msg(id: string, text: string, senderId = 'user'): ChatMessage {
  return {
    id,
    chatId: 'chat-1',
    senderId,
    senderName: senderId === 'user' ? 'Player' : 'Bot',
    variants: [{ text, timestamp: 1 }],
    activeVariantIndex: 0,
    createdAt: 1,
  };
}

test('matchLoreKey supports whole words, Russian declensions, and regex literals', () => {
  assert.equal(
    matchLoreKey('Академия', 'Мы подошли к воротам Академии на рассвете.', {
      caseSensitive: false,
      matchWholeWords: true,
    }),
    true
  );
  assert.equal(
    matchLoreKey('капитан', 'Она отдала приказ капитану охраны.', {
      caseSensitive: false,
      matchWholeWords: true,
    }),
    true
  );
  assert.equal(
    matchLoreKey('мир', 'Это был мирный договор.', {
      caseSensitive: false,
      matchWholeWords: true,
    }),
    false
  );
  assert.equal(
    matchLoreKey('/красн(ый|ого|ому)\\s+орден/i', 'Знамя Красного Ордена развевалось над башней.', {
      caseSensitive: false,
      matchWholeWords: true,
    }),
    true
  );
});

test('selectiveLogic handles all 4 modes accurately', () => {
  const book = createDefaultLorebook({ id: 'b1', name: 'Test' });
  const base = {
    keys: ['замок'],
    secondaryKeys: ['север', 'зима'],
    content: 'Lore body',
  };
  const eAny = createDefaultLorebookEntry('b1', { id: 'e-any', ...base, selectiveLogic: 'and_any' });
  const eAll = createDefaultLorebookEntry('b1', { id: 'e-all', ...base, selectiveLogic: 'and_all' });
  const eNotAll = createDefaultLorebookEntry('b1', { id: 'e-notall', ...base, selectiveLogic: 'not_all' });
  const eNotAny = createDefaultLorebookEntry('b1', { id: 'e-notany', ...base, selectiveLogic: 'not_any' });

  const oneSec = activateEntries({
    books: [book],
    entries: [eAny, eAll, eNotAll, eNotAny],
    messages: [msg('m1', 'Старый замок на севере.')],
    charName: 'Char',
    userName: 'Player',
    contextWindowSize: 8192,
  });
  const idsOne = new Set(oneSec.activated.map((a) => a.entry.id));
  assert.equal(idsOne.has('e-any'), true);
  assert.equal(idsOne.has('e-all'), false);
  assert.equal(idsOne.has('e-notall'), true);
  assert.equal(idsOne.has('e-notany'), false);

  const bothSec = activateEntries({
    books: [book],
    entries: [eAny, eAll, eNotAll, eNotAny],
    messages: [msg('m1', 'Старый замок на севере в разгар зимы.')],
    charName: 'Char',
    userName: 'Player',
    contextWindowSize: 8192,
  });
  const idsBoth = new Set(bothSec.activated.map((a) => a.entry.id));
  assert.equal(idsBoth.has('e-all'), true);
  assert.equal(idsBoth.has('e-notall'), false);
  assert.equal(idsBoth.has('e-notany'), false);
});

test('recursion respects preventRecursion, excludeRecursion, and delayUntilRecursion', () => {
  const book = createDefaultLorebook({ id: 'b1', name: 'Rec', recursiveScanning: true, maxRecursionSteps: 3 });
  const root = createDefaultLorebookEntry('b1', {
    id: 'root',
    keys: ['ключ'],
    content: 'Открывает доступ к Цитадель.',
  });
  const child = createDefaultLorebookEntry('b1', {
    id: 'child',
    keys: ['Цитадель'],
    content: 'Внутри хранится Артефакт.',
  });
  const blockedRec = createDefaultLorebookEntry('b1', {
    id: 'excluded',
    keys: ['Цитадель'],
    excludeRecursion: true,
    content: 'Should not trigger on recursion',
  });
  const delayed = createDefaultLorebookEntry('b1', {
    id: 'delayed',
    keys: ['Артефакт'],
    delayUntilRecursion: 2,
    content: 'Triggered at step >= 2',
  });
  const leafStop = createDefaultLorebookEntry('b1', {
    id: 'leaf-stop',
    keys: ['Артефакт'],
    preventRecursion: true,
    content: 'Упоминает СекретБезДальнейшейРекурсии.',
  });
  const neverAfterStop = createDefaultLorebookEntry('b1', {
    id: 'after-stop',
    keys: ['СекретБезДальнейшейРекурсии'],
    content: 'Must stay hidden',
  });

  const res = activateEntries({
    books: [book],
    entries: [root, child, blockedRec, delayed, leafStop, neverAfterStop],
    messages: [msg('m1', 'Я нашёл ключ у ворот.')],
    charName: 'Alice',
    userName: 'Bob',
    contextWindowSize: 8192,
  });
  const ids = new Set(res.activated.map((a) => a.entry.id));
  assert.equal(ids.has('root'), true);
  assert.equal(ids.has('child'), true);
  assert.equal(ids.has('excluded'), false);
  assert.equal(ids.has('delayed'), true);
  assert.equal(ids.has('leaf-stop'), true);
  assert.equal(ids.has('after-stop'), false);
});

test('timers (delay, sticky, cooldown), probability, inclusion groups, and token budget work cleanly', () => {
  const book = createDefaultLorebook({ id: 'b1', name: 'Rules', tokenBudgetPercent: 10 });
  const delayedMsg = createDefaultLorebookEntry('b1', {
    id: 'delay-entry',
    keys: ['тайна'],
    delay: 3,
    content: 'Unlock after 3 messages',
  });
  const stickyEntry = createDefaultLorebookEntry('b1', {
    id: 'sticky-entry',
    keys: ['сирена'],
    sticky: 2,
    cooldown: 2,
    content: 'Alert status',
  });
  const grpA = createDefaultLorebookEntry('b1', {
    id: 'grp-a',
    keys: ['погода'],
    group: 'weather',
    groupOverride: false,
    order: 50,
    content: 'Rain',
  });
  const grpB = createDefaultLorebookEntry('b1', {
    id: 'grp-b',
    keys: ['погода'],
    group: 'weather',
    groupOverride: true,
    order: 90,
    content: 'Storm override',
  });

  // Turn 1: delay-entry blocked (1 < 3); sticky-entry triggers; grpB wins override
  const r1 = activateEntries({
    books: [book],
    entries: [delayedMsg, stickyEntry, grpA, grpB],
    messages: [msg('m1', 'сирена воет, погода мрачная, тайна рядом')],
    charName: 'Char',
    userName: 'User',
    contextWindowSize: 8192,
  });
  const ids1 = new Set(r1.activated.map((a) => a.entry.id));
  assert.equal(ids1.has('delay-entry'), false);
  assert.equal(ids1.has('sticky-entry'), true);
  assert.equal(ids1.has('grp-b'), true);
  assert.equal(ids1.has('grp-a'), false);
  assert.equal(r1.nextTimers['sticky-entry']?.stickyLeft, 1);

  // Turn 2: no 'сирена' in message, yet sticky keeps it active and starts cooldown afterward
  const r2 = activateEntries({
    books: [book],
    entries: [stickyEntry],
    messages: [msg('m1', 'сирена'), msg('m2', 'тишина вокруг')],
    timers: r1.nextTimers,
    charName: 'Char',
    userName: 'User',
    contextWindowSize: 8192,
  });
  assert.equal(r2.activated.some((a) => a.entry.id === 'sticky-entry'), true);
  assert.equal(r2.nextTimers['sticky-entry']?.cooldownLeft, 2);

  // Turn 3: even with keyword present, cooldown blocks stickyEntry
  const r3 = activateEntries({
    books: [book],
    entries: [stickyEntry],
    messages: [msg('m1', 'сирена'), msg('m2', 'тишина'), msg('m3', 'снова сирена')],
    timers: r2.nextTimers,
    charName: 'Char',
    userName: 'User',
    contextWindowSize: 8192,
  });
  assert.equal(r3.activated.some((a) => a.entry.id === 'sticky-entry'), false);
  assert.equal(r3.nextTimers['sticky-entry']?.cooldownLeft, 1);

  // Budget cuts lower-order entries first
  const high = createDefaultLorebookEntry('b1', {
    id: 'hi',
    constant: true,
    order: 200,
    content: 'Important short note.',
  });
  const low = createDefaultLorebookEntry('b1', {
    id: 'lo',
    constant: true,
    order: 10,
    content: 'Very long expendable lore '.repeat(80),
  });
  const budgetRes = activateEntries({
    books: [book],
    entries: [high, low],
    messages: [msg('m1', 'hi')],
    charName: 'C',
    userName: 'U',
    contextWindowSize: 4096,
    tokenBudgetTokensOverride: 60,
  });
  assert.deepEqual(
    budgetRes.activated.map((a) => a.entry.id),
    ['hi']
  );
  assert.deepEqual(budgetRes.droppedIds, ['lo']);
});

test('collectActiveLorebooks deduplicates books shared across character, group, and chat', () => {
  const b1: Lorebook = createDefaultLorebook({ id: 'lb-shared', name: 'Shared World' });
  const e1: LorebookEntry = createDefaultLorebookEntry('lb-shared', { id: 'e-shared', keys: ['x'], content: 'ok' });
  const collected = collectActiveLorebooks({
    character: {
      id: 'c1',
      name: 'C',
      description: '',
      avatar: '',
      greetingEnabled: false,
      lorebookIds: ['lb-shared'],
      createdAt: 1,
      updatedAt: 1,
    },
    session: {
      id: 's1',
      title: 'Chat',
      type: 'character',
      targetId: 'c1',
      thoughtsEnabled: false,
      relationships: {},
      lorebookIds: ['lb-shared'],
      createdAt: 1,
      updatedAt: 1,
    },
    allLorebooks: [b1],
    allEntries: [e1],
  });
  assert.equal(collected.books.length, 1);
  assert.equal(collected.entries.length, 1);
});
