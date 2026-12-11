import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import type {
  ActivityCategory,
  ActivityIcon,
  ActivityItem,
  ActivityStatus,
  ChatMessage,
} from './types.js';

const ACTIVITY_SALT = 'haven-activity-history-salt-v1';
const MAX_ACTIVITY_ITEMS = 100;

export interface RecordActivityInput {
  category: ActivityCategory;
  icon: ActivityIcon;
  title: string;
  detail?: string;
  status?: ActivityStatus;
  privacyTag?: string;
  messageId?: string;
  memoryId?: string;
  dedupeKey?: string;
  timestamp?: string;
}

const VALID_CATEGORIES = new Set<ActivityCategory>(['task', 'approval', 'alert', 'memory']);
const VALID_ICONS = new Set<ActivityIcon>([
  'calendar',
  'email',
  'web',
  'bank',
  'reminder',
  'alert',
  'memory',
  'organize',
  'approval',
  'backup',
  'app',
]);
const VALID_STATUSES = new Set<ActivityStatus>([
  'done',
  'approved',
  'declined',
  'ignored',
  'snoozed',
  'auto',
]);

// Non-\b boundary patterns with strictly bounded quantifiers (zero ReDoS) so Markdown wrappers,
// nested emphasis, glued/hyphenated emails, JSON quotes, snake_case/kebab-case keys, and alphanumeric 2FA codes NEVER bypass scrubbing!
const UNICODE_HSPACE_RE = /[\u00A0\u202F\u2007\u2009\u200A]/g;
const SEALED_OR_REDACTED_RE = /\[(?:SEALED|REDACTED)[^\[\]\n]{0,120}\]/gi;
const ACT_PREP_QUAL =
  "(?:[ \\t]{1,3}(?:for|on|to|at|of)(?:[ \\t]{1,3}(?!(?:is|are|was|were)\\b)[A-Za-z0-9][A-Za-z0-9'&._-]{0,23}){1,4})?";
const ACT_BENIGN_PROSE =
  "(?:saved|stored|safe|kept|locked|located|written|backed[ \\t]+up|missing|forgotten|required|updated|changed|cleared|deleted|removed|active|enabled|disabled|set|ready|created|copied|confirmed|verified|encrypted|private|protected|needed|valid|invalid|wrong|incorrect|expired|configured|never|don't|do|keep|please|remember|use|make|check|change|update|reset|enter|type|it|it's|this|that|you|your|we|i|not|no|none|in|on|at|to|for|with|from|will|can|should|must)";
const ACT_SOFT_ASSIGN_OP = `(?:is(?:[ \\t]{0,2}[:=]|(?=[ \\t]{1,4}(?!\\s|${ACT_BENIGN_PROSE}(?=$|[\\s.,;?—–)\\]}<>]))))|[:=]|(?:[—–]|(?<=[ \\t])-(?=[ \\t]))(?=[ \\t]{0,4}(?!\\s|${ACT_BENIGN_PROSE}(?=$|[\\s.,;?—–)\\]}<>]))))`;
const ACT_NUM_ASSIGN_OP = '(?:is(?:[ \\t]{0,2}[:=]|(?=[ \\t]))|[:=]|[—–]|(?<=[ \\t])-(?=[ \\t]))';
const SECRET_KEY_CORE =
  '(?:password|passcode|passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|login)[ \\t_-]{1,3}code|otp|routing(?:[ \\t_-]{0,3}(?:number|#|no\\.?))?|account[ \\t_-]{0,3}(?:number|#|no\\.?)|card[ \\t_-]{0,3}(?:number|#|no\\.?)|ssn|social[ \\t_-]{1,3}security(?:[ \\t_-]{1,3}number)?|api[ \\t_-]{0,3}key|secret(?:[ \\t_-]{0,3}key)?|(?:access|refresh|auth|id)[ \\t_-]{0,3}token|bearer)';
