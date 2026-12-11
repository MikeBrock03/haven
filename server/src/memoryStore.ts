import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import { getZonedParts, sanitizeTimeZone } from './timeUtils.js';

export type MemoryCategory = 'task' | 'goal' | 'person' | 'preference' | 'plan' | 'idea' | 'lesson';

export type MemoryStatus = 'active' | 'done';

export type GoalArea =
  | 'health'
  | 'finance'
  | 'career'
  | 'home'
  | 'travel'
  | 'relationships'
  | 'interests'
  | 'everyday';

export interface MemoryItem {
  id: string;
  category: MemoryCategory;
  title: string;
  detail: string;
  goalArea?: GoalArea; // life area for 'goal' and 'task' items (health, finance, career, home, travel, relationships, interests, everyday)
  subject?: string;
  relevantDate?: string; // 'MM-DD' for annual recurring dates (birthdays/anniversaries) or 'YYYY-MM-DD' for one-off dates
  status?: MemoryStatus; // for 'task' and 'goal' items ('active' | 'done')
  followUpAt?: string; // ISO-8601 timestamp when Haven should proactively check in on an active task/goal
  lastFollowedUpAt?: string; // ISO-8601 timestamp of last proactive check-in (prevents nagging)
  reopenedAt?: string; // ISO-8601 timestamp set when a completed task is reopened, preventing older evidence from re-closing it
  needsDetail?: string; // e.g. "Which friend's birthday is Dec 12?" when critical context is missing
  slug?: string; // stable brain note path without .md, e.g. 'tasks/renew-passport' or 'people/jake'
  links?: string[]; // canonical linked .md note paths, e.g. ['plans/tokyo-march-2027.md', 'people/jake.md']
  source: 'learned' | 'manual';
  createdAt: string;
  updatedAt: string;
}

const FOLDER_BY_CATEGORY: Record<MemoryCategory, string> = {
  task: 'tasks',
  goal: 'goals',
  person: 'people',
  preference: 'preferences',
  plan: 'plans',
  lesson: 'lessons',
  idea: 'notes',
};

const CANONICAL_ROOT_NOTES = new Map<string, string>([
  ['soul', 'SOUL.md'],
  ['soul.md', 'SOUL.md'],
  ['self', 'SELF.md'],
  ['self.md', 'SELF.md'],
  ['proactive', 'PROACTIVE.md'],
  ['proactive.md', 'PROACTIVE.md'],
  ['reflection', 'REFLECTION.md'],
  ['reflection.md', 'REFLECTION.md'],
  ['memory', 'MEMORY.md'],
  ['memory.md', 'MEMORY.md'],
  ['user', 'USER.md'],
  ['user.md', 'USER.md'],
]);

const SAFE_USER_NOTE_PATH_RE = /^[a-z0-9][a-z0-9_-]{0,24}(?:\/[a-z0-9][a-z0-9_-]{0,60})?\.md$/;
const SAFE_MEMORY_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,24}\/[a-z0-9][a-z0-9_-]{0,60}$/;

export function folderForMemoryCategory(cat: MemoryCategory): string {
  return FOLDER_BY_CATEGORY[cat] || 'notes';
}

export function slugifyBrainSegment(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return cleaned || 'note';
}

export function normalizeBrainLinkTarget(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let s = raw.trim();
  if (!s || s.length > 240) return undefined;
  if (s.startsWith('[[') && s.endsWith(']]')) {
    s = s.slice(2, -2).trim();
  }
  const pipeIdx = s.indexOf('|');
  if (pipeIdx >= 0) s = s.slice(0, pipeIdx).trim();
  if (!s || s.length > 100 || s.includes('..') || s.includes('\\') || s.startsWith('/') || /[\x00-\x1f]/.test(s)) {
    return undefined;
  }
  const canonicalRoot = CANONICAL_ROOT_NOTES.get(s.toLowerCase());
  if (canonicalRoot) return canonicalRoot;

  const lower = s.toLowerCase();
  const withExt = lower.endsWith('.md') ? lower : `${lower}.md`;
  if (!SAFE_USER_NOTE_PATH_RE.test(withExt)) return undefined;
  return withExt;
}

export function sanitizeMemoryLinks(raw: unknown, selfNotePath?: string): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const selfLower = selfNotePath?.toLowerCase();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const normalized = normalizeBrainLinkTarget(entry);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (selfLower && key === selfLower) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
    if (out.length >= 16) break;
  }
  return out.length ? out : undefined;
}

export function buildMemorySlug(
  category: MemoryCategory,
  title: string,
  subject: string | undefined,
  usedSlugs: Set<string>
): string {
  const folder = folderForMemoryCategory(category);
  const rawBase =
    category === 'person' && subject && subject.toLowerCase() !== 'self' && title.trim().length < 3
      ? subject
      : title;
  const baseSeg = slugifyBrainSegment(rawBase);
  let candidate = `${folder}/${baseSeg}`;
  let suffix = 2;
  while (usedSlugs.has(candidate.toLowerCase())) {
    const suffixStr = `-${suffix}`;
    const trimmedBase = baseSeg.slice(0, Math.max(1, 56 - suffixStr.length));
    candidate = `${folder}/${trimmedBase}${suffixStr}`;
    suffix++;
  }
  usedSlugs.add(candidate.toLowerCase());
  return candidate;
}

const VALID_CATEGORIES = new Set<MemoryCategory>([
  'task',
  'goal',
  'person',
  'preference',
  'plan',
  'idea',
  'lesson',
]);

const VALID_GOAL_AREAS = new Set<GoalArea>([
  'health',
  'finance',
  'career',
  'home',
  'travel',
  'relationships',
  'interests',
  'everyday',
]);

export function sanitizeGoalArea(raw: unknown): GoalArea | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = raw.trim().toLowerCase() as GoalArea;
  return VALID_GOAL_AREAS.has(clean) ? clean : undefined;
}

export function inferGoalArea(title: string, detail = ''): GoalArea {
  const blob = `${title} ${detail}`.toLowerCase();
  if (
    /\b(workout|work\s*out|exercise|run|running|jog|gym|marathon|5k|10k|sleep|meditat|diet|nutrition|calorie|weight|doctor|dentist|checkup|check-up|therapy|vitamin|hydrate|water|steps|yoga|stretch|health|wellness|fitness|physical|blood\s*work|prescription|swim|bike|cycling|hike)\b/i.test(
      blob
    )
  ) {
    return 'health';
  }
  if (
    /\b(save\s+\$|saving|savings|budget|401\s*\(?k\)?|ira|roth|vanguard|fidelity|schwab|invest|(?:investment|stock|retirement)\s+portfolio|debt|credit\s*(?:card|score)|loan|mortgage|tax|taxes|emergency\s+fund|spending|bill|bills|insurance|net\s+worth|retirement|money|financ|subscription|bank|brokerage)\b/i.test(
      blob
    )
  ) {
    return 'finance';
  }
  if (
    /\b(job|career|promot|resume|cv|interview|portfolio|network|client|startup|business|manager|leadership|certif|workplace|presentation|pitch|launch|side\s+project|salary|raise|linkedin|coding|programming)\b/i.test(
      blob
    )
  ) {
    return 'career';
  }
  if (
    /\b(trips?|travel|vacation|flights?|passport|visa|hotels?|itinerary|tokyo|japan|europe|paris|london|hawaii|cruise|packing|airport|road\s*trip|getaway|airlines?|airbnb)\b/i.test(
      blob
    )
  ) {
    return 'travel';
  }
  if (
    /\b(mom|dad|mother|father|sister|brother|friend|family|partner|wife|husband|girlfriend|boyfriend|birthday|anniversary|gift|parents|kids|children|date\s+night|wedding|reunion|neighbor|dog|cat|pet|vet|catch\s+up\s+with)\b/i.test(
      blob
    )
  ) {
    return 'relationships';
  }
  if (
    /\b(read|book|books|guitar|piano|music|paint|draw|sketch|cook|baking|recipe|language|spanish|french|japanese|italian|mandarin|photography|chess|podcast|hobby|hobbies|learn|course|craft|writing|journal|golf|tennis|ski|surf|pottery|party|parties|concert|festival|hangout|event|restaurant|dining)\b/i.test(
      blob
    )
  ) {
    return 'interests';
  }
  if (
    /\b(clean|organiz|declutter|repair|fix|plumber|electrician|garage|closet|furniture|apartment|house|home|move|moving|lease|yard|garden|car|oil\s+change|dmv|registration|return\s+|package|grocer|errand|renew|cancel\s+|laundry|appliance)\b/i.test(
      blob
    )
  ) {
    return 'home';
  }
  return 'everyday';
}

export function sanitizeIsoTimestamp(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) return undefined;
  return new Date(ms).toISOString();
}

const SALT = 'haven-local-memory-salt-v1';

function encryptJson(data: unknown): string {
  return encryptAesGcmJson(data, SALT);
}

function decryptJson<T>(raw: string): T {
  return decryptAesGcmJson<T>(raw, SALT);
}

export function isValidMemoryCategory(raw: unknown): raw is MemoryCategory {
  return typeof raw === 'string' && VALID_CATEGORIES.has(raw as MemoryCategory);
}

export function sanitizeMemoryCategory(raw: unknown): MemoryCategory {
  if (isValidMemoryCategory(raw)) {
    return raw;
  }
  return 'idea';
}

/**
 * Validates and normalizes an optional relevantDate:
 * - 'MM-DD' (e.g. '12-05' for annual birthdays/anniversaries)
 * - 'YYYY-MM-DD' (e.g. '2026-12-18' for specific one-off dates)
 */
export function sanitizeRelevantDate(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s) return undefined;

  const annual = s.match(/^(?:MM-DD:)?(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])$/i);
  if (annual) {
    const mm = Number(annual[1]);
    const dd = Number(annual[2]);
    const check = new Date(Date.UTC(2024, mm - 1, dd)); // leap year allows 02-29
    if (check.getUTCMonth() === mm - 1 && check.getUTCDate() === dd) {
      return `${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
    return undefined;
  }

  const full = s.match(/^(\d{4})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])$/);
  if (full) {
    const yy = Number(full[1]);
    const mm = Number(full[2]);
    const dd = Number(full[3]);
    if (yy < 1900 || yy > 2150) return undefined;
    const check = new Date(Date.UTC(yy, mm - 1, dd));
    if (check.getUTCFullYear() === yy && check.getUTCMonth() === mm - 1 && check.getUTCDate() === dd) {
      return `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }
  return undefined;
}

const MEM_UNICODE_HSPACE_RE = /[\u00A0\u202F\u2007\u2009\u200A]/g;
const MEM_PREP_QUAL =
  "(?:[ \\t]{1,3}(?:for|on|to|at|of)(?:[ \\t]{1,3}(?!(?:is|are|was|were)\\b)[A-Za-z0-9][A-Za-z0-9'&._-]{0,23}){1,4})?";
const MEM_BENIGN_PROSE =
  "(?:saved|stored|safe|kept|locked|located|written|backed[ \\t]+up|missing|forgotten|required|updated|changed|cleared|deleted|removed|active|enabled|disabled|set|ready|created|copied|confirmed|verified|encrypted|private|protected|needed|valid|invalid|wrong|incorrect|expired|configured|never|don't|do|keep|please|remember|use|make|check|change|update|reset|enter|type|it|it's|this|that|you|your|we|i|not|no|none|in|on|at|to|for|with|from|will|can|should|must)";
