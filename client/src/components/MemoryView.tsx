import React, { useState } from 'react';
import { Lock, Plus, Trash2, Sparkles, ArrowLeft } from 'lucide-react';
import type { MemoryCategory, MemoryItem } from '../types';

interface MemoryViewProps {
  items: MemoryItem[];
  assistantName?: string;
  largeText?: boolean;
  onAdd: (input: { category: MemoryCategory; title: string; detail: string }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onBackToChat?: () => void;
}

const CATEGORIES: Array<{ id: 'all' | MemoryCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'plan', label: 'Plans & Dates' },
  { id: 'preference', label: 'Preferences' },
  { id: 'goal', label: 'Goals' },
  { id: 'idea', label: 'Notes' },
  { id: 'lesson', label: 'Tips' },
];

const CATEGORY_LABEL: Record<MemoryCategory, string> = {
  goal: 'Goal',
  plan: 'Plan / Date',
  idea: 'Note',
  lesson: 'Tip',
  preference: 'Preference',
};

export const MemoryView: React.FC<MemoryViewProps> = ({
  items,
  assistantName = 'Haven',
  largeText = false,
  onAdd,
  onDelete,
  onBackToChat,
}) => {
  const [filter, setFilter] = useState<'all' | MemoryCategory>('all');
  const [adding, setAdding] = useState(false);
  const [category, setCategory] = useState<MemoryCategory>('plan');
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filtered = filter === 'all' ? items : items.filter((m) => m.category === filter);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    await onAdd({ category, title: title.trim(), detail: detail.trim() });
    setTitle('');
    setDetail('');
    setAdding(false);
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
            Important dates, family notes, and preferences — stored privately in your encrypted workspace.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setAdding((v) => !v)}
          className="shrink-0 min-h-[44px] px-4 rounded-full bg-[#18181B] hover:bg-[#1D6F52] text-white text-[14.5px] font-semibold inline-flex items-center gap-1.5 transition"
        >
          <Plus className="w-4 h-4" />
          <span>Add</span>
        </button>
      </div>

      {/* Reassurance Badge */}
      <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-[#F5F4F0] text-[13px] font-medium text-zinc-700">
        <Lock className="w-3.5 h-3.5 text-[#1D6F52]" />
        <span>Encrypted in your private workspace · Never sold</span>
      </div>

      {/* Add Memory Form */}
      {adding && (
        <form
          onSubmit={handleSubmit}
          className="animate-msg rounded-[22px] bg-[#FAF9F6] border border-black/[0.1] p-4 space-y-3"
        >
          <div className="flex items-center gap-2 flex-wrap">
            {(['plan', 'preference', 'goal', 'idea', 'lesson'] as MemoryCategory[]).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCategory(c)}
                className={`min-h-[44px] px-4 py-2 rounded-full text-[13.5px] font-semibold transition ${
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
            placeholder="Short title (e.g. Mom’s birthday on Oct 14)"
            className="w-full px-4 py-3 rounded-xl bg-white border border-black/[0.14] text-[16px] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52]"
          />
          <textarea
            rows={2}
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
            placeholder="Any helpful details to remember…"
            className="w-full px-4 py-3 rounded-xl bg-white border border-black/[0.14] text-[16px] text-[#18181B] placeholder:text-zinc-500 outline-none focus:border-[#1D6F52] resize-none"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="min-h-[44px] px-4 rounded-full bg-[#ECEAE3] text-[14px] font-medium text-zinc-700 hover:text-zinc-900"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="min-h-[44px] px-5 rounded-full bg-[#18181B] hover:bg-[#1D6F52] text-white text-[14.5px] font-semibold"
            >
              Save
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
          <div className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.06] py-10 px-5 text-center text-[14.5px] text-zinc-600">
            Nothing saved here yet. Just mention your important dates or plans in chat and {assistantName} will remember them naturally.
          </div>
        ) : (
          filtered.map((item) => {
            const isConfirming = confirmDeleteId === item.id;
            return (
              <div
                key={item.id}
                className="rounded-[20px] bg-[#FAF9F6] border border-black/[0.07] p-4 transition"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[12.5px] font-semibold text-[#174A38]">
                        {CATEGORY_LABEL[item.category]}
                      </span>
                      {item.source === 'learned' && (
                        <span className="inline-flex items-center gap-1 text-[12px] text-zinc-600">
                          <Sparkles className="w-3 h-3 text-[#1D6F52]" />
                          Learned from chat
                        </span>
                      )}
                    </div>
                    <h3 className={`font-semibold tracking-[-0.01em] text-[#18181B] mt-1 ${largeText ? 'text-[17.5px]' : 'text-[15.5px]'}`}>
                      {item.title}
                    </h3>
                    {item.detail && (
                      <p className={`text-zinc-600 mt-1 leading-relaxed ${largeText ? 'text-[15.5px]' : 'text-[14px]'}`}>
                        {item.detail}
                      </p>
                    )}
                  </div>

                  {!isConfirming ? (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(item.id)}
                      className="h-11 w-11 rounded-full text-zinc-600 hover:text-rose-700 hover:bg-rose-50 flex items-center justify-center transition shrink-0"
                      title="Remove this note"
                      aria-label={`Remove ${item.title}`}
                    >
                      <Trash2 className="w-[18px] h-[18px]" />
                    </button>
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
                          void onDelete(item.id);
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
    </div>
  );
};
