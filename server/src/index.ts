import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import type { PushSubscription } from 'web-push';
import { WebSocketServer, type WebSocket } from 'ws';
import { AgentOrchestrator } from './agentOrchestrator.js';
import { CONNECTOR_META, LocalConnectorsStore, type ConnectorId } from './connectors.js';
import { listAvailableModels, testEngineConnection } from './llmProviders.js';
import { EncryptedMemoryStore, type MemoryCategory } from './memoryStore.js';
import { LocalProfileStore } from './profileStore.js';
import { PushNotificationService } from './pushService.js';
import {
  buildGoogleOAuthUrl,
  clearGoogleOAuthTokens,
  createPlaidLinkToken,
  exchangeGoogleAuthCode,
  exchangePlaidPublicToken,
  fetchRealIcsCalendar,
  fetchRealImapInbox,
  getIntegrationReadiness,
  saveEnvVarsLocally,
  syncGoogleCalendarAndGmail,
} from './realIntegrations.js';
import type { EngineConfig } from './types.js';
import { EncryptedVault } from './vault.js';
import { EphemeralVMManager } from './vmManager.js';

const PORT = Number(process.env.PORT || 4310);

// Ensure a Private Access PIN exists for remote/public tunnel protection (auto-bypassed on direct localhost!)
function ensureAccessPin(): string {
  const existing = (process.env.HAVEN_ACCESS_PIN || '').trim();
  if (existing) return existing;
  // Clean 6-digit personal device passcode stored locally in server/.env (mode 0600, gitignored)
  const generated = String(crypto.randomInt(100000, 999999));
  try {
    saveEnvVarsLocally({ HAVEN_ACCESS_PIN: generated });
  } catch {
    process.env.HAVEN_ACCESS_PIN = generated;
  }
  return generated;
}
let accessPin = ensureAccessPin();

function isDirectLocalRequest(req: http.IncomingMessage): boolean {
  // Traffic arriving via Cloudflare Tunnel / reverse proxy always sets cf-connecting-ip or x-forwarded-for/host
  if (req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-host']) {
    return false;
  }
  const host = String(req.headers.host || '').toLowerCase();
  const remote = String(req.socket?.remoteAddress || '');
  const localHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  const localAddr = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  return localHost && localAddr;
}

function isAllowedCorsOrigin(origin?: string): boolean {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    const h = u.hostname.toLowerCase();
    if (h === 'mikebrock03.github.io') return u.protocol === 'https:';
    if (h === 'localhost' || h === '127.0.0.1' || h.startsWith('192.168.') || h.startsWith('10.')) return true;
    if (h.endsWith('.trycloudflare.com')) return u.protocol === 'https:';
  } catch {
    return false;
  }
  return false;
}

function isAuthorizedRequest(req: http.IncomingMessage, pinQuery?: string): boolean {
  if (isDirectLocalRequest(req)) return true;
  if (!accessPin) return true;
  const headerPin = String(req.headers['x-haven-pin'] || '').trim();
  const provided = headerPin || (pinQuery || '').trim();
  if (!provided || provided.length !== accessPin.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(accessPin));
  } catch {
    return false;
  }
}

const app = express();
app.set('trust proxy', true);
app.use(
  cors({
    origin: (origin, cb) => {
      if (isAllowedCorsOrigin(origin)) cb(null, true);
      else cb(new Error('Origin not allowed by Haven privacy policy'));
    },
  })
);
app.use(express.json({ limit: '2mb' }));

// Unified rate limiter across ALL remote PIN-checking endpoints (/api/auth/verify, /api/auth/status, /api/*, /ws)!
const pinFailures = new Map<string, { count: number; lockedUntil: number }>();

function getClientIp(req: http.IncomingMessage): string {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function getPinLockoutRemainingSec(ip: string): number {
  const rec = pinFailures.get(ip);
  if (!rec || rec.lockedUntil <= Date.now()) return 0;
  return Math.ceil((rec.lockedUntil - Date.now()) / 1000);
}

function recordPinFailure(ip: string): boolean {
  const now = Date.now();
  const rec = pinFailures.get(ip);
  const nextCount = (rec?.count || 0) + 1;
  const locked = nextCount >= 5;
  pinFailures.set(ip, { count: locked ? 0 : nextCount, lockedUntil: locked ? now + 60_000 : 0 });
  return locked;
}

function pinMatchesExact(provided: string): boolean {
  if (!accessPin) return true;
  const clean = provided.trim();
  if (!clean || clean.length !== accessPin.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(clean), Buffer.from(accessPin));
  } catch {
    return false;
  }
}

// Public auth check endpoints (never leak personal data or act as an un-throttled PIN oracle!)
app.get('/api/auth/status', (req, res) => {
  const local = isDirectLocalRequest(req);
  if (local) {
    res.json({ ok: true, pinRequired: false, unlocked: true });
    return;
  }
  const ip = getClientIp(req);
  const waitSec = getPinLockoutRemainingSec(ip);
  if (waitSec > 0) {
    res.status(429).json({ ok: false, pinRequired: true, unlocked: false, error: `Please wait ${waitSec} seconds.` });
    return;
  }
  const headerPin = String(req.headers['x-haven-pin'] || '').trim();
  if (!headerPin) {
    res.json({ ok: true, pinRequired: Boolean(accessPin), unlocked: !accessPin });
    return;
  }
  if (pinMatchesExact(headerPin)) {
    pinFailures.delete(ip);
    res.json({ ok: true, pinRequired: Boolean(accessPin), unlocked: true });
    return;
  }
  recordPinFailure(ip);
  res.status(401).json({ ok: true, pinRequired: true, unlocked: false });
});

