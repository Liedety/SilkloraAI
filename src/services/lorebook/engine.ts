import type {
  Character,
  ChatMessage,
  ChatSession,
  Group,
  Lorebook,
  LorebookEntry,
  LorebookPosition,
  LorebookRole,
  LorebookSelectiveLogic,
  LorebookTimerState,
} from '../../types/index.ts';
import { estimateTokens } from '../contextBudget.ts';

export interface ActivatedLoreEntry {
  entry: LorebookEntry;
  lorebookId: string;
  lorebookName: string;
  renderedContent: string;
  tokens: number;
  triggeredBy: 'constant' | 'sticky' | 'keyword' | 'recursion';
}

export interface DepthLoreInsertion {
  depth: number;
  role: LorebookRole;
  content: string;
  order: number;
  entryId: string;
}

export interface LorebookActivationResult {
  activated: ActivatedLoreEntry[];
  droppedIds: string[];
  totalTokens: number;
  budgetTokens: number;
  beforeChar: string;
  afterChar: string;
  emTop: string;
  emBottom: string;
  anTop: string;
  anBottom: string;
  atDepth: DepthLoreInsertion[];
  nextTimers: Record<string, LorebookTimerState>;
}

export function createDefaultLorebook(
  partial: Partial<Lorebook> & { id: string; name: string }
): Lorebook {
  const now = Date.now();
  return {
    description: '',
    scanDepth: 4,
    tokenBudgetPercent: 25,
    recursiveScanning: true,
    maxRecursionSteps: 3,
    caseSensitive: false,
    matchWholeWords: true,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

export function createDefaultLorebookEntry(
  lorebookId: string,
  partial?: Partial<LorebookEntry>
): LorebookEntry {
  return {
    id: partial?.id || `le-${Math.random().toString(36).slice(2, 10)}`,
    lorebookId,
    keys: [],
    secondaryKeys: [],
    selectiveLogic: 'and_any',
    comment: '',
    content: '',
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
    scanDepth: null,
    caseSensitive: null,
    matchWholeWords: null,
    ...partial,
  };
}

export function collectActiveLorebooks(params: {
  character?: Character | null;
  group?: Group | null;
  session?: ChatSession | null;
  extraLorebookIds?: string[];
  allLorebooks: Lorebook[];
  allEntries: LorebookEntry[];
}): { books: Lorebook[]; entries: LorebookEntry[] } {
  const wantedIds = new Set<string>();
  const addIds = (ids?: string[] | null) => {
    if (!Array.isArray(ids)) return;
    for (const id of ids) {
      if (id && typeof id === 'string') wantedIds.add(id);
    }
  };

  addIds(params.character?.lorebookIds);
  addIds(params.group?.lorebookIds);
  addIds(params.session?.lorebookIds);
  addIds(params.extraLorebookIds);

  if (wantedIds.size === 0) {
    return { books: [], entries: [] };
  }

  const books = params.allLorebooks.filter((b) => wantedIds.has(b.id));
  const bookIdSet = new Set(books.map((b) => b.id));
  const seenEntries = new Set<string>();
  const entries: LorebookEntry[] = [];
  for (const entry of params.allEntries) {
    if (!bookIdSet.has(entry.lorebookId)) continue;
    if (seenEntries.has(entry.id)) continue;
    seenEntries.add(entry.id);
    entries.push(entry);
  }
  return { books, entries };
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseRegexKey(rawKey: string): RegExp | null {
  const match = rawKey.trim().match(/^\/(.+)\/([a-z]*)$/s);
  if (!match) return null;
  const [, body, rawFlags] = match;
  // Remove stateful global/sticky flags before .test() while preserving i/m/s/u
  const cleanFlags = rawFlags.replace(/[gy]/g, '');
  const flags = cleanFlags.includes('u') ? cleanFlags : `${cleanFlags}u`;
  try {
    return new RegExp(body, flags);
  } catch {
    // Fallback without 'u' in case pattern relies on legacy escapes
    try {
      return new RegExp(body, cleanFlags);
    } catch {
      return null;
    }
  }
}

function cyrillicFlexStem(word: string): string | null {
  const clean = word.trim();
  if (!/^[\p{Script=Cyrillic}]{4,}$/u.test(clean)) return null;
  // Nouns/adjectives ending in a vowel drop 1 inflectional vowel (Академия -> академи + (я|и|ей|ю)).
  if (/[аяоеёуюиыэ]$/iu.test(clean)) {
    const stem = clean.slice(0, -1);
    return stem.length >= 3 ? stem : null;
  }
  // Consonant / soft-sign stems tolerate 0-3 trailing inflectional Cyrillic chars.
  if (/[ьй]$/iu.test(clean) && clean.length >= 5) {
    return clean.slice(0, -1);
  }
  return clean;
}

export function matchLoreKey(
  rawKey: string,
  haystack: string,
  options: { caseSensitive: boolean; matchWholeWords: boolean }
): boolean {
  const key = (rawKey || '').trim();
  if (!key || !haystack) return false;

  if (key.startsWith('/') && /^\/.+\/[a-z]*$/s.test(key)) {
    const re = parseRegexKey(key);
    return re ? re.test(haystack) : false;
  }

  const ciFlag = options.caseSensitive ? '' : 'i';
  const escaped = escapeRegexLiteral(key);

  if (!options.matchWholeWords) {
    try {
      return new RegExp(escaped, `${ciFlag}u`).test(haystack);
    } catch {
      return options.caseSensitive
        ? haystack.includes(key)
        : haystack.toLowerCase().includes(key.toLowerCase());
    }
  }

  // Unicode-aware word boundary that works properly for Cyrillic, Latin, and numbers
  try {
    const exactWhole = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, `${ciFlag}u`);
    if (exactWhole.test(haystack)) {
      return true;
    }
  } catch {
    if (options.caseSensitive ? haystack.includes(key) : haystack.toLowerCase().includes(key.toLowerCase())) {
      return true;
    }
  }

  // Fuzzy Cyrillic ending fallback for single-word Cyrillic keywords (>= 4 letters)
  const stem = cyrillicFlexStem(key);
  if (stem) {
    try {
      const stemEsc = escapeRegexLiteral(stem);
      const flexRe = new RegExp(
        `(?<![\\p{L}\\p{N}_])${stemEsc}[\\p{Script=Cyrillic}]{0,3}(?![\\p{L}\\p{N}_])`,
        `${ciFlag}u`
      );
      if (flexRe.test(haystack)) {
        return true;
      }
    } catch {
      // ignore
    }
  }

  return false;
}

function evaluateSecondaryKeys(
  secondaryKeys: string[],
  logic: LorebookSelectiveLogic,
  haystack: string,
  options: { caseSensitive: boolean; matchWholeWords: boolean }
): boolean {
  const clean = (secondaryKeys || []).map((k) => k.trim()).filter(Boolean);
  if (clean.length === 0) return true;

  const hits = clean.map((k) => matchLoreKey(k, haystack, options));
  switch (logic) {
    case 'and_any':
      return hits.some(Boolean);
    case 'and_all':
      return hits.every(Boolean);
    case 'not_all':
      return !hits.every(Boolean);
    case 'not_any':
      return !hits.some(Boolean);
    default:
      return hits.some(Boolean);
  }
}

export function deterministicSeedFloat(seedStr: string): number {
  // FNV-1a 32-bit hash -> uniform float in [0, 1)
  let h = 0x811c9dc5;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 0x100000000;
}

function substituteMacros(content: string, charName: string, userName: string): string {
  return (content || '')
    .replace(/\{\{char\}\}/gi, charName || 'Character')
    .replace(/\{\{user\}\}/gi, userName || 'User');
}

export function extractScanTextFromMessages(
  messages: ChatMessage[],
  scanDepth: number,
  extraContextText = ''
): string {
  const depth = Math.max(1, Math.min(64, Math.floor(scanDepth || 4)));
  const relevant = messages.filter((m) => {
    const active = m.variants[m.activeVariantIndex];
    return Boolean(active?.text?.trim());
  });
  const slice = relevant.slice(-depth);
  const parts = slice.map((m) => m.variants[m.activeVariantIndex]?.text || '');
  if (extraContextText.trim()) {
    parts.push(extraContextText.trim());
  }
  return parts.join('\n');
}

function resolveInclusionGroups(
  candidates: ActivatedLoreEntry[],
  seedBase: string,
  rng?: (seedKey: string) => number
): ActivatedLoreEntry[] {
  const ungrouped: ActivatedLoreEntry[] = [];
  const grouped = new Map<string, ActivatedLoreEntry[]>();

  for (const item of candidates) {
    const grp = (item.entry.group || '').trim();
    if (!grp) {
      ungrouped.push(item);
    } else {
      const list = grouped.get(grp) || [];
      list.push(item);
      grouped.set(grp, list);
    }
  }

  const winners: ActivatedLoreEntry[] = [...ungrouped];
  for (const [grpName, members] of grouped.entries()) {
    if (members.length === 1) {
      winners.push(members[0]);
      continue;
    }

    const overrides = members.filter((m) => m.entry.groupOverride);
    if (overrides.length > 0) {
      overrides.sort((a, b) => (b.entry.order - a.entry.order) || a.entry.id.localeCompare(b.entry.id));
      winners.push(overrides[0]);
      continue;
    }

    const totalWeight = members.reduce((sum, m) => sum + Math.max(1, m.entry.groupWeight || 100), 0);
    const roll = (rng ? rng(`${seedBase}:group:${grpName}`) : deterministicSeedFloat(`${seedBase}:group:${grpName}`)) * totalWeight;
    let acc = 0;
    let picked = members[0];
    for (const m of members) {
      acc += Math.max(1, m.entry.groupWeight || 100);
      if (roll < acc) {
        picked = m;
        break;
      }
    }
    winners.push(picked);
  }

  return winners;
}

export function activateEntries(params: {
  books: Lorebook[];
  entries: LorebookEntry[];
  messages: ChatMessage[];
  extraScanText?: string;
  charName: string;
  userName: string;
  contextWindowSize: number;
  tokenBudgetTokensOverride?: number;
  chatId?: string;
  timers?: Record<string, LorebookTimerState>;
  rng?: (seedKey: string) => number;
}): LorebookActivationResult {
  const {
    books,
    entries,
    messages,
    extraScanText = '',
    charName,
    userName,
    contextWindowSize,
    tokenBudgetTokensOverride,
    chatId = 'chat',
    timers = {},
    rng,
  } = params;

  const bookMap = new Map<string, Lorebook>();
  for (const b of books) bookMap.set(b.id, b);

  // Compute budget across active books (max configured percentage)
  const maxPct = books.reduce(
    (best, b) => Math.max(best, Number(b.tokenBudgetPercent) > 0 ? Number(b.tokenBudgetPercent) : 25),
    25
  );
  const budgetTokens =
    typeof tokenBudgetTokensOverride === 'number' && tokenBudgetTokensOverride > 0
      ? Math.floor(tokenBudgetTokensOverride)
      : Math.max(128, Math.floor((contextWindowSize || 4096) * (maxPct / 100)));

  const turnCount = messages.length;
  const seedBase = `${chatId}:${turnCount}`;
  const recursiveAny = books.some((b) => b.recursiveScanning);
  const maxRecursionSteps = books.reduce(
    (best, b) => Math.max(best, Number.isFinite(b.maxRecursionSteps) ? Number(b.maxRecursionSteps) : 3),
    0
  );

  const rawProbabilityPass = (entry: LorebookEntry): boolean => {
    if (!entry.useProbability) return true;
    const prob = Number(entry.probability);
    if (!Number.isFinite(prob) || prob >= 100) return true;
    if (prob <= 0) return false;
    const seedKey = `${seedBase}:prob:${entry.id}`;
    const r = rng ? rng(seedKey) : deterministicSeedFloat(seedKey);
    return r * 100 < prob;
  };

  const probFailedIds = new Set<string>();
  const activatedMap = new Map<string, ActivatedLoreEntry>();
  const recursionTexts: string[] = [];

  const canConsiderEntry = (entry: LorebookEntry): boolean => {
    if (!entry.enabled) return false;
    if (!entry.content || !entry.content.trim()) return false;
    if (activatedMap.has(entry.id) || probFailedIds.has(entry.id)) return false;
    const timer = timers[entry.id];
    if (timer && timer.cooldownLeft > 0) return false;
    if (entry.delay > 0 && turnCount < entry.delay && !(timer && timer.stickyLeft > 0)) {
      return false;
    }
    return true;
  };

  // Pass 0: constants, active stickies, and initial keyword scan
  const scanCache = new Map<number, string>();
  const getBaseScanText = (depth: number): string => {
    const key = Math.max(1, depth);
    const cached = scanCache.get(key);
    if (cached !== undefined) return cached;
    const txt = extractScanTextFromMessages(messages, key, extraScanText);
    scanCache.set(key, txt);
    return txt;
  };

  const passZeroCandidates: ActivatedLoreEntry[] = [];
  for (const entry of entries) {
    if (!canConsiderEntry(entry)) continue;
    const book = bookMap.get(entry.lorebookId);
    if (!book) continue;

    const timer = timers[entry.id];
    const isStickyActive = Boolean(timer && timer.stickyLeft > 0);

    let triggeredBy: ActivatedLoreEntry['triggeredBy'] | null = null;
    if (entry.constant) {
      triggeredBy = 'constant';
    } else if (isStickyActive) {
      triggeredBy = 'sticky';
    } else if ((entry.delayUntilRecursion || 0) <= 0) {
      const scanDepth = entry.scanDepth && entry.scanDepth > 0 ? entry.scanDepth : book.scanDepth || 4;
      const haystack = getBaseScanText(scanDepth);
      const matchOpts = {
        caseSensitive: entry.caseSensitive ?? book.caseSensitive,
        matchWholeWords: entry.matchWholeWords ?? book.matchWholeWords,
      };
      const cleanPrimaries = (entry.keys || []).map((k) => k.trim()).filter(Boolean);
      const primaryHit = cleanPrimaries.some((k) => matchLoreKey(k, haystack, matchOpts));
      if (primaryHit) {
        const secondaryOk = evaluateSecondaryKeys(
          entry.secondaryKeys || [],
          entry.selectiveLogic || 'and_any',
          haystack,
          matchOpts
        );
        if (secondaryOk) {
          triggeredBy = 'keyword';
        }
      }
    }

    if (!triggeredBy) continue;
    if (!rawProbabilityPass(entry)) {
      probFailedIds.add(entry.id);
      continue;
    }

    const rendered = substituteMacros(entry.content.trim(), charName, userName);
    passZeroCandidates.push({
      entry,
      lorebookId: book.id,
      lorebookName: book.name,
      renderedContent: rendered,
      tokens: estimateTokens(rendered),
      triggeredBy,
    });
  }

  for (const item of resolveInclusionGroups(passZeroCandidates, `${seedBase}:p0`, rng)) {
    activatedMap.set(item.entry.id, item);
    if (!item.entry.preventRecursion) {
      recursionTexts.push(item.renderedContent);
    }
  }

  // Recursion passes 1..maxRecursionSteps
  if (recursiveAny && maxRecursionSteps > 0) {
    let frontierText = recursionTexts.join('\n');
    for (let step = 1; step <= maxRecursionSteps; step++) {
      if (!frontierText.trim()) break;
      const stepCandidates: ActivatedLoreEntry[] = [];
      for (const entry of entries) {
        if (!canConsiderEntry(entry)) continue;
        const book = bookMap.get(entry.lorebookId);
        if (!book || !book.recursiveScanning) continue;
        if (step > (book.maxRecursionSteps ?? 3)) continue;
        if (entry.excludeRecursion) continue;
        if ((entry.delayUntilRecursion || 0) > step) continue;

        const matchOpts = {
          caseSensitive: entry.caseSensitive ?? book.caseSensitive,
          matchWholeWords: entry.matchWholeWords ?? book.matchWholeWords,
        };
        const cleanPrimaries = (entry.keys || []).map((k) => k.trim()).filter(Boolean);
        const primaryHit = cleanPrimaries.some((k) => matchLoreKey(k, frontierText, matchOpts));
        if (!primaryHit) continue;
        const secondaryOk = evaluateSecondaryKeys(
          entry.secondaryKeys || [],
          entry.selectiveLogic || 'and_any',
          frontierText,
          matchOpts
        );
        if (!secondaryOk) continue;

        if (!rawProbabilityPass(entry)) {
          probFailedIds.add(entry.id);
          continue;
        }

        const rendered = substituteMacros(entry.content.trim(), charName, userName);
        stepCandidates.push({
          entry,
          lorebookId: book.id,
          lorebookName: book.name,
          renderedContent: rendered,
          tokens: estimateTokens(rendered),
          triggeredBy: 'recursion',
        });
      }

      if (stepCandidates.length === 0) break;
      const combinedPool = resolveInclusionGroups(
        [...activatedMap.values(), ...stepCandidates],
        `${seedBase}:p${step}`,
        rng
      );
      const nextFrontierParts: string[] = [];
      const nextMap = new Map<string, ActivatedLoreEntry>();
      for (const item of combinedPool) {
        if (!activatedMap.has(item.entry.id) && !item.entry.preventRecursion) {
          nextFrontierParts.push(item.renderedContent);
        }
        nextMap.set(item.entry.id, item);
      }
      activatedMap.clear();
      for (const [k, v] of nextMap.entries()) activatedMap.set(k, v);
      frontierText = nextFrontierParts.join('\n');
    }
  }

  // Budget enforcement: keep highest-order entries first
  const prioritySorted = [...activatedMap.values()].sort(
    (a, b) => (b.entry.order - a.entry.order) || a.entry.id.localeCompare(b.entry.id)
  );
  const kept: ActivatedLoreEntry[] = [];
  const droppedIds: string[] = [];
  let usedTokens = 0;

  for (const item of prioritySorted) {
    if (kept.length === 0 || usedTokens + item.tokens <= budgetTokens) {
      kept.push(item);
      usedTokens += item.tokens;
    } else {
      droppedIds.push(item.entry.id);
    }
  }

  // Compute updated sticky/cooldown timers for next turn
  const keptIdSet = new Set(kept.map((k) => k.entry.id));
  const nextTimers: Record<string, LorebookTimerState> = {};
  for (const entry of entries) {
    const prev = timers[entry.id];
    const wasActivated = keptIdSet.has(entry.id);
    if (wasActivated) {
      if (prev && prev.stickyLeft > 0) {
        const remaining = prev.stickyLeft - 1;
        if (remaining > 0) {
          nextTimers[entry.id] = { stickyLeft: remaining, cooldownLeft: 0 };
        } else if (entry.cooldown > 0) {
          nextTimers[entry.id] = { stickyLeft: 0, cooldownLeft: entry.cooldown };
        }
      } else if (entry.sticky > 1) {
        nextTimers[entry.id] = { stickyLeft: entry.sticky - 1, cooldownLeft: 0 };
      } else if (entry.cooldown > 0) {
        nextTimers[entry.id] = { stickyLeft: 0, cooldownLeft: entry.cooldown };
      }
    } else if (prev && prev.cooldownLeft > 0) {
      const cd = prev.cooldownLeft - 1;
      if (cd > 0) {
        nextTimers[entry.id] = { stickyLeft: 0, cooldownLeft: cd };
      }
    }
  }

  // Group kept entries by insertion position, ordered ascending by entry.order
  const insertionSorted = [...kept].sort(
    (a, b) => (a.entry.order - b.entry.order) || a.entry.id.localeCompare(b.entry.id)
  );
  const joinPos = (pos: LorebookPosition): string =>
    insertionSorted
      .filter((k) => k.entry.position === pos)
      .map((k) => k.renderedContent)
      .join('\n\n');

  const atDepth: DepthLoreInsertion[] = insertionSorted
    .filter((k) => k.entry.position === 'at_depth')
    .map((k) => ({
      depth: Math.max(0, Math.floor(k.entry.depth ?? 4)),
      role: k.entry.role || 'system',
      content: k.renderedContent,
      order: k.entry.order,
      entryId: k.entry.id,
    }));

  return {
    activated: kept,
    droppedIds,
    totalTokens: usedTokens,
    budgetTokens,
    beforeChar: joinPos('before_char'),
    afterChar: joinPos('after_char'),
    emTop: joinPos('em_top'),
    emBottom: joinPos('em_bottom'),
    anTop: joinPos('an_top'),
    anBottom: joinPos('an_bottom'),
    atDepth,
    nextTimers,
  };
}
