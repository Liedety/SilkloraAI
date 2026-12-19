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
const MAX_AGENT_STEPS = 24;
const MAX_CONSECUTIVE_INVALID = 3;
const MAX_HISTORY_MESSAGES = 14;
const INSTALL_POLL_TIMEOUT_MS = 15 * 60 * 1000;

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

function extractBalancedJsonObjects(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          out.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return out;
}

function normalizeParsedAction(parsed: unknown): AutopilotToolCall | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, any>;
  const rawTool =
    typeof obj.tool === 'string'
      ? obj.tool
      : typeof obj.name === 'string'
        ? obj.name
        : typeof obj.action === 'string'
          ? obj.action
          : typeof obj.function === 'string'
            ? obj.function
            : '';
  const tool = rawTool.trim();
  if (!tool) return null;
  const candidateArgs = obj.args ?? obj.arguments ?? obj.params ?? obj.parameters;
  let args: Record<string, any> = {};
  if (candidateArgs && typeof candidateArgs === 'object' && !Array.isArray(candidateArgs)) {
    args = candidateArgs;
  } else if (typeof candidateArgs === 'string') {
    try {
      const inner = JSON.parse(candidateArgs);
      if (inner && typeof inner === 'object' && !Array.isArray(inner)) args = inner;
    } catch {
      args = {};
    }
  }
  return { tool, args };
}

/** Extracts a JSON tool-call object even if wrapped in thought blocks, markdown fences, or prose. */
export function parseAutopilotAction(rawText: string): AutopilotToolCall | null {
  let clean = String(rawText || '').trim();
  if (!clean) return null;
  clean = clean.replace(/<thought>[\s\S]*?<\/thought>/gi, '').trim();
  clean = clean.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  clean = clean.replace(/<\/?(?:think|thought)>/gi, '').trim();

  const candidates: string[] = [];
  const fenceMatches = clean.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi);
  for (const m of fenceMatches) {
    if (m[1]) candidates.push(m[1].trim());
  }
  candidates.push(clean);

  for (const block of candidates) {
    const normalizedCandidates = [
      block,
      // Repair small-model quirk: {"tool":"some_tool":{...}} -> {"tool":"some_tool","args":{...}}
      block.replace(
        /("\s*(?:tool|name|action|function)"\s*:\s*"[^"]+"\s*)\s*:\s*(\{)/i,
        '$1, "args": $2'
      ),
    ];
    for (const candidateText of normalizedCandidates) {
      for (const jsonText of extractBalancedJsonObjects(candidateText)) {
        try {
          const parsed = JSON.parse(jsonText);
          const normalized = normalizeParsedAction(parsed);
          if (normalized) return normalized;
        } catch {
          // try next balanced JSON block
        }
      }
    }
  }
  return null;
}

const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

function buildSafeTriggerWord(name: string): string {
  const lower = String(name || '').toLowerCase();
  let ascii = '';
  for (const ch of lower) {
    if (/[a-z0-9]/.test(ch)) ascii += ch;
    else if (ch in CYRILLIC_TO_LATIN) ascii += CYRILLIC_TO_LATIN[ch];
    else if (ascii && !ascii.endsWith('_')) ascii += '_';
  }
  const clean = ascii.replace(/^_+|_+$/g, '').replace(/_+/g, '_').slice(0, 18);
  return `slx_${clean || 'character'}`;
}

type DetectedStyle = 'furry' | 'anime' | 'realistic' | 'fantasy';

const CURATED_REPOS_BY_STYLE: Record<DetectedStyle, string[]> = {
  furry: [
    'LyliaEngine/Pony_Diffusion_V6_XL',
    'OnomaAIResearch/Illustrious-xl-early-release-v0',
    'Lykon/dreamshaper-xl-v2-turbo',
  ],
  anime: [
    'OnomaAIResearch/Illustrious-xl-early-release-v0',
    'cagliostrolab/animagine-xl-3.1',
    'LyliaEngine/Pony_Diffusion_V6_XL',
  ],
  realistic: [
    'RunDiffusion/Juggernaut-XL-v9',
    'Lykon/dreamshaper-xl-v2-turbo',
  ],
  fantasy: [
    'Lykon/dreamshaper-xl-v2-turbo',
    'OnomaAIResearch/Illustrious-xl-early-release-v0',
    'RunDiffusion/Juggernaut-XL-v9',
  ],
};

const STYLE_SEARCH_QUERIES: Record<DetectedStyle, string[]> = {
  furry: ['pony diffusion xl', 'illustrious xl'],
  anime: ['illustrious xl', 'animagine xl'],
  realistic: ['juggernaut xl', 'sdxl'],
  fantasy: ['dreamshaper xl', 'illustrious xl'],
};

function detectStyleHeuristic(text: string): DetectedStyle {
  const s = String(text || '').toLowerCase();
  if (/furry|anthro|kemono|fox|wolf|catboy|catgirl|foxboy|foxgirl|kitsune|лис|волк|фурри|антро|зверолюд|пушист|хвост/.test(s)) {
    return 'furry';
  }
  if (/photo|realis|dslr|35mm|реализ|фото|кинематограф/.test(s)) {
    return 'realistic';
  }
  if (/anime|manga|cel|2d|аниме|манг|иллюстр|тян|кун/.test(s)) {
    return 'anime';
  }
  return 'fantasy';
}

