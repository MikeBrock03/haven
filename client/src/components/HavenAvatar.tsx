import React from 'react';
import type { AvatarStyle } from '../types';

export interface AvatarOption {
  id: AvatarStyle;
  name: string;
}

export const AVATAR_OPTIONS: AvatarOption[] = [
  { id: 'doorway', name: 'Arch' },
  { id: 'pebble', name: 'Pebble' },
  { id: 'owl', name: 'Owl' },
  { id: 'sprout', name: 'Leaf' },
  { id: 'sunbeam', name: 'Sunbeam' },
  { id: 'cloud', name: 'Cloud' },
];

export const AVATAR_AURA: Record<AvatarStyle, string> = {
  doorway: 'radial-gradient(circle, rgba(20,108,75,0.26) 0%, rgba(217,119,6,0.12) 56%, transparent 78%)',
  pebble: 'radial-gradient(circle, rgba(38,124,93,0.32) 0%, rgba(101,184,145,0.14) 55%, transparent 78%)',
  owl: 'radial-gradient(circle, rgba(217,119,6,0.26) 0%, rgba(87,83,78,0.14) 56%, transparent 78%)',
  sprout: 'radial-gradient(circle, rgba(29,111,82,0.28) 0%, rgba(134,239,172,0.16) 56%, transparent 78%)',
  sunbeam: 'radial-gradient(circle, rgba(245,158,11,0.34) 0%, rgba(253,230,138,0.18) 55%, transparent 78%)',
  cloud: 'radial-gradient(circle, rgba(59,130,246,0.26) 0%, rgba(147,197,253,0.18) 56%, transparent 78%)',
};

interface HavenAvatarProps {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  pulse?: boolean;
  styleVariant?: AvatarStyle;
  mood?: 'idle' | 'thinking';
}

const SIZE_MAP = {
  xs: 'h-6 w-6',
  sm: 'h-7 w-7',
  md: 'h-10 w-10',
  lg: 'h-12 w-12',
  xl: 'h-16 w-16',
  '2xl': 'h-20 w-20',
};

/**
 * Artisanal, living Haven companion avatar with 6 warm, tasteful styles
 * and subtle expressive motion when thinking or working on a task.
 */