app.post('/api/auth/verify', (req, res) => {
  const ip = getClientIp(req);
  const waitSec = getPinLockoutRemainingSec(ip);
  if (waitSec > 0) {
    res.status(429).json({
      ok: false,
      error: `Too many wrong passcodes — please wait ${waitSec} seconds and try again.`,
    });
    return;
  }

  const { pin } = req.body as { pin?: string };
  if (pinMatchesExact(String(pin || ''))) {
    pinFailures.delete(ip);
    res.json({ ok: true, unlocked: true });
    return;
  }

  const locked = recordPinFailure(ip);
  res.status(401).json({
    ok: false,
    error: locked
      ? 'Too many wrong passcodes — please wait 60 seconds and try again.'
      : 'That passcode didn’t match. Double-check your Haven passcode and try again.',
  });
});

app.post('/api/auth/pin', (req, res) => {
  if (!isAuthorizedRequest(req)) {
    res.status(401).json({ error: 'pin_required', pinRequired: true });
    return;
  }
  const { newPin } = req.body as { newPin?: string };
  const clean = String(newPin || '').trim();
  if (clean.length < 6 || clean.length > 24) {
    res.status(400).json({ error: 'Passcode must be at least 6 characters long.' });
    return;
  }
  saveEnvVarsLocally({ HAVEN_ACCESS_PIN: clean });
  accessPin = clean;
  res.json({ ok: true });
});

// Require Private Access PIN on ALL remote /api/* endpoints (with unified rate-limit protection!)
app.use('/api', (req, res, next) => {
  if (
    req.path === '/auth/status' ||
    req.path === '/auth/verify' ||
    req.path === '/oauth/google/callback'
  ) {
    next();
    return;
  }
  if (isDirectLocalRequest(req)) {
    next();
    return;
  }
  const ip = getClientIp(req);
  const waitSec = getPinLockoutRemainingSec(ip);
  if (waitSec > 0) {
    res.status(429).json({ error: 'rate_limited', pinRequired: true, retryAfterSec: waitSec });
    return;
  }
  const headerPin = String(req.headers['x-haven-pin'] || '').trim();
  const qPin = typeof req.query.pin === 'string' ? req.query.pin.trim() : '';
  const provided = headerPin || qPin;
  if (!accessPin || pinMatchesExact(provided)) {
    if (provided) pinFailures.delete(ip);
    next();
    return;
  }
  if (provided) {
    recordPinFailure(ip);
  }
  res.status(401).json({ error: 'pin_required', pinRequired: true });
});

let engineConfig: EngineConfig = {
  provider: process.env.OSM_PROVIDER === 'private_vpc' ? 'private_vpc' : 'local_ollama',
  baseUrl: process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434/v1',
  model: process.env.OLLAMA_MODEL || 'qwen2.5:7b',
  apiKey: process.env.OSM_API_KEY || '',
  requireApprovalForPayments: true,
  redactPiiBeforeModel: true,
  strictDomainPinning: true,
  autoShredIdleSec: Number(process.env.VM_IDLE_TIMEOUT_SEC || 300),
};

const vault = new EncryptedVault();
const memory = new EncryptedMemoryStore();
const profileStore = new LocalProfileStore();
const connectors = new LocalConnectorsStore();
const push = new PushNotificationService();
const vm = new EphemeralVMManager(vault);
vm.setIdleTimeout(engineConfig.autoShredIdleSec);

const agent = new AgentOrchestrator({
  vault,
  vm,
  memory,
  profile: profileStore,
  connectors,
  push,
  getConfig: () => engineConfig,
});

function sanitizeConfigForClient(cfg: EngineConfig, availableModels: string[] = []) {
  return {
    ...cfg,
    apiKey: cfg.apiKey ? '••••••••' + cfg.apiKey.slice(-4) : '',
    hasApiKey: Boolean(cfg.apiKey),
    availableModels,
  };
}

function resolvePublicBaseUrl(req?: express.Request): string {
  if (process.env.PUBLIC_BASE_URL?.trim()) {
    return process.env.PUBLIC_BASE_URL.trim().replace(/\/+$/, '');
  }
  const fwdHost = req?.headers['x-forwarded-host'];
  const fwdProto = req?.headers['x-forwarded-proto'];
  if (typeof fwdHost === 'string' && fwdHost.trim()) {
    const proto = typeof fwdProto === 'string' && fwdProto.trim() ? fwdProto.split(',')[0].trim() : 'https';
    return `${proto}://${fwdHost.split(',')[0].trim()}`;
  }
  const hostHdr = req?.headers.host;
  if (typeof hostHdr === 'string' && hostHdr.trim() && !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(hostHdr.trim())) {
    const proto =
      typeof fwdProto === 'string' && fwdProto.trim()
        ? fwdProto.split(',')[0].trim()
        : hostHdr.includes('trycloudflare.com') || hostHdr.includes('ngrok')
          ? 'https'
          : req?.protocol || 'https';
    return `${proto}://${hostHdr.trim()}`;
  }
  return `http://localhost:${PORT}`;
}

