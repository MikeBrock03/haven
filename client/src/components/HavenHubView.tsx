import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Globe,
  HardDriveDownload,
  Heart,
  Landmark,
  LayoutGrid,
  Loader2,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  Pencil,
  RotateCcw,
  SearchCheck,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type {
  ActivityIcon,
  ActivityItem,
  ActivityStatus,
  AvatarStyle,
  BrainSnapshot,
  ChatMessage,
  CustomBehaviorRule,
  GoalArea,
  GuideSection,
  HavenIdea,
  IntegrationReadiness,
  MemoryCategory,
  MemoryItem,
  UserProfile,
} from '../types';
import { AVATAR_OPTIONS, HavenAvatar } from './HavenAvatar';
import { MemoryView } from './MemoryView';

export type HavenHubTab = 'settings' | 'history' | 'goals' | 'mind';

interface HavenHubViewProps {
  activeTab: HavenHubTab;
  onSelectTab: (tab: HavenHubTab) => void;
  profile: UserProfile;
  isWorking: boolean;
  unreadChat?: boolean;
  onBackToChat: () => void;
  onSaveProfile: (patch: Partial<UserProfile>) => Promise<void>;
  onShareLocation?: () => Promise<{ ok: boolean; label?: string; error?: string }>;
  onClearLocation?: () => Promise<void>;
  notificationsEnabled: boolean;
  onEnableNotifications: () => Promise<void>;
  onSendTestNotification: () => Promise<void>;
  mutedProactiveSenders: string[];
  onUnmuteProactiveSender: (target: string) => Promise<boolean>;
  integrations: IntegrationReadiness;
  // History props
  activity: ActivityItem[];
  messages: ChatMessage[];
  onJumpToMessage?: (messageId: string) => void;
  // Memory, Goals & Ideas props
  memory: MemoryItem[];
  ideas?: HavenIdea[];
  ideasLoading?: boolean;
  ideasError?: string | null;
  ideasInvalidationSeq?: number;
  brain: BrainSnapshot | null;
  focusMemoryId?: string | null;
  onClearFocusMemory?: () => void;
  onAddMemory: (input: {
    category: MemoryCategory;
    title: string;
    detail: string;
    goalArea?: GoalArea;
    subject?: string;
    relevantDate?: string;
  }) => Promise<void>;
  onUpdateMemory: (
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
  onDeleteMemory: (id: string) => Promise<void>;
  onLoadIdeas?: () => Promise<void>;
  onRefreshIdeas?: () => Promise<void>;
  onDismissIdea?: (id: string) => Promise<void>;
  onRunIdea?: (idea: HavenIdea) => Promise<void>;
  onStartChatWithPrompt?: (promptText: string) => void;
  onSendChatPrompt?: (promptText: string) => void;
  onDeleteCustomRule?: (id: string) => Promise<void>;
  onResetCustomRules?: (section: GuideSection | 'all') => Promise<void>;
  onSweepBrain?: () => Promise<{ deleted: number; updated: number; linked: number; merged: number }>;
  onOpenBrainInspector?: (initialPath?: string) => void;
}

const QUIET_HOUR_PRESETS: Array<{ label: string; start: number; end: number }> = [
  { label: '10 PM – 8 AM', start: 22, end: 8 },
  { label: '9 PM – 7 AM', start: 21, end: 7 },
  { label: '11 PM – 8 AM', start: 23, end: 8 },
  { label: 'Off', start: 0, end: 0 },
];

const CLIENT_UNICODE_HSPACE_RE = /[\u00A0\u202F\u2007\u2009\u200A]/g;
const CLIENT_SEALED_RE = /\[(?:SEALED|REDACTED)[^\[\]\n]{0,120}\]/gi;
const CLIENT_PREP_QUAL =
  "(?:[ \\t]{1,3}(?:for|on|to|at|of)(?:[ \\t]{1,3}(?!(?:is|are|was|were)\\b)[A-Za-z0-9][A-Za-z0-9'&._-]{0,23}){1,4})?";
const CLIENT_BENIGN_PROSE =
  "(?:saved|stored|safe|kept|locked|located|written|backed[ \\t]+up|missing|forgotten|required|updated|changed|cleared|deleted|removed|active|enabled|disabled|set|ready|created|copied|confirmed|verified|encrypted|private|protected|needed|valid|invalid|wrong|incorrect|expired|configured|never|don't|do|keep|please|remember|use|make|check|change|update|reset|enter|type|it|it's|this|that|you|your|we|i|not|no|none|in|on|at|to|for|with|from|will|can|should|must)";
const CLIENT_SOFT_ASSIGN_OP = `(?:is(?:[ \\t]{0,2}[:=]|(?=[ \\t]{1,4}(?!\\s|${CLIENT_BENIGN_PROSE}(?=$|[\\s.,;?—–)\\]}<>]))))|[:=]|(?:[—–]|(?<=[ \\t])-(?=[ \\t]))(?=[ \\t]{0,4}(?!\\s|${CLIENT_BENIGN_PROSE}(?=$|[\\s.,;?—–)\\]}<>]))))`;
const CLIENT_NUM_ASSIGN_OP = '(?:is(?:[ \\t]{0,2}[:=]|(?=[ \\t]))|[:=]|[—–]|(?<=[ \\t])-(?=[ \\t]))';
const CLIENT_SECRET_KEY_CORE =
  '(?:password|passcode|passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|login)[ \\t_-]{1,3}code|otp|routing(?:[ \\t_-]{0,3}(?:number|#|no\\.?))?|account[ \\t_-]{0,3}(?:number|#|no\\.?)|card[ \\t_-]{0,3}(?:number|#|no\\.?)|ssn|social[ \\t_-]{1,3}security(?:[ \\t_-]{1,3}number)?|api[ \\t_-]{0,3}key|secret(?:[ \\t_-]{0,3}key)?|(?:access|refresh|auth|id)[ \\t_-]{0,3}token|bearer)';
const CLIENT_INNER_WRAPPED_SECRET_RE = new RegExp(
  `(^|[^A-Za-z0-9])(${CLIENT_SECRET_KEY_CORE}${CLIENT_PREP_QUAL}[ \\t]{0,4}${CLIENT_SOFT_ASSIGN_OP}[ \\t]{0,4})(\\S[\\s\\S]*)$`,
  'i'
);
const CLIENT_INNER_WRAPPED_NUMERIC_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:(?:account|routing|card)(?:[ \\t_-]{0,3}(?:#|no\\.?|number)${CLIENT_PREP_QUAL}[ \\t]{0,3}${CLIENT_NUM_ASSIGN_OP}?[ \\t]{0,3}|${CLIENT_PREP_QUAL}[ \\t]{0,3}${CLIENT_NUM_ASSIGN_OP}[ \\t]{0,3}|[ \\t]{1,3})|(?:ssn|social[ \\t_-]{1,3}security(?:[ \\t_-]{1,3}number)?|passcode|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login)[ \\t_-]{1,3}code|otp)${CLIENT_PREP_QUAL}(?:[ \\t]{0,3}(?:${CLIENT_NUM_ASSIGN_OP}|#)[ \\t]{0,3}|[ \\t]{1,3})))((?:[A-Z]{1,3}-)?[•\\d][•\\d \\t\\u00A0\\u202F\\u2011\\u2212–—.-]{1,32}[•\\d][\\s\\S]*)$`,
  'i'
);
const CLIENT_INNER_WRAPPED_OTP_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:(?:(?:verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login|security)[ \\t_-]{1,3}code|otp)${CLIENT_PREP_QUAL}(?:[ \\t]{0,3}(?:${CLIENT_NUM_ASSIGN_OP}|#)[ \\t]{0,3}|[ \\t]{1,3})|(?:account|routing)(?:[ \\t_-]{0,3}(?:#|no\\.?|number)${CLIENT_PREP_QUAL}[ \\t]{0,3}${CLIENT_NUM_ASSIGN_OP}?[ \\t]{0,3}|${CLIENT_PREP_QUAL}[ \\t]{0,3}${CLIENT_NUM_ASSIGN_OP}[ \\t]{0,3})))((?=[A-Za-z0-9-]{0,19}\\d)[A-Za-z0-9][A-Za-z0-9-]{3,19}[\\s\\S]*)$`,
  'i'
);
const CLIENT_WRAPPED_SPAN_REGEXES: RegExp[] = [
  /(\*\*\*)((?:(?!\*\*\*)[^\n]){3,160})\*\*\*/g,
  /(\*)((?:\*\*(?:(?!\*\*)[^\n]){1,60}\*\*|[^*\n]){3,160})(?<!\*)\*(?!\*)/g,
  /(\*\*)((?:(?!\*\*)[^\n]){3,160})\*\*/g,
  /(_)((?:__(?:(?!__)[^\n]){1,60}__|[^_\n]){3,160})(?<!_)_(?!_)/g,
  /(__)((?:(?!__)[^\n]){3,160})__/g,
  /(`)([^`\n]{3,160})`/g,
  /(")([^"\n]{3,160})"/g,
  /(“)([^”\n]{3,160})”/g,
  /(‘)([^’\n]{3,160})’/g,
];
const CLIENT_SINGLE_QUOTED_SPAN_RE =
  /(^|[^A-Za-z0-9])'((?:[^'\n]|(?<=[A-Za-z])'(?=[A-Za-z])){3,160})'(?=$|[^A-Za-z0-9])/g;

function buildClientMarkdownShadow(
  text: string,
  stripUnderscores = true
): { stripped: string; origIdx: number[] } {
  let stripped = '';
  const origIdx: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '*' || ch === '`' || (stripUnderscores && ch === '_')) continue;
    stripped += ch;
    origIdx.push(i);
  }
  return { stripped, origIdx };
}

function extendClientSpanIfMarkdownWrapped(text: string, start: number, end: number): { start: number; end: number } {
  const before = text.slice(Math.max(0, start - 3), start);
  const delims = ['***', '**', '__', '*', '_', '`'];
  for (const delim of delims) {
    if (!before.endsWith(delim)) continue;
    const openStart = start - delim.length;
    const lineBreak = text.indexOf('\n', end);
    const searchLimit = Math.min(text.length, start + 160, lineBreak >= 0 ? lineBreak : text.length);
    let pos = end;
    let closeIdx = -1;
    while (pos < searchLimit) {
      const hit = text.indexOf(delim, pos);
      if (hit < 0 || hit + delim.length > searchLimit) break;
      if (delim.length === 1 && (delim === '*' || delim === '_') && text[hit + 1] === delim) {
        pos = hit + 2;
        continue;
      }
      closeIdx = hit;
      break;
    }
    if (closeIdx >= end) {
      return { start: openStart, end: closeIdx + delim.length };
    }
  }
  return { start, end };
}

function scrubClientWrappedSecretSpans(text: string): string {
  let out = text;
  const scrubInner = (full: string, lead: string, inner: string): string => {
    const matchStart = (target: string): number => {
      for (const re of [CLIENT_INNER_WRAPPED_SECRET_RE, CLIENT_INNER_WRAPPED_NUMERIC_RE, CLIENT_INNER_WRAPPED_OTP_RE]) {
        const m = re.exec(target);
        if (m) return m.index + m[1].length + m[2].length;
      }
      return -1;
    };
    const directIdx = matchStart(inner);
    if (directIdx >= 0) {
      return `${lead}${inner.slice(0, directIdx)}••••`;
    }
    for (const stripUnderscores of [false, true]) {
      if (stripUnderscores ? !/[*_`]/.test(inner) : !/[*`]/.test(inner)) continue;
      const { stripped, origIdx } = buildClientMarkdownShadow(inner, stripUnderscores);
      const shadowIdx = matchStart(stripped);
      if (shadowIdx >= 0) {
        const cutAt = shadowIdx > 0 ? origIdx[shadowIdx - 1] + 1 : 0;
        return `${lead}${inner.slice(0, cutAt)}••••`;
      }
    }
    return full;
  };
  for (const re of CLIENT_WRAPPED_SPAN_REGEXES) {
    out = out.replace(re, (full, _delim: string, inner: string) => scrubInner(full, '', inner));
  }
  out = out.replace(CLIENT_SINGLE_QUOTED_SPAN_RE, (full, lead: string, inner: string) => scrubInner(full, lead, inner));
  return out;
}

const CLIENT_ACCT_NUMERIC_ASSIGN_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:account|routing|card)[*_\`"'“”‘’\\]]{0,4}(?:[ \\t_-]{0,3}(?:#|no\\.?|number)[*_\`"'“”‘’\\]]{0,4}${CLIENT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${CLIENT_NUM_ASSIGN_OP})?|${CLIENT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${CLIENT_NUM_ASSIGN_OP})[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}[*_\`"'“”‘’\\]]{0,4})([•\\d][•\\d \\t\\u00A0\\u202F\\u2011\\u2212–—.*_\`-]{1,56}[•\\d])`,
  'gi'
);
const CLIENT_ACCT_ALNUM_ASSIGN_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:account|routing)[*_\`"'“”‘’\\]]{0,4}(?:[ \\t_-]{0,3}(?:#|no\\.?|number)[*_\`"'“”‘’\\]]{0,4}${CLIENT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${CLIENT_NUM_ASSIGN_OP})?|${CLIENT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${CLIENT_NUM_ASSIGN_OP})[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}[*_\`"'“”‘’\\]]{0,4})((?=[A-Za-z0-9-]{0,19}\\d)[A-Za-z0-9][A-Za-z0-9-]{4,19})(?=$|[^A-Za-z0-9-])`,
  'gi'
);
const CLIENT_BARE_ACCT_ALNUM_RE =
  /(^|[^A-Za-z0-9])((?:account|routing)[*_`"'“”‘’\]]{0,4}[ \t]{1,3}[*_`"'“”‘’\]]{0,4})((?=(?:[A-Za-z-]{0,18}\d){2})[A-Za-z0-9][A-Za-z0-9-]{4,19})(?=$|[^A-Za-z0-9-])/gi;
const CLIENT_CODE_NUMERIC_ASSIGN_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:ssn|social[ \\t_-]{1,3}security(?:[ \\t_-]{1,3}number)?|passcode|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login)[ \\t_-]{1,3}code|otp)[*_\`"'“”‘’\\]]{0,4}${CLIENT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${CLIENT_NUM_ASSIGN_OP}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}|[ \\t]{0,3}#[ \\t]{0,3}|[ \\t]{1,3})[*_\`"'“”‘’\\]]{0,4})((?:[A-Z]{1,3}-)?[•\\d][•\\d \\t\\u00A0\\u202F\\u2011\\u2212–—.*_\`-]{1,32}[•\\d])`,
  'gi'
);
const CLIENT_OTP_ALNUM_ASSIGN_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:(?:verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login|security)[ \\t_-]{1,3}code|otp)[*_\`"'“”‘’\\]]{0,4}${CLIENT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${CLIENT_NUM_ASSIGN_OP}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}|[ \\t]{0,3}#[ \\t]{0,3}|[ \\t]{1,3})[*_\`"'“”‘’\\]]{0,4})((?=[A-Za-z0-9-]{0,11}\\d)[A-Za-z0-9][A-Za-z0-9-]{3,11})(?=$|[^A-Za-z0-9-])`,
  'gi'
);
const CLIENT_BARE_ACCT_NUMERIC_RE =
  /(^|[^A-Za-z0-9])((?:account|routing|card)[*_`"'“”‘’\]]{0,4}[ \t]{1,3}[*_`"'“”‘’\]]{0,4})([•\d](?:[ \t\u00A0\u202F\u2011\u2212–—.*_`-]{0,4}[•\d]){4,18})(?=$|[^A-Za-z0-9])/gi;
const CLIENT_PHRASE_MULTIWORD_ASSIGN_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}phrase)[*_\`"'“”‘’\\]]{0,4}${CLIENT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${CLIENT_SOFT_ASSIGN_OP}(?:[*_\`"'“”‘’\\]]{1,4}[ \\t]{1,3}|[ \\t]{0,3}))((?!\\s|["'“‘\`*_])[^\\s\\r\\n.,;!?—–)\\]}<>][^\\r\\n.,;!?—–)\\]}<>]{1,119}(?=$|[\\r\\n.,;!?—–)\\]}<>]))`,
  'gi'
);
const CLIENT_MULTILINE_COLONLESS_PHRASE_RE = new RegExp(
  `(^|\\r?\\n)([ \\t]{0,32}(?:[-*•][ \\t]{1,3})?[*_\`"'“”‘’\\[]{0,4}(?:(?!(?:change|update|reset|forgot|forget|recover|renew|check|review|setup|rotate|enable|disable|talk|ask|call|visit|schedule|remind)\\b)[A-Za-z0-9'-]{1,20}[ \\t]{1,3}){0,2}(?:passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}phrase)${CLIENT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,4}(?:\\r?\\n[ \\t]{0,32}){1,2})((?!(?:show|hide|forgot|reset|change|update|enter|type|confirm|verify|sign|log|continue|submit|required|optional|next|back|cancel|remember|use|keep|create|choose|new|current|old|saved|stored|safe|kept|locked|missing|forgotten|written)\\b)[^\\r\\n.,;!?—–)\\]}<>]{2,120}(?=$|[\\r\\n.,;!?—–)\\]}<>]))`,
  'gi'
);
const CLIENT_MULTILINE_COLONLESS_SECRET_RE = new RegExp(
  `(^|\\r?\\n)([ \\t]{0,32}(?:[-*•][ \\t]{1,3})?[*_\`"'“”‘’\\[]{0,4}(?:(?!(?:change|update|reset|forgot|forget|recover|renew|check|review|setup|rotate|enable|disable|talk|ask|call|visit|schedule|remind)\\b)[A-Za-z0-9'-]{1,20}[ \\t]{1,3}){0,2}(?:password|passcode|passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|api[ \\t_-]{0,3}key|secret[ \\t_-]{0,3}key|(?:access|refresh|auth|id)[ \\t_-]{0,3}token)${CLIENT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,4}(?:\\r?\\n[ \\t]{0,32}){1,2})((?!(?:show|hide|forgot|reset|change|update|enter|type|confirm|verify|sign|log|continue|submit|required|optional|next|back|cancel|remember|use|keep|create|choose|new|current|old|your|my|the|a|an|is|was|will|must|should|cannot|can't)\\b)(?:(?:"[^"\\n]{1,120}"|'(?:[^'\\n]|(?<=[A-Za-z])'(?=[A-Za-z])){1,120}'|“[^”\\n]{1,120}”|‘[^’\\n]{1,120}’|\`[^\`\\n]{1,120}\`|\\*\\*\\*(?:(?!\\*\\*\\*)[^\\n]){1,120}\\*\\*\\*|\\*(?:\\*\\*(?:(?!\\*\\*)[^\\n]){1,60}\\*\\*|[^*\\n]){1,120}(?<!\\*)\\*(?!\\*)|\\*\\*(?:(?!\\*\\*)[^\\n]){1,120}\\*\\*|_(?:__(?:(?!__)[^\\n]){1,60}__|[^_\\n]){1,120}(?<!_)_(?!_)|__(?:(?!__)[^\\n]){1,120}__)(?:[^\\s]{0,32}[^\\s.,;!?—–:/\\)\\]}<>])?(?=$|[\\s.,;!?—–:/\\)\\]}<>]|[*_]{1,3}(?=$|[\\s.,;!?—–:/\\)\\]}<>]))|(?![*_\`#>]{1,12}(?:\\s|$))[^\\s]{0,255}[^\\s.,;!?—–}]))`,
  'gi'
);
const CLIENT_SECRET_ASSIGN_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:password|passcode|passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|login)[ \\t_-]{1,3}code|otp|routing[ \\t_-]{0,3}(?:number|#|no\\.?)|account[ \\t_-]{0,3}(?:number|#|no\\.?)|api[ \\t_-]{0,3}key|secret(?:[ \\t_-]{0,3}key)?|(?:access|refresh|auth|id)[ \\t_-]{0,3}token|bearer)[*_\`"'“”‘’\\]]{0,4}${CLIENT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${CLIENT_SOFT_ASSIGN_OP}(?:[*_\`"'“”‘’\\]]{1,4}[ \\t]{1,3}|[*_\\]]{1,3}(?=["'“‘\`_])|\`{1,2}(?=["'“‘*_])|["'”’](?=["'“‘\`*_])|[ \\t]{0,3}))((?:(?:"[^"\\n]{1,120}"|'(?:[^'\\n]|(?<=[A-Za-z])'(?=[A-Za-z])){1,120}'|“[^”\\n]{1,120}”|‘[^’\\n]{1,120}’|\`[^\`\\n]{1,120}\`|\\*\\*\\*(?:(?!\\*\\*\\*)[^\\n]){1,120}\\*\\*\\*|\\*(?:\\*\\*(?:(?!\\*\\*)[^\\n]){1,60}\\*\\*|[^*\\n]){1,120}(?<!\\*)\\*(?!\\*)|\\*\\*(?:(?!\\*\\*)[^\\n]){1,120}\\*\\*|_(?:__(?:(?!__)[^\\n]){1,60}__|[^_\\n]){1,120}(?<!_)_(?!_)|__(?:(?!__)[^\\n]){1,120}__)(?:[^\\s]{0,32}[^\\s.,;!?—–:/\\)\\]}<>])?(?=$|[\\s.,;!?—–:/\\)\\]}<>]|[*_]{1,3}(?=$|[\\s.,;!?—–:/\\)\\]}<>]))|(?![*_\`#>]{1,12}(?:\\s|$))[^\\s]{0,255}[^\\s.,;!?—–}]))`,
  'gi'
);
const CLIENT_TOKEN_RE =
  /(^|[^A-Za-z0-9])((?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|(?:sk|rk)_{1,3}(?:live|test)_{1,3}[A-Za-z0-9]{12,}|gsk_{1,3}[A-Za-z0-9_-]{12,}|ghp_{1,3}[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9._-]{16,}|access-(?:sandbox|development|production)-[A-Za-z0-9-]{12,}|(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|Bearer(?:[ \t]{0,2}[:=][ \t]{0,3}|[ \t]{1,4})[A-Za-z0-9._/+=-]{12,}))/gi;
const CLIENT_CARD_RE =
  /(^|[^A-Za-z0-9])(\d(?:[ \t\u00A0\u202F\u2011\u2212–—.*_`-]{0,4}\d){12,18})(?=$|[^A-Za-z0-9])/g;
const CLIENT_SSN_RE =
  /(^|[^A-Za-z0-9])(\d{3}[*_`]{0,3}[-. \t\u00A0\u202F\u2011\u2212–—]?[*_`]{0,3}\d{2}[*_`]{0,3}[-. \t\u00A0\u202F\u2011\u2212–—]?[*_`]{0,3}\d{4})(?=$|[^A-Za-z0-9])/g;
const CLIENT_EMAIL_RE =
  /(^|[^A-Za-z0-9._%+•-])([A-Za-z0-9._%+•-][A-Za-z0-9._%+•*_`-]{0,96}@(?:[A-Za-z0-9•*_`-]{1,63}\.){1,6}[*_`]{0,3}[A-Za-z](?:[*_`]{0,3}[A-Za-z]){1,23})(?![A-Za-z])/g;
const CLIENT_HONORIFIC_END_RE = /\b(?:Dr|Mr|Mrs|Ms|Prof|Rev|Sr|Jr|St|Ave|Blvd|No)\.$/i;

function scrubClientMarkdownSplitBeforeStrip(text: string): string {
  let out = text;
  const runShadow = (stripUnderscores: boolean) => {
    if (stripUnderscores ? !/[*_`]/.test(out) : !/[*`]/.test(out)) return;
    const { stripped, origIdx } = buildClientMarkdownShadow(out, stripUnderscores);
    const pending: Array<{ start: number; end: number; replacement: string }> = [];
    const structuredSpecs: Array<[RegExp, string]> = [
      [CLIENT_CARD_RE, '••••'],
      [CLIENT_SSN_RE, '••••'],
      [CLIENT_TOKEN_RE, '••••'],
      [CLIENT_EMAIL_RE, 'an email address'],
    ];
    for (const [re, replacement] of structuredSpecs) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(stripped)) !== null) {
        const core = m[2];
        if (!core || /^•+$/.test(core)) continue;
        const valStart = m.index + m[1].length;
        const valEnd = valStart + core.length;
        if (valStart < 0 || valEnd > origIdx.length) continue;
        pending.push({ start: origIdx[valStart], end: origIdx[valEnd - 1] + 1, replacement });
      }
    }
    for (const re of [
      CLIENT_ACCT_NUMERIC_ASSIGN_RE,
      CLIENT_ACCT_ALNUM_ASSIGN_RE,
      CLIENT_BARE_ACCT_ALNUM_RE,
      CLIENT_CODE_NUMERIC_ASSIGN_RE,
      CLIENT_OTP_ALNUM_ASSIGN_RE,
      CLIENT_BARE_ACCT_NUMERIC_RE,
      CLIENT_PHRASE_MULTIWORD_ASSIGN_RE,
      CLIENT_SECRET_ASSIGN_RE,
    ]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(stripped)) !== null) {
        const val = m[3];
        if (!val || /^•+$/.test(val)) continue;
        const valStart = m.index + m[1].length + m[2].length;
        const valEnd = valStart + val.length;
        if (valStart < 0 || valEnd > origIdx.length) continue;
        const extended = extendClientSpanIfMarkdownWrapped(out, origIdx[valStart], origIdx[valEnd - 1] + 1);
        pending.push({ start: extended.start, end: extended.end, replacement: '••••' });
      }
    }
    if (pending.length === 0) return;
    pending.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged: Array<{ start: number; end: number; replacement: string }> = [];
    for (const span of pending) {
      const prev = merged[merged.length - 1];
      if (prev && span.start < prev.end) {
        if (span.end > prev.end) prev.end = span.end;
        if (span.replacement === '••••') prev.replacement = '••••';
        continue;
      }
      merged.push({ ...span });
    }
    for (let i = merged.length - 1; i >= 0; i--) {
      out = `${out.slice(0, merged[i].start)}${merged[i].replacement}${out.slice(merged[i].end)}`;
    }
  };
  runShadow(false);
  runShadow(true);
  return out;
}

function applyClientHistoryScrub(text: string): string {
  // Always run wrapped-span + full-sequence card/SSN/token + shadow scrubbing BEFORE labeled numeric patterns
  // and generic single-token CLIENT_SECRET_ASSIGN_RE!
  let clean = scrubClientWrappedSecretSpans(text.replace(CLIENT_SEALED_RE, '••••'))
    .replace(CLIENT_CARD_RE, '$1••••')
    .replace(CLIENT_SSN_RE, '$1••••')
    .replace(CLIENT_TOKEN_RE, '$1••••');
  clean = scrubClientMarkdownSplitBeforeStrip(clean)
    .replace(CLIENT_ACCT_NUMERIC_ASSIGN_RE, '$1$2••••')
    .replace(CLIENT_ACCT_ALNUM_ASSIGN_RE, '$1$2••••')
    .replace(CLIENT_BARE_ACCT_ALNUM_RE, '$1$2••••')
    .replace(CLIENT_CODE_NUMERIC_ASSIGN_RE, '$1$2••••')
    .replace(CLIENT_OTP_ALNUM_ASSIGN_RE, '$1$2••••')
    .replace(CLIENT_BARE_ACCT_NUMERIC_RE, '$1$2••••')
    .replace(CLIENT_PHRASE_MULTIWORD_ASSIGN_RE, '$1$2••••')
    .replace(CLIENT_SECRET_ASSIGN_RE, '$1$2••••');
  return scrubClientMarkdownSplitBeforeStrip(clean).replace(CLIENT_EMAIL_RE, '$1an email address');
}

function scrubClientHistoryRaw(raw: string | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  const normalized = raw.replace(CLIENT_UNICODE_HSPACE_RE, ' ');
  const pre = normalized
    .replace(CLIENT_MULTILINE_COLONLESS_PHRASE_RE, '$1$2••••')
    .replace(CLIENT_MULTILINE_COLONLESS_SECRET_RE, '$1$2••••');
  const pass1 = applyClientHistoryScrub(pre.replace(/\s+/g, ' ').trim());
  const stripped = pass1
    .replace(/```[\s\S]{0,4000}?```/g, ' ')
    .replace(/\[([^\[\]\n]{1,200})\]\([^)\s\n]{1,500}\)/g, '$1')
    .replace(/(^|\s)[#>]{1,6}(?=\s)/g, '$1')
    .replace(/[*_`]+/g, '');
  return applyClientHistoryScrub(stripped).replace(/\s+/g, ' ').trim();
}

/**
 * Scrubs short titles (sender names, receipt/approval/memory titles) without splitting on middle initials like "Dr. Sarah J. Smith".
 */
function sanitizeClientHistoryTitle(raw: string | undefined, maxLen = 110): string {
  const scrubbed = scrubClientHistoryRaw(raw);
  if (!scrubbed) return '';
  return scrubbed.length > maxLen ? `${scrubbed.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…` : scrubbed;
}

/**
 * Scrubs secrets & PII (both before AND after Markdown stripping) BEFORE any sentence extraction
 * or truncation on client fallback history details so Markdown-wrapped or quoted secrets never leak.
 */
function sanitizeClientHistoryText(raw: string | undefined, maxLen = 140): string {
  const scrubbed = scrubClientHistoryRaw(raw);
  if (!scrubbed) return '';
  const re = /[.!?](?:\s|$)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(scrubbed)) !== null) {
    const endIdx = match.index + 1;
    if (endIdx < 12) continue;
    if (endIdx > maxLen) break;
    const candidate = scrubbed.slice(0, endIdx);
    if (match[0][0] === '.' && CLIENT_HONORIFIC_END_RE.test(candidate)) continue;
    return candidate;
  }
  return scrubbed.length > maxLen ? `${scrubbed.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…` : scrubbed;
}

function normalizeHistoryCategory(item: ActivityItem): 'task' | 'approval' | 'alert' | null {
  if (item.category === 'memory') return null;
  if (
    item.category === 'approval' ||
    item.icon === 'approval' ||
    item.status === 'approved' ||
    item.status === 'declined'
  ) {
    return 'approval';
  }
  if (item.category === 'alert') return 'alert';
  return 'task';
}

/**
 * Synthesizes clean, scrubbed fallback history entries from existing chat messages
 * (strictly Tasks, Approvals, and Alerts — never cluttering History with Memory entries!).
 */
function buildMergedHistory(
  persisted: ActivityItem[],
  messages: ChatMessage[]
): ActivityItem[] {
  const out: ActivityItem[] = [];
  for (const item of persisted) {
    const normalizedCat = normalizeHistoryCategory(item);
    if (!normalizedCat) continue;
    out.push(normalizedCat === item.category ? item : { ...item, category: normalizedCat });
  }
  const seenMsgIds = new Set<string>(
    persisted.map((x) => x.messageId).filter((id): id is string => Boolean(id))
  );
  // If the server ring buffer is already full (100 items), never resurrect older evicted messages!
  const oldestPersistedTs =
    persisted.length >= 100
      ? persisted.reduce((min, item) => {
          const t = Date.parse(item.timestamp);
          return Number.isNaN(t) ? min : Math.min(min, t);
        }, Number.POSITIVE_INFINITY)
      : 0;

  for (const msg of messages) {
    if (msg.sender !== 'haven' || seenMsgIds.has(msg.id)) continue;
    const msgTs = Date.parse(msg.timestamp) || 0;
    if (oldestPersistedTs > 0 && msgTs > 0 && msgTs < oldestPersistedTs) continue;

    if (msg.receipt) {
      out.push({
        id: `fallback-receipt-${msg.id}`,
        timestamp: msg.timestamp,
        category: 'task',
        icon: 'web',
        title: sanitizeClientHistoryTitle(msg.receipt.title, 100) || 'Completed a website task',
        detail: sanitizeClientHistoryText(msg.receipt.summary || msg.text),
        status: 'done',
        privacyTag: 'Private browser cleared',
        messageId: msg.id,
      });
      seenMsgIds.add(msg.id);
      continue;
    }

    if (msg.approval && (msg.approval.status === 'approved' || msg.approval.status === 'rejected')) {
      const approved = msg.approval.status === 'approved';
      const isEmail = /email|reply|send/i.test(msg.approval.title);
      const isCal = /calendar|event|meeting/i.test(msg.approval.title);
      const isBank = msg.approval.riskLevel === 'payment' || /trade|buy|sell|transfer|pay/i.test(msg.approval.title);
      out.push({
        id: `fallback-appr-${msg.approval.id}`,
        timestamp: msg.timestamp,
        category: 'approval',
        icon: isEmail ? 'email' : isCal ? 'calendar' : isBank ? 'bank' : 'approval',
        title: sanitizeClientHistoryTitle(`${approved ? 'Approved' : 'Cancelled'}: ${msg.approval.title}`, 110),
        detail: sanitizeClientHistoryText(msg.approval.merchantOrSite || msg.approval.description),
        status: approved ? 'approved' : 'declined',
        messageId: msg.id,
      });
      seenMsgIds.add(msg.id);
      continue;
    }

    if (msg.kind === 'browser_progress' && msg.browserCompleted) {
      const stepLabels = (msg.browserSteps || []).map((s) => s.label).filter(Boolean);
      const lastUrl = msg.frame?.url || msg.browserSteps?.find((s) => s.url)?.url;
      let host = '';
      if (lastUrl) {
        try {
          host = new URL(lastUrl).hostname.replace(/^www\./, '');
        } catch {
          // ignore
        }
      }
      const isBank = /vanguard|chase|capitalone|fidelity|schwab|robinhood|bank|citi|wellsfargo|amex/i.test(
        `${host} ${msg.text} ${stepLabels.join(' ')}`
      );
      out.push({
        id: `fallback-browser-${msg.id}`,
        timestamp: msg.timestamp,
        category: 'task',
        icon: isBank ? 'bank' : 'web',
        title: host ? `Checked ${host}` : 'Checked a website for you',
        detail: sanitizeClientHistoryText(msg.text) || sanitizeClientHistoryText(stepLabels[stepLabels.length - 1]),
        status: 'done',
        privacyTag: 'Private browser cleared',
        messageId: msg.id,
      });
      seenMsgIds.add(msg.id);
      continue;
    }

    if (msg.isProactive) {
      const st = msg.proactiveActionState;
      const status: ActivityStatus | undefined =
        !st || st.status === 'pending'
          ? undefined
          : st.status === 'ignored'
            ? 'ignored'
            : st.chosenLabel && /snooze/i.test(st.chosenLabel)
              ? 'snoozed'
              : 'done';
      const icon: ActivityIcon =
        msg.proactiveSource === 'calendar'
          ? 'calendar'
          : msg.proactiveSource === 'gmail'
            ? 'email'
            : msg.proactiveSource === 'finance'
              ? 'bank'
              : msg.proactiveSource === 'reminder' || msg.proactiveSource === 'task'
                ? 'reminder'
                : 'alert';
      const title =
        msg.proactiveSource === 'reminder'
          ? msg.proactiveMeta?.topic
            ? `Reminder: ${sanitizeClientHistoryTitle(msg.proactiveMeta.topic, 80)}`
            : 'Sent a reminder'
          : msg.proactiveSource === 'calendar'
            ? msg.proactiveMeta?.eventTitle
              ? `Calendar heads-up: ${sanitizeClientHistoryTitle(msg.proactiveMeta.eventTitle, 80)}`
              : 'Calendar heads-up'
            : msg.proactiveSource === 'gmail'
              ? msg.proactiveMeta?.senderName
                ? `Important email from ${sanitizeClientHistoryTitle(msg.proactiveMeta.senderName, 60)}`
                : 'Flagged an important email'
              : msg.proactiveSource === 'finance'
                ? 'Account & spending heads-up'
                : msg.proactiveSource === 'task'
                  ? msg.proactiveMeta?.topic
                    ? `Checked in on: ${sanitizeClientHistoryTitle(msg.proactiveMeta.topic, 80)}`
                    : 'Checked in on an active task'
                  : msg.proactiveSource === 'morning_brief'
                    ? 'Morning check-in'
                    : msg.proactiveSource === 'correction'
                      ? 'Double-checked & followed up'
                      : 'Sent a check-in';
      const summarySentence = sanitizeClientHistoryText(msg.text);
      const chosenLabel = st?.chosenLabel ? sanitizeClientHistoryTitle(st.chosenLabel, 50) : '';
      const detail = chosenLabel
        ? summarySentence
          ? sanitizeClientHistoryTitle(`${chosenLabel} · ${summarySentence}`, 160)
          : chosenLabel
        : summarySentence;
      out.push({
        id: `fallback-pro-${msg.id}`,
        timestamp: msg.timestamp,
        category: 'alert',
        icon,
        title,
        detail,
        status,
        messageId: msg.id,
      });
      seenMsgIds.add(msg.id);
      continue;
    }
  }

  return out
    .sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0))
    .slice(0, 100);
}

