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

test('parseAutopilotAction extracts balanced JSON from prose, aliases, and unclosed think tags', () => {
  assert.deepEqual(
    parseAutopilotAction('I will check first {"note": "x"} then {"name": "search_hf_models", "arguments": {"query": "illustrious xl"}}'),
    { tool: 'search_hf_models', args: { query: 'illustrious xl' } }
  );
  assert.deepEqual(
    parseAutopilotAction('<think>Need to finish\n{"action": "finish", "params": {"ready": true, "summary": "ok"}}'),
    { tool: 'finish', args: { ready: true, summary: 'ok' } }
  );
  assert.equal(parseAutopilotAction('<think>truncated before any json'), null);
});

test('runImageAutopilot stops cleanly after repeated invalid replies and logs parse_error steps', async () => {
  let calls = 0;
  const res = await runImageAutopilot({
    goal: 'Train LoRA',
    language: 'ru',
    settings: {
      id: 'default',
      language: 'ru',
      textModel: 'test',
      visionModel: 'test',
      textStyleId: 'immersive',
      theme: {} as any,
      contextWindowSize: 20,
      localHubUrl: 'http://127.0.0.1:8080/v1',
      autoImageManager: true,
      autoImageConfirmActions: false,
    },
    deps: {
      pollIntervalMs: 1,
      callLlm: async () => {
        calls++;
        return 'Sure! Let me think about fox models...';
      },
      hub: {
        getState: async () => sampleHubState(),
        searchHf: async () => [],
        inspectHf: async () => ({}),
        startDownload: async () => ({ ok: true, files: [] }),
        cancelDownload: async () => {},
        repairCompanions: async () => ({}),
        updateSettings: async (_u, _k, patch) => patch,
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

  assert.equal(res.ok, false);
  assert.equal(calls, 3);
  assert.equal(res.steps.filter((s) => s.tool === 'parse_error').length, 3);
  assert.match(res.summary, /JSON/);
});

test('runImageAutopilot resolves use_recommended bundle and awaits async trainer install', async () => {
  let downloadedFiles: any[] = [];
  let trainerPolls = 0;
  let step = 0;
  const replies = [
    JSON.stringify({ tool: 'get_hub_state', args: {} }),
    JSON.stringify({ tool: 'inspect_hf_repo', args: { repo_id: 'org/illustrious-xl', kind: 'image' } }),
    JSON.stringify({ tool: 'download_model', args: { repo_id: 'org/illustrious-xl', use_recommended: true } }),
    JSON.stringify({ tool: 'install_lora_trainer', args: { reason: 'needed for LoRA' } }),
    JSON.stringify({ tool: 'finish', args: { ready: true, summary: 'Ready for training.' } }),
  ];

  const res = await runImageAutopilot({
    goal: 'Prepare LoRA training',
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
      autoImageConfirmActions: false,
    },
    deps: {
      pollIntervalMs: 1,
      callLlm: async () => replies[step++] || JSON.stringify({ tool: 'finish', args: { ready: true, summary: 'done' } }),
      hub: {
        getState: async () => {
          trainerPolls++;
          return sampleHubState({
            lora_trainer: {
              installed: trainerPolls >= 4,
              gpu_ok: true,
              vram_gb: 8,
              install:
                trainerPolls === 3
                  ? { status: 'installing', progress: 50, message: 'Installing torch' }
                  : { status: 'done', progress: 100, message: 'Ready' },
              job: { status: 'idle' },
            },
          });
        },
        searchHf: async () => [],
        inspectHf: async () => ({
          family: 'sdxl',
          trainable_lora: true,
          supports_refs: false,
          recommended_download: {
            file: {
              filename: 'illustrious.safetensors',
              local_name: 'org_illustrious.safetensors',
              role: 'image',
              size_bytes: 2 * 1024 ** 3,
            },
            companions: [
              {
                filename: 'vae.safetensors',
                local_name: 'sdxl_vae.safetensors',
                role: 'vae',
                aux_role: 'vae',
                size_bytes: 300 * 1024 ** 2,
              },
            ],
            total_bytes: 2 * 1024 ** 3 + 300 * 1024 ** 2,
          },
          files: [],
        }),
        startDownload: async (_u, _k, payload) => {
          downloadedFiles = payload.files;
          return { ok: true, files: payload.files.map((f) => f.filename) };
        },
        cancelDownload: async () => {},
        repairCompanions: async () => ({}),
        updateSettings: async (_u, _k, patch) => patch,
        installEngine: async () => ({ status: 'done' }),
        installTrainer: async () => ({ status: 'creating_venv' }),
        moveToLora: async () => ({}),
        moveToImage: async () => ({}),
        deleteFile: async () => ({}),
        trainLora: async () => ({ status: 'done' }),
        loraStatus: async () => ({ job: { status: 'done' } }),
      },
    },
  });

  assert.equal(res.ok, true);
  assert.equal(downloadedFiles.length, 2);
  assert.equal(downloadedFiles[0].local_name, 'org_illustrious.safetensors');
  assert.equal(downloadedFiles[1].aux_role, 'vae');
  assert.ok(trainerPolls >= 3);
});

test('parseAutopilotAction repairs {"tool":"name":{...}} small-model quirk', () => {
  assert.deepEqual(
    parseAutopilotAction('{"tool":"move_file_to_image":{"filename":"model.safetensors"}}'),
    { tool: 'move_file_to_image', args: { filename: 'model.safetensors' } }
  );
  assert.deepEqual(
    parseAutopilotAction('{"tool":"train_character_lora":{"base_model":"sdxl.safetensors","trigger_word":"slx_lisa"}}'),
    { tool: 'train_character_lora', args: { base_model: 'sdxl.safetensors', trigger_word: 'slx_lisa' } }
  );
});

test('guided pipeline completes full LoRA setup and training even when LLM returns garbage', async () => {
  const inspectedRepos: string[] = [];
  let engineInstalled = false;
  let trainerPolls = 0;
  let trainPolls = 0;
  let capturedTrigger = '';
  let capturedBase = '';

  const res = await runImageAutopilot({
    goal: 'Train LoRA for Лиса',
    language: 'ru',
    useGuidedPipeline: true,
    settings: {
      id: 'default',
      language: 'ru',
      textModel: 'qwen-rp',
      visionModel: 'qwen-rp',
      textStyleId: 'immersive',
      theme: {} as any,
      contextWindowSize: 20,
      localHubUrl: 'http://127.0.0.1:8080/v1',
      autoImageManager: true,
      autoImageConfirmActions: false,
    },
    character: {
      name: 'Лиса',
      description: 'Рыжая фурри лиса с пушистым хвостом',
      mode: 'lora',
      referenceImages: ['data:image/png;base64,iVBORw0KGgo='],
    },
    deps: {
      pollIntervalMs: 1,
      callLlm: async () => '{"tool":"train_character_lora":{"base_model":"fake/broken',
      hub: {
        getState: async () => {
          if (engineInstalled) {
            trainerPolls++;
          }
          return sampleHubState({
            image_engine: {
              sdcpp: {
                installed: engineInstalled,
                backend: 'cuda',
                install: engineInstalled ? { status: 'done', progress: 100 } : { status: 'idle' },
              },
            },
            lora_trainer: {
              installed: trainerPolls >= 2,
              gpu_ok: true,
              vram_gb: 8,
              install:
                trainerPolls === 1
                  ? { status: 'installing', progress: 50, message: 'Installing torch' }
                  : { status: 'done', progress: 100 },
              job: { status: 'idle' },
            },
            settings: {
              image_backend: 'sdcpp',
              image_model: inspectedRepos.length > 0 ? 'pony_v6.safetensors' : '',
            },
            library: {
              models:
                inspectedRepos.length > 0
                  ? [
                      {
                        filename: 'pony_v6.safetensors',
                        family: 'sdxl',
                        format: 'safetensors',
                        weight_role: 'checkpoint',
                        ready_to_run: true,
                      },
                    ]
                  : [],
              loras: [],
            },
          });
        },
        searchHf: async () => [],
        inspectHf: async (_u, _k, repoId) => {
          inspectedRepos.push(repoId);
          return {
            family: 'sdxl',
            trainable_lora: true,
            recommended_download: {
              file: {
                filename: 'ponyDiffusionV6XL.safetensors',
                local_name: 'pony_v6.safetensors',
                role: 'image',
                size_bytes: 2 * 1024 ** 3,
              },
              companions: [],
              total_bytes: 2 * 1024 ** 3,
            },
            files: [],
          };
        },
        startDownload: async () => ({ ok: true, files: ['pony_v6.safetensors'] }),
        cancelDownload: async () => {},
        repairCompanions: async () => ({}),
        updateSettings: async (_u, _k, patch) => patch,
        installEngine: async () => {
          engineInstalled = true;
          return { status: 'done' };
        },
        installTrainer: async () => ({ status: 'creating_venv' }),
        moveToLora: async () => ({}),
        moveToImage: async () => ({}),
        deleteFile: async () => ({}),
        trainLora: async (_u, payload) => {
          capturedTrigger = payload.trigger_word;
          capturedBase = payload.base_model || '';
          return { status: 'training', progress: 10, step: 10, total_steps: 100 };
        },
        loraStatus: async () => {
          trainPolls++;
          return trainPolls < 2
            ? { job: { status: 'training', stage: 'training', progress: 60, step: 60, total_steps: 100 } }
            : { job: { status: 'done', progress: 100, output_file: 'lisa_lora.safetensors' } };
        },
      },
    },
  });

  assert.equal(res.ok, true);
  assert.equal(inspectedRepos[0], 'LyliaEngine/Pony_Diffusion_V6_XL');
  assert.equal(capturedBase, 'pony_v6.safetensors');
  assert.equal(capturedTrigger, 'slx_lisa');
  assert.equal(res.updatedImageGen?.loraName, 'lisa_lora.safetensors');
  assert.equal(res.updatedImageGen?.loraTrigger, 'slx_lisa');
});

test('guided pipeline aborts early without downloading when CUDA GPU is unavailable for LoRA', async () => {
  let downloadCalled = false;
  const res = await runImageAutopilot({
    goal: 'Train LoRA',
    language: 'ru',
    useGuidedPipeline: true,
    settings: {
      id: 'default',
      language: 'ru',
      textModel: 'test',
      visionModel: 'test',
      textStyleId: 'immersive',
      theme: {} as any,
      contextWindowSize: 20,
      localHubUrl: 'http://127.0.0.1:8080/v1',
      autoImageManager: true,
      autoImageConfirmActions: false,
    },
    character: {
      name: 'Fox',
      mode: 'lora',
      referenceImages: ['data:image/png;base64,iVBORw0KGgo='],
    },
    deps: {
      pollIntervalMs: 1,
      callLlm: async () => 'invalid',
      hub: {
        getState: async () =>
          sampleHubState({
            lora_trainer: { installed: false, gpu_ok: false, vram_gb: 0 },
          }),
        searchHf: async () => [],
        inspectHf: async () => ({}),
        startDownload: async () => {
          downloadCalled = true;
          return { ok: true, files: [] };
        },
        cancelDownload: async () => {},
        repairCompanions: async () => ({}),
        updateSettings: async (_u, _k, patch) => patch,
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

  assert.equal(res.ok, false);
  assert.equal(downloadCalled, false);
  assert.match(res.summary, /CUDA/);
});

test('runImageAutopilot includes conversationHistory as previous_turns for follow-up console commands', async () => {
  let capturedUserPayload = '';
  const res = await runImageAutopilot({
    goal: 'Теперь подними качество выше',
    language: 'ru',
    conversationHistory: [
      { role: 'user', content: 'Проверь состояние ПК-хаба' },
      { role: 'assistant', content: 'Активна модель pony_v6.safetensors, свободно 42 ГБ.' },
    ],
    settings: {
      id: 'default',
      language: 'ru',
      textModel: 'test',
      visionModel: 'test',
      textStyleId: 'immersive',
      theme: {} as any,
      contextWindowSize: 20,
      localHubUrl: 'http://127.0.0.1:8080/v1',
      autoImageManager: true,
      autoImageConfirmActions: false,
    },
    deps: {
      pollIntervalMs: 1,
      callLlm: async (messages) => {
        capturedUserPayload = messages[1]?.content || '';
        return JSON.stringify({ tool: 'finish', args: { ready: true, summary: 'Готово.' } });
      },
      hub: {
        getState: async () => sampleHubState(),
        searchHf: async () => [],
        inspectHf: async () => ({}),
        startDownload: async () => ({ ok: true, files: [] }),
        cancelDownload: async () => {},
        repairCompanions: async () => ({}),
        updateSettings: async (_u, _k, patch) => patch,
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
  const parsed = JSON.parse(capturedUserPayload);
  assert.equal(parsed.goal, 'Теперь подними качество выше');
  assert.equal(parsed.previous_turns.length, 2);
  assert.match(parsed.previous_turns[1].content, /pony_v6/);
});
