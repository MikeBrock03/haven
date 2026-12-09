import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Bell,
  BookOpen,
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
  Link2,
  List,
  Loader2,
  Lock,
  MessageCircle,
  Orbit,
  Pencil,
  Plane,
  Plus,
  RefreshCw,
  SearchCheck,
  ShieldCheck,
  Sparkles,
  Target,
  Trash2,
  User,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { BrainSnapshot, GoalArea, HavenIdea, MemoryCategory, MemoryItem } from '../types';
import { MemoryOrbitView } from './MemoryOrbitView';

interface MemoryViewProps {
  items: MemoryItem[];
  ideas?: HavenIdea[];
  ideasLoading?: boolean;
  ideasError?: string | null;
  ideasInvalidationSeq?: number;
  assistantName?: string;
  largeText?: boolean;
  brain?: BrainSnapshot | null;
  onSweepBrain?: () => Promise<{ deleted: number; updated: number; linked: number; merged: number }>;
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
  onOpenBrainInspector?: (initialPath?: string) => void;
}

const SHORT_CATEGORIES: Array<{ id: 'all' | MemoryCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'task', label: 'Tasks' },
  { id: 'person', label: 'People' },
  { id: 'plan', label: 'Dates' },
  { id: 'preference', label: 'Likes' },
  { id: 'goal', label: 'Goals' },
  { id: 'idea', label: 'Notes' },
  { id: 'lesson', label: 'Rules' },
];

const CATEGORY_LABEL: Record<MemoryCategory, string> = {
  task: 'Task',
  goal: 'Goal',
  person: 'Person / Pet',
  preference: 'Like',
  plan: 'Date / Plan',
  idea: 'Note',
  lesson: 'Rule',
};

const ALL_CATEGORIES: MemoryCategory[] = ['task', 'person', 'plan', 'preference', 'goal', 'idea', 'lesson'];

interface MindGuideMeta {
  id: 'soul' | 'self' | 'proactive' | 'reflection';
  path: string;
  title: string;
  summary: string;
  fallbackBullets: string[];
  icon: React.ReactNode;
}

