import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Lock, Plus, Trash2, Sparkles, ArrowLeft, Pencil, Calendar, User, Check, CheckCircle2, Circle, HelpCircle, Link2, BookOpen, ChevronRight } from 'lucide-react';
import type { MemoryCategory, MemoryItem } from '../types';

interface MemoryViewProps {
  items: MemoryItem[];
  assistantName?: string;
  largeText?: boolean;
  onAdd: (input: {
    category: MemoryCategory;
    title: string;
    detail: string;
    subject?: string;
    relevantDate?: string;
  }) => Promise<void>;
  onUpdate: (
    id: string,
    patch: {
      category?: MemoryCategory;
      title?: string;
      detail?: string;
      subject?: string | null;
      relevantDate?: string | null;
      status?: 'active' | 'done' | null;
      needsDetail?: string | null;
    }
  ) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onBackToChat?: () => void;
  onStartChatWithPrompt?: (promptText: string) => void;
  onOpenBrainInspector?: (initialPath?: string) => void;
}

const CATEGORIES: Array<{ id: 'all' | MemoryCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'task', label: 'Active Tasks' },
  { id: 'goal', label: 'Goals' },
  { id: 'person', label: 'People & Pets' },
  { id: 'preference', label: 'Preferences' },
  { id: 'plan', label: 'Plans & Dates' },
  { id: 'idea', label: 'Notes' },
  { id: 'lesson', label: 'How I Like Things' },
];

const CATEGORY_LABEL: Record<MemoryCategory, string> = {
  task: 'Active Task',
  goal: 'Goal',
  person: 'People & Pets',
  preference: 'Preference',
  plan: 'Plan / Date',
  idea: 'Note',
  lesson: 'How I Like Things',
};

const ALL_CATEGORIES: MemoryCategory[] = ['task', 'goal', 'person', 'preference', 'plan', 'idea', 'lesson'];

