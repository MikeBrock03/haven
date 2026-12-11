import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Lock,
  Hand,
  Sparkles,
  Trash2,
  ArrowUp,
  ArrowDown,
  CornerDownLeft,
  Globe,
  Send,
  Check,
  Loader2,
  AlertCircle,
  Delete,
  Eye,
  EyeOff,
} from 'lucide-react';
import type { BrowserFrame, VMState } from '../types';

export interface InteractiveConnectSession {
  siteName: string;
  domain: string;
  mode?: 'connect' | 'resume';
}

interface BrowserModalProps {
  open: boolean;
  onClose: () => void;
  vm: VMState;
  frame: BrowserFrame | null;
  connectSession?: InteractiveConnectSession | null;
  onCompleteConnectSession?: () => Promise<string | null>;
  onToggleTakeover: (active: boolean) => Promise<void>;
  onSendInput: (payload: Record<string, unknown>) => Promise<void>;
  onShred: () => Promise<void>;
}

function formatCountdown(sec: number | null): string {
  if (sec === null) return '';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function displayDomain(url?: string, hostOnly = false): string {
  if (!url) return 'Private browser';
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, '');
    if (host.includes('search.brave.com') || host.includes('duckduckgo.com')) return 'Private web search';
    if (hostOnly) return host;
    return `${host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return url;
  }
}

export const BrowserModal: React.FC<BrowserModalProps> = ({
  open,
  onClose,
  vm,
  frame,
  connectSession = null,
  onCompleteConnectSession,
  onToggleTakeover,
  onSendInput,
  onShred,
}) => {
  const [urlInput, setUrlInput] = useState('');
  const [editingUrl, setEditingUrl] = useState(false);
  const [typeInput, setTypeInput] = useState('');
  const [maskInput, setMaskInput] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savingConnect, setSavingConnect] = useState(false);
  const [connectErr, setConnectErr] = useState<string | null>(null);
  const [tapDot, setTapDot] = useState<{ xPct: number; yPct: number } | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const keyBufRef = useRef<string>('');
  const keyFlushTimerRef = useRef<number | null>(null);
  const sendInputRef = useRef(onSendInput);
  sendInputRef.current = onSendInput;

  const isTakeover = vm.status === 'takeover';

  // Direct desktop keyboard support: tap any username/password field on the bank screenshot
  // and type naturally on your Mac keyboard without needing to move to a separate text bar!
  useEffect(() => {
    if (!open || !isTakeover) return;
    const flushBuffer = () => {
      if (keyFlushTimerRef.current) {
        window.clearTimeout(keyFlushTimerRef.current);
        keyFlushTimerRef.current = null;
      }
      const text = keyBufRef.current;
      keyBufRef.current = '';
      if (text) {
        void sendInputRef.current({ type: 'type', text });
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (
        e.key === 'Backspace' ||
        e.key === 'Enter' ||
        e.key === 'Tab' ||
        e.key === 'Escape' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight' ||
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown'
      ) {
        e.preventDefault();
        flushBuffer();
        void sendInputRef.current({ type: 'key', key: e.key });
        return;
      }
      if (e.key.length === 1) {
        e.preventDefault();
        keyBufRef.current += e.key;
        if (keyFlushTimerRef.current) window.clearTimeout(keyFlushTimerRef.current);
        keyFlushTimerRef.current = window.setTimeout(flushBuffer, 140);
      }
    };

    // Allow pasting usernames/passwords directly from 1Password / iCloud Keychain on desktop!
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      const pasted = e.clipboardData?.getData('text');
      if (pasted) {
        e.preventDefault();
        flushBuffer();
        void sendInputRef.current({ type: 'type', text: pasted });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
      if (keyFlushTimerRef.current) window.clearTimeout(keyFlushTimerRef.current);
    };
  }, [open, isTakeover]);

  if (!open) return null;

  const activeFrame = frame || vm.lastFrame;

  const handleFinishConnect = async () => {
    if (!onCompleteConnectSession || savingConnect) return;
    setSavingConnect(true);
    setConnectErr(null);
    try {
      const err = await onCompleteConnectSession();
      if (err) setConnectErr(err);
    } finally {
      setSavingConnect(false);
    }
  };

  const sendPointClick = async (clientX: number, clientY: number, el: HTMLImageElement) => {
    const rect = el.getBoundingClientRect();
    const xRatio = (clientX - rect.left) / rect.width;
    const yRatio = (clientY - rect.top) / rect.height;
    setTapDot({ xPct: Math.max(0, Math.min(100, xRatio * 100)), yPct: Math.max(0, Math.min(100, yRatio * 100)) });
    window.setTimeout(() => setTapDot(null), 700);
    setBusy(true);
    try {
      await onSendInput({ type: 'click', xRatio, yRatio });
    } finally {
      setBusy(false);
    }
  };

  const handleImageClick = async (e: React.MouseEvent<HTMLImageElement>) => {
    if (!isTakeover) return;
    await sendPointClick(e.clientX, e.clientY, e.currentTarget);
  };

  // Native iOS Touch Support: tap clicks directly, vertical swipe scrolls the live webpage!
  const handleTouchStart = (e: React.TouchEvent<HTMLImageElement>) => {
    if (!isTakeover || e.touches.length !== 1) return;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      time: Date.now(),
    };
  };

  const handleTouchEnd = async (e: React.TouchEvent<HTMLImageElement>) => {
    if (!isTakeover || !touchStartRef.current || e.changedTouches.length !== 1) return;
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const end = e.changedTouches[0];
    const dy = start.y - end.clientY;
    const dx = Math.abs(start.x - end.clientX);

    // Vertical swipe -> smooth remote scroll
    if (Math.abs(dy) > 28 && Math.abs(dy) > dx) {
      setBusy(true);
      try {
        await onSendInput({ type: 'scroll', deltaY: Math.round(dy * 1.8) });
      } finally {
        setBusy(false);
      }
      return;
    }

    // Crisp tap -> remote click
    if (Math.abs(dy) <= 14 && dx <= 14) {
      e.preventDefault();
      await sendPointClick(end.clientX, end.clientY, e.currentTarget);
    }
  };

  const handleNavigate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setBusy(true);
    try {
      await onSendInput({ type: 'navigate', url: urlInput.trim() });
      setUrlInput('');
      setEditingUrl(false);
    } finally {
      setBusy(false);
    }
  };

  const handleTypeSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!typeInput) return;
    setBusy(true);
    try {
      await onSendInput({ type: 'type', text: typeInput });
      setTypeInput('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-[#141416]/50 backdrop-blur-md sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal flex flex-col w-full h-full sm:h-auto sm:max-w-[960px] sm:max-h-[90vh] bg-[#FAF9F6] sm:rounded-[26px] shadow-[0_32px_90px_-20px_rgba(0,0,0,0.4)] border-0 sm:border sm:border-white/60 overflow-hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        {/* Top Bar — Full Readable Bank Domain on Both Mobile & Desktop (Zero "ve..." Truncation!) */}
        <div className="flex items-center justify-between gap-2 px-3 sm:px-4 py-2.5 bg-white/95 border-b border-black/[0.06]">
          <button
            type="button"
            onClick={onClose}
            className="h-11 w-11 rounded-full bg-black/[0.06] hover:bg-black/[0.11] text-zinc-700 flex items-center justify-center transition shrink-0"
            aria-label="Close browser viewer"
          >
            <X className="w-5 h-5" />
          </button>

          {/* Safari Address Capsule */}
          <div className="flex-1 max-w-md mx-auto min-w-0">
            {editingUrl ? (
              <form onSubmit={handleNavigate} className="flex items-center gap-1.5">
                <input
                  autoFocus
                  type="text"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  onBlur={() => {
                    if (!urlInput.trim()) setEditingUrl(false);
                  }}
                  placeholder="Enter a website…"
                  className="w-full min-h-[44px] text-[1rem] sm:text-[0.875rem] bg-[#F4F3EE] border border-black/[0.12] rounded-full px-3.5 py-1.5 text-[#18181B] focus:outline-none focus:bg-white"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[44px] px-4 rounded-full bg-[#18181B] text-white text-[0.84375rem] font-semibold"
                >
                  Go
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setUrlInput(activeFrame?.url || '');
                  setEditingUrl(true);
                }}
                className="w-full min-h-[44px] flex items-center justify-center gap-1.5 px-3.5 rounded-full bg-[#F4F3EE] hover:bg-[#ECEAE3] text-[0.8125rem] text-zinc-700 transition truncate"
              >
                <Lock className="w-3.5 h-3.5 text-[#1D6F52] shrink-0" />
                <span className="truncate font-medium sm:hidden">{displayDomain(activeFrame?.url, true)}</span>
                <span className="truncate font-medium hidden sm:inline">{displayDomain(activeFrame?.url)}</span>
              </button>
            )}
          </div>

          {/* Right Controls (Desktop shows Save/Done inline; Mobile puts Save cleanly full-width below!) */}
          <div className="flex items-center gap-1.5 shrink-0">
            {connectSession && onCompleteConnectSession ? (
              <button
                type="button"
                disabled={savingConnect}
                onClick={() => void handleFinishConnect()}
                className="hidden sm:inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:opacity-60 text-white text-[0.84375rem] font-semibold shadow-xs transition whitespace-nowrap"
              >
                {savingConnect ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{connectSession.mode === 'resume' ? 'Checking…' : 'Saving…'}</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4 stroke-[2.6]" />
                    <span>{connectSession.mode === 'resume' ? 'I’m signed in — Check now' : 'I’m signed in — Save'}</span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onToggleTakeover(!isTakeover)}
                className={`inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-full text-[0.84375rem] font-semibold transition whitespace-nowrap ${
                  isTakeover
                    ? 'bg-[#1D6F52] text-white hover:bg-[#175B43]'
                    : 'bg-[#18181B] text-white hover:bg-[#27272A]'
                }`}
              >
                {isTakeover ? (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Done</span>
                  </>
                ) : (
                  <>
                    <Hand className="w-4 h-4" />
                    <span>Step in</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={async () => {
                setConnectErr(null);
                await onShred();
              }}
              className="h-11 w-11 rounded-full text-zinc-500 hover:text-rose-600 hover:bg-rose-50 flex items-center justify-center transition shrink-0"
              title="Close & erase browser"
              aria-label="Close and erase browser"
            >
              <Trash2 className="w-[18px] h-[18px]" />
            </button>
          </div>
        </div>

        {/* Mobile Full-Width Primary Save/Check CTA (gives verified.capitalone.com full readable width above!) */}
        {connectSession && onCompleteConnectSession && (
          <div className="sm:hidden px-3 py-2 bg-white border-b border-black/[0.06]">
            <button
              type="button"
              disabled={savingConnect}
              onClick={() => void handleFinishConnect()}
              className="w-full min-h-[46px] px-4 rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:opacity-60 text-white text-[0.90625rem] font-semibold shadow-xs flex items-center justify-center gap-2 transition"
            >
              {savingConnect ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{connectSession.mode === 'resume' ? 'Checking…' : 'Saving…'}</span>
                </>
              ) : (
                <>
                  <Check className="w-4 h-4 stroke-[2.6]" />
                  <span>{connectSession.mode === 'resume' ? 'I’m signed in — Check now' : 'I’m signed in — Save'}</span>
                </>
              )}
            </button>
          </div>
        )}

        {/* Connect Session Feedback Error */}
        {connectErr && (
          <div className="px-4 py-2.5 bg-rose-50 border-b border-rose-200 text-rose-800 text-[0.8125rem] flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{connectErr}</span>
          </div>
        )}

        {/* Interactive Touch / Type Strip */}
        {isTakeover && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 sm:px-4 py-2.5 bg-[#F2F7F4] border-b border-[#1D6F52]/15 text-[0.78125rem] text-[#174A38]">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#1D6F52] animate-pulse shrink-0" />
              <span>
                {connectSession
                  ? connectSession.mode === 'resume'
                    ? `Sign in directly on ${connectSession.siteName}’s website (Haven never sees your password). Once your account loads, tap “I’m signed in — Check now”.`
                    : `Sign in directly on ${connectSession.siteName}’s website (Haven never sees your password). Once your account loads, tap “I’m signed in — Save”.`
                  : 'Tap or swipe the screen directly — Haven pauses while you’re in control.'}
              </span>
            </div>
            <form onSubmit={handleTypeSend} className="flex items-center gap-1.5 w-full sm:w-auto">
              <div className="relative flex-1 sm:w-52">
                <input
                  type={maskInput ? 'password' : 'text'}
                  value={typeInput}
                  onChange={(e) => setTypeInput(e.target.value)}
                  placeholder={maskInput ? 'Password…' : 'Type here…'}
                  className="w-full min-h-[44px] pl-3.5 pr-12 rounded-full border border-[#1D6F52]/25 bg-white text-[#18181B] text-[1rem] sm:text-[0.84375rem] focus:outline-none focus:border-[#1D6F52]"
                />
                <button
                  type="button"
                  onClick={() => setMaskInput((v) => !v)}
                  className="absolute right-0 top-1/2 -translate-y-1/2 h-11 w-11 rounded-full flex items-center justify-center text-zinc-500 hover:text-zinc-800"
                  title={maskInput ? 'Show typed text' : 'Hide password while typing'}
                  aria-label={maskInput ? 'Show typed text' : 'Hide password while typing'}
                >
                  {maskInput ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-full bg-[#1D6F52] text-white text-[0.84375rem] font-semibold hover:bg-[#175B43]"
              >
                <Send className="w-3.5 h-3.5" />
                Type
              </button>
              <button
                type="button"
                onClick={() => void onSendInput({ type: 'key', key: 'Backspace' })}
                className="h-11 w-11 rounded-full bg-white border border-black/[0.08] text-zinc-700 flex items-center justify-center shrink-0"
                title="Backspace"
                aria-label="Press Backspace"
              >
                <Delete className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => void onSendInput({ type: 'key', key: 'Enter' })}
                className="h-11 w-11 rounded-full bg-white border border-black/[0.08] text-zinc-700 flex items-center justify-center shrink-0"
                title="Return"
                aria-label="Press Return"
              >
                <CornerDownLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onSendInput({ type: 'scroll', deltaY: -360 })}
                className="hidden sm:inline-flex h-11 w-11 items-center justify-center rounded-full bg-white border border-black/[0.08] text-zinc-600 hover:text-zinc-900 shrink-0"
                title="Scroll up"
                aria-label="Scroll up"
              >
                <ArrowUp className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onSendInput({ type: 'scroll', deltaY: 360 })}
                className="hidden sm:inline-flex h-11 w-11 items-center justify-center rounded-full bg-white border border-black/[0.08] text-zinc-600 hover:text-zinc-900 shrink-0"
                title="Scroll down"
                aria-label="Scroll down"
              >
                <ArrowDown className="w-4 h-4" />
              </button>
            </form>
          </div>
        )}

        {/* Responsive Touch-Enabled Remote Browser Canvas */}
        <div className="relative flex-1 bg-[#ECEBE6] overflow-auto flex items-start sm:items-center justify-center p-2.5 sm:p-4 touch-pan-y">
          {activeFrame ? (
            <div
              className={`relative rounded-2xl overflow-hidden bg-white shadow-[0_8px_30px_rgba(24,24,27,0.1)] border transition ${
                isTakeover
                  ? 'border-[#1D6F52]/50 ring-4 ring-[#1D6F52]/10'
                  : 'border-black/[0.08]'
              }`}
            >
              <img
                src={activeFrame.screenshotDataUrl}
                alt="Private browser view"
                onClick={handleImageClick}
                onTouchStart={handleTouchStart}
                onTouchEnd={handleTouchEnd}
                className={`block max-w-full max-h-[72vh] sm:max-h-[65vh] w-auto h-auto select-none transition ${
                  isTakeover ? 'cursor-crosshair' : 'cursor-default'
                } ${busy ? 'opacity-80' : 'opacity-100'}`}
              />
              {tapDot && (
                <span
                  style={{ left: `${tapDot.xPct}%`, top: `${tapDot.yPct}%` }}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 h-7 w-7 rounded-full border-2 border-[#146C4B] bg-[#146C4B]/25 animate-ping"
                />
              )}
              {busy && (
                <div className="pointer-events-none absolute top-2.5 right-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#18181B]/80 text-white text-[0.71875rem] font-medium backdrop-blur-sm">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Updating…</span>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-16 text-center gap-2.5">
              <div className="h-11 w-11 rounded-full bg-white border border-black/[0.06] flex items-center justify-center text-zinc-400">
                <Globe className="w-5 h-5" />
              </div>
              <p className="text-[0.875rem] font-medium text-zinc-700">No browser running right now</p>
            </div>
          )}
        </div>

        {/* Quiet Footer */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-2.5 bg-white/95 border-t border-black/[0.06] text-[0.71875rem] text-zinc-500">
          <span className="inline-flex items-center gap-1.5">
            <Lock className="w-3 h-3 text-[#1D6F52]" />
            <span>
              {vm.idleSecondsRemaining !== null
                ? `Private room · Clears in ${formatCountdown(vm.idleSecondsRemaining)}`
                : 'Private room · Nothing saved'}
            </span>
          </span>
          <span className="hidden sm:inline text-zinc-500">Tap or swipe directly on the screen</span>
        </div>
      </div>
    </div>
  );
};
