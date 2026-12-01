import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import { getZonedParts, sanitizeTimeZone } from './timeUtils.js';

export type MemoryCategory = 'person' | 'preference' | 'plan' | 'goal' | 'idea' | 'lesson';

export interface MemoryItem {
  id: string;
  category: MemoryCategory;
  title: string;
  detail: string;
  subject?: string;
  relevantDate?: string; // 'MM-DD' for annual recurring dates (birthdays/anniversaries) or 'YYYY-MM-DD' for one-off dates
  source: 'learned' | 'manual';
  createdAt: string;
  updatedAt: string;
}

const VALID_CATEGORIES = new Set<MemoryCategory>([
  'person',
  'preference',
  'plan',
  'goal',
  'idea',
  'lesson',
]);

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
 * from ever being stored in conversational memory (across title, detail, AND subject).
 */
export function isUnsafeSecretMemory(title: string, detail: string, subject = ''): boolean {
  const blob = `${title} ${detail} ${subject}`;
  if (/\[SEALED::[^\]]+\]/i.test(blob)) return true;
  if (/\[REDACTED_[A-Z_]+\]/i.test(blob)) return true;
  if (/\b\d{3}-\d{2}-\d{4}\b/.test(blob)) return true; // SSN
  if (/\b(?:\d[ -]*?){13,19}\b/.test(blob)) return true; // payment card / long account number
  if (/\b(?:sk-[a-zA-Z0-9]{16,}|gsk_[a-zA-Z0-9]{16,}|ghp_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})\b/.test(blob)) {
    return true;
  }
  if (/\b(password|passcode|pin(?:\s+code)?|cvv|security code|social security|routing number|api[_ -]?key|secret[_ -]?key)\s*(?:is|:|=)/i.test(blob)) {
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

function normalizeTokens(text: string): Set<string> {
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

function formatRelevantDateHuman(relevantDate: string): string {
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

export class EncryptedMemoryStore {
  private readonly memoryFile: string;
  private items: MemoryItem[] = [];
  private listeners = new Set<(items: MemoryItem[]) => void>();

  constructor(dataDir: string = process.cwd()) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.memoryFile = path.resolve(dataDir, '.haven-memory.enc');
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.memoryFile)) {
        const loaded = decryptJson<MemoryItem[]>(fs.readFileSync(this.memoryFile, 'utf8'));
        const list = Array.isArray(loaded) ? loaded : [];
        const cleaned = list
          .filter((m) => m && typeof m.title === 'string' && m.title.trim() && !isLegacyStarterRuleMemory(m))
          .map((m) => {
            const relDate = sanitizeRelevantDate(m.relevantDate);
            const subj = typeof m.subject === 'string' && m.subject.trim() ? m.subject.trim().slice(0, 60) : undefined;
            return {
              id: typeof m.id === 'string' && m.id ? m.id : `mem-${uuid().slice(0, 8)}`,
              category: sanitizeMemoryCategory(m.category),
              title: m.title.trim().slice(0, 120),
              detail: typeof m.detail === 'string' ? m.detail.trim().slice(0, 400) : '',
              ...(subj ? { subject: subj } : {}),
              ...(relDate ? { relevantDate: relDate } : {}),
              source: (m.source === 'learned' ? 'learned' : 'manual') as 'learned' | 'manual',
              createdAt: typeof m.createdAt === 'string' && m.createdAt ? m.createdAt : new Date().toISOString(),
              updatedAt: typeof m.updatedAt === 'string' && m.updatedAt ? m.updatedAt : new Date().toISOString(),
            };
          });
        this.items = cleaned;
        if (cleaned.length !== list.length) {
          this.persist();
        }
        return;
      }
    } catch {
      // Fresh empty memory store — never pre-populate fake system rules!
    }
    this.items = [];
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
    return this.items.map((m) => ({ ...m }));
  }

  getById(id: string): MemoryItem | undefined {
    const found = this.items.find((m) => m.id === id);
    return found ? { ...found } : undefined;
  }

  reloadFromDisk(): MemoryItem[] {
    this.load();
    this.emit();
    return this.list();
  }

  add(input: {
    category: MemoryCategory;
    title: string;
    detail: string;
    subject?: string;
    relevantDate?: string;
    source?: 'learned' | 'manual';
  }): MemoryItem {
    const cleanTitle = input.title.trim().slice(0, 120);
    const cleanDetail = (input.detail || '').trim().slice(0, 400);
    const cleanCat = sanitizeMemoryCategory(input.category);
    const cleanSubject = typeof input.subject === 'string' && input.subject.trim()
      ? input.subject.trim().slice(0, 60)
      : undefined;
    const cleanDate = sanitizeRelevantDate(input.relevantDate);

    if (isUnsafeSecretMemory(cleanTitle, cleanDetail, cleanSubject || '')) {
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
      if (isUnsafeSecretMemory(mergedTitle, mergedDetail, mergedSubject || '')) {
        throw new Error('Sensitive secrets cannot be saved in personal memory.');
      }
      existing.category = cleanCat;
      existing.title = mergedTitle;
      existing.detail = mergedDetail;
      if (cleanSubject !== undefined) existing.subject = cleanSubject;
      if (cleanDate !== undefined) existing.relevantDate = cleanDate;
      existing.updatedAt = new Date().toISOString();
      this.persist();
      this.emit();
      return { ...existing };
    }

    const item: MemoryItem = {
      id: `mem-${uuid().slice(0, 8)}`,
      category: cleanCat,
      title: cleanTitle,
      detail: cleanDetail,
      ...(cleanSubject ? { subject: cleanSubject } : {}),
      ...(cleanDate ? { relevantDate: cleanDate } : {}),
      source: input.source || 'manual',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.items.unshift(item);
    // Keep personal memory clean and bounded (120 items) — evict oldest learned notes before manual entries!
    while (this.items.length > 120) {
      let evictIdx = -1;
      for (let i = this.items.length - 1; i >= 0; i--) {
        if (this.items[i].source === 'learned') {
          evictIdx = i;
          break;
        }
      }
      if (evictIdx >= 0) this.items.splice(evictIdx, 1);
      else this.items.pop();
    }
    this.persist();
    this.emit();
    return { ...item };
  }

  update(
    id: string,
    patch: {
      category?: MemoryCategory;
      title?: string;
      detail?: string;
      subject?: string | null;
      relevantDate?: string | null;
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

    if (isUnsafeSecretMemory(nextTitle, nextDetail, nextSubject || '')) {
      throw new Error('Sensitive secrets cannot be saved in personal memory.');
    }

    if (patch.category !== undefined) {
      existing.category = sanitizeMemoryCategory(patch.category);
    }
    existing.title = nextTitle;
    existing.detail = nextDetail;
    if (nextSubject) existing.subject = nextSubject;
    else delete existing.subject;

    if (patch.relevantDate === null || patch.relevantDate === '') {
      delete existing.relevantDate;
    } else if (typeof patch.relevantDate === 'string') {
      // Only overwrite an existing valid relevantDate if the incoming non-empty date parses cleanly
      const cleanDate = sanitizeRelevantDate(patch.relevantDate);
      if (cleanDate) existing.relevantDate = cleanDate;
    }
    existing.updatedAt = new Date().toISOString();
    this.persist();
    this.emit();
    return { ...existing };
  }

  delete(id: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((m) => m.id !== id);
    if (this.items.length !== before) {
      this.persist();
      this.emit();
      return true;
    }
    return false;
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
        matches.push({ item: { ...item }, daysUntil, targetDateIso, targetDateLabel });
      }
    }

    return matches.sort((a, b) => a.daysUntil - b.daysUntil);
  }

  /**
   * Relevance-ranked personal memory context for LLM prompts.
   * Prioritizes people, preferences, personal lessons, and memories relevant to the current message.
   */
  toPromptContext(queryText?: string): string {
    if (!this.items.length) return '(no saved personal memories yet)';

    const qTokens = queryText ? normalizeTokens(queryText) : new Set<string>();
    const scored = this.items.map((m, idx) => {
      let score = 0;
      if (m.category === 'person' || m.category === 'preference' || m.category === 'lesson') score += 6;
      if (m.relevantDate) score += 4;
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
      .slice(0, 28)
      .map(({ m }) => {
        const subjBit =
          m.subject && m.subject.toLowerCase() !== 'self' ? ` (about: ${m.subject})` : '';
        const dateBit = m.relevantDate ? ` [Date: ${formatRelevantDateHuman(m.relevantDate)}]` : '';
        return `- [${m.category}]${subjBit} ${m.title}${m.detail ? `: ${m.detail}` : ''}${dateBit}`;
      });

    return selected.join('\n');
  }

  /**
   * Compact ID-tagged catalog passed to the conversational memory manager so Haven can
   * accurately update or forget existing memories instead of creating duplicates.
   */
  toEditableCatalog(): string {
    if (!this.items.length) return '(none saved yet)';
    return this.items
      .slice(0, 45)
      .map((m) => {
        const subj = m.subject ? ` | subject=${m.subject}` : '';
        const dt = m.relevantDate ? ` | date=${m.relevantDate}` : '';
        return `- id=${m.id} [${m.category}${subj}${dt}] ${m.title}${m.detail ? ` — ${m.detail}` : ''}`;
      })
      .join('\n');
  }
}
