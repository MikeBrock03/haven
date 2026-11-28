import React, { useEffect, useMemo, useState } from 'react';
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
  ExternalLink,
  Trash2,
  ShieldCheck,
  Globe,
  Copy,
} from 'lucide-react';
import type {
  ConnectorDefinition,
  ConnectorsSnapshot,
  IntegrationReadiness,
  VaultEntryMeta,
} from '../types';
import { apiFetch, apiUrl } from '../lib/api';

export type RealConnectMode = 'google' | 'calendar' | 'gmail' | 'plaid' | 'apple';

interface PlaidLinkHandler {
  open: () => void;
  destroy?: () => void;
}

declare global {
  interface Window {
    Plaid?: {
      create: (config: {
        token: string;
        onSuccess: (publicToken: string, metadata?: unknown) => void;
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
  onClose: () => void;
  onConnectorsUpdated: (snap: ConnectorsSnapshot) => void;
  onVaultUpdated: (entries: VaultEntryMeta[]) => void;
  onIntegrationsUpdated?: (info: IntegrationReadiness) => void;
  onStartInteractiveBank?: (bank: InteractiveBankTarget) => Promise<void>;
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
    id: 'amex',
    siteName: 'American Express',
    domain: 'americanexpress.com',
    loginUrl: 'https://www.americanexpress.com/en-us/account/login',
    badge: 'Credit Cards',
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
  onClose,
  onConnectorsUpdated,
  onVaultUpdated,
  onIntegrationsUpdated,
  onStartInteractiveBank,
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

  // One-time Google OAuth activation (shown IN-PLACE only when server .env doesn't have Google OAuth keys yet)
  const [showGoogleSetup, setShowGoogleSetup] = useState(false);
  const [googleClientId, setGoogleClientId] = useState('');
  const [googleClientSecret, setGoogleClientSecret] = useState('');
  const [showGoogleSecret, setShowGoogleSecret] = useState(false);
  const [copiedRedirect, setCopiedRedirect] = useState(false);

  // Bank picker & sign-in state (ZERO Plaid Client ID / Sandbox Secret in consumer UI!)
  const [selectedBank, setSelectedBank] = useState<BankOption | null>(null);
  const [showVaultLoginForm, setShowVaultLoginForm] = useState(false);
  const [customBankName, setCustomBankName] = useState('');
  const [customBankDomain, setCustomBankDomain] = useState('');
  const [bankUsername, setBankUsername] = useState('');
  const [bankPassword, setBankPassword] = useState('');
  const [showBankPass, setShowBankPass] = useState(false);

  // Apple Calendar (.ics / iCloud share link)
  const [icsUrl, setIcsUrl] = useState('');
  const [showAppleHelp, setShowAppleHelp] = useState(false);
  const [calPreview, setCalPreview] = useState<Array<{ title: string; start: string }> | null>(null);

  // Shared status
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const savedBanks = useMemo(() => countSavedBanksInVault(vault), [vault]);
  const calConnector = connectors.find((c) => c.id === 'calendar');
  const gmailConnector = connectors.find((c) => c.id === 'gmail');
  const plaidConnector = connectors.find((c) => c.id === 'plaid');

  // Listen for official Google OAuth popup completion
  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      const data = ev.data as {
        type?: string;
        ok?: boolean;
        email?: string;
        events?: number;
        emails?: number;
        error?: string;
      } | null;
      if (!data || data.type !== 'haven-google-connected') return;
      setBusy(false);
      if (data.ok) {
        setError(null);
        setShowGoogleSetup(false);
        const who = data.email ? ` as ${data.email}` : '';
        setSuccessMsg(
          `Signed in with Google${who}! Synced ${data.events ?? 0} upcoming calendar events and ${data.emails ?? 0} recent emails.`
        );
        onConnectedSuccess?.('google');
      } else {
        setError(data.error || 'Google sign-in was cancelled.');
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [onConnectedSuccess]);

  // Reset transient feedback whenever modal mode changes
  useEffect(() => {
    setError(null);
    setSuccessMsg(null);
    setCalPreview(null);
    setSelectedBank(null);
    setShowVaultLoginForm(false);
    setShowGoogleSetup(false);
  }, [mode]);

  if (!normalizedMode) return null;

  const isBankSaved = (domain: string) =>
    Boolean(
      domain &&
        vault.some((v) =>
          v.pinnedDomains.some((d) => d.toLowerCase() === domain || d.toLowerCase().endsWith(`.${domain}`))
        )
    );

  const launchGoogleOAuthPopup = () => {
    setError(null);
    setSuccessMsg(null);
    const width = 520;
    const height = 660;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
    const popup = window.open(
      apiUrl('/api/oauth/google/start'),
      'haven_google_oauth',
      `width=${width},height=${height},left=${left},top=${top},noopener=no`
    );
    if (!popup) {
      window.location.href = apiUrl('/api/oauth/google/start');
    } else {
      setBusy(true);
      const poll = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(poll);
          setBusy(false);
        }
      }, 600);
    }
  };

  const launchPlaidLink = async () => {
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiFetch('/api/plaid/link-token', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.link_token) {
        setError(data.error || 'Could not start Plaid right now.');
        setBusy(false);
        return;
      }
      if (!window.Plaid?.create) {
        setError('Plaid is still loading — please tap again in a second.');
        setBusy(false);
        return;
      }
      const handler = window.Plaid.create({
        token: data.link_token,
        onSuccess: async (publicToken: string) => {
          try {
            const ex = await apiFetch('/api/plaid/exchange', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ public_token: publicToken }),
            });
            const exData = await ex.json();
            if (!ex.ok) {
              setError(exData.error || 'Could not finish linking your bank.');
            } else {
              if (exData.connectors) onConnectorsUpdated(exData.connectors);
              setSuccessMsg(
                `Bank connected! Loaded ${exData.count ?? 0} recent transactions strictly view-only.`
              );
              onConnectedSuccess?.('plaid');
            }
          } finally {
            setBusy(false);
          }
        },
        onExit: (err) => {
          setBusy(false);
          if (err?.display_message || err?.error_message) {
            setError(err.display_message || err.error_message || null);
          }
        },
      });
      handler.open();
    } catch {
      setError('Could not reach Plaid right now.');
      setBusy(false);
    }
  };

  const handleContinueWithGoogle = () => {
    setError(null);
    setSuccessMsg(null);
    if (!integrations.googleConfigured) {
      setShowGoogleSetup(true);
      return;
    }
    launchGoogleOAuthPopup();
  };

  const handleSaveGoogleOAuthKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!googleClientId.trim() || !googleClientSecret.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/integrations/configure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          googleClientId: googleClientId.trim(),
          googleClientSecret: googleClientSecret.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not save Google OAuth keys.');
        setBusy(false);
        return;
      }
      if (data.integrations) onIntegrationsUpdated?.(data.integrations);
      setGoogleClientId('');
      setGoogleClientSecret('');
      setShowGoogleSetup(false);
      setBusy(false);
      launchGoogleOAuthPopup();
    } catch {
      setError('Could not save settings right now. Please try again.');
      setBusy(false);
    }
  };

  const handleSyncGoogleNow = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiFetch('/api/oauth/google/sync', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not sync Google right now — try signing in again.');
        return;
      }
      if (data.connectors) onConnectorsUpdated(data.connectors);
      setSuccessMsg(
        `Synced Google${data.email ? ` (${data.email})` : ''} · ${data.eventsCount ?? 0} upcoming events and ${data.emailsCount ?? 0} recent emails.`
      );
    } catch {
      setError('Could not sync Google right now.');
    } finally {
      setBusy(false);
    }
  };

  const copyRedirectUri = async () => {
    const uri = integrations.googleRedirectUri || 'http://localhost:4310/api/oauth/google/callback';
    try {
      await navigator.clipboard.writeText(uri);
      setCopiedRedirect(true);
      window.setTimeout(() => setCopiedRedirect(false), 1800);
    } catch {
      // ignore
    }
  };

  const connectIcsUrl = async (rawUrl: string) => {
    if (!rawUrl.trim() || busy) return;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    setCalPreview(null);
    try {
      const res = await apiFetch('/api/connect/calendar/ics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: rawUrl.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not connect that calendar link.');
        return;
      }
      if (data.connectors) onConnectorsUpdated(data.connectors);
      setCalPreview(data.previewEvents || []);
      setSuccessMsg(
        `Connected ${data.sourceLabel || 'Apple Calendar'} · Synced ${data.count} ${
          data.count === 1 ? 'event' : 'events'
        }.`
      );
      setIcsUrl('');
      onConnectedSuccess?.('apple');
    } catch {
      setError('Could not reach that calendar right now. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshCalendar = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/connect/calendar/refresh', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not refresh calendar.');
        return;
      }
      if (data.connectors) onConnectorsUpdated(data.connectors);
      setCalPreview(data.previewEvents || []);
      setSuccessMsg(`Refreshed! Loaded ${data.count} upcoming events.`);
    } finally {
      setBusy(false);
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

    setBusy(true);
    setError(null);
    try {
      await onStartInteractiveBank({
        siteName: finalName,
        domain: finalDomain,
        loginUrl: finalUrl,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open that bank website right now.');
    } finally {
      setBusy(false);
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
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/connect/bank', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteName: finalName,
          domain: finalDomain,
          username: bankUsername.trim(),
          password: bankPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not save site login.');
        return;
      }
      if (data.entries) onVaultUpdated(data.entries);
      setBankUsername('');
      setBankPassword('');
      setSelectedBank(null);
      setShowVaultLoginForm(false);
      setSuccessMsg(
        `${finalName} is locked safely on this device. ${assistantName} always asks Yes or No before signing in.`
      );
      onConnectedSuccess?.('plaid');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async (ids: Array<'calendar' | 'gmail' | 'plaid'>) => {
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      let latest: ConnectorsSnapshot | null = null;
      for (const id of ids) {
        const res = await apiFetch(`/api/connectors/${id}/disconnect`, { method: 'POST' });
        const data = await res.json();
        if (data.connectors) latest = data.connectors;
      }
      if (latest) onConnectorsUpdated(latest);
      setCalPreview(null);
      setSuccessMsg('Disconnected and cleared from this device.');
    } finally {
      setBusy(false);
    }
  };

  const googleConnected =
    Boolean(calConnector?.connected && calConnector.sourceLabel?.includes('Google')) ||
    Boolean(gmailConnector?.connected);
  const googleRedirectUri =
    integrations.googleRedirectUri || 'http://localhost:4310/api/oauth/google/callback';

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
            sub: 'iPhone & Mac iCloud schedules · View only',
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
                  largeText ? 'text-[21px]' : 'text-[19px]'
                }`}
              >
                {headerMeta.title}
              </h2>
              <p className={`text-zinc-600 mt-0.5 leading-snug ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}>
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
            <div className="rounded-2xl bg-rose-50 border border-rose-200 px-4 py-3 flex items-start gap-2.5 text-rose-800 text-[14px] leading-snug">
              <AlertCircle className="w-4.5 h-4.5 shrink-0 mt-0.5 text-rose-600" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="rounded-2xl bg-[#EEF6F1] border border-[#146C4B]/25 px-4 py-3.5 space-y-2.5 text-[#0F4D36]">
              <div className="flex items-start gap-2.5 text-[14.5px] font-semibold leading-snug">
                <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5 text-[#146C4B]" />
                <span>{successMsg}</span>
              </div>
              {calPreview && calPreview.length > 0 && (
                <div className="pl-7 space-y-1.5 text-[13.5px] text-[#17171A]">
                  {calPreview.map((ev, i) => (
                    <div key={i} className="rounded-xl bg-white/90 border border-black/[0.06] px-3 py-2">
                      <div className="font-semibold truncate">{ev.title}</div>
                      <div className="text-[12.5px] text-zinc-600">{ev.start}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ==================== MODE 1: OFFICIAL SIGN IN WITH GOOGLE (FULL CALENDAR + GMAIL READ & WRITE) ==================== */}
          {normalizedMode === 'google' && (
            <div className="space-y-4">
              {googleConnected && !showGoogleSetup && (
                <div className="rounded-2xl bg-[#EEF6F1] border border-[#146C4B]/20 p-4 space-y-3">
                  <div className="min-w-0">
                    <div className="text-[14.5px] font-semibold text-[#0F4D36] flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-[#146C4B] shrink-0" />
                      <span className="truncate">
                        {gmailConnector?.sourceLabel || calConnector?.sourceLabel || 'Google connected'}
                      </span>
                    </div>
                    <div className="text-[13px] text-[#174A38] mt-0.5">
                      {[
                        calConnector?.connected ? `${calConnector.itemCount} upcoming events` : null,
                        gmailConnector?.connected ? `${gmailConnector.itemCount} recent emails` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Google Calendar & Gmail ready'}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSyncGoogleNow()}
                      className="flex-1 min-h-[44px] px-3 rounded-full bg-white border border-black/[0.08] hover:bg-[#FAF9F6] text-[#17171A] text-[13.5px] font-semibold inline-flex items-center justify-center gap-1.5 transition"
                    >
                      <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
                      <span>Sync now</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDisconnect(['calendar', 'gmail'])}
                      className="min-h-[44px] px-4 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 text-[13.5px] font-semibold shrink-0 transition"
                    >
                      Disconnect
                    </button>
                  </div>
                </div>
              )}

              {!showGoogleSetup ? (
                <>
                  <div className="rounded-[22px] bg-[#F7F5F0] border border-black/[0.06] p-4 space-y-2.5 text-[14px] text-zinc-700">
                    <div className="flex items-start gap-2.5">
                      <ShieldCheck className="w-4.5 h-4.5 text-[#146C4B] shrink-0 mt-0.5" />
                      <span>
                        Signs in directly through <strong>Google’s official page</strong> — {assistantName} never asks for or sees your Google password.
                      </span>
                    </div>
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="w-4.5 h-4.5 text-[#146C4B] shrink-0 mt-0.5" />
                      <span>
                        <strong>Full Calendar &amp; Gmail help:</strong> {assistantName} can check or add calendar events, and read, reply, send, or delete emails — always asking <strong>Yes or No</strong> before making changes.
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleContinueWithGoogle}
                    className="w-full min-h-[54px] px-5 rounded-full bg-white hover:bg-[#FAF9F6] border-2 border-black/[0.14] hover:border-[#146C4B] text-[#17171A] text-[16px] font-semibold shadow-xs flex items-center justify-center gap-3 transition active:scale-[0.985]"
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
                </>
              ) : (
                <form
                  onSubmit={handleSaveGoogleOAuthKeys}
                  className="animate-scene-in rounded-[22px] bg-[#F7F5F0] border border-black/[0.06] p-4 space-y-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-[16px] text-[#17171A] leading-snug">
                        One-time Google Sign-In activation
                      </div>
                      <p className="text-[13px] text-zinc-600 mt-0.5 leading-snug">
                        Because {assistantName} runs privately on your computer, Google requires a free OAuth Client ID once — after that, <strong>Continue with Google</strong> works in 1 tap.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowGoogleSetup(false);
                        setError(null);
                      }}
                      className="min-h-[44px] px-3.5 rounded-full bg-white border border-black/[0.08] text-[13.5px] font-semibold text-zinc-700 shrink-0"
                    >
                      Back
                    </button>
                  </div>

                  <ol className="rounded-xl bg-white border border-black/[0.06] p-3.5 space-y-2 list-decimal list-inside text-[13px] text-zinc-700 leading-relaxed">
                    <li>
                      Enable <strong>Google Calendar API</strong> &amp; <strong>Gmail API</strong> in Google Cloud, then create a <strong>Web application</strong> OAuth Client ID.
                    </li>
                    <li>
                      Add this exact <strong>Authorized redirect URI</strong>:
                      <div className="mt-1.5 flex items-center gap-1.5 bg-[#F5F4F0] rounded-lg border border-black/[0.07] pl-2.5 pr-1 py-1">
                        <code className="font-mono text-[12px] text-[#17171A] truncate flex-1">
                          {googleRedirectUri}
                        </code>
                        <button
                          type="button"
                          onClick={() => void copyRedirectUri()}
                          className="min-h-[44px] px-3 rounded-md bg-white border border-black/[0.08] text-[12.5px] font-semibold text-[#146C4B] inline-flex items-center gap-1 shrink-0"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>{copiedRedirect ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                    </li>
                    <li>Paste your Client ID &amp; Secret below — saved once on this device.</li>
                  </ol>

                  <a
                    href="https://console.cloud.google.com/apis/credentials"
                    target="_blank"
                    rel="noreferrer"
                    className="w-full min-h-[44px] px-4 rounded-xl bg-white hover:bg-[#FAF9F6] border border-black/[0.1] text-[#146C4B] text-[14px] font-semibold inline-flex items-center justify-center gap-2 transition"
                  >
                    <span>Open Google Cloud Credentials</span>
                    <ExternalLink className="w-4 h-4 shrink-0" />
                  </a>

                  <div className="space-y-2">
                    <input
                      type="text"
                      required
                      value={googleClientId}
                      onChange={(e) => setGoogleClientId(e.target.value)}
                      placeholder="Google Client ID"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] focus:border-[#146C4B] text-[16px] text-[#17171A] placeholder:text-zinc-400 outline-none"
                    />
                    <div className="relative">
                      <input
                        type={showGoogleSecret ? 'text' : 'password'}
                        required
                        value={googleClientSecret}
                        onChange={(e) => setGoogleClientSecret(e.target.value)}
                        placeholder="Google Client Secret"
                        className="w-full pl-3.5 pr-12 py-2.5 rounded-xl bg-white border border-black/[0.14] focus:border-[#146C4B] text-[16px] text-[#17171A] placeholder:text-zinc-400 outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowGoogleSecret((v) => !v)}
                        className="absolute right-1 top-1/2 -translate-y-1/2 h-11 w-11 rounded-lg flex items-center justify-center text-zinc-600"
                        aria-label={showGoogleSecret ? 'Hide secret' : 'Show secret'}
                      >
                        {showGoogleSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={busy || !googleClientId.trim() || !googleClientSecret.trim()}
                    className="w-full min-h-[52px] px-4 rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[15px] font-semibold flex items-center justify-center gap-2.5 whitespace-nowrap transition"
                  >
                    {busy ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                        <span>Saving &amp; opening Google…</span>
                      </>
                    ) : (
                      <>
                        <span className="h-6 w-6 rounded-full bg-white flex items-center justify-center shrink-0">
                          <GoogleLogoMark className="w-4 h-4" />
                        </span>
                        <span>Save &amp; Continue with Google</span>
                      </>
                    )}
                  </button>
                </form>
              )}
            </div>
          )}

          {/* ==================== MODE 2: BANKS & CARDS (1-TAP PLAID WHEN READY, OR EFFORTLESS BANK PICKER + LIVE WEBSITE SIGN-IN!) ==================== */}
          {normalizedMode === 'plaid' && (
            <div className="space-y-4">
              {plaidConnector?.connected && (
                <div className="rounded-2xl bg-[#EEF6F1] border border-[#146C4B]/20 p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[14.5px] font-semibold text-[#0F4D36] flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-[#146C4B] shrink-0" />
                      <span>Connected via Plaid</span>
                    </div>
                    <div className="text-[13px] text-[#174A38] mt-0.5">
                      {plaidConnector.itemCount} recent transactions synced view-only
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDisconnect(['plaid'])}
                    className="min-h-[44px] px-4 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 text-[13.5px] font-semibold shrink-0 transition"
                  >
                    Disconnect
                  </button>
                </div>
              )}

              {integrations.plaidConfigured ? (
                <>
                  <div className="rounded-[22px] bg-[#F7F5F0] border border-black/[0.06] p-4 space-y-2.5 text-[14px] text-zinc-700">
                    <div className="flex items-start gap-2.5">
                      <ShieldCheck className="w-4.5 h-4.5 text-[#146C4B] shrink-0 mt-0.5" />
                      <span>
                        Links securely through <strong>Plaid</strong> (used by Chase, Bank of America, Capital One, Vanguard &amp; 12,000+ banks) — <strong>no bank password given to {assistantName}</strong>.
                      </span>
                    </div>
                    <div className="flex items-start gap-2.5">
                      <Lock className="w-4.5 h-4.5 text-[#146C4B] shrink-0 mt-0.5" />
                      <span>
                        <strong>Strictly view-only:</strong> spots bills, subscriptions, and duplicate charges — can never move or spend money.
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void launchPlaidLink()}
                    className="w-full min-h-[54px] px-5 rounded-full bg-[#1C1917] hover:bg-[#146C4B] text-white text-[16px] font-semibold shadow-sm flex items-center justify-center gap-2.5 transition"
                  >
                    {busy ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        <span>Opening Plaid…</span>
                      </>
                    ) : (
                      <>
                        <Landmark className="w-5 h-5" />
                        <span>Connect bank with Plaid</span>
                      </>
                    )}
                  </button>
                </>
              ) : !selectedBank ? (
                <>
                  <div className="rounded-[20px] bg-[#F7F5F0] border border-black/[0.06] px-4 py-3 flex items-start gap-2.5 text-[13.5px] text-zinc-700">
                    <ShieldCheck className="w-4.5 h-4.5 text-[#146C4B] shrink-0 mt-0.5" />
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
                            setSelectedBank(bank);
                          }}
                          className={`min-h-[64px] p-3 rounded-[18px] text-left border-2 transition flex flex-col justify-between active:scale-[0.98] ${
                            alreadySaved
                              ? 'bg-[#EEF6F1] border-[#146C4B]/60'
                              : 'bg-[#F7F5F0] hover:bg-white border-transparent hover:border-black/[0.14]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5 w-full">
                            <span className="font-semibold text-[#17171A] text-[14.5px]">{bank.siteName}</span>
                            {alreadySaved && (
                              <span className="h-5 w-5 rounded-full bg-[#146C4B] text-white flex items-center justify-center shrink-0">
                                <Check className="w-3 h-3 stroke-[2.8]" />
                              </span>
                            )}
                          </div>
                          <span className="text-[12.5px] text-zinc-600 mt-0.5">
                            {alreadySaved ? 'Connected on device' : bank.badge}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {savedBanks.length > 0 && (
                    <p className="text-[13px] text-[#146C4B] font-medium text-center">
                      {savedBanks.length} {savedBanks.length === 1 ? 'account' : 'accounts'} connected privately on this device
                    </p>
                  )}
                </>
              ) : (
                <div className="rounded-[22px] bg-[#F7F5F0] border border-black/[0.06] p-4 space-y-3.5 animate-scene-in">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-[16px] text-[#17171A]">
                        {selectedBank.id === 'other' ? 'Connect any bank' : selectedBank.siteName}
                      </div>
                      <div className="text-[13px] text-zinc-600">
                        {selectedBank.domain || 'Enter your bank’s website below'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedBank(null);
                        setShowVaultLoginForm(false);
                        setError(null);
                      }}
                      className="min-h-[40px] px-3.5 rounded-full bg-white border border-black/[0.08] text-[13.5px] font-semibold text-zinc-700"
                    >
                      Back
                    </button>
                  </div>

                  {selectedBank.id === 'other' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        required
                        value={customBankName}
                        onChange={(e) => setCustomBankName(e.target.value)}
                        placeholder="Bank name (e.g. Wells Fargo)"
                        className="px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.12] text-[16px] outline-none"
                      />
                      <input
                        type="text"
                        required
                        value={customBankDomain}
                        onChange={(e) => setCustomBankDomain(e.target.value)}
                        placeholder="wellsfargo.com"
                        className="px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.12] text-[16px] outline-none"
                      />
                    </div>
                  )}

                  {/* Primary 1-Tap Passwordless Interactive Sign-In */}
                  {onStartInteractiveBank && (
                    <div className="space-y-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleLaunchInteractiveBank()}
                        className="w-full min-h-[52px] px-4 rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:opacity-60 text-white text-[15px] font-semibold shadow-sm flex items-center justify-center gap-2 transition"
                      >
                        {busy ? (
                          <>
                            <Loader2 className="w-4.5 h-4.5 animate-spin" />
                            <span>Opening official website…</span>
                          </>
                        ) : (
                          <>
                            <Globe className="w-4.5 h-4.5 shrink-0" />
                            <span>
                              Sign in on {selectedBank.id === 'other' ? 'bank’s' : `${selectedBank.siteName}’s`} website
                            </span>
                          </>
                        )}
                      </button>
                      <p className="text-[12.5px] text-zinc-600 text-center leading-snug">
                        Opens {selectedBank.id === 'other' ? 'your bank’s' : `${selectedBank.siteName}’s`} official sign-in page privately — you never type your password into {assistantName}.
                      </p>
                    </div>
                  )}

                  {/* Quiet Secondary Option: On-Device Encrypted Vault Login */}
                  <div className="pt-2 border-t border-black/[0.07]">
                    <button
                      type="button"
                      onClick={() => setShowVaultLoginForm((v) => !v)}
                      className="w-full min-h-[44px] flex items-center justify-between text-[13.5px] font-semibold text-zinc-700 hover:text-[#17171A]"
                    >
                      <span>Or lock login privately on this device</span>
                      {showVaultLoginForm ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </button>

                    {showVaultLoginForm && (
                      <form onSubmit={handleSaveDirectBank} className="pt-2 space-y-2.5">
                        <input
                          type="text"
                          required
                          value={bankUsername}
                          onChange={(e) => setBankUsername(e.target.value)}
                          placeholder="Username or email"
                          className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[16px] outline-none"
                        />
                        <div className="relative">
                          <input
                            type={showBankPass ? 'text' : 'password'}
                            required
                            value={bankPassword}
                            onChange={(e) => setBankPassword(e.target.value)}
                            placeholder="Password (locked on this device)"
                            className="w-full pl-3.5 pr-12 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[16px] outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowBankPass((v) => !v)}
                            className="absolute right-1 top-1/2 -translate-y-1/2 h-10 w-10 rounded-lg flex items-center justify-center text-zinc-600"
                            aria-label={showBankPass ? 'Hide password' : 'Show password'}
                          >
                            {showBankPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                        <button
                          type="submit"
                          disabled={busy}
                          className="w-full min-h-[46px] rounded-full bg-[#1C1917] hover:bg-[#146C4B] text-white text-[14.5px] font-semibold"
                        >
                          Save privately on this device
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
              {calConnector?.connected && (
                <div className="rounded-2xl bg-[#EEF6F1] border border-[#146C4B]/20 p-4 flex flex-col gap-3">
                  <div>
                    <div className="text-[14.5px] font-semibold text-[#0F4D36] flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-[#146C4B]" />
                      <span>Connected: {calConnector.sourceLabel || 'Calendar'}</span>
                    </div>
                    <div className="text-[13px] text-[#174A38] mt-0.5">
                      {calConnector.itemCount} upcoming {calConnector.itemCount === 1 ? 'event' : 'events'} synced view-only
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRefreshCalendar()}
                      className="flex-1 min-h-[44px] px-3 rounded-full bg-white border border-black/[0.08] text-[#17171A] text-[13.5px] font-semibold inline-flex items-center justify-center gap-1.5"
                    >
                      <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDisconnect(['calendar'])}
                      className="min-h-[44px] px-4 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 text-[13.5px] font-semibold inline-flex items-center justify-center gap-1.5"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Disconnect</span>
                    </button>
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
                    className={`block font-semibold text-[#17171A] ${largeText ? 'text-[16.5px]' : 'text-[15px]'}`}
                  >
                    Share link from Apple Calendar (no Apple ID password needed)
                  </label>
                  <p className="text-[13.5px] text-zinc-600 mt-0.5 leading-relaxed">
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
                  className="w-full px-3.5 py-3 rounded-xl bg-white border border-black/[0.14] focus:border-[#146C4B] text-[16px] text-[#17171A] placeholder:text-zinc-400 outline-none"
                />

                <button
                  type="button"
                  onClick={() => setShowAppleHelp((v) => !v)}
                  className="min-h-[44px] inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[#146C4B] hover:underline"
                >
                  {showAppleHelp ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                  <span>How to copy your link in Apple Calendar (2 steps)</span>
                </button>

                {showAppleHelp && (
                  <ol className="rounded-xl bg-white border border-black/[0.06] p-3.5 space-y-1.5 list-decimal list-inside text-[13.5px] text-zinc-700 leading-relaxed">
                    <li>Open the <strong>Calendar</strong> app on your iPhone or Mac and tap the share icon next to your calendar.</li>
                    <li>Turn on <strong>Public Calendar</strong>, tap <strong>Copy Link</strong>, and paste it above.</li>
                  </ol>
                )}

                <button
                  type="submit"
                  disabled={busy || !icsUrl.trim()}
                  className="w-full min-h-[50px] rounded-full bg-[#1C1917] hover:bg-[#146C4B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[15.5px] font-semibold flex items-center justify-center gap-2 transition"
                >
                  {busy ? (
                    <>
                      <Loader2 className="w-4.5 h-4.5 animate-spin" />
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
              className="w-full min-h-[48px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] text-white text-[15px] font-semibold transition"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
