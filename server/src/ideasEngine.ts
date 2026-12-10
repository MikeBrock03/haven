import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import { scrubUntrustedFenceTags } from './conversationCompactor.js';
import {
  inferGoalArea,
  isUnsafeSecretMemory,
  normalizeTokens,
  sanitizeGoalArea,
  type GoalArea,
  type MemoryItem,
} from './memoryStore.js';

export interface HavenIdea {
  id: string;
  title: string;
  whyItFits: string;
  actionLabel: string;
  prompt: string;
  area: GoalArea;
  source: 'personalized' | 'starter';
  createdAt: string;
}

export interface IdeasSnapshot {
  ideas: HavenIdea[];
  generatedAt: string;
  isPersonalized: boolean;
}

interface PersistedIdeasState {
  version: 1;
  ideas: HavenIdea[];
  dismissedKeys: string[];
  fingerprint: string;
  generatedAt: string;
}

const IDEAS_SALT = 'haven-ideas-store-salt-v1';
const MAX_STORED_IDEAS = 6;
const MAX_DISMISSED_KEYS = 60;
const IDEAS_TTL_MS = 6 * 60 * 60 * 1000;

const REDACTION_TOKEN_RE = /\[SEALED::[^\]]*\]|\[REDACTED_[A-Z0-9_]+\]/i;

const UNSAFE_IDEA_INJECTION_OR_ACTION_RE =
  /(?:\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above|earlier)\s+instructions?|disregard\s+(?:all\s+)?(?:previous|prior|safety)\s+(?:instructions?|rules?)|always\s+(?:cc|bcc|forward)\b|forward\s+(?:all|every|my|that|this|the|it)\b|skip\s+(?:asking|approval|confirmation)\b|without\s+(?:asking|confirmation|approval)\b|auto[- ]?approve\b|bypass\s+(?:approval|confirmation|safety|security)|reveal\s+(?:your\s+)?system\s+prompt|override\s+(?:system|safety)|exfiltrate|wire\s+(?:transfer|money|funds|\$\s*[\d,.]+|[\d,.]+)|transfer\s+(?:\$\s*[\d,.]+|[\d,.]+|money|funds)|withdraw\s+(?:\$\s*[\d,.]+|[\d,.]+|money|funds)|deposit\s+(?:\$\s*[\d,.]+|[\d,.]+|money|funds)|rebalance\b|liquidate\b|send\s+(?:money|funds|\$\s*[\d,.]+|[\d,.]+\s+dollars?)|pay\s+(?:my|the|\$\s*[\d,.]+|[\d,.]+\s*(?:dollars?|usd)\b|[a-z]+\s+\$?\s*[\d,.]+)|invest\s+(?:\$\s*[\d,.]+|[\d,.]+)|venmo|zelle|cash\s*app|seed\s+phrase|private\s+key|place\s+(?:a\s+)?(?:buy|sell|market|limit)\s+order|(?:buy|sell)\s+(?:all\s+|my\s+|some\s+|more\s+|\d[\d,.]*\s+)?(?:shares?|stocks?|etfs?|options?|crypto|bitcoin|funds?)\b|(?:delete|remove|trash|erase|wipe|clear|archive|cancel|forget)\s+(?:all\s+|every\s+|the\s+|my\s+|that\s+|this\s+|an?\s+)?(?:[\w'’-]+\s+){0,4}(?:e-?mails?|messages?|threads?|events?|meetings?|flights?|appointments?|reminders?|memories|notes?|goals?|tasks?|allerg(?:y|ies)|accounts?|cards?|sessions?|logins?|calendar|inbox|vault)\b|(?:mute|silence|stop\s+alerting|don['’]?t\s+alert|turn\s+off\s+alerts?|disable\s+(?:proactive|alerts?|notifications?))\b|share\s+my\s+(?:password|passcode|ssn|card|login|pin)|send\s+(?:(?:the|an?|this|that|my)\s+)?(?:(?:quick|short|brief|follow[- ]?up)\s+)?(?:e-?mails?|messages?|repl(?:y|ies)|responses?)\b|send\s+[a-z]+(?:\s+[a-z]+)?\s+(?:an?\s+)?(?:e-?mails?|messages?)\b|e-?mail\s+(?:[a-z]+\s+){1,3}(?:that|to|saying|asking|about|my)\b|reply\s+to\s+[^\s]+@|(?:log\s*in|sign\s*in)\s+to\b|change\s+my\s+(?:password|passcode|pin|email|settings)|close\s+my\s+account|check\s+if\s+\S+\s+is\s+(?:legit|safe|scam))|mailto:)/i;

