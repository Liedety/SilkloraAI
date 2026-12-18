import { localHubRootUrl } from './config.ts';
import { localHubHeaders } from './localHub.ts';

export interface HubAdminDiskInfo {
  total_bytes: number;
  free_bytes: number;
  reserve_bytes: number;
}

export interface HubAdminDownloadTask {
  repo_id: string;
  status: string;
  files: string[];
  current: string;
  index: number;
  count: number;
  total_bytes: number;
  downloaded_bytes: number;
  percent: number;
  speed_bps: number;
  eta_sec?: number | null;
  error?: string | null;
}

export interface HubAdminState {
  allow_remote_image_admin: boolean;
  lan_auth_enabled: boolean;
  hardware: {
    gpu?: {
      has_gpu?: boolean;
      name?: string;
      kind?: string;
      vendor?: string;
      vram_total?: number;
      vram_free?: number;
      integrated?: boolean;
    };
    ram?: {
      total?: number;
      available?: number;
    };
    disk: HubAdminDiskInfo;
  };
  image_engine?: {
    preferred_backend?: string;
    sdcpp?: {
      installed?: boolean;
      tag?: string;
      backend?: string;
      installing?: boolean;
      install?: { status?: string; progress?: number; message?: string; error?: string };
    };
    is_busy?: boolean;
  };
  lora_trainer?: {
    installed?: boolean;
    gpu_ok?: boolean;
    vram_gb?: number;
    warning?: string;
    install?: { status?: string; progress?: number; message?: string; error?: string };
    job?: {
      status?: string;
      stage?: string;
      progress?: number;
      step?: number;
      total_steps?: number;
      output_file?: string;
      error?: string;
    };
  };
  coordinator?: { mode?: string };
  download?: HubAdminDownloadTask | null;
  settings: {
    image_backend?: string;
    image_model?: string;
    image_vae?: string;
    image_clip_l?: string;
    image_clip_g?: string;
    image_t5xxl?: string;
    image_llm_encoder?: string;
    image_steps?: number;
    image_cfg?: number;
    image_width?: number;
    image_height?: number;
    image_sampler?: string;
    image_quality?: string;
    image_low_vram?: string;
  };
  library: {
    models?: Array<{
      filename: string;
      family?: string;
      variant?: string;
      format?: string;
      weight_role?: string;
      ready_to_run?: boolean;
      supports_refs?: boolean;
      missing_companions?: string[];
      size_bytes?: number;
      is_active?: boolean;
    }>;
    aux?: Array<{ filename: string; role?: string; size_bytes?: number }>;
    loras?: Array<{
      filename: string;
      stem?: string;
      base_arch?: string;
      trigger_word?: string;
      is_full_model?: boolean;
      size_bytes?: number;
    }>;
  };
}

export interface HubDownloadFileSpec {
  filename: string;
  role: 'image' | 'vae' | 'clip_l' | 'clip_g' | 't5xxl' | 'llm_encoder' | 'image_aux' | 'lora';
  local_name?: string;
  size_bytes?: number;
  repo_id?: string;
  url?: string;
  aux_role?: string;
  trigger_word?: string;
  family?: string;
  supports_refs?: boolean;
}

async function readErrorMessage(res: Response): Promise<string> {
  const txt = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(txt);
    if (parsed?.error?.message) return String(parsed.error.message);
    if (parsed?.detail) return String(parsed.detail);
  } catch {
    // ignore
  }
  return txt || `HTTP ${res.status}`;
}