function getMindGuides(assistantName: string): MindGuideMeta[] {
  return [
    {
      id: 'soul',
      path: 'SOUL.md',
      title: 'Voice & Care',
      summary: 'Speaks plainly like a helpful friend — never cold or technical.',
      fallbackBullets: [
        'Uses clear, everyday words in the exact language you write in.',
        'Focuses on one topic at a time so messages stay calm and easy to read.',
        'Always asks Yes or No before spending money, sending emails, or deleting multiple items.',
        'Keeps passwords and card numbers locked away — never saved in plain notes.',
      ],
      icon: <Heart className="w-4 h-4" />,
    },
    {
      id: 'self',
      path: 'SELF.md',
      title: 'How I Work',
      summary: 'Private, locked to your workspace, with zero AI training on your info.',
      fallbackBullets: [
        'Runs on open-source AI models with zero training on your messages or personal data.',
        'Everything personal — chats, notes, logins, and app info — stays encrypted in your private space.',
        'Opens a fresh temporary private browser when checking websites, then wipes it clean.',
        'You can save an encrypted backup file anytime if you get a new phone.',
      ],
      icon: <ShieldCheck className="w-4 h-4" />,
    },
    {
      id: 'proactive',
      path: 'PROACTIVE.md',
      title: 'When I Alert You',
      summary: 'Stays quiet by default and only reaches out when something truly matters.',
      fallbackBullets: [
        'Sends your reminders on time and gives heads-up when you need to leave for an appointment.',
        'Skips spam, sales promos, newsletters, and routine card receipts.',
        'Respects your Quiet Hours so it never wakes you up overnight.',
        'Always gives easy 1-tap buttons to act, snooze, or ignore.',
      ],
      icon: <Bell className="w-4 h-4" />,
    },
    {
      id: 'reflection',
      path: 'REFLECTION.md',
      title: 'Double-Checking',
      summary: 'Quietly checks facts and your calendar after replying so mistakes get caught fast.',
      fallbackBullets: [
        'Stays quiet most of the time so it never bothers you with extra chatter.',
        'Checks your calendar, notes, and public facts when something important might be wrong.',
        `If ${assistantName} catches a mistake, it sends a short, clear follow-up right away.`,
      ],
      icon: <SearchCheck className="w-4 h-4" />,
    },
  ];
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
    shortLabel: 'Family',
    placeholderNoun: 'family or friend',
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
    shortLabel: 'Hobbies',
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

function formatLastOrganized(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const diffMs = Math.max(0, Date.now() - ts);
  if (diffMs < 60_000) return 'just now';
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m ago`;
  if (diffMs < 86_400_000) return `${Math.floor(diffMs / 3_600_000)}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const MemoryView: React.FC<MemoryViewProps> = ({
  items,
  ideas = [],
  ideasLoading = false,
  ideasError = null,
  ideasInvalidationSeq = 0,
  assistantName = 'Haven',
  largeText = false,
  brain = null,
  onSweepBrain,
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
  onOpenBrainInspector,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'notes' | 'goals' | 'ideas'>('notes');
  const [viewMode, setViewMode] = useState<'list' | 'visual'>('list');
  const [filter, setFilter] = useState<'all' | MemoryCategory>('all');
  const [showCompleted, setShowCompleted] = useState(false);

  // Obsidian-Emerald "How Haven thinks" panel state
  const [mindOpen, setMindOpen] = useState(false);
  const [activeGuideId, setActiveGuideId] = useState<'soul' | 'self' | 'proactive' | 'reflection' | null>(null);
  const [organizing, setOrganizing] = useState(false);
  const [organizeNotice, setOrganizeNotice] = useState<string | null>(null);
  const [organizeError, setOrganizeError] = useState<string | null>(null);

  // Focus & scroll tracking for deep links & linked notes
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const scrollTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const organizeTimerRef = useRef<number | null>(null);
  const organizeSeqRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      organizeSeqRef.current += 1;
      if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      if (organizeTimerRef.current) window.clearTimeout(organizeTimerRef.current);
    };
  }, []);

  // Add Note / Goal form state
  const [adding, setAdding] = useState(false);
  const [category, setCategory] = useState<MemoryCategory>('person');
  const [goalArea, setGoalArea] = useState<GoalArea>('health');
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [subject, setSubject] = useState('');
  const [relevantDate, setRelevantDate] = useState('');
  const [annualDate, setAnnualDate] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [savingAdd, setSavingAdd] = useState(false);

  // Card action states (per-item Sets so independent items never freeze each other)
  const [actionError, setActionError] = useState<string | null>(null);
  const [togglingIds, setTogglingIds] = useState<Set<string>>(() => new Set());
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState<MemoryCategory>('idea');
  const [editArea, setEditArea] = useState<GoalArea>('everyday');
  const [editTitle, setEditTitle] = useState('');
  const [editDetail, setEditDetail] = useState('');
  const [editSubject, setEditSubject] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editAnnual, setEditAnnual] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Ideas card action states
  const [savingIdeaId, setSavingIdeaId] = useState<string | null>(null);
  const [dismissingIdeaId, setDismissingIdeaId] = useState<string | null>(null);
  const [runningIdeaId, setRunningIdeaId] = useState<string | null>(null);

  // Only show non-empty category chips (plus 'All') in Notes tab to keep real estate super clean!
  const visibleCategories = useMemo(() => {
    const present = new Set<MemoryCategory>(items.map((m) => m.category));
    return SHORT_CATEGORIES.filter((c) => c.id === 'all' || present.has(c.id));
  }, [items]);

  // If the user's selected category empties out, snap cleanly back to 'all'
  useEffect(() => {
    if (filter !== 'all' && !items.some((m) => m.category === filter)) {
      setFilter('all');
    }
  }, [items, filter]);

  const sortedItems = useMemo(() => {
    const base = filter === 'all' ? items : items.filter((m) => m.category === filter);
    return [...base].sort((a, b) => {
      if (filter === 'all') {
        const aActiveTask = a.category === 'task' && a.status !== 'done' ? 1 : 0;
        const bActiveTask = b.category === 'task' && b.status !== 'done' ? 1 : 0;
        if (bActiveTask !== aActiveTask) return bActiveTask - aActiveTask;
      }
      const aDone = (a.category === 'task' || a.category === 'goal') && a.status === 'done' ? 1 : 0;
      const bDone = (b.category === 'task' || b.category === 'goal') && b.status === 'done' ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
  }, [items, filter]);

  const needsDetailItems = useMemo(
    () => items.filter((m) => Boolean(m.needsDetail) && m.status !== 'done'),
    [items]
  );

  // Partition Goals (goals + tasks) vs background memories for Goals tab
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

  const relatedCardsById = useMemo(() => {
    const byPath = new Map<string, MemoryItem>();
    for (const m of items) {
      if (m.slug) byPath.set(`${m.slug}.md`.toLowerCase(), m);
    }
    const map = new Map<string, MemoryItem[]>();
    const addEdge = (a: MemoryItem, b: MemoryItem) => {
      if (a.id === b.id) return;
      const list = map.get(a.id) || [];
      if (!list.some((x) => x.id === b.id)) {
        list.push(b);
        map.set(a.id, list);
      }
    };
    for (const m of items) {
      for (const l of m.links || []) {
        const target = byPath.get(l.toLowerCase());
        if (target) {
          addEdge(m, target);
          addEdge(target, m);
        }
      }
    }
    return map;
  }, [items]);

  // Count real note-to-note connections between the user's own memories (not internal system doc links!)
  const totalLinksCount = useMemo(() => {
    let edges = 0;
    for (const list of relatedCardsById.values()) edges += list.length;
    return Math.floor(edges / 2);
  }, [relatedCardsById]);

  // Automatically fetch/check freshness when opening the Ideas sub-tab or after external state invalidation
  useEffect(() => {
    if (activeSubTab === 'ideas' && onLoadIdeas) {
      void onLoadIdeas();
    }
  }, [activeSubTab, ideasInvalidationSeq, onLoadIdeas]);

  const switchSubTab = (next: 'notes' | 'goals' | 'ideas') => {
    setActiveSubTab(next);
    setAdding(false);
    setEditingId(null);
    setConfirmDeleteId(null);
    setFormError(null);
    setActionError(null);
  };

  const jumpToCard = (targetId: string) => {
    setActiveSubTab('notes');
    setViewMode('list');
    if (filter !== 'all') setFilter('all');
    if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    setHighlightedId(targetId);
    scrollTimerRef.current = window.setTimeout(() => {
      const el = cardRefs.current.get(targetId);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      scrollTimerRef.current = null;
    }, 80);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedId((cur) => (cur === targetId ? null : cur));
      highlightTimerRef.current = null;
    }, 2000);
  };

  // Focus specific memory item if deep-linked from History tab
  useEffect(() => {
    if (!focusMemoryId) return;
    if (items.some((m) => m.id === focusMemoryId)) {
      jumpToCard(focusMemoryId);
    }
    onClearFocusMemory?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusMemoryId]);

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
    setActiveSubTab('goals');
    setGoalArea(area);
    setAdding(true);
    setFormError(null);
    setEditingId(null);
    setConfirmDeleteId(null);
  };

  const handleSubmitNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || savingAdd) return;
    setFormError(null);
    setSavingAdd(true);
    try {
      await onAdd({
        category,
        ...(category === 'goal' ? { goalArea: inferClientGoalArea(title.trim(), detail.trim()) } : {}),
        title: title.trim(),
        detail: detail.trim(),
        subject: subject.trim() || undefined,
        relevantDate: formatDateForSave(relevantDate, annualDate),
      });
      setTitle('');
      setDetail('');
      setSubject('');
      setRelevantDate('');
      setAnnualDate(false);
      setAdding(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save that note.');
    } finally {
      setSavingAdd(false);
    }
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

  const startEditing = (item: MemoryItem, keepInGoalsTab = false) => {
    if (!keepInGoalsTab) {
      setActiveSubTab('notes');
      setViewMode('list');
      if (filter !== 'all' && filter !== item.category) setFilter('all');
    }
    setAdding(false);
    setFormError(null);
    setConfirmDeleteId(null);
    setEditingId(item.id);
    setEditCategory(item.category);
    setEditArea(item.goalArea || inferClientGoalArea(item.title, item.detail));
    setEditTitle(item.title);
    setEditDetail(item.detail || '');
    setEditSubject(item.subject || '');
    setEditError(null);
    if (item.relevantDate && /^\d{2}-\d{2}$/.test(item.relevantDate)) {
      setEditAnnual(true);
      setEditDate(`2024-${item.relevantDate}`);
    } else {
      setEditAnnual(false);
      setEditDate(item.relevantDate || '');
    }
    if (!keepInGoalsTab) {
      if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = window.setTimeout(() => {
        cardRefs.current.get(item.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        scrollTimerRef.current = null;
      }, 80);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent, item: MemoryItem, isGoalForm = false) => {
    e.preventDefault();
    if (!editTitle.trim() || savingEdit) return;
    setEditError(null);
    setSavingEdit(true);
    try {
      const nextDate = formatDateForSave(editDate, editAnnual);
      const nextTitle = editTitle.trim();
      const nextDetail = editDetail.trim();
      const nextSubject = editSubject.trim() ? editSubject.trim() : null;
      const suppliedNewInfo =
        nextTitle !== item.title ||
        nextDetail !== (item.detail || '') ||
        (!isGoalForm && (nextSubject || '') !== (item.subject || '')) ||
        (nextDate || '') !== (item.relevantDate || '');
      if (isGoalForm) {
        await onUpdate(item.id, {
          goalArea: editArea,
          title: nextTitle,
          detail: nextDetail,
          relevantDate: nextDate || null,
          ...(suppliedNewInfo ? { needsDetail: null } : {}),
        });
      } else {
        await onUpdate(item.id, {
          category: editCategory,
          ...(editCategory === 'goal' || editCategory === 'task' ? { goalArea: editArea } : {}),
          title: nextTitle,
          detail: nextDetail,
          subject: nextSubject,
          relevantDate: nextDate || null,
          ...(suppliedNewInfo ? { needsDetail: null } : {}),
        });
      }
      setEditingId(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Could not update that note.');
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
            : 'Could not update that item right now — please try again.'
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
            : 'Could not remove that item right now — please try again.'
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

  const handleOrganizeNow = async () => {
    if (!onSweepBrain || organizing) return;
    const seq = ++organizeSeqRef.current;
    setOrganizing(true);
    setOrganizeError(null);
    setOrganizeNotice(null);
    try {
      const r = await onSweepBrain();
      if (seq !== organizeSeqRef.current) return;
      const parts: string[] = [];
      const pruned = Math.max(0, r.deleted - r.merged);
      if (pruned > 0) parts.push(`${pruned} old ${pruned === 1 ? 'note' : 'notes'} cleared`);
      if (r.merged > 0) parts.push(`${r.merged} combined`);
      if (r.updated > 0) parts.push(`${r.updated} updated`);
      if (r.linked > 0) parts.push(`${r.linked} new ${r.linked === 1 ? 'link' : 'links'}`);
      setOrganizeNotice(parts.length ? `Done: ${parts.join(' · ')}.` : 'Everything already looks neat and up to date.');
      if (organizeTimerRef.current) window.clearTimeout(organizeTimerRef.current);
      organizeTimerRef.current = window.setTimeout(() => {
        setOrganizeNotice(null);
        organizeTimerRef.current = null;
      }, 5000);
    } catch (err) {
      if (seq !== organizeSeqRef.current) return;
      setOrganizeError(err instanceof Error ? err.message : 'Could not organize notes right now.');
    } finally {
      if (seq === organizeSeqRef.current) setOrganizing(false);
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

  const guides = useMemo(() => getMindGuides(assistantName), [assistantName]);
  const brainNotePaths = useMemo(
    () => new Set((brain?.notes || []).map((n) => n.path.toUpperCase())),
    [brain]
  );
  const lastOrganizedLabel = formatLastOrganized(brain?.lastSweepAt);
  const selectedAreaConfig = AREA_BY_ID[goalArea] || AREA_BY_ID.everyday;

  const renderGoalCard = (item: MemoryItem) => {
    const isConfirming = confirmDeleteId === item.id;
    const isEditing = editingId === item.id;
    const isDone = item.status === 'done';
    const isDeleting = deletingIds.has(item.id);
    const isToggling = togglingIds.has(item.id);
    const areaId = item.goalArea || inferClientGoalArea(item.title, item.detail);
    const areaCfg = AREA_BY_ID[areaId] || AREA_BY_ID.everyday;
    const AreaIcon = areaCfg.icon;
    const dateBadge = formatRelevantDateLabel(item.relevantDate);

    if (isEditing) {
      return (
        <form
          key={item.id}
          onSubmit={(e) => void handleSaveEdit(e, item, true)}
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
          <div className="space-y-1">
            <label
              htmlFor={`goal-edit-title-${item.id}`}
              className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
            >
              Goal
            </label>
            <input
              id={`goal-edit-title-${item.id}`}
              required
              autoFocus
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder="Goal title"
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[#18181B] outline-none focus:border-[#1D6F52] ${
                largeText ? 'text-[17px]' : 'text-[15.5px]'
              }`}
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor={`goal-edit-detail-${item.id}`}
              className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
            >
              Details <span className="font-normal text-zinc-500">(optional)</span>
            </label>
            <textarea
              id={`goal-edit-detail-${item.id}`}
              rows={2}
              value={editDetail}
              onChange={(e) => setEditDetail(e.target.value)}
              placeholder="Details or target (optional)…"
              className={`w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[#18181B] outline-none focus:border-[#1D6F52] resize-none ${
                largeText ? 'text-[16.5px]' : 'text-[15px]'
              }`}
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor={`goal-edit-date-${item.id}`}
              className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
            >
              Target date <span className="font-normal text-zinc-500">(optional)</span>
            </label>
            <div className="flex items-center gap-2 flex-wrap">
              <input
                id={`goal-edit-date-${item.id}`}
                type="date"
                value={editDate}
                onChange={(e) => {
                  const v = e.target.value;
                  setEditDate(v);
                  if (!v) setEditAnnual(false);
                }}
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

            {/* Title & Detail */}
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
                      onClick={() => startEditing(item, true)}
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

      {/* Compact Obsidian-Emerald Living Header (~84px collapsed — keeps user content immediately above the fold!) */}
      <section className="relative rounded-[24px] bg-[#141615] text-[#F7F6F1] overflow-hidden shadow-[0_14px_38px_-18px_rgba(20,22,21,0.5)]">
        <div
          className="pointer-events-none absolute -top-10 -right-10 h-32 w-32 rounded-full opacity-40 blur-2xl"
          style={{
            background:
              'radial-gradient(circle, rgba(140,210,175,0.7) 0%, rgba(29,111,82,0.12) 60%, transparent 100%)',
          }}
        />

        {/* Top Stats + Add Button Row */}
        <div className="relative px-4 pt-3.5 pb-2.5 flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="h-2.5 w-2.5 rounded-full bg-[#8CD2AF] shadow-[0_0_10px_rgba(140,210,175,0.9)] shrink-0" />
            <span className={`font-semibold text-white truncate ${largeText ? 'text-[16.5px]' : 'text-[15px]'}`}>
              {items.length} {items.length === 1 ? 'note' : 'notes'}
              {totalLinksCount > 0 ? ` · ${totalLinksCount} ${totalLinksCount === 1 ? 'link' : 'links'}` : ''}
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setEditingId(null);
              setConfirmDeleteId(null);
              if (activeSubTab === 'goals') {
                setAdding((v) => !v);
                if (!adding) setGoalArea('everyday');
              } else {
                if (activeSubTab === 'ideas') setActiveSubTab('notes');
                setAdding((v) => {
                  const next = !v;
                  if (next) {
                    setViewMode('list');
                    if (filter !== 'all') setCategory(filter);
                  }
                  return next;
                });
              }
            }}
            className="shrink-0 min-h-[44px] px-4 rounded-full bg-white hover:bg-[#EEF6F1] text-[#141615] text-[14px] font-semibold inline-flex items-center gap-1.5 transition"
          >
            <Plus className="w-4 h-4 stroke-[2.4]" />
            <span>Add</span>
          </button>
        </div>

        {/* Expandable "How Haven thinks" Strip */}
        <button
          type="button"
          onClick={() => setMindOpen((v) => !v)}
          aria-expanded={mindOpen}
          className="relative w-full min-h-[46px] px-4 py-2 border-t border-white/[0.08] hover:bg-white/[0.04] flex items-center justify-between gap-2 text-left transition"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-[#8CD2AF] shrink-0" />
            <span className={`font-medium text-white/90 truncate ${largeText ? 'text-[15.5px]' : 'text-[14px]'}`}>
              How {assistantName} thinks
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <div className="hidden sm:flex items-center gap-1 text-[#8CD2AF]/80">
              <Heart className="w-3.5 h-3.5" />
              <ShieldCheck className="w-3.5 h-3.5" />
              <Bell className="w-3.5 h-3.5" />
              <SearchCheck className="w-3.5 h-3.5" />
            </div>
            <ChevronDown
              className={`w-4 h-4 text-white/70 transition-transform ${mindOpen ? 'rotate-180' : ''}`}
            />
          </div>
        </button>

        {/* Smoothly Revealed Plain-English Guide Cards + Organize / Text Files Utilities */}
        {mindOpen && (
          <div className="relative px-4 pb-4 pt-2 border-t border-white/[0.08] space-y-3 animate-msg">
            <div className="space-y-2">
              {guides.map((g) => {
                const isOpen = activeGuideId === g.id;
                const hasLiveDoc = brainNotePaths.has(g.path.toUpperCase());
                return (
                  <div
                    key={g.id}
                    className={`rounded-2xl border transition ${
                      isOpen
                        ? 'bg-white/[0.1] border-[#8CD2AF]/50'
                        : 'bg-white/[0.05] border-white/[0.09] hover:bg-white/[0.08]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveGuideId(isOpen ? null : g.id)}
                      aria-expanded={isOpen}
                      className="w-full min-h-[56px] p-3 text-left flex items-start gap-2.5"
                    >
                      <span className="h-8 w-8 rounded-xl bg-[#1D6F52]/40 text-[#8CD2AF] flex items-center justify-center shrink-0 mt-0.5">
                        {g.icon}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className={`font-semibold text-white ${largeText ? 'text-[16px]' : 'text-[14.5px]'}`}>
                            {g.title}
                          </span>
                          <ChevronDown
                            className={`w-4 h-4 text-white/60 shrink-0 transition-transform ${
                              isOpen ? 'rotate-180' : ''
                            }`}
                          />
                        </div>
                        <p className={`text-white/75 leading-snug mt-0.5 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}>
                          {g.summary}
                        </p>
                      </div>
                    </button>

                    {isOpen && (
                      <div className="px-3.5 pb-3.5 pt-2 border-t border-white/[0.08] space-y-2.5">
                        <ul className="space-y-1.5 pl-4 list-disc marker:text-[#8CD2AF]">
                          {g.fallbackBullets.map((line, i) => (
                            <li
                              key={`${g.id}-b-${i}`}
                              className={`text-white/90 leading-relaxed ${largeText ? 'text-[15.5px]' : 'text-[13.5px]'}`}
                            >
                              {line}
                            </li>
                          ))}
                        </ul>
                        {onOpenBrainInspector && hasLiveDoc && (
                          <button
                            type="button"
                            onClick={() => onOpenBrainInspector(g.path)}
                            className="min-h-[44px] px-3 -ml-1 rounded-full text-[#8CD2AF] hover:bg-white/[0.08] text-[13px] font-semibold inline-flex items-center gap-1.5 transition"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>Read full guide</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {organizeNotice && (
              <div className="rounded-xl bg-[#1D6F52]/40 border border-[#8CD2AF]/35 px-3.5 py-2 text-[13px] font-medium text-[#D9F4E5]">
                {organizeNotice}
              </div>
            )}
            {organizeError && (
              <div className="rounded-xl bg-rose-500/20 border border-rose-300/30 px-3.5 py-2 text-[13px] font-medium text-rose-100">
                {organizeError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/[0.08]">
              {onSweepBrain && (
                <button
                  type="button"
                  disabled={organizing}
                  onClick={() => void handleOrganizeNow()}
                  className="min-h-[44px] px-3.5 rounded-full bg-white/10 hover:bg-white/18 text-white text-[13.5px] font-semibold inline-flex items-center gap-1.5 transition disabled:opacity-50"
                >
                  {organizing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#8CD2AF]" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 text-[#8CD2AF]" />
                  )}
                  <span>
                    {organizing
                      ? 'Organizing…'
                      : lastOrganizedLabel
                        ? `Organize notes · ${lastOrganizedLabel}`
                        : 'Organize notes'}
                  </span>
                </button>
              )}

              {onOpenBrainInspector && (
                <button
                  type="button"
                  onClick={() => onOpenBrainInspector('MEMORY.md')}
                  className="min-h-[44px] px-3 rounded-full text-white/75 hover:text-white hover:bg-white/[0.08] text-[13px] font-medium inline-flex items-center gap-1.5 transition"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>View text files</span>
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Clean 3-Segment Switcher: Notes | Goals | Ideas (1 clean row at 375px + AA Large) */}
      <div
        role="tablist"
        aria-label="Memory sections"
        className="grid grid-cols-3 gap-1 p-1.5 rounded-[20px] bg-[#F4F3EE] border border-black/[0.05]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === 'notes'}
          onClick={() => switchSubTab('notes')}
          className={`min-h-[44px] px-2 py-2 rounded-[14px] inline-flex items-center justify-center gap-1.5 font-semibold transition whitespace-nowrap ${
            largeText ? 'text-[14.5px]' : 'text-[13.5px]'
          } ${
            activeSubTab === 'notes'
              ? 'bg-white text-[#18181B] shadow-[0_2px_10px_rgba(24,24,27,0.08)]'
              : 'text-zinc-600 hover:text-[#18181B]'
          }`}
        >
          <BookOpen className="w-3.5 h-3.5 text-[#1D6F52] shrink-0 hidden min-[390px]:inline-block" />
          <span>Notes</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === 'goals'}
          onClick={() => switchSubTab('goals')}
          className={`min-h-[44px] px-2 py-2 rounded-[14px] inline-flex items-center justify-center gap-1.5 font-semibold transition whitespace-nowrap ${
            largeText ? 'text-[14.5px]' : 'text-[13.5px]'
          } ${
            activeSubTab === 'goals'
              ? 'bg-white text-[#18181B] shadow-[0_2px_10px_rgba(24,24,27,0.08)]'
              : 'text-zinc-600 hover:text-[#18181B]'
          }`}
        >
          <Target className="w-3.5 h-3.5 text-[#1D6F52] shrink-0 hidden min-[390px]:inline-block" />
          <span>Goals</span>
          {activeGoals.length > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-[#EEF6F1] text-[#174A38] text-[11.5px] font-semibold tabular-nums">
              {activeGoals.length}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSubTab === 'ideas'}
          onClick={() => switchSubTab('ideas')}
          className={`min-h-[44px] px-2 py-2 rounded-[14px] inline-flex items-center justify-center gap-1.5 font-semibold transition whitespace-nowrap ${
            largeText ? 'text-[14.5px]' : 'text-[13.5px]'
          } ${
            activeSubTab === 'ideas'
              ? 'bg-white text-[#18181B] shadow-[0_2px_10px_rgba(24,24,27,0.08)]'
              : 'text-zinc-600 hover:text-[#18181B]'
          }`}
        >
          <Lightbulb className="w-3.5 h-3.5 text-[#1D6F52] shrink-0 hidden min-[390px]:inline-block" />
          <span>Ideas</span>
          {ideas.length > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-[#EEF6F1] text-[#174A38] text-[11.5px] font-semibold tabular-nums">
              {ideas.length}
            </span>
          )}
        </button>
      </div>

      {/* Priority Quick Questions (needsDetail) surfaced right above the fold on Notes */}
      {activeSubTab === 'notes' && needsDetailItems.length > 0 && !adding && (
        <div className="space-y-2">
          {needsDetailItems.slice(0, 2).map((item) => (
            <button
              key={`need-${item.id}`}
              type="button"
              onClick={() => startEditing(item)}
              className="w-full min-h-[54px] rounded-[20px] bg-amber-50 hover:bg-amber-100/80 border border-amber-200/80 px-4 py-3 flex items-center justify-between gap-3 text-left transition"
            >
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <HelpCircle className="w-4 h-4 text-amber-700 shrink-0 mt-1" />
                <div className="min-w-0 flex-1">
                  <div className={`font-semibold text-amber-950 break-words ${largeText ? 'text-[16px]' : 'text-[14.5px]'}`}>
                    {item.title}
                  </div>
                  <div className={`text-amber-900/90 mt-0.5 break-words ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}>
                    {item.needsDetail}
                  </div>
                </div>
              </div>
              <span className="shrink-0 px-3 py-1.5 rounded-full bg-white text-amber-900 text-[13px] font-semibold border border-amber-200">
                Answer
              </span>
            </button>
          ))}
        </div>
      )}

      {actionError && (
        <p className="text-[13.5px] font-medium text-rose-800 bg-rose-50 border border-rose-200/70 rounded-xl px-3.5 py-2.5">
          {actionError}
        </p>
      )}

      {/* SUB-TAB 1: NOTES (List + Interactive Visual Focus Orbit) */}
      {activeSubTab === 'notes' && (
        <div className="space-y-4">
          {/* Add Memory Form */}
          {adding && (
            <form
              onSubmit={(e) => void handleSubmitNote(e)}
              className="animate-msg rounded-[22px] bg-[#FAF9F6] border border-black/[0.1] p-4 space-y-3"
            >
              <div className="flex items-center gap-1.5 flex-wrap">
                {ALL_CATEGORIES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCategory(c)}
                    className={`min-h-[44px] px-3.5 py-1.5 rounded-full text-[13.5px] font-semibold transition ${
                      category === c
                        ? 'bg-[#18181B] text-white'
                        : 'bg-white border border-black/[0.12] text-zinc-700 hover:text-zinc-900'
                    }`}
                  >
                    {CATEGORY_LABEL[c]}
                  </button>
                ))}
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="mem-add-title"
                  className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                >
                  Title
                </label>
                <input
                  id="mem-add-title"
                  required
                  autoFocus
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Mom’s birthday or aisle seat"
                  className={`w-full px-4 py-3 rounded-xl bg-white border border-black/[0.14] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52] ${
                    largeText ? 'text-[17.5px]' : 'text-[16px]'
                  }`}
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="mem-add-detail"
                  className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                >
                  Details <span className="font-normal text-zinc-500">(optional)</span>
                </label>
                <textarea
                  id="mem-add-detail"
                  rows={2}
                  value={detail}
                  onChange={(e) => setDetail(e.target.value)}
                  placeholder="Helpful details to remember…"
                  className={`w-full px-4 py-3 rounded-xl bg-white border border-black/[0.14] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52] resize-none ${
                    largeText ? 'text-[17.5px]' : 'text-[16px]'
                  }`}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label
                    htmlFor="mem-add-subject"
                    className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                  >
                    Who is this about? <span className="font-normal text-zinc-500">(optional)</span>
                  </label>
                  <input
                    id="mem-add-subject"
                    type="text"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="e.g. Mom, Milo"
                    maxLength={60}
                    className={`w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52] ${
                      largeText ? 'text-[16.5px]' : 'text-[15px]'
                    }`}
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="mem-add-date"
                    className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                  >
                    Important date <span className="font-normal text-zinc-500">(optional)</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="mem-add-date"
                      type="date"
                      value={relevantDate}
                      onChange={(e) => {
                        const v = e.target.value;
                        setRelevantDate(v);
                        if (!v) setAnnualDate(false);
                      }}
                      className={`flex-1 min-w-0 px-3 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[#18181B] outline-none focus:border-[#1D6F52] ${
                        largeText ? 'text-[16.5px]' : 'text-[15px]'
                      }`}
                    />
                    {relevantDate && (
                      <label className="min-h-[44px] px-1 inline-flex items-center gap-1.5 text-[13px] font-medium text-zinc-700 whitespace-nowrap cursor-pointer">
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
                </div>
              </div>
              {formError && <p className="text-[13.5px] font-medium text-rose-700">{formError}</p>}
              <div className="flex justify-end gap-2">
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
                  className="min-h-[44px] px-5 rounded-full bg-[#18181B] hover:bg-[#1D6F52] disabled:opacity-60 text-white text-[14.5px] font-semibold"
                >
                  {savingAdd ? 'Saving…' : 'Save'}
                </button>
              </div>
            </form>
          )}

          {/* View Switcher (List | Visual) + Compact Non-Empty Filter Chips (all >=44px!) */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex p-1 rounded-full bg-[#F4F3EE] border border-black/[0.05] shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`min-h-[44px] px-3.5 rounded-full font-semibold inline-flex items-center gap-1.5 transition ${
                  viewMode === 'list' ? 'bg-white text-[#18181B] shadow-sm' : 'text-zinc-600 hover:text-zinc-900'
                } ${largeText ? 'text-[15px]' : 'text-[13.5px]'}`}
              >
                <List className="w-4 h-4" />
                <span>List</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('visual')}
                className={`min-h-[44px] px-3.5 rounded-full font-semibold inline-flex items-center gap-1.5 transition ${
                  viewMode === 'visual' ? 'bg-white text-[#18181B] shadow-sm' : 'text-zinc-600 hover:text-zinc-900'
                } ${largeText ? 'text-[15px]' : 'text-[13.5px]'}`}
              >
                <Orbit className="w-4 h-4" />
                <span>Visual</span>
              </button>
            </div>

            {viewMode === 'list' && visibleCategories.length > 2 && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 max-w-full">
                {visibleCategories.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setFilter(c.id)}
                    className={`shrink-0 min-h-[44px] px-3.5 rounded-full font-semibold transition whitespace-nowrap ${
                      filter === c.id
                        ? 'bg-[#18181B] text-white'
                        : 'bg-[#F5F4F0] text-zinc-700 hover:bg-[#EAE8E0]'
                    } ${largeText ? 'text-[15px]' : 'text-[13.5px]'}`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Visual Focus Orbit OR Crisp List Cards */}
          {viewMode === 'visual' ? (
            <MemoryOrbitView
              items={items}
              relatedCardsById={relatedCardsById}
              assistantName={assistantName}
              largeText={largeText}
              togglingIds={togglingIds}
              onEdit={(item) => startEditing(item, false)}
              onToggleDone={handleToggleDone}
              onJumpToList={jumpToCard}
              onStartChatWithPrompt={onStartChatWithPrompt}
            />
          ) : (
            <div className="space-y-2.5">
              {sortedItems.length === 0 ? (
                <div className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.06] py-8 px-5 text-center space-y-4">
                  <div className="space-y-1.5">
                    <p className={`font-semibold text-[#18181B] ${largeText ? 'text-[18px]' : 'text-[16px]'}`}>
                      {items.length === 0 ? 'No notes saved yet' : 'Nothing in this group yet'}
                    </p>
                    <p className={`text-zinc-600 leading-relaxed max-w-[380px] mx-auto ${largeText ? 'text-[15.5px]' : 'text-[14px]'}`}>
                      Just chat naturally — {assistantName} remembers your tasks, family birthdays, plans, and likes automatically.
                    </p>
                  </div>
                  {items.length === 0 && onStartChatWithPrompt && (
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      {[
                        { label: 'Track a task', prompt: 'I need to ' },
                        { label: 'Share a birthday', prompt: 'Remember that my mom’s birthday is ' },
                        { label: 'Add a like', prompt: 'Remember that I prefer ' },
                      ].map((ex) => (
                        <button
                          key={ex.label}
                          type="button"
                          onClick={() => onStartChatWithPrompt(ex.prompt)}
                          className="min-h-[44px] px-4 py-2 rounded-full bg-white hover:bg-[#EEF6F1] border border-black/[0.1] text-[#174A38] text-[13.5px] font-semibold transition"
                        >
                          {ex.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                sortedItems.map((item) => {
                  const isConfirming = confirmDeleteId === item.id;
                  const isEditing = editingId === item.id;
                  const dateBadge = formatRelevantDateLabel(item.relevantDate);

                  if (isEditing) {
                    return (
                      <form
                        key={item.id}
                        ref={(el) => {
                          if (el) cardRefs.current.set(item.id, el as unknown as HTMLDivElement);
                          else cardRefs.current.delete(item.id);
                        }}
                        onSubmit={(e) => void handleSaveEdit(e, item, false)}
                        className="animate-msg rounded-[20px] bg-[#FAF9F6] border border-[#146C4B]/40 p-4 space-y-3"
                      >
                        {item.needsDetail && (
                          <div className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200/80 px-3.5 py-2.5 text-[13.5px] font-medium text-amber-950">
                            <HelpCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                            <span className="break-words min-w-0">{item.needsDetail}</span>
                          </div>
                        )}
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {ALL_CATEGORIES.map((c) => (
                            <button
                              key={c}
                              type="button"
                              onClick={() => setEditCategory(c)}
                              className={`min-h-[44px] px-3.5 py-1.5 rounded-full text-[13px] font-semibold transition ${
                                editCategory === c
                                  ? 'bg-[#18181B] text-white'
                                  : 'bg-white border border-black/[0.12] text-zinc-700'
                              }`}
                            >
                              {CATEGORY_LABEL[c]}
                            </button>
                          ))}
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor={`mem-edit-title-${item.id}`}
                            className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                          >
                            Title
                          </label>
                          <input
                            id={`mem-edit-title-${item.id}`}
                            required
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            className={`w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] font-medium text-[#18181B] outline-none focus:border-[#1D6F52] ${
                              largeText ? 'text-[17.5px]' : 'text-[16px]'
                            }`}
                          />
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor={`mem-edit-detail-${item.id}`}
                            className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                          >
                            Details
                          </label>
                          <textarea
                            id={`mem-edit-detail-${item.id}`}
                            rows={2}
                            value={editDetail}
                            onChange={(e) => setEditDetail(e.target.value)}
                            placeholder="Helpful details…"
                            className={`w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[#18181B] outline-none focus:border-[#1D6F52] resize-none ${
                              largeText ? 'text-[16.5px]' : 'text-[15px]'
                            }`}
                          />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div className="space-y-1">
                            <label
                              htmlFor={`mem-edit-subject-${item.id}`}
                              className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                            >
                              Who is this about?
                            </label>
                            <input
                              id={`mem-edit-subject-${item.id}`}
                              type="text"
                              value={editSubject}
                              onChange={(e) => setEditSubject(e.target.value)}
                              placeholder="e.g. Mom, Milo"
                              maxLength={60}
                              className={`w-full px-3 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[#18181B] outline-none focus:border-[#1D6F52] ${
                                largeText ? 'text-[16.5px]' : 'text-[15px]'
                              }`}
                            />
                          </div>
                          <div className="space-y-1">
                            <label
                              htmlFor={`mem-edit-date-${item.id}`}
                              className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                            >
                              Important date
                            </label>
                            <div className="flex items-center gap-2">
                              <input
                                id={`mem-edit-date-${item.id}`}
                                type="date"
                                value={editDate}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setEditDate(v);
                                  if (!v) setEditAnnual(false);
                                }}
                                className={`flex-1 min-w-0 px-3 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[#18181B] outline-none focus:border-[#1D6F52] ${
                                  largeText ? 'text-[16.5px]' : 'text-[15px]'
                                }`}
                              />
                              {editDate && (
                                <label className="min-h-[44px] px-1 inline-flex items-center gap-1.5 text-[13px] font-medium text-zinc-700 whitespace-nowrap cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={editAnnual}
                                    onChange={(e) => {
                                      const nextAnnual = e.target.checked;
                                      setEditAnnual(nextAnnual);
                                      if (!nextAnnual && /^2024-\d{2}-\d{2}$/.test(editDate) && editDate !== '2024-02-29') {
                                        setEditDate(`${new Date().getFullYear()}${editDate.slice(4)}`);
                                      }
                                    }}
                                    className="h-4 w-4 accent-[#1D6F52]"
                                  />
                                  <span>Yearly</span>
                                </label>
                              )}
                            </div>
                          </div>
                        </div>
                        {editError && <p className="text-[13px] font-medium text-rose-700">{editError}</p>}
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => setEditingId(null)}
                            className="min-h-[44px] px-4 rounded-full bg-[#ECEAE3] text-[13.5px] font-medium text-zinc-700 disabled:opacity-60"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            disabled={savingEdit}
                            className="min-h-[44px] px-4 rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:opacity-60 text-white text-[13.5px] font-semibold inline-flex items-center gap-1.5"
                          >
                            <Check className="w-4 h-4" />
                            <span>{savingEdit ? 'Saving…' : 'Save'}</span>
                          </button>
                        </div>
                      </form>
                    );
                  }

                  const isTaskOrGoal = item.category === 'task' || item.category === 'goal';
                  const isDone = isTaskOrGoal && item.status === 'done';
                  const relatedCards = (relatedCardsById.get(item.id) || []).slice(0, 3);
                  const isHighlighted = highlightedId === item.id;

                  return (
                    <div
                      key={item.id}
                      ref={(el) => {
                        if (el) cardRefs.current.set(item.id, el);
                        else cardRefs.current.delete(item.id);
                      }}
                      className={`rounded-[20px] border p-4 transition ${
                        isHighlighted
                          ? 'bg-[#EEF6F1] border-[#146C4B]/50 ring-2 ring-[#146C4B]/20'
                          : isDone
                            ? 'bg-[#F8F8F6] border-black/[0.05] opacity-75'
                            : 'bg-[#FAF9F6] border-black/[0.07]'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2.5">
                        <div className="min-w-0 flex-1 flex items-start gap-2.5">
                          {isTaskOrGoal && (
                            <button
                              type="button"
                              disabled={togglingIds.has(item.id)}
                              onClick={() => handleToggleDone(item)}
                              className="h-11 w-11 -ml-2 -mt-1.5 rounded-full flex items-center justify-center text-[#146C4B] hover:bg-[#EEF6F1] disabled:opacity-50 transition shrink-0"
                              title={isDone ? 'Mark active again' : 'Mark as done'}
                              aria-label={isDone ? `Mark ${item.title} active` : `Mark ${item.title} done`}
                            >
                              {isDone ? (
                                <CheckCircle2 className="w-5 h-5 text-[#146C4B]" />
                              ) : (
                                <Circle className="w-5 h-5 text-zinc-400" />
                              )}
                            </button>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[12.5px] font-semibold text-[#174A38]">
                                {isTaskOrGoal && isDone ? 'Completed' : CATEGORY_LABEL[item.category] || 'Note'}
                              </span>
                              {item.subject && item.subject.toLowerCase() !== 'self' && (
                                <span className="inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-full bg-white border border-black/[0.07] text-[12px] font-medium text-zinc-700 break-words">
                                  <User className="w-3 h-3 text-zinc-500 shrink-0" />
                                  <span className="break-words min-w-0">{item.subject}</span>
                                </span>
                              )}
                              {dateBadge && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EEF6F1] text-[12px] font-semibold text-[#174A38]">
                                  <Calendar className="w-3 h-3" />
                                  {dateBadge}
                                </span>
                              )}
                            </div>
                            <h3
                              className={`font-semibold tracking-[-0.01em] mt-1 break-words ${
                                isDone ? 'line-through text-zinc-500' : 'text-[#18181B]'
                              } ${largeText ? 'text-[18px]' : 'text-[15.5px]'}`}
                            >
                              {item.title}
                            </h3>
                            {item.detail && (
                              <p className={`text-zinc-600 mt-1 leading-relaxed break-words ${largeText ? 'text-[16px]' : 'text-[14px]'}`}>
                                {item.detail}
                              </p>
                            )}
                            {item.needsDetail && !isDone && (
                              <button
                                type="button"
                                onClick={() => startEditing(item, false)}
                                className="mt-2 min-h-[44px] max-w-full inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-amber-50 hover:bg-amber-100/80 border border-amber-200/80 text-amber-900 text-left text-[13.5px] font-semibold transition"
                              >
                                <HelpCircle className="w-4 h-4 shrink-0 text-amber-700" />
                                <span className="break-words min-w-0">{item.needsDetail}</span>
                              </button>
                            )}
                            {relatedCards.length > 0 && (
                              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                                {relatedCards.map((rel) => (
                                  <button
                                    key={rel.id}
                                    type="button"
                                    onClick={() => jumpToCard(rel.id)}
                                    className="min-h-[44px] sm:min-h-[34px] px-3 sm:px-2.5 py-1 rounded-full bg-white hover:bg-[#EEF6F1] border border-black/[0.08] text-[12.5px] font-medium text-[#174A38] inline-flex items-center gap-1 transition"
                                    title={`Jump to ${rel.title}`}
                                  >
                                    <Link2 className="w-3 h-3 text-[#146C4B] shrink-0" />
                                    <span className="truncate max-w-[180px]">{rel.title}</span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>

                        {!isConfirming ? (
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              disabled={deletingIds.has(item.id)}
                              onClick={() => startEditing(item, false)}
                              className="h-11 w-11 rounded-full text-zinc-600 hover:text-[#146C4B] hover:bg-[#EEF6F1] disabled:opacity-40 flex items-center justify-center transition shrink-0"
                              title="Edit this note"
                              aria-label={`Edit ${item.title}`}
                            >
                              <Pencil className="w-[16px] h-[16px]" />
                            </button>
                            <button
                              type="button"
                              disabled={deletingIds.has(item.id)}
                              onClick={() => setConfirmDeleteId(item.id)}
                              className="h-11 w-11 rounded-full text-zinc-600 hover:text-rose-700 hover:bg-rose-50 disabled:opacity-40 flex items-center justify-center transition shrink-0"
                              title="Remove this note"
                              aria-label={`Remove ${item.title}`}
                            >
                              <Trash2 className="w-[17px] h-[17px]" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={deletingIds.has(item.id)}
                              onClick={() => setConfirmDeleteId(null)}
                              className="min-h-[44px] px-3 rounded-full bg-white border border-black/[0.12] text-[13px] font-medium text-zinc-700 disabled:opacity-50"
                            >
                              Keep
                            </button>
                            <button
                              type="button"
                              disabled={deletingIds.has(item.id)}
                              onClick={() => handleDeleteItem(item.id)}
                              className="min-h-[44px] px-3.5 rounded-full bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-[13px] font-semibold"
                            >
                              Remove
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 2: GOALS */}
      {activeSubTab === 'goals' && (
        <div className="space-y-4">
          {/* Quick-Start Life Area Picker */}
          <div className="rounded-[24px] bg-[#FAF9F6] border border-black/[0.07] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <p className={`font-semibold text-[#18181B] ${largeText ? 'text-[16.5px]' : 'text-[15px]'}`}>
                  Add a goal
                </p>
                <p className={`text-zinc-600 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}>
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
                    className={`min-h-[44px] px-3.5 py-2 rounded-full text-[13.5px] font-semibold inline-flex items-center gap-1.5 border transition ${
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
                onSubmit={(e) => void handleCreateGoal(e)}
                className="animate-msg pt-3 mt-1 border-t border-black/[0.07] space-y-3"
              >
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

                <div className="space-y-1">
                  <label
                    htmlFor="goal-add-title"
                    className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                  >
                    Goal
                  </label>
                  <input
                    id="goal-add-title"
                    required
                    autoFocus
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={`What’s your ${selectedAreaConfig.placeholderNoun} goal?`}
                    className={`w-full px-4 py-3 rounded-xl bg-white border border-black/[0.14] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52] ${
                      largeText ? 'text-[17px]' : 'text-[15.5px]'
                    }`}
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="goal-add-detail"
                    className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                  >
                    Details <span className="font-normal text-zinc-500">(optional)</span>
                  </label>
                  <textarea
                    id="goal-add-detail"
                    rows={2}
                    value={detail}
                    onChange={(e) => setDetail(e.target.value)}
                    placeholder="Optional details, target, or how you want help…"
                    className={`w-full px-4 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52] resize-none ${
                      largeText ? 'text-[16.5px]' : 'text-[15px]'
                    }`}
                  />
                </div>

                <div className="flex items-end justify-between gap-2 flex-wrap">
                  <div className="space-y-1">
                    <label
                      htmlFor="goal-add-date"
                      className={`block font-semibold text-zinc-700 ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                    >
                      Target date <span className="font-normal text-zinc-500">(optional)</span>
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="goal-add-date"
                        type="date"
                        value={relevantDate}
                        onChange={(e) => {
                          const v = e.target.value;
                          setRelevantDate(v);
                          if (!v) setAnnualDate(false);
                        }}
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
      )}

      {/* SUB-TAB 3: IDEAS */}
      {activeSubTab === 'ideas' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className={`text-zinc-600 leading-relaxed flex-1 min-w-[200px] ${largeText ? 'text-[15.5px]' : 'text-[14px]'}`}>
              Concrete ways {assistantName} can help right now, personalized from your goals and notes.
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
                        {idea.source === 'personalized' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white border border-black/[0.07] text-zinc-600 text-[12px] font-medium">
                            <Sparkles className="w-3 h-3 text-[#1D6F52]" />
                            <span>For you</span>
                          </span>
                        )}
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

      {/* Discreet Encrypted Privacy Footer */}
      <div className="pt-2 border-t border-black/[0.06] flex items-center gap-2 text-[12.5px] font-medium text-zinc-500">
        <Lock className="w-3.5 h-3.5 text-[#1D6F52] shrink-0" />
        <span>Encrypted privately in your personal workspace.</span>
      </div>
    </div>
  );
};
