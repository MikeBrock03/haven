import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Lock,
  AppWindow,
  Menu,
  Mic,
  MicOff,
} from 'lucide-react';
import type {
  BrowserFrame,
  ChatMessage,
  ConnectPromptCard,
  ConnectorId,
  ConnectorsSnapshot,
  EngineConfigClient,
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
import { PrivacyDrawer, type PrivacyDrawerTab } from './components/PrivacyDrawer';
import { MemoryView } from './components/MemoryView';
import { NavMenuDrawer, type NavDestination } from './components/NavMenuDrawer';
import { PersonalizeView } from './components/PersonalizeView';
import { OnboardingFlow } from './components/OnboardingFlow';
import {
  countSavedBanksInVault,
  RealConnectModal,
  type InteractiveBankTarget,
  type RealConnectMode,
} from './components/RealConnectModal';
import {
  apiFetch,
  clearPendingInviteCode,
  clearSessionAuth,
  consumePendingInviteCode,
  discoverLiveEndpoint,
  getAccessPin,
  getApiBase,
  getEnvApiBase,
  setAccessPin,
  setApiBase,
  setSessionToken,
  wsUrl,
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

type MainView = 'chat' | 'memory' | 'personalize';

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
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    typeof Notification !== 'undefined' && Notification.permission === 'granted'
  );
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
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<PrivacyDrawerTab>('story');
  const [browserModalOpen, setBrowserModalOpen] = useState(false);
  const [modalFrame, setModalFrame] = useState<BrowserFrame | null>(null);
  const [interactiveConnectSession, setInteractiveConnectSession] = useState<InteractiveConnectSession | null>(null);
  const [connectModalMode, setConnectModalMode] = useState<RealConnectMode | null>(null);
  const [pendingConnectPrompt, setPendingConnectPrompt] = useState<ConnectPromptCard | null>(null);
  const [serverOffline, setServerOffline] = useState(false);
  const [pinRequired, setPinRequired] = useState(false);
  const [authMode, setAuthMode] = useState<'signin' | 'register'>(() =>
    consumePendingInviteCode() ? 'register' : 'signin'
  );
  const [loginHandle, setLoginHandle] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [regName, setRegName] = useState('');
  const [regHandle, setRegHandle] = useState('');
  const [regPasscode, setRegPasscode] = useState('');
  const [regInvite, setRegInvite] = useState(() => consumePendingInviteCode());
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [account, setAccount] = useState<WorkspaceAccountSummary | null>(null);
  const [serverAccessPin, setServerAccessPin] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [testers, setTesters] = useState<WorkspaceAccountSummary[]>([]);
  const [serverUrlInput, setServerUrlInput] = useState(() => getApiBase());
  const [bootstrapTick, setBootstrapTick] = useState(0);

  const activeViewRef = useRef<MainView>(activeView);
  activeViewRef.current = activeView;
  const pinRequiredRef = useRef<boolean>(pinRequired);
  pinRequiredRef.current = pinRequired;
  const assistantNameRef = useRef<string>(profile.assistantName || 'Haven');
  assistantNameRef.current = profile.assistantName || 'Haven';
  const bottomRef = useRef<HTMLDivElement>(null);
  const chatScrollRef = useRef<HTMLElement>(null);
  const speechRef = useRef<BrowserSpeechRecognition | null>(null);
  const toastTimerRef = useRef<number | null>(null);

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

    // Consume ?pin= or ?invite= immediately if present in URL before bootstrapping!
    getAccessPin();
    const pendingInvite = consumePendingInviteCode();
    if (pendingInvite) {
      setRegInvite(pendingInvite);
      setAuthMode('register');
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let retryDelay = 1500;
    let authorizedForWs = false;

    const connectWs = () => {
      if (disposed || !authorizedForWs) return;
      try {
        if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
          return;
        }
        ws = new WebSocket(wsUrl());
      } catch {
        return;
      }

      ws.onopen = () => {
        retryDelay = 1500;
        setServerOffline(false);
      };

      ws.onclose = (ev) => {
        if (disposed) return;
        setWaitingReply(false);
        if (ev.code === 4401) {
          clearSessionAuth();
          authorizedForWs = false;
          setPinRequired(true);
          return;
        }
        if (ev.code === 4429) {
          authorizedForWs = false;
          setPinError('Too many attempts — please wait a moment and try again.');
          setPinRequired(true);
          return;
        }
        if (reconnectTimer) window.clearTimeout(reconnectTimer);
        reconnectTimer = window.setTimeout(() => {
          retryDelay = Math.min(8000, Math.round(retryDelay * 1.6));
          connectWs();
        }, retryDelay);
      };

      ws.onerror = () => {
        // onclose will trigger clean reconnect
      };

      ws.onmessage = (evt) => {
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
            setProfile(msg.payload as UserProfile);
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
          } else if (msg.type === 'vault_update') {
            setVault(msg.payload as VaultEntryMeta[]);
          } else if (msg.type === 'memory_update') {
            setMemory(msg.payload as MemoryItem[]);
          } else if (msg.type === 'connectors_update') {
            setConnectors(msg.payload as ConnectorsSnapshot);
          } else if (msg.type === 'integrations_update') {
            setIntegrations(msg.payload as IntegrationReadiness);
          }
        } catch {
          // ignore malformed packets
        }
      };
    };

    const refreshBootstrap = (attempt = 0) => {
      apiFetch('/api/bootstrap')
        .then(async (r) => {
          if (r.status === 401) {
            if (!disposed) {
              // Immediately purge rejected token/PIN so tab switches never re-send stale credentials and self-lockout!
              clearSessionAuth();
              authorizedForWs = false;
              setServerOffline(false);
              setPinRequired(true);
              setBootstrapped(true);
            }
            return null;
          }
          if (r.status === 429) {
            if (!disposed) {
              authorizedForWs = false;
              setServerOffline(false);
              setPinError('Too many attempts — please wait a moment and try again.');
              setPinRequired(true);
              setBootstrapped(true);
            }
            return null;
          }
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        })
        .then((data) => {
          if (disposed || !data) return;
          authorizedForWs = true;
          setPinRequired(false);
          setServerOffline(false);
          if (data.account) setAccount(data.account);
          setMessages(data.messages || []);
          if (data.vm) setVm(data.vm);
          setVault(data.vault || []);
          setAudit(data.audit || []);
          setMemory(data.memory || []);
          if (data.profile) setProfile(data.profile);
          if (data.connectors) setConnectors(data.connectors);
          if (data.integrations) setIntegrations(data.integrations);
          if (typeof data.accessPin === 'string') setServerAccessPin(data.accessPin);
          else setServerAccessPin('');
          if (typeof data.inviteCode === 'string') setInviteCode(data.inviteCode);
          else setInviteCode('');
          if (Array.isArray(data.testers)) setTesters(data.testers);
          else setTesters([]);
          if (data.push?.publicKey) setVapidPublicKey(data.push.publicKey);
          if (data.config) setConfig(data.config);
          setBootstrapped(true);
          connectWs();

          const mode = window.innerWidth < 640 ? 'mobile' : 'desktop';
          apiFetch('/api/vm/viewport', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode }),
          }).catch(() => {});

          // If returning from full-tab iOS Safari Google OAuth triggered from an in-chat connect card, resume it automatically!
          if (returnedGoogleSuccess) {
            returnedGoogleSuccess = false;
            try {
              const savedPromptId = window.sessionStorage.getItem('haven_pending_connect_prompt');
              if (savedPromptId) {
                window.sessionStorage.removeItem('haven_pending_connect_prompt');
                setWaitingReply(true);
                void apiFetch(`/api/connect-prompt/${savedPromptId}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ decision: 'allow' }),
                });
              }
            } catch {
              // ignore storage restrictions
            }
          }
        })
        .catch(async (err) => {
          if (disposed) return;
          // Self-healing automatic failover #1: fetch live endpoint.json published by Haven's supervisor!
          if (attempt === 0) {
            const discovered = await discoverLiveEndpoint();
            if (discovered && !disposed) {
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
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [bootstrapTick]);

  useEffect(() => {
    if (activeView !== 'chat') return;
    setUnreadProactive(false);
    const hasUserMessage = messages.some((m) => m.sender === 'user');
    if (!hasUserMessage && !waitingReply) return;
    const t = setTimeout(() => {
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
    try {
      const res = await apiFetch('/api/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (data.profile) setProfile(data.profile);
    } catch {
      // Allow testing onboarding cleanly even on static GitHub Pages preview when local Mac server is offline
      setProfile((prev) => ({ ...prev, ...patch }));
    }
  };

  const handleEnableNotifications = async () => {
    try {
      if (typeof Notification !== 'undefined') {
        const perm = await Notification.requestPermission();
        if (perm === 'granted') {
          setNotificationsEnabled(true);
          if ('serviceWorker' in navigator && 'PushManager' in window && vapidPublicKey) {
            const reg = await navigator.serviceWorker.ready;
            const sub =
              (await reg.pushManager.getSubscription()) ||
              (await reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
              }));
            await apiFetch('/api/push/subscribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(sub),
            });
          }
        }
      }
    } catch {
      // Fallback to in-app live banner notifications
    }
    setNotificationsEnabled(true);
    await apiFetch('/api/push/test', { method: 'POST' });
  };

  const handleSendTestNotification = async () => {
    await apiFetch('/api/push/test', { method: 'POST' });
  };

  const sendMessage = async (textOverride?: string) => {
    const body = (textOverride ?? input).trim();
    if (!body || waitingReply) return;
    setWaitingReply(true);
    setActiveView('chat');
    const viewport = window.innerWidth < 640 ? 'mobile' : 'desktop';
    try {
      const res = await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: body, viewport }),
      });
      if (res.status === 401) {
        clearSessionAuth();
        setWaitingReply(false);
        setPinRequired(true);
        return;
      }
      if (!res.ok) {
        setWaitingReply(false);
        showBanner(assistantNameRef.current, 'Could not send that message right now — please try again.');
        return;
      }
      if (textOverride === undefined) setInput('');
    } catch {
      setWaitingReply(false);
      setServerOffline(true);
      showBanner(assistantNameRef.current, 'Connection paused — your message is still in the box.');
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

  const handleResolveConnect = async (promptId: string, decision: 'allow' | 'dismiss') => {
    setPendingConnectPrompt(null);
    if (decision === 'allow') setWaitingReply(true);
    await apiFetch(`/api/connect-prompt/${promptId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
  };

  const handleOpenRealConnectFromCard = (card: ConnectPromptCard) => {
    if (card.connectorId === 'calendar' || card.connectorId === 'gmail' || card.connectorId === 'plaid') {
      setPendingConnectPrompt(card);
      try {
        window.sessionStorage.setItem('haven_pending_connect_prompt', card.id);
      } catch {
        // ignore
      }
      setConnectModalMode(card.connectorId);
    } else {
      void handleResolveConnect(card.id, 'allow');
    }
  };

  const handleBackupRestored = (data: {
    profile: UserProfile;
    memory: MemoryItem[];
    vault: VaultEntryMeta[];
    connectors: ConnectorsSnapshot;
    messages?: ChatMessage[];
  }) => {
    if (data.profile) setProfile(data.profile);
    if (data.memory) setMemory(data.memory);
    if (data.vault) setVault(data.vault);
    if (data.connectors) setConnectors(data.connectors);
    if (Array.isArray(data.messages)) setMessages(data.messages);
  };

  const handleResolveApproval = async (approvalId: string, decision: 'approve' | 'reject') => {
    await apiFetch(`/api/approval/${approvalId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
  };

  const handleResolveCredential = async (
    promptId: string,
    payload: { decision: 'approve' | 'reject'; username?: string; password?: string; rememberSession: boolean }
  ) => {
    if (payload.decision === 'approve') setWaitingReply(true);
    await apiFetch(`/api/credential-prompt/${promptId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  };

  const handleResolveTwoFactor = async (
    promptId: string,
    payload: { decision: 'submit' | 'cancel'; code?: string; trustDevice: boolean }
  ) => {
    if (payload.decision === 'submit') setWaitingReply(true);
    await apiFetch(`/api/two-factor/${promptId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  };

  const handleToggleTakeover = async (active: boolean) => {
    const res = await apiFetch('/api/vm/takeover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active }),
    });
    const data = await res.json();
    if (data.frame) setModalFrame(data.frame);
    if (data.vm) setVm(data.vm);
  };

  const handleSendVmInput = async (payload: Record<string, unknown>) => {
    const res = await apiFetch('/api/vm/input', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (data.frame) setModalFrame(data.frame);
  };

  const handleShredVm = async () => {
    const res = await apiFetch('/api/vm/shred', { method: 'POST' });
    const data = await res.json();
    if (data.vm) setVm(data.vm);
    setModalFrame(null);
    setInteractiveConnectSession(null);
    setBrowserModalOpen(false);
  };

  const handleStartInteractiveBank = async (
    bank: InteractiveBankTarget & { credentialPromptId?: string }
  ) => {
    const viewport = window.innerWidth < 640 ? 'mobile' : 'desktop';
    const res = await apiFetch('/api/connect/bank/interactive-open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...bank, viewport }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Could not open ${bank.siteName} right now.`);
    }
    if (data.vm) setVm(data.vm);
    if (data.frame) setModalFrame(data.frame);
    setConnectModalMode(null);
    setDrawerOpen(false);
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
    if (target.mode === 'resume') {
      const res = await apiFetch('/api/vm/resume-after-signin', { method: 'POST' });
      const data = await res.json();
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
    const data = await res.json();
    if (!res.ok) {
      return data.error || `Finish signing in to ${target.siteName} first, then tap Save.`;
    }
    if (data.entries) setVault(data.entries);
    if (data.vm) setVm(data.vm);
    setInteractiveConnectSession(null);
    setBrowserModalOpen(false);
    showBanner(
      assistantNameRef.current,
      `${target.siteName} connected privately on this device — zero password stored.`
    );
    // If interactive bank connect was opened from an in-chat connect card, automatically resolve it & resume!
    const pendingId =
      pendingConnectPrompt?.connectorId === 'plaid'
        ? pendingConnectPrompt.id
        : (() => {
            try {
              return window.sessionStorage.getItem('haven_pending_connect_prompt');
            } catch {
              return null;
            }
          })();
    if (pendingId) {
      try {
        window.sessionStorage.removeItem('haven_pending_connect_prompt');
      } catch {
        // ignore
      }
      void handleResolveConnect(pendingId, 'allow');
    }
    return null;
  };

  const handleCloseBrowserModal = () => {
    const wasTakeover = vm.status === 'takeover';
    setBrowserModalOpen(false);
    setInteractiveConnectSession(null);
    if (wasTakeover) {
      void handleToggleTakeover(false).catch(() => {});
    }
  };

  const handleOpenManualSignIn = async (
    site: { siteName: string; domain: string },
    frame?: BrowserFrame
  ) => {
    if (frame) setModalFrame(frame);
    setDrawerOpen(false);
    setInteractiveConnectSession({ siteName: site.siteName, domain: site.domain, mode: 'resume' });
    setBrowserModalOpen(true);
    await handleToggleTakeover(true);
  };

  const handleOpenBrowser = async (frame?: BrowserFrame, startTakeover = false) => {
    if (frame) setModalFrame(frame);
    setDrawerOpen(false);
    setBrowserModalOpen(true);
    if (startTakeover) {
      await handleToggleTakeover(true);
    }
  };

  const handleToggleConnector = async (id: ConnectorId, enabled: boolean) => {
    const res = await apiFetch(`/api/connectors/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    const data = await res.json();
    if (data.connectors) setConnectors(data.connectors);
  };

  const handleSaveConfig = async (patch: Partial<EngineConfigClient>) => {
    const res = await apiFetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (data.config) setConfig(data.config);
  };

  const handleTestConfig = async (patch: Partial<EngineConfigClient>) => {
    const res = await apiFetch('/api/config/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    return res.json();
  };

  const handleAddVaultEntry = async (entry: {
    label: string;
    vaultRef: string;
    pinnedDomains: string[];
    fields: Record<string, string>;
  }) => {
    const res = await apiFetch('/api/vault', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    });
    const data = await res.json();
    if (data.entries) setVault(data.entries);
  };

  const handleDeleteVaultEntry = async (id: string) => {
    const res = await apiFetch(`/api/vault/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.entries) setVault(data.entries);
  };

  const handleAddMemory = async (item: { category: MemoryCategory; title: string; detail: string }) => {
    const res = await apiFetch('/api/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(item),
    });
    const data = await res.json();
    if (data.items) setMemory(data.items);
  };

  const handleDeleteMemory = async (id: string) => {
    const res = await apiFetch(`/api/memory/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.items) setMemory(data.items);
  };

  const openPrivacyTo = (tab: PrivacyDrawerTab) => {
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  const handleMenuNavigate = (dest: NavDestination) => {
    if (dest === 'chat') {
      setActiveView('chat');
    } else if (dest === 'memory') {
      setActiveView('memory');
    } else if (dest === 'personalize') {
      setActiveView('personalize');
    } else if (dest === 'apps') {
      openPrivacyTo('apps');
    } else if (dest === 'saved') {
      openPrivacyTo('saved');
    } else if (dest === 'privacy') {
      openPrivacyTo('story');
    }
  };

  const vmIsLive = vm.status !== 'sleeping' && vm.status !== 'shredding' && !vm.silent;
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
    if (vm.status === 'active') return '🔍 Checking online…';
    if (waitingReply) return '💭 Thinking…';
    return 'Online';
  };

  const statusText = subtitle();
  const statusHasLeadingEmoji = /^[\p{Extended_Pictographic}]/u.test(statusText);

  const currentNavDestination: NavDestination = drawerOpen
    ? drawerTab === 'apps'
      ? 'apps'
      : drawerTab === 'saved'
        ? 'saved'
        : 'privacy'
    : activeView;

  if (!bootstrapped) {
    return (
      <div className="h-[100dvh] w-full bg-[#F6F4EF] flex items-center justify-center">
        <HavenAvatar size="lg" styleVariant={profile.avatarStyle} mood="idle" />
      </div>
    );
  }

  const handleUnlockPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinInput.trim() || pinBusy) return;
    setPinBusy(true);
    setPinError(null);
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          handle: loginHandle.trim() || undefined,
          pin: pinInput.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPinError(data.error || 'That passcode didn’t match. Try again.');
        return;
      }
      if (data.token) {
        setSessionToken(data.token);
        setAccessPin('');
      } else {
        setAccessPin(pinInput.trim());
      }
      if (data.account) setAccount(data.account);
      setPinInput('');
      setPinRequired(false);
      setBootstrapTick((t) => t + 1);
    } catch {
      setPinError('Could not reach your Haven server right now.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleRegisterTester = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regName.trim() || !regPasscode.trim() || !regInvite.trim() || pinBusy) return;
    setPinBusy(true);
    setPinError(null);
    try {
      const res = await apiFetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: regName.trim(),
          handle: (regHandle.trim() || regName.trim()).toLowerCase(),
          passcode: regPasscode.trim(),
          inviteCode: regInvite.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPinError(data.error || 'Could not create your Haven workspace.');
        return;
      }
      if (data.token) {
        setSessionToken(data.token);
        setAccessPin('');
      }
      clearPendingInviteCode();
      if (data.account) setAccount(data.account);
      setRegPasscode('');
      setPinRequired(false);
      setBootstrapTick((t) => t + 1);
    } catch {
      setPinError('Could not reach Haven right now — please try again.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleSignOut = () => {
    clearSessionAuth();
    setDrawerOpen(false);
    setMenuOpen(false);
    setAccount(null);
    setProfile({
      userName: '',
      assistantName: 'Haven',
      avatarStyle: 'doorway',
      textSize: 'normal',
      onboardingCompleted: false,
    });
    setMessages([]);
    setVault([]);
    setMemory([]);
    setAudit([]);
    setConnectors({ connectors: [], nudgedKeys: [] });
    setServerAccessPin('');
    setInviteCode('');
    setTesters([]);
    setPinError(null);
    setAuthMode('signin');
    setPinRequired(true);
  };

  const previewOnboarding =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('onboarding') === '1';

  // Private Multi-User Lock & Friend Signup Gate (zero friction on direct Mac localhost; remembered once signed in!)
  if (pinRequired) {
    return (
      <div className="min-h-[100dvh] w-full bg-[#FAF8F4] flex items-center justify-center p-5">
        <div className="w-full max-w-[430px] rounded-[28px] bg-white border border-black/[0.08] shadow-[0_24px_60px_-20px_rgba(24,24,27,0.14)] p-6 sm:p-7 space-y-5 text-center">
          <div className="flex justify-center">
            <HavenAvatar size="lg" styleVariant={profile.avatarStyle} mood="idle" />
          </div>
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#EEF6F1] text-[#146C4B] text-[12.5px] font-semibold">
              <Lock className="w-3.5 h-3.5" />
              <span>Private Haven</span>
            </div>
            <h1 className="font-display font-bold text-[24px] text-[#1C1917] leading-tight">
              {authMode === 'register' ? 'Create your private Haven' : 'Sign in to Haven'}
            </h1>
            <p className="text-[14.5px] text-[#57534E] leading-relaxed">
              {authMode === 'register'
                ? 'Your chats, calendar, emails, and saved accounts stay completely private and separate from everyone else.'
                : 'Enter your passcode to unlock your private Haven. You’ll only sign in once on this browser.'}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-full bg-[#F3F1EA]">
            <button
              type="button"
              onClick={() => {
                setAuthMode('signin');
                setPinError(null);
              }}
              className={`min-h-[44px] rounded-full text-[14px] font-semibold transition ${
                authMode === 'signin'
                  ? 'bg-white text-[#1C1917] shadow-sm'
                  : 'text-[#57534E] hover:text-[#1C1917]'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('register');
                setPinError(null);
              }}
              className={`min-h-[44px] rounded-full text-[14px] font-semibold transition ${
                authMode === 'register'
                  ? 'bg-white text-[#1C1917] shadow-sm'
                  : 'text-[#57534E] hover:text-[#1C1917]'
              }`}
            >
              I’m new (Invite)
            </button>
          </div>

          {pinError && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-[13.5px] text-rose-700 text-left">
              {pinError}
            </div>
          )}

          {authMode === 'signin' ? (
            <form onSubmit={handleUnlockPin} className="space-y-3 text-left">
              <input
                type="text"
                autoComplete="username"
                value={loginHandle}
                onChange={(e) => setLoginHandle(e.target.value)}
                placeholder="Username (optional)"
                className="w-full px-4 py-3 rounded-2xl bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] text-[16px] text-[#1C1917] outline-none transition"
              />
              <input
                type="password"
                autoComplete="current-password"
                required
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="Your Haven passcode"
                className="w-full px-4 py-3.5 rounded-2xl bg-[#F6F4EE] focus:bg-white border-2 border-black/[0.1] focus:border-[#146C4B] text-[16px] text-[#1C1917] outline-none transition"
              />
              <button
                type="submit"
                disabled={pinBusy || !pinInput.trim()}
                className="w-full min-h-[52px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[16px] font-semibold shadow-sm transition"
              >
                {pinBusy ? 'Signing in…' : 'Unlock Haven'}
              </button>
              <p className="text-[12.5px] text-[#78716C] text-center leading-snug pt-1">
                Host passcode is on your Mac under <strong>Menu → Privacy &amp; How It Works → On iPhone</strong>.
              </p>
            </form>
          ) : (
            <form onSubmit={handleRegisterTester} className="space-y-2.5 text-left">
              <input
                type="text"
                required
                autoComplete="given-name"
                value={regName}
                onChange={(e) => {
                  const v = e.target.value;
                  setRegName(v);
                  if (!regHandle || regHandle === regName.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '')) {
                    setRegHandle(v.trim().toLowerCase().replace(/[^a-z0-9._-]/g, ''));
                  }
                }}
                placeholder="Your first name (e.g. Sarah)"
                className="w-full px-4 py-3 rounded-2xl bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] text-[16px] text-[#1C1917] outline-none transition"
              />
              <input
                type="text"
                required
                autoComplete="username"
                value={regHandle}
                onChange={(e) => setRegHandle(e.target.value)}
                placeholder="Pick a short username (e.g. sarah)"
                className="w-full px-4 py-3 rounded-2xl bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] text-[16px] text-[#1C1917] outline-none transition"
              />
              <input
                type="password"
                required
                minLength={6}
                autoComplete="new-password"
                value={regPasscode}
                onChange={(e) => setRegPasscode(e.target.value)}
                placeholder="Private passcode (6+ chars)"
                className="w-full px-4 py-3 rounded-2xl bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] text-[16px] text-[#1C1917] outline-none transition"
              />
              <input
                type="text"
                required
                value={regInvite}
                onChange={(e) => setRegInvite(e.target.value.toUpperCase())}
                placeholder="Friend invite code (e.g. HAVEN-1234)"
                className="w-full px-4 py-3 rounded-2xl bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] text-[16px] font-mono text-[#1C1917] outline-none transition"
              />
              <button
                type="submit"
                disabled={pinBusy || !regName.trim() || regPasscode.trim().length < 6 || !regInvite.trim()}
                className="w-full min-h-[52px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[16px] font-semibold shadow-sm transition mt-1"
              >
                {pinBusy ? 'Setting up your Haven…' : 'Create My Private Haven'}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  // If the remote Haven server tunnel is offline, show a clear reconnect screen instead of dumping
  // the user back into onboarding where every button silently fails!
  if (serverOffline && !previewOnboarding && messages.length === 0) {
    return (
      <div className="h-[100dvh] w-full bg-[#FAF8F4] flex items-center justify-center p-5">
        <div className="w-full max-w-[440px] rounded-[28px] bg-white border border-black/[0.08] shadow-[0_24px_60px_-20px_rgba(24,24,27,0.14)] p-6 space-y-4 text-center">
          <div className="flex justify-center">
            <HavenAvatar size="lg" styleVariant={profile.avatarStyle} mood="idle" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-display font-bold text-[22px] text-[#1C1917]">
              Can’t reach your Haven server
            </h1>
            <p className="text-[14.5px] text-[#57534E] leading-relaxed">
              Your Mac’s Haven backend or tunnel may have gone to sleep. Make sure Haven is running, or paste the current server link below.
            </p>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setApiBase(serverUrlInput);
              window.location.reload();
            }}
            className="space-y-2.5 text-left"
          >
            <input
              type="url"
              value={serverUrlInput}
              onChange={(e) => setServerUrlInput(e.target.value)}
              placeholder="https://your-tunnel.trycloudflare.com"
              className="w-full px-3.5 py-3 rounded-xl bg-[#F6F4EE] focus:bg-white border border-black/[0.14] focus:border-[#146C4B] text-[16px] text-[#1C1917] outline-none"
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={async () => {
                  const fresh = await discoverLiveEndpoint();
                  if (fresh) setServerUrlInput(fresh);
                  setServerOffline(false);
                  setBootstrapTick((t) => t + 1);
                }}
                className="min-h-[48px] rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] text-[#1C1917] text-[15px] font-semibold transition"
              >
                Retry
              </button>
              <button
                type="submit"
                className="min-h-[48px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] text-white text-[15px] font-semibold transition"
              >
                Connect
              </button>
            </div>
            {getApiBase() && (
              <button
                type="button"
                onClick={() => {
                  setApiBase('');
                  window.location.reload();
                }}
                className="w-full min-h-[44px] text-[13.5px] font-semibold text-[#146C4B] hover:underline"
              >
                Reset to built-in server URL
              </button>
            )}
          </form>
        </div>
      </div>
    );
  }

  if (!profile.onboardingCompleted || previewOnboarding) {
    return (
      <>
        {toast && (
          <div className="animate-msg fixed top-3 sm:top-5 left-1/2 -translate-x-1/2 z-[90] w-[calc(100%-24px)] max-w-[390px] rounded-[22px] bg-[#18181B]/95 backdrop-blur-xl text-white px-4 py-3 shadow-[0_20px_50px_rgba(0,0,0,0.34)] border border-white/10 flex items-start gap-3 text-left">
            <HavenAvatar size="sm" styleVariant={profile.avatarStyle} />
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-semibold">{toast.title}</div>
              <p className="text-[13px] text-white/90 leading-snug mt-0.5">{toast.body}</p>
            </div>
          </div>
        )}
        <OnboardingFlow
          profile={profile}
          connectors={connectors.connectors}
          integrations={integrations}
          vault={vault}
          onSaveProfile={handleSaveProfile}
          onConnectorsUpdated={setConnectors}
          onVaultUpdated={setVault}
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
          className="animate-msg fixed top-3 sm:top-5 left-1/2 -translate-x-1/2 z-[60] w-[calc(100%-24px)] max-w-[390px] rounded-[22px] bg-[#18181B]/95 backdrop-blur-xl text-white px-4 py-3 shadow-[0_20px_50px_rgba(0,0,0,0.34)] border border-white/10 flex items-start gap-3 text-left"
        >
          <HavenAvatar size="sm" styleVariant={profile.avatarStyle} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="font-semibold">{toast.title}</span>
              <span className="text-white/50 text-[11px]">now</span>
            </div>
            <p className="text-[13px] text-white/90 leading-snug line-clamp-2 mt-0.5">{toast.body}</p>
          </div>
        </button>
      )}

      {/* Edge-to-Edge Native App Shell on iPhone, Framed Porcelain Sheet on Desktop */}
      <div className="h-full w-full max-w-[660px] bg-white sm:rounded-[30px] sm:border sm:border-black/[0.06] sm:shadow-[0_26px_80px_-28px_rgba(24,24,27,0.16)] flex flex-col overflow-hidden pt-[env(safe-area-inset-top)]">
        {/* Native Centered-Profile App Bar with Clear Labeled Menu Button */}
        <header className="shrink-0 px-3 sm:px-4 pt-1.5 pb-1.5 sm:pt-2.5 sm:pb-2.5 bg-white/95 backdrop-blur-md border-b border-black/[0.06] grid grid-cols-[92px_1fr_92px] items-center z-20">
          {/* Left: Clear Labeled Menu Button (44px+ touch target, zero icon mystery!) */}
          <div className="flex items-center justify-start">
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              className="relative h-11 px-3 rounded-2xl bg-[#F5F4F0] hover:bg-[#EAE8E0] text-[#18181B] inline-flex items-center gap-1.5 font-semibold text-[14px] transition active:scale-[0.96]"
              title="Open menu"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5 stroke-[2.1] shrink-0" />
              <span>Menu</span>
              {unreadProactive && activeView !== 'chat' && (
                <span className="absolute top-1.5 right-1.5 h-2.5 w-2.5 rounded-full bg-[#1D6F52] ring-2 ring-[#F5F4F0]" />
              )}
            </button>
          </div>

          {/* Center: Living Animated Avatar + Custom Name + Live Transparent Status */}
          <button
            type="button"
            onClick={() => setActiveView((v) => (v === 'personalize' ? 'chat' : 'personalize'))}
            className="flex flex-col items-center justify-center min-w-0 group py-0.5 rounded-2xl hover:bg-[#F7F6F1]/80 transition px-1.5"
            title={`Customize ${assistantName}`}
            aria-label={`${assistantName} profile — tap to personalize`}
          >
            <HavenAvatar
              size="md"
              styleVariant={profile.avatarStyle}
              mood={isWorking ? 'thinking' : 'idle'}
            />
            <h1
              className={`mt-1 font-semibold tracking-[-0.02em] text-[#18181B] leading-tight truncate max-w-full ${
                isLarge ? 'text-[18px]' : 'text-[16px]'
              }`}
            >
              {assistantName}
            </h1>
            <div
              className={`mt-0.5 inline-flex items-center gap-1.5 max-w-full px-2.5 py-0.5 rounded-full transition ${
                isWorking
                  ? 'bg-[#EEF6F1] text-[#174A38] font-medium'
                  : 'text-zinc-600'
              } ${isLarge ? 'text-[13.5px]' : 'text-[12.5px]'}`}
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

          {/* Right: Contextual Action Only When Browser Is Live (No Duplicate Back Controls!) */}
          <div className="flex items-center justify-end">
            {vmIsLive ? (
              <button
                type="button"
                onClick={() => handleOpenBrowser(vm.lastFrame || undefined, false)}
                className="h-11 px-3 rounded-2xl bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#174A38] inline-flex items-center justify-center gap-1.5 text-[13px] font-semibold transition"
                title="View active private browser"
                aria-label="View active private browser"
              >
                <AppWindow className="w-[18px] h-[18px] stroke-[2]" />
                <span className="hidden sm:inline">View</span>
              </button>
            ) : (
              <div className="w-11" aria-hidden="true" />
            )}
          </div>
        </header>

        {/* Main Screen: Messages, Personalize, or Memory */}
        {activeView === 'chat' ? (
          <>
            {serverOffline && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setApiBase(serverUrlInput);
                  window.location.reload();
                }}
                className="shrink-0 mx-3.5 sm:mx-5 mt-2.5 rounded-[20px] bg-[#FAF8F4] border border-amber-300/70 p-3.5 space-y-2 shadow-xs"
              >
                <div className="text-[14px] font-semibold text-[#18181B]">
                  Reconnecting to your Haven server…
                </div>
                <div className="flex gap-2">
                  <input
                    type="url"
                    required
                    value={serverUrlInput}
                    onChange={(e) => setServerUrlInput(e.target.value)}
                    placeholder="https://your-haven-server.trycloudflare.com"
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-white border border-black/[0.14] text-[16px] text-[#18181B] outline-none"
                  />
                  <button
                    type="submit"
                    className="min-h-[44px] px-4 rounded-xl bg-[#146C4B] hover:bg-[#0F553B] text-white text-[14px] font-semibold shrink-0"
                  >
                    Connect
                  </button>
                </div>
              </form>
            )}

            <main ref={chatScrollRef} className="flex-1 overflow-y-auto px-4 sm:px-6 pt-4 pb-5">
              {/* Quiet Trust Strip — Name & Look live cleanly inside Menu after onboarding! */}
              <div className="flex flex-col items-center text-center pb-3 mb-2">
                <button
                  type="button"
                  onClick={() => openPrivacyTo('story')}
                  className={`min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#F7F5F0] hover:bg-[#EAE8E0] text-zinc-700 font-medium transition ${
                    isLarge ? 'text-[14.5px]' : 'text-[13px]'
                  }`}
                >
                  <Lock className="w-3.5 h-3.5 text-[#146C4B] shrink-0" />
                  <span>Private on your device</span>
                </button>
              </div>

              <div className="flex justify-center mb-3">
                <span className={`font-medium text-zinc-600 ${isLarge ? 'text-[14px]' : 'text-[12.5px]'}`}>
                  Today
                </span>
              </div>

              <div>
                {messages.map((msg, idx) => {
                  const prev = messages[idx - 1];
                  const next = messages[idx + 1];
                  const isFirstInGroup = !prev || prev.sender !== msg.sender || Boolean(msg.isProactive);
                  const isLastInGroup = !next || next.sender !== msg.sender || Boolean(next?.isProactive);
                  return (
                    <MessageBubble
                      key={msg.id}
                      message={msg}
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
                      onDismissConnect={(id) => void handleResolveConnect(id, 'dismiss')}
                      onOpenPrivacy={() => openPrivacyTo('story')}
                    />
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
                        isLarge ? 'text-[15px] sm:text-[14px]' : 'text-[13.5px] sm:text-[13px]'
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
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={
                    listening
                      ? 'Listening… speak now'
                      : `Ask ${assistantName} anything…`
                  }
                  className={`flex-1 min-w-0 w-full bg-transparent text-[#18181B] placeholder:text-zinc-600 focus:outline-none py-2 ${
                    isLarge ? 'text-[18px]' : 'text-[16px]'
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
                    isLarge ? 'px-4 font-semibold text-[15px]' : 'w-11'
                  }`}
                  aria-label="Send message"
                >
                  {isLarge && <span>Send</span>}
                  <ArrowUp className="w-5 h-5 stroke-[2.4]" />
                </button>
              </form>
            </footer>
          </>
        ) : activeView === 'personalize' ? (
          <PersonalizeView
            profile={profile}
            onSave={handleSaveProfile}
            onBackToChat={() => setActiveView('chat')}
          />
        ) : (
          <MemoryView
            items={memory}
            assistantName={assistantName}
            largeText={isLarge}
            onAdd={handleAddMemory}
            onDelete={handleDeleteMemory}
            onBackToChat={() => setActiveView('chat')}
          />
        )}
      </div>

      {/* Left Sandwich Navigation Menu Drawer */}
      <NavMenuDrawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        activeDestination={currentNavDestination}
        onNavigate={handleMenuNavigate}
        profile={profile}
        onToggleTextSize={(size) => void handleSaveProfile({ textSize: size })}
        memoryCount={memory.length}
        connectedAppsCount={connectedCount}
        savedVaultCount={vault.length}
        unreadChat={unreadProactive}
        isWorking={isWorking}
      />

      {/* Official Connection Modal (Google OAuth, Plaid Link, Apple Calendar) */}
      <RealConnectModal
        mode={connectModalMode}
        assistantName={assistantName}
        largeText={isLarge}
        integrations={integrations}
        vault={vault}
        connectors={connectors.connectors}
        onClose={() => {
          setConnectModalMode(null);
          setPendingConnectPrompt(null);
        }}
        onConnectorsUpdated={setConnectors}
        onVaultUpdated={setVault}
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
              setPendingConnectPrompt(null);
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

      {/* Privacy, Connected Apps & Saved Info Drawer */}
      <PrivacyDrawer
        open={drawerOpen}
        initialTab={drawerTab}
        profile={profile}
        account={account}
        inviteCode={inviteCode}
        testers={testers}
        onTestersUpdated={setTesters}
        onSignOut={handleSignOut}
        onClose={() => setDrawerOpen(false)}
        config={config}
        vault={vault}
        audit={audit}
        connectors={connectors}
        integrations={integrations}
        accessPin={serverAccessPin}
        onAccessPinChanged={(nextPin) => {
          if (account?.role === 'owner') {
            setServerAccessPin(nextPin);
            setAccessPin(nextPin);
          }
        }}
        onIntegrationsUpdated={setIntegrations}
        notificationsEnabled={notificationsEnabled}
        onEnableNotifications={handleEnableNotifications}
        onSendTestNotification={handleSendTestNotification}
        vm={vm}
        onToggleConnector={handleToggleConnector}
        onOpenRealConnect={(mode) => setConnectModalMode(mode)}
        onBackupRestored={handleBackupRestored}
        onSaveConfig={handleSaveConfig}
        onTestConfig={handleTestConfig}
        onAddVaultEntry={handleAddVaultEntry}
        onDeleteVaultEntry={handleDeleteVaultEntry}
        onShredVm={handleShredVm}
        onReplayOnboarding={() => void handleSaveProfile({ onboardingCompleted: false })}
      />
    </div>
  );
}