interface MindGuideMeta {
  id: 'soul' | 'proactive' | 'reflection' | 'self';
  section?: GuideSection;
  path: string;
  title: string;
  summary: string;
  customizePrompt?: string;
  defaultBullets: string[];
  icon: React.ReactNode;
}

function getMindGuides(assistantName: string): MindGuideMeta[] {
  return [
    {
      id: 'soul',
      section: 'soul',
      path: 'SOUL.md',
      title: 'Voice & Style',
      summary: 'How I talk, length, tone, language, and everyday style.',
      customizePrompt: 'Change how you talk to me: ',
      defaultBullets: [
        'Uses clear, everyday words in the exact language you write in.',
        'Focuses on one topic at a time so messages stay calm and easy to read.',
        'Always asks Yes or No before spending money, sending emails, or deleting multiple items.',
        'Keeps passwords and card numbers locked away — never saved in plain notes.',
      ],
      icon: <Heart className="w-4 h-4" />,
    },
    {
      id: 'proactive',
      section: 'proactive',
      path: 'PROACTIVE.md',
      title: 'When I Alert You',
      summary: 'Stays quiet by default and only reaches out when something truly matters.',
      customizePrompt: 'Change when you alert me: ',
      defaultBullets: [
        'Sends reminders on time and gives heads-up when you need to leave for an appointment.',
        'Skips spam, sales promos, newsletters, and routine card receipts.',
        'Respects your Quiet Hours so it never wakes you up overnight.',
        'Always gives easy 1-tap buttons to act, snooze, or ignore.',
      ],
      icon: <Bell className="w-4 h-4" />,
    },
    {
      id: 'reflection',
      section: 'reflection',
      path: 'REFLECTION.md',
      title: 'Double-Checking',
      summary: 'Quietly checks facts and your calendar after replying so mistakes get caught fast.',
      customizePrompt: 'Change how you double-check things: ',
      defaultBullets: [
        'Stays quiet most of the time so it never bothers you with extra chatter.',
        'Checks your calendar, notes, and public facts when something important might be wrong.',
        `If ${assistantName} catches a mistake, it sends a short, clear follow-up right away.`,
      ],
      icon: <SearchCheck className="w-4 h-4" />,
    },
    {
      id: 'self',
      path: 'SELF.md',
      title: 'How Haven Works',
      summary: 'Private, encrypted workspace with zero AI training on your personal info.',
      defaultBullets: [
        'Runs on open-source AI models with zero training on your messages or personal data.',
        'Everything personal — chats, notes, logins, and app info — stays encrypted in your private space.',
        'Opens a fresh temporary private browser when checking websites, then wipes it clean.',
        'You can save an encrypted backup file anytime if you get a new phone.',
      ],
      icon: <ShieldCheck className="w-4 h-4" />,
    },
  ];
}

