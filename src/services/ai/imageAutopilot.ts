import type { ApiKeyConfig, AppSettings, Character, CharacterImageGenConfig, Language } from '../../types/index.ts';
import { getComponentAiConfig } from './config.ts';
import {
  cancelHubImageDownload,
  deleteHubImageFile,
  fetchHubAdminState,
  inspectHubHfRepo,
  installHubImageEngine,
  installHubLoraTrainer,
  moveHubFileToImage,
  moveHubFileToLora,
  repairHubCompanions,
  searchHubHfModels,
  startHubImageDownload,
  updateHubImageSettings,
  type HubAdminState,
  type HubDownloadFileSpec,
} from './hubAdminClient.ts';
import { fetchLoraTrainStatus, isLoraCompatibleWithModelFamily, trainCharacterLoraOnHub } from './imageClient.ts';
import { streamChatCompletion } from './streaming.ts';
import { describeCharacterPhotoWithVision } from './vision.ts';

export const HEAVY_DOWNLOAD_BYTES_THRESHOLD = 1024 * 1024 * 1024; // 1 GB
export const MIN_DISK_RESERVE_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB
const MAX_AGENT_STEPS = 16;

export interface AutopilotStepEntry {
  id: string;
  tool: string;
  label: string;
  status: 'running' | 'ok' | 'error' | 'skipped';
  detail?: string;
  progress?: number;
}

export interface AutopilotConfirmationRequest {
  id: string;
  action: 'download' | 'install_engine' | 'install_lora_trainer' | 'train_lora' | 'delete_file' | 'repair_companions';
  title: string;
  target: string;
  sizeBytes?: number;
  reason: string;
}

export interface AutopilotToolCall {
  tool: string;
  args: Record<string, any>;
}

export interface AutopilotCharacterContext {
  id?: string;
  name: string;
  description?: string;
  scenario?: string;
  mode: 'reference' | 'lora';
  referenceImages?: string[];
  avatar?: string;
  appearancePrompt?: string;
  styleHint?: string;
  loraName?: string;
  loraTrigger?: string;
}

export interface AutopilotResult {
  ok: boolean;
  summary: string;
  steps: AutopilotStepEntry[];
  updatedImageGen?: Partial<CharacterImageGenConfig>;
  cancelled?: boolean;
}

