import React from 'react';
import type { AvatarStyle } from '../types';

interface EditorialBackdropProps {
  step: number;
  avatarStyle: AvatarStyle;
}

const SUBTLE_WASH: Record<AvatarStyle, { a: string; b: string }> = {
  doorway: { a: 'rgba(20, 108, 75, 0.085)', b: 'rgba(217, 150, 72, 0.075)' },
  pebble: { a: 'rgba(38, 124, 93, 0.10)', b: 'rgba(101, 184, 145, 0.08)' },
  owl: { a: 'rgba(180, 118, 56, 0.11)', b: 'rgba(87, 83, 78, 0.07)' },
  sprout: { a: 'rgba(29, 111, 82, 0.10)', b: 'rgba(134, 212, 138, 0.08)' },
  sunbeam: { a: 'rgba(245, 158, 11, 0.12)', b: 'rgba(253, 212, 110, 0.09)' },
  cloud: { a: 'rgba(59, 130, 246, 0.10)', b: 'rgba(147, 197, 253, 0.09)' },
};

/**
 * Quiet, museum-grade warm porcelain canvas with whisper-soft slow-drifting ambient light.
 * Zero loud photography, zero clip-art SVGs — puts 100% focus on the product and typography.
 */
export const EditorialBackdrop: React.FC<EditorialBackdropProps> = ({ step, avatarStyle }) => {
  const activeMood: AvatarStyle = step >= 3 ? avatarStyle : 'doorway';
  const wash = SUBTLE_WASH[activeMood] || SUBTLE_WASH.doorway;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#F7F5F0]"
    >
      {/* Whisper-soft top-left & bottom-right sunlit gallery wash */}
      <div
        className="aurora-orb-a absolute -top-36 -left-24 h-[520px] w-[580px] rounded-full blur-[110px] transition-all duration-1000"
        style={{ background: `radial-gradient(circle, ${wash.a} 0%, transparent 72%)` }}
      />
      <div
        className="aurora-orb-b absolute -bottom-44 -right-24 h-[540px] w-[600px] rounded-full blur-[120px] transition-all duration-1000"
        style={{ background: `radial-gradient(circle, ${wash.b} 0%, transparent 72%)` }}
      />
    </div>
  );
};