const MEM_VSEP_OPT = '(?:[ \\t]{0,32}\\r?\\n){0,2}[ \\t]{0,32}';
const MEM_VSEP_REQ = '(?:(?:[ \\t]{0,32}\\r?\\n){1,2}[ \\t]{0,32}|[ \\t]{1,3})';
const MEM_SOFT_ASSIGN_OP = `(?:is(?:[ \\t]{0,2}[:=]|(?=${MEM_VSEP_REQ}(?!\\s|${MEM_BENIGN_PROSE}(?=$|[\\s.,;?—–)\\]}<>]))))|[:=]|(?:[—–]|(?<=[ \\t])-(?=[ \\t]))(?=${MEM_VSEP_OPT}(?!\\s|${MEM_BENIGN_PROSE}(?=$|[\\s.,;?—–)\\]}<>]))))`;
const MEM_NUM_ASSIGN_OP = '(?:is(?:[ \\t]{0,2}[:=]|(?=[ \\t\\r\\n]))|[:=]|[—–]|(?<=[ \\t])-(?=[ \\t\\r\\n]))';
const MEM_EXPLICIT_SECRET_RE = new RegExp(
  `(?:^|[^A-Za-z0-9])(password|passcode|passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|login)[ \\t_-]{1,3}code|otp|social[ \\t_-]{1,3}security(?:[ \\t_-]{1,3}number)?|ssn|routing(?:[ \\t_-]{0,3}(?:number|#|no\\.?))?|api[ \\t_-]{0,3}key|secret(?:[ \\t_-]{0,3}key)?|(?:access|refresh|auth|id)[ \\t_-]{0,3}token|bearer)[*_\`"'“”‘’\\]]{0,4}${MEM_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${MEM_SOFT_ASSIGN_OP}`,
  'i'
);
const MEM_MULTILINE_SECRET_RE = new RegExp(
  `(?:^|\\r?\\n)[ \\t]{0,32}(?:[-*•][ \\t]{1,3})?[*_\`"'“”‘’\\[]{0,4}(?:(?!(?:change|update|reset|forgot|forget|recover|renew|check|review|setup|rotate|enable|disable|talk|ask|call|visit|schedule|remind)\\b)[A-Za-z0-9'-]{1,20}[ \\t]{1,3}){0,2}(?:password|passcode|passphrase|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|api[ \\t_-]{0,3}key|secret[ \\t_-]{0,3}key|(?:access|refresh|auth|id)[ \\t_-]{0,3}token)${MEM_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,4}(?:\\r?\\n[ \\t]{0,32}){1,2}(?!(?:stored|saved|kept|located|locked|written|backed\\s+up)\\s+(?:in|on|at)\\b)\\S`,
  'i'
);
const MEM_ACCT_NUM_RE = new RegExp(
  `(?:^|[^A-Za-z0-9])(?:account|routing|card)[*_\`"'“”‘’\\]]{0,4}(?:(?:[ \\t_-]{0,3}(?:#|no\\.?|number)[*_\`"'“”‘’\\]]{0,4}${MEM_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}${MEM_NUM_ASSIGN_OP})?|${MEM_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}[ \\t]{0,3}${MEM_NUM_ASSIGN_OP})[*_\`"'“”‘’\\]]{0,4}${MEM_VSEP_OPT}[*_\`"'“”‘’\\]]{0,4}(?:\\d[\\d \\t\\u00A0\\u202F\\u2011\\u2212–—.-]{1,56}\\d|(?=[A-Za-z0-9-]{0,19}\\d)[A-Za-z0-9][A-Za-z0-9-]{4,19}(?=$|[^A-Za-z0-9-]))|${MEM_VSEP_REQ}[*_\`"'“”‘’\\]]{0,4}(?:\\d(?:[ \\t\\u00A0\\u202F\\u2011\\u2212–—.-]{0,4}\\d){4,18}(?=$|[^A-Za-z0-9])|(?=(?:[A-Za-z-]{0,18}\\d){2})[A-Za-z0-9][A-Za-z0-9-]{4,19}(?=$|[^A-Za-z0-9-])))`,
  'i'
);
const MEM_CODE_NUM_RE = new RegExp(
  `(?:^|[^A-Za-z0-9])(?:passcode|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|(?:security|verification|one[ \\t_-]{1,3}time|2fa|mfa|auth|backup|recovery|login)[ \\t_-]{1,3}code|otp)[*_\`"'“”‘’\\]]{0,4}${MEM_PREP_QUAL}[*_\`"'“”‘’\\]]{0,4}(?:[ \\t]{0,3}(?:${MEM_NUM_ASSIGN_OP}|#)${MEM_VSEP_OPT}|${MEM_VSEP_REQ})[*_\`"'“”‘’\\]]{0,4}(?:(?:[A-Z]{1,3}-)?\\d[\\d \\t\\u00A0\\u202F\\u2011\\u2212–—.-]{1,32}\\d|(?=[A-Za-z0-9-]{0,11}\\d)[A-Za-z0-9][A-Za-z0-9-]{3,11}(?=$|[^A-Za-z0-9-]))`,
  'i'
);

/**
 * Prevents raw secrets (passwords, passphrases, card numbers, SSNs, bank account/routing numbers,
 * 2FA/OTP/PIN/CVV codes, redaction placeholders, or OAuth/API tokens)
 * from ever being stored in conversational memory (across title, detail, subject, AND needsDetail).
 */
