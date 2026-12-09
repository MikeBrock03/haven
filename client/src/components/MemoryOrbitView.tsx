import React, { useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Circle,
  Heart,
  HelpCircle,
  Link2,
  List,
  Pencil,
  Sparkles,
  Target,
  User,
} from 'lucide-react';
import type { MemoryCategory, MemoryItem } from '../types';

interface MemoryOrbitViewProps {
  items: MemoryItem[];
  relatedCardsById: Map<string, MemoryItem[]>;
  assistantName: string;
  largeText: boolean;
  togglingIds?: Set<string>;
  onEdit: (item: MemoryItem) => void;
  onToggleDone: (item: MemoryItem) => void;
  onJumpToList: (itemId: string) => void;
  onStartChatWithPrompt?: (promptText: string) => void;
}

const SHORT_CATEGORY: Record<MemoryCategory, string> = {
  task: 'Task',
  goal: 'Goal',
  person: 'Person / Pet',
  preference: 'Like',
  plan: 'Date',
  idea: 'Note',
  lesson: 'Rule',
};

function CategoryDotIcon({ category, className = 'w-3.5 h-3.5' }: { category: MemoryCategory; className?: string }) {
  switch (category) {
    case 'person':
      return <User className={className} />;
    case 'plan':
      return <Calendar className={className} />;
    case 'goal':
      return <Target className={className} />;
    case 'preference':
      return <Heart className={className} />;
    case 'task':
      return <CheckCircle2 className={className} />;
    default:
      return <Sparkles className={className} />;
  }
}

