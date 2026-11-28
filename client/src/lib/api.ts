/// <reference types="vite/client" />
const STORAGE_KEY = 'haven_api_base';
const ENV_SEEN_KEY = 'haven_api_env_seen';

function normalizeBase(raw: string | null | undefined): string {
  const s = (raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

function isEphemeralTunnel(url: string): boolean {
  return /\.(trycloudflare\.com|ngrok-free\.app|ngrok\.io|loca\.lt)$/i.test(
    (() => {
      try {
        return new URL(url).hostname;
      } catch {
        return url;
      }
    })()
  );
}

export function getEnvApiBase(): string {
  return normalizeBase(import.meta.env.VITE_API_BASE_URL as string | undefined);
}

// Allow passing ?server=https://your-haven-server.trycloudflare.com once to bind a static GitHub Pages build!
let cachedBase: string | null = null;

export function getApiBase(): string {
  if (cachedBase !== null) return cachedBase;
  const fromEnv = getEnvApiBase();
  if (typeof window !== 'undefined') {
    try {
      const params = new URLSearchParams(window.location.search);
      const fromParam = params.get('server');
      if (fromParam && fromParam.trim()) {
        const clean = normalizeBase(fromParam);
        window.localStorage.setItem(STORAGE_KEY, clean);
        if (fromEnv) window.localStorage.setItem(ENV_SEEN_KEY, fromEnv);
        params.delete('server');
        const nextQuery = params.toString();
        const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
        window.history.replaceState({}, '', nextUrl);
        cachedBase = clean;
        return cachedBase;
      }
      const fromStorage = normalizeBase(window.localStorage.getItem(STORAGE_KEY));
      const lastSeenEnv = normalizeBase(window.localStorage.getItem(ENV_SEEN_KEY));
      if (fromEnv && fromStorage && fromStorage !== fromEnv && (isEphemeralTunnel(fromStorage) || fromStorage === lastSeenEnv)) {
        // Auto-upgrade stale ephemeral tunnel URLs whenever a fresh deployment ships a new built-in URL!
        window.localStorage.removeItem(STORAGE_KEY);
        window.localStorage.setItem(ENV_SEEN_KEY, fromEnv);
        cachedBase = fromEnv;
        return cachedBase;
      }
      if (fromEnv && lastSeenEnv !== fromEnv) {
        window.localStorage.setItem(ENV_SEEN_KEY, fromEnv);
      }
      if (fromStorage) {
        cachedBase = fromStorage;
        return cachedBase;
      }
    } catch {
      // ignore storage restrictions
    }
  }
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
