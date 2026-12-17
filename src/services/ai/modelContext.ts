export const OPENROUTER_MODELS_CACHE_KEY = 'silklora.openrouterModels.v1';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const CONTEXT_PREFIX_TABLE: Array<[RegExp, number]> = [
  [/^gemini-(?:1\.5|2(?:\.|$)|2\.5)/i, 1_000_000],
  [/^claude-/i, 200_000],
  [/^(?:o1|o3|o4)(?:-|$)/i, 200_000],
  [/^gpt-4(?:\.1|o)/i, 128_000],
  [/^llama-?3/i, 128_000],
  [/^deepseek/i, 64_000],
  [/^(?:mistral|mixtral)/i, 32_000],
  [/^qwen/i, 32_000],
  [/^gemma-?3/i, 128_000],
  [/^gemma/i, 8_192],
];

interface CachedModelMap {
  fetchedAt: number;
  lengths: Record<string, number>;
}

function readLocalCache(now = Date.now()): Record<string, number> | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(OPENROUTER_MODELS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedModelMap;
    if (!parsed || typeof parsed.fetchedAt !== 'number' || typeof parsed.lengths !== 'object') {
      return null;
    }
    if (now - parsed.fetchedAt > CACHE_TTL_MS) return null;
    return parsed.lengths;
  } catch {
    return null;
  }
}

function writeLocalCache(lengths: Record<string, number>, now = Date.now()): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(OPENROUTER_MODELS_CACHE_KEY, JSON.stringify({ fetchedAt: now, lengths }));
  } catch {
    // ignore storage quota failures
  }
}

export function lookupModelContextFromTable(model?: string): number {
  const raw = (model || '').trim();
  if (!raw) return 8192;
  const stripped = raw.includes('/') ? raw.slice(raw.indexOf('/') + 1) : raw;
  for (const [re, ctx] of CONTEXT_PREFIX_TABLE) {
    if (re.test(stripped) || re.test(raw)) {
      return ctx;
    }
  }
  return 8192;
}

export async function getOpenRouterModelContextMap(now = Date.now()): Promise<Record<string, number>> {
  const cached = readLocalCache(now);
  if (cached) return cached;

  if (typeof fetch !== 'function') {
    return {};
  }

  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
  try {
    const res = await fetch('https://openrouter.ai/api/v1/models', {
      headers: { Accept: 'application/json' },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (!res.ok) return {};
    const data = await res.json();
    const rows = Array.isArray(data?.data) ? data.data : [];
    const lengths: Record<string, number> = {};
    for (const row of rows) {
      const id = typeof row?.id === 'string' ? row.id : '';
      const ctx = Number(row?.context_length);
      if (id && Number.isFinite(ctx) && ctx > 0) {
        lengths[id] = ctx;
      }
    }
    if (Object.keys(lengths).length > 0) {
      writeLocalCache(lengths, now);
    }
    return lengths;
  } catch {
    return {};
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function resolveModelContextWindow(params: {
  isLocal: boolean;
  localNCtx?: number | null;
  provider?: string;
  model?: string;
}): Promise<number> {
  if (params.isLocal) {
    const localCtx = Number(params.localNCtx);
    return Number.isFinite(localCtx) && localCtx > 0 ? Math.floor(localCtx) : 4096;
  }

  const modelId = (params.model || '').trim();
  if (!modelId) return 8192;

  const map = await getOpenRouterModelContextMap();
  if (map[modelId] && map[modelId] > 0) {
    return map[modelId];
  }
  const stripped = modelId.includes('/') ? modelId.slice(modelId.indexOf('/') + 1) : modelId;
  for (const [k, ctx] of Object.entries(map)) {
    if (k.endsWith(`/${stripped}`) && ctx > 0) {
      return ctx;
    }
  }

  return lookupModelContextFromTable(modelId);
}
