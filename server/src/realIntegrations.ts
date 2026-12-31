import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import {
  isAutomatedContactEmail,
  isHavenPasswordResetEmail,
  parseAddressHeaderList,
  type BankAccount,
  type BankTransaction,
  type CalendarEvent,
  type EmailSnippet,
  type InvestmentHolding,
} from './connectors.js';
import { decryptAesGcmJson, encryptAesGcmJson, writeFileSafe } from './cryptoHelper.js';
import { sanitizeTimeZone, zonedWallClockToDate } from './timeUtils.js';

interface GoogleOAuthTokenRecord {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  email?: string;
}

const GOOGLE_TOKEN_SALT = 'haven-google-oauth-salt-v1';

function googleTokenFile(dataDir: string = process.cwd()): string {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  return path.resolve(dataDir, '.haven-google-oauth.enc');
}

function saveGoogleTokens(record: GoogleOAuthTokenRecord, dataDir: string = process.cwd()): void {
  writeFileSafe(googleTokenFile(dataDir), encryptAesGcmJson(record, GOOGLE_TOKEN_SALT));
}

function loadGoogleTokens(dataDir: string = process.cwd()): GoogleOAuthTokenRecord | null {
  try {
    const file = googleTokenFile(dataDir);
    if (!fs.existsSync(file)) return null;
    return decryptAesGcmJson<GoogleOAuthTokenRecord>(fs.readFileSync(file, 'utf8'), GOOGLE_TOKEN_SALT);
  } catch {
    return null;
  }
}

export function hasGoogleOAuthTokens(dataDir: string = process.cwd()): boolean {
  const rec = loadGoogleTokens(dataDir);
  return Boolean(rec && (rec.accessToken || rec.refreshToken));
}

export function getConnectedGoogleEmail(dataDir: string = process.cwd()): string | null {
  return loadGoogleTokens(dataDir)?.email || null;
}

export function clearGoogleOAuthTokens(dataDir: string = process.cwd()): void {
  try {
    const file = googleTokenFile(dataDir);
    const rec = loadGoogleTokens(dataDir);
    if (rec?.accessToken) {
      void fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(rec.accessToken)}`, {
        method: 'POST',
      }).catch(() => {});
    }
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {
    // ignore
  }
}

export async function getValidGoogleAccessToken(dataDir: string = process.cwd()): Promise<string> {
  const rec = loadGoogleTokens(dataDir);
  if (!rec) {
    throw new Error('Google is not connected yet. Sign in with Google first.');
  }
  if (rec.accessToken && rec.expiresAt > Date.now() + 90_000) {
    return rec.accessToken;
  }
  if (!rec.refreshToken) {
    if (rec.accessToken) return rec.accessToken;
    throw new Error('Google session expired — please sign in with Google again.');
  }
  const clientId = process.env.GOOGLE_CLIENT_ID || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth keys are missing in server .env.');
  }
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: rec.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) {
    throw new Error(`Could not refresh Google session (${res.status}) — please sign in with Google again.`);
  }
  const data = (await res.json()) as { access_token: string; expires_in?: number };
  const next: GoogleOAuthTokenRecord = {
    ...rec,
    accessToken: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 3500) * 1000,
  };
  saveGoogleTokens(next, dataDir);
  return next.accessToken;
}

export interface IntegrationReadiness {
  googleConfigured: boolean;
  googleRedirectUri: string;
  plaidConfigured: boolean;
  plaidEnv: string;
  lanUrls: string[];
  publicUrl: string | null;
}

export function getGoogleRedirectUri(port: number, publicBaseOverride?: string): string {
  const base = (publicBaseOverride || process.env.PUBLIC_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');
  return `${base}/api/oauth/google/callback`;
}

export function saveEnvVarsLocally(updates: Record<string, string>): void {
  const envPath = path.resolve(process.cwd(), '.env');
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const lines = existing ? existing.split(/\r?\n/) : [];
  const remaining = new Map<string, string>();
  for (const [k, v] of Object.entries(updates)) {
    const cleanVal = v.replace(/[\r\n]/g, '').trim();
    if (!cleanVal) continue;
    process.env[k] = cleanVal;
    remaining.set(k, cleanVal);
  }
  const nextLines = lines.map((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m && remaining.has(m[1])) {
      const val = remaining.get(m[1])!;
      remaining.delete(m[1]);
      return `${m[1]}=${val}`;
    }
    return line;
  });
  for (const [k, v] of remaining.entries()) {
    nextLines.push(`${k}=${v}`);
  }
  const finalBody = nextLines.filter((l, i, arr) => i < arr.length - 1 || l.trim() !== '').join('\n') + '\n';
  fs.writeFileSync(envPath, finalBody, { mode: 0o600 });
}

export function getLanUrls(port: number): string[] {
  const nets = os.networkInterfaces();
  const urls: string[] = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const addr of list) {
      if (addr.family === 'IPv4' && !addr.internal) {
        urls.push(`http://${addr.address}:${port}`);
      }
    }
  }
  return urls;
}

export function getIntegrationReadiness(port: number, publicBaseOverride?: string): IntegrationReadiness {
  const resolvedPublic = (publicBaseOverride || process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '') || null;
  return {
    googleConfigured: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    googleRedirectUri: getGoogleRedirectUri(port, resolvedPublic || undefined),
    plaidConfigured: Boolean(process.env.PLAID_CLIENT_ID && process.env.PLAID_SECRET),
    plaidEnv: process.env.PLAID_ENV || 'sandbox',
    lanUrls: getLanUrls(port),
    publicUrl: resolvedPublic,
  };
}

function plaidBaseUrl(): string {
  const env = (process.env.PLAID_ENV || 'sandbox').toLowerCase();
  if (env === 'production') return 'https://production.plaid.com';
  return 'https://sandbox.plaid.com';
}

export function buildGoogleOAuthUrl(baseUrl: string, state?: string): string | null {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) return null;
  const redirectUri = `${baseUrl.replace(/\/+$/, '')}/api/oauth/google/callback`;
  // Full official read + write scopes so Haven can read & create/update/delete Calendar events
  // AND read, send, reply, and trash/delete Gmail messages (always asking Yes/No first!)
  const scopes = [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/userinfo.profile',
  ].join(' ');
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    scope: scopes,
    ...(state ? { state } : {}),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export interface GoogleSyncResult {
  email?: string;
  events: CalendarEvent[];
  emails: EmailSnippet[];
  sentEmails: EmailSnippet[];
  calendarOk: boolean;
  inboxOk: boolean;
  sentOk: boolean;
}

