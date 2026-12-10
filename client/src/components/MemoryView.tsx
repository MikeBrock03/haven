import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Briefcase,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Compass,
  Heart,
  HelpCircle,
  Home,
  Lightbulb,
  Lock,
  MessageCircle,
  Pencil,
  Plane,
  Plus,
  RefreshCw,
  Sparkles,
  Target,
  Trash2,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { GoalArea, HavenIdea, MemoryCategory, MemoryItem } from '../types';

interface MemoryViewProps {
  items: MemoryItem[];
  ideas?: HavenIdea[];
  ideasLoading?: boolean;
  ideasError?: string | null;
  ideasInvalidationSeq?: number;
  assistantName?: string;
  largeText?: boolean;
  focusMemoryId?: string | null;
  onClearFocusMemory?: () => void;
  onAdd: (input: {
    category: MemoryCategory;
    title: string;
    detail: string;
    goalArea?: GoalArea;
    subject?: string;
    relevantDate?: string;
  }) => Promise<void>;
  onUpdate: (
    id: string,
    patch: {
      category?: MemoryCategory;
      title?: string;
      detail?: string;
      goalArea?: GoalArea | null;
      subject?: string | null;
      relevantDate?: string | null;
      status?: 'active' | 'done' | null;
      needsDetail?: string | null;
    }
  ) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onLoadIdeas?: () => Promise<void>;
  onRefreshIdeas?: () => Promise<void>;
  onDismissIdea?: (id: string) => Promise<void>;
  onRunIdea?: (idea: HavenIdea) => Promise<void>;
  onBackToChat?: () => void;
  onStartChatWithPrompt?: (promptText: string) => void;
  onSendChatPrompt?: (promptText: string) => void;
}

interface GoalAreaConfig {
  id: GoalArea;
  label: string;
  shortLabel: string;
  sentenceStart: string;
  icon: React.FC<{ className?: string }>;
  pillClass: string;
}

const GOAL_AREAS: GoalAreaConfig[] = [
  {
    id: 'health',
    label: 'Health',
    shortLabel: 'Health',
    sentenceStart: 'I want to improve my health by ',
    icon: Heart,
    pillClass: 'bg-emerald-50 text-emerald-800 border-emerald-200/70',
  },
  {
    id: 'finance',
    label: 'Money',
    shortLabel: 'Money',
    sentenceStart: 'I want to save money for ',
    icon: Wallet,
    pillClass: 'bg-amber-50 text-amber-900 border-amber-200/70',
  },
  {
    id: 'travel',
    label: 'Travel',
    shortLabel: 'Travel',
    sentenceStart: 'I want to plan a trip to ',
    icon: Plane,
    pillClass: 'bg-indigo-50 text-indigo-900 border-indigo-200/70',
  },
  {
    id: 'home',
    label: 'Home',
    shortLabel: 'Home',
    sentenceStart: 'Around the house, I want to ',
    icon: Home,
    pillClass: 'bg-stone-100 text-stone-800 border-stone-200/80',
  },
  {
    id: 'relationships',
    label: 'Family',
    shortLabel: 'Family',
    sentenceStart: 'With family, I want to ',
    icon: Users,
    pillClass: 'bg-rose-50 text-rose-900 border-rose-200/70',
  },
  {
    id: 'career',
    label: 'Work',
    shortLabel: 'Work',
    sentenceStart: 'At work, I want to ',
    icon: Briefcase,
    pillClass: 'bg-sky-50 text-sky-900 border-sky-200/70',
  },
  {
    id: 'interests',
    label: 'Hobby',
    shortLabel: 'Hobby',
    sentenceStart: 'I want to learn ',
    icon: Compass,
    pillClass: 'bg-violet-50 text-violet-900 border-violet-200/70',
  },
  {
    id: 'everyday',
    label: 'Everyday',
    shortLabel: 'Everyday',
    sentenceStart: 'I want to ',
    icon: Target,
    pillClass: 'bg-[#EEF6F1] text-[#174A38] border-[#1D6F52]/20',
  },
];

const AREA_BY_ID: Record<GoalArea, GoalAreaConfig> = GOAL_AREAS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<GoalArea, GoalAreaConfig>
);