export function formatBytesGb(bytes?: number): string {
  const b = Math.max(0, Number(bytes || 0));
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${b} B`;
}

/** Extracts a JSON tool-call object even if wrapped in thought blocks or markdown fences. */
export function parseAutopilotAction(rawText: string): AutopilotToolCall | null {
  let clean = String(rawText || '').trim();
  if (!clean) return null;
  clean = clean.replace(/<thought>[\s\S]*?<\/thought>/gi, '').trim();
  clean = clean.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = clean.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fence) clean = fence[1].trim();
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(clean.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object') return null;
    const tool = typeof parsed.tool === 'string' ? parsed.tool.trim() : '';
    if (!tool) return null;
    const args = parsed.args && typeof parsed.args === 'object' ? parsed.args : {};
    return { tool, args };
  } catch {
    return null;
  }
}

export function shouldConfirmAutopilotAction(params: {
  confirmHeavyActions: boolean;
  action: AutopilotConfirmationRequest['action'];
  sizeBytes?: number;
}): boolean {
  if (!params.confirmHeavyActions) return false;
  switch (params.action) {
    case 'delete_file':
    case 'train_lora':
    case 'install_lora_trainer':
    case 'install_engine':
      return true;
    case 'download':
    case 'repair_companions':
      return Number(params.sizeBytes || 0) > HEAVY_DOWNLOAD_BYTES_THRESHOLD;
    default:
      return false;
  }
}

export function checkDiskReserve(params: {
  freeBytes: number;
  downloadBytes: number;
  reserveBytes?: number;
}): { ok: boolean; error?: string } {
  const reserve = params.reserveBytes ?? MIN_DISK_RESERVE_BYTES;
  const free = Number(params.freeBytes || 0);
  const need = Math.max(0, Number(params.downloadBytes || 0)) + reserve;
  if (free > 0 && free < need) {
    return {
      ok: false,
      error: `Insufficient disk space: need ${formatBytesGb(need)} (incl. ${formatBytesGb(reserve)} reserve), free ${formatBytesGb(free)}.`,
    };
  }
  return { ok: true };
}

/** Quick check used before /scene so already-ready hubs skip the agent loop with zero latency. */
export function assessSceneHubReadiness(params: {
  state: HubAdminState;
  character?: Pick<Character, 'imageGen' | 'name'>;
}): { ready: boolean; issues: string[] } {
  const { state, character } = params;
  const issues: string[] = [];

  if (!state.image_engine?.sdcpp?.installed && state.settings?.image_backend === 'sdcpp') {
    issues.push('Scene image engine (sd-server) is not installed on the PC hub.');
  }

  const activeName = state.settings?.image_model || '';
  const models = state.library?.models || [];
  const active = models.find((m) => m.filename === activeName);
  if (!activeName || !active) {
    issues.push('No active scene image model is selected or installed on the PC hub.');
  } else {
    if (active.weight_role === 'lora') {
      issues.push(`Active file '${activeName}' is a LoRA, not a base image model.`);
    }
    if (!active.ready_to_run && (active.missing_companions?.length || 0) > 0) {
      issues.push(
        `Active model '${activeName}' is missing companions: ${(active.missing_companions || []).join(', ')}.`
      );
    }
    if (character?.imageGen?.mode === 'lora' && character.imageGen.loraName) {
      const lora = (state.library?.loras || []).find((l) => l.filename === character.imageGen?.loraName);
      if (lora && lora.base_arch && active.family && !isLoraCompatibleWithModelFamily(lora.base_arch, active.family)) {
        issues.push(
          `Character LoRA '${lora.filename}' (${lora.base_arch}) is incompatible with active model '${activeName}' (${active.family}).`
        );
      }
    }
  }

  return { ready: issues.length === 0, issues };
}

function summarizeHubStateForLlm(st: HubAdminState): Record<string, unknown> {
  return {
    hardware: {
      gpu: st.hardware?.gpu || {},
      ram_gb: st.hardware?.ram?.total ? Number((st.hardware.ram.total / 1024 ** 3).toFixed(1)) : null,
      disk_free_gb: Number(((st.hardware?.disk?.free_bytes || 0) / 1024 ** 3).toFixed(2)),
      disk_reserve_gb: Number(((st.hardware?.disk?.reserve_bytes || MIN_DISK_RESERVE_BYTES) / 1024 ** 3).toFixed(2)),
    },
    allow_remote_image_admin: st.allow_remote_image_admin,
    lan_auth_enabled: st.lan_auth_enabled,
    sdcpp_installed: Boolean(st.image_engine?.sdcpp?.installed),
    lora_trainer: {
      installed: Boolean(st.lora_trainer?.installed),
      gpu_ok: Boolean(st.lora_trainer?.gpu_ok),
      vram_gb: st.lora_trainer?.vram_gb || 0,
      warning: st.lora_trainer?.warning || '',
      job_status: st.lora_trainer?.job?.status || 'idle',
      output_file: st.lora_trainer?.job?.output_file || '',
    },
    active_download: st.download || null,
    settings: st.settings,
    models: (st.library?.models || []).map((m) => ({
      filename: m.filename,
      family: m.family,
      format: m.format,
      weight_role: m.weight_role,
      ready_to_run: m.ready_to_run,
      supports_refs: m.supports_refs,
      missing_companions: m.missing_companions || [],
      size_gb: m.size_bytes ? Number((m.size_bytes / 1024 ** 3).toFixed(2)) : 0,
      is_active: m.is_active,
    })),
    loras: (st.library?.loras || []).map((l) => ({
      filename: l.filename,
      base_arch: l.base_arch,
      trigger_word: l.trigger_word,
      size_mb: l.size_bytes ? Number((l.size_bytes / 1024 ** 2).toFixed(1)) : 0,
    })),
  };
}

function buildSystemPrompt(language: Language): string {
  const replyLang = language === 'ru' ? 'Russian' : 'English';
  return `You are the SilkloraAI Autonomous Image Hub Manager running on the user's phone to control their PC Local AI Hub.
You MUST respond with EXACTLY ONE valid JSON object per turn (no prose outside JSON, no markdown):
{"tool": "<tool_name>", "args": { ... }}

Available tools:
1. get_hub_state {} -> inspect GPU, VRAM, RAM, free disk (keep >= 5 GB reserve), engines, installed models/companions/LoRAs, settings.
2. search_hf_models {"query": "sdxl anime", "kind": "image"|"lora"|"image_aux"} -> search Hugging Face repos.
3. inspect_hf_repo {"repo_id": "owner/repo", "kind": "image"|"lora"|"image_aux"} -> list files, sizes, recommended_download bundle.
4. download_model {"repo_id": "owner/repo", "files": [{"filename": "...", "role": "image"|"vae"|"clip_l"|"clip_g"|"t5xxl"|"llm_encoder"|"image_aux"|"lora", "size_bytes": 123}], "reason": "..."} -> start download (automatically waits until finished).
5. repair_companions {"model": "filename.gguf", "reason": "..."} -> download missing VAE/CLIP/T5 companions for an installed model.
6. select_image_settings {"model": "optional.safetensors", "backend": "sdcpp"|"auto"|"comfyui"|"a1111", "image_quality": "fast"|"balanced"|"quality", "image_steps": 0, "image_cfg": 0, "image_width": 896, "image_height": 640, "image_sampler": "euler"} -> configure active model and quality.
7. install_image_engine {"reason": "..."} -> install sd-server if missing.
8. install_lora_trainer {"reason": "..."} -> install CUDA PyTorch LoRA trainer if missing.
9. train_character_lora {"base_model": "optional_sdxl.safetensors", "trigger_word": "slx_name", "appearance_prompt": "english tags", "steps": 0, "reason": "..."} -> trains LoRA using the character's uploaded reference photos and waits until done.
10. move_file_to_lora {"filename": "..."} -> fix a LoRA accidentally placed in image models.
11. move_file_to_image {"filename": "..."} -> fix a full checkpoint accidentally placed in loras.
12. delete_image_file {"kind": "model"|"aux"|"lora", "filename": "...", "reason": "..."} -> delete file from PC disk (only when requested or needed to free disk space).
13. update_character_image_config {"appearancePrompt": "english visual description", "styleHint": "...", "loraName": "...", "loraTrigger": "...", "mode": "reference"|"lora", "enabled": true} -> save config to the character card.
14. finish {"ready": true|false, "summary": "short final report in ${replyLang}"} -> stop and report outcome.

Rules:
- ALWAYS call get_hub_state first if you do not have current hub state yet.
- Prefer already-installed compatible ready models over downloading new ones.
- Match model style to the character/request (anime, realism, fantasy, etc.) and fit VRAM/RAM.
- Keep at least 5 GB free disk space.
- For LoRA training, you need a full .safetensors/.ckpt base checkpoint (never .gguf!) and CUDA trainer installed.
- If the user declines a confirmation dialog, adapt safely or call finish(ready=false) explaining what was skipped.
- Keep summaries concise and write final summary in ${replyLang}.`;
}

export interface AutopilotCallbacks {
  onStepsChange?: (steps: AutopilotStepEntry[]) => void;
  onConfirm?: (req: AutopilotConfirmationRequest) => Promise<boolean>;
}

export interface RunAutopilotDependencies {
  callLlm?: (messages: Array<{ role: string; content: string }>, signal?: AbortSignal) => Promise<string>;
  hub?: {
    getState: typeof fetchHubAdminState;
    searchHf: typeof searchHubHfModels;
    inspectHf: typeof inspectHubHfRepo;
    startDownload: typeof startHubImageDownload;
    cancelDownload: typeof cancelHubImageDownload;
    repairCompanions: typeof repairHubCompanions;
    updateSettings: typeof updateHubImageSettings;
    installEngine: typeof installHubImageEngine;
    installTrainer: typeof installHubLoraTrainer;
    moveToLora: typeof moveHubFileToLora;
    moveToImage: typeof moveHubFileToImage;
    deleteFile: typeof deleteHubImageFile;
    trainLora: typeof trainCharacterLoraOnHub;
    loraStatus: typeof fetchLoraTrainStatus;
  };
  pollIntervalMs?: number;
}

export async function runImageAutopilot(params: {
  goal: string;
  settings?: AppSettings;
  activeApiKey?: ApiKeyConfig;
  language: Language;
  character?: AutopilotCharacterContext;
  signal?: AbortSignal;
  callbacks?: AutopilotCallbacks;
  deps?: RunAutopilotDependencies;
}): Promise<AutopilotResult> {
  const { goal, settings, activeApiKey, language, character, signal, callbacks, deps } = params;
  const hubUrl = settings?.localHubUrl;
  const hubKey = settings?.localHubKey;
  const confirmHeavy = settings?.autoImageConfirmActions !== false;
  const pollMs = deps?.pollIntervalMs ?? 1500;

  const hub = deps?.hub ?? {
    getState: fetchHubAdminState,
    searchHf: searchHubHfModels,
    inspectHf: inspectHubHfRepo,
    startDownload: startHubImageDownload,
    cancelDownload: cancelHubImageDownload,
    repairCompanions: repairHubCompanions,
    updateSettings: updateHubImageSettings,
    installEngine: installHubImageEngine,
    installTrainer: installHubLoraTrainer,
    moveToLora: moveHubFileToLora,
    moveToImage: moveHubFileToImage,
    deleteFile: deleteHubImageFile,
    trainLora: trainCharacterLoraOnHub,
    loraStatus: fetchLoraTrainStatus,
  };

  const steps: AutopilotStepEntry[] = [];
  const pushStep = (entry: AutopilotStepEntry) => {
    steps.push(entry);
    callbacks?.onStepsChange?.([...steps]);
    return entry;
  };
  const patchStep = (id: string, patch: Partial<AutopilotStepEntry>) => {
    const idx = steps.findIndex((s) => s.id === id);
    if (idx !== -1) {
      steps[idx] = { ...steps[idx], ...patch };
      callbacks?.onStepsChange?.([...steps]);
    }
  };

  const makeStepId = () => `st-${Math.random().toString(36).slice(2, 8)}`;

  const askConfirm = async (req: Omit<AutopilotConfirmationRequest, 'id'>): Promise<boolean> => {
    if (!shouldConfirmAutopilotAction({ confirmHeavyActions: confirmHeavy, action: req.action, sizeBytes: req.sizeBytes })) {
      return true;
    }
    if (!callbacks?.onConfirm) return false;
    return callbacks.onConfirm({ ...req, id: makeStepId() });
  };

  const chatCfg = getComponentAiConfig(settings, activeApiKey, 'chat');
  const callLlm =
    deps?.callLlm ??
    (async (messages: Array<{ role: string; content: string }>, sig?: AbortSignal): Promise<string> => {
      if (!chatCfg.apiKeyConfig) {
        throw new Error(
          language === 'ru'
            ? 'Не настроен API-ключ или локальный сервер для ИИ.'
            : 'No AI API key or local server is configured.'
        );
      }
      let out = '';
      await streamChatCompletion({
        apiKeyConfig: chatCfg.apiKeyConfig,
        model: chatCfg.textModel,
        messages: messages as any,
        temperature: 0.15,
        maxTokens: 700,
        signal: sig,
        onToken: (tok) => {
          out += tok;
        },
        onComplete: () => {},
        onError: (err) => {
          throw err;
        },
      });
      return out;
    });

  // Optional vision auto-caption if character has photos but no English appearancePrompt yet
  let updatedImageGen: Partial<CharacterImageGenConfig> | undefined;
  let effectiveAppearance = character?.appearancePrompt?.trim() || '';
  const refPhotos = (character?.referenceImages || []).filter((u) => u.startsWith('data:image/'));
  const visionSample = refPhotos[0] || (character?.avatar?.startsWith('data:image/') ? character.avatar : '');

  if (!deps?.callLlm && character && !effectiveAppearance && visionSample) {
    const vStep = pushStep({
      id: makeStepId(),
      tool: 'vision_describe',
      label: language === 'ru' ? 'Анализ внешности персонажа по фото' : 'Analyzing character photo',
      status: 'running',
    });
    try {
      const vCfg = getComponentAiConfig(settings, activeApiKey, 'vision');
      if (vCfg.apiKeyConfig) {
        const desc = await describeCharacterPhotoWithVision({
          settings,
          activeApiKey,
          photoDataUrl: visionSample,
          characterName: character.name,
        });
        if (desc && desc.trim()) {
          effectiveAppearance = desc.trim();
          updatedImageGen = { ...(updatedImageGen || {}), appearancePrompt: effectiveAppearance };
          patchStep(vStep.id, { status: 'ok', detail: effectiveAppearance.slice(0, 120) });
        } else {
          patchStep(vStep.id, { status: 'skipped' });
        }
      } else {
        patchStep(vStep.id, { status: 'skipped' });
      }
    } catch (err: any) {
      patchStep(vStep.id, { status: 'skipped', detail: err?.message || '' });
    }
  }

  let latestHubState: HubAdminState | null = null;
  const messages: Array<{ role: string; content: string }> = [
    { role: 'system', content: buildSystemPrompt(language) },
    {
      role: 'user',
      content: JSON.stringify({
        goal,
        style_preference: settings?.autoImageStyleHint || character?.styleHint || '',
        character: character
          ? {
              name: character.name,
              description: (character.description || '').slice(0, 600),
              scenario: (character.scenario || '').slice(0, 300),
              requested_mode: character.mode,
              has_reference_photos: refPhotos.length,
              has_avatar: Boolean(character.avatar?.startsWith('data:image/')),
              appearance_prompt: effectiveAppearance,
              current_lora: character.loraName || '',
              current_trigger: character.loraTrigger || '',
            }
          : null,
      }),
    },
  ];

  const waitDownload = async (stepId: string): Promise<string> => {
    while (true) {
      if (signal?.aborted) {
        await hub.cancelDownload(hubUrl, hubKey);
        throw new Error('Cancelled');
      }
      await new Promise((r) => setTimeout(r, pollMs));
      const st = await hub.getState(hubUrl, hubKey, signal);
      latestHubState = st;
      const dl = st.download;
      if (!dl) return 'Download completed.';
      patchStep(stepId, {
        progress: Math.round(Number(dl.percent || 0)),
        detail: `${dl.current || ''} (${Math.round(Number(dl.percent || 0))}%)`,
      });
      if (dl.status === 'done') return `Downloaded: ${(dl.files || []).join(', ')}`;
      if (dl.status === 'error') throw new Error(dl.error || 'Download failed');
      if (dl.status === 'cancelled') throw new Error('Download cancelled');
    }
  };

  for (let stepIdx = 0; stepIdx < MAX_AGENT_STEPS; stepIdx++) {
    if (signal?.aborted) {
      return {
        ok: false,
        cancelled: true,
        summary: language === 'ru' ? 'Остановлено пользователем.' : 'Cancelled by user.',
        steps,
        updatedImageGen,
      };
    }

    let rawReply = '';
    try {
      rawReply = await callLlm(messages, signal);
    } catch (err: any) {
      if (signal?.aborted) {
        return {
          ok: false,
          cancelled: true,
          summary: language === 'ru' ? 'Остановлено пользователем.' : 'Cancelled by user.',
          steps,
          updatedImageGen,
        };
      }
      const errMsg = err?.message || String(err);
      pushStep({ id: makeStepId(), tool: 'llm', label: 'AI decision failed', status: 'error', detail: errMsg });
      return { ok: false, summary: errMsg, steps, updatedImageGen };
    }

    const action = parseAutopilotAction(rawReply);
    if (!action) {
      messages.push({ role: 'assistant', content: rawReply });
      messages.push({
        role: 'user',
        content: 'Invalid format. Reply with strictly one JSON object: {"tool": "...", "args": {...}}.',
      });
      continue;
    }

    messages.push({ role: 'assistant', content: JSON.stringify(action) });

    if (action.tool === 'finish') {
      const ok = Boolean(action.args.ready !== false);
      const summary = String(action.args.summary || (ok ? 'Ready.' : 'Stopped.'));
      pushStep({
        id: makeStepId(),
        tool: 'finish',
        label: language === 'ru' ? 'Готово' : 'Done',
        status: ok ? 'ok' : 'error',
        detail: summary,
      });
      return { ok, summary, steps, updatedImageGen };
    }

    const sEntry = pushStep({
      id: makeStepId(),
      tool: action.tool,
      label: action.tool,
      status: 'running',
    });

    let toolResult: Record<string, unknown>;
    try {
      switch (action.tool) {
        case 'get_hub_state': {
          latestHubState = await hub.getState(hubUrl, hubKey, signal);
          patchStep(sEntry.id, {
            label: language === 'ru' ? 'Проверка ПК-хаба' : 'Inspecting PC hub',
            status: 'ok',
            detail: latestHubState.settings?.image_model || (language === 'ru' ? 'Модель не выбрана' : 'No model'),
          });
          toolResult = { ok: true, state: summarizeHubStateForLlm(latestHubState) };
          break;
        }
        case 'search_hf_models': {
          const query = String(action.args.query || '').trim();
          const kind = (['image', 'lora', 'image_aux'].includes(action.args.kind) ? action.args.kind : 'image') as
            | 'image'
            | 'lora'
            | 'image_aux';
          const results = await hub.searchHf(hubUrl, hubKey, query, kind, signal);
          patchStep(sEntry.id, {
            label: language === 'ru' ? `Поиск HF: ${query}` : `HF search: ${query}`,
            status: 'ok',
            detail: `${results.length}`,
          });
          toolResult = {
            ok: true,
            results: results.slice(0, 8).map((r) => ({
              repo_id: r.id || r.repo_id,
              downloads: r.downloads,
              likes: r.likes,
              tags: Array.isArray(r.tags) ? r.tags.slice(0, 8) : [],
            })),
          };
          break;
        }
        case 'inspect_hf_repo': {
          const repoId = String(action.args.repo_id || '').trim();
          const kind = (['image', 'lora', 'image_aux'].includes(action.args.kind) ? action.args.kind : 'image') as
            | 'image'
            | 'lora'
            | 'image_aux';
          const info = await hub.inspectHf(hubUrl, hubKey, repoId, kind, signal);
          patchStep(sEntry.id, {
            label: language === 'ru' ? `Проверка репозитория ${repoId}` : `Inspecting ${repoId}`,
            status: 'ok',
          });
          toolResult = {
            ok: true,
            repo_id: repoId,
            recommended_download: info?.recommended_download || null,
            files: Array.isArray(info?.files)
              ? info.files.slice(0, 12).map((f: any) => ({
                  filename: f.filename,
                  size_bytes: f.size_bytes,
                  role: f.role,
                  installed: f.installed,
                }))
              : [],
          };
          break;
        }
        case 'download_model': {
          const repoId = String(action.args.repo_id || '').trim();
          const files = (Array.isArray(action.args.files) ? action.args.files : []) as HubDownloadFileSpec[];
          const totalBytes = files.reduce((s, f) => s + Math.max(0, Number(f.size_bytes || 0)), 0);
          if (!latestHubState) {
            latestHubState = await hub.getState(hubUrl, hubKey, signal);
          }
          const diskCheck = checkDiskReserve({
            freeBytes: latestHubState.hardware?.disk?.free_bytes || 0,
            downloadBytes: totalBytes,
            reserveBytes: latestHubState.hardware?.disk?.reserve_bytes || MIN_DISK_RESERVE_BYTES,
          });
          if (!diskCheck.ok) {
            patchStep(sEntry.id, { label: repoId, status: 'error', detail: diskCheck.error });
            toolResult = { ok: false, error: diskCheck.error };
            break;
          }
          const approved = await askConfirm({
            action: 'download',
            title: language === 'ru' ? 'Скачать модель на ПК-хаб' : 'Download model to PC hub',
            target: `${repoId} (${files.map((f) => f.filename).join(', ')})`,
            sizeBytes: totalBytes,
            reason: String(action.args.reason || ''),
          });
          if (!approved) {
            patchStep(sEntry.id, { label: repoId, status: 'skipped', detail: 'User declined' });
            toolResult = { ok: false, skipped: true, error: 'User declined download confirmation.' };
            break;
          }
          patchStep(sEntry.id, {
            label: language === 'ru' ? `Загрузка ${repoId}` : `Downloading ${repoId}`,
            progress: 0,
          });
          await hub.startDownload(hubUrl, hubKey, { repo_id: repoId, files, load_after: true }, signal);
          const doneMsg = await waitDownload(sEntry.id);
          patchStep(sEntry.id, { status: 'ok', progress: 100, detail: doneMsg });
          toolResult = { ok: true, message: doneMsg };
          break;
        }
        case 'repair_companions': {
          const model = String(action.args.model || '').trim() || undefined;
          const approved = await askConfirm({
            action: 'repair_companions',
            title: language === 'ru' ? 'Докачать компаньоны модели' : 'Download missing companions',
            target: model || 'active model',
            sizeBytes: Number(action.args.size_bytes || 0),
            reason: String(action.args.reason || ''),
          });
          if (!approved) {
            patchStep(sEntry.id, { status: 'skipped', detail: 'User declined' });
            toolResult = { ok: false, skipped: true, error: 'User declined companion repair.' };
            break;
          }
          const res = await hub.repairCompanions(hubUrl, hubKey, model, signal);
          patchStep(sEntry.id, {
            label: language === 'ru' ? `Компаньоны для ${model || 'активной модели'}` : `Repair companions`,
            status: 'ok',
          });
          toolResult = { ok: true, result: res };
          break;
        }
        case 'select_image_settings': {
          const updated = await hub.updateSettings(hubUrl, hubKey, action.args, signal);
          patchStep(sEntry.id, {
            label: language === 'ru' ? 'Обновление настроек генератора' : 'Updating image settings',
            status: 'ok',
            detail: String(action.args.model || action.args.image_quality || ''),
          });
          toolResult = { ok: true, settings: updated };
          break;
        }
        case 'install_image_engine': {
          const approved = await askConfirm({
            action: 'install_engine',
            title: language === 'ru' ? 'Установить движок сцен sd-server' : 'Install sd-server image engine',
            target: 'stable-diffusion.cpp',
            reason: String(action.args.reason || ''),
          });
          if (!approved) {
            patchStep(sEntry.id, { status: 'skipped', detail: 'User declined' });
            toolResult = { ok: false, skipped: true, error: 'User declined engine install.' };
            break;
          }
          const res = await hub.installEngine(hubUrl, hubKey, signal);
          patchStep(sEntry.id, {
            label: language === 'ru' ? 'Установка sd-server запущена' : 'sd-server install started',
            status: 'ok',
          });
          toolResult = { ok: true, result: res };
          break;
        }
        case 'install_lora_trainer': {
          const approved = await askConfirm({
            action: 'install_lora_trainer',
            title: language === 'ru' ? 'Установить тренер LoRA (PyTorch CUDA)' : 'Install LoRA trainer (PyTorch CUDA)',
            target: 'venv_trainer',
            sizeBytes: 3 * 1024 ** 3,
            reason: String(action.args.reason || ''),
          });
          if (!approved) {
            patchStep(sEntry.id, { status: 'skipped', detail: 'User declined' });
            toolResult = { ok: false, skipped: true, error: 'User declined LoRA trainer install.' };
            break;
          }
          const res = await hub.installTrainer(hubUrl, hubKey, signal);
          patchStep(sEntry.id, {
            label: language === 'ru' ? 'Установка тренера LoRA запущена' : 'LoRA trainer install started',
            status: 'ok',
          });
          toolResult = { ok: true, result: res };
          break;
        }
        case 'train_character_lora': {
          if (!character) {
            throw new Error('No character context provided for LoRA training.');
          }
          const samples = refPhotos.length > 0 ? refPhotos : visionSample ? [visionSample] : [];
          if (samples.length === 0) {
            throw new Error('Upload at least one reference photo or avatar before training LoRA.');
          }
          const approved = await askConfirm({
            action: 'train_lora',
            title: language === 'ru' ? `Обучить LoRA для ${character.name}` : `Train LoRA for ${character.name}`,
            target: String(action.args.base_model || 'auto SDXL'),
            reason: String(action.args.reason || ''),
          });
          if (!approved) {
            patchStep(sEntry.id, { status: 'skipped', detail: 'User declined' });
            toolResult = { ok: false, skipped: true, error: 'User declined LoRA training.' };
            break;
          }
          const trigger = String(action.args.trigger_word || character.loraTrigger || `slx_${character.name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'char'}`);
          const caption = String(action.args.appearance_prompt || effectiveAppearance || '');
          const job = await hub.trainLora(
            hubUrl || 'http://192.168.1.55:8080/v1',
            {
              character_name: character.name,
              trigger_word: trigger,
              images: samples.map((dataUrl) => ({ dataUrl, caption })),
              base_model: action.args.base_model ? String(action.args.base_model) : undefined,
              caption,
              steps: Number(action.args.steps) > 0 ? Number(action.args.steps) : undefined,
            },
            hubKey
          );
          let finalJob = job;
          while (finalJob?.status === 'preparing' || finalJob?.status === 'training') {
            if (signal?.aborted) throw new Error('Cancelled');
            await new Promise((r) => setTimeout(r, pollMs));
            const st = await hub.loraStatus(hubUrl || 'http://192.168.1.55:8080/v1', hubKey);
            finalJob = st?.job || finalJob;
            patchStep(sEntry.id, {
              label: language === 'ru' ? `Обучение LoRA (${Math.round(finalJob?.progress || 0)}%)` : `Training LoRA (${Math.round(finalJob?.progress || 0)}%)`,
              progress: Math.round(finalJob?.progress || 0),
            });
          }
          if (finalJob?.status === 'error') {
            throw new Error(finalJob.error || 'LoRA training failed');
          }
          if (finalJob?.output_file) {
            updatedImageGen = {
              ...(updatedImageGen || {}),
              enabled: true,
              mode: 'lora',
              loraName: finalJob.output_file,
              loraTrigger: trigger,
              ...(caption ? { appearancePrompt: caption } : {}),
            };
          }
          patchStep(sEntry.id, { status: 'ok', progress: 100, detail: finalJob?.output_file || '' });
          toolResult = { ok: true, job: finalJob, trigger_word: trigger };
          break;
        }
        case 'move_file_to_lora': {
          const res = await hub.moveToLora(hubUrl, hubKey, String(action.args.filename || ''), signal);
          patchStep(sEntry.id, { status: 'ok' });
          toolResult = { ok: true, result: res };
          break;
        }
        case 'move_file_to_image': {
          const res = await hub.moveToImage(hubUrl, hubKey, String(action.args.filename || ''), signal);
          patchStep(sEntry.id, { status: 'ok' });
          toolResult = { ok: true, result: res };
          break;
        }
        case 'delete_image_file': {
          const kind = (['model', 'aux', 'lora'].includes(action.args.kind) ? action.args.kind : 'model') as
            | 'model'
            | 'aux'
            | 'lora';
          const filename = String(action.args.filename || '').trim();
          const approved = await askConfirm({
            action: 'delete_file',
            title: language === 'ru' ? 'Удалить файл с ПК-хаба' : 'Delete file from PC hub',
            target: `${kind}/${filename}`,
            reason: String(action.args.reason || ''),
          });
          if (!approved) {
            patchStep(sEntry.id, { status: 'skipped', detail: 'User declined' });
            toolResult = { ok: false, skipped: true, error: 'User declined deletion.' };
            break;
          }
          const res = await hub.deleteFile(hubUrl, hubKey, kind, filename, signal);
          patchStep(sEntry.id, {
            label: language === 'ru' ? `Удалено: ${filename}` : `Deleted: ${filename}`,
            status: 'ok',
          });
          toolResult = { ok: true, result: res };
          break;
        }
        case 'update_character_image_config': {
          const nextPatch: Partial<CharacterImageGenConfig> = { ...(updatedImageGen || {}) };
          if (typeof action.args.appearancePrompt === 'string') {
            nextPatch.appearancePrompt = action.args.appearancePrompt.trim();
            effectiveAppearance = nextPatch.appearancePrompt;
          }
          if (typeof action.args.styleHint === 'string') nextPatch.styleHint = action.args.styleHint.trim();
          if (typeof action.args.loraName === 'string') nextPatch.loraName = action.args.loraName.trim();
          if (typeof action.args.loraTrigger === 'string') nextPatch.loraTrigger = action.args.loraTrigger.trim();
          if (action.args.mode === 'reference' || action.args.mode === 'lora') nextPatch.mode = action.args.mode;
          if (typeof action.args.enabled === 'boolean') nextPatch.enabled = action.args.enabled;
          updatedImageGen = nextPatch;
          patchStep(sEntry.id, {
            label: language === 'ru' ? 'Обновлены параметры персонажа' : 'Updated character scene config',
            status: 'ok',
          });
          toolResult = { ok: true, updated: nextPatch };
          break;
        }
        default: {
          patchStep(sEntry.id, { status: 'error', detail: `Unknown tool: ${action.tool}` });
          toolResult = { ok: false, error: `Unknown tool '${action.tool}'.` };
          break;
        }
      }
    } catch (err: any) {
      if (signal?.aborted) {
        patchStep(sEntry.id, { status: 'error', detail: 'Cancelled' });
        return {
          ok: false,
          cancelled: true,
          summary: language === 'ru' ? 'Остановлено пользователем.' : 'Cancelled by user.',
          steps,
          updatedImageGen,
        };
      }
      const msg = err?.message || String(err);
      patchStep(sEntry.id, { status: 'error', detail: msg });
      toolResult = { ok: false, error: msg };
    }

    messages.push({ role: 'user', content: `TOOL_RESULT(${action.tool}): ${JSON.stringify(toolResult)}` });
  }

  return {
    ok: false,
    summary:
      language === 'ru'
        ? 'Достигнут лимит шагов автоуправления.'
        : 'Autopilot reached the maximum step limit.',
    steps,
    updatedImageGen,
  };
}
