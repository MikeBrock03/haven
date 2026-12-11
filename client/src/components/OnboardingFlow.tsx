import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Lock,
  Calendar,
  Landmark,
  Mail,
  Bell,
  Receipt,
  RotateCcw,
  Upload,
  AlertCircle,
  X,
} from 'lucide-react';
import type {
  AvatarStyle,
  ChatMessage,
  ConnectorDefinition,
  ConnectorsSnapshot,
  IntegrationReadiness,
  MemoryItem,
  UserProfile,
  VaultEntryMeta,
} from '../types';
import { AVATAR_OPTIONS, HavenAvatar } from './HavenAvatar';
import { EditorialBackdrop } from './EditorialBackdrop';
import {
  countSavedBanksInVault,
  GoogleLogoMark,
  RealConnectModal,
  type InteractiveBankTarget,
  type RealConnectMode,
} from './RealConnectModal';
import { apiFetch } from '../lib/api';
import type { AuthedJsonFetch } from './WorkspaceViews';

const MAX_ONBOARDING_BACKUP_BYTES = 10 * 1024 * 1024;

interface OnboardingFlowProps {
  profile: UserProfile;
  connectors: ConnectorDefinition[];
  integrations: IntegrationReadiness;
  vault: VaultEntryMeta[];
  needsAuth?: boolean;
  openSignInInitially?: boolean;
  authNotice?: string | null;
  initialPasswordReset?: { email: string; code: string } | null;
  onClearInitialPasswordReset?: () => void;
  authedFetch?: AuthedJsonFetch;
  onRegisterWorkspace?: (params: {
    name: string;
    handle: string;
    passcode: string;
    textSize?: 'normal' | 'large';
  }) => Promise<{ ok: boolean; error?: string }>;
  onSignInWorkspace?: (params: {
    handle?: string;
    passcode: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  onRequestPasswordReset?: (
    email: string
  ) => Promise<{ ok: boolean; message?: string; emailAvailable?: boolean; error?: string }>;
  onConfirmPasswordReset?: (params: {
    email: string;
    code: string;
    newPasscode: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  onSaveProfile: (patch: Partial<UserProfile>) => Promise<void>;
  onConnectorsUpdated: (snap: ConnectorsSnapshot) => void;
  onVaultUpdated: (entries: VaultEntryMeta[]) => void;
  onDeleteVaultEntry?: (id: string) => Promise<void>;
  onIntegrationsUpdated: (info: IntegrationReadiness) => void;
  onStartInteractiveBank?: (bank: InteractiveBankTarget) => Promise<void>;
  onBackupRestored: (data: {
    profile: UserProfile;
    memory: MemoryItem[];
    brain?: import('../types').BrainSnapshot;
    activity?: import('../types').ActivityItem[];
    audit?: import('../types').PrivacyAuditEntry[];
    ideas?: import('../types').HavenIdea[];
    vault: VaultEntryMeta[];
    connectors: ConnectorsSnapshot;
    integrations?: IntegrationReadiness;
    messages?: ChatMessage[];
  }) => void;
}

type DemoId = 'appointments' | 'reminders' | 'bills';

interface ProductStory {
  id: DemoId;
  tabLabel: string;
  mode: 'proactive' | 'user_asks';
  sourceLabel: string;
  firstBubble: string;
  detailTitle: string;
  detailSub: string;
  detailMeta: string;
  primaryButton: string;
  secondaryButton?: string;
  userReplyBubble: string;
  workingLabel: string;
  receiptTitle: string;
  receiptDetail: string;
  dismissedText: string;
}

const PRODUCT_STORIES: ProductStory[] = [
  {
    id: 'appointments',
    tabLabel: 'Appointments',
    mode: 'proactive',
    sourceLabel: 'From your email',
    firstBubble:
      'Dr. Patel’s office emailed to move Tuesday’s checkup to 2:30 PM. Want me to reply and update your calendar?',
    detailTitle: 'Dr. Patel · Annual Checkup',
    detailSub: 'Tue 2:30 PM · Oakridge Medical',
    detailMeta: 'Gmail & Google Calendar',
    primaryButton: 'Yes, confirm',
    secondaryButton: 'Not now',
    userReplyBubble: 'Yes, confirm 2:30 PM',
    workingLabel: 'Confirming…',
    receiptTitle: 'Confirmed · Tue at 2:30 PM',
    receiptDetail: 'Replied to Dr. Patel’s office & updated your calendar',
    dismissedText: 'No problem — I didn’t reply or change your calendar.',
  },
  {
    id: 'reminders',
    tabLabel: 'Reminders',
    mode: 'user_asks',
    sourceLabel: 'Quick reminder',
    firstBubble: 'Remind me to call my sister Sarah Thursday morning for her birthday.',
    detailTitle: 'Call Sarah · Birthday',
    detailSub: 'Thursday at 9:00 AM',
    detailMeta: 'Private encrypted workspace',
    primaryButton: 'Save reminder',
    userReplyBubble: 'Save reminder for 9:00 AM',
    workingLabel: 'Saving…',
    receiptTitle: 'Saved · Thu at 9:00 AM',
    receiptDetail: 'Stored privately in your workspace',
    dismissedText: 'No problem — nothing saved.',
  },
  {
    id: 'bills',
    tabLabel: 'Bills',
    mode: 'proactive',
    sourceLabel: 'Upcoming bill',
    firstBubble:
      'Your electric bill of $118.00 is due in 3 days. Want me to pull up the billing page so you can review it?',
    detailTitle: 'Electric Bill · $118.00',
    detailSub: 'Due in 3 days · View only',
    detailMeta: 'Asks before paying',
    primaryButton: 'Yes, pull it up',
    secondaryButton: 'Not now',
    userReplyBubble: 'Yes, pull it up for me',
    workingLabel: 'Opening bill…',
    receiptTitle: 'Bill ready · $118.00',
    receiptDetail: 'Nothing paid until you tap Yes',
    dismissedText: 'Got it — I won’t open it right now.',
  },
];

const TOTAL_STEPS = 4;

/** Unified Architectural Squircle Brand Mark (matches header & chat card consistently!) */
const HavenSquircleMark: React.FC<{ size?: 'sm' | 'md'; thinking?: boolean }> = ({
  size = 'md',
  thinking = false,
}) => {
  const dims = size === 'sm' ? 'h-8 w-8 rounded-[10px]' : 'h-9 w-9 rounded-[11px]';
  const iconDims = size === 'sm' ? 18 : 20;
  return (
    <div
      className={`${dims} bg-[#1C1917] flex items-center justify-center shrink-0 shadow-[0_2px_8px_rgba(28,25,23,0.16)] ${
        thinking ? 'haven-thinking' : ''
      }`}
    >
      <svg width={iconDims} height={iconDims} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M7 18.5V12C7 9.23858 9.23858 7 12 7C14.7614 7 17 9.23858 17 12V18.5"
          stroke="#FAF8F4"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <circle cx="12" cy="12.6" r="1.8" fill="#8CD2AF" />
      </svg>
    </div>
  );
};

export const OnboardingFlow: React.FC<OnboardingFlowProps> = ({
  profile,
  connectors,
  integrations,
  vault,
  needsAuth = false,
  openSignInInitially = false,
  authNotice = null,
  initialPasswordReset = null,
  onClearInitialPasswordReset,
  authedFetch,
  onRegisterWorkspace,
  onSignInWorkspace,
  onRequestPasswordReset,
  onConfirmPasswordReset,
  onSaveProfile,
  onConnectorsUpdated,
  onVaultUpdated,
  onDeleteVaultEntry,
  onIntegrationsUpdated,
  onStartInteractiveBank,
  onBackupRestored,
}) => {
  const hasStep4ResumeMarker = () => {
    if (typeof window === 'undefined') return false;
    try {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get('step') === '4') return true;
      if (window.sessionStorage.getItem('haven_onboarding_step') === '4') return true;
      const raw = window.localStorage.getItem('haven_onboarding_step');
      if (raw) {
        const parsed = JSON.parse(raw) as { step?: number; ts?: number };
        if (parsed.step === 4 && parsed.ts && Date.now() - parsed.ts < 15 * 60 * 1000) {
          return true;
        }
      }
    } catch {
      // ignore
    }
    return false;
  };

  const resumingStep4 = hasStep4ResumeMarker();
  const [step, setStep] = useState<number>(resumingStep4 && !needsAuth ? 4 : 1);

  // Resume Step 4 reliably even after cross-origin Google OAuth redirect once auth hydrates!
  useEffect(() => {
    if (!needsAuth && hasStep4ResumeMarker()) {
      setStep(4);
      try {
        window.sessionStorage.removeItem('haven_onboarding_step');
        window.localStorage.removeItem('haven_onboarding_step');
        const qs = new URLSearchParams(window.location.search);
        if (qs.has('step')) {
          qs.delete('step');
          const nextQ = qs.toString();
          window.history.replaceState(
            {},
            '',
            `${window.location.pathname}${nextQ ? `?${nextQ}` : ''}${window.location.hash}`
          );
        }
      } catch {
        // ignore
      }
    }
  }, [needsAuth]);
  const [storyIdx, setStoryIdx] = useState<number>(0);
  const [demoStage, setDemoStage] = useState<'prompt' | 'working' | 'done' | 'dismissed'>('prompt');
  const [userTookOver, setUserTookOver] = useState<boolean>(false);

  // Starts blank on fresh onboarding; restores typed name if returning from iOS Safari Google OAuth on Step 4!
  const [userName, setUserName] = useState(resumingStep4 ? profile.userName || '' : '');
  const [regHandle, setRegHandle] = useState('');
  const [regPasscode, setRegPasscode] = useState('');
  const [showRegPasscode, setShowRegPasscode] = useState(false);
  const [regBusy, setRegBusy] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);

  // Returning-user Sign In & Password Reset modal (opens right over the warm editorial Step 1 backdrop!)
  const [signInOpen, setSignInOpen] = useState<boolean>(
    openSignInInitially || Boolean(initialPasswordReset)
  );
  const [authModalView, setAuthModalView] = useState<'signin' | 'reset_request' | 'reset_confirm'>(
    initialPasswordReset ? 'reset_confirm' : 'signin'
  );
  const [loginHandle, setLoginHandle] = useState('');
  const [loginPasscode, setLoginPasscode] = useState('');
  const [showLoginPasscode, setShowLoginPasscode] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(authNotice);
  const [resetEmail, setResetEmail] = useState(initialPasswordReset?.email || '');
  const [resetCode, setResetCode] = useState(initialPasswordReset?.code || '');
  const [resetNewPasscode, setResetNewPasscode] = useState('');
  const [showResetPasscode, setShowResetPasscode] = useState(false);
  const [resetNotice, setResetNotice] = useState<string | null>(
    initialPasswordReset
      ? 'Your reset code is ready below — pick a new passcode to unlock your Haven.'
      : null
  );
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);

  const [assistantName, setAssistantName] = useState(profile.assistantName || 'Haven');
  const [avatarStyle, setAvatarStyle] = useState<AvatarStyle>(profile.avatarStyle || 'doorway');
  const [textSize, setTextSize] = useState<'normal' | 'large'>(profile.textSize || 'normal');

  useEffect(() => {
    if (openSignInInitially && needsAuth) {
      setSignInOpen(true);
    }
  }, [openSignInInitially, needsAuth]);

  useEffect(() => {
    if (initialPasswordReset && needsAuth) {
      setResetEmail(initialPasswordReset.email || '');
      setResetCode(initialPasswordReset.code || '');
      setResetNewPasscode('');
      setResetError(null);
      setResetNotice('Your reset code is ready below — pick a new passcode to unlock your Haven.');
      setAuthModalView('reset_confirm');
      setSignInOpen(true);
    }
  }, [initialPasswordReset, needsAuth]);

  useEffect(() => {
    if (authNotice) {
      setLoginBusy(false);
      setResetBusy(false);
      setResetError(null);
      setAuthModalView('signin');
      setLoginError(authNotice);
      if (needsAuth) setSignInOpen(true);
    }
  }, [authNotice, needsAuth]);

  // Close Sign-In modal atomically only AFTER bootstrap hydrates auth state (zero Step 1 flash!)
  useEffect(() => {
    if (!needsAuth) {
      setSignInOpen(false);
      setLoginBusy(false);
      setResetBusy(false);
      setResetEmail('');
      setResetCode('');
      setResetNewPasscode('');
      setShowResetPasscode(false);
      setResetError(null);
      setResetNotice(null);
      setAuthModalView('signin');
    }
  }, [needsAuth]);

  // Keep incomplete-onboarding profile fields synced on returning sign-in without clobbering unsaved edits
  const userEditedProfileRef = useRef(false);
  useEffect(() => {
    if (!needsAuth && !userEditedProfileRef.current) {
      if (profile.userName) setUserName(profile.userName);
      if (profile.assistantName) setAssistantName(profile.assistantName);
      if (profile.avatarStyle) setAvatarStyle(profile.avatarStyle);
    }
  }, [needsAuth, profile.userName, profile.assistantName, profile.avatarStyle]);

  // Official connections & centered backup modal
  const [connectModal, setConnectModal] = useState<RealConnectMode | null>(null);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [restorePhrase, setRestorePhrase] = useState('');
  const [showRestorePhrase, setShowRestorePhrase] = useState(false);
  const [restoreJson, setRestoreJson] = useState('');
  const [restoreFileName, setRestoreFileName] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreErr, setRestoreErr] = useState<string | null>(null);
  const [enteringChat, setEnteringChat] = useState(false);

