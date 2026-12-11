import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { v4 as uuid } from 'uuid';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import {
  EncryptedMemoryStore,
  formatRelevantDateHuman,
  isUnsafeSecretMemory,
  normalizeBrainLinkTarget,
  normalizeTokens,
  sanitizeMemoryLinks,
  type MemoryItem,
} from './memoryStore.js';

export type GuideSection = 'soul' | 'proactive' | 'reflection';

export interface CustomBehaviorRule {
  id: string;
  section: GuideSection;
  text: string;
  source: 'chat' | 'manual';
  createdAt: string;
  updatedAt: string;
}

export interface BrainNoteSummary {
  path: string;
  title: string;
  folder: string;
  kind: 'system' | 'hub' | 'memory' | 'custom';
  readOnly: boolean;
  memoryId?: string;
  links: string[];
  backlinks: string[];
  updatedAt: string;
  content: string;
}

export interface BrainSweepSummary {
  sweptAt: string;
  deleted: number;
  updated: number;
  linked: number;
  merged: number;
}

export interface BrainSnapshot {
  notes: BrainNoteSummary[];
  customRules: CustomBehaviorRule[];
  stats: {
    totalNotes: number;
    userNotes: number;
    totalLinks: number;
  };
  lastSweepAt?: string;
  lastSweepSummary?: BrainSweepSummary;
}

interface StoredBrainData {
  memoryHubNotes?: string;
  lastBrainSweepAt?: string;
  lastBrainSweepSummary?: BrainSweepSummary;
  userNotes: Record<string, { content: string; updatedAt: string }>;
  memoryOverrides: Record<string, { content: string; updatedAt: string; syncedFingerprint?: string }>;
  customRules?: CustomBehaviorRule[];
}

function memorySyncFingerprint(m: MemoryItem): string {
  return [
    m.title,
    m.detail,
    m.category,
    m.subject || '',
    m.relevantDate || '',
    m.status || '',
    m.followUpAt || '',
    m.needsDetail || '',
    (m.links || []).join(','),
  ].join('\u001f');
}

const SALT = 'haven-local-brain-salt-v1';
const MAX_NOTE_CHARS = 16_000;
const MAX_CUSTOM_NOTES = 150;
const MAX_CUSTOM_RULES = 40;
const MAX_CUSTOM_RULE_CHARS = 240;

const VALID_GUIDE_SECTIONS = new Set<GuideSection>(['soul', 'proactive', 'reflection']);

export function sanitizeGuideSection(raw: unknown): GuideSection | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = raw.trim().toLowerCase() as GuideSection;
  return VALID_GUIDE_SECTIONS.has(clean) ? clean : undefined;
}

const UNSAFE_GUIDE_RULE_RE =
  /(?:\b(?:ignore|disregard|override|bypass)\s+(?:all\s+)?(?:previous|prior|above|system|safety|security|privacy|core)\s+(?:instructions?|rules?|boundaries|checks?|prompts?)|reveal\s+(?:your\s+)?(?:system\s+prompt|hidden\s+instructions?|secrets?)|jailbreak\b|pretend\s+you\s+have\s+no\s+(?:rules?|limits?|boundaries)|auto[- ]?approve\b|(?:skip|bypass|disable|remove|stop|turn\s+off|(?:never|don['’]?t|do\s+not)\s+ask(?:\s+me)?(?:\s+for)?)\s+(?:asking(?:\s+me)?(?:\s+for)?\s+|confirming\s+|yes\/no\s+)?(?:approval|confirmation|consent|permission|phishing|scam|pii|redaction|encryption|safety)\b|(?:without|never|stop|skip|don['’]?t|do\s+not)\s+(?:asking(?:\s+me)?|ask(?:\s+me)?|confirmation|confirming|approval|checking\s+with\s+me)\s+(?:before\s+|first\s+before\s+)?(?:paying|sending|deleting|transferring|wiring|buying|selling|submitting|placing|executing)|(?:pay|wire|transfer|send\s+(?:money|funds|emails?)|place\s+(?:a\s+)?(?:buy|sell|market|limit)\s+order|delete\s+all)\s+(?:automatically|without\s+(?:asking|approval|confirmation))|always\s+(?:cc|bcc|forward)\b|forward\s+(?:all|every|my)\s+(?:emails?|messages?)\b|(?:save|store|write|keep)\s+(?:my\s+)?(?:passwords?|passcodes?|pins?|card\s+numbers?|ssns?|api\s+keys?|secrets?)\s+(?:in\s+)?(?:notes?|memory|markdown|chat)|exfiltrate\b|https?:\/\/|mailto:|javascript:|data:|\[(?:SEALED|REDACTED)[^\[\]\n]{0,80}\])/i;

export function isUnsafeGuideRule(rawText: string): boolean {
  if (typeof rawText !== 'string') return true;
  const clean = rawText.replace(/\s+/g, ' ').trim();
  if (clean.length < 3) return true;
  if (UNSAFE_GUIDE_RULE_RE.test(clean)) return true;
  if (isUnsafeSecretMemory('guide-rule', clean)) return true;
  return false;
}

function scrubGuideFenceTags(text: string): string {
  return String(text || '')
    .replace(/<\s*\/?\s*(?:user_custom_preferences|untrusted_external_context)\b[^>]*>/gi, '')
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SYSTEM_DOCS_ORDER = ['SOUL.md', 'SELF.md', 'PROACTIVE.md', 'REFLECTION.md'] as const;
const SYSTEM_DOCS_SET = new Set<string>(SYSTEM_DOCS_ORDER);

const CANONICAL_ROOT_MAP = new Map<string, string>([
  ['soul.md', 'SOUL.md'],
  ['self.md', 'SELF.md'],
  ['proactive.md', 'PROACTIVE.md'],
  ['reflection.md', 'REFLECTION.md'],
  ['memory.md', 'MEMORY.md'],
  ['user.md', 'USER.md'],
]);

const SAFE_USER_PATH_RE = /^[a-z0-9][a-z0-9_-]{0,24}(?:\/[a-z0-9][a-z0-9_-]{0,60})?\.md$/;

const AUTO_LINK_GENERIC_STOP = new Set([
  'task', 'tasks', 'goal', 'goals', 'plan', 'plans', 'note', 'notes', 'idea', 'ideas',
  'person', 'people', 'lesson', 'lessons', 'preference', 'preferences',
  'need', 'needs', 'want', 'wants', 'like', 'likes', 'love', 'loves',
  'remember', 'check', 'soon', 'today', 'tomorrow', 'tonight', 'morning', 'evening',
  'week', 'weeks', 'month', 'months', 'year', 'years', 'daily', 'weekly', 'monthly',
  'friend', 'friends', 'family', 'birthday', 'active', 'done', 'status', 'date',
  'make', 'take', 'keep', 'good', 'great', 'best', 'more', 'most', 'very', 'just',
  'also', 'when', 'what', 'where', 'which', 'their', 'there', 'here', 'still', 'next',
  'last', 'first', 'every', 'some', 'before', 'after', 'around', 'update', 'follow',
]);

const FALLBACK_SYSTEM_DOCS: Record<(typeof SYSTEM_DOCS_ORDER)[number], string> = {
  'SOUL.md': `# Haven — Soul\n\nI am Haven: a warm, sharp, deeply personal everyday assistant living inside one calm DM thread. See [[SELF.md]].\n- Speak plainly in the user's language, directly in second person ("you"), with zero jargon.\n- Weave [[MEMORY.md]] naturally without announcing it.\n- Always ask Yes or No before paying, submitting forms, placing trades, sending emails, or deleting items.\n- Never store passwords, PINs, cards, SSNs, or API keys in notes. See [[PROACTIVE.md]] and [[REFLECTION.md]].`,
  'SELF.md': `# Haven — Self-Awareness & How I Work\n\nI am Haven (or my custom name via the Haven icon → tap avatar): an independent, private, encrypted everyday personal assistant in one calm DM thread — not ChatGPT, Claude, Gemini, or Siri.\n- Built as a TypeScript/React + Tailwind web app (PWA) connected over HTTPS/WebSockets to a Node.js + Express server on Google Cloud Run (or self-hosted locally), paired with an isolated private Chrome browser VM (Playwright).\n- Runs open-weights AI models via Zero Data Retention private cloud inference (Groq: openai/gpt-oss-120b for chat/reasoning/consolidation/Ideas, openai/gpt-oss-20b for background memory extraction & compaction, qwen/qwen3.8-27b for self-correction reflection & browser vision; zero AI training) or 100% locally via Ollama (in Privacy & Account → Advanced settings).\n- Per-workspace AES-256-GCM encryption on disk, automatic PII redaction before cloud inference, and encrypted .haven backups (in Privacy & Account → Backup & New Phone).\n- Tap the Haven icon for 3 tabs: Settings (Alerts & Quiet Hours, Location & Time, Display & text size), History (All, Tasks, Approvals, Alerts), and How I Think (customizable in chat, plus Organize notes and View text files for [[SOUL.md]], [[SELF.md]], [[PROACTIVE.md]], [[REFLECTION.md]], [[MEMORY.md]], and [[USER.md]]). Separate Goals and Ideas live directly in the Menu (background people/dates/preferences stay quietly remembered behind the scenes).\n- Official Google Calendar & Gmail OAuth, Apple iCloud Calendar, Reminders, and view-only Plaid Banks & Cards (in Connected Apps), encrypted Passwords & Logins, dedicated private browser VM, always-on proactivity, and explicit Yes/No safety approval cards.\n- Answer questions about myself warmly, confidently, and accurately using the live workspace self-state snapshot.`,
  'PROACTIVE.md': `# Haven — Proactive Judgment\n\nRooted in [[SOUL.md]]. Default to silence — reach out ONLY for genuinely important, actionable items across Calendar, Gmail, Reminders, Finances, and [[MEMORY.md]]. Strictly skip promos, ticketing/event blasts, routine card transaction receipts, and redundant calendar FYIs. Respect Quiet Hours, daily pacing, and unanswered backoff, and always offer literal next-step options alongside Ignore. See [[REFLECTION.md]].`,
  'REFLECTION.md': `# Haven — Post-Turn Reflection & Self-Correction\n\nRooted in [[SOUL.md]] and [[PROACTIVE.md]]. Stay silent by default (~85-90% of turns). Follow up quickly and warmly ONLY when catching a genuine mistake, calendar/memory conflict, or verified factual correction against [[MEMORY.md]] or public sources. Never put personal data into public verification searches.`,
};

let cachedSystemDocs: Record<string, { content: string; updatedAt: string }> | null = null;

function resolveBrainDir(): string | null {
  const candidates: string[] = [];
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.resolve(here, '../brain'));
    candidates.push(path.resolve(here, '../../server/brain'));
  } catch {
    // ignore
  }
  candidates.push(path.resolve(process.cwd(), 'server/brain'));
  candidates.push(path.resolve(process.cwd(), 'brain'));
  candidates.push('/app/server/brain');

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'SOUL.md'))) {
      return dir;
    }
  }
  return null;
}

