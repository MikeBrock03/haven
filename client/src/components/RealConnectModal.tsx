import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Calendar,
  Landmark,
  Lock,
  Check,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Eye,
  EyeOff,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Trash2,
  ShieldCheck,
  Globe,
} from 'lucide-react';
import type {
  ConnectorDefinition,
  ConnectorsSnapshot,
  IntegrationReadiness,
  VaultEntryMeta,
} from '../types';
import { apiFetch, apiUrl, withPinParam } from '../lib/api';
import type { AuthedJsonFetch } from './WorkspaceViews';

export type RealConnectMode = 'google' | 'calendar' | 'gmail' | 'plaid' | 'apple';

interface PlaidLinkHandler {
  open: () => void;
  destroy?: () => void;
}

interface PlaidLinkMetadata {
  institution?: { name?: string; institution_id?: string } | null;
}

declare global {
  interface Window {
    Plaid?: {
      create: (config: {
        token: string;
        receivedRedirectUri?: string;
        onSuccess: (publicToken: string, metadata?: PlaidLinkMetadata) => void;
        onExit?: (err?: { display_message?: string; error_message?: string } | null) => void;
      }) => PlaidLinkHandler;
    };
  }
}

export interface InteractiveBankTarget {
  siteName: string;
  domain: string;
  loginUrl: string;
}

interface RealConnectModalProps {
  mode: RealConnectMode | null;
  assistantName: string;
  largeText?: boolean;
  integrations: IntegrationReadiness;
  vault: VaultEntryMeta[];
  connectors: ConnectorDefinition[];
  returnStep?: number;
  authedFetch?: AuthedJsonFetch;
  onClose: () => void;
  onConnectorsUpdated: (snap: ConnectorsSnapshot) => void;
  onVaultUpdated: (entries: VaultEntryMeta[]) => void;
  onDeleteVaultEntry?: (id: string) => Promise<void>;
  onIntegrationsUpdated?: (info: IntegrationReadiness) => void;
  onStartInteractiveBank?: (bank: InteractiveBankTarget) => Promise<void>;
  onBeforeExternalRedirect?: () => Promise<void> | void;
  onConnectedSuccess?: (mode: RealConnectMode) => void;
}

export interface BankOption {
  id: string;
  siteName: string;
  domain: string;
  loginUrl: string;
  badge: string;
}

export const BANK_OPTIONS: BankOption[] = [
  {
    id: 'chase',
    siteName: 'Chase',
    domain: 'chase.com',
    loginUrl: 'https://secure.chase.com/web/auth/dashboard',
    badge: 'Checking & Cards',
  },
  {
    id: 'capitalone',
    siteName: 'Capital One',
    domain: 'capitalone.com',
    loginUrl: 'https://verified.capitalone.com/auth/signin',
    badge: 'Cards & Banking',
  },
  {
    id: 'bofa',
    siteName: 'Bank of America',
    domain: 'bankofamerica.com',
    loginUrl: 'https://www.bankofamerica.com/',
    badge: 'Checking & Cards',
  },
  {
    id: 'vanguard',
    siteName: 'Vanguard',
    domain: 'vanguard.com',
    loginUrl: 'https://logon.vanguard.com/logon',
    badge: 'Investments & IRA',
  },
  {
    id: 'fidelity',
    siteName: 'Fidelity',
    domain: 'fidelity.com',
    loginUrl: 'https://digital.fidelity.com/prgw/digital/login/full-page',
    badge: 'Investments & 401(k)',
  },
  {
    id: 'schwab',
    siteName: 'Charles Schwab',
    domain: 'schwab.com',
    loginUrl: 'https://client.schwab.com/Login/SignOn/CustomerCenterLogin.aspx',
    badge: 'Brokerage & Bank',
  },
  {
    id: 'citi',
    siteName: 'Citi',
    domain: 'citi.com',
    loginUrl: 'https://online.citi.com/US/login.do',
    badge: 'Cards & Banking',
  },
  {
    id: 'wellsfargo',
    siteName: 'Wells Fargo',
    domain: 'wellsfargo.com',
    loginUrl: 'https://connect.secure.wellsfargo.com/auth/login/present',
    badge: 'Checking & Savings',
  },
  {
    id: 'other',
    siteName: 'Other Bank',
    domain: '',
    loginUrl: '',
    badge: 'Any bank website',
  },
];

export function countSavedBanksInVault(vault: VaultEntryMeta[]): VaultEntryMeta[] {
  const knownBankDomains = BANK_OPTIONS.map((b) => b.domain).filter(Boolean);
  return vault.filter((entry) =>
    entry.pinnedDomains.some((d) => {
      const lower = d.toLowerCase();
      return (
        knownBankDomains.some((bd) => lower === bd || lower.endsWith(`.${bd}`)) ||
        /\b(bank|credit|vanguard|fidelity|schwab|chase|amex|citi|capitalone|wells|usbank|pnc|ally|sofi|robinhood)\b/i.test(
          `${entry.label} ${lower}`
        )
      );
    })
  );
}

export const GoogleLogoMark: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg width="20" height="20" viewBox="0 0 24 24" className={`shrink-0 ${className}`} aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
    />
  </svg>
);