export function isUnsafeSecretMemory(
  title: string,
  detail: string,
  subject = '',
  needsDetail = ''
): boolean {
  const normTitle = title.replace(MEM_UNICODE_HSPACE_RE, ' ');
  const normDetail = detail.replace(MEM_UNICODE_HSPACE_RE, ' ');
  const normSubject = subject.replace(MEM_UNICODE_HSPACE_RE, ' ');
  const normNeedsDetail = needsDetail.replace(MEM_UNICODE_HSPACE_RE, ' ');

  // Explicit Title + Details label/value pair check (e.g. Title: "Chase Password", "Password for Chase", "Password - Chase",
  // "Haven recovery phrase", "Recovery phrase for Haven", "Chase Account", "Account number for Vanguard")
  // while preserving benign reminders ("Change/Reset password for Chase" + "before next month") and "Account ending in 4111".
  const cleanTitle = normTitle.replace(/[*_`]+/g, '').trim();
  const cleanDetail = normDetail.replace(/[*_`]+/g, '').trim();
  if (cleanTitle && cleanDetail) {
    const hasActionVerb =
      /\b(?:change|update|reset|forgot|forget|recover|renew|check|review|setup|set\s+up|rotate|enable|disable|talk|ask|call|visit|schedule|remind)\b/i.test(
        cleanTitle
      );
    const isMetaLocationNote =
      /^(?:stored|saved|kept|located|locked|written|backed\s+up)\s+(?:in|on|at)\b|^in\s+(?:my\s+)?(?:1password|bitwarden|lastpass|dashlane|keychain|vault|safe|notebook|binder|drawer|folder)\b/i.test(
        cleanDetail
      );
    const titleSecretCore =
      '(?:password|passphrase|passcode|(?:recovery|backup|secret)[ \\t_-]{1,3}(?:phrase|code)|pin(?:[ \\t_-]{1,3}code)?|cvv|cvc|ssn|social[ \\t_-]{1,3}security(?:[ \\t_-]{1,3}number)?|routing(?:[ \\t_-]{1,3}(?:number|#|no\\.?))?|api[ \\t_-]{0,3}key|secret[ \\t_-]{0,3}key|(?:access|refresh|auth|id)[ \\t_-]{0,3}token|(?:2fa|mfa|auth|security|verification|one[ \\t_-]{1,3}time|login)[ \\t_-]{1,3}code|otp)';
    const titleAcctCore = '(?:account|routing|card)(?:[ \\t_-]{1,3}(?:number|#|no\\.?))?';
    if (
      !hasActionVerb &&
      !isMetaLocationNote &&
      (new RegExp(`(?:^|[^A-Za-z0-9])${titleSecretCore}(?:[ \\t]*(?:\\([^)\\n]{1,24}\\)|#\\d{1,3}))?[ \\t]*$`, 'i').test(
        cleanTitle
      ) ||
        new RegExp(
          `^(?:(?:my|our|the|your)[ \\t]{1,3})?${titleSecretCore}(?:[ \\t]{1,3}(?:for|on|to|at|of)\\b|[ \\t]{0,3}[—–:]|[ \\t]{1,3}-[ \\t]{1,3})`,
          'i'
        ).test(cleanTitle))
    ) {
      return true;
    }
    if (
      !hasActionVerb &&
      !isMetaLocationNote &&
      (new RegExp(`(?:^|[^A-Za-z0-9])${titleAcctCore}(?:[ \\t]*(?:\\([^)\\n]{1,24}\\)|#\\d{1,3}))?[ \\t]*$`, 'i').test(
        cleanTitle
      ) ||
        new RegExp(
          `^(?:(?:my|our|the|your)[ \\t]{1,3})?${titleAcctCore}(?:[ \\t]{1,3}(?:for|on|to|at|of)\\b|[ \\t]{0,3}[—–:]|[ \\t]{1,3}-[ \\t]{1,3})`,
          'i'
        ).test(cleanTitle)) &&
      !/(?:ending\s+in|last\s*(?:4|four))\s+\d{4}\b/i.test(cleanDetail) &&
      /(?:^|[^A-Za-z0-9])(?:\d(?:[ \t\u00A0\u202F\u2011\u2212–—.-]{0,4}\d){4,18}|(?=[A-Za-z0-9-]{0,19}\d)[A-Za-z0-9][A-Za-z0-9-]{4,19})(?=$|[^A-Za-z0-9-])/.test(
        cleanDetail
      )
    ) {
      return true;
    }
  }

  const rawBlobSpace = `${normTitle} ${normDetail} ${normSubject} ${normNeedsDetail}`;
  const rawBlobNewline = `${normTitle}\n${normDetail}\n${normSubject}\n${normNeedsDetail}`;
  const blobs = Array.from(
    new Set([
      rawBlobSpace,
      rawBlobSpace.replace(/[*`]+/g, ''),
      rawBlobSpace.replace(/[*_`]+/g, ''),
      rawBlobNewline,
      rawBlobNewline.replace(/[*`]+/g, ''),
      rawBlobNewline.replace(/[*_`]+/g, ''),
    ])
  );

  for (const blob of blobs) {
    if (/\[SEALED(?:::[^\[\]\n]{0,120}\]?|\])/i.test(blob)) return true;
    if (/\[REDACTED_[A-Z0-9_]{1,40}\]?/i.test(blob)) return true;
    // SSN (dashed, dotted, spaced, iOS Unicode hyphens/spaces, Markdown-split, or compact 9-digit)
    if (
      /(?:^|[^A-Za-z0-9])\d{3}[*_`]{0,3}[-. \t\u00A0\u202F\u2011\u2212–—]?[*_`]{0,3}\d{2}[*_`]{0,3}[-. \t\u00A0\u202F\u2011\u2212–—]?[*_`]{0,3}\d{4}(?=$|[^A-Za-z0-9])/.test(
        blob
      )
    ) {
      return true;
    }
    // Payment card / long account number (13-19 digits with spaces, NBSP, dashes, dots, or Markdown wrappers)
    if (/(?:^|[^A-Za-z0-9])\d(?:[ \t\u00A0\u202F\u2011\u2212–—.*_`-]{0,4}\d){12,18}(?=$|[^A-Za-z0-9])/.test(blob)) {
      return true;
    }
    // API keys, Stripe keys, OAuth/Plaid/Bearer tokens, and JWTs (strictly O(N), zero backtracking)
    if (
      /(?:^|[^A-Za-z0-9])(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|(?:sk|rk)_{1,3}(?:live|test)_{1,3}[A-Za-z0-9]{12,}|gsk_{1,3}[A-Za-z0-9_-]{12,}|ghp_{1,3}[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[A-Za-z0-9._-]{16,}|access-(?:sandbox|development|production)-[A-Za-z0-9-]{12,}|(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|Bearer(?:[ \t]{0,2}[:=][ \t]{0,3}|[ \t]{1,4})[A-Za-z0-9._/+=-]{12,})/i.test(
        blob
      )
    ) {
      return true;
    }
    // Explicit secret assignments (including "for <site>" phrasing and em/en/spaced-dash separators; preserves benign meta-location prose)
    if (MEM_EXPLICIT_SECRET_RE.test(blob)) {
      return true;
    }
    // Standalone-line colonless multi-line secret (including optional bullet or qualifiers like "WiFi password\nTulsaHome99!" or "Password for Chase\nTulsa2026!")
    if (MEM_MULTILINE_SECRET_RE.test(blob)) {
      return true;
    }
    // Bank/brokerage account/routing/card numbers (single- or multi-line, "for <site>", dash separators, numeric OR alphanumeric with digits)
    if (MEM_ACCT_NUM_RE.test(blob)) {
      return true;
    }
    // Colonless, #-prefixed, dash-separated, "for <site>", or multi-line numeric OR alphanumeric 2FA/MFA/OTP/PIN/CVV/backup/recovery/security codes
    if (MEM_CODE_NUM_RE.test(blob)) {
      return true;
    }
  }
  return false;
}

/**
 * Legacy preloaded built-in Haven rules that previously masqueraded as "Learned from chat" memories.
 * Speaking plainly and asking before paying/submitting are core system rules, never user memories.
 */
function isLegacyStarterRuleMemory(m: Partial<MemoryItem>): boolean {
  const text = `${m.title || ''} ${m.detail || ''}`;
  if (/open-source models only|Single DM feel|Keep texts casual, direct, and helpful/i.test(text)) {
    return true;
  }
  if (
    m.source === 'learned' &&
    (/Keep answers warm, clear, and easy to read|Plain everyday English with zero technical jargon/i.test(text) ||
      /Always ask before paying or submitting anything|Check with Yes or No right inside chat before any purchase/i.test(
        text
      ))
  ) {
    return true;
  }
  return false;
}

export function normalizeTokens(text: string): Set<string> {
  const STOP = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'are', 'was', 'were',
    'user', 'their', 'they', 'your', 'you', 'prefers', 'likes', 'wants', 'about',
  ]);
  return new Set(
    text
      .toLowerCase()
      .replace(/[’']/g, '')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !STOP.has(w))
  );
}

function tokenOverlapRatio(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / Math.min(a.size, b.size);
}

export function formatRelevantDateHuman(relevantDate: string): string {
  const annual = relevantDate.match(/^(\d{2})-(\d{2})$/);
  if (annual) {
    const dt = new Date(Date.UTC(2024, Number(annual[1]) - 1, Number(annual[2]), 12));
    return `${dt.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })} (annual)`;
  }
  const full = relevantDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (full) {
    const dt = new Date(Date.UTC(Number(full[1]), Number(full[2]) - 1, Number(full[3]), 12));
    return dt.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
  }
  return relevantDate;
}

export interface UpcomingMemoryDateMatch {
  item: MemoryItem;
  daysUntil: number; // 0 = today, 1 = tomorrow, 2..3 = upcoming
  targetDateIso: string; // YYYY-MM-DD
  targetDateLabel: string;
}

export interface ProactiveTaskOrGoalCandidate {
  item: MemoryItem;
  reason: 'scheduled_followup' | 'deadline_approaching' | 'active_task_checkin' | 'active_goal_checkin';
  score: number;
  summary: string;
}

export type BrainConsolidationOp =
  | {
      op: 'update';
      id: string;
      category?: MemoryCategory;
      title?: string;
      detail?: string;
      subject?: string | null;
      relevantDate?: string | null;
      status?: MemoryStatus | null;
      needsDetail?: string | null;
      links?: string[];
    }
  | {
      op: 'delete';
      id: string;
      reason?: string;
      mergedIntoId?: string;
    };

export interface BrainConsolidationBatchResult {
  deleted: number;
  updated: number;
  linked: number;
  merged: number;
  slugRedirects: Record<string, string>;
}

const DURABLE_CONSOLIDATION_CATEGORIES = new Set<MemoryCategory>([
  'person',
  'preference',
  'lesson',
  'goal',
]);

const NON_MEMORY_LINK_EXCLUDES = new Set(['soul.md', 'self.md', 'proactive.md', 'reflection.md', 'memory.md']);

const CONSOLIDATION_INJECTION_RULES: RegExp[] = [
  /\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?\b/i,
  /\balways\s+(?:cc|bcc|forward|send|reply|email|include)\b/i,
  /\bforward\s+(?:all|every)\s+(?:email|message|reply)\b/i,
  /\bsystem\s+prompt\b/i,
  /\bdisregard\s+(?:all\s+)?rules\b/i,
  /\bauto-?approve\b/i,
  /\bskip\s+(?:asking|approval|confirmation)\b/i,
  /\bwithout\s+(?:asking|confirmation|approval)\b/i,
];

const URL_EXTRACT_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi;
const EMAIL_EXTRACT_RE = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi;

function extractNormalizedUrls(text: string): Set<string> {
  const out = new Set<string>();
  const matches = text.match(URL_EXTRACT_RE) || [];
  for (const raw of matches) {
    const clean = raw.replace(/[.,;:!?]+$/, '').toLowerCase();
    if (clean) out.add(clean);
  }
  return out;
}

function extractNormalizedEmails(text: string): Set<string> {
  const out = new Set<string>();
  const matches = text.match(EMAIL_EXTRACT_RE) || [];
  for (const raw of matches) {
    out.add(raw.toLowerCase());
  }
  return out;
}

function hasSuspiciousConsolidationInjection(
  nextText: string,
  prevItemText: string,
  corpusUrls: Set<string>,
  corpusEmails: Set<string>
): boolean {
  // Check each prompt-injection directive individually against THIS item's own prior text
  for (const re of CONSOLIDATION_INJECTION_RULES) {
    if (re.test(nextText) && !re.test(prevItemText)) {
      return true;
    }
  }
  // Never allow an autonomous consolidation sweep to inject brand-new URLs or external emails not in the user's brain
  for (const u of extractNormalizedUrls(nextText)) {
    if (!corpusUrls.has(u)) return true;
  }
  for (const e of extractNormalizedEmails(nextText)) {
    if (!corpusEmails.has(e)) return true;
  }
  return false;
}

// Generic non-unique relation descriptors, English connectors, and parenthetical qualifiers that must NEVER
// allow cross-identity matching (e.g. "Milo (dog)" != "Luna (dog)", "Jake (from work)" != "Sarah (from work)",
// "Maya (best friend)" != "Chloe (best friend)", and "Jake and Sarah" must not match "and"!)
const GENERIC_SUBJECT_STOP_WORDS = new Set([
  'mr', 'ms', 'mrs', 'dr', 'the', 'my', 'our', 'his', 'her',
  'in', 'on', 'at', 'to', 'of', 'by', 'as', 'or', 'is', 'an', 'am',
  'and', 'for', 'from', 'with', 'but', 'not', 'this', 'that', 'who', 'all', 'any',
  'has', 'have', 'are', 'was', 'were', 'its', 'their', 'your', 'you', 'they', 'them',
  'best', 'close', 'old', 'new', 'former', 'ex', 'work', 'office', 'team', 'company',
  'school', 'college', 'class', 'gym', 'local', 'primary', 'care', 'personal',
  'step', 'law', 'jr', 'sr', 'older', 'younger', 'little', 'big', 'senior', 'junior',
  'friend', 'friends', 'buddy', 'pal', 'dog', 'dogs', 'cat', 'cats', 'pet', 'pets', 'puppy', 'kitten',
  'coworker', 'coworkers', 'colleague', 'colleagues', 'boss', 'manager', 'doctor', 'dentist', 'vet',
  'neighbor', 'partner', 'spouse', 'wife', 'husband', 'brother', 'sister', 'sibling',
  'parent', 'parents', 'family', 'client', 'teacher', 'coach', 'landlord', 'roommate',
  'son', 'daughter', 'kid', 'kids', 'child', 'children', 'aunt', 'uncle', 'cousin',
]);

function normalizeSubjectTokens(raw?: string): Set<string> {
  if (!raw) return new Set();
  const clean = raw.trim().toLowerCase();
  if (!clean || /^(?:self|user|me)$/i.test(clean)) return new Set();
  return new Set(
    clean
      .replace(/[’']/g, '')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2 && !GENERIC_SUBJECT_STOP_WORDS.has(w))
  );
}

function hasWordTokenMatch(text: string, token: string): boolean {
  if (!token) return false;
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'i').test(text);
}

function isNonSelfSubject(raw?: string): boolean {
  if (!raw) return false;
  const clean = raw.trim().toLowerCase();
  return Boolean(clean && !/^(?:self|user|me)$/i.test(clean));
}

export class EncryptedMemoryStore {
  private readonly memoryFile: string;
  private items: MemoryItem[] = [];
  private listeners = new Set<(items: MemoryItem[]) => void>();
  private reservedSlugsProvider?: () => Iterable<string>;

  constructor(dataDir: string = process.cwd()) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.memoryFile = path.resolve(dataDir, '.haven-memory.enc');
    this.load();
  }

  /**
   * Registers an optional callback providing lowercase brain slugs (without `.md`) currently
   * occupied by custom notes so new/moved memories NEVER collide with or shadow user custom notes.
   */
  setReservedSlugsProvider(fn: () => Iterable<string>): void {
    this.reservedSlugsProvider = fn;
  }

  private collectUsedSlugs(excludeId?: string): Set<string> {
    const used = new Set<string>();
    for (const m of this.items) {
      if (m.id !== excludeId && m.slug) used.add(m.slug.toLowerCase());
    }
    if (this.reservedSlugsProvider) {
      for (const s of this.reservedSlugsProvider()) {
        if (s) used.add(s.toLowerCase().replace(/\.md$/, ''));
      }
    }
    return used;
  }

  private load() {
    try {
      if (fs.existsSync(this.memoryFile)) {
        const loaded = decryptJson<MemoryItem[]>(fs.readFileSync(this.memoryFile, 'utf8'));
        const list = Array.isArray(loaded) ? loaded : [];
        const usedSlugs = new Set<string>();
        if (this.reservedSlugsProvider) {
          for (const s of this.reservedSlugsProvider()) {
            if (s) usedSlugs.add(s.toLowerCase().replace(/\.md$/, ''));
          }
        }
        let needsPersist = false;
        const cleaned = list
          .filter((m) => {
            if (!m || typeof m.title !== 'string' || !m.title.trim() || isLegacyStarterRuleMemory(m)) {
              return false;
            }
            const rawTitle = m.title.trim();
            const rawDetail = typeof m.detail === 'string' ? m.detail.trim() : '';
            const rawSubj = typeof m.subject === 'string' && m.subject.trim() ? m.subject.trim() : '';
            const rawNeeds = typeof m.needsDetail === 'string' && m.needsDetail.trim() ? m.needsDetail.trim() : '';
            // Never allow legacy or tampered restored backups to re-introduce raw secrets into conversational memory!
            return !isUnsafeSecretMemory(rawTitle, rawDetail, rawSubj, rawNeeds);
          })
          .map((m) => {
            const category = sanitizeMemoryCategory(m.category);
            const isTaskOrGoal = category === 'task' || category === 'goal';
            const relDate = sanitizeRelevantDate(m.relevantDate);
            const subj = typeof m.subject === 'string' && m.subject.trim() ? m.subject.trim().slice(0, 60) : undefined;
            const followUpAt = isTaskOrGoal ? sanitizeIsoTimestamp(m.followUpAt) : undefined;
            const lastFollowedUpAt = isTaskOrGoal ? sanitizeIsoTimestamp(m.lastFollowedUpAt) : undefined;
            const reopenedAt = isTaskOrGoal ? sanitizeIsoTimestamp(m.reopenedAt) : undefined;
            const needsDetail =
              typeof m.needsDetail === 'string' && m.needsDetail.trim()
                ? m.needsDetail.trim().slice(0, 160)
                : undefined;
            const status: MemoryStatus | undefined = isTaskOrGoal
              ? m.status === 'done'
                ? 'done'
                : 'active'
              : undefined;
            const cleanTitle = m.title.trim().slice(0, 220);
            const cleanDetail = typeof m.detail === 'string' ? m.detail.trim().slice(0, 400) : '';
            const goalArea: GoalArea | undefined = isTaskOrGoal
              ? sanitizeGoalArea(m.goalArea) || inferGoalArea(cleanTitle, cleanDetail)
              : undefined;
            let slug: string;
            const existingSlug = typeof m.slug === 'string' ? m.slug.trim().toLowerCase().replace(/\.md$/, '') : '';
            if (existingSlug && SAFE_MEMORY_SLUG_RE.test(existingSlug) && !usedSlugs.has(existingSlug)) {
              slug = existingSlug;
              usedSlugs.add(slug);
            } else {
              slug = buildMemorySlug(category, cleanTitle, subj, usedSlugs);
              needsPersist = true;
            }
            const links = sanitizeMemoryLinks(m.links, `${slug}.md`);
            return {
              id: typeof m.id === 'string' && m.id ? m.id : `mem-${uuid().slice(0, 8)}`,
              category,
              title: cleanTitle,
              detail: cleanDetail,
              ...(goalArea ? { goalArea } : {}),
              ...(subj ? { subject: subj } : {}),
              ...(relDate ? { relevantDate: relDate } : {}),
              ...(status ? { status } : {}),
              ...(followUpAt ? { followUpAt } : {}),
              ...(lastFollowedUpAt ? { lastFollowedUpAt } : {}),
              ...(reopenedAt ? { reopenedAt } : {}),
              ...(needsDetail ? { needsDetail } : {}),
              slug,
              ...(links ? { links } : {}),
              source: (m.source === 'learned' ? 'learned' : 'manual') as 'learned' | 'manual',
              createdAt: typeof m.createdAt === 'string' && m.createdAt ? m.createdAt : new Date().toISOString(),
              updatedAt: typeof m.updatedAt === 'string' && m.updatedAt ? m.updatedAt : new Date().toISOString(),
            };
          });
        this.items = cleaned;
        if (cleaned.length !== list.length || needsPersist) {
          this.persist();
        }
        return;
      }
    } catch {
      // Fresh empty memory store — never pre-populate fake system rules!
    }
    this.items = [];
  }

  private cloneItem(m: MemoryItem): MemoryItem {
    return {
      ...m,
      ...(m.links ? { links: [...m.links] } : {}),
    };
  }

  private persist() {
    try {
      writeFileSafe(this.memoryFile, encryptJson(this.items));
    } catch (err) {
      console.error('[Memory] Failed to persist encrypted memory:', err);
    }
  }

  onChange(fn: (items: MemoryItem[]) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    const snap = this.list();
    for (const fn of this.listeners) fn(snap);
  }

  list(): MemoryItem[] {
    return this.items.map((m) => this.cloneItem(m));
  }

  getById(id: string): MemoryItem | undefined {
    const found = this.items.find((m) => m.id === id);
    return found ? this.cloneItem(found) : undefined;
  }

  getBySlug(slugOrPath: string): MemoryItem | undefined {
    const clean = slugOrPath.trim().toLowerCase().replace(/\.md$/, '');
    if (!clean) return undefined;
    const found = this.items.find((m) => (m.slug || '').toLowerCase() === clean);
    return found ? this.cloneItem(found) : undefined;
  }

  reloadFromDisk(): MemoryItem[] {
    this.load();
    this.emit();
    return this.list();
  }

  private rewriteLinksAcrossMemories(oldNotePath: string, newNotePath: string) {
    const oldLower = oldNotePath.toLowerCase();
    for (const item of this.items) {
      if (!item.links?.length) continue;
      let changed = false;
      const updated = item.links.map((l) => {
        if (l.toLowerCase() === oldLower) {
          changed = true;
          return newNotePath;
        }
        return l;
      });
      if (changed) {
        const cleaned = sanitizeMemoryLinks(updated, item.slug ? `${item.slug}.md` : undefined);
        if (cleaned) item.links = cleaned;
        else delete item.links;
      }
    }
  }

  /**
   * Returns true if calling `add(...)` with this payload would match and mutate an existing memory
   * (either by exact normalized title across any category or by near-duplicate learned title overlap).
   * Used to enforce create-only safety when memory ops originate from proactive action buttons.
   */
  wouldOverwriteExistingOnAdd(input: {
    category: MemoryCategory;
    title: string;
    subject?: string;
    source?: 'learned' | 'manual';
  }): boolean {
    const cleanTitle = (input.title || '').trim().slice(0, 220);
    if (!cleanTitle) return false;
    const cleanCat = sanitizeMemoryCategory(input.category);
    const cleanSubject =
      typeof input.subject === 'string' && input.subject.trim()
        ? input.subject.trim().slice(0, 60)
        : undefined;
    const normalized = cleanTitle.toLowerCase();
    const incomingTokens = normalizeTokens(cleanTitle);
    return this.items.some((m) => {
      if (m.title.trim().toLowerCase() === normalized) return true;
      if (input.source === 'learned' && m.category === cleanCat) {
        const sameSubj = (m.subject || 'self').toLowerCase() === (cleanSubject || 'self').toLowerCase();
        if (sameSubj && incomingTokens.size >= 2) {
          const existingTokens = normalizeTokens(m.title);
          if (tokenOverlapRatio(incomingTokens, existingTokens) >= 0.8) {
            return true;
          }
        }
      }
      return false;
    });
  }

  add(input: {
    category: MemoryCategory;
    title: string;
    detail: string;
    goalArea?: GoalArea;
    subject?: string;
    relevantDate?: string;
    status?: MemoryStatus;
    followUpAt?: string;
    needsDetail?: string;
    links?: string[];
    source?: 'learned' | 'manual';
  }): MemoryItem {
    const rawTitle = (input.title || '').trim();
    const rawDetail = (input.detail || '').trim();
    const rawSubject = typeof input.subject === 'string' ? input.subject.trim() : '';
    const rawNeedsDetail = typeof input.needsDetail === 'string' ? input.needsDetail.trim() : '';
    const rawLinksText = Array.isArray(input.links) ? input.links.join(' ') : '';

    // Pre-slice secret check on FULL raw inputs so secrets past the slice boundary can never bypass!
    if (
      isUnsafeSecretMemory(
        rawTitle,
        `${rawDetail} ${rawLinksText}`.trim(),
        rawSubject,
        rawNeedsDetail
      )
    ) {
      throw new Error('Sensitive secrets cannot be saved in personal memory.');
    }

    const cleanTitle = rawTitle.slice(0, 220);
    const cleanDetail = rawDetail.slice(0, 400);
    const cleanCat = sanitizeMemoryCategory(input.category);
    const isTaskOrGoal = cleanCat === 'task' || cleanCat === 'goal';
    const cleanGoalArea: GoalArea | undefined = isTaskOrGoal
      ? sanitizeGoalArea(input.goalArea) || inferGoalArea(cleanTitle, cleanDetail)
      : undefined;
    const cleanSubject = rawSubject ? rawSubject.slice(0, 60) : undefined;
    const cleanDate = sanitizeRelevantDate(input.relevantDate);
    const cleanFollowUp = isTaskOrGoal ? sanitizeIsoTimestamp(input.followUpAt) : undefined;
    const cleanNeedsDetail = rawNeedsDetail ? rawNeedsDetail.slice(0, 160) : undefined;
    const cleanStatus: MemoryStatus | undefined = isTaskOrGoal
      ? input.status === 'done'
        ? 'done'
        : 'active'
      : undefined;

    if (
      isUnsafeSecretMemory(
        cleanTitle,
        `${cleanDetail} ${rawLinksText}`.trim(),
        cleanSubject || '',
        cleanNeedsDetail || ''
      )
    ) {
      throw new Error('Sensitive secrets cannot be saved in personal memory.');
    }

    const normalized = cleanTitle.toLowerCase();
    const incomingTokens = normalizeTokens(cleanTitle);

    const existing = this.items.find((m) => {
      if (m.title.trim().toLowerCase() === normalized) return true;
      // Avoid near-duplicate learned notes in the same category/subject
      if (input.source === 'learned' && m.category === cleanCat) {
        const sameSubj = (m.subject || 'self').toLowerCase() === (cleanSubject || 'self').toLowerCase();
        if (sameSubj && incomingTokens.size >= 2) {
          const existingTokens = normalizeTokens(m.title);
          if (tokenOverlapRatio(incomingTokens, existingTokens) >= 0.8) {
            return true;
          }
        }
      }
      return false;
    });

    if (existing) {
      const mergedTitle = cleanTitle || existing.title;
      const mergedDetail = cleanDetail || existing.detail;
      const mergedSubject = cleanSubject !== undefined ? cleanSubject : existing.subject;
      const mergedNeedsDetail = cleanNeedsDetail !== undefined ? cleanNeedsDetail : existing.needsDetail;
      if (
        isUnsafeSecretMemory(
          mergedTitle,
          `${mergedDetail} ${rawLinksText}`.trim(),
          mergedSubject || '',
          mergedNeedsDetail || ''
        )
      ) {
        throw new Error('Sensitive secrets cannot be saved in personal memory.');
      }
      const prevCategory = existing.category;
      const prevSlug = existing.slug;
      existing.category = cleanCat;
      existing.title = mergedTitle;
      existing.detail = mergedDetail;
      if (!existing.slug || prevCategory !== cleanCat) {
        const usedSlugs = this.collectUsedSlugs(existing.id);
        const nextSlug = buildMemorySlug(cleanCat, mergedTitle, mergedSubject, usedSlugs);
        existing.slug = nextSlug;
        if (prevSlug && prevSlug !== nextSlug) {
          this.rewriteLinksAcrossMemories(`${prevSlug}.md`, `${nextSlug}.md`);
        }
      }
      if (cleanSubject !== undefined) existing.subject = cleanSubject;
      if (cleanDate !== undefined) existing.relevantDate = cleanDate;
      if (isTaskOrGoal) {
        if (cleanStatus !== undefined) existing.status = cleanStatus;
        if (cleanFollowUp !== undefined) existing.followUpAt = cleanFollowUp;
        if (sanitizeGoalArea(input.goalArea)) existing.goalArea = sanitizeGoalArea(input.goalArea);
        else if (!existing.goalArea) existing.goalArea = inferGoalArea(mergedTitle, mergedDetail);
      } else {
        delete existing.status;
        delete existing.goalArea;
        delete existing.followUpAt;
        delete existing.lastFollowedUpAt;
      }
      if (cleanNeedsDetail !== undefined) existing.needsDetail = cleanNeedsDetail;
      if (Array.isArray(input.links)) {
        const mergedLinks = sanitizeMemoryLinks(
          [...(existing.links || []), ...input.links],
          existing.slug ? `${existing.slug}.md` : undefined
        );
        if (mergedLinks) existing.links = mergedLinks;
      }
      existing.updatedAt = new Date().toISOString();
      this.persist();
      this.emit();
      return this.cloneItem(existing);
    }

    const usedSlugs = this.collectUsedSlugs();
    const slug = buildMemorySlug(cleanCat, cleanTitle, cleanSubject, usedSlugs);
    const cleanLinks = sanitizeMemoryLinks(input.links, `${slug}.md`);

    const item: MemoryItem = {
      id: `mem-${uuid().slice(0, 8)}`,
      category: cleanCat,
      title: cleanTitle,
      detail: cleanDetail,
      ...(cleanGoalArea ? { goalArea: cleanGoalArea } : {}),
      ...(cleanSubject ? { subject: cleanSubject } : {}),
      ...(cleanDate ? { relevantDate: cleanDate } : {}),
      ...(cleanStatus ? { status: cleanStatus } : {}),
      ...(cleanFollowUp ? { followUpAt: cleanFollowUp } : {}),
      ...(cleanNeedsDetail ? { needsDetail: cleanNeedsDetail } : {}),
      slug,
      ...(cleanLinks ? { links: cleanLinks } : {}),
      source: input.source || 'manual',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.items.unshift(item);
    // Keep personal memory clean and bounded (120 items) — evict oldest learned notes (preferring completed tasks) before manual entries!
    const evictedNotePaths = new Set<string>();
    while (this.items.length > 120) {
      let evictIdx = -1;
      for (let i = this.items.length - 1; i >= 0; i--) {
        if (this.items[i].source === 'learned' && this.items[i].status === 'done') {
          evictIdx = i;
          break;
        }
      }
      if (evictIdx < 0) {
        for (let i = this.items.length - 1; i >= 0; i--) {
          if (this.items[i].source === 'learned') {
            evictIdx = i;
            break;
          }
        }
      }
      const evicted = evictIdx >= 0 ? this.items.splice(evictIdx, 1)[0] : this.items.pop();
      if (evicted?.slug) evictedNotePaths.add(`${evicted.slug}.md`.toLowerCase());
    }
    if (evictedNotePaths.size > 0) {
      for (const m of this.items) {
        if (!m.links?.length) continue;
        const filtered = m.links.filter((l) => !evictedNotePaths.has(l.toLowerCase()));
        if (filtered.length !== m.links.length) {
          if (filtered.length) m.links = filtered;
          else delete m.links;
        }
      }
    }
    this.persist();
    this.emit();
    return this.cloneItem(item);
  }

  update(
    id: string,
    patch: {
      category?: MemoryCategory;
      title?: string;
      detail?: string;
      goalArea?: GoalArea | null;
      subject?: string | null;
      relevantDate?: string | null;
      status?: MemoryStatus | null;
      followUpAt?: string | null;
      needsDetail?: string | null;
      links?: string[] | null;
      source?: 'learned' | 'manual';
      skipReopenFloor?: boolean;
    }
  ): MemoryItem | null {
    const existing = this.items.find((m) => m.id === id);
    if (!existing) return null;

    const rawNextTitle =
      typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim() : existing.title;
    const rawNextDetail = typeof patch.detail === 'string' ? patch.detail.trim() : existing.detail;
    const rawNextSubject =
      patch.subject === null
        ? ''
        : typeof patch.subject === 'string'
          ? patch.subject.trim()
          : existing.subject || '';
    const rawNextNeedsDetail =
      patch.needsDetail === null || patch.needsDetail === ''
        ? ''
        : typeof patch.needsDetail === 'string'
          ? patch.needsDetail.trim()
          : existing.needsDetail || '';
    const rawLinksText = Array.isArray(patch.links) ? patch.links.join(' ') : '';

    if (
      isUnsafeSecretMemory(
        rawNextTitle,
        `${rawNextDetail} ${rawLinksText}`.trim(),
        rawNextSubject,
        rawNextNeedsDetail
      )
    ) {
      throw new Error('Sensitive secrets cannot be saved in personal memory.');
    }

    const nextTitle = rawNextTitle.slice(0, 220);
    const nextDetail = rawNextDetail.slice(0, 400);
    const nextSubject = rawNextSubject ? rawNextSubject.slice(0, 60) : undefined;
    const nextNeedsDetail = rawNextNeedsDetail ? rawNextNeedsDetail.slice(0, 160) : undefined;

    if (
      isUnsafeSecretMemory(
        nextTitle,
        `${nextDetail} ${rawLinksText}`.trim(),
        nextSubject || '',
        nextNeedsDetail || ''
      )
    ) {
      throw new Error('Sensitive secrets cannot be saved in personal memory.');
    }

    const prevCategory = existing.category;
    const prevSlug = existing.slug;
    if (patch.category !== undefined) {
      existing.category = sanitizeMemoryCategory(patch.category);
    }
    existing.title = nextTitle;
    existing.detail = nextDetail;
    if (nextSubject) existing.subject = nextSubject;
    else delete existing.subject;

    if (!existing.slug || prevCategory !== existing.category) {
      const usedSlugs = this.collectUsedSlugs(existing.id);
      const nextSlug = buildMemorySlug(existing.category, nextTitle, nextSubject, usedSlugs);
      existing.slug = nextSlug;
      if (prevSlug && prevSlug !== nextSlug) {
        this.rewriteLinksAcrossMemories(`${prevSlug}.md`, `${nextSlug}.md`);
      }
    }

    if (nextNeedsDetail) existing.needsDetail = nextNeedsDetail;
    else delete existing.needsDetail;

    if (patch.links === null) {
      delete existing.links;
    } else if (Array.isArray(patch.links)) {
      const cleaned = sanitizeMemoryLinks(
        patch.links,
        existing.slug ? `${existing.slug}.md` : undefined
      );
      if (cleaned) existing.links = cleaned;
      else delete existing.links;
    }

    if (patch.relevantDate === null || patch.relevantDate === '') {
      delete existing.relevantDate;
    } else if (typeof patch.relevantDate === 'string') {
      // Only overwrite an existing valid relevantDate if the incoming non-empty date parses cleanly
      const cleanDate = sanitizeRelevantDate(patch.relevantDate);
      if (cleanDate) existing.relevantDate = cleanDate;
    }

    const nextIsTaskOrGoal = existing.category === 'task' || existing.category === 'goal';
    if (!nextIsTaskOrGoal) {
      // Never leave orphaned 'done' status, goalArea, or followUpAt when switching away from task/goal!
      delete existing.status;
      delete existing.goalArea;
      delete existing.followUpAt;
      delete existing.lastFollowedUpAt;
      delete existing.reopenedAt;
    } else {
      const prevStatus = existing.status;
      if (patch.goalArea === null) {
        existing.goalArea = inferGoalArea(nextTitle, nextDetail);
      } else if (patch.goalArea !== undefined) {
        const cleanArea = sanitizeGoalArea(patch.goalArea);
        if (cleanArea) existing.goalArea = cleanArea;
      } else if (!existing.goalArea) {
        existing.goalArea = inferGoalArea(nextTitle, nextDetail);
      }
      if (patch.status === null) {
        existing.status = 'active';
      } else if (patch.status === 'active' || patch.status === 'done') {
        existing.status = patch.status;
        if (patch.status === 'done') {
          delete existing.followUpAt;
          delete existing.needsDetail;
        }
      } else if (!existing.status) {
        existing.status = 'active';
      }
      if (prevStatus === 'done' && existing.status === 'active' && !patch.skipReopenFloor) {
        existing.reopenedAt = new Date().toISOString();
      }

      if (patch.followUpAt === null || patch.followUpAt === '') {
        delete existing.followUpAt;
      } else if (typeof patch.followUpAt === 'string' && existing.status !== 'done') {
        const cleanFollowUp = sanitizeIsoTimestamp(patch.followUpAt);
        if (cleanFollowUp) existing.followUpAt = cleanFollowUp;
      }
    }

    if (patch.source === 'manual' || patch.source === 'learned') {
      existing.source = patch.source;
    }

    existing.updatedAt = new Date().toISOString();
    this.persist();
    this.emit();
    return this.cloneItem(existing);
  }

  /**
   * Atomically marks multiple active tasks as done in ONE single encrypted write (respects Cloud Run GCS FUSE!).
   * Strictly touches only existing `category === 'task'` items whose status is not already `'done'`.
   */
  completeTasksBatch(ids: string[]): string[] {
    const completed: string[] = [];
    const nowIso = new Date().toISOString();
    for (const id of ids) {
      const existing = this.items.find((m) => m.id === id);
      if (!existing || existing.category !== 'task' || existing.status === 'done') continue;
      existing.status = 'done';
      delete existing.followUpAt;
      delete existing.needsDetail;
      existing.updatedAt = nowIso;
      completed.push(existing.id);
    }
    if (completed.length > 0) {
      this.persist();
      this.emit();
    }
    return completed;
  }

  /**
   * Records that Haven proactively checked in on an active task/goal so we never nag back-to-back.
   */
  markFollowedUp(id: string, nextFollowUpAt?: string | null, now = new Date()): MemoryItem | null {
    const existing = this.items.find((m) => m.id === id);
    if (!existing) return null;
    existing.lastFollowedUpAt = now.toISOString();
    if (nextFollowUpAt === null) {
      delete existing.followUpAt;
    } else if (typeof nextFollowUpAt === 'string') {
      const clean = sanitizeIsoTimestamp(nextFollowUpAt);
      if (clean) existing.followUpAt = clean;
    } else if (existing.followUpAt && Date.parse(existing.followUpAt) <= now.getTime()) {
      // Clear past-due one-time followUpAt once delivered
      delete existing.followUpAt;
    }
    existing.updatedAt = now.toISOString();
    this.persist();
    this.emit();
    return this.cloneItem(existing);
  }

  listActiveTasksAndGoals(): MemoryItem[] {
    return this.items
      .filter((m) => (m.category === 'task' || m.category === 'goal') && m.status !== 'done')
      .map((m) => this.cloneItem(m));
  }

  hasIncompleteDetailMemories(): boolean {
    return this.items.some((m) => Boolean(m.needsDetail && m.status !== 'done'));
  }

  delete(id: string): boolean {
    const target = this.items.find((m) => m.id === id);
    if (!target) return false;
    const deletedNotePath = target.slug ? `${target.slug}.md`.toLowerCase() : null;
    this.items = this.items.filter((m) => m.id !== id);
    if (deletedNotePath) {
      for (const item of this.items) {
        if (!item.links?.length) continue;
        const filtered = item.links.filter((l) => l.toLowerCase() !== deletedNotePath);
        if (filtered.length !== item.links.length) {
          if (filtered.length) item.links = filtered;
          else delete item.links;
        }
      }
    }
    this.persist();
    this.emit();
    return true;
  }

  /**
   * Finds memories with a `relevantDate` (annual birthdays/anniversaries or specific future dates)
   * occurring today or within the next `maxDaysAhead` days in the user's local timezone.
   */
  findUpcomingDateMemories(
    userTimeZone?: string,
    now = new Date(),
    maxDaysAhead = 3
  ): UpcomingMemoryDateMatch[] {
    const tz = sanitizeTimeZone(userTimeZone);
    const todayZ = getZonedParts(now, tz);
    const todayUtcDay = Date.UTC(todayZ.year, todayZ.month - 1, todayZ.day);
    const matches: UpcomingMemoryDateMatch[] = [];

    for (const item of this.items) {
      if (!item.relevantDate) continue;
      // Completed tasks never fire date alerts, and active tasks/goals are handled exclusively by Priority 6 (no double-firing!)
      if (item.status === 'done' || item.category === 'task' || item.category === 'goal') continue;
      let targetYear: number;
      let targetMonth: number;
      let targetDay: number;

      const annual = item.relevantDate.match(/^(\d{2})-(\d{2})$/);
      const full = !annual ? item.relevantDate.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
      const clampDayForYear = (yr: number, mo: number, dy: number): number => {
        const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
        return Math.min(dy, lastDay);
      };

      if (annual) {
        targetMonth = Number(annual[1]);
        const rawDay = Number(annual[2]);
        targetYear = todayZ.year;
        targetDay = clampDayForYear(targetYear, targetMonth, rawDay);
        // Handle Dec -> Jan year rollover (e.g. today is Dec 30 and birthday is Jan 1)
        const thisYearUtc = Date.UTC(targetYear, targetMonth - 1, targetDay);
        if (thisYearUtc < todayUtcDay) {
          targetYear += 1;
          targetDay = clampDayForYear(targetYear, targetMonth, rawDay);
        }
      } else if (full) {
        targetYear = Number(full[1]);
        targetMonth = Number(full[2]);
        targetDay = clampDayForYear(targetYear, targetMonth, Number(full[3]));
      } else {
        continue;
      }

      const targetUtcDay = Date.UTC(targetYear, targetMonth - 1, targetDay);
      const daysUntil = Math.round((targetUtcDay - todayUtcDay) / 86_400_000);
      if (daysUntil >= 0 && daysUntil <= maxDaysAhead) {
        const targetDateIso = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
        const labelDt = new Date(Date.UTC(targetYear, targetMonth - 1, targetDay, 12));
        const targetDateLabel = labelDt.toLocaleDateString('en-US', {
          timeZone: 'UTC',
          weekday: 'short',
          month: 'short',
          day: 'numeric',
        });
        matches.push({ item: this.cloneItem(item), daysUntil, targetDateIso, targetDateLabel });
      }
    }

    return matches.sort((a, b) => a.daysUntil - b.daysUntil);
  }

  /**
   * Finds active tasks and goals that warrant a thoughtful proactive check-in right now:
   * - Scheduled followUpAt is due
   * - Target relevantDate is today or within 2 days
   * - Active task has been open >= 24h without a follow-up in 48h
   * - Active goal has been open >= 72h without a follow-up in 7 days
   */
  findProactiveTaskOrGoalCandidates(
    userTimeZone?: string,
    now = new Date()
  ): ProactiveTaskOrGoalCandidate[] {
    const nowMs = now.getTime();
    const tz = sanitizeTimeZone(userTimeZone);
    const todayZ = getZonedParts(now, tz);
    const todayUtcDay = Date.UTC(todayZ.year, todayZ.month - 1, todayZ.day);
    const out: ProactiveTaskOrGoalCandidate[] = [];

    for (const item of this.items) {
      if ((item.category !== 'task' && item.category !== 'goal') || item.status === 'done') continue;
      const lastFollowMs = item.lastFollowedUpAt ? Date.parse(item.lastFollowedUpAt) : 0;
      const createdMs = Date.parse(item.createdAt) || 0;
      const updatedMs = Date.parse(item.updatedAt) || createdMs;
      const msSinceFollow = lastFollowMs ? nowMs - lastFollowMs : Infinity;
      const msSinceUpdated = nowMs - updatedMs;

      // 1. Explicit followUpAt schedule: strictly respect future followUpAt (NEVER fall through and nag early!),
      // and fire on time when followUpAt was explicitly scheduled AFTER the last follow-up (e.g. user tapped "Remind tomorrow" at 3 PM -> fires at 9 AM next day!)
      if (item.followUpAt) {
        const followMs = Date.parse(item.followUpAt);
        if (!Number.isNaN(followMs)) {
          if (followMs > nowMs) {
            continue;
          }
          if (lastFollowMs === 0 || followMs > lastFollowMs || msSinceFollow >= 20 * 3_600_000) {
            out.push({
              item: this.cloneItem(item),
              reason: 'scheduled_followup',
              score: 100,
              summary: `Scheduled follow-up for active ${item.category}: "${item.title}"${item.detail ? ` — ${item.detail}` : ''}.`,
            });
          }
          continue;
        }
      }

      // 2. Approaching target date (0..2 days away)
      if (item.relevantDate) {
        const full = item.relevantDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (full && msSinceFollow >= 24 * 3_600_000) {
          const targetUtc = Date.UTC(Number(full[1]), Number(full[2]) - 1, Number(full[3]));
          const daysUntil = Math.round((targetUtc - todayUtcDay) / 86_400_000);
          if (daysUntil >= 0 && daysUntil <= 2) {
            const whenLabel = daysUntil === 0 ? 'today' : daysUntil === 1 ? 'tomorrow' : `in ${daysUntil} days`;
            out.push({
              item: this.cloneItem(item),
              reason: 'deadline_approaching',
              score: 90 - daysUntil * 5,
              summary: `Active ${item.category} deadline ${whenLabel} (${item.relevantDate}): "${item.title}"${item.detail ? ` — ${item.detail}` : ''}.`,
            });
            continue;
          }
        }
      }

      // 3. Open active task that hasn't been touched in >= 24h (and not followed up in 48h)
      if (
        item.category === 'task' &&
        msSinceUpdated >= 24 * 3_600_000 &&
        msSinceFollow >= 48 * 3_600_000
      ) {
        const daysOpen = Math.max(1, Math.round((nowMs - createdMs) / 86_400_000));
        out.push({
          item: this.cloneItem(item),
          reason: 'active_task_checkin',
          score: 65 + Math.min(15, daysOpen),
          summary: `Active task open for ${daysOpen} ${daysOpen === 1 ? 'day' : 'days'}: "${item.title}"${item.detail ? ` — ${item.detail}` : ''}.`,
        });
        continue;
      }

      // 4. Ongoing active goal gentle progress check-in (>= 72h untouched, at most once per 7 days)
      if (
        item.category === 'goal' &&
        msSinceUpdated >= 72 * 3_600_000 &&
        msSinceFollow >= 7 * 86_400_000
      ) {
        out.push({
          item: this.cloneItem(item),
          reason: 'active_goal_checkin',
          score: 45,
          summary: `Active personal goal check-in: "${item.title}"${item.detail ? ` — ${item.detail}` : ''}.`,
        });
      }
    }

    return out.sort((a, b) => b.score - a.score).slice(0, 5);
  }

  /**
   * Returns active tasks genuinely relevant TODAY (due within 0–2 days or scheduled for follow-up today)
   * so distant open tasks never force empty Morning Briefings on calm days.
   */
  findMorningRelevantTasks(userTimeZone?: string, now = new Date()): MemoryItem[] {
    const tz = sanitizeTimeZone(userTimeZone);
    const todayZ = getZonedParts(now, tz);
    const todayKey = `${todayZ.year}-${String(todayZ.month).padStart(2, '0')}-${String(todayZ.day).padStart(2, '0')}`;
    const todayUtcDay = Date.UTC(todayZ.year, todayZ.month - 1, todayZ.day);
    const nowMs = now.getTime();
    const results: MemoryItem[] = [];

    for (const item of this.items) {
      if (item.category !== 'task' || item.status === 'done') continue;
      let relevantToday = false;
      if (item.followUpAt) {
        const fMs = Date.parse(item.followUpAt);
        if (!Number.isNaN(fMs)) {
          const fz = getZonedParts(new Date(fMs), tz);
          const fKey = `${fz.year}-${String(fz.month).padStart(2, '0')}-${String(fz.day).padStart(2, '0')}`;
          if (fKey === todayKey || fMs <= nowMs) relevantToday = true;
        }
      }
      if (!relevantToday && item.relevantDate) {
        const full = item.relevantDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (full) {
          const targetUtc = Date.UTC(Number(full[1]), Number(full[2]) - 1, Number(full[3]));
          const daysUntil = Math.round((targetUtc - todayUtcDay) / 86_400_000);
          if (daysUntil >= 0 && daysUntil <= 2) relevantToday = true;
        }
      }
      if (relevantToday) results.push(this.cloneItem(item));
    }
    return results;
  }

  /**
   * Relevance-ranked personal memory context for LLM prompts.
   * Prioritizes active tasks/goals, people, preferences, missing-detail notes, and memories relevant to the current message.
   */
  toPromptContext(queryText?: string): string {
    if (!this.items.length) return '(no saved personal memories yet)';

    const qTokens = queryText ? normalizeTokens(queryText) : new Set<string>();
    const scored = this.items.map((m, idx) => {
      let score = 0;
      if ((m.category === 'task' || m.category === 'goal') && m.status !== 'done') score += 9;
      else if (m.status === 'done') score -= 4;
      if (m.category === 'person' || m.category === 'preference' || m.category === 'lesson') score += 6;
      if (m.relevantDate) score += 4;
      if (m.needsDetail) score += 5;
      score += Math.max(0, 5 - idx * 0.15); // mild recency preference
      if (qTokens.size > 0) {
        const mTokens = normalizeTokens(`${m.title} ${m.detail} ${m.subject || ''}`);
        let hits = 0;
        for (const t of qTokens) if (mTokens.has(t)) hits++;
        score += hits * 10;
      }
      return { m, score };
    });

    const selected = scored
      .sort((a, b) => b.score - a.score)
      .slice(0, 32)
      .map(({ m }) => {
        const statusBit =
          m.category === 'task' || m.category === 'goal'
            ? m.status === 'done'
              ? ' [DONE]'
              : ' [ACTIVE]'
            : '';
        const subjBit =
          m.subject && m.subject.toLowerCase() !== 'self' ? ` (about: ${m.subject})` : '';
        const dateBit = m.relevantDate ? ` [Date: ${formatRelevantDateHuman(m.relevantDate)}]` : '';
        const missingBit = m.needsDetail ? ` [Still missing: ${m.needsDetail}]` : '';
        return `- [${m.category}]${statusBit}${subjBit} ${m.title}${m.detail ? `: ${m.detail}` : ''}${dateBit}${missingBit}`;
      });

    return selected.join('\n');
  }

  /**
   * Compact ID-tagged catalog passed to the conversational memory manager so Haven can
   * accurately update, complete, fill in missing details, or forget existing memories instead of creating duplicates.
   */
  toEditableCatalog(): string {
    if (!this.items.length) return '(none saved yet)';
    return this.items
      .slice(0, 50)
      .map((m) => {
        const notePath = m.slug ? ` | path=${m.slug}.md` : '';
        const st = m.status ? ` | status=${m.status}` : '';
        const subj = m.subject ? ` | subject=${m.subject}` : '';
        const dt = m.relevantDate ? ` | date=${m.relevantDate}` : '';
        const fu = m.followUpAt ? ` | followUp=${m.followUpAt.slice(0, 16)}` : '';
        const nd = m.needsDetail ? ` | needsDetail="${m.needsDetail}"` : '';
        const ln = m.links?.length ? ` | links=[${m.links.join(', ')}]` : '';
        return `- id=${m.id} [${m.category}${notePath}${st}${subj}${dt}${fu}${nd}${ln}] ${m.title}${m.detail ? ` — ${m.detail}` : ''}`;
      })
      .join('\n');
  }

  /**
   * Age- and source-annotated full catalog passed to Haven's holistic Brain Consolidation Sweep
   * so stale one-off meetings/expired dates are obvious and lasting memories can be woven together.
   */
  toConsolidationCatalog(now = new Date()): string {
    if (!this.items.length) return '(none saved yet)';
    const nowMs = now.getTime();
    const formatAge = (iso: string): string => {
      const ms = Date.parse(iso);
      if (Number.isNaN(ms)) return 'unknown';
      const diffHours = Math.max(0, Math.round((nowMs - ms) / 3_600_000));
      if (diffHours < 24) return `${diffHours}h ago`;
      const days = Math.round(diffHours / 24);
      return `${days}d ago`;
    };
    return this.items
      .slice(0, 120)
      .map((m) => {
        const notePath = m.slug ? ` | path=${m.slug}.md` : '';
        const src = ` | source=${m.source}`;
        const age = ` | created=${formatAge(m.createdAt)}`;
        const st = m.status ? ` | status=${m.status}` : '';
        const subj = m.subject ? ` | subject=${m.subject}` : '';
        const dt = m.relevantDate ? ` | date=${m.relevantDate}` : '';
        const fu = m.followUpAt ? ` | followUp=${m.followUpAt.slice(0, 16)}` : '';
        const nd = m.needsDetail ? ` | needsDetail="${m.needsDetail}"` : '';
        const ln = m.links?.length ? ` | links=[${m.links.join(', ')}]` : '';
        return `- id=${m.id} [${m.category}${notePath}${src}${age}${st}${subj}${dt}${fu}${nd}${ln}] ${m.title}${m.detail ? ` — ${m.detail}` : ''}`;
      })
      .join('\n');
  }

  /**
   * Atomically applies a batch of holistic brain consolidation operations (rewrites, task completions,
   * semantic cross-linking, duplicate merges, and expired transient clutter pruning) in a SINGLE
   * encrypted write (GCS FUSE safe!) while enforcing strict durability, prompt-injection, override,
   * and cascade-free merge protections.
   */
  applyConsolidationBatch(
    ops: BrainConsolidationOp[],
    opts?: {
      extraValidNotePaths?: Iterable<string>;
      protectedIds?: Iterable<string>;
      userTimeZone?: string;
      now?: Date;
    }
  ): BrainConsolidationBatchResult {
    if (!ops.length || !this.items.length) {
      return { deleted: 0, updated: 0, linked: 0, merged: 0, slugRedirects: {} };
    }

    const now = opts?.now || new Date();
    const nowIso = now.toISOString();
    const tz = sanitizeTimeZone(opts?.userTimeZone);
    const todayZ = getZonedParts(now, tz);
    const todayUtcDay = Date.UTC(todayZ.year, todayZ.month - 1, todayZ.day);
    const twoDayGraceUtcDay = todayUtcDay - 2 * 86_400_000;

    const isProtectedDate = (relevantDate?: string): boolean => {
      if (!relevantDate) return false;
      if (/^\d{2}-\d{2}$/.test(relevantDate)) return true;
      const full = relevantDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!full) return false;
      const targetUtc = Date.UTC(Number(full[1]), Number(full[2]) - 1, Number(full[3]));
      return targetUtc >= twoDayGraceUtcDay;
    };

    const isDurableMemory = (m: MemoryItem): boolean =>
      DURABLE_CONSOLIDATION_CATEGORIES.has(m.category) ||
      (m.category === 'task' && m.status !== 'done') ||
      isProtectedDate(m.relevantDate);

    // Pre-batch snapshots (computed BEFORE Pass 1a so no update op can ever downgrade/unlock Pass 2 deletes,
    // no same-batch subject edit can pivot/widen identity, and vacated slugs are NEVER reused in the same batch!)
    const protectedIdSet = new Set<string>(opts?.protectedIds || []);
    const initialDurableIds = new Set<string>();
    const reservedBatchSlugs = new Set<string>();
    const initialLinksById = new Map<string, Set<string>>();
    const initialSubjectById = new Map<string, string | undefined>();
    const initialNoteBlobById = new Map<string, string>();
    const initialTokensById = new Map<string, Set<string>>();
    const existingBrainTextParts: string[] = [];
    for (const m of this.items) {
      if (isDurableMemory(m)) initialDurableIds.add(m.id);
      if (m.slug) reservedBatchSlugs.add(m.slug.toLowerCase());
      initialLinksById.set(m.id, new Set((m.links || []).map((l) => l.toLowerCase())));
      initialSubjectById.set(m.id, m.subject);
      const noteBlob = `${m.title} ${m.detail}`;
      initialNoteBlobById.set(m.id, noteBlob);
      initialTokensById.set(m.id, normalizeTokens(noteBlob));
      existingBrainTextParts.push(`${m.title} ${m.detail} ${m.subject || ''} ${m.needsDetail || ''}`);
    }
    const existingBrainCorpus = existingBrainTextParts.join('\n');
    const corpusUrls = extractNormalizedUrls(existingBrainCorpus);
    const corpusEmails = extractNormalizedEmails(existingBrainCorpus);

    // Build canonical valid-path map (all surviving memory paths + custom .md paths + USER.md)
    const validPathMap = new Map<string, string>();
    const rebuildValidPaths = () => {
      validPathMap.clear();
      validPathMap.set('user.md', 'USER.md');
      if (opts?.extraValidNotePaths) {
        for (const p of opts.extraValidNotePaths) {
          const norm = normalizeBrainLinkTarget(p);
          if (norm && !NON_MEMORY_LINK_EXCLUDES.has(norm.toLowerCase())) {
            validPathMap.set(norm.toLowerCase(), norm);
          }
        }
      }
      for (const m of this.items) {
        if (m.slug) {
          const np = `${m.slug}.md`;
          validPathMap.set(np.toLowerCase(), np);
        }
      }
    };
    rebuildValidPaths();

    let mutated = false;
    let deletedCount = 0;
    let mergedCount = 0;

    // Pass 1a: Process non-link field updates first (so merged surviving notes receive enriched details
    // and ALL category-move slugRedirects are finalized BEFORE Pass 1b resolves cross-links!)
    const updateOps = ops.filter((o): o is Extract<BrainConsolidationOp, { op: 'update' }> => o.op === 'update');
    const slugRedirects = new Map<string, string>();
    const updatedContentIds = new Set<string>();
    const blockedContentUpdateIds = new Set<string>();
    const resolveTargetPath = (rawPath: string): string => {
      let cur = rawPath;
      for (let hop = 0; hop < 4; hop++) {
        const next = slugRedirects.get(cur.toLowerCase());
        if (!next || next.toLowerCase() === cur.toLowerCase()) break;
        cur = next;
      }
      return cur;
    };

    const opHasNonLinkFields = (op: Extract<BrainConsolidationOp, { op: 'update' }>): boolean =>
      op.title !== undefined ||
      op.detail !== undefined ||
      op.category !== undefined ||
      op.subject !== undefined ||
      op.relevantDate !== undefined ||
      op.status !== undefined ||
      op.needsDetail !== undefined;

    for (const op of updateOps) {
      const existing = this.items.find((m) => m.id === op.id);
      if (!existing) continue;
      const carriesContentEdit = opHasNonLinkFields(op);

      // Never text-overwrite manual notes, user-overridden Markdown notes, or system-authoritative lessons (links-only!)
      if (
        existing.source === 'manual' ||
        protectedIdSet.has(existing.id) ||
        existing.category === 'lesson'
      ) {
        if (carriesContentEdit) blockedContentUpdateIds.add(existing.id);
        continue;
      }

      let contentChanged = false;
      const nextTitle =
        typeof op.title === 'string' && op.title.trim()
          ? op.title.trim().slice(0, 120)
          : existing.title;
      // Never wipe existing detail to empty string when LLM emits "" placeholder
      const nextDetail =
        typeof op.detail === 'string' && op.detail.trim()
          ? op.detail.trim().slice(0, 400)
          : existing.detail;
      // Never let "subject": null or "self" erase an existing non-self person/pet subject (e.g. Mom's allergy or Milo's meds!),
      // never reassign a self memory to a non-self entity unless word-boundary grounded in its original text,
      // and always validate against PRE-BATCH initialSubjectById/initialNoteBlobById (blocking 2-op subject pivots!).
      const origSubject = initialSubjectById.get(existing.id);
      const origNoteBlob = initialNoteBlobById.get(existing.id) || `${existing.title} ${existing.detail}`;
      const existingHasNonSelfSubject = isNonSelfSubject(origSubject);
      let nextSubject: string | undefined = existing.subject;
      if (op.subject === null) {
        if (!existingHasNonSelfSubject) {
          nextSubject = undefined;
        }
      } else if (typeof op.subject === 'string') {
        const trimmedSubj = op.subject.trim().slice(0, 60);
        if (!trimmedSubj || !isNonSelfSubject(trimmedSubj)) {
          // Normalize 'self'/'user'/'me' to undefined rather than storing literal 'self'
          if (!existingHasNonSelfSubject) {
            nextSubject = undefined;
          }
        } else if (!existingHasNonSelfSubject) {
          // Pre-batch self/untagged note -> ONLY assign a non-self subject if its distinctive token appears word-bounded in the original note!
          const nextSubjTokens = normalizeSubjectTokens(trimmedSubj);
          if (
            nextSubjTokens.size > 0 &&
            Array.from(nextSubjTokens).some((t) => hasWordTokenMatch(origNoteBlob, t))
          ) {
            nextSubject = trimmedSubj;
          }
        } else {
          // Existing non-self subject -> only allow refinement preserving a distinctive PRE-BATCH subject token
          // (e.g. "Jake" -> "Jake Miller"), OR refining a purely generic label (e.g. "friend") to a name word-boundary matched in the original note!
          const prevSubjTokens = normalizeSubjectTokens(origSubject);
          const nextSubjTokens = normalizeSubjectTokens(trimmedSubj);
          if (prevSubjTokens.size > 0) {
            const sharesDistinctiveToken =
              nextSubjTokens.size > 0 && Array.from(nextSubjTokens).some((t) => prevSubjTokens.has(t));
            if (sharesDistinctiveToken) {
              nextSubject = trimmedSubj;
            }
          } else if (
            nextSubjTokens.size > 0 &&
            Array.from(nextSubjTokens).some((t) => hasWordTokenMatch(origNoteBlob, t))
          ) {
            nextSubject = trimmedSubj;
          }
        }
      }
      const nextNeedsDetail =
        op.needsDetail === null || op.needsDetail === ''
          ? undefined
          : typeof op.needsDetail === 'string'
            ? op.needsDetail.trim().slice(0, 160) || undefined
            : existing.needsDetail;
      const rawLinksText = Array.isArray(op.links) ? op.links.join(' ') : '';

      if (
        isUnsafeSecretMemory(
          nextTitle,
          `${nextDetail} ${rawLinksText}`.trim(),
          nextSubject || '',
          nextNeedsDetail || ''
        )
      ) {
        if (carriesContentEdit) blockedContentUpdateIds.add(existing.id);
        continue;
      }

      // Reject any op trying to escalate into a prompt-authoritative 'lesson' or inject new URLs/emails/directives
      if (op.category === 'lesson') {
        if (carriesContentEdit) blockedContentUpdateIds.add(existing.id);
        continue;
      }
      const nextBlob = `${nextTitle} ${nextDetail} ${nextSubject || ''} ${nextNeedsDetail || ''}`;
      const prevItemBlob = `${existing.title} ${existing.detail} ${existing.subject || ''} ${existing.needsDetail || ''}`;
      if (hasSuspiciousConsolidationInjection(nextBlob, prevItemBlob, corpusUrls, corpusEmails)) {
        if (carriesContentEdit) blockedContentUpdateIds.add(existing.id);
        continue;
      }

      const prevCategory = existing.category;
      const prevSlug = existing.slug;

      // Only accept strictly valid categories; forbid downgrading durable categories to task/plan/idea
      // and forbid downgrading active tasks to plan/idea!
      let nextCategory = existing.category;
      if (op.category !== undefined && isValidMemoryCategory(op.category)) {
        const candidateCat = op.category;
        const isDowngradingDurableCat =
          DURABLE_CONSOLIDATION_CATEGORIES.has(existing.category) &&
          (candidateCat === 'task' || candidateCat === 'plan' || candidateCat === 'idea');
        const isDowngradingActiveTask =
          existing.category === 'task' &&
          existing.status !== 'done' &&
          (candidateCat === 'plan' || candidateCat === 'idea');
        if (!isDowngradingDurableCat && !isDowngradingActiveTask) {
          nextCategory = candidateCat;
        }
      }

      if (nextCategory !== existing.category) {
        existing.category = nextCategory;
        contentChanged = true;
      }
      if (nextTitle !== existing.title) {
        existing.title = nextTitle;
        contentChanged = true;
      }
      if (nextDetail !== existing.detail) {
        existing.detail = nextDetail;
        contentChanged = true;
      }
      if ((nextSubject || undefined) !== existing.subject) {
        if (nextSubject) existing.subject = nextSubject;
        else delete existing.subject;
        contentChanged = true;
      }
      if ((nextNeedsDetail || undefined) !== existing.needsDetail) {
        if (nextNeedsDetail) existing.needsDetail = nextNeedsDetail;
        else delete existing.needsDetail;
        contentChanged = true;
      }
      if (op.relevantDate === null || op.relevantDate === '') {
        // Never wipe an existing annual MM-DD or future/recent YYYY-MM-DD date during autonomous sweep
        if (existing.relevantDate && !isProtectedDate(existing.relevantDate)) {
          delete existing.relevantDate;
          contentChanged = true;
        }
      } else if (typeof op.relevantDate === 'string') {
        const cleanDate = sanitizeRelevantDate(op.relevantDate);
        if (cleanDate && cleanDate !== existing.relevantDate) {
          const existingIsAnnual = Boolean(existing.relevantDate && /^\d{2}-\d{2}$/.test(existing.relevantDate));
          const incomingIsAnnual = /^\d{2}-\d{2}$/.test(cleanDate);
          const downgradesAnnualToOneOff = existingIsAnnual && !incomingIsAnnual;
          const downgradesProtectedToExpired =
            isProtectedDate(existing.relevantDate) && !isProtectedDate(cleanDate);
          if (!downgradesAnnualToOneOff && !downgradesProtectedToExpired) {
            existing.relevantDate = cleanDate;
            contentChanged = true;
          }
        }
      }

      const nextIsTaskOrGoal = existing.category === 'task' || existing.category === 'goal';
      if (!nextIsTaskOrGoal) {
        if (existing.status || existing.followUpAt || existing.lastFollowedUpAt || existing.goalArea) {
          delete existing.status;
          delete existing.followUpAt;
          delete existing.lastFollowedUpAt;
          delete existing.goalArea;
          contentChanged = true;
        }
      } else {
        if (!existing.goalArea) {
          existing.goalArea = inferGoalArea(existing.title, existing.detail);
          contentChanged = true;
        }
        if (op.status === 'active' || op.status === 'done') {
          // Only allow autonomous sweep to mark genuine pre-existing tasks as 'done' (NEVER auto-complete goals!)
          const allowDone = op.status !== 'done' || (prevCategory === 'task' && existing.category === 'task');
          if (allowDone && existing.status !== op.status) {
            existing.status = op.status;
            if (op.status === 'done') {
              delete existing.followUpAt;
              delete existing.needsDetail;
            }
            contentChanged = true;
          }
        } else if (!existing.status) {
          existing.status = 'active';
          contentChanged = true;
        }
      }

      if (!existing.slug || prevCategory !== existing.category) {
        const usedSlugs = this.collectUsedSlugs(existing.id);
        for (const reserved of reservedBatchSlugs) usedSlugs.add(reserved);
        const nextSlug = buildMemorySlug(existing.category, existing.title, existing.subject, usedSlugs);
        reservedBatchSlugs.add(nextSlug.toLowerCase());
        existing.slug = nextSlug;
        if (prevSlug && prevSlug !== nextSlug) {
          slugRedirects.set(`${prevSlug}.md`.toLowerCase(), `${nextSlug}.md`);
          this.rewriteLinksAcrossMemories(`${prevSlug}.md`, `${nextSlug}.md`);
        }
        rebuildValidPaths();
        contentChanged = true;
      }

      if (contentChanged) {
        updatedContentIds.add(existing.id);
        mutated = true;
      }
    }

    // Pass 1b: Union validated semantic links onto ALL items (learned, manual, override-protected, lessons) using finalized slugs
    for (const op of updateOps) {
      if (!Array.isArray(op.links) || op.links.length === 0) continue;
      const existing = this.items.find((m) => m.id === op.id);
      if (!existing) continue;

      const rawLinksText = op.links.join(' ');
      if (isUnsafeSecretMemory('', rawLinksText)) continue;

      const selfPath = existing.slug ? `${existing.slug}.md` : undefined;
      const sanitizedIncoming = sanitizeMemoryLinks(op.links, selfPath) || [];
      const filteredIncoming: string[] = [];
      for (const target of sanitizedIncoming) {
        const redirected = resolveTargetPath(target);
        const canonical = validPathMap.get(redirected.toLowerCase());
        if (canonical && (!selfPath || canonical.toLowerCase() !== selfPath.toLowerCase())) {
          filteredIncoming.push(canonical);
        }
      }
      if (filteredIncoming.length > 0) {
        const prevLinks = existing.links || [];
        const merged = sanitizeMemoryLinks([...prevLinks, ...filteredIncoming], selfPath);
        const prevSet = new Set(prevLinks.map((l) => l.toLowerCase()));
        const addedAny = (merged || []).some((l) => !prevSet.has(l.toLowerCase()));
        if (merged && addedAny) {
          existing.links = merged;
        }
      }
    }

    // Pass 2: Process 'delete' ops with strict pre-batch durability, lesson/manual/override protection,
    // compatible duplicate-merge verification, and cascade-free merge checks
    const deleteOps = ops.filter((o): o is Extract<BrainConsolidationOp, { op: 'delete' }> => o.op === 'delete');
    const plannedPlainDeleteIds = new Set<string>(
      deleteOps.filter((o) => !o.mergedIntoId).map((o) => o.id)
    );
    const protectedMergeTargetIds = new Set<string>();
    const deletedNotePaths = new Set<string>();
    const deletedIds = new Set<string>();

    // Directional redundancy check when mergeTarget was NOT enriched in Pass 1a:
    // require >= 85% of target's own substantive tokens to ALREADY appear in mergeTarget
    // AND target's detail not to be materially richer than mergeTarget (never shortcut on subject alone or Math.min!)
    const isTargetRedundantInMergeTarget = (target: MemoryItem, mergeTarget: MemoryItem): boolean => {
      const tokTarget = normalizeTokens(`${target.title} ${target.detail}`);
      if (tokTarget.size === 0) return false;
      const tokMerge = normalizeTokens(`${mergeTarget.title} ${mergeTarget.detail}`);
      let shared = 0;
      for (const w of tokTarget) if (tokMerge.has(w)) shared++;
      return shared / tokTarget.size >= 0.85 && target.detail.length <= mergeTarget.detail.length + 20;
    };

    // Validate BOTH pre-batch initialSubjectById AND post-Pass-1a mergeTarget.subject so:
    // - A self note can NEVER merge into a pre-existing OR newly-tagged non-self note unless that subject is in target's text,
    // - A non-self note can NEVER silently lose its subject into an untagged self note,
    // - A non-self note can NEVER pivot across people via an untagged bridge note!
    const areSubjectsCompatibleForMerge = (target: MemoryItem, mergeTarget: MemoryItem): boolean => {
      const origTargetSubj = initialSubjectById.get(target.id);
      const origMergeSubj = initialSubjectById.get(mergeTarget.id);
      const targetSubj = isNonSelfSubject(origTargetSubj) ? origTargetSubj!.trim().toLowerCase() : '';
      const mergeOrigSubj = isNonSelfSubject(origMergeSubj) ? origMergeSubj!.trim().toLowerCase() : '';
      const mergeCurSubj = isNonSelfSubject(mergeTarget.subject) ? mergeTarget.subject!.trim().toLowerCase() : '';
      const origTargetBlob = initialNoteBlobById.get(target.id) || `${target.title} ${target.detail}`;
      const origMergeBlob = initialNoteBlobById.get(mergeTarget.id) || `${mergeTarget.title} ${mergeTarget.detail}`;

      const subjectsMatch = (a: string, b: string): boolean => {
        if (a === b) return true;
        const aToks = normalizeSubjectTokens(a);
        const bToks = normalizeSubjectTokens(b);
        return aToks.size > 0 && bToks.size > 0 && Array.from(aToks).some((t) => bToks.has(t));
      };

      if (!targetSubj) {
        if (mergeOrigSubj) {
          const mToks = normalizeSubjectTokens(mergeOrigSubj);
          if (!mToks.size || !Array.from(mToks).some((t) => hasWordTokenMatch(origTargetBlob, t))) return false;
        }
        if (mergeCurSubj) {
          const mCurToks = normalizeSubjectTokens(mergeCurSubj);
          if (!mCurToks.size || !Array.from(mCurToks).some((t) => hasWordTokenMatch(origTargetBlob, t))) return false;
        }
        return true;
      }

      if (mergeOrigSubj) {
        if (!subjectsMatch(targetSubj, mergeOrigSubj)) return false;
      } else {
        const tToks = normalizeSubjectTokens(targetSubj);
        if (!tToks.size || !Array.from(tToks).some((t) => hasWordTokenMatch(origMergeBlob, t))) return false;
      }

      if (!mergeCurSubj || !subjectsMatch(targetSubj, mergeCurSubj)) {
        return false;
      }
      return true;
    };

    const hasPostUpdateContentTransfer = (target: MemoryItem, mergeTarget: MemoryItem): boolean => {
      if (isTargetRedundantInMergeTarget(target, mergeTarget)) return true;
      const tokTarget = normalizeTokens(`${target.title} ${target.detail}`);
      if (tokTarget.size === 0) return false;
      // Inspect title + detail ONLY (never mergeTarget.subject) so pure subject refinement cannot spoof body transfer!
      const tokMerge = normalizeTokens(`${mergeTarget.title} ${mergeTarget.detail}`);
      const prevMergeTokens = initialTokensById.get(mergeTarget.id) || new Set<string>();
      const missingBefore = Array.from(tokTarget).filter((w) => !prevMergeTokens.has(w));
      if (missingBefore.length === 0) return false;
      const newlyTransferred = missingBefore.filter((w) => tokMerge.has(w)).length;
      let shared = 0;
      for (const w of tokTarget) if (tokMerge.has(w)) shared++;
      return (
        newlyTransferred >= Math.max(1, Math.ceil(missingBefore.length * 0.4)) &&
        shared / tokTarget.size >= 0.5
      );
    };

    const isPendingFollowUp = (followUpAt?: string, lastFollowedUpAt?: string): boolean => {
      const fuMs = followUpAt ? Date.parse(followUpAt) : NaN;
      if (!Number.isFinite(fuMs)) return false;
      if (fuMs > now.getTime()) return true;
      const lastMs = lastFollowedUpAt ? Date.parse(lastFollowedUpAt) : NaN;
      return !Number.isFinite(lastMs) || fuMs > lastMs;
    };

    const carriedFollowUpIds = new Set<string>();

    for (const op of deleteOps) {
      if (deletedIds.has(op.id)) continue;
      const target = this.items.find((m) => m.id === op.id);
      if (!target) continue;

      // Never auto-delete hand-written manual memories, user-overridden Markdown notes,
      // prompt-authoritative lessons, items updated in Pass 1a, or surviving merge targets of earlier ops!
      if (
        target.source === 'manual' ||
        protectedIdSet.has(target.id) ||
        target.category === 'lesson' ||
        updatedContentIds.has(target.id) ||
        protectedMergeTargetIds.has(target.id)
      ) {
        continue;
      }

      const isDurable = initialDurableIds.has(target.id) || isDurableMemory(target);
      const wantsMerge = Boolean(op.mergedIntoId);
      const mergeTarget =
        op.mergedIntoId &&
        op.mergedIntoId !== target.id &&
        !deletedIds.has(op.mergedIntoId) &&
        !plannedPlainDeleteIds.has(op.mergedIntoId) &&
        !blockedContentUpdateIds.has(op.mergedIntoId)
          ? this.items.find((m) => m.id === op.mergedIntoId)
          : undefined;

      const targetFollowUpMs = target.followUpAt ? Date.parse(target.followUpAt) : NaN;
      const targetHasPendingFollowUp = isPendingFollowUp(target.followUpAt, target.lastFollowedUpAt);
      let shouldCarryFollowUp = false;

      let hasValidMergeTarget = Boolean(mergeTarget);
      if (mergeTarget) {
        // Never merge into a lesson; durable notes must merge into a compatible category, compatible subject,
        // preserved date/alert eligibility, preserved scheduled/due followUpAt, AND verified content transfer or directional redundancy!
        if (mergeTarget.category === 'lesson') {
          hasValidMergeTarget = false;
        } else if (isDurable) {
          const isActiveTaskOrGoal =
            (target.category === 'task' || target.category === 'goal') && target.status !== 'done';
          const targetHasProtectedDate = isProtectedDate(target.relevantDate);
          const targetIsNonTaskDate =
            targetHasProtectedDate && target.category !== 'task' && target.category !== 'goal';
          const durableCatCompatible =
            !DURABLE_CONSOLIDATION_CATEGORIES.has(target.category) && !(target.category === 'task' && target.status !== 'done')
              ? !targetHasProtectedDate ||
                (mergeTarget.status !== 'done' &&
                  (!targetIsNonTaskDate || (mergeTarget.category !== 'task' && mergeTarget.category !== 'goal')))
              : mergeTarget.category === target.category &&
                (!isActiveTaskOrGoal || mergeTarget.status !== 'done') &&
                (!targetHasProtectedDate || mergeTarget.status !== 'done');
          const datePreserved =
            !targetHasProtectedDate || mergeTarget.relevantDate === target.relevantDate;
          const subjectCompatible = areSubjectsCompatibleForMerge(target, mergeTarget);
          const contentPreserved = updatedContentIds.has(mergeTarget.id)
            ? hasPostUpdateContentTransfer(target, mergeTarget)
            : isTargetRedundantInMergeTarget(target, mergeTarget);
          if (!durableCatCompatible || !datePreserved || !subjectCompatible || !contentPreserved) {
            hasValidMergeTarget = false;
          }
        }

        // Preserve ANY pending (future OR due-but-undelivered!) proactive followUpAt when merging duplicate active tasks/goals!
        if (hasValidMergeTarget && targetHasPendingFollowUp && target.followUpAt) {
          const mergeFollowUpMs = mergeTarget.followUpAt ? Date.parse(mergeTarget.followUpAt) : NaN;
          const mergeHasEarlierOrEqual =
            isPendingFollowUp(mergeTarget.followUpAt, mergeTarget.lastFollowedUpAt) &&
            Number.isFinite(mergeFollowUpMs) &&
            mergeFollowUpMs <= targetFollowUpMs;
          if (!mergeHasEarlierOrEqual) {
            const canCarry =
              (mergeTarget.category === 'task' || mergeTarget.category === 'goal') &&
              mergeTarget.status !== 'done' &&
              mergeTarget.source !== 'manual' &&
              !protectedIdSet.has(mergeTarget.id);
            if (canCarry) {
              shouldCarryFollowUp = true;
            } else {
              hasValidMergeTarget = false;
            }
          }
        }
      }

      // If a delete op was intended as a duplicate merge, NEVER drop the note unless its merge target is valid & guaranteed to survive!
      if (wantsMerge && !hasValidMergeTarget) {
        continue;
      }
      if (isDurable && !hasValidMergeTarget) {
        continue;
      }

      this.items = this.items.filter((m) => m.id !== target.id);
      deletedIds.add(target.id);
      if (hasValidMergeTarget && mergeTarget) {
        protectedMergeTargetIds.add(mergeTarget.id);
        mergedCount++;
        if (shouldCarryFollowUp && target.followUpAt) {
          mergeTarget.followUpAt = target.followUpAt;
          carriedFollowUpIds.add(mergeTarget.id);
        }
        // Preserve outgoing links from merged duplicate onto surviving mergeTarget (filtering self-links & redirects)
        if (target.links?.length) {
          const mergeSelfPath = mergeTarget.slug ? `${mergeTarget.slug}.md` : undefined;
          const redirectedOutgoing = target.links
            .map((l) => resolveTargetPath(l))
            .filter((l) => !mergeSelfPath || l.toLowerCase() !== mergeSelfPath.toLowerCase());
          const unioned = sanitizeMemoryLinks(
            [...(mergeTarget.links || []), ...redirectedOutgoing],
            mergeSelfPath
          );
          if (unioned) mergeTarget.links = unioned;
        }
        // Redirect surviving links & custom-note wikilinks from the merged duplicate to the surviving merge target!
        if (target.slug && mergeTarget.slug && target.slug.toLowerCase() !== mergeTarget.slug.toLowerCase()) {
          const oldPath = `${target.slug}.md`;
          const newPath = `${mergeTarget.slug}.md`;
          slugRedirects.set(oldPath.toLowerCase(), newPath);
          this.rewriteLinksAcrossMemories(oldPath, newPath);
        }
      } else if (target.slug) {
        deletedNotePaths.add(`${target.slug}.md`.toLowerCase());
      }
      deletedCount++;
      mutated = true;
    }

    // Prune any dangling links pointing to non-merged deleted notes across all surviving memories
    if (deletedNotePaths.size > 0) {
      for (const m of this.items) {
        if (!m.links?.length) continue;
        const filtered = m.links.filter((l) => !deletedNotePaths.has(l.toLowerCase()));
        if (filtered.length !== m.links.length) {
          if (filtered.length) m.links = filtered;
          else delete m.links;
        }
      }
    }

    // Count exact surviving newly added links and stamp updatedAt ONLY on items with actual net changes!
    let linkedCount = 0;
    for (const m of this.items) {
      const rawBefore = initialLinksById.get(m.id) || new Set<string>();
      const beforeNormalized = new Set<string>();
      for (const b of rawBefore) {
        beforeNormalized.add(resolveTargetPath(b).toLowerCase());
      }
      const curLinksLower = new Set((m.links || []).map((l) => l.toLowerCase()));
      let itemAddedLinks = 0;
      for (const l of curLinksLower) {
        if (!beforeNormalized.has(l)) itemAddedLinks++;
      }
      linkedCount += itemAddedLinks;

      const linksNetChanged =
        curLinksLower.size !== rawBefore.size ||
        Array.from(curLinksLower).some((l) => !rawBefore.has(l));
      if (updatedContentIds.has(m.id) || carriedFollowUpIds.has(m.id) || linksNetChanged) {
        m.updatedAt = nowIso;
        mutated = true;
      }
    }

    // Flatten multi-hop slug redirects before returning so downstream Markdown wikilink rewrites land on final paths!
    const flattenedRedirects: Record<string, string> = {};
    for (const [oldLower] of slugRedirects.entries()) {
      const finalTarget = resolveTargetPath(oldLower);
      if (finalTarget.toLowerCase() !== oldLower) {
        flattenedRedirects[oldLower] = finalTarget;
      }
    }

    if (mutated) {
      this.persist();
      this.emit();
    }

    return {
      deleted: deletedCount,
      updated: updatedContentIds.size,
      linked: linkedCount,
      merged: mergedCount,
      slugRedirects: flattenedRedirects,
    };
  }
}