async function fetchGoogleCalendarAndGmailWithToken(
  accessToken: string,
  userTimeZone?: string
): Promise<GoogleSyncResult> {
  const authHeader = { Authorization: `Bearer ${accessToken}` };
  const tz = sanitizeTimeZone(userTimeZone);

  // Fetch userinfo, upcoming 40 calendar events (with attendees!), recent Inbox AND Sent Gmail messages in parallel!
  const [infoRes, calRes, inboxListRes, sentListRes] = await Promise.all([
    fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: authHeader,
      signal: AbortSignal.timeout(10000),
    }).catch(() => null),
    fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(
        new Date().toISOString()
      )}&timeZone=${encodeURIComponent(tz)}&maxResults=40&singleEvents=true&orderBy=startTime`,
      { headers: authHeader, signal: AbortSignal.timeout(12000) }
    ).catch(() => null),
    fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=16&q=in:inbox', {
      headers: authHeader,
      signal: AbortSignal.timeout(12000),
    }).catch(() => null),
    fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=22&q=in:sent', {
      headers: authHeader,
      signal: AbortSignal.timeout(12000),
    }).catch(() => null),
  ]);

  // Surface revoked/expired/insufficient-scope OAuth tokens immediately instead of wiping cached data!
  for (const r of [infoRes, calRes, inboxListRes, sentListRes]) {
    if (r && (r.status === 401 || r.status === 403)) {
      throw new Error(`Google sign-in expired or permissions revoked (${r.status})`);
    }
  }

  let email: string | undefined;
  if (infoRes?.ok) {
    try {
      const info = (await infoRes.json()) as { email?: string };
      if (info.email) email = info.email;
    } catch {
      // non-fatal
    }
  }

  let calendarOk = false;
  const events: CalendarEvent[] = [];
  if (calRes?.ok) {
    try {
      const calJson = (await calRes.json()) as {
        items?: Array<{
          id: string;
          summary?: string;
          start?: { dateTime?: string; date?: string };
          end?: { dateTime?: string; date?: string };
          location?: string;
          description?: string;
          created?: string;
          updated?: string;
          organizer?: { email?: string; displayName?: string; self?: boolean };
          attendees?: Array<{
            email?: string;
            displayName?: string;
            self?: boolean;
            resource?: boolean;
            responseStatus?: 'needsAction' | 'declined' | 'tentative' | 'accepted';
          }>;
        }>;
      };
      for (const ev of calJson.items || []) {
        const rawStart = ev.start?.dateTime || ev.start?.date || '';
        const selfAttendee = (ev.attendees || []).find((a) => a.self);
        const selfResponseStatus = selfAttendee?.responseStatus;
        const organizerSelf = typeof ev.organizer?.self === 'boolean' ? ev.organizer.self : undefined;
        const organizerEmail = ev.organizer?.email?.trim().toLowerCase() || undefined;
        const attendees = (ev.attendees || [])
          .filter((a) => a.email && !a.self && !a.resource && !isAutomatedContactEmail(a.email))
          .slice(0, 10)
          .map((a) => ({
            email: a.email!.trim().toLowerCase(),
            ...(a.displayName?.trim() ? { name: a.displayName.trim() } : {}),
          }));
        events.push({
          id: ev.id,
          title: ev.summary || 'Untitled event',
          start: rawStart,
          startIso: rawStart || undefined,
          end: ev.end?.dateTime || ev.end?.date || '',
          location: ev.location,
          notes: ev.description?.replace(/\s+/g, ' ').trim().slice(0, 220),
          ...(attendees.length ? { attendees } : {}),
          ...(organizerSelf !== undefined ? { organizerSelf } : {}),
          ...(organizerEmail ? { organizerEmail } : {}),
          ...(selfResponseStatus ? { selfResponseStatus } : {}),
          ...(ev.created ? { createdAt: ev.created } : {}),
          ...(ev.updated ? { updatedAt: ev.updated } : {}),
        });
      }
      calendarOk = true;
    } catch {
      calendarOk = false;
    }
  } else if (calRes) {
    console.warn(`[Google OAuth] Calendar API returned ${calRes.status}`);
  }

  const fetchGmailMetadataBatch = async (
    listRes: Response | null,
    limit: number,
    direction: 'inbox' | 'sent'
  ): Promise<{ ok: boolean; items: EmailSnippet[] }> => {
    if (!listRes?.ok) return { ok: false, items: [] };
    const out: EmailSnippet[] = [];
    try {
      const listJson = (await listRes.json()) as { messages?: Array<{ id: string; threadId?: string }> };
      const topMsgs = (listJson.messages || []).slice(0, limit);
      const details = await Promise.all(
        topMsgs.map(async (m) => {
          try {
            const detailRes = await fetch(
              `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Id&metadataHeaders=Auto-Submitted&metadataHeaders=Precedence`,
              { headers: authHeader, signal: AbortSignal.timeout(10000) }
            );
            if (!detailRes.ok) return null;
            return (await detailRes.json()) as {
              id: string;
              threadId?: string;
              labelIds?: string[];
              internalDate?: string;
              snippet?: string;
              payload?: { headers?: Array<{ name: string; value: string }> };
            };
          } catch {
            return null;
          }
        })
      );
      for (const d of details) {
        if (!d) continue;
        const hdr = (name: string) =>
          d.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
        const rawFrom = hdr('From');
        const emailMatch = rawFrom.match(/<([^>]+)>/) || rawFrom.match(/([^\s<>]+@[^\s<>]+)/);
        const fromEmail = emailMatch?.[1]?.trim() || undefined;
        const fromDisplay = rawFrom.replace(/<[^>]+>/g, '').replace(/"/g, '').trim() || fromEmail || 'Unknown sender';
        const rawTo = [hdr('To'), hdr('Cc')].filter(Boolean).join(', ');
        const rawDate = hdr('Date');
        const parsedHeaderMs = rawDate ? Date.parse(rawDate) : Number.NaN;
        const internalMs = d.internalDate && /^\d+$/.test(d.internalDate) ? Number(d.internalDate) : Number.NaN;
        const parsedMs = !Number.isNaN(parsedHeaderMs) ? parsedHeaderMs : internalMs;
        const receivedAtIso = !Number.isNaN(parsedMs) ? new Date(parsedMs).toISOString() : undefined;
        const receivedAt = !Number.isNaN(parsedMs)
          ? new Date(parsedMs).toLocaleString('en-US', {
              timeZone: tz,
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            })
          : rawDate.slice(0, 24);
        const labelIds = Array.isArray(d.labelIds)
          ? d.labelIds.filter((l): l is string => typeof l === 'string' && l.length > 0).slice(0, 16)
          : undefined;
        const isUnread = labelIds ? labelIds.includes('UNREAD') : undefined;
        const listUnsub = hdr('List-Unsubscribe').trim();
        const listId = hdr('List-Id').trim();
        const autoSub = hdr('Auto-Submitted').trim().toLowerCase();
        const precedence = hdr('Precedence').trim().toLowerCase();
        const isListOrBulk = Boolean(
          listUnsub ||
            listId ||
            (autoSub && autoSub !== 'no') ||
            /\b(bulk|list|junk|auto_reply)\b/i.test(precedence)
        );
        out.push({
          id: d.id,
          threadId: d.threadId,
          from: fromDisplay,
          fromEmail,
          ...(rawTo ? { to: rawTo.slice(0, 320) } : {}),
          direction,
          subject: hdr('Subject') || '(No subject)',
          receivedAt,
          ...(receivedAtIso ? { receivedAtIso } : {}),
          snippet: d.snippet || '',
          actionable: direction === 'inbox',
          ...(labelIds?.length ? { labelIds } : {}),
          ...(typeof isUnread === 'boolean' ? { isUnread } : {}),
          ...(isListOrBulk ? { isListOrBulk: true } : {}),
        });
      }
      return { ok: true, items: out };
    } catch {
      return { ok: false, items: [] };
    }
  };

  const [inboxBatch, sentBatch] = await Promise.all([
    fetchGmailMetadataBatch(inboxListRes, 15, 'inbox'),
    fetchGmailMetadataBatch(sentListRes, 20, 'sent'),
  ]);

  if (!calendarOk && !inboxBatch.ok && !sentBatch.ok) {
    throw new Error('Could not reach Google Calendar or Gmail right now');
  }

  return {
    email,
    events,
    emails: inboxBatch.items,
    sentEmails: sentBatch.items,
    calendarOk,
    inboxOk: inboxBatch.ok,
    sentOk: sentBatch.ok,
  };
}

export async function exchangeGoogleAuthCode(
  code: string,
  baseUrl: string,
  dataDir: string = process.cwd(),
  userTimeZone?: string
): Promise<GoogleSyncResult> {
  const clientId = process.env.GOOGLE_CLIENT_ID || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
  const redirectUri = `${baseUrl.replace(/\/+$/, '')}/api/oauth/google/callback`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  if (!tokenRes.ok) {
    const errBody = await tokenRes.text().catch(() => '');
    console.error(`[Google OAuth] Token exchange failed (${tokenRes.status}) for redirect_uri=${redirectUri}`);
    throw new Error(`Google token exchange failed (${tokenRes.status}): ${errBody.slice(0, 180)}`);
  }
  const tokenData = (await tokenRes.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };
  const prev = loadGoogleTokens(dataDir);
  // Save tokens IMMEDIATELY before syncing Calendar/Gmail so a transient API error can never lose them!
  const initialRecord: GoogleOAuthTokenRecord = {
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token || prev?.refreshToken,
    expiresAt: Date.now() + (tokenData.expires_in || 3500) * 1000,
    email: prev?.email,
  };
  saveGoogleTokens(initialRecord, dataDir);

  const synced = await fetchGoogleCalendarAndGmailWithToken(tokenData.access_token, userTimeZone);
  if (synced.email && synced.email !== initialRecord.email) {
    saveGoogleTokens({ ...initialRecord, email: synced.email }, dataDir);
  }
  console.log(
    `[Google OAuth] Connected ${synced.email || 'account'} (${synced.events.length} events, ${synced.emails.length} emails)`
  );
  return synced;
}

export async function syncGoogleCalendarAndGmail(
  dataDir: string = process.cwd(),
  userTimeZone?: string
): Promise<GoogleSyncResult> {
  const token = await getValidGoogleAccessToken(dataDir);
  return fetchGoogleCalendarAndGmailWithToken(token, userTimeZone);
}

export async function createGoogleCalendarEvent(
  params: {
    title: string;
    startIso: string;
    endIso: string;
    location?: string;
    notes?: string;
    attendees?: string[];
  },
  dataDir: string = process.cwd(),
  userTimeZone?: string
): Promise<CalendarEvent> {
  const token = await getValidGoogleAccessToken(dataDir);
  const timeZone = sanitizeTimeZone(userTimeZone);
  const validAttendees = (params.attendees || [])
    .map((e) => e.trim().toLowerCase())
    .filter((e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e));
  const res = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      summary: params.title,
      ...(params.location ? { location: params.location } : {}),
      ...(params.notes ? { description: params.notes } : {}),
      ...(validAttendees.length ? { attendees: validAttendees.map((email) => ({ email })) } : {}),
      start: { dateTime: params.startIso, timeZone },
      end: { dateTime: params.endIso, timeZone },
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Could not add event to Google Calendar (${res.status}): ${errText.slice(0, 160)}`);
  }
  const ev = (await res.json()) as {
    id: string;
    summary?: string;
    start?: { dateTime?: string; date?: string };
    end?: { dateTime?: string; date?: string };
    location?: string;
    description?: string;
  };
  return {
    id: ev.id,
    title: ev.summary || params.title,
    start: ev.start?.dateTime || ev.start?.date || params.startIso,
    end: ev.end?.dateTime || ev.end?.date || params.endIso,
    location: ev.location || params.location,
    notes: ev.description?.slice(0, 220),
  };
}

