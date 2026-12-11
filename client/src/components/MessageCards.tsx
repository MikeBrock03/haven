import React, { useRef, useState } from 'react';
import {
  Check,
  Loader2,
  Lock,
  ArrowUpRight,
  CheckCircle2,
  X,
  Calendar,
  Mail,
  Landmark,
  CheckSquare,
  Users,
  FolderOpen,
  Pill,
  KeyRound,
  Eye,
  EyeOff,
  ShieldCheck,
  Smartphone,
  Copy,
  MapPin,
  Sparkles,
} from 'lucide-react';
import type {
  AvatarStyle,
  BrowserFrame,
  ChatMessage,
  ConnectPromptCard,
  ConnectorId,
  CredentialPromptCard,
  TwoFactorPromptCard,
} from '../types';
import { RichText } from './RichText';
import { HavenAvatar } from './HavenAvatar';

interface MessageBubbleProps {
  message: ChatMessage;
  isFirstInGroup: boolean;
  isLastInGroup: boolean;
  avatarStyle?: AvatarStyle;
  assistantName?: string;
  largeText?: boolean;
  onOpenBrowser: (frame?: BrowserFrame, startTakeover?: boolean) => void;
  onOpenManualSignIn?: (site: { siteName: string; domain: string }, frame?: BrowserFrame) => void;
  onLaunchInteractiveSite?: (site: { siteName: string; domain: string; loginUrl: string; credentialPromptId?: string }) => void;
  onResolveApproval: (
    approvalId: string,
    decision: 'approve' | 'reject'
  ) => Promise<{ ok?: boolean; stale?: boolean; error?: string } | void> | void;
  onResolveCredential: (
    promptId: string,
    payload: { decision: 'approve' | 'reject'; username?: string; password?: string; rememberSession: boolean }
  ) => Promise<{ ok?: boolean; stale?: boolean; error?: string } | void> | void;
  onResolveTwoFactor: (
    promptId: string,
    payload: { decision: 'submit' | 'approved_push' | 'cancel'; code?: string; trustDevice: boolean }
  ) => Promise<{ ok: boolean; stale?: boolean; error?: string } | void> | void;
  onRequestPermissionSheet: (card: ConnectPromptCard) => Promise<unknown> | void;
  onDismissConnect: (promptId: string) => Promise<unknown> | void;
  onOpenPrivacy: () => void;
  hasLocation?: boolean;
  onShareLocation?: () => Promise<{ ok: boolean; label?: string; error?: string }>;
  isLatestMessage?: boolean;
  onQuickReply?: (text: string) => void;
  onProactiveAction?: (messageId: string, actionId: string) => Promise<void> | void;
  onOpenMemory?: (memoryId?: string) => void;
}

const InlineCredentialCard: React.FC<{
  card: CredentialPromptCard;
  onResolve: MessageBubbleProps['onResolveCredential'];
  onLaunchInteractiveSite?: MessageBubbleProps['onLaunchInteractiveSite'];
}> = ({ card, onResolve, onLaunchInteractiveSite }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberSession, setRememberSession] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const isSaveMode = card.mode === 'save_and_login';
  const canSubmit = !submitting && (!isSaveMode || (username.trim().length > 0 && password.length > 0));

  const submitDecision = async (payload: {
    decision: 'approve' | 'reject';
    username?: string;
    password?: string;
    rememberSession: boolean;
  }) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await onResolve(card.id, payload);
      if (res && res.ok === false) {
        setSubmitting(false);
      }
    } catch {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-[24px] bg-white border border-black/[0.08] shadow-[0_14px_38px_-14px_rgba(24,24,27,0.13)] overflow-hidden">
      <div className="px-5 pt-4 pb-3.5 border-b border-black/[0.06] flex items-start gap-3">
        <div className="h-10 w-10 rounded-2xl bg-[#F2F7F4] text-[#1D6F52] flex items-center justify-center shrink-0 mt-0.5">
          <KeyRound className="w-[18px] h-[18px]" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[0.78125rem] font-medium text-zinc-600">
            <Lock className="w-3.5 h-3.5 text-[#1D6F52]" />
            <span className="truncate">{card.domain}</span>
          </div>
          <h3 className="text-[1.03125rem] font-semibold tracking-[-0.015em] text-[#18181B] mt-0.5">
            {isSaveMode ? `Add ${card.siteName} login` : `Sign in to ${card.siteName}?`}
          </h3>
        </div>
      </div>

      <div className="px-5 py-4 space-y-3.5">
        {isSaveMode && card.status === 'pending' ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!canSubmit) return;
              void submitDecision({
                decision: 'approve',
                username: username.trim(),
                password,
                rememberSession,
              });
            }}
            className="space-y-3"
          >
            <p className="text-[0.84375rem] text-zinc-600 leading-relaxed">
              Stored safely on this device and only ever entered on <strong className="text-[#18181B]">{card.domain}</strong>. Nobody else can see your password.
            </p>

            <div className="space-y-2.5">
              <input
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={`${card.siteName} username or email`}
                className="w-full px-3.5 py-3 rounded-xl bg-[#F5F4F0] focus:bg-white border border-black/[0.08] focus:border-[#1D6F52] text-[1rem] text-[#18181B] placeholder:text-zinc-500 outline-none transition"
              />

              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password (locked on this device)"
                  className="w-full pl-3.5 pr-12 py-3 rounded-xl bg-[#F5F4F0] focus:bg-white border border-black/[0.08] focus:border-[#1D6F52] text-[1rem] text-[#18181B] placeholder:text-zinc-500 outline-none transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 h-10 w-10 rounded-lg flex items-center justify-center text-zinc-600 hover:text-zinc-900 transition"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-[18px] h-[18px]" /> : <Eye className="w-[18px] h-[18px]" />}
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-[0.84375rem] text-zinc-700 cursor-pointer select-none pt-0.5 min-h-[44px]">
              <input
                type="checkbox"
                checked={rememberSession}
                onChange={(e) => setRememberSession(e.target.checked)}
                className="h-4 w-4 accent-[#1D6F52] rounded shrink-0"
              />
              <span>Stay signed in on this device (fewer text codes)</span>
            </label>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitDecision({ decision: 'reject', rememberSession: false })}
                className="min-h-[46px] px-3 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] disabled:opacity-50 text-[#18181B] text-[0.90625rem] font-semibold whitespace-nowrap transition"
              >
                No, cancel
              </button>
              <button
                type="submit"
                disabled={!canSubmit}
                className="min-h-[46px] px-3 rounded-full bg-[#18181B] hover:bg-[#1D6F52] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[0.90625rem] font-semibold whitespace-nowrap shadow-[0_4px_14px_rgba(24,24,27,0.18)] transition"
              >
                {submitting ? 'Signing in…' : 'Yes, sign in'}
              </button>
            </div>
            {onLaunchInteractiveSite && (
              <button
                type="button"
                disabled={submitting}
                onClick={() =>
                  onLaunchInteractiveSite({
                    siteName: card.siteName,
                    domain: card.domain,
                    loginUrl: card.loginUrl,
                    credentialPromptId: card.id,
                  })
                }
                className="w-full min-h-[44px] px-3 rounded-full bg-[#EEF6F1] hover:bg-[#DFEFE5] disabled:opacity-50 disabled:cursor-not-allowed text-[#0F4D36] text-[0.84375rem] font-semibold transition"
              >
                Or sign in on {card.siteName}’s website (no password in Haven)
              </button>
            )}
          </form>
        ) : !isSaveMode && card.status === 'pending' ? (
          <div className="space-y-3">
            <div className="space-y-2 text-[0.875rem]">
              {card.actionSummary?.trim() && (
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-zinc-600 shrink-0">Purpose</span>
                  <span className="text-[#18181B] font-medium text-right line-clamp-2">
                    {card.actionSummary.trim()}
                  </span>
                </div>
              )}
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-zinc-600 shrink-0">Account</span>
                <span className="font-mono text-[#18181B] font-medium text-right truncate">
                  {card.hasStoredPassword === false && card.hasSavedSession
                    ? `${card.siteName} session`
                    : card.savedUsernameMasked || 'Saved'}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-zinc-600 shrink-0">Password</span>
                <span className="font-mono text-zinc-700 text-right whitespace-nowrap">
                  {card.hasStoredPassword === false && card.hasSavedSession
                    ? 'Not stored (private)'
                    : '•••••••• (locked)'}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-zinc-600 shrink-0">Protection</span>
                <span className="text-[#174A38] font-semibold text-right">
                  {card.hasSavedSession ? 'Stays signed in' : `Only for ${card.domain}`}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitDecision({ decision: 'reject', rememberSession: false })}
                className="min-h-[46px] px-3 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] disabled:opacity-50 text-[#18181B] text-[0.90625rem] font-semibold whitespace-nowrap transition"
              >
                No, cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitDecision({ decision: 'approve', rememberSession: true })}
                className="min-h-[46px] px-3 rounded-full bg-[#18181B] hover:bg-[#1D6F52] disabled:opacity-50 text-white text-[0.90625rem] font-semibold whitespace-nowrap shadow-[0_4px_14px_rgba(24,24,27,0.18)] transition flex items-center justify-center gap-1.5"
              >
                <Check className="w-4 h-4 stroke-[2.3] shrink-0" />
                <span>
                  {submitting
                    ? 'Opening…'
                    : card.hasStoredPassword === false && card.hasSavedSession
                      ? 'Yes, open'
                      : 'Yes, sign in'}
                </span>
              </button>
            </div>
          </div>
        ) : card.status === 'approved' ? (
          <div className="inline-flex items-center gap-1.5 text-[0.84375rem] font-semibold text-[#174A38]">
            <CheckCircle2 className="w-4 h-4" />
            <span>Signed in safely · Password stays private on your device</span>
          </div>
        ) : (
          <div className="inline-flex items-center gap-1.5 text-[0.84375rem] text-zinc-600 font-medium">
            <X className="w-4 h-4" />
            <span>Cancelled · Nothing entered</span>
          </div>
        )}
      </div>
    </div>
  );
};