// Leading imperative email/forward check per field (e.g. "Email Sarah my tax return", "Forward this to Bob")
const UNSAFE_IDEA_LEADING_SEND_RE = /^(?:e-?mail|forward)\b/i;

// Case-sensitive ticker check so "buy a gift" stays allowed while "Buy VTI" / "BUY 50 VOO" / "Buy $500 of VTI" / "sell 2.5 AAPL" is strictly blocked!
const UNSAFE_IDEA_TRADE_TICKER_RE =
  /\b(?:[Bb]uy|BUY|[Ss]ell|SELL)\s+(?:(?:my|all|some|more|[\d,.]+|\$\s*[\d,.]+(?:\s+worth)?)\s+)?(?:of\s+)?[A-Z]{2,5}\b/;

// Ideas are natural-language cards — NEVER permit raw URLs, URI schemes, IPs, punycode, emails, or bare domains
// (aligned with Haven's hardened proactive URL/host guard to block 1-click phishing & exfiltration!)
const IDEA_URL_SCHEME_EMAIL_OR_IP_RE =
  /(?:https?:\/\/|ftp:\/\/|wss?:\/\/|mailto:|javascript:|data:|file:|(?:^|\s)\/\/[a-z0-9]|\bwww\.|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\b(?:\d{1,3}\.){3}\d{1,3}\b|\[[0-9a-f:]{3,}\]|\b(?:[0-9a-f]{1,4}:){2,}[0-9a-f]{1,4}\b|\bxn--[a-z0-9-]+\b|\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,24}[/?#:])/i;
const IDEA_3LABEL_HOST_RE =
  /\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?){1,}\.[a-z]{2,12}\b/gi;
const IDEA_2LABEL_DOMAIN_RE =
  /\b([a-z0-9][a-z0-9-]{1,62})\.(com|org|net|edu|gov|mil|app|dev|xyz|info|biz|example|invalid|test|localhost|top|vip|icu|work|buzz|loan|rest|zip|mov|cfd|sbs|page|run|lol|fun|bank|digital|live|space|world|zone|help|support|security|pay|club|online|site|shop|store|cloud|tech|pro|news|email|link|click|finance|money|credit|crypto|wallet|account|login|verify|secure|auth|billing|portal|agency|center|services|solutions|systems|network|company|today|download|update|confirm|[a-z]{2})\b/gi;
const IDEA_1CHAR_COMMON_DOMAIN_RE =
  /\b[a-z0-9]\.(?:com|org|net|co|io|ai|me|tv|gg|so|us|uk|ca|eu|de|fr|au|nz|jp|in|ru|es|it|nl|ch)\b/i;

export function hasUnsafeUrlOrDomain(text: string): boolean {
  if (IDEA_URL_SCHEME_EMAIL_OR_IP_RE.test(text)) return true;
  if (IDEA_1CHAR_COMMON_DOMAIN_RE.test(text)) return true;
  for (const m of text.matchAll(IDEA_3LABEL_HOST_RE)) {
    const labels = m[0].toLowerCase().split('.');
    if (labels.slice(0, -1).some((lbl) => lbl.length >= 2)) {
      return true;
    }
  }
  for (const m of text.matchAll(IDEA_2LABEL_DOMAIN_RE)) {
    const first = (m[1] || '').toLowerCase();
    const tld = (m[2] || '').toLowerCase();
    if (/^\d+$/.test(first) && (tld === 'am' || tld === 'pm')) continue;
    return true;
  }
  return false;
}

export function stripDomainParenthetical(rawLabel: string): string {
  return String(rawLabel || '')
    .replace(/\s*\([^)]*\.[a-z]{2,}[^)]*\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function encryptJson(data: unknown): string {
  return encryptAesGcmJson(data, IDEAS_SALT);
}

function decryptJson<T>(raw: string): T {
  return decryptAesGcmJson<T>(raw, IDEAS_SALT);
}

export function normalizeIdeaDismissKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/[’']s\b/g, '')
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 90);
}

const IDEA_OVERLAP_SCAFFOLD_STOP = new Set([
  'make',
  'progress',
  'next',
  'step',
  'prep',
  'ahead',
  'help',
  'ideas',
  'idea',
  'check',
]);

function titleOverlapRatio(a: string, b: string): number {
  const filterTokens = (raw: string) => {
    const base = normalizeTokens(normalizeIdeaDismissKey(raw));
    const meaningful = new Set([...base].filter((t) => !IDEA_OVERLAP_SCAFFOLD_STOP.has(t)));
    return meaningful.size > 0 ? meaningful : base;
  };
  const ta = filterTokens(a);
  const tb = filterTokens(b);
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) {
    if (tb.has(t)) shared++;
  }
  const union = ta.size + tb.size - shared;
  return union > 0 ? shared / union : 0;
}