function formatDateChip(raw?: string): string | null {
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

/**
 * Interactive 1-Hop "Focus Orbit" visual memory canvas.
 * Keeps one glowing note in the center with up to 4 large (>=48px) pill nodes in symmetrical
 * top/bottom pairs (max 2 per row) so SVG threads land cleanly on every pill and titles wrap
 * cleanly up to 2 lines even on 375px iPhones in AA Large text.
 */
export const MemoryOrbitView: React.FC<MemoryOrbitViewProps> = ({
  items,
  relatedCardsById,
  assistantName,
  largeText,
  togglingIds,
  onEdit,
  onToggleDone,
  onJumpToList,
  onStartChatWithPrompt,
}) => {
  const rankedItems = useMemo(() => {
    return [...items].sort((a, b) => {
      const ca = (relatedCardsById.get(a.id) || []).length;
      const cb = (relatedCardsById.get(b.id) || []).length;
      if (cb !== ca) return cb - ca;
      const ta = a.category === 'task' && a.status !== 'done' ? 1 : 0;
      const tb = b.category === 'task' && b.status !== 'done' ? 1 : 0;
      if (tb !== ta) return tb - ta;
      return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
    });
  }, [items, relatedCardsById]);

  const [selectedId, setSelectedId] = useState<string | null>(null);

  const focusedItem = useMemo(() => {
    if (!rankedItems.length) return null;
    if (selectedId) {
      const found = rankedItems.find((x) => x.id === selectedId);
      if (found) return found;
    }
    return rankedItems[0];
  }, [rankedItems, selectedId]);

  // Max 4 orbital slots (2 top + 2 bottom) guarantees exact alignment between HTML grid and SVG threads at ALL widths!
  const orbitNodes = useMemo(() => {
    if (!focusedItem) return [] as Array<{ item: MemoryItem; directLink: boolean }>;
    const direct = relatedCardsById.get(focusedItem.id) || [];
    const out: Array<{ item: MemoryItem; directLink: boolean }> = direct
      .slice(0, 4)
      .map((item) => ({ item, directLink: true }));
    const seen = new Set<string>([focusedItem.id, ...out.map((o) => o.item.id)]);

    if (out.length < 4) {
      const target = Math.min(4, rankedItems.length - 1);
      const candidates = rankedItems.filter((m) => !seen.has(m.id));
      const sameSubject = focusedItem.subject
        ? candidates.filter(
            (m) => m.subject && m.subject.toLowerCase() === focusedItem.subject!.toLowerCase()
          )
        : [];
      const sameCategory = candidates.filter((m) => m.category === focusedItem.category);
      const pool = [...sameSubject, ...sameCategory, ...candidates];
      for (const m of pool) {
        if (out.length >= target) break;
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        out.push({ item: m, directLink: false });
      }
    }
    return out;
  }, [focusedItem, relatedCardsById, rankedItems]);

  if (!focusedItem) {
    return (
      <div className="rounded-[24px] bg-[#141615] text-[#F7F6F1] p-6 text-center space-y-4 overflow-hidden relative">
        <div
          className="pointer-events-none absolute -top-12 left-1/2 -translate-x-1/2 h-40 w-40 rounded-full opacity-40 blur-3xl"
          style={{
            background: 'radial-gradient(circle, rgba(140,210,175,0.7) 0%, transparent 72%)',
          }}
        />
        <div className="relative mx-auto h-14 w-14 rounded-full bg-[#1D6F52]/25 border border-[#8CD2AF]/40 flex items-center justify-center text-[#8CD2AF]">
          <Sparkles className="w-6 h-6" />
        </div>
        <div className="relative space-y-1.5">
          <h3 className={`font-semibold text-white ${largeText ? 'text-[19px]' : 'text-[17px]'}`}>
            Your memory web starts here
          </h3>
          <p className={`text-white/75 leading-relaxed max-w-[340px] mx-auto ${largeText ? 'text-[15.5px]' : 'text-[14px]'}`}>
            As you chat with {assistantName}, people, birthdays, tasks, and likes automatically link together here.
          </p>
        </div>
        {onStartChatWithPrompt && (
          <div className="relative flex flex-wrap items-center justify-center gap-2 pt-1">
            {[
              { label: 'Share a birthday', prompt: 'Remember that my mom’s birthday is ' },
              { label: 'Track a task', prompt: 'I need to ' },
              { label: 'Add a like', prompt: 'Remember that I prefer ' },
            ].map((ex) => (
              <button
                key={ex.label}
                type="button"
                onClick={() => onStartChatWithPrompt(ex.prompt)}
                className="min-h-[44px] px-4 py-2 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 text-white text-[14px] font-semibold transition"
              >
                {ex.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  const topRow = orbitNodes.slice(0, Math.ceil(orbitNodes.length / 2));
  const bottomRow = orbitNodes.slice(Math.ceil(orbitNodes.length / 2));
  const directCount = (relatedCardsById.get(focusedItem.id) || []).length;
  const hasDirectOrbit = orbitNodes.some((n) => n.directLink);
  const dateBadge = formatDateChip(focusedItem.relevantDate);
  const isTaskOrGoal = focusedItem.category === 'task' || focusedItem.category === 'goal';
  const isDone = isTaskOrGoal && focusedItem.status === 'done';

  // Symmetrical 1-or-2-column anchors that stop cleanly at the pill border (y=22 / y=78) so threads NEVER slash across text!
  const topAnchors = topRow.map((n, i) => ({
    x: topRow.length === 1 ? 50 : i === 0 ? 26 : 74,
    y: 22,
    directLink: n.directLink,
    id: n.item.id,
  }));
  const bottomAnchors = bottomRow.map((n, i) => ({
    x: bottomRow.length === 1 ? 50 : i === 0 ? 26 : 74,
    y: 78,
    directLink: n.directLink,
    id: n.item.id,
  }));

  return (
    <div className="space-y-3.5">
      {/* Dark Obsidian-Emerald 1-Hop Focus Orbit Stage */}
      <div className="relative rounded-[26px] bg-[#141615] text-[#F7F6F1] p-3.5 sm:p-5 overflow-hidden shadow-[0_18px_46px_-20px_rgba(20,22,21,0.55)] border border-white/[0.06]">
        {/* Ambient radial glow */}
        <div
          className="pointer-events-none absolute inset-0 opacity-60"
          style={{
            background:
              'radial-gradient(circle at 50% 50%, rgba(140,210,175,0.22) 0%, rgba(29,111,82,0.08) 42%, transparent 72%)',
          }}
        />

        {/* Subtle orbital ring + connecting threads tucked behind opaque pill cards */}
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <ellipse
            cx="50"
            cy="50"
            rx="38"
            ry="32"
            fill="none"
            stroke="rgba(140,210,175,0.12)"
            strokeWidth="0.45"
            strokeDasharray="1.5 2"
          />
          {topAnchors.map((a) => (
            <path
              key={`top-${a.id}`}
              d={`M 50 42 Q ${(50 + a.x) / 2} 31 ${a.x} ${a.y}`}
              fill="none"
              stroke={a.directLink ? 'rgba(140,210,175,0.78)' : 'rgba(255,255,255,0.22)'}
              strokeWidth={a.directLink ? '0.9' : '0.55'}
              strokeDasharray={a.directLink ? undefined : '1.6 1.8'}
              strokeLinecap="round"
            />
          ))}
          {bottomAnchors.map((a) => (
            <path
              key={`bot-${a.id}`}
              d={`M 50 58 Q ${(50 + a.x) / 2} 69 ${a.x} ${a.y}`}
              fill="none"
              stroke={a.directLink ? 'rgba(140,210,175,0.78)' : 'rgba(255,255,255,0.22)'}
              strokeWidth={a.directLink ? '0.9' : '0.55'}
              strokeDasharray={a.directLink ? undefined : '1.6 1.8'}
              strokeLinecap="round"
            />
          ))}
        </svg>

        <div className="relative z-10 flex flex-col gap-4">
          {/* Top Orbit Pair */}
          {topRow.length > 0 && (
            <div
              className={`grid gap-2 ${
                topRow.length === 1 ? 'grid-cols-1 max-w-[240px] mx-auto w-full' : 'grid-cols-2'
              }`}
            >
              {topRow.map(({ item, directLink }) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={`min-h-[50px] min-w-0 overflow-hidden px-2.5 sm:px-3 py-2 rounded-2xl text-left transition flex items-center gap-2 border ${
                    directLink
                      ? 'bg-[#193329] hover:bg-[#1F4234] border-[#8CD2AF]/50 text-white'
                      : 'bg-[#202322] hover:bg-[#2A2E2C] border-white/[0.14] text-white/90'
                  }`}
                >
                  <span
                    className={`h-6 w-6 rounded-full flex items-center justify-center shrink-0 ${
                      directLink ? 'bg-[#8CD2AF]/20 text-[#8CD2AF]' : 'bg-white/10 text-white/75'
                    }`}
                  >
                    <CategoryDotIcon category={item.category} className="w-3.5 h-3.5" />
                  </span>
                  <span className={`font-semibold leading-tight line-clamp-2 min-w-0 break-words ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}>
                    {item.title}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Glowing Center Focus Pill */}
          <div className="flex justify-center py-0.5">
            <div className="max-w-[300px] w-full rounded-[22px] bg-[#1F2C27] border-2 border-[#8CD2AF]/75 shadow-[0_0_32px_-6px_rgba(140,210,175,0.45)] px-4 py-3 text-center">
              <div className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#8CD2AF]">
                <CategoryDotIcon category={focusedItem.category} className="w-3.5 h-3.5" />
                <span>{SHORT_CATEGORY[focusedItem.category] || 'Note'}</span>
                {directCount > 0 && (
                  <span className="text-white/75 normal-case tracking-normal">
                    · {directCount} {directCount === 1 ? 'link' : 'links'}
                  </span>
                )}
              </div>
              <div className={`font-semibold text-white mt-1 leading-snug break-words ${largeText ? 'text-[18px]' : 'text-[16px]'}`}>
                {focusedItem.title}
              </div>
              {focusedItem.subject && focusedItem.subject.toLowerCase() !== 'self' && (
                <div className="text-[12.5px] text-white/75 mt-0.5 break-words">{focusedItem.subject}</div>
              )}
            </div>
          </div>

          {/* Bottom Orbit Pair */}
          {bottomRow.length > 0 && (
            <div
              className={`grid gap-2 ${
                bottomRow.length === 1 ? 'grid-cols-1 max-w-[240px] mx-auto w-full' : 'grid-cols-2'
              }`}
            >
              {bottomRow.map(({ item, directLink }) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={`min-h-[50px] min-w-0 overflow-hidden px-2.5 sm:px-3 py-2 rounded-2xl text-left transition flex items-center gap-2 border ${
                    directLink
                      ? 'bg-[#193329] hover:bg-[#1F4234] border-[#8CD2AF]/50 text-white'
                      : 'bg-[#202322] hover:bg-[#2A2E2C] border-white/[0.14] text-white/90'
                  }`}
                >
                  <span
                    className={`h-6 w-6 rounded-full flex items-center justify-center shrink-0 ${
                      directLink ? 'bg-[#8CD2AF]/20 text-[#8CD2AF]' : 'bg-white/10 text-white/75'
                    }`}
                  >
                    <CategoryDotIcon category={item.category} className="w-3.5 h-3.5" />
                  </span>
                  <span className={`font-semibold leading-tight line-clamp-2 min-w-0 break-words ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}>
                    {item.title}
                  </span>
                </button>
              ))}
            </div>
          )}

          <p className={`text-center text-white/65 ${largeText ? 'text-[13.5px]' : 'text-[12px]'}`}>
            {orbitNodes.length === 0
              ? 'Add another related note to see how memories connect'
              : hasDirectOrbit
                ? 'Solid green lines are direct links · Tap any note to focus it'
                : 'Tap any nearby note to explore it'}
          </p>
        </div>
      </div>

      {/* Active Focused Note Detail Card */}
      <div className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.08] p-4 space-y-3">
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[12.5px] font-semibold text-[#174A38]">
                {isTaskOrGoal && isDone ? 'Completed' : SHORT_CATEGORY[focusedItem.category]}
              </span>
              {dateBadge && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EEF6F1] text-[12px] font-semibold text-[#174A38]">
                  <Calendar className="w-3 h-3" />
                  {dateBadge}
                </span>
              )}
              {directCount > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-black/[0.08] text-[12px] font-medium text-zinc-700">
                  <Link2 className="w-3 h-3 text-[#146C4B]" />
                  {directCount} linked
                </span>
              )}
            </div>
            <h4 className={`font-semibold text-[#18181B] break-words ${largeText ? 'text-[18px]' : 'text-[16px]'}`}>
              {focusedItem.title}
            </h4>
            {focusedItem.detail && (
              <p className={`text-zinc-600 leading-relaxed break-words ${largeText ? 'text-[15.5px]' : 'text-[14px]'}`}>
                {focusedItem.detail}
              </p>
            )}
            {focusedItem.needsDetail && !isDone && (
              <button
                type="button"
                onClick={() => onEdit(focusedItem)}
                className="mt-1.5 min-h-[44px] inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-amber-50 hover:bg-amber-100/80 border border-amber-200/80 text-amber-900 text-left text-[13.5px] font-semibold transition"
              >
                <HelpCircle className="w-4 h-4 shrink-0 text-amber-700" />
                <span>{focusedItem.needsDetail}</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {isTaskOrGoal && (
            <button
              type="button"
              disabled={Boolean(togglingIds?.has(focusedItem.id))}
              onClick={() => {
                setSelectedId(focusedItem.id);
                onToggleDone(focusedItem);
              }}
              className={`min-h-[44px] px-3.5 rounded-full bg-[#EEF6F1] hover:bg-[#DFEFE5] disabled:opacity-50 text-[#174A38] font-semibold inline-flex items-center gap-1.5 transition ${
                largeText ? 'text-[15px]' : 'text-[13.5px]'
              }`}
            >
              {isDone ? <CheckCircle2 className="w-4 h-4" /> : <Circle className="w-4 h-4" />}
              <span>{togglingIds?.has(focusedItem.id) ? 'Updating…' : isDone ? 'Mark active' : 'Mark done'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onEdit(focusedItem)}
            className={`min-h-[44px] px-3.5 rounded-full bg-white hover:bg-[#EEF6F1] border border-black/[0.1] text-[#18181B] font-semibold inline-flex items-center gap-1.5 transition ${
              largeText ? 'text-[15px]' : 'text-[13.5px]'
            }`}
          >
            <Pencil className="w-3.5 h-3.5" />
            <span>Edit</span>
          </button>
          <button
            type="button"
            onClick={() => onJumpToList(focusedItem.id)}
            className={`min-h-[44px] px-3.5 rounded-full bg-white hover:bg-[#F4F3EE] border border-black/[0.1] text-zinc-700 font-semibold inline-flex items-center gap-1.5 transition ${
              largeText ? 'text-[15px]' : 'text-[13.5px]'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            <span>View in list</span>
          </button>
        </div>
      </div>

      {/* Quick-Switch Strip to Explore Other Clusters (direct links sorted first so >4 linked notes stay discoverable!) */}
      {rankedItems.length > 1 && (() => {
        const directLinkedIds = new Set((relatedCardsById.get(focusedItem.id) || []).map((r) => r.id));
        const orderedJump = [
          focusedItem,
          ...rankedItems.filter((m) => m.id !== focusedItem.id && directLinkedIds.has(m.id)),
          ...rankedItems.filter((m) => m.id !== focusedItem.id && !directLinkedIds.has(m.id)),
        ].slice(0, 30);
        return (
          <div className="space-y-1.5">
            <div className={`font-semibold text-zinc-600 px-0.5 ${largeText ? 'text-[14.5px]' : 'text-[12.5px]'}`}>
              Jump to another note
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
              {orderedJump.map((m) => {
                const active = m.id === focusedItem.id;
                const isDirect = !active && directLinkedIds.has(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedId(m.id)}
                    className={`shrink-0 min-h-[44px] px-3.5 rounded-full font-semibold transition whitespace-nowrap inline-flex items-center gap-1.5 ${
                      active
                        ? 'bg-[#18181B] text-white'
                        : isDirect
                          ? 'bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#174A38] border border-[#146C4B]/20'
                          : 'bg-[#F5F4F0] hover:bg-[#EAE8E0] text-zinc-700'
                    } ${largeText ? 'text-[14.5px]' : 'text-[13px]'}`}
                  >
                    {isDirect && <span className="h-2 w-2 rounded-full bg-[#146C4B] shrink-0" />}
                    <span className="max-w-[220px] truncate">{m.title}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })()}
    </div>
  );
};
