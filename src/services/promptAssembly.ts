import type { ContextUsageBreakdown } from '../types/index.ts';
import { PER_MESSAGE_TOKENS, estimateTokens } from './contextBudget.ts';
import type { DepthLoreInsertion } from './lorebook/engine.ts';

export interface PromptTurnInput {
  role: 'user' | 'assistant';
  text: string;
  image?: string;
}

export interface BuildApiMessagesInput {
  systemPrompt: string;
  rawTurns: PromptTurnInput[];
  type: 'character' | 'group';
  dialogueLang: 'en' | 'ru';
  speakerName: string;
  sceneNote: string;
  turnGuidanceBlock: string;
}

/**
 * Verbatim message assembly extracted from ChatView: merges adjacent same-role turns
 * (preserving multimodal images), handles empty/greeting-only openers, ensures a trailing
 * user turn, and places the volatile tail block either at Turn 0 or right before the last user turn.
 */
export function buildApiMessages(input: BuildApiMessagesInput): any[] {
  const {
    systemPrompt,
    rawTurns,
    type,
    dialogueLang,
    speakerName,
    sceneNote,
    turnGuidanceBlock,
  } = input;

  const apiMessages: any[] = [{ role: 'system', content: systemPrompt }];
  const alternatingTurns: any[] = [];

  for (const turn of rawTurns) {
    const last = alternatingTurns[alternatingTurns.length - 1];
    if (last && last.role === turn.role) {
      if (typeof last.content === 'string') {
        last.content += `\n\n${turn.text}`;
      } else if (Array.isArray(last.content)) {
        last.content[0].text += `\n\n${turn.text}`;
      }
      if (turn.image) {
        if (typeof last.content === 'string') {
          last.content = [
            { type: 'text', text: last.content },
            { type: 'image_url', image_url: { url: turn.image } },
          ];
        } else if (Array.isArray(last.content)) {
          last.content.push({ type: 'image_url', image_url: { url: turn.image } });
        }
      }
    } else {
      if (turn.image && turn.role === 'user') {
        alternatingTurns.push({
          role: 'user',
          content: [
            { type: 'text', text: turn.text },
            { type: 'image_url', image_url: { url: turn.image } },
          ],
        });
      } else {
        alternatingTurns.push({
          role: turn.role,
          content: turn.text,
        });
      }
    }
  }

  // Ensure start turn without bracketed meta wrappers that small local models mimic at Turn 0
  if (alternatingTurns.length > 0 && alternatingTurns[0].role === 'assistant') {
    alternatingTurns.unshift({
      role: 'user',
      content:
        type === 'group'
          ? dialogueLang === 'ru'
            ? 'Начало сцены.'
            : 'Scene begins.'
          : dialogueLang === 'ru'
            ? 'Привет.'
            : 'Hello.',
    });
  }

  if (alternatingTurns.length === 0) {
    alternatingTurns.push({
      role: 'user',
      content:
        dialogueLang === 'ru'
          ? 'Начало сцены. Опиши первый шаг персонажа.'
          : 'Scene begins. Open naturally in character.',
    });
  }

  // Ensure conversation ends with a user turn (e.g. /continue or chained group turn)
  if (alternatingTurns[alternatingTurns.length - 1]?.role === 'assistant' && (sceneNote || turnGuidanceBlock)) {
    alternatingTurns.push({
      role: 'user',
      content:
        dialogueLang === 'ru'
          ? `Продолжи ответ ${speakerName} естественно с текущего момента сцены, не повторяя прошлые фразы.`
          : `Continue ${speakerName}'s turn naturally from the current moment without repeating earlier lines.`,
    });
  }

  apiMessages.push(...alternatingTurns);

  // Volatile tail (scene note + turn guidance) sits inside system[0] on Turn 0 (empty history)
  // so the first user turn stays pure prose with no technical dividers for small models to mimic.
  // On multi-turn chats it precedes the final user utterance so system[0] stays KV-cacheable.
  const tailBlocks: string[] = [];
  if (sceneNote) {
    const noteTitle =
      dialogueLang === 'ru'
        ? 'Контекст текущей сцены (не цитируй):'
        : 'Current scene context (do not quote):';
    tailBlocks.push(`${noteTitle}\n${sceneNote}`);
  }
  if (turnGuidanceBlock) {
    tailBlocks.push(turnGuidanceBlock);
  }

  if (tailBlocks.length > 0) {
    const tailText = tailBlocks.join('\n\n');
    const isFirstTurnOnly = alternatingTurns.length <= 1;
    const last = apiMessages[apiMessages.length - 1];
    if (!isFirstTurnOnly && last && last.role === 'user' && typeof last.content === 'string') {
      last.content = `${tailText}\n\n${last.content}`;
    } else if (!isFirstTurnOnly && last && last.role === 'user' && Array.isArray(last.content)) {
      last.content = [{ type: 'text', text: tailText }, ...last.content];
    } else {
      apiMessages[0] = { role: 'system', content: `${systemPrompt}\n\n${tailText}` };
    }
  }

  return apiMessages;
}