const InlineTwoFactorCard: React.FC<{
  card: TwoFactorPromptCard;
  onResolve: MessageBubbleProps['onResolveTwoFactor'];
}> = ({ card, onResolve }) => {
  const isPushMode = card.mode === 'push_or_code';
  const [code, setCode] = useState('');
  const [trustDevice, setTrustDevice] = useState(true);
  const [focused, setFocused] = useState(false);
  const [masked, setMasked] = useState(false);
  const [flexibleMode, setFlexibleMode] = useState(false);
  const [showCodeOnPush, setShowCodeOnPush] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const otpInputRef = useRef<HTMLInputElement>(null);

  const handleOtpChange = (raw: string) => {
    if (errorText) setErrorText(null);
    if (flexibleMode) {
      setCode(raw.replace(/\s+/g, '').slice(0, 32));
      return;
    }
    const stripped = raw.replace(/[\s-]+/g, '');
    if (/[^0-9]/.test(stripped) || stripped.length > 6) {
      // Automatically switch to flexible input if bank sent a 7-8+ digit or alphanumeric code (preserve keyboard focus!)
      setFlexibleMode(true);
      setCode(stripped.slice(0, 32));
      setTimeout(() => otpInputRef.current?.focus(), 40);
      return;
    }
    setCode(stripped.slice(0, 6));
  };

  const handleSubmitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = code.trim();
    if (!cleaned || submitting) return;
    setErrorText(null);
    setSubmitting(true);
    const res = await onResolve(card.id, { decision: 'submit', code: cleaned, trustDevice });
    if (res && !res.ok) {
      setSubmitting(false);
      setErrorText(res.error || 'Could not submit code — please try again.');
      return;
    }
    setCode('');
  };

  const handleApprovedPush = async () => {
    if (submitting) return;
    setErrorText(null);
    setSubmitting(true);
    const res = await onResolve(card.id, { decision: 'approved_push', trustDevice });
    if (res && !res.ok) {
      setSubmitting(false);
      setErrorText(res.error || 'Could not confirm approval — please try again.');
    }
  };

  const handleCancel = async () => {
    if (submitting) return;
    setErrorText(null);
    setSubmitting(true);
    const res = await onResolve(card.id, { decision: 'cancel', trustDevice: false });
    if (res && !res.ok) {
      setSubmitting(false);
      setErrorText(res.error || 'Could not cancel — please try again.');
      return;
    }
    setCode('');
  };

  const slots = [0, 1, 2, 3, 4, 5];

  return (
    <div className="rounded-[24px] bg-white border border-black/[0.08] shadow-[0_14px_38px_-14px_rgba(24,24,27,0.13)] overflow-hidden">
      <div className="px-5 pt-4 pb-3.5 border-b border-black/[0.06] bg-gradient-to-b from-[#FAFBF9] to-white flex items-start gap-3">
        <div className="h-10 w-10 rounded-2xl bg-[#ECF6F0] border border-[#1D6F52]/15 text-[#1D6F52] flex items-center justify-center shrink-0 mt-0.5">
          <ShieldCheck className="w-5 h-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center flex-wrap gap-1.5 text-[0.71875rem] font-medium text-zinc-400">
            <span className="inline-flex items-center gap-1 text-zinc-500">
              <Lock className="w-3 h-3 text-[#1D6F52]" />
              <span className="truncate">{card.domain}</span>
            </span>
            <span className="text-zinc-300">·</span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#ECF6F0] text-[#1D6F52] text-[0.65625rem] font-semibold">
              Private · Never saved
            </span>
          </div>
          <h3 className="text-[0.96875rem] font-semibold tracking-[-0.015em] text-[#18181B] mt-0.5">
            {card.siteName} {isPushMode ? 'verification' : 'security code'}
          </h3>
        </div>
      </div>

      <div className="px-5 py-4 space-y-3.5">
        {card.status === 'pending' ? (
          <form onSubmit={handleSubmitCode} className="space-y-3.5">
            <p className="text-[0.84375rem] text-zinc-600 leading-relaxed">{card.promptText}</p>

            {isPushMode && !showCodeOnPush ? (
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleApprovedPush}
                  className="w-full min-h-[48px] px-4 rounded-2xl bg-[#1D6F52] hover:bg-[#175941] disabled:opacity-60 text-white text-[0.90625rem] font-semibold flex items-center justify-center gap-2 shadow-sm transition"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Checking approval…</span>
                    </>
                  ) : (
                    <>
                      <Smartphone className="w-4 h-4" />
                      <span>I approved it on my phone</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setShowCodeOnPush(true);
                    setTimeout(() => otpInputRef.current?.focus(), 60);
                  }}
                  className="w-full py-1.5 text-[0.78125rem] font-medium text-zinc-500 hover:text-[#18181B] transition"
                >
                  Or enter a security code instead
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {!flexibleMode ? (
                  <div
                    className="relative select-none"
                    onClick={() => otpInputRef.current?.focus()}
                  >
                    <input
                      ref={otpInputRef}
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="one-time-code"
                      enterKeyHint="done"
                      aria-label={`${card.siteName} 6-digit security code`}
                      value={code}
                      onFocus={() => setFocused(true)}
                      onBlur={() => setFocused(false)}
                      onChange={(e) => handleOtpChange(e.target.value)}
                      disabled={submitting}
                      className="absolute inset-0 w-full h-full opacity-0 cursor-text z-10 text-[1rem]"
                    />
                    <div className="flex items-center justify-between gap-1.5">
                      {slots.map((idx) => {
                        const char = code[idx] || '';
                        const isActive = focused && (code.length === idx || (code.length === 6 && idx === 5));
                        return (
                          <React.Fragment key={idx}>
                            {idx === 3 && (
                              <span className="text-zinc-300 font-semibold text-sm px-0.5" aria-hidden="true">
                                ·
                              </span>
                            )}
                            <div
                              className={`flex-1 h-[54px] rounded-2xl border flex items-center justify-center font-mono text-[1.375rem] font-semibold transition-all ${
                                isActive
                                  ? 'bg-white border-[#1D6F52] ring-2 ring-[#1D6F52]/15 text-[#18181B] shadow-xs'
                                  : char
                                    ? 'bg-white border-black/[0.16] text-[#18181B]'
                                    : 'bg-[#F5F4F0] border-black/[0.06] text-zinc-300'
                              }`}
                            >
                              {char ? (masked ? '•' : char) : isActive ? (
                                <span className="w-[2px] h-5 bg-[#1D6F52] rounded-full animate-pulse" />
                              ) : (
                                ''
                              )}
                            </div>
                          </React.Fragment>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <input
                    ref={otpInputRef}
                    type={masked ? 'password' : 'text'}
                    inputMode="text"
                    autoComplete="one-time-code"
                    enterKeyHint="done"
                    aria-label={`${card.siteName} security code`}
                    value={code}
                    onChange={(e) => handleOtpChange(e.target.value)}
                    disabled={submitting}
                    placeholder="Enter security code"
                    className="w-full h-[52px] px-4 rounded-2xl bg-[#F5F4F0] focus:bg-white border border-black/[0.08] focus:border-[#1D6F52] focus:ring-2 focus:ring-[#1D6F52]/15 text-center font-mono text-[1.1875rem] font-semibold tracking-[0.2em] text-[#18181B] placeholder:text-zinc-400 placeholder:tracking-normal placeholder:font-sans placeholder:text-[0.875rem] outline-none transition"
                  />
                )}

                <div className="flex items-center justify-between pt-0.5 text-[0.71875rem] text-zinc-500">
                  <button
                    type="button"
                    onClick={() => setMasked((m) => !m)}
                    className="inline-flex items-center gap-1 hover:text-[#18181B] transition"
                  >
                    {masked ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    <span>{masked ? 'Show code' : 'Hide code'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFlexibleMode((f) => !f);
                      if (flexibleMode) setCode((c) => c.replace(/\D/g, '').slice(0, 6));
                      setTimeout(() => otpInputRef.current?.focus(), 40);
                    }}
                    className="hover:text-[#18181B] transition"
                  >
                    {flexibleMode ? 'Use 6-digit boxes' : 'Longer code or letters?'}
                  </button>
                </div>
                {isPushMode && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setShowCodeOnPush(false)}
                    className="w-full pt-0.5 text-[0.75rem] font-medium text-[#1D6F52] hover:underline transition text-left"
                  >
                    ← Back to phone approval
                  </button>
                )}
              </div>
            )}

            {errorText && (
              <div className="rounded-xl bg-rose-50 border border-rose-200/80 px-3 py-2 text-[0.75rem] font-medium text-rose-700">
                {errorText}
              </div>
            )}

            <div className="rounded-xl bg-[#F7F8F6] border border-black/[0.05] px-3 py-2 flex items-center gap-2 text-[0.71875rem] text-zinc-500">
              <KeyRound className="w-3.5 h-3.5 text-[#1D6F52] shrink-0" />
              <span>Typed directly into your private browser · Never logged or sent to AI</span>
            </div>

            <label className="flex items-center gap-2.5 min-h-[40px] text-[0.8125rem] text-zinc-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={trustDevice}
                disabled={submitting}
                onChange={(e) => setTrustDevice(e.target.checked)}
                className="h-4 w-4 accent-[#1D6F52] rounded shrink-0"
              />
              <span>Remember this private browser on {card.siteName}</span>
            </label>

            {(!isPushMode || showCodeOnPush) ? (
              <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleCancel}
                  className="min-h-[46px] px-3 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] disabled:opacity-50 text-[#18181B] text-[0.875rem] font-semibold transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!code.trim() || submitting}
                  className="min-h-[46px] px-3 rounded-full bg-[#18181B] hover:bg-[#1D6F52] disabled:bg-black/[0.1] disabled:text-zinc-500 text-white text-[0.875rem] font-semibold inline-flex items-center justify-center gap-1.5 transition"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Verifying…</span>
                    </>
                  ) : (
                    <span>Verify privately</span>
                  )}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={handleCancel}
                className="w-full min-h-[42px] px-3 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] disabled:opacity-50 text-[#18181B] text-[0.84375rem] font-semibold transition"
              >
                Cancel sign-in
              </button>
            )}
          </form>
        ) : card.status === 'submitted' ? (
          <div className="inline-flex items-center gap-1.5 text-[0.78125rem] font-medium text-[#1D6F52]">
            <CheckCircle2 className="w-4 h-4" />
            <span>Verified privately · Never saved or shared with AI</span>
          </div>
        ) : (
          <div className="inline-flex items-center gap-1.5 text-[0.78125rem] text-zinc-400">
            <X className="w-4 h-4" />
            <span>Verification cancelled</span>
          </div>
        )}
      </div>
    </div>
  );
};

