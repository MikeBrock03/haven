import React, { useEffect } from 'react';
import {
  X,
  MessageCircle,
  Target,
  Lightbulb,
  LayoutGrid,
  KeyRound,
  ShieldCheck,
  Lock,
  ChevronRight,
} from 'lucide-react';
import type { UserProfile } from '../types';
import { HavenAvatar } from './HavenAvatar';

export type NavDestination =
  | 'chat'
  | 'haven_settings'
  | 'goals'
  | 'ideas'
  | 'apps'
  | 'logins'
  | 'privacy';

interface NavMenuDrawerProps {
  open: boolean;
  onClose: () => void;
  activeDestination: NavDestination;
  onNavigate: (dest: NavDestination) => void;
  profile: UserProfile;
  memoryCount: number;
  connectedAppsCount: number;
  savedVaultCount: number;
  unreadChat: boolean;
  isWorking: boolean;
  unreadFeedbackCount?: number;
}

export const NavMenuDrawer: React.FC<NavMenuDrawerProps> = ({
  open,
  onClose,
  activeDestination,
  onNavigate,
  profile,
  memoryCount,
  connectedAppsCount,
  savedVaultCount,
  unreadChat,
  isWorking,
  unreadFeedbackCount = 0,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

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
    ownerFeedbackPill?: number;
  }> = [
    {
      id: 'chat',
      label: 'Messages',
      subtitle: `Chat with ${name}`,
      icon: <MessageCircle className="w-5 h-5" />,
      highlightDot: unreadChat && activeDestination !== 'chat',
    },
    {
      id: 'goals',
      label: 'Goals',
      subtitle: 'Your goals & start a new one',
      icon: <Target className="w-5 h-5" />,
      badge: memoryCount > 0 ? memoryCount : undefined,
    },
    {
      id: 'ideas',
      label: 'Ideas',
      subtitle: `Ways ${name} can help right now`,
      icon: <Lightbulb className="w-5 h-5" />,
    },
    {
      id: 'apps',
      label: 'Connected Apps',
      subtitle: 'Calendar, email & banks',
      icon: <LayoutGrid className="w-5 h-5" />,
      badge: connectedAppsCount > 0 ? connectedAppsCount : undefined,
    },
    {
      id: 'logins',
      label: 'Passwords & Logins',
      subtitle: 'Locked website logins',
      icon: <KeyRound className="w-5 h-5" />,
      badge: savedVaultCount > 0 ? savedVaultCount : undefined,
    },
    {
      id: 'privacy',
      label: 'Privacy & Account',
      subtitle: 'Safety, backups & sign out',
      icon: <ShieldCheck className="w-5 h-5" />,
      ownerFeedbackPill: unreadFeedbackCount > 0 ? unreadFeedbackCount : undefined,
    },
  ];

  const isHavenSettingsActive = activeDestination === 'haven_settings';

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
        {/* Top Tappable Haven Settings & History Card + Close */}
        <div className="px-3.5 pt-4 pb-3.5 border-b border-black/[0.06] flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              onNavigate('haven_settings');
              onClose();
            }}
            className={`flex-1 min-w-0 min-h-[60px] px-3 py-2 rounded-[20px] flex items-center gap-3 text-left transition ${
              isHavenSettingsActive
                ? 'bg-white shadow-[0_4px_16px_rgba(24,24,27,0.08)] border border-black/[0.08]'
                : 'bg-white/80 hover:bg-white border border-black/[0.06]'
            }`}
            aria-label={`Open ${name} settings, history and how I think`}
          >
            <HavenAvatar
              size="md"
              styleVariant={profile.avatarStyle}
              mood={isWorking ? 'thinking' : 'idle'}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className={`font-semibold text-[#18181B] leading-snug truncate ${isLarge ? 'text-[18px]' : 'text-[16px]'}`}>
                  {name}
                </span>
                <span className="h-2 w-2 rounded-full bg-[#1D6F52] shrink-0" />
              </div>
              <div className={`text-zinc-600 leading-snug mt-0.5 ${isLarge ? 'text-[13.5px]' : 'text-[12.5px]'}`}>
                Settings, history &amp; how I think
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" />
          </button>

          <button
            type="button"
            onClick={onClose}
            className="h-11 w-11 rounded-full bg-black/[0.06] hover:bg-black/[0.11] text-zinc-700 flex items-center justify-center transition shrink-0"
            aria-label="Close menu"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Clean, Zero-Redundancy Navigation Rows */}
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
                className={`w-full min-h-[60px] px-3 py-2.5 rounded-[20px] flex items-center gap-3 text-left transition ${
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
                    <span className={`font-semibold leading-snug ${isLarge ? 'text-[17px]' : 'text-[15px]'}`}>
                      {item.label}
                    </span>
                    {item.highlightDot && (
                      <span className="h-2.5 w-2.5 rounded-full bg-[#1D6F52] shrink-0" />
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                    <p className={`text-zinc-600 leading-snug ${isLarge ? 'text-[14.5px]' : 'text-[13px]'}`}>
                      {item.subtitle}
                    </p>
                    {item.ownerFeedbackPill && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#EEF6F1] text-[#146C4B] text-[11.5px] font-semibold">
                        {item.ownerFeedbackPill} new feedback
                      </span>
                    )}
                  </div>
                </div>

                {item.badge !== undefined ? (
                  <span className="px-2.5 py-0.5 rounded-full bg-[#EEF6F1] text-[#174A38] text-[13px] font-semibold tabular-nums shrink-0">
                    {item.badge}
                  </span>
                ) : (
                  <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Slim Privacy Footer */}
        <div className="px-4 py-3.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] border-t border-black/[0.06] shrink-0 bg-[#F4F3EE]/80 space-y-1">
          {profile.userName && (
            <div className={`text-center font-medium text-[#18181B] ${isLarge ? 'text-[14.5px]' : 'text-[13px]'}`}>
              Hi, {profile.userName}
            </div>
          )}
          <div className={`flex items-center justify-center gap-1.5 text-zinc-600 font-medium ${isLarge ? 'text-[14px]' : 'text-[12.5px]'}`}>
            <Lock className="w-3.5 h-3.5 text-[#1D6F52] shrink-0" />
            <span>Private &amp; encrypted · Only yours</span>
          </div>
        </div>
      </aside>
    </div>
  );
};
