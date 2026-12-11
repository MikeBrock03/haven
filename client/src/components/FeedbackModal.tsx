import React, { useEffect, useRef, useState } from 'react';
import { X, Bug, Sparkles, MessageSquare, CheckCircle2, Loader2, AlertCircle } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { FeedbackKind } from '../types';
import type { AuthedJsonFetch } from './WorkspaceViews';

interface FeedbackModalProps {
  open: boolean;
  onClose: () => void;
  pageContext?: string;
  largeText?: boolean;
  authedFetch?: AuthedJsonFetch;
  onSubmitted?: () => void;
}

const CATEGORIES: Array<{ id: FeedbackKind; label: string; placeholder: string; icon: React.ReactNode }> = [
  {
    id: 'bug',
    label: 'Problem',
    placeholder: 'What went wrong or felt broken? (e.g. "Calendar time was off" or "Button didn’t open")',
    icon: <Bug className="w-4 h-4 shrink-0" />,
  },
  {
    id: 'feature',
    label: 'Idea',
    placeholder: 'What do you wish Haven could do for you?',
    icon: <Sparkles className="w-4 h-4 shrink-0" />,
  },
  {
    id: 'general',
    label: 'General',
    placeholder: 'Share any thoughts, impressions, or suggestions…',
    icon: <MessageSquare className="w-4 h-4 shrink-0" />,
  },
];

export const FeedbackModal: React.FC<FeedbackModalProps> = ({
  open,
  onClose,
  pageContext = 'chat',
  largeText = false,
  authedFetch,
  onSubmitted,
}) => {
  const [kind, setKind] = useState<FeedbackKind>('feature');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const submitSeqRef = useRef(0);

  useEffect(() => {
    submitSeqRef.current += 1;
    setBusy(false);
    if (!open) {
      setMessage('');
      setError(null);
      setSent(false);
      return;
    }
    setError(null);
    setSent(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const activeCategory = CATEGORIES.find((c) => c.id === kind) || CATEGORIES[1];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = message.trim();
    if (clean.length < 3 || busy) return;
    const seq = ++submitSeqRef.current;
    setBusy(true);
    setError(null);
    try {
      if (authedFetch) {
        const res = await authedFetch(
          '/api/feedback',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind, message: clean, pageContext }),
          },
          'Could not send feedback right now — please try again.'
        );
        if (res.stale || seq !== submitSeqRef.current) return;
        if (!res.ok) {
          setError(res.error || 'Could not send feedback right now — please try again.');
          return;
        }
      } else {
        const res = await apiFetch('/api/feedback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind, message: clean, pageContext }),
        });
        if (seq !== submitSeqRef.current) return;
        const data = await res.json().catch(() => ({}));
        if (seq !== submitSeqRef.current) return;
        if (!res.ok) {
          const rawErr = typeof data.error === 'string' ? data.error : '';
          setError(
            rawErr === 'pin_required' || res.status === 401
              ? 'Your session expired — please sign in again.'
              : rawErr === 'rate_limited' || res.status === 429
                ? 'Too many attempts — please wait a moment and try again.'
                : rawErr || 'Could not send feedback right now — please try again.'
          );
          return;
        }
      }
      if (seq !== submitSeqRef.current) return;
      setMessage('');
      setSent(true);
      onSubmitted?.();
    } catch {
      if (seq === submitSeqRef.current) {
        setError('Could not reach Haven right now — please try again.');
      }
    } finally {
      if (seq === submitSeqRef.current) {
        setBusy(false);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#111213]/45 backdrop-blur-[4px] p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Send feedback or feature request"
    >
      <div className="animate-modal w-full sm:max-w-[460px] max-h-[90dvh] flex flex-col overflow-hidden rounded-t-[30px] sm:rounded-[30px] bg-white shadow-[0_32px_90px_-16px_rgba(0,0,0,0.34)] border border-black/[0.07]">
        <div className="flex items-start justify-between gap-3 px-6 pt-6 pb-3 sm:px-7 sm:pt-7 shrink-0">
          <div>
            <h2 className={`font-display font-bold text-[#1C1917] leading-tight ${largeText ? 'text-[1.4375rem]' : 'text-[1.3125rem]'}`}>
              Send Feedback &amp; Ideas
            </h2>
            <p className={`text-[#57534E] mt-0.5 ${largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}>
              Something not working or have an idea? Send a note straight to our team.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="h-11 w-11 rounded-full bg-black/[0.06] hover:bg-black/[0.11] text-[#1C1917] flex items-center justify-center shrink-0"
            aria-label="Close feedback"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 sm:px-7 pt-1 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        {sent ? (
          <div className="rounded-[24px] bg-[#EEF6F1] border border-[#146C4B]/20 p-5 text-center space-y-3">
            <div className="h-12 w-12 rounded-full bg-[#146C4B] text-white flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <div className="font-semibold text-[1.0625rem] text-[#0F4D36]">Thanks for the feedback!</div>
              <p className="text-[0.875rem] text-[#174A38] mt-1">
                Your note was saved directly for review — it really helps make Haven better.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSent(false)}
                className="min-h-[44px] px-4 rounded-full bg-white border border-[#146C4B]/25 text-[#0F4D36] text-[0.875rem] font-semibold"
              >
                Send another
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-5 rounded-full bg-[#146C4B] hover:bg-[#0F553B] text-white text-[0.875rem] font-semibold"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
            {error && (
              <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-[0.875rem] text-rose-700 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Feedback category">
              {CATEGORIES.map((cat) => {
                const selected = kind === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setKind(cat.id)}
                    className={`min-h-[46px] px-2.5 py-2 rounded-2xl border-2 text-[0.8125rem] font-semibold flex items-center justify-center gap-1.5 transition ${
                      selected
                        ? 'bg-[#EEF6F1] border-[#146C4B] text-[#0F4D36]'
                        : 'bg-[#F6F4EE] border-transparent hover:border-black/[0.12] text-[#44403C]'
                    }`}
                  >
                    {cat.icon}
                    <span className="truncate">{cat.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="haven-feedback-text"
                className={`block font-semibold text-[#44403C] ${largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}
              >
                Your note
              </label>
              <textarea
                id="haven-feedback-text"
                required
                minLength={3}
                maxLength={2000}
                rows={4}
                value={message}
                onChange={(e) => {
                  setMessage(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={activeCategory.placeholder}
                className={`w-full px-4 py-3.5 rounded-2xl bg-[#F6F4EE] focus:bg-white border border-black/[0.1] focus:border-[#146C4B] text-[#1C1917] placeholder:text-[#78716C] outline-none resize-none transition ${
                  largeText ? 'text-[1.0625rem]' : 'text-[0.96875rem]'
                }`}
              />
            </div>

            <button
              type="submit"
              disabled={busy || message.trim().length < 3}
              className="w-full min-h-[52px] rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:bg-black/[0.12] disabled:text-zinc-500 text-white text-[1rem] font-semibold shadow-sm flex items-center justify-center gap-2 transition"
            >
              {busy ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Sending…</span>
                </>
              ) : (
                <span>Send feedback</span>
              )}
            </button>
          </form>
        )}
        </div>
      </div>
    </div>
  );
};