export const HavenAvatar: React.FC<HavenAvatarProps> = ({
  size = 'sm',
  pulse = false,
  styleVariant = 'doorway',
  mood = 'idle',
}) => {
  const isThinking = mood === 'thinking' || pulse;
  const uid = React.useId().replace(/:/g, '');

  return (
    <div className={`relative shrink-0 ${SIZE_MAP[size]}`}>
      {/* Soft thinking aura halo */}
      {isThinking && (
        <span
          aria-hidden="true"
          className="haven-halo pointer-events-none absolute -inset-1 rounded-full border-2 border-[#1D6F52]/55"
        />
      )}

      <div className={`h-full w-full ${isThinking ? 'haven-thinking' : 'haven-idle'}`}>
        {styleVariant === 'doorway' && (
          <svg
            viewBox="0 0 40 40"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="h-full w-full rounded-full shadow-[0_2px_10px_rgba(24,24,27,0.16)]"
            aria-hidden="true"
          >
            <defs>
              <radialGradient id={`arch-${uid}`} cx="30%" cy="24%" r="78%">
                <stop offset="0%" stopColor="#3B4842" />
                <stop offset="60%" stopColor="#1D2220" />
                <stop offset="100%" stopColor="#121413" />
              </radialGradient>
            </defs>
            <circle cx="20" cy="20" r="20" fill={`url(#arch-${uid})`} />
            <circle cx="20" cy="20" r="19.25" stroke="white" strokeOpacity="0.12" strokeWidth="1" />
            <path
              d="M14 27.5V19.6C14 16.2863 16.6863 13.6 20 13.6C23.3137 13.6 26 16.2863 26 19.6V27.5"
              stroke="#F6F4EF"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            <g className={isThinking ? 'haven-orbit' : ''}>
              <circle cx="20" cy="20.4" r="2.2" fill="#8CD2AF" />
            </g>
          </svg>
        )}

        {styleVariant === 'pebble' && (
          <svg
            viewBox="0 0 40 40"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="h-full w-full rounded-full shadow-[0_2px_10px_rgba(29,111,82,0.22)]"
            aria-hidden="true"
          >
            <defs>
              <radialGradient id={`peb-${uid}`} cx="32%" cy="24%" r="78%">
                <stop offset="0%" stopColor="#65B891" />
                <stop offset="55%" stopColor="#267C5D" />
                <stop offset="100%" stopColor="#154D39" />
              </radialGradient>
            </defs>
            <circle cx="20" cy="20" r="20" fill={`url(#peb-${uid})`} />
            <circle cx="20" cy="20" r="19.25" stroke="white" strokeOpacity="0.2" strokeWidth="1" />
            <g className={isThinking ? 'haven-look' : ''}>
              <circle cx="15.2" cy="18.2" r="2" fill="#FAF9F5" />
              <circle cx="24.8" cy="18.2" r="2" fill="#FAF9F5" />
              <path
                d="M16.2 23.6C17.4 25.2 22.6 25.2 23.8 23.6"
                stroke="#FAF9F5"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </g>
          </svg>
        )}

        {styleVariant === 'owl' && (
          <svg
            viewBox="0 0 40 40"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="h-full w-full rounded-full shadow-[0_2px_10px_rgba(45,42,38,0.18)]"
            aria-hidden="true"
          >
            <defs>
              <radialGradient id={`owl-${uid}`} cx="35%" cy="22%" r="80%">
                <stop offset="0%" stopColor="#57534E" />
                <stop offset="100%" stopColor="#292524" />
              </radialGradient>
            </defs>
            <circle cx="20" cy="20" r="20" fill={`url(#owl-${uid})`} />
            {/* Soft owl ear tufts */}
            <path d="M11 13L15.5 15.5L13 18.5Z" fill="#78716C" />
            <path d="M29 13L24.5 15.5L27 18.5Z" fill="#78716C" />
            {/* Cream eye spectacles */}
            <circle cx="15" cy="19.5" r="4.8" fill="#F5F4EE" />
            <circle cx="25" cy="19.5" r="4.8" fill="#F5F4EE" />
            <g className={isThinking ? 'haven-look' : ''}>
              <circle cx="15.3" cy="19.5" r="2.1" fill="#1C1917" />
              <circle cx="25.3" cy="19.5" r="2.1" fill="#1C1917" />
              <circle cx="16" cy="18.7" r="0.65" fill="white" />
              <circle cx="26" cy="18.7" r="0.65" fill="white" />
            </g>
            {/* Warm golden beak */}
            <path d="M20 22.5L17.6 25.3L20 27.2L22.4 25.3Z" fill="#E6A954" />
          </svg>
        )}

        {styleVariant === 'sprout' && (
          <svg
            viewBox="0 0 40 40"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="h-full w-full rounded-full shadow-[0_2px_10px_rgba(29,111,82,0.16)]"
            aria-hidden="true"
          >
            <defs>
              <radialGradient id={`spr-${uid}`} cx="35%" cy="20%" r="80%">
                <stop offset="0%" stopColor="#EFF7F2" />
                <stop offset="100%" stopColor="#D7EAE0" />
              </radialGradient>
            </defs>
            <circle cx="20" cy="20" r="20" fill={`url(#spr-${uid})`} />
            <circle cx="20" cy="20" r="19.25" stroke="#1D6F52" strokeOpacity="0.16" strokeWidth="1" />
            <g className={isThinking ? 'haven-sway' : ''}>
              <path d="M20 29V18" stroke="#1D6F52" strokeWidth="2.3" strokeLinecap="round" />
              <path
                d="M20 20C20 14.2 25 11.5 29.2 12.2C28.8 17.5 25.4 20.8 20 20Z"
                fill="#1D6F52"
              />
              <path
                d="M20 22.5C20 17.5 15.4 14.5 11.2 15.4C11.8 20.2 15 23.2 20 22.5Z"
                fill="#489C7B"
              />
            </g>
          </svg>
        )}

        {styleVariant === 'sunbeam' && (
          <svg
            viewBox="0 0 40 40"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="h-full w-full rounded-full shadow-[0_2px_10px_rgba(217,119,6,0.2)]"
            aria-hidden="true"
          >
            <defs>
              <radialGradient id={`sun-${uid}`} cx="30%" cy="22%" r="80%">
                <stop offset="0%" stopColor="#FDE68A" />
                <stop offset="55%" stopColor="#F59E0B" />
                <stop offset="100%" stopColor="#D97706" />
              </radialGradient>
            </defs>
            <circle cx="20" cy="20" r="20" fill={`url(#sun-${uid})`} />
            <g className={isThinking ? 'haven-spin-slow' : ''} stroke="#FFFBEB" strokeWidth="2" strokeLinecap="round" strokeOpacity="0.88">
              <line x1="20" y1="6.5" x2="20" y2="9.5" />
              <line x1="20" y1="30.5" x2="20" y2="33.5" />
              <line x1="6.5" y1="20" x2="9.5" y2="20" />
              <line x1="30.5" y1="20" x2="33.5" y2="20" />
              <line x1="10.4" y1="10.4" x2="12.6" y2="12.6" />
              <line x1="27.4" y1="27.4" x2="29.6" y2="29.6" />
              <line x1="29.6" y1="10.4" x2="27.4" y2="12.6" />
              <line x1="12.6" y1="27.4" x2="10.4" y2="29.6" />
            </g>
            <circle cx="20" cy="20" r="6.8" fill="#FFFBEB" />
            <g className={isThinking ? 'haven-look' : ''}>
              <circle cx="17.8" cy="19.3" r="1.15" fill="#92400E" />
              <circle cx="22.2" cy="19.3" r="1.15" fill="#92400E" />
              <path d="M18 22.3C18.9 23.3 21.1 23.3 22 22.3" stroke="#92400E" strokeWidth="1.35" strokeLinecap="round" />
            </g>
          </svg>
        )}

        {styleVariant === 'cloud' && (
          <svg
            viewBox="0 0 40 40"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="h-full w-full rounded-full shadow-[0_2px_10px_rgba(71,85,105,0.18)]"
            aria-hidden="true"
          >
            <defs>
              <radialGradient id={`cld-${uid}`} cx="30%" cy="22%" r="80%">
                <stop offset="0%" stopColor="#93C5FD" />
                <stop offset="65%" stopColor="#60A5FA" />
                <stop offset="100%" stopColor="#3B82F6" />
              </radialGradient>
            </defs>
            <circle cx="20" cy="20" r="20" fill={`url(#cld-${uid})`} />
            <path
              d="M12.5 25.5H27.2C29.4 25.5 31 23.9 31 21.8C31 19.8 29.5 18.2 27.6 18.1C27 14.6 24 12 20.3 12C16.9 12 14.1 14.3 13.3 17.5C10.9 17.8 9 19.8 9 22.2C9 24.1 10.6 25.5 12.5 25.5Z"
              fill="#FFFFFF"
              fillOpacity="0.96"
            />
            <g className={isThinking ? 'haven-look' : ''}>
              <circle cx="17.2" cy="20.4" r="1.25" fill="#1E3A8A" />
              <circle cx="22.8" cy="20.4" r="1.25" fill="#1E3A8A" />
              <path d="M18.3 22.8C19.2 23.6 20.8 23.6 21.7 22.8" stroke="#1E3A8A" strokeWidth="1.3" strokeLinecap="round" />
            </g>
          </svg>
        )}
      </div>

      {isThinking && (
        <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-[#1D6F52] ring-2 ring-white animate-pulse" />
      )}
    </div>
  );
};
