import type {
  Lorebook,
  LorebookEntry,
  LorebookPosition,
  LorebookRole,
  LorebookSelectiveLogic,
} from '../../types/index.ts';
import { createDefaultLorebook, createDefaultLorebookEntry } from './engine.ts';

const ST_LOGIC_FROM_NUM: Record<number, LorebookSelectiveLogic> = {
  0: 'and_any',
  1: 'not_all',
  2: 'not_any',
  3: 'and_all',
};

const ST_LOGIC_TO_NUM: Record<LorebookSelectiveLogic, number> = {
  and_any: 0,
  not_all: 1,
  not_any: 2,
  and_all: 3,
};

const ST_POS_FROM_NUM: Record<number, LorebookPosition> = {
  0: 'before_char',
  1: 'after_char',
  2: 'an_top',
  3: 'an_bottom',
  4: 'at_depth',
  5: 'em_top',
  6: 'em_bottom',
};

const ST_POS_TO_NUM: Record<LorebookPosition, number> = {
  before_char: 0,
  after_char: 1,
  an_top: 2,
  an_bottom: 3,
  at_depth: 4,
  em_top: 5,
  em_bottom: 6,
};

const ST_ROLE_FROM_NUM: Record<number, LorebookRole> = {
  0: 'system',
  1: 'user',
  2: 'assistant',
};

const ST_ROLE_TO_NUM: Record<LorebookRole, number> = {
  system: 0,
  user: 1,
  assistant: 2,
};

function parseStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((x) => String(x ?? '').trim()).filter(Boolean);
  }
  if (typeof val === 'string') {
    return val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function parsePosition(pos: unknown): LorebookPosition {
  if (typeof pos === 'number' && ST_POS_FROM_NUM[pos]) {
    return ST_POS_FROM_NUM[pos];
  }
  if (typeof pos === 'string') {
    const clean = pos.trim().toLowerCase();
    if (clean === 'before_char' || clean === 'after_char' || clean === 'an_top' || clean === 'an_bottom' || clean === 'at_depth' || clean === 'em_top' || clean === 'em_bottom') {
      return clean;
    }
    const num = Number(clean);
    if (!Number.isNaN(num) && ST_POS_FROM_NUM[num]) {
      return ST_POS_FROM_NUM[num];
    }
  }
  return 'after_char';
}

function parseSelectiveLogic(val: unknown): LorebookSelectiveLogic {
  if (typeof val === 'number' && ST_LOGIC_FROM_NUM[val]) {
    return ST_LOGIC_FROM_NUM[val];
  }
  if (typeof val === 'string') {
    const clean = val.trim().toLowerCase();
    if (clean === 'and_any' || clean === 'not_all' || clean === 'not_any' || clean === 'and_all') {
      return clean;
    }
  }
  return 'and_any';
}

function parseRole(val: unknown): LorebookRole {
  if (typeof val === 'number' && ST_ROLE_FROM_NUM[val]) {
    return ST_ROLE_FROM_NUM[val];
  }
  if (typeof val === 'string') {
    const clean = val.trim().toLowerCase();
    if (clean === 'system' || clean === 'user' || clean === 'assistant') {
      return clean;
    }
  }
  return 'system';
}

function makeBookId(): string {
  return `lb-${Math.random().toString(36).slice(2, 10)}`;
}

function makeEntryId(): string {
  return `le-${Math.random().toString(36).slice(2, 10)}`;
}

const KNOWN_ENTRY_KEYS = new Set([
  'uid', 'id', 'lorebookId', 'key', 'keys', 'keysecondary', 'secondaryKeys', 'secondary_keys',
  'comment', 'name', 'content', 'constant', 'selective', 'selectiveLogic', 'selective_logic',
  'order', 'insertion_order', 'position', 'disable', 'enabled', 'depth', 'role',
  'probability', 'useProbability', 'group', 'groupOverride', 'groupWeight',
  'preventRecursion', 'excludeRecursion', 'delayUntilRecursion',
  'sticky', 'cooldown', 'delay', 'scanDepth', 'caseSensitive', 'matchWholeWords', 'extensions',
]);

const KNOWN_BOOK_KEYS = new Set([
  'id', 'name', 'description', 'entries', 'scanDepth', 'scan_depth',
  'tokenBudgetPercent', 'tokenBudget', 'token_budget', 'recursiveScanning', 'recursive_scanning',
  'maxRecursionSteps', 'caseSensitive', 'matchWholeWords', 'extensions', 'createdAt', 'updatedAt',
]);

export function parseStLorebookObject(
  rawInput: unknown,
  options?: { fallbackName?: string; contextWindowForBudget?: number }
): { book: Lorebook; entries: LorebookEntry[] } {
  const obj =
    Array.isArray(rawInput)
      ? { entries: rawInput }
      : (rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, any>) : null);

  if (!obj) {
    throw new Error('Invalid lorebook JSON object');
  }

  const rawEntriesObj = obj.entries;
  const rawEntryList: Array<[string, Record<string, any>]> = Array.isArray(rawEntriesObj)
    ? rawEntriesObj.map((item, idx) => [String(idx), (item && typeof item === 'object' ? item : {})])
    : rawEntriesObj && typeof rawEntriesObj === 'object'
      ? Object.entries(rawEntriesObj as Record<string, any>).map(([k, v]) => [k, (v && typeof v === 'object' ? v : {})])
      : [];

  if (rawEntryList.length === 0 && !obj.name && obj.entries === undefined) {
    throw new Error('Not a valid SillyTavern lorebook structure');
  }

  const bookId = makeBookId();
  const bookExtras: Record<string, unknown> =
    obj.extensions && typeof obj.extensions === 'object' ? { ...obj.extensions } : {};
  for (const [k, v] of Object.entries(obj)) {
    if (!KNOWN_BOOK_KEYS.has(k)) {
      bookExtras[`__st_${k}`] = v;
    }
  }

  // Derive tokenBudgetPercent cleanly when ST stores raw tokenBudget or token_budget
  let budgetPct = Number(obj.tokenBudgetPercent ?? obj.extensions?.tokenBudgetPercent);
  if (!Number.isFinite(budgetPct) || budgetPct <= 0) {
    const rawBudget = Number(obj.tokenBudget ?? obj.token_budget);
    const refWindow = options?.contextWindowForBudget || 8192;
    if (Number.isFinite(rawBudget) && rawBudget > 0) {
      budgetPct = Math.max(5, Math.min(80, Math.round((rawBudget / refWindow) * 100)));
    } else {
      budgetPct = 25;
    }
  }

  const maxRecRaw = obj.maxRecursionSteps ?? obj.extensions?.maxRecursionSteps;
  const caseRaw = obj.caseSensitive ?? obj.extensions?.caseSensitive;
  const wholeRaw = obj.matchWholeWords ?? obj.extensions?.matchWholeWords;

  const book = createDefaultLorebook({
    id: bookId,
    name: String(obj.name || options?.fallbackName || 'Imported Lorebook').trim() || 'Imported Lorebook',
    description: typeof obj.description === 'string' ? obj.description : '',
    scanDepth: Number.isFinite(Number(obj.scanDepth ?? obj.scan_depth))
      ? Math.max(1, Number(obj.scanDepth ?? obj.scan_depth))
      : 4,
    tokenBudgetPercent: budgetPct,
    recursiveScanning: obj.recursiveScanning !== undefined
      ? Boolean(obj.recursiveScanning)
      : (obj.recursive_scanning !== undefined ? Boolean(obj.recursive_scanning) : true),
    maxRecursionSteps: Number.isFinite(Number(maxRecRaw))
      ? Math.max(0, Number(maxRecRaw))
      : 3,
    caseSensitive: Boolean(caseRaw),
    matchWholeWords: wholeRaw !== undefined ? Boolean(wholeRaw) : true,
    ...(Object.keys(bookExtras).length > 0 ? { extensions: bookExtras } : {}),
  });

  const entries: LorebookEntry[] = rawEntryList.map(([slotKey, raw], idx) => {
    const ext: Record<string, unknown> =
      raw.extensions && typeof raw.extensions === 'object' ? { ...raw.extensions } : {};
    for (const [k, v] of Object.entries(raw)) {
      if (!KNOWN_ENTRY_KEYS.has(k)) {
        ext[`__st_${k}`] = v;
      }
    }

    const enabled =
      typeof raw.enabled === 'boolean'
        ? raw.enabled
        : typeof raw.disable === 'boolean'
          ? !raw.disable
          : true;

    const uidNum = Number.isFinite(Number(raw.uid)) ? Number(raw.uid) : (Number.isFinite(Number(slotKey)) ? Number(slotKey) : idx);
    const extPos = ext.position !== undefined ? ext.position : raw.position;
    const extDepth = raw.depth === undefined && ext.depth !== undefined ? ext.depth : raw.depth;
    const extRole = raw.role === undefined && ext.role !== undefined ? ext.role : raw.role;

    return createDefaultLorebookEntry(bookId, {
      id: makeEntryId(),
      lorebookId: bookId,
      uid: uidNum,
      keys: parseStringArray(raw.key ?? raw.keys),
      secondaryKeys: parseStringArray(raw.keysecondary ?? raw.secondaryKeys ?? raw.secondary_keys),
      selectiveLogic: parseSelectiveLogic(raw.selectiveLogic ?? raw.selective_logic ?? ext.selectiveLogic),
      comment: String(raw.comment ?? raw.name ?? '').trim(),
      content: String(raw.content ?? ''),
      enabled,
      constant: Boolean(raw.constant),
      order: Number.isFinite(Number(raw.order ?? raw.insertion_order))
        ? Number(raw.order ?? raw.insertion_order)
        : 100,
      position: parsePosition(extPos),
      depth: Number.isFinite(Number(extDepth)) ? Number(extDepth) : 4,
      role: parseRole(extRole),
      probability: Number.isFinite(Number(raw.probability ?? ext.probability))
        ? Math.max(0, Math.min(100, Number(raw.probability ?? ext.probability)))
        : 100,
      useProbability:
        typeof raw.useProbability === 'boolean'
          ? raw.useProbability
          : (typeof ext.useProbability === 'boolean' ? ext.useProbability : true),
      group: String(raw.group ?? ext.group ?? ''),
      groupOverride: Boolean(raw.groupOverride ?? ext.groupOverride),
      groupWeight: Number.isFinite(Number(raw.groupWeight ?? ext.groupWeight))
        ? Math.max(1, Number(raw.groupWeight ?? ext.groupWeight))
        : 100,
      preventRecursion: Boolean(raw.preventRecursion ?? ext.preventRecursion),
      excludeRecursion: Boolean(raw.excludeRecursion ?? ext.excludeRecursion),
      delayUntilRecursion: Number.isFinite(Number(raw.delayUntilRecursion ?? ext.delayUntilRecursion))
        ? Math.max(0, Number(raw.delayUntilRecursion ?? ext.delayUntilRecursion))
        : 0,
      sticky: Number.isFinite(Number(raw.sticky ?? ext.sticky)) ? Math.max(0, Number(raw.sticky ?? ext.sticky)) : 0,
      cooldown: Number.isFinite(Number(raw.cooldown ?? ext.cooldown)) ? Math.max(0, Number(raw.cooldown ?? ext.cooldown)) : 0,
      delay: Number.isFinite(Number(raw.delay ?? ext.delay)) ? Math.max(0, Number(raw.delay ?? ext.delay)) : 0,
      scanDepth: raw.scanDepth !== undefined && raw.scanDepth !== null
        ? Number(raw.scanDepth)
        : (ext.scanDepth !== undefined && ext.scanDepth !== null ? Number(ext.scanDepth) : null),
      caseSensitive: raw.caseSensitive !== undefined && raw.caseSensitive !== null
        ? Boolean(raw.caseSensitive)
        : (raw.case_sensitive !== undefined && raw.case_sensitive !== null ? Boolean(raw.case_sensitive) : null),
      matchWholeWords: raw.matchWholeWords !== undefined && raw.matchWholeWords !== null
        ? Boolean(raw.matchWholeWords)
        : (ext.matchWholeWords !== undefined && ext.matchWholeWords !== null ? Boolean(ext.matchWholeWords) : null),
      ...(Object.keys(ext).length > 0 ? { extensions: ext } : {}),
    });
  });

  return { book, entries };
}

