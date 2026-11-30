import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import { formatCalendarEventWindow, sanitizeTimeZone } from './timeUtils.js';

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
}

export interface EmailSnippet {
  id: string;
  threadId?: string;
  from: string;
  fromEmail?: string;
  subject: string;
  receivedAt: string;
  snippet: string;
  actionable?: boolean;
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
  events: CalendarEvent[];
  emails: EmailSnippet[];
  accounts: BankAccount[];
  transactions: BankTransaction[];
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
    name: 'Banks & Cards',
    providerLabel: 'Private on-device website sign-in',
    shortDesc: 'Check balances, bills, subscriptions, and recent charges',
    permissionSummary: 'Connect your bank privately on this device. Haven always asks Yes or No before checking or taking any action.',
    accessLevel: 'Private & encrypted · Never moves money without your Yes',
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
    events: [],
    emails: [],
    accounts: [],
    transactions: [],
    reminders: [],
    contacts: [],
    driveFiles: [],
    prescriptions: [],
  };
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
        const reminders = (loaded.reminders || []).filter((r) => !FAKE_DEMO_IDS.has(r.id));
        const contacts = (loaded.contacts || []).filter((c) => !FAKE_DEMO_IDS.has(c.id));
        const driveFiles = (loaded.driveFiles || []).filter((d) => !FAKE_DEMO_IDS.has(d.id));
        const prescriptions = (loaded.prescriptions || []).filter((p) => !FAKE_DEMO_IDS.has(p.id));
        const sourceLabels = loaded.sourceLabels || {};

        const enabled: Record<ConnectorId, boolean> = {
          calendar: Boolean(loaded.enabled?.calendar && (events.length > 0 || sourceLabels.calendar || loaded.calendarIcsUrl)),
          gmail: Boolean(loaded.enabled?.gmail && (emails.length > 0 || sourceLabels.gmail)),
          plaid: Boolean(loaded.enabled?.plaid && (accounts.length > 0 || transactions.length > 0 || sourceLabels.plaid)),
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
          events,
          emails,
          accounts,
          transactions,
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
        return this.data.transactions.length;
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
    } else if (id === 'gmail') {
      this.data.emails = [];
    } else if (id === 'plaid') {
      this.data.accounts = [];
      this.data.transactions = [];
    } else if (id === 'reminders') {
      this.data.reminders = [];
    }
    this.persist();
    this.emit();
    return this.getSnapshot();
  }

  connectRealCalendar(events: CalendarEvent[], sourceLabel: string, icsUrl?: string): ConnectorsSnapshot {
    this.data.events = events;
    this.data.enabled.calendar = true;
    this.data.connectedAt.calendar = new Date().toISOString();
    this.data.sourceLabels = { ...(this.data.sourceLabels || {}), calendar: sourceLabel };
    if (icsUrl) this.data.calendarIcsUrl = icsUrl;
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

  replaceRealGoogleData(
    events: CalendarEvent[],
    emails: EmailSnippet[],
    accountEmail?: string,
    options?: { forceCalendar?: boolean }
  ) {
    const labelSuffix = accountEmail ? ` (${accountEmail})` : '';
    const hasAppleIcs = Boolean(
      this.data.calendarIcsUrl &&
        this.data.sourceLabels?.calendar &&
        !this.data.sourceLabels.calendar.includes('Google')
    );
    // Preserve user's Apple iCloud Calendar during routine Gmail/Google background syncs unless explicitly connecting Google Calendar!
    if (!hasAppleIcs || options?.forceCalendar) {
      this.data.events = events;
      this.data.enabled.calendar = true;
      this.data.connectedAt.calendar = this.data.connectedAt.calendar || new Date().toISOString();
      this.data.sourceLabels = {
        ...(this.data.sourceLabels || {}),
        calendar: `Google Calendar${labelSuffix}`,
      };
      if (options?.forceCalendar) delete this.data.calendarIcsUrl;
    }

    this.data.emails = emails;
    this.data.enabled.gmail = true;
    this.data.connectedAt.gmail = this.data.connectedAt.gmail || new Date().toISOString();
    this.data.sourceLabels = {
      ...(this.data.sourceLabels || {}),
      gmail: `Gmail${labelSuffix}`,
    };
    this.persist();
    this.emit();
  }

  getBankAccounts(): BankAccount[] {
    return [...(this.data.accounts || [])];
  }

  replaceRealPlaidData(
    accounts: BankAccount[],
    transactions: BankTransaction[],
    institutionNames: string[] = []
  ) {
    const cleanInsts = Array.from(new Set(institutionNames.map((n) => n.trim()).filter(Boolean)));
    const sourceLabel = cleanInsts.length
      ? `${cleanInsts.join(', ')} (${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'})`
      : accounts.length
        ? `Plaid (${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'})`
        : 'Plaid Bank Link';
    this.data.accounts = accounts;
    this.data.transactions = transactions;
    this.data.enabled.plaid = true;
    this.data.connectedAt.plaid = new Date().toISOString();
    this.data.sourceLabels = { ...(this.data.sourceLabels || {}), plaid: sourceLabel };
    this.persist();
    this.emit();
  }

  replaceRealTransactions(transactions: BankTransaction[], sourceLabel = 'Plaid Bank Link') {
    this.data.transactions = transactions;
    this.data.enabled.plaid = true;
    this.data.connectedAt.plaid = new Date().toISOString();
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
   * Finds concrete un-nudged proactive opportunities STRICTLY from REAL personal user data:
   * 1. Due Reminders saved on this device (fires within 15 minutes of dueAt or when overdue)
   * 2. Upcoming personal calendar events (within next 24h, skipping public holiday observances)
   */
  findNextProactiveTrigger(userTimeZone?: string): { key: string; summary: string } | null {
    const nowMs = Date.now();
    const tz = sanitizeTimeZone(userTimeZone);

    // 1. Check user-set Reminders first so every reminder actually notifies when due!
    if (this.data.enabled.reminders && this.data.reminders.length > 0) {
      for (const rem of this.data.reminders) {
        if (rem.done || !rem.dueAt) continue;
        const dueMs = new Date(rem.dueAt).getTime();
        if (Number.isNaN(dueMs)) continue;
        // Trigger from 15 minutes before due time up to 12 hours after (if device was asleep)
        if (dueMs <= nowMs + 15 * 60_000 && dueMs >= nowMs - 12 * 60 * 60_000) {
          const key = `real-rem-${rem.id}`;
          if (!this.data.nudgedKeys.includes(key)) {
            return {
              key,
              summary: `Reminder due now: "${rem.title}" (scheduled for ${rem.due}).`,
            };
          }
        }
      }
    }

    // 2. Check ALL real upcoming personal calendar events (within next 24 hours, skip observances)
    if (this.data.enabled.calendar && this.data.events.length > 0) {
      for (const ev of this.data.events) {
        if (/\b(observance|public holiday|holidays in|national holiday)\b/i.test(ev.notes || '')) continue;
        const key = `real-cal-${ev.id}`;
        if (this.data.nudgedKeys.includes(key)) continue;
        const startMs = new Date(ev.startIso || ev.start).getTime();
        if (Number.isNaN(startMs)) continue;
        // Only proactively nudge events happening within the next 24 hours (not weeks away!)
        if (startMs < nowMs - 60 * 60_000 || startMs > nowMs + 24 * 60 * 60_000) continue;
        const humanWindow = formatCalendarEventWindow(ev.startIso || ev.start, ev.end, tz);
        return {
          key,
          summary: `Your connected calendar has an upcoming event: "${ev.title}" on ${humanWindow}${ev.location ? ` at ${ev.location}` : ''}.`,
        };
      }
    }
    return null;
  }

  markNudged(key: string) {
    if (!this.data.nudgedKeys.includes(key)) {
      this.data.nudgedKeys.push(key);
      this.persist();
      this.emit();
    }
  }

  toPromptContext(savedBankNames: string[] = [], userTimeZone?: string): string {
    const sections: string[] = [];
    const tz = sanitizeTimeZone(userTimeZone);

    if (this.data.enabled.calendar) {
      const isGoogleCal = Boolean(this.data.sourceLabels?.calendar?.includes('Google'));
      sections.push(
        `CALENDAR (${isGoogleCal ? 'connected via Google — can read, add, and remove events' : 'connected view-only'} — all times converted to your local timezone ${tz} — ${this.data.sourceLabels?.calendar || 'live feed'}):\n` +
          (this.data.events.length
            ? this.data.events
                .map((e) => {
                  const humanWindow = formatCalendarEventWindow(e.startIso || e.start, e.end, tz);
                  return `- ${e.title} | ${humanWindow}${e.location ? ` | ${e.location}` : ''}${e.notes ? ` (${e.notes})` : ''}`;
                })
                .join('\n')
            : '(Connected — no upcoming events listed)')
      );
    }
    if (this.data.enabled.gmail) {
      sections.push(
        `GMAIL (connected via Google — can read, send, reply, and delete emails — ${this.data.sourceLabels?.gmail || 'live inbox'}):\n` +
          (this.data.emails.length
            ? this.data.emails
                .map(
                  (m) =>
                    `- ${m.from}${m.fromEmail ? ` <${m.fromEmail}>` : ''}: "${m.subject}" (${m.receivedAt})${m.snippet ? ` — ${m.snippet}` : ''}`
                )
                .join('\n')
            : '(Connected — inbox has no recent messages)')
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
      const txLines = this.data.transactions.map(
        (t) =>
          `- ${t.date}: ${t.merchant} ${t.amount} (${t.category}, ${t.account})${t.flag ? ` [FLAG: ${t.flag}]` : ''}`
      );
      if (acctLines.length > 0 || txLines.length > 0) {
        sections.push(
          `BANK & CARDS VIA PLAID (connected, read-only — ${this.data.sourceLabels?.plaid || 'Plaid'}):\n` +
            (acctLines.length ? `Accounts & Balances:\n${acctLines.join('\n')}\n` : '') +
            (txLines.length
              ? `Recent Transactions:\n${txLines.join('\n')}`
              : 'Recent Transactions: (none synced yet)')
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
