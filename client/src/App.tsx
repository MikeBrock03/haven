import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Lock,
  AppWindow,
  Menu,
  Mic,
  MicOff,
  MessageSquarePlus,
} from 'lucide-react';
import type {
  ActivityItem,
  BrainSnapshot,
  BrowserFrame,
  ChatMessage,
  ConnectPromptCard,
  ConnectorId,
  ConnectorsSnapshot,
  EngineConfigClient,
  FeedbackItem,
  GoalArea,
  GuideSection,
  HavenIdea,
  IntegrationReadiness,
  MemoryCategory,
  MemoryItem,
  PrivacyAuditEntry,
  UserProfile,
  VaultEntryMeta,
  VMState,
  WorkspaceAccountSummary,
} from './types';
import { HavenAvatar } from './components/HavenAvatar';
import { MessageBubble } from './components/MessageCards';
import { BrowserModal, type InteractiveConnectSession } from './components/BrowserModal';
import { HavenHubView, type HavenHubTab } from './components/HavenHubView';
import { GoalsView } from './components/GoalsView';
import { IdeasView } from './components/IdeasView';
import {
  ConnectedAppsView,
  SavedLoginsView,
  PrivacyAccountView,
  type AuthedJsonFetch,
} from './components/WorkspaceViews';
import { BrainInspectorModal } from './components/BrainInspectorModal';
import { NavMenuDrawer, type NavDestination } from './components/NavMenuDrawer';
import { OnboardingFlow } from './components/OnboardingFlow';
import { FeedbackModal } from './components/FeedbackModal';
import {
  countSavedBanksInVault,
  RealConnectModal,
  type InteractiveBankTarget,
  type RealConnectMode,
} from './components/RealConnectModal';
import {
  apiFetch,
  clearPendingInviteCode,
  clearPendingPasswordReset,
  clearSessionAuth,
  clearSessionAuthIfMatching,
  consumePendingInviteCode,
  consumePendingPasswordReset,
  discoverLiveEndpoint,
  getAccessPin,
  type PendingPasswordReset,
  getApiBase,
  getAuthCredentialSnapshot,
  getEnvApiBase,
  getSessionToken,
  setAccessPin,
  setApiBase,
  setSessionToken,
  wsUrl,
  type AuthCredentialSnapshot,
} from './lib/api';

const DEFAULT_STARTERS = [
  {
    emoji: '⏰',
    label: 'Set a reminder',
    text: 'Remind me to call Mom this Sunday at 3pm',
  },
  {
    emoji: '📰',
    label: 'Top headlines',
    text: 'What are the top headlines on NPR right now?',
  },
  {
    emoji: '💊',
    label: 'Insurance terms',
    text: 'Can you explain in simple words what a deductible vs copay is on health insurance?',
  },
  {
    emoji: '✍️',
    label: 'Draft a text',
    text: 'Help me write a warm thank-you text to my neighbor for bringing over soup',
  },
];

type MainView = 'chat' | 'haven' | 'goals' | 'ideas' | 'apps' | 'logins' | 'privacy';

const PENDING_CONNECT_PROMPT_STORAGE_KEY = 'haven_pending_connect_prompt';
const PENDING_CONNECT_PROMPT_TTL_MS = 15 * 60_000;

function writeStoredPendingConnectPrompt(id: string, connectorId: ConnectorId): void {
  const payload = JSON.stringify({ id, connectorId, ts: Date.now() });
  try {
    window.sessionStorage.setItem(PENDING_CONNECT_PROMPT_STORAGE_KEY, payload);
  } catch {
    // ignore storage restrictions
  }
  try {
    window.localStorage.setItem(PENDING_CONNECT_PROMPT_STORAGE_KEY, payload);
  } catch {
    // ignore storage restrictions
  }
}

function readStoredPendingConnectPrompt(allowedConnectors: ConnectorId[]): string | null {
  const parseStored = (raw: string | null): string | null => {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { id?: unknown; connectorId?: unknown; ts?: unknown };
      if (
        typeof parsed?.id === 'string' &&
        parsed.id &&
        typeof parsed.connectorId === 'string' &&
        allowedConnectors.includes(parsed.connectorId as ConnectorId) &&
        typeof parsed.ts === 'number' &&
        Date.now() - parsed.ts < PENDING_CONNECT_PROMPT_TTL_MS
      ) {
        return parsed.id;
      }
    } catch {
      // Ignore legacy/untyped raw IDs so a stale entry from another connector can never hijack this flow
    }
    return null;
  };
  try {
    const rawSession = window.sessionStorage.getItem(PENDING_CONNECT_PROMPT_STORAGE_KEY);
    if (rawSession) return parseStored(rawSession);
  } catch {
    // ignore
  }
  try {
    return parseStored(window.localStorage.getItem(PENDING_CONNECT_PROMPT_STORAGE_KEY));
  } catch {
    return null;
  }
}

function clearStoredPendingConnectPrompt(): void {
  try {
    window.sessionStorage.removeItem(PENDING_CONNECT_PROMPT_STORAGE_KEY);
  } catch {
    // ignore
  }
  try {
    window.localStorage.removeItem(PENDING_CONNECT_PROMPT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

function pushServerKeyMatches(
  existingKey: ArrayBuffer | null | undefined,
  expected: Uint8Array
): boolean {
  if (!existingKey) return false;
  const actual = new Uint8Array(existingKey);
  if (actual.length !== expected.length) return false;
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== expected[i]) return false;
  }
  return true;
}

function playGentleChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.32);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.34);
  } catch {
    // ignore autoplay restriction
  }
}

