import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Briefcase,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Compass,
  Heart,
  HelpCircle,
  Home,
  MessageCircle,
  Pencil,
  Plane,
  Sparkles,
  Target,
  Trash2,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { GoalArea, MemoryItem } from '../types';

export interface GoalAreaDisplay {
  label: string;
  icon: React.FC<{ className?: string }>;
}

export const GOAL_AREA_DISPLAY: Record<GoalArea, GoalAreaDisplay> = {
  health: { label: 'Health & Wellness', icon: Heart },
  finance: { label: 'Money & Savings', icon: Wallet },
  travel: { label: 'Travel & Trips', icon: Plane },
  home: { label: 'Home & Errands', icon: Home },
  career: { label: 'Work & Projects', icon: Briefcase },
  relationships: { label: 'Family & Friends', icon: Users },
  interests: { label: 'Events & Hobbies', icon: Compass },
  everyday: { label: 'Everyday Life', icon: Target },
};

interface GoalStarterCategory {
  id: string;
  title: string;
  subtitle: string;
  sheetHeading: string;
  chatTemplate: string;
  icon: React.FC<{ className?: string }>;
}

const GOAL_STARTER_CATEGORIES: GoalStarterCategory[] = [
  {
    id: 'health',
    title: 'Health & Wellness',
    subtitle: 'Exercise, sleep, checkups, or feeling better',
    sheetHeading: 'Create a Health & Wellness goal',
    chatTemplate: 'I want to create a Health & Wellness goal: ',
    icon: Heart,
  },
  {
    id: 'finance',
    title: 'Money & Savings',
    subtitle: 'Saving up, bills, budgeting, or retirement',
    sheetHeading: 'Create a Money & Savings goal',
    chatTemplate: 'I want to create a Money & Savings goal: ',
    icon: Wallet,
  },
  {
    id: 'travel',
    title: 'Travel & Trips',
    subtitle: 'Planning a trip, flights, or visiting family',
    sheetHeading: 'Create a Travel & Trips goal',
    chatTemplate: 'I want to create a Travel & Trips goal: ',
    icon: Plane,
  },
  {
    id: 'home',
    title: 'Home & Errands',
    subtitle: 'Repairs, organizing, car care, or moving',
    sheetHeading: 'Create a Home & Errands goal',
    chatTemplate: 'I want to create a Home & Errands goal: ',
    icon: Home,
  },
  {
    id: 'career',
    title: 'Work & Learning',
    subtitle: 'Work projects, career steps, or picking up a skill',
    sheetHeading: 'Create a Work & Learning goal',
    chatTemplate: 'I want to create a Work & Learning goal: ',
    icon: Briefcase,
  },
  {
    id: 'relationships',
    title: 'Family & Friends',
    subtitle: 'Staying in touch, special dates, or family plans',
    sheetHeading: 'Create a Family & Friends goal',
    chatTemplate: 'I want to create a Family & Friends goal: ',
    icon: Users,
  },
  {
    id: 'other',
    title: 'Something else',
    subtitle: 'Any other goal you have in mind',
    sheetHeading: 'Create a new goal',
    chatTemplate: 'I want to create a new goal: ',
    icon: Sparkles,
  },
];