app.get('/api/bootstrap', async (req, res) => {
  const models = await listAvailableModels(engineConfig);
  const publicBase = resolvePublicBaseUrl(req);
  const isPublic = !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(publicBase);
  res.json({
    messages: agent.getMessages(),
    vm: vm.getState(),
    vault: vault.listMasked(),
    audit: vault.getAuditLog(),
    memory: memory.list(),
    profile: profileStore.get(),
    connectors: connectors.getSnapshot(),
    integrations: getIntegrationReadiness(PORT, isPublic ? publicBase : undefined),
    accessPin,
    push: {
      publicKey: push.getPublicKey(),
      subscribers: push.getSubscriptionCount(),
    },
    config: sanitizeConfigForClient(engineConfig, models),
  });
});

app.post('/api/chat', async (req, res) => {
  const { text, viewport } = req.body as { text?: string; viewport?: 'mobile' | 'desktop' };
  if (!text?.trim()) {
    res.status(400).json({ error: 'Message text is required' });
    return;
  }
  if (viewport === 'mobile' || viewport === 'desktop') {
    await vm.setViewportMode(viewport);
  }
  res.json({ ok: true });
  void agent.handleUserMessage(text);
});

app.post('/api/connect-prompt/:id', async (req, res) => {
  const { decision } = req.body as { decision?: 'allow' | 'dismiss' };
  if (decision !== 'allow' && decision !== 'dismiss') {
    res.status(400).json({ error: 'decision must be allow or dismiss' });
    return;
  }
  res.json({ ok: true });
  void agent.resolveConnectPrompt(req.params.id, decision);
});

app.post('/api/approval/:id', async (req, res) => {
  const { decision } = req.body as { decision?: 'approve' | 'reject' };
  if (decision !== 'approve' && decision !== 'reject') {
    res.status(400).json({ error: 'decision must be approve or reject' });
    return;
  }
  res.json({ ok: true });
  void agent.resolveApproval(req.params.id, decision);
});

app.post('/api/credential-prompt/:id', async (req, res) => {
  const { decision, username, password, rememberSession } = req.body as {
    decision?: 'approve' | 'reject';
    username?: string;
    password?: string;
    rememberSession?: boolean;
  };
  if (decision !== 'approve' && decision !== 'reject') {
    res.status(400).json({ error: 'decision must be approve or reject' });
    return;
  }
  res.json({ ok: true });
  void agent.resolveCredentialPrompt(req.params.id, {
    decision,
    username,
    password,
    rememberSession: rememberSession !== false,
  });
});

app.post('/api/two-factor/:id', async (req, res) => {
  const { decision, code, trustDevice } = req.body as {
    decision?: 'submit' | 'cancel';
    code?: string;
    trustDevice?: boolean;
  };
  if (decision !== 'submit' && decision !== 'cancel') {
    res.status(400).json({ error: 'decision must be submit or cancel' });
    return;
  }
  res.json({ ok: true });
  void agent.resolveTwoFactorPrompt(req.params.id, {
    decision,
    code: code || '',
    trustDevice: trustDevice !== false,
  });
});

// Real W3C / iOS Safari 16.4+ Web Push Notifications
app.get('/api/push/public-key', (_req, res) => {
  res.json({ publicKey: push.getPublicKey(), subscribers: push.getSubscriptionCount() });
});

app.post('/api/push/subscribe', (req, res) => {
  const sub = req.body as PushSubscription;
  if (!sub?.endpoint) {
    res.status(400).json({ error: 'Invalid push subscription' });
    return;
  }
  push.subscribe(sub);
  res.json({ ok: true, subscribers: push.getSubscriptionCount() });
});

app.post('/api/push/test', async (_req, res) => {
  const payload = {
    title: 'Haven',
    body: 'Notifications are on — I’ll tap you quietly when something important comes up.',
    tag: 'haven-test',
  };
  const delivered = await push.sendAll(payload);
  broadcastWS('notification', { ...payload, kind: 'test' });
  res.json({ ok: true, delivered });
});

// Official Google OAuth 2.0 & Plaid Link endpoints (live immediately once configured!)
app.get('/api/integrations/status', (req, res) => {
  const publicBase = resolvePublicBaseUrl(req);
  const isPublic = !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(publicBase);
  res.json(getIntegrationReadiness(PORT, isPublic ? publicBase : undefined));
});

