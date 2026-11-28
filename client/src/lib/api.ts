/// <reference types="vite/client" />
const STORAGE_KEY = 'haven_api_base';

function normalizeBase(raw: string | null | undefined): string {
  const s = (raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

// Allow passing ?server=https://your-haven-server.ngrok-free.app once to bind a static GitHub Pages build!
let cachedBase: string | null = null;

export function getApiBase(): string {
  if (cachedBase !== null) return cachedBase;
  if (typeof window !== 'undefined') {
    try {
      const params = new URLSearchParams(window.location.search);
      const fromParam = params.get('server');
      if (fromParam && fromParam.trim()) {
        const clean = normalizeBase(fromParam);
        window.localStorage.setItem(STORAGE_KEY, clean);
        params.delete('server');
        const nextQuery = params.toString();
        const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
        window.history.replaceState({}, '', nextUrl);
        cachedBase = clean;
        return cachedBase;
      }
      const fromStorage = normalizeBase(window.localStorage.getItem(STORAGE_KEY));
      if (fromStorage) {
        cachedBase = fromStorage;
        return cachedBase;
      }
    } catch {
      // ignore storage restrictions
    }
  }
  const fromEnv = normalizeBase(import.meta.env.VITE_API_BASE_URL as string | undefined);
  cachedBase = fromEnv;
  return cachedBase;
}

export function setApiBase(rawUrl: string): string {
  const clean = normalizeBase(rawUrl);
  cachedBase = clean;
  if (typeof window !== 'undefined') {
    try {
      if (clean) window.localStorage.setItem(STORAGE_KEY, clean);
      else window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  return clean;
}

export function isRemoteBackend(): boolean {
  const base = getApiBase();
  if (!base) return false;
  if (typeof window === 'undefined') return true;
  try {
    return new URL(base).origin !== window.location.origin;
  } catch {
    return true;
  }
}

export function apiUrl(path: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const base = getApiBase();
  return base ? `${base}${cleanPath}` : cleanPath;
}

export function wsUrl(): string {
  const base = getApiBase();
  if (base) {
    try {
      const u = new URL(base);
      const proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${u.host}/ws`;
    } catch {
      // fallback
    }
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

export function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers || {});
  if (isRemoteBackend()) {
    // Prevents ngrok free-tier interstitial HTML from blocking cross-origin JSON API requests from GitHub Pages
    headers.set('ngrok-skip-browser-warning', 'true');
  }
  return fetch(apiUrl(path), {
    ...init,
    headers,
  });
}
