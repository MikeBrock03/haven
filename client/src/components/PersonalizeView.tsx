import React, { useEffect, useRef, useState } from 'react';
import { Bell, Check, Loader2, MapPin, Type, X } from 'lucide-react';
import type { AvatarStyle, UserProfile } from '../types';
import { AVATAR_OPTIONS, HavenAvatar } from './HavenAvatar';

interface PersonalizeViewProps {
  profile: UserProfile;
  onSave: (patch: Partial<UserProfile>) => Promise<void>;
  onShareLocation?: () => Promise<{ ok: boolean; label?: string; error?: string }>;
  onClearLocation?: () => Promise<void>;
  notificationsEnabled?: boolean;
  onEnableNotifications?: () => Promise<void>;
  onSendTestNotification?: () => Promise<void>;
  mutedProactiveSenders?: string[];
  onUnmuteProactiveSender?: (target: string) => Promise<void>;
  onBackToChat: () => void;
}

const QUIET_HOUR_PRESETS: Array<{ label: string; start: number; end: number }> = [
  { label: '10 PM – 8 AM', start: 22, end: 8 },
  { label: '9 PM – 7 AM', start: 21, end: 7 },
  { label: '11 PM – 8 AM', start: 23, end: 8 },
  { label: 'Off', start: 0, end: 0 },
];

