import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildApiMessages,
  computeContextBreakdown,
  injectDepthLore,
} from '../src/services/promptAssembly.ts';

test('buildApiMessages snapshot: multi-turn RU chat merges adjacent turns, image turns, and prepends sceneNote+guidance', () => {
  const apiMessages = buildApiMessages({
    systemPrompt: 'SYS_PROMPT',
    rawTurns: [
      { role: 'user', text: 'Привет' },
      { role: 'user', text: 'Как дела?', image: 'data:image/jpeg;base64,IMG1' },
      { role: 'assistant', text: 'Отлично.' },
      { role: 'user', text: 'Смотри сюда' },
    ],
    type: 'character',
    dialogueLang: 'ru',
    speakerName: 'Элис',
    sceneNote: 'Уровень доверия: Дружба',
    turnGuidanceBlock: 'Пиши короче',
  });

  assert.deepEqual(apiMessages, [
    { role: 'system', content: 'SYS_PROMPT' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Привет\n\nКак дела?' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,IMG1' } },
      ],
    },
    { role: 'assistant', content: 'Отлично.' },
    {
      role: 'user',
      content:
        'Контекст текущей сцены (не цитируй):\nУровень доверия: Дружба\n\nПиши короче\n\nСмотри сюда',
    },
  ]);
});

test('buildApiMessages snapshot: turn-0 places tail inside system message and prepends opener on empty or assistant-first history', () => {
  const emptyHistory = buildApiMessages({
    systemPrompt: 'SYS0',
    rawTurns: [],
    type: 'character',
    dialogueLang: 'en',
    speakerName: 'Alice',
    sceneNote: 'Scene fact',
    turnGuidanceBlock: '',
  });
  assert.deepEqual(emptyHistory, [
    { role: 'system', content: 'SYS0\n\nCurrent scene context (do not quote):\nScene fact' },
    { role: 'user', content: 'Scene begins. Open naturally in character.' },
  ]);

  const greetingOnly = buildApiMessages({
    systemPrompt: 'SYS_G',
    rawTurns: [{ role: 'assistant', text: 'Hello there!' }],
    type: 'character',
    dialogueLang: 'ru',
    speakerName: 'Элис',
    sceneNote: 'Note',
    turnGuidanceBlock: '',
  });
  assert.deepEqual(greetingOnly, [
    { role: 'system', content: 'SYS_G' },
    { role: 'user', content: 'Привет.' },
    { role: 'assistant', content: 'Hello there!' },
    {
      role: 'user',
      content:
        'Контекст текущей сцены (не цитируй):\nNote\n\nПродолжи ответ Элис естественно с текущего момента сцены, не повторяя прошлые фразы.',
    },
  ]);
});

test('injectDepthLore preserves empty input cleanly and inserts at depths 0, 1, 2 in order without crossing system[0]', () => {
  const base = [
    { role: 'system', content: 'SYS' },
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'u2' },
  ];

  const unchanged = injectDepthLore(base, []);
  assert.deepEqual(unchanged, base);

  const injected = injectDepthLore(base, [
    { depth: 0, role: 'system', content: 'D0', order: 5, entryId: 'e0' },
    { depth: 1, role: 'assistant', content: 'D1-first', order: 10, entryId: 'e1a' },
    { depth: 1, role: 'user', content: 'D1-second', order: 20, entryId: 'e1b' },
    { depth: 99, role: 'system', content: 'Clamped', order: 1, entryId: 'e99' },
  ]);

  assert.deepEqual(injected, [
    { role: 'system', content: 'SYS' },
    { role: 'system', content: 'Clamped' },
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a1' },
    { role: 'assistant', content: 'D1-first' },
    { role: 'user', content: 'D1-second' },
    { role: 'user', content: 'u2' },
    { role: 'system', content: 'D0' },
  ]);
});

test('computeContextBreakdown sums category tokens accurately into total', () => {
  const b = computeContextBreakdown({
    systemPrompt: 'Base system instructions '.repeat(20),
    characterText: 'Heroine bio and scenario',
    memoryText: '- Key fact: met at noon',
    lorebookTokens: 120,
    systemLorebookTokens: 80,
    contextSummary: 'Earlier they crossed the bridge.',
    sceneNoteText: 'Trust level friendly',
    rawTurns: [
      { role: 'user', text: 'Hi there' },
      { role: 'assistant', text: 'Good evening.' },
    ],
    maxResponseTokens: 700,
    contextWindowSize: 8192,
    promptTarget: 5500,
    activatedLoreIds: ['le-1'],
    droppedLoreIds: ['le-2'],
  });

  const sumParts =
    b.system +
    b.character +
    b.memory +
    b.lorebook +
    b.summary +
    b.history +
    b.sceneNote;
  assert.equal(b.total, sumParts);
  assert.equal(b.lorebook, 120);
  assert.equal(b.reserve, 700);
  assert.equal(b.window, 8192);
  assert.deepEqual(b.activatedLoreIds, ['le-1']);
  assert.deepEqual(b.droppedLoreIds, ['le-2']);
});