const STARTER_AREAS: GoalAreaConfig[] = GOAL_AREAS.filter((a) => a.id !== 'everyday');
const STARTER_PREFIXES_NORM = new Set(STARTER_AREAS.map((a) => a.sentenceStart.trim().toLowerCase()));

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
    /\b(read|book|books|guitar|piano|cook|cooking|baking|recipe|language|spanish|french|japanese|italian|mandarin|chess|photo|paint|draw|sketch|golf|tennis|surf|ski|pottery|hobby|hobbies|learn|course|podcast|music|craft|writing|journal)\b/.test(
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

export const MemoryView: React.FC<MemoryViewProps> = ({
  items,
  ideas = [],
  ideasLoading = false,
  ideasError = null,
  ideasInvalidationSeq = 0,
  assistantName = 'Haven',
  largeText = false,
  focusMemoryId = null,
  onClearFocusMemory,
  onAdd,
  onUpdate,
  onDelete,
  onLoadIdeas,
  onRefreshIdeas,
  onDismissIdea,
  onRunIdea,
  onBackToChat,
  onStartChatWithPrompt,
  onSendChatPrompt,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'goals' | 'ideas'>('goals');
  const [showCompleted, setShowCompleted] = useState(false);

  // Plain-text goal notepad state (zero form intake!)
  const [goalDraft, setGoalDraft] = useState('');
  const [starterHintArea, setStarterHintArea] = useState<GoalArea | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [savingAdd, setSavingAdd] = useState(false);
  const draftInputRef = useRef<HTMLTextAreaElement | null>(null);

  // Focus highlight (when jumping to a goal from chat)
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

  // Card action states (per-item Sets so toggling/removing one item never freezes others)
  const [actionError, setActionError] = useState<string | null>(null);
  const [togglingIds, setTogglingIds] = useState<Set<string>>(() => new Set());
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Plain-text inline edit state (single text box — no intake form!)
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Ideas card action states
  const [savingIdeaId, setSavingIdeaId] = useState<string | null>(null);
  const [dismissingIdeaId, setDismissingIdeaId] = useState<string | null>(null);
  const [runningIdeaId, setRunningIdeaId] = useState<string | null>(null);

  // ONLY surface Goals & Tasks on the frontend — background People/Preferences/Notes stay quietly in the backend!
  const { activeGoals, completedGoals, activeGoalTitleSet } = useMemo(() => {
    const active: MemoryItem[] = [];
    const completed: MemoryItem[] = [];
    const titleSet = new Set<string>();
    for (const item of items) {
      if (item.category === 'goal' || item.category === 'task') {
        if (item.status === 'done') {
          completed.push(item);
        } else {
          active.push(item);
          titleSet.add(item.title.trim().toLowerCase());
        }
      }
    }
    return {
      activeGoals: active,
      completedGoals: completed,
      activeGoalTitleSet: titleSet,
    };
  }, [items]);

  // Auto-fetch / refresh Ideas when opening the Ideas tab or after external state invalidation
  useEffect(() => {
    if (activeSubTab === 'ideas' && onLoadIdeas) {
      void onLoadIdeas();
    }
  }, [activeSubTab, ideasInvalidationSeq, onLoadIdeas]);

  // Focus specific goal if deep-linked from chat
  useEffect(() => {
    if (!focusMemoryId) return;
    const target = items.find(
      (m) => m.id === focusMemoryId && (m.category === 'goal' || m.category === 'task')
    );
    if (target) {
      setActiveSubTab('goals');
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

  const switchSubTab = (next: 'goals' | 'ideas') => {
    setActiveSubTab(next);
    setEditingId(null);
    setConfirmDeleteId(null);
    setFormError(null);
    setActionError(null);
  };

  // Clicking a starter button starts the sentence in the plain-text box and puts the cursor at the end!
  const handleStarterClick = (area: GoalAreaConfig) => {
    setFormError(null);
    setEditingId(null);
    setConfirmDeleteId(null);
    const trimmed = goalDraft.trim().toLowerCase();
    const shouldInsertStarter = !trimmed || STARTER_PREFIXES_NORM.has(trimmed);
    const nextText = shouldInsertStarter ? area.sentenceStart : goalDraft;
    if (shouldInsertStarter) {
      setGoalDraft(nextText);
      setStarterHintArea(area.id);
    }
    window.requestAnimationFrame(() => {
      const el = draftInputRef.current;
      if (!el) return;
      el.focus();
      const pos = nextText.length;
      try {
        el.setSelectionRange(pos, pos);
      } catch {
        // ignore selection errors on older browsers
      }
    });
  };

  const handleSavePlainGoal = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleaned = goalDraft.replace(/\s+/g, ' ').trim();
    if (!cleaned || savingAdd) return;
    if (STARTER_PREFIXES_NORM.has(cleaned.toLowerCase())) {
      setFormError('Finish your sentence before saving.');
      draftInputRef.current?.focus();
      return;
    }
    setFormError(null);
    setSavingAdd(true);
    try {
      const inferred = inferClientGoalArea(cleaned);
      const area: GoalArea =
        inferred !== 'everyday' ? inferred : starterHintArea || 'everyday';
      // Keep full sentence cleanly in title (up to 220 chars); overflow gracefully into detail if very long
      const titlePart = cleaned.length <= 220 ? cleaned : cleaned.slice(0, 220).trim();
      const detailPart = cleaned.length > 220 ? cleaned.slice(220, 620).trim() : '';
      await onAdd({
        category: 'goal',
        goalArea: area,
        title: titlePart,
        detail: detailPart,
      });
      setGoalDraft('');
      setStarterHintArea(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save that goal.');
    } finally {
      setSavingAdd(false);
    }
  };

  const startEditing = (item: MemoryItem) => {
    setConfirmDeleteId(null);
    setEditError(null);
    setEditingId(item.id);
    const combined = item.detail?.trim()
      ? `${item.title.trim()} — ${item.detail.trim()}`
      : item.title.trim();
    setEditText(combined);
  };

  const handleSaveEdit = async (e: React.FormEvent, item: MemoryItem) => {
    e.preventDefault();
    const cleaned = editText.replace(/\s+/g, ' ').trim();
    if (!cleaned || savingEdit) return;
    setEditError(null);
    setSavingEdit(true);
    try {
      const nextTitle = cleaned.length <= 220 ? cleaned : cleaned.slice(0, 220).trim();
      const nextDetail = cleaned.length > 220 ? cleaned.slice(220, 620).trim() : '';
      const nextArea = inferClientGoalArea(nextTitle, nextDetail);
      const changed = nextTitle !== item.title || nextDetail !== (item.detail || '');
      await onUpdate(item.id, {
        title: nextTitle,
        detail: nextDetail,
        goalArea: nextArea,
        ...(changed ? { needsDetail: null } : {}),
      });
      setEditingId(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Could not update that goal.');
    } finally {
      setSavingEdit(false);
    }
  };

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

  const launchGoalChatPrompt = (promptText: string) => {
    if (onSendChatPrompt) {
      onSendChatPrompt(promptText);
    } else if (onStartChatWithPrompt) {
      onStartChatWithPrompt(promptText);
    }
  };

  const handleRunIdeaClick = async (idea: HavenIdea) => {
    if (!onRunIdea || runningIdeaId || ideasLoading) return;
    setRunningIdeaId(idea.id);
    setActionError(null);
    try {
      await onRunIdea(idea);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not start that idea right now.');
    } finally {
      setRunningIdeaId(null);
    }
  };

  const isIdeaAlreadySavedAsGoal = (ideaTitle: string): boolean => {
    const norm = ideaTitle.trim().toLowerCase();
    const stripped = norm.replace(/^make progress on:\s*/i, '').trim();
    return activeGoalTitleSet.has(norm) || (Boolean(stripped) && activeGoalTitleSet.has(stripped));
  };

  const handleSaveIdeaAsGoal = async (idea: HavenIdea) => {
    const alreadySaved = isIdeaAlreadySavedAsGoal(idea.title);
    if (savingIdeaId || alreadySaved) return;
    setSavingIdeaId(idea.id);
    setActionError(null);
    try {
      await onAdd({
        category: 'goal',
        goalArea: idea.area,
        title: idea.title,
        detail: idea.whyItFits,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not save that idea as a goal.');
    } finally {
      setSavingIdeaId(null);
    }
  };

  const handleDismiss = async (id: string) => {
    if (!onDismissIdea || dismissingIdeaId || ideasLoading) return;
    setDismissingIdeaId(id);
    setActionError(null);
    try {
      await onDismissIdea(id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not dismiss that idea right now.');
    } finally {
      setDismissingIdeaId(null);
    }
  };

  const renderGoalCard = (item: MemoryItem) => {
    const isConfirming = confirmDeleteId === item.id;
    const isEditing = editingId === item.id;
    const isDone = item.status === 'done';
    const isDeleting = deletingIds.has(item.id);
    const isToggling = togglingIds.has(item.id);
    const isHighlighted = highlightedId === item.id;
    const areaId = item.goalArea || inferClientGoalArea(item.title, item.detail);
    const areaCfg = AREA_BY_ID[areaId] || AREA_BY_ID.everyday;
    const AreaIcon = areaCfg.icon;
    const dateBadge = formatRelevantDateLabel(item.relevantDate);

    if (isEditing) {
      return (
        <form
          key={item.id}
          ref={(el) => {
            if (el) cardRefs.current.set(item.id, el as unknown as HTMLDivElement);
            else cardRefs.current.delete(item.id);
          }}
          onSubmit={(e) => void handleSaveEdit(e, item)}
          className="rounded-[22px] bg-[#FAF9F6] border border-[#1D6F52]/35 p-4 space-y-3"
        >
          <div className="space-y-1">
            <label
              htmlFor={`goal-plain-edit-${item.id}`}
              className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
            >
              Edit goal
            </label>
            <textarea
              id={`goal-plain-edit-${item.id}`}
              required
              autoFocus
              rows={2}
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSaveEdit(e, item);
                }
              }}
              placeholder="Write your goal in plain words…"
              className={`w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[#18181B] outline-none focus:border-[#1D6F52] resize-none ${
                largeText ? 'text-[17px]' : 'text-[15.5px]'
              }`}
            />
          </div>
          {editError && <p className="text-[13.5px] font-medium text-rose-700">{editError}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={savingEdit}
              onClick={() => setEditingId(null)}
              className="min-h-[44px] px-4 rounded-full bg-[#ECEAE3] text-[14px] font-medium text-zinc-700 hover:text-zinc-900 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingEdit || !editText.trim()}
              className="min-h-[44px] px-5 rounded-full bg-[#18181B] hover:bg-[#1D6F52] disabled:opacity-60 text-white text-[14px] font-semibold inline-flex items-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              <span>{savingEdit ? 'Saving…' : 'Save'}</span>
            </button>
          </div>
        </form>
      );
    }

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
            {/* Meta badges */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[12px] font-semibold ${areaCfg.pillClass}`}
              >
                <AreaIcon className="w-3 h-3" />
                <span>{areaCfg.shortLabel}</span>
              </span>

              {item.source === 'learned' && !isDone && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F5F4F0] text-zinc-600 text-[12px] font-medium">
                  <Sparkles className="w-3 h-3 text-[#1D6F52]" />
                  <span>From chat</span>
                </span>
              )}

              {dateBadge && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F5F4F0] text-zinc-700 text-[12px] font-medium">
                  <Calendar className="w-3 h-3 text-[#1D6F52]" />
                  <span>{dateBadge}</span>
                </span>
              )}
            </div>

            {/* Goal Text */}
            <div>
              <h3
                className={`font-semibold text-[#18181B] leading-snug break-words ${
                  isDone ? 'line-through text-zinc-500' : ''
                } ${largeText ? 'text-[17.5px]' : 'text-[16px]'}`}
              >
                {item.title}
              </h3>
              {item.detail && (
                <p
                  className={`text-zinc-600 mt-1 leading-relaxed break-words ${
                    largeText ? 'text-[15.5px]' : 'text-[14px]'
                  }`}
                >
                  {item.detail}
                </p>
              )}
            </div>

            {/* Missing Detail Nudge */}
            {!isDone && item.needsDetail && (
              <div className="rounded-xl bg-amber-50/90 border border-amber-200/70 px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-start gap-1.5 text-[13px] font-medium text-amber-900 min-w-0 flex-1">
                  <HelpCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span className="break-words min-w-0">{item.needsDetail}</span>
                </div>
                {(onSendChatPrompt || onStartChatWithPrompt) && (
                  <button
                    type="button"
                    onClick={() =>
                      onStartChatWithPrompt
                        ? onStartChatWithPrompt(`About "${item.title}": `)
                        : launchGoalChatPrompt(`Let’s fill in the details for my goal: ${item.title}`)
                    }
                    className="min-h-[44px] px-3 py-2 rounded-full bg-amber-100/80 hover:bg-amber-200/70 text-[13px] font-semibold text-amber-950 transition"
                  >
                    Add detail in chat
                  </button>
                )}
              </div>
            )}

            {/* Action row */}
            <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
              {!isDone && (onSendChatPrompt || onStartChatWithPrompt) ? (
                <button
                  type="button"
                  onClick={() =>
                    launchGoalChatPrompt(`Help me take the next step on my goal: ${item.title}.`)
                  }
                  className="min-h-[44px] px-4 py-2 rounded-full bg-[#EEF6F1] hover:bg-[#DDEEE4] text-[#174A38] text-[13.5px] font-semibold inline-flex items-center gap-1.5 transition"
                >
                  <MessageCircle className="w-4 h-4" />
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
                      className="min-h-[44px] px-3.5 rounded-full bg-[#F4F3EE] text-zinc-700 text-[13.5px] font-medium disabled:opacity-60"
                    >
                      Keep
                    </button>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => handleDeleteItem(item.id)}
                      className="min-h-[44px] px-3.5 rounded-full bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-[13.5px] font-semibold transition"
                    >
                      {isDeleting ? 'Removing…' : 'Remove'}
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => startEditing(item)}
                      className="h-11 w-11 rounded-full text-zinc-500 hover:text-[#18181B] hover:bg-[#F4F3EE] flex items-center justify-center transition disabled:opacity-40"
                      aria-label={`Edit "${item.title}"`}
                      title="Edit goal"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => {
                        setEditingId(null);
                        setConfirmDeleteId(item.id);
                      }}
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
    <div className="space-y-4">
      {onBackToChat && (
        <div>
          <button
            type="button"
            onClick={onBackToChat}
            className="min-h-[44px] -ml-2 px-3 rounded-full text-zinc-700 hover:bg-[#F4F3EE] font-semibold inline-flex items-center gap-1.5 text-[14.5px] transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Chat</span>
          </button>
        </div>
      )}

      {/* Clean 2-Segment Switcher: Goals | Ideas */}
      <div
        role="tablist"
        aria-label="Goals and Ideas"
        className="grid grid-cols-2 gap-1.5 p-1.5 rounded-[20px] bg-[#F4F3EE] border border-black/[0.05]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === 'goals'}
          onClick={() => switchSubTab('goals')}
          className={`min-h-[44px] px-3 py-2 rounded-[14px] inline-flex items-center justify-center gap-1.5 font-semibold transition whitespace-nowrap ${
            largeText ? 'text-[15.5px]' : 'text-[14.5px]'
          } ${
            activeSubTab === 'goals'
              ? 'bg-white text-[#18181B] shadow-[0_2px_10px_rgba(24,24,27,0.08)]'
              : 'text-zinc-600 hover:text-[#18181B]'
          }`}
        >
          <Target className="w-4 h-4 text-[#1D6F52] shrink-0" />
          <span>Goals</span>
          {activeGoals.length > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-[#EEF6F1] text-[#174A38] text-[12px] font-semibold tabular-nums">
              {activeGoals.length}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === 'ideas'}
          onClick={() => switchSubTab('ideas')}
          className={`min-h-[44px] px-3 py-2 rounded-[14px] inline-flex items-center justify-center gap-1.5 font-semibold transition whitespace-nowrap ${
            largeText ? 'text-[15.5px]' : 'text-[14.5px]'
          } ${
            activeSubTab === 'ideas'
              ? 'bg-white text-[#18181B] shadow-[0_2px_10px_rgba(24,24,27,0.08)]'
              : 'text-zinc-600 hover:text-[#18181B]'
          }`}
        >
          <Lightbulb className="w-4 h-4 text-[#1D6F52] shrink-0" />
          <span>Ideas</span>
          {ideas.length > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-[#EEF6F1] text-[#174A38] text-[12px] font-semibold tabular-nums">
              {ideas.length}
            </span>
          )}
        </button>
      </div>

      {actionError && (
        <p className="text-[13.5px] font-medium text-rose-800 bg-rose-50 border border-rose-200/70 rounded-xl px-3.5 py-2.5">
          {actionError}
        </p>
      )}

      {/* SUB-TAB 1: PLAIN-TEXT GOALS */}
      {activeSubTab === 'goals' && (
        <div className="space-y-4">
          {/* Plain-Text Goal Composer + Sentence-Starter Buttons (Zero Form Intake!) */}
          <form
            onSubmit={(e) => void handleSavePlainGoal(e)}
            className="rounded-[24px] bg-[#FAF9F6] border border-black/[0.07] p-4 space-y-3"
          >
            <div className="space-y-1.5">
              <label
                htmlFor="goal-plain-input"
                className={`block font-semibold text-[#18181B] ${largeText ? 'text-[16.5px]' : 'text-[15px]'}`}
              >
                What are you working toward?
              </label>
              <textarea
                id="goal-plain-input"
                ref={draftInputRef}
                rows={2}
                value={goalDraft}
                onChange={(e) => {
                  setGoalDraft(e.target.value);
                  if (formError) setFormError(null);
                  if (!e.target.value.trim()) setStarterHintArea(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSavePlainGoal();
                  }
                }}
                placeholder="Write a goal in your own words…"
                className={`w-full min-h-[76px] px-4 py-3 rounded-2xl bg-white border border-black/[0.13] focus:border-[#1D6F52] text-[#18181B] placeholder:text-zinc-500 outline-none resize-none transition ${
                  largeText ? 'text-[17.5px]' : 'text-[16px]'
                }`}
              />
            </div>

            {/* Tap any topic to start the sentence and keep typing */}
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {STARTER_AREAS.map((area) => {
                  const Icon = area.icon;
                  const activeStart =
                    goalDraft.trim().toLowerCase().startsWith(area.sentenceStart.trim().toLowerCase());
                  return (
                    <button
                      key={area.id}
                      type="button"
                      onClick={() => handleStarterClick(area)}
                      className={`min-h-[44px] px-3.5 py-2 rounded-full text-[13.5px] font-semibold inline-flex items-center gap-1.5 border transition ${
                        activeStart
                          ? 'bg-[#18181B] text-white border-[#18181B]'
                          : 'bg-white text-[#18181B] border-black/[0.09] hover:border-[#1D6F52]/50 hover:bg-[#EEF6F1]/60'
                      }`}
                    >
                      <Icon className={`w-3.5 h-3.5 ${activeStart ? 'text-white' : 'text-[#1D6F52]'}`} />
                      <span>{area.shortLabel}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5 flex-wrap">
                {onStartChatWithPrompt ? (
                  <button
                    type="button"
                    onClick={() => onStartChatWithPrompt('I want to set a goal to ')}
                    className="min-h-[44px] px-3.5 rounded-full text-[#174A38] hover:bg-[#EEF6F1] text-[13.5px] font-semibold inline-flex items-center gap-1.5 transition"
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>Talk it through in chat</span>
                  </button>
                ) : (
                  <span />
                )}

                <button
                  type="submit"
                  disabled={savingAdd || !goalDraft.trim()}
                  className="min-h-[44px] px-5 rounded-full bg-[#18181B] hover:bg-[#1D6F52] disabled:opacity-45 text-white text-[14.5px] font-semibold inline-flex items-center gap-1.5 transition ml-auto"
                >
                  <Plus className="w-4 h-4 stroke-[2.4]" />
                  <span>{savingAdd ? 'Saving…' : 'Save goal'}</span>
                </button>
              </div>
            </div>

            {formError && <p className="text-[13.5px] font-medium text-rose-700">{formError}</p>}
          </form>

          {/* Active Goals List */}
          <div className="space-y-3">
            {activeGoals.length === 0 ? (
              <div className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.06] py-8 px-5 text-center space-y-2">
                <p className={`font-semibold text-[#18181B] ${largeText ? 'text-[17.5px]' : 'text-[15.5px]'}`}>
                  No active goals yet
                </p>
                <p
                  className={`text-zinc-600 leading-relaxed max-w-[380px] mx-auto ${
                    largeText ? 'text-[15px]' : 'text-[14px]'
                  }`}
                >
                  Type a goal above, tap a topic to start the sentence, or mention what you’re working on in chat.
                </p>
              </div>
            ) : (
              activeGoals.map(renderGoalCard)
            )}
          </div>

          {/* Collapsible Completed Section */}
          {completedGoals.length > 0 && (
            <div className="pt-1 space-y-2.5">
              <button
                type="button"
                onClick={() => setShowCompleted((v) => !v)}
                className="min-h-[44px] px-2 inline-flex items-center gap-1.5 text-[14px] font-semibold text-zinc-600 hover:text-[#18181B] transition"
              >
                {showCompleted ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                <span>Completed ({completedGoals.length})</span>
              </button>
              {showCompleted && <div className="space-y-2.5">{completedGoals.map(renderGoalCard)}</div>}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 2: RELEVANT PERSONALIZED IDEAS */}
      {activeSubTab === 'ideas' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className={`text-zinc-600 leading-relaxed flex-1 min-w-[200px] ${largeText ? 'text-[15.5px]' : 'text-[14px]'}`}>
              Concrete things {assistantName} can check, research, or handle for you right now.
            </p>
            {onRefreshIdeas && (
              <button
                type="button"
                disabled={ideasLoading || Boolean(dismissingIdeaId) || Boolean(runningIdeaId)}
                onClick={() => void onRefreshIdeas()}
                className="shrink-0 min-h-[44px] px-4 py-2 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] disabled:opacity-60 text-[#18181B] text-[13.5px] font-semibold inline-flex items-center gap-1.5 transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${ideasLoading ? 'animate-spin' : ''}`} />
                <span>{ideasLoading ? 'Thinking…' : 'Refresh ideas'}</span>
              </button>
            )}
          </div>

          {ideasError && (
            <p className="text-[13.5px] font-medium text-amber-900 bg-amber-50 border border-amber-200/80 rounded-xl px-3.5 py-2.5">
              {ideasError}
            </p>
          )}

          {ideasLoading && ideas.length === 0 ? (
            <div className="space-y-3" aria-busy="true" aria-label="Loading personalized ideas">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.06] p-5 space-y-3 animate-pulse"
                >
                  <div className="h-5 w-24 rounded-full bg-black/[0.07]" />
                  <div className="h-5 w-3/4 rounded-lg bg-black/[0.08]" />
                  <div className="h-4 w-full rounded-lg bg-black/[0.06]" />
                  <div className="h-11 w-36 rounded-full bg-black/[0.08]" />
                </div>
              ))}
            </div>
          ) : ideas.length === 0 ? (
            <div className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.06] py-8 px-5 text-center space-y-3">
              <p className={`font-semibold text-[#18181B] ${largeText ? 'text-[17px]' : 'text-[15.5px]'}`}>
                Fresh ideas are one chat away
              </p>
              <p className={`text-zinc-600 max-w-[380px] mx-auto ${largeText ? 'text-[15px]' : 'text-[14px]'}`}>
                Write a goal or tell {assistantName} what’s on your plate this week, and useful things I can handle will show up here.
              </p>
              <div className="flex items-center justify-center gap-2 pt-1 flex-wrap">
                {onStartChatWithPrompt && (
                  <button
                    type="button"
                    onClick={() => onStartChatWithPrompt('Here is what I’m focused on this week: ')}
                    className="min-h-[44px] px-4 rounded-full bg-[#18181B] hover:bg-[#1D6F52] text-white text-[14px] font-semibold transition"
                  >
                    Tell {assistantName} in chat
                  </button>
                )}
                {onRefreshIdeas && (
                  <button
                    type="button"
                    disabled={ideasLoading || Boolean(dismissingIdeaId) || Boolean(runningIdeaId)}
                    onClick={() => void onRefreshIdeas()}
                    className="min-h-[44px] px-4 rounded-full bg-white border border-black/[0.12] hover:bg-[#EEF6F1] disabled:opacity-60 text-[#18181B] text-[14px] font-semibold transition"
                  >
                    Refresh ideas
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {ideas.map((idea) => {
                const areaCfg = AREA_BY_ID[idea.area] || AREA_BY_ID.everyday;
                const AreaIcon = areaCfg.icon;
                const isSaved = isIdeaAlreadySavedAsGoal(idea.title);
                const isSaving = savingIdeaId === idea.id;
                const isDismissing = dismissingIdeaId === idea.id;
                const isRunning = runningIdeaId === idea.id;

                return (
                  <div
                    key={idea.id}
                    className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.08] p-4 sm:p-5 space-y-3 transition hover:border-[#1D6F52]/30"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap pt-1">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[12px] font-semibold ${areaCfg.pillClass}`}
                        >
                          <AreaIcon className="w-3 h-3" />
                          <span>{areaCfg.shortLabel}</span>
                        </span>
                      </div>

                      {onDismissIdea && (
                        <button
                          type="button"
                          disabled={isDismissing || Boolean(dismissingIdeaId) || Boolean(runningIdeaId) || ideasLoading}
                          onClick={() => void handleDismiss(idea.id)}
                          className="h-11 w-11 -mt-1 -mr-1.5 rounded-full text-zinc-500 hover:text-zinc-800 hover:bg-black/[0.06] flex items-center justify-center transition shrink-0 disabled:opacity-40"
                          aria-label={`Dismiss "${idea.title}"`}
                          title="Not for me"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    <div className="space-y-1">
                      <h3
                        className={`font-semibold text-[#18181B] leading-snug break-words ${
                          largeText ? 'text-[18px]' : 'text-[16.5px]'
                        }`}
                      >
                        {idea.title}
                      </h3>
                      <p
                        className={`text-zinc-600 leading-relaxed break-words ${
                          largeText ? 'text-[15.5px]' : 'text-[14px]'
                        }`}
                      >
                        {idea.whyItFits}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap pt-0.5">
                      {onRunIdea && (
                        <button
                          type="button"
                          disabled={isRunning || Boolean(dismissingIdeaId) || Boolean(runningIdeaId) || ideasLoading}
                          onClick={() => void handleRunIdeaClick(idea)}
                          title={idea.prompt}
                          className="min-h-[44px] px-4 py-2 rounded-full bg-[#18181B] hover:bg-[#1D6F52] disabled:opacity-60 text-white text-[14px] font-semibold inline-flex items-center gap-1.5 transition"
                        >
                          <span>{isRunning ? 'Starting…' : idea.actionLabel || 'Try this'}</span>
                          <ArrowUpRight className="w-4 h-4" />
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isSaving || isSaved}
                        onClick={() => void handleSaveIdeaAsGoal(idea)}
                        className={`min-h-[44px] px-4 py-2 rounded-full text-[13.5px] font-semibold inline-flex items-center gap-1.5 border transition ${
                          isSaved
                            ? 'bg-[#EEF6F1] text-[#174A38] border-[#1D6F52]/25'
                            : 'bg-white text-[#18181B] border-black/[0.12] hover:bg-[#EEF6F1] hover:text-[#174A38]'
                        }`}
                      >
                        {isSaved ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                        <span>{isSaved ? 'Saved to Goals' : isSaving ? 'Saving…' : 'Track as goal'}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Discreet Privacy Note */}
      <div className="pt-2 border-t border-black/[0.06] flex items-center gap-2 text-[12.5px] font-medium text-zinc-500">
        <Lock className="w-3.5 h-3.5 text-[#1D6F52] shrink-0" />
        <span>Encrypted privately — people, dates, and details you mention in chat stay quietly in the background.</span>
      </div>
    </div>
  );
};