export function exportStLorebookJson(book: Lorebook, entries: LorebookEntry[]): Record<string, any> {
  const outEntries: Record<string, any> = {};
  entries.forEach((entry, idx) => {
    const uid = Number.isFinite(Number(entry.uid)) ? Number(entry.uid) : idx;
    const restored: Record<string, unknown> = {};
    const cleanExt: Record<string, unknown> = {};
    if (entry.extensions) {
      for (const [k, v] of Object.entries(entry.extensions)) {
        if (k.startsWith('__st_')) {
          restored[k.slice(5)] = v;
        } else {
          cleanExt[k] = v;
        }
      }
    }

    outEntries[String(uid)] = {
      ...restored,
      uid,
      key: [...entry.keys],
      keysecondary: [...entry.secondaryKeys],
      comment: entry.comment,
      content: entry.content,
      constant: entry.constant,
      selective: entry.secondaryKeys.length > 0,
      selectiveLogic: ST_LOGIC_TO_NUM[entry.selectiveLogic] ?? 0,
      order: entry.order,
      position: ST_POS_TO_NUM[entry.position] ?? 1,
      disable: !entry.enabled,
      depth: entry.depth,
      role: ST_ROLE_TO_NUM[entry.role] ?? 0,
      probability: entry.probability,
      useProbability: entry.useProbability,
      group: entry.group,
      groupOverride: entry.groupOverride,
      groupWeight: entry.groupWeight,
      preventRecursion: entry.preventRecursion,
      excludeRecursion: entry.excludeRecursion,
      delayUntilRecursion: entry.delayUntilRecursion,
      sticky: entry.sticky,
      cooldown: entry.cooldown,
      delay: entry.delay,
      scanDepth: entry.scanDepth ?? null,
      caseSensitive: entry.caseSensitive ?? null,
      matchWholeWords: entry.matchWholeWords ?? null,
      extensions: {
        ...cleanExt,
        position: ST_POS_TO_NUM[entry.position] ?? 1,
        depth: entry.depth,
        role: ST_ROLE_TO_NUM[entry.role] ?? 0,
        probability: entry.probability,
        useProbability: entry.useProbability,
      },
    };
  });

  const bookRestored: Record<string, unknown> = {};
  const cleanBookExt: Record<string, unknown> = {};
  if (book.extensions) {
    for (const [k, v] of Object.entries(book.extensions)) {
      if (k.startsWith('__st_')) {
        bookRestored[k.slice(5)] = v;
      } else {
        cleanBookExt[k] = v;
      }
    }
  }

  return {
    ...bookRestored,
    name: book.name,
    description: book.description || '',
    scanDepth: book.scanDepth,
    tokenBudgetPercent: book.tokenBudgetPercent,
    recursiveScanning: book.recursiveScanning,
    maxRecursionSteps: book.maxRecursionSteps,
    caseSensitive: book.caseSensitive,
    matchWholeWords: book.matchWholeWords,
    extensions: cleanBookExt,
    entries: outEntries,
  };
}

