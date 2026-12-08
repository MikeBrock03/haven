import React, { useEffect, useMemo, useState } from 'react';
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
  ideas: HavenIdea[];
  ideasLoading?: boolean;
  ideasError?: string | null;
  ideasInvalidationSeq?: number;
  assistantName?: string;
  largeText?: boolean;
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
  onLoadIdeas: () => Promise<void>;
  onRefreshIdeas: () => Promise<void>;
  onDismissIdea: (id: string) => Promise<void>;
  onRunIdea: (idea: HavenIdea) => Promise<void>;
  onBackToChat?: () => void;
  onStartChatWithPrompt?: (promptText: string) => void;
  onSendChatPrompt?: (promptText: string) => void;
  onOpenBrainInspector?: (initialPath?: string) => void;
}

interface GoalAreaConfig {
  id: GoalArea;
  label: string;
  shortLabel: string;
  placeholderNoun: string;
  icon: React.FC<{ className?: string }>;
  pillClass: string;
  starters: Array<{ title: string; detail: string }>;
}

const GOAL_AREAS: GoalAreaConfig[] = [
  {
    id: 'health',
    label: 'Health & Wellness',
    shortLabel: 'Health',
    placeholderNoun: 'health',
    icon: Heart,
    pillClass: 'bg-emerald-50 text-emerald-800 border-emerald-200/70',
    starters: [
      { title: 'Work out 3× a week', detail: 'Keep a steady, realistic movement routine that fits my schedule.' },
      { title: 'Schedule annual checkups', detail: 'Book primary care, dental, and eye appointments.' },
      { title: 'Build a better sleep routine', detail: 'Wind down consistently and protect 7–8 hours of sleep.' },
    ],
  },
  {
    id: 'finance',
    label: 'Finance',
    shortLabel: 'Finance',
    placeholderNoun: 'financial',
    icon: Wallet,
    pillClass: 'bg-amber-50 text-amber-900 border-amber-200/70',
    starters: [
      { title: 'Build an emergency fund', detail: 'Set a clear monthly savings target and track progress.' },
      { title: 'Trim unused subscriptions & bills', detail: 'Audit recurring monthly charges and lower unnecessary costs.' },
      { title: 'Review investments & retirement mix', detail: 'Check allocations, fees, and contribution targets.' },
    ],
  },
  {
    id: 'career',
    label: 'Career',
    shortLabel: 'Career',
    placeholderNoun: 'career',
    icon: Briefcase,
    pillClass: 'bg-sky-50 text-sky-900 border-sky-200/70',
    starters: [
      { title: 'Prepare for my next role or promotion', detail: 'Track key wins, impact milestones, and prep steps.' },
      { title: 'Refresh resume & portfolio', detail: 'Update recent accomplishments and polish my story.' },
      { title: 'Build a high-leverage work skill', detail: 'Dedicate focused weekly time to leveling up.' },
    ],
  },
  {
    id: 'home',
    label: 'Home & Life',
    shortLabel: 'Home',
    placeholderNoun: 'home',
    icon: Home,
    pillClass: 'bg-stone-100 text-stone-800 border-stone-200/80',
    starters: [
      { title: 'Declutter & organize my space', detail: 'Tackle one room or drawer at a time without overwhelm.' },
      { title: 'Stay ahead of errands & renewals', detail: 'Keep car, home maintenance, and renewals on track.' },
      { title: 'Plan a home upgrade or project', detail: 'Gather ideas, quotes, and step-by-step tasks.' },
    ],
  },
  {
    id: 'travel',
    label: 'Travel & Trips',
    shortLabel: 'Travel',
    placeholderNoun: 'travel',
    icon: Plane,
    pillClass: 'bg-indigo-50 text-indigo-900 border-indigo-200/70',
    starters: [
      { title: 'Plan my next big trip', detail: 'Compare dates, flights, neighborhoods, and must-dos.' },
      { title: 'Renew passport & travel prep', detail: 'Check expiration dates and booking deadlines early.' },
      { title: 'Take more weekend getaways', detail: 'Keep a shortlist of easy nearby escapes.' },
    ],
  },
  {
    id: 'relationships',
    label: 'Relationships',
    shortLabel: 'Relationships',
    placeholderNoun: 'relationship',
    icon: Users,
    pillClass: 'bg-rose-50 text-rose-900 border-rose-200/70',
    starters: [
      { title: 'Stay closer in touch with family', detail: 'Set a gentle rhythm for calls, texts, and visits.' },
      { title: 'Plan upcoming birthdays & gifts early', detail: 'Never scramble last minute for people I care about.' },
      { title: 'Host or plan dinners with friends', detail: 'Put fun catch-ups on the calendar regularly.' },
    ],
  },
  {
    id: 'interests',
    label: 'Interests & Learning',
    shortLabel: 'Interests',
    placeholderNoun: 'learning or hobby',
    icon: Compass,
    pillClass: 'bg-violet-50 text-violet-900 border-violet-200/70',
    starters: [
      { title: 'Read 12 books this year', detail: 'Keep a great reading list and carve out weekly reading time.' },
      { title: 'Learn a new language or craft', detail: 'Practice a few times a week with small fun milestones.' },
      { title: 'Try new local spots & hobbies', detail: 'Explore great restaurants, classes, or weekend experiences.' },
    ],
  },
  {
    id: 'everyday',
    label: 'Everyday',
    shortLabel: 'Everyday',
    placeholderNoun: 'everyday',
    icon: Target,
    pillClass: 'bg-[#EEF6F1] text-[#174A38] border-[#1D6F52]/20',
    starters: [
      { title: 'Knock out my top errand this week', detail: 'Break one nagging item into an easy first step.' },
      { title: 'Build a calmer weekly reset', detail: 'Review the upcoming week every Sunday evening.' },
    ],
  },
];