function inferClientGoalArea(title: string, detail?: string): GoalArea {
  const hay = `${title || ''} ${detail || ''}`.toLowerCase();
  if (
    /\b(workout|work\s*out|exercise|gym|run|running|jog|marathon|5k|10k|walk|sleep|diet|nutrition|protein|weight|doctor|dentist|checkup|check-up|therapy|meditat|health|wellness|fitness|stretch|steps|yoga|swim|bike|cycling|hike|hiking)\b/.test(
      hay
    )
  ) {
    return 'health';
  }
  if (
    /\b(save\s+\$|saving|savings|save\s+money|budget|invest|(?:investment|stock|retirement)\s+portfolio|401\s*\(?k\)?|ira|roth|vanguard|fidelity|schwab|tax|taxes|debt|credit\s*(?:card|score)|loan|mortgage|rent|bill|bills|finance|financial|retirement|money|spend|spending|stock|etf|subscription|bank|brokerage)\b/.test(
      hay
    )
  ) {
    return 'finance';
  }
  if (
    /\b(job|career|promot|resume|cv|interview|salary|raise|manager|startup|business|client|project|ship|launch|workplace|at\s+work|networking|linkedin|portfolio|coding|programming)\b/.test(
      hay
    )
  ) {
    return 'career';
  }
  if (
    /\b(flights?|trips?|travel|vacation|hotels?|passport|visa|itinerary|airbnb|airlines?|airport|pack|packing|tokyo|europe|hawaii|paris|japan|mexico|road\s*trip|getaway)\b/.test(
      hay
    )
  ) {
    return 'travel';
  }
  if (
    /\b(mom|dad|mother|father|sister|brother|wife|husband|partner|boyfriend|girlfriend|friend|family|birthday|anniversary|gift|wedding|dinner\s+with|call\s+(?:mom|dad)|pet|dog|cat|vet)\b/.test(
      hay
    )
  ) {
    return 'relationships';
  }
  if (
    /\b(read|book|books|guitar|piano|cook|cooking|baking|recipe|language|spanish|french|japanese|italian|mandarin|chess|photo|paint|draw|sketch|golf|tennis|surf|ski|pottery|hobby|hobbies|learn|course|podcast|music|craft|writing|journal|party|parties|concert|festival|hangout|event|restaurant|dining)\b/.test(
      hay
    )
  ) {
    return 'interests';
  }
  if (
    /\b(house|home|around\s+the\s+house|apartment|clean|declutter|organiz|repair|fix|plumber|electrician|garage|closet|yard|garden|furniture|move|moving|lease|grocery|groceries|laundry|dmv|renew|car\s+service|oil\s+change|errand|appliance)\b/.test(
      hay
    )
  ) {
    return 'home';
  }
  return 'everyday';
}

function formatRelevantDateLabel(raw?: string): string | null {
  if (!raw) return null;
  const annual = raw.match(/^(\d{2})-(\d{2})$/);
  if (annual) {
    const dt = new Date(Date.UTC(2024, Number(annual[1]) - 1, Number(annual[2]), 12));
    return `${dt.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })} · Yearly`;
  }
  const full = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (full) {
    const dt = new Date(Date.UTC(Number(full[1]), Number(full[2]) - 1, Number(full[3]), 12));
    return dt.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
  }
  return null;
}

interface GoalsViewProps {
  items: MemoryItem[];
  assistantName?: string;
  largeText?: boolean;
  unreadChat?: boolean;
  focusMemoryId?: string | null;
  onClearFocusMemory?: () => void;
  onUpdate: (
    id: string,
    patch: {
      status?: 'active' | 'done' | null;
    }
  ) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onBackToChat: () => void;
  onStartChatWithPrompt: (promptText: string) => void;
  onSendChatPrompt?: (promptText: string) => void;
}