export default function App() {
  const [activeView, setActiveView] = useState<MainView>('chat');
  const [unreadProactive, setUnreadProactive] = useState(false);
  const [toast, setToast] = useState<{ title: string; body: string } | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [memory, setMemory] = useState<MemoryItem[]>([]);
  const [ideas, setIdeas] = useState<HavenIdea[]>([]);
  const [ideasLoading, setIdeasLoading] = useState(false);
  const [ideasError, setIdeasError] = useState<string | null>(null);
  const [ideasInvalidationSeq, setIdeasInvalidationSeq] = useState(0);
  const [bootstrapped, setBootstrapped] = useState(false);
  const [profile, setProfile] = useState<UserProfile>({
    userName: '',
    assistantName: 'Haven',
    avatarStyle: 'doorway',
    textSize: 'normal',
    onboardingCompleted: false,
  });
  const [connectors, setConnectors] = useState<ConnectorsSnapshot>({
    connectors: [],
    nudgedKeys: [],
  });
  const [integrations, setIntegrations] = useState<IntegrationReadiness>({
    googleConfigured: false,
    plaidConfigured: false,
    plaidEnv: 'sandbox',
    lanUrls: [],
    publicUrl: null,
  });
  const [vapidPublicKey, setVapidPublicKey] = useState('');
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [vm, setVm] = useState<VMState>({
    vmId: null,
    status: 'sleeping',
    region: 'local-isolated',
    isolationType: 'Private browser session',
    bootedAt: null,
    idleSecondsRemaining: null,
    currentUrl: null,
    currentTitle: null,
    activeDomains: [],
    memoryWipedCount: 0,
    lastFrame: null,
  });
  const [vault, setVault] = useState<VaultEntryMeta[]>([]);
  const [audit, setAudit] = useState<PrivacyAuditEntry[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [havenTab, setHavenTab] = useState<HavenHubTab>('settings');
  const [focusMemoryId, setFocusMemoryId] = useState<string | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [config, setConfig] = useState<EngineConfigClient>({
    provider: 'local_ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    apiKey: '',
    availableModels: [],
    requireApprovalForPayments: true,
    redactPiiBeforeModel: true,
    strictDomainPinning: true,
    autoShredIdleSec: 300,
  });

  const [input, setInput] = useState('');
  const [waitingReply, setWaitingReply] = useState(false);
  const [activityStatus, setActivityStatus] = useState<{ active: boolean; text: string }>({
    active: false,
    text: '',
  });
  const [listening, setListening] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [browserModalOpen, setBrowserModalOpen] = useState(false);
  const [modalFrame, setModalFrame] = useState<BrowserFrame | null>(null);
  const [interactiveConnectSession, setInteractiveConnectSession] = useState<InteractiveConnectSession | null>(null);
  const [connectModalMode, setConnectModalMode] = useState<RealConnectMode | null>(null);
  const [pendingConnectPrompt, setPendingConnectPrompt] = useState<ConnectPromptCard | null>(null);
  const [serverOffline, setServerOffline] = useState(false);
  const [pendingPasswordReset, setPendingPasswordReset] = useState<PendingPasswordReset | null>(() =>
    consumePendingPasswordReset()
  );
  const [pinRequired, setPinRequired] = useState(
    () =>
      Boolean(pendingPasswordReset) ||
      (typeof window !== 'undefined' &&
        !/^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname) &&
        !getSessionToken() &&
        !getAccessPin())
  );
  const [signInPromptOpen, setSignInPromptOpen] = useState(() => Boolean(pendingPasswordReset));
  const [regInvite, setRegInvite] = useState(() => consumePendingInviteCode());
  const [pinError, setPinError] = useState<string | null>(null);
  const [account, setAccount] = useState<WorkspaceAccountSummary | null>(null);
  const [serverAccessPin, setServerAccessPin] = useState('');
  const [testers, setTesters] = useState<WorkspaceAccountSummary[]>([]);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackItems, setFeedbackItems] = useState<FeedbackItem[]>([]);
  const [brainOpen, setBrainOpen] = useState(false);
  const [brainInitialPath, setBrainInitialPath] = useState<string | null>(null);
  const [brainSnapshot, setBrainSnapshot] = useState<BrainSnapshot | null>(null);
  const [brainLoading, setBrainLoading] = useState(false);
  const [brainError, setBrainError] = useState<string | null>(null);
  const [, setServerUrlInput] = useState(() => getApiBase());
  const [bootstrapTick, setBootstrapTick] = useState(0);

  const activeViewRef = useRef<MainView>(activeView);
  activeViewRef.current = activeView;
  const memoryRef = useRef<MemoryItem[]>(memory);
  memoryRef.current = memory;
  const vaultRef = useRef<VaultEntryMeta[]>(vault);
  vaultRef.current = vault;
  const connectorsRef = useRef<ConnectorsSnapshot>(connectors);
  connectorsRef.current = connectors;
  const profileRef = useRef<UserProfile>(profile);
  profileRef.current = profile;
  const pinRequiredRef = useRef<boolean>(pinRequired);
  pinRequiredRef.current = pinRequired;
  const pendingPasswordResetRef = useRef<PendingPasswordReset | null>(pendingPasswordReset);
  pendingPasswordResetRef.current = pendingPasswordReset;
  const waitingReplyRef = useRef<boolean>(waitingReply);
  waitingReplyRef.current = waitingReply;
  const assistantNameRef = useRef<string>(profile.assistantName || 'Haven');
  assistantNameRef.current = profile.assistantName || 'Haven';
  const bottomRef = useRef<HTMLDivElement>(null);
  const chatScrollRef = useRef<HTMLElement>(null);
  const chatInputRef = useRef<HTMLInputElement>(null);
  const chatFocusTimerRef = useRef<number | null>(null);
  const messageRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const msgJumpScrollTimerRef = useRef<number | null>(null);
  const msgJumpGuardTimerRef = useRef<number | null>(null);
  const msgHighlightTimerRef = useRef<number | null>(null);
  const jumpingToMsgRef = useRef(false);
  const speechRef = useRef<BrowserSpeechRecognition | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const sessionEpochRef = useRef(0);
  const inFlightCardIdsRef = useRef<Set<string>>(new Set());
  const retryableConnectedPromptIdsRef = useRef<Set<string>>(new Set());
  const closingBrowserModalRef = useRef(false);
  const resolveConnectRef = useRef<
    ((promptId: string, decision: 'allow' | 'dismiss') => Promise<{ ok: boolean; stale?: boolean; error?: string }>) | null
  >(null);
  const brainEpochRef = useRef(0);
  const brainFetchSeqRef = useRef(0);
  const profileSaveSeqRef = useRef(0);
  const profileSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const profileSavesInFlightRef = useRef(0);
  const locationClearEpochRef = useRef(0);
  const latestWsProfileRef = useRef<UserProfile | null>(null);
  const ideasFetchSeqRef = useRef(0);
  const activeWsRef = useRef<WebSocket | null>(null);
  const wsReconnectTimerRef = useRef<number | null>(null);
  const prevAccountIdRef = useRef<string | null>(null);
  const plaidOauthHandledRef = useRef(false);
  const syncedPushKeyRef = useRef<string>('');

  const setPinLocked = useCallback((locked: boolean) => {
    pinRequiredRef.current = locked;
    setPinRequired(locked);
  }, []);

  const closeActiveWs = useCallback(() => {
    if (wsReconnectTimerRef.current) {
      window.clearTimeout(wsReconnectTimerRef.current);
      wsReconnectTimerRef.current = null;
    }
    const sock = activeWsRef.current;
    activeWsRef.current = null;
    if (sock) {
      try {
        sock.onclose = null;
        sock.onmessage = null;
        sock.close();
      } catch {
        // ignore
      }
    }
  }, []);

  const clearIdeasUiState = useCallback((opts?: { retriggerIfActive?: boolean }) => {
    ideasFetchSeqRef.current += 1;
    setIdeas([]);
    setIdeasLoading(false);
    setIdeasError(null);
    if (opts?.retriggerIfActive !== false) {
      setIdeasInvalidationSeq((n) => n + 1);
    }
  }, []);

  const resetBrainState = useCallback(() => {
    brainEpochRef.current += 1;
    brainFetchSeqRef.current += 1;
    setBrainOpen(false);
    setBrainSnapshot(null);
    setBrainInitialPath(null);
    setBrainError(null);
    setBrainLoading(false);
    clearIdeasUiState({ retriggerIfActive: false });
  }, [clearIdeasUiState]);

  /**
   * Atomically clears all workspace-scoped React state on sign-out, 401/429 lockout, or account switch
   * so one user's private messages, memories, vault metadata, or activity can NEVER flash into another account.
   */
  const clearWorkspaceSessionState = useCallback(
    (opts?: {
      keepTextSize?: 'normal' | 'large';
      nextAccount?: WorkspaceAccountSummary | null;
      nextUserName?: string;
    }) => {
      inFlightCardIdsRef.current.clear();
      retryableConnectedPromptIdsRef.current.clear();
      profileSaveSeqRef.current += 1;
      profileSaveChainRef.current = Promise.resolve();
      profileSavesInFlightRef.current = 0;
      locationClearEpochRef.current += 1;
      latestWsProfileRef.current = null;
      syncedPushKeyRef.current = '';
      setNotificationsEnabled(false);
      setMenuOpen(false);
      setActiveView('chat');
      setHavenTab('settings');
      jumpingToMsgRef.current = false;
      if (msgJumpScrollTimerRef.current) {
        window.clearTimeout(msgJumpScrollTimerRef.current);
        msgJumpScrollTimerRef.current = null;
      }
      if (msgJumpGuardTimerRef.current) {
        window.clearTimeout(msgJumpGuardTimerRef.current);
        msgJumpGuardTimerRef.current = null;
      }
      if (msgHighlightTimerRef.current) {
        window.clearTimeout(msgHighlightTimerRef.current);
        msgHighlightTimerRef.current = null;
      }
      if (chatFocusTimerRef.current) {
        window.clearTimeout(chatFocusTimerRef.current);
        chatFocusTimerRef.current = null;
      }
      setFocusMemoryId(null);
      setHighlightedMsgId(null);
      setUnreadProactive(false);
      setModalFrame(null);
      setBrowserModalOpen(false);
      setInteractiveConnectSession(null);
      setWaitingReply(false);
      setActivityStatus({ active: false, text: '' });
      setPendingConnectPrompt(null);
      setConnectModalMode(null);
      setVm({
        vmId: null,
        status: 'sleeping',
        region: 'local-isolated',
        isolationType: 'Private browser session',
        bootedAt: null,
        idleSecondsRemaining: null,
        currentUrl: null,
        currentTitle: null,
        activeDomains: [],
        memoryWipedCount: 0,
        lastFrame: null,
      });
      clearStoredPendingConnectPrompt();
      setAccount(opts?.nextAccount ?? null);
      setProfile({
        userName: opts?.nextUserName || '',
        assistantName: 'Haven',
        avatarStyle: 'doorway',
        textSize: opts?.keepTextSize || 'normal',
        onboardingCompleted: false,
      });
      setMessages([]);
      setVault([]);
      setMemory([]);
      resetBrainState();
      setAudit([]);
      setActivity([]);
      setConnectors({ connectors: [], nudgedKeys: [] });
      setIntegrations((prev) => ({
        ...prev,
        lanUrls: [],
        hasGoogleOAuthTokens: false,
        hasPlaidItems: false,
      }));
      setConfig({
        provider: 'local_ollama',
        baseUrl: '',
        model: '',
        apiKey: '',
        hasApiKey: false,
        availableModels: [],
        requireApprovalForPayments: true,
        redactPiiBeforeModel: true,
        strictDomainPinning: true,
        autoShredIdleSec: 300,
      });
      setInput('');
      try {
        speechRef.current?.stop();
      } catch {
        // ignore
      }
      setListening(false);
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      setToast(null);
      setServerAccessPin('');
      setTesters([]);
      setFeedbackItems([]);
      setFeedbackOpen(false);
    },
    [resetBrainState]
  );

  const handleClearInitialPasswordReset = useCallback(() => {
    if (!pendingPasswordResetRef.current) return;
    clearPendingPasswordReset();
    pendingPasswordResetRef.current = null;
    setPendingPasswordReset(null);
  }, []);

  const unsubscribeBrowserPushBestEffort = useCallback(async () => {
    try {
      if ('serviceWorker' in navigator && 'PushManager' in window) {
        const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
        const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
        if (sub) {
          let abortTimer: number | undefined;
          try {
            await Promise.race([
              apiFetch('/api/push/unsubscribe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ endpoint: sub.endpoint }),
              }).catch(() => {}),
              new Promise<void>((r) => {
                abortTimer = window.setTimeout(r, 2000);
              }),
            ]);
          } finally {
            if (abortTimer) window.clearTimeout(abortTimer);
          }
          await sub.unsubscribe().catch(() => {});
        }
      }
    } catch {
      // non-fatal
    }
  }, []);

  // Also catch #reset_code=... pasted into an already-open Haven tab (hash-only navigation does not reload)
  useEffect(() => {
    const onHashChange = () => {
      // Only react when window.location.hash itself contains reset_code= (never re-read stale sessionStorage!)
      if (!/[#&]reset_code=/i.test(window.location.hash || '')) return;
      const next = consumePendingPasswordReset();
      if (!next) return;
      const priorCreds = getAuthCredentialSnapshot();
      void (async () => {
        await unsubscribeBrowserPushBestEffort();
        clearSessionAuthIfMatching(priorCreds);
        sessionEpochRef.current += 1;
        closeActiveWs();
        clearWorkspaceSessionState();
        pendingPasswordResetRef.current = next;
        setPendingPasswordReset(next);
        setPinError(null);
        setSignInPromptOpen(true);
        setPinLocked(true);
      })();
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [clearWorkspaceSessionState, closeActiveWs, setPinLocked, unsubscribeBrowserPushBestEffort]);

  const handleSessionExpired = useCallback(
    (notice = 'Your session expired — please sign in again.', failedCreds?: AuthCredentialSnapshot) => {
      if (failedCreds) {
        const cur = getAuthCredentialSnapshot();
        if (cur.token !== failedCreds.token || cur.pin !== failedCreds.pin) {
          // Another tab already rotated the passcode or signed in with fresh credentials — sync instead of wiping!
          if (cur.token || cur.pin) {
            setBootstrapTick((t) => t + 1);
            return;
          }
        }
        clearSessionAuthIfMatching(failedCreds);
      } else {
        clearSessionAuth();
      }
      sessionEpochRef.current += 1;
      closeActiveWs();
      clearWorkspaceSessionState();
      setPinError(notice);
      setSignInPromptOpen(true);
      setPinLocked(true);
    },
    [clearWorkspaceSessionState, closeActiveWs, setPinLocked]
  );

  const formatBrainNetworkError = useCallback((err: unknown, fallback: string): string => {
    if (err instanceof TypeError || (err instanceof Error && /failed to fetch|load failed|networkerror/i.test(err.message))) {
      return 'Couldn’t reach Haven right now — please check your connection and try again.';
    }
    return err instanceof Error && err.message ? err.message : fallback;
  }, []);

  const mapFriendlyApiError = useCallback((raw: unknown, fallback: string): string => {
    if (typeof raw !== 'string') return fallback;
    const trimmed = raw.trim();
    if (!trimmed) return fallback;
    if (trimmed === 'pin_required' || trimmed === 'unauthorized') {
      return 'Your session expired — please sign in again.';
    }
    if (trimmed === 'rate_limited') {
      return 'Too many attempts — please wait a moment and try again.';
    }
    if (/failed to fetch|load failed|networkerror/i.test(trimmed)) {
      return 'Couldn’t reach Haven right now — please check your connection and try again.';
    }
    return trimmed;
  }, []);

  const resolveBrain429Error = useCallback((data: { error?: unknown; pinRequired?: unknown }): string => {
    const fallback = 'Too many attempts — please wait a moment and try again.';
    const friendly =
      typeof data.error === 'string' && data.error.trim() && data.error !== 'rate_limited'
        ? data.error
        : fallback;
    if (data.pinRequired) {
      sessionEpochRef.current += 1;
      closeActiveWs();
      clearWorkspaceSessionState();
      setPinError(friendly);
      setSignInPromptOpen(true);
      setPinLocked(true);
    }
    return friendly;
  }, [clearWorkspaceSessionState, closeActiveWs, setPinLocked]);

  const authedJsonFetch: AuthedJsonFetch = useCallback(
    async <T = Record<string, unknown>>(
      path: string,
      init?: RequestInit,
      fallbackError = 'Something went wrong — please try again.'
    ) => {
      const epoch = sessionEpochRef.current;
      const authAtStart = getAuthCredentialSnapshot();
      let res: Response;
      try {
        res = await apiFetch(path, init);
      } catch (err) {
        if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
          return {
            ok: false,
            status: 0,
            stale: true,
            data: {} as T,
            error: 'Your session changed — please sign in again.',
          };
        }
        return {
          ok: false,
          status: 0,
          data: {} as T,
          error: formatBrainNetworkError(err, fallbackError),
        };
      }
      // Check session epoch BEFORE 401 so a stale response from a prior session can never lock out a fresh sign-in.
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
        return {
          ok: false,
          status: res.status,
          stale: true,
          data: {} as T,
          error: 'Your session changed — please sign in again.',
        };
      }
      const rawData = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
        return {
          ok: false,
          status: res.status,
          stale: true,
          data: {} as T,
          error: 'Your session changed — please sign in again.',
        };
      }
      if (res.status === 401) {
        handleSessionExpired(undefined, authAtStart);
        return {
          ok: false,
          status: 401,
          data: rawData as T,
          error: 'Your session expired — please sign in again.',
        };
      }
      if (res.status === 429) {
        const friendly = resolveBrain429Error(rawData as { error?: unknown; pinRequired?: unknown });
        return {
          ok: false,
          status: 429,
          data: rawData as T,
          error: friendly,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          data: rawData as T,
          error:
            res.status === 413
              ? 'That file is too large to upload — please check the file and try again.'
              : mapFriendlyApiError(rawData.error, fallbackError),
        };
      }
      return {
        ok: true,
        status: res.status,
        data: rawData as T,
      };
    },
    [formatBrainNetworkError, handleSessionExpired, mapFriendlyApiError, resolveBrain429Error]
  );

  useEffect(() => {
    const nextAcctId = account?.id || null;
    if (pinRequired || (prevAccountIdRef.current && nextAcctId && prevAccountIdRef.current !== nextAcctId)) {
      resetBrainState();
    }
    prevAccountIdRef.current = nextAcctId;
  }, [pinRequired, account?.id]);

  const supportsSpeech =
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as Record<string, unknown>).SpeechRecognition ||
        (window as unknown as Record<string, unknown>).webkitSpeechRecognition
    );

  const showBanner = (title: string, body: string) => {
    setToast({ title, body });
    playGentleChime();
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 6000);
  };

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    // Show confirmation or error toast if returning from full-tab Safari Google Sign-In
    let returnedGoogleSuccess = false;
    try {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get('connected') === 'google') {
        returnedGoogleSuccess = true;
        showBanner(assistantNameRef.current, 'Signed in with Google! Calendar & Gmail are now connected.');
        qs.delete('connected');
        const nextQ = qs.toString();
        window.history.replaceState({}, '', `${window.location.pathname}${nextQ ? `?${nextQ}` : ''}${window.location.hash}`);
      } else if (qs.get('google_error')) {
        const errVal = qs.get('google_error') || '';
        showBanner(
          assistantNameRef.current,
          errVal === 'cancelled' || errVal === 'access_denied'
            ? 'Google sign-in was cancelled — tap Connect anytime to try again.'
            : 'Google sign-in didn’t finish — tap Connect to try again.'
        );
        qs.delete('google_error');
        const nextQ = qs.toString();
        window.history.replaceState({}, '', `${window.location.pathname}${nextQ ? `?${nextQ}` : ''}${window.location.hash}`);
      }
    } catch {
      // ignore
    }

    // Consume ?pin=, ?invite=, or #reset_code= immediately if present in URL before bootstrapping!
    const incomingReset = consumePendingPasswordReset();
    if (incomingReset || pendingPasswordResetRef.current) {
      if (incomingReset && !pendingPasswordResetRef.current) {
        pendingPasswordResetRef.current = incomingReset;
        setPendingPasswordReset(incomingReset);
      }
      // Best-effort sever prior device push subscription before clearing only the prior session credentials
      const priorCreds = getAuthCredentialSnapshot();
      void unsubscribeBrowserPushBestEffort().finally(() => {
        clearSessionAuthIfMatching(priorCreds);
      });
      setPinLocked(true);
      setSignInPromptOpen(true);
      setBootstrapped(true);
      return;
    }
    getAccessPin();
    const pendingInvite = consumePendingInviteCode();
    if (pendingInvite) {
      setRegInvite(pendingInvite);
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let retryDelay = 1500;
    let authorizedForWs = false;

    const connectWs = () => {
      if (disposed || !authorizedForWs || pinRequiredRef.current) return;
      const wsAuthAtOpen = getAuthCredentialSnapshot();
      try {
        if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
          return;
        }
        ws = new WebSocket(wsUrl());
        activeWsRef.current = ws;
      } catch {
        return;
      }

      ws.onopen = () => {
        retryDelay = 1500;
        setServerOffline(false);
        if (waitingReplyRef.current) {
          refreshBootstrap();
        }
      };

      ws.onclose = (ev) => {
        if (activeWsRef.current === ws) activeWsRef.current = null;
        if (disposed || pinRequiredRef.current) return;
        setWaitingReply(false);
        if (ev.code === 4001) {
          // Wait briefly (250ms, zero network call) in case this browser's own POST /api/auth/pin response
          // is still writing the rotated token into localStorage; if credentials changed, reconnect seamlessly,
          // otherwise lock out immediately without reconnecting with the dead token (prevents household IP 429!).
          if (wsReconnectTimerRef.current) window.clearTimeout(wsReconnectTimerRef.current);
          wsReconnectTimerRef.current = window.setTimeout(() => {
            wsReconnectTimerRef.current = null;
            if (disposed || pinRequiredRef.current) return;
            const cur = getAuthCredentialSnapshot();
            if ((cur.token !== wsAuthAtOpen.token || cur.pin !== wsAuthAtOpen.pin) && (cur.token || cur.pin)) {
              connectWs();
              return;
            }
            sessionEpochRef.current += 1;
            clearSessionAuthIfMatching(wsAuthAtOpen);
            authorizedForWs = false;
            closeActiveWs();
            clearWorkspaceSessionState();
            setPinError('Your passcode was updated — please sign in with your new passcode.');
            setSignInPromptOpen(true);
            setPinLocked(true);
          }, 250);
          return;
        }
        if (ev.code === 4401) {
          const cur = getAuthCredentialSnapshot();
          if ((cur.token !== wsAuthAtOpen.token || cur.pin !== wsAuthAtOpen.pin) && (cur.token || cur.pin)) {
            // Another tab rotated passcode/credentials while this socket was connecting — reconnect with fresh credentials!
            if (wsReconnectTimerRef.current) window.clearTimeout(wsReconnectTimerRef.current);
            wsReconnectTimerRef.current = window.setTimeout(() => {
              wsReconnectTimerRef.current = null;
              connectWs();
            }, 350);
            return;
          }
          sessionEpochRef.current += 1;
          clearSessionAuthIfMatching(wsAuthAtOpen);
          authorizedForWs = false;
          closeActiveWs();
          clearWorkspaceSessionState();
          setPinError('Your session expired — please sign in again.');
          setSignInPromptOpen(true);
          setPinLocked(true);
          return;
        }
        if (ev.code === 4429) {
          sessionEpochRef.current += 1;
          authorizedForWs = false;
          closeActiveWs();
          clearWorkspaceSessionState();
          setPinError('Too many attempts — please wait a moment and try again.');
          setSignInPromptOpen(true);
          setPinLocked(true);
          return;
        }
        if (wsReconnectTimerRef.current) window.clearTimeout(wsReconnectTimerRef.current);
        wsReconnectTimerRef.current = window.setTimeout(() => {
          wsReconnectTimerRef.current = null;
          retryDelay = Math.min(8000, Math.round(retryDelay * 1.6));
          connectWs();
        }, retryDelay);
      };

      ws.onerror = () => {
        // onclose will trigger clean reconnect
      };

      ws.onmessage = (evt) => {
        if (disposed || pinRequiredRef.current) return;
        try {
          const msg = JSON.parse(evt.data) as { type: string; payload: unknown };
          if (msg.type === 'message_add') {
            const added = msg.payload as ChatMessage;
            setMessages((prev) => (prev.some((m) => m.id === added.id) ? prev : [...prev, added]));
            if (added.sender === 'haven') {
              setWaitingReply(false);
              if (activeViewRef.current !== 'chat') {
                setUnreadProactive(true);
              }
            }
          } else if (msg.type === 'message_update') {
            const updated = msg.payload as ChatMessage;
            setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
          } else if (msg.type === 'activity_status') {
            const st = msg.payload as { active: boolean; text: string };
            setActivityStatus(st);
            if (!st.active) setWaitingReply(false);
          } else if (msg.type === 'profile_update') {
            const incomingProfile = msg.payload as UserProfile;
            const prevProfile = profileRef.current;
            const profileIdeaSignalChanged =
              prevProfile.homeLocation !== incomingProfile.homeLocation ||
              prevProfile.userName !== incomingProfile.userName ||
              prevProfile.assistantName !== incomingProfile.assistantName ||
              (prevProfile.currentLocation?.label || '') !== (incomingProfile.currentLocation?.label || '');
            if (profileSavesInFlightRef.current > 0) {
              // Defer intermediate WS broadcasts while queued local profile saves are in flight so optimistic UI never flickers!
              latestWsProfileRef.current = incomingProfile;
            } else {
              latestWsProfileRef.current = null;
              setProfile(incomingProfile);
            }
            if (profileIdeaSignalChanged) {
              clearIdeasUiState();
            }
          } else if (msg.type === 'notification') {
            const n = msg.payload as { title: string; body: string };
            showBanner(n.title || assistantNameRef.current, n.body);
          } else if (msg.type === 'vm_state') {
            const nextVm = msg.payload as VMState;
            setVm(nextVm);
            if (nextVm.status === 'sleeping') {
              setBrowserModalOpen(false);
            }
          } else if (msg.type === 'browser_frame') {
            setModalFrame(msg.payload as BrowserFrame);
          } else if (msg.type === 'audit_entry') {
            const entry = msg.payload as PrivacyAuditEntry;
            setAudit((prev) => [entry, ...prev].slice(0, 120));
          } else if (msg.type === 'activity_update') {
            setActivity(msg.payload as ActivityItem[]);
          } else if (msg.type === 'vault_update') {
            const nextVault = msg.payload as VaultEntryMeta[];
            const prevVaultSig = vaultRef.current
              .map((v) => `${v.id}:${v.label}`)
              .sort()
              .join('|');
            const nextVaultSig = nextVault
              .map((v) => `${v.id}:${v.label}`)
              .sort()
              .join('|');
            setVault(nextVault);
            if (prevVaultSig !== nextVaultSig) {
              clearIdeasUiState();
            }
          } else if (msg.type === 'memory_update') {
            const nextMem = msg.payload as MemoryItem[];
            const prevMem = memoryRef.current;
            const nextById = new Map(nextMem.map((m) => [m.id, m]));
            const removedOrEdited = prevMem.some((old) => {
              const cur = nextById.get(old.id);
              return (
                !cur ||
                cur.title !== old.title ||
                cur.detail !== old.detail ||
                cur.status !== old.status ||
                cur.category !== old.category ||
                cur.goalArea !== old.goalArea ||
                cur.relevantDate !== old.relevantDate ||
                cur.updatedAt !== old.updatedAt
              );
            });
            setMemory(nextMem);
            if (removedOrEdited) {
              clearIdeasUiState();
            }
          } else if (msg.type === 'brain_update') {
            if (!pinRequiredRef.current) {
              brainFetchSeqRef.current += 1;
              setBrainLoading(false);
              setBrainSnapshot(msg.payload as BrainSnapshot);
            }
          } else if (msg.type === 'ideas_update') {
            if (!pinRequiredRef.current) {
              const raw = msg.payload as { ideas?: HavenIdea[]; invalidated?: boolean } | HavenIdea[];
              const nextIdeas = Array.isArray(raw)
                ? raw
                : Array.isArray(raw?.ideas)
                  ? raw.ideas
                  : [];
              const invalidated = !Array.isArray(raw) && Boolean(raw?.invalidated);
              ideasFetchSeqRef.current += 1;
              setIdeas(nextIdeas);
              setIdeasLoading(false);
              setIdeasError(null);
              if (invalidated) {
                setIdeasInvalidationSeq((n) => n + 1);
              }
            }
          } else if (msg.type === 'connectors_update') {
            const nextSnap = msg.payload as ConnectorsSnapshot;
            const prevConnSig = (connectorsRef.current.connectors || [])
              .filter((c) => c.connected)
              .map((c) => c.id)
              .sort()
              .join('|');
            const nextConnSig = (nextSnap.connectors || [])
              .filter((c) => c.connected)
              .map((c) => c.id)
              .sort()
              .join('|');
            setConnectors(nextSnap);
            if (prevConnSig !== nextConnSig) {
              clearIdeasUiState();
            }
          } else if (msg.type === 'integrations_update') {
            setIntegrations(msg.payload as IntegrationReadiness);
          }
        } catch {
          // ignore malformed packets
        }
      };
    };

    const refreshBootstrap = (attempt = 0) => {
      const reqEpoch = sessionEpochRef.current;
      const brainEpochAtStart = brainEpochRef.current;
      const brainSeqAtStart = brainFetchSeqRef.current;
      const profileSeqAtStart = profileSaveSeqRef.current;
      const profileSavesInFlightAtStart = profileSavesInFlightRef.current;
      const authAtStart = getAuthCredentialSnapshot();
      const ideasSeqAtStart = ideasFetchSeqRef.current;
      const isStale = () => disposed || reqEpoch !== sessionEpochRef.current;
      apiFetch('/api/bootstrap')
        .then(async (r) => {
          if (isStale()) return null;
          if (r.status === 401) {
            const cur = getAuthCredentialSnapshot();
            if ((cur.token !== authAtStart.token || cur.pin !== authAtStart.pin) && (cur.token || cur.pin)) {
              // Another tab rotated credentials while bootstrap was in flight — retry cleanly with the new token!
              refreshBootstrap();
              return null;
            }
            sessionEpochRef.current += 1;
            const hadStoredCred = Boolean(authAtStart.token || authAtStart.pin);
            // Immediately purge rejected token/PIN (only if unchanged) so tab switches never re-send stale credentials!
            clearSessionAuthIfMatching(authAtStart);
            authorizedForWs = false;
            closeActiveWs();
            clearWorkspaceSessionState();
            setServerOffline(false);
            if (hadStoredCred) {
              setPinError('Your session expired — please sign in again.');
              setSignInPromptOpen(true);
            }
            setPinLocked(true);
            setBootstrapped(true);
            return null;
          }
          if (r.status === 429) {
            sessionEpochRef.current += 1;
            authorizedForWs = false;
            closeActiveWs();
            clearWorkspaceSessionState();
            setServerOffline(false);
            setPinError('Too many attempts — please wait a moment and try again.');
            setSignInPromptOpen(true);
            setPinLocked(true);
            setBootstrapped(true);
            return null;
          }
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        })
        .then((data) => {
          if (isStale() || !data) return;
          authorizedForWs = true;
          setPinLocked(false);
          setServerOffline(false);
          if (data.account) setAccount(data.account);
          setMessages(data.messages || []);
          if (waitingReplyRef.current) {
            const latestMsg = Array.isArray(data.messages) ? data.messages[data.messages.length - 1] : null;
            const vmSleeping = !data.vm || data.vm.status === 'sleeping';
            const isIncompleteBrowserProgress = Boolean(
              latestMsg &&
                latestMsg.kind === 'browser_progress' &&
                !latestMsg.browserCompleted &&
                !latestMsg.manualSignInSite
            );
            if (
              data.agentBusy === false &&
              inFlightCardIdsRef.current.size === 0 &&
              vmSleeping &&
              latestMsg &&
              latestMsg.sender === 'haven' &&
              !isIncompleteBrowserProgress
            ) {
              setWaitingReply(false);
            }
          }
          if (data.vm) setVm(data.vm);
          setVault(data.vault || []);
          setAudit(data.audit || []);
          setActivity(Array.isArray(data.activity) ? data.activity : []);
          setMemory(data.memory || []);
          if (
            data.brain &&
            brainEpochAtStart === brainEpochRef.current &&
            brainSeqAtStart === brainFetchSeqRef.current
          ) {
            setBrainSnapshot(data.brain);
          }
          if (ideasSeqAtStart === ideasFetchSeqRef.current) {
            setIdeas(Array.isArray(data.ideas) ? data.ideas : []);
          }
          if (
            data.profile &&
            profileSavesInFlightAtStart === 0 &&
            profileSeqAtStart === profileSaveSeqRef.current &&
            profileSavesInFlightRef.current === 0
          ) {
            setProfile(data.profile);
          }
          if (data.connectors) setConnectors(data.connectors);
          if (data.integrations) setIntegrations(data.integrations);
          if (typeof data.accessPin === 'string') setServerAccessPin(data.accessPin);
          else setServerAccessPin('');
          if (Array.isArray(data.testers)) setTesters(data.testers);
          else setTesters([]);
          if (Array.isArray(data.feedbackItems)) setFeedbackItems(data.feedbackItems);
          else setFeedbackItems([]);
          if (data.push?.publicKey) {
            setVapidPublicKey(data.push.publicKey);
            const serverHasSub = typeof data.push?.subscribers === 'number' && data.push.subscribers > 0;
            const syncMarker = `${data.account?.id || 'owner'}::${data.push.publicKey}`;
            const browserGranted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
            if (!browserGranted) {
              setNotificationsEnabled(false);
            } else if (serverHasSub && syncedPushKeyRef.current === syncMarker) {
              setNotificationsEnabled(true);
            } else if ('serviceWorker' in navigator && 'PushManager' in window) {
              // Reflect actual server state until sync confirms subscription succeeded
              setNotificationsEnabled(serverHasSub);
              navigator.serviceWorker.ready
                .then(async (reg) => {
                  if (isStale() || pinRequiredRef.current) return;
                  const expectedKey = urlBase64ToUint8Array(data.push.publicKey);
                  let existingSub = await reg.pushManager.getSubscription();
                  if (isStale() || pinRequiredRef.current) return;
                  if (existingSub && !pushServerKeyMatches(existingSub.options?.applicationServerKey, expectedKey)) {
                    await existingSub.unsubscribe().catch(() => {});
                    existingSub = null;
                  }
                  if (isStale() || pinRequiredRef.current) return;
                  const sub =
                    existingSub ||
                    (await reg.pushManager.subscribe({
                      userVisibleOnly: true,
                      applicationServerKey: expectedKey as BufferSource,
                    }));
                  if (sub && !isStale() && !pinRequiredRef.current) {
                    const subRes = await apiFetch('/api/push/subscribe', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(sub),
                    });
                    if (!isStale() && !pinRequiredRef.current) {
                      if (subRes.ok) {
                        syncedPushKeyRef.current = syncMarker;
                        setNotificationsEnabled(true);
                      } else {
                        setNotificationsEnabled(false);
                      }
                    }
                  }
                })
                .catch(() => {
                  if (!isStale() && !pinRequiredRef.current && !serverHasSub) {
                    setNotificationsEnabled(false);
                  }
                });
            } else {
              setNotificationsEnabled(false);
            }
          }
          if (data.config) setConfig(data.config);
          setBootstrapped(true);
          connectWs();

          const mode = window.innerWidth < 640 ? 'mobile' : 'desktop';
          apiFetch('/api/vm/viewport', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode }),
          }).catch(() => {});

          // Silently sync browser's real IANA timezone (e.g. America/Los_Angeles) so calendar times, reminders & clock are ALWAYS exact!
          try {
            const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
            if (
              browserTz &&
              browserTz !== data.profile?.timeZone &&
              profileSavesInFlightAtStart === 0 &&
              profileSeqAtStart === profileSaveSeqRef.current &&
              profileSavesInFlightRef.current === 0
            ) {
              apiFetch('/api/profile', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ timeZone: browserTz }),
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((pData) => {
                  if (
                    !isStale() &&
                    !pinRequiredRef.current &&
                    pData?.profile &&
                    profileSavesInFlightAtStart === 0 &&
                    profileSeqAtStart === profileSaveSeqRef.current &&
                    profileSavesInFlightRef.current === 0
                  ) {
                    setProfile(pData.profile);
                  }
                })
                .catch(() => {});
            }
          } catch {
            // ignore
          }

          // If user already has live location actively enabled AND browser permission is granted, quietly refresh their neighborhood
          // once every 15m — NEVER silently re-enable or re-upload live GPS after the user explicitly clicked "Clear"!
          if (
            data.profile?.currentLocation &&
            typeof navigator !== 'undefined' &&
            navigator.geolocation &&
            navigator.permissions?.query
          ) {
            const clearEpochAtStart = locationClearEpochRef.current;
            const sessionEpochAtStart = sessionEpochRef.current;
            navigator.permissions
              .query({ name: 'geolocation' as PermissionName })
              .then((perm) => {
                if (
                  perm.state !== 'granted' ||
                  isStale() ||
                  pinRequiredRef.current ||
                  clearEpochAtStart !== locationClearEpochRef.current ||
                  profileSavesInFlightAtStart !== 0 ||
                  profileSeqAtStart !== profileSaveSeqRef.current ||
                  profileSavesInFlightRef.current > 0
                ) {
                  return;
                }
                const lastUpdated = data.profile?.currentLocation?.updatedAt
                  ? new Date(data.profile.currentLocation.updatedAt).getTime()
                  : 0;
                if (Date.now() - lastUpdated < 15 * 60_000) return;
                navigator.geolocation.getCurrentPosition(
                  (pos) => {
                    if (
                      isStale() ||
                      pinRequiredRef.current ||
                      clearEpochAtStart !== locationClearEpochRef.current ||
                      profileSavesInFlightAtStart !== 0 ||
                      profileSeqAtStart !== profileSaveSeqRef.current ||
                      profileSavesInFlightRef.current > 0
                    ) {
                      return;
                    }
                    const bgSeq = ++profileSaveSeqRef.current;
                    profileSavesInFlightRef.current += 1;
                    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
                    const runBgLocRefresh = async () => {
                      let appliedProfile = false;
                      try {
                        if (
                          isStale() ||
                          pinRequiredRef.current ||
                          clearEpochAtStart !== locationClearEpochRef.current
                        ) {
                          return;
                        }
                        const r = await apiFetch('/api/location', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            lat: pos.coords.latitude,
                            lon: pos.coords.longitude,
                            timeZone: tz,
                          }),
                        });
                        const lData = r.ok ? await r.json().catch(() => null) : null;
                        if (
                          !isStale() &&
                          !pinRequiredRef.current &&
                          clearEpochAtStart === locationClearEpochRef.current &&
                          lData?.profile
                        ) {
                          if (bgSeq === profileSaveSeqRef.current) {
                            latestWsProfileRef.current = null;
                            setProfile(lData.profile);
                            appliedProfile = true;
                          } else {
                            latestWsProfileRef.current = lData.profile;
                          }
                        }
                      } catch {
                        // background refresh failure is non-fatal
                      } finally {
                        if (sessionEpochAtStart === sessionEpochRef.current) {
                          profileSavesInFlightRef.current = Math.max(0, profileSavesInFlightRef.current - 1);
                          if (
                            profileSavesInFlightRef.current === 0 &&
                            !appliedProfile &&
                            latestWsProfileRef.current
                          ) {
                            const deferred = latestWsProfileRef.current;
                            latestWsProfileRef.current = null;
                            setProfile(deferred);
                          }
                        }
                      }
                    };
                    const queued = profileSaveChainRef.current.catch(() => {}).then(runBgLocRefresh);
                    profileSaveChainRef.current = queued.catch(() => {});
                  },
                  () => {},
                  { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 }
                );
              })
              .catch(() => {});
          }

          // If returning from full-tab iOS Safari Google OAuth triggered from an in-chat connect card, resume it automatically!
          if (returnedGoogleSuccess) {
            returnedGoogleSuccess = false;
            const savedPromptId = readStoredPendingConnectPrompt(['calendar', 'gmail']);
            if (savedPromptId) {
              const oauthEpoch = sessionEpochRef.current;
              const fireConnectResume = () => {
                if (isStale() || oauthEpoch !== sessionEpochRef.current || pinRequiredRef.current) return;
                void resolveConnectRef.current?.(savedPromptId, 'allow');
              };

              // Wait for the fresh WebSocket to finish opening (up to 1.5s) before resuming the connect card
              // so the server's WS broadcast never arrives before the socket registers and wedges waitingReply!
              const liveWs = activeWsRef.current;
              if (liveWs && liveWs.readyState === WebSocket.CONNECTING) {
                let fired = false;
                const triggerOnce = () => {
                  if (fired) return;
                  fired = true;
                  window.clearTimeout(wsWaitTimer);
                  liveWs.removeEventListener('open', triggerOnce);
                  liveWs.removeEventListener('error', triggerOnce);
                  liveWs.removeEventListener('close', triggerOnce);
                  fireConnectResume();
                };
                const wsWaitTimer = window.setTimeout(triggerOnce, 1500);
                liveWs.addEventListener('open', triggerOnce);
                liveWs.addEventListener('error', triggerOnce);
                liveWs.addEventListener('close', triggerOnce);
              } else {
                fireConnectResume();
              }
            }
          }
        })
        .catch(async (err) => {
          if (isStale()) return;
          // Self-healing automatic failover #1: fetch live endpoint.json published by Haven's supervisor!
          if (attempt === 0) {
            const discovered = await discoverLiveEndpoint();
            if (discovered && !isStale()) {
              setServerUrlInput(discovered);
              refreshBootstrap(1);
              return;
            }
          }
          // Self-healing fallback #2: reset stale localStorage override back to VITE_API_BASE_URL
          const envBase = getEnvApiBase();
          if (attempt < 2 && envBase && getApiBase() !== envBase) {
            setApiBase('');
            setServerUrlInput(envBase);
            refreshBootstrap(2);
            return;
          }
          console.error('Bootstrap failed:', err);
          if (!getSessionToken() && !getAccessPin()) {
            setPinLocked(true);
          }
          setServerOffline(true);
          setBootstrapped(true);
        });
    };

    refreshBootstrap();

    // Auto-resync state & reconnect WebSocket whenever Safari wakes from background or returns from OAuth popup!
    const handleResume = () => {
      if (document.visibilityState === 'hidden' || pinRequiredRef.current) return;
      refreshBootstrap();
      connectWs();
    };
    window.addEventListener('focus', handleResume);
    document.addEventListener('visibilitychange', handleResume);

    return () => {
      disposed = true;
      window.removeEventListener('focus', handleResume);
      document.removeEventListener('visibilitychange', handleResume);
      if (wsReconnectTimerRef.current) {
        window.clearTimeout(wsReconnectTimerRef.current);
        wsReconnectTimerRef.current = null;
      }
      if (activeWsRef.current === ws) activeWsRef.current = null;
      ws?.close();
    };
  }, [bootstrapTick]);

  // Authenticated Plaid OAuth redirect resumption (?oauth_state_id=...):
  // Runs ONLY after bootstrap confirms the user is signed in (never over lock screen!),
  // surfaces errors cleanly, handles iOS storage fallback & CDN timeouts, and resumes pending in-chat Connect cards!
  useEffect(() => {
    if (!bootstrapped || pinRequired || plaidOauthHandledRef.current) return;
    const qs = new URLSearchParams(window.location.search);
    if (!qs.get('oauth_state_id')) return;
    plaidOauthHandledRef.current = true;

    const cleanOAuthParam = () => {
      try {
        const cleanQs = new URLSearchParams(window.location.search);
        cleanQs.delete('oauth_state_id');
        const nextQ = cleanQs.toString();
        window.history.replaceState(
          {},
          '',
          `${window.location.pathname}${nextQ ? `?${nextQ}` : ''}${window.location.hash}`
        );
      } catch {
        // ignore
      }
    };

    const readStoredPlaidToken = (): string => {
      try {
        const fromSession = window.sessionStorage.getItem('haven_plaid_link_token') || '';
        if (fromSession) return fromSession;
        const rawLocal = window.localStorage.getItem('haven_plaid_link_token');
        if (rawLocal) {
          const parsed = JSON.parse(rawLocal) as { token?: string; ts?: number };
          if (parsed?.token && typeof parsed.ts === 'number' && Date.now() - parsed.ts < 15 * 60_000) {
            return parsed.token;
          }
        }
      } catch {
        // ignore
      }
      return '';
    };

    const clearStoredPlaidToken = () => {
      try {
        window.sessionStorage.removeItem('haven_plaid_link_token');
        window.localStorage.removeItem('haven_plaid_link_token');
      } catch {
        // ignore
      }
    };

    const savedToken = readStoredPlaidToken();
    const receivedRedirectUri = window.location.href;
    if (!savedToken) {
      cleanOAuthParam();
      showBanner(
        assistantNameRef.current,
        'Your bank sign-in session expired during redirect — tap Connect bank with Plaid to try again.'
      );
      return;
    }

    let disposed = false;
    let openedPlaid = false;
    let attempts = 0;
    const tryResumePlaid = () => {
      if (disposed) return;
      attempts += 1;
      const plaid = (
        window as unknown as {
          Plaid?: {
            create: (cfg: {
              token: string;
              receivedRedirectUri: string;
              onSuccess: (
                publicToken: string,
                metadata?: { institution?: { name?: string; institution_id?: string } | null }
              ) => void;
              onExit?: (err?: { display_message?: string; error_message?: string } | null) => void;
            }) => { open: () => void };
          };
        }
      ).Plaid;

      if (plaid?.create) {
        openedPlaid = true;
        const handler = plaid.create({
          token: savedToken,
          receivedRedirectUri,
          onSuccess: async (publicToken, metadata) => {
            const oauthEpoch = sessionEpochRef.current;
            const authAtStart = getAuthCredentialSnapshot();
            try {
              clearStoredPlaidToken();
              const ex = await apiFetch('/api/plaid/exchange', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  public_token: publicToken,
                  institution: metadata?.institution || undefined,
                }),
              });
              if (disposed || oauthEpoch !== sessionEpochRef.current || pinRequiredRef.current) return;
              if (ex.status === 401) {
                handleSessionExpired(undefined, authAtStart);
                return;
              }
              const exData = await ex.json().catch(() => ({}));
              if (disposed || oauthEpoch !== sessionEpochRef.current || pinRequiredRef.current) return;
              if (ex.status === 429) {
                const friendly = resolveBrain429Error(exData);
                if (exData.pinRequired) return;
                showBanner(assistantNameRef.current, friendly);
                return;
              }
              if (!ex.ok) {
                showBanner(
                  assistantNameRef.current,
                  mapFriendlyApiError(
                    exData.error,
                    'Could not finish connecting your bank via Plaid — please try again.'
                  )
                );
              } else {
                if (exData.connectors) setConnectors(exData.connectors);
                const holdPart =
                  (exData.holdingsCount ?? 0) > 0
                    ? ` and ${exData.holdingsCount} investment ${exData.holdingsCount === 1 ? 'holding' : 'holdings'}`
                    : '';
                showBanner(
                  assistantNameRef.current,
                  `${exData.institutionName || 'Account'} connected via Plaid! Loaded ${exData.accountsCount ?? 0} ${exData.accountsCount === 1 ? 'account' : 'accounts'}${holdPart}.`
                );
                // Resume any pending in-chat Plaid Connect card via handleResolveConnect (full 401/409/429/stale/dedup parity!)
                const savedPromptId = readStoredPendingConnectPrompt(['plaid']);
                if (savedPromptId) {
                  const firePlaidResume = () => {
                    if (disposed || oauthEpoch !== sessionEpochRef.current || pinRequiredRef.current) return;
                    void resolveConnectRef.current?.(savedPromptId, 'allow');
                  };
                  const liveWs = activeWsRef.current;
                  if (liveWs && liveWs.readyState === WebSocket.CONNECTING) {
                    let fired = false;
                    const triggerOnce = () => {
                      if (fired) return;
                      fired = true;
                      window.clearTimeout(wsWaitTimer);
                      liveWs.removeEventListener('open', triggerOnce);
                      liveWs.removeEventListener('error', triggerOnce);
                      liveWs.removeEventListener('close', triggerOnce);
                      firePlaidResume();
                    };
                    const wsWaitTimer = window.setTimeout(triggerOnce, 1500);
                    liveWs.addEventListener('open', triggerOnce);
                    liveWs.addEventListener('error', triggerOnce);
                    liveWs.addEventListener('close', triggerOnce);
                  } else {
                    firePlaidResume();
                  }
                }
              }
            } catch {
              showBanner(
                assistantNameRef.current,
                'Could not reach Haven to finish linking your bank — please tap Connect again.'
              );
            } finally {
              cleanOAuthParam();
            }
          },
          onExit: (err) => {
            clearStoredPlaidToken();
            cleanOAuthParam();
            if (err?.display_message || err?.error_message) {
              showBanner(
                assistantNameRef.current,
                err.display_message || err.error_message || 'Bank sign-in was cancelled.'
              );
            }
          },
        });
        handler.open();
      } else if (attempts < 32) {
        window.setTimeout(tryResumePlaid, 250);
      } else {
        clearStoredPlaidToken();
        cleanOAuthParam();
        showBanner(
          assistantNameRef.current,
          'Plaid took too long to load after redirect — please tap Connect bank with Plaid to try again.'
        );
      }
    };
    tryResumePlaid();
    return () => {
      disposed = true;
      if (!openedPlaid) {
        plaidOauthHandledRef.current = false;
      }
    };
  }, [bootstrapped, pinRequired]);

  useEffect(() => {
    if (activeView !== 'chat') return;
    setUnreadProactive(false);
    if (jumpingToMsgRef.current || msgJumpScrollTimerRef.current) return;
    const hasConversationOrProactive = messages.some((m) => m.sender === 'user' || m.isProactive);
    if (!hasConversationOrProactive && !waitingReply) return;
    const t = setTimeout(() => {
      if (jumpingToMsgRef.current || msgJumpScrollTimerRef.current) return;
      const container = chatScrollRef.current;
      if (container && container.scrollHeight > container.clientHeight + 24) {
        bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
      }
    }, 90);
    return () => clearTimeout(t);
  }, [
    activeView,
    messages.length,
    waitingReply,
    messages[messages.length - 1]?.browserSteps?.length,
    messages[messages.length - 1]?.frame?.timestamp,
  ]);

  const handleSaveProfile = async (patch: Partial<UserProfile>) => {
    const seq = ++profileSaveSeqRef.current;
    const startEpoch = sessionEpochRef.current;
    profileSavesInFlightRef.current += 1;
    const isStaticOnboardingPreview =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('onboarding') === '1';

    const runSave = async () => {
      let appliedProfile = false;
      try {
        if (startEpoch !== sessionEpochRef.current) {
          throw new Error('stale_session');
        }
        const res = await authedJsonFetch<{ profile?: UserProfile }>(
          '/api/profile',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
          },
          'Could not save your settings right now — please try again.'
        );
        if (res.ok) {
          if (startEpoch === sessionEpochRef.current && res.data.profile) {
            if (seq === profileSaveSeqRef.current) {
              latestWsProfileRef.current = null;
              setProfile(res.data.profile);
              appliedProfile = true;
            } else {
              // Preserve earlier confirmed server snapshot so a subsequent queued failure still reconciles cleanly even without WS!
              latestWsProfileRef.current = res.data.profile;
            }
          }
          if (
            patch.homeLocation !== undefined ||
            patch.userName !== undefined ||
            patch.assistantName !== undefined
          ) {
            clearIdeasUiState();
          }
          return;
        }
        if (isStaticOnboardingPreview && !res.stale && res.status !== 401) {
          // Allow testing onboarding cleanly even on static GitHub Pages preview when local Mac server is offline
          if (seq === profileSaveSeqRef.current && startEpoch === sessionEpochRef.current) {
            latestWsProfileRef.current = null;
            setProfile((prev) => ({ ...prev, ...patch }));
            appliedProfile = true;
          }
          return;
        }
        if (!res.stale && res.status !== 401 && !(res.status === 429 && (res.data as { pinRequired?: boolean }).pinRequired)) {
          showBanner(
            assistantNameRef.current,
            res.error || 'Could not save your settings right now — please try again.'
          );
        }
        throw new Error(res.error || 'Could not save your settings right now — please try again.');
      } finally {
        if (startEpoch === sessionEpochRef.current) {
          profileSavesInFlightRef.current = Math.max(0, profileSavesInFlightRef.current - 1);
          if (profileSavesInFlightRef.current === 0 && !appliedProfile && latestWsProfileRef.current) {
            const deferred = latestWsProfileRef.current;
            latestWsProfileRef.current = null;
            setProfile(deferred);
          }
        }
      }
    };

    // Serialize profile POSTs in strict tap order so an earlier cellular request can NEVER overwrite a newer choice on the server!
    const queued = profileSaveChainRef.current.catch(() => {}).then(runSave);
    profileSaveChainRef.current = queued.catch(() => {});
    return queued;
  };

  const handleEnableNotifications = async () => {
    const startEpoch = sessionEpochRef.current;
    const acctId = account?.id || 'owner';
    const isExpired = () => startEpoch !== sessionEpochRef.current || pinRequiredRef.current;
    try {
      if (typeof Notification === 'undefined') {
        setNotificationsEnabled(false);
        showBanner(
          assistantNameRef.current,
          'On iPhone, tap Share → Add to Home Screen first to turn on background push alerts.'
        );
        return;
      }
      const perm = await Notification.requestPermission();
      if (isExpired()) return;
      if (perm !== 'granted') {
        setNotificationsEnabled(false);
        showBanner(
          assistantNameRef.current,
          perm === 'denied'
            ? 'Alerts are blocked in your browser settings — allow notifications for Haven there to receive phone alerts.'
            : 'Notifications were not enabled yet — you can turn them on anytime.'
        );
        return;
      }
      if (!('serviceWorker' in navigator && 'PushManager' in window)) {
        setNotificationsEnabled(false);
        showBanner(
          assistantNameRef.current,
          'This browser does not support background push alerts — in-app check-ins will still appear right here.'
        );
        return;
      }
      let activeVapidKey = vapidPublicKey;
      if (!activeVapidKey) {
        const keyRes = await authedJsonFetch<{ publicKey?: string; pinRequired?: boolean }>(
          '/api/push/public-key',
          undefined,
          'Could not load push alert keys from Haven right now — please try again in a moment.'
        );
        if (isExpired() || keyRes.stale || keyRes.status === 401 || (keyRes.status === 429 && keyRes.data.pinRequired)) {
          return;
        }
        if (keyRes.ok && typeof keyRes.data.publicKey === 'string' && keyRes.data.publicKey) {
          activeVapidKey = keyRes.data.publicKey;
          setVapidPublicKey(activeVapidKey);
        }
      }
      if (!activeVapidKey) {
        setNotificationsEnabled(false);
        showBanner(
          assistantNameRef.current,
          'Could not load push alert keys from Haven right now — please try again in a moment.'
        );
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      if (isExpired()) return;
      const expectedKey = urlBase64ToUint8Array(activeVapidKey);
      let existingSub = await reg.pushManager.getSubscription();
      if (isExpired()) return;
      if (existingSub && !pushServerKeyMatches(existingSub.options?.applicationServerKey, expectedKey)) {
        await existingSub.unsubscribe().catch(() => {});
        if (isExpired()) return;
        existingSub = null;
      }
      const sub =
        existingSub ||
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKey as BufferSource,
        }));
      if (isExpired()) return;
      const subRes = await authedJsonFetch<{ pinRequired?: boolean }>(
        '/api/push/subscribe',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sub),
        },
        'Could not register phone alerts with Haven right now — please tap Turn on alerts again.'
      );
      if (isExpired() || subRes.stale || subRes.status === 401 || (subRes.status === 429 && subRes.data.pinRequired)) {
        return;
      }
      if (!subRes.ok) {
        setNotificationsEnabled(false);
        showBanner(
          assistantNameRef.current,
          subRes.error || 'Could not register phone alerts with Haven right now — please tap Turn on alerts again.'
        );
        return;
      }
      syncedPushKeyRef.current = `${acctId}::${activeVapidKey}`;
      setNotificationsEnabled(true);
      await authedJsonFetch('/api/push/test', { method: 'POST' });
    } catch {
      if (isExpired()) return;
      setNotificationsEnabled(false);
      showBanner(
        assistantNameRef.current,
        'Could not finish setting up push alerts on this browser — in-app check-ins will still appear right here.'
      );
    }
  };

  const handleSendTestNotification = async () => {
    const res = await authedJsonFetch<{ subscribers?: number; delivered?: number; pinRequired?: boolean }>(
      '/api/push/test',
      { method: 'POST' },
      'Could not send a test push alert right now — tap Turn on alerts to reconnect.'
    );
    if (res.stale || res.status === 401 || (res.status === 429 && res.data.pinRequired)) return;
    if (res.status === 429) {
      showBanner(assistantNameRef.current, res.error || 'Too many attempts — please wait a moment and try again.');
      return;
    }
    if (!res.ok || !res.data.subscribers || !res.data.delivered) {
      // Stale or missing server subscription -> recover automatically by re-registering!
      setNotificationsEnabled(false);
      await handleEnableNotifications();
    }
  };

  const handleShareLocation = async (opts?: {
    resumeInChat?: boolean;
  }): Promise<{ ok: boolean; label?: string; error?: string }> => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      showBanner(assistantNameRef.current, 'This browser does not support location sharing — you can type your home city in Settings.');
      return { ok: false, error: 'Location is not supported by this browser.' };
    }
    const startEpoch = sessionEpochRef.current;
    const clearEpochAtStart = locationClearEpochRef.current;
    const isExpired = () => startEpoch !== sessionEpochRef.current || pinRequiredRef.current;
    const wasCleared = () => clearEpochAtStart !== locationClearEpochRef.current;
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (isExpired()) {
            resolve({ ok: false, error: 'Your session changed — please sign in again.' });
            return;
          }
          if (wasCleared()) {
            resolve({ ok: false, error: 'Live location was cleared.' });
            return;
          }
          const seq = ++profileSaveSeqRef.current;
          profileSavesInFlightRef.current += 1;
          const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
          const runLocSave = async () => {
            let appliedProfile = false;
            try {
              if (isExpired()) {
                resolve({ ok: false, error: 'Your session changed — please sign in again.' });
                return;
              }
              if (wasCleared()) {
                resolve({ ok: false, error: 'Live location was cleared.' });
                return;
              }
              const res = await authedJsonFetch<{ profile?: UserProfile; pinRequired?: boolean }>(
                '/api/location',
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    lat: pos.coords.latitude,
                    lon: pos.coords.longitude,
                    timeZone: tz,
                  }),
                },
                'Could not save your location right now.'
              );
              if (isExpired() || res.stale) {
                resolve({ ok: false, error: res.error || 'Your session changed — please sign in again.' });
                return;
              }
              if (wasCleared()) {
                resolve({ ok: false, error: 'Live location was cleared.' });
                return;
              }
              if (!res.ok) {
                const msg = res.error || 'Could not save your location right now.';
                if (res.status !== 401 && !(res.status === 429 && res.data.pinRequired)) {
                  showBanner(assistantNameRef.current, msg);
                }
                resolve({ ok: false, error: msg });
                return;
              }
              if (res.data.profile) {
                if (seq === profileSaveSeqRef.current) {
                  latestWsProfileRef.current = null;
                  setProfile(res.data.profile);
                  appliedProfile = true;
                } else {
                  latestWsProfileRef.current = res.data.profile;
                }
                clearIdeasUiState();
              }
              const label = res.data.profile?.currentLocation?.label || 'your current area';
              showBanner(assistantNameRef.current, `Location updated — near ${label}.`);
              if (opts?.resumeInChat && !isExpired()) {
                // Automatically re-answer the user's last travel/weather/nearby question now that location is saved!
                const lastUser = [...messages].reverse().find((m) => m.sender === 'user')?.text?.trim();
                const followUp = lastUser
                  ? `${lastUser} (using my current location)`
                  : 'Using my current location, can you update that answer?';
                void sendMessage(followUp);
              }
              resolve({ ok: true, label });
            } finally {
              if (startEpoch === sessionEpochRef.current) {
                profileSavesInFlightRef.current = Math.max(0, profileSavesInFlightRef.current - 1);
                if (profileSavesInFlightRef.current === 0 && !appliedProfile && latestWsProfileRef.current) {
                  const deferred = latestWsProfileRef.current;
                  latestWsProfileRef.current = null;
                  setProfile(deferred);
                }
              }
            }
          };
          const queued = profileSaveChainRef.current.catch(() => {}).then(runLocSave);
          profileSaveChainRef.current = queued.catch(() => {});
        },
        (err) => {
          if (isExpired()) {
            resolve({ ok: false, error: 'Your session changed — please sign in again.' });
            return;
          }
          const msg =
            err.code === 1
              ? 'Location access was blocked in your browser settings — you can enable it there or type your home city in Settings.'
              : 'Could not determine your location right now — please try again.';
          showBanner(assistantNameRef.current, msg);
          resolve({ ok: false, error: msg });
        },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 30000 }
      );
    });
  };

  const handleClearLocation = async () => {
    locationClearEpochRef.current += 1;
    const seq = ++profileSaveSeqRef.current;
    const startEpoch = sessionEpochRef.current;
    profileSavesInFlightRef.current += 1;
    const runLocClear = async () => {
      let appliedProfile = false;
      try {
        if (startEpoch !== sessionEpochRef.current) return;
        const res = await authedJsonFetch<{ profile?: UserProfile; pinRequired?: boolean }>(
          '/api/location',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clear: true }),
          },
          'Could not clear your live location right now.'
        );
        if (res.stale || startEpoch !== sessionEpochRef.current) return;
        if (!res.ok) {
          if (res.status !== 401 && !(res.status === 429 && res.data.pinRequired)) {
            showBanner(assistantNameRef.current, res.error || 'Could not clear your live location right now.');
          }
          return;
        }
        if (res.data.profile) {
          if (seq === profileSaveSeqRef.current) {
            latestWsProfileRef.current = null;
            setProfile(res.data.profile);
            appliedProfile = true;
          } else {
            latestWsProfileRef.current = res.data.profile;
          }
          clearIdeasUiState();
          showBanner(assistantNameRef.current, 'Cleared your live location.');
        }
      } finally {
        if (startEpoch === sessionEpochRef.current) {
          profileSavesInFlightRef.current = Math.max(0, profileSavesInFlightRef.current - 1);
          if (profileSavesInFlightRef.current === 0 && !appliedProfile && latestWsProfileRef.current) {
            const deferred = latestWsProfileRef.current;
            latestWsProfileRef.current = null;
            setProfile(deferred);
          }
        }
      }
    };
    const queued = profileSaveChainRef.current.catch(() => {}).then(runLocClear);
    profileSaveChainRef.current = queued.catch(() => {});
    return queued;
  };

  const sendMessage = async (textOverride?: string) => {
    const body = (textOverride ?? input).trim();
    if (!body || waitingReply || inFlightCardIdsRef.current.has('__chat_send__')) return;
    inFlightCardIdsRef.current.add('__chat_send__');
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    setWaitingReply(true);
    setActiveView('chat');
    const viewport = window.innerWidth < 640 ? 'mobile' : 'desktop';
    let timeZone: string | undefined;
    try {
      timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      // ignore
    }
    try {
      const res = await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: body, viewport, ...(timeZone ? { timeZone } : {}) }),
      });
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
      if (res.status === 401) {
        setWaitingReply(false);
        handleSessionExpired(undefined, authAtStart);
        return;
      }
      if (res.status === 429) {
        const data = (await res.json().catch(() => ({}))) as { error?: string; pinRequired?: boolean };
        if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
        setWaitingReply(false);
        const friendly = resolveBrain429Error(data);
        if (!data.pinRequired) showBanner(assistantNameRef.current, friendly);
        return;
      }
      if (!res.ok) {
        setWaitingReply(false);
        showBanner(assistantNameRef.current, 'Could not send that message right now — please try again.');
        return;
      }
      if (textOverride === undefined) setInput('');
    } catch {
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
      setWaitingReply(false);
      setServerOffline(true);
      showBanner(assistantNameRef.current, 'Connection paused — your message is still in the box.');
    } finally {
      inFlightCardIdsRef.current.delete('__chat_send__');
    }
  };

  const toggleVoiceInput = () => {
    if (listening && speechRef.current) {
      speechRef.current.stop();
      setListening(false);
      return;
    }
    const SpeechCtor = (
      (window as unknown as Record<string, unknown>).SpeechRecognition ||
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition
    ) as (new () => BrowserSpeechRecognition) | undefined;

    if (!SpeechCtor) return;
    const rec = new SpeechCtor();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = false;
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript;
      if (transcript) {
        setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    speechRef.current = rec;
    setListening(true);
    rec.start();
  };

  const handleResolveConnect = async (
    promptId: string,
    decision: 'allow' | 'dismiss'
  ): Promise<{ ok: boolean; stale?: boolean; error?: string }> => {
    if (inFlightCardIdsRef.current.has(promptId)) {
      return { ok: true };
    }
    inFlightCardIdsRef.current.add(promptId);
    const clearPendingConnectState = () => {
      retryableConnectedPromptIdsRef.current.delete(promptId);
      setPendingConnectPrompt(null);
      clearStoredPendingConnectPrompt();
    };
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    if (decision === 'allow') setWaitingReply(true);
    try {
      const res = await apiFetch(`/api/connect-prompt/${promptId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      if (res.status === 401) {
        inFlightCardIdsRef.current.delete(promptId);
        if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
          return { ok: false, error: 'Your session expired — please sign in again.' };
        }
        setWaitingReply(false);
        clearPendingConnectState();
        handleSessionExpired(undefined, authAtStart);
        return { ok: false, error: 'Your session expired — please sign in again.' };
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        stale?: boolean;
        status?: 'connected' | 'dismissed' | 'pending';
        error?: string;
        pinRequired?: boolean;
      };
      inFlightCardIdsRef.current.delete(promptId);
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
        return { ok: false };
      }
      if (res.status === 429) {
        setWaitingReply(false);
        const friendly = resolveBrain429Error(data);
        if (!data.pinRequired) showBanner(assistantNameRef.current, friendly);
        return { ok: false, error: friendly };
      }
      if (res.status === 409) {
        // Preserve pendingConnectPrompt + storage and remember this exact promptId already finished connecting
        // so tapping the card again retries handleResolveConnect cleanly without reopening RealConnectModal!
        if (decision === 'allow') {
          retryableConnectedPromptIdsRef.current.add(promptId);
        }
        setWaitingReply(false);
        const errText = data?.error || 'Haven is finishing another step — please tap again in a moment.';
        showBanner(assistantNameRef.current, errText);
        return { ok: false, error: errText };
      }
      if (!res.ok || data?.ok === false) {
        setWaitingReply(false);
        const errText = data?.error || 'Haven is finishing another step — please tap again in a moment.';
        showBanner(assistantNameRef.current, errText);
        return { ok: false, error: errText };
      }
      clearPendingConnectState();
      if (data?.stale) {
        const terminalStatus: 'connected' | 'dismissed' =
          data.status === 'connected' ? 'connected' : 'dismissed';
        setWaitingReply(false);
        setMessages((prev) =>
          prev.map((m) =>
            m.connectPrompt?.id === promptId
              ? { ...m, connectPrompt: { ...m.connectPrompt, status: terminalStatus } }
              : m
          )
        );
        return { ok: true, stale: true };
      }
      return { ok: true, stale: false };
    } catch {
      inFlightCardIdsRef.current.delete(promptId);
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
        return { ok: false };
      }
      setWaitingReply(false);
      return { ok: false, error: 'Could not reach Haven right now — please tap again.' };
    }
  };
  resolveConnectRef.current = handleResolveConnect;

  const handleOpenRealConnectFromCard = (card: ConnectPromptCard) => {
    if (card.connectorId === 'calendar' || card.connectorId === 'gmail' || card.connectorId === 'plaid') {
      // ONLY bypass RealConnectModal when THIS exact connect prompt already completed OAuth/Plaid/bank sign-in
      // and merely hit a 409 busy conflict while resuming — NEVER bypass for expired OAuth or adding a 2nd bank!
      if (retryableConnectedPromptIdsRef.current.has(card.id)) {
        return handleResolveConnect(card.id, 'allow');
      }
      setPendingConnectPrompt(card);
      writeStoredPendingConnectPrompt(card.id, card.connectorId);
      setConnectModalMode(card.connectorId);
    } else {
      return handleResolveConnect(card.id, 'allow');
    }
  };

  const handleBackupRestored = (data: {
    profile: UserProfile;
    memory: MemoryItem[];
    brain?: BrainSnapshot;
    activity?: ActivityItem[];
    audit?: PrivacyAuditEntry[];
    ideas?: HavenIdea[];
    vault: VaultEntryMeta[];
    connectors: ConnectorsSnapshot;
    integrations?: IntegrationReadiness;
    messages?: ChatMessage[];
  }) => {
    sessionEpochRef.current += 1;
    brainEpochRef.current += 1;
    profileSaveSeqRef.current += 1;
    profileSaveChainRef.current = Promise.resolve();
    profileSavesInFlightRef.current = 0;
    locationClearEpochRef.current += 1;
    latestWsProfileRef.current = null;
    ideasFetchSeqRef.current += 1;
    if (data.profile) setProfile(data.profile);
    if (data.memory) setMemory(data.memory);
    if (Array.isArray(data.activity)) setActivity(data.activity);
    else setActivity([]);
    setAudit(Array.isArray(data.audit) ? data.audit : []);
    const restoredIdeas = Array.isArray(data.ideas) ? data.ideas : [];
    setIdeas(restoredIdeas);
    setIdeasLoading(false);
    setIdeasError(null);
    if (restoredIdeas.length === 0) {
      setIdeasInvalidationSeq((n) => n + 1);
    }
    inFlightCardIdsRef.current.clear();
    retryableConnectedPromptIdsRef.current.clear();
    brainFetchSeqRef.current += 1;
    setBrainLoading(false);
    setBrainSnapshot(data.brain || null);
    setModalFrame(null);
    setBrowserModalOpen(false);
    setInteractiveConnectSession(null);
    setWaitingReply(false);
    setActivityStatus({ active: false, text: '' });
    setPendingConnectPrompt(null);
    setConnectModalMode(null);
    setVm((prev) => ({
      ...prev,
      vmId: null,
      status: 'sleeping',
      bootedAt: null,
      idleSecondsRemaining: null,
      currentUrl: null,
      currentTitle: null,
      activeDomains: [],
      lastFrame: null,
    }));
    clearStoredPendingConnectPrompt();
    if (data.vault) setVault(data.vault);
    if (data.connectors) setConnectors(data.connectors);
    if (data.integrations) setIntegrations(data.integrations);
    if (Array.isArray(data.messages)) setMessages(data.messages);
  };

  const handleResolveApproval = async (
    approvalId: string,
    decision: 'approve' | 'reject'
  ): Promise<{ ok: boolean; stale?: boolean; error?: string }> => {
    if (inFlightCardIdsRef.current.has(approvalId)) {
      return { ok: true };
    }
    inFlightCardIdsRef.current.add(approvalId);
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    if (decision === 'approve') setWaitingReply(true);
    try {
      const res = await apiFetch(`/api/approval/${approvalId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      if (res.status === 401) {
        inFlightCardIdsRef.current.delete(approvalId);
        if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
          return { ok: false, error: 'Your session expired — please sign in again.' };
        }
        setWaitingReply(false);
        handleSessionExpired(undefined, authAtStart);
        return { ok: false, error: 'Your session expired — please sign in again.' };
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        stale?: boolean;
        status?: 'approved' | 'rejected' | 'pending';
        error?: string;
        pinRequired?: boolean;
      };
      inFlightCardIdsRef.current.delete(approvalId);
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
        return { ok: false };
      }
      if (res.status === 429) {
        setWaitingReply(false);
        const friendly = resolveBrain429Error(data);
        if (!data.pinRequired) showBanner(assistantNameRef.current, friendly);
        return { ok: false, error: friendly };
      }
      if (!res.ok || data.ok === false) {
        setWaitingReply(false);
        const errText = data.error || 'Haven is finishing another step — please tap again in a moment.';
        showBanner(assistantNameRef.current, errText);
        return { ok: false, error: errText };
      }
      if (data.stale) {
        const terminalStatus: 'approved' | 'rejected' =
          data.status === 'approved' ? 'approved' : 'rejected';
        // No new server job was started on stale:true — always release waitingReply so Send never wedges!
        setWaitingReply(false);
        setMessages((prev) =>
          prev.map((m) =>
            m.approval?.id === approvalId
              ? { ...m, approval: { ...m.approval, status: terminalStatus } }
              : m
          )
        );
        return { ok: true, stale: true };
      }
      return { ok: true, stale: false };
    } catch {
      inFlightCardIdsRef.current.delete(approvalId);
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
        return { ok: false };
      }
      setWaitingReply(false);
      const errText = 'Could not reach Haven right now — please tap again.';
      showBanner(assistantNameRef.current, errText);
      return { ok: false, error: errText };
    }
  };

  const handleProactiveAction = async (messageId: string, actionId: string) => {
    const targetMsg = messages.find((m) => m.id === messageId);
    const targetAction = targetMsg?.proactiveActions?.find((a) => a.id === actionId);
    const isPromptAction = targetAction?.kind === 'prompt';
    // Set waitingReply BEFORE the HTTP request for prompt actions so a fast WS response can NEVER arrive first and wedge waitingReply=true!
    if (isPromptAction) {
      setWaitingReply(true);
    }
    const viewport = window.innerWidth < 640 ? 'mobile' : 'desktop';
    let timeZone: string | undefined;
    try {
      timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      // ignore
    }
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    try {
      const res = await apiFetch(`/api/proactive/${encodeURIComponent(messageId)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionId, viewport, ...(timeZone ? { timeZone } : {}) }),
      });
      if (res.status === 401) {
        if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
        if (isPromptAction) setWaitingReply(false);
        handleSessionExpired(undefined, authAtStart);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        pinRequired?: boolean;
        message?: ChatMessage;
        startedTurn?: boolean;
        connectors?: ConnectorsSnapshot;
        memories?: MemoryItem[];
      };
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
      if (res.status === 429) {
        if (isPromptAction) setWaitingReply(false);
        const friendly = resolveBrain429Error(data);
        if (!data.pinRequired) showBanner(assistantNameRef.current, friendly);
        return;
      }
      if (data.message) {
        const updated = data.message;
        setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      }
      if (data.connectors) {
        setConnectors(data.connectors);
      }
      if (Array.isArray(data.memories)) {
        setMemory(data.memories);
      }
      if (!res.ok || data.ok === false) {
        if (isPromptAction) setWaitingReply(false);
        showBanner(
          assistantNameRef.current,
          data.error || 'Could not complete that action right now — please try again.'
        );
        return;
      }
      if (isPromptAction && !data.startedTurn) {
        setWaitingReply(false);
      }
    } catch {
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
      if (isPromptAction) setWaitingReply(false);
      showBanner(assistantNameRef.current, 'Could not complete that action right now — please try again.');
    }
  };

  const handleUnmuteProactiveSender = async (target: string): Promise<boolean> => {
    const res = await authedJsonFetch<{ connectors?: ConnectorsSnapshot; pinRequired?: boolean }>(
      `/api/proactive/muted?target=${encodeURIComponent(target)}`,
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target }),
      },
      'Could not unmute that sender right now.'
    );
    if (res.stale) return false;
    if (!res.ok) {
      if (res.status !== 401 && !(res.status === 429 && res.data.pinRequired)) {
        showBanner(assistantNameRef.current, res.error || 'Could not unmute that sender right now.');
      }
      return false;
    }
    if (res.data.connectors) {
      setConnectors(res.data.connectors);
    }
    return true;
  };

  const handleResolveCredential = async (
    promptId: string,
    payload: { decision: 'approve' | 'reject'; username?: string; password?: string; rememberSession: boolean }
  ): Promise<{ ok: boolean; stale?: boolean; error?: string }> => {
    if (inFlightCardIdsRef.current.has(promptId)) {
      return { ok: true };
    }
    inFlightCardIdsRef.current.add(promptId);
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    if (payload.decision === 'approve') setWaitingReply(true);
    try {
      const res = await apiFetch(`/api/credential-prompt/${promptId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        inFlightCardIdsRef.current.delete(promptId);
        if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
          return { ok: false, error: 'Your session expired — please sign in again.' };
        }
        setWaitingReply(false);
        handleSessionExpired(undefined, authAtStart);
        return { ok: false, error: 'Your session expired — please sign in again.' };
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        stale?: boolean;
        status?: 'approved' | 'rejected' | 'pending';
        error?: string;
        pinRequired?: boolean;
      };
      inFlightCardIdsRef.current.delete(promptId);
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
        return { ok: false };
      }
      if (res.status === 429) {
        setWaitingReply(false);
        const friendly = resolveBrain429Error(data);
        if (!data.pinRequired) showBanner(assistantNameRef.current, friendly);
        return { ok: false, error: friendly };
      }
      if (!res.ok || data.ok === false) {
        setWaitingReply(false);
        const errText = data.error || 'Haven is finishing another step — please tap again in a moment.';
        showBanner(assistantNameRef.current, errText);
        return { ok: false, error: errText };
      }
      if (data.stale) {
        const terminalStatus: 'approved' | 'rejected' =
          data.status === 'approved' ? 'approved' : 'rejected';
        // No new server job was started on stale:true — always release waitingReply so Send never wedges!
        setWaitingReply(false);
        setMessages((prev) =>
          prev.map((m) =>
            m.credentialPrompt?.id === promptId
              ? { ...m, credentialPrompt: { ...m.credentialPrompt, status: terminalStatus } }
              : m
          )
        );
        return { ok: true, stale: true };
      }
      return { ok: true, stale: false };
    } catch {
      inFlightCardIdsRef.current.delete(promptId);
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
        return { ok: false };
      }
      setWaitingReply(false);
      const errText = 'Could not reach Haven right now — please tap again.';
      showBanner(assistantNameRef.current, errText);
      return { ok: false, error: errText };
    }
  };

  const handleResolveTwoFactor = async (
    promptId: string,
    payload: { decision: 'submit' | 'approved_push' | 'cancel'; code?: string; trustDevice: boolean }
  ): Promise<{ ok: boolean; stale?: boolean; error?: string }> => {
    if (inFlightCardIdsRef.current.has(promptId)) {
      return { ok: true };
    }
    inFlightCardIdsRef.current.add(promptId);
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    if (payload.decision === 'submit' || payload.decision === 'approved_push') setWaitingReply(true);
    try {
      const res = await apiFetch(`/api/two-factor/${promptId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        if (epoch === sessionEpochRef.current && !pinRequiredRef.current) {
          setWaitingReply(false);
          handleSessionExpired(undefined, authAtStart);
        }
        return { ok: false, error: 'Your session expired — please sign in again.' };
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        stale?: boolean;
        error?: string;
        pinRequired?: boolean;
      };
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
        return { ok: false };
      }
      if (res.status === 429) {
        setWaitingReply(false);
        const friendly = resolveBrain429Error(data);
        return { ok: false, error: friendly };
      }
      if (!res.ok || data.ok === false) {
        setWaitingReply(false);
        return {
          ok: false,
          error:
            data.error ||
            (res.status === 401
              ? 'Your session expired — please refresh and unlock Haven.'
              : 'Couldn’t send verification — please try again.'),
        };
      }
      if (data.stale) {
        setWaitingReply(false);
        setMessages((prev) =>
          prev.map((m) =>
            m.twoFactorPrompt?.id === promptId
              ? { ...m, twoFactorPrompt: { ...m.twoFactorPrompt, status: 'cancelled' } }
              : m
          )
        );
        return {
          ok: false,
          stale: true,
          error: 'That verification prompt expired — ask Haven to try again.',
        };
      }
      return { ok: true };
    } catch {
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
        return { ok: false };
      }
      setWaitingReply(false);
      return { ok: false, error: 'Network hiccup — please check your connection and try again.' };
    } finally {
      inFlightCardIdsRef.current.delete(promptId);
    }
  };

  const toggleTakeoverInternal = async (active: boolean): Promise<boolean> => {
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    try {
      const res = await apiFetch('/api/vm/takeover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active }),
      });
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return false;
      if (res.status === 401) {
        handleSessionExpired(undefined, authAtStart);
        return false;
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        frame?: BrowserFrame;
        vm?: VMState;
        error?: string;
        pinRequired?: boolean;
      };
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return false;
      if (res.status === 429) {
        const friendly = resolveBrain429Error(data);
        if (!data.pinRequired) showBanner(assistantNameRef.current, friendly);
        return false;
      }
      if (!res.ok || data.ok === false) {
        showBanner(assistantNameRef.current, data.error || 'Could not switch browser control right now.');
        return false;
      }
      if (data.frame) setModalFrame(data.frame);
      if (data.vm) setVm(data.vm);
      return true;
    } catch {
      if (epoch === sessionEpochRef.current && !pinRequiredRef.current) {
        showBanner(assistantNameRef.current, 'Could not reach Haven to switch browser control right now.');
      }
      return false;
    }
  };

  const handleToggleTakeover = async (active: boolean): Promise<void> => {
    await toggleTakeoverInternal(active);
  };

  const handleSendVmInput = async (payload: Record<string, unknown>) => {
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    try {
      const res = await apiFetch('/api/vm/input', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
      if (res.status === 401) {
        handleSessionExpired(undefined, authAtStart);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        frame?: BrowserFrame;
        error?: string;
        pinRequired?: boolean;
      };
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
      if (res.status === 429) {
        const friendly = resolveBrain429Error(data);
        if (!data.pinRequired) showBanner(assistantNameRef.current, friendly);
        return;
      }
      if (res.ok && data.frame) setModalFrame(data.frame);
    } catch {
      // transient input failure; user can tap/type again
    }
  };

  const handleShredVm = async () => {
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    const wasInteractiveConnect = interactiveConnectSession?.mode === 'connect';
    try {
      const res = await apiFetch('/api/vm/shred', { method: 'POST' });
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
      if (res.status === 401) {
        handleSessionExpired(undefined, authAtStart);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        vm?: VMState;
        error?: string;
        pinRequired?: boolean;
      };
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
      if (res.status === 429) {
        const friendly = resolveBrain429Error(data);
        if (!data.pinRequired) showBanner(assistantNameRef.current, friendly);
        return;
      }
      if (data.vm) setVm(data.vm);
      if (!res.ok || data.ok === false) {
        showBanner(
          assistantNameRef.current,
          data.error || 'Could not confirm full browser erase — please try again.'
        );
        return;
      }
      if (wasInteractiveConnect) {
        setPendingConnectPrompt(null);
        clearStoredPendingConnectPrompt();
      }
      setModalFrame(null);
      setInteractiveConnectSession(null);
      setBrowserModalOpen(false);
    } catch {
      if (epoch === sessionEpochRef.current && !pinRequiredRef.current) {
        showBanner(assistantNameRef.current, 'Could not reach Haven to erase the browser — please try again.');
      }
    }
  };

  const handleStartInteractiveBank = async (
    bank: InteractiveBankTarget & { credentialPromptId?: string }
  ) => {
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    const viewport = window.innerWidth < 640 ? 'mobile' : 'desktop';
    const res = await apiFetch('/api/connect/bank/interactive-open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...bank, viewport }),
    });
    if (res.status === 401) {
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) {
        throw new Error('Your session expired — please sign in again.');
      }
      handleSessionExpired(undefined, authAtStart);
      throw new Error('Your session expired — please sign in again.');
    }
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      pinRequired?: boolean;
      vm?: VMState;
      frame?: BrowserFrame;
      resumeMode?: boolean;
    };
    if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
    if (res.status === 429) {
      const friendly = resolveBrain429Error(data);
      throw new Error(friendly);
    }
    if (!res.ok) {
      throw new Error(data.error || `Could not open ${bank.siteName} right now.`);
    }
    if (data.vm) setVm(data.vm);
    if (data.frame) setModalFrame(data.frame);
    setConnectModalMode(null);
    setInteractiveConnectSession({
      siteName: bank.siteName,
      domain: bank.domain,
      mode: data.resumeMode ? 'resume' : 'connect',
    });
    setBrowserModalOpen(true);
  };

  const handleCompleteInteractiveBank = async (): Promise<string | null> => {
    if (!interactiveConnectSession) return null;
    const target = interactiveConnectSession;
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    if (target.mode === 'resume') {
      const res = await apiFetch('/api/vm/resume-after-signin', { method: 'POST' });
      if (res.status === 401) {
        if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return null;
        handleSessionExpired(undefined, authAtStart);
        return 'Your session expired — please sign in again.';
      }
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        pinRequired?: boolean;
        entries?: VaultEntryMeta[];
        vm?: VMState;
      };
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return null;
      if (res.status === 429) {
        return resolveBrain429Error(data);
      }
      if (!res.ok) {
        return data.error || `Finish signing in to ${target.siteName} first, then tap again.`;
      }
      if (data.entries) setVault(data.entries);
      if (data.vm) setVm(data.vm);
      setInteractiveConnectSession(null);
      setBrowserModalOpen(false);
      return null;
    }
    const res = await apiFetch('/api/connect/bank/interactive-save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteName: target.siteName, domain: target.domain }),
    });
    if (res.status === 401) {
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return null;
      handleSessionExpired(undefined, authAtStart);
      return 'Your session expired — please sign in again.';
    }
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      pinRequired?: boolean;
      entries?: VaultEntryMeta[];
      vm?: VMState;
    };
    if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return null;
    if (res.status === 429) {
      return resolveBrain429Error(data);
    }
    if (!res.ok) {
      return data.error || `Finish signing in to ${target.siteName} first, then tap Save.`;
    }
    if (data.entries) {
      setVault(data.entries);
      clearIdeasUiState();
    }
    if (data.vm) setVm(data.vm);
    setInteractiveConnectSession(null);
    setBrowserModalOpen(false);
    showBanner(
      assistantNameRef.current,
      `${target.siteName} connected privately in your workspace — zero password stored.`
    );
    // If interactive bank connect was opened from an in-chat Plaid connect card, automatically resolve it & resume!
    // (handleResolveConnect clears pendingConnectPrompt & storage ONLY once the server accepts!)
    const pendingId =
      pendingConnectPrompt?.connectorId === 'plaid'
        ? pendingConnectPrompt.id
        : readStoredPendingConnectPrompt(['plaid']);
    if (pendingId) {
      void handleResolveConnect(pendingId, 'allow');
    }
    return null;
  };

  const handleCloseBrowserModal = async () => {
    if (closingBrowserModalRef.current) return;
    const wasTakeover = vm.status === 'takeover';
    const wasInteractiveConnect = interactiveConnectSession?.mode === 'connect';
    if (!wasInteractiveConnect && !wasTakeover) {
      setBrowserModalOpen(false);
      setInteractiveConnectSession(null);
      return;
    }
    closingBrowserModalRef.current = true;
    const epoch = sessionEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    try {
      if (wasInteractiveConnect) {
        const res = await apiFetch('/api/vm/shred', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ keepSavedSessions: true }),
        });
        if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
        if (res.status === 401) {
          handleSessionExpired(undefined, authAtStart);
          return;
        }
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          vm?: VMState;
          error?: string;
          pinRequired?: boolean;
        };
        if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
        if (res.status === 429) {
          const friendly = resolveBrain429Error(data);
          if (!data.pinRequired) showBanner(assistantNameRef.current, friendly);
          return;
        }
        if (data.vm) setVm(data.vm);
        if (!res.ok || data.ok === false) {
          showBanner(
            assistantNameRef.current,
            data.error || 'Could not close the private sign-in window yet — please try again.'
          );
          return;
        }
        setPendingConnectPrompt(null);
        clearStoredPendingConnectPrompt();
        setModalFrame(null);
        setInteractiveConnectSession(null);
        setBrowserModalOpen(false);
        return;
      }
      const returned = await toggleTakeoverInternal(false);
      if (epoch !== sessionEpochRef.current || pinRequiredRef.current) return;
      if (!returned) return;
      setInteractiveConnectSession(null);
      setBrowserModalOpen(false);
    } catch {
      if (epoch === sessionEpochRef.current && !pinRequiredRef.current) {
        showBanner(
          assistantNameRef.current,
          'Could not reach Haven to close the private browser — please try again.'
        );
      }
    } finally {
      closingBrowserModalRef.current = false;
    }
  };

  const handleOpenManualSignIn = async (
    site: { siteName: string; domain: string },
    frame?: BrowserFrame
  ) => {
    const ok = await toggleTakeoverInternal(true);
    if (!ok) return;
    if (frame) setModalFrame((prev) => prev || frame);
    setInteractiveConnectSession({ siteName: site.siteName, domain: site.domain, mode: 'resume' });
    setBrowserModalOpen(true);
  };

  const handleOpenBrowser = async (frame?: BrowserFrame, startTakeover = false) => {
    if (startTakeover) {
      const ok = await toggleTakeoverInternal(true);
      if (!ok) return;
      if (frame) setModalFrame((prev) => prev || frame);
    } else if (frame) {
      setModalFrame(frame);
    }
    setBrowserModalOpen(true);
  };

  const handleToggleConnector = async (id: ConnectorId, enabled: boolean) => {
    const res = await authedJsonFetch<{ connectors?: ConnectorsSnapshot }>(
      `/api/connectors/${encodeURIComponent(id)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      },
      'Could not update that app right now — please try again.'
    );
    if (!res.ok) {
      throw new Error(res.error || 'Could not update that app right now — please try again.');
    }
    if (res.data.connectors) setConnectors(res.data.connectors);
    if (!enabled) {
      clearIdeasUiState();
    }
  };

  const handleSaveConfig = async (patch: Partial<EngineConfigClient>) => {
    const res = await authedJsonFetch<{ config?: EngineConfigClient }>(
      '/api/config',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      },
      'Could not save settings right now — please try again.'
    );
    if (!res.ok) {
      throw new Error(res.error || 'Could not save settings right now — please try again.');
    }
    if (res.data.config) setConfig(res.data.config);
  };

  const handleTestConfig = async (patch: Partial<EngineConfigClient>) => {
    const res = await authedJsonFetch<{ ok?: boolean; message?: string; models?: string[] }>(
      '/api/config/test',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      },
      'Could not test connection right now — please try again.'
    );
    if (!res.ok) {
      return {
        ok: false,
        message: res.data.message || res.error || 'Could not test connection right now.',
        models: res.data.models,
      };
    }
    return {
      ok: Boolean(res.data.ok),
      message: res.data.message || (res.data.ok ? 'Connected!' : 'Could not connect.'),
      models: res.data.models,
    };
  };

  const handleAddVaultEntry = async (entry: {
    label: string;
    vaultRef: string;
    pinnedDomains: string[];
    fields: Record<string, string>;
  }) => {
    const res = await authedJsonFetch<{ entries?: VaultEntryMeta[] }>(
      '/api/vault',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
      },
      'Could not save that login right now.'
    );
    if (!res.ok) {
      throw new Error(res.error || 'Could not save that login right now.');
    }
    if (res.data.entries) setVault(res.data.entries);
    clearIdeasUiState();
  };

  const handleDeleteVaultEntry = async (id: string) => {
    const res = await authedJsonFetch<{ entries?: VaultEntryMeta[] }>(
      `/api/vault/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      'Could not remove that login right now.'
    );
    if (!res.ok) {
      throw new Error(res.error || 'Could not remove that login right now.');
    }
    if (res.data.entries) setVault(res.data.entries);
    clearIdeasUiState();
  };

  const handleAddMemory = async (item: {
    category: MemoryCategory;
    title: string;
    detail: string;
    goalArea?: GoalArea;
    subject?: string;
    relevantDate?: string;
  }) => {
    const res = await authedJsonFetch<{ items?: MemoryItem[] }>(
      '/api/memory',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      },
      'Could not save that note.'
    );
    if (!res.ok) {
      throw new Error(res.error || 'Could not save that note.');
    }
    if (res.data.items) setMemory(res.data.items);
  };

  const handleUpdateMemory = async (
    id: string,
    patch: {
      category?: MemoryCategory;
      title?: string;
      detail?: string;
      goalArea?: GoalArea | null;
      subject?: string | null;
      relevantDate?: string | null;
      status?: 'active' | 'done' | null;
      needsDetail?: string | null;
    }
  ) => {
    const res = await authedJsonFetch<{ items?: MemoryItem[] }>(
      `/api/memory/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      },
      'Could not update that note.'
    );
    if (!res.ok) {
      throw new Error(res.error || 'Could not update that note.');
    }
    if (res.data.items) setMemory(res.data.items);
    clearIdeasUiState();
  };

  const handleDeleteMemory = async (id: string) => {
    const res = await authedJsonFetch<{ items?: MemoryItem[] }>(
      `/api/memory/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      'Could not remove that note.'
    );
    if (!res.ok) {
      throw new Error(res.error || 'Could not remove that note.');
    }
    if (res.data.items) setMemory(res.data.items);
    clearIdeasUiState();
  };

  const handleLoadIdeas = useCallback(async () => {
    const epoch = brainEpochRef.current;
    const seq = ++ideasFetchSeqRef.current;
    setIdeasLoading(true);
    setIdeasError(null);
    try {
      const res = await authedJsonFetch<{ ideas?: HavenIdea[]; pinRequired?: boolean }>(
        '/api/ideas',
        undefined,
        'Could not load ideas right now.'
      );
      if (epoch !== brainEpochRef.current || seq !== ideasFetchSeqRef.current || res.stale || pinRequiredRef.current) return;
      if (res.status === 401 || (res.status === 429 && res.data.pinRequired)) return;
      if (!res.ok) {
        setIdeasError(res.error || 'Could not load ideas right now.');
        return;
      }
      if (Array.isArray(res.data.ideas)) {
        setIdeas(res.data.ideas);
      }
    } finally {
      if (epoch === brainEpochRef.current && seq === ideasFetchSeqRef.current) {
        setIdeasLoading(false);
      }
    }
  }, [authedJsonFetch]);

  const handleRefreshIdeas = useCallback(async () => {
    const epoch = brainEpochRef.current;
    const seq = ++ideasFetchSeqRef.current;
    setIdeasLoading(true);
    setIdeasError(null);
    try {
      const res = await authedJsonFetch<{ ideas?: HavenIdea[]; pinRequired?: boolean }>(
        '/api/ideas/refresh',
        { method: 'POST' },
        'Could not refresh ideas right now.'
      );
      if (epoch !== brainEpochRef.current || seq !== ideasFetchSeqRef.current || res.stale || pinRequiredRef.current) return;
      if (res.status === 401 || (res.status === 429 && res.data.pinRequired)) return;
      if (!res.ok) {
        setIdeasError(res.error || 'Could not refresh ideas right now.');
        return;
      }
      if (Array.isArray(res.data.ideas)) {
        setIdeas(res.data.ideas);
      }
    } finally {
      if (epoch === brainEpochRef.current && seq === ideasFetchSeqRef.current) {
        setIdeasLoading(false);
      }
    }
  }, [authedJsonFetch]);

  const handleDismissIdea = useCallback(async (id: string) => {
    const epoch = brainEpochRef.current;
    const seq = ++ideasFetchSeqRef.current;
    setIdeasError(null);
    const res = await authedJsonFetch<{ ideas?: HavenIdea[]; pinRequired?: boolean }>(
      `/api/ideas/${encodeURIComponent(id)}/dismiss`,
      { method: 'POST' },
      'Could not dismiss that idea right now.'
    );
    if (epoch !== brainEpochRef.current || seq !== ideasFetchSeqRef.current || res.stale || pinRequiredRef.current) return;
    if (res.status === 401 || (res.status === 429 && res.data.pinRequired)) return;
    if (!res.ok) {
      setIdeasError(res.error || 'Could not dismiss that idea right now.');
      return;
    }
    if (Array.isArray(res.data.ideas)) {
      setIdeasLoading(false);
      setIdeas(res.data.ideas);
    }
  }, [authedJsonFetch]);

  const handleRunIdea = useCallback(async (idea: HavenIdea) => {
    const epoch = sessionEpochRef.current;
    const alreadyWaiting = waitingReplyRef.current;
    if (!alreadyWaiting) setWaitingReply(true);
    const viewport = window.innerWidth < 640 ? 'mobile' : 'desktop';
    let timeZone: string | undefined;
    try {
      timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      // ignore
    }
    const res = await authedJsonFetch<{ pinRequired?: boolean }>(
      `/api/ideas/${encodeURIComponent(idea.id)}/run`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ viewport, ...(timeZone ? { timeZone } : {}) }),
      },
      'Could not start that idea right now.'
    );
    if (res.stale || epoch !== sessionEpochRef.current) return;
    if (pinRequiredRef.current || res.status === 401 || (res.status === 429 && res.data.pinRequired)) {
      if (!alreadyWaiting) setWaitingReply(false);
      return;
    }
    if (!res.ok) {
      if (!alreadyWaiting) setWaitingReply(false);
      throw new Error(res.error || 'Could not start that idea right now.');
    }
    setActiveView('chat');
    setUnreadProactive(false);
  }, [authedJsonFetch]);

  const fetchBrainSnapshot = async () => {
    const epoch = brainEpochRef.current;
    const seq = ++brainFetchSeqRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    setBrainLoading(true);
    setBrainError(null);
    try {
      const res = await apiFetch('/api/brain');
      const data = await res.json().catch(() => ({}));
      if (epoch !== brainEpochRef.current || seq !== brainFetchSeqRef.current || pinRequiredRef.current) return;
      if (res.status === 401) {
        handleSessionExpired(undefined, authAtStart);
        return;
      }
      if (res.status === 429) {
        const friendly = resolveBrain429Error(data);
        if (data.pinRequired) return;
        throw new Error(friendly);
      }
      if (!res.ok) {
        throw new Error(data.error || 'Could not load brain notes right now.');
      }
      setBrainSnapshot(data as BrainSnapshot);
    } catch (err) {
      if (epoch !== brainEpochRef.current || seq !== brainFetchSeqRef.current || pinRequiredRef.current) return;
      setBrainError(formatBrainNetworkError(err, 'Could not load brain notes right now.'));
    } finally {
      if (epoch === brainEpochRef.current && seq === brainFetchSeqRef.current) {
        setBrainLoading(false);
      }
    }
  };

  const handleOpenBrainInspector = (initialPath?: string) => {
    setBrainInitialPath(initialPath || 'MEMORY.md');
    setBrainOpen(true);
    void fetchBrainSnapshot();
  };

  const handleSweepBrain = async (): Promise<{
    deleted: number;
    updated: number;
    linked: number;
    merged: number;
  }> => {
    const epoch = brainEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    let res: Response;
    try {
      res = await apiFetch('/api/brain/sweep', {
        method: 'POST',
      });
    } catch (err) {
      throw new Error(formatBrainNetworkError(err, 'Could not organize your notes right now.'));
    }
    const data = await res.json().catch(() => ({}));
    if (epoch !== brainEpochRef.current || pinRequiredRef.current) {
      throw new Error('Your session changed — please sign in again.');
    }
    if (res.status === 401) {
      handleSessionExpired(undefined, authAtStart);
      throw new Error('Your session expired — please sign in again.');
    }
    if (res.status === 429) {
      throw new Error(resolveBrain429Error(data));
    }
    if (!res.ok) {
      throw new Error(data.error || 'Could not organize your notes right now.');
    }
    if (data.brain) {
      brainFetchSeqRef.current += 1;
      setBrainLoading(false);
      setBrainSnapshot(data.brain as BrainSnapshot);
    }
    if (Array.isArray(data.memory)) setMemory(data.memory as MemoryItem[]);
    const sweepCounts = {
      deleted: Number(data.result?.deleted || 0),
      updated: Number(data.result?.updated || 0),
      linked: Number(data.result?.linked || 0),
      merged: Number(data.result?.merged || 0),
    };
    if (sweepCounts.deleted + sweepCounts.updated + sweepCounts.merged > 0) {
      clearIdeasUiState();
    }
    return sweepCounts;
  };

  const handleSaveBrainNote = async (
    notePath: string,
    content: string,
    opts?: { createOnly?: boolean }
  ) => {
    const epoch = brainEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    let res: Response;
    try {
      res = await apiFetch('/api/brain/note', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: notePath,
          content,
          ...(opts?.createOnly ? { createOnly: true } : {}),
        }),
      });
    } catch (err) {
      throw new Error(formatBrainNetworkError(err, 'Could not save this note.'));
    }
    const data = await res.json().catch(() => ({}));
    if (epoch !== brainEpochRef.current || pinRequiredRef.current) {
      throw new Error('Your session changed — please sign in again.');
    }
    if (res.status === 401) {
      handleSessionExpired(undefined, authAtStart);
      throw new Error('Your session expired — please sign in again.');
    }
    if (res.status === 429) {
      throw new Error(resolveBrain429Error(data));
    }
    if (!res.ok) {
      throw new Error(data.error || 'Could not save this note.');
    }
    if (data.brain) {
      brainFetchSeqRef.current += 1;
      setBrainLoading(false);
      setBrainSnapshot(data.brain as BrainSnapshot);
    }
    if (Array.isArray(data.memory)) setMemory(data.memory as MemoryItem[]);
    clearIdeasUiState();
  };

  const handleDeleteBrainNote = async (notePath: string) => {
    const epoch = brainEpochRef.current;
    const authAtStart = getAuthCredentialSnapshot();
    let res: Response;
    try {
      res = await apiFetch('/api/brain/note', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: notePath }),
      });
    } catch (err) {
      throw new Error(formatBrainNetworkError(err, 'Could not delete this note.'));
    }
    const data = await res.json().catch(() => ({}));
    if (epoch !== brainEpochRef.current || pinRequiredRef.current) {
      throw new Error('Your session changed — please sign in again.');
    }
    if (res.status === 401) {
      handleSessionExpired(undefined, authAtStart);
      throw new Error('Your session expired — please sign in again.');
    }
    if (res.status === 429) {
      throw new Error(resolveBrain429Error(data));
    }
    if (!res.ok) {
      throw new Error(data.error || 'Could not delete this note.');
    }
    if (data.brain) {
      brainFetchSeqRef.current += 1;
      setBrainLoading(false);
      setBrainSnapshot(data.brain as BrainSnapshot);
    }
    if (Array.isArray(data.memory)) setMemory(data.memory as MemoryItem[]);
    if (data.deleted) clearIdeasUiState();
  };

  const handleDeleteCustomRule = async (id: string) => {
    const epoch = brainEpochRef.current;
    const res = await authedJsonFetch<{ brain?: BrainSnapshot }>(
      `/api/brain/rules/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      'Could not remove that preference right now.'
    );
    if (res.stale || epoch !== brainEpochRef.current || pinRequiredRef.current) return;
    if (!res.ok) {
      throw new Error(res.error || 'Could not remove that preference right now.');
    }
    if (res.data.brain) {
      brainFetchSeqRef.current += 1;
      setBrainLoading(false);
      setBrainSnapshot(res.data.brain);
    }
    clearIdeasUiState();
  };

  const handleResetCustomRules = async (section: GuideSection | 'all') => {
    const epoch = brainEpochRef.current;
    const res = await authedJsonFetch<{ brain?: BrainSnapshot }>(
      '/api/brain/rules/reset',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ section }),
      },
      'Could not reset those preferences right now.'
    );
    if (res.stale || epoch !== brainEpochRef.current || pinRequiredRef.current) return;
    if (!res.ok) {
      throw new Error(res.error || 'Could not reset those preferences right now.');
    }
    if (res.data.brain) {
      brainFetchSeqRef.current += 1;
      setBrainLoading(false);
      setBrainSnapshot(res.data.brain);
    }
    clearIdeasUiState();
  };

  useEffect(() => {
    return () => {
      if (msgJumpScrollTimerRef.current) window.clearTimeout(msgJumpScrollTimerRef.current);
      if (msgJumpGuardTimerRef.current) window.clearTimeout(msgJumpGuardTimerRef.current);
      if (msgHighlightTimerRef.current) window.clearTimeout(msgHighlightTimerRef.current);
      if (chatFocusTimerRef.current) window.clearTimeout(chatFocusTimerRef.current);
    };
  }, []);

  const startChatWithTemplate = (promptText: string) => {
    setInput(promptText);
    setActiveView('chat');
    if (chatFocusTimerRef.current) window.clearTimeout(chatFocusTimerRef.current);
    chatFocusTimerRef.current = window.setTimeout(() => {
      chatFocusTimerRef.current = null;
      const el = chatInputRef.current;
      if (!el) return;
      el.focus();
      try {
        el.setSelectionRange(promptText.length, promptText.length);
      } catch {
        // ignore selection errors on older browsers
      }
    }, 60);
  };

  const openHavenHub = (tab: HavenHubTab = 'settings') => {
    setHavenTab(tab);
    setActiveView('haven');
    if (tab === 'mind' && !brainSnapshot && !brainLoading) {
      void fetchBrainSnapshot();
    }
  };

  const handleSelectHavenTab = (tab: HavenHubTab) => {
    setHavenTab(tab);
    if (tab === 'mind' && !brainSnapshot && !brainLoading) {
      void fetchBrainSnapshot();
    }
  };

  const handleJumpToMessage = (messageId: string) => {
    jumpingToMsgRef.current = true;
    setActiveView('chat');
    if (msgJumpScrollTimerRef.current) window.clearTimeout(msgJumpScrollTimerRef.current);
    if (msgJumpGuardTimerRef.current) window.clearTimeout(msgJumpGuardTimerRef.current);
    if (msgHighlightTimerRef.current) window.clearTimeout(msgHighlightTimerRef.current);
    setHighlightedMsgId(messageId);
    msgJumpScrollTimerRef.current = window.setTimeout(() => {
      messageRefs.current.get(messageId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      msgJumpScrollTimerRef.current = null;
      msgJumpGuardTimerRef.current = window.setTimeout(() => {
        jumpingToMsgRef.current = false;
        msgJumpGuardTimerRef.current = null;
      }, 260);
    }, 90);
    msgHighlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMsgId((cur) => (cur === messageId ? null : cur));
      msgHighlightTimerRef.current = null;
    }, 2200);
  };

  const handleMenuNavigate = (dest: NavDestination) => {
    if (dest === 'chat') {
      setActiveView('chat');
    } else if (dest === 'goals') {
      setActiveView('goals');
    } else if (dest === 'ideas') {
      setActiveView('ideas');
    } else if (dest === 'apps') {
      setActiveView('apps');
    } else if (dest === 'logins') {
      setActiveView('logins');
    } else if (dest === 'privacy') {
      setActiveView('privacy');
    }
  };

  const vmIsLive =
    vm.status === 'takeover' ||
    vm.status === 'waiting_approval' ||
    (!vm.silent && vm.status === 'active' && Boolean(activityStatus.active && vm.lastFrame));
  const showStarters = messages.filter((m) => m.sender === 'user').length === 0;
  const isLarge = profile.textSize === 'large';
  const assistantName = profile.assistantName || 'Haven';
  const savedBanks = countSavedBanksInVault(vault);
  const connectedCount =
    connectors.connectors.filter((c) => c.connected && c.id !== 'plaid').length +
    (savedBanks.length > 0 || connectors.connectors.some((c) => c.id === 'plaid' && c.connected) ? 1 : 0);

  const starterSuggestions = (() => {
    const dynamic: Array<{ emoji: string; label: string; text: string }> = [];
    if (connectors.connectors.some((c) => c.id === 'calendar' && c.connected)) {
      dynamic.push({ emoji: '📅', label: 'Upcoming calendar', text: 'What is coming up on my calendar?' });
    }
    if (connectors.connectors.some((c) => c.id === 'gmail' && c.connected)) {
      dynamic.push({ emoji: '✉️', label: 'Recent emails', text: 'Summarize my most recent emails' });
    }
    if (savedBanks.length > 0) {
      const bankTitle = savedBanks[0].label.replace(/\s+Login$/i, '');
      dynamic.push({
        emoji: '🏦',
        label: `Check ${bankTitle}`,
        text: `Can you check my ${bankTitle} account?`,
      });
    }
    return [...dynamic, ...DEFAULT_STARTERS].slice(0, 4);
  })();

  const isWorking =
    activityStatus.active ||
    waitingReply ||
    vm.status === 'booting' ||
    vm.status === 'waiting_approval' ||
    vm.status === 'takeover' ||
    vm.status === 'shredding';

  const subtitle = () => {
    if (activityStatus.active && activityStatus.text) return activityStatus.text;
    if (vm.status === 'booting') return vm.silent ? '🔍 Looking that up…' : 'Opening private browser…';
    if (vm.status === 'waiting_approval') return '✋ Waiting for your okay';
    if (vm.status === 'takeover') return 'You’re in control';
    if (vm.status === 'shredding') return vm.silent ? '✍️ Wrapping up…' : 'Closing private browser…';
    if (vm.status === 'active' && activityStatus.active) return '🔍 Checking online…';
    if (waitingReply) return '💭 Thinking…';
    return 'Online';
  };

  const statusText = subtitle();
  const statusHasLeadingEmoji = /^[\p{Extended_Pictographic}]/u.test(statusText);

  const currentNavDestination: NavDestination | null =
    activeView === 'haven' ? null : activeView;

  const memoryCategoryById = new Map<string, MemoryCategory>();
  for (const m of memory) {
    memoryCategoryById.set(m.id, m.category);
  }
  const activeGoalsCount = memory.filter(
    (m) => (m.category === 'goal' || m.category === 'task') && m.status !== 'done'
  ).length;

  if (!bootstrapped) {
    return (
      <div className="h-[100dvh] w-full bg-[#F6F4EF] flex items-center justify-center">
        <HavenAvatar size="lg" styleVariant={profile.avatarStyle} mood="idle" />
      </div>
    );
  }

  const handleSignInWorkspace = async (params: {
    handle?: string;
    passcode: string;
  }): Promise<{ ok: boolean; error?: string }> => {
    setPinError(null);
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          handle: params.handle?.trim() || undefined,
          pin: params.passcode.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, error: data.error || 'That passcode didn’t match. Try again.' };
      }
      if (data.token) {
        setSessionToken(data.token);
        setAccessPin('');
      } else {
        setAccessPin(params.passcode.trim());
      }
      clearPendingPasswordReset();
      pendingPasswordResetRef.current = null;
      setPendingPasswordReset(null);
      sessionEpochRef.current += 1;
      closeActiveWs();
      clearWorkspaceSessionState({ nextAccount: data.account || null });
      setSignInPromptOpen(false);
      // Wait for bootstrap effect to hydrate profile.onboardingCompleted + flip pinRequired(false) atomically (zero flash!)
      setBootstrapTick((t) => t + 1);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Could not reach Haven right now — please try again.' };
    }
  };

  const handleRequestPasswordReset = async (
    email: string
  ): Promise<{ ok: boolean; message?: string; emailAvailable?: boolean; error?: string }> => {
    try {
      const appUrl =
        typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : undefined;
      const res = await apiFetch('/api/auth/password-reset/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim().toLowerCase(), appUrl }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, error: data.error || 'Could not send a reset code right now. Please try again.' };
      }
      return {
        ok: true,
        message: typeof data.message === 'string' ? data.message : undefined,
        emailAvailable: typeof data.emailAvailable === 'boolean' ? data.emailAvailable : undefined,
      };
    } catch {
      return { ok: false, error: 'Could not reach Haven right now — please try again.' };
    }
  };

  const handleConfirmPasswordReset = async (params: {
    email: string;
    code: string;
    newPasscode: string;
  }): Promise<{ ok: boolean; error?: string }> => {
    setPinError(null);
    try {
      const res = await apiFetch('/api/auth/password-reset/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: params.email.trim(),
          code: params.code.trim(),
          newPasscode: params.newPasscode.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          error: data.error || 'That reset code is invalid or expired. Request a new code and try again.',
        };
      }
      clearPendingPasswordReset();
      pendingPasswordResetRef.current = null;
      setPendingPasswordReset(null);
      if (data.token) {
        setSessionToken(data.token);
        setAccessPin('');
      }
      sessionEpochRef.current += 1;
      closeActiveWs();
      clearWorkspaceSessionState({ nextAccount: data.account || null });
      setSignInPromptOpen(false);
      setBootstrapTick((t) => t + 1);
      showBanner(assistantNameRef.current, 'Passcode updated — welcome back!');
      return { ok: true };
    } catch {
      return { ok: false, error: 'Could not reach Haven right now — please try again.' };
    }
  };

  const handleRegisterWorkspace = async (params: {
    name: string;
    handle: string;
    passcode: string;
    textSize?: 'normal' | 'large';
  }): Promise<{ ok: boolean; error?: string }> => {
    setPinError(null);
    try {
      const res = await apiFetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: params.name.trim(),
          handle: (params.handle.trim() || params.name.trim()).toLowerCase(),
          passcode: params.passcode.trim(),
          ...(regInvite.trim() ? { inviteCode: regInvite.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, error: data.error || 'Could not create your private Haven.' };
      }
      if (data.token) {
        setSessionToken(data.token);
        setAccessPin('');
      }
      clearPendingInviteCode();
      clearPendingPasswordReset();
      pendingPasswordResetRef.current = null;
      setPendingPasswordReset(null);
      sessionEpochRef.current += 1;
      closeActiveWs();
      clearWorkspaceSessionState({
        keepTextSize: params.textSize === 'large' ? 'large' : 'normal',
        nextAccount: data.account || null,
        nextUserName: params.name.trim(),
      });
      // Persist guest-selected AA Large text size BEFORE bootstrapTick fetches /api/bootstrap (zero race!)
      if (params.textSize === 'large') {
        await apiFetch('/api/profile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ textSize: 'large' }),
        }).catch(() => {});
      }
      setSignInPromptOpen(false);
      setPinLocked(false);
      setBootstrapTick((t) => t + 1);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Could not reach Haven right now — please try again.' };
    }
  };

  const handleSignOut = async () => {
    // Sever Web Push subscription from this workspace BEFORE clearing session auth so a shared/switched browser NEVER receives this account's proactive alerts!
    try {
      if ('serviceWorker' in navigator && 'PushManager' in window) {
        const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
        const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
        if (sub) {
          let abortTimer: number | undefined;
          try {
            await Promise.race([
              apiFetch('/api/push/unsubscribe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ endpoint: sub.endpoint }),
              }).catch(() => {}),
              new Promise<void>((r) => {
                abortTimer = window.setTimeout(r, 2500);
              }),
            ]);
          } finally {
            if (abortTimer) window.clearTimeout(abortTimer);
          }
          await sub.unsubscribe().catch(() => {});
        }
      }
    } catch {
      // always complete sign-out cleanly
    }
    sessionEpochRef.current += 1;
    clearSessionAuth();
    closeActiveWs();
    clearWorkspaceSessionState();
    setPinError(null);
    setSignInPromptOpen(true);
    setPinLocked(true);
  };

  const previewOnboarding =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('onboarding') === '1';

  // If Haven is briefly waking up or unreachable, show a clean, friendly one-tap reconnect screen
  if (serverOffline && (!previewOnboarding || pinRequired) && messages.length === 0) {
    return (
      <div className="h-[100dvh] w-full bg-[#FAF8F4] flex items-center justify-center p-5">
        <div className="w-full max-w-[420px] rounded-[28px] bg-white border border-black/[0.08] shadow-[0_24px_60px_-20px_rgba(24,24,27,0.14)] p-6 space-y-5 text-center">
          <div className="flex justify-center">
            <HavenAvatar size="lg" styleVariant={profile.avatarStyle} mood="idle" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-display font-bold text-[1.375rem] text-[#1C1917]">
              Waking up Haven…
            </h1>
            <p className="text-[0.9375rem] text-[#57534E] leading-relaxed">
              Haven is starting up or temporarily unreachable. Tap below to reconnect in a second.
            </p>
          </div>
          <button
            type="button"
            onClick={async () => {
              const fresh = await discoverLiveEndpoint();
              if (fresh) setServerUrlInput(fresh);
              setServerOffline(false);
              setBootstrapTick((t) => t + 1);
            }}
            className="w-full min-h-[50px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] text-white text-[1rem] font-semibold shadow-sm transition"
          >
            Reconnect to Haven
          </button>
          {getApiBase() && (
            <button
              type="button"
              onClick={() => {
                setApiBase('');
                window.location.reload();
              }}
              className="w-full min-h-[44px] text-[0.875rem] font-semibold text-[#146C4B] hover:underline"
            >
              Reset connection settings
            </button>
          )}
        </div>
      </div>
    );
  }

  // Unified Editorial Onboarding + Seamless Account Setup (guests ALWAYS see the interactive showcase first!)
  if (pinRequired || !profile.onboardingCompleted || previewOnboarding) {
    return (
      <>
        {toast && (
          <div className="animate-msg fixed top-3 sm:top-5 left-1/2 -translate-x-1/2 z-[90] w-[calc(100%-24px)] max-w-[390px] rounded-[22px] bg-[#18181B]/95 backdrop-blur-xl text-white px-4 py-3 shadow-[0_20px_50px_rgba(0,0,0,0.34)] border border-white/10 flex items-start gap-3 text-left">
            <HavenAvatar size="sm" styleVariant={profile.avatarStyle} />
            <div className="min-w-0 flex-1">
              <div className="text-[0.75rem] font-semibold">{toast.title}</div>
              <p className="text-[0.8125rem] text-white/90 leading-snug mt-0.5">{toast.body}</p>
            </div>
          </div>
        )}
        <OnboardingFlow
          profile={profile}
          connectors={connectors.connectors}
          integrations={integrations}
          vault={vault}
          needsAuth={pinRequired}
          openSignInInitially={signInPromptOpen}
          authNotice={pinError}
          initialPasswordReset={pendingPasswordReset}
          onClearInitialPasswordReset={handleClearInitialPasswordReset}
          authedFetch={authedJsonFetch}
          onRegisterWorkspace={handleRegisterWorkspace}
          onSignInWorkspace={handleSignInWorkspace}
          onRequestPasswordReset={handleRequestPasswordReset}
          onConfirmPasswordReset={handleConfirmPasswordReset}
          onSaveProfile={handleSaveProfile}
          onConnectorsUpdated={(next) => {
            setConnectors(next);
            clearIdeasUiState();
          }}
          onVaultUpdated={(next) => {
            setVault(next);
            clearIdeasUiState();
          }}
          onDeleteVaultEntry={handleDeleteVaultEntry}
          onIntegrationsUpdated={setIntegrations}
          onStartInteractiveBank={handleStartInteractiveBank}
          onBackupRestored={handleBackupRestored}
        />
        <BrowserModal
          open={browserModalOpen}
          onClose={handleCloseBrowserModal}
          vm={vm}
          frame={modalFrame}
          connectSession={interactiveConnectSession}
          onCompleteConnectSession={handleCompleteInteractiveBank}
          onToggleTakeover={handleToggleTakeover}
          onSendInput={handleSendVmInput}
          onShred={handleShredVm}
        />
      </>
    );
  }

  return (
    <div className="h-[100dvh] w-full bg-[#F6F4EF] sm:py-5 sm:px-4 flex items-center justify-center relative">
      {/* Live iOS-Style Floating Notification Banner */}
      {toast && (
        <button
          type="button"
          onClick={() => {
            setToast(null);
            setActiveView('chat');
          }}
          className="animate-msg fixed top-3 sm:top-5 left-1/2 -translate-x-1/2 z-[90] w-[calc(100%-24px)] max-w-[390px] rounded-[22px] bg-[#18181B]/95 backdrop-blur-xl text-white px-4 py-3 shadow-[0_20px_50px_rgba(0,0,0,0.34)] border border-white/10 flex items-start gap-3 text-left"
        >
          <HavenAvatar size="sm" styleVariant={profile.avatarStyle} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2 text-[0.75rem]">
              <span className="font-semibold">{toast.title}</span>
              <span className="text-white/50 text-[0.6875rem]">now</span>
            </div>
            <p className="text-[0.8125rem] text-white/90 leading-snug line-clamp-2 mt-0.5">{toast.body}</p>
          </div>
        </button>
      )}

      {/* Edge-to-Edge Native App Shell on iPhone, Framed Porcelain Sheet on Desktop */}
      <div className="h-full w-full max-w-[660px] bg-white sm:rounded-[30px] sm:border sm:border-black/[0.06] sm:shadow-[0_26px_80px_-28px_rgba(24,24,27,0.16)] flex flex-col overflow-hidden pt-[env(safe-area-inset-top)]">
        {/* Main Screen: Single Unified Shell (Sub-views own their single clean [← Chat] bar — zero double headers!) */}
        {activeView === 'chat' ? (
          <>
            {/* Native Centered-Profile Chat Header */}
            <header className="shrink-0 px-3 sm:px-4 pt-1.5 pb-1.5 sm:pt-2.5 sm:pb-2.5 bg-white/95 backdrop-blur-md border-b border-black/[0.06] grid grid-cols-[minmax(84px,1fr)_auto_minmax(84px,1fr)] gap-1.5 items-center z-20">
              {/* Left: Clear Labeled Menu Button */}
              <div className="flex items-center justify-start">
                <button
                  type="button"
                  onClick={() => setMenuOpen(true)}
                  className="relative h-11 px-3 rounded-2xl bg-[#F5F4F0] hover:bg-[#EAE8E0] text-[#18181B] inline-flex items-center gap-1.5 font-semibold text-[0.875rem] transition active:scale-[0.96]"
                  title="Open menu"
                  aria-label="Open menu"
                >
                  <Menu className="w-5 h-5 stroke-[2.1] shrink-0" />
                  <span>Menu</span>
                  {unreadProactive && (
                    <span className="absolute top-1.5 right-1.5 h-2.5 w-2.5 rounded-full bg-[#1D6F52] ring-2 ring-[#F5F4F0]" />
                  )}
                </button>
              </div>

              {/* Center: Living Avatar + Tappable Contact Name (›) + Live Status */}
              <button
                type="button"
                onClick={() => openHavenHub('settings')}
                className="flex flex-col items-center justify-center min-w-0 max-w-[178px] sm:max-w-[260px] group py-0.5 rounded-2xl hover:bg-[#F7F6F1] active:scale-[0.98] transition px-2"
                title={`Open ${assistantName} settings, history and how I think`}
                aria-label={`${assistantName} — tap for settings, history and how I think`}
              >
                <HavenAvatar
                  size="md"
                  styleVariant={profile.avatarStyle}
                  mood={isWorking ? 'thinking' : 'idle'}
                />
                <div className="mt-1 inline-flex items-center gap-0.5 max-w-full">
                  <h1
                    className={`font-semibold tracking-[-0.02em] text-[#18181B] leading-tight truncate ${
                      isLarge ? 'text-[1.125rem]' : 'text-[1rem]'
                    }`}
                  >
                    {assistantName}
                  </h1>
                  <ChevronRight className="w-3.5 h-3.5 text-zinc-400 group-hover:text-zinc-700 shrink-0 transition" />
                </div>
                <div
                  className={`mt-0.5 inline-flex items-center gap-1.5 max-w-full px-2 py-0.5 rounded-full transition ${
                    isWorking
                      ? 'bg-[#EEF6F1] text-[#174A38] font-medium'
                      : 'text-zinc-600'
                  } ${isLarge ? 'text-[0.84375rem]' : 'text-[0.78125rem]'}`}
                >
                  {(!isWorking || !statusHasLeadingEmoji) && (
                    <span
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        isWorking ? 'bg-[#1D6F52] animate-pulse' : 'bg-[#1D6F52]'
                      }`}
                    />
                  )}
                  <span className="truncate">{statusText}</span>
                </div>
              </button>

              {/* Right: Live Browser Watch When Active, Otherwise Always-Reachable Feedback Button */}
              <div className="flex items-center justify-end">
                {vmIsLive ? (
                  <button
                    type="button"
                    onClick={() => handleOpenBrowser(vm.lastFrame || undefined, false)}
                    className="h-11 px-3 rounded-2xl bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#174A38] inline-flex items-center justify-center gap-1.5 text-[0.84375rem] font-semibold transition whitespace-nowrap"
                    title="Watch active private browser"
                    aria-label="Watch active private browser"
                  >
                    <AppWindow className="w-[18px] h-[18px] stroke-[2] shrink-0" />
                    <span>Watch</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setFeedbackOpen(true)}
                    className="h-11 px-2.5 sm:px-3 rounded-2xl bg-[#F5F4F0] hover:bg-[#EAE8E0] text-[#18181B] inline-flex items-center justify-center gap-1.5 text-[0.8125rem] sm:text-[0.84375rem] font-semibold transition active:scale-[0.96] whitespace-nowrap"
                    title="Send feedback or feature request"
                    aria-label="Send feedback or feature request"
                  >
                    <MessageSquarePlus className="w-4 h-4 text-[#146C4B] stroke-[2.1] shrink-0" />
                    <span>Feedback</span>
                  </button>
                )}
              </div>
            </header>

            {serverOffline && (
              <div className="shrink-0 mx-3.5 sm:mx-5 mt-2.5 rounded-[20px] bg-[#FAF8F4] border border-amber-300/70 p-3.5 flex items-center justify-between gap-3 shadow-xs">
                <div className="text-[0.875rem] font-medium text-[#18181B]">
                  Reconnecting to Haven…
                </div>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="min-h-[44px] px-4 rounded-xl bg-[#146C4B] hover:bg-[#0F553B] text-white text-[0.875rem] font-semibold shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            <main ref={chatScrollRef} className="flex-1 overflow-y-auto px-4 sm:px-6 pt-4 pb-5">
              {/* Quiet Trust Strip */}
              <div className="flex flex-col items-center text-center pb-3 mb-2">
                <button
                  type="button"
                  onClick={() => setActiveView('privacy')}
                  className={`min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#F7F5F0] hover:bg-[#EAE8E0] text-zinc-700 font-medium transition ${
                    isLarge ? 'text-[0.90625rem]' : 'text-[0.8125rem]'
                  }`}
                >
                  <Lock className="w-3.5 h-3.5 text-[#146C4B] shrink-0" />
                  <span>{config.provider === 'local_ollama' ? 'Private on your device' : 'Private isolated workspace'}</span>
                </button>
              </div>

              <div className="flex justify-center mb-3">
                <span className={`font-medium text-zinc-600 ${isLarge ? 'text-[0.875rem]' : 'text-[0.78125rem]'}`}>
                  Today
                </span>
              </div>

              <div>
                {messages.map((msg, idx) => {
                  const prev = messages[idx - 1];
                  const next = messages[idx + 1];
                  const isFirstInGroup = !prev || prev.sender !== msg.sender || Boolean(msg.isProactive);
                  const isLastInGroup = !next || next.sender !== msg.sender || Boolean(next?.isProactive);
                  const isJumpHighlighted = highlightedMsgId === msg.id;
                  const visibleMemoryUpdates = msg.memoryUpdates?.filter((upd) => {
                    const cat = upd.category ?? memoryCategoryById.get(upd.id);
                    return cat === 'goal' || cat === 'task';
                  });
                  const displayMsg =
                    msg.memoryUpdates && msg.memoryUpdates.length > 0
                      ? { ...msg, memoryUpdates: visibleMemoryUpdates }
                      : msg;
                  return (
                    <div
                      key={msg.id}
                      ref={(el) => {
                        if (el) messageRefs.current.set(msg.id, el);
                        else messageRefs.current.delete(msg.id);
                      }}
                      className={
                        isJumpHighlighted
                          ? 'rounded-[24px] ring-2 ring-[#146C4B]/40 bg-[#EEF6F1]/55 px-1.5 -mx-1.5 transition'
                          : undefined
                      }
                    >
                      <MessageBubble
                        message={displayMsg}
                        isFirstInGroup={isFirstInGroup}
                        isLastInGroup={isLastInGroup}
                        avatarStyle={profile.avatarStyle}
                        assistantName={assistantName}
                        largeText={isLarge}
                        onOpenBrowser={handleOpenBrowser}
                        onOpenManualSignIn={handleOpenManualSignIn}
                        onLaunchInteractiveSite={(site) => {
                          void handleStartInteractiveBank(site).catch((err) => {
                            showBanner(
                              assistantNameRef.current,
                              err instanceof Error
                                ? err.message
                                : `Could not open ${site.siteName} right now — please try again.`
                            );
                          });
                        }}
                        onResolveApproval={handleResolveApproval}
                        onResolveCredential={handleResolveCredential}
                        onResolveTwoFactor={handleResolveTwoFactor}
                        onRequestPermissionSheet={handleOpenRealConnectFromCard}
                        onDismissConnect={(id) => handleResolveConnect(id, 'dismiss')}
                        onOpenPrivacy={() => setActiveView('privacy')}
                        hasLocation={Boolean(profile.currentLocation || profile.homeLocation?.trim())}
                        onShareLocation={() => handleShareLocation({ resumeInChat: true })}
                        isLatestMessage={idx === messages.length - 1 && !waitingReply}
                        onQuickReply={(replyText) => void sendMessage(replyText)}
                        onProactiveAction={handleProactiveAction}
                        onOpenMemory={(memoryId) => {
                          if (memoryId) setFocusMemoryId(memoryId);
                          setActiveView('goals');
                        }}
                      />
                    </div>
                  );
                })}

                {waitingReply && (
                  <div className="flex items-end gap-2.5 mt-3 animate-msg">
                    <HavenAvatar size="sm" styleVariant={profile.avatarStyle} mood="thinking" />
                    <div className="rounded-[22px] rounded-bl-[6px] bg-[#F1F0EB] px-4 py-3 flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[#1D6F52]/60 typing-dot" />
                      <span className="h-2 w-2 rounded-full bg-[#1D6F52]/60 typing-dot" />
                      <span className="h-2 w-2 rounded-full bg-[#1D6F52]/60 typing-dot" />
                    </div>
                  </div>
                )}
              </div>

              <div ref={bottomRef} className="h-2" />
            </main>

            <footer className="shrink-0 px-3.5 sm:px-5 pt-2.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] bg-white border-t border-black/[0.04]">
              {showStarters && (
                <div className="flex flex-wrap items-center gap-2 sm:gap-1.5 pb-2.5">
                  {starterSuggestions.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      onClick={() => sendMessage(s.text)}
                      className={`inline-flex items-center gap-1.5 rounded-full bg-[#F6F5F1] hover:bg-[#ECEAE3] border border-black/[0.07] font-medium text-[#27272A] hover:text-[#18181B] whitespace-nowrap transition active:scale-[0.98] min-h-[44px] px-3.5 sm:min-h-[36px] sm:h-[36px] sm:px-3 ${
                        isLarge ? 'text-[0.9375rem] sm:text-[0.875rem]' : 'text-[0.84375rem] sm:text-[0.8125rem]'
                      }`}
                    >
                      <span aria-hidden="true" className="shrink-0 leading-none">{s.emoji}</span>
                      <span>{s.label}</span>
                    </button>
                  ))}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendMessage();
                }}
                className="flex items-center gap-1.5 bg-[#F4F3EE] focus-within:bg-white rounded-full border border-black/[0.1] focus-within:border-[#1D6F52]/60 pl-4 pr-1.5 py-1.5 transition"
              >
                <input
                  ref={chatInputRef}
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={
                    listening
                      ? 'Listening… speak now'
                      : `Ask ${assistantName} anything…`
                  }
                  className={`flex-1 min-w-0 w-full bg-transparent text-[#18181B] placeholder:text-zinc-600 focus:outline-none py-2 ${
                    isLarge ? 'text-[1.125rem]' : 'text-[1rem]'
                  }`}
                />

                {supportsSpeech && (
                  <button
                    type="button"
                    onClick={toggleVoiceInput}
                    className={`h-11 w-11 rounded-full flex items-center justify-center transition shrink-0 ${
                      listening
                        ? 'bg-[#1D6F52] text-white animate-pulse'
                        : 'bg-white text-zinc-700 border border-black/[0.08] hover:text-[#18181B] hover:bg-[#FAF9F6]'
                    }`}
                    title={listening ? 'Stop listening' : 'Speak instead of typing'}
                    aria-label={listening ? 'Stop listening' : 'Speak instead of typing'}
                  >
                    {listening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
                  </button>
                )}

                <button
                  type="submit"
                  disabled={!input.trim() || waitingReply}
                  className={`h-11 rounded-full bg-[#18181B] hover:bg-[#1D6F52] disabled:bg-black/[0.1] disabled:text-zinc-500 text-white flex items-center justify-center gap-1.5 transition shrink-0 ${
                    isLarge ? 'px-4 font-semibold text-[0.9375rem]' : 'w-11'
                  }`}
                  aria-label="Send message"
                >
                  {isLarge && <span>Send</span>}
                  <ArrowUp className="w-5 h-5 stroke-[2.4]" />
                </button>
              </form>
            </footer>
          </>
        ) : activeView === 'haven' ? (
          <HavenHubView
            activeTab={havenTab}
            onSelectTab={handleSelectHavenTab}
            profile={profile}
            isWorking={isWorking}
            unreadChat={unreadProactive}
            onBackToChat={() => setActiveView('chat')}
            onSaveProfile={handleSaveProfile}
            onShareLocation={handleShareLocation}
            onClearLocation={handleClearLocation}
            notificationsEnabled={notificationsEnabled}
            onEnableNotifications={handleEnableNotifications}
            onSendTestNotification={handleSendTestNotification}
            mutedProactiveSenders={connectors.mutedProactiveSenders || []}
            onUnmuteProactiveSender={handleUnmuteProactiveSender}
            integrations={integrations}
            activity={activity}
            messages={messages}
            onJumpToMessage={handleJumpToMessage}
            brain={brainSnapshot}
            onStartChatWithPrompt={startChatWithTemplate}
            onDeleteCustomRule={handleDeleteCustomRule}
            onResetCustomRules={handleResetCustomRules}
            onSweepBrain={handleSweepBrain}
            onOpenBrainInspector={handleOpenBrainInspector}
          />
        ) : activeView === 'goals' ? (
          <GoalsView
            items={memory}
            assistantName={assistantName}
            largeText={isLarge}
            unreadChat={unreadProactive}
            focusMemoryId={focusMemoryId}
            onClearFocusMemory={() => setFocusMemoryId(null)}
            onUpdate={handleUpdateMemory}
            onDelete={handleDeleteMemory}
            onBackToChat={() => setActiveView('chat')}
            onStartChatWithPrompt={startChatWithTemplate}
            onSendChatPrompt={(promptText) => {
              setActiveView('chat');
              if (waitingReplyRef.current || inFlightCardIdsRef.current.has('__chat_send__')) {
                startChatWithTemplate(promptText);
              } else {
                void sendMessage(promptText);
              }
            }}
          />
        ) : activeView === 'ideas' ? (
          <IdeasView
            ideas={ideas}
            ideasLoading={ideasLoading}
            ideasError={ideasError}
            ideasInvalidationSeq={ideasInvalidationSeq}
            memory={memory}
            assistantName={assistantName}
            largeText={isLarge}
            unreadChat={unreadProactive}
            onLoadIdeas={handleLoadIdeas}
            onRefreshIdeas={handleRefreshIdeas}
            onDismissIdea={handleDismissIdea}
            onRunIdea={handleRunIdea}
            onSaveAsGoal={handleAddMemory}
            onBackToChat={() => setActiveView('chat')}
          />
        ) : activeView === 'apps' ? (
          <ConnectedAppsView
            connectors={connectors}
            vault={vault}
            integrations={integrations}
            largeText={isLarge}
            unreadChat={unreadProactive}
            onToggleConnector={handleToggleConnector}
            onOpenRealConnect={(mode) => setConnectModalMode(mode)}
            onBackToChat={() => setActiveView('chat')}
          />
        ) : activeView === 'logins' ? (
          <SavedLoginsView
            vault={vault}
            largeText={isLarge}
            unreadChat={unreadProactive}
            onAddVaultEntry={handleAddVaultEntry}
            onDeleteVaultEntry={handleDeleteVaultEntry}
            onBackToChat={() => setActiveView('chat')}
          />
        ) : (
          <PrivacyAccountView
            profile={profile}
            account={account}
            testers={testers}
            onTestersUpdated={setTesters}
            feedbackItems={feedbackItems}
            onFeedbackUpdated={setFeedbackItems}
            onSignOut={handleSignOut}
            authedFetch={authedJsonFetch}
            config={config}
            audit={audit}
            integrations={integrations}
            accessPin={serverAccessPin}
            onAccessPinChanged={(nextPin, nextToken) => {
              if (nextToken && getSessionToken()) {
                setSessionToken(nextToken);
              }
              if (account?.role === 'owner') {
                setServerAccessPin(nextPin);
                if (getAccessPin()) {
                  setAccessPin(nextPin);
                }
              }
            }}
            onIntegrationsUpdated={setIntegrations}
            vm={vm}
            onBackupRestored={handleBackupRestored}
            onSaveConfig={handleSaveConfig}
            onTestConfig={handleTestConfig}
            onShredVm={handleShredVm}
            onReplayOnboarding={() => void handleSaveProfile({ onboardingCompleted: false }).catch(() => {})}
            unreadChat={unreadProactive}
            onBackToChat={() => setActiveView('chat')}
          />
        )}
      </div>

      {/* Streamlined Left Navigation Menu Drawer */}
      <NavMenuDrawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        activeDestination={currentNavDestination}
        onNavigate={handleMenuNavigate}
        profile={profile}
        memoryCount={activeGoalsCount}
        connectedAppsCount={connectedCount}
        savedVaultCount={vault.length}
        unreadChat={unreadProactive}
        isWorking={isWorking}
        unreadFeedbackCount={
          account?.role === 'owner'
            ? feedbackItems.filter((f) => f.status === 'new').length
            : 0
        }
      />

      {/* Official Connection Modal (Google OAuth, Plaid Link, Apple Calendar) */}
      <RealConnectModal
        key={account?.id || 'guest'}
        mode={connectModalMode}
        assistantName={assistantName}
        largeText={isLarge}
        integrations={integrations}
        vault={vault}
        connectors={connectors.connectors}
        authedFetch={authedJsonFetch}
        onClose={() => {
          setConnectModalMode(null);
          setPendingConnectPrompt(null);
          clearStoredPendingConnectPrompt();
        }}
        onConnectorsUpdated={(next) => {
          setConnectors(next);
          clearIdeasUiState();
        }}
        onVaultUpdated={(next) => {
          setVault(next);
          clearIdeasUiState();
        }}
        onDeleteVaultEntry={handleDeleteVaultEntry}
        onIntegrationsUpdated={setIntegrations}
        onStartInteractiveBank={handleStartInteractiveBank}
        onConnectedSuccess={(connectedMode) => {
          if (pendingConnectPrompt) {
            const match =
              pendingConnectPrompt.connectorId === connectedMode ||
              (connectedMode === 'google' &&
                (pendingConnectPrompt.connectorId === 'calendar' || pendingConnectPrompt.connectorId === 'gmail'));
            if (match) {
              const promptId = pendingConnectPrompt.id;
              setConnectModalMode(null);
              void handleResolveConnect(promptId, 'allow');
            }
          }
        }}
      />

      {/* Touch-Friendly Mobile & Desktop Remote Browser Modal */}
      <BrowserModal
        open={browserModalOpen}
        onClose={handleCloseBrowserModal}
        vm={vm}
        frame={modalFrame}
        connectSession={interactiveConnectSession}
        onCompleteConnectSession={handleCompleteInteractiveBank}
        onToggleTakeover={handleToggleTakeover}
        onSendInput={handleSendVmInput}
        onShred={handleShredVm}
      />

      {/* Buried Linked-Markdown Brain Inspector & Editor */}
      <BrainInspectorModal
        open={brainOpen}
        assistantName={assistantName}
        brain={brainSnapshot}
        loading={brainLoading}
        error={brainError}
        initialPath={brainInitialPath}
        onClose={() => setBrainOpen(false)}
        onRefresh={fetchBrainSnapshot}
        onSweepBrain={handleSweepBrain}
        onSaveNote={handleSaveBrainNote}
        onDeleteNote={handleDeleteBrainNote}
      />

      {/* Quick Tester Feedback & Feature Request Modal */}
      <FeedbackModal
        key={account?.id || 'guest'}
        open={feedbackOpen}
        onClose={() => setFeedbackOpen(false)}
        pageContext={activeView}
        largeText={isLarge}
        authedFetch={authedJsonFetch}
        onSubmitted={() => {
          if (account?.role === 'owner') {
            void authedJsonFetch<{ items?: FeedbackItem[] }>('/api/admin/feedback').then((res) => {
              if (!res.stale && res.ok && Array.isArray(res.data?.items)) {
                setFeedbackItems(res.data.items);
              }
            });
          }
        }}
      />
    </div>
  );
}