const INNER_WRAPPED_SECRET_RE = new RegExp(
  `(^|[^A-Za-z0-9])(${SECRET_KEY_CORE}${ACT_PREP_QUAL}[ \\t]{0,4}${ACT_SOFT_ASSIGN_OP}[ \\t]{0,4})(\\S[\\s\\S]*)$`,
  'i'
);
const INNER_WRAPPED_NUMERIC_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:(?:account|routing|card)(?:[ \\t_-]{0,3}(?:#|no\\.?|number)${ACT_PREP_QUAL}[ \\t]{0,3}${ACT_NUM_ASSIGN_OP}?[ \\t]{0,3}|${ACT_PREP_QUAL}[ \\t]{0,3}${ACT_NUM_ASSIGN_OP}[ \\t]{0,3}|[ \\t]{1,3})|(?:ssn|social[ \\t_-]{1,3}security(?:[ \\t_-]{1,3}number)?|passcode|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login)[ \\t_-]{1,3}code|otp)${ACT_PREP_QUAL}(?:[ \\t]{0,3}(?:${ACT_NUM_ASSIGN_OP}|#)[ \\t]{0,3}|[ \\t]{1,3})))((?:[A-Z]{1,3}-)?[•\\d][•\\d \\t\\u00A0\\u202F\\u2011\\u2212–—.-]{1,32}[•\\d][\\s\\S]*)$`,
  'i'
);
const INNER_WRAPPED_OTP_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:(?:(?:verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login|security)[ \\t_-]{1,3}code|otp)${ACT_PREP_QUAL}(?:[ \\t]{0,3}(?:${ACT_NUM_ASSIGN_OP}|#)[ \\t]{0,3}|[ \\t]{1,3})|(?:account|routing)(?:[ \\t_-]{0,3}(?:#|no\\.?|number)${ACT_PREP_QUAL}[ \\t]{0,3}${ACT_NUM_ASSIGN_OP}?[ \\t]{0,3}|${ACT_PREP_QUAL}[ \\t]{0,3}${ACT_NUM_ASSIGN_OP}[ \\t]{0,3})))((?=[A-Za-z0-9-]{0,19}\\d)[A-Za-z0-9][A-Za-z0-9-]{3,19}[\\s\\S]*)$`,
  'i'
);
const WRAPPED_SPAN_REGEXES: RegExp[] = [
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
// Single-quote spans require non-alphanumeric boundaries so apostrophes like "I've" or "Mom's" never act as delimiters!
const SINGLE_QUOTED_SPAN_RE =
  /(^|[^A-Za-z0-9])'((?:[^'\n]|(?<=[A-Za-z])'(?=[A-Za-z])){3,160})'(?=$|[^A-Za-z0-9])/g;

function buildActivityMarkdownShadow(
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

function extendActivitySpanIfMarkdownWrapped(text: string, start: number, end: number): { start: number; end: number } {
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

function scrubWrappedSecretSpans(text: string): string {
  let out = text;
  const scrubInner = (full: string, lead: string, inner: string): string => {
    const matchStart = (target: string): number => {
      for (const re of [INNER_WRAPPED_SECRET_RE, INNER_WRAPPED_NUMERIC_RE, INNER_WRAPPED_OTP_RE]) {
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
      const { stripped, origIdx } = buildActivityMarkdownShadow(inner, stripUnderscores);
      const shadowIdx = matchStart(stripped);
      if (shadowIdx >= 0) {
        const cutAt = shadowIdx > 0 ? origIdx[shadowIdx - 1] + 1 : 0;
        return `${lead}${inner.slice(0, cutAt)}••••`;
      }
    }
    return full;
  };
  for (const re of WRAPPED_SPAN_REGEXES) {
    out = out.replace(re, (full, _delim: string, inner: string) => scrubInner(full, '', inner));
  }
  out = out.replace(SINGLE_QUOTED_SPAN_RE, (full, lead: string, inner: string) => scrubInner(full, lead, inner));
  return out;
}

const ACCT_NUMERIC_ASSIGN_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:account|routing|card)[*_\`"'“”‘’\\]]{0,4}(?:[ \\t_-]{0,3}(?:#|no\\.?|number)[*_\`"'“”‘’\\]]{0,4}${ACT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${ACT_NUM_ASSIGN_OP})?|${ACT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${ACT_NUM_ASSIGN_OP})[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}[*_\`"'“”‘’\\]]{0,4})([•\\d][•\\d \\t\\u00A0\\u202F\\u2011\\u2212–—.*_\`-]{1,56}[•\\d])`,
  'gi'
);
const ACCT_ALNUM_ASSIGN_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:account|routing)[*_\`"'“”‘’\\]]{0,4}(?:[ \\t_-]{0,3}(?:#|no\\.?|number)[*_\`"'“”‘’\\]]{0,4}${ACT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${ACT_NUM_ASSIGN_OP})?|${ACT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${ACT_NUM_ASSIGN_OP})[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}[*_\`"'“”‘’\\]]{0,4})((?=[A-Za-z0-9-]{0,19}\\d)[A-Za-z0-9][A-Za-z0-9-]{4,19})(?=$|[^A-Za-z0-9-])`,
  'gi'
);
const BARE_ACCT_ALNUM_RE =
  /(^|[^A-Za-z0-9])((?:account|routing)[*_`"'“”‘’\]]{0,4}[ \t]{1,3}[*_`"'“”‘’\]]{0,4})((?=(?:[A-Za-z-]{0,18}\d){2})[A-Za-z0-9][A-Za-z0-9-]{4,19})(?=$|[^A-Za-z0-9-])/gi;
const CODE_NUMERIC_ASSIGN_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:ssn|social[ \\t_-]{1,3}security(?:[ \\t_-]{1,3}number)?|passcode|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login)[ \\t_-]{1,3}code|otp)[*_\`"'“”‘’\\]]{0,4}${ACT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${ACT_NUM_ASSIGN_OP}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}|[ \\t]{0,3}#[ \\t]{0,3}|[ \\t]{1,3})[*_\`"'“”‘’\\]]{0,4})((?:[A-Z]{1,3}-)?[•\\d][•\\d \\t\\u00A0\\u202F\\u2011\\u2212–—.*_\`-]{1,32}[•\\d])`,
  'gi'
);
const OTP_ALNUM_ASSIGN_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:(?:verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login|security)[ \\t_-]{1,3}code|otp)[*_\`"'“”‘’\\]]{0,4}${ACT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${ACT_NUM_ASSIGN_OP}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}|[ \\t]{0,3}#[ \\t]{0,3}|[ \\t]{1,3})[*_\`"'“”‘’\\]]{0,4})((?=[A-Za-z0-9-]{0,11}\\d)[A-Za-z0-9][A-Za-z0-9-]{3,11})(?=$|[^A-Za-z0-9-])`,
  'gi'
);
const BARE_ACCT_NUMERIC_RE =
  /(^|[^A-Za-z0-9])((?:account|routing|card)[*_`"'“”‘’\]]{0,4}[ \t]{1,3}[*_`"'“”‘’\]]{0,4})([•\d](?:[ \t\u00A0\u202F\u2011\u2212–—.*_`-]{0,4}[•\d]){4,18})(?=$|[^A-Za-z0-9])/gi;
const PHRASE_MULTIWORD_ASSIGN_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}phrase)[*_\`"'“”‘’\\]]{0,4}${ACT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${ACT_SOFT_ASSIGN_OP}(?:[*_\`"'“”‘’\\]]{1,4}[ \\t]{1,3}|[ \\t]{0,3}))((?!\\s|["'“‘\`*_])[^\\s\\r\\n.,;!?—–)\\]}<>][^\\r\\n.,;!?—–)\\]}<>]{1,119}(?=$|[\\r\\n.,;!?—–)\\]}<>]))`,
  'gi'
);
const MULTILINE_COLONLESS_PHRASE_RE = new RegExp(
  `(^|\\r?\\n)([ \\t]{0,32}(?:[-*•][ \\t]{1,3})?[*_\`"'“”‘’\\[]{0,4}(?:(?!(?:change|update|reset|forgot|forget|recover|renew|check|review|setup|rotate|enable|disable|talk|ask|call|visit|schedule|remind)\\b)[A-Za-z0-9'-]{1,20}[ \\t]{1,3}){0,2}(?:passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}phrase)${ACT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,4}(?:\\r?\\n[ \\t]{0,32}){1,2})((?!(?:show|hide|forgot|reset|change|update|enter|type|confirm|verify|sign|log|continue|submit|required|optional|next|back|cancel|remember|use|keep|create|choose|new|current|old|saved|stored|safe|kept|locked|missing|forgotten|written)\\b)[^\\r\\n.,;!?—–)\\]}<>]{2,120}(?=$|[\\r\\n.,;!?—–)\\]}<>]))`,
  'gi'
);
const MULTILINE_COLONLESS_SECRET_RE = new RegExp(
  `(^|\\r?\\n)([ \\t]{0,32}(?:[-*•][ \\t]{1,3})?[*_\`"'“”‘’\\[]{0,4}(?:(?!(?:change|update|reset|forgot|forget|recover|renew|check|review|setup|rotate|enable|disable|talk|ask|call|visit|schedule|remind)\\b)[A-Za-z0-9'-]{1,20}[ \\t]{1,3}){0,2}(?:password|passcode|passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|api[ \\t_-]{0,3}key|secret[ \\t_-]{0,3}key|(?:access|refresh|auth|id)[ \\t_-]{0,3}token)${ACT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,4}(?:\\r?\\n[ \\t]{0,32}){1,2})((?!(?:show|hide|forgot|reset|change|update|enter|type|confirm|verify|sign|log|continue|submit|required|optional|next|back|cancel|remember|use|keep|create|choose|new|current|old|your|my|the|a|an|is|was|will|must|should|cannot|can't)\\b)(?:(?:"[^"\\n]{1,120}"|'(?:[^'\\n]|(?<=[A-Za-z])'(?=[A-Za-z])){1,120}'|“[^”\\n]{1,120}”|‘[^’\\n]{1,120}’|\`[^\`\\n]{1,120}\`|\\*\\*\\*(?:(?!\\*\\*\\*)[^\\n]){1,120}\\*\\*\\*|\\*(?:\\*\\*(?:(?!\\*\\*)[^\\n]){1,60}\\*\\*|[^*\\n]){1,120}(?<!\\*)\\*(?!\\*)|\\*\\*(?:(?!\\*\\*)[^\\n]){1,120}\\*\\*|_(?:__(?:(?!__)[^\\n]){1,60}__|[^_\\n]){1,120}(?<!_)_(?!_)|__(?:(?!__)[^\\n]){1,120}__)(?:[^\\s]{0,32}[^\\s.,;!?—–:/\\)\\]}<>])?(?=$|[\\s.,;!?—–:/\\)\\]}<>]|[*_]{1,3}(?=$|[\\s.,;!?—–:/\\)\\]}<>]))|(?![*_\`#>]{1,12}(?:\\s|$))[^\\s]{0,255}[^\\s.,;!?—–}]))`,
  'gi'
);
const SECRET_ASSIGNMENT_RE = new RegExp(
  `(^|[^A-Za-z0-9])((?:password|passcode|passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|login)[ \\t_-]{1,3}code|otp|routing[ \\t_-]{0,3}(?:number|#|no\\.?)|account[ \\t_-]{0,3}(?:number|#|no\\.?)|api[ \\t_-]{0,3}key|secret(?:[ \\t_-]{0,3}key)?|(?:access|refresh|auth|id)[ \\t_-]{0,3}token|bearer)[*_\`"'“”‘’\\]]{0,4}${ACT_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${ACT_SOFT_ASSIGN_OP}(?:[*_\`"'“”‘’\\]]{1,4}[ \\t]{1,3}|[*_\\]]{1,3}(?=["'“‘\`_])|\`{1,2}(?=["'“‘*_])|["'”’](?=["'“‘\`*_])|[ \\t]{0,3}))((?:(?:"[^"\\n]{1,120}"|'(?:[^'\\n]|(?<=[A-Za-z])'(?=[A-Za-z])){1,120}'|“[^”\\n]{1,120}”|‘[^’\\n]{1,120}’|\`[^\`\\n]{1,120}\`|\\*\\*\\*(?:(?!\\*\\*\\*)[^\\n]){1,120}\\*\\*\\*|\\*(?:\\*\\*(?:(?!\\*\\*)[^\\n]){1,60}\\*\\*|[^*\\n]){1,120}(?<!\\*)\\*(?!\\*)|\\*\\*(?:(?!\\*\\*)[^\\n]){1,120}\\*\\*|_(?:__(?:(?!__)[^\\n]){1,60}__|[^_\\n]){1,120}(?<!_)_(?!_)|__(?:(?!__)[^\\n]){1,120}__)(?:[^\\s]{0,32}[^\\s.,;!?—–:/\\)\\]}<>])?(?=$|[\\s.,;!?—–:/\\)\\]}<>]|[*_]{1,3}(?=$|[\\s.,;!?—–:/\\)\\]}<>]))|(?![*_\`#>]{1,12}(?:\\s|$))[^\\s]{0,255}[^\\s.,;!?—–}]))`,
  'gi'
);
const TOKEN_OR_KEY_RE =
  /(^|[^A-Za-z0-9])((?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|(?:sk|rk)_{1,3}(?:live|test)_{1,3}[A-Za-z0-9]{12,}|gsk_{1,3}[A-Za-z0-9_-]{12,}|ghp_{1,3}[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9._-]{16,}|access-(?:sandbox|development|production)-[A-Za-z0-9-]{12,}|(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|Bearer(?:[ \t]{0,2}[:=][ \t]{0,3}|[ \t]{1,4})[A-Za-z0-9._/+=-]{12,}))/gi;
const CARD_OR_LONG_ACCT_RE =
  /(^|[^A-Za-z0-9])(\d(?:[ \t\u00A0\u202F\u2011\u2212–—.*_`-]{0,4}\d){12,18})(?=$|[^A-Za-z0-9])/g;
const SSN_RE =
  /(^|[^A-Za-z0-9])(\d{3}[*_`]{0,3}[-. \t\u00A0\u202F\u2011\u2212–—]?[*_`]{0,3}\d{2}[*_`]{0,3}[-. \t\u00A0\u202F\u2011\u2212–—]?[*_`]{0,3}\d{4})(?=$|[^A-Za-z0-9])/g;
const EMAIL_RE =
  /(^|[^A-Za-z0-9._%+•-])([A-Za-z0-9._%+•-][A-Za-z0-9._%+•*_`-]{0,96}@(?:[A-Za-z0-9•*_`-]{1,63}\.){1,6}[*_`]{0,3}[A-Za-z](?:[*_`]{0,3}[A-Za-z]){1,23})(?![A-Za-z])/g;

function scrubMarkdownSplitBeforeStrip(text: string, opts?: { preserveEmails?: boolean }): string {
  let out = text;
  const runShadow = (stripUnderscores: boolean) => {
    if (stripUnderscores ? !/[*_`]/.test(out) : !/[*`]/.test(out)) return;
    const { stripped, origIdx } = buildActivityMarkdownShadow(out, stripUnderscores);
    const pending: Array<{ start: number; end: number; replacement: string }> = [];
    const structuredSpecs: Array<[RegExp, string]> = [
      [CARD_OR_LONG_ACCT_RE, '••••'],
      [SSN_RE, '••••'],
      [TOKEN_OR_KEY_RE, '••••'],
      ...(opts?.preserveEmails ? ([] as Array<[RegExp, string]>) : ([[EMAIL_RE, 'an email address']] as Array<[RegExp, string]>)),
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
      ACCT_NUMERIC_ASSIGN_RE,
      ACCT_ALNUM_ASSIGN_RE,
      BARE_ACCT_ALNUM_RE,
      CODE_NUMERIC_ASSIGN_RE,
      OTP_ALNUM_ASSIGN_RE,
      BARE_ACCT_NUMERIC_RE,
      PHRASE_MULTIWORD_ASSIGN_RE,
      SECRET_ASSIGNMENT_RE,
    ]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(stripped)) !== null) {
        const val = m[3];
        if (!val || /^•+$/.test(val)) continue;
        const valStart = m.index + m[1].length + m[2].length;
        const valEnd = valStart + val.length;
        if (valStart < 0 || valEnd > origIdx.length) continue;
        const extended = extendActivitySpanIfMarkdownWrapped(out, origIdx[valStart], origIdx[valEnd - 1] + 1);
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

function applyActivityScrubRegexes(text: string, opts?: { preserveEmails?: boolean }): string {
  // Run wrapped-span + full-sequence numeric/OTP/card/SSN/token/phrase patterns BEFORE generic single-token SECRET_ASSIGNMENT_RE,
  // then run two-stage Markdown shadow scrubbing BEFORE extraScrub so vault PINs can never fragment Markdown-split cards/SSNs/tokens!
  let clean = scrubWrappedSecretSpans(text.replace(SEALED_OR_REDACTED_RE, '••••'))
    .replace(CARD_OR_LONG_ACCT_RE, '$1••••')
    .replace(SSN_RE, '$1••••')
    .replace(TOKEN_OR_KEY_RE, '$1••••');
  clean = scrubMarkdownSplitBeforeStrip(clean, opts)
    .replace(ACCT_NUMERIC_ASSIGN_RE, '$1$2••••')
    .replace(ACCT_ALNUM_ASSIGN_RE, '$1$2••••')
    .replace(BARE_ACCT_ALNUM_RE, '$1$2••••')
    .replace(CODE_NUMERIC_ASSIGN_RE, '$1$2••••')
    .replace(OTP_ALNUM_ASSIGN_RE, '$1$2••••')
    .replace(BARE_ACCT_NUMERIC_RE, '$1$2••••')
    .replace(PHRASE_MULTIWORD_ASSIGN_RE, '$1$2••••')
    .replace(SECRET_ASSIGNMENT_RE, '$1$2••••');
  clean = scrubMarkdownSplitBeforeStrip(clean, opts);
  if (!opts?.preserveEmails) {
    clean = clean.replace(EMAIL_RE, '$1an email address');
  }
  return clean;
}

export function scrubActivityRawText(
  raw: string | undefined,
  extraScrub?: (text: string) => string,
  opts?: { preserveEmails?: boolean }
): string {
  if (!raw || typeof raw !== 'string') return '';
  // Normalize HTML &nbsp; / iOS narrow NBSP / thin spaces upfront BEFORE multiline colonless scrubbing!
  const normalized = raw.replace(UNICODE_HSPACE_RE, ' ');
  // Scrub standalone-line colonless multi-line secrets (e.g. "Password\nTempPass99!", "Recovery phrase\nsunny garden 1958")
  // BEFORE collapsing newlines into spaces!
  const pre = normalized
    .replace(MULTILINE_COLONLESS_PHRASE_RE, '$1$2••••')
    .replace(MULTILINE_COLONLESS_SECRET_RE, '$1$2••••');
  let clean = pre.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const runExtra = (input: string): string => {
    if (!extraScrub) return input;
    try {
      return extraScrub(input);
    } catch {
      return input;
    }
  };
  // Pass 1: scrub full structured PII/secret patterns FIRST, then vault substrings, then defense-in-depth regex pass
  clean = applyActivityScrubRegexes(runExtra(applyActivityScrubRegexes(clean, opts)), opts);
  // Strip Markdown formatting (`*`, `_`, backticks, links, code blocks, heading/blockquote prefixes) WITHOUT destroying `#` inside passwords or account numbers!
  clean = clean
    .replace(/```[\s\S]{0,4000}?```/g, ' ')
    .replace(/\[([^\[\]\n]{1,200})\]\([^)\s\n]{1,500}\)/g, '$1')
    .replace(/(^|\s)[#>]{1,6}(?=\s)/g, '$1')
    .replace(/[*_`]+/g, '');
  // Pass 2: catch secrets split across Markdown formatting (e.g. **Tulsa**#2026!, *My_Pass*_99, pa_ss_word: ...)
  clean = applyActivityScrubRegexes(runExtra(applyActivityScrubRegexes(clean, opts)), opts);
  return clean.replace(/\s+/g, ' ').trim();
}

export function sanitizeActivityText(
  raw: string | undefined,
  maxLen: number,
  extraScrub?: (text: string) => string,
  opts?: { preserveEmails?: boolean }
): string {
  const clean = scrubActivityRawText(raw, extraScrub, opts);
  if (!clean) return '';
  if (clean.length > maxLen) {
    return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
  }
  return clean;
}

function normalizeLoadedActivityItem(
  raw: unknown,
  extraScrub?: (text: string) => string
): ActivityItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id.trim()) return null;
  if (typeof r.timestamp !== 'string' || Number.isNaN(Date.parse(r.timestamp))) return null;
  if (typeof r.category !== 'string' || !VALID_CATEGORIES.has(r.category as ActivityCategory)) return null;
  if (typeof r.icon !== 'string' || !VALID_ICONS.has(r.icon as ActivityIcon)) return null;
  if (typeof r.title !== 'string') return null;

  const title = sanitizeActivityText(r.title, 120, extraScrub);
  if (!title) return null;

  const detail =
    typeof r.detail === 'string'
      ? sanitizeActivityText(r.detail, 180, extraScrub) || undefined
      : undefined;
  const privacyTag =
    typeof r.privacyTag === 'string'
      ? sanitizeActivityText(r.privacyTag, 60, extraScrub) || undefined
      : undefined;
  const status =
    typeof r.status === 'string' && VALID_STATUSES.has(r.status as ActivityStatus)
      ? (r.status as ActivityStatus)
      : undefined;
  const messageId = typeof r.messageId === 'string' && r.messageId.trim() ? r.messageId.trim() : undefined;
  const memoryId = typeof r.memoryId === 'string' && r.memoryId.trim() ? r.memoryId.trim() : undefined;
  const dedupeKey = typeof r.dedupeKey === 'string' && r.dedupeKey.trim() ? r.dedupeKey.trim() : undefined;

  return {
    id: r.id.trim(),
    timestamp: r.timestamp,
    category: r.category as ActivityCategory,
    icon: r.icon as ActivityIcon,
    title,
    ...(detail ? { detail } : {}),
    ...(status ? { status } : {}),
    ...(privacyTag ? { privacyTag } : {}),
    ...(messageId ? { messageId } : {}),
    ...(memoryId ? { memoryId } : {}),
    ...(dedupeKey ? { dedupeKey } : {}),
  };
}

/**
 * Encrypted per-workspace activity history ring buffer (.haven-activity.enc).
 * Stores up to 100 plain-English everyday milestones so users can see recent
 * things Haven helped with across restarts and .haven Recovery Backups.
 */
export class EncryptedActivityStore {
  private readonly filePath: string;
  private readonly extraScrub?: (text: string) => string;
  private items: ActivityItem[] = [];
  private listeners = new Set<(items: ActivityItem[]) => void>();

  constructor(dataDir: string, extraScrub?: (text: string) => string) {
    this.filePath = path.resolve(dataDir, '.haven-activity.enc');
    this.extraScrub = extraScrub;
    this.loadFromDisk();
  }

  scrubRaw(text: string | undefined): string {
    return scrubActivityRawText(text, this.extraScrub);
  }

  onChange(listener: (items: ActivityItem[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    const snap = this.list();
    for (const l of this.listeners) {
      try {
        l(snap);
      } catch {
        // ignore listener failure
      }
    }
  }

  private loadFromDisk() {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.items = [];
        return;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = decryptAesGcmJson<unknown>(raw, ACTIVITY_SALT);
      if (Array.isArray(parsed)) {
        const cleaned: ActivityItem[] = [];
        for (const entry of parsed) {
          const normalized = normalizeLoadedActivityItem(entry, this.extraScrub);
          if (normalized) cleaned.push(normalized);
          if (cleaned.length >= MAX_ACTIVITY_ITEMS) break;
        }
        this.items = cleaned;
      } else {
        this.items = [];
      }
    } catch {
      this.items = [];
    }
  }

  private persist() {
    try {
      const encrypted = encryptAesGcmJson(this.items, ACTIVITY_SALT);
      writeFileSafe(this.filePath, encrypted);
    } catch (err) {
      console.error('[ActivityStore] Failed to persist encrypted activity log:', err);
    }
  }

  list(): ActivityItem[] {
    return this.items.map((item) => ({ ...item }));
  }

  reloadFromDisk(opts?: { silent?: boolean }): ActivityItem[] {
    this.loadFromDisk();
    if (!opts?.silent) this.emit();
    return this.list();
  }

  record(input: RecordActivityInput): ActivityItem | null {
    const title = sanitizeActivityText(input.title, 120, this.extraScrub);
    if (!title) return null;
    const detail = sanitizeActivityText(input.detail, 180, this.extraScrub) || undefined;
    const privacyTag = sanitizeActivityText(input.privacyTag, 60, this.extraScrub) || undefined;
    const dedupeKey = input.dedupeKey?.trim() || undefined;
    const nowIso =
      input.timestamp && !Number.isNaN(Date.parse(input.timestamp))
        ? input.timestamp
        : new Date().toISOString();

    if (dedupeKey) {
      const idx = this.items.findIndex((x) => x.dedupeKey === dedupeKey);
      if (idx >= 0) {
        const existing = this.items[idx];
        const nextStatus = input.status ?? existing.status;
        const nextPrivacyTag = privacyTag ?? existing.privacyTag;
        const nextMessageId = input.messageId ?? existing.messageId;
        const nextMemoryId = input.memoryId ?? existing.memoryId;

        const unchanged =
          existing.title === title &&
          existing.detail === detail &&
          existing.status === nextStatus &&
          existing.privacyTag === nextPrivacyTag &&
          existing.icon === input.icon &&
          existing.category === input.category &&
          existing.messageId === nextMessageId &&
          existing.memoryId === nextMemoryId;
        if (unchanged) return { ...existing };

        const updated: ActivityItem = {
          ...existing,
          category: input.category,
          icon: input.icon,
          title,
          ...(detail ? { detail } : { detail: undefined }),
          ...(nextStatus ? { status: nextStatus } : {}),
          ...(nextPrivacyTag ? { privacyTag: nextPrivacyTag } : {}),
          ...(nextMessageId ? { messageId: nextMessageId } : {}),
          ...(nextMemoryId ? { memoryId: nextMemoryId } : {}),
          timestamp: existing.timestamp,
        };
        if (!detail) delete updated.detail;
        this.items[idx] = updated;
        this.persist();
        this.emit();
        return { ...updated };
      }
    }

    const entry: ActivityItem = {
      id: uuid(),
      timestamp: nowIso,
      category: input.category,
      icon: input.icon,
      title,
      ...(detail ? { detail } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(privacyTag ? { privacyTag } : {}),
      ...(input.messageId ? { messageId: input.messageId } : {}),
      ...(input.memoryId ? { memoryId: input.memoryId } : {}),
      ...(dedupeKey ? { dedupeKey } : {}),
    };

    this.items.unshift(entry);
    if (this.items.length > MAX_ACTIVITY_ITEMS) {
      this.items.length = MAX_ACTIVITY_ITEMS;
    }
    this.persist();
    this.emit();
    return { ...entry };
  }
}

const HONORIFIC_END_RE = /\b(?:Dr|Mr|Mrs|Ms|Prof|Rev|Sr|Jr|St|Ave|Blvd|No)\.$/i;

/**
 * Extracts a concise first sentence ONLY AFTER running full-text secret & PII scrubbing
 * so secrets straddling index 150 can NEVER be split and leaked, and honorifics like "Dr." don't truncate mid-sentence!
 */
function firstScrubbedSentence(store: EncryptedActivityStore, text: string): string {
  const flat = store.scrubRaw(text);
  if (!flat) return '';
  const re = /[.!?](?:\s|$)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(flat)) !== null) {
    const endIdx = match.index + 1;
    if (endIdx < 12) continue;
    if (endIdx > 150) break;
    const candidate = flat.slice(0, endIdx);
    if (match[0][0] === '.' && HONORIFIC_END_RE.test(candidate)) continue;
    return candidate;
  }
  return flat.slice(0, 150);
}

function proactiveTitleAndIcon(msg: ChatMessage): { title: string; icon: ActivityIcon } {
  const meta = msg.proactiveMeta;
  switch (msg.proactiveSource) {
    case 'reminder':
      return {
        title: meta?.topic ? `Reminder: ${meta.topic}` : 'Sent a reminder',
        icon: 'reminder',
      };
    case 'calendar':
      return {
        title: meta?.eventTitle ? `Calendar heads-up: ${meta.eventTitle}` : 'Calendar heads-up',
        icon: 'calendar',
      };
    case 'gmail':
      return {
        title: meta?.senderName ? `Important email from ${meta.senderName}` : 'Flagged an important email',
        icon: 'email',
      };
    case 'finance':
      return {
        title: 'Account & spending heads-up',
        icon: 'bank',
      };
    case 'morning_brief':
      return {
        title: 'Morning check-in',
        icon: 'alert',
      };
    case 'task':
      return {
        title: meta?.topic ? `Checked in on: ${meta.topic}` : 'Checked in on an active task',
        icon: 'reminder',
      };
    case 'task_resolved': {
      const chosenId = msg.proactiveActionState?.chosenActionId;
      if (chosenId === 'reopen_task' || chosenId === 'reopen_reminder') {
        return {
          title: meta?.topic
            ? `Put back on list: ${meta.topic}`
            : meta?.reminderId
              ? 'Restored a reminder'
              : 'Put a task back on your list',
          icon: 'reminder',
        };
      }
      if (meta?.reminderId) {
        return {
          title: meta?.topic ? `Cleared reminder: ${meta.topic}` : 'Cleared a handled reminder',
          icon: 'reminder',
        };
      }
      return {
        title: meta?.topic ? `Handled: ${meta.topic}` : 'Verified a task was already handled',
        icon: 'reminder',
      };
    }
    case 'correction':
      return {
        title: 'Double-checked & followed up',
        icon: 'alert',
      };
    default:
      return {
        title: meta?.topic ? `Heads-up: ${meta.topic}` : 'Sent a check-in',
        icon: 'alert',
      };
  }
}

function proactiveStatusFromMessage(msg: ChatMessage): ActivityStatus | undefined {
  const st = msg.proactiveActionState;
  if (!st || st.status === 'pending') return undefined;
  if (st.status === 'ignored') return 'ignored';
  if (st.chosenLabel && /snooze/i.test(st.chosenLabel)) return 'snoozed';
  return 'done';
}

const QUESTION_OR_NEGATION_OR_OFFER_RE =
  /(?:\?|\b(?:haven['’]?t|hasn['’]?t|didn['’]?t|couldn['’]?t|won['’]?t|can['’]?t|not\s+yet|unable\s+to|failed\s+to|want\s+me\s+to|would\s+you\s+like|should\s+i|can\s+i|shall\s+i|tap\s+send|tap\s+yes|let\s+me\s+know\s+if\s+you\s+want|you\s+have\s+(?:a|an)\s+(?:scheduled|upcoming))\b)/i;

/**
 * Derives clean, human-readable everyday activity records from Haven chat messages
 * (proactive check-ins, browser tasks, receipts, approval decisions, memory updates,
 * and strict first-person confirmations of completed calendar/email/reminder actions).
 */
export function recordActivityFromChatMessage(
  store: EncryptedActivityStore,
  msg: ChatMessage
): void {
  if (!msg || msg.sender !== 'haven') return;

  // 1. Receipt card (completed errand/order/booking)
  if (msg.receipt) {
    store.record({
      dedupeKey: `receipt:${msg.id}`,
      category: 'task',
      icon: 'web',
      title: msg.receipt.title || 'Completed a website task',
      detail: msg.receipt.summary ? store.scrubRaw(msg.receipt.summary) : firstScrubbedSentence(store, msg.text),
      status: 'done',
      privacyTag: 'Private browser cleared',
      messageId: msg.id,
      timestamp: msg.timestamp,
    });
    return;
  }

  // 2. Approval card resolved (approved or declined)
  if (msg.approval && (msg.approval.status === 'approved' || msg.approval.status === 'rejected')) {
    const approved = msg.approval.status === 'approved';
    const isEmail = /email|reply|send/i.test(msg.approval.title);
    const isCal = /calendar|event|meeting/i.test(msg.approval.title);
    const isBank = msg.approval.riskLevel === 'payment' || /trade|buy|sell|transfer|pay/i.test(msg.approval.title);
    store.record({
      dedupeKey: `approval:${msg.approval.id}`,
      category: 'approval',
      icon: isEmail ? 'email' : isCal ? 'calendar' : isBank ? 'bank' : 'approval',
      title: `${approved ? 'Approved' : 'Cancelled'}: ${msg.approval.title}`,
      detail: msg.approval.merchantOrSite || msg.approval.description,
      status: approved ? 'approved' : 'declined',
      messageId: msg.id,
      timestamp: msg.timestamp,
    });
    return;
  }

  // 3. Completed private browser check
  if (msg.kind === 'browser_progress' && msg.browserCompleted) {
    const stepLabels = (msg.browserSteps || []).map((s) => s.label).filter(Boolean);
    const lastUrl = msg.frame?.url || msg.browserSteps?.find((s) => s.url)?.url;
    let hostLabel = '';
    if (lastUrl) {
      try {
        hostLabel = new URL(lastUrl).hostname.replace(/^www\./, '');
      } catch {
        // ignore
      }
    }
    const isBank = /vanguard|chase|capitalone|fidelity|schwab|robinhood|bank|citi|wellsfargo|amex/i.test(
      `${hostLabel} ${msg.text} ${stepLabels.join(' ')}`
    );
    store.record({
      dedupeKey: `browser:${msg.id}`,
      category: 'task',
      icon: isBank ? 'bank' : 'web',
      title: hostLabel ? `Checked ${hostLabel}` : 'Checked a website for you',
      detail: firstScrubbedSentence(store, msg.text) || stepLabels[stepLabels.length - 1],
      status: 'done',
      privacyTag: 'Private browser cleared',
      messageId: msg.id,
      timestamp: msg.timestamp,
    });
    return;
  }

  // 4. Proactive alert / reminder / check-in (and live status updates when resolved!)
  if (msg.isProactive) {
    const { title, icon } = proactiveTitleAndIcon(msg);
    const status = proactiveStatusFromMessage(msg);
    const summarySentence = firstScrubbedSentence(store, msg.text);
    const detail = msg.proactiveActionState?.chosenLabel
      ? `${msg.proactiveActionState.chosenLabel} · ${summarySentence}`
      : summarySentence;
    store.record({
      dedupeKey: `proactive:${msg.id}`,
      category: 'alert',
      icon,
      title,
      detail,
      status,
      messageId: msg.id,
      timestamp: msg.timestamp,
    });
  }

  // 5. Memory updates learned naturally in chat
  if (Array.isArray(msg.memoryUpdates) && msg.memoryUpdates.length > 0) {
    const addedOrUpdated = msg.memoryUpdates.filter((u) => u.op !== 'deleted');
    const deleted = msg.memoryUpdates.filter((u) => u.op === 'deleted');
    if (addedOrUpdated.length > 0) {
      const first = addedOrUpdated[0];
      const title =
        addedOrUpdated.length === 1
          ? `${first.op === 'updated' ? 'Updated note' : 'Remembered'}: ${first.title}`
          : `Remembered ${addedOrUpdated.length} notes`;
      const detail =
        addedOrUpdated.length > 1
          ? addedOrUpdated.map((u) => u.title).join(' · ')
          : undefined;
      store.record({
        dedupeKey: `mem-msg:${msg.id}`,
        category: 'memory',
        icon: 'memory',
        title,
        detail,
        status: 'done',
        messageId: msg.id,
        memoryId: first.id,
        timestamp: msg.timestamp,
      });
    } else if (deleted.length > 0) {
      store.record({
        dedupeKey: `mem-del:${msg.id}`,
        category: 'memory',
        icon: 'memory',
        title: deleted.length === 1 ? `Forgot note: ${deleted[0].title}` : `Forgot ${deleted.length} notes`,
        status: 'done',
        messageId: msg.id,
        timestamp: msg.timestamp,
      });
    }
  }

  // 6. Strict first-person past-tense confirmations of immediate calendar, email, or reminder actions
  // Strictly excludes questions, offers, negations, and read-only statements so false "Done" rows never appear!
  if (!msg.isProactive && (!msg.kind || msg.kind === 'text') && msg.text) {
    const first = firstScrubbedSentence(store, msg.text);
    if (!first || QUESTION_OR_NEGATION_OR_OFFER_RE.test(first)) return;

    if (
      /^(?:added|updated|removed(?:\s+all)?|cancelled|canceled|rescheduled|moved)\b.*\b(?:to|on|from)\s+your\s+(?:google\s+)?calendar\b|\b(?:i['’]?ve|i|done\s*[—–-]\s*i['’]?ve|done\s*[—–-]\s*i|got\s+it\s*[—–-]\s*i['’]?ve|all\s+set\s*[—–-]\s*i['’]?ve)\s+(?:added|created|scheduled|moved|rescheduled|updated|cancelled|canceled|removed|deleted)\b.*\b(?:to\s+your\s+(?:google\s+)?calendar|on\s+your\s+(?:google\s+)?calendar|from\s+your\s+(?:google\s+)?calendar|calendar\s+event|appointment|meeting)\b/i.test(
        first
      )
    ) {
      store.record({
        dedupeKey: `cal-action:${msg.id}`,
        category: 'task',
        icon: 'calendar',
        title: 'Updated your calendar',
        detail: first,
        status: 'done',
        messageId: msg.id,
        timestamp: msg.timestamp,
      });
    } else if (
      /^(?:sent\s+your\s+email\s+to\b|moved\b.*\bto\s+(?:gmail\s+)?trash\b)|\b(?:i['’]?ve|i)\s+(?:sent\s+(?:your|the)\s+email|replied\s+to|moved\s+.*emails?\s+to\s+(?:gmail\s+)?trash|trashed\s+.*emails?|deleted\s+.*emails?)\b|\byour\s+email\s+(?:has\s+been|was)\s+sent\b/i.test(
        first
      )
    ) {
      const isTrash = /trash|deleted/i.test(first);
      const isPluralTrash = isTrash && /\b\d+\s+emails\b/i.test(first);
      store.record({
        dedupeKey: `email-action:${msg.id}`,
        category: 'task',
        icon: 'email',
        title: isTrash ? (isPluralTrash ? 'Cleaned up emails' : 'Cleaned up an email') : 'Sent an email',
        detail: first,
        status: 'done',
        messageId: msg.id,
        timestamp: msg.timestamp,
      });
    } else if (
      /\b(?:i['’]?ll\s+remind\s+you|i['’]?ve\s+set\s+a\s+reminder|i\s+set\s+a\s+reminder|your\s+reminder\s+is\s+set)\b/i.test(
        first
      )
    ) {
      store.record({
        dedupeKey: `rem-set:${msg.id}`,
        category: 'alert',
        icon: 'reminder',
        title: 'Set a reminder',
        detail: first,
        status: 'done',
        messageId: msg.id,
        timestamp: msg.timestamp,
      });
    }
  }
}
