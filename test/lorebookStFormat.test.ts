import test from 'node:test';
import assert from 'node:assert/strict';

import {
  exportCharacterBookV2,
  exportStLorebookJson,
  parseStLorebookObject,
} from '../src/services/lorebook/stFormat.ts';
import {
  exportCharacterCardV2Json,
  parseCharacterCardJson,
} from '../src/services/characterCard.ts';

test('parseStLorebookObject and exportStLorebookJson preserve SillyTavern fields round-trip', () => {
  const sample = {
    name: 'Eldoria World Info',
    description: 'High fantasy canon',
    scanDepth: 6,
    tokenBudget: 2048,
    recursiveScanning: true,
    maxRecursionSteps: 4,
    customTopMeta: 'preserved',
    entries: {
      '0': {
        uid: 0,
        key: ['Eldoria', 'Citadel'],
        keysecondary: ['war', 'siege'],
        comment: 'Citadel Lore',
        content: '{{char}} knows {{user}} inside Eldoria.',
        constant: false,
        selective: true,
        selectiveLogic: 3, // and_all
        order: 120,
        position: 4, // at_depth
        depth: 2,
        role: 2, // assistant
        disable: false,
        probability: 85,
        useProbability: true,
        group: 'cities',
        groupOverride: true,
        groupWeight: 70,
        preventRecursion: true,
        excludeRecursion: false,
        delayUntilRecursion: 1,
        sticky: 3,
        cooldown: 2,
        delay: 1,
        scanDepth: 8,
        caseSensitive: true,
        matchWholeWords: false,
        customEntryTag: 42,
        extensions: { vector: false },
      },
    },
  };

  const { book, entries } = parseStLorebookObject(sample);
  assert.equal(book.name, 'Eldoria World Info');
  assert.equal(book.scanDepth, 6);
  assert.equal(book.tokenBudgetPercent, 25);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].position, 'at_depth');
  assert.equal(entries[0].depth, 2);
  assert.equal(entries[0].role, 'assistant');
  assert.equal(entries[0].selectiveLogic, 'and_all');
  assert.equal(entries[0].groupOverride, true);
  assert.equal(entries[0].sticky, 3);
  assert.equal(entries[0].cooldown, 2);

  const exported = exportStLorebookJson(book, entries);
  assert.equal(exported.customTopMeta, 'preserved');
  assert.equal(exported.entries['0'].position, 4);
  assert.equal(exported.entries['0'].role, 2);
  assert.equal(exported.entries['0'].selectiveLogic, 3);
  assert.equal(exported.entries['0'].disable, false);
  assert.equal(exported.entries['0'].customEntryTag, 42);
  assert.equal(exported.entries['0'].extensions.vector, false);

  const v2Book = exportCharacterBookV2(book, entries);
  const reparsed = parseStLorebookObject(v2Book);
  assert.equal(reparsed.book.name, 'Eldoria World Info');
  assert.equal(reparsed.entries[0].position, 'at_depth');
  assert.equal(reparsed.entries[0].depth, 2);
  assert.equal(reparsed.entries[0].role, 'assistant');

  const cardJson = exportCharacterCardV2Json(
    {
      id: 'c1',
      name: 'Lyra',
      description: 'Mage',
      avatar: '',
      greetingEnabled: true,
      greeting: 'Hi',
      createdAt: 1,
      updatedAt: 1,
    },
    { book, entries }
  );
  const parsedCard = parseCharacterCardJson(cardJson);
  assert.ok(parsedCard.characterBook);
  assert.equal(parsedCard.characterBook?.book.name, 'Eldoria World Info');
  assert.equal(parsedCard.characterBook?.entries.length, 1);
  assert.equal(parsedCard.characterBook?.entries[0].position, 'at_depth');
});