export async function fetchHubAdminState(
  localHubUrl?: string,
  localHubKey?: string,
  signal?: AbortSignal
): Promise<HubAdminState> {
  const root = localHubRootUrl(localHubUrl);
  const res = await fetch(`${root}/v1/images/admin/state`, {
    headers: localHubHeaders(localHubKey),
    signal,
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return res.json();
}

export async function searchHubHfModels(
  localHubUrl: string | undefined,
  localHubKey: string | undefined,
  query: string,
  kind: 'image' | 'lora' | 'image_aux' = 'image',
  signal?: AbortSignal
): Promise<any[]> {
  const root = localHubRootUrl(localHubUrl);
  const qs = new URLSearchParams({ q: query, kind });
  const res = await fetch(`${root}/v1/images/admin/hf/search?${qs.toString()}`, {
    headers: localHubHeaders(localHubKey),
    signal,
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  const data = await res.json();
  return Array.isArray(data?.results) ? data.results : [];
}

export async function inspectHubHfRepo(
  localHubUrl: string | undefined,
  localHubKey: string | undefined,
  repoId: string,
  kind: 'image' | 'lora' | 'image_aux' = 'image',
  signal?: AbortSignal
): Promise<any> {
  const root = localHubRootUrl(localHubUrl);
  const res = await fetch(`${root}/v1/images/admin/hf/inspect`, {
    method: 'POST',
    headers: localHubHeaders(localHubKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ repo_id: repoId, kind }),
    signal,
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return res.json();
}

export async function startHubImageDownload(
  localHubUrl: string | undefined,
  localHubKey: string | undefined,
  payload: { repo_id: string; files: HubDownloadFileSpec[]; load_after?: boolean },
  signal?: AbortSignal
): Promise<{ ok: boolean; files: string[] }> {
  const root = localHubRootUrl(localHubUrl);
  const res = await fetch(`${root}/v1/images/admin/downloads`, {
    method: 'POST',
    headers: localHubHeaders(localHubKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return res.json();
}

export async function cancelHubImageDownload(
  localHubUrl?: string,
  localHubKey?: string
): Promise<void> {
  const root = localHubRootUrl(localHubUrl);
  await fetch(`${root}/v1/images/admin/downloads/cancel`, {
    method: 'POST',
    headers: localHubHeaders(localHubKey),
  }).catch(() => {});
}

export async function repairHubCompanions(
  localHubUrl: string | undefined,
  localHubKey: string | undefined,
  model?: string,
  signal?: AbortSignal
): Promise<any> {
  const root = localHubRootUrl(localHubUrl);
  const res = await fetch(`${root}/v1/images/repair-companions`, {
    method: 'POST',
    headers: localHubHeaders(localHubKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(model ? { model } : {}),
    signal,
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return res.json();
}

export async function updateHubImageSettings(
  localHubUrl: string | undefined,
  localHubKey: string | undefined,
  patch: Record<string, unknown>,
  signal?: AbortSignal
): Promise<any> {
  const root = localHubRootUrl(localHubUrl);
  const res = await fetch(`${root}/v1/images/select`, {
    method: 'POST',
    headers: localHubHeaders(localHubKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(patch),
    signal,
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return res.json();
}

export async function installHubImageEngine(
  localHubUrl?: string,
  localHubKey?: string,
  signal?: AbortSignal
): Promise<any> {
  const root = localHubRootUrl(localHubUrl);
  const res = await fetch(`${root}/v1/images/admin/engine/install`, {
    method: 'POST',
    headers: localHubHeaders(localHubKey),
    signal,
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return res.json();
}

export async function installHubLoraTrainer(
  localHubUrl?: string,
  localHubKey?: string,
  signal?: AbortSignal
): Promise<any> {
  const root = localHubRootUrl(localHubUrl);
  const res = await fetch(`${root}/v1/images/admin/lora/install`, {
    method: 'POST',
    headers: localHubHeaders(localHubKey),
    signal,
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return res.json();
}

export async function moveHubFileToLora(
  localHubUrl: string | undefined,
  localHubKey: string | undefined,
  filename: string,
  signal?: AbortSignal
): Promise<any> {
  const root = localHubRootUrl(localHubUrl);
  const res = await fetch(`${root}/v1/images/move-lora`, {
    method: 'POST',
    headers: localHubHeaders(localHubKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ filename }),
    signal,
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return res.json();
}

export async function moveHubFileToImage(
  localHubUrl: string | undefined,
  localHubKey: string | undefined,
  filename: string,
  signal?: AbortSignal
): Promise<any> {
  const root = localHubRootUrl(localHubUrl);
  const res = await fetch(`${root}/v1/images/move-to-image`, {
    method: 'POST',
    headers: localHubHeaders(localHubKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ filename }),
    signal,
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return res.json();
}

export async function deleteHubImageFile(
  localHubUrl: string | undefined,
  localHubKey: string | undefined,
  kind: 'model' | 'aux' | 'lora',
  filename: string,
  signal?: AbortSignal
): Promise<any> {
  const root = localHubRootUrl(localHubUrl);
  const seg = kind === 'model' ? 'models' : kind === 'aux' ? 'aux' : 'loras';
  const res = await fetch(`${root}/v1/images/admin/${seg}/${encodeURIComponent(filename)}`, {
    method: 'DELETE',
    headers: localHubHeaders(localHubKey),
    signal,
  });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return res.json();
}