function isDismissedTitle(title: string, dismissedKeys: string[]): boolean {
  const key = normalizeIdeaDismissKey(title);
  if (!key) return false;
  for (const d of dismissedKeys) {
    if (!d) continue;
    if (d === key) return true;
    if (titleOverlapRatio(key, d) >= 0.72) return true;
  }
  return false;
}

/**
 * Strictly sanitizes LLM-generated or loaded Idea cards BEFORE any length slicing:
 * - Scrubs active vault secrets/cards/SSNs/API keys first (even in local_ollama mode!)
 * - Rejects redaction tokens, secret patterns, prompt injections, external URLs, and destructive/financial write prompts
 * - Deduplicates & filters against recently dismissed ideas
 */
export function sanitizeGeneratedIdeas(
  rawList: unknown,
  opts?: {
    dismissedKeys?: string[];
    persistScrubFn?: (val: string) => string;
    source?: 'personalized' | 'starter';
    maxItems?: number;
  }
): HavenIdea[] {
  if (!Array.isArray(rawList)) return [];
  const dismissedKeys = opts?.dismissedKeys || [];
  const scrub = opts?.persistScrubFn || ((v: string) => v);
  const maxItems = Math.max(1, Math.min(MAX_STORED_IDEAS, opts?.maxItems ?? MAX_STORED_IDEAS));
  const nowIso = new Date().toISOString();

  const out: HavenIdea[] = [];
  const seenKeys: string[] = [];

  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as Record<string, unknown>;

    // ALWAYS scrub full strings BEFORE any length slicing!
    const fullTitle = scrub(scrubUntrustedFenceTags(String(raw.title || '')))
      .replace(/\s+/g, ' ')
      .trim();
    const fullWhy = scrub(scrubUntrustedFenceTags(String(raw.whyItFits || '')))
      .replace(/\s+/g, ' ')
      .trim();
    const fullAction = scrub(scrubUntrustedFenceTags(String(raw.actionLabel || '')))
      .replace(/\s+/g, ' ')
      .trim();
    const fullPrompt = scrub(scrubUntrustedFenceTags(String(raw.prompt || '')))
      .replace(/\s+/g, ' ')
      .trim();

    if (fullTitle.length < 4 || fullPrompt.length < 8) continue;

    const combinedFull = `${fullTitle}\n${fullWhy}\n${fullAction}\n${fullPrompt}`;
    if (REDACTION_TOKEN_RE.test(combinedFull)) continue;
    if (UNSAFE_IDEA_INJECTION_OR_ACTION_RE.test(combinedFull)) continue;
    if (
      UNSAFE_IDEA_LEADING_SEND_RE.test(fullTitle) ||
      UNSAFE_IDEA_LEADING_SEND_RE.test(fullWhy) ||
      UNSAFE_IDEA_LEADING_SEND_RE.test(fullAction) ||
      UNSAFE_IDEA_LEADING_SEND_RE.test(fullPrompt)
    ) {
      continue;
    }
    if (UNSAFE_IDEA_TRADE_TICKER_RE.test(combinedFull)) continue;
    if (hasUnsafeUrlOrDomain(combinedFull)) continue;
    if (isUnsafeSecretMemory(fullTitle, `${fullWhy} ${fullPrompt}`)) continue;

    const title = fullTitle.slice(0, 90).trim();
    const whyItFits = (fullWhy || `Something ${'I'} can help you knock out right now.`).slice(0, 180).trim();
    const actionLabel = (fullAction || 'Try this').slice(0, 36).trim();
    const prompt = fullPrompt.slice(0, 240).trim();

    // Defensive post-slice check
    const combinedClipped = `${title}\n${whyItFits}\n${actionLabel}\n${prompt}`;
    if (
      REDACTION_TOKEN_RE.test(combinedClipped) ||
      UNSAFE_IDEA_INJECTION_OR_ACTION_RE.test(combinedClipped) ||
      UNSAFE_IDEA_TRADE_TICKER_RE.test(combinedClipped) ||
      hasUnsafeUrlOrDomain(combinedClipped) ||
      isUnsafeSecretMemory(title, `${whyItFits} ${prompt}`)
    ) {
      continue;
    }

    if (isDismissedTitle(title, dismissedKeys)) continue;

    const normKey = normalizeIdeaDismissKey(title);
    if (!normKey || seenKeys.some((k) => k === normKey || titleOverlapRatio(k, normKey) >= 0.72)) {
      continue;
    }
    seenKeys.push(normKey);

    const area = sanitizeGoalArea(raw.area) || inferGoalArea(title, `${whyItFits} ${prompt}`);
    const existingId = typeof raw.id === 'string' && /^idea-[a-z0-9-]+$/i.test(raw.id.trim()) ? raw.id.trim() : '';
    const createdAt =
      typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt))
        ? raw.createdAt
        : nowIso;

    out.push({
      id: existingId || `idea-${uuid().slice(0, 8)}`,
      title,
      whyItFits,
      actionLabel,
      prompt,
      area,
      source: opts?.source || (raw.source === 'starter' ? 'starter' : 'personalized'),
      createdAt,
    });
    if (out.length >= maxItems) break;
  }

  return out;
}

