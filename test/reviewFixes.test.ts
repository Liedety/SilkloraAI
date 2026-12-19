import test from 'node:test';
import assert from 'node:assert/strict';

import { RP_SAMPLER_PRESETS } from '../src/services/ai/config.ts';
import { resolveSceneImageApiKey } from '../src/services/ai/imageClient.ts';
import { buildSceneNote, buildSystemPrompt } from '../src/services/promptBuilder.ts';
import { filterSlashCommands, resolveCanonicalSlashCommand } from '../src/utils/slashCommands.ts';

test('roleplay sampler preset enforces stronger anti-repetition penalties', () => {
  assert.ok(RP_SAMPLER_PRESETS.roleplay.repeatPenalty >= 1.18);
  assert.ok(RP_SAMPLER_PRESETS.roleplay.frequencyPenalty >= 0.4);
  assert.ok(RP_SAMPLER_PRESETS.roleplay.presencePenalty >= 0.35);
});

test('buildSceneNote and buildSystemPrompt reinforce thoughts, style, directives, and language lock in RU and EN', () => {
  const ruNote = buildSceneNote({
    speakerName: 'Лиса',
    userName: 'Алекс',
    language: 'ru',
    thoughtsEnabled: true,
    styleName: 'Кинематографичный',
    styleInstruction: 'Живые детали и динамика сцены.',
    chatDirectives: 'Отвечай кратко и с сарказмом.',
    strictLanguage: true,
  });
  assert.match(ruNote, /<thought>\.\.\.<\/thought>/);
  assert.match(ruNote, /Кинематографичный/);
  assert.match(ruNote, /Отвечай кратко и с сарказмом/);
  assert.match(ruNote, /китайских иероглифов/i);

  const enNote = buildSceneNote({
    speakerName: 'Alice',
    userName: 'Bob',
    language: 'en',
    thoughtsEnabled: true,
    styleName: 'Noir',
    styleInstruction: 'Crisp moody prose.',
    chatDirectives: 'Stay terse and skeptical.',
    strictLanguage: true,
  });
  assert.match(enNote, /<thought>\.\.\.<\/thought>/);
  assert.match(enNote, /Noir/);
  assert.match(enNote, /Stay terse and skeptical/);
  assert.match(enNote, /Chinese\/Hanzi/i);

  const ruSys = buildSystemPrompt({
    character: {
      id: 'c1',
      name: 'Лиса',
      description: 'Хитрый персонаж',
      greeting: 'Привет',
      emotions: [],
      createdAt: 1,
    } as any,
    language: 'ru',
  });
  assert.match(ruSys, /СТРОГИЙ ЯЗЫК ОТВЕТА/);
  assert.match(ruSys, /китайские иероглифы/i);

  const enSys = buildSystemPrompt({
    character: {
      id: 'c2',
      name: 'Alice',
      description: 'Witty detective',
      greeting: 'Hey',
      emotions: [],
      createdAt: 1,
    } as any,
    language: 'en',
  });
  assert.match(enSys, /STRICT LANGUAGE LOCK/);
  assert.match(enSys, /Chinese\/Hanzi/i);
});

test('resolveSceneImageApiKey prioritizes dedicated sceneImageApiKeyId over active key', () => {
  const keys: any[] = [
    { id: 'k-chat', provider: 'deepseek', name: 'DeepSeek', key: 'ds-1', isActive: true },
    { id: 'k-img', provider: 'openrouter', name: 'OpenRouter', key: 'or-1', isActive: false },
  ];
  assert.equal(
    resolveSceneImageApiKey({ sceneImageApiKeyId: 'k-img' } as any, keys[0], keys)?.id,
    'k-img'
  );
  assert.equal(
    resolveSceneImageApiKey({ sceneImageApiKeyId: 'missing' } as any, keys[0], keys)?.id,
    'k-chat'
  );
  assert.equal(resolveSceneImageApiKey({} as any, keys[0], keys)?.id, 'k-chat');
});

test('slash commands include /state tracker with RU aliases', () => {
  assert.equal(resolveCanonicalSlashCommand('/state'), '/state');
  assert.equal(resolveCanonicalSlashCommand('/состояние'), '/state');
  assert.equal(resolveCanonicalSlashCommand('/трекер'), '/state');
  assert.ok(filterSlashCommands('/st').includes('/state'));
  assert.ok(filterSlashCommands('/со').includes('/state'));
});
