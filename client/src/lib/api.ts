/// <reference types="vite/client" />
const STORAGE_KEY = 'haven_api_base';
const ENV_SEEN_KEY = 'haven_api_env_seen';
const PIN_STORAGE_KEY = 'haven_access_pin';
const TOKEN_STORAGE_KEY = 'haven_session_token';
const INVITE_SESSION_KEY = 'haven_pending_invite_code';
const RESET_SESSION_KEY = 'haven_pending_password_reset';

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

// Allow passing ?server=https://your-haven-server... once to bind a static GitHub Pages build!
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
  // Reset cachedBase to null when clearing so getApiBase() immediately falls back to VITE_API_BASE_URL!
  cachedBase = clean ? clean : null;
  if (typeof window !== 'undefined') {
    try {
      if (clean) window.localStorage.setItem(STORAGE_KEY, clean);
      else window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  return getApiBase();
}

/**
 * Self-healing dynamic endpoint discovery: reads ./endpoint.json (published live by Haven's
 * macOS supervisor whenever a tunnel restarts or migrates to a permanent domain) with no-store caching!
 */
export async function discoverLiveEndpoint(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  try {
    const baseHref = window.location.pathname.endsWith('/')
      ? window.location.pathname
      : `${window.location.pathname.replace(/\/[^/]*$/, '')}/`;
    const res = await fetch(`${baseHref}endpoint.json?t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { apiBase?: string };
    const candidate = normalizeBase(data.apiBase);
    if (!candidate || !/^https?:\/\//i.test(candidate)) return null;
    if (candidate !== getApiBase()) {
      setApiBase(candidate);
    }
    return candidate;
  } catch {
    return null;
  }
}

let cachedPin: string | null = null;
let cachedToken: string | null = null;
let pinParamConsumed = false;

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === TOKEN_STORAGE_KEY || e.key === null) {
      cachedToken = typeof e.newValue === 'string' ? e.newValue.trim() : '';
    }
    if (e.key === PIN_STORAGE_KEY || e.key === null) {
      cachedPin = typeof e.newValue === 'string' ? e.newValue.trim() : '';
    }
  });
}

export function getSessionToken(): string {
  if (typeof window !== 'undefined') {
    try {
      const stored = (window.localStorage.getItem(TOKEN_STORAGE_KEY) || '').trim();
      cachedToken = stored;
      return stored;
    } catch {
      // fall back to in-memory cache when storage is restricted
    }
  }
  if (cachedToken !== null) return cachedToken;
  cachedToken = '';
  return cachedToken;
}

export function setSessionToken(token: string): string {
  const clean = (token || '').trim();
  cachedToken = clean;
  if (typeof window !== 'undefined') {
    try {
      if (clean) window.localStorage.setItem(TOKEN_STORAGE_KEY, clean);
      else window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  return clean;
}

export function getAccessPin(): string {
  if (typeof window !== 'undefined') {
    try {
      if (!pinParamConsumed) {
        pinParamConsumed = true;
        const params = new URLSearchParams(window.location.search);
        const fromParam = params.get('pin');
        if (fromParam && fromParam.trim()) {
          const clean = fromParam.trim();
          window.localStorage.setItem(PIN_STORAGE_KEY, clean);
          // Clear any stale tester session token when explicitly opening an owner ?pin= link!
          window.localStorage.removeItem(TOKEN_STORAGE_KEY);
          cachedToken = '';
          params.delete('pin');
          const nextQuery = params.toString();
          const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
          window.history.replaceState({}, '', nextUrl);
          cachedPin = clean;
          return cachedPin;
        }
      }
      const stored = (window.localStorage.getItem(PIN_STORAGE_KEY) || '').trim();
      cachedPin = stored;
      return stored;
    } catch {
      // fall back to in-memory cache when storage is restricted
    }
  }
  if (cachedPin !== null) return cachedPin;
  cachedPin = '';
  return cachedPin;
}

export function setAccessPin(pin: string): string {
  const clean = (pin || '').trim();
  cachedPin = clean;
  if (typeof window !== 'undefined') {
    try {
      if (clean) window.localStorage.setItem(PIN_STORAGE_KEY, clean);
      else window.localStorage.removeItem(PIN_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  return clean;
}

export function consumePendingInviteCode(): string {
  if (typeof window === 'undefined') return '';
  try {
    const params = new URLSearchParams(window.location.search);
    const fromParam = (params.get('invite') || '').trim();
    if (fromParam) {
      window.sessionStorage.setItem(INVITE_SESSION_KEY, fromParam);
      params.delete('invite');
      const nextQuery = params.toString();
      const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl);
      return fromParam;
    }
    return (window.sessionStorage.getItem(INVITE_SESSION_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function clearPendingInviteCode(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(INVITE_SESSION_KEY);
  } catch {
    // ignore
  }
}

export interface PendingPasswordReset {
  email: string;
  code: string;
}

export function consumePendingPasswordReset(): PendingPasswordReset | null {
  if (typeof window === 'undefined') return null;
  try {
    // Prefer hash fragment (#reset_code=...&reset_email=...) so codes never leak in server/CDN logs or Referer headers
    const rawHash = (window.location.hash || '').replace(/^#/, '');
    const hashParams = new URLSearchParams(rawHash);
    const queryParams = new URLSearchParams(window.location.search);

    const hashCode = (hashParams.get('reset_code') || '').trim();
    const hashEmail = (hashParams.get('reset_email') || '').trim();
    const queryCode = (queryParams.get('reset_code') || '').trim();
    const queryEmail = (queryParams.get('reset_email') || '').trim();

    const code = hashCode || queryCode;
    const email = hashEmail || queryEmail;

    if (code) {
      const payload: PendingPasswordReset = { email, code };
      window.sessionStorage.setItem(RESET_SESSION_KEY, JSON.stringify(payload));
      hashParams.delete('reset_code');
      hashParams.delete('reset_email');
      queryParams.delete('reset_code');
      queryParams.delete('reset_email');
      const nextQ = queryParams.toString();
      const nextH = hashParams.toString();
      const nextUrl = `${window.location.pathname}${nextQ ? `?${nextQ}` : ''}${nextH ? `#${nextH}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
      return payload;
    }

    const stored = window.sessionStorage.getItem(RESET_SESSION_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as Partial<PendingPasswordReset>;
      if (typeof parsed.code === 'string' && parsed.code.trim()) {
        return {
          email: typeof parsed.email === 'string' ? parsed.email.trim() : '',
          code: parsed.code.trim(),
        };
      }
    }
  } catch {
    // ignore storage restrictions
  }
  return null;
}

export function clearPendingPasswordReset(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(RESET_SESSION_KEY);
  } catch {
    // ignore
  }
}

export interface AuthCredentialSnapshot {
  token: string;
  pin: string;
}

export function getAuthCredentialSnapshot(): AuthCredentialSnapshot {
  return { token: getSessionToken(), pin: getAccessPin() };
}

export function clearSessionAuth(): void {
  setSessionToken('');
  setAccessPin('');
}

/**
 * Only clears stored credentials if they still match the credential snapshot that was rejected,
 * so an older tab or stale pre-rotation request can NEVER wipe a freshly rotated token/PIN!
 */
export function clearSessionAuthIfMatching(rejected: AuthCredentialSnapshot): boolean {
  const curToken = getSessionToken();
  const curPin = getAccessPin();
  if (curToken !== rejected.token || curPin !== rejected.pin) {
    return false;
  }
  clearSessionAuth();
  return true;
}

export function withPinParam(url: string): string {
  const token = getSessionToken();
  if (token) {
    return url.includes('?')
      ? `${url}&token=${encodeURIComponent(token)}`
      : `${url}?token=${encodeURIComponent(token)}`;
  }
  const pin = getAccessPin();
  if (!pin) return url;
  return url.includes('?') ? `${url}&pin=${encodeURIComponent(pin)}` : `${url}?pin=${encodeURIComponent(pin)}`;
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
  let url = '';
  if (base) {
    try {
      const u = new URL(base);
      const proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
      url = `${proto}//${u.host}/ws`;
    } catch {
      // fallback
    }
  }
  if (!url) {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    url = `${protocol}//${window.location.host}/ws`;
  }
  return withPinParam(url);
}

export function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers || {});
  const token = getSessionToken();
  if (token) {
    headers.set('X-Haven-Token', token);
  } else {
    const pin = getAccessPin();
    if (pin) {
      headers.set('X-Haven-Pin', pin);
    }
  }
  if (isRemoteBackend()) {
    headers.set('ngrok-skip-browser-warning', 'true');
  }
  return fetch(apiUrl(path), {
    ...init,
    headers,
  });
}