export async function updateGoogleCalendarEvent(
  eventId: string,
  patch: {
    title?: string;
    startIso?: string;
    endIso?: string;
    allDayStartDate?: string;
    allDayEndDate?: string;
    location?: string;
    notes?: string;
    addAttendees?: string[];
  },
  dataDir: string = process.cwd(),
  userTimeZone?: string
): Promise<CalendarEvent> {
  const token = await getValidGoogleAccessToken(dataDir);
  const timeZone = sanitizeTimeZone(userTimeZone);
  const eventUrl = `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`;

  // Fetch live event first when updating times or adding attendees so we preserve existing rooms, self, >10 guests,
  // RSVP statuses, and cleanly transition all-day <-> timed events!
  type RawGoogleCalEvent = {
    start?: { dateTime?: string; date?: string };
    end?: { dateTime?: string; date?: string };
    attendees?: Array<Record<string, unknown> & { email?: string }>;
  };
  let existingEvent: RawGoogleCalEvent | null = null;
  if ((patch.addAttendees && patch.addAttendees.length > 0) || patch.startIso || patch.allDayStartDate) {
    const getRes = await fetch(eventUrl, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (getRes?.ok) {
      existingEvent = (await getRes.json()) as RawGoogleCalEvent;
    } else if (patch.addAttendees?.length) {
      throw new Error(`Could not load existing calendar invitees before updating (${getRes?.status || 'network error'})`);
    }
  }

  const body: Record<string, unknown> = {};
  if (patch.title) body.summary = patch.title;
  if (patch.location !== undefined) body.location = patch.location;
  if (patch.notes !== undefined) body.description = patch.notes;
  if (patch.allDayStartDate && patch.allDayEndDate) {
    body.start = { date: patch.allDayStartDate, dateTime: null };
    body.end = { date: patch.allDayEndDate, dateTime: null };
  } else if (patch.startIso && patch.endIso) {
    const wasAllDay = Boolean(existingEvent?.start?.date && !existingEvent?.start?.dateTime);
    body.start = wasAllDay
      ? { dateTime: patch.startIso, timeZone, date: null }
      : { dateTime: patch.startIso, timeZone };
    body.end = wasAllDay
      ? { dateTime: patch.endIso, timeZone, date: null }
      : { dateTime: patch.endIso, timeZone };
  }
  if (patch.addAttendees?.length) {
    const existingList = Array.isArray(existingEvent?.attendees) ? [...existingEvent.attendees] : [];
    const existingSet = new Set(
      existingList
        .map((a) => (typeof a.email === 'string' ? a.email.trim().toLowerCase() : ''))
        .filter(Boolean)
    );
    const validNew = patch.addAttendees
      .map((e) => e.trim().toLowerCase())
      .filter((e) => /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/i.test(e))
      .filter((e) => !existingSet.has(e));
    if (validNew.length) {
      body.attendees = [...existingList, ...validNew.map((email) => ({ email }))];
    }
  }

  const res = await fetch(eventUrl, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Could not update calendar event (${res.status}): ${errText.slice(0, 160)}`);
  }
  const ev = (await res.json()) as {
    id: string;
    summary?: string;
    start?: { dateTime?: string; date?: string };
    end?: { dateTime?: string; date?: string };
    location?: string;
    description?: string;
  };
  return {
    id: ev.id,
    title: ev.summary || patch.title || 'Event',
    start: ev.start?.dateTime || ev.start?.date || patch.startIso || patch.allDayStartDate || '',
    end: ev.end?.dateTime || ev.end?.date || patch.endIso || patch.allDayEndDate || '',
    location: ev.location ?? patch.location,
    notes: ev.description?.slice(0, 220),
  };
}

function scoreGmailContactMatch(name: string, email: string, qTokens: string[]): number {
  if (!qTokens.length) return 0;
  const emailLocal = (email.split('@')[0] || '').toLowerCase();
  const compactLocal = emailLocal.replace(/[._-]+/g, '');
  const compactQ = qTokens.join('');
  const contactWords = `${name} ${emailLocal}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  // 1. Exact concatenated handle match (e.g. "Sarah Evan Mitchell" -> "sarahevanmitchell@gmail.com")
  if (qTokens.length >= 2 && compactQ.length >= 4 && compactLocal === compactQ) {
    return 110;
  }
  // 2. Exact word / word-prefix match across every token ("Al" requires full word so "Walter" never matches)
  if (qTokens.every((tok) => contactWords.some((w) => (tok.length <= 2 ? w === tok : w.startsWith(tok))))) {
    return 95;
  }
  // 3. Multi-token contiguous handle match (e.g. "Evan Mitchell" inside "sarahevanmitchell")
  if (qTokens.length >= 2 && compactQ.length >= 5 && compactLocal.includes(compactQ)) {
    return 90;
  }
  // 4. Every token matches either a word/prefix OR a >=4-char segment inside a concatenated email local-part
  //    (e.g. "Evan" or "Sarah Evan Mitchell" against "Sarah Mitchell <sarahevanmitchell@gmail.com>")
  if (
    qTokens.every(
      (tok) =>
        contactWords.some((w) => (tok.length <= 2 ? w === tok : w.startsWith(tok))) ||
        (tok.length >= 4 && compactLocal.includes(tok))
    )
  ) {
    return qTokens.length >= 2 ? 82 : 70;
  }
  return 0;
}

/**
 * Searches the user's wider Gmail history (Sent + Inbox + All Mail) for a real person's email address
 * when they aren't already in the top cached Learned Contacts — including concatenated email handles
 * like `sarahevanmitchell@gmail.com` that Gmail's prefix-only tokenizer misses on infix queries like "Evan".
 */
export async function searchGmailForContact(
  personQuery: string,
  dataDir: string = process.cwd()
): Promise<Array<{ name: string; email: string; count: number }>> {
  const cleanQ = personQuery.replace(/["'<>]/g, ' ').trim();
  if (cleanQ.length < 2) return [];
  try {
    const token = await getValidGoogleAccessToken(dataDir);
    const selfEmail = (getConnectedGoogleEmail(dataDir) || '').toLowerCase();
    const authHeader = { Authorization: `Bearer ${token}` };
    const qTokens = cleanQ
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(
        (t) =>
          t.length >= 2 &&
          !['email', 'mail', 'gmail', 'address', 'contact', 'inbox', 'sent', 'from', 'to', 'for', 'the', 'her', 'his', 'their'].includes(
            t
          )
      );
    if (!qTokens.length) return [];

    const inspectedMsgIds = new Set<string>();
    const hits = new Map<string, { name: string; email: string; count: number; score: number }>();

    const fetchMessageIds = async (gmailQuery: string | null, maxResults: number): Promise<string[]> => {
      try {
        const url = gmailQuery
          ? `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${maxResults}&q=${encodeURIComponent(gmailQuery)}`
          : `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${maxResults}`;
        const r = await fetch(url, { headers: authHeader, signal: AbortSignal.timeout(7000) });
        if (!r.ok) return [];
        const j = (await r.json()) as { messages?: Array<{ id: string }> };
        return (j.messages || []).map((m) => m.id).filter(Boolean);
      } catch {
        return [];
      }
    };

    const inspectBatch = async (rawIds: string[], cap: number): Promise<void> => {
      const freshIds: string[] = [];
      for (const id of rawIds) {
        if (!inspectedMsgIds.has(id) && freshIds.length < cap) {
          inspectedMsgIds.add(id);
          freshIds.push(id);
        }
      }
      if (!freshIds.length) return;
      const details = await Promise.all(
        freshIds.map(async (id) => {
          try {
            const r = await fetch(
              `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Reply-To`,
              { headers: authHeader, signal: AbortSignal.timeout(7000) }
            );
            if (!r.ok) return null;
            return (await r.json()) as { payload?: { headers?: Array<{ name: string; value: string }> } };
          } catch {
            return null;
          }
        })
      );

      for (const d of details) {
        if (!d) continue;
        const hdrs = (d.payload?.headers || []).map((h) => h.value).join(', ');
        for (const parsed of parseAddressHeaderList(hdrs)) {
          if (parsed.email === selfEmail || isAutomatedContactEmail(parsed.email)) continue;
          const matchScore = scoreGmailContactMatch(parsed.name || '', parsed.email, qTokens);
          if (matchScore <= 0) continue;
          const prev = hits.get(parsed.email);
          if (prev) {
            prev.count += 1;
            prev.score = Math.max(prev.score, matchScore);
            if (!prev.name && parsed.name) prev.name = parsed.name;
          } else {
            hits.set(parsed.email, {
              name: parsed.name || parsed.email,
              email: parsed.email,
              count: 1,
              score: matchScore,
            });
          }
        }
      }
    };

    // Pass 1: Direct Gmail search (+ joined concatenated handle in parallel for multi-word names like "Sarah Evan Mitchell")
    const pass1Queries: Array<Promise<string[]>> = [fetchMessageIds(qTokens.join(' '), 14)];
    if (qTokens.length >= 2) {
      pass1Queries.push(fetchMessageIds(qTokens.join(''), 10));
    }
    const pass1IdLists = await Promise.all(pass1Queries);
    await inspectBatch(pass1IdLists.flat(), 18);

    // Pass 2 fallback: Gmail's search index does NOT match infix substrings inside concatenated addresses
    // (e.g. searching "Evan" misses `sarahevanmitchell@gmail.com` if display name is "Sarah Mitchell").
    // When Pass 1 finds 0 hits, broaden to OR-terms (for multi-word queries) AND scan recent Gmail metadata headers!
    if (hits.size === 0) {
      const pass2Queries: Array<Promise<string[]>> = [];
      if (qTokens.length >= 2) {
        const orTerms = qTokens.filter((t) => t.length >= 3);
        if (orTerms.length >= 2) {
          pass2Queries.push(fetchMessageIds(orTerms.join(' OR '), 15));
        }
      }
      pass2Queries.push(fetchMessageIds(null, 35));
      const pass2IdLists = await Promise.all(pass2Queries);
      await inspectBatch(pass2IdLists.flat(), 36);
    }

    return Array.from(hits.values())
      .sort((a, b) => b.score - a.score || b.count - a.count)
      .map(({ name, email, count }) => ({ name, email, count }));
  } catch {
    return [];
  }
}

/**
 * Live read-only Gmail search beyond the recent inbox/sent cache (e.g., searching older threads,
 * receipts, confirmations, or messages mentioning a specific person or topic).
 */
export async function searchGmailMessages(
  query: string,
  dataDir: string = process.cwd(),
  maxResults: number = 8
): Promise<EmailSnippet[]> {
  const cleanQ = query.replace(/["'<>]/g, ' ').trim();
  if (cleanQ.length < 2) return [];
  try {
    const token = await getValidGoogleAccessToken(dataDir);
    const authHeader = { Authorization: `Bearer ${token}` };
    const fetchList = async (qStr: string): Promise<string[]> => {
      const r = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${Math.min(15, Math.max(1, maxResults))}&q=${encodeURIComponent(qStr)}`,
        { headers: authHeader, signal: AbortSignal.timeout(7000) }
      );
      if (!r.ok) return [];
      const j = (await r.json()) as { messages?: Array<{ id: string }> };
      return (j.messages || []).map((m) => m.id).filter(Boolean);
    };

    let ids = await fetchList(cleanQ);
    const qTokens = cleanQ
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2);
    if (ids.length === 0 && qTokens.length >= 2) {
      ids = await fetchList(qTokens.join(''));
    }
    if (!ids.length) return [];

    const details = await Promise.all(
      ids.slice(0, maxResults).map(async (id) => {
        try {
          const r = await fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
            { headers: authHeader, signal: AbortSignal.timeout(7000) }
          );
          if (!r.ok) return null;
          return (await r.json()) as {
            id: string;
            threadId?: string;
            snippet?: string;
            labelIds?: string[];
            payload?: { headers?: Array<{ name: string; value: string }> };
          };
        } catch {
          return null;
        }
      })
    );

    const out: EmailSnippet[] = [];
    for (const d of details) {
      if (!d) continue;
      const getH = (name: string) =>
        d.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
      const rawFrom = getH('From');
      const fromParsed = parseAddressHeaderList(rawFrom)[0];
      const item: EmailSnippet = {
        id: d.id,
        ...(d.threadId ? { threadId: d.threadId } : {}),
        from: fromParsed?.name || rawFrom || 'Unknown',
        ...(fromParsed?.email ? { fromEmail: fromParsed.email } : {}),
        ...(getH('To') ? { to: getH('To') } : {}),
        subject: getH('Subject') || '(No subject)',
        snippet: (d.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 220),
        receivedAt: getH('Date') || 'Recent',
        ...(Array.isArray(d.labelIds) ? { isUnread: d.labelIds.includes('UNREAD') } : {}),
      };
      if (!isHavenPasswordResetEmail(item)) {
        out.push(item);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function deleteGoogleCalendarEvent(
  eventId: string,
  dataDir: string = process.cwd()
): Promise<void> {
  const token = await getValidGoogleAccessToken(dataDir);
  const res = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!res.ok && res.status !== 204 && res.status !== 410) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Could not delete calendar event (${res.status}): ${errText.slice(0, 140)}`);
  }
}

export async function sendGoogleEmail(
  params: {
    to: string;
    subject: string;
    body: string;
    threadId?: string;
  },
  dataDir: string = process.cwd()
): Promise<{ id: string }> {
  const token = await getValidGoogleAccessToken(dataDir);
  const fromEmail = getConnectedGoogleEmail(dataDir);
  const safeTo = params.to.replace(/[\r\n]+/g, ' ').trim();
  const safeSubjectRaw = params.subject.replace(/[\r\n]+/g, ' ').trim() || '(No subject)';
  // RFC 2047 Base64 UTF-8 subject encoding so emojis & accents never garble in Gmail
  const encodedSubject = /[^\x20-\x7E]/.test(safeSubjectRaw)
    ? `=?UTF-8?B?${Buffer.from(safeSubjectRaw, 'utf8').toString('base64')}?=`
    : safeSubjectRaw;
  const lines = [
    ...(fromEmail ? [`From: ${fromEmail.replace(/[\r\n]+/g, '')}`] : []),
    `To: ${safeTo}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    params.body,
  ];
  const raw = Buffer.from(lines.join('\r\n'), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      raw,
      ...(params.threadId ? { threadId: params.threadId } : {}),
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Could not send email via Gmail (${res.status}): ${errText.slice(0, 160)}`);
  }
  const sent = (await res.json()) as { id: string };
  return { id: sent.id };
}

export async function trashGoogleEmail(
  messageId: string,
  dataDir: string = process.cwd()
): Promise<void> {
  const token = await getValidGoogleAccessToken(dataDir);
  const res = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}/trash`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Could not delete email in Gmail (${res.status}): ${errText.slice(0, 160)}`);
  }
}

interface StoredPlaidItem {
  itemId: string;
  accessToken: string;
  institutionName: string;
  institutionId?: string;
  cursor?: string;
  cachedTransactions?: BankTransaction[];
  cachedHoldings?: InvestmentHolding[];
  needsRelink?: boolean;
  connectedAt: string;
}

const PLAID_ITEMS_SALT = 'haven-plaid-items-salt-v1';

function plaidItemsFile(dataDir: string = process.cwd()): string {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  return path.resolve(dataDir, '.haven-plaid-items.enc');
}

function loadPlaidItems(dataDir: string = process.cwd()): StoredPlaidItem[] {
  try {
    const file = plaidItemsFile(dataDir);
    if (!fs.existsSync(file)) return [];
    const parsed = decryptAesGcmJson<StoredPlaidItem[]>(fs.readFileSync(file, 'utf8'), PLAID_ITEMS_SALT);
    return Array.isArray(parsed) ? parsed.filter((x) => Boolean(x?.accessToken)) : [];
  } catch {
    return [];
  }
}

function savePlaidItems(items: StoredPlaidItem[], dataDir: string = process.cwd()): void {
  const file = plaidItemsFile(dataDir);
  if (!items.length) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return;
  }
  writeFileSafe(file, encryptAesGcmJson(items, PLAID_ITEMS_SALT));
}

async function parsePlaidError(res: Response): Promise<{ code: string; message: string }> {
  try {
    const j = (await res.json()) as { error_code?: string; display_message?: string; error_message?: string };
    return {
      code: String(j.error_code || `HTTP_${res.status}`),
      message: String(j.display_message || j.error_message || `HTTP ${res.status}`),
    };
  } catch {
    return { code: `HTTP_${res.status}`, message: `HTTP ${res.status}` };
  }
}

export function hasPlaidItems(dataDir: string = process.cwd()): boolean {
  return loadPlaidItems(dataDir).length > 0;
}

export async function removeAllPlaidItems(dataDir: string = process.cwd()): Promise<void> {
  const items = loadPlaidItems(dataDir);
  const client_id = process.env.PLAID_CLIENT_ID;
  const secret = process.env.PLAID_SECRET;
  if (client_id && secret && items.length > 0) {
    await Promise.allSettled(
      items.map((item) =>
        fetch(`${plaidBaseUrl()}/item/remove`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ client_id, secret, access_token: item.accessToken }),
        })
      )
    );
  }
  try {
    const file = plaidItemsFile(dataDir);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {
    // ignore
  }
}