/**
 * Inserts @depth lorebook entries relative to the end of the non-system messages.
 * Returns the original array content untouched when atDepth is empty.
 */
export function injectDepthLore(apiMessages: any[], atDepth: DepthLoreInsertion[]): any[] {
  if (!atDepth || atDepth.length === 0) {
    return apiMessages;
  }

  const out = [...apiMessages];
  const minIndex = out[0]?.role === 'system' ? 1 : 0;
  const origLen = out.length;

  // Group insertions by computed target slot in the original array
  const byIndex = new Map<number, DepthLoreInsertion[]>();
  for (const ins of atDepth) {
    const d = Math.max(0, Math.floor(ins.depth || 0));
    const idx = Math.max(minIndex, origLen - d);
    const bucket = byIndex.get(idx) || [];
    bucket.push(ins);
    byIndex.set(idx, bucket);
  }

  // Splice from highest index down so earlier target indices remain valid
  const sortedIndices = [...byIndex.keys()].sort((a, b) => b - a);
  for (const idx of sortedIndices) {
    const bucket = byIndex.get(idx)!;
    bucket.sort((a, b) => (a.order - b.order) || a.entryId.localeCompare(b.entryId));
    const msgs = bucket.map((item) => ({
      role: item.role || 'system',
      content: item.content,
    }));
    out.splice(idx, 0, ...msgs);
  }

  return out;
}

export function computeContextBreakdown(params: {
  systemPrompt: string;
  characterText: string;
  memoryText: string;
  lorebookTokens: number;
  systemLorebookTokens?: number;
  contextSummary: string;
  sceneNoteText: string;
  rawTurns: PromptTurnInput[];
  maxResponseTokens: number;
  contextWindowSize: number;
  promptTarget: number;
  activatedLoreIds?: string[];
  droppedLoreIds?: string[];
}): ContextUsageBreakdown {
  const character = estimateTokens(params.characterText);
  const memory = estimateTokens(params.memoryText);
  const lorebook = Math.max(0, Math.floor(params.lorebookTokens || 0));
  const sysLore = Math.max(0, Math.floor(params.systemLorebookTokens ?? lorebook));
  const summary = estimateTokens(params.contextSummary);
  const sceneNote = estimateTokens(params.sceneNoteText);
  const history = params.rawTurns.reduce(
    (sum, turn) => sum + PER_MESSAGE_TOKENS + estimateTokens(turn.text),
    0
  );
  const systemTotal = estimateTokens(params.systemPrompt);
  const system = Math.max(0, systemTotal - character - memory - sysLore - summary);
  const reserve = Math.max(0, Math.floor(params.maxResponseTokens || 0));
  const total = system + character + memory + lorebook + summary + history + sceneNote;

  return {
    total,
    window: Math.max(512, Math.floor(params.contextWindowSize || 8192)),
    system,
    character,
    memory,
    lorebook,
    summary,
    history,
    sceneNote,
    reserve,
    targetBudget: Math.max(0, Math.floor(params.promptTarget || 0)),
    activatedLoreIds: params.activatedLoreIds || [],
    droppedLoreIds: params.droppedLoreIds || [],
    updatedAt: Date.now(),
  };
}
