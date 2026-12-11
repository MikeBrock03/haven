import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  Lightbulb,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import type { GoalArea, HavenIdea, MemoryCategory, MemoryItem } from '../types';
import { GOAL_AREA_DISPLAY } from './GoalsView';

interface IdeasViewProps {
  ideas: HavenIdea[];
  ideasLoading: boolean;
  ideasError: string | null;
  ideasInvalidationSeq?: number;
  memory: MemoryItem[];
  assistantName?: string;
  largeText?: boolean;
  unreadChat?: boolean;
  onLoadIdeas: () => Promise<void>;
  onRefreshIdeas: () => Promise<void>;
  onDismissIdea: (id: string) => Promise<void>;
  onRunIdea: (idea: HavenIdea) => Promise<void>;
  onSaveAsGoal: (input: {
    category: MemoryCategory;
    title: string;
    detail: string;
    goalArea?: GoalArea;
  }) => Promise<void>;
  onBackToChat: () => void;
}

export const IdeasView: React.FC<IdeasViewProps> = ({
  ideas,
  ideasLoading,
  ideasError,
  ideasInvalidationSeq = 0,
  memory,
  assistantName = 'Haven',
  largeText = false,
  unreadChat = false,
  onLoadIdeas,
  onRefreshIdeas,
  onDismissIdea,
  onRunIdea,
  onSaveAsGoal,
  onBackToChat,
}) => {
  const [actionError, setActionError] = useState<string | null>(null);
  const [savingIdeaId, setSavingIdeaId] = useState<string | null>(null);
  const [dismissingIdeaId, setDismissingIdeaId] = useState<string | null>(null);
  const [runningIdeaId, setRunningIdeaId] = useState<string | null>(null);

  useEffect(() => {
    void onLoadIdeas();
  }, [ideasInvalidationSeq, onLoadIdeas]);

  const activeGoalTitleSet = useMemo(() => {
    const set = new Set<string>();
    for (const item of memory) {
      if ((item.category === 'goal' || item.category === 'task') && item.status !== 'done') {
        set.add(item.title.trim().toLowerCase());
      }
    }
    return set;
  }, [memory]);

  const handleRunClick = async (idea: HavenIdea) => {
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

  const handleSaveIdeaAsGoal = async (idea: HavenIdea) => {
    if (savingIdeaId || ideasLoading) return;
    setSavingIdeaId(idea.id);
    setActionError(null);
    try {
      await onSaveAsGoal({
        category: 'goal',
        goalArea: idea.area,
        title: idea.title,
        detail: idea.whyItFits,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not save that goal right now.');
    } finally {
      setSavingIdeaId(null);
    }
  };

  const handleDismissClick = async (id: string) => {
    if (dismissingIdeaId || ideasLoading) return;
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

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-white">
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
          Ideas
        </h1>

        <button
          type="button"
          disabled={ideasLoading}
          onClick={() => void onRefreshIdeas()}
          className="min-h-[44px] px-3 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] disabled:opacity-50 text-[#18181B] text-[0.84375rem] font-semibold inline-flex items-center gap-1.5 transition shrink-0"
          aria-label="Refresh ideas"
          title="Refresh ideas"
        >
          <RefreshCw className={`w-4 h-4 ${ideasLoading ? 'animate-spin' : ''}`} />
          <span className="hidden sm:inline">{ideasLoading ? 'Refreshing…' : 'Refresh'}</span>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 pb-[max(1.75rem,env(safe-area-inset-bottom))] space-y-4">
        <p className={`text-zinc-600 leading-relaxed px-0.5 ${largeText ? 'text-[0.96875rem]' : 'text-[0.875rem]'}`}>
          Concrete ways {assistantName} can help right now based on your goals and connected apps.
        </p>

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

        {ideasError && (
          <div className="rounded-2xl bg-rose-50 border border-rose-200 px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
            <p className="text-[0.84375rem] font-medium text-rose-800 flex-1 min-w-0">{ideasError}</p>
            <button
              type="button"
              onClick={() => void onRefreshIdeas()}
              className="min-h-[44px] px-3.5 rounded-xl bg-white border border-rose-200 text-rose-800 text-[0.84375rem] font-semibold hover:bg-rose-100/50 transition"
            >
              Try again
            </button>
          </div>
        )}

        {ideasLoading && ideas.length === 0 ? (
          <div className="space-y-2.5" aria-label="Loading ideas">
            {[0, 1, 2].map((n) => (
              <div
                key={n}
                className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.06] p-4 space-y-2.5 animate-pulse"
              >
                <div className="h-3.5 w-28 rounded-md bg-black/[0.07]" />
                <div className="h-5 w-3/4 rounded-md bg-black/[0.08]" />
                <div className="h-4 w-full rounded-md bg-black/[0.06]" />
                <div className="h-10 w-36 rounded-xl bg-black/[0.07] mt-2" />
              </div>
            ))}
          </div>
        ) : ideas.length > 0 ? (
          <div className="space-y-3">
            {ideas.map((idea) => {
              const areaDisp = GOAL_AREA_DISPLAY[idea.area] || GOAL_AREA_DISPLAY.everyday;
              const AreaIcon = areaDisp.icon;
              const alreadySaved = activeGoalTitleSet.has(idea.title.trim().toLowerCase());
              const isSaving = savingIdeaId === idea.id;
              const isDismissing = dismissingIdeaId === idea.id;
              const isRunning = runningIdeaId === idea.id;

              return (
                <article
                  key={idea.id}
                  className="rounded-[22px] bg-white border border-black/[0.09] shadow-[0_2px_10px_rgba(24,24,27,0.03)] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[0.78125rem] font-medium text-[#174A38] pt-1">
                      <AreaIcon className="w-3.5 h-3.5 shrink-0" />
                      <span>{areaDisp.label}</span>
                    </div>

                    <button
                      type="button"
                      disabled={isDismissing || ideasLoading}
                      onClick={() => void handleDismissClick(idea.id)}
                      className="h-11 w-11 -mr-1.5 -mt-1.5 rounded-full text-zinc-500 hover:text-zinc-800 hover:bg-[#F4F3EE] flex items-center justify-center transition shrink-0 disabled:opacity-40"
                      aria-label={`Dismiss "${idea.title}"`}
                      title="Not for me"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div>
                    <h3
                      className={`font-semibold text-[#18181B] leading-snug break-words ${
                        largeText ? 'text-[1.09375rem]' : 'text-[1rem]'
                      }`}
                    >
                      {idea.title}
                    </h3>
                    <p
                      className={`text-zinc-600 mt-1 leading-relaxed break-words ${
                        largeText ? 'text-[0.96875rem]' : 'text-[0.875rem]'
                      }`}
                    >
                      {idea.whyItFits}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap pt-0.5">
                    <button
                      type="button"
                      disabled={isRunning || ideasLoading}
                      onClick={() => void handleRunClick(idea)}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-[#18181B] hover:bg-[#1D6F52] disabled:opacity-60 text-white text-[0.84375rem] font-semibold inline-flex items-center gap-1.5 transition"
                    >
                      <span>{isRunning ? 'Opening chat…' : idea.actionLabel}</span>
                      <ArrowUpRight className="w-4 h-4" />
                    </button>

                    {alreadySaved ? (
                      <span className="min-h-[44px] px-3.5 rounded-xl bg-[#EEF6F1] text-[#174A38] text-[0.84375rem] font-semibold inline-flex items-center gap-1.5">
                        <Check className="w-4 h-4" />
                        <span>In your Goals</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={isSaving || ideasLoading}
                        onClick={() => void handleSaveIdeaAsGoal(idea)}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#F4F3EE] hover:bg-[#EAE8E0] disabled:opacity-50 text-[#18181B] text-[0.84375rem] font-semibold inline-flex items-center gap-1.5 transition"
                      >
                        <Plus className="w-4 h-4 text-[#1D6F52]" />
                        <span>{isSaving ? 'Saving…' : 'Save as goal'}</span>
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="rounded-[24px] bg-[#FAF9F6] border border-black/[0.07] p-6 text-center space-y-3">
            <div className="h-11 w-11 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center mx-auto">
              <Lightbulb className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className={`font-semibold text-[#18181B] ${largeText ? 'text-[1.0625rem]' : 'text-[0.96875rem]'}`}>
                Fresh ideas are one tap away
              </h3>
              <p className={`text-zinc-600 leading-relaxed max-w-[340px] mx-auto ${largeText ? 'text-[0.9375rem]' : 'text-[0.84375rem]'}`}>
                Tap Refresh and {assistantName} will look at your goals and connected apps to suggest concrete ways to help.
              </p>
            </div>
            <button
              type="button"
              disabled={ideasLoading}
              onClick={() => void onRefreshIdeas()}
              className="min-h-[44px] px-5 rounded-xl bg-[#18181B] hover:bg-[#1D6F52] disabled:opacity-50 text-white text-[0.875rem] font-semibold inline-flex items-center gap-1.5 transition"
            >
              <RefreshCw className={`w-4 h-4 ${ideasLoading ? 'animate-spin' : ''}`} />
              <span>Get fresh ideas</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
