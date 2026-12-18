import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HEAVY_DOWNLOAD_BYTES_THRESHOLD,
  MIN_DISK_RESERVE_BYTES,
  assessSceneHubReadiness,
  checkDiskReserve,
  parseAutopilotAction,
  runImageAutopilot,
  shouldConfirmAutopilotAction,
} from '../src/services/ai/imageAutopilot.ts';
import type { HubAdminState } from '../src/services/ai/hubAdminClient.ts';

function sampleHubState(overrides?: Partial<HubAdminState>): HubAdminState {
  return {
    allow_remote_image_admin: true,
    lan_auth_enabled: true,
    hardware: {
      gpu: { has_gpu: true, name: 'RTX 4060', kind: 'cuda', vram_total: 8 * 1024 ** 3 },
      ram: { total: 16 * 1024 ** 3, available: 10 * 1024 ** 3 },
      disk: {
        total_bytes: 500 * 1024 ** 3,
        free_bytes: 30 * 1024 ** 3,
        reserve_bytes: MIN_DISK_RESERVE_BYTES,
      },
    },
    image_engine: { sdcpp: { installed: true, backend: 'cuda' } },
    lora_trainer: { installed: true, gpu_ok: true, vram_gb: 8, job: { status: 'idle' } },
    download: null,
    settings: { image_backend: 'sdcpp', image_model: '', image_quality: 'balanced' },
    library: { models: [], aux: [], loras: [] },
    ...overrides,
  };
}

test('parseAutopilotAction strips thought blocks and markdown fences cleanly', () => {
  const raw = `<thought>Checking the hub first.</thought>\n\`\`\`json\n{"tool": "get_hub_state", "args": {}}\n\`\`\``;
  assert.deepEqual(parseAutopilotAction(raw), { tool: 'get_hub_state', args: {} });
  assert.equal(parseAutopilotAction('no json here'), null);
  assert.equal(parseAutopilotAction('{"args":{}}'), null);
});

test('shouldConfirmAutopilotAction enforces guardrails when enabled and allows full autopilot when disabled', () => {
  assert.equal(
    shouldConfirmAutopilotAction({ confirmHeavyActions: true, action: 'download', sizeBytes: 500 * 1024 ** 2 }),
    false
  );
  assert.equal(
    shouldConfirmAutopilotAction({
      confirmHeavyActions: true,
      action: 'download',
      sizeBytes: HEAVY_DOWNLOAD_BYTES_THRESHOLD + 1,
    }),
    true
  );
  assert.equal(
    shouldConfirmAutopilotAction({ confirmHeavyActions: true, action: 'train_lora' }),
    true
  );
  assert.equal(
    shouldConfirmAutopilotAction({ confirmHeavyActions: true, action: 'install_lora_trainer' }),
    true
  );
  assert.equal(
    shouldConfirmAutopilotAction({ confirmHeavyActions: true, action: 'delete_file' }),
    true
  );
  assert.equal(
    shouldConfirmAutopilotAction({ confirmHeavyActions: false, action: 'delete_file' }),
    false
  );
  assert.equal(
    shouldConfirmAutopilotAction({ confirmHeavyActions: false, action: 'train_lora' }),
    false
  );
});

test('checkDiskReserve enforces 5 GB free space buffer', () => {
  const ok = checkDiskReserve({
    freeBytes: 12 * 1024 ** 3,
    downloadBytes: 6 * 1024 ** 3,
  });
  assert.equal(ok.ok, true);

  const fail = checkDiskReserve({
    freeBytes: 7 * 1024 ** 3,
    downloadBytes: 3 * 1024 ** 3,
  });
  assert.equal(fail.ok, false);
  assert.match(fail.error || '', /Insufficient disk space/);
});