export async function createPlaidLinkToken(params?: {
  workspaceId?: string;
  redirectUri?: string;
}): Promise<{ link_token: string; usedRedirectUri?: string }> {
  const client_id = process.env.PLAID_CLIENT_ID;
  const secret = process.env.PLAID_SECRET;
  if (!client_id || !secret) {
    throw new Error('Plaid credentials are not configured on this Haven server.');
  }
  const clientUserId = `haven-${(params?.workspaceId || 'owner').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)}`;
  const redirectUri = (params?.redirectUri || process.env.PLAID_REDIRECT_URI || '').trim();

  const buildPayload = (includeRedirect: boolean, includeInvestments: boolean) => ({
    client_id,
    secret,
    user: { client_user_id: clientUserId },
    client_name: 'Haven',
    products: ['transactions'],
    ...(includeInvestments ? { optional_products: ['investments'] } : {}),
    country_codes: ['US'],
    language: 'en',
    ...(includeRedirect && redirectUri ? { redirect_uri: redirectUri } : {}),
  });

  let usedRedirect = Boolean(redirectUri);
  let includeInvestments = true;
  let res = await fetch(`${plaidBaseUrl()}/link/token/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildPayload(usedRedirect, includeInvestments)),
  });

  // Gracefully recover if Plaid rejects optional_products (e.g. account without Investments) or an unregistered redirect_uri!
  for (let retry = 0; retry < 2 && !res.ok; retry++) {
    const errBody = await res.text().catch(() => '');
    if (usedRedirect && /redirect_uri/i.test(errBody)) {
      usedRedirect = false;
    } else if (includeInvestments && /optional_products|INVALID_PRODUCT|PRODUCTS_NOT_SUPPORTED|investments/i.test(errBody)) {
      includeInvestments = false;
    } else {
      throw new Error(`Plaid link token failed (${res.status}): ${errBody.slice(0, 220)}`);
    }
    res = await fetch(`${plaidBaseUrl()}/link/token/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildPayload(usedRedirect, includeInvestments)),
    });
  }

  if (!res.ok) {
    throw new Error(`Plaid link token failed (${res.status}): ${(await res.text().catch(() => '')).slice(0, 220)}`);
  }
  const data = (await res.json()) as { link_token: string };
  return {
    link_token: data.link_token,
    ...(usedRedirect && redirectUri ? { usedRedirectUri: redirectUri } : {}),
  };
}