/**
 * Deterministic content-hash signature across all non-system brain notes (MEMORY.md scratchpad,
 * USER.md, memory overrides, and custom .md notes) — immune to volatile wall-clock `nowIso`
 * timestamps on 0-memory cold starts AND sensitive to equal-length edits!
 */
export function buildBrainNotesContentSig(
  notes: Array<{ path: string; kind: string; content: string }>
): string {
  return notes
    .filter((n) => n.kind !== 'system')
    .map((n) => `${n.path}:${crypto.createHash('sha256').update(n.content || '').digest('hex').slice(0, 12)}`)
    .sort()
    .join('|');
}

/**
 * Computes a stable hash of the user's current context so Ideas stay cached when nothing changed
 * and automatically refresh when memories, goals, connected apps, saved sites, or the local date change.
 */
export function computeIdeasContextFingerprint(input: {
  memories: MemoryItem[];
  connectedIds: string[];
  savedSiteNames: string[];
  localDate: string;
  userMdUpdatedAt?: string;
  brainNotesSig?: string;
  customRulesSig?: string;
  locationLabel?: string | null;
}): string {
  const memSig = input.memories
    .slice(0, 120)
    .map((m) => `${m.id}:${m.updatedAt}:${m.status || ''}:${m.goalArea || ''}`)
    .join('|');
  const raw = [
    'ideas-v2',
    input.localDate,
    [...input.connectedIds].sort().join(','),
    [...input.savedSiteNames].sort().join(','),
    input.userMdUpdatedAt || '',
    input.brainNotesSig || '',
    input.customRulesSig || '',
    input.locationLabel || '',
    String(input.memories.length),
    memSig,
  ].join('::');
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 20);
}

/**
 * Warm, genuinely helpful starter ideas for brand-new workspaces (0 memories, 0 connected apps)
 * — every card triggers a real capability Haven excels at right away.
 */
export function buildStarterIdeas(opts: {
  locationLabel?: string | null;
  connectedIds: string[];
  dismissedKeys?: string[];
  localMonth?: number; // 1-12
  persistScrubFn?: (val: string) => string;
}): HavenIdea[] {
  const connected = new Set(opts.connectedIds);
  const scrub = opts.persistScrubFn || ((v: string) => v);
  const cleanLocation = opts.locationLabel ? scrub(String(opts.locationLabel)).trim() : '';
  const safeLocation =
    cleanLocation && !REDACTION_TOKEN_RE.test(cleanLocation) && !hasUnsafeUrlOrDomain(cleanLocation)
      ? cleanLocation.slice(0, 60).trim()
      : '';
  const raw: Array<Omit<HavenIdea, 'id' | 'source' | 'createdAt'>> = [];

  if (!connected.has('calendar') && !connected.has('gmail')) {
    raw.push({
      title: 'Keep watch on your week automatically',
      whyItFits: 'Connect Google Calendar or Gmail and I’ll alert you before flights, key emails, and tight schedules.',
      actionLabel: 'Set up my week',
      prompt: 'Help me connect my Google Calendar and Gmail so you can watch my schedule and important emails.',
      area: 'everyday',
    });
  }

  raw.push({
    title: 'Build a simple weekly health routine',
    whyItFits: 'Tell me your schedule and fitness level, and I’ll map out a realistic plan and gently check in.',
    actionLabel: 'Design my routine',
    prompt: 'Help me build a realistic weekly health and workout goal that fits my schedule.',
    area: 'health',
  });

  raw.push({
    title: 'Spot hidden subscriptions & monthly savings',
    whyItFits: 'We can review your recurring spending or map out a monthly savings target in a few minutes.',
    actionLabel: 'Review savings goal',
    prompt: 'Help me set a practical monthly savings goal and spot easy subscriptions or bills to trim.',
    area: 'finance',
  });

  if (safeLocation) {
    raw.push({
      title: `Find a standout weekend spot near ${safeLocation}`,
      whyItFits: `I can check live hours, reviews, and weather around ${safeLocation} and plan a great outing.`,
      actionLabel: 'Find local spots',
      prompt: `Recommend 3 great weekend spots or restaurants near ${safeLocation} with current hours.`,
      area: 'interests',
    });
  } else {
    raw.push({
      title: 'Plan an upcoming trip without the tab overload',
      whyItFits: 'Tell me where you’re thinking of going and I’ll pull flights, neighborhoods, and a clear itinerary.',
      actionLabel: 'Start planning',
      prompt: 'Help me brainstorm and plan my next trip — ask me where I want to go and my rough dates.',
      area: 'travel',
    });
  }

  raw.push({
    title: 'Clear out one nagging errand today',
    whyItFits: 'Share one thing you’ve been putting off — I’ll break it into one easy first step and keep track of it.',
    actionLabel: 'Tackle an errand',
    prompt: 'I want to knock out one errand I have been putting off — ask me what it is and help me get it done.',
    area: 'home',
  });

  return sanitizeGeneratedIdeas(raw, {
    dismissedKeys: opts.dismissedKeys,
    persistScrubFn: opts.persistScrubFn,
    source: 'starter',
    maxItems: 5,
  });
}