const AREA_BY_ID: Record<GoalArea, GoalAreaConfig> = GOAL_AREAS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<GoalArea, GoalAreaConfig>
);

const PICKER_AREAS: GoalAreaConfig[] = GOAL_AREAS.filter((a) => a.id !== 'everyday');

function inferClientGoalArea(title: string, detail?: string): GoalArea {
  const hay = `${title || ''} ${detail || ''}`.toLowerCase();
  if (/\b(workout|work\s*out|exercise|gym|run|running|jog|marathon|5k|10k|walk|sleep|diet|nutrition|protein|weight|doctor|dentist|checkup|check-up|therapy|meditat|health|wellness|fitness|stretch|steps|yoga|swim|bike|cycling|hike|hiking)\b/.test(hay)) {
    return 'health';
  }
  if (/\b(save\s+\$|saving|savings|budget|invest|(?:investment|stock|retirement)\s+portfolio|401\s*\(?k\)?|ira|roth|vanguard|fidelity|schwab|tax|taxes|debt|credit\s*(?:card|score)|loan|mortgage|rent|bill|bills|finance|financial|retirement|money|spend|spending|stock|etf|subscription|bank|brokerage)\b/.test(hay)) {
    return 'finance';
  }
  if (/\b(job|career|promot|resume|cv|interview|salary|raise|manager|startup|business|client|project|ship|launch|workplace|networking|linkedin|portfolio|coding|programming)\b/.test(hay)) {
    return 'career';
  }
  if (/\b(flights?|trips?|travel|vacation|hotels?|passport|visa|itinerary|airbnb|airlines?|airport|pack|packing|tokyo|europe|hawaii|paris|japan|mexico|road\s*trip|getaway)\b/.test(hay)) {
    return 'travel';
  }
  if (/\b(mom|dad|mother|father|sister|brother|wife|husband|partner|boyfriend|girlfriend|friend|family|birthday|anniversary|gift|wedding|dinner with|call\s+(?:mom|dad)|pet|dog|cat|vet)\b/.test(hay)) {
    return 'relationships';
  }
  if (/\b(read|book|books|guitar|piano|cook|cooking|baking|recipe|language|spanish|french|japanese|italian|mandarin|chess|photo|paint|draw|sketch|golf|tennis|surf|ski|pottery|hobby|hobbies|learn|course|podcast|music|craft|writing|journal)\b/.test(hay)) {
    return 'interests';
  }
  if (/\b(house|home|apartment|clean|declutter|organiz|repair|fix|plumber|electrician|garage|closet|yard|garden|furniture|move|moving|lease|grocery|groceries|laundry|dmv|renew|car\s+service|oil\s+change|errand|appliance)\b/.test(hay)) {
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
  ideas,
  ideasLoading = false,
  ideasError = null,
  ideasInvalidationSeq = 0,
  assistantName = 'Haven',
  largeText = false,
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
  onOpenBrainInspector,
}) => {
  const [activeTab, setActiveTab] = useState<'goals' | 'ideas'>('goals');
  const [showCompleted, setShowCompleted] = useState(false);

  // Add Goal inline form state
  const [adding, setAdding] = useState(false);
  const [goalArea, setGoalArea] = useState<GoalArea>('health');
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [relevantDate, setRelevantDate] = useState('');
  const [annualDate, setAnnualDate] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [savingAdd, setSavingAdd] = useState(false);

  // Card action states
  const [actionError, setActionError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editArea, setEditArea] = useState<GoalArea>('everyday');
  const [editTitle, setEditTitle] = useState('');
  const [editDetail, setEditDetail] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editAnnual, setEditAnnual] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Ideas card action states
  const [savingIdeaId, setSavingIdeaId] = useState<string | null>(null);
  const [dismissingIdeaId, setDismissingIdeaId] = useState<string | null>(null);
  const [runningIdeaId, setRunningIdeaId] = useState<string | null>(null);

  // Partition visible Goals (tasks + goals) vs automatic background memories
  const { activeGoals, completedGoals, backgroundMemoryCount, activeGoalTitleSet } = useMemo(() => {
    const active: MemoryItem[] = [];
    const completed: MemoryItem[] = [];
    const titleSet = new Set<string>();
    let bgCount = 0;
    for (const item of items) {
      if (item.category === 'goal' || item.category === 'task') {
        if (item.status === 'done') {
          completed.push(item);
        } else {
          active.push(item);
          titleSet.add(item.title.trim().toLowerCase());
        }
      } else {
        bgCount++;
      }
    }
    return {
      activeGoals: active,
      completedGoals: completed,
      backgroundMemoryCount: bgCount,
      activeGoalTitleSet: titleSet,
    };
  }, [items]);

  // Automatically fetch/check freshness when opening the Ideas tab or after external state invalidation
  useEffect(() => {
    if (activeTab === 'ideas') {
      void onLoadIdeas();
    }
  }, [activeTab, ideasInvalidationSeq, onLoadIdeas]);

  const switchTab = (next: 'goals' | 'ideas') => {
    setActiveTab(next);
    setActionError(null);
  };

  const formatDateForSave = (dateInput: string, isAnnual: boolean): string | undefined => {
    const clean = dateInput.trim();
    if (!clean) return undefined;
    if (isAnnual) {
      const m = clean.match(/^\d{4}-(\d{2})-(\d{2})$/);
      if (m) return `${m[1]}-${m[2]}`;
    }
    return clean;
  };

  const openAreaComposer = (area: GoalArea) => {
    setGoalArea(area);
    setAdding(true);
    setFormError(null);
    setEditingId(null);
    setConfirmDeleteId(null);
  };

  const handleCreateGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || savingAdd) return;
    setFormError(null);
    setSavingAdd(true);
    try {
      await onAdd({
        category: 'goal',
        goalArea,
        title: title.trim(),
        detail: detail.trim(),
        relevantDate: formatDateForSave(relevantDate, annualDate),
      });
      setTitle('');
      setDetail('');
      setRelevantDate('');
      setAnnualDate(false);
      setAdding(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save that goal.');
    } finally {
      setSavingAdd(false);
    }
  };

  const startEditing = (item: MemoryItem) => {
    setConfirmDeleteId(null);
    setAdding(false);
    setEditingId(item.id);
    setEditArea(item.goalArea || inferClientGoalArea(item.title, item.detail));
    setEditTitle(item.title);
    setEditDetail(item.detail || '');
    setEditError(null);
    if (item.relevantDate && /^\d{2}-\d{2}$/.test(item.relevantDate)) {
      setEditAnnual(true);
      setEditDate(`2024-${item.relevantDate}`);
    } else {
      setEditAnnual(false);
      setEditDate(item.relevantDate || '');
    }
  };

  const handleSaveEdit = async (e: React.FormEvent, item: MemoryItem) => {
    e.preventDefault();
    if (!editTitle.trim() || savingEdit) return;
    setEditError(null);
    setSavingEdit(true);
    try {
      const nextDate = formatDateForSave(editDate, editAnnual);
      const nextTitle = editTitle.trim();
      const nextDetail = editDetail.trim();
      const suppliedNewInfo =
        nextTitle !== item.title ||
        nextDetail !== (item.detail || '') ||
        (nextDate || '') !== (item.relevantDate || '');
      await onUpdate(item.id, {
        goalArea: editArea,
        title: nextTitle,
        detail: nextDetail,
        relevantDate: nextDate || null,
        ...(suppliedNewInfo ? { needsDetail: null } : {}),
      });
      setEditingId(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Could not update that goal.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleDone = async (item: MemoryItem) => {
    if (togglingId) return;
    setTogglingId(item.id);
    setActionError(null);
    try {
      await onUpdate(item.id, { status: item.status === 'done' ? 'active' : 'done' });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not update that goal.');
    } finally {
      setTogglingId(null);
    }
  };

  const handleDeleteGoal = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    setActionError(null);
    try {
      await onDelete(id);
      setConfirmDeleteId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not remove that goal.');
    } finally {
      setDeletingId(null);
    }
  };

  const launchGoalChatPrompt = (promptText: string) => {
    if (onSendChatPrompt) {
      onSendChatPrompt(promptText);
    } else if (onStartChatWithPrompt) {
      onStartChatWithPrompt(promptText);
    }
  };

  const handleRunIdeaClick = async (idea: HavenIdea) => {
    if (runningIdeaId || ideasLoading) return;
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
    if (dismissingIdeaId || ideasLoading) return;
    setDismissingIdeaId(id);
    setActionError(null);
    try {
      await onDismissIdea(id);
    } finally {
      setDismissingIdeaId(null);
    }
  };

  const selectedAreaConfig = AREA_BY_ID[goalArea] || AREA_BY_ID.everyday;

  const renderGoalCard = (item: MemoryItem) => {
    const isConfirming = confirmDeleteId === item.id;
    const isEditing = editingId === item.id;
    const isDone = item.status === 'done';
    const isDeleting = deletingId === item.id;
    const areaId = item.goalArea || inferClientGoalArea(item.title, item.detail);
    const areaCfg = AREA_BY_ID[areaId] || AREA_BY_ID.everyday;
    const AreaIcon = areaCfg.icon;
    const dateBadge = formatRelevantDateLabel(item.relevantDate);

    if (isEditing) {
      return (
        <form
          key={item.id}
          onSubmit={(e) => void handleSaveEdit(e, item)}
          className="rounded-[22px] bg-[#FAF9F6] border border-[#1D6F52]/30 p-4 space-y-3"
        >
          <div className="flex items-center gap-1.5 flex-wrap">
            {GOAL_AREAS.map((a) => {
              const Icon = a.icon;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setEditArea(a.id)}
                  className={`min-h-[44px] px-3.5 py-2 rounded-full text-[13px] font-semibold inline-flex items-center gap-1.5 transition ${
                    editArea === a.id
                      ? 'bg-[#18181B] text-white'
                      : 'bg-white border border-black/[0.12] text-zinc-700 hover:text-zinc-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{a.shortLabel}</span>
                </button>
              );
            })}
          </div>
          <input
            required
            autoFocus
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            placeholder="Goal title"
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[15.5px] text-[#18181B] outline-none focus:border-[#1D6F52]"
          />
          <textarea
            rows={2}
            value={editDetail}
            onChange={(e) => setEditDetail(e.target.value)}
            placeholder="Details or target (optional)…"
            className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[15px] text-[#18181B] outline-none focus:border-[#1D6F52] resize-none"
          />
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="date"
              value={editDate}
              onChange={(e) => {
                const v = e.target.value;
                setEditDate(v);
                if (!v) setEditAnnual(false);
              }}
              aria-label="Target date (optional)"
              className="flex-1 min-w-[170px] min-h-[44px] px-3 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[14px] text-[#18181B] outline-none focus:border-[#1D6F52]"
            />
            {editDate && (
              <label className="min-h-[44px] px-2 inline-flex items-center gap-1.5 text-[13px] font-medium text-zinc-700 whitespace-nowrap cursor-pointer">
                <input
                  type="checkbox"
                  checked={editAnnual}
                  onChange={(e) => setEditAnnual(e.target.checked)}
                  className="h-4 w-4 accent-[#1D6F52]"
                />
                <span>Yearly</span>
              </label>
            )}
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
              disabled={savingEdit}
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
        className={`rounded-[22px] border p-4 transition ${
          isDone
            ? 'bg-[#FAF9F6] border-black/[0.06] opacity-80'
            : 'bg-white border-black/[0.09] shadow-[0_2px_10px_rgba(24,24,27,0.03)]'
        }`}
      >
        <div className="flex items-start gap-2.5">
          <button
            type="button"
            disabled={togglingId === item.id}
            onClick={() => void handleToggleDone(item)}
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
                  <span>Picked up from chat</span>
                </span>
              )}

              {dateBadge && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F5F4F0] text-zinc-700 text-[12px] font-medium">
                  <Calendar className="w-3 h-3 text-[#1D6F52]" />
                  <span>{dateBadge}</span>
                </span>
              )}
            </div>

            {/* Title & Detail */}
            <div>
              <h3
                className={`font-semibold text-[#18181B] leading-snug ${
                  isDone ? 'line-through text-zinc-500' : ''
                } ${largeText ? 'text-[17.5px]' : 'text-[16px]'}`}
              >
                {item.title}
              </h3>
              {item.detail && (
                <p
                  className={`text-zinc-600 mt-1 leading-relaxed ${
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
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-amber-900">
                  <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{item.needsDetail}</span>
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
                      onClick={() => void handleDeleteGoal(item.id)}
                      className="min-h-[44px] px-3.5 rounded-full bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-[13.5px] font-semibold transition"
                    >
                      {isDeleting ? 'Removing…' : 'Remove'}
                    </button>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => setConfirmDeleteId(null)}
                      className="min-h-[44px] px-3.5 rounded-full bg-[#F4F3EE] text-zinc-700 text-[13.5px] font-medium disabled:opacity-60"
                    >
                      Keep
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => startEditing(item)}
                      className="h-11 w-11 rounded-full text-zinc-500 hover:text-[#18181B] hover:bg-[#F4F3EE] flex items-center justify-center transition"
                      aria-label={`Edit "${item.title}"`}
                      title="Edit goal"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(null);
                        setConfirmDeleteId(item.id);
                      }}
                      className="h-11 w-11 rounded-full text-zinc-500 hover:text-rose-700 hover:bg-rose-50 flex items-center justify-center transition"
                      aria-label={`Delete "${item.title}"`}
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
    <div className="flex-1 overflow-y-auto px-5 sm:px-7 py-4 pb-10 space-y-5 bg-white">
      {onBackToChat && (
        <div>
          <button
            type="button"
            onClick={onBackToChat}
            className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] text-[#18181B] text-[15px] font-semibold transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Messages</span>
          </button>
        </div>
      )}

      {/* Calm, High-Contrast Header */}
      <div className="space-y-1.5">
        <h2
          className={`font-semibold tracking-[-0.02em] text-[#18181B] leading-tight ${
            largeText ? 'text-[27px]' : 'text-[24px]'
          }`}
        >
          Goals &amp; Ideas
        </h2>
        <p className={`text-zinc-600 leading-relaxed ${largeText ? 'text-[16px]' : 'text-[14.5px]'}`}>
          Track what you’re working toward and see ways {assistantName} can help. People, dates, and preferences are remembered automatically in the background.
        </p>
      </div>

      {/* Clean 2-Tab Segmented Switcher (Goals | Ideas) */}
      <div
        role="tablist"
        aria-label="Goals and Ideas"
        className="grid grid-cols-2 gap-1.5 p-1.5 rounded-[20px] bg-[#F4F3EE] border border-black/[0.05]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'goals'}
          onClick={() => switchTab('goals')}
          className={`min-h-[46px] px-4 py-2 rounded-[15px] inline-flex items-center justify-center gap-2 font-semibold transition ${
            largeText ? 'text-[16px]' : 'text-[15px]'
          } ${
            activeTab === 'goals'
              ? 'bg-white text-[#18181B] shadow-[0_2px_10px_rgba(24,24,27,0.08)]'
              : 'text-zinc-600 hover:text-[#18181B]'
          }`}
        >
          <Target className="w-4 h-4 text-[#1D6F52]" />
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
          aria-selected={activeTab === 'ideas'}
          onClick={() => switchTab('ideas')}
          className={`min-h-[46px] px-4 py-2 rounded-[15px] inline-flex items-center justify-center gap-2 font-semibold transition ${
            largeText ? 'text-[16px]' : 'text-[15px]'
          } ${
            activeTab === 'ideas'
              ? 'bg-white text-[#18181B] shadow-[0_2px_10px_rgba(24,24,27,0.08)]'
              : 'text-zinc-600 hover:text-[#18181B]'
          }`}
        >
          <Lightbulb className="w-4 h-4 text-[#1D6F52]" />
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

      {/* TAB 1: GOALS */}
      {activeTab === 'goals' ? (
        <div className="space-y-5">
          {/* Quick-Start Life Area Picker */}
          <div className="rounded-[24px] bg-[#FAF9F6] border border-black/[0.07] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <p className={`font-semibold text-[#18181B] ${largeText ? 'text-[16px]' : 'text-[14.5px]'}`}>
                  Add a goal
                </p>
                <p className="text-[13px] text-zinc-600">
                  Pick a focus area for quick ideas, or just mention it in chat.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {onStartChatWithPrompt && (
                  <button
                    type="button"
                    onClick={() => onStartChatWithPrompt('I want to set a goal to ')}
                    className="min-h-[44px] px-4 py-2 rounded-full bg-white hover:bg-[#EEF6F1] border border-black/[0.1] text-[#174A38] text-[13.5px] font-semibold inline-flex items-center gap-1.5 transition"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>Start in chat</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (adding) {
                      setAdding(false);
                    } else {
                      openAreaComposer('everyday');
                    }
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-full bg-[#18181B] hover:bg-[#1D6F52] text-white text-[13.5px] font-semibold inline-flex items-center gap-1.5 transition"
                >
                  <Plus className="w-4 h-4" />
                  <span>{adding ? 'Close' : 'Custom'}</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {PICKER_AREAS.map((area) => {
                const Icon = area.icon;
                const isSelected = adding && goalArea === area.id;
                return (
                  <button
                    key={area.id}
                    type="button"
                    onClick={() => openAreaComposer(area.id)}
                    className={`min-h-[44px] px-4 py-2 rounded-full text-[13.5px] font-semibold inline-flex items-center gap-1.5 border transition ${
                      isSelected
                        ? 'bg-[#18181B] text-white border-[#18181B]'
                        : 'bg-white text-[#18181B] border-black/[0.09] hover:border-[#1D6F52]/50 hover:bg-[#EEF6F1]/60'
                    }`}
                  >
                    <Icon className={`w-3.5 h-3.5 ${isSelected ? 'text-white' : 'text-[#1D6F52]'}`} />
                    <span>{area.shortLabel}</span>
                  </button>
                );
              })}
            </div>

            {/* Inline New Goal Composer */}
            {adding && (
              <form
                onSubmit={handleCreateGoal}
                className="animate-msg pt-3 mt-1 border-t border-black/[0.07] space-y-3"
              >
                {/* Clickable starter templates for selected area */}
                {selectedAreaConfig.starters.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[12.5px] font-medium text-zinc-600">
                      Quick {selectedAreaConfig.label.toLowerCase()} starters:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {selectedAreaConfig.starters.map((st) => (
                        <button
                          key={st.title}
                          type="button"
                          onClick={() => {
                            setTitle(st.title);
                            setDetail(st.detail);
                          }}
                          className="min-h-[44px] px-3.5 py-2 rounded-full bg-white hover:bg-[#EEF6F1] border border-black/[0.1] text-[#174A38] text-[13.5px] font-medium transition text-left"
                        >
                          + {st.title}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <input
                  required
                  autoFocus
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={`What’s your ${selectedAreaConfig.placeholderNoun} goal?`}
                  className="w-full px-4 py-3 rounded-xl bg-white border border-black/[0.14] text-[15.5px] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52]"
                />

                <textarea
                  rows={2}
                  value={detail}
                  onChange={(e) => setDetail(e.target.value)}
                  placeholder="Optional details, target, or how you want help…"
                  className="w-full px-4 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[15px] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52] resize-none"
                />

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      value={relevantDate}
                      onChange={(e) => {
                        const v = e.target.value;
                        setRelevantDate(v);
                        if (!v) setAnnualDate(false);
                      }}
                      aria-label="Target date (optional)"
                      className="min-h-[44px] px-3 py-2 rounded-xl bg-white border border-black/[0.14] text-[14px] text-[#18181B] outline-none focus:border-[#1D6F52]"
                    />
                    {relevantDate && (
                      <label className="min-h-[44px] px-2 inline-flex items-center gap-1.5 text-[13px] font-medium text-zinc-700 whitespace-nowrap cursor-pointer">
                        <input
                          type="checkbox"
                          checked={annualDate}
                          onChange={(e) => setAnnualDate(e.target.checked)}
                          className="h-4 w-4 accent-[#1D6F52]"
                        />
                        <span>Yearly</span>
                      </label>
                    )}
                  </div>

                  <div className="flex items-center gap-2 ml-auto">
                    <button
                      type="button"
                      disabled={savingAdd}
                      onClick={() => setAdding(false)}
                      className="min-h-[44px] px-4 rounded-full bg-[#ECEAE3] text-[14px] font-medium text-zinc-700 hover:text-zinc-900 disabled:opacity-60"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingAdd}
                      className="min-h-[44px] px-5 rounded-full bg-[#18181B] hover:bg-[#1D6F52] disabled:opacity-60 text-white text-[14px] font-semibold"
                    >
                      {savingAdd ? 'Saving…' : 'Save goal'}
                    </button>
                  </div>
                </div>

                {formError && <p className="text-[13.5px] font-medium text-rose-700">{formError}</p>}
              </form>
            )}
          </div>

          {/* Active Goals List */}
          <div className="space-y-3">
            {activeGoals.length === 0 ? (
              <div className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.06] py-8 px-5 text-center space-y-2.5">
                <p className={`font-semibold text-[#18181B] ${largeText ? 'text-[17px]' : 'text-[15.5px]'}`}>
                  No active goals yet
                </p>
                <p
                  className={`text-zinc-600 leading-relaxed max-w-[390px] mx-auto ${
                    largeText ? 'text-[15px]' : 'text-[14px]'
                  }`}
                >
                  Pick a focus area above, or just tell {assistantName} in chat what you want to get done — I’ll keep track of it and follow up when it helps.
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
      ) : (
        /* TAB 2: IDEAS */
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className={`text-zinc-600 leading-relaxed flex-1 min-w-[200px] ${largeText ? 'text-[15.5px]' : 'text-[14px]'}`}>
              Concrete ways {assistantName} can help right now, personalized from your goals and what I know about you.
            </p>
            <button
              type="button"
              disabled={ideasLoading || Boolean(dismissingIdeaId) || Boolean(runningIdeaId)}
              onClick={() => void onRefreshIdeas()}
              className="shrink-0 min-h-[44px] px-4 py-2 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] disabled:opacity-60 text-[#18181B] text-[13.5px] font-semibold inline-flex items-center gap-1.5 transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${ideasLoading ? 'animate-spin' : ''}`} />
              <span>{ideasLoading ? 'Thinking…' : 'Refresh ideas'}</span>
            </button>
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
                Tell {assistantName} a bit about your week or add a goal, and I’ll keep this list stocked with genuinely useful things I can handle for you.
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
                <button
                  type="button"
                  disabled={ideasLoading || Boolean(dismissingIdeaId) || Boolean(runningIdeaId)}
                  onClick={() => void onRefreshIdeas()}
                  className="min-h-[44px] px-4 rounded-full bg-white border border-black/[0.12] hover:bg-[#EEF6F1] disabled:opacity-60 text-[#18181B] text-[14px] font-semibold transition"
                >
                  Refresh ideas
                </button>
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
                        {idea.source === 'personalized' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white border border-black/[0.07] text-zinc-600 text-[12px] font-medium">
                            <Sparkles className="w-3 h-3 text-[#1D6F52]" />
                            <span>For you</span>
                          </span>
                        )}
                      </div>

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
                    </div>

                    <div className="space-y-1">
                      <h3
                        className={`font-semibold text-[#18181B] leading-snug ${
                          largeText ? 'text-[18px]' : 'text-[16.5px]'
                        }`}
                      >
                        {idea.title}
                      </h3>
                      <p
                        className={`text-zinc-600 leading-relaxed ${
                          largeText ? 'text-[15.5px]' : 'text-[14px]'
                        }`}
                      >
                        {idea.whyItFits}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap pt-0.5">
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

      {/* Discreet Encrypted Footer + Optional Power-User Brain Notes Link */}
      <div className="pt-3 border-t border-black/[0.06] flex items-center justify-between gap-3 flex-wrap">
        <div className="inline-flex items-center gap-2 text-[12.5px] font-medium text-zinc-500">
          <Lock className="w-3.5 h-3.5 text-[#1D6F52] shrink-0" />
          <span>
            Encrypted privately
            {backgroundMemoryCount > 0
              ? ` · ${backgroundMemoryCount} background ${backgroundMemoryCount === 1 ? 'note' : 'notes'} remembered automatically`
              : ''}
          </span>
        </div>

        {onOpenBrainInspector && (
          <button
            type="button"
            onClick={() => onOpenBrainInspector('MEMORY.md')}
            className="min-h-[44px] px-2 text-[13px] font-medium text-zinc-500 hover:text-[#1D6F52] inline-flex items-center gap-1 transition"
          >
            <span>Advanced: Inspect &amp; edit linked brain notes</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};