export function ConnectorIcon({ id, className = 'w-4 h-4' }: { id: ConnectorId; className?: string }) {
  switch (id) {
    case 'calendar':
      return <Calendar className={className} />;
    case 'gmail':
      return <Mail className={className} />;
    case 'plaid':
      return <Landmark className={className} />;
    case 'reminders':
      return <CheckSquare className={className} />;
    case 'contacts':
      return <Users className={className} />;
    case 'drive':
      return <FolderOpen className={className} />;
    case 'pharmacy':
      return <Pill className={className} />;
  }
}

function prettyHost(url?: string): string {
  if (!url) return 'Private browser';
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, '');
    if (
      (host.includes('google.com') && parsed.pathname.startsWith('/search')) ||
      host.includes('search.brave.com') ||
      host.includes('duckduckgo.com')
    ) {
      return 'Private web search';
    }
    return host;
  } catch {
    return url;
  }
}

export const MessageBubble: React.FC<MessageBubbleProps> = ({
  message,
  isFirstInGroup,
  isLastInGroup,
  avatarStyle = 'doorway',
  assistantName = 'Haven',
  largeText = false,
  onOpenBrowser,
  onOpenManualSignIn,
  onLaunchInteractiveSite,
  onResolveApproval,
  onResolveCredential,
  onResolveTwoFactor,
  onRequestPermissionSheet,
  onDismissConnect,
  onOpenPrivacy,
  hasLocation = false,
  onShareLocation,
  isLatestMessage = false,
  onQuickReply,
  onProactiveAction,
  onOpenMemory,
}) => {
  const [expandedCard, setExpandedCard] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [sharingLoc, setSharingLoc] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [approvalSubmitting, setApprovalSubmitting] = useState(false);
  const [connectSubmitting, setConnectSubmitting] = useState(false);

  const handleCopyReply = async () => {
    if (!message.text) return;
    try {
      await navigator.clipboard.writeText(message.text);
      setCopiedText(true);
      window.setTimeout(() => setCopiedText(false), 1800);
    } catch {
      // ignore
    }
  };

  const time = new Date(message.timestamp).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });

  if (message.sender === 'user') {
    const cornerClass =
      isFirstInGroup && isLastInGroup
        ? 'rounded-[22px] rounded-br-[6px]'
        : isFirstInGroup
          ? 'rounded-[22px] rounded-br-[8px]'
          : isLastInGroup
            ? 'rounded-[22px] rounded-tr-[8px] rounded-br-[6px]'
            : 'rounded-[22px] rounded-r-[8px]';

    return (
      <div className={`flex flex-col items-end animate-msg ${isFirstInGroup ? 'mt-4' : 'mt-1'}`}>
        <div className="relative max-w-[82%] sm:max-w-[72%]">
          <div
            className={`${cornerClass} bg-[#18181B] text-[#FAFAFA] px-4 py-2.5 ${
              largeText ? 'text-[1.125rem] leading-[1.5]' : 'text-[0.96875rem] leading-[1.46]'
            } break-words [overflow-wrap:anywhere] shadow-[0_1px_2px_rgba(24,24,27,0.12)]`}
          >
            <RichText text={message.text} />
          </div>
          {message.reaction && (
            <span
              title={`${assistantName} reacted ${message.reaction}`}
              className="animate-msg absolute -bottom-2.5 -left-2 inline-flex items-center justify-center h-[22px] min-w-[22px] px-1.5 rounded-full bg-white border border-black/[0.08] shadow-[0_2px_8px_rgba(24,24,27,0.12)] text-[0.71875rem] leading-none select-none"
            >
              {message.reaction}
            </span>
          )}
        </div>
        {isLastInGroup && (
          <span
            className={`${message.reaction ? 'mt-2.5' : 'mt-1'} mr-1.5 ${
              largeText ? 'text-[0.8125rem]' : 'text-[0.75rem]'
            } text-zinc-600 tabular-nums select-none`}
          >
            {time}
          </span>
        )}
      </div>
    );
  }

  const havenCorner =
    isFirstInGroup && isLastInGroup
      ? 'rounded-[22px] rounded-bl-[6px]'
      : isFirstInGroup
        ? 'rounded-[22px] rounded-bl-[8px]'
        : isLastInGroup
          ? 'rounded-[22px] rounded-tl-[8px] rounded-bl-[6px]'
          : 'rounded-[22px] rounded-l-[8px]';

  const hasRichAttachment =
    (message.kind === 'browser_progress' && Boolean(message.browserSteps?.length || message.frame)) ||
    (message.kind === 'approval' && Boolean(message.approval)) ||
    (message.kind === 'connect_prompt' && Boolean(message.connectPrompt)) ||
    (message.kind === 'credential_prompt' && Boolean(message.credentialPrompt)) ||
    (message.kind === 'two_factor_prompt' && Boolean(message.twoFactorPrompt)) ||
    (message.kind === 'receipt' && Boolean(message.receipt));

  const proactiveBadgeLabel = (() => {
    switch (message.proactiveSource) {
      case 'calendar':
        return 'Coming up on your calendar';
      case 'gmail':
        return 'Spotted in Gmail';
      case 'reminder':
        return 'Reminder';
      case 'memory':
        return 'Important date coming up';
      case 'morning_brief':
        return 'Morning check-in';
      case 'task':
        return 'Task & goal check-in';
      case 'task_resolved':
        return 'Taken off your list';
      case 'correction':
        return 'Quick follow-up · Double-checked';
      case 'finance':
        return 'Spotted in your accounts';
      default:
        return `${assistantName} checked in`;
    }
  })();

  const isIgnoredProactive = Boolean(
    message.isProactive && message.proactiveActionState?.status === 'ignored'
  );
  const isActedProactive = Boolean(
    message.isProactive && message.proactiveActionState?.status === 'acted'
  );
  const hasStructuredProactiveActions = Boolean(
    message.isProactive && message.proactiveActions && message.proactiveActions.length > 0
  );
  const isPendingProactiveActions = Boolean(
    hasStructuredProactiveActions &&
      (!message.proactiveActionState || message.proactiveActionState.status === 'pending')
  );
  const muteSenderLabel = (() => {
    const raw =
      message.proactiveMeta?.senderName ||
      message.proactiveMeta?.senderDomain ||
      message.proactiveMeta?.senderEmail ||
      '';
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    return clean.length > 26 ? `${clean.slice(0, 25)}…` : clean;
  })();
  const canOfferMuteSender = Boolean(
    message.proactiveSource === 'gmail' &&
      muteSenderLabel &&
      (Boolean(message.proactiveMeta?.senderEmail) ||
        (muteSenderLabel.length >= 3 && !/^(email|mail|gmail|inbox|alerts?|updates?|news|info|support)$/i.test(muteSenderLabel)))
  );

  const triggerProactiveAction = async (actionId: string) => {
    if (!onProactiveAction || busyActionId) return;
    setBusyActionId(actionId);
    try {
      await onProactiveAction(message.id, actionId);
    } finally {
      setBusyActionId(null);
    }
  };

  return (
    <div className={`animate-msg ${isFirstInGroup ? 'mt-4' : 'mt-1'}`}>
      {message.isProactive && (
        <div
          className={`ml-[40px] mb-1 inline-flex items-center gap-1.5 text-[0.75rem] font-semibold ${
            isIgnoredProactive ? 'text-zinc-500' : 'text-[#174A38]'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isIgnoredProactive ? 'bg-zinc-400' : 'bg-[#1D6F52]'
            }`}
          />
          <span>{proactiveBadgeLabel}</span>
        </div>
      )}

      <div className="flex items-end gap-2.5">
        <div className="w-7 shrink-0 flex justify-center">
          {isLastInGroup ? <HavenAvatar size="sm" styleVariant={avatarStyle} /> : null}
        </div>

        <div className="flex-1 min-w-0 max-w-[86%] sm:max-w-[78%] space-y-2">
          {/* Native DM Text Bubble */}
          {message.text && (
            <div
              className={`inline-block max-w-full ${havenCorner} bg-[#F1F0EB] px-4 py-2.5 ${
                largeText ? 'text-[1.125rem] leading-[1.52]' : 'text-[0.96875rem] leading-[1.48]'
              } text-[#18181B] break-words [overflow-wrap:anywhere] transition-opacity ${
                isIgnoredProactive ? 'opacity-65' : ''
              }`}
            >
              <RichText
                text={message.text}
                citations={message.citations}
                citationMarks={message.citationMarks}
                largeText={largeText}
              />
            </div>
          )}

          {/* Subtle Tappable Memory Confirmation Pill (shows only when Haven learned, updated, or forgot something personal!) */}
          {message.memoryUpdates && message.memoryUpdates.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {message.memoryUpdates.map((upd, i) => {
                const verb =
                  upd.op === 'deleted' ? 'Forgot' : upd.op === 'updated' ? 'Updated' : 'Remembered';
                return (
                  <button
                    key={`${upd.id}-${i}`}
                    type="button"
                    onClick={() => onOpenMemory?.(upd.id)}
                    className="min-h-[44px] sm:min-h-[34px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#174A38] text-[0.78125rem] font-medium transition max-w-full"
                    title="View saved detail"
                  >
                    <Sparkles className="w-3 h-3 shrink-0 text-[#1D6F52]" />
                    <span className="truncate">
                      <strong className="font-semibold">{verb}:</strong> {upd.title}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Literal Actionable Options + Ignore at the Bottom of Every Unresolved Proactive Message */}
          {isPendingProactiveActions && onProactiveAction && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5" role="group" aria-label="Options for this update">
              {message.proactiveActions!.map((action) => {
                const isIgnore = action.kind === 'ignore';
                const isAcknowledge = action.kind === 'acknowledge';
                const isPrimary = action.style === 'primary';
                const isBusy = busyActionId === action.id;
                const styleClass = isIgnore
                  ? 'bg-[#F5F4F0] hover:bg-[#EAE8E0] border border-black/[0.08] text-zinc-600 hover:text-zinc-900 font-medium'
                  : isPrimary
                    ? 'bg-[#146C4B] hover:bg-[#0F553B] border border-[#146C4B] text-white font-semibold shadow-[0_2px_8px_rgba(20,108,75,0.18)]'
                    : 'bg-white hover:bg-[#EEF6F1] border border-black/[0.11] hover:border-[#146C4B]/40 text-[#18181B] hover:text-[#174A38] font-semibold shadow-[0_1px_2px_rgba(24,24,27,0.05)]';

                return (
                  <button
                    key={action.id}
                    type="button"
                    disabled={Boolean(busyActionId)}
                    title={action.kind === 'prompt' ? action.prompt || action.label : undefined}
                    onClick={() => void triggerProactiveAction(action.id)}
                    className={`min-h-[44px] sm:min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full transition active:scale-[0.98] disabled:opacity-60 ${styleClass} ${
                      largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'
                    }`}
                  >
                    {isBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    ) : isIgnore ? (
                      <X className="w-3.5 h-3.5 shrink-0" />
                    ) : isAcknowledge ? (
                      <Check className="w-3.5 h-3.5 shrink-0" />
                    ) : null}
                    <span>{action.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Resolved Proactive Action Status Pill */}
          {isActedProactive && message.proactiveActionState?.chosenLabel && (
            <div className="inline-flex items-center gap-1.5 text-[0.78125rem] font-medium text-[#174A38] pt-0.5">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[#1D6F52]" />
              <span>{message.proactiveActionState.chosenLabel}</span>
            </div>
          )}

          {isIgnoredProactive && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[0.78125rem] text-zinc-500">
              <span className="inline-flex items-center gap-1 font-medium">
                <X className="w-3.5 h-3.5 shrink-0" />
                <span>Ignored</span>
              </span>
              {message.proactiveActionState?.mutedSender ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F5F4F0] text-zinc-600 font-medium">
                  Muted alerts from {message.proactiveActionState.mutedSender}
                </span>
              ) : (
                canOfferMuteSender &&
                onProactiveAction && (
                  <button
                    type="button"
                    disabled={Boolean(busyActionId)}
                    onClick={() => void triggerProactiveAction('mute_sender')}
                    className="min-h-[36px] sm:min-h-[28px] px-2.5 py-1 rounded-full bg-[#F5F4F0] hover:bg-[#EAE8E0] text-zinc-700 hover:text-zinc-900 font-medium transition disabled:opacity-60"
                  >
                    {busyActionId === 'mute_sender' ? 'Muting…' : `Don’t alert me about ${muteSenderLabel}`}
                  </button>
                )
              )}
            </div>
          )}

          {/* Legacy 1-Tap Quick Reply Pills (for older saved messages without structured proactiveActions) */}
          {!hasStructuredProactiveActions &&
            isLatestMessage &&
            message.quickReplies &&
            message.quickReplies.length > 0 &&
            onQuickReply && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {message.quickReplies.map((replyText) => (
                  <button
                    key={replyText}
                    type="button"
                    onClick={() => onQuickReply(replyText)}
                    className={`min-h-[44px] sm:min-h-[38px] px-3.5 py-1.5 rounded-full bg-white hover:bg-[#EEF6F1] border border-black/[0.11] hover:border-[#146C4B]/40 text-[#18181B] hover:text-[#174A38] font-semibold transition active:scale-[0.98] shadow-[0_1px_2px_rgba(24,24,27,0.05)] ${
                      largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'
                    }`}
                  >
                    {replyText}
                  </button>
                ))}
              </div>
            )}

          {/* Opt-In 1-Tap Share Location Pill for Travel / Nearby Questions */}
          {message.locationPrompt && !hasLocation && onShareLocation && (
            <div>
              <button
                type="button"
                disabled={sharingLoc}
                onClick={async () => {
                  setSharingLoc(true);
                  try {
                    await onShareLocation();
                  } finally {
                    setSharingLoc(false);
                  }
                }}
                className="inline-flex items-center gap-2 min-h-[44px] px-4 rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:opacity-60 text-white text-[0.875rem] font-semibold shadow-sm transition active:scale-[0.98]"
              >
                {sharingLoc ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Checking location…</span>
                  </>
                ) : (
                  <>
                    <MapPin className="w-4 h-4 shrink-0" />
                    <span>Share my location</span>
                  </>
                )}
              </button>
            </div>
          )}

          {/* Encrypted In-Chat Site Login Card (Zero Browser Time!) */}
          {message.kind === 'credential_prompt' && message.credentialPrompt && (
            <InlineCredentialCard
              card={message.credentialPrompt}
              onResolve={onResolveCredential}
              onLaunchInteractiveSite={onLaunchInteractiveSite}
            />
          )}

          {/* In-Chat 2FA Security Code Card (iOS SMS AutoFill Ready!) */}
          {message.kind === 'two_factor_prompt' && message.twoFactorPrompt && (
            <InlineTwoFactorCard
              card={message.twoFactorPrompt}
              onResolve={onResolveTwoFactor}
            />
          )}

          {/* Just-in-Time Apple-Style Inline Connection Card */}
          {message.kind === 'connect_prompt' && message.connectPrompt && (() => {
            const card = message.connectPrompt;
            return (
              <div className="rounded-[24px] bg-white border border-black/[0.08] shadow-[0_12px_34px_-14px_rgba(24,24,27,0.11)] p-4 sm:p-5 space-y-3.5">
                <div className="flex items-start gap-3.5">
                  <div className="h-11 w-11 rounded-2xl bg-[#F4F3EE] text-[#18181B] flex items-center justify-center shrink-0">
                    <ConnectorIcon id={card.connectorId} className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-[0.96875rem] font-semibold tracking-[-0.015em] text-[#18181B]">
                      Connect {card.name}
                    </h3>
                    <p className="text-[0.75rem] text-zinc-500 mt-0.5">{card.providerLabel}</p>
                  </div>
                </div>

                <p className="text-[0.84375rem] text-zinc-600 leading-relaxed">
                  {card.permissionSummary.replace(/\bHaven\b/g, assistantName)}
                </p>

                <div className="inline-flex items-center gap-1.5 text-[0.71875rem] text-[#1D6F52] font-medium">
                  <Lock className="w-3 h-3" />
                  <span>{card.accessLevel}</span>
                </div>

                {card.status === 'pending' ? (
                  <div className="pt-1 space-y-2">
                    <button
                      type="button"
                      disabled={connectSubmitting}
                      onClick={async () => {
                        if (connectSubmitting) return;
                        setConnectSubmitting(true);
                        try {
                          await onRequestPermissionSheet(card);
                        } finally {
                          setConnectSubmitting(false);
                        }
                      }}
                      className="w-full min-h-[46px] px-4 rounded-full bg-[#18181B] hover:bg-[#146C4B] disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] text-white text-[0.90625rem] font-semibold shadow-[0_4px_14px_rgba(24,24,27,0.16)] transition"
                    >
                      Connect {card.name}
                    </button>
                    <button
                      type="button"
                      disabled={connectSubmitting}
                      onClick={async () => {
                        if (connectSubmitting) return;
                        setConnectSubmitting(true);
                        try {
                          await onDismissConnect(card.id);
                        } finally {
                          setConnectSubmitting(false);
                        }
                      }}
                      className="w-full min-h-[44px] rounded-full text-[0.84375rem] font-medium text-zinc-600 hover:text-zinc-900 hover:bg-[#F5F4F0] disabled:opacity-50 disabled:cursor-not-allowed transition"
                    >
                      Not now
                    </button>
                  </div>
                ) : card.status === 'connected' ? (
                  <div className="pt-2 border-t border-black/[0.05] inline-flex items-center gap-1.5 text-[0.78125rem] font-medium text-[#1D6F52]">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{card.name} connected privately</span>
                  </div>
                ) : (
                  <div className="pt-2 border-t border-black/[0.05] text-[0.78125rem] text-zinc-400">
                    Skipped for now
                  </div>
                )}
              </div>
            );
          })()}

          {/* Inline Live Browser Preview Attachment — auto-collapses into a serene 1-line pill once done! */}
          {message.kind === 'browser_progress' && (message.browserSteps?.length || message.frame) && (() => {
            const isFinished =
              Boolean(message.browserCompleted) ||
              (Boolean(message.browserSteps?.length) &&
                message.browserSteps!.every((s) => s.status === 'done'));

            if (isFinished && !expandedCard) {
              const hostLabel = prettyHost(message.frame?.url);
              const count = message.browserSteps?.length || 1;
              return (
                <button
                  type="button"
                  onClick={() => setExpandedCard(true)}
                  className="inline-flex items-center gap-1.5 max-w-full min-h-[44px] px-3.5 rounded-full bg-[#F5F4F0] hover:bg-[#ECEAE3] text-[0.8125rem] text-zinc-600 hover:text-zinc-900 transition"
                >
                  <Lock className="w-3 h-3 text-[#1D6F52] shrink-0" />
                  <span className="truncate">
                    Checked <span className="font-medium text-zinc-700">{hostLabel}</span>
                    {count > 1 ? ` · ${count} steps` : ''}
                  </span>
                  <span className="text-zinc-400 shrink-0">&rsaquo;</span>
                </button>
              );
            }

            return (
              <div className="rounded-[22px] bg-white border border-black/[0.07] shadow-[0_6px_24px_-8px_rgba(24,24,27,0.08)] overflow-hidden">
                {message.frame && (
                  <div
                    onClick={() => onOpenBrowser(message.frame, false)}
                    className="group relative bg-[#E9E8E3] cursor-pointer overflow-hidden border-b border-black/[0.06]"
                  >
                    <div className="flex items-center justify-between px-3.5 py-2 bg-white/95 backdrop-blur-sm border-b border-black/[0.05]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Lock className="w-3 h-3 text-[#1D6F52] shrink-0" />
                        <span className="text-[0.75rem] font-medium text-zinc-700 truncate">
                          {prettyHost(message.frame.url)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        {isFinished && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedCard(false);
                            }}
                            className="min-h-[44px] px-2.5 text-[0.8125rem] font-medium text-zinc-500 hover:text-zinc-900 transition"
                          >
                            Hide
                          </button>
                        )}
                        {!isFinished && (
                          <span className="inline-flex items-center gap-0.5 text-[0.71875rem] font-medium text-zinc-400 group-hover:text-zinc-900 transition">
                            <span>Watch live</span>
                            <ArrowUpRight className="w-3 h-3" />
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="relative overflow-hidden">
                      <img
                        src={message.frame.screenshotDataUrl}
                        alt="Private browser preview"
                        className="w-full max-h-52 object-cover object-top transition duration-500 ease-out group-hover:scale-[1.015]"
                      />
                    </div>
                  </div>
                )}

                {message.browserSteps && (
                  <div className="px-4 py-3 space-y-2 bg-white">
                    {message.browserSteps.map((step) => (
                      <div key={step.id} className="flex items-center justify-between gap-3 text-[0.78125rem]">
                        <div className="flex items-center gap-2 min-w-0">
                          {step.status === 'running' && (
                            <Loader2 className="w-3.5 h-3.5 text-[#1D6F52] animate-spin shrink-0" />
                          )}
                          {step.status === 'done' && (
                            <span className="h-3.5 w-3.5 rounded-full bg-[#1D6F52]/12 text-[#1D6F52] flex items-center justify-center shrink-0">
                              <Check className="w-2.5 h-2.5 stroke-[2.75]" />
                            </span>
                          )}
                          {step.status === 'paused' && (
                            <span className="h-2 w-2 rounded-full bg-amber-500 mx-0.5 shrink-0" />
                          )}
                          <span
                            className={`truncate ${
                              step.status === 'done' ? 'text-zinc-500' : 'text-zinc-800 font-medium'
                            }`}
                          >
                            {step.label}
                          </span>
                        </div>
                        {step.privacyTag && (
                          <span className="shrink-0 inline-flex items-center gap-1 text-[0.6875rem] text-[#1D6F52] font-medium">
                            <Lock className="w-2.5 h-2.5" />
                            {step.privacyTag}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {message.manualSignInSite && !isFinished && (
                  <div className="px-4 pb-3.5 pt-1 bg-white border-t border-black/[0.05]">
                    <button
                      type="button"
                      onClick={() => {
                        if (onOpenManualSignIn && message.manualSignInSite) {
                          onOpenManualSignIn(message.manualSignInSite, message.frame);
                        } else {
                          onOpenBrowser(message.frame, true);
                        }
                      }}
                      className="w-full min-h-[48px] px-4 rounded-full bg-[#146C4B] hover:bg-[#0F553B] text-white text-[0.90625rem] font-semibold shadow-sm flex items-center justify-center gap-2 transition active:scale-[0.985]"
                    >
                      <Lock className="w-4 h-4 shrink-0" />
                      <span>Sign in on {message.manualSignInSite.siteName}</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Apple-Pay-Inspired Confirmation Card */}
          {message.kind === 'approval' && message.approval && (() => {
            const appr = message.approval;
            const isRealPayment =
              appr.riskLevel === 'payment' &&
              Boolean(appr.amount) &&
              !/^\$?0(\.00)?$/.test(appr.amount!.trim());
            return (
              <div className="rounded-[24px] bg-white border border-black/[0.08] shadow-[0_14px_38px_-14px_rgba(24,24,27,0.13)] overflow-hidden">
                <div className="px-5 pt-4 pb-3.5 flex items-start justify-between gap-4 border-b border-black/[0.06]">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[0.71875rem] font-medium text-zinc-400">
                      <Lock className="w-3 h-3 text-[#1D6F52]" />
                      <span>{appr.merchantOrSite}</span>
                    </div>
                    <h3 className="text-[1rem] font-semibold tracking-[-0.015em] text-[#18181B] mt-0.5">
                      {appr.title}
                    </h3>
                  </div>
                  {isRealPayment && appr.amount && (
                    <div className="text-right shrink-0">
                      <div className="text-[1.25rem] font-semibold tracking-[-0.025em] text-[#18181B] tabular-nums leading-none mt-1">
                        {appr.amount}
                      </div>
                    </div>
                  )}
                </div>

                {appr.screenshotDataUrl && (
                  <div
                    onClick={() => onOpenBrowser(undefined, false)}
                    className="mx-5 mt-3.5 rounded-2xl overflow-hidden border border-black/[0.07] cursor-pointer bg-[#F5F4F0]"
                  >
                    <img
                      src={appr.screenshotDataUrl}
                      alt="Action preview before confirming"
                      className="w-full max-h-36 object-cover object-top"
                    />
                  </div>
                )}

                {appr.details.length > 0 && (
                  <div className="px-5 py-3.5 space-y-2.5">
                    {appr.details.map((row, idx) =>
                      row.label === 'Message' || row.value.length > 52 ? (
                        <div key={idx} className="space-y-1 text-[0.84375rem]">
                          <div className="text-zinc-500 font-medium">{row.label}</div>
                          <div className="rounded-xl bg-[#F7F5F0] border border-black/[0.05] px-3 py-2 text-[#18181B] leading-relaxed whitespace-pre-wrap">
                            {row.value}
                          </div>
                        </div>
                      ) : (
                        <div key={idx} className="flex items-baseline justify-between gap-6 text-[0.84375rem]">
                          <span className="text-zinc-500 shrink-0">{row.label}</span>
                          <span className="text-[#18181B] font-medium text-right">{row.value}</span>
                        </div>
                      )
                    )}
                  </div>
                )}

                <div className="px-5 pb-4 pt-2">
                  {appr.status === 'pending' ? (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          disabled={approvalSubmitting}
                          onClick={async () => {
                            if (approvalSubmitting) return;
                            setApprovalSubmitting(true);
                            try {
                              const res = await onResolveApproval(appr.id, 'reject');
                              if (res && res.ok === false) setApprovalSubmitting(false);
                            } catch {
                              setApprovalSubmitting(false);
                            }
                          }}
                          className="min-h-[46px] px-3 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] disabled:opacity-50 text-[#18181B] text-[0.90625rem] font-semibold transition"
                        >
                          No, cancel
                        </button>
                        <button
                          type="button"
                          disabled={approvalSubmitting}
                          onClick={async () => {
                            if (approvalSubmitting) return;
                            setApprovalSubmitting(true);
                            try {
                              const res = await onResolveApproval(appr.id, 'approve');
                              if (res && res.ok === false) setApprovalSubmitting(false);
                            } catch {
                              setApprovalSubmitting(false);
                            }
                          }}
                          className="min-h-[46px] px-3 rounded-full bg-[#18181B] hover:bg-[#1D6F52] disabled:opacity-50 active:scale-[0.99] text-white text-[0.90625rem] font-semibold tracking-[-0.01em] shadow-[0_4px_14px_rgba(24,24,27,0.2)] transition flex items-center justify-center gap-1.5"
                        >
                          <Check className="w-4 h-4 stroke-[2.2]" />
                          <span>
                            {approvalSubmitting
                              ? 'Confirming…'
                              : isRealPayment
                                ? `Yes · ${appr.amount}`
                                : 'Yes, confirm'}
                          </span>
                        </button>
                      </div>
                      {appr.screenshotDataUrl && (
                        <div className="flex items-center justify-center text-[0.78125rem] text-zinc-500 pt-0.5">
                          <button
                            type="button"
                            onClick={() => onOpenBrowser(undefined, true)}
                            className="min-h-[44px] px-3 hover:text-[#18181B] transition font-medium"
                          >
                            Open browser instead
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="pt-2 border-t border-black/[0.05] flex items-center justify-between text-[0.8125rem]">
                      {appr.status === 'approved' ? (
                        <span className="inline-flex items-center gap-1.5 text-[#1D6F52] font-semibold">
                          <CheckCircle2 className="w-4 h-4" />
                          Confirmed by you
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-zinc-500 font-medium">
                          <X className="w-4 h-4" />
                          {appr.screenshotDataUrl ? 'Cancelled · Browser cleared' : 'Cancelled · Nothing changed'}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Receipt Card */}
          {message.kind === 'receipt' && message.receipt && (
            <div className="rounded-[24px] bg-white border border-black/[0.08] shadow-[0_10px_32px_-12px_rgba(24,24,27,0.1)] overflow-hidden">
              <div className="px-5 pt-4 pb-3.5 flex items-center justify-between gap-3 border-b border-black/[0.06]">
                <div className="flex items-center gap-2">
                  <span className="h-5 w-5 rounded-full bg-[#1D6F52] text-white flex items-center justify-center shrink-0">
                    <Check className="w-3 h-3 stroke-[2.75]" />
                  </span>
                  <span className="text-[0.90625rem] font-semibold tracking-[-0.015em] text-[#18181B]">
                    {message.receipt.title}
                  </span>
                </div>
                <span className="font-mono text-[0.75rem] font-medium text-zinc-600 bg-[#F4F3EE] px-2.5 py-1 rounded-full">
                  {message.receipt.confirmationCode}
                </span>
              </div>

              <div className="p-5 space-y-4">
                <div className="grid grid-cols-2 gap-x-6 gap-y-3">
                  {message.receipt.items.map((it, i) => (
                    <div key={i}>
                      <div className="text-[0.6875rem] text-zinc-400">{it.label}</div>
                      <div className="text-[0.84375rem] font-medium text-[#18181B] mt-0.5 tabular-nums">
                        {it.value}
                      </div>
                    </div>
                  ))}
                </div>

                {message.frame && (
                  <div
                    onClick={() => onOpenBrowser(message.frame, false)}
                    className="group relative rounded-2xl overflow-hidden border border-black/[0.07] cursor-pointer"
                  >
                    <img
                      src={message.frame.screenshotDataUrl}
                      alt="Confirmation screen"
                      className="w-full max-h-44 object-cover object-top transition duration-300 group-hover:scale-[1.01]"
                    />
                    <div className="absolute bottom-2.5 right-2.5 px-2.5 py-1 rounded-full bg-black/70 backdrop-blur-md text-white text-[0.6875rem] font-medium">
                      View receipt
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={onOpenPrivacy}
                  className="w-full min-h-[44px] pt-3 border-t border-black/[0.06] flex items-center justify-between text-[0.8125rem] text-zinc-600 hover:text-zinc-900 transition text-left"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Lock className="w-3 h-3 text-[#1D6F52]" />
                    <span>Filled privately · Nothing saved</span>
                  </span>
                  <span>Details &rsaquo;</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {isLastInGroup && !hasRichAttachment && (
        <div className="ml-[40px] mt-1.5 flex items-center gap-3 select-none">
          <span className={`${largeText ? 'text-[0.8125rem]' : 'text-[0.75rem]'} text-zinc-600 tabular-nums`}>
            {time}
          </span>
          {message.text && message.text.length >= 24 && !message.id.startsWith('welcome-') && (
            <button
              type="button"
              onClick={() => void handleCopyReply()}
              className="h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-full bg-[#F5F4F0] hover:bg-[#EAE8E0] text-zinc-700 text-[0.8125rem] font-semibold transition"
              aria-label="Copy reply"
            >
              {copiedText ? (
                <>
                  <Check className="w-3 h-3 text-[#1D6F52]" />
                  <span className="text-[#174A38]">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>Copy</span>
                </>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