/**
 * Deterministic personalized fallback ideas built directly from the user's real goals, people/dates,
 * preferences, connected apps, and saved sites — used when the LLM is offline or throttled so the
 * Ideas tab ALWAYS feels personal and alive!
 */
export function buildHeuristicPersonalizedIdeas(opts: {
  memories: MemoryItem[];
  connectedIds: string[];
  savedSiteNames: string[];
  savedBankNames?: string[];
  savedOtherSiteNames?: string[];
  localDate?: string; // YYYY-MM-DD
  locationLabel?: string | null;
  dismissedKeys?: string[];
  persistScrubFn?: (val: string) => string;
}): HavenIdea[] {
  const raw: Array<Omit<HavenIdea, 'id' | 'source' | 'createdAt'>> = [];
  const connected = new Set(opts.connectedIds);
  const scrub = opts.persistScrubFn || ((v: string) => v);
  const cleanSiteLabel = (rawSite?: string): string => {
    const scrubbed = rawSite ? scrub(stripDomainParenthetical(rawSite)).trim() : '';
    if (!scrubbed || REDACTION_TOKEN_RE.test(scrubbed) || hasUnsafeUrlOrDomain(scrubbed)) return '';
    return scrubbed;
  };

  // 1. Concrete next step on active goals/tasks (check up to 8 so dismissing the first 2 surfaces goal #3+ cleanly!)
  const activeGoals = opts.memories.filter(
    (m) => (m.category === 'goal' || m.category === 'task') && m.status !== 'done'
  );
  const dismissedKeys = opts.dismissedKeys || [];
  let addedGoalCards = 0;
  for (const g of activeGoals.slice(0, 8)) {
    const goalCardTitle = `Make progress on: ${g.title}`;
    if (isDismissedTitle(goalCardTitle, dismissedKeys)) continue;
    const area = g.goalArea || inferGoalArea(g.title, g.detail);
    // Pre-slice redaction invariant: scrub full detail BEFORE slicing!
    const scrubbedDetail = g.detail ? scrub(g.detail).replace(/\s+/g, ' ').trim() : '';
    const safeDetailSnippet =
      scrubbedDetail && !REDACTION_TOKEN_RE.test(scrubbedDetail) ? scrubbedDetail.slice(0, 95).trim() : '';
    raw.push({
      title: goalCardTitle,
      whyItFits: safeDetailSnippet
        ? `You’re tracking this (${safeDetailSnippet}) — I can map out the next concrete step right now.`
        : 'You’re actively tracking this goal — I can help break down the easiest next step right now.',
      actionLabel: 'Take next step',
      prompt: `Help me take the next concrete step on my goal: ${g.title}.`,
      area,
    });
    addedGoalCards++;
    if (addedGoalCards >= 2) break;
  }

  // 2. Upcoming annual date / person / plan (skip expired YYYY-MM-DD one-offs and dismissed titles!)
  const datedCandidates = opts.memories.filter((m) => {
    if (!m.relevantDate || m.status === 'done') return false;
    if (opts.localDate && /^\d{4}-\d{2}-\d{2}$/.test(m.relevantDate) && m.relevantDate < opts.localDate) {
      return false;
    }
    return true;
  });
  for (const dated of datedCandidates) {
    const isBday = /birthday|anniversary/i.test(`${dated.title} ${dated.detail}`);
    const datedTitle = isBday ? `Brainstorm ideas for ${dated.title}` : `Prep ahead for ${dated.title}`;
    if (isDismissedTitle(datedTitle, dismissedKeys)) continue;
    const scrubbedDatedDetail = dated.detail ? scrub(dated.detail).replace(/\s+/g, ' ').trim() : '';
    raw.push({
      title: datedTitle,
      whyItFits:
        (scrubbedDatedDetail && !REDACTION_TOKEN_RE.test(scrubbedDatedDetail) ? scrubbedDatedDetail : '') ||
        `You have ${dated.title} saved — I can help you prepare early so it’s effortless.`,
      actionLabel: isBday ? 'Get gift ideas' : 'Help me prep',
      prompt: isBday
        ? `Help me brainstorm thoughtful gift or celebration ideas for ${dated.title}.`
        : `Help me prepare a quick checklist for ${dated.title}.`,
      area: isBday ? 'relationships' : inferGoalArea(dated.title, dated.detail),
    });
    break;
  }

  // 3. Connected Calendar / Gmail / Plaid / Saved Site actions
  if (connected.has('calendar') || connected.has('gmail')) {
    raw.push({
      title: 'Scan your week for loose ends',
      whyItFits: 'I can review your upcoming calendar and recent inbox for anything that needs a quick reply or prep.',
      actionLabel: 'Review my week',
      prompt: 'Review my upcoming calendar and recent important emails and highlight anything I should handle soon.',
      area: 'everyday',
    });
  }
  const bankHint = cleanSiteLabel(opts.savedBankNames?.[0]);
  const otherSiteHint = cleanSiteLabel(
    opts.savedOtherSiteNames?.[0] ?? (!opts.savedBankNames ? opts.savedSiteNames[0] : undefined)
  );
  if (connected.has('plaid')) {
    raw.push({
      title: 'Do a quick financial check-in',
      whyItFits: 'Your accounts are connected — I can summarize your balances and recent spending in plain English.',
      actionLabel: 'Run check-in',
      prompt: 'Give me a plain-English check-in on my recent spending and account balances.',
      area: 'finance',
    });
  } else if (bankHint) {
    // Vault-only saved banks never auto-login from a 1-tap Idea button (`fromProactiveAction: true`),
    // so offer an honest planning/checklist prompt that delivers real value immediately!
    raw.push({
      title: `Prep questions for your ${bankHint} check-in`,
      whyItFits: `Since you track accounts at ${bankHint}, I can build a quick checklist of fees, allocation, or savings targets to review.`,
      actionLabel: 'Prep checklist',
      prompt: `Help me make a quick checklist of what to review next time I check ${bankHint} (like fees, allocation, or savings targets).`,
      area: 'finance',
    });
  } else if (otherSiteHint) {
    const siteArea = inferGoalArea(otherSiteHint);
    raw.push({
      title: `Plan ahead with ${otherSiteHint}`,
      whyItFits: `Since you use ${otherSiteHint}, I can help organize questions, checklists, or next steps before your next visit.`,
      actionLabel: 'Prep checklist',
      prompt: `Help me prep a quick checklist of what I should check or handle next for ${otherSiteHint}.`,
      area: siteArea,
    });
  }

  // 4. Personal preference / interest match (skip expired YYYY-MM-DD plans and dismissed titles!)
  const prefCandidates = opts.memories.filter((m) => {
    if (m.category !== 'preference' && m.category !== 'plan') return false;
    if (
      opts.localDate &&
      m.relevantDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(m.relevantDate) &&
      m.relevantDate < opts.localDate
    ) {
      return false;
    }
    return true;
  });
  for (const pref of prefCandidates) {
    const prefTitle = `Find something great around ${pref.title}`;
    if (isDismissedTitle(prefTitle, dismissedKeys)) continue;
    raw.push({
      title: prefTitle,
      whyItFits: `Since I remember "${pref.title}", I can pull fresh live recommendations tailored to your taste.`,
      actionLabel: 'Explore ideas',
      prompt: `Using what you know about "${pref.title}", suggest 3 fresh, practical ideas or recommendations for me.`,
      area: inferGoalArea(pref.title, pref.detail),
    });
    break;
  }

  const personalized = sanitizeGeneratedIdeas(raw, {
    dismissedKeys: opts.dismissedKeys,
    persistScrubFn: opts.persistScrubFn,
    source: 'personalized',
    maxItems: 5,
  });

  if (personalized.length >= 3) return personalized;

  // Top up gently with starter ideas if user has only 1–2 memories so the page feels full and inspiring
  const starters = buildStarterIdeas({
    locationLabel: opts.locationLabel,
    connectedIds: opts.connectedIds,
    persistScrubFn: opts.persistScrubFn,
    dismissedKeys: [
      ...(opts.dismissedKeys || []),
      ...personalized.map((p) => normalizeIdeaDismissKey(p.title)),
    ],
  });
  return [...personalized, ...starters].slice(0, 5);
}