app.post('/api/integrations/configure', (req, res) => {
  const {
    googleClientId,
    googleClientSecret,
    plaidClientId,
    plaidSecret,
    plaidEnv,
  } = req.body as {
    googleClientId?: string;
    googleClientSecret?: string;
    plaidClientId?: string;
    plaidSecret?: string;
    plaidEnv?: string;
  };
  const updates: Record<string, string> = {};
  if (googleClientId?.trim() && googleClientSecret?.trim()) {
    updates.GOOGLE_CLIENT_ID = googleClientId.trim();
    updates.GOOGLE_CLIENT_SECRET = googleClientSecret.trim();
  }
  if (plaidClientId?.trim() && plaidSecret?.trim()) {
    updates.PLAID_CLIENT_ID = plaidClientId.trim();
    updates.PLAID_SECRET = plaidSecret.trim();
    updates.PLAID_ENV = plaidEnv === 'production' ? 'production' : 'sandbox';
  }
  if (!Object.keys(updates).length) {
    res.status(400).json({ error: 'Please enter both the Client ID and Secret.' });
    return;
  }
  try {
    saveEnvVarsLocally(updates);
    const publicBase = resolvePublicBaseUrl(req);
    const isPublic = !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(publicBase);
    const readiness = getIntegrationReadiness(PORT, isPublic ? publicBase : undefined);
    broadcastWS('integrations_update', readiness);
    res.json({ ok: true, integrations: readiness });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

function sanitizeReturnTo(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    const h = u.hostname.toLowerCase();
    const allowedHost =
      (u.protocol === 'https:' && (h === 'mikebrock03.github.io' || h.endsWith('.trycloudflare.com'))) ||
      (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|192\.168\.|10\.)/.test(h));
    if (allowedHost) {
      return `${u.origin}${u.pathname}`;
    }
  } catch {
    // ignore invalid URL
  }
  return '';
}

app.get('/api/oauth/google/start', (req, res) => {
  const baseUrl = resolvePublicBaseUrl(req);
  const returnTo = sanitizeReturnTo(req.query.returnTo);
  const popup = req.query.popup === '1';
  const statePayload: { returnTo?: string; popup?: boolean } = {};
  if (returnTo) statePayload.returnTo = returnTo;
  if (popup) statePayload.popup = true;
  const state = Object.keys(statePayload).length
    ? Buffer.from(JSON.stringify(statePayload), 'utf8').toString('base64url')
    : undefined;
  const url = buildGoogleOAuthUrl(baseUrl, state);
  if (!url) {
    res.status(400).json({ error: 'Google Sign-In is not configured on this Haven server yet.' });
    return;
  }
  res.redirect(url);
});

app.get('/api/oauth/google/callback', async (req, res) => {
  const code = String(req.query.code || '');
  const oauthErr = String(req.query.error || '');
  let returnTo = 'https://mikebrock03.github.io/haven/';
  let isPopup = false;
  try {
    const rawState = String(req.query.state || '');
    if (rawState) {
      const parsed = JSON.parse(Buffer.from(rawState, 'base64url').toString('utf8')) as {
        returnTo?: string;
        popup?: boolean;
      };
      const safe = sanitizeReturnTo(parsed.returnTo);
      if (safe) returnTo = safe;
      if (parsed.popup) isPopup = true;
    }
  } catch {
    // ignore malformed state
  }
  const appendParam = (base: string, key: string, val: string) =>
    base.includes('?') ? `${base}&${key}=${encodeURIComponent(val)}` : `${base}?${key}=${encodeURIComponent(val)}`;
  const redirectSuccess = appendParam(returnTo, 'connected', 'google');
  const redirectCancelled = appendParam(returnTo, 'google_error', oauthErr || 'cancelled');

  if (oauthErr) {
    res.status(200).send(`<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:36px;text-align:center;background:#FAF8F4;color:#1C1917;">
      <h3>Google sign-in was cancelled</h3>
      <p>You can close this window and return to Haven.</p>
      <script>
        if (window.opener) {
          window.opener.postMessage({type:'haven-google-connected',ok:false,error:${JSON.stringify(oauthErr)}},'*');
          window.close();
        } else if (${JSON.stringify(isPopup)}) {
          window.close();
        } else {
          window.location.href = ${JSON.stringify(redirectCancelled)};
        }
      </script>
    </body></html>`);
    return;
  }
  if (!code) {
    res.status(400).send('Missing OAuth code');
    return;
  }
  try {
    const baseUrl = resolvePublicBaseUrl(req);
    const { email, events, emails } = await exchangeGoogleAuthCode(code, baseUrl);
    connectors.replaceRealGoogleData(events, emails, email, { forceCalendar: true });
    vault.recordAudit({
      category: 'egress_allow',
      summary: `Connected Google Calendar & Gmail${email ? ` (${email})` : ''}`,
      detail: `Official Google Sign-In · Loaded ${events.length} events and ${emails.length} recent emails`,
    });
    res.status(200).send(`<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:40px;text-align:center;background:#FAF8F4;color:#1C1917;">
      <h2 style="color:#146C4B;">Connected to Google!</h2>
      <p>${email ? `Signed in as ${email.replace(/</g, '&lt;')}` : 'Google Calendar & Gmail are ready.'}</p>
      <p id="close-note" style="color:#57534E;font-size:14px;margin-top:16px;">Returning to Haven…</p>
      <script>
        if (window.opener) {
          window.opener.postMessage({ type: 'haven-google-connected', ok: true, email: ${JSON.stringify(email || '')}, events: ${events.length}, emails: ${emails.length} }, '*');
          setTimeout(() => window.close(), 350);
        } else if (${JSON.stringify(isPopup)}) {
          window.close();
          setTimeout(() => {
            var n = document.getElementById('close-note');
            if (n) n.textContent = 'All set! You can close this window and go back to your Haven tab.';
          }, 400);
        } else {
          window.location.href = ${JSON.stringify(redirectSuccess)};
        }
      </script>
    </body></html>`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const redirectErr = appendParam(returnTo, 'google_error', msg.slice(0, 140));
    res.status(isPopup ? 500 : 200).send(`<!doctype html><html><body style="font-family:-apple-system,sans-serif;padding:36px;text-align:center;background:#FAF8F4;color:#1C1917;">
      <h3>Could not finish Google sign-in</h3>
      <p style="color:#57534E;">${msg.replace(/</g, '&lt;')}</p>
      <script>
        if (window.opener) {
          window.opener.postMessage({type:'haven-google-connected',ok:false,error:${JSON.stringify(msg)}},'*');
        } else if (!${JSON.stringify(isPopup)}) {
          window.location.href = ${JSON.stringify(redirectErr)};
        }
      </script>
    </body></html>`);
  }
});

app.post('/api/oauth/google/sync', async (_req, res) => {
  try {
    const { email, events, emails } = await syncGoogleCalendarAndGmail();
    connectors.replaceRealGoogleData(events, emails, email);
    res.json({
      ok: true,
      email,
      eventsCount: events.length,
      emailsCount: emails.length,
      connectors: connectors.getSnapshot(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/plaid/link-token', async (_req, res) => {
  try {
    const token = await createPlaidLinkToken();
    res.json(token);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/plaid/exchange', async (req, res) => {
  const { public_token } = req.body as { public_token?: string };
  if (!public_token) {
    res.status(400).json({ error: 'public_token required' });
    return;
  }
  try {
    const txs = await exchangePlaidPublicToken(public_token);
    connectors.replaceRealTransactions(txs);
    res.json({ ok: true, count: txs.length, connectors: connectors.getSnapshot() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Encrypted Local Profile & Personalization API
app.get('/api/profile', (_req, res) => {
  res.json({ profile: profileStore.get() });
});

app.post('/api/profile', (req, res) => {
  const updated = profileStore.update(req.body || {});
  res.json({ ok: true, profile: updated });
});

// Encrypted Local Memory API
app.get('/api/memory', (_req, res) => {
  res.json({ items: memory.list() });
});

app.post('/api/memory', (req, res) => {
  const { category, title, detail } = req.body as {
    category?: MemoryCategory;
    title?: string;
    detail?: string;
  };
  if (!title?.trim()) {
    res.status(400).json({ error: 'title is required' });
    return;
  }
  const item = memory.add({
    category: category || 'idea',
    title: title.trim(),
    detail: detail?.trim() || '',
    source: 'manual',
  });
  res.json({ ok: true, item, items: memory.list() });
});

app.delete('/api/memory/:id', (req, res) => {
  const deleted = memory.delete(req.params.id);
  res.json({ ok: deleted, items: memory.list() });
});

// Real Calendar (.ics iCal feed), Real Email (strictly read-only TLS IMAP), Real Bank Vault & Disconnect APIs
app.post('/api/connect/calendar/ics', async (req, res) => {
  const { url } = req.body as { url?: string };
  if (!url?.trim()) {
    res.status(400).json({ error: 'Please paste your calendar link.' });
    return;
  }
  try {
    const { normalizedUrl, events } = await fetchRealIcsCalendar(url);
    const host = new URL(normalizedUrl).hostname.replace(/^www\./, '').toLowerCase();
    const sourceLabel = host.includes('google')
      ? 'Google Calendar'
      : host.includes('icloud')
        ? 'Apple iCloud Calendar'
        : host.includes('outlook') || host.includes('office365') || host.includes('live.com')
          ? 'Outlook Calendar'
          : host;
    const snap = connectors.connectRealCalendar(events, sourceLabel, normalizedUrl);
    vault.recordAudit({
      category: 'egress_allow',
      summary: `Connected real calendar (${sourceLabel})`,
      detail: `Loaded ${events.length} real events privately on your device`,
    });
    res.json({
      ok: true,
      count: events.length,
      sourceLabel,
      previewEvents: events.slice(0, 3),
      connectors: snap,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/connect/calendar/refresh', async (_req, res) => {
  const icsUrl = connectors.getCalendarIcsUrl();
  if (!icsUrl) {
    res.status(400).json({ error: 'No calendar link saved to refresh.' });
    return;
  }
  try {
    const { normalizedUrl, events } = await fetchRealIcsCalendar(icsUrl);
    const existing = connectors.getSnapshot().connectors.find((c) => c.id === 'calendar');
    const snap = connectors.connectRealCalendar(
      events,
      existing?.sourceLabel || new URL(normalizedUrl).hostname,
      normalizedUrl
    );
    res.json({ ok: true, count: events.length, previewEvents: events.slice(0, 3), connectors: snap });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/connect/email/imap', async (req, res) => {
  const { email, appPassword, host } = req.body as {
    email?: string;
    appPassword?: string;
    host?: string;
  };
  if (!email?.trim() || !appPassword?.trim()) {
    res.status(400).json({ error: 'Please enter your email address and App Password.' });
    return;
  }
  try {
    const result = await fetchRealImapInbox({
      email: email.trim(),
      appPassword: appPassword.trim(),
      host: host?.trim() || undefined,
    });
    // Store encrypted credentials on-device, pinned strictly to the IMAP server host
    vault.upsertSiteLogin({
      siteName: `Email (${email.trim()})`,
      domain: result.host,
      username: email.trim(),
      password: appPassword.replace(/\s+/g, ''),
    });
    const snap = connectors.connectRealEmail(result.emails, email.trim());
    vault.recordAudit({
      category: 'egress_allow',
      summary: `Connected real email (${email.trim()}) strictly read-only`,
      detail: `Loaded ${result.emails.length} recent inbox headers via TLS IMAP (${result.host})`,
    });
    res.json({
      ok: true,
      count: result.emails.length,
      host: result.host,
      previewEmails: result.emails.slice(0, 3),
      connectors: snap,
      vault: vault.listMasked(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/connect/bank', (req, res) => {
  const { siteName, domain, username, password } = req.body as {
    siteName?: string;
    domain?: string;
    username?: string;
    password?: string;
  };
  if (!siteName?.trim() || !domain?.trim() || !username?.trim() || !password?.trim()) {
    res.status(400).json({ error: 'Please enter your bank name, username, and password.' });
    return;
  }
  vault.upsertSiteLogin({
    siteName: siteName.trim(),
    domain: domain.trim(),
    username: username.trim(),
    password,
  });
  vault.recordAudit({
    category: 'vault_inject',
    summary: `Locked ${siteName.trim()} sign-in on this device`,
    detail: `Domain-pinned strictly to ${domain.trim()}`,
  });
  res.json({ ok: true, entries: vault.listMasked() });
});

app.post('/api/connect/bank/interactive-open', async (req, res) => {
  const { siteName, domain, loginUrl, viewport, credentialPromptId } = req.body as {
    siteName?: string;
    domain?: string;
    loginUrl?: string;
    viewport?: 'mobile' | 'desktop';
    credentialPromptId?: string;
  };
  const cleanDomain = (domain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0];
  const targetUrl =
    loginUrl && /^https?:\/\//i.test(loginUrl.trim())
      ? loginUrl.trim()
      : cleanDomain
        ? `https://${cleanDomain}`
        : '';
  if (!siteName?.trim() || !cleanDomain || !targetUrl) {
    res.status(400).json({ error: 'Please choose a bank to sign in.' });
    return;
  }
  try {
    vm.setSilent(false);
    if (viewport === 'mobile' || viewport === 'desktop') {
      // Ensure mobile/desktop User-Agent & touch context match the caller's actual device!
      await vm.shred('Switching to fresh private sign-in window').catch(() => {});
      await vm.setViewportMode(viewport);
    }
    await vm.ensureBooted();
    // Start fresh when explicitly launching interactive website sign-in so stale expired cookies never block sign-in!
    await vm.clearContextCookies();
    await vm.navigate(targetUrl, `Opening ${siteName.trim()}`);
    vm.setStatus('takeover');
    const frame = await vm.waitForLoginPageReady(10000);
    vm.setStatus('takeover');
    let resumeMode = false;
    if (credentialPromptId) {
      resumeMode = Boolean(agent.prepareManualSignInFromCredentialPrompt(credentialPromptId));
    }
    res.json({ ok: true, frame, vm: vm.getState(), resumeMode });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/connect/bank/interactive-save', async (req, res) => {
  const { siteName, domain } = req.body as { siteName?: string; domain?: string };
  const cleanSite = (siteName || '').trim();
  const cleanDomain = (domain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0];
  if (!cleanSite || !cleanDomain) {
    res.status(400).json({ error: 'Missing bank details.' });
    return;
  }
  try {
    const authState = await vm.inspectAuthState();
    if (authState.state === 'login_form' || authState.state === 'login_error') {
      res.status(400).json({
        error: `Looks like you’re still on ${cleanSite}’s sign-in screen. Finish signing in first, then tap Save.`,
      });
      return;
    }
    const persisted = await vm.persistSiteSession(cleanDomain);
    if (!persisted) {
      res.status(400).json({
        error: `Looks like ${cleanSite} hasn’t finished loading your signed-in account yet. Wait until your account summary appears, then tap Save.`,
      });
      return;
    }
    const existing = vault
      .listMasked()
      .some((e) =>
        e.pinnedDomains.some(
          (d) => d.toLowerCase() === cleanDomain.toLowerCase() || d.toLowerCase().endsWith(`.${cleanDomain.toLowerCase()}`)
        )
      );
    if (!existing) {
      const slug = cleanSite.toLowerCase().replace(/[^a-z0-9]+/g, '_');
      vault.upsertEntry({
        label: `${cleanSite} Login`,
        vaultRef: `vault://site_${slug}`,
        pinnedDomains: [cleanDomain],
        fields: { signIn: 'Signed in directly (no password stored)' },
      });
    }
    vault.recordAudit({
      category: 'vault_inject',
      summary: `Saved private browser session for ${cleanSite}`,
      detail: `Signed in directly on ${cleanDomain} — no password entered in Haven`,
    });
    await vm.shred(`Saved ${cleanSite} session`);
    res.json({ ok: true, entries: vault.listMasked(), vm: vm.getState() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/connectors/:id/disconnect', (req, res) => {
  const id = req.params.id as ConnectorId;
  if (!(id in CONNECTOR_META)) {
    res.status(400).json({ error: 'Invalid connector id' });
    return;
  }
  const snap = connectors.disconnect(id);
  if ((id === 'calendar' || id === 'gmail') && !connectors.isConnected('calendar') && !connectors.isConnected('gmail')) {
    clearGoogleOAuthTokens();
  }
  vault.recordAudit({
    category: 'vm_lifecycle',
    summary: `Disconnected ${CONNECTOR_META[id].name}`,
    detail: 'Cached items cleared from this device',
  });
  res.json({ ok: true, connectors: snap });
});

app.post('/api/connectors/:id', (req, res) => {
  const id = req.params.id as ConnectorId;
  const { enabled } = req.body as { enabled?: boolean };
  if (!(id in CONNECTOR_META) || typeof enabled !== 'boolean') {
    res.status(400).json({ error: 'valid connector id and boolean enabled required' });
    return;
  }
  if (!enabled) {
    const snap = connectors.disconnect(id);
    res.json({ ok: true, connectors: snap });
    return;
  }
  if (id !== 'reminders') {
    res.status(400).json({
      error: `Please connect your real ${CONNECTOR_META[id].name} account instead of flipping a switch.`,
    });
    return;
  }
  const snap = connectors.setEnabled(id, true);
  res.json({ ok: true, connectors: snap });
});

// Encrypted Recovery Backup & Restore (Move Haven to a New Phone or Computer)
const BACKUP_FILE_NAMES = [
  '.haven-profile.enc',
  '.haven-memory.enc',
  '.haven-vault.enc',
  '.haven-sessions.enc',
  '.haven-connectors-v2.enc',
  '.haven-google-oauth.enc',
] as const;

app.post('/api/backup/export', (req, res) => {
  const { passphrase } = req.body as { passphrase?: string };
  const cleanPhrase = (passphrase || '').trim();
  if (cleanPhrase.length < 6) {
    res.status(400).json({ error: 'Please pick a recovery phrase that is at least 6 characters long.' });
    return;
  }
  try {
    const files: Record<string, string> = {};
    for (const name of BACKUP_FILE_NAMES) {
      const fullPath = path.resolve(process.cwd(), name);
      if (fs.existsSync(fullPath)) {
        files[name] = fs.readFileSync(fullPath, 'utf8');
      }
    }
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = crypto.scryptSync(cleanPhrase, salt, 32);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = Buffer.from(
      JSON.stringify({
        format: 'haven-recovery-v1',
        exportedAt: new Date().toISOString(),
        files,
      }),
      'utf8'
    );
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const backupPayload = {
      format: 'haven-recovery-v1',
      alg: 'AES-256-GCM',
      kdf: 'scrypt',
      exportedAt: new Date().toISOString(),
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
    vault.recordAudit({
      category: 'vault_inject',
      summary: 'Created encrypted Recovery Backup file',
      detail: 'Protected with your private recovery phrase for moving to a new device',
    });
    res.json({
      ok: true,
      filename: `haven-backup-${new Date().toISOString().slice(0, 10)}.haven`,
      backupJson: JSON.stringify(backupPayload, null, 2),
      summary: {
        memories: memory.list().length,
        savedLogins: vault.listMasked().length,
        connectedApps: connectors.getConnectedIds().length,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/backup/restore', (req, res) => {
  const { passphrase, backupJson } = req.body as { passphrase?: string; backupJson?: string };
  const cleanPhrase = (passphrase || '').trim();
  if (!cleanPhrase || !backupJson?.trim()) {
    res.status(400).json({ error: 'Please choose your .haven backup file and enter your recovery phrase.' });
    return;
  }
  try {
    const parsed = JSON.parse(backupJson) as {
      format?: string;
      salt?: string;
      iv?: string;
      tag?: string;
      ciphertext?: string;
    };
    if (parsed.format !== 'haven-recovery-v1' || !parsed.salt || !parsed.iv || !parsed.tag || !parsed.ciphertext) {
      res.status(400).json({ error: 'That file does not look like a Haven recovery backup.' });
      return;
    }
    const key = crypto.scryptSync(cleanPhrase, Buffer.from(parsed.salt, 'base64'), 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(parsed.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');

    const bundle = JSON.parse(plain) as { format?: string; files?: Record<string, string> };
    if (bundle.format !== 'haven-recovery-v1' || !bundle.files) {
      res.status(400).json({ error: 'Backup contents could not be verified.' });
      return;
    }

    const allowed = new Set<string>(BACKUP_FILE_NAMES);
    for (const [name, content] of Object.entries(bundle.files)) {
      if (allowed.has(name) && typeof content === 'string') {
        fs.writeFileSync(path.resolve(process.cwd(), name), content, { mode: 0o600 });
      }
    }

    const restoredProfile = profileStore.reloadFromDisk();
    const restoredMemory = memory.reloadFromDisk();
    const restoredVault = vault.reloadFromDisk();
    const restoredConnectors = connectors.reloadFromDisk();
    vault.recordAudit({
      category: 'vault_inject',
      summary: 'Restored Haven from Recovery Backup',
      detail: 'Profile, memories, saved logins, and connected feeds restored on this device',
    });

    res.json({
      ok: true,
      profile: restoredProfile,
      memory: restoredMemory,
      vault: restoredVault,
      connectors: restoredConnectors,
    });
  } catch {
    res.status(400).json({
      error: 'That recovery phrase didn’t unlock this backup file. Double-check the phrase and try again.',
    });
  }
});

// VM Controls (Desktop + Mobile iOS Touch Viewport)
app.post('/api/vm/viewport', async (req, res) => {
  const { mode } = req.body as { mode?: 'mobile' | 'desktop' };
  if (mode === 'mobile' || mode === 'desktop') {
    await vm.setViewportMode(mode);
  }
  res.json({ ok: true, vm: vm.getState() });
});

app.post('/api/vm/shred', async (_req, res) => {
  await vm.shred('Erased by user');
  res.json({ ok: true, vm: vm.getState() });
});

app.post('/api/vm/resume-after-signin', async (_req, res) => {
  try {
    const result = await agent.resumeAfterManualSignIn();
    if (!result.ok) {
      res.status(400).json({ error: result.error || 'Finish signing in first, then tap again.' });
      return;
    }
    res.json({ ok: true, vm: vm.getState(), entries: vault.listMasked() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/vm/takeover', async (req, res) => {
  const { active } = req.body as { active?: boolean };
  if (active) {
    await vm.ensureBooted();
    vm.setStatus('takeover');
    const frame = await vm.captureFrame('Direct user control');
    res.json({ ok: true, frame, vm: vm.getState() });
  } else {
    vm.setStatus('active');
    const frame = await vm.captureFrame('Returned control to Haven');
    res.json({ ok: true, frame, vm: vm.getState() });
  }
});

app.post('/api/vm/input', async (req, res) => {
  const body = req.body as
    | { type: 'click'; xRatio: number; yRatio: number }
    | { type: 'type'; text: string }
    | { type: 'key'; key: string }
    | { type: 'scroll'; deltaY: number }
    | { type: 'navigate'; url: string };

  try {
    let frame;
    if (body.type === 'click') {
      frame = await vm.userClick(body.xRatio, body.yRatio);
    } else if (body.type === 'type') {
      frame = await vm.userType(body.text);
    } else if (body.type === 'key') {
      frame = await vm.userKey(body.key);
    } else if (body.type === 'scroll') {
      frame = await vm.scrollPage(body.deltaY);
    } else if (body.type === 'navigate') {
      frame = await vm.navigate(body.url, `Opened ${body.url}`);
    }
    res.json({ ok: true, frame });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Saved Info (Encrypted Vault)
app.get('/api/vault', (_req, res) => {
  res.json({ entries: vault.listMasked() });
});

app.post('/api/vault', (req, res) => {
  const { id, label, vaultRef, pinnedDomains, fields } = req.body as {
    id?: string;
    label: string;
    vaultRef: string;
    pinnedDomains: string[];
    fields: Record<string, string>;
  };
  if (!label || !vaultRef) {
    res.status(400).json({ error: 'label and vaultRef required' });
    return;
  }
  const saved = vault.upsertEntry({
    id,
    label,
    vaultRef,
    pinnedDomains: pinnedDomains || [],
    fields: fields || {},
  });
  res.json({ ok: true, entry: saved, entries: vault.listMasked() });
});

app.delete('/api/vault/:id', (req, res) => {
  const deleted = vault.deleteEntry(req.params.id);
  res.json({ ok: deleted, entries: vault.listMasked() });
});

// Advanced Model Config
app.post('/api/config', async (req, res) => {
  const incoming = req.body as Partial<EngineConfig>;
  const nextKey =
    incoming.apiKey !== undefined && !incoming.apiKey.startsWith('••••')
      ? incoming.apiKey
      : engineConfig.apiKey;

  engineConfig = {
    ...engineConfig,
    ...incoming,
    apiKey: nextKey,
  };
  vm.setIdleTimeout(engineConfig.autoShredIdleSec);
  const models = await listAvailableModels(engineConfig);
  res.json({ ok: true, config: sanitizeConfigForClient(engineConfig, models) });
});

app.post('/api/config/test', async (req, res) => {
  const incoming = req.body as Partial<EngineConfig>;
  const testCfg: EngineConfig = {
    ...engineConfig,
    ...incoming,
    apiKey:
      incoming.apiKey && !incoming.apiKey.startsWith('••••')
        ? incoming.apiKey
        : engineConfig.apiKey,
  };
  const result = await testEngineConnection(testCfg);
  res.json(result);
});

app.get('/api/audit', (_req, res) => {
  res.json({ audit: vault.getAuditLog() });
});

// Serve built React PWA for direct iPhone / LAN / HTTPS tunnel access on single port 4310
const CLIENT_DIST = path.resolve(process.cwd(), '../client/dist');
if (fs.existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const sockets = new Set<WebSocket>();

function broadcastWS(type: string, payload: unknown) {
  const data = JSON.stringify({ type, payload });
  for (const ws of sockets) {
    if (ws.readyState === ws.OPEN) {
      ws.send(data);
    }
  }
}

wss.on('connection', (ws, req) => {
  try {
    if (!isDirectLocalRequest(req)) {
      const ip = getClientIp(req);
      if (getPinLockoutRemainingSec(ip) > 0) {
        ws.close(4429, 'Too many attempts');
        return;
      }
      const parsed = new URL(req.url || '/ws', 'http://localhost');
      const pin = (parsed.searchParams.get('pin') || '').trim();
      if (!pinMatchesExact(pin)) {
        if (pin) recordPinFailure(ip);
        ws.close(4401, 'Passcode required');
        return;
      }
      if (pin) pinFailures.delete(ip);
    }
  } catch {
    ws.close(4401, 'Passcode required');
    return;
  }
  sockets.add(ws);
  ws.on('close', () => sockets.delete(ws));
});

agent.subscribe(({ type, payload }) => broadcastWS(type, payload));
vm.onStateChange((state) => broadcastWS('vm_state', state));
vm.onFrame((frame) => broadcastWS('browser_frame', frame));
vault.onAudit((entry) => broadcastWS('audit_entry', entry));
vault.onChange((entries) => broadcastWS('vault_update', entries));
memory.onChange((items) => broadcastWS('memory_update', items));
profileStore.onChange((profile) => broadcastWS('profile_update', profile));
connectors.onChange((snap) => broadcastWS('connectors_update', snap));

server.listen(PORT, '0.0.0.0', () => {
  const info = getIntegrationReadiness(PORT);
  console.log(`\nHaven server listening on http://127.0.0.1:${PORT}`);
  if (accessPin) {
    console.log(`Remote / iPhone Haven Passcode: ${accessPin}`);
  }
  if (info.lanUrls.length) {
    console.log(`Open on your iPhone (same Wi-Fi): ${info.lanUrls[0]}`);
  }
  console.log(`Local open-source model: ${engineConfig.model} @ ${engineConfig.baseUrl}\n`);
});

process.on('SIGINT', async () => {
  agent.shutdown();
  await vm.shutdown();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  agent.shutdown();
  await vm.shutdown();
  process.exit(0);
});