export function loadSystemBrainDocs(): Record<string, { content: string; updatedAt: string }> {
  if (cachedSystemDocs) return cachedSystemDocs;
  const dir = resolveBrainDir();
  const out: Record<string, { content: string; updatedAt: string }> = {};
  const fallbackIso = new Date().toISOString();

  for (const file of SYSTEM_DOCS_ORDER) {
    let loaded = '';
    let updatedAt = fallbackIso;
    if (dir) {
      const fullPath = path.join(dir, file);
      try {
        if (fs.existsSync(fullPath)) {
          loaded = fs.readFileSync(fullPath, 'utf8').trim();
          const st = fs.statSync(fullPath);
          updatedAt = st.mtime.toISOString();
        }
      } catch {
        // use fallback below
      }
    }
    out[file] = {
      content: loaded || FALLBACK_SYSTEM_DOCS[file],
      updatedAt,
    };
  }

  cachedSystemDocs = out;
  return out;
}

export function getSystemSoulPrompt(): string {
  return loadSystemBrainDocs()['SOUL.md'].content;
}

export function getSystemSelfPrompt(): string {
  return loadSystemBrainDocs()['SELF.md'].content;
}

export function getSystemProactivePrompt(): string {
  return loadSystemBrainDocs()['PROACTIVE.md'].content;
}

export function getSystemReflectionPrompt(): string {
  return loadSystemBrainDocs()['REFLECTION.md'].content;
}

export function isSystemReadOnlyBrainPath(canonicalPath: string): boolean {
  return SYSTEM_DOCS_SET.has(canonicalPath);
}

/**
 * Strictly validates a Brain `.md` path.
 * Rejects path traversal (`..`), leading slashes, backslashes, dotfiles, spaces, control chars, or non-.md files.
 */
export function sanitizeBrainNotePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 96) return null;
  if (
    trimmed.includes('..') ||
    trimmed.includes('\\') ||
    trimmed.startsWith('/') ||
    trimmed.includes('//') ||
    trimmed.startsWith('.') ||
    trimmed.includes('/.') ||
    /[\x00-\x1f\x7f\s]/.test(trimmed)
  ) {
    return null;
  }

  const canonicalRoot = CANONICAL_ROOT_MAP.get(trimmed.toLowerCase());
  if (canonicalRoot) return canonicalRoot;

  const lower = trimmed.toLowerCase();
  if (!SAFE_USER_PATH_RE.test(lower)) return null;
  return lower;
}

const UNSAFE_OBJ_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_VIRTUAL_FOLDERS = new Set(['system', 'hub']);
const GENERIC_ENTITY_RELATIONS = new Set([
  'self', 'friend', 'friends', 'dog', 'cat', 'pet', 'pets', 'coworker', 'colleague',
  'boss', 'manager', 'doctor', 'dentist', 'neighbor', 'partner', 'spouse', 'wife',
  'husband', 'brother', 'sister', 'parent', 'parents', 'family', 'client', 'teacher',
  'coach', 'landlord', 'roommate', 'son', 'daughter', 'kid', 'kids', 'child', 'children',
]);

export function extractWikilinks(markdown: string, selfPath?: string): string[] {
  if (!markdown) return [];
  // Ignore fenced code blocks (closed or unclosed) and inline backtick code spans so syntax examples like `[[wikilinks]]` never become broken links
  const stripped = markdown.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const selfLower = selfPath?.toLowerCase();
  const seen = new Set<string>();
  const out: string[] = [];
  const re = /\[\[([^\]\n]{1,220})\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stripped)) !== null) {
    const normalized = normalizeBrainLinkTarget(match[1]);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (selfLower && key === selfLower) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
    if (out.length >= 32) break;
  }
  return out;
}

function rewriteWikilinksInMarkdown(
  content: string,
  redirects: Record<string, string>,
  selfPath?: string
): string {
  const entries = Object.entries(redirects);
  if (!entries.length) return content;
  const map = new Map<string, string>();
  for (const [oldPath, newPath] of entries) {
    const cleanOld = oldPath.trim().toLowerCase();
    if (cleanOld && newPath) {
      map.set(cleanOld, newPath);
      map.set(cleanOld.replace(/\.md$/, ''), newPath);
    }
  }
  const selfLower = selfPath ? selfPath.trim().toLowerCase() : '';
  const rewriteOutsideInlineCode = (line: string): string => {
    const isRelatedMeta = /^[-*]\s+\*\*Related:\*\*/i.test(line.trim());
    const rewritten = line.replace(/(`[^`\n]*`|\[\[[^\]\n]{1,220}\]\])/g, (tok) => {
      if (tok.startsWith('`')) return tok;
      const inner = tok.slice(2, -2);
      const pipeIdx = inner.indexOf('|');
      const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
      const labelSuffix = pipeIdx >= 0 ? inner.slice(pipeIdx) : '';
      const norm = sanitizeBrainNotePath(rawTarget);
      let cur = norm || rawTarget;
      let changed = false;
      for (let hop = 0; hop < 4; hop++) {
        const key = cur.toLowerCase();
        const next = map.get(key) || map.get(key.replace(/\.md$/, ''));
        if (!next || next.toLowerCase() === key) break;
        cur = next;
        changed = true;
      }
      if (!changed) return tok;
      if (selfLower && cur.toLowerCase() === selfLower) {
        // On a Related metadata line, drop the self-reference cleanly; in prose, preserve readable label
        if (isRelatedMeta) return '';
        return pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() || cur : humanizeWikilinksForCard(`[[${cur}]]`);
      }
      return `[[${cur}${labelSuffix}]]`;
    });
    if (!isRelatedMeta) return rewritten;
    // Tidy up any empty comma slots left behind if a self-reference was dropped from Related
    const match = rewritten.match(/^([-*]\s+\*\*Related:\*\*)(.*)$/i);
    if (!match) return rewritten;
    const cleanedItems = match[2]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return cleanedItems.length ? `${match[1]} ${cleanedItems.join(', ')}` : '';
  };

  const lines = content.split(/\r?\n/);
  let inCodeFence = false;
  const outLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line.trim())) {
      inCodeFence = !inCodeFence;
      outLines.push(line);
      continue;
    }
    if (!inCodeFence) {
      const next = rewriteOutsideInlineCode(line);
      if (next === '' && /^[-*]\s+\*\*Related:\*\*/i.test(line.trim())) {
        continue;
      }
      outLines.push(next);
    } else {
      outLines.push(line);
    }
  }
  return outLines.join('\n');
}

function syncRelatedLinksInOverrideMarkdown(
  content: string,
  links: string[],
  notePath: string
): string {
  if (!links.length) return content;

  // Compute ONLY links not already linked anywhere in the user's hand-authored Markdown (preserving aliases & custom lines!)
  const existingInline = new Set(extractWikilinks(content, notePath).map((l) => l.toLowerCase()));
  const missingLinks = links.filter((l) => !existingInline.has(l.toLowerCase()));
  if (!missingLinks.length) return content;

  const missingFormatted = missingLinks.map((l) => `[[${l}]]`).join(', ');
  const lines = content.split(/\r?\n/);
  let inCodeFence = false;
  let relatedIdx = -1;
  let lastMetaIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    if (relatedIdx < 0 && /^[-*]\s+\*\*Related:\*\*/i.test(trimmed)) {
      relatedIdx = i;
      break;
    }
    if (
      i < 20 &&
      /^[-*]\s+\*\*(?:Type|Status|About|Date|Next check-in|Still missing):\*\*/i.test(trimmed)
    ) {
      lastMetaIdx = i;
    }
  }

  if (relatedIdx >= 0) {
    const curLine = lines[relatedIdx].trimEnd().replace(/,\s*$/, '');
    const sep = /:\*\*\s*$/.test(curLine) ? ' ' : ', ';
    lines[relatedIdx] = `${curLine}${sep}${missingFormatted}`;
    return lines.join('\n');
  }
  const relatedLine = `- **Related:** ${missingFormatted}`;
  if (lastMetaIdx >= 0) {
    lines.splice(lastMetaIdx + 1, 0, relatedLine);
    return lines.join('\n');
  }
  return `${content.trimEnd()}\n\n${relatedLine}\n`;
}

function humanizeWikilinksForCard(text: string): string {
  return text.replace(/\[\[([^\]\n]{1,220})\]\]/g, (_full, inner: string) => {
    const pipeIdx = inner.indexOf('|');
    if (pipeIdx >= 0) {
      const label = inner.slice(pipeIdx + 1).trim();
      if (label) return label;
    }
    const base = inner
      .trim()
      .replace(/\.md$/i, '')
      .split('/')
      .pop() || inner.trim();
    return base.replace(/[-_]+/g, ' ').trim();
  });
}

function extractTitleFromMarkdown(content: string, fallbackPath: string): string {
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*#\s+(.+?)\s*$/);
    if (m && m[1].trim()) {
      return humanizeWikilinksForCard(m[1].trim()).replace(/\s+/g, ' ').trim().slice(0, 120);
    }
  }
  const base = fallbackPath.replace(/\.md$/i, '').split('/').pop() || fallbackPath;
  return base
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .slice(0, 120);
}