interface PlaidRawAccount {
  account_id: string;
  name: string;
  official_name?: string | null;
  mask?: string | null;
  type: string;
  subtype?: string | null;
  balances?: {
    current?: number | null;
    available?: number | null;
    limit?: number | null;
    iso_currency_code?: string | null;
  };
}

interface PlaidRawTx {
  transaction_id: string;
  account_id?: string;
  merchant_name?: string | null;
  name: string;
  amount: number;
  date: string;
  pending?: boolean;
  personal_finance_category?: { primary?: string | null };
  category?: string[];
}

function formatPlaidTx(t: PlaidRawTx, accountLabelMap: Map<string, string>, fallbackBank: string): BankTransaction {
  const numAmt = Number(t.amount ?? 0);
  const safeAmt = Number.isFinite(numAmt) ? numAmt : 0;
  const abs = Math.abs(safeAmt).toFixed(2);
  const amount = safeAmt < 0 ? `+$${abs}` : `$${abs}`;
  const rawCat = t.personal_finance_category?.primary || t.category?.[0] || 'Spending';
  const prettyCat = rawCat
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    id: t.transaction_id,
    merchant: (t.merchant_name || t.name || 'Transaction').trim(),
    amount,
    date: t.date,
    category: prettyCat,
    account: (t.account_id && accountLabelMap.get(t.account_id)) || fallbackBank || 'Connected Bank',
    ...(t.pending ? { flag: 'Pending' } : {}),
  };
}