  // Clear all transient onboarding/restore state whenever the session locks out or signs out (prevents cross-account leaks on shared devices!)
  useEffect(() => {
    if (!needsAuth) return;
    setConnectModal(null);
    setRestoreModalOpen(false);
    setRestorePhrase('');
    setShowRestorePhrase(false);
    setShowRegPasscode(false);
    setShowLoginPasscode(false);
    setRestoreJson('');
    setRestoreFileName('');
    setRestoreErr(null);
    setRestoreBusy(false);
    setEnteringChat(false);
    setUserName('');
    setRegHandle('');
    setRegPasscode('');
    setLoginHandle('');
    setLoginPasscode('');
    if (!initialPasswordReset) {
      setResetEmail('');
      setResetCode('');
      setResetNewPasscode('');
      setShowResetPasscode(false);
      setResetError(null);
      setResetNotice(null);
      setResetBusy(false);
      setAuthModalView('signin');
    }
    setAssistantName('Haven');
    setAvatarStyle('doorway');
    userEditedProfileRef.current = false;
    setStep((cur) => (cur > 2 ? 1 : cur));
  }, [needsAuth]);

  // Clear sensitive credentials & recovery-phrase drafts whenever modals close or user leaves Step 2
  const prevSignInOpenRef = useRef(signInOpen);
  useEffect(() => {
    const wasOpen = prevSignInOpenRef.current;
    prevSignInOpenRef.current = signInOpen;
    if (!signInOpen && wasOpen) {
      setLoginPasscode('');
      setShowLoginPasscode(false);
      setLoginError(null);
      setResetEmail('');
      setResetCode('');
      setResetNewPasscode('');
      setShowResetPasscode(false);
      setResetError(null);
      setResetNotice(null);
      setAuthModalView('signin');
      onClearInitialPasswordReset?.();
    }
  }, [signInOpen, onClearInitialPasswordReset]);
  useEffect(() => {
    if (!restoreModalOpen) {
      setRestorePhrase('');
      setShowRestorePhrase(false);
      setRestoreJson('');
      setRestoreFileName('');
      setRestoreErr(null);
    }
  }, [restoreModalOpen]);
  useEffect(() => {
    if (step !== 2) {
      setRegPasscode('');
      setShowRegPasscode(false);
    }
  }, [step]);