function buildFilesFromRecommended(info: any): HubDownloadFileSpec[] {
  const rec = info?.recommended_download;
  if (!rec || !rec.file || !rec.file.filename) return [];
  const specs: HubDownloadFileSpec[] = [
    {
      filename: String(rec.file.filename),
      role: (rec.file.role || 'image') as HubDownloadFileSpec['role'],
      ...(rec.file.local_name ? { local_name: String(rec.file.local_name) } : {}),
      ...(rec.file.size_bytes ? { size_bytes: Number(rec.file.size_bytes) } : {}),
      ...(typeof info?.supports_refs === 'boolean' ? { supports_refs: info.supports_refs } : {}),
      ...(info?.family ? { family: String(info.family) } : {}),
    },
  ];
  if (Array.isArray(rec.companions)) {
    for (const c of rec.companions) {
      if (!c || !c.filename) continue;
      specs.push({
        filename: String(c.filename),
        role: (c.role || c.aux_role || 'image_aux') as HubDownloadFileSpec['role'],
        ...(c.repo_id ? { repo_id: String(c.repo_id) } : {}),
        ...(c.url ? { url: String(c.url) } : {}),
        ...(c.local_name ? { local_name: String(c.local_name) } : {}),
        ...(c.aux_role ? { aux_role: String(c.aux_role) } : {}),
        ...(c.size_bytes ? { size_bytes: Number(c.size_bytes) } : {}),
      });
    }
  }
  return specs;
}