export const RealConnectModal: React.FC<RealConnectModalProps> = ({
  mode,
  assistantName,
  largeText = false,
  integrations,
  vault,
  connectors,
  returnStep,
  authedFetch,
  onClose,
  onConnectorsUpdated,
  onVaultUpdated,
  onDeleteVaultEntry,
  onStartInteractiveBank,
  onBeforeExternalRedirect,
  onConnectedSuccess,
}) => {
  const normalizedMode: 'google' | 'plaid' | 'apple' | null =
    mode === 'calendar' || mode === 'gmail' || mode === 'google'
      ? 'google'
      : mode === 'plaid'
        ? 'plaid'
        : mode === 'apple'
          ? 'apple'
          : null;

  // Bank picker & sign-in state (ZERO Plaid Client ID / Sandbox Secret in consumer UI!)
  const [selectedBank, setSelectedBank] = useState<BankOption | null>(null);
  const [showWebsiteBankFallback, setShowWebsiteBankFallback] = useState(false);
  const [showVaultLoginForm, setShowVaultLoginForm] = useState(false);
  const [customBankName, setCustomBankName] = useState('');
  const [customBankDomain, setCustomBankDomain] = useState('');
  const [bankUsername, setBankUsername] = useState('');
  const [bankPassword, setBankPassword] = useState('');
  const [showBankPass, setShowBankPass] = useState(false);
  const [confirmRemoveBankId, setConfirmRemoveBankId] = useState<string | null>(null);
  const [confirmDisconnectKey, setConfirmDisconnectKey] = useState<'google' | 'plaid' | 'apple' | null>(null);

  // Apple Calendar (.ics / iCloud share link)
  const [icsUrl, setIcsUrl] = useState('');
  const [showAppleHelp, setShowAppleHelp] = useState(false);
  const [calPreview, setCalPreview] = useState<Array<{ title: string; start: string }> | null>(null);

  // Shared status
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const googlePopupPollRef = useRef<number | null>(null);
  const modalSeqRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const onConnectedSuccessRef = useRef(onConnectedSuccess);
  onConnectedSuccessRef.current = onConnectedSuccess;
  const clearGooglePopupPoll = () => {
    if (googlePopupPollRef.current !== null) {
      window.clearInterval(googlePopupPollRef.current);
      googlePopupPollRef.current = null;
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      modalSeqRef.current += 1;
      clearGooglePopupPoll();
    };
  }, []);

  const savedBanks = useMemo(() => countSavedBanksInVault(vault), [vault]);
  const calConnector = connectors.find((c) => c.id === 'calendar');
  const gmailConnector = connectors.find((c) => c.id === 'gmail');
  const plaidConnector = connectors.find((c) => c.id === 'plaid');

  // Listen for official Google OAuth popup completion ONLY while in Google mode
  useEffect(() => {
    if (normalizedMode !== 'google') return;
    const allowedOrigins = new Set<string>([window.location.origin]);
    try {
      allowedOrigins.add(new URL(apiUrl('/'), window.location.href).origin);
    } catch {
      // ignore
    }
    const onMsg = (ev: MessageEvent) => {
      if (!allowedOrigins.has(ev.origin)) return;
      const data = ev.data as {
        type?: string;
        ok?: boolean;
        email?: string;
        events?: number;
        emails?: number;
        error?: string;
      } | null;
      if (!data || data.type !== 'haven-google-connected') return;
      clearGooglePopupPoll();
      setBusy(false);
      if (data.ok) {
        setError(null);
        const who = data.email ? ` as ${data.email}` : '';
        setSuccessMsg(
          `Signed in with Google${who}! Synced ${data.events ?? 0} upcoming calendar events and ${data.emails ?? 0} recent emails.`
        );
        onConnectedSuccessRef.current?.('google');
      } else {
        setError(data.error || 'Google sign-in was cancelled.');
      }
    };
    window.addEventListener('message', onMsg);
    return () => {
      window.removeEventListener('message', onMsg);
      clearGooglePopupPoll();
    };
  }, [normalizedMode]);

  // Reset busy state if user taps Safari Back (iOS bfcache restore) after full-tab OAuth redirect
  useEffect(() => {
    if (!normalizedMode) return;
    const onPageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted) {
        setBusy(false);
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [normalizedMode]);

  // Reset transient feedback, credential drafts, AND in-flight busy state whenever modal mode opens, switches, or closes
  useEffect(() => {
    modalSeqRef.current += 1;
    clearGooglePopupPoll();
    setBusy(false);
    setError(null);
    setSuccessMsg(null);
    setCalPreview(null);
    setSelectedBank(null);
    setShowWebsiteBankFallback(false);
    setShowVaultLoginForm(false);
    setCustomBankName('');
    setCustomBankDomain('');
    setBankUsername('');
    setBankPassword('');
    setShowBankPass(false);
    setConfirmRemoveBankId(null);
    setConfirmDisconnectKey(null);
    setIcsUrl('');
    setShowAppleHelp(false);
  }, [mode]);

  // Escape closes the modal cleanly
  useEffect(() => {
    if (!normalizedMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [normalizedMode, onClose]);

  if (!normalizedMode) return null;

  const fetchJson = async <T extends Record<string, unknown>>(
    path: string,
    init?: RequestInit,
    fallbackError = 'Could not reach Haven right now — please try again.'
  ): Promise<{ ok: boolean; stale?: boolean; data: T; error?: string }> => {
    if (authedFetch) {
      const res = await authedFetch<T>(path, init, fallbackError);
      return { ok: res.ok, stale: res.stale, data: (res.data || {}) as T, error: res.error };
    }
    try {
      const res = await apiFetch(path, init);
      const data = (await res.json().catch(() => ({}))) as T & {
        error?: string;
        retryAfterSec?: number;
      };
      if (res.status === 401) {
        return { ok: false, data, error: 'Your session expired — please sign in again.' };
      }
      if (res.status === 429) {
        const wait = typeof data.retryAfterSec === 'number' && data.retryAfterSec > 0 ? data.retryAfterSec : 60;
        return {
          ok: false,
          data,
          error: `Too many requests — please wait ${wait} seconds and try again.`,
        };
      }
      if (!res.ok) {
        const rawErr = typeof data.error === 'string' ? data.error : '';
        const friendly =
          rawErr && rawErr !== 'pin_required' && rawErr !== 'rate_limited' ? rawErr : fallbackError;
        return { ok: false, data, error: friendly };
      }
      return { ok: true, data };
    } catch {
      return { ok: false, data: {} as T, error: fallbackError };
    }
  };

  const isBankSaved = (domain: string) =>
    Boolean(
      domain &&
        vault.some((v) =>
          v.pinnedDomains.some((d) => d.toLowerCase() === domain || d.toLowerCase().endsWith(`.${domain}`))
        )
    );

  const launchGoogleOAuthPopup = async () => {
    if (busy) return;
    const seq = modalSeqRef.current;
    const wasGoogleConnected =
      Boolean(calConnector?.connected && calConnector.sourceLabel?.includes('Google')) ||
      Boolean(gmailConnector?.connected);
    const prevGoogleStamp = `${gmailConnector?.connectedAt || ''}|${calConnector?.connectedAt || ''}`;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      try {
        await onBeforeExternalRedirect?.();
      } catch {
        // non-fatal
      }
      if (seq !== modalSeqRef.current || !isMountedRef.current) return;
      const returnTo = `${window.location.origin}${window.location.pathname}${
        returnStep === 4 ? '?step=4' : ''
      }`;
      const isMobileSafari = /iPhone|iPad|iPod/i.test(navigator.userAgent);
      const fullTabUrl = withPinParam(
        apiUrl(`/api/oauth/google/start?returnTo=${encodeURIComponent(returnTo)}`)
      );
      if (isMobileSafari) {
        window.location.href = fullTabUrl;
        return;
      }
      const popupUrl = withPinParam(
        apiUrl(`/api/oauth/google/start?popup=1&returnTo=${encodeURIComponent(returnTo)}`)
      );
      const width = 520;
      const height = 660;
      const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
      const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
      const popup = window.open(
        popupUrl,
        'haven_google_oauth',
        `width=${width},height=${height},left=${left},top=${top},noopener=no`
      );
      if (!popup) {
        window.location.href = fullTabUrl;
      } else {
        clearGooglePopupPoll();
        googlePopupPollRef.current = window.setInterval(async () => {
          if (seq !== modalSeqRef.current || !isMountedRef.current) {
            clearGooglePopupPoll();
            return;
          }
          if (popup.closed) {
            clearGooglePopupPoll();
            setBusy(false);
            // COOP-proof sync: even if accounts.google.com severed window.opener, refresh live connectors now!
            const res = await fetchJson<{ connectors?: ConnectorsSnapshot }>('/api/bootstrap');
            if (seq !== modalSeqRef.current || !isMountedRef.current) return;
            if (!res.stale && res.ok && res.data.connectors) {
              onConnectorsUpdated(res.data.connectors);
              const list = (res.data.connectors.connectors || []) as ConnectorDefinition[];
              const gm = list.find((c) => c.id === 'gmail');
              const ca = list.find((c) => c.id === 'calendar');
              const nowGoogleConnected =
                Boolean(gm?.connected) || Boolean(ca?.connected && ca.sourceLabel?.includes('Google'));
              const nextGoogleStamp = `${gm?.connectedAt || ''}|${ca?.connectedAt || ''}`;
              const actuallyCompleted =
                nowGoogleConnected && (!wasGoogleConnected || nextGoogleStamp !== prevGoogleStamp);
              if (actuallyCompleted) {
                setError(null);
                setSuccessMsg(
                  `Signed in with Google! Synced ${ca?.itemCount ?? 0} upcoming calendar events and ${gm?.itemCount ?? 0} recent emails.`
                );
                onConnectedSuccessRef.current?.('google');
              }
            }
          }
        }, 700);
      }
    } catch {
      if (seq === modalSeqRef.current && isMountedRef.current) {
        setError('Could not start Google Sign-In right now — please try again.');
        setBusy(false);
      }
    }
  };

  const launchPlaidLink = async () => {
    if (busy) return;
    const seq = modalSeqRef.current;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      try {
        await onBeforeExternalRedirect?.();
      } catch {
        // non-fatal
      }
      if (seq !== modalSeqRef.current || !isMountedRef.current) return;
      const redirectUri =
        window.location.protocol === 'https:'
          ? `${window.location.origin}${window.location.pathname}`
          : undefined;
      const res = await fetchJson<{ link_token?: string }>(
        '/api/plaid/link-token',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(redirectUri ? { redirectUri } : {}),
        },
        'Could not start Plaid right now.'
      );
      if (seq !== modalSeqRef.current || !isMountedRef.current) return;
      if (res.stale) {
        setBusy(false);
        return;
      }
      if (!res.ok || !res.data.link_token) {
        setError(res.error || 'Could not start Plaid right now.');
        setBusy(false);
        return;
      }
      const linkToken = res.data.link_token;
      if (!window.Plaid?.create) {
        setError('Plaid is still loading — please tap again in a second.');
        setBusy(false);
        return;
      }
      try {
        sessionStorage.setItem('haven_plaid_link_token', linkToken);
        localStorage.setItem(
          'haven_plaid_link_token',
          JSON.stringify({ token: linkToken, ts: Date.now() })
        );
      } catch {
        // ignore storage restrictions
      }
      const clearStoredPlaidToken = () => {
        try {
          sessionStorage.removeItem('haven_plaid_link_token');
          localStorage.removeItem('haven_plaid_link_token');
        } catch {
          // ignore
        }
      };
      const handler = window.Plaid.create({
        token: linkToken,
        onSuccess: async (publicToken: string, metadata?: PlaidLinkMetadata) => {
          try {
            clearStoredPlaidToken();
            const ex = await fetchJson<{
              connectors?: ConnectorsSnapshot;
              accountsCount?: number;
              holdingsCount?: number;
              transactionsCount?: number;
              count?: number;
              institutionName?: string;
            }>(
              '/api/plaid/exchange',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  public_token: publicToken,
                  institution: metadata?.institution || undefined,
                }),
              },
              'Could not finish linking your bank.'
            );
            if (ex.stale || !isMountedRef.current) return;
            if (!ex.ok) {
              if (seq === modalSeqRef.current) {
                setError(ex.error || 'Could not finish linking your bank.');
              }
            } else {
              const exData = ex.data;
              if (exData.connectors) onConnectorsUpdated(exData.connectors);
              if (seq === modalSeqRef.current) {
                const accts = exData.accountsCount ?? 0;
                const holds = exData.holdingsCount ?? 0;
                const txs = exData.transactionsCount ?? exData.count ?? 0;
                const bankName = exData.institutionName ? `${exData.institutionName} connected! ` : 'Account connected! ';
                const parts: string[] = [`${accts} ${accts === 1 ? 'account' : 'accounts'}`];
                if (holds > 0) parts.push(`${holds} investment ${holds === 1 ? 'holding' : 'holdings'}`);
                if (txs > 0) parts.push(`${txs} recent ${txs === 1 ? 'transaction' : 'transactions'}`);
                setSuccessMsg(`${bankName}Loaded ${parts.join(', ')} strictly view-only.`);
              }
              onConnectedSuccessRef.current?.('plaid');
            }
          } finally {
            if (seq === modalSeqRef.current && isMountedRef.current) {
              setBusy(false);
            }
          }
        },
        onExit: (err) => {
          clearStoredPlaidToken();
          if (seq !== modalSeqRef.current || !isMountedRef.current) return;
          setBusy(false);
          if (err?.display_message || err?.error_message) {
            setError(err.display_message || err.error_message || null);
          }
        },
      });
      handler.open();
    } catch {
      if (seq === modalSeqRef.current && isMountedRef.current) {
        setError('Could not reach Plaid right now.');
        setBusy(false);
      }
    }
  };

  const handleSyncPlaidNow = async () => {
    if (busy) return;
    const seq = modalSeqRef.current;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await fetchJson<{
        connectors?: ConnectorsSnapshot;
        accountsCount?: number;
        holdingsCount?: number;
        transactionsCount?: number;
      }>('/api/plaid/sync', { method: 'POST' }, 'Could not sync Plaid right now — try connecting again.');
      if (res.stale || seq !== modalSeqRef.current || !isMountedRef.current) return;
      if (!res.ok) {
        setError(res.error || 'Could not sync Plaid right now — try connecting again.');
        return;
      }
      const data = res.data;
      if (data.connectors) onConnectorsUpdated(data.connectors);
      const parts: string[] = [`${data.accountsCount ?? 0} ${(data.accountsCount ?? 0) === 1 ? 'account' : 'accounts'}`];
      if ((data.holdingsCount ?? 0) > 0) parts.push(`${data.holdingsCount} holdings`);
      if ((data.transactionsCount ?? 0) > 0) parts.push(`${data.transactionsCount} recent transactions`);
      setSuccessMsg(`Synced ${parts.join(', ')}.`);
    } finally {
      if (seq === modalSeqRef.current && isMountedRef.current) setBusy(false);
    }
  };

  const handleContinueWithGoogle = () => {
    setError(null);
    setSuccessMsg(null);
    if (!integrations.googleConfigured) {
      setError('Google Sign-In is temporarily unavailable on this server. Please check back in a moment.');
      return;
    }
    void launchGoogleOAuthPopup();
  };

  const handleSyncGoogleNow = async () => {
    if (busy) return;
    const seq = modalSeqRef.current;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await fetchJson<{
        connectors?: ConnectorsSnapshot;
        email?: string;
        eventsCount?: number;
        emailsCount?: number;
      }>('/api/oauth/google/sync', { method: 'POST' }, 'Could not sync Google right now — try signing in again.');
      if (res.stale || seq !== modalSeqRef.current || !isMountedRef.current) return;
      if (!res.ok) {
        setError(res.error || 'Could not sync Google right now — try signing in again.');
        return;
      }
      const data = res.data;
      if (data.connectors) onConnectorsUpdated(data.connectors);
      setSuccessMsg(
        `Synced Google${data.email ? ` (${data.email})` : ''} · ${data.eventsCount ?? 0} upcoming events and ${data.emailsCount ?? 0} recent emails.`
      );
    } finally {
      if (seq === modalSeqRef.current && isMountedRef.current) setBusy(false);
    }
  };

  const connectIcsUrl = async (rawUrl: string) => {
    if (!rawUrl.trim() || busy) return;
    const seq = modalSeqRef.current;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    setCalPreview(null);
    try {
      const res = await fetchJson<{
        connectors?: ConnectorsSnapshot;
        previewEvents?: Array<{ title: string; start: string }>;
        sourceLabel?: string;
        count?: number;
      }>(
        '/api/connect/calendar/ics',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: rawUrl.trim() }),
        },
        'Could not connect that calendar link.'
      );
      if (res.stale || seq !== modalSeqRef.current || !isMountedRef.current) return;
      if (!res.ok) {
        setError(res.error || 'Could not connect that calendar link.');
        return;
      }
      const data = res.data;
      if (data.connectors) onConnectorsUpdated(data.connectors);
      setCalPreview(data.previewEvents || []);
      setSuccessMsg(
        `Connected ${data.sourceLabel || 'Apple Calendar'} · Synced ${data.count ?? 0} ${
          data.count === 1 ? 'event' : 'events'
        }.`
      );
      setIcsUrl('');
      onConnectedSuccess?.('apple');
    } finally {
      if (seq === modalSeqRef.current && isMountedRef.current) setBusy(false);
    }
  };

  const handleRefreshCalendar = async () => {
    if (busy) return;
    const seq = modalSeqRef.current;
    setBusy(true);
    setError(null);
    try {
      const res = await fetchJson<{
        connectors?: ConnectorsSnapshot;
        previewEvents?: Array<{ title: string; start: string }>;
        count?: number;
      }>('/api/connect/calendar/refresh', { method: 'POST' }, 'Could not refresh calendar.');
      if (res.stale || seq !== modalSeqRef.current || !isMountedRef.current) return;
      if (!res.ok) {
        setError(res.error || 'Could not refresh calendar.');
        return;
      }
      const data = res.data;
      if (data.connectors) onConnectorsUpdated(data.connectors);
      setCalPreview(data.previewEvents || []);
      setSuccessMsg(`Refreshed! Loaded ${data.count ?? 0} upcoming events.`);
    } finally {
      if (seq === modalSeqRef.current && isMountedRef.current) setBusy(false);
    }
  };

  const handleLaunchInteractiveBank = async () => {
    if (!selectedBank || !onStartInteractiveBank || busy) return;
    const finalName = selectedBank.id === 'other' ? customBankName.trim() : selectedBank.siteName;
    const finalDomain =
      selectedBank.id === 'other'
        ? customBankDomain
            .trim()
            .replace(/^https?:\/\//i, '')
            .replace(/^www\./i, '')
            .split('/')[0]
        : selectedBank.domain;
    const finalUrl =
      selectedBank.id === 'other'
        ? finalDomain
          ? `https://${finalDomain}`
          : ''
        : selectedBank.loginUrl;

    if (!finalName || !finalDomain || !finalUrl) {
      setError('Please enter your bank name and website (like wellsfargo.com).');
      return;
    }

    const seq = modalSeqRef.current;
    setBusy(true);
    setError(null);
    try {
      await onStartInteractiveBank({
        siteName: finalName,
        domain: finalDomain,
        loginUrl: finalUrl,
      });
    } catch (err) {
      if (seq === modalSeqRef.current && isMountedRef.current) {
        setError(err instanceof Error ? err.message : 'Could not open that bank website right now.');
      }
    } finally {
      if (seq === modalSeqRef.current && isMountedRef.current) setBusy(false);
    }
  };

  const handleSaveDirectBank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBank || busy) return;
    const finalName = selectedBank.id === 'other' ? customBankName.trim() : selectedBank.siteName;
    const finalDomain =
      selectedBank.id === 'other'
        ? customBankDomain
            .trim()
            .replace(/^https?:\/\//i, '')
            .replace(/^www\./i, '')
            .split('/')[0]
        : selectedBank.domain;

    if (!finalName || !finalDomain || !bankUsername.trim() || !bankPassword.trim()) {
      setError('Please fill in all fields to save this sign-in on your device.');
      return;
    }
    const seq = modalSeqRef.current;
    setBusy(true);
    setError(null);
    try {
      const res = await fetchJson<{ entries?: VaultEntryMeta[] }>(
        '/api/connect/bank',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            siteName: finalName,
            domain: finalDomain,
            username: bankUsername.trim(),
            password: bankPassword,
          }),
        },
        'Could not save site login.'
      );
      if (res.stale || seq !== modalSeqRef.current || !isMountedRef.current) return;
      if (!res.ok) {
        setError(res.error || 'Could not save site login.');
        return;
      }
      if (res.data.entries) onVaultUpdated(res.data.entries);
      setBankUsername('');
      setBankPassword('');
      setShowBankPass(false);
      setCustomBankName('');
      setCustomBankDomain('');
      setConfirmRemoveBankId(null);
      setSelectedBank(null);
      setShowVaultLoginForm(false);
      setSuccessMsg(
        `${finalName} is locked safely on this device. ${assistantName} always asks Yes or No before signing in.`
      );
      onConnectedSuccess?.('plaid');
    } finally {
      if (seq === modalSeqRef.current && isMountedRef.current) setBusy(false);
    }
  };

  const handleDisconnect = async (ids: Array<'calendar' | 'gmail' | 'plaid'>) => {
    const seq = modalSeqRef.current;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      let latest: ConnectorsSnapshot | null = null;
      for (const id of ids) {
        const res = await fetchJson<{ connectors?: ConnectorsSnapshot }>(
          `/api/connectors/${id}/disconnect`,
          { method: 'POST' },
          'Could not disconnect that account right now.'
        );
        if (res.stale || seq !== modalSeqRef.current || !isMountedRef.current) return;
        if (!res.ok) {
          setError(res.error || 'Could not disconnect that account right now.');
          return;
        }
        if (res.data.connectors) latest = res.data.connectors;
      }
      if (latest) onConnectorsUpdated(latest);
      setCalPreview(null);
      setSuccessMsg('Disconnected and cleared from this device.');
    } finally {
      if (seq === modalSeqRef.current && isMountedRef.current) setBusy(false);
    }
  };

  const googleConnected =
    Boolean(calConnector?.connected && calConnector.sourceLabel?.includes('Google')) ||
    Boolean(gmailConnector?.connected);

  const headerMeta =
    normalizedMode === 'google'
      ? {
          icon: <GoogleLogoMark className="w-6 h-6" />,
          iconBg: 'bg-white border border-black/[0.08]',
          title: 'Sign in with Google',
          sub: 'Google Calendar & Gmail · Schedule, send & manage mail',
        }
      : normalizedMode === 'plaid'
        ? {
            icon: <Landmark className="w-5 h-5" />,
            iconBg: 'bg-[#EEF6F1] text-[#146C4B]',
            title: 'Connect Banks & Cards',
            sub: integrations.plaidConfigured
              ? 'Bank-grade view-only link via Plaid · Zero password shared'
              : 'Pick your bank and sign in directly on its official website',
          }
        : {
            icon: <Calendar className="w-5 h-5" />,
            iconBg: 'bg-[#FFF1EE] text-[#C9483B]',
            title: 'Connect Apple Calendar',
            sub: 'Apple Calendar share link (view-only · use Google Calendar to add or edit events)',
          };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-[#141416]/45 backdrop-blur-[5px] p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={headerMeta.title}
    >
      <div className="animate-modal w-full sm:max-w-[490px] max-h-[92dvh] rounded-t-[30px] sm:rounded-[30px] bg-white shadow-[0_32px_90px_-16px_rgba(0,0,0,0.34)] border border-black/[0.07] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 sm:px-6 pt-5 pb-4 border-b border-black/[0.06] flex items-start justify-between gap-3 shrink-0 bg-[#FAF9F6]">
          <div className="flex items-start gap-3 min-w-0">
            <div className={`h-11 w-11 rounded-2xl flex items-center justify-center shrink-0 ${headerMeta.iconBg}`}>
              {headerMeta.icon}
            </div>
            <div className="min-w-0">
              <h2
                className={`font-display font-bold text-[#17171A] leading-tight ${
                  largeText ? 'text-[1.3125rem]' : 'text-[1.1875rem]'
                }`}
              >
                {headerMeta.title}
              </h2>
              <p className={`text-zinc-600 mt-0.5 leading-snug ${largeText ? 'text-[0.90625rem]' : 'text-[0.8125rem]'}`}>
                {headerMeta.sub}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-11 w-11 rounded-full bg-black/[0.07] hover:bg-black/[0.12] text-[#17171A] flex items-center justify-center shrink-0 transition"
            aria-label="Close connection window"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 pt-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-4">
          {error && (
            <div className="rounded-2xl bg-rose-50 border border-rose-200 px-4 py-3 flex items-start gap-2.5 text-rose-800 text-[0.875rem] leading-snug">
              <AlertCircle className="w-[18px] h-[18px] shrink-0 mt-0.5 text-rose-600" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="rounded-2xl bg-[#EEF6F1] border border-[#146C4B]/25 px-4 py-3.5 space-y-2.5 text-[#0F4D36]">
              <div className="flex items-start gap-2.5 text-[0.90625rem] font-semibold leading-snug">
                <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5 text-[#146C4B]" />
                <span>{successMsg}</span>
              </div>
              {calPreview && calPreview.length > 0 && (
                <div className="pl-7 space-y-1.5 text-[0.84375rem] text-[#17171A]">
                  {calPreview.map((ev, i) => (
                    <div key={i} className="rounded-xl bg-white/90 border border-black/[0.06] px-3 py-2">
                      <div className="font-semibold truncate">{ev.title}</div>
                      <div className="text-[0.78125rem] text-zinc-600">{ev.start}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ==================== MODE 1: OFFICIAL SIGN IN WITH GOOGLE (FULL CALENDAR + GMAIL READ & WRITE) ==================== */}
          {normalizedMode === 'google' && (
            <div className="space-y-4">
              {googleConnected && (
                <div className="rounded-2xl bg-[#EEF6F1] border border-[#146C4B]/20 p-4 space-y-3">
                  <div className="min-w-0">
                    <div className="text-[0.90625rem] font-semibold text-[#0F4D36] flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-[#146C4B] shrink-0" />
                      <span className="truncate">
                        {gmailConnector?.sourceLabel || calConnector?.sourceLabel || 'Google connected'}
                      </span>
                    </div>
                    <div className="text-[0.8125rem] text-[#174A38] mt-0.5">
                      {[
                        calConnector?.connected ? `${calConnector.itemCount} upcoming events` : null,
                        gmailConnector?.connected ? `${gmailConnector.itemCount} recent emails` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Google Calendar & Gmail ready'}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSyncGoogleNow()}
                      className="flex-1 min-w-[120px] min-h-[44px] px-3 rounded-full bg-white border border-black/[0.08] hover:bg-[#FAF9F6] text-[#17171A] text-[0.84375rem] font-semibold inline-flex items-center justify-center gap-1.5 transition"
                    >
                      <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
                      <span>Sync now</span>
                    </button>
                    {confirmDisconnectKey === 'google' ? (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmDisconnectKey(null)}
                          className="min-h-[44px] px-3.5 rounded-full bg-white border border-black/[0.08] text-zinc-700 text-[0.84375rem] font-semibold disabled:opacity-50"
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setConfirmDisconnectKey(null);
                            await handleDisconnect(['calendar', 'gmail']);
                          }}
                          className="min-h-[44px] px-4 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[0.84375rem] font-semibold disabled:opacity-50 transition"
                        >
                          Disconnect
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDisconnectKey('google')}
                        className="min-h-[44px] px-4 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 text-[0.84375rem] font-semibold shrink-0 transition"
                      >
                        Disconnect
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="rounded-[22px] bg-[#F7F5F0] border border-black/[0.06] p-4 space-y-2.5 text-[0.875rem] text-zinc-700">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-[18px] h-[18px] text-[#146C4B] shrink-0 mt-0.5" />
                  <span>
                    Signs in directly through <strong>Google’s official page</strong> — {assistantName} never asks for or sees your Google password.
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-[18px] h-[18px] text-[#146C4B] shrink-0 mt-0.5" />
                  <span>
                    <strong>Full Calendar &amp; Gmail help:</strong> {assistantName} adds or removes calendar events and cleans up trash right away, and always asks <strong>Yes or No</strong> before sending emails.
                  </span>
                </div>
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={handleContinueWithGoogle}
                className="w-full min-h-[54px] px-5 rounded-full bg-white hover:bg-[#FAF9F6] border-2 border-black/[0.14] hover:border-[#146C4B] text-[#17171A] text-[1rem] font-semibold shadow-xs flex items-center justify-center gap-3 transition active:scale-[0.985]"
              >
                {busy ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin text-[#146C4B]" />
                    <span>Waiting for Google sign-in…</span>
                  </>
                ) : (
                  <>
                    <GoogleLogoMark className="w-5 h-5" />
                    <span>{googleConnected ? 'Reconnect with Google' : 'Continue with Google'}</span>
                  </>
                )}
              </button>
              <p className="text-[0.78125rem] text-zinc-500 text-center leading-snug px-2">
                Preview tip: if Google shows an unverified app notice, tap <strong>Advanced</strong> → <strong>Go to Haven</strong> to finish signing in.
              </p>
            </div>
          )}

          {/* ==================== MODE 2: BANKS & CARDS (1-TAP PLAID WHEN READY, PLUS WEBSITE SIGN-IN FALLBACK) ==================== */}
          {normalizedMode === 'plaid' && (
            <div className="space-y-4">
              {plaidConnector?.connected && (
                <div className="rounded-2xl bg-[#EEF6F1] border border-[#146C4B]/20 p-4 flex flex-col gap-3">
                  <div className="min-w-0">
                    <div className="text-[0.90625rem] font-semibold text-[#0F4D36] flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-[#146C4B] shrink-0" />
                      <span>Connected via Plaid</span>
                    </div>
                    <div className="text-[0.8125rem] text-[#174A38] mt-0.5 leading-snug">
                      {plaidConnector.itemCount > 0
                        ? `${plaidConnector.sourceLabel ? `${plaidConnector.sourceLabel} · ` : ''}${plaidConnector.itemCount} ${plaidConnector.itemCount === 1 ? 'item' : 'items'} synced view-only`
                        : `${plaidConnector.sourceLabel || 'Bank accounts linked'} · Synced view-only`}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSyncPlaidNow()}
                      className="min-h-[44px] px-4 rounded-full bg-white hover:bg-[#FAF9F6] border border-[#146C4B]/25 text-[#0F4D36] text-[0.84375rem] font-semibold flex items-center gap-1.5 transition"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                      <span>Sync now</span>
                    </button>
                    {confirmDisconnectKey === 'plaid' ? (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmDisconnectKey(null)}
                          className="min-h-[44px] px-3.5 rounded-full bg-white border border-black/[0.08] text-zinc-700 text-[0.84375rem] font-semibold disabled:opacity-50"
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setConfirmDisconnectKey(null);
                            await handleDisconnect(['plaid']);
                          }}
                          className="min-h-[44px] px-4 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[0.84375rem] font-semibold disabled:opacity-50 transition"
                        >
                          Disconnect
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDisconnectKey('plaid')}
                        className="min-h-[44px] px-4 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 text-[0.84375rem] font-semibold transition"
                      >
                        Disconnect
                      </button>
                    )}
                  </div>
                </div>
              )}

              {integrations.plaidConfigured && !showWebsiteBankFallback && !selectedBank ? (
                <>
                  <div className="rounded-[22px] bg-[#F7F5F0] border border-black/[0.06] p-4 space-y-2.5 text-[0.875rem] text-zinc-700">
                    <div className="flex items-start gap-2.5">
                      <ShieldCheck className="w-[18px] h-[18px] text-[#146C4B] shrink-0 mt-0.5" />
                      <span>
                        Links securely through <strong>Plaid</strong> (used by Chase, Capital One, Bank of America, Vanguard &amp; 12,000+ banks) — <strong>no bank password given to {assistantName}</strong>.
                      </span>
                    </div>
                    <div className="flex items-start gap-2.5">
                      <Lock className="w-[18px] h-[18px] text-[#146C4B] shrink-0 mt-0.5" />
                      <span>
                        <strong>Strictly view-only:</strong> checks balances, spots bills, subscriptions, and duplicate charges — can never move or spend money.
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void launchPlaidLink()}
                    className="w-full min-h-[54px] px-5 rounded-full bg-[#1C1917] hover:bg-[#146C4B] text-white text-[1rem] font-semibold shadow-sm flex items-center justify-center gap-2.5 transition"
                  >
                    {busy ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        <span>Opening Plaid…</span>
                      </>
                    ) : (
                      <>
                        <Landmark className="w-5 h-5" />
                        <span>{plaidConnector?.connected ? 'Add another bank with Plaid' : 'Connect bank with Plaid'}</span>
                      </>
                    )}
                  </button>

                  {integrations.plaidEnv === 'sandbox' && (
                    <p className="text-[0.78125rem] text-zinc-500 text-center leading-snug px-2">
                      Plaid Sandbox mode active — pick any bank and sign in with test credentials{' '}
                      <code className="px-1.5 py-0.5 rounded bg-black/[0.05] text-zinc-700">user_good</code> /{' '}
                      <code className="px-1.5 py-0.5 rounded bg-black/[0.05] text-zinc-700">pass_good</code>.
                    </p>
                  )}

                  {onStartInteractiveBank && (
                    <div className="pt-1 border-t border-black/[0.06] text-center">
                      <button
                        type="button"
                        onClick={() => setShowWebsiteBankFallback(true)}
                        className="min-h-[44px] px-3 text-[0.84375rem] font-medium text-zinc-600 hover:text-[#17171A] underline underline-offset-2"
                      >
                        Bank not supported on Plaid? Sign in on its website instead
                      </button>
                    </div>
                  )}
                </>
              ) : !selectedBank ? (
                <>
                  {integrations.plaidConfigured && (
                    <button
                      type="button"
                      onClick={() => setShowWebsiteBankFallback(false)}
                      className="min-h-[44px] px-4 rounded-full bg-[#F7F5F0] hover:bg-[#EFECE4] text-[0.84375rem] font-semibold text-zinc-700 inline-flex items-center gap-1.5"
                    >
                      <span>← Back to Plaid</span>
                    </button>
                  )}
                  <div className="rounded-[20px] bg-[#F7F5F0] border border-black/[0.06] px-4 py-3 flex items-start gap-2.5 text-[0.84375rem] text-zinc-700">
                    <ShieldCheck className="w-[18px] h-[18px] text-[#146C4B] shrink-0 mt-0.5" />
                    <span>
                      Choose your bank below to sign in directly on its official website —{' '}
                      <strong>{assistantName} always asks before opening your account</strong> and never moves money without your Yes.
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {BANK_OPTIONS.map((bank) => {
                      const alreadySaved = isBankSaved(bank.domain);
                      return (
                        <button
                          key={bank.id}
                          type="button"
                          onClick={() => {
                            setError(null);
                            setShowVaultLoginForm(false);
                            setBankUsername('');
                            setBankPassword('');
                            setShowBankPass(false);
                            setCustomBankName('');
                            setCustomBankDomain('');
                            setConfirmRemoveBankId(null);
                            setSelectedBank(bank);
                          }}
                          className={`min-h-[64px] p-3 rounded-[18px] text-left border-2 transition flex flex-col justify-between active:scale-[0.98] ${
                            bank.id === 'other' ? 'col-span-2' : ''
                          } ${
                            alreadySaved
                              ? 'bg-[#EEF6F1] border-[#146C4B]/60'
                              : 'bg-[#F7F5F0] hover:bg-white border-transparent hover:border-black/[0.14]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5 w-full">
                            <span className="font-semibold text-[#17171A] text-[0.90625rem]">{bank.siteName}</span>
                            {alreadySaved && (
                              <span className="h-5 w-5 rounded-full bg-[#146C4B] text-white flex items-center justify-center shrink-0">
                                <Check className="w-3 h-3 stroke-[2.8]" />
                              </span>
                            )}
                          </div>
                          <span className="text-[0.78125rem] text-zinc-600 mt-0.5">
                            {alreadySaved ? 'Connected privately' : bank.badge}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {savedBanks.length > 0 && (
                    <p className="text-[0.8125rem] text-[#146C4B] font-medium text-center">
                      {savedBanks.length} {savedBanks.length === 1 ? 'account' : 'accounts'} connected in your private workspace
                    </p>
                  )}
                </>
              ) : (
                <div className="rounded-[22px] bg-[#F7F5F0] border border-black/[0.06] p-4 space-y-3.5 animate-scene-in">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-[1rem] text-[#17171A]">
                        {selectedBank.id === 'other' ? 'Connect any bank' : selectedBank.siteName}
                      </div>
                      <div className="text-[0.8125rem] text-zinc-600">
                        {selectedBank.domain || 'Enter your bank’s website below'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (busy) return;
                        setSelectedBank(null);
                        setShowVaultLoginForm(false);
                        setBankUsername('');
                        setBankPassword('');
                        setShowBankPass(false);
                        setCustomBankName('');
                        setCustomBankDomain('');
                        setConfirmRemoveBankId(null);
                        setError(null);
                      }}
                      className="min-h-[44px] px-3.5 rounded-full bg-white border border-black/[0.08] disabled:opacity-40 text-[0.84375rem] font-semibold text-zinc-700"
                    >
                      Back
                    </button>
                  </div>

                  {selectedBank.domain &&
                    (() => {
                      const savedEntry = vault.find((v) =>
                        v.pinnedDomains.some(
                          (d) => d.toLowerCase() === selectedBank.domain || d.toLowerCase().endsWith(`.${selectedBank.domain}`)
                        )
                      );
                      if (!savedEntry) return null;
                      return (
                        <div className="rounded-2xl bg-[#EEF6F1] border border-[#146C4B]/20 px-3.5 py-3 flex flex-wrap items-center justify-between gap-2.5">
                          <div className="min-w-0">
                            <div className="text-[0.84375rem] font-semibold text-[#0F4D36] flex items-center gap-1.5">
                              <CheckCircle2 className="w-4 h-4 text-[#146C4B] shrink-0" />
                              <span>Connected privately</span>
                            </div>
                            <div className="text-[0.78125rem] text-[#174A38] mt-0.5 leading-snug">
                              {savedEntry.hasSavedSession
                                ? 'Saved session · Ready in chat'
                                : 'Login locked in your workspace'}
                            </div>
                          </div>
                          {onDeleteVaultEntry && (
                            confirmRemoveBankId === savedEntry.id ? (
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setConfirmRemoveBankId(null)}
                                  className="min-h-[44px] px-3 rounded-full bg-white border border-black/[0.08] text-[0.8125rem] font-semibold text-zinc-700 disabled:opacity-50"
                                >
                                  Keep
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={async () => {
                                    const seq = modalSeqRef.current;
                                    setBusy(true);
                                    setError(null);
                                    try {
                                      await onDeleteVaultEntry(savedEntry.id);
                                      if (seq !== modalSeqRef.current || !isMountedRef.current) return;
                                      setConfirmRemoveBankId(null);
                                      setBankUsername('');
                                      setBankPassword('');
                                      setShowBankPass(false);
                                      setShowVaultLoginForm(false);
                                      setSuccessMsg(`Removed ${selectedBank.siteName} from your workspace.`);
                                      setSelectedBank(null);
                                    } catch (err) {
                                      if (seq === modalSeqRef.current && isMountedRef.current) {
                                        setConfirmRemoveBankId(null);
                                        setError(
                                          err instanceof Error
                                            ? err.message
                                            : 'Could not remove that bank right now — please try again.'
                                        );
                                      }
                                    } finally {
                                      if (seq === modalSeqRef.current && isMountedRef.current) setBusy(false);
                                    }
                                  }}
                                  className="min-h-[44px] px-3.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[0.8125rem] font-semibold disabled:opacity-50 transition"
                                >
                                  {busy ? 'Removing…' : 'Remove'}
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmRemoveBankId(savedEntry.id)}
                                className="min-h-[44px] px-3.5 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 text-[0.8125rem] font-semibold shrink-0 disabled:opacity-50 transition"
                              >
                                Remove
                              </button>
                            )
                          )}
                        </div>
                      );
                    })()}

                  {selectedBank.id === 'other' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label htmlFor="connect-custom-bank-name" className="block text-[0.8125rem] font-semibold text-zinc-700">
                          Bank name
                        </label>
                        <input
                          id="connect-custom-bank-name"
                          type="text"
                          required
                          value={customBankName}
                          onChange={(e) => setCustomBankName(e.target.value)}
                          placeholder="e.g. Wells Fargo"
                          className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.12] text-[1rem] outline-none"
                        />
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="connect-custom-bank-domain" className="block text-[0.8125rem] font-semibold text-zinc-700">
                          Website address
                        </label>
                        <input
                          id="connect-custom-bank-domain"
                          type="text"
                          required
                          value={customBankDomain}
                          onChange={(e) => setCustomBankDomain(e.target.value)}
                          placeholder="wellsfargo.com"
                          className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.12] text-[1rem] outline-none"
                        />
                      </div>
                    </div>
                  )}

                  {/* Primary 1-Tap Passwordless Interactive Sign-In */}
                  {onStartInteractiveBank && (
                    <div className="space-y-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleLaunchInteractiveBank()}
                        className="w-full min-h-[52px] px-4 rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:opacity-60 text-white text-[0.9375rem] font-semibold shadow-sm flex items-center justify-center gap-2 transition"
                      >
                        {busy ? (
                          <>
                            <Loader2 className="w-[18px] h-[18px] animate-spin" />
                            <span>Opening official website…</span>
                          </>
                        ) : (
                          <>
                            <Globe className="w-[18px] h-[18px] shrink-0" />
                            <span>
                              Sign in on {selectedBank.id === 'other' ? 'bank’s' : `${selectedBank.siteName}’s`} website
                            </span>
                          </>
                        )}
                      </button>
                      <p className="text-[0.78125rem] text-zinc-600 text-center leading-snug">
                        Opens {selectedBank.id === 'other' ? 'your bank’s' : `${selectedBank.siteName}’s`} official sign-in page privately — you never type your password into {assistantName}.
                      </p>
                    </div>
                  )}

                  {/* Quiet Secondary Option: On-Device Encrypted Vault Login */}
                  <div className="pt-2 border-t border-black/[0.07]">
                    <button
                      type="button"
                      onClick={() =>
                        setShowVaultLoginForm((v) => {
                          if (v) {
                            setBankUsername('');
                            setBankPassword('');
                            setShowBankPass(false);
                          }
                          return !v;
                        })
                      }
                      className="w-full min-h-[44px] flex items-center justify-between text-[0.84375rem] font-semibold text-zinc-700 hover:text-[#17171A]"
                    >
                      <span>Or lock login in your private workspace</span>
                      {showVaultLoginForm ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </button>

                    {showVaultLoginForm && (
                      <form onSubmit={handleSaveDirectBank} className="pt-2 space-y-2.5">
                        <p className="text-[0.78125rem] text-zinc-600 leading-snug">
                          Helpful for banks that automatically sign out every 15 minutes — {assistantName} signs back in only when you tap <strong>Yes</strong>.
                        </p>
                        <div className="space-y-1">
                          <label htmlFor="connect-bank-username" className="block text-[0.8125rem] font-semibold text-zinc-700">
                            Username or email
                          </label>
                          <input
                            id="connect-bank-username"
                            type="text"
                            required
                            value={bankUsername}
                            onChange={(e) => setBankUsername(e.target.value)}
                            placeholder="you@example.com"
                            className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[1rem] outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor="connect-bank-password" className="block text-[0.8125rem] font-semibold text-zinc-700">
                            Password
                          </label>
                          <div className="flex items-center gap-1.5 rounded-xl bg-white border border-black/[0.14] focus-within:border-[#146C4B] pr-1">
                            <input
                              id="connect-bank-password"
                              type={showBankPass ? 'text' : 'password'}
                              required
                              value={bankPassword}
                              onChange={(e) => setBankPassword(e.target.value)}
                              placeholder="Enter password"
                              className="flex-1 min-w-0 px-3.5 py-2.5 bg-transparent text-[1rem] outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setShowBankPass((v) => !v)}
                              className="shrink-0 min-h-[44px] px-3 rounded-lg inline-flex items-center justify-center gap-1 text-[0.8125rem] font-semibold text-zinc-700 hover:bg-black/[0.05]"
                              aria-label={showBankPass ? 'Hide password' : 'Show password'}
                            >
                              {showBankPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                              <span>{showBankPass ? 'Hide' : 'Show'}</span>
                            </button>
                          </div>
                        </div>
                        <button
                          type="submit"
                          disabled={busy}
                          className="w-full min-h-[46px] rounded-full bg-[#1C1917] hover:bg-[#146C4B] text-white text-[0.90625rem] font-semibold"
                        >
                          Save in private workspace
                        </button>
                      </form>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ==================== MODE 3: APPLE iCLOUD CALENDAR ==================== */}
          {normalizedMode === 'apple' && (
            <div className="space-y-4">
              {calConnector?.connected && !calConnector.sourceLabel?.includes('Google') && (
                <div className="rounded-2xl bg-[#EEF6F1] border border-[#146C4B]/20 p-4 flex flex-col gap-3">
                  <div>
                    <div className="text-[0.90625rem] font-semibold text-[#0F4D36] flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-[#146C4B]" />
                      <span>Connected: {calConnector.sourceLabel || 'Calendar'}</span>
                    </div>
                    <div className="text-[0.8125rem] text-[#174A38] mt-0.5">
                      {calConnector.itemCount} upcoming {calConnector.itemCount === 1 ? 'event' : 'events'} synced view-only
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRefreshCalendar()}
                      className="flex-1 min-w-[120px] min-h-[44px] px-3 rounded-full bg-white border border-black/[0.08] text-[#17171A] text-[0.84375rem] font-semibold inline-flex items-center justify-center gap-1.5"
                    >
                      <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                    {confirmDisconnectKey === 'apple' ? (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmDisconnectKey(null)}
                          className="min-h-[44px] px-3.5 rounded-full bg-white border border-black/[0.08] text-zinc-700 text-[0.84375rem] font-semibold disabled:opacity-50"
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setConfirmDisconnectKey(null);
                            await handleDisconnect(['calendar']);
                          }}
                          className="min-h-[44px] px-4 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[0.84375rem] font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 transition"
                        >
                          <Trash2 className="w-4 h-4" />
                          <span>Disconnect</span>
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDisconnectKey('apple')}
                        className="min-h-[44px] px-4 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 text-[0.84375rem] font-semibold inline-flex items-center justify-center gap-1.5"
                      >
                        <Trash2 className="w-4 h-4" />
                        <span>Disconnect</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void connectIcsUrl(icsUrl);
                }}
                className="rounded-[22px] bg-[#F7F5F0] border border-black/[0.06] p-4 space-y-3"
              >
                <div>
                  <label
                    htmlFor="apple-cal-url"
                    className={`block font-semibold text-[#17171A] ${largeText ? 'text-[1.03125rem]' : 'text-[0.9375rem]'}`}
                  >
                    Share link from Apple Calendar (no Apple ID password needed)
                  </label>
                  <p className="text-[0.84375rem] text-zinc-600 mt-0.5 leading-relaxed">
                    Apple doesn’t use web sign-in for iCloud calendars — pasting your view-only share link keeps your Apple password completely private.
                  </p>
                </div>

                <input
                  id="apple-cal-url"
                  type="url"
                  required
                  value={icsUrl}
                  onChange={(e) => setIcsUrl(e.target.value)}
                  placeholder="webcal://icloud.com/…"
                  className="w-full px-3.5 py-3 rounded-xl bg-white border border-black/[0.14] focus:border-[#146C4B] text-[1rem] text-[#17171A] placeholder:text-zinc-400 outline-none"
                />

                <button
                  type="button"
                  onClick={() => setShowAppleHelp((v) => !v)}
                  className="min-h-[44px] inline-flex items-center gap-1.5 text-[0.84375rem] font-semibold text-[#146C4B] hover:underline"
                >
                  {showAppleHelp ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                  <span>How to copy your link in Apple Calendar (2 steps)</span>
                </button>

                {showAppleHelp && (
                  <ol className="rounded-xl bg-white border border-black/[0.06] p-3.5 space-y-1.5 list-decimal list-inside text-[0.84375rem] text-zinc-700 leading-relaxed">
                    <li>Open the <strong>Calendar</strong> app on your iPhone, tap <strong>Calendars</strong> at the bottom, and tap the <strong>(i)</strong> info button next to your calendar.</li>
                    <li>Turn on <strong>Public Calendar</strong>, tap <strong>Share Link</strong> → <strong>Copy</strong>, and paste it above.</li>
                  </ol>
                )}

                <button
                  type="submit"
                  disabled={busy || !icsUrl.trim()}
                  className="w-full min-h-[50px] rounded-full bg-[#1C1917] hover:bg-[#146C4B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[0.96875rem] font-semibold flex items-center justify-center gap-2 transition"
                >
                  {busy ? (
                    <>
                      <Loader2 className="w-[18px] h-[18px] animate-spin" />
                      <span>Connecting calendar…</span>
                    </>
                  ) : (
                    <span>Connect Apple Calendar</span>
                  )}
                </button>
              </form>
            </div>
          )}
        </div>

        {/* Footer — Shown ONLY after successful connection (avoids redundant dual Close buttons & mobile clipping!) */}
        {successMsg && (
          <div className="px-5 sm:px-6 py-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-black/[0.06] bg-white shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[48px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] text-white text-[0.9375rem] font-semibold transition"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