const MIND_CHAT_STARTERS = [
  { label: 'Shorter replies', text: 'From now on, keep your replies ' },
  { label: 'Language', text: 'From now on, always talk to me in ' },
  { label: 'Alerts', text: 'Change when you alert me: ' },
  { label: 'Double-checking', text: 'Change how you double-check things: ' },
];

const MIND_STARTER_SET = new Set(MIND_CHAT_STARTERS.map((s) => s.text.trim().toLowerCase()));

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

function getDayBucketLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Earlier';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfItem = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfItem) / 86_400_000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return 'This week';
  return 'Earlier';
}

function formatHistoryTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffMs = Math.max(0, Date.now() - d.getTime());
  if (diffMs < 60_000) return 'Just now';
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m ago`;
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function ActivityRowIcon({ icon }: { icon: ActivityIcon }) {
  switch (icon) {
    case 'calendar':
      return <Calendar className="w-4 h-4" />;
    case 'email':
      return <Mail className="w-4 h-4" />;
    case 'web':
      return <Globe className="w-4 h-4" />;
    case 'bank':
      return <Landmark className="w-4 h-4" />;
    case 'reminder':
    case 'alert':
      return <Bell className="w-4 h-4" />;
    case 'memory':
      return <BookOpen className="w-4 h-4" />;
    case 'organize':
      return <Sparkles className="w-4 h-4" />;
    case 'approval':
      return <ShieldCheck className="w-4 h-4" />;
    case 'backup':
      return <HardDriveDownload className="w-4 h-4" />;
    case 'app':
      return <LayoutGrid className="w-4 h-4" />;
    default:
      return <CheckCircle2 className="w-4 h-4" />;
  }
}

const STATUS_BADGE: Record<ActivityStatus, { label: string; cls: string }> = {
  done: { label: 'Done', cls: 'bg-[#EEF6F1] text-[#174A38]' },
  approved: { label: 'Approved', cls: 'bg-[#EEF6F1] text-[#174A38]' },
  declined: { label: 'Cancelled', cls: 'bg-zinc-100 text-zinc-700' },
  ignored: { label: 'Ignored', cls: 'bg-zinc-100 text-zinc-600' },
  snoozed: { label: 'Snoozed', cls: 'bg-amber-50 text-amber-800' },
  auto: { label: 'Automatic', cls: 'bg-[#EEF6F1] text-[#174A38]' },
};

export const HavenHubView: React.FC<HavenHubViewProps> = ({
  activeTab,
  onSelectTab,
  profile,
  isWorking,
  unreadChat = false,
  onBackToChat,
  onSaveProfile,
  onShareLocation,
  onClearLocation,
  notificationsEnabled,
  onEnableNotifications,
  onSendTestNotification,
  mutedProactiveSenders,
  onUnmuteProactiveSender,
  integrations,
  activity,
  messages,
  onJumpToMessage,
  memory,
  ideas = [],
  ideasLoading = false,
  ideasError = null,
  ideasInvalidationSeq = 0,
  brain,
  focusMemoryId = null,
  onClearFocusMemory,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
  onLoadIdeas,
  onRefreshIdeas,
  onDismissIdea,
  onRunIdea,
  onStartChatWithPrompt,
  onSendChatPrompt,
  onDeleteCustomRule,
  onResetCustomRules,
  onSweepBrain,
  onOpenBrainInspector,
}) => {
  const [draftTextSize, setDraftTextSize] = useState<'normal' | 'large'>(profile.textSize || 'normal');
  const isLarge = draftTextSize === 'large';
  const displayAssistant = profile.assistantName || 'Haven';

  // Settings tab local state
  const [homeLocation, setHomeLocation] = useState(profile.homeLocation || '');
  const [quietHoursStart, setQuietHoursStart] = useState(profile.quietHoursStart ?? 22);
  const [quietHoursEnd, setQuietHoursEnd] = useState(profile.quietHoursEnd ?? 8);
  const [locBusy, setLocBusy] = useState(false);
  const [homeSaving, setHomeSaving] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [showPhoneSteps, setShowPhoneSteps] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copyUrlHint, setCopyUrlHint] = useState<string | null>(null);
  const [unmutingSenders, setUnmutingSenders] = useState<Set<string>>(() => new Set());
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  // Name & Look Edit Sheet state
  const [editIdentityOpen, setEditIdentityOpen] = useState(false);
  const [draftUserName, setDraftUserName] = useState(profile.userName || '');
  const [draftAssistantName, setDraftAssistantName] = useState(profile.assistantName || 'Haven');
  const [draftAvatarStyle, setDraftAvatarStyle] = useState<AvatarStyle>(profile.avatarStyle || 'doorway');
  const [savingIdentity, setSavingIdentity] = useState(false);

  // History filter + Goals focus
  const [historyFilter, setHistoryFilter] = useState<'all' | 'task' | 'approval' | 'alert'>('all');
  const [internalFocusMemoryId, setInternalFocusMemoryId] = useState<string | null>(null);

  // How I Think tab state
  const [mindDraft, setMindDraft] = useState('');
  const [mindError, setMindError] = useState<string | null>(null);
  const [openGuideIds, setOpenGuideIds] = useState<Set<string>>(() => new Set(['soul']));
  const [confirmDeleteRuleId, setConfirmDeleteRuleId] = useState<string | null>(null);
  const [deletingRuleIds, setDeletingRuleIds] = useState<Set<string>>(() => new Set());
  const [confirmResetSection, setConfirmResetSection] = useState<GuideSection | null>(null);
  const [resettingSection, setResettingSection] = useState<GuideSection | null>(null);
  const [organizing, setOrganizing] = useState(false);
  const [organizeNotice, setOrganizeNotice] = useState<string | null>(null);
  const [organizeError, setOrganizeError] = useState<string | null>(null);
  const mindInputRef = useRef<HTMLTextAreaElement | null>(null);
  const autoOpenedGuideSectionsRef = useRef<Set<string>>(new Set(['soul']));
  const organizeTimerRef = useRef<number | null>(null);
  const organizeSeqRef = useRef<number>(0);

  useEffect(() => {
    const rules = brain?.customRules || [];
    if (!rules.length) return;
    const toOpen: string[] = [];
    for (const r of rules) {
      if (!autoOpenedGuideSectionsRef.current.has(r.section)) {
        autoOpenedGuideSectionsRef.current.add(r.section);
        toOpen.push(r.section);
      }
    }
    if (toOpen.length) {
      setOpenGuideIds((prev) => {
        const next = new Set(prev);
        for (const id of toOpen) next.add(id);
        return next;
      });
    }
  }, [brain?.customRules]);

  const contentScrollRef = useRef<HTMLDivElement>(null);
  const prevProfileRef = useRef<UserProfile>(profile);
  const savedTimerRef = useRef<number | null>(null);
  const copiedUrlTimerRef = useRef<number | null>(null);
  const avatarSeqRef = useRef<number>(0);
  const quietHoursSeqRef = useRef<number>(0);
  const textSizeSeqRef = useRef<number>(0);
  const homeSaveSeqRef = useRef<number>(0);
  const homeSaveInFlightValueRef = useRef<string | null>(null);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      organizeSeqRef.current += 1;
      if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
      if (copiedUrlTimerRef.current) window.clearTimeout(copiedUrlTimerRef.current);
      if (organizeTimerRef.current) window.clearTimeout(organizeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const prev = prevProfileRef.current;
    // Compare trimmed values so trailing iOS autocomplete spaces never break future profile syncs!
    setHomeLocation((cur) =>
      cur.trim() === (prev.homeLocation || '').trim() ? profile.homeLocation || '' : cur
    );
    setDraftTextSize(profile.textSize || 'normal');
    setQuietHoursStart(profile.quietHoursStart ?? 22);
    setQuietHoursEnd(profile.quietHoursEnd ?? 8);
    prevProfileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    if (!editIdentityOpen) {
      setDraftUserName(profile.userName || '');
      setDraftAssistantName(profile.assistantName || 'Haven');
      setDraftAvatarStyle(profile.avatarStyle || 'doorway');
    }
  }, [profile.userName, profile.assistantName, profile.avatarStyle, editIdentityOpen]);

  const hasPendingMemoryFocusRef = useRef<boolean>(false);
  hasPendingMemoryFocusRef.current = Boolean(focusMemoryId || internalFocusMemoryId);

  // Reset scroll & clear transient saved pill ONLY when switching tabs (never when focusMemoryId clears!)
  useEffect(() => {
    setSavedNotice(null);
    if (savedTimerRef.current) {
      window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
    if (!(activeTab === 'goals' && hasPendingMemoryFocusRef.current)) {
      contentScrollRef.current?.scrollTo({ top: 0 });
    }
  }, [activeTab]);

  // Escape closes Name & Look sheet cleanly
  useEffect(() => {
    if (!editIdentityOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingIdentity) setEditIdentityOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editIdentityOpen, savingIdentity]);

  const flashSaved = (label = 'Saved') => {
    if (!isMountedRef.current) return;
    if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
    setSavedNotice(label);
    savedTimerRef.current = window.setTimeout(() => {
      if (!isMountedRef.current) return;
      setSavedNotice(null);
      savedTimerRef.current = null;
    }, 2000);
  };

  const openIdentitySheet = () => {
    setDraftUserName(profile.userName || '');
    setDraftAssistantName(profile.assistantName || 'Haven');
    setDraftAvatarStyle(profile.avatarStyle || 'doorway');
    setEditIdentityOpen(true);
  };

  const handleInstantAvatar = async (nextStyle: AvatarStyle) => {
    if (nextStyle === draftAvatarStyle) return;
    const seq = ++avatarSeqRef.current;
    setDraftAvatarStyle(nextStyle);
    try {
      await onSaveProfile({ avatarStyle: nextStyle });
      if (seq === avatarSeqRef.current) flashSaved('Look saved');
    } catch {
      if (seq === avatarSeqRef.current) {
        setDraftAvatarStyle(prevProfileRef.current.avatarStyle || 'doorway');
      }
    }
  };

  const handleSaveIdentity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingIdentity) return;
    // Supersede any in-flight instant avatar tap so an older response can never clobber this Save!
    avatarSeqRef.current += 1;
    setSavingIdentity(true);
    try {
      await onSaveProfile({
        userName: draftUserName.trim(),
        assistantName: draftAssistantName.trim() || 'Haven',
        avatarStyle: draftAvatarStyle,
      });
      setEditIdentityOpen(false);
      flashSaved('Name & look saved');
    } catch {
      // Error banner already shown by App.tsx; keep modal open so user doesn't lose typing!
    } finally {
      setSavingIdentity(false);
    }
  };

  const homeLocationDirty = homeLocation.trim() !== (profile.homeLocation || '').trim();

  const flushHomeCityIfDirty = async (opts?: { showToast?: boolean }) => {
    const trimmed = homeLocation.trim();
    if (trimmed === (profile.homeLocation || '').trim()) return;
    if (homeSaveInFlightValueRef.current === trimmed) return;
    const seq = ++homeSaveSeqRef.current;
    homeSaveInFlightValueRef.current = trimmed;
    setHomeSaving(true);
    try {
      await onSaveProfile({ homeLocation: trimmed });
      if (!isMountedRef.current || seq !== homeSaveSeqRef.current) return;
      setHomeLocation((cur) => (cur.trim() === trimmed ? trimmed : cur));
      if (opts?.showToast !== false) flashSaved('Home city saved');
    } catch {
      // Error banner already shown by App.tsx
    } finally {
      if (seq === homeSaveSeqRef.current) {
        homeSaveInFlightValueRef.current = null;
        if (isMountedRef.current) setHomeSaving(false);
      }
    }
  };

  const handleSaveHomeCity = async (e?: React.FormEvent) => {
    e?.preventDefault();
    await flushHomeCityIfDirty({ showToast: true });
  };

  const handleTabSwitch = (nextTab: HavenHubTab) => {
    if (activeTab === 'settings' && nextTab !== 'settings' && homeLocationDirty) {
      void flushHomeCityIfDirty({ showToast: false });
    }
    onSelectTab(nextTab);
  };

  const handleLeaveToChat = () => {
    if (activeTab === 'settings' && homeLocationDirty) {
      void flushHomeCityIfDirty({ showToast: false });
    }
    onBackToChat();
  };

  const phoneUrl =
    typeof window !== 'undefined' && window.location.hostname.endsWith('github.io')
      ? `${window.location.origin}${window.location.pathname}`
      : integrations.publicUrl || integrations.lanUrls[0] || (typeof window !== 'undefined' ? window.location.origin : '');

  const copyPhoneUrl = async () => {
    if (!phoneUrl) return;
    setCopyUrlHint(null);
    try {
      await navigator.clipboard.writeText(phoneUrl);
      setCopiedUrl(true);
      if (copiedUrlTimerRef.current) window.clearTimeout(copiedUrlTimerRef.current);
      copiedUrlTimerRef.current = window.setTimeout(() => {
        setCopiedUrl(false);
        copiedUrlTimerRef.current = null;
      }, 1800);
    } catch {
      setCopyUrlHint('Press and hold the link to copy');
    }
  };

  const liveMessageIds = useMemo(() => new Set(messages.map((m) => m.id)), [messages]);

  const mergedHistory = useMemo(
    () => buildMergedHistory(activity, messages),
    [activity, messages]
  );

  const guides = useMemo(() => getMindGuides(displayAssistant), [displayAssistant]);
  const customRulesBySection = useMemo(() => {
    const map: Record<GuideSection, CustomBehaviorRule[]> = {
      soul: [],
      proactive: [],
      reflection: [],
    };
    for (const r of brain?.customRules || []) {
      if (r.section === 'soul' || r.section === 'proactive' || r.section === 'reflection') {
        map[r.section].push(r);
      }
    }
    return map;
  }, [brain?.customRules]);
  const brainNotePaths = useMemo(
    () => new Set((brain?.notes || []).map((n) => n.path.toUpperCase())),
    [brain?.notes]
  );
  const lastOrganizedLabel = formatLastOrganized(brain?.lastSweepAt);

  const toggleGuideOpen = (id: string) => {
    setOpenGuideIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleMindStarterClick = (starterText: string) => {
    setMindError(null);
    const trimmed = mindDraft.trim().toLowerCase();
    const shouldInsert = !trimmed || MIND_STARTER_SET.has(trimmed);
    const nextText = shouldInsert ? starterText : mindDraft;
    if (shouldInsert) setMindDraft(nextText);
    window.requestAnimationFrame(() => {
      const el = mindInputRef.current;
      if (!el) return;
      el.focus();
      try {
        el.setSelectionRange(nextText.length, nextText.length);
      } catch {
        // ignore
      }
    });
  };

  const handleSubmitMindPrompt = (e?: React.FormEvent) => {
    e?.preventDefault();
    const clean = mindDraft.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    if (MIND_STARTER_SET.has(clean.toLowerCase())) {
      setMindError('Finish your sentence so Haven knows what to change.');
      mindInputRef.current?.focus();
      return;
    }
    setMindError(null);
    setMindDraft('');
    if (onSendChatPrompt) {
      onSendChatPrompt(clean);
    } else if (onStartChatWithPrompt) {
      onStartChatWithPrompt(clean);
    }
  };

  const handleDeleteRule = async (id: string) => {
    if (!onDeleteCustomRule || deletingRuleIds.has(id)) return;
    setConfirmDeleteRuleId(null);
    setMindError(null);
    setDeletingRuleIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    try {
      await onDeleteCustomRule(id);
      if (isMountedRef.current) flashSaved('Removed');
    } catch (err) {
      if (isMountedRef.current) {
        setMindError(err instanceof Error ? err.message : 'Could not remove that preference right now.');
      }
    } finally {
      if (isMountedRef.current) {
        setDeletingRuleIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }
  };

  const handleResetSection = async (section: GuideSection) => {
    if (!onResetCustomRules || resettingSection) return;
    setConfirmResetSection(null);
    setResettingSection(section);
    setMindError(null);
    try {
      await onResetCustomRules(section);
      if (isMountedRef.current) flashSaved('Reset to default');
    } catch (err) {
      if (isMountedRef.current) {
        setMindError(err instanceof Error ? err.message : 'Could not reset right now.');
      }
    } finally {
      if (isMountedRef.current) setResettingSection(null);
    }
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
      setOrganizeError(err instanceof Error ? err.message : 'Could not organize memory right now.');
    } finally {
      if (seq === organizeSeqRef.current) setOrganizing(false);
    }
  };

  const filteredHistory = useMemo(
    () =>
      historyFilter === 'all'
        ? mergedHistory
        : mergedHistory.filter((item) => item.category === historyFilter),
    [mergedHistory, historyFilter]
  );

  const groupedHistory = useMemo(() => {
    const order = ['Today', 'Yesterday', 'This week', 'Earlier'];
    const map = new Map<string, ActivityItem[]>();
    for (const item of filteredHistory) {
      const bucket = getDayBucketLabel(item.timestamp);
      const arr = map.get(bucket) || [];
      arr.push(item);
      map.set(bucket, arr);
    }
    return order
      .filter((k) => (map.get(k) || []).length > 0)
      .map((label) => ({ label, items: map.get(label)! }));
  }, [filteredHistory]);

  const timezoneDisplay = useMemo(() => {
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
  }, [profile.timeZone]);

  const tabs: Array<{ id: HavenHubTab; label: string }> = [
    { id: 'settings', label: 'Settings' },
    { id: 'history', label: 'History' },
    { id: 'goals', label: 'Goals' },
    { id: 'mind', label: 'How I Think' },
  ];

  const effectiveFocusMemoryId = focusMemoryId || internalFocusMemoryId;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-white relative">
      {/* Non-layout-shifting floating Saved toast (visible even when scrolled or over Name & Look modal!) */}
      {savedNotice && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed top-3.5 left-1/2 -translate-x-1/2 z-[70]"
        >
          <span className="animate-msg inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#146C4B] text-white text-[13.5px] font-semibold shadow-[0_10px_28px_-6px_rgba(20,108,75,0.5)]">
            <Check className="w-3.5 h-3.5 stroke-[2.8]" />
            <span>{savedNotice}</span>
          </span>
        </div>
      )}

      {/* Unified Single Compact Top Bar (~56px, replaces chat header — zero double headers!) */}
      <header className="shrink-0 bg-white/95 backdrop-blur-md border-b border-black/[0.06] px-3.5 sm:px-5 pt-2.5 pb-2.5 space-y-2.5 z-20">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleLeaveToChat}
            className="min-h-[44px] px-3.5 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] text-[#18181B] font-semibold text-[14.5px] inline-flex items-center gap-1.5 transition shrink-0"
            aria-label={unreadChat ? 'Back to chat — new message waiting' : 'Back to chat'}
          >
            <ArrowLeft className="w-4 h-4 stroke-[2.2]" />
            <span>Chat</span>
            {unreadChat && (
              <span
                className="h-2.5 w-2.5 rounded-full bg-[#146C4B] shrink-0"
                aria-hidden="true"
              />
            )}
          </button>

          {/* Tappable Center Avatar + Name */}
          <button
            type="button"
            onClick={openIdentitySheet}
            className="min-h-[44px] min-w-0 px-2.5 py-1 rounded-full hover:bg-[#F5F4F0] flex items-center gap-2 transition"
            title={`Edit ${displayAssistant}’s name and look`}
            aria-label={`${displayAssistant} — tap to edit name and look`}
          >
            <HavenAvatar
              size="sm"
              styleVariant={profile.avatarStyle}
              mood={isWorking ? 'thinking' : 'idle'}
            />
            <span className={`font-semibold text-[#18181B] truncate ${isLarge ? 'text-[18px]' : 'text-[16px]'}`}>
              {displayAssistant}
            </span>
            <span className="h-2 w-2 rounded-full bg-[#1D6F52] shrink-0" />
          </button>

          {/* Explicit >=44px Edit pill so changing Name & Look is unmistakable */}
          <button
            type="button"
            onClick={openIdentitySheet}
            className="min-h-[44px] px-3.5 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] text-[#18181B] font-semibold text-[14px] inline-flex items-center gap-1.5 transition shrink-0"
            aria-label="Edit name and look"
          >
            <Pencil className="w-3.5 h-3.5 stroke-[2.2]" />
            <span>Edit</span>
          </button>
        </div>

        {/* 4 Clean Proportional Tabs (fits cleanly on 1 line at 375px + AA Large!) */}
        <div
          role="tablist"
          aria-label={`${displayAssistant} sections`}
          className="flex items-center gap-0.5 p-1 rounded-full bg-[#F2F1EC] border border-black/[0.04]"
        >
          {tabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => handleTabSwitch(t.id)}
                className={`flex-auto min-w-0 min-h-[44px] px-1.5 sm:px-2 rounded-full font-semibold transition whitespace-nowrap ${
                  active
                    ? 'bg-white text-[#18181B] shadow-[0_2px_8px_rgba(24,24,27,0.08)]'
                    : 'text-zinc-600 hover:text-zinc-900'
                } ${isLarge ? 'text-[14px]' : 'text-[13.5px]'}`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </header>

      {/* Scrollable Tab Body */}
      <div
        ref={contentScrollRef}
        className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 pb-[max(1.75rem,env(safe-area-inset-bottom))]"
      >
        {/* TAB 1: SETTINGS (Default) */}
        {activeTab === 'settings' && (
          <div className="space-y-4">
            {/* 1. Text Size — VERY TOP for instant relief for older / low-vision readers */}
            <section className="rounded-[24px] bg-[#F7F5F0] border border-black/[0.06] p-4 sm:p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Type className="w-5 h-5 text-[#146C4B]" />
                <h2 className={`font-semibold text-[#17171A] ${isLarge ? 'text-[18.5px]' : 'text-[16px]'}`}>
                  Text Size
                </h2>
              </div>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-full bg-white border border-black/[0.07]">
                <button
                  type="button"
                  onClick={async () => {
                    if (draftTextSize === 'normal') return;
                    const seq = ++textSizeSeqRef.current;
                    setDraftTextSize('normal');
                    try {
                      await onSaveProfile({ textSize: 'normal' });
                      if (seq === textSizeSeqRef.current) flashSaved('Standard text');
                    } catch {
                      if (seq === textSizeSeqRef.current && isMountedRef.current) {
                        setDraftTextSize(prevProfileRef.current.textSize || 'normal');
                      }
                    }
                  }}
                  className={`min-h-[46px] rounded-full text-[15px] font-semibold transition ${
                    draftTextSize === 'normal'
                      ? 'bg-[#17171A] text-white shadow-sm'
                      : 'text-zinc-700 hover:text-zinc-900'
                  }`}
                >
                  Aa Standard
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (draftTextSize === 'large') return;
                    const seq = ++textSizeSeqRef.current;
                    setDraftTextSize('large');
                    try {
                      await onSaveProfile({ textSize: 'large' });
                      if (seq === textSizeSeqRef.current) flashSaved('Large text on');
                    } catch {
                      if (seq === textSizeSeqRef.current && isMountedRef.current) {
                        setDraftTextSize(prevProfileRef.current.textSize || 'normal');
                      }
                    }
                  }}
                  className={`min-h-[46px] rounded-full text-[17px] font-semibold transition ${
                    draftTextSize === 'large'
                      ? 'bg-[#146C4B] text-white shadow-sm'
                      : 'text-zinc-700 hover:text-zinc-900'
                  }`}
                >
                  AA Large
                </button>
              </div>
            </section>

            {/* 2. Alerts & Quiet Hours */}
            <section className="rounded-[24px] bg-[#F7F5F0] border border-black/[0.06] p-4 sm:p-5 space-y-3.5">
              <div className="flex items-center gap-2">
                <Bell className="w-5 h-5 text-[#146C4B]" />
                <h2 className={`font-semibold text-[#17171A] ${isLarge ? 'text-[18.5px]' : 'text-[16px]'}`}>
                  Alerts &amp; Quiet Hours
                </h2>
              </div>
              <p className={`text-zinc-600 leading-snug ${isLarge ? 'text-[15.5px]' : 'text-[13.5px]'}`}>
                {displayAssistant} quietly watches your reminders, calendar, and important emails — reaching out only when something matters.
              </p>

              {/* Phone Alerts Control + Inline iPhone Home Screen Steps */}
              <div className="rounded-2xl bg-white border border-black/[0.07] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className={`font-semibold text-[#17171A] ${isLarge ? 'text-[16px]' : 'text-[14.5px]'}`}>
                    Phone Alerts
                  </span>
                  {notificationsEnabled && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#EEF6F1] text-[#174A38] text-[12.5px] font-semibold">
                      <Check className="w-3.5 h-3.5 stroke-[2.6]" />
                      On
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {notificationsEnabled ? (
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
                      className={`min-h-[44px] px-4 rounded-full bg-[#EEF6F1] hover:bg-[#DFEFE5] text-[#174A38] font-semibold transition disabled:opacity-60 ${
                        isLarge ? 'text-[15.5px]' : 'text-[14px]'
                      }`}
                    >
                      {pushBusy ? 'Sending…' : 'Send test alert'}
                    </button>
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
                      className={`min-h-[44px] px-4 rounded-full bg-[#17171A] hover:bg-[#146C4B] text-white font-semibold inline-flex items-center gap-1.5 transition disabled:opacity-60 ${
                        isLarge ? 'text-[15.5px]' : 'text-[14px]'
                      }`}
                    >
                      <Bell className="w-4 h-4 shrink-0" />
                      <span>{pushBusy ? 'Turning on…' : 'Turn on alerts'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowPhoneSteps((v) => !v)}
                    className={`min-h-[44px] px-3.5 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] text-[#18181B] font-semibold inline-flex items-center gap-1.5 transition ${
                      isLarge ? 'text-[15px]' : 'text-[13.5px]'
                    }`}
                  >
                    <Smartphone className="w-4 h-4 shrink-0" />
                    <span>On iPhone</span>
                  </button>
                </div>

                {showPhoneSteps && (
                  <div className={`rounded-2xl bg-[#F5F4F0] p-3.5 space-y-2.5 text-zinc-700 ${isLarge ? 'text-[15px]' : 'text-[13px]'}`}>
                    <div className="font-semibold text-[#18181B]">Add Haven to your iPhone Home Screen</div>
                    <ol className="space-y-1.5 list-decimal list-inside leading-relaxed">
                      <li>Open this link in Safari on your iPhone:</li>
                    </ol>
                    <div className="flex items-center gap-2 bg-white rounded-xl border border-black/[0.07] pl-3 pr-1.5 py-1">
                      <span className="font-mono text-[12.5px] text-[#18181B] truncate flex-1">{phoneUrl}</span>
                      <button
                        type="button"
                        onClick={() => void copyPhoneUrl()}
                        className="shrink-0 min-h-[44px] px-3 rounded-lg bg-[#F5F4F0] hover:bg-[#EAE8E0] inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[#146C4B]"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {copiedUrl ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    {copyUrlHint && (
                      <p className="text-[12.5px] text-zinc-600 pl-1">{copyUrlHint}</p>
                    )}
                    <ol start={2} className="space-y-1.5 list-decimal list-inside leading-relaxed">
                      <li>
                        Tap Safari’s <strong>Share</strong> button &rarr; <strong>Add to Home Screen</strong>.
                      </li>
                      <li>Open Haven from your Home Screen to get phone alerts anytime.</li>
                    </ol>
                  </div>
                )}
              </div>

              {/* Quiet Hours (Sleep time) */}
              <div className="rounded-2xl bg-white border border-black/[0.07] p-3.5 space-y-2.5">
                <div>
                  <div className={`font-semibold text-[#17171A] ${isLarge ? 'text-[16px]' : 'text-[14.5px]'}`}>
                    Quiet Hours (Sleep time)
                  </div>
                  <p className={`text-zinc-600 mt-0.5 ${isLarge ? 'text-[14.5px]' : 'text-[12.5px]'}`}>
                    No alerts overnight — urgent reminders still come through.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {QUIET_HOUR_PRESETS.map((preset) => {
                    const active = quietHoursStart === preset.start && quietHoursEnd === preset.end;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={async () => {
                          if (active) return;
                          const seq = ++quietHoursSeqRef.current;
                          setQuietHoursStart(preset.start);
                          setQuietHoursEnd(preset.end);
                          try {
                            await onSaveProfile({ quietHoursStart: preset.start, quietHoursEnd: preset.end });
                            if (seq === quietHoursSeqRef.current) {
                              flashSaved('Quiet hours saved');
                            }
                          } catch {
                            if (seq === quietHoursSeqRef.current) {
                              setQuietHoursStart(prevProfileRef.current.quietHoursStart ?? 22);
                              setQuietHoursEnd(prevProfileRef.current.quietHoursEnd ?? 8);
                            }
                          }
                        }}
                        className={`min-h-[44px] px-3.5 rounded-full font-semibold transition ${
                          active
                            ? 'bg-[#17171A] text-white'
                            : 'bg-[#F5F4F0] text-zinc-700 hover:bg-[#EAE8E0]'
                        } ${isLarge ? 'text-[15px]' : 'text-[13.5px]'}`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Muted Senders — full >=44px touch targets! */}
              {mutedProactiveSenders.length > 0 && (
                <div className="rounded-2xl bg-white border border-black/[0.07] p-3.5 space-y-2.5">
                  <div>
                    <div className={`font-semibold text-[#17171A] ${isLarge ? 'text-[16px]' : 'text-[14.5px]'}`}>
                      Muted from alerts
                    </div>
                    <p className={`text-zinc-600 mt-0.5 ${isLarge ? 'text-[14.5px]' : 'text-[12.5px]'}`}>
                      Tap to allow alerts from them again.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {mutedProactiveSenders.map((sender) => {
                      const isUnmuting = unmutingSenders.has(sender);
                      return (
                        <button
                          key={sender}
                          type="button"
                          disabled={isUnmuting}
                          onClick={async () => {
                            if (unmutingSenders.has(sender)) return;
                            setUnmutingSenders((prev) => {
                              const next = new Set(prev);
                              next.add(sender);
                              return next;
                            });
                            try {
                              const ok = await onUnmuteProactiveSender(sender);
                              if (ok) flashSaved(`Unmuted ${sender}`);
                            } finally {
                              if (isMountedRef.current) {
                                setUnmutingSenders((prev) => {
                                  if (!prev.has(sender)) return prev;
                                  const next = new Set(prev);
                                  next.delete(sender);
                                  return next;
                                });
                              }
                            }
                          }}
                          aria-label={`Allow alerts from ${sender} again`}
                          className={`min-h-[44px] max-w-full pl-3.5 pr-3 rounded-full bg-[#F5F4F0] hover:bg-[#EAE8E0] text-[#17171A] font-medium inline-flex items-center gap-2 transition disabled:opacity-40 ${
                            isLarge ? 'text-[15px]' : 'text-[13.5px]'
                          }`}
                        >
                          <span className="truncate">{sender}</span>
                          {isUnmuting ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500 shrink-0" />
                          ) : (
                            <X className="w-4 h-4 text-zinc-500 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* 3. Location & Time */}
            <section className="rounded-[24px] bg-[#F7F5F0] border border-black/[0.06] p-4 sm:p-5 space-y-3.5">
              <div className="flex items-center gap-2">
                <MapPin className="w-5 h-5 text-[#146C4B]" />
                <h2 className={`font-semibold text-[#17171A] ${isLarge ? 'text-[18.5px]' : 'text-[16px]'}`}>
                  Location &amp; Time
                </h2>
              </div>
              <p className={`text-zinc-600 leading-snug ${isLarge ? 'text-[15.5px]' : 'text-[13.5px]'}`}>
                Helps {displayAssistant} give exact appointment times, local weather, and when to leave. Stays locked in your private workspace.
              </p>

              <div className="rounded-2xl bg-white border border-black/[0.07] p-3.5 space-y-2.5">
                <div className={`flex items-center justify-between gap-2 ${isLarge ? 'text-[15.5px]' : 'text-[13.5px]'}`}>
                  <span className="text-zinc-600 shrink-0">Time zone</span>
                  <span className="font-semibold text-[#17171A] text-right">{timezoneDisplay}</span>
                </div>
                <div className={`flex items-center justify-between gap-2 ${isLarge ? 'text-[15.5px]' : 'text-[13.5px]'}`}>
                  <span className="text-zinc-600 shrink-0">Current area</span>
                  <span className="font-semibold text-[#146C4B] text-right">
                    {profile.currentLocation?.label || 'Not shared'}
                  </span>
                </div>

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
                      className={`flex-1 min-h-[44px] px-4 rounded-full bg-[#146C4B] hover:bg-[#0F553B] disabled:opacity-60 text-white font-semibold flex items-center justify-center gap-2 transition ${
                        isLarge ? 'text-[15.5px]' : 'text-[14px]'
                      }`}
                    >
                      {locBusy ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Checking…</span>
                        </>
                      ) : (
                        <>
                          <MapPin className="w-4 h-4" />
                          <span>{profile.currentLocation ? 'Update location' : 'Use my location'}</span>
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
                        className={`min-h-[44px] px-4 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold transition ${
                          isLarge ? 'text-[15px]' : 'text-[13.5px]'
                        }`}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Home City with Explicit Inline Save + Auto-Save on Blur / Navigation (zero silent data loss!) */}
              <form onSubmit={(e) => void handleSaveHomeCity(e)} className="space-y-1.5">
                <label
                  htmlFor="haven-home-city"
                  className={`block font-semibold text-[#17171A] ${isLarge ? 'text-[16px]' : 'text-[14px]'}`}
                >
                  Home city (optional)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="haven-home-city"
                    type="text"
                    value={homeLocation}
                    onChange={(e) => setHomeLocation(e.target.value)}
                    onBlur={() => {
                      if (homeLocationDirty) void flushHomeCityIfDirty({ showToast: true });
                    }}
                    placeholder="e.g. Tulsa, OK"
                    maxLength={120}
                    className={`flex-1 min-w-0 px-4 py-3 rounded-2xl bg-white border border-black/[0.15] focus:border-[#146C4B] text-[#17171A] placeholder:text-zinc-500 outline-none transition ${
                      isLarge ? 'text-[17px]' : 'text-[16px]'
                    }`}
                  />
                  {homeLocationDirty && (
                    <button
                      type="submit"
                      disabled={homeSaving}
                      onMouseDown={(e) => e.preventDefault()}
                      className={`min-h-[48px] px-4 rounded-2xl bg-[#146C4B] hover:bg-[#0F553B] disabled:opacity-60 text-white font-semibold shrink-0 transition ${
                        isLarge ? 'text-[15.5px]' : 'text-[14px]'
                      }`}
                    >
                      {homeSaving ? 'Saving…' : 'Save'}
                    </button>
                  )}
                </div>
              </form>
            </section>
          </div>
        )}

        {/* TAB 2: HISTORY (Tasks, Approvals, Alerts — zero Memory clutter!) */}
        {activeTab === 'history' && (
          <div className="space-y-4">
            {/* 4 Crisp Proportional Filters: All | Tasks | Approvals | Alerts */}
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'task', label: 'Tasks' },
                  { id: 'approval', label: 'Approvals' },
                  { id: 'alert', label: 'Alerts' },
                ] as const
              ).map((f) => {
                const active = historyFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setHistoryFilter(f.id)}
                    className={`flex-auto min-w-0 min-h-[44px] px-1.5 sm:px-2 rounded-full font-semibold transition whitespace-nowrap ${
                      active
                        ? 'bg-[#18181B] text-white'
                        : 'bg-[#F5F4F0] text-zinc-700 hover:bg-[#EAE8E0]'
                    } ${isLarge ? 'text-[14px]' : 'text-[13.5px]'}`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>

            {groupedHistory.length === 0 ? (
              <div className="rounded-[24px] bg-[#FAF9F6] border border-black/[0.06] py-10 px-5 text-center space-y-2">
                <div className="mx-auto h-11 w-11 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center">
                  <Sparkles className="w-5 h-5" />
                </div>
                <h3 className={`font-semibold text-[#18181B] ${isLarge ? 'text-[18px]' : 'text-[16px]'}`}>
                  No recent history yet
                </h3>
                <p className={`text-zinc-600 leading-relaxed max-w-[340px] mx-auto ${isLarge ? 'text-[15.5px]' : 'text-[14px]'}`}>
                  Tasks, approvals, and alerts from {displayAssistant} will appear here.
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {groupedHistory.map((group) => (
                  <div key={group.label} className="space-y-2">
                    <div className={`px-1 font-semibold text-zinc-600 ${isLarge ? 'text-[14.5px]' : 'text-[12.5px]'}`}>
                      {group.label}
                    </div>
                    <div className="space-y-2">
                      {group.items.map((item) => {
                        const canJumpToChat = Boolean(
                          onJumpToMessage && item.messageId && liveMessageIds.has(item.messageId)
                        );
                        const statusInfo = item.status ? STATUS_BADGE[item.status] : null;

                        const handleClick = () => {
                          if (canJumpToChat && item.messageId) {
                            onJumpToMessage?.(item.messageId);
                          }
                        };

                        const content = (
                          <div className="flex items-start gap-3">
                            <div className="h-10 w-10 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0 mt-0.5">
                              <ActivityRowIcon icon={item.icon} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-start justify-between gap-2">
                                <span className={`font-semibold text-[#18181B] leading-snug break-words min-w-0 ${isLarge ? 'text-[16.5px]' : 'text-[15px]'}`}>
                                  {item.title}
                                </span>
                                <span className={`text-zinc-600 whitespace-nowrap shrink-0 mt-0.5 ${isLarge ? 'text-[13.5px]' : 'text-[12px]'}`}>
                                  {formatHistoryTime(item.timestamp)}
                                </span>
                              </div>
                              {item.detail && (
                                <p className={`text-zinc-600 leading-snug mt-1 line-clamp-2 break-words ${isLarge ? 'text-[15px]' : 'text-[13.5px]'}`}>
                                  {item.detail}
                                </p>
                              )}
                              {(statusInfo || item.privacyTag) && (
                                <div className="flex items-center gap-1.5 flex-wrap mt-2">
                                  {statusInfo && (
                                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[12px] font-semibold ${statusInfo.cls}`}>
                                      {statusInfo.label}
                                    </span>
                                  )}
                                  {item.privacyTag && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white border border-black/[0.07] text-[12px] font-medium text-[#174A38]">
                                      <Lock className="w-3 h-3 text-[#146C4B]" />
                                      <span>{item.privacyTag}</span>
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                            {canJumpToChat && (
                              <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0 mt-2.5" />
                            )}
                          </div>
                        );

                        if (canJumpToChat) {
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={handleClick}
                              className="w-full text-left rounded-[20px] bg-[#FAF9F6] hover:bg-[#F3F1EA] border border-black/[0.07] p-3.5 transition"
                            >
                              {content}
                            </button>
                          );
                        }

                        return (
                          <div
                            key={item.id}
                            className="rounded-[20px] bg-[#FAF9F6] border border-black/[0.07] p-3.5"
                          >
                            {content}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: GOALS & IDEAS (Plain-text Goals + Relevant Ideas) */}
        {activeTab === 'goals' && (
          <MemoryView
            items={memory}
            ideas={ideas}
            ideasLoading={ideasLoading}
            ideasError={ideasError}
            ideasInvalidationSeq={ideasInvalidationSeq}
            assistantName={displayAssistant}
            largeText={isLarge}
            focusMemoryId={effectiveFocusMemoryId}
            onClearFocusMemory={() => {
              setInternalFocusMemoryId(null);
              onClearFocusMemory?.();
            }}
            onAdd={onAddMemory}
            onUpdate={onUpdateMemory}
            onDelete={onDeleteMemory}
            onLoadIdeas={onLoadIdeas}
            onRefreshIdeas={onRefreshIdeas}
            onDismissIdea={onDismissIdea}
            onRunIdea={onRunIdea}
            onStartChatWithPrompt={onStartChatWithPrompt}
            onSendChatPrompt={onSendChatPrompt}
          />
        )}

        {/* TAB 4: HOW I THINK (Dedicated, 100% Customizable by Talking to Haven!) */}
        {activeTab === 'mind' && (
          <div className="space-y-4">
            {/* Plain-Text Conversational Customization Box */}
            <form
              onSubmit={handleSubmitMindPrompt}
              className="rounded-[24px] bg-[#FAF9F6] border border-black/[0.07] p-4 space-y-3"
            >
              <div className="space-y-1">
                <label
                  htmlFor="hub-mind-input"
                  className={`block font-semibold text-[#18181B] ${isLarge ? 'text-[18px]' : 'text-[16px]'}`}
                >
                  How {displayAssistant} thinks
                </label>
                <p className={`text-zinc-600 leading-relaxed ${isLarge ? 'text-[15px]' : 'text-[13.5px]'}`}>
                  Everything here is customizable — just tell {displayAssistant} how you want it to talk, alert you, or double-check things.
                </p>
              </div>

              <textarea
                id="hub-mind-input"
                ref={mindInputRef}
                rows={2}
                value={mindDraft}
                onChange={(e) => {
                  setMindDraft(e.target.value);
                  if (mindError) setMindError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleSubmitMindPrompt();
                  }
                }}
                placeholder={`e.g. Keep answers under 3 sentences, don’t use emojis, or always talk to me in Spanish…`}
                className={`w-full min-h-[74px] px-4 py-3 rounded-2xl bg-white border border-black/[0.13] focus:border-[#1D6F52] text-[#18181B] placeholder:text-zinc-500 outline-none resize-none transition ${
                  isLarge ? 'text-[17px]' : 'text-[15.5px]'
                }`}
              />

              <div className="flex flex-wrap gap-1.5">
                {MIND_CHAT_STARTERS.map((st) => {
                  const activeStart = mindDraft.trim().toLowerCase().startsWith(st.text.trim().toLowerCase());
                  return (
                    <button
                      key={st.label}
                      type="button"
                      onClick={() => handleMindStarterClick(st.text)}
                      className={`min-h-[44px] px-3.5 py-2 rounded-full text-[13.5px] font-semibold border transition ${
                        activeStart
                          ? 'bg-[#18181B] text-white border-[#18181B]'
                          : 'bg-white text-[#18181B] border-black/[0.09] hover:border-[#1D6F52]/50 hover:bg-[#EEF6F1]/60'
                      }`}
                    >
                      {st.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={!mindDraft.trim()}
                  className="min-h-[44px] px-5 rounded-full bg-[#18181B] hover:bg-[#1D6F52] disabled:opacity-45 text-white text-[14.5px] font-semibold inline-flex items-center gap-1.5 transition"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Tell {displayAssistant}</span>
                </button>
              </div>

              {mindError && <p className="text-[13.5px] font-medium text-rose-700">{mindError}</p>}
            </form>

            {/* Live Customizable Guide Cards */}
            <div className="space-y-2.5">
              {guides.map((g) => {
                const sectionRules = g.section ? customRulesBySection[g.section] : [];
                const isOpen = openGuideIds.has(g.id);
                const hasLiveDoc = brainNotePaths.has(g.path.toUpperCase());
                const isConfirmingReset = g.section ? confirmResetSection === g.section : false;

                return (
                  <section
                    key={g.id}
                    className="rounded-[22px] bg-[#FAF9F6] border border-black/[0.07] overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => toggleGuideOpen(g.id)}
                      aria-expanded={isOpen}
                      className="w-full min-h-[60px] p-4 text-left flex items-start gap-3 hover:bg-[#F3F1EA]/70 transition"
                    >
                      <span className="h-9 w-9 rounded-2xl bg-[#EEF6F1] text-[#146C4B] flex items-center justify-center shrink-0 mt-0.5">
                        {g.icon}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap min-w-0">
                            <span className={`font-semibold text-[#18181B] ${isLarge ? 'text-[17px]' : 'text-[15.5px]'}`}>
                              {g.title}
                            </span>
                            {sectionRules.length > 0 && (
                              <span className="px-2 py-0.5 rounded-full bg-[#EEF6F1] text-[#174A38] text-[12px] font-semibold">
                                {sectionRules.length} custom
                              </span>
                            )}
                          </div>
                          <ChevronDown
                            className={`w-4 h-4 text-zinc-500 shrink-0 transition-transform ${
                              isOpen ? 'rotate-180' : ''
                            }`}
                          />
                        </div>
                        <p className={`text-zinc-600 leading-snug mt-0.5 ${isLarge ? 'text-[14.5px]' : 'text-[13.5px]'}`}>
                          {g.summary}
                        </p>
                      </div>
                    </button>

                    {isOpen && (
                      <div className="px-4 pb-4 pt-3 border-t border-black/[0.06] space-y-3 bg-white/60">
                        {/* User's Active Custom Preferences for this section */}
                        {g.section && sectionRules.length > 0 && (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <span className="text-[12.5px] font-semibold text-[#174A38]">
                                Your custom preferences
                              </span>
                              {onResetCustomRules && (
                                isConfirmingReset ? (
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={resettingSection === g.section}
                                      onClick={() => setConfirmResetSection(null)}
                                      className="min-h-[44px] px-3 rounded-full bg-[#F4F3EE] text-zinc-700 text-[13px] font-medium"
                                    >
                                      Keep
                                    </button>
                                    <button
                                      type="button"
                                      disabled={resettingSection === g.section}
                                      onClick={() => void handleResetSection(g.section!)}
                                      className="min-h-[44px] px-3.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[13px] font-semibold"
                                    >
                                      {resettingSection === g.section ? 'Resetting…' : 'Reset'}
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmResetSection(g.section!)}
                                    className="min-h-[44px] px-2.5 rounded-full text-[13px] font-medium text-zinc-600 hover:text-zinc-900 hover:bg-[#F4F3EE] inline-flex items-center gap-1 transition"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                    <span>Reset</span>
                                  </button>
                                )
                              )}
                            </div>

                            <div className="space-y-1.5">
                              {sectionRules.map((rule) => {
                                const isConfirming = confirmDeleteRuleId === rule.id;
                                const isDeleting = deletingRuleIds.has(rule.id);
                                return (
                                  <div
                                    key={rule.id}
                                    className="rounded-2xl bg-[#EEF6F1] border border-[#146C4B]/20 px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap"
                                  >
                                    <p className={`text-[#174A38] font-medium leading-snug break-words min-w-0 flex-1 ${isLarge ? 'text-[15.5px]' : 'text-[14px]'}`}>
                                      {rule.text}
                                    </p>
                                    {onDeleteCustomRule && (
                                      isConfirming ? (
                                        <div className="flex items-center gap-1.5 shrink-0">
                                          <button
                                            type="button"
                                            disabled={isDeleting}
                                            onClick={() => setConfirmDeleteRuleId(null)}
                                            className="min-h-[44px] px-3 rounded-full bg-white text-zinc-700 text-[13px] font-medium"
                                          >
                                            Keep
                                          </button>
                                          <button
                                            type="button"
                                            disabled={isDeleting}
                                            onClick={() => void handleDeleteRule(rule.id)}
                                            className="min-h-[44px] px-3 rounded-full bg-rose-600 text-white text-[13px] font-semibold"
                                          >
                                            Remove
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          disabled={isDeleting}
                                          onClick={() => setConfirmDeleteRuleId(rule.id)}
                                          className="h-11 w-11 -mr-1.5 rounded-full text-[#174A38]/70 hover:text-rose-700 hover:bg-white/80 flex items-center justify-center transition shrink-0"
                                          aria-label={`Remove preference: ${rule.text}`}
                                          title="Remove preference"
                                        >
                                          <Trash2 className="w-4 h-4" />
                                        </button>
                                      )
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Plain-English Built-in Defaults */}
                        <div className="space-y-1.5">
                          {g.section && (
                            <span className="text-[12px] font-semibold text-zinc-500">
                              Built-in defaults
                            </span>
                          )}
                          <ul className="space-y-1.5 pl-4 list-disc marker:text-[#1D6F52]">
                            {g.defaultBullets.map((line, i) => (
                              <li
                                key={`${g.id}-b-${i}`}
                                className={`text-zinc-700 leading-relaxed ${isLarge ? 'text-[15.5px]' : 'text-[13.5px]'}`}
                              >
                                {line}
                              </li>
                            ))}
                          </ul>
                        </div>

                        {/* Actions: Customize in Chat + Read full guide */}
                        <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                          {g.customizePrompt && onStartChatWithPrompt ? (
                            <button
                              type="button"
                              onClick={() => onStartChatWithPrompt(g.customizePrompt!)}
                              className="min-h-[44px] px-4 rounded-full bg-[#EEF6F1] hover:bg-[#DDEEE4] text-[#174A38] text-[13.5px] font-semibold inline-flex items-center gap-1.5 transition"
                            >
                              <MessageCircle className="w-4 h-4" />
                              <span>Customize in chat</span>
                            </button>
                          ) : (
                            <span />
                          )}

                          {onOpenBrainInspector && hasLiveDoc && (
                            <button
                              type="button"
                              onClick={() => onOpenBrainInspector(g.path)}
                              className="min-h-[44px] px-3 rounded-full text-zinc-600 hover:text-[#146C4B] hover:bg-[#F4F3EE] text-[13px] font-medium inline-flex items-center gap-1.5 transition"
                            >
                              <BookOpen className="w-3.5 h-3.5" />
                              <span>Read full guide</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>

            {organizeNotice && (
              <div className="rounded-xl bg-[#EEF6F1] border border-[#146C4B]/25 px-3.5 py-2.5 text-[13.5px] font-medium text-[#174A38]">
                {organizeNotice}
              </div>
            )}
            {organizeError && (
              <div className="rounded-xl bg-rose-50 border border-rose-200/70 px-3.5 py-2.5 text-[13.5px] font-medium text-rose-800">
                {organizeError}
              </div>
            )}

            {/* Quiet Maintenance / Raw Text Files Footer */}
            {(onSweepBrain || onOpenBrainInspector) && (
              <div className="pt-2 border-t border-black/[0.06] flex flex-wrap items-center justify-between gap-2">
                {onSweepBrain && (
                  <button
                    type="button"
                    disabled={organizing}
                    onClick={() => void handleOrganizeNow()}
                    className="min-h-[44px] px-3.5 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] text-[#18181B] text-[13.5px] font-semibold inline-flex items-center gap-1.5 transition disabled:opacity-50"
                  >
                    {organizing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#146C4B]" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5 text-[#146C4B]" />
                    )}
                    <span>
                      {organizing
                        ? 'Organizing…'
                        : lastOrganizedLabel
                          ? `Organize memory · ${lastOrganizedLabel}`
                          : 'Organize memory'}
                    </span>
                  </button>
                )}

                {onOpenBrainInspector && (
                  <button
                    type="button"
                    onClick={() => onOpenBrainInspector('MEMORY.md')}
                    className="min-h-[44px] px-3 rounded-full text-zinc-600 hover:text-[#18181B] hover:bg-[#F4F3EE] text-[13px] font-medium inline-flex items-center gap-1.5 transition"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>View text files</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Name & Look Compact Sheet (only opens when tapping Haven's avatar/name or Edit!) */}
      {editIdentityOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#111213]/45 backdrop-blur-[4px] sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingIdentity) setEditIdentityOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Name and Look"
        >
          <form
            onSubmit={(e) => void handleSaveIdentity(e)}
            className="animate-modal w-full sm:max-w-[440px] max-h-[85dvh] bg-white rounded-t-[28px] sm:rounded-[28px] shadow-[0_24px_80px_rgba(0,0,0,0.3)] border border-black/[0.08] flex flex-col overflow-hidden"
          >
            {/* Sheet Header */}
            <div className="px-5 py-4 border-b border-black/[0.07] flex items-center justify-between gap-2 shrink-0">
              <h3 className={`font-semibold text-[#18181B] ${isLarge ? 'text-[20px]' : 'text-[18px]'}`}>
                Name &amp; Look
              </h3>
              <button
                type="button"
                disabled={savingIdentity}
                onClick={() => setEditIdentityOpen(false)}
                className="h-11 w-11 rounded-full bg-[#F4F3EE] hover:bg-[#EAE8E0] text-[#18181B] flex items-center justify-center transition"
                aria-label="Close Name and Look"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Keyboard-Safe Content */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {/* Compact 3x2 Avatar Grid */}
              <div className="space-y-2.5">
                <div className={`font-semibold text-[#17171A] ${isLarge ? 'text-[16.5px]' : 'text-[14.5px]'}`}>
                  Choose a look
                </div>
                <div className="grid grid-cols-3 gap-2.5">
                  {AVATAR_OPTIONS.map((opt) => {
                    const selected = draftAvatarStyle === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => void handleInstantAvatar(opt.id)}
                        className={`relative rounded-[20px] p-3 min-h-[96px] flex flex-col items-center justify-center text-center transition border-2 ${
                          selected
                            ? 'bg-[#EEF6F1] border-[#146C4B]'
                            : 'bg-[#F7F5F0] border-black/[0.05] hover:border-black/[0.16]'
                        }`}
                      >
                        {selected && (
                          <span className="absolute top-2 right-2 h-5 w-5 rounded-full bg-[#146C4B] text-white flex items-center justify-center">
                            <Check className="w-3 h-3 stroke-[2.8]" />
                          </span>
                        )}
                        <HavenAvatar size="md" styleVariant={opt.id} mood="idle" />
                        <span className={`font-semibold text-[#17171A] mt-2 ${isLarge ? 'text-[14.5px]' : 'text-[13px]'}`}>
                          {opt.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Names */}
              <div className="space-y-3.5">
                <div className="space-y-1.5">
                  <label
                    htmlFor="hub-assistant-name"
                    className={`block font-semibold text-[#17171A] ${isLarge ? 'text-[16.5px]' : 'text-[14.5px]'}`}
                  >
                    Assistant’s name
                  </label>
                  <input
                    id="hub-assistant-name"
                    type="text"
                    value={draftAssistantName}
                    onChange={(e) => setDraftAssistantName(e.target.value)}
                    placeholder="Haven"
                    maxLength={32}
                    className={`w-full px-4 py-3 rounded-2xl bg-[#FAF9F6] border border-black/[0.15] focus:border-[#146C4B] text-[#17171A] outline-none transition ${
                      isLarge ? 'text-[18px]' : 'text-[16px]'
                    }`}
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="hub-user-name"
                    className={`block font-semibold text-[#17171A] ${isLarge ? 'text-[16.5px]' : 'text-[14.5px]'}`}
                  >
                    What should {draftAssistantName.trim() || 'Haven'} call you?
                  </label>
                  <input
                    id="hub-user-name"
                    type="text"
                    value={draftUserName}
                    onChange={(e) => setDraftUserName(e.target.value)}
                    placeholder="e.g. Margaret, Michael, Mom"
                    maxLength={40}
                    className={`w-full px-4 py-3 rounded-2xl bg-[#FAF9F6] border border-black/[0.15] focus:border-[#146C4B] text-[#17171A] outline-none transition ${
                      isLarge ? 'text-[18px]' : 'text-[16px]'
                    }`}
                  />
                </div>
              </div>
            </div>

            {/* Sticky Bottom Save Button */}
            <div className="shrink-0 px-5 py-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] bg-white border-t border-black/[0.07]">
              <button
                type="submit"
                disabled={savingIdentity}
                className={`w-full min-h-[50px] rounded-full bg-[#17171A] hover:bg-[#146C4B] disabled:opacity-60 text-white font-semibold transition flex items-center justify-center gap-2 ${
                  isLarge ? 'text-[17px]' : 'text-[15.5px]'
                }`}
              >
                <Check className="w-4 h-4 stroke-[2.5]" />
                <span>{savingIdentity ? 'Saving…' : 'Save'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
