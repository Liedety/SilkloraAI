import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export const APP_VERSION = '2.2.0-beta.1';
export const GITHUB_REPO = 'Liedety/SilkloraAI';
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases/latest`;

const UPDATE_CACHE_KEY = 'silklora_update_check_v1';
const UPDATE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
  content_type?: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseName: string;
  notes: string;
  publishedAt: string;
  apkUrl: string;
  apkName: string;
  apkSize: number;
  serverZipUrl: string;
  checkedAt: number;
  error?: string;
}

export interface UpdateDownloadProgress {
  stage: 'downloading' | 'installing' | 'permission_required' | 'error';
  percent: number | null;
  downloadedBytes: number;
  totalBytes: number;
  message?: string;
}

interface AppUpdaterPlugin {
  downloadAndInstall(options: {
    url: string;
    fileName?: string;
  }): Promise<{ status: 'installing' | 'permission_required' | 'error'; message?: string }>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (event: UpdateDownloadProgress) => void
  ): Promise<PluginListenerHandle>;
}

const AppUpdater = registerPlugin<AppUpdaterPlugin>('AppUpdater');

export function normalizeVersionTag(version: string): string {
  return String(version || '')
    .trim()
    .replace(/^v(?=\d)/i, '');
}

interface ParsedSemver {
  parts: number[];
  pre: string;
}

function parseSemver(raw: string): ParsedSemver {
  const clean = normalizeVersionTag(raw);
  const [mainPart, ...preParts] = clean.split('-');
  const parts = mainPart
    .split('.')
    .map((p) => {
      const m = p.match(/^\d+/);
      return m ? parseInt(m[0], 10) : 0;
    });
  while (parts.length < 3) parts.push(0);
  return {
    parts: parts.slice(0, 4),
    pre: preParts.join('-').trim().toLowerCase(),
  };
}

/**
 * Compares two version strings (e.g. "2.1.0" vs "v2.2.0").
 * Returns > 0 if a > b, < 0 if a < b, 0 if equal.
 */
function comparePrerelease(preA: string, preB: string): number {
  const partsA = preA.toLowerCase().split('.');
  const partsB = preB.toLowerCase().split('.');
  const n = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < n; i++) {
    if (i >= partsA.length) return -1;
    if (i >= partsB.length) return 1;
    const x = partsA[i];
    const y = partsB[i];
    if (x === y) continue;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      return Number(x) > Number(y) ? 1 : -1;
    }
    if (xNum !== yNum) {
      return xNum ? -1 : 1;
    }
    return x > y ? 1 : -1;
  }
  return 0;
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  const len = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < len; i++) {
    const va = pa.parts[i] || 0;
    const vb = pb.parts[i] || 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  if (pa.pre && pb.pre && pa.pre !== pb.pre) {
    return comparePrerelease(pa.pre, pb.pre);
  }
  return 0;
}

export function isNewerVersion(current: string, latest: string): boolean {
  const cleanLatest = normalizeVersionTag(latest);
  if (!cleanLatest || !/^\d/.test(cleanLatest)) return false;
  return compareSemver(cleanLatest, current) > 0;
}

export function selectReleaseAsset(
  assets: GitHubReleaseAsset[] | undefined | null,
  kind: 'apk' | 'server_zip'
): GitHubReleaseAsset | null {
  const list = Array.isArray(assets) ? assets : [];
  if (kind === 'apk') {
    return (
      list.find((a) => a.name.toLowerCase() === 'silklora-ai.apk') ||
      list.find((a) => a.name.toLowerCase().endsWith('.apk')) ||
      null
    );
  }
  return (
    list.find((a) => a.name.toLowerCase() === 'server.zip') ||
    list.find((a) => /server.*\.zip$/i.test(a.name)) ||
    null
  );
}

function defaultStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore
  }
  return null;
}

function readCachedResult(
  storage: Pick<Storage, 'getItem'> | null,
  currentVersion: string
): UpdateCheckResult | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(UPDATE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UpdateCheckResult;
    if (!parsed || typeof parsed !== 'object' || !parsed.checkedAt) return null;
    return {
      ...parsed,
      currentVersion,
      hasUpdate: isNewerVersion(currentVersion, parsed.latestVersion),
    };
  } catch {
    return null;
  }
}

export async function checkForAppUpdate(opts?: {
  force?: boolean;
  fetchImpl?: typeof fetch;
  currentVersion?: string;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}): Promise<UpdateCheckResult> {
  const currentVersion = opts?.currentVersion || APP_VERSION;
  const storage = opts?.storage !== undefined ? opts.storage : defaultStorage();
  const cached = readCachedResult(storage, currentVersion);

  if (!opts?.force && cached && Date.now() - cached.checkedAt < UPDATE_CACHE_TTL_MS) {
    return cached;
  }

  const fetchFn = opts?.fetchImpl || globalThis.fetch;
  if (!fetchFn) {
    return (
      cached || {
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        releaseUrl: GITHUB_RELEASES_PAGE,
        releaseName: '',
        notes: '',
        publishedAt: '',
        apkUrl: '',
        apkName: 'silklora-ai.apk',
        apkSize: 0,
        serverZipUrl: '',
        checkedAt: Date.now(),
        error: 'fetch_unavailable',
      }
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetchFn(GITHUB_RELEASES_API, {
      headers: {
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    const rawTag = String(data?.tag_name || data?.name || currentVersion);
    const latestVersion = normalizeVersionTag(rawTag) || currentVersion;
    const assets: GitHubReleaseAsset[] = Array.isArray(data?.assets) ? data.assets : [];
    const apkAsset = selectReleaseAsset(assets, 'apk');
    const serverAsset = selectReleaseAsset(assets, 'server_zip');

    const result: UpdateCheckResult = {
      currentVersion,
      latestVersion,
      hasUpdate: isNewerVersion(currentVersion, latestVersion),
      releaseUrl: String(data?.html_url || GITHUB_RELEASES_PAGE),
      releaseName: String(data?.name || rawTag || latestVersion),
      notes: String(data?.body || '').trim(),
      publishedAt: String(data?.published_at || ''),
      apkUrl: apkAsset?.browser_download_url || '',
      apkName: apkAsset?.name || 'silklora-ai.apk',
      apkSize: Number(apkAsset?.size || 0),
      serverZipUrl: serverAsset?.browser_download_url || '',
      checkedAt: Date.now(),
    };

    if (storage) {
      try {
        storage.setItem(UPDATE_CACHE_KEY, JSON.stringify(result));
      } catch {
        // ignore quota errors
      }
    }
    return result;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Update check failed';
    if (cached && !opts?.force) {
      return cached;
    }
    return {
      currentVersion,
      latestVersion: cached?.latestVersion || currentVersion,
      hasUpdate: cached ? isNewerVersion(currentVersion, cached.latestVersion) : false,
      releaseUrl: cached?.releaseUrl || GITHUB_RELEASES_PAGE,
      releaseName: cached?.releaseName || '',
      notes: cached?.notes || '',
      publishedAt: cached?.publishedAt || '',
      apkUrl: cached?.apkUrl || '',
      apkName: cached?.apkName || 'silklora-ai.apk',
      apkSize: cached?.apkSize || 0,
      serverZipUrl: cached?.serverZipUrl || '',
      checkedAt: Date.now(),
      error: message,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function isNativeAndroidUpdaterAvailable(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export async function downloadAndInstallUpdate(
  apkUrl: string,
  fileName = 'silklora-ai.apk',
  onProgress?: (progress: UpdateDownloadProgress) => void
): Promise<{ status: 'installing' | 'permission_required' | 'browser_download' | 'error'; message?: string }> {
  if (!apkUrl) {
    return { status: 'error', message: 'Missing APK download URL' };
  }

  if (!isNativeAndroidUpdaterAvailable()) {
    if (typeof window !== 'undefined') {
      window.open(apkUrl, '_blank', 'noopener,noreferrer');
    }
    return { status: 'browser_download' };
  }

  let listener: PluginListenerHandle | null = null;
  try {
    if (onProgress) {
      listener = await AppUpdater.addListener('downloadProgress', (ev) => {
        onProgress(ev);
      });
    }
    const res = await AppUpdater.downloadAndInstall({ url: apkUrl, fileName });
    return res;
  } catch (err: unknown) {
    return {
      status: 'error',
      message: err instanceof Error ? err.message : 'Native update failed',
    };
  } finally {
    if (listener) {
      try {
        await listener.remove();
      } catch {
        // ignore
      }
    }
  }
}
