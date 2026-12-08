import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Lock,
  Check,
  CheckCircle2,
  AlertCircle,
  Plus,
  Trash2,
  KeyRound,
  ChevronRight,
  Bell,
  Smartphone,
  Server,
  Clock,
  Copy,
  Download,
  Upload,
  ShieldCheck,
  Users,
  LogOut,
  MessageSquarePlus,
  RefreshCw,
  Bug,
  Sparkles,
  MessageSquare,
  BookOpen,
} from 'lucide-react';
import type {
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
import { HavenAvatar } from './HavenAvatar';
import { ConnectorIcon } from './MessageCards';
import { countSavedBanksInVault, type RealConnectMode } from './RealConnectModal';
import { apiFetch, getApiBase, setApiBase } from '../lib/api';

export type PrivacyDrawerTab = 'story' | 'apps' | 'saved';

interface PrivacyDrawerProps {
  open: boolean;
  initialTab?: PrivacyDrawerTab;
  profile: UserProfile;
  account?: WorkspaceAccountSummary | null;
  inviteCode?: string;
  testers?: WorkspaceAccountSummary[];
  onTestersUpdated?: (testers: WorkspaceAccountSummary[]) => void;
  feedbackItems?: FeedbackItem[];
  onFeedbackUpdated?: (items: FeedbackItem[]) => void;
  onSignOut?: () => void;
  onClose: () => void;
  config: EngineConfigClient;
  vault: VaultEntryMeta[];
  audit: PrivacyAuditEntry[];
  connectors: ConnectorsSnapshot;
  integrations: IntegrationReadiness;
  accessPin?: string;
  onAccessPinChanged?: (pin: string) => void;
  onIntegrationsUpdated?: (info: IntegrationReadiness) => void;
  notificationsEnabled: boolean;
  onEnableNotifications: () => Promise<void>;
  onSendTestNotification: () => Promise<void>;
  vm: VMState;
  onToggleConnector: (id: ConnectorId, enabled: boolean) => Promise<void>;
  onOpenRealConnect: (mode: RealConnectMode) => void;
  onBackupRestored: (data: {
    profile: UserProfile;
    memory: MemoryItem[];
    brain?: BrainSnapshot;
    ideas?: import('../types').HavenIdea[];
    vault: VaultEntryMeta[];
    connectors: ConnectorsSnapshot;
    messages?: ChatMessage[];
  }) => void;
  onSaveConfig: (patch: Partial<EngineConfigClient>) => Promise<void>;
  onTestConfig: (patch: Partial<EngineConfigClient>) => Promise<{
    ok: boolean;
    message: string;
    models?: string[];
  }>;
  onAddVaultEntry: (entry: {
    label: string;
    vaultRef: string;
    pinnedDomains: string[];
    fields: Record<string, string>;
  }) => Promise<void>;
  onDeleteVaultEntry: (id: string) => Promise<void>;
  onShredVm: () => Promise<void>;
  onReplayOnboarding?: () => void;
  onOpenBrainInspector?: (initialPath?: string) => void;
}

function formatFieldLabel(key: string): string {
  const known: Record<string, string> = {
    fullName: 'Full Name',
    licensePlate: 'License Plate',
    email: 'Email',
    username: 'Username',
    password: 'Password',
    phone: 'Phone',
    address: 'Address',
  };
  if (known[key]) return known[key];
  return key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

export const PrivacyDrawer: React.FC<PrivacyDrawerProps> = ({
  open,
  initialTab = 'story',
  profile,
  account = null,
  inviteCode = '',
  testers = [],
  onTestersUpdated,
  feedbackItems = [],
  onFeedbackUpdated,
  onSignOut,
  onClose,
  config,
  vault,
  audit,
  connectors,
  integrations,
  accessPin = '',
  onAccessPinChanged,
  onIntegrationsUpdated,
  notificationsEnabled,
  onEnableNotifications,
  onSendTestNotification,
  vm,
  onToggleConnector,
  onOpenRealConnect,
  onBackupRestored,
  onSaveConfig,
  onTestConfig,
  onAddVaultEntry,
  onDeleteVaultEntry,
  onShredVm,
  onReplayOnboarding,
  onOpenBrainInspector,
}) => {
  const [tab, setTab] = useState<PrivacyDrawerTab>(initialTab);
  const [showPhoneSteps, setShowPhoneSteps] = useState(false);
  const [showDevPanel, setShowDevPanel] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [newPinInput, setNewPinInput] = useState('');
  const [pinSavedMsg, setPinSavedMsg] = useState<string | null>(null);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackBusyId, setFeedbackBusyId] = useState<string | null>(null);
  const [feedbackErr, setFeedbackErr] = useState<string | null>(null);
  const devPanelRef = useRef<HTMLDivElement>(null);
  const isOwner = !account || account.role === 'owner';
  const accountEmailDisplay = account?.handle || '';
  const unreadFeedbackCount = feedbackItems.filter((f) => f.status === 'new').length;

  useEffect(() => {
    if (!open || !isOwner || !onFeedbackUpdated) return;
    let cancelled = false;
    setFeedbackLoading(true);
    setFeedbackErr(null);
    apiFetch('/api/admin/feedback')
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) {
          if (!cancelled) setFeedbackErr(d.error || 'Could not load feedback right now.');
          return;
        }
        if (!cancelled && Array.isArray(d?.items)) {
          onFeedbackUpdated(d.items);
        }
      })
      .catch(() => {
        if (!cancelled) setFeedbackErr('Could not refresh feedback right now.');
      })
      .finally(() => {
        if (!cancelled) setFeedbackLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, isOwner, onFeedbackUpdated]);

  useEffect(() => {
    if (showDevPanel) {
      window.setTimeout(() => {
        devPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 60);
    }
  }, [showDevPanel]);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  // Buried Developer settings
  const [provider, setProvider] = useState<OpenSourceProvider>(config.provider);
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [model, setModel] = useState(config.model);
  const [apiKey, setApiKey] = useState('');
  const [detectedModels, setDetectedModels] = useState<string[]>(config.availableModels || []);
  const [redactPii, setRedactPii] = useState(config.redactPiiBeforeModel);
  const [strictPinning, setStrictPinning] = useState(config.strictDomainPinning);
  const [requireApproval, setRequireApproval] = useState(config.requireApprovalForPayments);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);

  // Optional App-Owner OAuth / Plaid Keys & Remote Server URL
  const [showKeyForm, setShowKeyForm] = useState<'none' | 'google' | 'plaid'>('none');
  const [remoteBackendUrl, setRemoteBackendUrl] = useState(() => getApiBase());
  const [devGClientId, setDevGClientId] = useState('');
  const [devGSecret, setDevGSecret] = useState('');
  const [devPClientId, setDevPClientId] = useState('');
  const [devPSecret, setDevPSecret] = useState('');
  const [devPEnv, setDevPEnv] = useState<'sandbox' | 'production'>('sandbox');
  const [keyStatusMsg, setKeyStatusMsg] = useState<string | null>(null);

  // Add Saved Info form
  const [showAddVault, setShowAddVault] = useState(false);
  const [confirmDeleteVaultId, setConfirmDeleteVaultId] = useState<string | null>(null);
  const [vLabel, setVLabel] = useState('');
  const [vDomains, setVDomains] = useState('');
  const [vFieldKey, setVFieldKey] = useState('email');
  const [vFieldVal, setVFieldVal] = useState('');

  // Device portability (encrypted Recovery Backup & Restore)
  const [backupMode, setBackupMode] = useState<'none' | 'export' | 'restore'>('none');
  const [backupPhrase, setBackupPhrase] = useState('');
  const [restoreJson, setRestoreJson] = useState('');
  const [restoreFileName, setRestoreFileName] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupFeedback, setBackupFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const backupFileRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const vmIsLive = vm.status !== 'sleeping' && vm.status !== 'shredding';
  const savedBankCount = countSavedBanksInVault(vault).length;
  const connectedCount =
    connectors.connectors.filter((c) => c.connected && c.id !== 'plaid').length +
    (savedBankCount > 0 || connectors.connectors.some((c) => c.id === 'plaid' && c.connected) ? 1 : 0);

  const handleExportBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupFeedback(null);
    try {
      const res = await apiFetch('/api/backup/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: backupPhrase.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBackupFeedback({ ok: false, text: data.error || 'Could not create backup.' });
        return;
      }
      const blob = new Blob([data.backupJson], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename || 'haven-recovery-backup.haven';
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Delay revoke so iOS Safari / PWA download handler finishes reading the blob cleanly!
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      setBackupPhrase('');
      setBackupFeedback({
        ok: true,
        text: `Downloaded ${data.filename}. Keep this file and your secret phrase safe — use them anytime you get a new phone or computer.`,
      });
    } catch {
      setBackupFeedback({ ok: false, text: 'Could not export backup right now.' });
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
      const res = await apiFetch('/api/backup/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: backupPhrase.trim(), backupJson: restoreJson }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBackupFeedback({ ok: false, text: data.error || 'Could not restore backup.' });
        return;
      }
      onBackupRestored({
        profile: data.profile,
        memory: data.memory || [],
        brain: data.brain,
        ideas: Array.isArray(data.ideas) ? data.ideas : [],
        vault: data.vault || [],
        connectors: data.connectors || { connectors: [], nudgedKeys: [] },
        messages: Array.isArray(data.messages) ? data.messages : undefined,
      });
      setBackupPhrase('');
      setRestoreJson('');
      setRestoreFileName('');
      setBackupFeedback({
        ok: true,
        text: 'Restored! Your profile, memories, connected feeds, and saved logins are all back on this device.',
      });
    } catch {
      setBackupFeedback({ ok: false, text: 'Could not restore backup right now.' });
    } finally {
      setBackupBusy(false);
    }
  };
  const modelChoices = detectedModels.length ? detectedModels : config.availableModels || [];
  const basePhoneUrl =
    typeof window !== 'undefined' && window.location.hostname.endsWith('github.io')
      ? `${window.location.origin}${window.location.pathname}`
      : integrations.publicUrl || integrations.lanUrls[0] || window.location.origin;
  const phoneUrl = basePhoneUrl;
  const friendInviteUrl = basePhoneUrl;

  const copyPhoneUrl = async () => {
    try {
      await navigator.clipboard.writeText(phoneUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // ignore
    }
  };

  const copyFriendInviteUrl = async () => {
    if (!friendInviteUrl) return;
    try {
      await navigator.clipboard.writeText(friendInviteUrl);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleRemoveTester = async (id: string) => {
    try {
      const res = await apiFetch(`/api/admin/testers/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.testers)) {
        onTestersUpdated?.(data.testers);
      }
    } catch {
      // ignore
    }
  };

  const handleRefreshFeedback = async () => {
    if (feedbackLoading) return;
    setFeedbackLoading(true);
    setFeedbackErr(null);
    try {
      const res = await apiFetch('/api/admin/feedback');
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.items)) {
        onFeedbackUpdated?.(data.items);
      } else {
        setFeedbackErr(data.error || 'Could not load feedback.');
      }
    } catch {
      setFeedbackErr('Could not reach Haven right now.');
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
      const res = await apiFetch(`/api/admin/feedback/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.items)) {
        onFeedbackUpdated?.(data.items);
      } else {
        setFeedbackErr(data.error || 'Could not update feedback status.');
      }
    } catch {
      setFeedbackErr('Could not reach Haven right now.');
    } finally {
      setFeedbackBusyId(null);
    }
  };

  const handleDeleteFeedback = async (id: string) => {
    if (feedbackBusyId) return;
    setFeedbackBusyId(id);
    setFeedbackErr(null);
    try {
      const res = await apiFetch(`/api/admin/feedback/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.items)) {
        onFeedbackUpdated?.(data.items);
      } else {
        setFeedbackErr(data.error || 'Could not delete feedback.');
      }
    } catch {
      setFeedbackErr('Could not reach Haven right now.');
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

  const handleSave = async () => {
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
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTestResult(null);
    const res = await onTestConfig({
      provider,
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
    });
    if (res.models?.length) setDetectedModels(res.models);
    setTestResult(res);
  };

  const handleCreateVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vLabel.trim() || !vFieldVal.trim()) return;
    const slug = vLabel
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_');
    await onAddVaultEntry({
      label: vLabel.trim(),
      vaultRef: `vault://${slug}`,
      pinnedDomains: vDomains
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      fields: { [vFieldKey.trim() || 'info']: vFieldVal.trim() },
    });
    setVLabel('');
    setVDomains('');
    setVFieldVal('');
    setShowAddVault(false);
  };

  const tabs: Array<{ id: PrivacyDrawerTab; label: string }> = [
    { id: 'story', label: 'How it works' },
    { id: 'apps', label: connectedCount ? `Apps (${connectedCount})` : 'Apps' },
    { id: 'saved', label: 'Saved Info' },
  ];

  const assistantName = profile.assistantName || 'Haven';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#111213]/40 backdrop-blur-[4px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-sheet w-full max-w-[460px] bg-[#F5F4F0] h-full shadow-[0_24px_90px_rgba(0,0,0,0.28)] border-l border-black/[0.06] flex flex-col pt-[env(safe-area-inset-top)]">
        {/* Clean Header */}
        <div className="px-5 sm:px-6 pt-4 pb-3.5 bg-[#F5F4F0] shrink-0">
          <div className="flex items-center justify-between mb-3.5">
            <div className="flex items-center gap-2.5">
              <HavenAvatar
                size="sm"
                styleVariant={profile.avatarStyle}
                mood={vmIsLive ? 'thinking' : 'idle'}
              />
              <span className="text-[16px] font-semibold tracking-[-0.015em] text-[#18181B]">
                {assistantName}
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="h-11 w-11 rounded-full bg-black/[0.07] hover:bg-black/[0.12] text-[#18181B] flex items-center justify-center transition"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-3 p-1 rounded-full bg-black/[0.07]">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`min-h-[44px] px-2 rounded-full text-[13.5px] font-semibold transition ${
                  tab === t.id
                    ? 'bg-white text-[#18181B] shadow-[0_1px_4px_rgba(0,0,0,0.08)]'
                    : 'text-zinc-700 hover:text-zinc-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-4">
          {tab === 'story' && (
            <>
              {/* 1. APPLE-KEYNOTE OBSIDIAN HERO CARD */}
              <div className="relative rounded-[28px] bg-[#141615] text-[#F7F6F1] p-6 overflow-hidden shadow-[0_20px_50px_-18px_rgba(20,22,21,0.55)]">
                {/* Luminous radial ambient aura */}
                <div
                  className="pointer-events-none absolute -top-14 -right-12 h-48 w-48 rounded-full opacity-45 blur-3xl"
                  style={{
                    background:
                      'radial-gradient(circle, rgba(140,210,175,0.65) 0%, rgba(29,111,82,0.12) 60%, transparent 100%)',
                  }}
                />
                {/* Bespoke minimalist glowing doorway emblem */}
                <div className="relative mb-5">
                  <svg width="46" height="46" viewBox="0 0 46 46" fill="none" aria-hidden="true">
                    <rect
                      x="0.75"
                      y="0.75"
                      width="44.5"
                      height="44.5"
                      rx="14"
                      fill="white"
                      fillOpacity="0.06"
                      stroke="white"
                      strokeOpacity="0.14"
                      strokeWidth="1.5"
                    />
                    <path
                      d="M16 32V22.5C16 18.634 19.134 15.5 23 15.5C26.866 15.5 30 18.634 30 22.5V32"
                      stroke="#F7F6F1"
                      strokeWidth="2.3"
                      strokeLinecap="round"
                    />
                    <circle cx="23" cy="23.5" r="2.4" fill="#8CD2AF" />
                  </svg>
                </div>

                <h3 className="relative font-display font-bold text-[28px] sm:text-[30px] leading-[1.12] tracking-[-0.03em] text-white">
                  What happens in {assistantName} stays with you.
                </h3>
                <p className="relative text-[15px] text-white/85 leading-relaxed mt-3">
                  No ads. No tracking. Your passwords, chats, and connected accounts stay encrypted and isolated from everyone else.
                </p>
              </div>

              {/* 2. VISUAL STORY CARD A — Disappearing Private Room */}
              <div className="rounded-[26px] bg-white border border-black/[0.05] p-5 space-y-4 shadow-[0_4px_20px_-8px_rgba(24,24,27,0.06)]">
                {/* Bespoke Visual Diorama */}
                <div className="rounded-[18px] bg-[#F5F4F0] p-4 flex items-center justify-between gap-3">
                  <div className="flex-1 rounded-xl bg-white border border-black/[0.06] p-2.5 shadow-sm">
                    <div className="flex items-center gap-1 mb-1.5">
                      <span className="h-1.5 w-1.5 rounded-full bg-zinc-300" />
                      <span className="h-1.5 w-1.5 rounded-full bg-zinc-300" />
                      <span className="ml-1 text-[9.5px] text-zinc-400 font-medium">flysfo.com</span>
                    </div>
                    <div className="h-2 w-3/4 rounded-full bg-zinc-200 mb-1.5" />
                    <div className="h-2 w-1/2 rounded-full bg-[#1D6F52]/25" />
                  </div>

                  <div className="text-zinc-300 text-xs font-medium shrink-0">&rarr;</div>

                  <div className="flex-1 rounded-xl border border-dashed border-[#1D6F52]/35 bg-[#F2F7F4]/70 p-2.5 text-center">
                    <div className="mx-auto h-6 w-6 rounded-full bg-white text-[#1D6F52] flex items-center justify-center shadow-sm mb-1">
                      <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                    </div>
                    <div className="text-[10.5px] font-medium text-[#174A38]">
                      Wiped spotless
                    </div>
                  </div>
                </div>

                <div>
                  <h4 className="text-[16px] font-semibold tracking-[-0.015em] text-[#18181B]">
                    A fresh room every time.
                  </h4>
                  <p className="text-[13.5px] text-zinc-500 leading-relaxed mt-1">
                    When Haven handles a website for you, it opens a clean private browser just for that errand — then sweeps everything away when it’s done.
                  </p>
                </div>
              </div>

              {/* 3. VISUAL STORY CARD B — Keys Never Leave Your Pocket */}
              <div className="rounded-[26px] bg-white border border-black/[0.05] p-5 space-y-4 shadow-[0_4px_20px_-8px_rgba(24,24,27,0.06)]">
                <div className="rounded-[18px] bg-[#F5F4F0] p-4 flex items-center justify-between gap-2.5">
                  <div className="rounded-xl bg-[#18181B] text-white px-3 py-2 flex items-center gap-2 shadow-sm">
                    <Lock className="w-3.5 h-3.5 text-[#8CD2AF]" />
                    <div>
                      <div className="text-[9.5px] text-white/60 leading-none">Encrypted vault</div>
                      <div className="text-[11px] font-mono tracking-wider mt-0.5">•••• 4242</div>
                    </div>
                  </div>

                  <div className="flex-1 border-t border-dashed border-[#1D6F52]/40 relative">
                    <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full bg-white text-[9.5px] font-medium text-[#1D6F52] border border-black/[0.05]">
                      Sealed
                    </span>
                  </div>

                  <div className="rounded-xl bg-white border border-black/[0.06] px-3 py-2 text-right shadow-sm">
                    <div className="text-[9.5px] text-zinc-400 leading-none">Only goes to</div>
                    <div className="text-[11px] font-semibold text-[#18181B] mt-0.5">Sites you pick</div>
                  </div>
                </div>

                <div>
                  <h4 className="text-[16px] font-semibold tracking-[-0.015em] text-[#18181B]">
                    Your keys stay in your pocket.
                  </h4>
                  <p className="text-[13.5px] text-zinc-500 leading-relaxed mt-1">
                    Your saved passwords and cards stay locked in your encrypted vault. Haven fills forms directly without exposing your login details to the AI.
                  </p>
                </div>
              </div>

              {/* 4. VISUAL STORY CARD C — Never Without Your Nod */}
              <div className="rounded-[26px] bg-white border border-black/[0.05] p-5 space-y-4 shadow-[0_4px_20px_-8px_rgba(24,24,27,0.06)]">
                <div className="rounded-[18px] bg-[#F5F4F0] p-4 flex items-center justify-center">
                  <div className="w-full max-w-[260px] rounded-2xl bg-white border border-black/[0.07] p-3 shadow-sm space-y-2.5">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="font-semibold text-[#18181B]">Airport Parking</span>
                      <span className="font-semibold tabular-nums text-[#18181B]">$78.50</span>
                    </div>
                    <div className="w-full py-1.5 rounded-full bg-[#18181B] text-white text-[11.5px] font-medium flex items-center justify-center gap-1.5">
                      <Check className="w-3 h-3 text-[#8CD2AF]" />
                      <span>Waiting for your nod</span>
                    </div>
                  </div>
                </div>

                <div>
                  <h4 className="text-[16px] font-semibold tracking-[-0.015em] text-[#18181B]">
                    Nothing happens without your okay.
                  </h4>
                  <p className="text-[13.5px] text-zinc-500 leading-relaxed mt-1">
                    Before a single dollar is spent or anything is submitted, Haven pauses right in your chat — or lets you step onto the screen yourself.
                  </p>
                </div>
              </div>

              {/* 5. VISUAL STORY CARD D — On Your iPhone & Push Notifications */}
              <div className="rounded-[26px] bg-white border border-black/[0.05] p-5 space-y-4 shadow-[0_4px_20px_-8px_rgba(24,24,27,0.06)]">
                {/* Miniature iPhone Lock Screen Notification Mockup */}
                <div className="rounded-[18px] bg-gradient-to-br from-[#232725] to-[#151716] p-4 text-white">
                  <div className="rounded-2xl bg-white/12 backdrop-blur-md border border-white/15 p-3 flex items-start gap-2.5">
                    <HavenAvatar size="xs" styleVariant={profile.avatarStyle} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-white">{assistantName}</span>
                        <span className="text-white/50">now</span>
                      </div>
                      <p className="text-[11.5px] text-white/85 leading-snug mt-0.5">
                        Reminder: Call Dr. Patel today at 2:00 PM
                      </p>
                    </div>
                  </div>
                </div>

                <div>
                  <h4 className="text-[16px] font-semibold tracking-[-0.015em] text-[#18181B]">
                    Gentle nudges on your phone.
                  </h4>
                  <p className="text-[13.5px] text-zinc-500 leading-relaxed mt-1">
                    Get a quiet notification for your real calendar events, reminders you set, or when {assistantName} finishes an errand.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      notificationsEnabled ? void onSendTestNotification() : void onEnableNotifications()
                    }
                    className={`min-h-[46px] px-3 rounded-full text-[13.5px] font-semibold whitespace-nowrap inline-flex items-center justify-center gap-1.5 transition ${
                      notificationsEnabled
                        ? 'bg-[#EEF6F1] text-[#174A38] hover:bg-[#DFEFE5]'
                        : 'bg-[#18181B] text-white hover:bg-[#1D6F52]'
                    }`}
                  >
                    <Bell className="w-4 h-4 shrink-0" />
                    <span>{notificationsEnabled ? 'Test alert' : 'Turn on alerts'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowPhoneSteps((v) => !v)}
                    className="min-h-[46px] px-3 rounded-full bg-[#F4F3EE] hover:bg-[#E8E6DE] text-[#18181B] text-[13.5px] font-semibold whitespace-nowrap inline-flex items-center justify-center gap-1.5 transition"
                  >
                    <Smartphone className="w-4 h-4 shrink-0" />
                    <span>On iPhone</span>
                  </button>
                </div>

                {showPhoneSteps && (
                  <div className="rounded-2xl bg-[#F5F4F0] p-4 space-y-2.5 text-[12.5px] text-zinc-600">
                    <div className="font-semibold text-[#18181B]">Add Haven to your iPhone Home Screen</div>
                    <ol className="space-y-1.5 list-decimal list-inside leading-relaxed">
                      <li>
                        {basePhoneUrl.startsWith('https://')
                          ? 'Open this link in Safari on your iPhone (works on Wi-Fi or cellular):'
                          : 'Open this link in Safari on your iPhone (same Wi-Fi):'}
                      </li>
                    </ol>
                    <div className="flex items-center gap-2 bg-white rounded-xl border border-black/[0.07] pl-3 pr-1.5 py-1">
                      <span className="font-mono text-[12px] text-[#18181B] truncate flex-1">
                        {phoneUrl}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyPhoneUrl()}
                        className="shrink-0 min-h-[44px] px-3 rounded-lg bg-[#F5F4F0] hover:bg-[#EAE8E0] inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#146C4B]"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {copiedUrl ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    {(isOwner ? Boolean(accessPin) : Boolean(account)) && (
                      <div className="rounded-xl bg-white border border-black/[0.07] p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold text-[#18181B] truncate">
                            {isOwner ? 'Your private passcode' : `Passcode for ${accountEmailDisplay}`}
                          </span>
                          {isOwner && accessPin && (
                            <span className="font-mono text-[15px] font-bold tracking-[0.14em] text-[#146C4B]">
                              {accessPin}
                            </span>
                          )}
                        </div>
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            const clean = newPinInput.trim();
                            if (clean.length < 6) return;
                            setPinSavedMsg(null);
                            try {
                              const res = await apiFetch('/api/auth/pin', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ newPin: clean }),
                              });
                              const d = await res.json().catch(() => ({}));
                              if (res.ok) {
                                onAccessPinChanged?.(clean);
                                setNewPinInput('');
                                setPinSavedMsg('Passcode updated!');
                              } else {
                                setPinSavedMsg(d.error || 'Could not update passcode.');
                              }
                            } catch {
                              setPinSavedMsg('Could not reach Haven right now — try again.');
                            }
                          }}
                          className="flex gap-2"
                        >
                          <input
                            type="text"
                            minLength={6}
                            maxLength={32}
                            value={newPinInput}
                            onChange={(e) => setNewPinInput(e.target.value)}
                            placeholder="Change passcode (6+ characters)"
                            className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#F5F4F0] text-[16px] sm:text-[13px] outline-none"
                          />
                          <button
                            type="submit"
                            disabled={newPinInput.trim().length < 6}
                            className="min-h-[44px] px-3.5 rounded-lg bg-[#18181B] hover:bg-[#146C4B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[13px] font-semibold shrink-0"
                          >
                            Save
                          </button>
                        </form>
                        {pinSavedMsg && (
                          <div className="text-[12px] font-medium text-[#146C4B]">{pinSavedMsg}</div>
                        )}
                      </div>
                    )}
                    <ol start={2} className="space-y-1.5 list-decimal list-inside leading-relaxed">
                      <li>
                        Tap Safari’s <strong>Share</strong> button &rarr; <strong>Add to Home Screen</strong>.
                      </li>
                      <li>Open Haven from your Home Screen — full screen, swipeable remote browser &amp; push alerts!</li>
                    </ol>
                  </div>
                )}

                {account && onSignOut && (
                  <div className="flex items-center justify-between gap-3 pt-1 border-t border-black/[0.06]">
                    <span className="text-[12.5px] text-zinc-500 truncate">
                      Signed in as <strong className="text-[#18181B]">{accountEmailDisplay}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={onSignOut}
                      className="min-h-[44px] px-3.5 rounded-full bg-[#F4F3EE] hover:bg-[#E8E6DE] text-[#18181B] text-[13px] font-semibold inline-flex items-center gap-1.5 shrink-0 transition"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Sign out</span>
                    </button>
                  </div>
                )}
              </div>

              {/* 5.5 SHARE HAVEN (Owner-Only — Open Self-Signup, Isolated Private Workspaces!) */}
              {isOwner && (
                <div className="rounded-[26px] bg-white border border-black/[0.05] p-5 space-y-3.5 shadow-[0_4px_20px_-8px_rgba(24,24,27,0.06)]">
                  <div className="flex items-start gap-3">
                    <div className="h-10 w-10 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0">
                      <Users className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="text-[16px] font-semibold tracking-[-0.015em] text-[#18181B]">
                        Share Haven with anyone
                      </h4>
                      <p className="text-[13.5px] text-zinc-600 leading-relaxed mt-1">
                        Anyone who visits this link can create their own private Haven workspace right away — no invite code needed. They can never see your personal data.
                      </p>
                    </div>
                  </div>
                  <div className="rounded-2xl bg-[#F5F4F0] p-3.5 space-y-2.5">
                    <div className="flex items-center gap-2 bg-white rounded-xl border border-black/[0.07] pl-3 pr-1.5 py-1">
                      <span className="font-mono text-[12px] text-[#18181B] truncate flex-1">
                        {friendInviteUrl}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyFriendInviteUrl()}
                        className="shrink-0 min-h-[44px] px-3 rounded-lg bg-[#146C4B] hover:bg-[#0F553B] text-white inline-flex items-center gap-1.5 text-[13px] font-semibold transition"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {copiedInvite ? 'Copied!' : 'Copy link'}
                      </button>
                    </div>
                    {testers.filter((t) => t.role === 'tester').length > 0 && (
                      <div className="pt-1 space-y-1.5">
                        <div className="text-[11.5px] font-semibold text-zinc-500 uppercase tracking-wide">
                          Active workspaces ({testers.filter((t) => t.role === 'tester').length})
                        </div>
                        {testers
                          .filter((t) => t.role === 'tester')
                          .map((t) => (
                            <div
                              key={t.id}
                              className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-1.5 border border-black/[0.05] text-[13px]"
                            >
                              <span className="truncate text-[#18181B]">
                                <strong>{t.displayName}</strong> <span className="text-zinc-500">· {t.handle}</span>
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleRemoveTester(t.id)}
                                className="min-h-[44px] px-2.5 text-[12px] font-semibold text-rose-600 hover:bg-rose-50 rounded-lg shrink-0"
                              >
                                Remove
                              </button>
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 5.6 TESTER FEEDBACK & FEATURE REQUESTS INBOX (Owner-Only) */}
              {isOwner && (
                <div className="rounded-[26px] bg-white border border-black/[0.05] p-5 space-y-3.5 shadow-[0_4px_20px_-8px_rgba(24,24,27,0.06)]">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="h-10 w-10 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0">
                        <MessageSquarePlus className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="text-[16px] font-semibold tracking-[-0.015em] text-[#18181B]">
                            Tester Feedback &amp; Ideas
                          </h4>
                          {unreadFeedbackCount > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-[#146C4B] text-white text-[11.5px] font-semibold">
                              {unreadFeedbackCount} new
                            </span>
                          )}
                        </div>
                        <p className="text-[13.5px] text-zinc-600 leading-relaxed mt-0.5">
                          Bug reports and feature requests sent by anyone testing Haven land here.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={feedbackLoading}
                      onClick={() => void handleRefreshFeedback()}
                      className="min-h-[44px] px-3 rounded-xl bg-[#F4F3EE] hover:bg-[#E8E6DE] text-[#18181B] inline-flex items-center gap-1.5 text-[12.5px] font-semibold shrink-0 transition disabled:opacity-50"
                      aria-label="Refresh feedback"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${feedbackLoading ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  </div>

                  {feedbackErr && (
                    <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-[12.5px] text-rose-700">
                      {feedbackErr}
                    </div>
                  )}

                  {feedbackItems.length === 0 ? (
                    <div className="rounded-2xl bg-[#F5F4F0] px-4 py-4 text-[13px] text-zinc-600 text-center">
                      No feedback yet — testers can tap <strong>Feedback</strong> at the top right anytime.
                    </div>
                  ) : (
                    <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-0.5">
                      {feedbackItems.map((item) => {
                        const isDone = item.status === 'done';
                        const isBusy = feedbackBusyId === item.id;
                        const kindMeta =
                          item.kind === 'bug'
                            ? {
                                label: 'Bug',
                                cls: 'bg-rose-50 text-rose-700 border-rose-200/80',
                                icon: <Bug className="w-3 h-3 shrink-0" />,
                              }
                            : item.kind === 'feature'
                              ? {
                                  label: 'Feature',
                                  cls: 'bg-[#EEF6F1] text-[#0F4D36] border-[#146C4B]/20',
                                  icon: <Sparkles className="w-3 h-3 shrink-0" />,
                                }
                              : {
                                  label: 'General',
                                  cls: 'bg-[#F4F3EE] text-[#44403C] border-black/[0.08]',
                                  icon: <MessageSquare className="w-3 h-3 shrink-0" />,
                                };
                        return (
                          <div
                            key={item.id}
                            className={`rounded-2xl border p-3.5 space-y-2 transition ${
                              isDone
                                ? 'bg-[#FAF9F6] border-black/[0.05] opacity-75'
                                : 'bg-[#F5F4F0] border-black/[0.07]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11.5px] font-semibold ${kindMeta.cls}`}
                                >
                                  {kindMeta.icon}
                                  <span>{kindMeta.label}</span>
                                </span>
                                {isDone && (
                                  <span className="px-2 py-0.5 rounded-full bg-zinc-200/80 text-zinc-600 text-[11px] font-semibold">
                                    Done
                                  </span>
                                )}
                              </div>
                              <span className="text-[11.5px] text-zinc-500">
                                {formatFeedbackTime(item.createdAt)}
                              </span>
                            </div>

                            <p className="text-[13.5px] text-[#18181B] leading-relaxed whitespace-pre-wrap break-words">
                              {item.message}
                            </p>

                            <div className="flex items-center justify-between gap-2 pt-1 border-t border-black/[0.05]">
                              <span className="text-[12px] text-zinc-500 truncate">
                                <strong className="text-[#18181B]">{item.userName}</strong> · {item.userHandle}
                              </span>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleToggleFeedbackStatus(item)}
                                  className="min-h-[44px] px-2.5 rounded-lg text-[12px] font-semibold text-[#146C4B] hover:bg-[#EEF6F1] disabled:opacity-50 transition"
                                >
                                  {isDone ? 'Reopen' : 'Mark done'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDeleteFeedback(item.id)}
                                  className="min-h-[44px] px-2.5 rounded-lg text-[12px] font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50 transition"
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* 6. GETTING A NEW PHONE? — Encrypted Recovery Backup & Restore */}
              <div className="rounded-[26px] bg-white border border-black/[0.05] p-5 space-y-4 shadow-[0_4px_20px_-8px_rgba(24,24,27,0.06)]">
                <div className="flex items-start gap-3">
                  <div className="h-10 w-10 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-[16px] font-semibold tracking-[-0.015em] text-[#18181B]">
                      Easy encrypted backup &amp; device transfer.
                    </h4>
                    <p className="text-[13.5px] text-zinc-600 leading-relaxed mt-1">
                      {config.provider === 'local_ollama'
                        ? `Because ${assistantName} is running locally on your own device, nothing leaves your computer. Save a locked Recovery Backup anytime to move to a new device.`
                        : `Your private ${assistantName} workspace runs on open-source models with zero AI training on your data — and your vault stays locked and encrypted. Download a locked Recovery Backup anytime to move to a new phone or run locally.`}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setBackupFeedback(null);
                      setBackupMode((m) => (m === 'export' ? 'none' : 'export'));
                    }}
                    className={`min-h-[46px] px-3 rounded-full text-[13.5px] font-semibold whitespace-nowrap inline-flex items-center justify-center gap-1.5 transition ${
                      backupMode === 'export'
                        ? 'bg-[#146C4B] text-white'
                        : 'bg-[#18181B] hover:bg-[#146C4B] text-white'
                    }`}
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>Save Backup</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBackupFeedback(null);
                      setBackupMode((m) => (m === 'restore' ? 'none' : 'restore'));
                    }}
                    className={`min-h-[46px] px-3 rounded-full text-[13.5px] font-semibold whitespace-nowrap inline-flex items-center justify-center gap-1.5 transition ${
                      backupMode === 'restore'
                        ? 'bg-[#EEF6F1] text-[#0F4D36] border border-[#146C4B]/30'
                        : 'bg-[#F4F3EE] hover:bg-[#E8E6DE] text-[#18181B]'
                    }`}
                  >
                    <Upload className="w-4 h-4 shrink-0" />
                    <span>Restore</span>
                  </button>
                </div>

                {backupFeedback && (
                  <div
                    className={`rounded-2xl px-3.5 py-2.5 text-[13.5px] flex items-start gap-2 ${
                      backupFeedback.ok
                        ? 'bg-[#EEF6F1] text-[#0F4D36]'
                        : 'bg-rose-50 text-rose-700'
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
                    <div className="text-[13.5px] font-semibold text-[#18181B]">
                      Pick a secret recovery phrase (at least 6 characters)
                    </div>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={backupPhrase}
                      onChange={(e) => setBackupPhrase(e.target.value)}
                      placeholder="e.g. sunny-garden-1958"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.12] focus:border-[#146C4B] text-[16px] outline-none"
                    />
                    <button
                      type="submit"
                      disabled={backupBusy || backupPhrase.trim().length < 6}
                      className="w-full min-h-[46px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[14.5px] font-semibold transition"
                    >
                      {backupBusy ? 'Encrypting backup…' : 'Download Encrypted Backup (.haven)'}
                    </button>
                  </form>
                )}

                {backupMode === 'restore' && (
                  <form onSubmit={handleRestoreBackup} className="rounded-2xl bg-[#F5F4F0] p-4 space-y-2.5">
                    <input
                      ref={backupFileRef}
                      type="file"
                      accept=".haven,.json"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        setRestoreFileName(f.name);
                        setRestoreJson(await f.text());
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => backupFileRef.current?.click()}
                      className="w-full min-h-[44px] px-3 rounded-xl bg-white border border-black/[0.12] text-[13.5px] font-semibold text-[#18181B]"
                    >
                      {restoreFileName ? `File: ${restoreFileName}` : 'Choose your .haven backup file'}
                    </button>
                    <input
                      type="password"
                      required
                      value={backupPhrase}
                      onChange={(e) => setBackupPhrase(e.target.value)}
                      placeholder="Enter your recovery phrase"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.12] focus:border-[#146C4B] text-[16px] outline-none"
                    />
                    <button
                      type="submit"
                      disabled={backupBusy || !restoreJson || !backupPhrase.trim()}
                      className="w-full min-h-[46px] rounded-full bg-[#18181B] hover:bg-[#146C4B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[14.5px] font-semibold transition"
                    >
                      {backupBusy ? 'Restoring…' : 'Restore to This Device'}
                    </button>
                  </form>
                )}
              </div>

              {/* Active Browser Erase Bar (only when live) */}
              {vmIsLive && (
                <div className="rounded-[22px] bg-white border border-black/[0.05] p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[13.5px] font-semibold text-[#18181B]">
                      Private browser is open
                    </div>
                    <div className="text-[12px] text-zinc-500 mt-0.5">
                      Wipes itself after a few minutes
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onShredVm}
                    className="min-h-[44px] px-4 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 text-[13px] font-semibold transition shrink-0"
                  >
                    Close &amp; erase
                  </button>
                </div>
              )}

              {/* Buried entry to Linked Brain Notes (.md) for power users */}
              {onOpenBrainInspector && (
                <div className="pt-1 text-center">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenBrainInspector('MEMORY.md');
                    }}
                    className="min-h-[44px] px-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-zinc-600 hover:text-zinc-900 transition"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Inspect &amp; edit {assistantName}’s linked notes</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Quiet Advanced Settings Link (owner-only — testers don't see server internals!) */}
              {isOwner && (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    onClick={() => setShowDevPanel((v) => !v)}
                    className="min-h-[44px] px-4 inline-flex items-center gap-1 text-[13px] font-medium text-zinc-600 hover:text-zinc-900 transition"
                  >
                    <span>Advanced settings</span>
                    <ChevronRight
                      className={`w-4 h-4 transition-transform ${showDevPanel ? 'rotate-90' : ''}`}
                    />
                  </button>
                </div>
              )}

              {isOwner && showDevPanel && (
                <div ref={devPanelRef} className="rounded-[22px] bg-white border border-black/[0.06] p-4 space-y-4 text-[12.5px]">
                  {onReplayOnboarding && (
                    <div className="pb-3 border-b border-black/[0.06] flex items-center justify-between gap-3">
                      <div>
                        <div className="font-semibold text-[#17171A] text-[13.5px]">Welcome setup</div>
                        <div className="text-[12.5px] text-zinc-600">Walk through onboarding again</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onReplayOnboarding();
                        }}
                        className="min-h-[44px] px-4 rounded-full bg-[#F5F4F0] hover:bg-[#EAE8E0] text-[#17171A] text-[13.5px] font-semibold transition"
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
                        className={`min-h-[44px] rounded-full text-[13px] font-semibold transition ${
                          provider === 'local_ollama' ? 'bg-white text-[#18181B] shadow-sm' : 'text-zinc-600'
                        }`}
                      >
                        Local Ollama
                      </button>
                      <button
                        type="button"
                        onClick={() => setProvider('private_vpc')}
                        className={`min-h-[44px] rounded-full text-[13px] font-semibold transition inline-flex items-center justify-center gap-1 ${
                          provider === 'private_vpc' ? 'bg-white text-[#18181B] shadow-sm' : 'text-zinc-600'
                        }`}
                      >
                        <Server className="w-3.5 h-3.5" />
                        Private Cloud
                      </button>
                    </div>

                    <input
                      type="text"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-[16px] sm:text-[13px] font-mono rounded-xl bg-[#F5F4F0] outline-none"
                    />

                    {modelChoices.length > 0 ? (
                      <select
                        value={modelChoices.includes(model) ? model : modelChoices[0]}
                        onChange={(e) => setModel(e.target.value)}
                        className="w-full px-3.5 py-2.5 text-[16px] sm:text-[13px] font-mono rounded-xl bg-[#F5F4F0] outline-none"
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
                        className="w-full px-3.5 py-2.5 text-[16px] sm:text-[13px] font-mono rounded-xl bg-[#F5F4F0] outline-none"
                      />
                    )}

                    {provider === 'private_vpc' && (
                      <input
                        type="password"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={config.hasApiKey ? config.apiKey : 'Optional Bearer token'}
                        className="w-full px-3.5 py-2.5 text-[16px] sm:text-[13px] font-mono rounded-xl bg-[#F5F4F0] outline-none"
                      />
                    )}

                    <div className="space-y-1.5 pt-1">
                      {[
                        { label: 'Pause before paying', checked: requireApproval, set: setRequireApproval },
                        { label: 'Scrub PII before model', checked: redactPii, set: setRedactPii },
                        { label: 'Domain-pin saved info', checked: strictPinning, set: setStrictPinning },
                      ].map((row) => (
                        <label key={row.label} className="flex items-center justify-between cursor-pointer">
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
                        className={`flex items-center gap-2 px-3 py-2 rounded-xl text-[12px] ${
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
                        onClick={handleTest}
                        className="flex-1 min-h-[44px] rounded-full bg-[#F5F4F0] text-[13.5px] font-semibold text-zinc-700"
                      >
                        Test
                      </button>
                      <button
                        type="button"
                        onClick={handleSave}
                        disabled={saving}
                        className="flex-1 min-h-[44px] rounded-full bg-[#18181B] text-white text-[13.5px] font-semibold"
                      >
                        {saving ? 'Saving…' : 'Save'}
                      </button>
                    </div>
                  </div>

                  {/* Live Backend Server URL (for GitHub Pages / remote mobile testing) */}
                  <div className="pt-3 border-t border-black/[0.06] space-y-2 text-[13px]">
                    <div className="font-semibold text-[#18181B]">Live Haven Backend URL</div>
                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={remoteBackendUrl}
                        onChange={(e) => setRemoteBackendUrl(e.target.value)}
                        placeholder="Same device (default) or https://…trycloudflare.com"
                        className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#F5F4F0] border border-black/[0.08] text-[16px] sm:text-[12.5px] font-mono outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setApiBase(remoteBackendUrl);
                          window.location.reload();
                        }}
                        className="min-h-[44px] px-3.5 rounded-lg bg-[#18181B] hover:bg-[#146C4B] text-white text-[13px] font-semibold shrink-0"
                      >
                        Apply
                      </button>
                    </div>
                  </div>

                  {/* Live Integration Keys Status (App-Owner / Developer Only) */}
                  <div className="pt-3 border-t border-black/[0.06] space-y-2 text-[13px]">
                    <div className="font-semibold text-[#18181B]">App-Owner OAuth &amp; Plaid Keys</div>
                    <div className="flex items-center justify-between text-zinc-600">
                      <span>Google OAuth (1-tap sign-in)</span>
                      <button
                        type="button"
                        onClick={() => {
                          setKeyStatusMsg(null);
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
                          setShowKeyForm((v) => (v === 'plaid' ? 'none' : 'plaid'));
                        }}
                        className="min-h-[44px] px-3 rounded-full bg-[#EEF6F1] text-[#146C4B] font-semibold hover:bg-[#DFEFE5]"
                      >
                        {integrations.plaidConfigured ? 'Active · Edit' : 'Configure'}
                      </button>
                    </div>

                    {keyStatusMsg && (
                      <div className="rounded-xl bg-[#EEF6F1] text-[#0F4D36] px-3 py-2 text-[12px] font-medium">
                        {keyStatusMsg}
                      </div>
                    )}

                    {showKeyForm === 'google' && (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const res = await apiFetch('/api/integrations/configure', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              googleClientId: devGClientId.trim(),
                              googleClientSecret: devGSecret.trim(),
                            }),
                          });
                          const d = await res.json();
                          if (res.ok && d.integrations) {
                            onIntegrationsUpdated?.(d.integrations);
                            setDevGClientId('');
                            setDevGSecret('');
                            setShowKeyForm('none');
                            setKeyStatusMsg('Saved! 1-tap Continue with Google is now live.');
                          } else {
                            setKeyStatusMsg(d.error || 'Could not save Google OAuth keys.');
                          }
                        }}
                        className="rounded-xl bg-[#F5F4F0] p-3 space-y-2"
                      >
                        <div className="text-[11.5px] text-zinc-600">
                          Redirect URI: <code className="font-mono text-[#18181B]">{integrations.googleRedirectUri || 'http://localhost:4310/api/oauth/google/callback'}</code>
                        </div>
                        <input
                          type="text"
                          required
                          value={devGClientId}
                          onChange={(e) => setDevGClientId(e.target.value)}
                          placeholder="Google OAuth Client ID"
                          className="w-full px-3 py-2 rounded-lg bg-white border border-black/[0.1] text-[16px] sm:text-[13px] outline-none"
                        />
                        <input
                          type="password"
                          required
                          value={devGSecret}
                          onChange={(e) => setDevGSecret(e.target.value)}
                          placeholder="Google OAuth Client Secret"
                          className="w-full px-3 py-2 rounded-lg bg-white border border-black/[0.1] text-[16px] sm:text-[13px] outline-none"
                        />
                        <button
                          type="submit"
                          className="w-full min-h-[44px] py-2 rounded-full bg-[#146C4B] text-white text-[13.5px] font-semibold"
                        >
                          Save Google OAuth Keys
                        </button>
                      </form>
                    )}

                    {showKeyForm === 'plaid' && (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const res = await apiFetch('/api/integrations/configure', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              plaidClientId: devPClientId.trim(),
                              plaidSecret: devPSecret.trim(),
                              plaidEnv: devPEnv,
                            }),
                          });
                          const d = await res.json();
                          if (res.ok && d.integrations) {
                            onIntegrationsUpdated?.(d.integrations);
                            setDevPClientId('');
                            setDevPSecret('');
                            setShowKeyForm('none');
                            setKeyStatusMsg('Saved! Plaid Link is now active.');
                          } else {
                            setKeyStatusMsg(d.error || 'Could not save Plaid keys.');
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
                              className={`min-h-[44px] py-1 rounded-full text-[13px] font-semibold capitalize ${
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
                          className="w-full px-3 py-2 rounded-lg bg-white border border-black/[0.1] text-[16px] sm:text-[13px] outline-none"
                        />
                        <input
                          type="password"
                          required
                          value={devPSecret}
                          onChange={(e) => setDevPSecret(e.target.value)}
                          placeholder={`Plaid ${devPEnv} Secret`}
                          className="w-full px-3 py-2 rounded-lg bg-white border border-black/[0.1] text-[16px] sm:text-[13px] outline-none"
                        />
                        <button
                          type="submit"
                          className="w-full min-h-[44px] py-2 rounded-full bg-[#146C4B] text-white text-[13.5px] font-semibold"
                        >
                          Save Plaid Keys
                        </button>
                      </form>
                    )}
                  </div>

                  {/* Recent Audit Log */}
                  <div className="pt-3 border-t border-black/[0.06] space-y-1.5">
                    <div className="flex items-center gap-1.5 font-semibold text-[#18181B]">
                      <Clock className="w-3.5 h-3.5 text-zinc-400" />
                      <span>Activity Log ({audit.length})</span>
                    </div>
                    <div className="max-h-40 overflow-y-auto space-y-1.5">
                      {audit.slice(0, 10).map((item) => (
                        <div key={item.id} className="text-[11.5px] text-zinc-500">
                          <strong className="text-zinc-700">{item.summary}</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          {/* Connected Apps Tab */}
          {tab === 'apps' && (
            <div className="space-y-3.5">
              <p className="text-[14px] text-zinc-700 leading-relaxed">
                {integrations.plaidConfigured
                  ? 'Link your accounts securely through Google or Plaid — everything stays encrypted in your private workspace and you can disconnect anytime.'
                  : 'Link your calendar, email, or banks inside your private encrypted workspace — you stay in control and can disconnect anytime.'}
              </p>

              <div className="rounded-[22px] bg-white border border-black/[0.07] divide-y divide-black/[0.06] overflow-hidden">
                {connectors.connectors.map((c) => {
                  const isExternal = c.id === 'calendar' || c.id === 'gmail' || c.id === 'plaid';
                  const bankLive = c.id === 'plaid' && savedBankCount > 0;
                  const isLive = c.connected || bankLive;
                  const modalTarget: RealConnectMode =
                    c.id === 'plaid'
                      ? 'plaid'
                      : c.id === 'calendar' && c.sourceLabel && !c.sourceLabel.includes('Google')
                        ? 'apple'
                        : 'google';
                  return (
                    <div
                      key={c.id}
                      className="w-full min-h-[76px] p-4 flex items-center justify-between gap-3.5 text-left"
                    >
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <div
                          className={`h-10 w-10 rounded-2xl flex items-center justify-center shrink-0 mt-0.5 ${
                            isLive ? 'bg-[#146C4B] text-white' : 'bg-[#F4F3EE] text-[#18181B]'
                          }`}
                        >
                          <ConnectorIcon id={c.id} className="w-5 h-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-[15px] font-semibold text-[#18181B]">
                            {c.id === 'calendar' && c.connected && c.sourceLabel && !c.sourceLabel.includes('Google')
                              ? 'Apple Calendar'
                              : c.name}
                          </div>
                          <div className="text-[13px] text-zinc-600 leading-snug mt-0.5">
                            {c.id === 'plaid' && c.connected && bankLive
                              ? `${c.sourceLabel || 'Plaid'}${c.itemCount > 0 ? ` · ${c.itemCount} synced` : ''} + ${savedBankCount} saved`
                              : c.connected
                                ? `${c.sourceLabel || c.providerLabel}${c.itemCount > 0 ? ` · ${c.itemCount} synced` : ''}`
                                : bankLive
                                  ? `${savedBankCount} saved privately · Always asks first`
                                  : c.shortDesc}
                          </div>
                        </div>
                      </div>

                      {isExternal ? (
                        <button
                          type="button"
                          onClick={() => onOpenRealConnect(modalTarget)}
                          className={`min-h-[44px] px-4 rounded-full text-[13.5px] font-semibold shrink-0 transition ${
                            isLive
                              ? 'bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#0F4D36]'
                              : 'bg-[#18181B] hover:bg-[#146C4B] text-white'
                          }`}
                        >
                          {isLive ? 'Manage' : 'Connect'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void onToggleConnector(c.id, !c.connected)}
                          className={`min-h-[44px] px-4 rounded-full text-[13.5px] font-semibold shrink-0 transition ${
                            c.connected
                              ? 'bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#0F4D36]'
                              : 'bg-[#F4F3EE] hover:bg-[#E8E6DE] text-[#18181B]'
                          }`}
                        >
                          {c.connected ? 'Turn off' : 'Turn on'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => onOpenRealConnect('apple')}
                className="w-full min-h-[46px] px-4 rounded-[18px] bg-white border border-black/[0.07] hover:border-black/[0.16] text-[13.5px] font-semibold text-[#18181B] flex items-center justify-between gap-2 transition"
              >
                <span className="inline-flex items-center gap-2">
                  <span className="h-7 w-7 rounded-xl bg-[#FFF0EE] text-[#C9483B] flex items-center justify-center shrink-0">
                    <ConnectorIcon id="calendar" className="w-4 h-4" />
                  </span>
                  <span>Use Apple iCloud Calendar instead</span>
                </span>
                <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
              </button>
            </div>
          )}

          {/* Plain-English Saved Info Tab (zero camelCase keys, zero AES-256 jargon, 44px Remove controls!) */}
          {tab === 'saved' && (
            <div className="space-y-3.5">
              <p className="text-[14px] text-zinc-700 leading-relaxed">
                Your website logins and details stay encrypted inside your private workspace and are only ever entered on their real website.
              </p>

              <div className="space-y-3">
                {vault.map((entry) => {
                  const confirming = confirmDeleteVaultId === entry.id;
                  return (
                    <div
                      key={entry.id}
                      className="rounded-[20px] bg-white border border-black/[0.07] p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <div className="h-10 w-10 rounded-2xl bg-[#F4F3EE] text-[#18181B] flex items-center justify-center shrink-0">
                            <KeyRound className="w-[18px] h-[18px]" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-[15px] font-semibold text-[#18181B]">
                              {entry.label}
                            </div>
                            <div className="text-[13px] text-zinc-600 flex items-center gap-1.5 flex-wrap mt-0.5">
                              <span>Only for {entry.pinnedDomains.join(', ')}</span>
                              {entry.hasSavedSession && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EEF6F1] text-[#174A38] text-[12px] font-semibold">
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
                            onClick={() => setConfirmDeleteVaultId(entry.id)}
                            className="h-11 w-11 rounded-full text-zinc-600 hover:text-rose-700 hover:bg-rose-50 flex items-center justify-center transition shrink-0"
                            title={`Remove ${entry.label}`}
                            aria-label={`Remove ${entry.label}`}
                          >
                            <Trash2 className="w-[18px] h-[18px]" />
                          </button>
                        ) : (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteVaultId(null)}
                              className="min-h-[44px] px-3 rounded-full bg-[#F4F3EE] text-[13px] font-semibold text-zinc-700"
                            >
                              Keep
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteVaultId(null);
                                void onDeleteVaultEntry(entry.id);
                              }}
                              className="min-h-[44px] px-3.5 rounded-full bg-rose-600 text-white text-[13px] font-semibold"
                            >
                              Remove
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="space-y-1.5 pt-2.5 border-t border-black/[0.06]">
                        {Object.entries(entry.fields).map(([k, v]) => (
                          <div key={k} className="flex items-baseline justify-between gap-3 text-[13.5px]">
                            <span className="text-zinc-600 shrink-0">{formatFieldLabel(k)}</span>
                            <span className="font-mono text-[#18181B] text-right break-all">{v}</span>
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
                  onClick={() => setShowAddVault(true)}
                  className="w-full min-h-[48px] rounded-[18px] bg-white border border-black/[0.1] hover:border-black/[0.2] text-[14.5px] font-semibold text-[#18181B] inline-flex items-center justify-center gap-1.5 transition"
                >
                  <Plus className="w-[18px] h-[18px]" />
                  Add Saved Info
                </button>
              ) : (
                <form
                  onSubmit={handleCreateVault}
                  className="rounded-[20px] bg-white border border-black/[0.07] p-4 space-y-2.5"
                >
                  <div className="text-[13.5px] font-semibold text-[#18181B]">New Saved Info</div>
                  <input
                    required
                    value={vLabel}
                    onChange={(e) => setVLabel(e.target.value)}
                    placeholder="What is this for? (e.g. United Airlines)"
                    className="w-full px-3.5 py-2.5 text-[16px] sm:text-[13.5px] rounded-xl bg-[#F5F4F0] outline-none"
                  />
                  <input
                    required
                    value={vDomains}
                    onChange={(e) => setVDomains(e.target.value)}
                    placeholder="Approved website (e.g. united.com)"
                    className="w-full px-3.5 py-2.5 text-[16px] sm:text-[13.5px] rounded-xl bg-[#F5F4F0] outline-none"
                  />
                  <div className="flex gap-2">
                    <input
                      value={vFieldKey}
                      onChange={(e) => setVFieldKey(e.target.value)}
                      placeholder="Field"
                      className="w-1/3 px-3.5 py-2.5 text-[16px] sm:text-[13.5px] rounded-xl bg-[#F5F4F0] outline-none"
                    />
                    <input
                      required
                      type="password"
                      value={vFieldVal}
                      onChange={(e) => setVFieldVal(e.target.value)}
                      placeholder="Value (locked on device)"
                      className="flex-1 px-3.5 py-2.5 text-[16px] sm:text-[13.5px] rounded-xl bg-[#F5F4F0] outline-none"
                    />
                  </div>
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowAddVault(false)}
                      className="flex-1 min-h-[46px] rounded-full bg-[#F5F4F0] text-[14px] font-semibold text-zinc-700"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="flex-1 min-h-[46px] rounded-full bg-[#18181B] hover:bg-[#146C4B] text-white text-[14px] font-semibold"
                    >
                      Save Privately
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
