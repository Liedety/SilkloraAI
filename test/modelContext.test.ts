import test from 'node:test';
import assert from 'node:assert/strict';

import {
  OPENROUTER_MODELS_CACHE_KEY,
  lookupModelContextFromTable,
  resolveModelContextWindow,
} from '../src/services/ai/modelContext.ts';

test('lookupModelContextFromTable matches cloud model prefixes cleanly', () => {
  assert.equal(lookupModelContextFromTable('openai/gpt-4o-mini'), 128_000);
  assert.equal(lookupModelContextFromTable('anthropic/claude-3.7-sonnet'), 200_000);
  assert.equal(lookupModelContextFromTable('google/gemini-2.5-flash'), 1_000_000);
  assert.equal(lookupModelContextFromTable('deepseek/deepseek-chat'), 64_000);
  assert.equal(lookupModelContextFromTable('qwen/qwen-2.5-72b-instruct'), 32_000);
  assert.equal(lookupModelContextFromTable('unknown/mystery-model'), 8_192);
});

test('resolveModelContextWindow respects local nCtx, OpenRouter cache hit, and fetch error fallback', async () => {
  assert.equal(
    await resolveModelContextWindow({ isLocal: true, localNCtx: 16384, model: 'local-model' }),
    16384
  );

  const origStorage = (globalThis as any).localStorage;
  const origFetch = globalThis.fetch;
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };

  try {
    store.set(
      OPENROUTER_MODELS_CACHE_KEY,
      JSON.stringify({
        fetchedAt: Date.now(),
        lengths: { 'custom/roleplay-70b': 65536 },
      })
    );
    const cachedCtx = await resolveModelContextWindow({
      isLocal: false,
      model: 'custom/roleplay-70b',
    });
    assert.equal(cachedCtx, 65536);

    store.clear();
    globalThis.fetch = async () => {
      throw new Error('offline');
    };
    const fallbackCtx = await resolveModelContextWindow({
      isLocal: false,
      model: 'anthropic/claude-sonnet-4',
    });
    assert.equal(fallbackCtx, 200_000);
  } finally {
    globalThis.fetch = origFetch;
    if (origStorage === undefined) {
      delete (globalThis as any).localStorage;
    } else {
      (globalThis as any).localStorage = origStorage;
    }
  }
});