function trimHistory(messages: Array<{ role: string; content: string }>): Array<{ role: string; content: string }> {
  if (messages.length <= MAX_HISTORY_MESSAGES + 2) return messages;
  return [messages[0], messages[1], ...messages.slice(-MAX_HISTORY_MESSAGES)];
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
You MUST respond with EXACTLY ONE valid JSON object per turn (no prose outside JSON, no markdown).
Always use EXACTLY the keys "tool" and "args":
Example 1: {"tool": "get_hub_state", "args": {}}
Example 2: {"tool": "download_model", "args": {"repo_id": "owner/repo", "use_recommended": true, "reason": "fits VRAM"}}

Available tools (pass their parameters inside "args"):
1. get_hub_state — inspect GPU, VRAM, RAM, disk (5 GB reserve), engines, installed models/LoRAs, settings.
2. search_hf_models — args: query, kind ("image" | "lora" | "image_aux").
3. inspect_hf_repo — args: repo_id, kind ("image" | "lora" | "image_aux").
4. download_model — args: repo_id, use_recommended (true), reason (optional files array).
5. repair_companions — args: model, reason.
6. select_image_settings — args: model, backend, image_quality, image_steps, image_cfg, image_width, image_height, image_sampler (only: "euler", "euler_a", "dpm++2m", "dpm++2mv2", "dpm++2s_a", "heun", "dpm2", "lcm", "ddim_trailing", "tcd", or "").
7. install_image_engine — args: reason.
8. install_lora_trainer — args: reason.
9. train_character_lora — args: base_model, trigger_word, appearance_prompt, steps, reason.
10. move_file_to_lora — args: filename.
11. move_file_to_image — args: filename.
12. delete_image_file — args: kind ("model" | "aux" | "lora"), filename, reason.
13. update_character_image_config — args: appearancePrompt, styleHint, loraName, loraTrigger, mode ("reference" | "lora"), enabled.
14. finish — args: ready (boolean), summary (short final report in ${replyLang}).

Rules:
- NEVER write {"tool": "name": {...}}. ALWAYS write {"tool": "name", "args": {...}}.
- ALWAYS call get_hub_state first if you do not have current hub state yet.
- Prefer already-installed compatible ready models over downloading new ones.
- For LoRA training, check lora_trainer.gpu_ok FIRST. If gpu_ok is false, call finish with ready=false.
- When searching for a BASE CHECKPOINT to train a character LoRA on, NEVER search for the character's name or species (never search "fox" or "elf"). Search general-purpose checkpoints like "illustrious xl", "pony diffusion xl", "juggernaut xl", "dreamshaper xl".
- Never call move_file_to_image on a repo id or .txt file.
- After inspect_hf_repo confirms a valid repo, call download_model with use_recommended=true.
- Keep at least 5 GB free disk space. Never use .gguf for LoRA training.
- Never repeat the exact same call after receiving its result.
- If the user message includes "previous_turns", treat them as earlier console commands and results for follow-up context, and execute the new "goal".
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
  useGuidedPipeline?: boolean;
  skipTrainingIfLoraExists?: boolean;
  conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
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
        maxTokens: 1500,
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

  const priorTurns = Array.isArray(params.conversationHistory)
    ? params.conversationHistory
        .slice(-8)
        .map((m) => ({
          role: m.role,
          content: String(m.content || '').trim().slice(0, 600),
        }))
        .filter((m) => m.content.length > 0)
    : [];

  let latestHubState: HubAdminState | null = null;
  const messages: Array<{ role: string; content: string }> = [
    { role: 'system', content: buildSystemPrompt(language) },
    {
      role: 'user',
      content: JSON.stringify({
        goal,
        ...(priorTurns.length > 0 ? { previous_turns: priorTurns } : {}),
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

  const waitAsyncInstall = async (
    stepId: string,
    kind: 'engine' | 'trainer',
    initialStatus?: string
  ): Promise<string> => {
    const activeStates =
      kind === 'engine' ? ['checking', 'downloading', 'extracting'] : ['creating_venv', 'installing'];
    if (!initialStatus || !activeStates.includes(initialStatus)) {
      return kind === 'engine' ? 'sd-server ready.' : 'LoRA trainer ready.';
    }
    const deadline = Date.now() + INSTALL_POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error('Cancelled');
      await new Promise((r) => setTimeout(r, pollMs));
      const st = await hub.getState(hubUrl, hubKey, signal);
      latestHubState = st;
      const info = kind === 'engine' ? st.image_engine?.sdcpp?.install : st.lora_trainer?.install;
      const status = info?.status || '';
      const msg = info?.message || '';
      const pct = Math.round(Number(info?.progress || 0));
      patchStep(stepId, {
        progress: pct > 0 ? pct : undefined,
        detail: msg || status,
      });
      if (status === 'error') {
        throw new Error(info?.error || msg || `${kind} installation failed`);
      }
      if (status === 'done' || !activeStates.includes(status)) {
        return kind === 'engine' ? 'sd-server installed.' : 'LoRA trainer installed.';
      }
    }
    throw new Error(`${kind} installation timed out.`);
  };

  const inspectedCache = new Map<string, any>();

  // Guided deterministic pipeline for Character preparation & /scene pre-flight:
  // never fails on small local RP models' JSON formatting quirks or hallucinated HF repo IDs.
  const shouldUseGuided = params.useGuidedPipeline ?? Boolean(character && !deps?.callLlm);
  if (character && shouldUseGuided) {
    const abortResult = (): AutopilotResult => ({
      ok: false,
      cancelled: true,
      summary: language === 'ru' ? 'Остановлено пользователем.' : 'Cancelled by user.',
      steps,
      updatedImageGen,
    });

    try {
      // 1. Inspect hub state
      const stStep = pushStep({
        id: makeStepId(),
        tool: 'get_hub_state',
        label: language === 'ru' ? 'Проверка ПК-хаба' : 'Inspecting PC hub',
        status: 'running',
      });
      latestHubState = await hub.getState(hubUrl, hubKey, signal);
      patchStep(stStep.id, {
        status: 'ok',
        detail: latestHubState.settings?.image_model || (language === 'ru' ? 'Модель не выбрана' : 'No model'),
      });
      if (signal?.aborted) return abortResult();

      const wantLora = character.mode === 'lora';
      const gpuOk = Boolean(latestHubState.lora_trainer?.gpu_ok);
      if (wantLora && !gpuOk) {
        const msg =
          language === 'ru'
            ? 'Локальное обучение LoRA требует видеокарту NVIDIA CUDA с >= 6 ГБ VRAM. Переключите режим персонажа на «Референс».'
            : 'Local LoRA training requires an NVIDIA CUDA GPU with >= 6 GB VRAM. Switch character mode to Reference Photos.';
        pushStep({ id: makeStepId(), tool: 'finish', label: language === 'ru' ? 'Нужна CUDA' : 'CUDA required', status: 'error', detail: msg });
        return { ok: false, summary: msg, steps, updatedImageGen };
      }

      // 2. Plan style + English appearance prompt + safe trigger (1 tiny AI call with clean heuristic fallback)
      const combinedStyleText = [
        character.styleHint || '',
        settings?.autoImageStyleHint || '',
        character.description || '',
        character.scenario || '',
        character.name || '',
        effectiveAppearance,
      ].join(' ');
      let detectedStyle: DetectedStyle = detectStyleHeuristic(combinedStyleText);
      let triggerWord = character.loraTrigger?.trim() || buildSafeTriggerWord(character.name);
      if (triggerWord === 'slx_name') triggerWord = buildSafeTriggerWord(character.name);

      if (chatCfg.apiKeyConfig || deps?.callLlm) {
        try {
          const planRaw = await callLlm(
            [
              {
                role: 'system',
                content:
                  'Classify image style and build concise English tags. Respond with ONE JSON object: {"style":"furry|anime|realistic|fantasy","appearance_prompt":"short english tags","trigger_word":"slx_ascii"}.',
              },
              {
                role: 'user',
                content: JSON.stringify({
                  name: character.name,
                  description: (character.description || '').slice(0, 400),
                  wish: character.styleHint || settings?.autoImageStyleHint || '',
                  existing_appearance: effectiveAppearance,
                }),
              },
            ],
            signal
          );
          const cleanPlan = String(planRaw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<thought>[\s\S]*?<\/thought>/gi, '');
          const objs = extractBalancedJsonObjects(cleanPlan);
          for (const rawObj of objs) {
            try {
              const p = JSON.parse(rawObj);
              if (['furry', 'anime', 'realistic', 'fantasy'].includes(p?.style)) {
                detectedStyle = p.style;
              }
              if (!effectiveAppearance && typeof p?.appearance_prompt === 'string' && p.appearance_prompt.trim()) {
                effectiveAppearance = p.appearance_prompt.trim();
                updatedImageGen = { ...(updatedImageGen || {}), appearancePrompt: effectiveAppearance };
              }
              if (
                !character.loraTrigger?.trim() &&
                typeof p?.trigger_word === 'string' &&
                /^slx_[a-z0-9_]{2,20}$/i.test(p.trigger_word.trim()) &&
                p.trigger_word.trim().toLowerCase() !== 'slx_name'
              ) {
                triggerWord = p.trigger_word.trim().toLowerCase();
              }
              break;
            } catch {
              // ignore malformed AI hint and use heuristic
            }
          }
        } catch {
          // Non-fatal: heuristic fallback handles style & trigger cleanly
        }
      }
      if (signal?.aborted) return abortResult();

      // 3. Pick or download compatible base checkpoint (real curated HF repos + HF search fallback)
      const isTrainableModel = (m: NonNullable<HubAdminState['library']['models']>[number]) =>
        (m.format === 'safetensors' || m.format === 'ckpt') &&
        m.weight_role !== 'lora' &&
        (m.family === 'sdxl' || m.family === 'sd15');

      const models = latestHubState.library?.models || [];
      let chosenModel = wantLora
        ? models.find((m) => isTrainableModel(m) && m.is_active)?.filename ||
          models.find((m) => isTrainableModel(m))?.filename ||
          ''
        : models.find((m) => m.ready_to_run && m.weight_role !== 'lora' && m.is_active)?.filename ||
          models.find((m) => m.ready_to_run && m.weight_role !== 'lora')?.filename ||
          '';

      // In reference mode, repair an installed model missing companions before downloading a brand new model
      if (!wantLora && !chosenModel) {
        const repairable = models.find(
          (m) => m.weight_role !== 'lora' && Array.isArray(m.missing_companions) && m.missing_companions.length > 0
        );
        if (repairable) {
          const repApproved = await askConfirm({
            action: 'repair_companions',
            title: language === 'ru' ? 'Докачать компаньоны модели' : 'Download missing companions',
            target: repairable.filename,
            reason: (repairable.missing_companions || []).join(', '),
          });
          if (repApproved) {
            const repStep = pushStep({
              id: makeStepId(),
              tool: 'repair_companions',
              label: language === 'ru' ? `Компаньоны для ${repairable.filename}` : `Repair ${repairable.filename}`,
              status: 'running',
            });
            const repRes = await hub.repairCompanions(hubUrl, hubKey, repairable.filename, signal);
            if (repRes?.started) {
              const doneMsg = await waitDownload(repStep.id);
              patchStep(repStep.id, { status: 'ok', progress: 100, detail: doneMsg });
            } else {
              patchStep(repStep.id, { status: 'ok' });
            }
            latestHubState = await hub.getState(hubUrl, hubKey, signal);
            chosenModel = repairable.filename;
          }
        }
      }

      if (!chosenModel) {
        const candidateRepos: string[] = [...CURATED_REPOS_BY_STYLE[detectedStyle]];
        for (const q of STYLE_SEARCH_QUERIES[detectedStyle]) {
          if (candidateRepos.length >= 8) break;
          try {
            const srch = await hub.searchHf(hubUrl, hubKey, q, 'image', signal);
            for (const item of srch.slice(0, 3)) {
              const rid = String(item?.repo_id || item?.id || '').trim();
              if (rid && rid.includes('/') && !candidateRepos.includes(rid)) {
                candidateRepos.push(rid);
              }
            }
          } catch {
            // Keep trying curated repos even if search errors
          }
        }

        let selectedRepo = '';
        let selectedFiles: HubDownloadFileSpec[] = [];
        let selectedBytes = 0;

        const inspectStep = pushStep({
          id: makeStepId(),
          tool: 'inspect_hf_repo',
          label:
            language === 'ru'
              ? `Подбор базовой модели (${detectedStyle})`
              : `Finding base model (${detectedStyle})`,
          status: 'running',
        });

        for (const repoId of candidateRepos) {
          if (signal?.aborted) return abortResult();
          try {
            const info = await hub.inspectHf(hubUrl, hubKey, repoId, 'image', signal);
            const recSpecs = buildFilesFromRecommended(info);
            if (recSpecs.length === 0) continue;
            const trainableOk = Boolean(info?.trainable_lora ?? info?.recommended_download?.trainable_lora);
            if (wantLora && !trainableOk) continue;
            const totalBytes =
              Number(info?.recommended_download?.total_bytes || 0) ||
              recSpecs.reduce((s, f) => s + Math.max(0, Number(f.size_bytes || 0)), 0);
            const diskOk = checkDiskReserve({
              freeBytes: latestHubState.hardware?.disk?.free_bytes || 0,
              downloadBytes: totalBytes,
              reserveBytes: latestHubState.hardware?.disk?.reserve_bytes || MIN_DISK_RESERVE_BYTES,
            });
            if (!diskOk.ok) continue;
            selectedRepo = repoId;
            selectedFiles = recSpecs;
            selectedBytes = totalBytes;
            inspectedCache.set(repoId, info);
            break;
          } catch {
            continue;
          }
        }

        if (!selectedRepo || selectedFiles.length === 0) {
          const errMsg =
            language === 'ru'
              ? 'Не удалось подобрать совместимую базовую модель (проверьте доступ к Hugging Face и свободные 5+ ГБ на диске).'
              : 'Could not find a compatible base checkpoint (check Hugging Face access and 5+ GB free disk space).';
          patchStep(inspectStep.id, { status: 'error', detail: errMsg });
          return { ok: false, summary: errMsg, steps, updatedImageGen };
        }
        patchStep(inspectStep.id, {
          status: 'ok',
          detail: `${selectedRepo} (${formatBytesGb(selectedBytes)})`,
        });

        const dlApproved = await askConfirm({
          action: 'download',
          title: language === 'ru' ? 'Скачать базовую модель' : 'Download base model',
          target: `${selectedRepo} (${selectedFiles.map((f) => f.filename).join(', ')})`,
          sizeBytes: selectedBytes,
          reason:
            language === 'ru'
              ? wantLora
                ? `Совместимая SDXL-база для обучения LoRA (${detectedStyle}).`
                : `Модель под стиль ${detectedStyle} для генерации сцен.`
              : wantLora
                ? `Compatible SDXL base checkpoint for LoRA training (${detectedStyle}).`
                : `Scene model matching ${detectedStyle} style.`,
        });
        if (!dlApproved) {
          const msg = language === 'ru' ? 'Загрузка базовой модели отменена пользователем.' : 'Base model download declined by user.';
          pushStep({ id: makeStepId(), tool: 'download_model', label: selectedRepo, status: 'skipped', detail: msg });
          return { ok: false, summary: msg, steps, updatedImageGen };
        }

        const dlStep = pushStep({
          id: makeStepId(),
          tool: 'download_model',
          label: language === 'ru' ? `Загрузка ${selectedRepo}` : `Downloading ${selectedRepo}`,
          status: 'running',
          progress: 0,
        });
        await hub.startDownload(hubUrl, hubKey, { repo_id: selectedRepo, files: selectedFiles, load_after: true }, signal);
        const dlDone = await waitDownload(dlStep.id);
        latestHubState = await hub.getState(hubUrl, hubKey, signal);
        patchStep(dlStep.id, { status: 'ok', progress: 100, detail: dlDone });
        chosenModel =
          latestHubState.settings?.image_model ||
          selectedFiles.find((f) => f.role === 'image')?.local_name ||
          '';
      }

      if (chosenModel) {
        const selStep = pushStep({
          id: makeStepId(),
          tool: 'select_image_settings',
          label: language === 'ru' ? 'Выбор активной модели' : 'Selecting active model',
          status: 'running',
        });
        await hub.updateSettings(hubUrl, hubKey, { model: chosenModel, backend: 'sdcpp' }, signal);
        patchStep(selStep.id, { status: 'ok', detail: chosenModel });
      }
      if (signal?.aborted) return abortResult();

      // 4. Ensure sd-server image engine is installed
      if (!latestHubState.image_engine?.sdcpp?.installed) {
        const engApproved = await askConfirm({
          action: 'install_engine',
          title: language === 'ru' ? 'Установить движок сцен sd-server' : 'Install sd-server image engine',
          target: 'stable-diffusion.cpp',
          reason: language === 'ru' ? 'Необходим для генерации сцен на ПК.' : 'Required for local scene generation.',
        });
        if (!engApproved) {
          const msg = language === 'ru' ? 'Установка движка сцен отменена.' : 'Scene engine install declined.';
          pushStep({ id: makeStepId(), tool: 'install_image_engine', label: 'sd-server', status: 'skipped', detail: msg });
          return { ok: false, summary: msg, steps, updatedImageGen };
        }
        const engStep = pushStep({
          id: makeStepId(),
          tool: 'install_image_engine',
          label: language === 'ru' ? 'Установка sd-server' : 'Installing sd-server',
          status: 'running',
          progress: 0,
        });
        const engRes = await hub.installEngine(hubUrl, hubKey, signal);
        const engDone = await waitAsyncInstall(engStep.id, 'engine', engRes?.status);
        patchStep(engStep.id, { status: 'ok', progress: 100, detail: engDone });
        latestHubState = await hub.getState(hubUrl, hubKey, signal);
      }
      if (signal?.aborted) return abortResult();

      // 5. LoRA mode: ensure trainer installed & train character LoRA
      if (wantLora) {
        const existingLora = character.loraName
          ? (latestHubState.library?.loras || []).find((l) => l.filename === character.loraName)
          : undefined;
        const activeInfo = (latestHubState.library?.models || []).find((m) => m.filename === chosenModel);
        const loraAlreadyReady =
          Boolean(params.skipTrainingIfLoraExists) &&
          Boolean(existingLora) &&
          (!existingLora?.base_arch || !activeInfo?.family || isLoraCompatibleWithModelFamily(existingLora.base_arch, activeInfo.family));

        if (!loraAlreadyReady) {
          if (!latestHubState.lora_trainer?.installed) {
            const trApproved = await askConfirm({
              action: 'install_lora_trainer',
              title: language === 'ru' ? 'Установить тренер LoRA (PyTorch CUDA)' : 'Install LoRA trainer (PyTorch CUDA)',
              target: 'venv_trainer',
              sizeBytes: 3 * 1024 ** 3,
              reason: language === 'ru' ? 'Нужен для обучения LoRA по фото персонажа.' : 'Required to train character LoRA locally.',
            });
            if (!trApproved) {
              const msg = language === 'ru' ? 'Установка тренера LoRA отменена.' : 'LoRA trainer install declined.';
              pushStep({ id: makeStepId(), tool: 'install_lora_trainer', label: 'venv_trainer', status: 'skipped', detail: msg });
              return { ok: false, summary: msg, steps, updatedImageGen };
            }
            const trStep = pushStep({
              id: makeStepId(),
              tool: 'install_lora_trainer',
              label: language === 'ru' ? 'Установка тренера LoRA' : 'Installing LoRA trainer',
              status: 'running',
              progress: 0,
            });
            const trRes = await hub.installTrainer(hubUrl, hubKey, signal);
            const trDone = await waitAsyncInstall(trStep.id, 'trainer', trRes?.status);
            patchStep(trStep.id, { status: 'ok', progress: 100, detail: trDone });
          }

          const samples = refPhotos.length > 0 ? refPhotos : visionSample ? [visionSample] : [];
          if (samples.length === 0) {
            const msg = language === 'ru' ? 'Загрузите хотя бы одно фото персонажа для обучения LoRA.' : 'Upload at least one photo to train LoRA.';
            pushStep({ id: makeStepId(), tool: 'train_character_lora', label: 'LoRA', status: 'error', detail: msg });
            return { ok: false, summary: msg, steps, updatedImageGen };
          }

          const trainApproved = await askConfirm({
            action: 'train_lora',
            title: language === 'ru' ? `Обучить LoRA для ${character.name}` : `Train LoRA for ${character.name}`,
            target: chosenModel || 'auto SDXL',
            reason:
              language === 'ru'
                ? `Фото: ${samples.length}, триггер: ${triggerWord}.`
                : `Photos: ${samples.length}, trigger: ${triggerWord}.`,
          });
          if (!trainApproved) {
            const msg = language === 'ru' ? 'Обучение LoRA отменено пользователем.' : 'LoRA training declined by user.';
            pushStep({ id: makeStepId(), tool: 'train_character_lora', label: 'LoRA', status: 'skipped', detail: msg });
            return { ok: false, summary: msg, steps, updatedImageGen };
          }

          const trainStep = pushStep({
            id: makeStepId(),
            tool: 'train_character_lora',
            label: language === 'ru' ? `Обучение LoRA для ${character.name}` : `Training LoRA for ${character.name}`,
            status: 'running',
            progress: 0,
          });
          const caption = effectiveAppearance || `${triggerWord}, ${character.name}`;
          const job = await hub.trainLora(
            hubUrl || 'http://192.168.1.55:8080/v1',
            {
              character_name: character.name,
              trigger_word: triggerWord,
              images: samples.map((dataUrl) => ({ dataUrl, caption })),
              base_model: chosenModel || undefined,
              caption,
            },
            hubKey
          );
          let finalJob = job;
          while (finalJob?.status === 'preparing' || finalJob?.status === 'training') {
            if (signal?.aborted) return abortResult();
            await new Promise((r) => setTimeout(r, pollMs));
            const st = await hub.loraStatus(hubUrl || 'http://192.168.1.55:8080/v1', hubKey);
            finalJob = st?.job || finalJob;
            const stageText = [
              finalJob?.stage || '',
              finalJob?.total_steps ? `${finalJob.step || 0}/${finalJob.total_steps}` : '',
            ]
              .filter(Boolean)
              .join(' - ');
            patchStep(trainStep.id, {
              label:
                language === 'ru'
                  ? `Обучение LoRA (${Math.round(finalJob?.progress || 0)}%)`
                  : `Training LoRA (${Math.round(finalJob?.progress || 0)}%)`,
              progress: Math.round(finalJob?.progress || 0),
              detail: stageText || undefined,
            });
          }
          if (finalJob?.status === 'error') {
            throw new Error(finalJob.error || 'LoRA training failed');
          }
          if (!finalJob?.output_file) {
            throw new Error(
              language === 'ru'
                ? 'Тренер LoRA завершился без итогового файла.'
                : 'LoRA trainer finished without an output file.'
            );
          }
          updatedImageGen = {
            ...(updatedImageGen || {}),
            enabled: true,
            mode: 'lora',
            loraName: finalJob.output_file,
            loraTrigger: triggerWord,
            ...(effectiveAppearance ? { appearancePrompt: effectiveAppearance } : {}),
          };
          patchStep(trainStep.id, { status: 'ok', progress: 100, detail: finalJob.output_file });
          const okSummary =
            language === 'ru'
              ? `Готово: LoRA ${finalJob.output_file} обучена на ${chosenModel} (триггер: ${triggerWord}).`
              : `Done: LoRA ${finalJob.output_file} trained on ${chosenModel} (trigger: ${triggerWord}).`;
          return { ok: true, summary: okSummary, steps, updatedImageGen };
        }
      }

      updatedImageGen = {
        ...(updatedImageGen || {}),
        enabled: true,
        mode: wantLora ? 'lora' : 'reference',
        ...(effectiveAppearance ? { appearancePrompt: effectiveAppearance } : {}),
      };
      const doneSummary =
        language === 'ru'
          ? `Хаб готов: активна модель ${chosenModel}.`
          : `Hub ready: active model ${chosenModel}.`;
      return { ok: true, summary: doneSummary, steps, updatedImageGen };
    } catch (err: any) {
      if (signal?.aborted) return abortResult();
      const errMsg = err?.message || String(err);
      pushStep({ id: makeStepId(), tool: 'pipeline', label: language === 'ru' ? 'Ошибка подготовки' : 'Preparation failed', status: 'error', detail: errMsg });
      return { ok: false, summary: errMsg, steps, updatedImageGen };
    }
  }

  let consecutiveInvalid = 0;
  let lastActionSig = '';
  let repeatCount = 0;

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
      rawReply = await callLlm(trimHistory(messages), signal);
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
      consecutiveInvalid++;
      const preview = String(rawReply || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);
      pushStep({
        id: makeStepId(),
        tool: 'parse_error',
        label:
          language === 'ru'
            ? `Некорректный ответ ИИ (${consecutiveInvalid}/${MAX_CONSECUTIVE_INVALID})`
            : `Invalid AI response (${consecutiveInvalid}/${MAX_CONSECUTIVE_INVALID})`,
        status: consecutiveInvalid >= MAX_CONSECUTIVE_INVALID ? 'error' : 'skipped',
        detail:
          preview ||
          (language === 'ru' ? 'Пустой или обрезанный ответ модели' : 'Empty or truncated model reply'),
      });
      if (consecutiveInvalid >= MAX_CONSECUTIVE_INVALID) {
        return {
          ok: false,
          summary:
            language === 'ru'
              ? `ИИ несколько раз вернул ответ не в формате JSON-команды.${preview ? ` Последний ответ: ${preview}` : ''}`
              : `The AI repeatedly failed to return a valid JSON tool call.${preview ? ` Last reply: ${preview}` : ''}`,
          steps,
          updatedImageGen,
        };
      }
      messages.push({ role: 'assistant', content: String(rawReply || '').slice(0, 400) });
      messages.push({
        role: 'user',
        content:
          'Invalid format. Reply with strictly ONE valid JSON object and nothing else: {"tool": "<name>", "args": {...}}. Do not wrap in prose or unclosed <think> tags.',
      });
      continue;
    }

    consecutiveInvalid = 0;
    const actionSig = JSON.stringify(action);
    if (actionSig === lastActionSig) {
      repeatCount++;
    } else {
      lastActionSig = actionSig;
      repeatCount = 1;
    }

    messages.push({ role: 'assistant', content: JSON.stringify(action) });

    if (repeatCount >= 3 && action.tool !== 'finish') {
      pushStep({
        id: makeStepId(),
        tool: action.tool,
        label: language === 'ru' ? `Повтор шага: ${action.tool}` : `Repeated step: ${action.tool}`,
        status: 'skipped',
        detail: language === 'ru' ? 'Пропущен повтор одинакового вызова' : 'Skipped duplicate action',
      });
      messages.push({
        role: 'user',
        content: `You already ran ${action.tool} with the exact same arguments ${repeatCount} times. Do NOT repeat it. Choose the next action (e.g. download_model, train_character_lora, search with a different query, or finish).`,
      });
      continue;
    }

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
          inspectedCache.set(repoId, info);
          const rec = info?.recommended_download;
          const compactRec = rec?.file
            ? {
                main_file: {
                  filename: rec.file.filename,
                  local_name: rec.file.local_name,
                  role: rec.file.role,
                  size_gb: rec.file.size_bytes ? Number((rec.file.size_bytes / 1024 ** 3).toFixed(2)) : 0,
                  installed: Boolean(rec.file.installed),
                },
                companions_count: Array.isArray(rec.companions) ? rec.companions.length : 0,
                total_gb: rec.total_bytes ? Number((rec.total_bytes / 1024 ** 3).toFixed(2)) : 0,
                trainable_lora: Boolean(rec.trainable_lora ?? info?.trainable_lora),
                all_installed: Boolean(rec.all_installed),
              }
            : null;
          patchStep(sEntry.id, {
            label: language === 'ru' ? `Проверка репозитория ${repoId}` : `Inspecting ${repoId}`,
            status: 'ok',
            detail: compactRec
              ? `${info?.family || '?'} / ${compactRec.trainable_lora ? 'LoRA-trainable' : 'inference'} / ${compactRec.total_gb} GB`
              : info?.family || undefined,
          });
          toolResult = {
            ok: true,
            repo_id: repoId,
            family: info?.family || '',
            variant: info?.variant || '',
            trainable_lora: Boolean(info?.trainable_lora),
            supports_refs: Boolean(info?.supports_refs),
            needs_companions: Boolean(info?.needs_companions),
            recommended_download: compactRec,
            files: Array.isArray(info?.files)
              ? info.files.slice(0, 12).map((f: any) => ({
                  filename: f.filename,
                  local_name: f.local_name,
                  size_bytes: f.size_bytes,
                  role: f.role,
                  fit: f.fit,
                  installed: Boolean(f.installed),
                }))
              : [],
          };
          break;
        }
        case 'download_model': {
          const repoId = String(action.args.repo_id || '').trim();
          let files = (Array.isArray(action.args.files) ? action.args.files : []) as HubDownloadFileSpec[];
          let cachedInfo = inspectedCache.get(repoId);
          if ((action.args.use_recommended === true || files.length === 0) && repoId) {
            if (!cachedInfo) {
              cachedInfo = await hub.inspectHf(hubUrl, hubKey, repoId, 'image', signal);
              inspectedCache.set(repoId, cachedInfo);
            }
            const recSpecs = buildFilesFromRecommended(cachedInfo);
            if (recSpecs.length > 0) {
              files = recSpecs;
            }
          } else if (files.length > 0 && cachedInfo) {
            const byName = new Map<string, any>();
            for (const f of Array.isArray(cachedInfo.files) ? cachedInfo.files : []) {
              byName.set(String(f.filename), f);
            }
            files = files.map((spec) => {
              const found = byName.get(String(spec.filename || ''));
              if (!found) return spec;
              return {
                ...spec,
                role: (spec.role || found.role || 'image') as HubDownloadFileSpec['role'],
                local_name: spec.local_name || found.local_name,
                size_bytes: spec.size_bytes || found.size_bytes,
              };
            });
          }
          if (files.length === 0) {
            patchStep(sEntry.id, { status: 'error', detail: 'No downloadable files found for repo.' });
            toolResult = { ok: false, error: 'No files specified and no recommended_download available for this repo.' };
            break;
          }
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
          latestHubState = await hub.getState(hubUrl, hubKey, signal);
          patchStep(sEntry.id, { status: 'ok', progress: 100, detail: doneMsg });
          toolResult = { ok: true, message: doneMsg, active_model: latestHubState.settings?.image_model || '' };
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
          patchStep(sEntry.id, {
            label: language === 'ru' ? `Компаньоны для ${model || 'активной модели'}` : 'Repair companions',
          });
          const res = await hub.repairCompanions(hubUrl, hubKey, model, signal);
          let detail = '';
          if (res?.started) {
            detail = await waitDownload(sEntry.id);
            latestHubState = await hub.getState(hubUrl, hubKey, signal);
          } else if (res?.already_complete) {
            detail = language === 'ru' ? 'Все компаньоны уже установлены' : 'Already complete';
          }
          patchStep(sEntry.id, { status: 'ok', progress: 100, detail: detail || undefined });
          toolResult = { ok: true, result: res, message: detail };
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
          patchStep(sEntry.id, {
            label: language === 'ru' ? 'Установка sd-server' : 'Installing sd-server',
            progress: 0,
          });
          const res = await hub.installEngine(hubUrl, hubKey, signal);
          const doneMsg = await waitAsyncInstall(sEntry.id, 'engine', res?.status);
          patchStep(sEntry.id, { status: 'ok', progress: 100, detail: doneMsg });
          toolResult = { ok: true, message: doneMsg, result: res };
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
          patchStep(sEntry.id, {
            label: language === 'ru' ? 'Установка тренера LoRA' : 'Installing LoRA trainer',
            progress: 0,
          });
          const res = await hub.installTrainer(hubUrl, hubKey, signal);
          const doneMsg = await waitAsyncInstall(sEntry.id, 'trainer', res?.status);
          patchStep(sEntry.id, { status: 'ok', progress: 100, detail: doneMsg });
          toolResult = { ok: true, message: doneMsg, result: res };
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
            const stageText = [
              finalJob?.stage || '',
              finalJob?.total_steps ? `${finalJob.step || 0}/${finalJob.total_steps}` : '',
            ]
              .filter(Boolean)
              .join(' - ');
            patchStep(sEntry.id, {
              label:
                language === 'ru'
                  ? `Обучение LoRA (${Math.round(finalJob?.progress || 0)}%)`
                  : `Training LoRA (${Math.round(finalJob?.progress || 0)}%)`,
              progress: Math.round(finalJob?.progress || 0),
              detail: stageText || undefined,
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
