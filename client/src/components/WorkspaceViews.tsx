import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Bug,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  Download,
  KeyRound,
  Lock,
  LogOut,
  MessageSquare,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import type {
  ActivityItem,
  BrainSnapshot,
  ChatMessage,
  ConnectorId,
  ConnectorsSnapshot,
  EngineConfigClient,
  FeedbackItem,
  IntegrationReadiness,
  MemoryItem,
  OpenSourceProvider,
  PrivacyAuditEntry,
  UserProfile,
  VaultEntryMeta,
  VMState,
  WorkspaceAccountSummary,
} from '../types';
import { ConnectorIcon } from './MessageCards';
import { countSavedBanksInVault, type RealConnectMode } from './RealConnectModal';
import { getApiBase, setApiBase } from '../lib/api';

export type AuthedJsonResult<T = Record<string, unknown>> = {
  ok: boolean;
  status: number;
  stale?: boolean;
  data: T;
  error?: string;
};

export type AuthedJsonFetch = <T = Record<string, unknown>>(
  path: string,
  init?: RequestInit,
  fallbackError?: string
) => Promise<AuthedJsonResult<T>>;

function formatFieldLabel(key: string): string {
  const known: Record<string, string> = {
    fullName: 'Full Name',
    licensePlate: 'License Plate',
    email: 'Email',
    username: 'Username',
    password: 'Password',
    phone: 'Phone',
    address: 'Address',
    signIn: 'Sign-In',
  };
  if (known[key]) return known[key];
  return key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

/** Shared single-bar header for all secondary views — zero double headers, 375px + AA Large overflow-proof! */
const SubViewHeader: React.FC<{
  title: string;
  largeText: boolean;
  unreadChat?: boolean;
  onBackToChat: () => void;
}> = ({ title, largeText, unreadChat = false, onBackToChat }) => (
  <header className="shrink-0 bg-white/95 backdrop-blur-md border-b border-black/[0.06] px-3.5 sm:px-5 py-2.5 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 z-20">
    <button
      type="button"
      onClick={onBackToChat}
      className="min-h-[44px] px-3.5 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] text-[#18181B] font-semibold text-[0.90625rem] inline-flex items-center gap-1.5 transition shrink-0"
      aria-label={unreadChat ? 'Back to chat — new message waiting' : 'Back to chat'}
    >
      <ArrowLeft className="w-4 h-4 stroke-[2.2]" />
      <span>Chat</span>
      {unreadChat && (
        <span className="h-2.5 w-2.5 rounded-full bg-[#146C4B] shrink-0" aria-hidden="true" />
      )}
    </button>

    <h1 className={`font-semibold tracking-[-0.02em] text-[#18181B] text-center truncate px-1 ${largeText ? 'text-[1.15625rem]' : 'text-[1.0625rem]'}`}>
      {title}
    </h1>

    {/* Compact spacer on 375px so long AA Large titles never clip, symmetrical on wider screens */}
    <div aria-hidden="true" className="w-2 sm:w-[88px] shrink-0" />
  </header>
);

/* ============================================================================
 * 1. CONNECTED APPS VIEW
 * ========================================================================== */

interface ConnectedAppsViewProps {
  connectors: ConnectorsSnapshot;
  vault: VaultEntryMeta[];
  integrations: IntegrationReadiness;
  largeText: boolean;
  unreadChat?: boolean;
  onToggleConnector: (id: ConnectorId, enabled: boolean) => Promise<void>;
  onOpenRealConnect: (mode: RealConnectMode) => void;
  onBackToChat: () => void;
}

export const ConnectedAppsView: React.FC<ConnectedAppsViewProps> = ({
  connectors,
  vault,
  integrations,
  largeText,
  unreadChat = false,
  onToggleConnector,
  onOpenRealConnect,
  onBackToChat,
}) => {
  const savedBankCount = countSavedBanksInVault(vault).length;
  const [toggleBusyId, setToggleBusyId] = useState<ConnectorId | null>(null);
  const [confirmTurnOffId, setConfirmTurnOffId] = useState<ConnectorId | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#FAF9F6]">
      <SubViewHeader title="Connected Apps" largeText={largeText} unreadChat={unreadChat} onBackToChat={onBackToChat} />

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-4">
        <p className={`text-zinc-700 leading-relaxed ${largeText ? 'text-[1rem]' : 'text-[0.90625rem]'}`}>
          {integrations.plaidConfigured
            ? 'Connect your calendar, email, or banks securely — everything stays locked in your private space and you can disconnect anytime.'
            : 'Connect your calendar, email, or banks inside your private space — you stay in control and can disconnect anytime.'}
        </p>

        {toggleError && (
          <div className="rounded-2xl bg-rose-50 border border-rose-200/80 px-3.5 py-2.5 text-[0.875rem] font-medium text-rose-800">
            {toggleError}
          </div>
        )}

        <div className="rounded-[24px] bg-white border border-black/[0.07] divide-y divide-black/[0.06] overflow-hidden shadow-[0_4px_20px_-10px_rgba(24,24,27,0.06)]">
          {connectors.connectors.map((c) => {
            const isExternal = c.id === 'calendar' || c.id === 'gmail' || c.id === 'plaid';
            const bankLive = c.id === 'plaid' && savedBankCount > 0;
            const isLive = c.connected || bankLive;
            const modalTarget: RealConnectMode =
              c.id === 'plaid'
                ? 'plaid'
                : c.id === 'calendar' && c.connected && c.sourceLabel && !c.sourceLabel.includes('Google')
                  ? 'apple'
                  : 'google';

            const displayTitle =
              c.id === 'plaid'
                ? 'Banks & Cards'
                : c.id === 'calendar' && c.connected && c.sourceLabel && !c.sourceLabel.includes('Google')
                  ? 'Apple Calendar'
                  : c.name;

            const displaySubtitle =
              c.id === 'plaid' && c.connected && bankLive
                ? `${c.sourceLabel || 'via Plaid'}${c.itemCount > 0 ? ` · ${c.itemCount} synced` : ''} + ${savedBankCount} saved`
                : c.connected
                  ? `${c.sourceLabel || c.providerLabel}${c.itemCount > 0 ? ` · ${c.itemCount} synced` : ''}`
                  : bankLive
                    ? `${savedBankCount} saved privately · Always asks first`
                    : c.id === 'plaid'
                      ? integrations.plaidConfigured
                        ? 'View balances & spending (via Plaid)'
                        : 'View balances & spending privately'
                      : c.shortDesc;

            const isConfirmingOff = !isExternal && c.connected && confirmTurnOffId === c.id;
            const runToggle = async (nextEnabled: boolean) => {
              setToggleError(null);
              setConfirmTurnOffId(null);
              setToggleBusyId(c.id);
              try {
                await onToggleConnector(c.id, nextEnabled);
              } catch (err) {
                setToggleError(
                  err instanceof Error ? err.message : 'Could not update that app right now — please try again.'
                );
              } finally {
                setToggleBusyId((cur) => (cur === c.id ? null : cur));
              }
            };

            return (
              <div key={c.id} className="w-full p-4 space-y-3 text-left">
                <div className="min-h-[46px] flex items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div
                      className={`h-10 w-10 rounded-2xl flex items-center justify-center shrink-0 mt-0.5 ${
                        isLive ? 'bg-[#146C4B] text-white' : 'bg-[#F4F3EE] text-[#18181B]'
                      }`}
                    >
                      <ConnectorIcon id={c.id} className="w-5 h-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className={`font-semibold text-[#18181B] ${largeText ? 'text-[1.09375rem]' : 'text-[0.96875rem]'}`}>
                        {displayTitle}
                      </div>
                      <div className={`text-zinc-600 leading-snug mt-0.5 ${largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}>
                        {displaySubtitle}
                      </div>
                    </div>
                  </div>

                  {isExternal ? (
                    <button
                      type="button"
                      onClick={() => onOpenRealConnect(modalTarget)}
                      className={`min-h-[44px] px-4 rounded-full font-semibold shrink-0 transition ${
                        isLive
                          ? 'bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#0F4D36]'
                          : 'bg-[#18181B] hover:bg-[#146C4B] text-white'
                      } ${largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}
                    >
                      {isLive ? 'Manage' : 'Connect'}
                    </button>
                  ) : !isConfirmingOff ? (
                    <button
                      type="button"
                      disabled={toggleBusyId === c.id}
                      onClick={() => {
                        if (c.connected) {
                          setToggleError(null);
                          setConfirmTurnOffId(c.id);
                        } else {
                          void runToggle(true);
                        }
                      }}
                      className={`min-h-[44px] px-4 rounded-full font-semibold shrink-0 transition disabled:opacity-50 ${
                        c.connected
                          ? 'bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#0F4D36]'
                          : 'bg-[#F4F3EE] hover:bg-[#E8E6DE] text-[#18181B]'
                      } ${largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}
                    >
                      {c.connected ? 'Turn off' : 'Turn on'}
                    </button>
                  ) : null}
                </div>

                {isConfirmingOff && (
                  <div className="rounded-2xl bg-rose-50/90 border border-rose-200/80 p-3.5 space-y-2.5">
                    <p className={`text-rose-900 font-medium leading-snug ${largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}>
                      {c.id === 'reminders' && c.itemCount > 0
                        ? `Turn off Reminders and clear ${c.itemCount} saved ${c.itemCount === 1 ? 'reminder' : 'reminders'}? This cannot be undone.`
                        : `Turn off ${displayTitle}? You can turn it back on anytime.`}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={toggleBusyId === c.id}
                        onClick={() => setConfirmTurnOffId(null)}
                        className={`min-h-[44px] px-4 rounded-full bg-white border border-black/[0.08] text-[#18181B] font-semibold transition disabled:opacity-50 ${
                          largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'
                        }`}
                      >
                        Keep
                      </button>
                      <button
                        type="button"
                        disabled={toggleBusyId === c.id}
                        onClick={() => void runToggle(false)}
                        className={`min-h-[44px] px-4 rounded-full bg-rose-600 hover:bg-rose-700 text-white font-semibold transition disabled:opacity-50 ${
                          largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'
                        }`}
                      >
                        {c.id === 'reminders' && c.itemCount > 0 ? 'Turn off & clear' : 'Turn off'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {!connectors.connectors.some(
          (c) => c.id === 'calendar' && c.connected && c.sourceLabel && !c.sourceLabel.includes('Google')
        ) && (
          <button
            type="button"
            onClick={() => onOpenRealConnect('apple')}
            className={`w-full min-h-[52px] px-4 rounded-[20px] bg-white border border-black/[0.07] hover:border-black/[0.16] font-semibold text-[#18181B] flex items-center justify-between gap-2 transition ${
              largeText ? 'text-[0.96875rem]' : 'text-[0.875rem]'
            }`}
          >
            <span className="inline-flex items-center gap-2.5">
              <span className="h-8 w-8 rounded-xl bg-[#FFF0EE] text-[#C9483B] flex items-center justify-center shrink-0">
                <ConnectorIcon id="calendar" className="w-4 h-4" />
              </span>
              <span>Use Apple iCloud Calendar instead</span>
            </span>
            <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" />
          </button>
        )}
      </div>
    </div>
  );
};

/* ============================================================================
 * 2. PASSWORDS & LOGINS VIEW
 * ========================================================================== */

interface SavedLoginsViewProps {
  vault: VaultEntryMeta[];
  largeText: boolean;
  onAddVaultEntry: (entry: {
    label: string;
    vaultRef: string;
    pinnedDomains: string[];
    fields: Record<string, string>;
  }) => Promise<void>;
  onDeleteVaultEntry: (id: string) => Promise<void>;
  unreadChat?: boolean;
  onBackToChat: () => void;
}

export const SavedLoginsView: React.FC<SavedLoginsViewProps> = ({
  vault,
  largeText,
  onAddVaultEntry,
  onDeleteVaultEntry,
  unreadChat = false,
  onBackToChat,
}) => {
  const [showAddVault, setShowAddVault] = useState(false);
  const [confirmDeleteVaultId, setConfirmDeleteVaultId] = useState<string | null>(null);
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [vLabel, setVLabel] = useState('');
  const [vDomains, setVDomains] = useState('');
  const [vUsername, setVUsername] = useState('');
  const [vPassword, setVPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [savingVault, setSavingVault] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);

  const handleCreateVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingVault) return;
    if (!vLabel.trim()) {
      setVaultError('Please enter a website name (for example United Airlines).');
      return;
    }
    const cleanedDomains = vDomains
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (cleanedDomains.length === 0) {
      setVaultError('Please enter a website address (for example united.com).');
      return;
    }
    const fields: Record<string, string> = {};
    if (vUsername.trim()) fields.username = vUsername.trim();
    if (vPassword.length > 0) fields.password = vPassword;
    if (Object.keys(fields).length === 0) {
      setVaultError('Please enter a username/email or password to save.');
      return;
    }
    setSavingVault(true);
    setVaultError(null);
    try {
      // Derive vaultRef from the primary website domain (matching upsertSiteLogin) so distinct sites sharing a friendly name never collide!
      const rawDomain = cleanedDomains[0]
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
        .replace(/^www\./, '');
      const domainSlug = rawDomain.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      const labelSlug = vLabel
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
      const safeSlug = domainSlug ? `login_${domainSlug}` : labelSlug || `site_${Date.now().toString(36)}`;
      await onAddVaultEntry({
        label: vLabel.trim(),
        vaultRef: `vault://${safeSlug}`,
        pinnedDomains: cleanedDomains,
        fields,
      });
      setVLabel('');
      setVDomains('');
      setVUsername('');
      setVPassword('');
      setShowPassword(false);
      setShowAddVault(false);
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Could not save that login right now.');
    } finally {
      setSavingVault(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#FAF9F6]">
      <SubViewHeader title="Passwords & Logins" largeText={largeText} unreadChat={unreadChat} onBackToChat={onBackToChat} />

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-4">
        <p className={`text-zinc-700 leading-relaxed ${largeText ? 'text-[1rem]' : 'text-[0.90625rem]'}`}>
          Your website logins stay locked in your private workspace and are only entered on their real website.
        </p>

        {deleteError && (
          <div className="rounded-2xl bg-rose-50 border border-rose-200/80 px-3.5 py-2.5 text-[0.875rem] font-medium text-rose-800">
            {deleteError}
          </div>
        )}

        {vault.length === 0 && !showAddVault && (
          <div className="rounded-[22px] bg-white border border-black/[0.06] py-8 px-5 text-center space-y-2">
            <div className="mx-auto h-11 w-11 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center">
              <KeyRound className="w-5 h-5" />
            </div>
            <h3 className={`font-semibold text-[#18181B] ${largeText ? 'text-[1.125rem]' : 'text-[1rem]'}`}>
              No saved logins yet
            </h3>
            <p className={`text-zinc-600 leading-relaxed max-w-[340px] mx-auto ${largeText ? 'text-[0.96875rem]' : 'text-[0.875rem]'}`}>
              When you sign into a site with Haven — or add one below — it stays locked here so you don’t have to type it again.
            </p>
          </div>
        )}

        <div className="space-y-3">
          {vault.map((entry) => {
            const confirming = confirmDeleteVaultId === entry.id;
            const isDeleting = deletingIds.has(entry.id);
            return (
              <div
                key={entry.id}
                className="rounded-[22px] bg-white border border-black/[0.07] p-4 space-y-3 shadow-[0_4px_16px_-10px_rgba(24,24,27,0.06)]"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div className="h-10 w-10 rounded-2xl bg-[#F4F3EE] text-[#18181B] flex items-center justify-center shrink-0">
                      <KeyRound className="w-[18px] h-[18px]" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className={`font-semibold text-[#18181B] ${largeText ? 'text-[1.09375rem]' : 'text-[0.96875rem]'}`}>
                        {entry.label}
                      </div>
                      <div className={`text-zinc-600 flex items-center gap-1.5 flex-wrap mt-0.5 ${largeText ? 'text-[0.90625rem]' : 'text-[0.8125rem]'}`}>
                        {entry.pinnedDomains.length > 0 && (
                          <span className="break-words min-w-0">Only for {entry.pinnedDomains.join(', ')}</span>
                        )}
                        {entry.hasSavedSession && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EEF6F1] text-[#174A38] text-[0.75rem] font-semibold">
                            <Lock className="w-3 h-3" />
                            Stays signed in
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {!confirming ? (
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => {
                        setDeleteError(null);
                        setConfirmDeleteVaultId(entry.id);
                      }}
                      className="h-11 w-11 rounded-full text-zinc-600 hover:text-rose-700 hover:bg-rose-50 flex items-center justify-center transition shrink-0 disabled:opacity-50"
                      title={`Remove ${entry.label}`}
                      aria-label={`Remove ${entry.label}`}
                    >
                      <Trash2 className="w-[18px] h-[18px]" />
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => setConfirmDeleteVaultId(null)}
                        className="min-h-[44px] px-3 rounded-full bg-[#F4F3EE] text-[0.84375rem] font-semibold text-zinc-700"
                      >
                        Keep
                      </button>
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={async () => {
                          if (deletingIds.has(entry.id)) return;
                          setConfirmDeleteVaultId(null);
                          setDeleteError(null);
                          setDeletingIds((prev) => {
                            const next = new Set(prev);
                            next.add(entry.id);
                            return next;
                          });
                          try {
                            await onDeleteVaultEntry(entry.id);
                          } catch (err) {
                            setDeleteError(
                              err instanceof Error
                                ? err.message
                                : 'Could not remove that login right now — please try again.'
                            );
                          } finally {
                            setDeletingIds((prev) => {
                              if (!prev.has(entry.id)) return prev;
                              const next = new Set(prev);
                              next.delete(entry.id);
                              return next;
                            });
                          }
                        }}
                        className="min-h-[44px] px-3.5 rounded-full bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-[0.84375rem] font-semibold"
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </div>

                <div className="space-y-1.5 pt-2.5 border-t border-black/[0.06]">
                  {Object.entries(entry.fields).map(([k, v]) => (
                    <div
                      key={k}
                      className={`flex items-baseline justify-between gap-3 ${largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}
                    >
                      <span className="text-zinc-600 shrink-0">{formatFieldLabel(k)}</span>
                      {k === 'signIn' ? (
                        <span className="text-[#18181B] text-right break-words">{v}</span>
                      ) : (
                        <span className="font-mono text-[#18181B] text-right break-all">{v}</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        {!showAddVault ? (
          <button
            type="button"
            onClick={() => {
              setVaultError(null);
              setShowAddVault(true);
            }}
            className={`w-full min-h-[50px] rounded-[20px] bg-white border border-black/[0.1] hover:border-black/[0.2] font-semibold text-[#18181B] inline-flex items-center justify-center gap-1.5 transition ${
              largeText ? 'text-[1rem]' : 'text-[0.90625rem]'
            }`}
          >
            <Plus className="w-[18px] h-[18px]" />
            <span>Add Login</span>
          </button>
        ) : (
          <form
            onSubmit={handleCreateVault}
            className="rounded-[22px] bg-white border border-black/[0.08] p-4 space-y-3"
          >
            <div className={`font-semibold text-[#18181B] ${largeText ? 'text-[1.03125rem]' : 'text-[0.90625rem]'}`}>
              Add a locked website login
            </div>
            <div className="space-y-1">
              <label
                htmlFor="login-site-name"
                className={`block font-semibold text-zinc-700 ${largeText ? 'text-[0.90625rem]' : 'text-[0.8125rem]'}`}
              >
                Website name
              </label>
              <input
                id="login-site-name"
                required
                value={vLabel}
                onChange={(e) => setVLabel(e.target.value)}
                placeholder="e.g. United Airlines"
                className={`w-full min-w-0 px-3.5 py-3 rounded-xl bg-[#F5F4F0] text-[#18181B] outline-none focus:ring-2 focus:ring-[#146C4B]/20 ${
                  largeText ? 'text-[1.0625rem]' : 'text-[1rem]'
                }`}
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="login-site-domain"
                className={`block font-semibold text-zinc-700 ${largeText ? 'text-[0.90625rem]' : 'text-[0.8125rem]'}`}
              >
                Website address
              </label>
              <input
                id="login-site-domain"
                required
                value={vDomains}
                onChange={(e) => setVDomains(e.target.value)}
                placeholder="e.g. united.com"
                autoCapitalize="none"
                autoCorrect="off"
                className={`w-full min-w-0 px-3.5 py-3 rounded-xl bg-[#F5F4F0] text-[#18181B] outline-none focus:ring-2 focus:ring-[#146C4B]/20 ${
                  largeText ? 'text-[1.0625rem]' : 'text-[1rem]'
                }`}
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="login-username"
                className={`block font-semibold text-zinc-700 ${largeText ? 'text-[0.90625rem]' : 'text-[0.8125rem]'}`}
              >
                Username or email
              </label>
              <input
                id="login-username"
                type="text"
                value={vUsername}
                onChange={(e) => setVUsername(e.target.value)}
                placeholder="e.g. you@gmail.com"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                className={`w-full min-w-0 px-3.5 py-3 rounded-xl bg-[#F5F4F0] text-[#18181B] outline-none focus:ring-2 focus:ring-[#146C4B]/20 ${
                  largeText ? 'text-[1.0625rem]' : 'text-[1rem]'
                }`}
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="login-password"
                className={`block font-semibold text-zinc-700 ${largeText ? 'text-[0.90625rem]' : 'text-[0.8125rem]'}`}
              >
                Password
              </label>
              <div className="flex items-stretch gap-2 min-w-0">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  value={vPassword}
                  onChange={(e) => setVPassword(e.target.value)}
                  placeholder="Enter password"
                  autoComplete="new-password"
                  className={`flex-1 min-w-0 px-3.5 py-3 rounded-xl bg-[#F5F4F0] text-[#18181B] outline-none focus:ring-2 focus:ring-[#146C4B]/20 ${
                    largeText ? 'text-[1.0625rem]' : 'text-[1rem]'
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className={`min-h-[46px] px-3.5 rounded-xl bg-[#F5F4F0] hover:bg-[#EAE8E0] font-semibold text-zinc-700 shrink-0 transition ${
                    largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'
                  }`}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>
            {vaultError && <p className="text-[0.84375rem] font-medium text-rose-700">{vaultError}</p>}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={savingVault}
                onClick={() => {
                  setShowAddVault(false);
                  setVLabel('');
                  setVDomains('');
                  setVUsername('');
                  setVPassword('');
                  setShowPassword(false);
                  setVaultError(null);
                }}
                className="flex-1 min-h-[46px] rounded-full bg-[#F5F4F0] text-[0.90625rem] font-semibold text-zinc-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingVault}
                className="flex-1 min-h-[46px] rounded-full bg-[#18181B] hover:bg-[#146C4B] disabled:opacity-60 text-white text-[0.90625rem] font-semibold"
              >
                {savingVault ? 'Saving…' : 'Save Locked'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

/* ============================================================================
 * 3. PRIVACY & ACCOUNT VIEW
 * ========================================================================== */

const MAX_BACKUP_FILE_BYTES = 10 * 1024 * 1024;

interface PrivacyAccountViewProps {
  profile: UserProfile;
  account?: WorkspaceAccountSummary | null;
  testers?: WorkspaceAccountSummary[];
  onTestersUpdated?: (testers: WorkspaceAccountSummary[]) => void;
  feedbackItems?: FeedbackItem[];
  onFeedbackUpdated?: (items: FeedbackItem[]) => void;
  onSignOut?: () => void | Promise<void>;
  authedFetch: AuthedJsonFetch;
  config: EngineConfigClient;
  audit: PrivacyAuditEntry[];
  integrations: IntegrationReadiness;
  accessPin?: string;
  onAccessPinChanged?: (pin: string, token?: string) => void;
  onIntegrationsUpdated?: (info: IntegrationReadiness) => void;
  vm: VMState;
  onBackupRestored: (data: {
    profile: UserProfile;
    memory: MemoryItem[];
    brain?: BrainSnapshot;
    activity?: ActivityItem[];
    audit?: PrivacyAuditEntry[];
    ideas?: import('../types').HavenIdea[];
    vault: VaultEntryMeta[];
    connectors: ConnectorsSnapshot;
    integrations?: IntegrationReadiness;
    messages?: ChatMessage[];
  }) => void;
  onSaveConfig: (patch: Partial<EngineConfigClient>) => Promise<void>;
  onTestConfig: (patch: Partial<EngineConfigClient>) => Promise<{
    ok: boolean;
    message: string;
    models?: string[];
  }>;
  onShredVm: () => Promise<void>;
  onReplayOnboarding?: () => void;
  unreadChat?: boolean;
  onBackToChat: () => void;
}

export const PrivacyAccountView: React.FC<PrivacyAccountViewProps> = ({
  profile,
  account = null,
  testers = [],
  onTestersUpdated,
  feedbackItems = [],
  onFeedbackUpdated,
  onSignOut,
  authedFetch,
  config,
  audit,
  integrations,
  accessPin = '',
  onAccessPinChanged,
  onIntegrationsUpdated,
  vm,
  onBackupRestored,
  onSaveConfig,
  onTestConfig,
  onShredVm,
  onReplayOnboarding,
  unreadChat = false,
  onBackToChat,
}) => {
  const isLarge = profile.textSize === 'large';
  const assistantName = profile.assistantName || 'Haven';
  const isOwner = account?.role === 'owner';
  const accountEmailDisplay = account?.handle || '';
  const unreadFeedbackCount = feedbackItems.filter((f) => f.status === 'new').length;
  const vmIsLive = vm.status !== 'sleeping' && vm.status !== 'shredding';

  const [showDevPanel, setShowDevPanel] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [copyInviteHint, setCopyInviteHint] = useState<string | null>(null);
  const [newPinInput, setNewPinInput] = useState('');
  const [savingPin, setSavingPin] = useState(false);
  const [pinSavedMsg, setPinSavedMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackBusyId, setFeedbackBusyId] = useState<string | null>(null);
  const [confirmDeleteFeedbackId, setConfirmDeleteFeedbackId] = useState<string | null>(null);
  const [feedbackErr, setFeedbackErr] = useState<string | null>(null);
  const [confirmRemoveTesterId, setConfirmRemoveTesterId] = useState<string | null>(null);
  const [removingTesterIds, setRemovingTesterIds] = useState<Set<string>>(() => new Set());
  const [testerResetBusyId, setTesterResetBusyId] = useState<string | null>(null);
  const [testerResetInfo, setTesterResetInfo] = useState<{
    workspaceId: string;
    handle: string;
    code: string;
    resetUrl: string;
    expiresInMinutes: number;
    emailSent: boolean;
    emailError?: string;
  } | null>(null);
  const [copiedResetId, setCopiedResetId] = useState<string | null>(null);
  const [testerError, setTesterError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [showOwnerPin, setShowOwnerPin] = useState(false);
  const [showNewPin, setShowNewPin] = useState(false);
  const [shreddingVm, setShreddingVm] = useState(false);
  const devPanelRef = useRef<HTMLDivElement>(null);
  const copiedInviteTimerRef = useRef<number | null>(null);

  // Developer settings state
  const [provider, setProvider] = useState<OpenSourceProvider>(config.provider);
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [model, setModel] = useState(config.model);
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [detectedModels, setDetectedModels] = useState<string[]>(config.availableModels || []);
  const [redactPii, setRedactPii] = useState(config.redactPiiBeforeModel);
  const [strictPinning, setStrictPinning] = useState(config.strictDomainPinning);
  const [requireApproval, setRequireApproval] = useState(config.requireApprovalForPayments);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const [showKeyForm, setShowKeyForm] = useState<'none' | 'google' | 'plaid'>('none');
  const [remoteBackendUrl, setRemoteBackendUrl] = useState(() => getApiBase());
  const [devGClientId, setDevGClientId] = useState('');
  const [devGSecret, setDevGSecret] = useState('');
  const [showDevGSecret, setShowDevGSecret] = useState(false);
  const [devPClientId, setDevPClientId] = useState('');
  const [devPSecret, setDevPSecret] = useState('');
  const [showDevPSecret, setShowDevPSecret] = useState(false);
  const [devPEnv, setDevPEnv] = useState<'sandbox' | 'production'>('sandbox');
  const [savingKeys, setSavingKeys] = useState(false);
  const [keyStatusMsg, setKeyStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Encrypted Recovery Backup & Restore
  const [backupMode, setBackupMode] = useState<'none' | 'export' | 'restore'>('none');
  const [backupPhrase, setBackupPhrase] = useState('');
  const [showBackupPhrase, setShowBackupPhrase] = useState(false);
  const [restoreJson, setRestoreJson] = useState('');
  const [restoreFileName, setRestoreFileName] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupFeedback, setBackupFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const backupFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (copiedInviteTimerRef.current) window.clearTimeout(copiedInviteTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isOwner || !onFeedbackUpdated) return;
    let cancelled = false;
    setFeedbackLoading(true);
    setFeedbackErr(null);
    authedFetch<{ items?: FeedbackItem[] }>('/api/admin/feedback', undefined, 'Could not load feedback right now.')
      .then((res) => {
        if (cancelled || res.stale) return;
        if (!res.ok) {
          setFeedbackErr(res.error || 'Could not load feedback right now.');
          return;
        }
        if (Array.isArray(res.data?.items)) {
          onFeedbackUpdated(res.data.items);
        }
      })
      .finally(() => {
        if (!cancelled) setFeedbackLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOwner, onFeedbackUpdated, authedFetch]);

  useEffect(() => {
    if (!showDevPanel) return;
    const timer = window.setTimeout(() => {
      devPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [showDevPanel]);

  const modelChoices = detectedModels.length ? detectedModels : config.availableModels || [];
  const friendInviteUrl =
    typeof window !== 'undefined' && window.location.hostname.endsWith('github.io')
      ? `${window.location.origin}${window.location.pathname}`
      : integrations.publicUrl || integrations.lanUrls[0] || (typeof window !== 'undefined' ? window.location.origin : '');

  const copyFriendInviteUrl = async () => {
    if (!friendInviteUrl) return;
    setCopyInviteHint(null);
    try {
      await navigator.clipboard.writeText(friendInviteUrl);
      setCopiedInvite(true);
      if (copiedInviteTimerRef.current) window.clearTimeout(copiedInviteTimerRef.current);
      copiedInviteTimerRef.current = window.setTimeout(() => {
        setCopiedInvite(false);
        copiedInviteTimerRef.current = null;
      }, 1800);
    } catch {
      setCopyInviteHint('Press and hold the link to copy');
    }
  };

  const handleExportBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupFeedback(null);
    try {
      const res = await authedFetch<{ backupJson?: string; filename?: string }>(
        '/api/backup/export',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passphrase: backupPhrase.trim() }),
        },
        'Could not create backup right now.'
      );
      if (res.stale) return;
      if (!res.ok || !res.data.backupJson) {
        setBackupFeedback({ ok: false, text: res.error || 'Could not create backup.' });
        return;
      }
      const blob = new Blob([res.data.backupJson], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.data.filename || 'haven-recovery-backup.haven';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      setBackupMode('none');
      setBackupPhrase('');
      setShowBackupPhrase(false);
      setBackupFeedback({
        ok: true,
        text: `Downloaded ${res.data.filename || 'haven-recovery-backup.haven'}. Keep this file and your recovery phrase safe — use them anytime you get a new phone or computer.`,
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (backupBusy || !restoreJson) return;
    setBackupBusy(true);
    setBackupFeedback(null);
    try {
      const res = await authedFetch<{
        profile?: UserProfile;
        memory?: MemoryItem[];
        brain?: BrainSnapshot;
        activity?: ActivityItem[];
        audit?: PrivacyAuditEntry[];
        ideas?: import('../types').HavenIdea[];
        vault?: VaultEntryMeta[];
        connectors?: ConnectorsSnapshot;
        integrations?: IntegrationReadiness;
        messages?: ChatMessage[];
      }>(
        '/api/backup/restore',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passphrase: backupPhrase.trim(), backupJson: restoreJson }),
        },
        'Could not restore backup right now.'
      );
      if (res.stale) return;
      if (!res.ok || !res.data.profile) {
        setBackupFeedback({ ok: false, text: res.error || 'Could not restore backup.' });
        return;
      }
      onBackupRestored({
        profile: res.data.profile,
        memory: res.data.memory || [],
        brain: res.data.brain,
        activity: Array.isArray(res.data.activity) ? res.data.activity : [],
        audit: Array.isArray(res.data.audit) ? res.data.audit : [],
        ideas: Array.isArray(res.data.ideas) ? res.data.ideas : [],
        vault: res.data.vault || [],
        connectors: res.data.connectors || { connectors: [], nudgedKeys: [] },
        integrations: res.data.integrations,
        messages: Array.isArray(res.data.messages) ? res.data.messages : undefined,
      });
      setBackupMode('none');
      setBackupPhrase('');
      setShowBackupPhrase(false);
      setRestoreJson('');
      setRestoreFileName('');
      setShowOwnerPin(false);
      setNewPinInput('');
      setShowNewPin(false);
      setBackupFeedback({
        ok: true,
        text: 'Restored! Your profile, memories, connected apps, and saved logins are all back on this device.',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRemoveTester = async (id: string) => {
    if (removingTesterIds.has(id)) return;
    setConfirmRemoveTesterId(null);
    setTesterError(null);
    setRemovingTesterIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    try {
      const res = await authedFetch<{ testers?: WorkspaceAccountSummary[] }>(
        `/api/admin/testers/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
        'Could not remove that workspace right now.'
      );
      if (res.stale) return;
      if (res.ok && Array.isArray(res.data.testers)) {
        if (testerResetInfo?.workspaceId === id) setTesterResetInfo(null);
        onTestersUpdated?.(res.data.testers);
      } else {
        setTesterError(res.error || 'Could not remove that workspace right now.');
      }
    } finally {
      setRemovingTesterIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleGenerateTesterReset = async (id: string, sendEmail: boolean) => {
    if (testerResetBusyId) return;
    setTesterResetBusyId(id);
    setTesterError(null);
    setCopiedResetId(null);
    try {
      const res = await authedFetch<{
        workspaceId?: string;
        handle?: string;
        code?: string;
        resetUrl?: string;
        expiresInMinutes?: number;
        emailSent?: boolean;
        emailError?: string;
      }>(
        `/api/admin/testers/${encodeURIComponent(id)}/reset-code`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            appUrl: friendInviteUrl || undefined,
            sendEmail,
          }),
        },
        'Could not create a reset code right now.'
      );
      if (res.stale) return;
      if (res.ok && res.data.code && res.data.resetUrl) {
        setTesterResetInfo({
          workspaceId: res.data.workspaceId || id,
          handle: res.data.handle || '',
          code: res.data.code,
          resetUrl: res.data.resetUrl,
          expiresInMinutes: res.data.expiresInMinutes || 15,
          emailSent: Boolean(res.data.emailSent),
          emailError: res.data.emailError,
        });
      } else {
        setTesterError(res.error || 'Could not create a reset code right now.');
      }
    } finally {
      setTesterResetBusyId(null);
    }
  };

  const copyTesterResetLink = async (workspaceId: string, resetUrl: string) => {
    try {
      await navigator.clipboard.writeText(resetUrl);
      setCopiedResetId(workspaceId);
      window.setTimeout(() => {
        setCopiedResetId((cur) => (cur === workspaceId ? null : cur));
      }, 2000);
    } catch {
      setTesterError('Could not copy automatically — select the reset code to copy.');
    }
  };

  const handleRefreshFeedback = async () => {
    if (feedbackLoading) return;
    setFeedbackLoading(true);
    setFeedbackErr(null);
    try {
      const res = await authedFetch<{ items?: FeedbackItem[] }>(
        '/api/admin/feedback',
        undefined,
        'Could not load feedback right now.'
      );
      if (res.stale) return;
      if (res.ok && Array.isArray(res.data.items)) {
        onFeedbackUpdated?.(res.data.items);
      } else {
        setFeedbackErr(res.error || 'Could not load feedback.');
      }
    } finally {
      setFeedbackLoading(false);
    }
  };

  const handleToggleFeedbackStatus = async (item: FeedbackItem) => {
    if (feedbackBusyId) return;
    setFeedbackBusyId(item.id);
    setFeedbackErr(null);
    const nextStatus = item.status === 'done' ? 'new' : 'done';
    try {
      const res = await authedFetch<{ items?: FeedbackItem[] }>(
        `/api/admin/feedback/${encodeURIComponent(item.id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: nextStatus }),
        },
        'Could not update feedback status.'
      );
      if (res.stale) return;
      if (res.ok && Array.isArray(res.data.items)) {
        onFeedbackUpdated?.(res.data.items);
      } else {
        setFeedbackErr(res.error || 'Could not update feedback status.');
      }
    } finally {
      setFeedbackBusyId(null);
    }
  };

  const handleDeleteFeedback = async (id: string) => {
    if (feedbackBusyId) return;
    setFeedbackBusyId(id);
    setFeedbackErr(null);
    try {
      const res = await authedFetch<{ items?: FeedbackItem[] }>(
        `/api/admin/feedback/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
        'Could not delete feedback.'
      );
      if (res.stale) return;
      if (res.ok && Array.isArray(res.data.items)) {
        onFeedbackUpdated?.(res.data.items);
      } else {
        setFeedbackErr(res.error || 'Could not delete feedback.');
      }
    } finally {
      setFeedbackBusyId(null);
    }
  };

  const formatFeedbackTime = (iso: string): string => {
    try {
      return new Date(iso).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  };

  const handleSaveConfig = async () => {
    setSaving(true);
    try {
      await onSaveConfig({
        provider,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        redactPiiBeforeModel: redactPii,
        strictDomainPinning: strictPinning,
        requireApprovalForPayments: requireApproval,
      });
      setTestResult({ ok: true, message: 'Saved.' });
      setApiKey('');
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Could not save settings right now.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestConfig = async () => {
    setTestResult(null);
    try {
      const res = await onTestConfig({
        provider,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      if (res.models?.length) setDetectedModels(res.models);
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Could not test connection right now.',
      });
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#FAF9F6]">
      <SubViewHeader title="Privacy & Account" largeText={isLarge} unreadChat={unreadChat} onBackToChat={onBackToChat} />

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-4">
        {/* 1. Compact Obsidian Privacy Guarantee Hero + 3-Row Plain-English Summary */}
        <section className="relative rounded-[26px] bg-[#141615] text-[#F7F6F1] p-5 overflow-hidden shadow-[0_18px_46px_-18px_rgba(20,22,21,0.5)] space-y-4">
          <div
            className="pointer-events-none absolute -top-14 -right-12 h-44 w-44 rounded-full opacity-45 blur-3xl"
            style={{
              background:
                'radial-gradient(circle, rgba(140,210,175,0.65) 0%, rgba(29,111,82,0.12) 60%, transparent 100%)',
            }}
          />
          <div className="relative space-y-1.5">
            <h2 className={`font-display font-bold tracking-[-0.025em] text-white leading-tight ${isLarge ? 'text-[1.5625rem]' : 'text-[1.375rem]'}`}>
              What happens in {assistantName} stays with you.
            </h2>
            <p className={`text-white/80 leading-relaxed ${isLarge ? 'text-[0.96875rem]' : 'text-[0.875rem]'}`}>
              No ads. No AI training on your data. Everything stays locked in your private workspace.
            </p>
          </div>

          <div className="relative space-y-2 pt-2 border-t border-white/[0.1]">
            {[
              { title: 'Fresh private browser', desc: 'Cleared spotless after every web errand.' },
              { title: 'Passwords stay locked', desc: 'Filled directly on websites — never shown to the AI.' },
              { title: 'Always asks your okay', desc: 'Pauses for Yes or No before paying, sending, or submitting.' },
            ].map((row) => (
              <div key={row.title} className="flex items-start gap-2.5">
                <span className="h-5 w-5 rounded-full bg-[#1D6F52]/50 text-[#8CD2AF] flex items-center justify-center shrink-0 mt-0.5">
                  <Check className="w-3 h-3 stroke-[2.8]" />
                </span>
                <div className={`leading-snug ${isLarge ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}>
                  <strong className="text-white font-semibold">{row.title}:</strong>{' '}
                  <span className="text-white/80">{row.desc}</span>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Active Browser Erase Bar (only when live) */}
        {vmIsLive && (
          <div className="rounded-[22px] bg-white border border-black/[0.06] p-4 flex items-center justify-between gap-3">
            <div>
              <div className={`font-semibold text-[#18181B] ${isLarge ? 'text-[1rem]' : 'text-[0.875rem]'}`}>
                Private browser is open
              </div>
              <div className={`text-zinc-600 mt-0.5 ${isLarge ? 'text-[0.875rem]' : 'text-[0.78125rem]'}`}>
                Wipes itself after a few minutes
              </div>
            </div>
            <button
              type="button"
              disabled={shreddingVm}
              onClick={async () => {
                if (shreddingVm) return;
                setShreddingVm(true);
                try {
                  await onShredVm();
                } finally {
                  setShreddingVm(false);
                }
              }}
              className="min-h-[44px] px-4 rounded-full bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 text-[0.84375rem] font-semibold transition shrink-0"
            >
              {shreddingVm ? 'Erasing…' : 'Close & erase'}
            </button>
          </div>
        )}

        {/* 2. Account & Passcode Card (cleanly extracted out of Safari Home Screen steps!) */}
        {(account || (isOwner && accessPin)) && (
          <section className="rounded-[24px] bg-white border border-black/[0.06] p-5 space-y-4 shadow-[0_4px_20px_-10px_rgba(24,24,27,0.06)]">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <h3 className={`font-semibold text-[#18181B] ${isLarge ? 'text-[1.125rem]' : 'text-[1rem]'}`}>
                  Account &amp; Passcode
                </h3>
                {account && (
                  <p className={`text-zinc-600 mt-0.5 break-words ${isLarge ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}>
                    Signed in as <strong className="text-[#18181B] break-all">{accountEmailDisplay}</strong>
                  </p>
                )}
              </div>
              {account && onSignOut && (
                <button
                  type="button"
                  disabled={signingOut}
                  onClick={async () => {
                    if (signingOut) return;
                    setSigningOut(true);
                    try {
                      await onSignOut();
                    } finally {
                      setSigningOut(false);
                    }
                  }}
                  className={`min-h-[44px] px-4 rounded-full bg-[#F4F3EE] hover:bg-[#E8E6DE] disabled:opacity-50 text-[#18181B] font-semibold inline-flex items-center gap-1.5 shrink-0 transition ${
                    isLarge ? 'text-[0.9375rem]' : 'text-[0.84375rem]'
                  }`}
                >
                  <LogOut className="w-4 h-4" />
                  <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
                </button>
              )}
            </div>

            {(isOwner ? Boolean(accessPin) : Boolean(account)) && (
              <div className="rounded-2xl bg-[#FAF9F6] border border-black/[0.06] p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="privacy-new-passcode"
                    className={`font-semibold text-[#18181B] ${isLarge ? 'text-[0.96875rem]' : 'text-[0.84375rem]'}`}
                  >
                    {isOwner ? 'Your private passcode' : 'Update passcode'}
                  </label>
                  {isOwner && accessPin && (
                    <div className="flex items-center gap-2 min-w-0 max-w-full">
                      <span className="font-mono text-[0.9375rem] font-bold tracking-[0.14em] text-[#146C4B] break-all min-w-0">
                        {showOwnerPin ? accessPin : '••••••'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowOwnerPin((v) => !v)}
                        className="shrink-0 min-h-[44px] px-2.5 rounded-lg text-[0.8125rem] font-semibold text-zinc-700 hover:bg-black/[0.05] transition"
                        aria-label={showOwnerPin ? 'Hide private passcode' : 'Show private passcode'}
                      >
                        {showOwnerPin ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  )}
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const clean = newPinInput.trim();
                    if (savingPin || clean.length < 6) return;
                    setSavingPin(true);
                    setPinSavedMsg(null);
                    try {
                      const res = await authedFetch<{ ok?: boolean; token?: string }>(
                        '/api/auth/pin',
                        {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ newPin: clean }),
                        },
                        'Could not update passcode right now.'
                      );
                      if (res.stale) return;
                      if (res.ok) {
                        onAccessPinChanged?.(clean, typeof res.data.token === 'string' ? res.data.token : undefined);
                        setNewPinInput('');
                        setShowNewPin(false);
                        setPinSavedMsg({ ok: true, text: 'Passcode updated!' });
                      } else {
                        setPinSavedMsg({ ok: false, text: res.error || 'Could not update passcode.' });
                      }
                    } finally {
                      setSavingPin(false);
                    }
                  }}
                  className="flex flex-col sm:flex-row gap-2"
                >
                  <div className="flex-1 min-w-0 flex items-center rounded-xl bg-white border border-black/[0.1] focus-within:border-[#146C4B] pr-1">
                    <input
                      id="privacy-new-passcode"
                      type={showNewPin ? 'text' : 'password'}
                      autoComplete="new-password"
                      minLength={6}
                      maxLength={64}
                      value={newPinInput}
                      onChange={(e) => setNewPinInput(e.target.value)}
                      placeholder="At least 6 characters"
                      className="flex-1 min-w-0 px-3.5 py-2.5 bg-transparent text-[1rem] sm:text-[0.875rem] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPin((v) => !v)}
                      className="shrink-0 min-h-[44px] px-2.5 rounded-lg text-[0.8125rem] font-semibold text-zinc-700 hover:bg-black/[0.05] transition"
                      aria-label={showNewPin ? 'Hide new passcode' : 'Show new passcode'}
                    >
                      {showNewPin ? 'Hide' : 'Show'}
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={savingPin || newPinInput.trim().length < 6}
                    className="min-h-[44px] px-4 rounded-xl bg-[#18181B] hover:bg-[#146C4B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[0.875rem] font-semibold shrink-0 transition"
                  >
                    {savingPin ? 'Saving…' : 'Save'}
                  </button>
                </form>
                {pinSavedMsg && (
                  <div
                    className={`text-[0.84375rem] font-medium ${
                      pinSavedMsg.ok ? 'text-[#146C4B]' : 'text-rose-700'
                    }`}
                  >
                    {pinSavedMsg.text}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* 3. Backup & New Phone */}
        <section className="rounded-[24px] bg-white border border-black/[0.06] p-5 space-y-4 shadow-[0_4px_20px_-10px_rgba(24,24,27,0.06)]">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className={`font-semibold text-[#18181B] ${isLarge ? 'text-[1.125rem]' : 'text-[1rem]'}`}>
                Backup &amp; New Phone
              </h3>
              <p className={`text-zinc-600 leading-relaxed mt-1 ${isLarge ? 'text-[0.96875rem]' : 'text-[0.84375rem]'}`}>
                Save a locked copy of your notes, connected apps, and logins so you can move to a new phone anytime.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={backupBusy}
              onClick={() => {
                setBackupFeedback(null);
                setBackupPhrase('');
                setShowBackupPhrase(false);
                setRestoreJson('');
                setRestoreFileName('');
                setBackupMode((m) => (m === 'export' ? 'none' : 'export'));
              }}
              className={`min-h-[46px] px-2.5 rounded-full font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 transition ${
                backupMode === 'export'
                  ? 'bg-[#146C4B] text-white'
                  : 'bg-[#18181B] hover:bg-[#146C4B] text-white'
              } ${isLarge ? 'text-[0.9375rem]' : 'text-[0.875rem]'}`}
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>Save Backup</span>
            </button>
            <button
              type="button"
              disabled={backupBusy}
              onClick={() => {
                setBackupFeedback(null);
                setBackupPhrase('');
                setShowBackupPhrase(false);
                setRestoreJson('');
                setRestoreFileName('');
                setBackupMode((m) => (m === 'restore' ? 'none' : 'restore'));
              }}
              className={`min-h-[46px] px-2.5 rounded-full font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 transition ${
                backupMode === 'restore'
                  ? 'bg-[#EEF6F1] text-[#0F4D36] border border-[#146C4B]/30'
                  : 'bg-[#F4F3EE] hover:bg-[#E8E6DE] text-[#18181B]'
              } ${isLarge ? 'text-[0.9375rem]' : 'text-[0.875rem]'}`}
            >
              <Upload className="w-4 h-4 shrink-0" />
              <span>Restore</span>
            </button>
          </div>

          {backupFeedback && (
            <div
              className={`rounded-2xl px-3.5 py-2.5 text-[0.875rem] flex items-start gap-2 ${
                backupFeedback.ok ? 'bg-[#EEF6F1] text-[#0F4D36]' : 'bg-rose-50 text-rose-700'
              }`}
            >
              {backupFeedback.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#146C4B]" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
              )}
              <span>{backupFeedback.text}</span>
            </div>
          )}

          {backupMode === 'export' && (
            <form onSubmit={handleExportBackup} className="rounded-2xl bg-[#F5F4F0] p-4 space-y-2.5">
              <label
                htmlFor="privacy-backup-export-phrase"
                className={`block font-semibold text-[#18181B] ${isLarge ? 'text-[0.96875rem]' : 'text-[0.875rem]'}`}
              >
                Pick a recovery phrase (at least 6 characters)
              </label>
              <div className="flex items-center rounded-xl bg-white border border-black/[0.12] focus-within:border-[#146C4B] pr-1">
                <input
                  id="privacy-backup-export-phrase"
                  type={showBackupPhrase ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={6}
                  value={backupPhrase}
                  onChange={(e) => setBackupPhrase(e.target.value)}
                  placeholder="e.g. sunny-garden-1958"
                  className="flex-1 min-w-0 px-3.5 py-2.5 bg-transparent text-[1rem] outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowBackupPhrase((v) => !v)}
                  className="shrink-0 min-h-[44px] px-3 rounded-lg text-[0.84375rem] font-semibold text-zinc-700 hover:bg-black/[0.05] transition"
                  aria-label={showBackupPhrase ? 'Hide recovery phrase' : 'Show recovery phrase'}
                >
                  {showBackupPhrase ? 'Hide' : 'Show'}
                </button>
              </div>
              <button
                type="submit"
                disabled={backupBusy || backupPhrase.trim().length < 6}
                className="w-full min-h-[46px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[0.90625rem] font-semibold transition"
              >
                {backupBusy ? 'Locking backup…' : 'Download Backup (.haven)'}
              </button>
            </form>
          )}

          {backupMode === 'restore' && (
            <form onSubmit={handleRestoreBackup} className="rounded-2xl bg-[#F5F4F0] p-4 space-y-2.5">
              <p className={`text-zinc-600 leading-snug ${isLarge ? 'text-[0.90625rem]' : 'text-[0.8125rem]'}`}>
                Restoring replaces the notes, connected apps, and logins currently on this device.
              </p>
              <input
                ref={backupFileRef}
                type="file"
                accept=".haven,.json"
                aria-label="Choose your .haven backup file"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  if (f.size > MAX_BACKUP_FILE_BYTES) {
                    setRestoreJson('');
                    setRestoreFileName('');
                    setBackupFeedback({
                      ok: false,
                      text: 'That file is too large to be a Haven backup (over 10 MB).',
                    });
                    return;
                  }
                  try {
                    const text = await f.text();
                    setRestoreFileName(f.name);
                    setRestoreJson(text);
                    setBackupFeedback(null);
                  } catch {
                    setRestoreJson('');
                    setRestoreFileName('');
                    setBackupFeedback({ ok: false, text: 'Could not read that backup file — please choose it again.' });
                  }
                }}
                className="hidden"
              />
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => backupFileRef.current?.click()}
                className="w-full min-h-[44px] px-3 rounded-xl bg-white border border-black/[0.12] disabled:opacity-50 text-[0.875rem] font-semibold text-[#18181B] truncate"
              >
                {restoreFileName ? `File: ${restoreFileName}` : 'Choose your .haven backup file'}
              </button>
              <label
                htmlFor="privacy-backup-restore-phrase"
                className={`block font-semibold text-[#18181B] ${isLarge ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}
              >
                Recovery phrase
              </label>
              <div className="flex items-center rounded-xl bg-white border border-black/[0.12] focus-within:border-[#146C4B] pr-1">
                <input
                  id="privacy-backup-restore-phrase"
                  type={showBackupPhrase ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={backupPhrase}
                  onChange={(e) => setBackupPhrase(e.target.value)}
                  placeholder="Enter your recovery phrase"
                  className="flex-1 min-w-0 px-3.5 py-2.5 bg-transparent text-[1rem] outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowBackupPhrase((v) => !v)}
                  className="shrink-0 min-h-[44px] px-3 rounded-lg text-[0.84375rem] font-semibold text-zinc-700 hover:bg-black/[0.05] transition"
                  aria-label={showBackupPhrase ? 'Hide recovery phrase' : 'Show recovery phrase'}
                >
                  {showBackupPhrase ? 'Hide' : 'Show'}
                </button>
              </div>
              <button
                type="submit"
                disabled={backupBusy || !restoreJson || !backupPhrase.trim()}
                className="w-full min-h-[46px] rounded-full bg-[#18181B] hover:bg-[#146C4B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[0.90625rem] font-semibold transition"
              >
                {backupBusy ? 'Restoring…' : 'Restore to This Device'}
              </button>
            </form>
          )}
        </section>

        {/* 4. Owner-Only: Tester Feedback Inbox */}
        {isOwner && (
          <section className="rounded-[24px] bg-white border border-black/[0.06] p-5 space-y-3.5 shadow-[0_4px_20px_-10px_rgba(24,24,27,0.06)]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="h-10 w-10 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0">
                  <MessageSquarePlus className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className={`font-semibold text-[#18181B] ${isLarge ? 'text-[1.125rem]' : 'text-[1rem]'}`}>
                      Tester Feedback &amp; Ideas
                    </h3>
                    {unreadFeedbackCount > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-[#146C4B] text-white text-[0.71875rem] font-semibold">
                        {unreadFeedbackCount} new
                      </span>
                    )}
                  </div>
                  <p className={`text-zinc-600 leading-relaxed mt-0.5 ${isLarge ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}>
                    Bug reports and ideas sent by anyone testing Haven land here.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={feedbackLoading}
                onClick={() => void handleRefreshFeedback()}
                className="min-h-[44px] px-3 rounded-xl bg-[#F4F3EE] hover:bg-[#E8E6DE] text-[#18181B] inline-flex items-center gap-1.5 text-[0.8125rem] font-semibold shrink-0 transition disabled:opacity-50"
                aria-label="Refresh feedback"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${feedbackLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {feedbackErr && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-[0.8125rem] text-rose-700">
                {feedbackErr}
              </div>
            )}

            {feedbackItems.length === 0 ? (
              <div className="rounded-2xl bg-[#F5F4F0] px-4 py-4 text-[0.84375rem] text-zinc-600 text-center">
                No feedback yet — testers can tap <strong>Feedback</strong> at the top right anytime.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-0.5">
                {feedbackItems.map((item) => {
                  const isDone = item.status === 'done';
                  const isBusy = feedbackBusyId === item.id;
                  const kindMeta =
                    item.kind === 'bug'
                      ? { label: 'Bug', cls: 'bg-rose-50 text-rose-700 border-rose-200/80', icon: <Bug className="w-3 h-3 shrink-0" /> }
                      : item.kind === 'feature'
                        ? { label: 'Feature', cls: 'bg-[#EEF6F1] text-[#0F4D36] border-[#146C4B]/20', icon: <Sparkles className="w-3 h-3 shrink-0" /> }
                        : { label: 'General', cls: 'bg-[#F4F3EE] text-[#44403C] border-black/[0.08]', icon: <MessageSquare className="w-3 h-3 shrink-0" /> };
                  return (
                    <div
                      key={item.id}
                      className={`rounded-2xl border p-3.5 space-y-2 transition ${
                        isDone ? 'bg-[#FAF9F6] border-black/[0.05] opacity-75' : 'bg-[#F5F4F0] border-black/[0.07]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[0.71875rem] font-semibold ${kindMeta.cls}`}>
                            {kindMeta.icon}
                            <span>{kindMeta.label}</span>
                          </span>
                          {isDone && (
                            <span className="px-2 py-0.5 rounded-full bg-zinc-200/80 text-zinc-600 text-[0.6875rem] font-semibold">
                              Done
                            </span>
                          )}
                        </div>
                        <span className="text-[0.75rem] text-zinc-600">{formatFeedbackTime(item.createdAt)}</span>
                      </div>
                      <p className="text-[0.875rem] text-[#18181B] leading-relaxed whitespace-pre-wrap break-words">
                        {item.message}
                      </p>
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-black/[0.05]">
                        <span className="text-[0.75rem] text-zinc-600 truncate">
                          <strong className="text-[#18181B]">{item.userName}</strong> · {item.userHandle}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {confirmDeleteFeedbackId === item.id ? (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteFeedbackId(null)}
                                className="min-h-[44px] px-3 rounded-lg text-[0.78125rem] font-semibold text-zinc-700 bg-white border border-black/[0.08] disabled:opacity-50 transition"
                              >
                                Keep
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setConfirmDeleteFeedbackId(null);
                                  void handleDeleteFeedback(item.id);
                                }}
                                className="min-h-[44px] px-3 rounded-lg text-[0.78125rem] font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 transition"
                              >
                                Delete
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleToggleFeedbackStatus(item)}
                                className="min-h-[44px] px-2.5 rounded-lg text-[0.78125rem] font-semibold text-[#146C4B] hover:bg-[#EEF6F1] disabled:opacity-50 transition"
                              >
                                {isDone ? 'Reopen' : 'Mark done'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteFeedbackId(item.id)}
                                className="min-h-[44px] px-2.5 rounded-lg text-[0.78125rem] font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50 transition"
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* 5. Owner-Only: Share Haven */}
        {isOwner && (
          <section className="rounded-[24px] bg-white border border-black/[0.06] p-5 space-y-3.5 shadow-[0_4px_20px_-10px_rgba(24,24,27,0.06)]">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0">
                <Users className="w-5 h-5" />
              </div>
              <div>
                <h3 className={`font-semibold text-[#18181B] ${isLarge ? 'text-[1.125rem]' : 'text-[1rem]'}`}>
                  Share Haven with anyone
                </h3>
                <p className={`text-zinc-600 leading-relaxed mt-1 ${isLarge ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}>
                  Anyone who visits this link gets their own private workspace — they can never see your personal data.
                </p>
              </div>
            </div>
            <div className="rounded-2xl bg-[#F5F4F0] p-3.5 space-y-2.5">
              <div className="flex items-center gap-2 bg-white rounded-xl border border-black/[0.07] pl-3 pr-1.5 py-1">
                <span className="font-mono text-[0.75rem] text-[#18181B] truncate flex-1">{friendInviteUrl}</span>
                <button
                  type="button"
                  onClick={() => void copyFriendInviteUrl()}
                  className="shrink-0 min-h-[44px] px-3 rounded-lg bg-[#146C4B] hover:bg-[#0F553B] text-white inline-flex items-center gap-1.5 text-[0.8125rem] font-semibold transition"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copiedInvite ? 'Copied!' : 'Copy link'}
                </button>
              </div>
              {copyInviteHint && (
                <p className="text-[0.78125rem] text-zinc-600 pl-1">{copyInviteHint}</p>
              )}
              {testerError && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-[0.84375rem] text-rose-700 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{testerError}</span>
                </div>
              )}
              {testers.filter((t) => t.role === 'tester').length > 0 && (
                <div className="pt-1 space-y-1.5">
                  <div className="text-[0.71875rem] font-semibold text-zinc-600 uppercase tracking-wide">
                    Active workspaces ({testers.filter((t) => t.role === 'tester').length})
                  </div>
                  {testers
                    .filter((t) => t.role === 'tester')
                    .map((t) => {
                      const activeReset = testerResetInfo?.workspaceId === t.id ? testerResetInfo : null;
                      const resetBusy = testerResetBusyId === t.id;
                      const canEmail = t.handle.includes('@');
                      return (
                        <div
                          key={t.id}
                          className="rounded-xl bg-white px-3 py-1.5 border border-black/[0.05] text-[0.8125rem] space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[#18181B]">
                              <strong>{t.displayName}</strong> <span className="text-zinc-600">· {t.handle}</span>
                            </span>
                            {confirmRemoveTesterId === t.id ? (
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={removingTesterIds.has(t.id)}
                                  onClick={() => setConfirmRemoveTesterId(null)}
                                  className="min-h-[44px] px-2.5 text-[0.78125rem] font-semibold text-zinc-600 hover:bg-zinc-100 rounded-lg disabled:opacity-50"
                                >
                                  Keep
                                </button>
                                <button
                                  type="button"
                                  disabled={removingTesterIds.has(t.id)}
                                  onClick={() => void handleRemoveTester(t.id)}
                                  className="min-h-[44px] px-2.5 text-[0.78125rem] font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg disabled:opacity-50"
                                >
                                  Remove
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={resetBusy || removingTesterIds.has(t.id)}
                                  onClick={() => void handleGenerateTesterReset(t.id, false)}
                                  className="min-h-[44px] px-2.5 text-[0.78125rem] font-semibold text-[#146C4B] hover:bg-[#EEF6F1] rounded-lg disabled:opacity-50"
                                >
                                  {resetBusy ? 'Creating…' : 'Reset'}
                                </button>
                                <button
                                  type="button"
                                  disabled={removingTesterIds.has(t.id)}
                                  onClick={() => setConfirmRemoveTesterId(t.id)}
                                  className="min-h-[44px] px-2.5 text-[0.78125rem] font-semibold text-rose-600 hover:bg-rose-50 rounded-lg disabled:opacity-50"
                                >
                                  Remove
                                </button>
                              </div>
                            )}
                          </div>
                          {activeReset && (
                            <div className="rounded-xl bg-[#FAF9F6] border border-[#146C4B]/20 p-2.5 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                  <div className="text-[0.71875rem] font-semibold text-zinc-600">
                                    One-time reset code (valid {activeReset.expiresInMinutes} min)
                                  </div>
                                  <div className="font-mono text-[0.9375rem] font-bold tracking-[0.14em] text-[#146C4B]">
                                    {activeReset.code}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <button
                                    type="button"
                                    onClick={() => void copyTesterResetLink(t.id, activeReset.resetUrl)}
                                    className="min-h-[44px] px-3 rounded-lg bg-[#146C4B] hover:bg-[#0F553B] text-white text-[0.78125rem] font-semibold inline-flex items-center gap-1 transition"
                                  >
                                    <Copy className="w-3.5 h-3.5" />
                                    <span>{copiedResetId === t.id ? 'Copied!' : 'Copy link'}</span>
                                  </button>
                                  {canEmail && (
                                    <button
                                      type="button"
                                      disabled={resetBusy}
                                      onClick={() => void handleGenerateTesterReset(t.id, true)}
                                      className="min-h-[44px] px-3 rounded-lg bg-white hover:bg-[#EEF6F1] border border-black/[0.1] text-[#18181B] text-[0.78125rem] font-semibold disabled:opacity-50 transition"
                                    >
                                      {activeReset.emailSent ? 'Resend email' : 'Email link'}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setTesterResetInfo(null)}
                                    className="min-h-[44px] px-2 text-[0.78125rem] font-semibold text-zinc-600 hover:text-zinc-900 rounded-lg"
                                  >
                                    Done
                                  </button>
                                </div>
                              </div>
                              {activeReset.emailSent && (
                                <div className="text-[0.75rem] text-[#0F4D36] font-medium">
                                  Reset email sent to {activeReset.handle}.
                                </div>
                              )}
                              {!activeReset.emailSent && activeReset.emailError && (
                                <div className="text-[0.75rem] text-amber-800">
                                  Email couldn’t be sent automatically — share the copied link or code directly.
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          </section>
        )}

        {/* 6. Owner-Only Advanced Settings */}
        {isOwner && (
          <div className="pt-1 text-center">
            <button
              type="button"
              onClick={() =>
                setShowDevPanel((v) => {
                  if (v) {
                    setApiKey('');
                    setDevGSecret('');
                    setDevPSecret('');
                    setShowKeyForm('none');
                  }
                  return !v;
                })
              }
              className="min-h-[44px] px-4 inline-flex items-center gap-1 text-[0.84375rem] font-medium text-zinc-600 hover:text-zinc-900 transition"
            >
              <span>Advanced settings</span>
              <ChevronRight className={`w-4 h-4 transition-transform ${showDevPanel ? 'rotate-90' : ''}`} />
            </button>
          </div>
        )}

        {isOwner && showDevPanel && (
          <div ref={devPanelRef} className="rounded-[22px] bg-white border border-black/[0.06] p-4 space-y-4 text-[0.8125rem]">
            {onReplayOnboarding && (
              <div className="pb-3 border-b border-black/[0.06] flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-[#17171A] text-[0.875rem]">Welcome setup</div>
                  <div className="text-[0.8125rem] text-zinc-600">Walk through onboarding again</div>
                </div>
                <button
                  type="button"
                  onClick={onReplayOnboarding}
                  className="min-h-[44px] px-4 rounded-full bg-[#F5F4F0] hover:bg-[#EAE8E0] text-[#17171A] text-[0.84375rem] font-semibold transition"
                >
                  Replay
                </button>
              </div>
            )}

            <div className="space-y-2.5">
              <div className="font-semibold text-[#18181B]">Open-Source Model Server</div>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-full bg-[#F4F3EE]">
                <button
                  type="button"
                  onClick={() => {
                    setProvider('local_ollama');
                    if (!baseUrl.includes('11434')) setBaseUrl('http://127.0.0.1:11434/v1');
                  }}
                  className={`min-h-[44px] rounded-full text-[0.8125rem] font-semibold transition ${
                    provider === 'local_ollama' ? 'bg-white text-[#18181B] shadow-sm' : 'text-zinc-600'
                  }`}
                >
                  Local Ollama
                </button>
                <button
                  type="button"
                  onClick={() => setProvider('private_vpc')}
                  className={`min-h-[44px] rounded-full text-[0.8125rem] font-semibold transition inline-flex items-center justify-center gap-1 ${
                    provider === 'private_vpc' ? 'bg-white text-[#18181B] shadow-sm' : 'text-zinc-600'
                  }`}
                >
                  <Server className="w-3.5 h-3.5" />
                  Private Cloud
                </button>
              </div>

              {provider === 'private_vpc' && /api\.groq\.com/i.test(baseUrl) && (
                <div className="rounded-2xl bg-[#F2F7F4] border border-[#1D6F52]/15 px-3.5 py-3 space-y-1.5 text-[0.78125rem]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#174A38]">Active Groq multi-model routing</span>
                    <span className="px-2 py-0.5 rounded-full bg-white/80 text-[#1D6F52] text-[0.6875rem] font-semibold">
                      Auto-split
                    </span>
                  </div>
                  <div className="space-y-1 text-zinc-700">
                    <div className="flex items-center justify-between gap-2">
                      <span>Chat, reasoning &amp; search</span>
                      <span className="font-mono text-[0.71875rem] text-[#174A38]">openai/gpt-oss-120b</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span>Browser use (vision) &amp; self-checks</span>
                      <span className="font-mono text-[0.71875rem] text-[#174A38]">qwen/qwen3.8-27b</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span>Background memory &amp; compaction</span>
                      <span className="font-mono text-[0.71875rem] text-[#174A38]">openai/gpt-oss-20b</span>
                    </div>
                  </div>
                </div>
              )}

              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="w-full px-3.5 py-2.5 text-[1rem] sm:text-[0.8125rem] font-mono rounded-xl bg-[#F5F4F0] outline-none"
              />

              {provider === 'private_vpc' && /api\.groq\.com/i.test(baseUrl) && (
                <div className="text-[0.71875rem] text-zinc-500 px-1">
                  Default / fallback model (Groq automatically splits the 3 roles above)
                </div>
              )}

              {modelChoices.length > 0 ? (
                <select
                  value={modelChoices.includes(model) ? model : modelChoices[0]}
                  onChange={(e) => setModel(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-[1rem] sm:text-[0.8125rem] font-mono rounded-xl bg-[#F5F4F0] outline-none"
                >
                  {modelChoices.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-[1rem] sm:text-[0.8125rem] font-mono rounded-xl bg-[#F5F4F0] outline-none"
                />
              )}

              {provider === 'private_vpc' && (
                <div className="flex items-center rounded-xl bg-[#F5F4F0] pr-1">
                  <input
                    type={showApiKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={config.hasApiKey ? config.apiKey : 'Optional Bearer token'}
                    aria-label="Private model API key"
                    className="flex-1 min-w-0 px-3.5 py-2.5 text-[1rem] sm:text-[0.8125rem] font-mono bg-transparent outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiKey((v) => !v)}
                    className="shrink-0 min-h-[44px] px-2.5 rounded-lg text-[0.78125rem] font-semibold text-zinc-700 hover:bg-black/[0.05] transition"
                    aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                  >
                    {showApiKey ? 'Hide' : 'Show'}
                  </button>
                </div>
              )}

              <div className="space-y-1.5 pt-1">
                {[
                  { label: 'Pause before paying', checked: requireApproval, set: setRequireApproval },
                  { label: 'Scrub PII before model', checked: redactPii, set: setRedactPii },
                  { label: 'Domain-pin saved info', checked: strictPinning, set: setStrictPinning },
                ].map((row) => (
                  <label key={row.label} className="flex items-center justify-between cursor-pointer min-h-[44px]">
                    <span className="text-zinc-600">{row.label}</span>
                    <input
                      type="checkbox"
                      checked={row.checked}
                      onChange={(e) => row.set(e.target.checked)}
                      className="h-4 w-4 accent-[#1D6F52]"
                    />
                  </label>
                ))}
              </div>

              {testResult && (
                <div
                  className={`flex items-center gap-2 px-3 py-2 rounded-xl text-[0.78125rem] ${
                    testResult.ok ? 'bg-[#F2F7F4] text-[#174A38]' : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {testResult.ok ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{testResult.message}</span>
                </div>
              )}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleTestConfig}
                  className="flex-1 min-h-[44px] rounded-full bg-[#F5F4F0] text-[0.84375rem] font-semibold text-zinc-700"
                >
                  Test
                </button>
                <button
                  type="button"
                  onClick={handleSaveConfig}
                  disabled={saving}
                  className="flex-1 min-h-[44px] rounded-full bg-[#18181B] text-white text-[0.84375rem] font-semibold"
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>

            <div className="pt-3 border-t border-black/[0.06] space-y-2">
              <div className="font-semibold text-[#18181B]">Live Haven Backend URL</div>
              <div className="flex gap-2">
                <input
                  type="url"
                  value={remoteBackendUrl}
                  onChange={(e) => setRemoteBackendUrl(e.target.value)}
                  placeholder="Same device (default) or https://…"
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#F5F4F0] border border-black/[0.08] text-[1rem] sm:text-[0.78125rem] font-mono outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    setApiBase(remoteBackendUrl);
                    window.location.reload();
                  }}
                  className="min-h-[44px] px-3.5 rounded-lg bg-[#18181B] hover:bg-[#146C4B] text-white text-[0.8125rem] font-semibold shrink-0"
                >
                  Apply
                </button>
              </div>
            </div>

            <div className="pt-3 border-t border-black/[0.06] space-y-2">
              <div className="font-semibold text-[#18181B]">App-Owner OAuth &amp; Plaid Keys</div>
              <div className="flex items-center justify-between text-zinc-600">
                <span>Google OAuth (1-tap sign-in)</span>
                <button
                  type="button"
                  onClick={() => {
                    setKeyStatusMsg(null);
                    setDevGSecret('');
                    setDevPSecret('');
                    setShowDevGSecret(false);
                    setShowDevPSecret(false);
                    setShowKeyForm((v) => (v === 'google' ? 'none' : 'google'));
                  }}
                  className="min-h-[44px] px-3 rounded-full bg-[#EEF6F1] text-[#146C4B] font-semibold hover:bg-[#DFEFE5]"
                >
                  {integrations.googleConfigured ? 'Active · Edit' : 'Configure'}
                </button>
              </div>
              <div className="flex items-center justify-between text-zinc-600">
                <span>Plaid Link ({integrations.plaidEnv})</span>
                <button
                  type="button"
                  onClick={() => {
                    setKeyStatusMsg(null);
                    setDevGSecret('');
                    setDevPSecret('');
                    setShowDevGSecret(false);
                    setShowDevPSecret(false);
                    setShowKeyForm((v) => (v === 'plaid' ? 'none' : 'plaid'));
                  }}
                  className="min-h-[44px] px-3 rounded-full bg-[#EEF6F1] text-[#146C4B] font-semibold hover:bg-[#DFEFE5]"
                >
                  {integrations.plaidConfigured ? 'Active · Edit' : 'Configure'}
                </button>
              </div>

              {keyStatusMsg && (
                <div
                  className={`rounded-xl px-3 py-2 text-[0.78125rem] font-medium ${
                    keyStatusMsg.ok ? 'bg-[#EEF6F1] text-[#0F4D36]' : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {keyStatusMsg.text}
                </div>
              )}

              {showKeyForm === 'google' && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (savingKeys) return;
                    setSavingKeys(true);
                    try {
                      const res = await authedFetch<{ integrations?: IntegrationReadiness }>(
                        '/api/integrations/configure',
                        {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            googleClientId: devGClientId.trim(),
                            googleClientSecret: devGSecret.trim(),
                          }),
                        },
                        'Could not save Google OAuth keys.'
                      );
                      if (res.stale) return;
                      if (res.ok && res.data.integrations) {
                        onIntegrationsUpdated?.(res.data.integrations);
                        setDevGClientId('');
                        setDevGSecret('');
                        setShowDevGSecret(false);
                        setShowKeyForm('none');
                        setKeyStatusMsg({ ok: true, text: 'Saved! 1-tap Continue with Google is now live.' });
                      } else {
                        setKeyStatusMsg({ ok: false, text: res.error || 'Could not save Google OAuth keys.' });
                      }
                    } finally {
                      setSavingKeys(false);
                    }
                  }}
                  className="rounded-xl bg-[#F5F4F0] p-3 space-y-2"
                >
                  <div className="text-[0.71875rem] text-zinc-600">
                    Redirect URI:{' '}
                    <code className="font-mono text-[#18181B]">
                      {integrations.googleRedirectUri || 'http://localhost:4310/api/oauth/google/callback'}
                    </code>
                  </div>
                  <input
                    type="text"
                    required
                    value={devGClientId}
                    onChange={(e) => setDevGClientId(e.target.value)}
                    placeholder="Google OAuth Client ID"
                    className="w-full px-3 py-2 rounded-lg bg-white border border-black/[0.1] text-[1rem] sm:text-[0.8125rem] outline-none"
                  />
                  <div className="flex items-center rounded-lg bg-white border border-black/[0.1] pr-1">
                    <input
                      type={showDevGSecret ? 'text' : 'password'}
                      required
                      value={devGSecret}
                      onChange={(e) => setDevGSecret(e.target.value)}
                      placeholder="Google OAuth Client Secret"
                      aria-label="Google OAuth Client Secret"
                      className="flex-1 min-w-0 px-3 py-2 bg-transparent text-[1rem] sm:text-[0.8125rem] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowDevGSecret((v) => !v)}
                      className="shrink-0 min-h-[44px] px-2.5 rounded-lg text-[0.78125rem] font-semibold text-zinc-700 hover:bg-black/[0.05] transition"
                      aria-label={showDevGSecret ? 'Hide Google secret' : 'Show Google secret'}
                    >
                      {showDevGSecret ? 'Hide' : 'Show'}
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={savingKeys}
                    className="w-full min-h-[44px] py-2 rounded-full bg-[#146C4B] disabled:opacity-50 text-white text-[0.84375rem] font-semibold"
                  >
                    {savingKeys ? 'Saving…' : 'Save Google OAuth Keys'}
                  </button>
                </form>
              )}

              {showKeyForm === 'plaid' && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (savingKeys) return;
                    setSavingKeys(true);
                    try {
                      const res = await authedFetch<{ integrations?: IntegrationReadiness }>(
                        '/api/integrations/configure',
                        {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            plaidClientId: devPClientId.trim(),
                            plaidSecret: devPSecret.trim(),
                            plaidEnv: devPEnv,
                          }),
                        },
                        'Could not save Plaid keys.'
                      );
                      if (res.stale) return;
                      if (res.ok && res.data.integrations) {
                        onIntegrationsUpdated?.(res.data.integrations);
                        setDevPClientId('');
                        setDevPSecret('');
                        setShowDevPSecret(false);
                        setShowKeyForm('none');
                        setKeyStatusMsg({ ok: true, text: 'Saved! Plaid Link is now active.' });
                      } else {
                        setKeyStatusMsg({ ok: false, text: res.error || 'Could not save Plaid keys.' });
                      }
                    } finally {
                      setSavingKeys(false);
                    }
                  }}
                  className="rounded-xl bg-[#F5F4F0] p-3 space-y-2"
                >
                  <div className="grid grid-cols-2 gap-1 p-0.5 rounded-full bg-white">
                    {(['sandbox', 'production'] as const).map((env) => (
                      <button
                        key={env}
                        type="button"
                        onClick={() => setDevPEnv(env)}
                        className={`min-h-[44px] py-1 rounded-full text-[0.8125rem] font-semibold capitalize ${
                          devPEnv === env ? 'bg-[#18181B] text-white' : 'text-zinc-600'
                        }`}
                      >
                        {env}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    required
                    value={devPClientId}
                    onChange={(e) => setDevPClientId(e.target.value)}
                    placeholder="Plaid Client ID"
                    className="w-full px-3 py-2 rounded-lg bg-white border border-black/[0.1] text-[1rem] sm:text-[0.8125rem] outline-none"
                  />
                  <div className="flex items-center rounded-lg bg-white border border-black/[0.1] pr-1">
                    <input
                      type={showDevPSecret ? 'text' : 'password'}
                      required
                      value={devPSecret}
                      onChange={(e) => setDevPSecret(e.target.value)}
                      placeholder={`Plaid ${devPEnv} Secret`}
                      aria-label={`Plaid ${devPEnv} Secret`}
                      className="flex-1 min-w-0 px-3 py-2 bg-transparent text-[1rem] sm:text-[0.8125rem] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowDevPSecret((v) => !v)}
                      className="shrink-0 min-h-[44px] px-2.5 rounded-lg text-[0.78125rem] font-semibold text-zinc-700 hover:bg-black/[0.05] transition"
                      aria-label={showDevPSecret ? 'Hide Plaid secret' : 'Show Plaid secret'}
                    >
                      {showDevPSecret ? 'Hide' : 'Show'}
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={savingKeys}
                    className="w-full min-h-[44px] py-2 rounded-full bg-[#146C4B] disabled:opacity-50 text-white text-[0.84375rem] font-semibold"
                  >
                    {savingKeys ? 'Saving…' : 'Save Plaid Keys'}
                  </button>
                </form>
              )}
            </div>

            <div className="pt-3 border-t border-black/[0.06] space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-[#18181B]">
                <Clock className="w-3.5 h-3.5 text-zinc-400" />
                <span>Technical Audit Log ({audit.length})</span>
              </div>
              <div className="max-h-40 overflow-y-auto space-y-1.5">
                {audit.slice(0, 10).map((item) => (
                  <div key={item.id} className="text-[0.71875rem] text-zinc-600">
                    <strong className="text-zinc-800">{item.summary}</strong>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