export async function syncAllPlaidItems(dataDir: string = process.cwd()): Promise<{
  accounts: BankAccount[];
  transactions: BankTransaction[];
  holdings: InvestmentHolding[];
  institutionNames: string[];
  needsRelinkInstitutions: string[];
}> {
  const client_id = process.env.PLAID_CLIENT_ID;
  const secret = process.env.PLAID_SECRET;
  if (!client_id || !secret) {
    throw new Error('Plaid credentials are not configured on this Haven server.');
  }
  const items = loadPlaidItems(dataDir);
  if (!items.length) {
    return { accounts: [], transactions: [], holdings: [], institutionNames: [], needsRelinkInstitutions: [] };
  }

  let itemsChanged = false;
  const perItemResults = await Promise.all(
    items.map(async (item) => {
      const accountLabelMap = new Map<string, string>();
      const itemAccounts: BankAccount[] = [];

      // 1. Fetch live accounts & balances
      const acctRes = await fetch(`${plaidBaseUrl()}/accounts/get`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id, secret, access_token: item.accessToken }),
      });
      if (!acctRes.ok) {
        const err = await parsePlaidError(acctRes);
        if (err.code === 'ITEM_LOGIN_REQUIRED' || err.code === 'INVALID_ACCESS_TOKEN') {
          if (!item.needsRelink) {
            item.needsRelink = true;
            itemsChanged = true;
          }
        }
        return {
          ok: false as const,
          errorCode: err.code,
          errorMessage: err.message,
          institutionName: item.institutionName || 'Connected Bank',
          accounts: [] as BankAccount[],
          transactions: item.cachedTransactions || [],
          holdings: item.cachedHoldings || [],
        };
      }

      const acctJson = (await acctRes.json()) as {
        accounts?: PlaidRawAccount[];
        item?: { institution_id?: string | null };
      };
      if (
        (!item.institutionName || item.institutionName === 'Connected Bank') &&
        (item.institutionId || acctJson.item?.institution_id)
      ) {
        const instId = item.institutionId || acctJson.item?.institution_id || '';
        const instRes = await fetch(`${plaidBaseUrl()}/institutions/get_by_id`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ client_id, secret, institution_id: instId, country_codes: ['US'] }),
        }).catch(() => null);
        if (instRes?.ok) {
          const instJson = (await instRes.json()) as { institution?: { name?: string } };
          if (instJson.institution?.name) {
            item.institutionName = instJson.institution.name;
            item.institutionId = instId;
            itemsChanged = true;
          }
        }
      }
      const bankLabel = item.institutionName || 'Connected Bank';
      for (const a of acctJson.accounts || []) {
        const maskSuffix = a.mask ? ` ···${a.mask}` : '';
        accountLabelMap.set(a.account_id, `${bankLabel} · ${a.name}${maskSuffix}`);
        itemAccounts.push({
          id: a.account_id,
          name: a.name,
          officialName: a.official_name || undefined,
          institution: bankLabel,
          mask: a.mask || undefined,
          type: a.type,
          subtype: a.subtype || undefined,
          currentBalance: typeof a.balances?.current === 'number' ? a.balances.current : null,
          availableBalance: typeof a.balances?.available === 'number' ? a.balances.available : null,
          limit: typeof a.balances?.limit === 'number' ? a.balances.limit : null,
          currency: a.balances?.iso_currency_code || 'USD',
        });
      }

      // 2. True incremental /transactions/sync with atomic cursor commit (only commits cursor when !hasMore && !syncFailed!)
      const txMap = new Map<string, BankTransaction>();
      for (const cached of item.cachedTransactions || []) {
        txMap.set(cached.id, cached);
      }

      const runIncrementalSync = async (startCursor: string | undefined): Promise<{
        nextCursor?: string;
        completed: boolean;
        mutationReset: boolean;
        relinkError?: { code: string; message: string };
      }> => {
        let cur = startCursor;
        let hasMore = true;
        let pages = 0;
        let syncFailed = false;
        const stagedAdded: PlaidRawTx[] = [];
        const stagedModified: PlaidRawTx[] = [];
        const stagedRemoved: string[] = [];

        while (hasMore && pages < 10) {
          pages += 1;
          const syncRes = await fetch(`${plaidBaseUrl()}/transactions/sync`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              client_id,
              secret,
              access_token: item.accessToken,
              ...(cur ? { cursor: cur } : {}),
              count: 500,
            }),
          });
          if (!syncRes.ok) {
            const err = await parsePlaidError(syncRes);
            if (err.code === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION') {
              return { nextCursor: startCursor, completed: false, mutationReset: true };
            }
            if (err.code === 'ITEM_LOGIN_REQUIRED' || err.code === 'INVALID_ACCESS_TOKEN') {
              return { nextCursor: startCursor, completed: false, mutationReset: false, relinkError: err };
            }
            syncFailed = true;
            break;
          }
          const syncJson = (await syncRes.json()) as {
            added?: PlaidRawTx[];
            modified?: PlaidRawTx[];
            removed?: Array<{ transaction_id?: string }>;
            next_cursor?: string;
            has_more?: boolean;
          };
          if (Array.isArray(syncJson.added)) stagedAdded.push(...syncJson.added);
          if (Array.isArray(syncJson.modified)) stagedModified.push(...syncJson.modified);
          if (Array.isArray(syncJson.removed)) {
            for (const r of syncJson.removed) {
              if (r?.transaction_id) stagedRemoved.push(r.transaction_id);
            }
          }
          cur = syncJson.next_cursor || cur;
          hasMore = Boolean(syncJson.has_more && syncJson.next_cursor);
        }

        const completed = !hasMore && !syncFailed;
        // Apply staged mutations into txMap so we still display fresh rows,
        // but ONLY advance the persisted cursor when pagination finished cleanly (!hasMore && !syncFailed)!
        for (const remId of stagedRemoved) txMap.delete(remId);
        for (const tx of [...stagedAdded, ...stagedModified]) {
          txMap.set(tx.transaction_id, formatPlaidTx(tx, accountLabelMap, bankLabel));
        }
        return { nextCursor: completed ? cur : startCursor, completed, mutationReset: false };
      };

      let syncOutcome = await runIncrementalSync(item.cursor);
      if (syncOutcome.mutationReset) {
        txMap.clear();
        syncOutcome = await runIncrementalSync(undefined);
      }
      if (syncOutcome.relinkError) {
        if (!item.needsRelink) {
          item.needsRelink = true;
          itemsChanged = true;
        }
        return {
          ok: false as const,
          errorCode: syncOutcome.relinkError.code,
          errorMessage: syncOutcome.relinkError.message,
          institutionName: bankLabel,
          accounts: itemAccounts,
          transactions: Array.from(txMap.values()),
          holdings: item.cachedHoldings || [],
        };
      }

      if (item.needsRelink) {
        item.needsRelink = false;
        itemsChanged = true;
      }

      // 3. Fallback to /transactions/get (last 30 days) if brand-new item still has 0 synced transactions
      if (txMap.size === 0) {
        const end = new Date();
        const start = new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);
        const fmt = (d: Date) => d.toISOString().slice(0, 10);
        const getRes = await fetch(`${plaidBaseUrl()}/transactions/get`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_id,
            secret,
            access_token: item.accessToken,
            start_date: fmt(start),
            end_date: fmt(end),
            options: { count: 40, offset: 0 },
          }),
        }).catch(() => null);
        if (getRes?.ok) {
          const getJson = (await getRes.json()) as { transactions?: PlaidRawTx[] };
          for (const tx of getJson.transactions || []) {
            txMap.set(tx.transaction_id, formatPlaidTx(tx, accountLabelMap, bankLabel));
          }
        }
      }

      // 4. Fetch Plaid Investments holdings & recent investment transactions (Vanguard, Fidelity, Schwab, Robinhood, etc.)
      let itemHoldings: InvestmentHolding[] = item.cachedHoldings || [];
      const looksInvestmentInstitution =
        itemAccounts.some((a) => a.type === 'investment') ||
        /\b(vanguard|fidelity|schwab|robinhood|etrade|e\*trade|wealthfront|betterment|merrill|interactive brokers)\b/i.test(
          bankLabel
        );
      if (looksInvestmentInstitution) {
        const end = new Date();
        const start = new Date(end.getTime() - 45 * 24 * 60 * 60 * 1000);
        const fmt = (d: Date) => d.toISOString().slice(0, 10);
        const [holdRes, invTxRes] = await Promise.all([
          fetch(`${plaidBaseUrl()}/investments/holdings/get`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_id, secret, access_token: item.accessToken }),
            signal: AbortSignal.timeout(12000),
          }).catch(() => null),
          fetch(`${plaidBaseUrl()}/investments/transactions/get`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              client_id,
              secret,
              access_token: item.accessToken,
              start_date: fmt(start),
              end_date: fmt(end),
              options: { count: 40, offset: 0 },
            }),
            signal: AbortSignal.timeout(12000),
          }).catch(() => null),
        ]);

        const secMap = new Map<string, { ticker?: string; name: string; type?: string }>();
        if (holdRes?.ok) {
          try {
            const holdJson = (await holdRes.json()) as {
              securities?: Array<{
                security_id: string;
                ticker_symbol?: string | null;
                name?: string | null;
                type?: string | null;
              }>;
              holdings?: Array<{
                account_id: string;
                security_id: string;
                quantity?: number;
                institution_price?: number | null;
                institution_value?: number | null;
                cost_basis?: number | null;
                iso_currency_code?: string | null;
              }>;
            };
            for (const sec of holdJson.securities || []) {
              secMap.set(sec.security_id, {
                ticker: sec.ticker_symbol?.trim() || undefined,
                name: sec.name?.trim() || sec.ticker_symbol?.trim() || 'Holding',
                type: sec.type?.trim() || undefined,
              });
            }
            const parsedHoldings: InvestmentHolding[] = [];
            for (const h of holdJson.holdings || []) {
              const sec = secMap.get(h.security_id);
              const val = Number(h.institution_value ?? 0);
              const qty = Number(h.quantity ?? 0);
              if (!Number.isFinite(val) || !Number.isFinite(qty)) continue;
              const safePrice =
                typeof h.institution_price === 'number' && Number.isFinite(h.institution_price)
                  ? h.institution_price
                  : null;
              const safeBasis =
                typeof h.cost_basis === 'number' && Number.isFinite(h.cost_basis) ? h.cost_basis : null;
              parsedHoldings.push({
                id: `${h.account_id}-${h.security_id}`,
                ticker: sec?.ticker,
                name: sec?.name || 'Security',
                type: sec?.type,
                quantity: qty,
                price: safePrice,
                value: val,
                costBasis: safeBasis,
                account: accountLabelMap.get(h.account_id) || bankLabel,
                institution: bankLabel,
                currency: h.iso_currency_code || 'USD',
              });
            }
            itemHoldings = parsedHoldings.sort((a, b) => b.value - a.value).slice(0, 40);
          } catch {
            // preserve cachedHoldings on parse error
          }
        }

        if (invTxRes?.ok) {
          try {
            const invTxJson = (await invTxRes.json()) as {
              securities?: Array<{ security_id: string; ticker_symbol?: string | null; name?: string | null }>;
              investment_transactions?: Array<{
                investment_transaction_id: string;
                account_id?: string;
                security_id?: string | null;
                date: string;
                name?: string;
                amount: number;
                type?: string;
                subtype?: string;
              }>;
            };
            for (const sec of invTxJson.securities || []) {
              if (!secMap.has(sec.security_id)) {
                secMap.set(sec.security_id, {
                  ticker: sec.ticker_symbol?.trim() || undefined,
                  name: sec.name?.trim() || sec.ticker_symbol?.trim() || 'Investment',
                });
              }
            }
            for (const itx of invTxJson.investment_transactions || []) {
              const sec = itx.security_id ? secMap.get(itx.security_id) : undefined;
              const rawAmt = Number(itx.amount ?? 0);
              const safeAmt = Number.isFinite(rawAmt) ? rawAmt : 0;
              const abs = Math.abs(safeAmt).toFixed(2);
              const amount = safeAmt < 0 ? `+$${abs}` : `$${abs}`;
              const kindLabel = (itx.subtype || itx.type || 'Activity')
                .replace(/_/g, ' ')
                .replace(/\b\w/g, (c) => c.toUpperCase());
              const label = sec?.ticker ? `${sec.ticker} · ${itx.name || kindLabel}` : itx.name || kindLabel;
              txMap.set(`inv-${itx.investment_transaction_id}`, {
                id: `inv-${itx.investment_transaction_id}`,
                merchant: label.trim().slice(0, 80),
                amount,
                date: itx.date,
                category: `Investment · ${kindLabel}`,
                account: (itx.account_id && accountLabelMap.get(itx.account_id)) || bankLabel,
              });
            }
          } catch {
            // non-fatal
          }
        }
      }

      const itemTxs = Array.from(txMap.values())
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 40);

      const nextCursorToSave = syncOutcome.completed ? syncOutcome.nextCursor : item.cursor;
      const txsChanged = JSON.stringify(itemTxs) !== JSON.stringify(item.cachedTransactions || []);
      const holdingsChanged = JSON.stringify(itemHoldings) !== JSON.stringify(item.cachedHoldings || []);
      if (nextCursorToSave !== item.cursor || txsChanged || holdingsChanged) {
        item.cursor = nextCursorToSave;
        item.cachedTransactions = itemTxs;
        item.cachedHoldings = itemHoldings;
        itemsChanged = true;
      }

      return {
        ok: true as const,
        institutionName: bankLabel,
        accounts: itemAccounts,
        transactions: itemTxs,
        holdings: itemHoldings,
      };
    })
  );

  if (itemsChanged) {
    savePlaidItems(items, dataDir);
  }

  const relinkFailures = perItemResults.filter(
    (r) => !r.ok && (r.errorCode === 'ITEM_LOGIN_REQUIRED' || r.errorCode === 'INVALID_ACCESS_TOKEN')
  );
  const needsRelinkInstitutions = Array.from(new Set(relinkFailures.map((r) => r.institutionName).filter(Boolean)));
  const successes = perItemResults.filter((r) => r.ok);

  // Only fail the whole sync when ZERO linked banks succeeded (so 1 expired bank NEVER blocks healthy banks or /api/plaid/exchange!)
  if (successes.length === 0) {
    if (needsRelinkInstitutions.length > 0) {
      throw new Error(
        `ITEM_LOGIN_REQUIRED: Your ${needsRelinkInstitutions.join(', ')} bank link needs to be reconnected via Plaid.`
      );
    }
    const firstErr = perItemResults.find((r) => !r.ok);
    throw new Error(
      `Could not refresh Plaid right now (${firstErr && !firstErr.ok ? firstErr.errorMessage : 'service unavailable'}).`
    );
  }

  const allAccounts: BankAccount[] = [];
  const allTxMap = new Map<string, BankTransaction>();
  const allHoldings: InvestmentHolding[] = [];
  const institutionNames: string[] = [];

  for (const r of perItemResults) {
    institutionNames.push(r.institutionName);
    allAccounts.push(...r.accounts);
    allHoldings.push(...(r.holdings || []));
    for (const tx of r.transactions) {
      allTxMap.set(tx.id, tx);
    }
  }

  const transactions = Array.from(allTxMap.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 80);
  const holdings = allHoldings.sort((a, b) => b.value - a.value).slice(0, 80);

  return {
    accounts: allAccounts,
    transactions,
    holdings,
    institutionNames: Array.from(new Set(institutionNames.filter(Boolean))),
    needsRelinkInstitutions,
  };
}

