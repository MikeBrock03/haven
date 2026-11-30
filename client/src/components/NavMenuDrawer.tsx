import React from 'react';
import {
  X,
  MessageCircle,
  Sparkles,
  BookOpen,
  LayoutGrid,
  KeyRound,
  ShieldCheck,
  Lock,
  ChevronRight,
  Type,
  MessageSquarePlus,
} from 'lucide-react';
import type { UserProfile } from '../types';
import { HavenAvatar } from './HavenAvatar';

export type NavDestination =
  | 'chat'
  | 'personalize'
  | 'memory'
  | 'apps'
  | 'saved'
  | 'privacy';

interface NavMenuDrawerProps {
  open: boolean;
  onClose: () => void;
  activeDestination: NavDestination;
  onNavigate: (dest: NavDestination) => void;
  profile: UserProfile;
  onToggleTextSize: (size: 'normal' | 'large') => void;
  memoryCount: number;
  connectedAppsCount: number;
  savedVaultCount: number;
  unreadChat: boolean;
  isWorking: boolean;
  onOpenFeedback?: () => void;
  unreadFeedbackCount?: number;
}

export const NavMenuDrawer: React.FC<NavMenuDrawerProps> = ({
  open,
  onClose,
  activeDestination,
  onNavigate,
  profile,
  onToggleTextSize,
  memoryCount,
  connectedAppsCount,
  savedVaultCount,
  unreadChat,
  isWorking,
  onOpenFeedback,
  unreadFeedbackCount = 0,
}) => {
  if (!open) return null;

  const isLarge = profile.textSize === 'large';
  const name = profile.assistantName || 'Haven';

  const items: Array<{
    id: NavDestination;
    label: string;
    subtitle: string;
    icon: React.ReactNode;
    badge?: string | number;
    highlightDot?: boolean;
  }> = [
    {
      id: 'chat',
      label: 'Messages',
      subtitle: `Chat with ${name}`,
      icon: <MessageCircle className="w-5 h-5" />,
      highlightDot: unreadChat && activeDestination !== 'chat',
    },
    {
      id: 'personalize',
      label: 'Name, Look & Text Size',
      subtitle: 'Customize look & text size',
      icon: <Sparkles className="w-5 h-5" />,
    },
    {
      id: 'memory',
      label: 'Things I Remember',
      subtitle: 'Your dates, plans & preferences',
      icon: <BookOpen className="w-5 h-5" />,
      badge: memoryCount > 0 ? memoryCount : undefined,
    },
    {
      id: 'apps',
      label: 'Connected Apps',
      subtitle: 'Calendar, email, bank & more',
      icon: <LayoutGrid className="w-5 h-5" />,
      badge: connectedAppsCount > 0 ? connectedAppsCount : undefined,
    },
    {
      id: 'saved',
      label: 'Saved Logins & Info',
      subtitle: 'Encrypted logins in your workspace',
      icon: <KeyRound className="w-5 h-5" />,
      badge: savedVaultCount > 0 ? savedVaultCount : undefined,
    },
    {
      id: 'privacy',
      label: 'Privacy & How It Works',
      subtitle: `How ${name} keeps you safe`,
      icon: <ShieldCheck className="w-5 h-5" />,
      badge: unreadFeedbackCount > 0 ? unreadFeedbackCount : undefined,
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-start bg-[#111213]/40 backdrop-blur-[4px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Main menu"
    >
      <aside className="animate-sheet-left w-[88vw] max-w-[356px] bg-[#FAF9F6] h-full shadow-[16px_0_60px_rgba(0,0,0,0.22)] border-r border-black/[0.06] flex flex-col pt-[env(safe-area-inset-top)]">
        {/* Top Greeting Header */}
        <div className="px-4 pt-5 pb-4 border-b border-black/[0.06] flex items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <HavenAvatar
              size="md"
              styleVariant={profile.avatarStyle}
              mood={isWorking ? 'thinking' : 'idle'}
            />
            <div className="min-w-0 flex-1">
              <div className={`font-semibold text-[#18181B] leading-snug ${isLarge ? 'text-[18px]' : 'text-[16px]'}`}>
                {profile.userName ? `Hi, ${profile.userName}` : name}
              </div>
              <div className={`text-zinc-500 leading-snug ${isLarge ? 'text-[13.5px]' : 'text-[12.5px]'}`}>
                {profile.userName ? `Your assistant: ${name}` : 'Your personal assistant'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="h-11 w-11 rounded-full bg-black/[0.06] hover:bg-black/[0.11] text-zinc-700 flex items-center justify-center transition shrink-0"
            aria-label="Close menu"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Big Clear Navigation Rows */}
        <nav aria-label="App navigation" className="flex-1 overflow-y-auto px-3 py-3.5 space-y-1.5">
          {items.map((item) => {
            const isActive = activeDestination === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onNavigate(item.id);
                  onClose();
                }}
                className={`w-full min-h-[58px] px-3 py-2.5 rounded-[20px] flex items-center gap-3 text-left transition ${
                  isActive
                    ? 'bg-white text-[#18181B] shadow-[0_4px_16px_rgba(24,24,27,0.08)] border border-black/[0.06]'
                    : 'text-[#18181B] hover:bg-black/[0.04]'
                }`}
              >
                <div
                  className={`h-10 w-10 rounded-2xl flex items-center justify-center shrink-0 transition ${
                    isActive
                      ? 'bg-[#1D6F52] text-white'
                      : 'bg-[#EEEDE7] text-[#18181B]'
                  }`}
                >
                  {item.icon}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className={`font-semibold leading-snug ${isLarge ? 'text-[16.5px]' : 'text-[15px]'}`}>
                      {item.label}
                    </span>
                    {item.highlightDot && (
                      <span className="h-2.5 w-2.5 rounded-full bg-[#1D6F52] shrink-0" />
                    )}
                  </div>
                  <p className={`text-zinc-600 leading-snug mt-0.5 ${isLarge ? 'text-[14px]' : 'text-[13px]'}`}>
                    {item.subtitle}
                  </p>
                </div>

                {item.badge !== undefined ? (
                  <span className="px-2.5 py-0.5 rounded-full bg-[#EEF6F1] text-[#174A38] text-[13px] font-semibold tabular-nums shrink-0">
                    {item.badge}
                  </span>
                ) : (
                  <ChevronRight className="w-4 h-4 text-zinc-600 shrink-0" />
                )}
              </button>
            );
          })}

          {onOpenFeedback && (
            <div className="pt-2 mt-2 border-t border-black/[0.06]">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenFeedback();
                }}
                className="w-full min-h-[58px] px-3 py-2.5 rounded-[20px] flex items-center gap-3 text-left text-[#18181B] hover:bg-[#EEF6F1] transition"
              >
                <div className="h-10 w-10 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0">
                  <MessageSquarePlus className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className={`font-semibold leading-snug ${isLarge ? 'text-[16.5px]' : 'text-[15px]'}`}>
                    Send Feedback &amp; Ideas
                  </div>
                  <p className={`text-zinc-600 leading-snug mt-0.5 ${isLarge ? 'text-[14px]' : 'text-[13px]'}`}>
                    Report a bug or request a feature
                  </p>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-600 shrink-0" />
              </button>
            </div>
          )}
        </nav>

        {/* Quick Elderly-Friendly Text Size Toggle + Privacy Footer */}
        <div className="px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] border-t border-black/[0.06] space-y-3 shrink-0 bg-[#F4F3EE]/80">
          <div className="rounded-2xl bg-white border border-black/[0.08] p-3 space-y-2">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[#18181B]">
              <Type className="w-4 h-4 text-[#1D6F52]" />
              <span>Reading Text Size</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-full bg-[#F4F3EE]">
              <button
                type="button"
                onClick={() => onToggleTextSize('normal')}
                className={`min-h-[44px] rounded-full text-[14px] font-medium transition ${
                  profile.textSize === 'normal'
                    ? 'bg-white text-[#18181B] shadow-sm'
                    : 'text-zinc-700 hover:text-zinc-900'
                }`}
              >
                Aa Standard
              </button>
              <button
                type="button"
                onClick={() => onToggleTextSize('large')}
                className={`min-h-[44px] rounded-full text-[16px] font-semibold transition ${
                  profile.textSize === 'large'
                    ? 'bg-[#1D6F52] text-white shadow-sm'
                    : 'text-zinc-700 hover:text-zinc-900'
                }`}
              >
                AA Large
              </button>
            </div>
          </div>

          <div className="flex items-center justify-center gap-1.5 text-[13px] text-zinc-600 font-medium">
            <Lock className="w-3.5 h-3.5 text-[#1D6F52]" />
            <span>Encrypted &amp; isolated · Never sold or shared</span>
          </div>
        </div>
      </aside>
    </div>
  );
};
