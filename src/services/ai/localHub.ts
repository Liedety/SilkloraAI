export function normalizeHubKey(raw?: string | null): string {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!clean) return '';
  if (clean.length === 12) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8)}`;
  }
  return clean;
}

export function normalizeHubBaseUrl(rawUrl: string): string {
  let url = (rawUrl || '').trim();
  if (!url) return 'http://192.168.1.55:8080/v1';

  if (!/^https?:\/\//i.test(url)) {
    url = `http://${url}`;
  }

  url = url.replace(/[?#].*$/, '').replace(/\/+$/, '');
  if (!/\/v1$/i.test(url)) {
    url = `${url}/v1`;
  }
  return url;
}

export function parseHubConnectString(raw: string): { baseUrl: string; key?: string } {
  const input = String(raw || '').trim();
  if (!input) {
    return { baseUrl: normalizeHubBaseUrl('') };
  }

  let extractedKey = '';
  let candidateUrl = input;

  try {
    const forParse = /^https?:\/\//i.test(input) ? input : `http://${input}`;
    const parsed = new URL(forParse);
    const paramKey = parsed.searchParams.get('key') || parsed.searchParams.get('token');
    if (paramKey) {
      extractedKey = normalizeHubKey(paramKey);
    }
    parsed.searchParams.delete('key');
    parsed.searchParams.delete('token');
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    candidateUrl = `${parsed.protocol}//${parsed.host}${cleanPath}`;
  } catch {
    const m = input.match(/[?&]key=([^&#]+)/i);
    if (m) {
      extractedKey = normalizeHubKey(decodeURIComponent(m[1]));
      candidateUrl = input.replace(/[?&]key=[^&#]*/gi, '').replace(/[?&]+$/, '');
    }
  }

  return {
    baseUrl: normalizeHubBaseUrl(candidateUrl),
    ...(extractedKey ? { key: extractedKey } : {}),
  };
}

export function localHubHeaders(
  localHubKey?: string | null,
  extra?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(extra || {}),
  };
  const key = normalizeHubKey(localHubKey);
  if (key) {
    headers['X-Silklora-Key'] = key;
    headers['Authorization'] = `Bearer ${key}`;
  }
  return headers;
}

export function withHubKey(url: string, localHubKey?: string | null): string {
  const cleanUrl = String(url || '').trim();
  const key = normalizeHubKey(localHubKey);
  if (!cleanUrl || !key) return cleanUrl;
  if (/^(data:|blob:)/i.test(cleanUrl)) return cleanUrl;
  try {
    const isAbsolute = /^https?:\/\//i.test(cleanUrl);
    const parsed = new URL(cleanUrl, 'http://localhost');
    parsed.searchParams.set('key', key);
    if (isAbsolute) {
      return parsed.toString();
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    const sep = cleanUrl.includes('?') ? '&' : '?';
    return `${cleanUrl}${sep}key=${encodeURIComponent(key)}`;
  }
}
