import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import {
  addCalendarDays,
  formatCalendarEventWindow,
  getZonedParts,
  sanitizeTimeZone,
  zonedWallClockToDate,
} from './timeUtils.js';

export type ConnectorId =
  | 'calendar'
  | 'gmail'
  | 'plaid'
  | 'reminders'
  | 'contacts'
  | 'drive'
  | 'pharmacy';

export interface ConnectorDefinition {
  id: ConnectorId;
  name: string;
  providerLabel: string;
  shortDesc: string;
  permissionSummary: string;
  accessLevel: string;
  connected: boolean;
  connectedAt: string | null;
  sourceLabel?: string;
  itemCount: number;
}

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  startIso?: string;
  end: string;
  location?: string;
  notes?: string;
  attendees?: Array<{ name?: string; email: string }>;
}

export interface EmailSnippet {
  id: string;
  threadId?: string;
  from: string;
  fromEmail?: string;
  to?: string;
  direction?: 'inbox' | 'sent';
  subject: string;
  receivedAt: string;
  receivedAtIso?: string;
  snippet: string;
  actionable?: boolean;
}

export interface LearnedContact {
  email: string;
  name: string;
  sentCount: number;
  receivedCount: number;
  calendarCount: number;
  lastInteractionAt: string;
  source: 'sent' | 'inbox' | 'calendar' | 'chat';
}

export interface BankAccount {
  id: string;
  name: string;
  officialName?: string;
  institution?: string;
  mask?: string;
  type: string;
  subtype?: string;
  currentBalance: number | null;
  availableBalance: number | null;
  limit?: number | null;
  currency: string;
}

export interface BankTransaction {
  id: string;
  merchant: string;
  amount: string;
  date: string;
  category: string;
  account: string;
  flag?: string;
}

export interface InvestmentHolding {
  id: string;
  ticker?: string;
  name: string;
  type?: string;
  quantity: number;
  price?: number | null;
  value: number;
  costBasis?: number | null;
  account: string;
  institution: string;
  currency: string;
}

export interface ReminderItem {
  id: string;
  title: string;
  due: string;
  dueAt?: string;
  done: boolean;
}

export interface ContactItem {
  id: string;
  name: string;
  relation: string;
  phone?: string;
  email?: string;
  address?: string;
  birthday?: string;
}

export interface DriveFileItem {
  id: string;
  name: string;
  kind: string;
  updatedAt: string;
  summary: string;
}

export interface PrescriptionItem {
  id: string;
  medication: string;
  pharmacy: string;
  refillDue: string;
  refillsLeft: number;
}

export interface ConnectorsSnapshot {
  connectors: ConnectorDefinition[];
  nudgedKeys: string[];
}

interface PersistedConnectorsData {
  enabled: Record<ConnectorId, boolean>;
  connectedAt: Partial<Record<ConnectorId, string>>;
  sourceLabels?: Partial<Record<ConnectorId, string>>;
  calendarIcsUrl?: string;
  nudgedKeys: string[];
  evaluatedEmailIds?: string[];
  lastGoogleBackgroundSyncAt?: string;
  lastIcsBackgroundSyncAt?: string;
  lastPlaidBackgroundSyncAt?: string;
  lastProactiveSentAt?: string;
  events: CalendarEvent[];
  emails: EmailSnippet[];
  sentEmails?: EmailSnippet[];
  learnedContacts?: LearnedContact[];
  accounts: BankAccount[];
  transactions: BankTransaction[];
  holdings?: InvestmentHolding[];
  reminders: ReminderItem[];
  contacts: ContactItem[];
  driveFiles: DriveFileItem[];
  prescriptions: PrescriptionItem[];
}

const SALT = 'haven-local-connectors-salt-v2';

function encryptJson(data: unknown): string {
  return encryptAesGcmJson(data, SALT);
}

function decryptJson<T>(raw: string): T {
  return decryptAesGcmJson<T>(raw, SALT);
}

export const ACTIVE_CONNECTOR_IDS: ConnectorId[] = ['calendar', 'gmail', 'plaid', 'reminders'];

const FAKE_DEMO_IDS = new Set([
  'evt-flight-sfo',
  'evt-dentist',
  'mail-united',
  'mail-sfmta',
  'mail-pge',
  'tx-netflix',
  'tx-gym-1',
  'tx-gym-2',
  'tx-trader',
  'tx-costco',
  'rem-1',
  'rem-2',
  'con-mom',
  'con-sarah',
  'drv-lease',
  'drv-ins',
  'rx-1',
]);

export const CONNECTOR_META: Record<
  ConnectorId,
  Omit<ConnectorDefinition, 'connected' | 'connectedAt' | 'itemCount'>
> = {
  calendar: {
    id: 'calendar',
    name: 'Google Calendar',
    providerLabel: 'Sign in with Google',
    shortDesc: 'Check appointments and add, move, or cancel events for you',
    permissionSummary: 'Haven checks your Google Calendar and adds or removes events right away when you ask.',
    accessLevel: 'Read, add & remove events · Instant updates',
  },
  gmail: {
    id: 'gmail',
    name: 'Gmail',
    providerLabel: 'Sign in with Google',
    shortDesc: 'Read important emails, reply, send messages, or clean up trash',
    permissionSummary: 'Haven reads important emails, cleans up trash right away, and always asks Yes or No before sending emails.',
    accessLevel: 'Read, clean up & send · Asks Yes or No before sending',
  },
  plaid: {
    id: 'plaid',
    name: 'Banks, Cards & Investments',
    providerLabel: 'Connect securely with Plaid',
    shortDesc: 'Check bank balances, credit cards, Vanguard/brokerage holdings, and recent activity',
    permissionSummary: 'Connect view-only through Plaid — checks bank balances, cards, investments, and transactions without ever sharing your password or moving money.',
    accessLevel: 'Strictly view-only · Never moves money',
  },
  reminders: {
    id: 'reminders',
    name: 'Reminders',
    providerLabel: 'Saved privately on this device',
    shortDesc: 'Errands, phone calls, and follow-ups you ask Haven to remember',
    permissionSummary: 'Haven saves and checks off reminders you ask for right inside chat.',
    accessLevel: 'Private & encrypted · Clear anytime',
  },
  contacts: {
    id: 'contacts',
    name: 'Contacts',
    providerLabel: 'Apple & Google Contacts',
    shortDesc: 'Family birthdays, addresses, and phone numbers',
    permissionSummary: 'Haven can look up addresses and numbers when you need them.',
    accessLevel: 'View only · Never messages anyone without you',
  },
  drive: {
    id: 'drive',
    name: 'Files & Docs',
    providerLabel: 'Google Drive & iCloud',
    shortDesc: 'Leases, insurance cards, receipts, and itineraries',
    permissionSummary: 'Haven can search your saved documents when you ask.',
    accessLevel: 'View only · Private in your workspace',
  },
  pharmacy: {
    id: 'pharmacy',
    name: 'Prescriptions',
    providerLabel: 'Pharmacy & Health',
    shortDesc: 'Refill reminders before you run low',
    permissionSummary: 'Haven keeps track of prescription refill dates so you never run out.',
    accessLevel: 'Private & encrypted · Turn off anytime',
  },
};

function createDefaultData(): PersistedConnectorsData {
  return {
    enabled: {
      calendar: false,
      gmail: false,
      plaid: false,
      reminders: false,
      contacts: false,
      drive: false,
      pharmacy: false,
    },
    connectedAt: {},
    sourceLabels: {},
    nudgedKeys: [],
    evaluatedEmailIds: [],
    events: [],
    emails: [],
    sentEmails: [],
    learnedContacts: [],
    accounts: [],
    transactions: [],
    holdings: [],
    reminders: [],
    contacts: [],
    driveFiles: [],
    prescriptions: [],
  };
}

const AUTOMATED_EMAIL_RE =
  /(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|postmaster|notifications?@|alerts?@|newsletter|updates?@|support@|help@|billing@|receipts?@|orders?@|info@|hello@|team@|news@|marketing@|promo@|deals@|offers@|sales@|digest@|campaigns?@|bounce|unsubscribe|calendar-notification@google\.com|@docs\.google\.com|@group\.calendar\.google\.com|@resource\.calendar\.google\.com)/i;

