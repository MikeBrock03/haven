import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import { getZonedParts, sanitizeTimeZone } from './timeUtils.js';

export type MemoryCategory = 'task' | 'goal' | 'person' | 'preference' | 'plan' | 'idea' | 'lesson';

export type MemoryStatus = 'active' | 'done';

export interface MemoryItem {
  id: string;
  category: MemoryCategory;
  title: string;
  detail: string;
  subject?: string;
  relevantDate?: string; // 'MM-DD' for annual recurring dates (birthdays/anniversaries) or 'YYYY-MM-DD' for one-off dates
  status?: MemoryStatus; // for 'task' and 'goal' items ('active' | 'done')
  followUpAt?: string; // ISO-8601 timestamp when Haven should proactively check in on an active task/goal
  lastFollowedUpAt?: string; // ISO-8601 timestamp of last proactive check-in (prevents nagging)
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

export function sanitizeMemoryCategory(raw: unknown): MemoryCategory {
  if (typeof raw === 'string' && VALID_CATEGORIES.has(raw as MemoryCategory)) {
    return raw as MemoryCategory;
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

/**
 * Prevents raw secrets (passwords, card numbers, SSNs, redaction placeholders, or tokens)
 * from ever being stored in conversational memory (across title, detail, subject, AND needsDetail).
 */
export function isUnsafeSecretMemory(
  title: string,
  detail: string,
  subject = '',
  needsDetail = ''
): boolean {
  const blob = `${title} ${detail} ${subject} ${needsDetail}`;
  if (/\[SEALED::[^\]]+\]/i.test(blob)) return true;
  if (/\[REDACTED_[A-Z_]+\]/i.test(blob)) return true;
  if (/(?:^|[^0-9])\d{3}[-.\s]\d{2}[-.\s]\d{4}(?=$|[^0-9])/.test(blob)) return true; // SSN (dashed, dotted, or spaced)
  if (/(?:^|[^0-9])\d(?:[ -]?\d){12,18}(?=$|[^0-9])/.test(blob)) return true; // payment card / long account number
  if (
    /(?:^|[^a-zA-Z0-9])(?:sk-(?:proj-|ant-)?[a-zA-Z0-9_-]{16,}|gsk_[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})(?=$|[^a-zA-Z0-9])/i.test(
      blob
    )
  ) {
    return true;
  }
  if (
    /(?:^|[^a-zA-Z0-9])(password|passcode|pin(?:\s+code)?|cvv|security code|social security|ssn|routing number|api[_ -]?key|secret[_ -]?key)[*_`"'\]\s]*(?:is(?=$|[^a-zA-Z0-9])|:|=)/i.test(
      blob
    )
  ) {
    return true;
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
          .filter((m) => m && typeof m.title === 'string' && m.title.trim() && !isLegacyStarterRuleMemory(m))
          .map((m) => {
            const category = sanitizeMemoryCategory(m.category);
            const isTaskOrGoal = category === 'task' || category === 'goal';
            const relDate = sanitizeRelevantDate(m.relevantDate);
            const subj = typeof m.subject === 'string' && m.subject.trim() ? m.subject.trim().slice(0, 60) : undefined;
            const followUpAt = isTaskOrGoal ? sanitizeIsoTimestamp(m.followUpAt) : undefined;
            const lastFollowedUpAt = isTaskOrGoal ? sanitizeIsoTimestamp(m.lastFollowedUpAt) : undefined;
            const needsDetail =
              typeof m.needsDetail === 'string' && m.needsDetail.trim()
                ? m.needsDetail.trim().slice(0, 160)
                : undefined;
            const status: MemoryStatus | undefined = isTaskOrGoal
              ? m.status === 'done'
                ? 'done'
                : 'active'
              : undefined;
            const cleanTitle = m.title.trim().slice(0, 120);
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
              detail: typeof m.detail === 'string' ? m.detail.trim().slice(0, 400) : '',
              ...(subj ? { subject: subj } : {}),
              ...(relDate ? { relevantDate: relDate } : {}),
              ...(status ? { status } : {}),
              ...(followUpAt ? { followUpAt } : {}),
              ...(lastFollowedUpAt ? { lastFollowedUpAt } : {}),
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
    const cleanTitle = (input.title || '').trim().slice(0, 120);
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
    subject?: string;
    relevantDate?: string;
    status?: MemoryStatus;
    followUpAt?: string;
    needsDetail?: string;
    links?: string[];
    source?: 'learned' | 'manual';
  }): MemoryItem {
    const cleanTitle = input.title.trim().slice(0, 120);
    const cleanDetail = (input.detail || '').trim().slice(0, 400);
    const cleanCat = sanitizeMemoryCategory(input.category);
    const isTaskOrGoal = cleanCat === 'task' || cleanCat === 'goal';
    const cleanSubject = typeof input.subject === 'string' && input.subject.trim()
      ? input.subject.trim().slice(0, 60)
      : undefined;
    const cleanDate = sanitizeRelevantDate(input.relevantDate);
    const cleanFollowUp = isTaskOrGoal ? sanitizeIsoTimestamp(input.followUpAt) : undefined;
    const cleanNeedsDetail =
      typeof input.needsDetail === 'string' && input.needsDetail.trim()
        ? input.needsDetail.trim().slice(0, 160)
        : undefined;
    const cleanStatus: MemoryStatus | undefined = isTaskOrGoal
      ? input.status === 'done'
        ? 'done'
        : 'active'
      : undefined;
    const rawLinksText = Array.isArray(input.links) ? input.links.join(' ') : '';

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
      } else {
        delete existing.status;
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
      subject?: string | null;
      relevantDate?: string | null;
      status?: MemoryStatus | null;
      followUpAt?: string | null;
      needsDetail?: string | null;
      links?: string[] | null;
    }
  ): MemoryItem | null {
    const existing = this.items.find((m) => m.id === id);
    if (!existing) return null;

    const nextTitle =
      typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim().slice(0, 120) : existing.title;
    const nextDetail =
      typeof patch.detail === 'string' ? patch.detail.trim().slice(0, 400) : existing.detail;
    const nextSubject =
      patch.subject === null
        ? undefined
        : typeof patch.subject === 'string'
          ? patch.subject.trim().slice(0, 60) || undefined
          : existing.subject;
    const nextNeedsDetail =
      patch.needsDetail === null || patch.needsDetail === ''
        ? undefined
        : typeof patch.needsDetail === 'string'
          ? patch.needsDetail.trim().slice(0, 160) || undefined
          : existing.needsDetail;
    const rawLinksText = Array.isArray(patch.links) ? patch.links.join(' ') : '';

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
      // Never leave orphaned 'done' status or followUpAt when switching away from task/goal!
      delete existing.status;
      delete existing.followUpAt;
      delete existing.lastFollowedUpAt;
    } else {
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

      if (patch.followUpAt === null || patch.followUpAt === '') {
        delete existing.followUpAt;
      } else if (typeof patch.followUpAt === 'string' && existing.status !== 'done') {
        const cleanFollowUp = sanitizeIsoTimestamp(patch.followUpAt);
        if (cleanFollowUp) existing.followUpAt = cleanFollowUp;
      }
    }

    existing.updatedAt = new Date().toISOString();
    this.persist();
    this.emit();
    return this.cloneItem(existing);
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
}