  // Close open dialogs cleanly on Escape key
  useEffect(() => {
    if (!signInOpen && !restoreModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (signInOpen && !loginBusy && !resetBusy) setSignInOpen(false);
        if (restoreModalOpen && !restoreBusy) setRestoreModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [signInOpen, restoreModalOpen, loginBusy, resetBusy, restoreBusy]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const stageTimersRef = useRef<number[]>([]);

  const clearStageTimers = () => {
    for (const id of stageTimersRef.current) window.clearTimeout(id);
    stageTimersRef.current = [];
  };

  useEffect(() => {
    setTextSize(profile.textSize || 'normal');
  }, [profile.textSize]);

  // Gentle auto-play on Step 1 (pauses cleanly while modal is open or user interacts!)
  useEffect(() => {
    clearStageTimers();
    if (step !== 1 || userTookOver || signInOpen) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setDemoStage('prompt');
      return;
    }

    setDemoStage('prompt');
    const t1 = window.setTimeout(() => setDemoStage('working'), 2800);
    const t2 = window.setTimeout(() => setDemoStage('done'), 3600);
    const t3 = window.setTimeout(() => {
      setStoryIdx((idx) => (idx + 1) % PRODUCT_STORIES.length);
    }, 7400);
    stageTimersRef.current = [t1, t2, t3];

    return clearStageTimers;
  }, [step, storyIdx, userTookOver, signInOpen]);

  const isLarge = textSize === 'large';
  const cleanAssistant = assistantName.trim() || 'Haven';
  const cleanUser = userName.trim();

  const calConnector = connectors.find((c) => c.id === 'calendar');
  const gmailConnector = connectors.find((c) => c.id === 'gmail');
  const plaidConnector = connectors.find((c) => c.id === 'plaid');
  const savedBanks = countSavedBanksInVault(vault);

  const googleConnected =
    Boolean(gmailConnector?.connected) ||
    Boolean(calConnector?.connected && calConnector.sourceLabel?.includes('Google'));
  const appleCalConnected = Boolean(
    calConnector?.connected && !calConnector.sourceLabel?.includes('Google')
  );
  const banksConnected = Boolean(plaidConnector?.connected || savedBanks.length > 0);
  const connectedCount =
    (googleConnected ? 1 : 0) + (banksConnected ? 1 : 0) + (appleCalConnected ? 1 : 0);

  const activeStory = PRODUCT_STORIES[storyIdx];

  const handleSelectStory = (idx: number) => {
    clearStageTimers();
    setUserTookOver(true);
    setStoryIdx(idx);
    setDemoStage('prompt');
  };

  const handleApproveDemo = () => {
    clearStageTimers();
    setUserTookOver(true);
    setDemoStage('working');
    const t = window.setTimeout(() => setDemoStage('done'), 620);
    stageTimersRef.current = [t];
  };

  const handleDismissDemo = () => {
    clearStageTimers();
    setUserTookOver(true);
    setDemoStage('dismissed');
  };

  const handleReplayDemo = () => {
    clearStageTimers();
    setUserTookOver(true);
    setDemoStage('prompt');
  };

  const handleSelectTextSize = (size: 'normal' | 'large') => {
    setTextSize(size);
    if (!needsAuth) {
      void onSaveProfile({ textSize: size }).catch(() => {});
    }
  };

  const handleStep2Submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!needsAuth) {
      setStep(3);
      return;
    }
    if (!onRegisterWorkspace || regBusy) return;
    if (!cleanUser) {
      setRegError('Please enter your first name.');
      return;
    }
    const cleanEmail = regHandle.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setRegError('Please enter a valid email address (e.g. you@gmail.com).');
      return;
    }
    if (regPasscode.trim().length < 6) {
      setRegError('Choose a private passcode that is at least 6 characters long.');
      return;
    }
    setRegBusy(true);
    setRegError(null);
    try {
      const result = await onRegisterWorkspace({
        name: cleanUser,
        handle: cleanEmail,
        passcode: regPasscode.trim(),
        textSize,
      });
      if (!result.ok) {
        setRegError(result.error || 'Could not create your private Haven. Try a different email.');
        return;
      }
      setRegPasscode('');
      setStep(3);
    } finally {
      setRegBusy(false);
    }
  };

  const handleSignInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSignInWorkspace || !loginPasscode.trim() || loginBusy) return;
    setLoginBusy(true);
    setLoginError(null);
    let succeeded = false;
    try {
      const result = await onSignInWorkspace({
        handle: loginHandle.trim() || undefined,
        passcode: loginPasscode.trim(),
      });
      if (!result.ok) {
        setLoginError(result.error || 'That passcode didn’t match. Try again.');
        return;
      }
      succeeded = true;
      setLoginPasscode('');
      // Keep modal open in "Opening your Haven…" state until bootstrap flips needsAuth -> false (zero flash!)
    } finally {
      if (!succeeded) setLoginBusy(false);
    }
  };

  const handleResetRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onRequestPasswordReset || resetBusy) return;
    const cleanEmail = resetEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setResetError('Please enter the email address you use for Haven.');
      return;
    }
    setResetBusy(true);
    setResetError(null);
    setResetNotice(null);
    try {
      const result = await onRequestPasswordReset(cleanEmail);
      if (!result.ok) {
        setResetError(result.error || 'Could not send a reset code right now. Please try again.');
        return;
      }
      setResetEmail(cleanEmail);
      setResetNotice(
        result.message ||
          'If an account exists for that email, we’ve sent a one-time reset code. Check your inbox (and spam).'
      );
      setAuthModalView('reset_confirm');
    } finally {
      setResetBusy(false);
    }
  };

  const handleResetConfirmSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onConfirmPasswordReset || resetBusy) return;
    const cleanEmail = resetEmail.trim();
    const cleanCode = resetCode.trim();
    const cleanPass = resetNewPasscode.trim();
    if (!cleanEmail) {
      setResetError('Please enter your email address.');
      return;
    }
    if (!cleanCode) {
      setResetError('Please enter the reset code from your email or host.');
      return;
    }
    if (cleanPass.length < 6 || cleanPass.length > 64) {
      setResetError('Please choose a new passcode that is 6–64 characters long.');
      return;
    }
    setResetBusy(true);
    setResetError(null);
    let succeeded = false;
    try {
      const result = await onConfirmPasswordReset({
        email: cleanEmail,
        code: cleanCode,
        newPasscode: cleanPass,
      });
      if (!result.ok) {
        setResetError(result.error || 'That reset code didn’t work. Double-check or request a new code.');
        return;
      }
      succeeded = true;
      setResetCode('');
      setResetNewPasscode('');
      // Keep modal open until bootstrap flips needsAuth -> false (zero flash!)
    } finally {
      if (!succeeded) setResetBusy(false);
    }
  };

  const handleFinish = async () => {
    if (enteringChat) return;
    setEnteringChat(true);
    await new Promise((r) => window.setTimeout(r, 600));
    try {
      await onSaveProfile({
        userName: cleanUser,
        assistantName: cleanAssistant,
        avatarStyle,
        textSize,
        onboardingCompleted: true,
      });
    } catch {
      // App already shows a clear error banner
    } finally {
      setEnteringChat(false);
    }
  };

  const handlePickBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_ONBOARDING_BACKUP_BYTES) {
      setRestoreJson('');
      setRestoreFileName('');
      setRestoreErr('That file is too large — please choose a valid .haven backup file (under 10 MB).');
      return;
    }
    try {
      const text = await file.text();
      setRestoreFileName(file.name);
      setRestoreErr(null);
      setRestoreJson(text);
    } catch {
      setRestoreJson('');
      setRestoreFileName('');
      setRestoreErr('Could not read that file — please try choosing it again.');
    }
  };

  const handleRestoreSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreJson || !restorePhrase.trim() || restoreBusy) return;
    setRestoreBusy(true);
    setRestoreErr(null);
    try {
      type RestorePayload = {
        profile?: UserProfile;
        memory?: MemoryItem[];
        brain?: import('../types').BrainSnapshot;
        activity?: import('../types').ActivityItem[];
        audit?: import('../types').PrivacyAuditEntry[];
        ideas?: import('../types').HavenIdea[];
        vault?: VaultEntryMeta[];
        connectors?: ConnectorsSnapshot;
        integrations?: IntegrationReadiness;
        messages?: ChatMessage[];
        error?: string;
      };
      let data: RestorePayload = {};
      if (authedFetch) {
        const res = await authedFetch<RestorePayload>(
          '/api/backup/restore',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ passphrase: restorePhrase.trim(), backupJson: restoreJson }),
          },
          'Could not restore that backup.'
        );
        if (res.stale) return;
        if (!res.ok || !res.data.profile) {
          setRestoreErr(res.error || 'Could not restore that backup.');
          return;
        }
        data = res.data;
      } else {
        const res = await apiFetch('/api/backup/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passphrase: restorePhrase.trim(), backupJson: restoreJson }),
        });
        data = (await res.json().catch(() => ({}))) as RestorePayload;
        if (!res.ok || !data.profile) {
          const rawErr = typeof data.error === 'string' ? data.error : '';
          setRestoreErr(
            rawErr === 'pin_required' || res.status === 401
              ? 'Your session expired — please sign in again.'
              : rawErr === 'rate_limited' || res.status === 429
                ? 'Too many attempts — please wait a moment and try again.'
                : rawErr || 'Could not restore that backup.'
          );
          return;
        }
      }
      onBackupRestored({
        profile: { ...data.profile!, onboardingCompleted: true },
        memory: data.memory || [],
        brain: data.brain,
        activity: Array.isArray(data.activity) ? data.activity : [],
        audit: Array.isArray(data.audit) ? data.audit : [],
        ideas: Array.isArray(data.ideas) ? data.ideas : [],
        vault: data.vault || [],
        connectors: data.connectors || { connectors: [], nudgedKeys: [] },
        integrations: data.integrations,
        messages: Array.isArray(data.messages) ? data.messages : undefined,
      });
      setRestoreModalOpen(false);
      setRestorePhrase('');
      setShowRestorePhrase(false);
      setRestoreJson('');
      setRestoreFileName('');
      await onSaveProfile({ onboardingCompleted: true }).catch(() => {});
    } catch {
      setRestoreErr('Could not restore backup right now.');
    } finally {
      setRestoreBusy(false);
    }
  };

  const storySourceIcon = (id: DemoId) => {
    if (id === 'appointments') return <Mail className="w-3.5 h-3.5 text-[#146C4B] shrink-0" />;
    if (id === 'reminders') return <Bell className="w-3.5 h-3.5 text-[#146C4B] shrink-0" />;
    return <Receipt className="w-3.5 h-3.5 text-[#146C4B] shrink-0" />;
  };

  const storyTileIcon = (id: DemoId) => {
    if (id === 'appointments') return <Calendar className="w-[18px] h-[18px] text-[#146C4B]" />;
    if (id === 'reminders') return <Bell className="w-[18px] h-[18px] text-[#B45309]" />;
    return <Receipt className="w-[18px] h-[18px] text-[#0F766E]" />;
  };

  return (
    <div className="relative h-[100dvh] w-full overflow-hidden flex flex-col bg-[#FAF8F4] pt-[env(safe-area-inset-top)]">
      {/* Quiet Museum-Grade Warm Porcelain Backdrop */}
      <EditorialBackdrop step={step} avatarStyle={avatarStyle} />

      {/* Smooth Transition Overlay into Chat */}
      {enteringChat && (
        <div className="animate-welcome-bloom fixed inset-0 z-50 bg-[#FAF8F4]/95 backdrop-blur-xl flex flex-col items-center justify-center text-center px-8">
          <div className="mb-5 animate-companion-pop">
            <HavenAvatar size="xl" styleVariant={avatarStyle} mood="thinking" />
          </div>
          <h2 className="font-display font-bold text-[1.875rem] text-[#1C1917] leading-tight">
            {cleanUser ? `Welcome, ${cleanUser}` : `Welcome to ${cleanAssistant}`}
          </h2>
          <p className="text-[1rem] text-[#57534E] mt-2">Opening your private chat…</p>
        </div>
      )}

      {/* Guaranteed Zero-Overflow Header */}
      <header className="relative z-20 shrink-0 w-full max-w-[1060px] mx-auto px-4 sm:px-8 pt-2.5 sm:pt-5 pb-1.5 sm:pb-2 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          {step === 1 ? (
            <div className="inline-flex items-center gap-2.5 min-w-0">
              <HavenSquircleMark size="sm" />
              <span className="text-[1.0625rem] font-bold tracking-[-0.02em] text-[#1C1917]">Haven</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setStep((s) => Math.max(1, s - 1))}
              className="min-h-[44px] px-3.5 rounded-full bg-white hover:bg-[#F5F2EB] border border-black/[0.08] text-[#1C1917] inline-flex items-center justify-center gap-1.5 text-[0.90625rem] font-semibold shadow-2xs transition active:scale-[0.97] shrink-0"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" />
              <span>Back</span>
            </button>
          )}

          {/* Right Controls: Returning-User Sign In Pill (when guest) + Text-Size Toggle */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {needsAuth && (
              <button
                type="button"
                onClick={() => {
                  setLoginError(null);
                  setSignInOpen(true);
                }}
                className="min-h-[44px] px-3.5 sm:px-4 rounded-full bg-white hover:bg-[#F5F2EB] border border-black/[0.1] text-[#1C1917] text-[0.875rem] font-semibold shadow-2xs whitespace-nowrap transition active:scale-[0.97]"
              >
                Sign in
              </button>
            )}

            <div
              className="inline-flex items-center p-1 rounded-full bg-[#ECE8DF] border border-black/[0.05] shrink-0"
              role="group"
              aria-label="Reading text size"
            >
              <button
                type="button"
                onClick={() => handleSelectTextSize('normal')}
                className={`min-h-[44px] px-2.5 sm:px-3.5 rounded-full text-[0.84375rem] font-semibold whitespace-nowrap transition outline-none focus-visible:ring-2 focus-visible:ring-[#146C4B]/50 ${
                  textSize === 'normal'
                    ? 'bg-white text-[#1C1917] shadow-xs'
                    : 'text-[#57534E] hover:text-[#1C1917]'
                }`}
              >
                <span className="sm:hidden">Aa</span>
                <span className="hidden sm:inline">Aa Standard</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectTextSize('large')}
                className={`min-h-[44px] px-2.5 sm:px-3.5 rounded-full text-[0.875rem] font-bold whitespace-nowrap transition outline-none focus-visible:ring-2 focus-visible:ring-[#146C4B]/50 ${
                  textSize === 'large'
                    ? 'bg-white text-[#146C4B] shadow-xs'
                    : 'text-[#57534E] hover:text-[#1C1917]'
                }`}
              >
                <span className="sm:hidden">AA</span>
                <span className="hidden sm:inline">AA Large</span>
              </button>
            </div>
          </div>
        </div>

        {/* Explicit Step Progress Row (Steps 2–4) */}
        {step > 1 && (
          <div className="max-w-[500px] mx-auto space-y-1.5">
            <div className="flex items-center justify-between text-[0.84375rem] font-semibold text-[#57534E]">
              <span>Step {step} of {TOTAL_STEPS}</span>
              <span>
                {step === 2 ? (needsAuth ? 'Create your private Haven' : 'Your name') : step === 3 ? 'Look & name' : 'Optional apps'}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-[#E8E3D9] overflow-hidden">
              <div
                className="h-full rounded-full bg-[#146C4B] transition-all duration-500 ease-out"
                style={{ width: `${(step / TOTAL_STEPS) * 100}%` }}
              />
            </div>
          </div>
        )}
      </header>

      {/* SCROLLABLE MAIN STAGE */}
      <main className="relative z-10 flex-1 overflow-y-auto w-full">
        <div className="min-h-full w-full max-w-[1060px] mx-auto px-4 sm:px-8 pt-2.5 sm:pt-4 pb-4 sm:pb-8 flex flex-col">
          {/* ==================== STEP 1 — EDITORIAL HERO + TACTILE STUDIO STAGE ==================== */}
          {step === 1 && (
            <div
              key="step-1"
              className="onboard-step my-auto grid grid-cols-1 lg:grid-cols-[0.98fr_1.02fr] gap-4 sm:gap-7 lg:gap-12 items-center"
            >
              {/* Left Column — Clean 2-Line Balanced Headline & Instant Clarity */}
              <div className="space-y-2.5 sm:space-y-4 lg:space-y-6 text-center lg:text-left">
                <div className="inline-flex items-center justify-center lg:justify-start gap-1.5 text-[0.8125rem] sm:text-[0.875rem] font-semibold text-[#146C4B] whitespace-nowrap">
                  <Lock className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                  <span>Private workspace · Your data stays yours</span>
                </div>

                {/* Clean 2-Line Color-Aligned Headline (Zero Mid-Line Color Split, Zero Orphan!) */}
                <h1
                  className={`animate-blur-in-1 font-display font-bold text-[#1C1917] leading-[1.08] tracking-[-0.03em] ${
                    isLarge
                      ? 'text-[1.875rem] sm:text-[2.5rem] lg:text-[2.875rem]'
                      : 'text-[1.75rem] sm:text-[2.375rem] lg:text-[2.75rem]'
                  }`}
                >
                  <span className="block">A personal assistant,</span>
                  <span className="block text-[#146C4B]">as simple as texting</span>
                </h1>

                {/* Tight 2-Line Subcopy on Both Mobile & Desktop (Zero Orphan, Non-Breaking Em-Dash!) */}
                <p
                  className={`animate-blur-in-2 text-[#44403C] leading-[1.45] sm:leading-relaxed max-w-[448px] mx-auto lg:mx-0 ${
                    isLarge ? 'text-[1.03125rem] sm:text-[1.125rem]' : 'text-[0.96875rem] sm:text-[1.09375rem]'
                  }`}
                >
                  Haven keeps up with emails, appointments, and bills&nbsp;— and always asks before acting.
                </p>

                {/* Desktop Primary CTA & Readable 14px Reassurance Row */}
                <div className="hidden lg:flex flex-col items-start gap-3.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className={`cta-sheen relative overflow-hidden min-h-[58px] px-9 rounded-full bg-[#1C1917] hover:bg-[#146C4B] text-white font-semibold shadow-[0_16px_36px_-12px_rgba(28,25,23,0.38)] transition active:scale-[0.985] inline-flex items-center justify-center gap-2.5 ${
                      isLarge ? 'text-[1.1875rem]' : 'text-[1.0625rem]'
                    }`}
                  >
                    <span>Get started</span>
                    <ArrowRight className="w-5 h-5" />
                  </button>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.875rem] font-medium text-[#57534E]">
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="w-4 h-4 text-[#146C4B] stroke-[2.5]" />
                      <span>Takes 1 minute</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="w-4 h-4 text-[#146C4B] stroke-[2.5]" />
                      <span>Nothing happens until you tap Yes</span>
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[0.8125rem] text-[#78716C]">
                    <a
                      href="./privacy.html"
                      target="_blank"
                      rel="noreferrer"
                      className="min-h-[44px] inline-flex items-center pr-2 hover:text-[#146C4B] underline-offset-2 hover:underline"
                    >
                      Privacy Policy
                    </a>
                    <span aria-hidden="true">·</span>
                    <a
                      href="./terms.html"
                      target="_blank"
                      rel="noreferrer"
                      className="min-h-[44px] inline-flex items-center px-2 hover:text-[#146C4B] underline-offset-2 hover:underline"
                    >
                      Terms
                    </a>
                  </div>
                </div>
              </div>

              {/* Right Column — Sunlit Sculpted Stone Studio Stage + Structured Product Preview */}
              <div className="animate-blur-in-3 w-full max-w-[490px] mx-auto lg:max-w-none">
                <div className="rounded-[28px] sm:rounded-[32px] bg-gradient-to-b from-[#F2EFE8] to-[#E8E3D8] ring-1 ring-inset ring-white/80 border border-[#1C1917]/[0.07] p-2.5 sm:p-5 shadow-[0_24px_60px_-28px_rgba(28,25,23,0.16)] space-y-2.5 sm:space-y-4">
                  {/* Rock-Solid Sculpted Chat Card (Zero Hollow Void, Zero Vertical Jump, Zero Ellipsis!) */}
                  <div className="rounded-[22px] sm:rounded-[24px] bg-white border border-black/[0.07] shadow-[0_20px_48px_-20px_rgba(28,25,23,0.16),0_2px_8px_-2px_rgba(28,25,23,0.05)] overflow-hidden">
                    {/* Unified Squircle Brand Header (Swaps Source Badge -> 44px Replay Pill when Done!) */}
                    <div className="px-3.5 sm:px-5 py-2.5 sm:py-3.5 min-h-[60px] border-b border-black/[0.06] flex items-center justify-between gap-2 bg-[#FDFCFA]">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <HavenSquircleMark size="sm" thinking={demoStage === 'working'} />
                        <div className="min-w-0">
                          <div className="text-[0.9375rem] font-bold text-[#1C1917] leading-tight">
                            Haven
                          </div>
                          <div className="text-[0.8125rem] font-medium text-[#57534E] leading-tight whitespace-nowrap">
                            {demoStage === 'working' ? activeStory.workingLabel : 'Private assistant'}
                          </div>
                        </div>
                      </div>

                      {demoStage === 'done' || demoStage === 'dismissed' ? (
                        <button
                          type="button"
                          onClick={handleReplayDemo}
                          className="min-h-[44px] px-3 rounded-full bg-[#F5F2EB] hover:bg-[#EAE5DA] text-[0.84375rem] font-semibold text-[#1C1917] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition active:scale-[0.97]"
                        >
                          <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                          <span>Replay</span>
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-[#F5F2EB] text-[0.78125rem] font-semibold text-[#44403C] whitespace-nowrap shrink-0">
                          {storySourceIcon(activeStory.id)}
                          <span>{activeStory.sourceLabel}</span>
                        </span>
                      )}
                    </div>

                    {/* Rock-Solid Conversation Body (Equalized Height Across Prompt/Done & All 3 Tabs — ZERO Shift!) */}
                    <div className="px-3.5 sm:px-5 py-3 sm:py-4 min-h-[214px] sm:min-h-[228px] flex flex-col justify-between gap-2.5 sm:gap-3">
                      <div key={activeStory.id} className="animate-scene-in space-y-2.5 sm:space-y-3">
                        {/* Primary Message Bubble */}
                        {activeStory.mode === 'proactive' ? (
                          <div
                            className={`rounded-[18px] sm:rounded-[20px] rounded-tl-[6px] bg-[#F4F1EA] text-[#1C1917] px-3.5 sm:px-4 py-2.5 sm:py-3 leading-snug font-medium ${
                              isLarge ? 'text-[1rem] sm:text-[1.03125rem]' : 'text-[0.90625rem] sm:text-[0.9375rem]'
                            }`}
                          >
                            {activeStory.firstBubble}
                          </div>
                        ) : (
                          <div className="flex justify-end">
                            <div
                              className={`max-w-[92%] rounded-[18px] sm:rounded-[20px] rounded-br-[6px] bg-[#146C4B] text-white px-3.5 sm:px-4 py-2.5 sm:py-3 leading-snug font-medium ${
                                isLarge ? 'text-[1rem] sm:text-[1.03125rem]' : 'text-[0.90625rem] sm:text-[0.9375rem]'
                              }`}
                            >
                              {activeStory.firstBubble}
                            </div>
                          </div>
                        )}

                        {/* Tactile Structured Preview Tile (Fills Card with Real Product Craft Before Tap!) */}
                        {demoStage === 'prompt' && (
                          <div className="rounded-[16px] sm:rounded-[18px] bg-[#FAF8F5] border border-black/[0.07] px-3.5 sm:px-4 py-2.5 sm:py-3 flex items-center gap-3">
                            <div className="h-9 w-9 sm:h-10 sm:w-10 rounded-xl sm:rounded-2xl bg-white border border-black/[0.06] flex items-center justify-center shrink-0 shadow-2xs">
                              {storyTileIcon(activeStory.id)}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div
                                className={`font-bold text-[#1C1917] leading-snug ${
                                  isLarge ? 'text-[0.9375rem] sm:text-[0.96875rem]' : 'text-[0.90625rem]'
                                }`}
                              >
                                {activeStory.detailTitle}
                              </div>
                              <div
                                className={`text-[#57534E] leading-snug ${
                                  isLarge ? 'text-[0.875rem] sm:text-[0.90625rem]' : 'text-[0.84375rem]'
                                }`}
                              >
                                {activeStory.detailSub}
                              </div>
                            </div>
                          </div>
                        )}

                        {/* 2-Way User Reply Bubble when Confirmed */}
                        {activeStory.mode === 'proactive' && (demoStage === 'working' || demoStage === 'done') && (
                          <div className="animate-scene-in flex justify-end">
                            <div
                              className={`rounded-[16px] rounded-br-[5px] bg-[#146C4B] text-white px-3.5 py-1.5 sm:py-2 font-semibold shadow-2xs ${
                                isLarge ? 'text-[0.9375rem] sm:text-[0.96875rem]' : 'text-[0.875rem]'
                              }`}
                            >
                              {activeStory.userReplyBubble}
                            </div>
                          </div>
                        )}

                        {/* Working Typing Indicator */}
                        {demoStage === 'working' && (
                          <div className="animate-scene-in flex items-center gap-2 px-3.5 py-2.5 rounded-[18px] rounded-tl-[6px] bg-[#F4F1EA] w-fit">
                            <span className="h-2 w-2 rounded-full bg-[#146C4B]/70 typing-dot" />
                            <span className="h-2 w-2 rounded-full bg-[#146C4B]/70 typing-dot" />
                            <span className="h-2 w-2 rounded-full bg-[#146C4B]/70 typing-dot" />
                          </div>
                        )}

                        {/* Crisp Forest-Green Confirmed Receipt Card */}
                        {demoStage === 'done' && (
                          <div className="animate-scene-in rounded-[16px] sm:rounded-[18px] bg-[#ECF6F0] border border-[#146C4B]/22 px-3.5 sm:px-4 py-2.5 sm:py-3 flex items-start gap-2.5">
                            <CheckCircle2 className="w-5 h-5 text-[#146C4B] shrink-0 mt-0.5 animate-spring-pop" />
                            <div className="min-w-0">
                              <div
                                className={`font-bold text-[#0E4A33] leading-snug ${
                                  isLarge ? 'text-[0.9375rem] sm:text-[0.96875rem]' : 'text-[0.90625rem]'
                                }`}
                              >
                                {activeStory.receiptTitle}
                              </div>
                              <div
                                className={`text-[#17573E] leading-snug mt-0.5 ${
                                  isLarge ? 'text-[0.875rem]' : 'text-[0.84375rem]'
                                }`}
                              >
                                {activeStory.receiptDetail}
                              </div>
                            </div>
                          </div>
                        )}

                        {/* Dismissed State */}
                        {demoStage === 'dismissed' && (
                          <div className="animate-scene-in rounded-[16px] rounded-tl-[6px] bg-[#F4F1EA] text-[#44403C] px-3.5 sm:px-4 py-2.5 sm:py-3 text-[0.90625rem] leading-snug">
                            {activeStory.dismissedText}
                          </div>
                        )}
                      </div>

                      {/* Tactile Action Bar (Prompt State) */}
                      {demoStage === 'prompt' && (
                        <div className={`w-full grid gap-2 ${activeStory.secondaryButton ? 'grid-cols-[0.82fr_1.18fr]' : 'grid-cols-1'}`}>
                          {activeStory.secondaryButton && (
                            <button
                              type="button"
                              onClick={handleDismissDemo}
                              className="min-h-[46px] sm:min-h-[48px] px-3 rounded-full bg-[#F3F0E8] hover:bg-[#E7E3D8] text-[#1C1917] text-[0.90625rem] font-semibold transition"
                            >
                              {activeStory.secondaryButton}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={handleApproveDemo}
                            className="min-h-[46px] sm:min-h-[48px] px-4 rounded-full bg-[#146C4B] hover:bg-[#0F553B] text-white text-[0.90625rem] font-semibold shadow-[0_8px_20px_-6px_rgba(20,108,75,0.45)] flex items-center justify-center gap-1.5 transition active:scale-[0.98]"
                          >
                            <Check className="w-4 h-4 stroke-[2.6] shrink-0" />
                            <span>{activeStory.primaryButton}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Proportional De-Escalated Scenario Switcher (Elevated White Pill on Recessed Stone — ZERO Black-Pill Conflict, ZERO Clip on 390px!) */}
                  <div className="space-y-1.5 sm:space-y-2">
                    <div className="text-center text-[0.8125rem] font-medium text-[#57534E]">
                      Try another example
                    </div>
                    <div
                      role="tablist"
                      aria-label="Try examples of how Haven helps"
                      className="flex items-center gap-1 p-1 rounded-full bg-[#DFD9CC]/85 border border-black/[0.05]"
                    >
                      {PRODUCT_STORIES.map((story, idx) => {
                        const active = idx === storyIdx;
                        return (
                          <button
                            key={story.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => handleSelectStory(idx)}
                            className={`flex-auto min-h-[44px] px-3 sm:px-4 rounded-full font-semibold text-[0.84375rem] sm:text-[0.875rem] whitespace-nowrap transition outline-none focus-visible:ring-2 focus-visible:ring-[#146C4B]/50 ${
                              active
                                ? 'bg-white text-[#1C1917] shadow-sm'
                                : 'text-[#57534E] hover:text-[#1C1917]'
                            }`}
                          >
                            {story.tabLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ==================== STEP 2 — NAME & PRIVATE WORKSPACE CREATION ==================== */}
          {step === 2 && (
            <div key="step-2" className="onboard-step w-full max-w-[480px] mx-auto my-auto">
              <div className="rounded-[32px] bg-white border border-black/[0.07] shadow-[0_26px_65px_-22px_rgba(28,25,23,0.12)] p-6 sm:p-8 text-center space-y-5">
                <div className="flex justify-center">
                  <HavenAvatar size="xl" styleVariant={avatarStyle} mood={cleanUser ? 'thinking' : 'idle'} />
                </div>

                <div className="space-y-1.5">
                  <h1
                    className={`font-display font-bold text-[#1C1917] leading-tight ${
                      isLarge ? 'text-[1.875rem]' : 'text-[1.6875rem] sm:text-[1.875rem]'
                    }`}
                  >
                    {cleanUser ? `Nice to meet you, ${cleanUser}` : 'What should Haven call you?'}
                  </h1>
                  <p className={`text-[#57534E] leading-relaxed ${isLarge ? 'text-[1.0625rem]' : 'text-[0.96875rem]'}`}>
                    {needsAuth
                      ? 'Add your email and a private passcode so your chats, emails, and saved accounts stay completely private to you.'
                      : 'Your first name — or skip if you’d rather not share.'}
                  </p>
                </div>

                <form onSubmit={(e) => void handleStep2Submit(e)} className="space-y-3 text-left">
                  {regError && (
                    <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-[0.875rem] text-rose-700 flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{regError}</span>
                    </div>
                  )}

                  <div>
                    <label htmlFor="onboard-user-name" className={`block font-semibold text-[#57534E] mb-1 pl-1 ${isLarge ? 'text-[0.90625rem]' : 'text-[0.78125rem]'}`}>
                      First name
                    </label>
                    <input
                      id="onboard-user-name"
                      type="text"
                      required={needsAuth}
                      autoComplete="given-name"
                      value={userName}
                      onChange={(e) => {
                        userEditedProfileRef.current = true;
                        setUserName(e.target.value);
                        if (regError) setRegError(null);
                      }}
                      placeholder="Your first name"
                      maxLength={40}
                      className={`w-full ${needsAuth ? 'px-4 py-3.5 text-[1.125rem]' : 'text-center px-5 py-4 text-[1.375rem]'} rounded-[20px] bg-[#F6F4EE] focus:bg-white border-2 border-black/[0.08] focus:border-[#146C4B] font-bold text-[#1C1917] placeholder:text-[#A8A29E] outline-none transition ${
                        isLarge && !needsAuth ? 'text-[1.5rem]' : ''
                      }`}
                    />
                  </div>

                  {needsAuth && (
                    <>
                      <div>
                        <label htmlFor="onboard-email" className={`block font-semibold text-[#57534E] mb-1 pl-1 ${isLarge ? 'text-[0.90625rem]' : 'text-[0.78125rem]'}`}>
                          Email address
                        </label>
                        <input
                          id="onboard-email"
                          name="email"
                          type="email"
                          inputMode="email"
                          required
                          autoComplete="email"
                          value={regHandle}
                          onChange={(e) => {
                            setRegHandle(e.target.value);
                            if (regError) setRegError(null);
                          }}
                          placeholder="you@gmail.com"
                          className="w-full px-4 py-3.5 rounded-[18px] bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] text-[1rem] text-[#1C1917] placeholder:text-[#A8A29E] outline-none transition"
                        />
                      </div>
                      <div>
                        <label htmlFor="onboard-passcode" className={`block font-semibold text-[#57534E] mb-1 pl-1 ${isLarge ? 'text-[0.90625rem]' : 'text-[0.78125rem]'}`}>
                          Private passcode
                        </label>
                        <div className="flex items-center rounded-[18px] bg-[#F6F4EE] focus-within:bg-white border border-black/[0.1] focus-within:border-[#146C4B] pr-1.5 transition">
                          <input
                            id="onboard-passcode"
                            name="password"
                            type={showRegPasscode ? 'text' : 'password'}
                            required
                            minLength={6}
                            maxLength={64}
                            autoComplete="new-password"
                            value={regPasscode}
                            onChange={(e) => {
                              setRegPasscode(e.target.value);
                              if (regError) setRegError(null);
                            }}
                            placeholder="At least 6 characters"
                            className="flex-1 min-w-0 px-4 py-3.5 bg-transparent text-[1rem] text-[#1C1917] placeholder:text-[#A8A29E] outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowRegPasscode((v) => !v)}
                            className="shrink-0 min-h-[44px] px-3 rounded-xl text-[0.84375rem] font-semibold text-[#57534E] hover:bg-black/[0.05] transition"
                            aria-label={showRegPasscode ? 'Hide private passcode' : 'Show private passcode'}
                          >
                            {showRegPasscode ? 'Hide' : 'Show'}
                          </button>
                        </div>
                      </div>
                    </>
                  )}

                  <div className="space-y-2 pt-1.5">
                    <button
                      type="submit"
                      disabled={
                        regBusy ||
                        (needsAuth &&
                          (!cleanUser || !regHandle.includes('@') || regPasscode.trim().length < 6))
                      }
                      className={`cta-sheen relative overflow-hidden w-full min-h-[54px] rounded-full text-white font-semibold shadow-[0_14px_30px_-10px_rgba(28,25,23,0.34)] disabled:bg-black/[0.12] disabled:text-zinc-500 disabled:shadow-none transition active:scale-[0.985] flex items-center justify-center gap-2 ${
                        cleanUser ? 'bg-[#146C4B] hover:bg-[#0F553B]' : 'bg-[#1C1917] hover:bg-[#146C4B]'
                      } ${isLarge ? 'text-[1.15625rem]' : 'text-[1.0625rem]'}`}
                    >
                      <span>
                        {regBusy
                          ? 'Creating your private Haven…'
                          : needsAuth
                            ? cleanUser
                              ? `Continue as ${cleanUser}`
                              : 'Create my private Haven'
                            : cleanUser
                              ? `Continue as ${cleanUser}`
                              : 'Continue'}
                      </span>
                      {!regBusy && <ArrowRight className="w-5 h-5" />}
                    </button>
                    {needsAuth ? (
                      <button
                        type="button"
                        onClick={() => {
                          setLoginError(null);
                          setSignInOpen(true);
                        }}
                        className="w-full min-h-[44px] rounded-full text-[0.90625rem] font-semibold text-[#57534E] hover:text-[#146C4B] transition"
                      >
                        Already have a Haven? Sign in
                      </button>
                    ) : (
                      !cleanUser && (
                        <button
                          type="button"
                          onClick={() => setStep(3)}
                          className="w-full min-h-[46px] rounded-full text-[0.9375rem] font-semibold text-[#57534E] hover:text-[#1C1917] transition"
                        >
                          Skip for now
                        </button>
                      )
                    )}
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* ==================== STEP 3 — PERSONALIZE COMPANION & NAME ==================== */}
          {step === 3 && (
            <div key="step-3" className="onboard-step w-full max-w-[490px] mx-auto my-auto">
              <div className="rounded-[32px] bg-white border border-black/[0.07] shadow-[0_26px_65px_-22px_rgba(28,25,23,0.12)] p-5 sm:p-7 space-y-5">
                <div className="flex flex-col items-center text-center">
                  <div key={avatarStyle} className="mb-2.5 animate-companion-pop">
                    <HavenAvatar size="xl" styleVariant={avatarStyle} mood="idle" />
                  </div>
                  <div className="text-[0.875rem] font-semibold text-[#146C4B]">
                    {cleanUser ? `${cleanUser}’s assistant` : 'Your personal assistant'}
                  </div>
                  <h1
                    className={`font-display font-bold text-[#1C1917] leading-tight mt-0.5 ${
                      isLarge ? 'text-[1.75rem]' : 'text-[1.5625rem] sm:text-[1.6875rem]'
                    }`}
                  >
                    {cleanAssistant}
                  </h1>
                </div>

                {/* 6 Perfectly Aligned Single-Line Companion Tiles */}
                <div className="grid grid-cols-3 gap-2">
                  {AVATAR_OPTIONS.map((opt) => {
                    const selected = avatarStyle === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          userEditedProfileRef.current = true;
                          setAvatarStyle(opt.id);
                        }}
                        className={`relative rounded-[18px] p-2.5 min-h-[86px] flex flex-col items-center justify-center text-center transition-all duration-200 border-2 active:scale-[0.96] ${
                          selected
                            ? 'bg-[#ECF6F0] border-[#146C4B] shadow-2xs'
                            : 'bg-[#F6F4EE] hover:bg-white border-transparent hover:border-black/[0.12]'
                        }`}
                      >
                        {selected && (
                          <span className="animate-spring-pop absolute top-1.5 right-1.5 h-5 w-5 rounded-full bg-[#146C4B] text-white flex items-center justify-center">
                            <Check className="w-3 h-3 stroke-[2.8]" />
                          </span>
                        )}
                        <HavenAvatar size="sm" styleVariant={opt.id} mood="idle" />
                        <span
                          className={`font-semibold text-[#1C1917] mt-1.5 leading-none whitespace-nowrap ${
                            isLarge ? 'text-[0.90625rem]' : 'text-[0.875rem]'
                          }`}
                        >
                          {opt.name}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Assistant Name Input */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="onboard-assistant-name"
                    className={`block font-semibold text-[#1C1917] ${isLarge ? 'text-[1.03125rem]' : 'text-[0.9375rem]'}`}
                  >
                    Assistant’s name
                  </label>
                  <input
                    id="onboard-assistant-name"
                    type="text"
                    value={assistantName}
                    onChange={(e) => {
                      userEditedProfileRef.current = true;
                      setAssistantName(e.target.value);
                    }}
                    placeholder="Haven"
                    maxLength={32}
                    className={`w-full px-4 py-3 rounded-2xl bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] font-semibold text-[#1C1917] placeholder:text-[#A8A29E] outline-none transition ${
                      isLarge ? 'text-[1.125rem]' : 'text-[1rem]'
                    }`}
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setStep(4)}
                  className={`cta-sheen relative overflow-hidden w-full min-h-[54px] rounded-full bg-[#1C1917] hover:bg-[#146C4B] text-white font-semibold shadow-[0_14px_30px_-10px_rgba(28,25,23,0.34)] transition active:scale-[0.985] flex items-center justify-center gap-2 ${
                    isLarge ? 'text-[1.15625rem]' : 'text-[1.0625rem]'
                  }`}
                >
                  <span>Continue</span>
                  <ArrowRight className="w-5 h-5" />
                </button>
              </div>
            </div>
          )}

          {/* ==================== STEP 4 — OFFICIAL CONNECTIONS & RECOVERY ==================== */}
          {step === 4 && (
            <div key="step-4" className="onboard-step w-full max-w-[510px] mx-auto my-auto">
              <div className="rounded-[32px] bg-white border border-black/[0.07] shadow-[0_26px_65px_-22px_rgba(28,25,23,0.12)] p-5 sm:p-7 space-y-4">
                <div className="text-center space-y-1">
                  <h1
                    className={`font-display font-bold text-[#1C1917] leading-tight ${
                      isLarge ? 'text-[1.75rem]' : 'text-[1.5625rem] sm:text-[1.6875rem]'
                    }`}
                  >
                    Connect what’s helpful
                  </h1>
                  <p className={`text-[#57534E] leading-snug ${isLarge ? 'text-[1.03125rem]' : 'text-[0.9375rem]'}`}>
                    Optional — link Google or your bank securely in seconds, or skip straight to chat.
                  </p>
                </div>

                <div className="space-y-2.5">
                  {/* Google */}
                  <button
                    type="button"
                    onClick={() => setConnectModal('google')}
                    className={`w-full min-h-[72px] px-3.5 py-3 rounded-[20px] flex items-center justify-between gap-3 text-left transition border-2 active:scale-[0.99] ${
                      googleConnected
                        ? 'bg-[#ECF6F0] border-[#146C4B]'
                        : 'bg-[#F6F4EE] hover:bg-white border-transparent hover:border-black/[0.12]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="h-10 w-10 rounded-2xl bg-white border border-black/[0.07] flex items-center justify-center shrink-0 shadow-2xs">
                        <GoogleLogoMark className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className={`font-semibold text-[#1C1917] ${isLarge ? 'text-[1.03125rem]' : 'text-[0.96875rem]'}`}>
                          Google
                        </div>
                        <div className="text-[0.84375rem] text-[#57534E] leading-snug">
                          {googleConnected
                            ? gmailConnector?.sourceLabel || calConnector?.sourceLabel || 'Calendar & Gmail linked'
                            : 'Calendar & Gmail · Add events & send email'}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`min-h-[38px] px-3.5 rounded-full text-[0.84375rem] font-semibold inline-flex items-center gap-1 shrink-0 ${
                        googleConnected
                          ? 'bg-white text-[#146C4B] border border-[#146C4B]/25'
                          : 'bg-[#1C1917] text-white'
                      }`}
                    >
                      {googleConnected ? (
                        <>
                          <Check className="w-3.5 h-3.5 stroke-[2.8]" />
                          <span>Linked</span>
                        </>
                      ) : (
                        <span>Connect</span>
                      )}
                    </span>
                  </button>

                  {/* Banks & Cards */}
                  <button
                    type="button"
                    onClick={() => setConnectModal('plaid')}
                    className={`w-full min-h-[72px] px-3.5 py-3 rounded-[20px] flex items-center justify-between gap-3 text-left transition border-2 active:scale-[0.99] ${
                      banksConnected
                        ? 'bg-[#ECF6F0] border-[#146C4B]'
                        : 'bg-[#F6F4EE] hover:bg-white border-transparent hover:border-black/[0.12]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div
                        className={`h-10 w-10 rounded-2xl flex items-center justify-center shrink-0 ${
                          banksConnected ? 'bg-[#146C4B] text-white' : 'bg-white text-[#1C1917] border border-black/[0.06]'
                        }`}
                      >
                        <Landmark className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className={`font-semibold text-[#1C1917] ${isLarge ? 'text-[1.03125rem]' : 'text-[0.96875rem]'}`}>
                          Banks &amp; Cards
                        </div>
                        <div className="text-[0.84375rem] text-[#57534E] leading-snug">
                          {plaidConnector?.connected
                            ? `Linked · ${plaidConnector.itemCount} transactions`
                            : savedBanks.length > 0
                              ? `${savedBanks.length} connected privately`
                              : integrations.plaidConfigured
                                ? 'Bills & charges · Bank-grade via Plaid'
                                : 'Chase, Vanguard, Capital One & more'}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`min-h-[38px] px-3.5 rounded-full text-[0.84375rem] font-semibold inline-flex items-center gap-1 shrink-0 ${
                        banksConnected
                          ? 'bg-white text-[#146C4B] border border-[#146C4B]/25'
                          : 'bg-[#1C1917] text-white'
                      }`}
                    >
                      {banksConnected ? (
                        <>
                          <Check className="w-3.5 h-3.5 stroke-[2.8]" />
                          <span>{plaidConnector?.connected ? 'Linked' : 'Manage'}</span>
                        </>
                      ) : (
                        <span>Connect</span>
                      )}
                    </span>
                  </button>

                  {/* Apple Calendar */}
                  <button
                    type="button"
                    onClick={() => setConnectModal('apple')}
                    className={`w-full min-h-[72px] px-3.5 py-3 rounded-[20px] flex items-center justify-between gap-3 text-left transition border-2 active:scale-[0.99] ${
                      appleCalConnected
                        ? 'bg-[#ECF6F0] border-[#146C4B]'
                        : 'bg-[#F6F4EE] hover:bg-white border-transparent hover:border-black/[0.12]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div
                        className={`h-10 w-10 rounded-2xl flex items-center justify-center shrink-0 ${
                          appleCalConnected ? 'bg-[#146C4B] text-white' : 'bg-[#FFF0EE] text-[#C9483B]'
                        }`}
                      >
                        <Calendar className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className={`font-semibold text-[#1C1917] ${isLarge ? 'text-[1.03125rem]' : 'text-[0.96875rem]'}`}>
                          Apple Calendar
                        </div>
                        <div className="text-[0.84375rem] text-[#57534E] leading-snug">
                          {appleCalConnected
                            ? `${calConnector?.sourceLabel || 'Apple Calendar'} · ${calConnector?.itemCount || 0} events`
                            : 'Apple Calendar share link (view-only · use Google to edit)'}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`min-h-[38px] px-3.5 rounded-full text-[0.84375rem] font-semibold inline-flex items-center gap-1 shrink-0 ${
                        appleCalConnected
                          ? 'bg-white text-[#146C4B] border border-[#146C4B]/25'
                          : 'bg-[#1C1917] text-white'
                      }`}
                    >
                      {appleCalConnected ? (
                        <>
                          <Check className="w-3.5 h-3.5 stroke-[2.8]" />
                          <span>Linked</span>
                        </>
                      ) : (
                        <span>Connect</span>
                      )}
                    </span>
                  </button>
                </div>

                {/* Readable 14px Device Portability Note + Single-Line Restore Button */}
                <div className="pt-2.5 border-t border-black/[0.06] space-y-1">
                  <div className="flex items-start gap-2 text-[0.875rem] text-[#57534E] leading-snug">
                    <Lock className="w-4 h-4 text-[#146C4B] shrink-0 mt-0.5" />
                    <span>
                      Everything stays encrypted in your private workspace — save a Recovery Backup anytime under{' '}
                      <strong className="text-[#1C1917]">Menu &rarr; Privacy &amp; Account</strong>.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setRestoreErr(null);
                      setRestoreModalOpen(true);
                    }}
                    className="min-h-[46px] pl-6 inline-flex items-center gap-2 text-[0.875rem] font-semibold text-[#146C4B] hover:underline whitespace-nowrap"
                  >
                    <Upload className="w-4 h-4 shrink-0" />
                    <span>Restore from another device</span>
                  </button>
                </div>

                {/* Primary Finish CTA */}
                <button
                  type="button"
                  disabled={enteringChat}
                  onClick={() => void handleFinish()}
                  className={`cta-sheen relative overflow-hidden w-full min-h-[56px] rounded-full text-white font-semibold transition active:scale-[0.985] flex items-center justify-center gap-2 ${
                    connectedCount > 0
                      ? 'bg-[#146C4B] hover:bg-[#0F553B] shadow-[0_14px_34px_-10px_rgba(20,108,75,0.48)]'
                      : 'bg-[#1C1917] hover:bg-[#146C4B] shadow-[0_14px_34px_-10px_rgba(28,25,23,0.38)]'
                  } ${isLarge ? 'text-[1.15625rem]' : 'text-[1.0625rem]'}`}
                >
                  <span>
                    {connectedCount > 0
                      ? `Start chatting with ${cleanAssistant}`
                      : 'Skip for now — start chatting'}
                  </span>
                  <ArrowRight className="w-5 h-5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Mobile Sticky Bottom CTA for Step 1 */}
      {step === 1 && (
        <footer className="lg:hidden relative z-20 shrink-0 w-full max-w-[540px] mx-auto px-5 pt-2.5 pb-[max(1.5rem,env(safe-area-inset-bottom))] bg-[#FAF8F4]/95 backdrop-blur-md border-t border-black/[0.06] space-y-2">
          <button
            type="button"
            onClick={() => setStep(2)}
            className={`cta-sheen relative overflow-hidden w-full min-h-[56px] rounded-full bg-[#1C1917] hover:bg-[#146C4B] text-white font-semibold shadow-[0_14px_32px_-10px_rgba(28,25,23,0.4)] transition active:scale-[0.985] flex items-center justify-center gap-2 ${
              isLarge ? 'text-[1.15625rem]' : 'text-[1.0625rem]'
            }`}
          >
            <span>Get started</span>
            <ArrowRight className="w-5 h-5" />
          </button>
          <div className="flex flex-wrap items-center justify-center gap-x-1 text-[0.8125rem] font-medium text-[#57534E]">
            <span className="min-h-[44px] inline-flex items-center gap-1 pr-1.5">
              <Check className="w-3.5 h-3.5 text-[#146C4B] stroke-[2.5]" />
              <span>Takes 1 minute</span>
            </span>
            <span aria-hidden="true">·</span>
            <a
              href="./privacy.html"
              target="_blank"
              rel="noreferrer"
              className="min-h-[44px] inline-flex items-center px-2.5 hover:text-[#146C4B] underline-offset-2 hover:underline"
            >
              Privacy
            </a>
            <span aria-hidden="true">·</span>
            <a
              href="./terms.html"
              target="_blank"
              rel="noreferrer"
              className="min-h-[44px] inline-flex items-center px-2.5 hover:text-[#146C4B] underline-offset-2 hover:underline"
            >
              Terms
            </a>
          </div>
        </footer>
      )}

      {/* Returning-User Sign In & Password Reset Modal (Clean Glass Dialog Over Editorial Backdrop!) */}
      {signInOpen && needsAuth && (
        <div
          className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center bg-[#141416]/45 backdrop-blur-[5px] p-0 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !loginBusy && !resetBusy) setSignInOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-label={authModalView === 'signin' ? 'Sign in to Haven' : 'Reset your Haven passcode'}
        >
          <div className="animate-modal w-full sm:max-w-[430px] max-h-[90dvh] flex flex-col overflow-hidden rounded-t-[30px] sm:rounded-[30px] bg-white shadow-[0_32px_90px_-16px_rgba(0,0,0,0.34)] border border-black/[0.07]">
            <div className="flex items-start justify-between gap-3 px-6 pt-6 pb-3 sm:px-7 sm:pt-7 shrink-0">
              <div className="flex items-center gap-3">
                <HavenAvatar size="md" styleVariant={avatarStyle} mood="idle" />
                <div>
                  <h2 className="font-display font-bold text-[1.375rem] text-[#1C1917] leading-tight">
                    {authModalView === 'signin' ? 'Sign in to Haven' : 'Reset your passcode'}
                  </h2>
                  <p className="text-[0.875rem] text-[#57534E] mt-0.5">
                    {authModalView === 'signin'
                      ? 'Welcome back — unlock your private workspace.'
                      : authModalView === 'reset_request'
                        ? 'We’ll send a one-time reset code to your email.'
                        : 'Enter your one-time code and pick a new passcode.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={loginBusy || resetBusy}
                onClick={() => setSignInOpen(false)}
                className="h-11 w-11 rounded-full bg-black/[0.06] hover:bg-black/[0.11] text-[#1C1917] flex items-center justify-center shrink-0 disabled:opacity-40"
                aria-label="Close sign in"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-6 sm:px-7 pt-1 space-y-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
            {authModalView === 'signin' ? (
              <>
                {loginError && (
                  <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-[0.875rem] text-rose-700 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{loginError}</span>
                  </div>
                )}

                <form noValidate onSubmit={(e) => void handleSignInSubmit(e)} className="space-y-3">
                  <div>
                    <label htmlFor="signin-email" className={`block font-semibold text-[#57534E] mb-1 pl-1 ${isLarge ? 'text-[0.90625rem]' : 'text-[0.78125rem]'}`}>
                      Email address
                    </label>
                    <input
                      id="signin-email"
                      name="email"
                      type="email"
                      inputMode="email"
                      autoFocus
                      autoComplete="email"
                      value={loginHandle}
                      onChange={(e) => {
                        setLoginHandle(e.target.value);
                        if (loginError) setLoginError(null);
                      }}
                      placeholder="you@gmail.com"
                      className="w-full px-4 py-3.5 rounded-2xl bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] text-[1rem] text-[#1C1917] outline-none transition"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1 pl-1">
                      <label htmlFor="signin-passcode" className={`font-semibold text-[#57534E] ${isLarge ? 'text-[0.90625rem]' : 'text-[0.78125rem]'}`}>
                        Passcode
                      </label>
                      {onRequestPasswordReset && (
                        <button
                          type="button"
                          disabled={loginBusy}
                          onClick={() => {
                            setLoginError(null);
                            setResetError(null);
                            setResetNotice(null);
                            setResetEmail(loginHandle.trim());
                            setAuthModalView('reset_request');
                          }}
                          className="min-h-[44px] px-2 -my-2.5 text-[0.8125rem] font-semibold text-[#146C4B] hover:underline disabled:opacity-40"
                        >
                          Forgot passcode?
                        </button>
                      )}
                    </div>
                    <div className="flex items-center rounded-2xl bg-[#F6F4EE] focus-within:bg-white border-2 border-black/[0.1] focus-within:border-[#146C4B] pr-1.5 transition">
                      <input
                        id="signin-passcode"
                        name="password"
                        type={showLoginPasscode ? 'text' : 'password'}
                        autoComplete="current-password"
                        required
                        value={loginPasscode}
                        onChange={(e) => {
                          setLoginPasscode(e.target.value);
                          if (loginError) setLoginError(null);
                        }}
                        placeholder="Your Haven passcode"
                        className="flex-1 min-w-0 px-4 py-3.5 bg-transparent text-[1rem] text-[#1C1917] outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowLoginPasscode((v) => !v)}
                        className="shrink-0 min-h-[44px] px-3 rounded-xl text-[0.84375rem] font-semibold text-[#57534E] hover:bg-black/[0.05] transition"
                        aria-label={showLoginPasscode ? 'Hide passcode' : 'Show passcode'}
                      >
                        {showLoginPasscode ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={loginBusy || !loginPasscode.trim()}
                    className="w-full min-h-[52px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[1rem] font-semibold shadow-sm transition"
                  >
                    {loginBusy ? 'Opening your Haven…' : 'Unlock Haven'}
                  </button>
                </form>

                <button
                  type="button"
                  disabled={loginBusy}
                  onClick={() => {
                    setSignInOpen(false);
                    setStep(2);
                  }}
                  className="w-full min-h-[44px] rounded-full text-[0.875rem] font-semibold text-[#57534E] hover:text-[#146C4B] disabled:opacity-40 transition"
                >
                  New to Haven? Create a private account &rarr;
                </button>
              </>
            ) : authModalView === 'reset_request' ? (
              <>
                {resetError && (
                  <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-[0.875rem] text-rose-700 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{resetError}</span>
                  </div>
                )}

                <form noValidate onSubmit={(e) => void handleResetRequestSubmit(e)} className="space-y-3">
                  <div>
                    <label htmlFor="reset-req-email" className={`block font-semibold text-[#57534E] mb-1 pl-1 ${isLarge ? 'text-[0.90625rem]' : 'text-[0.78125rem]'}`}>
                      Account email address
                    </label>
                    <input
                      id="reset-req-email"
                      name="email"
                      type="email"
                      inputMode="email"
                      autoFocus
                      autoComplete="email"
                      required
                      value={resetEmail}
                      onChange={(e) => {
                        setResetEmail(e.target.value);
                        if (resetError) setResetError(null);
                      }}
                      placeholder="you@gmail.com"
                      className="w-full px-4 py-3.5 rounded-2xl bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] text-[1rem] text-[#1C1917] outline-none transition"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={resetBusy || !resetEmail.trim()}
                    className="w-full min-h-[52px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[1rem] font-semibold shadow-sm transition"
                  >
                    {resetBusy ? 'Sending reset code…' : 'Send reset code'}
                  </button>
                </form>

                <div className="space-y-1">
                  <button
                    type="button"
                    disabled={resetBusy}
                    onClick={() => {
                      setResetError(null);
                      setAuthModalView('reset_confirm');
                    }}
                    className="w-full min-h-[44px] rounded-full text-[0.875rem] font-semibold text-[#146C4B] hover:bg-[#EEF6F1] disabled:opacity-40 transition"
                  >
                    Already have a reset code? Enter it &rarr;
                  </button>
                  <button
                    type="button"
                    disabled={resetBusy}
                    onClick={() => {
                      setResetError(null);
                      setResetNotice(null);
                      setResetCode('');
                      setResetNewPasscode('');
                      setShowResetPasscode(false);
                      onClearInitialPasswordReset?.();
                      setAuthModalView('signin');
                    }}
                    className="w-full min-h-[44px] rounded-full text-[0.875rem] font-semibold text-[#57534E] hover:text-[#1C1917] disabled:opacity-40 transition"
                  >
                    &larr; Back to sign in
                  </button>
                </div>
              </>
            ) : (
              <>
                {resetNotice && (
                  <div className="rounded-2xl bg-[#EEF6F1] border border-[#146C4B]/20 px-3.5 py-2.5 text-[0.84375rem] text-[#0F4D36] flex items-start gap-2 leading-snug">
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#146C4B]" />
                    <span>{resetNotice}</span>
                  </div>
                )}
                {resetError && (
                  <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-[0.875rem] text-rose-700 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{resetError}</span>
                  </div>
                )}

                <form noValidate onSubmit={(e) => void handleResetConfirmSubmit(e)} className="space-y-3">
                  <div>
                    <label htmlFor="reset-confirm-email" className={`block font-semibold text-[#57534E] mb-1 pl-1 ${isLarge ? 'text-[0.90625rem]' : 'text-[0.78125rem]'}`}>
                      Account email address
                    </label>
                    <input
                      id="reset-confirm-email"
                      name="email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      required
                      value={resetEmail}
                      onChange={(e) => {
                        setResetEmail(e.target.value);
                        if (resetError) setResetError(null);
                      }}
                      placeholder="you@gmail.com"
                      className="w-full px-4 py-3.5 rounded-2xl bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] text-[1rem] text-[#1C1917] outline-none transition"
                    />
                  </div>
                  <div>
                    <label htmlFor="reset-confirm-code" className={`block font-semibold text-[#57534E] mb-1 pl-1 ${isLarge ? 'text-[0.90625rem]' : 'text-[0.78125rem]'}`}>
                      One-time reset code
                    </label>
                    <input
                      id="reset-confirm-code"
                      name="one-time-code"
                      type="text"
                      autoComplete="one-time-code"
                      autoCapitalize="characters"
                      spellCheck={false}
                      required
                      value={resetCode}
                      onChange={(e) => {
                        setResetCode(e.target.value.toUpperCase());
                        if (resetError) setResetError(null);
                      }}
                      placeholder="XXXX-XXXX"
                      className="w-full px-4 py-3.5 rounded-2xl bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] font-mono tracking-[0.12em] text-[1rem] text-[#1C1917] outline-none transition"
                    />
                  </div>
                  <div>
                    <label htmlFor="reset-new-passcode" className={`block font-semibold text-[#57534E] mb-1 pl-1 ${isLarge ? 'text-[0.90625rem]' : 'text-[0.78125rem]'}`}>
                      New passcode
                    </label>
                    <div className="flex items-center rounded-2xl bg-[#F6F4EE] focus-within:bg-white border-2 border-black/[0.1] focus-within:border-[#146C4B] pr-1.5 transition">
                      <input
                        id="reset-new-passcode"
                        name="new-password"
                        type={showResetPasscode ? 'text' : 'password'}
                        autoComplete="new-password"
                        minLength={6}
                        maxLength={64}
                        required
                        value={resetNewPasscode}
                        onChange={(e) => {
                          setResetNewPasscode(e.target.value);
                          if (resetError) setResetError(null);
                        }}
                        placeholder="At least 6 characters"
                        className="flex-1 min-w-0 px-4 py-3.5 bg-transparent text-[1rem] text-[#1C1917] outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowResetPasscode((v) => !v)}
                        className="shrink-0 min-h-[44px] px-3 rounded-xl text-[0.84375rem] font-semibold text-[#57534E] hover:bg-black/[0.05] transition"
                        aria-label={showResetPasscode ? 'Hide new passcode' : 'Show new passcode'}
                      >
                        {showResetPasscode ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={
                      resetBusy ||
                      !resetEmail.trim() ||
                      !resetCode.trim() ||
                      resetNewPasscode.trim().length < 6
                    }
                    className="w-full min-h-[52px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[1rem] font-semibold shadow-sm transition"
                  >
                    {resetBusy ? 'Saving & signing in…' : 'Save new passcode & sign in'}
                  </button>
                </form>

                <div className="space-y-1">
                  <button
                    type="button"
                    disabled={resetBusy}
                    onClick={() => {
                      setResetError(null);
                      setResetNotice(null);
                      setAuthModalView('reset_request');
                    }}
                    className="w-full min-h-[44px] rounded-full text-[0.875rem] font-semibold text-[#146C4B] hover:bg-[#EEF6F1] disabled:opacity-40 transition"
                  >
                    Need a new code? Send again
                  </button>
                  <button
                    type="button"
                    disabled={resetBusy}
                    onClick={() => {
                      setResetError(null);
                      setResetNotice(null);
                      setResetCode('');
                      setResetNewPasscode('');
                      setShowResetPasscode(false);
                      onClearInitialPasswordReset?.();
                      setAuthModalView('signin');
                    }}
                    className="w-full min-h-[44px] rounded-full text-[0.875rem] font-semibold text-[#57534E] hover:text-[#1C1917] disabled:opacity-40 transition"
                  >
                    &larr; Back to sign in
                  </button>
                </div>
              </>
            )}
            </div>
          </div>
        </div>
      )}

      {/* Official Connections Modal */}
      <RealConnectModal
        mode={connectModal}
        assistantName={cleanAssistant}
        largeText={isLarge}
        integrations={integrations}
        vault={vault}
        connectors={connectors}
        returnStep={4}
        authedFetch={authedFetch}
        onClose={() => setConnectModal(null)}
        onConnectorsUpdated={onConnectorsUpdated}
        onVaultUpdated={onVaultUpdated}
        onDeleteVaultEntry={onDeleteVaultEntry}
        onIntegrationsUpdated={onIntegrationsUpdated}
        onStartInteractiveBank={async (bank) => {
          await onStartInteractiveBank?.(bank);
          setConnectModal(null);
        }}
        onBeforeExternalRedirect={async () => {
          try {
            window.sessionStorage.setItem('haven_onboarding_step', '4');
            window.localStorage.setItem(
              'haven_onboarding_step',
              JSON.stringify({ step: 4, ts: Date.now() })
            );
          } catch {
            // ignore
          }
          await onSaveProfile({
            userName: cleanUser,
            assistantName: cleanAssistant,
            avatarStyle,
            textSize,
          });
        }}
      />

      {/* Centered Backup Restore Modal */}
      {restoreModalOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-[#141416]/45 backdrop-blur-[5px] p-0 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !restoreBusy) setRestoreModalOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Restore from Recovery Backup"
        >
          <div className="animate-modal w-full sm:max-w-[440px] max-h-[90dvh] flex flex-col overflow-hidden rounded-t-[30px] sm:rounded-[30px] bg-white shadow-[0_32px_90px_-16px_rgba(0,0,0,0.34)] border border-black/[0.07]">
            <div className="flex items-start justify-between gap-3 px-6 pt-6 pb-3 shrink-0">
              <div>
                <h2 className="font-display font-bold text-[1.25rem] text-[#1C1917]">
                  Restore your Haven
                </h2>
                <p className="text-[0.875rem] text-[#57534E] mt-0.5">
                  Choose the encrypted <span className="font-mono">.haven</span> backup file from your previous device.
                </p>
              </div>
              <button
                type="button"
                disabled={restoreBusy}
                onClick={() => setRestoreModalOpen(false)}
                className="h-11 w-11 rounded-full bg-black/[0.07] hover:bg-black/[0.12] disabled:opacity-40 text-[#1C1917] flex items-center justify-center shrink-0"
                aria-label="Close restore window"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-6 pt-1 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
            <form onSubmit={handleRestoreSubmit} className="space-y-3">
              {restoreErr && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-[0.875rem] text-rose-700 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{restoreErr}</span>
                </div>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept=".haven,.json"
                aria-label="Choose .haven backup file"
                onChange={(e) => void handlePickBackupFile(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={restoreBusy}
                onClick={() => fileInputRef.current?.click()}
                className="w-full min-h-[48px] px-4 rounded-xl bg-[#F7F5F0] hover:bg-[#EFECE4] border border-black/[0.1] disabled:opacity-50 text-[0.90625rem] font-semibold text-[#1C1917] transition"
              >
                {restoreFileName ? `Selected: ${restoreFileName}` : 'Choose .haven backup file'}
              </button>
              <div className="space-y-1">
                <label
                  htmlFor="onboarding-restore-phrase"
                  className="block text-[0.84375rem] font-semibold text-[#1C1917]"
                >
                  Recovery phrase
                </label>
                <div className="flex items-center rounded-xl bg-[#F7F5F0] focus-within:bg-white border border-black/[0.12] focus-within:border-[#146C4B] pr-1.5 transition">
                  <input
                    id="onboarding-restore-phrase"
                    type={showRestorePhrase ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={restorePhrase}
                    onChange={(e) => setRestorePhrase(e.target.value)}
                    placeholder="Enter your recovery phrase"
                    className="flex-1 min-w-0 px-4 py-3 bg-transparent text-[1rem] outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowRestorePhrase((v) => !v)}
                    className="shrink-0 min-h-[44px] px-3 rounded-lg text-[0.84375rem] font-semibold text-[#57534E] hover:bg-black/[0.05] transition"
                    aria-label={showRestorePhrase ? 'Hide recovery phrase' : 'Show recovery phrase'}
                  >
                    {showRestorePhrase ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>
              <button
                type="submit"
                disabled={restoreBusy || !restoreJson || !restorePhrase.trim()}
                className="w-full min-h-[50px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[0.96875rem] font-semibold transition"
              >
                {restoreBusy ? 'Restoring…' : 'Restore to this device'}
              </button>
            </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