export function isAutomatedContactEmail(email: string): boolean {
  const clean = email.trim().toLowerCase();
  if (!clean || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(clean)) return true;
  return AUTOMATED_EMAIL_RE.test(clean);
}

export function parseAddressHeaderList(rawHeader: string): Array<{ name: string; email: string }> {
  if (!rawHeader) return [];
  const results: Array<{ name: string; email: string }> = [];
  // Split comma-separated RFC-5322 recipients while respecting quoted display names ("Smith, John" <j@x.com>)
  const parts: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < rawHeader.length; i++) {
    const ch = rawHeader[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      cur += ch;
    } else if (ch === ',' && !inQuotes) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());

  for (const part of parts) {
    const angle = part.match(/<([^>\s]+@[^>\s]+)>/);
    const bare = !angle ? part.match(/([^\s<>",;()\[\]]+@[^\s<>",;()\[\]]+)/) : null;
    const rawEmail = (angle?.[1] || bare?.[1] || '')
      .trim()
      .replace(/^[(\[{'"<;:,]+|[)\]}'">;:,.\s]+$/g, '')
      .toLowerCase();
    if (!rawEmail || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/i.test(rawEmail)) continue;
    const display = part
      .replace(/<[^>]+>/g, '')
      .replace(/"/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const cleanName = display && !display.includes('@') ? display : '';
    results.push({ name: cleanName, email: rawEmail });
  }
  return results;
}

function pickBetterContactName(existingName: string, incomingName: string, email: string): string {
  const cleanIncoming = (incomingName || '').replace(/"/g, '').trim();
  const cleanExisting = (existingName || '').replace(/"/g, '').trim();
  const isRealName = (n: string) => Boolean(n && !n.includes('@') && /[a-z]/i.test(n) && n.length >= 2);
  if (isRealName(cleanIncoming) && !isRealName(cleanExisting)) return cleanIncoming;
  if (isRealName(cleanIncoming) && isRealName(cleanExisting)) {
    // Prefer "First Last" over single-word name
    const inWords = cleanIncoming.split(/\s+/).length;
    const exWords = cleanExisting.split(/\s+/).length;
    if (inWords > exWords) return cleanIncoming;
    return cleanExisting;
  }
  if (isRealName(cleanExisting)) return cleanExisting;
  // Fall back to humanized local-part (e.g. "camilo.brockman@gmail.com" -> "Camilo Brockman")
  const local = email.split('@')[0] || '';
  const humanized = local
    .replace(/[._-]+/g, ' ')
    .replace(/\d+$/g, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
  return humanized || email;
}

function scoreLearnedContact(c: LearnedContact): number {
  const ageDays = Math.max(0, (Date.now() - new Date(c.lastInteractionAt || 0).getTime()) / 86_400_000);
  const recencyBonus = Math.max(0, 10 - ageDays * 0.15);
  return c.sentCount * 4 + c.calendarCount * 2.5 + c.receivedCount * 1 + recencyBonus;
}

export function isPublicHolidayObservance(ev: Pick<CalendarEvent, 'title' | 'notes'>): boolean {
  return /\b(observance|public holiday|holidays in|national holiday|daylight saving)\b/i.test(
    `${ev.notes || ''} ${ev.title || ''}`
  );
}

export function parseCalendarEventStart(
  ev: Pick<CalendarEvent, 'start' | 'startIso'>,
  timeZone: string
): { startMs: number; isAllDay: boolean; dateKey: string; startKey: string } | null {
  const tz = sanitizeTimeZone(timeZone);
  const raw = (ev.startIso || ev.start || '').trim();
  if (!raw) return null;

  const allDay = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (allDay) {
    const year = Number(allDay[1]);
    const month = Number(allDay[2]);
    const day = Number(allDay[3]);
    const dt = zonedWallClockToDate({ year, month, day, hour: 9, minute: 0 }, tz);
    const dateKey = `${allDay[1]}-${allDay[2]}-${allDay[3]}`;
    return { startMs: dt.getTime(), isAllDay: true, dateKey, startKey: dateKey };
  }

  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return null;
  const z = getZonedParts(dt, tz);
  const dateKey = `${z.year}-${String(z.month).padStart(2, '0')}-${String(z.day).padStart(2, '0')}`;
  return {
    startMs: dt.getTime(),
    isAllDay: false,
    dateKey,
    startKey: dt.toISOString().slice(0, 16),
  };
}

export function isPhysicalLocation(raw?: string): boolean {
  const loc = (raw || '').trim();
  if (loc.length < 4) return false;
  if (/^(https?:\/\/|www\.|zoom\b|google meet\b|meet\.google|teams\.microsoft|webex|facetime|phone|call\b|remote\b|online\b|virtual\b|tbd\b|n\/a\b)/i.test(loc)) {
    return false;
  }
  if (/zoom\.us\/|meet\.google\.com\/|teams\.microsoft\.com\//i.test(loc)) return false;
  return true;
}

const HIGH_URGENCY_EMAIL_RE =
  /\b(flight|boarding|check[- ]?in|delayed|cancelled|canceled|gate change|itinerary|appointment|reschedule|rescheduling|doctor|dentist|clinic|medical|prescription|refill|bill|past due|payment due|payment failed|autopay|invoice due|statement ready|action required|urgent|fraud|security alert|suspicious|unusual activity|out for delivery|delivery today|delivery failed|package requires|interview|offer letter|lease|rent due|rsvp|invited you|invitation:)\b/i;

const OBVIOUS_PROMO_OR_NOISE_RE =
  /\b(unsubscribe|% off|flash sale|black friday|cyber monday|promo code|discount|limited time offer|shop now|free shipping|weekly digest|daily digest|newsletter|weekly roundup|new followers?|liked your|commented on|mentioned you|trending on|recommended for you|top stories|job alert|jobs for you|people also viewed|verify your email address to get started)\b/i;

const BULK_NOISE_DOMAIN_RE =
  /@([^.]+\.)?(linkedin\.com|facebookmail\.com|instagram\.com|x\.com|twitter\.com|tiktok\.com|pinterest\.com|quora\.com|medium\.com|substack\.com|github\.com|gitlab\.com|linear\.app|jira\.com|atlassian\.net|slack\.com|discord\.com|mailchimp\.com|sendgrid\.net|klaviyo\.com)$/i;

export function classifyProactiveGmailCandidate(
  email: Pick<EmailSnippet, 'from' | 'fromEmail' | 'subject' | 'snippet'>,
  isKnownContact: boolean
): { include: boolean; score: number } {
  const senderEmail = (email.fromEmail || '').trim().toLowerCase();
  const textBlob = `${email.subject || ''} ${email.snippet || ''}`;
  const hasHighUrgency = HIGH_URGENCY_EMAIL_RE.test(textBlob);
  const isPromoNoise = OBVIOUS_PROMO_OR_NOISE_RE.test(textBlob);
  const isBulkDomain = Boolean(senderEmail && BULK_NOISE_DOMAIN_RE.test(senderEmail));
  const isAutomated = !senderEmail || isAutomatedContactEmail(senderEmail);

  // Drop marketing promos, newsletters, and social/bot digests unless they carry urgent real-life signals
  if (isPromoNoise && !hasHighUrgency) {
    return { include: false, score: 0 };
  }
  if (isBulkDomain && !hasHighUrgency && !isKnownContact) {
    return { include: false, score: 0 };
  }

  // Drop generic automated notifications (receipts, FYIs) unless genuinely time-sensitive/urgent
  if (isAutomated && !hasHighUrgency && !isKnownContact) {
    return { include: false, score: 0 };
  }

  let score = 10;
  if (isKnownContact) score += 25;
  if (!isAutomated) score += 15;
  if (hasHighUrgency) score += 20;
  if (/\?/.test(email.subject || '') || /\?/.test((email.snippet || '').slice(0, 180))) score += 6;
  return { include: true, score };
}

export class LocalConnectorsStore {
  private readonly connectorsFile: string;
  private data: PersistedConnectorsData = createDefaultData();
  private listeners = new Set<(snap: ConnectorsSnapshot) => void>();

  constructor(dataDir: string = process.cwd()) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.connectorsFile = path.resolve(dataDir, '.haven-connectors-v2.enc');
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.connectorsFile)) {
        const loaded = decryptJson<Partial<PersistedConnectorsData>>(
          fs.readFileSync(this.connectorsFile, 'utf8')
        );
        const def = createDefaultData();
        const events = (loaded.events || []).filter((e) => !FAKE_DEMO_IDS.has(e.id));
        const emails = (loaded.emails || []).filter((e) => !FAKE_DEMO_IDS.has(e.id));
        const accounts = Array.isArray(loaded.accounts) ? loaded.accounts : [];
        const transactions = (loaded.transactions || []).filter((t) => !FAKE_DEMO_IDS.has(t.id));
        const holdings = Array.isArray(loaded.holdings)
          ? loaded.holdings.filter(
              (h) =>
                Boolean(h) &&
                typeof h.value === 'number' &&
                Number.isFinite(h.value) &&
                typeof h.quantity === 'number' &&
                Number.isFinite(h.quantity)
            )
          : [];
        const reminders = (loaded.reminders || []).filter((r) => !FAKE_DEMO_IDS.has(r.id));
        const contacts = (loaded.contacts || []).filter((c) => !FAKE_DEMO_IDS.has(c.id));
        const driveFiles = (loaded.driveFiles || []).filter((d) => !FAKE_DEMO_IDS.has(d.id));
        const prescriptions = (loaded.prescriptions || []).filter((p) => !FAKE_DEMO_IDS.has(p.id));
        const sourceLabels = loaded.sourceLabels || {};

        const enabled: Record<ConnectorId, boolean> = {
          calendar: Boolean(loaded.enabled?.calendar && (events.length > 0 || sourceLabels.calendar || loaded.calendarIcsUrl)),
          gmail: Boolean(loaded.enabled?.gmail && (emails.length > 0 || sourceLabels.gmail)),
          plaid: Boolean(
            loaded.enabled?.plaid &&
              (accounts.length > 0 || transactions.length > 0 || holdings.length > 0 || sourceLabels.plaid)
          ),
          reminders: Boolean(loaded.enabled?.reminders || reminders.length > 0),
          contacts: false,
          drive: false,
          pharmacy: false,
        };

        const cleanedConnectedAt: Partial<Record<ConnectorId, string>> = {};
        for (const id of Object.keys(enabled) as ConnectorId[]) {
          if (enabled[id] && loaded.connectedAt?.[id]) {
            cleanedConnectedAt[id] = loaded.connectedAt[id];
          }
        }

        const dirty =
          events.length !== (loaded.events || []).length ||
          emails.length !== (loaded.emails || []).length ||
          transactions.length !== (loaded.transactions || []).length ||
          reminders.length !== (loaded.reminders || []).length ||
          Boolean(loaded.enabled?.calendar) !== enabled.calendar ||
          Boolean(loaded.enabled?.gmail) !== enabled.gmail ||
          Boolean(loaded.enabled?.plaid) !== enabled.plaid ||
          Boolean(loaded.enabled?.contacts) ||
          Boolean(loaded.enabled?.drive) ||
          Boolean(loaded.enabled?.pharmacy);

        this.data = {
          ...def,
          enabled,
          connectedAt: cleanedConnectedAt,
          sourceLabels,
          calendarIcsUrl: loaded.calendarIcsUrl,
          nudgedKeys: (loaded.nudgedKeys || []).filter(
            (k) =>
              ![
                'plaid-dup-peak-fitness',
                'cal-sfo-flight-parking',
                'gmail-sfmta-pge-bills',
                'contacts-mom-birthday',
                'rx-lisinopril-refill',
                'rem-call-mom',
              ].includes(k)
          ),
          evaluatedEmailIds: Array.isArray(loaded.evaluatedEmailIds)
            ? loaded.evaluatedEmailIds.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(-250)
            : [],
          lastGoogleBackgroundSyncAt:
            typeof loaded.lastGoogleBackgroundSyncAt === 'string' ? loaded.lastGoogleBackgroundSyncAt : undefined,
          lastIcsBackgroundSyncAt:
            typeof loaded.lastIcsBackgroundSyncAt === 'string' ? loaded.lastIcsBackgroundSyncAt : undefined,
          lastPlaidBackgroundSyncAt:
            typeof loaded.lastPlaidBackgroundSyncAt === 'string' ? loaded.lastPlaidBackgroundSyncAt : undefined,
          lastProactiveSentAt:
            typeof loaded.lastProactiveSentAt === 'string' ? loaded.lastProactiveSentAt : undefined,
          events,
          emails,
          sentEmails: Array.isArray(loaded.sentEmails) ? loaded.sentEmails : [],
          learnedContacts: Array.isArray(loaded.learnedContacts) ? loaded.learnedContacts : [],
          accounts,
          transactions,
          holdings,
          reminders,
          contacts,
          driveFiles,
          prescriptions,
        };
        if (dirty) this.persist();
        return;
      }
    } catch {
      // default
    }
    this.data = createDefaultData();
    this.persist();
  }

  reloadFromDisk(): ConnectorsSnapshot {
    this.load();
    this.emit();
    return this.getSnapshot();
  }

  private persist() {
    try {
      writeFileSafe(this.connectorsFile, encryptJson(this.data));
    } catch (err) {
      console.error('[Connectors] Failed to save:', err);
    }
  }

  onChange(fn: (snap: ConnectorsSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    const snap = this.getSnapshot();
    for (const fn of this.listeners) fn(snap);
  }

  private countFor(id: ConnectorId): number {
    switch (id) {
      case 'calendar':
        return this.data.events.length;
      case 'gmail':
        return this.data.emails.length;
      case 'plaid':
        return this.data.transactions.length || (this.data.holdings?.length || 0) || this.data.accounts.length;
      case 'reminders':
        return this.data.reminders.filter((r) => !r.done).length;
      case 'contacts':
        return this.data.contacts.length;
      case 'drive':
        return this.data.driveFiles.length;
      case 'pharmacy':
        return this.data.prescriptions.length;
    }
  }

  getSnapshot(): ConnectorsSnapshot {
    return {
      connectors: ACTIVE_CONNECTOR_IDS.map((id) => ({
        ...CONNECTOR_META[id],
        connected: Boolean(this.data.enabled[id]),
        connectedAt: this.data.connectedAt[id] || null,
        sourceLabel: this.data.sourceLabels?.[id],
        itemCount: this.data.enabled[id] ? this.countFor(id) : 0,
      })),
      nudgedKeys: [...this.data.nudgedKeys],
    };
  }

  getCalendarIcsUrl(): string | null {
    return this.data.calendarIcsUrl || null;
  }

  isConnected(id: ConnectorId): boolean {
    return Boolean(this.data.enabled[id]);
  }

  getConnectedIds(): ConnectorId[] {
    return ACTIVE_CONNECTOR_IDS.filter((id) => this.data.enabled[id]);
  }

  setEnabled(id: ConnectorId, enabled: boolean): ConnectorsSnapshot {
    if (!enabled) {
      return this.disconnect(id);
    }
    this.data.enabled[id] = true;
    this.data.connectedAt[id] = new Date().toISOString();
    this.persist();
    this.emit();
    return this.getSnapshot();
  }

  disconnect(id: ConnectorId): ConnectorsSnapshot {
    this.data.enabled[id] = false;
    delete this.data.connectedAt[id];
    if (this.data.sourceLabels) delete this.data.sourceLabels[id];
    if (id === 'calendar') {
      this.data.events = [];
      delete this.data.calendarIcsUrl;
      delete this.data.lastIcsBackgroundSyncAt;
      this.data.nudgedKeys = this.data.nudgedKeys.filter((k) => !k.startsWith('real-cal-'));
      if (!this.data.enabled.gmail) {
        this.data.learnedContacts = [];
        delete this.data.lastGoogleBackgroundSyncAt;
      }
    } else if (id === 'gmail') {
      this.data.emails = [];
      this.data.sentEmails = [];
      this.data.evaluatedEmailIds = [];
      this.data.nudgedKeys = this.data.nudgedKeys.filter((k) => !k.startsWith('real-gmail-'));
      if (!this.data.enabled.calendar) {
        this.data.learnedContacts = [];
        delete this.data.lastGoogleBackgroundSyncAt;
      }
    } else if (id === 'plaid') {
      this.data.accounts = [];
      this.data.transactions = [];
      this.data.holdings = [];
      delete this.data.lastPlaidBackgroundSyncAt;
      this.data.nudgedKeys = this.data.nudgedKeys.filter((k) => !k.startsWith('real-plaid-'));
    } else if (id === 'reminders') {
      this.data.reminders = [];
      this.data.nudgedKeys = this.data.nudgedKeys.filter((k) => !k.startsWith('real-rem-'));
    }
    this.persist();
    this.emit();
    return this.getSnapshot();
  }

  connectRealCalendar(
    events: CalendarEvent[],
    sourceLabel: string,
    icsUrl?: string,
    opts?: { markBackgroundSynced?: boolean }
  ): ConnectorsSnapshot {
    this.data.events = events;
    this.data.enabled.calendar = true;
    this.data.connectedAt.calendar = this.data.connectedAt.calendar || new Date().toISOString();
    this.data.sourceLabels = { ...(this.data.sourceLabels || {}), calendar: sourceLabel };
    if (icsUrl) this.data.calendarIcsUrl = icsUrl;
    if (opts?.markBackgroundSynced) this.data.lastIcsBackgroundSyncAt = new Date().toISOString();
    this.persist();
    this.emit();
    return this.getSnapshot();
  }

  connectRealEmail(emails: EmailSnippet[], sourceLabel: string): ConnectorsSnapshot {
    this.data.emails = emails;
    this.data.enabled.gmail = true;
    this.data.connectedAt.gmail = new Date().toISOString();
    this.data.sourceLabels = { ...(this.data.sourceLabels || {}), gmail: sourceLabel };
    this.persist();
    this.emit();
    return this.getSnapshot();
  }

  getEvents(): CalendarEvent[] {
    return [...this.data.events];
  }

  getEmails(): EmailSnippet[] {
    return [...this.data.emails];
  }

  getSentEmails(): EmailSnippet[] {
    return [...(this.data.sentEmails || [])];
  }

  getLearnedContacts(): LearnedContact[] {
    return [...(this.data.learnedContacts || [])].sort((a, b) => scoreLearnedContact(b) - scoreLearnedContact(a));
  }

  recordContactInteraction(params: {
    email: string;
    name?: string;
    source: 'sent' | 'inbox' | 'calendar' | 'chat';
  }): void {
    const cleanEmail = params.email.trim().toLowerCase();
    if (isAutomatedContactEmail(cleanEmail)) return;
    const list = this.data.learnedContacts || [];
    const existing = list.find((c) => c.email === cleanEmail);
    const nowIso = new Date().toISOString();
    if (existing) {
      existing.name = pickBetterContactName(existing.name, params.name || '', cleanEmail);
      if (params.source === 'sent') existing.sentCount += 1;
      else if (params.source === 'calendar') existing.calendarCount += 1;
      else existing.receivedCount += 1;
      existing.lastInteractionAt = nowIso;
    } else {
      list.push({
        email: cleanEmail,
        name: pickBetterContactName('', params.name || '', cleanEmail),
        sentCount: params.source === 'sent' ? 1 : 0,
        receivedCount: params.source === 'inbox' || params.source === 'chat' ? 1 : 0,
        calendarCount: params.source === 'calendar' ? 1 : 0,
        lastInteractionAt: nowIso,
        source: params.source,
      });
    }
    this.data.learnedContacts = list.sort((a, b) => scoreLearnedContact(b) - scoreLearnedContact(a)).slice(0, 150);
    this.persist();
  }

  private mergeLearnedContactsFromSync(
    events: CalendarEvent[],
    inboxEmails: EmailSnippet[],
    sentEmails: EmailSnippet[],
    ownerEmail?: string
  ) {
    const selfEmail = (ownerEmail || '').trim().toLowerCase();
    const syncMap = new Map<
      string,
      { name: string; sent: number; received: number; cal: number; lastSeen: string; source: LearnedContact['source'] }
    >();

    const touch = (rawEmail: string, rawName: string, kind: 'sent' | 'inbox' | 'calendar', whenIso?: string) => {
      const email = rawEmail.trim().toLowerCase();
      if (!email || email === selfEmail || isAutomatedContactEmail(email)) return;
      const prev = syncMap.get(email);
      const ts = whenIso && !Number.isNaN(new Date(whenIso).getTime()) ? new Date(whenIso).toISOString() : new Date().toISOString();
      if (prev) {
        prev.name = pickBetterContactName(prev.name, rawName, email);
        if (kind === 'sent') prev.sent += 1;
        else if (kind === 'calendar') prev.cal += 1;
        else prev.received += 1;
        if (ts > prev.lastSeen) prev.lastSeen = ts;
      } else {
        syncMap.set(email, {
          name: pickBetterContactName('', rawName, email),
          sent: kind === 'sent' ? 1 : 0,
          received: kind === 'inbox' ? 1 : 0,
          cal: kind === 'calendar' ? 1 : 0,
          lastSeen: ts,
          source: kind,
        });
      }
    };

    for (const m of sentEmails) {
      const parsedRecipients = parseAddressHeaderList(m.to || '');
      for (const r of parsedRecipients) {
        touch(r.email, r.name, 'sent', m.receivedAtIso || m.receivedAt);
      }
    }
    for (const m of inboxEmails) {
      if (m.fromEmail) {
        touch(m.fromEmail, m.from, 'inbox', m.receivedAtIso || m.receivedAt);
      }
    }
    for (const ev of events) {
      for (const att of ev.attendees || []) {
        if (att.email) {
          touch(att.email, att.name || '', 'calendar', ev.startIso || ev.start);
        }
      }
    }

    const byEmail = new Map<string, LearnedContact>();
    for (const existing of this.data.learnedContacts || []) {
      if (existing.email && existing.email !== selfEmail && !isAutomatedContactEmail(existing.email)) {
        byEmail.set(existing.email.toLowerCase(), { ...existing });
      }
    }

    for (const [email, fresh] of syncMap.entries()) {
      const existing = byEmail.get(email);
      if (existing) {
        existing.name = pickBetterContactName(existing.name, fresh.name, email);
        // Use Math.max so routine re-syncs never artificially inflate counts while preserving manual send boosts!
        existing.sentCount = Math.max(existing.sentCount, fresh.sent);
        existing.receivedCount = Math.max(existing.receivedCount, fresh.received);
        existing.calendarCount = Math.max(existing.calendarCount, fresh.cal);
        if (fresh.lastSeen > existing.lastInteractionAt) existing.lastInteractionAt = fresh.lastSeen;
      } else {
        byEmail.set(email, {
          email,
          name: fresh.name,
          sentCount: fresh.sent,
          receivedCount: fresh.received,
          calendarCount: fresh.cal,
          lastInteractionAt: fresh.lastSeen,
          source: fresh.source,
        });
      }
    }

    this.data.learnedContacts = Array.from(byEmail.values())
      .sort((a, b) => scoreLearnedContact(b) - scoreLearnedContact(a))
      .slice(0, 150);
  }

  replaceRealGoogleData(
    events: CalendarEvent[],
    emails: EmailSnippet[],
    accountEmail?: string,
    options?: {
      forceCalendar?: boolean;
      forceEnable?: boolean;
      sentEmails?: EmailSnippet[];
      calendarOk?: boolean;
      inboxOk?: boolean;
      sentOk?: boolean;
      markBackgroundSynced?: boolean;
    }
  ) {
    const labelSuffix = accountEmail ? ` (${accountEmail})` : '';
    const hasAppleIcs = Boolean(
      this.data.calendarIcsUrl &&
        this.data.sourceLabels?.calendar &&
        !this.data.sourceLabels.calendar.includes('Google')
    );
    const shouldUpdateCalendar =
      (!hasAppleIcs || Boolean(options?.forceCalendar)) &&
      (Boolean(options?.forceEnable) || Boolean(options?.forceCalendar) || Boolean(this.data.enabled.calendar));

    // Preserve user's Apple iCloud Calendar, respect disconnected connectors, and never wipe healthy cache on partial API failure!
    if (shouldUpdateCalendar) {
      if (options?.calendarOk !== false) {
        this.data.events = events;
      }
      this.data.enabled.calendar = true;
      this.data.connectedAt.calendar = this.data.connectedAt.calendar || new Date().toISOString();
      this.data.sourceLabels = {
        ...(this.data.sourceLabels || {}),
        calendar: `Google Calendar${labelSuffix}`,
      };
      if (options?.forceCalendar) delete this.data.calendarIcsUrl;
    }

    const shouldUpdateGmail = Boolean(options?.forceEnable) || Boolean(this.data.enabled.gmail);
    if (shouldUpdateGmail) {
      if (options?.inboxOk !== false) {
        this.data.emails = emails;
      }
      if (options?.sentOk !== false && Array.isArray(options?.sentEmails)) {
        this.data.sentEmails = options.sentEmails;
      }
      this.data.enabled.gmail = true;
      this.data.connectedAt.gmail = this.data.connectedAt.gmail || new Date().toISOString();
      this.data.sourceLabels = {
        ...(this.data.sourceLabels || {}),
        gmail: `Gmail${labelSuffix}`,
      };
    }

    this.mergeLearnedContactsFromSync(
      this.data.enabled.calendar ? this.data.events : [],
      this.data.enabled.gmail ? this.data.emails : [],
      this.data.enabled.gmail ? this.data.sentEmails || [] : [],
      accountEmail
    );
    if (options?.markBackgroundSynced) {
      this.data.lastGoogleBackgroundSyncAt = new Date().toISOString();
    }
    this.persist();
    this.emit();
  }

  getBankAccounts(): BankAccount[] {
    return [...(this.data.accounts || [])];
  }

  getInvestmentHoldings(): InvestmentHolding[] {
    return [...(this.data.holdings || [])];
  }

  replaceRealPlaidData(
    accounts: BankAccount[],
    transactions: BankTransaction[],
    institutionNames: string[] = [],
    holdings?: InvestmentHolding[],
    opts?: { markBackgroundSynced?: boolean }
  ) {
    const cleanInsts = Array.from(new Set(institutionNames.map((n) => n.trim()).filter(Boolean)));
    const sourceLabel = cleanInsts.length
      ? `${cleanInsts.join(', ')} (${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'})`
      : accounts.length
        ? `Plaid (${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'})`
        : 'Plaid Bank Link';
    this.data.accounts = accounts;
    this.data.transactions = transactions;
    if (Array.isArray(holdings)) {
      this.data.holdings = holdings;
    }
    this.data.enabled.plaid = true;
    this.data.connectedAt.plaid = this.data.connectedAt.plaid || new Date().toISOString();
    this.data.sourceLabels = { ...(this.data.sourceLabels || {}), plaid: sourceLabel };
    if (opts?.markBackgroundSynced) {
      this.data.lastPlaidBackgroundSyncAt = new Date().toISOString();
    }
    this.persist();
    this.emit();
  }

  replaceRealTransactions(transactions: BankTransaction[], sourceLabel = 'Plaid Bank Link') {
    this.data.transactions = transactions;
    this.data.enabled.plaid = true;
    this.data.connectedAt.plaid = this.data.connectedAt.plaid || new Date().toISOString();
    this.data.sourceLabels = { ...(this.data.sourceLabels || {}), plaid: sourceLabel };
    this.persist();
    this.emit();
  }

  addReminder(title: string, due = 'Soon', dueAt?: string): ReminderItem {
    const item: ReminderItem = {
      id: `rem-${uuid().slice(0, 8)}`,
      title: title.trim(),
      due: due.trim(),
      ...(dueAt ? { dueAt } : {}),
      done: false,
    };
    this.data.reminders.unshift(item);
    this.data.enabled.reminders = true;
    this.data.connectedAt.reminders = this.data.connectedAt.reminders || new Date().toISOString();
    this.data.sourceLabels = { ...(this.data.sourceLabels || {}), reminders: 'On this device' };
    this.persist();
    this.emit();
    return item;
  }

  /**
   * Finds due user-set Reminders saved on this device (15 min before dueAt up to 12h overdue).
   */
  findDueReminderTrigger(now = new Date()): { key: string; summary: string; reminder: ReminderItem } | null {
    const nowMs = now.getTime();
    if (!this.data.enabled.reminders || !this.data.reminders.length) return null;
    for (const rem of this.data.reminders) {
      if (rem.done || !rem.dueAt) continue;
      const dueMs = new Date(rem.dueAt).getTime();
      if (Number.isNaN(dueMs)) continue;
      if (dueMs <= nowMs + 15 * 60_000 && dueMs >= nowMs - 12 * 60 * 60_000) {
        const key = `real-rem-${rem.id}`;
        if (!this.data.nudgedKeys.includes(key)) {
          return {
            key,
            reminder: { ...rem },
            summary: `Reminder due now: "${rem.title}" (scheduled for ${rem.due}).`,
          };
        }
      }
    }
    return null;
  }

  /**
   * Finds imminent timed calendar events (starting in 10–105 minutes) — skips public holiday observances
   * and all-day dates, and keys by event id + start timestamp so rescheduling triggers cleanly again.
   * When `urgentOnly` is true (e.g. during Quiet Hours), only urgent flights/travel/medical events qualify.
   */
  findImminentCalendarTrigger(
    userTimeZone?: string,
    now = new Date(),
    opts?: { urgentOnly?: boolean }
  ): {
    key: string;
    summary: string;
    event: CalendarEvent;
    minutesUntil: number;
    physicalLocation?: string;
    isUrgentEvent: boolean;
  } | null {
    if (!this.data.enabled.calendar || !this.data.events.length) return null;
    const nowMs = now.getTime();
    const tz = sanitizeTimeZone(userTimeZone);
    const URGENT_EVENT_RE =
      /\b(flight|fly|airport|boarding|amtrak|train|shuttle|doctor|dentist|hospital|clinic|surgery|medical|urgent|interview)\b/i;

    for (const ev of this.data.events) {
      if (isPublicHolidayObservance(ev)) continue;
      const parsed = parseCalendarEventStart(ev, tz);
      if (!parsed || parsed.isAllDay) continue;
      const diffMin = Math.round((parsed.startMs - nowMs) / 60_000);
      // Fire between 10 minutes and 105 minutes before start (and allow up to 10 min after if tick just woke up)
      if (diffMin < -10 || diffMin > 105) continue;
      const isUrgentEvent = URGENT_EVENT_RE.test(`${ev.title} ${ev.location || ''} ${ev.notes || ''}`);
      if (opts?.urgentOnly && !isUrgentEvent) continue;
      const key = `real-cal-soon-${ev.id}-${parsed.startKey}`;
      if (this.data.nudgedKeys.includes(key)) continue;

      const humanWindow = formatCalendarEventWindow(ev.startIso || ev.start, ev.end, tz);
      const physicalLocation = isPhysicalLocation(ev.location) ? ev.location!.trim() : undefined;
      const attPart = ev.attendees?.length
        ? ` with ${ev.attendees
            .slice(0, 3)
            .map((a) => a.name || a.email)
            .join(', ')}`
        : '';
      const timeLead =
        diffMin <= 2
          ? 'starting right now'
          : `starting in about ${diffMin} minutes`;

      return {
        key,
        event: { ...ev },
        minutesUntil: diffMin,
        physicalLocation,
        isUrgentEvent,
        summary: `Upcoming calendar event (${timeLead}): "${ev.title}"${attPart} on ${humanWindow}${ev.location ? ` at ${ev.location}` : ''}${ev.notes ? `. Notes: ${ev.notes.slice(0, 140)}` : ''}.`,
      };
    }
    return null;
  }

  /**
   * Finds important/high-prep upcoming calendar events happening in the next 12–28 hours
   * (or tomorrow for all-day personal events; up to 48 hours when `includeAnySoon` is true on manual checks).
   */
  findUpcomingPrepCalendarTrigger(
    userTimeZone?: string,
    now = new Date(),
    opts?: { includeAnyWithinHours?: number }
  ): { key: string; summary: string; event: CalendarEvent } | null {
    if (!this.data.enabled.calendar || !this.data.events.length) return null;
    const nowMs = now.getTime();
    const tz = sanitizeTimeZone(userTimeZone);
    const todayZ = getZonedParts(now, tz);
    const tomorrowZ = addCalendarDays(todayZ, 1);
    const tomorrowDateStr = `${tomorrowZ.year}-${String(tomorrowZ.month).padStart(2, '0')}-${String(tomorrowZ.day).padStart(2, '0')}`;
    const maxHours = opts?.includeAnyWithinHours || 28;
    const minHours = opts?.includeAnyWithinHours ? 1.5 : 10;

    for (const ev of this.data.events) {
      if (isPublicHolidayObservance(ev)) continue;
      const parsed = parseCalendarEventStart(ev, tz);
      if (!parsed) continue;

      const key = `real-cal-prep-${ev.id}-${parsed.dateKey}`;
      // Skip if already prep-nudged OR already legacy-nudged
      if (this.data.nudgedKeys.includes(key) || this.data.nudgedKeys.includes(`real-cal-${ev.id}`)) continue;

      if (parsed.isAllDay) {
        if (parsed.dateKey !== tomorrowDateStr) continue;
      } else {
        const hoursUntil = (parsed.startMs - nowMs) / 3_600_000;
        if (hoursUntil < minHours || hoursUntil > maxHours) continue;
      }

      const isHighPrep =
        Boolean(opts?.includeAnyWithinHours) ||
        Boolean(ev.attendees?.length) ||
        Boolean(ev.location?.trim()) ||
        /\b(flight|fly|airport|doctor|dentist|checkup|vet|interview|dinner|lunch|reservation|trip|hotel|wedding|birthday|anniversary|concert|game|show|appointment|meeting|call with)\b/i.test(
          `${ev.title} ${ev.notes || ''}`
        );
      if (!isHighPrep) continue;

      const humanWindow = formatCalendarEventWindow(ev.startIso || ev.start, ev.end, tz);
      const attPart = ev.attendees?.length
        ? ` with ${ev.attendees
            .slice(0, 3)
            .map((a) => a.name || a.email)
            .join(', ')}`
        : '';

      return {
        key,
        event: { ...ev },
        summary: `Coming up on your calendar: "${ev.title}"${attPart} on ${humanWindow}${ev.location ? ` at ${ev.location}` : ''}${ev.notes ? `. Notes: ${ev.notes.slice(0, 140)}` : ''}.`,
      };
    }
    return null;
  }

  /**
   * Returns fresh, un-evaluated, non-spammy Gmail inbox candidates for intelligent LLM proactive triage.
   * Automatically skips bulk promos/newsletters, threads the user already replied to, and previously evaluated IDs.
   */
  findProactiveGmailCandidates(
    now = new Date(),
    opts?: { maxAgeHours?: number; includeEvaluated?: boolean }
  ): Array<{
    id: string;
    from: string;
    fromEmail?: string;
    subject: string;
    receivedAt: string;
    snippet: string;
    isKnownContact: boolean;
  }> {
    if (!this.data.enabled.gmail || !this.data.emails.length) return [];
    const nowMs = now.getTime();
    const maxAgeMs = (opts?.maxAgeHours ?? 36) * 3_600_000;
    const evaluatedSet = new Set(this.data.evaluatedEmailIds || []);
    // Only treat someone as a trusted "known contact" if the user actually emailed them, met with them, or mentioned them in chat!
    const knownContactEmails = new Set(
      (this.data.learnedContacts || [])
        .filter((c) => c.sentCount > 0 || c.calendarCount > 0 || c.source === 'chat')
        .map((c) => c.email.toLowerCase())
    );

    // Track latest sent reply timestamp per thread so we NEVER nudge about an email the user already answered!
    const latestSentByThread = new Map<string, number>();
    for (const sent of this.data.sentEmails || []) {
      if (!sent.threadId) continue;
      const ms = sent.receivedAtIso ? Date.parse(sent.receivedAtIso) : Number.NaN;
      if (!Number.isNaN(ms)) {
        const prev = latestSentByThread.get(sent.threadId) || 0;
        if (ms > prev) latestSentByThread.set(sent.threadId, ms);
      }
    }

    const candidates: Array<{
      id: string;
      from: string;
      fromEmail?: string;
      subject: string;
      receivedAt: string;
      snippet: string;
      isKnownContact: boolean;
      score: number;
    }> = [];

    for (const m of this.data.emails) {
      if (!m?.id) continue;
      if (this.data.nudgedKeys.includes(`real-gmail-${m.id}`)) continue;
      if (!opts?.includeEvaluated && evaluatedSet.has(m.id)) continue;

      const receivedMs = m.receivedAtIso ? Date.parse(m.receivedAtIso) : Number.NaN;
      // Never bypass recency or already-replied checks when timestamp is missing/unparseable!
      if (Number.isNaN(receivedMs)) {
        continue;
      }
      if (nowMs - receivedMs > maxAgeMs) continue;
      if (m.threadId) {
        const repliedAt = latestSentByThread.get(m.threadId);
        if (repliedAt && repliedAt >= receivedMs - 60_000) continue;
      }

      const senderEmail = (m.fromEmail || '').trim().toLowerCase();
      const isKnownContact = Boolean(senderEmail && knownContactEmails.has(senderEmail));
      const check = classifyProactiveGmailCandidate(m, isKnownContact);
      if (!check.include) continue;

      candidates.push({
        id: m.id,
        from: m.from,
        fromEmail: m.fromEmail,
        subject: m.subject,
        receivedAt: m.receivedAt,
        snippet: m.snippet,
        isKnownContact,
        score: check.score,
      });
    }

    return candidates
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map(({ score: _score, ...rest }) => rest);
  }

  /**
   * Builds a daily morning briefing payload for today in the user's local timezone.
   * Returns null if already sent today OR if today has zero real highlights (never sends empty spam!).
   */
  buildMorningBriefingTrigger(
    userTimeZone?: string,
    upcomingMemoryLines: string[] = [],
    now = new Date(),
    activeTaskLines: string[] = []
  ): { key: string; todayItemsSummary: string } | null {
    const tz = sanitizeTimeZone(userTimeZone);
    const todayZ = getZonedParts(now, tz);
    const todayKey = `${todayZ.year}-${String(todayZ.month).padStart(2, '0')}-${String(todayZ.day).padStart(2, '0')}`;
    const key = `morning-brief-${todayKey}`;
    if (this.data.nudgedKeys.includes(key)) return null;

    const highlights: string[] = [];

    if (this.data.enabled.calendar) {
      for (const ev of this.data.events) {
        if (isPublicHolidayObservance(ev)) continue;
        const parsed = parseCalendarEventStart(ev, tz);
        if (!parsed || parsed.dateKey !== todayKey) continue;
        const win = formatCalendarEventWindow(ev.startIso || ev.start, ev.end, tz);
        highlights.push(`- Calendar: "${ev.title}" (${win}${ev.location ? `, at ${ev.location}` : ''})`);
        if (highlights.length >= 5) break;
      }
    }

    if (this.data.enabled.reminders) {
      for (const rem of this.data.reminders) {
        if (rem.done || !rem.dueAt) continue;
        const dt = new Date(rem.dueAt);
        if (Number.isNaN(dt.getTime())) continue;
        const rz = getZonedParts(dt, tz);
        const rKey = `${rz.year}-${String(rz.month).padStart(2, '0')}-${String(rz.day).padStart(2, '0')}`;
        if (rKey === todayKey) {
          highlights.push(`- Reminder: "${rem.title}" (${rem.due})`);
        }
      }
    }

    for (const line of upcomingMemoryLines.slice(0, 2)) {
      highlights.push(`- Personal date: ${line}`);
    }

    for (const taskLine of activeTaskLines.slice(0, 2)) {
      highlights.push(`- Active task: ${taskLine}`);
    }

    if (this.data.enabled.gmail && highlights.length < 7) {
      const recentNotable = this.findProactiveGmailCandidates(now, { maxAgeHours: 18, includeEvaluated: true })
        .filter((e) => e.isKnownContact || !isAutomatedContactEmail(e.fromEmail || ''))
        .slice(0, 2);
      for (const m of recentNotable) {
        highlights.push(`- Recent email from ${m.from}: "${m.subject}"`);
      }
    }

    if (highlights.length === 0) return null;
    return { key, todayItemsSummary: highlights.join('\n') };
  }

  /**
   * Detects real duplicate or explicitly flagged charges in Plaid transactions (last 7 days).
   * Strictly ignores routine "Pending" status tags, credits/refunds ("+$XX"), pending+posted pairs,
   * cross-account coincidences, and micro/transit/coffee repeats.
   */
  findProactiveFinanceTrigger(now = new Date()): { key: string; summary: string } | null {
    if (!this.data.enabled.plaid || !this.data.transactions.length) return null;
    const nowMs = now.getTime();
    const sevenDaysMs = 7 * 86_400_000;
    const isBenignPendingFlag = (flag?: string) => /^pending$/i.test((flag || '').trim());

    // 1. Explicit non-benign flagged transactions first (skip ordinary Plaid "Pending" tags!)
    for (const tx of this.data.transactions) {
      if (!tx.flag || isBenignPendingFlag(tx.flag)) continue;
      const key = `real-plaid-flag-${tx.id}`;
      if (this.data.nudgedKeys.includes(key)) continue;
      const txMs = Date.parse(tx.date);
      if (!Number.isNaN(txMs) && nowMs - txMs > sevenDaysMs) continue;
      return {
        key,
        summary: `Flagged bank/card transaction: ${tx.merchant} for ${tx.amount} on ${tx.date} (${tx.account}) — ${tx.flag}.`,
      };
    }

    // 2. Genuine posted duplicate debit/charge >= $15 within 48h on the SAME account (skip refunds/credits "+$XX" and Pending!)
    const parseChargeAmount = (raw: string): number | null => {
      const trimmed = (raw || '').trim();
      // Credits/refunds/deposits are formatted as "+$XX.XX" — never treat as a duplicate charge!
      if (/^[+-]/.test(trimmed)) return null;
      const cleaned = trimmed.replace(/[^0-9.]/g, '');
      if (!cleaned) return null;
      const n = Number(cleaned);
      return Number.isFinite(n) && n >= 15 ? n : null;
    };
    const ROUTINE_REPEAT_RE = /\b(uber|lyft|waymo|mta|bart|clipper|caltrain|parking|meter|toll|fastrak|starbucks|coffee|cafe|vending|atm)\b/i;

    const recentPosted = this.data.transactions.filter((tx) => {
      if (isBenignPendingFlag(tx.flag)) return false;
      const ms = Date.parse(tx.date);
      return !Number.isNaN(ms) && nowMs - ms <= sevenDaysMs && nowMs - ms >= -86_400_000;
    });

    for (let i = 0; i < recentPosted.length; i++) {
      const a = recentPosted[i];
      if (ROUTINE_REPEAT_RE.test(a.merchant)) continue;
      const amtA = parseChargeAmount(a.amount);
      if (amtA === null) continue;
      const normA = a.merchant.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (normA.length < 3) continue;
      const msA = Date.parse(a.date);

      for (let j = i + 1; j < recentPosted.length; j++) {
        const b = recentPosted[j];
        // Never match two transactions across different bank/card accounts!
        if ((a.account || '').trim().toLowerCase() !== (b.account || '').trim().toLowerCase()) continue;
        const amtB = parseChargeAmount(b.amount);
        if (amtB === null || Math.abs(amtA - amtB) > 0.005) continue;
        const normB = b.merchant.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (normA !== normB) continue;
        const msB = Date.parse(b.date);
        if (Math.abs(msA - msB) > 2 * 86_400_000) continue;
        const [d1, d2] = [a.date, b.date].sort();
        const acctKey = (a.account || 'acct').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
        const key = `real-plaid-dup-${acctKey}-${normA}-${amtA.toFixed(2)}-${d1}-${d2}`;
        if (this.data.nudgedKeys.includes(key)) continue;
        return {
          key,
          summary: `Possible duplicate charge spotted on ${a.account}: ${a.merchant} charged ${a.amount} twice (${d1} and ${d2}).`,
        };
      }
    }

    return null;
  }

  /**
   * Compact upcoming calendar summary passed into Gmail triage so Haven can cross-check conflicts!
   */
  getUpcomingCalendarBrief(userTimeZone?: string, limit = 10): string {
    if (!this.data.enabled.calendar || !this.data.events.length) return '';
    const tz = sanitizeTimeZone(userTimeZone);
    return this.data.events
      .filter((ev) => !isPublicHolidayObservance(ev))
      .slice(0, limit)
      .map((ev) => `- ${ev.title} | ${formatCalendarEventWindow(ev.startIso || ev.start, ev.end, tz)}${ev.location ? ` | ${ev.location}` : ''}`)
      .join('\n');
  }

  /**
   * Compact recent inbox summary passed into active task/goal follow-ups so Haven notices
   * when an email already updated or resolved an open task!
   * Redacts full snippet BEFORE slicing when `redactFn` is provided so partial tokens never leak!
   */
  getRecentInboxBrief(limit = 8, redactFn?: (s: string) => string): string {
    if (!this.data.enabled.gmail || !this.data.emails.length) return '';
    const safe = (v: string) => (redactFn ? redactFn(v) : v);
    return this.data.emails
      .slice(0, limit)
      .map(
        (m) =>
          `- From ${safe(m.from)}${m.fromEmail ? ` <${safe(m.fromEmail)}>` : ''} (${m.receivedAt}): "${safe(m.subject)}" — ${safe(m.snippet || '').slice(0, 140)}`
      )
      .join('\n');
  }

  /**
   * Legacy convenience wrapper kept for compatibility (delegates to due reminder + imminent/upcoming calendar).
   */
  findNextProactiveTrigger(userTimeZone?: string, now = new Date()): { key: string; summary: string } | null {
    const rem = this.findDueReminderTrigger(now);
    if (rem) return { key: rem.key, summary: rem.summary };
    const soon = this.findImminentCalendarTrigger(userTimeZone, now);
    if (soon) return { key: soon.key, summary: soon.summary };
    const prep = this.findUpcomingPrepCalendarTrigger(userTimeZone, now);
    if (prep) return { key: prep.key, summary: prep.summary };
    return null;
  }

  hasNudged(key: string): boolean {
    return this.data.nudgedKeys.includes(key);
  }

  markNudged(key: string) {
    if (!this.data.nudgedKeys.includes(key)) {
      this.data.nudgedKeys.push(key);
      if (this.data.nudgedKeys.length > 400) {
        this.data.nudgedKeys = this.data.nudgedKeys.slice(-400);
      }
      this.persist();
      this.emit();
    }
  }

  /**
   * Atomically marks multiple nudged/evaluation keys in ONE single encrypted write (respects Cloud Run GCS FUSE!).
   */
  markNudgedBatch(keys: string[]) {
    let changed = false;
    for (const key of keys) {
      if (key && !this.data.nudgedKeys.includes(key)) {
        this.data.nudgedKeys.push(key);
        changed = true;
      }
    }
    if (changed) {
      if (this.data.nudgedKeys.length > 400) {
        this.data.nudgedKeys = this.data.nudgedKeys.slice(-400);
      }
      this.persist();
      this.emit();
    }
  }

  /**
   * Atomically records a nudged key + proactive sent timestamp (and optional evaluated email ID)
   * in ONE single encrypted write to respect Cloud Run GCS FUSE's 1-write/sec limit.
   */
  markProactiveDelivered(key: string, evaluatedEmailIds: string[] = []) {
    if (!this.data.nudgedKeys.includes(key)) {
      this.data.nudgedKeys.push(key);
      if (this.data.nudgedKeys.length > 400) {
        this.data.nudgedKeys = this.data.nudgedKeys.slice(-400);
      }
    }
    if (evaluatedEmailIds.length) {
      const set = new Set(this.data.evaluatedEmailIds || []);
      for (const id of evaluatedEmailIds) {
        if (id) set.add(id);
      }
      this.data.evaluatedEmailIds = Array.from(set).slice(-250);
    }
    this.data.lastProactiveSentAt = new Date().toISOString();
    this.persist();
    this.emit();
  }

  markEmailsEvaluated(ids: string[]) {
    if (!ids.length) return;
    const set = new Set(this.data.evaluatedEmailIds || []);
    let changed = false;
    for (const id of ids) {
      if (id && !set.has(id)) {
        set.add(id);
        changed = true;
      }
    }
    if (changed) {
      this.data.evaluatedEmailIds = Array.from(set).slice(-250);
      this.persist();
    }
  }

  getLastGoogleBackgroundSyncMs(): number {
    return this.data.lastGoogleBackgroundSyncAt ? Date.parse(this.data.lastGoogleBackgroundSyncAt) || 0 : 0;
  }

  markGoogleBackgroundSynced() {
    this.data.lastGoogleBackgroundSyncAt = new Date().toISOString();
    this.persist();
  }

  getLastIcsBackgroundSyncMs(): number {
    return this.data.lastIcsBackgroundSyncAt ? Date.parse(this.data.lastIcsBackgroundSyncAt) || 0 : 0;
  }

  markIcsBackgroundSynced() {
    this.data.lastIcsBackgroundSyncAt = new Date().toISOString();
    this.persist();
  }

  getLastPlaidBackgroundSyncMs(): number {
    return this.data.lastPlaidBackgroundSyncAt ? Date.parse(this.data.lastPlaidBackgroundSyncAt) || 0 : 0;
  }

  markPlaidBackgroundSynced() {
    this.data.lastPlaidBackgroundSyncAt = new Date().toISOString();
    this.persist();
  }

  getLastProactiveSentMs(): number {
    return this.data.lastProactiveSentAt ? Date.parse(this.data.lastProactiveSentAt) || 0 : 0;
  }

  markProactiveSent() {
    this.data.lastProactiveSentAt = new Date().toISOString();
    this.persist();
  }

  toPromptContext(savedBankNames: string[] = [], userTimeZone?: string): string {
    const sections: string[] = [];
    const tz = sanitizeTimeZone(userTimeZone);

    if (this.data.enabled.calendar) {
      const isGoogleCal = Boolean(this.data.sourceLabels?.calendar?.includes('Google'));
      sections.push(
        `CALENDAR (${isGoogleCal ? 'connected via Google — can read, add, update/reschedule, and remove single or multiple events using [E#] refs' : 'connected view-only'} — all times converted to your local timezone ${tz} — ${this.data.sourceLabels?.calendar || 'live feed'}):\n` +
          (this.data.events.length
            ? this.data.events
                .slice(0, 35)
                .map((e, idx) => {
                  const humanWindow = formatCalendarEventWindow(e.startIso || e.start, e.end, tz);
                  const attBit = e.attendees?.length
                    ? ` | With: ${e.attendees
                        .slice(0, 4)
                        .map((a) => (a.name ? `${a.name} <${a.email}>` : a.email))
                        .join(', ')}`
                    : '';
                  return `- [E${idx + 1}] ${e.title} | ${humanWindow}${e.location ? ` | ${e.location}` : ''}${attBit}${e.notes ? ` (${e.notes.slice(0, 180)})` : ''}`;
                })
                .join('\n')
            : '(Connected — no upcoming events listed)')
      );
    }
    if (this.data.enabled.gmail) {
      sections.push(
        `GMAIL INBOX (connected via Google — can read, send, reply, and trash single or multiple emails using [M#] refs — ${this.data.sourceLabels?.gmail || 'live inbox'}):\n` +
          (this.data.emails.length
            ? this.data.emails
                .slice(0, 15)
                .map(
                  (m, idx) =>
                    `- [M${idx + 1}] ${m.from}${m.fromEmail ? ` <${m.fromEmail}>` : ''}: "${m.subject}" (${m.receivedAt})${m.snippet ? ` — ${m.snippet}` : ''}`
                )
                .join('\n')
            : '(Connected — inbox has no recent messages)')
      );
      const recentSent = (this.data.sentEmails || []).slice(0, 6);
      if (recentSent.length > 0) {
        sections.push(
          'RECENT SENT EMAILS (for context on who you recently emailed):\n' +
            recentSent
              .map((m) => `- To ${m.to || 'recipient'}: "${m.subject}" (${m.receivedAt})`)
              .join('\n')
        );
      }
    }
    const topContacts = this.getLearnedContacts().slice(0, 20);
    if (topContacts.length > 0) {
      sections.push(
        'KNOWN CONTACTS (learned automatically from your sent mail, inbox & calendar — use these exact addresses when the user says a first name or nickname; if two contacts match the same first name, ask which one!):\n' +
          topContacts
            .map((c) => {
              const freqParts: string[] = [];
              if (c.sentCount > 0) freqParts.push(`emailed ${c.sentCount}x`);
              if (c.calendarCount > 0) freqParts.push(`${c.calendarCount} cal`);
              if (c.receivedCount > 0 && c.sentCount === 0) freqParts.push(`${c.receivedCount} inbox`);
              return `- ${c.name} <${c.email}>${freqParts.length ? ` (${freqParts.join(', ')})` : ''}`;
            })
            .join('\n')
      );
    }
    if (this.data.enabled.plaid) {
      const acctLines = (this.data.accounts || []).map((a) => {
        const cur =
          typeof a.currentBalance === 'number'
            ? `$${a.currentBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : 'N/A';
        const avail =
          typeof a.availableBalance === 'number'
            ? `, available $${a.availableBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : '';
        const lim =
          typeof a.limit === 'number'
            ? `, limit $${a.limit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : '';
        const instPrefix = a.institution ? `${a.institution} · ` : '';
        const maskSuffix = a.mask ? ` (···${a.mask})` : '';
        const kind = a.subtype || a.type;
        return `- ${instPrefix}${a.name}${maskSuffix} [${kind}]: balance ${cur}${avail}${lim}`;
      });
      const holdingLines = (this.data.holdings || [])
        .filter((h) => typeof h?.value === 'number' && Number.isFinite(h.value) && typeof h?.quantity === 'number' && Number.isFinite(h.quantity))
        .slice(0, 35)
        .map((h) => {
          const sym = h.ticker ? `${h.ticker} (${h.name})` : h.name;
          const val = `$${h.value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
          const qty = Number.isInteger(h.quantity) ? String(h.quantity) : h.quantity.toFixed(4).replace(/\.?0+$/, '');
          const basis =
            typeof h.costBasis === 'number' && Number.isFinite(h.costBasis)
              ? `, cost basis $${h.costBasis.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
              : '';
          return `- ${h.account}: ${sym} — ${qty} shares, value ${val}${basis}`;
        });
      const txLines = this.data.transactions.map(
        (t) =>
          `- ${t.date}: ${t.merchant} ${t.amount} (${t.category}, ${t.account})${t.flag ? ` [FLAG: ${t.flag}]` : ''}`
      );
      if (acctLines.length > 0 || holdingLines.length > 0 || txLines.length > 0) {
        sections.push(
          `BANKS, CARDS & INVESTMENTS VIA PLAID (connected, read-only — ${this.data.sourceLabels?.plaid || 'Plaid'}):\n` +
            (acctLines.length ? `Accounts & Balances:\n${acctLines.join('\n')}\n` : '') +
            (holdingLines.length ? `Investment Holdings:\n${holdingLines.join('\n')}\n` : '') +
            (txLines.length
              ? `Recent Activity & Transactions:\n${txLines.join('\n')}`
              : 'Recent Activity & Transactions: (none synced yet)')
        );
      }
    }
    if (this.data.enabled.reminders && this.data.reminders.some((r) => !r.done)) {
      sections.push(
        'REMINDERS (saved on this device):\n' +
          this.data.reminders
            .filter((r) => !r.done)
            .map((r) => `- ${r.title} (Due: ${r.due})`)
            .join('\n')
      );
    }

    if (savedBankNames.length > 0 && !this.data.enabled.plaid) {
      sections.push(
        `SAVED BANKS ON THIS DEVICE (connected privately via browser session/vault — ready to check when asked):\n- ${savedBankNames.join('\n- ')}`
      );
    }

    const disconnected = (['calendar', 'gmail', 'plaid'] as ConnectorId[])
      .filter((id) => !this.data.enabled[id] && !(id === 'plaid' && savedBankNames.length > 0))
      .map((id) => `${id} (${CONNECTOR_META[id].name}: ${CONNECTOR_META[id].shortDesc})`);

    const connectedBlock = sections.length ? sections.join('\n\n') : '(No external apps connected yet)';
    const availableBlock = disconnected.length
      ? `NOT CONNECTED YET (do NOT invent data for these — offer to connect only if user asks for their personal data):\n- ${disconnected.join('\n- ')}`
      : '(Calendar, Email, and Banks connected)';

    return `${connectedBlock}\n\n${availableBlock}`;
  }
}