function formatRelevantDateLabel(raw?: string): string | null {
  if (!raw) return null;
  const annual = raw.match(/^(\d{2})-(\d{2})$/);
  if (annual) {
    const dt = new Date(Date.UTC(2024, Number(annual[1]) - 1, Number(annual[2]), 12));
    return `${dt.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })} · Every year`;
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
  assistantName = 'Haven',
  largeText = false,
  onAdd,
  onUpdate,
  onDelete,
  onBackToChat,
  onStartChatWithPrompt,
  onOpenBrainInspector,
}) => {
  const [filter, setFilter] = useState<'all' | MemoryCategory>('all');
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
  const [adding, setAdding] = useState(false);
  const [category, setCategory] = useState<MemoryCategory>('person');
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [subject, setSubject] = useState('');
  const [relevantDate, setRelevantDate] = useState('');
  const [annualDate, setAnnualDate] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [savingAdd, setSavingAdd] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState<MemoryCategory>('idea');
  const [editTitle, setEditTitle] = useState('');
  const [editDetail, setEditDetail] = useState('');
  const [editSubject, setEditSubject] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editAnnual, setEditAnnual] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const filtered = filter === 'all' ? items : items.filter((m) => m.category === filter);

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

  const jumpToCard = (targetId: string) => {
    if (filter !== 'all') setFilter('all');
    if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    setHighlightedId(targetId);
    scrollTimerRef.current = window.setTimeout(() => {
      const el = cardRefs.current.get(targetId);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      scrollTimerRef.current = null;
    }, 60);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedId((cur) => (cur === targetId ? null : cur));
      highlightTimerRef.current = null;
    }, 1800);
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || savingAdd) return;
    setFormError(null);
    setSavingAdd(true);
    try {
      await onAdd({
        category,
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

  const startEditing = (item: MemoryItem) => {
    setConfirmDeleteId(null);
    setEditingId(item.id);
    setEditCategory(item.category);
    setEditTitle(item.title);
    setEditDetail(item.detail || '');
    setEditSubject(item.subject || '');
    setEditError(null);
    if (item.relevantDate && /^\d{2}-\d{2}$/.test(item.relevantDate)) {
      setEditAnnual(true);
      // Use a leap year (2024) so Feb 29 annual birthdays are NEVER cleared by <input type="date">!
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
      const nextSubject = editSubject.trim() ? editSubject.trim() : null;
      const suppliedNewInfo =
        nextTitle !== item.title ||
        nextDetail !== (item.detail || '') ||
        (nextSubject || '') !== (item.subject || '') ||
        (nextDate || '') !== (item.relevantDate || '');
      await onUpdate(item.id, {
        category: editCategory,
        title: nextTitle,
        detail: nextDetail,
        subject: nextSubject,
        relevantDate: nextDate || null,
        ...(suppliedNewInfo ? { needsDetail: null } : {}),
      });
      setEditingId(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Could not update that note.');
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-5 sm:px-7 py-4 pb-8 space-y-5 bg-white">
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

      {/* Clear High-Contrast Header */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className={`font-semibold tracking-[-0.02em] text-[#18181B] leading-tight ${largeText ? 'text-[26px]' : 'text-[24px]'}`}>
            Things {assistantName} remembers
          </h2>
          <p className={`text-zinc-600 mt-1 leading-relaxed ${largeText ? 'text-[16px]' : 'text-[14.5px]'}`}>
            Active tasks, goals, people you care about, preferences, and key dates — learned naturally from chat or added by you.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setAdding((v) => {
              const next = !v;
              if (next && filter !== 'all') setCategory(filter);
              return next;
            });
            setFormError(null);
          }}
          className="shrink-0 min-h-[44px] px-4 rounded-full bg-[#18181B] hover:bg-[#1D6F52] text-white text-[14.5px] font-semibold inline-flex items-center gap-1.5 transition"
        >
          <Plus className="w-4 h-4" />
          <span>Add</span>
        </button>
      </div>

      {/* Reassurance Badge */}
      <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-[#F5F4F0] text-[13px] font-medium text-zinc-700">
        <Lock className="w-3.5 h-3.5 text-[#1D6F52]" />
        <span>Encrypted in your private workspace · Edit or forget anytime</span>
      </div>

      {deleteError && (
        <p className="text-[13.5px] font-medium text-rose-800 bg-rose-50 border border-rose-200/70 rounded-xl px-3.5 py-2.5">
          {deleteError}
        </p>
      )}

      {/* Add Memory Form */}
      {adding && (
        <form
          onSubmit={handleSubmit}
          className="animate-msg rounded-[22px] bg-[#FAF9F6] border border-black/[0.1] p-4 space-y-3"
        >
          <div className="flex items-center gap-2 flex-wrap">
            {ALL_CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCategory(c)}
                className={`min-h-[44px] px-3.5 py-2 rounded-full text-[13.5px] font-semibold transition ${
                  category === c
                    ? 'bg-[#18181B] text-white'
                    : 'bg-white border border-black/[0.12] text-zinc-700 hover:text-zinc-900'
                }`}
              >
                {CATEGORY_LABEL[c]}
              </button>
            ))}
          </div>
          <input
            required
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Short title (e.g. Mom’s birthday, Prefers aisle seats)"
            className="w-full px-4 py-3 rounded-xl bg-white border border-black/[0.14] text-[16px] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52]"
          />
          <textarea
            rows={2}
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
            placeholder="Helpful details to remember…"
            className="w-full px-4 py-3 rounded-xl bg-white border border-black/[0.14] text-[16px] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52] resize-none"
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Who is this about? (optional, e.g. Mom, Milo)"
              maxLength={60}
              className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[14.5px] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52]"
            />
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={relevantDate}
                onChange={(e) => {
                  const v = e.target.value;
                  setRelevantDate(v);
                  if (!v) setAnnualDate(false);
                }}
                aria-label="Important date (optional)"
                className="flex-1 min-w-0 px-3 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[14.5px] text-[#18181B] outline-none focus:border-[#1D6F52]"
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

      {/* Wrapping Category Filter Chips (zero right-edge clipping!) */}
      <div className="flex flex-wrap items-center gap-2">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setFilter(c.id)}
            className={`min-h-[44px] px-4 py-2 rounded-full text-[13.5px] font-semibold transition ${
              filter === c.id
                ? 'bg-[#18181B] text-white'
                : 'bg-[#F5F4F0] text-zinc-700 hover:bg-[#EAE8E0]'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      {/* Memory Cards */}
      <div className="space-y-3">
        {filtered.length === 0 ? (
          <div className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.06] py-8 px-5 text-center space-y-4">
            <div className="space-y-1.5">
              <p className={`font-semibold text-[#18181B] ${largeText ? 'text-[17px]' : 'text-[15.5px]'}`}>
                {items.length === 0 ? `Your notebook is fresh and clean` : `Nothing saved in this category yet`}
              </p>
              <p className={`text-zinc-600 leading-relaxed max-w-[400px] mx-auto ${largeText ? 'text-[15.5px]' : 'text-[14px]'}`}>
                Just chat naturally — {assistantName} automatically tracks your active tasks, goals, preferences, people you care about, and important dates, and updates or forgets them whenever you say so.
              </p>
            </div>
            {items.length === 0 && onStartChatWithPrompt && (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {[
                  { label: 'Track an active task', prompt: 'I need to ' },
                  { label: 'Share a birthday', prompt: 'Remember that my mom’s birthday is ' },
                  { label: 'Add a preference', prompt: 'Remember that I prefer ' },
                  { label: 'Set a goal', prompt: 'My goal is to ' },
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
          filtered.map((item) => {
            const isConfirming = confirmDeleteId === item.id;
            const isEditing = editingId === item.id;
            const dateBadge = formatRelevantDateLabel(item.relevantDate);

            if (isEditing) {
              return (
                <form
                  key={item.id}
                  onSubmit={(e) => void handleSaveEdit(e, item)}
                  className="animate-msg rounded-[20px] bg-[#FAF9F6] border border-[#146C4B]/40 p-4 space-y-3"
                >
                  {item.needsDetail && (
                    <div className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200/80 px-3.5 py-2.5 text-[13px] font-medium text-amber-950">
                      <HelpCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <span>{item.needsDetail}</span>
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
                  <input
                    required
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[15.5px] font-medium text-[#18181B] outline-none focus:border-[#1D6F52]"
                  />
                  <textarea
                    rows={2}
                    value={editDetail}
                    onChange={(e) => setEditDetail(e.target.value)}
                    placeholder="Helpful details…"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-black/[0.14] text-[14.5px] text-[#18181B] outline-none focus:border-[#1D6F52] resize-none"
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={editSubject}
                      onChange={(e) => setEditSubject(e.target.value)}
                      placeholder="Who is this about? (optional)"
                      maxLength={60}
                      className="w-full px-3 py-2 rounded-xl bg-white border border-black/[0.14] text-[14px] text-[#18181B] outline-none focus:border-[#1D6F52]"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        type="date"
                        value={editDate}
                        onChange={(e) => {
                          const v = e.target.value;
                          setEditDate(v);
                          if (!v) setEditAnnual(false);
                        }}
                        className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-white border border-black/[0.14] text-[14px] text-[#18181B] outline-none focus:border-[#1D6F52]"
                      />
                      {editDate && (
                        <label className="min-h-[44px] px-1 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-zinc-700 whitespace-nowrap cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editAnnual}
                            onChange={(e) => {
                              const nextAnnual = e.target.checked;
                              setEditAnnual(nextAnnual);
                              // If switching off Yearly on a synthetic 2024 leap-year placeholder (non-Feb-29), update year to current year!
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
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 flex items-start gap-2.5">
                    {isTaskOrGoal && (
                      <button
                        type="button"
                        disabled={togglingId === item.id}
                        onClick={() => {
                          if (togglingId === item.id) return;
                          setDeleteError(null);
                          setTogglingId(item.id);
                          onUpdate(item.id, { status: isDone ? 'active' : 'done' })
                            .catch(() => {
                              setDeleteError('Could not update that task right now — please try again.');
                            })
                            .finally(() => {
                              setTogglingId((cur) => (cur === item.id ? null : cur));
                            });
                        }}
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
                        {item.source === 'learned' && (
                          <span className="inline-flex items-center gap-1 text-[12px] text-zinc-600">
                            <Sparkles className="w-3 h-3 text-[#1D6F52]" />
                            Learned from chat
                          </span>
                        )}
                        {item.subject && item.subject.toLowerCase() !== 'self' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-black/[0.07] text-[11.5px] font-medium text-zinc-700">
                            <User className="w-3 h-3 text-zinc-500" />
                            {item.subject}
                          </span>
                        )}
                        {dateBadge && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EEF6F1] text-[11.5px] font-semibold text-[#174A38]">
                            <Calendar className="w-3 h-3" />
                            {dateBadge}
                          </span>
                        )}
                      </div>
                      <h3
                        className={`font-semibold tracking-[-0.01em] mt-1 ${
                          isDone ? 'line-through text-zinc-500' : 'text-[#18181B]'
                        } ${largeText ? 'text-[17.5px]' : 'text-[15.5px]'}`}
                      >
                        {item.title}
                      </h3>
                      {item.detail && (
                        <p className={`text-zinc-600 mt-1 leading-relaxed ${largeText ? 'text-[15.5px]' : 'text-[14px]'}`}>
                          {item.detail}
                        </p>
                      )}
                      {item.needsDetail && !isDone && (
                        <button
                          type="button"
                          onClick={() => startEditing(item)}
                          className="mt-2 min-h-[44px] inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-amber-50 hover:bg-amber-100/80 border border-amber-200/80 text-amber-900 text-left text-[13px] font-semibold transition"
                        >
                          <HelpCircle className="w-4 h-4 shrink-0 text-amber-700" />
                          <span>{item.needsDetail}</span>
                        </button>
                      )}
                      {relatedCards.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                          {relatedCards.map((rel) => (
                            <button
                              key={rel.id}
                              type="button"
                              onClick={() => jumpToCard(rel.id)}
                              className="min-h-[44px] sm:min-h-[32px] px-3 sm:px-2.5 py-1 rounded-full bg-white hover:bg-[#EEF6F1] border border-black/[0.08] text-[12px] font-medium text-[#174A38] inline-flex items-center gap-1 transition"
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
                        onClick={() => startEditing(item)}
                        className="h-11 w-11 rounded-full text-zinc-600 hover:text-[#146C4B] hover:bg-[#EEF6F1] flex items-center justify-center transition shrink-0"
                        title="Edit this note"
                        aria-label={`Edit ${item.title}`}
                      >
                        <Pencil className="w-[16px] h-[16px]" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(item.id)}
                        className="h-11 w-11 rounded-full text-zinc-600 hover:text-rose-700 hover:bg-rose-50 flex items-center justify-center transition shrink-0"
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
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[44px] px-3 rounded-full bg-white border border-black/[0.12] text-[13px] font-medium text-zinc-700"
                      >
                        Keep
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          setDeleteError(null);
                          onDelete(item.id).catch(() => {
                            setDeleteError('Could not remove that note right now — please try again.');
                          });
                        }}
                        className="min-h-[44px] px-3.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[13px] font-semibold"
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

      {/* Discreet buried entry to the full linked Markdown brain inspector/editor */}
      {onOpenBrainInspector && (
        <div className="pt-4 border-t border-black/[0.05] text-center">
          <button
            type="button"
            onClick={() => onOpenBrainInspector('MEMORY.md')}
            className="min-h-[44px] px-4 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-zinc-500 hover:text-zinc-800 transition"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Advanced: Inspect &amp; edit linked brain notes</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
