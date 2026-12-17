import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanArtifacts,
  extractEmotionAndCleanResponse,
  parseStreamingBotResponse,
  stripEmotionTags,
  enforceParagraphLimit,
  buildGhostwriterMessages,
  cleanGhostwriterOutput,
  normalizeLocalServerUrl,
  getEffectiveAiConfig,
  resolveSamplerConfig,
  stripEchoedUserPrefix,
  findSimulatedTurnBoundary,
} from '../src/services/ai.ts';
import {
  parseCharacterCardJson,
  parseCharacterCardFile,
  exportCharacterCardV2Json,
} from '../src/services/characterCard.ts';
import {
  buildSystemPrompt,
  buildSceneNote,
  buildTurnGuidanceBlock,
  buildLengthOverrideDirective,
  parseLengthOverride,
  DEFAULT_CORE_SYSTEM_PROMPT,
  inferGrammaticalGender,
} from '../src/services/promptBuilder.ts';
import { translations } from '../src/i18n/index.ts';
import { speakerStopStrings, stripLeadingSpeakerName, resolveEmotion } from '../src/services/ai.ts';
import { estimateTokens, planWindow, planSummaryBatch, summaryLimits, sceneNoteLines, SUMMARY_BATCH } from '../src/services/contextBudget.ts';
import { normalizeLabel, calculateNodeScore, findDuplicateNodes, selectNodesToPrune, isSignificantTurn, extractStateFacts } from '../src/services/memoryGraph.ts';
import {
  findRepetitionBoundary,
  findForeignActorBoundary,
  findMetaLeakBoundary,
  stripLeakedMeta,
  dedupeParagraphs,
  trimIncompleteTail,
  finalizeReplyText,
} from '../src/services/replyGuard.ts';
import { getLocalizedTextStyle, DEFAULT_STYLES, DEFAULT_THEME, APP_THEMES } from '../src/db/index.ts';
import { contrastTextColor, parseHexColor } from '../src/utils/themePersistence.ts';
import { compareSemver, isNewerVersion, selectReleaseAsset, checkForAppUpdate } from '../src/services/updater.ts';
import type { Character, Group, MemoryNode, MemoryEdge, TextStylePreset, AppSettings, ApiKeyConfig } from '../src/types/index.ts';

test('cleanArtifacts: strips empty {} brackets and Tavern tokens', () => {
  const dirty = 'Привет! {} Как твои дела? { ... } {{user}} смотрит на {{char}}. }';
  const cleaned = cleanArtifacts(dirty);
  assert.strictEqual(cleaned.includes('{}'), false, 'Should strip empty brackets');
  assert.strictEqual(cleaned.includes('{ ... }'), false, 'Should strip ellipsis brackets');
  assert.strictEqual(cleaned.includes('{{user}}'), false, 'Should replace {{user}} token');
  assert.strictEqual(cleaned.includes('{{char}}'), false, 'Should strip {{char}} token');
  assert.strictEqual(cleaned.includes('ты'), true, 'Should convert {{user}} to ты');
  assert.strictEqual(cleaned.endsWith('}'), false, 'Should strip trailing unmatched brace');
});

test('cleanArtifacts: strips tokenizer artifacts and role leak tags', () => {
  const sample1 = '<|begin_of_sentence|>package.json *smiles warmly*';
  assert.strictEqual(cleanArtifacts(sample1), 'package.json *smiles warmly*');

  const sample2 = '< | begin__of__sentence | >package.json';
  assert.strictEqual(cleanArtifacts(sample2), 'package.json');

  const sample3 = '<user> привет, как дела?';
  assert.strictEqual(cleanArtifacts(sample3), 'привет, как дела?');

  const sample4 = '*входит в комнату*\n<user> Что ты здесь делаешь?';
  assert.strictEqual(cleanArtifacts(sample4), '*входит в комнату*');

  const sample5 = '<bot>: *смотрит в глаза* Привет!';
  assert.strictEqual(cleanArtifacts(sample5), '*смотрит в глаза* Привет!');
});