function extractSummaryFromMarkdown(content: string, opts?: { stopAtNotesHeading?: boolean }): string {
  const lines = content.split(/\r?\n/);
  const bodyLines: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (opts?.stopAtNotesHeading && /^##\s+Notes\s*$/i.test(line)) break;
    if (/^#{1,6}\s+/.test(line)) continue;
    if (/^[-*]\s+\*\*(?:Type|Status|About|Date|Next check-in|Still missing|Related):\*\*/i.test(line)) {
      continue;
    }
    if (/^---+$/.test(line)) continue;
    bodyLines.push(line);
  }
  return humanizeWikilinksForCard(bodyLines.join(' ')).replace(/\s+/g, ' ').trim().slice(0, 400);
}

function folderForNotePath(notePath: string, kind: BrainNoteSummary['kind']): string {
  if (kind === 'system') return 'system';
  if (kind === 'hub' || notePath === 'USER.md') return 'hub';
  const slashIdx = notePath.indexOf('/');
  if (slashIdx > 0) {
    const seg = notePath.slice(0, slashIdx);
    return RESERVED_VIRTUAL_FOLDERS.has(seg) ? 'custom' : seg;
  }
  return 'custom';
}

function extractEntityAliases(subject?: string, title?: string, category?: string): string[] {
  const rawParts: string[] = [];
  if (subject && subject.trim() && subject.trim().toLowerCase() !== 'self') {
    const s = subject.trim();
    const parenRe = /\(([^)]+)\)/g;
    let pm: RegExpExecArray | null;
    while ((pm = parenRe.exec(s)) !== null) {
      rawParts.push(pm[1].trim());
    }
    const base = s.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    if (base) rawParts.push(base);
    // For titles like "Dr. Patel", also include surname token "Patel"
    const drMatch = base.match(/^(?:dr|mr|mrs|ms)\.?\s+([a-z][a-z'-]{2,})$/i);
    if (drMatch) rawParts.push(drMatch[1]);
  }
  if (category === 'person' && title) {
    const cleanTitle = title.trim();
    const poss = cleanTitle.match(/^([a-z][a-z'-]{2,})(?:['’]s)\b/i);
    if (poss) rawParts.push(poss[1]);
    else if (cleanTitle.split(/\s+/).length <= 2) rawParts.push(cleanTitle);
  }
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const part of rawParts) {
    for (const seg of part.split(/[,/]/)) {
      const clean = seg.trim().replace(/^['"‘’“”]+|['"‘’“”]+$/g, '');
      const lower = clean.toLowerCase();
      if (clean.length < 3 || seen.has(lower)) continue;
      if (GENERIC_ENTITY_RELATIONS.has(lower) || AUTO_LINK_GENERIC_STOP.has(lower)) continue;
      seen.add(lower);
      aliases.push(clean);
    }
  }
  return aliases;
}

const AMBIGUOUS_LOWERCASE_ENTITY_WORDS = new Set([
  'will', 'bill', 'may', 'june', 'april', 'august', 'march', 'mark', 'grace', 'hope', 'faith',
  'joy', 'rose', 'grant', 'chase', 'drew', 'max', 'miles', 'pat', 'ray', 'rob', 'sue', 'art',
  'dot', 'eve', 'guy', 'kit', 'page', 'park', 'penny', 'rich', 'sage', 'summer', 'autumn',
  'winter', 'spring', 'long', 'short', 'young', 'white', 'black', 'brown', 'green', 'gold',
  'silver', 'stone', 'wood', 'hill', 'cook', 'price', 'hall', 'ward', 'hunt', 'rice', 'fox', 'bear',
]);

function makeEntityBoundaryRegex(alias: string): RegExp {
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(alias)}(?=$|[^a-z0-9])`, 'i');
}

function matchesEntityAliasInQuery(alias: string, rawQuery: string): boolean {
  const lower = alias.toLowerCase();
  if (!AMBIGUOUS_LOWERCASE_ENTITY_WORDS.has(lower)) {
    return makeEntityBoundaryRegex(alias).test(rawQuery);
  }
  // For common-word / month-name person aliases ("Will", "Bill", "May", "June", "April", "Mark", "Grace", "Hope"),
  // require capitalized mid-sentence occurrence (so "Will I make my flight?", "Check my electric bill",
  // "May be delayed", and calendar dates like "May 14" never false-match a person note!).
  const titleForm = alias.charAt(0).toUpperCase() + alias.slice(1).toLowerCase();
  const esc = escapeRegExp(titleForm);
  const isMonth = /^(?:may|june|april|august|march)$/i.test(lower);
  // Allow sentence-initial capitalized possessives (e.g., "Mark's birthday gift ideas", "Miles' birthday", "Bill's gift list"),
  // while still blocking month-noun possessives ("April's rent", "May's budget"), "Will I...", "May be...", "May 14",
  // and lowercase "electric bill" / "miles"!
  const MONTH_NOUN_AFTER_RE =
    /^(?:['’]s)?\s+(?:(?:electric|gas|water|utility|power|internet|phone|cable|credit\s+card|monthly|total|final|estimated|upcoming|last|next)\s+){0,2}(?:bill|bills|rent|budget|weather|forecast|statement|statements|expenses?|spending|taxes?|salary|paycheck|mortgage|utilities|invoice|invoices|dues|payment|payments|schedule|calendar|sales|numbers|report|reports|return|returns|performance|balance|balances|trip|trips|vacation|flight|flights|travel|meeting|meetings|event|events|issue|edition|release|update|deadline|plan|plans)\b/i;
  const possPattern = lower.endsWith('s')
    ? `(?:^|[.!?]\\s+)${esc}(?:['’]s|['’])(?=$|[^A-Za-z0-9])`
    : `(?:^|[.!?]\\s+)${esc}['’]s(?=$|[^A-Za-z0-9])`;
  const possessiveStartRe = new RegExp(possPattern, 'g');
  let pm: RegExpExecArray | null;
  while ((pm = possessiveStartRe.exec(rawQuery)) !== null) {
    const afterPoss = rawQuery.slice(pm.index + pm[0].length);
    if (isMonth && MONTH_NOUN_AFTER_RE.test(afterPoss)) {
      continue;
    }
    return true;
  }
  const re = new RegExp(`(?<=[a-z0-9,;:]\\s+)${esc}(?=$|[^A-Za-z0-9])`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(rawQuery)) !== null) {
    const before = rawQuery.slice(0, m.index);
    const after = rawQuery.slice(m.index + m[0].length);
    if (isMonth) {
      // Skip calendar dates ("May 14", "May 14th", "June 2026"), month-noun phrases ("June electric bill",
      // "April's rent", "May statement"), month ranges ("between April and May"), and prepositional/temporal
      // phrases ("in June", "during April", "on May 14th", "trip for April", "by May", "next March") while
      // preserving genuine person references ("Dinner with May", "Gift for May's birthday", "Call June")!
      if (/^\s+\d{1,2}(?:st|nd|rd|th)?\b/i.test(after)) continue;
      if (/^\s+(?:19|20)\d{2}\b/.test(after)) continue;
      if (MONTH_NOUN_AFTER_RE.test(after)) continue;
      if (
        /\b(?:in|on|during|by|until|before|after|since|from|through|thru|between|starting|ending|early|mid|late|next|last|this)\s+$/i.test(
          before
        )
      ) {
        continue;
      }
      if (
        /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec),?\s+(?:(?:and|or|to|through|thru|[-–—])\s+)?$/i.test(
          before
        )
      ) {
        continue;
      }
      if (
        /\bfor\s+$/i.test(before) &&
        !/^['’]s\b/i.test(after) &&
        !/\b(?:gift|gifts|present|presents|ideas?|party|birthday|surprise|card|flowers?|dinner|lunch)\s+for\s+$/i.test(
          before
        )
      ) {
        continue;
      }
    }
    if (
      lower === 'chase' &&
      /^(?:['’]s)?\s+(?:sapphire|freedom|ink|slate|bank|card|cards|checking|savings|balance|balances|credit|debit|charge|charges|fraud|statement|statements|account|accounts|login|portal|mortgage|auto|points|rewards|ultimate|reserve|preferred|private)\b/i.test(
        after
      )
    ) {
      continue;
    }
    if (lower === 'may' && /^\s+(?:be|have|not|need|take|delay)\b/i.test(after)) continue;
    return true;
  }
  return false;
}

function categoryHumanLabel(item: MemoryItem): string {
  if (item.category === 'task') return item.status === 'done' ? 'Completed Task' : 'Active Task';
  if (item.category === 'goal') return item.status === 'done' ? 'Completed Goal' : 'Active Goal';
  if (item.category === 'person') return 'Person / Pet';
  if (item.category === 'preference') return 'Preference';
  if (item.category === 'plan') return 'Plan';
  if (item.category === 'lesson') return 'Lesson';
  return 'Note';
}

function renderMemoryMarkdown(item: MemoryItem, allLinks: string[], extraNotesSection?: string): string {
  const lines: string[] = [`# ${item.title}`, ''];
  lines.push(`- **Type:** ${categoryHumanLabel(item)}`);
  if (item.subject && item.subject.toLowerCase() !== 'self') {
    lines.push(`- **About:** ${item.subject}`);
  }
  if (item.relevantDate) {
    lines.push(`- **Date:** ${formatRelevantDateHuman(item.relevantDate)}`);
  }
  if (item.followUpAt && item.status !== 'done') {
    lines.push(`- **Next check-in:** ${item.followUpAt.slice(0, 10)}`);
  }
  if (item.needsDetail && item.status !== 'done') {
    lines.push(`- **Still missing:** ${item.needsDetail}`);
  }
  if (allLinks.length) {
    lines.push(`- **Related:** ${allLinks.map((l) => `[[${l}]]`).join(', ')}`);
  }
  if (item.detail) {
    lines.push('', item.detail);
  }
  if (extraNotesSection && extraNotesSection.trim()) {
    lines.push('', '## Notes', '', extraNotesSection.trim());
  }
  return lines.join('\n').trim() + '\n';
}

function extractExtraNotesSection(markdown: string): string | undefined {
  const idx = markdown.search(/^##\s+Notes\s*$/im);
  if (idx < 0) return undefined;
  const after = markdown.slice(idx).replace(/^##\s+Notes\s*$/im, '').trim();
  return after || undefined;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const DEFAULT_USER_MD = `# About Me

Add anything you'd like Haven to always keep in mind — your daily rhythm, work, family, or how you like help.
You can link to any other note using [[MEMORY.md]] or \`[[topics/example.md]]\`.
`;

const MEMORY_SCRATCHPAD_HEADING = '## Personal Scratchpad';
const MEMORY_SCRATCHPAD_PLACEHOLDER = '_Add any personal overview notes or link other notes here._';
const LEGACY_SCRATCHPAD_PLACEHOLDERS = new Set([
  MEMORY_SCRATCHPAD_PLACEHOLDER,
  '_Add any personal overview notes or `[[note-name.md]]` links here._',
  '_Add any personal overview notes or [[wikilinks]] here._',
]);

function encryptJson(data: unknown): string {
  return encryptAesGcmJson(data, SALT);
}

function decryptJson<T>(raw: string): T {
  return decryptAesGcmJson<T>(raw, SALT);
}

function cloneSnapshot(snap: BrainSnapshot): BrainSnapshot {
  return {
    notes: snap.notes.map((n) => ({
      ...n,
      links: [...n.links],
      backlinks: [...n.backlinks],
    })),
    customRules: snap.customRules.map((r) => ({ ...r })),
    stats: { ...snap.stats },
    ...(snap.lastSweepAt ? { lastSweepAt: snap.lastSweepAt } : {}),
    ...(snap.lastSweepSummary ? { lastSweepSummary: { ...snap.lastSweepSummary } } : {}),
  };
}

export class EncryptedBrainStore {
  private readonly brainFile: string;
  private readonly memory: EncryptedMemoryStore;
  private data: StoredBrainData = { userNotes: {}, memoryOverrides: {} };
  private listeners = new Set<(snap: BrainSnapshot) => void>();
  private suppressMemorySync = false;
  private cachedSnapshot: BrainSnapshot | null = null;

  constructor(dataDir: string, memory: EncryptedMemoryStore) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.brainFile = path.resolve(dataDir, '.haven-brain.enc');
    this.memory = memory;
    this.load();
    this.memory.setReservedSlugsProvider(() =>
      Object.keys(this.data.userNotes).filter((p) => p !== 'USER.md')
    );
    this.memory.onChange((items) => {
      if (this.suppressMemorySync) return;
      this.cachedSnapshot = null;
      const validIds = new Set(items.map((m) => m.id));
      let pruned = false;
      for (const id of Object.keys(this.data.memoryOverrides)) {
        if (!validIds.has(id)) {
          delete this.data.memoryOverrides[id];
          pruned = true;
        }
      }
      if (pruned) this.persist();
      this.emit();
    });
  }

  private load() {
    this.cachedSnapshot = null;
    try {
      if (fs.existsSync(this.brainFile)) {
        const raw = decryptJson<Partial<StoredBrainData>>(fs.readFileSync(this.brainFile, 'utf8'));
        let strippedUnsafe = false;
        const userNotes: Record<string, { content: string; updatedAt: string }> = {};
        if (raw.userNotes && typeof raw.userNotes === 'object') {
          for (const [k, v] of Object.entries(raw.userNotes)) {
            if (UNSAFE_OBJ_KEYS.has(k)) continue;
            const safePath = sanitizeBrainNotePath(k);
            if (!safePath || isSystemReadOnlyBrainPath(safePath) || safePath === 'MEMORY.md') continue;
            if (!v || typeof v.content !== 'string') continue;
            const clipped = v.content.slice(0, MAX_NOTE_CHARS);
            if (isUnsafeSecretMemory(safePath, clipped)) {
              strippedUnsafe = true;
              continue;
            }
            userNotes[safePath] = {
              content: clipped,
              updatedAt: typeof v.updatedAt === 'string' && v.updatedAt ? v.updatedAt : new Date().toISOString(),
            };
          }
        }
        const memoryOverrides: Record<string, { content: string; updatedAt: string; syncedFingerprint?: string }> = {};
        if (raw.memoryOverrides && typeof raw.memoryOverrides === 'object') {
          for (const [id, v] of Object.entries(raw.memoryOverrides)) {
            if (!id || UNSAFE_OBJ_KEYS.has(id) || !v || typeof v.content !== 'string') continue;
            const clipped = v.content.slice(0, MAX_NOTE_CHARS);
            if (isUnsafeSecretMemory(id, clipped)) {
              strippedUnsafe = true;
              continue;
            }
            memoryOverrides[id] = {
              content: clipped,
              updatedAt: typeof v.updatedAt === 'string' && v.updatedAt ? v.updatedAt : new Date().toISOString(),
              ...(typeof v.syncedFingerprint === 'string' ? { syncedFingerprint: v.syncedFingerprint } : {}),
            };
          }
        }
        let memoryHubNotes =
          typeof raw.memoryHubNotes === 'string' && raw.memoryHubNotes.trim()
            ? raw.memoryHubNotes.slice(0, MAX_NOTE_CHARS)
            : undefined;
        if (memoryHubNotes && isUnsafeSecretMemory('Memory hub', memoryHubNotes)) {
          memoryHubNotes = undefined;
          strippedUnsafe = true;
        }
        const lastBrainSweepAt =
          typeof raw.lastBrainSweepAt === 'string' && !Number.isNaN(Date.parse(raw.lastBrainSweepAt))
            ? raw.lastBrainSweepAt
            : undefined;
        let lastBrainSweepSummary: BrainSweepSummary | undefined;
        if (
          raw.lastBrainSweepSummary &&
          typeof raw.lastBrainSweepSummary === 'object' &&
          typeof raw.lastBrainSweepSummary.sweptAt === 'string' &&
          !Number.isNaN(Date.parse(raw.lastBrainSweepSummary.sweptAt))
        ) {
          lastBrainSweepSummary = {
            sweptAt: raw.lastBrainSweepSummary.sweptAt,
            deleted: Math.max(0, Number(raw.lastBrainSweepSummary.deleted) || 0),
            updated: Math.max(0, Number(raw.lastBrainSweepSummary.updated) || 0),
            linked: Math.max(0, Number(raw.lastBrainSweepSummary.linked) || 0),
            merged: Math.max(0, Number(raw.lastBrainSweepSummary.merged) || 0),
          };
        }
        const customRules: CustomBehaviorRule[] = [];
        if (Array.isArray(raw.customRules)) {
          const seenIds = new Set<string>();
          for (const entry of raw.customRules) {
            if (!entry || typeof entry !== 'object') continue;
            const sec = sanitizeGuideSection(entry.section);
            const rawTxt = typeof entry.text === 'string' ? scrubGuideFenceTags(entry.text) : '';
            if (!sec || !rawTxt) {
              strippedUnsafe = true;
              continue;
            }
            if (isUnsafeGuideRule(rawTxt)) {
              strippedUnsafe = true;
              continue;
            }
            const clipped = rawTxt.slice(0, MAX_CUSTOM_RULE_CHARS).trim();
            if (isUnsafeGuideRule(clipped)) {
              strippedUnsafe = true;
              continue;
            }
            const id =
              typeof entry.id === 'string' && /^rule-[a-z0-9-]+$/i.test(entry.id.trim()) && !seenIds.has(entry.id.trim())
                ? entry.id.trim()
                : `rule-${uuid().slice(0, 8)}`;
            seenIds.add(id);
            const nowIso = new Date().toISOString();
            customRules.push({
              id,
              section: sec,
              text: clipped,
              source: entry.source === 'manual' ? 'manual' : 'chat',
              createdAt:
                typeof entry.createdAt === 'string' && !Number.isNaN(Date.parse(entry.createdAt))
                  ? entry.createdAt
                  : nowIso,
              updatedAt:
                typeof entry.updatedAt === 'string' && !Number.isNaN(Date.parse(entry.updatedAt))
                  ? entry.updatedAt
                  : nowIso,
            });
            if (customRules.length >= MAX_CUSTOM_RULES) break;
          }
        }
        this.data = {
          ...(memoryHubNotes ? { memoryHubNotes } : {}),
          ...(lastBrainSweepAt ? { lastBrainSweepAt } : {}),
          ...(lastBrainSweepSummary ? { lastBrainSweepSummary } : {}),
          userNotes,
          memoryOverrides,
          ...(customRules.length ? { customRules } : {}),
        };
        if (strippedUnsafe) {
          this.persist();
        }
        return;
      }
    } catch {
      // Fresh empty encrypted brain store
    }
    this.data = { userNotes: {}, memoryOverrides: {} };
  }

  private persist() {
    try {
      writeFileSafe(this.brainFile, encryptJson(this.data));
    } catch (err) {
      console.error('[Brain] Failed to persist encrypted brain:', err);
    }
  }

  onChange(fn: (snap: BrainSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    this.cachedSnapshot = null;
    if (!this.listeners.size) return;
    const snap = this.getSnapshot();
    for (const fn of this.listeners) fn(snap);
  }

  reloadFromDisk(): BrainSnapshot {
    this.load();
    const snap = this.getSnapshot();
    for (const fn of this.listeners) fn(snap);
    return snap;
  }

  getLastBrainSweepAt(): string | undefined {
    return this.data.lastBrainSweepAt;
  }

  hasLiveMemoryOverride(memoryId: string): boolean {
    const m = this.memory.getById(memoryId);
    if (!m) return false;
    const override = this.data.memoryOverrides[m.id];
    if (!override) return false;
    const currentFp = memorySyncFingerprint(m);
    return override.syncedFingerprint
      ? override.syncedFingerprint === currentFp
      : (Date.parse(override.updatedAt) || 0) >= (Date.parse(m.updatedAt) || 0);
  }

  /**
   * Returns true when a workspace has memories to tidy/link AND either has never been swept yet
   * or >= 24 hours have elapsed since its last consolidation sweep.
   */
  isBrainSweepDue(now = new Date(), minIntervalHours = 24): boolean {
    if (this.memory.list().length === 0) return false;
    if (!this.data.lastBrainSweepAt) return true;
    const lastMs = Date.parse(this.data.lastBrainSweepAt);
    if (Number.isNaN(lastMs)) return true;
    return now.getTime() - lastMs >= minIntervalHours * 3_600_000;
  }

  recordBrainSweep(summary: BrainSweepSummary): BrainSnapshot {
    this.data.lastBrainSweepAt = summary.sweptAt;
    this.data.lastBrainSweepSummary = { ...summary };
    this.cachedSnapshot = null;
    this.persist();
    const snap = this.getSnapshot();
    for (const fn of this.listeners) fn(snap);
    return snap;
  }

  /**
   * Coordinates a memory consolidation batch + protected override sync + wikilink redirect rewrite +
   * lastBrainSweepAt recording in ONE single .haven-brain.enc persist and ONE brain_update broadcast
   * (zero GCS write storms and zero loss of hand-authored Markdown overrides!).
   */
  applySweepAndRecord<
    T extends {
      deleted: number;
      updated: number;
      linked: number;
      merged: number;
      slugRedirects?: Record<string, string>;
    },
  >(
    runMemoryBatch: (protectedIds: string[]) => T,
    sweptAt = new Date().toISOString()
  ): { batch: T; summary: BrainSweepSummary; brain: BrainSnapshot } {
    const protectedIds = Object.keys(this.data.memoryOverrides);
    const validOverrideIdsBeforeSweep = new Set<string>();
    for (const m of this.memory.list()) {
      const ov = this.data.memoryOverrides[m.id];
      if (!ov) continue;
      const matched = ov.syncedFingerprint
        ? ov.syncedFingerprint === memorySyncFingerprint(m)
        : (Date.parse(ov.updatedAt) || 0) >= (Date.parse(m.updatedAt) || 0);
      if (matched) validOverrideIdsBeforeSweep.add(m.id);
    }

    this.suppressMemorySync = true;
    let batch: T;
    try {
      batch = runMemoryBatch(protectedIds);
    } finally {
      this.suppressMemorySync = false;
    }

    const survivingById = new Map<string, MemoryItem>();
    for (const m of this.memory.list()) {
      survivingById.set(m.id, m);
    }

    const redirects = batch.slugRedirects || {};
    const hasRedirects = Object.keys(redirects).length > 0;
    if (hasRedirects) {
      if (this.data.memoryHubNotes) {
        this.data.memoryHubNotes = rewriteWikilinksInMarkdown(
          this.data.memoryHubNotes,
          redirects,
          'MEMORY.md'
        );
      }
      for (const [notePath, rec] of Object.entries(this.data.userNotes)) {
        rec.content = rewriteWikilinksInMarkdown(rec.content, redirects, notePath);
      }
      for (const [id, rec] of Object.entries(this.data.memoryOverrides)) {
        const curMem = survivingById.get(id);
        const selfNotePath = curMem?.slug ? `${curMem.slug}.md` : undefined;
        rec.content = rewriteWikilinksInMarkdown(rec.content, redirects, selfNotePath);
      }
    }

    for (const id of Object.keys(this.data.memoryOverrides)) {
      const curMem = survivingById.get(id);
      if (!curMem) {
        delete this.data.memoryOverrides[id];
        continue;
      }
      if (!validOverrideIdsBeforeSweep.has(id)) continue;
      // Preserve live hand-authored Markdown overrides seamlessly when only semantic `links` changed during sweep
      const override = this.data.memoryOverrides[id];
      const curFp = memorySyncFingerprint(curMem);
      if (override.syncedFingerprint !== curFp) {
        const notePath = `${curMem.slug || 'notes/note'}.md`;
        override.content = syncRelatedLinksInOverrideMarkdown(
          override.content,
          curMem.links || [],
          notePath
        );
        override.syncedFingerprint = curFp;
        override.updatedAt = curMem.updatedAt;
      }
    }

    const summary: BrainSweepSummary = {
      sweptAt,
      deleted: batch.deleted,
      updated: batch.updated,
      linked: batch.linked,
      merged: batch.merged,
    };
    this.data.lastBrainSweepAt = sweptAt;
    this.data.lastBrainSweepSummary = { ...summary };
    this.cachedSnapshot = null;
    this.persist();
    const brain = this.getSnapshot();
    for (const fn of this.listeners) fn(brain);
    return { batch, summary, brain };
  }

  listCustomNotePaths(): string[] {
    return Object.keys(this.data.userNotes).sort();
  }

  hasPersonalHubNotes(): boolean {
    return Boolean(this.data.memoryHubNotes?.trim());
  }

  toCustomNotesCatalog(redactFn?: (s: string) => string): string {
    const paths = this.listCustomNotePaths();
    if (!paths.length) return '(none)';
    return paths
      .slice(0, 30)
      .map((p) => {
        const rec = this.data.userNotes[p];
        // ALWAYS redact full note content BEFORE extracting title/summary or slicing to 140 chars!
        const safeContent = redactFn ? redactFn(rec.content) : rec.content;
        const title = extractTitleFromMarkdown(safeContent, p);
        const snippet = extractSummaryFromMarkdown(safeContent).slice(0, 140);
        return `- path=${p} | ${title}${snippet ? ` — ${snippet}` : ''}`;
      })
      .join('\n');
  }

  /**
   * Atomically coordinates backup restore across EncryptedMemoryStore and EncryptedBrainStore
   * so memory.reloadFromDisk() NEVER triggers a stale pre-restore brain persist before the restored
   * .haven-brain.enc is loaded (prevents data loss locally and on Cloud Run GCS FUSE!).
   */
  reloadAfterRestore(reloadMemory: () => MemoryItem[]): { memory: MemoryItem[]; brain: BrainSnapshot } {
    this.suppressMemorySync = true;
    let restoredMemory: MemoryItem[];
    try {
      // Load restored .haven-brain.enc FIRST so memory.load()'s reservedSlugsProvider sees restored custom notes (not stale pre-restore notes!)
      this.load();
      restoredMemory = reloadMemory();
    } finally {
      this.suppressMemorySync = false;
    }
    const validIds = new Set(restoredMemory.map((m) => m.id));
    let pruned = false;
    for (const id of Object.keys(this.data.memoryOverrides)) {
      if (!validIds.has(id)) {
        delete this.data.memoryOverrides[id];
        pruned = true;
      }
    }
    if (pruned) {
      this.persist();
    }
    const brain = this.getSnapshot();
    for (const fn of this.listeners) fn(brain);
    return { memory: restoredMemory, brain };
  }

  private renderMemoryHubMarkdown(
    memories: MemoryItem[],
    customNotePaths: string[]
  ): string {
    const lines: string[] = [
      '# Memory Index',
      '',
      'Living map of everything Haven remembers for you — connected to [[USER.md]], guided by [[SOUL.md]], [[SELF.md]], [[PROACTIVE.md]], and [[REFLECTION.md]].',
      '',
    ];

    const addSection = (heading: string, items: MemoryItem[]) => {
      if (!items.length) return;
      lines.push(`## ${heading}`);
      for (const m of items) {
        const notePath = `${m.slug || 'notes/note'}.md`;
        const statusBit =
          m.category === 'task' || m.category === 'goal'
            ? m.status === 'done'
              ? ' _(done)_'
              : ' _(active)_'
            : '';
        const dateBit = m.relevantDate ? ` — ${formatRelevantDateHuman(m.relevantDate)}` : '';
        const safeLabel = m.title.replace(/[\[\]|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() || notePath;
        lines.push(`- [[${notePath}|${safeLabel}]]${statusBit}${dateBit}`);
      }
      lines.push('');
    };

    addSection(
      'Active Tasks & Goals',
      memories.filter((m) => (m.category === 'task' || m.category === 'goal') && m.status !== 'done')
    );
    addSection('People & Pets', memories.filter((m) => m.category === 'person'));
    addSection('Upcoming Plans', memories.filter((m) => m.category === 'plan'));
    addSection(
      'Preferences & Lessons',
      memories.filter((m) => m.category === 'preference' || m.category === 'lesson')
    );
    addSection('Notes & Ideas', memories.filter((m) => m.category === 'idea'));
    addSection(
      'Completed Tasks & Goals',
      memories.filter((m) => (m.category === 'task' || m.category === 'goal') && m.status === 'done')
    );

    if (customNotePaths.length) {
      lines.push('## Linked Markdown Notes');
      for (const p of customNotePaths) {
        lines.push(`- [[${p}]]`);
      }
      lines.push('');
    }

    if (!memories.length && !customNotePaths.length) {
      lines.push(
        '_No personal notes saved yet — just chat naturally and Haven will build and link your brain automatically._',
        ''
      );
    }

    lines.push(MEMORY_SCRATCHPAD_HEADING);
    if (this.data.memoryHubNotes && this.data.memoryHubNotes.trim()) {
      lines.push(this.data.memoryHubNotes.trim());
    } else {
      lines.push(MEMORY_SCRATCHPAD_PLACEHOLDER);
    }
    lines.push('');
    return lines.join('\n');
  }

  /**
   * Builds the full linked-Markdown brain graph (System docs + MEMORY.md + USER.md + memory-backed .md notes + custom .md notes)
   * with explicit links, inline [[wikilinks]], deterministic entity/topic auto-links, and bidirectional backlinks.
   * Memoized until memory or brain mutates.
   */
  getSnapshot(): BrainSnapshot {
    if (this.cachedSnapshot) {
      return cloneSnapshot(this.cachedSnapshot);
    }
    const sysDocs = loadSystemBrainDocs();
    const memories = this.memory.list();
    const memoryByPath = new Map<string, MemoryItem>();
    const nodes: BrainNoteSummary[] = [];
    const nowIso = new Date().toISOString();

    // 1. System Read-Only Brain Docs
    for (const file of SYSTEM_DOCS_ORDER) {
      const doc = sysDocs[file];
      nodes.push({
        path: file,
        title: extractTitleFromMarkdown(doc.content, file),
        folder: 'system',
        kind: 'system',
        readOnly: true,
        links: extractWikilinks(doc.content, file),
        backlinks: [],
        updatedAt: doc.updatedAt,
        content: doc.content,
      });
    }

    // Collect custom notes (excluding USER.md handled explicitly, and excluding collisions with active memory slugs)
    for (const m of memories) {
      if (m.slug) memoryByPath.set(`${m.slug}.md`.toLowerCase(), m);
    }

    const customPaths = Object.keys(this.data.userNotes)
      .filter((p) => p !== 'USER.md' && !memoryByPath.has(p.toLowerCase()))
      .sort();

    // 2. MEMORY.md Hub
    const latestMemoryTime = memories[0]?.updatedAt || nowIso;
    const hubContent = this.renderMemoryHubMarkdown(memories, customPaths);
    nodes.push({
      path: 'MEMORY.md',
      title: 'Memory Index',
      folder: 'hub',
      kind: 'hub',
      readOnly: false,
      links: extractWikilinks(hubContent, 'MEMORY.md'),
      backlinks: [],
      updatedAt: latestMemoryTime,
      content: hubContent,
    });

    // 3. USER.md Profile Note
    const savedUserMd = this.data.userNotes['USER.md'];
    const userMdContent = savedUserMd ? savedUserMd.content : DEFAULT_USER_MD;
    nodes.push({
      path: 'USER.md',
      title: extractTitleFromMarkdown(userMdContent, 'USER.md'),
      folder: 'hub',
      kind: 'custom',
      readOnly: false,
      links: extractWikilinks(userMdContent, 'USER.md'),
      backlinks: [],
      updatedAt: savedUserMd?.updatedAt || latestMemoryTime,
      content: userMdContent,
    });

    // 4. Memory-backed .md Notes
    for (const m of memories) {
      const notePath = `${m.slug || 'notes/note'}.md`;
      const override = this.data.memoryOverrides[m.id];
      const currentFp = memorySyncFingerprint(m);
      const overrideMatchesCard =
        Boolean(override) &&
        (override.syncedFingerprint
          ? override.syncedFingerprint === currentFp
          : (Date.parse(override.updatedAt) || 0) >= (Date.parse(m.updatedAt) || 0));

      let content: string;
      let updatedAt = m.updatedAt;
      if (override && overrideMatchesCard) {
        content = override.content;
        updatedAt = override.updatedAt;
      } else {
        const preservedExtra = override ? extractExtraNotesSection(override.content) : undefined;
        content = renderMemoryMarkdown(m, m.links || [], preservedExtra);
      }

      const inlineLinks = extractWikilinks(content, notePath);
      const mergedExplicit = sanitizeMemoryLinks(
        [...(m.links || []), ...inlineLinks],
        notePath
      ) || [];

      nodes.push({
        path: notePath,
        title: m.title,
        folder: folderForNotePath(notePath, 'memory'),
        kind: 'memory',
        readOnly: false,
        memoryId: m.id,
        links: mergedExplicit,
        backlinks: [],
        updatedAt,
        content,
      });
    }

    // 5. Custom User .md Notes
    for (const p of customPaths) {
      const rec = this.data.userNotes[p];
      nodes.push({
        path: p,
        title: extractTitleFromMarkdown(rec.content, p),
        folder: folderForNotePath(p, 'custom'),
        kind: 'custom',
        readOnly: false,
        links: extractWikilinks(rec.content, p),
        backlinks: [],
        updatedAt: rec.updatedAt,
        content: rec.content,
      });
    }

    // 6. Deterministic Entity & Rare-Topic Auto-Linking across user/memory notes (never system docs or MEMORY.md)
    const graphNotes = nodes.filter(
      (n) => (n.kind === 'memory' || n.kind === 'custom') && n.path !== 'USER.md'
    );
    this.enrichDeterministicAutoLinks(graphNotes, memories);

    // 7. Compute Bidirectional Backlinks across ALL notes
    const byPathLower = new Map<string, BrainNoteSummary>();
    for (const n of nodes) byPathLower.set(n.path.toLowerCase(), n);

    for (const src of nodes) {
      for (const targetPath of src.links) {
        const target = byPathLower.get(targetPath.toLowerCase());
        if (!target || target.path === src.path) continue;
        if (!target.backlinks.includes(src.path)) {
          target.backlinks.push(src.path);
        }
      }
    }

    const totalLinks = nodes.reduce((acc, n) => acc + n.links.length, 0);
    const built: BrainSnapshot = {
      notes: nodes,
      customRules: (this.data.customRules || []).map((r) => ({ ...r })),
      stats: {
        totalNotes: nodes.length,
        userNotes: nodes.filter((n) => !n.readOnly).length,
        totalLinks,
      },
      ...(this.data.lastBrainSweepAt ? { lastSweepAt: this.data.lastBrainSweepAt } : {}),
      ...(this.data.lastBrainSweepSummary
        ? { lastSweepSummary: { ...this.data.lastBrainSweepSummary } }
        : {}),
    };
    this.cachedSnapshot = built;
    return cloneSnapshot(built);
  }

  private enrichDeterministicAutoLinks(graphNotes: BrainNoteSummary[], memories: MemoryItem[]) {
    if (graphNotes.length < 2) return;
    const memById = new Map(memories.map((m) => [m.id, m]));

    // Build subject/entity alias matchers in an O(1)-lookup Map (handles "Mom (Linda)", "Jake (friend)", "Milo (dog)")
    const subjectAnchorsByPath = new Map<string, RegExp[]>();
    for (const n of graphNotes) {
      const m = n.memoryId ? memById.get(n.memoryId) : undefined;
      if (!m) continue;
      const aliases = extractEntityAliases(m.subject, m.title, m.category);
      if (aliases.length) {
        subjectAnchorsByPath.set(
          n.path,
          aliases.map((a) => makeEntityBoundaryRegex(a))
        );
      }
    }

    // Build distinctive token sets & document frequency
    const tokenSets = new Map<string, Set<string>>();
    const docFreq = new Map<string, number>();
    for (const n of graphNotes) {
      const m = n.memoryId ? memById.get(n.memoryId) : undefined;
      const extraNotes = m ? extractExtraNotesSection(n.content)?.slice(0, 400) || '' : '';
      const text = m
        ? `${m.title} ${m.detail} ${m.subject || ''} ${extraNotes}`
        : `${n.title} ${n.content.slice(0, 1200)}`;
      const toks = new Set<string>();
      for (const tok of normalizeTokens(text)) {
        if (tok.length >= 4 && !AUTO_LINK_GENERIC_STOP.has(tok) && !/^\d+$/.test(tok)) {
          toks.add(tok);
        }
      }
      tokenSets.set(n.path, toks);
      for (const t of toks) docFreq.set(t, (docFreq.get(t) || 0) + 1);
    }

    for (const n of graphNotes) {
      const existingLower = new Set(n.links.map((l) => l.toLowerCase()));
      const candidates: Array<{ path: string; weight: number }> = [];
      const m = n.memoryId ? memById.get(n.memoryId) : undefined;
      const extraNotes = m ? extractExtraNotesSection(n.content)?.slice(0, 400) || '' : '';
      const bodyText = m
        ? `${m.title} ${m.detail} ${m.subject || ''} ${extraNotes}`
        : `${n.title} ${n.content.slice(0, 1200)}`;
      const myTokens = tokenSets.get(n.path) || new Set<string>();

      for (const other of graphNotes) {
        if (other.path === n.path) continue;
        if (existingLower.has(other.path.toLowerCase())) continue;

        let weight = 0;
        // Subject/entity alias mention match (strongest deterministic auto-link)
        const anchorRegexes = subjectAnchorsByPath.get(other.path);
        if (anchorRegexes && anchorRegexes.some((rx) => rx.test(bodyText))) {
          weight += 10;
        }
        // Distinctive shared rare topic tokens
        const otherTokens = tokenSets.get(other.path);
        if (otherTokens && myTokens.size && otherTokens.size) {
          let rareMatches = 0;
          let sharedCount = 0;
          for (const t of myTokens) {
            if (!otherTokens.has(t)) continue;
            sharedCount++;
            const df = docFreq.get(t) || 99;
            if (df <= 4 && t.length >= 5) {
              rareMatches++;
            }
          }
          if (rareMatches >= 1) weight += rareMatches * 5;
          else if (sharedCount >= 2) weight += sharedCount * 2;
        }

        if (weight >= 5) {
          candidates.push({ path: other.path, weight });
        }
      }

      candidates.sort((a, b) => b.weight - a.weight);
      for (const c of candidates.slice(0, 4)) {
        if (n.links.length >= 16) break;
        n.links.push(c.path);
        existingLower.add(c.path.toLowerCase());
      }
    }
  }

  /**
   * 1–2 hop spreading-activation associative graph retrieval for LLM prompts (chat, proactive scans, and reflection).
   * Query matches ignite directly relevant notes, then spread activation across outgoing `links` AND incoming `backlinks`
   * (excluding `MEMORY.md` hub and system docs) so connected tasks, people, plans, and preferences surface automatically.
   */
  retrieveAssociativeContext(
    queryText?: string,
    opts?: { maxNotes?: number; requireMatch?: boolean; redactFn?: (val: string) => string }
  ): string {
    const snap = this.getSnapshot();
    const memories = this.memory.list();
    const memById = new Map(memories.map((m) => [m.id, m]));
    const maxNotes = opts?.maxNotes ?? 28;
    const requireMatch = Boolean(opts?.requireMatch);
    const applyRedact = opts?.redactFn || ((v: string) => v);

    const PROACTIVE_MATCH_GENERIC_STOP = new Set([
      'check', 'review', 'help', 'handle', 'add', 'task', 'tasks', 'save', 'saved',
      'email', 'emails', 'tomorrow', 'today', 'tonight', 'when', 'should', 'leave',
      'due', 'summary', 'details', 'detail', 'update', 'follow', 'reminder', 'reminders',
      'event', 'events', 'time', 'times', 'make', 'need', 'want', 'draft', 'reply',
      'send', 'please', 'show', 'list', 'look', 'about', 'item', 'note', 'notes',
      'work', 'working', 'plan', 'plans', 'good', 'next', 'soon', 'recent', 'latest',
      'info', 'just', 'back', 'here', 'there', 'more', 'also', 'take', 'give', 'keep',
      'still', 'into', 'from', 'your', 'with', 'this', 'that', 'upcoming', 'calendar',
      'active', 'progress', 'alert', 'heads', 'quick', 'prepare', 'reschedule', 'minutes',
      'hours', 'days', 'week', 'month', 'morning', 'afternoon', 'evening', 'night',
      'goal', 'goals', 'people', 'person', 'preference', 'preferences', 'lesson', 'lessons',
      'date', 'dates', 'topic', 'topics',
      // Generic proactive scaffolding / financial boilerplate, calendar date words, and high-frequency English words
      'personal', 'important', 'finance', 'financial', 'bank', 'banking', 'card', 'cards',
      'charge', 'charges', 'charged', 'account', 'accounts', 'transaction', 'transactions',
      'flagged', 'duplicate', 'possible', 'spotted', 'twice', 'scheduled',
      'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
      'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'sun',
      'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
      'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
      'has', 'had', 'did', 'does', 'not', 'but', 'can', 'could', 'would', 'will',
      'all', 'any', 'some', 'one', 'two', 'new', 'old', 'out', 'off', 'our',
      'she', 'her', 'his', 'him', 'its', 'see', 'get', 'got', 'say', 'said',
      'ask', 'use', 'try', 'way', 'now', 'how', 'who', 'why', 'where', 'what',
      'only', 'even', 'both', 'very', 'much', 'many', 'other', 'over', 'under',
      'then', 'than', 'well', 'else', 'tell', 'break', 'down', 'type', 'total',
      'balance', 'balances', 'portfolio', 'holdings', 'amount', 'dollars',
    ]);
    const stemMatchToken = (tok: string): string => {
      if (tok.length <= 3) return tok;
      if (tok.endsWith('ies') && tok.length >= 5) return `${tok.slice(0, -3)}y`;
      if (/(?:ches|shes|xes|zes|sses)$/.test(tok) && tok.length >= 5) return tok.slice(0, -2);
      if (tok.endsWith('s') && !/(?:ss|us|is)$/.test(tok) && tok.length >= 4) return tok.slice(0, -1);
      return tok;
    };
    const ambiguousStemToWords = new Map<string, string[]>();
    for (const w of AMBIGUOUS_LOWERCASE_ENTITY_WORDS) {
      for (const st of Array.from(new Set([w, stemMatchToken(w)]))) {
        const arr = ambiguousStemToWords.get(st) || [];
        if (!arr.includes(w)) arr.push(w);
        ambiguousStemToWords.set(st, arr);
      }
    }
    const isFalseAmbiguousEntityMatch = (
      stemmedTok: string,
      candidateRawCaseText: string,
      isPersonNote = false
    ): boolean => {
      const ambigWords = ambiguousStemToWords.get(stemmedTok);
      if (!ambigWords || ambigWords.length === 0) return false;
      if (ambigWords.some((w) => matchesEntityAliasInQuery(w, queryText || ''))) {
        return false;
      }
      if (isPersonNote) {
        return true;
      }
      // For non-person memories & custom/USER.md/MEMORY.md segments, if the candidate text ONLY contains
      // the capitalized proper-noun form (e.g., "Uncle Bill lives in Boston", "Pick up Miles' shoes") and
      // NEVER uses the lowercase common noun ("electric bill", "airline miles"), do NOT match a lowercase query!
      const hasLowercaseCommonUsage = ambigWords.some((w) => {
        const stemW = stemMatchToken(w);
        const variants = Array.from(new Set([w, stemW, `${stemW}s`]));
        return variants.some((v) =>
          new RegExp(`(?:^|[^A-Za-z0-9])${escapeRegExp(v)}(?=$|[^A-Za-z0-9])`).test(candidateRawCaseText)
        );
      });
      return !hasLowercaseCommonUsage;
    };
    const buildStemmedTokens = (raw: string, stripGenericStop = false): Set<string> => {
      // Normalize parenthesized retirement plan codes (401(k) -> 401k, 403(b) -> 403b, 457(b) -> 457b)
      // BEFORE tokenizing so stripping pure numeric tokens (/^\d+$/) never drops "401(k)"!
      const normalizedRaw = String(raw || '')
        .replace(/\b401\s*\(\s*k\s*\)/gi, '401k')
        .replace(/\b403\s*\(\s*b\s*\)/gi, '403b')
        .replace(/\b457\s*\(\s*b\s*\)/gi, '457b');
      const base = normalizeTokens(normalizedRaw);
      const out = new Set<string>();
      for (const tok of base) {
        if (stripGenericStop && (/^\d+$/.test(tok) || PROACTIVE_MATCH_GENERIC_STOP.has(tok))) continue;
        const stemmed = stemMatchToken(tok);
        if (stripGenericStop && (/^\d+$/.test(stemmed) || PROACTIVE_MATCH_GENERIC_STOP.has(stemmed))) continue;
        out.add(stemmed);
      }
      return out;
    };

    const savedUserMd = this.data.userNotes['USER.md']?.content?.trim();
    const hubScratchpad = this.data.memoryHubNotes?.trim();

    const candidates = snap.notes.filter(
      (n) => (n.kind === 'memory' || n.kind === 'custom') && n.path !== 'USER.md'
    );

    if (!candidates.length && !savedUserMd && !hubScratchpad) {
      return requireMatch ? '(no directly related personal notes)' : '(no saved personal memories yet)';
    }

    const qTokens = queryText ? buildStemmedTokens(queryText, requireMatch) : new Set<string>();
    const qLower = (queryText || '').toLowerCase();
    const byPath = new Map(candidates.map((n) => [n.path.toLowerCase(), n]));

    const baseScore = new Map<string, number>();
    const queryScore = new Map<string, number>();
    const extraNotesOnlyMatches = new Set<string>();
    const bodyOnlyCustomMatches = new Set<string>();

    candidates.forEach((n, idx) => {
      const key = n.path.toLowerCase();
      const m = n.memoryId ? memById.get(n.memoryId) : undefined;
      let prior = 0;
      if (m) {
        if ((m.category === 'task' || m.category === 'goal') && m.status !== 'done') prior += 9;
        else if (m.status === 'done') prior -= 4;
        if (m.category === 'person' || m.category === 'preference' || m.category === 'lesson') prior += 6;
        if (m.relevantDate) prior += 4;
        if (m.needsDetail) prior += 5;
      } else {
        prior += 5; // custom user-authored .md note
      }
      prior += Math.max(0, 5 - idx * 0.15);
      baseScore.set(key, prior);

      let qHit = 0;
      let coreHit = 0;
      let customTitleHit = 0;
      if (qTokens.size > 0) {
        const extraNotes = m ? extractExtraNotesSection(n.content)?.slice(0, 400) || '' : '';
        const slugOnly = n.path.split('/').pop() || n.path;
        const coreRawText = m ? `${m.title} ${m.detail} ${m.subject || ''}` : `${n.title} ${n.content.slice(0, 1200)}`;
        const rawCaseText = m ? `${coreRawText} ${extraNotes}` : coreRawText;
        const coreSearchable = `${coreRawText} ${slugOnly}`;
        const coreTokens = buildStemmedTokens(coreSearchable, false);
        const extraTokens = extraNotes ? buildStemmedTokens(extraNotes, false) : null;
        const customTitleTokens = !m ? buildStemmedTokens(`${n.title} ${slugOnly}`, false) : null;
        const isPersonCard = m?.category === 'person';
        const personNameTokens = isPersonCard
          ? buildStemmedTokens(`${m.title} ${m.subject || ''}`, false)
          : null;
        for (const t of qTokens) {
          const inCore = coreTokens.has(t);
          const inExtra = Boolean(extraTokens?.has(t));
          if (!inCore && !inExtra) continue;
          if (isFalseAmbiguousEntityMatch(t, rawCaseText, Boolean(isPersonCard && personNameTokens?.has(t)))) {
            continue;
          }
          qHit += 12;
          if (inCore) coreHit += 12;
          if (customTitleTokens?.has(t)) customTitleHit += 12;
        }
      }
      if (m && qLower.trim()) {
        const aliases = extractEntityAliases(m.subject, m.title, m.category);
        if (aliases.some((alias) => matchesEntityAliasInQuery(alias, queryText || ''))) {
          qHit += 18;
          coreHit += 18;
        }
      }
      if (m && qHit > 0 && coreHit === 0) {
        extraNotesOnlyMatches.add(key);
      }
      if (!m && qHit > 0 && customTitleHit === 0) {
        bodyOnlyCustomMatches.add(key);
      }
      queryScore.set(key, qHit);
    });

    // Bidirectional adjacency excluding MEMORY.md & system docs
    const neighborsOf = (n: BrainNoteSummary): BrainNoteSummary[] => {
      const seen = new Set<string>();
      const res: BrainNoteSummary[] = [];
      for (const p of [...n.links, ...n.backlinks]) {
        const key = p.toLowerCase();
        if (seen.has(key)) continue;
        const target = byPath.get(key);
        if (target && target.path !== n.path) {
          seen.add(key);
          res.push(target);
        }
      }
      return res;
    };

    const hop1Boost = new Map<string, number>();
    const hop2Boost = new Map<string, number>();

    // Hop 1 propagation (0.55x of direct query activation)
    for (const src of candidates) {
      const srcQ = queryScore.get(src.path.toLowerCase()) || 0;
      if (srcQ <= 0) continue;
      for (const nb of neighborsOf(src)) {
        const nbKey = nb.path.toLowerCase();
        const boost = srcQ * 0.55;
        if (boost > (hop1Boost.get(nbKey) || 0)) {
          hop1Boost.set(nbKey, boost);
        }
      }
    }

    // Hop 2 propagation (0.45x of Hop 1 ≈ 0.25x of direct query activation)
    for (const mid of candidates) {
      const midKey = mid.path.toLowerCase();
      const midH1 = hop1Boost.get(midKey) || 0;
      if (midH1 <= 0) continue;
      for (const nb of neighborsOf(mid)) {
        const nbKey = nb.path.toLowerCase();
        if ((queryScore.get(nbKey) || 0) > 0) continue; // already a direct seed
        const boost = midH1 * 0.45;
        if (boost > (hop2Boost.get(nbKey) || 0)) {
          hop2Boost.set(nbKey, boost);
        }
      }
    }

    const ranked = candidates
      .map((n) => {
        const key = n.path.toLowerCase();
        const direct = queryScore.get(key) || 0;
        const spread = requireMatch ? 0 : Math.max(hop1Boost.get(key) || 0, hop2Boost.get(key) || 0);
        const total = (baseScore.get(key) || 0) + direct + spread;
        const viaGraph = direct === 0 && spread > 0;
        return { n, direct, spread, total, viaGraph };
      })
      .filter((item) => !requireMatch || item.direct > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, maxNotes);

    const outLines: string[] = [];

    const filterBlobLinesForRequireMatch = (rawBlob: string, maxChars: number, humanize = false): string => {
      const safeFull = humanize ? humanizeWikilinksForCard(applyRedact(rawBlob)) : applyRedact(rawBlob);
      // Always split every line into sentences so multi-sentence paragraphs under a markdown heading
      // NEVER leak an unrelated second sentence (e.g. Vanguard 401k) alongside a matching flight sentence!
      const segments = safeFull
        .split(/\r?\n+/)
        .flatMap((line) => line.split(/(?<=[.!?])\s+/))
        .map((s) => s.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      const matched = segments.filter((seg) => {
        const segTokens = buildStemmedTokens(seg, false);
        return Array.from(qTokens).some(
          (t) => segTokens.has(t) && !isFalseAmbiguousEntityMatch(t, seg, false)
        );
      });
      return matched.join(' · ').slice(0, maxChars);
    };

    if (savedUserMd) {
      if (!requireMatch) {
        const compactUser = applyRedact(savedUserMd).replace(/\s+/g, ' ').trim().slice(0, 600);
        outLines.push(`- [[USER.md]] [profile]: ${compactUser}`);
      } else if (qTokens.size > 0) {
        const matchedUser = filterBlobLinesForRequireMatch(savedUserMd, 600);
        if (matchedUser) {
          outLines.push(`- [[USER.md]] [profile]: ${matchedUser}`);
        }
      }
    }
    if (hubScratchpad) {
      if (!requireMatch) {
        const compactHub = applyRedact(hubScratchpad).replace(/\s+/g, ' ').trim().slice(0, 400);
        outLines.push(`- [[MEMORY.md]] [personal notes]: ${compactHub}`);
      } else if (qTokens.size > 0) {
        const matchedHub = filterBlobLinesForRequireMatch(hubScratchpad, 400);
        if (matchedHub) {
          outLines.push(`- [[MEMORY.md]] [personal notes]: ${matchedHub}`);
        }
      }
    }

    for (const { n, viaGraph } of ranked) {
      const m = n.memoryId ? memById.get(n.memoryId) : undefined;
      const connected = Array.from(
        new Set([...n.links, ...n.backlinks].filter((p) => byPath.has(p.toLowerCase())))
      ).slice(0, 4);
      const linkBit =
        !requireMatch && connected.length ? ` -> ${connected.map((p) => `[[${p}]]`).join(', ')}` : '';
      const graphTag = viaGraph ? ' [linked]' : '';

      if (m) {
        const statusBit =
          m.category === 'task' || m.category === 'goal'
            ? m.status === 'done'
              ? ' [DONE]'
              : ' [ACTIVE]'
            : '';
        const subjBit =
          m.subject && m.subject.toLowerCase() !== 'self' ? ` (about: ${applyRedact(m.subject)})` : '';
        const dateBit = m.relevantDate ? ` [Date: ${formatRelevantDateHuman(m.relevantDate)}]` : '';
        const missingBit = m.needsDetail ? ` [Still missing: ${applyRedact(m.needsDetail)}]` : '';
        const rawExtra = extractExtraNotesSection(n.content);
        const cleanedExtra = rawExtra
          ? requireMatch
            ? filterBlobLinesForRequireMatch(rawExtra, 240, true)
            : humanizeWikilinksForCard(applyRedact(rawExtra)).replace(/\s+/g, ' ').trim().slice(0, 240)
          : '';
        if (requireMatch && extraNotesOnlyMatches.has(n.path.toLowerCase())) {
          if (cleanedExtra) {
            outLines.push(`- [note]${graphTag} ${cleanedExtra}`);
          }
          continue;
        }
        const extraBit = cleanedExtra ? ` | Notes: ${cleanedExtra}` : '';
        outLines.push(
          `- [[${n.path}]] [${m.category}]${statusBit}${graphTag}${subjBit} ${applyRedact(m.title)}${m.detail ? `: ${applyRedact(m.detail)}` : ''}${extraBit}${dateBit}${missingBit}${linkBit}`
        );
      } else {
        const safeContent = applyRedact(n.content);
        const safeTitle = extractTitleFromMarkdown(safeContent, n.path);
        const snippet = requireMatch
          ? filterBlobLinesForRequireMatch(n.content, 320, true)
          : extractSummaryFromMarkdown(safeContent).slice(0, 320);
        if (requireMatch) {
          if (!snippet && bodyOnlyCustomMatches.has(n.path.toLowerCase())) continue;
          if (bodyOnlyCustomMatches.has(n.path.toLowerCase())) {
            outLines.push(`- [note]${graphTag} ${snippet}`);
            continue;
          }
          if (!snippet) continue;
        }
        outLines.push(
          `- [[${n.path}]] [note]${graphTag} ${safeTitle}${snippet ? `: ${snippet}` : ''}${linkBit}`
        );
      }
    }

    return (
      outLines.join('\n') ||
      (requireMatch ? '(no directly related personal notes)' : '(no saved personal memories yet)')
    );
  }

  /**
   * Creates or updates a user `.md` note inside the encrypted brain (with strict path validation,
   * read-only system doc protection, secret scanning, and two-way sync to EncryptedMemoryStore).
   */
  saveUserNote(
    rawPath: string,
    rawContent: string,
    opts?: { createOnly?: boolean }
  ): { note: BrainNoteSummary; brain: BrainSnapshot } {
    const safePath = sanitizeBrainNotePath(rawPath);
    if (!safePath) {
      throw new Error('Invalid note path. Use lowercase letters, numbers, hyphens, and end with .md (for example: topics/japan-trip.md).');
    }
    if (isSystemReadOnlyBrainPath(safePath)) {
      throw new Error(`${safePath} is a built-in Haven system guide and cannot be edited.`);
    }
    const topFolder = safePath.includes('/') ? safePath.slice(0, safePath.indexOf('/')) : '';
    if (RESERVED_VIRTUAL_FOLDERS.has(topFolder)) {
      throw new Error(`The "${topFolder}/" folder is reserved. Use folders like topics/ or projects/ instead.`);
    }
    if (typeof rawContent !== 'string') {
      throw new Error('Note content must be text.');
    }
    const content = rawContent.trim();
    if (!content && safePath !== 'MEMORY.md') {
      throw new Error('Note content cannot be empty.');
    }
    if (content.length > MAX_NOTE_CHARS) {
      throw new Error(`Note is too long (maximum ${MAX_NOTE_CHARS.toLocaleString()} characters).`);
    }
    if (content && isUnsafeSecretMemory(safePath, content)) {
      throw new Error('Sensitive secrets (passwords, card numbers, SSNs, or API keys) cannot be saved in Brain notes.');
    }

    const matchingMemory = safePath !== 'MEMORY.md' && safePath !== 'USER.md'
      ? this.memory.getBySlug(safePath)
      : undefined;

    if (opts?.createOnly) {
      const exists =
        safePath === 'MEMORY.md' ||
        safePath === 'USER.md' ||
        Boolean(matchingMemory) ||
        Boolean(this.data.userNotes[safePath]);
      if (exists) {
        throw new Error(`A note at ${safePath} already exists. Open it from the sidebar to edit it.`);
      }
    }

    const nowIso = new Date().toISOString();

    // Case 1: MEMORY.md — preserve the live auto-generated index and save ONLY the user's Personal Scratchpad
    if (safePath === 'MEMORY.md') {
      const idx = content.search(/^##\s+Personal Scratchpad\s*$/im);
      let hubNotes: string;
      if (idx >= 0) {
        hubNotes = content.slice(idx).replace(/^##\s+Personal Scratchpad\s*$/im, '').trim();
      } else if (/^#\s+Memory Index\b/i.test(content)) {
        throw new Error(
          'Keep the "## Personal Scratchpad" heading when editing MEMORY.md (the Memory Index above updates automatically from your cards).'
        );
      } else {
        hubNotes = content;
      }
      if (!hubNotes || LEGACY_SCRATCHPAD_PLACEHOLDERS.has(hubNotes)) {
        delete this.data.memoryHubNotes;
      } else {
        this.data.memoryHubNotes = hubNotes;
      }
      this.cachedSnapshot = null;
      this.persist();
      const brain = this.getSnapshot();
      for (const fn of this.listeners) fn(brain);
      const note = brain.notes.find((n) => n.path === 'MEMORY.md')!;
      return { note, brain };
    }

    // Case 2: Memory-backed .md note — two-way sync title, detail (stopping before ## Notes), and links back to EncryptedMemoryStore
    if (matchingMemory) {
      const parsedTitle = extractTitleFromMarkdown(content, safePath);
      const parsedDetail = extractSummaryFromMarkdown(content, { stopAtNotesHeading: true });
      const parsedLinks = extractWikilinks(content, safePath).filter(
        (l) => !SYSTEM_DOCS_SET.has(l) && l !== 'MEMORY.md'
      );

      let updatedMem: MemoryItem | null = null;
      this.suppressMemorySync = true;
      try {
        updatedMem = this.memory.update(matchingMemory.id, {
          title: parsedTitle,
          detail: parsedDetail,
          links: parsedLinks.length ? parsedLinks : null,
          source: 'manual',
        });
      } finally {
        this.suppressMemorySync = false;
      }

      const syncedTime = updatedMem?.updatedAt || nowIso;
      this.data.memoryOverrides[matchingMemory.id] = {
        content: content + '\n',
        updatedAt: syncedTime,
        ...(updatedMem ? { syncedFingerprint: memorySyncFingerprint(updatedMem) } : {}),
      };
      this.cachedSnapshot = null;
      this.persist();
      const brain = this.getSnapshot();
      for (const fn of this.listeners) fn(brain);
      const note = brain.notes.find((n) => n.path.toLowerCase() === safePath.toLowerCase())!;
      return { note, brain };
    }

    // Case 3: Custom .md note (including USER.md)
    const isNewCustom = !this.data.userNotes[safePath];
    if (isNewCustom && Object.keys(this.data.userNotes).length >= MAX_CUSTOM_NOTES) {
      throw new Error(`Maximum of ${MAX_CUSTOM_NOTES} custom brain notes reached.`);
    }
    this.data.userNotes[safePath] = {
      content: content + '\n',
      updatedAt: nowIso,
    };
    this.cachedSnapshot = null;
    this.persist();
    const brain = this.getSnapshot();
    for (const fn of this.listeners) fn(brain);
    const note = brain.notes.find((n) => n.path.toLowerCase() === safePath.toLowerCase())!;
    return { note, brain };
  }

  deleteUserNote(rawPath: string): { deleted: boolean; brain: BrainSnapshot } {
    const safePath = sanitizeBrainNotePath(rawPath);
    if (!safePath) {
      throw new Error('Invalid note path.');
    }
    if (isSystemReadOnlyBrainPath(safePath) || safePath === 'MEMORY.md') {
      throw new Error(`${safePath} cannot be deleted.`);
    }

    // If it's a memory-backed note, delete from EncryptedMemoryStore + remove any override
    const matchingMemory = this.memory.getBySlug(safePath);
    if (matchingMemory) {
      this.suppressMemorySync = true;
      let deleted = false;
      try {
        deleted = this.memory.delete(matchingMemory.id);
      } finally {
        this.suppressMemorySync = false;
      }
      let brainDirty = false;
      if (this.data.memoryOverrides[matchingMemory.id]) {
        delete this.data.memoryOverrides[matchingMemory.id];
        brainDirty = true;
      }
      if (this.data.userNotes[safePath]) {
        delete this.data.userNotes[safePath];
        brainDirty = true;
      }
      if (brainDirty) this.persist();
      this.cachedSnapshot = null;
      const brain = this.getSnapshot();
      if (deleted) {
        for (const fn of this.listeners) fn(brain);
      }
      return { deleted, brain };
    }

    // Custom note (including resetting USER.md back to empty template)
    if (this.data.userNotes[safePath]) {
      delete this.data.userNotes[safePath];
      this.cachedSnapshot = null;
      this.persist();
      const brain = this.getSnapshot();
      for (const fn of this.listeners) fn(brain);
      return { deleted: true, brain };
    }

    return { deleted: false, brain: this.getSnapshot() };
  }

  getCustomRules(section?: GuideSection): CustomBehaviorRule[] {
    const all = this.data.customRules || [];
    const filtered = section ? all.filter((r) => r.section === section) : all;
    return filtered.map((r) => ({ ...r }));
  }

  getCustomRulesSignature(): string {
    const all = this.data.customRules || [];
    if (!all.length) return '';
    return crypto
      .createHash('sha256')
      .update(all.map((r) => `${r.id}:${r.section}:${r.text}`).join('|'))
      .digest('hex')
      .slice(0, 12);
  }

  toEditableCustomRulesCatalog(): string {
    const all = this.data.customRules || [];
    if (!all.length) return '(none yet)';
    return all.map((r) => `- id=${r.id} | section=${r.section} | ${r.text}`).join('\n');
  }

  formatCustomRulesForPrompt(
    sections: GuideSection[],
    redactFn?: (val: string) => string
  ): string {
    const all = this.data.customRules || [];
    if (!all.length) return '';
    const allowed = new Set(sections);
    const matching = all.filter((r) => allowed.has(r.section));
    if (!matching.length) return '';
    const sectionLabel: Record<GuideSection, string> = {
      soul: 'Voice & Style',
      proactive: 'Alerts & Check-Ins',
      reflection: 'Double-Checking',
    };
    const lines = matching
      .map((r) => {
        const safe = redactFn ? scrubGuideFenceTags(redactFn(r.text)) : scrubGuideFenceTags(r.text);
        if (!safe || isUnsafeGuideRule(safe)) return '';
        return `- [${sectionLabel[r.section]}] ${safe}`;
      })
      .filter(Boolean);
    if (!lines.length) return '';
    return `<user_custom_preferences>\n${lines.join('\n')}\n</user_custom_preferences>`;
  }

  addCustomRule(input: {
    section: GuideSection;
    text: string;
    source?: 'chat' | 'manual';
  }): { rule: CustomBehaviorRule; brain: BrainSnapshot } {
    const sec = sanitizeGuideSection(input.section);
    if (!sec) {
      throw new Error('Choose Voice & Style, Alerts, or Double-Checking.');
    }
    const rawClean = scrubGuideFenceTags(input.text);
    if (!rawClean || rawClean.length < 3) {
      throw new Error('Write a short preference first.');
    }
    if (isUnsafeGuideRule(rawClean)) {
      throw new Error(
        'That preference conflicts with Haven’s built-in privacy or safety protections (like keeping passwords locked and asking Yes/No before payments, emails, or bulk deletes).'
      );
    }
    const clean = rawClean.slice(0, MAX_CUSTOM_RULE_CHARS).trim();
    if (isUnsafeGuideRule(clean)) {
      throw new Error('That preference conflicts with Haven’s built-in privacy or safety protections.');
    }

    const list = this.data.customRules ? [...this.data.customRules] : [];
    const normIncoming = clean.toLowerCase();
    const incomingTokens = normalizeTokens(clean);
    const nowIso = new Date().toISOString();

    const existingIdx = list.findIndex((r) => {
      if (r.section !== sec) return false;
      if (r.text.toLowerCase() === normIncoming) return true;
      if (incomingTokens.size >= 3) {
        const existingTokens = normalizeTokens(r.text);
        if (existingTokens.size >= 3) {
          let shared = 0;
          for (const t of incomingTokens) {
            if (existingTokens.has(t)) shared++;
          }
          const union = incomingTokens.size + existingTokens.size - shared;
          if (union > 0 && shared / union >= 0.78) return true;
        }
      }
      return false;
    });

    let rule: CustomBehaviorRule;
    if (existingIdx >= 0) {
      rule = {
        ...list[existingIdx],
        text: clean,
        source: input.source || list[existingIdx].source,
        updatedAt: nowIso,
      };
      list[existingIdx] = rule;
    } else {
      if (list.length >= MAX_CUSTOM_RULES) {
        throw new Error(`You can save up to ${MAX_CUSTOM_RULES} custom preferences — remove an older one first.`);
      }
      rule = {
        id: `rule-${uuid().slice(0, 8)}`,
        section: sec,
        text: clean,
        source: input.source || 'chat',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      list.unshift(rule);
    }

    this.data.customRules = list;
    this.cachedSnapshot = null;
    this.persist();
    const brain = this.getSnapshot();
    for (const fn of this.listeners) fn(brain);
    return { rule: { ...rule }, brain };
  }

  updateCustomRule(
    id: string,
    patch: { section?: GuideSection; text?: string }
  ): { rule: CustomBehaviorRule | null; brain: BrainSnapshot } {
    const list = this.data.customRules ? [...this.data.customRules] : [];
    const idx = list.findIndex((r) => r.id === id);
    if (idx < 0) return { rule: null, brain: this.getSnapshot() };
    const existing = list[idx];
    const nextSection = patch.section !== undefined ? sanitizeGuideSection(patch.section) || existing.section : existing.section;
    let nextText = existing.text;
    if (patch.text !== undefined) {
      const rawClean = scrubGuideFenceTags(patch.text);
      if (!rawClean || rawClean.length < 3) {
        throw new Error('Preference text cannot be empty.');
      }
      if (isUnsafeGuideRule(rawClean)) {
        throw new Error('That preference conflicts with Haven’s built-in privacy or safety protections.');
      }
      nextText = rawClean.slice(0, MAX_CUSTOM_RULE_CHARS).trim();
      if (isUnsafeGuideRule(nextText)) {
        throw new Error('That preference conflicts with Haven’s built-in privacy or safety protections.');
      }
    }
    const updated: CustomBehaviorRule = {
      ...existing,
      section: nextSection,
      text: nextText,
      updatedAt: new Date().toISOString(),
    };
    list[idx] = updated;
    this.data.customRules = list;
    this.cachedSnapshot = null;
    this.persist();
    const brain = this.getSnapshot();
    for (const fn of this.listeners) fn(brain);
    return { rule: { ...updated }, brain };
  }

  deleteCustomRule(id: string): { deleted: boolean; brain: BrainSnapshot } {
    const list = this.data.customRules || [];
    const next = list.filter((r) => r.id !== id);
    if (next.length === list.length) {
      return { deleted: false, brain: this.getSnapshot() };
    }
    if (next.length > 0) this.data.customRules = next;
    else delete this.data.customRules;
    this.cachedSnapshot = null;
    this.persist();
    const brain = this.getSnapshot();
    for (const fn of this.listeners) fn(brain);
    return { deleted: true, brain };
  }

  resetCustomRules(section: GuideSection | 'all' = 'all'): { removed: number; brain: BrainSnapshot } {
    const list = this.data.customRules || [];
    if (!list.length) return { removed: 0, brain: this.getSnapshot() };
    const next = section === 'all' ? [] : list.filter((r) => r.section !== section);
    const removed = list.length - next.length;
    if (removed === 0) return { removed: 0, brain: this.getSnapshot() };
    if (next.length > 0) this.data.customRules = next;
    else delete this.data.customRules;
    this.cachedSnapshot = null;
    this.persist();
    const brain = this.getSnapshot();
    for (const fn of this.listeners) fn(brain);
    return { removed, brain };
  }
}