test('assessSceneHubReadiness detects missing model, missing companions, and incompatible LoRA', () => {
  const empty = assessSceneHubReadiness({ state: sampleHubState() });
  assert.equal(empty.ready, false);

  const missingComp = assessSceneHubReadiness({
    state: sampleHubState({
      settings: { image_backend: 'sdcpp', image_model: 'flux.gguf' },
      library: {
        models: [
          {
            filename: 'flux.gguf',
            family: 'flux_kontext',
            ready_to_run: false,
            missing_companions: ['clip_l', 't5xxl'],
          },
        ],
        loras: [],
      },
    }),
  });
  assert.equal(missingComp.ready, false);
  assert.match(missingComp.issues.join(' '), /clip_l/);

  const mismatch = assessSceneHubReadiness({
    state: sampleHubState({
      settings: { image_backend: 'sdcpp', image_model: 'flux.gguf' },
      library: {
        models: [{ filename: 'flux.gguf', family: 'flux_kontext', ready_to_run: true }],
        loras: [{ filename: 'char_sdxl.safetensors', base_arch: 'sdxl' }],
      },
    }),
    character: {
      name: 'Alice',
      imageGen: { enabled: true, mode: 'lora', loraName: 'char_sdxl.safetensors' },
    },
  });
  assert.equal(mismatch.ready, false);
  assert.match(mismatch.issues.join(' '), /incompatible/i);

  const ready = assessSceneHubReadiness({
    state: sampleHubState({
      settings: { image_backend: 'sdcpp', image_model: 'sdxl.safetensors' },
      library: {
        models: [{ filename: 'sdxl.safetensors', family: 'sdxl', ready_to_run: true }],
        loras: [{ filename: 'char_sdxl.safetensors', base_arch: 'sdxl' }],
      },
    }),
    character: {
      name: 'Alice',
      imageGen: { enabled: true, mode: 'lora', loraName: 'char_sdxl.safetensors' },
    },
  });
  assert.equal(ready.ready, true);
});

test('runImageAutopilot executes mocked tool loop with guardrail confirmation and updates character config', async () => {
  const responses = [
    JSON.stringify({ tool: 'get_hub_state', args: {} }),
    JSON.stringify({
      tool: 'download_model',
      args: {
        repo_id: 'org/anime-sdxl',
        files: [{ filename: 'anime_sdxl.safetensors', role: 'image', size_bytes: 2 * 1024 ** 3 }],
        reason: 'Matches anime character style and fits 8 GB VRAM.',
      },
    }),
    JSON.stringify({
      tool: 'select_image_settings',
      args: { model: 'anime_sdxl.safetensors', image_quality: 'quality' },
    }),
    JSON.stringify({
      tool: 'update_character_image_config',
      args: { appearancePrompt: '1girl, silver hair, red eyes, anime style', mode: 'reference', enabled: true },
    }),
    JSON.stringify({
      tool: 'finish',
      args: { ready: true, summary: 'Hub ready with anime_sdxl.safetensors.' },
    }),
  ];

  let turn = 0;
  let dlPolls = 0;
  let confirmed = 0;
  let savedSettings: Record<string, unknown> = {};

  const res = await runImageAutopilot({
    goal: 'Prepare anime model for Alice',
    language: 'en',
    settings: {
      id: 'default',
      language: 'en',
      textModel: 'test',
      visionModel: 'test',
      textStyleId: 'immersive',
      theme: {} as any,
      contextWindowSize: 20,
      localHubUrl: 'http://127.0.0.1:8080/v1',
      autoImageManager: true,
      autoImageConfirmActions: true,
    },
    character: {
      name: 'Alice',
      description: 'Silver-haired anime mage',
      mode: 'reference',
    },
    callbacks: {
      onConfirm: async (req) => {
        assert.equal(req.action, 'download');
        confirmed++;
        return true;
      },
    },
    deps: {
      pollIntervalMs: 1,
      callLlm: async () => responses[turn++] || JSON.stringify({ tool: 'finish', args: { ready: true, summary: 'done' } }),
      hub: {
        getState: async () =>
          sampleHubState({
            download:
              dlPolls++ === 0
                ? {
                    repo_id: 'org/anime-sdxl',
                    status: 'done',
                    files: ['anime_sdxl.safetensors'],
                    current: 'anime_sdxl.safetensors',
                    index: 1,
                    count: 1,
                    total_bytes: 2 * 1024 ** 3,
                    downloaded_bytes: 2 * 1024 ** 3,
                    percent: 100,
                    speed_bps: 1000,
                  }
                : null,
          }),
        searchHf: async () => [],
        inspectHf: async () => ({}),
        startDownload: async () => ({ ok: true, files: ['anime_sdxl.safetensors'] }),
        cancelDownload: async () => {},
        repairCompanions: async () => ({}),
        updateSettings: async (_u, _k, patch) => {
          savedSettings = patch;
          return patch;
        },
        installEngine: async () => ({}),
        installTrainer: async () => ({}),
        moveToLora: async () => ({}),
        moveToImage: async () => ({}),
        deleteFile: async () => ({}),
        trainLora: async () => ({ status: 'done' }),
        loraStatus: async () => ({ job: { status: 'done' } }),
      },
    },
  });

  assert.equal(res.ok, true);
  assert.equal(confirmed, 1);
  assert.equal(savedSettings.model, 'anime_sdxl.safetensors');
  assert.equal(savedSettings.image_quality, 'quality');
  assert.equal(res.updatedImageGen?.appearancePrompt, '1girl, silver hair, red eyes, anime style');
});