export async function exchangePlaidPublicToken(
  public_token: string,
  dataDir: string = process.cwd(),
  institutionMeta?: { name?: string; institution_id?: string }
): Promise<{
  accounts: BankAccount[];
  transactions: BankTransaction[];
  holdings: InvestmentHolding[];
  institutionName: string;
  institutionNames: string[];
  needsRelinkInstitutions: string[];
}> {
  const client_id = process.env.PLAID_CLIENT_ID;
  const secret = process.env.PLAID_SECRET;
  if (!client_id || !secret) {
    throw new Error('Plaid credentials not configured');
  }
  const exRes = await fetch(`${plaidBaseUrl()}/item/public_token/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id, secret, public_token }),
  });
  if (!exRes.ok) {
    const err = await parsePlaidError(exRes);
    throw new Error(`Plaid exchange failed (${err.code}): ${err.message.slice(0, 180)}`);
  }
  const { access_token, item_id } = (await exRes.json()) as { access_token: string; item_id: string };

  const institutionName = (institutionMeta?.name || '').trim() || 'Connected Bank';
  const institutionId = (institutionMeta?.institution_id || '').trim() || undefined;
  const normInst = institutionName.toLowerCase().replace(/[^a-z0-9]/g, '');

  const existing = loadPlaidItems(dataDir);
  // Replace & revoke:
  // 1) Exact same item_id (re-linked), OR
  // 2) An expired (needsRelink) item for the same institution so reconnecting an expired bank cleanly heals it
  //    while still preserving multiple healthy household/business logins at the same bank!
  const shouldReplace = (it: StoredPlaidItem): boolean => {
    if (it.itemId === item_id) return true;
    if (!it.needsRelink) return false;
    if (institutionId && it.institutionId && it.institutionId === institutionId) return true;
    const itNorm = (it.institutionName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return Boolean(normInst && normInst !== 'connectedbank' && itNorm === normInst);
  };

  const evicted = existing.filter((it) => shouldReplace(it) && it.accessToken !== access_token);
  if (evicted.length > 0) {
    await Promise.allSettled(
      evicted.map((it) =>
        fetch(`${plaidBaseUrl()}/item/remove`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ client_id, secret, access_token: it.accessToken }),
        })
      )
    );
  }
  const filtered = existing.filter((it) => !shouldReplace(it));
  filtered.push({
    itemId: item_id,
    accessToken: access_token,
    institutionName,
    institutionId,
    needsRelink: false,
    connectedAt: new Date().toISOString(),
  });
  savePlaidItems(filtered, dataDir);

  let synced = await syncAllPlaidItems(dataDir);
  // Brand-new Plaid items frequently need ~1.5s before initial transactions/holdings finish populating (PRODUCT_NOT_READY)
  if (synced.transactions.length === 0 && synced.holdings.length === 0 && synced.accounts.length > 0) {
    await new Promise((r) => setTimeout(r, 1800));
    synced = await syncAllPlaidItems(dataDir);
  }
  return {
    ...synced,
    institutionName:
      synced.institutionNames[synced.institutionNames.length - 1] || institutionName,
  };
}

function formatEventDateLabel(dt: Date, hasTime: boolean, displayTimeZone: string): string {
  const tz = sanitizeTimeZone(displayTimeZone);
  const opts: Intl.DateTimeFormatOptions = hasTime
    ? {
        timeZone: tz,
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      }
    : {
        timeZone: 'UTC',
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      };
  return hasTime ? dt.toLocaleString('en-US', opts) : dt.toLocaleDateString('en-US', opts);
}

function parseIcsDate(
  raw: string,
  tzid?: string,
  userTimeZone?: string
): { date: Date | null; hasTime: boolean; allDayDate?: string; label: string } {
  const clean = raw.trim();
  const displayTz = sanitizeTimeZone(userTimeZone);
  const m = clean.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/);
  if (!m) return { date: null, hasTime: false, label: clean };
  const [, y, mo, d, hh, mm, ss, z] = m;
  const hasTime = Boolean(hh);
  let dt: Date;
  if (!hasTime) {
    // All-day date (YYYYMMDD): anchor at UTC noon for sorting, preserve exact YYYY-MM-DD so connectors format cleanly without UTC day-shift!
    dt = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), 12, 0, 0));
    const allDayDate = `${y}-${mo}-${d}`;
    return { date: dt, hasTime: false, allDayDate, label: formatEventDateLabel(dt, false, displayTz) };
  }
  if (z) {
    dt = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm), Number(ss || '0')));
  } else {
    // Floating or explicit TZID wall-clock time (e.g. Apple iCloud DTSTART;TZID=America/Los_Angeles:20261129T170000)
    // Resolve in the event's TZID (or user's timezone) using zonedWallClockToDate — NEVER Cloud Run's UTC clock!
    const sourceTz = sanitizeTimeZone(tzid || displayTz);
    dt = zonedWallClockToDate(
      {
        year: Number(y),
        month: Number(mo),
        day: Number(d),
        hour: Number(hh),
        minute: Number(mm),
        second: Number(ss || '0'),
      },
      sourceTz
    );
  }
  if (Number.isNaN(dt.getTime())) return { date: null, hasTime, label: clean };
  return { date: dt, hasTime, label: formatEventDateLabel(dt, true, displayTz) };
}

/**
 * Advances a recurring RFC 5545 VEVENT (RRULE: FREQ=DAILY|WEEKLY|MONTHLY|YEARLY)
 * forward to its next upcoming occurrence >= cutoffMs so annual birthdays, weekly appointments,
 * and monthly bills in Apple iCloud Calendar are NEVER dropped as "in the past"!
 */
function advanceRecurringDate(baseDate: Date, rruleRaw: string, cutoffMs: number): Date | null {
  const parts: Record<string, string> = {};
  for (const seg of rruleRaw.split(';')) {
    const [k, v] = seg.split('=');
    if (k && v) parts[k.toUpperCase().trim()] = v.toUpperCase().trim();
  }
  const freq = parts.FREQ;
  if (!freq) return baseDate;
  const interval = Math.max(1, parseInt(parts.INTERVAL || '1', 10) || 1);
  const maxCount = parts.COUNT ? parseInt(parts.COUNT, 10) : 0;
  let untilMs = Infinity;
  if (parts.UNTIL) {
    const u = parseIcsDate(parts.UNTIL);
    if (u.date) untilMs = u.date.getTime();
  }
  if (untilMs < cutoffMs) return null;

  const cursor = new Date(baseDate.getTime());
  let stepCount = 1;
  const MAX_ITERS = 2500;
  let iter = 0;
  while (cursor.getTime() < cutoffMs && iter < MAX_ITERS) {
    iter++;
    if (maxCount > 0 && stepCount >= maxCount) return null;
    if (freq === 'DAILY') cursor.setDate(cursor.getDate() + interval);
    else if (freq === 'WEEKLY') cursor.setDate(cursor.getDate() + 7 * interval);
    else if (freq === 'MONTHLY') cursor.setMonth(cursor.getMonth() + interval);
    else if (freq === 'YEARLY') cursor.setFullYear(cursor.getFullYear() + interval);
    else break;
    stepCount++;
    if (cursor.getTime() > untilMs) return null;
  }
  return cursor.getTime() >= cutoffMs && cursor.getTime() <= untilMs ? cursor : null;
}

function unescapeIcsText(s: string): string {
  return s
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Real RFC 5545 iCalendar (.ics) live feed fetcher.
 * Works immediately with Google Calendar Secret iCal URLs, Apple iCloud Calendar links,
 * and Outlook Calendar links — zero Google Cloud OAuth setup required!
 */
export async function fetchRealIcsCalendar(
  rawUrl: string,
  userTimeZone?: string
): Promise<{
  normalizedUrl: string;
  events: CalendarEvent[];
}> {
  const displayTz = sanitizeTimeZone(userTimeZone);
  let target = rawUrl.trim();
  if (/^webcal:\/\//i.test(target)) {
    target = target.replace(/^webcal:\/\//i, 'https://');
  }
  if (!/^https?:\/\//i.test(target)) {
    throw new Error('Please paste a full calendar link starting with https:// or webcal://');
  }
  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    throw new Error('That link doesn’t look like a valid calendar web address.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new Error('Calendar link must point to a real online calendar (like Google or iCloud).');
  }

  const res = await fetch(parsed.toString(), {
    headers: { 'User-Agent': 'HavenPersonalAssistant/1.0', Accept: 'text/calendar, text/plain, */*' },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`Could not load that calendar link (server replied ${res.status}). Check that sharing is turned on.`);
  }
  const rawBody = await res.text();
  if (!rawBody.includes('BEGIN:VCALENDAR')) {
    throw new Error('That link didn’t return an iCal (.ics) calendar feed. Make sure you copied the Secret iCal address.');
  }

  // RFC 5545 line unfolding (CRLF/LF followed by space or tab continues previous line)
  const unfolded = rawBody.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const blocks = unfolded.split('BEGIN:VEVENT').slice(1);
  const parsedEvents: Array<{ sortMs: number; event: CalendarEvent }> = [];

  const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;

  for (let i = 0; i < blocks.length; i++) {
    const body = blocks[i].split('END:VEVENT')[0] || '';
    const lines = body.split(/\r?\n/);
    let uid = `ics-${i}`;
    let summary = '';
    let dtStart = '';
    let dtStartTz: string | undefined;
    let dtEnd = '';
    let dtEndTz: string | undefined;
    let rrule = '';
    let location = '';
    let description = '';

    for (const line of lines) {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const keyPartRaw = line.slice(0, colonIdx);
      const keyPart = keyPartRaw.toUpperCase();
      const val = line.slice(colonIdx + 1).trim();
      const baseKey = keyPart.split(';')[0];
      const tzMatch = keyPartRaw.match(/;TZID=([^;:]+)/i);
      if (baseKey === 'UID') uid = val;
      else if (baseKey === 'SUMMARY') summary = unescapeIcsText(val);
      else if (baseKey === 'DTSTART') {
        dtStart = val;
        if (tzMatch?.[1]) dtStartTz = tzMatch[1].replace(/^"|"$/g, '').trim();
      } else if (baseKey === 'DTEND') {
        dtEnd = val;
        if (tzMatch?.[1]) dtEndTz = tzMatch[1].replace(/^"|"$/g, '').trim();
      } else if (baseKey === 'RRULE') rrule = val;
      else if (baseKey === 'LOCATION') location = unescapeIcsText(val);
      else if (baseKey === 'DESCRIPTION') description = unescapeIcsText(val).slice(0, 140);
    }

    if (!summary || !dtStart) continue;
    const startInfo = parseIcsDate(dtStart, dtStartTz, displayTz);
    const endInfo = dtEnd
      ? parseIcsDate(dtEnd, dtEndTz || dtStartTz, displayTz)
      : { date: null, hasTime: false, allDayDate: undefined, label: '' };
    let effectiveStart = startInfo.date;
    let effectiveEnd = endInfo.date;
    let effectiveAllDay = startInfo.allDayDate;
    let effectiveStartLabel = startInfo.label;
    let effectiveEndLabel = endInfo.label;

    if (rrule && effectiveStart && effectiveStart.getTime() < cutoffMs) {
      const durationMs =
        effectiveEnd && effectiveStart ? Math.max(0, effectiveEnd.getTime() - effectiveStart.getTime()) : 0;
      const nextDate = advanceRecurringDate(effectiveStart, rrule, cutoffMs);
      if (nextDate) {
        effectiveStart = nextDate;
        effectiveAllDay = startInfo.hasTime ? undefined : nextDate.toISOString().slice(0, 10);
        effectiveStartLabel = formatEventDateLabel(nextDate, startInfo.hasTime, displayTz);
        if (durationMs > 0) {
          effectiveEnd = new Date(nextDate.getTime() + durationMs);
          effectiveEndLabel = formatEventDateLabel(effectiveEnd, endInfo.hasTime, displayTz);
        }
      }
    }

    parsedEvents.push({
      sortMs: effectiveStart ? effectiveStart.getTime() : 0,
      event: {
        id: uid.slice(0, 64),
        title: summary,
        start: effectiveAllDay || effectiveStartLabel,
        ...(effectiveAllDay
          ? { startIso: effectiveAllDay }
          : effectiveStart
            ? { startIso: effectiveStart.toISOString() }
            : {}),
        end: startInfo.hasTime && effectiveEnd ? effectiveEnd.toISOString() : effectiveEndLabel,
        ...(location ? { location } : {}),
        ...(description ? { notes: description } : {}),
      },
    });
  }

  const upcoming = parsedEvents
    .filter((e) => e.sortMs >= cutoffMs)
    .sort((a, b) => a.sortMs - b.sortMs)
    .slice(0, 15)
    .map((e) => e.event);

  const fallbackRecent = parsedEvents
    .sort((a, b) => b.sortMs - a.sortMs)
    .slice(0, 8)
    .map((e) => e.event);

  return {
    normalizedUrl: parsed.toString(),
    events: upcoming.length > 0 ? upcoming : fallbackRecent,
  };
}

export function detectImapHost(email: string): string {
  const domain = (email.split('@')[1] || '').toLowerCase().trim();
  if (domain === 'gmail.com' || domain === 'googlemail.com') return 'imap.gmail.com';
  if (domain === 'icloud.com' || domain === 'me.com' || domain === 'mac.com') return 'imap.mail.me.com';
  if (domain === 'yahoo.com' || domain === 'ymail.com') return 'imap.mail.yahoo.com';
  if (domain === 'outlook.com' || domain === 'hotmail.com' || domain === 'live.com') return 'outlook.office365.com';
  if (domain === 'fastmail.com' || domain === 'fastmail.fm') return 'imap.fastmail.com';
  return domain ? `imap.${domain}` : 'imap.gmail.com';
}

function decodeMimeWords(input: string): string {
  return input.replace(/=\?([^?]+)\?([BQ])\?([^?]+)\?=/gi, (_m, _charset, enc, text) => {
    try {
      if (enc.toUpperCase() === 'B') {
        return Buffer.from(text, 'base64').toString('utf8');
      }
      const qp = text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_: string, hex: string) =>
        String.fromCharCode(parseInt(hex, 16))
      );
      return qp;
    } catch {
      return text;
    }
  });
}

function escapeImapQuoted(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Lightweight, zero-dependency, strictly READ-ONLY (EXAMINE) TLS IMAP client.
 * Connects directly to Gmail, iCloud Mail, Yahoo, or Outlook using an App Password
 * to fetch the user's real latest inbox headers right on-device.
 */
export async function fetchRealImapInbox(params: {
  email: string;
  appPassword: string;
  host?: string;
  port?: number;
}): Promise<{ host: string; emails: EmailSnippet[] }> {
  const email = params.email.trim();
  const appPassword = params.appPassword.replace(/\s+/g, '');
  if (!email.includes('@') || appPassword.length < 4) {
    throw new Error('Please enter your email address and App Password.');
  }
  const host = (params.host || '').trim() || detectImapHost(email);
  const port = params.port || 993;

  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: true });
    socket.setEncoding('utf8');
    socket.setTimeout(12000);

    let buffer = '';
    let settled = false;
    let stage: 'greeting' | 'login' | 'examine' | 'fetch' | 'done' = 'greeting';
    let fetchChunk = '';

    const fail = (msg: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(msg));
    };

    const succeed = (emails: EmailSnippet[]) => {
      if (settled) return;
      settled = true;
      try {
        socket.write('A4 LOGOUT\r\n');
      } catch {
        // ignore
      }
      socket.end();
      resolve({ host, emails });
    };

    socket.on('timeout', () => fail(`Timed out reaching ${host}. Check your internet connection or email provider.`));
    socket.on('error', (err) => fail(`Couldn’t connect to ${host}: ${err.message}`));

    socket.on('data', (chunk: string) => {
      buffer += chunk;

      if (stage === 'greeting') {
        if (buffer.includes('\r\n')) {
          buffer = '';
          stage = 'login';
          socket.write(`A1 LOGIN ${escapeImapQuoted(email)} ${escapeImapQuoted(appPassword)}\r\n`);
        }
        return;
      }

      if (stage === 'login') {
        if (/^A1 OK/m.test(buffer)) {
          buffer = '';
          stage = 'examine';
          socket.write('A2 EXAMINE INBOX\r\n');
        } else if (/^A1 (NO|BAD)/m.test(buffer)) {
          fail(
            'Sign-in was declined. For Gmail or iCloud, make sure you’re using an App Password (not your regular password).'
          );
        }
        return;
      }

      if (stage === 'examine') {
        if (/^A2 OK/m.test(buffer)) {
          const existsMatch = buffer.match(/\*\s+(\d+)\s+EXISTS/i);
          const total = existsMatch ? parseInt(existsMatch[1], 10) : 0;
          buffer = '';
          if (total <= 0) {
            succeed([]);
            return;
          }
          const start = Math.max(1, total - 7);
          stage = 'fetch';
          socket.write(`A3 FETCH ${start}:${total} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])\r\n`);
        } else if (/^A2 (NO|BAD)/m.test(buffer)) {
          fail('Signed in, but could not open your Inbox.');
        }
        return;
      }

      if (stage === 'fetch') {
        fetchChunk += chunk;
        if (/^A3 OK/m.test(fetchChunk)) {
          stage = 'done';
          const emails: EmailSnippet[] = [];
          const records = fetchChunk.split(/\*\s+\d+\s+FETCH\s+/i).slice(1);
          for (let i = 0; i < records.length; i++) {
            const rec = records[i];
            const unfolded = rec.replace(/\r\n[ \t]+/g, ' ');
            const fromRaw = unfolded.match(/^From:\s*(.+)$/im)?.[1] || 'Unknown sender';
            const subjRaw = unfolded.match(/^Subject:\s*(.+)$/im)?.[1] || '(No subject)';
            const dateRaw = unfolded.match(/^Date:\s*(.+)$/im)?.[1] || '';

            const from = decodeMimeWords(fromRaw).replace(/<[^>]+>/g, '').replace(/"/g, '').trim();
            const subject = decodeMimeWords(subjRaw).trim();
            let receivedAt = dateRaw.slice(0, 16);
            const parsedDate = new Date(dateRaw);
            if (!Number.isNaN(parsedDate.getTime())) {
              receivedAt = parsedDate.toLocaleString('en-US', {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              });
            }
            emails.unshift({
              id: `imap-${Date.now()}-${i}`,
              from: from || 'Unknown sender',
              subject: subject || '(No subject)',
              receivedAt,
              snippet: `Email from ${from || 'sender'}`,
            });
          }
          succeed(emails.slice(0, 8));
        } else if (/^A3 (NO|BAD)/m.test(fetchChunk)) {
          fail('Signed in, but could not read recent email headers.');
        }
      }
    });
  });
}