export function exportCharacterBookV2(book: Lorebook, entries: LorebookEntry[]): Record<string, any> {
  return {
    name: book.name,
    description: book.description || '',
    scan_depth: book.scanDepth,
    token_budget: Math.round((book.tokenBudgetPercent / 100) * 8192),
    recursive_scanning: book.recursiveScanning,
    extensions: {
      ...(book.extensions || {}),
      tokenBudgetPercent: book.tokenBudgetPercent,
      maxRecursionSteps: book.maxRecursionSteps,
      caseSensitive: book.caseSensitive,
      matchWholeWords: book.matchWholeWords,
    },
    entries: entries.map((e, idx) => ({
      id: Number.isFinite(Number(e.uid)) ? Number(e.uid) : idx,
      keys: [...e.keys],
      secondary_keys: [...e.secondaryKeys],
      comment: e.comment,
      content: e.content,
      enabled: e.enabled,
      constant: e.constant,
      selective: e.secondaryKeys.length > 0,
      insertion_order: e.order,
      position: e.position === 'before_char' ? 'before_char' : 'after_char',
      case_sensitive: e.caseSensitive ?? book.caseSensitive,
      extensions: {
        ...(e.extensions || {}),
        position: ST_POS_TO_NUM[e.position] ?? 1,
        depth: e.depth,
        role: ST_ROLE_TO_NUM[e.role] ?? 0,
        selectiveLogic: ST_LOGIC_TO_NUM[e.selectiveLogic] ?? 0,
        probability: e.probability,
        useProbability: e.useProbability,
        group: e.group,
        groupOverride: e.groupOverride,
        groupWeight: e.groupWeight,
        preventRecursion: e.preventRecursion,
        excludeRecursion: e.excludeRecursion,
        delayUntilRecursion: e.delayUntilRecursion,
        sticky: e.sticky,
        cooldown: e.cooldown,
        delay: e.delay,
        scanDepth: e.scanDepth ?? null,
        matchWholeWords: e.matchWholeWords ?? null,
      },
    })),
  };
}