export const PersonalizeView: React.FC<PersonalizeViewProps> = ({
  profile,
  onSave,
  onShareLocation,
  onClearLocation,
  notificationsEnabled = false,
  onEnableNotifications,
  onSendTestNotification,
  mutedProactiveSenders = [],
  onUnmuteProactiveSender,
  onBackToChat,
}) => {
  const [userName, setUserName] = useState(profile.userName);
  const [assistantName, setAssistantName] = useState(profile.assistantName || 'Haven');
  const [avatarStyle, setAvatarStyle] = useState<AvatarStyle>(profile.avatarStyle || 'doorway');
  const [textSize, setTextSize] = useState<'normal' | 'large'>(profile.textSize || 'normal');
  const [homeLocation, setHomeLocation] = useState(profile.homeLocation || '');
  const [quietHoursStart, setQuietHoursStart] = useState(profile.quietHoursStart ?? 22);
  const [quietHoursEnd, setQuietHoursEnd] = useState(profile.quietHoursEnd ?? 8);
  const [locBusy, setLocBusy] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [unmutingSender, setUnmutingSender] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const prevProfileRef = useRef<UserProfile>(profile);
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const prev = prevProfileRef.current;
    // Sync each text field ONLY if the user hasn't locally edited it (so instant toggles never wipe unsaved typing!)
    setUserName((cur) => (cur === prev.userName ? profile.userName : cur));
    setAssistantName((cur) =>
      cur === (prev.assistantName || 'Haven') ? profile.assistantName || 'Haven' : cur
    );
    setHomeLocation((cur) =>
      cur === (prev.homeLocation || '') ? profile.homeLocation || '' : cur
    );
    setAvatarStyle(profile.avatarStyle || 'doorway');
    setTextSize(profile.textSize || 'normal');
    setQuietHoursStart(profile.quietHoursStart ?? 22);
    setQuietHoursEnd(profile.quietHoursEnd ?? 8);
    prevProfileRef.current = profile;
  }, [profile]);

  const isLarge = textSize === 'large';
  const displayAssistant = assistantName.trim() || 'Haven';
  const hasUnsavedNames =
    userName.trim() !== profile.userName ||
    displayAssistant !== (profile.assistantName || 'Haven') ||
    homeLocation.trim() !== (profile.homeLocation || '');

  const flashSaved = () => {
    if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
    setSavedNotice(true);
    savedTimerRef.current = window.setTimeout(() => {
      setSavedNotice(false);
      savedTimerRef.current = null;
    }, 2000);
  };

  const handleSelectAvatar = async (nextStyle: AvatarStyle) => {
    const prev = avatarStyle;
    setAvatarStyle(nextStyle);
    try {
      await onSave({ avatarStyle: nextStyle });
      flashSaved();
    } catch {
      setAvatarStyle(prev);
    }
  };

  const handleSelectTextSize = async (nextSize: 'normal' | 'large') => {
    const prev = textSize;
    setTextSize(nextSize);
    try {
      await onSave({ textSize: nextSize });
      flashSaved();
    } catch {
      setTextSize(prev);
    }
  };

  const handleSaveAll = async (returnToChat = false) => {
    setSaving(true);
    try {
      await onSave({
        userName: userName.trim(),
        assistantName: displayAssistant,
        avatarStyle,
        textSize,
        homeLocation: homeLocation.trim(),
        quietHoursStart,
        quietHoursEnd,
      });
      flashSaved();
      if (returnToChat) onBackToChat();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-white">
      <div className="flex-1 overflow-y-auto px-5 sm:px-7 py-4 pb-6 space-y-5">
        {savedNotice && (
          <div className="flex justify-end">
            <span className="animate-msg inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#EEF6F1] text-[#0F4D36] text-[13px] font-semibold">
              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Saved</span>
            </span>
          </div>
        )}

        {/* 6 Animated Avatar Styles (Pure visual icon + name, zero descriptions, zero motion preview button) */}
        <section className="space-y-3">
          <div>
            <h2 className={`font-display font-bold text-[#17171A] ${isLarge ? 'text-[22px]' : 'text-[20px]'}`}>
              {`${displayAssistant}’s look`}
            </h2>
            <p className={`text-zinc-600 mt-0.5 ${isLarge ? 'text-[15.5px]' : 'text-[14px]'}`}>
              Tap a character — your choice saves right away.
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {AVATAR_OPTIONS.map((opt) => {
              const selected = avatarStyle === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => void handleSelectAvatar(opt.id)}
                  className={`relative rounded-[22px] p-4 min-h-[112px] flex flex-col items-center justify-center text-center transition border-2 ${
                    selected
                      ? 'bg-[#EEF6F1] border-[#146C4B] shadow-[0_6px_20px_-8px_rgba(20,108,75,0.28)]'
                      : 'bg-[#F7F5F0] border-black/[0.05] hover:border-black/[0.16]'
                  }`}
                >
                  {selected && (
                    <span className="absolute top-2.5 right-2.5 h-6 w-6 rounded-full bg-[#146C4B] text-white flex items-center justify-center">
                      <Check className="w-3.5 h-3.5 stroke-[2.6]" />
                    </span>
                  )}
                  <HavenAvatar size="lg" styleVariant={opt.id} mood="idle" />
                  <div className={`font-semibold text-[#17171A] mt-2.5 ${isLarge ? 'text-[16px]' : 'text-[14.5px]'}`}>
                    {opt.name}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Reading Text Size */}
        <section className="rounded-[24px] bg-[#F7F5F0] border border-black/[0.06] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Type className="w-5 h-5 text-[#146C4B]" />
            <h3 className={`font-semibold text-[#17171A] ${isLarge ? 'text-[18px]' : 'text-[16px]'}`}>
              Reading text size
            </h3>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => void handleSelectTextSize('normal')}
              className={`rounded-2xl p-4 min-h-[80px] text-left border-2 transition ${
                textSize === 'normal'
                  ? 'bg-white border-[#146C4B] shadow-sm'
                  : 'bg-white/70 border-black/[0.06] hover:border-black/[0.16]'
              }`}
            >
              <div className="text-[16px] font-semibold text-[#17171A]">Aa Standard</div>
              <div className="text-[13px] text-zinc-600 mt-1">Everyday reading size</div>
            </button>

            <button
              type="button"
              onClick={() => void handleSelectTextSize('large')}
              className={`rounded-2xl p-4 min-h-[80px] text-left border-2 transition ${
                textSize === 'large'
                  ? 'bg-white border-[#146C4B] shadow-sm'
                  : 'bg-white/70 border-black/[0.06] hover:border-black/[0.16]'
              }`}
            >
              <div className="text-[20px] font-semibold text-[#17171A]">AA Large</div>
              <div className="text-[14px] text-zinc-700 mt-0.5">Bigger &amp; easier to read</div>
            </button>
          </div>
        </section>

        {/* Names Section */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSaveAll(false);
          }}
          className="rounded-[24px] bg-[#F7F5F0] border border-black/[0.06] p-5 space-y-4"
        >
          <div className="space-y-1.5">
            <label
              htmlFor="haven-user-name"
              className={`block font-semibold text-[#17171A] ${isLarge ? 'text-[17.5px]' : 'text-[15.5px]'}`}
            >
              What should I call you?
            </label>
            <input
              id="haven-user-name"
              type="text"
              value={userName}
              onChange={(e) => setUserName(e.target.value)}
              placeholder="e.g. Margaret, Michael, Mom"
              maxLength={40}
              className={`w-full px-4 py-3.5 rounded-2xl bg-white border border-black/[0.15] focus:border-[#146C4B] text-[#17171A] placeholder:text-zinc-500 outline-none transition ${
                isLarge ? 'text-[18px]' : 'text-[16px]'
              }`}
            />
          </div>

          <div className="space-y-1.5 pt-1">
            <label
              htmlFor="haven-assistant-name"
              className={`block font-semibold text-[#17171A] ${isLarge ? 'text-[17.5px]' : 'text-[15.5px]'}`}
            >
              Assistant’s name
            </label>
            <input
              id="haven-assistant-name"
              type="text"
              value={assistantName}
              onChange={(e) => setAssistantName(e.target.value)}
              placeholder="Haven"
              maxLength={32}
              className={`w-full px-4 py-3.5 rounded-2xl bg-white border border-black/[0.15] focus:border-[#146C4B] text-[#17171A] placeholder:text-zinc-500 outline-none transition ${
                isLarge ? 'text-[18px]' : 'text-[16px]'
              }`}
            />
          </div>
        </form>

        {/* Location & Timezone Section (Encrypted in Private Workspace) */}
        <section className="rounded-[24px] bg-[#F7F5F0] border border-black/[0.06] p-5 space-y-3.5">
          <div className="flex items-center gap-2">
            <MapPin className="w-5 h-5 text-[#146C4B]" />
            <h3 className={`font-semibold text-[#17171A] ${isLarge ? 'text-[18px]' : 'text-[16px]'}`}>
              Location &amp; Timezone
            </h3>
          </div>
          <p className={`text-zinc-600 leading-snug ${isLarge ? 'text-[15px]' : 'text-[13.5px]'}`}>
            Helps {displayAssistant} give exact calendar times, local weather, and real travel times for when to leave. Everything stays encrypted in your private workspace.
          </p>

          <div className="rounded-2xl bg-white border border-black/[0.07] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-[13.5px]">
              <span className="text-zinc-600">Timezone</span>
              <span className="font-semibold text-[#17171A] text-right">
                {(() => {
                  const tz = profile.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Los_Angeles';
                  try {
                    const longName =
                      new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'long' })
                        .formatToParts(new Date())
                        .find((p) => p.type === 'timeZoneName')?.value || tz;
                    const shortName =
                      new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' })
                        .formatToParts(new Date())
                        .find((p) => p.type === 'timeZoneName')?.value || '';
                    return shortName && !longName.includes(shortName) ? `${longName} (${shortName})` : longName;
                  } catch {
                    return tz;
                  }
                })()}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-[13.5px]">
              <span className="text-zinc-600">Current area</span>
              <span className="font-semibold text-[#146C4B] text-right">
                {profile.currentLocation?.label || 'Not shared yet'}
              </span>
            </div>
            {profile.currentLocation && profile.homeLocation?.trim() && (
              <p className="text-[12px] text-zinc-500">
                Using your live current area over your saved home neighborhood.
              </p>
            )}

            {onShareLocation && (
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={locBusy}
                  onClick={async () => {
                    setLocBusy(true);
                    try {
                      await onShareLocation();
                    } finally {
                      setLocBusy(false);
                    }
                  }}
                  className="flex-1 min-h-[44px] px-4 rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:opacity-60 text-white text-[14px] font-semibold flex items-center justify-center gap-2 transition"
                >
                  {locBusy ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Checking location…</span>
                    </>
                  ) : (
                    <>
                      <MapPin className="w-4 h-4" />
                      <span>{profile.currentLocation ? 'Update current location' : 'Share current location'}</span>
                    </>
                  )}
                </button>
                {profile.currentLocation && onClearLocation && (
                  <button
                    type="button"
                    disabled={locBusy}
                    onClick={async () => {
                      setLocBusy(true);
                      try {
                        await onClearLocation();
                      } finally {
                        setLocBusy(false);
                      }
                    }}
                    className="min-h-[44px] px-4 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 text-[13.5px] font-semibold transition"
                  >
                    Clear
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="space-y-1.5 pt-1">
            <label
              htmlFor="haven-home-location"
              className={`block font-semibold text-[#17171A] ${isLarge ? 'text-[16.5px]' : 'text-[14.5px]'}`}
            >
              Or enter your home neighborhood / city (optional)
            </label>
            <input
              id="haven-home-location"
              type="text"
              value={homeLocation}
              onChange={(e) => setHomeLocation(e.target.value)}
              placeholder="e.g. Mission District, San Francisco, CA"
              maxLength={120}
              className={`w-full px-4 py-3 rounded-2xl bg-white border border-black/[0.15] focus:border-[#146C4B] text-[#17171A] placeholder:text-zinc-500 outline-none transition ${
                isLarge ? 'text-[17px]' : 'text-[15.5px]'
              }`}
            />
          </div>
        </section>

        {/* Quiet Hours & Phone Push Alerts (proactive intelligence is always-on automatically!) */}
        <section className="rounded-[24px] bg-[#F7F5F0] border border-black/[0.06] p-5 space-y-3.5">
          <div className="flex items-center gap-2">
            <Bell className="w-5 h-5 text-[#146C4B]" />
            <h3 className={`font-semibold text-[#17171A] ${isLarge ? 'text-[18px]' : 'text-[16px]'}`}>
              Quiet Hours &amp; Phone Alerts
            </h3>
          </div>
          <p className={`text-zinc-600 leading-snug ${isLarge ? 'text-[15px]' : 'text-[13.5px]'}`}>
            {displayAssistant} quietly watches your calendar, important human emails, reminders, and active tasks — reaching out only for things that matter, with quick options to act or ignore.
          </p>

          {mutedProactiveSenders.length > 0 && (
            <div className="rounded-2xl bg-white border border-black/[0.07] p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[13.5px]">
                <span className="font-semibold text-[#17171A]">Muted from alerts</span>
                <span className="text-zinc-600 text-[12.5px]">Won’t trigger proactive messages</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {mutedProactiveSenders.map((sender) => (
                  <span
                    key={sender}
                    className="inline-flex items-center gap-1.5 pl-3 pr-2 py-1 min-h-[34px] rounded-full bg-[#F5F4F0] text-[#17171A] text-[13px] font-medium"
                  >
                    <span>{sender}</span>
                    {onUnmuteProactiveSender && (
                      <button
                        type="button"
                        disabled={unmutingSender === sender}
                        onClick={async () => {
                          setUnmutingSender(sender);
                          try {
                            await onUnmuteProactiveSender(sender);
                          } finally {
                            setUnmutingSender((cur) => (cur === sender ? null : cur));
                          }
                        }}
                        aria-label={`Unmute ${sender}`}
                        className="h-6 w-6 rounded-full hover:bg-black/[0.08] inline-flex items-center justify-center text-zinc-500 hover:text-zinc-900 transition disabled:opacity-40"
                      >
                        {unmutingSender === sender ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <X className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-2xl bg-white border border-black/[0.07] p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2 text-[13.5px]">
              <span className="font-semibold text-[#17171A]">Quiet hours</span>
              <span className="text-zinc-600 text-[12.5px]">Reminders &amp; imminent flights still come through</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUIET_HOUR_PRESETS.map((preset) => {
                const active = quietHoursStart === preset.start && quietHoursEnd === preset.end;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={async () => {
                      const prevStart = quietHoursStart;
                      const prevEnd = quietHoursEnd;
                      setQuietHoursStart(preset.start);
                      setQuietHoursEnd(preset.end);
                      try {
                        await onSave({ quietHoursStart: preset.start, quietHoursEnd: preset.end });
                        flashSaved();
                      } catch {
                        setQuietHoursStart(prevStart);
                        setQuietHoursEnd(prevEnd);
                      }
                    }}
                    className={`min-h-[44px] px-3.5 rounded-full text-[13px] font-semibold transition ${
                      active
                        ? 'bg-[#17171A] text-white'
                        : 'bg-[#F5F4F0] text-zinc-700 hover:bg-[#EAE8E0]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {onEnableNotifications && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {notificationsEnabled ? (
                <>
                  <span className="min-h-[44px] px-4 rounded-full bg-[#EEF6F1] text-[#174A38] text-[13.5px] font-semibold inline-flex items-center gap-1.5">
                    <Check className="w-4 h-4 stroke-[2.5]" />
                    <span>Phone alerts are on</span>
                  </span>
                  {onSendTestNotification && (
                    <button
                      type="button"
                      disabled={pushBusy}
                      onClick={async () => {
                        setPushBusy(true);
                        try {
                          await onSendTestNotification();
                        } finally {
                          setPushBusy(false);
                        }
                      }}
                      className="min-h-[44px] px-4 rounded-full bg-white hover:bg-[#EEF6F1] border border-black/[0.12] text-[#17171A] text-[13.5px] font-semibold transition disabled:opacity-60"
                    >
                      {pushBusy ? 'Sending…' : 'Send test alert'}
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={async () => {
                    setPushBusy(true);
                    try {
                      await onEnableNotifications();
                    } finally {
                      setPushBusy(false);
                    }
                  }}
                  className="min-h-[44px] px-4 rounded-full bg-[#17171A] hover:bg-[#146C4B] text-white text-[13.5px] font-semibold inline-flex items-center gap-1.5 transition disabled:opacity-60"
                >
                  <Bell className="w-4 h-4 shrink-0" />
                  <span>{pushBusy ? 'Turning on…' : 'Turn on phone alerts'}</span>
                </button>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Always-Visible Sticky Bottom Done / Save Bar */}
      <div className="shrink-0 px-5 sm:px-7 py-3 pb-[max(0.85rem,env(safe-area-inset-bottom))] bg-white/95 backdrop-blur-md border-t border-black/[0.08]">
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSaveAll(true)}
          className={`w-full min-h-[52px] rounded-full font-semibold transition flex items-center justify-center gap-2 shadow-[0_8px_24px_-8px_rgba(23,23,26,0.28)] ${
            savedNotice && !hasUnsavedNames
              ? 'bg-[#146C4B] text-white'
              : 'bg-[#17171A] hover:bg-[#146C4B] text-white'
          } ${isLarge ? 'text-[18px]' : 'text-[16px]'}`}
        >
          {saving ? (
            <span>Saving…</span>
          ) : hasUnsavedNames ? (
            <span>Save Changes</span>
          ) : (
            <>
              <Check className="w-5 h-5 stroke-[2.5]" />
              <span>Done · Back to Messages</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};