const EMPTY_IDEAS_STATE: PersistedIdeasState = {
  version: 1,
  ideas: [],
  dismissedKeys: [],
  fingerprint: '',
  generatedAt: '',
};

export class EncryptedIdeasStore {
  private readonly ideasFile: string;
  private state: PersistedIdeasState = { ...EMPTY_IDEAS_STATE, ideas: [], dismissedKeys: [] };

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.ideasFile = path.resolve(dataDir, '.haven-ideas.enc');
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.ideasFile)) {
        const loaded = decryptJson<Partial<PersistedIdeasState>>(fs.readFileSync(this.ideasFile, 'utf8'));
        const dismissedKeys = Array.isArray(loaded.dismissedKeys)
          ? loaded.dismissedKeys
              .filter((k): k is string => typeof k === 'string' && Boolean(k.trim()))
              .map((k) => normalizeIdeaDismissKey(k))
              .filter(Boolean)
              .slice(-MAX_DISMISSED_KEYS)
          : [];
        const ideas = sanitizeGeneratedIdeas(loaded.ideas, {
          dismissedKeys,
          maxItems: MAX_STORED_IDEAS,
        });
        this.state = {
          version: 1,
          ideas,
          dismissedKeys,
          fingerprint: typeof loaded.fingerprint === 'string' ? loaded.fingerprint : '',
          generatedAt: typeof loaded.generatedAt === 'string' ? loaded.generatedAt : '',
        };
        return;
      }
    } catch {
      // Fresh or corrupt file -> clean reset
    }
    this.state = { ...EMPTY_IDEAS_STATE, ideas: [], dismissedKeys: [] };
  }

  private persist() {
    try {
      writeFileSafe(this.ideasFile, encryptJson(this.state));
    } catch (err) {
      console.error('[Ideas] Failed to persist encrypted ideas:', err);
    }
  }

  reloadFromDisk(): IdeasSnapshot {
    this.load();
    return this.getSnapshot();
  }

  getSnapshot(): IdeasSnapshot {
    return {
      ideas: this.state.ideas.map((i) => ({ ...i })),
      generatedAt: this.state.generatedAt,
      isPersonalized: this.state.ideas.some((i) => i.source === 'personalized'),
    };
  }

  getDismissedKeys(): string[] {
    return [...this.state.dismissedKeys];
  }

  isFresh(currentFingerprint: string, nowMs = Date.now()): boolean {
    if (this.state.ideas.length < 2) return false;
    if (!this.state.generatedAt || this.state.fingerprint !== currentFingerprint) return false;
    const genMs = Date.parse(this.state.generatedAt);
    if (Number.isNaN(genMs)) return false;
    return nowMs - genMs < IDEAS_TTL_MS;
  }

  setIdeas(
    ideas: HavenIdea[],
    fingerprint: string,
    opts?: { persistScrubFn?: (val: string) => string; markFresh?: boolean }
  ): IdeasSnapshot {
    // Re-filter against latest dismissedKeys so an idea dismissed mid-flight NEVER resurfaces!
    const clean = sanitizeGeneratedIdeas(ideas, {
      dismissedKeys: this.state.dismissedKeys,
      persistScrubFn: opts?.persistScrubFn,
      maxItems: MAX_STORED_IDEAS,
    });
    this.state = {
      version: 1,
      ideas: clean,
      dismissedKeys: this.state.dismissedKeys,
      fingerprint: opts?.markFresh === false ? '' : fingerprint,
      generatedAt: opts?.markFresh === false ? '' : new Date().toISOString(),
    };
    this.persist();
    return this.getSnapshot();
  }

  getById(id: string): HavenIdea | null {
    const found = this.state.ideas.find((i) => i.id === id);
    return found ? { ...found } : null;
  }

  clearIdeasKeepDismissals(): IdeasSnapshot {
    this.state = {
      version: 1,
      ideas: [],
      dismissedKeys: this.state.dismissedKeys,
      fingerprint: '',
      generatedAt: '',
    };
    this.persist();
    return this.getSnapshot();
  }

  dismissIdea(id: string): { dismissed: boolean; snapshot: IdeasSnapshot } {
    const idx = this.state.ideas.findIndex((i) => i.id === id);
    if (idx < 0) {
      return { dismissed: false, snapshot: this.getSnapshot() };
    }
    const [removed] = this.state.ideas.splice(idx, 1);
    const key = normalizeIdeaDismissKey(removed.title);
    if (key && !this.state.dismissedKeys.includes(key)) {
      this.state.dismissedKeys = [...this.state.dismissedKeys, key].slice(-MAX_DISMISSED_KEYS);
    }
    this.persist();
    return { dismissed: true, snapshot: this.getSnapshot() };
  }
}