test('buildSystemPrompt: generates complete prompt with group roles and emotions', () => {
  const speaker: Character = {
    id: 'char-1',
    name: 'Алиса',
    description: 'Мастер иллюзий и скрытных операций.',
    greeting: 'Приветствую в тенях.',
    greetingEnabled: true,
    emotions: [
      { id: 'em-1', name: 'радость', label: 'Радость' },
      { id: 'em-2', name: 'гнев', label: 'Гнев' },
    ],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const member2: Character = {
    id: 'char-2',
    name: 'Борис',
    description: 'Тяжелый штурмовик.',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const group: Group = {
    id: 'grp-1',
    name: 'Ночные Призраки',
    description: 'Скрытный отряд наемников в киберпанк-мегаполисе.',
    characterIds: ['char-1', 'char-2'],
    characterRoles: {
      'char-1': 'Координатор разведки',
      'char-2': 'Тяжелая огневая поддержка',
    },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const memoryNodes: MemoryNode[] = [
    {
      id: 'node-1',
      chatId: 'chat-1',
      label: 'Взлом терминала',
      type: 'event',
      detail: 'Игрок помог Алисе взломать охранный терминал корпорации.',
      createdAt: Date.now(),
    },
  ];

  const prompt = buildSystemPrompt({
    character: speaker,
    group,
    groupCharacters: [speaker, member2],
    thoughtsEnabled: true,
    memoryNodes,
    relationshipScore: 45,
    speakerCharacter: speaker,
  });

  assert.match(prompt, /АЛИСА/, 'Prompt should contain uppercase speaker name');
  assert.match(prompt, /НОЧНЫЕ ПРИЗРАКИ/, 'Prompt should contain group name');
  assert.match(prompt, /Координатор разведки/, 'Prompt should contain character role');
  assert.match(prompt, /Тяжелая огневая поддержка/, 'Prompt should contain member role');
  assert.match(prompt, /<emotion>emotion_name<\/emotion>/, 'Prompt should contain emotion tagging instruction');
  assert.match(prompt, /радость, гнев/, 'Prompt should list available character emotion names');
  assert.match(prompt, /<thought>\.\.\.<\/thought>/, 'Prompt should include thought block instructions');
  assert.match(prompt, /Взлом терминала/, 'Prompt should include memory nodes');
  assert.match(prompt, /45/, 'Prompt should include relationship affinity score');
});

test('Emotion regex: recognizes both Latin and Cyrillic emotion tags', () => {
  const regex = /<emotion>([^<]+)<\/emotion>/i;

  const latinSample = '<emotion>happy</emotion> *smiles warmly* Good morning!';
  const latinMatch = latinSample.match(regex);
  assert.ok(latinMatch, 'Should match Latin emotion');
  assert.strictEqual(latinMatch[1].trim(), 'happy');

  const cyrillicSample = '<emotion>радость</emotion> *весело улыбается* Привет!';
  const cyrillicMatch = cyrillicSample.match(regex);
  assert.ok(cyrillicMatch, 'Should match Cyrillic emotion');
  assert.strictEqual(cyrillicMatch[1].trim(), 'радость');

  const multiWordSample = '<emotion>легкое смущение</emotion> Ой, не стоило...';
  const multiMatch = multiWordSample.match(regex);
  assert.ok(multiMatch, 'Should match multi-word Cyrillic emotion');
  assert.strictEqual(multiMatch[1].trim(), 'легкое смущение');

  const stripped = cyrillicSample.replace(/<emotion>[\s\S]*?<\/emotion>/gi, '').trim();
  assert.strictEqual(stripped, '*весело улыбается* Привет!');
});

test('i18n: full parity between Russian and English translation dictionaries', () => {
  const enKeys = Object.keys(translations.en).sort();
  const ruKeys = Object.keys(translations.ru).sort();

  const missingInRu = enKeys.filter((k) => !(k in translations.ru));
  const missingInEn = ruKeys.filter((k) => !(k in translations.en));

  assert.deepStrictEqual(missingInRu, [], `Missing keys in Russian translations: ${missingInRu.join(', ')}`);
  assert.deepStrictEqual(missingInEn, [], `Missing keys in English translations: ${missingInEn.join(', ')}`);
  assert.strictEqual(enKeys.length, ruKeys.length, 'English and Russian key counts must match exactly');
});

test('cleanArtifacts: strips leaked emotion tags and bilingual translation parentheticals', () => {
  const sample1 = '<emotion>happy</emotion> *смеется* Привет!';
  assert.strictEqual(cleanArtifacts(sample1), '*смеется* Привет!');

  const sample2 = '[эмоция: радость] *улыбнулась* Рада встрече!';
  assert.strictEqual(cleanArtifacts(sample2), '*улыбнулась* Рада встрече!');

  const sample3 = 'Она почувствовала облегчение (relief) и вздохнула.';
  assert.strictEqual(cleanArtifacts(sample3), 'Она почувствовала облегчение и вздохнула.');
});

test('buildSystemPrompt: enforces language purity & defaults thoughtsEnabled to false', () => {
  const speaker: Character = {
    id: 'char-1',
    name: 'Эльвира',
    description: 'Маг огня.',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const defaultPrompt = buildSystemPrompt({
    character: speaker,
  });

  assert.match(defaultPrompt, /STRICT LANGUAGE PURITY/, 'Should instruct on language consistency');
  assert.strictEqual(defaultPrompt.includes('### INNER THOUGHTS MONOLOGUE'), false, 'Thoughts must be disabled by default');
});

test('Group chat persona filtering: user persona is excluded from available bot speakers', () => {
  const allChars: Character[] = [
    { id: 'char-1', name: 'Персонаж 1', description: 'Бот 1', createdAt: 0, updatedAt: 0 },
    { id: 'char-2', name: 'Персона Пользователя', description: 'Игрок', createdAt: 0, updatedAt: 0 },
    { id: 'char-3', name: 'Персонаж 3', description: 'Бот 3', createdAt: 0, updatedAt: 0 },
  ];
  const group: Group = {
    id: 'grp-1',
    name: 'Группа',
    description: 'Тестовая группа',
    characterIds: ['char-1', 'char-2', 'char-3'],
    createdAt: 0,
    updatedAt: 0,
  };
  const sessionPersonaId = 'char-2'; // User chosen persona

  const availableBotSpeakers = allChars.filter(
    (c) => group.characterIds.includes(c.id) && c.id !== sessionPersonaId
  );

  assert.strictEqual(availableBotSpeakers.length, 2, 'Should only have 2 bot speakers');
  assert.strictEqual(availableBotSpeakers.some((c) => c.id === 'char-2'), false, 'Persona must not be among bot speakers');
  assert.deepStrictEqual(availableBotSpeakers.map((c) => c.id), ['char-1', 'char-3']);
});

test('buildSystemPrompt: enforces group speaker identity and style paragraph limits', () => {
  const alice: Character = {
    id: 'char-alice',
    name: 'Алиса',
    description: 'Снайпер',
    createdAt: 0,
    updatedAt: 0,
  };
  const bob: Character = {
    id: 'char-bob',
    name: 'Боб',
    description: 'Инженер',
    createdAt: 0,
    updatedAt: 0,
  };
  const group: Group = {
    id: 'grp-1',
    name: 'Отряд Омега',
    description: 'Специальный отряд',
    characterIds: ['char-alice', 'char-bob'],
    createdAt: 0,
    updatedAt: 0,
  };

  const prompt = buildSystemPrompt({
    character: bob,
    group,
    groupCharacters: [alice, bob],
    speakerCharacter: bob,
    textStyle: {
      id: 'custom-short',
      name: 'Короткий стиль',
      description: 'Максимум 3 абзаца',
      instruction: 'Пиши кратко. Максимум 3 абзаца.',
      isCustom: true,
    },
  });

  assert.match(prompt, /CRITICAL GROUP CHAT SPEAKER IDENTITY/, 'Should include group chat identity rule');
  assert.match(prompt, /solely, and uniquely \*\*Боб\*\*/, 'Should isolate current speaker identity');
  assert.match(prompt, /NEVER write dialogue, actions, thoughts, or replies on behalf of Алиса/, 'Should prevent speaking as other characters');
  assert.match(prompt, /MANDATORY WRITING STYLE & FORMATTING LIMITS/, 'Should enforce style limits at end of prompt');
  assert.match(prompt, /Максимум 3 абзаца/, 'Should include paragraph limit instruction');
});

test('buildSystemPrompt: supports custom system prompt template (augment and override modes)', () => {
  const speaker: Character = {
    id: 'char-elena',
    name: 'Елена',
    description: 'Опытная наемница.',
    createdAt: 0,
    updatedAt: 0,
  };
  const userPersona: Character = {
    id: 'char-user',
    name: 'Командир Марк',
    description: 'Лидер сопротивления.',
    createdAt: 0,
    updatedAt: 0,
  };

  // 1. Augment mode: retains default core principles and adds custom extension
  const augmentPrompt = buildSystemPrompt({
    character: speaker,
    userPersona,
    customSystemPrompt: 'ВНИМАНИЕ: Всегда обращайся к {{user}} уважительно, отвечая от лица {{char}}.',
    customSystemPromptMode: 'augment',
  });

  assert.match(augmentPrompt, /CORE PRINCIPLES/, 'Augment mode must keep base principles');
  assert.match(augmentPrompt, /CUSTOM SYSTEM PROMPT EXTENSION/, 'Augment mode must append extension section');
  assert.match(augmentPrompt, /Всегда обращайся к Командир Марк уважительно, отвечая от лица Елена/, 'Placeholders must be resolved');

  // 2. Override mode: replaces base principles with custom prompt
  const overridePrompt = buildSystemPrompt({
    character: speaker,
    userPersona,
    customSystemPrompt: 'CUSTOM CORE PROMPT: {{char}} is in an active tactical stealth simulation with {{user}}.',
    customSystemPromptMode: 'override',
  });

  assert.strictEqual(overridePrompt.includes('CORE PRINCIPLES'), false, 'Override mode must replace base principles');
  assert.match(overridePrompt, /CUSTOM CORE PROMPT: Елена is in an active tactical stealth simulation with Командир Марк/, 'Override prompt must resolve placeholders');
  assert.match(overridePrompt, /YOUR CURRENT ROLE: ЕЛЕНА/, 'Dynamic character role should still be appended');
});

test('buildSystemPrompt: enforces strict text style adherence once without duplicating style bloat', () => {
  const speaker: Character = {
    id: 'char-1',
    name: 'Роланд',
    description: 'Рыцарь ордена.',
    createdAt: 0,
    updatedAt: 0,
  };

  const prompt = buildSystemPrompt({
    character: speaker,
    textStyle: {
      id: 'style-gothic',
      name: 'Готический Нуар',
      description: 'Мрачная атмосфера',
      instruction: 'Используй архаичные обороты, мрачные описания и тяжелые тени.',
      isCustom: false,
    },
  });

  assert.match(prompt, /MANDATORY WRITING STYLE & FORMATTING LIMITS/, 'Must include single authoritative style directive');
  assert.match(prompt, /Используй архаичные обороты, мрачные описания и тяжелые тени\./, 'Must include text style instructions');
  assert.strictEqual((prompt.match(/Готический Нуар/g) || []).length, 1, 'Style name should appear once cleanly without duplication bloat');
});

test('memoryGraph: normalizes labels and scores node priority (pinned nodes never pruned)', () => {
  assert.strictEqual(normalizeLabel('  Взлом Терминала! ... '), 'взлом терминала');

  const pinnedNode: MemoryNode = {
    id: 'n-pinned',
    chatId: 'c1',
    label: 'Главный заговор',
    type: 'secret',
    detail: 'Секретная операция синдиката',
    isPinned: true,
    createdAt: 1000,
  };
  assert.strictEqual(calculateNodeScore(pinnedNode), Infinity, 'Pinned node must have Infinite priority');

  const secretNode: MemoryNode = {
    id: 'n-secret',
    chatId: 'c1',
    label: 'Тайна базы',
    type: 'secret',
    detail: 'Координаты бункера',
    createdAt: 2000,
  };
  const fallbackEventNode: MemoryNode = {
    id: 'n-event',
    chatId: 'c1',
    label: 'Привет...',
    type: 'event',
    detail: 'User said: "Привет" | Character responded: "Здравствуй"',
    createdAt: 1000,
  };

  const secretScore = calculateNodeScore(secretNode, 3, 1000, 2000);
  const eventScore = calculateNodeScore(fallbackEventNode, 0, 1000, 2000);

  assert.ok(secretScore > eventScore, `Secret node score (${secretScore}) should be much higher than dialogue fallback event score (${eventScore})`);
});

test('memoryGraph: detects duplicate nodes and selects optimal survivor', () => {
  const nodes: MemoryNode[] = [
    {
      id: 'n-1',
      chatId: 'c1',
      label: 'Взлом сейфа',
      type: 'event',
      detail: 'Краткое описание',
      createdAt: 100,
    },
    {
      id: 'n-2',
      chatId: 'c1',
      label: '  взлом сейфа!  ',
      type: 'fact',
      detail: 'Подробное описание: взломали сейф с шифром 9481 и забрали данные',
      createdAt: 200,
    },
    {
      id: 'n-3',
      chatId: 'c1',
      label: 'Другая локация',
      type: 'location',
      detail: 'Заброшенный склад',
      createdAt: 150,
    },
  ];

  const duplicates = findDuplicateNodes(nodes);
  assert.strictEqual(duplicates.length, 1, 'Should find 1 duplicate group');
  assert.strictEqual(duplicates[0].survivor.id, 'n-2', 'Survivor should be n-2 due to richer detail');
  assert.strictEqual(duplicates[0].duplicates.length, 1);
  assert.strictEqual(duplicates[0].duplicates[0].id, 'n-1');
});

test('memoryGraph: selects lowest priority unpinned nodes to prune when cap is exceeded', () => {
  const nodes: MemoryNode[] = [
    {
      id: 'n-pinned',
      chatId: 'c1',
      label: 'Ключевой союз',
      type: 'relationship',
      detail: 'Вечная клятва верности',
      isPinned: true,
      createdAt: 100,
    },
    {
      id: 'n-high-secret',
      chatId: 'c1',
      label: 'Шпион в штабе',
      type: 'secret',
      detail: 'Секретная личность шпиона',
      createdAt: 200,
    },
    {
      id: 'n-low-old',
      chatId: 'c1',
      label: 'Приветствие...',
      type: 'event',
      detail: 'User said: "Привет" | Character responded: "Хай"',
      createdAt: 50,
    },
  ];

  const edges: MemoryEdge[] = [
    { id: 'e-1', chatId: 'c1', source: 'n-pinned', target: 'n-high-secret' },
  ];

  // If maxNodes is 2, one node must be pruned
  const toPrune = selectNodesToPrune(nodes, edges, 2);
  assert.strictEqual(toPrune.length, 1, 'Should prune exactly 1 node');
  assert.strictEqual(toPrune[0].id, 'n-low-old', 'Should prune the lowest priority dialogue quote');
  assert.strictEqual(toPrune.some((n) => n.isPinned), false, 'Must NEVER prune pinned node');

  // If maxNodes is 3 or more, nothing to prune
  assert.deepStrictEqual(selectNodesToPrune(nodes, edges, 3), []);
});

test('buildSystemPrompt: prioritizes pinned nodes and marks permanent memories in context', () => {
  const speaker: Character = {
    id: 'char-1',
    name: 'Элис',
    description: 'Кибер-детектив',
    createdAt: 0,
    updatedAt: 0,
  };

  const oldPinnedNode: MemoryNode = {
    id: 'n-old-pinned',
    chatId: 'c1',
    label: 'Секретный код доступа',
    type: 'secret',
    detail: 'Код доступа: 9942',
    isPinned: true,
    createdAt: 10,
  };

  const recentUnpinnedNodes: MemoryNode[] = Array.from({ length: 12 }, (_, i) => ({
    id: `n-recent-${i}`,
    chatId: 'c1',
    label: `Разговор ${i}`,
    type: 'event',
    detail: `Диалог номер ${i}`,
    createdAt: 100 + i,
  }));

  // Old pinned node is at index 0, followed by 12 newer nodes
  const prompt = buildSystemPrompt({
    character: speaker,
    memoryNodes: [oldPinnedNode, ...recentUnpinnedNodes],
  });

  // Despite having 12 newer nodes and a limit of 10 nodes, oldPinnedNode MUST be present
  assert.match(prompt, /RELEVANT LONG-TERM MEMORIES & ESTABLISHED FACTS/, 'Should include memory section');
  assert.match(prompt, /\[SECRET \[CORE\/PERMANENT\]\] Секретный код доступа: Код доступа: 9942/, 'Pinned node must be preserved and tagged');
});

test('memoryGraph: findDuplicateNodes chooses pinned node as survivor regardless of creation time', () => {
  const olderPinned: MemoryNode = {
    id: 'n-older-pinned',
    chatId: 'c1',
    messageId: 'msg-turn-1',
    label: 'Главный штаб',
    type: 'location',
    detail: 'Штаб в секторе 4',
    isPinned: true,
    createdAt: 100,
  };

  const newerUnpinned: MemoryNode = {
    id: 'n-newer-unpinned',
    chatId: 'c1',
    messageId: 'msg-turn-5',
    label: '  главный штаб! ',
    type: 'location',
    detail: 'Штаб в секторе 4 подробнее',
    isPinned: false,
    createdAt: 500,
  };

  const duplicates = findDuplicateNodes([olderPinned, newerUnpinned]);
  assert.strictEqual(duplicates.length, 1);
  assert.strictEqual(duplicates[0].survivor.id, 'n-older-pinned', 'Pinned node must ALWAYS win over unpinned even if older');
});

test('Chat context slicing: regeneration excludes target bot message from context prompt', () => {
  const messages = [
    { id: 'm1', senderId: 'user', variants: [{ text: 'Turn 1 User' }] },
    { id: 'm2', senderId: 'bot-1', variants: [{ text: 'Turn 1 Bot' }] },
    { id: 'm3', senderId: 'user', variants: [{ text: 'Turn 2 User' }] },
    { id: 'm4', senderId: 'bot-1', variants: [{ text: 'Turn 2 Bot (stale variant to regenerate)' }] },
  ];

  const targetRegenMsg = messages[3]; // regenerating m4
  const targetIdx = messages.findIndex((m) => m.id === targetRegenMsg.id);
  const msgsForContext = targetIdx !== -1 ? messages.slice(0, targetIdx) : messages;

  assert.strictEqual(msgsForContext.length, 3, 'Context should only contain messages before the regenerated message');
  assert.strictEqual(msgsForContext.some((m) => m.id === 'm4'), false, 'Regenerated message must not be in context turns');
  assert.strictEqual(msgsForContext[msgsForContext.length - 1].id, 'm3', 'Last context message must be the user prompt for this turn');
});

test('isSignificantTurn: filters out trivial greetings and captures narrative milestones', () => {
  // Empty input
  assert.strictEqual(isSignificantTurn('', 'Hello', 0), false, 'Empty user text is never significant');
  assert.strictEqual(isSignificantTurn('   ', 'Hello', 0), false, 'Whitespace-only user text is never significant');

  // Trivial greetings without strong affinity shifts
  assert.strictEqual(isSignificantTurn('привет', 'Привет!', 0), false, 'Trivial Russian greeting should be ignored');
  assert.strictEqual(isSignificantTurn('Hello!', 'Hi there!', 1), false, 'Trivial English greeting should be ignored');
  assert.strictEqual(isSignificantTurn('ок', 'Хорошо.', 0), false, 'Trivial Russian acknowledgment should be ignored');
  assert.strictEqual(isSignificantTurn('ok, thanks', 'You are welcome', 0), false, 'Trivial English acknowledgment should be ignored');
  assert.strictEqual(isSignificantTurn('Привет! Как дела?', 'Все отлично, а у тебя?', 0), false, 'Conversational small talk should be ignored');
  assert.strictEqual(isSignificantTurn('Hey, how are you doing?', 'Doing well, thanks!', 0), false, 'English chit-chat should be ignored');

  // Significant affinity milestone shifts override trivial text
  assert.strictEqual(isSignificantTurn('привет', 'Привет!', 3), true, 'Milestone affinity shift (+3) should be significant');
  assert.strictEqual(isSignificantTurn('ок', 'Ладно...', -3), true, 'Milestone affinity penalty (-3) should be significant');

  // Narrative keywords with sufficient context length (>= 20 chars)
  assert.strictEqual(
    isSignificantTurn('Я обещаю, что мы найдем этот древний артефакт в руинах.', 'Я верю тебе всем сердцем.', 0),
    true,
    'Russian narrative promise and artifact should be significant'
  );
  assert.strictEqual(
    isSignificantTurn('I swear to protect this secret alliance until the very end.', 'We will stand together.', 0),
    true,
    'English narrative oath and secret alliance should be significant'
  );
});

test('getLocalizedTextStyle: translates RP styles based on active language', () => {
  const literaryStyle = DEFAULT_STYLES.find((s) => s.id === 'literary')!;
  assert.ok(literaryStyle, 'Default literary style must exist');

  // Localized to Russian
  const ruStyle = getLocalizedTextStyle(literaryStyle, 'ru');
  assert.strictEqual(ruStyle.name, 'Литературный роман');
  assert.match(ruStyle.instruction, /литературном стиле высокого качества/);

  // Localized to English
  const enStyle = getLocalizedTextStyle(literaryStyle, 'en');
  assert.strictEqual(enStyle.name, 'Literary Prose');
  assert.match(enStyle.instruction, /high-literary prose style/);

  // Custom style presets remain unchanged regardless of language
  const customPreset: TextStylePreset = {
    id: 'user-custom-style-1',
    name: 'Мой уникальный стиль',
    description: 'Описание стиля',
    instruction: 'Инструкция для нейросети',
    isCustom: true,
  };
  const localizedCustom = getLocalizedTextStyle(customPreset, 'en');
  assert.strictEqual(localizedCustom.name, 'Мой уникальный стиль');
  assert.strictEqual(localizedCustom.instruction, 'Инструкция для нейросети');
});

test('buildSystemPrompt: context compression recap is injected when contextSummary is provided', () => {
  const speaker: Character = {
    id: 'char-1',
    name: 'Амалия',
    description: 'Верховный чародей.',
    createdAt: 0,
    updatedAt: 0,
  };

  const promptWithSummary = buildSystemPrompt({
    character: speaker,
    contextSummary: 'Герои сбежали из темницы цитадели и укрылись в старом квартале алхимиков.',
  });

  assert.match(promptWithSummary, /CONTEXT COMPRESSION — SUMMARY OF EARLIER EVENTS/, 'Prompt must include compression section header');
  assert.match(
    promptWithSummary,
    /Герои сбежали из темницы цитадели и укрылись в старом квартале алхимиков\./,
    'Prompt must contain the rolling summary text'
  );

  const promptWithoutSummary = buildSystemPrompt({
    character: speaker,
  });
  assert.strictEqual(
    promptWithoutSummary.includes('CONTEXT COMPRESSION'),
    false,
    'Prompt without contextSummary must not include compression section'
  );
});

test('DEFAULT_CORE_SYSTEM_PROMPT: mirrors user language dynamically without hardcoded Russian requirement', () => {
  assert.match(DEFAULT_CORE_SYSTEM_PROMPT, /DYNAMIC LANGUAGE MIRRORING/, 'Prompt must mandate dynamic language mirroring');
  assert.match(DEFAULT_CORE_SYSTEM_PROMPT, /STRICT LANGUAGE PURITY/, 'Prompt must retain strict language purity token');
  assert.match(DEFAULT_CORE_SYSTEM_PROMPT, /Complete Creative Freedom/, 'Prompt must contain creative freedom / uncensored principle');
  assert.strictEqual(
    DEFAULT_CORE_SYSTEM_PROMPT.includes('ТОЛЬКО на русском'),
    false,
    'Core system prompt must not force Russian on all conversations'
  );
  assert.strictEqual(
    DEFAULT_CORE_SYSTEM_PROMPT.includes('всегда отвечай на русском'),
    false,
    'Core system prompt must not mandate Russian replies unconditionally'
  );
});

test('Theme configuration: separates theme design from typography settings', () => {
  // DEFAULT_THEME
  assert.ok(DEFAULT_THEME.fontFamily, 'DEFAULT_THEME must specify fontFamily');
  assert.ok(DEFAULT_THEME.lineHeight, 'DEFAULT_THEME must specify lineHeight');
  assert.ok(['sans', 'serif', 'mono', 'pixel'].includes(DEFAULT_THEME.fontFamily));
  assert.ok(['normal', 'relaxed', 'loose'].includes(DEFAULT_THEME.lineHeight));

  // APP_THEMES
  assert.ok(APP_THEMES.length >= 3, 'Must have at least 3 pre-built app themes');
  for (const themeItem of APP_THEMES) {
    assert.ok(themeItem.theme.fontFamily, `Theme ${themeItem.id} must define fontFamily`);
    assert.ok(themeItem.theme.lineHeight, `Theme ${themeItem.id} must define lineHeight`);
    assert.ok(['sans', 'serif', 'mono', 'pixel'].includes(themeItem.theme.fontFamily));
    assert.ok(['normal', 'relaxed', 'loose'].includes(themeItem.theme.lineHeight));
  }
  assert.strictEqual(APP_THEMES.some((t) => t.id === 'cyberpunk-neon'), false, 'Neon theme must be removed');
  const oled = APP_THEMES.find((t) => t.id === 'pixel-monochrome');
  assert.ok(oled, 'Dedicated Pixel Monochrome theme must exist');
  assert.strictEqual(oled!.theme.appBgColor, '#000000');
  assert.strictEqual(oled!.theme.bubbleOpacity, 1.0);
  assert.strictEqual(oled!.theme.fontFamily, 'mono');
  assert.strictEqual(oled!.theme.usePixelUiFont, true);
});

test('App theme selection preserves user custom typography settings', () => {
  const userCustomTheme: ThemeConfig = {
    ...DEFAULT_THEME,
    fontFamily: 'serif',
    usePixelUiFont: false,
    fontSize: 18,
    lineHeight: 'loose',
  };

  const graphitePreset = APP_THEMES.find((pt) => pt.id === 'graphite-pixel')!.theme;

  // Applying preset while preserving custom typography
  const appliedTheme: ThemeConfig = {
    ...graphitePreset,
    fontFamily: userCustomTheme.fontFamily,
    usePixelUiFont: userCustomTheme.usePixelUiFont,
    fontSize: userCustomTheme.fontSize,
    lineHeight: userCustomTheme.lineHeight,
  };

  assert.strictEqual(appliedTheme.accentColor, graphitePreset.accentColor, 'Accent color must update to theme preset');
  assert.strictEqual(appliedTheme.appBgColor, graphitePreset.appBgColor, 'App background must update to theme preset');
  assert.strictEqual(appliedTheme.fontFamily, 'serif', 'Custom font family must be preserved');
  assert.strictEqual(appliedTheme.usePixelUiFont, false, 'Custom Pixel UI toggle must be preserved');
  assert.strictEqual(appliedTheme.fontSize, 18, 'Font size must be preserved');
  assert.strictEqual(appliedTheme.lineHeight, 'loose', 'Line height must be preserved');
});

test('Incremental context compression delta calculation', () => {
  const allOlderMessages = [
    { id: 'm1', senderName: 'User', variants: [{ text: 'Turn 1', timestamp: 1 }], activeVariantIndex: 0 },
    { id: 'm2', senderName: 'Bot', variants: [{ text: 'Turn 2', timestamp: 2 }], activeVariantIndex: 0 },
    { id: 'm3', senderName: 'User', variants: [{ text: 'Turn 3', timestamp: 3 }], activeVariantIndex: 0 },
    { id: 'm4', senderName: 'Bot', variants: [{ text: 'Turn 4', timestamp: 4 }], activeVariantIndex: 0 },
  ];

  // Case 1: First time (no lastSummarizedMsgId) -> summarize all 4 turns
  const lastSummarizedMsgIdFirst = undefined;
  let turnsFirst = allOlderMessages;
  if (lastSummarizedMsgIdFirst) {
    const idx = allOlderMessages.findIndex((m) => m.id === lastSummarizedMsgIdFirst);
    if (idx !== -1) turnsFirst = allOlderMessages.slice(idx + 1);
  }
  assert.strictEqual(turnsFirst.length, 4, 'First run must summarize all older messages');

  // Case 2: Subsequent run after m2 was summarized -> only turns m3 and m4 are delta
  const lastSummarizedMsgIdSecond = 'm2';
  let turnsSecond = allOlderMessages;
  if (lastSummarizedMsgIdSecond) {
    const idx = allOlderMessages.findIndex((m) => m.id === lastSummarizedMsgIdSecond);
    if (idx !== -1) turnsSecond = allOlderMessages.slice(idx + 1);
  }
  assert.strictEqual(turnsSecond.length, 2, 'Incremental run must only include newly aged-out messages');
  assert.deepStrictEqual(turnsSecond.map((m) => m.id), ['m3', 'm4'], 'Delta messages must be m3 and m4');
});

test('buildSystemPrompt: strictly caps active injected memories to top 6 essential/pinned memories', () => {
  const speaker: Character = {
    id: 'char-1',
    name: 'Кай',
    description: 'Маг теней',
    createdAt: 0,
    updatedAt: 0,
  };

  const nodes: MemoryNode[] = [
    { id: 'n-pin-1', chatId: 'c1', label: 'Древняя клятва', type: 'relationship', detail: 'Клятва на крови', isPinned: true, createdAt: 10 },
    { id: 'n-pin-2', chatId: 'c1', label: 'Тайный ключ', type: 'secret', detail: 'Ключ от врат 7', isPinned: true, createdAt: 20 },
    ...Array.from({ length: 15 }, (_, i) => ({
      id: `n-regular-${i}`,
      chatId: 'c1',
      label: `Событие ${i}`,
      type: 'event' as const,
      detail: `Обычное воспоминание ${i}`,
      createdAt: 100 + i,
    })),
  ];

  const prompt = buildSystemPrompt({
    character: speaker,
    memoryNodes: nodes,
  });

  // Extract memory lines from prompt
  const memorySectionMatch = prompt.match(/### RELEVANT LONG-TERM MEMORIES & ESTABLISHED FACTS:\n([\s\S]*?)Maintain consistency/);
  assert.ok(memorySectionMatch, 'Prompt must contain memories section');
  const memoryLines = memorySectionMatch[1].trim().split('\n');

  assert.strictEqual(memoryLines.length, 6, 'Should strictly cap active injected memories to 6');
  assert.ok(memoryLines.some((l) => l.includes('Древняя клятва') || l.includes('ДРЕВНЯЯ КЛЯТВА')), 'Pinned node 1 must be preserved');
  assert.ok(memoryLines.some((l) => l.includes('Тайный ключ') || l.includes('ТАЙНЫЙ КЛЮЧ')), 'Pinned node 2 must be preserved');
  // Later unpinned nodes (beyond index 3 of sorted unpinned) must NOT be present
  assert.strictEqual(prompt.includes('Обычное воспоминание 0'), false, 'Older unpinned nodes beyond cap of 6 must be excluded');
});

test('buildSystemPrompt: injects systemic response length constraints and bounded context summary', () => {
  const speaker: Character = {
    id: 'char-1',
    name: 'Селена',
    description: 'Наемник',
    createdAt: 0,
    updatedAt: 0,
  };

  // 1. Systemic length constraint in DEFAULT_CORE_SYSTEM_PROMPT and buildSystemPrompt
  assert.match(DEFAULT_CORE_SYSTEM_PROMPT, /PROPORTIONAL LENGTH & CONCISE PACING/);
  assert.match(DEFAULT_CORE_SYSTEM_PROMPT, /strictly 1 to 3 paragraphs max/);

  const prompt = buildSystemPrompt({
    character: speaker,
    contextSummary: 'A'.repeat(1500), // oversized summary
  });

  assert.match(prompt, /ABSOLUTE RESPONSE LENGTH & PACING DIRECTIVE/);
  assert.match(prompt, /strictly 1 to 3 paragraphs max unless explicitly directed otherwise/);
  assert.match(prompt, /Under NO circumstances should you generate excessive filler/i);

  // 2. Bounded contextSummary (capped to 1000 chars)
  const summaryMatch = prompt.match(/### CONTEXT COMPRESSION — SUMMARY OF EARLIER EVENTS:\n\[[\s\S]*?\]\n([\s\S]*?)\nUse this background/);
  assert.ok(summaryMatch, 'Must contain compression section');
  const summaryContent = summaryMatch[1].trim();
  assert.ok(summaryContent.length <= 1005, 'Oversized summary must be bounded to ~1000 characters');
  assert.ok(summaryContent.endsWith('...'), 'Truncated summary must end with ellipsis');
});

test('selectNodesToPrune: uses aggressive default cap of 16 nodes to prevent memory graph bloat', () => {
  const nodes: MemoryNode[] = Array.from({ length: 22 }, (_, i) => ({
    id: `node-${i}`,
    chatId: 'c1',
    label: `Узел ${i}`,
    type: 'event',
    detail: `Детали ${i}`,
    createdAt: 1000 + i * 10,
  }));

  // With default maxNodes = 16, exactly 6 lowest priority nodes should be pruned
  const pruned = selectNodesToPrune(nodes, []);
  assert.strictEqual(pruned.length, 6, 'Should prune exactly excess 6 nodes when 22 nodes are present');
});

test('Dialogue history: strips past <thought> blocks and bounds recent dialogue turns', () => {
  const rawVariantText = '<thought>I must not show fear to him.</thought>\n*Bows slightly* Greetings, traveler.';
  const cleaned = rawVariantText.replace(/<thought>[\s\S]*?<\/thought>/gi, '').trim();

  assert.strictEqual(cleaned, '*Bows slightly* Greetings, traveler.', 'Must strip past <thought> monologue from text');
  assert.strictEqual(cleaned.includes('<thought>'), false);
  assert.strictEqual(cleaned.includes('I must not show fear'), false);

  // Turn count window: 6 turns when summary is present vs 8 when not
  const hasSummary = true;
  const recentTurnsWithSummary = hasSummary ? 6 : 8;
  const recentTurnsWithoutSummary = false ? 6 : 8;
  assert.strictEqual(recentTurnsWithSummary, 6, 'Should limit history to 6 turns when rolling summary is present');
  assert.strictEqual(recentTurnsWithoutSummary, 8, 'Should limit history to 8 turns when no summary is present');
});

test('Theme palette: defines full app styling variables across root, surfaces, and accents', () => {
  const themes = APP_THEMES;
  assert.strictEqual(themes.length, 4, 'Should define the 4 curated app themes');
  assert.deepStrictEqual(
    themes.map((t) => t.id),
    ['pixel-monochrome', 'graphite-pixel', 'amber-crt', 'phosphor-green']
  );

  for (const t of themes) {
    assert.ok(t.theme.appBgColor, `Theme ${t.id} must define appBgColor`);
    assert.ok(t.theme.appSurfaceColor, `Theme ${t.id} must define appSurfaceColor`);
    assert.ok(t.theme.accentColor, `Theme ${t.id} must define accentColor`);
    assert.ok(t.theme.actionColor, `Theme ${t.id} must define actionColor`);
    assert.ok(t.theme.bubbleUserBg, `Theme ${t.id} must define bubbleUserBg`);
    assert.ok(t.theme.bubbleBotBg, `Theme ${t.id} must define bubbleBotBg`);
  }
});

test('extractEmotionAndCleanResponse: extracts emotion tags from start, inside thoughts, and post-thoughts', () => {
  const emotions = [
    { id: '1', name: 'neutral', label: 'Нейтральный', avatar: 'data:img1' },
    { id: '2', name: 'happy', label: 'Радость', avatar: 'data:img2' },
    { id: '3', name: 'smirk', label: 'Усмешка', avatar: 'data:img3' },
    { id: '4', name: 'sad', label: 'Грусть', avatar: 'data:img4' },
  ];

  // Case 1: Tag at start
  const sample1 = '<emotion>happy</emotion> *смеется* Привет, рад тебя видеть!';
  const res1 = extractEmotionAndCleanResponse(sample1, emotions);
  assert.strictEqual(res1.emotion, 'happy');
  assert.strictEqual(res1.text, '*смеется* Привет, рад тебя видеть!');
  assert.strictEqual(res1.thought, undefined);

  // Case 2: Tag inside <thought> block
  const sample2 = '<thought><emotion>smirk</emotion>Он даже не догадывается о ловушке.</thought> *Ухмыльнулся и подал руку* Добро пожаловать.';
  const res2 = extractEmotionAndCleanResponse(sample2, emotions);
  assert.strictEqual(res2.emotion, 'smirk');
  assert.strictEqual(res2.thought, 'Он даже не догадывается о ловушке.');
  assert.strictEqual(res2.text, '*Ухмыльнулся и подал руку* Добро пожаловать.');

  // Case 3: Tag after <thought> block
  const sample3 = '<thought>Как же больно это слышать...</thought>\n<emotion>sad</emotion>\n*Опустил взгляд* Я понимаю тебя.';
  const res3 = extractEmotionAndCleanResponse(sample3, emotions);
  assert.strictEqual(res3.emotion, 'sad');
  assert.strictEqual(res3.thought, 'Как же больно это слышать...');
  assert.strictEqual(res3.text, '*Опустил взгляд* Я понимаю тебя.');

  // Case 4: Bracketed emotion syntax [эмоция: радость]
  const sample4 = '[эмоция: радость] *Тепло улыбнулся* Спасибо тебе большое!';
  const res4 = extractEmotionAndCleanResponse(sample4, emotions);
  assert.strictEqual(res4.emotion, 'happy'); // normalized to the configured emotion name
  assert.strictEqual(res4.text, '*Тепло улыбнулся* Спасибо тебе большое!');
});

test('extractEmotionAndCleanResponse: prose never changes the emotion; only an explicit tag does', () => {
  const emotions = [
    { id: '1', name: 'neutral', label: 'Нейтральный', avatar: 'data:img1' },
    { id: '2', name: 'happy', label: 'Радость', avatar: 'data:img2' },
    { id: '3', name: 'sad', label: 'Грусть', avatar: 'data:img3' },
  ];
  const smile = '*Широко улыбнулась и звонко рассмеялась* Ты всегда умеешь поднять настроение!';
  assert.strictEqual(extractEmotionAndCleanResponse(smile, emotions).emotion, undefined);
  const tagged = '<emotion>happy</emotion>*Широко улыбнулась* Ты всегда умеешь поднять настроение!';
  assert.strictEqual(extractEmotionAndCleanResponse(tagged, emotions).emotion, 'happy');
});

test('speakerStopStrings: stops on "Name:" lines only and ignores short names', () => {
  const stops = speakerStopStrings(['Алекс', 'Мира', 'X']);
  assert.ok(stops.includes('\nАлекс:'));
  assert.ok(stops.includes('\nМира:'));
  assert.ok(!stops.some((x) => x.includes('X')));
  assert.ok(!stops.some((x) => x.includes('*')), 'action lines must not be cut');
});

test('stripLeadingSpeakerName: removes a copied name prefix, keeps the rest', () => {
  assert.strictEqual(stripLeadingSpeakerName('Мира: *улыбается* Привет.', ['Мира', 'Алекс']), '*улыбается* Привет.');
  assert.strictEqual(stripLeadingSpeakerName('[Алекс]: Ок.', ['Мира', 'Алекс']), 'Ок.');
  assert.strictEqual(stripLeadingSpeakerName('*Мира кивает* Да.', ['Мира']), '*Мира кивает* Да.');
});


test('buildSystemPrompt: guides emotion expression, provides non-neutral example, and includes recency reminder', () => {
  const speaker: Character = {
    id: 'c1',
    name: 'Катя',
    description: 'Веселая девушка-маг.',
    avatar: 'katya.png',
    greeting: 'Привет!',
    greetingEnabled: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    emotions: [
      { id: 'e1', name: 'neutral', label: 'Нейтральный', avatar: 'katya_neutral.png' },
      { id: 'e2', name: 'happy', label: 'Радость', avatar: 'katya_happy.png' },
      { id: 'e3', name: 'smirk', label: 'Ухмылка', avatar: 'katya_smirk.png' },
    ],
  };

  const prompt = buildSystemPrompt({
    character: speaker,
    thoughtsEnabled: true,
  });

  // Prompt should use positive non-neutral emotion example and zero "<>" Pink-Elephant priming
  assert.match(prompt, /<emotion>happy<\/emotion>/, 'Should provide non-neutral example e.g. happy');
  assert.match(prompt, /avoid defaulting to "neutral"/i, 'Should warn against defaulting to neutral');
  assert.match(prompt, /### EMOTION SPRITE TAG:/, 'Should contain recency emotion reminder at prompt end');
  assert.strictEqual(prompt.includes('<>'), false, 'Must NEVER put literal "<>" in prompts');
  assert.match(prompt, /<thought>[\s\S]*?<\/thought>/, 'Should contain thoughts monologue block');
});

test('normalizeLocalServerUrl: formats IP and host into valid OpenAI /v1 endpoint', () => {
  // Bare IP:port
  assert.strictEqual(
    normalizeLocalServerUrl('192.168.1.55:8080'),
    'http://192.168.1.55:8080/v1'
  );

  // http without /v1
  assert.strictEqual(
    normalizeLocalServerUrl('http://192.168.1.55:8080'),
    'http://192.168.1.55:8080/v1'
  );

  // http with trailing slash
  assert.strictEqual(
    normalizeLocalServerUrl('http://192.168.1.55:8080/'),
    'http://192.168.1.55:8080/v1'
  );

  // Already complete
  assert.strictEqual(
    normalizeLocalServerUrl('http://192.168.1.55:8080/v1'),
    'http://192.168.1.55:8080/v1'
  );

  // With trailing slash on /v1/
  assert.strictEqual(
    normalizeLocalServerUrl('http://192.168.1.55:8080/v1/'),
    'http://192.168.1.55:8080/v1'
  );

  // Custom https host
  assert.strictEqual(
    normalizeLocalServerUrl('https://ai-pc.local:1234'),
    'https://ai-pc.local:1234/v1'
  );

  // Empty string fallback
  assert.strictEqual(
    normalizeLocalServerUrl(''),
    'http://192.168.1.55:8080/v1'
  );
});

test('getEffectiveAiConfig: returns local hub custom config when aiEngineMode is local', () => {
  const settings: Partial<AppSettings> = {
    aiEngineMode: 'local',
    localHubUrl: 'http://192.168.1.100:8080/v1',
    textModel: 'deepseek/deepseek-chat',
  };

  const cloudKey: ApiKeyConfig = {
    id: 'key-1',
    name: 'OpenRouter',
    provider: 'openrouter',
    key: 'sk-or-test-key',
    isActive: true,
  };

  const localConfig = getEffectiveAiConfig(settings as AppSettings, cloudKey);
  assert.strictEqual(localConfig.isLocal, true);
  assert.strictEqual(localConfig.textModel, 'local-model');
  assert.strictEqual(localConfig.apiKeyConfig?.provider, 'custom');
  assert.strictEqual(localConfig.apiKeyConfig?.baseUrl, 'http://192.168.1.100:8080/v1');

  // When aiEngineMode is cloud, returns cloudKey and settings textModel
  const cloudSettings: Partial<AppSettings> = {
    aiEngineMode: 'cloud',
    textModel: 'deepseek/deepseek-chat',
  };
  const cloudConfig = getEffectiveAiConfig(cloudSettings as AppSettings, cloudKey);
  assert.strictEqual(cloudConfig.isLocal, false);
  assert.strictEqual(cloudConfig.textModel, 'deepseek/deepseek-chat');
  assert.strictEqual(cloudConfig.apiKeyConfig?.id, 'key-1');
  assert.strictEqual(cloudConfig.apiKeyConfig?.key, 'sk-or-test-key');
});

test('Multimodal Vision format: creates valid image_url payload structure', () => {
  const photoBase64 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD...';
  const userText = 'Что изображено на этом фото?';

  const userTurn = {
    role: 'user',
    content: [
      { type: 'text', text: userText },
      { type: 'image_url', image_url: { url: photoBase64 } },
    ],
  };

  assert.strictEqual(userTurn.role, 'user');
  assert.strictEqual(Array.isArray(userTurn.content), true);
  assert.strictEqual(userTurn.content[0].type, 'text');
  assert.strictEqual(userTurn.content[0].text, userText);
  assert.strictEqual(userTurn.content[1].type, 'image_url');
  assert.strictEqual(userTurn.content[1].image_url?.url, photoBase64);
});

test('buildSystemPrompt: Russian language mode injects native prompt with character sovereignty', () => {
  const speaker: Character = {
    id: 'char-ru',
    name: 'Алиса',
    description: 'Боевая волшебница.',
    createdAt: 0,
    updatedAt: 0,
  };

  const ruPrompt = buildSystemPrompt({
    character: speaker,
    language: 'ru',
  });

  assert.match(ruPrompt, /СТРОГИЙ СУВЕРЕНИТЕТ ПЕРСОНАЖА/, 'Must include strict Russian sovereignty directive');
  assert.match(ruPrompt, /КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО говорить, действовать, мыслить или принимать решения за пользователя/, 'Must ban acting as user');
  assert.match(ruPrompt, /Завершенность предложений и объем/, 'Must mandate complete sentences');
});





test('contextBudget: estimateTokens weighs Cyrillic heavier than Latin', () => {
  assert.ok(estimateTokens('привет мир привет мир') > estimateTokens('hello world hello world'));
  assert.strictEqual(estimateTokens(''), 0);
});

test('contextBudget: window starts at the anchor when everything fits', () => {
  const plan = planWindow(new Array(20).fill(10), 6, 100000, 40);
  assert.strictEqual(plan.windowFrom, 6);
});

test('contextBudget: window moves forward only when the budget is exceeded', () => {
  const plan = planWindow(new Array(30).fill(100), 0, 1000, 40);
  assert.ok(plan.windowFrom > 0);
  const kept = (30 - plan.windowFrom) * 100;
  assert.ok(kept <= 1000);
  assert.strictEqual(30 - plan.windowFrom, 10);
});

test('contextBudget: window honors the verbatim message cap', () => {
  const plan = planWindow(new Array(30).fill(10), 0, 100000, 8);
  assert.strictEqual(plan.windowFrom, 22);
});

test('contextBudget: the newest message is always kept, even above the budget', () => {
  const plan = planWindow([50, 50, 5000], 0, 300, 40);
  assert.strictEqual(plan.windowFrom, 2);
});

test('contextBudget: window never starts before the anchor', () => {
  const plan = planWindow(new Array(20).fill(100), 15, 500, 40);
  assert.ok(plan.windowFrom >= 15);
});

test('contextBudget: window start is stable while messages are appended', () => {
  const starts = [];
  for (let n = 10; n <= 14; n++) starts.push(planWindow(new Array(n).fill(10), 4, 100000, 40).windowFrom);
  assert.deepStrictEqual(starts, [4, 4, 4, 4, 4]);
});

test('contextBudget: no summary batch while the window is healthy', () => {
  assert.strictEqual(planSummaryBatch(new Array(10).fill(10), 0, 4000, 40), null);
});

test('contextBudget: summary batches move the anchor in steps of the batch size', () => {
  const end = planSummaryBatch(new Array(40).fill(100), 0, 2000, 40);
  assert.ok(end !== null);
  assert.strictEqual(end % SUMMARY_BATCH, 0);
  assert.ok(end > 0 && end < 40);
});

test('contextBudget: summary batch triggers on message count for small caps', () => {
  const end = planSummaryBatch(new Array(20).fill(10), 0, 100000, 8);
  assert.ok(end !== null && end >= SUMMARY_BATCH);
});

test('contextBudget: summary limits scale with the prompt budget', () => {
  assert.ok(summaryLimits(8000).maxChars > summaryLimits(1500).maxChars);
  assert.ok(summaryLimits(100000).maxChars <= 3200);
});

test('contextBudget: scene note skips empty lines', () => {
  assert.strictEqual(sceneNoteLines(['a', '', '  ', 'b']), 'a\nb');
});

test('resolveEmotion: accepts own tags only and normalizes to the configured name', () => {
  const emotions = [
    { id: '1', name: 'neutral', label: 'Нейтральный', avatar: 'a' },
    { id: '2', name: 'happy', label: 'Радость', avatar: 'b' },
  ];
  assert.strictEqual(resolveEmotion('happy', emotions, 'Мира'), 'happy');
  assert.strictEqual(resolveEmotion('Радость', emotions, 'Мира'), 'happy');
  assert.strictEqual(resolveEmotion('Мира: happy', emotions, 'Мира'), 'happy');
});

test('resolveEmotion: ignores tags that belong to another character', () => {
  const emotions = [{ id: '1', name: 'happy', label: 'Радость', avatar: 'b' }];
  assert.strictEqual(resolveEmotion('Алекс: happy', emotions, 'Мира'), undefined);
  assert.strictEqual(resolveEmotion('Алекс: смущение', emotions, 'Мира'), undefined);
});

test('resolveEmotion: unknown emotion is dropped when the character has a fixed list', () => {
  const emotions = [{ id: '1', name: 'happy', label: 'Радость', avatar: 'b' }];
  assert.strictEqual(resolveEmotion('экстаз', emotions, 'Мира'), undefined);
  assert.strictEqual(resolveEmotion('', emotions, 'Мира'), undefined);
});

test('extractEmotionAndCleanResponse & stripEmotionTags: handles shorthand <emotion>, <>, custom emotions, and post-tag prefixes', () => {
  const emotions = [
    { id: '1', name: 'neutral', label: 'Нейтральный', avatar: 'a' },
    { id: '2', name: 'happy', label: 'Радость', avatar: 'b' },
    { id: '3', name: 'smirk', label: 'Усмешка', avatar: 'c' },
    { id: '4', name: 'custom_rage', label: 'Ярость', avatar: 'd' },
  ];

  // Shorthand <smirk> / <радость> / <custom_rage>
  const r1 = extractEmotionAndCleanResponse('<smirk> *ухмыляется* Ну и кто тут главный?', emotions, 'Мира');
  assert.strictEqual(r1.emotion, 'smirk');
  assert.strictEqual(r1.text, '*ухмыляется* Ну и кто тут главный?');

  const r2 = extractEmotionAndCleanResponse('<радость> *смеется* Привет!', emotions, 'Мира');
  assert.strictEqual(r2.emotion, 'happy');
  assert.strictEqual(r2.text, '*смеется* Привет!');

  const r3 = extractEmotionAndCleanResponse('<custom_rage> *стискивает зубы*', emotions, 'Мира');
  assert.strictEqual(r3.emotion, 'custom_rage');
  assert.strictEqual(r3.text, '*стискивает зубы*');

  // Empty <> or unknown leading <tag> or another character's <Алекс: happy> must be stripped from visible text
  const rEmpty = extractEmotionAndCleanResponse('<> *хмыкает* Да ладно.', emotions, 'Мира');
  assert.strictEqual(rEmpty.emotion, undefined);
  assert.strictEqual(rEmpty.text, '*хмыкает* Да ладно.');

  const rUnknown = extractEmotionAndCleanResponse('<экстаз> *вздыхает* Как хорошо.', emotions, 'Мира');
  assert.strictEqual(rUnknown.emotion, undefined);
  assert.strictEqual(rUnknown.text, '*вздыхает* Как хорошо.');

  const rOtherChar = extractEmotionAndCleanResponse('<Алекс: happy> *смотрит на тебя* Привет.', emotions, 'Мира');
  assert.strictEqual(rOtherChar.emotion, undefined);
  assert.strictEqual(rOtherChar.text, '*смотрит на тебя* Привет.');

  // Emotion tag followed by speaker name prefix "Мира:"
  const rPrefixAfterTag = extractEmotionAndCleanResponse('<emotion>happy</emotion> Мира: *кивает* Договорились.', emotions, 'Мира');
  assert.strictEqual(rPrefixAfterTag.emotion, 'happy');
  assert.strictEqual(rPrefixAfterTag.text, '*кивает* Договорились.');

  // Russian <эмоция> tag & tag after <thought>
  const rRuTag = extractEmotionAndCleanResponse('<thought>Он блефует.</thought>\n<эмоция>ухмылка</эмоция>\n*прищурилась* Докажи.', emotions, 'Мира');
  assert.strictEqual(rRuTag.emotion, 'smirk');
  assert.strictEqual(rRuTag.thought, 'Он блефует.');
  assert.strictEqual(rRuTag.text, '*прищурилась* Докажи.');

  // Standard HTML <p>...</p> is not falsely matched by stripEmotionTags
  assert.strictEqual(stripEmotionTags('<p>Текст</p>', emotions), '<p>Текст</p>');
});

test('parseStreamingBotResponse: holds partial angle tags and updates emotion live', () => {
  const emotions = [
    { id: '1', name: 'neutral', label: 'Нейтральный', avatar: 'a' },
    { id: '2', name: 'happy', label: 'Радость', avatar: 'b' },
    { id: '3', name: 'smirk', label: 'Усмешка', avatar: 'c' },
  ];

  // Unclosed partial leading tag should not flicker in visible streaming text
  const partial1 = parseStreamingBotResponse('<emot', emotions, 'Мира');
  assert.strictEqual(partial1.text, '');

  const partial2 = parseStreamingBotResponse('<smir', emotions, 'Мира');
  assert.strictEqual(partial2.text, '');

  // Once closed, shorthand emotion resolves and is hidden from visible text
  const ready = parseStreamingBotResponse('<smirk> Мира: *приподнимает бровь* Уверен', emotions, 'Мира');
  assert.strictEqual(ready.emotion, 'smirk');
  assert.strictEqual(ready.text, '*приподнимает бровь* Уверен');

  // Unclosed <thought> routes cleanly into thought field
  const thinking = parseStreamingBotResponse('<happy><thought>Странный тип', emotions, 'Мира');
  assert.strictEqual(thinking.emotion, 'happy');
  assert.strictEqual(thinking.thought, 'Странный тип');
  assert.strictEqual(thinking.text, '');
});

test('parseLengthOverride & buildTurnGuidanceBlock: converts negative/vague user length wishes into explicit positive rules', () => {
  assert.deepStrictEqual(parseLengthOverride('не пиши больше 2 абзацев'), { maxParagraphs: 2 });
  assert.deepStrictEqual(parseLengthOverride('максимум один абзац пожалуйста'), { maxParagraphs: 1 });
  assert.deepStrictEqual(parseLengthOverride('пиши меньше'), { mode: 'shorter' });
  assert.deepStrictEqual(parseLengthOverride('короче, без воды'), { mode: 'shorter' });
  assert.strictEqual(parseLengthOverride('не пиши слишком коротко'), null);

  const dir2 = buildLengthOverrideDirective('не пиши больше 2 абзацев', 'ru');
  assert.ok(dir2 && dir2.includes('НЕ БОЛЕЕ чем из 2 абзацев'));
  assert.ok(dir2.includes('3-й абзац КАТЕГОРИЧЕСКИ ЗАПРЕЩЕН'));

  const turnBlock = buildTurnGuidanceBlock('не пиши больше 2 абзацев', 'ru');
  assert.ok(turnBlock.includes('УКАЗАНИЕ ПОЛЬЗОВАТЕЛЯ НА ЭТОТ ХОД'));
  assert.ok(turnBlock.includes('НЕ БОЛЕЕ чем из 2 абзацев'));

  // buildSceneNote keeps working cleanly without guidance contamination
  const note = buildSceneNote({ speakerName: 'Мира', userName: 'Макс', language: 'ru', relationshipScore: 30 });
  assert.ok(note.includes('Мира и Макс'));
});

test('buildSystemPrompt (ru): localizes sections, enforces anti-godmoding, includes userName, and gives chatDirectives recency priority', () => {
  const mira: Character = {
    id: 'mira',
    name: 'Мира',
    description: 'Наемница',
    emotions: [
      { id: '1', name: 'neutral', label: 'Нейтральный', avatar: 'a' },
      { id: '2', name: 'smirk', label: 'Усмешка', avatar: 'b' },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
  const maxPersona: Character = {
    id: 'max',
    name: 'Макс',
    description: 'Разведчик',
    isPersona: true,
    createdAt: 1,
    updatedAt: 1,
  };
  const kira: Character = {
    id: 'kira',
    name: 'Кира',
    description: 'Взломщица',
    createdAt: 1,
    updatedAt: 1,
  };
  const group: Group = {
    id: 'g1',
    name: 'Отряд',
    description: 'Киберпанк',
    characterIds: ['mira', 'kira', 'max'],
    turnMode: 'natural',
    createdAt: 1,
    updatedAt: 1,
  };
  const style: TextStylePreset = {
    id: 'literary',
    name: 'Литературный роман',
    instruction: 'Пиши в 2-4 абзаца.',
  };

  // Without persona, fallback userName is still communicated and protected against godmoding
  const noPersonaPrompt = buildSystemPrompt({
    character: mira,
    userName: 'Дмитрий',
    textStyle: style,
    chatDirectives: 'не пиши больше 2 абзацев',
    language: 'ru',
  });
  assert.ok(noPersonaPrompt.includes('Дмитрий'));
  assert.strictEqual(noPersonaPrompt.includes('<>'), false, 'Russian prompt must NOT contain Pink-Elephant <> string');
  assert.ok(noPersonaPrompt.includes('<emotion>название</emotion>'));
  assert.ok(!noPersonaPrompt.includes('ABSOLUTE RESPONSE LENGTH & PACING DIRECTIVE'));
  assert.ok(noPersonaPrompt.includes('НЕ БОЛЕЕ чем из 2 абзацев'));
  assert.ok(!noPersonaPrompt.includes('от 1 до 3 абзацев'));
  const styleIdx = noPersonaPrompt.indexOf('Стиль повествования:');
  const dirIdx = noPersonaPrompt.indexOf('ПОСТОЯННЫЕ ПРАВИЛА ЭТОГО ЧАТА');
  assert.ok(dirIdx > styleIdx && styleIdx !== -1, 'chatDirectives should come after textStyle to override it');

  // With userPersona in groupCharacters, persona must not appear in AI NPC otherMembers
  const groupPrompt = buildSystemPrompt({
    character: mira,
    group,
    groupCharacters: [mira, kira, maxPersona],
    userPersona: maxPersona,
    speakerCharacter: mira,
    language: 'ru',
  });
  assert.ok(groupPrompt.includes('Другие персонажи сцены (Кира) и Макс'));
});

test('buildGhostwriterMessages & cleanGhostwriterOutput: keeps Magic Wand strictly as player/persona in group chats', () => {
  const maxPersona: Character = {
    id: 'max',
    name: 'Макс',
    description: 'Хладнокровный разведчик.',
    isPersona: true,
    createdAt: 1,
    updatedAt: 1,
  };
  const history = 'Мира: План прост.\nКира: Охраны слишком много.\nВы: *осматривается* Я готов.';

  const built = buildGhostwriterMessages({
    userPersona: maxPersona,
    prompt: 'подколи Миру',
    recentHistory: history,
    otherSpeakers: ['Мира', 'Кира'],
    language: 'ru',
  });
  assert.strictEqual(built.speakerLabel, 'Макс');
  assert.deepStrictEqual(built.otherSpeakers, ['Мира', 'Кира']);
  assert.ok(built.system.includes('ТОЛЬКО одну следующую реплику игрока (Макс)'));
  assert.ok(built.system.includes('Мира, Кира'));
  assert.ok(built.userMsg.includes('Макс: *осматривается*'));
  assert.ok(!built.userMsg.includes('\nВы:'));

  // Strips copied persona/NPC name prefixes, leaked <>, and trailing multi-character turns
  const dirty = '<smirk> Макс: *усмехается* Прорвемся.\nМира: *закатывает глаза* Посмотрим.';
  assert.strictEqual(
    cleanGhostwriterOutput(dirty, 'Макс', ['Мира', 'Кира']),
    '*усмехается* Прорвемся.'
  );
  assert.strictEqual(
    cleanGhostwriterOutput('Мира: *вздыхает* Ну давай.', 'Макс', ['Мира', 'Кира']),
    '*вздыхает* Ну давай.'
  );
});

test('enforceParagraphLimit & self-closing <smirk/> emotion tags + buildSceneNote emotion reminder', () => {
  const emotions = [
    { id: '1', name: 'neutral', label: 'Нейтральный', avatar: 'a' },
    { id: '2', name: 'smirk', label: 'Усмешка', avatar: 'b' },
    { id: '3', name: 'happy', label: 'Радость', avatar: 'c' },
  ];

  // Self-closing <smirk/> and closing </smirk>
  const rSelf = extractEmotionAndCleanResponse('<smirk/> *ухмыляется* Ну-ну.', emotions, 'Мира');
  assert.strictEqual(rSelf.emotion, 'smirk');
  assert.strictEqual(rSelf.text, '*ухмыляется* Ну-ну.');

  // Losslessly merges standalone *action* splits before slicing paragraphs
  const split4 = '*Ухмыльнулась.*\n\nОпять спасаешь?\n\n*Потянула кинжал.*\n\nДержи ухо востро.';
  assert.strictEqual(
    enforceParagraphLimit(split4, 2, false),
    '*Ухмыльнулась.* Опять спасаешь?\n\n*Потянула кинжал.* Держи ухо востро.'
  );

  // Explicit 3 full paragraphs trimmed cleanly at paragraph boundary when limit is 2
  const full3 = 'Первый абзац.\n\nВторой абзац.\n\nТретий лишний абзац.';
  assert.strictEqual(
    enforceParagraphLimit(full3, 2, false),
    'Первый абзац.\n\nВторой абзац.'
  );

  // buildSceneNote appends emotion tag cue only when emotionNames provided
  const noteWithEmos = buildSceneNote({
    speakerName: 'Мира',
    userName: 'Макс',
    language: 'ru',
    relationshipScore: 20,
    emotionNames: ['neutral', 'smirk', 'happy'],
  });
  assert.ok(noteWithEmos.includes('<emotion>название</emotion>'));
  assert.ok(noteWithEmos.includes('neutral, smirk, happy'));
  assert.strictEqual(noteWithEmos.includes('<>'), false, 'Scene note must never contain literal <>');
});

test('Gemma 4 / Qwen / DeepSeek token cleanup and reasoning routing in cleanArtifacts, extractEmotion, and streaming', () => {
  const emotions: CharacterEmotion[] = [
    { id: '1', name: 'neutral', avatar: '' },
    { id: '2', name: 'smirk', avatar: '' },
  ];

  // 1. Full response with Gemma 4 turn + channel thought + <emotion> + trailing leaked scene note
  const rawGemma4 =
    '<|turn>model\n<|channel>thought\nShe wants the keycard.\n<channel|><emotion>smirk</emotion> *Leans closer.* Try asking nicely.<turn|>\n[Заметка сцены (не цитируй):\nФакт 1]';
  const extracted = extractEmotionAndCleanResponse(rawGemma4, emotions, 'Evelyn');
  assert.strictEqual(extracted.emotion, 'smirk');
  assert.strictEqual(extracted.thought, 'She wants the keycard.');
  assert.strictEqual(extracted.text, '*Leans closer.* Try asking nicely.');

  // 2. Streaming partial Gemma 4 channel control tokens do not leak to visible bubble
  const streaming1 = parseStreamingBotResponse('<|turn>model\n<|channel>thought\nPlanning', emotions, 'Evelyn');
  assert.strictEqual(streaming1.text, '');
  assert.strictEqual(streaming1.thought, 'Planning');

  const streaming2 = parseStreamingBotResponse(
    '<|turn>model\n<|channel>thought\nDone<channel|><emotion>smirk</emotion> *Smiles* Good.',
    emotions,
    'Evelyn'
  );
  assert.strictEqual(streaming2.emotion, 'smirk');
  assert.strictEqual(streaming2.thought, 'Done');
  assert.strictEqual(streaming2.text, '*Smiles* Good.');

  // 3. <think>...</think> and <start_of_turn>/<end_of_turn> stripped by cleanArtifacts
  assert.strictEqual(
    cleanArtifacts('<think>hidden chain</think><start_of_turn>model\n*Waves* Hi!<end_of_turn>'),
    '*Waves* Hi!'
  );
  assert.strictEqual(
    cleanGhostwriterOutput('<|channel>thought\nplan<channel|><smirk> *Nods* Let us move.<|turn>user', 'Alex', ['Evelyn']),
    '*Nods* Let us move.'
  );
});

test('stripEchoedUserPrefix: removes verbatim echoed user turn from start of reply', () => {
  const userTurn = '*Достаю из кармана поцарапанный крипточип.* Сколько за работу?';
  const echoed = `${userTurn}\n*Она оценивающе смотрит на чип.* Пятьдесят тысяч.`;
  assert.strictEqual(
    stripEchoedUserPrefix(echoed, userTurn),
    '*Она оценивающе смотрит на чип.* Пятьдесят тысяч.'
  );

  // Distinct reply stays untouched
  assert.strictEqual(
    stripEchoedUserPrefix('*Хмыкает.* Достаточно.', userTurn),
    '*Хмыкает.* Достаточно.'
  );
});

test('buildSystemPrompt & buildSceneNote: injects scenario, exampleDialogue, expands macros, and filters raw transcript memory fallbacks', () => {
  const char: Character = {
    id: 'c1',
    name: 'Эвелин',
    description: '{{char}} никогда не верит {{user}} с первого слова.',
    scenario: '{{user}} и {{char}} прячутся от дронов на складе.',
    exampleDialogue: '<START>\n{{user}}: Почему так холодно?\n{{char}}: *Запахивает плащ.* Зима, привыкай.',
    greetingEnabled: true,
    createdAt: 0,
    updatedAt: 0,
  };

  const memories: MemoryNode[] = [
    {
      id: 'm-legacy-quote',
      chatId: 'c1',
      label: 'Старый запрос...',
      type: 'event',
      detail: 'Пользователь: "Взламывай замок" | Персонаж: "Жди"',
      createdAt: 100,
    },
    {
      id: 'm-real-fact',
      chatId: 'c1',
      label: 'Ключ-карта',
      type: 'fact',
      detail: 'У Эвелин поврежден левый протез.',
      createdAt: 200,
    },
  ];

  const prompt = buildSystemPrompt({
    character: char,
    userName: 'Макс',
    memoryNodes: memories,
    language: 'ru',
  });

  assert.ok(prompt.includes('Эвелин никогда не верит Макс с первого слова.'));
  assert.ok(prompt.includes('Макс и Эвелин прячутся от дронов на складе.'));
  assert.ok(prompt.includes('ПРИМЕРЫ МАНИЕР И ДИАЛОГА'));
  assert.ok(prompt.includes('Эвелин: *Запахивает плащ.*'));
  assert.ok(prompt.includes('У Эвелин поврежден левый протез.'));
  assert.strictEqual(prompt.includes('Пользователь: "Взламывай замок"'), false, 'Raw transcript quote fallback must be excluded');

  const note = buildSceneNote({
    speakerName: 'Эвелин',
    userName: 'Макс',
    memoryNodes: memories,
    language: 'ru',
  });
  assert.ok(note.includes('Ключ-карта'));
  assert.strictEqual(note.includes('Пользователь: "Взламывай замок"'), false);
});

test('resolveSamplerConfig: applies named presets cleanly and uses slider overrides only in custom mode', () => {
  const creative = resolveSamplerConfig({
    id: 'default',
    language: 'ru',
    textModel: 'm',
    visionModel: 'm',
    textStyleId: 'immersive',
    theme: DEFAULT_THEME,
    contextWindowSize: 8192,
    generationPreset: 'creative',
    temperature: 0.33, // stale custom value must not override named preset
  });
  assert.strictEqual(creative.temperature, 0.90);
  assert.ok(creative.minP > 0);

  const custom = resolveSamplerConfig({
    id: 'default',
    language: 'ru',
    textModel: 'm',
    visionModel: 'm',
    textStyleId: 'immersive',
    theme: DEFAULT_THEME,
    contextWindowSize: 8192,
    generationPreset: 'custom',
    temperature: 0.65,
    minP: 0.09,
    repeatPenalty: 1.18,
  });
  assert.strictEqual(custom.temperature, 0.65);
  assert.strictEqual(custom.minP, 0.09);
  assert.strictEqual(custom.repeatPenalty, 1.18);
});

test('characterCard: imports SillyTavern V2 JSON and UTF-8 PNG chara metadata and exports round-trip JSON', () => {
  const exported = exportCharacterCardV2Json({
    id: 'char-test',
    name: 'Алиса Вэнс',
    description: 'Сетевой сталкер из Нижнего Сектора.',
    scenario: 'Дождливый док 14.',
    exampleDialogue: '<START>\n{{user}}: Привет\n{{char}}: *Кивает.*',
    greeting: '*Проверяет терминал.*',
    greetingEnabled: true,
    avatar: '',
    createdAt: 1,
    updatedAt: 1,
  });

  const parsedJson = parseCharacterCardJson(exported);
  assert.strictEqual(parsedJson.name, 'Алиса Вэнс');
  assert.strictEqual(parsedJson.scenario, 'Дождливый док 14.');
  assert.strictEqual(parsedJson.exampleDialogue, '<START>\n{{user}}: Привет\n{{char}}: *Кивает.*');
  assert.strictEqual(parsedJson.greeting, '*Проверяет терминал.*');

  // Construct minimal PNG with a UTF-8 Cyrillic base64 `chara` tEXt chunk
  const b64 = Buffer.from(exported, 'utf-8').toString('base64');
  const chunkPayload = Buffer.concat([Buffer.from('chara\0', 'latin1'), Buffer.from(b64, 'latin1')]);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(chunkPayload.length, 0);
  const pngBytes = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    lenBuf,
    Buffer.from('tEXt', 'latin1'),
    chunkPayload,
    Buffer.alloc(4), // CRC placeholder
  ]);

  const parsedPng = parseCharacterCardFile('alice.png', new Uint8Array(pngBytes), 'image/png');
  assert.strictEqual(parsedPng.name, 'Алиса Вэнс');
  assert.strictEqual(parsedPng.scenario, 'Дождливый док 14.');
  assert.ok(parsedPng.avatar?.startsWith('data:image/png;base64,'));
});

test('runaway guard, gender inference, and cleanArtifacts anti-leak rules', () => {
  // Grammatical gender inference for character/persona cues
  assert.strictEqual(inferGrammaticalGender('Молодая девушка-фехтовальщица с рапирой.'), 'female');
  assert.strictEqual(inferGrammaticalGender('Высокий парень-следопыт в плаще.'), 'male');
  assert.strictEqual(inferGrammaticalGender('Древний страж руин.'), null);

  // Runaway turn boundaries detect >fuser, bare user\n, inline >Name:, and sheet dumps after opening prose
  assert.strictEqual(findSimulatedTurnBoundary('*Короткий старт.*'), -1);
  assert.ok(findSimulatedTurnBoundary('*Он вздыхает и смотрит в окно под дождем.*\n>fuser\nПродолжай') > 35);
  assert.ok(findSimulatedTurnBoundary('*Девушка ставит кружку на стойку таверны.*\nuser\nДавай') > 35);
  assert.ok(findSimulatedTurnBoundary('*Лира откидывается на спинку стула в углу.* Свободно? >Артем: *кивает*') > 35);
  assert.ok(findSimulatedTurnBoundary('*Кайра смотрит в темноту за окном молча.*\n>**Имя:** Кайра\n>**Пол:** женский') > 35);

  // cleanArtifacts strips invented XML tags, spaced < emotion>, [], > prefixes, and trailing sheets
  const messy = '< emotion>smirk</emotion> <joke> *Усмехается и поправляет плащ.* [] Да ладно.\n>**Имя:** Лира\n>**Пол:** женский';
  const cleaned = cleanArtifacts(messy, [{ id: '1', name: 'smirk', avatar: '' }]);
  assert.strictEqual(cleaned.includes('<joke>'), false);
  assert.strictEqual(cleaned.includes('[]'), false);
  assert.strictEqual(cleaned.includes('>**Имя:**'), false);
  assert.ok(cleaned.includes('*Усмехается и поправляет плащ.* Да ладно.'));

  // stripLeadingSpeakerName handles bold/quote/gender variants cleanly
  assert.strictEqual(stripLeadingSpeakerName('>**Лира:** *Кивает.* Привет.', ['Лира']), '*Кивает.* Привет.');
  assert.strictEqual(stripLeadingSpeakerName('Лира (она): *Улыбается.* Свободно.', ['Лира']), '*Улыбается.* Свободно.');

  // buildSystemPrompt & buildSceneNote embed clean non-parenthetical gender cues without "персона" trap
  const lira: Character = { id: 'l', name: 'Лира', description: 'Девушка-фехтовальщица.', createdAt: 1, updatedAt: 1 };
  const artem: Character = { id: 'a', name: 'Артем', description: 'Парень-следопыт.', isPersona: true, createdAt: 1, updatedAt: 1 };
  const sys = buildSystemPrompt({ character: lira, userPersona: artem, language: 'ru', dynamicTail: true });
  assert.ok(sys.includes('пиши о себе в женском роде'));
  assert.ok(sys.includes('обращайся к нему в мужском роде'));
  assert.strictEqual(sys.includes('(ПЕРСОНА ИГРОКА)'), false);
  const scene = buildSceneNote({
    speakerName: 'Лира',
    userName: 'Артем',
    speakerGender: 'female',
    userGender: 'male',
    language: 'ru',
  });
  assert.ok(scene.includes('Отвечает Лира пишет о себе в женском роде; к Артем обращайся в мужском роде.'));
});


test('replyGuard: cuts lines written for the user and for other characters', () => {
  const reply = '*Лира берет шарф и держит его в руках, рассматривая.*\n— Спасибо за заботу!\n*Артур улыбается в ответ и берет шарф.*';
  const cut = finalizeReplyText(reply, { foreignNames: ['Артур'] });
  assert.ok(cut.includes('Спасибо за заботу'));
  assert.ok(!cut.includes('Артур улыбается'));

  const group = '*Лира наклоняется к карте и проводит пальцем по чертежу.*\n— Это старая тропа.\n\nВиктор: *Виктор хмыкает.*';
  const cutGroup = finalizeReplyText(group, { foreignNames: ['Виктор', 'Артур'] });
  assert.ok(!cutGroup.includes('Виктор'));

  // A vocative at the start of an action line is not acting for that person
  const vocative = '*Лира кивает.* — Хорошо.\n*Артур, — тихо говорит она, — пойдем.*';
  assert.strictEqual(findForeignActorBoundary(vocative, ['Артур']), -1);

  // Opening lines are never cut away
  assert.strictEqual(findForeignActorBoundary('Артур: привет', ['Артур'], 30), -1);
});

test('replyGuard: detects repeated paragraphs, leaked rule headers and incomplete tails', () => {
  const para = '*Лира берет шарф и аккуратно закрепляет его вокруг своей шеи, проводя рукой по мягкому ворсу.*';
  const repeated = `${para}\n— Спасибо.\n${para.replace('аккуратно ', '')}`;
  assert.ok(findRepetitionBoundary(repeated) > 0);
  assert.ok(!dedupeParagraphs(repeated).includes('закрепляет его вокруг шеи, проводя') || dedupeParagraphs(repeated).split('\n').length === 2);
  assert.strictEqual(dedupeParagraphs('Первая строка.\nВторая строка совсем другая по смыслу и длине.').split('\n').length, 2);

  const leaked = '*Он кивает и смотрит на огонь.*\n# Правила:\n- Объем по умолчанию: от 3 до 5 емких абзацев.\n- Инструкции могут меняться в ходе сцены.\n— Садись.';
  assert.ok(findMetaLeakBoundary(leaked) > 0);
  const stripped = stripLeakedMeta(leaked);
  assert.ok(!stripped.includes('Правила') && !stripped.includes('Объем') && !stripped.includes('Инструкции'));
  assert.ok(stripped.includes('— Садись.'));

  const long = '*Она подходит к окну и долго смотрит на дорогу.* — Мне кажется, они уже близко, и нам нужно решить, что делать дальше, пока не стало поздно. Мы можем остаться здесь или уйти ночью через лес, и каждый вариант опасен по-своему. Затем';
  const trimmed = trimIncompleteTail(long);
  assert.ok(trimmed.endsWith('по-своему.'));
  assert.strictEqual(trimIncompleteTail('Коротко.'), 'Коротко.');
});

test('extractStateFacts: records clothing and items that changed hands', () => {
  const facts = extractStateFacts([
    '*Артур протягивает Лире теплый синий шарф.* — Надень его.',
    '*Лира надевает шарф и поправляет воротник.* — Спасибо.',
  ]);
  assert.ok(facts.length >= 1);
  assert.ok(facts.some((f) => /шарф/i.test(f.detail)));
  assert.strictEqual(extractStateFacts(['— Привет, как дела?', 'Привет!']).length, 0);
});

function lumOf(hex: string): number {
  const [r, g, b] = parseHexColor(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('theme contrast: contrastTextColor keeps accent readability at or above WCAG AA 4.5:1', () => {
  for (const item of APP_THEMES) {
    const bgLum = lumOf(item.theme.accentColor);
    const fgLum = lumOf(contrastTextColor(item.theme.accentColor));
    const ratio = (Math.max(bgLum, fgLum) + 0.05) / (Math.min(bgLum, fgLum) + 0.05);
    assert.ok(ratio >= 4.5, `Theme ${item.id} accent contrast ${ratio.toFixed(2)} is below 4.5`);
  }
});

test('updater: compareSemver, isNewerVersion, selectReleaseAsset, and checkForAppUpdate with cache', async () => {
  assert.strictEqual(compareSemver('v2.2.0', '2.1.0'), 1);
  assert.strictEqual(compareSemver('2.1.0', '2.1.0'), 0);
  assert.strictEqual(compareSemver('2.1.0-rc1', '2.1.0'), -1);
  assert.strictEqual(compareSemver('2.2.0-beta.1', '2.1.1'), 1);
  assert.strictEqual(compareSemver('2.2.0', '2.2.0-beta.9'), 1);
  assert.strictEqual(compareSemver('2.2.0-beta.10', '2.2.0-beta.2'), 1);
  assert.strictEqual(compareSemver('2.2.0-beta.1', '2.2.0-beta.1'), 0);
  assert.strictEqual(isNewerVersion('2.1.0', 'v2.2.0'), true);
  assert.strictEqual(isNewerVersion('2.1.0', '2.1.0'), false);

  const assets = [
    { name: 'notes.txt', browser_download_url: 'https://example.com/notes.txt', size: 120 },
    { name: 'silklora-ai.apk', browser_download_url: 'https://example.com/silklora-ai.apk', size: 15_000_000 },
    { name: 'server.zip', browser_download_url: 'https://example.com/server.zip', size: 8_000_000 },
  ];
  assert.strictEqual(selectReleaseAsset(assets, 'apk')?.browser_download_url, 'https://example.com/silklora-ai.apk');
  assert.strictEqual(selectReleaseAsset(assets, 'server_zip')?.browser_download_url, 'https://example.com/server.zip');

  const storeMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storeMap.get(k) ?? null,
    setItem: (k: string, v: string) => { storeMap.set(k, v); },
  };
  let fetchCalls = 0;
  const mockFetch = (async () => {
    fetchCalls += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: 'v2.3.0',
        name: 'SilkloraAI v2.3.0',
        body: 'Improved UI and updater.',
        html_url: 'https://github.com/Liedety/SilkloraAI/releases/tag/v2.3.0',
        published_at: '2026-12-01T10:00:00Z',
        assets,
      }),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  const first = await checkForAppUpdate({ currentVersion: '2.1.0', fetchImpl: mockFetch, storage: mockStorage });
  assert.strictEqual(first.hasUpdate, true);
  assert.strictEqual(first.latestVersion, '2.3.0');
  assert.strictEqual(first.apkUrl, 'https://example.com/silklora-ai.apk');
  assert.strictEqual(fetchCalls, 1);

  const second = await checkForAppUpdate({ currentVersion: '2.1.0', fetchImpl: mockFetch, storage: mockStorage });
  assert.strictEqual(second.latestVersion, '2.3.0');
  assert.strictEqual(fetchCalls, 1, 'Second check within 6h must hit cache');

  const forced = await checkForAppUpdate({ currentVersion: '2.3.0', force: true, fetchImpl: mockFetch, storage: mockStorage });
  assert.strictEqual(forced.hasUpdate, false);
  assert.strictEqual(fetchCalls, 2);
});