export const GoalsView: React.FC<GoalsViewProps> = ({
  items,
  assistantName = 'Haven',
  largeText = false,
  unreadChat = false,
  focusMemoryId = null,
  onClearFocusMemory,
  onUpdate,
  onDelete,
  onBackToChat,
  onStartChatWithPrompt,
  onSendChatPrompt,
}) => {
  const [showCompleted, setShowCompleted] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<GoalStarterCategory | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [togglingIds, setTogglingIds] = useState<Set<string>>(() => new Set());
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const scrollTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Escape closes the "Create a X goal" sheet cleanly
  useEffect(() => {
    if (!selectedCategory) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setSelectedCategory(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedCategory]);

  // ONLY surface Goals & Tasks on the frontend — background People/Preferences/Notes stay quietly in the backend!
  const { activeGoals, completedGoals } = useMemo(() => {
    const active: MemoryItem[] = [];
    const completed: MemoryItem[] = [];
    for (const item of items) {
      if (item.category === 'goal' || item.category === 'task') {
        if (item.status === 'done') completed.push(item);
        else active.push(item);
      }
    }
    return { activeGoals: active, completedGoals: completed };
  }, [items]);

  // Focus specific goal if deep-linked from chat
  useEffect(() => {
    if (!focusMemoryId) return;
    const target = items.find(
      (m) => m.id === focusMemoryId && (m.category === 'goal' || m.category === 'task')
    );
    if (target) {
      if (target.status === 'done') setShowCompleted(true);
      if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      setHighlightedId(target.id);
      scrollTimerRef.current = window.setTimeout(() => {
        cardRefs.current.get(target.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        scrollTimerRef.current = null;
      }, 80);
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedId((cur) => (cur === target.id ? null : cur));
        highlightTimerRef.current = null;
      }, 2000);
    }
    onClearFocusMemory?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusMemoryId]);

  const handleToggleDone = (item: MemoryItem) => {
    if (togglingIds.has(item.id)) return;
    const isDone = item.status === 'done';
    setActionError(null);
    setTogglingIds((prev) => {
      const next = new Set(prev);
      next.add(item.id);
      return next;
    });
    onUpdate(item.id, { status: isDone ? 'active' : 'done' })
      .catch((err) => {
        setActionError(
          err instanceof Error && err.message
            ? err.message
            : 'Could not update that goal right now — please try again.'
        );
      })
      .finally(() => {
        setTogglingIds((prev) => {
          if (!prev.has(item.id)) return prev;
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
      });
  };

  const handleDeleteItem = (id: string) => {
    if (deletingIds.has(id)) return;
    setConfirmDeleteId(null);
    setActionError(null);
    setDeletingIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    onDelete(id)
      .catch((err) => {
        setActionError(
          err instanceof Error && err.message
            ? err.message
            : 'Could not remove that goal right now — please try again.'
        );
      })
      .finally(() => {
        setDeletingIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      });
  };

  const launchGoalWorkInChat = (promptText: string) => {
    if (onSendChatPrompt) onSendChatPrompt(promptText);
    else onStartChatWithPrompt(promptText);
  };

  const handleConfirmStarterSheet = () => {
    if (!selectedCategory) return;
    const template = selectedCategory.chatTemplate;
    setSelectedCategory(null);
    onStartChatWithPrompt(template);
  };

  const renderGoalCard = (item: MemoryItem) => {
    const isDone = item.status === 'done';
    const isToggling = togglingIds.has(item.id);
    const isDeleting = deletingIds.has(item.id);
    const isConfirming = confirmDeleteId === item.id;
    const isHighlighted = highlightedId === item.id;
    const areaId = item.goalArea || inferClientGoalArea(item.title, item.detail);
    const areaDisp = GOAL_AREA_DISPLAY[areaId] || GOAL_AREA_DISPLAY.everyday;
    const AreaIcon = areaDisp.icon;
    const dateBadge = formatRelevantDateLabel(item.relevantDate);

    return (
      <div
        key={item.id}
        ref={(el) => {
          if (el) cardRefs.current.set(item.id, el);
          else cardRefs.current.delete(item.id);
        }}
        className={`rounded-[22px] border p-4 transition ${
          isHighlighted
            ? 'bg-[#EEF6F1] border-[#146C4B]/50 ring-2 ring-[#146C4B]/20'
            : isDone
              ? 'bg-[#FAF9F6] border-black/[0.06] opacity-80'
              : 'bg-white border-black/[0.09] shadow-[0_2px_10px_rgba(24,24,27,0.03)]'
        }`}
      >
        <div className="flex items-start gap-2.5">
          <button
            type="button"
            disabled={isToggling}
            onClick={() => handleToggleDone(item)}
            className="h-11 w-11 -ml-1.5 -mt-1 rounded-full flex items-center justify-center text-zinc-500 hover:text-[#1D6F52] hover:bg-[#EEF6F1] transition shrink-0 disabled:opacity-50"
            aria-label={isDone ? `Mark "${item.title}" active again` : `Complete "${item.title}"`}
            title={isDone ? 'Mark active again' : 'Mark complete'}
          >
            {isDone ? (
              <CheckCircle2 className="w-[22px] h-[22px] text-[#1D6F52]" />
            ) : (
              <Circle className="w-[22px] h-[22px]" />
            )}
          </button>

          <div className="flex-1 min-w-0 space-y-2">
            {/* Clean metadata line (plain text, zero pill clutter) */}
            <div className="flex items-center gap-2 flex-wrap text-[0.78125rem] font-medium text-zinc-500">
              <span className="inline-flex items-center gap-1 text-[#174A38]">
                <AreaIcon className="w-3.5 h-3.5 shrink-0" />
                <span>{areaDisp.label}</span>
              </span>
              {dateBadge && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-zinc-600">
                    <Calendar className="w-3.5 h-3.5 text-[#1D6F52] shrink-0" />
                    <span>{dateBadge}</span>
                  </span>
                </>
              )}
            </div>

            {/* Goal Text */}
            <div>
              <h3
                className={`font-semibold text-[#18181B] leading-snug break-words ${
                  isDone ? 'line-through text-zinc-500' : ''
                } ${largeText ? 'text-[1.09375rem]' : 'text-[1rem]'}`}
              >
                {item.title}
              </h3>
              {item.detail && (
                <p
                  className={`text-zinc-600 mt-1 leading-relaxed break-words ${
                    largeText ? 'text-[0.96875rem]' : 'text-[0.875rem]'
                  }`}
                >
                  {item.detail}
                </p>
              )}
            </div>

            {/* Missing Detail Nudge */}
            {!isDone && item.needsDetail && (
              <div className="rounded-xl bg-amber-50/90 border border-amber-200/70 px-3 py-2.5 flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-start gap-1.5 text-[0.8125rem] font-medium text-amber-900 min-w-0 flex-1">
                  <HelpCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span className="break-words min-w-0">{item.needsDetail}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onStartChatWithPrompt(`About my goal "${item.title}": `)}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-amber-100/90 hover:bg-amber-200/70 text-[0.8125rem] font-semibold text-amber-950 transition"
                >
                  Reply in chat
                </button>
              </div>
            )}

            {/* Action row */}
            <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
              {!isDone ? (
                <button
                  type="button"
                  onClick={() =>
                    launchGoalWorkInChat(`Help me take the next step on my goal: ${item.title}.`)
                  }
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#EEF6F1] hover:bg-[#DDEEE4] text-[#174A38] text-[0.84375rem] font-semibold inline-flex items-center gap-1.5 transition"
                >
                  <MessageCircle className="w-4 h-4 shrink-0" />
                  <span>Work on this</span>
                </button>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-1">
                {isConfirming ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => setConfirmDeleteId(null)}
                      className="min-h-[44px] px-3.5 rounded-xl bg-[#F4F3EE] text-zinc-700 text-[0.84375rem] font-medium disabled:opacity-60"
                    >
                      Keep
                    </button>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => handleDeleteItem(item.id)}
                      className="min-h-[44px] px-3.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-[0.84375rem] font-semibold transition"
                    >
                      {isDeleting ? 'Removing…' : 'Remove'}
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() =>
                        onStartChatWithPrompt(`Update my goal "${item.title}": `)
                      }
                      className="h-11 w-11 rounded-full text-zinc-500 hover:text-[#18181B] hover:bg-[#F4F3EE] flex items-center justify-center transition disabled:opacity-40"
                      aria-label={`Edit "${item.title}" in chat`}
                      title="Edit in chat"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => setConfirmDeleteId(item.id)}
                      className="h-11 w-11 rounded-full text-zinc-500 hover:text-rose-700 hover:bg-rose-50 flex items-center justify-center transition disabled:opacity-40"
                      aria-label={`Remove "${item.title}"`}
                      title="Remove goal"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-white relative">
      {/* Unified Single Top Bar */}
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

        <h1
          className={`font-semibold tracking-[-0.02em] text-[#18181B] text-center truncate px-1 ${
            largeText ? 'text-[1.15625rem]' : 'text-[1.0625rem]'
          }`}
        >
          Goals
        </h1>

        <div aria-hidden="true" className="w-2 sm:w-[88px] shrink-0" />
      </header>

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 pb-[max(1.75rem,env(safe-area-inset-bottom))] space-y-6">
        {actionError && (
          <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 flex items-center justify-between gap-2 text-[0.84375rem] font-medium text-rose-800">
            <span className="break-words min-w-0 flex-1">{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="h-11 w-11 -mr-1.5 rounded-full hover:bg-rose-100 flex items-center justify-center shrink-0"
              aria-label="Dismiss error"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Section 1: Actual Goals */}
        <section className="space-y-3" aria-label="Your goals">
          <div className="flex items-baseline justify-between gap-2 px-1">
            <h2 className={`font-semibold text-[#18181B] ${largeText ? 'text-[1.125rem]' : 'text-[1rem]'}`}>
              Your goals
            </h2>
            {activeGoals.length > 0 && (
              <span className="text-[0.8125rem] font-medium text-zinc-500 tabular-nums">
                {activeGoals.length} active
              </span>
            )}
          </div>

          {activeGoals.length > 0 ? (
            <div className="space-y-2.5">{activeGoals.map((item) => renderGoalCard(item))}</div>
          ) : (
            <div className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.07] px-4 py-4">
              <p className={`text-zinc-700 leading-relaxed ${largeText ? 'text-[1rem]' : 'text-[0.90625rem]'}`}>
                No goals saved yet. Pick an area below and we’ll shape one together in chat.
              </p>
            </div>
          )}

          {/* Collapsible Completed Goals */}
          {completedGoals.length > 0 && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowCompleted((v) => !v)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-2xl bg-[#FAF9F6] hover:bg-[#F3F1EA] border border-black/[0.06] flex items-center justify-between text-[0.875rem] font-semibold text-zinc-700 transition"
                aria-expanded={showCompleted}
              >
                <span className="inline-flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#1D6F52]" />
                  <span>Completed ({completedGoals.length})</span>
                </span>
                {showCompleted ? (
                  <ChevronDown className="w-4 h-4 text-zinc-500" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-zinc-500" />
                )}
              </button>
              {showCompleted && (
                <div className="space-y-2.5 mt-2.5">
                  {completedGoals.map((item) => renderGoalCard(item))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Section 2: Ideas for Goals (Clean Vertical Category List — ZERO Pills, ZERO Text Inputs!) */}
        <section className="space-y-2.5" aria-label="Start a new goal">
          <div className="px-1 space-y-0.5">
            <h2 className={`font-semibold text-[#18181B] ${largeText ? 'text-[1.125rem]' : 'text-[1rem]'}`}>
              Start a new goal
            </h2>
            <p className={`text-zinc-600 leading-snug ${largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}>
              Pick a category — we’ll refine it together in chat with {assistantName}.
            </p>
          </div>

          <div className="rounded-[24px] bg-[#FAF9F6] border border-black/[0.07] divide-y divide-black/[0.06] overflow-hidden">
            {GOAL_STARTER_CATEGORIES.map((cat) => {
              const Icon = cat.icon;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className="w-full min-h-[64px] px-4 py-3 flex items-center gap-3.5 text-left hover:bg-[#F3F1EA] active:bg-[#ECE9E0] transition"
                >
                  <span className="h-10 w-10 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0">
                    <Icon className="w-5 h-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div
                      className={`font-semibold text-[#18181B] leading-snug ${
                        largeText ? 'text-[1.0625rem]' : 'text-[0.96875rem]'
                      }`}
                    >
                      {cat.title}
                    </div>
                    <div
                      className={`text-zinc-600 leading-snug mt-0.5 ${
                        largeText ? 'text-[0.90625rem]' : 'text-[0.8125rem]'
                      }`}
                    >
                      {cat.subtitle}
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" />
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Bottom Sheet / Modal: "Create a [X] goal" -> sets template & starts in main chat */}
      {selectedCategory && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[3px] flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedCategory(null);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="goal-starter-sheet-title"
        >
          <div className="w-full max-w-[440px] rounded-t-[28px] sm:rounded-[28px] bg-white border border-black/[0.08] shadow-[0_24px_70px_rgba(0,0,0,0.28)] overflow-hidden pb-[max(1.25rem,env(safe-area-inset-bottom))]">
            <div className="px-5 pt-5 pb-3 flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <span className="h-11 w-11 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0">
                  <selectedCategory.icon className="w-5 h-5" />
                </span>
                <h2
                  id="goal-starter-sheet-title"
                  className={`font-semibold text-[#18181B] leading-snug ${
                    largeText ? 'text-[1.1875rem]' : 'text-[1.09375rem]'
                  }`}
                >
                  {selectedCategory.sheetHeading}
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setSelectedCategory(null)}
                className="h-11 w-11 -mr-1.5 -mt-1 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] text-zinc-700 flex items-center justify-center shrink-0 transition"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-5 pb-2 space-y-4">
              <p className={`text-zinc-700 leading-relaxed ${largeText ? 'text-[1rem]' : 'text-[0.9375rem]'}`}>
                No forms to fill out. We’ll open your chat with {assistantName} so you can describe what you’re aiming for, refine it together, and figure out where to start.
              </p>

              <div className="rounded-2xl bg-[#FAF9F6] border border-black/[0.07] px-4 py-3 space-y-1">
                <div className="text-[0.75rem] font-semibold uppercase tracking-wide text-zinc-500">
                  Your message will start with
                </div>
                <p className={`font-medium text-[#18181B] leading-snug ${largeText ? 'text-[1rem]' : 'text-[0.90625rem]'}`}>
                  “{selectedCategory.chatTemplate}…”
                </p>
              </div>

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={handleConfirmStarterSheet}
                  className={`w-full min-h-[50px] px-5 rounded-2xl bg-[#146C4B] hover:bg-[#0F553B] text-white font-semibold inline-flex items-center justify-center gap-2 transition ${
                    largeText ? 'text-[1.03125rem]' : 'text-[0.96875rem]'
                  }`}
                >
                  <MessageCircle className="w-5 h-5 shrink-0" />
                  <span>Start in chat</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedCategory(null)}
                  className="w-full min-h-[44px] px-4 rounded-2xl text-zinc-600 hover:bg-[#F4F3EE] font-medium text-[0.90625rem] transition"
                >
                  Not now
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