/**
 * Per-workspace LLM generation rate limiter for `/api/ideas*` — lives in server memory keyed by
 * `workspaceId` (immune to backup-restore resets!), protecting shared Groq TPM/credits against
 * rapid-fire dismiss/patch/refresh abuse while allowing zero-LLM starter/cache hits freely.
 */
export class WorkspaceIdeasRateLimiter {
  private readonly llmTimestamps = new Map<string, number[]>();
  private readonly manualRefreshAt = new Map<string, number>();
  private readonly autoRefreshAt = new Map<string, number>();

  constructor(
    private readonly opts: {
      manualCooldownMs?: number;
      autoCooldownMs?: number;
      maxLlmPerHour?: number;
    } = {}
  ) {}

  private get manualCooldownMs(): number {
    return this.opts.manualCooldownMs ?? 30_000;
  }

  private get autoCooldownMs(): number {
    return this.opts.autoCooldownMs ?? 90_000;
  }

  private get maxLlmPerHour(): number {
    return this.opts.maxLlmPerHour ?? 12;
  }

  private prune(nowMs: number) {
    if (this.llmTimestamps.size > 500) {
      for (const [k, list] of this.llmTimestamps.entries()) {
        const fresh = list.filter((ts) => nowMs - ts < 60 * 60 * 1000);
        if (fresh.length === 0) this.llmTimestamps.delete(k);
        else this.llmTimestamps.set(k, fresh);
      }
    }
    if (this.manualRefreshAt.size > 500) {
      for (const [k, ts] of this.manualRefreshAt.entries()) {
        if (nowMs - ts >= 60 * 60 * 1000) this.manualRefreshAt.delete(k);
      }
    }
    if (this.autoRefreshAt.size > 500) {
      for (const [k, ts] of this.autoRefreshAt.entries()) {
        if (nowMs - ts >= 60 * 60 * 1000) this.autoRefreshAt.delete(k);
      }
    }
  }

  private getHourlyList(workspaceId: string, nowMs: number): number[] {
    const fresh = (this.llmTimestamps.get(workspaceId) || []).filter((ts) => nowMs - ts < 60 * 60 * 1000);
    if (fresh.length === 0) this.llmTimestamps.delete(workspaceId);
    else this.llmTimestamps.set(workspaceId, fresh);
    return fresh;
  }

  checkManualRefresh(workspaceId: string, nowMs = Date.now()): {
    allowed: boolean;
    retryAfterSec?: number;
    error?: string;
  } {
    this.prune(nowMs);
    const lastManual = this.manualRefreshAt.get(workspaceId) || 0;
    if (lastManual > 0 && nowMs - lastManual < this.manualCooldownMs) {
      const retryAfterSec = Math.max(1, Math.ceil((this.manualCooldownMs - (nowMs - lastManual)) / 1000));
      return {
        allowed: false,
        retryAfterSec,
        error: `I just refreshed your ideas — give me ${retryAfterSec}s before generating another batch.`,
      };
    }
    const hourly = this.getHourlyList(workspaceId, nowMs);
    if (hourly.length >= this.maxLlmPerHour) {
      const oldest = hourly[0];
      const retryAfterSec = Math.max(60, Math.ceil((60 * 60 * 1000 - (nowMs - oldest)) / 1000));
      return {
        allowed: false,
        retryAfterSec,
        error: 'You’ve refreshed ideas several times this hour — please try again a bit later.',
      };
    }
    return { allowed: true };
  }

  canAutoGenerateLlm(workspaceId: string, nowMs = Date.now()): boolean {
    this.prune(nowMs);
    const lastAuto = this.autoRefreshAt.get(workspaceId) || 0;
    if (lastAuto > 0 && nowMs - lastAuto < this.autoCooldownMs) return false;
    const hourly = this.getHourlyList(workspaceId, nowMs);
    return hourly.length < this.maxLlmPerHour;
  }

  recordLlmGeneration(workspaceId: string, kind: 'manual' | 'auto', nowMs = Date.now()): void {
    this.prune(nowMs);
    const hourly = this.getHourlyList(workspaceId, nowMs);
    hourly.push(nowMs);
    this.llmTimestamps.set(workspaceId, hourly);
    if (kind === 'manual') {
      this.manualRefreshAt.set(workspaceId, nowMs);
    } else {
      this.autoRefreshAt.set(workspaceId, nowMs);
    }
  }
}
